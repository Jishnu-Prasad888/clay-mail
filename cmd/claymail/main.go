// Command claymail lets agents write email on the user's behalf. Everything
// it writes goes into Clay Mail's approval queue; nothing is sent until the
// user approves it in the app.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/Jishnu-Prasad888/clay-mail/internal/agentq"
	"github.com/Jishnu-Prasad888/clay-mail/internal/gmail"
	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
	"github.com/Jishnu-Prasad888/clay-mail/internal/paths"
	"github.com/Jishnu-Prasad888/clay-mail/internal/store"
	"github.com/Jishnu-Prasad888/clay-mail/internal/version"
)

const (
	exitError     = 1
	exitUsage     = 2
	exitRejected  = 3
	exitDiscarded = 4
	exitTimeout   = 5
)

type usageError struct{ msg string }

func (e usageError) Error() string { return e.msg }

type exitCode int

func (e exitCode) Error() string { return fmt.Sprintf("exit %d", int(e)) }

func main() {
	err := run(os.Args[1:], os.Stdin, os.Stdout)
	if err == nil {
		return
	}
	var code exitCode
	if errors.As(err, &code) {
		os.Exit(int(code))
	}
	fmt.Fprintln(os.Stderr, "claymail:", err)
	var u usageError
	if errors.As(err, &u) {
		fmt.Fprintln(os.Stderr, "Run `claymail help` for usage.")
		os.Exit(exitUsage)
	}
	os.Exit(exitError)
}

// ---- Arguments ----------------------------------------------------------------

type flagKind int

const (
	boolFlag flagKind = iota
	stringFlag
	listFlag
)

type args struct {
	pos   []string
	bools map[string]bool
	strs  map[string]string
	lists map[string][]string
}

func parse(in []string, spec map[string]flagKind) (args, error) {
	a := args{bools: map[string]bool{}, strs: map[string]string{}, lists: map[string][]string{}}
	for i := 0; i < len(in); i++ {
		arg := in[i]
		if arg == "--" {
			a.pos = append(a.pos, in[i+1:]...)
			break
		}
		if !strings.HasPrefix(arg, "-") || arg == "-" {
			a.pos = append(a.pos, arg)
			continue
		}
		name := strings.TrimLeft(arg, "-")
		value, hasValue := "", false
		if eq := strings.IndexByte(name, '='); eq >= 0 {
			name, value, hasValue = name[:eq], name[eq+1:], true
		}
		if name == "h" || name == "help" {
			a.bools["help"] = true
			continue
		}
		kind, ok := spec[name]
		if !ok {
			return a, usageError{fmt.Sprintf("unknown option --%s", name)}
		}
		if kind == boolFlag {
			a.bools[name] = !hasValue || value == "true" || value == "1"
			continue
		}
		if !hasValue {
			if i+1 >= len(in) {
				return a, usageError{fmt.Sprintf("--%s needs a value", name)}
			}
			i++
			value = in[i]
		}
		if kind == listFlag {
			a.lists[name] = append(a.lists[name], value)
		} else {
			a.strs[name] = value
		}
	}
	return a, nil
}

// ---- Commands -----------------------------------------------------------------

func openStore() (*store.Store, string, error) {
	dir, err := paths.DataDir()
	if err != nil {
		return nil, "", err
	}
	db := paths.Database(dir)
	if _, err := os.Stat(db); err != nil {
		return nil, "", fmt.Errorf("Clay Mail's database wasn't found at %s. Open the Clay Mail app and sign in first", db)
	}
	st, err := store.Open(db)
	return st, dir, err
}

