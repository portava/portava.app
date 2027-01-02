/**
 * The I/O half of domain/trips/services/PlanItemTime.ts: reads the evidence for the kind and the zone, puts the answer
 * on the rows of a plan (`plan_time`), and applies the write rules of the plan routes.
 *
 * Every read binds its error. What could not be read is unknown: an unread zone is no zone, an unread booking or an
 * unread list of accepted moves leaves the rows it would decide unsettled. A table that does not exist holds nothing.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fixedCityTimezone, timezoneFromCoords } from "../../compass/CompassGraphEngine.js";
import {
  clockAt, datedZones, digits, endClocks, hourClocks, inPlanOrder, instantOn, isBooking, isJourney, momentIn, needsMoveEvidence, NO_ZONES, planItemTime, planTimeKind, planTimeKinds, readTimeText, shownAt, storedMs, usableZone,
  exactly, itemTime, typedInPlan, withTypedMark, type BookingEvidence, type Clocks, type ItemTime, type PlanTimeEvidence, type PlanTimeRow, type TimeKind, type TimeText, type TripZones,
} from "../../domain/trips/services/PlanItemTime.js";
import { isAbsentTableError } from "../../lib/absentTableError.js";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** PostgREST answers at most this many rows without saying that it cut the list. */
const PAGE = 1000;

/** The rows of a read; [] when the table does not exist, null when it could not be read in full. */
async function rowsOf(read: PromiseLike<{ data: unknown; error: unknown }>): Promise<Array<Record<string, any>> | null> {
  try {
    const { data, error } = await read;
    if (error) return isAbsentTableError(error) ? [] : null;
    const rows = Array.isArray(data) ? data : [];
    return rows.length < PAGE ? rows : null;
  } catch {
    return null;
  }
}

// ── Zones ────────────────────────────────────────────────────────────────────

/** Coordinates that name a place: (0, 0) is what a provider without a point sends. */
function zoneOfPlace(lat: unknown, lng: unknown, city: unknown): string | null {
  const point = typeof lat === "number" && typeof lng === "number" && !(lat === 0 && lng === 0);
  return usableZone(point ? timezoneFromCoords(lat, lng) : null) ?? fixedCityTimezone(typeof city === "string" ? city : null);
}

/**
 * The zones a trip is lived in: its stages, and for the hours outside them the trip's own zone, else that of its
 * destination (coordinates, then the fixed city list). A trip with further stops in another or an unknown zone is
 * not settled by its first destination. Null when the trip or its stages could not be read.
 */
export async function readTripZones(sc: SupabaseClient, tripId: string): Promise<TripZones | null> {
  const [trips, stageRows] = await Promise.all([
    rowsOf(sc.from("trips").select("timezone, destination_lat, destination_lng, destination_city").eq("id", tripId)),
    rowsOf(sc.from("trip_stages").select("timezone, starts_at, ends_at, state").eq("trip_id", tripId)),
  ]);
  if (!trips || !stageRows) return null;
  const trip = trips[0];
  let base = usableZone(trip?.timezone);
  if (!base && trip) {
    base = zoneOfPlace(trip.destination_lat, trip.destination_lng, trip.destination_city);
    if (base) {
      const stops = await rowsOf(sc.from("trip_destinations").select("lat, lng, city").eq("trip_id", tripId));
      if (!stops) return null;
      if (stops.some((s) => zoneOfPlace(s.lat, s.lng, s.city) !== base)) base = null;
    }
  }
  return {
    base,
    stages: stageRows.filter((s) => s.state !== "cancelled").map((s) => ({ zone: usableZone(s.timezone), from: storedMs(s.starts_at), to: storedMs(s.ends_at) })),
  };
}

// ── Evidence ─────────────────────────────────────────────────────────────────

function bookingEvidence(b: Record<string, any>): BookingEvidence {
  const pasted = (t: unknown): string | null => (typeof t === "string" && t.trim() ? t : null);
  const earlier = (t: unknown): number[] => (Array.isArray(t) ? t.filter((ms) => typeof ms === "number") : []);
  return {
    startsAt: storedMs(b.starts_at), endsAt: storedMs(b.ends_at), text: pasted(b.extraction?.startsAt), endText: pasted(b.extraction?.endsAt),
    earlierStarts: earlier(b.extraction?.earlierStarts), earlierEnds: earlier(b.extraction?.earlierEnds),
    earlierStartDays: earlier(b.extraction?.earlierStartDays), earlierEndDays: earlier(b.extraction?.earlierEndDays),
    lost: b.created_from === "paste" && !b.extraction, travels: [b.type, b.extraction?.type ?? b.type].some((type) => type !== "stay" && type !== "activity"), // the type can have been changed in the review
  };
}

/** The kinds of a booking's own start and end. */
const bookingKinds = (b: Record<string, any>) =>
  planTimeKinds({ source_type: "manual", source_id: b.id, starts_at: b.starts_at, ends_at: b.ends_at }, { bookings: new Map([[String(b.id).toLowerCase(), bookingEvidence(b)]]), moves: new Map() });

type EarlierTimes = Required<Pick<BookingEvidence, "earlierStarts" | "earlierEnds" | "earlierStartDays" | "earlierEndDays">>;

/**
 * What an import adds to its new extraction before it replaces this booking: the instants and the dates without an hour
 * that the booking held. The plan item keeps its time until the booking is reviewed, and without them nothing would say
 * that its hour is an instant, or that its midnight only stands for a date.
 */
export function earlierTimes(b: Record<string, any>): EarlierTimes {
  const e = bookingEvidence(b);
  const kinds = bookingKinds(b);
  const all = (before: readonly number[] = [], ...held: Array<number | null | false | undefined>) =>
    [...new Set([...before, ...held])].filter((ms) => typeof ms === "number");
  const [start, end] = [readTimeText(e.text), readTimeText(e.endText)];
  return {
    earlierStarts: all(e.earlierStarts, kinds.start === "moment" && e.startsAt, start?.instantMs),
    earlierEnds: all(e.earlierEnds, kinds.end === "moment" && e.endsAt, end?.instantMs),
    earlierStartDays: all(e.earlierStartDays, start?.dateOnly && start.digitsMs),
    earlierEndDays: all(e.earlierEndDays, end?.dateOnly && end.digitsMs),
  };
}

