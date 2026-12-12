package model

import (
	"mime"
	"net/mail"
	"strings"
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

// ParseAddress accepts "name <a@b>" or a bare address.
func ParseAddress(v string) (Address, error) {
	v = strings.TrimSpace(v)
	a, err := mail.ParseAddress(v)
	if err != nil {
		return Address{}, err
	}
	return Address{Name: a.Name, Email: strings.ToLower(a.Address)}, nil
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
	for _, part := range strings.Split(v, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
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
		for _, part := range strings.FieldsFunc(item, func(r rune) bool { return r == ',' || r == ';' || r == '\n' }) {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			a, err := ParseAddress(part)
			if err != nil {
				return nil, Invalid("%q isn't a valid email address", part)
			}
			out = append(out, a.String())
		}
	}
	return out, nil
}
