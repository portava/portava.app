/**
 * neighborhoods.ts — Neighborhood Match v1 routes
 *
 *   GET  /cities/neighborhoods            — cached/refreshed per-city areas (flag-gated)
 *   PUT  /trips/:tripId/area-preferences  — member upserts own stay preferences
 *   POST /trips/:tripId/neighborhood-match — personalized area ranking (flag-gated)
 *   POST /trips/:tripId/location-check    — pure-math fit check for a candidate stay
 *
 * Scores come exclusively from OpenStreetMap POI density (see
 * ../lib/neighborhoodMatch.ts). Responses always carry sampleSize +
 * confidence, and degrade to { areas: [], reason: 'no_data' } — never
 * fabricated areas presented as verified.
 */
import { Router, type Request } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { getServiceClient } from "../lib/supabase.js";
import { requireUser, requireTripMember, sendError } from "../lib/http.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
import {
  CATEGORIES,
  refreshCityNeighborhoods,
  rankAreas,
  centerOfGravity,
  haversineKm,
  type ComputedArea,
  type AreaPreferences,
} from "../lib/neighborhoodMatch.js";
import { canSeePlanItemLocation, gemsUndecided, PLAN_ITEM_PRIVACY_COLUMNS } from "../domain/trips/policies/privateAnchorAccess.js";
import { planItemAccessFor } from "../server/trips/privateAnchorShares.js"; import { readCrewPlaces } from "../services/hiddenGems/gemPlanItems.js";

const router = Router();
const UUID_RE = /^[0-9a-f-]{36}$/i;

const FLAG = "neighborhood_match_enabled";
const disclaimerFor = (req: Request): string =>
  tr(requestLocale(req), "area.disclaimer");
const noDataMessageFor = (req: Request): string =>
  tr(requestLocale(req), "area.noData");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** DB row → camelCase API shape (raw, un-ranked). */
function toPublicArea(a: ComputedArea, locale: ServerLocale): any {
  return {
    name:           a.name, ...areaNameText(locale, a),
    centerLat:      a.center_lat,
    centerLng:      a.center_lng,
    radiusM:        a.radius_m,
    source:         a.source,
    categoryScores: a.category_scores ?? {},
    poiCounts:      a.poi_counts ?? {},
    dayNight:       dayNightForReader(locale, a.day_night ?? {}),
    sampleSize:     a.sample_size ?? 0,
    confidence:     a.confidence ?? "low",
    computedAt:     a.computed_at ?? null,
  };
}

/** Accepted trip membership: owner (trips.owner_id) or accepted trip_members row. */
async function checkMembership(
  sc: any,
  trip: any,
  userId: string,
): Promise<boolean> {
  if ((trip as any).owner_id === userId) return true;
  const membership = await requireTripMember(sc, (trip as any).id, userId);
  return Boolean(membership);
}

/** Load the caller's stored preferences for a trip; defaults on any failure. */
async function loadPreferences(sc: any, tripId: string, userId: string): Promise<AreaPreferences> {
  try {
    const { data } = await sc
      .from("trip_area_preferences")
      .select("sleep_vs_play, priorities")
      .eq("trip_id", tripId)
      .eq("user_id", userId)
      .maybeSingle();
    if (!data) return {};
    return {
      sleepVsPlay: ((data as any).sleep_vs_play as AreaPreferences["sleepVsPlay"]) ?? null,
      priorities:  ((data as any).priorities as Record<string, number>) ?? {},
    };
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// GET /api/cities/neighborhoods?city=&lat=&lng=
// ---------------------------------------------------------------------------
const CityQuerySchema = z.object({
  city: z.string().min(1).max(200),
  lat:  z.coerce.number().min(-90).max(90),
  lng:  z.coerce.number().min(-180).max(180),
});

router.get("/cities/neighborhoods", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  if (!(await isFlagEnabled(sc, FLAG))) { sendError(res, "feature_disabled"); return; }

  const parsed = CityQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "city, lat and lng are required");
    return;
  }
  const { city, lat, lng } = parsed.data;

  const areas = await refreshCityNeighborhoods(sc, city, lat, lng, { force: false });

  if (areas.length === 0) {
    res.json({ areas: [], reason: "no_data", message: noDataMessageFor(req) });
    return;
  }

  res.json({
    city,
    areas: areas.map((area) => toPublicArea(area, requestLocale(req))),
    disclaimer: disclaimerFor(req),
  });
}));