async function readBookings(sc: SupabaseClient, tripId: string, rows: readonly PlanTimeRow[]): Promise<Map<string, BookingEvidence> | null> {
  const ids = [...new Set(rows.filter((r) => r.source_type === "manual" && UUID.test(String(r.source_id))).map((r) => String(r.source_id).toLowerCase()))];
  if (ids.length === 0) return new Map();
  const found = await rowsOf(sc.from("trip_reservations").select("id, type, starts_at, ends_at, extraction, created_from").eq("trip_id", tripId).in("id", ids));
  return found && new Map(found.map((b) => [String(b.id).toLowerCase(), bookingEvidence(b)]));
}

type Moves = Pick<PlanTimeEvidence, "moves" | "moveEnds">;

async function readMoves(sc: SupabaseClient, tripId: string): Promise<Moves> {
  const accepted = await rowsOf(sc.from("trip_proposals").select("payload_json").eq("trip_id", tripId).eq("proposal_type", "move_plan").eq("status", "accepted"));
  if (!accepted) return { moves: null };
  const instants = (key: "starts_at" | "ends_at") => {
    const found = new Map<string, Set<number>>();
    for (const { payload_json: p } of accepted) {
      const at = readTimeText(p?.[key])?.instantMs ?? null; // without an offset it is a written hour like any other
      if (at === null || typeof p?.plan_id !== "string") continue;
      const id = p.plan_id.toLowerCase();
      found.set(id, (found.get(id) ?? new Set()).add(at));
    }
    return found;
  };
  return { moves: instants("starts_at"), moveEnds: instants("ends_at") };
}

async function readPlanTimeEvidence(sc: SupabaseClient, tripId: string, rows: readonly PlanTimeRow[]): Promise<PlanTimeEvidence> {
  const [bookings, copied] = await Promise.all([readBookings(sc, tripId, rows), readCopied(sc, rows)]);
  return { bookings, copied, ...(rows.some((r) => needsMoveEvidence(r, { bookings })) ? await readMoves(sc, tripId) : { moves: new Map() }) };
}

/** The times of the events or layovers that these rows were copied from. One that could not be read is missing: its copy is then judged like a typed hour. */
async function readCopied(sc: SupabaseClient, rows: readonly PlanTimeRow[]): Promise<PlanTimeEvidence["copied"]> {
  const ids = (source: string) => [...new Set(rows.filter((r) => r.source_type === source && UUID.test(String(r.source_id))).map((r) => String(r.source_id).toLowerCase()))];
  const [events, layovers] = [ids("event"), ids("layover_session")];
  const [held, stopovers] = await Promise.all([
    events.length ? rowsOf(sc.from("events").select("id, starts_at, ends_at").in("id", events)) : [],
    layovers.length ? rowsOf(sc.from("layover_sessions").select("id, arrival_time, departure_time").in("id", layovers)) : [],
  ]);
  return new Map([
    ...(held ?? []).map((e) => [String(e.id).toLowerCase(), { startsAt: storedMs(e.starts_at), endsAt: storedMs(e.ends_at) }] as const),
    ...(stopovers ?? []).map((l) => [String(l.id).toLowerCase(), { startsAt: storedMs(l.arrival_time), endsAt: storedMs(l.departure_time) }] as const),
  ]);
}

/** A plan row with what its times mean. `plan_time` never leaves the server as it is: timeFields makes the fields that are sent. */
export type TimedRow<T> = T & { plan_time: ItemTime };

/**
 * Reads the kind, zone, moment and day of these rows of ONE trip. Give it the rows as stored, with source_type,
 * source_id, day_date, starts_at and ends_at, BEFORE withholdPrivatePlanItems takes the source away.
 */
export async function withPlanTimes<T extends PlanTimeRow>(sc: SupabaseClient, tripId: string, rows: readonly T[]): Promise<Array<TimedRow<T>>> {
  if (rows.length === 0) return [];
  const [zones, evidence] = await Promise.all([readTripZones(sc, tripId), readPlanTimeEvidence(sc, tripId, rows)]);
  return rows.map((row) => {
    const time = planItemTime(row, evidence, zones ?? NO_ZONES);
    const settled = time.kind === "moment" || time.kind === "written";
    const unread = (settled ? zones === null : evidence.bookings === null && row.source_type === "manual" && Boolean(row.source_id))
      || (evidence.moves === null && (!settled || time.endKind === "unsettled") && needsMoveEvidence(row, evidence));
    return { ...row, plan_time: unread ? { ...time, unread } : time };
  });
}

/** Only what their times mean, by id. */
export async function planTimesById(sc: SupabaseClient, tripId: string, rows: ReadonlyArray<PlanTimeRow> | null): Promise<Map<string, ItemTime>> {
  return new Map((await withPlanTimes(sc, tripId, rows ?? [])).map((row) => [String(row.id), row.plan_time]));
}

/** Plan rows of several trips, with their trip_id. */
export async function withPlanTimesOfTrips<T extends PlanTimeRow & { trip_id?: unknown }>(sc: SupabaseClient, rows: readonly T[]): Promise<Array<TimedRow<T>>> {
  const trips = [...new Set(rows.map((r) => String(r.trip_id)))];
  return (await Promise.all(trips.map((id) => withPlanTimes(sc, id, rows.filter((r) => String(r.trip_id) === id))))).flat();
}

