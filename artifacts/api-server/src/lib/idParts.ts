/**
 * Reads that name their rows by a list of ids, however long the list is.
 *
 * supabase-js sends a read as a GET, so every id of `.in("id", ids)` stands in
 * the address, 39 characters each with its comma. A server takes about 16 KB of
 * address, some take 8: past some 200 to 400 ids the read is refused as a whole,
 * and the list behind it stops loading for exactly the people who use it most.
 *
 * So a read names at most IDS_PER_READ ids, a long list is asked for in parts, a
 * few side by side, and the parts are put together again here. Three rules:
 *
 *   - A part that cannot be read makes the whole answer an error. The other
 *     parts are never handed on as if they were everything.
 *   - Up to IDS_PER_READ ids it is one read, and its answer is passed on as it is.
 *   - Two lists in one read share the room (readByPairs, leaveOut).
 *
 * This file imports nothing, so that every reader can use it.
 */

/** 150 ids are about 6 KB, which leaves room for the columns and the other filters. BLOCK_AMONG_CHUNK is the same number. */
export const IDS_PER_READ = 150;
/** How many parts of one list are read at the same time. */
export const PARTS_AT_ONCE = 4;
/** PostgREST hands out at most this many rows for one read (db-max-rows), without saying that it cut. */
export const ROWS_PER_READ = 1_000;

interface Answer { data?: unknown; error?: unknown; count?: number | null }
type Rows<T> = { data: T[] | null; error: any };
export interface OrderBy { column: string; ascending?: boolean; nullsFirst?: boolean }
/** `limit` rows from the top, or `limit` rows after the first `from`. Without a limit: all that the read gives. */
export interface Page { order: OrderBy[]; limit?: number; from?: number }

/** What an id takes up in an address, with the comma behind it. A file's path or a name can take more. */
const ID_LENGTH = 36 + 3;

/** Every id once, in parts that fit into an address: `size` of them, or fewer when they are longer than an id is. */
export function idParts(ids: Iterable<string>, size = IDS_PER_READ): string[][] {
  const parts: string[][] = [];
  let part: string[] = [], room = 0;
  for (const id of new Set(ids)) {
    const length = encodeURIComponent(id).length + 3;
    if (part.length === 0 || part.length === size || length > room) {
      parts.push(part = []);
      room = size * ID_LENGTH;
    }
    part.push(id);
    room -= length;
  }
  return parts;
}

/** The answers in the order of the parts. After a round with an error nothing more is asked. */
async function answersOf<P>(parts: P[], read: (part: P) => PromiseLike<Answer>): Promise<Answer[]> {
  const answers: Answer[] = [];
  for (let at = 0; at < parts.length; at += PARTS_AT_ONCE) {
    answers.push(...await Promise.all(parts.slice(at, at + PARTS_AT_ONCE).map(async (part) => await read(part))));
    if (answers.some((answer) => answer?.error)) break;
  }
  return answers;
}

/** The rows of all parts, one part after the other. A single part is handed on as it is. */
function rowsOf<P, T>(parts: P[], read: (part: P) => PromiseLike<Answer>): Promise<Rows<T>> {
  // Keep single reads on the caller's original schedule, including concurrent search reads.
  if (parts.length === 1) {
    try { return Promise.resolve(read(parts[0]!)) as Promise<Rows<T>>; }
    catch (error) { return Promise.reject(error); }
  }
  return mergeRows(parts, read);
}

async function mergeRows<P, T>(parts: P[], read: (part: P) => PromiseLike<Answer>): Promise<Rows<T>> {
  const answers = await answersOf(parts, read);
  const broken = answers.find((answer) => answer?.error || !Array.isArray(answer?.data));
  if (broken) return { data: null, error: broken.error ?? new Error("a part of the list came back without rows") };
  return { data: answers.flatMap((answer) => answer.data as T[]), error: null };
}

/** All rows of these ids; for a list without an order of its own. */
export const readByIds = <T = any>(ids: Iterable<string>, read: (part: string[]) => PromiseLike<Answer>): Promise<Rows<T>> => rowsOf(idParts(ids), read);

/** All rows of these pairs, for a read that names two lists. They share the room: a short one leaves the other what it does not need. */
export function readByPairs<T = any>(ids: Iterable<string>, others: Iterable<string>, read: (part: string[], otherPart: string[]) => PromiseLike<Answer>): Promise<Rows<T>> {
  const one = new Set(ids), two = new Set(others), half = IDS_PER_READ / 2;
  const otherParts = idParts(two, IDS_PER_READ - Math.min(one.size, half));
  const pairs = idParts(one, IDS_PER_READ - Math.min(two.size, half)).flatMap((part) => otherParts.map((otherPart) => [part, otherPart] as const));
  return rowsOf(pairs, ([part, otherPart]) => read(part, otherPart));
}

