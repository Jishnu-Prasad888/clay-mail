import DOMPurify from 'dompurify';

const RULES = {
  FORBID_TAGS: [
    'style',
    'link',
    'meta',
    'base',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'iframe',
    'object',
    'embed',
    'svg',
    'math',
  ],
  FORBID_ATTR: ['id', 'contenteditable', 'autofocus', 'tabindex'],
  ALLOW_DATA_ATTR: false,
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|data:image\/|cid:)/i,
};

/**
 * Makes untrusted HTML (mail from other people) safe to place in the app's
 * own document, such as the quoted part of a reply in the editor. Email in
 * the reading pane is shown in a sandboxed frame instead.
 */
export function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    ...RULES,
    FORBID_ATTR: [...RULES.FORBID_ATTR, 'class'],
  });
}

// Classes the app itself puts in a message, so that it and other mail
// programs can tell the signature and the quoted history from the text.
const OWN_CLASSES = ['signature', 'gmail_quote'];

/** Like sanitizeHtml, for a message being written: keeps the app's marks. */
export function sanitizeDraft(html: string): string {
  const body = DOMPurify.sanitize(html, { ...RULES, RETURN_DOM: true });
  if (!body) return '';
  body.querySelectorAll('[class]').forEach((node) => {
    const kept = OWN_CLASSES.filter((name) => node.classList.contains(name));
    if (kept.length) node.className = kept.join(' ');
    else node.removeAttribute('class');
  });
  return body.innerHTML;
}
