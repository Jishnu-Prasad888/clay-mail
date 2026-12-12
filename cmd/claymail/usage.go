package main

const usage = `claymail — write email for your user through Clay Mail's approval queue

Nothing is ever sent directly. Every message goes into the approval queue in
the Clay Mail app, where the user approves it (it's sent), rejects it (it moves
to the Rejected pile with feedback you can read), or edits/discards it.

Writing mail
  claymail send  --to ADDR --subject TEXT --body TEXT [options]
  claymail reply MESSAGE_ID --body TEXT [--all] [options]

  --to/--cc/--bcc ADDR   recipients; repeat or comma-separate
  --subject TEXT         subject (reply defaults to "Re: …")
  --body TEXT            body; "--body -" reads stdin
  --body-file PATH       body from a file (.html files are sent as HTML)
  --html                 the body is HTML
  --attach PATH          attach a file; repeatable (25 MB total)
  --from ADDR            send from this signed-in account (default: the user's default)
  --agent NAME           who wrote it (default $CLAYMAIL_AGENT or "agent")
  --note TEXT            why you wrote it; shown to the user next to the draft
  --wait [--timeout D]   block until the user decides (default timeout 30m)
  --json                 machine-readable output

The queue
  claymail queue list [--status pending|rejected|sending|sent|discarded|all]
  claymail queue show ID           status, content and the user's feedback
  claymail queue revise ID [--body …] [--subject …] [--to …] [--attach …] [--note …]
                                   change a pending/rejected message; it returns to pending.
                                   What you leave out stays. To take things out: --clear-cc,
                                   --clear-bcc, --remove-attach NAME, --clear-attach
  claymail queue withdraw ID       discard a message you no longer want sent
  claymail wait ID [--timeout D]   block until sent (exit 0), rejected (3),
                                   discarded (4) or timed out (5)

Reading (local cache; the user can turn this off)
  claymail accounts                signed-in accounts; * marks the default
  claymail list [--label INBOX|SENT|ALL|"Label name"|…] [--account ADDR] [--unread] [--limit N]
  claymail search WORDS [--account ADDR] [--limit N]
  claymail read MESSAGE_ID [--thread]

  claymail guide                   detailed instructions for agents
  Every command takes --json.
`

const sendUsage = `claymail send --to ADDR --subject TEXT (--body TEXT | --body-file PATH | --body -) [options]

Queues a new message for the user's approval. Options:
  --to/--cc/--bcc ADDR  --attach PATH  --from ADDR  --html
  --agent NAME  --note WHY  --wait [--timeout 30m]  --json
`

const replyUsage = `claymail reply MESSAGE_ID (--body TEXT | --body-file PATH | --body -) [--all] [options]

Queues a reply in the same Gmail conversation. To and Subject are filled in
from the original (--all adds everyone it was sent to). Find ids with
` + "`claymail list` or `claymail search`" + `. Options as for send.
`

const guide = `# Sending email with Clay Mail (guide for agents)

You can draft email on the user's behalf with the ` + "`claymail`" + ` command. You can
NOT send email yourself: each message you write waits in Clay Mail's approval
queue until the user approves it. Write as the user, in their voice, and use
--note to tell them why you wrote it.

## Write a new message

    claymail send --to "Ana Ruiz <ana@example.com>" --subject "Thursday's review" \
      --body-file draft.md --agent "calendar-bot" --note "Ana asked to move the review" --json

Pass the body with --body TEXT, --body-file PATH, or --body - (stdin). HTML
bodies: --html, or a .html file. Attach files with --attach (repeatable).

The JSON result has an "id" such as "q-7mx2kp9a". Keep it.

## Reply in a conversation

    claymail list --unread --json          # find the message (its "id")
    claymail read 18c9f0e2ab31d4c7 --thread
    claymail reply 18c9f0e2ab31d4c7 --body - --agent "inbox-helper" <<'EOF'
    Hi Ana, Thursday at 3 works. See you then.
    EOF

## Find out what happened

    claymail queue show q-7mx2kp9a --json   # "status": pending | rejected | sending | sent | discarded
    claymail wait q-7mx2kp9a --timeout 20m  # or block until the user decides

- sent: done. "sentMessageId" is the Gmail id.
- rejected: read "feedback" — the user's reason. Fix the message with
  ` + "`claymail queue revise ID --body - --note \"what changed\"`" + `; it goes back to pending.
  Don't send a new copy; revise the rejected one. Options you leave out keep
  their value, and --attach adds files. To take something out, use --clear-cc,
  --clear-bcc, --remove-attach NAME (repeatable) or --clear-attach.
- discarded: the user doesn't want it. Don't resend it.
- pending with "error": Gmail refused it after approval; the error says why.

## Rules
- Never claim you sent an email; say it's waiting for the user's approval.
- One message per intent. Use reply for existing conversations.
- If several accounts are signed in (` + "`claymail accounts`" + `), pick the right one with --from.
`
