import { splitAddresses } from './format';

export type MailtoLink = {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
};

/** Decodes %-sequences, leaving broken ones as they are. */
function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text.replace(/(?:%[0-9a-f]{2})+/gi, (part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
  }
}

/**
 * Reads a mailto link (RFC 6068). Other fields, such as attachments, are
 * ignored: a link must not be able to add files.
 */
export function parseMailto(link: string): MailtoLink | undefined {
  const match = /^\s*mailto:([^?]*)(?:\?([^#]*))?/i.exec(link);
  if (!match) return undefined;
  const addresses = (text: string) => splitAddresses(decode(text));
  const result: MailtoLink = {
    to: addresses(match[1]),
    cc: [],
    bcc: [],
    subject: '',
    body: '',
  };
  for (const field of ((match[2] as string | undefined) ?? '').split(/&/)) {
    const at = field.indexOf('=');
    if (at < 0) continue;
    const name = decode(field.slice(0, at)).toLowerCase();
    const value = field.slice(at + 1);
    if (name === 'to' || name === 'cc' || name === 'bcc')
      result[name].push(...addresses(value));
    else if (name === 'subject')
      result.subject = decode(value).replace(/\s+/g, ' ').trim();
    else if (name === 'body') result.body = decode(value);
  }
  return result;
}

/** Where a List-Unsubscribe header leads: a web page first, else a mailto. */
export function unsubscribeLink(
  header: string | undefined,
): string | undefined {
  const links = [...(header ?? '').matchAll(/<\s*([^<>]+?)\s*>/g)].map(
    (m) => m[1],
  );
  return (
    links.find((l) => /^https:\/\//i.test(l)) ??
    links.find((l) => /^http:\/\//i.test(l)) ??
    links.find((l) => /^mailto:/i.test(l))
  );
}