// ---------------------------------------------------------------------------
// PUT /api/trips/:tripId/area-preferences
// ---------------------------------------------------------------------------
const PrioritySchema = z.record(
  z.enum(CATEGORIES),
  z.number().min(0).max(1),
);

const PreferencesSchema = z.object({
  sleepVsPlay: z.enum(["inside", "close", "away"]).nullable().optional(),
  priorities:  PrioritySchema.optional(),
});

router.put("/trips/:tripId/area-preferences", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid tripId"); return; }

  const parsed = PreferencesSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  const b = parsed.data;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  const { data: trip } = await sc.from("trips").select("id, owner_id").eq("id", tripId).maybeSingle();
  if (!trip) { sendError(res, "not_found", "Trip not found"); return; }

  if (!(await checkMembership(sc, trip, user.id))) {
    sendError(res, "not_member", "You must be an accepted trip member to set area preferences");
    return;
  }

  // Merge with the existing row so a partial PUT doesn't clobber the other field.
  // supabase-js RESOLVES on a DB error, so an unbound `error` read an
  // unreadable trip_area_preferences row as "no preferences saved yet" and the
  // upsert below then wrote the DEFAULTS (sleep_vs_play null, priorities {})
  // over whichever field this PUT did not carry — the exact clobber the merge
  // exists to prevent, and unrecoverable because the old values are gone.
  const { data: existing, error: existingErr } = await sc
    .from("trip_area_preferences")
    .select("sleep_vs_play, priorities")
    .eq("trip_id", tripId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (existingErr) {
    req.log?.error({ err: existingErr, tripId }, "area preferences merge read failed — refusing to overwrite saved preferences with defaults");
    sendError(res, "db_error", existingErr.message);
    return;
  }

  const row = {
    trip_id:       tripId,
    user_id:       user.id,
    sleep_vs_play: b.sleepVsPlay !== undefined
      ? b.sleepVsPlay
      : ((existing as any)?.sleep_vs_play ?? null),
    priorities:    b.priorities !== undefined
      ? b.priorities
      : ((existing as any)?.priorities ?? {}),
    updated_at:    new Date().toISOString(),
  };

  const { data: saved, error } = await sc
    .from("trip_area_preferences")
    .upsert(row, { onConflict: "trip_id,user_id" })
    .select("*")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }

  const s = (saved as any) ?? row;
  res.json({
    tripId,
    sleepVsPlay: s.sleep_vs_play ?? null,
    priorities:  s.priorities ?? {},
    updatedAt:   s.updated_at ?? row.updated_at,
  });
}));

