import { escapeHtml, textToHtml } from './text';

/** Messages the frame script sends to the app. */
export type FrameMessage =
  | { claymail: string; type: 'link'; href: string }
  | { claymail: string; type: 'height'; value: number }
  | { claymail: string; type: 'key'; key: string; repeat: boolean }
  | { claymail: string; type: 'here' };

/** Asks the frame whether the mail is still in it; it answers 'here'. */
export const PING = 'claymail-ping';

/**
 * Keys pressed inside a mail that the app's shortcuts get. Deleting and
 * reporting spam are left out: those need a click outside the mail first.
 */
const SHORTCUT_KEYS = 'jkouxegcrafszIUR?/,itdq';

/**
 * The app's script in the mail frame, run first, from the head. It reports link
 * clicks (links open in the default browser), shortcut keys and the content's
 * height, since the frame has no same-origin access.
 *
 * When mail may run its own scripts they share this window, so every message
 * carries a per-message token that only this script knows: it removes its own
 * element before any mail script runs, keeps the token and the parent window in
 * its closure, and builds messages as literals. Links open and keys count only
 * when the user really clicked or typed (isTrusted can't be faked).
 */
const FRAME_SCRIPT = `(function (token, scripts, live, nominal) {
  var self = document.currentScript;
  if (self) self.remove();
  var target = window.parent;
  var closest = Element.prototype.closest;
  var getAttribute = Element.prototype.getAttribute;
  function linkOf(event) {
    var node = event.target;
    if (node && node.nodeType !== 1) node = node.parentElement;
    return node ? closest.call(node, 'a[href], area[href]') : null;
  }
  function open(event) {
    var link = linkOf(event);
    if (!link) return;
    var href = String(getAttribute.call(link, 'href') || '');
    // A script link is a button of the mail's own.
    if (scripts && /^javascript:/i.test(href.replace(/[\\s\\x00-\\x1f]/g, ''))) return;
    event.preventDefault();
    if (/^\\s*#/.test(href)) {
      // Links within the mail. Followed normally they would resolve against
      // the app's address.
      if (href.trim() !== '#') location.hash = href.trim();
      return;
    }
    if (!event.isTrusted) return;
    target.postMessage({ claymail: token, type: 'link', href: href }, '*');
  }
  function key(event) {
    if (!event.isTrusted || event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    var name = event.key;
    if (name !== 'Escape' && (name.length !== 1 || '${SHORTCUT_KEYS}'.indexOf(name) < 0)) return;
    var node = event.target;
    if (node && node.nodeType === 1 && (node.isContentEditable ||
        closest.call(node, 'input, textarea, select, canvas, video, audio'))) return;
    target.postMessage({ claymail: token, type: 'key', key: name, repeat: event.repeat }, '*');
  }
  function asked(event) {
    if (event.source !== target || event.data !== '${PING}') return;
    event.stopImmediatePropagation();
    target.postMessage({ claymail: token, type: 'here' }, '*');
  }
  function middle(event) {
    if (event.button === 1) open(event);
  }
  function stop(event) {
    event.preventDefault();
  }
  var root = document.documentElement;
  var width = window.innerWidth;
  var last = -1;
  var lastStep = 0;
  var repeats = 0;
  var runaway = false;
  var complete = false;
  var moved = false;
  var below = 0;
  var page = false;
  var inner = window.innerHeight;
  // Mail laid out wider than the pane is scaled down to fit, to a readable
  // limit; past that the frame scrolls sideways.
  function fit() {
    var body = document.body;
    if (!body) return;
    body.style.removeProperty('zoom');
    var need = root.scrollWidth;
    var have = root.clientWidth;
    if (have > 0 && need > have + 1)
      body.style.setProperty('zoom', String(Math.max(0.5, have / need)));
  }
  // Whether something in a mail with scripts takes its height from the window:
  // a fixed layer, or boxes that are taller once the page may fill the frame.
  // Sized to their content, such pages collapse to nothing.
  function fillsWindow() {
    var body = document.body;
    var all = Array.prototype.slice.call(body.querySelectorAll('*'), 0, 3000);
    function bottom(element) {
      var box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 ? box.bottom : 0;
    }
    var before = all.map(bottom);
    release(root);
    release(body);
    var fills = all.some(function (element, i) {
      var now = bottom(element);
      if (now > before[i] + 1) return true;
      if (now <= 0) return false;
      var style = getComputedStyle(element);
      return style.position === 'fixed' && style.visibility !== 'hidden' && style.opacity !== '0';
    });
    if (!fills) {
      natural(root);
      natural(body);
    }
    return fills;
  }
  // The height of the content, never of the frame: scrollHeight is at least
  // the frame's own height, so reporting it back would never settle.
  function height() {
    if (!document.body) return;
    var resizing = window.innerHeight !== inner;
    inner = window.innerHeight;
    var value = Math.ceil(root.getBoundingClientRect().height);
    if (live && !page && value < nominal) page = fillsWindow();
    // Such a page gets a window of a usual size, or more if it overflows.
    if (page) value = Math.max(nominal, root.scrollHeight);
    // Positioned content can hang out below the page. It only shows while the
    // frame is too short for it, so remember it once seen.
    if (!page && root.scrollHeight > window.innerHeight + 1)
      below = Math.max(below, root.scrollHeight - value);
    value += below;
    if (root.scrollWidth > root.clientWidth + 1) value += 16;
    if (value === last) return;
    // Layout that still follows the frame's height (from a web stylesheet or
    // a script) grows by the same step forever; stop following it. Images
    // loading one by one, or a window being dragged, also grow in equal steps,
    // so only growth after the page has loaded at a steady width counts. In
    // mail with scripts it must also come with a resize of the frame: rows a
    // script adds to a list are real growth.
    var step = value - last;
    if (complete && !moved) {
      var echo = !live || resizing;
      repeats = echo && step > 0 && step === lastStep ? repeats + 1 : 0;
      if (repeats > (live ? 3 : 20)) runaway = true;
    }
    lastStep = step;
    moved = false;
    if (runaway && step > 0) return;
    last = value;
    target.postMessage({ claymail: token, type: 'height', value: value }, '*');
  }
  function natural(element) {
    element.style.setProperty('height', 'auto', 'important');
    element.style.setProperty('min-height', '0', 'important');
    element.style.setProperty('max-height', 'none', 'important');
  }
  function release(element) {
    element.style.removeProperty('height');
    element.style.removeProperty('min-height');
    element.style.removeProperty('max-height');
  }
  var observer;
  function start() {
    // Inline and important, so no rule in the mail can tie the page's height
    // to the frame's.
    natural(root);
    natural(document.body);
    fit();
    height();
    if (window.ResizeObserver) {
      // Content can arrive late (images, the mail's own scripts) and be wider
      // than what was fitted before.
      if (observer) observer.disconnect();
      observer = new ResizeObserver(function () {
        resized();
        fit();
        height();
      });
      observer.observe(root);
      observer.observe(document.body);
    }
  }
  // A new width is a new layout, not the runaway growth height() guards
  // against: dragging a window edge also changes the height in equal steps.
  function resized() {
    if (window.innerWidth === width) return false;
    width = window.innerWidth;
    moved = true;
    below = 0;
    return true;
  }
  function listen() {
    document.addEventListener('click', open, true);
    document.addEventListener('auxclick', middle, true);
    document.addEventListener('submit', stop, true);
    window.addEventListener('keydown', key);
    window.addEventListener('message', asked, true);
    window.addEventListener('resize', function () {
      if (resized()) fit();
      height();
    });
    window.addEventListener('load', function () {
      complete = true;
      fit();
      last = -1;
      height();
    });
  }
  function whenReady() {
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start);
  }
  listen();
  whenReady();
  // document.write after loading replaces the page and drops every listener,
  // including the ones that keep links from navigating the frame.
  // Fixed layers added late don't resize the page, so watch for those too.
  var timer = 0;
  function rebind() {
    var now = document.documentElement;
    if (!now || now === root) return;
    root = now;
    page = runaway = false;
    below = repeats = 0;
    last = -1;
    listen();
    whenReady();
  }
  if (live) {
    var changes = new MutationObserver(function () {
      rebind();
      if (page || timer) return;
      timer = setTimeout(function () {
        timer = 0;
        height();
        // Measuring touches styles itself; don't react to that.
        changes.takeRecords();
      }, 200);
    });
    changes.observe(document, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class']
    });
  }
})`;

