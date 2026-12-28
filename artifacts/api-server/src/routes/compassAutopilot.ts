/**
 * Trip Autopilot — Phase 13 routes.
 *
 *   GET  /api/trips/:tripId/autopilot/settings  — user-granted permissions
 *   PUT  /api/trips/:tripId/autopilot/settings  — update permissions
 *   POST /api/trips/:tripId/autopilot/check     — run monitors + partial
 *        re-planner; creates PENDING proposals only (never executes).
 *        Accepts an optional `simulate` array of disruptions so recovery
 *        paths can be exercised end-to-end.
 *   GET  /api/trips/:tripId/heartbeat           — Trip Heartbeat health view
 *   GET  /api/trips/:tripId/autopilot/proposals — pending + recent proposals
 *   POST /api/autopilot/proposals/:id/confirm   — apply within re-verified
 *        permissions and lock types (Fixed items always refused)
 *   POST /api/autopilot/proposals/:id/decline
 *
 * Security: requireUser + accepted trip membership on every route;
 * COMPASS_ENABLED gate with the honest fallback envelope like every
 * Compass surface.
 */
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError, isAcceptedTripMember, canEditPlan } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isCompassEnabled } from "../compass/flags.js";
import { checkCompassActionRestriction, sendCompassRestrictionRefusal } from "../compass/CompassRestrictionGate.js";
import {
  getAutopilotSettings,
  upsertAutopilotSettings,
  runAutopilotCheck,
  computeHeartbeat,
  applyProposal,
  type SimulatedDisruption,
} from "../compass/CompassAutopilotEngine.js";

const router = Router();
const UUID = /^[0-9a-f-]{36}$/i;

/* ── Test hooks ─────────────────────────────────────────────────────────────── */
let _testNowMs: number | null = null;
export function _setTestNowMs(ms: number | null): void { _testNowMs = ms; }

async function gate(res: any): Promise<any | null> {
  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return null;
  }
  const enabled = await isCompassEnabled(sc).catch(() => false);
  if (!enabled) {
    res.json({ compassEnabled: false, fallback: true });
    return null;
  }
  return sc;
}

async function requireMember(sc: any, res: any, tripId: string, userId: string): Promise<boolean> {
  if (!UUID.test(tripId)) { sendError(res, "invalid_payload", "Invalid tripId"); return false; }
  const ok = await isAcceptedTripMember(sc, tripId, userId);
  if (!ok) { sendError(res, "forbidden", "Not a trip member"); return false; }
  return true;
}

// ── Settings ──────────────────────────────────────────────────────────────────

router.get("/trips/:tripId/autopilot/settings", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = await gate(res);
  if (!sc) return;
  if (!(await requireMember(sc, res, req.params.tripId, auth.user.id))) return;

  const read = await getAutopilotSettings(sc, req.params.tripId, auth.user.id);
  // census-compass CT-02 / the master read rule: the client may not be handed
  // permissive defaults it would render as the user's own settings.
  if (read.status === "unread") {
    // `degraded_unavailable` is this repository's code for "the check could
    // not be PERFORMED", 503 and retryable — not "it was performed and failed".
    sendError(res, "degraded_unavailable", "Your autopilot settings could not be read right now — this is temporary. They have not changed.");
    return;
  }
  res.json({ compassEnabled: true, settings: read.settings, configured: read.configured });
}));

const PutSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  allowMoveFlexible: z.boolean().optional(),
  allowMoveOptional: z.boolean().optional(),
  allowRemoveOptional: z.boolean().optional(),
});

router.put("/trips/:tripId/autopilot/settings", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = await gate(res);
  if (!sc) return;
  if (!(await requireMember(sc, res, req.params.tripId, auth.user.id))) return;

  const parsed = PutSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  const saved = await upsertAutopilotSettings(sc, req.params.tripId, auth.user.id, parsed.data);
  // A refused read or a refused write must not come back 200 with the settings
  // the caller asked for: the client renders that as saved.
  if (saved.status === "unread") {
    sendError(res, "degraded_unavailable", "Your autopilot settings could not be saved — nothing was changed. Please try again.");
    return;
  }
  res.json({ compassEnabled: true, settings: saved.settings });
}));

// ── Check (monitors + partial re-planner; propose only) ───────────────────────

const SimulateSchema = z.object({
  simulate: z
    .array(
      z.object({
        kind: z.enum(["item_cancelled", "transport_delay", "closure"]),
        itemId: z.string().regex(UUID).or(z.string().min(1)),
        delayMinutes: z.number().int().min(1).max(1440).optional(),
        note: z.string().max(300).optional(),
      }),
    )
    .max(10)
    .optional(),
});

