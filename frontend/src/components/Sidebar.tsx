import { useState } from 'react';
import {
  Bot,
  ChevronDown,
  Inbox,
  Keyboard,
  Settings,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import type { Account, Label, QueueCounts } from '../domain';
import { FOLDERS, labelCount, userLabels } from '../lib/labels';
import { accountColor } from '../lib/threads';
import { Avatar } from './Avatar';

export type QueueTab = 'pending' | 'rejected' | 'history';

export type View =
  | { page: 'mail'; accountId: string; labelId: string }
  | { page: 'search'; accountId: string; query: string }
  | { page: 'queue'; tab: QueueTab; id?: string }
  | { page: 'settings'; section?: string };

type SidebarProps = {
  open: boolean;
  view: View;
  scope: string;
  accounts: readonly Account[];
  labels: readonly Label[];
  queue: QueueCounts;
  onView: (view: View) => void;
  onShortcuts: () => void;
};

function NavItem({
  icon: Icon,
  label,
  count,
  bold,
  active,
  color,
  leading,
  tone,
  className,
  onClick,
}: {
  icon?: LucideIcon;
  label: string;
  count?: number;
  bold?: boolean;
  active: boolean;
  color?: string;
  leading?: React.ReactNode;
  /** 'agent' draws the count as a filled pill: work is waiting on the user. */
  tone?: 'agent';
  className?: string;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        className={className ? `nav-item ${className}` : 'nav-item'}
        title={label}
        aria-current={active ? 'page' : undefined}
        data-bold={bold && Boolean(count)}
        onClick={onClick}
      >
        {leading ??
          (color ? (
            <span className="nav-item__icon">
              <span className="label-dot" style={{ background: color }} />
            </span>
          ) : (
            Icon && <Icon size={16} className="nav-item__icon" />
          ))}
        <span className="nav-item__label">{label}</span>
        {count ? (
          <span className="nav-item__count" data-tone={tone}>
            {count > 9999 ? '9999+' : count}
          </span>
        ) : null}
      </button>
    </li>
  );
}

export function Sidebar({
  open,
  view,
  scope,
  accounts,
  labels,
  queue,
  onView,
  onShortcuts,
}: SidebarProps) {
  const [more, setMore] = useState(false);
  const mailView = view.page === 'mail' ? view : undefined;
  const isActive = (labelId: string, accountId = scope) =>
    mailView?.labelId === labelId && mailView.accountId === accountId;
  const go = (labelId: string, accountId = scope) =>
    onView({ page: 'mail', accountId, labelId });
  const custom = userLabels(labels, accounts, scope);
  // With several accounts the inbox entries above stand in for Inbox.
  const folders = FOLDERS.filter(
    (f) =>
      (!f.more || more || isActive(f.id)) &&
      !(f.id === 'INBOX' && accounts.length > 1),
  );

  return (
    <aside className="sidebar" data-open={open} aria-label="Mailboxes">
      <nav className="mail-nav" aria-label="Folders">
        {accounts.length > 1 && (
          <>
            <h3 className="mail-nav__heading">Inboxes</h3>
            <ul>
              <NavItem
                icon={Inbox}
                label="All inboxes"
                active={isActive('INBOX', '')}
                count={labelCount(labels, 'INBOX', '').unread}
                bold
                onClick={() => go('INBOX', '')}
              />
              {accounts.map((account) => (
                <NavItem
                  key={account.id}
                  label={account.email}
                  className="nav-item--account"
                  leading={
                    <Avatar
                      account={account}
                      size={20}
                      color={accountColor(accounts, account.id)}
                    />
                  }
                  active={isActive('INBOX', account.id)}
                  count={labelCount(labels, 'INBOX', account.id).unread}
                  bold
                  onClick={() => go('INBOX', account.id)}
                />
              ))}
            </ul>
          </>
        )}
        <h3 className="mail-nav__heading">Mail</h3>
        <ul>
          {folders.map((folder) => {
            const counts = labelCount(labels, folder.id, scope);
            const count =
              folder.id === 'DRAFT'
                ? counts.total
                : [
                      'INBOX',
                      'SPAM',
                      'CATEGORY_SOCIAL',
                      'CATEGORY_UPDATES',
                      'CATEGORY_FORUMS',
                      'CATEGORY_PROMOTIONS',
                    ].includes(folder.id)
                  ? counts.unread
                  : 0;
            return (
              <NavItem
                key={folder.id}
                icon={folder.icon}
                label={folder.name}
                count={count}
                bold={folder.id !== 'DRAFT'}
                active={isActive(folder.id)}
                onClick={() => go(folder.id)}
              />
            );
          })}
          <li>
            <button
              type="button"
              className="nav-item nav-item--more"
              aria-expanded={more}
              onClick={() => setMore(!more)}
            >
              <ChevronDown
                size={16}
                className="nav-item__icon"
                data-open={more}
              />
              <span className="nav-item__label">{more ? 'Less' : 'More'}</span>
            </button>
          </li>
        </ul>

        <h3 className="mail-nav__heading">Agents</h3>
        <ul>
          <NavItem
            icon={Bot}
            label="Approval queue"
            count={queue.pending}
            tone="agent"
            bold
            active={view.page === 'queue' && view.tab === 'pending'}
            onClick={() => onView({ page: 'queue', tab: 'pending' })}
          />
          <NavItem
            icon={Undo2}
            label="Rejected"
            count={queue.rejected}
            active={view.page === 'queue' && view.tab === 'rejected'}
            onClick={() => onView({ page: 'queue', tab: 'rejected' })}
          />
        </ul>

        {custom.length > 0 && (
          <>
            <h3 className="mail-nav__heading">Labels</h3>
            <ul>
              {custom.map(({ label, title }) => (
                <NavItem
                  key={`${label.accountId}/${label.id}`}
                  label={title}
                  color={label.color ?? 'var(--muted)'}
                  count={label.unread}
                  bold
                  active={isActive(label.id, label.accountId)}
                  onClick={() => go(label.id, label.accountId)}
                />
              ))}
            </ul>
          </>
        )}
      </nav>
      <ul className="sidebar__foot">
        <NavItem
          icon={Settings}
          label="Settings"
          active={view.page === 'settings'}
          onClick={() => onView({ page: 'settings', section: 'accounts' })}
        />
        <NavItem
          icon={Keyboard}
          label="Keyboard shortcuts"
          active={false}
          onClick={onShortcuts}
        />
      </ul>
    </aside>
  );
}
