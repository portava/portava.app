/**
 * Universal display-name rule (client side).
 *
 * The API redacts real names server-side: `displayName`/`name` fields arrive
 * as null unless that user opted in to "Show my real name" (or the viewer is
 * looking at themselves). These helpers centralize the client-side fallback so
 * every surface renders identity the same way:
 *
 *   primaryIdentityText   → real name when present, otherwise "@handle",
 *                           otherwise "Traveler"
 *   secondaryIdentityText → "@handle" shown alongside a real name; null when
 *                           the primary text is already the handle (no dupes)
 */

import { truncateDisplayName } from '../utils/identity.ts';

export interface DisplayIdentity {
  displayName?: string | null;
  name?: string | null;
  fullName?: string | null;
  handle?: string | null;
  username?: string | null;
}

function clean(v: string | null | undefined): string | null {
  const s = (v ?? '').trim();
  return s.length > 0 ? s : null;
}

/** What a deleted account's handle becomes: a stand-in made of its id, which names nobody. */
const DELETED_HANDLE = /^deleted_[0-9a-f]{32}$/;

/** The handle as it was sent, a stand-in included. */
const sentHandle = (id: DisplayIdentity | null | undefined) => clean((clean(id?.handle) ?? clean(id?.username))?.replace(/^@/, ''));

/** Bare handle (no leading @) from whichever field the API used. */
export function identityHandle(id: DisplayIdentity | null | undefined): string | null {
  const h = sentHandle(id);
  return h && !DELETED_HANDLE.test(h) ? h : null;
}

/** Real name if the subject opted in (server sends null otherwise). */
export function identityRealName(id: DisplayIdentity | null | undefined): string | null {
  return clean(id?.displayName) ?? clean(id?.name) ?? clean(id?.fullName);
}

/**
 * For the answers that put the bare handle in the name field when the name is
 * not shown: that is a handle, not a name, so the surface says "@handle". The
 * stand-in of a deleted account is no name either: nothing is left of it.
 */
export function withoutHandleAsName(id: DisplayIdentity): DisplayIdentity {
  const real = identityRealName(id), sent = sentHandle(id);
  return { name: sent && (real === sent || real === `@${sent}`) ? null : real, handle: identityHandle(id) };
}

/** The one line every surface should render for a user reference. `nobody`: what a surface says when it knows neither. */
export function primaryIdentityText(id: DisplayIdentity | null | undefined, nobody = 'Traveler'): string {
  const real = identityRealName(id);
  // Legacy accounts predating the 30-char limit can still have longer names
  // stored; cap at render time so no surface overflows or wraps badly.
  if (real) return truncateDisplayName(real);
  const h = identityHandle(id);
  return h ? `@${h}` : nobody;
}

/**
 * Optional second line: "@handle" under a real name. Null when there is no
 * real name (primary already shows the handle) or when they'd duplicate.
 */
export function secondaryIdentityText(id: DisplayIdentity | null | undefined): string | null {
  const real = identityRealName(id);
  const h = identityHandle(id);
  if (!real || !h) return null;
  const rl = real.toLowerCase();
  if (rl === h.toLowerCase() || rl === `@${h.toLowerCase()}`) return null;
  return `@${h}`;
}

/** For rows that show the handle under every real name, also "Mira" over "@mira". Null when the first line is the @handle. */
export function handleUnderName(id: DisplayIdentity | null | undefined): string | null {
  const real = identityRealName(id), h = identityHandle(id);
  return real && h && real !== `@${h}` ? `@${h}` : null;
}

/**
 * The two lines of a person in answers that only have a title and a subtitle
 * (search, suggestions, the recipient picker): the title may be the bare handle
 * and the subtitle the same handle with its "@". A subtitle that is no handle
 * ("Trip Crew") is kept.
 */
export function personLines(title: string | null | undefined, subtitle: string | null | undefined, nobody = 'Traveler') {
  const first = clean(title), second = clean(subtitle), below = second?.startsWith('@') ? second : null;
  const id = withoutHandleAsName({ name: first, handle: below ?? (first && (first.startsWith('@') || DELETED_HANDLE.test(first)) ? first : null) });
  return { title: primaryIdentityText(id, nobody), subtitle: below ? handleUnderName(id) : second };
}

/** The two lines of a search result: those of a person for a traveler or a buddy, and what was sent for everything else. */
export function resultLines<R extends { type: string; title: string; subtitle?: string | null }>(result: R): { title: string; subtitle?: string | null } {
  return result.type === 'travelers' || result.type === 'buddies' ? personLines(result.title, result.subtitle) : result;
}
