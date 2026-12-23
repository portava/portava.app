import { openPlace, sealPlace } from "./eventListWindow.js";

/**
 * The pages of a list on a profile: the latest first by one column, and by id among those with the same value, because
 * many stamps are given in one moment, many trips begin on one day and many events at one hour. The cursor names the last
 * row that was shown, by both. An app hands it back as it got it; one that is only a value is from an older server.
 */
const PLACE = /^([0-9T:.+Z -]{0,40})\|([0-9a-z-]{1,64})$/i;

interface Order {
  by: string;
  /** What is unique among rows with the same value. */
  id?: string;
  /** Where the rows without a value are. The database puts them first. */
  undated?: "first" | "last";
  /** The last row of a page may be one that the reader is not shown: then nobody but this server can read the cursor. */
  sealed?: boolean;
}

export const cursorAfter = (value: string | null | undefined, id: string): string => `${value ?? ""}|${id}`;

/** The cursor of the next page, when more rows were read than one page shows. */
export function nextTabCursor(rows: any[], limit: number, { by, id = "id", sealed }: Order): string | null {
  const last = rows.length > limit ? rows[limit - 1] : null;
  if (!last) return null;
  return sealed ? sealPlace({ startsAt: last[by], id: last[id] }, true) : cursorAfter(last[by], last[id]);
}

/** Puts the rows in order and leaves out those up to the cursor. */
export function tabPage<Q>(query: Q, cursor: string | undefined, { by, id = "id", undated = "first", sealed }: Order): Q {
  const sorted = (query as any).order(by, { ascending: false, nullsFirst: undated === "first" }).order(id, { ascending: true });
  if (!cursor) return sorted;
  const opened = sealed ? openPlace(cursor, true) : null;
  const place = PLACE.exec(opened && "place" in opened ? cursorAfter(opened.place.startsAt, opened.place.id) : cursor);
  if (!place) return sorted.lt(by, cursor);
  const [, value, last] = place;
  if (value) return sorted.or(`${by}.lt.${value},and(${by}.eq.${value},${id}.gt.${last})${undated === "last" ? `,${by}.is.null` : ""}`);
  return undated === "last" ? sorted.is(by, null).gt(id, last) : sorted.or(`and(${by}.is.null,${id}.gt.${last}),${by}.not.is.null`);
}

/** The same order for rows that were read already, the undated ones last. */
export function byPlace(a: { at: string | null; id: string }, b: { at: string | null; id: string }): number {
  const [x, y] = [a, b].map((r) => (r.at ? Date.parse(r.at) : -Infinity)) as [number, number];
  return x === y ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : y - x;
}
export function isAfterCursor(row: { at: string | null; id: string }, cursor: string | undefined): boolean {
  if (!cursor) return true;
  const place = PLACE.exec(cursor);
  if (!place) return row.at ? Date.parse(row.at) < Date.parse(cursor) : true;
  return byPlace({ at: place[1] || null, id: place[2]! }, row) < 0;
}
