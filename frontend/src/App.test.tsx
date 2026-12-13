import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
});

it('keeps the conversation just opened when marking it read refreshes', async () => {
  window.history.replaceState(null, '', '/?demo');
  const { App } = await import('./App');
  render(<App />);
  const open = async (subject: string) => {
    const row = (await screen.findAllByText(subject))
      .map((el) => el.closest('.thread-row'))
      .find(Boolean);
    if (!row) throw new Error(`no row for ${subject}`);
    fireEvent.click(row);
  };
  const shown = () => document.querySelector('.thread-view__subject');

  await open('Your trip to Lisbon: check-in is open');
  await waitFor(() => {
    expect(shown()).toHaveTextContent('Your trip to Lisbon');
  });
  // Unread, so opening it also marks it read and triggers a refresh.
  await open('Atlas launch checklist — final pass');
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(shown()).toHaveTextContent('Atlas launch checklist');

  // A reply nobody typed in goes away with its conversation.
  fireEvent.click(screen.getByRole('button', { name: 'Reply all' }));
  expect(document.querySelector('.composer--inline')).toBeInTheDocument();
  await open('Your trip to Lisbon: check-in is open');
  await waitFor(() => {
    expect(shown()).toHaveTextContent('Your trip to Lisbon');
  });
  expect(document.querySelector('.composer')).toBeNull();
});

it('gives the conversation the whole area when the window is narrow', async () => {
  window.history.replaceState(null, '', '/?demo');
  const media = window.matchMedia('');
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    Object.assign({}, media, { matches: query.includes('max-width') }),
  );
  const { App } = await import('./App');
  render(<App />);
  const [subject] = await screen.findAllByText('Dinner Saturday?');
  fireEvent.click(subject);
  const back = await screen.findByRole('button', { name: 'Back to list' });
  expect(document.querySelector('.thread-row')).toBeNull();
  fireEvent.click(back);
  expect(document.querySelector('.thread-row')).toBeInTheDocument();
});

describe('writing', () => {
  async function start() {
    window.history.replaceState(null, '', '/?demo');
    const { App } = await import('./App');
    const { ipc } = await import('./lib/ipc');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Compose' }));
    const composer = () => document.querySelector<HTMLElement>('.composer');
    const field = (name: string) =>
      within(composer() ?? document.body).getByLabelText(name);
    const type = (name: string, value: string) =>
      fireEvent.change(field(name), { target: { value } });
    const press = (name: string | RegExp) =>
      fireEvent.click(
        within(composer() ?? document.body).getByRole('button', { name }),
      );
    return { ipc, composer, field, type, press };
  }

  it('stays open while the draft can’t be saved', async () => {
    const { ipc, composer, field, type, press } = await start();
    const save = vi
      .spyOn(ipc, 'saveDraft')
      .mockRejectedValueOnce(new Error('You’re offline'));
    type('Subject', 'Keep me');
    press('Save and close');
    expect(await screen.findByText(/the message stays open/)).toHaveTextContent(
      'You’re offline',
    );
    expect(field('Subject')).toHaveValue('Keep me');
    press('Save and close');
    await waitFor(() => {
      expect(composer()).toBeNull();
    });
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('saves one draft, however the saves overlap', async () => {
    const { ipc, composer, type, press } = await start();
    const finish: ((id: string) => void)[] = [];
    const save = vi.spyOn(ipc, 'saveDraft').mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          finish.push(resolve);
        }),
    );
    vi.useFakeTimers();
    type('Subject', 'One');
    await vi.advanceTimersByTimeAsync(4100);
    vi.useRealTimers();
    expect(save).toHaveBeenCalledTimes(1);
    type('Subject', 'Two');
    press('Save and close');
    await new Promise((r) => setTimeout(r, 20));
    expect(save).toHaveBeenCalledTimes(1);
    finish[0]('d-1');
    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(2);
    });
    expect(save.mock.calls[1][0]).toMatchObject({
      subject: 'Two',
      draftId: 'd-1',
    });
    finish[1]('d-1');
    await waitFor(() => {
      expect(composer()).toBeNull();
    });
  });

  it('asks about a missing subject, and brings the mail back on undo', async () => {
    const { ipc, composer, field, type, press } = await start();
    const send = vi.spyOn(ipc, 'send');
    const save = vi.spyOn(ipc, 'saveDraft');
    // Typed, not yet a chip.
    type('To', 'dana@example.com');
    const body = field('Message body');
    body.innerHTML = '<div>Noon?</div>';
    fireEvent.input(body);
    press(/^Send/);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('no subject');
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Keep writing' }),
    );
    expect(send).not.toHaveBeenCalled();
    type('Subject', 'Lunch');
    fireEvent.keyDown(field('Subject'), { key: 'Enter', ctrlKey: true });
    await waitFor(() => {
      expect(composer()).toBeNull();
    });
    expect(send.mock.calls[0][0].to).toEqual(['dana@example.com']);
    fireEvent.keyDown(window, { key: 'z' });
    await waitFor(() => {
      expect(composer()).not.toBeNull();
    });
    expect(field('Subject')).toHaveValue('Lunch');
    press('Save and close');
    await waitFor(() => {
      expect(composer()).toBeNull();
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps the message when it can’t be sent', async () => {
    const { ipc, composer, field, type, press } = await start();
    vi.spyOn(ipc, 'send').mockRejectedValue(new Error('Reconnect first'));
    type('To', 'dana@example.com');
    type('Subject', 'Lunch');
    press(/^Send/);
    expect(await screen.findByText('Reconnect first')).toBeInTheDocument();
    expect(composer()).not.toHaveAttribute('inert');
    expect(field('Subject')).toHaveValue('Lunch');
  });
});

