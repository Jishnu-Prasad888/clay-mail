package gmail

import (
	"testing"

	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
)

func TestSenderCheck(t *testing.T) {
	const ok = "mx.google.com; dkim=pass header.i=@example.com header.s=s1 header.b=abc; spf=pass (google.com: domain of a@example.com designates 192.0.2.1 as permitted sender) smtp.mailfrom=a@example.com; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=example.com"
	for name, c := range map[string]struct {
		from, results string
		labels        []string
		want          bool
	}{
		"dmarc":                     {"A <a@Example.com>", ok, nil, true},
		"another domain":            {"a@example.org", ok, nil, false},
		"lookalike below":           {"a@example.com.evil.example", ok, nil, false},
		"dmarc fails":               {"a@example.com", "mx.google.com; dkim=pass header.i=@example.com; dmarc=fail (p=NONE) header.from=example.com", nil, false},
		"no policy, signed":         {"a@example.com", "mx.google.com; dkim=pass header.i=@example.com header.s=x", nil, true},
		"no policy, signed above":   {"a@mail.example.com", "mx.google.com; dkim=pass header.i=@example.com", nil, true},
		"no policy, signed below":   {"a@example.com", "mx.google.com; dkim=pass header.i=@user.example.com", nil, false},
		"no policy, signed by host": {"a@example.com", "mx.google.com; dkim=pass header.i=@bulk.example; spf=pass smtp.mailfrom=x@bulk.example", nil, false},
		"signed by a whole tld":     {"a@example.com", "mx.google.com; dkim=pass header.i=@com", nil, false},
		"no policy, spf":            {"a@example.com", "mx.google.com; spf=pass (google.com: ok) smtp.mailfrom=b@example.com", nil, true},
		"spf softfail":              {"a@example.com", "mx.google.com; spf=softfail smtp.mailfrom=b@example.com", nil, false},
		"somebody else's header":    {"a@example.com", "mx.evil.example; dmarc=pass header.from=example.com", nil, false},
		"claim in a comment":        {"a@example.com", "mx.google.com; spf=pass (domain of x; dmarc=pass header.from=example.com) smtp.mailfrom=x@evil.example", nil, false},
		"claim in quotes":           {"a@example.com", `mx.google.com; spf=pass smtp.mailfrom="x; dmarc=pass header.from=example.com "@evil.example`, nil, false},
		"second dmarc result":       {"a@example.com", "mx.google.com; dmarc=fail header.from=example.com; dmarc=pass header.from=example.com", nil, false},
		"two senders":               {"a@example.com, b@example.org", ok, nil, false},
		"no header":                 {"a@example.com", "", nil, false},
		"own mail":                  {"me@example.com", "", []string{"SENT"}, true},
	} {
		headers := []any{map[string]any{"name": "From", "value": c.from}}
		if c.results != "" {
			headers = append(headers, map[string]any{"name": "Authentication-Results", "value": c.results},
				map[string]any{"name": "Authentication-Results", "value": ok}) // only the top one is Gmail's
		}
		labels := make([]any, 0)
		for _, l := range c.labels {
			labels = append(labels, l)
		}
		m := Summary("a1", model.JSON{"id": "m", "labelIds": labels, "payload": map[string]any{"headers": headers}})
		if got := m.SenderCheck == SenderConfirmed; got != c.want || m.SenderCheck == "" {
			t.Errorf("%s: %q", name, m.SenderCheck)
		}
	}
}