/** Bookings of one trip, read as the plan items made from them. Give the rows as stored, with type, extraction and created_from. */
export async function withBookingTimes<T extends Record<string, any>>(sc: SupabaseClient, tripId: string, bookings: readonly T[]): Promise<Array<TimedRow<T>>> {
  const zones = bookings.some((b) => b.starts_at || b.ends_at) ? await readTripZones(sc, tripId) : null;
  return bookings.map((b) => {
    const row = { id: b.id, source_type: "manual", source_id: b.id, starts_at: b.starts_at, ends_at: b.ends_at };
    const time = planItemTime(row, { bookings: new Map([[String(b.id).toLowerCase(), bookingEvidence(b)]]), moves: new Map() }, zones ?? NO_ZONES);
    return { ...b, plan_time: zones || !(b.starts_at || b.ends_at) ? time : { ...time, unread: true } };
  });
}

/**
 * What the database needs before it may take the times of this booking for a slot in the calendar: the moments they mean,
 * which are not always the stored values, since an hour can be kept as its digits. `store`: they are both known and still
 * have to be written. `missing`: a true sentence for the person. Null: not readable. What is not there the database refuses.
 */
export async function calendarMoments(sc: SupabaseClient, tripId: string, bookingId: string): Promise<{ store?: { starts_at: string; ends_at: string }; missing?: string } | null> {
  const found = await rowsOf(sc.from("trip_reservations").select("id, type, starts_at, ends_at, extraction, created_from").eq("trip_id", tripId).eq("id", bookingId));
  const [b] = found ? await withBookingTimes(sc, tripId, found) : [];
  if (!found || !b || !b.starts_at || !b.ends_at) return found && {};
  const time = b.plan_time;
  const [start, end] = [exactly(time.start), exactly(time.end)];
  if (start !== null && end !== null) return start === storedMs(b.starts_at) && end === storedMs(b.ends_at) ? {} : { store: { starts_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString() } };
  if (time.unread) return null;
  const which = start !== null ? "end" : end !== null ? "start" : "start and end";
  const why = time.journey ? "A journey can leave and arrive in different time zones, and nothing says which ones its hours are in."
    : [start === null && time.kind, end === null && time.endKind].includes("day") ? "It names a date without an hour."
    : [start === null && time.kind, end === null && time.endKind].includes("unsettled") ? "It was entered in a way that does not say which time zone it is in."
    : "We cannot tell which moment its hours are in the time zones of this trip. Check the trip's destination and the time zones of its stages.";
  return { missing: `We do not know the exact ${which} of this reservation, so its times cannot be used in the calendar. ${why} You can also paste a confirmation that gives each hour with its offset from UTC, such as 18:00 +09:00.${b.type === "stay" ? " Or mark it as lodging only." : ""}` };
}

/** When a booking begins, for a line of text: "10 May 2031, 17:00" as the plan shows it, only the date where it names no hour, and "UTC" after a moment in an unknown zone. Null: it has none, or could not be read. */
export async function bookingStartText(sc: SupabaseClient, tripId: string, bookingId: string): Promise<string | null> {
  const found = await rowsOf(sc.from("trip_reservations").select("id, type, starts_at, ends_at, extraction, created_from").eq("trip_id", tripId).eq("id", bookingId));
  const [b] = found ? await withBookingTimes(sc, tripId, found) : [];
  const [stored, shown] = [storedMs(b?.starts_at), storedMs(b?.plan_time.shownStart)];
  if (!b || stored === null) return null;
  const at = shown ?? stored;
  return `${dayText(at)}${b.plan_time.kind === "day" ? "" : `, ${digits(at).slice(11, 16)}${shown === null ? " UTC" : ""}`}`;
}

/** One row, as a write answered it. */
export async function withPlanTime<T extends Record<string, any>>(sc: SupabaseClient, tripId: string, row: T): Promise<T> {
  return row ? (await withPlanTimes(sc, tripId, [row]))[0] : row;
}

/** The rows of a plan with their times, in the order of the plan. */
export async function planInOrder<T extends PlanTimeRow>(sc: SupabaseClient, tripId: string, rows: readonly T[]): Promise<Array<TimedRow<T>>> {
  return inPlanOrder(await withPlanTimes(sc, tripId, rows));
}

/**
 * Bookings of one trip with `timeZone`, the zone in which the plan shows their start (null when nothing settles it), and
 * `tripZones`, by which the review form finds the zone of a new start: it can lie in another stage. When the zones could
 * not be read `tripZones` is null and `timeZone` is not sent: unread is not unknown. Give the rows as stored.
 */
export async function withBookingZones<T extends Record<string, any>>(sc: SupabaseClient, tripId: string, bookings: readonly T[]): Promise<Array<T & { timeZone?: string | null; tripZones?: TripZones | null }>> {
  if (bookings.length === 0) return [];
  const tripZones = await readTripZones(sc, tripId);
  if (!tripZones) return bookings.map((b) => ({ ...b, tripZones }));
  return bookings.map((b) => ({ ...b, timeZone: itemTime(bookingKinds(b).start === "moment" ? "moment" : "written", { starts_at: b.starts_at, ends_at: b.ends_at }, tripZones).zone, tripZones }));
}

interface ReviewRefusal { ok: false; code: "invalid_payload" | "conflict"; message: string }
/** No two clocks on earth are further apart. */
const FARTHEST_MS = 26 * 3_600_000;
const CHANGED: ReviewRefusal = { ok: false, code: "conflict", message: "The reservation changed. Review the latest version." };
interface Review { version: number; type?: string; startsAt: string | null; endsAt: string | null; written?: ReadonlyArray<"startsAt" | "endsAt">; exact?: ReadonlyArray<"startsAt" | "endsAt"> }

/**
 * A review whose `written` times stay the hours somebody wrote, because no clock of the trip is known or it is a journey.
 * `exact` ones were read in the zone the form named, in place of a time that came with its offset. The text of the booking
 * (`extraction`) then names them, which is what tells the plan that digits are no instant, or that an instant is exact:
 * write it with the times, never after them. When the rest of the review fails, the same form can be sent again: `kept`
 * says which version of the booking this makes of the one the form was opened on, and with which times. A form with others
 * is an outdated one. A journey can arrive at an earlier hour than it left, on another clock (at most 26 hours apart).
 */
