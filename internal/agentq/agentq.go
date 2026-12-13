// Package agentq is the approval queue for mail written by agents. Agents add
// to it with the claymail CLI; only the app can send what is in it, and only
// after the user approves.
package agentq

import (
	"fmt"
	"io"
	"mime"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/Jishnu-Prasad888/clay-mail/internal/gmail"
	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
	"github.com/Jishnu-Prasad888/clay-mail/internal/paths"
	"github.com/Jishnu-Prasad888/clay-mail/internal/store"
)

// Request is what an agent submits.
type Request struct {
	From    string // account address; empty uses the default account
	To      []string
	Cc      []string
	Bcc     []string
	Subject string
	Text    string
	HTML    string
	Attach  []string // file paths
	// ReplyTo is the Gmail id of a cached message this answers. It fills in
	// the thread, the reply headers and, when empty, To and Subject.
	ReplyTo  string
	ReplyAll bool
	Agent    string
	Note     string
	// Only for Revise: what to empty or take out before adding the above.
	ClearCc, ClearBcc, ClearAttach bool
	RemoveAttach                   []string // file names
}

// ResolveAccount picks the sending account.
func ResolveAccount(st *store.Store, from string) (model.Account, error) {
	if strings.TrimSpace(from) != "" {
		return st.AccountByEmail(from)
	}
	accounts, err := st.Accounts()
	if err != nil {
		return model.Account{}, err
	}
	if len(accounts) == 0 {
		return model.Account{}, model.Invalid("No Google account is signed in to Clay Mail yet. Open the app and add one first.")
	}
	if prefs, err := st.Preferences(); err == nil && prefs.DefaultAccountID != "" {
		for _, a := range accounts {
			if a.ID == prefs.DefaultAccountID {
				return a, nil
			}
		}
	}
	return accounts[0], nil
}

func (r *Request) toInput(st *store.Store) (model.QueueInput, model.Account, error) {
	acc, err := ResolveAccount(st, r.From)
	if err != nil {
		return model.QueueInput{}, acc, err
	}
	in := model.QueueInput{
		AccountID: acc.ID,
		Subject:   r.Subject,
		BodyText:  r.Text,
		BodyHTML:  r.HTML,
		Agent:     r.Agent,
		Note:      r.Note,
	}
	if r.ReplyTo != "" {
		orig, err := st.Message(acc.ID, r.ReplyTo)
		if err != nil {
			if orig, err = st.FindMessage(r.ReplyTo); err != nil {
				return in, acc, model.Invalid("Message %s isn't in Clay Mail's cache. Use `claymail list` to find message ids.", r.ReplyTo)
			}
			if r.From == "" {
				// Answer from the account that received it.
				if acc, err = st.Account(orig.AccountID); err != nil {
					return in, acc, err
				}
				in.AccountID = acc.ID
			}
		}
		in.ReplyToID = orig.ID
		in.ThreadID = orig.ThreadID
		in.InReplyTo = orig.MessageID
		in.References = gmail.ReplyReferences(orig.References, orig.MessageID)
		if in.Subject == "" {
			in.Subject = gmail.ReplySubject(orig.Subject)
		}
		if len(r.To) == 0 {
			target := orig.ReplyTo
			if len(target) == 0 {
				target = []model.Address{orig.From}
			}
			if strings.EqualFold(orig.From.Email, acc.Email) {
				target = orig.To // replying to my own message continues to its recipients
			}
			for _, a := range target {
				r.To = append(r.To, a.String())
			}
			if r.ReplyAll {
				for _, list := range [][]model.Address{orig.To, orig.Cc} {
					for _, a := range list {
						if !strings.EqualFold(a.Email, acc.Email) && !containsEmail(r.To, a.Email) {
							r.Cc = append(r.Cc, a.String())
						}
					}
				}
			}
		}
	}
	if in.To, err = model.NormalizeRecipients(r.To); err != nil {
		return in, acc, err
	}
	if in.Cc, err = model.NormalizeRecipients(r.Cc); err != nil {
		return in, acc, err
	}
	if in.Bcc, err = model.NormalizeRecipients(r.Bcc); err != nil {
		return in, acc, err
	}
	return in, acc, nil
}

