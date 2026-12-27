/**
 * How the Wall calls the person behind an item.
 *
 * For somebody who shows no name the Wall's server fills `displayName` with the
 * bare handle, so the name line read "lab_ana" above "@lab_ana". A display name
 * that only repeats the handle is not a name: the person is "@handle", once.
 */
import { knownIdentityText } from '../../lib/identityLine.ts';
import type { PublicActorRef } from './types/wallProjection.ts';

/** The name, else "@handle", else null when the item names nobody. */
export function wallActorText(actor: PublicActorRef | null | undefined): string | null {
  if (!actor) return null;
  const { displayName, handle } = actor;
  return knownIdentityText({ displayName: displayName === handle ? null : displayName, handle });
}
