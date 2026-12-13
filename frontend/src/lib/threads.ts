import type { Account } from '../domain';

export const threadKey = (t: { accountId: string; threadId: string }) =>
  `${t.accountId}/${t.threadId}`;

const ACCOUNT_COLORS = [
  '#4085f5',
  '#f0883e',
  '#4dba78',
  '#9085f0',
  '#2fb5b0',
  '#e8626a',
];

export function accountColor(accounts: readonly Account[], id: string): string {
  const index = accounts.findIndex((a) => a.id === id);
  return ACCOUNT_COLORS[Math.max(0, index) % ACCOUNT_COLORS.length];
}
