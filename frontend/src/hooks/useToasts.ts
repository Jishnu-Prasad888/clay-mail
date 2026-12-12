import { useCallback, useState } from 'react';

export type Toast = {
  id: number;
  message: string;
  action?: { label: string; run: () => void };
  /** Milliseconds before it hides; errors stay longer. */
  duration?: number;
  /** Stays next to later notices: the last chance to undo something. */
  pinned?: boolean;
};

let nextToastId = 1;

/**
 * Toast state, oldest first. The newest replaces the one before it, like in
 * GCal, except that pinned ones stay until their time is up.
 */
export function useToasts() {
  const [toasts, setToasts] = useState<readonly Toast[]>([]);
  const show = useCallback(
    (message: string, options: Omit<Toast, 'id' | 'message'> = {}): number => {
      const id = nextToastId++;
      setToasts((current) => [
        ...current.filter((t) => t.pinned),
        { id, message, ...options },
      ]);
      return id;
    },
    [],
  );
  const hide = useCallback(
    (id: number) => setToasts((current) => current.filter((t) => t.id !== id)),
    [],
  );
  return { toasts, show, hide };
}
