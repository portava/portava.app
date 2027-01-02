/**
 * Which session a person is in now, for everything that keeps them safe.
 *
 * Until 2026-12-23 the list the Buddy's Safety Tools look in (GET
 * /rent-a-buddy/me/requests) left out running sessions. The emergency alert was
 * then not sent, or it named a meeting of next week and another traveller.
 *
 * THE RULE. The app has the same one (travel-buddy-standalone
 * src/services/rentABuddySafetyBooking.ts), and
 * test/rentBuddySafetyBookingContract.test.ts compares the two over every status,
 * time and pair of bookings. "Now" is a matter of time, not only of status. From
 * the most to the least plausible:
 *   running  it was really started and has no real end, also when it is disputed or
 *            its cash was flagged since; and its length (added time is part of it)
 *            plus 4 hours has not passed since the start. IN TIME it is only while it
 *            is in progress and neither its length nor its booked time is over;
 *   now      it was accepted, nobody pressed Start, and its booked time contains now;
 *            also when a no-show was reported and has become a dispute since;
 *   ended    it ended less than 30 minutes ago. Without a stored end it ended at its
 *            last change, and never later than its length after the start: a decision
 *            of today does not make yesterday's session one that has just ended. Nor does
 *            End pressed more than 4 hours after that: it ended at its length then;
 *            — these three are the MEETINGS OF NOW —
 *   near     it was accepted, not started, and it begins within 2 hours, or its
 *            booked time ended less than 4 hours ago;
 *   today    it ended less than 24 hours ago;
 *   open     it was started and never closed, and all that time has passed: an old
 *            session, and named as that;
 *   cancelled  it had been accepted, was cancelled less than 4 hours ago, and its booked
 *            time contains now: the two can be together all the same. It is never named
 *            by itself, only noted and offered;
 *   next     it was accepted and begins later. Nobody has met yet, so an alert never
 *            names it by itself.
 * Everything else is nothing: not accepted, cancelled for longer, declined, expired, never
 * started on an earlier day, over for long. Of two in one place, the one started or
 * ended last, or the one nearest to its booked time, or the earliest one.
 * It is CERTAIN only when nothing else is plausible: exactly one meeting of now is
 * there, and, unless that one is running in time, no other is near or cancelled, and
 * none ended after that one was to be over.
 *
 * AN ALERT (`placeAlert`). One that a person CHOSE is stored about their booking,
 * whatever its status; the meetings of now are only noted beside it. One that the app
 * GUESSED gives way to the meeting of now. A booking that could not be read is noted
 * as not verified, and is looked at again before anybody is told. One that is not
 * theirs is left out without a word.
 *
 * WHEN A BOOKING BEGINS. Its own stored instant; else its date and hour in its own
 * zone, in that of its city, or on the clock of the phone that asks. When none is
 * known the start lies somewhere within a day: then the booking is never "now", and
 * the earliest one that is not surely over is the nearest.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { cityTimezone } from "../compass/CompassGraphEngine.js";
import { localToUtcMs } from "../services/payments/bookingPayments/serviceStart.js";
import { MOST_NOTED } from "./adminOwnCases.js";
import { UnreadableError, within } from "./boundedReads.js";
import { isMissingColumnError } from "./capability/schemaCapability.js";
import { parseTzOffsetParam } from "./localTime.js";
import { nameVisibilitySet, presentedName, resolveHandle } from "./publicIdentity.js"; import { storable } from "./rentBuddyDistress.js";
import { ACCEPTED_STATUSES, UPCOMING_STATUSES, isOneOf } from "./rentBuddyBookingStatus.js";

const OVER = ["completed_pending_traveler_confirmation", "completed"] as const;
/** Took place and is over, or is being decided. The two people can still be together: "disputed" is also what an unpaid balance makes of a running session. */
const ENDED_STATUSES = [...OVER, "disputed"] as const;
const CANCELLED = ["cancelled", "cancelled_by_traveler", "cancelled_by_buddy"] as const;
/** `disputed` only without a start and an end: a no-show report that nobody answered (rentBuddyRequestSweeper.ts). */
const WAITING = [...ACCEPTED_STATUSES, "no_show_pending", "disputed"] as const;
/** Not over, whatever its date: these are always in the Buddy's list. */
const OPEN_STATUSES = [...UPCOMING_STATUSES, "in_progress", "no_show_pending"] as const;
const HOUR = 3_600_000;
const JUST_ENDED_MS = HOUR / 2, TODAY_MS = 24 * HOUR, BEFORE_START_MS = 2 * HOUR, MARGIN_MS = 4 * HOUR;
/** An ended session is read when it started within this time. */
const STARTED_WITHIN_MS = 48 * HOUR;
/** An alert waits this long at most for everything that is read before it is stored. */
const LOOK_UP_MS = 1_500;
/** The app waits about as long for the whole list when somebody presses Emergency. */
const NAMES_MS = 700;

