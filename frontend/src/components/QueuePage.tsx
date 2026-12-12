import { useEffect, useRef, useState } from 'react';
import {
  ArchiveRestore,
  ArrowLeft,
  Bot,
  Check,
  CircleAlert,
  Clock,
  ExternalLink,
  FileText,
  MessageSquareWarning,
  Paperclip,
  Pencil,
  RotateCcw,
  Send,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type {
  Account,
  AttachmentInput,
  QueueItem,
  QueueInput,
} from '../domain';
import {
  displayName,
  fileSize,
  listDate,
  parseAddress,
  relative,
  splitAddresses,
} from '../lib/format';
import { readFiles } from '../lib/attachments';
import { forwardKey, keyTaken } from '../lib/keys';
import { htmlToText } from '../lib/text';
import { AgentAvatar } from './Avatar';
import { MessageBody } from './MessageBody';
import { RecipientField } from './RecipientField';
import { RichEditor } from './RichEditor';
import type { QueueTab } from './Sidebar';
import { ConfirmDialog } from './Prompts';
import { hasOpenLayer } from './ui/layers';

/** How long a draft must be on screen before A or a click approves it. */
const LOOK_FIRST = 700;

type QueuePageProps = {
  tab: QueueTab;
  selectedId?: string;
  items: readonly QueueItem[];
  loading: boolean;
  accounts: readonly Account[];
  counts: { pending: number; rejected: number };
  dark: boolean;
  shortcuts: boolean;
  /** Too narrow for the list and a draft side by side: show one of them. */
  narrow?: boolean;
  onTab: (tab: QueueTab) => void;
  onSelect: (id: string | undefined) => void;
  onApprove: (item: QueueItem) => void;
  onReject: (item: QueueItem, feedback: string) => void;
  /** Saves edits to the given revision. Resolves to whether that worked. */
  onSave: (
    item: QueueItem,
    revision: number,
    input: QueueInput,
    then?: 'send' | 'requeue',
  ) => Promise<boolean>;
  /** Tells whether an edit would be lost by leaving the draft. */
  onUnsaved: (unsaved: boolean) => void;
  onOpenAttachment: (item: QueueItem, attachment: AttachmentInput) => void;
  onError: (message: string) => void;
  onRequeue: (item: QueueItem) => void;
  onDiscard: (item: QueueItem) => void;
  onRestore: (item: QueueItem) => void;
  onDelete: (item: QueueItem) => void;
  onOpenThread: (item: QueueItem) => void;
  onLink: (url: string) => void;
};

const TABS: { id: QueueTab; label: string }[] = [
  { id: 'pending', label: 'Awaiting approval' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'history', label: 'History' },
];

const STATUS_TEXT: Record<QueueItem['status'], string> = {
  pending: 'Awaiting approval',
  rejected: 'Rejected',
  sending: 'Sending…',
  sent: 'Sent',
  discarded: 'Discarded',
};

function names(list: readonly string[]) {
  return list.map((v) => displayName(parseAddress(v))).join(', ');
}

function EmptyQueue({ tab }: { tab: QueueTab }) {
  const text =
    tab === 'pending'
      ? 'Nothing waiting. When your agents write mail with the claymail CLI, it lands here for you to approve.'
      : tab === 'rejected'
        ? 'No rejected drafts. Drafts you reject wait here so you can fix them, send them anyway or discard them.'
        : 'Sent and discarded drafts show up here.';
  return (
    <div className="empty-state">
      <Bot size={44} strokeWidth={1.3} />
      <p>{text}</p>
    </div>
  );
}

/** Whether two versions of a message differ in more than layout. */
function textDiffers(html: string, text: string): boolean {
  const words = (value: string) =>
    value
      .toLowerCase()
      // Text versions spell out links and mark up emphasis in their own way.
      .replace(/https?:\/\/\S+/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, '');
  return words(htmlToText(html)) !== words(text);
}

/** Edits an agent's draft in place. */
function QueueEditor({
  item,
  accounts,
  onCancel,
  onSave,
  onUnsaved,
  onError,
}: {
  item: QueueItem;
  accounts: readonly Account[];
  onCancel: () => void;
  onSave: (
    revision: number,
    input: QueueInput,
    then?: 'send' | 'requeue',
  ) => Promise<boolean>;
  onUnsaved: (unsaved: boolean) => void;
  onError: (message: string) => void;
}) {
  // What these edits are based on, even when the agent revises the draft.
  const [revision] = useState(item.revision);
  const [saving, setSaving] = useState(false);
  const [typed, setTyped] = useState({ to: '', cc: '', bcc: '' });
  const [accountId, setAccountId] = useState(item.accountId);
  const [to, setTo] = useState<string[]>([...item.to]);
  const [cc, setCc] = useState<string[]>([...item.cc]);
  const [bcc, setBcc] = useState<string[]>([...item.bcc]);
  const [subject, setSubject] = useState(item.subject);
  const [text, setText] = useState(item.bodyText);
  const [html, setHtml] = useState(item.bodyHtml);
  const [attachments, setAttachments] = useState<AttachmentInput[]>([
    ...item.attachments,
  ]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [isHtml] = useState(Boolean(item.bodyHtml.trim()));
  const all = {
    to: [...to, ...splitAddresses(typed.to)],
    cc: [...cc, ...splitAddresses(typed.cc)],
    bcc: [...bcc, ...splitAddresses(typed.bcc)],
  };
  const first = useRef('');
  const state = JSON.stringify([
    accountId,
    all,
    subject,
    isHtml ? html : text,
    attachments.map((a) => [a.name, a.size, a.path]),
  ]);
  const changed = useRef(onUnsaved);
  useEffect(() => {
    changed.current = onUnsaved;
  });
  useEffect(() => {
    first.current ||= state;
    changed.current(first.current !== state);
  }, [state]);
  useEffect(() => () => changed.current(false), []);
  const save = (then?: 'send' | 'requeue') => {
    setSaving(true);
    void onSave(revision, input(), then).finally(() => setSaving(false));
  };
  const input = (): QueueInput => ({
    accountId,
    ...all,
    subject,
    bodyText: isHtml ? htmlToText(html) : text,
    bodyHtml: isHtml ? html : '',
    attachments,
    agent: item.agent,
    note: item.note,
  });
  const valid =
    !saving &&
    all.to.length + all.cc.length + all.bcc.length > 0 &&
    (isHtml ? htmlToText(html).trim() : text.trim());

  return (
    <form
      className="queue-editor"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      {accounts.length > 1 && (
        <label className="composer__from">
          <span>From</span>
          <select
            className="plain-select"
            value={accountId}
            onChange={(event) => setAccountId(event.target.value)}
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.email}
              </option>
            ))}
          </select>
        </label>
      )}
      <RecipientField
        label="To"
        value={to}
        text={typed.to}
        onChange={(value, entered) => {
          setTo(value);
          setTyped((t) => ({ ...t, to: entered }));
        }}
      />
      <RecipientField
        label="Cc"
        value={cc}
        text={typed.cc}
        onChange={(value, entered) => {
          setCc(value);
          setTyped((t) => ({ ...t, cc: entered }));
        }}
      />
      <RecipientField
        label="Bcc"
        value={bcc}
        text={typed.bcc}
        onChange={(value, entered) => {
          setBcc(value);
          setTyped((t) => ({ ...t, bcc: entered }));
        }}
      />
      <input
        className="composer__subject"
        aria-label="Subject"
        placeholder="Subject"
        value={subject}
        onChange={(event) => setSubject(event.target.value)}
      />
      {isHtml ? (
        <RichEditor
          label="Message body"
          initialHtml={item.bodyHtml}
          showToolbar
          onChange={setHtml}
        />
      ) : (
        <textarea
          className="queue-editor__text"
          aria-label="Message body"
          value={text}
          rows={14}
          onChange={(event) => setText(event.target.value)}
        />
      )}
      <ul className="composer__attachments">
        {attachments.map((attachment, index) => (
          <li key={`${attachment.name}-${String(index)}`}>
            <Paperclip size={14} />
            <span>{attachment.name}</span>
            <small>{fileSize(attachment.size ?? 0)}</small>
            <button
              type="button"
              aria-label={`Remove ${attachment.name}`}
              onClick={() =>
                setAttachments(attachments.filter((_, i) => i !== index))
              }
            >
              <X size={14} />
            </button>
          </li>
        ))}
      </ul>
      <input
        ref={fileInput}
        type="file"
        multiple
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          void readFiles(files, attachments).then(({ added, error }) => {
            if (error) onError(error);
            setAttachments((current) => [...current, ...added]);
          });
        }}
      />
      <footer className="queue-actions">
        <button
          type="button"
          className="filled-button"
          disabled={!valid}
          onClick={() => save('send')}
        >
          <Send size={16} /> Save & send
        </button>
        {item.status === 'rejected' && (
          <button
            type="button"
            className="outlined-button"
            disabled={!valid}
            onClick={() => save('requeue')}
          >
            <RotateCcw size={16} /> Save & return to queue
          </button>
        )}
        <button type="submit" className="outlined-button" disabled={!valid}>
          Save changes
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => fileInput.current?.click()}
        >
          <Paperclip size={16} /> Attach
        </button>
        <span className="list-toolbar__spacer" />
        <button type="button" className="text-button" onClick={onCancel}>
          Cancel
        </button>
      </footer>
    </form>
  );
}