func containsEmail(list []string, email string) bool {
	for _, v := range list {
		if a, err := model.ParseAddress(v); err == nil && strings.EqualFold(a.Email, email) {
			return true
		}
	}
	return false
}

// Submit adds an agent's message to the queue as pending.
func Submit(st *store.Store, dataDir string, r Request) (model.QueueItem, error) {
	in, acc, err := r.toInput(st)
	if err != nil {
		return model.QueueItem{}, err
	}
	if err := in.Validate(); err != nil {
		return model.QueueItem{}, err
	}
	id := store.NewQueueID()
	atts, err := CopyAttachments(dataDir, id, r.Attach)
	if err != nil {
		_ = os.RemoveAll(paths.QueueAttachments(dataDir, id))
		return model.QueueItem{}, err
	}
	in.Attachments = atts
	item, err := st.CreateQueueItem(id, in, acc.Email)
	if err != nil {
		_ = os.RemoveAll(paths.QueueAttachments(dataDir, id))
	}
	return item, err
}

// Revise replaces a pending or rejected item's content and puts it back in
// the queue for approval. Fields left empty in r keep their current value.
func Revise(st *store.Store, dataDir, id string, r Request, note string) (model.QueueItem, error) {
	cur, err := st.QueueItem(id)
	if err != nil {
		return cur, err
	}
	if cur.Status != model.QueuePending && cur.Status != model.QueueRejected {
		return cur, model.Invalid("Message %s is %s and can no longer be revised", id, cur.Status)
	}
	in := model.QueueInput{
		AccountID: cur.AccountID, To: cur.To, Cc: cur.Cc, Bcc: cur.Bcc, Subject: cur.Subject,
		BodyText: cur.BodyText, BodyHTML: cur.BodyHTML, Attachments: cur.Attachments,
	}
	from := cur.FromEmail
	if r.From != "" {
		acc, err := st.AccountByEmail(r.From)
		if err != nil {
			return cur, err
		}
		in.AccountID, from = acc.ID, acc.Email
	}
	if len(r.To) > 0 {
		if in.To, err = model.NormalizeRecipients(r.To); err != nil {
			return cur, err
		}
	}
	if r.ClearCc {
		in.Cc = nil
	}
	if len(r.Cc) > 0 {
		if in.Cc, err = model.NormalizeRecipients(r.Cc); err != nil {
			return cur, err
		}
	}
	if r.ClearBcc {
		in.Bcc = nil
	}
	if len(r.Bcc) > 0 {
		if in.Bcc, err = model.NormalizeRecipients(r.Bcc); err != nil {
			return cur, err
		}
	}
	if r.Subject != "" {
		in.Subject = r.Subject
	}
	if r.Text != "" || r.HTML != "" {
		in.BodyText, in.BodyHTML = r.Text, r.HTML
	}
	if r.ClearAttach {
		in.Attachments = nil
	}
	for _, name := range r.RemoveAttach {
		i := slices.IndexFunc(in.Attachments, func(a model.AttachmentInput) bool { return a.Name == name })
		if i < 0 {
			return cur, model.Invalid("Message %s has no attachment named %s", id, name)
		}
		in.Attachments = slices.Delete(slices.Clone(in.Attachments), i, i+1)
	}
	added, err := CopyAttachments(dataDir, id, r.Attach)
	if err != nil {
		return cur, err
	}
	in.Attachments = append(slices.Clone(in.Attachments), added...)
	in.Agent, in.Note = cur.Agent, cur.Note
	edit := store.QueueEdit{Revision: cur.Revision, Resubmit: true}
	if note != "" {
		in.Note, edit.Note = note, &note
	}
	err = in.Validate()
	if err == nil {
		var item model.QueueItem
		if item, err = st.UpdateQueueContent(id, in, from, edit); err == nil {
			RemoveUnused(cur.Attachments, item.Attachments)
			return item, nil
		}
	}
	RemoveUnused(added, cur.Attachments)
	return cur, err
}

