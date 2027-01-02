/**
 * Trips §14.1 — `GET /trips/:tripId/map-projection`.
 *
 * WHAT THIS REPLACES, AND WHY IT IS NOT A RENAME
 * ==============================================
 * `GET /trips/:tripId/plan/map` returns plan items that have coordinates. It
 * stays, and it is a marker list. census-trips TR254 states the gap this route
 * closes: a projection carries a VERSION and a GENERATED-AT, so a consumer can
 * say what state of the trip it is drawing and whether that state is current.
 * A marker list can answer neither, and two clients drawing the same trip from
 * it can disagree without either being able to notice.
 *
 * THE VERSION IS READ FIRST, AND ON PURPOSE
 * ========================================
 * `trips.version` is read BEFORE the layers, so `sourceTripVersion` names the
 * state the layers were read against rather than a version observed after
 * them. It can still race a concurrent command — the layers are not read in
 * one snapshot — and that is stated here rather than implied: this is a
 * READ-YOUR-WRITES-ish projection, not a serialisable one. What it guarantees
 * is attribution, not isolation.
 *
 * FAIL-CLOSED, PER LAYER RATHER THAN PER REQUEST
 * ==============================================
 * Every other Trips read surface in this pass refuses the WHOLE response when
 * any input fails, because a partial answer there is a different answer. A map
 * is the one place where that is wrong: a trip whose saved-ideas read failed
 * still has stages, and refusing everything would hide nine working layers
 * behind one broken one.
 *
 * So each layer carries its own status, and a failed read becomes
 * `{ status: "unread" }` — never an empty layer. The difference matters more
 * here than anywhere: on a map, nothing on the screen looks exactly like
 * nothing in the world.
 *
 * §14.4 IS ENFORCED, NOT TRUSTED
 * ==============================
 * Private lodging goes in its own layer AND the assembled projection is
 * re-checked by `assertNoPrivateLeak`, which throws. See the service header
 * for why a postcondition rather than a convention.
 *
 * §19.1 ENVELOPE, §19.2 PATH
 * ==========================
 * The response spreads the shared `TripProjectionEnvelope` — the two fields
 * this route always had (`generatedAt`, `sourceTripVersion`) plus
 * `projectionSchemaVersion` and `freshness`, from one instant. §19.2's path
 * for this projection is `GET /trips/:id/map`; server/trips/readRoutes/tripProjections.ts
 * registers it and calls `serveMapProjection` below, so the two paths cannot
 * serve two projections.
 */
import { Router, type Request, type Response } from "express"; import type { SupabaseClient } from "@supabase/supabase-js"; import { fetchBlockedSet } from "../../../lib/blocks.js"; import { isAcceptedStatus } from "../../../domain/trips/invariants/tripMembership.js";

import { requireUser, requireTripMember, sendError } from "../../../lib/http.js";
import { getServiceClient } from "../../../lib/supabase.js";
import { logger } from "../../../lib/logger.js";
import { asyncHandler } from "../../../lib/asyncHandler.js";
import {
  ok, unread, assertNoPrivateLeak, layerCensus, coordsOf,
  type Layer, type MapPoint, type TripMapProjection,
} from "../../../domain/trips/projections/TripMapProjection.js";
import { readCrewPresenceLayer } from "../../../domain/trips/projections/TripMapCrewPresence.js"; import { isOnlyTheRecord } from "../../../domain/trips/services/TripCrewSharingStanding.js"; import { openPointsToldTo } from "../../../domain/trips/services/TripOpenMeetingPoints.js"; import { whoLetsOthersSee } from "../../../services/location/locationSharingAllowed.js";
import { liveEnvelope, type TripProjectionEnvelope } from "../../../domain/trips/contracts/TripProjectionEnvelope.js";
import { buildTripOpportunityProjection } from "../../../domain/trips/projections/TripOpportunityProjection.js"; import { readCrewPlaces } from "../../../services/hiddenGems/gemPlanItems.js";
import { describeOperationalGate, tripOperationalProjectionsGate } from "../../../domain/trips/policies/tripOperationalProjections.js"; import { visiblePrivateAnchorLayer, withheldPlanItemStopIds, planItemAccessFor } from "../privateAnchorShares.js";
import { gemItemClosedTo, planScopeAdmitsViewer } from "../../../domain/trips/policies/privateAnchorAccess.js"; import { cityCentres, stageLayerPoints, stageReading, type StageNotDrawn } from "./tripStageMapLayer.js"; import { withOwnLayovers } from "./tripLayoverMapLayer.js"; import { mayCopyGem } from "../../../services/hiddenGems/gemPlanItems.js";

