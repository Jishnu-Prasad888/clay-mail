package gmail

import (
	"slices"
	"strings"

	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
)

// Results of checkSender, kept in model.Message.SenderCheck.
const (
	SenderConfirmed   = "pass"
	SenderUnconfirmed = "none"
)

// checkSender tells whether Gmail confirmed that a message comes from the
// domain in its From address. Anyone can write any From address, so a choice
// remembered for a sender may only apply to mail that passes.
func checkSender(payload model.JSON, labels []string, from []model.Address) string {
	if slices.Contains(labels, "SENT") { // only the account's own mail
		return SenderConfirmed
	}
	if len(from) == 1 && confirmed(Header(payload, "Authentication-Results"), domainOf(from[0].Email)) {
		return SenderConfirmed
	}
	return SenderUnconfirmed
}

func domainOf(address string) string {
	return strings.ToLower(strings.TrimSuffix(address[strings.LastIndex(address, "@")+1:], "."))
}

// confirmed reads the Authentication-Results header Gmail puts above all
// others. When the domain publishes a DMARC policy that result decides;
// otherwise a DKIM signature or SPF pass for the same domain does.
func confirmed(header, domain string) bool {
	// Quoting could smuggle in separators and fake results. Gmail doesn't need
	// it for ordinary addresses.
	if domain == "" || strings.ContainsAny(header, "\"\\") {
		return false
	}
	results := strings.Split(withoutComments(header), ";")
	if strings.TrimSpace(results[0]) != "mx.google.com" {
		return false
	}
	aligned, dmarc, dmarcPassed := false, false, false
	for _, r := range results[1:] {
		fields := strings.Fields(strings.ToLower(r))
		if len(fields) == 0 {
			continue
		}
		property := func(name string) string {
			for _, f := range fields[1:] {
				if v, ok := strings.CutPrefix(f, name+"="); ok {
					return domainOf(v)
				}
			}
			return ""
		}
		method, result, _ := strings.Cut(fields[0], "=")
		pass := result == "pass"
		switch method {
		case "dmarc":
			passed := pass && property("header.from") == domain
			dmarcPassed = passed && (!dmarc || dmarcPassed)
			dmarc = true
		case "dkim":
			signer := property("header.i")
			if signer == "" {
				signer = property("header.d")
			}
			aligned = aligned || pass && covers(signer, domain)
		case "spf":
			aligned = aligned || pass && covers(property("smtp.mailfrom"), domain)
		}
	}
	if dmarc {
		return dmarcPassed
	}
	return aligned
}

// covers: a domain speaks for itself and what is below it.
func covers(signer, domain string) bool {
	return strings.Contains(signer, ".") && (signer == domain || strings.HasSuffix(domain, "."+signer))
}

func withoutComments(s string) string {
	var b strings.Builder
	depth := 0
	for _, r := range s {
		switch {
		case r == '(':
			depth++
		case r == ')' && depth > 0:
			depth--
		case depth == 0:
			b.WriteRune(r)
		}
	}
	return b.String()
}
