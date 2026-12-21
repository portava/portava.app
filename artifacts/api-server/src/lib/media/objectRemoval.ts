/** Remove objects from Storage and learn which are gone.
 *
 * Storage answers a removal with the objects it removed. A name that is missing
 * there was never stored, or is still stored, and the answer is the same for both.
 * So each of those is asked about by itself. Only the provider's own word for a
 * missing object counts. A refusal, an outage and an answer nobody knows leave the
 * object in doubt, and the caller has to say so. */
import { keyInAddress } from './purgePaths.js';

const REMOVED_AT_ONCE = 100, ASKED_AT_ONCE = 10;

/** Bucket failures, authorization errors, a 404 of some proxy and outages say
 * nothing about the object. */
export const provesObjectMissing = (error: any): boolean => error?.status === 404 && error.statusCode === 'NoSuchKey';

async function stateOf(bucket: any, path: string): Promise<'gone' | 'there' | 'unknown'> {
  try {
    const { data, error } = await bucket.info(keyInAddress(path));
    return data ? 'there' : provesObjectMissing(error) ? 'gone' : 'unknown';
  } catch { return 'unknown'; }
}

export interface ObjectRemoval { removed: number; inDoubt: string[]; refused: unknown }
/** `removed`: what Storage says it removed. `inDoubt`: names of objects that are
 * still there or may be. `refused`: the first error of a removal, if there was one.
 * Every name is tried, also after a refusal. */
export async function removeObjects(sc: any, bucketName: string, paths: readonly string[]): Promise<ObjectRemoval> {
  const bucket = sc.storage.from(bucketName), outcome: ObjectRemoval = { removed: 0, inDoubt: [], refused: null };
  for (let at = 0; at < paths.length; at += REMOVED_AT_ONCE) {
    const sent = paths.slice(at, at + REMOVED_AT_ONCE); let answer: unknown;
    try { const { data, error } = await bucket.remove(sent); if (error) outcome.refused ??= error; else answer = data; }
    catch (error) { outcome.refused ??= error ?? new Error('storage.remove'); }
    const gone = new Set(Array.isArray(answer) ? answer.map(object => object?.name) : []), missing = sent.filter(name => !gone.has(name));
    outcome.removed += sent.length - missing.length;
    for (let next = 0; next < missing.length; next += ASKED_AT_ONCE) {
      const asked = missing.slice(next, next + ASKED_AT_ONCE), states = await Promise.all(asked.map(name => stateOf(bucket, name)));
      outcome.inDoubt.push(...asked.filter((_, index) => states[index] !== 'gone'));
      // Nobody answers, so the rest would only wait as well.
      if (states.every(state => state === 'unknown')) { outcome.inDoubt.push(...missing.slice(next + ASKED_AT_ONCE)); break; }
    }
  }
  return outcome;
}
