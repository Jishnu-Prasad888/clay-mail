package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/Jishnu-Prasad888/clay-mail/internal/agentq"
	"github.com/Jishnu-Prasad888/clay-mail/internal/google"
	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
	"github.com/Jishnu-Prasad888/clay-mail/internal/store"
	"github.com/Jishnu-Prasad888/clay-mail/internal/syncer"
)

// fakeGmail keeps drafts and sent mail like Gmail does: sending a draft
// removes it.
type fakeGmail struct {
	drafts map[string]string
	sent   []string
	next   int
	// before and after run around a request; a non-nil result replaces the
	// answer. after runs once the request has taken effect.
	before, after func(path string) (*http.Response, error)
	tokenErr      error
}

func answer(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}
}

func (g *fakeGmail) AccessToken(context.Context, string) (string, error) { return "token", g.tokenErr }
func (g *fakeGmail) Invalidate(string)                                   {}

func (g *fakeGmail) RoundTrip(r *http.Request) (*http.Response, error) {
	path := r.Method + " " + strings.TrimPrefix(r.URL.Path, "/gmail/v1/users/me/")
	if g.before != nil {
		if resp, err := g.before(path); resp != nil || err != nil {
			return resp, err
		}
	}
	resp := g.handle(path, r)
	if g.after != nil {
		if other, err := g.after(path); other != nil || err != nil {
			return other, err
		}
	}
	return resp, nil
}

