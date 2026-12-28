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
import { acceptedCommands } from "../domain/trips/commands/tripKernel.js";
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
      resolvedAt: p.status === "pending" ? null : p.resolved_at ?? null, // while pending it marks a confirmation that is being carried out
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

  const taken = await takeProposal(sc, res, proposal); if (!taken) return; // before anything is changed, so that a decline that comes now is told it is too late
  const { applied, blocked, evidence, kernelAvailable, unread } = await applyProposal(sc, proposal).catch(async (err) => { await giveBack(req, sc, proposal, taken, null); throw err; });
  const moved = evidence === "expired" || unread ? await alreadyDone(sc, proposal) : applied; // the reason can be gone because an earlier confirmation has carried it out, and an answer of the kernel can be lost
  const carriedOut = (made: number) => res.json({ compassEnabled: true, status: "confirmed", applied: made, blocked: applied > 0 ? blocked : [], evidence: applied > 0 ? evidence : "not_revalidated" }); // `made`: also by another confirmation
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
  if (!kernelAvailable || unread || moved === null) {
    const now = await giveBack(req, sc, proposal, taken, moved); if (now === "answered") { await answerTaken(sc, res, proposal.id); return; } if (now !== "stored") { carriedOut(now); return; } res.status(503).json({
      compassEnabled: true,
      error: "service_unavailable",
      message: kernelAvailable ? `Something could not be read just now, so ${moved === 0 ? "nothing" : "not everything"} was changed. Your proposal is still pending — try again shortly.` : "Autopilot changes go through the Trip Kernel, which is not available right now. Your proposal is still pending — try again later.",
      reason: kernelAvailable ? "TRIP_READ_UNAVAILABLE" : "TRIP_KERNEL_UNAVAILABLE",
      status: "pending",
      applied,
      blocked,
      evidence,
    });
    return;
  } if (evidence === "expired" && moved > 0) { await settle(req, sc, proposal, taken, "confirmed", moved); carriedOut(moved); return; } // an earlier confirmation, or one at the same time, has carried it out, so the reason for it is gone
  // CCL-13: a proposal whose evidence EXPIRED executed nothing, and marking it
  // "confirmed" would record an action that did not happen. It is resolved as
  // `expired` instead, which the client reads like a decline with a reason.
  const status = evidence === "expired" ? "expired" : "confirmed";
  // Where this cannot be stored the answer is still true. The next answer to the
  // same proposal finds what was carried out (openedAt), and stores it then.
  const end = await settle(req, sc, proposal, taken, status, moved); if (end === "answered") { await answerTaken(sc, res, proposal.id); return; } if (end !== "stored") { carriedOut(end); return; }

  res.json({ compassEnabled: true, status, applied, blocked, evidence });
}));

router.post("/autopilot/proposals/:id/decline", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = await gate(res);
  if (!sc) return;

  const proposal = await loadOwnPendingProposal(sc, res, req.params.id, auth.user.id);
  if (!proposal) return;

  if (!await declineProposal(sc, res, proposal)) return;

  res.json({ compassEnabled: true, status: "declined" });
}));

/** How long a confirmation has a suggestion to itself. One that was cut off, or whose end could not be stored, is over after this. */
const CONFIRMING_MS = 60_000;
interface Taken { at: string; before: string | null }

/**
 * Takes a suggestion for a confirmation. It stays `pending`, and `resolved_at` says since when it is being carried out, so
 * that nothing is stored that has not happened. Null when somebody else has it, or it could not be: that is answered here.
 */
async function takeProposal(sc: any, res: any, proposal: any): Promise<Taken | null> {
  const free = await openedAt(sc, res, proposal), at = new Date().toISOString();
  if (!free) return null;
  const { before } = free;
  const { data, error } = await asRead(sc.from("trip_autopilot_proposals").update({ resolved_at: at }), proposal.id, before);
  if (error) { sendError(res, "db_error", error.message); return null; }
  if (!data?.length) { await answerTaken(sc, res, proposal.id); return null; }
  return { at, before };
}

/** What an earlier confirmation has left behind: since when, and how many changes. Null while one is being carried out, or when that could not be read: that is answered here. */
async function openedAt(sc: any, res: any, proposal: any): Promise<{ before: string | null; done: number } | null> {
  const { data: row, error } = await sc.from("trip_autopilot_proposals").select("resolved_at").eq("id", proposal.id).eq("status", "pending").maybeSingle();
  if (error) { sendError(res, "db_error", error.message); return null; }
  const before: string | null = row?.resolved_at ?? null;
  if (!row || (before !== null && Date.now() - Date.parse(before) < CONFIRMING_MS)) { await answerTaken(sc, res, proposal.id); return null; }
  const done = before === null ? 0 : await alreadyDone(sc, proposal);
  if (done === null) { sendError(res, "db_error", "The earlier confirmation could not be read"); return null; }
  return { before, done };
}

