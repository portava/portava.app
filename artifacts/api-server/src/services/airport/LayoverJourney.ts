/**
 * LayoverJourney: where a layover sits in the trip it is part of (census-trips
 * TR425 "Layover nested in journey"; Layover spec §25 "Trips: ... show Layover
 * card/status").
 *
 * PLACEMENT IS DERIVED. IT IS NOT STORED AND IT IS NOT GUESSED. A session points
 * at two Trips flights (3827) and a flight points at a leg of its trip (2782
 * `leg_id`). Which part of the trip the layover is in follows from those two
 * and from nothing else. The same airport or a time that would fit says nothing
 * here: two legs of one trip can share both.
 *
 *   within_leg      both flights carry the same leg: one leg, flown with a connection
 *   between_legs    two legs that meet: the first ends in the stage the second leaves
 *   one_leg         only one flight carries a leg, or only one flight is linked and does
 *   legs_disagree   two legs that do not meet
 *   no_leg          flights are linked and none of them carries a leg
 *   flight_removed  the layover was linked to a flight that is no longer there
 *   not_linked      no flight is linked
 *   unknown         what decides it could not be read: the trip's legs, when a flight
 *                   carries one, or whether a flight was removed
 *
 * A LEG COUNTS ONLY WHEN IT IS THE FLIGHT'S OWN TRIP'S. The foreign key on
 * `leg_id` says that the leg exists, not whose it is, so a row can name a leg of
 * another trip. Such a leg is left out: it is not a part of this trip, and it
 * may be a trip the reader cannot see.
 *
 * A LAYOVER IS ONE PERSON'S. The flights belong to the trip and everybody in it
 * sees them. A session is read here for its own traveller only, and a write
 * reaches only their own, while it is active.
 *
 * A READ THAT FAILED IS SAID. It is a refusal, or a named entry in
 * `degradedReasons`, or the placement `unknown`. It is never an empty list and
 * never `no_leg`.
 *
 * Everything here needs `layover_flight_connections_enabled` (3827's columns);
 * the routes check it on every request.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { isAcceptedMembership, requireTripMember, TripAccessUnavailableError } from "../../lib/http.js";
import { retainedAccessOf } from "../../lib/tripRetainedRecordGuard.js";
import {
  bestKnownArrival, bestKnownDeparture, readFlightSegmentsByIds, readTripFlightSegments, type FlightSegment,
} from "../../domain/trips/services/TripFlightSegments.js";
import { lookupByIata, type AirportProfile } from "./AirportProfileService.js";
import { detectConnections, isDeletedTrip, proposeLink, TRIP_GONE, type LinkRefusal } from "./LayoverConnectionDetection.js";
import {
  LAYOVER_LIVE_SESSION_STATUSES, linkSessionToFlights, readLinkedSession, readLiveConnectionSessions,
  readLiveSessionForConnection, readLiveSessionsInTrip, unlinkSessionFromTrip,
  type LayoverConnectionType, type LayoverSession, type LinkedSession, type SessionConnection,
} from "./LayoverSessionService.js";
import { resolveSessionAirport } from "./LayoverSnapshot.js";

const logger = rootLogger.child({ service: "LayoverJourney" });

const text = (v: unknown): string | null => (typeof v === "string" && v.trim().length > 0 ? v.trim() : null);
const instant = (v: unknown): string | null => {
  const ms = typeof v === "string" ? Date.parse(v) : Number.NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
/** Two instants a traveller reads as the same time (LayoverFlightLinkSync counts a layover that has other times by the same minute). */
const sameMinute = (a: string, b: string): boolean => Math.abs(Date.parse(a) - Date.parse(b)) < 60_000;

// ── the trip's legs ──────────────────────────────────────────────────────────

export interface TripLeg {
  id: string;
  /** Whose structure it is. Compared with the flight's trip, never sent. */
  tripId: string;
  legType: string;
  fromStageId: string;
  toStageId: string;
  /** The stage's city when it is known, else the kind of stage it is. Never made up. */
  fromLabel: string | null;
  toLabel: string | null;
  startsAt: string | null;
  endsAt: string | null;
}

/** A leg as it is sent. */
export type LegView = Omit<TripLeg, "tripId">;

export function legView(leg: TripLeg): LegView {
  const { tripId: _tripId, ...view } = leg;
  return view;
}

export type TripLegsRead =
  | { ok: true; legs: TripLeg[]; /** false: a city's name could not be read, so its label is the kind of stage. */ labelsRead: boolean }
  | { ok: false; table: "trip_legs" | "trip_stages"; message: string };

/** The canonical rows whose own name is a city's (lib/inputAssistance/geoResolver.ts CITY_KINDS). */
const CITY_KINDS: ReadonlySet<string> = new Set(["city", "town", "municipality"]);

interface StageRow { id: string; stage_type: string | null; city_id: string | null; place_id: string | null }

/**
 * What each stage is called: the city it is in, else the kind of stage. A stage
 * anchored to a place gives that place's CITY and not its name, because the
 * place of a lodging stage is where somebody sleeps.
 */
async function stageLabels(db: SupabaseClient, stages: readonly StageRow[]): Promise<{ labels: Map<string, string | null>; read: boolean }> {
  const cityOf = new Map<string, string>();
  let read = true;
  const cityIds = [...new Set(stages.flatMap((s) => (s.city_id ? [s.city_id] : [])))];
  if (cityIds.length > 0) {
    const { data, error } = await db.from("canonical_locations").select("id, kind, name, city").in("id", cityIds);
    if (error) { logger.warn({ err: error }, "the cities of a trip's stages could not be read"); read = false; }
    for (const r of (data ?? []) as Array<Record<string, unknown>>) {
      const name = CITY_KINDS.has(String(r.kind ?? "").toLowerCase()) ? text(r.name) : text(r.city);
      if (name) cityOf.set(String(r.id), name);
    }
  }
  const placeIds = [...new Set(stages.flatMap((s) => (s.place_id ? [s.place_id] : [])))];
  if (placeIds.length > 0) {
    const { data, error } = await db.from("places").select("id, city").in("id", placeIds);
    if (error) { logger.warn({ err: error }, "the places of a trip's stages could not be read"); read = false; }
    for (const r of (data ?? []) as Array<Record<string, unknown>>) {
      const name = text(r.city);
      if (name) cityOf.set(String(r.id), name);
    }
  }
  return { read, labels: new Map(stages.map((s) => [s.id, cityOf.get(s.city_id ?? s.place_id ?? "") ?? text(s.stage_type)])) };
}

