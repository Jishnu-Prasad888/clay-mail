/* eslint-disable @typescript-eslint/no-deprecated -- execCommand is still the only editing API for contenteditable in WebKitGTK/WebView2. */
import { useEffect, useRef, useState } from 'react';
import {
  Bold,
  Italic,
  Link,
  List,
  ListOrdered,
  Quote,
  RemoveFormatting,
  Underline,
} from 'lucide-react';
import { sanitizeHtml } from '../lib/sanitize';
import { escapeHtml } from '../lib/text';

type RichEditorProps = {
  initialHtml: string;
  label: string;
  showToolbar: boolean;
  onChange: (html: string) => void;
  onSubmit?: () => void;
  autoFocus?: boolean;
};

const TOOLS = [
  { command: 'bold', icon: Bold, label: 'Bold (Ctrl+B)' },
  { command: 'italic', icon: Italic, label: 'Italic (Ctrl+I)' },
  { command: 'underline', icon: Underline, label: 'Underline (Ctrl+U)' },
  { command: 'insertUnorderedList', icon: List, label: 'Bulleted list' },
  { command: 'insertOrderedList', icon: ListOrdered, label: 'Numbered list' },
  { command: 'formatBlock:blockquote', icon: Quote, label: 'Quote' },
  { command: 'createLink', icon: Link, label: 'Insert link' },
  {
    command: 'removeFormat',
    icon: RemoveFormatting,
    label: 'Remove formatting',
  },
] as const;

/**
 * A small rich-text editor. It is uncontrolled: initialHtml seeds it once and
 * onChange reports edits.
 */
export function RichEditor({
  initialHtml,
  label,
  showToolbar,
  onChange,
  onSubmit,
  autoFocus,
}: RichEditorProps) {
  const ref = useRef<HTMLDivElement>(null);
  const seeded = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seeded.current) return;
    seeded.current = true;
    // Seeds can hold quoted mail from others; never trust them here.
    el.innerHTML = sanitizeHtml(initialHtml);
    if (autoFocus) {
      el.focus();
      // Put the caret at the very start, above any quote or signature.
      const range = document.createRange();
      range.setStart(el, 0);
      range.collapse(true);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    }
  }, [initialHtml, autoFocus]);

  const [linking, setLinking] = useState<Range>();
  const [url, setUrl] = useState('https://');
  const run = (command: string) => {
    ref.current?.focus();
    if (command === 'createLink') {
      const selection = window.getSelection();
      if (selection?.rangeCount)
        setLinking(selection.getRangeAt(0).cloneRange());
      setUrl('https://');
      return;
    }
    if (command.startsWith('formatBlock:')) {
      document.execCommand('formatBlock', false, command.split(':')[1]);
    } else {
      document.execCommand(command);
    }
    onChange(ref.current?.innerHTML ?? '');
  };

  const insertLink = () => {
    const range = linking;
    setLinking(undefined);
    if (!range || !/^(https?:\/\/.+|mailto:.+)/i.test(url.trim())) return;
    ref.current?.focus();
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    const href = url.trim();
    if (range.collapsed) {
      // Nothing selected: the address itself becomes the link text.
      const safe = escapeHtml(href);
      document.execCommand(
        'insertHTML',
        false,
        `<a href="${safe}">${safe}</a>`,
      );
    } else {
      document.execCommand('createLink', false, href);
    }
    onChange(ref.current?.innerHTML ?? '');
  };

  return (
    <div className="rich-editor">
      <div
        ref={ref}
        className="rich-editor__area"
        contentEditable
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        suppressContentEditableWarning
        onInput={(event) => onChange(event.currentTarget.innerHTML)}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault();
            onSubmit?.();
          }
        }}
        onPaste={(event) => {
          // Paste as plain text unless it's simple, to keep styles sane.
          const html = event.clipboardData.getData('text/html');
          if (html && html.length > 20_000) {
            event.preventDefault();
            document.execCommand(
              'insertText',
              false,
              event.clipboardData.getData('text/plain'),
            );
          }
        }}
      />
      {linking && (
        <form
          className="link-form"
          onSubmit={(event) => {
            event.preventDefault();
            insertLink();
          }}
        >
          <Link size={16} />
          <input
            aria-label="Link address"
            autoFocus
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setLinking(undefined);
              }
            }}
          />
          <button type="submit" className="text-button">
            Apply
          </button>
          <button
            type="button"
            className="text-button"
            onClick={() => setLinking(undefined)}
          >
            Cancel
          </button>
        </form>
      )}
      {showToolbar && (
        <div
          className="rich-editor__toolbar"
          role="toolbar"
          aria-label="Formatting"
        >
          {TOOLS.map(({ command, icon: Icon, label: name }) => (
            <button
              key={command}
              type="button"
              className="icon-button icon-button--small"
              aria-label={name}
              title={name}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => run(command)}
            >
              <Icon size={16} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
