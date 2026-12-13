package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// appImage is the AppImage file the app runs from, or "". Its contents are
// mounted at another path each time, so nothing that lasts may point inside.
func appImage() string {
	file, dir := os.Getenv("APPIMAGE"), os.Getenv("APPDIR")
	if runtime.GOOS != "linux" || file == "" || dir == "" {
		return ""
	}
	// Programs started from another AppImage, such as a terminal, inherit its
	// variables.
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if real, err := filepath.EvalSymlinks(dir); err == nil {
		dir = real
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	if rel, err := filepath.Rel(dir, exe); err != nil || !filepath.IsLocal(rel) {
		return ""
	}
	return file
}

// autostartFile is the entry Wails also uses, so that an installed copy and an
// AppImage replace each other's instead of both starting.
func autostartFile() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "autostart", autostartID+".desktop"), nil
}

// execLine is the Exec key that starts file at sign-in, as the Desktop Entry
// Specification wants it quoted.
func execLine(file string) string {
	quoted := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "`", "\\`", `$`, `\$`, `%`, `%%`).Replace(file)
	return `Exec="` + strings.ReplaceAll(quoted, `\`, `\\`) + `" --background`
}

// appImageAutostart says whether file is set to open at sign-in.
func appImageAutostart(file string) (bool, error) {
	path, err := autostartFile()
	if err != nil {
		return false, err
	}
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	for line := range strings.Lines(string(data)) {
		if strings.TrimRight(line, "\r\n") == execLine(file) {
			return true, nil
		}
	}
	return false, nil
}

func setAppImageAutostart(file string, enabled bool) error {
	path, err := autostartFile()
	if err != nil {
		return err
	}
	if !enabled {
		if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	if strings.ContainsFunc(file, func(r rune) bool { return r < ' ' || r == 0x7f }) {
		return errors.New("the AppImage's path contains a control character")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, []byte("[Desktop Entry]\nType=Application\nName=Clay Mail\n"+execLine(file)+"\nX-GNOME-Autostart-enabled=true\nTerminal=false\n"), 0o644)
}
