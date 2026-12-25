/**
 * What the start and end of a plan item (or a meetup) mean.
 *
 * `trip_plan_items.starts_at` and `meetups.starts_at` are timestamptz columns that hold two different things:
 *
 *   moment     a true instant (a flight, an event, a layover): 12:00Z is 19:00 in Bangkok;
 *   written    the hour a person wrote, kept as if it were UTC: a dinner at 19:00 is 19:00Z wherever it is;
 *   day        a booking whose text names a date and no hour: midnight UTC only stands for the date;
 *   unsettled  nothing says which of these it is. It is shown as its stored digits, without a zone, and is never
 *              used to decide anything (no "now", "over", "today", conflict, reminder, Safe Return or calendar).
 *
 * Whether a moment is known EXACTLY is another question than which kind it is, and it is answered here too, once, in the
 * time itself (ItemTime.start and .end). A start or an end is exact only when
 *   (a) it came as an exact time (cameExact): an offset in a confirmation, an event copied unchanged, a layover; or
 *   (b) the item is no journey, and every clock of the trip, its own and that of every stage with dates or without, reads
 *       the shown digits as the same moment. A zone that nobody knows leaves it open.
 * An instant that a form made of a typed hour is judged by (b): the row does not keep on whose clock it was typed. So is
 * the hour that somebody typed in the plan over that of a booking, by its digits, which carry a mark (typedInPlan). Who says "now", counts minutes, or sets a timer or a reminder uses only exact times.
 *
 * This file is the one place that decides which. It is pure: server/trips/planItemTimes.ts reads what it needs.
 * It must see the row AS STORED, before private fields are withheld, because the source decides the kind.
 */
import { isIanaTimeZoneName } from "./tripStageAnchors.js";

export type TimeKind = "moment" | "written" | "day" | "unsettled";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A written hour in an unknown zone happened no earlier than its digits - 14 h and no later than its digits + 12 h. */
export const EARLIEST_SHIFT_MS = 14 * HOUR;
export const LATEST_SHIFT_MS = 12 * HOUR;

// ── Text ─────────────────────────────────────────────────────────────────────

const TIME_TEXT = /^\s*(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?)?\s*$/i;

export interface TimeText {
  /** The digits as fields of UTC, in ms. */
  digitsMs: number;
  /** The instant the text names, or null when it carries no offset. */
  instantMs: number | null;
  /** A date without an hour. */
  dateOnly: boolean;
}

/** "2031-05-10", "2031-05-10T19:00", "…T19:00:00.000Z", "… 19:00:00+07": its parts, or null when it is none of these. */
export function readTimeText(value: unknown): TimeText | null {
  const m = typeof value === "string" ? TIME_TEXT.exec(value) : null;
  if (!m) return null;
  const [hour, minute, second] = [m[2], m[3], m[4]].map((n) => Number(n ?? 0));
  const midnight = Date.parse(`${m[1]}T00:00:00Z`);
  if (!Number.isFinite(midnight) || digits(midnight).slice(0, 10) !== m[1] || hour > 23 || minute > 59 || second > 59) return null;
  const digitsMs = midnight + hour * HOUR + minute * 60_000 + second * 1000;
  let offset: number | null = null;
  if (m[5]) {
    const o = /^([+-])(\d{2}):?(\d{2})?$/.exec(m[5]);
    offset = o ? (o[1] === "-" ? -1 : 1) * (Number(o[2]) * 60 + Number(o[3] ?? 0)) * 60_000 : 0;
  }
  return { digitsMs, instantMs: offset === null ? null : digitsMs - offset, dateOnly: m[2] === undefined };
}

/** UTC fields as "2031-05-10T19:00:00": how a written hour is stored and shown. No offset, on purpose. */
export function digits(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19);
}

/** A stored timestamptz in ms. Text without an offset is what the database reads it as: UTC. */
export function storedMs(value: unknown): number | null {
  const t = readTimeText(value);
  return t ? t.instantMs ?? t.digitsMs : null;
}

/**
 * An hour that somebody typed in the plan over that of its booking. The booking does not account for it, and its digits
 * alone could as well be an instant that an older form stored. So it is stored with a mark: 1 to 3 millionths of a
 * second, which no clock, form or confirmation gives (theirs are thousandths at most) and every reader here leaves out.
 * The mark is part of the value: it is written in the same step and goes with it, when a review, an accepted move or a
 * new item from the booking brings another time. Bit 1 is the start, bit 2 the end. It stands at the start for both,
 * since an end that is later by it would overlap the next plan, and at the end only where there is no start.
 */
export function typedInPlan({ starts_at, ends_at }: PlanTimeRow): { start: boolean; end: boolean } {
  const mark = Number(/T\d{2}:\d{2}:\d{2}\.00000([123])(?:Z|[+-]\d{2}(?::?\d{2})?)?$/i.exec(String(starts_at ?? ends_at).replace(" ", "T"))?.[1] ?? 0);
  return { start: starts_at != null && (mark & 1) !== 0, end: (mark & 2) !== 0 };
}

