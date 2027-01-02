/**
 * What a failed refresh of an open screen means. A route on the server's strict
 * list asks the sign-in service on every request, so a poll can fail for a
 * moment while nothing about the viewer's access has changed.
 *
 * A definite refusal (404, 403, 401 and the like) takes the answer away. Any
 * other failure says nothing about it, so the last answer stays, said to be old.
 */
export function isDefiniteRefusal(status: number | null | undefined): boolean {
  // 408, 425 and 429 are about this one request, not about the viewer.
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 425 && status !== 429;
}

/** For the Rent a Buddy service's results. A failure that does not say why counts as a refusal. */
export function isTemporaryFailure(result: { ok: boolean; transportFailed?: boolean; httpStatus?: number }): boolean {
  return !result.ok && (result.transportFailed === true || (result.httpStatus !== undefined && !isDefiniteRefusal(result.httpStatus)));
}

/** How long an answer about where somebody is may outlive the last read that confirmed it. */
export const KEEP_LAST_POSITIONS_MS = 120_000;
