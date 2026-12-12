package store

import (
	"slices"
	"testing"
	"time"

	"github.com/Jishnu-Prasad888/my-mail/internal/model"
)

func newStore(t *testing.T) *Store {
	t.Helper()
	s, err := OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	if err := s.UpsertAccount(model.Account{ID: "a1", Email: "me@example.com", DisplayName: "Me"}); err != nil {
		t.Fatal(err)
	}
	return s
}

func msg(id, thread string, minutes int, labels ...string) (model.Message, int64) {
	at := time.Date(2026, 1, 1, 12, minutes, 0, 0, time.UTC)
	return model.Message{
		ID: id, AccountID: "a1", ThreadID: thread, Subject: "Subject " + thread,
		From:     model.Address{Name: "Ana " + id, Email: id + "@example.org"},
		To:       []model.Address{{Email: "me@example.com"}},
		Date:     at.Format(time.RFC3339),
		LabelIDs: labels, Unread: slices.Contains(labels, "UNREAD"),
	}, at.UnixMilli()
}

func TestThreadsGroupAndOrder(t *testing.T) {
	s := newStore(t)
	for _, m := range []struct {
		id, thread string
		min        int
		labels     []string
	}{
		{"m1", "t1", 1, []string{"INBOX"}},
		{"m2", "t1", 5, []string{"INBOX", "UNREAD"}},
		{"m3", "t2", 3, []string{"INBOX"}},
		{"m4", "t3", 9, []string{"SENT"}},
		{"m5", "t2", 4, []string{"TRASH"}},
	} {
		mm, d := msg(m.id, m.thread, m.min, m.labels...)
		if err := s.UpsertMessage(mm, d); err != nil {
			t.Fatal(err)
		}
	}
	page, err := s.ListThreads(model.ThreadQuery{LabelID: "INBOX"}, map[string]string{"a1": "me@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 2 || len(page.Threads) != 2 {
		t.Fatalf("want 2 inbox threads, got %+v", page)
	}
	first := page.Threads[0]
	if first.ThreadID != "t1" || !first.Unread || first.Count != 2 || first.LatestID != "m2" {
		t.Fatalf("unexpected first thread %+v", first)
	}
	// The trashed message in t2 is hidden from the inbox view.
	if page.Threads[1].Count != 1 {
		t.Fatalf("trashed message should be hidden: %+v", page.Threads[1])
	}
	all, _ := s.ListThreads(model.ThreadQuery{LabelID: AllMail}, nil)
	if all.Total != 3 {
		t.Fatalf("all mail should hold 3 threads, got %d", all.Total)
	}
}

func TestModifyLabelsAdjustsUnread(t *testing.T) {
	s := newStore(t)
	if err := s.ReplaceLabels("a1", []model.Label{{ID: "INBOX", Name: "INBOX", Type: "system", Unread: 1, Total: 1}}); err != nil {
		t.Fatal(err)
	}
	m, d := msg("m1", "t1", 1, "INBOX", "UNREAD")
	if err := s.UpsertMessage(m, d); err != nil {
		t.Fatal(err)
	}
	changed, err := s.ModifyLabels("a1", []string{"m1"}, nil, []string{"UNREAD"})
	if err != nil || len(changed) != 1 {
		t.Fatalf("modify: %v %v", changed, err)
	}
	labels, _ := s.Labels()
	if labels[0].Unread != 0 {
		t.Fatalf("inbox unread should drop to 0, got %d", labels[0].Unread)
	}
	// A no-op change reports nothing changed.
	changed, _ = s.ModifyLabels("a1", []string{"m1"}, nil, []string{"UNREAD"})
	if len(changed) != 0 {
		t.Fatal("expected no change")
	}
	got, _ := s.Message("a1", "m1")
	if got.Unread {
		t.Fatal("message should be read")
	}
}

func TestUpsertKeepsBody(t *testing.T) {
	s := newStore(t)
	m, d := msg("m1", "t1", 1, "INBOX")
	_ = s.UpsertMessage(m, d)
	if err := s.SaveBody("a1", "m1", "<p>hi</p>", "hi", []model.Attachment{{ID: "x", Filename: "a.pdf"}}); err != nil {
		t.Fatal(err)
	}
	m.Subject = "changed"
	_ = s.UpsertMessage(m, d)
	got, err := s.Message("a1", "m1")
	if err != nil {
		t.Fatal(err)
	}
	if !got.BodyLoaded || got.BodyText != "hi" || !got.HasAttachments || got.Subject != "changed" {
		t.Fatalf("body lost on upsert: %+v", got)
	}
	found, _ := s.SearchLocal("", "hi", 10, nil)
	if len(found) != 1 {
		t.Fatal("body text should be searchable")
	}
}

func TestQueueTransitions(t *testing.T) {
	s := newStore(t)
	in := model.QueueInput{AccountID: "a1", To: []string{"x@example.org"}, Subject: "Hi", BodyText: "Hello", Agent: "bot"}
	item, err := s.CreateQueueItem("", in, "me@example.com")
	if err != nil {
		t.Fatal(err)
	}
	if item.Status != model.QueuePending || item.Revision != 1 {
		t.Fatalf("bad new item %+v", item)
	}
	fb := "too formal"
	item, err = s.TransitionQueue(item.ID, QueueTransition{To: model.QueueRejected, From: []string{model.QueuePending}, Feedback: &fb, Decided: true})
	if err != nil || item.Feedback != fb {
		t.Fatalf("reject: %+v %v", item, err)
	}
	// Approving needs pending or rejected; sending can't be rejected.
	if _, err := s.TransitionQueue(item.ID, QueueTransition{To: model.QueueSending, From: []string{model.QueuePending, model.QueueRejected}}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.TransitionQueue(item.ID, QueueTransition{To: model.QueueRejected, From: []string{model.QueuePending}}); err == nil {
		t.Fatal("rejecting a sending item must fail")
	}
	if _, err := s.UpdateQueueContent(item.ID, in, "me@example.com", model.QueuePending, model.QueueRejected); err == nil {
		t.Fatal("editing a sending item must fail")
	}
	counts, _ := s.QueueCounts()
	if counts.Pending != 0 || counts.Rejected != 0 {
		t.Fatalf("counts %+v", counts)
	}
	v1 := s.QueueVersion()
	if _, err := s.CreateQueueItem("", in, "me@example.com"); err != nil {
		t.Fatal(err)
	}
	if s.QueueVersion() == v1 {
		t.Fatal("queue version should change")
	}
	fresh, _ := s.UnnotifiedPending()
	again, _ := s.UnnotifiedPending()
	if len(fresh) != 1 || len(again) != 0 {
		t.Fatalf("announce once: %d then %d", len(fresh), len(again))
	}
}

func TestMutationsDelayAndCancel(t *testing.T) {
	s := newStore(t)
	id, err := s.Enqueue(Mutation{AccountID: "a1", Op: "send", Payload: model.JSON{"raw": "x"}}, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	due, _ := s.DueMutations(10)
	if len(due) != 0 {
		t.Fatal("delayed send must not be due")
	}
	if _, ok, _ := s.CancelMutation(id); !ok {
		t.Fatal("cancel should succeed")
	}
	if _, ok, _ := s.CancelMutation(id); ok {
		t.Fatal("second cancel should fail")
	}
}

func TestRemoveAccountDiscardsOpenDrafts(t *testing.T) {
	s := newStore(t)
	in := model.QueueInput{AccountID: "a1", To: []string{"x@example.org"}, Subject: "Hi", BodyText: "Hello", Agent: "bot"}
	pending, err := s.CreateQueueItem("", in, "me@example.com")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.RemoveAccount("a1"); err != nil {
		t.Fatal(err)
	}
	got, err := s.QueueItem(pending.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != model.QueueDiscarded {
		t.Fatalf("status = %q, want discarded", got.Status)
	}
	counts, err := s.QueueCounts()
	if err != nil {
		t.Fatal(err)
	}
	if counts.Pending != 0 {
		t.Fatalf("pending = %d", counts.Pending)
	}
}

func TestPreferencesMigrateMailContentDefaults(t *testing.T) {
	s := newStore(t)
	// Saved before versioning, with images left at the old default.
	if _, err := s.db.Exec(`INSERT INTO preferences(id,json) VALUES(1,'{"theme":"dark","loadRemoteImages":false}')`); err != nil {
		t.Fatal(err)
	}
	p, err := s.Preferences()
	if err != nil {
		t.Fatal(err)
	}
	if !p.LoadRemoteImages || !p.RunMailScripts || p.Theme != "dark" {
		t.Fatalf("old preferences not migrated: %+v", p)
	}
	// A choice made after the migration sticks.
	p.LoadRemoteImages, p.RunMailScripts = false, false
	if err := s.SetPreferences(p); err != nil {
		t.Fatal(err)
	}
	p, _ = s.Preferences()
	if p.LoadRemoteImages || p.RunMailScripts {
		t.Fatalf("turning images and scripts off did not stick: %+v", p)
	}
}

func TestThreadsOrderByTheDateShown(t *testing.T) {
	s := newStore(t)
	for _, m := range []struct {
		id, thread string
		min        int
		labels     []string
	}{
		{"m1", "old", 1, []string{"Label_1"}},
		{"m2", "mid", 5, []string{"Label_1"}},
		{"m3", "old", 9, []string{"INBOX"}}, // a newer reply without the label
		{"m4", "mid", 20, []string{"TRASH"}},
	} {
		mm, d := msg(m.id, m.thread, m.min, m.labels...)
		if err := s.UpsertMessage(mm, d); err != nil {
			t.Fatal(err)
		}
	}
	page, err := s.ListThreads(model.ThreadQuery{LabelID: "Label_1"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Threads) != 2 || page.Threads[0].ThreadID != "old" || page.Threads[0].Date < page.Threads[1].Date {
		t.Fatalf("not newest first: %+v", page.Threads)
	}
}
