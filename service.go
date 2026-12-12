package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/Jishnu-Prasad888/my-mail/internal/agentq"
	"github.com/Jishnu-Prasad888/my-mail/internal/auth"
	"github.com/Jishnu-Prasad888/my-mail/internal/gmail"
	"github.com/Jishnu-Prasad888/my-mail/internal/google"
	"github.com/Jishnu-Prasad888/my-mail/internal/model"
	"github.com/Jishnu-Prasad888/my-mail/internal/paths"
	"github.com/Jishnu-Prasad888/my-mail/internal/store"
	"github.com/Jishnu-Prasad888/my-mail/internal/syncer"
)

// How long Undo stays available for actions other than sending.
const undoWindow = 10 * time.Second

// MailService is the API the frontend calls.
type MailService struct {
	store   *store.Store
	auth    *auth.Service
	engine  *syncer.Engine
	dataDir string
	desktop *Desktop

	prefsMu  sync.Mutex
	authMu   sync.Mutex
	cancelMu sync.Mutex
	cancel   context.CancelFunc

	undoMu   sync.Mutex
	undoNext int64
	undos    map[int64]undoEntry
}

func (s *MailService) ServiceName() string { return "MailService" }

// ---- Errors -----------------------------------------------------------------

// userError turns internal errors into messages fit to show.
func userError(err error) error {
	if err == nil {
		return nil
	}
	var v *model.ValidationError
	if errors.As(err, &v) {
		return errors.New(v.Message)
	}
	if errors.Is(err, model.ErrNotFound) {
		return errors.New("That item no longer exists. It may have been deleted elsewhere.")
	}
	if errors.Is(err, auth.ErrCancelled) || errors.Is(err, context.Canceled) {
		return errors.New("cancelled")
	}
	if api, ok := google.AsAPIError(err); ok {
		return errors.New(api.Message)
	}
	return err
}

// ---- Snapshot ---------------------------------------------------------------

func (s *MailService) Bootstrap() (model.AppSnapshot, error) {
	prefs, err := s.store.Preferences()
	if err != nil {
		return model.AppSnapshot{}, userError(err)
	}
	accounts, err := s.store.Accounts()
	if err != nil {
		return model.AppSnapshot{}, userError(err)
	}
	labels, err := s.store.Labels()
	if err != nil {
		return model.AppSnapshot{}, userError(err)
	}
	state, err := s.store.SyncOverview()
	if err != nil {
		return model.AppSnapshot{}, userError(err)
	}
	counts, err := s.store.QueueCounts()
	if err != nil {
		return model.AppSnapshot{}, userError(err)
	}
	return model.AppSnapshot{
		Accounts:           accounts,
		Labels:             labels,
		Preferences:        prefs,
		OAuthConfiguration: s.auth.Configuration(),
		SyncState:          state,
		Queue:              counts,
	}, nil
}

// me maps account ids to their addresses, to show "me" in lists.
func (s *MailService) me() map[string]string {
	out := map[string]string{}
	if accounts, err := s.store.Accounts(); err == nil {
		for _, a := range accounts {
			out[a.ID] = a.Email
		}
	}
	return out
}

// ---- Reading ----------------------------------------------------------------

func (s *MailService) ListThreads(q model.ThreadQuery) (model.ThreadPage, error) {
	if q.LabelID == "" {
		q.LabelID = "INBOX"
	}
	page, err := s.store.ListThreads(q, s.me())
	if err != nil {
		return page, userError(err)
	}
	accounts, _ := s.store.Accounts()
	for _, a := range accounts {
		if (q.AccountID == "" || q.AccountID == a.ID) && s.engine.HasMore(a.ID, q.LabelID) {
			page.MoreRemote = true
		}
	}
	return page, nil
}