/** That mark on a time as it is stored: "2031-05-10T19:30:00", with or without thousandths and Z. */
export const withTypedMark = (stored: string, typed: { start: boolean; end: boolean }): string => {
  const mark = Number(typed.start) + 2 * Number(typed.end);
  return mark ? stored.replace(/(?:\.\d+)?(Z?)$/, `.00000${mark}$1`) : stored;
};

/** The stored time without it, for a viewer who may not know that the item was made from a booking. */
export const withoutTypedMark = (stored: string): string => stored.replace(/\.00000[123](?=Z|[+-]\d{2}|$)/, "");

// ── Zones ────────────────────────────────────────────────────────────────────

const clocks = new Map<string, Intl.DateTimeFormat>();

/** The zone when this runtime knows it, else null. Never UTC in its place. */
export function usableZone(zone: unknown): string | null {
  return typeof zone === "string" && isIanaTimeZoneName(zone) ? zone : null;
}

/** What the zone's clock shows at that instant, as fields of UTC in ms. `zone` must be usable. */
export function clockAt(zone: string, ms: number): number {
  let f = clocks.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
    });
    clocks.set(zone, f);
  }
  const part = Object.fromEntries(f.formatToParts(new Date(ms)).map((p) => [p.type, Number(p.value)]));
  return Date.UTC(part.year, part.month - 1, part.day, part.hour % 24, part.minute, part.second);
}

/**
 * The instant at which the zone's clock shows those digits, as the app's lib/meetupTime.ts reads it: an hour the
 * clocks skip counts as one hour later, an hour that happens twice is the first. (AirportTime.wallTimeToUtc differs
 * on both nights and reads an invalid zone as UTC.) Null when the zone never shows it, e.g. a skipped day.
 */
export function momentIn(zone: string, digitsMs: number): number | null {
  return momentsIn(zone, digitsMs)[0] ?? null;
}

/** The same, the earliest first: two instants for an hour that happens twice. */
function momentsIn(zone: string, digitsMs: number): number[] {
  for (const wall of [digitsMs, digitsMs + HOUR]) {
    const offsets = [wall - DAY, wall, wall + DAY].map((at) => clockAt(zone, at) - at);
    const hits = offsets.map((o) => wall - o).filter((at) => clockAt(zone, at) === wall);
    if (hits.length) return [...new Set(hits)].sort((a, b) => a - b);
  }
  return [];
}

export interface TripZones {
  /** The trip's own zone; null when nothing settles it. */
  base: string | null;
  /** Its stages that were not cancelled. `zone` null: the stage names a zone nobody knows. */
  stages: Array<{ zone: string | null; from: number | null; to: number | null }>;
}

/** No trip, or a trip whose zone could not be read. */
export const NO_ZONES: TripZones = { base: null, stages: [] };

const only = (found: ReadonlySet<string | null>): string | null => (found.size === 1 ? [...found][0] : null);

/** Does the stage name a start or an end? One without any date says a place, and never when the trip is there. */
const isDated = ({ from, to }: TripZones["stages"][number]): boolean => from !== null || to !== null;

/**
 * The zones by which a typed hour is STORED as an instant: a stage without any date is left out, as it is where the hour
 * is shown. Else no hour of a trip with such a stage could be saved. The form names the zone before it saves.
 */
export const datedZones = (zones: TripZones): TripZones => ({ ...zones, stages: zones.stages.filter(isDated) });

/** The stages the trip is in at that moment, from their start up to, but not including, their end. */
const stagesAt = (ms: number, { stages }: TripZones): TripZones["stages"] =>
  stages.filter((s) => isDated(s) && (s.from === null || s.from <= ms) && (s.to === null || ms < s.to));

/** The zones an instant can be in. The end of a stage gives way to a stage that covers that moment, and is still its own where none does: people leave as it ends. */
function zonesAt(ms: number, zones: TripZones): Set<string | null> {
  const inside = stagesAt(ms, zones);
  const on = inside.length ? inside : zones.stages.filter(({ to }) => to === ms);
  return new Set(on.length ? on.map(({ zone }) => zone) : [zones.base]);
}

/**
 * The zone in which a time is SHOWN and sorted, or null when nothing settles it. A written hour is another moment on
 * every clock, and this prefers one: that of a stage which covers the hour on the stage's own clock, else the trip's own.
 * It is no ground for storing an instant: that takes every clock that could be meant (clocksFor).
 */
