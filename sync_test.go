package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Jishnu-Prasad888/clay-mail/internal/agentq"
	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
	"github.com/Jishnu-Prasad888/clay-mail/internal/paths"
)

// mailbox answers like Gmail for a fixed set of messages. Set its handler as
// fakeGmail.before.
type mailbox struct {
	labels  map[string][]string // message id → labels; each is its own thread
	history string              // answer to a history request, or a status
	fail    map[string]int      // path → status
	calls   []string
}

func (b *mailbox) handle(path string) (*http.Response, error) {
	b.calls = append(b.calls, path)
	if status := b.fail[path]; status != 0 {
		return answer(status, `{"error":{"message":"no"}}`), nil
	}
	reply := func(v any) (*http.Response, error) {
		raw, _ := json.Marshal(v)
		return answer(200, string(raw)), nil
	}
	message := func(id string) map[string]any {
		return map[string]any{"id": id, "threadId": "t-" + id, "labelIds": b.labels[id], "internalDate": "1767268800000",
			"payload": map[string]any{"mimeType": "text/plain", "headers": []any{map[string]any{"name": "Subject", "value": id}}}}
	}
	switch {
	case path == "GET profile":
		return reply(map[string]any{"historyId": "900"})
	case path == "GET labels":
		return reply(map[string]any{"labels": []any{map[string]any{"id": "INBOX", "name": "INBOX", "type": "system"}}})
	case path == "GET history":
		if b.history == "" {
			return answer(404, `{"error":{"message":"gone"}}`), nil
		}
		return answer(200, b.history), nil
	case path == "GET messages":
		var ids []any
		for id := range b.labels {
			ids = append(ids, map[string]any{"id": id})
		}
		return reply(map[string]any{"messages": ids})
	case strings.HasPrefix(path, "GET messages/") && strings.Count(path, "/") == 1:
		id := strings.TrimPrefix(path, "GET messages/")
		if _, ok := b.labels[id]; !ok {
			return answer(404, `{}`), nil
		}
		return reply(message(id))
	}
	return nil, nil
}

func syncService(t *testing.T, b *mailbox) *MailService {
	t.Helper()
	s, g, _ := sendService(t)
	g.before = b.handle
	return s
}

func cached(t *testing.T, s *MailService, id string, labels ...string) model.ThreadRef {
	t.Helper()
	m := model.Message{ID: id, AccountID: "a1", ThreadID: "t-" + id, Subject: id, LabelIDs: labels, Date: "2026-01-01T12:00:00Z"}
	if err := s.store.UpsertMessage(m, 1767268800000); err != nil {
		t.Fatal(err)
	}
	return model.ThreadRef{AccountID: "a1", ThreadID: m.ThreadID}
}

func labelsOf(t *testing.T, s *MailService, id string) string {
	t.Helper()
	m, err := s.store.Message("a1", id)
	if err != nil {
		return "missing"
	}
	slices.Sort(m.LabelIDs)
	return strings.Join(m.LabelIDs, ",")
}

func TestRefusedChangeIsPutBack(t *testing.T) {
	b := &mailbox{labels: map[string][]string{"m1": {"INBOX"}, "m2": {"TRASH"}}, fail: map[string]int{"POST messages/batchModify": 400, "POST messages/batchDelete": 403}}
	s := syncService(t, b)
	if _, err := s.ModifyThreads([]model.ThreadRef{cached(t, s, "m1", "INBOX")}, nil, []string{"INBOX"}); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteForever([]model.ThreadRef{cached(t, s, "m2", "TRASH")}, "TRASH"); err != nil {
		t.Fatal(err)
	}
	if labelsOf(t, s, "m1") != "" || labelsOf(t, s, "m2") != "missing" {
		t.Fatal("changes should show at once")
	}
	s.engine.Flush(t.Context())
	if labelsOf(t, s, "m1") != "INBOX" || labelsOf(t, s, "m2") != "TRASH" || s.store.PendingMutations() != 0 {
		t.Fatalf("m1 %q, m2 %q, waiting %d", labelsOf(t, s, "m1"), labelsOf(t, s, "m2"), s.store.PendingMutations())
	}
}