type Row = Record<string, any>;
type Log = { error?: (why: object, message: string) => void } | undefined;
const PLACES = ["running", "now", "ended", "near", "today", "open", "cancelled", "next"] as const;
export type Place = (typeof PLACES)[number];
/** `inTime`: running, in progress, and its booked time is not over. `over`: when a running one was to be over, and when one of today ended. */
interface Placed { row: Row; kind: Place; inTime: boolean; over: number }
/** A booking that an alert names can have no place in the rule. */
type Named = Pick<Placed, "row"> & Partial<Placed>;
const sinceStart = (nowMs: number) => new Date(nowMs - STARTED_WITHIN_MS).toISOString();
const sinceCancelled = (nowMs: number) => new Date(nowMs - MARGIN_MS).toISOString();
/** What nobody started is read by its booked day. */
const day = (nowMs: number, days: number) => new Date(nowMs + days * 24 * HOUR).toISOString().slice(0, 10);
const neverStarted = (query: any, nowMs: number) => query.eq("status", "disputed").is("started_at", null).gte("booking_date", day(nowMs, -3)).lte("booking_date", day(nowMs, 2));
const ms = (at: unknown) => Date.parse(String(at ?? ""));
const lengthOf = (b: Row) => (Number(b.duration_h) || 0) * HOUR;
/** The first of two times that are known; NaN when neither is. */
const earlier = (a: number, b: number) => (Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.min(a, b));
/** When a session ended, as the rule has it. NaN: not known. */
function endOf(b: Row): number {
  const planned = ms(b.started_at) + lengthOf(b), pressed = ms(b.completed_at);
  if (!b.completed_at) return isOneOf(OVER, b.status) ? earlier(ms(b.updated_at), planned) : NaN;
  return pressed > planned + MARGIN_MS ? planned : pressed;
}

/** The booked start: the earliest and the latest it can be. `offset`: minutes the phone's clock is ahead of UTC. */
function startOf(b: Row, offset: number | null): { from: number; to: number; known: boolean } {
  if (b.rab_starts_at) return { from: ms(b.rab_starts_at), to: ms(b.rab_starts_at), known: true };
  const local = ms(`${b.booking_date}T${String(b.start_time ?? "00:00").slice(0, 5)}:00Z`), any = b.start_time ? 0 : 24 * HOUR;
  const zone: string | null = b.rab_zone || cityTimezone(b.city);
  const at = zone && !Number.isNaN(local) ? localToUtcMs(local, zone) : null, from = at ?? (offset === null ? null : local - offset * 60_000);
  return from === null ? { from: local - 14 * HOUR, to: local + 12 * HOUR + any, known: false } : { from, to: from + any, known: at !== null && !any };
}

