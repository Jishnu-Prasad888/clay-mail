import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { Toast } from '../../hooks/useToasts';

export function Snackbar({
  toast,
  onHide,
}: {
  toast?: Toast;
  onHide: (id: number) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const remaining = useRef(0);
  useEffect(() => {
    if (!toast) return;
    remaining.current = toast.duration ?? (toast.action ? 7000 : 4500);
  }, [toast]);
  useEffect(() => {
    if (!toast || hovered) return;
    const started = Date.now();
    const timer = setTimeout(() => onHide(toast.id), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current -= Date.now() - started;
    };
  }, [toast, hovered, onHide]);
  if (!toast) return null;
  return (
    <div
      key={toast.id}
      className="snackbar"
      role="status"
      aria-live="polite"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <span>{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          className="snackbar__action"
          onClick={() => {
            toast.action?.run();
            onHide(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        className="snackbar__close"
        aria-label="Dismiss"
        onClick={() => onHide(toast.id)}
      >
        <X size={18} />
      </button>
    </div>
  );
}