router.post("/trips/:tripId/autopilot/check", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = await gate(res);
  if (!sc) return;
  if (!(await requireMember(sc, res, req.params.tripId, auth.user.id))) return;

  const parsed = SimulateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const result = await runAutopilotCheck(sc, req.params.tripId, auth.user.id, {
    simulate: (parsed.data.simulate ?? []) as SimulatedDisruption[],
  });
  res.json({
    compassEnabled: true,
    issues: result.issues,
    proposalsCreated: result.proposalsCreated,
    proposalsSkipped: result.proposalsSkipped,
    // Named, so a client cannot read an incomplete check as a clean one.
    unreadSources: result.unreadSources,
  });
}));

// ── Heartbeat ─────────────────────────────────────────────────────────────────

router.get("/trips/:tripId/heartbeat", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = await gate(res);
  if (!sc) return;
  if (!(await requireMember(sc, res, req.params.tripId, auth.user.id))) return;

  const heartbeat = await computeHeartbeat(sc, req.params.tripId, auth.user.id, {
    nowMs: _testNowMs ?? undefined,
  });
  res.json({ compassEnabled: true, heartbeat });
}));

// ── Proposals list ────────────────────────────────────────────────────────────

router.get("/trips/:tripId/autopilot/proposals", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = await gate(res);
  if (!sc) return;
  if (!(await requireMember(sc, res, req.params.tripId, auth.user.id))) return;

  const { data, error } = await sc
    .from("trip_autopilot_proposals")
    .select("id, issue_type, severity, reason, changes, status, created_at, resolved_at")
    .eq("trip_id", req.params.tripId)
    .eq("user_id", auth.user.id)
    .order("created_at", { ascending: false })
    .limit(30);
  if (error) { sendError(res, "db_error", error.message); return; }

  res.json({
    compassEnabled: true,
    proposals: ((data ?? []) as any[]).map((p) => ({
      id: p.id,
      issueType: p.issue_type,
      severity: p.severity,
      reason: p.reason,
      changes: p.changes ?? [],
      status: p.status,
      createdAt: p.created_at,
      resolvedAt: p.resolved_at ?? null,
    })),
  });
}));

// ── Confirm / decline ─────────────────────────────────────────────────────────

async function loadOwnPendingProposal(sc: any, res: any, id: string, userId: string): Promise<any | null> {
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid proposal id"); return null; }
  const { data: proposal } = await sc
    .from("trip_autopilot_proposals")
    .select("id, trip_id, user_id, issue_type, reason, changes, status, dedupe_key")
    .eq("id", id)
    .maybeSingle();
  if (!proposal) { sendError(res, "not_found", "Proposal not found"); return null; }
  if ((proposal as any).user_id !== userId) { sendError(res, "forbidden", "Not your proposal"); return null; }
  if ((proposal as any).status !== "pending") {
    res.status(409).json({ error: "already_resolved", status: (proposal as any).status });
    return null;
  }
  const isMember = await isAcceptedTripMember(sc, (proposal as any).trip_id, userId);
  if (!isMember) { sendError(res, "forbidden", "Not a trip member"); return null; }
  return proposal;
}

