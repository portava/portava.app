/**
 * The times of a reservation, read as the plan reads them (lib/planTime.ts).
 *
 * An import keeps the confirmation's own text in `extraction`. Text without an offset ("2031-05-10T15:00") was
 * stored with its digits marked as UTC: that is the hour as written, and a date alone has no hour. Text with an
 * offset, a time reviewed since, and a booking entered by hand are instants, shown in the trip's zone.
 *
 * An hour typed on a trip becomes an instant only on a clock of that trip, never on the phone's. Where no clock of the
 * trip is known, an hour of a booking stays as it was written, or is refused. An hour of a journey always stays so:
 * nobody here knows on which clock it leaves or arrives. Only one that came as an exact time is shown in a named zone,
 * read in that same zone when it is changed, and stays exact.
 */
import {
  clockNote, knownInstant, offsetIn, shownDigits, storedInstant, typedInstant, typedZone, wallOf, whenOf, type HourZone, type PlanTimeKind, type PlanWhen,
} from './planTime.ts';
import { meetupWallTime, meetupWallUtc, usableZone, zoneWords } from './meetupTime.ts';

const HOUR = 3_600_000;
/** The text the server can compare with a stored time (readTimeText in its PlanItemTime.ts). */
const TIME_TEXT = /^\s*\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?\s*(?:Z|[+-]\d{2}(?::?\d{2})?)?)?\s*$/i;

type Field = 'startsAt' | 'endsAt' | 'cancellationDeadlineAt';

export interface BookingTimes {
  startsAt: string | null;
  endsAt: string | null;
  cancellationDeadlineAt?: string | null;
  created_from?: string | null;
  type?: string | null;
  extraction?: Partial<Record<Field | 'type', string | null>> | null;
  /** The zone the plan shows it in, or null when nothing settles that. An older server does not say. */
  timeZone?: string | null;
  /** The trip's own zone and its stages, from and to in ms: a new start can lie in another one than the present. Null: the server could not read them. An older one says nothing. */
  tripZones?: TripZones | null;
}

export interface TripZones { base: string | null; stages: Array<{ zone: string | null; from: number | null; to: number | null }> }

/** The zone for everything below: the one the server found for this booking, else (an older server) the trip's own. */
export function bookingZone(b: BookingTimes, tripZone?: string | null): string | null {
  return (b.timeZone === undefined ? tripZone : b.timeZone) ?? null;
}

export function bookingTimeKind(b: BookingTimes, field: Field): PlanTimeKind {
  // A booking entered by hand that an import with its reference updated has a text too, and that decides.
  if (!b.extraction) return b.created_from === 'manual' ? 'moment' : 'unsettled'; // imported, and its text is gone
  const text = b.extraction[field];
  if (text) {
    if (!TIME_TEXT.test(text) || !meetupWallTime(text)) return 'unsettled'; // read by the server in a way that cannot be followed here
    if (offsetIn(text)) return 'moment';
    if (storedInstant(text) === storedInstant(b[field])) return text.trim().length > 10 ? 'written' : 'day';
  }
  // Reviewed since: an instant. But this review keeps an end beside a written start as digits, which another did not.
  return field === 'endsAt' && b.startsAt && bookingTimeKind(b, 'startsAt') !== 'moment' ? 'unsettled' : 'moment';
}

/** "May 10, 03:00 PM", or only the date when no hour was named. */
export function bookingTimeText(b: BookingTimes, field: Field, zone?: string | null): string {
  const kind = bookingTimeKind(b, field);
  return meetupWallUtc(shownDigits(kind, b[field], zone))?.toLocaleString([], {
    month: 'short', day: 'numeric', ...(kind === 'day' ? {} : { hour: '2-digit', minute: '2-digit' }), timeZone: 'UTC',
  }) ?? '';
}

/** Whose clock the start and end are on, when that is not plainly the phone's. */
export function bookingZoneNote(b: BookingTimes, zone?: string | null): string | null {
  return clockNote(bookingTimeKind(b, 'startsAt'), b.startsAt, zone) ?? clockNote(bookingTimeKind(b, 'endsAt'), b.endsAt, zone);
}

