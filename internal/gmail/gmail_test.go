package gmail

import (
	"bytes"
	"encoding/base64"
	"io"
	"mime"
	"mime/multipart"
	"net/mail"
	"strings"
	"testing"

	"github.com/Jishnu-Prasad888/my-mail/internal/model"
)

func b64(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }

func TestParseBody(t *testing.T) {
	raw := model.JSON{
		"id": "m1", "threadId": "t1", "labelIds": []any{"INBOX", "UNREAD"}, "internalDate": "1767268800000",
		"snippet": "Hi &amp; welcome",
		"payload": map[string]any{
			"mimeType": "multipart/mixed",
			"headers": []any{
				map[string]any{"name": "From", "value": "=?UTF-8?Q?Ana_R=C3=BAiz?= <Ana@Example.org>"},
				map[string]any{"name": "To", "value": "me@example.com, \"Bo\" <bo@example.com>"},
				map[string]any{"name": "Subject", "value": "=?UTF-8?B?SGVsbG8g8J+Riw==?="},
			},
			"parts": []any{
				map[string]any{"mimeType": "multipart/alternative", "parts": []any{
					map[string]any{"partId": "0.0", "mimeType": "text/plain", "headers": []any{map[string]any{"name": "Content-Type", "value": "text/plain; charset=utf-8"}}, "body": map[string]any{"data": b64("plain body")}},
					map[string]any{"partId": "0.1", "mimeType": "text/html", "headers": []any{map[string]any{"name": "Content-Type", "value": "text/html; charset=iso-8859-1"}}, "body": map[string]any{"data": b64("<p>caf\xe9</p>")}},
				}},
				map[string]any{"partId": "1", "mimeType": "application/pdf", "filename": "report.pdf", "body": map[string]any{"attachmentId": "att1", "size": float64(1234)}},
			},
		},
	}
	m := Summary("a1", raw)
	if m.From.Name != "Ana Rúiz" || m.From.Email != "ana@example.org" {
		t.Fatalf("from: %+v", m.From)
	}
	if m.Subject != "Hello 👋" || m.Snippet != "Hi & welcome" || !m.Unread || len(m.To) != 2 || !m.HasAttachments {
		t.Fatalf("summary: %+v", m)
	}
	b := ParseBody(raw)
	if b.Text != "plain body" || b.HTML != "<p>café</p>" {
		t.Fatalf("bodies: %q %q", b.Text, b.HTML)
	}
	if len(b.Attachments) != 1 || b.Attachments[0].Filename != "report.pdf" || b.Attachments[0].ID != "att1" {
		t.Fatalf("attachments: %+v", b.Attachments)
	}
}

func TestBuildMessage(t *testing.T) {
	raw, err := Build(Outgoing{
		From:        model.Address{Name: "Mé", Email: "me@example.com"},
		To:          []string{"ana@example.org"},
		Bcc:         []string{"hidden@example.org"},
		Subject:     "Ünïcode subject",
		Text:        "Hello\nhttps://example.org",
		InReplyTo:   "<abc@x>",
		References:  "<abc@x>",
		Attachments: []File{{Name: "notes.txt", Data: []byte("attached text")}},
	})
	if err != nil {
		t.Fatal(err)
	}
	msg, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	dec := new(mime.WordDecoder)
	subject, _ := dec.DecodeHeader(msg.Header.Get("Subject"))
	if subject != "Ünïcode subject" || msg.Header.Get("In-Reply-To") != "<abc@x>" || msg.Header.Get("Bcc") == "" {
		t.Fatalf("headers: %v", msg.Header)
	}
	_, params, _ := mime.ParseMediaType(msg.Header.Get("Content-Type"))
	r := multipart.NewReader(msg.Body, params["boundary"])
	var parts []string
	for {
		p, err := r.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		parts = append(parts, p.Header.Get("Content-Type"))
		if p.FileName() == "notes.txt" {
			encoded, _ := io.ReadAll(p)
			data, _ := base64.StdEncoding.DecodeString(strings.TrimSpace(string(encoded)))
			if string(data) != "attached text" {
				t.Fatalf("attachment content %q", data)
			}
		}
	}
	if len(parts) != 2 || !strings.HasPrefix(parts[0], "multipart/alternative") {
		t.Fatalf("parts: %v", parts)
	}
}

func TestHTMLToText(t *testing.T) {
	got := HTMLToText(`<style>p{}</style><p>Hi&nbsp;there</p><ul><li>one</li><li>two</li></ul><a href="https://x.org">site</a>`)
	want := "Hi there\n\n• one\n• two\n\nsite (https://x.org)"
	if got != want {
		t.Fatalf("got %q want %q", got, want)
	}
	if !strings.Contains(TextToHTML("a <b>\nhttps://x.org"), `<a href="https://x.org">`) {
		t.Fatal("links should be kept")
	}
	if ReplySubject("RE: x") != "RE: x" || ReplySubject("x") != "Re: x" {
		t.Fatal("reply subject")
	}
}

func TestTextToHTMLLinks(t *testing.T) {
	cases := map[string]string{
		"See https://dash.example.dev/atlas.":   `<div dir="auto">See <a href="https://dash.example.dev/atlas">https://dash.example.dev/atlas</a>.</div>`,
		"<https://a.example/?x=1&y=2>":          `<div dir="auto">&lt;<a href="https://a.example/?x=1&amp;y=2">https://a.example/?x=1&amp;y=2</a>&gt;</div>`,
		"(https://en.wikipedia.org/wiki/F_(b))": `<div dir="auto">(<a href="https://en.wikipedia.org/wiki/F_(b)">https://en.wikipedia.org/wiki/F_(b)</a>)</div>`,
	}
	for in, want := range cases {
		if got := TextToHTML(in); got != want {
			t.Errorf("TextToHTML(%q)\n got %s\nwant %s", in, got, want)
		}
	}
}
