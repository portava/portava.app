/**
 * What the start and end of a trip plan item mean, and how they are shown, edited and used.
 *
 * The server says it with four fields (api-server domain/trips/services/PlanItemTime.ts):
 *   timeKind      moment     a true instant (a flight, an event): shown on the clock of timeZone;
 *                 written    the hour somebody wrote, marked as UTC like a meetup's (lib/meetupTime.ts): its digits;
 *                 day        a booking that names a date and no hour: no hour is shown;
 *                 unsettled  nothing says which of these it is: the stored digits, without a zone.
 *   timeZone      the zone its hour is in, or null when that is not known;
 *   effectiveDay  the day it stands on, also for an item stored without one (a copied meetup);
 *   endInstant    when it ends, only where that is settled: the end can be of another kind, or in another zone.
 *
 * Nothing may be decided (an alarm, "over") from an unsettled time, nor in an unknown zone. The phone's zone only
 * stands in for showing a moment, and then the text says so.
 */
import { partsInZone } from '../platform/input-assistance/paste/itineraryTimes.ts';
import { localDateKey } from '../utils/localDate.ts';
import { meetupMoment, meetupWallDate, meetupWallTime, meetupWallUtc, showMeetupDay, showMeetupTime, usableZone, zoneWords } from './meetupTime.ts';

export type PlanTimeKind = 'moment' | 'written' | 'day' | 'unsettled';

export interface PlanTimes {
  startsAt?: string | null;
  endsAt?: string | null;
  dayDate?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
  /** Another member's private item, served without its source. */
  locationWithheld?: boolean;
  /** These four are missing in the answers of an older server. */
  timeKind?: string | null;
  timeZone?: string | null;
  effectiveDay?: string | null;
  endInstant?: string | null;
}

const HOUR = 3_600_000;
const OFFSET = /(?:Z|([+-])(\d{2})(?::?(\d{2}))?)$/i;

// ── One value of a known kind ────────────────────────────────────────────────

/** The offset the text carries, as its parts, or null. The end of a plain "2031-05-10" is none. */
export function offsetIn(value: string): RegExpExecArray | null {
  return value.trim().length > 16 ? OFFSET.exec(value.trim()) : null;
}

/** A stored time in ms. Text without an offset is what the database reads it as: UTC. */
export function storedInstant(value: string | null | undefined): number | null {
  const wall = meetupWallTime(value);
  if (!wall) return null;
  const [, sign, h, m] = offsetIn(value!) ?? [];
  return Date.parse(`${wall}Z`) - (sign ? (sign === '-' ? -1 : 1) * (Number(h) * HOUR + Number(m ?? 0) * 60_000) : 0);
}

const digits = (ms: number) => new Date(ms).toISOString().slice(0, 19);

/** What the clock shows at that instant, "2031-05-10T19:00:00": in the zone, or on the phone when the zone is null. */
function clockAt(ms: number, zone: string | null): string {
  const parts = partsInZone(zone, ms);
  const of = (type: string) => Number(parts?.find((p) => p.type === type)?.value);
  const d = new Date(ms);
  return digits(parts
    ? Date.UTC(of('year'), of('month') - 1, of('day'), of('hour') % 24, of('minute'), of('second'))
    : Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()));
}

/** The instant at which the zone's clock shows those digits (an hour it skips is one hour later, one that repeats is the first), or null. */
function instantIn(zone: string, wall: string): number | null {
  const at = meetupMoment(wall, zone)?.getTime() ?? null;
  // meetupMoment falls back to the phone's zone where this one never shows the hour.
  const off = at === null ? NaN : Date.parse(`${clockAt(at, zone)}Z`) - Date.parse(`${wall}Z`);
  return off === 0 || off === HOUR ? at : null;
}

/** The digits to show for it, "2031-05-10T19:00:00". Those of a `day` only name the date. */
export function shownDigits(kind: PlanTimeKind, value: string | null | undefined, zone: string | null | undefined): string | null {
  if (kind !== 'moment') return meetupWallTime(value);
  const at = storedInstant(value);
  return at === null ? null : clockAt(at, usableZone(zone));
}

/** When it happens, in ms. Null when that is not known: a date, an unsettled time, a written hour in an unknown zone. */
export function knownInstant(kind: PlanTimeKind, value: string | null | undefined, zone: string | null | undefined): number | null {
  if (kind === 'moment') return storedInstant(value);
  const wall = meetupWallTime(value);
  const known = usableZone(zone);
  return kind === 'written' && wall && known ? instantIn(known, wall) : null;
}

