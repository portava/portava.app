import { publishTrailFares, pendingTrailFares } from '../lib/masterRanking/wholeTrail.js';
/**
 * Route Plan API
 *
 *   POST   /api/route-plans               — create + optimize
 *   GET    /api/route-plans/:id           — fetch with stops + legs
 *   POST   /api/route-plans/:id/accept    — the traveller ACCEPTS the plan
 *   PATCH  /api/route-plans/:id/stops/:stopId — checkpoint status / reorder / skip
 *   DELETE /api/route-plans/:id           — delete plan
 *
 * ON `status`. POST creates a plan as 'draft' and NOTHING ELSE writes 'active'.
 * That is deliberate and load-bearing: the stops a plan holds are OPTIMIZER
 * OUTPUT (services/routeOptimizer picked the ordering), so a draft records what
 * a machine proposed, not what a traveller decided. Only POST .../accept turns
 * a proposal into a declaration, and migration 2224's CHECK constraint
 * `route_plans_accepted_requires_evidence` makes an accepted state with no
 * recorded accepter unrepresentable. Map spec §10 (lib/routeHopSignal) reads
 * ONLY accepted plans for exactly this reason.
 */
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { asyncHandler } from "../lib/asyncHandler.js";
import { isTripKernelEnabled, executeTripCommand } from "../domain/trips/commands/tripKernel.js";
import { z } from "zod";
import { requireUser, sendError, canEditPlan, isAcceptedTripMember } from "../lib/http.js";
import { tripOperationalProjectionsGate } from "../domain/trips/policies/tripOperationalProjections.js";
import { sendTripRefusal } from "../domain/trips/contracts/tripReasonCodes.js";
import { getServiceClient } from "../lib/supabase.js";
import { nameVisibilitySet } from "../lib/publicIdentity.js";
import { optimizeRoute, isValidRouteCoordinates, type RouteStyle, type CandidateStop } from "../services/routeOptimizer.js";
import { deriveIntentMode } from "../compass/CompassIntentModeEngine.js";
import type { CompassContext } from "../compass/types.js";
import { makeConfidence } from "../lib/liveIntelligence.js";
import { resolveLocalHour } from "../lib/localTime.js";
import { canSeePlanItemLocation, gemsUndecided, PLAN_ITEM_PRIVACY_COLUMNS } from "../domain/trips/policies/privateAnchorAccess.js";
import { planItemAccessFor, withheldPlanItemStopIds } from "../server/trips/privateAnchorShares.js";
import { ownerOnlyAccess, WITHHELD_PLAN_TITLE } from "../domain/trips/policies/privateAnchorAccess.js"; import { bareGemId, gemIdsAmong } from "../services/hiddenGems/gemPlanItems.js";
import { logger } from "../lib/logger.js"; import { readPlanItemsInOrder } from "./plan.js"; import { identityWithheldAcrossBlocks } from "../services/telegraph/identityAcrossBlocks.js";

import { completeRouteQuote, publishMeasuredFare, requestRouteQuote, pendingRouteQuotes } from "../lib/masterRanking/publish.js";
const router = Router();
router.get("/route-plans/trail-quote-requests/pending",pendingTrailFares);
router.post("/route-plans/:planId/trail-quotes",publishTrailFares);
router.get("/route-plans/quote-requests/pending", pendingRouteQuotes);
router.post("/route-plans/:planId/quote-requests", requestRouteQuote);
router.post("/route-plans/:planId/quotes", completeRouteQuote);
router.post("/route-plans/:planId/event-menu-fares", publishMeasuredFare);
const UUID = /^[0-9a-f-]{36}$/i;

// ── Schemas ───────────────────────────────────────────────────────────────────

const LocationSchema = z.object({
  label: z.string().optional(),
  lat: z.number(),
  lng: z.number(),
}).strict().refine(isValidRouteCoordinates, {
  message: "Coordinates must be finite WGS84 latitude/longitude values",
});

const CandidateStopSchema = z.object({
  title: z.string().min(1),
  lat: z.number(),
  lng: z.number(),
  sourceType: z.string().optional(),
  sourceId: z.string().optional(),
  openingHoursNote: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
}).refine(isValidRouteCoordinates, {
  message: "Coordinates must be finite WGS84 latitude/longitude values",
});

const CreateRoutePlanSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  tripId: z.string().regex(UUID).optional().nullable(),
  routeStyle: z.enum(["nightlife", "scenic", "foodie", "low_walking", "custom"]).default("custom"),
  startLocation: LocationSchema.nullable().optional(),
  endLocation: LocationSchema.nullable().optional(),
  stops: z.array(CandidateStopSchema).min(2).max(20), originMediaId: z.string().regex(UUID).optional(),
});

