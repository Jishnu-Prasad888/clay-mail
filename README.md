# Clay Mail

A fast desktop client for Gmail, built with [Wails v3](https://v3.wails.io) (Go) and React, in the same stack and style as [Clay Calendar](https://github.com/Jishnu-Prasad888/calendar). It comes with a command-line tool, `claymail`, so your AI agents can write email for you. Nothing an agent writes is sent until you approve it.

### Note: THIS PROJECT IS MADE FOR PERSONAL USE. EVERYTHING HERE IS AI GENERATED. USE WITH CAUTION.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/inbox-dark.png">
  <img alt="The inbox: accounts and labels on the left, mail grouped by date on the right" src="docs/screenshots/inbox-light.png">
</picture>

## Install

Download the latest version from [Releases](https://github.com/Jishnu-Prasad888/clay-mail/releases/latest). The packages are for 64-bit Linux (x86_64) and all include the `claymail` command.

| System | File | Install |
| --- | --- | --- |
| Debian, Ubuntu, Pop!_OS | `.deb` | `sudo apt install ./clay-mail_*_amd64.deb` |
| Fedora | `.rpm` | `sudo dnf install ./clay-mail-*.x86_64.rpm` |
| Arch | `.pkg.tar.zst` | `sudo pacman -U clay-mail-*-x86_64.pkg.tar.zst` |
| Others | `.AppImage` | `chmod +x` it and run it |

You also need a Google OAuth client of your own; see [Google setup](#google-setup).

## Mail that does things

Mail can bring its own scripts. Clay Mail runs them in a sandboxed frame that can't reach the app or your accounts, and only after you allow it for that mail or that sender. Here you pick a seat right inside a check-in mail:

![A check-in mail with a countdown, a boarding pass and a seat map](docs/screenshots/mail-boarding.png)

| A report with a live chart | A newsletter with a working model |
| --- | --- |
| ![A weekly report with a chart that follows the pointer](docs/screenshots/mail-report.png) | ![A newsletter that explains SQLite's write-ahead log](docs/screenshots/mail-newsletter.png) |

These three are in the demo, and their source is in [`frontend/src/lib/demo-mail`](frontend/src/lib/demo-mail). The people and companies in the screenshots are made up.

## Features

- **Your mail at a glance**
  - Search or jump to any folder, label, account or setting from one field (`Ctrl+K`).
  - Conversations grouped by date, with stars, importance, labels, attachments and hover actions.
  - Reading pane to the right, or full-width conversations.
  - Bulk select, archive, delete, spam, read/unread, label, and delete forever.
  - Paging, plus "Load older mail" that fetches further back from Gmail.
  - Gmail search syntax. When Gmail can't be reached, the app searches the mail stored on this computer and says so.
  - Keyboard shortcuts in Gmail's style (press `?`).
- **Reading**
  - Mail renders in a sandboxed frame that can't reach the app. Its own scripts run there only when you allow them.
  - Images from the web and scripts are off until you choose "Allow once" or "Allow for this sender". An allowed sender is remembered, but only counts for mail Gmail confirms is really from them. Settings lists allowed senders, and can turn images or scripts on for everybody.
  - Mail in Spam never loads images or runs scripts, whatever the settings.
  - Embedded pages and videos show as links. Mailing lists have an Unsubscribe button.
  - Quoted history is trimmed. Attachments download to your Downloads folder.
- **Writing**
  - Floating compose windows that you can minimize or expand.
  - Rich-text editor, attachments by picker or drag-and-drop, and recipient autocomplete from your mail.
  - Reply, reply all and forward. Each account gets its own signature.
  - Drafts autosave to Gmail. Undo send lasts up to 30 seconds.
  - Asks before sending without a subject, or when you mention an attachment and there isn't one.
  - Opens `mailto:` links, if you make Clay Mail your default mail app.
- **Multiple accounts**
  - All inboxes together, or one account at a time.
  - Each account has its own labels and unread counts.
  - Pick which account a message is sent from.
- **Desktop**
  - New-mail notifications. You can mute them per account.
  - Tray icon with an unread and approval count.
  - Start at login (it starts quietly in the tray), keep running in the background, and single instance.
- **Sync**: incremental sync with the Gmail History API, and an offline queue that retries changes when you're back online. Changes Gmail refuses are put back, and the app tells you. Stored message text is kept under 500 MB; Settings shows its size and can clear it.
- **Appearance**: light, dark and system themes, accent color, and comfortable or compact density.

## The approval queue (for your agents)

![A draft from an agent waiting for approval, with the agent's reason above it](docs/screenshots/approval-queue.png)

Agents use the `claymail` CLI. It can only **queue** mail; it never sends.

```bash
claymail send --to "Dana <dana@example.com>" --subject "Thursday's review" \
  --body "Hi Dana, ..." --agent my-assistant --note "Following up on Monday's email"
claymail wait q-7mx2kp9a          # exit 0 sent, 3 rejected, 4 discarded, 5 timed out
```

In the app, **Approval queue** in the sidebar shows each draft with the agent's note explaining why it was written:

- **Approve & send**: sends it, with undo.
- **Edit**: changes it before you approve.
- **Reject**: moves it to the **Rejected** pile with optional feedback.

In the Rejected pile you can edit a draft and send it, return it to the queue, send it as is, or discard it. Agents can read your feedback with `claymail queue show <id>` and revise the draft (`claymail queue revise`), which puts it back in the queue. **History** keeps sent and discarded drafts, and you can restore discarded ones.

The app notifies you when a draft arrives. The CLI writes to the app's local database, so agents can queue mail even while the app is closed.

- `claymail guide` (also in [docs/AGENTS.md](docs/AGENTS.md)) is the full guide to give an agent.
- **Settings → Agents & CLI** has copyable instructions, an "Add to PATH" button (it links `~/.local/bin/claymail`), and a switch for whether agents may read your mail (`list`, `search`, `read`).
- Agents can set their name with `--agent` or `CLAYMAIL_AGENT`.

## Google setup

The first-run screen walks you through these steps:

1. Create a project in [Google Cloud Console](https://console.cloud.google.com/projectcreate).
2. Enable the **Gmail API**.
3. Configure the consent screen. Testing mode is fine for personal use, but add every account you sign in with as a **test user**. Google ends sign-ins after 7 days while the app is in testing, so you have to reconnect each week. Publishing the app on the consent screen's **Audience** page avoids that.
4. Create an OAuth client of type **Desktop app** and download its JSON file.
5. Drop the file onto the app, or paste the client ID and secret.

The app requests `openid`, `email`, `profile` and `https://mail.google.com/`. The full Gmail scope is needed to delete mail forever. Sign-in uses the system browser with PKCE and a loopback redirect. Tokens and the client secret are kept in the system keyring and never reach the web view.

## Development

You need Go 1.26+, Node.js 22+, and the Wails CLI (`go install github.com/wailsapp/wails/v3/cmd/wails3@latest`).

Linux also needs:

- GTK 3 and WebKitGTK 4.1 development packages:
  - Debian/Ubuntu: `libgtk-3-dev libwebkit2gtk-4.1-dev`
  - Fedora: `gtk3-devel webkit2gtk4.1-devel`
- A Secret Service provider, such as GNOME Keyring or KeePassXC.

```bash
wails3 dev               # app with hot reload
wails3 task build        # app and the claymail CLI in bin/
wails3 task build:cli    # just the CLI
wails3 task check        # go vet, go test and the frontend checks
```

The Taskfile builds Linux with `-tags gtk3`. On systems with GTK 4 and WebKitGTK 6.0, pass `EXTRA_TAGS=` to use Wails' GTK 4 backend. To run `go` commands directly, add `-tags gtk3`.

Frontend-only work runs without Go: run `cd frontend && npm run dev`, then open `http://127.0.0.1:9245/?demo`. That uses an in-memory demo with two accounts and sample agent drafts, and a new agent draft arrives after about 20 seconds. Use `?demo=first-run` to try onboarding.

Data lives in `~/.local/share/app.claymail.desktop` on Linux (`mail.sqlite3`, plus queued attachments). Set `CLAYMAIL_DATA_DIR` to use another directory; both the app and the CLI honor it.

## Packaging

```bash
wails3 package           # .deb, .rpm, Arch package and AppImage on Linux, all with claymail
```

The version lives in `internal/version/VERSION`; `build/config.yml` has to say the same, and a test checks it.

Pull requests run every check on GitHub Actions (`.github/workflows/check.yml`).

## Architecture

The Go side (`main.go`, `service.go`, `desktop.go` and `internal/`) owns:

- `internal/auth`: OAuth and the keyring.
- `internal/syncer`: the Gmail API, sync, and the offline mutation queue.
- `internal/store`: SQLite (WAL), including the agent queue table.
- `internal/agentq`: the shared logic behind the CLI and the app's queue.
- `desktop.go`: notifications, the tray, autostart, and watching for new agent drafts.

`cmd/claymail` is the agent CLI. The React frontend calls the generated bindings in `frontend/bindings` and listens for these backend events: `sync-state-changed`, `data-changed`, `auth-progress`, `open-target` and `tray-action`.

## License

[MIT](LICENSE)