// LoadOlder fetches the next page of older mail from Gmail. It returns
// whether Gmail has more still.
func (s *MailService) LoadOlder(ctx context.Context, accountID, labelID string) (bool, error) {
	accounts, err := s.store.Accounts()
	if err != nil {
		return false, userError(err)
	}
	more := false
	var firstErr error
	for _, a := range accounts {
		if accountID != "" && a.ID != accountID || a.NeedsReauth {
			continue
		}
		_, m, err := s.engine.LoadMore(ctx, a.ID, labelID)
		more = more || m
		if err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return more, userError(firstErr)
}

// Search runs a Gmail search (full Gmail syntax) and falls back to the local
// cache when offline.
func (s *MailService) Search(ctx context.Context, accountID, query string) ([]model.ThreadSummary, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return []model.ThreadSummary{}, nil
	}
	accounts, err := s.store.Accounts()
	if err != nil {
		return nil, userError(err)
	}
	var mu sync.Mutex
	var refs []model.ThreadRef
	var wg sync.WaitGroup
	failed := false
	for _, a := range accounts {
		if accountID != "" && a.ID != accountID || a.NeedsReauth {
			continue
		}
		wg.Go(func() {
			r, err := s.engine.Search(ctx, a.ID, query, 60)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				failed = true
				return
			}
			refs = append(refs, r...)
		})
	}
	wg.Wait()
	if failed && len(refs) == 0 {
		threads, err := s.store.SearchLocal(accountID, query, 100, s.me())
		return threads, userError(err)
	}
	threads, err := s.store.ThreadSummaries(refs, s.me())
	if err != nil {
		return nil, userError(err)
	}
	slices.SortStableFunc(threads, func(a, b model.ThreadSummary) int { return strings.Compare(b.Date, a.Date) })
	return threads, nil
}

// GetThread returns a conversation with bodies, fetching them if needed.
func (s *MailService) GetThread(ctx context.Context, accountID, threadID string) (model.Thread, error) {
	msgs, err := s.store.ThreadMessages(accountID, threadID, true)
	if err != nil {
		return model.Thread{}, userError(err)
	}
	missing := len(msgs) == 0
	for _, m := range msgs {
		if !m.BodyLoaded {
			missing = true
		}
	}
	if missing {
		fctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		ferr := s.engine.FetchThread(fctx, accountID, threadID)
		cancel()
		if ferr != nil && len(msgs) == 0 {
			return model.Thread{}, userError(ferr)
		}
		if ferr == nil {
			if msgs, err = s.store.ThreadMessages(accountID, threadID, true); err != nil {
				return model.Thread{}, userError(err)
			}
		}
	}
	t := model.Thread{AccountID: accountID, ThreadID: threadID, Messages: msgs, LabelIDs: []string{}}
	for _, m := range msgs {
		if t.Subject == "" {
			t.Subject = m.Subject
		}
		for _, l := range m.LabelIDs {
			if !slices.Contains(t.LabelIDs, l) {
				t.LabelIDs = append(t.LabelIDs, l)
			}
		}
	}
	return t, nil
}

func (s *MailService) Contacts(query string) ([]model.Address, error) {
	c, err := s.store.Contacts(query, 8)
	return c, userError(err)
}

// ---- Organising -------------------------------------------------------------

type undoEntry struct {
	kind      string // "modify" | "send" | "queue-send"
	created   time.Time
	mutations []int64
	// inverse changes, applied when the upload already happened
	inverse []inverseOp
	queueID string
}

type inverseOp struct {
	accountID   string
	op          string
	ids         []string
	add, remove []string
}

func (s *MailService) remember(e undoEntry) int64 {
	s.undoMu.Lock()
	defer s.undoMu.Unlock()
	if s.undos == nil {
		s.undos = map[int64]undoEntry{}
	}
	for k, v := range s.undos {
		if time.Since(v.created) > time.Minute {
			delete(s.undos, k)
		}
	}
	s.undoNext++
	e.created = time.Now()
	s.undos[s.undoNext] = e
	return s.undoNext
}

// messageIDs expands thread refs into message ids per account.
func (s *MailService) messageIDs(threads []model.ThreadRef, includeHidden bool) (map[string][]string, error) {
	out := map[string][]string{}
	for _, t := range threads {
		ids, err := s.store.ThreadMessageIDs(t.AccountID, t.ThreadID, includeHidden)
		if err != nil {
			return nil, err
		}
		out[t.AccountID] = append(out[t.AccountID], ids...)
	}
	return out, nil
}

func (s *MailService) changed(kinds ...string) {
	s.desktop.Emit("data-changed", kinds)
	s.desktop.UpdateTray()
}

