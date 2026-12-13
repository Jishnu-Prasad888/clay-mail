import { describe, expect, it } from 'vitest';
import type { Account, Message } from '../domain';
import { replyDraft } from './compose';
import { buildEmailDoc, fixedViewport, lightOnly } from './emailDoc';
import { dateGroup } from './format';
import { visibleLabelIds } from './labels';
import { findPlaces, places } from './places';
import { sanitizeHtml } from './sanitize';
import { htmlToText, textToHtml } from './text';

const me: Account = {
  id: 'a1',
  email: 'sam@example.com',
  displayName: 'Sam',
  connected: true,
  needsReauth: false,
};

const message: Message = {
  id: 'm1',
  accountId: 'a1',
  threadId: 't1',
  from: { name: 'Priya', email: 'priya@example.com' },
  to: [{ email: 'sam@example.com' }, { name: 'Leo', email: 'leo@example.com' }],
  cc: [{ email: 'ops@example.com' }],
  bcc: [],
  replyTo: [],
  subject: 'Launch plan',
  snippet: 'hello',
  date: '2026-12-10T10:00:00Z',
  labelIds: ['INBOX'],
  unread: false,
  starred: false,
  hasAttachments: false,
  messageIdHeader: '<abc@mail>',
  references: '<root@mail>',
  bodyHtml: '<p onclick="steal()">Hi<script>alert(1)</script></p>',
  bodyLoaded: true,
  attachments: [],
};

describe('replyDraft', () => {
  it('replies to the sender only, threaded', () => {
    const draft = replyDraft(message, 'reply', me);
    expect(draft.to).toEqual(['Priya <priya@example.com>']);
    expect(draft.cc).toEqual([]);
    expect(draft.subject).toBe('Re: Launch plan');
    expect(draft.threadId).toBe('t1');
    expect(draft.inReplyTo).toBe('<abc@mail>');
    expect(draft.references).toBe('<root@mail> <abc@mail>');
  });

  it('reply all copies everyone but me', () => {
    const draft = replyDraft(message, 'all', me);
    expect(draft.to).toEqual(['Priya <priya@example.com>']);
    expect(draft.cc).toEqual(['Leo <leo@example.com>', 'ops@example.com']);
  });

  it('forwards without recipients or thread', () => {
    const draft = replyDraft(message, 'forward', me);
    expect(draft.to).toEqual([]);
    expect(draft.subject).toBe('Fwd: Launch plan');
    expect(draft.threadId).toBeUndefined();
  });

  it('quotes the original without scripts or handlers', () => {
    const draft = replyDraft(message, 'reply', me);
    expect(draft.html).toContain('Hi');
    expect(draft.html).not.toContain('<script');
    expect(draft.html).not.toContain('onclick');
  });
});

describe('sanitizeHtml', () => {
  it('drops dangerous URLs', () => {
    expect(sanitizeHtml('<a href="javascript:alert(1)">x</a>')).not.toContain(
      'javascript',
    );
  });
});

