/** Buckets and folders as Storage shows them, for every fake storage in these tests.
 *
 * `listFolder` is storage.search of the baseline (20260819_baseline_structure.sql) for the
 * order by name, step by step, with everything about it that surprises: case is folded
 * before sorting, a name comes without its folder, a folder has no id, a page has at
 * most 1500 names, and two kinds of names are passed over (see below). A case of
 * db/accountDeletionLeftoverFiles.db.test.ts asks both the same questions. */
import { createHash } from 'node:crypto';

export interface ListedName { name: string; id: string | null; metadata: { size: number } | null }
export interface ListOptions { limit?: number; offset?: number; search?: string; sortBy?: { column?: string; order?: string } }

/** Storage's words for a bucket that is not there, or that the client may not see. */
export const BUCKET_MISSING = { name: 'StorageApiError', status: 400, statusCode: '404', message: 'Bucket not found' } as const;

/** The same file has the same id each time it is listed, and a file that comes back a new one is up to the fake. */
export const objectId = (key: string): string => createHash('sha256').update(key).digest('hex').replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-4$3-8$4-$5');
const byBytes = (left: string, right: string): number => Buffer.compare(Buffer.from(left), Buffer.from(right));
/** The part of a name up to the next slash behind the prefix, or null if there is none. */
const folderIn = (name: string, prefix: number): string | null => { const slash = name.indexOf('/', prefix); return slash < 0 ? null : name.slice(0, slash + 1); };

/** What `list` answers for a folder of one bucket. `names`: every key in that bucket.
 * Storage sorts by bytes, but lower(name) uses the database's case rules before sorting. */
export function listFolder(names: Iterable<string>, folder = '', { limit = 100, offset = 0, search = '', sortBy }: ListOptions = {}, idOf = objectId, fold = (value: string) => value.toLowerCase()): ListedName[] {
  if (sortBy?.column && sortBy.column !== 'name') throw new Error(`storageFolders lists by name only, not by ${sortBy.column}`);
  const prefix = `${folder}${folder && !folder.endsWith('/') ? '/' : ''}`, level = `${prefix}${search}`.split('/').length, wanted = fold(prefix + search);
  const most = Math.min(limit, 1500), batch = Math.min(Math.max(most * 2, 100), 1000), up = sortBy?.order !== 'desc', page: ListedName[] = [];
  const rows = [...new Set(names)].map(name => ({ name, lower: fold(name) })).filter(({ lower }) => lower.startsWith(wanted))
    .sort((left, right) => byBytes(left.lower, right.lower) || byBytes(left.name, right.name));
  if (!up) rows.reverse();
  // Where to go on: the first row that is not before (after) this text.
  const after = (text: string) => { let low = 0, high = rows.length; while (low < high) { const middle = low + high >> 1, order = byBytes(rows[middle]!.lower, text); if (up ? order < 0 : order >= 0) low = middle + 1; else high = middle; } return low; };
  let seek = up ? wanted : `${rows[0]?.lower ?? ''}/`, passed = 0;
  while (page.length < most) {
    const at = after(seek), first = rows[at];
    if (!first) break;
    const inside = folderIn(first.lower, wanted.length);
    if (inside) {
      if (passed < offset) passed++;
      else page.push({ name: folderIn(first.name, wanted.length)!.replace(/\/+$/, '').split('/')[level - 1] ?? '', id: null, metadata: null });
      seek = up ? `${inside.slice(0, -1)}0` : inside;
      continue;
    }
    for (const { name, lower } of rows.slice(at, at + batch)) {
      // Downwards the search goes on below this name, so a folder with no other file in it is passed over.
      if (folderIn(lower, wanted.length)) { seek = lower; break; }
      if (passed < offset) passed++;
      else page.push({ name: name.split('/')[level - 1] ?? '', id: idOf(name), metadata: { size: 100 } });
      // Upwards it goes on behind this slash, so after a full batch a name that only adds a dot to this one is passed over.
      seek = up ? `${lower}/` : lower;
      if (page.length >= most) break;
    }
  }
  return page;
}

/** Gives a fake storage its folders, and its buckets if it has none of its own. `stored`:
 * the `<bucket>/<path>` of every file that is there at this moment. `missing`: buckets that
 * do not exist. */
export function withFolders<Bucket extends object>(storage: { from(bucket: string): Bucket; getBucket?(id: string): Promise<unknown> }, stored: () => Iterable<string> = () => [], missing: readonly string[] = []) {
  return {
    getBucket: async (id: string): Promise<any> => missing.includes(id) ? { data: null, error: BUCKET_MISSING } : { data: { id, name: id, public: false }, error: null },
    ...storage,
    from: (bucket: string) => ({
      ...storage.from(bucket),
      async list(folder?: string, options?: ListOptions) {
        if (missing.includes(bucket)) return { data: [], error: null };
        const names = [...stored()].filter(key => key.startsWith(`${bucket}/`)).map(key => key.slice(bucket.length + 1));
        return { data: listFolder(names, folder, options, name => objectId(`${bucket}/${name}`)), error: null };
      },
    }),
  };
}
