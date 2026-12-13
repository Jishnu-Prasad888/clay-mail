import { CloudOff, PanelLeft, RefreshCw } from 'lucide-react';
import type { Account, Label, SyncState } from '../domain';
import { relativeSync } from '../lib/format';
import { BrandMark } from './BrandMark';
import { JumpSearch } from './JumpSearch';
import type { View } from './Sidebar';

type TopBarProps = {
  accounts: readonly Account[];
  labels: readonly Label[];
  scope: string;
  syncState: SyncState;
  searchQuery: string;
  focusSearch: number;
  onSearch: (query: string) => void;
  /** Leaves the search results. */
  onCloseSearch: () => void;
  onMenu: () => void;
  onSync: () => void;
  onView: (view: View) => void;
};

export function TopBar({
  accounts,
  labels,
  scope,
  syncState,
  searchQuery,
  focusSearch,
  onSearch,
  onCloseSearch,
  onMenu,
  onSync,
  onView,
}: TopBarProps) {
  const current = accounts.find((a) => a.id === scope);
  const status = relativeSync(syncState);
  return (
    <header className="topbar">
      <div className="topbar__start">
        <button
          type="button"
          className="icon-button icon-button--small"
          aria-label="Main menu"
          title="Show or hide the sidebar"
          onClick={onMenu}
        >
          <PanelLeft size={16} />
        </button>
        <BrandMark />
      </div>
      <JumpSearch
        accounts={accounts}
        labels={labels}
        scope={scope}
        scopeName={current ? current.email : 'mail'}
        query={searchQuery}
        focus={focusSearch}
        onSearch={onSearch}
        onClose={onCloseSearch}
        onView={onView}
      />
      <div className="topbar__end">
        <button
          type="button"
          className="sync-button"
          data-state={syncState.status}
          aria-label={status}
          title={`${status}. Click to sync now.`}
          onClick={onSync}
        >
          <span className="sync-button__dot" />
          <span className="sync-button__text">{status}</span>
          {syncState.status === 'offline' ? (
            <CloudOff size={15} />
          ) : (
            <RefreshCw size={15} />
          )}
        </button>
      </div>
    </header>
  );
}
