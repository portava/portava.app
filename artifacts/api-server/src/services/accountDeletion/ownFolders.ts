/** The files of a leaving person that no row names: a photo that was replaced, an upload
 * that was never attached, a voice message that was never sent. Nothing in the database
 * leads to them, so the person's own folders are read, just before the sign-in identity
 * goes.
 *
 * A folder says whose file it is, because the person's id is part of its name. It does
 * not say that nobody needs the file. So two kinds stay. A row that outlives the person
 * names the first, and leads to it. A media record or a post of somebody else has the
 * second, which may be their file. Everything else goes, and what may be left is
 * returned by name.
 *
 * What `list` does was read in Storage's own function (storage.search, in the baseline),
 * and a database case runs this code against it:
 * - A bucket that is missing, or that the client may not see, looks like an empty one.
 * - Capital letters make no difference to it, but they do to a removal. It gives a name
 *   without its folder, so both ways to write the id are read, one after the other.
 * - It reads 1000 names in one go. Upwards it passes over a name that only adds to the
 *   last of them (`1.mp4.poster.jpg` after `1.mp4`), and downwards over a folder with a
 *   single file. So a long folder is read both ways. */
import { removeObjects } from '../../lib/media/objectRemoval.js';
import { keyInAddress, leavesItsFolder, otherNamesOf } from '../../lib/media/purgePaths.js';
import { validAssetId as isUuid } from '../../lib/media/adaptive/types.js';
import { logger } from '../../lib/logger.js';
import { textsIn } from './accountFiles.js';

type NamedFile = { bucket: string; path: string };
type StoredFile = NamedFile & { id: string };

/** What comes before the id. The first five are the folders lib/mediaAccess calls a
 * person's own, whichever bucket they are in. */
const MEDIA_FOLDERS = ['', 'stories/', 'memories/', 'avatars/', 'covers/', 'message-upload-parts/'];
/** Every bucket with files of people. test/helpers/storageWriters.ts has each place in the
 * source that writes a file, and a new one fails there until somebody says whose it is. */
export const PERSON_FOLDERS: Readonly<Record<string, readonly string[]>> = {
  'post-media': MEDIA_FOLDERS, 'profile-media': MEDIA_FOLDERS, 'generated-media-private': [''],
};

type Because = 'cover' | 'place' | 'report';
type StayingRow = { table: string; column: string; because: Because; read: (sc: any, like: string, userId: string) => any; order?: string };
/** Rows that stay without the person and can name a file of theirs, whoever made the row.
 * The owner has decided that covers go, and the photos of a place that somebody sent in for
 * everybody (decision 5). The approved rulings empty the column first, and then nothing here
 * keeps the file. Without them the row still shows it, and it stays. A report needs its evidence:
 * the photo that was sent in, a second one among its words (openReportAddition.ts), and
 * the copy of what was reported, where an album is a text. That copy of a message goes
 * with the report, and the report with whoever made it, so `report_id` is read beside it.
 * accountFileColumns.ts has the reason for every other column. */
export const STAYING_ROWS: readonly StayingRow[] = [
  { table: 'events', column: 'cover_url', because: 'cover', read: (sc, like) => sc.from('events').select('cover_url').ilike('cover_url', like) },
  { table: 'trips', column: 'cover_url', because: 'cover', read: (sc, like) => sc.from('trips').select('cover_url').ilike('cover_url', like) },
  { table: 'circles', column: 'cover_image_url', because: 'cover', read: (sc, like) => sc.from('circles').select('cover_image_url').ilike('cover_image_url', like) },
  { table: 'discovery_places', column: 'photos', because: 'place', read: (sc, _like, userId) => sc.from('discovery_places').select('photos').eq('submitted_by', userId) }, // a list, which `ilike` cannot search
  { table: 'moderation_reports', column: 'image_url', because: 'report', read: (sc, like) => sc.from('moderation_reports').select('image_url').ilike('image_url', like) },
  { table: 'moderation_reports', column: 'details', because: 'report', read: (sc, like) => sc.from('moderation_reports').select('details').ilike('details', like) },
  { table: 'moderation_report_captures', column: 'snapshot', because: 'report', order: 'report_id', read: (sc, like) => sc.from('moderation_report_captures').select('snapshot').ilike('snapshot->>excerpt', like) },
  { table: 'telegraph_report_evidence', column: 'media_url_snapshot', because: 'report', read: (sc, like) => sc.from('telegraph_report_evidence').select('report_id, media_url_snapshot').ilike('media_url_snapshot', like) },
  { table: 'telegraph_report_evidence', column: 'body_snapshot', because: 'report', read: (sc, like) => sc.from('telegraph_report_evidence').select('report_id, body_snapshot').ilike('body_snapshot', like) },
  { table: 'telegraph_report_evidence', column: 'context', because: 'report', read: (sc, like) => sc.from('telegraph_report_evidence').select('report_id, context').ilike('context->>messages', like) },
];

