/**
 * What stays of the own Passport when it is read again.
 *
 * It is read as a whole: on coming back to it, on pulling it down, and on "Try again" inside it. What was read for this
 * account stays when a later read is not answered, because no connection says nothing about it. An answer that says no,
 * such as a closed account, takes the page, and so does a first read that fails. The part that did not load says that it
 * is being read until the server has answered for it.
 */

import { requestDeadline } from '../lib/requestDeadline.ts';

/** What getMyProfile says when no answer came: no connection, or none in time. */
export const NOT_REACHED = 'Network unavailable';

/** What stood on the page when "Try again" was pressed. Every reading brings new objects, so the same ones are not read yet. */
export interface AskedAgain { profile: object | null; postcards: object; memories: object }

/** The postcards, or the memories, did not load, were asked for again, and have not been answered yet. Stamps say so themselves (usePassport). */
export function readingAgain(asked: AskedAgain | null, part: 'postcards' | 'memories', now: object, unreadable: boolean): boolean {
  return unreadable && asked?.[part] === now;
}

/**
 * Whether a failed read said nothing about the account: no connection, no answer in time, no token to ask with, or a server
 * in trouble. A read that does not say so counts as a no.
 */
export function unanswered(read: { errorKind?: string; unanswered?: boolean }): boolean {
  return read.unanswered === true || read.errorKind === 'network_unreachable';
}

/** Whether the open Passport stays although reading its profile failed: only the owner's own, and only without a no. */
export function staysOpen(profile: { id: string } | null, ownUserId: string | null, failure: { refused: boolean } | null): boolean {
  return !!failure && !failure.refused && !!profile && !!ownUserId && profile.id === ownUserId;
}

/** What every account read of the profile service has too. */
const PART_LIMIT_MS = 10_000;

/** One part of the Passport, given up when no answer comes: Android waits without an end, and until every part has ended nothing can be asked again. */
export async function inTime<T>(ask: () => Promise<T>): Promise<T> {
  const limit = requestDeadline(PART_LIMIT_MS);
  try { return await limit.wait(ask); } finally { limit.dispose(); }
}
