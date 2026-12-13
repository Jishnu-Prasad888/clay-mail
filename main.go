package main

import (
	"context"
	"embed"
	"log"
	"os"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"github.com/Jishnu-Prasad888/clay-mail/internal/auth"
	"github.com/Jishnu-Prasad888/clay-mail/internal/google"
	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
	"github.com/Jishnu-Prasad888/clay-mail/internal/paths"
	"github.com/Jishnu-Prasad888/clay-mail/internal/syncer"
)

//go:embed all:frontend/dist
var assets embed.FS

//go:embed build/appicon.png
var appIcon []byte

func init() {
	application.RegisterEvent[model.SyncState]("sync-state-changed")
	application.RegisterEvent[[]string]("data-changed")
	application.RegisterEvent[string]("app-error")
	application.RegisterEvent[model.AuthProgress]("auth-progress")
	application.RegisterEvent[map[string]any]("open-target")
	application.RegisterEvent[string]("tray-action")
}

// frameColour is what shows until the page has painted; see --frame in the
// frontend's base.css.
func frameColour(theme string) application.RGBA {
	if theme == "light" {
		return application.NewRGB(233, 233, 237)
	}
	return application.NewRGB(12, 12, 14)
}

func main() {
	dir, db, prefs, err := openData()
	if err != nil {
		showStartupError(dir, err)
		return
	}
	defer db.Close()

	desktop := &Desktop{notifier: notifications.New(), store: db}
	desktop.runInBackground.Store(prefs.RunInBackground)
	authSvc := auth.New(prefs.GoogleClientID)
	gclient := google.New(authSvc)
	engine := syncer.New(db, gclient, notifier{d: desktop, store: db})
	authSvc.OnRevoked = func(accountID string) {
		if changed, _ := db.SetNeedsReauth(accountID, true); changed {
			desktop.Emit("data-changed", []string{"accounts"})
		}
	}
	desktop.engine = engine
	desktop.link = mailtoArg(os.Args[1:])
	svc := &MailService{store: db, auth: authSvc, engine: engine, dataDir: dir, desktop: desktop}

	app := application.New(application.Options{
		Name:        "Clay Mail",
		Description: "A fast desktop Gmail client with an agent approval queue",
		Icon:        appIcon,
		Services: []application.Service{
			application.NewService(svc),
			application.NewService(desktop.notifier),
		},
		Assets: application.AssetOptions{
			Handler:    application.AssetFileServerFS(assets),
			Middleware: guardRuntime,
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: paths.AppID,
			OnSecondInstanceLaunch: func(data application.SecondInstanceData) {
				desktop.ShowWindow()
				if link := mailtoArg(data.Args); link != "" {
					desktop.openLink(link)
				}
			},
		},
		Linux: application.LinuxOptions{ProgramName: "clay-mail"},
		Mac:   application.MacOptions{ApplicationShouldTerminateAfterLastWindowClosed: false},
	})
	desktop.app = app

	startHidden := isBackgroundLaunch() && prefs.RunInBackground
	desktop.window = app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:             "main",
		Title:            "Clay Mail",
		Width:            1440,
		Height:           900,
		MinWidth:         760,
		MinHeight:        560,
		Hidden:           true,
		BackgroundColour: frameColour(prefs.Theme),
		URL:              "/",
		Linux:            application.LinuxWindow{WebviewGpuPolicy: application.WebviewGpuPolicyOnDemand},
	})
	desktop.window.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if desktop.runInBackground.Load() && !desktop.quitting.Load() {
			desktop.window.Hide()
			e.Cancel()
		}
	})
	if !startHidden {
		// Shown once the page has painted, so the window never flashes blank.
		desktop.window.OnWindowEvent(events.Common.WindowRuntimeReady, func(*application.WindowEvent) {
			desktop.ShowWindow()
		})
		time.AfterFunc(2500*time.Millisecond, func() {
			if !desktop.window.IsVisible() {
				desktop.ShowWindow()
			}
		})
	}

	setupTray(app, desktop, engine)
	desktop.SetRunInBackground(prefs.RunInBackground)

	desktop.notifier.OnNotificationResponse(func(result notifications.NotificationResult) {
		desktop.ShowWindow()
		if result.Error == nil {
			desktop.Emit("open-target", result.Response.UserInfo)
		}
	})

	ctx, cancel := context.WithCancel(context.Background())
	app.OnShutdown(func() {
		desktop.quitting.Store(true)
		cancel()
		desktop.drain()
	})
	app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		desktop.reconcileAutostart(prefs.Autostart)
		_ = os.RemoveAll(paths.ComposeAttachments(dir))
		if ok, err := desktop.notifier.CheckNotificationAuthorization(); err == nil && !ok {
			_, _ = desktop.notifier.RequestNotificationAuthorization()
		}
		go engine.Run(ctx, func() time.Duration {
			p, err := db.Preferences()
			if err != nil {
				return 5 * time.Minute
			}
			return time.Duration(p.SyncIntervalMinutes) * time.Minute
		})
		go watchQueue(ctx, db, desktop)
		authSvc.Load(6*time.Second, func() {
			desktop.Emit("app-error", auth.ErrKeyringBusy.Error())
		}, func(wasSlow bool) {
			desktop.Emit("data-changed", []string{"accounts"})
			if wasSlow {
				engine.SyncSoon()
			}
		})
		desktop.UpdateTray()
		// Catch up shortly after launch, once the UI is up.
		time.AfterFunc(2*time.Second, engine.SyncSoon)
	})

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

func setupTray(app *application.App, d *Desktop, engine *syncer.Engine) {
	tray := app.SystemTray.New()
	tray.SetIcon(appIcon)
	tray.SetTooltip("Clay Mail")
	menu := app.NewMenu()
	menu.Add("Compose").OnClick(func(*application.Context) {
		d.ShowWindow()
		d.Emit("tray-action", "compose")
	})
	d.queueItem = menu.Add("Approval queue").OnClick(func(*application.Context) {
		d.ShowWindow()
		d.Emit("tray-action", "queue")
	})
	menu.Add("Open Clay Mail").OnClick(func(*application.Context) { d.ShowWindow() })
	menu.Add("Sync now").OnClick(func(*application.Context) { engine.SyncSoon() })
	menu.AddSeparator()
	menu.Add("Quit").OnClick(func(*application.Context) {
		d.quitting.Store(true)
		d.window.Hide()
		go func() {
			d.drain()
			app.Quit()
		}()
	})
	tray.SetMenu(menu)
	tray.OnClick(func() {
		if d.window.IsVisible() && d.window.IsFocused() {
			d.window.Hide()
		} else {
			d.ShowWindow()
		}
	})
	d.tray = tray
	d.trayMenu = menu
}
