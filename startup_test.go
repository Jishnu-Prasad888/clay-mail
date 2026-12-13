package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Jishnu-Prasad888/clay-mail/internal/paths"
)

func TestStartupErrorsAreExplained(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CLAYMAIL_DATA_DIR", dir)
	got, db, _, err := openData()
	if err != nil || got != dir {
		t.Fatalf("%q %v", got, err)
	}
	db.Close()

	if err := os.WriteFile(paths.Database(dir), []byte(strings.Repeat("not a database ", 500)), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"-wal", "-shm"} {
		_ = os.Remove(paths.Database(dir) + f)
	}
	if _, _, _, err = openData(); err == nil || !strings.Contains(startupAdvice(err), "damaged") {
		t.Fatalf("damaged file: %v", err)
	}

	blocked := filepath.Join(dir, "file")
	_ = os.WriteFile(blocked, nil, 0o600)
	t.Setenv("CLAYMAIL_DATA_DIR", filepath.Join(blocked, "data"))
	if _, _, _, err = openData(); err == nil {
		t.Fatal("opened a folder that can't exist")
	}

	page := startupPage("/home/<b>", errors.New("database migration failed: database or disk is full <script>"))
	if !strings.Contains(page, "Your disk is full") || strings.Contains(page, "<script>") || strings.Contains(page, "/home/<b>") {
		t.Fatal(page)
	}
}
