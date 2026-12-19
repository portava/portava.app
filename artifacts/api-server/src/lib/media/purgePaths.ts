/** Whose object a path names, for the removal of one media record.
 *
 * The purge (MediaLifecycleService) takes away what the database lists for a record
 * and refuses the whole list over one entry it may not take. Account deletion asks
 * the same question before it claims anything, because nothing reopens recovery
 * afterwards. One rule answers both, so neither accepts what the other refuses. */
import { validAssetId } from './adaptive/types.js';
import { ownerFromPath } from '../mediaAccess.js';

/** `person`: the path carries that person's id. `record`: a private key of this very
 * record (4041), which names no person. `nobody`: a plain path that names neither,
 * like a generated cover. `somebody_else`: it carries the id of another person, or
 * is a private key of another record.
 * `malformed`: Storage would read it differently from how it is written. */
export type PurgePath = 'person' | 'record' | 'nobody' | 'somebody_else' | 'malformed';

// The storage client puts a path into an address, as it is. There an escaped dot
// counts like a plain one, and Storage undoes an escaped slash, so every spelling
// is judged alike. target-check.sql counts by the same rule.
const UNREADABLE = /[\\\x00-\x1f\x7f]/, EMPTY_PART_OR_STEP = /(?:^|\/|%2f)(?:\.|%2e){0,2}(?:$|\/|%2f)/i;
/** Whether a path steps out of one of its folders, escaped or not. */
export const leavesItsFolder = (path: string): boolean => /(?:^|\/|%2f)(?:\.|%2e){1,2}(?:$|\/|%2f)/i.test(path);

/** A key as the address of one object needs it. Unescaped, a question mark ends the
 * key there, and the answer is about another object. A removal sends its keys in
 * the body, where they must stay as they are. */
export const keyInAddress = (path: string): string => path.split('/').map(encodeURIComponent).join('/');

/** What else Storage may call the file that a record names. An upload that put the
 * name into its address as it was given made a file without the escapes, and ended
 * the name at a question mark or a hash. The record may still hold what was given.
 * What follows such a sign never named a file, so it cannot spoil a name either. */
export function otherReadings(path: string): string[] {
  const decoded = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };
  const cut = path.replace(/[?#].*$| +$/s, ''), whole = decoded(path);
  return [...new Set([cut, decoded(cut), ...(UNREADABLE.test(whole) || EMPTY_PART_OR_STEP.test(whole) ? [] : [whole])])].filter(name => name !== path);
}
/** The same for several paths, without those that are among them. */
export function readingsBeside(paths: readonly string[]): string[] {
  const given = new Set(paths);
  return [...new Set(paths.flatMap(otherReadings))].filter(name => !given.has(name));
}

type Query = PromiseLike<{ data: unknown; error: unknown }>;
async function rowsOrStop(_table: string, query: Query): Promise<any[]> {
  const { data, error } = await query;
  if (error || !Array.isArray(data)) throw new Error('Who else names a media file could not be read');
  return data;
}
/** The answer of a removal that met such a file. It may be another photo of theirs, or
 * one of somebody else, and nothing here can tell, so a person has to look. */
export const OTHER_NAME_STORED = 'Storage has a file under another name that this media record may mean. It was left: look at it, and remove it in Storage if it is the same one';

const PLAIN = /^[\w./-]+$/, ASKED_AT_ONCE = 50;
/** Who has a name that no row of this person gives, but that was worked out from one.
 * `taken`: a record or a post of another person, so it may be their file. `kept`:
 * another record of the same person, and it goes with that one. `free`: nobody. A
 * record whose files are removed already does not keep a name for its person. */
export async function otherNamesOf(sc: any, file: { id?: string; owner_user_id: string; storage_bucket: string }, names: readonly string[], personId: string, rowsOf = rowsOrStop): Promise<{ free: string[]; kept: string[]; taken: string[] }> {
  const found = { free: [] as string[], kept: [] as string[], taken: [] as string[] }, plain = names.filter(name => PLAIN.test(name));
  // A list in an address needs its own escapes, so a name with other signs is asked about alone.
  const asks = names.filter(name => !PLAIN.test(name)).map(name => [name]);
  for (let at = 0; at < plain.length; at += ASKED_AT_ONCE) asks.push(plain.slice(at, at + ASKED_AT_ONCE));
  for (const asked of asks) {
    const all = (table: string, query: () => any, columns: string[]) => Promise.all(columns.map(column => rowsOf(table, asked.length === 1 ? query().eq(column, asked[0]) : query().in(column, asked)))).then(rows => rows.flat());
    const [records, posts] = await Promise.all([
      all('media_assets', () => sc.from('media_assets').select('id, owner_user_id, uploader_user_id, storage_path, thumbnail_path, purge_status').eq('storage_bucket', file.storage_bucket), ['storage_path', 'thumbnail_path']),
      all('post_media', () => sc.from('post_media').select('user_id, storage_path, thumbnail_storage_path, feed_storage_path').eq('storage_bucket', file.storage_bucket), ['storage_path', 'thumbnail_storage_path', 'feed_storage_path'])]);
    for (const name of asked) {
      const others = records.filter(record => record.id !== file.id && [record.storage_path, record.thumbnail_path].includes(name));
      const shown = posts.filter(post => [post.storage_path, post.thumbnail_storage_path, post.feed_storage_path].includes(name));
      const strange = others.some(record => ![record.owner_user_id, record.uploader_user_id].includes(personId)) || shown.some(post => ![personId, file.owner_user_id].includes(post.user_id));
      found[strange ? 'taken' : others.some(record => record.purge_status !== 'completed') ? 'kept' : 'free'].push(name);
    }
  }
  return found;
}

export function purgePathOf(path: unknown, assetId: string, personId: string): PurgePath {
  if (typeof path !== 'string' || path.length > 2048 || UNREADABLE.test(path) || EMPTY_PART_OR_STEP.test(path)) return 'malformed';
  const owner = ownerFromPath(path);
  if (owner) return owner.toLowerCase() === personId.toLowerCase() ? 'person' : 'somebody_else';
  const [namespace, id, operation, kind, object, ...extra] = path.split('/');
  if (['_recovered', '_retained', 'manual-captions'].includes(namespace!) && id !== assetId) return 'somebody_else';
  if (id !== assetId || extra.length > 0) return 'nobody';
  if (namespace === 'manual-captions') return kind === undefined && /^v[1-9][0-9]*-[a-f0-9]{64}\.json$/.test(operation ?? '') ? 'record' : 'nobody';
  if (!validAssetId(operation ?? '')) return 'nobody';
  if (namespace === '_retained') return kind === 'original' && object === undefined ? 'record' : 'nobody';
  return namespace === '_recovered' && (object === undefined && /^original\.[a-z0-9]+$/.test(kind ?? '') || kind === 'objects' && /^[a-f0-9]{64}$/.test(object ?? ''))
    ? 'record' : 'nobody';
}

/** The media record a restored file belongs to, or null if this is no such file. */
export function restoredRecordOf(path: string): string | null {
  const id = path.split('/')[1] ?? '';
  return path.startsWith('_recovered/') && validAssetId(id) && purgePathOf(path, id, '') === 'record' ? id : null;
}
