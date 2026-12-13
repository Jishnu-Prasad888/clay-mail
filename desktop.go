package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
	"github.com/Jishnu-Prasad888/clay-mail/internal/store"
	"github.com/Jishnu-Prasad888/clay-mail/internal/syncer"
)

const autostartID = "clay-mail"

// Desktop wraps the window, tray and OS integrations.
type Desktop struct {
	app             *application.App
	window          *application.WebviewWindow
	tray            *application.SystemTray
	notifier        *notifications.NotificationService
	store           *store.Store
	runInBackground atomic.Bool
	quitting        atomic.Bool
	queueItem       *application.MenuItem
	trayMenu        *application.Menu

	engine    *syncer.Engine
	drainOnce sync.Once

	linkMu sync.Mutex
	link   string // a mailto: link the window hasn't picked up yet
}

// mailtoArg finds a mailto: link among launch arguments.
func mailtoArg(args []string) string {
	for _, a := range args {
		if len(a) > 7 && strings.EqualFold(a[:7], "mailto:") {
			return a
		}
	}
	return ""
}

// openLink hands a mailto: link to the window, which may still be starting.
func (d *Desktop) openLink(link string) {
	d.linkMu.Lock()
	d.link = link
	d.linkMu.Unlock()
	d.Emit("open-target", map[string]any{"kind": "compose"})
}

func (d *Desktop) takeLink() string {
	d.linkMu.Lock()
	defer d.linkMu.Unlock()
	link := d.link
	d.link = ""
	return link
}

// drain sends what is waiting before the app quits, also mail in its undo
// delay, and tells the user if some of it has to wait for the next launch.
func (d *Desktop) drain() {
	d.drainOnce.Do(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if n := d.engine.Drain(ctx); n > 0 {
			title := "A message wasn't sent yet"
			if n > 1 {
				title = fmt.Sprintf("%d messages weren't sent yet", n)
			}
			d.Notify("unsent", title, "Clay Mail sends them when you open it again.", map[string]any{"kind": "inbox"})
		}
	})
}

func (d *Desktop) Emit(name string, data any) {
	if d.app != nil {
		d.app.Event.Emit(name, data)
	}
}

func (d *Desktop) OpenURL(link string) error {
	return d.app.Browser.OpenURL(link)
}

func (d *Desktop) ShowWindow() {
	if d.window == nil {
		return
	}
	d.window.UnMinimise()
	d.window.Show()
	d.window.Focus()
}

func (d *Desktop) SetRunInBackground(enabled bool) {
	d.runInBackground.Store(enabled)
	if d.tray == nil {
		return
	}
	if enabled {
		d.tray.Show()
	} else {
		d.tray.Hide()
	}
}

func (d *Desktop) SetAutostart(enabled bool) error {
	// Wails would register the program inside the AppImage.
	if file := appImage(); file != "" {
		return setAppImageAutostart(file, enabled)
	}
	if !enabled {
		return d.app.Autostart.Disable()
	}
	return d.app.Autostart.EnableWithOptions(application.AutostartOptions{
		Identifier: autostartID,
		Arguments:  []string{"--background"},
	})
}

func (d *Desktop) autostartEnabled() (bool, error) {
	if file := appImage(); file != "" {
		return appImageAutostart(file)
	}
	return d.app.Autostart.IsEnabled()
}

// reconcileAutostart makes the OS registration match the stored preference.
func (d *Desktop) reconcileAutostart(want bool) {
	enabled, err := d.autostartEnabled()
	if err != nil {
		log.Printf("could not inspect start-at-sign-in registration: %v", err)
		return
	}
	if enabled != want {
		if err := d.SetAutostart(want); err != nil {
			log.Printf("could not update start-at-sign-in registration: %v", err)
		}
	}
}

func (d *Desktop) Notify(id, title, body string, data map[string]any) {
	if err := d.notifier.SendNotification(notifications.NotificationOptions{ID: id, Title: title, Body: body, Data: data}); err != nil {
		log.Printf("notification failed: %v", err)
	}
}

