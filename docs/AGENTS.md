<!-- Generated from `claymail guide`; keep in sync with cmd/claymail/usage.go. -->

# Sending email with Clay Mail (guide for agents)

You can draft email on the user's behalf with the `claymail` command. You can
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
  `claymail queue revise ID --body - --note "what changed"`; it goes back to pending.
  Don't send a new copy; revise the rejected one. Options you leave out keep
  their value, and --attach adds files. To take something out, use --clear-cc,
  --clear-bcc, --remove-attach NAME (repeatable) or --clear-attach.
- discarded: the user doesn't want it. Don't resend it.
- pending with "error": Gmail refused it after approval; the error says why.

## Rules
- Never claim you sent an email; say it's waiting for the user's approval.
- One message per intent. Use reply for existing conversations.
- If several accounts are signed in (`claymail accounts`), pick the right one with --from.
