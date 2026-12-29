/**
 * Trips spec §20 post-trip on the wire. census-trips TR362, TR363, TR382,
 * TR385, TR388, TR428.
 *
 *   GET  /trips/:tripId/memory-candidates     TripMemoryProjection — trip → Memory candidates for the viewer
 *   GET  /trips/:tripId/passport-projection   TripPassportProjection — what this trip contributed to the viewer's Passport
 *   POST /trips/:tripId/closeout/answers      §20.3 — answer "Did you make it to X?": RECORD_OUTCOME through the kernel
 *
 * The reads are for accepted crew and carry the §19.1 envelope; kernel-era
 * inputs (2763 outcomes, 2794 checkpoints) are read only under the
 * operational gate and named in `unread` otherwise. The answer is the one
 * write here and it is a kernel command: refused by name (503
 * TRIP_KERNEL_UNAVAILABLE, recorded: false) without the kernel. The same 503
 * without `recorded` means that the kernel's reply was lost: the answer may be
 * stored. The same answer again as the person's newest one for this plan is
 * that one, and any other is a new outcome row (answerKey): everybody answers for
 * themselves, corrections are new rows (2763), never edits. `answer` is the one that stands. plan_id
 * carries no foreign key, so the route checks the plan is this trip's before
 * the kernel sees it.
 */
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { requireUser, requireTripMember, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { logger } from "../lib/logger.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { sendTripRefusal } from "../domain/trips/contracts/tripReasonCodes.js";
import { executeTripCommand, isTripKernelEnabled, TRIP_KERNEL_FLAG } from "../domain/trips/commands/tripKernel.js";
import { liveEnvelope, readTripVersion } from "../domain/trips/contracts/TripProjectionEnvelope.js";
import { buildTripMemoryProjection, buildTripPassportProjection, readPostTripInputs } from "../domain/trips/projections/TripPostTripProjections.js";
import { reconciliationQuestions } from "../domain/trips/services/TripCloseout.js";
import { withholdDecidedPlanItems, PLAN_ITEM_PRIVACY_COLUMNS, ownerOnlyAccess, canSeePlanItemLocation } from "../domain/trips/policies/privateAnchorAccess.js";
import { planItemAccessFor } from "../server/trips/privateAnchorShares.js"; import { withPlanTime } from "../server/trips/planItemTimes.js"; import { knownMoments } from "../domain/trips/services/PlanItemTime.js";

const router = Router();
const log = logger.child({ mod: "tripPostTrip" });
const UUID_RE = /^[0-9a-f-]{36}$/i;

const AnswerSchema = z.object({
  planId: z.string().uuid(),
  answer: z.enum(["completed", "skipped"]),
  idempotencyKey: z.string().min(1).max(128).optional(),
}).strict();

/** The preconditions every handler shares; null when a response was already sent. */
async function open(req: any, res: any): Promise<{ sc: any; userId: string; tripId: string } | null> {
  const auth = await requireUser(req, res);
  if (!auth) return null;
  const { tripId } = req.params as { tripId: string };
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return null; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return null; }
  const membership = await requireTripMember(sc, tripId, auth.user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member"); return null; }
  return { sc, userId: auth.user.id, tripId };
}

async function serve(kind: "memory" | "passport", req: any, res: any): Promise<void> {
  const ctx = await open(req, res);
  if (!ctx) return;
  const read = await readPostTripInputs(ctx.sc, ctx.tripId, ctx.userId);
  if (!read.ok) {
    if (read.reason === "TRIP_NOT_FOUND") sendError(res, "not_found", read.message);
    else sendTripRefusal(res, "degraded_unavailable", read.reason, read.message);
    return;
  }
  const sourceTripVersion = await readTripVersion(ctx.sc, ctx.tripId);
  const projection = kind === "memory" ? buildTripMemoryProjection(read.inputs) : buildTripPassportProjection(read.inputs);
  res.json({ ...liveEnvelope(sourceTripVersion), ...projection });
}

// ── GET /trips/:tripId/memory-candidates ────────────────────────────────────
router.get("/trips/:tripId/memory-candidates", asyncHandler(async (req, res) => serve("memory", req, res)));

// ── GET /trips/:tripId/passport-projection ──────────────────────────────────
router.get("/trips/:tripId/passport-projection", asyncHandler(async (req, res) => serve("passport", req, res)));

// ── POST /trips/:tripId/closeout/answers — §20.3 ────────────────────────────
router.post("/trips/:tripId/closeout/answers", asyncHandler(async (req, res) => {
  const ctx = await open(req, res);
  if (!ctx) return;
  const parsed = AnswerSchema.safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid answer"); return; }
  if (!(await isTripKernelEnabled(ctx.sc))) {
    res.status(503).json({ ok: false, error: "degraded_unavailable", reason: "TRIP_KERNEL_UNAVAILABLE", recorded: false, detail: `${TRIP_KERNEL_FLAG} is off: an outcome is recorded only through the kernel` });
    return;
  }
  const { data: plan, error: pErr } = await ctx.sc.from("trip_plan_items")
    .select("id, title, location_name, day_date, starts_at, ends_at, category, source_type, source_id, status, creator_id, location_is_private, privacy_scope" satisfies `${string}, ${typeof PLAN_ITEM_PRIVACY_COLUMNS}`)
    .eq("id", parsed.data.planId).eq("trip_id", ctx.tripId).is("removed_at", null).maybeSingle();
  if (pErr) { sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "The plan could not be read"); return; }
  if (!plan) { sendError(res, "not_found", "Plan not found on this trip"); return; }
  const readable = withholdDecidedPlanItems([plan as any], await planItemAccessFor(ctx.sc, ctx.tripId, ctx.userId)); if (!readable) { sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "The plan could not be read"); return; } const shown = readable[0]; if (!shown) { sendError(res, "not_found", "Plan not found on this trip"); return; } // census-trips §81; §96: a plan its scope keeps from the caller is not theirs to find
  // The question in the spec's own words, when the plan is one the closeout
  // would ask about; an answer for a plan already certain is a correction and
  // carries no question.
  const question = reconciliationQuestions({ today: "9999-12-31", planItems: [{ id: String(plan.id), title: shown.title ?? null, status: shown.status ?? null, dayDate: shown.day_date ?? null, locationName: shown.location_name ?? null }] })[0]?.question ?? null;
  const at = knownMoments((await withPlanTime(ctx.sc, ctx.tripId, plan as any)).plan_time); const occurredAt = at.endsAt ?? at.startsAt ?? (plan.day_date ? `${plan.day_date}T23:59:59.000Z` : new Date().toISOString());
  const newest = await newestAnswer(ctx.sc, ctx.tripId, String(plan.id), ctx.userId); if (newest === undefined) { sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "Your earlier answer could not be read"); return; } if (newest?.outcome_type === parsed.data.answer) { res.status(201).json({ ok: true, tripId: ctx.tripId, planId: String(plan.id), answer: parsed.data.answer, question, outcome: newest, kernel: { version: await readTripVersion(ctx.sc, ctx.tripId), eventId: null, duplicate: true } }); return; }
  const result = await executeTripCommand(ctx.sc, { commandId: randomUUID(), tripId: ctx.tripId, actorUserId: ctx.userId, actorRole: "user",
    idempotencyKey: parsed.data.idempotencyKey ?? `closeout:answer:${plan.id}:${parsed.data.answer}:${ctx.userId}:${newest?.id ?? "first"}`,
    type: "RECORD_OUTCOME",
    payload: {
      outcome_type: parsed.data.answer, plan_id: String(plan.id), occurred_at: occurredAt,
      evidence_json: { source: "closeout_answer", question, answered_by: ctx.userId, plan_status_at_answer: plan.status ?? null },
    },
    correlationId: tripCorrelationId(`closeout:${ctx.tripId}`), // census-trips hotfix 2026-10-24: a uuid, derived from the label
  });
  if (!result.ok) {
    log.warn({ tripId: ctx.tripId, reason: result.reason, detail: result.detail }, "closeout answer refused");
    const status = result.reason === "TRIP_AUTH_NOT_CREW" ? 403 : result.reason === "TRIP_KERNEL_UNAVAILABLE" ? 503 : 400;
    res.status(status).json({ ok: false, error: status === 403 ? "forbidden" : status === 503 ? "degraded_unavailable" : "invalid_payload", reason: result.reason, detail: result.detail });
    return;
  }
  const stands = result.duplicate ? await newestAnswer(ctx.sc, ctx.tripId, String(plan.id), ctx.userId) : null; if (stands === undefined) { sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "Your earlier answer could not be read"); return; } // an older tap that comes again does not undo a newer answer, and is told that one
  res.status(201).json({ ok: true, tripId: ctx.tripId, planId: String(plan.id), answer: stands?.outcome_type ?? parsed.data.answer, question, outcome: stands ?? result.result, kernel: { version: result.version, eventId: result.eventId, duplicate: result.duplicate } });
}));

export default router;
import { tripCorrelationId } from "../domain/trips/commands/tripKernel.js"; // census-trips hotfix 2026-10-24; at the foot so no cited line moves

/** What this person answered last about this plan. Null: nothing yet. Undefined: it could not be read. */
async function newestAnswer(sc: any, tripId: string, planId: string, userId: string): Promise<Record<string, any> | null | undefined> {
  const { data, error } = await sc.from("trip_outcomes").select("*").eq("trip_id", tripId).eq("plan_id", planId).order("created_at", { ascending: false }).limit(500);
  if (error) return undefined;
  return ((data ?? []) as Array<Record<string, any>>).find((o) => o.evidence_json?.source === "closeout_answer" && o.evidence_json?.answered_by === userId) ?? null;
}