/** A trip's legs with the names of the stages they join. An unreadable table is `ok: false`, never "this trip has no legs". */
export async function readTripLegs(db: SupabaseClient, tripId: string): Promise<TripLegsRead> {
  const { data: legRows, error: legsError } = await db
    .from("trip_legs")
    .select("id, trip_id, from_stage_id, to_stage_id, leg_type, starts_at, ends_at")
    .eq("trip_id", tripId)
    .order("starts_at", { ascending: true, nullsFirst: false });
  if (legsError) {
    logger.warn({ err: legsError, tripId }, "a trip's legs could not be read");
    return { ok: false, table: "trip_legs", message: String(legsError.message ?? "trip_legs unreadable") };
  }
  const rows = (legRows ?? []) as Array<Record<string, unknown>>;
  if (rows.length === 0) return { ok: true, legs: [], labelsRead: true };
  const { data: stageRows, error: stagesError } = await db
    .from("trip_stages")
    .select("id, stage_type, city_id, place_id")
    .eq("trip_id", tripId);
  if (stagesError) {
    logger.warn({ err: stagesError, tripId }, "a trip's stages could not be read");
    return { ok: false, table: "trip_stages", message: String(stagesError.message ?? "trip_stages unreadable") };
  }
  const { labels, read } = await stageLabels(db, (stageRows ?? []) as StageRow[]);
  return {
    ok: true,
    labelsRead: read,
    legs: rows.map((r) => ({
      id: String(r.id),
      tripId: String(r.trip_id),
      legType: String(r.leg_type ?? "other"),
      fromStageId: String(r.from_stage_id),
      toStageId: String(r.to_stage_id),
      fromLabel: labels.get(String(r.from_stage_id)) ?? null,
      toLabel: labels.get(String(r.to_stage_id)) ?? null,
      startsAt: instant(r.starts_at),
      endsAt: instant(r.ends_at),
    })),
  };
}

// ── placement ────────────────────────────────────────────────────────────────

export const PLACEMENT_STATUSES = [
  "within_leg", "between_legs", "one_leg", "legs_disagree", "no_leg", "flight_removed", "not_linked", "unknown",
] as const;
export type PlacementStatus = (typeof PLACEMENT_STATUSES)[number];

export interface Placement {
  status: PlacementStatus;
  arrivalLeg: LegView | null;
  departureLeg: LegView | null;
  /** The stage two legs meet in; null in every other case. */
  stageId: string | null;
}

export type LegsById = ReadonlyMap<string, TripLeg>;

export interface PlacementInput {
  /** The flights as they were read. null: none on that side. */
  arrival: Pick<FlightSegment, "tripId" | "legId"> | null;
  departure: Pick<FlightSegment, "tripId" | "legId"> | null;
  /** The layover was linked to a flight that is no longer there. null: that could not be read. */
  flightGone?: boolean | null;
  /** The trip's legs. null: they could not be read. */
  legs: LegsById | null;
}

/** Where a layover sits in its trip. PURE, and from the flights' `legId` only (see the header). */
export function placementOf(input: PlacementInput): Placement {
  const { arrival, departure, legs } = input;
  const legOf = (f: PlacementInput["arrival"]): TripLeg | null => {
    const leg = f?.legId ? legs?.get(f.legId) : undefined;
    return leg && leg.tripId === f?.tripId ? leg : null;
  };
  const from = legOf(arrival);
  const to = legOf(departure);
  const placed = (status: PlacementStatus, stageId: string | null = null): Placement =>
    ({ status, arrivalLeg: from && legView(from), departureLeg: to && legView(to), stageId });

  if (input.flightGone) return placed("flight_removed");
  if (input.flightGone === null) return placed("unknown");
  if (!arrival && !departure) return placed("not_linked");
  if (legs === null && (arrival?.legId || departure?.legId)) return placed("unknown");
  if (!from && !to) return placed("no_leg");
  if (!from || !to) return placed("one_leg");
  if (from.id === to.id) return placed("within_leg");
  if (from.toStageId === to.fromStageId) return placed("between_legs", from.toStageId);
  return placed("legs_disagree");
}

// ── the flights a layover is linked to ───────────────────────────────────────

export interface LinkedFlights {
  arrival: FlightSegment | null;
  departure: FlightSegment | null;
  /** A flight the layover was linked to is no longer in its trip. null: it could not be read whether one was. */
  gone: boolean | null;
}

/**
 * The flights a session is linked to, out of its trip's own. PURE.
 *
 * WHAT "GONE" RESTS ON. Removing a flight empties the session's column (3827, ON
 * DELETE SET NULL), so an empty side has to be read with what the row still
 * says. `connection_type` is written with a PAIR and only with a pair: beside an
 * empty side it means that one of the two was removed. A layover linked to one
 * flight on purpose has none. And an id that is still there but names no flight
 * of this trip is a link that no longer holds either. How the layover was started
 * says nothing: one that was started from the trip's flights can be on none
 * because its traveller took it off them. Its history knows (`linkedNow`).
 */
export function linkedFlights(
  link: Pick<SessionConnection, "arrivalSegmentId" | "departureSegmentId" | "connectionType">,
  flights: readonly FlightSegment[],
): LinkedFlights {
  const find = (id: string | null): FlightSegment | null => (id === null ? null : flights.find((f) => f.id === id) ?? null);
  const arrival = find(link.arrivalSegmentId);
  const departure = find(link.departureSegmentId);
  const named = (link.arrivalSegmentId !== null && !arrival) || (link.departureSegmentId !== null && !departure);
  const pairBroken = link.connectionType !== null && (!arrival || !departure);
  return { arrival, departure, gone: named || pairBroken };
}