/**
 * Is "Cancel by …" shown: from 48 hours before the deadline until it has passed. A date, or an hour in an unknown
 * zone, counts from the earliest it can mean to the latest. Nothing can be said of an unsettled one: it is always shown.
 */
export function showsDeadline(b: BookingTimes, zone: string | null | undefined, now: number): boolean {
  const stored = storedInstant(b.cancellationDeadlineAt);
  if (stored === null) return false;
  const kind = bookingTimeKind(b, 'cancellationDeadlineAt');
  if (kind === 'unsettled') return true;
  const at = kind === 'written' && b.tripZones !== undefined ? oneMoment(b.cancellationDeadlineAt!, b.tripZones) : knownInstant(kind, b.cancellationDeadlineAt, zone);
  const [earliest, latest] = at !== null ? [at, at] : [stored - 14 * HOUR, stored + (kind === 'day' ? 36 : 12) * HOUR];
  return latest > now && earliest - now < 48 * HOUR;
}

/** The moment of an hour without an offset, when EVERY clock of the trip, with dates or without, reads it as the same one; else null: it is not exact. */
export function oneMoment(hour: string, zones: TripZones | null | undefined): number | null {
  const wall = meetupWallTime(hour);
  const all = new Set(wall && zones ? [zones.base, ...zones.stages.map((s) => s.zone)].map((zone) => (usableZone(zone) ? typedInstant(wall, zone) : null)) : []);
  return all.size === 1 ? [...all][0] : null;
}

// ── The review form ──────────────────────────────────────────────────────────

type Reviewed = 'startsAt' | 'endsAt';

/** The time as the review form shows it: "2031-05-10 15:00", "2031-05-10", or "". */
export function bookingDraft(b: BookingTimes, field: Reviewed, zone?: string | null): string {
  const kind = bookingTimeKind(b, field);
  return shownDigits(kind, b[field], zone)?.slice(0, kind === 'day' ? 10 : 16).replace('T', ' ') ?? '';
}

const TYPED = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})$/;

/** A typed "2031-05-10 15:00" as "2031-05-10T15:00:00", or null. */
function typedWall(value: string): string | null {
  const m = TYPED.exec(value.trim());
  return m && meetupWallTime(`${m[1]}T${m[2]}`);
}

/** Clocks by zone name; null stands for a clock that nobody knows. */
type Clocks = ReadonlySet<string | null>;

/** The stages the trip is in at that moment, from their start up to, but not including, their end. */
const stagesAt = (ms: number, { stages }: TripZones): TripZones['stages'] =>
  stages.filter(({ from, to }) => (from !== null || to !== null) && (from === null || from <= ms) && (to === null || ms < to));

/** Is there a start or an end? A stage without any is left out where a typed hour is stored (datedZones in the server's PlanItemTime.ts). */
const datedZones = (zones: TripZones): TripZones => ({ ...zones, stages: zones.stages.filter(({ from, to }) => from !== null || to !== null) });

/** On which clock the server shows an instant: the end of a stage is still its own where no other stage covers it. Null when no zone is settled. */
function zoneAt(ms: number, zones: TripZones): string | null {
  const inside = stagesAt(ms, zones);
  const on = inside.length ? inside : zones.stages.filter(({ to }) => to === ms);
  const all = (on.length ? on.map(({ zone }) => zone) : [zones.base]).map((zone) => usableZone(zone));
  return new Set(all.map((zone) => zone && digitsAt(ms, zone))).size === 1 ? all[0] : null;
}
const digitsAt = (ms: number, zone: string): string | null => shownDigits('moment', new Date(ms).toISOString(), zone);

/** What the server shows for it. */
function shownAt(ms: number, zones: TripZones): string | null {
  const zone = zoneAt(ms, zones);
  return zone && digitsAt(ms, zone);
}