// applyModify changes labels locally and queues the upload.
func (s *MailService) applyModify(byAccount map[string][]string, op string, add, remove []string) (int64, error) {
	entry := undoEntry{kind: "modify"}
	for accountID, ids := range byAccount {
		if len(ids) == 0 {
			continue
		}
		var changed []string
		var err error
		switch op {
		case "trash":
			changed, err = s.store.ModifyLabels(accountID, ids, []string{"TRASH"}, nil)
		case "untrash":
			changed, err = s.store.ModifyLabels(accountID, ids, nil, []string{"TRASH"})
		default:
			changed, err = s.store.ModifyLabels(accountID, ids, add, remove)
		}
		if err != nil {
			return 0, userError(err)
		}
		if len(changed) == 0 {
			continue
		}
		id, err := s.store.Enqueue(store.Mutation{AccountID: accountID, Op: op, Payload: model.JSON{"ids": changed, "add": add, "remove": remove}}, 0)
		if err != nil {
			return 0, userError(err)
		}
		entry.mutations = append(entry.mutations, id)
		inv := inverseOp{accountID: accountID, op: "modify", ids: changed, add: remove, remove: add}
		switch op {
		case "trash":
			inv.op = "untrash"
		case "untrash":
			inv.op = "trash"
		}
		entry.inverse = append(entry.inverse, inv)
	}
	s.engine.FlushSoon(400 * time.Millisecond)
	s.changed("messages", "labels")
	if len(entry.inverse) == 0 {
		return 0, nil
	}
	return s.remember(entry), nil
}

// ModifyThreads adds and removes labels on whole conversations: archive is
// remove INBOX, mark read is remove UNREAD, and so on.
func (s *MailService) ModifyThreads(threads []model.ThreadRef, add, remove []string) (int64, error) {
	hidden := slices.Contains(remove, "SPAM") || slices.Contains(remove, "TRASH") || slices.Contains(add, "SPAM")
	byAccount, err := s.messageIDs(threads, hidden)
	if err != nil {
		return 0, userError(err)
	}
	return s.applyModify(byAccount, "modify", nonNil(add), nonNil(remove))
}

// ModifyMessages changes labels on single messages (star, mark unread).
func (s *MailService) ModifyMessages(messages []model.MessageRef, add, remove []string) (int64, error) {
	byAccount := map[string][]string{}
	for _, m := range messages {
		byAccount[m.AccountID] = append(byAccount[m.AccountID], m.MessageID)
	}
	return s.applyModify(byAccount, "modify", nonNil(add), nonNil(remove))
}

// StarThread stars the newest message, or unstars every message.
func (s *MailService) StarThread(thread model.ThreadRef, starred bool) error {
	msgs, err := s.store.ThreadMessages(thread.AccountID, thread.ThreadID, false)
	if err != nil || len(msgs) == 0 {
		return userError(err)
	}
	if starred {
		_, err = s.ModifyMessages([]model.MessageRef{{AccountID: thread.AccountID, MessageID: msgs[len(msgs)-1].ID}}, []string{"STARRED"}, nil)
		return err
	}
	_, err = s.ModifyThreads([]model.ThreadRef{thread}, nil, []string{"STARRED"})
	return err
}

func (s *MailService) TrashThreads(threads []model.ThreadRef) (int64, error) {
	byAccount, err := s.messageIDs(threads, false)
	if err != nil {
		return 0, userError(err)
	}
	return s.applyModify(byAccount, "trash", nil, nil)
}

func (s *MailService) UntrashThreads(threads []model.ThreadRef) (int64, error) {
	byAccount, err := s.messageIDs(threads, true)
	if err != nil {
		return 0, userError(err)
	}
	return s.applyModify(byAccount, "untrash", nil, nil)
}

// DeleteForever permanently deletes conversations. It can't be undone.
func (s *MailService) DeleteForever(threads []model.ThreadRef) error {
	byAccount, err := s.messageIDs(threads, true)
	if err != nil {
		return userError(err)
	}
	for accountID, ids := range byAccount {
		for _, id := range ids {
			_ = s.store.DeleteMessage(accountID, id)
		}
		if _, err := s.store.Enqueue(store.Mutation{AccountID: accountID, Op: "delete", Payload: model.JSON{"ids": ids}}, 0); err != nil {
			return userError(err)
		}
	}
	s.engine.FlushSoon(300 * time.Millisecond)
	s.changed("messages", "labels")
	return nil
}

