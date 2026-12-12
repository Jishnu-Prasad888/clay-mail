// Package model holds the types exchanged with the frontend and the CLI.
package model

import (
	"errors"
	"fmt"
	"strings"
)

// JSON is a decoded Google API object.
type JSON = map[string]any

type Account struct {
	ID          string `json:"id"`
	Email       string `json:"email"`
	DisplayName string `json:"displayName"`
	AvatarURL   string `json:"avatarUrl,omitempty"`
	Connected   bool   `json:"connected"`
	// NeedsReauth is set when Google rejected the stored refresh token. The
	// account stays listed so it can be reconnected without losing its cache.
	NeedsReauth bool `json:"needsReauth"`
}

// Label is a Gmail label, system (INBOX, SENT, …) or user-made.
type Label struct {
	ID        string `json:"id"`
	AccountID string `json:"accountId"`
	Name      string `json:"name"`
	Type      string `json:"type"` // "system" | "user"
	Color     string `json:"color,omitempty"`
	TextColor string `json:"textColor,omitempty"`
	Unread    int    `json:"unread"`
	Total     int    `json:"total"`
	Hidden    bool   `json:"hidden"`
}

type Address struct {
	Name  string `json:"name,omitempty"`
	Email string `json:"email"`
}

// Display is the name shown in lists.
func (a Address) Display() string {
	if a.Name != "" {
		return a.Name
	}
	if at := strings.IndexByte(a.Email, '@'); at > 0 {
		return a.Email[:at]
	}
	return a.Email
}

// ThreadSummary is one row of a mailbox list.
type ThreadSummary struct {
	AccountID      string   `json:"accountId"`
	ThreadID       string   `json:"threadId"`
	LatestID       string   `json:"latestId"`
	Subject        string   `json:"subject"`
	Snippet        string   `json:"snippet"`
	Participants   []string `json:"participants"`
	FromEmail      string   `json:"fromEmail"`
	Count          int      `json:"count"`
	Date           string   `json:"date"`
	Unread         bool     `json:"unread"`
	Starred        bool     `json:"starred"`
	Important      bool     `json:"important"`
	HasAttachments bool     `json:"hasAttachments"`
	LabelIDs       []string `json:"labelIds"`
	DraftID        string   `json:"draftId,omitempty"`
}

type ThreadPage struct {
	Threads []ThreadSummary `json:"threads"`
	Total   int             `json:"total"`
	// MoreRemote is true when Gmail has older mail than the local cache.
	MoreRemote bool `json:"moreRemote"`
}

// SearchPage is the result of a search across accounts.
type SearchPage struct {
	Threads []ThreadSummary `json:"threads"`
	// More: Gmail has more results than were asked for.
	More bool `json:"more"`
	// Local lists accounts searched only in the mail stored here, and why.
	Local []SearchProblem `json:"local"`
}

type SearchProblem struct {
	AccountID string `json:"accountId"`
	Message   string `json:"message"`
}

type ThreadQuery struct {
	AccountID string `json:"accountId"` // "" for every account
	LabelID   string `json:"labelId"`
	Offset    int    `json:"offset"`
	Limit     int    `json:"limit"`
}

type Attachment struct {
	ID        string `json:"id"`
	PartID    string `json:"partId"`
	Filename  string `json:"filename"`
	MimeType  string `json:"mimeType"`
	Size      int    `json:"size"`
	ContentID string `json:"contentId,omitempty"`
	Inline    bool   `json:"inline"`
}

type Message struct {
	ID             string       `json:"id"`
	AccountID      string       `json:"accountId"`
	ThreadID       string       `json:"threadId"`
	From           Address      `json:"from"`
	To             []Address    `json:"to"`
	Cc             []Address    `json:"cc"`
	Bcc            []Address    `json:"bcc"`
	ReplyTo        []Address    `json:"replyTo"`
	Subject        string       `json:"subject"`
	Snippet        string       `json:"snippet"`
	Date           string       `json:"date"`
	LabelIDs       []string     `json:"labelIds"`
	Unread         bool         `json:"unread"`
	Starred        bool         `json:"starred"`
	HasAttachments bool         `json:"hasAttachments"`
	MessageID      string       `json:"messageIdHeader,omitempty"`
	References     string       `json:"references,omitempty"`
	BodyHTML       string       `json:"bodyHtml,omitempty"`
	BodyText       string       `json:"bodyText,omitempty"`
	BodyLoaded     bool         `json:"bodyLoaded"`
	Attachments    []Attachment `json:"attachments"`
	DraftID        string       `json:"draftId,omitempty"`
	ListUnsub      string       `json:"listUnsubscribe,omitempty"`
	// SenderCheck is "pass" when Gmail confirmed the From address, "none" when
	// it didn't, and empty for mail stored before this was recorded.
	SenderCheck string `json:"senderCheck,omitempty"`
}