export interface AgreementSide {
  /** The flight's best-known time; null when nobody knows it. */
  flight: string | null;
  /** The time the layover counts with. */
  layover: string;
}

export interface Agreement {
  /** No linked flight says another time than the layover. A flight whose time is unknown says none: `flight` is null on its side. */
  inSync: boolean;
  arrival: AgreementSide | null;
  departure: AgreementSide | null;
}

/** Whether the layover still counts with the times of its flights. PURE. */
export function agreementOf(
  session: Pick<LayoverSession, "arrivalTime" | "departureTime">,
  linked: Pick<LinkedFlights, "arrival" | "departure">,
): Agreement {
  const side = (flight: string | null, layover: string): AgreementSide => ({ flight, layover: instant(layover) ?? layover });
  const arrival = linked.arrival ? side(bestKnownArrival(linked.arrival).at, session.arrivalTime) : null;
  const departure = linked.departure ? side(bestKnownDeparture(linked.departure).at, session.departureTime) : null;
  const agrees = (s: AgreementSide | null): boolean => s === null || s.flight === null || sameMinute(s.flight, s.layover);
  return { inSync: agrees(arrival) && agrees(departure), arrival, departure };
}

// ── suggestions ──────────────────────────────────────────────────────────────

/** A flight whose time is further than this from the layover's belongs to another journey. */
export const CANDIDATE_NEAR_MS = 24 * 3_600_000;
export const MAX_CANDIDATES = 12;
/** Trips other than the layover's own that are looked through, nearest in time first. */
const MAX_OTHER_TRIPS = 5;

/** One trip's flights, as far as suggestions need them. */
export interface TripFlights {
  tripId: string;
  title: string | null;
  flights: FlightSegment[];
}

export interface JourneyCandidate {
  tripId: string;
  tripTitle: string | null;
  arrivalSegment: FlightSegment | null;
  departureSegment: FlightSegment | null;
}

const pairKey = (arrivalId: string, departureId: string): string => `${arrivalId}:${departureId}`;

/**
 * The flights this layover could be linked to, out of the traveller's own trips
 * (in the order given). PURE.
 *
 * A connection is offered whole. A single flight is offered only when it is not
 * half of a connection that was offered, or that another of the traveller's live
 * layovers holds. What would change nothing is left out.
 */
export function journeyCandidates(input: {
  session: Pick<LayoverSession, "arrivalTime" | "departureTime" | "boardingTime">;
  iata: string;
  userId: string;
  linked: Pick<LinkedFlights, "arrival" | "departure">;
  trips: readonly TripFlights[];
  /** `arrival:departure` ids that another live layover of this traveller holds. */
  pairsInUse: ReadonlySet<string>;
  nowMs: number;
}): JourneyCandidate[] {
  const { session, iata, linked } = input;
  const out: JourneyCandidate[] = [];
  for (const trip of input.trips) {
    // Without the cancelled ones, so that a flight somebody was rebooked on is found behind the one it replaces.
    const flights = trip.flights.filter((f) => f.status !== "cancelled");
    const offers: Array<{ candidate: JourneyCandidate; rank: [number, number, number, number] }> = [];
    const spoken = new Set<string>();
    const offer = (arrival: FlightSegment | null, departure: FlightSegment | null): void => {
      const settle = (): void => { for (const f of [arrival, departure]) if (f) spoken.add(f.id); };
      if (arrival && departure && input.pairsInUse.has(pairKey(arrival.id, departure.id))) { settle(); return; }
      const proposal = proposeLink({ session, iata, arrival, departure, nowMs: input.nowMs });
      if (!proposal.ok) return;
      const isLinked = (arrival?.id ?? null) === (linked.arrival?.id ?? null) && (departure?.id ?? null) === (linked.departure?.id ?? null);
      if (isLinked && sameMinute(proposal.arrivalTime, session.arrivalTime) && sameMinute(proposal.departureTime, session.departureTime)) { settle(); return; }
      const distance = Math.min(
        arrival ? Math.abs(Date.parse(proposal.arrivalTime) - Date.parse(session.arrivalTime)) : Number.POSITIVE_INFINITY,
        departure ? Math.abs(Date.parse(proposal.departureTime) - Date.parse(session.departureTime)) : Number.POSITIVE_INFINITY,
      );
      if (!isLinked && distance > CANDIDATE_NEAR_MS) return;
      settle();
      const mine = [arrival, departure].every((f) => !f || f.createdBy === input.userId);
      offers.push({
        candidate: { tripId: trip.tripId, tripTitle: trip.title, arrivalSegment: arrival, departureSegment: departure },
        rank: [isLinked ? 0 : 1, arrival && departure ? 0 : 1, mine ? 0 : 1, distance],
      });
    };
    for (const c of detectConnections(flights)) if (c.airport === iata) offer(c.arrivalSegment, c.departureSegment);
    for (const f of flights) {
      if (spoken.has(f.id)) continue;
      if (f.arrivalAirport === iata) offer(f, null);
      else if (f.departureAirport === iata) offer(null, f);
    }
    offers.sort((a, b) => a.rank.map((v, i) => v - b.rank[i]!).find((d) => d !== 0) ?? 0);
    out.push(...offers.map((o) => o.candidate));
  }
  return out.slice(0, MAX_CANDIDATES);
}

// ── I/O: the pieces ──────────────────────────────────────────────────────────

type Unread = { ok: false; message: string };

/** The airport a session is at, as far as anybody knows it. No row and no known code is `airport: null`, never the stand-in profile's UTC. */
interface SessionAirport { airport: AirportProfile | null; iata: string | null; city: string | null }

