import { useSyncExternalStore } from 'react';
import { onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts';
import { captureObservedOwnerSnapshot, onObservedLoginChange, type MessagingOwnerRequest } from '../../services/observedOwnerSnapshot.ts';
import { loginKey } from './timerAnswers.ts';

/**
 * The login a person's own timer belongs to: account and sign-in. A failed token refresh, a block or a
 * "Not interested" does not change it. It is null at once when somebody signs out or in, before the app has
 * cleared the old account's storage and given its pages the new one.
 */
export function timerLogin(): string | null {
  const login = captureObservedOwnerSnapshot({ loginOnly: true });
  return login ? loginKey(login) : null;
}

function subscribe(changed: () => void): () => void {
  const stops = [onDiscoveryScopeChange(changed), onObservedLoginChange(changed)];
  return () => { for (const stop of stops) stop(); };
}

export const useTimerLogin = (): string | null => useSyncExternalStore(subscribe, timerLogin, timerLogin);

/** An owner for one request, or null when `login` has ended or is not `viewer`. */
export function ownerForTimer(login: string | null, viewer: string | null): MessagingOwnerRequest | null {
  const owner = captureObservedOwnerSnapshot({ loginOnly: true });
  return owner && owner.ownerId === viewer && timerLogin() === login ? owner : null;
}