// Undo reverses an action or cancels a send that is still waiting.
func (s *MailService) Undo(token int64) error {
	s.undoMu.Lock()
	e, ok := s.undos[token]
	delete(s.undos, token)
	s.undoMu.Unlock()
	if !ok {
		return errors.New("This can't be undone anymore")
	}
	switch e.kind {
	case "send", "queue-send":
		for _, id := range e.mutations {
			if _, ok, err := s.store.CancelMutation(id); err != nil {
				return userError(err)
			} else if !ok {
				return errors.New("Too late, the message is already on its way")
			}
		}
		if e.queueID != "" {
			if _, err := s.store.TransitionQueue(e.queueID, store.QueueTransition{To: model.QueuePending, From: []string{model.QueueSending}}); err != nil {
				return userError(err)
			}
			s.changed("queue")
		}
		return nil
	}
	pending := map[int64]bool{}
	for _, id := range e.mutations {
		if _, ok, _ := s.store.CancelMutation(id); ok {
			pending[id] = true
		}
	}
	for i, inv := range e.inverse {
		switch inv.op {
		case "untrash":
			_, _ = s.store.ModifyLabels(inv.accountID, inv.ids, nil, []string{"TRASH"})
		case "trash":
			_, _ = s.store.ModifyLabels(inv.accountID, inv.ids, []string{"TRASH"}, nil)
		default:
			_, _ = s.store.ModifyLabels(inv.accountID, inv.ids, inv.add, inv.remove)
		}
		if i < len(e.mutations) && pending[e.mutations[i]] {
			continue // never uploaded; reverting locally is enough
		}
		if _, err := s.store.Enqueue(store.Mutation{AccountID: inv.accountID, Op: inv.op, Payload: model.JSON{"ids": inv.ids, "add": nonNil(inv.add), "remove": nonNil(inv.remove)}}, 0); err != nil {
			return userError(err)
		}
	}
	s.engine.FlushSoon(300 * time.Millisecond)
	s.changed("messages", "labels")
	return nil
}

func nonNil(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

// ---- Composing --------------------------------------------------------------

func (s *MailService) outgoing(in model.ComposeInput) (gmail.Outgoing, model.Account, error) {
	acc, err := s.store.Account(in.AccountID)
	if err != nil {
		return gmail.Outgoing{}, acc, err
	}
	out := gmail.Outgoing{
		From:       model.Address{Name: acc.DisplayName, Email: acc.Email},
		Subject:    in.Subject,
		HTML:       in.HTML,
		Text:       in.Text,
		InReplyTo:  in.InReplyTo,
		References: in.References,
	}
	if out.To, err = model.NormalizeRecipients(in.To); err != nil {
		return out, acc, err
	}
	if out.Cc, err = model.NormalizeRecipients(in.Cc); err != nil {
		return out, acc, err
	}
	if out.Bcc, err = model.NormalizeRecipients(in.Bcc); err != nil {
		return out, acc, err
	}
	for _, a := range in.Attachments {
		data, err := base64.StdEncoding.DecodeString(a.Data)
		if err != nil {
			return out, acc, model.Invalid("The attachment %s couldn't be read", a.Name)
		}
		out.Attachments = append(out.Attachments, gmail.File{Name: a.Name, MimeType: a.MimeType, Data: data})
	}
	return out, acc, nil
}

// reconnectFirst refuses mail while the account can't send, so the message
// stays in front of the user.
func reconnectFirst(acc model.Account) error {
	return model.Invalid("Google access for %s has expired. Reconnect the account, then send again.", acc.Email)
}

// Send queues a message. It goes out once the undo delay has passed; Undo
// with the returned token cancels it.
func (s *MailService) Send(in model.ComposeInput) (int64, error) {
	if err := in.Validate(); err != nil {
		return 0, userError(err)
	}
	out, acc, err := s.outgoing(in)
	if err != nil {
		return 0, userError(err)
	}
	if acc.NeedsReauth {
		return 0, userError(reconnectFirst(acc))
	}
	raw, err := gmail.Build(out)
	if err != nil {
		return 0, userError(err)
	}
	prefs, _ := s.store.Preferences()
	delay := time.Duration(prefs.UndoSendSeconds) * time.Second
	id, err := s.store.Enqueue(store.Mutation{AccountID: acc.ID, Op: "send", Payload: model.JSON{
		"raw": gmail.EncodeRaw(raw), "threadId": in.ThreadID, "draftId": in.DraftID, "subject": in.Subject,
	}}, delay)
	if err != nil {
		return 0, userError(err)
	}
	s.engine.FlushSoon(delay + 200*time.Millisecond)
	return s.remember(undoEntry{kind: "send", mutations: []int64{id}}), nil
}

// SaveDraft saves the message to Gmail's Drafts and returns the draft id.
func (s *MailService) SaveDraft(ctx context.Context, in model.ComposeInput) (string, error) {
	out, acc, err := s.outgoing(in)
	if err != nil {
		return "", userError(err)
	}
	raw, err := gmail.Build(out)
	if err != nil {
		return "", userError(err)
	}
	id, err := s.engine.SaveDraft(ctx, acc.ID, in.DraftID, in.ThreadID, raw)
	if err == nil {
		s.changed("messages")
	}
	return id, userError(err)
}

func (s *MailService) DiscardDraft(ctx context.Context, accountID, draftID string) error {
	if draftID == "" {
		return nil
	}
	if err := s.engine.DeleteDraft(ctx, accountID, draftID); err != nil {
		return userError(err)
	}
	s.engine.SyncSoon()
	return nil
}

// ---- Attachments ------------------------------------------------------------

// SaveAttachment downloads an attachment to the Downloads folder and returns
// where it was saved.
func (s *MailService) SaveAttachment(ctx context.Context, accountID, messageID, attachmentID, filename string) (string, error) {
	data, err := s.engine.Attachment(ctx, accountID, messageID, attachmentID)
	if err != nil {
		return "", userError(err)
	}
	dir := paths.Downloads()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	name := filepath.Base(strings.ReplaceAll(filename, "\\", "/"))
	if name == "." || name == "/" || name == "" {
		name = "attachment"
	}
	target := filepath.Join(dir, name)
	ext := filepath.Ext(name)
	for i := 2; ; i++ {
		if _, err := os.Stat(target); os.IsNotExist(err) {
			break
		}
		target = filepath.Join(dir, fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(name, ext), i, ext))
	}
	if err := os.WriteFile(target, data, 0o644); err != nil {
		return "", err
	}
	return target, nil
}

