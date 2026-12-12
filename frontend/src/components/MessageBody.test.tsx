import { act, fireEvent, render, screen } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { MessageBody } from './MessageBody';

/** The token the frame script signs its messages with. */
function tokenOf(frame: HTMLIFrameElement): string {
  const token = /\('([0-9a-f]{32})',[^)]*\);<\/script>/.exec(
    frame.getAttribute('srcdoc') ?? '',
  )?.[1];
  if (!token) throw new Error('no frame token');
  return token;
}

function post(frame: HTMLIFrameElement, data: unknown) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', { data, source: frame.contentWindow }),
    );
  });
}

describe('MessageBody', () => {
  it('opens web and mailto links reported by its frame', () => {
    const onLink = vi.fn();
    render(
      <MessageBody
        html="<a href='https://example.com'>x</a>"
        allowImages={false}
        dark={false}
        onLink={onLink}
      />,
    );
    const frame = screen.getByTitle<HTMLIFrameElement>('Message content');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    const claymail = tokenOf(frame);
    // A mail script can post too, but doesn't know the token.
    post(frame, { claymail: true, type: 'link', href: 'https://evil.example' });
    post(frame, {
      claymail: 'f'.repeat(32),
      type: 'link',
      href: 'https://evil.example',
    });
    post(frame, {
      claymail,
      type: 'link',
      href: 'https://example.com/a',
    });
    post(frame, {
      claymail,
      type: 'link',
      href: 'mailto:dana@example.com',
    });
    post(frame, { claymail, type: 'link', href: 'javascript:alert(1)' });
    post(frame, { claymail, type: 'link', href: 'file:///etc/passwd' });
    expect(onLink.mock.calls).toEqual([
      ['https://example.com/a'],
      ['mailto:dana@example.com'],
    ]);
  });

  it('ignores messages from other windows and sizes itself', () => {
    const onLink = vi.fn();
    render(
      <MessageBody
        text="hi"
        allowImages={false}
        dark={false}
        onLink={onLink}
      />,
    );
    const frame = screen.getByTitle<HTMLIFrameElement>('Message content');
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            claymail: tokenOf(frame),
            type: 'link',
            href: 'https://evil.example',
          },
          source: window,
        }),
      );
    });
    expect(onLink).not.toHaveBeenCalled();
    post(frame, { claymail: tokenOf(frame), type: 'height', value: 300 });
    expect(frame.style.height).toBe('300px');
  });

  it('gives mail with scripts a usual window until it reports its height', () => {
    render(
      <MessageBody
        html="<div id=a></div><script>go()</script>"
        allowImages={false}
        allowScripts
        dark={false}
        onLink={() => undefined}
      />,
    );
    const frame = screen.getByTitle<HTMLIFrameElement>('Message content');
    expect(frame.style.height).toBe('600px');
    // Never allow-same-origin: that would hand mail the app's own access.
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
  });

  it('hears a frame that reports its height right after mounting', () => {
    // Runs after MessageBody's layout effects and before any passive effect,
    // which is when a short mail can already have reported.
    function Early() {
      useLayoutEffect(() => {
        const frame = screen.getByTitle<HTMLIFrameElement>('Message content');
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { claymail: tokenOf(frame), type: 'height', value: 270 },
            source: frame.contentWindow,
          }),
        );
      }, []);
      return (
        <MessageBody
          html="<p>hi</p>"
          allowImages={false}
          dark={false}
          onLink={() => undefined}
        />
      );
    }
    render(<Early />);
    expect(screen.getByTitle('Message content').style.height).toBe('270px');
  });

  it('never shows images or runs scripts in spam', () => {
    render(
      <MessageBody
        html="<img src='https://t.example/p.gif'><script>go()</script>"
        allowImages
        allowScripts
        spam
        dark={false}
        onLink={() => undefined}
      />,
    );
    const frame = screen.getByTitle<HTMLIFrameElement>('Message content');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('srcdoc')).not.toContain('go()');
    expect(frame.getAttribute('srcdoc')).toContain('img-src data: blob:;');
    expect(screen.queryByRole('button', { name: 'Show images' })).toBeNull();
  });

  it('passes shortcut keys on, but only from its own frame script', () => {
    const onKey = vi.fn();
    render(
      <MessageBody
        text="hi"
        allowImages={false}
        dark={false}
        onKey={onKey}
        onLink={() => undefined}
      />,
    );
    const frame = screen.getByTitle<HTMLIFrameElement>('Message content');
    post(frame, { claymail: 'no', type: 'key', key: 'e', repeat: false });
    post(frame, {
      claymail: tokenOf(frame),
      type: 'key',
      key: 'j',
      repeat: true,
    });
    expect(onKey.mock.calls).toEqual([['j', true]]);
  });

  it('puts the mail back without scripts when another page takes its place', () => {
    vi.useFakeTimers();
    render(
      <MessageBody
        html="<p>Bill</p><script>go()</script>"
        allowImages={false}
        allowScripts
        dark={false}
        onLink={() => undefined}
      />,
    );
    const frame = () => screen.getByTitle<HTMLIFrameElement>('Message content');
    const wait = () =>
      act(() => {
        vi.advanceTimersByTime(5000);
      });
    fireEvent.load(frame());
    post(frame(), { claymail: tokenOf(frame()), type: 'here' });
    wait();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.load(frame()); // now something that doesn't answer
    wait();
    expect(screen.getByRole('alert')).toHaveTextContent(/turned off/);
    expect(frame().getAttribute('srcdoc')).toContain('Bill');
    expect(frame().getAttribute('srcdoc')).not.toContain('go()');
    vi.useRealTimers();
  });

  it('asks first, and counts an allowed sender only when confirmed', () => {
    const onAllow = vi.fn();
    const view = (confirmed: boolean, allowed: boolean, spam = false) => (
      <MessageBody
        html="<p>Hi</p><img src='https://t.example/p.gif'><script>go()</script>"
        allowImages={false}
        spam={spam}
        sender={{ email: 'news@x.example', confirmed, allowed, onAllow }}
        dark={false}
        onLink={() => undefined}
      />
    );
    const runs = () =>
      screen
        .getByTitle('Message content')
        .getAttribute('srcdoc')
        ?.includes('go()');
    const { rerender } = render(view(true, false));
    expect(runs()).toBe(false);
    expect(
      screen.getByText(/Images from the web and scripts are off/),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Allow for this sender' }),
    );
    expect(onAllow).toHaveBeenCalledOnce();
    rerender(view(true, true));
    expect(runs()).toBe(true);
    expect(screen.queryByText(/are off/)).toBeNull();
    // The same address on a mail Gmail couldn't confirm.
    rerender(view(false, true));
    expect(runs()).toBe(false);
    expect(screen.getByText(/You allowed news@x.example, but/)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Allow for this sender' }),
    ).toBeNull();
    rerender(view(true, true, true));
    expect(runs()).toBe(false);
    rerender(view(false, false));
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(runs()).toBe(true);
  });

  it('never offers scripts where no sender is known', () => {
    render(
      <MessageBody
        html="<img src='https://t.example/p.gif'><script>go()</script>"
        allowImages={false}
        dark={false}
        onLink={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show images' }));
    expect(
      screen.getByTitle('Message content').getAttribute('srcdoc'),
    ).not.toContain('go()');
  });
});
