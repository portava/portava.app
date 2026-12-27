/**
 * `01` §4's three output kinds PDE ranks and no route served — census-discovery
 * §91 (lane W10-I), DC-01, serving what §85 (lane W10-R3) built in
 * lib/discoveryCandidates/outputKinds.ts.
 *
 *   GET /v1/discovery/recommendations/trails[?destination=]
 *   GET /v1/discovery/recommendations/shared_moments
 *   GET /v1/discovery/recommendations/emerging_discoveries?destination=
 *
 * THE SHAPE (register D-W10-I-4). `11` §5's Recommendation API takes "surface,
 * session context, pagination/cursor" and answers "items, reason labels where
 * user-facing, cursor". The kind is the surface; the destination is the
 * session context; one page of at most 50 (the rankers' own cap) with
 * `cursor: null`. `11` §3 "list/search Trails" (GET /trails) and `11` §4's
 * trend explanation keep their own routes and orders: this route is where a
 * kind is RECOMMENDED, not a second list. No reason labels are served: the
 * three rankers run `rankForViewer` with every modifier off, and no grounded
 * reason code describes a Trail or a Shared Moment yet.
 *
 * LOGGED AS SERVE POINT 13 (census-discovery §94, lane W11-X2; §91.7 item 1):
 * one `rank_events` impression per item and one per-request `recommendations`
 * row, as every serve point writes (lib/discoveryServeLog.ts, behind
 * discovery_serve_log_enabled); each served item carries its impression's
 * `recommendationId`. 3491 widens 3376's CHECK to 13. Trails and Shared Moments
 * are logged as `trail/<id>` / `moment/<id>` with a NULL kind (none of 0153's
 * six describes them); an emerging discovery is logged as the place it is.
 *
 * Behind `discovery_output_kinds_enabled` (3483, seeded FALSE), read per
 * request as a literal (check:flag-polarity reads call sites; an unreadable
 * flag reads OFF). Signed-in only: every order here is the viewer's own.
 *
 * `11` §9: 401 unauthenticated · 404 feature_disabled (flag off, or an unknown
 * kind) · 400 invalid_payload (emerging discoveries without a destination) ·
 * 503 degraded_unavailable with the ranker's `reason`. A failed read never
 * answers 200 with an empty list.
 */
import { Router, type Request, type Response } from "express";
import { requireUser, sendError } from "../lib/http.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { getServiceClient } from "../lib/supabase.js"; import { exposureForResponse, serveClockOf, servedRecommendationId } from "../lib/discoveryRecommendationRecord.js"; import { logServeUnlessRefused } from "../lib/discoveryRefusal.js"; import { DiscoveryServePoint, type ServedItem } from "../lib/discoveryServeLog.js";  // §94: the serve log
import { isFlagEnabled } from "../lib/featureFlags.js"; import { unlessDiscoveryStopped } from "../lib/discoveryStopGate.js";
import { loadPdeViewer } from "../lib/discoveryPde.js";
import {
  rankTrailsForViewer, rankSharedMomentsForViewer, rankEmergingForViewer, type RankedKind,
} from "../lib/discoveryCandidates/outputKinds.js";

export const SERVED_OUTPUT_KINDS = ["trails", "shared_moments", "emerging_discoveries"] as const;
export type ServedOutputKind = (typeof SERVED_OUTPUT_KINDS)[number];

const isServedKind = (k: string): k is ServedOutputKind => (SERVED_OUTPUT_KINDS as readonly string[]).includes(k);

const router = Router();

