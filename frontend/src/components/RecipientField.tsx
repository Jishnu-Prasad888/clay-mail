import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { Address } from '../domain';
import {
  displayName,
  formatAddress,
  isEmail,
  parseAddress,
} from '../lib/format';
import { ipc } from '../lib/ipc';

type RecipientFieldProps = {
  label: string;
  value: readonly string[];
  onChange: (value: string[]) => void;
  autoFocus?: boolean;
  trailing?: React.ReactNode;
};

/** Recipients as chips, with suggestions from people you've mailed. */
export function RecipientField({
  label,
  value,
  onChange,
  autoFocus,
  trailing,
}: RecipientFieldProps) {
  const [draft, setDraft] = useState('');
  const [suggestions, setSuggestions] = useState<Address[]>([]);
  const [highlight, setHighlight] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const shown = draft.trim() ? suggestions : [];

  useEffect(() => {
    const query = draft.trim();
    if (!query) return;
    let live = true;
    const timer = setTimeout(() => {
      void ipc.contacts(query).then((found) => {
        if (!live) return;
        setSuggestions(
          found.filter(
            (a) =>
              !value.some(
                (v) =>
                  parseAddress(v).email.toLowerCase() === a.email.toLowerCase(),
              ),
          ),
        );
        setHighlight(0);
      });
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [draft, value]);

  const commit = (text: string) => {
    const parts = text
      .split(/[,;\n]/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    onChange([...value, ...parts]);
    setDraft('');
    setSuggestions([]);
  };
  const pick = (address: Address) => {
    onChange([...value, formatAddress(address)]);
    setDraft('');
    setSuggestions([]);
    input.current?.focus();
  };

  return (
    <div className="recipient-field" onClick={() => input.current?.focus()}>
      <span className="recipient-field__label">{label}</span>
      <span className="recipient-field__chips">
        {value.map((item, index) => {
          const address = parseAddress(item);
          const valid = isEmail(item);
          return (
            <span
              key={`${item}-${String(index)}`}
              className="recipient-chip"
              data-invalid={!valid}
              title={valid ? address.email : `${item} isn't a valid address`}
            >
              {displayName(address)}
              <button
                type="button"
                aria-label={`Remove ${address.email}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onChange(value.filter((_, i) => i !== index));
                }}
              >
                <X size={12} />
              </button>
            </span>
          );
        })}
        <input
          ref={input}
          aria-label={label}
          role="combobox"
          aria-expanded={shown.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          autoFocus={autoFocus}
          value={draft}
          onChange={(event) => {
            const text = event.target.value;
            if (/[,;]/.test(text)) commit(text);
            else setDraft(text);
          }}
          onPaste={(event) => {
            const text = event.clipboardData.getData('text');
            if (/[,;\n]/.test(text)) {
              event.preventDefault();
              commit(draft + text);
            }
          }}
          onKeyDown={(event) => {
            if (
              shown.length &&
              (event.key === 'ArrowDown' || event.key === 'ArrowUp')
            ) {
              event.preventDefault();
              setHighlight(
                (h) =>
                  (h + (event.key === 'ArrowDown' ? 1 : -1) + shown.length) %
                  shown.length,
              );
            } else if (
              (event.key === 'Enter' || event.key === 'Tab') &&
              shown.length &&
              draft
            ) {
              event.preventDefault();
              pick(shown[highlight]);
            } else if (
              (event.key === 'Enter' || event.key === 'Tab') &&
              draft.trim()
            ) {
              if (event.key === 'Enter') event.preventDefault();
              commit(draft);
            } else if (event.key === 'Backspace' && !draft && value.length) {
              onChange(value.slice(0, -1));
            } else if (event.key === 'Escape' && shown.length) {
              event.stopPropagation();
              setSuggestions([]);
            }
          }}
          onBlur={() => {
            // Let a click on a suggestion land first.
            setTimeout(() => {
              if (draft.trim()) commit(draft);
              setSuggestions([]);
            }, 150);
          }}
        />
      </span>
      {trailing}
      {shown.length > 0 && (
        <ul className="suggestions" id={listId} role="listbox">
          {shown.map((address, index) => (
            <li
              key={address.email}
              role="option"
              aria-selected={index === highlight}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(address);
              }}
            >
              <strong>
                {address.name?.trim() ? displayName(address) : address.email}
              </strong>
              {address.name && <span className="muted">{address.email}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