func TestLaterChangeWaitsForARetry(t *testing.T) {
	b := &mailbox{fail: map[string]int{"POST messages/batchModify": 400}}
	s := syncService(t, b)
	ref := cached(t, s, "m1", "INBOX")
	b.fail["POST messages/m1/trash"] = 429
	if _, err := s.TrashThreads([]model.ThreadRef{ref}); err != nil {
		t.Fatal(err)
	}
	// The client itself repeats a rate-limited request a few times.
	if _, err := s.UntrashThreads([]model.ThreadRef{ref}); err != nil {
		t.Fatal(err)
	}
	s.engine.Flush(t.Context())
	if slices.Contains(b.calls, "POST messages/m1/untrash") || s.store.PendingMutations() != 3 {
		t.Fatalf("waiting %d, calls %v", s.store.PendingMutations(), b.calls)
	}
}

func TestExpiredHistoryKeepsMailUntilTheNewSyncWorks(t *testing.T) {
	b := &mailbox{labels: map[string][]string{"m1": {"INBOX", "STARRED"}}, fail: map[string]int{"GET messages/m1": 404}}
	s := syncService(t, b)
	cached(t, s, "m1", "INBOX")
	cached(t, s, "deleted", "INBOX")
	cached(t, s, "oldspam", "SPAM")
	if err := s.store.SetHistoryID("a1", "5"); err != nil {
		t.Fatal(err)
	}
	b.fail = map[string]int{"GET profile": 400}
	if err := s.engine.SyncAccount(t.Context(), "a1"); err == nil {
		t.Fatal("expected a failed sync")
	}
	if labelsOf(t, s, "m1") != "INBOX" || labelsOf(t, s, "deleted") != "INBOX" {
		t.Fatal("the cache must survive a failed sync")
	}
	b.fail = nil
	if err := s.engine.SyncAccount(t.Context(), "a1"); err != nil {
		t.Fatal(err)
	}
	if labelsOf(t, s, "m1") != "INBOX,STARRED" || labelsOf(t, s, "deleted") != "missing" || labelsOf(t, s, "oldspam") != "missing" {
		t.Fatalf("m1 %q, deleted %q, spam %q", labelsOf(t, s, "m1"), labelsOf(t, s, "deleted"), labelsOf(t, s, "oldspam"))
	}
	if h, _ := s.store.HistoryID("a1"); h != "900" {
		t.Fatalf("history %s", h)
	}
}

func TestDeleteForeverOnlyTakesTrash(t *testing.T) {
	s := syncService(t, &mailbox{})
	for id, label := range map[string]string{"in": "INBOX", "bin": "TRASH", "junk": "SPAM"} {
		m := model.Message{ID: id, AccountID: "a1", ThreadID: "t1", LabelIDs: []string{label}}
		if err := s.store.UpsertMessage(m, 1); err != nil {
			t.Fatal(err)
		}
	}
	ref := []model.ThreadRef{{AccountID: "a1", ThreadID: "t1"}}
	if err := s.DeleteForever(ref, "TRASH"); err != nil {
		t.Fatal(err)
	}
	if labelsOf(t, s, "in") != "INBOX" || labelsOf(t, s, "junk") != "SPAM" || labelsOf(t, s, "bin") != "missing" {
		t.Fatal("only the message in Trash may go")
	}
	due, _ := s.store.DueMutations(10)
	if len(due) != 1 || !slices.Equal(model.Strs(due[0].Payload, "ids"), []string{"bin"}) {
		t.Fatalf("uploads %+v", due)
	}
}