// RemoveUnused deletes the stored copies in old that aren't in keep.
func RemoveUnused(old, keep []model.AttachmentInput) {
	for _, a := range old {
		if a.Path != "" && !slices.ContainsFunc(keep, func(k model.AttachmentInput) bool { return k.Path == a.Path }) {
			_ = os.Remove(a.Path)
		}
	}
}

// Withdraw discards an item that hasn't been sent.
func Withdraw(st *store.Store, id string) (model.QueueItem, error) {
	return st.TransitionQueue(id, store.QueueTransition{To: model.QueueDiscarded, From: []string{model.QueuePending, model.QueueRejected}, Decided: true})
}

// CopyAttachments copies files into the queue's own folder.
func CopyAttachments(dataDir, queueID string, files []string) (out []model.AttachmentInput, err error) {
	out = []model.AttachmentInput{}
	defer func() {
		if err != nil {
			RemoveUnused(out, nil)
			out = nil
		}
	}()
	if len(files) == 0 {
		return out, nil
	}
	dir := paths.QueueAttachments(dataDir, queueID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return out, err
	}
	total := 0
	for _, f := range files {
		info, err := os.Stat(f)
		if err != nil {
			return out, model.Invalid("Can't read attachment %s: %v", f, err)
		}
		if info.IsDir() {
			return out, model.Invalid("%s is a folder; attach files", f)
		}
		total += int(info.Size())
		if total > model.MaxAttachments {
			return out, model.Invalid("Attachments must add up to 25 MB or less")
		}
		name := filepath.Base(f)
		dst := uniquePath(dir, name)
		if err := copyFile(f, dst); err != nil {
			return out, err
		}
		out = append(out, model.AttachmentInput{Name: name, MimeType: mimeOf(name), Path: dst, Size: int(info.Size())})
	}
	return out, nil
}

// WriteAttachment stores an attachment added in the app's editor.
func WriteAttachment(dataDir, queueID, name string, data []byte) (model.AttachmentInput, error) {
	dir := paths.QueueAttachments(dataDir, queueID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return model.AttachmentInput{}, err
	}
	name = filepath.Base(name)
	dst := uniquePath(dir, name)
	if err := os.WriteFile(dst, data, 0o600); err != nil {
		return model.AttachmentInput{}, err
	}
	return model.AttachmentInput{Name: name, MimeType: mimeOf(name), Path: dst, Size: len(data)}, nil
}

func mimeOf(name string) string {
	if t := mime.TypeByExtension(filepath.Ext(name)); t != "" {
		return t
	}
	return "application/octet-stream"
}

func uniquePath(dir, name string) string {
	p := filepath.Join(dir, name)
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for i := 2; ; i++ {
		if _, err := os.Stat(p); os.IsNotExist(err) {
			return p
		}
		p = filepath.Join(dir, fmt.Sprintf("%s (%d)%s", stem, i, ext))
	}
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// Outgoing builds the message for an approved item.
func Outgoing(item model.QueueItem, from model.Account) (gmail.Outgoing, error) {
	out := gmail.Outgoing{
		From:       model.Address{Name: from.DisplayName, Email: from.Email},
		To:         item.To,
		Cc:         item.Cc,
		Bcc:        item.Bcc,
		Subject:    item.Subject,
		HTML:       item.BodyHTML,
		Text:       item.BodyText,
		InReplyTo:  item.InReplyTo,
		References: item.References,
	}
	for _, a := range item.Attachments {
		data, err := os.ReadFile(a.Path)
		if err != nil {
			return out, model.Invalid("The attachment %s is missing: %v", a.Name, err)
		}
		out.Attachments = append(out.Attachments, gmail.File{Name: a.Name, MimeType: a.MimeType, Data: data})
	}
	return out, nil
}
