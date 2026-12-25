/**
 * Global Input Intelligence — Phase 4 (Social Identity): username validation rules.
 *
 * The SINGLE canonical rule set for the `username` InputContext (§5, §23). Both
 * username entry points — the profile identity editor
 * (`app/profile/edit/identity.tsx`) and onboarding step 1
 * (`app/(auth)/onboarding.tsx`) — resolve their sanitize + min-length +
 * availability-interpretation through this module, so a handle accepted at one
 * entry point can never be rejected at the other (the exact divergence the
 * client audit flagged: onboarding had NO availability check and NO min-length,
 * so a 1–2-char handle passed signup and was later rejected on the identity
 * screen).
 *
 * §23 (Validation and Correction While Typing): username validation is
 * non-blocking and immediate; this module owns only the *rules* (pure, testable),
 * not the field's state machine or the network call. The availability check
 * itself is the app's existing `checkUsername` service — this module only
 * interprets its result, so there is one rule set, never two.
 *
 * Pure module — no React, no network — unit-testable under node:test.
 */
import { errorCopy } from '../../../lib/errorCopy.ts';
/** Minimum username length. Matches the identity screen's `cleaned.length < 3`
 *  guard and its "3-24 chars" field hint. */
export const USERNAME_MIN_LENGTH = 3;

/**
 * Maximum username length. Reconciles the audit's noted mismatch on the identity
 * screen (`maxLength={30}` input vs the "3-24 chars" hint + file-header comment):
 * 24 is the hint's upper bound and the canonical cap both fields now enforce.
 */
export const USERNAME_MAX_LENGTH = 24;

/** The message shown when a non-empty handle is below the minimum length. Kept
 *  identical to the identity screen's existing copy so the two entry points read
 *  the same. */
export const USERNAME_TOO_SHORT_MESSAGE = tr('profile.atLeast3CharactersRequired');

/** Fallback message when the availability endpoint reports "taken" with no reason. */
export const USERNAME_UNAVAILABLE_MESSAGE = tr('profile.usernameNotAvailable');

/**
 * Canonical username sanitizer — the exact transform the identity screen already
 * applies: strip a leading `@`, lowercase, and drop every character outside
 * `[a-z0-9_.]`. Onboarding previously used a looser variant that did NOT strip a
 * leading `@`; routing both through this function removes that divergence.
 */
export function sanitizeUsername(raw: string): string {
  return raw
    .replace(/^@+/, '').normalize('NFKD').replace(/đ/gi, 'd') // "joão" is joao and not joo: a mark is left out, its letter stays
    .toLowerCase()
    .replace(/[^a-z0-9_.]/g, '')
    .slice(0, USERNAME_MAX_LENGTH);
}

/**
 * Synchronous syntax check for an already-sanitized handle. Returns a
 * human-readable error string when the handle is present but too short, else
 * `null`. An empty handle returns `null` (callers decide whether the field is
 * required — it is optional at onboarding, dirty-gated on the identity screen).
 */
export function usernameSyntaxError(sanitized: string): string | null {
  if (sanitized.length === 0) return null;
  if (sanitized.length < USERNAME_MIN_LENGTH) return USERNAME_TOO_SHORT_MESSAGE;
  return null;
}

/** True when a sanitized handle is long enough to send to the availability check. */
export function isUsernameCheckable(sanitized: string): boolean {
  return sanitized.length >= USERNAME_MIN_LENGTH;
}

/** Result shape of the app's `checkUsername` service. */
export interface UsernameAvailabilityResult {
  available: boolean;
  reason?: string;
  /**
   * §23: handles the server has CHECKED and found free, offered when the typed
   * one is not. Absent — not empty — when the registry could not be read, so
   * "no alternatives" and "I could not look" stay distinguishable.
   */
  alternatives?: string[];
}

/** Interpreted availability state — the single mapping both screens use. */
export interface InterpretedAvailability {
  status: 'available' | 'taken';
  message: string | null;
  /**
   * §23's second half. Empty for an available handle (nothing to replace) and
   * empty when the server offered none — a screen renders whatever is here and
   * never has to decide what an omission meant.
   */
  alternatives: string[];
}

/**
 * Interpret a `checkUsername` response into the status + message + alternatives
 * both entry points render. Available → no message and no offers; taken → the
 * server's reason, or the shared fallback, plus whatever free handles it
 * checked. Each offer is re-sanitized through `sanitizeUsername` so a handle
 * this client would not let a user TYPE can never arrive by being offered, and
 * anything that does not survive that pass is dropped rather than shown.
 */
export function interpretAvailability(
  res: UsernameAvailabilityResult,
): InterpretedAvailability {
  if (res.available) return { status: 'available', message: null, alternatives: [] };
  const alternatives = (res.alternatives ?? [])
    .map((a) => sanitizeUsername(String(a)))
    .filter((a) => isUsernameCheckable(a));
  return {
    status: 'taken',
    message: errorCopy(res.reason, USERNAME_UNAVAILABLE_MESSAGE),
    alternatives,
  };
}

import { tr } from '../../../i18n/index.ts';