/** The place in the rule, and the order inside it: the smallest number first. */
function placeOf(b: Row, start: { from: number; to: number }, now: number): [Place, number] | null {
  const length = lengthOf(b), started = ms(b.started_at), ended = endOf(b);
  const over = (end: number): [Place, number] | null => (now - end < JUST_ENDED_MS ? ["ended", -end] : now - end < TODAY_MS ? ["today", -end] : null);
  if (isOneOf(OVER, b.status) || (b.status === "disputed" && !Number.isNaN(ended))) return over(ended);
  // Reported as a no-show after it was started: like a dispute without an end.
  if (b.status === "in_progress" || (isOneOf(["disputed", "no_show_pending"], b.status) && !Number.isNaN(started))) {
    const began = Number.isNaN(started) ? start.to : started, end = began + length;
    if (now < end + MARGIN_MS) return ["running", -began];
    return b.status === "in_progress" ? ["open", -began || 0] : now - end < TODAY_MS ? ["today", -end] : null;
  }
  const inBookedTime = now >= start.to && now < start.from + length;
  if (isOneOf(CANCELLED, b.status)) return b.confirmed_at && now - ms(b.cancelled_at) < MARGIN_MS && inBookedTime ? ["cancelled", -start.to] : null;
  if (!isOneOf(WAITING, b.status) || Number.isNaN(start.from)) return null;
  if (inBookedTime) return ["now", -start.to];
  if (now > start.from - BEFORE_START_MS && now < start.to + length + MARGIN_MS) return ["near", Math.max(0, start.from - now, now - start.to - length)];
  return start.from > now ? ["next", start.from] : null;
}
/** A running session was to be over at the end of its length or of its booked time. Past that it no longer pushes another meeting aside. */
const dueAt = (b: Row, start: { to: number }): number => Math.min(b.started_at ? ms(b.started_at) : start.to, start.to) + lengthOf(b);

/** Every booking that has a place, the most plausible first. */
function rankBookings(rows: Row[], nowMs: number, offset: number | null = null): Placed[] {
  return rows.flatMap((row) => {
    const start = startOf(row, offset), place = placeOf(row, start, nowMs);
    if (!place) return [];
    const [kind, order] = place, due = dueAt(row, start);
    return [{ row, kind, order, from: start.from || 0, inTime: kind === "running" && row.status === "in_progress" && nowMs < due, over: kind === "running" ? due : kind === "today" ? -order : NaN }];
  }).sort((x, y) => PLACES.indexOf(x.kind) - PLACES.indexOf(y.kind) || x.order - y.order || x.from - y.from || (x.row.id < y.row.id ? -1 : 1))
    .map(({ row, kind, inTime, over }) => ({ row, kind, inTime, over }));
}
/** A meeting of now, as the rule has it. */
export const isOfNow = (kind: Place | undefined): boolean => kind === "running" || kind === "now" || kind === "ended";

/** The bookings of a ranked list that are plausible beside `first`. */
function othersThan(placed: Placed[], first: Named | undefined): Placed[] {
  // Ended after the first one was to be over: somebody who forgot to press End can have been with that person since.
  const since = (over: number) => first?.kind === "running" && over >= (first.over ?? NaN);
  return placed.filter(({ row, kind, over }) => row.id !== first?.row.id
    && (isOfNow(kind) || (["near", "cancelled"].includes(kind) && !first?.inTime) || (["today", "open"].includes(kind) && !isOfNow(first?.kind)) || (kind === "today" && since(over))));
}

/**
 * The Buddy's bookings for GET /rent-a-buddy/me/requests: what has not begun and
 * what ended a moment ago, in the order of the rule; after them what has no place in
 * it, the nearest first. What was cancelled in the last hours is there only for an app
 * that knows the rule. An older app takes the first running one, and then the
 * first "scheduled" one, whatever their dates. So, unless the app says that it knows
 * the rule (`knowsOld`), an old session that was never closed is left out while there
 * is a meeting it could take instead. `starts`: the booked start as an instant, where
 * its zone is known. `names`: the traveller of each booking the Buddy accepted. A name
 * that cannot be read is left out, and never the booking.
 */
