/**
 * LayoverFlightLinkSync — a person changed a flight of their trip: its booked times, its state, or
 * that it is there at all. What the layovers linked to that flight (3827) do about it.
 *
 * LayoverFlightStatus answers the same question for an OBSERVATION of a flight ("it is late"). An
 * edit of the itinerary went unanswered: the flight moved in the trip and the layover between that
 * flight and the next one went on counting down to the old hour.
 *
 * WHOSE LAYOVER MOVES. The person who made the change, and nobody else, even though a crew-mate may
 * sit on the same flight: a traveller's word is evidence, never proof (the rule applyToSegment holds
 * for a traveller's report), and a deadline is not something one person sets for another. The
 * crew-mate's layover keeps its times; its own journey view says that it and the flight disagree and
 * offers to follow.
 *
 * WHAT THE CALLER LEARNS. How many of THEIR OWN layovers followed, and how many could not. Nothing about
 * anybody else's, not even a number: on a trip for two, "1 layover still has other times" says that the
 * other person has one, and the plan shows that row to nobody but its owner. So other people's layovers
 * are not read when a flight changes. They are read before a removal, for their owners' sake, and what
 * comes of that read (nothing, some, a failure) is logged and changes nothing in what is returned.
 *
 * BY WHICH RULES. LayoverFlightStatus's own (recalculateLinkedSessions): the same §11 events, the same
 * refusals by name when the new times leave no layover, the same boarding time dropped when it no
 * longer fits, the same missed-connection risk and §5 state. There is no second set here.
 *
 * WHEN A FLIGHT IS REMOVED the foreign key unlinks the layover (ON DELETE SET NULL). The layover stays
 * and keeps its own times: the traveller may still be on that flight. What it lost is written into the
 * layover's own history, because afterwards nothing else can say it.
 *
 * GATES. `airport_mode_enabled` and `layover_flight_connections_enabled`, as routes/layoverConnections.ts:
 * with either off no layover row is read or written.
 *
 * AFTER THE COMMIT, ALWAYS. Every function here runs once the trip's own write has succeeded, so none of
 * them throws and none can undo it. What could not be done is returned by name and logged.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { isFlagEnabled } from "../../lib/featureFlags.js";
import { bestKnownArrival, bestKnownDeparture, type FlightSegment } from "../../domain/trips/services/TripFlightSegments.js";
import { flightChanges, recalculateLinkedSessions, type ApplyOptions, type SegmentOutcome } from "./LayoverFlightStatus.js";
import { emitLayoverEvent, LAYOVER_LIVE_SESSION_STATUSES } from "./LayoverSessionService.js";

const logger = rootLogger.child({ service: "LayoverFlightLinkSync" });

/** The side of a layover a flight is on: it lands into the layover, or leaves from it. */
export type FlightSide = "arrival" | "departure";

/** The caller's own live layovers on the flight, and nobody else's. `updated`: those that have its times now. `notUpdated`: those that have others. */
export interface LayoverCounts { updated: number; notUpdated: number }
export const NO_LAYOVERS: LayoverCounts = { updated: 0, notUpdated: 0 };

/** `unreadable`: the caller's own layovers could not be read or followed, so the counts say nothing. Never shown as "no layovers". */
export type FollowReport = { ok: true; layovers: LayoverCounts } | { ok: false; reason: "layovers_unreadable"; layovers: LayoverCounts };

/** Far more layovers than one flight of a trip has; it only keeps a read finite. */
const LINKED_LIMIT = 200;

/** Both gates, in the order the feature nests: Layover itself, then flight connections. */
export async function layoversFollowFlights(db: SupabaseClient): Promise<boolean> {
  return (await isFlagEnabled(db, "airport_mode_enabled")) && (await isFlagEnabled(db, "layover_flight_connections_enabled"));
}

type LinkedRead = { ok: true; rows: Array<Record<string, any>> } | { ok: false };

