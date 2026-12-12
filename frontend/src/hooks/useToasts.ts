import { useCallback, useState } from 'react';

export type Toast = {
  id: number;
  message: string;
  action?: { label: string; run: () => void };
  /** Milliseconds before it hides; errors stay longer. */
  duration?: number;
};

let nextToastId = 1;

/** Toast state: one visible at a time, newest replaces older, like GCal. */
export function useToasts() {
  const [toast, setToast] = useState<Toast>();
  const show = useCallback(
    (message: string, options: Omit<Toast, 'id' | 'message'> = {}) => {
      setToast({ id: nextToastId++, message, ...options });
    },
    [],
  );
  const hide = useCallback(
    (id?: number) =>
      setToast((current) =>
        id === undefined || current?.id === id ? undefined : current,
      ),
    [],
  );
  return { toast, show, hide };
}