/** Storage gives 100 names where nobody asks for a number, so a shorter page was not cut. */
const NAMES_AT_ONCE = 1000, NEVER_CUT = 100, ROWS_AT_ONCE = 500, MOST_ROW_PAGES = 200;
/** The names of files and folders after which a look asks for no further page, and how
 * often an attempt looks. The last look removes nothing: what it still finds, and nobody
 * needs, is named. */
const MOST_NAMES = 5_000, LOOKS = 4;

export const FOLDERS_UNREAD = 'own_folders_unread';
export const NEEDS_UNREAD = 'needed_files_unread';
export const MEDIA_RECORD_MADE = 'media_record_made';
/** Not a fault: there are more files than one attempt takes. */
export const MORE_FILES = 'more_files_in_own_folders';
export const FILES_STUCK = 'files_in_own_folders_stuck';

/** What could not be read, for whoever looks into it: a bucket or a table and the answer's
 * number, and neither a name nor an id. */
function unread(code: typeof FOLDERS_UNREAD | typeof NEEDS_UNREAD, what: string, error: any): Error {
  logger.warn({ what, answer: error?.statusCode ?? error?.code ?? error?.status ?? 'none' }, 'account deletion could not read what it needs to clear the folders of a person');
  return new Error(code === FOLDERS_UNREAD ? `${code}:${what}` : code);
}
/** Storage's words for a bucket that is not there. Whoever may not see it hears the same. */
const saysBucketMissing = (error: any): boolean => error?.statusCode === '404' && error.message === 'Bucket not found';
/** The buckets whose folders can be read. One bucket that is shown makes the client the
 * service's own, and then a missing one is really missing. */
async function bucketsShown(sc: any): Promise<string[]> {
  const shown: string[] = [], missing: string[] = [];
  for (const bucket of Object.keys(PERSON_FOLDERS)) {
    let answer: any;
    try { answer = await sc.storage.getBucket(bucket); } catch { /* no answer */ }
    if (!answer?.error && answer?.data?.id === bucket) shown.push(bucket);
    else if (saysBucketMissing(answer?.error)) missing.push(bucket);
    else throw unread(FOLDERS_UNREAD, bucket, answer?.error);
  }
  if (shown.length === 0) throw unread(FOLDERS_UNREAD, missing.join(', '), { code: 'no bucket is shown' });
  return shown;
}

/** One page of a folder. A folder inside it has no id. */
async function pageOf(sc: any, bucket: string, folder: string, order: 'asc' | 'desc', offset: number): Promise<Array<{ name: string; id: string | null }>> {
  let answer: any;
  try { answer = await sc.storage.from(bucket).list(folder, { limit: NAMES_AT_ONCE, offset, sortBy: { column: 'name', order } }); } catch { /* no answer */ }
  const page = answer?.data;
  if (!answer || answer.error || !Array.isArray(page) || page.some(entry => typeof entry?.name !== 'string' || entry.name.includes('/') || entry.id !== null && typeof entry.id !== 'string')) throw unread(FOLDERS_UNREAD, bucket, answer?.error);
  return page;
}

