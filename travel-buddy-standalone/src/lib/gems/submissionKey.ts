/**
 * Which submission a request belongs to.
 *
 * A reply can be lost after the server has saved the gem. Sending the same gem
 * again under the same key lets the server answer with the one it already made
 * instead of creating a second.
 *
 * One key per distinct contents for as long as the form is open: a retry keeps
 * its key, an edit gets a new one, and undoing the edit gets the old one back.
 */
import { newClientEventId } from '../../services/clientEventId.ts';

/** Held by the form in a ref, so it lives exactly as long as the form does. */
export type GemSubmissionKeys = Map<string, string>;

export function gemSubmissionKey(keys: GemSubmissionKeys, input: object): string {
  const contents = JSON.stringify(input);
  const key = keys.get(contents) ?? newClientEventId();
  keys.set(contents, key);
  return key;
}
