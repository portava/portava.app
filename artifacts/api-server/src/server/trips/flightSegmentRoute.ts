/**
 * Trips flight segments — the traveller's own itinerary entry for a flight
 * (Layover spec §3 "Trips owns flight segments"; census-layover L11, L267).
 *
 *   GET  /trips/:tripId/flight-segments   the trip's flights, every unknown explicit
 *   POST /trips/:tripId/flight-segments   add one flight (ADD_TRANSPORT_SEGMENT, mode 'flight')
 *   PUT …/:segmentId/leg, PATCH and DELETE …/:segmentId: its place in the trip, its booked times, its removal (at the tail)
 * WHY A TYPED ROUTE AND NOT ONLY POST /trips/:id/commands. A flight is entered
 * in each AIRPORT'S local time ("BA286 leaves SFO 16:40, lands LHR 10:55"), and
 * the kernel stores instants. Converting a wall time needs the airport's zone,
 * which the server knows (airport_profiles, else the static dataset) and the
 * phone does not. A wall time for an airport whose zone is unknown is REFUSED by
 * name, never converted as UTC — the same rule POST /airport/sessions applies.
 * The write itself is the kernel's, exactly as through the commands endpoint:
 * the verified token is the actor, the route checks membership, the kernel
 * re-checks crew capability, the Idempotency-Key header makes a retry the same
 * command.
 *
 * FLAG `trip_flight_segments_enabled` (3826, seeded FALSE). OFF / absent: all
 * routes answer feature_disabled and touch nothing — the flag row's existence
 * is also what says 3826's columns are there.
 *
 * This file computes no deadline and no risk (§3: Trips "must not own layover
 * safety calculations"); a connection between two of these flights is the
 * Layover domain's (routes/layoverConnections.ts).
 */
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { requireUser, requireTripMember, sendError } from "../../lib/http.js";
import { getServiceClient } from "../../lib/supabase.js";
import { isFlagEnabled } from "../../lib/featureFlags.js";
import { logger } from "../../lib/logger.js";
import { asyncHandler } from "../../lib/asyncHandler.js";
import { executeTripCommand, readCommandEnvelope } from "../../domain/trips/commands/tripKernel.js";
import { refuseIfRetainedRecordOnly } from "../../lib/tripTrustGate.js";
import {
  addFlightSegmentPayload, bestKnownArrival, bestKnownDeparture, parseDesignator, readTripFlightSegments,
  rowToFlightSegment, type FlightSegment,
} from "../../domain/trips/services/TripFlightSegments.js";
import { lookupByIata } from "../../services/airport/AirportProfileService.js";
import { wallTimeToUtc } from "../../services/airport/AirportTime.js";

const router = Router();
const log = logger.child({ mod: "tripFlightSegments" });

export const TRIP_FLIGHT_SEGMENTS_FLAG = "trip_flight_segments_enabled";
const UUID_RE = /^[0-9a-f-]{36}$/i;
const IATA_RE = /^[A-Za-z]{3}$/;
const WALL_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/;
/** The longest scheduled flights are under 19 hours; a "flight" longer than a day is a typo. */
export const MAX_FLIGHT_MINUTES = 24 * 60;

const short = z.string().trim().min(1).max(32);
export const addFlightSchema = z.object({
  flight: z.string().trim().min(3).max(10),
  departureAirport: z.string().trim().regex(IATA_RE, "departureAirport must be a 3-letter IATA code"),
  arrivalAirport: z.string().trim().regex(IATA_RE, "arrivalAirport must be a 3-letter IATA code"),
  departureLocal: z.string().trim().regex(WALL_RE, "departureLocal must be YYYY-MM-DDTHH:mm in the departure airport's time"),
  arrivalLocal: z.string().trim().regex(WALL_RE, "arrivalLocal must be YYYY-MM-DDTHH:mm in the arrival airport's time"),
  departureTerminal: short.optional(),
  arrivalTerminal: short.optional(),
  departureGate: short.optional(),
  arrivalGate: short.optional(),
  bookingRef: z.string().trim().min(1).max(64).optional(),
  legId: z.string().regex(UUID_RE).optional(),
}).strict();

/** A flight as `viewerId` reads it: the segment plus its best-known times WITH their basis. `bookingRef` opens the airline's own record of a booking, so only the person who entered the flight gets it back; to the rest of the crew it is null. */
export function flightSegmentView(s: FlightSegment, viewerId: string) {
  return { ...s, bookingRef: s.createdBy !== null && s.createdBy === viewerId ? s.bookingRef : null, bestKnownDeparture: bestKnownDeparture(s), bestKnownArrival: bestKnownArrival(s) };
}

