package model

import "testing"

func TestCleanSnippet(t *testing.T) {
	for in, want := range map[string]string{
		"New terms \u034f \u200c \ufeff \u034f \u200c ": "New terms",
		"\u200c \u034f ": "",
		"family \U0001F468\u200d\U0001F469 photo": "family \U0001F468\u200d\U0001F469 photo",
		"\u0cb0\u200d\u0ccd\u0caf":                "\u0cb0\u200d\u0ccd\u0caf",
	} {
		if got := CleanSnippet(in); got != want {
			t.Errorf("CleanSnippet(%q) = %q, want %q", in, got, want)
		}
	}
}
