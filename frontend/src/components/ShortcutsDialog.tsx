import { Dialog } from './ui/Dialog';

const groups: { title: string; items: [string, string][] }[] = [
  {
    title: 'Navigation',
    items: [
      ['j / k', 'Older / newer conversation'],
      ['o or Enter', 'Open conversation'],
      ['u or Esc', 'Back to the list'],
      ['g then i', 'Go to Inbox'],
      ['g then s', 'Go to Starred'],
      ['g then d', 'Go to Drafts'],
      ['g then t', 'Go to Sent'],
      ['g then a', 'Go to All Mail'],
      ['g then q', 'Go to the approval queue'],
    ],
  },
  {
    title: 'Conversations',
    items: [
      ['x', 'Select conversation'],
      ['e', 'Archive'],
      ['#', 'Delete'],
      ['!', 'Report spam'],
      ['s', 'Star / unstar'],
      ['Shift+I', 'Mark as read'],
      ['Shift+U', 'Mark as unread'],
      ['z', 'Undo last action or sending'],
    ],
  },
  {
    title: 'Writing',
    items: [
      ['c', 'Compose'],
      ['r', 'Reply'],
      ['a', 'Reply all'],
      ['f', 'Forward'],
      ['Ctrl+Enter', 'Send'],
      ['Esc', 'Save draft and close'],
    ],
  },
  {
    title: 'Approval queue',
    items: [
      ['j / k', 'Next / previous draft'],
      ['a', 'Approve and send'],
      ['e', 'Edit draft'],
      ['r', 'Reject with feedback'],
    ],
  },
  {
    title: 'Application',
    items: [
      ['/ or Ctrl+K', 'Search or jump to a page'],
      ['Shift+R', 'Sync now'],
      [',', 'Settings'],
      ['?', 'Keyboard shortcuts'],
    ],
  },
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog
      label="Keyboard shortcuts"
      title="Keyboard shortcuts"
      className="shortcuts-dialog"
      onClose={onClose}
      actions={
        <button
          type="button"
          className="text-button text-button--strong"
          onClick={onClose}
        >
          Close
        </button>
      }
    >
      <div className="shortcuts-grid">
        {groups.map((group) => (
          <section key={group.title}>
            <h3>{group.title}</h3>
            <dl>
              {group.items.map(([keys, label]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>
                    {keys.split(' or ').map((key, index) => (
                      <span key={key}>
                        {index > 0 && <small> or </small>}
                        <kbd>{key}</kbd>
                      </span>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
