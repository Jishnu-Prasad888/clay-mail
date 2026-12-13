import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CloudOff,
  Inbox,
  Mail,
  MailOpen,
  MoreVertical,
  Paperclip,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Star,
  Tag,
  Trash2,
} from 'lucide-react';
import type { Account, Label, ThreadSummary } from '../domain';
import { dateGroup, listDate } from '../lib/format';
import { labelName, visibleLabelIds } from '../lib/labels';
import { accountColor, threadKey } from '../lib/threads';
import { SenderAvatar } from './Avatar';
import { LabelChip } from './LabelChip';
import { labelItems } from './labelItems';
import { Menu } from './ui/Menu';
import { anchorOf, type Anchor } from './ui/layers';

export type ThreadAction =
  | 'archive'
  | 'inbox'
  | 'trash'
  | 'untrash'
  | 'delete'
  | 'spam'
  | 'notspam'
  | 'read'
  | 'unread'
  | 'star'
  | 'unstar'
  | 'important'
  | 'unimportant';

type ThreadListProps = {
  title: string;
  labelId: string;
  threads: readonly ThreadSummary[];
  total: number;
  offset: number;
  loading: boolean;
  moreRemote: boolean;
  loadingOlder: boolean;
  selected: ReadonlySet<string>;
  active?: string;
  cursor: number;
  accounts: readonly Account[];
  labels: readonly Label[];
  showAccount: boolean;
  emptyText: string;
  /** What the list leaves out or where it comes from, such as offline. */
  notices?: readonly string[];
  /** Says what more there is to load. */
  olderText: string;
  onOpen: (thread: ThreadSummary) => void;
  onCursor: (index: number) => void;
  onSelect: (keys: ReadonlySet<string>) => void;
  onAction: (action: ThreadAction, threads: readonly ThreadSummary[]) => void;
  onLabel: (
    threads: readonly ThreadSummary[],
    label: Label,
    add: boolean,
  ) => void;
  onPage: (direction: -1 | 1) => void;
  onLoadOlder: () => void;
  onRefresh: () => void;
};

function actionsFor(labelId: string) {
  if (labelId === 'TRASH') return ['untrash', 'delete'] as const;
  if (labelId === 'SPAM') return ['notspam', 'delete'] as const;
  return ['archive', 'spam', 'trash'] as const;
}

const ACTION_META: Record<
  string,
  { label: string; icon: typeof Archive; hint?: string }
> = {
  archive: { label: 'Archive', icon: Archive, hint: 'e' },
  inbox: { label: 'Move to Inbox', icon: Inbox },
  spam: { label: 'Report spam', icon: ShieldAlert, hint: '!' },
  notspam: { label: 'Not spam', icon: ShieldCheck },
  trash: { label: 'Delete', icon: Trash2, hint: '#' },
  untrash: { label: 'Move to Inbox', icon: ArchiveRestore },
  delete: { label: 'Delete forever', icon: Trash2 },
};

/** The styles show the row at the cursor only to people moving with keys. */
function markKeysInUse() {
  document.documentElement.dataset.nav = 'keys';
}

