import { freshToken } from './apiToken.ts';
import { ANONYMOUS_VIEWER, currentDiscoveryScope } from './discoveryViewerScope.ts';
import { captureObservedOwnerSnapshot, type MessagingOwnerRequest } from './observedOwnerSnapshot.ts';
import { SIGN_IN_UNCHECKED } from './signInMissing.ts';

const TOKEN_WAIT_MS = 10_000;

/**
 * Why a request has no login to go out with, or lost it on the way.
 *
 * A request can also lose its owner while the login stays: Discovery turns anonymous when a request of its own finds no
 * token. Only the same login without a token counts as unchecked. With a token at hand the owner ended for another
 * reason, such as a sign-out that has begun, and that stays a refusal. The question itself can bring the token back;
 * Discovery then has its viewer again, which a sign-out does not give it.
 *
 * `noToken`: the caller asked for a token and got none.
 */
export async function whySignedOut(asked?: MessagingOwnerRequest | null, noToken = false): Promise<'unauthenticated' | typeof SIGN_IN_UNCHECKED> {
  if (noToken && asked?.isCurrent()) return SIGN_IN_UNCHECKED;
  const login = captureObservedOwnerSnapshot({ loginOnly: true });
  if (!login || (asked && (asked.ownerId !== login.ownerId || asked.sessionId !== login.sessionId))) return 'unauthenticated';
  const wasAnonymous = currentDiscoveryScope().viewer === ANONYMOUS_VIEWER;
  const token = noToken && !asked ? null : await tokenInTime();
  const cameBack = wasAnonymous && currentDiscoveryScope().viewer === `u:${login.ownerId}`;
  return (!token || cameBack) && login.isCurrent() ? SIGN_IN_UNCHECKED : 'unauthenticated';
}

async function tokenInTime(): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([freshToken(), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), TOKEN_WAIT_MS); })]);
  } finally { clearTimeout(timer); }
}
