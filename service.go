package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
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
	"github.com/Jishnu-Prasad888/my-mail/internal/version"
)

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
	senders, err := s.store.AllowedSenders()
	if err != nil {
		return model.AppSnapshot{}, userError(err)
	}
	return model.AppSnapshot{
		AllowedSenders:     senders,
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

// Search runs a Gmail search (full Gmail syntax) for up to limit messages an
// account. Accounts that can't be reached are searched in the local cache, and
// the result says which.
func (s *MailService) Search(ctx context.Context, accountID, query string, limit int) (model.SearchPage, error) {
	page := model.SearchPage{Threads: []model.ThreadSummary{}, Local: []model.SearchProblem{}}
	query = strings.TrimSpace(query)
	if query == "" {
		return page, nil
	}
	if limit <= 0 || limit > 2000 {
		limit = 60
	}
	accounts, err := s.store.Accounts()
	if err != nil {
		return page, userError(err)
	}
	var mu sync.Mutex
	var refs []model.ThreadRef
	var wg sync.WaitGroup
	for _, a := range accounts {
		if accountID != "" && a.ID != accountID {
			continue
		}
		if a.NeedsReauth {
			page.Local = append(page.Local, model.SearchProblem{AccountID: a.ID, Message: "Google access has expired"})
			continue
		}
		wg.Go(func() {
			r, more, err := s.engine.Search(ctx, a.ID, query, limit)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				reason := userError(err).Error()
				if api, ok := google.AsAPIError(err); ok && api.Offline() {
					reason = "you're offline"
				}
				page.Local = append(page.Local, model.SearchProblem{AccountID: a.ID, Message: reason})
				return
			}
			refs = append(refs, r...)
			page.More = page.More || more
		})
	}
	wg.Wait()
	if ctx.Err() != nil {
		return page, userError(ctx.Err())
	}
	if page.Threads, err = s.store.ThreadSummaries(refs, false, s.me()); err != nil {
		return page, userError(err)
	}
	for _, p := range page.Local {
		found, err := s.store.SearchLocal(p.AccountID, query, limit, s.me())
		if err != nil {
			return page, userError(err)
		}
		page.Threads = append(page.Threads, found...)
		page.More = page.More || len(found) == limit
	}
	slices.SortStableFunc(page.Threads, func(a, b model.ThreadSummary) int { return strings.Compare(b.Date, a.Date) })
	return page, nil
}

// GetThread returns a conversation with bodies, fetching them if needed.
func (s *MailService) GetThread(ctx context.Context, accountID, threadID string) (model.Thread, error) {
	msgs, err := s.store.ThreadMessages(accountID, threadID, true)
	if err != nil {
		return model.Thread{}, userError(err)
	}
	problem := ""
	missing, unchecked := len(msgs) == 0, false
	for _, m := range msgs {
		missing = missing || !m.BodyLoaded
		unchecked = unchecked || m.SenderCheck == ""
	}
	if missing || unchecked {
		wait := 30 * time.Second
		if !missing { // it can be read already; don't hold it up for the check
			wait = 4 * time.Second
		}
		fctx, cancel := context.WithTimeout(ctx, wait)
		ferr := s.engine.FetchThread(fctx, accountID, threadID)
		cancel()
		if ferr != nil && len(msgs) == 0 {
			return model.Thread{}, userError(ferr)
		}
		if ferr != nil {
			if missing {
				problem = userError(ferr).Error()
			}
		} else {
			if msgs, err = s.store.ThreadMessages(accountID, threadID, true); err != nil {
				return model.Thread{}, userError(err)
			}
		}
	}
	t := model.Thread{AccountID: accountID, ThreadID: threadID, Messages: msgs, LabelIDs: []string{}, Error: problem}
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
	steps     []undoStep
	queueID   string
}

