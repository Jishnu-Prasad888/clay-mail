/** Plain text of an HTML fragment, keeping paragraph and line breaks. */
export function htmlToText(html: string): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('style,script,head').forEach((node) => node.remove());
  doc.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  doc.querySelectorAll('li').forEach((li) => li.prepend('• '));
  // Table cells sit side by side; keep their text apart.
  doc.querySelectorAll('td,th').forEach((cell) => cell.append('  '));
  doc
    .querySelectorAll('p,div,li,tr,h1,h2,h3,h4,h5,h6,blockquote,ul,ol')
    .forEach((block) => block.append('\n'));
  return doc.body.textContent
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** HTML for plain text, with line breaks and links kept. */
/** Splits a trailing sentence mark off a URL, keeping balanced brackets. */
function trimUrl(url: string): [string, string] {
  let end = url.length;
  while (end > 0) {
    const last = url[end - 1];
    if ('.,;:!?\'"'.includes(last)) end--;
    else if (
      last === ')' &&
      (url.slice(0, end).match(/\(/g) ?? []).length <
        (url.slice(0, end).match(/\)/g) ?? []).length
    )
      end--;
    else break;
  }
  return [url.slice(0, end), url.slice(end)];
}

/** Escapes plain text and turns web addresses into links. */
export function textToHtml(text: string): string {
  let html = '';
  let at = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"]+/g)) {
    const [url, rest] = trimUrl(match[0]);
    html += escapeHtml(text.slice(at, match.index));
    html += `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>${escapeHtml(rest)}`;
    at = match.index + match[0].length;
  }
  html += escapeHtml(text.slice(at));
  return html.replace(/\r?\n/g, '<br>');
}