function QueueDetail({
  item,
  accounts,
  dark,
  editing,
  onEdit,
  onBack,
  ...actions
}: {
  item: QueueItem;
  accounts: readonly Account[];
  dark: boolean;
  editing: boolean;
  onEdit: (editing: boolean) => void;
  /** Set when the list is hidden. */
  onBack?: () => void;
} & Pick<
  QueuePageProps,
  | 'onApprove'
  | 'onReject'
  | 'onSave'
  | 'onRequeue'
  | 'onDiscard'
  | 'onRestore'
  | 'onDelete'
  | 'onOpenThread'
  | 'onOpenAttachment'
  | 'onUnsaved'
  | 'onError'
  | 'onLink'
>) {
  const [rejecting, setRejecting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const feedbackRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (rejecting) feedbackRef.current?.focus();
  }, [rejecting]);
  const account = accounts.find((a) => a.id === item.accountId);
  const [plain, setPlain] = useState(false);
  const both = Boolean(item.bodyHtml.trim() && item.bodyText.trim());
  const differs = both && textDiffers(item.bodyHtml, item.bodyText);
  // Says so when the agent changes the draft under the reader's eyes.
  const [revision, setRevision] = useState(item.revision);
  const open = item.status === 'pending' || item.status === 'rejected';

  return (
    <article className="queue-detail" aria-label={`Draft ${item.subject}`}>
      {onBack && (
        <button
          type="button"
          className="text-button queue-detail__back"
          onClick={onBack}
        >
          <ArrowLeft size={18} /> Back to the list
        </button>
      )}
      <header className="queue-detail__header">
        <AgentAvatar size={44} />
        <div>
          <h2>{item.subject || '(no subject)'}</h2>
          <p className="muted">
            <strong>{item.agent || 'An agent'}</strong> wrote this to send from{' '}
            <strong>{account?.email ?? item.fromEmail}</strong> ·{' '}
            {relative(new Date(item.createdAt))}
            {item.revision > 1 && (
              <span className="revision-pill">Revision {item.revision}</span>
            )}
          </p>
        </div>
        <span className="status-badge" data-status={item.status}>
          {STATUS_TEXT[item.status]}
        </span>
      </header>

      {revision !== item.revision && !editing && (
        <div className="callout callout--feedback" role="alert">
          <CircleAlert size={18} />
          <div>
            <strong>The agent just changed this draft</strong>
            <p>You’re now looking at the new version.</p>
          </div>
          <button
            type="button"
            className="text-button"
            onClick={() => setRevision(item.revision)}
          >
            OK
          </button>
        </div>
      )}
      {item.note && (
        <div className="callout callout--agent">
          <Bot size={18} />
          <div>
            <strong>Why the agent wrote it</strong>
            <p>{item.note}</p>
          </div>
        </div>
      )}
      {item.feedback && (
        <div className="callout callout--feedback">
          <MessageSquareWarning size={18} />
          <div>
            <strong>
              {item.status === 'pending'
                ? 'Your earlier feedback'
                : 'Your feedback'}
            </strong>
            <p>{item.feedback}</p>
            {item.status === 'rejected' && (
              <small>
                The agent can read this with{' '}
                <code>claymail queue show {item.id}</code> and revise the draft.
              </small>
            )}
          </div>
        </div>
      )}
      {item.error && (
        <div className="callout callout--error" role="alert">
          <CircleAlert size={18} />
          <div>
            <strong>Gmail didn’t send this</strong>
            <p>{item.error}</p>
          </div>
        </div>
      )}

      {editing ? (
        <QueueEditor
          item={item}
          accounts={accounts}
          onCancel={() => onEdit(false)}
          onSave={async (edited, input, then) => {
            const saved = await actions.onSave(item, edited, input, then);
            if (saved) {
              setRevision(edited + 1);
              onEdit(false);
            }
            return saved;
          }}
          onUnsaved={actions.onUnsaved}
          onError={actions.onError}
        />
      ) : (
        <>
          <dl className="queue-meta">
            <dt>From</dt>
            <dd>
              {account
                ? `${account.displayName} <${account.email}>`
                : item.fromEmail}
            </dd>
            <dt>To</dt>
            <dd>{item.to.join(', ')}</dd>
            {item.cc.length > 0 && (
              <>
                <dt>Cc</dt>
                <dd>{item.cc.join(', ')}</dd>
              </>
            )}
            {item.bcc.length > 0 && (
              <>
                <dt>Bcc</dt>
                <dd>{item.bcc.join(', ')}</dd>
              </>
            )}
            {item.threadId && (
              <>
                <dt>Thread</dt>
                <dd>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => actions.onOpenThread(item)}
                  >
                    Reply in an existing conversation <ExternalLink size={13} />
                  </button>
                </dd>
              </>
            )}
          </dl>
          {differs && (
            <div className="callout callout--feedback">
              <CircleAlert size={18} />
              <div>
                <strong>The plain-text version says something else</strong>
                <p>
                  Some recipients read that version. Look at both before you
                  approve.
                </p>
              </div>
            </div>
          )}
          {both && (
            <span
              className="segmented"
              role="radiogroup"
              aria-label="Version of the message"
            >
              <button
                type="button"
                role="radio"
                aria-checked={!plain}
                onClick={() => setPlain(false)}
              >
                Formatted
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={plain}
                onClick={() => setPlain(true)}
              >
                Plain text
              </button>
            </span>
          )}
          <div className="queue-preview">
            <MessageBody
              html={plain ? undefined : item.bodyHtml}
              text={item.bodyText}
              allowImages={false}
              dark={dark}
              onKey={(key, repeat) => {
                // Approving takes a key or click outside the draft's text.
                if (key !== 'a') forwardKey(key, repeat);
              }}
              onLink={actions.onLink}
            />
          </div>
          {item.attachments.length > 0 && (
            <div className="attachments">
              <h4>
                {item.attachments.length} attachment
                {item.attachments.length === 1 ? '' : 's'}
              </h4>
              <div className="attachments__grid">
                {item.attachments.map((attachment) => (
                  <button
                    key={attachment.name + (attachment.path ?? '')}
                    type="button"
                    className="attachment-chip"
                    title={`Open ${attachment.name}`}
                    onClick={() => actions.onOpenAttachment(item, attachment)}
                  >
                    <span className="attachment-chip__icon">
                      <FileText size={20} />
                    </span>
                    <span className="attachment-chip__text">
                      <strong>{attachment.name}</strong>
                      <small>{fileSize(attachment.size ?? 0)}</small>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {rejecting ? (
            <form
              className="reject-form"
              onSubmit={(event) => {
                event.preventDefault();
                actions.onReject(item, feedback);
                setRejecting(false);
                setFeedback('');
              }}
            >
              <label>
                <strong>Why are you rejecting it?</strong>
                <small>
                  Optional. Your agent sees this and can revise the draft.
                </small>
                <textarea
                  ref={feedbackRef}
                  className="filled-input"
                  rows={3}
                  value={feedback}
                  placeholder="e.g. Too formal — and mention the docs team by name"
                  onChange={(event) => setFeedback(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.stopPropagation();
                      setRejecting(false);
                    }
                    if (
                      event.key === 'Enter' &&
                      (event.ctrlKey || event.metaKey)
                    )
                      event.currentTarget.form?.requestSubmit();
                  }}
                />
              </label>
              <footer className="queue-actions">
                <button
                  type="submit"
                  className="filled-button filled-button--danger"
                >
                  <X size={16} /> Reject
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setRejecting(false)}
                >
                  Cancel
                </button>
              </footer>
            </form>
          ) : (
            <footer className="queue-actions">
              {item.status === 'pending' && (
                <>
                  <button
                    type="button"
                    className="filled-button"
                    onClick={() => actions.onApprove(item)}
                    title="Approve and send (a)"
                  >
                    <Check size={16} /> Approve & send
                  </button>
                  <button
                    type="button"
                    className="outlined-button"
                    onClick={() => onEdit(true)}
                    title="Edit (e)"
                  >
                    <Pencil size={16} /> Edit
                  </button>
                  <button
                    type="button"
                    className="outlined-button outlined-button--danger"
                    onClick={() => setRejecting(true)}
                    title="Reject (r)"
                  >
                    <X size={16} /> Reject
                  </button>
                </>
              )}
              {item.status === 'rejected' && (
                <>
                  <button
                    type="button"
                    className="filled-button"
                    onClick={() => onEdit(true)}
                    title="Edit (e)"
                  >
                    <Pencil size={16} /> Edit
                  </button>
                  <button
                    type="button"
                    className="outlined-button"
                    onClick={() => actions.onApprove(item)}
                  >
                    <Send size={16} /> Send as is
                  </button>
                  <button
                    type="button"
                    className="outlined-button"
                    onClick={() => actions.onRequeue(item)}
                  >
                    <RotateCcw size={16} /> Return to queue
                  </button>
                </>
              )}
              {open && (
                <>
                  <span className="list-toolbar__spacer" />
                  <button
                    type="button"
                    className="text-button"
                    data-danger="true"
                    onClick={() => actions.onDiscard(item)}
                  >
                    <Trash2 size={16} /> Discard
                  </button>
                </>
              )}
              {item.status === 'sent' && Boolean(item.threadId) && (
                <button
                  type="button"
                  className="outlined-button"
                  onClick={() => actions.onOpenThread(item)}
                >
                  <ExternalLink size={16} /> Open conversation
                </button>
              )}
              {item.status === 'discarded' && (
                <button
                  type="button"
                  className="outlined-button"
                  onClick={() => actions.onRestore(item)}
                >
                  <ArchiveRestore size={16} /> Restore to Rejected
                </button>
              )}
              {(item.status === 'sent' || item.status === 'discarded') && (
                <button
                  type="button"
                  className="text-button"
                  data-danger="true"
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 size={16} /> Remove from history
                </button>
              )}
            </footer>
          )}
        </>
      )}
      {confirmDelete && (
        <ConfirmDialog
          title="Remove from history?"
          message="This only removes the record here. Sent mail stays in your Sent folder."
          confirm="Remove"
          danger
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false);
            actions.onDelete(item);
          }}
        />
      )}
    </article>
  );
}

