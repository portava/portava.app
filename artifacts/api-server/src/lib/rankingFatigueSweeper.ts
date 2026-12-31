/**
 * RankingFatigueSweeper — periodic cleanup of stale viewer_creator_fatigue rows.
 *
 * Deletes rows where last_impression_at < now() - 30 days so the fatigue
 * table doesn't grow unbounded.  Runs every 6 hours with a 5-minute startup
 * delay.  Non-fatal: any sweep error is logged and ignored.
 */

import { getServiceClient } from "./supabase";
import { logger } from "./logger";
import { apiShutdown } from "./apiShutdown.js";
const SWEEP_STARTUP_DELAY_MS = 5 * 60 * 1_000;       // 5 minutes
const SWEEP_INTERVAL_MS      = 6 * 60 * 60 * 1_000;  // 6 hours
const RETENTION_DAYS         = 30;

let _timer: ReturnType<typeof setTimeout> | null = null; let _generation = 0; // which loop is current: a pass re-arms only if no stop() came after its own start(), so a stop()/start() mid-pass cannot leave two loops (schedulerRestartDuringPass.test.ts)

export async function runFatigueSweep(opts: { client?: any } = {}): Promise<number> {
  const sc = opts.client ?? getServiceClient();
  if (!sc) return 0;

  const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1_000).toISOString();

  const { error, count } = await sc
    .from("viewer_creator_fatigue")
    .delete({ count: "exact" })
    .lt("last_impression_at", cutoff);

  if (error) {
    logger.warn({ err: error }, "rankingFatigueSweeper: delete failed");
    return 0;
  }
  const deleted = count ?? 0;
  if (deleted > 0) {
    logger.info({ deleted, cutoff }, "rankingFatigueSweeper: stale fatigue rows deleted");
  }
  return deleted;
}

export function startRankingFatigueSweeper(): void {
  if (_timer !== null) return; // idempotent
  logger.info(
    { startupDelayMs: SWEEP_STARTUP_DELAY_MS, intervalMs: SWEEP_INTERVAL_MS },
    "RankingFatigueSweeper scheduled",
  );
  const generation = ++_generation; _timer = setTimeout(function tick() {
    apiShutdown.job(() => runFatigueSweep()
      .catch((err) => logger.warn({ err }, "rankingFatigueSweeper: sweep failed"))
      .finally(() => {
        if (_timer !== null && generation === _generation) { _timer = setTimeout(tick, SWEEP_INTERVAL_MS); _timer.unref?.(); } // a stop() during the run must not re-arm
      }));
  }, SWEEP_STARTUP_DELAY_MS); _timer.unref?.(); // never keep a process alive for a scheduler: the server does that
}

export function stopRankingFatigueSweeper(): void {
  _generation += 1; if (_timer !== null) { clearTimeout(_timer); _timer = null; }
}