const PatchStopSchema = z.object({
  checkpointStatus: z.enum(["pending", "arrived", "skipped", "cancelled"]).optional(),
  orderIndex: z.number().int().min(0).optional(),
  arrivedAt: z.string().datetime().optional().nullable(),
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function toCamelKey(s: string): string {
  return s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
}

function toCamel(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[toCamelKey(k)] = v;
  }
  return out;
}

// ── POST /api/route-plans ─────────────────────────────────────────────────────

router.post("/route-plans", asyncHandler(async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const parsed = CreateRoutePlanSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  const { title, tripId, routeStyle, startLocation, endLocation, stops, originMediaId } = parsed.data;

  if (tripId) {
    const isMember = await isAcceptedTripMember(client, tripId, user.id);
    if (!isMember) { sendError(res, "not_member", "You must be an accepted trip member"); return; }
    const permitted = await canEditPlan(client, tripId, user.id);
    if (permitted === null) { sendError(res, "not_found", "Trip not found"); return; }
    if (!permitted) { sendError(res, "forbidden", "You don't have permission to edit this trip plan"); return; }

    // §25 (census-trips §62, TR437): under the operational-projections gate a
    // route plan that names a trip is a VIEW over that trip's own plan — every
    // stop must be one of its plan items — not a second itinerary with its own
    // places. Where the gate is closed (every deployment today) the route plan
    // is created as before.
    const gate = await tripOperationalProjectionsGate(client);
    if (gate.enabled) {
      const { data: planItems, error: planErr } = await client.from("trip_plan_items").select("id").eq("trip_id", tripId).is("removed_at", null);
      if (planErr) { sendTripRefusal(res, "db_error", "TRIP_PROJECTION_UNAVAILABLE", "The trip's plan could not be read"); return; }
      const planIds = new Set(((planItems ?? []) as any[]).map((i) => String(i.id)));
      const stray = stops.filter((s) => s.sourceType !== "plan_item" || !s.sourceId || !planIds.has(String(s.sourceId)));
      if (stray.length > 0) {
        sendTripRefusal(res, "conflict", "TRIP_IDENTITY_STOP_NOT_IN_PLAN",
          `${stray.length} stop(s) are not plan items of this trip (${stray.map((s) => s.title).join(", ")}); a trip's route is its plan — add the place to the plan first`);
        return;
      }
    }
  }
  const gemStops = await gemIdsAmong(getServiceClient() ?? client, stops.map((s) => s.sourceType === "plan_item" ? null : s.sourceId)); if (!gemStops) { sendError(res, "degraded_unavailable", "We could not check these places right now. Please try again shortly."); return; } // a stop made from a gem is stored as one, whatever the app calls it: the readers close it by the gem, also once the gem is gone
  // sourceId is carried on CandidateStop so the optimizer preserves it through
  // reordering; stopInserts reads from os.stop directly (not stops[os.index]).
  const candidates: CandidateStop[] = stops.map((s) => ({
    title: s.title,
    lat: s.lat,
    lng: s.lng,
    sourceType: s.sourceType,
    sourceId: s.sourceId ?? null,
    openingHoursNote: s.openingHoursNote ?? null,
    category: s.category ?? null,
  }));

  // Derive Compass intent mode from traveler's local hour + route style.
  // This feeds through to compassExplanation so the AI rationale reflects the
  // user's current situational mode (night_mode vs explore_now, etc.).
  const hourUtc = await resolveLocalHour(client, user.id, null);
  const contextState = routeStyle === "nightlife"
    ? "night_mode"
    : routeStyle === "scenic"
    ? "exploring_now"
    : "normal";
  const compassIntentMode = deriveIntentMode({
    contextState,
    signals: { hourUtc, safeReturnActive: false },
  } as CompassContext);

  const planned = await planItemStopsAllowed(req, res, client, stops, tripId ?? null, user.id); if (!planned) return; // last before the write, so the answer is as recent as it can be
  const optimized = optimizeRoute(candidates.map((c) => ({ ...c, ...(c.sourceType === "plan_item" && c.sourceId ? planned.get(c.sourceId.toLowerCase()) : undefined) })), {
    style: routeStyle as RouteStyle,
    startLocation: startLocation ?? null,
    endLocation: endLocation ?? null,
    intentMode: compassIntentMode.primary,
  });
  const { data: plan, error: planErr } = await client
    .from("route_plans")
    .insert({
      owner_user_id: user.id,
      trip_id: tripId ?? null,
      title: title ?? "My Route",
      route_style: routeStyle,
      start_location: startLocation ?? null,
      end_location: endLocation ?? null,
      status: "draft",
      compass_explanation: optimized.compassExplanation ?? null,
      is_approximated: true,
    })
    .select("*")
    .single();

  if (planErr || !plan) {
    req.log.error({ err: planErr }, "create route_plan");
    sendError(res, "db_error", planErr?.message ?? "Failed to create route plan");
    return;
  }

  const planId = (plan as any).id as string;

  // Allowed values for route_stops.source_type DB enum.
  const VALID_SOURCE_TYPES = new Set(["manual", "place", "meetup", "hidden_gem", "discovery", "plan_item"]);
  /** Map client-side aliases to a canonical DB enum value. */
  const canonicalizeSourceType = (t: string | undefined): string => {
    if (!t || !VALID_SOURCE_TYPES.has(t)) return "manual";
    return t;
  };

  // os.stop is the original CandidateStop object (passed by reference through the
  // optimizer). Read sourceType/sourceId from it directly — never use os.index to
  // re-index into the original stops[] array, which breaks after NN + 2-opt reorder.
  const stopInserts = optimized.stops.map((os, i) => {
    const gemId = os.stop.sourceType !== "plan_item" && os.stop.sourceId && gemStops.has(os.stop.sourceId) ? bareGemId(os.stop.sourceId) : null; const canonicalType = gemId ? "hidden_gem" : canonicalizeSourceType(os.stop.sourceType);
    return {
      route_plan_id: planId,
      source_type: canonicalType,
      source_id: gemId ?? (canonicalType !== "manual" ? (os.stop.sourceId ?? null) : null),
      title: os.stop.title,
      structured_location: {
        label: os.stop.title,
        lat: os.stop.lat,
        lng: os.stop.lng,
      },
      order_index: i,
      checkpoint_status: "pending",
    };
  });

  const { data: insertedStops, error: stopsErr } = await client
    .from("route_stops")
    .insert(stopInserts)
    .select("id, order_index");

  if (stopsErr || !insertedStops) {
    req.log.error({ err: stopsErr }, "insert route_stops");
    sendError(res, "db_error", stopsErr?.message ?? "Failed to insert stops");
    return;
  }

  const stopIdByIndex = new Map((insertedStops as Array<{ id: string; order_index: number }>).map((s) => [s.order_index, s.id]));

  const legInserts = optimized.legs.map((leg) => ({
    route_plan_id: planId,
    from_stop_id: stopIdByIndex.get(leg.fromIndex) ?? null,
    to_stop_id: stopIdByIndex.get(leg.toIndex) ?? null,
    distance_meters: leg.distanceMeters,
    duration_seconds: leg.durationSeconds,
    mode: leg.mode,
    provider: "approximated",
    is_approximated: true,
    safety_notes: leg.safetyNotes ?? null,
  })).filter((l) => l.from_stop_id && l.to_stop_id);

  if (legInserts.length > 0) {
    const { error: legsErr } = await client.from("route_legs").insert(legInserts);
    if (legsErr) req.log.warn({ err: legsErr }, "insert route_legs partial failure");
  }

  // Link trip_plan_items.route_stop_id for stops whose sourceType is 'plan_item'.
  // This enables bidirectional navigation between itinerary items and route stops.
  const planItemLinks = stopInserts
    .map((si, idx) => ({
      sourceType: si.source_type,
      sourceId:   si.source_id,
      stopId:     stopIdByIndex.get(idx),
    }))
    .filter((x) => x.sourceType === "plan_item" && x.sourceId && x.stopId);

  // Trip Kernel path (Trips spec §25: a route plan integrates with the Trip by
  // ISSUING A TRIP COMMAND, not by writing the Trip's table itself). Only when
  // the plan is attached to a trip — a detached plan (tripId null) has no
  // aggregate to command and keeps the legacy write below. Best-effort in both
  // paths, exactly as before: a failed link is logged, never fatal.
  const kernelSc = getServiceClient();
  const kernel = planItemLinks.length > 0 && tripId && kernelSc && (await isTripKernelEnabled(kernelSc)) ? kernelSc : null;
  if (kernel && tripId) {
    for (const link of planItemLinks) {
      const r = await executeTripCommand(kernel, {
        commandId: randomUUID(),
        tripId,
        actorUserId: user.id,
        // Deterministic key: re-accepting the same plan re-links the same stop
        // without a second event (§22.4).
        idempotencyKey: `route-plan:${planId}:link:${link.sourceId}`,
        type: "LINK_PLAN_ROUTE_STOP",
        payload: { item_id: link.sourceId, route_stop_id: link.stopId },
      });
      if (!r.ok) {
        req.log.warn({ reason: r.reason, detail: r.detail, sourceId: link.sourceId }, "link trip_plan_item route_stop_id (kernel)");
      }
    }
  } else if (planItemLinks.length > 0) {
    for (const link of planItemLinks) {
      // trip-kernel:legacy-path — flag-off / detached-plan twin of LINK_PLAN_ROUTE_STOP above.
      const { error: linkErr } = await (client as any)
        .from("trip_plan_items")
        .update({ route_stop_id: link.stopId })
        .eq("id", link.sourceId);
      if (linkErr) {
        req.log.warn({ err: linkErr, sourceId: link.sourceId }, "link trip_plan_item route_stop_id");
      }
    }
  }

  const fullPlan = await savedRouteResponse(client, planId, user.id, plan as Record<string, unknown>);

  // census-media §21 — §45 "Media → Route". A route saved from a media item's
  // experience chain (the rail's save_route action sends `originMediaId`) is
  // recorded as that media's route outcome, keyed by the plan id so a later
  // stop arrival or completion can be attributed to it. Only for a media row
  // that exists and is active; fire-and-forget, gated by MEDIA_ANALYTICS_ENABLED.
  if (originMediaId) {
    const svc = getServiceClient();
    if (svc) {
      void (async () => {
        const { data: post, error: postErr } = await svc.from("posts").select("id, status").eq("id", originMediaId).maybeSingle();
        if (postErr || !post || (post as any).status !== "active") return;
        const { recordMediaEvent } = await import("../lib/mediaAnalytics.js");
        recordMediaEvent("media_route", { media_id: originMediaId, viewer_id: user.id, route_plan_id: planId, action_id: "save_route", surface: "route_plan" }, svc);
      })().catch(() => {});
    }
  }

  res.status(201).json({
    ...routePlanForReader(requestLocale(req), fullPlan),
    warnings: optimized.warnings.map((warning) => routeNote(requestLocale(req), warning)),
    totalDistanceMeters: optimized.totalDistanceMeters,
    totalDurationSeconds: optimized.totalDurationSeconds,
  });
}));

