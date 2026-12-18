/** Which stored files go with an account, beyond the columns that
 * AccountDeletionService reads by hand.
 *
 * test/db/accountDeletionInterruption.db.test.ts compares this with the live
 * schema: a new column that can name a file, in a table that goes with the
 * account, fails there until it is listed here or given a reason. */
import { posterPathFor } from '../../lib/mediaPosterPath.js';

const GENERAL_UPLOAD = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9]{10,16})\.([a-z0-9]{2,5})$/i;
const VIDEO = /^(mp4|mov|webm)$/i;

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

/** Columns that can name a file, in rows that go with the sign-in identity.
 * `bare`: the column holds a path without its bucket. `only`: the rows worth
 * reading, by one column. */
export const ACCOUNT_FILE_COLUMNS: ReadonlyArray<{ table: string; by: string; columns: readonly string[]; bare?: string; only?: readonly [column: string, values: readonly string[]] }> = [
  // An album and a GIF keep their files inside the message text.
  { table: 'messages', by: 'sender_id', columns: ['body'], only: ['msg_type', ['media_album', 'gif']] },
  { table: 'highlights', by: 'owner_id', columns: ['media_url', 'media_thumbnail_url'] },
  { table: 'passport_memories', by: 'user_id', columns: ['photo_url'] },
  { table: 'passport_postcards', by: 'user_id', columns: ['media_url'] },
  { table: 'rent_buddy_profiles', by: 'user_id', columns: ['cover_photo_url', 'gallery_urls', 'intro_video_url'] },
  { table: 'rent_buddy_reviews', by: 'reviewer_id', columns: ['photos'] },
  { table: 'event_media', by: 'uploader_id', columns: ['media_url'] },
  { table: 'event_posts', by: 'author_id', columns: ['media_urls'] },
  { table: 'event_drafts', by: 'host_id', columns: ['data'] },
  { table: 'collections', by: 'owner_id', columns: ['cover_url'] },
  { table: 'appeals', by: 'appellant_id', columns: ['evidence_url'] },
  // The original of a recording that was never published has no other record.
  { table: 'recording_capture_stamps', by: 'owner_id', columns: ['storage_path'], bare: 'post-media' },
];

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
