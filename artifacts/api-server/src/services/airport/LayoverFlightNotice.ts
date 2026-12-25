/**
 * LayoverFlightNotice: somebody changed, cancelled or removed a flight that another person's layover hangs on, and that
 * person is told (census-trips TR425).
 *
 * Two people travel together and one of them keeps the flights up to date. The other one's layover rightly keeps its times:
 * one person's word does not set another's deadline (LayoverFlightLinkSync, LayoverFlightStatus). Without a word to them they
 * walk around the city with a countdown to a flight that now leaves earlier.
 *
 * WHO. The traveller of every live layover whose flight has another time than the layover counts with, on the side the two
 * share, or is cancelled, or is no longer in the trip; as long as they are on that trip. Never the person who did it.
 *
 * WHEN IT MATTERS. An earlier departure always does. A later one does once it moves the return deadline far enough, and a
 * landing once it changes the time there is by enough: the replanner's own thresholds (MATERIALITY). What is measured is
 * the distance to the time the layover counts with, not the last step, so a flight that slips by a few minutes again and
 * again is told once it has slipped far enough.
 *
 * ONCE PER FACT. `source_id` is the layover, the flight, the side and what is new. A retry, or the same edit again, finds
 * that this was the last thing said about the flight and says nothing. If the flight was something else in between, it is
 * news again, also when nobody was told of that: it may have been the traveller's own report, and what they heard first is
 * long overtaken. For the same reason a flight that is changed back, or goes after all, is told once more, to whoever last
 * knew otherwise.
 *
 * WHAT IT SAYS. The flight, its new time and the time the layover counts with, both on the airport's own clock. Nobody is
 * named, neither in the text nor in the row, which is the traveller's to read.
 *
 * WHAT THE PERSON WHO DID IT LEARNS: nothing. None of this is returned, and it begins once their answer is on its way
 * (afterTheAnswer). What fails is logged.
 *
 * GATES. `airport_mode_enabled` and `layover_flight_connections_enabled`: with either off nothing is read and nothing sent.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isFlagEnabled } from "../../lib/featureFlags.js";
import { isLiveTripMember } from "../../lib/http.js";
import { logger as rootLogger } from "../../lib/logger.js";
import { bestKnownArrival, bestKnownDeparture, readFlightSegmentsByIds, type FlightSegment } from "../../domain/trips/services/TripFlightSegments.js";
import { NotificationRouter } from "../notifications/NotificationRouter.js";
import { NotificationService } from "../notifications/NotificationService.js";
import { lookupByIata } from "./AirportProfileService.js";
import { formatLocalTime, isValidTimezone, localDayString } from "./AirportTime.js";
import { MATERIALITY } from "./LayoverEventReplanner.js";
import { URGENCY_OF_PRIORITY } from "./LayoverOpportunityNotifier.js";
import { LAYOVER_LIVE_SESSION_STATUSES } from "./LayoverSessionService.js"; import { SOURCE_LOCALE, tr, type ServerLocale } from "../../i18n/index.js"; import { formatDate } from "../../i18n/format.js";

const logger = rootLogger.child({ service: "LayoverFlightNotice" });

/** The side of a layover a flight is on: it lands into the layover, or leaves from it. */
export type FlightSide = "arrival" | "departure";
const SIDES: readonly FlightSide[] = ["arrival", "departure"];

/** Far more layovers than one flight of a trip has; it only keeps a read finite. */
export const LINKED_LIMIT = 200;

export const FLIGHT_NOTICE_EVENT_TYPE = "layover.flight_changed";
/** Its own: the return warnings (LayoverOpportunityNotifier) read the notices of `layover_return` and `layover_replan`. */
export const FLIGHT_NOTICE_SOURCE_TYPE = "layover_flight";

/** Both gates, in the order the feature nests: Layover itself, then flight connections. */
export async function layoversFollowFlights(db: SupabaseClient): Promise<boolean> {
  return (await isFlagEnabled(db, "airport_mode_enabled")) && (await isFlagEnabled(db, "layover_flight_connections_enabled"));
}

/** Another person's live layover on a flight. `countsWith`: its own time on the side it shares with the flight. */
export interface OthersLayover { sessionId: string; userId: string; side: FlightSide; countsWith: string; leavesAt: string; /** On the way back to the airport: its times can no longer be taken over. */ returning: boolean }

