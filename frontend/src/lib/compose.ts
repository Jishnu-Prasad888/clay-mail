import type {
  Account,
  AttachmentInput,
  ComposeInput,
  Message,
} from '../domain';
import { attachmentRefs } from './attachments';
import { formatAddress, parseAddress, splitAddresses } from './format';
import type { MailtoLink } from './mailto';
import { sanitizeDraft, sanitizeHtml } from './sanitize';
import { escapeHtml, htmlToText, textToHtml } from './text';

type RecipientKind = 'to' | 'cc' | 'bcc';

export type ComposeDraft = {
  /** Local id of the window. */
  key: number;
  accountId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  /** Text in the recipient fields that isn't a chip yet. */
  typed?: Partial<Record<RecipientKind, string>>;
  subject: string;
  html: string;
  attachments: AttachmentInput[];
  /** The conversation it belongs to, in the account threadAccountId. */
  threadId?: string;
  threadAccountId?: string;
  inReplyTo?: string;
  references?: string;
  draftId?: string;
  /** Shown as the window title for replies. */
  mode: 'new' | 'reply' | 'all' | 'forward' | 'draft';
  /** Drawn inside its conversation instead of as a floating window. */
  inline?: boolean;
  minimized?: boolean;
};

let nextKey = 1;

/** The recipients of a field, with what is still being typed in it. */
export function recipientsOf(draft: ComposeDraft, kind: RecipientKind) {
  return [...draft[kind], ...splitAddresses(draft.typed?.[kind] ?? '')];
}

/** The draft with everything typed in its recipient fields taken in. */
export function commitTyped(draft: ComposeDraft): ComposeDraft {
  return {
    ...draft,
    to: recipientsOf(draft, 'to'),
    cc: recipientsOf(draft, 'cc'),
    bcc: recipientsOf(draft, 'bcc'),
    typed: undefined,
  };
}

/** What the backend needs to save or send a draft under draftId. */
export function toInput(
  draft: ComposeDraft,
  draftId: string | undefined,
): ComposeInput {
  const { to, cc, bcc } = commitTyped(draft);
  return {
    accountId: draft.accountId,
    to,
    cc,
    bcc,
    subject: draft.subject,
    html: draft.html,
    text: htmlToText(draft.html),
    attachments: draft.attachments,
    // Another account doesn't have this conversation; the headers below still
    // thread the mail for its recipients.
    threadId:
      draft.threadAccountId === draft.accountId ? draft.threadId : undefined,
    inReplyTo: draft.inReplyTo,
    references: draft.references,
    draftId,
  };
}

/** Whether a draft is written in the given conversation. */
export function inConversation(
  draft: ComposeDraft,
  thread: { accountId: string; threadId: string } | undefined,
): boolean {
  return (
    draft.inline === true &&
    draft.threadId === thread?.threadId &&
    draft.threadAccountId === thread?.accountId
  );
}

/** A copy that opens as its own composer, such as after Undo. */
export function reopened(draft: ComposeDraft): ComposeDraft {
  return { ...draft, key: nextKey++, minimized: false };
}

export function signatureHtml(signature: string | undefined): string {
  if (!signature?.trim()) return '';
  return `<br><div class="signature">--<br>${textToHtml(signature)}</div>`;
}

export function newDraft(
  accountId: string,
  signature?: string,
  link?: Partial<MailtoLink>,
): ComposeDraft {
  const body = link?.body ? textToHtml(link.body) : '<br>';
  return {
    key: nextKey++,
    accountId,
    to: link?.to ?? [],
    cc: link?.cc ?? [],
    bcc: link?.bcc ?? [],
    subject: link?.subject ?? '',
    html: `<div>${body}</div>${signatureHtml(signature)}`,
    attachments: [],
    mode: 'new',
  };
}

/**
 * Moves a draft to another account: its signature takes the place of the old
 * one, unless the writer removed that.
 */
export function changeAccount(
  draft: ComposeDraft,
  accountId: string,
  signatures: Readonly<Partial<Record<string, string>>>,
): ComposeDraft {
  const doc = new DOMParser().parseFromString(draft.html, 'text/html');
  const next = signatureHtml(signatures[accountId]);
  const old = Array.from(doc.querySelectorAll('div.signature')).find(
    (n) => !n.closest('.gmail_quote'),
  );
  if (old) {
    const before = old.previousSibling;
    if (before?.nodeName === 'BR') before.remove();
    old.insertAdjacentHTML('beforebegin', next);
    old.remove();
  } else if (next && !signatures[draft.accountId]?.trim()) {
    const quote = doc.querySelector('.gmail_quote');
    if (quote) quote.insertAdjacentHTML('beforebegin', `${next}<br>`);
    else doc.body.insertAdjacentHTML('beforeend', next);
  }
  return { ...draft, accountId, html: doc.body.innerHTML };
}

/** What the writer themself wrote, without signature and quoted history. */
export function ownText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc
    .querySelectorAll('.signature, .gmail_quote, blockquote')
    .forEach((n) => n.remove());
  return htmlToText(doc.body.innerHTML);
}

/** Whether the text speaks of an attachment. */
export function mentionsAttachment(draft: ComposeDraft): boolean {
  return /\b(attach(ed|ing|ments?)?|enclosed)\b/i.test(
    `${draft.mode === 'new' ? draft.subject : ''}\n${ownText(draft.html)}`,
  );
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
      attachments: attachmentRefs(message),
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
  const cc: string[] = [];
  if (mode === 'all') {
    const taken = new Set([
      account.email.toLowerCase(),
      ...to.map((t) => parseAddress(t).email.toLowerCase()),
    ]);
    for (const a of [...(fromMe ? [] : message.to), ...message.cc]) {
      const email = a.email.toLowerCase();
      if (taken.has(email)) continue;
      taken.add(email);
      cc.push(formatAddress(a));
    }
  }
  to = to.filter((t) => !same(parseAddress(t).email, account.email) || fromMe);
  return {
    ...base,
    mode,
    to,
    cc,
    subject: /^re:/i.test(message.subject)
      ? message.subject
      : `Re: ${message.subject}`,
    threadId: message.threadId,
    threadAccountId: account.id,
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
      ? sanitizeDraft(message.bodyHtml)
      : textToHtml(message.bodyText ?? ''),
    attachments: attachmentRefs(message),
    threadId: message.threadId,
    threadAccountId: message.accountId,
    draftId: message.draftId,
    // The last reference is the message it answers.
    inReplyTo: message.references?.trim().split(/\s+/).at(-1),
    references: message.references,
    mode: 'draft',
  };
}