function zoneFor(kind: "moment" | "written", ms: number, zones: TripZones): string | null {
  if (kind === "moment") {
    const on = [...zonesAt(ms, zones)];
    return on.every((zone) => zone !== null && clockAt(zone, ms) === clockAt(on[0]!, ms)) ? on[0] : null; // two stages at once on clocks that show the same
  }
  const found = new Set<string | null>();
  for (const { zone, from, to } of datedZones(zones).stages) {
    const at = zone && momentIn(zone, ms);
    const [earliest, latest] = typeof at === "number" ? [at, at] : [ms - EARLIEST_SHIFT_MS, ms + LATEST_SHIFT_MS];
    if ((from !== null && from > latest) || (to !== null && earliest > to)) continue;
    const there = typeof at === "number" ? stagesAt(at, zones) : [];
    if (at === to && there.some((s) => s.zone && momentIn(s.zone, ms) === at)) continue; // its end is also this hour of the next one
    found.add(zone);
    if (at !== to) for (const s of there) found.add(s.zone); // stages that overlap
  }
  if (found.size > 0) return only(found);
  const own = zones.base && momentIn(zones.base, ms);
  return typeof own !== "number" || only(zonesAt(own, zones)) === zones.base ? zones.base : null;
}

/** What the plan shows for that instant, as fields of UTC in ms, or null when no zone is settled for it. */
export function shownAt(ms: number, zones: TripZones): { zone: string; digitsMs: number } | null {
  const zone = zoneFor("moment", ms, zones);
  return zone === null ? null : { zone, digitsMs: clockAt(zone, ms) };
}

/** Clocks by zone name; null stands for a clock that nobody knows. */
export type Clocks = ReadonlySet<string | null>;

/** From the first to the last instant at which that clock shows the time (null: some clock on earth), or null when it never does. */
function between(kind: "moment" | "written", ms: number, zone: string | null): readonly [number, number] | null {
  if (kind === "moment") return [ms, ms];
  if (zone === null) return [ms - EARLIEST_SHIFT_MS, ms + LATEST_SHIFT_MS];
  const at = momentsIn(zone, ms);
  return at.length ? [at[0], at[at.length - 1]] : null;
}

/**
 * Every clock a typed time can be on, for storing it; the app's lib/bookingTime.ts (hourClocks) finds the same. `stages`: those of the stages
 * that the time lies in on their own clock, their ends included, and those of others at that moment. A stage in an
 * unknown zone counts when some clock on earth puts it there, and one without any date always does. `own`: the trip's
 * own clock, when it puts the time outside every stage. Exactly as a stage ends it only raises a doubt about another
 * clock, and is no answer alone.
 */
export function clocksFor(kind: "moment" | "written", ms: number, zones: TripZones): { stages: Clocks; own: Clocks } {
  const on = (zone: string | null) => between(kind, ms, zone);
  const stages = new Set<string | null>();
  for (const { zone, from, to } of zones.stages) {
    const at = on(zone);
    if (!at || (from !== null && from > at[1]) || (to !== null && at[0] > to)) continue;
    stages.add(zone);
    if (zone !== null && at[0] !== to) for (const t of at) for (const s of stagesAt(t, zones)) stages.add(s.zone); // the trip is in two stages at once
  }
  const at = on(zones.base);
  const dated = datedZones(zones).stages;
  const outside = (end: 0 | 1): boolean => at !== null && [at[0], ...dated.map(({ to }) => (to ?? at[0]) + (to === null ? 0 : end))]
    .some((t) => at[0] <= t && t <= at[1] && !dated.some(({ from, to }) => (from === null || from <= t) && (to === null || t < to + end)));
  return { stages, own: new Set(outside(1) || (stages.size > 0 && outside(0)) ? [zones.base] : []) };
}

const allOf = ({ stages, own }: { stages: Clocks; own: Clocks }): Clocks => new Set([...stages, ...own]);

/** Every clock a written hour can be on. */
export const hourClocks = (ms: number, zones: TripZones): Clocks => allOf(clocksFor("written", ms, zones));

/**
 * Every clock the written END of something that stays in one place can be on, or null when that cannot be said: it ends on
 * the clock it began on, and there must be a clock that shows its end, and none of another opinion. A journey (isJourney)
 * has none: it arrives on another clock than it left on, and no stage says which.
 */
export function endClocks(kind: TimeKind, start: number | null, end: number, zones: TripZones): Clocks | null {
  const fits = hourClocks(end, zones);
  if (start === null || (kind !== "moment" && kind !== "written")) return fits;
  const began = allOf(clocksFor(kind, start, zones));
  return began.size && fits.size ? new Set([...began, ...fits]) : null;
}

/** From the earliest to the latest instant that the hour is on those clocks (none: on any on earth). An hour that one of them shows twice counts as the first, or with `every` as both. */
function reach(ms: number, clocks: Clocks | null, every = false): Bounds {
  const at = [...(clocks ?? [])].map((zone) => (zone === null ? [] : momentsIn(zone, ms).slice(0, every ? undefined : 1)));
  return at.length === 0 || at.some((found) => found.length === 0) ? { earliest: ms - EARLIEST_SHIFT_MS, latest: ms + LATEST_SHIFT_MS }
    : { earliest: Math.min(...at.flat()), latest: Math.max(...at.flat()) };
}

/** The instant of a written hour when all those clocks agree on it, else null. */
export const instantOn = (ms: number, clocks: Clocks | null): number | null => exactly(reach(ms, clocks));

// ── Kind ─────────────────────────────────────────────────────────────────────