/** Whose clock a shown moment is on, when that is not plainly the phone's own: "Tokyo time". Null: nothing to say. */
export function clockNote(kind: PlanTimeKind, value: string | null | undefined, zone: string | null | undefined): string | null {
  const at = kind === 'moment' ? storedInstant(value) : null;
  if (at === null) return null;
  const known = usableZone(zone);
  if (!known) return "your phone's time";
  return clockAt(at, known) === clockAt(at, null) ? null : zoneWords(known);
}

/** In which zone a typed hour of a moment is read. */
export function typedZone(zone: string | null | undefined): string {
  const known = usableZone(zone);
  return known ? zoneWords(known) : "your phone's time zone";
}

/** The instant of a typed hour, in the zone in which it was shown. */
export function typedInstant(wall: string, zone: string | null | undefined): number | null {
  const known = usableZone(zone);
  return known ? instantIn(known, wall) : meetupWallDate(wall)?.getTime() ?? null;
}

// ── A plan item ──────────────────────────────────────────────────────────────

const KINDS: readonly string[] = ['moment', 'written', 'day', 'unsettled'];
const MOMENT_SOURCES: readonly string[] = ['layover_session', 'layover_activity', 'opportunity', 'rent_buddy', 'event', 'trail', 'roam'];
const WRITTEN_SOURCES: readonly string[] = ['meetup', 'place', 'telegraph', 'compass', 'hidden_gem', 'hidden_gem_by_submitter'];

/**
 * The kind the server says; one this app does not know is unsettled. An older server says nothing: then the source
 * decides, as far as it can be seen here. A manual row with a source may be a booking, whose text only the server reads.
 */
export function planTimeKind(item: PlanTimes): PlanTimeKind {
  if (item.timeKind != null) return KINDS.includes(item.timeKind) ? item.timeKind as PlanTimeKind : 'unsettled';
  const source = item.sourceType ?? '';
  if (MOMENT_SOURCES.includes(source)) return 'moment';
  if (WRITTEN_SOURCES.includes(source)) return 'written';
  if (source !== 'manual' || item.sourceId || item.locationWithheld) return 'unsettled';
  return item.startsAt && !item.dayDate ? 'moment' : 'written'; // every form stores an hour with its day; an accepted proposal does not
}

/** The day the item stands on in the plan, "2031-05-10", or null: unscheduled. */
export function planDay(item: PlanTimes): string | null {
  if (item.timeKind != null) return item.effectiveDay ?? null;
  if (item.dayDate) return item.dayDate.slice(0, 10);
  return planTimeKind(item) === 'moment' ? null : meetupWallTime(item.startsAt)?.slice(0, 10) ?? null; // no zone, no day
}

/** Whether both stand at the same place of the plan, so that only the order the people chose tells which comes first. */
export function samePlanSlot(a: PlanTimes, b: PlanTimes): boolean {
  if (planDay(a) !== planDay(b)) return false;
  // Of somebody else's private item the server tells no more than its day when it stands at 00:00. It has that hour in its order, though.
  const [one, other] = [a, b].map((i) => !!i.startsAt && (planTimeKind(i) !== 'day' || !!i.locationWithheld));
  if (!one || !other) return !one && !other; // without an hour it does not matter what an hour would mean
  const [x, y] = [a, b].map((i) => knownInstant(planTimeKind(i), i.startsAt, i.timeZone));
  if (x !== null && x === y) return true;
  return (a.startsAt ?? null) === (b.startsAt ?? null) && planTimeKind(a) === planTimeKind(b) && (a.timeZone ?? null) === (b.timeZone ?? null);
}

/** The hour to show, or null: none, or only a date. */
function shownStart(item: PlanTimes): string | null {
  const kind = planTimeKind(item);
  return kind === 'day' ? null : shownDigits(kind, item.startsAt, item.timeZone);
}

/** The day written beside the hour: for a moment that of its own clock, which can differ from the day it is planned on. */
function shownDay(item: PlanTimes): string | null {
  return (planTimeKind(item) === 'moment' ? shownStart(item)?.slice(0, 10) : null) ?? planDay(item);
}