type Thread struct {
	AccountID string    `json:"accountId"`
	ThreadID  string    `json:"threadId"`
	Subject   string    `json:"subject"`
	Messages  []Message `json:"messages"`
	LabelIDs  []string  `json:"labelIds"`
	// Error says why content that is missing couldn't be downloaded.
	Error string `json:"error,omitempty"`
}

// ThreadRef names a conversation.
type ThreadRef struct {
	AccountID string `json:"accountId"`
	ThreadID  string `json:"threadId"`
}

// MessageRef names one message.
type MessageRef struct {
	AccountID string `json:"accountId"`
	MessageID string `json:"messageId"`
}

type AttachmentInput struct {
	Name     string `json:"name"`
	MimeType string `json:"mimeType"`
	// Data is base64 (standard). Path is used instead by the CLI queue.
	Data string `json:"data,omitempty"`
	Path string `json:"path,omitempty"`
	Size int    `json:"size,omitempty"`
	// These name an attachment of a received message or draft instead, when
	// forwarding or reopening a draft.
	AccountID    string `json:"accountId,omitempty"`
	MessageID    string `json:"messageId,omitempty"`
	AttachmentID string `json:"attachmentId,omitempty"`
}

// MaxAttachments is how much a message can carry. Encoded for mail, this
// stays under the 35 MB Gmail accepts.
const MaxAttachments = 25 << 20

// CheckAttachments refuses attachments that are too large together.
func CheckAttachments(list []AttachmentInput) error {
	total := 0
	for _, a := range list {
		if a.Data != "" {
			total += len(a.Data) / 4 * 3
		} else {
			total += a.Size
		}
	}
	// Base64 padding can add two bytes a file.
	if total > MaxAttachments+2*len(list) {
		return Invalid("Attachments must add up to 25 MB or less")
	}
	return nil
}

// ComposeInput is a message being written in the app.
type ComposeInput struct {
	AccountID   string            `json:"accountId"`
	To          []string          `json:"to"`
	Cc          []string          `json:"cc"`
	Bcc         []string          `json:"bcc"`
	Subject     string            `json:"subject"`
	HTML        string            `json:"html"`
	Text        string            `json:"text"`
	Attachments []AttachmentInput `json:"attachments"`
	ThreadID    string            `json:"threadId,omitempty"`
	InReplyTo   string            `json:"inReplyTo,omitempty"`
	References  string            `json:"references,omitempty"`
	DraftID     string            `json:"draftId,omitempty"`
}

func (in *ComposeInput) Validate() error {
	if strings.TrimSpace(in.AccountID) == "" {
		return Invalid("Choose the account to send from")
	}
	if len(in.To)+len(in.Cc)+len(in.Bcc) == 0 {
		return Invalid("Add at least one recipient")
	}
	for _, list := range [][]string{in.To, in.Cc, in.Bcc} {
		for _, a := range list {
			if _, err := ParseAddress(a); err != nil {
				return Invalid("%q isn't a valid email address", a)
			}
		}
	}
	if len(in.Subject) > 2000 {
		return Invalid("The subject is too long")
	}
	if hasControl(in.Subject) {
		return Invalid("The subject can't contain line breaks or control characters")
	}
	return CheckAttachments(in.Attachments)
}

// ---- Agent queue ------------------------------------------------------------

// Queue statuses. pending → (approve) sending → sent; pending → rejected →
// (edit) → pending | sending | discarded.
const (
	QueuePending   = "pending"
	QueueRejected  = "rejected"
	QueueSending   = "sending"
	QueueSent      = "sent"
	QueueDiscarded = "discarded"
)

type QueueItem struct {
	ID          string            `json:"id"`
	Status      string            `json:"status"`
	AccountID   string            `json:"accountId"`
	FromEmail   string            `json:"fromEmail"`
	To          []string          `json:"to"`
	Cc          []string          `json:"cc"`
	Bcc         []string          `json:"bcc"`
	Subject     string            `json:"subject"`
	BodyText    string            `json:"bodyText"`
	BodyHTML    string            `json:"bodyHtml"`
	Attachments []AttachmentInput `json:"attachments"`
	ThreadID    string            `json:"threadId,omitempty"`
	InReplyTo   string            `json:"inReplyTo,omitempty"`
	References  string            `json:"references,omitempty"`
	ReplyToID   string            `json:"replyToMessageId,omitempty"`
	Agent       string            `json:"agent"`
	Note        string            `json:"note"`
	Feedback    string            `json:"feedback"`
	Error       string            `json:"error,omitempty"`
	SentID      string            `json:"sentMessageId,omitempty"`
	Revision    int               `json:"revision"`
	CreatedAt   string            `json:"createdAt"`
	UpdatedAt   string            `json:"updatedAt"`
	DecidedAt   string            `json:"decidedAt,omitempty"`
}