router.post("/autopilot/proposals/:id/confirm", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = await gate(res);
  if (!sc) return;

  const proposal = await loadOwnPendingProposal(sc, res, req.params.id, auth.user.id);
  if (!proposal) return;

  // Re-authorize at execution time. Confirm is the only autopilot route that
  // CHANGES trip_plan_items — through the Trip Kernel since CT-01, never
  // directly — so it must honour trips.plan_edit_permission like
  // every other plan write. Membership alone is not enough on an owner_only or
  // specific_members trip, and the per-user autopilot settings applyProposal
  // re-checks are self-service, so they authorize nothing. Deliberately NOT put
  // in loadOwnPendingProposal: /decline shares that helper and writes no plan
  // rows, so gating there would reject a decline the user is entitled to make.
  const permitted = await canEditPlan(sc, (proposal as any).trip_id, auth.user.id);
  if (permitted === null) { sendError(res, "not_found", "Trip not found"); return; }
  if (!permitted) { sendError(res, "forbidden", "You don't have permission to edit this trip's plan"); return; }

  // census-trust TRV2-08 / OD-TRUST-5: the host of a group trip under a hosting
  // restriction may not have Autopilot move or cancel its shared plans; an
  // unreadable state refuses retryably, the proposal left pending. /decline is
  // not gated: declining changes nothing for anyone else.
  const restriction = await checkCompassActionRestriction(sc, auth.user.id, String((proposal as any).trip_id), "confirm_autopilot_proposal");
  if (!restriction.allowed) { sendCompassRestrictionRefusal(res, restriction); return; }

  const taken = await resolveProposal(sc, res, proposal.id, "confirmed"); if (!taken) return; // before anything is changed, so that a decline that comes now is told it is too late
  const { applied, blocked, evidence, kernelAvailable, unread } = await applyProposal(sc, proposal).catch(async (err) => { await giveBack(req, sc, proposal.id, taken); throw err; });
  // census-compass CT-01 — "consequential changes pass through the Trip
  // Kernel". Autopilot's confirm is the one autopilot path that changes
  // CANONICAL trip state (`trip_plan_items`), so it goes through the kernel or
  // it does not happen. When the kernel is unavailable — `trip_kernel_enabled`
  // is FALSE on production and on CI — this REFUSES rather than falling back to
  // a direct write: that fallback is exactly the violation the row names, and
  // it was the only path any confirm ever took.
  //
  // The proposal is deliberately left PENDING. Nothing was applied, so
  // recording it `confirmed` would claim an action that did not happen, and
  // `declined`/`expired` would claim a decision the user did not make. Pending
  // means the same confirm succeeds unchanged once an operator flips the flag.
  //
  // Safe to ship: the census records "Production: 0 rows in both autopilot
  // tables" — no live user is mid-flight on this path. So it does where something could not be read just now.
  if (!kernelAvailable || unread) {
    await giveBack(req, sc, proposal.id, taken); res.status(503).json({
      compassEnabled: true,
      error: "service_unavailable",
      message: kernelAvailable ? `Something could not be read just now, so ${applied > 0 ? "not everything" : "nothing"} was changed. Your proposal is still pending — try again shortly.` : "Autopilot changes go through the Trip Kernel, which is not available right now. Your proposal is still pending — try again later.",
      reason: kernelAvailable ? "TRIP_READ_UNAVAILABLE" : "TRIP_KERNEL_UNAVAILABLE",
      status: "pending",
      applied,
      blocked,
      evidence,
    });
    return;
  }

  // CCL-13: a proposal whose evidence EXPIRED executed nothing, and marking it
  // "confirmed" would record an action that did not happen. It is resolved as
  // `expired` instead, which the client reads like a decline with a reason.
  const status = evidence === "expired" ? "expired" : "confirmed";
  if (status === "expired") { const { error: refused } = await sc
    .from("trip_autopilot_proposals")
    .update({ status, resolved_at: new Date().toISOString() })
    .eq("id", proposal.id); if (refused) req.log?.error({ err: refused }, "an expired proposal could not be marked"); }

  res.json({ compassEnabled: true, status, applied, blocked, evidence });
}));

router.post("/autopilot/proposals/:id/decline", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = await gate(res);
  if (!sc) return;

  const proposal = await loadOwnPendingProposal(sc, res, req.params.id, auth.user.id);
  if (!proposal) return;

  if (!await resolveProposal(sc, res, proposal.id, "declined")) return;

  res.json({ compassEnabled: true, status: "declined" });
}));

/** Answers an open suggestion once. Null when it could not be, or somebody else was first: that is answered here. Otherwise the time that marks this answer. */
async function resolveProposal(sc: any, res: any, id: string, status: "confirmed" | "declined"): Promise<string | null> {
  const at = new Date().toISOString();
  const { data, error } = await sc.from("trip_autopilot_proposals").update({ status, resolved_at: at }).eq("id", id).eq("status", "pending").select("id");
  if (error) { sendError(res, "db_error", error.message); return null; }
  if (data?.length) return at;
  const { data: now, error: unread } = await sc.from("trip_autopilot_proposals").select("status").eq("id", id).maybeSingle();
  if (unread) sendError(res, "db_error", unread.message);
  else if (!now) sendError(res, "not_found", "Proposal not found");
  else if (status === "declined" && now.status === "declined") res.json({ compassEnabled: true, status });
  else res.status(409).json({ error: "already_resolved", status: now.status });
  return null;
}

/** Opens a suggestion again of which nothing, or not everything, could be carried out. Where the same one was made anew meanwhile, that one stays open. */
async function giveBack(req: any, sc: any, id: string, taken: string): Promise<void> {
  const to = (row: Record<string, unknown>) => sc.from("trip_autopilot_proposals").update(row).eq("id", id).eq("status", "confirmed").eq("resolved_at", taken);
  const { error } = await to({ status: "pending", resolved_at: null });
  const { error: refused } = error?.code === "23505" ? await to({ status: "expired" }) : { error };
  if (refused) req.log?.error({ err: refused, proposalId: id }, "a suggestion that was not carried out could not be opened again");
}

export default router;