type ZoneRead = { ok: true; timezone: string } | { ok: false; status: number; error: "degraded_unavailable" | "invalid_payload"; message: string };

/** An airport's IANA zone, or a refusal that says why. A degraded read refuses: a fallback zone is a guess. */
async function airportZone(sc: any, iata: string): Promise<ZoneRead> {
  const looked = await lookupByIata(sc, iata);
  if (looked.kind === "degraded") return { ok: false, status: 503, error: "degraded_unavailable", message: "Airport details could not be loaded. Please try again." };
  const tz = looked.value.airport?.timezone;
  if (!looked.value.airport || typeof tz !== "string" || tz.length === 0 || looked.value.airport.iataCode === "UNK") {
    return { ok: false, status: 400, error: "invalid_payload", message: `We do not know ${iata.toUpperCase()}'s time zone, so a local time there cannot be read. Check the airport code.` };
  }
  return { ok: true, timezone: tz };
}

router.get("/trips/:tripId/flight-segments", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, TRIP_FLIGHT_SEGMENTS_FLAG)) { sendError(res, "feature_disabled", "Trip flights are not enabled yet"); return; }
  const membership = await requireTripMember(sc, tripId, auth.user.id);
  if (!membership) { sendError(res, "forbidden", "Not a trip member"); return; }
  const read = await readTripFlightSegments(sc, tripId);
  if (!read.ok) {
    log.warn({ tripId, err: read.message }, "trip flight segments unreadable");
    sendError(res, "degraded_unavailable", "This trip's flights could not be loaded. Please try again.");
    return;
  }
  res.json({ ok: true, segments: read.segments.map((s) => flightSegmentView(s, auth.user.id)) });
}));

router.post("/trips/:tripId/flight-segments", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const parsed = addFlightSchema.safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload"); return; }
  const b = parsed.data;
  const designator = parseDesignator(b.flight);
  if (!designator) { sendError(res, "invalid_payload", "flight must be an airline designator and number, e.g. BA286"); return; }
  const dep = b.departureAirport.toUpperCase();
  const arr = b.arrivalAirport.toUpperCase();
  if (dep === arr) { sendError(res, "invalid_payload", "A flight leaves from one airport and lands at another"); return; }
  const envelope = readCommandEnvelope(req);
  if (!envelope.ok) { sendError(res, "invalid_payload", envelope.message); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, TRIP_FLIGHT_SEGMENTS_FLAG)) { sendError(res, "feature_disabled", "Trip flights are not enabled yet"); return; }
  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendError(res, "forbidden", "Not a trip member"); return; }
  if (await refuseIfRetainedRecordOnly(res, sc, tripId, user.id)) return;

  const depZone = await airportZone(sc, dep);
  if (!depZone.ok) { res.status(depZone.status).json({ ok: false, error: depZone.error, message: depZone.message }); return; }
  const arrZone = await airportZone(sc, arr);
  if (!arrZone.ok) { res.status(arrZone.status).json({ ok: false, error: arrZone.error, message: arrZone.message }); return; }
  const depAt = wallTimeToUtc(depZone.timezone, b.departureLocal);
  const arrAt = wallTimeToUtc(arrZone.timezone, b.arrivalLocal);
  if (!depAt) { sendError(res, "invalid_payload", "That departure time does not exist on the clocks of its airport. Please check the date and the hour."); return; }
  if (!arrAt) { sendError(res, "invalid_payload", "That landing time does not exist on the clocks of its airport. Please check the date and the hour."); return; }
  const minutes = Math.round((arrAt.getTime() - depAt.getTime()) / 60_000);
  if (minutes <= 0) { sendError(res, "invalid_payload", "The flight must land after it leaves (each time is in its own airport's local time)"); return; }
  if (minutes > MAX_FLIGHT_MINUTES) { sendError(res, "invalid_payload", "A single flight cannot last more than 24 hours — check the dates"); return; }

  const result = await executeTripCommand(sc, {
    commandId: randomUUID(),
    tripId,
    actorUserId: user.id,
    actorRole: "user",
    expectedTripVersion: envelope.expectedTripVersion,
    idempotencyKey: envelope.idempotencyKey,
    type: "ADD_TRANSPORT_SEGMENT",
    payload: addFlightSegmentPayload({
      carrierCode: designator.carrierCode, flightNumber: designator.flightNumber,
      departureAirport: dep, arrivalAirport: arr,
      scheduledDepartureAt: depAt.toISOString(), scheduledArrivalAt: arrAt.toISOString(),
      departureTerminal: b.departureTerminal ?? null, arrivalTerminal: b.arrivalTerminal ?? null,
      departureGate: b.departureGate ?? null, arrivalGate: b.arrivalGate ?? null,
      bookingRef: b.bookingRef ?? null, legId: b.legId ?? null,
    }),
  });
  if (result.ok) {
    const row = (result.result ?? {}) as Record<string, unknown>;
    if (!("carrier_code" in row)) {
      // The kernel wrote a segment without the flight columns: 3826's transform is not installed
      // behind a flag that says it is. Said, never reported as a saved flight.
      log.error({ tripId }, "flight segment written without 3826's columns");
      res.status(503).json({ ok: false, error: "degraded_unavailable", message: "Your flight could not be saved with its details. Please try again later." });
      return;
    }
    res.status(result.duplicate ? 200 : 201).json({ ok: true, duplicate: result.duplicate, version: result.version, segment: flightSegmentView(rowToFlightSegment(row), user.id) });
    return;
  }
  if (result.reason === "TRIP_KERNEL_UNAVAILABLE") {
    log.warn({ tripId, detail: result.detail }, "trip kernel unavailable (flight segment)");
    res.status(503).json({ ok: false, error: "degraded_unavailable", reason: result.reason, message: "Your flight could not be saved. Please try again." });
    return;
  }
  const status = result.reason === "TRIP_AUTH_NOT_CREW" ? 403
    : result.reason === "TRIP_NOT_FOUND" || result.reason === "TRIP_LEG_NOT_FOUND" ? 404
    : result.reason === "TRIP_VERSION_CONFLICT" ? 409 : 400;
  res.status(status).json({
    ok: false,
    error: status === 403 ? "forbidden" : status === 404 ? "not_found" : status === 409 ? "conflict" : "invalid_payload",
    reason: result.reason, detail: result.detail, currentVersion: result.currentVersion,
  });
}));