type Found = { files: StoredFile[]; names: number; most: number };
/** A folder with everything inside, until Storage has nothing more to give or the limit is
 * passed. A short page with nothing new is the end as well: a file arrived and moved the
 * last names on. A long one means that this Storage begins again each time, so nobody
 * knows what follows. */
async function readFolder(sc: any, bucket: string, folder: string, found: Found): Promise<void> {
  const seen = new Set<string>();
  for (const order of ['asc', 'desc'] as const) {
    const turn = new Set<string>();
    for (let offset = 0; found.names <= found.most;) {
      const page = await pageOf(sc, bucket, folder, order, offset), before = turn.size;
      if (page.length === 0) break;
      for (const { name, id } of page) {
        const entry = `${id} ${name}`;
        turn.add(entry); if (seen.has(entry)) continue; seen.add(entry); found.names++;
        if (id === null) await readFolder(sc, bucket, `${folder}${name}/`, found);
        else found.files.push({ bucket, path: `${folder}${name}`, id });
      }
      if (turn.size === before) { if (page.length < NEVER_CUT) break; throw unread(FOLDERS_UNREAD, bucket, { code: 'the same page twice' }); }
      offset += page.length;
    }
    if (seen.size < NAMES_AT_ONCE) return;
  }
}

/** One name for a file, however its folder is written. */
const nameOf = ({ bucket, path }: NamedFile): string => `${bucket}/${path}`.toLowerCase();
/** The files of one upload share the name up to its first dot: the original, its smaller
 * copies, a poster. What happens to one of them happens to all. A dot in front begins a
 * name and ends none. */
function uploadOf(file: NamedFile): string {
  const name = nameOf(file), dot = file.bucket === 'post-media' ? name.indexOf('.', name.lastIndexOf('/') + 2) : -1;
  return dot < 0 ? name : name.slice(0, dot);
}

/** A text as it stands and without its escapes, for a name inside another address, and
 * for an address in an address in an address. */
function readings(text: string): string {
  const read = [text];
  while (read.length < 6) {
    const last = read.at(-1)!, plain = last.replace(/(?:%[0-9a-f]{2})+/gi, part => { try { return decodeURIComponent(part); } catch { return part; } });
    if (plain === last) break;
    read.push(plain);
  }
  return read.join('\n').toLowerCase();
}
const PLACES = Object.entries(PERSON_FOLDERS).flatMap(([bucket, folders]) => folders.map(folder => `${bucket}/${folder}`));
/** Whether a text names a file or a copy of it, in an address of whatever kind or in none.
 * It does not if the name goes on, or if the text gives it another bucket or folder. */
function isNamedIn(text: string, file: NamedFile): boolean {
  const name = uploadOf(file).slice(file.bucket.length + 1), elsewhere = PLACES.filter(place => place !== `${file.bucket}/`);
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) if (!/[\w-]/.test(text.charAt(at + name.length)) && !elsewhere.some(place => text.endsWith(place, at))) return true;
  return false;
}

/** Every row that a question matches. More than can be read is no answer either. */
async function everyRow(table: string, ask: () => any, order = 'id'): Promise<any[]> {
  const rows: any[] = [];
  for (let page = 0; page < MOST_ROW_PAGES; page++) {
    let answer: any;
    try { answer = await ask().order(order, { ascending: true }).range(rows.length, rows.length + ROWS_AT_ONCE - 1); } catch { /* no answer */ }
    if (!answer || answer.error || !Array.isArray(answer.data)) throw unread(NEEDS_UNREAD, table, answer?.error);
    rows.push(...answer.data);
    if (answer.data.length < ROWS_AT_ONCE) return rows;
  }
  throw unread(NEEDS_UNREAD, table, { code: 'more rows than it reads' });
}
/** Which files the staying rows need. Each text in them that has the person's id as a
 * folder is searched for the file. The deletion asks this before its first removal by name
 * as well, because a post or a message of theirs can name the same file.
 *
 * A report by this person goes with them, and its evidence too, unless the approved rulings
 * keep the report (docs/qualification/deletion-table-rulings). They run in between, so only
 * the last question knows it. The first one counts with every report (`everyReport`). */
