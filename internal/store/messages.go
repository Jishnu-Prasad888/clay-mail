package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/Jishnu-Prasad888/clay-mail/internal/gmail"
	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
)

// AllMail is the virtual label for every message outside Spam and Trash.
const AllMail = "ALL"

type execer interface {
	Exec(query string, args ...any) (sql.Result, error)
	QueryRow(query string, args ...any) *sql.Row
}

func searchText(m model.Message) string {
	var b strings.Builder
	b.WriteString(m.Subject)
	b.WriteByte(' ')
	b.WriteString(m.From.Name + " " + m.From.Email)
	for _, list := range [][]model.Address{m.To, m.Cc} {
		for _, a := range list {
			b.WriteString(" " + a.Name + " " + a.Email)
		}
	}
	b.WriteByte(' ')
	b.WriteString(m.Snippet)
	return strings.ToLower(b.String())
}

// UpsertMessage stores a message's metadata, keeping a body already fetched.
func (s *Store) UpsertMessage(m model.Message, internalDate int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	waiting, err := waitingChanges(tx, m.AccountID)
	if err != nil {
		return err
	}
	if err := upsertMessage(tx, m, internalDate, waiting); err != nil {
		return err
	}
	return tx.Commit()
}

// UpsertMessages stores many messages in one transaction.
func (s *Store) UpsertMessages(list []model.Message, dates []int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	waiting := map[string][]Mutation{}
	for i, m := range list {
		w, ok := waiting[m.AccountID]
		if !ok {
			if w, err = waitingChanges(tx, m.AccountID); err != nil {
				return err
			}
			waiting[m.AccountID] = w
		}
		if err := upsertMessage(tx, m, dates[i], w); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// waitingChanges lists label changes made here that Gmail doesn't have yet.
func waitingChanges(tx *sql.Tx, accountID string) ([]Mutation, error) {
	rows, err := tx.Query("SELECT op, payload FROM mutations WHERE account_id=? AND op IN ('modify','trash','untrash','delete') ORDER BY id", accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Mutation
	for rows.Next() {
		m := Mutation{AccountID: accountID}
		var payload string
		if err := rows.Scan(&m.Op, &payload); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(payload), &m.Payload)
		out = append(out, m)
	}
	return out, rows.Err()
}

// withWaiting applies changes still to be uploaded on top of the server's
// labels, so a sync doesn't undo them. It reports false for a message that is
// about to be deleted.
func withWaiting(labels []string, id string, waiting []Mutation) ([]string, bool) {
	for _, m := range waiting {
		if !slices.Contains(m.touches(), id) {
			continue
		}
		switch m.Op {
		case "delete":
			return labels, false
		case "trash":
			labels = changeLabels(labels, []string{"TRASH"}, []string{"INBOX"})
		case "untrash":
			labels = changeLabels(labels, nil, []string{"TRASH"})
		default:
			labels = changeLabels(labels, model.Strs(m.Payload, "add"), model.Strs(m.Payload, "remove"))
		}
	}
	return labels, true
}

func changeLabels(labels, add, remove []string) []string {
	out := slices.DeleteFunc(slices.Clone(labels), func(l string) bool { return slices.Contains(remove, l) })
	for _, l := range add {
		if !slices.Contains(out, l) {
			out = append(out, l)
		}
	}
	return out
}

func upsertMessage(tx *sql.Tx, m model.Message, internalDate int64, waiting []Mutation) error {
	labels, keep := withWaiting(m.LabelIDs, m.ID, waiting)
	if !keep {
		return nil
	}
	m.LabelIDs = labels
	var known int
	if err := tx.QueryRow("SELECT COUNT(*) FROM messages WHERE account_id=? AND id=?", m.AccountID, m.ID).Scan(&known); err != nil {
		return err
	}
	summary := m
	summary.BodyHTML, summary.BodyText, summary.Attachments, summary.LabelIDs = "", "", nil, nil
	_, err := tx.Exec(`INSERT INTO messages(account_id,id,thread_id,internal_date,has_attachments,summary_json,search_text)
		VALUES(?,?,?,?,?,?,?)
		ON CONFLICT(account_id,id) DO UPDATE SET thread_id=excluded.thread_id, internal_date=excluded.internal_date,
		summary_json=excluded.summary_json, search_text=excluded.search_text || ' ' || messages.body_search,
		has_attachments=CASE WHEN messages.body_loaded=1 THEN messages.has_attachments ELSE excluded.has_attachments END`,
		m.AccountID, m.ID, m.ThreadID, internalDate, boolInt(m.HasAttachments), mustJSON(summary), searchText(m))
	if err != nil {
		return err
	}
	if err := setLabels(tx, m.AccountID, m.ID, m.LabelIDs); err != nil {
		return err
	}
	if known > 0 {
		return nil // counted when it first arrived
	}
	return addContacts(tx, m, internalDate)
}

func setLabels(tx execer, accountID, id string, labels []string) error {
	if _, err := tx.Exec("DELETE FROM message_labels WHERE account_id=? AND message_id=?", accountID, id); err != nil {
		return err
	}
	for _, l := range labels {
		if _, err := tx.Exec("INSERT OR IGNORE INTO message_labels(account_id,message_id,label_id) VALUES(?,?,?)", accountID, id, l); err != nil {
			return err
		}
	}
	_, err := tx.Exec("UPDATE messages SET unread=?, starred=?, important=? WHERE account_id=? AND id=?",
		boolInt(slices.Contains(labels, "UNREAD")), boolInt(slices.Contains(labels, "STARRED")), boolInt(slices.Contains(labels, "IMPORTANT")), accountID, id)
	return err
}

func addContacts(tx *sql.Tx, m model.Message, date int64) error {
	for _, l := range []string{"SPAM", "TRASH", "DRAFT"} {
		if slices.Contains(m.LabelIDs, l) {
			return nil
		}
	}
	add := func(a model.Address, score int) error {
		if a.Email == "" || strings.Contains(a.Email, "noreply") || strings.Contains(a.Email, "no-reply") {
			return nil
		}
		_, err := tx.Exec(`INSERT INTO contacts(account_id,email,name,score,last_seen) VALUES(?,?,?,?,?)
			ON CONFLICT(account_id,email) DO UPDATE SET name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE contacts.name END,
			score=contacts.score+excluded.score, last_seen=MAX(contacts.last_seen, excluded.last_seen)`,
			m.AccountID, strings.ToLower(a.Email), a.Name, score, date)
		return err
	}
	if slices.Contains(m.LabelIDs, "SENT") {
		for _, list := range [][]model.Address{m.To, m.Cc, m.Bcc} {
			for _, a := range list {
				if err := add(a, 3); err != nil {
					return err
				}
			}
		}
		return nil
	}
	return add(m.From, 1)
}

// LabelChange is how one message's labels changed.
type LabelChange struct {
	ID             string
	Added, Removed []string
}

func messageLabels(tx *sql.Tx, accountID, id string) ([]string, bool, error) {
	var joined sql.NullString
	err := tx.QueryRow(`SELECT (SELECT group_concat(label_id) FROM message_labels l WHERE l.account_id=m.account_id AND l.message_id=m.id)
		FROM messages m WHERE m.account_id=? AND m.id=?`, accountID, id).Scan(&joined)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil || joined.String == "" {
		return []string{}, err == nil, err
	}
	return strings.Split(joined.String, ","), true, nil
}

// SetMessageLabels replaces a message's labels with the server's, keeping
// changes that still have to be uploaded.
func (s *Store) SetMessageLabels(accountID, id string, labels []string) error {
	_, err := s.relabel(accountID, []string{id}, func(tx *sql.Tx, _ []string) ([]string, error) {
		waiting, err := waitingChanges(tx, accountID)
		next, _ := withWaiting(labels, id, waiting)
		return next, err
	})
	return err
}

// ApplyServerChange applies a label change made elsewhere, keeping changes
// that still have to be uploaded.
func (s *Store) ApplyServerChange(accountID, id string, add, remove []string) error {
	_, err := s.relabel(accountID, []string{id}, func(tx *sql.Tx, before []string) ([]string, error) {
		waiting, err := waitingChanges(tx, accountID)
		next, _ := withWaiting(changeLabels(before, add, remove), id, waiting)
		return next, err
	})
	return err
}

// ModifyLabels adds and removes labels on messages, returning what changed on
// each message that did.
func (s *Store) ModifyLabels(accountID string, ids, add, remove []string) ([]LabelChange, error) {
	return s.relabel(accountID, ids, func(_ *sql.Tx, before []string) ([]string, error) {
		return changeLabels(before, add, remove), nil
	})
}

func (s *Store) relabel(accountID string, ids []string, next func(tx *sql.Tx, before []string) ([]string, error)) ([]LabelChange, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	before, err := unreadThreads(tx, accountID, ids)
	if err != nil {
		return nil, err
	}
	var changed []LabelChange
	for _, id := range ids {
		old, ok, err := messageLabels(tx, accountID, id)
		if err != nil {
			return nil, err
		}
		if !ok {
			continue
		}
		labels, err := next(tx, old)
		if err != nil {
			return nil, err
		}
		c := LabelChange{ID: id, Added: without(labels, old), Removed: without(old, labels)}
		if len(c.Added)+len(c.Removed) == 0 {
			continue
		}
		if err := setLabels(tx, accountID, id, labels); err != nil {
			return nil, err
		}
		changed = append(changed, c)
	}
	after, err := unreadThreads(tx, accountID, ids)
	if err != nil {
		return nil, err
	}
	for key := range before {
		if !after[key] {
			if err := adjustUnread(tx, accountID, key.label, -1); err != nil {
				return nil, err
			}
		}
	}
	for key := range after {
		if !before[key] {
			if err := adjustUnread(tx, accountID, key.label, 1); err != nil {
				return nil, err
			}
		}
	}
	return changed, tx.Commit()
}

func without(list, drop []string) []string {
	out := []string{}
	for _, v := range list {
		if !slices.Contains(drop, v) {
			out = append(out, v)
		}
	}
	return out
}

type threadLabel struct{ thread, label string }

// unreadThreads tells which labels count the conversations of ids as unread.
// Gmail counts conversations, not messages, and leaves out trash and spam.
func unreadThreads(tx *sql.Tx, accountID string, ids []string) (map[threadLabel]bool, error) {
	rows, err := tx.Query(`SELECT DISTINCT m.thread_id, l.label_id FROM messages m
		JOIN message_labels l ON l.account_id=m.account_id AND l.message_id=m.id
		WHERE m.account_id=? AND m.unread=1 AND l.label_id<>'UNREAD'
		AND m.thread_id IN (SELECT thread_id FROM messages WHERE account_id=? AND id IN (SELECT value FROM json_each(?)))
		AND (l.label_id IN ('TRASH','SPAM') OR NOT EXISTS (SELECT 1 FROM message_labels x
			WHERE x.account_id=m.account_id AND x.message_id=m.id AND x.label_id IN ('TRASH','SPAM')))`,
		accountID, accountID, mustJSON(nonNil(ids)))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[threadLabel]bool{}
	for rows.Next() {
		var k threadLabel
		if err := rows.Scan(&k.thread, &k.label); err != nil {
			return nil, err
		}
		out[k] = true
	}
	return out, rows.Err()
}

func adjustUnread(tx execer, accountID, labelID string, delta int) error {
	_, err := tx.Exec("UPDATE labels SET unread=MAX(0, unread+?) WHERE account_id=? AND id=?", delta, accountID, labelID)
	return err
}

// ReplaceDraft records that a draft now lives in another message: Gmail gives
// it a new one each time it is saved. Without a message the draft is gone.
func (s *Store) ReplaceDraft(accountID, draftID, messageID string) error {
	if draftID == "" {
		return nil
	}
	if _, err := s.db.Exec("DELETE FROM messages WHERE account_id=? AND draft_id=? AND id<>?", accountID, draftID, messageID); err != nil {
		return err
	}
	_, err := s.db.Exec("UPDATE messages SET draft_id=? WHERE account_id=? AND id=?", draftID, accountID, messageID)
	return err
}

// ThreadsOf returns the conversations of cached messages, in order and
// without repeats.
func (s *Store) ThreadsOf(accountID string, ids []string) ([]model.ThreadRef, error) {
	rows, err := s.db.Query("SELECT m.thread_id FROM json_each(?) j JOIN messages m ON m.account_id=? AND m.id=j.value ORDER BY j.key", mustJSON(nonNil(ids)), accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []model.ThreadRef
	seen := map[string]bool{}
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err != nil {
			return nil, err
		}
		if !seen[t] {
			seen[t] = true
			out = append(out, model.ThreadRef{AccountID: accountID, ThreadID: t})
		}
	}
	return out, rows.Err()
}

func (s *Store) DeleteMessage(accountID, id string) error {
	_, err := s.db.Exec("DELETE FROM messages WHERE account_id=? AND id=?", accountID, id)
	return err
}

// KnownIDs reports which of ids are cached.
func (s *Store) KnownIDs(accountID string, ids []string) (map[string]bool, error) {
	out := map[string]bool{}
	for start := 0; start < len(ids); start += 500 {
		chunk := ids[start:min(start+500, len(ids))]
		args := []any{accountID}
		for _, id := range chunk {
			args = append(args, id)
		}
		rows, err := s.db.Query("SELECT id FROM messages WHERE account_id=? AND id IN ("+strings.TrimSuffix(strings.Repeat("?,", len(chunk)), ",")+")", args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id string
			_ = rows.Scan(&id)
			out[id] = true
		}
		rows.Close()
	}
	return out, nil
}

// bodySearchText is what search looks through in a message's content.
func bodySearchText(html, text string) string {
	if strings.TrimSpace(text) == "" {
		text = gmail.HTMLToText(html)
	}
	r := []rune(strings.ToLower(text))
	return string(r[:min(len(r), 20_000)])
}

// SaveBody caches a message's content.
func (s *Store) SaveBody(accountID, id, html, text string, attachments []model.Attachment) error {
	visible := 0
	for _, a := range attachments {
		if !a.Inline {
			visible++
		}
	}
	m, err := s.Message(accountID, id)
	if errors.Is(err, model.ErrNotFound) {
		return nil
	} else if err != nil {
		return err
	}
	search := bodySearchText(html, text)
	_, err = s.db.Exec(`UPDATE messages SET body_loaded=1, body_html=?, body_text=?, attachments_json=?, has_attachments=?,
		body_search=?, search_text=? WHERE account_id=? AND id=?`,
		html, text, mustJSON(attachments), boolInt(visible > 0), search, searchText(m)+" "+search, accountID, id)
	return err
}

// indexHTMLBodies makes mail cached before version 3 searchable by its HTML.
func indexHTMLBodies(tx *sql.Tx) error {
	rows, err := tx.Query("SELECT rowid, body_html FROM messages WHERE body_loaded=1 AND trim(body_text)='' AND body_html<>''")
	if err != nil {
		return err
	}
	found := map[int64]string{}
	for rows.Next() {
		var id int64
		var html string
		if err := rows.Scan(&id, &html); err != nil {
			rows.Close()
			return err
		}
		found[id] = bodySearchText(html, "")
	}
	rows.Close()
	for id, text := range found {
		if _, err := tx.Exec("UPDATE messages SET body_search=?, search_text=search_text || ' ' || ? WHERE rowid=?", text, text, id); err != nil {
			return err
		}
	}
	return rows.Err()
}

// SetDraftIDs records which messages are drafts and their draft ids.
func (s *Store) SetDraftIDs(accountID string, byMessage map[string]string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec("UPDATE messages SET draft_id='' WHERE account_id=? AND draft_id<>''", accountID); err != nil {
		return err
	}
	for msg, draft := range byMessage {
		if _, err := tx.Exec("UPDATE messages SET draft_id=? WHERE account_id=? AND id=?", draft, accountID, msg); err != nil {
			return err
		}
	}
	return tx.Commit()
}

const messageCols = `m.account_id, m.id, m.summary_json, m.body_loaded, m.body_html, m.body_text, m.attachments_json, ` + messageTail

// summaryCols leaves the content out, which lists don't need.
const summaryCols = `m.account_id, m.id, m.summary_json, m.body_loaded, '', '', '[]', ` + messageTail

const messageTail = `m.draft_id, m.has_attachments, m.internal_date,
	COALESCE((SELECT group_concat(label_id) FROM message_labels ml WHERE ml.account_id=m.account_id AND ml.message_id=m.id),'')`

func scanMessage(row interface{ Scan(...any) error }, withBody bool) (model.Message, int64, error) {
	var m model.Message
	var acc, id, summary, html, text, atts, draft, labels string
	var loaded, hasAtt int
	var date int64
	if err := row.Scan(&acc, &id, &summary, &loaded, &html, &text, &atts, &draft, &hasAtt, &date, &labels); err != nil {
		return m, 0, err
	}
	_ = json.Unmarshal([]byte(summary), &m)
	m.Snippet = model.CleanSnippet(m.Snippet)
	m.AccountID, m.ID, m.DraftID = acc, id, draft
	m.LabelIDs = []string{}
	if labels != "" {
		m.LabelIDs = strings.Split(labels, ",")
	}
	m.Unread = slices.Contains(m.LabelIDs, "UNREAD")
	m.Starred = slices.Contains(m.LabelIDs, "STARRED")
	m.HasAttachments = hasAtt == 1
	m.BodyLoaded = loaded == 1
	m.Attachments = []model.Attachment{}
	if withBody {
		m.BodyHTML, m.BodyText = html, text
		_ = json.Unmarshal([]byte(atts), &m.Attachments)
		if m.Attachments == nil {
			m.Attachments = []model.Attachment{}
		}
	}
	for _, p := range []*[]model.Address{&m.To, &m.Cc, &m.Bcc, &m.ReplyTo} {
		if *p == nil {
			*p = []model.Address{}
		}
	}
	return m, date, nil
}

func (s *Store) Message(accountID, id string) (model.Message, error) {
	m, _, err := scanMessage(s.db.QueryRow("SELECT "+messageCols+" FROM messages m WHERE m.account_id=? AND m.id=?", accountID, id), true)
	if errors.Is(err, sql.ErrNoRows) {
		return m, model.NotFound("message")
	}
	return m, err
}

// ThreadMessages returns a conversation's cached messages, oldest first.
func (s *Store) ThreadMessages(accountID, threadID string, withBody bool) ([]model.Message, error) {
	cols := summaryCols
	if withBody {
		cols = messageCols
	}
	rows, err := s.db.Query("SELECT "+cols+" FROM messages m WHERE m.account_id=? AND m.thread_id=? ORDER BY m.internal_date, m.id", accountID, threadID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Message{}
	for rows.Next() {
		m, _, err := scanMessage(rows, withBody)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// ---- Thread lists -----------------------------------------------------------

// notHidden leaves out messages in Spam and Trash.
const notHidden = `NOT EXISTS (SELECT 1 FROM message_labels x WHERE x.account_id=m.account_id AND x.message_id=m.id AND x.label_id IN ('SPAM','TRASH'))`

func labelFilter(accountID, labelID string) (string, []any) {
	var where []string
	var args []any
	if labelID != "TRASH" && labelID != "SPAM" {
		// Trashing leaves the other labels on, so they don't decide alone.
		where = append(where, notHidden)
	}
	if labelID != AllMail {
		where = append(where, `EXISTS (SELECT 1 FROM message_labels x WHERE x.account_id=m.account_id AND x.message_id=m.id AND x.label_id=?)`)
		args = append(args, labelID)
	}
	if accountID != "" {
		where = append(where, "m.account_id=?")
		args = append(args, accountID)
	}
	return strings.Join(where, " AND "), args
}

// threadDate is when a conversation last had a message, which is the date
// summarize shows. Trashed and spam messages only count in those folders.
func threadDate(labelID string) string {
	visible := ""
	if labelID != "TRASH" && labelID != "SPAM" {
		visible = ` AND NOT EXISTS (SELECT 1 FROM message_labels x WHERE x.account_id=d.account_id AND x.message_id=d.id AND x.label_id IN ('SPAM','TRASH'))`
	}
	return "COALESCE((SELECT MAX(d.internal_date) FROM messages d WHERE d.account_id=m.account_id AND d.thread_id=m.thread_id" + visible + "),0)"
}

// ListThreads lists conversations with a message in labelID, newest first.
func (s *Store) ListThreads(q model.ThreadQuery, me map[string]string) (model.ThreadPage, error) {
	page := model.ThreadPage{Threads: []model.ThreadSummary{}}
	if q.Limit <= 0 || q.Limit > 200 {
		q.Limit = 50
	}
	where, args := labelFilter(q.AccountID, q.LabelID)
	if err := s.db.QueryRow("SELECT COUNT(*) FROM (SELECT DISTINCT m.account_id, m.thread_id FROM messages m WHERE "+where+")", args...).Scan(&page.Total); err != nil {
		return page, err
	}
	rows, err := s.db.Query("SELECT m.account_id, m.thread_id, "+threadDate(q.LabelID)+" latest FROM messages m WHERE "+where+
		" GROUP BY m.account_id, m.thread_id ORDER BY latest DESC LIMIT ? OFFSET ?", append(args, q.Limit, q.Offset)...)
	if err != nil {
		return page, err
	}
	var refs []model.ThreadRef
	for rows.Next() {
		var r model.ThreadRef
		var latest int64
		if err := rows.Scan(&r.AccountID, &r.ThreadID, &latest); err != nil {
			rows.Close()
			return page, err
		}
		refs = append(refs, r)
	}
	rows.Close()
	page.Threads, err = s.ThreadSummaries(refs, q.LabelID == "TRASH" || q.LabelID == "SPAM", me)
	return page, err
}

// ThreadSummaries summarizes the given conversations, in the order given.
// Trashed and spam messages are left out unless hidden is set.
func (s *Store) ThreadSummaries(refs []model.ThreadRef, hidden bool, me map[string]string) ([]model.ThreadSummary, error) {
	out := []model.ThreadSummary{}
	byThread := map[model.ThreadRef][]model.Message{}
	for start := 0; start < len(refs); start += 200 {
		chunk := refs[start:min(start+200, len(refs))]
		args := make([]any, 0, 2*len(chunk))
		for _, r := range chunk {
			args = append(args, r.AccountID, r.ThreadID)
		}
		rows, err := s.db.Query("SELECT "+summaryCols+" FROM messages m WHERE (m.account_id, m.thread_id) IN (VALUES "+
			strings.TrimSuffix(strings.Repeat("(?,?),", len(chunk)), ",")+") ORDER BY m.internal_date, m.id", args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			m, _, err := scanMessage(rows, false)
			if err != nil {
				rows.Close()
				return nil, err
			}
			ref := model.ThreadRef{AccountID: m.AccountID, ThreadID: m.ThreadID}
			byThread[ref] = append(byThread[ref], m)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	for _, r := range refs {
		t, ok := summarize(r, byThread[r], hidden, me)
		if !ok {
			// Everything in it is in Trash or Spam, as with a search there.
			t, ok = summarize(r, byThread[r], true, me)
		}
		if ok {
			out = append(out, t)
		}
	}
	return out, nil
}

func isHidden(m model.Message) bool {
	return slices.Contains(m.LabelIDs, "TRASH") || slices.Contains(m.LabelIDs, "SPAM")
}

func summarize(r model.ThreadRef, msgs []model.Message, hidden bool, me map[string]string) (model.ThreadSummary, bool) {
	t := model.ThreadSummary{AccountID: r.AccountID, ThreadID: r.ThreadID, Participants: []string{}, LabelIDs: []string{}}
	var latest time.Time
	for _, m := range msgs {
		if !hidden && isHidden(m) {
			continue
		}
		t.Count++
		if t.Subject == "" {
			t.Subject = m.Subject
		}
		date, _ := time.Parse(time.RFC3339, m.Date)
		if !date.Before(latest) {
			latest, t.LatestID, t.Snippet, t.Date = date, m.ID, m.Snippet, m.Date
			t.FromEmail = m.From.Email
		}
		t.Unread = t.Unread || m.Unread
		t.Starred = t.Starred || m.Starred
		t.Important = t.Important || slices.Contains(m.LabelIDs, "IMPORTANT")
		t.HasAttachments = t.HasAttachments || m.HasAttachments
		if m.DraftID != "" {
			t.DraftID = m.DraftID
		}
		for _, l := range m.LabelIDs {
			if !slices.Contains(t.LabelIDs, l) {
				t.LabelIDs = append(t.LabelIDs, l)
			}
		}
		name := m.From.Display()
		if strings.EqualFold(m.From.Email, me[r.AccountID]) {
			name = "me"
		}
		if slices.Contains(m.LabelIDs, "DRAFT") {
			continue
		}
		if i := slices.Index(t.Participants, name); i >= 0 {
			t.Participants = slices.Delete(t.Participants, i, i+1)
		}
		t.Participants = append(t.Participants, name)
	}
	if t.Count == 0 {
		return t, false
	}
	if len(t.Participants) > 3 {
		t.Participants = append(t.Participants[:1], t.Participants[len(t.Participants)-2:]...)
	}
	return t, true
}

// ThreadMessageIDs lists the message ids a thread action applies to. Trash
// and spam are skipped unless the action targets them.
func (s *Store) ThreadMessageIDs(accountID, threadID string, includeHidden bool) ([]string, error) {
	msgs, err := s.ThreadMessages(accountID, threadID, false)
	if err != nil {
		return nil, err
	}
	var ids []string
	for _, m := range msgs {
		if !includeHidden && isHidden(m) {
			continue
		}
		ids = append(ids, m.ID)
	}
	return ids, nil
}

// like matches text anywhere, taking % and _ literally.
func like(text string) string {
	return "%" + strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(text) + "%"
}

// folders are the names Gmail's in: and is: operators use.
var folders = map[string]string{
	"inbox": "INBOX", "trash": "TRASH", "spam": "SPAM", "sent": "SENT", "drafts": "DRAFT", "draft": "DRAFT",
	"unread": "UNREAD", "starred": "STARRED", "important": "IMPORTANT",
}

// searchTerms splits a query into words, keeping "quoted text" together.
func searchTerms(query string) []string {
	var out []string
	var cur strings.Builder
	quoted := false
	flush := func() {
		if t := strings.TrimSpace(cur.String()); t != "" {
			out = append(out, t)
		}
		cur.Reset()
	}
	for _, r := range query {
		switch {
		case r == '"':
			quoted = !quoted
		case !quoted && (r == ' ' || r == '\t' || r == '\n'):
			flush()
		default:
			cur.WriteRune(r)
		}
	}
	flush()
	return out
}

// SearchLocal finds cached conversations whose text contains every term. Of
// Gmail's operators it knows in:, is:, from:, to:, subject: and
// has:attachment.
func (s *Store) SearchLocal(accountID, query string, limit int, me map[string]string) ([]model.ThreadSummary, error) {
	terms := searchTerms(strings.ToLower(query))
	if len(terms) == 0 {
		return []model.ThreadSummary{}, nil
	}
	var where []string
	var args []any
	hidden := false
	match := func(column, text string) {
		where, args = append(where, column+` LIKE ? ESCAPE '\'`), append(args, like(text))
	}
	for _, t := range terms {
		op, value, _ := strings.Cut(t, ":")
		switch {
		case (op == "in" || op == "is") && folders[value] != "":
			where = append(where, `EXISTS (SELECT 1 FROM message_labels x WHERE x.account_id=m.account_id AND x.message_id=m.id AND x.label_id=?)`)
			args = append(args, folders[value])
			hidden = hidden || value == "trash" || value == "spam"
		case t == "in:anywhere":
			hidden = true
		case t == "is:read":
			where = append(where, "m.unread=0")
		case t == "has:attachment":
			where = append(where, "m.has_attachments=1")
		case op == "from" && value != "":
			match("lower(COALESCE(json_extract(m.summary_json,'$.from.name'),'')||' '||COALESCE(json_extract(m.summary_json,'$.from.email'),''))", value)
		case op == "to" && value != "":
			match("lower(COALESCE(json_extract(m.summary_json,'$.to'),''))", value)
		case op == "subject" && value != "":
			match("lower(COALESCE(json_extract(m.summary_json,'$.subject'),''))", value)
		default:
			match("m.search_text", t)
		}
	}
	if !hidden {
		where = append(where, notHidden)
	}
	if accountID != "" {
		where = append(where, "m.account_id=?")
		args = append(args, accountID)
	}
	if len(where) == 0 {
		where = append(where, "1")
	}
	rows, err := s.db.Query("SELECT m.account_id, m.thread_id, "+threadDate(AllMail)+" latest FROM messages m WHERE "+strings.Join(where, " AND ")+
		" GROUP BY m.account_id, m.thread_id ORDER BY latest DESC LIMIT ?", append(args, limit)...)
	if err != nil {
		return nil, err
	}
	var refs []model.ThreadRef
	for rows.Next() {
		var r model.ThreadRef
		var latest int64
		if err := rows.Scan(&r.AccountID, &r.ThreadID, &latest); err != nil {
			rows.Close()
			return nil, err
		}
		refs = append(refs, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return s.ThreadSummaries(refs, hidden, me)
}

// RecentMessages lists the newest cached messages in a label, or only the
// unread ones, for the CLI.
func (s *Store) RecentMessages(accountID, labelID string, unread bool, limit int) ([]model.Message, error) {
	where, args := labelFilter(accountID, labelID)
	if unread {
		where += " AND m.unread=1"
	}
	rows, err := s.db.Query("SELECT "+summaryCols+" FROM messages m WHERE "+where+" ORDER BY m.internal_date DESC LIMIT ?", append(args, limit)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Message{}
	for rows.Next() {
		m, _, err := scanMessage(rows, false)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// FindMessage looks a message up by id in any account.
func (s *Store) FindMessage(id string) (model.Message, error) {
	m, _, err := scanMessage(s.db.QueryRow("SELECT "+messageCols+" FROM messages m WHERE m.id=? LIMIT 1", id), true)
	if errors.Is(err, sql.ErrNoRows) {
		return m, model.NotFound("message")
	}
	return m, err
}

// ThreadsMissingBodies lists recent conversations in a label whose content
// hasn't been downloaded yet.
func (s *Store) ThreadsMissingBodies(accountID, labelID string, limit int) ([]string, error) {
	where, args := labelFilter(accountID, labelID)
	rows, err := s.db.Query("SELECT m.thread_id FROM messages m WHERE "+where+" AND m.body_loaded=0 GROUP BY m.thread_id ORDER BY MAX(m.internal_date) DESC LIMIT ?", append(args, limit)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// ---- Contacts ---------------------------------------------------------------

func (s *Store) Contacts(query string, limit int) ([]model.Address, error) {
	q := like(strings.ToLower(strings.TrimSpace(query)))
	rows, err := s.db.Query(`SELECT email, MAX(name) FROM contacts WHERE email LIKE ? ESCAPE '\' OR lower(name) LIKE ? ESCAPE '\'
		GROUP BY email ORDER BY SUM(score) DESC, MAX(last_seen) DESC LIMIT ?`, q, q, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Address{}
	for rows.Next() {
		var a model.Address
		if err := rows.Scan(&a.Email, &a.Name); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}