export interface PlanTimeRow {
  id?: unknown; source_type?: unknown; source_id?: unknown; category?: unknown; day_date?: unknown; starts_at?: unknown; ends_at?: unknown;
}

export interface BookingEvidence {
  startsAt: number | null;
  endsAt: number | null;
  /** The start as the pasted text had it; null when there was none. */
  text: string | null;
  endText: string | null;
  /** Instants it held before it was imported again: a plan item made from them still has them. */
  earlierStarts?: readonly number[];
  earlierEnds?: readonly number[];
  /** Dates without an hour that it held before, as midnight UTC. */
  earlierStartDays?: readonly number[];
  earlierEndDays?: readonly number[];
  /** A pasted booking whose extraction is gone: nothing says how its text was written. */
  lost: boolean;
  /** The booking or the text it was imported from calls it something else than a stay or an activity. */
  travels?: boolean;
}

export interface PlanTimeEvidence {
  /** The trip's bookings by id; null when they could not be read. */
  bookings: ReadonlyMap<string, BookingEvidence> | null;
  /** The instants that accepted move proposals gave each plan item; null when they could not be read. */
  moves: ReadonlyMap<string, ReadonlySet<number>> | null;
  /** The same for the end; a move need not name one. */
  moveEnds?: ReadonlyMap<string, ReadonlySet<number>>;
  /** The events and layovers that plan items were copied from, by id. */
  copied?: ReadonlyMap<string, { startsAt: number | null; endsAt: number | null }>;
}

/** Their writers store a true instant. */
const MOMENT_SOURCES = new Set(["layover_session", "layover_activity", "opportunity", "rent_buddy", "event", "trail", "roam"]);
/** Their writers store the hour somebody wrote, or none; an hour added later comes from the plan form. */
const WRITTEN_SOURCES = new Set(["meetup", "place", "telegraph", "compass", "hidden_gem", "hidden_gem_by_submitter"]);

const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** What stays in one place. Every other category, "other" and none too, can be a journey. */
const STAYS = new Set<unknown>(["accommodation", "activity", "dining", "free_time", "meeting_point"]);

/**
 * The ONE test for a journey, and for what may be one. Nobody here knows on whose clock it leaves and arrives, so neither
 * of its hours is ever an exact moment, on any trip and with any stages, unless it came as one (cameExact). The sources that a person or a chat fills in say of an item no more than its category; the others
 * name a place or a thing of their own.
 */
export function isJourney(row: PlanTimeRow, evidence?: Pick<PlanTimeEvidence, "bookings">): boolean {
  if (row.category === "transport") return true;
  const booking = isBooking(row) ? evidence?.bookings?.get(String(row.source_id).toLowerCase()) : undefined;
  return booking ? booking.travels === true : ["manual", "telegraph", "compass"].includes(String(row.source_type)) && !STAYS.has(row.category);
}

export const isBooking = (row: PlanTimeRow): boolean => row.source_type === "manual" && text(row.source_id) !== null;

/**
 * A stored time of a booking, or of the plan item made from it, beside the pasted text and what the booking holds now.
 * Text without an offset was imported as its digits; text with one, a time reviewed on the booking and one entered by
 * hand are instants. What it held before the last import is remembered as an instant or as a date. A plan time that is
 * none of these, and carries no mark (typedInPlan), was typed in the plan or was made by an older form: nobody knows which.
 */
function bookingKind(value: number, held: number | null, pasted: string | null, earlier: readonly number[] = [], earlierDays: readonly number[] = []): TimeKind {
  const written = readTimeText(pasted);
  const before = earlier.includes(value) ? "moment" : earlierDays.includes(value) ? "day" : "unsettled";
  if (pasted !== null && !written) return before; // nobody can compare that text
  if (written && written.instantMs === null && value === written.digitsMs) return written.dateOnly ? "day" : "written";
  return value === held || value === (written?.instantMs ?? null) ? "moment" : before;
}

function kindBySource(row: PlanTimeRow, evidence: PlanTimeEvidence): TimeKind {
  const source = text(row.source_type);
  if (source && MOMENT_SOURCES.has(source)) return "moment";
  if (source && WRITTEN_SOURCES.has(source)) return "written";
  if (source !== "manual") return "unsettled";
  const start = storedMs(row.starts_at);
  // Every form stores an hour only together with its day; a start without one is an accepted add_plan proposal.
  if (!isBooking(row)) return start !== null && !row.day_date ? "moment" : "written";
  const booking = evidence.bookings?.get(String(row.source_id).toLowerCase());
  return !booking || booking.lost || start === null ? "unsettled" : typedInPlan(row).start ? "written" : bookingKind(start, booking.startsAt, booking.text, booking.earlierStarts, booking.earlierStartDays);
}

/** Only for a start that kindBySource does not call a moment, and for an end that would be none without an accepted move. */
export function needsMoveEvidence(row: PlanTimeRow, evidence: Omit<PlanTimeEvidence, "moves">): boolean {
  const unmoved = { ...evidence, moves: new Map(), moveEnds: undefined };
  return (storedMs(row.starts_at) !== null && kindBySource(row, unmoved) !== "moment")
    || (storedMs(row.ends_at) !== null && planTimeKinds(row, unmoved).end !== "moment");
}