// ── GET /api/route-plans/:id ──────────────────────────────────────────────────

router.get("/route-plans/:id", asyncHandler(async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid plan id"); return; }

  const fullPlan = await fetchFullPlan(client, id, user.id); if (fullPlan === "unread") { sendError(res, "degraded_unavailable", ROUTE_UNREAD); return; }
  if (!fullPlan) { sendError(res, "not_found", "Route plan not found"); return; }

  const plan = fullPlan.plan as any;
  if (plan.ownerUserId !== user.id) {
    if (plan.tripId) {
      const isMember = await isAcceptedTripMember(client, plan.tripId, user.id);
      if (!isMember) { sendError(res, "forbidden", "Not a trip member"); return; }
    } else {
      sendError(res, "forbidden", "Not the route owner"); return;
    }
  }

  if (plan.ownerUserId === user.id && process.env.EVENT_MENU_FARE_PRODUCER_SECRET && ['draft','active'].includes(plan.status)) {
    res.set('Cache-Control', 'private, no-store').json({...routePlanForReader(requestLocale(req), fullPlan), quoteRequestsAvailable:true});
    return;
  }
  res.json(routePlanForReader(requestLocale(req), fullPlan));
}));

// ── GET /api/route-plans/for-trip/:tripId ──────────────────────────────────────
//
// The Trip Map (§11) renders "routes from the route plan", but the map is opened
// with a tripId, not a plan id. This returns the VIEWER'S OWN route plan for the
// trip — the accepted (status='active') one if present, else the most recently
// updated — so the map can draw the route line without the client reconstructing
// route intelligence (§19). Scoped to owner_user_id = the caller, so a member
// only ever sees their own plan (no cross-member disclosure). Returns null when
// the viewer has no route plan for the trip.
//
// The two-segment path never collides with GET /route-plans/:id (one segment).
router.get("/route-plans/for-trip/:tripId", asyncHandler(async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { tripId } = req.params;
  if (!UUID.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }

  const { data: plans, error } = await (client as any)
    .from("route_plans")
    .select("id, status, updated_at")
    .eq("owner_user_id", user.id)
    .eq("trip_id", tripId)
    .order("updated_at", { ascending: false });
  if (error) { req.log.error({ err: error }, "route plans for trip"); sendError(res, "db_error", error.message ?? "Failed to read route plans"); return; }

  const list = (plans ?? []) as Array<{ id: string; status: string }>;
  // Prefer the accepted plan (§10: only accepted plans are declarations), else
  // the most recently updated draft.
  const chosen = list.find((p) => p.status === "active") ?? list[0] ?? null;
  if (!chosen) { res.json(null); return; }

  const fullPlan = await fetchFullPlan(client, chosen.id, user.id); if (fullPlan === "unread") { sendError(res, "degraded_unavailable", ROUTE_UNREAD); return; }
  res.json(routePlanForReader(requestLocale(req), fullPlan ?? null));
}));

