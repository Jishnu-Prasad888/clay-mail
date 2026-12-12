import { describe, expect, it } from 'vitest';
import type { Account, Message } from '../domain';
import {
  changeAccount,
  editDraft,
  mentionsAttachment,
  newDraft,
  replyDraft,
  toInput,
} from './compose';
import {
  formatAddress,
  hasSeparator,
  isEmail,
  parseAddress,
  splitAddresses,
} from './format';
import { userLabels } from './labels';
import { parseMailto, unsubscribeLink } from './mailto';
import { sanitizeDraft } from './sanitize';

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
  from: { name: 'Doe, Jane', email: 'jane@example.com' },
  to: [{ name: 'Team', email: 'team@example.com' }],
  cc: [{ email: 'Team@example.com' }, { email: 'ops@example.com' }],
  bcc: [],
  replyTo: [{ name: 'Team', email: 'team@example.com' }],
  subject: 'Plan',
  snippet: '',
  date: '2026-12-10T10:00:00Z',
  labelIds: [],
  unread: false,
  starred: false,
  hasAttachments: true,
  messageIdHeader: '<b@x>',
  references: '<a@x>',
  bodyHtml: '<p>Hi</p>',
  bodyLoaded: true,
  attachments: [
    {
      id: 'att',
      partId: '1',
      filename: 'plan.pdf',
      mimeType: 'application/pdf',
      size: 9,
      inline: false,
    },
    {
      id: 'img',
      partId: '2',
      filename: 'logo.png',
      mimeType: 'image/png',
      size: 5,
      inline: true,
    },
  ],
};
const file = {
  name: 'plan.pdf',
  mimeType: 'application/pdf',
  size: 9,
  accountId: 'a1',
  messageId: 'm1',
  attachmentId: 'att',
};

describe('addresses', () => {
  it('keeps names with commas, quotes and colons whole', () => {
    for (const name of ['Doe, Jane', 'A "B" C', 'Team: Ops', 'José', 'x\\y']) {
      const text = formatAddress({ name, email: 'j@example.com' });
      expect(parseAddress(text)).toEqual({ name, email: 'j@example.com' });
      expect(splitAddresses(`${text}, b@example.com`)).toEqual([
        text,
        'b@example.com',
      ]);
      expect(isEmail(text)).toBe(true);
    }
    expect(formatAddress({ name: 'Jane Doe', email: 'j@x.io' })).toBe(
      'Jane Doe <j@x.io>',
    );
  });

  it('splits pasted lists, also after a stray quote', () => {
    expect(splitAddresses('a@x.io; b@x.io\r\n"c@x.io\nd@x.io,')).toEqual([
      'a@x.io',
      'b@x.io',
      '"c@x.io',
      'd@x.io',
    ]);
    expect(hasSeparator('"Doe, Jane')).toBe(false);
    expect(hasSeparator('a@x.io,')).toBe(true);
  });
});