router.get("/v1/discovery/recommendations/:kind", asyncHandler(async (req: Request, res: Response) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const sc = getServiceClient();
  if (!sc) return sendError(res, "degraded_unavailable", "recommendations are not available in this deployment", { reason: "no_service_client" }); if (req.query["ids"] !== undefined) return answerRecheck(req, res, sc, auth.user.id);

  // Literal at the read site (check:flag-polarity reads call sites).
  if (!(await isFlagEnabled(sc, "discovery_output_kinds_enabled"))) {
    return sendError(res, "feature_disabled", "these recommendations are not enabled");
  } if (!(await unlessDiscoveryStopped(sc, true))) return sendError(res, "feature_disabled", "these recommendations are not enabled");  // census-discovery §97: flag ON but the Discovery stop engaged ⇒ exactly the flag-off 404

  const kind = String(req.params["kind"] ?? "");
  if (!isServedKind(kind)) return sendError(res, "feature_disabled", `no recommendations of kind "${kind}"`);

  const rawDest = typeof req.query["destination"] === "string" ? req.query["destination"].trim() : "";
  const city = rawDest ? (rawDest.split(",")[0]?.trim().toLowerCase() ?? "") || null : null;
  if (kind === "emerging_discoveries" && !city) {
    return sendError(res, "invalid_payload", "emerging discoveries need a destination");
  }

  const viewer = await loadPdeViewer(sc, auth.user.id, city);
  // The flag was read above; the rankers are told so rather than reading it again.
  const ranked: RankedKind<unknown> =
    kind === "trails" ? await rankTrailsForViewer(sc, viewer, { destination: city, enabled: true })
    : kind === "shared_moments" ? await rankSharedMomentsForViewer(sc, viewer, { enabled: true })
    : await rankEmergingForViewer(sc, viewer, { enabled: true });

  if (ranked.status === "unavailable" || ranked.status === "flag_off") {
    return sendError(res, "degraded_unavailable", "these recommendations could not be ranked just now", { reason: ranked.unavailable ?? ranked.status });
  }

  // §94: ONE exposure for the response and the serve log, so the id each item
  // carries is the id its impression row carries (DV-40).
  const exposure = exposureForResponse(res, auth.user.id);
  const logged = outputKindServedItems(kind, ranked.items);
  const items = ranked.items.map((it, i) => ({ ...(it as object), recommendationId: servedRecommendationId(exposure, i, logged[i]!.id) }));
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ kind: ranked.kind, rankedBy: ranked.rankedBy, items, cursor: null });
  logServeUnlessRefused(res, sc, {
    userId: auth.user.id,
    servePoint: DiscoveryServePoint.OUTPUT_KINDS,
    route: "GET /v1/discovery/recommendations/:kind",
    ...serveClockOf(exposure),
    items: logged,
    context: { destination: city ?? "", type: kind },
  });
}));

/**
 * What the serve log records for each served item of a kind (census-discovery
 * §94). Trails and Shared Moments are namespaced (`trail/…`, `moment/…`, the
 * ids the rankers already rank them under) with a NULL kind: none of
 * `rank_events.item_kind`'s six values describes them, and an invented kind
 * would corrupt every per-kind rollup. An emerging discovery IS a place, so it
 * is logged by its place id and the serve log infers `gem` / `place` as it
 * does for every other place.
 */
export function outputKindServedItems(kind: ServedOutputKind, items: readonly unknown[]): ServedItem[] {
  return items.map((it) => {
    const row = it as { id?: unknown; place?: { id?: unknown } };
    if (kind === "trails") return { id: `trail/${String(row.id)}`, kind: null };
    if (kind === "shared_moments") return { id: `moment/${String(row.id)}`, kind: null };
    return { id: String(row.place?.id) };
  });
}

/**
 * `?ids=` (lib/recheckedIds.ts): which of the shown items of a kind may stay. An operator who switched these
 * recommendations off takes all of them away; a switch that cannot be read takes none. A stop of Discovery is about the
 * ranking and withdraws no item, and it reads the same when it could not be read, so the answer is "cannot tell".
 */
async function answerRecheck(req: Request, res: Response, sc: SupabaseClient, userId: string): Promise<void> {
  res.setHeader("Cache-Control", "private, no-store");
  const kind = String(req.params["kind"] ?? ""), asked = recheckedIds.safeParse(req.query["ids"]);
  const city = typeof req.query["destination"] === "string" ? req.query["destination"].trim().toLowerCase() : "";
  if (!isServedKind(kind)) return sendError(res, "feature_disabled", `no recommendations of kind "${kind}"`);
  if (!asked.success) return sendError(res, "invalid_payload", "ids must be up to 40 ids");
  if (kind === "emerging_discoveries" && !city) return sendError(res, "invalid_payload", "emerging discoveries need a destination");
  const enabled = await readFlagState(sc, "discovery_output_kinds_enabled");
  const still = enabled === "off" ? [] : enabled === "on" && await unlessDiscoveryStopped(sc, true) ? await outputKindsStillOpen(sc, userId, kind, city, asked.data) : null;
  if (!still) return sendError(res, "degraded_unavailable");
  res.json({ kind, still });
}
import type { SupabaseClient } from "@supabase/supabase-js";
import { outputKindsStillOpen } from "../lib/discoveryCandidates/outputKinds.js";
import { readFlagState } from "../lib/featureFlags.js";
import { recheckedIds } from "../lib/recheckedIds.js";

export default router;