/**
 * EVERY clock a time can be on, as the server finds them (clocksFor in its PlanItemTime.ts). `at` says when it is on a
 * clock, from the earliest to the latest, or null: never. `stages`: the clocks of the stages it lies in, their ends
 * included, of others at that moment, and of a stage without any date. `own`: the trip's own clock, when that puts it outside every stage, or
 * exactly on the end of one and there is another clock to doubt.
 */
function clocksOf(at: (zone: string | null) => readonly [number, number] | null, zones: TripZones): { stages: Clocks; own: Clocks } {
  const stages = new Set<string | null>();
  for (const { zone, from, to } of zones.stages) {
    const on = at(zone);
    if (!on || (from !== null && from > on[1]) || (to !== null && on[0] > to)) continue;
    stages.add(usableZone(zone));
    if (usableZone(zone) && on[0] !== to) for (const t of on) for (const s of stagesAt(t, zones)) stages.add(usableZone(s.zone)); // the trip is in two stages at once
  }
  const on = at(zones.base);
  const dated = zones.stages.filter(({ from, to }) => from !== null || to !== null);
  const outside = (end: 0 | 1): boolean => on !== null && [on[0], ...dated.map(({ to }) => (to ?? on[0]) + (to === null ? 0 : end))]
    .some((t) => on[0] <= t && t <= on[1] && !dated.some(({ from, to }) => (from === null || from <= t) && (to === null || t < to + end)));
  return { stages, own: new Set(outside(1) || (stages.size > 0 && outside(0)) ? [usableZone(zones.base)] : []) };
}

/** From the first to the last instant at which a clock shows that hour, "2031-05-10T15:00:00" (null: some clock on earth), or null when it never does. */
const whenShown = (wall: string) => (zone: string | null): readonly [number, number] | null => {
  const ms = Date.parse(`${wall}Z`);
  if (!usableZone(zone)) return [ms - 14 * HOUR, ms + 12 * HOUR];
  const first = typedInstant(wall, zone);
  if (first === null) return null;
  const again = [HOUR / 2, HOUR, 2 * HOUR].find((later) => shownDigits('moment', new Date(first + later).toISOString(), zone) === wall); // an hour that happens twice
  return [first, first + (again ?? 0)];
};

/** Those of a typed hour. */
export const hourClocks = (wall: string, zones: TripZones): { stages: Clocks; own: Clocks } => clocksOf(whenShown(wall), zones);

const allOf = ({ stages, own }: { stages: Clocks; own: Clocks }): Clocks => new Set([...stages, ...own]);

const UNKNOWN: HourZone = { zone: null, unknown: true };
const UNPLACED: HourZone = { zone: null, either: '' };

/** One zone, when every clock the hour could be on names the same instant. Else it is not settled, and no one of them is taken in silence. */
export function hourZone(wall: string, clocks: Clocks): HourZone {
  const known = [...clocks].filter((zone): zone is string => zone !== null);
  if (known.length === 0) return clocks.size ? UNKNOWN : UNPLACED;
  if (!clocks.has(null) && new Set(known.map((zone) => typedInstant(wall, zone))).size === 1) return { zone: known[0] };
  const named = [...known.map((zone) => zoneWords(zone)), ...(clocks.has(null) ? ['the time of a place whose time zone we do not know'] : [])];
  return { zone: null, either: `${named.slice(0, -1).join(', ')} or ${named[named.length - 1]}` };
}

/** In which zone a typed start is stored, as the server does it: nowhere if the plan would then show it at another hour. */
function startZone(wall: string, all: TripZones): HourZone {
  const zones = datedZones(all);
  const read = hourZone(wall, allOf(hourClocks(wall, zones)));
  const at = read.zone === null ? null : typedInstant(wall, read.zone);
  return at === null || shownAt(at, zones) === shownDigits('moment', new Date(at).toISOString(), read.zone) ? read : UNPLACED;
}

/** The hour in the plan's edit form, for an item that is an instant: in which zone the server reads it. Null when there is no hour, or when it did not send the zones of the trip. */
export function planHourZone(when: PlanWhen, tripZones: TripZones | null | undefined): HourZone | null {
  const wall = wallOf(when);
  return wall && tripZones ? startZone(wall, tripZones) : null;
}