export async function buddySafetyBookings(sc: any, log: Log, profileId: string, knowsOld = true): Promise<{ data: Row[]; error: any; names: Map<string, string>; starts: Map<string, string> }> {
  const names = new Map<string, string>(), starts = new Map<string, string>(), nowMs = Date.now();
  // One after the other: a session that ends between the two reads is then in one of them at least.
  const open = await sc.from("rent_buddy_bookings").select("*").eq("buddy_id", profileId).in("status", [...OPEN_STATUSES]);
  const ended = await sc.from("rent_buddy_bookings").select("*").eq("buddy_id", profileId).in("status", [...ENDED_STATUSES]).gte("started_at", sinceStart(nowMs));
  const missed = await neverStarted(sc.from("rent_buddy_bookings").select("*").eq("buddy_id", profileId), nowMs);
  const cancelled = knowsOld ? await sc.from("rent_buddy_bookings").select("*").eq("buddy_id", profileId).in("status", [...CANCELLED]).gte("cancelled_at", sinceCancelled(nowMs)) : { data: [], error: null };
  const error = open.error ?? ended.error ?? missed.error ?? cancelled.error; // half a list would point at the wrong meeting
  if (error) return { data: [], error, names, starts };
  // Of a booking that moved on between the reads the later one counts. One that was never accepted is not among the cancelled.
  const rows = [...new Map([...(open.data ?? []), ...(ended.data ?? []), ...(missed.data ?? []), ...(cancelled.data ?? []).filter((b: Row) => b.confirmed_at)].map((b: Row) => [b.id, b])).values()] as Row[];
  const placed = rankBookings(rows, nowMs), other = placed.some(({ row, kind }) => ["running", "now", "near"].includes(kind) && isOneOf(["in_progress", "scheduled"], row.status));
  const away = (b: Row) => Math.abs(startOf(b, null).from - nowMs) || 0;
  const data = [
    ...placed.filter(({ kind }) => knowsOld || !other || kind !== "open").map(({ row }) => row),
    ...rows.filter((b) => !placed.some(({ row }) => row === b)).sort((a, b) => away(a) - away(b)),
  ];
  for (const b of data) { const { from, known } = startOf(b, null); if (known && !Number.isNaN(from)) starts.set(b.id, new Date(from).toISOString()); }
  const accepted = data.filter((b) => wasAccepted(b) && b.traveler_id); // one who deleted the account has no name to read
  if (accepted.length > 0) {
    const travellers = [...new Set(accepted.map((b) => b.traveler_id as string))], [shown, { data: people, error: namesError }] = await Promise.all([showTheirName(sc, travellers), within(NAMES_MS, "the names of the travellers", Promise.resolve(sc.from("profiles")
      .select("id, display_name, name, username, handle").in("id", travellers))).catch((err: unknown) => ({ data: [], error: err })) as Promise<{ data: Row[] | null; error: unknown }>]);
    if (namesError) log?.error?.({ err: namesError }, "the Buddy's bookings: the names of the travellers could not be read — the list goes out without them");
    for (const p of people ?? []) for (const b of accepted) { const name = saidAs(p, shown); if (name && b.traveler_id === p.id) names.set(b.id, name); }
  }
  return { data, error: null, names, starts };
}

/** Only then does one person of a booking know who the other is. */
const wasAccepted = (b: Row): boolean => !!b.confirmed_at || !!b.started_at || !isOneOf(["pending", "requested", "declined", "expired", ...CANCELLED], b.status);

interface Look { nowMs?: number; waitMs?: number; offset?: unknown }
const COLUMNS = "id, status, booking_date, start_time, duration_h, city, rab_starts_at, rab_zone, started_at, completed_at, updated_at, confirmed_at, cancelled_at, traveler_id, buddy_id";
/** The same without the two that migration 4202 adds. `startOf` then goes by the date and the start time. */
const BEFORE_4202 = "id, status, booking_date, start_time, duration_h, city, started_at, completed_at, updated_at, confirmed_at, cancelled_at, traveler_id, buddy_id";
/**
 * Reads with every column, and once more without those of 4202 when they are not there. The
 * database says so (42703, PGRST204), or our own client does, which asks the migration ledger
 * before it sends a name of 4202 (capability/v2SchemaCapability.ts). When that ledger could not be
 * read, nothing was sent either. Not remembered: the next alert asks anew. The people of an
 * alert's booking are read the same way (readBookingPeople in rentBuddySafetyAlerts.ts).
 */
export async function withOrBefore4202<T>(read: (all: boolean) => Promise<T>): Promise<T> {
  try { return await read(true); } catch (thrown) {
    const err = thrown instanceof UnreadableError ? thrown.cause : thrown;
    if (!lacks4202(err)) throw thrown;
    return read(false);
  }
}

