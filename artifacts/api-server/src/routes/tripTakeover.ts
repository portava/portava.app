/**
 * A trip whose organizer deleted the account gets a new one.
 *
 *   GET  /api/admin/trips/without-organizer?after=<trip>      fifty at a time: the trips that somebody on them could take over, who that is, and who was asked
 *   POST /api/admin/trips/:tripId/organizer-offer             { successor, reason, command }  ask one of them. `command` is the offer's id, so that the same request sent twice asks once
 *   POST /api/admin/trips/:tripId/organizer-offer/withdraw    { successor, offer, reason, command }  ask no longer
 *   GET  /api/trips/:tripId/takeover                          { offer }  whether this person is asked, or null
 *   POST /api/trips/:tripId/takeover                          { offer, action: accept | decline, command }  their answer
 *
 * Such a trip stays for the people on it, and nobody can invite, change or cancel it any more: the ordinary handover
 * (tripContinuity.ts) has to be offered by the organizer. An administrator can ask and cannot decide. Nobody becomes the
 * organizer without their own yes, and nobody who is not on the trip can be asked.
 *
 * The rules are checked in the Trip Kernel, in one transaction with the change (ADMIN_OFFER_ORGANIZER, TAKE_OVER_TRIP).
 * They are a proposal without a number (src/test/db/fixtures/tripTakeoverProposal.sql). Until that is installed nobody is
 * asked anything, the administrators are told that this is not available yet, and nothing is written.
 *
 * What an administrator asks for, and why, is on record before it is carried out, or it is not carried out. The reason
 * stays there: the crew can read the trip's events, so those do not have it.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { requireAdmin } from "../lib/requireAdmin.js";
import { getServiceClient } from "../lib/supabase.js";
import { accessReason, logAdminAccess } from "../lib/adminAudit.js";
import { refuseIfTrustRestricted } from "../lib/discoveryTrustGate.js";
import { logger } from "../lib/logger.js";
import { executeTripCommand, isTripKernelEnabled, sendKernelRejection, type TripKernelResult } from "../domain/trips/commands/tripKernel.js";
import { tripMemberEventId } from "../services/notifications/causalEvents.js";
import { dispatchStoredNotice } from "../services/notifications/NotificationDispatch.js";
import { NotificationService } from "../services/notifications/NotificationService.js";

const id = z.string().uuid();
const reason = z.string().trim().min(3).max(500);
const ask = z.object({ successor: id, reason, command: id }).strict();
const withdrawal = z.object({ successor: id, offer: id, reason, command: id }).strict();
const answer = z.object({ offer: id, action: z.enum(["accept", "decline"]), command: id }).strict();
const list = z.object({
  deserted: z.number(),
  trips: z.array(z.object({
    id, title: z.string(), destination_city: z.string().nullable(), start_date: z.string().nullable(), end_date: z.string().nullable(),
    people: z.array(z.object({ id, name: z.string().nullable(), handle: z.string().nullable(), role: z.string() })),
    asked: z.object({ offer: id, successor: id }).nullable(),
  })),
});
const PAGE = 50;

/** The database does not have this yet. Nothing was written. */
const NOT_INSTALLED = new Set(["SCHEMA_MISSING", "PGRST202", "42883"]);
const notYet = (res: Response) => sendError(res, "feature_disabled", "Taking over a trip is not available yet. Nothing was changed.");
const unread = (res: Response) => sendError(res, "degraded_unavailable", "This could not be read right now. Please try again shortly.");

const REFUSALS: Readonly<Record<string, string>> = {
  TRIP_HAS_ORGANIZER: "This trip has an organizer, or it is over. Nothing was changed.",
  TRIP_TAKEOVER_OFFER_GONE: "This question does not stand any more. Nothing was changed.",
  TRIP_TAKEOVER_NOT_ELIGIBLE: "This person cannot organize the trip: they are not on it any more, or may not host. Nothing was changed.",
  TRIP_TAKEOVER_OWN_CASE: "You cannot ask yourself. Another administrator has to. Nothing was changed.",
};
function refused(res: Response, result: Extract<TripKernelResult, { ok: false }>, req: Request): void {
  if (result.reason === "TRIP_COMMAND_UNKNOWN_TYPE") return notYet(res);
  const why = REFUSALS[result.reason];
  if (why) return sendError(res, "conflict", why, { reason: result.reason });
  sendKernelRejection(res, result, req.log);
}

// ── The person who is asked ──────────────────────────────────────────────────

export const tripTakeover = Router({ mergeParams: true });
tripTakeover.use(asyncHandler(async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current"); // runs before the nested route is matched
  if (!auth) return;
  const trip = id.safeParse(req.params.tripId);
  if (!trip.success) return sendError(res, "invalid_payload");
  const sc = getServiceClient();
  if (!sc) return sendError(res, "server_not_configured");
  res.locals.takeover = { sc, trip: trip.data, person: auth.user.id };
  next();
}));
type Asked = { sc: SupabaseClient; trip: string; person: string };

/** Null also for a trip that does not exist, or that this person is not on. */
tripTakeover.get("/", asyncHandler(async (_req, res) => {
  const { sc, trip, person } = res.locals.takeover as Asked;
  const { data, error } = await sc.rpc("trip_takeover_offer", { p_trip: trip, p_person: person });
  if (error && NOT_INSTALLED.has(String(error.code ?? ""))) return void res.json({ offer: null });
  const offer = id.nullable().safeParse(data);
  if (error || !offer.success) return unread(res);
  res.json({ offer: offer.data });
}));