describe('buildEmailDoc', () => {
  const html = '<p>Hello</p><img src="https://tracker.example/p.gif">';

  it('blocks remote images until allowed', () => {
    const blocked = buildEmailDoc(html, undefined, {
      showImages: false,
      showQuoted: false,
      dark: false,
    });
    expect(blocked.blockedImages).toBe(true);
    expect(blocked.html).toContain('img-src data: blob:;');
    const shown = buildEmailDoc(html, undefined, {
      showImages: true,
      showQuoted: false,
      dark: false,
    });
    expect(shown.blockedImages).toBe(false);
    expect(shown.html).toContain('img-src data: blob: https:');
  });

  it("runs only its own nonce script, never the mail's", () => {
    const doc = buildEmailDoc(
      '<a href="https://example.com" onclick="steal()">x</a>',
      undefined,
      {
        showImages: false,
        showQuoted: false,
        dark: false,
      },
    );
    const nonce = /script-src 'nonce-([0-9a-f]{32})'/.exec(doc.html)?.[1];
    expect(nonce).toBeDefined();
    expect(doc.html).not.toContain("'unsafe-inline' 'nonce");
    expect(doc.html.match(/<script/g)).toHaveLength(1);
    expect(doc.html).toContain(`<script nonce="${String(nonce)}">`);
  });

  it('runs mail scripts only when allowed, never against the app', () => {
    const doc = buildEmailDoc(
      '<p>x</p><script>window.ran = 1</script>',
      undefined,
      { showImages: false, showQuoted: false, dark: false, scripts: true },
    );
    expect(doc.html).toContain('window.ran = 1');
    const csp = /content="(default-src[^"]*)"/.exec(doc.html)?.[1] ?? '';
    expect(csp).toContain(
      "script-src 'unsafe-inline' 'unsafe-eval' https: data: blob:;",
    );
    expect(csp).toContain('connect-src https: wss: data: blob:;');
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).not.toContain('wails');
    // The app's own script runs before any of the mail's.
    expect(doc.html.indexOf(doc.token)).toBeLessThan(
      doc.html.indexOf('window.ran'),
    );
  });

  it('removes scripts from mail', () => {
    const doc = buildEmailDoc('<p>x</p><script>alert(1)</script>', undefined, {
      showImages: false,
      showQuoted: false,
      dark: false,
    });
    expect(doc.html).not.toContain('alert(1)');
  });

  it('keeps scripts from the head and from before the content', () => {
    for (const html of [
      '<html><head><script>window.ran = 1</script></head><body onload="go()"><p>x</p></body></html>',
      '<script>window.ran = 1</script><p>x</p>',
    ]) {
      const options = { showImages: false, showQuoted: false, dark: false };
      const on = buildEmailDoc(html, undefined, { ...options, scripts: true });
      expect(on.html).toContain('window.ran = 1');
      expect(on.html.indexOf(on.token)).toBeLessThan(
        on.html.indexOf('window.ran'),
      );
      const off = buildEmailDoc(html, undefined, options);
      expect(off.html).not.toContain('window.ran');
    }
  });

  it("keeps the attributes of the mail's <html>", () => {
    const doc = buildEmailDoc(
      '<html class="dark" dir="rtl"><body>x</body></html>',
      undefined,
      { showImages: false, showQuoted: false, dark: false },
    );
    expect(doc.html).toContain('<html class="dark" dir="rtl"><head>');
  });

  it('is live only when the mail has scripts that run', () => {
    const live = (html: string, scripts = true) =>
      buildEmailDoc(html, undefined, {
        showImages: false,
        showQuoted: false,
        dark: false,
        scripts,
      }).live;
    expect(live('<p>x</p><script>go()</script>')).toBe(true);
    expect(live('<p>x</p><script type="module">go()</script>')).toBe(true);
    expect(live('<body onload="go()">x</body>')).toBe(true);
    expect(live('<p>x</p><script>go()</script>', false)).toBe(false);
    expect(
      live('<script type="application/ld+json">{"a":1}</script><p>x</p>'),
    ).toBe(false);
  });

  it('loads scheme-less and http scripts over https', () => {
    const doc = buildEmailDoc(
      '<p>x</p><script src="//cdn.example/a.js"></script><script src="http://cdn.example/b.js"></script>',
      undefined,
      { showImages: false, showQuoted: false, dark: false, scripts: true },
    );
    expect(doc.html).toContain('src="https://cdn.example/a.js"');
    expect(doc.html).toContain('src="https://cdn.example/b.js"');
  });

  it('trims quoted history in plain text', () => {
    const doc = buildEmailDoc(
      undefined,
      'Thanks!\n\nOn Mon, Priya wrote:\n> earlier',
      {
        showImages: false,
        showQuoted: false,
        dark: false,
      },
    );
    expect(doc.trimmed).toBe(true);
    expect(doc.html).not.toContain('earlier');
  });
});

describe('textToHtml', () => {
  it('links addresses without trailing punctuation', () => {
    expect(textToHtml('See https://dash.example.dev/atlas.')).toBe(
      'See <a href="https://dash.example.dev/atlas">https://dash.example.dev/atlas</a>.',
    );
    expect(textToHtml('(https://en.wikipedia.org/wiki/Foo_(bar))')).toContain(
      'href="https://en.wikipedia.org/wiki/Foo_(bar)"',
    );
    expect(textToHtml('<https://a.example/?x=1&y=2>')).toBe(
      '&lt;<a href="https://a.example/?x=1&amp;y=2">https://a.example/?x=1&amp;y=2</a>&gt;',
    );
  });
});

