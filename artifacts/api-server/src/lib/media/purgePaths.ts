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
 * the name at a question mark or a hash. The record may still hold what was given. */
export function otherReadings(path: string): string[] {
  const decoded = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };
  const cut = path.replace(/[?#].*$| +$/s, '');
  return [...new Set([cut, decoded(cut), decoded(path)])].filter(name => name !== path);
}

type Query = PromiseLike<{ data: unknown; error: unknown }>;
async function rowsOrStop(_table: string, query: Query): Promise<any[]> {
  const { data, error } = await query;
  if (error || !Array.isArray(data)) throw new Error('Who else names a media file could not be read');
  return data;
}
/** Those other names for the files of one record, by who else has them. `free`: no
 * other record. `taken`: a record or a post of another person, so it may be their
 * file. One that another record of the same person has is left to that record. */
export async function otherNamesOf(sc: any, asset: { id: string; owner_user_id: string; storage_bucket: string }, paths: readonly string[], personId: string, rowsOf = rowsOrStop): Promise<{ free: string[]; taken: string[] }> {
  const free: string[] = [], taken: string[] = [];
  const all = (table: string, queries: Query[]) => Promise.all(queries.map(query => rowsOf(table, query))).then(found => found.flat());
  for (const name of new Set(paths.flatMap(otherReadings))) {
    if (paths.includes(name)) continue;
    const records = () => sc.from('media_assets').select('id, owner_user_id, uploader_user_id').eq('storage_bucket', asset.storage_bucket);
    const posts = () => sc.from('post_media').select('user_id').eq('storage_bucket', asset.storage_bucket);
    const [named, shown] = await Promise.all([
      all('media_assets', [records().eq('storage_path', name), records().eq('thumbnail_path', name)]),
      all('post_media', [posts().eq('storage_path', name), posts().eq('thumbnail_storage_path', name), posts().eq('feed_storage_path', name)])]);
    const others = named.filter(record => record.id !== asset.id);
    if (others.some(record => ![record.owner_user_id, record.uploader_user_id].includes(personId))
      || shown.some(post => ![personId, asset.owner_user_id].includes(post.user_id))) taken.push(name);
    else if (others.length === 0) free.push(name);
  }
  return { free, taken };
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
