/**
 * A date + time a person TYPES in a field, read in a NAMED time zone that the
 * field states — the trip surfaces' typed-time reader (census-trips TR13, TR15,
 * TR123).
 *
 * ONE CONVERSION, NOT TWO
 * =======================
 * Turning a wall time in a zone into an instant — and saying when there is no
 * single answer — is itineraryTimes.ts's (`usableZone`, `wallTimeToInstant`,
 * `offsetWords`, `dateMs`; the itinerary paste review uses it too). This module
 * does not convert anything itself: it reads what was typed ("2026-10-23",
 * "19:00", strict, 24-hour) and hands it to that conversion. The one thing it
 * adds is the other direction — how a stage's zone shows an instant the server
 * served — which the paste review has no need for.
 *
 * WHAT IS NEVER GUESSED (itineraryTimes.ts's rules, restated as field states)
 *   A zone this runtime cannot compute in   `no_zone`; never the phone's zone.
 *   A wall time the clocks skip             `skipped`; not moved.
 *   A wall time that happens twice          `twice` until the person picks.
 *   A date or a time that is not real       `bad_date` / `bad_time`.
 *
 * Pure: imports only the pure itineraryTimes.ts and the parts of src/i18n that need
 * no React. node:test-safe, and loadable by the api-server's suites.
 */
import { dateMs, usableZone, partsInZone, wallTimeToInstant, offsetWords, type ClockTime } from '../../../platform/input-assistance/paste/itineraryTimes.ts'; import { formatDayFirst, formatStoredClock, formatStoredDay, formatStoredInstant } from '../../../i18n/format.ts'; import { latinDigits } from '../../../i18n/typedNumbers.ts'; import { tr } from '../../../i18n/index.ts';

export { usableZone, offsetWords };

const DATE_TEXT = /^\d{4}-\d{2}-\d{2}$/;
/** 24-hour HH:MM only, also as French and Portuguese (19h30) and Spanish and Thai (19.30) write it. "7" or "7pm" is not accepted here: a bare 7 is morning OR evening. */
export const CLOCK_TEXT = /^([01]\d|2[0-3])(?::|\.| ?h ?)([0-5]\d)$/i;
const pad = (n: number) => String(n).padStart(2, '0');

/** 'YYYY-MM-DD' as typed, if it names a real calendar date; else null. Thai calendars count 543 years more: 2569 is 2026. */
export function readDateText(text: string | null | undefined): string | null {
  const t = typeof text === 'string' ? latinDigits(text).trim().replace(/^2[45]\d\d(?=-)/, (year) => String(Number(year) - 543)) : '';
  return DATE_TEXT.test(t) && dateMs(t) !== null ? t : null;
}

/** 'HH:MM' (24-hour) as typed; else null. */
export function readClockText(text: string | null | undefined): ClockTime | null {
  const m = CLOCK_TEXT.exec(typeof text === 'string' ? latinDigits(text).trim() : '');
  return m ? { hour: Number(m[1]), minute: Number(m[2]) } : null;
}

/**
 * How `zone`'s wall clock reads at an instant the server served
 * (`2026-10-23T12:00:00+00:00` in Asia/Ho_Chi_Minh → `{ date: '2026-10-23',
 * time: '19:00' }`). Null when either cannot be read — the caller then says so
 * rather than drawing the instant in some other zone.
 */
export function instantInZone(iso: string | null | undefined, zone: string | null | undefined): { date: string; time: string } | null {
  const parts = partsInZone(zone, typeof iso === 'string' ? Date.parse(iso) : NaN);
  if (!parts) return null;
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 'NaN');
  const [y, mo, d, h, mi] = [get('year'), get('month'), get('day'), get('hour') % 24, get('minute')];
  if (![y, mo, d, h, mi].every(Number.isFinite)) return null;
  return { date: `${y}-${pad(mo)}-${pad(d)}`, time: `${pad(h)}:${pad(mi)}` };
}

// Keep repeated autumn clock times distinguishable, even on a phone in another zone.
export function tripInstantLabel(iso: string, zone?: string | null): string {
  if (!/(?:Z|[+-]\d\d:\d\d)$/i.test(iso)) return tr('itinerary.timeUnavailable');
  const local = instantInZone(iso, zone);
  if (!local) return Number.isFinite(Date.parse(iso)) ? tr('itinerary.utc', { iso: formatStoredInstant(new Date(iso).toISOString()) }) : tr('itinerary.timeUnavailable');
  const wall = Date.parse(local.date + 'T' + local.time + ':00Z');
  const minutes = wall / 60000 - Math.floor(Date.parse(iso) / 60000);
  const offset = (minutes < 0 ? '-' : '+') + pad(Math.floor(Math.abs(minutes) / 60)) + ':' + pad(Math.abs(minutes) % 60);
  return formatStoredDay(local.date) + ' ' + formatStoredClock(local.time) + ' ' + zone + ' (' + offsetWords(offset) + ')';
}

// English puts the day before the month here on every phone, so that everybody on a trip reads the same words.
// The other languages write the date their own way.

