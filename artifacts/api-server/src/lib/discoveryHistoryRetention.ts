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