/** Every live layover on this flight that is not this person's. Null when they could not be read. */
export async function othersOnFlight(db: SupabaseClient, segmentId: string, personId: string): Promise<OthersLayover[] | null> {
  const found: OthersLayover[] = [];
  for (const side of SIDES) {
    const { data, error } = await db
      .from("layover_sessions")
      .select("id, user_id, status, arrival_time, departure_time")
      .eq(side === "arrival" ? "arrival_segment_id" : "departure_segment_id", segmentId)
      .in("status", [...LAYOVER_LIVE_SESSION_STATUSES])
      .neq("user_id", personId)
      .limit(LINKED_LIMIT);
    if (error) {
      logger.warn({ err: error, segmentId, side }, "other people's layovers on a flight could not be read");
      return null;
    }
    for (const row of (data ?? []) as Array<Record<string, any>>) {
      found.push({ sessionId: String(row.id), userId: String(row.user_id), side, countsWith: String(side === "arrival" ? row.arrival_time : row.departure_time), leavesAt: String(row.departure_time), returning: row.status === "returning" });
    }
  }
  return found;
}

// ── What is new ──────────────────────────────────────────────────────────────

/** `at`: the flight's new time, or null when there is none because it is off or gone. */
type News = { what: "time" | "fits"; at: number; important: boolean } | { what: "cancelled" | "removed"; at: null; important: boolean };

const isOff = (flight: FlightSegment): boolean => flight.status === "cancelled";

/** When the flight lands into the layover or leaves from it, as far as the trip knows. */
function timeOf(flight: FlightSegment, side: FlightSide): number | null {
  const { at } = side === "arrival" ? bestKnownArrival(flight) : bestKnownDeparture(flight);
  return at === null ? null : Date.parse(at);
}

/** What this flight, as it is, has to say to this layover. Null: nothing that matters. */
export function newsFor(flight: FlightSegment, layover: Pick<OthersLayover, "side" | "countsWith">): News | null {
  if (isOff(flight)) return { what: "cancelled", at: null, important: true };
  const at = timeOf(flight, layover.side);
  if (at === null) return null;
  const minutes = Math.trunc((at - Date.parse(layover.countsWith)) / 60_000);
  const matters = layover.side === "departure" ? minutes < 0 || minutes >= MATERIALITY.deadlineMinutes : Math.abs(minutes) >= MATERIALITY.usableMinutes;
  return matters ? { what: "time", at, important: layover.side === "departure" && minutes < 0 } : null;
}

/** Is what somebody was told once, the end of its `source_id`, still so of this flight? A word that is off by less than counts still holds. */
export function stillSo(told: string, flight: FlightSegment, layover: Pick<OthersLayover, "side" | "countsWith">): boolean {
  if (told === "fits") return newsFor(flight, layover) === null;
  if (told === "cancelled" || isOff(flight)) return told === "cancelled" && isOff(flight);
  const at = timeOf(flight, layover.side);
  return at !== null && Math.abs(at - Date.parse(told)) / 60_000 < (layover.side === "departure" ? MATERIALITY.deadlineMinutes : MATERIALITY.usableMinutes);
}

/**
 * The flight fits the layover (newsFor has nothing to say), and this person last knew otherwise: they were told so, or it
 * was cancelled until now. An earlier departure is told from the first minute on, so it is taken back from there on too.
 */
export function backToFitting(before: FlightSegment, flight: FlightSegment, layover: Pick<OthersLayover, "side" | "countsWith">, told: string | null): News | null {
  const at = timeOf(flight, layover.side);
  if (at === null) return null;
  const wasEarlier = told !== null && layover.side === "departure" && Date.parse(told) < Date.parse(layover.countsWith);
  return isOff(before) || (told !== null && (wasEarlier || !stillSo(told, flight, layover))) ? { what: "fits", at, important: false } : null;
}