async function airportOf(db: SupabaseClient, session: LayoverSession): Promise<({ ok: true } & SessionAirport) | Unread> {
  const resolved = await resolveSessionAirport(db, session);
  if (!resolved.ok) return { ok: false, message: resolved.message };
  let airport: AirportProfile | null = resolved.airport;
  if (!airport.id) {
    const code = text(session.manualIata)?.toUpperCase() ?? null;
    if (!code || code === "UNK") return { ok: true, airport: null, iata: null, city: text(session.manualCity) };
    const looked = await lookupByIata(db, code);
    if (looked.kind === "degraded") return { ok: false, message: "airport_profiles unreadable" };
    airport = looked.value.airport;
    if (!airport) return { ok: true, airport: null, iata: code, city: text(session.manualCity) };
  }
  const city = airport.city && airport.city !== "Unknown" ? airport.city : text(session.manualCity);
  return { ok: true, airport, iata: airport.iataCode.toUpperCase(), city };
}

/** `flights`, and any linked one that the trip's capped list left out. A flight of another trip is not added: it is not this trip's. */
async function withFlightsNamed(
  db: SupabaseClient, tripId: string, flights: readonly FlightSegment[], ids: ReadonlyArray<string | null>,
): Promise<{ ok: true; flights: FlightSegment[] } | Unread> {
  const known = new Set(flights.map((f) => f.id));
  const missing = ids.filter((id): id is string => id !== null && !known.has(id));
  if (missing.length === 0) return { ok: true, flights: [...flights] };
  const read = await readFlightSegmentsByIds(db, missing);
  if (!read.ok) return read;
  return { ok: true, flights: [...flights, ...read.segments.filter((f) => f.tripId === tripId)] };
}

/**
 * `linkedFlights`, and for a layover that is linked to nothing its own history. Its row cannot say why: a layover on ONE
 * flight has no `connection_type`, so once that flight is removed it looks like one that never had a flight, or that its
 * traveller took off it. What happened to its links last does say it: `flightRemoved` (LayoverFlightLinkSync), or
 * `flightLink`, the traveller's own word (LayoverSessionService). So a flight that was removed does not come back after
 * they have linked the layover to another one, moved it to another trip or taken it out of this one.
 */
async function linkedNow(db: SupabaseClient, link: SessionConnection, flights: readonly FlightSegment[]): Promise<LinkedFlights> {
  const linked = linkedFlights(link, flights);
  if (linked.gone || link.arrivalSegmentId !== null || link.departureSegmentId !== null) return linked;
  const { data, error } = await db
    .from("layover_events")
    .select("metadata")
    .eq("session_id", link.sessionId)
    .or("metadata->flightLink.not.is.null,metadata->flightRemoved.not.is.null")
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) logger.warn({ err: error, sessionId: link.sessionId }, "whether this layover lost a flight could not be read");
  const last = ((data ?? []) as Array<{ metadata?: { flightRemoved?: unknown } | null }>)[0];
  return { ...linked, gone: error ? null : Boolean(last?.metadata?.flightRemoved) };
}

/** The legs two flights could be placed by. They are read only when one of the flights names a leg. */
async function legsFor(db: SupabaseClient, tripId: string, flights: ReadonlyArray<FlightSegment | null>): Promise<{ ok: true; legs: LegsById } | Unread> {
  if (!flights.some((f) => f?.legId)) return { ok: true, legs: new Map() };
  const read = await readTripLegs(db, tripId);
  if (!read.ok) return { ok: false, message: read.message };
  return { ok: true, legs: new Map(read.legs.map((l) => [l.id, l])) };
}

interface MyTrip { id: string; title: string | null; status: string | null }

/** The trip, when `userId` is an accepted member of it; null when they are not. */
async function tripOfMember(db: SupabaseClient, tripId: string, userId: string): Promise<{ ok: true; trip: MyTrip | null } | Unread> {
  try {
    if (!await requireTripMember(db, tripId, userId)) return { ok: true, trip: null };
  } catch (err) {
    if (err instanceof TripAccessUnavailableError) return { ok: false, message: err.message };
    throw err;
  }
  const { data, error } = await db.from("trips").select("id, title, status").eq("id", tripId).maybeSingle();
  if (error) return { ok: false, message: String(error.message ?? "trips unreadable") };
  return { ok: true, trip: data ? { id: String(data.id), title: text(data.title), status: text(data.status) } : null };
}

/** A trip that is not going to happen. Its end date does not decide: the flight home can leave on the day after it. */
const tripIsOff = (status: string | null): boolean => status === "cancelled" || isDeletedTrip(status);

/**
 * The trips `userId` is an accepted member of and may change, and apart from them those whose record is all they have
 * back (tripRetainedRecordGuard.ts): the attach refuses these. An owner has no membership row of their own, and a row,
 * where there is one, decides (requireTripMember).
 */
async function myTrips(db: SupabaseClient, userId: string): Promise<{ ok: true; ids: string[]; recordOnly: ReadonlySet<string> } | Unread> {
  const { data: memberRows, error: membersError } = await db
    .from("trip_members")
    .select("trip_id, role, status, permissions")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(1000);
  if (membersError) return { ok: false, message: String(membersError.message ?? "trip_members unreadable") };
  const { data: ownedRows, error: ownedError } = await db
    .from("trips")
    .select("id")
    .eq("owner_id", userId)
    .order("created_at", { ascending: false })
    .limit(1000);
  if (ownedError) return { ok: false, message: String(ownedError.message ?? "trips unreadable") };
  const rows = (memberRows ?? []) as Array<{ trip_id: string; role: string; status: string | null; permissions?: unknown }>;
  const decided = new Set(rows.map((r) => r.trip_id));
  const recordOnly = new Set(rows.filter((r) => retainedAccessOf(r) === "retained_record_only").map((r) => r.trip_id));
  return {
    ok: true,
    recordOnly,
    ids: [
      ...rows.filter((r) => isAcceptedMembership(r) && !recordOnly.has(r.trip_id)).map((r) => r.trip_id),
      ...((ownedRows ?? []) as Array<{ id: string }>).map((r) => r.id).filter((id) => !decided.has(id)),
    ],
  };
}

const TIME_COLUMNS = "trip_id, planned_departure_at, planned_arrival_at, estimated_departure_at, estimated_arrival_at";

