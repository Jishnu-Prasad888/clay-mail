import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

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
