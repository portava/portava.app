/**
 * Without a sign-in token a request ends before it leaves the phone, and the login
 * stays: the next request may get one. So "the owner is no longer current" does not
 * tell this case, and a caller that names a reason asks here as well.
 */
const MARK = 'signInMissing';

export const markSignInMissing = <E extends Error>(error: E): E => Object.assign(error, { [MARK]: true });

export const signInMissing = (error: unknown): boolean =>
  error instanceof Error && (error as Error & { [MARK]?: unknown })[MARK] === true;