/** What suggestions are made from: the traveller's trips with a flight at this airport near the layover, and the pairs that are taken. */
interface CandidatePool { trips: TripFlights[]; pairsInUse: Set<string> }

async function readCandidatePool(
  db: SupabaseClient,
  args: {
    userId: string;
    sessionId: string;
    iata: string;
    arrivalTime: string;
    departureTime: string;
    /** The layover's own trip, whose flights have been read. It comes first. */
    own: { trip: MyTrip; flights: FlightSegment[] } | null;
  },
): Promise<({ ok: true } & CandidatePool) | Unread> {
  const mine = await myTrips(db, args.userId);
  if (!mine.ok) return mine;
  const others = [...new Set(mine.ids)].filter((id) => id !== args.own?.trip.id);
  const nearest = new Map<string, number>();
  const note = (row: Record<string, unknown>, flightTime: unknown, layoverTime: string): void => {
    const distance = Math.abs(Date.parse(String(flightTime ?? "")) - Date.parse(layoverTime));
    if (!(distance <= CANDIDATE_NEAR_MS)) return; // NaN too: a flight without a time is near nothing
    const id = String(row.trip_id);
    nearest.set(id, Math.min(distance, nearest.get(id) ?? Number.POSITIVE_INFINITY));
  };
  for (let i = 0; i < others.length; i += 64) {
    const ids = others.slice(i, i + 64);
    const { data: landing, error: landingError } = await db
      .from("trip_transport_segments").select(TIME_COLUMNS).in("trip_id", ids).eq("mode", "flight").eq("arrival_airport_iata", args.iata).limit(1000);
    if (landingError) return { ok: false, message: String(landingError.message ?? "trip_transport_segments unreadable") };
    for (const r of (landing ?? []) as Array<Record<string, unknown>>) note(r, r.estimated_arrival_at ?? r.planned_arrival_at, args.arrivalTime);
    const { data: leaving, error: leavingError } = await db
      .from("trip_transport_segments").select(TIME_COLUMNS).in("trip_id", ids).eq("mode", "flight").eq("departure_airport_iata", args.iata).limit(1000);
    if (leavingError) return { ok: false, message: String(leavingError.message ?? "trip_transport_segments unreadable") };
    for (const r of (leaving ?? []) as Array<Record<string, unknown>>) note(r, r.estimated_departure_at ?? r.planned_departure_at, args.departureTime);
  }
  const near = [...nearest.entries()].sort(([a, x], [b, y]) => x - y || a.localeCompare(b)).map(([id]) => id);
  const trips: TripFlights[] = args.own && !tripIsOff(args.own.trip.status) && !mine.recordOnly.has(args.own.trip.id)
    ? [{ tripId: args.own.trip.id, title: args.own.trip.title, flights: args.own.flights }]
    : [];
  if (near.length > 0) {
    const { data: tripRows, error: tripsError } = await db.from("trips").select("id, title, status").in("id", near.slice(0, 64));
    if (tripsError) return { ok: false, message: String(tripsError.message ?? "trips unreadable") };
    const byId = new Map(((tripRows ?? []) as Array<Record<string, unknown>>).map((r) => [String(r.id), r]));
    const on = near.filter((id) => byId.has(id) && !tripIsOff(text(byId.get(id)?.status))).slice(0, MAX_OTHER_TRIPS);
    const reads = await Promise.all(on.map((id) => readTripFlightSegments(db, id)));
    for (const [i, read] of reads.entries()) {
      if (!read.ok) return read;
      trips.push({ tripId: on[i]!, title: text(byId.get(on[i]!)?.title), flights: read.segments });
    }
  }
  const here = trips.flatMap((t) => t.flights).filter((f) => f.arrivalAirport === args.iata || f.departureAirport === args.iata);
  const held = await readLiveConnectionSessions(db, args.userId, here.map((f) => f.id));
  if (!held.ok) return held;
  const pairsInUse = new Set(held.connections.flatMap((c) =>
    (c.sessionId !== args.sessionId && c.arrivalSegmentId && c.departureSegmentId ? [pairKey(c.arrivalSegmentId, c.departureSegmentId)] : [])));
  return { ok: true, trips, pairsInUse };
}

// ── endpoint 1: what a trip says about its layovers ──────────────────────────

export interface RunningLayover {
  sessionId: string;
  status: LayoverSession["status"];
  state: SessionConnection["state"];
  iata: string | null;
  city: string | null;
  arrivalTime: string;
  departureTime: string;
  /** The airport's own zone; null when it is not known. */
  timezone: string | null;
  /** `connections[].key` of the pair it is linked to. */
  connectionKey: string | null;
  /** The flights it is linked to as they are now, also when only one is, or when the two make no connection any more. */
  arrivalFlight: FlightSegment | null;
  departureFlight: FlightSegment | null;
  placement: Placement;
  /** The traveller has landed and not left: this stretch of the trip is the layover's now. */
  handedOver: boolean;
}

export interface TripNesting {
  legs: LegView[];
  /** Where a pair of this trip's flights sits. */
  placementOfPair(arrival: FlightSegment, departure: FlightSegment): Placement;
  running: RunningLayover[];
  degradedReasons: string[];
}

export type TripNestingRead =
  | { ok: true; nesting: TripNesting }
  | { ok: false; reason: "sessions_unreadable" | "segments_unreadable"; message: string };

/**
 * The trip's legs, where each layover sits among them, and the caller's OWN live
 * layovers in this trip. `flights` are the trip's, as detection read them.
 *
 * The legs are an addition to the connections and never take them down: when
 * they cannot be read, that is a `degradedReasons` entry and a flight with a leg
 * is placed `unknown`. The caller's sessions are not: a list without them would
 * say that no layover is running.
 */
