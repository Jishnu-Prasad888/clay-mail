package store

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"

	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
)

const queueCols = `id,status,account_id,from_email,to_json,cc_json,bcc_json,subject,body_text,body_html,attachments_json,
	thread_id,in_reply_to,references_hdr,reply_to_id,agent,note,feedback,error,sent_id,revision,created_at,updated_at,decided_at`

// NewQueueID returns a short id an agent can type: q- and 8 lowercase
// base32 characters.
func NewQueueID() string {
	const alphabet = "abcdefghijkmnpqrstuvwxyz23456789"
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	for i := range b {
		b[i] = alphabet[int(b[i])%len(alphabet)]
	}
	return "q-" + string(b)
}

func scanQueue(row interface{ Scan(...any) error }) (model.QueueItem, error) {
	var q model.QueueItem
	var to, cc, bcc, atts string
	err := row.Scan(&q.ID, &q.Status, &q.AccountID, &q.FromEmail, &to, &cc, &bcc, &q.Subject, &q.BodyText, &q.BodyHTML, &atts,
		&q.ThreadID, &q.InReplyTo, &q.References, &q.ReplyToID, &q.Agent, &q.Note, &q.Feedback, &q.Error, &q.SentID, &q.Revision,
		&q.CreatedAt, &q.UpdatedAt, &q.DecidedAt)
	if err != nil {
		return q, err
	}
	_ = json.Unmarshal([]byte(to), &q.To)
	_ = json.Unmarshal([]byte(cc), &q.Cc)
	_ = json.Unmarshal([]byte(bcc), &q.Bcc)
	_ = json.Unmarshal([]byte(atts), &q.Attachments)
	for _, p := range []*[]string{&q.To, &q.Cc, &q.Bcc} {
		if *p == nil {
			*p = []string{}
		}
	}
	if q.Attachments == nil {
		q.Attachments = []model.AttachmentInput{}
	}
	return q, nil
}