export default router;

// ═══════════════════════════════════════════════════════════════════════════
// A FLIGHT THAT IS ALREADY IN THE TRIP
//
//   PUT    /trips/:tripId/flight-segments/:segmentId/leg   { legId: uuid | null }
//          the leg of this trip it is flown on, or none
//   PATCH  /trips/:tripId/flight-segments/:segmentId       { departureLocal?, arrivalLocal? }
//          its booked times, each in its own airport's local time, by POST's rules
//   DELETE /trips/:tripId/flight-segments/:segmentId
//          it is no longer part of the trip
//
// Appended at the tail; ESM hoists the imports.
//
// WHO. Any member may say which leg a flight belongs to: the legs are the crew's shared plan. Its
// times, and whether it is there at all, are for the person who entered it and for whoever runs the
// trip (owner, co-host). The kernel's capability for these commands is `crew`, so the rule is asked
// here and, for the same commands sent through POST /trips/:id/commands, by openTransportDoor below.
//
// WHAT FOLLOWS. The caller's own layovers on the flight (services/airport/LayoverFlightLinkSync.ts), and
// those layovers' rows in the trip's plan (routes/airport.ts). Both come after the trip's own write has
// committed: they can be late, never the reason a saved change is reported as failed. An answer says how
// many of the CALLER'S layovers followed and is the same, to the letter, whether or not anybody else has one.
// Whoever else has one that now disagrees with the flight is told (services/airport/LayoverFlightNotice.ts).
//
// THE SAME REQUEST AGAIN. The Idempotency-Key names a REQUEST, and one here can be two commands, so
// each command's own key is made from it, the step and what was asked for. A retry is recognised by
// the kernel and answered from what is there now; a key used again for something else is something else.
// ═══════════════════════════════════════════════════════════════════════════
import { createHash } from "node:crypto";
import type { Response } from "express";
import {
  editFlightPayload, overtakenObservation, readFlightSegmentsByIds, recordFlightStatusPayload,
} from "../../domain/trips/services/TripFlightSegments.js";
import type { TripKernelResult } from "../../domain/trips/commands/tripKernel.js";
import {
  followFlightChange, layoversLosingFlight, layoversOnFlight, NO_LAYOVERS, noteFlightRemoved,
  type FlightSide, type LayoverCounts, type LayoversLosingFlight,
} from "../../services/airport/LayoverFlightLinkSync.js";
import { mayChangeFlight } from "../../domain/trips/policies/tripPolicy.js";
import { remirrorSyncedSessions } from "../../routes/airport.js";

/** A uuid as PostgreSQL prints it. The looser UUID_RE above also admits text the database cannot read. */
const STORED_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_SUCH_FLIGHT = "No such flight on this trip";
const NOT_YOURS = "Only the person who added this flight, or the trip's host, can change it.";

const LEG_ID = "legId must be a leg of this trip, or null";
const legSchema = z.object({ legId: z.string({ required_error: LEG_ID, invalid_type_error: LEG_ID }).regex(STORED_UUID_RE, LEG_ID).toLowerCase().nullable() }).strict();
const editFlightSchema = z.object({
  departureLocal: addFlightSchema.shape.departureLocal.optional(),
  arrivalLocal: addFlightSchema.shape.arrivalLocal.optional(),
}).strict();

