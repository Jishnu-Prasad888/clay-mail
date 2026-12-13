import { Bot, Settings, Tag, type LucideIcon } from 'lucide-react';
import type { View } from '../components/Sidebar';
import type { Account, Label } from '../domain';
import { FOLDERS, userLabels } from './labels';
import { SETTINGS_SECTIONS } from './settingsSections';

/** Somewhere the search field can jump to. */
export type Place = {
  key: string;
  name: string;
  /** Which part of the app it is in. */
  group: string;
  icon: LucideIcon;
  view: View;
  /** Other words people may type for it. */
  also?: string;
};

export function places(
  accounts: readonly Account[],
  labels: readonly Label[],
  scope: string,
): Place[] {
  const several = accounts.length > 1;
  const inbox = FOLDERS[0];
  return [
    ...(several
      ? [
          {
            key: 'inbox/all',
            name: 'All inboxes',
            group: 'Mail',
            icon: inbox.icon,
            view: { page: 'mail', accountId: '', labelId: 'INBOX' },
          } satisfies Place,
          ...accounts.map((account): Place => ({
            key: `inbox/${account.id}`,
            name: account.email,
            group: 'Inbox',
            icon: inbox.icon,
            view: { page: 'mail', accountId: account.id, labelId: 'INBOX' },
            also: `inbox ${account.displayName}`,
          })),
        ]
      : []),
    ...FOLDERS.filter((f) => !several || f.id !== 'INBOX').map(
      (folder): Place => ({
        key: `folder/${folder.id}`,
        name: folder.name,
        group: 'Mail',
        icon: folder.icon,
        view: { page: 'mail', accountId: scope, labelId: folder.id },
      }),
    ),
    {
      key: 'queue/pending',
      name: 'Approval queue',
      group: 'Agents',
      icon: Bot,
      view: { page: 'queue', tab: 'pending' },
      also: 'agents drafts approve',
    },
    {
      key: 'queue/rejected',
      name: 'Rejected drafts',
      group: 'Agents',
      icon: Bot,
      view: { page: 'queue', tab: 'rejected' },
      also: 'agents queue',
    },
    {
      key: 'queue/history',
      name: 'Queue history',
      group: 'Agents',
      icon: Bot,
      view: { page: 'queue', tab: 'history' },
      also: 'agents sent discarded',
    },
    ...userLabels(labels, accounts, scope).map(({ label, title }): Place => ({
      key: `label/${label.accountId}/${label.id}`,
      name: title,
      group: 'Label',
      icon: Tag,
      view: {
        page: 'mail',
        accountId: label.accountId,
        labelId: label.id,
      },
    })),
    ...SETTINGS_SECTIONS.map(([id, name]): Place => ({
      key: `settings/${id}`,
      name,
      group: 'Settings',
      icon: Settings,
      view: { page: 'settings', section: id },
      also: id === 'appearance' ? 'settings theme dark light' : 'settings',
    })),
  ];
}

/**
 * Places whose words start with everything that was typed, the ones matching
 * by name first.
 */
export function findPlaces(all: readonly Place[], typed: string): Place[] {
  const wanted = typed.toLowerCase().split(/\s+/).filter(Boolean);
  if (wanted.length === 0) return [];
  const starts = (text: string) => {
    const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u);
    return wanted.every((w) => words.some((word) => word.startsWith(w)));
  };
  const named = all.filter((p) => starts(p.name));
  return [
    ...named,
    ...all.filter(
      (p) => !named.includes(p) && starts(`${p.name} ${p.also ?? ''}`),
    ),
  ];
}
