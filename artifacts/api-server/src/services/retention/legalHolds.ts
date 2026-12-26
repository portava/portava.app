/** Legal holds: particular records that have to stay for a named reason (records_and_requests.sql). Planning brief, page 5.
 *
 * The rows are copied by the database in the same step. Their files are copied here into the restricted place `_retained/`, where
 * only the server can open them. So the account can go on, and also be deleted, while the evidence stays. When a file cannot be
 * copied the hold says how many are missing, and it can be tried again. */
import { logger as rootLogger } from '../../lib/logger.js';
import { postMediaStorageRef } from '../../lib/media/postMediaModerationHold.js';
import { photosOfReport } from '../../lib/reportPhotos.js';

const logger = rootLogger.child({ service: 'legalHolds' }), CLOSED = ['post-media', 'generated-media-private'];
type File = { bucket: string; path: string };
const named = (...refs: unknown[]): (File | null)[] => refs.filter((ref): ref is string => typeof ref === 'string' && ref !== '').map(ref => { const file = postMediaStorageRef(ref); return file.kind === 'object' ? { bucket: file.bucket, path: file.path } : null; });
/** The files of these records. Null in the list: an address that leads to none of our files, or that nobody can read. */
async function filesOf(sc: any, table: string, ids: readonly string[]): Promise<(File | null)[] | null> {
  const read = async (from: string, columns: string, by: string, values: readonly string[]): Promise<any[] | null> => { const { data, error } = await sc.from(from).select(columns).in(by, values); return error ? null : data; };
  if (table === 'media_assets') { const rows = await read('media_assets', 'storage_bucket, storage_path, thumbnail_path', 'id', ids); return rows?.flatMap(row => [row.storage_path, row.thumbnail_path].filter(Boolean).map((path: string) => ({ bucket: row.storage_bucket as string, path }))) ?? null; }
  if (table === 'posts') { const rows = await read('post_media', 'storage_bucket, storage_path, thumbnail_storage_path, feed_storage_path', 'post_id', ids); return rows?.flatMap(row => [row.storage_path, row.thumbnail_storage_path, row.feed_storage_path].filter(Boolean).map((path: string) => ({ bucket: (row.storage_bucket ?? 'post-media') as string, path }))) ?? null; }
  if (table === 'messages') { const rows = await read('messages', 'media_url, media_thumbnail_url', 'id', ids); return rows?.flatMap(row => named(row.media_url, row.media_thumbnail_url)) ?? null; }
  if (table === 'events') { const rows = await read('events', 'cover_url', 'id', ids), more = await read('event_media', 'media_url', 'event_id', ids); return rows && more && [...rows, ...more].flatMap(row => named(row.cover_url, row.media_url)); }
  if (table === 'moderation_reports') { const rows = await read('moderation_reports', 'image_url, details', 'id', ids); return rows?.flatMap(row => named(...photosOfReport(row))) ?? null; }
  if (table === 'telegraph_report_evidence') { const rows = await read('telegraph_report_evidence', 'media_url_snapshot', 'id', ids); return rows?.flatMap(row => named(row.media_url_snapshot)) ?? null; }
  return [];
}
/** Copies the files of a hold. Answers how many are missing. */
export async function copyFilesOfHold(sc: any, hold: string, table: string, ids: readonly string[]): Promise<number> {
  const found = await filesOf(sc, table, ids), files = [...new Map((found ?? []).filter((file): file is File => file !== null).map(file => [`${file.bucket}/${file.path}`, file])).values()], copied: File[] = []; let missing = found === null ? 1 : found.filter(file => file === null).length;
  for (const [at, file] of files.entries()) {
    const to = `_retained/legal-hold/${hold}/${at}`, bucket = CLOSED.includes(file.bucket) ? file.bucket : CLOSED[0]!;
    const answer = await sc.storage.from(file.bucket).copy(file.path, to, ...(bucket === file.bucket ? [] : [{ destinationBucket: bucket }])).catch((err: unknown) => ({ error: err })); if (answer.error) missing++; else copied.push({ bucket, path: to });
  }
  const { data, error } = await sc.rpc('legal_hold_files_set', { p_hold: hold, p_files: copied, p_missing: missing }); if (error || data !== true) { logger.error({ hold, code: error?.code }, 'legal hold: where the copies are could not be stored'); return Math.max(missing, 1); }
  if (missing > 0) logger.error({ hold, missing }, 'legal hold: not every file could be copied'); return missing;
}