type OneFlight = { kind: "found"; flight: FlightSegment } | { kind: "absent" } | { kind: "unreadable" };

/** One flight of this trip. A failed read is not "no such flight". */
async function readFlight(sc: any, tripId: string, segmentId: string): Promise<OneFlight> {
  const read = await readFlightSegmentsByIds(sc, [segmentId]);
  if (!read.ok) {
    log.warn({ tripId, segmentId, err: read.message }, "trip flight unreadable");
    return { kind: "unreadable" };
  }
  const flight = read.segments.find((s) => s.id === segmentId.toLowerCase() && s.tripId === tripId.toLowerCase());
  return flight ? { kind: "found", flight } : { kind: "absent" };
}

/** The flag, membership and record checks every write here shares. Null when the request has been answered. */
async function flightDoor(res: Response, tripId: string, userId: string): Promise<{ sc: any; role: string } | null> {
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return null; }
  if (!await isFlagEnabled(sc, TRIP_FLIGHT_SEGMENTS_FLAG)) { sendError(res, "feature_disabled", "Trip flights are not enabled yet"); return null; }
  const membership = await requireTripMember(sc, tripId, userId);
  if (!membership) { sendError(res, "forbidden", "Not a trip member"); return null; }
  if (await refuseIfRetainedRecordOnly(res, sc, tripId, userId)) return null;
  return { sc, role: membership.role };
}

/** The kernel key of one step of one request. A hash, because the client's key alone may already be 200 characters. */
function stepKey(clientKey: string, step: string, ...asked: string[]): string {
  return `flight:${step}:${createHash("sha256").update([clientKey, step, ...asked].join("\n")).digest("hex")}`;
}

/** A refused command, answered by its reason and with the words for what was being tried. */
function sendFlightRefusal(res: Response, r: Extract<TripKernelResult, { ok: false }>, tripId: string, couldNot: string): void {
  if (r.reason === "TRIP_KERNEL_UNAVAILABLE") {
    log.warn({ tripId, detail: r.detail }, "trip kernel unavailable (flight segment)");
    res.status(503).json({ ok: false, error: "degraded_unavailable", reason: r.reason, message: `${couldNot} Please try again.` });
    return;
  }
  const status = r.reason === "TRIP_AUTH_NOT_CREW" || r.reason === "TRIP_AUTH_IDEMPOTENCY_KEY_FOREIGN" ? 403
    : r.reason === "TRIP_NOT_FOUND" || r.reason === "TRIP_TRANSPORT_NOT_FOUND" ? 404
    : r.reason === "TRIP_VERSION_CONFLICT" ? 409 : 400;
  res.status(status).json({
    ok: false,
    error: status === 403 ? "forbidden" : status === 404 ? "not_found" : status === 409 ? "conflict" : "invalid_payload",
    message: status === 404 ? NO_SUCH_FLIGHT : status === 409 ? `${couldNot} The trip was changed in the meantime: load it again first.` : couldNot,
    reason: r.reason, detail: r.detail, currentVersion: r.currentVersion,
  });
}

/** `degraded` as the other trip reads spell it, and only when there is something to say. */
function disclosed(reasons: string[]): { degraded: true; degradedReasons: string[] } | Record<string, never> {
  return reasons.length > 0 ? { degraded: true, degradedReasons: reasons } : {};
}

export type PlacementRefusal = { status: 400 | 404 | 503; reason: string; detail: string };

/**
 * A leg or stage named in a transport patch that is not one of THIS trip's. The kernel asks when a
 * segment is added and not when it is updated (2782), and the foreign key accepts any trip's, so an
 * update could hang one trip's flight on another trip's leg. Asked here, before anything is issued.
 */
export async function placementRefusal(sc: any, tripId: string, patch: Record<string, unknown>): Promise<PlacementRefusal | null> {
  for (const [key, what, reason] of [["leg_id", "leg", "TRIP_LEG_NOT_FOUND"], ["stage_id", "stage", "TRIP_STAGE_NOT_FOUND"]] as const) {
    const id = patch[key];
    if (id === undefined || id === null) continue;
    // PostgreSQL reads spellings of a uuid that this check would not recognise, so an unusual one is refused, never waved through.
    if (typeof id !== "string" || !STORED_UUID_RE.test(id)) return { status: 400, reason: "TRIP_COMMAND_MALFORMED", detail: `${key} must be a uuid or null` };
    const { data, error } = key === "leg_id"
      ? await sc.from("trip_legs").select("id").eq("id", id).eq("trip_id", tripId).maybeSingle()
      : await sc.from("trip_stages").select("id").eq("id", id).eq("trip_id", tripId).maybeSingle();
    if (error) {
      log.warn({ tripId, err: error.message, what }, "the place of a transport segment could not be checked — nothing was issued");
      return { status: 503, reason: "TRIP_KERNEL_UNAVAILABLE", detail: `this trip's ${what} could not be read, so nothing was changed` };
    }
    if (!data) return { status: 404, reason, detail: `no such ${what} on this trip` };
  }
  return null;
}

