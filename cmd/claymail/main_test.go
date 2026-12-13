package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
	"github.com/Jishnu-Prasad888/clay-mail/internal/paths"
	"github.com/Jishnu-Prasad888/clay-mail/internal/store"
)

func setup(t *testing.T) *store.Store {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("CLAYMAIL_DATA_DIR", dir)
	st, err := store.Open(paths.Database(dir))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	for _, id := range []string{"a1", "a2"} {
		if err := st.UpsertAccount(model.Account{ID: id, Email: id + "@example.com"}); err != nil {
			t.Fatal(err)
		}
		// The same name has another id in each account.
		if err := st.ReplaceLabels(id, []model.Label{{ID: "INBOX", Name: "INBOX", Type: "system"}, {ID: "Label_" + id, Name: "Receipts", Type: "user"}}); err != nil {
			t.Fatal(err)
		}
	}
	return st
}

func cli(t *testing.T, argv ...string) (string, error) {
	t.Helper()
	var out strings.Builder
	err := run(argv, strings.NewReader(""), &out)
	return out.String(), err
}

func listIDs(t *testing.T, argv ...string) []string {
	t.Helper()
	out, err := cli(t, append([]string{"list", "--json"}, argv...)...)
	if err != nil {
		t.Fatal(err)
	}
	var rows []listRow
	if err := json.Unmarshal([]byte(out), &rows); err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for _, r := range rows {
		ids = append(ids, r.ID)
	}
	return ids
}

func TestListLabelsUnreadAndLimit(t *testing.T) {
	st := setup(t)
	add := func(account, id string, minutes int, labels ...string) {
		at := time.Date(2026, 1, 1, 0, minutes, 0, 0, time.UTC)
		m := model.Message{ID: id, AccountID: account, ThreadID: id, Date: at.Format(time.RFC3339), LabelIDs: labels}
		if err := st.UpsertMessage(m, at.UnixMilli()); err != nil {
			t.Fatal(err)
		}
	}
	add("a1", "old-unread", 0, "INBOX", "UNREAD")
	for i := range 100 {
		add("a1", fmt.Sprintf("read%d", i), i+1, "INBOX")
	}
	add("a1", "r1", 200, "Label_a1")
	add("a2", "r2", 201, "Label_a2")

	if got := listIDs(t, "--unread", "--limit", "2"); len(got) != 1 || got[0] != "old-unread" {
		t.Fatalf("unread: %v", got)
	}
	for _, label := range []string{"Receipts", "receipts"} {
		if got := listIDs(t, "--label", label); len(got) != 2 || got[0] != "r2" {
			t.Fatalf("%s: %v", label, got)
		}
	}
	if got := listIDs(t, "--label", "Label_a1"); len(got) != 1 || got[0] != "r1" {
		t.Fatalf("by id: %v", got)
	}
	if got := listIDs(t, "--label", "inbox", "--limit", "3"); len(got) != 3 {
		t.Fatalf("limit: %v", got)
	}
	if _, err := cli(t, "list", "--label", "nope"); err == nil {
		t.Fatal("an unknown label must be reported")
	}
	for _, v := range []string{"-5", "abc", "0"} {
		var usage usageError
		if _, err := cli(t, "list", "--limit", v); !errors.As(err, &usage) {
			t.Fatalf("--limit %s: %v", v, err)
		}
		if _, err := cli(t, "search", "x", "--limit", v); !errors.As(err, &usage) {
			t.Fatalf("search --limit %s: %v", v, err)
		}
	}
}

func TestReviseTakesThingsOut(t *testing.T) {
	st := setup(t)
	src := t.TempDir()
	for _, name := range []string{"a.txt", "b.txt"} {
		if err := os.WriteFile(filepath.Join(src, name), []byte(name), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	out, err := cli(t, "send", "--to", "ana@example.org", "--cc", `"Doe, Jane" <jane@example.org>`, "--bcc", "bo@example.org", "--subject", "Hi", "--body", "Hello",
		"--attach", filepath.Join(src, "a.txt"), "--attach", filepath.Join(src, "b.txt"), "--json")
	if err != nil {
		t.Fatal(err)
	}
	var item model.QueueItem
	if err := json.Unmarshal([]byte(out), &item); err != nil {
		t.Fatal(err)
	}
	if len(item.Cc) != 1 || len(item.Attachments) != 2 {
		t.Fatalf("queued %+v", item)
	}
	removed := item.Attachments[0].Path
	if _, err := cli(t, "queue", "revise", item.ID, "--clear-cc", "--clear-bcc", "--remove-attach", "a.txt"); err != nil {
		t.Fatal(err)
	}
	item, _ = st.QueueItem(item.ID)
	if len(item.Cc)+len(item.Bcc) != 0 || len(item.Attachments) != 1 || item.Attachments[0].Name != "b.txt" || item.BodyText != "Hello" {
		t.Fatalf("revised %+v", item)
	}
	if _, err := os.Stat(removed); !os.IsNotExist(err) {
		t.Fatal("the removed copy should be gone")
	}
	if _, err := cli(t, "queue", "revise", item.ID, "--remove-attach", "c.txt"); err == nil {
		t.Fatal("removing an unknown file must fail")
	}
	if _, err := cli(t, "queue", "revise", item.ID, "--clear-attach"); err != nil {
		t.Fatal(err)
	}
	if item, _ = st.QueueItem(item.ID); len(item.Attachments) != 0 {
		t.Fatalf("attachments left: %+v", item.Attachments)
	}
}

func TestGuideMatchesTheDocs(t *testing.T) {
	doc, err := os.ReadFile("../../docs/AGENTS.md")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(string(doc), guide) {
		t.Fatal("docs/AGENTS.md differs from `claymail guide`")
	}
}
