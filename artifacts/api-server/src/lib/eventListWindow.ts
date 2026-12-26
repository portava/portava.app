import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Which events a list of events begins with, and where its next page begins.
 *
 * "Your events", the events of a circle and the events of people somebody follows show what is still to come or going
 * on: the end is ahead, or no end is known and the event started less than twelve hours ago, or it has no date yet.
 * What is over is asked for on its own, newest first. The rule is here once, for every list.
 *
 * A page ends at an event the reader may perhaps not see. So the cursor is sealed: it holds the start and the id of that
 * event, and only this server can read it.
 */
export const HOURS_WITHOUT_AN_END = 12;
const PURPOSE = "rumazi/events/list-cursor/v1";
const IV = 12, TAG = 16;

export interface EventPlace { startsAt: string | null; id: string }

/** The filter for `.or()`. `ownDrafts`: those that are over without drafts, because a postponed event is a draft with its old date, and it is not over. */
export function eventWindow(past: boolean, ownDrafts = false, now = Date.now()): string {
  const at = new Date(now).toISOString(), startedBy = new Date(now - HOURS_WITHOUT_AN_END * 3_600_000).toISOString();
  const over = `ends_at.lte.${at},and(ends_at.is.null,starts_at.lte.${startedBy})`;
  if (past) return ownDrafts ? `and(state.neq.draft,or(${over}))` : over;
  return `and(ends_at.gt.${at},${upTo("ends_at")}),and(ends_at.is.null,starts_at.gt.${startedBy},${upTo("starts_at")}),and(ends_at.is.null,starts_at.is.null)`;
}

/** The same rule for an event that has been read. */
export function eventIsOver(e: { starts_at?: string | null; ends_at?: string | null }, now = Date.now()): boolean {
  if (e.ends_at) return Date.parse(e.ends_at) <= now;
  return e.starts_at ? Date.parse(e.starts_at) + HOURS_WITHOUT_AN_END * 3_600_000 <= now : false;
}

/** How long after a page its next one may be asked for. The app gives up on the whole walk after 15 seconds. */
const NEXT_PAGE_WITHIN_MS = 20_000;

/**
 * The same filter for the lists that are read by page number: what is over is left out. An event that ends between two
 * pages would move the rest up by one, and the app would never see the one at the edge. So each page still counts what
 * ended a little before the page in front of it was read. Nothing is skipped; at worst the last one comes twice.
 */
export function pagedEventWindow(page: number, now = Date.now()): string {
  return eventWindow(false, false, now - (page - 1) * NEXT_PAGE_WITHIN_MS);
}

/** The order of every list: by start, the undated ones last, and by id where the start is the same. */
export function byStart(past: boolean) {
  const at = (e: { starts_at?: string | null }) => (e.starts_at ? Date.parse(e.starts_at) : null);
  return (a: { id: string; starts_at?: string | null }, b: { id: string; starts_at?: string | null }): number => {
    const x = at(a), y = at(b);
    if (x !== y) return x === null ? 1 : y === null ? -1 : past ? y - x : x - y;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
}

/** What comes after a place in that order, for `.or()`. */
export function afterPlace(place: EventPlace, past: boolean): string {
  if (place.startsAt === null) return `and(starts_at.is.null,id.gt.${place.id})`;
  return `starts_at.${past ? "lt" : "gt"}.${place.startsAt},and(starts_at.eq.${place.startsAt},id.gt.${place.id}),starts_at.is.null`;
}

function key(): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is required to seal the cursor of an event list");
  return Buffer.from(hkdfSync("sha256", secret, "", PURPOSE, 32));
}

export function sealPlace(place: EventPlace, past: boolean): string {
  const iv = randomBytes(IV), cipher = createCipheriv("aes-256-gcm", key(), iv);
  return Buffer.concat([iv, cipher.update(JSON.stringify([place.startsAt, place.id, past])), cipher.final(), cipher.getAuthTag()]).toString("base64url");
}

/**
 * The place a cursor names. An installed app may still hold the old form, the bare start of the last event: that is
 * `{ from }`. Null when it is neither, or belongs to the other direction.
 */
export function openPlace(cursor: string, past: boolean): { place: EventPlace } | { from: string } | null {
  if (/^\d{4}-\d{2}-\d{2}/.test(cursor)) {
    const from = Date.parse(cursor.replace(" ", "+")); // a "+" of the time zone that was not encoded arrives as a blank
    return Number.isNaN(from) ? null : { from: new Date(from).toISOString() };
  }
  try {
    const raw = Buffer.from(cursor, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, IV));
    decipher.setAuthTag(raw.subarray(-TAG));
    const [startsAt, id, was] = JSON.parse(Buffer.concat([decipher.update(raw.subarray(IV, -TAG)), decipher.final()]).toString());
    return was === past ? { place: { startsAt, id } } : null;
  } catch { return null; }
}

/*
 * What follows leaves every list as it is. It is there for the database, which looks a list up well only if it expects
 * little to be found (events_not_over_idx). It does not count for each question: after five of them PostgreSQL keeps
 * one plan for a query, whatever the city or the time, and then takes a value it does not know to match a third of the
 * events, but one in two hundred between two such values.
 */

/** The upper end of "from this moment on": every date there is. */
export function upTo(column: "starts_at" | "ends_at"): string {
  return `${column}.lte.infinity`;
}

/**
 * The western edge of a box, for `.or()`. With both edges of the longitude, next to both of the latitude, it expects
 * seven events in any box and reads all that ever were there. No event without a longitude gets past the eastern edge.
 */
export function eastOf(lng: number): string {
  return `location_lng.gte.${lng},location_lng.is.null`;
}

/**
 * The first thing a list by city or by place is sorted by, in front of the start. No event has such a key (nothing
 * writes the column), so it is null for all of them and the order stays the same. It is there for the database: with
 * the start in front it expects to fill the page soon by walking all events from the oldest on, and first reads
 * everything that is over. So it looks up what is still to come, in that city or place, and sorts that.
 */
export const SORT_WHAT_IS_FOUND = "recurring_config->none";