// ---------------------------------------------------------------------------
// POST /api/trips/:tripId/neighborhood-match
// ---------------------------------------------------------------------------
router.post("/trips/:tripId/neighborhood-match", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid tripId"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  if (!(await isFlagEnabled(sc, FLAG))) { sendError(res, "feature_disabled"); return; }

  const { data: trip } = await sc
    .from("trips")
    .select("id, owner_id, destination_city, destination_country, destination_lat, destination_lng")
    .eq("id", tripId)
    .maybeSingle();
  if (!trip) { sendError(res, "not_found", "Trip not found"); return; }

  if (!(await checkMembership(sc, trip, user.id))) {
    sendError(res, "not_member", "You must be an accepted trip member");
    return;
  }

  const t = trip as any;
  const destLat = typeof t.destination_lat === "number" ? t.destination_lat : null;
  const destLng = typeof t.destination_lng === "number" ? t.destination_lng : null;
  if (!t.destination_city || destLat === null || destLng === null) {
    sendError(res, "invalid_payload", "trip_missing_destination_coords");
    return;
  }

  const prefs = await loadPreferences(sc, tripId, user.id);

  const areas = await refreshCityNeighborhoods(sc, t.destination_city, destLat, destLng, {
    force:   false,
    country: t.destination_country ?? null,
  });

  if (areas.length === 0) {
    res.json({ areas: [], reason: "no_data", message: noDataMessageFor(req) });
    return;
  }

  const ranked = rankAreas(areas, prefs);

  // Compass pick: top area, with a "why" built ONLY from its top factors.
  const top = ranked[0];
  const locale = requestLocale(req);
  // The words are the reader's (lib/neighborhoodTexts.ts). What is ranked and
  // stored, and what the app sends back when somebody heads there, stays the
  // English name of the area.
  const why = whyThisArea(locale, top);

  const compassPick: any = {
    name:       top.name, ...areaNameText(locale, top),
    matchScore: top.matchScore,
    why,
    confidence: top.confidence,
  };
  if (top.caveat) compassPick.caveat = rankedAreaForReader(locale, top).caveat;

  res.json({
    areas: ranked.map((area) => rankedAreaForReader(locale, area)).map((r) => {
      const out: any = {
        name:           r.name, ...areaNameText(locale, r),
        matchScore:     r.matchScore,
        factors:        r.factors,
        categoryScores: r.categoryScores,
        dayNight:       r.dayNight,
        sampleSize:     r.sampleSize,
        confidence:     r.confidence,
      };
      if (r.caveat) out.caveat = r.caveat;
      return out;
    }),
    compassPick,
    disclaimer: disclaimerFor(req),
  });
}));

// ---------------------------------------------------------------------------
// POST /api/trips/:tripId/location-check  (no flag — pure math over trip data)
// ---------------------------------------------------------------------------
const LocationCheckSchema = z.object({
  lat:  z.number().min(-90).max(90),
  lng:  z.number().min(-180).max(180),
  name: z.string().max(200).optional(),
});

const GOOD_FIT_KM  = 2.5;
const FAR_KM       = 6;
const MIN_POINTS   = 3;