// OpenPath opens a downloaded file with the system's default app.
func (s *MailService) OpenPath(path string) error {
	if !strings.HasPrefix(filepath.Clean(path), filepath.Clean(paths.Downloads())) {
		return errors.New("Only downloaded files can be opened")
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", path)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", path)
	default:
		cmd = exec.Command("xdg-open", path)
	}
	return cmd.Start()
}

// ---- Agent queue ------------------------------------------------------------

func (s *MailService) ListQueue(statuses []string) ([]model.QueueItem, error) {
	items, err := s.store.QueueItems(statuses...)
	return items, userError(err)
}

// ApproveQueueItem sends a pending (or edited, rejected) item. It returns an
// undo token; the send waits for the undo delay like any other.
func (s *MailService) ApproveQueueItem(id string) (int64, error) {
	item, err := s.store.TransitionQueue(id, store.QueueTransition{To: model.QueueSending, From: []string{model.QueuePending, model.QueueRejected}})
	if err != nil {
		return 0, userError(err)
	}
	fail := func(err error) (int64, error) {
		msg := userError(err).Error()
		_, _ = s.store.TransitionQueue(id, store.QueueTransition{To: model.QueuePending, From: []string{model.QueueSending}, Error: &msg})
		s.changed("queue")
		return 0, userError(err)
	}
	acc, err := s.store.Account(item.AccountID)
	if err != nil {
		return fail(model.Invalid("The account %s is no longer signed in", item.FromEmail))
	}
	if acc.NeedsReauth {
		return fail(reconnectFirst(acc))
	}
	out, err := agentq.Outgoing(item, acc)
	if err != nil {
		return fail(err)
	}
	raw, err := gmail.Build(out)
	if err != nil {
		return fail(err)
	}
	prefs, _ := s.store.Preferences()
	delay := time.Duration(prefs.UndoSendSeconds) * time.Second
	mid, err := s.store.Enqueue(store.Mutation{AccountID: acc.ID, Op: "send", Payload: model.JSON{
		"raw": gmail.EncodeRaw(raw), "threadId": item.ThreadID, "subject": item.Subject, "queueId": item.ID,
	}}, delay)
	if err != nil {
		return fail(err)
	}
	s.engine.FlushSoon(delay + 200*time.Millisecond)
	s.changed("queue")
	return s.remember(undoEntry{kind: "queue-send", mutations: []int64{mid}, queueID: item.ID}), nil
}