/** Declines a suggestion that nobody is carrying out. False when it could not be, or was carried out: that is answered here. */
async function declineProposal(sc: any, res: any, proposal: any): Promise<boolean> {
  const free = await openedAt(sc, res, proposal), now = new Date().toISOString();
  if (!free) return false;
  const { before, done } = free;
  const { data, error } = await asRead(sc.from("trip_autopilot_proposals").update({ status: done > 0 ? "confirmed" : "declined", resolved_at: now }), proposal.id, before);
  if (error) { sendError(res, "db_error", error.message); return false; }
  if (data?.length && done === 0) return true;
  await answerTaken(sc, res, proposal.id, "declined");
  return false;
}

/** Somebody else's answer came first, or a confirmation is being carried out just now. The same answer as `wanted` is one. */
async function answerTaken(sc: any, res: any, id: string, wanted?: "declined"): Promise<void> {
  const { data: now, error } = await sc.from("trip_autopilot_proposals").select("status").eq("id", id).maybeSingle();
  if (error) sendError(res, "db_error", error.message);
  else if (!now) sendError(res, "not_found", "Proposal not found");
  else if (now.status === wanted) res.json({ compassEnabled: true, status: wanted });
  else res.status(409).json({ error: "already_resolved", status: now.status, ...(now.status === "pending" && { message: "This suggestion is being carried out just now. Look at it again in a minute." }) });
}

/** Lets a write reach a suggestion only while it is open, and as it was read. */
function asRead(write: any, id: string, seen: string | null): PromiseLike<{ data: { id: string }[] | null; error: any }> {
  const to = write.eq("id", id).eq("status", "pending");
  return (seen === null ? to.is("resolved_at", null) : to.eq("resolved_at", seen)).select("id");
}

function settle(req: any, sc: any, proposal: any, taken: Taken, status: "confirmed" | "expired", done: number): Promise<Ending> {
  return ended(req, sc, proposal, () => asRead(sc.from("trip_autopilot_proposals").update({ status, resolved_at: new Date().toISOString() }), proposal.id, taken.at), done);
}

type Ending = "stored" | "answered" | number;
/**
 * Stores how a confirmation ended. One that lasted longer than CONFIRMING_MS can find an answer that came in between. That
 * one stands when nothing was moved (`answered`). Otherwise the record becomes `confirmed`: it says what happened to the
 * plan, and the answer is the number of changes in it. `done` is the number made as far as is known, else null.
 */
async function ended(req: any, sc: any, proposal: any, write: () => ReturnType<typeof asRead>, done: number | null): Promise<Ending> {
  const mine = await stored(write);
  if (!mine) req.log?.error({ proposalId: proposal.id }, "how a confirmation ended could not be stored");
  if (!mine || mine.length > 0) return "stored";
  const made = done || await alreadyDone(sc, proposal); if (!made) return "answered";
  const right = await stored(() => sc.from("trip_autopilot_proposals").update({ status: "confirmed", resolved_at: new Date().toISOString() }).eq("id", proposal.id).in("status", ["declined", "expired"]).select("id"));
  if (!right) req.log?.error({ proposalId: proposal.id }, "a suggestion that was carried out could not be stored as confirmed");
  return made;
}

/** For how a confirmation ended. A refusal can be one of the moment, so it is tried again. */
async function stored(write: () => PromiseLike<{ data: { id: string }[] | null; error: any }>): Promise<{ id: string }[] | null> {
  for (let tries = 0; tries < 3; tries += 1) { const { data, error } = await write(); if (!error) return data ?? []; }
  return null;
}

/**
 * Lets go of a suggestion of which nothing, or not everything, could be carried out. Where that cannot be stored it is open
 * again once CONFIRMING_MS is over. Unless nothing was changed, it keeps a time that is over, so that openedAt asks what was.
 */
function giveBack(req: any, sc: any, proposal: any, taken: Taken, done: number | null): Promise<Ending> {
  const over = done === 0 ? null : new Date(Date.parse(taken.at) - CONFIRMING_MS).toISOString();
  return ended(req, sc, proposal, () => asRead(sc.from("trip_autopilot_proposals").update({ resolved_at: taken.before ?? over }), proposal.id, taken.at), done);
}

/** How many of its changes the kernel has made: applyProposal gives each the key that is looked for here. Null when that could not be read. */
async function alreadyDone(sc: any, proposal: any): Promise<number | null> {
  const keys = (Array.isArray(proposal.changes) ? proposal.changes : []).map((c: any) => `autopilot:${proposal.id}:${c?.itemId}`);
  return acceptedCommands(sc, proposal.trip_id, keys);
}

export default router;