// ── POST /api/route-plans/:id/accept ──────────────────────────────────────────
//
// THE ACCEPTANCE TRANSITION — the only writer of route_plans.status='active'.
//
// WHY IT EXISTS. Until this endpoint, `status` was written exactly once, as
// 'draft', so the enum's accepted states were unreachable and there was no way
// to tell a plan a traveller ADOPTED from one the optimizer merely GENERATED.
// That distinction is the whole basis on which Map spec §10 may treat a route
// leg as a signal at all: an optimizer's proposed ordering is a machine's guess
// about where somebody might go, and aggregating those would publish what a
// machine proposed rather than what people did.
//
// WHAT MAKES AN ACCEPTED PLAN DISTINGUISHABLE, IN THE DATA:
//   status='active' AND accepted_at IS NOT NULL AND accepted_by_user_id IS NOT
//   NULL — and migration 2224's CHECK constraint makes any other combination
//   unrepresentable, so a reader is trusting the database rather than trusting
//   that every future writer remembers to stamp all three.
//
// OWNER ONLY. Acceptance is a declaration about the accepter's own intended
// movement, so it is not a trip-editing permission: a trip editor may reshape
// somebody else's plan (canEditPlan), but may not declare on their behalf. This
// also keeps the §10 actor unambiguous — one accepted plan contributes exactly
// one person, the one who pressed accept.
//
// IDEMPOTENT, AND DELIBERATELY NOT RE-STAMPING. Re-accepting an already-active
// plan returns the existing acceptance untouched. Re-stamping accepted_at would
// let a client refresh a plan's freshness on demand and hold a stale hop inside
// the crowd-flow window indefinitely — a freshness gate anyone can reset is not
// a freshness gate.
//
// ACCEPTANCE IS NOT CONSENT TO PUBLISH. Nothing here reads or requires
// route_flow_contribution_consent: a traveller may accept a plan and contribute
// nothing. Consent is checked at READ time (lib/routeHopSignal), so a
// withdrawal takes effect immediately and retroactively.

router.post("/route-plans/:id/accept", asyncHandler(async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid plan id"); return; }

  const { data: plan } = await client
    .from("route_plans")
    .select("id, owner_user_id, status, accepted_at, accepted_by_user_id")
    .eq("id", id)
    .maybeSingle();

  if (!plan) { sendError(res, "not_found", "Route plan not found"); return; }

  if ((plan as any).owner_user_id !== user.id) {
    sendError(res, "forbidden", "Only the route owner can accept this plan"); return;
  }

  const status = (plan as any).status as string;

  if (status === "active") {
    res.json({
      id,
      status,
      acceptedAt:        (plan as any).accepted_at ?? null,
      acceptedByUserId:  (plan as any).accepted_by_user_id ?? null,
      alreadyAccepted:   true,
    });
    return;
  }
  if (status !== "draft") {
    sendError(res, "invalid_state_transition", `A ${status} route plan cannot be accepted`);
    return;
  }

  const acceptedAt = new Date().toISOString();
  // Compare-and-set on status='draft': two concurrent accepts collapse to one
  // acceptance instead of racing to overwrite each other's timestamp.
  const { data: updated, error: acceptErr } = await (client as any)
    .from("route_plans")
    .update({
      status:              "active",
      accepted_at:         acceptedAt,
      accepted_by_user_id: user.id,
      updated_at:          acceptedAt,
    })
    .eq("id", id)
    .eq("status", "draft")
    .select("id, status, accepted_at, accepted_by_user_id")
    .maybeSingle();

  if (acceptErr) {
    req.log.error({ err: acceptErr }, "accept route_plan");
    sendError(res, "db_error", acceptErr.message ?? "Failed to accept route plan");
    return;
  }
  if (!updated) {
    // The compare-and-set matched nothing: the plan left 'draft' between the
    // read and the write. Say so rather than reporting a success we did not do.
    sendError(res, "conflict", "Route plan changed state while being accepted");
    return;
  }

  res.json({
    id:               (updated as any).id,
    status:           (updated as any).status,
    acceptedAt:       (updated as any).accepted_at,
    acceptedByUserId: (updated as any).accepted_by_user_id,
    alreadyAccepted:  false,
  });
}));

