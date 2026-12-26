/**
 * An event whose host deleted the account gets a new one. The twin of routes/tripTakeover.ts.
 *
 *   GET  /api/admin/events/without-host?after=<event>          fifty at a time: the events that somebody could take over, who that is, and who was asked
 *   POST /api/admin/events/:eventId/host-offer                 { successor, reason, command }  ask one of them. `command` is the question's id
 *   POST /api/admin/events/:eventId/host-offer/withdraw        { successor, offer, reason }  ask no longer
 *   GET  /api/events/:eventId/takeover                         { offer }  whether this person is asked, or null
 *   POST /api/events/:eventId/takeover                         { offer, action: accept | decline }  their answer
 *
 * Such an event stays for whoever is part of it (lib/eventViewAccess.ts), and nobody can invite, change or cancel it any
 * more. An administrator can ask and cannot decide. After a yes the event is by invitation only: whoever is part of it
 * can open it as before, and the new host decides whether others can see it again.
 *
 * The rules are checked in the database, in one transaction with the change, under the lock of the event. They are a
 * proposal without a number (src/test/db/fixtures/eventTakeoverProposal.sql). Until that is installed nobody is asked
 * anything, the administrators are told that this is not available yet, and nothing is written.
 *
 * Whoever takes over and then has to cancel is not charged for it (emitHostCancelledTrustEvent, routes/events.ts).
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
import { ask, id, notInstalled, onRecord, PAGE, reason, tell, unread } from "../server/takeover.js";

const withdrawal = z.object({ successor: id, offer: id, reason }).strict();
const answer = z.object({ offer: id, action: z.enum(["accept", "decline"]) }).strict();
const list = z.object({
  deserted: z.number(),
  events: z.array(z.object({
    id, title: z.string(), city: z.string().nullable(), starts_at: z.string().nullable(), ends_at: z.string().nullable(), state: z.string(),
    people: z.array(z.object({ id, name: z.string().nullable(), handle: z.string().nullable(), role: z.string() })), others: z.number(),
    asked: z.object({ offer: id, successor: id, name: z.string().nullable(), handle: z.string().nullable() }).nullable(),
  })),
});
const outcome = z.discriminatedUnion("ok", [z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), reason: z.string() })]);

const notYet = (res: Response) => sendError(res, "feature_disabled", "Taking over an event is not available yet. Nothing was changed.");
const REFUSALS: Readonly<Record<string, string>> = {
  EVENT_HAS_HOST: "This event has a host, or it is over. Nothing was changed.",
  EVENT_TAKEOVER_OFFER_GONE: "This question does not stand any more. Nothing was changed.",
  EVENT_TAKEOVER_NOT_ELIGIBLE: "This person cannot host the event: they are not going any more, may not host, or there is a block between them and somebody else on it. Nothing was changed.",
  EVENT_TAKEOVER_OWN_CASE: "You cannot ask yourself. Another administrator has to. Nothing was changed.",
};
/** Carried out by the database. False: it was not, and that has been answered. */
async function carriedOut(sc: SupabaseClient, req: Request, res: Response, fn: "event_offer_host" | "event_take_over", args: Record<string, string>): Promise<boolean> {
  const { data, error } = await sc.rpc(fn, args);
  if (notInstalled(error)) { notYet(res); return false; }
  const said = outcome.safeParse(data);
  if (error || !said.success) {
    req.log?.error({ err: error, fn }, "event takeover: the database did not answer");
    sendError(res, "db_error", "This could not be saved. Please try again."); return false;
  }
  if (said.data.ok) return true;
  const why = said.data.reason;
  if (why === "EVENT_NOT_FOUND") sendError(res, "not_found", "Event not found");
  else if (why === "EVENT_TAKEOVER_NOT_ADMIN") sendError(res, "forbidden", "Only an administrator can ask.");
  else if (REFUSALS[why]) sendError(res, "conflict", REFUSALS[why], { reason: why });
  else sendError(res, "invalid_payload");
  return false;
}

// ── The person who is asked ──────────────────────────────────────────────────

export const eventTakeover = Router({ mergeParams: true });
eventTakeover.use(asyncHandler(async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current"); // runs before the nested route is matched
  if (!auth) return;
  const event = id.safeParse(req.params.eventId);
  if (!event.success) return sendError(res, "invalid_payload");
  const sc = getServiceClient();
  if (!sc) return sendError(res, "server_not_configured");
  res.locals.takeover = { sc, event: event.data, person: auth.user.id };
  next();
}));
type Asked = { sc: SupabaseClient; event: string; person: string };