/** "07:00 PM", with the date where that is not the item's day, and with whose clock it is where that is not the phone's. */
export function planTimeText(item: PlanTimes, hour?: '2-digit' | 'numeric'): string | null {
  const wall = shownStart(item);
  if (!wall) return null;
  const elsewhere = shownDay(item) !== planDay(item) ? `${showMeetupDay(wall)}, ` : '';
  const note = clockNote(planTimeKind(item), item.startsAt, item.timeZone);
  return `${elsewhere}${showMeetupTime(wall, hour)}${note ? ` · ${note}` : ''}`;
}

/** "Sat, May 10, 2031, 07:00 PM", or only the date, or null. */
export function planDateTimeText(item: PlanTimes): string | null {
  const wall = shownStart(item);
  const date = meetupWallUtc(shownDay(item))?.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  if (!date) return null;
  const note = clockNote(planTimeKind(item), item.startsAt, item.timeZone);
  return `${date}${wall ? `, ${showMeetupTime(wall)}` : ''}${note ? ` · ${note}` : ''}`;
}

/** The instant the item ends, for a Safe Return timer: null unless the server settled it. Never worked out from endsAt here. */
export function planEndInstant(item: PlanTimes | null | undefined): string | null {
  return item?.endInstant ?? null;
}

/** What the server says about the time, comparable: it can change without the item, e.g. when its booking is deleted. */
export function planTimeKey(item: PlanTimes): string {
  return JSON.stringify([item.timeKind ?? null, item.timeZone ?? null, item.effectiveDay ?? null, item.endInstant ?? null]);
}

/** The plan of an older server in the order of its days. A newer one sends it in order. */
export function inPlanOrder<T extends PlanTimes & { sortOrder: number }>(items: T[]): T[] {
  if (items.every((i) => i.timeKind != null)) return items;
  const last = <V extends string | number>(a: V | null, b: V | null) =>
    a === null || b === null ? Number(a === null) - Number(b === null) : a < b ? -1 : a > b ? 1 : 0;
  return [...items].sort((a, b) =>
    last(planDay(a), planDay(b)) || last(storedInstant(a.startsAt), storedInstant(b.startsAt)) || a.sortOrder - b.sortOrder);
}

// ── The edit form ────────────────────────────────────────────────────────────

/** Day and hour are ONE part of a form. */
export interface PlanWhen {
  /** Local noon of the day: only the day counts. */
  day: Date | null;
  /** Only its hour and minute count, never its day: on some day the phone's clocks may skip that hour. */
  hour: Date | null;
}

const two = (n: number) => String(n).padStart(2, '0');

/** Day and hour, as a form takes them, from "2031-05-10T19:00:00" or a day alone. */
export function whenOf(day: string | null, wall: string | null): PlanWhen {
  const at = meetupWallUtc(wall);
  return {
    day: meetupWallTime(day) ? new Date(`${day!.slice(0, 10)}T12:00:00`) : null,
    hour: at && new Date(2000, 0, 1, at.getUTCHours(), at.getUTCMinutes()),
  };
}

/** The day and hour of the form as text without an offset, or null when one is missing. */
export function wallOf({ day, hour }: PlanWhen): string | null {
  return day && hour && `${localDateKey(day)}T${two(hour.getHours())}:${two(hour.getMinutes())}:00`;
}

export const DAY_NEEDED = 'A time is saved together with its date. Choose a date, or clear the time.';

/** The form as it opens on this item: the day and the hour that are shown. */
export function planWhen(item: PlanTimes): PlanWhen {
  return whenOf(shownDay(item), shownStart(item));
}

/** In which zone a typed hour is read. With `either` nobody can say: it names the places it could be, or is "". `unknown`: no clock of the trip is known at all. */
export interface HourZone { zone: string | null; either?: string; unknown?: true }

/** Said beside the hour of a moment that is not on the phone's own clock, also when there is no hour yet; and in which zone a changed one is read, before it is saved: `read` is planHourZone of lib/bookingTime.ts, null when this app does not know the zones of the trip. */
export function planWhenNote(item: PlanTimes, opened?: PlanWhen, now?: PlanWhen, read: HourZone | null = null): string | null {
  if (opened && now && item.timeKind === 'moment' && wallOf(now) && !same(opened, now)) {
    if (!item.locationWithheld && !MOMENT_SOURCES.includes(item.sourceType ?? '')) return 'This hour is kept as you write it.'; // a booking, or an accepted proposal
    if (!read || item.locationWithheld) return 'The time is local time where the trip is on that day.'; // of a private item of another member nobody is told what it is
    if (read.zone) return `This hour is read in ${typedZone(read.zone)}.`;
    return read.unknown ? "We do not know the trip's time zone at this hour, so it cannot be saved." : `We cannot tell which time zone this hour is in${read.either ? `: it could be ${read.either}` : ''}. Choose another hour.`;
  }
  return clockNote(planTimeKind(item), item.startsAt ?? new Date().toISOString(), item.timeZone) && `Times are in ${typedZone(item.timeZone)}.`;
}