export async function readTripNesting(
  db: SupabaseClient,
  args: { userId: string; tripId: string; flights: readonly FlightSegment[]; nowMs: number },
): Promise<TripNestingRead> {
  const [legsRead, sessionsRead] = await Promise.all([readTripLegs(db, args.tripId), readLiveSessionsInTrip(db, args.userId, args.tripId)]);
  if (!sessionsRead.ok) return { ok: false, reason: "sessions_unreadable", message: sessionsRead.message };
  const degraded = new Set<string>();
  if (!legsRead.ok) degraded.add(`${legsRead.table}_unreadable`);
  else if (!legsRead.labelsRead) degraded.add("leg_labels_unreadable");
  const legs: LegsById | null = legsRead.ok ? new Map(legsRead.legs.map((l) => [l.id, l])) : null;

  // The expiry sweep runs when a layover list is opened, so a row can still say `active` after its flight has gone.
  const live = sessionsRead.sessions.filter(({ session }) => Date.parse(session.departureTime) > args.nowMs);
  const flights = await withFlightsNamed(db, args.tripId, args.flights, live.flatMap(({ connection: c }) => [c.arrivalSegmentId, c.departureSegmentId]));
  if (!flights.ok) return { ok: false, reason: "segments_unreadable", message: flights.message };

  const running: RunningLayover[] = [];
  for (const { session, connection } of live) {
    const at = await airportOf(db, session);
    if (!at.ok) degraded.add("airport_profiles_unreadable");
    const linked = await linkedNow(db, connection, flights.flights);
    running.push({
      sessionId: session.id,
      status: session.status,
      state: connection.state,
      iata: at.ok ? at.iata : text(session.manualIata)?.toUpperCase() ?? null,
      city: at.ok ? at.city : text(session.manualCity),
      arrivalTime: instant(session.arrivalTime) ?? session.arrivalTime,
      departureTime: instant(session.departureTime) ?? session.departureTime,
      timezone: at.ok ? at.airport?.timezone ?? null : null,
      connectionKey: linked.arrival && linked.departure ? pairKey(linked.arrival.id, linked.departure.id) : null,
      arrivalFlight: linked.arrival,
      departureFlight: linked.departure,
      placement: placementOf({ arrival: linked.arrival, departure: linked.departure, flightGone: linked.gone, legs }),
      handedOver: isHandedOver(session, args.nowMs),
    });
  }
  return {
    ok: true,
    nesting: {
      legs: legsRead.ok ? legsRead.legs.map(legView) : [],
      placementOfPair: (arrival, departure) => placementOf({ arrival, departure, legs }),
      running,
      degradedReasons: [...degraded],
    },
  };
}

/** Landed, not left, and live. PURE. */
export function isHandedOver(session: Pick<LayoverSession, "status" | "arrivalTime" | "departureTime">, nowMs: number): boolean {
  return (LAYOVER_LIVE_SESSION_STATUSES as readonly string[]).includes(session.status)
    && Date.parse(session.arrivalTime) <= nowMs && nowMs < Date.parse(session.departureTime);
}

// ── endpoints 2, 3 and 7: the same, from the layover's side ──────────────────

export interface Journey {
  /** null: the layover is in no trip, or in one that was deleted or that its traveller is no longer a member of. */
  trip: { id: string; title: string | null } | null;
  placement: Placement;
  arrivalFlight: FlightSegment | null;
  departureFlight: FlightSegment | null;
  agreement: Agreement;
  candidates: JourneyCandidate[];
}

export type JourneyRefusal =
  | "session_unreadable" | "session_not_found" | "trip_unreadable" | "flights_unreadable" | "legs_unreadable" | "airport_unreadable";

export type JourneyRead =
  | { ok: true; journey: Journey }
  | { ok: false; reason: JourneyRefusal; message: string };

const TRY_AGAIN = "Please try again.";
const refuseRead = (reason: JourneyRefusal, message: string): { ok: false; reason: JourneyRefusal; message: string } => ({ ok: false, reason, message });

/** Linked to two flights that are going to fly, at their times: there is nothing left to choose. */
function isSettled(linked: LinkedFlights, agreement: Agreement): boolean {
  return linked.arrival !== null && linked.departure !== null && agreement.inSync
    && linked.arrival.status !== "cancelled" && linked.arrival.status !== "diverted" && linked.departure.status !== "cancelled";
}

/** Everything a journey is made of, read; what follows from it. PURE. */
function journeyOf(input: {
  trip: MyTrip | null;
  session: LayoverSession;
  linked: LinkedFlights;
  legs: LegsById;
  userId: string;
  iata: string | null;
  pool: CandidatePool | null;
  nowMs: number;
}): Journey {
  const { trip, session, linked } = input;
  return {
    trip: trip && { id: trip.id, title: trip.title },
    placement: placementOf({ arrival: linked.arrival, departure: linked.departure, flightGone: linked.gone, legs: input.legs }),
    arrivalFlight: linked.arrival,
    departureFlight: linked.departure,
    agreement: agreementOf(session, linked),
    candidates: input.pool && input.iata
      ? journeyCandidates({ session, iata: input.iata, userId: input.userId, linked, trips: input.pool.trips, pairsInUse: input.pool.pairsInUse, nowMs: input.nowMs })
      : [],
  };
}

/**
 * Which part of which trip one of the traveller's own layovers is, whether it
 * still counts with its flights' times, and which flights it could be linked to.
 *
 * A traveller who is no longer in the trip gets no trip, no flights and no legs:
 * those are the trip's, and the trip is no longer theirs to see. The same when
 * the trip was deleted. A layover that is over, or on its way back to the airport,
 * gets no suggestions: it cannot be linked any more.
 */
export async function readJourney(db: SupabaseClient, args: { sessionId: string; userId: string; nowMs: number }): Promise<JourneyRead> {
  const read = await readLinkedSession(db, args.sessionId, args.userId);
  if (!read.ok) return refuseRead("session_unreadable", `Your layover could not be loaded. ${TRY_AGAIN}`);
  if (!read.found) return refuseRead("session_not_found", "Session not found");
  return journeyOfSession(db, read.found, args);
}

