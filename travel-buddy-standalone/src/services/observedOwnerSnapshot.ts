import { ANONYMOUS_VIEWER, currentDiscoveryScope, isCurrentDiscoveryScope } from './discoveryViewerScope.ts';

export interface MessagingOwnerRequest {
  readonly ownerId: string;
  readonly sessionId: string;
  readonly isCurrent: () => boolean;
  readonly invalidate: () => void;
}

/** Read-only shape of the SDK observer registered by messagingOwnerRequest. */
interface ObservedOwner {
  active: boolean;
  observed: boolean;
  revision: number;
  identity: { ownerId: string; sessionId: string } | null;
}
const observerKey = Symbol.for('portava.messagingOwnerRequest.observer');
const listenersKey = Symbol.for('portava.messagingOwnerRequest.observerListeners');
const registry = globalThis as typeof globalThis & { [observerKey]?: ObservedOwner; [listenersKey]?: Set<() => void> };

/** Hear when the observed login changes. Signing out in the app ends it after Discovery has already become anonymous. */
export function onObservedLoginChange(listener: () => void): () => void {
  const listeners = registry[listenersKey] ??= new Set();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** For the observer only. */
export function noteObservedLoginChange(): void {
  for (const listener of [...registry[listenersKey] ?? []]) {
    try { listener(); } catch { /* the others must still hear it */ }
  }
}

/**
 * Capture BEFORE any lazy import or token refresh. No SDK imports are needed
 * to read an already observed session. An uninitialized observer fails closed.
 *
 * `loginOnly` ends with the login alone, and is also given while a failed token refresh has
 * made Discovery anonymous for the same account. By default the snapshot also ends whenever
 * Discovery answers go stale, such as after a block or a "Not interested".
 */
export function captureObservedOwnerSnapshot(options?: { loginOnly?: boolean }): MessagingOwnerRequest | null {
  const observer = registry[observerKey];
  const identity = observer?.identity;
  const scope = Object.freeze(currentDiscoveryScope());
  const viewer = options?.loginOnly === true ? currentAccountKey() : scope.viewer;
  if (!observer?.active || !observer.observed || !identity || viewer !== `u:${identity.ownerId}`) return null;
  const revision = observer.revision;
  let valid = true;
  return Object.freeze({
    ...identity,
    isCurrent: () => valid && observer.active && registry[observerKey] === observer
      && observer.revision === revision && (options?.loginOnly === true || isCurrentDiscoveryScope(scope)),
    invalidate: () => { valid = false; },
  });
}

/**
 * The login while Discovery is anonymous because a token refresh failed, for a read of the account's own screen that
 * captureMessagingOwnerRequest() then refuses. It ends when that login does.
 */
export function captureOwnerWhileAnonymous(): Pick<MessagingOwnerRequest, 'isCurrent'> | null {
  const observer = registry[observerKey], account = currentAccountKey(), revision = observer?.revision;
  if (!observer?.active || !observer.identity || account !== `u:${observer.identity.ownerId}`) return null;
  return { isCurrent: () => registry[observerKey] === observer && observer.active && observer.revision === revision && currentAccountKey() === account };
}

/**
 * True until the login of this moment ends, for something the person pressed that has to end in its action or in a word. An
 * unfollow, block or mute does not end it. Somebody who is signed out has only the scope to go by.
 */
export function captureSameLogin(): () => boolean {
  const login = captureObservedOwnerSnapshot({ loginOnly: true }), scope = currentDiscoveryScope();
  return () => (login ? login.isCurrent() : isCurrentDiscoveryScope(scope));
}

/** The account in use. A failed token refresh makes Discovery anonymous for a while;
 * the observed login tells that apart from signing out. */
export function currentAccountKey(): string | undefined {
  const { viewer } = currentDiscoveryScope();
  const observer = registry[observerKey];
  return viewer === ANONYMOUS_VIEWER && observer?.active && observer.identity ? `u:${observer.identity.ownerId}` : viewer;
}