export function reviewAsWritten<R extends Review>(b: Record<string, any>, sent: R | undefined): { ok: true; reviewed: R | undefined; extraction?: Record<string, unknown> } | ReviewRefusal {
  const kept = b.extraction?.kept;
  const times = sent && { startsAt: storedMs(sent.startsAt), endsAt: storedMs(sent.endsAt), written: [...(sent.written ?? [])].sort().join(), exact: [...(sent.exact ?? [])].sort().join() };
  const again = times && kept?.from === sent.version && kept.at === Number(b.version) && kept.startsAt === times.startsAt && kept.endsAt === times.endsAt && kept.written === times.written && (kept.exact ?? "") === times.exact;
  const reviewed = sent && { ...sent, version: again ? Number(kept.at) : sent.version };
  const early = times && times.startsAt !== null && times.endsAt !== null ? times.startsAt - times.endsAt : -1;
  if (!times || !reviewed || !(times.written || times.exact || early >= 0)) return { ok: true, reviewed };
  if (b.status === "cancelled" || Number(b.version) !== reviewed.version) return CHANGED;
  const extraction: Record<string, unknown> = { ...b.extraction, ...earlierTimes(b), kept: { from: sent!.version, at: reviewed.version + 1, ...times } };
  for (const field of reviewed.written ?? []) extraction[field] = reviewed[field] && digits(storedMs(reviewed[field])!);
  for (const field of reviewed.exact ?? []) if (reviewed[field] && readTimeText(extraction[field])?.instantMs != null) extraction[field] = new Date(storedMs(reviewed[field])!).toISOString();
  const kinds = bookingKinds({ ...b, starts_at: reviewed.startsAt, ends_at: reviewed.endsAt, extraction });
  const exact = { startsAt: reviewed.startsAt !== null && kinds.start === "moment", endsAt: reviewed.endsAt !== null && kinds.end === "moment" };
  const journey = bookingEvidence(b).travels || bookingEvidence({ ...b, type: reviewed.type ?? b.type }).travels;
  if (reviewed.written?.length && (!b.extraction || (journey ? reviewed.written.some((field) => exact[field]) : exact.startsAt || exact.endsAt))) {
    return { ok: false, code: "invalid_payload", message: "An hour cannot be kept as it was written beside an exact time. Nothing was saved. Put the times back as they were." };
  }
  if (early > (!journey || (exact.startsAt && exact.endsAt) ? -1 : FARTHEST_MS + (kinds.end === "day" ? 24 * 3_600_000 : 0))) {
    return { ok: false, code: "invalid_payload", message: "The end is not after the start. Nothing was saved. Check both times." };
  }
  return { ok: true, reviewed, ...(b.extraction ? { extraction } : {}) };
}

const dayText = (ms: number): string => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const END_LINE = /^(Arrival|End): .+, as the booking has it\.$/;

/**
 * What the plan item of this booking gets as its end and its notes. The table refuses an end that is stored before the
 * start, which two hours on two clocks can be: such an end stands in the notes, where it replaces the one of an earlier review.
 */
export function endForPlan(b: Record<string, any>, notes: string | null): { ends_at: string | null; notes: string | null } {
  const [start, end] = [storedMs(b.starts_at), storedMs(b.ends_at)];
  const apart = start !== null && end !== null && end < start;
  const lines = notes ? notes.split("\n") : [];
  if (!apart && !lines.some((line) => END_LINE.test(line))) return { ends_at: b.ends_at ?? null, notes };
  const kind = bookingKinds(b).end;
  const day = apart && dayText(end);
  const line = day && `${b.type === "flight" || b.type === "transport" ? "Arrival" : "End"}: ${day}${kind === "day" ? "" : `, ${digits(end!).slice(11, 16)}${kind === "moment" ? " UTC" : ""}`}, as the booking has it.`;
  return { ends_at: apart ? null : b.ends_at ?? null, notes: [...lines.filter((l) => !END_LINE.test(l)), ...(line ? [line] : [])].join("\n") || null }; // everything else is the person's own, blank lines too
}

// ── Writes ───────────────────────────────────────────────────────────────────

/**
 * Day, start and end as a plan route receives them: a missing key says nothing, null clears. `readIn`: the zone in which
 * the form said that it reads the hour, null when it could name none; an older app does not send it.
 */
export interface PlanTimePatch { dayDate?: string | null; startsAt?: string | null; endsAt?: string | null; readIn?: string | null }

export type PlanTimeWrite = { ok: true; patch: PlanTimePatch } | { ok: false; code: "invalid_payload" | "degraded_unavailable"; message: string };

const refuse = (message: string): PlanTimeWrite => ({ ok: false, code: "invalid_payload", message });
const NOT_READ: PlanTimeWrite = { ok: false, code: "degraded_unavailable", message: "We could not check how this plan's time is kept right now, so nothing was saved. Please try again shortly." };
const NO_ARRIVAL = "We cannot tell which time zone this ends in, so the end cannot be saved. Leave the end out.";
const NO_ZONE = "We do not know this trip's time zone at this hour, so it cannot be saved. Choose the trip's destination again under Edit trip, or give the trip a stage with its dates";
const SKIPPED = "The clocks are changed that day and skip this hour. Nothing was saved. Choose another hour.";
const BETWEEN = "One stage of the trip ends and another begins at this hour, so the plan would show another one. Nothing was saved. Choose another hour.";
/** Only a hand-made item becomes a written hour by being given its day. `clocks`: every one that the hour could be on. */
const noZone = (row: PlanTimeRow, zones: TripZones | null, clocks: Clocks = new Set()): PlanTimeWrite => refuse([...clocks].some((zone) => zone !== null) ? `We cannot tell which time zone the trip is in at this hour: it could be ${places(clocks)}. Nothing was saved. Choose another hour.`
  : zones?.base && clocks.has(null) ? "At this hour the trip is in a stage whose time zone we do not know. Nothing was saved. Choose an hour outside that stage."
  : zones?.base ? "We cannot tell which time zone the trip is in at this hour, so it cannot be saved. Choose another hour."
  : row.source_type === "manual" && !row.source_id ? `${NO_ZONE}, or set the day and the time together.` : `${NO_ZONE}.`);