func (g *fakeGmail) handle(path string, r *http.Request) *http.Response {
	var body struct {
		ID      string               `json:"id"`
		Message struct{ Raw string } `json:"message"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&body)
	}
	switch {
	case path == "POST drafts":
		g.next++
		id := fmt.Sprintf("d%d", g.next)
		g.drafts[id] = body.Message.Raw
		return answer(200, `{"id":"`+id+`"}`)
	case path == "POST drafts/send":
		raw, ok := g.drafts[body.ID]
		if !ok {
			return answer(404, `{"error":{"message":"Requested entity was not found."}}`)
		}
		delete(g.drafts, body.ID)
		g.sent = append(g.sent, raw)
		return answer(200, `{"id":"m1","threadId":"t1"}`)
	case strings.HasPrefix(path, "PUT drafts/"):
		id := strings.TrimPrefix(path, "PUT drafts/")
		if _, ok := g.drafts[id]; !ok {
			return answer(404, `{}`)
		}
		g.drafts[id] = body.Message.Raw
		return answer(200, `{"id":"`+id+`"}`)
	case strings.HasPrefix(path, "DELETE drafts/"):
		delete(g.drafts, strings.TrimPrefix(path, "DELETE drafts/"))
		return answer(204, "")
	}
	return answer(200, `{}`)
}

type quietNotifier struct{ failures []string }

func (n *quietNotifier) SyncState(model.SyncState)              {}
func (n *quietNotifier) DataChanged([]string)                   {}
func (n *quietNotifier) Error(string)                           {}
func (n *quietNotifier) NewMail(model.Account, []model.Message) {}
func (n *quietNotifier) SendFailed(_, message, _ string)        { n.failures = append(n.failures, message) }

func sendService(t *testing.T) (*MailService, *fakeGmail, *quietNotifier) {
	t.Helper()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	g := &fakeGmail{drafts: map[string]string{}}
	transport := http.DefaultTransport
	http.DefaultTransport = g
	t.Cleanup(func() { http.DefaultTransport = transport; st.Close() })
	if err := st.UpsertAccount(model.Account{ID: "a1", Email: "me@example.com"}); err != nil {
		t.Fatal(err)
	}
	prefs, _ := st.Preferences()
	prefs.UndoSendSeconds = 0
	if err := st.SetPreferences(prefs); err != nil {
		t.Fatal(err)
	}
	n := &quietNotifier{}
	return &MailService{store: st, engine: syncer.New(st, google.New(g), n), dataDir: t.TempDir(), desktop: &Desktop{}}, g, n
}

func mailTo(draftID string) model.ComposeInput {
	return model.ComposeInput{AccountID: "a1", To: []string{"b@example.com"}, Subject: "Hello", Text: "Hi", DraftID: draftID}
}

func mustSend(t *testing.T, s *MailService, in model.ComposeInput) int64 {
	t.Helper()
	token, err := s.Send(t.Context(), in)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func expectSent(t *testing.T, s *MailService, g *fakeGmail, sent, waiting int) {
	t.Helper()
	if len(g.sent) != sent || s.store.PendingMutations() != waiting {
		t.Fatalf("sent %d, waiting %d; want %d and %d", len(g.sent), s.store.PendingMutations(), sent, waiting)
	}
}

// retryNow flushes again once the first backoff (1s) has passed.
func retryNow(t *testing.T, s *MailService) {
	t.Helper()
	time.Sleep(1100 * time.Millisecond)
	s.engine.Flush(t.Context())
}

func once(path string, fail func() (*http.Response, error)) func(string) (*http.Response, error) {
	done := false
	return func(p string) (*http.Response, error) {
		if done || p != path {
			return nil, nil
		}
		done = true
		return fail()
	}
}

func TestSendUsesTheComposersDraft(t *testing.T) {
	s, g, _ := sendService(t)
	g.drafts["d9"] = "older text"
	mustSend(t, s, mailTo("d9"))
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 1, 0)
	raw, _ := base64.URLEncoding.DecodeString(g.sent[0])
	if len(g.drafts) != 0 || !strings.Contains(string(raw), "Subject: Hello") {
		t.Fatalf("drafts left %v, sent %q", g.drafts, raw)
	}
}

func TestSendRecreatesADeletedDraft(t *testing.T) {
	s, g, _ := sendService(t)
	mustSend(t, s, mailTo("gone"))
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 1, 0)

	// Deleted between saving and sending.
	g.before = once("POST drafts/send", func() (*http.Response, error) { clear(g.drafts); return nil, nil })
	mustSend(t, s, mailTo(""))
	s.engine.Flush(t.Context())
	retryNow(t, s)
	expectSent(t, s, g, 2, 0)
}

func TestSendOnceWhenTheAnswerIsLost(t *testing.T) {
	for name, fail := range map[string]func() (*http.Response, error){
		"connection reset": func() (*http.Response, error) { return nil, errors.New("connection reset by peer") },
		"bad gateway":      func() (*http.Response, error) { return answer(502, `{}`), nil },
	} {
		t.Run(name, func(t *testing.T) {
			s, g, _ := sendService(t)
			g.after = once("POST drafts/send", fail)
			token := mustSend(t, s, mailTo(""))
			s.engine.Flush(t.Context())
			expectSent(t, s, g, 1, 1)
			if s.Undo(token) == nil {
				t.Fatal("undo must not claim success for mail that may be out")
			}
			retryNow(t, s)
			expectSent(t, s, g, 1, 0)
		})
	}
}

func TestSendRetriesWhenItNeverArrived(t *testing.T) {
	s, g, _ := sendService(t)
	g.before = once("POST drafts/send", func() (*http.Response, error) { return answer(503, `{}`), nil })
	mustSend(t, s, mailTo(""))
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 0, 1)
	retryNow(t, s)
	expectSent(t, s, g, 1, 0)
}

func TestQuitWhileSending(t *testing.T) {
	for name, arrived := range map[string]bool{"before it arrives": false, "after it arrives": true} {
		t.Run(name, func(t *testing.T) {
			s, g, n := sendService(t)
			ctx, quit := context.WithCancel(t.Context())
			stop := once("POST drafts/send", func() (*http.Response, error) { quit(); return nil, context.Canceled })
			if arrived {
				g.after = stop
			} else {
				g.before = stop
			}
			mustSend(t, s, mailTo(""))
			s.engine.Flush(ctx)
			if s.store.PendingMutations() != 1 || len(n.failures) != 0 {
				t.Fatalf("waiting %d, failures %v", s.store.PendingMutations(), n.failures)
			}
			s.engine.Flush(t.Context()) // the next launch
			expectSent(t, s, g, 1, 0)
		})
	}
}

func TestCrashWhileSending(t *testing.T) {
	s, g, _ := sendService(t)
	mustSend(t, s, mailTo(""))
	due, _ := s.store.DueMutations(1)
	if ok, err := s.store.ClaimMutation(due[0].ID); !ok || err != nil {
		t.Fatal(ok, err)
	}
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 0, 1)
	if err := s.store.ReleaseMutations(); err != nil { // what Run does first
		t.Fatal(err)
	}
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 1, 0)
}

func TestUndoDuringTheRequest(t *testing.T) {
	s, g, _ := sendService(t)
	item, err := agentq.Submit(s.store, s.dataDir, agentq.Request{To: []string{"b@example.com"}, Subject: "Hello", Text: "Hi"})
	if err != nil {
		t.Fatal(err)
	}
	token, err := s.ApproveQueueItem(item.ID, item.Revision)
	if err != nil {
		t.Fatal(err)
	}
	var undo error
	g.before = once("POST drafts/send", func() (*http.Response, error) { undo = s.Undo(token); return nil, nil })
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 1, 0)
	if item, _ = s.store.QueueItem(item.ID); undo == nil || item.Status != model.QueueSent {
		t.Fatalf("undo error %v, status %s", undo, item.Status)
	}
}

func TestUndoBeforeTheRequest(t *testing.T) {
	s, g, _ := sendService(t)
	if err := s.Undo(mustSend(t, s, mailTo(""))); err != nil {
		t.Fatal(err)
	}
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 0, 0)
}

func TestExpiredSignInKeepsMail(t *testing.T) {
	s, g, n := sendService(t)
	mustSend(t, s, mailTo(""))
	g.tokenErr = &google.APIError{Status: 401, Reason: "invalid_grant", Message: "expired"}
	s.engine.Flush(t.Context())
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 0, 1)
	if len(n.failures) != 1 {
		t.Fatalf("want one notice, got %v", n.failures)
	}
	if _, ok := s.store.NextMutationAt(); ok {
		t.Fatal("parked mail must not keep the upload timer running")
	}
	if _, err := s.Send(t.Context(), mailTo("")); err == nil {
		t.Fatal("new mail must be refused until the account is reconnected")
	}
	g.tokenErr = nil
	if err := s.store.UpsertAccount(model.Account{ID: "a1", Email: "me@example.com"}); err != nil { // reconnect
		t.Fatal(err)
	}
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 1, 0)
}

func TestLockedKeyringKeepsMail(t *testing.T) {
	s, g, _ := sendService(t)
	g.tokenErr = errors.New("keyring is locked")
	mustSend(t, s, mailTo(""))
	s.engine.Flush(t.Context())
	expectSent(t, s, g, 0, 1)
	g.tokenErr = nil
	retryNow(t, s)
	expectSent(t, s, g, 1, 0)
}

func TestRefusedMailIsKeptSomewhere(t *testing.T) {
	refuse := func(path string) func(string) (*http.Response, error) {
		return func(p string) (*http.Response, error) {
			if p == path {
				return answer(400, `{"error":{"message":"Invalid To header"}}`), nil
			}
			return nil, nil
		}
	}
	t.Run("as a draft", func(t *testing.T) {
		s, g, _ := sendService(t)
		g.before = refuse("POST drafts/send")
		mustSend(t, s, mailTo(""))
		s.engine.Flush(t.Context())
		expectSent(t, s, g, 0, 0)
		if len(g.drafts) != 1 {
			t.Fatal("the draft is gone")
		}
	})
	t.Run("as a file", func(t *testing.T) {
		dir := t.TempDir()
		t.Setenv("XDG_DOWNLOAD_DIR", dir)
		s, g, _ := sendService(t)
		g.before = refuse("POST drafts")
		mustSend(t, s, mailTo(""))
		s.engine.Flush(t.Context())
		expectSent(t, s, g, 0, 0)
		if files, _ := os.ReadDir(dir); len(files) != 1 {
			t.Fatalf("want one saved message, got %v", files)
		}
	})
	t.Run("in the approval queue", func(t *testing.T) {
		s, g, _ := sendService(t)
		g.before = refuse("POST drafts/send")
		item, err := agentq.Submit(s.store, s.dataDir, agentq.Request{To: []string{"b@example.com"}, Subject: "Hello", Text: "Hi"})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.ApproveQueueItem(item.ID, item.Revision); err != nil {
			t.Fatal(err)
		}
		s.engine.Flush(t.Context())
		if item, _ = s.store.QueueItem(item.ID); item.Status != model.QueuePending || item.Error == "" || len(g.drafts) != 0 {
			t.Fatalf("status %s, error %q, drafts %v", item.Status, item.Error, g.drafts)
		}
	})
}

func TestSaveDraftRetriesServerErrors(t *testing.T) {
	s, g, _ := sendService(t)
	g.before = once("POST drafts", func() (*http.Response, error) { return answer(502, `{}`), nil })
	if id, err := s.SaveDraft(t.Context(), mailTo("")); err != nil || id == "" {
		t.Fatalf("id %q, err %v", id, err)
	}
}