/** The accepted bookings around now of this person, as traveller or as Buddy, by the rule. Undefined: they could not be read in time. */
async function placedNow(sc: SupabaseClient, log: Log, userId: string, { nowMs = Date.now(), waitMs = LOOK_UP_MS, offset }: Look): Promise<Placed[] | undefined> {
  const must = async (read: PromiseLike<{ data: unknown; error: unknown }>): Promise<Row[]> => {
    const { data, error } = await read;
    if (error || !Array.isArray(data)) throw error ?? new Error("not a row list"); // an empty 404 gives neither: that is not "no booking"
    return data as Row[];
  };
  const on = async (as: "traveller" | "buddy", id: string, all: boolean): Promise<Row[]> => {
    const bookings = (): any => (all ? sc.from("rent_buddy_bookings").select(COLUMNS) : sc.from("rent_buddy_bookings").select(BEFORE_4202));
    const read = () => (as === "traveller" ? bookings().eq("traveler_id", id) : bookings().eq("buddy_id", id));
    return [ // the ended ones last: a session that ends between the reads is then in one of them at least
      ...await must(read().in("status", [...ACCEPTED_STATUSES]).gte("booking_date", day(nowMs, -3)).lte("booking_date", day(nowMs, 2))),
      ...await must(read().in("status", ["in_progress", "no_show_pending"])),
      ...(await Promise.all([
        must(read().in("status", [...ENDED_STATUSES]).gte("started_at", sinceStart(nowMs))),
        must(neverStarted(read(), nowMs)),
        must(read().in("status", [...CANCELLED]).gte("cancelled_at", sinceCancelled(nowMs))),
      ])).flat(),
    ];
  };
  const asBuddy = async (all: boolean) => {
    const [profile] = await must(sc.from("rent_buddy_profiles").select("id").eq("user_id", userId));
    return profile ? on("buddy", profile.id, all) : [];
  };
  try {
    const rows = (await within(waitMs, "looking for the session of now", withOrBefore4202((all) => Promise.all([on("traveller", userId, all), asBuddy(all)])))).flat();
    return rankBookings([...new Map(rows.map((b) => [b.id, b])).values()], nowMs, parseTzOffsetParam(offset)).filter(({ kind }) => kind !== "next");
  } catch (err) {
    log?.error?.({ err }, "safety alert: the session of now could not be read — the alert is stored without looking for one");
    return undefined;
  }
}

/** Why one row was not read, or null when it was, or is really not there. supabase-js makes of an empty 404 neither data nor an error, and status 204. */
export const unreadOf = (answer: { data: unknown; error: unknown; status?: number }): unknown =>
  answer.error ?? (answer.data == null && answer.status === 204 ? new Error("an empty answer") : null);

/** A booking by its id, when this person is on it. Throws when that cannot be read. */
async function bookingOf(sc: SupabaseClient, userId: string, id: string): Promise<Row | "missing" | "foreign"> {
  const booking = await withOrBefore4202(async (all): Promise<Row | null> => {
    const answer = all ? await sc.from("rent_buddy_bookings").select(COLUMNS).eq("id", id).maybeSingle() : await sc.from("rent_buddy_bookings").select(BEFORE_4202).eq("id", id).maybeSingle();
    const error = unreadOf(answer);
    if (error && (error as any).code !== "22P02") throw error; // that one: not an id at all
    return answer.data as Row | null;
  });
  if (!booking) return "missing";
  if (booking.traveler_id === userId) return booking;
  const profile = await sc.from("rent_buddy_profiles").select("id, user_id").eq("id", booking.buddy_id).maybeSingle(), unread = unreadOf(profile);
  if (unread) throw unread;
  return (profile.data as Row | null)?.user_id === userId ? booking : "foreign";
}

/** `id`: the booking the app named. `chosen`: a person chose it. `stays`: it was stored about that one before, and the person was told so. */
export interface AlertPress { id?: string | null; chosen?: boolean; stays?: boolean }
export interface AlertPlace {
  /** What the alert is stored about. */
  first?: Named;
  certain: boolean;
  /** The bookings that are plausible too. */
  others: Placed[];
  /** What could be read of the booking the app named. */
  named: "theirs" | "missing" | "foreign" | "unreadable";
  /** It is not about the booking that was named. */
  moved: boolean;
  /** The bookings around now could not be read: they are looked at again before anybody is told whom they concern. A chosen booking stays certain. */
  unread: boolean;
  /** `metadata.about`: what the server knows of the booking, for the administrators. */
  about: Row;
}