/** `zone`: the airport's, or null when nobody knows it, and then no time is said rather than a wrong one. */
export function wordsFor(flight: Pick<FlightSegment, "designator">, layover: Pick<OthersLayover, "side" | "countsWith"> & { returning?: boolean }, news: News, zone: string | null, locale: ServerLocale = SOURCE_LOCALE): { title: string; body: string } {
  const lands = layover.side === "arrival", side = lands ? "Lands" : "Leaves", unknown = zone === null ? "TimeUnknown" : "";
  const name = flight.designator ?? tr(locale, lands ? "notifications.layoverFlightInFirst" : "notifications.layoverFlightOutFirst");
  const held = Date.parse(layover.countsWith);
  // The day only where the two are on different ones: "now leaves at 17:20, your layover counts with 17:20" says nothing.
  const twoDays = zone !== null && news.at !== null && localDayString(zone, new Date(news.at)) !== localDayString(zone, new Date(held));
  const clock = (ms: number): string => (twoDays
    ? tr(locale, "notifications.layoverFlightTimeOnDay", { time: formatLocalTime(zone!, new Date(ms)), date: formatDate(locale, ms, { timeZone: zone!, day: "numeric", month: "long" }, "en-GB") }) : formatLocalTime(zone!, new Date(ms)));
  const at = (ms: number | null) => (zone === null || ms === null ? undefined : clock(ms));
  if (news.what === "time") {
    const title = tr(locale, `notifications.layoverFlight${side}Title${unknown}`, { flight: name, time: at(news.at) });
    return { title, body: tr(locale, `notifications.layoverFlightTimeBody${layover.returning ? "Returning" : ""}${unknown}`, { time: at(held) }) };
  }
  if (news.what === "fits") {
    const title = tr(locale, `notifications.layoverFlightFits${side}Title${unknown}`, { flight: name, time: at(news.at) });
    return { title, body: tr(locale, `notifications.layoverFlightFitsBody${unknown}`, { time: at(held) }) };
  }
  return {
    title: tr(locale, news.what === "cancelled" ? "notifications.layoverFlightCancelledTitle" : "notifications.layoverFlightRemovedTitle", { flight: name }),
    body: tr(locale, zone === null ? "notifications.layoverFlightGoneBodyTimeUnknown" : `notifications.layoverFlightGoneBody${side}`, { time: at(held) }),
  };
}

/** The airport's own zone, or null when it is not known for certain: a fallback zone is a guess. */
async function zoneOf(db: SupabaseClient, iata: string | null): Promise<string | null> {
  const looked = iata === null ? null : await lookupByIata(db, iata);
  const zone = looked?.kind === "read" ? looked.value.airport?.timezone : null;
  return typeof zone === "string" && isValidTimezone(zone) ? zone : null;
}

// ── Telling ──────────────────────────────────────────────────────────────────

/** The last thing that was said to this person about this flight on this side of their layover. */
async function lastSaid(db: SupabaseClient, userId: string, about: string): Promise<{ sourceId: string; at: string } | null> {
  const { data, error } = await db
    .from("notifications")
    .select("source_id, created_at")
    .eq("user_id", userId)
    .eq("source_type", FLIGHT_NOTICE_SOURCE_TYPE)
    .like("source_id", `${about}:%`)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  const row = (data ?? [])[0] as { source_id: string; created_at: string } | undefined;
  return row ? { sourceId: row.source_id, at: row.created_at } : null;
}

/** When the flight became what it is, or null when that cannot be read. */
async function changedAt(db: SupabaseClient, segmentId: string): Promise<number | null> {
  const { data, error } = await db.from("trip_transport_segments").select("updated_at").eq("id", segmentId).maybeSingle();
  if (error) {
    logger.warn({ err: error, segmentId }, "when a flight last changed could not be read: a repeated word about it is not held back");
    return null;
  }
  const at = Date.parse(String((data as { updated_at?: unknown } | null)?.updated_at));
  return Number.isFinite(at) ? at : null;
}

