import type { Account } from '../domain';

export const threadKey = (t: { accountId: string; threadId: string }) =>
  `${t.accountId}/${t.threadId}`;

const ACCOUNT_COLORS = [
  '#1a73e8',
  '#e37400',
  '#188038',
  '#9334e6',
  '#d93025',
  '#007b83',
];

export function accountColor(accounts: readonly Account[], id: string): string {
  const index = accounts.findIndex((a) => a.id === id);
  return ACCOUNT_COLORS[Math.max(0, index) % ACCOUNT_COLORS.length];
}