func run(argv []string, stdin io.Reader, stdout io.Writer) error {
	if len(argv) == 0 {
		fmt.Fprint(stdout, usage)
		return nil
	}
	cmd, rest := argv[0], argv[1:]
	switch cmd {
	case "help", "-h", "--help":
		if len(rest) > 0 && rest[0] == "agents" {
			fmt.Fprint(stdout, guide)
			return nil
		}
		fmt.Fprint(stdout, usage)
		return nil
	case "guide":
		fmt.Fprint(stdout, guide)
		return nil
	case "version", "--version":
		fmt.Fprintln(stdout, "claymail", version.String)
		return nil
	case "send":
		return cmdSend(rest, stdin, stdout, false)
	case "reply":
		return cmdSend(rest, stdin, stdout, true)
	case "queue":
		return cmdQueue(rest, stdin, stdout)
	case "wait":
		return cmdWait(rest, stdout)
	case "accounts":
		return cmdAccounts(rest, stdout)
	case "list":
		return cmdList(rest, stdout)
	case "read":
		return cmdRead(rest, stdout)
	case "search":
		return cmdSearch(rest, stdout)
	}
	return usageError{fmt.Sprintf("unknown command %q", cmd)}
}

var composeFlags = map[string]flagKind{
	"to": listFlag, "cc": listFlag, "bcc": listFlag, "subject": stringFlag, "body": stringFlag, "body-file": stringFlag,
	"html": boolFlag, "attach": listFlag, "from": stringFlag, "agent": stringFlag, "note": stringFlag, "json": boolFlag,
	"wait": boolFlag, "timeout": stringFlag, "all": boolFlag,
}

// readBody takes the body from --body, --body-file or stdin.
func readBody(a args, stdin io.Reader, required bool) (text, html string, err error) {
	body := a.strs["body"]
	if f := a.strs["body-file"]; f != "" {
		var b []byte
		if f == "-" {
			b, err = io.ReadAll(io.LimitReader(stdin, 4<<20))
		} else {
			b, err = os.ReadFile(f)
		}
		if err != nil {
			return "", "", err
		}
		body = string(b)
		if strings.HasSuffix(strings.ToLower(f), ".html") || strings.HasSuffix(strings.ToLower(f), ".htm") {
			a.bools["html"] = true
		}
	} else if body == "-" {
		b, err := io.ReadAll(io.LimitReader(stdin, 4<<20))
		if err != nil {
			return "", "", err
		}
		body = string(b)
	}
	if strings.TrimSpace(body) == "" {
		if required {
			return "", "", usageError{"the message needs a body: --body TEXT, --body-file PATH, or --body - to read stdin"}
		}
		return "", "", nil
	}
	if a.bools["html"] {
		return "", body, nil
	}
	return body, "", nil
}

func absAll(files []string) []string {
	out := make([]string, 0, len(files))
	for _, f := range files {
		if p, err := filepath.Abs(f); err == nil {
			out = append(out, p)
		} else {
			out = append(out, f)
		}
	}
	return out
}

func defaultAgent(a args) string {
	if v := a.strs["agent"]; v != "" {
		return v
	}
	if v := os.Getenv("CLAYMAIL_AGENT"); v != "" {
		return v
	}
	return "agent"
}

func cmdSend(argv []string, stdin io.Reader, stdout io.Writer, reply bool) error {
	a, err := parse(argv, composeFlags)
	if err != nil {
		return err
	}
	if a.bools["help"] {
		if reply {
			fmt.Fprint(stdout, replyUsage)
		} else {
			fmt.Fprint(stdout, sendUsage)
		}
		return nil
	}
	req := agentq.Request{
		From: a.strs["from"], To: a.lists["to"], Cc: a.lists["cc"], Bcc: a.lists["bcc"],
		Subject: a.strs["subject"], Attach: absAll(a.lists["attach"]), Agent: defaultAgent(a), Note: a.strs["note"],
	}
	if reply {
		if len(a.pos) != 1 {
			return usageError{"reply needs exactly one MESSAGE_ID (see `claymail list`)"}
		}
		req.ReplyTo, req.ReplyAll = a.pos[0], a.bools["all"]
	} else {
		if len(a.pos) > 0 {
			return usageError{fmt.Sprintf("unexpected argument %q", a.pos[0])}
		}
		if len(req.To)+len(req.Cc)+len(req.Bcc) == 0 {
			return usageError{"send needs at least one --to, --cc or --bcc"}
		}
		if req.Subject == "" {
			return usageError{"send needs --subject"}
		}
	}
	if req.Text, req.HTML, err = readBody(a, stdin, true); err != nil {
		return err
	}
	st, dir, err := openStore()
	if err != nil {
		return err
	}
	defer st.Close()
	item, err := agentq.Submit(st, dir, req)
	if err != nil {
		return err
	}
	if a.bools["wait"] {
		if !a.bools["json"] {
			fmt.Fprintf(stdout, "Queued %s for approval. Waiting for a decision…\n", item.ID)
		}
		return waitFor(st, item.ID, a.strs["timeout"], a.bools["json"], stdout)
	}
	if a.bools["json"] {
		return writeJSON(stdout, item)
	}
	fmt.Fprintf(stdout, "Queued %s for approval: %q to %s from %s.\n", item.ID, item.Subject, strings.Join(item.To, ", "), item.FromEmail)
	fmt.Fprintf(stdout, "Nothing is sent until the user approves it in Clay Mail. Check with: claymail queue show %s\n", item.ID)
	return nil
}

