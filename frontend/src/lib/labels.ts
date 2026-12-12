import {
  AlertOctagon,
  Archive,
  CircleAlert,
  File,
  Inbox,
  Info,
  MessagesSquare,
  Send,
  Star,
  Tag,
  Trash2,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { Account, Label } from '../domain';

export const ALL_MAIL = 'ALL';
export const QUEUE = 'QUEUE';

type Folder = { id: string; name: string; icon: LucideIcon; more?: boolean };

/** Sidebar folders, in Gmail's order. */
export const FOLDERS: readonly Folder[] = [
  { id: 'INBOX', name: 'Inbox', icon: Inbox },
  { id: 'STARRED', name: 'Starred', icon: Star },
  { id: 'SENT', name: 'Sent', icon: Send },
  { id: 'DRAFT', name: 'Drafts', icon: File },
  { id: 'IMPORTANT', name: 'Important', icon: CircleAlert, more: true },
  { id: ALL_MAIL, name: 'All Mail', icon: Archive, more: true },
  { id: 'SPAM', name: 'Spam', icon: AlertOctagon, more: true },
  { id: 'TRASH', name: 'Trash', icon: Trash2, more: true },
  { id: 'CATEGORY_SOCIAL', name: 'Social', icon: Users, more: true },
  { id: 'CATEGORY_UPDATES', name: 'Updates', icon: Info, more: true },
  { id: 'CATEGORY_FORUMS', name: 'Forums', icon: MessagesSquare, more: true },
  { id: 'CATEGORY_PROMOTIONS', name: 'Promotions', icon: Tag, more: true },
];

const SYSTEM_NAMES: Record<string, string> = {
  ...Object.fromEntries(FOLDERS.map((f) => [f.id, f.name])),
  UNREAD: 'Unread',
  CATEGORY_PERSONAL: 'Primary',
  CHAT: 'Chat',
};

/** Label ids are only unique within an account. */
export function labelName(
  id: string,
  labels: readonly Label[],
  accountId: string,
): string {
  if (id === QUEUE) return 'Approval queue';
  if (SYSTEM_NAMES[id]) return SYSTEM_NAMES[id];
  return (
    labels.find((l) => l.id === id && l.accountId === accountId)?.name ?? id
  );
}

/** Labels worth showing as chips on a row or thread. */
export function visibleLabelIds(ids: readonly string[]): string[] {
  return ids.filter(
    (id) =>
      !id.startsWith('CATEGORY_') &&
      // Gmail's extra star styles (YELLOW_STAR, RED_BANG…) come with STARRED.
      !/^[A-Z]+_(STAR|BANG|GUILLEMET|CHECK|INFO|QUESTION)$/.test(id) &&
      ![
        'UNREAD',
        'STARRED',
        'IMPORTANT',
        'SENT',
        'DRAFT',
        'CHAT',
        'INBOX',
      ].includes(id),
  );
}

/** Label counts summed over the accounts in view. */
export function labelCount(
  labels: readonly Label[],
  id: string,
  accountId: string,
): { unread: number; total: number } {
  let unread = 0;
  let total = 0;
  for (const l of labels) {
    if (l.id !== id || (accountId && l.accountId !== accountId)) continue;
    unread += l.unread;
    total += l.total;
  }
  return { unread, total };
}

/**
 * User labels of the accounts in view, by name. Labels of different accounts
 * with the same name stay apart, marked with their account.
 */
export function userLabels(
  labels: readonly Label[],
  accounts: readonly Account[],
  accountId: string,
): { label: Label; title: string }[] {
  const shown = labels.filter(
    (l) =>
      l.type === 'user' &&
      !l.hidden &&
      (!accountId || l.accountId === accountId),
  );
  return shown
    .map((label) => {
      const shared = shown.some(
        (l) => l.name === label.name && l.accountId !== label.accountId,
      );
      const email = accounts.find((a) => a.id === label.accountId)?.email;
      return {
        label,
        title: shared && email ? `${label.name} (${email})` : label.name,
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}
