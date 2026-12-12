import { useEffect, useRef, useState } from 'react';
import {
  ArchiveRestore,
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
} from '../lib/format';
import { fileToBase64 } from '../lib/ipc';
import { htmlToText } from '../lib/text';
import { AgentAvatar } from './Avatar';
import { MessageBody } from './MessageBody';
import { RecipientField } from './RecipientField';
import { RichEditor } from './RichEditor';
import type { QueueTab } from './Sidebar';
import { ConfirmDialog } from './Prompts';

type QueuePageProps = {
  tab: QueueTab;
  selectedId?: string;
  items: readonly QueueItem[];
  loading: boolean;
  accounts: readonly Account[];
  counts: { pending: number; rejected: number };
  dark: boolean;
  shortcuts: boolean;
  onTab: (tab: QueueTab) => void;
  onSelect: (id: string | undefined) => void;
  onApprove: (item: QueueItem) => void;
  onReject: (item: QueueItem, feedback: string) => void;
  onSave: (
    item: QueueItem,
    input: QueueInput,
    then?: 'send' | 'requeue',
  ) => void;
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

/** Edits an agent's draft in place. */
function QueueEditor({
  item,
  accounts,
  onCancel,
  onSave,
}: {
  item: QueueItem;
  accounts: readonly Account[];
  onCancel: () => void;
  onSave: (input: QueueInput, then?: 'send' | 'requeue') => void;
}) {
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
  const isHtml = Boolean(item.bodyHtml.trim());
  const input = (): QueueInput => ({
    accountId,
    to,
    cc,
    bcc,
    subject,
    bodyText: isHtml ? htmlToText(html) : text,
    bodyHtml: isHtml ? html : '',
    attachments,
    agent: item.agent,
    note: item.note,
  });
  const valid =
    to.length + cc.length + bcc.length > 0 &&
    (isHtml ? htmlToText(html).trim() : text.trim());

  return (
    <form
      className="queue-editor"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(input());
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
      <RecipientField label="To" value={to} onChange={setTo} />
      <RecipientField label="Cc" value={cc} onChange={setCc} />
      <RecipientField label="Bcc" value={bcc} onChange={setBcc} />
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
          void Promise.all(
            files.map(async (file) => ({
              name: file.name,
              mimeType: file.type || 'application/octet-stream',
              size: file.size,
              data: await fileToBase64(file),
            })),
          ).then((added) =>
            setAttachments((current) => [...current, ...added]),
          );
        }}
      />
      <footer className="queue-actions">
        <button
          type="button"
          className="filled-button"
          disabled={!valid}
          onClick={() => onSave(input(), 'send')}
        >
          <Send size={16} /> Save & send
        </button>
        {item.status === 'rejected' && (
          <button
            type="button"
            className="outlined-button"
            disabled={!valid}
            onClick={() => onSave(input(), 'requeue')}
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
  ...actions
}: {
  item: QueueItem;
  accounts: readonly Account[];
  dark: boolean;
  editing: boolean;
  onEdit: (editing: boolean) => void;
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
  const open = item.status === 'pending' || item.status === 'rejected';

  return (
    <article className="queue-detail" aria-label={`Draft ${item.subject}`}>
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
          onSave={(input, then) => {
            actions.onSave(item, input, then);
            onEdit(false);
          }}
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
          <div className="queue-preview">
            <MessageBody
              html={item.bodyHtml}
              text={item.bodyText}
              allowImages={false}
              dark={dark}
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
                  <span
                    key={attachment.name + (attachment.path ?? '')}
                    className="attachment-chip attachment-chip--static"
                  >
                    <span className="attachment-chip__icon">
                      <FileText size={20} />
                    </span>
                    <span className="attachment-chip__text">
                      <strong>{attachment.name}</strong>
                      <small>{fileSize(attachment.size ?? 0)}</small>
                    </span>
                  </span>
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
    onTab,
    onSelect,
  } = props;
  const [editing, setEditing] = useState<string>();
  const selected = items.find((item) => item.id === selectedId) ?? items.at(0);
  const shown = selected?.id;
  const latest = useRef({ items, selected, editing, props });
  useEffect(() => {
    latest.current = { items, selected, editing, props };
  });

  // Keyboard: j/k move, a approve, e edit, r reject (pending only).
  useEffect(() => {
    if (!shortcuts) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], .composer, [role="dialog"]',
        )
      )
        return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const {
        items: list,
        selected: current,
        editing: isEditing,
        props: p,
      } = latest.current;
      if (isEditing) return;
      const index = current ? list.indexOf(current) : -1;
      if (event.key === 'j' && index < list.length - 1)
        p.onSelect(list[index + 1].id);
      else if (event.key === 'k' && index > 0) p.onSelect(list[index - 1].id);
      else if (event.key === 'a' && current?.status === 'pending')
        p.onApprove(current);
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
                onClick={() => {
                  setEditing(undefined);
                  onTab(id);
                }}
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
      <div className="queue-layout">
        <ul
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
              onClick={() => {
                setEditing(undefined);
                onSelect(item.id);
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
        <div className="queue-detail-pane">
          {selected ? (
            <QueueDetail
              key={selected.id}
              item={selected}
              accounts={accounts}
              dark={dark}
              editing={editing === selected.id}
              onEdit={(on) => setEditing(on ? selected.id : undefined)}
              onApprove={props.onApprove}
              onReject={props.onReject}
              onSave={props.onSave}
              onRequeue={props.onRequeue}
              onDiscard={props.onDiscard}
              onRestore={props.onRestore}
              onDelete={props.onDelete}
              onOpenThread={props.onOpenThread}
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