// QueueInput is a draft written by an agent, or an edit of one.
type QueueInput struct {
	AccountID   string            `json:"accountId"`
	To          []string          `json:"to"`
	Cc          []string          `json:"cc"`
	Bcc         []string          `json:"bcc"`
	Subject     string            `json:"subject"`
	BodyText    string            `json:"bodyText"`
	BodyHTML    string            `json:"bodyHtml"`
	Attachments []AttachmentInput `json:"attachments"`
	ThreadID    string            `json:"threadId,omitempty"`
	InReplyTo   string            `json:"inReplyTo,omitempty"`
	References  string            `json:"references,omitempty"`
	ReplyToID   string            `json:"replyToMessageId,omitempty"`
	Agent       string            `json:"agent"`
	Note        string            `json:"note"`
}

func (in *QueueInput) Validate() error {
	c := ComposeInput{AccountID: in.AccountID, To: in.To, Cc: in.Cc, Bcc: in.Bcc, Subject: in.Subject, Attachments: in.Attachments}
	if err := c.Validate(); err != nil {
		return err
	}
	if strings.TrimSpace(in.BodyText) == "" && strings.TrimSpace(in.BodyHTML) == "" {
		return Invalid("The message body is empty")
	}
	if len(in.BodyText)+len(in.BodyHTML) > 2<<20 {
		return Invalid("The message body is too long")
	}
	if hasControl(in.Agent) {
		return Invalid("The agent name can't contain line breaks or control characters")
	}
	if len(in.Agent) > 100 || len(in.Note) > 4000 {
		return Invalid("The agent name or note is too long")
	}
	return nil
}

type QueueCounts struct {
	Pending  int `json:"pending"`
	Rejected int `json:"rejected"`
}

// ---- App state --------------------------------------------------------------

type OAuthConfiguration struct {
	ClientID               string `json:"clientId"`
	ClientSecretConfigured bool   `json:"clientSecretConfigured"`
}

type SyncState struct {
	Status       string `json:"status"` // idle | syncing | offline | error
	LastSyncedAt string `json:"lastSyncedAt,omitempty"`
	Message      string `json:"message,omitempty"`
}

type AppSnapshot struct {
	Accounts           []Account          `json:"accounts"`
	Labels             []Label            `json:"labels"`
	Preferences        Preferences        `json:"preferences"`
	OAuthConfiguration OAuthConfiguration `json:"oauthConfiguration"`
	SyncState          SyncState          `json:"syncState"`
	Queue              QueueCounts        `json:"queue"`
	// AllowedSenders may load images and run scripts in their mail.
	AllowedSenders []string `json:"allowedSenders"`
}

type AuthProgress struct {
	Stage   string `json:"stage"` // browser | exchanging | profile | syncing | done | error | cancelled
	URL     string `json:"url,omitempty"`
	Email   string `json:"email,omitempty"`
	Message string `json:"message,omitempty"`
}

type CLIInfo struct {
	Path        string `json:"path"`
	Found       bool   `json:"found"`
	InstallPath string `json:"installPath"`
	Installed   bool   `json:"installed"`
	OnPath      bool   `json:"onPath"`
	// Broken: the link in InstallPath points to a file that is gone.
	Broken bool `json:"broken"`
	// Blocked: InstallPath holds a file Clay Mail didn't put there.
	Blocked  bool   `json:"blocked"`
	Database string `json:"database"`
}

// ---- Errors -----------------------------------------------------------------

// ValidationError is a user-facing input problem.
type ValidationError struct{ Message string }

func (e *ValidationError) Error() string { return e.Message }

func Invalid(format string, args ...any) error {
	return &ValidationError{Message: fmt.Sprintf(format, args...)}
}

var ErrNotFound = errors.New("not found")

func NotFound(what string) error { return fmt.Errorf("%s: %w", what, ErrNotFound) }

// ---- JSON helpers -----------------------------------------------------------

func Str(m JSON, key string) string {
	if v, ok := m[key].(string); ok {
		return v
	}
	return ""
}

func Num(m JSON, key string) int {
	switch v := m[key].(type) {
	case float64:
		return int(v)
	case int:
		return v
	}
	return 0
}

func Obj(m JSON, key string) JSON {
	if v, ok := m[key].(map[string]any); ok {
		return v
	}
	return nil
}

func Arr(m JSON, key string) []any {
	if v, ok := m[key].([]any); ok {
		return v
	}
	return nil
}

func Strs(m JSON, key string) []string {
	var out []string
	for _, v := range Arr(m, key) {
		if s, ok := v.(string); ok {
			out = append(out, s)
		}
	}
	return out
}