export function planTimeKind(row: PlanTimeRow, evidence: PlanTimeEvidence): TimeKind {
  const kind = kindBySource(row, evidence);
  const start = storedMs(row.starts_at);
  if (kind === "moment" || start === null || (kind === "written" && isBooking(row) && typedInPlan(row).start)) return kind;
  if (evidence.moves === null) return "unsettled";
  return evidence.moves.get(String(row.id).toLowerCase())?.has(start) ? "moment" : kind;
}

/**
 * What the END means. It follows the start where one writer stored both, but a booking's text can name an hour for one
 * and only a date for the other, or an offset for one alone, and an accepted move need not name an end,
 * or can name nothing else. While the moves are unread, only an end that is a moment without them is settled.
 */
function endTimeKind(row: PlanTimeRow, evidence: PlanTimeEvidence, start: TimeKind): TimeKind {
  const end = storedMs(row.ends_at);
  if (end === null || (start === "unsettled" && storedMs(row.starts_at) !== null)) return start;
  const booking = isBooking(row) ? evidence.bookings?.get(String(row.source_id).toLowerCase()) : undefined;
  const moved = evidence.moveEnds?.get(String(row.id).toLowerCase())?.has(end) === true;
  const unlessMoved = (kind: TimeKind): TimeKind => (evidence.moves === null && kind !== "moment" ? "unsettled" : kind);
  if (booking && !booking.lost && typedInPlan(row).end) return moved ? "unsettled" : unlessMoved("written"); // a move that named only an end left the mark at the start
  if (moved) return "moment";
  const base = kindBySource(row, evidence);
  if (!booking || booking.lost) return unlessMoved(base);
  const kind = bookingKind(end, booking.endsAt, booking.endText, booking.earlierEnds, booking.earlierEndDays);
  // An end typed in the review was stored in the form of its start by one version of the app and as an instant by another.
  // Without the text of a start there was no written one, so there it is an instant.
  return kind === "moment" && base !== "moment" && booking.text !== null && (readTimeText(booking.endText)?.instantMs ?? null) === null ? "unsettled" : unlessMoved(kind);
}

export function planTimeKinds(row: PlanTimeRow, evidence: PlanTimeEvidence): { start: TimeKind; end: TimeKind } {
  const start = planTimeKind(row, evidence);
  return { start, end: endTimeKind(row, evidence, start) };
}

// ── The answer ───────────────────────────────────────────────────────────────

/** `earliest === latest` when the moment is known; else it lies somewhere between them. */
export interface Bounds { earliest: number; latest: number }

export interface ItemTime {
  /** Of the start, and of the hour to show. */
  kind: TimeKind;
  /** Of the end: a booking can name an hour for one of them and only a date for the other. */
  endKind: TimeKind;
  /** The zone the hour is in; null when unknown, and always null for `day` and `unsettled`. */
  zone: string | null;
  /** The day it stands on, YYYY-MM-DD. */
  day: string | null;
  /** The hour to show, "YYYY-MM-DDTHH:MM:SS" without an offset. Null when there is none, and for a moment in an unknown zone. */
  shownStart: string | null;
  shownEnd: string | null;
  /** When it happens: one moment only by the rule at the top of this file. Null when there is no hour, and for an unsettled one: nothing may be decided from that. */
  start: Bounds | null;
  end: Bounds | null;
  /** Its place in the order of a day: the start on the clock of `zone`. Only to show and sort it. Null: no hour. */
  order: number | null;
  /** `day` is only the stored one, which was computed for a booking in a zone nobody knows: it can stand on another. */
  dayGuessed?: true;
  /** It is a journey, or may be one: without an end nobody knows how long it lasts. */
  journey?: true;
  /** Something that would have settled the kind or the zone could not be read: unknown now, perhaps not later. */
  unread?: true;
}

/** The moment itself, or null when it is not known exactly. */
export function exactly(b: Bounds | null): number | null {
  return b && b.earliest === b.latest ? b.earliest : null;
}

/** The hour (0-23) its clock shows at the start. Null when there is none, when the zone of a moment is unknown, and for an unsettled hour. */
export function localHourOf(time: ItemTime | undefined): number | null {
  return time?.start && time.shownStart ? Number(time.shownStart.slice(11, 13)) : null;
}

/**
 * Did the start and the end come as exact times? By the offset in the text of its booking, or as the event or the layover
 * it was copied from has them and nobody moved it since. What cannot be read proves nothing.
 */