func cmdQueue(argv []string, stdin io.Reader, stdout io.Writer) error {
	if len(argv) == 0 {
		argv = []string{"list"}
	}
	sub, rest := argv[0], argv[1:]
	switch sub {
	case "list", "ls":
		a, err := parse(rest, map[string]flagKind{"status": stringFlag, "json": boolFlag})
		if err != nil {
			return err
		}
		var statuses []string
		switch s := a.strs["status"]; s {
		case "", "open":
			statuses = []string{model.QueuePending, model.QueueRejected, model.QueueSending}
		case "all":
		default:
			for _, v := range strings.Split(s, ",") {
				statuses = append(statuses, strings.TrimSpace(v))
			}
		}
		st, _, err := openStore()
		if err != nil {
			return err
		}
		defer st.Close()
		items, err := st.QueueItems(statuses...)
		if err != nil {
			return err
		}
		if a.bools["json"] {
			return writeJSON(stdout, items)
		}
		if len(items) == 0 {
			fmt.Fprintln(stdout, "The queue is empty.")
			return nil
		}
		w := tabwriter.NewWriter(stdout, 0, 4, 2, ' ', 0)
		fmt.Fprintln(w, "ID\tSTATUS\tTO\tSUBJECT\tAGENT\tUPDATED")
		for _, q := range items {
			fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%s\t%s\n", q.ID, q.Status, clip(strings.Join(q.To, ", "), 32), clip(q.Subject, 40), clip(q.Agent, 16), ago(q.UpdatedAt))
		}
		return w.Flush()
	case "show", "status", "get":
		a, err := parse(rest, map[string]flagKind{"json": boolFlag})
		if err != nil {
			return err
		}
		if len(a.pos) != 1 {
			return usageError{"queue show needs an ID"}
		}
		st, _, err := openStore()
		if err != nil {
			return err
		}
		defer st.Close()
		item, err := st.QueueItem(a.pos[0])
		if err != nil {
			return err
		}
		if a.bools["json"] {
			return writeJSON(stdout, item)
		}
		printItem(stdout, item)
		return nil
	case "revise", "edit":
		spec := map[string]flagKind{}
		for k, v := range composeFlags {
			spec[k] = v
		}
		delete(spec, "all")
		delete(spec, "agent")
		spec["clear-cc"], spec["clear-bcc"], spec["clear-attach"], spec["remove-attach"] = boolFlag, boolFlag, boolFlag, listFlag
		a, err := parse(rest, spec)
		if err != nil {
			return err
		}
		if len(a.pos) != 1 {
			return usageError{"queue revise needs an ID"}
		}
		req := agentq.Request{From: a.strs["from"], To: a.lists["to"], Cc: a.lists["cc"], Bcc: a.lists["bcc"], Subject: a.strs["subject"], Attach: absAll(a.lists["attach"]),
			ClearCc: a.bools["clear-cc"], ClearBcc: a.bools["clear-bcc"], ClearAttach: a.bools["clear-attach"], RemoveAttach: a.lists["remove-attach"]}
		if req.Text, req.HTML, err = readBody(a, stdin, false); err != nil {
			return err
		}
		st, dir, err := openStore()
		if err != nil {
			return err
		}
		defer st.Close()
		item, err := agentq.Revise(st, dir, a.pos[0], req, a.strs["note"])
		if err != nil {
			return err
		}
		if a.bools["wait"] {
			return waitFor(st, item.ID, a.strs["timeout"], a.bools["json"], stdout)
		}
		if a.bools["json"] {
			return writeJSON(stdout, item)
		}
		fmt.Fprintf(stdout, "Revised %s (revision %d); it's back in the approval queue.\n", item.ID, item.Revision)
		return nil
	case "withdraw", "discard", "cancel":
		a, err := parse(rest, map[string]flagKind{"json": boolFlag})
		if err != nil {
			return err
		}
		if len(a.pos) != 1 {
			return usageError{"queue withdraw needs an ID"}
		}
		st, _, err := openStore()
		if err != nil {
			return err
		}
		defer st.Close()
		item, err := agentq.Withdraw(st, a.pos[0])
		if err != nil {
			return err
		}
		if a.bools["json"] {
			return writeJSON(stdout, item)
		}
		fmt.Fprintf(stdout, "Withdrew %s.\n", item.ID)
		return nil
	}
	return usageError{fmt.Sprintf("unknown queue command %q (list, show, revise, withdraw)", sub)}
}