tripTakeover.post("/", asyncHandler(async (req, res) => {
  const { sc, trip, person } = res.locals.takeover as Asked;
  const input = answer.safeParse(req.body);
  if (!input.success) return sendError(res, "invalid_payload");
  if (!(await isTripKernelEnabled(sc))) return notYet(res);
  const { offer, action, command } = input.data;
  if (action === "accept" && await refuseIfTrustRestricted(res, sc, person, "hosting")) return;
  const result = await executeTripCommand(sc, { tripId: trip, actorUserId: person, commandId: command, expectedTripVersion: null,
    idempotencyKey: `takeover:${action}:${offer}:${command}`, type: "TAKE_OVER_TRIP", payload: { offer, action } });
  if (!result.ok) return refused(res, result, req);
  res.json({ version: result.version, organizer: action === "accept" });
}));

// ── The administrators ───────────────────────────────────────────────────────

export const adminTripTakeover = Router();

adminTripTakeover.get("/admin/trips/without-organizer", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  res.set("Cache-Control", "private, no-store");
  const query = z.object({ after: id.optional() }).strict().safeParse(req.query);
  if (!query.success) return sendError(res, "invalid_payload");
  const sc = getServiceClient();
  if (!sc) return sendError(res, "server_not_configured");
  await logAdminAccess(sc, admin.userId, "trip", "list", "view", accessReason(req));
  const { data, error } = await sc.rpc("trips_without_organizer", { p_after: query.data.after ?? null });
  if (error && NOT_INSTALLED.has(String(error.code ?? ""))) return void res.json({ available: false, deserted: 0, trips: [], next: null });
  const page = list.safeParse(data);
  if (error || !page.success) return unread(res);
  const trips = page.data.trips.slice(0, PAGE);
  res.json({ available: true, deserted: page.data.deserted, trips, next: page.data.trips.length > PAGE ? trips.at(-1)!.id : null });
}));

/** On record first. False: it could not be, it has been answered, and nothing may be carried out. */
async function onRecord(sc: SupabaseClient, res: Response, adminId: string, tripId: string, what: string): Promise<boolean> {
  const { error } = await sc.from("admin_access_log").insert({
    admin_id: adminId, record_type: "trip", record_id: tripId, action_taken: "expand", reason: what, timestamp: new Date().toISOString(),
  });
  if (!error) return true;
  logger.error({ err: error, tripId }, "trip takeover: not carried out, because it could not be put on record");
  sendError(res, "degraded_unavailable", "This could not be put on record, so nothing was changed. Please try again shortly.");
  return false;
}

/** Stored together with its push, where the database has that, so a push that fails is tried again. The offer stands also without the notice, and the answer says that nobody was told. */
async function tell(sc: SupabaseClient, tripId: string, person: string, offer: string): Promise<boolean> {
  try {
    const made = await new NotificationService(sc).createDetailed({
      userId: person, eventType: "trip.takeover_offered", sourceType: "trip_takeover", sourceId: `${tripId}:${offer}`,
      causalEventId: tripMemberEventId(tripId, person, `takeover:${offer}`), params: { tripId },
    }, "send");
    if (made.row) { if (made.dispatchQueued) await dispatchStoredNotice(sc, made.row, {}); return true; }
    if (made.refusal === "duplicate") return true;
    logger.warn({ tripId, refusal: made.refusal }, "trip takeover: the person who is asked was not told");
  } catch (err) { logger.warn({ err, tripId }, "trip takeover: the person who is asked was not told"); }
  return false;
}

async function offering(req: Request, res: Response): Promise<{ sc: SupabaseClient; admin: string; trip: string } | null> {
  const admin = await requireAdmin(req, res);
  if (!admin) return null;
  res.set("Cache-Control", "private, no-store");
  const trip = id.safeParse(req.params.tripId), sc = getServiceClient();
  if (!trip.success) { sendError(res, "invalid_payload"); return null; }
  if (!sc) { sendError(res, "server_not_configured"); return null; }
  if (!(await isTripKernelEnabled(sc))) { notYet(res); return null; }
  return { sc, admin: admin.userId, trip: trip.data };
}

adminTripTakeover.post("/admin/trips/:tripId/organizer-offer", asyncHandler(async (req, res) => {
  const at = await offering(req, res);
  if (!at) return;
  const input = ask.safeParse(req.body);
  if (!input.success) return sendError(res, "invalid_payload");
  const { successor, command } = input.data;
  if (!(await onRecord(at.sc, res, at.admin, at.trip, `asked somebody on the trip to take it over: ${input.data.reason}`))) return;
  const result = await executeTripCommand(at.sc, { tripId: at.trip, actorUserId: at.admin, actorRole: "admin", commandId: command, expectedTripVersion: null,
    idempotencyKey: `takeover:offer:${command}`, type: "ADMIN_OFFER_ORGANIZER", payload: { action: "offer", offer: command, successor } });
  if (!result.ok) return refused(res, result, req);
  res.json({ offer: command, successor, told: await tell(at.sc, at.trip, successor, command) });
}));

adminTripTakeover.post("/admin/trips/:tripId/organizer-offer/withdraw", asyncHandler(async (req, res) => {
  const at = await offering(req, res);
  if (!at) return;
  const input = withdrawal.safeParse(req.body);
  if (!input.success) return sendError(res, "invalid_payload");
  const { successor, offer, command } = input.data;
  if (!(await onRecord(at.sc, res, at.admin, at.trip, `took back the question to take the trip over: ${input.data.reason}`))) return;
  const result = await executeTripCommand(at.sc, { tripId: at.trip, actorUserId: at.admin, actorRole: "admin", commandId: command, expectedTripVersion: null,
    idempotencyKey: `takeover:withdraw:${command}`, type: "ADMIN_OFFER_ORGANIZER", payload: { action: "withdraw", offer, successor } });
  if (!result.ok) return refused(res, result, req);
  res.json({ withdrawn: true });
}));