/** The zone in which changed times are read: for a new start that of the stage it lies in. */
function reviewZone(b: BookingTimes, start: string, zone?: string | null): HourZone {
  const wall = typedWall(start);
  if (!wall || start.trim() === bookingDraft(b, 'startsAt', zone)) return { zone: zone ?? null };
  if (b.tripZones) return startZone(wall, b.tripZones);
  return b.tripZones === null || !usableZone(zone) ? UNKNOWN : { zone: zone! }; // an older server: the trip's own
}

/** The form now. `type` is the one chosen there. */
type Draft = { startsAt: string; endsAt: string; type?: string | null };

/** Is it a journey, or may it be one: is it anything else than a stay or an activity, in the form, the booking or the import (isJourney in the server's PlanItemTime.ts)? */
const mayTravel = (b: BookingTimes, draft: Draft): boolean =>
  [draft.type, b.type, b.extraction?.type].some((type) => Boolean(type) && type !== 'stay' && type !== 'activity');

/**
 * The zone in which a changed end is read, or an hour of the confirmation without an offset beside a new start. A journey
 * has none, where an older server cannot keep its hours (eachHour). Anything else ends on the clock it began on, if the
 * hour of its end cannot be on another (endClocks in the server's PlanItemTime.ts).
 */
function endZone(b: BookingTimes, draft: Draft, zone?: string | null): HourZone {
  const began = reviewZone(b, draft.startsAt, zone);
  const [from, wall] = [typedWall(draft.startsAt), typedWall(draft.endsAt)];
  const newStart = from !== null && draft.startsAt.trim() !== bookingDraft(b, 'startsAt', zone);
  const cleared = draft.startsAt.trim() === '';
  const typed = draft.endsAt.trim() !== bookingDraft(b, 'endsAt', zone);
  const newEnd = typed && (cleared || bookingTimeKind(b, 'startsAt') === 'moment');
  const wasInstant = Boolean(b.endsAt) && !['written', 'day'].includes(bookingTimeKind(b, 'endsAt')); // shown in the zone that the form names, and read there
  if (wall && mayTravel(b, draft) && (typed || (newStart && !wasInstant))) return UNPLACED;
  if (!wall || !(newStart || newEnd) || wasInstant) return began;
  if (!b.tripZones) return b.tripZones === null ? UNKNOWN : began; // the stages could not be read, or an older server
  const zones = datedZones(b.tripZones);
  const fits = allOf(hourClocks(wall, zones));
  const start = newStart || cleared ? null : storedInstant(b.startsAt);
  const at = newStart ? whenShown(from) : start === null ? null : () => [start, start] as const;
  return fits.size === 0 ? UNPLACED : hourZone(wall, new Set([...(at ? allOf(clocksOf(at, zones)) : []), ...fits]));
}

/** What the hours in the form are, and in which zone a typed one is read. `start` is the one in the form now, `more` the rest of it. */
export function bookingDraftNote(b: BookingTimes, zone?: string | null, start = '', more: Omit<Draft, 'startsAt'> = { endsAt: '' }): string {
  const draft = { startsAt: start, ...more };
  if (mayTravel(b, draft) && keepsText(b)) return journeyNote(b, draft, zone);
  const read = reviewZone(b, start, zone);
  const touched = typedWall(start) !== null && start.trim() !== bookingDraft(b, 'startsAt', zone);
  const began = !touched && (b.tripZones === null || !usableZone(zone)) ? UNKNOWN : read; // what a start would be read in
  const end = endZone(b, draft, zone);
  const arrival = end === read || (end.either === undefined && !end.unknown && end.zone === read.zone) || began.unknown ? ''
    : end.unknown ? ' We do not know the time zone its end is in.'
    : end.either !== undefined ? ` ${unplaced('its end is', end.either)}` : ` Its end is read in ${typedZone(end.zone)}.`;
  const kinds = [b.startsAt && bookingTimeKind(b, 'startsAt'), b.endsAt && bookingTimeKind(b, 'endsAt')];
  if (kinds.includes('unsettled')) return 'Times are as the booking has them.';
  const written = kinds.includes('written') || kinds.includes('day');
  if (began.either !== undefined) return unplaced('this start is', began.either);
  if (began.unknown) return `${written ? 'Times are as the booking has them. ' : kinds.includes('moment') ? `Times are in ${typedZone(zone)}. ` : ''}We do not know the trip's time zone, so ${canStayWritten(b, draft) ? 'an hour you change is kept as you write it' : 'the hours cannot be changed here'}.`;
  return written
    ? `Times are as the booking has them. A start you change is read in ${typedZone(began.zone)}.${arrival}`
    : `Times are in ${typedZone(zone)}.${typedZone(began.zone) === typedZone(zone) ? '' : ` Those you change are read in ${typedZone(began.zone)}.`}${arrival}`;
}