func cmdWait(argv []string, stdout io.Writer) error {
	a, err := parse(argv, map[string]flagKind{"timeout": stringFlag, "json": boolFlag})
	if err != nil {
		return err
	}
	if len(a.pos) != 1 {
		return usageError{"wait needs an ID"}
	}
	st, _, err := openStore()
	if err != nil {
		return err
	}
	defer st.Close()
	return waitFor(st, a.pos[0], a.strs["timeout"], a.bools["json"], stdout)
}

// waitFor blocks until the user decides. Exit status: 0 sent, 3 rejected,
// 4 discarded, 5 timed out.
func waitFor(st *store.Store, id, timeout string, asJSON bool, stdout io.Writer) error {
	limit := 30 * time.Minute
	if timeout != "" {
		d, err := time.ParseDuration(timeout)
		if err != nil {
			return usageError{"--timeout takes a duration such as 90s, 10m or 2h"}
		}
		limit = d
	}
	deadline := time.Now().Add(limit)
	for {
		item, err := st.QueueItem(id)
		if err != nil {
			return err
		}
		done := item.Status == model.QueueSent || item.Status == model.QueueRejected || item.Status == model.QueueDiscarded
		if done || time.Now().After(deadline) {
			if asJSON {
				if err := writeJSON(stdout, item); err != nil {
					return err
				}
			} else {
				printItem(stdout, item)
			}
			switch {
			case item.Status == model.QueueSent:
				return nil
			case item.Status == model.QueueRejected:
				return exitCode(exitRejected)
			case item.Status == model.QueueDiscarded:
				return exitCode(exitDiscarded)
			}
			return exitCode(exitTimeout)
		}
		time.Sleep(2 * time.Second)
	}
}

func cmdAccounts(argv []string, stdout io.Writer) error {
	a, err := parse(argv, map[string]flagKind{"json": boolFlag})
	if err != nil {
		return err
	}
	st, _, err := openStore()
	if err != nil {
		return err
	}
	defer st.Close()
	accounts, err := st.Accounts()
	if err != nil {
		return err
	}
	def, _ := agentq.ResolveAccount(st, "")
	if a.bools["json"] {
		type row struct {
			Email       string `json:"email"`
			DisplayName string `json:"displayName"`
			Default     bool   `json:"default"`
			NeedsReauth bool   `json:"needsReauth"`
		}
		out := []row{}
		for _, acc := range accounts {
			out = append(out, row{acc.Email, acc.DisplayName, acc.ID == def.ID, acc.NeedsReauth})
		}
		return writeJSON(stdout, out)
	}
	for _, acc := range accounts {
		mark := " "
		if acc.ID == def.ID {
			mark = "*"
		}
		fmt.Fprintf(stdout, "%s %s (%s)\n", mark, acc.Email, acc.DisplayName)
	}
	if len(accounts) == 0 {
		fmt.Fprintln(stdout, "No accounts. Sign in from the Clay Mail app.")
	}
	return nil
}

