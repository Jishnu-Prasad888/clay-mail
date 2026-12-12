// Package paths locates the data directory shared by the app and the CLI.
package paths

import (
	"os"
	"path/filepath"
	"runtime"
)

const AppID = "app.claymail.desktop"

// DataDir is where the database and queued attachments live. Set
// CLAYMAIL_DATA_DIR to use another directory (for example in tests).
func DataDir() (string, error) {
	if dir := os.Getenv("CLAYMAIL_DATA_DIR"); dir != "" {
		return dir, nil
	}
	switch runtime.GOOS {
	case "linux", "freebsd", "openbsd", "netbsd":
		base := os.Getenv("XDG_DATA_HOME")
		if base == "" {
			home, err := os.UserHomeDir()
			if err != nil {
				return "", err
			}
			base = filepath.Join(home, ".local", "share")
		}
		return filepath.Join(base, AppID), nil
	default:
		base, err := os.UserConfigDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(base, AppID), nil
	}
}

func Database(dir string) string { return filepath.Join(dir, "mail.sqlite3") }

// QueueAttachments is where the CLI copies files attached to queued mail,
// so later changes to the originals don't alter what was approved.
func QueueAttachments(dir, queueID string) string {
	return filepath.Join(dir, "queue-attachments", queueID)
}

// ComposeAttachments keeps files of forwarded mail and reopened drafts while
// they are being written. It is emptied at launch.
func ComposeAttachments(dir string) string { return filepath.Join(dir, "compose-attachments") }

// Downloads is the user's download folder.
func Downloads() string {
	if d := os.Getenv("XDG_DOWNLOAD_DIR"); d != "" {
		return d
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return os.TempDir()
	}
	if runtime.GOOS == "linux" {
		if b, err := os.ReadFile(filepath.Join(home, ".config", "user-dirs.dirs")); err == nil {
			for _, line := range splitLines(string(b)) {
				const key = `XDG_DOWNLOAD_DIR="`
				if len(line) > len(key) && line[:len(key)] == key {
					v := line[len(key) : len(line)-1]
					if len(v) >= 5 && v[:5] == "$HOME" {
						v = home + v[5:]
					}
					return v
				}
			}
		}
	}
	return filepath.Join(home, "Downloads")
}

func splitLines(s string) []string {
	var out []string
	start := 0
	for i := 0; i < len(s); i++ {
		if s[i] == '\n' {
			out = append(out, s[start:i])
			start = i + 1
		}
	}
	return append(out, s[start:])
}