/** "Tokyo time or London time". The app's lib/bookingTime.ts names them alike. */
function places(clocks: Clocks): string {
  const named = [...clocks].filter((zone) => zone !== null).map((zone) => `${zone.split("/").pop()!.replace(/_/g, " ")} time`);
  const all = clocks.has(null) ? [...named, "the time of a place whose time zone we do not know"] : named;
  return all.length > 1 ? `${all.slice(0, -1).join(", ")} or ${all[all.length - 1]}` : all.join("");
}

/** `mark`: only the mark that it was typed in the plan (typedInPlan) says that these digits are a written hour. */
type Typed = { ms: number; kind: TimeKind; mark?: true };

/**
 * What a create or a change stores, encoded for the kind the row will have AFTER the write: a written hour keeps its
 * digits and loses any offset; a moment keeps its offset, and without one (an older app) it is read where the trip is
 * then. If that could be on two clocks, or on one nobody knows, it is refused: no one of them is taken in silence. A stage
 * without dates is none of them (datedZones). An hour that the plan would show as another one is refused too.
 * An hour typed over that of a booking is stored as typed, with a mark that says so. Any other for which the row can carry
 * no evidence is stored as it was typed and stays unsettled. `resent`: by a form that sends the hour of the phone with
 * every save, also when nobody typed one: that gets no mark.
 */
class Encoder {
  private readonly zones: TripZones | null;
  /** The booking whose hour may be typed over with a mark; null: this row gets none. */
  private readonly booking: BookingEvidence | null;
  constructor(private readonly row: PlanTimeRow, private readonly evidence: PlanTimeEvidence, zones: TripZones | null, resent = false) {
    this.zones = zones && datedZones(zones);
    const booking = isBooking(row) ? evidence.bookings?.get(String(row.source_id).toLowerCase()) : undefined;
    this.booking = booking && !booking.lost && !resent ? booking : null;
  }

  /** The kinds of the row with these times, no mark on them but that of the start. A new hour is not one a proposal set, so an unread list of moves leaves nothing open here. */
  kinds(startMs: number | null, endMs: number | null = null, startTyped = false): { start: TimeKind; end: TimeKind } {
    const at = (ms: number | null) => (ms === null ? null : digits(ms));
    const start = at(startMs);
    return planTimeKinds({ ...this.row, starts_at: start && withTypedMark(start, { start: startTyped, end: false }), ends_at: at(endMs) }, { ...this.evidence, moves: this.evidence.moves ?? new Map() });
  }

  start(value: string): Typed | PlanTimeWrite {
    const t = readTimeText(value);
    if (!t) return refuse("The start is not a date and time we can read.");
    const typed = this.encode(t, (ms) => this.kinds(ms).start, hourClocks(t.digitsMs, this.zones ?? NO_ZONES), this.booking && this.own(t.digitsMs, iso(this.booking.startsAt), null));
    const shown = "ms" in typed && typed.kind === "moment" && t.instantMs === null ? shownAt(typed.ms, this.zones ?? NO_ZONES) : undefined;
    return shown === undefined || shown?.digitsMs === t.digitsMs ? typed : refuse(BETWEEN);
  }

  /** The booking's own exact start or end, when the plan shows it with these digits: then the plan is moved back to it, whatever other clock the digits could be on. */
  private own(digitsMs: number, start: string | null, end: string | null): number | null {
    const time = this.booking && planItemTime({ ...this.row, starts_at: start, ends_at: end }, { ...this.evidence, moves: this.evidence.moves ?? new Map() }, this.zones ?? NO_ZONES);
    if (!time || (end ? time.endKind : time.kind) !== "moment" || storedMs(end ? time.shownEnd : time.shownStart) !== digitsMs) return null;
    return storedMs(end ?? start);
  }

  /** Did the form name another zone than the one this hour is now read in, or none? Then the person has not seen what is saved. */
  misread(value: string, typed: Typed, readIn: string | null | undefined): PlanTimeWrite | null {
    const t = readTimeText(value);
    const zone = shownAt(typed.ms, this.zones ?? NO_ZONES)?.zone;
    if (isBooking(this.row) || readIn === undefined || typed.kind !== "moment" || !t || t.instantMs !== null || !zone) return null;
    const named = usableZone(readIn);
    return named && momentIn(named, t.digitsMs) === typed.ms ? null
      : refuse(`This hour is now read in ${zone.replace(/_/g, " ")}, which the form did not say. Nothing was saved. Close this plan, open it again and check the hour.`);
  }

  /** The end beside a start of that kind; `startTyped`: only its mark says so. */
  end(value: string, kind: TimeKind, startMs: number | null, startTyped = false): Typed | PlanTimeWrite {
    const t = readTimeText(value);
    if (!t) return refuse("The end is not a date and time we can read.");
    const clocks = isJourney(this.row, this.evidence) ? null : endClocks(kind, startMs, t.digitsMs, this.zones ?? NO_ZONES);
    const begin = startMs === null ? null : withTypedMark(stored(startMs, kind), { start: startTyped, end: false });
    const own = this.booking?.endsAt == null ? null : this.own(t.digitsMs, begin, iso(this.booking.endsAt));
    const typed = this.encode(t, (ms) => this.kinds(startMs, ms, startTyped).end, clocks, own, startMs === null || kind !== "unsettled");
    if (!("ms" in typed) || startMs === null || typed.ms >= startMs) return typed;
    // The database compares the stored values, and digits beside an instant can lie before it though the end is later.
    return refuse(typed.kind === kind ? "The end is before the start." : "This end cannot be kept beside the start this plan has. Set another start first.");
  }

  /** The instant of an hour without an offset; null when nothing settles it. */
  instantOf(digitsMs: number): number | null {
    return instantOn(digitsMs, hourClocks(digitsMs, this.zones ?? NO_ZONES));
  }