// undoStep is one uploaded change and what it did to each message.
type undoStep struct {
	accountID string
	mutation  int64
	changes   []store.LabelChange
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

// messageIDs expands thread refs into message ids per account. Messages in
// Trash and Spam are left out unless includeHidden is set or the conversation
// has no others.
func (s *MailService) messageIDs(threads []model.ThreadRef, includeHidden bool) (map[string][]string, error) {
	out := map[string][]string{}
	for _, t := range threads {
		ids, err := s.store.ThreadMessageIDs(t.AccountID, t.ThreadID, includeHidden)
		if err != nil {
			return nil, err
		}
		if len(ids) == 0 && !includeHidden {
			if ids, err = s.store.ThreadMessageIDs(t.AccountID, t.ThreadID, true); err != nil {
				return nil, err
			}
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
		if err := s.change(&entry, accountID, op, ids, add, remove); err != nil {
			return 0, userError(err)
		}
	}
	return s.finish(entry), nil
}

// finish starts the upload of an action's changes and makes it undoable.
func (s *MailService) finish(entry undoEntry) int64 {
	s.engine.FlushSoon(400 * time.Millisecond)
	s.changed("messages", "labels")
	if len(entry.steps) == 0 {
		return 0
	}
	return s.remember(entry)
}

// change applies one change to messages of an account, queues its upload and
// notes what it did, message by message, in entry.
func (s *MailService) change(entry *undoEntry, accountID, op string, ids, add, remove []string) error {
	switch op {
	case "trash":
		// Gmail takes trashed mail out of the inbox as well.
		add, remove = []string{"TRASH"}, []string{"INBOX"}
	case "untrash":
		add, remove = nil, []string{"TRASH"}
	}
	changes, err := s.store.ModifyLabels(accountID, ids, add, remove)
	if err != nil || len(changes) == 0 {
		return err
	}
	changed := make([]string, len(changes))
	for i, c := range changes {
		changed[i] = c.ID
	}
	id, err := s.store.Enqueue(store.Mutation{AccountID: accountID, Op: op, Payload: model.JSON{"ids": changed, "add": nonNil(add), "remove": nonNil(remove)}}, 0)
	if err != nil {
		return err
	}
	entry.steps = append(entry.steps, undoStep{accountID: accountID, mutation: id, changes: changes})
	return nil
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

// UntrashThreads moves conversations from Trash back to the inbox.
func (s *MailService) UntrashThreads(threads []model.ThreadRef) (int64, error) {
	entry := undoEntry{kind: "modify"}
	for _, t := range threads {
		msgs, err := s.store.ThreadMessages(t.AccountID, t.ThreadID, false)
		if err != nil {
			return 0, userError(err)
		}
		var ids, inbox []string
		for _, m := range msgs {
			if !slices.Contains(m.LabelIDs, "TRASH") {
				continue
			}
			ids = append(ids, m.ID)
			if !slices.Contains(m.LabelIDs, "DRAFT") && !slices.Contains(m.LabelIDs, "SENT") {
				inbox = append(inbox, m.ID)
			}
		}
		if err := s.change(&entry, t.AccountID, "untrash", ids, nil, nil); err != nil {
			return 0, userError(err)
		}
		if err := s.change(&entry, t.AccountID, "modify", inbox, []string{"INBOX"}, nil); err != nil {
			return 0, userError(err)
		}
	}
	return s.finish(entry), nil
}

// DeleteForever permanently deletes the messages of conversations that are in
// Trash or Spam; labelID names one of the two, or neither for both. Other
// messages of the same conversations stay. It can't be undone.
func (s *MailService) DeleteForever(threads []model.ThreadRef, labelID string) error {
	byAccount := map[string][]string{}
	for _, t := range threads {
		msgs, err := s.store.ThreadMessages(t.AccountID, t.ThreadID, false)
		if err != nil {
			return userError(err)
		}
		for _, m := range msgs {
			for _, l := range []string{"TRASH", "SPAM"} {
				if slices.Contains(m.LabelIDs, l) && (labelID == l || labelID != "TRASH" && labelID != "SPAM") {
					byAccount[t.AccountID] = append(byAccount[t.AccountID], m.ID)
					break
				}
			}
		}
	}
	if len(byAccount) == 0 {
		return errors.New("Only mail in Trash or Spam can be deleted forever")
	}
	for accountID, ids := range byAccount {
		if _, err := s.store.Enqueue(store.Mutation{AccountID: accountID, Op: "delete", Payload: model.JSON{"ids": ids}}, 0); err != nil {
			return userError(err)
		}
		for _, id := range ids {
			_ = s.store.DeleteMessage(accountID, id)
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
	for _, step := range slices.Backward(e.steps) {
		if err := s.revert(step); err != nil {
			return userError(err)
		}
	}
	s.engine.FlushSoon(300 * time.Millisecond)
	s.changed("messages", "labels")
	return nil
}

// revert gives each message of a step back the labels it had.
func (s *MailService) revert(step undoStep) error {
	_, waiting, err := s.store.CancelMutation(step.mutation)
	if err != nil {
		return err
	}
	// Messages that changed in the same way go together.
	type group struct{ ids, add, remove []string }
	groups := map[string]*group{}
	var order []string
	for _, c := range step.changes {
		key := strings.Join(c.Removed, ",") + "|" + strings.Join(c.Added, ",")
		if groups[key] == nil {
			groups[key] = &group{add: c.Removed, remove: c.Added}
			order = append(order, key)
		}
		groups[key].ids = append(groups[key].ids, c.ID)
	}
	for _, key := range order {
		g := groups[key]
		if _, err := s.store.ModifyLabels(step.accountID, g.ids, g.add, g.remove); err != nil {
			return err
		}
		if waiting {
			continue // never uploaded; reverting locally is enough
		}
		// TRASH has its own requests.
		upload := func(op string, add, remove []string) error {
			_, err := s.store.Enqueue(store.Mutation{AccountID: step.accountID, Op: op, Payload: model.JSON{"ids": g.ids, "add": nonNil(add), "remove": nonNil(remove)}}, 0)
			return err
		}
		isTrash := func(l string) bool { return l == "TRASH" }
		add, remove := slices.DeleteFunc(slices.Clone(g.add), isTrash), slices.DeleteFunc(slices.Clone(g.remove), isTrash)
		if slices.ContainsFunc(g.remove, isTrash) {
			if err := upload("untrash", nil, nil); err != nil {
				return err
			}
		}
		if len(add)+len(remove) > 0 {
			if err := upload("modify", add, remove); err != nil {
				return err
			}
		}
		if slices.ContainsFunc(g.add, isTrash) {
			if err := upload("trash", nil, nil); err != nil {
				return err
			}
		}
	}
	return nil
}

func nonNil(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

// ---- Composing --------------------------------------------------------------

func (s *MailService) outgoing(ctx context.Context, in model.ComposeInput) (gmail.Outgoing, model.Account, error) {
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
		data, err := s.attachmentBytes(ctx, a)
		if err != nil {
			return out, acc, err
		}
		out.Attachments = append(out.Attachments, gmail.File{Name: a.Name, MimeType: a.MimeType, Data: data})
	}
	return out, acc, nil
}

// attachmentBytes reads an attachment of a message being written: a file
// picked in the composer, or one from a forwarded mail or a reopened draft.
// The latter are kept on disk, because Gmail replaces a draft's message, and
// with it the originals, at every save.
func (s *MailService) attachmentBytes(ctx context.Context, a model.AttachmentInput) ([]byte, error) {
	if a.AttachmentID == "" {
		data, err := base64.StdEncoding.DecodeString(a.Data)
		if err != nil {
			return nil, model.Invalid("The attachment %s couldn't be read", a.Name)
		}
		return data, nil
	}
	dir := paths.ComposeAttachments(s.dataDir)
	key := sha256.Sum256([]byte(a.AccountID + "\x00" + a.MessageID + "\x00" + a.AttachmentID))
	file := filepath.Join(dir, hex.EncodeToString(key[:]))
	if data, err := os.ReadFile(file); err == nil {
		return data, nil
	}
	data, err := s.engine.Attachment(ctx, a.AccountID, a.MessageID, a.AttachmentID)
	if err != nil {
		return nil, model.Invalid("The attachment %s couldn't be downloaded: %s", a.Name, userError(err))
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	tmp := fmt.Sprintf("%s.%d", file, time.Now().UnixNano())
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return nil, err
	}
	return data, os.Rename(tmp, file)
}

// reconnectFirst refuses mail while the account can't send, so the message
// stays in front of the user.
func reconnectFirst(acc model.Account) error {
	return model.Invalid("Google access for %s has expired. Reconnect the account, then send again.", acc.Email)
}

// Send queues a message. It goes out once the undo delay has passed; Undo
// with the returned token cancels it.
func (s *MailService) Send(ctx context.Context, in model.ComposeInput) (int64, error) {
	if err := in.Validate(); err != nil {
		return 0, userError(err)
	}
	out, acc, err := s.outgoing(ctx, in)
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
	if err := model.CheckAttachments(in.Attachments); err != nil {
		return "", userError(err)
	}
	in = draftable(in)
	out, acc, err := s.outgoing(ctx, in)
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

// draftable drops recipients that aren't complete addresses yet, so a draft
// can be saved while one is being typed.
func draftable(in model.ComposeInput) model.ComposeInput {
	for _, list := range []*[]string{&in.To, &in.Cc, &in.Bcc} {
		kept := []string{}
		for _, v := range *list {
			if ok, err := model.NormalizeRecipients([]string{v}); err == nil {
				kept = append(kept, ok...)
			}
		}
		*list = kept
	}
	return in
}

func (s *MailService) DiscardDraft(ctx context.Context, accountID, draftID string) error {
	if draftID == "" {
		return nil
	}
	if err := s.engine.DeleteDraft(ctx, accountID, draftID); err != nil {
		return userError(err)
	}
	s.changed("messages")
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
	rel, err := filepath.Rel(paths.Downloads(), path)
	if err != nil || rel == "." || !filepath.IsLocal(rel) {
		return errors.New("Only downloaded files can be opened")
	}
	return openFile(path)
}

// OpenQueueAttachment opens a copy of a file attached to a queued message, so
// it can be checked before approving.
func (s *MailService) OpenQueueAttachment(id, path string) error {
	item, err := s.store.QueueItem(id)
	if err != nil {
		return userError(err)
	}
	i := slices.IndexFunc(item.Attachments, func(a model.AttachmentInput) bool { return a.Path == path })
	if path == "" || i < 0 {
		return errors.New("That attachment is no longer part of the message")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return errors.New("The stored copy of that attachment is missing")
	}
	// A read-only copy: what was approved can't change by looking at it.
	dir, err := os.MkdirTemp("", "claymail-preview-*")
	if err != nil {
		return err
	}
	copied := filepath.Join(dir, filepath.Base(item.Attachments[i].Name))
	if err := os.WriteFile(copied, data, 0o400); err != nil {
		return err
	}
	return openFile(copied)
}

func openFile(path string) error {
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

// ApproveQueueItem sends a pending (or edited, rejected) item. revision is the
// one the user looked at; a newer one isn't sent. It returns an undo token; the
// send waits for the undo delay like any other.
func (s *MailService) ApproveQueueItem(id string, revision int) (int64, error) {
	if revision <= 0 {
		return 0, errors.New("Open the draft before approving it")
	}
	item, err := s.store.TransitionQueue(id, store.QueueTransition{To: model.QueueSending, From: []string{model.QueuePending, model.QueueRejected}, Revision: revision})
	if err != nil {
		if errors.Is(err, store.ErrRevised) {
			s.changed("queue")
		}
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

// UpdateQueueItem saves the user's edits to the given revision of a pending or
// rejected item. Attachments with Data are new; those with Path are kept.
func (s *MailService) UpdateQueueItem(id string, revision int, in model.QueueInput) (model.QueueItem, error) {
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
	if err := model.CheckAttachments(in.Attachments); err != nil {
		return cur, userError(err)
	}
	var atts, added []model.AttachmentInput
	saved := false
	defer func() {
		if !saved {
			agentq.RemoveUnused(added, nil)
		}
	}()
	for _, a := range in.Attachments {
		if a.Data != "" {
			data, err := base64.StdEncoding.DecodeString(a.Data)
			if err != nil {
				return cur, errors.New("An attachment couldn't be read")
			}
			file, err := agentq.WriteAttachment(s.dataDir, id, a.Name, data)
			if err != nil {
				return cur, userError(err)
			}
			atts, added = append(atts, file), append(added, file)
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
	item, err := s.store.UpdateQueueContent(id, in, acc.Email, store.QueueEdit{Revision: revision})
	if err == nil {
		saved = true
		agentq.RemoveUnused(cur.Attachments, item.Attachments)
	}
	if err == nil || errors.Is(err, store.ErrRevised) {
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
	if item.Status == model.QueueDiscarded || item.Status == model.QueueSent {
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
	if err := s.auth.EnsureConfigured(ctx); err != nil {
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

// SetSenderAllowed remembers whether a sender's mail may load images from the
// web and run its scripts. It returns the new list.
func (s *MailService) SetSenderAllowed(email string, allowed bool) ([]string, error) {
	if err := s.store.AllowSender(email, allowed); err != nil {
		return nil, userError(err)
	}
	list, err := s.store.AllowedSenders()
	return list, userError(err)
}

// ---- Mail cache -------------------------------------------------------------

// CacheSize is how many bytes of mail content are stored on this computer.
func (s *MailService) CacheSize() (int64, error) {
	n, err := s.store.CacheSize()
	return n, userError(err)
}

// ClearCache drops the stored content. Messages download again when opened.
func (s *MailService) ClearCache() error {
	return userError(s.store.ClearBodies())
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
	if link, err := os.Lstat(info.InstallPath); err == nil {
		there, err := os.Stat(info.InstallPath)
		cli, cerr := os.Stat(info.Path)
		info.Installed = err == nil && cerr == nil && os.SameFile(there, cli)
		info.Broken = err != nil
		if cerr == nil && s.isCLICopy(info.InstallPath) {
			info.Installed = sameContent(info.InstallPath, info.Path)
		} else {
			info.Blocked = !info.Installed && link.Mode()&os.ModeSymlink == 0
		}
	}
	return info
}

// inAppImage says whether the app runs from an AppImage. Those are mounted at
// another path each time, so a link to a file inside would soon point nowhere.
func inAppImage() bool { return runtime.GOOS == "linux" && os.Getenv("APPIMAGE") != "" }

// cliCopyFile remembers the checksum of the CLI copied out of an AppImage, to
// tell that copy from somebody else's file when it has to be replaced.
func (s *MailService) cliCopyFile() string { return filepath.Join(s.dataDir, "cli-copy") }

func (s *MailService) isCLICopy(path string) bool {
	want, err := os.ReadFile(s.cliCopyFile())
	if err != nil {
		return false
	}
	have, err := os.ReadFile(path)
	return err == nil && checksum(have) == string(want)
}

func checksum(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func sameContent(a, b string) bool {
	x, errX := os.ReadFile(a)
	y, errY := os.ReadFile(b)
	return errX == nil && errY == nil && bytes.Equal(x, y)
}

func (s *MailService) copyCLI(from, to string) error {
	data, err := os.ReadFile(from)
	if err != nil {
		return err
	}
	if err := os.WriteFile(s.cliCopyFile(), []byte(checksum(data)), 0o600); err != nil {
		return err
	}
	return os.WriteFile(to, data, 0o755)
}

// InstallCLI links the CLI into ~/.local/bin, or copies it from an AppImage.
func (s *MailService) InstallCLI() (model.CLIInfo, error) {
	info := s.CLIInfo()
	if !info.Found {
		return info, errors.New("The claymail binary wasn't found next to the app. Build it with `wails3 task build:cli`.")
	}
	if runtime.GOOS == "windows" {
		return info, errors.New("On Windows, add the app's folder to PATH instead")
	}
	if info.Installed {
		return info, nil
	}
	if info.Blocked {
		return info, fmt.Errorf("There's already another file at %s. Move or rename it, then try again.", info.InstallPath)
	}
	if err := os.MkdirAll(filepath.Dir(info.InstallPath), 0o755); err != nil {
		return info, err
	}
	if err := os.Remove(info.InstallPath); err != nil && !os.IsNotExist(err) { // an older link
		return info, err
	}
	install := os.Symlink
	if inAppImage() {
		install = s.copyCLI
	}
	if err := install(info.Path, info.InstallPath); err != nil {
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

// LaunchLink returns the mailto: link the app was started with, once.
func (s *MailService) LaunchLink() string { return s.desktop.takeLink() }

func (s *MailService) AppVersion() string { return version.String }