/**
 * The LIVE layovers linked to this flight, on either side: this person's, or everybody else's. Never both
 * in one read: a page filled with other people's could then push out their own, and a failure could not be
 * told apart. Two reads each, one per indexed column.
 */
async function readLinkedLayovers(db: SupabaseClient, segmentId: string, whose: "own" | "others", userId: string): Promise<LinkedRead> {
  const rows = new Map<string, Record<string, any>>();
  for (const side of ["arrival", "departure"] as const) {
    const linked = db
      .from("layover_sessions")
      .select("*")
      .eq(side === "arrival" ? "arrival_segment_id" : "departure_segment_id", segmentId)
      .in("status", [...LAYOVER_LIVE_SESSION_STATUSES]);
    const { data, error } = await (whose === "own" ? linked.eq("user_id", userId) : linked.neq("user_id", userId)).limit(LINKED_LIMIT);
    if (error) {
      logger.warn({ err: error, segmentId, side, whose }, "layovers linked to a changed flight could not be read");
      return { ok: false };
    }
    for (const row of (data ?? []) as Array<Record<string, any>>) rows.set(String(row.id), row);
  }
  return { ok: true, rows: [...rows.values()] };
}

const sideOf = (row: Record<string, any>, segmentId: string): FlightSide => (row.departure_segment_id === segmentId ? "departure" : "arrival");

/** Does this layover have another time than the flight, on the side they share? A time the flight does not have is no disagreement. */
function disagrees(row: Record<string, any>, flight: FlightSegment): boolean {
  const side = sideOf(row, flight.id);
  const at = side === "arrival" ? bestKnownArrival(flight).at : bestKnownDeparture(flight).at;
  if (at === null) return false;
  const mine = Date.parse(String(side === "arrival" ? row.arrival_time : row.departure_time));
  return !Number.isFinite(mine) || Math.abs(mine - Date.parse(at)) >= 60_000;
}

/**
 * A flight was edited or cancelled in the trip: move the caller's own active layovers on it.
 * `sides` narrows the answer to the times the caller changed; without it, whatever moved.
 */
export async function followFlightChange(
  db: SupabaseClient,
  a: { before: FlightSegment; after: FlightSegment; actorUserId: string; sides?: readonly FlightSide[] },
  opts: Pick<ApplyOptions, "nowMs" | "afterSync">,
): Promise<FollowReport> {
  const { before, after, actorUserId } = a;
  const changes = flightChanges(before, after);
  const cancelled = changes.status?.to === "cancelled";
  const moved = new Set<FlightSide>();
  if (cancelled || changes.arrivalMovedMinutes !== null) moved.add("arrival");
  if (cancelled || changes.departureMovedMinutes !== null) moved.add("departure");
  const asked = new Set<FlightSide>([...moved, ...(a.sides ?? [])]);
  if (asked.size === 0) return { ok: true, layovers: NO_LAYOVERS }; // a leg, a label: nothing a layover follows
  try {
    if (!await layoversFollowFlights(db)) return { ok: true, layovers: NO_LAYOVERS };
    const own = await readLinkedLayovers(db, after.id, "own", actorUserId);
    if (!own.ok) return { ok: false, reason: "layovers_unreadable", layovers: NO_LAYOVERS };
    const concerned = own.rows.filter((r) => asked.has(sideOf(r, after.id)));
    const rows = concerned.filter((r) => r.status === "active" && moved.has(sideOf(r, after.id)));
    const outcome: SegmentOutcome = { segmentId: after.id, tripId: after.tripId, recorded: true, duplicate: false, changes, replan: [], sessions: [] };
    await recalculateLinkedSessions(db, outcome, { rows, before, after, changes, source: "traveller", observedAt: new Date(opts.nowMs).toISOString() }, { ...opts, cause: "flightEdit" });
    for (const s of outcome.sessions) {
      if (s.syncRefusal) logger.info({ sessionId: s.sessionId, segmentId: after.id, side: s.role, refusal: s.syncRefusal }, "a layover kept its times: the flight's new ones do not make a layover");
    }
    const followed = new Set(outcome.sessions.filter((s) => s.synced).map((s) => s.sessionId));
    return { ok: true, layovers: { updated: followed.size, notUpdated: concerned.filter((r) => !followed.has(String(r.id)) && disagrees(r, after)).length } };
  } catch (err) {
    logger.warn({ err, segmentId: after.id }, "following a changed flight threw — the flight is saved, its layovers may still have the old times");
    return { ok: false, reason: "layovers_unreadable", layovers: NO_LAYOVERS };
  }
}

