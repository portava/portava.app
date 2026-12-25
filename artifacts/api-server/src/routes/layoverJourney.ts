/**
 * A layover and the trip it is part of, asked from the layover's side
 * (census-trips TR425; Layover spec §25).
 *
 *   GET  /airport/sessions/:id/journey   which part of which trip this layover is,
 *                                        whether it still counts with its flights'
 *                                        times, and which flights it could be linked to
 *   POST /airport/sessions/:id/journey   link it to flights of a trip, or take their
 *                                        times over again after a flight has moved.
 *                                        When its times moved, the answer also has
 *                                        `replan`: what that changes, worked out and
 *                                        recorded as PATCH /airport/sessions/:id does
 *   DELETE /airport/sessions/:id/journey the way back: the layover is in no trip and on no
 *                                        flight, and goes on with the times it has
 *
 * The same question from the trip's side is GET /trips/:tripId/layover-connections
 * (routes/layoverConnections.ts). Both answer from services/airport/LayoverJourney.ts.
 *
 * A separate router rather than routes/airport.ts, for the reason
 * routes/layoverConnections.ts gives: that file is line-anchored.
 *
 * GATES. `airport_mode_enabled` and `layover_flight_connections_enabled`, both, on
 * every request. OFF / absent: feature_disabled, and nothing is read.
 *
 * WHO. The traveller whose layover it is. To anybody else, a member of the same
 * trip included, the layover does not exist (404).
 */
import { Router, type Response } from "express";
import { z } from "zod";

import { requireUser, sendError, type ApiErrorCode } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
import { logger } from "../lib/logger.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { refuseRetainedTripWrite } from "../lib/tripRetainedRecordGuard.js";
import { flightSegmentView } from "../server/trips/flightSegmentRoute.js";
import {
  attachSessionToFlights, detachSession, readJourney, type AttachRefusal, type AttachResult, type Journey,
} from "../services/airport/LayoverJourney.js";
import { withSessionContext, type LayoverSession } from "../services/airport/LayoverSessionService.js";
import { mirrorSessionToTrip, replanAfterSessionEdit, retireLayoverMirror } from "./airport.js";

const router = Router();
const log = logger.child({ mod: "layoverJourney" });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Both gates, in the order the feature nests: Layover itself, then flight connections. */
async function journeyOpen(sc: any): Promise<boolean> {
  return (await isFlagEnabled(sc, "airport_mode_enabled")) && (await isFlagEnabled(sc, "layover_flight_connections_enabled"));
}

/** A journey as `viewerId` reads it. A booking reference goes only to the person who entered the flight. */
export function journeyView(j: Journey, viewerId: string) {
  return {
    trip: j.trip,
    placement: j.placement,
    arrivalFlight: j.arrivalFlight && flightSegmentView(j.arrivalFlight, viewerId),
    departureFlight: j.departureFlight && flightSegmentView(j.departureFlight, viewerId),
    agreement: j.agreement,
    candidates: j.candidates.map((c) => ({
      tripId: c.tripId,
      tripTitle: c.tripTitle,
      arrivalSegment: c.arrivalSegment && flightSegmentView(c.arrivalSegment, viewerId),
      departureSegment: c.departureSegment && flightSegmentView(c.departureSegment, viewerId),
    })),
  };
}

const ERROR_FOR: Record<AttachRefusal, { status: number; error: ApiErrorCode }> = {
  session_unreadable: { status: 503, error: "degraded_unavailable" },
  trip_unreadable: { status: 503, error: "degraded_unavailable" },
  flights_unreadable: { status: 503, error: "degraded_unavailable" },
  legs_unreadable: { status: 503, error: "degraded_unavailable" },
  airport_unreadable: { status: 503, error: "degraded_unavailable" },
  write_failed: { status: 503, error: "degraded_unavailable" },
  session_not_found: { status: 404, error: "not_found" },
  flight_not_in_trip: { status: 404, error: "not_found" },
  trip_forbidden: { status: 403, error: "forbidden" },
  trip_gone: { status: 410, error: "gone" },
  session_not_active: { status: 409, error: "conflict" },
  pair_in_use: { status: 409, error: "conflict" },
  airport_unknown: { status: 400, error: "invalid_payload" },
  wrong_airport: { status: 400, error: "invalid_payload" },
  flight_cancelled: { status: 400, error: "invalid_payload" },
  not_a_connection: { status: 400, error: "invalid_payload" },
  undetermined: { status: 400, error: "invalid_payload" },
  already_departed: { status: 400, error: "invalid_payload" },
  connection_missed: { status: 400, error: "invalid_payload" },
  window_too_long: { status: 400, error: "invalid_payload" },
};

/** A refusal in the shape routes/layoverConnections.ts answers with: the code, the reason and a sentence. */
function sendRefusal(res: Response, r: { reason: AttachRefusal; message: string; unknowns?: string[]; otherSessionId?: string }): void {
  const { status, error } = ERROR_FOR[r.reason];
  res.status(status).json({
    ok: false, error, reason: r.reason, message: r.message,
    ...(status === 503 ? { retryable: true } : {}),
    ...(r.unknowns ? { unknowns: r.unknowns } : {}),
    ...(r.otherSessionId ? { otherSessionId: r.otherSessionId } : {}),
  });
}

