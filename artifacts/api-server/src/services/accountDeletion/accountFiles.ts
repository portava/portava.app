/** Which stored files go with an account, beyond the columns that
 * AccountDeletionService reads by hand.
 *
 * test/db/accountDeletionInterruption.db.test.ts compares this with the live
 * schema: a new column that can name a file, in a table that goes with the
 * account, fails there until it is listed here or given a reason. */
import { ownerFromPath } from '../../lib/mediaAccess.js';
import { posterPathFor } from '../../lib/mediaPosterPath.js';
import { leavesItsFolder, otherReadings, purgePathOf } from '../../lib/media/purgePaths.js';

const GENERAL_UPLOAD = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9]{10,16})\.([a-z0-9]{2,5})$/i;
const COPY = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9]{10,16})\.(?:thumb|feed|(mp4|mov|webm)\.poster)\.jpg$/i;
const VIDEO = /^(mp4|mov|webm)$/i;
/** Every ending POST /media/upload can give an original (lib/mediaProcessing). */
const ENDINGS = ['jpg', 'png', 'webp', 'heic', 'mp4', 'mov', 'webm'];

/** The objects POST /media/upload writes beside the one it hands out.
 *
 * The original is `<uid>/<ms>.<ext>`. Beside it go `<uid>/<ms>.thumb.jpg` and
 * `<uid>/<ms>.feed.jpg`, and a video may later get `<uid>/<ms>.<ext>.poster.jpg`.
 * The client is handed only the first key, so a row that names the upload does
 * not name the rest.
 *
 * Returned only for a path in exactly that layout whose first segment is the
 * given account. Another person's key, a client-writable `memories/` or
 * `stories/` prefix, or a copy itself gets none, so this never widens a removal
 * past one person's own uploads. Removing a copy that was never written does
 * nothing. */
export function uploadSiblings(path: string, userId: string): string[] {
  const m = GENERAL_UPLOAD.exec(typeof path === 'string' ? path : '');
  if (!m || m[1]!.toLowerCase() !== String(userId).toLowerCase()) return [];
  const base = `${m[1]}/${m[2]}`;
  return [`${base}.thumb.jpg`, `${base}.feed.jpg`, ...(VIDEO.test(m[3]!) ? [posterPathFor(path)] : [])];
}

/** The uploads of this person that the given paths name only by a copy. A copy does
 * not say what its original ends in, so every ending an upload can have is tried,
 * unless another of the paths names the original. */
export function unnamedOriginals(paths: readonly string[], userId: string): string[] {
  const named = new Set(paths.filter(path => GENERAL_UPLOAD.test(path)).map(path => path.slice(0, path.lastIndexOf('.')))), found = new Set<string>();
  for (const path of paths) {
    const [, base, filmed] = COPY.exec(path) ?? [];
    if (!base || named.has(base) || ownerFromPath(base) !== userId) continue;
    for (const original of (filmed ? [filmed] : ENDINGS).map(ending => `${base}.${ending}`)) for (const object of [original, ...uploadSiblings(original, userId)]) found.add(object);
  }
  return [...found];
}

const ownerOf = (path: string): string | null => leavesItsFolder(path) ? null : ownerFromPath(path);

/** Whose file a stored path names, and what goes with it: the objects to remove if
 * it is this person's, `other` if the path carries somebody else's id, `unclear` if
 * it carries nobody's or is malformed. Only the first may be removed. A row of
 * theirs is no proof: old backfills copied what an app had sent, unchecked. */
export function objectsOf(path: string, userId: string, bucket: string): string[] | 'other' | 'unclear' {
  const owner = ownerOf(path);
  if (owner !== userId) return owner ? 'other' : 'unclear';
  // A link carries its name encoded, and a stored key may contain a percent sign.
  const names = [path, ...otherReadings(path).filter(name => ownerOf(name) === userId)];
  return [...new Set([...names, ...(bucket === 'post-media' ? names.flatMap(name => uploadSiblings(name, userId)) : [])])];
}

/** A reference without an address may hold a key with a question mark in it. The one
 * reference parser (lib/storagePath) ends the path there, as it has to for a link,
 * so the key as it is written is added. Its folder is compared all the same. */
export function keyWithQuestion(value: string, bucket: string, userId: string): string[] {
  const key = value.startsWith(`${bucket}/`) && value.includes('?') ? objectsOf(value.slice(bucket.length + 1), userId, bucket) : [];
  return typeof key === 'string' ? [] : key;
}

/** Whether a media asset may take this object with it: it carries this person's id,
 * or is a key of that very asset, which names no person (4041). The same holds for
 * every other name Storage may have for it, since that one is removed as well. */
export const goesWithAsset = (path: unknown, assetId: string, userId: string): boolean =>
  typeof path === 'string' && [path, ...otherReadings(path)].every(name => ['person', 'record'].includes(purgePathOf(name, assetId, userId)));

/** A media asset can only be let go once its files are gone (4041), so one that
 * names a file not known to be theirs can be neither skipped nor erased. */
export const namesOwnFiles = (asset: { id: string; storage_path: string; thumbnail_path?: string | null }, userId: string): boolean =>
  [asset.storage_path, asset.thumbnail_path].every(path => path == null || goesWithAsset(path, asset.id, userId));