/** `differs`: what is new to this layover. Null: nothing, and then only a last word that is wrong by now is put right. `change`: the one that led here; none for a removal. */
async function tell(db: SupabaseClient, flight: FlightSegment, layover: OthersLayover, differs: News | null, change?: { before: FlightSegment; at: number | null }): Promise<void> {
  const { sessionId, userId, side } = layover;
  try {
    if (Date.parse(layover.leavesAt) <= Date.now()) return; // it is over, and nothing has closed it yet
    if (!await isLiveTripMember(db, flight.tripId, userId)) return;
    const about = `${sessionId}:${flight.id}:${side}`;
    const last = await lastSaid(db, userId, about);
    const told = last ? last.sourceId.slice(about.length + 1) : null;
    const news = differs ?? (change ? backToFitting(change.before, flight, layover, told) : null);
    if (!news) return;
    const sourceId = `${about}:${news.what === "time" ? new Date(Math.floor(news.at / 60_000) * 60_000).toISOString() : news.what}`;
    if (last?.sourceId === sourceId && told !== null) {
      // Said after the flight became what it is, by another change of the same moment; or it was never anything else since.
      const saidSince = change?.at != null && Date.parse(last.at) >= change.at;
      if (saidSince || !change || stillSo(told, change.before, layover)) return;
    }

    const priority = news.important ? "important" : "normal";
    const zone = await zoneOf(db, side === "arrival" ? flight.arrivalAirport : flight.departureAirport); const { row, refusal } = await new NotificationService(db).createDetailed({
      userId,
      eventType: FLIGHT_NOTICE_EVENT_TYPE,
      title: (locale) => wordsFor(flight, layover, news, zone, locale).title, body: (locale) => wordsFor(flight, layover, news, zone, locale).body,
      category: "airport",
      priority,
      actionUrl: `/airport/sessions/${sessionId}`,
      sourceType: FLIGHT_NOTICE_SOURCE_TYPE,
      sourceId,
      ...(last ? { dedupNotBefore: new Date(Date.parse(last.at) + 1).toISOString() } : {}),
      metadata: {
        attention: { relevance: "trip_stop", urgency: URGENCY_OF_PRIORITY[priority], subjectId: `layover:${sessionId}` },
        flightNews: { segmentId: flight.id, side, what: news.what },
      },
    });
    if (row) await new NotificationRouter(db).route(row);
    else if (refusal !== "duplicate") logger.warn({ sessionId, segmentId: flight.id, refusal }, "a traveller could not be told that their flight changed");
  } catch (err) {
    logger.warn({ err, sessionId, segmentId: flight.id }, "a traveller may not have been told that their flight changed");
  }
}

/** A person changed this flight: its times, or whether it goes at all. */
export async function tellOthersOfChange(db: SupabaseClient, a: { before: FlightSegment; after: FlightSegment; actorUserId: string }): Promise<void> {
  const sides = isOff(a.before) !== isOff(a.after) ? SIDES : SIDES.filter((side) => timeOf(a.before, side) !== timeOf(a.after, side));
  if (sides.length === 0 || !await layoversFollowFlights(db)) return;
  // The flight as it is by now: it may have been changed again meanwhile, and only how it stands is news. (One that was removed has no layovers any more.)
  const read = await readFlightSegmentsByIds(db, [a.after.id]);
  const flight = (read.ok ? read.segments[0] : undefined) ?? a.after;
  const others = await othersOnFlight(db, flight.id, a.actorUserId);
  if (!others?.length) return;
  const change = { before: a.before, at: await changedAt(db, flight.id) };
  await Promise.all(others.filter((l) => sides.includes(l.side)).map((l) => tell(db, flight, l, newsFor(flight, l), change)));
}

/** A person took this flight out of the trip. `others`: whose layovers it left behind, read before (othersOnFlight). */
export async function tellOthersOfRemoval(db: SupabaseClient, flight: FlightSegment, others: readonly OthersLayover[]): Promise<void> {
  await Promise.all(others.map((l) => tell(db, flight, l, { what: "removed", at: null, important: false })));
}

// ── Not in the way of the answer ─────────────────────────────────────────────

const underWay = new Set<Promise<void>>();

/**
 * Work for other people that a request leads to. It begins when the request has nothing left to wait for, so neither the
 * answer nor how long it takes says that there is anybody. Never throws.
 */
export function afterTheAnswer(segmentId: string, work: () => Promise<void>): void {
  const done: Promise<void> = new Promise<void>((resolve) => { setImmediate(resolve); })
    .then(work)
    .catch((err: unknown) => { logger.warn({ err, segmentId }, "what a changed flight means for other people's layovers was not worked out"); })
    .finally(() => { underWay.delete(done); });
  underWay.add(done);
}

/** @internal Only call from tests: everybody whom the changes so far concern has been told. */
export async function _othersTold(): Promise<void> {
  while (underWay.size > 0) await Promise.all(underWay);
}