// RejectQueueItem moves an item to the Rejected pile with optional feedback
// the agent can read with `claymail queue show`.
func (s *MailService) RejectQueueItem(id, feedback string) (model.QueueItem, error) {
	feedback = strings.TrimSpace(feedback)
	item, err := s.store.TransitionQueue(id, store.QueueTransition{To: model.QueueRejected, From: []string{model.QueuePending}, Feedback: &feedback, Decided: true})
	if err == nil {
		s.changed("queue")
	}
	return item, userError(err)
}

// UpdateQueueItem saves the user's edits to a pending or rejected item.
// Attachments with Data are new; those with Path are kept.
func (s *MailService) UpdateQueueItem(id string, in model.QueueInput) (model.QueueItem, error) {
	cur, err := s.store.QueueItem(id)
	if err != nil {
		return cur, userError(err)
	}
	acc, err := s.store.Account(in.AccountID)
	if err != nil {
		return cur, userError(err)
	}
	if in.To, err = model.NormalizeRecipients(in.To); err != nil {
		return cur, userError(err)
	}
	if in.Cc, err = model.NormalizeRecipients(in.Cc); err != nil {
		return cur, userError(err)
	}
	if in.Bcc, err = model.NormalizeRecipients(in.Bcc); err != nil {
		return cur, userError(err)
	}
	var atts []model.AttachmentInput
	for _, a := range in.Attachments {
		if a.Data != "" {
			data, err := base64.StdEncoding.DecodeString(a.Data)
			if err != nil {
				return cur, errors.New("An attachment couldn't be read")
			}
			saved, err := agentq.WriteAttachment(s.dataDir, id, a.Name, data)
			if err != nil {
				return cur, userError(err)
			}
			atts = append(atts, saved)
			continue
		}
		for _, existing := range cur.Attachments {
			if existing.Path == a.Path {
				atts = append(atts, existing)
			}
		}
	}
	in.Attachments = atts
	in.Agent, in.Note = cur.Agent, cur.Note
	if err := in.Validate(); err != nil {
		return cur, userError(err)
	}
	item, err := s.store.UpdateQueueContent(id, in, acc.Email, model.QueuePending, model.QueueRejected)
	if err == nil {
		s.changed("queue")
	}
	return item, userError(err)
}

// RequeueItem moves a rejected item back to the approval queue.
func (s *MailService) RequeueItem(id string) (model.QueueItem, error) {
	item, err := s.store.TransitionQueue(id, store.QueueTransition{To: model.QueuePending, From: []string{model.QueueRejected}})
	if err == nil {
		s.changed("queue")
	}
	return item, userError(err)
}

func (s *MailService) DiscardQueueItem(id string) (model.QueueItem, error) {
	item, err := agentq.Withdraw(s.store, id)
	if err == nil {
		s.changed("queue")
	}
	return item, userError(err)
}

// RestoreQueueItem brings a discarded item back to the Rejected pile.
func (s *MailService) RestoreQueueItem(id string) (model.QueueItem, error) {
	item, err := s.store.TransitionQueue(id, store.QueueTransition{To: model.QueueRejected, From: []string{model.QueueDiscarded}})
	if err == nil {
		s.changed("queue")
	}
	return item, userError(err)
}

// DeleteQueueItem removes a sent or discarded item from the history.
func (s *MailService) DeleteQueueItem(id string) error {
	item, err := s.store.QueueItem(id)
	if err != nil {
		return userError(err)
	}
	if err := s.store.DeleteQueueItem(id); err != nil {
		return userError(err)
	}
	if item.Status == model.QueueDiscarded {
		_ = os.RemoveAll(paths.QueueAttachments(s.dataDir, id))
	}
	s.changed("queue")
	return nil
}

func (s *MailService) QueueCounts() (model.QueueCounts, error) {
	c, err := s.store.QueueCounts()
	return c, userError(err)
}

// ---- Accounts and sign-in ---------------------------------------------------