export function ThreadList({
  title,
  labelId,
  threads,
  total,
  offset,
  loading,
  moreRemote,
  loadingOlder,
  selected,
  active,
  cursor,
  accounts,
  labels,
  showAccount,
  emptyText,
  notices = [],
  olderText,
  onOpen,
  onCursor,
  onSelect,
  onAction,
  onLabel,
  onPage,
  onLoadOlder,
  onRefresh,
}: ThreadListProps) {
  const [selectMenu, setSelectMenu] = useState<Anchor>();
  const [moreMenu, setMoreMenu] = useState<Anchor>();
  const [labelMenu, setLabelMenu] = useState<Anchor>();
  const chosen = threads.filter((t) => selected.has(threadKey(t)));
  const canDelete = labelId === 'TRASH' || labelId === 'SPAM';
  const allChosen = threads.length > 0 && chosen.length === threads.length;
  const someUnread = chosen.some((t) => t.unread);
  const accountOf = (id: string) => accounts.find((a) => a.id === id);
  const end = Math.min(offset + threads.length, total);
  const selectWhere = (test: (t: ThreadSummary) => boolean) =>
    onSelect(new Set(threads.filter(test).map(threadKey)));

  // The row at the cursor is the one Tab reaches; arrows and j/k move it.
  const rows = useRef<HTMLDivElement>(null);
  const tabRow = Math.min(cursor, threads.length - 1);
  const lastCursor = useRef(cursor);
  useEffect(() => {
    if (lastCursor.current === cursor) return;
    lastCursor.current = cursor;
    const list = rows.current;
    const row = list?.querySelector<HTMLElement>('[data-cursor="true"]');
    if (!list || !row) return;
    // Only follow keys: a click must not move the list under the mouse.
    if (document.documentElement.dataset.nav === 'keys')
      row.scrollIntoView({ block: 'nearest' });
    if (list.contains(document.activeElement))
      row
        .querySelector<HTMLElement>('.thread-row__subject')
        ?.focus({ preventScroll: true });
  }, [cursor]);
  const onRowKey = (event: KeyboardEvent, thread: ThreadSummary) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Enter' || event.key === ' ') onOpen(thread);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      markKeysInUse();
      onCursor(
        Math.max(
          0,
          Math.min(
            threads.length - 1,
            tabRow + (event.key === 'ArrowDown' ? 1 : -1),
          ),
        ),
      );
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <section className="thread-list" aria-label={title}>
      <div
        className="list-toolbar"
        role="toolbar"
        aria-label="Conversation actions"
      >
        <span className="select-control">
          <input
            type="checkbox"
            aria-label={allChosen ? 'Select none' : 'Select all'}
            checked={allChosen}
            ref={(el) => {
              if (el) el.indeterminate = chosen.length > 0 && !allChosen;
            }}
            onChange={() =>
              onSelect(allChosen ? new Set() : new Set(threads.map(threadKey)))
            }
          />
          <button
            type="button"
            className="icon-button icon-button--tiny"
            aria-label="Select…"
            onClick={(event) => setSelectMenu(anchorOf(event.currentTarget))}
          >
            <ChevronDown size={14} />
          </button>
        </span>
        {chosen.length === 0 ? (
          <button
            type="button"
            className="icon-button"
            aria-label="Refresh"
            title="Refresh"
            onClick={onRefresh}
          >
            <RefreshCw size={16} />
          </button>
        ) : (
          <>
            {actionsFor(labelId).map((action) => {
              const meta = ACTION_META[action];
              const Icon = meta.icon;
              if (
                action === 'archive' &&
                !chosen.some((t) => t.labelIds.includes('INBOX'))
              ) {
                const InboxIcon = ACTION_META.inbox.icon;
                return (
                  <button
                    key="inbox"
                    type="button"
                    className="icon-button"
                    aria-label="Move to Inbox"
                    title="Move to Inbox"
                    onClick={() => onAction('inbox', chosen)}
                  >
                    <InboxIcon size={16} />
                  </button>
                );
              }
              return (
                <button
                  key={action}
                  type="button"
                  className="icon-button"
                  aria-label={meta.label}
                  title={
                    meta.hint ? `${meta.label} (${meta.hint})` : meta.label
                  }
                  onClick={() => onAction(action, chosen)}
                >
                  <Icon size={16} />
                </button>
              );
            })}
            <span className="list-toolbar__divider" />
            <button
              type="button"
              className="icon-button"
              aria-label={someUnread ? 'Mark as read' : 'Mark as unread'}
              title={someUnread ? 'Mark as read' : 'Mark as unread'}
              onClick={() => onAction(someUnread ? 'read' : 'unread', chosen)}
            >
              {someUnread ? <MailOpen size={16} /> : <Mail size={16} />}
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Labels"
              title="Labels"
              aria-haspopup="menu"
              onClick={(event) => setLabelMenu(anchorOf(event.currentTarget))}
            >
              <Tag size={16} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="More actions"
              title="More"
              aria-haspopup="menu"
              onClick={(event) => setMoreMenu(anchorOf(event.currentTarget))}
            >
              <MoreVertical size={16} />
            </button>
            <span className="list-toolbar__count">
              {chosen.length} selected
            </span>
          </>
        )}
        <span className="list-toolbar__spacer" />
        {total > 0 && (
          <span className="list-toolbar__range">
            {offset + 1}–{end} of {total.toLocaleString()}
            {moreRemote ? '+' : ''}
          </span>
        )}
        <button
          type="button"
          className="icon-button icon-button--small"
          aria-label="Newer"
          title="Newer"
          disabled={offset === 0}
          onClick={() => onPage(-1)}
        >
          <ChevronLeft size={16} />
        </button>
        <button
          type="button"
          className="icon-button icon-button--small"
          aria-label="Older"
          title="Older"
          disabled={end >= total && !moreRemote}
          onClick={() => (end >= total ? onLoadOlder() : onPage(1))}
        >
          <ChevronRight size={16} />
        </button>
      </div>

      {loading && <div className="loading-bar loading-bar--top" />}

      {notices.length > 0 && (
        <div className="list-notice" role="status">
          <CloudOff size={16} />
          <div>
            {notices.map((notice) => (
              <p key={notice}>{notice}</p>
            ))}
          </div>
        </div>
      )}

      <div
        className="thread-rows"
        role="list"
        ref={rows}
        data-selecting={chosen.length > 0}
      >
        {threads.length === 0 && !loading && (
          <div className="empty-state">
            <Inbox size={28} strokeWidth={1.5} />
            <p>{emptyText}</p>
          </div>
        )}
        {threads.map((thread, index) => {
          const key = threadKey(thread);
          const isSelected = selected.has(key);
          const account = accountOf(thread.accountId);
          const chips = visibleLabelIds(thread.labelIds).filter(
            (id) => id !== labelId && id !== 'TRASH' && id !== 'SPAM',
          );
          const group = dateGroup(thread.date);
          const before = index > 0 && dateGroup(threads[index - 1].date);
          return (
            <Fragment key={key}>
              {group !== before && (
                // Each row says its date, so this is for the eye only.
                <div className="thread-group" aria-hidden="true">
                  {group}
                </div>
              )}
              <div
                role="listitem"
                className="thread-row"
                data-unread={thread.unread}
                data-selected={isSelected}
                data-active={active === key}
                data-cursor={cursor === index}
                onClick={() => onOpen(thread)}
              >
                <span
                  className="thread-row__lead"
                  onClick={(e) => e.stopPropagation()}
                >
                  <SenderAvatar
                    name={thread.participants.at(0) ?? ''}
                    email=""
                    size={28}
                  />
                  {showAccount && account && (
                    <span
                      className="account-dot"
                      title={account.email}
                      style={{ background: accountColor(accounts, account.id) }}
                    />
                  )}
                  <input
                    type="checkbox"
                    tabIndex={tabRow === index ? 0 : -1}
                    aria-label={`Select conversation ${thread.subject || '(no subject)'}`}
                    checked={isSelected}
                    onChange={() => {
                      const next = new Set(selected);
                      if (isSelected) next.delete(key);
                      else next.add(key);
                      onSelect(next);
                    }}
                  />
                </span>
                <span className="thread-row__from">
                  <span className="thread-row__names">
                    {thread.draftId && thread.participants.length === 0 ? (
                      <span className="draft-tag">Draft</span>
                    ) : (
                      <>
                        {thread.participants.join(', ') || '(no sender)'}
                        {thread.draftId && (
                          <span className="draft-tag">, Draft</span>
                        )}
                      </>
                    )}
                  </span>
                  {thread.count > 1 && (
                    <span className="thread-row__count">{thread.count}</span>
                  )}
                </span>
                <span className="thread-row__content">
                  <span className="thread-row__title">
                    <span
                      className="thread-row__subject"
                      role="button"
                      tabIndex={tabRow === index ? 0 : -1}
                      aria-label={[
                        thread.unread ? 'Unread' : '',
                        thread.subject || '(no subject)',
                        thread.participants.join(', '),
                        listDate(thread.date),
                      ]
                        .filter(Boolean)
                        .join(', ')}
                      onKeyDown={(event) => onRowKey(event, thread)}
                    >
                      {thread.subject || '(no subject)'}
                    </span>
                    {chips.map((id) => (
                      <LabelChip
                        key={id}
                        name={labelName(id, labels, thread.accountId)}
                        color={
                          labels.find(
                            (l) =>
                              l.id === id && l.accountId === thread.accountId,
                          )?.color
                        }
                      />
                    ))}
                  </span>
                  <span className="thread-row__snippet">{thread.snippet}</span>
                </span>
                <span className="thread-row__meta">
                  {thread.important && (
                    <CircleAlert
                      size={14}
                      className="thread-row__important"
                      aria-label="Important"
                    />
                  )}
                  {thread.hasAttachments && (
                    <Paperclip
                      size={15}
                      className="thread-row__clip"
                      aria-label="Has attachments"
                    />
                  )}
                  <time dateTime={thread.date}>{listDate(thread.date)}</time>
                </span>
                <button
                  type="button"
                  className="star-button"
                  tabIndex={tabRow === index ? 0 : -1}
                  data-on={thread.starred}
                  aria-label={thread.starred ? 'Unstar' : 'Star'}
                  aria-pressed={thread.starred}
                  onClick={(event) => {
                    event.stopPropagation();
                    onAction(thread.starred ? 'unstar' : 'star', [thread]);
                  }}
                >
                  <Star
                    size={15}
                    fill={thread.starred ? 'currentColor' : 'none'}
                  />
                </button>
                <span
                  className="thread-row__hover"
                  onClick={(e) => e.stopPropagation()}
                >
                  {labelId !== 'TRASH' && labelId !== 'SPAM' && (
                    <button
                      type="button"
                      className="icon-button icon-button--small"
                      aria-label={
                        thread.labelIds.includes('INBOX')
                          ? 'Archive'
                          : 'Move to Inbox'
                      }
                      title={
                        thread.labelIds.includes('INBOX')
                          ? 'Archive'
                          : 'Move to Inbox'
                      }
                      onClick={() =>
                        onAction(
                          thread.labelIds.includes('INBOX')
                            ? 'archive'
                            : 'inbox',
                          [thread],
                        )
                      }
                    >
                      {thread.labelIds.includes('INBOX') ? (
                        <Archive size={15} />
                      ) : (
                        <Inbox size={15} />
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-button icon-button--small"
                    aria-label={canDelete ? 'Delete forever' : 'Delete'}
                    title={canDelete ? 'Delete forever' : 'Delete'}
                    onClick={() =>
                      onAction(canDelete ? 'delete' : 'trash', [thread])
                    }
                  >
                    <Trash2 size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button icon-button--small"
                    aria-label={
                      thread.unread ? 'Mark as read' : 'Mark as unread'
                    }
                    title={thread.unread ? 'Mark as read' : 'Mark as unread'}
                    onClick={() =>
                      onAction(thread.unread ? 'read' : 'unread', [thread])
                    }
                  >
                    {thread.unread ? (
                      <MailOpen size={15} />
                    ) : (
                      <Mail size={15} />
                    )}
                  </button>
                </span>
              </div>
            </Fragment>
          );
        })}
        {threads.length > 0 && end >= total && moreRemote && (
          <div className="load-older">
            <button
              type="button"
              className="outlined-button"
              disabled={loadingOlder}
              onClick={onLoadOlder}
            >
              {loadingOlder ? (
                <span className="spinner spinner--small" />
              ) : (
                <ChevronDown size={16} />
              )}
              {olderText}
            </button>
          </div>
        )}
      </div>

      {selectMenu && (
        <Menu
          anchor={selectMenu}
          label="Select"
          onClose={() => setSelectMenu(undefined)}
          items={[
            { label: 'All', onSelect: () => selectWhere(() => true) },
            { label: 'None', onSelect: () => onSelect(new Set()) },
            { label: 'Read', onSelect: () => selectWhere((t) => !t.unread) },
            { label: 'Unread', onSelect: () => selectWhere((t) => t.unread) },
            { label: 'Starred', onSelect: () => selectWhere((t) => t.starred) },
            {
              label: 'Unstarred',
              onSelect: () => selectWhere((t) => !t.starred),
            },
          ]}
        />
      )}
      {moreMenu && (
        <Menu
          anchor={moreMenu}
          label="More actions"
          onClose={() => setMoreMenu(undefined)}
          items={[
            { label: 'Mark as read', onSelect: () => onAction('read', chosen) },
            {
              label: 'Mark as unread',
              onSelect: () => onAction('unread', chosen),
            },
            {
              label: 'Mark as important',
              onSelect: () => onAction('important', chosen),
            },
            {
              label: 'Mark as not important',
              onSelect: () => onAction('unimportant', chosen),
            },
            { label: 'Add star', onSelect: () => onAction('star', chosen) },
            {
              label: 'Remove star',
              onSelect: () => onAction('unstar', chosen),
            },
          ]}
        />
      )}
      {labelMenu && (
        <Menu
          anchor={labelMenu}
          label="Label as"
          onClose={() => setLabelMenu(undefined)}
          items={labelItems(chosen, labels, accounts, onLabel)}
        />
      )}
    </section>
  );
}
