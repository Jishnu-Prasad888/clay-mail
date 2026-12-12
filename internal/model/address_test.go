package model

import (
	"slices"
	"strings"
	"testing"
)

func TestNormalizeRecipients(t *testing.T) {
	for in, want := range map[string][]string{
		`"Doe, Jane" <jane@example.com>, bo@example.com`: {`"Doe, Jane" <jane@example.com>`, "bo@example.com"},
		`Doe, Jane <jane@example.com>`:                   {`"Doe, Jane" <jane@example.com>`},
		`Team: Ana <ana@example.com>; B <b@example.com>`: {`"Team: Ana" <ana@example.com>`, "B <b@example.com>"},
		"José <jose@example.com>\nbo@example.com":        {"José <jose@example.com>", "bo@example.com"},
		`"say \"hi\", ok" <x@example.com>`:               {`"say \"hi\", ok" <x@example.com>`},
	} {
		got, err := NormalizeRecipients([]string{in})
		if err != nil || !slices.Equal(got, want) {
			t.Errorf("%s: %q %v, want %q", in, got, err, want)
		}
		// What comes out goes in again unchanged.
		if again, err := NormalizeRecipients(got); err != nil || !slices.Equal(again, got) {
			t.Errorf("again: %q %v", again, err)
		}
	}
	for _, bad := range []string{"nobody", "a@example.com, nobody", "nobody, a@example.com", "x\r\nBcc: e@example.com <a@example.com>"} {
		if got, err := NormalizeRecipients([]string{bad}); err == nil {
			t.Errorf("%q accepted as %q", bad, got)
		}
	}
}

func TestValidateRefusesHiddenHeadersAndLargeFiles(t *testing.T) {
	in := ComposeInput{AccountID: "a", To: []string{"b@example.com"}, Subject: "Hi\r\nBcc: spy@example.com"}
	if in.Validate() == nil {
		t.Fatal("line break in a subject accepted")
	}
	in.Subject = "Hi"
	in.Attachments = []AttachmentInput{{Size: 10}, {Data: strings.Repeat("A", (MaxAttachments/3+10)*4)}}
	if in.Validate() == nil {
		t.Fatal("a second file over the limit accepted")
	}
	in.Attachments = []AttachmentInput{{Size: MaxAttachments}}
	if err := in.Validate(); err != nil {
		t.Fatal(err)
	}
}
