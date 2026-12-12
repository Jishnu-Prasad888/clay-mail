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
import type { Label } from '../domain';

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

export function labelName(id: string, labels: readonly Label[]): string {
  if (id === QUEUE) return 'Approval queue';
  if (SYSTEM_NAMES[id]) return SYSTEM_NAMES[id];
  return labels.find((l) => l.id === id)?.name ?? id;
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

/** User labels, merged by name across accounts. */
export function userLabels(
  labels: readonly Label[],
  accountId: string,
): Label[] {
  const seen = new Map<string, Label>();
  for (const l of labels) {
    if (l.type !== 'user' || l.hidden) continue;
    if (accountId && l.accountId !== accountId) continue;
    const key = accountId ? l.id : l.name;
    if (!seen.has(key)) seen.set(key, l);
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}
