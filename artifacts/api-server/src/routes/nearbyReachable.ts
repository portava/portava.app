/**
 * Nearby & Available — the §4 / §30A.2 read surface.
 *
 *   GET /api/nearby/reachable     the viewer's ReachablePersonProjection list
 *
 *   flag: nearby_reachable_enabled (no row exists → OFF; fail-closed)
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * WHAT THIS ROUTE DOES NOT ACCEPT, AND WHY THAT IS THE DESIGN
 * ══════════════════════════════════════════════════════════════════════════════
 *
 * There is no `lat`, no `lng`, no `radiusKm` and no `precision` parameter.
 *
 *   • No viewport, because a viewport is the "who is near this point" query
 *     §4.6 separates the social graph from. The candidate set is the viewer's
 *     circle members and accepted trip crew, resolved server-side.
 *   • No caller-supplied position, because a client that can state where the
 *     viewer is can state where the viewer is not, and the whole ladder below
 *     would then be computed from an unverified input.
 *   • No precision parameter, because the answer is bucketed by construction —
 *     `ReachablePersonProjection.proximity.precision` is the literal type
 *     `"bucket"`. There is nothing for a parameter to widen.
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * THE RESPONSE, THE LOG AND THE ORDER
 * ══════════════════════════════════════════════════════════════════════════════
 *
 * RESPONSE: the projections are serialised as they are built. No enrichment step
 * adds a coordinate, and there is nothing in the body finer than a bucket name.
 *
 * LOG: the one log line this handler writes carries `reachableTelemetry` —
 * counts per bucket, counts per refusal reason, and two booleans. It never
 * carries a person id, a city, a coordinate or a raw timestamp, because a log
 * line naming the bucket one specific person fell into is a disclosure with a
 * longer retention than the response that caused it. Handler failures log the
 * message and stage, which are ours, not the traveller's position.
 *
 * ORDER: `orderReachablePeople` sorts on rank then a per-(viewer, person) hash.
 * The handler does not re-sort. A "nearest first" convenience sort added here
 * would reintroduce the disclosure the projection was built to avoid, which is
 * why the ordering lives with the ranker and not with the transport.
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * POLL QUANTISATION (§4.5)
 * ══════════════════════════════════════════════════════════════════════════════
 *
 * `nowMs` is floored to POLL_QUANTUM_MS before it reaches the loader, and every
 * time-derived output (freshness, overlap band, `generatedAt`) is computed from
 * that instant. Two requests inside one quantum are therefore byte-identical:
 * refreshing faster than the quantum returns strictly no new information, so the
 * refresh loop §4.5 warns about yields nothing to difference. The rate limit
 * below bounds the cost; the quantum bounds the INFORMATION, and only the second
 * one closes a side channel.
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * INVISIBLE MODE (§4.4), BOTH HALVES
 * ══════════════════════════════════════════════════════════════════════════════
 *
 * A viewer in invisible mode is not refused here. They lose proximity — their
 * own point is withheld, so every bucket is `unknown` — and they are absent from
 * everyone else's list, which is the suppression half. They keep this surface's
 * availability content and their private map (`viewerMayUsePrivateMap`), which
 * is the half a global off-switch would have broken.
 */
import { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
import { checkRateLimit } from "../lib/rateLimit.js";
import { invisibleModeTelemetry } from "../lib/invisibleMode.js";
import { viewerFacingNotShown, viewerMayUsePrivateMap } from "../services/telegraph/reachablePeople.js";
import { loadReachablePeople, MAX_CANDIDATES } from "../services/telegraph/reachablePeopleQuery.js";
import { applyObservationBudget, OBSERVATION_INTERVAL_MS } from "../services/telegraph/proximityObservationBudget.js"; import { withSignalContract } from "../services/telegraph/availabilitySignalContract.js"; // T22/T23/T27 (3652)

const router = Router();

/**
 * The information quantum, in ms. Also the cadence a client should poll at:
 * anything faster is served the same bytes.
 */
export const POLL_QUANTUM_MS = 60_000;

/** Floor an instant to the quantum. Exported for the test that pins §4.5. */
export function quantiseNow(nowMs: number): number {
  return Math.floor(nowMs / POLL_QUANTUM_MS) * POLL_QUANTUM_MS;
}

router.get(
  "/nearby/reachable",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { user } = auth;

    const db = getServiceClient();
    if (!db) {
      sendError(res, "server_not_configured");
      return;
    }

    // Capability gate. No `nearby_reachable_enabled` row exists on any
    // deployment, and isFlagEnabled answers false for an absent row and for an
    // unreadable one alike, so this surface is OFF everywhere until a migration
    // and a decision turn it on.
    if (!(await isFlagEnabled(db, "nearby_reachable_enabled"))) {
      res.json({ enabled: false, people: [], generatedAt: null });
      return;
    }

    // Bounded well above the quantum: a client that polls at the quantum uses 1
    // per minute, and the ceiling exists for cost, not for privacy — the quantum
    // is what makes extra polls informationless.
    const rl = checkRateLimit("nearby_reachable", user.id, 20, 60_000);
    if (!rl.allowed) {
      res.setHeader("Retry-After", Math.ceil(rl.retryAfterMs / 1000).toString());
      sendError(res, "rate_limited", "Too many requests. Please wait.");
      return;
    }

    const nowMs = quantiseNow(Date.now());
    const result = await withSignalContract(db, user.id, nowMs, await loadReachablePeople(db, { viewerId: user.id, nowMs })); // §4.1 AvailabilitySignal contract (T22/T23/T27), flag-gated; only ever narrows

    if (!result.ok) {
      // A read the answer depends on failed. Saying "nobody is reachable" here
      // would be a fabrication a client cannot tell from the truth, so this is
      // a retryable refusal instead.
      req.log.warn({ stage: result.stage, message: result.message }, "nearby/reachable refused");
      sendError(res, "degraded_unavailable", "Reachability is temporarily unavailable.");
      return;
    }

    // §4.3 (census-telegraph T26): the per-RELATIONSHIP observation budget. The
    // quantum above bounds a request; this bounds how often this viewer learns
    // where each person is — once per OBSERVATION_INTERVAL_MS, recorded in a row
    // so no instance and no polling rate can widen it. A record that cannot be
    // read or written refuses the answer: fresh proximity served unrecorded is
    // the unbounded observation the budget exists to stop.
    const budget = await applyObservationBudget(db, user.id, result.people, nowMs, result.unpublished, result.heldBack, result.precisionNow); // T26 (§62): the loader says why a proximity is unpublished, and how exactly each person shares now
    if (!budget.ok) {
      req.log.warn({ stage: budget.stage, message: budget.message }, "nearby/reachable refused");
      sendError(res, "degraded_unavailable", "Reachability is temporarily unavailable.");
      return;
    }

    req.log.info({ telemetry: result.telemetry, observationBudget: budget.served }, "nearby/reachable served"); if ((budget.served.withheld ?? 0) > 0) Object.assign(result.telemetry.refusals, { observation_budget: budget.served.withheld }); // T26 (§62): a person the budget's marker left with nothing to show joins the ONE notShown count

    res.json({
      enabled: true,
      generatedAt: new Date(nowMs).toISOString(),
      pollQuantumMs: POLL_QUANTUM_MS,
      candidateCap: MAX_CANDIDATES,
      observationIntervalMs: OBSERVATION_INTERVAL_MS,
      people: budget.people,
      // The viewer's own state, so the client can explain an empty list without
      // guessing. Coordinate-free by type.
      viewer: {
        invisible: invisibleModeTelemetry(result.viewerInvisible),
        privateMapAvailable: viewerMayUsePrivateMap(result.viewerInvisible),
      },
      degraded: result.degraded,
      // ONE undifferentiated count. The reasons are server-side telemetry only
      // (logged above): per-reason counts told a viewer, in a small crew, that
      // a named person had sharing off — or was inside a protected zone.
      notShown: viewerFacingNotShown(result.telemetry),
    });
  }),
);

export default router;
