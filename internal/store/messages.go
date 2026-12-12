package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/Jishnu-Prasad888/my-mail/internal/model"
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
	if err := upsertMessage(tx, m, internalDate); err != nil {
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
	for i, m := range list {
		if err := upsertMessage(tx, m, dates[i]); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func upsertMessage(tx *sql.Tx, m model.Message, internalDate int64) error {
	summary := m
	summary.BodyHTML, summary.BodyText, summary.Attachments, summary.LabelIDs = "", "", nil, nil
	_, err := tx.Exec(`INSERT INTO messages(account_id,id,thread_id,internal_date,has_attachments,summary_json,search_text)
		VALUES(?,?,?,?,?,?,?)
		ON CONFLICT(account_id,id) DO UPDATE SET thread_id=excluded.thread_id, internal_date=excluded.internal_date,
		summary_json=excluded.summary_json, search_text=excluded.search_text || CASE WHEN messages.body_loaded=1 THEN ' ' || substr(messages.body_text,1,20000) ELSE '' END,
		has_attachments=CASE WHEN messages.body_loaded=1 THEN messages.has_attachments ELSE excluded.has_attachments END`,
		m.AccountID, m.ID, m.ThreadID, internalDate, boolInt(m.HasAttachments), mustJSON(summary), searchText(m))
	if err != nil {
		return err
	}
	if err := setLabels(tx, m.AccountID, m.ID, m.LabelIDs); err != nil {
		return err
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
	add := func(a model.Address, score int) error {
		if a.Email == "" || strings.Contains(a.Email, "noreply") || strings.Contains(a.Email, "no-reply") {
			return nil
		}
		_, err := tx.Exec(`INSERT INTO contacts(email,name,score,last_seen) VALUES(?,?,?,?)
			ON CONFLICT(email) DO UPDATE SET name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE contacts.name END,
			score=contacts.score+excluded.score, last_seen=MAX(contacts.last_seen, excluded.last_seen)`,
			strings.ToLower(a.Email), a.Name, score, date)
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

// LabelChange is how one message's labels changed, for unread counters.
type LabelChange struct {
	Before, After []string
}

// MessageLabels returns a message's current labels.
func (s *Store) MessageLabels(accountID, id string) ([]string, error) {
	rows, err := s.db.Query("SELECT label_id FROM message_labels WHERE account_id=? AND message_id=?", accountID, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var l string
		if err := rows.Scan(&l); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// SetMessageLabels replaces a message's labels and keeps unread counters
// roughly right until the next sync.
func (s *Store) SetMessageLabels(accountID, id string, labels []string) error {
	before, err := s.MessageLabels(accountID, id)
	if err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := setLabels(tx, accountID, id, labels); err != nil {
		return err
	}
	if err := adjustCounts(tx, accountID, before, labels); err != nil {
		return err
	}
	return tx.Commit()
}

// ModifyLabels adds and removes labels on messages, returning which messages
// actually changed.
func (s *Store) ModifyLabels(accountID string, ids, add, remove []string) ([]string, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var changed []string
	for _, id := range ids {
		rows, err := tx.Query("SELECT label_id FROM message_labels WHERE account_id=? AND message_id=?", accountID, id)
		if err != nil {
			return nil, err
		}
		var before []string
		for rows.Next() {
			var l string
			_ = rows.Scan(&l)
			before = append(before, l)
		}
		rows.Close()
		after := slices.DeleteFunc(slices.Clone(before), func(l string) bool { return slices.Contains(remove, l) })
		for _, l := range add {
			if !slices.Contains(after, l) {
				after = append(after, l)
			}
		}
		sort.Strings(before)
		sort.Strings(after)
		if slices.Equal(before, after) {
			continue
		}
		if err := setLabels(tx, accountID, id, after); err != nil {
			return nil, err
		}
		if err := adjustCounts(tx, accountID, before, after); err != nil {
			return nil, err
		}
		changed = append(changed, id)
	}
	return changed, tx.Commit()
}

func adjustCounts(tx execer, accountID string, before, after []string) error {
	wasUnread, isUnread := slices.Contains(before, "UNREAD"), slices.Contains(after, "UNREAD")
	delta := map[string]int{}
	for _, l := range before {
		if wasUnread {
			delta[l]--
		}
	}
	for _, l := range after {
		if isUnread {
			delta[l]++
		}
	}
	for l, d := range delta {
		if d == 0 || l == "UNREAD" {
			continue
		}
		if _, err := tx.Exec("UPDATE labels SET unread=MAX(0, unread+?) WHERE account_id=? AND id=?", d, accountID, l); err != nil {
			return err
		}
	}
	return nil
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

// SaveBody caches a message's content.
func (s *Store) SaveBody(accountID, id, html, text string, attachments []model.Attachment) error {
	visible := 0
	for _, a := range attachments {
		if !a.Inline {
			visible++
		}
	}
	_, err := s.db.Exec(`UPDATE messages SET body_loaded=1, body_html=?, body_text=?, attachments_json=?, has_attachments=?,
		search_text=search_text || ' ' || lower(substr(?,1,20000)) WHERE account_id=? AND id=?`,
		html, text, mustJSON(attachments), boolInt(visible > 0), text, accountID, id)
	return err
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

const messageCols = `m.account_id, m.id, m.summary_json, m.body_loaded, m.body_html, m.body_text, m.attachments_json, m.draft_id, m.has_attachments, m.internal_date,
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
	rows, err := s.db.Query("SELECT "+messageCols+" FROM messages m WHERE m.account_id=? AND m.thread_id=? ORDER BY m.internal_date, m.id", accountID, threadID)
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

func labelFilter(accountID, labelID string) (string, []any) {
	var where []string
	var args []any
	if labelID == AllMail {
		where = append(where, `NOT EXISTS (SELECT 1 FROM message_labels x WHERE x.account_id=m.account_id AND x.message_id=m.id AND x.label_id IN ('SPAM','TRASH'))`)
	} else {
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
	for _, r := range refs {
		t, ok, err := s.summarize(r, q.LabelID, me)
		if err != nil {
			return page, err
		}
		if ok {
			page.Threads = append(page.Threads, t)
		}
	}
	return page, nil
}

// ThreadSummaries summarizes the given conversations, in the order given.
func (s *Store) ThreadSummaries(refs []model.ThreadRef, me map[string]string) ([]model.ThreadSummary, error) {
	out := []model.ThreadSummary{}
	for _, r := range refs {
		t, ok, err := s.summarize(r, AllMail, me)
		if err != nil {
			return nil, err
		}
		if ok {
			out = append(out, t)
		}
	}
	return out, nil
}

func (s *Store) summarize(r model.ThreadRef, labelID string, me map[string]string) (model.ThreadSummary, bool, error) {
	msgs, err := s.ThreadMessages(r.AccountID, r.ThreadID, false)
	if err != nil {
		return model.ThreadSummary{}, false, err
	}
	hidden := labelID != "TRASH" && labelID != "SPAM"
	t := model.ThreadSummary{AccountID: r.AccountID, ThreadID: r.ThreadID, Participants: []string{}, LabelIDs: []string{}}
	var latest time.Time
	for _, m := range msgs {
		if hidden && (slices.Contains(m.LabelIDs, "TRASH") || slices.Contains(m.LabelIDs, "SPAM")) {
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
		return t, false, nil
	}
	if len(t.Participants) > 3 {
		t.Participants = append(t.Participants[:1], t.Participants[len(t.Participants)-2:]...)
	}
	return t, true, nil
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
		if !includeHidden && (slices.Contains(m.LabelIDs, "TRASH") || slices.Contains(m.LabelIDs, "SPAM")) {
			continue
		}
		ids = append(ids, m.ID)
	}
	return ids, nil
}

// SearchLocal finds cached conversations whose text contains every term.
func (s *Store) SearchLocal(accountID, query string, limit int, me map[string]string) ([]model.ThreadSummary, error) {
	terms := strings.Fields(strings.ToLower(query))
	if len(terms) == 0 {
		return []model.ThreadSummary{}, nil
	}
	var where []string
	var args []any
	for _, t := range terms {
		where = append(where, "m.search_text LIKE ? ESCAPE '\\'")
		args = append(args, "%"+strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(t)+"%")
	}
	if accountID != "" {
		where = append(where, "m.account_id=?")
		args = append(args, accountID)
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
	return s.ThreadSummaries(refs, me)
}

// RecentMessages lists the newest cached messages in a label, for the CLI.
func (s *Store) RecentMessages(accountID, labelID string, limit int) ([]model.Message, error) {
	where, args := labelFilter(accountID, labelID)
	rows, err := s.db.Query("SELECT "+messageCols+" FROM messages m WHERE "+where+" ORDER BY m.internal_date DESC LIMIT ?", append(args, limit)...)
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
	q := "%" + strings.ToLower(strings.TrimSpace(query)) + "%"
	rows, err := s.db.Query("SELECT email, name FROM contacts WHERE email LIKE ? OR lower(name) LIKE ? ORDER BY score DESC, last_seen DESC LIMIT ?", q, q, limit)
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