// ── POST /api/route-plans/:id/complete ────────────────────────────────────────
//
// THE TERMINATION TRANSITION — the only writer of route_plans.status='completed'.
//
// WHY THIS EXISTS. Acceptance had a canonical server mutation and termination did
// not, so a walk that finished stayed 'active' forever. That is not cosmetic:
// lib/routeHopSignal.ts:118 declares ACCEPTED_PLAN_STATUS='active' as the ONLY
// status that contributes to the §10 Crowd Flow aggregate, precisely because
// "a completed plan is a past journey, not a live intent". With nothing ever
// writing a terminal status, an ended walk kept contributing route-flow
// intelligence for the whole freshness window after the traveller went home.
//
// NO NEW SCHEMA. 'completed' is an existing label of the route_plan_status enum
// (draft | active | completed | cancelled) and accepted_at / accepted_by_user_id
// are left UNTOUCHED: migration 2224's CHECK requires any non-draft row to carry
// both, and the acceptance instant remains the honest observation time for the
// hops already derived from it. Clearing them would both violate the constraint
// and rewrite history.
router.post("/route-plans/:id/complete", asyncHandler(async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid plan id"); return; }

  const { data: plan } = await client
    .from("route_plans")
    .select("id, owner_user_id, status, accepted_at, accepted_by_user_id")
    .eq("id", id)
    .maybeSingle();

  if (!plan) { sendError(res, "not_found", "Route plan not found"); return; }

  if ((plan as any).owner_user_id !== user.id) {
    sendError(res, "forbidden", "Only the route owner can complete this plan"); return;
  }

  const status = (plan as any).status as string;

  // Idempotent: ending an already-ended route is a no-op success, so a retried
  // or double-tapped "End route" cannot surface as an error to the traveller.
  if (status === "completed") {
    res.json({
      id,
      status,
      acceptedAt:         (plan as any).accepted_at ?? null,
      alreadyCompleted:   true,
    });
    return;
  }
  if (status !== "active") {
    sendError(res, "invalid_state_transition", `A ${status} route plan cannot be completed`);
    return;
  }

  const completedAt = new Date().toISOString();
  // Compare-and-set on status='active', matching the accept path: two concurrent
  // completions collapse to one instead of racing.
  const { data: updated, error: completeErr } = await (client as any)
    .from("route_plans")
    .update({ status: "completed", updated_at: completedAt })
    .eq("id", id)
    .eq("status", "active")
    .select("id, status, accepted_at, accepted_by_user_id")
    .maybeSingle();

  if (completeErr) {
    req.log.error({ err: completeErr }, "complete route_plan");
    sendError(res, "db_error", completeErr.message ?? "Failed to complete route plan");
    return;
  }
  if (!updated) {
    sendError(res, "conflict", "Route plan changed state while being completed");
    return;
  }

  // census-media §21 — §44 "Experience completed": the traveller ended a route
  // they saved FROM MEDIA. Attribution reads their own media_route event for
  // this plan id; no media origin, no event.
  {
    const svc = getServiceClient();
    if (svc) void import("../lib/mediaAnalytics.js").then((m) => m.recordExperienceCompletionIfAttributable(svc, { userId: user.id, routePlanId: id })).catch(() => {});
  }

  res.json({
    id:               (updated as any).id,
    status:           (updated as any).status,
    acceptedAt:       (updated as any).accepted_at,
    alreadyCompleted: false,
  });
}));

// ── PATCH /api/route-plans/:id/stops/:stopId ──────────────────────────────────

router.patch("/route-plans/:id/stops/:stopId", asyncHandler(async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { id, stopId } = req.params;
  if (!UUID.test(id) || !UUID.test(stopId)) {
    sendError(res, "invalid_payload", "Invalid plan or stop id"); return;
  }

  const parsed = PatchStopSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const { data: plan } = await client
    .from("route_plans")
    .select("id, owner_user_id, trip_id")
    .eq("id", id)
    .maybeSingle();

  if (!plan) { sendError(res, "not_found", "Route plan not found"); return; }

  const ownerId = (plan as any).owner_user_id as string;
  const tripId = (plan as any).trip_id as string | null;
  const isOwner = ownerId === user.id;

  if (!isOwner) {
    if (tripId) {
      const permitted = await canEditPlan(client, tripId, user.id);
      if (!permitted) { sendError(res, "forbidden", "No permission to update route stops"); return; }
    } else {
      sendError(res, "forbidden", "Only the route owner can update stops"); return;
    }
  }

  const patch: Record<string, unknown> = {};
  if (parsed.data.checkpointStatus !== undefined) patch.checkpoint_status = parsed.data.checkpointStatus;
  if (parsed.data.orderIndex !== undefined) patch.order_index = parsed.data.orderIndex;
  if (parsed.data.arrivedAt !== undefined) patch.arrived_at = parsed.data.arrivedAt ?? null;
  if (parsed.data.checkpointStatus === "arrived" && !patch.arrived_at) {
    patch.arrived_at = new Date().toISOString();
  }
  patch.updated_at = new Date().toISOString();

  const { data: updated, error: patchErr } = await client
    .from("route_stops")
    .update(patch)
    .eq("id", stopId)
    .eq("route_plan_id", id)
    .select("*")
    .single();

  if (patchErr || !updated) {
    req.log.error({ err: patchErr }, "patch route_stop");
    sendError(res, "db_error", patchErr?.message ?? "Failed to update stop");
    return;
  }

  // census-media §21 — §26/§45 real-world ARRIVAL, where safely measurable: the
  // traveller themselves marked this stop arrived. Recorded only when one of
  // their own media-originated actions produced this route.
  if (parsed.data.checkpointStatus === "arrived") {
    const svc = getServiceClient();
    if (svc) void import("../lib/mediaAnalytics.js").then((m) => m.recordMediaArrivalIfAttributable(svc, { userId: user.id, routePlanId: id, source: "route_stop" })).catch(() => {});
  }

  res.json(toCamel(shownStop(updated as Record<string, unknown>, await withheldPlanItemStopIds(client, [updated as Record<string, unknown>], tripId, user.id, () => ownerId)))); // the app puts this answer in the place of the stop it has, so it says no more than GET does
}));

// ── GET /api/route-plans/:id/members ─────────────────────────────────────────
// Returns route_plan_members (who has explicitly joined) + shared checkpoint progress.

