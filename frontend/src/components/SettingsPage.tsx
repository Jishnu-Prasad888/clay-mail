import {
  isValidElement,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  Bot,
  Check,
  Copy,
  Laptop,
  Moon,
  RefreshCw,
  Sun,
  Terminal,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type {
  Account,
  CLIInfo,
  OAuthConfiguration,
  Preferences,
  SyncState,
  ThemeMode,
} from '../domain';
import { errorMessage } from '../lib/error';
import { fileSize, relativeSync } from '../lib/format';
import { ipc } from '../lib/ipc';
import { accountColor } from '../lib/threads';
import { Avatar } from './Avatar';
import { ConfirmDialog } from './Prompts';
import { ClientSetup, SetupSteps } from './signin/SignIn';

type SettingsPageProps = {
  section?: string;
  preferences: Preferences;
  accounts: readonly Account[];
  syncState: SyncState;
  oauthConfiguration: OAuthConfiguration;
  version: string;
  onUpdate: (patch: Partial<Preferences>) => void;
  allowedSenders: readonly string[];
  onAllowSender: (email: string, allowed: boolean) => void;
  onConfigured: (configuration: OAuthConfiguration) => void;
  onAddAccount: () => void;
  onReconnect: (account: Account) => void;
  onRemove: (account: Account) => void;
  onSync: () => void;
  onError: (message: string) => void;
};

const SECTIONS = [
  ['accounts', 'Accounts'],
  ['general', 'General'],
  ['signatures', 'Signatures'],
  ['appearance', 'Appearance'],
  ['notifications', 'Notifications'],
  ['agents', 'Agents & CLI'],
  ['sync', 'Sync & desktop'],
  ['about', 'About'],
] as const;

const themes: readonly { value: ThemeMode; label: string; icon: typeof Sun }[] =
  [
    { value: 'light', label: 'Light', icon: Sun },
    { value: 'dark', label: 'Dark', icon: Moon },
    { value: 'system', label: 'Device default', icon: Laptop },
  ];

const ACCENTS = [
  '#0b57d0',
  '#1e8e3e',
  '#d93025',
  '#e37400',
  '#9334e6',
  '#007b83',
  '#5f6368',
];

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      id={`settings-${id}`}
      className="settings-section"
      aria-labelledby={`settings-${id}-title`}
    >
      <h2 id={`settings-${id}-title`}>{title}</h2>
      {children}
    </section>
  );
}