export function QueuePage(props: QueuePageProps) {
  const {
    tab,
    selectedId,
    items,
    loading,
    accounts,
    counts,
    dark,
    shortcuts,
    narrow = false,
    onTab,
    onSelect,
  } = props;
  const [editing, setEditing] = useState<string>();
  // Without a choice the first draft shows, and stays when others come in.
  const [held, setHeld] = useState<string>();
  const selected =
    items.find((item) => item.id === selectedId) ??
    (narrow
      ? undefined
      : (items.find((item) => item.id === held) ?? items.at(0)));
  const shown = selected?.id;
  if (held !== shown) setHeld(shown);
  if (editing && editing !== shown) setEditing(undefined);

  // A draft that just took the place of another, or of an older version of
  // itself, can't be approved by a key or click meant for that one.
  const version = selected && `${selected.id}/${String(selected.revision)}`;
  const since = useRef<{ version?: string; at: number }>({ at: 0 });
  useEffect(() => {
    if (since.current.version === version) return;
    const changed = since.current.version !== undefined;
    since.current = { version, at: changed ? Date.now() : 0 };
  }, [version]);
  const approve = (item: QueueItem) => {
    if (Date.now() - since.current.at >= LOOK_FIRST) props.onApprove(item);
  };

  const latest = useRef({ items, selected, editing, props, approve });
  useEffect(() => {
    latest.current = { items, selected, editing, props, approve };
  });
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const row = list.current?.querySelector<HTMLElement>(
      '[aria-selected="true"]',
    );
    if (!row) return;
    if (document.documentElement.dataset.nav === 'keys')
      row.scrollIntoView({ block: 'nearest' });
    if (list.current?.contains(document.activeElement))
      row.focus({ preventScroll: true });
  }, [shown]);

  // Keyboard: j/k move, a approve, e edit, r reject (pending only).
  useEffect(() => {
    if (!shortcuts) return;
    const onKey = (event: KeyboardEvent) => {
      if (keyTaken(event) || hasOpenLayer()) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const {
        items: rows,
        selected: current,
        editing: isEditing,
        props: p,
        approve: approveItem,
      } = latest.current;
      if (isEditing) return;
      const index = current ? rows.indexOf(current) : -1;
      const move = (to: number) => {
        document.documentElement.dataset.nav = 'keys';
        p.onSelect(rows[to].id);
      };
      if (event.key === 'j' && index < rows.length - 1) move(index + 1);
      else if (event.key === 'k' && index > 0) move(index - 1);
      else if (event.key === 'a' && current?.status === 'pending') {
        // Holding the key must not approve the drafts that follow.
        if (!event.repeat) approveItem(current);
      } else if (
        (event.key === 'u' || event.key === 'Escape') &&
        p.narrow &&
        current
      )
        p.onSelect(undefined);
      else if (
        event.key === 'e' &&
        current &&
        (current.status === 'pending' || current.status === 'rejected')
      )
        setEditing(current.id);
      else if (event.key === 'r' && current?.status === 'pending') {
        document
          .querySelector<HTMLButtonElement>(
            '.queue-actions .outlined-button--danger',
          )
          ?.click();
      } else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shortcuts]);

  return (
    <div className="queue-page">
      <header className="queue-page__header">
        <div className="queue-page__title">
          <Bot size={22} />
          <h1>Approval queue</h1>
        </div>
        <p className="muted">
          Mail your agents wrote with <code>claymail</code>. Nothing is sent
          until you approve it.
        </p>
        <div className="queue-tabs" role="tablist" aria-label="Queue piles">
          {TABS.map(({ id, label }) => {
            const count =
              id === 'pending'
                ? counts.pending
                : id === 'rejected'
                  ? counts.rejected
                  : 0;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => onTab(id)}
              >
                {id === 'pending' ? (
                  <Clock size={16} />
                ) : id === 'rejected' ? (
                  <Undo2 size={16} />
                ) : (
                  <Check size={16} />
                )}
                {label}
                {count > 0 && (
                  <span className="queue-tabs__count">{count}</span>
                )}
              </button>
            );
          })}
        </div>
      </header>
      {loading && <div className="loading-bar loading-bar--top" />}
      <div className="queue-layout" data-narrow={narrow}>
        <ul
          ref={list}
          hidden={narrow && selected !== undefined}
          className="queue-list"
          role="listbox"
          aria-label={TABS.find((t) => t.id === tab)?.label}
        >
          {items.length === 0 && !loading && <EmptyQueue tab={tab} />}
          {items.map((item) => (
            <li
              key={item.id}
              role="option"
              aria-selected={item.id === shown}
              className="queue-row"
              data-status={item.status}
              tabIndex={item.id === (shown ?? items[0].id) ? 0 : -1}
              onClick={() => onSelect(item.id)}
              onKeyDown={(event) => {
                if (event.ctrlKey || event.metaKey || event.altKey) return;
                const step =
                  event.key === 'ArrowDown'
                    ? 1
                    : event.key === 'ArrowUp'
                      ? -1
                      : 0;
                if (event.key === 'Enter' || event.key === ' ')
                  onSelect(item.id);
                else if (step && narrow) {
                  const row =
                    step > 0
                      ? event.currentTarget.nextElementSibling
                      : event.currentTarget.previousElementSibling;
                  (row as HTMLElement | null)?.focus();
                } else if (step) {
                  const next = items[items.indexOf(item) + step] as
                    QueueItem | undefined;
                  document.documentElement.dataset.nav = 'keys';
                  if (next) onSelect(next.id);
                } else return;
                event.preventDefault();
              }}
            >
              <div className="queue-row__top">
                <span className="queue-row__agent">
                  <Bot size={14} /> {item.agent || 'agent'}
                </span>
                {tab === 'history' && (
                  <span
                    className="status-badge status-badge--small"
                    data-status={item.status}
                  >
                    {STATUS_TEXT[item.status]}
                  </span>
                )}
                <time dateTime={item.updatedAt}>
                  {listDate(item.updatedAt)}
                </time>
              </div>
              <div className="queue-row__to">To: {names(item.to) || '—'}</div>
              <div className="queue-row__subject">
                {item.subject || '(no subject)'}
              </div>
              <div className="queue-row__snippet">
                {item.status === 'rejected' && item.feedback
                  ? `“${item.feedback}”`
                  : (item.bodyText || htmlToText(item.bodyHtml)).slice(0, 140)}
              </div>
              {(item.attachments.length > 0 ||
                item.revision > 1 ||
                item.error) && (
                <div className="queue-row__flags">
                  {item.attachments.length > 0 && (
                    <span>
                      <Paperclip size={12} /> {item.attachments.length}
                    </span>
                  )}
                  {item.revision > 1 && <span>Revised</span>}
                  {item.error && (
                    <span className="queue-row__error">Send failed</span>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
        <div
          className="queue-detail-pane"
          hidden={narrow && selected === undefined}
        >
          {selected ? (
            <QueueDetail
              key={selected.id}
              item={selected}
              accounts={accounts}
              dark={dark}
              editing={editing === selected.id}
              onEdit={(on) => setEditing(on ? selected.id : undefined)}
              onBack={narrow ? () => onSelect(undefined) : undefined}
              onApprove={approve}
              onReject={props.onReject}
              onSave={props.onSave}
              onRequeue={props.onRequeue}
              onDiscard={props.onDiscard}
              onRestore={props.onRestore}
              onDelete={props.onDelete}
              onOpenThread={props.onOpenThread}
              onOpenAttachment={props.onOpenAttachment}
              onUnsaved={props.onUnsaved}
              onError={props.onError}
              onLink={props.onLink}
            />
          ) : (
            !loading && <EmptyQueue tab={tab} />
          )}
        </div>
      </div>
    </div>
  );
}
