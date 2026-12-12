import { fireEvent, render, screen } from '@testing-library/react';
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

function setup(items: QueueItem[] = [item]) {
  const handlers = {
    onTab: vi.fn(),
    onSelect: vi.fn(),
    onApprove: vi.fn(),
    onReject: vi.fn(),
    onSave: vi.fn(),
    onRequeue: vi.fn(),
    onDiscard: vi.fn(),
    onRestore: vi.fn(),
    onDelete: vi.fn(),
    onOpenThread: vi.fn(),
    onLink: vi.fn(),
  };
  render(
    <QueuePage
      tab={items[0]?.status === 'rejected' ? 'rejected' : 'pending'}
      items={items}
      loading={false}
      accounts={[account]}
      counts={{ pending: 1, rejected: 0 }}
      dark={false}
      shortcuts
      {...handlers}
    />,
  );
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
});
