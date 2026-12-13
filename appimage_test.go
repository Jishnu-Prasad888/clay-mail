package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// runFromAppImage makes the test binary look like it runs from file.
func runFromAppImage(t *testing.T, file string) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("APPIMAGE", file)
	t.Setenv("APPDIR", filepath.Dir(exe))
}

func TestAppImageIsOurs(t *testing.T) {
	runFromAppImage(t, "/opt/clay-mail.AppImage")
	if got := appImage(); got != "/opt/clay-mail.AppImage" {
		t.Fatalf("got %q", got)
	}
	// Started from a terminal that is an AppImage itself.
	t.Setenv("APPDIR", t.TempDir())
	if got := appImage(); got != "" {
		t.Fatalf("took %q for ours", got)
	}
}

func TestAppImageOpensAtSignIn(t *testing.T) {
	config := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", config)
	entry := filepath.Join(config, "autostart", "clay-mail.desktop")
	runFromAppImage(t, "/opt/clay-mail.AppImage")
	d := &Desktop{}

	d.reconcileAutostart(true)
	data, err := os.ReadFile(entry)
	if err != nil || !strings.Contains(string(data), "Exec=\"/opt/clay-mail.AppImage\" --background\n") {
		t.Fatalf("%s %v", data, err)
	}

	// Turned off in the desktop's own settings: it stays off.
	off := strings.Replace(string(data), "enabled=true", "enabled=false", 1)
	_ = os.WriteFile(entry, []byte(off), 0o644)
	d.reconcileAutostart(true)
	if data, _ := os.ReadFile(entry); string(data) != off {
		t.Fatalf("changed to %s", data)
	}

	// The path older versions saved, or the file of the version before.
	_ = os.WriteFile(entry, []byte("[Desktop Entry]\nExec=/tmp/.mount_clay/usr/bin/clay-mail --background\n"), 0o644)
	d.reconcileAutostart(true)
	if on, err := appImageAutostart("/opt/clay-mail.AppImage"); err != nil || !on {
		t.Fatalf("not repaired: %v %v", on, err)
	}

	for range 2 {
		if err := d.SetAutostart(false); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Stat(entry); !os.IsNotExist(err) {
		t.Fatalf("still there: %v", err)
	}
}

func TestExecLineQuoting(t *testing.T) {
	for file, want := range map[string]string{
		"/opt/My Apps/mail.AppImage": `Exec="/opt/My Apps/mail.AppImage" --background`,
		"/opt/100%/mail":             `Exec="/opt/100%%/mail" --background`,
		`/opt/$a/"b"`:                `Exec="/opt/\\$a/\\"b\\"" --background`,
		`/opt/a\b`:                   `Exec="/opt/a\\\\b" --background`,
	} {
		if got := execLine(file); got != want {
			t.Errorf("%s: got %s, want %s", file, got, want)
		}
	}
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	if err := setAppImageAutostart("/opt/a\nHidden=true", true); err == nil {
		t.Error("wrote a path with a line break")
	}
}