/**
 * Browser storage, cookies and history addresses throw in a sandboxed frame,
 * which stops a script at its first use. Mail gets stand-ins that last as long
 * as the open message.
 */
const SHIM_SCRIPT = `(function () {
  function storage() {
    var items = new Map();
    var api = {
      getItem: function (k) { k = String(k); return items.has(k) ? items.get(k) : null; },
      setItem: function (k, v) { items.set(String(k), String(v)); },
      removeItem: function (k) { items.delete(String(k)); },
      clear: function () { items.clear(); },
      key: function (i) { var k = Array.from(items.keys())[i]; return k === undefined ? null : k; }
    };
    return new Proxy(api, {
      get: function (t, k) {
        if (k === 'length') return items.size;
        if (k in t) return t[k];
        return items.get(String(k));
      },
      set: function (t, k, v) { items.set(String(k), String(v)); return true; },
      deleteProperty: function (t, k) { items.delete(String(k)); return true; },
      has: function (t, k) { return k in t || items.has(String(k)); },
      ownKeys: function () { return Array.from(items.keys()); },
      getOwnPropertyDescriptor: function (t, k) {
        if (items.has(k)) return { value: items.get(k), enumerable: true, configurable: true, writable: true };
      }
    });
  }
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    Object.defineProperty(window, name, { value: storage(), configurable: true });
  });
  var cookies = new Map();
  Object.defineProperty(document, 'cookie', {
    configurable: true,
    get: function () {
      return Array.from(cookies, function (c) { return c[0] + '=' + c[1]; }).join('; ');
    },
    set: function (text) {
      var parts = String(text).split(';');
      var at = parts[0].indexOf('=');
      var name = parts[0].slice(0, Math.max(at, 0)).trim();
      var gone = parts.slice(1).some(function (part) {
        var age = /^\\s*max-age\\s*=\\s*(-?\\d+)/i.exec(part);
        var date = /^\\s*expires\\s*=(.*)/i.exec(part);
        return age ? Number(age[1]) <= 0 : date ? Date.parse(date[1]) <= Date.now() : false;
      });
      if (gone) cookies.delete(name);
      else cookies.set(name, parts[0].slice(at + 1).trim());
    }
  });
  // The frame has no address of its own to change; keep the state.
  ['pushState', 'replaceState'].forEach(function (name) {
    var real = History.prototype[name];
    History.prototype[name] = function (state, title, url) {
      try { return real.call(this, state, title, url); }
      catch (error) { return real.call(this, state, title); }
    };
  });
})`;

function nonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Turns off a stylesheet's dark-mode media queries. An unknown value makes the
 * query never match, so only the mail's light styles apply.
 */
export function lightOnly(css: string): string {
  return css.replace(
    /prefers-color-scheme\s*:\s*dark/gi,
    'prefers-color-scheme: claymail-light-only',
  );
}

/** The window height mail is laid out for when it asks for one. */
export const NOMINAL_HEIGHT = 600;

/**
 * Turns viewport-height units into pixels of a nominal 600px window. The frame
 * is as tall as the mail, so a "100vh" block would grow with it forever.
 */
export function fixedViewport(css: string): string {
  return css.replace(
    /(\d*\.?\d+)[dsl]?vh\b/gi,
    (_, n: string) => `${String((Number(n) * NOMINAL_HEIGHT) / 100)}px`,
  );
}

export type EmailDoc = {
  html: string;
  /** Proves a frame message came from the app's own frame script. */
  token: string;
  /** The mail's own scripts run, and may lay it out to fit a window. */
  live: boolean;
  /** The message references images on the web that were not loaded. */
  blockedImages: boolean;
  /** The mail has scripts, and they were removed. */
  blockedScripts: boolean;
  /** Quoted history was trimmed off the end. */
  trimmed: boolean;
};

const QUOTES =
  '.gmail_quote, .gmail_quote_container, blockquote[type="cite"], .yahoo_quoted';

/** Text that follows node in document order, outside node itself. */
function textAfter(node: Node, root: Node): string {
  let text = '';
  let current: Node | null = node;
  while (current && current !== root) {
    for (let sib = current.nextSibling; sib; sib = sib.nextSibling)
      text += sib.textContent ?? '';
    current = current.parentNode;
  }
  return text.trim();
}

/** Whether the mail still says or shows something. */
function hasContent(body: HTMLElement): boolean {
  const copy = body.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('style,script,title').forEach((n) => n.remove());
  return (
    copy.querySelector('img') !== null ||
    /[^\s\u034f\u200b-\u200f\ufeff]/.test(copy.textContent)
  );
}

