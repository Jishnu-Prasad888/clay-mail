// Package store is the local SQLite database: the mail cache, the upload
// queue, the agent approval queue and preferences. The app and the claymail
// CLI open the same file; WAL mode lets them do so concurrently.
package store

import (
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"sort"
	"strconv"
	"strings"
	"time"

	_ "github.com/mattn/go-sqlite3"

	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
)

//go:embed migrations/*.sql
var migrations embed.FS

type Store struct {
	db *sql.DB
}

// Open opens (creating if needed) the database at path and migrates it.
func Open(path string) (*Store, error) {
	dsn := "file:" + path + "?_foreign_keys=on&_journal_mode=WAL&_busy_timeout=8000&_txlock=immediate&_synchronous=NORMAL"
	return open(dsn, 4)
}

// OpenMemory opens a private in-memory database, for tests.
func OpenMemory() (*Store, error) {
	return open("file::memory:?_foreign_keys=on", 1)
}

func open(dsn string, conns int) (*Store, error) {
	db, err := sql.Open("sqlite3", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(conns)
	db.SetMaxIdleConns(conns)
	db.SetConnMaxLifetime(0)
	s := &Store{db: db}
	if err := s.migrate(); err != nil {
		db.Close()
		return nil, fmt.Errorf("database migration failed: %w", err)
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) migrate() error {
	var version int
	if err := s.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	entries, err := fs.ReadDir(migrations, "migrations")
	if err != nil {
		return err
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })
	for _, entry := range entries {
		n, err := strconv.Atoi(strings.SplitN(entry.Name(), "_", 2)[0])
		if err != nil || n <= version {
			continue
		}
		body, err := migrations.ReadFile("migrations/" + entry.Name())
		if err != nil {
			return err
		}
		tx, err := s.db.Begin()
		if err != nil {
			return err
		}
		if _, err := tx.Exec(string(body)); err != nil {
			tx.Rollback()
			return fmt.Errorf("%s: %w", entry.Name(), err)
		}
		if n == 3 {
			if err := indexHTMLBodies(tx); err != nil {
				tx.Rollback()
				return fmt.Errorf("%s: %w", entry.Name(), err)
			}
		}
		if _, err := tx.Exec(fmt.Sprintf("PRAGMA user_version = %d", n)); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		version = n
	}
	return nil
}

// stamp writes every digit, so times also compare correctly as text.
func stamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000000000Z07:00") }

func now() string { return stamp(time.Now()) }

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func mustJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return "null"
	}
	return string(b)
}

// ---- Accounts ---------------------------------------------------------------

func (s *Store) UpsertAccount(a model.Account) error {
	_, err := s.db.Exec(`INSERT INTO accounts(id,email,display_name,avatar_url,needs_reauth,created_at)
		VALUES(?,?,?,?,0,?)
		ON CONFLICT(id) DO UPDATE SET email=excluded.email, display_name=excluded.display_name,
		avatar_url=excluded.avatar_url, needs_reauth=0`,
		a.ID, a.Email, a.DisplayName, a.AvatarURL, now())
	return err
}

func scanAccount(row interface{ Scan(...any) error }) (model.Account, error) {
	var a model.Account
	var reauth int
	err := row.Scan(&a.ID, &a.Email, &a.DisplayName, &a.AvatarURL, &reauth)
	a.NeedsReauth = reauth == 1
	a.Connected = !a.NeedsReauth
	return a, err
}

const accountCols = "id,email,display_name,avatar_url,needs_reauth"