func readAllowed(st *store.Store) error {
	prefs, err := st.Preferences()
	if err != nil {
		return err
	}
	if !prefs.AgentReadAccess {
		return errors.New("reading mail from the CLI is turned off in Clay Mail (Settings → Agents)")
	}
	return nil
}

func accountFilter(st *store.Store, email string) (string, error) {
	if email == "" {
		return "", nil
	}
	acc, err := st.AccountByEmail(email)
	return acc.ID, err
}

type listRow struct {
	ID        string   `json:"id"`
	ThreadID  string   `json:"threadId"`
	Account   string   `json:"account"`
	From      string   `json:"from"`
	To        []string `json:"to"`
	Subject   string   `json:"subject"`
	Snippet   string   `json:"snippet"`
	Date      string   `json:"date"`
	Unread    bool     `json:"unread"`
	Labels    []string `json:"labels"`
	HasAttach bool     `json:"hasAttachments"`
}

func toRow(m model.Message, emails map[string]string) listRow {
	var to []string
	for _, a := range m.To {
		to = append(to, a.String())
	}
	return listRow{m.ID, m.ThreadID, emails[m.AccountID], m.From.String(), to, m.Subject, m.Snippet, m.Date, m.Unread, m.LabelIDs, m.HasAttachments}
}

func accountEmails(st *store.Store) map[string]string {
	out := map[string]string{}
	if accounts, err := st.Accounts(); err == nil {
		for _, a := range accounts {
			out[a.ID] = a.Email
		}
	}
	return out
}