router.get("/route-plans/:id/members", asyncHandler(async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid plan id"); return; }

  const { data: plan } = await client
    .from("route_plans")
    .select("id, owner_user_id, trip_id")
    .eq("id", id)
    .maybeSingle();

  if (!plan) { sendError(res, "not_found", "Route plan not found"); return; }

  const isOwner = (plan as any).owner_user_id === user.id;
  const tripId  = (plan as any).trip_id as string | null;

  if (!isOwner) {
    if (tripId) {
      const isMember = await isAcceptedTripMember(client, tripId, user.id);
      if (!isMember) { sendError(res, "forbidden", "Not a trip member"); return; }
    } else {
      sendError(res, "forbidden", "Not the route owner"); return;
    }
  }

  // Fetch joined members from route_plan_members; their profiles are step two (readRoutePlanMemberProfiles)
  const { data: members, error: membersErr } = await (client as any)
    .from("route_plan_members")
    .select("user_id, joined_at") // census-trips wave 5: no `profiles(...)` embed — route_plan_members.user_id keys auth.users, not profiles (PGRST200, which the unread error turned into `members: []`)
    .eq("route_plan_id", id);
  if (membersErr) { req.log.error({ err: membersErr }, "route plan members read failed"); sendError(res, "db_error", "Route plan members could not be read"); return; }
  // Shared checkpoint progress
  const { data: stops, error: stopsErr } = await (client as any)
    .from("route_stops")
    .select("id, checkpoint_status")
    .eq("route_plan_id", id);
  if (stopsErr) { req.log.error({ err: stopsErr }, "route plan progress read failed"); sendError(res, "db_error", "Route plan progress could not be read"); return; } // census-trips wave 5: an unread error showed 0 of 0 stops
  const totalStops    = (stops ?? []).length;
  const arrivedCount  = (stops ?? []).filter(
    (s: Record<string, unknown>) => s.checkpoint_status === "arrived",
  ).length;

  // Universal display-name rule: members show @handle unless opted in.
  const memberProfiles = await readRoutePlanMemberProfiles(getServiceClient() ?? client, (members as any[]) ?? []); if (!memberProfiles) { req.log.error("route plan members: profiles unreadable"); sendError(res, "db_error", "Route plan member profiles could not be read"); return; } const allowedMemberNames = await nameVisibilitySet(
    getServiceClient(),
    (members ?? []).map((m: any) => m.user_id),
  );
  const across = await identityWithheldAcrossBlocks(getServiceClient() ?? client, user.id, (members ?? []).map((m: any) => m.user_id)); for (const m of (members ?? []) as any[]) if (across.withhold(m.user_id)) { memberProfiles.delete(m.user_id); allowedMemberNames.delete(m.user_id); } /* across a block: "Traveler", no photo */ const result = ((members as any[]) ?? []).map((row: any) => ({ ...row, profiles: memberProfiles.get(row.user_id) ?? null })).map((m: any) => ({ // census-trips wave 5: step two's profile under the embed's old key
    userId:      m.user_id,
    displayName: (m.user_id === user.id || allowedMemberNames.has(m.user_id as string))
      ? (m.profiles?.display_name ?? "Traveler")
      : (m.profiles?.handle ? `@${m.profiles.handle}` : "Traveler"),
    avatarUrl:   m.profiles?.avatar_url ?? null,
    isOwner:     m.user_id === (plan as any).owner_user_id,
    joinedAt:    m.joined_at,
    arrivedCount,
    totalCount:  totalStops,
  }));

  res.json({ members: result, totalStops, arrivedCount });
}));

// ── POST /api/route-plans/:id/members — join ──────────────────────────────────

router.post("/route-plans/:id/members", asyncHandler(async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid plan id"); return; }

  const { data: plan } = await client
    .from("route_plans")
    .select("id, trip_id, owner_user_id")
    .eq("id", id)
    .maybeSingle();

  if (!plan) { sendError(res, "not_found", "Route plan not found"); return; }

  const tripId = (plan as any).trip_id as string | null;

  if (!tripId) {
    // Non-trip (private) route plans: only the owner can join their own plan.
    // Without this gate any authenticated user who discovers the UUID could
    // mutate membership on a private route.
    if ((plan as any).owner_user_id !== user.id) {
      sendError(res, "forbidden", "Private route plans can only be joined by the owner"); return;
    }
  } else {
    // Trip-linked plans: only accepted trip members may join
    const isMember = await isAcceptedTripMember(client, tripId, user.id);
    if (!isMember) { sendError(res, "forbidden", "Only trip members can join this route"); return; }
  }

  const { error } = await (client as any)
    .from("route_plan_members")
    .upsert({ route_plan_id: id, user_id: user.id }, { onConflict: "route_plan_id,user_id" });

  if (error) {
    req.log.error({ err: error }, "join route_plan_members");
    sendError(res, "db_error", error.message); return;
  }

  res.status(201).json({ joined: true });
}));

// ── DELETE /api/route-plans/:id/members — leave ───────────────────────────────

router.delete("/route-plans/:id/members", asyncHandler(async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid plan id"); return; }

  const { error } = await (client as any)
    .from("route_plan_members")
    .delete()
    .eq("route_plan_id", id)
    .eq("user_id", user.id);

  if (error) {
    req.log.error({ err: error }, "leave route_plan_members");
    sendError(res, "db_error", error.message); return;
  }

  res.status(204).send();
}));

// ── DELETE /api/route-plans/:id ───────────────────────────────────────────────

router.delete("/route-plans/:id", asyncHandler(async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid plan id"); return; }

  const { data: plan } = await client
    .from("route_plans")
    .select("id, owner_user_id")
    .eq("id", id)
    .maybeSingle();

  if (!plan) { sendError(res, "not_found", "Route plan not found"); return; }
  if ((plan as any).owner_user_id !== user.id) {
    sendError(res, "forbidden", "Only the route owner can delete this plan"); return;
  }

  const { error } = await client.from("route_plans").delete().eq("id", id);
  if (error) { sendError(res, "db_error", error.message); return; }

  res.status(204).send();
}));

// ── Helper: fetch full plan ───────────────────────────────────────────────────

