import { useEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  Maximize2,
  Minimize2,
  Minus,
  Paperclip,
  Send,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type { Account } from '../domain';
import { readFiles } from '../lib/attachments';
import {
  changeAccount,
  commitTyped,
  mentionsAttachment,
  recipientsOf,
  type ComposeDraft,
} from '../lib/compose';
import { fileSize, isEmail } from '../lib/format';
import { htmlToText } from '../lib/text';
import { ConfirmDialog } from './Prompts';
import { RecipientField } from './RecipientField';
import { RichEditor } from './RichEditor';

type ComposerProps = {
  draft: ComposeDraft;
  accounts: readonly Account[];
  signatures: Readonly<Record<string, string>>;
  saving: boolean;
  /** Being sent, or saved to close: can't be changed until that is done. */
  busy?: 'sending' | 'closing';
  savedAt?: number;
  onChange: (draft: ComposeDraft) => void;
  onSend: (draft: ComposeDraft) => void;
  onClose: (draft: ComposeDraft) => void;
  onDiscard: (draft: ComposeDraft) => void;
  onMinimize: (draft: ComposeDraft, minimized: boolean) => void;
  onError: (message: string) => void;
  /** Set for a reply drawn inside its conversation: moves it to a window. */
  onPopOut?: (draft: ComposeDraft) => void;
};

const TITLES: Record<ComposeDraft['mode'], string> = {
  new: 'New message',
  reply: 'Reply',
  all: 'Reply all',
  forward: 'Forward',
  draft: 'Draft',
};

/** Gmail's floating compose window, docked bottom-right. */
export function Composer({
  draft,
  accounts,
  signatures,
  saving,
  busy,
  savedAt,
  onChange,
  onSend,
  onClose,
  onDiscard,
  onMinimize,
  onError,
  onPopOut,
}: ComposerProps) {
  const inline = Boolean(onPopOut);
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    // An inline reply opens below the conversation, often off screen.
    if (inline)
      section.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [inline]);
  const minimized = !inline && draft.minimized === true;
  const [maximized, setMaximized] = useState(false);
  const [showCc, setShowCc] = useState(recipientsOf(draft, 'cc').length > 0);
  const [showBcc, setShowBcc] = useState(recipientsOf(draft, 'bcc').length > 0);
  // The editor is seeded once; another account brings another signature.
  const [firstAccount] = useState(draft.accountId);
  const [asking, setAsking] = useState<string>();
  const [toolbar, setToolbar] = useState(true);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const latest = useRef(draft);
  useEffect(() => {
    latest.current = draft;
  });
  const update = (patch: Partial<ComposeDraft>) =>
    onChange({ ...latest.current, ...patch });

  const setRecipients = (
    kind: 'to' | 'cc' | 'bcc',
    value: string[],
    text: string,
  ) =>
    update({ [kind]: value, typed: { ...latest.current.typed, [kind]: text } });

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const { added, error } = await readFiles(
      Array.from(files),
      latest.current.attachments,
    );
    if (error) onError(error);
    if (added.length)
      update({ attachments: [...latest.current.attachments, ...added] });
  };

  const trySend = () => {
    const ready = commitTyped(latest.current);
    const recipients = [...ready.to, ...ready.cc, ...ready.bcc];
    const invalid = recipients.filter((r) => !isEmail(r));
    const missing = [
      ...(ready.subject.trim() ? [] : ['It has no subject.']),
      ...(ready.attachments.length === 0 && mentionsAttachment(ready)
        ? ['It mentions an attachment, but nothing is attached.']
        : []),
    ];
    if (invalid.length)
      onError(
        `Check the address${invalid.length > 1 ? 'es' : ''}: ${invalid.join(', ')}`,
      );
    else if (!recipients.length) onError('Add at least one recipient.');
    else if (
      !ready.subject.trim() &&
      !htmlToText(ready.html).trim() &&
      !ready.attachments.length
    )
      onError('The message is empty.');
    else if (missing.length) setAsking(missing.join(' '));
    else onSend(ready);
  };
  const title = draft.subject.trim() || TITLES[draft.mode];

  return (
    <section
      ref={section}
      className={inline ? 'composer composer--inline' : 'composer'}
      data-minimized={minimized}
      data-maximized={maximized}
      data-dragging={dragging}
      aria-label={title}
      aria-busy={busy !== undefined}
      inert={busy !== undefined}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node))
          setDragging(false);
      }}
      onDrop={(event) => {
        setDragging(false);
        // Dragged text goes where it is dropped.
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        void addFiles(event.dataTransfer.files);
      }}
      onKeyDown={(event) => {
        // Dialogs opened from here report their keys here too.
        if (!event.currentTarget.contains(event.target as Node)) return;
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          if (!event.repeat) trySend();
        } else if (event.key === 'Escape' && !event.defaultPrevented) {
          event.stopPropagation();
          onClose(latest.current);
        }
      }}
    >
      <header
        className="composer__header"
        onClick={() => minimized && onMinimize(draft, false)}
      >
        <strong>{title}</strong>
        <span className="composer__status">
          {busy === 'sending'
            ? 'Sending…'
            : saving || busy
              ? 'Saving…'
              : savedAt
                ? 'Draft saved'
                : ''}
        </span>
        {onPopOut ? (
          <button
            type="button"
            aria-label="Pop out"
            title="Pop out"
            onClick={() => onPopOut(latest.current)}
          >
            <ExternalLink size={15} />
          </button>
        ) : (
          <>
            <button
              type="button"
              aria-label={minimized ? 'Expand' : 'Minimize'}
              title={minimized ? 'Expand' : 'Minimize'}
              onClick={(event) => {
                event.stopPropagation();
                onMinimize(draft, !minimized);
                setMaximized(false);
              }}
            >
              <Minus size={16} />
            </button>
            <button
              type="button"
              aria-label={maximized ? 'Exit full screen' : 'Full screen'}
              title={maximized ? 'Exit full screen' : 'Full screen'}
              onClick={(event) => {
                event.stopPropagation();
                setMaximized(!maximized);
                onMinimize(draft, false);
              }}
            >
              {maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
          </>
        )}
        <button
          type="button"
          aria-label="Save and close"
          title="Save & close"
          onClick={(event) => {
            event.stopPropagation();
            onClose(latest.current);
          }}
        >
          <X size={16} />
        </button>
      </header>
      {!minimized && (
        <div className="composer__body">
          {accounts.length > 1 && (
            <label className="composer__from">
              <span>From</span>
              <select
                className="plain-select"
                value={draft.accountId}
                onChange={(event) =>
                  onChange(
                    changeAccount(
                      latest.current,
                      event.target.value,
                      signatures,
                    ),
                  )
                }
              >
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.displayName
                      ? `${account.displayName} <${account.email}>`
                      : account.email}
                  </option>
                ))}
              </select>
            </label>
          )}
          <RecipientField
            label="To"
            value={draft.to}
            text={draft.typed?.to ?? ''}
            autoFocus={
              draft.mode === 'forward' ||
              (draft.mode === 'new' && draft.to.length === 0)
            }
            onChange={(value, text) => setRecipients('to', value, text)}
            trailing={
              <span className="recipient-field__toggles">
                {!showCc && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setShowCc(true)}
                  >
                    Cc
                  </button>
                )}
                {!showBcc && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setShowBcc(true)}
                  >
                    Bcc
                  </button>
                )}
              </span>
            }
          />
          {showCc && (
            <RecipientField
              label="Cc"
              value={draft.cc}
              text={draft.typed?.cc ?? ''}
              onChange={(value, text) => setRecipients('cc', value, text)}
            />
          )}
          {showBcc && (
            <RecipientField
              label="Bcc"
              value={draft.bcc}
              text={draft.typed?.bcc ?? ''}
              onChange={(value, text) => setRecipients('bcc', value, text)}
            />
          )}
          <input
            className="composer__subject"
            aria-label="Subject"
            placeholder="Subject"
            value={draft.subject}
            onChange={(event) => update({ subject: event.target.value })}
          />
          <RichEditor
            key={draft.accountId}
            label="Message body"
            initialHtml={draft.html}
            showToolbar={toolbar}
            autoFocus={
              draft.accountId === firstAccount &&
              (draft.mode === 'reply' ||
                draft.mode === 'all' ||
                draft.mode === 'draft' ||
                (draft.mode === 'new' && draft.to.length > 0))
            }
            onChange={(html) => update({ html })}
          />
          {draft.attachments.length > 0 && (
            <ul className="composer__attachments">
              {draft.attachments.map((attachment, index) => (
                <li key={`${attachment.name}-${String(index)}`}>
                  <Paperclip size={14} />
                  <span>{attachment.name}</span>
                  <small>{fileSize(attachment.size ?? 0)}</small>
                  <button
                    type="button"
                    aria-label={`Remove ${attachment.name}`}
                    onClick={() =>
                      update({
                        attachments: draft.attachments.filter(
                          (_, i) => i !== index,
                        ),
                      })
                    }
                  >
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <footer className="composer__footer">
            <button
              type="button"
              className="filled-button send-button"
              onClick={trySend}
              title="Send (Ctrl+Enter)"
            >
              Send <Send size={16} />
            </button>
            <button
              type="button"
              className="icon-button icon-button--small"
              aria-pressed={toolbar}
              aria-label="Formatting options"
              title="Formatting options"
              onClick={() => setToolbar(!toolbar)}
            >
              <Type size={18} />
            </button>
            <button
              type="button"
              className="icon-button icon-button--small"
              aria-label="Attach files"
              title="Attach files"
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip size={18} />
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              className="sr-only"
              tabIndex={-1}
              onChange={(event) => {
                void addFiles(event.target.files);
                event.target.value = '';
              }}
            />
            <span className="list-toolbar__spacer" />
            <button
              type="button"
              className="icon-button icon-button--small"
              aria-label="Discard draft"
              title="Discard draft"
              onClick={() => onDiscard(latest.current)}
            >
              <Trash2 size={18} />
            </button>
          </footer>
          {dragging && (
            <div className="composer__drop">Drop files to attach</div>
          )}
        </div>
      )}
      {asking && (
        <ConfirmDialog
          title="Send anyway?"
          message={asking}
          confirm="Send anyway"
          cancel="Keep writing"
          onCancel={() => setAsking(undefined)}
          onConfirm={() => {
            setAsking(undefined);
            onSend(commitTyped(latest.current));
          }}
        />
      )}
    </section>
  );
}
