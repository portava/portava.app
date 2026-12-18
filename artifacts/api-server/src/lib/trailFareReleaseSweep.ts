/**
 * Asks the processor to cancel what it still holds for Trail payments whose permission has ended:
 * a withdrawal whose release failed, a hold a stalled worker placed afterwards, a payment whose
 * creation was never answered. The database lists them and spaces out the tries (4395). Without the
 * permitted local processor it asks nothing. Each payment has its own time limit, and the reason why
 * one was not released is logged. `waiting` counts all that are left, since when the oldest waits.
 */
import { logger } from "./logger.js";
import { releaseDueHolds, type TrailFareOwners } from "../services/payments/trailFareAuthority.js";

const INTERVAL_MS = 60_000;
const state = { lastAttemptAt: null as string | null, lastSuccessAt: null as string | null, consecutiveFailures: 0, waiting: 0, waitingSince: null as string | null };
export function getTrailFareReleaseStatus() { return { ...state }; }

export async function runTrailFareReleaseTick(owners: TrailFareOwners | undefined) {
  state.lastAttemptAt = new Date().toISOString();
  try {
    const run = await releaseDueHolds(owners, { unfinished: (instruction, why) => logger.warn({ instruction, why: why instanceof Error ? why.message : why }, "Trail payment hold not released yet") });
    state.waiting = run.waiting; state.waitingSince = run.since;
    state.lastSuccessAt = new Date().toISOString();
    state.consecutiveFailures = 0;
    if (run.tried) logger.info(run, run.released ? "Trail payment holds released" : "Trail payment holds tried, none released");
    return run;
  } catch (err) {
    state.consecutiveFailures++;
    logger.warn({ err }, "Trail payment release sweep failed");
    return null;
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
let generation = 0;
export function startTrailFareReleaseSweep(owners: () => TrailFareOwners | undefined) {
  if (timer) return;
  const mine = ++generation;
  const tick = () => {
    void runTrailFareReleaseTick(owners()).finally(() => {
      if (mine === generation) { timer = setTimeout(tick, INTERVAL_MS); timer.unref?.(); }
    });
  };
  timer = setTimeout(tick, INTERVAL_MS);
  timer.unref?.();
}
export function stopTrailFareReleaseSweep() { generation++; if (timer) clearTimeout(timer); timer = null; }