  /** `clocks`: every one the hour could be on; null for the end of a journey of which nobody knows where it arrives. `own`: see there. `settles`: false for an end beside a start that nothing settles. */
  private encode(t: TimeText, kindAt: (ms: number) => TimeKind, clocks: Clocks | null, own: number | null, settles = true): Typed | PlanTimeWrite {
    const typed = kindAt(t.digitsMs);
    // Midnight that somebody typed over a date without an hour. One with an offset is that date, as it is stored.
    if (typed === "day" && this.booking && settles && !t.dateOnly && t.instantMs === null) return { ms: t.digitsMs, kind: "written", mark: true };
    if (typed === "written" || typed === "day") return { ms: t.digitsMs, kind: typed };
    const at = t.instantMs ?? own ?? instantOn(t.digitsMs, clocks);
    if (t.instantMs === null && own === null && at !== null && typed === "moment" && ![...(clocks ?? [])].some((zone) => zone && clockAt(zone, at) === t.digitsMs)) return refuse(SKIPPED);
    if (typeof at === "number" && kindAt(at) === "moment") return { ms: at, kind: "moment" };
    if (this.booking && settles && (typeof at === "number" || this.zones)) return { ms: t.digitsMs, kind: "written", mark: true };
    // The digits are those of an instant the row is known by, so they would be read as it, and the instant would be read as digits.
    if (typeof at === "number" && typed === "moment") return refuse("This exact time cannot be kept for this plan. Choose another minute.");
    if (typeof at !== "number" && !this.zones && (typed === "moment" || this.row.source_type === "manual")) return NOT_READ; // it may be the hour the item has
    return typed === "moment" ? (clocks ? noZone(this.row, this.zones, clocks) : refuse(NO_ARRIVAL)) : { ms: t.digitsMs, kind: typed };
  }
}

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
const stored = (ms: number, kind: TimeKind): string => (kind === "moment" ? new Date(ms).toISOString() : digits(ms));

async function encoderFor(sc: SupabaseClient, tripId: string, row: PlanTimeRow, resent = false): Promise<{ encoder: Encoder; evidence: PlanTimeEvidence; zones: TripZones | null } | null> {
  const [zones, evidence] = await Promise.all([readTripZones(sc, tripId), readPlanTimeEvidence(sc, tripId, [row])]);
  return row.source_type === "manual" && row.source_id && !evidence.bookings ? null : { encoder: new Encoder(row, evidence, zones, resent), evidence, zones };
}

/** The times of a new plan item. */
export async function planTimesForCreate(sc: SupabaseClient, tripId: string, item: PlanTimePatch & { sourceType: string; sourceId?: string | null; category?: string | null }): Promise<PlanTimeWrite> {
  const patch: PlanTimePatch = {};
  if (item.startsAt == null && item.endsAt == null) return { ok: true, patch };
  const tools = await encoderFor(sc, tripId, { source_type: item.sourceType, source_id: item.sourceId ?? null, category: item.category ?? null, day_date: item.dayDate ?? null, starts_at: null });
  if (!tools) return NOT_READ;
  const start = item.startsAt == null ? null : tools.encoder.start(item.startsAt);
  if (start && !("ms" in start)) return start;
  const end = item.endsAt == null ? null : tools.encoder.end(item.endsAt, start?.kind ?? tools.encoder.kinds(null).start, start?.ms ?? null, start?.mark);
  if (end && !("ms" in end)) return end;
  if (start) patch.startsAt = stored(start.ms, start.kind);
  if (end) patch.endsAt = stored(end.ms, end.kind);
  return { ok: true, patch: marked(patch, start?.ms ?? null, end?.ms ?? null, { start: start?.mark === true, end: end?.mark === true }) };
}

/** The unsettled hour that the row has, sent again: that says nothing new of how it came to be. */
const sameAgain = (typed: Typed, held: number | null, is: TimeKind): boolean => typed.ms === held && is === "unsettled" && typed.kind !== "moment";

/** Puts the mark for what was typed on the times that are written. An end at the very minute of the start gets none: the start would then lie after it, which the table refuses. */
function marked(patch: PlanTimePatch, start: number | null, end: number | null, typed: { start: boolean; end: boolean }): PlanTimePatch {
  const at = start !== null ? "startsAt" : "endsAt";
  return typeof patch[at] === "string" && !(start !== null && end !== null && end <= start) ? { ...patch, [at]: withTypedMark(patch[at]!, { start: typed.start, end: typed.end && end !== null }) } : patch;
}

/**
 * The times a change of a plan item stores. `patch` holds exactly the time keys that are to be written, which can be
 * fewer than were sent (an older app's form erases the hour of an item without a day on every save) or more: the end
 * goes with the start, and a day given or taken away can change what the stored hour means. `client` reads the item as
 * the route does, `sc` the evidence.
 */
