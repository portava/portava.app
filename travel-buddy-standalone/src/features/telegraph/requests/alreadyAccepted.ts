/**
 * "Already accepted" (roadmap line 363): a chat request that was accepted on one phone and is still on the screen of
 * another one, or that its sender withdraws too late.
 *
 * Only the server knows that an accept is finished. A request whose status is "accepted" may still have no conversation
 * and be taken back, so neither that status nor its message is enough: an answer without this reason is "not confirmed".
 * An older server never sends it.
 */
export const ALREADY_ACCEPTED_TITLE = 'Already accepted';

export const wasAlreadyAccepted = (result: { ok: boolean; reason?: string } | null | undefined): boolean =>
  result?.ok === false && result.reason === 'already_accepted';

/**
 * "No longer available": the sender took the request back (owner decision of 2026-12-22). It leaves the open list at once,
 * and this is all that the person it was sent to is told, here and by the server. An older server never sends the reason.
 */
export const NO_LONGER_AVAILABLE_TITLE = 'No longer available';
export const NO_LONGER_AVAILABLE = 'no_longer_available';

export const isNoLongerAvailable = (result: { ok: boolean; reason?: string } | null | undefined): boolean =>
  result?.ok === false && result.reason === NO_LONGER_AVAILABLE;
