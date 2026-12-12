import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { Toast } from '../../hooks/useToasts';

/** The notices on screen, one below the other. */
export function Snackbars({
  toasts,
  onHide,
}: {
  toasts: readonly Toast[];
  onHide: (id: number) => void;
}) {
  return (
    <div className="snackbars" role="status" aria-live="polite">
      {toasts.map((toast) => (
        // Keyed, so a pause or the time left never carries over to the next.
        <Snackbar key={toast.id} toast={toast} onHide={onHide} />
      ))}
    </div>
  );
}

function Snackbar({
  toast,
  onHide,
}: {
  toast: Toast;
  onHide: (id: number) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const remaining = useRef(toast.duration ?? (toast.action ? 7000 : 4500));
  // A pinned notice ends with the undo it offers; waiting doesn't extend that.
  const paused = hovered && !toast.pinned;
  useEffect(() => {
    if (paused) return;
    const started = Date.now();
    const timer = setTimeout(() => onHide(toast.id), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current -= Date.now() - started;
    };
  }, [toast.id, paused, onHide]);
  return (
    <div
      className="snackbar"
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
