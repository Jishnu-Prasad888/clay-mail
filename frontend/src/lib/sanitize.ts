import DOMPurify from 'dompurify';

/**
 * Makes untrusted HTML (mail from other people) safe to place in the app's
 * own document, such as the quoted part of a reply in the editor. Email in
 * the reading pane is shown in a sandboxed frame instead.
 */
export function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, {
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
    FORBID_ATTR: ['id', 'class', 'contenteditable', 'autofocus', 'tabindex'],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|data:image\/|cid:)/i,
  });
}
