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

/** The stretch of time a list date falls in, such as Yesterday or June. */
export function dateGroup(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const midnight = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  // Rounded, as days around a clock change aren't 24 hours long.
  const days = Math.round((midnight(now) - midnight(date)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return 'Last 7 days';
  if (date.getFullYear() !== now.getFullYear())
    return String(date.getFullYear());
  if (date.getMonth() === now.getMonth()) return 'Earlier this month';
  return date.toLocaleDateString(undefined, { month: 'long' });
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

/** "Name <a@b>", with the name quoted when it holds special characters. */
export function formatAddress(address: Address): string {
  const name = address.name?.trim();
  if (!name) return address.email;
  const safe = /[()<>[\]:;@\\,."]/.test(name)
    ? `"${name.replace(/["\\]/g, '\\$&')}"`
    : name;
  return `${safe} <${address.email}>`;
}

/** Splits "Name <a@b>" into its parts. */
export function parseAddress(value: string): Address {
  const match = /^\s*(?:"((?:[^"\\]|\\.)*)"|([^"<]*?))\s*<([^<>]+)>\s*$/.exec(
    value,
  );
  if (!match) return { email: value.trim() };
  // One of the two groups never takes part.
  const quoted = match[1] as string | undefined;
  const name = quoted?.replace(/\\(.)/g, '$1') ?? match[2];
  return { name: name.trim() || undefined, email: match[3].trim() };
}

/**
 * Cuts a list of addresses at commas, semicolons and line breaks, except
 * inside quotes and angle brackets: "Doe, Jane" <jane@example.com> is one.
 * The last part is what follows the last separator.
 */
function cutAddresses(text: string): string[] {
  const parts = [''];
  let quoted = false;
  let angle = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted && char === '\\' && i + 1 < text.length) {
      parts[parts.length - 1] += char + text[++i];
      continue;
    }
    if (/[\r\n]/.test(char)) {
      // Ends whatever was left open.
      quoted = angle = false;
      parts.push('');
      continue;
    }
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === '<') angle = true;
    else if (!quoted && char === '>') angle = false;
    else if (!quoted && !angle && /[,;]/.test(char)) {
      parts.push('');
      continue;
    }
    parts[parts.length - 1] += char;
  }
  return parts;
}

export function splitAddresses(text: string): string[] {
  return cutAddresses(text)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** Whether text holds a separator between addresses, as splitAddresses cuts. */
export function hasSeparator(text: string): boolean {
  return cutAddresses(text).length > 1;
}

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

export function isEmail(value: string): boolean {
  return EMAIL.test(parseAddress(value).email);
}

/** Deterministic avatar color for a sender. */
export function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}
