import { Router } from "express";
import { getServiceClient } from "../lib/supabase";
import { sendError } from "../lib/http";
import { asyncHandler } from "../lib/asyncHandler";
import { resolveFeatureFlags } from "../lib/featureFlags";

const router = Router();

/**
 * GET /api/feature-flags
 * Returns the CLIENT-FACING flags only (lib/clientFeatureFlags.ts), resolved.
 * Public, tokenless: kill switches and server-only gates are never served.
 */
router.get("/feature-flags", asyncHandler(async (req, res) => {
  const sc = getServiceClient();
  if (!sc) {
    return sendError(res, "server_not_configured");
  }

  const { data, error } = await sc
    .from("feature_flags")
    .select("flag, enabled, description")
    .order("flag");

  if (error) {
    req.log.error({ err: error }, "feature-flags: query failed");
    return sendError(res, "db_error");
  }

  // Inert seeded flags (seeded but no readers anywhere) are excluded so client
  // bundles don't expose toggles that produce no observable effect.
  // The ten added 2026-08-12 are the wire-or-drop retirements of
  // 2080_retire_inert_seeded_flags.sql — see HIDDEN_INERT_FLAGS in routes/admin.ts
  // for why each was dropped rather than wired. They are filtered here as well as
  // there because this endpoint is what the mobile app's FeatureFlagsContext
  // fetches: an inert name reaching the client is a toggle a future screen could
  // gate on, believing it works.
  const INERT_FLAGS = HIDDEN_INERT_FLAGS; // verifier F9: the ONE list (lib/hiddenInertFlags.ts) every admin flag writer refuses; this was a hand copy of it
  //   freeze_city, freeze_event, freeze_circle, freeze_booking
    // Retired 2026-09-16 by 2962; see HIDDEN_INERT_FLAGS in routes/admin.ts.
  //   intel_sensing_credentials_enabled, intel_sensing_device_enrollment_enabled
  //   COMPASS_FRONTLOAD_ENABLED
  //   COMPASS_ACTIVE_REWARD_ENABLED
  //   COMPASS_EXPLAIN_WHY_ENABLED
  //   COMPASS_ADMIN_CONTROLS_ENABLED
  //   COMPASS_ABUSE_DEFENSE_ENABLED
  //   COMPASS_NOTIFICATION_INTELLIGENCE_ENABLED
  //   notifications_enabled
  //   notification_digests_enabled
  //   realtime_activity_enabled
  //   safety_notifications_enabled
  // (end of the hand copy; the retired KYC override, 3932, is in the shared list)

  const flags: Record<string, boolean> = {};
  for (const row of data ?? []) {
    if (row.flag !== "ranking_debug_incident_capture_enabled" && !INERT_FLAGS.has(row.flag)) flags[row.flag] = row.enabled ?? false;
  }

  return res.json({ flags: clientFeatureFlags(resolveFeatureFlags(flags)) }); // resolved over EVERY row first (a parent may be server-only in principle), then cut to what a client reads
}));

import { HIDDEN_INERT_FLAGS } from "../lib/hiddenInertFlags.js";
import { clientFeatureFlags } from "../lib/clientFeatureFlags.js"; // sec/public-surface (2026-11-04): the public bundle is the client-facing set only

export default router;