router.get("/airport/sessions/:id/journey", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid session id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await journeyOpen(sc)) { sendError(res, "feature_disabled", "Layover connections are not enabled yet"); return; }
  const read = await readJourney(sc, { sessionId: id, userId: auth.user.id, nowMs: Date.now() });
  if (!read.ok) {
    if (read.reason !== "session_not_found") log.warn({ sessionId: id, reason: read.reason }, "layover journey unreadable");
    sendRefusal(res, read);
    return;
  }
  res.json({ ok: true, ...journeyView(read.journey, auth.user.id) });
}));

/** A side that is left out, or null, is a side without a flight. */
const flightId = z.string().regex(UUID_RE, "A flight is named by its id").nullable().optional();
const attachSchema = z.object({
  tripId: z.string().regex(UUID_RE, "tripId must be a trip's id"),
  arrivalSegmentId: flightId,
  departureSegmentId: flightId,
}).strict().refine((b) => Boolean(b.arrivalSegmentId ?? b.departureSegmentId), { message: "Name at least one flight" });

router.post("/airport/sessions/:id/journey", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid session id"); return; }
  const parsed = attachSchema.safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await journeyOpen(sc)) { sendError(res, "feature_disabled", "Layover connections are not enabled yet"); return; }
  // The layover goes into the trip's plan below, so this is a write on the trip from outside its own routers.
  if (await refuseRetainedTripWrite(res, sc, parsed.data.tripId, user.id)) return;
  const attached = await attachSessionToFlights(sc, {
    sessionId: id, userId: user.id, tripId: parsed.data.tripId,
    arrivalSegmentId: parsed.data.arrivalSegmentId ?? null, departureSegmentId: parsed.data.departureSegmentId ?? null,
    nowMs: Date.now(),
  });
  if (!attached.ok) { sendRefusal(res, attached); return; } res.locals.layoverTimezone = attached.airport?.timezone; // the zone in which layoverAnswers writes a time of day
  // The link is saved. The trip's plan follows it as well as it can, and says in the log when it cannot.
  await mirrorSessionToTrip(sc, sc, attached.session, attached.airport, user.id);
  if (attached.previousTripId !== null && attached.previousTripId !== attached.session.tripId) {
    await retireLayoverMirror(sc, attached.session.id, attached.previousTripId, user.id, "moved");
  }
  res.json({ ok: true, ...journeyView(attached.journey, user.id), ...(await replanAfterAttach(sc, user.id, attached)) });
}));

/**
 * The same change through another door has the same consequences: when linking moved the layover's window, what that
 * changes is worked out, recorded and told as it is after an edit. Nothing moved: nothing to say. The link is saved, so
 * whatever happens here can only be missing from the answer, and says so.
 */
async function replanAfterAttach(sc: any, userId: string, attached: Extract<AttachResult, { ok: true }>): Promise<{ replan?: Record<string, unknown> }> {
  const window = (s: LayoverSession) => ({
    arrivalTime: new Date(s.arrivalTime).toISOString(), departureTime: new Date(s.departureTime).toISOString(),
    boardingTime: s.boardingTime === null ? null : new Date(s.boardingTime).toISOString(),
  });
  try {
    const [was, is] = [window(attached.before), window(attached.session)];
    if (was.arrivalTime === is.arrivalTime && was.departureTime === is.departureTime && was.boardingTime === is.boardingTime) return {};
    // One spelling for both windows: the replan compares its instants as text, and the database writes them with an offset.
    const [before, after] = [{ ...await withSessionContext(sc, attached.before), ...was }, { ...await withSessionContext(sc, attached.session), ...is }];
    return { replan: await replanAfterSessionEdit({ sc, userId, before, after, airport: attached.airport }) };
  } catch (err) {
    log.warn({ err, sessionId: attached.session.id }, "a layover was linked to its flights, and what its new times change could not be worked out");
    return { replan: { ran: false, reason: "replan_failed", detail: "what the new times change could not be worked out" } };
  }
}

router.delete("/airport/sessions/:id/journey", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid session id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await journeyOpen(sc)) { sendError(res, "feature_disabled", "Layover connections are not enabled yet"); return; }
  // No access to the trip is asked for: this only takes back what the traveller put there (tripRetainedRecordGuard.ts draws the same line).
  const detached = await detachSession(sc, { sessionId: id, userId: user.id, nowMs: Date.now() });
  if (!detached.ok) { sendRefusal(res, detached); return; }
  // The layover is out. Its line in the plan goes with it, unless its traveller has left the trip: that plan is no longer theirs to change.
  if (detached.previousTripId !== null) await retireLayoverMirror(sc, detached.sessionId, detached.previousTripId, user.id, "moved");
  res.json({ ok: true, ...journeyView(detached.journey, user.id) });
}));

export default router;
