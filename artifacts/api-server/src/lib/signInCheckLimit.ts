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