/** Whether a quote has replies written between its quoted parts. */
function hasInlineReplies(quote: Element): boolean {
  if (quote.tagName === 'BLOCKQUOTE') return false;
  const copy = quote.cloneNode(true) as Element;
  const first = copy.querySelector('blockquote');
  if (!first) return false;
  copy.querySelectorAll('blockquote').forEach((n) => {
    if (n !== first) n.remove();
  });
  return textAfter(first, copy).length >= 3;
}

function removeQuotes(body: HTMLElement): boolean {
  // Outlook marks where the quote starts; everything after it is history.
  const marker = body.querySelector('#appendonsend, #divRplyFwdMsg');
  if (marker) {
    let cursor: ChildNode | null = marker;
    while (cursor) {
      const next: ChildNode | null = cursor.nextSibling;
      cursor.remove();
      cursor = next;
    }
    return true;
  }
  // Quotes nest, one level per reply. The outermost comes first and holds the
  // whole history along with its "On …, X wrote:" line.
  const quote = Array.from(body.querySelectorAll(QUOTES)).find(
    (n) => textAfter(n, body).length < 3 && !hasInlineReplies(n),
  );
  // A forwarded mail is the point of the message, not history.
  if (!quote || /^\s*-{5,}\s*Forwarded message/i.test(quote.textContent))
    return false;
  quote.remove();
  return true;
}

/** Removes quoted history at the end of a message, like Gmail's "•••". */
function trimQuotes(body: HTMLElement): boolean {
  const before = Array.from(body.cloneNode(true).childNodes);
  if (!removeQuotes(body)) return false;
  if (hasContent(body)) return true;
  // Nothing but the quote: show it rather than a blank page.
  body.replaceChildren(...before);
  return false;
}

function trimTextQuotes(text: string): { text: string; trimmed: boolean } {
  const lines = text.split(/\r?\n/);
  let end = lines.length;
  while (end > 0 && (lines[end - 1].startsWith('>') || !lines[end - 1].trim()))
    end -= 1;
  if (end === lines.length || end === 0) return { text, trimmed: false };
  // Drop the "On …, X wrote:" line that introduces the quote.
  if (end > 0 && /wrote:\s*$/.test(lines[end - 1])) end -= 1;
  const kept = lines.slice(0, end).join('\n').trimEnd();
  return kept.trim() ? { text: kept, trimmed: true } : { text, trimmed: false };
}

/**
 * Whether the mail brings its own page design (a newsletter, a receipt) rather
 * than being written text. Designs run edge to edge; text gets a margin.
 */
function isDesigned(body: HTMLElement): boolean {
  if (
    body.hasAttribute('bgcolor') ||
    body.hasAttribute('background') ||
    /background/i.test(body.getAttribute('style') ?? '')
  )
    return true;
  return Array.from(body.querySelectorAll('table')).some((table) => {
    const style = /(?:^|;)\s*(?:max-)?width\s*:\s*([\d.]+(?:px|%))/i.exec(
      table.getAttribute('style') ?? '',
    )?.[1];
    const width = style ?? table.getAttribute('width') ?? '';
    const size = parseFloat(width);
    return width.endsWith('%') ? size >= 90 : size >= 400;
  });
}

/**
 * The opening tag of the mail's own <html> or <body>, which often carry its
 * background, colors, direction or the classes its styles depend on.
 */
function openTag(element: HTMLElement): string {
  const shell = element.cloneNode(false) as HTMLElement;
  return shell.outerHTML.replace(/<\/(?:html|body)>$/i, '');
}

const EMBEDS = 'iframe,frame,object,embed,video,audio';

/**
 * Frames, video and audio can't run in a mail. Puts a link in the place of
 * those a reader would have seen; the rest, such as tracking frames, go.
 */