async function fetchFullPlan(client: ReturnType<typeof import("../lib/supabase.js").getServiceClient>, id: string, viewerId: string, partial = false) {
  const { data: plan, error: planErr } = await (client as any)
    .from("route_plans")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (planErr) return partial ? null : "unread" as const; if (!plan) return null; // unreadable is not "not found": the open route screen drops the route on a 404

  const [stopsResult, legsResult] = await Promise.all([
    (client as any)
      .from("route_stops")
      .select("*")
      .eq("route_plan_id", id)
      .order("order_index", { ascending: true }),
    (client as any)
      .from("route_legs")
      .select("*")
      .eq("route_plan_id", id)
      .order("created_at", { ascending: true }),
  ]);
  if (!partial && (stopsResult.error || legsResult.error)) return "unread" as const; // nor is it a route without stops
  // For trip-linked plans, include the primary accommodation location from
  // trip_plan_items so the mobile screen can warn if the last stop is far
  // from where the user is staying.
  let tripAccommodationLocation: { lat: number; lng: number; label?: string } | null = null;
  const tripId = (plan as Record<string, unknown>).trip_id as string | null;
  if (tripId) {
    // census-trips §81 (TR256): the stay this viewer may see — their own, a
    // granted one, or one not marked private. Before, the FIRST accommodation
    // item was served whoever had added it, so a crew member received another
    // member's private hotel coordinates on every route-plan read. The read's
    // error is bound: an unreadable plan is no stay shown, not someone's.
    const { data: stays, error: stayErr } = await (client as any)
      .from("trip_plan_items")
      .select("id, title, location_name, lat, lng, source_id, creator_id, location_is_private, privacy_scope" satisfies `${string}, ${typeof PLAN_ITEM_PRIVACY_COLUMNS}`)
      .eq("trip_id", tripId)
      .eq("category", "accommodation")
      .is("removed_at", null)
      .order("day_date", { ascending: true })
      .limit(20);
    if (stayErr) logger.warn({ err: stayErr.message, tripId }, "route plan: accommodation unreadable — no stay shown");
    const access = getServiceClient() ? await planItemAccessFor(getServiceClient()!, tripId, viewerId) : ownerOnlyAccess(viewerId, "unread"); if (!partial && !stayErr && gemsUndecided(access, stays as any[])) return "unread" as const; // the stay left out may be the reader's own hotel
    const accommodationItem = stayErr ? null : ((stays ?? []) as any[]).find((s) => canSeePlanItemLocation(access, s)) ?? null;

    if (accommodationItem?.lat != null && accommodationItem?.lng != null) {
      const sl = { lat: accommodationItem.lat, lng: accommodationItem.lng, label: accommodationItem.location_name ?? accommodationItem.title } as Record<string, unknown>;
      if (sl.lat != null && sl.lng != null) {
        tripAccommodationLocation = {
          lat:   sl.lat as number,
          lng:   sl.lng as number,
          label: (accommodationItem.title ?? sl.label ?? "Accommodation") as string,
        };
      }
    }
  }

  // census-trips §86 (lane C, wave 5): a stop made from a PRIVATE plan item
  // carries that item's title and coordinates, and another crew member reading
  // this route (GET /route-plans/:id) received them. Lead ruling D-65: owner-only
  // covers the place and its name. A viewer who is not the route's owner gets
  // such a stop as a slot — no title, no location, no notes, no source id — and
  // no leg to or from it (a leg's distance is derived from the place). An
  // unreadable item or access read withholds every plan-item stop.
  const rawStops = (stopsResult.data ?? []) as Array<Record<string, unknown>>;
  const withheldStopIds = await withheldPlanItemStopIds(client, rawStops, tripId, viewerId, () => (plan as Record<string, unknown>).owner_user_id as string | null);
  if (!partial && withheldStopIds.gemsUnread) return "unread" as const; // what is withheld may be the reader's own places
  const visibleStops = rawStops.map((s) => shownStop(s, withheldStopIds)); // The scenic style writes the titles of stops into the explanation, so it goes with the stop.
  if (withheldStopIds.size) (plan as Record<string, unknown>).compass_explanation = null;
  const visibleLegs = ((legsResult.data ?? []) as Array<Record<string, unknown>>)
    .filter((l) => !withheldStopIds.has(String(l.from_stop_id)) && !withheldStopIds.has(String(l.to_stop_id)));

  return {
    plan: {
      ...toCamel(plan as Record<string, unknown>),
      tripAccommodationLocation,
    },
    stops: visibleStops.map((s: Record<string, unknown>) => toCamel(s)),
    // Phase 8 — route timing is approximated (no live routing source is
    // configured): label each leg's timing honestly as historical estimate.
    legs: visibleLegs.map((l: Record<string, unknown>) => ({
      ...toCamel(l),
      timingConfidence: makeConfidence(
        (l.provider as string) === "approximated" ? "historical" : "verified_live",
        (l.provider as string) === "approximated"
          ? "Estimated timing — not verified against live traffic or transit data."
          : undefined,
      ),
    })),
  };
}

export default router;

/**
 * census-trips (wave 5, 2026-10-17) — the route-plan members' profiles, read in
 * two steps.
 *
 * WHAT WAS BROKEN. GET /api/route-plans/:id/members embedded `profiles(...)`
 * from `route_plan_members`. That table's user_id key,
 * `route_plan_members_user_id_fkey`, runs to auth.users (production catalog,
 * read 2026-10-17; migration 0059 and the 2026-08-19 baseline agree), and no key
 * joins it to public.profiles. PostgREST answered PGRST200. The route read only
 * `data`, so the refusal reached the client as `members: []`: no route plan in
 * production ever showed who had joined.
 *
 * NOW, no migration. The members are read on their own; then ONE batched read
 * of public.profiles by id, on the service client as GET /trips/:tripId/members
 * reads its crew (the caller is already authorised as the plan's owner or an
 * accepted trip member above). profiles.id IS the auth user id, so `user_id` is
 * the profile key. The fields are exactly the embed's.
 *
 * STANDING. None applied, as on the trip's own crew roster (GET
 * /trips/:tripId/members lists every member whatever their account state). A
 * member with no profile row is listed as "Traveler" with no avatar, as the
 * embed rendered a missing row.
 *
 * FAILURE. `null` when the read fails; the route answers `db_error`, as it now
 * does for an unreadable members or stops read. Nothing is served as "nobody
 * joined" or "0 of 0 stops" because a read failed.
 */
const ROUTE_PLAN_MEMBER_PROFILE_COLUMNS = "id, display_name, handle, avatar_url";

interface RoutePlanMemberProfile {
  display_name: string | null;
  handle: string | null;
  avatar_url: string | null;
}

