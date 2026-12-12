import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  Archive,
  ArrowLeft,
  CircleAlert,
  Download,
  FileText,
  Forward,
  Inbox,
  Mail,
  MoreVertical,
  Pencil,
  Reply,
  ReplyAll,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { Account, Attachment, Label, Message, Thread } from '../domain';
import { displayName, fileSize, fullDate, listDate } from '../lib/format';
import { filesOf } from '../lib/attachments';
import { labelName, visibleLabelIds } from '../lib/labels';
import { unsubscribeLink } from '../lib/mailto';
import { threadKey } from '../lib/threads';
import { SenderAvatar } from './Avatar';
import { labelItems } from './labelItems';
import { MessageBody } from './MessageBody';
import type { ThreadAction } from './ThreadList';
import { Menu } from './ui/Menu';
import { anchorOf, type Anchor } from './ui/layers';

export type ReplyMode = 'reply' | 'all' | 'forward';

type ThreadViewProps = {
  thread?: Thread;
  loading: boolean;
  error?: string;
  accounts: readonly Account[];
  labels: readonly Label[];
  allowImages: boolean;
  allowScripts: boolean;
  /** Addresses whose mail may load images and run scripts. */
  allowedSenders: readonly string[];
  onAllowSender: (email: string, allowed: boolean) => void;
  dark: boolean;
  fullWidth: boolean;
  onClose: () => void;
  onAction: (action: ThreadAction) => void;
  onReply: (message: Message, mode: ReplyMode) => void;
  onEditDraft: (message: Message) => void;
  onStarMessage: (message: Message, starred: boolean) => void;
  onUnreadFrom: (message: Message) => void;
  onLabel: (label: Label, add: boolean) => void;
  /** Downloads the conversation again after it failed to load. */
  onRetry: () => void;
  onDownload: (message: Message, attachment: Attachment) => void;
  onLink: (url: string) => void;
  onRemoveLabel: (labelId: string) => void;
  /** A reply being written in this conversation, drawn below the messages. */
  composer?: ReactNode;
};

function recipients(m: Message, me?: Account) {
  const names = [...m.to, ...m.cc].map((a) =>
    me?.email.toLowerCase() === a.email.toLowerCase() ? 'me' : displayName(a),
  );
  return names.length ? `to ${names.join(', ')}` : '';
}

function AttachmentChip({
  attachment,
  onDownload,
}: {
  attachment: Attachment;
  onDownload: () => void;
}) {
  const ext = attachment.filename.split('.').pop()?.toUpperCase() ?? '';
  return (
    <button
      type="button"
      className="attachment-chip"
      title={`Download ${attachment.filename}`}
      onClick={onDownload}
    >
      <span
        className="attachment-chip__icon"
        data-kind={attachment.mimeType.split('/')[0]}
      >
        <FileText size={20} />
        <small>{ext.slice(0, 4)}</small>
      </span>
      <span className="attachment-chip__text">
        <strong>{attachment.filename}</strong>
        <small>{fileSize(attachment.size)}</small>
      </span>
      <Download size={16} className="attachment-chip__download" />
    </button>
  );
}

