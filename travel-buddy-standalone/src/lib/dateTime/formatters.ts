/**
 * Date / time formatting helpers used across GlobalCalendarPicker,
 * GlobalTimePicker, DurationPicker, and all forms that store ISO dates.
 */
import { formatDate, formatDateRange, formatHoursMinutes, formatSpan, formatTime, justNow } from '../../i18n/index.ts';
/** Format a Date for human display: "Jun 22, 2026" */
export function formatDisplayDate(d: Date): string {
  return dayInWords(d, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Format a Date range for display: "Jun 22–26, 2026" or "Jun 22 – Jul 4, 2026" */
export function formatDisplayDateRange(start: Date, end: Date): string {
  // What both days share is written once. Every language puts it in another place, so the
  // parts are never put together here:
  //   Jun 22–26, 2026               22–26 thg 6, 2026
  //   Jun 22 – Jul 4, 2026          22 thg 6 – 4 thg 7, 2026
  //   Dec 30, 2026 – Jan 2, 2027    30 thg 12, 2026 – 2 thg 1, 2027
  // One day twice is one date, and a day that cannot be read is left out: nobody can do
  // anything with "Invalid Date".
  return formatDateRange(dayInUTC(start), dayInUTC(end), {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** Format a Date as ISO date string: "2026-06-22" */
export function toISODate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Parse an ISO date string "YYYY-MM-DD" into a local Date (midnight). */
export function fromISODate(s: string): Date | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return isNaN(date.getTime()) ? null : date;
}

/** Format a local time: "6:30 PM" */
export function formatDisplayTime(d: Date): string {
  return formatTime(d);
}

/** Format local HH:mm string: "18:30" */
export function toHHmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Parse "HH:mm" → Date: today at that time, or tomorrow when today's clocks skip it. Not a day long ago: then the engine of the phone and its own clock may be an hour apart. */
export function fromHHmm(s: string): Date | null {
  if (!s || !/^\d{2}:\d{2}$/.test(s)) return null;
  const [h, m] = s.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0); if (d.getHours() !== h) { d.setDate(d.getDate() + 1); d.setHours(h, m, 0, 0); }
  return d;
}

/** Format a duration in seconds into a human label: "3 h", "30 min", "1 h 30 min" */
export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h === 0) return formatSpan(m, 'minute', 'short');
  if (m === 0) return formatSpan(h, 'hour', 'short');
  return formatHoursMinutes(h, m, 'short');
}

/** Strip time off a Date to midnight local time */
export function toMidnight(d: Date): Date {
  const n = new Date(d);
  n.setHours(0, 0, 0, 0);
  return n;
}

/** Compare two dates ignoring time */
export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** Return true if `d` is before `ref` (date only, ignoring time) */
export function isBeforeDay(d: Date, ref: Date): boolean {
  return toMidnight(d) < toMidnight(ref);
}

/** Return true if `d` is after `ref` (date only, ignoring time) */
export function isAfterDay(d: Date, ref: Date): boolean {
  return toMidnight(d) > toMidnight(ref);
}

/** Return true if `d` is between `start` and `end` (inclusive, date only) */
export function isBetweenDays(d: Date, start: Date, end: Date): boolean {
  const dn = toMidnight(d).getTime();
  return dn >= toMidnight(start).getTime() && dn <= toMidnight(end).getTime();
}

/**
 * The head of a month in a calendar, in the language of the app:
 * "June 2026", "Tháng 6 năm 2026".
 */
export { monthTitle } from '../../i18n/index.ts';

/**
 * Format an ISO timestamp as a short relative label for use in feeds and
 * message lists: "just now", "5m", "3h", "2d".
 * Use absolute formatting (formatDisplayDate / formatDisplayTime) in detail
 * screens instead.
 */
export function formatRelativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (!isFinite(diff) || diff < 0) return '';
  const m = Math.floor(diff / 60_000);
  if (m < 1) return justNow();
  if (m < 60) return formatSpan(m, 'minute');
  const h = Math.floor(m / 60);
  if (h < 24) return formatSpan(h, 'hour');
  return formatSpan(Math.floor(h / 24), 'day');
}

/** A stored day ("2027-06-01") in words, the same one in every zone. `new Date(day)` is midnight in UTC, which west of it is the day before. */
export function formatISODay(day: string, options: Intl.DateTimeFormatOptions): string {
  const local = fromISODate(day.slice(0, 10)); return local ? dayInWords(local, options) : day;
}

/**
 * The day of a local Date in words. It goes to the formatter as a day in UTC: the phone's engine turns local time into
 * a moment with the zone as it is today, its formatter reads the moment with the zone as it was then, and where the
 * clocks were moved in between, local midnight can still be the day before.
 */
function dayInWords(d: Date, options: Intl.DateTimeFormatOptions): string {
  return formatDate(dayInUTC(d), { ...options, timeZone: 'UTC' });
}
const dayInUTC = (d: Date): Date => new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