// StartGoogleAuth runs the browser sign-in. Cancelling the returned promise
// in the frontend cancels the sign-in.
func (s *MailService) StartGoogleAuth(ctx context.Context, loginHint string) (model.Account, error) {
	if !s.authMu.TryLock() {
		s.CancelGoogleAuth()
		s.authMu.Lock()
	}
	ctx, cancel := context.WithCancel(ctx)
	s.cancelMu.Lock()
	s.cancel = cancel
	s.cancelMu.Unlock()
	defer func() {
		cancel()
		s.cancelMu.Lock()
		s.cancel = nil
		s.cancelMu.Unlock()
		s.authMu.Unlock()
	}()
	progress := func(p model.AuthProgress) { s.desktop.Emit("auth-progress", p) }
	account, err := s.auth.Authorize(ctx, auth.Options{
		LoginHint: loginHint,
		OpenURL:   s.desktop.OpenURL,
		Focus:     s.desktop.ShowWindow,
	}, progress)
	if err != nil {
		if errors.Is(err, auth.ErrCancelled) || errors.Is(err, context.Canceled) {
			progress(model.AuthProgress{Stage: "cancelled"})
		} else {
			progress(model.AuthProgress{Stage: "error", Message: userError(err).Error()})
		}
		return model.Account{}, userError(err)
	}
	if err := s.store.UpsertAccount(account); err != nil {
		return model.Account{}, userError(err)
	}
	s.engine.FlushSoon(300 * time.Millisecond) // what waited for the reconnect
	s.changed("accounts")
	progress(model.AuthProgress{Stage: "syncing", Email: account.Email})
	go func() {
		if err := s.engine.SyncAccount(context.Background(), account.ID); err != nil {
			s.desktop.Emit("app-error", userError(err).Error())
		}
		progress(model.AuthProgress{Stage: "done", Email: account.Email})
		s.changed("accounts", "labels", "messages")
	}()
	return account, nil
}

func (s *MailService) CancelGoogleAuth() {
	s.cancelMu.Lock()
	c := s.cancel
	s.cancelMu.Unlock()
	if c != nil {
		c()
	}
}

func (s *MailService) RemoveAccount(ctx context.Context, accountID string) error {
	if err := s.auth.Revoke(ctx, accountID); err != nil {
		return userError(err)
	}
	if err := s.store.RemoveAccount(accountID); err != nil {
		return userError(err)
	}
	s.changed("accounts", "labels", "messages")
	return nil
}

func (s *MailService) SyncNow(ctx context.Context) (model.SyncState, error) {
	if err := s.auth.EnsureConfigured(); err != nil {
		return model.SyncState{}, userError(err)
	}
	summary := s.engine.SyncAll(ctx)
	state, err := s.store.SyncOverview()
	if err != nil {
		return state, userError(err)
	}
	if len(summary.Errors) > 0 && state.Status == "idle" {
		state.Status, state.Message = "error", strings.Join(summary.Errors, "; ")
	}
	s.desktop.UpdateTray()
	return state, nil
}

// ---- Preferences ------------------------------------------------------------

func (s *MailService) UpdatePreferences(input model.Preferences) (model.Preferences, error) {
	s.prefsMu.Lock()
	defer s.prefsMu.Unlock()
	input.Version = model.PreferencesVersion
	input.Normalize()
	if err := input.Validate(); err != nil {
		return model.Preferences{}, userError(err)
	}
	current, err := s.store.Preferences()
	if err != nil {
		return model.Preferences{}, userError(err)
	}
	if current.Autostart != input.Autostart {
		if err := s.desktop.SetAutostart(input.Autostart); err != nil {
			return model.Preferences{}, fmt.Errorf("couldn't change start at sign-in: %w", err)
		}
	}
	if err := s.store.SetPreferences(input); err != nil {
		if current.Autostart != input.Autostart {
			_ = s.desktop.SetAutostart(current.Autostart)
		}
		return model.Preferences{}, userError(err)
	}
	s.desktop.SetRunInBackground(input.RunInBackground)
	s.auth.SetClientID(input.GoogleClientID)
	if input.SyncIntervalMinutes != current.SyncIntervalMinutes {
		s.engine.SyncSoon()
	}
	return input, nil
}