describe('keyboard', () => {
  async function start() {
    window.history.replaceState(null, '', '/?demo');
    const { App } = await import('./App');
    const { ipc } = await import('./lib/ipc');
    render(<App />);
    await screen.findAllByText('Dinner Saturday?');
    const cursor = () =>
      document.querySelector('[data-cursor="true"]')?.textContent ?? '';
    return { ipc, cursor };
  }

  it('leaves Enter to the button that has the focus', async () => {
    await start();
    const button = screen.getByRole('button', { name: /^Starred/ });
    button.focus();
    fireEvent.keyDown(button, { key: 'Enter' });
    expect(document.querySelector('.thread-view')).toBeNull();
    const rows = screen.getAllByRole('listitem');
    expect(rows.length).toBeGreaterThan(1);
    const row = document.querySelector<HTMLElement>(
      '.thread-row__subject[tabindex="0"]',
    );
    row?.focus();
    fireEvent.keyDown(row ?? window, { key: 'ArrowDown' });
    expect(document.activeElement?.closest('.thread-row')).toHaveAttribute(
      'data-cursor',
      'true',
    );
    fireEvent.keyDown(document.activeElement ?? window, { key: 'Enter' });
    expect(document.querySelector('.thread-view')).toBeInTheDocument();
  });

  it('jumps to a page from the search field', async () => {
    await start();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const box = screen.getByRole('searchbox');
    expect(box).toHaveFocus();
    fireEvent.change(box, { target: { value: 'appr' } });
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent(
      'Search mail for “appr”',
    );
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(
      await screen.findByRole('heading', { name: 'Approval queue' }),
    ).toBeInTheDocument();
    expect(box).toHaveValue('');
  });

  it('is off while a menu is open', async () => {
    const { ipc, cursor } = await start();
    const modify = vi.spyOn(ipc, 'modifyThreads');
    const before = cursor();
    fireEvent.click(screen.getByRole('button', { name: /^Accounts/ }));
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'e' });
    fireEvent.keyDown(window, { key: 'j' });
    expect(modify).not.toHaveBeenCalled();
    expect(cursor()).toBe(before);
  });

  it('acts on the row shown on the second page of a search', async () => {
    const { ipc, cursor } = await start();
    const { threads } = await ipc.listThreads({
      accountId: '',
      labelId: 'INBOX',
      offset: 0,
      limit: 1,
    });
    const many = Array.from({ length: 60 }, (_, i) => ({
      ...threads[0],
      threadId: `s-${String(i)}`,
      subject: `Result ${String(i)}`,
    }));
    const search = vi.spyOn(ipc, 'search').mockResolvedValue({
      threads: many,
      more: true,
      local: [{ accountId: threads[0].accountId, message: 'you’re offline' }],
    });
    const trash = vi.spyOn(ipc, 'trashThreads').mockResolvedValue(0);
    const box = screen.getByRole('searchbox');
    fireEvent.change(box, { target: { value: 'result' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('Result 0');
    expect(screen.getByText(/only mail stored on this/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Older' }));
    await screen.findByText('Result 50');
    expect(cursor()).toContain('Result 50');
    fireEvent.keyDown(window, { key: '#' });
    await waitFor(() => {
      expect(trash).toHaveBeenCalled();
    });
    expect(trash.mock.calls[0][0][0].threadId).toBe('s-50');
    const limit = search.mock.calls[0][2];
    fireEvent.click(
      await screen.findByRole('button', { name: 'Load more results' }),
    );
    expect(search.mock.lastCall?.[2]).toBeGreaterThan(limit);
    // Esc goes back to where the search began.
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(await screen.findAllByText('Dinner Saturday?')).not.toHaveLength(0);
  });

  it('stays put on Esc in an empty search box', async () => {
    await start();
    fireEvent.click(screen.getByRole('button', { name: /^Sent/ }));
    const sent = () => screen.queryByRole('region', { name: 'Sent' });
    expect(sent()).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    expect(sent()).toBeInTheDocument();
  });
});

it('remembers an allowed sender until it is removed in settings', async () => {
  window.history.replaceState(null, '', '/?demo');
  const { App } = await import('./App');
  const { ipc } = await import('./lib/ipc');
  const { accountId, threadId } = (
    await ipc.listThreads({
      accountId: '',
      labelId: 'INBOX',
      offset: 0,
      limit: 50,
    })
  ).threads.find((t) => t.subject === 'Dinner Saturday?') ?? {
    accountId: '',
    threadId: '',
  };
  const thread = await ipc.getThread(accountId, threadId);
  vi.spyOn(ipc, 'getThread').mockResolvedValue({
    ...thread,
    messages: thread.messages.map((m) => ({
      ...m,
      bodyHtml: '<p>Hi</p><script>go()</script>',
    })),
  });
  const { unmount } = render(<App />);
  const open = async () => {
    fireEvent.click((await screen.findAllByText('Dinner Saturday?'))[0]);
    return screen.findByTitle('Message content');
  };
  expect((await open()).getAttribute('srcdoc')).not.toContain('go()');
  fireEvent.click(
    screen.getByRole('button', { name: 'Allow for this sender' }),
  );
  await waitFor(() => {
    expect(
      screen.getByTitle('Message content').getAttribute('srcdoc'),
    ).toContain('go()');
  });
  unmount();
  render(<App />);
  expect((await open()).getAttribute('srcdoc')).toContain('go()');
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Remove maya/ }));
  expect(await screen.findByText(/None yet/)).toBeInTheDocument();
  expect((await ipc.bootstrap()).allowedSenders).toEqual([]);
});
