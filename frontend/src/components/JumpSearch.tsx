import { useEffect, useId, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { Account, Label } from '../domain';
import { findPlaces, places, type Place } from '../lib/places';
import type { View } from './Sidebar';
import { hasOpenLayer } from './ui/layers';

type JumpSearchProps = {
  accounts: readonly Account[];
  labels: readonly Label[];
  scope: string;
  scopeName: string;
  query: string;
  /** Goes up each time the field should take the focus. */
  focus: number;
  onSearch: (query: string) => void;
  /** Leaves the search results. */
  onClose: () => void;
  onView: (view: View) => void;
};

/** What shows before anything is typed. */
const USUAL = [
  'inbox/all',
  'folder/INBOX',
  'folder/STARRED',
  'folder/DRAFT',
  'queue/pending',
  'settings/accounts',
];

/** Searches mail, and jumps to a folder, label or setting by its name. */
export function JumpSearch({
  accounts,
  labels,
  scope,
  scopeName,
  query,
  focus,
  onSearch,
  onClose,
  onView,
}: JumpSearchProps) {
  const [draft, setDraft] = useState(query);
  const [syncedQuery, setSyncedQuery] = useState(query);
  if (syncedQuery !== query) {
    setSyncedQuery(query);
    setDraft(query);
  }
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    if (focus > 0) input.current?.focus();
  }, [focus]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey)
        return;
      if (event.key.toLowerCase() !== 'k' || hasOpenLayer()) return;
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const text = draft.trim();
  const all = open ? places(accounts, labels, scope) : [];
  const found = text
    ? findPlaces(all, text).slice(0, 6)
    : all.filter((p) => USUAL.includes(p.key));
  // Searching mail comes first, so Enter does what it says in the field.
  const options: (Place | 'search')[] = text ? ['search', ...found] : found;
  const current = Math.min(at, options.length - 1);

  const search = () => {
    setOpen(false);
    if (text) onSearch(text);
    else clear();
  };
  const clear = () => {
    setDraft('');
    setAt(0);
    if (query) onClose();
  };
  const choose = (option: Place | 'search') => {
    if (option === 'search') return search();
    setOpen(false);
    setDraft('');
    input.current?.blur();
    onView(option.view);
  };

  return (
    <form
      className="jump"
      role="search"
      data-open={open && options.length > 0}
      onSubmit={(event) => {
        event.preventDefault();
        search();
      }}
    >
      <div
        className="jump__field"
        onMouseDown={(event) => {
          // The buttons act on what is typed, which leaving the field clears.
          if (event.target !== input.current) event.preventDefault();
        }}
      >
        <button type="submit" className="jump__icon" aria-label="Search">
          <Search size={15} />
        </button>
        <input
          ref={input}
          type="search"
          aria-label="Search mail"
          aria-autocomplete="list"
          aria-controls={open ? id : undefined}
          aria-activedescendant={
            open && options.length > 0 ? `${id}-${String(current)}` : undefined
          }
          placeholder={`Search ${scopeName} or jump to…`}
          autoComplete="off"
          spellCheck={false}
          value={draft}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            setDraft(query);
          }}
          onClick={() => setOpen(true)}
          onChange={(event) => {
            setDraft(event.target.value);
            setOpen(true);
            setAt(0);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              clear();
              event.currentTarget.blur();
            } else if (
              (event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
              options.length > 0
            ) {
              event.preventDefault();
              if (!open) return setOpen(true);
              const step = event.key === 'ArrowDown' ? 1 : -1;
              setAt((current + step + options.length) % options.length);
            } else if (event.key === 'Enter' && open && options.length > 0) {
              event.preventDefault();
              choose(options[current]);
            }
          }}
        />
        {draft ? (
          <button
            type="button"
            className="jump__icon"
            aria-label="Clear search"
            onClick={clear}
          >
            <X size={15} />
          </button>
        ) : (
          <kbd>Ctrl K</kbd>
        )}
      </div>
      {open && options.length > 0 && (
        <ul
          id={id}
          className="jump__list"
          role="listbox"
          aria-label="Suggestions"
          // Keeps the focus, and so the list, until the click lands.
          onMouseDown={(event) => event.preventDefault()}
        >
          {!text && (
            <li className="jump__heading" role="presentation">
              Jump to
            </li>
          )}
          {options.map((option, index) => {
            const Icon = option === 'search' ? Search : option.icon;
            return (
              <li
                key={option === 'search' ? option : option.key}
                id={`${id}-${String(index)}`}
                role="option"
                aria-selected={index === current}
                onMouseMove={() => setAt(index)}
                onClick={() => choose(option)}
              >
                <Icon size={15} />
                <span>
                  {option === 'search'
                    ? `Search mail for “${text}”`
                    : option.name}
                </span>
                {option !== 'search' && <small>{option.group}</small>}
              </li>
            );
          })}
        </ul>
      )}
    </form>
  );
}