/**
 * Which booking an alert is stored about, and what is noted with it: for every route
 * that takes one, and for the second look at one whose bookings could not be read.
 * It never fails, and never takes longer than `waitMs`.
 */
export async function placeAlert(sc: SupabaseClient, log: Log, userId: string, press: AlertPress = {}, look: Look = {}): Promise<AlertPlace> {
  const { nowMs = Date.now(), waitMs = LOOK_UP_MS } = look, offset = parseTzOffsetParam(look.offset), id = press.id ?? null;
  const [placed, read] = await Promise.all([
    placedNow(sc, log, userId, { ...look, nowMs }),
    id === null ? "missing" as const : within(waitMs, "reading the booking of the alert", bookingOf(sc, userId, id)).catch((err: unknown) => {
      log?.error?.({ err }, "safety alert: the booking it names could not be read — it is stored as not verified");
      return "unreadable" as const;
    }),
  ]);
  const own: Named | undefined = placed?.find(({ row }) => row.id === id) ?? (typeof read === "string" ? undefined : rankBookings([read], nowMs, offset)[0] ?? { row: read });
  const named = own ? "theirs" : read as "missing" | "foreign" | "unreadable";
  const again = offset === null ? {} : { tz_offset_minutes: offset };
  const chosen = press.chosen === true && named !== "missing" && named !== "foreign";
  if (named === "unreadable" && (chosen || !placed?.length)) {
    return { certain: false, others: [], named, moved: false, unread: true, about: { session: "unreadable", unverified_booking_id: id, ...(chosen ? { chosen } : {}), ...again } };
  }
  const found = placed?.find(({ kind }) => kind !== "cancelled");
  const keeps = own && (chosen || press.stays || (!isOneOf(CANCELLED, own.row.status) && (isOfNow(own.kind) || !isOfNow(found?.kind))));
  const first = keeps ? own : found, moved = !!own && first !== own, unread = !placed;
  const others = (chosen ? (placed ?? []).filter(({ row, kind }) => row.id !== id && isOfNow(kind)) : othersThan(placed ?? [], first)).slice(0, MOST_NOTED);
  const certain = chosen || (!unread && isOfNow(first?.kind) && others.length === 0);
  return {
    first, certain, others, named, moved, unread,
    about: {
      ...(unread ? { session: "unreadable", ...again } : first ? {} : { session: "none" }),
      ...(first?.kind ? { kind: first.kind } : {}), ...(chosen ? { chosen } : {}), ...(first && !certain ? { certain } : {}),
      ...(own ? { named_status: own.row.status } : {}), ...(moved ? { named_booking_id: id } : {}),
      ...(others.length ? { others: others.map(({ row, kind }) => ({ booking_id: row.id, kind })) } : {}),
    },
  };
}

/** The fixed words of the Safety Tools. Installed older apps send them about a booking the app picked, and do not say so. */
const SAFETY_TOOLS = "Emergency button pressed from Safety Tools.";
export const wasGuessed = (body: any): boolean => (typeof body?.guessed === "boolean" ? body.guessed : body?.details === SAFETY_TOOLS);

/** So many letters of one field, and so many fields, are stored of what a person sends. Longer text is cut, with a mark: an alert is never refused because of it. */
const MOST_LETTERS = 4_000, MOST_FIELDS = 16, CUT = " [cut here: this was longer]";
const short = (text: string, most = MOST_LETTERS) => (text.length > most + CUT.length ? `${text.slice(0, most)}${CUT}` : text);
function shortValue(value: unknown): unknown {
  if (typeof value === "string") return short(value);
  if (!value || typeof value !== "object") return value;
  try { const text = JSON.stringify(value); return text.length > MOST_LETTERS ? short(text) : value; } catch { return CUT.trim(); } // nested too deeply to be written at all
}
/** What a person said, for the metadata of an alert. `about` is written by the server only, and what the app says about the press is not their words. */
export function saidBy(body: unknown): Row {
  const fields = Object.entries((body && typeof body === "object" ? body : {}) as Row), kept = fields.slice(0, MOST_FIELDS).map(([key, value]) => [short(key, 100), shortValue(value)]);
  const { guessed: _g, tzOffsetMinutes: _o, bookingId: _b, about: _a, ...said } = storable({ ...Object.fromEntries(kept), ...(fields.length > MOST_FIELDS ? { cut: CUT.trim() } : {}) } as Row);
  return said;
}