func (s *MailService) UpdateGoogleOAuthConfiguration(clientID, clientSecret string) (model.OAuthConfiguration, error) {
	s.prefsMu.Lock()
	defer s.prefsMu.Unlock()
	prefs, err := s.store.Preferences()
	if err != nil {
		return model.OAuthConfiguration{}, userError(err)
	}
	prefs.GoogleClientID = strings.TrimSpace(clientID)
	if err := prefs.Validate(); err != nil {
		return model.OAuthConfiguration{}, userError(err)
	}
	if strings.TrimSpace(clientSecret) == "" && !s.auth.Configuration().ClientSecretConfigured {
		return model.OAuthConfiguration{}, errors.New("Add the client secret too")
	}
	if strings.TrimSpace(clientSecret) != "" {
		if err := s.auth.SetClientSecret(clientSecret); err != nil {
			return model.OAuthConfiguration{}, userError(err)
		}
	}
	if err := s.store.SetPreferences(prefs); err != nil {
		return model.OAuthConfiguration{}, userError(err)
	}
	s.auth.SetClientID(prefs.GoogleClientID)
	return s.auth.Configuration(), nil
}

// ImportOAuthClientFile reads the client_secret_*.json file Google Cloud
// Console downloads for a Desktop app client.
func (s *MailService) ImportOAuthClientFile(contents string) (model.OAuthConfiguration, error) {
	var file struct {
		Installed *struct {
			ClientID     string `json:"client_id"`
			ClientSecret string `json:"client_secret"`
		} `json:"installed"`
		Web *struct {
			ClientID string `json:"client_id"`
		} `json:"web"`
	}
	if err := json.Unmarshal([]byte(contents), &file); err != nil {
		return model.OAuthConfiguration{}, errors.New("That isn't a Google OAuth client file. Download the JSON from Google Cloud Console → Credentials.")
	}
	if file.Installed == nil {
		if file.Web != nil {
			return model.OAuthConfiguration{}, errors.New("That client is a Web application. Create a Desktop app client instead.")
		}
		return model.OAuthConfiguration{}, errors.New("That file doesn't contain a Desktop app OAuth client.")
	}
	return s.UpdateGoogleOAuthConfiguration(file.Installed.ClientID, file.Installed.ClientSecret)
}

// ---- CLI --------------------------------------------------------------------

const cliName = "claymail"

func cliInstallPath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local", "bin", cliName)
}

// CLIInfo says where the agent CLI is and whether it's on PATH.
func (s *MailService) CLIInfo() model.CLIInfo {
	info := model.CLIInfo{InstallPath: cliInstallPath(), Database: paths.Database(s.dataDir)}
	if exe, err := os.Executable(); err == nil {
		candidate := filepath.Join(filepath.Dir(exe), cliName)
		if runtime.GOOS == "windows" {
			candidate += ".exe"
		}
		if _, err := os.Stat(candidate); err == nil {
			info.Path, info.Found = candidate, true
		}
	}
	if p, err := exec.LookPath(cliName); err == nil {
		info.OnPath = true
		if !info.Found {
			info.Path, info.Found = p, true
		}
	}
	if _, err := os.Lstat(info.InstallPath); err == nil {
		info.Installed = true
	}
	return info
}

// InstallCLI links the CLI into ~/.local/bin.
func (s *MailService) InstallCLI() (model.CLIInfo, error) {
	info := s.CLIInfo()
	if !info.Found {
		return info, errors.New("The claymail binary wasn't found next to the app. Build it with `wails3 task build:cli`.")
	}
	if runtime.GOOS == "windows" {
		return info, errors.New("On Windows, add the app's folder to PATH instead")
	}
	if info.Path == info.InstallPath {
		return info, nil
	}
	if err := os.MkdirAll(filepath.Dir(info.InstallPath), 0o755); err != nil {
		return info, err
	}
	_ = os.Remove(info.InstallPath)
	if err := os.Symlink(info.Path, info.InstallPath); err != nil {
		return info, err
	}
	return s.CLIInfo(), nil
}

// ---- Desktop ----------------------------------------------------------------

// OpenURL opens an https or mailto link in the default browser.
func (s *MailService) OpenURL(link string) error {
	u, err := url.Parse(link)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http" && u.Scheme != "mailto") {
		return errors.New("Only web links can be opened")
	}
	return s.desktop.OpenURL(link)
}

func (s *MailService) AppVersion() string { return version }