function MessageCard({
  message,
  expanded,
  loading,
  error,
  onRetry,
  me,
  allowImages,
  allowScripts,
  senderAllowed,
  onAllowSender,
  dark,
  onToggle,
  onReply,
  onEditDraft,
  onStar,
  onUnread,
  onDownload,
  onLink,
}: {
  message: Message;
  expanded: boolean;
  loading: boolean;
  /** Why the message couldn't be downloaded. */
  error?: string;
  onRetry: () => void;
  me?: Account;
  allowImages: boolean;
  allowScripts: boolean;
  senderAllowed: boolean;
  onAllowSender: (allowed: boolean) => void;
  dark: boolean;
  onToggle: () => void;
  onReply: (mode: ReplyMode) => void;
  onEditDraft: () => void;
  onStar: (starred: boolean) => void;
  onUnread: () => void;
  onDownload: (attachment: Attachment) => void;
  onLink: (url: string) => void;
}) {
  const [menu, setMenu] = useState<Anchor>();
  const name =
    me?.email.toLowerCase() === message.from.email.toLowerCase()
      ? me.displayName || 'me'
      : displayName(message.from);
  const isDraft = message.labelIds.includes('DRAFT');
  const files = filesOf(message);
  const spam = message.labelIds.includes('SPAM');
  const unsubscribe = spam
    ? undefined
    : unsubscribeLink(message.listUnsubscribe);

  if (!expanded) {
    return (
      <article
        className="message-card message-card--collapsed"
        onClick={onToggle}
      >
        <SenderAvatar name={name} email={message.from.email} />
        {/* Its click reaches the card, which does the rest. */}
        <button
          type="button"
          className="message-card__name"
          aria-expanded={false}
        >
          {isDraft ? <span className="draft-tag">Draft</span> : name}
        </button>
        <span className="message-card__snippet">{message.snippet}</span>
        <time dateTime={message.date}>{listDate(message.date)}</time>
      </article>
    );
  }

  return (
    <article className="message-card" aria-label={`Message from ${name}`}>
      <header className="message-card__header">
        <SenderAvatar name={name} email={message.from.email} />
        <div className="message-card__who" onClick={onToggle}>
          <div>
            <button
              type="button"
              className="message-card__fold"
              aria-expanded
              title="Fold this message"
            >
              {isDraft ? <span className="draft-tag">Draft</span> : name}
            </button>{' '}
            <span className="muted">&lt;{message.from.email}&gt;</span>
            {unsubscribe && (
              <button
                type="button"
                className="link-button message-card__unsubscribe"
                title={unsubscribe}
                onClick={(event) => {
                  event.stopPropagation();
                  onLink(unsubscribe);
                }}
              >
                Unsubscribe
              </button>
            )}
          </div>
          <div className="message-card__to">{recipients(message, me)}</div>
        </div>
        <time
          className="message-card__date"
          dateTime={message.date}
          title={new Date(message.date).toLocaleString()}
        >
          {fullDate(message.date)}
        </time>
        <button
          type="button"
          className="star-button"
          data-on={message.starred}
          aria-label={message.starred ? 'Unstar message' : 'Star message'}
          aria-pressed={message.starred}
          onClick={() => onStar(!message.starred)}
        >
          <Star size={18} fill={message.starred ? 'currentColor' : 'none'} />
        </button>
        {isDraft ? (
          <button
            type="button"
            className="icon-button icon-button--small"
            aria-label="Edit draft"
            title="Edit draft"
            onClick={onEditDraft}
          >
            <Pencil size={18} />
          </button>
        ) : (
          <button
            type="button"
            className="icon-button icon-button--small"
            aria-label="Reply"
            title="Reply"
            onClick={() => onReply('reply')}
          >
            <Reply size={18} />
          </button>
        )}
        <button
          type="button"
          className="icon-button icon-button--small"
          aria-label="More message actions"
          aria-haspopup="menu"
          onClick={(event) => setMenu(anchorOf(event.currentTarget))}
        >
          <MoreVertical size={18} />
        </button>
      </header>
      {!message.bodyLoaded && !message.bodyHtml && !message.bodyText ? (
        loading ? (
          <p className="message-card__pending" role="status">
            <span className="spinner spinner--small" aria-hidden="true" />
            <span className="sr-only">Loading the message</span>
            {message.snippet}
          </p>
        ) : (
          <div className="message-card__failed" role="alert">
            <CircleAlert size={18} />
            <p>
              Couldn’t load this message.{error ? ` ${error}` : ''}
              <small>{message.snippet}</small>
            </p>
            <button type="button" className="text-button" onClick={onRetry}>
              Try again
            </button>
          </div>
        )
      ) : (
        <MessageBody
          html={message.bodyHtml}
          text={message.bodyText}
          allowImages={allowImages}
          allowScripts={allowScripts}
          spam={spam}
          sender={{
            email: message.from.email,
            confirmed: message.senderCheck === 'pass',
            allowed: senderAllowed,
            onAllow: () => onAllowSender(true),
          }}
          dark={dark}
          onLink={onLink}
        />
      )}
      {files.length > 0 && (
        <div className="attachments">
          <h4>
            {files.length} attachment{files.length === 1 ? '' : 's'}
          </h4>
          <div className="attachments__grid">
            {files.map((attachment) => (
              <AttachmentChip
                key={attachment.id + attachment.partId}
                attachment={attachment}
                onDownload={() => onDownload(attachment)}
              />
            ))}
          </div>
        </div>
      )}
      {menu && (
        <Menu
          anchor={menu}
          label="Message actions"
          onClose={() => setMenu(undefined)}
          items={[
            {
              label: 'Reply',
              icon: <Reply size={16} />,
              onSelect: () => onReply('reply'),
            },
            {
              label: 'Reply all',
              icon: <ReplyAll size={16} />,
              onSelect: () => onReply('all'),
            },
            {
              label: 'Forward',
              icon: <Forward size={16} />,
              onSelect: () => onReply('forward'),
            },
            'divider',
            {
              label: 'Mark unread from here',
              icon: <Mail size={16} />,
              onSelect: onUnread,
            },
            ...(senderAllowed
              ? [
                  {
                    label: 'Stop allowing this sender’s images and scripts',
                    icon: <ShieldOff size={16} />,
                    onSelect: () => onAllowSender(false),
                  },
                ]
              : []),
          ]}
        />
      )}
    </article>
  );
}