/** Which clock it is on is not known: `either` are the ones it could be on. */
const unplaced = (what: string, either: string) => `We cannot tell which time zone ${what} in${either && `: it could be ${either}`}.`;

/**
 * The server keeps the changed hours of these two as the text of the booking. `written`: they stay the hours as they were
 * typed, for want of a clock. `exact`: they were exact and were read in the zone that the form named, so they still are.
 */
export type ReviewedTimes = { ok: true; startsAt: string | null; endsAt: string | null; written?: Reviewed[]; exact?: Reviewed[] } | { ok: false; error: string };

const refuse = (error: string): ReviewedTimes => ({ ok: false, error });
export const DRAFT_FORMAT = 'Check the title, and write each time as 2026-08-01 10:00.';
const END_FIRST = 'The end must be after the start.';
const NOT_KEPT = 'This exact time cannot be kept. Choose another one.';
const HOUR_NEEDED = 'The end is only a date. Write it with its hour, like 2026-08-01 10:00, or clear it.';
const startUnplaced = (either = '') => `We cannot tell which time zone the trip is in at this start${either && `: it could be ${either}`}. Choose another hour.`;
const endUnplaced = (either = '') => `We cannot tell which time zone this ends in${either && `: it could be ${either}`}. Clear the end, then confirm.`;

const NO_CLOCK = "We do not know the trip's time zone, so a changed hour could be wrong by hours.";
const noClock = (exact: Reviewed | null) => `${NO_CLOCK}${exact === null ? '' : ` It cannot be kept as you write it either, because the ${exact === 'startsAt' ? 'start' : 'end'} of this booking is an exact time.`} Put the times back as they were${exact === 'endsAt' ? ', or clear the end' : ''}.`;
const END_NO_CLOCK = 'We do not know the time zone in which this ends, so a changed end could be wrong by hours. Put it back as it was, or clear it.';

const FIELDS = ['startsAt', 'endsAt'] as const;
const isExact = (b: BookingTimes, field: Reviewed): boolean => Boolean(b[field]) && bookingTimeKind(b, field) === 'moment';

/** The time of the draft that is an instant, beside which no hour can stay as it was written. */
const exactIn = (b: BookingTimes, draft: Draft): Reviewed | null => FIELDS.find((f) => draft[f].trim() !== '' && isExact(b, f)) ?? null;

/** Its text can name an hour that was typed: the server then knows it as written. An older server cannot, nor can a booking without a text. */
const keepsText = (b: BookingTimes): boolean => Boolean(b.extraction) && b.tripZones !== undefined;
const canStayWritten = (b: BookingTimes, draft: Draft): boolean => keepsText(b) && exactIn(b, draft) === null;

/** Two clocks on earth differ by 26 hours at most: an end that reads this much earlier than its start is before it on all of them. */
const FARTHEST = 26 * HOUR;