/** Null also for an event that does not exist, or that this person is not part of. */
eventTakeover.get("/", asyncHandler(async (_req, res) => {
  const { sc, event, person } = res.locals.takeover as Asked;
  const { data, error } = await sc.rpc("event_takeover_offer", { p_event: event, p_person: person });
  if (notInstalled(error)) return void res.json({ offer: null });
  const offer = id.nullable().safeParse(data);
  if (error || !offer.success) return unread(res);
  res.json({ offer: offer.data });
}));

eventTakeover.post("/", asyncHandler(async (req, res) => {
  const { sc, event, person } = res.locals.takeover as Asked;
  const input = answer.safeParse(req.body);
  if (!input.success) return sendError(res, "invalid_payload");
  const { offer, action } = input.data;
  if (action === "accept" && await refuseIfTrustRestricted(res, sc, person, "hosting")) return;
  if (!(await carriedOut(sc, req, res, "event_take_over", { p_event: event, p_person: person, p_offer: offer, p_action: action }))) return;
  res.json({ organizer: action === "accept" });
}));

// ── The administrators ───────────────────────────────────────────────────────

export const adminEventTakeover = Router();

adminEventTakeover.get("/admin/events/without-host", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  res.set("Cache-Control", "private, no-store");
  const query = z.object({ after: id.optional() }).strict().safeParse(req.query);
  if (!query.success) return sendError(res, "invalid_payload");
  const sc = getServiceClient();
  if (!sc) return sendError(res, "server_not_configured");
  await logAdminAccess(sc, admin.userId, "event", "list", "view", accessReason(req));
  const { data, error } = await sc.rpc("events_without_host", { p_after: query.data.after ?? null });
  if (notInstalled(error)) return void res.json({ available: false, deserted: 0, events: [], next: null });
  const page = list.safeParse(data);
  if (error || !page.success) return unread(res);
  const events = page.data.events.slice(0, PAGE);
  res.json({ available: true, deserted: page.data.deserted, events, next: page.data.events.length > PAGE ? events.at(-1)!.id : null });
}));

async function offering(req: Request, res: Response): Promise<{ sc: SupabaseClient; admin: string; event: string } | null> {
  const admin = await requireAdmin(req, res);
  if (!admin) return null;
  res.set("Cache-Control", "private, no-store");
  const event = id.safeParse(req.params.eventId), sc = getServiceClient();
  if (!event.success) { sendError(res, "invalid_payload"); return null; }
  if (!sc) { sendError(res, "server_not_configured"); return null; }
  return { sc, admin: admin.userId, event: event.data };
}

adminEventTakeover.post("/admin/events/:eventId/host-offer", asyncHandler(async (req, res) => {
  const at = await offering(req, res);
  if (!at) return;
  const input = ask.safeParse(req.body);
  if (!input.success) return sendError(res, "invalid_payload");
  const { successor, command } = input.data;
  if (!(await onRecord(at.sc, res, at.admin, { type: "event", id: at.event }, `asked somebody on the event to take it over: ${input.data.reason}`))) return;
  if (!(await carriedOut(at.sc, req, res, "event_offer_host", { p_event: at.event, p_admin: at.admin, p_successor: successor, p_offer: command, p_action: "offer" }))) return;
  res.json({ offer: command, successor, told: await tell(at.sc, {
    userId: successor, eventType: "event.takeover_offered", sourceType: "event_takeover", sourceId: `${at.event}:${command}`, params: { eventId: at.event },
  }) });
}));

adminEventTakeover.post("/admin/events/:eventId/host-offer/withdraw", asyncHandler(async (req, res) => {
  const at = await offering(req, res);
  if (!at) return;
  const input = withdrawal.safeParse(req.body);
  if (!input.success) return sendError(res, "invalid_payload");
  const { successor, offer } = input.data;
  if (!(await onRecord(at.sc, res, at.admin, { type: "event", id: at.event }, `took back the question to take the event over: ${input.data.reason}`))) return;
  if (!(await carriedOut(at.sc, req, res, "event_offer_host", { p_event: at.event, p_admin: at.admin, p_successor: successor, p_offer: offer, p_action: "withdraw" }))) return;
  res.json({ withdrawn: true });
}));
