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
import type { ComposeDraft } from '../lib/compose';
import { fileSize, isEmail } from '../lib/format';
import { fileToBase64 } from '../lib/ipc';
import { htmlToText } from '../lib/text';
import { RecipientField } from './RecipientField';
import { RichEditor } from './RichEditor';

type ComposerProps = {
  draft: ComposeDraft;
  accounts: readonly Account[];
  saving: boolean;
  savedAt?: number;
  onChange: (draft: ComposeDraft) => void;
  onSend: (draft: ComposeDraft) => void;
  onClose: (draft: ComposeDraft) => void;
  onDiscard: (draft: ComposeDraft) => void;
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
  saving,
  savedAt,
  onChange,
  onSend,
  onClose,
  onDiscard,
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
  const [minimized, setMinimized] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [showCc, setShowCc] = useState(draft.cc.length > 0);
  const [showBcc, setShowBcc] = useState(draft.bcc.length > 0);
  const [toolbar, setToolbar] = useState(true);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const latest = useRef(draft);
  useEffect(() => {
    latest.current = draft;
  });
  const update = (patch: Partial<ComposeDraft>) =>
    onChange({ ...latest.current, ...patch });

  const addFiles = async (files: FileList | null) => {
    if (!files) return;
    const total = latest.current.attachments.reduce(
      (n, a) => n + (a.size ?? 0),
      0,
    );
    let running = total;
    const added = [];
    for (const file of Array.from(files)) {
      running += file.size;
      if (running > 25 * 1024 * 1024) {
        onError('Attachments must add up to 25 MB or less.');
        break;
      }
      added.push({
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        data: await fileToBase64(file),
      });
    }
    update({ attachments: [...latest.current.attachments, ...added] });
  };

  const recipients = [...draft.to, ...draft.cc, ...draft.bcc];
  const invalid = recipients.filter((r) => !isEmail(r));
  const canSend = recipients.length > 0 && invalid.length === 0;
  const trySend = () => {
    if (invalid.length)
      onError(
        `Check the address${invalid.length > 1 ? 'es' : ''}: ${invalid.join(', ')}`,
      );
    else if (!recipients.length) onError('Add at least one recipient.');
    else if (!draft.subject.trim() && !htmlToText(draft.html).trim())
      onError('The message is empty.');
    else onSend(latest.current);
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
        event.preventDefault();
        setDragging(false);
        void addFiles(event.dataTransfer.files);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.stopPropagation();
          onClose(latest.current);
        }
      }}
    >
      <header
        className="composer__header"
        onClick={() => minimized && setMinimized(false)}
      >
        <strong>{title}</strong>
        <span className="composer__status">
          {saving ? 'Saving…' : savedAt ? 'Draft saved' : ''}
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
                setMinimized(!minimized);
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
                setMinimized(false);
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
                onChange={(event) => update({ accountId: event.target.value })}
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
            autoFocus={draft.mode === 'new' || draft.mode === 'forward'}
            onChange={(to) => update({ to })}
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
              onChange={(cc) => update({ cc })}
            />
          )}
          {showBcc && (
            <RecipientField
              label="Bcc"
              value={draft.bcc}
              onChange={(bcc) => update({ bcc })}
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
            label="Message body"
            initialHtml={draft.html}
            showToolbar={toolbar}
            autoFocus={
              draft.mode === 'reply' ||
              draft.mode === 'all' ||
              draft.mode === 'draft'
            }
            onChange={(html) => update({ html })}
            onSubmit={trySend}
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
              disabled={!canSend}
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
    </section>
  );
}
