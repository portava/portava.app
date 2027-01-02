/**
 * What a read on return has to know about the phone's position: whether the permission still stands, and whether
 * the app still keeps a position that came from the phone. useActiveLocation, at the root of the app, answers both.
 *
 * A module of its own that imports nothing: who reads here can neither ask the traveler for their location nor
 * obtain it (the layover guard, L164, holds every screen below the root to that).
 */
let held = false;
let goneAt = 0;
let look: (() => Promise<string>) | null = null;

/** useActiveLocation says here how to look the permission up without asking the traveler. Returns the undo. */
export function answerPermissionWith(answer: () => Promise<string>): () => void {
  look = answer;
  return () => { if (look === answer) look = null; };
}

/** 'granted', or why not. With nobody to answer it is not granted. */
export const permissionNow = async (): Promise<string> => (look ? look() : 'unavailable');

export function notePositionHeld(now: boolean): void {
  if (held && !now) goneAt = Date.now();
  held = now;
}

/** How long the position has been gone, in ms. 0 while it is there. Pages need a moment to drop their copies of it. */
export const positionGoneFor = (): number => (held ? 0 : Date.now() - goneAt);
