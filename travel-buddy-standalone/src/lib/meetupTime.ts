/**
 * The start and end of a meetup, as the server answers them.
 *
 * Every writer (the creation sheet, the edit form, the server's confirm-time)
 * sends the chosen day and hour WITHOUT an offset, and the column is
 * timestamptz, so the answer carries that local hour marked as UTC: a dinner at
 * 19:00 comes back as "…T19:00:00+00:00" wherever it is. The offset says nothing
 * about the meetup. Only the day and the hour written in the text count, and
 * `new Date(value)` on it is wrong in every zone but UTC.
 *
 * To SHOW a time use showMeetupDay / showMeetupTime: they never pass through the
 * phone's zone, where the hour may not exist (the night the clocks go forward).
 * To know the MOMENT (a calendar entry, "is it past?") use meetupMoment with the
 * zone the meetup is in.
 */
import { dateMs, usableZone, wallTimeToInstant } from '../platform/input-assistance/paste/itineraryTimes.ts'; import { formatTime, formatDate } from '../i18n/format.ts'; import { dotted } from './inLine.ts'; import { tr } from '../i18n/core.ts';

export { usableZone };

const WALL_TIME = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/;

interface Wall { day: string; hour: number; minute: number; second: number }

function readWall(value: string | null | undefined): Wall | null {
  const m = value ? WALL_TIME.exec(value) : null;
  if (!m || dateMs(m[1]) === null) return null;
  const [hour, minute, second] = [m[2], m[3], m[4]].map((n) => Number(n ?? 0));
  return hour < 24 && minute < 60 && second < 60 ? { day: m[1], hour, minute, second } : null;
}

const two = (n: number) => String(n).padStart(2, '0');

/** The day and hour the person chose, without an offset: "2031-05-10T19:30:00". Null when there is none. */
export function meetupWallTime(value: string | null | undefined): string | null {
  const w = readWall(value);
  return w ? `${w.day}T${two(w.hour)}:${two(w.minute)}:${two(w.second)}` : null;
}

/** Those digits as UTC fields. Read them with getUTC* or format them with timeZone 'UTC'; it is not the moment of the meetup. */
export function meetupWallUtc(value: string | null | undefined): Date | null {
  const wall = meetupWallTime(value);
  return wall ? new Date(`${wall}Z`) : null;
}

/** "Sat, May 10", or '' when there is no day. */
export function showMeetupDay(value: string | null | undefined): string {
  return formatDate(meetupWallUtc(value) ?? NaN, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** "07:30 PM", or '' when there is no day. */
export function showMeetupTime(value: string | null | undefined, hour: '2-digit' | 'numeric' = '2-digit'): string {
  return formatTime(meetupWallUtc(value) ?? NaN, { hour, minute: '2-digit', timeZone: 'UTC' });
}

/** "Sat, May 10 · 07:30 PM", or '' when there is no day. */
export function showMeetupDayTime(value: string | null | undefined): string {
  const day = showMeetupDay(value);
  return day && dotted(day, showMeetupTime(value));
}

/** "Tokyo time" for "Asia/Tokyo", as people say it. A zone that names no place, such as UTC, keeps its own name. */
export function zoneWords(zone: string): string {
  const name = zone.split('/').pop()!.replace(/_/g, ' '); // i18n-ignore: the name of a place, taken from its time zone
  return zone.includes('/') && !zone.startsWith('Etc/') ? tr('itinerary.time', { zoneName: name }) : name;
}

/** An hour without a day, as a time option carries it ("19:30", "19:30:00"). */
export function showClock(clock: string, hour: '2-digit' | 'numeric' = '2-digit'): string {
  const [h, m] = clock.split(':').map(Number);
  return formatTime(Date.UTC(2000, 0, 1, h || 0, m || 0), { hour, minute: '2-digit', timeZone: 'UTC' });
}

/**
 * That day and hour as a moment in the phone's zone. Also reads a plain
 * "YYYY-MM-DD" as that local day. Its local fields can differ from the chosen
 * hour on the night the clocks go forward, so do not show or edit from it.
 */
export function meetupWallDate(value: string | null | undefined): Date | null {
  const wall = meetupWallTime(value);
  return wall ? new Date(wall) : null;
}

/** An hour the zone's clocks skip counts as one hour later, as a phone reads it; one that happens twice is the first. */
function momentIn(zone: string, w: Wall): number | null {
  const at = (hour: number) => wallTimeToInstant(w.day, { hour, minute: w.minute }, zone);
  let r = at(w.hour);
  if (r.kind === 'skipped') r = at(w.hour + 1);
  const iso = r.kind === 'exact' ? r.iso : r.kind === 'twice' ? r.earlier : null;
  return iso === null ? null : Date.parse(iso) + w.second * 1000;
}

/** The moment the meetup's clock shows that hour: in `zone` when it is known, else in the phone's zone. */
export function meetupMoment(value: string | null | undefined, zone?: string | null): Date | null {
  const w = readWall(value);
  const known = usableZone(zone);
  const at = w && known ? momentIn(known, w) : null;
  return at === null ? meetupWallDate(value) : new Date(at);
}

const HOUR = 3_600_000;

export interface StageHours { timezone: string; startsAt: string | null; endsAt: string | null; state?: string | null }

/**
 * The zone a trip's meetup is in: that of the stage the trip is in at that hour,
 * else the trip's own. Null when neither is known, when stages in different
 * zones both cover the hour (a day of travel), when a stage without a start or an
 * end may cover it and would put the meetup at another moment, and when a stage
 * may cover it whose zone this phone cannot use.
 */
export function meetupZone(startsAt: string | null | undefined, tripZone: string | null | undefined, stages: readonly StageHours[] = []): string | null {
  const w = readWall(startsAt);
  if (!w) return null;
  const written = Date.parse(`${meetupWallTime(startsAt)}Z`);
  const zones = new Set<string>();
  const perhaps = new Set<number>(); // the moments of stages that may cover the hour: a start or an end is missing
  for (const s of stages) {
    if (s.state === 'cancelled') continue;
    const zone = usableZone(s.timezone);
    const at = zone ? momentIn(zone, w) : null;
    const [from, to] = [s.startsAt, s.endsAt].map((t) => (t ? Date.parse(t) : NaN));
    // In an unknown zone the hour lies between where the day begins first (UTC+14) and last (UTC-12).
    if ((at ?? written + 12 * HOUR) < from || (at ?? written - 14 * HOUR) > to) continue; // never true for a missing one
    if (!zone || at === null) return null;
    if (Number.isNaN(from) || Number.isNaN(to)) perhaps.add(at);
    else zones.add(zone);
  }
  if (zones.size > 1) return null;
  if (zones.size === 1) return [...zones][0];
  const own = usableZone(tripZone);
  return own && [...perhaps].every((at) => at === momentIn(own, w)) ? own : null;
}