export async function planTimesForChange(client: SupabaseClient, sc: SupabaseClient, tripId: string, itemId: string, sent: PlanTimePatch): Promise<PlanTimeWrite> {
  const patch: PlanTimePatch = {};
  if (sent.dayDate !== undefined) patch.dayDate = sent.dayDate;
  if (sent.startsAt !== undefined) patch.startsAt = sent.startsAt;
  if (sent.endsAt !== undefined) patch.endsAt = sent.endsAt;
  if (Object.keys(patch).length === 0) return { ok: true, patch };
  if (typeof patch.dayDate === "string" && storedMs(patch.dayDate) === null) return refuse("The day is not a date we can read.");

  const { data: row, error } = await client.from("trip_plan_items").select("id, source_type, source_id, category, day_date, starts_at, ends_at").eq("id", itemId).eq("trip_id", tripId).maybeSingle();
  if (error || !row) return NOT_READ;
  const start = storedMs(row.starts_at);
  const end = storedMs(row.ends_at);

  // The older form sends both as null whenever the item has no day, whatever was edited. Today's sends endsAt too when the time is really cleared.
  if (patch.dayDate === null && patch.startsAt === null && patch.endsAt === undefined && start !== null && !row.day_date) return { ok: true, patch: {} };

  // An end without a start is a date of its own, the last day of a stay: it goes only with its day, or when it lies before the new one.
  if (start === null && patch.startsAt == null && typeof patch.endsAt !== "string") {
    const newDay = patch.dayDate !== undefined && patch.dayDate !== row.day_date;
    const lost = newDay && end !== null && (!patch.dayDate || end < storedMs(patch.dayDate)!);
    return { ok: true, patch: lost ? { ...patch, endsAt: null } : patch };
  }

  if (patch.startsAt === null) return { ok: true, patch: patch.endsAt === undefined && end !== null ? { ...patch, endsAt: null } : patch };

  const dayDate = patch.dayDate === undefined ? row.day_date : patch.dayDate;
  // An older app sends its whole form with every save, and in it the hour that the phone showed: nobody need have typed it.
  const resent = ["title", "category", "status", "lockType"].every((key) => (sent as Record<string, unknown>)[key] !== undefined);
  const tools = await encoderFor(sc, tripId, { ...row, day_date: dayDate }, resent);
  if (!tools) return NOT_READ;
  const { encoder, evidence, zones } = tools;
  // A new day or none can change what the stored hour means, and an accepted move is part of that.
  if (start !== null && patch.startsAt === undefined && patch.dayDate !== undefined && !evidence.moves) return NOT_READ;
  const now = planItemTime(row, evidence, zones ?? NO_ZONES);

  let kind = planTimeKind({ ...row, day_date: dayDate }, evidence);
  let startMs = start;
  const typedOver = typedInPlan(row);
  if (typeof patch.startsAt === "string") {
    // The older form sends the stored day and its phone's hour of a moment with every save, and the two can belong to
    // different dates: only the hour is compared. If it is the one the item shows, the time stays. So it does where the
    // item shows none and no zone can read the hour, for the rest of the save still counts; a request about nothing but
    // the time is refused below, and so is an hour that no clock on earth shows then (zones differ by quarters of an hour).
    const hour = readTimeText(patch.startsAt);
    const besides = sent.readIn === undefined && Object.entries(sent).some(([key, value]) => value !== undefined && key !== "dayDate" && key !== "startsAt" && key !== "endsAt");
    if (now.kind === "moment" && zones && start !== null && hour && hour.instantMs === null && besides && patch.endsAt === undefined && dayDate === row.day_date) {
      const shown = storedMs(now.shownStart);
      const same = shown !== null && (hour.digitsMs - shown) % 86_400_000 === 0;
      if (same || (shown === null && encoder.instantOf(hour.digitsMs) === null && (hour.digitsMs - start) % 900_000 === 0)) return { ok: true, patch: {} };
    }
    const typed = encoder.start(patch.startsAt);
    if (!("ms" in typed)) return typed;
    const misread = encoder.misread(patch.startsAt, typed, sent.readIn);
    if (misread) return misread;
    if (!sameAgain(typed, start, now.kind)) { kind = typed.kind; typedOver.start = typed.mark === true; }
    startMs = typed.ms;
  } else if (patch.dayDate === null) {
    // A hand-written hour without a day would be read as a moment.
    if (start !== null && (now.kind === "written" || now.kind === "day")) return { ok: true, patch: { ...patch, startsAt: null, endsAt: null } };
  } else if (patch.dayDate !== undefined && start !== null) {
    const from = now.day && storedMs(now.day);
    const to = storedMs(patch.dayDate)!;
    if (now.kind === "day") { // the date was all there was; the end is another one, which nobody touched
      patch.startsAt = startMs = null;
      if (patch.endsAt === undefined && end !== null && end < to) patch.endsAt = null;
    } else if (now.kind === "moment" && kind === "written") { // an accepted add_plan proposal that is given its day
      if (!zones) return NOT_READ;
      if (!now.shownStart) return noZone(row, zones);
      startMs = to + storedMs(now.shownStart)! % 86_400_000;
    } else if (now.kind !== "unsettled" && isBooking(row) && now.shownStart) { // its hour names its day, so the hour goes along
      if (from !== to) {
        const typed = encoder.start(digits(to + storedMs(now.shownStart)! % 86_400_000));
        if (!("ms" in typed)) return typed;
        startMs = typed.ms;
        kind = typed.kind;
        typedOver.start = typed.mark === true;
      }
    } else if (now.kind === "written" && typeof from === "number") {
      startMs = start + (to - from);
    }
  }

  if (startMs !== null && (typeof patch.startsAt === "string" || startMs !== start)) patch.startsAt = stored(startMs, kind);
  let endMs = end;
  if (typeof patch.endsAt === "string") {
    const typed = encoder.end(patch.endsAt, kind, startMs, typedOver.start);
    if (!("ms" in typed)) return typed;
    patch.endsAt = stored(typed.ms, typed.kind);
    if (!sameAgain(typed, end, now.endKind)) typedOver.end = typed.mark === true;
    endMs = typed.ms;
  } else if (patch.endsAt === undefined && patch.startsAt !== undefined && end !== null && startMs !== null && (startMs !== start || kind !== now.kind)) {
    // The end moves as far as the start does, both by the hours the plan shows: a flight can arrive on another clock than it
    // left on. An end that shows no hour is dropped, for nobody could move it. A date, or an end without a start, stays if it can.
    const [from, to] = [storedMs(now.shownStart), kind === "moment" ? shownAt(startMs, zones ?? NO_ZONES)?.digitsMs ?? null : startMs];
    patch.endsAt = null;
    if (start === null || now.kind === "day" || now.endKind === "day") {
      if (end >= startMs) patch.endsAt = stored(end, now.endKind === "day" ? "day" : kind);
    } else if (now.shownEnd && from !== null && to !== null) {
      const typed = encoder.end(digits(storedMs(now.shownEnd)! + to - from), kind, startMs, typedOver.start);
      // One that nobody could place before is placed by no move: it stays so, or goes where its new digits would be read as something else.
      const placed = now.endKind !== "unsettled" || !isBooking(row);
      if ("ms" in typed && (placed || typed.mark || typed.kind === "unsettled")) {
        patch.endsAt = stored(typed.ms, typed.kind);
        typedOver.end = placed && typed.mark === true;
      } else if (typed === NOT_READ) return typed;
    }
    endMs = storedMs(patch.endsAt);
  }
  if (patch.endsAt === null) [endMs, typedOver.end] = [null, false];
  // The mark for both stands at the start, so that is written again also when only the end was typed or cleared.
  const was = typedInPlan(row);
  if (startMs !== null && patch.startsAt === undefined && (was.start !== typedOver.start || was.end !== typedOver.end)) patch.startsAt = stored(startMs, kind);
  return { ok: true, patch: marked(patch, startMs, endMs, typedOver) };
}