func TestUndoRestoresEachMessage(t *testing.T) {
	for _, uploaded := range []bool{false, true} {
		s := syncService(t, &mailbox{labels: map[string][]string{}})
		refs := []model.ThreadRef{cached(t, s, "inbox", "INBOX"), cached(t, s, "archived", "Label_1")}
		undo := func(token int64, err error) {
			t.Helper()
			if err != nil {
				t.Fatal(err)
			}
			if uploaded {
				s.engine.Flush(t.Context())
			}
			if err := s.Undo(token); err != nil {
				t.Fatal(err)
			}
			if labelsOf(t, s, "inbox") != "INBOX" || labelsOf(t, s, "archived") != "Label_1" {
				t.Fatalf("inbox %q, archived %q", labelsOf(t, s, "inbox"), labelsOf(t, s, "archived"))
			}
			if !uploaded && s.store.PendingMutations() != 0 {
				t.Fatal("nothing should be left to upload")
			}
			s.engine.Flush(t.Context())
		}
		undo(s.ModifyThreads(refs, []string{"SPAM"}, []string{"INBOX"}))
		undo(s.TrashThreads(refs))
	}
}

func TestMoveToInboxFromTrash(t *testing.T) {
	s := syncService(t, &mailbox{})
	token, err := s.UntrashThreads([]model.ThreadRef{cached(t, s, "m1", "TRASH")})
	if err != nil || labelsOf(t, s, "m1") != "INBOX" {
		t.Fatal(err, labelsOf(t, s, "m1"))
	}
	if err := s.Undo(token); err != nil || labelsOf(t, s, "m1") != "TRASH" {
		t.Fatal(err, labelsOf(t, s, "m1"))
	}
}

func TestForwardedFilesSurviveADraftSave(t *testing.T) {
	s, g, _ := sendService(t)
	downloads := 0
	g.before = func(path string) (*http.Response, error) {
		if path != "GET messages/orig/attachments/att" {
			return nil, nil
		}
		if downloads++; downloads > 1 {
			return answer(404, `{}`), nil // Gmail replaced the draft's message
		}
		return answer(200, `{"data":"`+base64.URLEncoding.EncodeToString([]byte("the file"))+`"}`), nil
	}
	in := mailTo("")
	in.To = append(in.To, "half-typed")
	in.Attachments = []model.AttachmentInput{{Name: "plan.txt", MimeType: "text/plain", Size: 8, AccountID: "a1", MessageID: "orig", AttachmentID: "att"}}
	id, err := s.SaveDraft(t.Context(), in)
	if err != nil {
		t.Fatal(err)
	}
	in.To, in.DraftID = in.To[:1], id
	mustSend(t, s, in)
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 1, 0)
	raw, _ := base64.URLEncoding.DecodeString(g.sent[0])
	if !strings.Contains(string(raw), base64.StdEncoding.EncodeToString([]byte("the file"))) {
		t.Fatalf("the file is missing:\n%s", raw)
	}
}

