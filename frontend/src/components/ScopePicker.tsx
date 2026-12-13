import { useState } from 'react';
import { ChevronsUpDown } from 'lucide-react';
import type { Account } from '../domain';
import { accountColor } from '../lib/threads';
import { Avatar } from './Avatar';
import { Menu, type MenuItem } from './ui/Menu';
import { anchorOf, type Anchor } from './ui/layers';

/** Chooses whose mail shows: one account's or everybody's. */
export function ScopePicker({
  accounts,
  scope,
  onScope,
  onAddAccount,
  onManage,
  onReconnect,
}: {
  accounts: readonly Account[];
  scope: string;
  onScope: (accountId: string) => void;
  onAddAccount: () => void;
  onManage: () => void;
  onReconnect: (account: Account) => void;
}) {
  const [menu, setMenu] = useState<Anchor>();
  const current = accounts.find((a) => a.id === scope);
  const shown = current ? [current] : accounts.slice(0, 3);
  const name = current ? current.email : 'All accounts';
  const items: MenuItem[] = [
    {
      label: 'All accounts',
      checked: scope === '',
      onSelect: () => onScope(''),
    },
    ...accounts.map((account): MenuItem => ({
      label: account.needsReauth
        ? `${account.email} — reconnect`
        : account.email,
      checked: scope === account.id,
      icon: (
        <Avatar
          account={account}
          size={20}
          color={accountColor(accounts, account.id)}
        />
      ),
      onSelect: () =>
        account.needsReauth ? onReconnect(account) : onScope(account.id),
    })),
    'divider',
    { label: 'Add another account', onSelect: onAddAccount },
    { label: 'Manage accounts', onSelect: onManage },
  ];
  return (
    <>
      <button
        type="button"
        className="scope-picker"
        data-alert={accounts.some((a) => a.needsReauth)}
        aria-label={`Accounts: showing ${name}`}
        title={name}
        aria-haspopup="menu"
        onClick={(event) => setMenu(anchorOf(event.currentTarget))}
      >
        <span className="avatar-stack" aria-hidden="true">
          {shown.map((account) => (
            <Avatar
              key={account.id}
              account={account}
              size={20}
              color={accountColor(accounts, account.id)}
            />
          ))}
        </span>
        <span className="scope-picker__name">{name}</span>
        <ChevronsUpDown size={13} />
      </button>
      {menu && (
        <Menu
          anchor={menu}
          label="Accounts"
          items={items}
          onClose={() => setMenu(undefined)}
        />
      )}
    </>
  );
}