const router = Router();
const log = logger.child({ mod: "tripMapProjection" });
const UUID_RE = /^[0-9a-f-]{36}$/i;

/** §14.1's "active plans": not removed, and not cancelled. TR46 records that
 *  IN_PROGRESS does not exist, so "active" is the best this schema supports and
 *  the response says which reading was used. */
const INACTIVE_PLAN_STATUSES: ReadonlySet<string> = new Set(["cancelled", "declined"]);

router.get("/trips/:tripId/map-projection", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  await serveMapProjection(req, res, auth);
}));

/** The projection, after authentication. Shared with `GET /trips/:tripId/map` (server/trips/readRoutes/tripProjections.ts). */
export async function serveMapProjection(req: Request<{ tripId: string }>, res: Response, auth: { user: { id: string } }): Promise<void> {
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendError(res, "forbidden", "Not a trip member"); return; }

  // ── the version, first ───────────────────────────────────────────────────
  // NULL when unreadable, which makes the projection unattributable rather
  // than making it wrong. A default of 0 would be a version claim.
  let sourceTripVersion: number | null = null;
  {
    const { data, error } = await sc.from("trips").select("version").eq("id", tripId).maybeSingle();
    if (error) log.warn({ err: error.message, tripId }, "map projection: version unreadable");
    else if (data && typeof (data as any).version === "number") sourceTripVersion = (data as any).version;
  }

  /**
   * Read one table into a layer. A failure is `unread`, never `[]`.
   *
   * Takes a BUILT query rather than a table name and a column list — see the
   * same note in routes/tripStructure.ts. `.from(variable)` is invisible to
   * check:write-path-columns, which is the guard that would catch a column
   * this projection selects and the live schema does not have.
   */
  async function layer(
    table: string,
    q: PromiseLike<{ data: unknown; error: { message: string } | null }>,
    project: (rows: any[]) => MapPoint[],
  ): Promise<Layer<MapPoint>> {
    const { data, error } = await q;
    if (error) {
      log.warn({ err: error.message, tripId, table }, "map projection: layer unread");
      return unread(`${table} could not be read`);
    }
    return ok(project((data ?? []) as any[]));
  }

  /**
   * Resolve `places` rows to coordinates for a set of ids, in one read.
   *
   * Returns null when the READ failed, which the callers turn into an `unread`
   * layer. An empty map means "none of these places are located", which is a
   * completely different sentence and yields an `ok` layer with fewer points.
   */
  async function placeCoords(ids: string[]): Promise<Map<string, { lat: number; lng: number }> | null> {
    const wanted = [...new Set(ids.filter(Boolean))];
    if (wanted.length === 0) return new Map();
    const { data, error } = await sc!.from("places").select("id, latitude, longitude").in("id", wanted);
    if (error) return null;
    const out = new Map<string, { lat: number; lng: number }>();
    for (const p of ((data ?? []) as any[])) {
      const c = coordsOf(p.latitude, p.longitude);
      if (c) out.set(p.id, c);
    }
    return out;
  }

  // ── stage (§14.1 "stage") ────────────────────────────────────────────────
  // trip_stages carries place_id/city_id, not lat/lng, so a stage's point is
  // its anchor's: the place's own, or — for a city-anchored stage, which is
  // what TripStructureComposer issues — its canonical city's centre, marked
  // coarse (tripStageMapLayer.ts; census-trips wave-5 follow-up). A stage with
  // no position is not a map object: it is listed in `stagesNotDrawn` with its
  // reason, which is distinct from the layer being unread — what a FAILED anchor read produces.
  let stagePoints: Layer<MapPoint> = unread("not read");
  let stagesNotDrawn: StageNotDrawn[] = [];
  {
    const { data, error } = await sc
      .from("trip_stages")
      .select("id, stage_type, state, sequence, place_id, city_id")
      .eq("trip_id", tripId);
    if (error) {
      log.warn({ err: error.message, tripId }, "map projection: stages unread");
      stagePoints = unread("trip_stages could not be read");
    } else {
      const rows = (data ?? []) as any[];
      const coords = await placeCoords(rows.map((s) => s.place_id ?? ""));
      const cities = coords === null ? null : await cityCentres(sc, rows.map((s) => s.city_id ?? ""));
      if (coords === null || cities === null) {
        // The stages read fine and their locations did not. An unread LAYER,
        // not a set of unlocated stages.
        stagePoints = unread(coords === null ? "the places these stages are anchored to could not be read" : "the cities these stages are anchored to could not be read");
        if (cities === null && coords !== null) log.warn({ tripId }, "map projection: stage cities unread");
      } else {
        // A city's centre is drawn only for a city-class canonical row, and
        // says it is coarse; nothing is drawn for an anchor with no position.
        const built = stageLayerPoints(rows, coords, cities);
        stagePoints = ok(built.points); stagesNotDrawn = built.notDrawn;
      }
    }
  }

  // ── plan items feed three layers, from ONE read ──────────────────────────
  // active plans, private anchors and meetup points all come from
  // trip_plan_items. Reading it once means the three cannot disagree about
  // which items exist, and means one failure marks all three unread rather
  // than three of them differently.
  /** Public plan points by id, for the layers that place something AT a plan (a private anchor is never here — §14.4). */
  const planPoints = new Map<string, { lat: number; lng: number }>();
  let activePlans: Layer<MapPoint> = unread("not read");
  let privateAnchors: Layer<MapPoint> = unread("not read");
  let meetupPoints: Layer<MapPoint> = unread("not read");
  {
    const { data, error } = await sc
      .from("trip_plan_items")
      .select("id, title, category, status, lat, lng, location_is_private, location_name, creator_id, privacy_scope, source_type, source_id")
      .eq("trip_id", tripId)
      .is("removed_at", null);
    if (error) {
      log.warn({ err: error.message, tripId }, "map projection: plan items unread");
      const why = "trip_plan_items could not be read";
      activePlans = unread(why); privateAnchors = unread(why); meetupPoints = unread(why);
    } else {
      const rows = (data ?? []) as any[]; const scopeAccess = rows.some((r) => (r.privacy_scope === "selected_participants" && r.creator_id !== user.id) || mayCopyGem(r)) ? await planItemAccessFor(sc, tripId, user.id) : user.id; // §96 (OD-1012-PRIV-5): the people its author selected
      const active: MapPoint[] = [];
      const anchors: MapPoint[] = [];
      const meetups: MapPoint[] = [];
      for (const r of rows) {
        // census-trips §90 (TR116): a plan whose §6.3 scope excludes this viewer
        // (private / selected_participants / unread) is not drawn on ANY layer for them.
        if (!planScopeAdmitsViewer(scopeAccess, r)) continue; if (typeof scopeAccess !== "string" && gemItemClosedTo(scopeAccess, r)) continue; // nor the copy of a "My circle" gem they may not see
        const c = coordsOf(r.lat, r.lng);
        if (!c) continue;              // no coordinates, not a map object
        const base = { id: r.id, lat: c.lat, lng: c.lng, label: r.title ?? r.location_name ?? null };

        // §14.4. A private-flagged item goes to the anchors layer and NOWHERE
        // else — not also to active plans, not also to meetup points. This
        // `continue` is the enforcement; assertNoPrivateLeak below is the
        // proof that it worked.
        if (r.location_is_private !== true) planPoints.set(String(r.id), { lat: c.lat, lng: c.lng });
        if (r.location_is_private === true) {
          anchors.push({ ...base, kind: "private_anchor", privateAnchor: true,
            meta: { category: r.category, ownerId: r.creator_id ?? null } });
          continue;
        }
        if (r.category === "meeting_point") {
          meetups.push({ ...base, kind: "meetup_point", meta: { status: r.status } });
          continue;
        }
        if (!INACTIVE_PLAN_STATUSES.has(String(r.status ?? ""))) {
          active.push({ ...base, kind: "plan", meta: { category: r.category, status: r.status, inProgress: String(r.status ?? "") === "in_progress" } });
        }
      }
      const gemsUnread = typeof scopeAccess !== "string" && scopeAccess.status === "unread" && scopeAccess.closedGemItems !== undefined ? "who may see this plan's hidden gems could not be read" : null; activePlans = gemsUnread ? unread(gemsUnread) : ok(active); privateAnchors = await visiblePrivateAnchorLayer(sc, tripId, user.id, anchors); meetupPoints = gemsUnread ? unread(gemsUnread) : ok(meetups); // TR256: owner-only, or granted (owner decision 2026-10-04)
    }
  }
  // 2794 / §10.4: an agreed meeting checkpoint is a meetup point in its own
  // right, not a label on a plan item (TR262). Read under the operational gate,
  // whose probe covers the table; off, the layer is what it was.
  if (meetupPoints.status === "ok" && (await tripOperationalProjectionsGate(sc)).enabled) {
    const { data: cps, error: cpErr } = await sc
      .from("trip_meeting_checkpoints")
      .select("id, label, lat, lng, meet_at, purpose, status, subgroup_id")
      .eq("trip_id", tripId)
      .eq("status", "open");
    if (cpErr) {
      log.warn({ err: cpErr.message, tripId }, "map projection: meeting checkpoints unread");
      meetupPoints = unread("trip_meeting_checkpoints could not be read");
    } else {
      const points: MapPoint[] = []; const told = await openPointsToldTo(sc, tripId, user.id, ((cps ?? []) as any[]).map((r) => String(r.id)));
      for (const r of ((cps ?? []) as any[]).filter((row) => told?.has(String(row.id)))) {
        const c = coordsOf(r.lat, r.lng);
        if (!c) continue;
        points.push({ id: String(r.id), kind: "meeting_checkpoint", lat: c.lat, lng: c.lng, label: r.label ?? null,
          meta: { purpose: r.purpose, meetAt: r.meet_at ?? null, subgroupId: r.subgroup_id ?? null, status: r.status } });
      }
      meetupPoints = told ? ok([...meetupPoints.items, ...points]) : unread("who is on the trip now could not be read");
    }
  }

  // ── confirmed commitments (§14.1) ────────────────────────────────────────
  // trip_commitments.place_id denotes public.places.id, as routes/
  // tripFeasibility.ts established. A commitment with no resolvable place is
  // not a map object.
  let confirmedCommitments: Layer<MapPoint> = unread("not read");
  {
    const { data, error } = await sc
      .from("trip_commitments")
      .select("id, type, place_id, starts_at, required_arrival_at, confidence")
      .eq("trip_id", tripId);
    if (error) confirmedCommitments = unread("trip_commitments could not be read");
    else {
      const rows = (data ?? []) as any[];
      const coords = await placeCoords(rows.map((r) => r.place_id ?? ""));
      if (coords === null) {
        confirmedCommitments = unread("the places these commitments are at could not be read");
      } else {
        confirmedCommitments = ok(rows.flatMap((r) => {
          const c = r.place_id ? coords.get(r.place_id) : undefined;
          if (!c) return [];
          return [{
            id: r.id, kind: "commitment", lat: c.lat, lng: c.lng, label: r.type ?? null,
            meta: { startsAt: r.starts_at, requiredArrivalAt: r.required_arrival_at, confidence: r.confidence },
          }];
        }));
      }
    }
  }

  // ── saved ideas (§14.1) ──────────────────────────────────────────────────
  const savedIdeas = await layer(
    "trip_saved_places",
    readCrewPlaces(sc, user.id, sc.from("trip_saved_places")
      .select("id, place_id, user_id, place_name, place_type, lat, lng")
      .eq("trip_id", tripId)),
    (rows) => rows.flatMap((r) => {
      const c = coordsOf(r.lat, r.lng);
      return c ? [{ id: r.id, kind: "saved_idea", lat: c.lat, lng: c.lng,
                    label: r.place_name ?? null, meta: { placeType: r.place_type } }] : [];
    }),
  );

  // ── crew presence summaries (§14.1, §14.4, §10.2) ────────────────────────
  // Read through the crew map — TripCrewLocationService.getCrewMap applies
  // every §6.1 and §10 rule (this viewer's grant, ghost mode, hotel/home blur,
  // the position's own clock) and puts `exactCoords` on a card only under an
  // active live-share grant over a LIVE / RECENT position. The layer draws
  // exactly those, re-checking the class, and summarises everyone else by
  // reason; `crewPresenceReading` says so in the response. It lives in its own
  // file with its flag (see TripMapCrewPresence.ts for why): off, nothing on
  // this deployment produces the layer and that is `no_source` with the flag
  // named — not an empty layer; a crew map that refused is `unread`.
  const crewPresence = await readCrewPresenceLayer(sc, tripId, user.id, log);
  const crewPresenceSummaries: Layer<MapPoint> = crewPresence.layer;
  const crewPresenceReading: string = crewPresence.reading;
  // ── route chains (§14.1, §14.2) ──────────────────────────────────────────
  //
  // THIS LAYER SHIPPED AS `no_source` ON A FALSE PREMISE, AND THAT IS WORTH
  // RECORDING WHERE THE CODE IS.
  //
  // Its reason string said "route_plans/route_stops are owner-only by RLS
  // (census-trips TR261), so a trip's crew cannot read the trip's own route
  // chain." Both halves are wrong. `0058_trip_flow.sql` creates
  // `route_plans_member_select` (:32), `route_stops_member_select` (:85) and
  // `route_legs_member_select` (:127) — three member-read policies, the first
  // of them two lines below the owner-only one the census cited and stopped
  // at. And it would not have mattered here anyway: this route reads through
  // the service client after `requireTripMember`, which bypasses RLS entirely.
  //
  // A `no_source` is a claim that nothing in the system produces a layer. It
  // is the strongest thing this projection says about a layer and it was made
  // from a citation nobody re-read. The layer is real, so here it is.
  //
  // The stops carry `structured_location` — a jsonb `{label, lat, lng}` — so a
  // stop is a point when that object holds finite coordinates and is not one
  // otherwise, exactly as everywhere else in this file.
  let routeChains: Layer<MapPoint> = unread("not read");
  {
    const { data: plans, error: planErr } = await sc
      .from("route_plans")
      .select("id, title, status, owner_user_id")
      .eq("trip_id", tripId);
    if (planErr) {
      log.warn({ err: planErr.message, tripId }, "map projection: route plans unread");
      routeChains = unread("route_plans could not be read");
    } else {
      const planRows = (plans ?? []) as any[];
      if (planRows.length === 0) {
        routeChains = ok([]);
      } else {
        const byPlan = new Map(planRows.map((p) => [p.id as string, p]));
        const { data: stops, error: stopErr } = await sc
          .from("route_stops")
          .select("id, route_plan_id, title, structured_location, order_index, checkpoint_status, source_type, source_id")
          .in("route_plan_id", planRows.map((p) => p.id as string));
        if (stopErr) {
          // The plans read and their stops did not. An unread LAYER, not a set
          // of routes with no stops.
          log.warn({ err: stopErr.message, tripId }, "map projection: route stops unread");
          routeChains = unread("route_stops could not be read");
        } else {
          // census-trips §86: a stop made from a plan item this viewer may not see is not on their map.
          const withheld = await withheldPlanItemStopIds(sc, (stops ?? []) as Array<Record<string, unknown>>, tripId, user.id,
            (st) => (byPlan.get(String(st.route_plan_id))?.owner_user_id as string | undefined) ?? null);
          routeChains = ok(((stops ?? []) as any[]).filter((st) => !withheld.has(String(st.id))).flatMap((st) => {
            const loc = (st.structured_location ?? {}) as Record<string, unknown>;
            const c = coordsOf(loc.lat, loc.lng);
            if (!c) return [];
            const plan = byPlan.get(st.route_plan_id);
            return [{
              id: st.id, kind: "route_stop", lat: c.lat, lng: c.lng,
              label: st.title ?? (typeof loc.label === "string" ? loc.label : null),
              meta: {
                routePlanId: st.route_plan_id,
                routeTitle: plan?.title ?? null,
                routeStatus: plan?.status ?? null,
                orderIndex: st.order_index,
                checkpointStatus: st.checkpoint_status,
              },
            }];
          }));
        }
      }
    }
  }
  // §14.1 live opportunities (§13): every open window's EXECUTABLE
  // experiences that have a point. A refused projection is UNREAD, by reason.
  let liveOpportunities: Layer<MapPoint>;
  {
    const savedPoints = new Map<string, { lat: number; lng: number }>(savedIdeas.status === "ok" ? savedIdeas.items.map((pt) => [pt.id, { lat: pt.lat, lng: pt.lng }]) : []);
    const built = await buildTripOpportunityProjection(sc, tripId, user.id);
    if (!built.ok) liveOpportunities = unread(`opportunity projection unavailable (${built.reason}): ${built.message}`);
    else liveOpportunities = ok(built.projection.windows.flatMap((w) => w.executable).filter((e, i, all) => all.findIndex((x) => x.candidateId === e.candidateId) === i).flatMap((e) => {
      const c = savedPoints.get(e.candidateId);
      if (!c) return [];
      return [{ id: e.id, kind: "opportunity", lat: c.lat, lng: c.lng, label: e.name, meta: { primitive: e.primitive, arriveAt: e.arriveAt, leaveBy: e.leaveBy, stayMinutes: e.stayMinutes, score: e.score, windowId: e.windowId } }];
    }));
  }
  // §14.1 safety / logistics points — §17.4 Safe Return, §7.4 transport and (TR425) the viewer's own layover.
  // The viewer's own pending/active Safe Return sessions, and a crew member's
  // only when they opted to notify the crew, placed at the plan each is
  // attached to (a private anchor's plan yields no point — §14.4); and 2782's
  // transport segment endpoints through public.places, read only under the
  // gate that owns that table. A layer is one status, so when the transport
  // half is not read the response says so in `safetyLogisticsReading`.
  let safetyPoints: Layer<MapPoint>;
  let safetyLogisticsReading: string;
  {
    const { data: srs, error: srsErr } = await sc
      .from("safe_return_sessions")
      .select("id, user_id, plan_item_id, status, escalation_level, timer_end_at, notify_trip_crew_enabled")
      .eq("trip_id", tripId)
      .in("status", ["pending", "active"]);
    if (srsErr) {
      log.warn({ err: srsErr.message, tripId }, "map projection: safe_return_sessions unread");
      safetyPoints = unread("safe_return_sessions could not be read");
      safetyLogisticsReading = "not assembled: the safety half could not be read";
    } else {
      const points: MapPoint[] = []; const visible = await safeReturnOwnersVisibleTo(sc, tripId, user.id, (srs ?? []) as any[]);
      for (const srow of (srs ?? []) as any[]) {
        const own = String(srow.user_id) === user.id;
        if (!own && (srow.notify_trip_crew_enabled !== true || !visible?.has(String(srow.user_id)))) continue;   // §17.4: theirs to share, not the map's
        const c = srow.plan_item_id ? planPoints.get(String(srow.plan_item_id)) : undefined;
        if (!c) continue;                                                // no public plan point: not a map object
        points.push({
          id: String(srow.id), kind: "safe_return", lat: c.lat, lng: c.lng, label: null,
          meta: { status: srow.status, escalationLevel: srow.escalation_level, timerEndAt: srow.timer_end_at ?? null, own, planItemId: String(srow.plan_item_id) },
        });
      }
      const gate = await tripOperationalProjectionsGate(sc);
      if (!visible) {
        safetyPoints = unread("whose Safe Return may be shown could not be read");
        safetyLogisticsReading = "not assembled: the trip roster, the block state or who lets others see them could not be read";
      } else if (!gate.enabled) {
        safetyPoints = ok(points);
        safetyLogisticsReading = `safety points only; transport endpoints not read: ${describeOperationalGate(gate)}`;
      } else {
        const { data: segs, error: segErr } = await sc
          .from("trip_transport_segments")
          .select("id, mode, state, from_place_id, to_place_id, from_label, to_label, planned_departure_at, planned_arrival_at")
          .eq("trip_id", tripId);
        if (segErr) {
          log.warn({ err: segErr.message, tripId }, "map projection: trip_transport_segments unread");
          safetyPoints = unread("trip_transport_segments could not be read");
          safetyLogisticsReading = "not assembled: the transport half could not be read";
        } else {
          const live = ((segs ?? []) as any[]).filter((t) => String(t.state ?? "") !== "cancelled");
          const coords = await placeCoords(live.flatMap((t) => [t.from_place_id, t.to_place_id].filter(Boolean).map(String)));
          if (!coords) {
            safetyPoints = unread("the places these transport segments run between could not be read");
            safetyLogisticsReading = "not assembled: places unread";
          } else {
            for (const t of live) {
              for (const end of ["from", "to"] as const) {
                const pid = t[`${end}_place_id`];
                const c = pid ? coords.get(String(pid)) : undefined;
                if (!c) continue;
                points.push({
                  id: `${t.id}:${end}`, kind: "transport_endpoint", lat: c.lat, lng: c.lng, label: t[`${end}_label`] ?? null,
                  meta: { segmentId: String(t.id), end, mode: t.mode, state: t.state, plannedAt: (end === "from" ? t.planned_departure_at : t.planned_arrival_at) ?? null },
                });
              }
            }
            safetyPoints = ok(points);
            safetyLogisticsReading = `safety points and the endpoints of ${live.length} transport segment(s)`;
          }
        }
      }
    }
  }
  const withLayovers = await withOwnLayovers(sc, { tripId, viewerId: user.id }, { layer: safetyPoints, reading: safetyLogisticsReading }); safetyPoints = withLayovers.layer; safetyLogisticsReading = withLayovers.reading; // TR425: the viewer's own live layovers, each at its airport; airport_mode_enabled off = as it was
  const projection: TripMapProjection & TripProjectionEnvelope = {
    ...liveEnvelope(sourceTripVersion),
    tripId,
    stage: stagePoints,
    privateAnchors,
    activePlans,
    confirmedCommitments,
    savedIdeas,
    crewPresenceSummaries,
    routeChains,
    meetupPoints,
    liveOpportunities,
    safetyPoints,
  };

  // §14.4, proved rather than assumed. Throwing here is deliberate: the thing
  // it catches is a coding mistake above, and the only useful response to one
  // is to refuse to serve the projection.
  try {
    assertNoPrivateLeak(projection);
  } catch (e: any) {
    log.error({ err: e?.message, tripId }, "§14.4 private anchor leak — projection refused");
    sendError(res, "db_error", "The map projection could not be assembled safely");
    return;
  }

  res.json({
    ...projection,
    /** How many of §14.1's ten layers carry data, could not be read, and have
     *  no producer. Present so "eight layers arrived" is never read as "ten
     *  arrived, two empty". */
    census: layerCensus(projection),
    /** TR46: there is no IN_PROGRESS status, so "active" means not removed and
     *  not cancelled. Said in the response rather than assumed by the reader. */
    activePlanReading: "in_progress plans are active (2779's START_PLAN); the rest are scheduled — not removed and not cancelled; each point says which in meta.inProgress",
    /** §14.1 safety / logistics: which half of the layer was assembled, and why the other was not. */
    safetyLogisticsReading,
    /** §14.1 crew presence: how many of the crew are drawn at a permitted coordinate, how many are summarised, and why (§14.4, §10.2). */
    crewPresenceReading,
    /** §14.1 stage (census-trips wave-5 follow-up): every stage that is NOT on the map, with its reason, so a legend can
     *  say so rather than let an absent pin read as an absent stage. Empty when the layer is unread (it says so itself). */
    stagesNotDrawn,
    stageReading: stagePoints.status === "ok" ? stageReading(stagePoints.items, stagesNotDrawn) : "not assembled: the stage layer is unread", ...(withLayovers.notDrawn ? { layoversNotDrawn: withLayovers.notDrawn } : {}), // TR425: the viewer's own layovers at an airport without a known position
  });
}

