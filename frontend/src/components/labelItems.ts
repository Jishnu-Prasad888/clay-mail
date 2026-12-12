import type { Account, Label } from '../domain';
import type { MenuItem } from './ui/Menu';

type Labelled = { accountId: string; labelIds: readonly string[] };

/** Menu items that put labels on conversations or take them off. */
export function labelItems<T extends Labelled>(
  targets: readonly T[],
  labels: readonly Label[],
  accounts: readonly Account[],
  onLabel: (targets: T[], label: Label, add: boolean) => void,
): MenuItem[] {
  const accountIds = new Set(targets.map((t) => t.accountId));
  const usable = labels.filter(
    (l) => l.type === 'user' && !l.hidden && accountIds.has(l.accountId),
  );
  if (usable.length === 0)
    return [
      { label: 'No labels yet', disabled: true, onSelect: () => undefined },
    ];
  return usable.map((label) => {
    // A label only exists in its own account.
    const own = targets.filter((t) => t.accountId === label.accountId);
    const on = own.every((t) => t.labelIds.includes(label.id));
    const email = accounts.find((a) => a.id === label.accountId)?.email ?? '';
    return {
      key: `${label.accountId}/${label.id}`,
      label: accountIds.size > 1 ? `${label.name} (${email})` : label.name,
      checked: on,
      onSelect: () => onLabel(own, label, !on),
    };
  });
}