/**
 * The same counts without moving anything: the answer to a request that was already carried out (the
 * kernel recognised its Idempotency-Key). The caller's layovers that have the flight's times did follow it.
 */
export async function layoversOnFlight(db: SupabaseClient, a: { flight: FlightSegment; actorUserId: string; sides: readonly FlightSide[] }): Promise<FollowReport> {
  try {
    if (!await layoversFollowFlights(db)) return { ok: true, layovers: NO_LAYOVERS };
    const own = await readLinkedLayovers(db, a.flight.id, "own", a.actorUserId);
    if (!own.ok) return { ok: false, reason: "layovers_unreadable", layovers: NO_LAYOVERS };
    const concerned = own.rows.filter((r) => a.sides.includes(sideOf(r, a.flight.id)));
    const behind = concerned.filter((r) => disagrees(r, a.flight)).length;
    return { ok: true, layovers: { updated: concerned.length - behind, notUpdated: behind } };
  } catch (err) {
    logger.warn({ err, segmentId: a.flight.id }, "layovers linked to a flight could not be counted");
    return { ok: false, reason: "layovers_unreadable", layovers: NO_LAYOVERS };
  }
}

/** A live layover that is about to lose a flight. */
interface LosingLayover { sessionId: string; userId: string; side: FlightSide }
/** `own` is null when the caller's own could not be read. That others' could not is logged where it happened and is not in here: it would tell the caller that there may be some. */
export interface LayoversLosingFlight { own: LosingLayover[] | null; others: LosingLayover[] }

/** The live layovers a flight is about to leave behind. Read BEFORE the removal: afterwards nothing links them. */
export async function layoversLosingFlight(db: SupabaseClient, segmentId: string, callerId: string): Promise<LayoversLosingFlight> {
  const read = async (whose: "own" | "others"): Promise<LosingLayover[] | null> => {
    try {
      const linked = await readLinkedLayovers(db, segmentId, whose, callerId);
      return linked.ok ? linked.rows.map((r) => ({ sessionId: String(r.id), userId: String(r.user_id), side: sideOf(r, segmentId) })) : null;
    } catch (err) {
      logger.warn({ err, segmentId, whose }, "layovers linked to a flight could not be read before its removal");
      return null;
    }
  };
  if (!await layoversFollowFlights(db)) return { own: [], others: [] };
  return { own: await read("own"), others: (await read("others")) ?? [] };
}

/**
 * The flight is gone and the database has unlinked its layovers. Each one's history says which flight it
 * lost and on which side, whoever owns it; the event is the layover owner's own, and names nobody.
 * `session_updated` is the type the CHECK on layover_events accepts for a change to a session that was not
 * the traveller's own edit. What is returned is about the caller's own layovers only.
 */
export async function noteFlightRemoved(db: SupabaseClient, flight: FlightSegment, losing: LayoversLosingFlight): Promise<{ ok: boolean; unlinked: number }> {
  for (const l of [...(losing.own ?? []), ...losing.others]) {
    try {
      await emitLayoverEvent(db, l.sessionId, l.userId, "session_updated", {
        flightRemoved: { segmentId: flight.id, side: l.side, designator: flight.designator, departureAirport: flight.departureAirport, arrivalAirport: flight.arrivalAirport },
      });
    } catch (err) {
      logger.warn({ err, sessionId: l.sessionId, segmentId: flight.id }, "a layover lost its flight and its history does not say so");
    }
  }
  return { ok: losing.own !== null, unlinked: losing.own?.length ?? 0 };
}