router.put("/trips/:tripId/flight-segments/:segmentId/leg", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const [tripId, segmentId] = [req.params.tripId.toLowerCase(), req.params.segmentId.toLowerCase()];
  if (!STORED_UUID_RE.test(tripId) || !STORED_UUID_RE.test(segmentId)) { sendError(res, "invalid_payload", "Invalid id"); return; }
  const parsed = legSchema.safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload"); return; }
  const { legId } = parsed.data;
  const envelope = readCommandEnvelope(req);
  if (!envelope.ok) { sendError(res, "invalid_payload", envelope.message); return; }
  const door = await flightDoor(res, tripId, user.id);
  if (!door) return;
  const { sc } = door;

  const read = await readFlight(sc, tripId, segmentId);
  if (read.kind === "unreadable") { sendError(res, "degraded_unavailable", "This flight could not be loaded. Please try again."); return; }
  if (read.kind === "absent") { sendError(res, "not_found", NO_SUCH_FLIGHT); return; }
  const foreign = await placementRefusal(sc, tripId, { leg_id: legId });
  if (foreign) {
    if (foreign.status === 503) sendError(res, "degraded_unavailable", "This trip's legs could not be loaded. Please try again.");
    else sendError(res, "not_found", "No such leg on this trip");
    return;
  }

  const result = await executeTripCommand(sc, {
    commandId: randomUUID(),
    tripId,
    actorUserId: user.id,
    actorRole: "user",
    expectedTripVersion: envelope.expectedTripVersion,
    idempotencyKey: stepKey(envelope.idempotencyKey, "leg", segmentId, legId ?? "none"),
    type: "UPDATE_TRANSPORT_SEGMENT",
    payload: editFlightPayload(segmentId, { legId }),
  });
  if (!result.ok) { sendFlightRefusal(res, result, tripId, "This flight could not be placed in the trip."); return; }
  // Nothing to follow: where a layover lies in the trip is read from its flights' legs, never stored.
  const flight = await flightNow(sc, tripId, segmentId, result);
  res.json({ ok: true, duplicate: result.duplicate, segment: flightSegmentView(flight, user.id) });
}));

/** The flight as it is now after a command. A replayed command's stored result is as old as the first try, so that one is read again. */
async function flightNow(sc: any, tripId: string, segmentId: string, result: Extract<TripKernelResult, { ok: true }>): Promise<FlightSegment> {
  if (result.duplicate) {
    const again = await readFlight(sc, tripId, segmentId);
    if (again.kind === "found") return again.flight;
  }
  return rowToFlightSegment((result.result ?? {}) as Record<string, unknown>);
}

type BookedTimes =
  | { ok: true; edit: { scheduledDepartureAt?: string; scheduledArrivalAt?: string } }
  | { ok: false; status: number; error: string; message: string };

/** New booked times as instants, by the rules POST holds a new flight to. The time that was not sent stays what it is. */
async function bookedTimes(sc: any, flight: FlightSegment, b: z.infer<typeof editFlightSchema>): Promise<BookedTimes> {
  const refuse = (message: string): BookedTimes => ({ ok: false, status: 400, error: "invalid_payload", message });
  const edit: { scheduledDepartureAt?: string; scheduledArrivalAt?: string } = {};
  for (const [name, wall, iata, key] of [
    ["departureLocal", b.departureLocal, flight.departureAirport, "scheduledDepartureAt"],
    ["arrivalLocal", b.arrivalLocal, flight.arrivalAirport, "scheduledArrivalAt"],
  ] as const) {
    if (wall === undefined) continue;
    if (iata === null) return refuse(`This flight does not say which airport ${name} is at, so a local time there cannot be read. Remove it and add it again with both airports.`);
    const zone = await airportZone(sc, iata);
    if (!zone.ok) return { ok: false, status: zone.status, error: zone.error, message: zone.message };
    const at = wallTimeToUtc(zone.timezone, wall);
    if (!at) return refuse(`That ${name === "departureLocal" ? "departure" : "landing"} time does not exist on the clocks of its airport. Please check the date and the hour.`);
    edit[key] = at.toISOString();
  }
  const leaves = edit.scheduledDepartureAt ?? flight.scheduledDepartureAt;
  const lands = edit.scheduledArrivalAt ?? flight.scheduledArrivalAt;
  if (leaves !== null && lands !== null) {
    const minutes = Math.round((Date.parse(lands) - Date.parse(leaves)) / 60_000);
    if (minutes <= 0) return refuse("The flight must land after it leaves (each time is in its own airport's local time)");
    if (minutes > MAX_FLIGHT_MINUTES) return refuse("A single flight cannot last more than 24 hours — check the dates");
  }
  return { ok: true, edit };
}

