/**
 * What a screen calls a person when it must also be able to call them NOTHING.
 *
 * The API sends a real name only for somebody who shows it; everybody else has
 * a handle alone, and that is the default person. `primaryIdentityText` covers
 * both, and ends in "Traveler". A screen that says "Someone", or draws no line,
 * for a person the server did not name (across a block, say) needs to tell the
 * two apart: these helpers answer null when neither a name nor a handle came.
 */
import { identityHandle, identityRealName, primaryIdentityText, type DisplayIdentity } from './displayIdentity.ts';

/** The name, else "@handle", else null. */
export function knownIdentityText(id: DisplayIdentity | null | undefined): string | null {
  return identityRealName(id) || identityHandle(id) ? primaryIdentityText(id) : null;
}

/** "Name @handle" on one line, "@handle" once for somebody without a shown name, else null. */
export function identityLine(id: DisplayIdentity | null | undefined): string | null {
  const text = knownIdentityText(id), handle = identityHandle(id);
  return text && handle && text !== `@${handle}` ? `${text} @${handle}` : text;
}

interface MessageSender { senderName?: string | null; senderHandle?: string | null }

/** `knownIdentityText` of the person a chat message came from. */
export function senderText(m: MessageSender): string | null {
  return knownIdentityText({ name: m.senderName, handle: m.senderHandle });
}

/** `identityLine` of the person a chat message came from. */
export function senderLine(m: MessageSender): string | null {
  return identityLine({ name: m.senderName, handle: m.senderHandle });
}
