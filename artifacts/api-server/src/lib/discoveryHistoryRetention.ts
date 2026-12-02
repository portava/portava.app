import { isFlagEnabled } from "./featureFlags.js";
import { logger } from "./logger.js";
import { getServiceClient, isServiceClientReady } from "./supabase.js";

let running = false;

/** Run independently of the five-minute momentum producer and its snapshot-retention policy. */
export async function runDiscoveryHistoryRetentionTick(sc = isServiceClientReady ? getServiceClient() : null): Promise<void> {
  if (!sc || running) return;
  running = true;
  try {
    for (const [flag, rpc] of [
      ["discovery_daily_trend_history_enabled", "refresh_discovery_daily_trend_history"],
      ["discovery_trail_record_retention_enabled", "prune_discovery_trail_records"],
    ] as const) {
      try {
        if (!await isFlagEnabled(sc, flag)) continue;
        const { data, error } = await sc.rpc(rpc, {});
        if (error) throw error;
        logger.info({ rpc, result: data }, "Discovery history retention");
      } catch (err) {
        logger.warn({ rpc, err }, "Discovery history retention failed");
      }
    }
  } finally {
    running = false;
  }
}
