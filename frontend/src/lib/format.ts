import type { Address, SyncState } from '../domain';

function sameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** Gmail-style list date: time today, "Mar 4" this year, else 3/4/25. */
export function listDate(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  if (sameDay(date, now))
    return date.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    });
  if (date.getFullYear() === now.getFullYear())
    return date.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
  return date.toLocaleDateString(undefined, {
    year: '2-digit',
    month: 'numeric',
    day: 'numeric',
  });
}

/** Full date for a message header, with how long ago it was. */
export function fullDate(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const text = date.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${text} (${relative(date, now)})`;
}

export function relative(date: Date, now = new Date()): string {
  const seconds = Math.round((now.getTime() - date.getTime()) / 1000);
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${String(hours)} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${String(days)} day${days === 1 ? '' : 's'} ago`;
  const months = Math.round(days / 30);
  if (months < 12)
    return `${String(months)} month${months === 1 ? '' : 's'} ago`;
  const years = Math.round(months / 12);
  return `${String(years)} year${years === 1 ? '' : 's'} ago`;
}

export function relativeSync(state: SyncState, now = new Date()): string {
  switch (state.status) {
    case 'syncing':
      return 'Syncing…';
    case 'offline':
      return state.message ?? 'Offline';
    case 'error':
      return state.message ?? 'Sync failed';
  }
  if (!state.lastSyncedAt) return 'Not synced yet';
  return `Synced ${relative(new Date(state.lastSyncedAt), now)}`;
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${String(Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function displayName(address: Address): string {
  const name = address.name?.trim() ?? '';
  return name.length > 0 ? name : address.email.split('@')[0];
}

export function formatAddress(address: Address): string {
  return address.name ? `${address.name} <${address.email}>` : address.email;
}

/** Splits "Name <a@b>" into its parts. */
export function parseAddress(value: string): Address {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(value);
  if (match) return { name: match[1].trim() || undefined, email: match[2] };
  return { email: value.trim() };
}

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

export function isEmail(value: string): boolean {
  return EMAIL.test(parseAddress(value).email);
}

/** Deterministic avatar color for a sender. */
export function avatarColor(seed: string): string {
  const colors = [
    '#1a73e8',
    '#e8710a',
    '#188038',
    '#d93025',
    '#9334e6',
    '#007b83',
    '#c5221f',
    '#3c4043',
    '#b06000',
    '#185abc',
  ];
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return colors[hash % colors.length];
}

export function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}