/**
 * Each hour by itself, for a journey, which can leave on one clock and arrive on another, and where no clock of the trip
 * is known. A changed hour stays as it is written, its digits marked as UTC like those of the confirmation. One of a
 * journey that was exact is shown in a named zone, so it is read there and is exact again. Which of two hours comes first
 * is known of two exact times and of two on one clock; else only a distance that no two clocks have says it.
 */
function eachHour(b: BookingTimes, is: Draft, was: Record<Reviewed, string>, journey: boolean, zone?: string | null): ReviewedTimes {
  if (!journey && !canStayWritten(b, is)) return refuse(noClock(exactIn(b, is)));
  const next = { startsAt: null as string | null, endsAt: null as string | null };
  const [written, exact]: [Reviewed[], Reviewed[]] = [[], []];
  for (const field of FIELDS) {
    if (!is[field]) continue;
    const wall = is[field] === was[field] ? null : typedWall(is[field]);
    if (is[field] !== was[field] && !wall) return refuse(DRAFT_FORMAT);
    const read = wall !== null && isExact(b, field);
    if (read && !usableZone(zone)) return refuse(`${NO_CLOCK} Put the ${field === 'startsAt' ? 'start' : 'end'} back as it was, or clear it.`); // never on the phone's clock
    const at = read ? typedInstant(wall, zone) : storedInstant(wall ?? b[field]);
    if (at === null || (read && shownDigits('moment', new Date(at).toISOString(), zone) !== wall)) return refuse(NOT_KEPT);
    next[field] = new Date(at).toISOString();
    if (wall) (read ? exact : written).push(field);
  }
  const early = next.startsAt && next.endsAt ? Date.parse(next.startsAt) - Date.parse(next.endsAt) : -1;
  const dated = is.endsAt === was.endsAt && bookingTimeKind(b, 'endsAt') === 'day'; // any hour of that day
  if (journey && !FIELDS.every((f) => isExact(b, f)) ? early > FARTHEST + (dated ? 24 * HOUR : 0) : early >= 0) {
    return refuse(journey && early > FARTHEST ? 'The end is more than a day before the start. Check both dates.' : dated && is.startsAt.slice(0, 10) <= is.endsAt ? HOUR_NEEDED : END_FIRST);
  }
  return { ok: true, ...next, ...(written.length ? { written } : {}), ...(exact.length ? { exact } : {}) };
}

/** The note under the form for a journey. */
function journeyNote(b: BookingTimes, draft: Draft, zone?: string | null): string {
  const [first, second] = FIELDS.filter((f) => isExact(b, f));
  const [what, rest] = second ? ['Times are', ''] : first === 'startsAt' ? ['The start is', 'end'] : ['The end is', 'start'];
  const note = !first ? 'Times are as the booking has them. An hour you change is kept as you write it.'
    : `${what} in ${typedZone(zone)}.${usableZone(zone) ? '' : " We do not know the trip's time zone, so this cannot be changed here."}${rest && ` The ${rest} is kept as it is written.`}`;
  const now = reviewedTimes(b, draft, zone);
  const apart = now.ok && now.startsAt && now.endsAt && now.endsAt < now.startsAt; // a plan refuses an end that is stored before its start: the server writes it in the notes
  return apart ? `${note} If you add this to the plan, its end is written in the notes there, because the plan cannot keep these two hours as start and end.` : note;
}

/**
 * The instants to confirm for that draft. An untouched time goes back exactly as it was stored: its digits are what
 * tells the plan that they were written so. A new start is an instant in the zone of its day, and then so is the end,
 * unless that is only a date, or was written where nobody can say that it is: then it stays as the confirmation has it.
 * Those of a journey go by eachHour.
 */
