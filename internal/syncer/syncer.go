// Package syncer keeps the local cache in step with Gmail: a full sync for a
// new account, incremental history sync after that, and the upload queue for
// local changes and outgoing mail.
package syncer

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Jishnu-Prasad888/clay-mail/internal/gmail"
	"github.com/Jishnu-Prasad888/clay-mail/internal/google"
	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
	"github.com/Jishnu-Prasad888/clay-mail/internal/paths"
	"github.com/Jishnu-Prasad888/clay-mail/internal/store"
)

const (
	initialInbox = 200
	initialAll   = 200
	pageSize     = 100
	workers      = 8
	// Mail older than this when it arrives through history is not announced.
	notifyWindow = 6 * time.Hour
	// Content of older mail is dropped from the cache beyond this.
	cacheLimit = 500 << 20
	// How many label counts one refresh asks for.
	countBatch = 60
)

// Notifier receives engine events.
type Notifier interface {
	SyncState(model.SyncState)
	DataChanged(kinds []string)
	Error(message string)
	NewMail(account model.Account, messages []model.Message)
	// SendFailed reports mail that didn't go out. queueID is set for mail
	// from the approval queue.
	SendFailed(subject, message, queueID string)
}

type Engine struct {
	store    *store.Store
	client   *google.Client
	notifier Notifier

	locks   sync.Map // accountID → *sync.Mutex
	flushMu sync.Mutex
	wake    chan struct{}
	flush   chan time.Duration

	countsMu   sync.Mutex
	countsAt   map[string]time.Time
	countsNext map[string]int // where the next batch of user labels starts
	syncingAll sync.Mutex
	trimmedAt  time.Time
}

func New(s *store.Store, c *google.Client, n Notifier) *Engine {
	return &Engine{store: s, client: c, notifier: n, wake: make(chan struct{}, 1), flush: make(chan time.Duration, 8), countsAt: map[string]time.Time{}, countsNext: map[string]int{}}
}

func (e *Engine) lock(accountID string) *sync.Mutex {
	v, _ := e.locks.LoadOrStore(accountID, &sync.Mutex{})
	return v.(*sync.Mutex)
}

// SyncSoon asks the loop for a sync without waiting for it.
func (e *Engine) SyncSoon() {
	select {
	case e.wake <- struct{}{}:
	default:
	}
}

// FlushSoon uploads pending changes after delay.
func (e *Engine) FlushSoon(delay time.Duration) {
	select {
	case e.flush <- delay:
	default:
	}
}

// Run syncs every interval() and uploads changes as they become due. The two
// don't wait for each other, so a long sync never holds up outgoing mail.
func (e *Engine) Run(ctx context.Context, interval func() time.Duration) {
	_ = e.store.ReleaseMutations()
	if n, err := e.store.RecoverSending(); err == nil && n > 0 {
		e.notifier.DataChanged([]string{"queue"})
	}
	go e.uploads(ctx)
	timer := time.NewTimer(interval())
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		case <-e.wake:
		}
		e.SyncAll(ctx)
		timer.Reset(interval())
	}
}

// uploads sends changes when they are due.
func (e *Engine) uploads(ctx context.Context) {
	next := time.Now().Add(time.Hour)
	timer := time.NewTimer(time.Hour)
	defer timer.Stop()
	arm := func(at time.Time) {
		next = at
		timer.Reset(max(time.Until(at), 0))
	}
	rearm := func() {
		at, ok := e.store.NextMutationAt()
		if soon := time.Now().Add(500 * time.Millisecond); !ok {
			at = time.Now().Add(time.Hour)
		} else if at.Before(soon) {
			at = soon
		}
		arm(at)
	}
	rearm()
	for {
		select {
		case <-ctx.Done():
			return
		case d := <-e.flush:
			// Something that can go earlier doesn't wait for the rest.
			if at := time.Now().Add(d); at.Before(next) {
				arm(at)
			}
		case <-timer.C:
			changed := e.Flush(ctx)
			rearm()
			if changed {
				// Pull the server's view of what was just uploaded.
				time.AfterFunc(1500*time.Millisecond, e.SyncSoon)
			}
		}
	}
}

// Drain uploads everything that is waiting before the app quits, including
// mail still in its undo delay. It returns how many messages remain unsent.
func (e *Engine) Drain(ctx context.Context) int {
	if e.store.PendingMutations() == 0 {
		return 0
	}
	e.store.ExpediteSends()
	e.Flush(ctx)
	return e.store.PendingSends()
}

type Summary struct {
	Errors []string
}