router.patch("/trips/:tripId/flight-segments/:segmentId", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const [tripId, segmentId] = [req.params.tripId.toLowerCase(), req.params.segmentId.toLowerCase()];
  if (!STORED_UUID_RE.test(tripId) || !STORED_UUID_RE.test(segmentId)) { sendError(res, "invalid_payload", "Invalid id"); return; }
  const parsed = editFlightSchema.safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload"); return; }
  const b = parsed.data;
  if (b.departureLocal === undefined && b.arrivalLocal === undefined) { sendError(res, "invalid_payload", "Send departureLocal, arrivalLocal or both"); return; }
  const envelope = readCommandEnvelope(req);
  if (!envelope.ok) { sendError(res, "invalid_payload", envelope.message); return; }
  const door = await flightDoor(res, tripId, user.id);
  if (!door) return;
  const { sc, role } = door;

  const read = await readFlight(sc, tripId, segmentId);
  if (read.kind === "unreadable") { sendError(res, "degraded_unavailable", "This flight could not be loaded. Please try again."); return; }
  if (read.kind === "absent") { sendError(res, "not_found", NO_SUCH_FLIGHT); return; }
  const before = read.flight;
  if (!mayChangeFlight(before, user.id, role)) { sendError(res, "forbidden", NOT_YOURS); return; }
  const times = await bookedTimes(sc, before, b);
  if (!times.ok) { res.status(times.status).json({ ok: false, error: times.error, message: times.message }); return; }

  const asked = [segmentId, times.edit.scheduledDepartureAt ?? "same", times.edit.scheduledArrivalAt ?? "same"];
  const result = await executeTripCommand(sc, {
    commandId: randomUUID(),
    tripId,
    actorUserId: user.id,
    actorRole: "user",
    expectedTripVersion: envelope.expectedTripVersion,
    idempotencyKey: stepKey(envelope.idempotencyKey, "times", ...asked),
    type: "UPDATE_TRANSPORT_SEGMENT",
    payload: editFlightPayload(segmentId, times.edit),
  });
  if (!result.ok) { sendFlightRefusal(res, result, tripId, "This flight's times could not be saved."); return; }

  const sides: FlightSide[] = [...(b.arrivalLocal === undefined ? [] : ["arrival" as const]), ...(b.departureLocal === undefined ? [] : ["departure" as const])];
  const flight = await flightNow(sc, tripId, segmentId, result);
  if (result.duplicate) {
    // Carried out the first time: nothing is written again, and the counts are what is true now.
    const counted = await layoversOnFlight(sc, { flight, actorUserId: user.id, sides });
    res.json({ ok: true, duplicate: true, segment: flightSegmentView(flight, user.id), layovers: counted.layovers, ...disclosed(counted.ok ? [] : [counted.reason]) });
    return;
  }
  const settled = await settleFlightChange(sc, { tripId, actorUserId: user.id, before, after: flight, sides, estimateKey: stepKey(envelope.idempotencyKey, "estimate", ...asked) });
  res.json({ ok: true, duplicate: false, segment: flightSegmentView(settled.flight, user.id), layovers: settled.layovers, ...disclosed(settled.degradedReasons) });
}));

/**
 * What follows once a flight's change has committed, from either door:
 *   1. an estimate the new booked time has overtaken is cleared (overtakenObservation says which and why);
 *   2. the caller's own layovers on the flight move to its new best-known times, and their rows in the trip's plan with them.
 * Never throws and never undoes the change; what did not happen is named in `degradedReasons` and logged.
 */