function cameExact(row: PlanTimeRow, evidence: PlanTimeEvidence): { start: boolean; end: boolean } {
  const [source, start, end] = [String(row.source_id).toLowerCase(), storedMs(row.starts_at), storedMs(row.ends_at)];
  if (isBooking(row)) {
    const booking = evidence.bookings?.get(source);
    const typed = typedInPlan(row); // digits that happen to be those of the instant in the text are still digits
    const named = (text: string | null | undefined, ms: number | null) => ms !== null && readTimeText(text)?.instantMs === ms;
    return { start: !typed.start && named(booking?.text, start), end: !typed.end && named(booking?.endText, end) };
  }
  const copy = row.source_type === "event" || row.source_type === "layover_session" ? evidence.copied?.get(source) : undefined;
  const unchanged = copy !== undefined && copy.startsAt === start && copy.endsAt === end;
  return { start: unchanged, end: unchanged };
}

/** Reads one start and end of a known kind. A meetup is always `written`. `came`: which of them came as exact times. */
export function itemTime(kind: TimeKind, row: PlanTimeRow, zones: TripZones, endKind: TimeKind = kind, journey = isJourney(row), came = { start: false, end: false }): ItemTime {
  const start = storedMs(row.starts_at);
  const end = storedMs(row.ends_at);
  const settled = kind === "moment" || kind === "written";
  const day = text(row.day_date)?.slice(0, 10) ?? null;
  const probe = start ?? end ?? (day ? Date.parse(`${day}T12:00:00Z`) : null);
  const zone = !settled ? null : probe === null ? zones.base : zoneFor(start === null && end === null ? "written" : kind, probe, zones);
  // Only what travels ends in another zone than it began. An evening ends where it began, also when it runs past the end
  // of its stage. After the last stage a journey is not known to be anywhere, unless it began on the trip's own clock.
  const endZone = end === null || endKind !== "moment" ? null
    : settled && !journey ? zone : zoneFor("moment", end, settled && zone !== zones.base ? { ...zones, base: null } : zones);

  const shown = (of: TimeKind, ms: number | null, on: string | null): string | null => {
    if (ms === null || of === "day") return null;
    return of !== "moment" ? digits(ms) : on ? digits(clockAt(on, ms)) : null;
  };
  const every: Clocks | null = journey ? null : new Set([zones.base, ...zones.stages.map((s) => s.zone)]);
  const bounds = (of: TimeKind, ms: number | null, on: string | null, exact: boolean): Bounds | null => {
    if (ms === null || of === "day" || of === "unsettled") return null;
    if (exact) return { earliest: ms, latest: ms };
    if (of === "written") return reach(ms, every, true);
    return on ? reach(clockAt(on, ms), every, true) : { earliest: ms - EARLIEST_SHIFT_MS - LATEST_SHIFT_MS, latest: ms + EARLIEST_SHIFT_MS + LATEST_SHIFT_MS };
  };

  const from = bounds(kind, start, zone, came.start);
  const to = bounds(endKind, end, endZone, came.end);
  const inverted = from !== null && to !== null && to.latest < from.earliest; // a move that named only a later start
  const shownStart = shown(kind, start, zone);
  const on = start === null ? null : (settled ? zone : zoneFor("written", start, zones)) ?? zones.base; // only to place it among the others
  return {
    kind, endKind: inverted ? "unsettled" : endKind, zone,
    day: day ?? (kind === "day" && start !== null ? digits(start) : shownStart)?.slice(0, 10) ?? null,
    shownStart, shownEnd: shown(endKind, end, endZone), start: from, end: inverted ? null : to,
    order: start === null || kind === "day" ? null : (on && kind !== "moment" ? momentIn(on, start) : null) ?? start,
    ...(journey ? { journey } : {}),
  };
}

/** The time of a plan item, on the row as stored. */
export function planItemTime(row: PlanTimeRow, evidence: PlanTimeEvidence, zones: TripZones): ItemTime {
  const kinds = planTimeKinds(row, evidence);
  const time = itemTime(kinds.start, row, zones, kinds.end, isJourney(row, evidence), cameExact(row, evidence));
  if (!isBooking(row) || !row.starts_at || kinds.start === "unsettled") return time;
  // The day stored with a booking was computed in trips.timezone or UTC, also for text without an offset: its hour names the day.
  const own = itemTime(kinds.start, { starts_at: row.starts_at }, zones).day;
  return own ? { ...time, day: own } : { ...time, dayGuessed: true };
}

/** When it ends, for a timer: only when the start is settled and the end is exact. */
export function endInstant(time: ItemTime): string | null {
  const at = time.start ? exactly(time.end) : null;
  return at === null || at === exactly(time.start) ? null : new Date(at).toISOString();
}

const iso = (ms: number | null | undefined): string | null => (ms == null ? null : new Date(ms).toISOString());

/** The moments by which a reader on the server may decide, null where nobody knows them. What a person sees stays the hour as stored. */
export function knownMoments(time: ItemTime): { startsAt: string | null; endsAt: string | null } {
  return { startsAt: iso(exactly(time.start)), endsAt: endInstant(time) };
}

/** The same for what one viewer is told: a withheld item has a moment only where its hour is sent as one. */
export function momentsTold(row: TimedRow & { location_withheld?: unknown }): { startsAt: string | null; endsAt: string | null } {
  return row.plan_time && comparesAsStored(row) ? knownMoments(row.plan_time) : { startsAt: null, endsAt: null };
}