function replaceEmbeds(doc: Document) {
  doc.querySelectorAll(EMBEDS).forEach((node) => {
    // Nested ones went with, or show up in, the one around them.
    if (!node.isConnected) return;
    const address =
      node.getAttribute('src') ??
      node.getAttribute('data') ??
      node.querySelector('source[src]')?.getAttribute('src') ??
      '';
    const style = (node.getAttribute('style') ?? '').replace(/\s+/g, '');
    const tiny = ['width', 'height'].some((side) => {
      const size = node.getAttribute(side);
      return size !== null && !size.endsWith('%') && parseFloat(size) <= 2;
    });
    const hidden =
      tiny ||
      node.hasAttribute('hidden') ||
      /display:none|visibility:hidden|(?:^|;)(?:width|height):[01](?:px)?(?:;|$)/i.test(
        style,
      );
    let host = '';
    try {
      const url = new URL(address);
      if (/^https?:$/.test(url.protocol)) host = url.host;
    } catch {
      // Not an address on the web: nothing to open.
    }
    if (hidden || !host) {
      node.remove();
      return;
    }
    const kind =
      node.tagName === 'VIDEO'
        ? 'video'
        : node.tagName === 'AUDIO'
          ? 'audio'
          : 'embedded page';
    const link = doc.createElement('a');
    link.href = address;
    link.className = 'claymail-embed';
    link.textContent = `Open ${kind} from ${host} in your browser`;
    node.replaceWith(link);
  });
}

/** Whether the mail has scripts to run, not just data such as JSON-LD. */
function hasScripts(doc: Document): boolean {
  return (
    doc.body.hasAttribute('onload') ||
    Array.from(doc.querySelectorAll('script')).some((n) =>
      /^\s*(?:module|(?:text|application)\/(?:javascript|ecmascript|babel)|$)/i.test(
        n.getAttribute('type') ?? '',
      ),
    )
  );
}

export type EmailDocOptions = {
  showImages: boolean;
  showQuoted: boolean;
  dark: boolean;
  /** Let the mail run its own scripts, still inside the sandboxed frame. */
  scripts?: boolean;
};

/**
 * A self-contained document for a sandboxed iframe (allow-scripts only, so it
 * has an opaque origin and can't reach the app). Remote images load only when
 * allowed; the mail's own scripts run only when allowed, and even then can't
 * reach the app's scheme, open windows, submit forms or load frames.
 */