export async function neededFiles(sc: any, userId: string, everyReport = false): Promise<(file: NamedFile) => Because | undefined> {
  const id = userId.toLowerCase(), texts: Array<[text: string, because: Because]> = [];
  const ownReports = new Set(everyReport ? [] : (await everyRow('reports', () => sc.from('reports').select('id').eq('reporter_id', userId))).map(report => report.id));
  for (const { table, column, because, read, order } of STAYING_ROWS) for (const row of await everyRow(table, () => read(sc, `%${id}%`, userId), order)) {
    if (row.report_id && ownReports.has(row.report_id)) continue;
    for (const text of textsIn(row[column]).map(readings)) if (text.includes(`${id}/`)) texts.push([text, because]);
  }
  return file => texts.find(([text]) => isNamedIn(text, file))?.[1];
}

/** The columns in which a media record or a post names a file. `whose`: those that say whose
 * row it is. Each name is written out, because a test compares them with the database. */
const NAMING_ROWS: ReadonlyArray<{ table: string; whose: readonly string[]; column: string; read: (sc: any, like: string) => any }> = [
  { table: 'media_assets', whose: ['owner_user_id', 'uploader_user_id'], column: 'storage_path', read: (sc, like) => sc.from('media_assets').select('owner_user_id, uploader_user_id, storage_bucket, storage_path').ilike('storage_path', like) },
  { table: 'media_assets', whose: ['owner_user_id', 'uploader_user_id'], column: 'thumbnail_path', read: (sc, like) => sc.from('media_assets').select('owner_user_id, uploader_user_id, storage_bucket, thumbnail_path').ilike('thumbnail_path', like) },
  { table: 'media_assets', whose: ['owner_user_id', 'uploader_user_id'], column: 'public_url', read: (sc, like) => sc.from('media_assets').select('owner_user_id, uploader_user_id, storage_bucket, public_url').ilike('public_url', like) },
  { table: 'media_assets', whose: ['owner_user_id', 'uploader_user_id'], column: 'thumbnail_url', read: (sc, like) => sc.from('media_assets').select('owner_user_id, uploader_user_id, storage_bucket, thumbnail_url').ilike('thumbnail_url', like) },
  { table: 'post_media', whose: ['user_id'], column: 'storage_path', read: (sc, like) => sc.from('post_media').select('user_id, storage_bucket, storage_path').ilike('storage_path', like) },
  { table: 'post_media', whose: ['user_id'], column: 'thumbnail_storage_path', read: (sc, like) => sc.from('post_media').select('user_id, storage_bucket, thumbnail_storage_path').ilike('thumbnail_storage_path', like) },
  { table: 'post_media', whose: ['user_id'], column: 'feed_storage_path', read: (sc, like) => sc.from('post_media').select('user_id, storage_bucket, feed_storage_path').ilike('feed_storage_path', like) },
  { table: 'post_media', whose: ['user_id'], column: 'public_url', read: (sc, like) => sc.from('post_media').select('user_id, storage_bucket, public_url').ilike('public_url', like) },
  { table: 'post_media', whose: ['user_id'], column: 'thumbnail_url', read: (sc, like) => sc.from('post_media').select('user_id, storage_bucket, thumbnail_url').ilike('thumbnail_url', like) },
  { table: 'post_media', whose: ['user_id'], column: 'feed_url', read: (sc, like) => sc.from('post_media').select('user_id, storage_bucket, feed_url').ilike('feed_url', like) },
];
/** Which files the rows of somebody else name, however they spell it: an old post can have
 * the name with a query or as an address. The rows of the person are gone by now, so what
 * still has their id in a name are a few rows. */
async function namedByOthers(sc: any, userId: string): Promise<(file: NamedFile) => boolean> {
  const id = userId.toLowerCase(), texts: string[] = [];
  for (const { table, whose, column, read } of NAMING_ROWS)
    for (const row of await everyRow(table, () => read(sc, `%${id}%`))) {
      if (whose.some(of => String(row[of] ?? '').toLowerCase() === id)) continue;
      const name = String(row[column] ?? '');
      texts.push(readings(column.endsWith('_url') ? name : `${row.storage_bucket}/${name.replace(/^\/+/, '')}`)); // a path has its bucket beside it, and an address has it inside
    }
  return file => texts.some(text => isNamedIn(text, file));
}