/** The days that its start and its end stand on in the plan; none where the day of a booking was only guessed. */
export function daysOf({ ends_at, plan_time: t }: TimedRow): string[] {
  const end = t?.shownEnd ?? (t?.endKind === "day" && typeof ends_at === "string" ? ends_at : null);
  return t && !t.dayGuessed ? [t.day, end].flatMap((on) => (on ? [on.slice(0, 10)] : [])) : [];
}

/** Without an end an item counts as under way for its first hour, as a meeting point does on the map. */
const OPEN_END_MS = HOUR;

/** Until when it is known to be on, from its start: null when its start or its end is not exact, and for a journey that names no end. */
export function onUntil({ ends_at, plan_time: t }: TimedRow): number | null {
  const start = exactly(t?.start ?? null);
  if (start === null || (!ends_at && t?.journey)) return null;
  return ends_at ? exactly(t?.end ?? null) : start + OPEN_END_MS;
}

/** The ONE answer to "is it on now?": it has begun and is not over, both by exact times. */
export function isUnderWay(row: TimedRow, now: number): boolean {
  const [start, until] = [exactly(row.plan_time?.start ?? null), onUntil(row)];
  return start !== null && until !== null && start <= now && now < until;
}

/**
 * What begins next, by exact starts alone, before `until`. `sure`: no other item can begin before it, or before `until`
 * when nothing is found. An hour that nobody can place leaves that open, and then nobody may say that the time is free.
 */
export function upNext<T extends TimedRow>(rows: readonly T[], now: number, until: number): { next: T | null; startMs: number | null; sure: boolean } {
  const ahead = rows.map((row) => ({ row, at: exactly(row.plan_time?.start ?? null) })).filter(({ at }) => at !== null && at > now && at < until).sort((a, b) => a.at! - b.at!);
  const first = ahead[0] ?? null;
  const spread = EARLIEST_SHIFT_MS + LATEST_SHIFT_MS;
  const sure = rows.every(({ starts_at, plan_time: t }) => {
    const ms = t?.kind === "day" ? null : storedMs(starts_at);
    if (ms === null || exactly(t?.start ?? null) !== null) return true;
    const { earliest, latest } = t?.start ?? { earliest: ms - spread, latest: ms + spread };
    return latest <= now || earliest >= (first?.at ?? until);
  });
  return { next: first?.row ?? null, startMs: first?.at ?? null, sure };
}

/**
 * From when to when an item with an hour can begin, for a list that may not lose one because its hour is uncertain: one
 * moment when that is known exactly. `shown`: its place in the order of the shown hours. A date alone is any hour of that day.
 */
export function canBegin({ starts_at, plan_time: t }: TimedRow): (Bounds & { shown: number }) | null {
  const ms = storedMs(starts_at);
  if (ms === null) return null;
  if (!t) return { earliest: ms, latest: ms, shown: ms };
  if (t.kind === "day") return { earliest: ms - EARLIEST_SHIFT_MS, latest: ms + DAY + LATEST_SHIFT_MS, shown: ms };
  const spread = EARLIEST_SHIFT_MS + LATEST_SHIFT_MS;
  const { earliest, latest } = t.start ?? { earliest: ms - spread, latest: ms + spread };
  return { earliest, latest, shown: t.order ?? ms };
}

/** The next one of a list by the shown hours. Where none is ahead by these, the last of those that may still begin, since their hours are on clocks that nobody knows. */
export function nextShown<T extends TimedRow>(rows: readonly T[], now: number): T | null {
  const open = rows.map((row) => ({ row, at: canBegin(row) })).filter(({ at }) => at !== null && at.latest >= now).sort((a, b) => a.at!.shown - b.at!.shown);
  return (open.find(({ at }) => at!.shown >= now) ?? open[open.length - 1])?.row ?? null;
}

/**
 * The fields an answer carries about it. Of another member's withheld item only a moment says more than its digits:
 * every other kind is sent alike, since "only a date" or "its source is gone" would tell that it is a booking.
 */
export function timeFields(time: ItemTime, withheld: boolean): { timeKind: TimeKind; timeZone: string | null; effectiveDay: string | null; endInstant: string | null } {
  if (!withheld) return { timeKind: time.kind, timeZone: time.zone, effectiveDay: time.day, endInstant: endInstant(time) };
  const midnight = time.kind === "day" || time.shownStart?.endsWith("T00:00:00") === true;
  return { timeKind: time.kind === "moment" ? "moment" : midnight ? "day" : "unsettled", timeZone: time.kind === "moment" ? time.zone : null, effectiveDay: time.day, endInstant: null };
}

/**
 * May its stored hour be compared with others? Of a withheld item that goes by what the viewer is told: a warning
 * that is missing would say as much as the kind does.
 */
export function comparesAsStored(row: { plan_time?: ItemTime; location_withheld?: unknown }): boolean {
  const kind = row.plan_time && timeFields(row.plan_time, row.location_withheld === true).timeKind;
  return kind !== "unsettled" && kind !== "day";
}