/**
 * The times of an item that Autopilot moves by so many minutes. A booking is known by the very time it holds, and so is an
 * item that an accepted proposal moved: where the plan would read the new value as another kind than the old one, the hour
 * that it would show is written as if somebody had typed it there, and the end goes along. An hour that stood on the day of
 * its item takes the day with it past midnight. An item without a day gets none: it would then be read as typed by hand.
 */
export async function planTimesForShift(sc: SupabaseClient, tripId: string, itemId: string, minutes: number): Promise<PlanTimeWrite> {
  const { data: row, error } = await sc.from("trip_plan_items").select("id, source_type, source_id, category, day_date, starts_at, ends_at").eq("id", itemId).eq("trip_id", tripId).maybeSingle();
  if (error || !row) return NOT_READ;
  const later = (value: unknown): string | null => { const ms = storedMs(value); return ms === null || !Number.isFinite(minutes) ? null : new Date(ms + minutes * 60_000).toISOString(); };
  const [startsAt, endsAt] = [later(row.starts_at), later(row.ends_at)];
  const tools = startsAt === null ? null : await encoderFor(sc, tripId, row);
  if (startsAt === null || !tools?.evidence.moves) return NOT_READ;
  const zones = tools.zones ?? NO_ZONES;
  const now = planItemTime(row, tools.evidence, zones);
  if (now.kind === "moment" && !tools.zones) return NOT_READ; // nobody can tell whether it passes midnight
  const moved = planTimeKinds({ ...row, starts_at: startsAt, ends_at: endsAt }, tools.evidence);
  const same = moved.start === now.kind && moved.end === now.endKind;
  const shown = now.kind === "moment" ? shownAt(storedMs(startsAt)!, zones)?.digitsMs ?? null : storedMs(startsAt);
  if (shown === null && !same) return noZone(row, zones);
  const day = row.day_date && shown !== null && now.day !== null && now.shownStart?.slice(0, 10) === now.day ? digits(shown).slice(0, 10) : now.day;
  const dayDate = day === now.day ? {} : { dayDate: day };
  return same ? { ok: true, patch: { startsAt, ...(endsAt && { endsAt }), ...dayDate } } : planTimesForChange(sc, sc, tripId, itemId, { startsAt: digits(shown!), ...dayDate });
}

// ── The zones of a page of trips ─────────────────────────────────────────────

const TRIPS_PER_READ = 100;

/** Their rows, a part of the ids at a time; null when one part could not be read in full. */
async function rowsOfTrips(ids: readonly string[], read: (some: string[]) => PromiseLike<{ data: unknown; error: unknown }>): Promise<Array<Record<string, any>> | null> {
  const parts: Array<Promise<Array<Record<string, any>> | null>> = [];
  for (let i = 0; i < ids.length; i += TRIPS_PER_READ) parts.push(rowsOf(read(ids.slice(i, i + TRIPS_PER_READ))));
  const found = await Promise.all(parts);
  return found.includes(null) ? null : (found as Array<Array<Record<string, any>>>).flat();
}

/**
 * The zone of each of these trips outside its stages, by the rule of readTripZones; null where nothing settles it. The
 * rows need id, timezone and destination_lat, _lng and _city. One read, and only when a trip names no zone itself.
 */
export async function baseZonesOf(sc: SupabaseClient, trips: ReadonlyArray<Record<string, any>>): Promise<Map<string, string | null>> {
  const own = new Map(trips.map((t) => [String(t.id), usableZone(t.timezone)]));
  const there = new Map(trips.flatMap((t) => {
    const zone = own.get(String(t.id)) ? null : zoneOfPlace(t.destination_lat, t.destination_lng, t.destination_city);
    return zone ? [[String(t.id), zone] as const] : [];
  }));
  if (there.size === 0) return own;
  const stops = await rowsOfTrips([...there.keys()], (some) => sc.from("trip_destinations").select("trip_id, lat, lng, city").in("trip_id", some));
  if (!stops) return own;
  for (const s of stops) if (zoneOfPlace(s.lat, s.lng, s.city) !== there.get(String(s.trip_id))) there.delete(String(s.trip_id));
  return new Map([...own, ...there]);
}

/** readTripZones for many trips, each table read once for all of them. A trip that is not in the answer could not be read. */
export async function readZonesOfTrips(sc: SupabaseClient, tripIds: readonly string[]): Promise<Map<string, TripZones>> {
  const ids = [...new Set(tripIds)];
  const [trips, stages] = await Promise.all([
    rowsOfTrips(ids, (some) => sc.from("trips").select("id, timezone, destination_lat, destination_lng, destination_city").in("id", some)),
    rowsOfTrips(ids, (some) => sc.from("trip_stages").select("trip_id, timezone, starts_at, ends_at, state").in("trip_id", some)),
  ]);
  if (!trips || !stages) return new Map();
  const zones = new Map<string, TripZones>([...await baseZonesOf(sc, trips)].map(([id, base]) => [id, { base, stages: [] }]));
  for (const s of stages) {
    if (s.state !== "cancelled") zones.get(String(s.trip_id))?.stages.push({ zone: usableZone(s.timezone), from: storedMs(s.starts_at), to: storedMs(s.ends_at) });
  }
  return zones;
}