async function journeyOfSession(db: SupabaseClient, { session, connection }: LinkedSession, args: { userId: string; nowMs: number }): Promise<JourneyRead> {
  let trip: MyTrip | null = null;
  if (session.tripId) {
    const mine = await tripOfMember(db, session.tripId, args.userId);
    if (!mine.ok) return refuseRead("trip_unreadable", `Your trip could not be checked just now. ${TRY_AGAIN}`);
    trip = mine.trip && !isDeletedTrip(mine.trip.status) ? mine.trip : null;
  }
  let flights: FlightSegment[] = [];
  let linked: LinkedFlights = { arrival: null, departure: null, gone: false };
  if (trip) {
    const own = await readTripFlightSegments(db, trip.id);
    const all = own.ok ? await withFlightsNamed(db, trip.id, own.segments, [connection.arrivalSegmentId, connection.departureSegmentId]) : own;
    if (!all.ok) return refuseRead("flights_unreadable", `This trip's flights could not be loaded. ${TRY_AGAIN}`);
    flights = all.flights;
    linked = await linkedNow(db, connection, flights);
  }
  const legs = await legsFor(db, trip?.id ?? "", [linked.arrival, linked.departure]);
  if (!legs.ok) return refuseRead("legs_unreadable", `The parts of this trip could not be loaded. ${TRY_AGAIN}`);

  let iata: string | null = null;
  let pool: CandidatePool | null = null;
  if (session.status === "active" && !isSettled(linked, agreementOf(session, linked))) {
    const at = await airportOf(db, session);
    if (!at.ok) return refuseRead("airport_unreadable", `Airport details could not be loaded. ${TRY_AGAIN}`);
    iata = at.iata;
    if (iata) {
      const found = await readCandidatePool(db, {
        userId: args.userId, sessionId: session.id, iata, arrivalTime: session.arrivalTime, departureTime: session.departureTime,
        own: trip ? { trip, flights } : null,
      });
      if (!found.ok) return refuseRead("flights_unreadable", `Your trips' flights could not be loaded. ${TRY_AGAIN}`);
      pool = found;
    }
  }
  return { ok: true, journey: journeyOf({ trip, session, linked, legs: legs.legs, userId: args.userId, iata, pool, nowMs: args.nowMs }) };
}

export type AttachRefusal =
  | JourneyRefusal | LinkRefusal
  | "session_not_active" | "trip_forbidden" | "trip_gone" | "flight_not_in_trip" | "airport_unknown" | "pair_in_use" | "write_failed";

export type AttachResult =
  | {
      ok: true;
      journey: Journey;
      /** The layover as it was, for the caller that works out what the new times change. */
      before: LayoverSession;
      session: LayoverSession;
      /** For the caller that puts the layover in the trip's plan. */
      airport: AirportProfile | null;
      /** The trip it was in before; it may be the same one. */
      previousTripId: string | null;
    }
  | { ok: false; reason: AttachRefusal; message: string; unknowns?: string[]; /** pair_in_use: the traveller's own layover that holds the two flights. */ otherSessionId?: string };

/**
 * Link one of the traveller's own ACTIVE layovers to flights of one of their
 * trips, and move its times to the flights' best-known ones. The same call
 * re-syncs a layover that is linked already, after its flight has moved.
 *
 * The layover is then linked to EXACTLY the flights named. A side that is not
 * named has no flight afterwards and keeps its time.
 *
 * Nothing the client says is taken for true but the ids. Everything is read
 * again, everything the answer needs is read BEFORE the write, and the write is
 * the last thing that can fail: a layover that was linked is never answered with
 * "could not be read". When the layover was changed meanwhile, all of it is decided again.
 */