// UpdateTray shows unread and waiting-for-approval counts in the tray.
func (d *Desktop) UpdateTray() {
	if d.tray == nil || d.store == nil {
		return
	}
	unread := d.store.UnreadInbox()
	counts, _ := d.store.QueueCounts()
	tip := "Clay Mail"
	var parts []string
	if unread > 0 {
		parts = append(parts, fmt.Sprintf("%d unread", unread))
	}
	if counts.Pending > 0 {
		parts = append(parts, fmt.Sprintf("%d awaiting approval", counts.Pending))
	}
	if len(parts) > 0 {
		tip += " · " + strings.Join(parts, " · ")
	}
	d.tray.SetTooltip(tip)
	if d.queueItem != nil {
		label := "Approval queue"
		if counts.Pending > 0 {
			label = fmt.Sprintf("Approval queue (%d)", counts.Pending)
		}
		d.queueItem.SetLabel(label)
		d.tray.SetMenu(d.trayMenu)
	}
}

func isBackgroundLaunch() bool {
	for _, a := range os.Args[1:] {
		if a == "--background" {
			return true
		}
	}
	return false
}

// notifier adapts engine events to frontend events and notifications.
type notifier struct {
	d     *Desktop
	store *store.Store
}

func (n notifier) SyncState(s model.SyncState) { n.d.Emit("sync-state-changed", s) }
func (n notifier) DataChanged(kinds []string) {
	n.d.Emit("data-changed", kinds)
	n.d.UpdateTray()
}
func (n notifier) Error(message string) { n.d.Emit("app-error", message) }

func (n notifier) NewMail(account model.Account, msgs []model.Message) {
	prefs, err := n.store.Preferences()
	if err != nil || !prefs.NotificationsEnabled || prefs.Muted(account.ID) {
		return
	}
	if len(msgs) > 3 {
		n.d.Notify("mail-"+account.ID, fmt.Sprintf("%d new messages", len(msgs)), account.Email,
			map[string]any{"kind": "inbox", "accountId": account.ID})
		return
	}
	for _, m := range msgs {
		body := m.Subject
		if body == "" {
			body = "(no subject)"
		}
		if m.Snippet != "" {
			body += "\n" + truncate(m.Snippet, 140)
		}
		n.d.Notify("mail-"+m.ID, m.From.Display(), body,
			map[string]any{"kind": "message", "accountId": account.ID, "threadId": m.ThreadID})
	}
}

func (n notifier) SendFailed(subject, message, queueID string) {
	if subject == "" {
		subject = "(no subject)"
	}
	target := map[string]any{"kind": "drafts"}
	if queueID != "" {
		target = map[string]any{"kind": "queue", "id": queueID}
	}
	n.d.Notify("send-failed-"+fmt.Sprint(time.Now().UnixNano()), "Couldn't send “"+truncate(subject, 60)+"”", message, target)
	n.d.Emit("app-error", "Couldn't send “"+subject+"”: "+message)
}

func truncate(s string, n int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= n {
		return string(r)
	}
	return string(r[:n-1]) + "…"
}

// watchQueue notices mail the CLI adds to the approval queue: it refreshes
// the UI and announces new items.
func watchQueue(ctx context.Context, st *store.Store, d *Desktop) {
	last := st.QueueVersion()
	// Items queued while the app was closed are announced once, at launch.
	announce := func() {
		items, err := st.UnnotifiedPending()
		if err != nil || len(items) == 0 {
			return
		}
		prefs, _ := st.Preferences()
		if !prefs.NotificationsEnabled || !prefs.NotifyQueue {
			return
		}
		if len(items) > 2 {
			d.Notify("queue-batch", fmt.Sprintf("%d messages need your approval", len(items)), "Your agents wrote them. Review them in the approval queue.", map[string]any{"kind": "queue"})
			return
		}
		for _, q := range items {
			who := q.Agent
			if who == "" {
				who = "An agent"
			}
			to := strings.Join(q.To, ", ")
			d.Notify("queue-"+q.ID, who+" wants to send an email", truncate(q.Subject, 80)+"\nTo: "+truncate(to, 80),
				map[string]any{"kind": "queue", "id": q.ID})
		}
	}
	announce()
	ticker := time.NewTicker(1500 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			v := st.QueueVersion()
			if v == last {
				continue
			}
			last = v
			d.Emit("data-changed", []string{"queue"})
			d.UpdateTray()
			announce()
		}
	}
}
