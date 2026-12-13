// Package gmail translates Gmail API resources to the app's types and builds
// outgoing RFC 5322 messages.
package gmail

import (
	"encoding/base64"
	"html"
	"mime"
	"net/mail"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
)

// MetadataHeaders are the headers fetched for list rows.
var MetadataHeaders = []string{"From", "To", "Cc", "Bcc", "Reply-To", "Subject", "Date", "Message-ID", "References", "In-Reply-To", "List-Unsubscribe", "Authentication-Results"}

// Header returns the first header named name (case-insensitive).
func Header(payload model.JSON, name string) string {
	for _, h := range model.Arr(payload, "headers") {
		if m, ok := h.(map[string]any); ok && strings.EqualFold(model.Str(m, "name"), name) {
			return model.Str(m, "value")
		}
	}
	return ""
}

// InternalDate is Gmail's receive time in Unix milliseconds.
func InternalDate(raw model.JSON) int64 {
	v, _ := strconv.ParseInt(model.Str(raw, "internalDate"), 10, 64)
	return v
}

// Summary converts a Gmail message (metadata or full format).
func Summary(accountID string, raw model.JSON) model.Message {
	payload := model.Obj(raw, "payload")
	labels := model.Strs(raw, "labelIds")
	if labels == nil {
		labels = []string{}
	}
	ms := InternalDate(raw)
	date := time.UnixMilli(ms).UTC().Format(time.RFC3339)
	if ms == 0 {
		if t, err := mail.ParseDate(Header(payload, "Date")); err == nil {
			date = t.UTC().Format(time.RFC3339)
		}
	}
	from := model.ParseAddressList(Header(payload, "From"))
	m := model.Message{
		ID:             model.Str(raw, "id"),
		AccountID:      accountID,
		ThreadID:       model.Str(raw, "threadId"),
		To:             model.ParseAddressList(Header(payload, "To")),
		Cc:             model.ParseAddressList(Header(payload, "Cc")),
		Bcc:            model.ParseAddressList(Header(payload, "Bcc")),
		ReplyTo:        model.ParseAddressList(Header(payload, "Reply-To")),
		Subject:        model.DecodeHeader(Header(payload, "Subject")),
		Snippet:        model.CleanSnippet(html.UnescapeString(model.Str(raw, "snippet"))),
		Date:           date,
		LabelIDs:       labels,
		Unread:         slices.Contains(labels, "UNREAD"),
		Starred:        slices.Contains(labels, "STARRED"),
		MessageID:      Header(payload, "Message-ID"),
		References:     strings.TrimSpace(Header(payload, "References")),
		ListUnsub:      Header(payload, "List-Unsubscribe"),
		HasAttachments: model.Str(payload, "mimeType") == "multipart/mixed",
		Attachments:    []model.Attachment{},
	}
	if len(from) > 0 {
		m.From = from[0]
	}
	m.SenderCheck = checkSender(payload, labels, from)
	return m
}

// Body holds what a full-format message contains.
type Body struct {
	HTML        string
	Text        string
	Attachments []model.Attachment
	// Images are pictures meant to show within the HTML. Whether it really
	// shows them is for the caller to find out.
	Images []model.Attachment
	// InlineData holds the bytes of small inline parts Gmail sent in-line.
	InlineData map[string][]byte
}

// ParseBody walks a full-format payload.
func ParseBody(raw model.JSON) Body {
	b := Body{Attachments: []model.Attachment{}, InlineData: map[string][]byte{}}
	walk(model.Obj(raw, "payload"), &b, false)
	return b
}

func walk(part model.JSON, b *Body, inAlternative bool) {
	if part == nil {
		return
	}
	mimeType := strings.ToLower(model.Str(part, "mimeType"))
	filename := model.Str(part, "filename")
	body := model.Obj(part, "body")
	children := model.Arr(part, "parts")
	if len(children) > 0 {
		for _, c := range children {
			if m, ok := c.(map[string]any); ok {
				walk(m, b, inAlternative || mimeType == "multipart/alternative")
			}
		}
		return
	}
	disposition := strings.ToLower(Header(part, "Content-Disposition"))
	contentID := strings.Trim(Header(part, "Content-ID"), "<> ")
	isAttachment := filename != "" || strings.HasPrefix(disposition, "attachment")
	if !isAttachment && (mimeType == "text/plain" || mimeType == "text/html") {
		text := model.ToUTF8(decode(model.Str(body, "data")), charsetOf(Header(part, "Content-Type")))
		if mimeType == "text/html" {
			b.HTML += text
		} else if b.Text == "" || !inAlternative {
			if b.Text != "" {
				b.Text += "\n\n"
			}
			b.Text += text
		}
		return
	}
	att := model.Attachment{
		ID:        model.Str(body, "attachmentId"),
		PartID:    model.Str(part, "partId"),
		Filename:  filename,
		MimeType:  mimeType,
		Size:      model.Num(body, "size"),
		ContentID: contentID,
		Inline:    contentID != "" && strings.HasPrefix(mimeType, "image/") && !strings.HasPrefix(disposition, "attachment"),
	}
	if att.Filename == "" {
		att.Filename = "attachment"
		if exts, _ := mime.ExtensionsByType(mimeType); len(exts) > 0 {
			att.Filename += exts[0]
		}
	}
	if att.ID == "" && model.Str(body, "data") != "" {
		// Small parts come inline; give them a stable id.
		att.ID = "part:" + att.PartID
		if contentID != "" {
			b.InlineData[contentID] = decode(model.Str(body, "data"))
		}
	}
	if contentID != "" && strings.HasPrefix(mimeType, "image/") {
		b.Images = append(b.Images, att)
	}
	if !att.Inline {
		b.Attachments = append(b.Attachments, att)
	}
}

// reCID finds references to embedded images; the id ends at a quote, bracket
// or space.
var reCID = regexp.MustCompile(`(?i)\bcid:([^"'\s<>()]+)`)

func cidKey(ref string) string {
	ref = html.UnescapeString(ref)
	if v, err := url.PathUnescape(ref); err == nil {
		ref = v
	}
	return strings.ToLower(strings.Trim(ref, "<>"))
}

// ReplaceCIDs swaps cid: references for what uri returns for their image. It
// keeps references uri returns "" for, and lists the image ids it replaced.
func ReplaceCIDs(body string, images []model.Attachment, uri func(model.Attachment) string) (string, map[string]bool) {
	uris := map[string]string{}
	used := map[string]bool{}
	body = reCID.ReplaceAllStringFunc(body, func(m string) string {
		key := cidKey(m[len("cid:"):])
		v, seen := uris[key]
		if !seen {
			for _, a := range images {
				if strings.ToLower(a.ContentID) == key {
					if v = uri(a); v != "" {
						used[a.ContentID] = true
						break
					}
				}
			}
			uris[key] = v
		}
		if v == "" {
			return m
		}
		return v
	})
	return body, used
}

func charsetOf(contentType string) string {
	_, params, err := mime.ParseMediaType(contentType)
	if err != nil {
		return ""
	}
	return params["charset"]
}

// decode reads Gmail's base64url data, padded or not.
func decode(data string) []byte {
	if data == "" {
		return nil
	}
	data = strings.TrimRight(data, "=")
	out, err := base64.RawURLEncoding.DecodeString(data)
	if err != nil {
		out, _ = base64.RawStdEncoding.DecodeString(data)
	}
	return out
}

// Decode is decode for other packages (attachment downloads).
func Decode(data string) []byte { return decode(data) }
