package store

import (
	"database/sql"
	"slices"
	"testing"
	"time"

	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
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
	if _, err := s.UpdateQueueContent(item.ID, in, "me@example.com", QueueEdit{}); err == nil {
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
	// Version 2 allowed images and scripts for everybody.
	if _, err := s.db.Exec(`INSERT INTO preferences(id,json) VALUES(1,'{"version":2,"theme":"dark","loadRemoteImages":true,"runMailScripts":true}')`); err != nil {
		t.Fatal(err)
	}
	p, err := s.Preferences()
	if err != nil {
		t.Fatal(err)
	}
	if p.LoadRemoteImages || p.RunMailScripts || p.Theme != "dark" {
		t.Fatalf("old preferences not migrated: %+v", p)
	}
	// A choice made after the migration sticks.
	p.LoadRemoteImages, p.RunMailScripts = true, true
	if err := s.SetPreferences(p); err != nil {
		t.Fatal(err)
	}
	p, _ = s.Preferences()
	if !p.LoadRemoteImages || !p.RunMailScripts {
		t.Fatalf("turning images and scripts on did not stick: %+v", p)
	}
}

// The accent changes with the new look only where nobody picked one.
func TestPreferencesMigrateAccent(t *testing.T) {
	for saved, want := range map[string]string{"#0b57d0": model.DefaultPreferences().AccentColor, "#9334e6": "#9334e6"} {
		s := newStore(t)
		if _, err := s.db.Exec(`INSERT INTO preferences(id,json) VALUES(1,?)`, `{"version":3,"accentColor":"`+saved+`","loadRemoteImages":true}`); err != nil {
			t.Fatal(err)
		}
		p, err := s.Preferences()
		if err != nil || p.AccentColor != want || !p.LoadRemoteImages {
			t.Fatalf("%s became %s (%+v, %v)", saved, p.AccentColor, p, err)
		}
	}
}

func TestAllowedSendersAreRemembered(t *testing.T) {
	path := t.TempDir() + "/mail.sqlite3"
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, email := range []string{" News@Example.org", "news@example.org", "ana@example.org"} {
		if err := s.AllowSender(email, true); err != nil {
			t.Fatal(err)
		}
	}
	for _, bad := range []string{"", "news", "@example.org", "news@"} {
		if s.AllowSender(bad, true) == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
	if err := s.AllowSender("ANA@example.org", false); err != nil {
		t.Fatal(err)
	}
	// Saving settings or removing every account leaves the list alone.
	if err := s.SetPreferences(model.DefaultPreferences()); err != nil {
		t.Fatal(err)
	}
	s.Close()
	if s, err = Open(path); err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if got, err := s.AllowedSenders(); err != nil || len(got) != 1 || got[0] != "news@example.org" {
		t.Fatalf("%v %v", got, err)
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

func put(t *testing.T, s *Store, m model.Message, date int64) {
	t.Helper()
	if err := s.UpsertMessage(m, date); err != nil {
		t.Fatal(err)
	}
}

func TestSyncKeepsChangesStillToUpload(t *testing.T) {
	s := newStore(t)
	m, d := msg("m1", "t1", 1, "INBOX", "UNREAD")
	put(t, s, m, d)
	if _, err := s.ModifyLabels("a1", []string{"m1"}, nil, []string{"INBOX"}); err != nil {
		t.Fatal(err)
	}
	id, _ := s.Enqueue(Mutation{AccountID: "a1", Op: "modify", Payload: model.JSON{"ids": []string{"m1"}, "add": []string{}, "remove": []string{"INBOX"}}}, 0)
	labels := func() []string { m, _ := s.Message("a1", "m1"); slices.Sort(m.LabelIDs); return m.LabelIDs }
	// The server doesn't know about the archiving yet.
	if err := s.SetMessageLabels("a1", "m1", []string{"INBOX", "STARRED"}); err != nil {
		t.Fatal(err)
	}
	if got := labels(); !slices.Equal(got, []string{"STARRED"}) {
		t.Fatalf("labels %v", got)
	}
	put(t, s, m, d)
	if got := labels(); !slices.Equal(got, []string{"UNREAD"}) {
		t.Fatalf("after a full refresh %v", got)
	}
	_ = s.MutationDone(id)
	put(t, s, m, d)
	if got := labels(); !slices.Equal(got, []string{"INBOX", "UNREAD"}) {
		t.Fatalf("once uploaded the server decides: %v", got)
	}
}

func TestMutationsKeepTheirOrderPerMessage(t *testing.T) {
	s := newStore(t)
	add := func(ids ...string) int64 {
		id, err := s.Enqueue(Mutation{AccountID: "a1", Op: "modify", Payload: model.JSON{"ids": ids}}, 0)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	first, _, other := add("m1", "m2"), add("m2"), add("m3")
	if err := s.MutationRetry(first, "busy", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	due, err := s.DueMutations(10)
	if err != nil || len(due) != 1 || due[0].ID != other {
		t.Fatalf("due %+v %v", due, err)
	}
}

func TestTrashedMailLeavesTheInboxCount(t *testing.T) {
	s := newStore(t)
	for _, id := range []string{"m1", "m2"} {
		m, d := msg(id, id, 1, "INBOX")
		put(t, s, m, d)
	}
	if _, err := s.ModifyLabels("a1", []string{"m1"}, []string{"TRASH"}, nil); err != nil {
		t.Fatal(err)
	}
	page, err := s.ListThreads(model.ThreadQuery{LabelID: "INBOX"}, nil)
	if err != nil || page.Total != 1 || len(page.Threads) != 1 {
		t.Fatalf("%+v %v", page, err)
	}
}

func TestUnreadCountsConversations(t *testing.T) {
	s := newStore(t)
	_ = s.ReplaceLabels("a1", []model.Label{{ID: "INBOX", Name: "INBOX", Type: "system", Unread: 1, Total: 1}})
	for _, id := range []string{"m1", "m2"} {
		m, d := msg(id, "t1", 1, "INBOX", "UNREAD")
		put(t, s, m, d)
	}
	unread := func() int { l, _ := s.Labels(); return l[0].Unread }
	_, _ = s.ModifyLabels("a1", []string{"m1"}, nil, []string{"UNREAD"})
	if unread() != 1 {
		t.Fatalf("one message is still unread, count %d", unread())
	}
	_, _ = s.ModifyLabels("a1", []string{"m2"}, nil, []string{"UNREAD"})
	if unread() != 0 {
		t.Fatalf("count %d", unread())
	}
}

func TestContacts(t *testing.T) {
	s := newStore(t)
	if err := s.UpsertAccount(model.Account{ID: "a2", Email: "other@example.com"}); err != nil {
		t.Fatal(err)
	}
	spam, d := msg("spammer", "t1", 1, "SPAM")
	put(t, s, spam, d)
	good, d := msg("good_one", "t2", 1, "INBOX")
	put(t, s, good, d)
	put(t, s, good, d) // fetched again
	plain, d := msg("goodXone", "t3", 1, "INBOX")
	plain.AccountID = "a2"
	put(t, s, plain, d)
	got, err := s.Contacts("", 10)
	if err != nil || len(got) != 2 {
		t.Fatalf("contacts %+v %v", got, err)
	}
	var score int
	_ = s.db.QueryRow("SELECT score FROM contacts WHERE email LIKE 'good\\_one%' ESCAPE '\\'").Scan(&score)
	if score != 1 {
		t.Fatalf("score %d after a refetch", score)
	}
	if got, _ = s.Contacts("d_o", 10); len(got) != 1 {
		t.Fatalf("_ must be literal: %+v", got)
	}
	_ = s.RemoveAccount("a2")
	if got, _ = s.Contacts("", 10); len(got) != 1 {
		t.Fatalf("contacts of a removed account stay: %+v", got)
	}
}

func TestSearchLocal(t *testing.T) {
	s := newStore(t)
	html, d := msg("m1", "t1", 1, "INBOX")
	put(t, s, html, d)
	if err := s.SaveBody("a1", "m1", "<style>.x{}</style><p>Your <b>boarding</b> pass</p>", "", nil); err != nil {
		t.Fatal(err)
	}
	trashed, d := msg("m2", "t2", 2, "TRASH")
	put(t, s, trashed, d)
	for query, want := range map[string]string{
		"boarding pass": "t1", `"boarding pass"`: "t1", "from:m1@example.org": "t1", "from:boarding": "", "in:trash": "t2", "subject:t2": "",
		"in:trash subject:t2": "t2", "100%": "",
	} {
		got, err := s.SearchLocal("", query, 10, nil)
		if err != nil {
			t.Fatal(err)
		}
		id := ""
		for _, r := range got {
			id += r.ThreadID
		}
		if id != want {
			t.Errorf("%s: %q, want %q", query, id, want)
		}
	}
	// The content can go; search still finds it.
	if n, _ := s.CacheSize(); n == 0 {
		t.Fatal("cache size")
	}
	if err := s.ClearBodies(); err != nil {
		t.Fatal(err)
	}
	if n, _ := s.CacheSize(); n != 0 {
		t.Fatalf("%d bytes left", n)
	}
	if got, _ := s.SearchLocal("", "boarding", 10, nil); len(got) != 1 {
		t.Fatal("search lost the text of cleared content")
	}
}

func TestTrimBodiesDropsTheOldest(t *testing.T) {
	s := newStore(t)
	for i, id := range []string{"m1", "m2", "m3"} {
		m, d := msg(id, id, i, "INBOX")
		put(t, s, m, d)
		if err := s.SaveBody("a1", id, "0123456789", "", nil); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.TrimBodies(20); err != nil {
		t.Fatal(err)
	}
	for id, want := range map[string]bool{"m1": false, "m2": true, "m3": true} {
		if m, _ := s.Message("a1", id); m.BodyLoaded != want {
			t.Errorf("%s loaded: %v", id, m.BodyLoaded)
		}
	}
}

func TestQueueRevisions(t *testing.T) {
	s := newStore(t)
	in := model.QueueInput{AccountID: "a1", To: []string{"x@example.org"}, Subject: "Hi", BodyText: "Hello", ThreadID: "t1", InReplyTo: "<a>"}
	item, err := s.CreateQueueItem("", in, "me@example.com")
	if err != nil {
		t.Fatal(err)
	}
	in.To = []string{"someone.else@example.org"}
	if _, err := s.UpdateQueueContent(item.ID, in, "me@example.com", QueueEdit{Resubmit: true}); err != nil {
		t.Fatal(err)
	}
	approve := QueueTransition{To: model.QueueSending, From: []string{model.QueuePending}, Revision: item.Revision}
	if _, err := s.TransitionQueue(item.ID, approve); err != ErrRevised {
		t.Fatalf("approving an old version: %v", err)
	}
	if _, err := s.UpdateQueueContent(item.ID, in, "me@example.com", QueueEdit{Revision: item.Revision}); err != ErrRevised {
		t.Fatalf("saving over a newer version: %v", err)
	}
	in.AccountID = "a2"
	moved, err := s.UpdateQueueContent(item.ID, in, "other@example.com", QueueEdit{Revision: 2})
	if err != nil || moved.ThreadID != "" || moved.InReplyTo != "" {
		t.Fatalf("another account can't keep the conversation: %+v %v", moved, err)
	}
}

func TestRecoverSending(t *testing.T) {
	s := newStore(t)
	in := model.QueueInput{AccountID: "a1", To: []string{"x@example.org"}, Subject: "Hi", BodyText: "Hello"}
	lost, _ := s.CreateQueueItem("", in, "me@example.com")
	waiting, _ := s.CreateQueueItem("", in, "me@example.com")
	for _, id := range []string{lost.ID, waiting.ID} {
		if _, err := s.TransitionQueue(id, QueueTransition{To: model.QueueSending}); err != nil {
			t.Fatal(err)
		}
	}
	_, _ = s.Enqueue(Mutation{AccountID: "a1", Op: "send", Payload: model.JSON{"queueId": waiting.ID}}, time.Hour)
	if n, err := s.RecoverSending(); n != 1 || err != nil {
		t.Fatal(n, err)
	}
	lost, _ = s.QueueItem(lost.ID)
	waiting, _ = s.QueueItem(waiting.ID)
	if lost.Status != model.QueuePending || lost.Error == "" || waiting.Status != model.QueueSending {
		t.Fatalf("%+v %+v", lost, waiting)
	}
}

// An existing database keeps its mail, and gets contacts and a search index
// for mail that only has HTML.
func TestMigrateToVersion3(t *testing.T) {
	path := t.TempDir() + "/mail.sqlite3"
	db, err := sql.Open("sqlite3", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"migrations/0001_initial.sql", "migrations/0002_mutation_state.sql"} {
		body, err := migrations.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(string(body)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec(`PRAGMA user_version=2;
		INSERT INTO accounts(id,email,created_at) VALUES('a1','me@example.com','');
		INSERT INTO contacts(email,name,score) VALUES('gone@example.org','',5);
		INSERT INTO messages(account_id,id,thread_id,internal_date,summary_json,search_text,body_loaded,body_html) VALUES
			('a1','m1','t1',1,'{"threadId":"t1","from":{"name":"Ana","email":"Ana@example.org"}}','ana',1,'<p>Invoice attached</p>'),
			('a1','m2','t2',2,'{"from":{"name":"Spam","email":"spam@example.org"}}','spam',0,''),
			('a1','m3','t3',3,'{"from":{"email":"me@example.com"},"to":[{"name":"Bo","email":"bo@example.org"}]}','bo',0,'');
		INSERT INTO message_labels(account_id,message_id,label_id) VALUES('a1','m1','INBOX'),('a1','m2','SPAM'),('a1','m3','SENT')`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	got, err := s.Contacts("", 10)
	if err != nil || len(got) != 2 || got[0].Email != "bo@example.org" || got[1].Email != "ana@example.org" {
		t.Fatalf("contacts %+v %v", got, err)
	}
	if found, _ := s.SearchLocal("", "invoice", 10, nil); len(found) != 1 {
		t.Fatal("HTML mail should be searchable")
	}
}
