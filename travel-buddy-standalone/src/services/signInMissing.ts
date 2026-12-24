/**
 * Without a sign-in token a request ends before it leaves the phone, and the login
 * stays: the next request may get one. So "the owner is no longer current" does not
 * tell this case, and a caller that names a reason asks here as well.
 */
const MARK = 'signInMissing';

export const markSignInMissing = <E extends Error>(error: E): E => Object.assign(error, { [MARK]: true });

export const signInMissing = (error: unknown): boolean =>
  error instanceof Error && (error as Error & { [MARK]?: unknown })[MARK] === true;

/**
 * The word in a result for "nothing was asked, because no token could be had while the login stays". It is as temporary
 * as being offline: what is on the screen and in storage stays, and the next read asks again. 'unauthenticated' means a
 * decided refusal: the server's 401, or a login that has ended (services/whySignedOut.ts tells the two apart).
 */
export const SIGN_IN_UNCHECKED = 'sign_in_unchecked';

export const signInUncheckedCopy = (nothingWas: 'loaded' | 'changed' | 'sent' | 'searched'): string =>
  nothingWas === 'loaded' ? tr('ui.signInUncheckedNothingLoaded') : nothingWas === 'changed' ? tr('ui.signInUncheckedNothingChanged') : nothingWas === 'sent' ? tr('ui.signInUncheckedNothingSent') : tr('ui.signInUncheckedNothingSearched');

import { tr } from '../i18n/index.ts';