describe('lightOnly', () => {
  it('switches off dark-mode rules in mail styles', () => {
    const doc = buildEmailDoc(
      '<style>@media (prefers-color-scheme: dark) { .t { color: #eee } } .t { color: #333 }</style><p class="t">Event</p>',
      undefined,
      { showImages: false, showQuoted: false, dark: true },
    );
    expect(doc.html).not.toMatch(/prefers-color-scheme:\s*dark/);
    expect(doc.html).toContain('.t { color: #333 }');
    expect(doc.html).toContain('<meta name="color-scheme" content="light">');
    expect(
      lightOnly('@media screen and (PREFERS-COLOR-SCHEME:DARK){}'),
    ).not.toMatch(/dark\)/i);
  });
});

describe('mail layout', () => {
  const build = (html: string) =>
    buildEmailDoc(html, undefined, {
      showImages: false,
      showQuoted: false,
      dark: true,
    }).html;

  it("keeps the mail's own page background, edge to edge", () => {
    const doc = build(
      '<body bgcolor="#eeeeee" style="color:#111"><table width="600"><tr><td>x</td></tr></table></body>',
    );
    expect(doc).toContain('<body bgcolor="#eeeeee" style="color:#111">');
    expect(doc).not.toContain('padding:16px 20px');
  });

  it('pins viewport-height units, which would grow with the frame', () => {
    expect(fixedViewport('min-height:100vh;height:50dvh')).toBe(
      'min-height:600px;height:300px',
    );
    expect(build('<div style="min-height:100vh">x</div>')).not.toContain(
      '100vh',
    );
  });

  it('gives written mail and small tables a margin', () => {
    expect(build('<p>Hi</p>')).toContain('padding:16px 20px');
    expect(build('<table><tr><td>a</td><td>b</td></tr></table>')).toContain(
      'padding:16px 20px',
    );
  });
});

describe('htmlToText', () => {
  it('keeps table cells apart', () => {
    const text = htmlToText(
      '<table><tr><td>The Overstory</td><td>$18.00</td></tr><tr><td>Shipping</td><td>$4.50</td></tr></table>',
    );
    expect(text).toContain('The Overstory  $18.00');
    expect(text).toContain('Shipping  $4.50');
  });
});

describe('quoted history', () => {
  const show = (html: string) =>
    buildEmailDoc(html, undefined, {
      showImages: false,
      showQuoted: false,
      dark: false,
    });

  it('folds the whole nested history with its introduction', () => {
    const doc = show(
      `<p>Received</p><div class="gmail_quote gmail_quote_container"><div class="gmail_attr">On Wed, Ana wrote:</div><blockquote class="gmail_quote">newest<div class="gmail_quote"><div class="gmail_attr">On Tue, Bo wrote:</div><blockquote class="gmail_quote">oldest</blockquote></div></blockquote></div>`,
    );
    expect(doc.trimmed).toBe(true);
    expect(doc.html).toContain('Received');
    expect(doc.html).not.toMatch(/wrote:|newest|oldest/);
  });

  it('shows forwarded mail', () => {
    const quote =
      '<div class="gmail_quote">---------- Forwarded message ---------<br>the news</div>';
    for (const html of [quote, `<p>FYI</p>${quote}`]) {
      const doc = show(html);
      expect(doc.trimmed).toBe(false);
      expect(doc.html).toContain('the news');
    }
  });

  it('never leaves a blank page', () => {
    const doc = show(
      '<div><br></div><blockquote type="cite">only this</blockquote>',
    );
    expect(doc.trimmed).toBe(false);
    expect(doc.html).toContain('only this');
  });

  it('keeps replies written between quoted parts', () => {
    const doc = show(
      '<div class="gmail_quote">On Wed, Ana wrote:<blockquote class="gmail_quote">q1</blockquote>my answer<blockquote class="gmail_quote">q2</blockquote></div>',
    );
    expect(doc.html).toContain('my answer');
  });
});

