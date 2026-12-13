package gmail

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"html"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net/mail"
	"net/textproto"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
)

// Outgoing is everything needed to build a message.
type Outgoing struct {
	From        model.Address
	To, Cc, Bcc []string
	Subject     string
	HTML, Text  string
	InReplyTo   string
	References  string
	Attachments []File
}

type File struct {
	Name     string
	MimeType string
	Data     []byte
}

// Build renders the message as RFC 5322 bytes.
func Build(out Outgoing) ([]byte, error) {
	if out.Text == "" && out.HTML != "" {
		out.Text = HTMLToText(out.HTML)
	}
	if out.HTML == "" && out.Text != "" {
		out.HTML = TextToHTML(out.Text)
	}
	var buf bytes.Buffer
	// Each entry of vs goes on its own line of the header. No value can hold
	// a line break of its own, which would let it add headers.
	h := func(k string, vs ...string) {
		for i, v := range vs {
			vs[i] = strings.Join(strings.FieldsFunc(v, unicode.IsControl), " ")
		}
		if v := strings.Join(vs, "\r\n "); v != "" {
			fmt.Fprintf(&buf, "%s: %s\r\n", k, v)
		}
	}
	h("From", headerAddress(out.From))
	for _, f := range []struct {
		name string
		list []string
	}{{"To", out.To}, {"Cc", out.Cc}, {"Bcc", out.Bcc}} {
		list, err := headerAddresses(f.list)
		if err != nil {
			return nil, err
		}
		h(f.name, list...)
	}
	h("Subject", encodeHeader(out.Subject))
	h("Date", time.Now().Format(time.RFC1123Z))
	h("Message-ID", messageID(out.From.Email))
	h("In-Reply-To", out.InReplyTo)
	h("References", strings.Fields(out.References)...)
	h("MIME-Version", "1.0")

	alt := func(w *multipart.Writer) error {
		if err := textPart(w, "text/plain", out.Text); err != nil {
			return err
		}
		return textPart(w, "text/html", out.HTML)
	}

	if len(out.Attachments) == 0 {
		w := multipart.NewWriter(&buf)
		h("Content-Type", `multipart/alternative; boundary="`+w.Boundary()+`"`)
		buf.WriteString("\r\n")
		if err := alt(w); err != nil {
			return nil, err
		}
		if err := w.Close(); err != nil {
			return nil, err
		}
		return buf.Bytes(), nil
	}

	mixed := multipart.NewWriter(&buf)
	h("Content-Type", `multipart/mixed; boundary="`+mixed.Boundary()+`"`)
	buf.WriteString("\r\n")
	var inner bytes.Buffer
	altW := multipart.NewWriter(&inner)
	if err := alt(altW); err != nil {
		return nil, err
	}
	if err := altW.Close(); err != nil {
		return nil, err
	}
	part, err := mixed.CreatePart(textproto.MIMEHeader{"Content-Type": {`multipart/alternative; boundary="` + altW.Boundary() + `"`}})
	if err != nil {
		return nil, err
	}
	if _, err := part.Write(inner.Bytes()); err != nil {
		return nil, err
	}
	for _, f := range out.Attachments {
		ct := f.MimeType
		if ct == "" {
			ct = mime.TypeByExtension(filepath.Ext(f.Name))
		}
		if ct == "" {
			ct = "application/octet-stream"
		}
		name := mime.QEncoding.Encode("utf-8", f.Name)
		p, err := mixed.CreatePart(textproto.MIMEHeader{
			"Content-Type":              {contentType(ct, name)},
			"Content-Disposition":       {mime.FormatMediaType("attachment", map[string]string{"filename": f.Name})},
			"Content-Transfer-Encoding": {"base64"},
		})
		if err != nil {
			return nil, err
		}
		enc := base64.StdEncoding.EncodeToString(f.Data)
		for len(enc) > 76 {
			p.Write([]byte(enc[:76] + "\r\n"))
			enc = enc[76:]
		}
		p.Write([]byte(enc + "\r\n"))
	}
	if err := mixed.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func textPart(w *multipart.Writer, ct, body string) error {
	p, err := w.CreatePart(textproto.MIMEHeader{
		"Content-Type":              {ct + `; charset="UTF-8"`},
		"Content-Transfer-Encoding": {"quoted-printable"},
	})
	if err != nil {
		return err
	}
	qp := quotedprintable.NewWriter(p)
	if _, err := qp.Write([]byte(body)); err != nil {
		return err
	}
	return qp.Close()
}

// contentType adds the file name to a type, whatever form the type came in.
func contentType(ct, name string) string {
	base, _, err := mime.ParseMediaType(ct)
	if err == nil {
		if v := mime.FormatMediaType(base, map[string]string{"name": name}); v != "" {
			return v
		}
	}
	return mime.FormatMediaType("application/octet-stream", map[string]string{"name": name})
}

// headerAddress writes an address for a header, encoding names that aren't
// plain ASCII.
func headerAddress(a model.Address) string {
	if a.Name == "" {
		return a.Email
	}
	return (&mail.Address{Name: a.Name, Address: a.Email}).String()
}

func headerAddresses(list []string) ([]string, error) {
	out := make([]string, len(list))
	for i, v := range list {
		a, err := model.ParseAddress(v)
		if err != nil {
			return nil, model.Invalid("%q isn't a valid email address", v)
		}
		out[i] = headerAddress(a)
		if i < len(list)-1 {
			out[i] += ","
		}
	}
	return out, nil
}

func encodeHeader(v string) string {
	for _, r := range v {
		if r > 127 {
			return mime.QEncoding.Encode("utf-8", v)
		}
	}
	return v
}

func messageID(from string) string {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	domain := "claymail.local"
	if at := strings.LastIndexByte(from, '@'); at >= 0 {
		domain = from[at+1:]
	}
	return "<" + hex.EncodeToString(b) + "." + fmt.Sprint(time.Now().UnixNano()) + "@" + domain + ">"
}

var (
	reBreak   = regexp.MustCompile(`(?i)<\s*(br|/tr)\s*/?>`)
	reBlock   = regexp.MustCompile(`(?i)<\s*(/p|/div|/ul|/ol|/table|/h[1-6]|/blockquote)\s*>`)
	reLi      = regexp.MustCompile(`(?i)<\s*li[^>]*>`)
	reDrop    = regexp.MustCompile(`(?is)<(style|script|head)[^>]*>.*?</(style|script|head)>`)
	reTags    = regexp.MustCompile(`(?s)<[^>]+>`)
	reSpaces  = regexp.MustCompile(`[ \t]+`)
	reNewline = regexp.MustCompile(`\n{3,}`)
	reLink    = regexp.MustCompile(`(?i)<a\s[^>]*href="([^"]+)"[^>]*>(.*?)</a>`)
	reURL     = regexp.MustCompile(`https?://[^\s<>"']+`)
)

// HTMLToText makes a readable plain-text alternative of an HTML body.
func HTMLToText(s string) string {
	s = reDrop.ReplaceAllString(s, "")
	s = reLink.ReplaceAllStringFunc(s, func(m string) string {
		parts := reLink.FindStringSubmatch(m)
		label := reTags.ReplaceAllString(parts[2], "")
		if strings.TrimSpace(label) == parts[1] || parts[1] == "" {
			return label
		}
		return label + " (" + parts[1] + ")"
	})
	s = reLi.ReplaceAllString(s, "\n• ")
	s = reBreak.ReplaceAllString(s, "\n")
	s = reBlock.ReplaceAllString(s, "\n\n")
	s = reTags.ReplaceAllString(s, "")
	s = html.UnescapeString(s)
	s = strings.ReplaceAll(s, " ", " ")
	lines := strings.Split(s, "\n")
	for i, l := range lines {
		lines[i] = strings.TrimSpace(reSpaces.ReplaceAllString(l, " "))
	}
	return strings.TrimSpace(reNewline.ReplaceAllString(strings.Join(lines, "\n"), "\n\n"))
}

// TextToHTML escapes plain text and keeps its line breaks and links.
func TextToHTML(s string) string {
	var b strings.Builder
	at := 0
	for _, m := range reURL.FindAllStringIndex(s, -1) {
		url, rest := trimURL(s[m[0]:m[1]])
		b.WriteString(html.EscapeString(s[at:m[0]]))
		u := html.EscapeString(url)
		b.WriteString(`<a href="` + u + `">` + u + `</a>` + html.EscapeString(rest))
		at = m[1]
	}
	b.WriteString(html.EscapeString(s[at:]))
	out := strings.ReplaceAll(b.String(), "\r\n", "\n")
	return `<div dir="auto">` + strings.ReplaceAll(out, "\n", "<br>") + `</div>`
}

// trimURL splits a trailing sentence mark off a URL, keeping balanced brackets.
func trimURL(u string) (string, string) {
	end := len(u)
	for end > 0 {
		last := u[end-1]
		if strings.IndexByte(".,;:!?'\"", last) >= 0 ||
			(last == ')' && strings.Count(u[:end], "(") < strings.Count(u[:end], ")")) {
			end--
			continue
		}
		break
	}
	return u[:end], u[end:]
}

// EncodeRaw is the form Gmail's send and drafts endpoints take.
func EncodeRaw(msg []byte) string { return base64.URLEncoding.EncodeToString(msg) }

// ReplySubject prefixes Re: unless the subject has it already.
func ReplySubject(subject string) string {
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(subject)), "re:") {
		return subject
	}
	return "Re: " + subject
}

// ReplyReferences extends a References header with the replied message.
func ReplyReferences(references, messageID string) string {
	if messageID == "" {
		return references
	}
	if references == "" {
		return messageID
	}
	if strings.Contains(references, messageID) {
		return references
	}
	return references + " " + messageID
}
