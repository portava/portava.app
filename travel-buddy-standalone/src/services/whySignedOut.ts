import { freshToken } from './apiToken.ts';
import { currentDiscoveryScope, viewerKeyForToken } from './discoveryViewerScope.ts';
import { captureObservedOwnerSnapshot, type MessagingOwnerRequest } from './observedOwnerSnapshot.ts';
import { SIGN_IN_UNCHECKED } from './signInMissing.ts';

const TOKEN_WAIT_MS = 10_000;

/**
 * Why a request has no login to go out with, or lost it on the way.
 *
 * A request can also lose its owner while the login stays: Discovery turns anonymous when a request of its own finds no
 * token, and a mute, a block or a "Not interested" ends every answer it still waits for. The same login without a token
 * counts as unchecked, and so does the same login while Discovery works for this very account: the next read goes on.
 * With a token at hand and Discovery anonymous a sign-out has begun, and that stays a refusal. The question itself can
 * bring the token back; Discovery then has its viewer again, which a sign-out does not give it.
 *
 * `noToken`: the caller asked for a token and got none.
 */
export async function whySignedOut(asked?: MessagingOwnerRequest | null, noToken = false): Promise<'unauthenticated' | typeof SIGN_IN_UNCHECKED> {
  if (noToken && asked?.isCurrent()) return SIGN_IN_UNCHECKED;
  const login = captureObservedOwnerSnapshot({ loginOnly: true });
  if (!login || (asked && (asked.ownerId !== login.ownerId || asked.sessionId !== login.sessionId))) return 'unauthenticated';
  const token = noToken && !asked ? null : await tokenInTime();
  const account = `u:${login.ownerId}`;
  const ownToken = !!token && viewerKeyForToken(token) === account && currentDiscoveryScope().viewer === account;
  return (!token || ownToken) && login.isCurrent() ? SIGN_IN_UNCHECKED : 'unauthenticated';
}

async function tokenInTime(): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([freshToken(), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), TOKEN_WAIT_MS); })]);
  } finally { clearTimeout(timer); }
}