/** `end`: null when none is given, or only a date. */
interface Span { start: number; end: number | null }
export interface TimedRow { starts_at?: unknown; ends_at?: unknown; plan_time?: ItemTime }

/** Its moments, or null when nobody knows them all. */
function knownSpan({ plan_time: t, ends_at }: TimedRow): Span | null {
  const [start, end] = [exactly(t?.start ?? null), exactly(t?.end ?? null)];
  return start === null || (end === null && ends_at && t?.endKind !== "day") ? null : { start, end };
}

/**
 * Two items on one scale, or null: then nothing is claimed about them. The moments where both are known, else the stored
 * digits of two of one kind. Of an end that nobody can place, as that of a journey, only the start counts: at that minute
 * the item is on.
 */
export function comparable(a: TimedRow, b: TimedRow): [Span, Span] | null {
  const known = [knownSpan(a), knownSpan(b)];
  if (known[0] && known[1]) return [known[0], known[1]];
  const written = ({ starts_at, ends_at, plan_time: t }: TimedRow): Span | null => {
    const start = t && t.kind !== "written" ? null : storedMs(starts_at);
    return start === null || (t && ends_at && t.endKind !== "written" && t.endKind !== "day") ? null : { start, end: t?.endKind === "day" ? null : t?.journey && ends_at ? start + 60_000 : storedMs(ends_at) };
  };
  const digit = [written(a), written(b)];
  if (digit[0] && digit[1]) return [digit[0], digit[1]];
  const begins = [a, b].map((r, i) => { const start = exactly(r.plan_time?.start ?? null); return known[i] ?? (start === null ? null : { start, end: start + 60_000 }); });
  return begins[0] && begins[1] ? [begins[0], begins[1]] : null;
}

/** Nobody is on the way for this long. What may be a journey and lasts so long is a hired car or a pass. */
const NO_JOURNEY_FROM = 2 * DAY;

/** Guests can go out during a stay, and a long rental or pass travels with them. */
export function onlyOnFirstDay({ category, plan_time: time }: TimedRow & { category?: unknown }): boolean {
  if (category === "accommodation") return true;
  if (!time?.journey) return false;
  const from = exactly(time.start), to = exactly(time.end);
  return from === null || to === null || to - from >= NO_JOURNEY_FROM;
}

/**
 * The days on which it can be in the way of another item: the one it is shown on, and those it runs into. A stay is
 * so only on its first: people sleep there and go out by day. So is a hired car, or a pass for some days: people have it
 * with them on their other plans. At most a month, whatever end somebody typed.
 */
export function daysInTheWay({ category, plan_time: t }: TimedRow & { category?: unknown }, first: string): string[] {
  const carried = onlyOnFirstDay({ category, plan_time: t });
  const last = carried || !t?.shownEnd ? first : t.shownEnd.slice(0, 10);
  const days = [first];
  for (let ms = Date.parse(`${first}T00:00:00Z`) + DAY; ms <= Date.parse(`${last}T00:00:00Z`) && days.length < 31; ms += DAY) days.push(digits(ms).slice(0, 10));
  return days;
}

interface OnScale { id: string; dayDate: string | null; startsAt: string; endsAt: string }

/** The items with a start and an end, for the search for overlaps, once for each day they can be in the way on: as `moments` where both are known, and as `digits` those of written hours, save for journeys, whose end is on another clock. A pair whose moments are both known goes by these alone. */
export function overlapScales(rows: ReadonlyArray<TimedRow & { id: string; category?: unknown }>): { moments: OnScale[]; digits: OnScale[] } {
  const as = (r: TimedRow & { id: string; category?: unknown }, start: number | null, end: number | null): OnScale[] =>
    start === null || end === null ? [] : (r.plan_time?.day ? daysInTheWay(r, r.plan_time.day) : [null]).map((dayDate) => ({ id: r.id, dayDate, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() }));
  return {
    moments: rows.flatMap((r) => as(r, exactly(r.plan_time?.start ?? null), exactly(r.plan_time?.end ?? null))),
    digits: rows.flatMap((r) => (r.plan_time?.kind === "written" && r.plan_time.endKind === "written" && !r.plan_time.journey ? as(r, storedMs(r.starts_at), storedMs(r.ends_at)) : [])),
  };
}

/** The order of a plan: by day, then by moment, then as the people sorted it. What has no day or no hour comes last. */
export function inPlanOrder<T extends { plan_time?: ItemTime; sort_order?: unknown }>(rows: readonly T[]): T[] {
  const last = (a: number | string | null | undefined, b: number | string | null | undefined): number =>
    a == null || b == null ? Number(a == null) - Number(b == null) : a < b ? -1 : a > b ? 1 : 0;
  return [...rows].sort((a, b) =>
    last(a.plan_time?.day, b.plan_time?.day) || last(a.plan_time?.order, b.plan_time?.order) || last(Number(a.sort_order ?? 0), Number(b.sort_order ?? 0)));
}