/** The `about` of an answer: the booking the alert names, whether that is certain, and which others it may be about, each with the person and the date. */
export async function answerAbout(sc: SupabaseClient, { first, certain, others, unread }: AlertPlace, userId: string): Promise<Row> {
  const names = await namesOn(sc, [...(first ? [first] : []), ...others].map(({ row }) => row), userId);
  const say = ({ row, kind }: Named) => ({
    bookingId: row.id, kind: kind ?? null, status: row.status, date: row.booking_date, startTime: row.start_time ?? null, endedAt: endOf(row) === ms(row.completed_at) ? row.completed_at : null, person: names.get(row.id) ?? null,
  });
  return { ...(first ? say(first) : { bookingId: null }), certain, ...(unread ? { unread } : {}), others: others.map(say) };
}
/** The stored name only of somebody who chose to show it (`shown`), else the handle, said with its @, so that nobody takes it for a name. */
const saidAs = (p: Row | undefined, shown: ReadonlySet<string>): string | null => { const handle = resolveHandle(p); return presentedName(p, shown.has(p?.id)) || (handle && `@${handle}`) || null; };
/** Who of these people chose to show their name. Nobody, when that cannot be read in half the time of the names. */ const showTheirName = (sc: any, ids: string[]): Promise<Set<string>> => within(NAMES_MS / 2, "who shows their name", nameVisibilitySet(sc, ids)).catch(() => new Set<string>()); /** The other person on each booking. Only a moment is spent on it, and the alert is stored before. */
async function namesOn(sc: SupabaseClient, rows: Row[], userId: string): Promise<Map<string, string>> {
  const known = rows.filter(wasAccepted), many = async (read: PromiseLike<{ data: unknown }>) => ((await read).data ?? []) as Row[];
  if (known.length === 0) return new Map();
  return within(NAMES_MS, "the other person of the booking", (async () => {
    const mine = known.filter((b) => b.traveler_id === userId), out = new Map<string, string>();
    const buddies = mine.length ? await many(sc.from("rent_buddy_profiles").select("id, user_id").in("id", [...new Set(mine.map((b) => b.buddy_id as string))])) : [];
    const other = (b: Row) => (b.traveler_id === userId ? buddies.find((p) => p.id === b.buddy_id)?.user_id : b.traveler_id) as string | undefined;
    const ids = [...new Set(known.map(other).filter((p): p is string => !!p))], [people, shown] = await Promise.all([many(sc.from("profiles").select("id, display_name, name, username, handle").in("id", ids)), showTheirName(sc, ids)]);
    for (const b of known) { const p = people.find((x) => x.id === other(b)), name = saidAs(p, shown); if (name) out.set(b.id, name); }
    return out;
  })()).catch(() => new Map());
}

/** A session that was ended before its time is over, for a question to the traveller, so long after the button. The same wait as for every ending (4406). */
const AFTER_AN_EARLY_END_MS = HOUR / 4;
/**
 * When the time of the two is over, as an instant: the end of its length, or a little
 * after it was ended before that. Never started: the end of the booked time. NaN: not known.
 */
export function sessionOverAt(b: Row): number {
  if (b.started_at) return earlier(ms(b.started_at) + lengthOf(b), ms(b.completed_at) + AFTER_AN_EARLY_END_MS);
  const start = startOf(b, null);
  return start.known ? start.to + lengthOf(b) : NaN;
}

/** The database has no column of 4202, or our own client could not learn whether it has: see `withOrBefore4202`. */
export const lacks4202 = (error: unknown): boolean =>
  isMissingColumnError(error) || isOneOf(["SCHEMA_MISSING", "SCHEMA_UNKNOWN"], (error as { code?: string } | null)?.code);
