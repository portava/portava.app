/**
 * Location preference routes
 *
 * GET  /api/me/location-preferences   — load user's location mode + feature overrides; with ?crewShares=1 also the own trip crew shares in view (null: unknown)
 * PATCH /api/me/location-preferences  — update mode, pause, per-feature visibility
 */
import { Router } from "express";
import { z } from "zod";
import { requireUser, sendError } from "../lib/http";
import { getServiceClient } from "../lib/supabase";
import { LOCATION_MODE_DESCRIPTIONS } from "../services/location/LocationPermissionService";
import { asyncHandler } from "../lib/asyncHandler";
import { invalidateCompassHomeCache } from "./compassHome";
import { _clearMapTravelersCache } from "../lib/mapTravelers.js"; import { ownSharesInView } from "../domain/trips/services/TripCrewSharesAgain.js"; import { presenceFusion } from "../presence/fusion/store.js"; import { withPrivateCopy } from "../lib/locationPrivateCopy.js"; import { ensureLocationPreferences, LOCATION_MODES, locationModeInUse, VISIBILITY_WORDS, visibilityInUse, visibilityToStore } from "../lib/locationPreferenceWords.js";

/** "Private" that was saved on the Compass page wins over what is stored here, until the person switches sharing on again here. */
async function forgetPrivateCopy(db: NonNullable<ReturnType<typeof getServiceClient>>, userId: string, log: { warn: (o: object, m: string) => void }) {
  const { error } = await db.from("compass_user_preferences").update({ location_privacy_mode: "city_only" }).eq("user_id", userId).eq("location_privacy_mode", "private");
  if (error) log.warn({ err: error }, "location-preferences: the private copy of the Compass page stays, so location stays hidden");
}

const router = Router();

/** 23514: the table does not take this word yet (the CHECKs on the two visibility columns are older than the choices). */
const WORD_NOT_TAKEN = "23514";

const patchSchema = z.object({
  locationMode:         z.enum(LOCATION_MODES).optional(),
  sharingPaused:        z.boolean().optional(),
  pulseVisibility:      z.enum(VISIBILITY_WORDS).nullable().optional(),
  discoveryVisibility:  z.enum(VISIBILITY_WORDS).nullable().optional(),
  safeReturnEnabled:    z.boolean().optional(),
  trustedCircleShare:   z.boolean().optional(),
  hotelBlurEnabled:     z.boolean().optional(),
});

// ── GET /api/me/location-preferences ─────────────────────────────────────────

router.get("/me/location-preferences", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const db = getServiceClient();
  if (!db) { sendError(res, "server_not_configured"); return; }

  const read = Promise.resolve(db
    .from("location_preferences")
    .select("*")
    .eq("user_id", user.id)
    .maybeSingle());
  const [{ data: stored, error }, counted] = await Promise.all([read, withPrivateCopy(db, user.id, read)]);
  if (error) {
    req.log.error({ err: error }, "location-preferences: read failed");
    sendError(res, "db_error", error.message);
    return;
  }
  // Only the person sees this. Without the copy of the Compass page they still reach the switch that pauses.
  const data = counted.error ? stored : counted.data;
  const own = { ...(counted.error ? { compassCopyUnknown: true } : {}), ...(req.query.crewShares === "1" ? { crewSharesInView: await ownSharesInView(db, user.id) } : {}) }; // the app asks before "Log out"
  if (!data) {
    // Return defaults — no row yet
    res.status(200).json({
      locationMode:        "city_only",
      sharingPaused:       false,
      pulseVisibility:     null,
      discoveryVisibility: null,
      safeReturnEnabled:   true,
      trustedCircleShare:  false,
      hotelBlurEnabled:    true,
      modeDescriptions:    LOCATION_MODE_DESCRIPTIONS, ...own,
    });
    return;
  }

  res.status(200).json({
    locationMode:        locationModeInUse(data.location_mode),
    sharingPaused:       Boolean(data.sharing_paused),
    pulseVisibility:     visibilityInUse(data.pulse_visibility),
    discoveryVisibility: visibilityInUse(data.discovery_visibility),
    safeReturnEnabled:   data.safe_return_enabled !== false,
    trustedCircleShare:  Boolean(data.trusted_circle_share),
    hotelBlurEnabled:    data.hotel_blur_enabled !== false,
    updatedAt:           data.updated_at ?? null,
    modeDescriptions:    LOCATION_MODE_DESCRIPTIONS, ...own,
  });
}));

// ── PATCH /api/me/location-preferences ───────────────────────────────────────

router.patch("/me/location-preferences", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const parsed = patchSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const db = getServiceClient();
  if (!db) { sendError(res, "server_not_configured"); return; }

  const patch: Record<string, unknown> = {
    user_id:    user.id,
    updated_at: new Date().toISOString(),
  };

  const d = parsed.data;
  if (d.locationMode         !== undefined) patch.location_mode          = d.locationMode;
  if (d.sharingPaused        !== undefined) patch.sharing_paused         = d.sharingPaused;
  if (d.pulseVisibility      !== undefined) patch.pulse_visibility        = visibilityToStore(d.pulseVisibility);
  if (d.discoveryVisibility  !== undefined) patch.discovery_visibility    = visibilityToStore(d.discoveryVisibility);
  if (d.safeReturnEnabled    !== undefined) patch.safe_return_enabled     = d.safeReturnEnabled;
  if (d.trustedCircleShare   !== undefined) patch.trusted_circle_share    = d.trustedCircleShare;
  if (d.hotelBlurEnabled     !== undefined) patch.hotel_blur_enabled      = d.hotelBlurEnabled;

  // First the row as the person was shown it, then the change: saving one setting must not switch another.
  const made = await ensureLocationPreferences(db, user.id);
  const { error } = made.error ? made : await db
    .from("location_preferences")
    .upsert(patch, { onConflict: "user_id" });

  if (error) {
    if ((d.pulseVisibility || d.discoveryVisibility) && error.code === WORD_NOT_TAKEN) {
      req.log.error({ err: error }, "location-preferences: the table does not take this visibility yet");
      sendError(res, "choice_not_available_yet", "This choice can't be saved yet. Nothing was changed.");
      return;
    }
    req.log.error({ err: error }, "location-preferences: upsert failed");
    sendError(res, "db_error", error.message);
    return;
  }

  invalidateCompassHomeCache(user.id); if (d.sharingPaused === false) await forgetPrivateCopy(db, user.id, req.log);
  // Drop the shared discovery-map candidate cache so an opt-out (e.g. reducing
  // discovery visibility or trusted-circle sharing) takes effect immediately,
  // instead of leaving the user visible on the map for up to the 20s cache TTL.
  _clearMapTravelersCache(); if (d.sharingPaused === true || d.locationMode === "off") presenceFusion.revokeSubject(user.id, "trip_crew"); // and what this process keeps of the crew map

  // Switched on again: a crew share that was only hidden shows once more, and the person is told so here.
  const again = d.sharingPaused === false || (d.locationMode !== undefined && d.locationMode !== "off");
  res.status(200).json({ ok: true, ...(again ? { crewSharesInView: await ownSharesInView(db, user.id) } : {}) });
}));

export default router;