/** The order and the length of a page, added to a select that has neither. */
export function pageOf(select: any, { order, limit, from }: Page): any {
  const sorted = order.reduce((query, { column, ...how }) => query.order(column, how), select);
  if (limit === undefined) return sorted;
  return from === undefined ? sorted.limit(limit) : sorted.range(from, from + limit - 1);
}

/** The newest `limit` rows; or the rows `from` to `to` of the same list, for a reader that goes on (readUntilEnough). */
export function newestFirst(limit: number, from?: number, to = 0): Page {
  const newest = { column: "created_at", ascending: false };
  return from === undefined ? { order: [newest], limit } : { order: [newest, { column: "id", ascending: false }], limit: to - from + 1, from };
}

/**
 * One page of a sorted list. `read` gives a select with its filters and nothing
 * more: the order and the length are added here, to every part and to the parts
 * together, so the two cannot differ. Each part brings its own first rows, so
 * the first of all of them are the ones a single read would have given.
 *
 * The rows must carry the columns they are sorted by.
 */
export async function readFirstByIds<T = any>(ids: Iterable<string>, read: (part: string[]) => any, page: Page): Promise<Rows<T>> {
  const parts = idParts(ids);
  const { order, limit, from = 0 } = page;
  if (parts.length === 1) return pageOf(read(parts[0]!), page);
  const end = limit === undefined ? undefined : from + limit;
  if (end !== undefined && end > ROWS_PER_READ) {
    return { data: null, error: new Error(`rows past ${ROWS_PER_READ} cannot be put in order from parts`) };
  }
  const { data, error } = await readByIds<any>(parts.flat(), (part) => pageOf(read(part), { order, limit: end }));
  if (error || !data) return { data: null, error };
  const without = order.find(({ column }) => data.some((row) => !(column in row)));
  if (without) return { data: null, error: new Error(`the rows do not carry ${without.column}, by which they are sorted`) };
  return { data: data.sort(byOrder(order)).slice(from, end), error: null };
}

/** How many rows there are for all ids together. `read` asks for `{ count: "exact", head: true }`. Null: not known. */
export async function countByIds(ids: Iterable<string>, read: (part: string[]) => PromiseLike<Answer>): Promise<{ count: number | null; error: any }> {
  const answers = await answersOf(idParts(ids), read);
  const broken = answers.find((answer) => answer?.error || typeof answer?.count !== "number");
  if (broken) return { count: null, error: broken.error ?? null };
  return { count: answers.reduce((sum, answer) => sum + answer.count!, 0), error: null };
}

/**
 * A list of what is to be left out, for a read that names `others` ids besides.
 * `first` is for the database, `.not("id", "in", first)`: as many as there is
 * room for, null when that is none. The caller drops the `rest` from the rows
 * that come back, and reads on until the page is full (readUntilEnough).
 */
export function leaveOut(ids: Iterable<string>, others = 0): { first: string | null; rest: ReadonlySet<string> } {
  const all = [...new Set(ids)], room = IDS_PER_READ - Math.min(others, IDS_PER_READ);
  return { first: all.length > 0 && room > 0 ? `(${all.slice(0, room).join(",")})` : null, rest: new Set(all.slice(room)) };
}

/** Two such lists in one read. They share the room as in readByPairs. */
export const leaveOutBoth = (ids: ReadonlySet<string>, others: ReadonlySet<string>) =>
  [leaveOut(ids, Math.min(others.size, IDS_PER_READ / 2)), leaveOut(others, Math.min(ids.size, IDS_PER_READ / 2))] as const;

/** As PostgreSQL sorts: nothing comes last in rising order and first in falling order, unless it is said otherwise. */
export function byOrder(order: OrderBy[]): (a: any, b: any) => number {
  return (a, b) => {
    for (const { column, ascending = true, nullsFirst = !ascending } of order) {
      const x = a[column] ?? null, y = b[column] ?? null;
      if (x === null && y === null) continue;
      if (x === null || y === null) return (x === null) === nullsFirst ? -1 : 1;
      const difference = compared(x, y);
      if (difference !== 0) return ascending ? difference : -difference;
    }
    return 0;
  };
}

const POINT_IN_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.(\d+))?/;
const asText = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);

/**
 * Two values of one column: numbers, times, days and ids. Times by the moment
 * they mean and to the last digit, because two rows can lie less than a
 * millisecond apart. Not for names: the database sorts those by its own alphabet.
 */
function compared(x: unknown, y: unknown): number {
  if (typeof x === "number" && typeof y === "number") return x - y;
  const a = String(x), b = String(y);
  const one = POINT_IN_TIME.exec(a), two = POINT_IN_TIME.exec(b);
  const apart = one && two ? Date.parse(a) - Date.parse(b) : NaN;
  if (Number.isNaN(apart)) return asText(a, b);
  return apart || asText((one![1] ?? "").padEnd(9, "0"), (two![1] ?? "").padEnd(9, "0"));
}
