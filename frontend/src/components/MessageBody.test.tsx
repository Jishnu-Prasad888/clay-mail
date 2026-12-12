import { act, render, screen } from '@testing-library/react';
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
});
