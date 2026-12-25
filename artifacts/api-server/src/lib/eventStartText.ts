/**
 * When something begins, for a line of text: "26 December 2026, 20:00".
 *
 * An event begins at a moment, and its hour is that of the clock at its place; where that clock is not known "UTC" is
 * said behind it. The zone comes from the coordinates and tells no more than the city does. A meetup's day and hour
 * are the digits its people chose, and are shown as written.
 */
import { clockAt, digits, storedMs, usableZone } from "../domain/trips/services/PlanItemTime.js";
import { timezoneForCoords } from "./inputAssistance/geoResolver.js";

const words = (ms: number): string =>
  `${new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}, ${digits(ms).slice(11, 16)}`;

/** A moment on the clock of `zone`: "26 December 2026, 20:00", or with "UTC" when the zone is not known. Null for no time. */
export function momentText(at: unknown, zone: unknown): string | null {
  const [ms, known] = [storedMs(at), usableZone(zone)];
  return ms === null ? null : known ? words(clockAt(known, ms)) : `${words(ms)} UTC`;
}

/** Digits as they were chosen, without a zone. Null for no time. */
export function writtenText(at: unknown): string | null {
  const ms = storedMs(at);
  return ms === null ? null : words(ms);
}

type EventRow = { starts_at?: unknown; location_lat?: unknown; location_lng?: unknown };
const zoneThere = (e: EventRow): string | null => timezoneForCoords(e.location_lat as number | null, e.location_lng as number | null);

export const eventStartText = (e: EventRow): string | null => momentText(e.starts_at, zoneThere(e));

/** The day of an event on the clock of its place, "2026-12-26"; the UTC day when that clock is not known. */
export function eventDayThere(e: EventRow): string | null {
  const [ms, zone] = [storedMs(e.starts_at), usableZone(zoneThere(e))];
  return ms === null ? null : digits(zone ? clockAt(zone, ms) : ms).slice(0, 10);
}