export function reviewedTimes(b: BookingTimes, draft: Draft, zone?: string | null): ReviewedTimes {
  const was = { startsAt: bookingDraft(b, 'startsAt', zone), endsAt: bookingDraft(b, 'endsAt', zone) };
  const is = { ...draft, startsAt: draft.startsAt.trim(), endsAt: draft.endsAt.trim() };
  if (mayTravel(b, draft) && keepsText(b)) return eachHour(b, is, was, true, zone);
  const newStart = is.startsAt !== '' && is.startsAt !== was.startsAt;
  const kind = bookingTimeKind(b, 'startsAt');
  const instant = kind === 'moment' || (kind !== 'unsettled' && (newStart || !is.startsAt));
  const endKind = bookingTimeKind(b, 'endsAt');
  const readIn = reviewZone(b, is.startsAt, zone);
  const endIn = endZone(b, draft, zone);
  if (newStart && instant && readIn.either !== undefined) return refuse(startUnplaced(readIn.either));
  if (instant && (newStart ? readIn.unknown : is.startsAt === '' && is.endsAt !== '' && is.endsAt !== was.endsAt && endIn.zone === null && endIn.either === undefined)) return eachHour(b, is, was, false);
  const zones = { startsAt: readIn.zone, endsAt: endIn.zone };
  const next = { ...b, startsAt: null as string | null, endsAt: null as string | null };
  for (const field of FIELDS) {
    if (!is[field]) continue;
    const kept = is[field] === was[field] && (field === 'startsAt' || !newStart || endKind === 'moment' || endKind === 'day' || (endIn.zone === null && endKind === 'written'));
    if (kept) zones[field] = zone ?? null;
    const wall = typedWall(is[field]);
    if (!kept && !wall) return refuse(DRAFT_FORMAT);
    const own = field === 'endsAt' && endKind === 'moment'; // its text has an offset, whatever the start has
    if (field === 'endsAt' && !kept && (instant || own) && endIn.either !== undefined) return refuse(endUnplaced(endIn.either));
    if (!kept && (instant || own) && !usableZone(zones[field])) return refuse(END_NO_CLOCK); // never on the phone's clock
    const at = kept ? storedInstant(b[field]) : instant || own ? typedInstant(wall!, zones[field]) : storedInstant(wall);
    if (at === null) return refuse(DRAFT_FORMAT);
    next[field] = new Date(at).toISOString();
  }
  // An hour the clocks skip, or an instant that would be taken for the digits of the text, would come back as another hour.
  for (const field of FIELDS) {
    if (is[field] && bookingDraft(next, field, zones[field]) !== is[field].replace('T', ' ')) return refuse(NOT_KEPT);
  }
  // An end that was kept is a date, or digits of an unknown clock: as an instant it can lie before a start that it follows.
  const dated = is.endsAt === was.endsAt && endKind === 'day' && is.startsAt.slice(0, 10) <= is.endsAt;
  if (next.startsAt && next.endsAt && next.startsAt >= next.endsAt) return refuse(dated ? HOUR_NEEDED : endIn.either !== undefined ? endUnplaced(endIn.either) : endIn.unknown ? END_NO_CLOCK : END_FIRST);
  // An end that was typed beside a start as the confirmation wrote it is written too, and the text of the booking has to say so.
  const digitsOnly = is.endsAt !== '' && is.endsAt !== was.endsAt && !instant && endKind !== 'moment' && (kind === 'written' || kind === 'day') && keepsText(b);
  return { ok: true, startsAt: next.startsAt, endsAt: next.endsAt, ...(digitsOnly ? { written: ['endsAt'] } : {}) };
}

/** The zone the trip is in at an exact moment, or null when that is not settled. */
export function tripZoneAt(instant: string | null | undefined, tripZones: TripZones | null | undefined): string | null {
  const ms = storedInstant(instant);
  return ms !== null && tripZones ? zoneAt(ms, tripZones) : null;
}

/** An exact moment as the plan's edit form shows it, or null where the server would not read that hour as the same moment: then nothing is filled in. */
export function whenAt(instant: string, tripZones: TripZones | null | undefined): PlanWhen | null {
  const ms = storedInstant(instant);
  const wall = ms !== null && tripZones ? shownAt(ms, tripZones) : null;
  if (!wall) return null;
  const when = whenOf(wall.slice(0, 10), wall), zone = planHourZone(when, tripZones)?.zone;
  return zone && typedInstant(wallOf(when)!, zone) === ms ? when : null;
}
