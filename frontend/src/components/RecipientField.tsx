import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { Address } from '../domain';
import {
  displayName,
  formatAddress,
  hasSeparator,
  isEmail,
  parseAddress,
  splitAddresses,
} from '../lib/format';
import { ipc } from '../lib/ipc';

type RecipientFieldProps = {
  label: string;
  value: readonly string[];
  /** What is typed but not a chip yet. */
  text: string;
  onChange: (value: string[], text: string) => void;
  autoFocus?: boolean;
  trailing?: React.ReactNode;
};

/** Recipients as chips, with suggestions from people you've mailed. */
export function RecipientField({
  label,
  value,
  text,
  onChange,
  autoFocus,
  trailing,
}: RecipientFieldProps) {
  const [found, setFound] = useState<{ query: string; people: Address[] }>({
    query: '',
    people: [],
  });
  const [highlight, setHighlight] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const typed = text.trim();
  const shown = typed
    ? found.people.filter(
        (a) =>
          !value.some(
            (v) =>
              parseAddress(v).email.toLowerCase() === a.email.toLowerCase(),
          ),
      )
    : [];
  // A complete address is meant as typed, and suggestions for an earlier text
  // may be someone else: then nothing is preselected.
  const preselect = found.query === typed && !isEmail(typed);
  const picked = highlight >= 0 ? highlight : preselect ? 0 : -1;
  const current = shown[picked] as Address | undefined;

  useEffect(() => {
    const query = typed;
    if (!query) return;
    let live = true;
    const timer = setTimeout(() => {
      ipc.contacts(query).then(
        (people) => {
          if (!live) return;
          setFound({ query, people });
          setHighlight(-1);
        },
        () => undefined,
      );
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [typed]);

  const close = () => {
    setFound({ query: '', people: [] });
    setHighlight(-1);
  };
  const commit = (entered: string) => {
    onChange([...value, ...splitAddresses(entered)], '');
    close();
  };
  const pick = (address: Address) => {
    onChange([...value, formatAddress(address)], '');
    close();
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
                  onChange(
                    value.filter((_, i) => i !== index),
                    text,
                  );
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
          aria-activedescendant={
            current ? `${listId}-${String(picked)}` : undefined
          }
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocus}
          value={text}
          onChange={(event) => {
            const next = event.target.value;
            setHighlight(-1);
            if (hasSeparator(next)) commit(next);
            else onChange([...value], next);
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData('text').trim();
            // Pasted into text being edited: leave that to the browser.
            if (!typed && hasSeparator(pasted)) {
              event.preventDefault();
              commit(pasted);
            }
          }}
          onKeyDown={(event) => {
            if (
              shown.length &&
              (event.key === 'ArrowDown' || event.key === 'ArrowUp')
            ) {
              event.preventDefault();
              setHighlight(
                event.key === 'ArrowDown'
                  ? (picked + 1) % shown.length
                  : (Math.max(picked, 0) - 1 + shown.length) % shown.length,
              );
            } else if (event.ctrlKey || event.metaKey) {
              return;
            } else if (
              (event.key === 'Enter' ||
                (event.key === 'Tab' && !event.shiftKey)) &&
              current
            ) {
              event.preventDefault();
              pick(current);
            } else if (event.key === 'Enter') {
              event.preventDefault();
              if (typed) commit(text);
            } else if (event.key === 'Backspace' && !text && value.length) {
              onChange(value.slice(0, -1), '');
            } else if (event.key === 'Escape' && shown.length) {
              event.stopPropagation();
              close();
            }
          }}
          onBlur={() => {
            // Clicking a suggestion keeps the focus here, so this is leaving.
            if (typed) commit(text);
            else close();
          }}
        />
      </span>
      {trailing}
      {shown.length > 0 && (
        <ul className="suggestions" id={listId} role="listbox">
          {shown.map((address, index) => (
            <li
              key={address.email}
              id={`${listId}-${String(index)}`}
              role="option"
              aria-selected={index === picked}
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