export async function settleFlightChange(
  sc: any,
  a: { tripId: string; actorUserId: string; before: FlightSegment; after: FlightSegment; sides?: readonly FlightSide[]; estimateKey: string },
): Promise<{ flight: FlightSegment; layovers: LayoverCounts; degradedReasons: string[] }> {
  const degradedReasons: string[] = [];
  let flight = a.after;
  try {
    const nowMs = Date.now();
    const overtaken = overtakenObservation(a.before, a.after);
    if (overtaken) {
      // Never older than what the flight holds, or the kernel refuses it: a feed's clock may run a few minutes ahead of ours, and the stored instant is finer than a millisecond.
      const observedAt = new Date(Math.max(nowMs, a.after.statusObservedAt ? Date.parse(a.after.statusObservedAt) + 1 : 0)).toISOString();
      const cleared = await executeTripCommand(sc, {
        commandId: randomUUID(),
        tripId: a.tripId,
        actorUserId: a.actorUserId,
        actorRole: "user",
        expectedTripVersion: null,
        idempotencyKey: a.estimateKey,
        type: "RECORD_FLIGHT_STATUS",
        payload: recordFlightStatusPayload(a.after.id, "traveller", observedAt, overtaken),
      });
      if (cleared.ok) flight = rowToFlightSegment((cleared.result ?? {}) as Record<string, unknown>);
      else {
        log.warn({ tripId: a.tripId, segmentId: a.after.id, reason: cleared.reason, detail: cleared.detail }, "a flight's booked times changed but its older estimate could not be cleared — the estimate is still its best-known time");
        degradedReasons.push("older_estimate_kept");
      }
    }
    const followed = await followFlightChange(sc, { before: a.before, after: flight, actorUserId: a.actorUserId, sides: a.sides }, { nowMs, afterSync: (outcome) => remirrorSyncedSessions(sc, outcome) });
    if (!followed.ok) degradedReasons.push(followed.reason);
    return { flight, layovers: followed.layovers, degradedReasons };
  } catch (err) {
    log.warn({ err, tripId: a.tripId, segmentId: a.after.id }, "a flight's change is saved, but what follows it threw");
    return { flight, layovers: NO_LAYOVERS, degradedReasons: [...degradedReasons, "follow_up_failed"] };
  }
}

router.delete("/trips/:tripId/flight-segments/:segmentId", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const [tripId, segmentId] = [req.params.tripId.toLowerCase(), req.params.segmentId.toLowerCase()];
  if (!STORED_UUID_RE.test(tripId) || !STORED_UUID_RE.test(segmentId)) { sendError(res, "invalid_payload", "Invalid id"); return; }
  const envelope = readCommandEnvelope(req);
  if (!envelope.ok) { sendError(res, "invalid_payload", envelope.message); return; }
  const door = await flightDoor(res, tripId, user.id);
  if (!door) return;
  const { sc, role } = door;
  const idempotencyKey = stepKey(envelope.idempotencyKey, "remove", segmentId);

  const read = await readFlight(sc, tripId, segmentId);
  if (read.kind === "unreadable") { sendError(res, "degraded_unavailable", "This flight could not be loaded. Please try again."); return; }
  if (read.kind === "absent") {
    // Either it never was a flight of this trip, or this very request removed it and the answer was lost.
    const before = await removedBefore(sc, tripId, user.id, idempotencyKey);
    if (before === null) sendError(res, "degraded_unavailable", "This flight could not be loaded. Please try again.");
    else if (before) res.json({ ok: true, removed: true, duplicate: true, layoversUnlinked: 0 });
    else sendError(res, "not_found", NO_SUCH_FLIGHT);
    return;
  }
  const { flight } = read;
  if (!mayChangeFlight(flight, user.id, role)) { sendError(res, "forbidden", NOT_YOURS); return; }

  const losing = await layoversLosingFlight(sc, flight.id, user.id); // before the removal: afterwards nothing links them
  const result = await executeTripCommand(sc, {
    commandId: randomUUID(),
    tripId,
    actorUserId: user.id,
    actorRole: "user",
    expectedTripVersion: envelope.expectedTripVersion,
    idempotencyKey,
    type: "REMOVE_TRANSPORT_SEGMENT",
    payload: { segment_id: flight.id },
  });
  if (!result.ok) { sendFlightRefusal(res, result, tripId, "This flight could not be removed."); return; }
  const noted = result.duplicate ? { ok: true, unlinked: 0 } : await noteFlightRemoved(sc, flight, losing);
  res.json({ ok: true, removed: true, duplicate: result.duplicate, layoversUnlinked: noted.unlinked, ...disclosed(noted.ok ? [] : ["layovers_unreadable"]) });
}));