describe('visibleLabelIds', () => {
  it('hides Gmail star styles', () => {
    expect(visibleLabelIds(['STARRED', 'YELLOW_STAR', 'Label_7'])).toEqual([
      'Label_7',
    ]);
  });
});

describe('embedded media', () => {
  const show = (html: string) =>
    buildEmailDoc(html, undefined, {
      showImages: true,
      showQuoted: false,
      dark: false,
      scripts: true,
    }).html;

  it('leaves a link where a frame or video was', () => {
    const doc = show(
      '<p>x</p><iframe src="//maps.example/m?a=1&amp;b=2"></iframe><video><source src="https://v.example/a.mp4">old</video>',
    );
    expect(doc).not.toMatch(/<(iframe|video|source)/);
    expect(doc).toContain('href="https://maps.example/m?a=1&amp;b=2"');
    expect(doc).toContain('Open embedded page from maps.example');
    expect(doc).toContain('Open video from v.example');
  });

  it('drops hidden ones and those without a web address', () => {
    const doc = show(
      '<iframe src="https://t.example/1" width="1" height="1"></iframe><iframe src="https://t.example/2" style="display: none"></iframe><iframe src="javascript:go()"></iframe><object data="file:///etc/passwd"></object>',
    );
    expect(doc).not.toContain('in your browser');
    expect(doc).not.toContain('t.example');
  });
});

it('says so when images from stylesheets or srcset are held back', () => {
  const blocked = (html: string) =>
    buildEmailDoc(html, undefined, {
      showImages: false,
      showQuoted: false,
      dark: false,
    }).blockedImages;
  expect(
    blocked('<style>.a{background:url(https://x.example/a.png)}</style><p>'),
  ).toBe(true);
  expect(blocked('<img srcset="https://x.example/a.png 2x">')).toBe(true);
  expect(
    blocked('<style>.a{background:url(data:image/png;base64,AA)}</style><p>'),
  ).toBe(false);
  expect(blocked('<img src="data:image/png;base64,AA//BB">')).toBe(false);
});

describe('dateGroup', () => {
  it('names the stretch of time a mail is from', () => {
    const now = new Date(2026, 11, 13, 9);
    const at = (...parts: [number, number, number, number?]) =>
      dateGroup(new Date(...parts).toISOString(), now);
    expect(at(2026, 11, 13, 1)).toBe('Today');
    expect(at(2026, 11, 14, 1)).toBe('Today'); // a clock that runs ahead
    expect(at(2026, 11, 12, 23)).toBe('Yesterday');
    expect(at(2026, 11, 7)).toBe('Last 7 days');
    expect(at(2026, 11, 6)).toBe('Earlier this month');
    expect(at(2026, 5, 6)).toBe(
      new Date(2026, 5, 6).toLocaleDateString(undefined, { month: 'long' }),
    );
    expect(at(2024, 5, 6)).toBe('2024');
    expect(dateGroup('')).toBe('');
  });
});

describe('findPlaces', () => {
  const label = (id: string, name: string, accountId = 'a1') => ({
    id,
    name,
    accountId,
    type: 'user' as const,
    hidden: false,
    unread: 0,
    total: 0,
  });
  const all = places([me], [label('L1', 'Projects/Atlas')], '');
  const names = (typed: string) => findPlaces(all, typed).map((p) => p.name);

  it('finds folders, labels and settings by the start of a word', () => {
    expect(names('atl')).toEqual(['Projects/Atlas']);
    expect(names('inb')).toEqual(['Inbox']);
    expect(names('lantic')).toEqual([]);
    expect(names('dark')).toEqual(['Appearance']);
    expect(names('settings app')).toEqual(['Appearance']);
  });

  it('puts names before other words, and finds nothing for nothing', () => {
    expect(names('s')[0]).toBe('Starred');
    expect(names(' ')).toEqual([]);
  });

  it('lists every inbox when there are several accounts', () => {
    const two = places([me, { ...me, id: 'a2', email: 'x@y.z' }], [], 'a2');
    expect(findPlaces(two, 'inbox').map((p) => p.name)).toEqual([
      'All inboxes',
      'sam@example.com',
      'x@y.z',
    ]);
  });
});
