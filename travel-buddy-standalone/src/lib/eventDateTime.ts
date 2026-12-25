/**
 * eventDateTime — pure date/time helpers for the Events system.
 *
 * An event happens on the clock of its place: the host picks that hour, and everybody reads it. The server names the
 * zone (`timezone`, from the coordinates of the event). Without one, the phone's own zone stands in, as it always did.
 * What is stored is the instant.
 */
import { clockNote, shownDigits, typedInstant } from './planTime.ts';
import { meetupWallUtc, showClock, usableZone } from './meetupTime.ts';

export interface DateTimeParts {
  /** 'YYYY-MM-DD' local calendar date, or '' when unset */
  dateStr: string;
  /** 'HH:mm' local wall time, or '' when unset */
  timeStr: string;
}

/** The moment at which the clock in `zone` (or on the phone) shows 'YYYY-MM-DD' + 'HH:mm'. Null when either part is missing/invalid. */
export function composeLocalDate(dateStr: string, timeStr: string, zone?: string | null): Date | null {
  if (!dateStr || !timeStr) return null;
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  const tm = /^(\d{1,2}):(\d{2})$/.exec(timeStr);
  if (!dm || !tm) return null;
  if (usableZone(zone)) {
    const at = typedInstant(`${dateStr}T${timeStr.padStart(5, '0')}:00`, zone);
    return at === null ? null : new Date(at);
  }
  const d = new Date(
    parseInt(dm[1], 10), parseInt(dm[2], 10) - 1, parseInt(dm[3], 10),
    parseInt(tm[1], 10), parseInt(tm[2], 10), 0, 0,
  );
  return isNaN(d.getTime()) ? null : d;
}

/** Compose an ISO-8601 UTC instant from local date+time parts, or undefined when incomplete. */
export function composeIso(dateStr: string, timeStr: string, zone?: string | null): string | undefined {
  const d = composeLocalDate(dateStr, timeStr, zone);
  return d ? d.toISOString() : undefined;
}

