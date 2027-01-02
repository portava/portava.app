/**
 * Closing an account before anything of it is erased.
 *
 * Once a deletion is claimed, lib/accountErasureGate.ts refuses everything the
 * account wants to save. It asks only about an account that is not `active`, so
 * that nobody else pays for it, and a server may remember an account as active for
 * a while. So a deletion does not start before every server has read the new state.
 */
import { ACCOUNT_STATE_TTL_MS, invalidateUserAuthCache } from '../../lib/hotPathCache.js';
import { SIGN_IN_CHECK_LIMIT_MS } from '../../lib/signInCheckLimit.js';
import { ACCOUNT_NOT_CLOSED, ASKED_JUST_NOW, ERASURE_HOLD_UNREADABLE } from './erasureHolds.js';

/** How long another server can take an account for active: it may have read that just before the change. */
export const REMEMBERED_ACTIVE_MS = SIGN_IN_CHECK_LIMIT_MS + ACCOUNT_STATE_TTL_MS;
/** The same, with room for clocks that differ: the database writes the time of the request. */
export const ASKED_LONG_ENOUGH_AGO_MS = 60_000;

/** A reason to wait, or null. Asked before the claim, so the account can still be recovered. */
export async function askedJustNow(sc: any, userId: string, generation: string): Promise<string | null> {
  try {
    const { data, error } = await sc.from('user_deletion_requests').select('requested_at').eq('user_id', userId).eq('recovery_generation', generation).limit(1);
    if (error || !Array.isArray(data)) return ERASURE_HOLD_UNREADABLE;
    // Without this very request the claim itself refuses. The column is NOT NULL, so every real row has the time.
    return Date.now() - Date.parse(data[0]?.requested_at) < ASKED_LONG_ENOUGH_AGO_MS ? ASKED_JUST_NOW : null;
  } catch { return ERASURE_HOLD_UNREADABLE; }
}

let wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
/** Test seam: what the closing does instead of waiting. */
export function _setClosingWaitForTest(instead: (ms: number) => Promise<void>): () => void {
  const before = wait;
  wait = instead;
  return () => { wait = before; };
}

/**
 * Asking for a deletion has closed the account already (4040). A request from before
 * that may have left it `active`, and nobody would ask about the claim then. Such an
 * account is closed here, and the deletion waits until the last server has noticed.
 * Any doubt stops it. Nothing has been erased by then.
 */
export async function closeAccount(sc: any, userId: string): Promise<void> {
  invalidateUserAuthCache(userId);
  const { data, error } = await sc.from('profiles').select('account_status').eq('id', userId).limit(1);
  if (error || !Array.isArray(data)) throw new Error(ACCOUNT_NOT_CLOSED);
  if (data[0]?.account_status !== 'active') return;
  const closed = await sc.from('profiles').update({ account_status: 'deactivated' }).eq('id', userId).eq('account_status', 'active').select('id');
  if (closed.error || closed.data?.length !== 1) throw new Error(ACCOUNT_NOT_CLOSED);
  invalidateUserAuthCache(userId);
  await wait(REMEMBERED_ACTIVE_MS);
}