/** The relay, the resized-image address and a leading slash, written the way
 * lib/storagePath reads a reference. Anything else is returned as it is. */
export function plainReference(value: string): string {
  const address = /^(?:https?:\/\/[^/?#]+)?\/+(?:storage\/v1\/render\/image\/(?:public|sign|authenticated)|api\/media\/file)\/+((?:post-media|profile-media)\/[^?#]+)/i.exec(value);
  return address ? address[1]! : value.replace(/^\/+(?=(?:post-media|profile-media)\/)/, '');
}

/** Whether a value that led to no file still looks like one of this person's. */
export const looksLikeTheirs = (value: string, userId: string): boolean => {
  const text = value.toLowerCase(), id = userId.toLowerCase();
  return text.includes(id) && (/(?:post|profile)-media|\/storage\/v1\/|\/api\/media\//.test(text) || text.replace(/^\/+/, '').startsWith(`${id}/`));
};

/** What to remove, and what was seen and left: rows of theirs that name a file of
 * somebody else, names that look like theirs and lead to no object, and the media
 * records of the restored files they name. */
export type FileTargets = Array<{ bucket: string; path: string }> & { others: number; unclear: number; restored: string[] };
export const fileTargets = (): FileTargets => Object.assign([], { others: 0, unclear: 0, restored: [] });

type FileSource = { table: string; by: string; read: (sc: any) => any; order?: string; bare?: string; only?: readonly [column: string, values: readonly string[]] };
/** Columns that can name a file, in rows that go with the sign-in identity.
 * `by`: the column that names the person. `read`: written out for each table, so
 * the scans that read every select in the source can check it. `order`: a unique
 * column, where there is no id. `bare`: the column holds a path without its bucket.
 * `only`: the rows worth reading, by one column. */
const FILE_SOURCES: readonly FileSource[] = [
  // An album and a GIF keep their files inside the message text.
  { table: 'messages', by: 'sender_id', read: sc => sc.from('messages').select('body'), only: ['msg_type', ['media_album', 'gif']] },
  { table: 'highlights', by: 'owner_id', read: sc => sc.from('highlights').select('media_url, media_thumbnail_url') },
  { table: 'passport_memories', by: 'user_id', read: sc => sc.from('passport_memories').select('photo_url') },
  { table: 'passport_postcards', by: 'user_id', read: sc => sc.from('passport_postcards').select('media_url') },
  { table: 'rent_buddy_profiles', by: 'user_id', read: sc => sc.from('rent_buddy_profiles').select('cover_photo_url, gallery_urls, intro_video_url') },
  { table: 'rent_buddy_reviews', by: 'reviewer_id', read: sc => sc.from('rent_buddy_reviews').select('photos') },
  { table: 'event_media', by: 'uploader_id', read: sc => sc.from('event_media').select('media_url') },
  { table: 'event_posts', by: 'author_id', read: sc => sc.from('event_posts').select('media_urls') },
  { table: 'event_drafts', by: 'host_id', read: sc => sc.from('event_drafts').select('data') },
  { table: 'collections', by: 'owner_id', read: sc => sc.from('collections').select('cover_url') },
  { table: 'appeals', by: 'appellant_id', read: sc => sc.from('appeals').select('evidence_url') },
  // The addresses beside the paths. A client may write its own thumbnail_url.
  { table: 'post_media', by: 'user_id', read: sc => sc.from('post_media').select('public_url, thumbnail_url, feed_url, recovery_snapshot') },
  // A photo taken out of a memory again is named by the command that added it.
  { table: 'memory_command_receipts', by: 'actor_user_id', read: sc => sc.from('memory_command_receipts').select('result_json'), order: 'idempotency_key' },
  // The original of a recording that was never published has no other record.
  { table: 'recording_capture_stamps', by: 'owner_id', read: sc => sc.from('recording_capture_stamps').select('storage_path'), bare: 'post-media' },
];
/** The same, with the names of the columns each one reads. */
export const ACCOUNT_FILE_COLUMNS: ReadonlyArray<FileSource & { columns: readonly string[] }> = FILE_SOURCES.map(source =>
  ({ ...source, columns: source.read({ from: () => ({ select: (list: string) => list }) }).split(', ') }));

/** Every text inside a stored value, whatever its shape. The caller decides which
 * of them is a file of this person's; nothing here does. */
export function textsIn(value: unknown): string[] {
  if (typeof value === 'string') {
    if (!/^\s*[[{]/.test(value)) return [value];
    try { return textsIn(JSON.parse(value)); } catch { return [value]; }
  }
  return value && typeof value === 'object' ? Object.values(value).flatMap(textsIn) : [];
}

/** Steps whose rows outlast the account when they fail, with a word for the
 * operator. Their tables let go of the name and keep the text, or have no link to
 * the account at all. Everything else a step removes goes with the identity too.
 * The same test derives this list from the schema. */
export const LASTING_REMOVALS: Readonly<Record<string, string>> = {
  delete_messages: 'messages', delete_hidden_gems: 'hidden places', delete_notifications_actor: 'notifications about them',
  delete_compass_memories: 'notes for the assistant', erase_intel_contributions: 'reports about places',
};