export function ThreadView({
  thread,
  loading,
  error,
  accounts,
  labels,
  allowImages,
  allowScripts,
  allowedSenders,
  onAllowSender,
  dark,
  fullWidth,
  onClose,
  onAction,
  onReply,
  onEditDraft,
  onStarMessage,
  onUnreadFrom,
  onDownload,
  onLink,
  onRemoveLabel,
  onLabel,
  onRetry,
  composer,
}: ThreadViewProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [labelMenu, setLabelMenu] = useState<Anchor>();
  // Which messages of which conversation have been decided on.
  const [seen, setSeen] = useState<{ key: string; ids: readonly string[] }>();
  // Gmail opens unread messages and the newest one; older read ones fold.
  // The same goes for messages that arrive while the conversation is open.
  if (thread) {
    const key = threadKey(thread);
    const known = seen?.key === key ? seen.ids : [];
    const fresh = thread.messages.filter((m) => !known.includes(m.id));
    if (seen?.key !== key || fresh.length > 0) {
      const newest = thread.messages.at(-1);
      const open = new Set(seen?.key === key ? expanded : []);
      for (const m of fresh) {
        // A reply that was just saved as a draft stays folded.
        if (seen?.key === key && m.labelIds.includes('DRAFT')) continue;
        if (m.unread || m === newest) open.add(m.id);
      }
      setSeen({ key, ids: thread.messages.map((m) => m.id) });
      setExpanded(open);
    }
  }
  const scroller = useRef<HTMLDivElement>(null);
  const threadId = thread && threadKey(thread);
  // A long conversation opens at its first unfolded message, not at the top.
  // Mail reports its height late, so hold the place until the reader acts.
  useLayoutEffect(() => {
    const view = scroller.current;
    const list = view?.querySelector('.thread-view__messages');
    if (!threadId || !view || !list) return;
    view.scrollTop = 0;
    const card = list.querySelector(
      '.message-card:not(.message-card--collapsed)',
    );
    if (!card) return;
    const offset = () =>
      card.getBoundingClientRect().top - view.getBoundingClientRect().top;
    // Close enough to the top already: keep the subject in view.
    if (offset() < view.clientHeight * 0.35) return;
    const place = () => {
      view.scrollTop += offset() - 8;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(list);
    const stop = () => {
      observer.disconnect();
      for (const name of ['wheel', 'pointerdown', 'keydown'])
        window.removeEventListener(name, stop, true);
    };
    for (const name of ['wheel', 'pointerdown', 'keydown'])
      window.addEventListener(name, stop, { capture: true, passive: true });
    return stop;
  }, [threadId]);
  const me = accounts.find((a) => a.id === thread?.accountId);
  const inTrash = thread?.labelIds.includes('TRASH');
  const inSpam = thread?.labelIds.includes('SPAM');
  const inInbox = thread?.labelIds.includes('INBOX');
  const last = thread?.messages
    .filter((m) => !m.labelIds.includes('DRAFT'))
    .at(-1);
  const starred = thread?.messages.some((m) => m.starred) ?? false;
  const important = thread?.labelIds.includes('IMPORTANT') ?? false;
  const chips = visibleLabelIds(thread?.labelIds ?? []);

  return (
    <section
      className="thread-view"
      aria-label="Conversation"
      data-full={fullWidth}
    >
      <div
        className="list-toolbar thread-toolbar"
        role="toolbar"
        aria-label="Conversation actions"
      >
        {fullWidth && (
          <button
            type="button"
            className="icon-button"
            aria-label="Back to list"
            title="Back (u)"
            onClick={onClose}
          >
            <ArrowLeft size={20} />
          </button>
        )}
        {inTrash ? (
          <button
            type="button"
            className="icon-button"
            aria-label="Move to Inbox"
            title="Move to Inbox"
            onClick={() => onAction('untrash')}
          >
            <Inbox size={18} />
          </button>
        ) : inSpam ? (
          <button
            type="button"
            className="icon-button"
            aria-label="Not spam"
            title="Not spam"
            onClick={() => onAction('notspam')}
          >
            <ShieldCheck size={18} />
          </button>
        ) : (
          <>
            <button
              type="button"
              className="icon-button"
              aria-label={inInbox ? 'Archive' : 'Move to Inbox'}
              title={inInbox ? 'Archive (e)' : 'Move to Inbox'}
              onClick={() => onAction(inInbox ? 'archive' : 'inbox')}
            >
              {inInbox ? <Archive size={18} /> : <Inbox size={18} />}
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Report spam"
              title="Report spam (!)"
              onClick={() => onAction('spam')}
            >
              <ShieldAlert size={18} />
            </button>
          </>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label={inTrash || inSpam ? 'Delete forever' : 'Delete'}
          title={inTrash || inSpam ? 'Delete forever' : 'Delete (#)'}
          onClick={() => onAction(inTrash || inSpam ? 'delete' : 'trash')}
        >
          <Trash2 size={18} />
        </button>
        <span className="list-toolbar__divider" />
        <button
          type="button"
          className="icon-button"
          aria-label="Mark as unread"
          title="Mark as unread (U)"
          onClick={() => onAction('unread')}
        >
          <Mail size={18} />
        </button>
        <button
          type="button"
          className="star-button thread-toolbar__star"
          data-on={starred}
          aria-label={starred ? 'Unstar conversation' : 'Star conversation'}
          title={starred ? 'Unstar (s)' : 'Star (s)'}
          aria-pressed={starred}
          disabled={!thread}
          onClick={() => onAction(starred ? 'unstar' : 'star')}
        >
          <Star size={18} fill={starred ? 'currentColor' : 'none'} />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={important ? 'Mark as not important' : 'Mark as important'}
          title={important ? 'Mark as not important' : 'Mark as important'}
          aria-pressed={important}
          disabled={!thread}
          onClick={() => onAction(important ? 'unimportant' : 'important')}
        >
          <CircleAlert size={18} color={important ? '#e8a90c' : undefined} />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label="Labels"
          title="Labels"
          aria-haspopup="menu"
          disabled={!thread}
          onClick={(event) => setLabelMenu(anchorOf(event.currentTarget))}
        >
          <Tag size={18} />
        </button>
        <span className="list-toolbar__spacer" />
        {!fullWidth && (
          <button
            type="button"
            className="icon-button"
            aria-label="Close conversation"
            title="Close"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        )}
      </div>

      {loading && !thread && (
        <div className="thread-view__state" role="status">
          <span className="spinner" aria-hidden="true" />
          <span className="sr-only">Loading the conversation</span>
        </div>
      )}
      {error && !thread && (
        <div className="thread-view__state" role="alert">
          <p>{error}</p>
          <button type="button" className="outlined-button" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
      {labelMenu && thread && (
        <Menu
          anchor={labelMenu}
          label="Label as"
          onClose={() => setLabelMenu(undefined)}
          items={labelItems([thread], labels, accounts, (_, label, add) =>
            onLabel(label, add),
          )}
        />
      )}

      {thread && (
        <div className="thread-view__scroll" ref={scroller}>
          <h1 className="thread-view__subject">
            {thread.subject || '(no subject)'}
            {chips.map((id) => {
              const label = labels.find(
                (l) => l.id === id && l.accountId === thread.accountId,
              );
              return (
                <span
                  key={id}
                  className="label-chip label-chip--removable"
                  style={
                    label?.color
                      ? {
                          background: label.color,
                          color: label.textColor ?? '#fff',
                        }
                      : undefined
                  }
                >
                  {labelName(id, labels, thread.accountId)}
                  {label?.type === 'user' && (
                    <button
                      type="button"
                      aria-label={`Remove label ${label.name}`}
                      onClick={() => onRemoveLabel(id)}
                    >
                      <X size={12} />
                    </button>
                  )}
                </span>
              );
            })}
            {accounts.length > 1 && me && (
              <span className="label-chip label-chip--account">{me.email}</span>
            )}
          </h1>
          <div className="thread-view__messages">
            {thread.messages.map((message) => (
              <MessageCard
                key={message.id}
                message={message}
                me={me}
                expanded={expanded.has(message.id)}
                loading={loading}
                error={thread.error}
                onRetry={onRetry}
                allowImages={allowImages}
                allowScripts={allowScripts}
                senderAllowed={allowedSenders.includes(
                  message.from.email.toLowerCase(),
                )}
                onAllowSender={(allowed) =>
                  onAllowSender(message.from.email, allowed)
                }
                dark={dark}
                onToggle={() => {
                  const next = new Set(expanded);
                  if (next.has(message.id)) next.delete(message.id);
                  else next.add(message.id);
                  setExpanded(next);
                }}
                onReply={(mode) => onReply(message, mode)}
                onEditDraft={() => onEditDraft(message)}
                onStar={(starred) => onStarMessage(message, starred)}
                onUnread={() => onUnreadFrom(message)}
                onDownload={(attachment) => onDownload(message, attachment)}
                onLink={onLink}
              />
            ))}
          </div>
          {composer ? (
            <div className="thread-view__composer">{composer}</div>
          ) : (
            last && (
              <div className="reply-bar">
                <button
                  type="button"
                  className="outlined-button"
                  onClick={() => onReply(last, 'reply')}
                >
                  <Reply size={18} /> Reply
                </button>
                {last.to.length + last.cc.length > 1 && (
                  <button
                    type="button"
                    className="outlined-button"
                    onClick={() => onReply(last, 'all')}
                  >
                    <ReplyAll size={18} /> Reply all
                  </button>
                )}
                <button
                  type="button"
                  className="outlined-button"
                  onClick={() => onReply(last, 'forward')}
                >
                  <Forward size={18} /> Forward
                </button>
              </div>
            )
          )}
        </div>
      )}
    </section>
  );
}
