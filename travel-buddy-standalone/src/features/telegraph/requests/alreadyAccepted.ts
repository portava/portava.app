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