function Row({
  label,
  description,
  children,
}: {
  label: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  const single = isValidElement(children) && children.type === 'select';
  const Element = single ? 'label' : 'div';
  return (
    <Element className="settings-row">
      <span className="settings-row__label">
        <strong>{label}</strong>
        {description && <small>{description}</small>}
      </span>
      <span className="settings-row__control">{children}</span>
    </Element>
  );
}

function Toggle({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label
      className="settings-row settings-row--toggle"
      data-disabled={disabled}
    >
      <span className="settings-row__label">
        <strong>{label}</strong>
        {description && <small>{description}</small>}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="switch"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

function CopyBlock({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code-block">
      <pre aria-label={label}>{text}</pre>
      <button
        type="button"
        className="icon-button icon-button--small"
        aria-label={copied ? 'Copied' : `Copy ${label}`}
        title={copied ? 'Copied' : 'Copy'}
        onClick={() => {
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? <Check size={16} /> : <Copy size={16} />}
      </button>
    </div>
  );
}

/** Lets each account carry its own signature, saved when the field loses focus. */
function SignatureEditor({
  account,
  value,
  onSave,
}: {
  account: Account;
  value: string;
  onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [synced, setSynced] = useState(value);
  if (synced !== value) {
    setSynced(value);
    setDraft(value);
  }
  return (
    <label className="settings-row settings-row--stack">
      <span className="settings-row__label">
        <strong>{account.email}</strong>
        <small>Added below new messages and replies from this account</small>
      </span>
      <textarea
        className="filled-input signature-input"
        rows={3}
        value={draft}
        placeholder="No signature"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => draft !== value && onSave(draft)}
      />
    </label>
  );
}

/** Shows a color while it is being picked and saves it once it is chosen. */
function AccentPicker({
  value,
  onPick,
}: {
  value: string;
  onPick: (color: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const pick = useRef(onPick);
  useEffect(() => {
    pick.current = onPick;
  });
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    // React's onChange is the browser's "input" event, sent all along a drag.
    const preview = () =>
      document.documentElement.style.setProperty('--accent', element.value);
    const save = () => pick.current(element.value);
    element.addEventListener('input', preview);
    element.addEventListener('change', save);
    return () => {
      element.removeEventListener('input', preview);
      element.removeEventListener('change', save);
    };
  }, []);
  useEffect(() => {
    if (input.current) input.current.value = value;
  }, [value]);
  return (
    <input
      ref={input}
      type="color"
      aria-label="Custom accent color"
      defaultValue={value}
    />
  );
}

/** Where the command-line tool stands, in words. */
function cliStatus(cli: CLIInfo | undefined): string {
  if (!cli) return 'Checking…';
  if (!cli.found)
    return 'Not found next to the app. Build it with: wails3 task build:cli';
  if (cli.onPath)
    return `Ready: claymail is on your PATH (${cli.installed ? cli.installPath : cli.path})`;
  if (cli.installed)
    return `Installed at ${cli.installPath}, but that folder isn’t on your PATH. Add it in your shell’s settings, or use the full path.`;
  if (cli.blocked)
    return `${cli.installPath} already exists and wasn’t put there by Clay Mail. Move it away first. The tool itself is at ${cli.path}`;
  if (cli.broken)
    return `The link at ${cli.installPath} points to a file that is gone. Repair it to use ${cli.path}`;
  return `Found at ${cli.path}`;
}

const AGENT_EXAMPLE = `claymail send --to dana@example.com \\
  --subject "Thursday's review" \\
  --body "Hi Dana, ..." \\
  --agent "my-assistant" --note "Following up on the email from Monday"

# Wait for your decision (exit 0 = sent, 3 = rejected)
claymail wait <id>`;

export function SettingsPage({
  section,
  preferences,
  accounts,
  syncState,
  oauthConfiguration,
  version,
  onUpdate,
  allowedSenders,
  onAllowSender,
  onConfigured,
  onAddAccount,
  onReconnect,
  onRemove,
  onSync,
  onError,
}: SettingsPageProps) {
  const [active, setActive] = useState<string>(section ?? 'accounts');
  const [changeClient, setChangeClient] = useState(false);
  const [removing, setRemoving] = useState<Account>();
  const [cli, setCli] = useState<CLIInfo>();
  const [installing, setInstalling] = useState(false);
  const [cache, setCache] = useState<number>();
  const [clearing, setClearing] = useState<'ask' | 'busy'>();
  const configured =
    Boolean(oauthConfiguration.clientId) &&
    oauthConfiguration.clientSecretConfigured;

  useEffect(() => {
    void ipc.cliInfo().then(setCli, () => undefined);
    void ipc.cacheSize().then(setCache, () => undefined);
  }, []);
  useEffect(() => {
    if (section)
      document
        .getElementById(`settings-${section}`)
        ?.scrollIntoView({ block: 'start' });
  }, [section]);

  const muted = new Set(preferences.mutedAccountIds);
  const command = cli?.onPath
    ? 'claymail'
    : cli?.installed
      ? cli.installPath
      : (cli?.path ?? 'claymail');

  return (
    <div className="settings-page">
      <nav className="settings-nav" aria-label="Settings sections">
        {SECTIONS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-current={active === id ? 'true' : undefined}
            onClick={() => {
              setActive(id);
              document
                .getElementById(`settings-${id}`)
                ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      <div
        className="settings-content"
        onScroll={(event) => {
          const top = event.currentTarget.getBoundingClientRect().top;
          let current: string = SECTIONS[0][0];
          for (const [id] of SECTIONS) {
            const element = document.getElementById(`settings-${id}`);
            if (element && element.getBoundingClientRect().top - top < 120)
              current = id;
          }
          if (current !== active) setActive(current);
        }}
      >
        <Section id="accounts" title="Accounts">
          <ul className="account-list">
            {accounts.map((account) => (
              <li key={account.id} className="account-list__item">
                <Avatar
                  account={account}
                  size={40}
                  color={accountColor(accounts, account.id)}
                />
                <span>
                  <strong>{account.displayName || account.email}</strong>
                  <small>{account.email}</small>
                </span>
                {account.needsReauth ? (
                  <button
                    type="button"
                    className="tonal-button tonal-button--warn"
                    onClick={() => onReconnect(account)}
                  >
                    <RefreshCw size={16} /> Reconnect
                  </button>
                ) : (
                  <span className="status-pill">Connected</span>
                )}
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove ${account.email}`}
                  title="Remove account"
                  onClick={() => setRemoving(account)}
                >
                  <Trash2 size={18} />
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="outlined-button settings-add-account"
            disabled={!configured}
            onClick={onAddAccount}
          >
            <UserPlus size={18} /> Add account
          </button>
          {accounts.length > 1 && (
            <Row
              label="Default account"
              description="Used for new messages and by agents that don't pick one"
            >
              <select
                className="filled-select"
                value={preferences.defaultAccountId || accounts[0]?.id}
                onChange={(event) =>
                  onUpdate({ defaultAccountId: event.target.value })
                }
              >
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.email}
                  </option>
                ))}
              </select>
            </Row>
          )}
          <div className="settings-subsection">
            <h3>Google Cloud OAuth client</h3>
            {configured && !changeClient ? (
              <Row label="Client ID" description={oauthConfiguration.clientId}>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setChangeClient(true)}
                >
                  Change
                </button>
              </Row>
            ) : (
              <>
                <ClientSetup
                  configuration={oauthConfiguration}
                  onConfigured={(value) => {
                    onConfigured(value);
                    setChangeClient(false);
                  }}
                />
                <details className="settings-guide">
                  <summary>How to create a client</summary>
                  <SetupSteps />
                </details>
              </>
            )}
          </div>
        </Section>

        <Section id="general" title="General">
          <Row
            label="Undo send"
            description="How long you have to take back a message after pressing Send"
          >
            <select
              className="filled-select"
              value={preferences.undoSendSeconds}
              onChange={(event) =>
                onUpdate({ undoSendSeconds: Number(event.target.value) })
              }
            >
              {[0, 5, 10, 20, 30].map((seconds) => (
                <option key={seconds} value={seconds}>
                  {seconds === 0 ? 'Off' : `${String(seconds)} seconds`}
                </option>
              ))}
            </select>
          </Row>
          <Row label="Reading pane">
            <select
              className="filled-select"
              value={preferences.readingPane}
              onChange={(event) =>
                onUpdate({
                  readingPane: event.target.value as Preferences['readingPane'],
                })
              }
            >
              <option value="right">Right of the list</option>
              <option value="none">Off — open full width</option>
            </select>
          </Row>
          <Toggle
            label="Mark as read when opened"
            checked={preferences.markReadOnOpen}
            onChange={(markReadOnOpen) => onUpdate({ markReadOnOpen })}
          />
          <Toggle
            label="Always show images from the web"
            description="Images can tell senders when you opened their mail. Off: ask, for one mail or for the sender. Never in Spam."
            checked={preferences.loadRemoteImages}
            onChange={(loadRemoteImages) => onUpdate({ loadRemoteImages })}
          />
          <Toggle
            label="Always run scripts in mail"
            description="Scripts run walled off from the app and your accounts, but can contact the web. Off: ask, for one mail or for the sender. Never in Spam."
            checked={preferences.runMailScripts}
            onChange={(runMailScripts) => onUpdate({ runMailScripts })}
          />
          <div className="allowed-senders">
            <h3>Allowed senders</h3>
            <p>
              {allowedSenders.length
                ? 'Images and scripts are on in their mail, as long as Gmail confirms it’s really from them.'
                : 'None yet. Choose “Allow for this sender” in a mail to add one.'}
            </p>
            {allowedSenders.length > 0 && (
              <ul>
                {allowedSenders.map((email) => (
                  <li key={email}>
                    <span>{email}</span>
                    <button
                      type="button"
                      className="text-button"
                      aria-label={`Remove ${email}`}
                      onClick={() => onAllowSender(email, false)}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <Toggle
            label="Keyboard shortcuts"
            description="Press ? to see them all"
            checked={preferences.keyboardShortcuts}
            onChange={(keyboardShortcuts) => onUpdate({ keyboardShortcuts })}
          />
        </Section>

        <Section id="signatures" title="Signatures">
          {accounts.length === 0 && (
            <p className="muted settings-note">
              Add an account to set a signature.
            </p>
          )}
          {accounts.map((account) => (
            <SignatureEditor
              key={account.id}
              account={account}
              value={preferences.signatures[account.id] ?? ''}
              onSave={(value) =>
                onUpdate({
                  signatures: {
                    ...preferences.signatures,
                    [account.id]: value,
                  },
                })
              }
            />
          ))}
        </Section>

        <Section id="appearance" title="Appearance">
          <Row label="Theme">
            <span
              className="segmented segmented--icons"
              role="radiogroup"
              aria-label="Theme"
            >
              {themes.map(({ value, label, icon: Icon }) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={preferences.theme === value}
                  onClick={() => onUpdate({ theme: value })}
                >
                  <Icon size={16} /> {label}
                </button>
              ))}
            </span>
          </Row>
          <Row label="Accent color">
            <span
              className="accent-swatches"
              role="radiogroup"
              aria-label="Accent color"
            >
              {ACCENTS.map((color) => (
                <button
                  key={color}
                  type="button"
                  role="radio"
                  aria-checked={preferences.accentColor.toLowerCase() === color}
                  aria-label={color}
                  style={{ background: color }}
                  onClick={() => onUpdate({ accentColor: color })}
                />
              ))}
              <AccentPicker
                value={
                  /^#[0-9a-f]{6}$/i.test(preferences.accentColor)
                    ? preferences.accentColor
                    : '#0b57d0'
                }
                onPick={(accentColor) => onUpdate({ accentColor })}
              />
            </span>
          </Row>
          <Row label="Density">
            <select
              className="filled-select"
              value={preferences.density}
              onChange={(event) =>
                onUpdate({
                  density: event.target.value as Preferences['density'],
                })
              }
            >
              <option value="comfortable">Comfortable</option>
              <option value="compact">Compact</option>
            </select>
          </Row>
        </Section>

        <Section id="notifications" title="Notifications">
          <Toggle
            label="New mail notifications"
            description="New mail in your inbox appears as a system notification, even when the window is closed. Off also silences agent drafts."
            checked={preferences.notificationsEnabled}
            onChange={(notificationsEnabled) =>
              onUpdate({ notificationsEnabled })
            }
          />
          {accounts.length > 1 &&
            accounts.map((account) => (
              <Toggle
                key={account.id}
                label={account.email}
                description="Notify for this account"
                disabled={!preferences.notificationsEnabled}
                checked={!muted.has(account.id)}
                onChange={(on) => {
                  const next = new Set(muted);
                  if (on) next.delete(account.id);
                  else next.add(account.id);
                  onUpdate({ mutedAccountIds: [...next] });
                }}
              />
            ))}
          <Toggle
            label="Agent drafts"
            description="Notify when an agent puts mail in the approval queue"
            disabled={!preferences.notificationsEnabled}
            checked={preferences.notifyQueue}
            onChange={(notifyQueue) => onUpdate({ notifyQueue })}
          />
        </Section>

        <Section id="agents" title="Agents & CLI">
          <p className="settings-note">
            <Bot size={16} /> Your agents use the <code>claymail</code> command
            to write mail for you. Everything they write waits in the{' '}
            <strong>Approval queue</strong> — nothing is sent until you approve
            it.
          </p>
          <Row label="Command-line tool" description={cliStatus(cli)}>
            {cli?.found && !cli.installed && !cli.onPath && !cli.blocked && (
              <button
                type="button"
                className="outlined-button"
                disabled={installing}
                onClick={() => {
                  setInstalling(true);
                  ipc
                    .installCli()
                    .then(setCli, (reason: unknown) =>
                      onError(
                        errorMessage(reason, 'Could not install the command.'),
                      ),
                    )
                    .finally(() => setInstalling(false));
                }}
              >
                <Terminal size={16} /> {cli.broken ? 'Repair' : 'Add to PATH'}
              </button>
            )}
          </Row>
          <div className="settings-row settings-row--stack">
            <span className="settings-row__label">
              <strong>Tell your agent</strong>
              <small>
                Paste this into your agent's instructions.{' '}
                <code>{command} guide</code> prints the full guide.
              </small>
            </span>
            <CopyBlock
              label="agent instructions"
              text={`To email on my behalf, use the \`${command}\` CLI. Run \`${command} guide\` first. Mail you write is queued for my approval; never assume it was sent until \`${command} wait <id>\` says so. If I reject a draft, read my feedback with \`${command} queue show <id>\` and revise it with \`${command} queue revise <id>\`.`}
            />
          </div>
          <div className="settings-row settings-row--stack">
            <span className="settings-row__label">
              <strong>Example</strong>
            </span>
            <CopyBlock
              label="example command"
              text={AGENT_EXAMPLE.replaceAll('claymail', command)}
            />
          </div>
          <Toggle
            label="Let agents read mail"
            description="Allows claymail list, search and read, so agents can find conversations to reply to. Off: agents can only write."
            checked={preferences.agentReadAccess}
            onChange={(agentReadAccess) => onUpdate({ agentReadAccess })}
          />
          {cli && (
            <Row label="Mail database" description={cli.database}>
              <span />
            </Row>
          )}
        </Section>

        <Section id="sync" title="Sync & desktop">
          <Row
            label="Sync"
            description={
              syncState.status === 'error'
                ? syncState.message
                : relativeSync(syncState)
            }
          >
            <button
              type="button"
              className="outlined-button"
              onClick={onSync}
              disabled={syncState.status === 'syncing'}
            >
              <RefreshCw
                size={16}
                className={syncState.status === 'syncing' ? 'spin' : undefined}
              />{' '}
              Sync now
            </button>
          </Row>
          <Row label="Check Gmail for new mail every">
            <select
              className="filled-select"
              value={preferences.syncIntervalMinutes}
              onChange={(event) =>
                onUpdate({ syncIntervalMinutes: Number(event.target.value) })
              }
            >
              {[1, 2, 5, 10, 15, 30, 60].map((minutes) => (
                <option key={minutes} value={minutes}>
                  {minutes === 60
                    ? '1 hour'
                    : `${String(minutes)} minute${minutes === 1 ? '' : 's'}`}
                </option>
              ))}
            </select>
          </Row>
          <Row
            label="Stored mail"
            description={
              cache === undefined
                ? 'Checking…'
                : `${fileSize(cache)} on this computer. The text of old messages is removed above 500 MB and downloaded again when you open them.`
            }
          >
            <button
              type="button"
              className="outlined-button"
              disabled={!cache || clearing === 'busy'}
              onClick={() => setClearing('ask')}
            >
              <Trash2 size={16} /> Clear
            </button>
          </Row>
          <Toggle
            label="Keep running in the background"
            description="Closing the window keeps sync, notifications and the approval queue going from the system tray"
            checked={preferences.runInBackground}
            onChange={(runInBackground) => onUpdate({ runInBackground })}
          />
          <Toggle
            label="Open at login"
            description="Starts quietly in the tray when you sign in to your computer"
            checked={preferences.autostart}
            onChange={(autostart) => onUpdate({ autostart })}
          />
        </Section>

        <Section id="about" title="About">
          <Row label="Clay Mail" description={`Version ${version}`}>
            <span />
          </Row>
          <p className="muted settings-note">
            Your mail stays on this computer and in your Google account. Sign-in
            tokens are kept in the system keyring.
          </p>
        </Section>
      </div>
      {clearing === 'ask' && (
        <ConfirmDialog
          title="Clear stored mail?"
          message="Removes the text of messages from this computer, not from Gmail. They download again when you open them, so you need to be online to read them."
          confirm="Clear"
          onCancel={() => setClearing(undefined)}
          onConfirm={() => {
            setClearing('busy');
            ipc
              .clearCache()
              .then(() => ipc.cacheSize())
              .then(setCache)
              .catch((reason: unknown) =>
                onError(errorMessage(reason, 'Could not clear stored mail.')),
              )
              .finally(() => setClearing(undefined));
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.email}?`}
          message="Its mail disappears from this app and access is revoked. Nothing is deleted from your Google account. Agent drafts for it are discarded."
          confirm="Remove"
          danger
          onCancel={() => setRemoving(undefined)}
          onConfirm={() => {
            onRemove(removing);
            setRemoving(undefined);
          }}
        />
      )}
    </div>
  );
}