async function readRoutePlanMemberProfiles(
  sc: any,
  rows: ReadonlyArray<{ user_id?: unknown }>,
): Promise<Map<string, RoutePlanMemberProfile> | null> {
  const ids = [...new Set(rows.map((r) => r.user_id).filter((v): v is string => typeof v === "string" && v !== ""))];
  if (ids.length === 0) return new Map();
  try {
    const { data, error } = await sc.from("profiles").select(ROUTE_PLAN_MEMBER_PROFILE_COLUMNS).in("id", ids);
    if (error || !Array.isArray(data)) return null;
    const out = new Map<string, RoutePlanMemberProfile>();
    for (const p of data as Array<Record<string, unknown>>) {
      if (typeof p?.id !== "string") continue;
      out.set(p.id, {
        display_name: (p.display_name as string | null | undefined) ?? null,
        handle: (p.handle as string | null | undefined) ?? null,
        avatar_url: (p.avatar_url as string | null | undefined) ?? null,
      });
    }
    return out;
  } catch {
    return null;
  }
}
const ROUTE_UNREAD = "Could not load this route. Please try again.";

// Only after the write succeeded. Both mobile callers open a stored route by
// id, so a read failure here must not invite them to repeat the creation.
async function savedRouteResponse(client: Parameters<typeof fetchFullPlan>[0], planId: string, viewerId: string, stored: Record<string, unknown>) {
  try {
    const full = await fetchFullPlan(client, planId, viewerId, true);
    if (full && full !== "unread") return full;
  } catch {
    // A rejected transport promise has the same outcome as a failed read.
  }
  logger.warn({ planId }, "route plan stored but readback unavailable");
  return { plan: { ...toCamel(stored), tripAccommodationLocation: null }, stops: [], legs: [] };
}

/** The title and place of a plan item, as the plan has them. */
type PlannedStop = { title: string; lat: number; lng: number };

/**
 * A plan item as a stop carries its title and coordinates, and the caller's copy
 * may be older than the plan. So: does the plan read (GET /trips/:tripId/plan)
 * show the caller every item these stops name, place included, right now? If so,
 * what is stored is the plan's title and place (by item id), not the caller's.
 * `unread` when that cannot be decided. An item is looked up on `tripId`, or on
 * its own trip when the request names none.
 */
async function planItemStopsNow(
  client: import("@supabase/supabase-js").SupabaseClient, stops: ReadonlyArray<{ sourceType?: string; sourceId?: string }>, tripId: string | null, userId: string,
): Promise<ReadonlyMap<string, PlannedStop> | "no" | "unread"> {
  const wanted = new Set(stops.flatMap((s) => (s.sourceType === "plan_item" && s.sourceId ? [s.sourceId.toLowerCase()] : [])));
  const planned = new Map<string, PlannedStop>();
  if (wanted.size === 0) return planned;
  if ([...wanted].some((id) => !UUID.test(id))) return "no";
  try {
    let tripIds = tripId ? [tripId] : [];
    if (!tripId) {
      const { data, error } = await client.from("trip_plan_items").select("trip_id").in("id", [...wanted]);
      if (error || !data) return "unread";
      tripIds = [...new Set(data.map((row) => String(row.trip_id)))];
    }
    let undecided = false;
    for (const id of tripIds) {
      if (!tripId && !(await isAcceptedTripMember(client, id, userId))) return "no";
      const [{ data, error }, access] = await Promise.all([readPlanItemsInOrder(client, id, () => {}), planItemAccessFor(client, id, userId)]);
      if (error || !data) return "unread";
      for (const row of data) {
        if (!wanted.has(String(row.id)) || row.lat == null || row.lng == null || !canSeePlanItemLocation(access, row)) continue;
        const now = { title: String(row.title), lat: Number(row.lat), lng: Number(row.lng) };
        if (isValidRouteCoordinates(now)) planned.set(String(row.id), now);
      }
      // A share or selection that could not be read admits nobody, but it is no answer either.
      if (access.status === "unread" || access.selectionUnread) undecided = true;
    }
    return planned.size === wanted.size ? planned : undecided ? "unread" : "no";
  } catch {
    return "unread";
  }
}

/** Null when the request was refused. Neither refusal says which stop it is about, or why. */
async function planItemStopsAllowed(req: import("express").Request, res: import("express").Response, ...asked: Parameters<typeof planItemStopsNow>): Promise<ReadonlyMap<string, PlannedStop> | null> {
  const planned = await planItemStopsNow(...asked);
  if (planned === "unread") {
    req.log.warn({ tripId: asked[2] }, "create route_plan: the plan items could not be checked");
    sendError(res, "degraded_unavailable", "We could not check your stops right now, so the route was not created. Please try again shortly.");
    return null;
  }
  if (planned === "no") {
    sendTripRefusal(res, "conflict", "TRIP_IDENTITY_STOP_NOT_IN_PLAN", "One or more stops are no longer available in the plan, so the route was not created. Check your stops and try again.");
    return null;
  }
  return planned;
}

/** A stop as this viewer receives it: the slot without its place when it is withheld from them. */
function shownStop(stop: Record<string, unknown>, withheld: ReadonlySet<string>): Record<string, unknown> {
  return withheld.has(String(stop.id))
    ? { ...stop, title: WITHHELD_PLAN_TITLE, structured_location: {}, notes: null, source_id: null, ...("source_type" in stop ? { source_type: "manual" } : {}), location_withheld: true }
    : stop;
}

import { requestLocale, type ServerLocale } from "../i18n/index.js";
import { routeExplanation, routeNote } from "../domain/trips/services/tripTexts.js";
import { confidenceForReader } from "../compass/readerTexts.js";

/** A route is stored in English and may be read by a whole crew. Names that people gave the route and its stops stay. */
function routePlanForReader<T>(locale: ServerLocale, full: T): T {
  if (locale === "en" || !full) return full;
  const { plan, legs } = full as unknown as { plan: Record<string, unknown>; legs: Array<Record<string, unknown>> };
  return {
    ...full,
    plan: {
      ...plan, ...(plan.title === "My Route" ? { title: routeNote(locale, plan.title) } : {}),
      ...(typeof plan.compassExplanation === "string" ? { compassExplanation: routeExplanation(locale, plan.compassExplanation) } : {}),
    },
    legs: legs.map((leg) => {
      const confidence = confidenceForReader(locale, leg.timingConfidence as { dataNote?: string } | undefined);
      return confidence?.dataNote ? { ...leg, timingConfidence: { ...confidence, dataNote: routeNote(locale, confidence.dataNote) } } : { ...leg, timingConfidence: confidence };
    }),
  };
}
