import type { Account, AttachmentInput, Message } from '../domain';
import { formatAddress } from './format';
import { sanitizeHtml } from './sanitize';
import { escapeHtml, textToHtml } from './text';

export type ComposeDraft = {
  /** Local id of the window. */
  key: number;
  accountId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  attachments: AttachmentInput[];
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  draftId?: string;
  /** Shown as the window title for replies. */
  mode: 'new' | 'reply' | 'all' | 'forward' | 'draft';
  /** Drawn inside its conversation instead of as a floating window. */
  inline?: boolean;
};

let nextKey = 1;

export function signatureHtml(signature: string | undefined): string {
  if (!signature?.trim()) return '';
  return `<br><div class="signature">--<br>${textToHtml(signature)}</div>`;
}

export function newDraft(
  accountId: string,
  signature?: string,
  to: string[] = [],
): ComposeDraft {
  return {
    key: nextKey++,
    accountId,
    to,
    cc: [],
    bcc: [],
    subject: '',
    html: `<div><br></div>${signatureHtml(signature)}`,
    attachments: [],
    mode: 'new',
  };
}

function quoteBody(message: Message): string {
  return message.bodyHtml?.trim()
    ? sanitizeHtml(message.bodyHtml)
    : textToHtml(message.bodyText ?? message.snippet);
}

function attribution(message: Message): string {
  const date = new Date(message.date).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `On ${escapeHtml(date)}, ${escapeHtml(formatAddress(message.from))} wrote:`;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Builds a reply, reply-all or forward of message. */
export function replyDraft(
  message: Message,
  mode: 'reply' | 'all' | 'forward',
  account: Account,
  signature?: string,
): ComposeDraft {
  const base = newDraft(account.id, signature);
  const references = [message.references, message.messageIdHeader]
    .filter(Boolean)
    .join(' ')
    .trim();
  if (mode === 'forward') {
    const header = [
      '---------- Forwarded message ---------',
      `From: ${escapeHtml(formatAddress(message.from))}`,
      `Date: ${escapeHtml(new Date(message.date).toLocaleString())}`,
      `Subject: ${escapeHtml(message.subject)}`,
      `To: ${escapeHtml(message.to.map(formatAddress).join(', '))}`,
      ...(message.cc.length
        ? [`Cc: ${escapeHtml(message.cc.map(formatAddress).join(', '))}`]
        : []),
    ].join('<br>');
    return {
      ...base,
      mode,
      subject: /^fwd?:/i.test(message.subject)
        ? message.subject
        : `Fwd: ${message.subject}`,
      html: `${base.html}<br><div class="gmail_quote">${header}<br><br>${quoteBody(message)}</div>`,
    };
  }
  const fromMe = same(message.from.email, account.email);
  let to = fromMe
    ? message.to.map(formatAddress)
    : (message.replyTo.length ? message.replyTo : [message.from]).map(
        formatAddress,
      );
  let cc: string[] = [];
  if (mode === 'all') {
    const taken = new Set([
      account.email.toLowerCase(),
      ...to.map((t) => t.toLowerCase()),
    ]);
    const others = [...(fromMe ? [] : message.to), ...message.cc].filter(
      (a) => !taken.has(a.email.toLowerCase()) && !same(a.email, account.email),
    );
    cc = others.map(formatAddress);
  }
  to = to.filter(
    (t) => !t.toLowerCase().includes(account.email.toLowerCase()) || fromMe,
  );
  return {
    ...base,
    mode,
    to,
    cc,
    subject: /^re:/i.test(message.subject)
      ? message.subject
      : `Re: ${message.subject}`,
    threadId: message.threadId,
    inReplyTo: message.messageIdHeader,
    references,
    html: `${base.html}<br><div class="gmail_quote"><div>${attribution(message)}</div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${quoteBody(message)}</blockquote></div>`,
  };
}

/** Opens an existing Gmail draft for editing. */
export function editDraft(message: Message): ComposeDraft {
  return {
    key: nextKey++,
    accountId: message.accountId,
    to: message.to.map(formatAddress),
    cc: message.cc.map(formatAddress),
    bcc: message.bcc.map(formatAddress),
    subject: message.subject,
    html: message.bodyHtml?.trim()
      ? sanitizeHtml(message.bodyHtml)
      : textToHtml(message.bodyText ?? ''),
    attachments: [],
    threadId: message.threadId,
    draftId: message.draftId,
    references: message.references,
    mode: 'draft',
  };
}
