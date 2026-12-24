/**
 * Shared save-result handling for the edit-profile screens.
 *
 * Every edit-profile save flow must surface an ok:false result from
 * updateMyProfile as a visible error — most importantly errorKind
 * 'partial_save', where the server returned 200 but silently dropped some
 * fields (database schema drift). A screen that ignores the failure would
 * show a success toast while the user's fields were lost.
 *
 * Screens call resolveProfileSaveOutcome(res) and branch on the outcome
 * instead of re-implementing the ok/error split inline; identity.tsx uses
 * classifyIdentitySaveFailure to additionally route username/DOB failures
 * to their field-level banners without ever swallowing partial_save.
 */
import type { ProfileResult } from './profile.ts';
import { errorCopy } from '../lib/errorCopy.ts'; import { tr } from '../i18n/index.ts';
export type ProfileSaveOutcome =
  | { kind: 'saved' }
  | { kind: 'error'; message: string };

/**
 * Collapse a ProfileResult into the UI decision every save screen makes:
 * show a success state, or show an error banner with the server's message
 * (including the partial-save "Some fields couldn't be saved…" warning).
 */
export function resolveProfileSaveOutcome<T>(
  res: Pick<ProfileResult<T>, 'ok' | 'message'>,
  fallbackMessage = tr('profile.failedToSaveProfile'),
): ProfileSaveOutcome {
  if (res.ok) return { kind: 'saved' };
  return { kind: 'error', message: errorCopy(res.message, fallbackMessage) };
}

/** Alert copy for the onboarding finish step. */
export const ONBOARDING_SAVE_ALERT_TITLE = tr('profile.couldNotSaveProfile');
export const ONBOARDING_SAVE_FALLBACK_MESSAGE =
  tr('profile.yourProfileCouldntSavedRightNowCan');

/**
 * Build the onboarding save-failure alert. Surfaces the server's specific
 * message (most importantly the partial-save "Some fields couldn't be
 * saved: …" warning listing the dropped fields) instead of only the generic
 * fallback, so a new user learns exactly which fields were lost.
 */
export function buildOnboardingSaveAlert(
  res: Pick<ProfileResult<unknown>, 'ok' | 'message'>,
): { title: string; message: string } {
  const said = errorCopy(res.message, ''), message = said
    ? tr('profile.youCanUpdateProfileSettings', { message: said })
    : ONBOARDING_SAVE_FALLBACK_MESSAGE;
  return { title: ONBOARDING_SAVE_ALERT_TITLE, message };
}

/** Field-level routing used only by the Identity screen. */
export type IdentitySaveFailure =
  | { field: 'username'; status: 'cooldown' | 'taken'; message: string }
  | { field: 'dob'; message: string }
  | { field: 'form'; message: string };

/**
 * Route an ok:false updateMyProfile result to the right Identity-screen
 * banner. Anything that is not specifically a username or date-of-birth
 * validation failure — including partial_save — falls through to the
 * general form-level save error so the message is always shown.
 */
export function classifyIdentitySaveFailure(
  res: Pick<ProfileResult<unknown>, 'errorKind' | 'message' | 'reason'>,
): IdentitySaveFailure {
  const kind = res.errorKind ?? '';
  const msg = res.message ?? '';
  // The server names the field by a code; its words come in the reader's language.
  if (kind === 'rate_limited') {
    return { field: 'username', status: 'cooldown', message: errorCopy(msg, tr('profile.usernameCannotChangedYet')) };
  }
  if ((kind === 'invalid_payload' || kind === 'conflict') && (res.reason === 'username_refused' || (!res.reason && /username/i.test(msg)))) { // no reason: a server from before the reasons
    return { field: 'username', status: 'taken', message: errorCopy(msg, tr('profile.usernameNotAvailable')) };
  }
  if (
    kind === 'invalid_payload' &&
    (res.reason === 'date_of_birth_refused' || (!res.reason && /dateofbirth|13 years|date of birth/i.test(msg)))
  ) {
    return { field: 'dob', message: errorCopy(msg, tr('profile.invalidDateOfBirth')) };
  }
  return { field: 'form', message: errorCopy(msg, tr('profile.failedToSaveProfile')) };
}
