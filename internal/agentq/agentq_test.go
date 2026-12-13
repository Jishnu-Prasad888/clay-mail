package agentq

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
	"github.com/Jishnu-Prasad888/clay-mail/internal/store"
)

func setup(t *testing.T) (*store.Store, string) {
	t.Helper()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	_ = st.UpsertAccount(model.Account{ID: "a1", Email: "me@example.com", DisplayName: "Me"})
	_ = st.UpsertAccount(model.Account{ID: "a2", Email: "work@example.com", DisplayName: "Me at work"})
	return st, t.TempDir()
}

func TestSubmitCopiesAttachmentsAndValidates(t *testing.T) {
	st, dir := setup(t)
	src := filepath.Join(t.TempDir(), "plan.txt")
	_ = os.WriteFile(src, []byte("the plan"), 0o600)
	item, err := Submit(st, dir, Request{To: []string{"Ana <ana@example.org>, bo@example.org"}, Subject: "Plan", Text: "See attached", Attach: []string{src}, Agent: "bot", Note: "asked for it"})
	if err != nil {
		t.Fatal(err)
	}
	if item.Status != model.QueuePending || len(item.To) != 2 || item.FromEmail != "me@example.com" {
		t.Fatalf("item %+v", item)
	}
	// Changing the original after queueing doesn't change what is sent.
	_ = os.WriteFile(src, []byte("changed"), 0o600)
	data, _ := os.ReadFile(item.Attachments[0].Path)
	if string(data) != "the plan" {
		t.Fatal("attachment should be a copy")
	}
	if _, err := Submit(st, dir, Request{To: []string{"not an address"}, Subject: "x", Text: "y"}); err == nil {
		t.Fatal("bad address must fail")
	}
	if _, err := Submit(st, dir, Request{To: []string{"a@b.org"}, Subject: "x"}); err == nil {
		t.Fatal("empty body must fail")
	}
	if _, err := Submit(st, dir, Request{From: "nobody@example.com", To: []string{"a@b.org"}, Subject: "x", Text: "y"}); err == nil {
		t.Fatal("unknown account must fail")
	}
}

func TestReplyFillsHeaders(t *testing.T) {
	st, dir := setup(t)
	orig := model.Message{
		ID: "m1", AccountID: "a2", ThreadID: "t1", Subject: "Budget",
		From: model.Address{Name: "Ana", Email: "ana@example.org"}, To: []model.Address{{Email: "work@example.com"}},
		Cc: []model.Address{{Email: "bo@example.org"}}, MessageID: "<m1@example.org>", References: "<m0@example.org>",
		Date: time.Now().Format(time.RFC3339), LabelIDs: []string{"INBOX"},
	}
	if err := st.UpsertMessage(orig, time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	item, err := Submit(st, dir, Request{ReplyTo: "m1", ReplyAll: true, Text: "Looks good"})
	if err != nil {
		t.Fatal(err)
	}
	if item.AccountID != "a2" || item.Subject != "Re: Budget" || item.ThreadID != "t1" || item.InReplyTo != "<m1@example.org>" {
		t.Fatalf("reply %+v", item)
	}
	if item.References != "<m0@example.org> <m1@example.org>" || len(item.To) != 1 || len(item.Cc) != 1 {
		t.Fatalf("recipients/references %+v", item)
	}
}

func TestReviseRejected(t *testing.T) {
	st, dir := setup(t)
	item, _ := Submit(st, dir, Request{To: []string{"a@b.org"}, Subject: "x", Text: "first"})
	fb := "say thanks"
	if _, err := st.TransitionQueue(item.ID, store.QueueTransition{To: model.QueueRejected, From: []string{model.QueuePending}, Feedback: &fb}); err != nil {
		t.Fatal(err)
	}
	item, err := Revise(st, dir, item.ID, Request{Text: "Thanks! second"}, "added thanks")
	if err != nil {
		t.Fatal(err)
	}
	if item.Status != model.QueuePending || item.BodyText != "Thanks! second" || item.Revision != 2 || item.Subject != "x" || item.Note != "added thanks" {
		t.Fatalf("revised %+v", item)
	}
	if _, err := Withdraw(st, item.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := Revise(st, dir, item.ID, Request{Text: "again"}, ""); err == nil {
		t.Fatal("discarded items can't be revised")
	}
}