func (s *Store) Accounts() ([]model.Account, error) {
	rows, err := s.db.Query("SELECT " + accountCols + " FROM accounts ORDER BY created_at, email")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Account{}
	for rows.Next() {
		a, err := scanAccount(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Store) Account(id string) (model.Account, error) {
	a, err := scanAccount(s.db.QueryRow("SELECT "+accountCols+" FROM accounts WHERE id=?", id))
	if errors.Is(err, sql.ErrNoRows) {
		return a, model.NotFound("account")
	}
	return a, err
}

// AccountByEmail finds an account by its address, case-insensitively.
func (s *Store) AccountByEmail(email string) (model.Account, error) {
	a, err := scanAccount(s.db.QueryRow("SELECT "+accountCols+" FROM accounts WHERE lower(email)=lower(?)", strings.TrimSpace(email)))
	if errors.Is(err, sql.ErrNoRows) {
		return a, model.Invalid("No signed-in account has the address %s", email)
	}
	return a, err
}

// RemoveAccount deletes the account's mail and discards agent drafts that
// were waiting to be sent from it.
func (s *Store) RemoveAccount(id string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec("DELETE FROM accounts WHERE id=?", id); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE agent_queue SET status='discarded', error='The account was removed.', updated_at=?
		WHERE account_id=? AND status IN ('pending','rejected','sending')`, now(), id); err != nil {
		return err
	}
	return tx.Commit()
}

// SetNeedsReauth reports whether the flag changed.
func (s *Store) SetNeedsReauth(id string, v bool) (bool, error) {
	res, err := s.db.Exec("UPDATE accounts SET needs_reauth=? WHERE id=? AND needs_reauth<>?", boolInt(v), id, boolInt(v))
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

func (s *Store) HistoryID(accountID string) (string, error) {
	var h string
	err := s.db.QueryRow("SELECT history_id FROM accounts WHERE id=?", accountID).Scan(&h)
	return h, err
}

func (s *Store) SetHistoryID(accountID, historyID string) error {
	_, err := s.db.Exec("UPDATE accounts SET history_id=? WHERE id=?", historyID, accountID)
	return err
}

func (s *Store) SetSyncStatus(accountID, status, message string) error {
	if status == "idle" {
		_, err := s.db.Exec("UPDATE accounts SET sync_status=?, sync_message='', last_synced_at=? WHERE id=?", status, now(), accountID)
		return err
	}
	_, err := s.db.Exec("UPDATE accounts SET sync_status=?, sync_message=? WHERE id=?", status, message, accountID)
	return err
}

// ResetStaleSyncing clears "syncing" left behind by a crash.
func (s *Store) ResetStaleSyncing() error {
	_, err := s.db.Exec("UPDATE accounts SET sync_status='idle' WHERE sync_status='syncing'")
	return err
}

// SyncOverview combines every account's state; the worst one wins.
func (s *Store) SyncOverview() (model.SyncState, error) {
	rows, err := s.db.Query("SELECT sync_status, sync_message, COALESCE(last_synced_at,'') FROM accounts")
	if err != nil {
		return model.SyncState{}, err
	}
	defer rows.Close()
	rank := map[string]int{"idle": 0, "offline": 1, "error": 2, "syncing": 3}
	out := model.SyncState{Status: "idle"}
	oldest := ""
	for rows.Next() {
		var st, msg, last string
		if err := rows.Scan(&st, &msg, &last); err != nil {
			return out, err
		}
		if rank[st] > rank[out.Status] {
			out.Status, out.Message = st, msg
		}
		if last != "" && (oldest == "" || last < oldest) {
			oldest = last
		}
	}
	out.LastSyncedAt = oldest
	return out, rows.Err()
}

// ---- Preferences ------------------------------------------------------------

func (s *Store) Preferences() (model.Preferences, error) {
	var raw string
	err := s.db.QueryRow("SELECT json FROM preferences WHERE id=1").Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return model.DefaultPreferences(), nil
	}
	if err != nil {
		return model.Preferences{}, err
	}
	p := model.DefaultPreferences()
	p.Version = 0 // stored preferences without a version predate versioning
	if err := json.Unmarshal([]byte(raw), &p); err != nil {
		return model.DefaultPreferences(), nil
	}
	p.Migrate()
	p.Normalize()
	return p, nil
}

func (s *Store) SetPreferences(p model.Preferences) error {
	_, err := s.db.Exec("INSERT INTO preferences(id,json) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json", mustJSON(p))
	return err
}

// ---- Allowed senders --------------------------------------------------------

// AllowedSenders lists the addresses whose mail may load images and run
// scripts, in lower case.
func (s *Store) AllowedSenders() ([]string, error) {
	rows, err := s.db.Query("SELECT email FROM allowed_senders ORDER BY email")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var email string
		if err := rows.Scan(&email); err != nil {
			return nil, err
		}
		out = append(out, email)
	}
	return out, rows.Err()
}

// AllowSender adds an address to the allowed senders, or takes it off.
func (s *Store) AllowSender(email string, allowed bool) error {
	email = strings.ToLower(strings.TrimSpace(email))
	if at := strings.LastIndex(email, "@"); at < 1 || at == len(email)-1 {
		return model.Invalid("%q isn't an email address", email)
	}
	if !allowed {
		_, err := s.db.Exec("DELETE FROM allowed_senders WHERE email=?", email)
		return err
	}
	_, err := s.db.Exec("INSERT INTO allowed_senders(email,added_at) VALUES(?,?) ON CONFLICT(email) DO NOTHING", email, now())
	return err
}

// ---- Labels -----------------------------------------------------------------

// ReplaceLabels stores an account's label list, keeping known counts.
func (s *Store) ReplaceLabels(accountID string, labels []model.Label) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	ids := make([]any, 0, len(labels)+1)
	ids = append(ids, accountID)
	for _, l := range labels {
		ids = append(ids, l.ID)
		if _, err := tx.Exec(`INSERT INTO labels(account_id,id,name,type,color,text_color,unread,total,hidden) VALUES(?,?,?,?,?,?,?,?,?)
			ON CONFLICT(account_id,id) DO UPDATE SET name=excluded.name, type=excluded.type, color=excluded.color,
			text_color=excluded.text_color, hidden=excluded.hidden,
			unread=CASE WHEN excluded.total>=0 THEN excluded.unread ELSE labels.unread END,
			total=CASE WHEN excluded.total>=0 THEN excluded.total ELSE labels.total END`,
			accountID, l.ID, l.Name, l.Type, l.Color, l.TextColor, l.Unread, l.Total, boolInt(l.Hidden)); err != nil {
			return err
		}
	}
	q := "DELETE FROM labels WHERE account_id=?"
	if len(labels) > 0 {
		q += " AND id NOT IN (" + strings.TrimSuffix(strings.Repeat("?,", len(labels)), ",") + ")"
	}
	if _, err := tx.Exec(q, ids...); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) SetLabelCounts(accountID, labelID string, unread, total int) error {
	_, err := s.db.Exec("UPDATE labels SET unread=?, total=? WHERE account_id=? AND id=?", unread, total, accountID, labelID)
	return err
}

func (s *Store) Labels() ([]model.Label, error) {
	rows, err := s.db.Query("SELECT account_id,id,name,type,color,text_color,unread,total,hidden FROM labels ORDER BY account_id, type, lower(name)")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Label{}
	for rows.Next() {
		var l model.Label
		var hidden int
		if err := rows.Scan(&l.AccountID, &l.ID, &l.Name, &l.Type, &l.Color, &l.TextColor, &l.Unread, &l.Total, &hidden); err != nil {
			return nil, err
		}
		l.Hidden = hidden == 1
		out = append(out, l)
	}
	return out, rows.Err()
}

// UnreadInbox is the total unread count across inboxes, for the tray.
func (s *Store) UnreadInbox() int {
	var n int
	_ = s.db.QueryRow("SELECT COALESCE(SUM(unread),0) FROM labels WHERE id='INBOX'").Scan(&n)
	return n
}

// ---- Cache size -------------------------------------------------------------

// CacheSize is how many bytes of message content are stored.
func (s *Store) CacheSize() (int64, error) {
	var n int64
	err := s.db.QueryRow("SELECT COALESCE(SUM(octet_length(body_html)+octet_length(body_text)),0) FROM messages WHERE body_loaded=1").Scan(&n)
	return n, err
}

// TrimBodies drops the content of the oldest messages until at most limit
// bytes are left. Lists and search keep working; opening a message downloads
// it again.
func (s *Store) TrimBodies(limit int64) error {
	_, err := s.db.Exec(`UPDATE messages SET body_loaded=0, body_html='', body_text='' WHERE rowid IN (
		SELECT rowid FROM (
			SELECT rowid, SUM(octet_length(body_html)+octet_length(body_text)) OVER (ORDER BY internal_date DESC, id) total
			FROM messages WHERE body_loaded=1 AND draft_id=''
		) WHERE total>?)`, limit)
	return err
}

// ClearBodies drops all downloaded content and shrinks the database file.
func (s *Store) ClearBodies() error {
	if err := s.TrimBodies(-1); err != nil {
		return err
	}
	_, err := s.db.Exec("VACUUM")
	return err
}

// ---- Cursors ----------------------------------------------------------------

func (s *Store) Cursor(accountID, labelID string) (token string, exhausted, ok bool, err error) {
	var ex int
	err = s.db.QueryRow("SELECT page_token, exhausted FROM label_cursors WHERE account_id=? AND label_id=?", accountID, labelID).Scan(&token, &ex)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, false, nil
	}
	return token, ex == 1, err == nil, err
}

func (s *Store) SetCursor(accountID, labelID, token string, exhausted bool) error {
	_, err := s.db.Exec(`INSERT INTO label_cursors(account_id,label_id,page_token,exhausted) VALUES(?,?,?,?)
		ON CONFLICT(account_id,label_id) DO UPDATE SET page_token=excluded.page_token, exhausted=excluded.exhausted`,
		accountID, labelID, token, boolInt(exhausted))
	return err
}

// Cursor is where "load older" continues for a label.
type Cursor struct {
	Label, Token string
}

// FinishFullSync records a complete download in one step. With replace set,
// cached mail that isn't in ids is dropped, which is how mail deleted on the
// server disappears after Gmail's history has expired.
func (s *Store) FinishFullSync(accountID string, ids []string, cursors []Cursor, historyID string, replace bool) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if replace {
		if _, err := tx.Exec("DELETE FROM messages WHERE account_id=? AND id NOT IN (SELECT value FROM json_each(?))", accountID, mustJSON(nonNil(ids))); err != nil {
			return err
		}
		if _, err := tx.Exec("DELETE FROM label_cursors WHERE account_id=?", accountID); err != nil {
			return err
		}
	}
	for _, c := range cursors {
		if _, err := tx.Exec("INSERT OR REPLACE INTO label_cursors(account_id,label_id,page_token,exhausted) VALUES(?,?,?,?)",
			accountID, c.Label, c.Token, boolInt(c.Token == "")); err != nil {
			return err
		}
	}
	if _, err := tx.Exec("UPDATE accounts SET history_id=? WHERE id=?", historyID, accountID); err != nil {
		return err
	}
	return tx.Commit()
}

// ---- Mutations --------------------------------------------------------------

type Mutation struct {
	ID        int64
	AccountID string
	Op        string
	Payload   model.JSON
	Attempts  int
}

// Enqueue stores a change to upload once delay has passed.
func (s *Store) Enqueue(m Mutation, delay time.Duration) (int64, error) {
	res, err := s.db.Exec("INSERT INTO mutations(account_id,op,payload,not_before,created_at) VALUES(?,?,?,?,?)",
		m.AccountID, m.Op, mustJSON(m.Payload), stamp(time.Now().Add(delay)), now())
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

// scheduled is a waiting change and when it may go out.
type scheduled struct {
	Mutation
	at time.Time
}

// touches lists the messages a change affects; mail being sent affects none.
func (m Mutation) touches() []string {
	if m.Op == "send" {
		return nil
	}
	return model.Strs(m.Payload, "ids")
}

// Blocker keeps changes to a message in order: once one has to wait, later
// ones for the same message wait with it.
type Blocker map[string]bool

// Blocked reports whether m must wait for an earlier change.
func (b Blocker) Blocked(m Mutation) bool {
	for _, id := range m.touches() {
		if b[m.AccountID+"/"+id] {
			return true
		}
	}
	return false
}

// Block makes later changes to m's messages wait.
func (b Blocker) Block(m Mutation) {
	for _, id := range m.touches() {
		b[m.AccountID+"/"+id] = true
	}
}

// schedule lists waiting changes that nothing earlier holds back, oldest
// first. Those of an account that has to be reconnected wait until it is.
// Mail that isn't due yet comes without its payload, which can be large.
func (s *Store) schedule() ([]scheduled, error) {
	t := time.Now()
	rows, err := s.db.Query(`SELECT id,account_id,op,CASE WHEN op='send' AND not_before>? THEN '{}' ELSE payload END,attempts,not_before,state
		FROM mutations WHERE account_id NOT IN (SELECT id FROM accounts WHERE needs_reauth=1) ORDER BY id`, stamp(t))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []scheduled
	blocked := Blocker{}
	for rows.Next() {
		var m scheduled
		var payload, at, state string
		if err := rows.Scan(&m.ID, &m.AccountID, &m.Op, &payload, &m.Attempts, &at, &state); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(payload), &m.Payload)
		if m.Payload == nil {
			m.Payload = model.JSON{}
		}
		m.at, _ = time.Parse(time.RFC3339Nano, at)
		held := blocked.Blocked(m.Mutation)
		if held || state != "queued" || m.at.After(t) {
			blocked.Block(m.Mutation)
		}
		if !held && state == "queued" {
			out = append(out, m)
		}
	}
	return out, rows.Err()
}

// DueMutations returns changes ready to upload, oldest first.
func (s *Store) DueMutations(limit int) ([]Mutation, error) {
	waiting, err := s.schedule()
	if err != nil {
		return nil, err
	}
	t := time.Now()
	var out []Mutation
	for _, m := range waiting {
		// Mail that came due just now was read without its payload; it is
		// picked up in the next round.
		if m.at.After(t) || (m.Op == "send" && len(m.Payload) == 0) {
			continue
		}
		if out = append(out, m.Mutation); len(out) == limit {
			break
		}
	}
	return out, nil
}

// NextMutationAt is when the next waiting change may go out.
func (s *Store) NextMutationAt() (time.Time, bool) {
	waiting, err := s.schedule()
	if err != nil || len(waiting) == 0 {
		return time.Time{}, false
	}
	next := waiting[0].at
	for _, m := range waiting[1:] {
		if m.at.Before(next) {
			next = m.at
		}
	}
	return next, true
}

// ExpediteSends makes mail that only waits for the undo delay due now, and
// returns how many messages are waiting to be sent.
func (s *Store) ExpediteSends() int {
	_, _ = s.db.Exec("UPDATE mutations SET not_before=? WHERE op='send' AND state='queued' AND attempts=0", now())
	return s.PendingSends()
}

// PendingSends counts messages waiting to be sent.
func (s *Store) PendingSends() int {
	var n int
	_ = s.db.QueryRow("SELECT COUNT(*) FROM mutations WHERE op='send'").Scan(&n)
	return n
}

// ClaimMutation marks a change as being uploaded. It reports false when the
// change was cancelled in the meantime.
func (s *Store) ClaimMutation(id int64) (bool, error) {
	res, err := s.db.Exec("UPDATE mutations SET state='uploading' WHERE id=? AND state='queued'", id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// ReleaseMutation puts a claimed change back without counting an attempt.
func (s *Store) ReleaseMutation(id int64) error {
	_, err := s.db.Exec("UPDATE mutations SET state='queued' WHERE id=?", id)
	return err
}

// ReleaseMutations puts back changes whose upload a crash or quit interrupted.
func (s *Store) ReleaseMutations() error {
	_, err := s.db.Exec("UPDATE mutations SET state='queued' WHERE state='uploading'")
	return err
}

// SetMutationPayload records how far an upload got.
func (s *Store) SetMutationPayload(id int64, payload model.JSON) error {
	_, err := s.db.Exec("UPDATE mutations SET payload=? WHERE id=?", mustJSON(payload), id)
	return err
}

func (s *Store) MutationDone(id int64) error {
	_, err := s.db.Exec("DELETE FROM mutations WHERE id=?", id)
	return err
}

func (s *Store) MutationRetry(id int64, message string, at time.Time) error {
	_, err := s.db.Exec("UPDATE mutations SET state='queued', attempts=attempts+1, last_error=?, not_before=? WHERE id=?", message, stamp(at), id)
	return err
}

// CancelMutation removes a change that has not been uploaded yet. It reports
// false once an upload has started, also after a failed try: Google may have
// done it even though no answer arrived.
func (s *Store) CancelMutation(id int64) (Mutation, bool, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return Mutation{}, false, err
	}
	defer tx.Rollback()
	var m Mutation
	var payload string
	err = tx.QueryRow("SELECT id,account_id,op,payload FROM mutations WHERE id=? AND state='queued' AND attempts=0", id).Scan(&m.ID, &m.AccountID, &m.Op, &payload)
	if errors.Is(err, sql.ErrNoRows) {
		return m, false, nil
	}
	if err != nil {
		return m, false, err
	}
	_ = json.Unmarshal([]byte(payload), &m.Payload)
	if _, err := tx.Exec("DELETE FROM mutations WHERE id=?", id); err != nil {
		return m, false, err
	}
	return m, true, tx.Commit()
}

func (s *Store) PendingMutations() int {
	var n int
	_ = s.db.QueryRow("SELECT COUNT(*) FROM mutations").Scan(&n)
	return n
}