/** `readIn`: the zone that the form named for the hour of a moment, null when it could name none. The server refuses to read it in another one. */
export interface PlanWhenPatch { dayDate?: string | null; startsAt?: string | null; endsAt?: string | null; readIn?: string | null }

const same = (a: PlanWhen, b: PlanWhen) =>
  JSON.stringify([a.day && localDateKey(a.day), a.hour?.getHours(), a.hour?.getMinutes()])
  === JSON.stringify([b.day && localDateKey(b.day), b.hour?.getHours(), b.hour?.getMinutes()]);

/**
 * What to send of the time: nothing when the person changed nothing of it, else day and hour together. An hour goes
 * as the digits the person chose, also that of a moment: only the server knows on whose clock it is, and it can be on
 * another than the one it was shown on, on the same day too. Not for an hour without a day (DAY_NEEDED). `again`: they
 * were sent before, so the server may hold those, and they are sent also when they are as the form was opened.
 */
export function planWhenPatch(item: PlanTimes, opened: PlanWhen, now: PlanWhen, read: HourZone | null = null, again = false): PlanWhenPatch {
  if (same(opened, now) && !again) return {};
  if (!now.day) return { dayDate: null, startsAt: null, endsAt: null };
  const dayDate = localDateKey(now.day);
  const wall = wallOf(now);
  if (!wall) return opened.hour ? { dayDate, startsAt: null, endsAt: null } : { dayDate, ...(again ? { startsAt: null } : {}) };
  if (item.timeKind != null) return { dayDate, startsAt: wall, ...(item.timeKind === 'moment' ? { readIn: read?.zone ?? null } : {}) };
  // An older server keeps what it is sent, so a moment goes with the offset of the clock on which it was shown. A proposal that is given its day will be read as a written hour.
  const moment = planTimeKind({ ...item, dayDate }) === 'moment';
  const at = moment ? typedInstant(wall, item.timeZone) : null;
  const patch: PlanWhenPatch = { dayDate, startsAt: at === null ? wall : wall + offsetText(Date.parse(`${wall}Z`) - at) };
  const end = storedInstant(item.endsAt);
  if (end !== null) { // a newer server moves the end with the start
    const from = storedInstant(item.startsAt);
    const to = storedInstant(patch.startsAt)!;
    const moved = from !== null && end >= from ? to + (end - from) : end;
    patch.endsAt = moved < to ? null : moment ? new Date(moved).toISOString() : digits(moved);
  }
  return patch;
}

function offsetText(ms: number): string {
  const minutes = Math.round(Math.abs(ms) / 60_000);
  return `${ms < 0 ? '-' : '+'}${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

// ── The event behind an item was moved ───────────────────────────────────────

type MovedItem = PlanTimes & { status?: string; movedTo?: { startsAt: string } | null };

/** The item says "moved" because its event was, not because it was given another hour itself. */
const eventMoved = (item: MovedItem): boolean => item.status === 'moved' && item.movedTo !== undefined;

/** The event left the hour that the plan has: only another hour ends that, no confirmation. An item without an hour can be confirmed again. */
export const eventLeftHour = (item: MovedItem): boolean => eventMoved(item) && !!item.startsAt;

/**
 * What to say beside the hour of the plan when its event was moved, or null. `zone` is the one the trip is in at the new
 * hour, where that is known; else it is said on the clock of the item. The trip can be on another clock then, so the text
 * always names the one it uses.
 */
export function movedEventText(item: MovedItem, zone: string | null = null): string | null {
  if (!eventMoved(item)) return null;
  const at = item.movedTo?.startsAt, on = usableZone(zone) ?? usableZone(item.timeZone);
  const now = at ? planDateTimeText({ timeKind: 'moment', startsAt: at, timeZone: on }) : null;
  const clock = on && !clockNote('moment', at, on) ? ` · ${zoneWords(on)}` : ''; // planDateTimeText leaves out the phone's own
  return now ? `The event is now on ${now}${clock}.` : 'The event was moved or postponed. We cannot show its new time.';
}