/** `others`: a media record or a post of somebody else has it. `doubt`: its name could lead
 * out of the folder, so nothing is asked of Storage under it. */
type Fate = Because | 'others' | 'doubt' | 'goes';
async function fatesOf(sc: any, userId: string, files: readonly StoredFile[]): Promise<Map<StoredFile, Fate>> {
  const fates = new Map<StoredFile, Fate>();
  if (files.length === 0) return fates;
  const because = await neededFiles(sc, userId), byOthers = await namedByOthers(sc, userId);
  for (const file of files) fates.set(file, leavesItsFolder(file.path) ? 'doubt' : because(file) ?? 'goes');
  for (const bucket of Object.keys(PERSON_FOLDERS)) {
    const open = files.filter(file => file.bucket === bucket && fates.get(file) === 'goes');
    if (open.length === 0) continue;
    // A row may have the name as it stood in an address.
    const person = userId.toLowerCase(), written = (path: string) => [path, encodeURI(path), keyInAddress(path)];
    const { kept, taken } = await otherNamesOf(sc, { owner_user_id: person, storage_bucket: bucket }, [...new Set(open.flatMap(({ path }) => written(path)))], person).catch(error => { throw unread(NEEDS_UNREAD, 'media_assets, post_media', error); });
    if (kept.length > 0) throw new Error(MEDIA_RECORD_MADE);
    const others = new Set(taken), theirs = new Set(open.filter(file => written(file.path).some(name => others.has(name)) || byOthers(file)).map(uploadOf));
    for (const file of open) if (theirs.has(uploadOf(file))) fates.set(file, 'others');
  }
  return fates;
}

/** `left`: what may still be there, by name. `gone`: of the names an earlier attempt kept,
 * those whose file is gone. The numbers count files that stay, by reason. */
export interface OwnFolders { removed: number; cover: number; place: number; report: number; others: number; doubt: number; left: NamedFile[]; gone: NamedFile[] }

/** Clears every folder of the person, in every bucket. `earlier`: names that an earlier
 * attempt could not confirm gone. Everything is read before anything is removed, because
 * a removal moves the pages behind it. Then the folders are read again: a file can have
 * arrived, or the list can have passed over one. */
