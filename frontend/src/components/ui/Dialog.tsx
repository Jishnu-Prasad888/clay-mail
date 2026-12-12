import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDismiss } from './layers';

type DialogProps = {
  label: string;
  title?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  onClose: () => void;
  className?: string;
  /** Clicking the scrim closes the dialog (default true). */
  dismissible?: boolean;
};

/** A centred modal with a scrim, focus trap and Escape to close. */
export function Dialog({
  label,
  title,
  children,
  actions,
  onClose,
  className = '',
  dismissible = true,
}: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose, { outside: dismissible, escape: dismissible });

  useEffect(() => {
    const element = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    const first =
      element?.querySelector<HTMLElement>('[data-autofocus]') ??
      element?.querySelector<HTMLElement>(
        'input:not([type=hidden]):not([type=radio]), input[type=radio]:checked, textarea',
      ) ??
      element?.querySelector<HTMLElement>('button:not([disabled])');
    first?.focus({ preventScroll: true });
    return () => {
      if (previous && document.contains(previous))
        previous.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div className="scrim">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={`dialog ${className}`}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          const focusable = Array.from(
            ref.current?.querySelectorAll<HTMLElement>(
              'button:not([disabled]), input:not([disabled]), textarea, select, a[href], [tabindex]:not([tabindex="-1"])',
            ) ?? [],
          );
          if (focusable.length === 0) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        {title && <h2 className="dialog__title">{title}</h2>}
        <div className="dialog__body">{children}</div>
        {actions && <footer className="dialog__actions">{actions}</footer>}
      </div>
    </div>,
    document.body,
  );
}
