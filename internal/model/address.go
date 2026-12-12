package model

import (
	"mime"
	"net/mail"
	"strings"
	"unicode"
)

var wordDecoder = mime.WordDecoder{CharsetReader: CharsetReader}

// DecodeHeader decodes RFC 2047 encoded words.
func DecodeHeader(v string) string {
	if !strings.Contains(v, "=?") {
		return v
	}
	if out, err := wordDecoder.DecodeHeader(v); err == nil {
		return out
	}
	return v
}

// String writes the address for people and for the app's own lists, quoting
// the name when it has characters such as a comma. Mail headers are encoded
// by the gmail package.
func (a Address) String() string {
	if a.Name == "" {
		return a.Email
	}
	name := a.Name
	if strings.ContainsAny(name, `,;:<>()[]@"\`) {
		name = `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(name) + `"`
	}
	return name + " <" + a.Email + ">"
}

// ParseAddress accepts "name <a@b>" or a bare address. Names don't have to be
// quoted, so one with a comma or colon works too.
func ParseAddress(v string) (Address, error) {
	v = strings.TrimSpace(v)
	a, err := mail.ParseAddress(v)
	if err != nil {
		lt := strings.LastIndexByte(v, '<')
		if lt <= 0 || !strings.HasSuffix(v, ">") || hasControl(v) {
			return Address{}, err
		}
		bare, berr := mail.ParseAddress(v[lt:])
		if berr != nil {
			return Address{}, err
		}
		name := strings.TrimSpace(v[:lt])
		if len(name) > 1 && name[0] == '"' && name[len(name)-1] == '"' {
			name = name[1 : len(name)-1]
		}
		a = &mail.Address{Name: name, Address: bare.Address}
	}
	return Address{Name: oneLine(a.Name), Email: strings.ToLower(a.Address)}, nil
}

func hasControl(v string) bool { return strings.ContainsFunc(v, unicode.IsControl) }

// oneLine turns line breaks and runs of space into single spaces.
func oneLine(v string) string { return strings.Join(strings.Fields(v), " ") }

// SplitAddresses splits a typed list at commas, semicolons and line breaks,
// but not inside quotes or angle brackets.
func SplitAddresses(v string) []string {
	var out []string
	start := 0
	quoted, escaped, angle := false, false, false
	add := func(part string) {
		if part = strings.TrimSpace(part); part != "" {
			out = append(out, part)
		}
	}
	for i, r := range v {
		switch {
		case escaped:
			escaped = false
		case quoted && r == '\\':
			escaped = true
		case r == '"' && !angle:
			quoted = !quoted
		case quoted:
		case r == '<':
			angle = true
		case r == '>':
			angle = false
		case r == '\n' || !angle && (r == ',' || r == ';'):
			add(v[start:i])
			start, angle = i+1, false
		}
	}
	add(v[start:])
	return out
}

// ParseAddressList parses a header value, keeping what it can of a malformed
// list instead of failing entirely.
func ParseAddressList(v string) []Address {
	v = strings.TrimSpace(v)
	if v == "" {
		return []Address{}
	}
	p := mail.AddressParser{WordDecoder: &wordDecoder}
	if list, err := p.ParseList(v); err == nil {
		out := make([]Address, 0, len(list))
		for _, a := range list {
			out = append(out, Address{Name: a.Name, Email: strings.ToLower(a.Address)})
		}
		return out
	}
	var out []Address
	for _, part := range SplitAddresses(v) {
		if a, err := p.Parse(part); err == nil {
			out = append(out, Address{Name: a.Name, Email: strings.ToLower(a.Address)})
			continue
		}
		email := part
		if lt := strings.LastIndexByte(part, '<'); lt >= 0 {
			email = strings.Trim(part[lt:], "<> ")
		}
		if strings.Contains(email, "@") {
			out = append(out, Address{Name: DecodeHeader(strings.Trim(strings.TrimSpace(strings.SplitN(part, "<", 2)[0]), `"`)), Email: strings.ToLower(email)})
		}
	}
	if out == nil {
		out = []Address{}
	}
	return out
}

// NormalizeRecipients splits comma/semicolon-separated entries and validates
// each one.
func NormalizeRecipients(in []string) ([]string, error) {
	out := []string{}
	for _, item := range in {
		// A single address whose name has an unquoted comma.
		if strings.Count(item, "@") == 1 && strings.Contains(item, "<") {
			if a, err := ParseAddress(item); err == nil {
				out = append(out, a.String())
				continue
			}
		}
		for _, part := range SplitAddresses(item) {
			a, err := ParseAddress(part)
			if err != nil {
				return nil, Invalid("%q isn't a valid email address", part)
			}
			out = append(out, a.String())
		}
	}
	return out, nil
}
