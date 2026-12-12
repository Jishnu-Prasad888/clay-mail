import { useRef, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { Popover } from './Popover';
import { anchorOf, type Anchor } from './layers';

export type MenuItem =
  | {
      /** Tells items with the same label apart. */
      key?: string;
      label: string;
      hint?: string;
      icon?: ReactNode;
      checked?: boolean;
      disabled?: boolean;
      danger?: boolean;
      onSelect: () => void;
    }
  | 'divider';

type MenuProps = {
  anchor: Anchor;
  label: string;
  items: readonly MenuItem[];
  onClose: () => void;
  className?: string;
  /** Extra content above the items, such as a color palette. */
  header?: ReactNode;
};

/** A dropdown list of actions with arrow-key navigation. */
export function Menu({
  anchor,
  label,
  items,
  onClose,
  className = '',
  header,
}: MenuProps) {
  const list = useRef<HTMLDivElement>(null);
  const move = (direction: 1 | -1) => {
    const buttons = Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>(
        '[role=menuitem]:not(:disabled)',
      ) ?? [],
    );
    if (buttons.length === 0) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(index + direction + buttons.length) % buttons.length].focus();
  };
  return (
    <Popover
      anchor={anchor}
      placement="below"
      label={label}
      role="menu"
      className={`menu ${className}`}
      onClose={onClose}
    >
      {header}
      <div
        ref={list}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            move(1);
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            move(-1);
          } else if (event.key === 'Tab') {
            onClose();
          }
        }}
      >
        {items.map((item, index) =>
          item === 'divider' ? (
            <hr key={`divider-${String(index)}`} />
          ) : (
            <button
              key={item.key ?? item.label}
              type="button"
              role="menuitem"
              className="menu__item"
              data-danger={item.danger}
              data-checked={item.checked}
              disabled={item.disabled}
              onClick={() => {
                onClose();
                item.onSelect();
              }}
            >
              {item.icon !== undefined || item.checked !== undefined ? (
                <span className="menu__icon">
                  {item.checked ? <Check size={18} /> : item.icon}
                </span>
              ) : null}
              <span className="menu__label">{item.label}</span>
              {item.hint && <kbd>{item.hint}</kbd>}
            </button>
          ),
        )}
      </div>
    </Popover>
  );
}

/** A button that opens a Menu below itself. */
export function MenuButton({
  label,
  items,
  children,
  className,
  title,
}: {
  label: string;
  items: readonly MenuItem[] | (() => readonly MenuItem[]);
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  const [anchor, setAnchor] = useState<Anchor>();
  return (
    <>
      <button
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={anchor !== undefined}
        aria-label={label}
        title={title ?? label}
        onClick={(event) =>
          setAnchor((current) =>
            current ? undefined : anchorOf(event.currentTarget),
          )
        }
      >
        {children}
      </button>
      {anchor && (
        <Menu
          anchor={anchor}
          label={label}
          items={typeof items === 'function' ? items() : items}
          onClose={() => setAnchor(undefined)}
        />
      )}
    </>
  );
}
