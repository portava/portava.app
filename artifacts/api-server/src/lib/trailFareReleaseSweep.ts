/**
 * Asks the processor to cancel what it still holds for Trail payments whose permission has ended:
 * a withdrawal whose release failed, a hold a stalled worker placed afterwards, a payment whose
 * reference arrived late. The database lists them and spaces out the tries (4395). Without the
 * permitted local processor it asks nothing.
 */
import { logger } from "./logger.js";
import { releaseDueHolds, type TrailFareOwners } from "../services/payments/trailFareAuthority.js";

const INTERVAL_MS = 60_000;
const state = { lastAttemptAt: null as string | null, lastSuccessAt: null as string | null, consecutiveFailures: 0, waiting: 0 };
export function getTrailFareReleaseStatus() { return { ...state }; }

export async function runTrailFareReleaseTick(owners: TrailFareOwners | undefined) {
  state.lastAttemptAt = new Date().toISOString();
  try {
    const run = await releaseDueHolds(owners);
    state.waiting = run.waiting;
    state.lastSuccessAt = new Date().toISOString();
    state.consecutiveFailures = 0;
    if (run.tried) logger.info(run, "Trail payment holds released");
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