export function buildEmailDoc(
  bodyHtml: string | undefined,
  bodyText: string | undefined,
  options: EmailDocOptions,
): EmailDoc {
  const scripts = options.scripts ?? false;
  let content: string;
  let blockedImages = false as boolean;
  let trimmed = false;
  let isPlain = false;
  let designed = false;
  let head = '';
  let body = '<body>';
  let root = '<html>';
  let live = false;
  let blockedScripts = false;
  if (bodyHtml?.trim()) {
    const doc = new DOMParser().parseFromString(bodyHtml, 'text/html');
    blockedScripts = !scripts && hasScripts(doc);
    doc
      .querySelectorAll(
        `${scripts ? '' : 'script,'}meta,base,link[rel="import"]`,
      )
      .forEach((n) => n.remove());
    // The frame always has a script of the app's, so the browser would hide
    // the mail's fallback for readers without scripts.
    if (!scripts)
      doc.querySelectorAll('noscript').forEach((n) => {
        n.replaceWith(...n.childNodes);
      });
    // "//host/x" takes the page's scheme, which here is the app's own. Scripts
    // only load over https.
    for (const name of ['src', 'href', 'data', 'background'])
      doc.querySelectorAll(`[${name}^="//"]`).forEach((n) => {
        n.setAttribute(name, `https:${n.getAttribute(name) ?? ''}`);
      });
    replaceEmbeds(doc);
    doc.querySelectorAll('script[src^="http:" i]').forEach((n) => {
      n.setAttribute(
        'src',
        (n.getAttribute('src') ?? '').replace(/^http:/i, 'https:'),
      );
    });
    if (!options.showQuoted) trimmed = trimQuotes(doc.body);
    doc
      .querySelectorAll('img[src], [background], [style*="url("]')
      .forEach((node) => {
        const src =
          node.getAttribute('src') ?? node.getAttribute('background') ?? '';
        const style = node.getAttribute('style') ?? '';
        if (/^https?:/i.test(src) || /url\(\s*['"]?https?:/i.test(style))
          blockedImages = true;
      });
    if (
      Array.from(doc.querySelectorAll('style')).some((n) =>
        /url\(\s*['"]?(?:https?:)?\/\//i.test(n.textContent),
      ) ||
      Array.from(doc.querySelectorAll('img[srcset], source[srcset]')).some(
        (n) =>
          /(?:^|[\s,])(?:https?:)?\/\//i.test(n.getAttribute('srcset') ?? ''),
      )
    )
      blockedImages = true;
    // Mail is drawn on white, like Gmail does. Its own dark-mode rules would
    // follow the system theme and turn its text light on that white page.
    doc.querySelectorAll('style').forEach((style) => {
      style.textContent = fixedViewport(lightOnly(style.textContent));
    });
    doc.querySelectorAll('[style*="vh" i]').forEach((node) => {
      node.setAttribute(
        'style',
        fixedViewport(node.getAttribute('style') ?? ''),
      );
    });
    // Scripts written before any content end up in the head too, so the head's
    // scripts and styles come along, in order.
    head = Array.from(
      doc.head.querySelectorAll('style,script,link[rel~="stylesheet" i]'),
    )
      .map((n) => n.outerHTML)
      .join('\n');
    content = doc.body.innerHTML;
    designed = isDesigned(doc.body);
    body = openTag(doc.body);
    root = openTag(doc.documentElement);
    live = scripts && hasScripts(doc);
  } else {
    isPlain = true;
    let text = bodyText ?? '';
    if (!options.showQuoted) {
      const result = trimTextQuotes(text);
      text = result.text;
      trimmed = result.trimmed;
    }
    content = `<div class="plain">${textToHtml(text)}</div>`;
  }
  const imgSrc = options.showImages
    ? 'data: blob: https: http: cid:'
    : 'data: blob:';
  const scriptNonce = nonce();
  const token = nonce();
  // With mail scripts off only the nonce runs (a nonce also disables inline
  // handlers and javascript: links). With them on, scripts may come inline or
  // from the web and may fetch from the web, but never from the app's own
  // scheme: that is what keeps them away from the app.
  const scriptSrc = scripts
    ? "'unsafe-inline' 'unsafe-eval' https: data: blob:"
    : `'nonce-${scriptNonce}'`;
  const connectSrc = scripts ? 'https: wss: data: blob:' : "'none'";
  // A blob worker inherits this policy.
  const workerSrc = scripts ? 'blob:' : "'none'";
  const csp = `default-src 'none'; script-src ${scriptSrc}; connect-src ${connectSrc}; img-src ${imgSrc}; style-src 'unsafe-inline' ${options.showImages ? 'https:' : ''}; font-src data: ${options.showImages ? 'https:' : ''}; media-src 'none'; frame-src 'none'; worker-src ${workerSrc}; form-action 'none'`;
  const frameScript = `<script nonce="${scriptNonce}">${FRAME_SCRIPT}('${token}',${String(scripts)},${String(live)},${String(NOMINAL_HEIGHT)});</script>${scripts ? `<script>${SHIM_SCRIPT}();</script>` : ''}`;
  const plainColors = options.dark
    ? 'color:#e4e4e7;background:transparent;color-scheme:dark;'
    : 'color:#17171a;background:transparent;';
  const html = `<!doctype html>${root}<head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">
<meta name="color-scheme" content="${options.dark && isPlain ? 'dark' : 'light'}">
${frameScript}
<style>
html,body{margin:0;padding:0}
html{color-scheme:${options.dark && isPlain ? 'dark' : 'light'}}
body{font:14px/1.55 'Inter Variable',Inter,system-ui,Roboto,Arial,sans-serif;overflow-wrap:anywhere;${isPlain ? plainColors : 'color:#222;background:#fff;'}}
${isPlain || designed ? '' : options.dark ? 'body{padding:16px 20px}' : 'body{padding:2px}'}
.plain{white-space:normal;font-family:inherit}
.plain a,a{color:${options.dark && isPlain ? '#8ab4ff' : '#1f5fcc'}}
img{max-width:100%;height:auto}
.claymail-embed{display:inline-block;margin:8px 0;padding:10px 14px;border:1px solid #c4c7c5;border-radius:8px;background:#fff;font:500 14px/1.4 Roboto,Arial,sans-serif;text-decoration:none}
table,div,p,section,article{max-width:100%}
pre{white-space:pre-wrap}
blockquote{margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex}
</style>
${head}</head>${body}${content}
<div style="clear:both"></div></body></html>`;
  return {
    html,
    token,
    live,
    blockedImages: blockedImages && !options.showImages,
    blockedScripts,
    trimmed,
  };
}
