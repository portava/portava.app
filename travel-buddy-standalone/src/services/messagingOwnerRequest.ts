import type { Session } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { freshToken } from './apiToken.ts';
import { viewerKeyForToken } from './discoveryViewerScope.ts';
import { captureObservedOwnerSnapshot, noteObservedLoginChange, type MessagingOwnerRequest } from './observedOwnerSnapshot.ts'; import { tr } from '../i18n/index.ts';
export type { MessagingOwnerRequest } from './observedOwnerSnapshot.ts';

interface OwnerIdentity {
  readonly ownerId: string;
  readonly sessionId: string;
}

interface OwnerObserver {
  auth: typeof supabase.auth;
  active: boolean;
  observed: boolean;
  revision: number;
  identity: OwnerIdentity | null;
  unsubscribe: (() => void) | null;
}

const observerKey = Symbol.for('portava.messagingOwnerRequest.observer');
const registry = globalThis as typeof globalThis & { [observerKey]?: OwnerObserver };

function tokenSessionId(token: string): string | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const encoded = part.replace(/-/g, '+').replace(/_/g, '/');
    const payload: unknown = JSON.parse(globalThis.atob(encoded + '='.repeat((4 - encoded.length % 4) % 4)));
    if (!payload || typeof payload !== 'object' || !('session_id' in payload)) return null;
    return typeof payload.session_id === 'string' && payload.session_id.trim().length > 0 ? payload.session_id : null;
  } catch { return null; }
}

function sessionIdentity(session: Session | null): OwnerIdentity | null {
  const ownerId = session?.user?.id;
  const token = session?.access_token;
  if (typeof ownerId !== 'string' || !ownerId || typeof token !== 'string'
    || viewerKeyForToken(token) !== `u:${ownerId}`) return null;
  const sessionId = tokenSessionId(token);
  return sessionId ? Object.freeze({ ownerId, sessionId }) : null;
}

export { sessionIdentity as messagingSessionIdentity };

export function disposeMessagingOwnerObserver(): void {
  const observer = registry[observerKey];
  if (!observer) return;
  observer.active = false;
  observer.identity = null;
  observer.revision += 1;
  delete registry[observerKey];
  observer.unsubscribe?.();
  observer.unsubscribe = null;
}

export function initializeMessagingOwnerObserver(): void {
  if (!isSupabaseConfigured || !supabase?.auth) return;
  if (registry[observerKey]?.auth === supabase.auth) return;
  disposeMessagingOwnerObserver();
  const observer: OwnerObserver = {
    auth: supabase.auth, active: true, observed: false, revision: 0, identity: null, unsubscribe: null,
  };
  registry[observerKey] = observer;
  try {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (!observer.active || registry[observerKey] !== observer) return;
      if (event === 'INITIAL_SESSION' && observer.observed) return;
      observer.observed = true;
      const identity = event === 'SIGNED_OUT' ? null : sessionIdentity(session);
      if (event === 'SIGNED_OUT' || observer.identity?.ownerId !== identity?.ownerId
        || observer.identity?.sessionId !== identity?.sessionId) observer.revision += 1;
      const before = observer.identity?.ownerId; observer.identity = identity; if (before !== identity?.ownerId) noteObservedLoginChange();
    });
    observer.unsubscribe = () => data.subscription.unsubscribe();
  } catch {
    observer.active = false;
    observer.identity = null;
  }
}

export function captureMessagingOwnerRequest(): MessagingOwnerRequest | null {
  initializeMessagingOwnerObserver();
  return captureObservedOwnerSnapshot();
}

export function assertMessagingOwnerRequest(request: MessagingOwnerRequest): void {
  if (!request.isCurrent()) throw new Error(tr('telegraph.theSignedMessagingSessionChanged'));
}

/**
 * With `keepWithoutToken`, only a token of another login ends the request. A token that could not be obtained, such as
 * on a weak connection, leaves it current, so that the screen that asked can say so and try again.
 */
export async function messagingOwnerToken(request: MessagingOwnerRequest, options?: { keepWithoutToken?: boolean }): Promise<string | null> {
  if (!request.isCurrent()) return null;
  let token: string | null | undefined;
  try {
    token = await freshToken();
    if (request.isCurrent() && token && viewerKeyForToken(token) === `u:${request.ownerId}`
      && tokenSessionId(token) === request.sessionId) return token;
  } catch {}
  if (token || !options?.keepWithoutToken) request.invalidate();
  return null;
}

/** For a request that must outlive a feed refresh, such as a report. It ends with the login. */
export function captureMessagingLogin(): MessagingOwnerRequest | null {
  initializeMessagingOwnerObserver();
  return captureObservedOwnerSnapshot({ loginOnly: true });
}

initializeMessagingOwnerObserver();