/** Did this person's same request already remove the flight? The kernel's own receipt says; null when it cannot be read. */
async function removedBefore(sc: any, tripId: string, userId: string, idempotencyKey: string): Promise<boolean | null> {
  const { data, error } = await sc
    .from("trip_command_receipts")
    .select("command_type, actor_user_id")
    .eq("trip_id", tripId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();
  if (error) {
    log.warn({ tripId, err: error.message }, "command receipt unreadable (flight removal)");
    return null;
  }
  return data?.command_type === "REMOVE_TRANSPORT_SEGMENT" && data.actor_user_id === userId;
}

// ── the same three commands, sent through POST /trips/:tripId/commands ───────

/** What the generic door knows before it issues a transport command, and needs after it. */
export interface TransportDoor { before: FlightSegment | null; losing: LayoversLosingFlight | null }
const NOT_A_FLIGHT: TransportDoor = { before: null, losing: null };
const TRANSPORT_CHANGES: ReadonlySet<string> = new Set(["UPDATE_TRANSPORT_SEGMENT", "SET_TRANSPORT_STATE", "REMOVE_TRANSPORT_SEGMENT"]);
/** Where a segment stands in the trip: the crew's shared plan, so any member may say it. */
const PLACE_KEYS: ReadonlySet<string> = new Set(["leg_id", "stage_id"]);

const asRecord = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * Asked before the generic door issues a change to a transport segment. Null when the request has been
 * refused and answered:
 *   - a leg or stage of another trip (every mode, whatever the flags: the kernel does not ask);
 *   - a flight that is not this person's to change, by the rule of the typed routes above. Without it
 *     that rule would hold at one door and not at the next. Cancelling is in it because 2782's machine
 *     has no way back from `cancelled`; a crew-mate who hears that a flight is off says so through its
 *     status route, which can be corrected.
 * While trip flights are switched off nothing about a flight is read, and the command goes as it always did.
 */
export async function openTransportDoor(
  res: Response,
  sc: any,
  a: { tripId: string; userId: string; tripRole: string; type: string; payload: unknown },
): Promise<TransportDoor | null> {
  if (!TRANSPORT_CHANGES.has(a.type)) return NOT_A_FLIGHT;
  const payload = asRecord(a.payload) ?? {};
  const refuse = (status: 400 | 403 | 404 | 503, reason: string, detail: string): null => {
    const error = status === 503 ? "degraded_unavailable" : status === 404 ? "not_found" : status === 403 ? "forbidden" : "invalid_payload";
    res.status(status).json({ ok: false, error, reason, detail });
    return null;
  };
  const patch = a.type === "UPDATE_TRANSPORT_SEGMENT" ? asRecord(payload.patch) ?? {} : {};
  const foreign = await placementRefusal(sc, a.tripId, patch);
  if (foreign) return refuse(foreign.status, foreign.reason, foreign.detail);
  if (!await isFlagEnabled(sc, TRIP_FLIGHT_SEGMENTS_FLAG)) return NOT_A_FLIGHT;
  // The kernel reads other spellings of a uuid; the person's right to the flight has to be asked of the same one it will change.
  if (typeof payload.segment_id !== "string" || !STORED_UUID_RE.test(payload.segment_id)) return refuse(400, "TRIP_COMMAND_MALFORMED", "segment_id must be a uuid");
  const read = await readFlight(sc, a.tripId, payload.segment_id);
  if (read.kind === "unreadable") return refuse(503, "TRIP_KERNEL_UNAVAILABLE", "this flight could not be read, so nothing was changed");
  if (read.kind === "absent") return NOT_A_FLIGHT; // a train, or nothing: the kernel's to answer
  const changesTheFlight = a.type === "REMOVE_TRANSPORT_SEGMENT"
    || (a.type === "SET_TRANSPORT_STATE" && payload.state === "cancelled")
    || Object.keys(patch).some((k) => !PLACE_KEYS.has(k));
  if (changesTheFlight && !mayChangeFlight(read.flight, a.userId, a.tripRole)) return refuse(403, "TRIP_AUTH_NOT_CREATOR", NOT_YOURS);
  return { before: read.flight, losing: a.type === "REMOVE_TRANSPORT_SEGMENT" ? await layoversLosingFlight(sc, read.flight.id, a.userId) : null };
}

/**
 * After the generic door's command succeeded: what follows a flight's change follows it here too. Returns
 * the kernel's answer as this person may read it. Its result is the whole row, so a booking reference
 * somebody else entered is taken out, for a train as for a flight.
 */
export async function closeTransportDoor(
  sc: any,
  door: TransportDoor,
  a: { tripId: string; userId: string; type: string; idempotencyKey: string; result: Extract<TripKernelResult, { ok: true }> },
): Promise<unknown> {
  const row = asRecord(a.result.result);
  if (door.before && !a.result.duplicate) {
    if (a.type === "REMOVE_TRANSPORT_SEGMENT") await noteFlightRemoved(sc, door.before, door.losing ?? { own: [], others: [] });
    else if (row) {
      await settleFlightChange(sc, {
        tripId: a.tripId, actorUserId: a.userId, before: door.before, after: rowToFlightSegment(row),
        estimateKey: stepKey(a.idempotencyKey, "estimate", door.before.id),
      });
    }
  }
  if (!row || !("booking_ref" in row) || row.booking_ref === null || row.created_by === a.userId) return a.result.result;
  return { ...row, booking_ref: null };
}