func printRows(stdout io.Writer, rows []listRow) error {
	if len(rows) == 0 {
		fmt.Fprintln(stdout, "No messages.")
		return nil
	}
	w := tabwriter.NewWriter(stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(w, "ID\t \tFROM\tSUBJECT\tDATE")
	for _, r := range rows {
		mark := " "
		if r.Unread {
			mark = "●"
		}
		fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%s\n", r.ID, mark, clip(r.From, 30), clip(r.Subject, 50), ago(r.Date))
	}
	return w.Flush()
}

// readLimit is --limit, or 20 without it.
func readLimit(a args) (int, error) {
	v, ok := a.strs["limit"]
	if !ok {
		return 20, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n <= 0 {
		return 0, usageError{"--limit takes a number above 0"}
	}
	return n, nil
}

type labelView struct{ accountID, labelID string }

// findLabel looks a label up by id, then by name in any case. A name can stand
// for a different label in each account.
func findLabel(st *store.Store, accountID, label string) ([]labelView, error) {
	if label == "" {
		label = "INBOX"
	}
	if strings.EqualFold(label, store.AllMail) {
		return []labelView{{accountID, store.AllMail}}, nil
	}
	labels, err := st.Labels()
	if err != nil {
		return nil, err
	}
	var ids, names []labelView
	var known []string
	for _, l := range labels {
		if accountID != "" && l.AccountID != accountID {
			continue
		}
		v := labelView{l.AccountID, l.ID}
		if l.ID == label {
			ids = append(ids, v)
		} else if strings.EqualFold(l.Name, label) || strings.EqualFold(l.ID, label) {
			names = append(names, v)
		}
		if !slices.Contains(known, l.Name) {
			known = append(known, l.Name)
		}
	}
	if len(ids) > 0 {
		return ids, nil
	}
	if len(names) > 0 {
		return names, nil
	}
	if len(labels) == 0 {
		return []labelView{{accountID, strings.ToUpper(label)}}, nil // not synced yet
	}
	return nil, fmt.Errorf("there's no label %q; there are: %s", label, strings.Join(known, ", "))
}

func cmdList(argv []string, stdout io.Writer) error {
	a, err := parse(argv, map[string]flagKind{"label": stringFlag, "account": stringFlag, "limit": stringFlag, "unread": boolFlag, "json": boolFlag})
	if err != nil {
		return err
	}
	st, _, err := openStore()
	if err != nil {
		return err
	}
	defer st.Close()
	if err := readAllowed(st); err != nil {
		return err
	}
	accountID, err := accountFilter(st, a.strs["account"])
	if err != nil {
		return err
	}
	views, err := findLabel(st, accountID, a.strs["label"])
	if err != nil {
		return err
	}
	limit, err := readLimit(a)
	if err != nil {
		return err
	}
	var msgs []model.Message
	for _, v := range views {
		found, err := st.RecentMessages(v.accountID, v.labelID, a.bools["unread"], limit)
		if err != nil {
			return err
		}
		msgs = append(msgs, found...)
	}
	slices.SortStableFunc(msgs, func(a, b model.Message) int { return strings.Compare(b.Date, a.Date) })
	emails := accountEmails(st)
	rows := []listRow{}
	for _, m := range msgs[:min(limit, len(msgs))] {
		rows = append(rows, toRow(m, emails))
	}
	if a.bools["json"] {
		return writeJSON(stdout, rows)
	}
	return printRows(stdout, rows)
}

func cmdSearch(argv []string, stdout io.Writer) error {
	a, err := parse(argv, map[string]flagKind{"account": stringFlag, "limit": stringFlag, "json": boolFlag})
	if err != nil {
		return err
	}
	if len(a.pos) == 0 {
		return usageError{"search needs a query"}
	}
	st, _, err := openStore()
	if err != nil {
		return err
	}
	defer st.Close()
	if err := readAllowed(st); err != nil {
		return err
	}
	accountID, err := accountFilter(st, a.strs["account"])
	if err != nil {
		return err
	}
	limit, err := readLimit(a)
	if err != nil {
		return err
	}
	emails := accountEmails(st)
	threads, err := st.SearchLocal(accountID, strings.Join(a.pos, " "), limit, emails)
	if err != nil {
		return err
	}
	rows := []listRow{}
	for _, t := range threads {
		if m, err := st.Message(t.AccountID, t.LatestID); err == nil {
			rows = append(rows, toRow(m, emails))
		}
	}
	if a.bools["json"] {
		return writeJSON(stdout, rows)
	}
	return printRows(stdout, rows)
}

func cmdRead(argv []string, stdout io.Writer) error {
	a, err := parse(argv, map[string]flagKind{"json": boolFlag, "thread": boolFlag})
	if err != nil {
		return err
	}
	if len(a.pos) != 1 {
		return usageError{"read needs a MESSAGE_ID"}
	}
	st, _, err := openStore()
	if err != nil {
		return err
	}
	defer st.Close()
	if err := readAllowed(st); err != nil {
		return err
	}
	m, err := st.FindMessage(a.pos[0])
	if err != nil {
		return fmt.Errorf("message %s isn't in the cache", a.pos[0])
	}
	msgs := []model.Message{m}
	if a.bools["thread"] {
		if msgs, err = st.ThreadMessages(m.AccountID, m.ThreadID, true); err != nil {
			return err
		}
	}
	type out struct {
		listRow
		Cc          []string `json:"cc"`
		Body        string   `json:"body"`
		BodyCached  bool     `json:"bodyCached"`
		Attachments []string `json:"attachments"`
	}
	emails := accountEmails(st)
	var all []out
	for _, m := range msgs {
		o := out{listRow: toRow(m, emails), BodyCached: m.BodyLoaded, Attachments: []string{}}
		for _, c := range m.Cc {
			o.Cc = append(o.Cc, c.String())
		}
		o.Body = m.BodyText
		if o.Body == "" && m.BodyHTML != "" {
			o.Body = gmail.HTMLToText(m.BodyHTML)
		}
		if !m.BodyLoaded {
			o.Body = m.Snippet
		}
		for _, att := range m.Attachments {
			if !att.Inline {
				o.Attachments = append(o.Attachments, att.Filename)
			}
		}
		all = append(all, o)
	}
	if a.bools["json"] {
		if a.bools["thread"] {
			return writeJSON(stdout, all)
		}
		return writeJSON(stdout, all[0])
	}
	for i, o := range all {
		if i > 0 {
			fmt.Fprintln(stdout, strings.Repeat("─", 60))
		}
		fmt.Fprintf(stdout, "ID:      %s\nFrom:    %s\nTo:      %s\n", o.ID, o.From, strings.Join(o.To, ", "))
		if len(o.Cc) > 0 {
			fmt.Fprintf(stdout, "Cc:      %s\n", strings.Join(o.Cc, ", "))
		}
		fmt.Fprintf(stdout, "Date:    %s\nSubject: %s\n", o.Date, o.Subject)
		if len(o.Attachments) > 0 {
			fmt.Fprintf(stdout, "Attachments: %s\n", strings.Join(o.Attachments, ", "))
		}
		fmt.Fprintln(stdout)
		fmt.Fprintln(stdout, o.Body)
		if !o.BodyCached {
			fmt.Fprintln(stdout, "\n[Only the preview is cached. Clay Mail fetches the full text in the background; try again shortly.]")
		}
	}
	return nil
}

// ---- Output -------------------------------------------------------------------

func writeJSON(w io.Writer, v any) error {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}

func printItem(w io.Writer, q model.QueueItem) {
	fmt.Fprintf(w, "ID:       %s\nStatus:   %s\nFrom:     %s\nTo:       %s\n", q.ID, statusText(q.Status), q.FromEmail, strings.Join(q.To, ", "))
	if len(q.Cc) > 0 {
		fmt.Fprintf(w, "Cc:       %s\n", strings.Join(q.Cc, ", "))
	}
	if len(q.Bcc) > 0 {
		fmt.Fprintf(w, "Bcc:      %s\n", strings.Join(q.Bcc, ", "))
	}
	fmt.Fprintf(w, "Subject:  %s\nAgent:    %s\nRevision: %d\nUpdated:  %s\n", q.Subject, q.Agent, q.Revision, q.UpdatedAt)
	for _, a := range q.Attachments {
		fmt.Fprintf(w, "Attached: %s (%d bytes)\n", a.Name, a.Size)
	}
	if q.Note != "" {
		fmt.Fprintf(w, "Note:     %s\n", q.Note)
	}
	if q.Feedback != "" {
		fmt.Fprintf(w, "Feedback from the user: %s\n", q.Feedback)
	}
	if q.Error != "" {
		fmt.Fprintf(w, "Last error: %s\n", q.Error)
	}
	if q.SentID != "" {
		fmt.Fprintf(w, "Sent as message %s\n", q.SentID)
	}
	body := q.BodyText
	if body == "" {
		body = gmail.HTMLToText(q.BodyHTML)
	}
	fmt.Fprintf(w, "\n%s\n", body)
}

func statusText(s string) string {
	switch s {
	case model.QueuePending:
		return "pending (waiting for the user's approval)"
	case model.QueueRejected:
		return "rejected (see feedback; revise with `claymail queue revise`)"
	case model.QueueSending:
		return "approved, sending"
	case model.QueueSent:
		return "sent"
	case model.QueueDiscarded:
		return "discarded"
	}
	return s
}

func clip(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n-1]) + "…"
}

func ago(ts string) string {
	t, err := time.Parse(time.RFC3339Nano, ts)
	if err != nil {
		return ts
	}
	d := time.Since(t)
	switch {
	case d < time.Minute:
		return "just now"
	case d < time.Hour:
		return fmt.Sprintf("%dm ago", int(d.Minutes()))
	case d < 24*time.Hour:
		return fmt.Sprintf("%dh ago", int(d.Hours()))
	case d < 7*24*time.Hour:
		return fmt.Sprintf("%dd ago", int(d.Hours()/24))
	}
	return t.Local().Format("2 Jan 2006")
}
