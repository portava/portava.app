/**
 * When something begins, for a line of text: "26 December 2026, 20:00".
 *
 * An event begins at a moment, and its hour is that of the clock at its place; where that clock is not known "UTC" is
 * said behind it. The zone comes from the coordinates and tells no more than the city does. A meetup's day and hour
 * are the digits its people chose, and are shown as written.
 */
import { clockAt, digits, storedMs, usableZone } from "../domain/trips/services/PlanItemTime.js";
import { timezoneForCoords } from "./inputAssistance/geoResolver.js"; import { formatDate } from "../i18n/format.js"; import { SOURCE_LOCALE, type ServerLocale } from "../i18n/index.js";

const words = (ms: number, locale: ServerLocale): string =>
  `${formatDate(locale, ms, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }, "en-GB")}${BEFORE_HOUR[locale] ?? ", "}${digits(ms).slice(11, 16)}`;

/** A moment on the clock of `zone`: "26 December 2026, 20:00", or with "UTC" when the zone is not known. Null for no time. English when nobody says who reads it. */
export function momentText(at: unknown, zone: unknown, locale: ServerLocale = SOURCE_LOCALE): string | null {
  const [ms, known] = [storedMs(at), usableZone(zone)];
  return ms === null ? null : known ? words(clockAt(known, ms), locale) : `${words(ms, locale)} UTC`;
}

/** Digits as they were chosen, without a zone. Null for no time. */
export function writtenText(at: unknown, locale: ServerLocale = SOURCE_LOCALE): string | null {
  const ms = storedMs(at);
  return ms === null ? null : words(ms, locale);
}

type EventRow = { starts_at?: unknown; location_lat?: unknown; location_lng?: unknown };
const zoneThere = (e: EventRow): string | null => timezoneForCoords(e.location_lat as number | null, e.location_lng as number | null);

export const eventStartText = (e: EventRow, locale?: ServerLocale): string | null => momentText(e.starts_at, zoneThere(e), locale);

/** The day of an event on the clock of its place, "2026-12-26"; the UTC day when that clock is not known. */
export function eventDayThere(e: EventRow): string | null {
  const [ms, zone] = [storedMs(e.starts_at), usableZone(zoneThere(e))];
  return ms === null ? null : digits(zone ? clockAt(zone, ms) : ms).slice(0, 10);
}

/** Between the day and the hour, as in the line of a booking (bookingStartText). */
const BEFORE_HOUR: Partial<Record<ServerLocale, string>> = { ar: "، ", ko: " ", zh: " ", ja: " ", th: " " };