// SyncAll syncs every account in parallel.
func (e *Engine) SyncAll(ctx context.Context) Summary {
	e.syncingAll.Lock()
	defer e.syncingAll.Unlock()
	accounts, err := e.store.Accounts()
	if err != nil {
		return Summary{Errors: []string{err.Error()}}
	}
	e.FlushSoon(0)
	var wg sync.WaitGroup
	var mu sync.Mutex
	var sum Summary
	for _, a := range accounts {
		if a.NeedsReauth {
			continue
		}
		wg.Go(func() {
			if err := e.SyncAccount(ctx, a.ID); err != nil {
				mu.Lock()
				sum.Errors = append(sum.Errors, a.Email+": "+errText(err))
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	e.publishState()
	if time.Since(e.trimmedAt) > time.Hour {
		e.trimmedAt = time.Now()
		_ = e.store.TrimBodies(cacheLimit)
	}
	return sum
}

func errText(err error) string {
	if api, ok := google.AsAPIError(err); ok {
		return api.Message
	}
	var v *model.ValidationError
	if errors.As(err, &v) {
		return v.Message
	}
	return err.Error()
}

func (e *Engine) publishState() {
	if st, err := e.store.SyncOverview(); err == nil {
		e.notifier.SyncState(st)
	}
}

// SyncAccount brings one account up to date.
func (e *Engine) SyncAccount(ctx context.Context, accountID string) error {
	mu := e.lock(accountID)
	mu.Lock()
	defer mu.Unlock()
	_ = e.store.SetSyncStatus(accountID, "syncing", "")
	e.publishState()
	err := e.syncAccount(ctx, accountID)
	switch {
	case err == nil:
		_ = e.store.SetSyncStatus(accountID, "idle", "")
	case isOffline(err):
		_ = e.store.SetSyncStatus(accountID, "offline", "You're offline. Changes will upload when you reconnect.")
	case errors.Is(err, context.Canceled):
		_ = e.store.SetSyncStatus(accountID, "idle", "")
	default:
		_ = e.store.SetSyncStatus(accountID, "error", errText(err))
	}
	e.publishState()
	return err
}

func isOffline(err error) bool {
	api, ok := google.AsAPIError(err)
	return ok && api.Offline()
}

func (e *Engine) syncAccount(ctx context.Context, accountID string) error {
	labelsChanged, err := e.syncLabels(ctx, accountID)
	if err != nil {
		return err
	}
	history, err := e.store.HistoryID(accountID)
	if err != nil {
		return err
	}
	changed := false
	if history == "" {
		if err := e.fullSync(ctx, accountID, false); err != nil {
			return err
		}
		changed = true
	} else {
		changed, err = e.incremental(ctx, accountID, history)
		if api, ok := google.AsAPIError(err); ok && api.NotFound() {
			// History this old is gone; start over. The cache stays in place
			// until the new download is complete.
			if err := e.fullSync(ctx, accountID, true); err != nil {
				return err
			}
			changed = true
		} else if err != nil {
			return err
		}
	}
	if changed || labelsChanged || e.countsStale(accountID) {
		e.refreshCounts(ctx, accountID)
		_ = e.syncDrafts(ctx, accountID)
		e.notifier.DataChanged([]string{"labels", "messages"})
	}
	e.prefetch(ctx, accountID)
	return nil
}

// prefetch downloads the content of recent inbox mail, so it reads offline
// and agents can read it through the CLI.
func (e *Engine) prefetch(ctx context.Context, accountID string) {
	threads, err := e.store.ThreadsMissingBodies(accountID, "INBOX", 15)
	if err != nil {
		return
	}
	for _, t := range threads {
		if ctx.Err() != nil || e.FetchThread(ctx, accountID, t) != nil {
			return
		}
	}
}

// ---- Labels -----------------------------------------------------------------

func (e *Engine) syncLabels(ctx context.Context, accountID string) (bool, error) {
	resp, err := e.client.Get(ctx, accountID, google.URL(google.GmailAPI, nil, "labels"))
	if err != nil {
		return false, err
	}
	before, _ := e.store.Labels()
	var labels []model.Label
	for _, raw := range model.Arr(resp, "labels") {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		l := model.Label{
			ID:        model.Str(m, "id"),
			AccountID: accountID,
			Name:      model.Str(m, "name"),
			Type:      model.Str(m, "type"),
			Total:     -1, // keep the counts we have
			Hidden:    model.Str(m, "labelListVisibility") == "labelHide",
		}
		if c := model.Obj(m, "color"); c != nil {
			l.Color, l.TextColor = model.Str(c, "backgroundColor"), model.Str(c, "textColor")
		}
		labels = append(labels, l)
	}
	if err := e.store.ReplaceLabels(accountID, labels); err != nil {
		return false, err
	}
	// Compare what is shown; counts are refreshed separately.
	old := map[string]model.Label{}
	for _, l := range before {
		if l.AccountID == accountID {
			l.Unread, l.Total = 0, -1
			old[l.ID] = l
		}
	}
	changed := len(old) != len(labels)
	for _, l := range labels {
		changed = changed || old[l.ID] != l
	}
	return changed, nil
}

func (e *Engine) countsStale(accountID string) bool {
	e.countsMu.Lock()
	defer e.countsMu.Unlock()
	return time.Since(e.countsAt[accountID]) > 5*time.Minute
}

// forgetCounts makes the next sync refresh the counts.
func (e *Engine) forgetCounts(accountID string) {
	e.countsMu.Lock()
	defer e.countsMu.Unlock()
	delete(e.countsAt, accountID)
}

// refreshCounts asks Gmail for unread/total counts of the labels shown in
// the sidebar. With many labels of the user's own, they take turns.
func (e *Engine) refreshCounts(ctx context.Context, accountID string) {
	labels, err := e.store.Labels()
	if err != nil {
		return
	}
	var ids, own []string
	for _, l := range labels {
		if l.AccountID != accountID {
			continue
		}
		if l.Type == "user" {
			own = append(own, l.ID)
		} else if slices.Contains([]string{"INBOX", "DRAFT", "SPAM", "STARRED", "IMPORTANT", "SENT", "TRASH", "CATEGORY_SOCIAL", "CATEGORY_PROMOTIONS", "CATEGORY_UPDATES", "CATEGORY_FORUMS"}, l.ID) {
			ids = append(ids, l.ID)
		}
	}
	if room := countBatch - len(ids); len(own) > room {
		e.countsMu.Lock()
		at := e.countsNext[accountID] % len(own)
		e.countsNext[accountID] = at + room
		e.countsMu.Unlock()
		own = append(own[at:], own[:at]...)[:room]
	}
	ids = append(ids, own...)
	parallel(ctx, ids, func(id string) {
		resp, err := e.client.Get(ctx, accountID, google.URL(google.GmailAPI, nil, "labels", id))
		if err != nil {
			return
		}
		unread, total := model.Num(resp, "threadsUnread"), model.Num(resp, "threadsTotal")
		if id == "DRAFT" {
			unread, total = model.Num(resp, "messagesTotal"), model.Num(resp, "messagesTotal")
		}
		_ = e.store.SetLabelCounts(accountID, id, unread, total)
	})
	e.countsMu.Lock()
	e.countsAt[accountID] = time.Now()
	e.countsMu.Unlock()
}

func (e *Engine) syncDrafts(ctx context.Context, accountID string) error {
	byMessage := map[string]string{}
	q := url.Values{"maxResults": {"500"}}
	for {
		resp, err := e.client.Get(ctx, accountID, google.URL(google.GmailAPI, q, "drafts"))
		if err != nil {
			return err
		}
		for _, raw := range model.Arr(resp, "drafts") {
			if d, ok := raw.(map[string]any); ok {
				byMessage[model.Str(model.Obj(d, "message"), "id")] = model.Str(d, "id")
			}
		}
		next := model.Str(resp, "nextPageToken")
		if next == "" {
			break
		}
		q.Set("pageToken", next)
	}
	return e.store.SetDraftIDs(accountID, byMessage)
}

// ---- Full and incremental sync -----------------------------------------------

// reHidden finds searches that mean mail in Spam or Trash too.
var reHidden = regexp.MustCompile(`(?i)\b(in|label):(trash|spam|anywhere)\b`)

type listing struct {
	ids  []string
	next string
}

func (e *Engine) list(ctx context.Context, accountID, labelID, query, pageToken string, limit int) (listing, error) {
	var out listing
	q := url.Values{"maxResults": {strconv.Itoa(min(limit, 500))}}
	if labelID != "" && labelID != store.AllMail {
		q.Set("labelIds", labelID)
	}
	if query != "" {
		q.Set("q", query)
	}
	if pageToken != "" {
		q.Set("pageToken", pageToken)
	}
	if labelID == "TRASH" || labelID == "SPAM" || reHidden.MatchString(query) {
		q.Set("includeSpamTrash", "true")
	}
	for len(out.ids) < limit {
		resp, err := e.client.Get(ctx, accountID, google.URL(google.GmailAPI, q, "messages"))
		if err != nil {
			return out, err
		}
		for _, raw := range model.Arr(resp, "messages") {
			if m, ok := raw.(map[string]any); ok {
				out.ids = append(out.ids, model.Str(m, "id"))
			}
		}
		out.next = model.Str(resp, "nextPageToken")
		if out.next == "" {
			break
		}
		q.Set("pageToken", out.next)
	}
	return out, nil
}

// fullSync downloads recent mail. With replace set it also refreshes mail that
// is cached already and, once all has arrived, drops what wasn't listed.
func (e *Engine) fullSync(ctx context.Context, accountID string, replace bool) error {
	profile, err := e.client.Get(ctx, accountID, google.URL(google.GmailAPI, nil, "profile"))
	if err != nil {
		return err
	}
	historyID := model.Str(profile, "historyId")
	seen := map[string]bool{}
	var ids []string
	var cursors []store.Cursor
	add := func(list []string) {
		for _, id := range list {
			if !seen[id] {
				seen[id] = true
				ids = append(ids, id)
			}
		}
	}
	for _, spec := range []struct {
		label string
		limit int
	}{{"INBOX", initialInbox}, {store.AllMail, initialAll}, {"DRAFT", 50}, {"STARRED", 50}} {
		l, err := e.list(ctx, accountID, spec.label, "", "", spec.limit)
		if err != nil {
			return err
		}
		add(l.ids)
		cursors = append(cursors, store.Cursor{Label: spec.label, Token: l.next})
	}
	if _, err := e.fetchMetadata(ctx, accountID, ids, replace); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err // fetchMetadata stops early without an error
	}
	if err := e.store.FinishFullSync(accountID, ids, cursors, historyID, replace); err != nil {
		return err
	}
	e.notifier.DataChanged([]string{"messages"})
	return nil
}

// fetchMetadata downloads list-row data for ids not cached yet (or all ids
// when refresh is set).
func (e *Engine) fetchMetadata(ctx context.Context, accountID string, ids []string, refresh bool) ([]model.Message, error) {
	if !refresh {
		known, err := e.store.KnownIDs(accountID, ids)
		if err != nil {
			return nil, err
		}
		ids = slices.DeleteFunc(slices.Clone(ids), func(id string) bool { return known[id] })
	}
	if len(ids) == 0 {
		return nil, nil
	}
	q := url.Values{"format": {"metadata"}, "metadataHeaders": gmail.MetadataHeaders}
	var mu sync.Mutex
	var firstErr error
	var msgs []model.Message
	var dates []int64
	parallel(ctx, ids, func(id string) {
		raw, err := e.client.Get(ctx, accountID, google.URL(google.GmailAPI, q, "messages", id))
		mu.Lock()
		defer mu.Unlock()
		if err != nil {
			if api, ok := google.AsAPIError(err); ok && api.NotFound() {
				if refresh {
					_ = e.store.DeleteMessage(accountID, id)
				}
				return
			}
			if firstErr == nil {
				firstErr = err
			}
			return
		}
		msgs = append(msgs, gmail.Summary(accountID, raw))
		dates = append(dates, gmail.InternalDate(raw))
	})
	// Keep what arrived even if some requests failed.
	for start := 0; start < len(msgs); start += 100 {
		end := min(start+100, len(msgs))
		if err := e.store.UpsertMessages(msgs[start:end], dates[start:end]); err != nil {
			return nil, err
		}
	}
	return msgs, firstErr
}

func parallel(ctx context.Context, items []string, fn func(string)) {
	ch := make(chan string)
	var wg sync.WaitGroup
	for range min(workers, len(items)) {
		wg.Go(func() {
			for id := range ch {
				fn(id)
			}
		})
	}
	for _, it := range items {
		if ctx.Err() != nil {
			break
		}
		ch <- it
	}
	close(ch)
	wg.Wait()
}

type labelDelta struct {
	id     string
	add    []string
	remove []string
	full   []string // set when the full label list is known
}

func (e *Engine) incremental(ctx context.Context, accountID, start string) (bool, error) {
	q := url.Values{"startHistoryId": {start}, "maxResults": {"500"}}
	var added []string
	addedLabels := map[string][]string{}
	deleted := map[string]bool{}
	var deltas []labelDelta
	latest := start
	for {
		resp, err := e.client.Get(ctx, accountID, google.URL(google.GmailAPI, q, "history"))
		if err != nil {
			return false, err
		}
		for _, raw := range model.Arr(resp, "history") {
			h, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			for _, it := range model.Arr(h, "messagesAdded") {
				if m := model.Obj(asJSON(it), "message"); m != nil {
					id := model.Str(m, "id")
					added = append(added, id)
					addedLabels[id] = model.Strs(m, "labelIds")
					delete(deleted, id)
				}
			}
			for _, it := range model.Arr(h, "messagesDeleted") {
				if m := model.Obj(asJSON(it), "message"); m != nil {
					deleted[model.Str(m, "id")] = true
				}
			}
			for _, it := range model.Arr(h, "labelsAdded") {
				j := asJSON(it)
				m := model.Obj(j, "message")
				deltas = append(deltas, labelDelta{id: model.Str(m, "id"), add: model.Strs(j, "labelIds"), full: model.Strs(m, "labelIds")})
			}
			for _, it := range model.Arr(h, "labelsRemoved") {
				j := asJSON(it)
				m := model.Obj(j, "message")
				deltas = append(deltas, labelDelta{id: model.Str(m, "id"), remove: model.Strs(j, "labelIds"), full: model.Strs(m, "labelIds")})
			}
		}
		if h := model.Str(resp, "historyId"); h != "" {
			latest = h
		}
		next := model.Str(resp, "nextPageToken")
		if next == "" {
			break
		}
		q.Set("pageToken", next)
	}
	if len(added) == 0 && len(deleted) == 0 && len(deltas) == 0 {
		return false, e.store.SetHistoryID(accountID, latest)
	}

	for id := range deleted {
		if err := e.store.DeleteMessage(accountID, id); err != nil {
			return false, err
		}
	}
	added = slices.DeleteFunc(added, func(id string) bool { return deleted[id] })
	fresh, err := e.fetchMetadata(ctx, accountID, added, false)
	if err != nil {
		return false, err
	}
	known, err := e.store.KnownIDs(accountID, collectIDs(deltas))
	if err != nil {
		return false, err
	}
	var unknown []string
	for _, d := range deltas {
		if deleted[d.id] {
			continue
		}
		if !known[d.id] {
			unknown = append(unknown, d.id)
			continue
		}
		if d.full != nil {
			_ = e.store.SetMessageLabels(accountID, d.id, d.full)
		} else {
			_ = e.store.ApplyServerChange(accountID, d.id, d.add, d.remove)
		}
	}
	// A label change on mail older than the cache (for example a search
	// result starred elsewhere) brings it in.
	if _, err := e.fetchMetadata(ctx, accountID, unknown, false); err != nil {
		return false, err
	}
	e.announce(accountID, fresh)
	return true, e.store.SetHistoryID(accountID, latest)
}

func asJSON(v any) model.JSON {
	m, _ := v.(map[string]any)
	return m
}

func collectIDs(deltas []labelDelta) []string {
	out := make([]string, 0, len(deltas))
	for _, d := range deltas {
		out = append(out, d.id)
	}
	return out
}

// announce reports newly arrived unread inbox mail.
func (e *Engine) announce(accountID string, msgs []model.Message) {
	var fresh []model.Message
	for _, m := range msgs {
		if !m.Unread || !slices.Contains(m.LabelIDs, "INBOX") || slices.Contains(m.LabelIDs, "SENT") || slices.Contains(m.LabelIDs, "DRAFT") {
			continue
		}
		if t, err := time.Parse(time.RFC3339, m.Date); err == nil && time.Since(t) > notifyWindow {
			continue
		}
		fresh = append(fresh, m)
	}
	if len(fresh) == 0 {
		return
	}
	if acc, err := e.store.Account(accountID); err == nil {
		e.notifier.NewMail(acc, fresh)
	}
}

// ---- On-demand fetches --------------------------------------------------------

// LoadMore fetches the next page of older mail for a label. It returns how
// many messages arrived and whether more remain.
func (e *Engine) LoadMore(ctx context.Context, accountID, labelID string) (int, bool, error) {
	token, exhausted, ok, err := e.store.Cursor(accountID, labelID)
	if err != nil {
		return 0, false, err
	}
	if exhausted {
		return 0, false, nil
	}
	if !ok {
		// Never listed: start from the top; cached mail is skipped.
		token = ""
	}
	l, err := e.list(ctx, accountID, labelID, "", token, pageSize)
	if err != nil {
		return 0, true, err
	}
	msgs, err := e.fetchMetadata(ctx, accountID, l.ids, false)
	if err != nil {
		return len(msgs), true, err
	}
	if err := e.store.SetCursor(accountID, labelID, l.next, l.next == ""); err != nil {
		return 0, true, err
	}
	return len(msgs), l.next != "", nil
}

// HasMore reports whether Gmail has older mail for a label than the cache.
func (e *Engine) HasMore(accountID, labelID string) bool {
	_, exhausted, ok, err := e.store.Cursor(accountID, labelID)
	if err != nil {
		return false
	}
	return !ok || !exhausted
}

// Search runs a Gmail search and caches the results. It reports whether Gmail
// has more than limit messages.
func (e *Engine) Search(ctx context.Context, accountID, query string, limit int) ([]model.ThreadRef, bool, error) {
	l, err := e.list(ctx, accountID, "", query, "", limit)
	if err != nil {
		return nil, false, err
	}
	if _, err := e.fetchMetadata(ctx, accountID, l.ids, false); err != nil {
		return nil, false, err
	}
	var refs []model.ThreadRef
	seen := map[string]bool{}
	for _, id := range l.ids {
		m, err := e.store.Message(accountID, id)
		if err != nil || seen[m.ThreadID] {
			continue
		}
		seen[m.ThreadID] = true
		refs = append(refs, model.ThreadRef{AccountID: accountID, ThreadID: m.ThreadID})
	}
	return refs, l.next != "", nil
}

// FetchThread downloads a conversation's full content into the cache.
func (e *Engine) FetchThread(ctx context.Context, accountID, threadID string) error {
	resp, err := e.client.Get(ctx, accountID, google.URL(google.GmailAPI, url.Values{"format": {"full"}}, "threads", threadID))
	if err != nil {
		return err
	}
	for _, raw := range model.Arr(resp, "messages") {
		m := asJSON(raw)
		if m == nil {
			continue
		}
		summary := gmail.Summary(accountID, m)
		body := gmail.ParseBody(m)
		summary.HasAttachments = len(body.Attachments) > 0
		if err := e.store.UpsertMessage(summary, gmail.InternalDate(m)); err != nil {
			return err
		}
		html, attachments := e.inlineImages(ctx, accountID, summary.ID, body)
		if err := e.store.SaveBody(accountID, summary.ID, html, body.Text, attachments); err != nil {
			return err
		}
	}
	return nil
}

// inlineImages swaps cid: references for data URLs so the sandboxed view can
// show embedded images without network access. Images the HTML doesn't show,
// because it doesn't mention them or they are too large, are listed with the
// attachments.
func (e *Engine) inlineImages(ctx context.Context, accountID, messageID string, b gmail.Body) (string, []model.Attachment) {
	html, shown := gmail.ReplaceCIDs(b.HTML, b.Images, func(att model.Attachment) string {
		if att.Size > 3<<20 {
			return ""
		}
		data, ok := b.InlineData[att.ContentID]
		if !ok && att.ID != "" && !strings.HasPrefix(att.ID, "part:") {
			resp, err := e.client.Get(ctx, accountID, google.URL(google.GmailAPI, nil, "messages", messageID, "attachments", att.ID))
			if err != nil {
				return ""
			}
			data = gmail.Decode(model.Str(resp, "data"))
		}
		if len(data) == 0 {
			return ""
		}
		return "data:" + att.MimeType + ";base64," + base64.StdEncoding.EncodeToString(data)
	})
	list := b.Attachments
	for _, a := range b.Images {
		if a.Inline { // the others are listed already
			a.Inline = shown[a.ContentID]
			list = append(list, a)
		}
	}
	return html, list
}

// Attachment downloads an attachment's bytes.
func (e *Engine) Attachment(ctx context.Context, accountID, messageID, attachmentID string) ([]byte, error) {
	if partID, ok := strings.CutPrefix(attachmentID, "part:"); ok {
		raw, err := e.client.Get(ctx, accountID, google.URL(google.GmailAPI, url.Values{"format": {"full"}}, "messages", messageID))
		if err != nil {
			return nil, err
		}
		if data := findPart(model.Obj(raw, "payload"), partID); data != "" {
			return gmail.Decode(data), nil
		}
		return nil, model.NotFound("attachment")
	}
	resp, err := e.client.Get(ctx, accountID, google.URL(google.GmailAPI, nil, "messages", messageID, "attachments", attachmentID))
	if err != nil {
		return nil, err
	}
	return gmail.Decode(model.Str(resp, "data")), nil
}

func findPart(part model.JSON, id string) string {
	if part == nil {
		return ""
	}
	if model.Str(part, "partId") == id {
		return model.Str(model.Obj(part, "body"), "data")
	}
	for _, c := range model.Arr(part, "parts") {
		if d := findPart(asJSON(c), id); d != "" {
			return d
		}
	}
	return ""
}

// ---- Drafts -------------------------------------------------------------------

// SaveDraft creates or updates a Gmail draft and returns its id.
func (e *Engine) SaveDraft(ctx context.Context, accountID, draftID, threadID string, raw []byte) (string, error) {
	msg := model.JSON{"raw": gmail.EncodeRaw(raw)}
	if threadID != "" {
		msg["threadId"] = threadID
	}
	var resp model.JSON
	var err error
	if draftID == "" {
		// The client doesn't repeat a POST Google may have processed. Here a
		// second copy of a draft is better than losing the text.
		for try := 1; ; try++ {
			resp, err = e.client.Do(ctx, accountID, http.MethodPost, google.URL(google.GmailAPI, nil, "drafts"), model.JSON{"message": msg}, "")
			if api, ok := google.AsAPIError(err); !ok || !api.Transient() || api.Offline() || try == 3 {
				break
			}
			select {
			case <-time.After(time.Duration(try) * time.Second):
			case <-ctx.Done():
				return "", ctx.Err()
			}
		}
	} else {
		resp, err = e.client.Do(ctx, accountID, http.MethodPut, google.URL(google.GmailAPI, nil, "drafts", draftID), model.JSON{"id": draftID, "message": msg}, "")
	}
	if err != nil {
		return "", err
	}
	id := model.Str(resp, "id")
	if msgID := model.Str(model.Obj(resp, "message"), "id"); msgID != "" {
		// Gmail gave the draft a new message. Recording that here saves a sync.
		if _, err := e.fetchMetadata(ctx, accountID, []string{msgID}, true); err == nil {
			_ = e.store.ReplaceDraft(accountID, id, msgID)
		}
	}
	return id, nil
}

func (e *Engine) DeleteDraft(ctx context.Context, accountID, draftID string) error {
	_, err := e.client.Do(ctx, accountID, http.MethodDelete, google.URL(google.GmailAPI, nil, "drafts", draftID), nil, "")
	if api, ok := google.AsAPIError(err); ok && api.NotFound() {
		err = nil
	}
	if err == nil {
		_ = e.store.ReplaceDraft(accountID, draftID, "")
	}
	return err
}

// ---- Upload queue -------------------------------------------------------------

// errUnsupported is a change this version can't upload.
var errUnsupported = errors.New("unknown change")

// Flush uploads due changes. It reports whether anything was uploaded.
func (e *Engine) Flush(ctx context.Context) bool {
	e.flushMu.Lock()
	defer e.flushMu.Unlock()
	did := false
	held := store.Blocker{} // what later changes to the same mail wait for
	for {
		due, err := e.store.DueMutations(50)
		if err != nil || len(due) == 0 {
			return did
		}
		progressed := false
		for _, m := range due {
			if ctx.Err() != nil {
				return did
			}
			if held.Blocked(m) {
				held.Block(m)
				continue
			}
			if ok, err := e.store.ClaimMutation(m.ID); err != nil || !ok {
				continue // undone since the list was read
			}
			err := e.apply(ctx, m)
			if err == nil {
				_ = e.store.MutationDone(m.ID)
				did, progressed = true, true
				continue
			}
			if ctx.Err() != nil {
				// Quitting. It goes out at the next launch.
				_ = e.store.ReleaseMutation(m.ID)
				return did
			}
			if api, ok := google.AsAPIError(err); ok && api.AuthRevoked() {
				_ = e.store.ReleaseMutation(m.ID)
				held.Block(m)
				e.needsReauth(m)
				continue
			}
			if keepTrying(m, err) {
				backoff := time.Duration(min(1<<min(m.Attempts, 8), 300)) * time.Second
				_ = e.store.MutationRetry(m.ID, errText(err), time.Now().Add(backoff))
				held.Block(m)
				continue
			}
			progressed = true
			if e.failed(ctx, m, err) {
				_ = e.store.MutationDone(m.ID)
				if m.Op != "send" {
					e.refetch(ctx, m)
				}
			} else {
				_ = e.store.MutationRetry(m.ID, errText(err), time.Now().Add(time.Hour))
			}
		}
		if !progressed {
			return did
		}
	}
}

// keepTrying tells problems that pass (no network, Google's servers, a locked
// keyring) from a refusal. Mail is kept for as long as it takes.
func keepTrying(m store.Mutation, err error) bool {
	if errors.Is(err, errUnsupported) {
		return false
	}
	api, isAPI := google.AsAPIError(err)
	if isAPI && !api.Transient() && !api.Offline() && api.Status != http.StatusUnauthorized {
		return false
	}
	return m.Op == "send" || m.Attempts < 50 || (isAPI && api.Offline())
}

// refetch puts back the server's version of messages whose change it refused.
// A sync wouldn't: it only brings what changed on the server.
func (e *Engine) refetch(ctx context.Context, m store.Mutation) {
	if _, err := e.fetchMetadata(ctx, m.AccountID, model.Strs(m.Payload, "ids"), true); err != nil {
		return
	}
	e.forgetCounts(m.AccountID)
	e.SyncSoon()
	e.notifier.DataChanged([]string{"messages", "labels"})
}

// needsReauth parks an account's changes until it is reconnected.
func (e *Engine) needsReauth(m store.Mutation) {
	_, _ = e.store.SetNeedsReauth(m.AccountID, true)
	e.notifier.DataChanged([]string{"accounts"})
	if m.Op == "send" {
		e.notifier.SendFailed(model.Str(m.Payload, "subject"), "Google access has expired. It will be sent when you reconnect the account.", model.Str(m.Payload, "queueId"))
	}
}

// failed handles a change Google refused. It reports whether the change can be
// forgotten: mail that couldn't be saved anywhere must stay in the queue.
func (e *Engine) failed(ctx context.Context, m store.Mutation, err error) bool {
	if m.Op != "send" {
		e.notifier.Error("Couldn't update Gmail: " + errText(err))
		return true
	}
	subject := model.Str(m.Payload, "subject")
	ready, _ := m.Payload["draftReady"].(bool)
	if qid := model.Str(m.Payload, "queueId"); qid != "" {
		msg := "Gmail refused to send it: " + errText(err)
		if _, terr := e.store.TransitionQueue(qid, store.QueueTransition{To: model.QueuePending, From: []string{model.QueueSending}, Error: &msg}); terr == nil {
			if ready {
				_ = e.DeleteDraft(ctx, m.AccountID, model.Str(m.Payload, "draftId"))
			}
			e.notifier.DataChanged([]string{"queue"})
			e.notifier.SendFailed(subject, msg+" It's back in the approval queue.", qid)
			return true
		}
	}
	if ready {
		e.SyncSoon()
		e.notifier.SendFailed(subject, errText(err)+". It's saved in Drafts.", "")
		return true
	}
	// Gmail didn't take it as a draft either, so keep the message as a file.
	path, ferr := e.saveUnsent(model.Str(m.Payload, "raw"))
	if ferr != nil {
		e.notifier.SendFailed(subject, errText(err)+". Clay Mail keeps it and will try again.", "")
		return false
	}
	e.notifier.SendFailed(subject, errText(err)+". The message was saved to "+path, "")
	return true
}

// saveUnsent writes a message to the Downloads folder, where any mail app can
// open it.
func (e *Engine) saveUnsent(raw string) (string, error) {
	data, err := base64.URLEncoding.DecodeString(raw)
	if err != nil {
		return "", err
	}
	dir := paths.Downloads()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	f, err := os.CreateTemp(dir, "unsent-mail-*.eml")
	if err != nil {
		return "", err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return "", err
	}
	return f.Name(), f.Close()
}

func chunks(ids []string, n int) [][]string {
	var out [][]string
	for len(ids) > n {
		out = append(out, ids[:n])
		ids = ids[n:]
	}
	if len(ids) > 0 {
		out = append(out, ids)
	}
	return out
}

func (e *Engine) apply(ctx context.Context, m store.Mutation) error {
	ids := model.Strs(m.Payload, "ids")
	switch m.Op {
	case "modify":
		for _, c := range chunks(ids, 1000) {
			body := model.JSON{"ids": c, "addLabelIds": nonNil(model.Strs(m.Payload, "add")), "removeLabelIds": nonNil(model.Strs(m.Payload, "remove"))}
			if _, err := e.client.Do(ctx, m.AccountID, http.MethodPost, google.URL(google.GmailAPI, nil, "messages", "batchModify"), body, ""); err != nil {
				return err
			}
		}
	case "trash", "untrash":
		for _, id := range ids {
			_, err := e.client.Do(ctx, m.AccountID, http.MethodPost, google.URL(google.GmailAPI, nil, "messages", id, m.Op), nil, "")
			if api, ok := google.AsAPIError(err); ok && api.NotFound() {
				continue
			}
			if err != nil {
				return err
			}
		}
	case "delete":
		for _, c := range chunks(ids, 1000) {
			if _, err := e.client.Do(ctx, m.AccountID, http.MethodPost, google.URL(google.GmailAPI, nil, "messages", "batchDelete"), model.JSON{"ids": c}, ""); err != nil {
				return err
			}
		}
	case "send":
		return e.send(ctx, m)
	default:
		return fmt.Errorf("%w %q", errUnsupported, m.Op)
	}
	return nil
}

func nonNil(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

// send sends a message by way of a Gmail draft. Gmail removes a draft when it
// sends it, so repeating the request after a lost answer finds nothing to send
// instead of sending the message twice. The payload records each step, which
// also makes that true across a crash.
func (e *Engine) send(ctx context.Context, m store.Mutation) error {
	if ready, _ := m.Payload["draftReady"].(bool); !ready {
		id, err := e.putDraft(ctx, m)
		if err != nil {
			return err
		}
		m.Payload["draftId"], m.Payload["draftReady"] = id, true
		if err := e.store.SetMutationPayload(m.ID, m.Payload); err != nil {
			return err
		}
	}
	tried, _ := m.Payload["sendTried"].(bool)
	if !tried {
		m.Payload["sendTried"] = true
		if err := e.store.SetMutationPayload(m.ID, m.Payload); err != nil {
			return err
		}
	}
	resp, err := e.client.Do(ctx, m.AccountID, http.MethodPost, google.URL(google.GmailAPI, nil, "drafts", "send"), model.JSON{"id": model.Str(m.Payload, "draftId")}, "")
	if api, ok := google.AsAPIError(err); ok && api.NotFound() {
		if !tried {
			// Deleted before it could be sent: start over with a new draft.
			for _, k := range []string{"draftId", "draftReady", "sendTried"} {
				delete(m.Payload, k)
			}
			if err := e.store.SetMutationPayload(m.ID, m.Payload); err != nil {
				return err
			}
			return &google.APIError{Reason: "backendError", Message: "The draft disappeared before it was sent"}
		}
		err = nil // an earlier try went through
	}
	if err != nil {
		return err
	}
	_ = e.store.ReplaceDraft(m.AccountID, model.Str(m.Payload, "draftId"), "")
	sentID := model.Str(resp, "id")
	if sentID != "" {
		_, _ = e.fetchMetadata(ctx, m.AccountID, []string{sentID}, true)
	}
	if qid := model.Str(m.Payload, "queueId"); qid != "" {
		empty := ""
		_, _ = e.store.TransitionQueue(qid, store.QueueTransition{To: model.QueueSent, From: []string{model.QueueSending}, SentID: &sentID, Error: &empty, Decided: true})
		e.notifier.DataChanged([]string{"queue"})
	}
	e.notifier.DataChanged([]string{"messages", "sent"})
	return nil
}

// putDraft stores the final message as a draft, in place of the one it was
// written in if there is one.
func (e *Engine) putDraft(ctx context.Context, m store.Mutation) (string, error) {
	msg := model.JSON{"raw": model.Str(m.Payload, "raw")}
	if t := model.Str(m.Payload, "threadId"); t != "" {
		msg["threadId"] = t
	}
	if id := model.Str(m.Payload, "draftId"); id != "" {
		_, err := e.client.Do(ctx, m.AccountID, http.MethodPut, google.URL(google.GmailAPI, nil, "drafts", id), model.JSON{"id": id, "message": msg}, "")
		if api, ok := google.AsAPIError(err); !ok || !api.NotFound() {
			return id, err
		}
	}
	resp, err := e.client.Do(ctx, m.AccountID, http.MethodPost, google.URL(google.GmailAPI, nil, "drafts"), model.JSON{"message": msg}, "")
	if err != nil {
		return "", err
	}
	id := model.Str(resp, "id")
	if id == "" {
		return "", errors.New("Gmail didn't return a draft id")
	}
	return id, nil
}