export async function attachSessionToFlights(
  db: SupabaseClient,
  args: { sessionId: string; userId: string; tripId: string; arrivalSegmentId: string | null; departureSegmentId: string | null; nowMs: number },
  triesLeft = DECIDE_AGAIN,
): Promise<AttachResult> {
  const refuse = (reason: AttachRefusal, message: string, more: { unknowns?: string[]; otherSessionId?: string } = {}): AttachResult => ({ ok: false, reason, message, ...more });

  const read = await readLinkedSession(db, args.sessionId, args.userId);
  if (!read.ok) return refuse("session_unreadable", `Your layover could not be loaded. ${TRY_AGAIN}`);
  if (!read.found) return refuse("session_not_found", "Session not found");
  const { session, connection } = read.found;
  if (session.status !== "active") return refuse("session_not_active", notActiveMessage(session.status));

  const mine = await tripOfMember(db, args.tripId, args.userId);
  if (!mine.ok) return refuse("trip_unreadable", `Your trip could not be checked just now. ${TRY_AGAIN}`);
  const trip = mine.trip;
  if (!trip) return refuse("trip_forbidden", "That trip is not one you are a member of, so this layover cannot be linked to it.");
  if (isDeletedTrip(trip.status)) return refuse("trip_gone", TRIP_GONE);

  const listed = await readTripFlightSegments(db, trip.id);
  const all = listed.ok ? await withFlightsNamed(db, trip.id, listed.segments, [args.arrivalSegmentId, args.departureSegmentId]) : listed;
  if (!all.ok) return refuse("flights_unreadable", `This trip's flights could not be loaded. ${TRY_AGAIN}`);
  const pick = (id: string | null): FlightSegment | null => (id === null ? null : all.flights.find((f) => f.id === id) ?? null);
  const arrival = pick(args.arrivalSegmentId);
  const departure = pick(args.departureSegmentId);
  if ((!arrival && !departure) || (args.arrivalSegmentId !== null && !arrival) || (args.departureSegmentId !== null && !departure)) {
    return refuse("flight_not_in_trip", "No such flight on this trip");
  }

  const at = await airportOf(db, session);
  if (!at.ok) return refuse("airport_unreadable", `Airport details could not be loaded. ${TRY_AGAIN}`);
  if (!at.iata) return refuse("airport_unknown", "This layover has no known airport, so a flight cannot be matched to it.");
  const proposal = proposeLink({ session, iata: at.iata, arrival, departure, nowMs: args.nowMs });
  if (!proposal.ok) return refuse(proposal.reason, proposal.message, proposal.unknowns ? { unknowns: proposal.unknowns } : {});

  if (arrival && departure) {
    const held = await readLiveSessionForConnection(db, args.userId, arrival.id, departure.id);
    if (!held.ok) return refuse("session_unreadable", `Your layovers could not be checked. ${TRY_AGAIN}`);
    if (held.session && held.session.id !== session.id) return refuse("pair_in_use", PAIR_IN_USE, { otherSessionId: held.session.id });
  }
  const legs = await legsFor(db, trip.id, [arrival, departure]);
  if (!legs.ok) return refuse("legs_unreadable", `The parts of this trip could not be loaded. ${TRY_AGAIN}`);
  let pool: CandidatePool | null = null;
  if (!arrival || !departure) { // with both, nothing is left to suggest
    const found = await readCandidatePool(db, {
      userId: args.userId, sessionId: session.id, iata: at.iata, arrivalTime: proposal.arrivalTime, departureTime: proposal.departureTime,
      own: { trip, flights: all.flights },
    });
    if (!found.ok) return refuse("flights_unreadable", `Your trips' flights could not be loaded. ${TRY_AGAIN}`);
    pool = found;
  }

  const written = await linkSessionToFlights(db, session.id, args.userId, {
    tripId: trip.id,
    arrivalSegmentId: arrival?.id ?? null,
    departureSegmentId: departure?.id ?? null,
    connectionType: proposal.connectionType,
    arrivalTime: proposal.arrivalTime,
    departureTime: proposal.departureTime,
    boardingTime: proposal.boardingTime,
    // The one state that says "the flight you were waiting for is cancelled" (§5, DEPARTURE_CANCELLED). The overview
    // never overwrites it, so a traveller who was rebooked would keep it beside the flight they now wait for.
    ...(departure && connection.state === "CANCELLED" ? { state: "DETECTED" as const } : {}),
  }, {
    flightLink: { tripId: trip.id, previousTripId: session.tripId, arrivalSegmentId: arrival?.id ?? null, departureSegmentId: departure?.id ?? null },
  }, session);
  if (!written.ok) {
    if (written.refusal === "pair_in_use") return refuse("pair_in_use", PAIR_IN_USE);
    if (written.refusal === "flight_gone") return refuse("flight_not_in_trip", "No such flight on this trip");
    return refuse("write_failed", `Your layover could not be linked to these flights. ${TRY_AGAIN}`);
  }
  if (!written.linked) { // it ended, was moved or got other times while this was being decided
    return triesLeft > 0 ? attachSessionToFlights(db, args, triesLeft - 1) : refuse("write_failed", `Your layover could not be linked to these flights. ${TRY_AGAIN}`);
  }
  const now: LinkedSession = written.linked;
  return {
    ok: true,
    before: session,
    session: now.session,
    airport: at.airport,
    previousTripId: session.tripId,
    journey: journeyOf({
      trip, session: now.session, linked: linkedFlights(now.connection, all.flights), legs: legs.legs,
      userId: args.userId, iata: at.iata, pool, nowMs: args.nowMs,
    }),
  };
}

export type DetachResult =
  | { ok: true; journey: Journey; sessionId: string; /** For the caller that takes the layover out of that trip's plan; null when it was in no trip. */ previousTripId: string | null }
  | { ok: false; reason: JourneyRefusal | "session_not_active" | "write_failed"; message: string };

/**
 * The undo of attachSessionToFlights: one of the traveller's own ACTIVE layovers is no longer part of a trip, and no
 * flight of one moves it any more. It keeps its times, its state and how it was started.
 *
 * WHOSE LAYOVER IT IS DECIDES, AND NOTHING ELSE. The trip is not asked: whoever has left it, or whose trip was deleted,
 * still has the layover, and it is theirs to take out.
 *
 * What is answered is the journey of a layover that is out already, and it is read before the write, so that a layover
 * that was taken out is never answered with "could not be read". For one that is in no trip nothing is written.
 */
export async function detachSession(db: SupabaseClient, args: { sessionId: string; userId: string; nowMs: number }, triesLeft = DECIDE_AGAIN): Promise<DetachResult> {
  const read = await readLinkedSession(db, args.sessionId, args.userId);
  if (!read.ok) return refuseRead("session_unreadable", `Your layover could not be loaded. ${TRY_AGAIN}`);
  if (!read.found) return refuseRead("session_not_found", "Session not found");
  const { session, connection } = read.found;
  if (session.status !== "active") return { ok: false, reason: "session_not_active", message: notActiveMessage(session.status) };

  const answer = await journeyOfSession(db, {
    session: { ...session, tripId: null },
    connection: { ...connection, arrivalSegmentId: null, departureSegmentId: null, connectionType: null },
  }, args);
  if (!answer.ok) return answer;
  // In no trip and still on its flights: an edit of the trip leaves that behind while flight connections are switched off.
  if ([session.tripId, connection.arrivalSegmentId, connection.departureSegmentId, connection.connectionType].some((v) => v !== null)) {
    const written = await unlinkSessionFromTrip(db, session.id, args.userId, session.tripId);
    if (!written.ok) return { ok: false, reason: "write_failed", message: `Your layover could not be taken out of this trip. ${TRY_AGAIN}` };
    if (!written.unlinked) { // it ended, or was moved, while this was being decided
      return triesLeft > 0 ? detachSession(db, args, triesLeft - 1) : { ok: false, reason: "write_failed", message: `Your layover could not be taken out of this trip. ${TRY_AGAIN}` };
    }
  }
  return { ok: true, journey: answer.journey, sessionId: session.id, previousTripId: session.tripId };
}

/** How often a layover that keeps changing is looked at again before its traveller is asked to try later. */
const DECIDE_AGAIN = 3;
const PAIR_IN_USE = "You already have a layover for these two flights.";

function notActiveMessage(status: LayoverSession["status"]): string {
  return status === "returning"
    ? "You are on your way back to the airport, so this layover can no longer be changed."
    : "This layover has ended, so it can no longer be changed.";
}