export async function clearOwnFolders(sc: any, userId: string, earlier: readonly NamedFile[] = [], most = MOST_NAMES): Promise<OwnFolders> {
  if (!isUuid(userId)) throw new Error('not the id of an account'); // `stories` would name the folder of everybody
  const result: OwnFolders = { removed: 0, cover: 0, place: 0, report: 0, others: 0, doubt: 0, left: [], gone: [] };
  const buckets = await bucketsShown(sc), settled = new Set<string>(), staying = new Set<string>(), asked: NamedFile[] = [];
  const settle = (file: StoredFile, fate: Exclude<Fate, 'goes'>) => {
    settled.add(`${file.id} ${nameOf(file)}`); staying.add(`${file.bucket}/${file.path}`);
    if (!file.id && fate !== 'doubt') return; // only an earlier name, and no folder shows the file: it stays on the list
    result[fate]++;
    if (fate === 'others' || fate === 'doubt') result.left.push({ bucket: file.bucket, path: file.path });
  };
  for (let look = 1, open = 1; open > 0; look++) {
    const before = result.removed; let more = false; open = 0;
    for (const id of new Set([userId.toLowerCase(), userId.toUpperCase()])) {
      const folders = buckets.flatMap(bucket => PERSON_FOLDERS[bucket]!.map(before => ({ bucket, folder: `${before}${id}/` }))), found: Found = { files: [], names: 0, most };
      await Promise.all(folders.map(({ bucket, folder }) => readFolder(sc, bucket, folder, found)));
      const listed = new Set(found.files.map(({ bucket, path }) => `${bucket}/${path}`)); more ||= found.names > most;
      if (look === 1) for (const { bucket, path } of earlier.filter(name => folders.some(({ bucket, folder }) => name.bucket === bucket && name.path.startsWith(folder)))) {
        asked.push({ bucket, path }); if (!listed.has(`${bucket}/${path}`)) found.files.push({ bucket, path, id: '' });
      }
      const fates = await fatesOf(sc, userId, found.files.filter(file => !settled.has(`${file.id} ${nameOf(file)}`)));
      for (const bucket of buckets) {
        const going = [...fates].filter(([file, fate]) => file.bucket === bucket && fate === 'goes').map(([file]) => file), paths = [...new Set(going.map(({ path }) => path))];
        if (paths.length === 0) continue;
        const { removed, inDoubt } = look < LOOKS ? await removeObjects(sc, bucket, paths) : { removed: 0, inDoubt: paths }, doubtful = new Set(inDoubt);
        result.removed += removed; open += look < LOOKS ? paths.length : 0;
        for (const file of going) if (doubtful.has(file.path)) settle(file, 'doubt');
      }
      for (const [file, fate] of fates) if (fate !== 'goes') settle(file, fate);
    }
    if (more) throw new Error(result.removed > before ? MORE_FILES : FILES_STUCK);
  }
  result.gone = asked.filter(({ bucket, path }) => !staying.has(`${bucket}/${path}`));
  return result;
}

/** What the reply says about files that stay, without a name. The mark on the receipt means
 * that a file may be left and no row leads to it any more. For a cover, a photo of a place
 * or a piece of evidence a row does on this day, and nothing about it is in doubt, so those
 * get no mark: whoever works through the marks would only find a file that is meant to be
 * there. Nothing removes it once that row goes, too (README, Known limits). The words at
 * the end of the other two set the mark (receiptEvidence.ts), and their names are kept. */
export const whatStayed = ({ cover, place, report, others, doubt }: OwnFolders): string[] => [
  cover > 0 && `${cover} file(s) in the folders of this person were kept, because an event, a trip or a circle that stays has them as its cover`,
  place > 0 && `${place} file(s) in the folders of this person were kept, because a place that they sent in for everybody stays and shows them`,
  report > 0 && `${report} file(s) in the folders of this person were kept, because a report that stays has them as evidence`,
  others > 0 && `${others} file(s) in the folders of this person were kept, because a media record or a post of somebody else has them — those objects may remain in storage`,
  doubt > 0 && `${doubt} file(s) in the folders of this person were not confirmed removed — those objects may remain in storage`,
].filter(text => text !== false);

const AGAIN = 'Start another reviewed attempt, which looks again.';
const REFUSALS: Readonly<Record<string, string>> = {
  [FOLDERS_UNREAD]: `Not every folder with stored files of this person could be read to its end, so nobody can say what is left there. ${AGAIN} If it stops here again, somebody with access to Storage has to find out why.`,
  [NEEDS_UNREAD]: `Whether somebody still needs one of the stored files of this person could not be read: as a cover, as evidence for a report, or in a post of somebody else. None of them was removed after that. ${AGAIN}`,
  [MEDIA_RECORD_MADE]: 'A media record of this person was made while this attempt ran, or could not be ruled out. Start another reviewed attempt, which removes it with its files.',
  [MORE_FILES]: 'This attempt removed as many files from the folders of this person as one attempt takes, and nothing went wrong. Continue: start the next attempt, which goes on with the rest.',
  [FILES_STUCK]: 'The folders of this person hold more files than one attempt looks at, and none of those could be removed. Another attempt stops in the same place. Somebody with access to Storage has to look at them first.',
};
/** The words for an administrator when the folders could not be cleared to the end. */
export const ownFoldersRefusal = (error: string): string => REFUSALS[error.split(':')[0]!]
  ?? `Some stored files of this person may be left, and their names could not be read or stored for a later check. They are still in the person's folders. ${AGAIN}`;
