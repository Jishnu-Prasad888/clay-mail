import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Account, QueueItem } from '../domain';
import { QueuePage } from './QueuePage';

const account: Account = {
  id: 'a1',
  email: 'sam@example.com',
  displayName: 'Sam',
  connected: true,
  needsReauth: false,
};

const item: QueueItem = {
  id: 'q-1',
  status: 'pending',
  accountId: 'a1',
  fromEmail: 'sam@example.com',
  to: ['dana@example.com'],
  cc: [],
  bcc: [],
  subject: 'Thursday review',
  bodyText: 'Hi Dana',
  bodyHtml: '',
  attachments: [],
  agent: 'helper',
  note: 'You asked me to confirm',
  feedback: '',
  revision: 1,
  createdAt: '2026-12-11T10:00:00Z',
  updatedAt: '2026-12-11T10:00:00Z',
};

function setup(items: QueueItem[] = [item], narrow = false) {
  const handlers = {
    onTab: vi.fn(),
    onSelect: vi.fn(),
    onApprove: vi.fn(),
    onReject: vi.fn(),
    onSave: vi.fn(() => Promise.resolve(false)),
    onUnsaved: vi.fn(),
    onOpenAttachment: vi.fn(),
    onError: vi.fn(),
    onRequeue: vi.fn(),
    onDiscard: vi.fn(),
    onRestore: vi.fn(),
    onDelete: vi.fn(),
    onOpenThread: vi.fn(),
    onLink: vi.fn(),
  };
  const props = {
    tab:
      items[0]?.status === 'rejected'
        ? ('rejected' as const)
        : ('pending' as const),
    items,
    loading: false,
    accounts: [account],
    counts: { pending: 1, rejected: 0 },
    dark: false,
    shortcuts: true,
    narrow,
    ...handlers,
  };
  // Moves on after approving, like the app does.
  function Page() {
    const [list, setList] = useState(props.items);
    const [selected, setSelected] = useState<string>();
    return (
      <QueuePage
        {...props}
        items={list}
        selectedId={selected}
        onSelect={(id) => {
          handlers.onSelect(id);
          setSelected(id);
        }}
        onApprove={(i) => {
          handlers.onApprove(i);
          setList((l) => l.filter((x) => x !== i));
        }}
      />
    );
  }
  render(<Page />);
  return handlers;
}

describe('QueuePage', () => {
  it('shows the agent note and approves', () => {
    const handlers = setup();
    expect(screen.getByText('You asked me to confirm')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /approve & send/i }));
    expect(handlers.onApprove).toHaveBeenCalledWith(item);
  });

  it('rejects with feedback', () => {
    const handlers = setup();
    fireEvent.click(screen.getByRole('button', { name: /^reject$/i }));
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Too formal' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^reject$/i }));
    expect(handlers.onReject).toHaveBeenCalledWith(item, 'Too formal');
  });

  it('approves with the a shortcut', () => {
    const handlers = setup();
    fireEvent.keyDown(window, { key: 'a' });
    expect(handlers.onApprove).toHaveBeenCalledWith(item);
  });

  it('offers edit, send, requeue and discard for rejected drafts', () => {
    const handlers = setup([
      { ...item, status: 'rejected', feedback: 'Shorter please' },
    ]);
    expect(screen.getByText('Shorter please')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /return to queue/i }));
    expect(handlers.onRequeue).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /discard/i }));
    expect(handlers.onDiscard).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^edit$/i }));
    expect(
      screen.getByRole('button', { name: /save & return to queue/i }),
    ).toBeInTheDocument();
  });

  it('approves one draft per key press, and only once it was shown', () => {
    const second = { ...item, id: 'q-2', subject: 'Second' };
    const handlers = setup([item, second]);
    fireEvent.keyDown(window, { key: 'a' });
    expect(screen.getByRole('article')).toHaveAccessibleName('Draft Second');
    fireEvent.keyDown(window, { key: 'a', repeat: true });
    fireEvent.keyDown(window, { key: 'a' });
    fireEvent.click(screen.getByRole('button', { name: /approve & send/i }));
    expect(handlers.onApprove).toHaveBeenCalledTimes(1);
    const later = Date.now() + 1000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    fireEvent.keyDown(window, { key: 'a', repeat: true });
    expect(handlers.onApprove).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'a' });
    expect(handlers.onApprove).toHaveBeenLastCalledWith(second);
    vi.restoreAllMocks();
  });

  it('keeps the editor open when saving fails', async () => {
    const handlers = setup();
    fireEvent.keyDown(window, { key: 'e' });
    const subject = screen.getByRole('textbox', { name: 'Subject' });
    expect(handlers.onUnsaved).not.toHaveBeenCalledWith(true);
    fireEvent.change(subject, { target: { value: 'Friday review' } });
    expect(handlers.onUnsaved).toHaveBeenLastCalledWith(true);
    const save = () =>
      act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
        await Promise.resolve();
      });
    await save();
    expect(handlers.onSave).toHaveBeenCalledWith(
      item,
      1,
      expect.objectContaining({ subject: 'Friday review' }),
      undefined,
    );
    expect(subject).toHaveValue('Friday review');
    handlers.onSave.mockResolvedValue(true);
    await save();
    expect(subject).not.toBeInTheDocument();
    expect(handlers.onUnsaved).toHaveBeenLastCalledWith(false);
  });

  it('opens attachments and points out a different text version', () => {
    const file = { name: 'plan.pdf', mimeType: 'application/pdf', path: '/x' };
    const draft = {
      ...item,
      bodyHtml:
        '<p>We pay <b>100</b>: <a href="https://a.example">terms</a></p>',
      bodyText: 'We pay 100: terms https://a.example',
      attachments: [file],
    };
    const handlers = setup([draft]);
    expect(screen.queryByText(/says something else/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /plan\.pdf/ }));
    expect(handlers.onOpenAttachment).toHaveBeenCalledWith(draft, file);
  });

  it('warns when the text version differs', () => {
    setup([{ ...item, bodyHtml: '<p>We pay 100</p>', bodyText: 'We pay 900' }]);
    expect(screen.getByText(/says something else/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Plain text' }));
    expect(
      screen.getByTitle('Message content').getAttribute('srcdoc'),
    ).toContain('We pay 900');
  });

  it('shows the list or a draft in a narrow window', () => {
    const handlers = setup([item], true);
    expect(screen.queryByRole('article')).toBeNull();
    fireEvent.keyDown(window, { key: 'a' });
    expect(handlers.onApprove).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('option'), { key: 'Enter' });
    expect(screen.getByRole('article')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /back to the list/i }));
    expect(screen.queryByRole('article')).toBeNull();
  });
});