describe('composing', () => {
  it('copies nobody twice in a reply to all', () => {
    const draft = replyDraft(message, 'all', me);
    expect(draft.to).toEqual(['Team <team@example.com>']);
    expect(draft.cc).toEqual(['ops@example.com']);
  });

  it('takes files along when forwarding and reopening a draft', () => {
    expect(replyDraft(message, 'forward', me).attachments).toEqual([file]);
    expect(replyDraft(message, 'reply', me).attachments).toEqual([]);
    const draft = editDraft({ ...message, draftId: 'd1' });
    expect(draft.attachments).toEqual([file]);
    expect(draft.inReplyTo).toBe('<a@x>');
  });

  it('counts what is typed but not a chip yet', () => {
    const draft = {
      ...newDraft('a1'),
      to: ['a@x.io'],
      typed: { to: ' b@x.io ' },
    };
    expect(toInput(draft, 'd9')).toMatchObject({
      to: ['a@x.io', 'b@x.io'],
      draftId: 'd9',
    });
  });

  it('swaps the signature and leaves the conversation with the account', () => {
    const signatures = { a1: 'Sam at home', a2: 'Sam, Northwind' };
    const draft = replyDraft(message, 'reply', me, signatures.a1);
    // As the editor hands it back after typing.
    draft.html = sanitizeDraft(draft.html);
    const work = changeAccount(draft, 'a2', signatures);
    expect(work.html).toContain('Sam, Northwind');
    expect(work.html).not.toContain('Sam at home');
    expect(work.html.indexOf('Northwind')).toBeLessThan(
      work.html.indexOf('gmail_quote'),
    );
    expect(toInput(work, undefined).threadId).toBeUndefined();
    expect(toInput(work, undefined).inReplyTo).toBe('<b@x>');
    const back = changeAccount(work, 'a1', signatures);
    expect(toInput(back, undefined).threadId).toBe('t1');
    expect(back.html).toBe(draft.html);
    // A signature the writer removed doesn't come back.
    const bare = { ...draft, html: '<p>Hi</p>' };
    expect(changeAccount(bare, 'a2', signatures).html).toBe('<p>Hi</p>');
    expect(changeAccount(bare, 'a2', { a2: 'Sam' }).html).toContain('Sam');
  });

  it('notices a forgotten attachment, not one in the quoted mail', () => {
    const draft = newDraft('a1');
    const says = (html: string) => mentionsAttachment({ ...draft, html });
    expect(says('<p>The plan is attached.</p>')).toBe(true);
    expect(says('<p>Hi</p><div class="gmail_quote">see attached</div>')).toBe(
      false,
    );
    expect(says('<p>He attaches importance to it</p>')).toBe(false);
  });
});

describe('links', () => {
  it('reads every field of a mailto link', () => {
    expect(
      parseMailto(
        'mailto:a@x.io,%22Doe%2C%20Jane%22%20%3Cj@x.io%3E?cc=c@x.io&Subject=Hi%20there%0D%0ABcc:%20evil@x.io&body=One%0ATwo+3&attach=/etc/passwd&to=d@x.io',
      ),
    ).toEqual({
      to: ['a@x.io', '"Doe, Jane" <j@x.io>', 'd@x.io'],
      cc: ['c@x.io'],
      bcc: [],
      subject: 'Hi there Bcc: evil@x.io',
      body: 'One\nTwo+3',
    });
  });

  it('survives broken escapes', () => {
    expect(parseMailto('mailto:a@x.io?subject=100%&body=%E0%A4%A')).toEqual({
      to: ['a@x.io'],
      cc: [],
      bcc: [],
      subject: '100%',
      body: '%E0%A4%A',
    });
    expect(parseMailto('https://x.io')).toBeUndefined();
    expect(parseMailto('')).toBeUndefined();
  });

  it('unsubscribes on the web first', () => {
    expect(
      unsubscribeLink('<mailto:leave@x.io>, <https://x.io/leave?a=1>'),
    ).toBe('https://x.io/leave?a=1');
    expect(unsubscribeLink('<mailto:leave@x.io>')).toBe('mailto:leave@x.io');
    expect(unsubscribeLink('<javascript:alert(1)>')).toBeUndefined();
    expect(unsubscribeLink(undefined)).toBeUndefined();
  });
});

it('keeps labels of the same name in two accounts apart', () => {
  const label = (accountId: string, id: string, name: string) => ({
    id,
    accountId,
    name,
    type: 'user' as const,
    unread: 0,
    total: 0,
    hidden: false,
  });
  const labels = [
    label('a1', 'Label_1', 'Bills'),
    label('a2', 'Label_1', 'Bills'),
    label('a2', 'Label_2', 'Work'),
  ];
  const accounts = [me, { ...me, id: 'a2', email: 'sam@work.example' }];
  expect(userLabels(labels, accounts, '').map((l) => l.title)).toEqual([
    'Bills (sam@example.com)',
    'Bills (sam@work.example)',
    'Work',
  ]);
  expect(userLabels(labels, accounts, 'a1').map((l) => l.title)).toEqual([
    'Bills',
  ]);
});
