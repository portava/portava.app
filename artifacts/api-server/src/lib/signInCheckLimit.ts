import { logger } from "./logger.js";

/** Longest a request waits for one answer about its sign-in or its account (D32-1). */
export const SIGN_IN_CHECK_LIMIT_MS = 4_000;

/**
 * The answer, or `silence` when it does not come in time. The caller goes on
 * with one of the two and never hears of the other, so a late answer is neither
 * remembered nor sent. The timer does not hold the process open.
 */
export async function withinSignInLimit<T>(answer: PromiseLike<T>, silence: T, deadline?: number): Promise<T> {
  const remaining = deadline === undefined ? SIGN_IN_CHECK_LIMIT_MS : Math.max(0, Math.min(SIGN_IN_CHECK_LIMIT_MS, deadline - Date.now()));
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(silence), remaining); timer.unref?.(); });
  try { return await Promise.race([answer, limit]); } finally { clearTimeout(timer); }
}

/** An outage of the sign-in service fails every request: each cause is written once in this time, and the others are counted. */
export const UNANSWERED_LOG_EVERY_MS = 10_000;
type Unanswered = "timed_out" | "call_failed"; // the log withholds a single word under `cause` (lib/logger.ts)
const lastUnansweredLog: Record<Unanswered, number> = { timed_out: 0, call_failed: 0 };
const suppressedUnanswered: Record<Unanswered, number> = { timed_out: 0, call_failed: 0 };
export function _resetUnansweredSignInLogForTest(): void {
  for (const cause of ["timed_out", "call_failed"] as const) { lastUnansweredLog[cause] = 0; suppressedUnanswered[cause] = 0; }
}

/** An error's name or code, only when it is a plain word: any other text could repeat something about a person. */
const word = (value: unknown): string | undefined => typeof value === "string" && /^[A-Za-z_]{1,40}$/.test(value) ? value : undefined;

/**
 * Why the sign-in service gave no answer: `timed_out` when the time limit ran
 * out, `call_failed` when the call ended with an error before that. Never the token,
 * the person or the error's message.
 */
export function noteUnansweredSignIn(cause: Unanswered, startedAt: number, error?: unknown): void {
  const now = Date.now(), since = now - lastUnansweredLog[cause];
  if (since >= 0 && since < UNANSWERED_LOG_EVERY_MS) { suppressedUnanswered[cause] += 1; return; }
  const failure = error as { name?: unknown; code?: unknown; status?: unknown; cause?: { code?: unknown } } | null | undefined;
  const errorName = word(failure?.name), errorCode = word(failure?.code) ?? word(failure?.cause?.code), status = failure?.status;
  logger.warn({
    event: "sign_in_unanswered", cause, elapsedMs: now - startedAt,
    ...(errorName && { errorName }), ...(errorCode && { errorCode }), ...(typeof status === "number" && { status }),
    suppressedSinceLast: suppressedUnanswered[cause],
  }, "the sign-in service gave no answer");
  lastUnansweredLog[cause] = now; suppressedUnanswered[cause] = 0;
}
