import { useEffect, useRef, useState } from 'react';
import type { Account, AuthProgress } from '../../domain';
import { errorMessage } from '../../lib/error';
import { ipc } from '../../lib/ipc';

export type Stage = AuthProgress['stage'] | 'idle';
export type SignInState = Omit<AuthProgress, 'stage'> & { stage: Stage };

/**
 * Runs a sign-in and shows each stage live: waiting for the browser, the
 * token exchange, then the first sync. Cancel works at any point.
 */
export function useSignIn(onSignedIn: (account: Account) => void) {
  const [progress, setProgress] = useState<SignInState>({ stage: 'idle' });
  const cancelRef = useRef<() => void>(undefined);
  // Several screens use this hook; each follows only the sign-in it started.
  const active = useRef(false);
  const signedIn = useRef(onSignedIn);
  useEffect(() => {
    signedIn.current = onSignedIn;
  });
  useEffect(
    () =>
      ipc.on('auth-progress', (value) => {
        if (!active.current) return;
        setProgress((current): SignInState => {
          // A late "done" from a background sync must not resurrect a closed sheet.
          if (current.stage === 'idle' && value.stage === 'done')
            return current;
          return { ...current, ...value, url: value.url ?? current.url };
        });
      }),
    [],
  );

  const start = (loginHint?: string) => {
    cancelRef.current?.();
    active.current = true;
    setProgress({ stage: 'browser', email: loginHint });
    const signIn = ipc.startGoogleAuth(loginHint);
    cancelRef.current = signIn.cancel;
    signIn.done
      .then((account) => {
        setProgress((current) => ({
          ...current,
          stage: current.stage === 'done' ? 'done' : 'syncing',
          email: account.email,
        }));
        signedIn.current(account);
      })
      .catch((reason: unknown) => {
        const message = errorMessage(reason, 'Sign-in failed.');
        setProgress((current): SignInState =>
          message === 'cancelled' || current.stage === 'cancelled'
            ? { stage: 'idle' }
            : { ...current, stage: 'error', message },
        );
      })
      .finally(() => {
        cancelRef.current = undefined;
      });
  };
  const cancel = () => {
    active.current = false;
    cancelRef.current?.();
    cancelRef.current = undefined;
    setProgress({ stage: 'idle' });
  };
  const reset = () => {
    active.current = false;
    setProgress({ stage: 'idle' });
  };
  return { progress, start, cancel, reset };
}
