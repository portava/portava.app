/** Remove objects from Storage and learn which are gone.
 *
 * Storage answers a removal with the objects it removed. A name that is missing
 * there was never stored, or is still stored, and the answer is the same for both.
 * So each of those is asked about by itself. Only the provider's own word for a
 * missing object counts. A refusal, an outage and an answer nobody knows leave the
 * object in doubt, and the caller has to say so. */
import { keyInAddress } from './purgePaths.js';

const REMOVED_AT_ONCE = 100, ASKED_AT_ONCE = 10;

/** Storage's words for an object that is not there: HTTP 400, and the 404 only in the
 * body (measured with server 1.112.4 and 1.112.28). A missing bucket differs only in
 * the message, because the client drops the code `NoSuchKey` that comes beside it. */
const saysObjectMissing = (error: any): boolean => error?.status === 400 && error.statusCode === '404' && error.message === 'Object not found';
/** Whoever may not see a private object gets those same words for one that is there. A
 * client that is shown the bucket is the service's own: no policy opens
 * storage.buckets to anybody else. */
async function seesTheBucket(sc: any, bucketName: string): Promise<boolean> {
  try {
    const { data, error } = await sc.storage.getBucket(bucketName);
    return !error && data?.id === bucketName;
  } catch { return false; }
}
/** Bucket failures, authorization errors, a 404 of some proxy and outages say
 * nothing about the object. */
export const provesObjectMissing = async (sc: any, bucketName: string, error: any): Promise<boolean> => saysObjectMissing(error) && seesTheBucket(sc, bucketName);

async function stateOf(bucket: any, path: string, trusted: () => Promise<boolean>): Promise<'gone' | 'there' | 'unknown'> {
  try {
    const { data, error } = await bucket.info(keyInAddress(path));
    return data ? 'there' : saysObjectMissing(error) && await trusted() ? 'gone' : 'unknown';
  } catch { return 'unknown'; }
}

export interface ObjectRemoval { removed: number; inDoubt: string[]; refused: unknown }
/** `removed`: what Storage says it removed. `inDoubt`: names of objects that are
 * still there or may be. `refused`: the first error of a removal, if there was one.
 * Every name is tried, also after a refusal. */
export async function removeObjects(sc: any, bucketName: string, paths: readonly string[]): Promise<ObjectRemoval> {
  const bucket = sc.storage.from(bucketName), outcome: ObjectRemoval = { removed: 0, inDoubt: [], refused: null };
  let seen: Promise<boolean> | undefined; const trusted = () => seen ??= seesTheBucket(sc, bucketName);
  for (let at = 0; at < paths.length; at += REMOVED_AT_ONCE) {
    const sent = paths.slice(at, at + REMOVED_AT_ONCE); let answer: unknown;
    try { const { data, error } = await bucket.remove(sent); if (error) outcome.refused ??= error; else answer = data; }
    catch (error) { outcome.refused ??= error ?? new Error('storage.remove'); }
    const gone = new Set(Array.isArray(answer) ? answer.map(object => object?.name) : []), missing = sent.filter(name => !gone.has(name));
    outcome.removed += sent.length - missing.length;
    for (let next = 0; next < missing.length; next += ASKED_AT_ONCE) {
      const asked = missing.slice(next, next + ASKED_AT_ONCE), states = await Promise.all(asked.map(name => stateOf(bucket, name, trusted)));
      outcome.inDoubt.push(...asked.filter((_, index) => states[index] !== 'gone'));
      // Nobody answers, so the rest would only wait as well.
      if (states.every(state => state === 'unknown')) { outcome.inDoubt.push(...missing.slice(next + ASKED_AT_ONCE)); break; }
    }
  }
  return outcome;
}