// CreateQueueItem stores an agent-written message as pending.
func (s *Store) CreateQueueItem(id string, in model.QueueInput, fromEmail string) (model.QueueItem, error) {
	if id == "" {
		id = NewQueueID()
	}
	t := now()
	_, err := s.db.Exec(`INSERT INTO agent_queue(id,status,account_id,from_email,to_json,cc_json,bcc_json,subject,body_text,body_html,
		attachments_json,thread_id,in_reply_to,references_hdr,reply_to_id,agent,note,created_at,updated_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		id, model.QueuePending, in.AccountID, fromEmail, mustJSON(nonNil(in.To)), mustJSON(nonNil(in.Cc)), mustJSON(nonNil(in.Bcc)),
		in.Subject, in.BodyText, in.BodyHTML, mustJSON(nonNilAtt(in.Attachments)), in.ThreadID, in.InReplyTo, in.References, in.ReplyToID,
		strings.TrimSpace(in.Agent), strings.TrimSpace(in.Note), t, t)
	if err != nil {
		return model.QueueItem{}, err
	}
	return s.QueueItem(id)
}

func nonNil(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

func nonNilAtt(v []model.AttachmentInput) []model.AttachmentInput {
	if v == nil {
		return []model.AttachmentInput{}
	}
	return v
}

func (s *Store) QueueItem(id string) (model.QueueItem, error) {
	q, err := scanQueue(s.db.QueryRow("SELECT "+queueCols+" FROM agent_queue WHERE id=?", strings.TrimSpace(id)))
	if errors.Is(err, sql.ErrNoRows) {
		return q, model.Invalid("There's no queued message with the id %s", id)
	}
	return q, err
}

// QueueItems lists items in the given statuses (all when empty), newest
// first.
func (s *Store) QueueItems(statuses ...string) ([]model.QueueItem, error) {
	query := "SELECT " + queueCols + " FROM agent_queue"
	var args []any
	if len(statuses) > 0 {
		query += " WHERE status IN (" + strings.TrimSuffix(strings.Repeat("?,", len(statuses)), ",") + ")"
		for _, st := range statuses {
			args = append(args, st)
		}
	}
	query += " ORDER BY updated_at DESC LIMIT 500"
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.QueueItem{}
	for rows.Next() {
		q, err := scanQueue(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, q)
	}
	return out, rows.Err()
}

// QueueEdit says how UpdateQueueContent applies.
type QueueEdit struct {
	// Revision is the version the edit is based on; 0 takes any.
	Revision int
	// Resubmit puts the item back up for approval, with a new note if given.
	Resubmit bool
	Note     *string
}

// ErrRevised tells that an item changed since it was shown.
var ErrRevised = model.Invalid("This draft changed in the meantime. Look at the new version first.")

// UpdateQueueContent replaces a pending or rejected item's content in one
// step, so an approved message can't be changed under the sender. A reply
// moved to another account leaves its conversation, which only the first
// account has.
func (s *Store) UpdateQueueContent(id string, in model.QueueInput, fromEmail string, edit QueueEdit) (model.QueueItem, error) {
	var sets []string
	var args []any
	for _, col := range []string{"thread_id", "in_reply_to", "references_hdr", "reply_to_id"} {
		sets, args = append(sets, col+"=CASE WHEN account_id=? THEN "+col+" ELSE '' END"), append(args, in.AccountID)
	}
	for _, v := range []struct {
		col   string
		value any
	}{
		{"account_id", in.AccountID}, {"from_email", fromEmail},
		{"to_json", mustJSON(nonNil(in.To))}, {"cc_json", mustJSON(nonNil(in.Cc))}, {"bcc_json", mustJSON(nonNil(in.Bcc))},
		{"subject", in.Subject}, {"body_text", in.BodyText}, {"body_html", in.BodyHTML},
		{"attachments_json", mustJSON(nonNilAtt(in.Attachments))}, {"updated_at", now()},
	} {
		sets, args = append(sets, v.col+"=?"), append(args, v.value)
	}
	sets = append(sets, "revision=revision+1", "error=''")
	if edit.Resubmit {
		sets = append(sets, "status='pending'", "notified=0")
	}
	if edit.Note != nil {
		sets, args = append(sets, "note=?"), append(args, *edit.Note)
	}
	return s.updateQueue(id, sets, args, edit.Revision, model.QueuePending, model.QueueRejected)
}

// updateQueue changes an item that is in one of the allowed statuses and, if
// revision isn't 0, still at that revision.
func (s *Store) updateQueue(id string, sets []string, args []any, revision int, allowed ...string) (model.QueueItem, error) {
	q, args := withStatuses("UPDATE agent_queue SET "+strings.Join(sets, ", ")+" WHERE id=?", append(args, id), allowed)
	if revision != 0 {
		q, args = q+" AND revision=?", append(args, revision)
	}
	res, err := s.db.Exec(q, args...)
	if err != nil {
		return model.QueueItem{}, err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		return s.QueueItem(id)
	}
	cur, err := s.QueueItem(id)
	if err != nil {
		return cur, err
	}
	if revision != 0 && cur.Revision != revision && (len(allowed) == 0 || slices.Contains(allowed, cur.Status)) {
		return cur, ErrRevised
	}
	return model.QueueItem{}, s.transitionError(id)
}

func withStatuses(q string, args []any, allowed []string) (string, []any) {
	if len(allowed) == 0 {
		return q, args
	}
	q += " AND status IN (" + strings.TrimSuffix(strings.Repeat("?,", len(allowed)), ",") + ")"
	for _, st := range allowed {
		args = append(args, st)
	}
	return q, args
}

// QueueTransition moves an item to status `to` if it is in one of `from`.
type QueueTransition struct {
	To   string
	From []string
	// Revision is the version that was looked at; 0 takes any.
	Revision int
	Feedback *string
	Error    *string
	SentID   *string
	Note     *string
	Decided  bool
}

func (s *Store) TransitionQueue(id string, t QueueTransition) (model.QueueItem, error) {
	sets := []string{"status=?", "updated_at=?"}
	args := []any{t.To, now()}
	if t.Feedback != nil {
		sets, args = append(sets, "feedback=?"), append(args, *t.Feedback)
	}
	if t.Error != nil {
		sets, args = append(sets, "error=?"), append(args, *t.Error)
	}
	if t.SentID != nil {
		sets, args = append(sets, "sent_id=?"), append(args, *t.SentID)
	}
	if t.Note != nil {
		sets, args = append(sets, "note=?"), append(args, *t.Note)
	}
	if t.Decided {
		sets, args = append(sets, "decided_at=?"), append(args, now())
	}
	if t.To == model.QueuePending {
		sets = append(sets, "notified=0")
	}
	return s.updateQueue(id, sets, args, t.Revision, t.From...)
}

func (s *Store) transitionError(id string) error {
	q, err := s.QueueItem(id)
	if err != nil {
		return err
	}
	switch q.Status {
	case model.QueueSending:
		return model.Invalid("That message is being sent and can't be changed")
	case model.QueueSent:
		return model.Invalid("That message was already sent")
	case model.QueueDiscarded:
		return model.Invalid("That message was discarded")
	case model.QueueRejected:
		return model.Invalid("That message was rejected; edit it from the Rejected pile")
	}
	return model.Invalid("That message is %s and can't be changed that way", q.Status)
}

func (s *Store) DeleteQueueItem(id string) error {
	_, err := s.db.Exec("DELETE FROM agent_queue WHERE id=? AND status IN ('sent','discarded')", id)
	return err
}

func (s *Store) QueueCounts() (model.QueueCounts, error) {
	var c model.QueueCounts
	err := s.db.QueryRow("SELECT COALESCE(SUM(status='pending'),0), COALESCE(SUM(status='rejected'),0) FROM agent_queue").Scan(&c.Pending, &c.Rejected)
	return c, err
}

// QueueVersion changes whenever the queue does, so the app can poll it
// cheaply for items the CLI added.
func (s *Store) QueueVersion() string {
	var n int
	var last sql.NullString
	_ = s.db.QueryRow("SELECT COUNT(*), MAX(updated_at) FROM agent_queue").Scan(&n, &last)
	return strconv.Itoa(n) + "|" + last.String
}

// UnnotifiedPending returns pending items the app hasn't announced yet and
// marks them announced.
func (s *Store) UnnotifiedPending() ([]model.QueueItem, error) {
	rows, err := s.db.Query("SELECT " + queueCols + " FROM agent_queue WHERE status='pending' AND notified=0 ORDER BY created_at")
	if err != nil {
		return nil, err
	}
	var out []model.QueueItem
	for rows.Next() {
		q, err := scanQueue(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, q)
	}
	rows.Close()
	for _, q := range out {
		if _, err := s.db.Exec("UPDATE agent_queue SET notified=1 WHERE id=?", q.ID); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// RecoverSending returns items left in "sending" without a message waiting to
// go out, which a crash can cause, to the queue. It returns how many.
func (s *Store) RecoverSending() (int64, error) {
	res, err := s.db.Exec(`UPDATE agent_queue SET status='pending', notified=1, updated_at=?,
		error='Clay Mail stopped while this was being sent. It may have gone out already, so check Sent before approving it again.'
		WHERE status='sending' AND id NOT IN (SELECT COALESCE(json_extract(payload,'$.queueId'),'') FROM mutations WHERE op='send')`, now())
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}
