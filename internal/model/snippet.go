package model

import (
	"regexp"
	"strings"
)

// Senders pad the preview with runs of invisible characters to keep the body
// out of it. One on its own can be part of a word or an emoji, so only runs
// are dropped.
var snippetPadding = regexp.MustCompile(`[\s\p{Zs}\x{ad}\x{34f}\x{200b}-\x{200f}\x{2060}\x{feff}]{2,}`)

// CleanSnippet removes invisible padding from a message preview.
func CleanSnippet(s string) string {
	return strings.TrimSpace(snippetPadding.ReplaceAllString(s, " "))
}