export default router;

/**
 * Whose shared Safe Return this viewer may be shown: people on the trip NOW, on both sides
 * (with only the record of an ended trip somebody is not), and with no block either way. The session keeps its trip_id when its owner leaves, so
 * the session alone cannot answer. `null` = unreadable, and the layer says so.
 * Nothing is read when nobody else shares one. Nobody who hides in Settings (sharing paused, mode Off) is drawn, whatever
 * the state of their session: a point here is a place and a time, which is what they hide. This layer draws a missed
 * check-in for nobody, so it is not how a call for help arrives: the crew gets the alert, and GET /trips/:id/safety names it.
 */
async function safeReturnOwnersVisibleTo(sc: SupabaseClient, tripId: string, viewerId: string, sessions: any[]): Promise<Set<string> | null> {
  const others = new Set(sessions.filter((s) => s.notify_trip_crew_enabled === true && String(s.user_id) !== viewerId).map((s) => String(s.user_id)));
  if (others.size === 0) return others;
  const [trip, roster, blocked, shown] = await Promise.all([
    sc.from("trips").select("owner_id").eq("id", tripId).maybeSingle(),
    sc.from("trip_members").select("user_id, role, status, permissions").eq("trip_id", tripId).in("user_id", [...others, viewerId]),
    fetchBlockedSet(sc, viewerId), whoLetsOthersSee(sc, [...others]),
  ]);
  if (trip.error || roster.error || !Array.isArray(roster.data) || !blocked || !shown) return null;
  const crew = new Set(roster.data.filter((m: any) => m.role !== "invited" && isAcceptedStatus(m)).map((m: any) => String(m.user_id)));
  if (trip.data?.owner_id) crew.add(String(trip.data.owner_id)); const record = new Set(roster.data.filter(isOnlyTheRecord).map((m: any) => String(m.user_id))); if (record.has(viewerId)) return new Set();
  return new Set([...others].filter((id) => crew.has(id) && !record.has(id) && !blocked.has(id) && shown.has(id)));
}