func TestApprovingAChangedDraftIsRefused(t *testing.T) {
	s, g, _ := sendService(t)
	item, err := agentq.Submit(s.store, s.dataDir, agentq.Request{To: []string{"b@example.com"}, Subject: "Hello", Text: "Hi"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := agentq.Revise(s.store, s.dataDir, item.ID, agentq.Request{To: []string{"c@example.com"}}, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ApproveQueueItem(item.ID, item.Revision); err == nil {
		t.Fatal("approved a version nobody looked at")
	}
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 0, 0)
	if _, err := s.ApproveQueueItem(item.ID, item.Revision+1); err != nil {
		t.Fatal(err)
	}
}

func TestQuittingSendsWhatWaits(t *testing.T) {
	s, g, _ := sendService(t)
	prefs, _ := s.store.Preferences()
	prefs.UndoSendSeconds = 30
	_ = s.store.SetPreferences(prefs)
	mustSend(t, s, mailTo(""))
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 0, 1)
	if n := s.engine.Drain(t.Context()); n != 0 {
		t.Fatalf("%d left", n)
	}
	expectSent(t, s, g, 1, 0)

	g.tokenErr = errors.New("keyring is locked")
	mustSend(t, s, mailTo(""))
	if n := s.engine.Drain(t.Context()); n != 1 {
		t.Fatalf("%d left, want 1", n)
	}
}

// Mail goes out while a sync is still running.
func TestUploadsDontWaitForASync(t *testing.T) {
	s, g, _ := sendService(t)
	release := make(chan struct{})
	started := make(chan struct{})
	sent := make(chan struct{}, 1)
	g.before = func(path string) (*http.Response, error) {
		switch path {
		case "GET labels":
			select {
			case <-started:
			default:
				close(started)
			}
			<-release
		case "POST drafts/send":
			sent <- struct{}{}
		}
		return nil, nil
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { s.engine.Run(ctx, func() time.Duration { return time.Hour }); close(done) }()
	s.engine.SyncSoon()
	<-started
	mustSend(t, s, mailTo(""))
	select {
	case <-sent:
	case <-time.After(5 * time.Second):
		t.Error("the sync held up sending")
	}
	close(release)
	cancel()
	<-done
	time.Sleep(50 * time.Millisecond)
}

func TestSearchSaysWhatItCouldntReach(t *testing.T) {
	s := syncService(t, &mailbox{fail: map[string]int{"GET messages": 400}})
	cached(t, s, "invoice", "INBOX")
	page, err := s.Search(t.Context(), "", "invoice", 60)
	if err != nil || len(page.Threads) != 1 || len(page.Local) != 1 || page.Local[0].AccountID != "a1" {
		t.Fatalf("%+v %v", page, err)
	}
	_, _ = s.store.SetNeedsReauth("a1", true)
	if page, err = s.Search(t.Context(), "", "invoice", 60); err != nil || len(page.Threads) != 1 || len(page.Local) != 1 {
		t.Fatalf("account to reconnect: %+v %v", page, err)
	}
}

func TestThreadSaysWhyItIsIncomplete(t *testing.T) {
	s := syncService(t, &mailbox{fail: map[string]int{"GET threads/t-m1": 403}})
	ref := cached(t, s, "m1", "INBOX")
	thread, err := s.GetThread(t.Context(), ref.AccountID, ref.ThreadID)
	if err != nil || len(thread.Messages) != 1 || thread.Error == "" {
		t.Fatalf("%+v %v", thread, err)
	}
}

// Mail stored before senders were checked is fetched once more when opened, and
// still shows when that isn't possible.
func TestStoredMailGetsItsSenderChecked(t *testing.T) {
	b := &mailbox{fail: map[string]int{"GET threads/t-m1": 500}}
	s, g, _ := sendService(t)
	g.before = func(path string) (*http.Response, error) {
		if path == "GET threads/t-m1" && b.fail[path] == 0 {
			b.calls = append(b.calls, path)
			return answer(200, `{"messages":[{"id":"m1","threadId":"t-m1","labelIds":["INBOX"],"internalDate":"1767268800000","payload":{"mimeType":"text/plain","body":{"data":"SGk"},"headers":[
				{"name":"From","value":"ana@example.com"},{"name":"Authentication-Results","value":"mx.google.com; dmarc=pass header.from=example.com"}]}}]}`), nil
		}
		return b.handle(path)
	}
	ref := cached(t, s, "m1", "INBOX")
	if err := s.store.SaveBody("a1", "m1", "", "Hi", nil); err != nil {
		t.Fatal(err)
	}
	thread, err := s.GetThread(t.Context(), ref.AccountID, ref.ThreadID)
	if err != nil || thread.Error != "" || thread.Messages[0].BodyText != "Hi" || thread.Messages[0].SenderCheck != "" {
		t.Fatalf("%+v %v", thread, err)
	}
	b.fail, b.calls = nil, nil
	for range 2 {
		thread, err = s.GetThread(t.Context(), ref.AccountID, ref.ThreadID)
		if err != nil || thread.Messages[0].SenderCheck != "pass" {
			t.Fatalf("%+v %v", thread, err)
		}
	}
	if len(b.calls) != 1 {
		t.Fatalf("fetched %v", b.calls)
	}
}

func TestOpenPathStaysInDownloads(t *testing.T) {
	t.Setenv("XDG_DOWNLOAD_DIR", filepath.Join(t.TempDir(), "Downloads"))
	s := &MailService{}
	for _, p := range []string{paths.Downloads() + "-other/file", paths.Downloads() + "/../file", paths.Downloads(), "/etc/passwd"} {
		if s.OpenPath(p) == nil {
			t.Errorf("%s accepted", p)
		}
	}
}

func TestInstallCLIKeepsOtherFiles(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	dir := filepath.Dir(cliInstallPath())
	cli := filepath.Join(t.TempDir(), cliName)
	for _, d := range []string{dir, filepath.Dir(cli)} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(cli, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", filepath.Dir(cli))
	s := &MailService{}
	if err := os.Symlink("/nowhere/claymail", cliInstallPath()); err != nil {
		t.Fatal(err)
	}
	if info := s.CLIInfo(); info.Installed || !info.Broken {
		t.Fatalf("a dead link counts as installed: %+v", info)
	}
	if info, err := s.InstallCLI(); err != nil || !info.Installed || info.Broken {
		t.Fatalf("%+v %v", info, err)
	}
	_ = os.Remove(cliInstallPath())
	if err := os.WriteFile(cliInstallPath(), []byte("mine"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := s.InstallCLI(); err == nil {
		t.Fatal("replaced a file that isn't ours")
	}
	if data, _ := os.ReadFile(cliInstallPath()); string(data) != "mine" {
		t.Fatal("the file changed")
	}
}

// A link into an AppImage would be dead once the app quits.
func TestInstallCLICopiesFromAppImage(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	runFromAppImage(t, "/opt/clay-mail.AppImage")
	cli := filepath.Join(t.TempDir(), cliName)
	t.Setenv("PATH", filepath.Dir(cli))
	s := &MailService{dataDir: t.TempDir()}
	for _, content := range []string{"one", "two"} { // the second is an update
		if err := os.WriteFile(cli, []byte(content), 0o755); err != nil {
			t.Fatal(err)
		}
		if info := s.CLIInfo(); info.Installed || info.Blocked {
			t.Fatalf("before installing %s: %+v", content, info)
		}
		if info, err := s.InstallCLI(); err != nil || !info.Installed {
			t.Fatalf("%+v %v", info, err)
		}
		if link, err := os.Lstat(cliInstallPath()); err != nil || !link.Mode().IsRegular() {
			t.Fatalf("not a copy: %v %v", link, err)
		}
		if data, _ := os.ReadFile(cliInstallPath()); string(data) != content {
			t.Fatalf("installed %q", data)
		}
	}
	_ = os.WriteFile(cliInstallPath(), []byte("mine"), 0o755)
	if _, err := s.InstallCLI(); err == nil {
		t.Fatal("replaced a file that isn't ours")
	}
}

func TestRemoveFromHistoryDeletesFiles(t *testing.T) {
	s, g, _ := sendService(t)
	file := filepath.Join(t.TempDir(), "a.txt")
	_ = os.WriteFile(file, []byte("x"), 0o600)
	item, err := agentq.Submit(s.store, s.dataDir, agentq.Request{To: []string{"b@example.com"}, Subject: "Hello", Text: "Hi", Attach: []string{file}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ApproveQueueItem(item.ID, item.Revision); err != nil {
		t.Fatal(err)
	}
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 1, 0)
	if err := s.DeleteQueueItem(item.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(paths.QueueAttachments(s.dataDir, item.ID)); !os.IsNotExist(err) {
		t.Fatal("the stored copy is still there")
	}
}
