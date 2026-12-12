import { useEffect, useRef, useState } from 'react';
import {
  CircleHelp,
  CloudOff,
  Menu as MenuIcon,
  RefreshCw,
  Search,
  Settings,
  X,
} from 'lucide-react';
import type { Account, SyncState } from '../domain';
import { relativeSync } from '../lib/format';
import { accountColor } from '../lib/threads';
import { Avatar } from './Avatar';
import { BrandMark } from './BrandMark';
import { Menu, type MenuItem } from './ui/Menu';
import { anchorOf, type Anchor } from './ui/layers';

type TopBarProps = {
  accounts: readonly Account[];
  scope: string;
  syncState: SyncState;
  searchQuery: string;
  focusSearch: number;
  onSearch: (query: string) => void;
  /** Leaves the search results. */
  onCloseSearch: () => void;
  onMenu: () => void;
  onSync: () => void;
  onSettings: () => void;
  onShortcuts: () => void;
  onScope: (accountId: string) => void;
  onAddAccount: () => void;
  onReconnect: (account: Account) => void;
};

export function TopBar({
  accounts,
  scope,
  syncState,
  searchQuery,
  focusSearch,
  onSearch,
  onCloseSearch,
  onMenu,
  onSync,
  onSettings,
  onShortcuts,
  onScope,
  onAddAccount,
  onReconnect,
}: TopBarProps) {
  const [accountMenu, setAccountMenu] = useState<Anchor>();
  const [draft, setDraft] = useState(searchQuery);
  const [syncedQuery, setSyncedQuery] = useState(searchQuery);
  if (syncedQuery !== searchQuery) {
    setSyncedQuery(searchQuery);
    setDraft(searchQuery);
  }
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusSearch > 0) input.current?.focus();
  }, [focusSearch]);

  const clear = () => {
    setDraft('');
    if (searchQuery) onCloseSearch();
  };

  const current = accounts.find((a) => a.id === scope);
  const needsReauth = accounts.some((a) => a.needsReauth);
  const scopeName = current ? current.email : 'all accounts';

  const accountItems: MenuItem[] = [
    {
      label: 'All inboxes',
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
          size={24}
          color={accountColor(accounts, account.id)}
        />
      ),
      onSelect: () =>
        account.needsReauth ? onReconnect(account) : onScope(account.id),
    })),
    'divider',
    { label: 'Add another account', onSelect: onAddAccount },
    { label: 'Manage accounts', onSelect: onSettings },
  ];

  return (
    <header className="topbar">
      <div className="topbar__start">
        <button
          type="button"
          className="icon-button"
          aria-label="Main menu"
          title="Main menu"
          onClick={onMenu}
        >
          <MenuIcon size={22} />
        </button>
        <div className="brand">
          <BrandMark />
          <span className="brand__name">Mail</span>
        </div>
      </div>

      <form
        className="mail-search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim()) onSearch(draft.trim());
          else clear();
        }}
      >
        <button
          type="submit"
          className="icon-button icon-button--small"
          aria-label="Search"
        >
          <Search size={20} />
        </button>
        <input
          ref={input}
          type="search"
          aria-label="Search mail"
          placeholder={`Search mail in ${scopeName}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              clear();
              event.currentTarget.blur();
            }
          }}
        />
        {draft && (
          <button
            type="button"
            className="icon-button icon-button--small"
            aria-label="Clear search"
            onClick={clear}
          >
            <X size={18} />
          </button>
        )}
      </form>

      <div className="topbar__tools">
        <button
          type="button"
          className="icon-button sync-button"
          data-state={syncState.status}
          aria-label={relativeSync(syncState)}
          title={relativeSync(syncState)}
          onClick={onSync}
        >
          {syncState.status === 'offline' ? (
            <CloudOff size={20} />
          ) : (
            <RefreshCw size={20} />
          )}
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts (?)"
          onClick={onShortcuts}
        >
          <CircleHelp size={20} />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label="Settings"
          title="Settings"
          onClick={onSettings}
        >
          <Settings size={20} />
        </button>
        <button
          type="button"
          className="account-button"
          data-alert={needsReauth}
          aria-label={`Accounts: showing ${scopeName}`}
          title={current ? current.email : 'All accounts'}
          aria-haspopup="menu"
          onClick={(event) => setAccountMenu(anchorOf(event.currentTarget))}
        >
          {current ? (
            <Avatar
              account={current}
              color={accountColor(accounts, current.id)}
            />
          ) : (
            <span className="avatar-stack" aria-hidden="true">
              {accounts.slice(0, 2).map((account) => (
                <Avatar
                  key={account.id}
                  account={account}
                  size={26}
                  color={accountColor(accounts, account.id)}
                />
              ))}
            </span>
          )}
        </button>
      </div>
      {accountMenu && (
        <Menu
          anchor={accountMenu}
          label="Accounts"
          className="account-menu"
          items={accountItems}
          onClose={() => setAccountMenu(undefined)}
        />
      )}
    </header>
  );
}
