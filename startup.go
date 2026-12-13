package main

import (
	"fmt"
	"html"
	"log"
	"os"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
	"github.com/Jishnu-Prasad888/clay-mail/internal/paths"
	"github.com/Jishnu-Prasad888/clay-mail/internal/store"
)

// openData opens the database and the settings in it.
func openData() (string, *store.Store, model.Preferences, error) {
	dir, err := paths.DataDir()
	if err != nil {
		return "", nil, model.Preferences{}, fmt.Errorf("could not find the data directory: %w", err)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return dir, nil, model.Preferences{}, fmt.Errorf("could not create the data directory: %w", err)
	}
	db, err := store.Open(paths.Database(dir))
	if err != nil {
		return dir, nil, model.Preferences{}, fmt.Errorf("could not open the database: %w", err)
	}
	_ = db.ResetStaleSyncing()
	prefs, err := db.Preferences()
	if err != nil {
		db.Close()
		return dir, nil, model.Preferences{}, fmt.Errorf("could not read preferences: %w", err)
	}
	return dir, db, prefs, nil
}

// startupAdvice says what the user can do about a startup error.
func startupAdvice(err error) string {
	text := strings.ToLower(err.Error())
	has := func(parts ...string) bool {
		for _, p := range parts {
			if strings.Contains(text, p) {
				return true
			}
		}
		return false
	}
	switch {
	case has("disk is full", "no space left"):
		return "Your disk is full. Free some space, then open Clay Mail again. Your mail is still there."
	case has("malformed", "not a database"):
		return "The mail stored on this computer is damaged. Move the folder below somewhere else and open Clay Mail again: it downloads your mail from Gmail once you sign in. Keep the old folder, as changes and messages that were still waiting to upload are only in there."
	case has("database is locked"):
		return "Another program is using Clay Mail's database. Close it, then open Clay Mail again."
	case has("readonly", "read-only", "permission denied", "unable to open database file"):
		return "Clay Mail isn't allowed to write to its folder. Check the folder's permissions, then open Clay Mail again."
	}
	return "Try opening Clay Mail again. If it keeps happening, the details below say why."
}

func startupPage(dir string, err error) string {
	place := ""
	if dir != "" {
		place = "<p class=small>Your mail is stored in<br><code>" + html.EscapeString(dir) + "</code></p>"
	}
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Clay Mail</title><style>
:root{color-scheme:light dark}
body{margin:0;padding:32px;font:15px/1.5 system-ui,sans-serif;background:light-dark(#fff,#171719);color:light-dark(#17171a,#f4f4f5)}
h1{margin:0 0 12px;font-size:20px;font-weight:600;letter-spacing:-.02em}
.small{font-size:13px;opacity:.8}
code{font-size:12px;overflow-wrap:anywhere;user-select:text}
</style></head><body><h1>Clay Mail can't start</h1><p>` + html.EscapeString(startupAdvice(err)) + `</p>` + place +
		`<p class=small>Details<br><code>` + html.EscapeString(err.Error()) + `</code></p></body></html>`
}

// showStartupError says in a window why the app can't start. Opened from a
// menu, nobody would see what it prints.
func showStartupError(dir string, err error) {
	log.Print(err)
	app := application.New(application.Options{
		Name:  "Clay Mail",
		Icon:  appIcon,
		Linux: application.LinuxOptions{ProgramName: "clay-mail"},
		Mac:   application.MacOptions{ApplicationShouldTerminateAfterLastWindowClosed: true},
	})
	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:   "startup-error",
		Title:  "Clay Mail",
		Width:  560,
		Height: 420,
		HTML:   startupPage(dir, err),
	})
	if rerr := app.Run(); rerr != nil {
		log.Print(rerr)
	}
	os.Exit(1)
}