/** '2026-10-23' → 'Fri 23 Oct 2026' (a stage can span a year end, so the year is said). A date that is not real comes back as given. */
export function dateWords(date: string): string {
  const ms = dateMs(readDateText(date));
  if (ms === null) return date;
  // The date is a day of the calendar, not a moment: it is read back on the clock of UTC, where dateMs() put it.
  return formatDayFirst(ms, { weekday: 'short', year: 'numeric', timeZone: 'UTC' });
}

// ── A time a person is typing ────────────────────────────────────────────────

/** What a date + time field holds while it is being typed, and which of two instants was picked. */
export interface TypedTime { date: string; time: string; pick: 'earlier' | 'later' | null }
export const EMPTY_TYPED_TIME: TypedTime = { date: '', time: '', pick: null };

export type TypedTimeReading =
  /** Nothing typed: the field is not set. */
  | { kind: 'empty' }
  | { kind: 'ok'; iso: string }
  /** One of date / time is typed and the other is not. */
  | { kind: 'incomplete' }
  | { kind: 'bad_date' }
  | { kind: 'bad_time' }
  /** No zone this runtime can compute in: no time can be placed yet. */
  | { kind: 'no_zone' }
  | { kind: 'skipped' }
  /** Happens twice and nothing has been picked yet. */
  | { kind: 'twice'; earlier: string; later: string };

/** A typed field, read in `zone`. Only `empty` and `ok` may be sent; every other kind is said to the person. */
export function readTypedTime(value: TypedTime, zone: string | null | undefined): TypedTimeReading {
  const dateText = value.date.trim(); const timeText = value.time.trim();
  if (!dateText && !timeText) return { kind: 'empty' };
  if (!dateText || !timeText) return { kind: 'incomplete' };
  const date = readDateText(dateText);
  if (!date) return { kind: 'bad_date' };
  const clock = readClockText(timeText);
  if (!clock) return { kind: 'bad_time' };
  const r = wallTimeToInstant(date, clock, zone);
  switch (r.kind) {
    case 'exact': return { kind: 'ok', iso: r.iso };
    case 'twice': return value.pick ? { kind: 'ok', iso: value.pick === 'earlier' ? r.earlier : r.later } : r;
    case 'skipped': return r;
    case 'bad_zone': return { kind: 'no_zone' };
    default: return { kind: 'bad_date' };
  }
}

/** A served instant as a field's starting value in `zone`; empty when there is none or it cannot be shown in that zone. */
export function typedTimeOf(iso: string | null | undefined, zone: string | null | undefined): TypedTime {
  const local = instantInZone(iso ?? null, zone);
  const clock = local ? readClockText(local.time) : null;
  if (!local || !clock) return EMPTY_TYPED_TIME;
  // A served instant inside a repeated hour reads back as that wall time twice;
  // the pick is the one the server holds, so an untouched field stays itself.
  const again = wallTimeToInstant(local.date, clock, zone);
  const pick = again.kind === 'twice' ? (Date.parse(again.earlier) === Date.parse(iso!) ? 'earlier' : 'later') : null;
  return { date: local.date, time: local.time, pick };
}

/** The words for a field that cannot be sent as typed, or null when it can (empty or a single instant). */
export function typedTimeProblem(r: TypedTimeReading, zone: string | null): string | null {
  switch (r.kind) {
    case 'empty': case 'ok': return null;
    case 'incomplete': return tr('itinerary.addBothDateTime');
    case 'bad_date': return tr('itinerary.enterDateYearMonthDayExample2026');
    case 'bad_time': return tr('itinerary.enterTime24HourHoursMinutesExample');
    case 'no_zone': return tr('itinerary.noTimeZoneKnownYetSoTime');
    case 'skipped': return tr('itinerary.thatTimeDoesntHappenDayClocksGo', { zone: zone ?? tr('itinerary.thisTimeZone') });
    case 'twice': return tr('itinerary.thatTimeHappensTwiceDayClocksGo', { zone: zone ?? tr('itinerary.thisTimeZone') });
  }
}

export function typedTimeFromSeconds(epoch: number, zone: string) {
  return typedTimeOf(new Date(Math.floor(epoch / 60) * 60000).toISOString(), zone);
}
export function reviewedTimeSeconds(value: TypedTime, zone: string, label: string, original?: number) {
  // The field displays minutes. Keep the precise served instant on unrelated edits.
  if (original !== undefined) {
    const previous = typedTimeFromSeconds(original, zone);
    if (
      value.date &&
      value.date === previous.date &&
      value.time === previous.time &&
      value.pick === previous.pick
    )
      return original;
  }
  const time = readTypedTime(value, zone);
  if (time.kind !== 'ok') throw new Error(CHOOSE_VALID[label] ?? tr('itinerary.chooseAValid', { label }));
  return Math.floor(Date.parse(time.iso) / 1000);
}

/** One whole sentence for each field that reviewedTimeSeconds() is called for: the name of a field changes inside a sentence. */
const CHOOSE_VALID: Record<string, string> = {
  'personal start time': tr('itinerary.chooseValidPersonalStart'), 'personal return time': tr('itinerary.chooseValidPersonalReturn'),
  'start time': tr('itinerary.chooseValidStart'), 'return deadline': tr('itinerary.chooseValidReturnDeadline'),
};