router.post("/trips/:tripId/location-check", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid tripId"); return; }

  const parsed = LocationCheckSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "lat and lng are required");
    return;
  }
  const { lat, lng, name } = parsed.data;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  const { data: trip } = await sc
    .from("trips")
    .select("id, owner_id, destination_city")
    .eq("id", tripId)
    .maybeSingle();
  if (!trip) { sendError(res, "not_found", "Trip not found"); return; }

  if (!(await checkMembership(sc, trip, user.id))) {
    sendError(res, "not_member", "You must be an accepted trip member");
    return;
  }

  // ── Gather located trip points ─────────────────────────────────────────────
  const points: Array<{ lat: number; lng: number }> = []; let incomplete = false; // a place that may be left out because the hidden gems could not be read

  // Plan items: DEFENSIVE — the canonical trip_plan_items schema stores no GPS
  // coordinates, but some deployments carry lat/lng columns. A failing select
  // (unknown column) simply contributes zero points.
  try {
    const { data: planItems, error: planErr } = await sc
      .from("trip_plan_items")
      .select("id, lat, lng, removed_at, creator_id, location_is_private, privacy_scope" satisfies `${string}, ${typeof PLAN_ITEM_PRIVACY_COLUMNS}`)
      .eq("trip_id", tripId);
    if (!planErr) {
      // census-trips §81: another member's private place is not part of this viewer's centre of gravity.
      const access = await planItemAccessFor(sc, tripId, user.id); if (gemsUndecided(access, planItems as any[])) incomplete = true;
      for (const it of (planItems as any[]) ?? []) {
        if (it.removed_at != null) continue;
        if (!canSeePlanItemLocation(access, it)) continue;
        if (Number.isFinite(it.lat) && Number.isFinite(it.lng)) {
          points.push({ lat: it.lat, lng: it.lng });
        }
      }
    }
  } catch { /* fail-soft: no plan-item points */ }

  // Saved places (lat/lng are canonical columns here).
  let savedPlaces: Array<{ name: string; lat: number; lng: number }> = [];
  try {
    const { data: placeRows, error: placeErr } = await readCrewPlaces(sc, user.id, sc
      .from("trip_saved_places")
      .select("place_id, user_id, place_name, lat, lng")
      .eq("trip_id", tripId));
    if (placeErr) incomplete = true; else {
      savedPlaces = ((placeRows as any[]) ?? [])
        .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
        .map((p) => ({ name: (p.place_name as string) ?? tr(requestLocale(req), "area.savedPlace"), lat: p.lat, lng: p.lng }));
    }
  } catch { /* fail-soft: no saved-place points */ }
  for (const p of savedPlaces) points.push({ lat: p.lat, lng: p.lng });

  // ── Nearest saved places to the candidate location ─────────────────────────
  const nearestSavedPlaces = savedPlaces
    .map((p) => ({ name: p.name, km: Math.round(haversineKm(lat, lng, p.lat, p.lng) * 10) / 10 }))
    .sort((a, b) => a.km - b.km)
    .slice(0, 5);

  // ── Area fit: stored areas only (never triggers a network refresh) ─────────
  let storedAreas: ComputedArea[] = [];
  if ((trip as any).destination_city) {
    try {
      const { data: areaRows } = await sc
        .from("neighborhood_areas")
        .select("*")
        .eq("city_name", (trip as any).destination_city);
      storedAreas = ((areaRows as any[]) ?? []) as ComputedArea[];
    } catch { storedAreas = []; }
  }

  let areaFit: { areaName: string; matchScore?: number } | null = null;
  if (storedAreas.length > 0) {
    let best: ComputedArea | null = null;
    let bestM = Infinity;
    for (const a of storedAreas) {
      const dM = haversineKm(lat, lng, a.center_lat, a.center_lng) * 1000;
      if (dM < bestM) { bestM = dM; best = a; }
    }
    if (best && bestM <= Math.max(best.radius_m ?? 1200, 1800)) {
      areaFit = { areaName: areaName(requestLocale(req), best) };
      // Personalised score when the caller has (or defaults to) preferences.
      const prefs = await loadPreferences(sc, tripId, user.id);
      const ranked = rankAreas(storedAreas, prefs);
      const match = ranked.find((r) => r.name === best!.name);
      if (match) areaFit.matchScore = match.matchScore;
    }
  }

  // ── Verdict vs center of gravity ───────────────────────────────────────────
  const cog = points.length > 0 ? centerOfGravity(points, storedAreas) : null;
  const distanceToCenterOfGravityKm =
    cog !== null ? Math.round(haversineKm(lat, lng, cog.lat, cog.lng) * 10) / 10 : null;

  let verdict: "good_fit" | "moderate" | "consider_alternatives" | "insufficient_data";
  if (points.length < MIN_POINTS || distanceToCenterOfGravityKm === null) {
    verdict = "insufficient_data";
  } else if (distanceToCenterOfGravityKm <= GOOD_FIT_KM) {
    verdict = "good_fit";
  } else if (distanceToCenterOfGravityKm > FAR_KM) {
    verdict = "consider_alternatives";
  } else {
    verdict = "moderate";
  }

  res.json({
    name: name ?? null,
    distanceToCenterOfGravityKm,
    nearestSavedPlaces,
    areaFit,
    centerOfGravity: centerForReader(requestLocale(req), cog, storedAreas),
    locatedPoints: points.length, ...(incomplete ? { incomplete, info: tr(requestLocale(req), "area.incomplete") } : {}),
    verdict,
    thresholdNote:
      thresholdText(requestLocale(req),
        { nearKm: GOOD_FIT_KM, farKm: FAR_KM, leastPoints: MIN_POINTS }, points.length),
  });
}));

export default router;

import { requestLocale, tr, type ServerLocale } from "../i18n/index.js";
import { areaName, areaNameText, centerForReader, dayNightForReader, rankedAreaForReader, thresholdText, whyThisArea } from "../lib/neighborhoodTexts.js";
