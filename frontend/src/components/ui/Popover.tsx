import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { place, useDismiss, type Anchor, type Placement } from './layers';

type PopoverProps = {
  anchor: Anchor;
  placement?: Placement;
  className?: string;
  label: string;
  children: ReactNode;
  onClose: () => void;
  /** Dismiss on outside clicks (default true). */
  outside?: boolean;
  role?: 'dialog' | 'menu' | 'listbox';
  /** Focus the first focusable element on open (default true). */
  autoFocus?: boolean;
};

/** A floating card anchored to a rectangle, rendered in a portal. */
export function Popover({
  anchor,
  placement = 'side',
  className = '',
  label,
  children,
  onClose,
  outside = true,
  role = 'dialog',
  autoFocus = true,
}: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{
    top: number;
    left: number;
    origin: string;
  }>();
  useDismiss(ref, onClose, { outside });

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      // offsetWidth/Height ignore the scale-in animation's transform.
      setPosition(
        place(
          anchor,
          { width: element.offsetWidth, height: element.offsetHeight },
          placement,
        ),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [anchor, placement]);

  useEffect(() => {
    if (!autoFocus) return;
    const element = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    const first =
      element?.querySelector<HTMLElement>('[data-autofocus]') ??
      element?.querySelector<HTMLElement>(
        'input:not([type=hidden]), textarea, [role=menuitem]',
      ) ??
      element?.querySelector<HTMLElement>('button:not([disabled])');
    first?.focus({ preventScroll: true });
    return () => {
      if (previous && document.contains(previous))
        previous.focus({ preventScroll: true });
    };
  }, [autoFocus]);

  return createPortal(
    <div
      ref={ref}
      role={role}
      aria-label={label}
      className={`popover ${className}`}
      data-placed={position !== undefined}
      style={{
        top: position?.top ?? anchor.top,
        left: position?.left ?? anchor.left,
        transformOrigin: position?.origin,
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
