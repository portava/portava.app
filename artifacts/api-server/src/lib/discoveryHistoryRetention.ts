import { scopedSchemaQuery } from "./capability/scopedSchemaQuery.js";
import { isFlagEnabled } from "./featureFlags.js";
import { logger } from "./logger.js";
import { getServiceClient, isServiceClientReady } from "./supabase.js";

let running = false;

/** Run independently of the five-minute momentum producer and its snapshot-retention policy. */
export async function runDiscoveryHistoryRetentionTick(sc = isServiceClientReady ? getServiceClient() : null): Promise<void> {
  if (!sc || running) return;
  running = true;
  try {
    // Collection and the serving switches may be withdrawn while old rows
    // still exist. Expiry continues on the normal five-minute scheduler tick.
    try {
      const { error } = await sc.rpc("prune_discovery_trail_open_history", {});
      if (error && !["PGRST202", "42883"].includes(error.code)) throw error;
    } catch (err) {
      logger.warn({ err }, "Trail open expiry failed");
    }
    // The referral pilot may be switched off after collecting activity. Keep its
    // event-time cleanup running separately, with a bounded batch on each pass.
    try {
      const { error } = await scopedSchemaQuery("bookingReferral", () => sc.rpc("purge_expired_booking_referral_activity", { p_limit: 500 }));
      if (error) {
        const missing = error.code === "PGRST202" || error.code === "42883";
        if (!missing) throw error;
        const marker = await sc.from("feature_flags").select("flag").eq("flag", "discovery_booking_referral_pilot").maybeSingle();
        if (marker.error || marker.data !== null) throw error;
      }
    } catch (err) {
      logger.warn({ err }, "Booking referral expiry failed");
    }
    if (await isFlagEnabled(sc, "discovery_shadow_retention_enabled")) {
      try {
        const { data, error } = await sc.rpc("purge_expired_discovery_shadow_serves", { p_batch_size: 500 });
        if (error || !data || !["purged", "disabled"].includes(data.status)) {
          logger.warn("Discovery shadow expiry did not confirm cleanup");
        } else {
          logger.info({ deleted: data.deleted, more: data.more }, "Discovery shadow expiry");
        }
      } catch {
        logger.warn("Discovery shadow expiry could not be checked");
      }
    }
    for (const [flag, enabled, run] of [
      ["discovery_daily_trend_history_enabled", () => isFlagEnabled(sc, "discovery_daily_trend_history_enabled"), () => sc.rpc("refresh_discovery_daily_trend_history", {})],
      ["discovery_trail_record_retention_enabled", () => isFlagEnabled(sc, "discovery_trail_record_retention_enabled"), () => sc.rpc("prune_discovery_trail_records", {})],
    ] as const) {
      try {
        if (!await enabled()) continue;
        const { data, error } = await run();
        if (error) throw error;
        logger.info({ flag, result: data }, "Discovery history retention");
      } catch (err) {
        logger.warn({ flag, err }, "Discovery history retention failed");
      }
    }
  } finally {
    running = false;
  }
}