/** The day and hour that the clock in `zone` (or on the phone) shows at that instant, for a form. */
export function splitIso(iso: string, zone?: string | null): DateTimeParts {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return { dateStr: '', timeStr: '' };
  if (usableZone(zone)) {
    const digits = shownDigits('moment', d.toISOString(), zone)!;
    return { dateStr: digits.slice(0, 10), timeStr: digits.slice(11, 16) };
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    dateStr: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    timeStr: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

/**
 * Sensible default end for a given start: start + 2 hours.
 * Rolls the calendar date forward when the +2h crosses midnight, so the
 * default never produces an invalid (equal or inverted) start/end pair.
 */
export function defaultEndFor(startDateStr: string, startTimeStr: string, zone?: string | null): DateTimeParts {
  const start = composeLocalDate(startDateStr, startTimeStr, zone);
  if (!start) return { dateStr: startDateStr, timeStr: '' };
  return splitIso(new Date(start.getTime() + 2 * 60 * 60 * 1000).toISOString(), zone);
}

/** "Sat, Dec 26": the day on the clock of the event, or ''. */
export function eventDay(
  iso: string | null | undefined, zone?: string | null,
  parts: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' },
): string {
  return formatDate(meetupWallUtc(shownDigits('moment', iso, zone)) ?? NaN, { ...parts, timeZone: 'UTC' });
}

/** "2:55 PM", with "(Tokyo time)" behind it when the phone's own clock shows another hour. '' for no time. */
export function eventClock(iso: string | null | undefined, zone?: string | null, named = true): string {
  const digits = shownDigits('moment', iso, zone);
  if (!digits) return '';
  const note = named && usableZone(zone) ? clockNote('moment', iso, zone) : null;
  return `${showClock(digits.slice(11, 16), 'numeric')}${note ? inBrackets(note) : ''}`;
}

/** The day of an end that has only an hour so far: the day of the start, or the next one when that hour is not later. */
export function endDayFor(startDateStr: string, startTimeStr: string, endTimeStr: string, zone?: string | null): string {
  const [start, end] = [startTimeStr || '00:00', endTimeStr].map((time) => composeLocalDate(startDateStr, time, zone));
  if (!start || !end || end.getTime() > start.getTime()) return startDateStr;
  return new Date(Date.parse(`${startDateStr}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** "Sat, Dec 26 · 2:55 PM (Tokyo time)". */
export function eventWhen(iso: string | null | undefined, zone?: string | null, named = true): string {
  const day = eventDay(iso, zone);
  return day ? dotted(day, eventClock(iso, zone, named)) : tr('events.dateTbd');
}

/** For a list of today: '' for an event of today there, else its day, "Sun, Dec 27". */
export function eventOtherDay(iso: string | null | undefined, zone?: string | null, now = new Date()): string {
  return iso && splitIso(iso, zone).dateStr !== splitIso(now.toISOString(), zone).dateStr ? eventDay(iso, zone) : '';
}

/** "8:00 PM", with the day in front when that is not today there: "Sun, Dec 27 · 8:00 AM". */
export function eventHour(iso: string | null | undefined, zone?: string | null, now = new Date()): string {
  return dotted(eventOtherDay(iso, zone, now), eventClock(iso, zone));
}

export type EventTimesError =
  | { field: 'start'; message: string }
  | { field: 'end'; message: string };

/**
 * Validate the Date & Time step.
 * - Start date AND start time are required.
 * - End is optional; when any end part is present, both parts are required
 *   and the end instant must be strictly after the start instant.
 */
export function validateEventTimes(start: DateTimeParts, end: DateTimeParts, zone?: string | null): EventTimesError | null {
  if (!start.dateStr) return { field: 'start', message: tr('events.startDateNeeded') };
  if (!start.timeStr) return { field: 'start', message: tr('events.startTimeNeeded') };
  const startDate = composeLocalDate(start.dateStr, start.timeStr, zone);
  if (!startDate) return { field: 'start', message: tr('events.startDateTimeInvalid') };
  const hasAnyEnd = !!end.dateStr || !!end.timeStr;
  if (!hasAnyEnd) return null; // start-only events are allowed
  if (!end.dateStr) return { field: 'end', message: tr('events.pickEndDateClearEndTime') };
  if (!end.timeStr) return { field: 'end', message: tr('events.pickEndTimeClearEndDate') };
  const endDate = composeLocalDate(end.dateStr, end.timeStr, zone);
  if (!endDate) return { field: 'end', message: tr('events.endDateTimeInvalid') };
  if (endDate.getTime() <= startDate.getTime()) {
    return { field: 'end', message: tr('events.endTimeMustAfterStartTime') };
  }
  return null;
}

// ── Listing date ranges (local-day boundaries, serialized as UTC instants) ────

export function todayRange(now = new Date()): { dateFrom: string; dateTo: string } {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const end = new Date(now);   end.setHours(23, 59, 59, 999);
  return { dateFrom: start.toISOString(), dateTo: end.toISOString() };
}

export function tomorrowRange(now = new Date()): { dateFrom: string; dateTo: string } {
  const start = new Date(now); start.setDate(now.getDate() + 1); start.setHours(0, 0, 0, 0);
  const end = new Date(start); end.setHours(23, 59, 59, 999);
  return { dateFrom: start.toISOString(), dateTo: end.toISOString() };
}

export function weekendRange(now = new Date()): { dateFrom: string; dateTo: string } {
  const day = now.getDay();
  const daysUntilSat = day === 6 ? 0 : (6 - day);
  const sat = new Date(now); sat.setDate(now.getDate() + daysUntilSat); sat.setHours(0, 0, 0, 0);
  const sun = new Date(sat); sun.setDate(sat.getDate() + 1); sun.setHours(23, 59, 59, 999);
  return { dateFrom: sat.toISOString(), dateTo: sun.toISOString() };
}

export function next7Range(now = new Date()): { dateFrom: string; dateTo: string } {
  const end = new Date(now); end.setDate(now.getDate() + 7); end.setHours(23, 59, 59, 999);
  return { dateFrom: now.toISOString(), dateTo: end.toISOString() };
}

/**
 * Default "Upcoming" range: everything from the start of the local day onward
 * (no upper bound). Keeps same-day events visible even after their start time
 * has passed for the day, and never hides a later-today event because "now"
 * already moved past midnight UTC.
 */
export function upcomingRange(now = new Date()): { dateFrom: string } {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  return { dateFrom: start.toISOString() };
}

import { formatDate, inBrackets, tr } from '../i18n/index.ts'; import { dotted } from './inLine.ts';
