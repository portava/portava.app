/**
 * Asks the processor to cancel what it still holds for Trail payments whose permission has ended:
 * a withdrawal whose release failed, a hold a stalled worker placed afterwards, a payment whose
 * creation was never answered. The database lists them and spaces out the tries (4395). Without the
 * permitted local processor it asks nothing. Each payment has its own time limit, and the reason why
 * one was not released is logged. `waiting` counts all that are left, since when the oldest waits.
 *
 * Then it reads again what still waits for its outcome, so that a hold that ran out is noticed, and sends a refund
 * that was asked for and has no answer. After that it looks for credits of the carrier that their payers did not
 * take, and asks for those that go back by themselves. They are sent in the next run. The looks come last, because
 * they take long when a carrier does not answer, and what somebody asked for does not wait for that.
 *
 * Afterwards it tells whoever was not told that their started payment outlived the trip or their place
 * on it, and what became of a shared fare (trailPaymentNotice.ts). Afterwards, so that a payment it has
 * just ended is not called pending.
 */
import { logger } from "./logger.js";
import { getServiceClient } from "./supabase.js";
import { tellFareNews, tellMissedPayers } from "../domain/trips/policies/trailPaymentNotice.js";
import { askDueCredits, readWaitingPayments, releaseDueHolds, resendDueRefunds, type TrailFareOwners } from "../services/payments/trailFareAuthority.js";
import { apiShutdown } from "./apiShutdown.js";
const INTERVAL_MS = 60_000;
const state = { lastAttemptAt: null as string | null, lastSuccessAt: null as string | null, consecutiveFailures: 0, waiting: 0, waitingSince: null as string | null };
export function getTrailFareReleaseStatus() { return { ...state }; }

export async function runTrailFareReleaseTick(owners: TrailFareOwners | undefined) {
  state.lastAttemptAt = new Date().toISOString();
  try {
    const said = (message: string) => (instruction: string, why: unknown) => logger.warn({ instruction, ...(why instanceof Error ? { err: why } : { why }) }, message);
    const run = await releaseDueHolds(owners, { unfinished: said("Trail payment hold not released yet") });
    state.waiting = run.waiting; state.waitingSince = run.since;
    await readWaitingPayments(owners, { unfinished: said("Trail payment not read again yet") });
    await resendDueRefunds(owners, { unfinished: said("Trail payment refund not answered yet") });
    const credits = await askDueCredits(owners, { unfinished: said("Trail payment not looked at for a credit yet") });
    if (credits.asked) logger.info(credits, "Trail credits asked for by themselves");
    state.lastSuccessAt = new Date().toISOString();
    state.consecutiveFailures = 0;
    if (run.tried) logger.info(run, run.released ? "Trail payment holds released" : "Trail payment holds tried, none released");
    return run;
  } catch (err) {
    state.consecutiveFailures++;
    logger.warn({ err }, "Trail payment release sweep failed");
    return null;
  } finally {
    const db = getServiceClient();
    if (owners?.payments && db) for (const tell of [tellMissedPayers, tellFareNews]) await tell(db).catch((err: unknown) => logger.warn({ err }, "Trail payment notices not checked"));
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
let generation = 0;
export function startTrailFareReleaseSweep(owners: () => TrailFareOwners | undefined) {
  if (timer) return;
  const mine = ++generation;
  const tick = () => {
    apiShutdown.job(() => runTrailFareReleaseTick(owners()).finally(() => {
      if (mine === generation) { timer = setTimeout(tick, INTERVAL_MS); timer.unref?.(); }
    }));
  };
  timer = setTimeout(tick, INTERVAL_MS);
  timer.unref?.();
}
export function stopTrailFareReleaseSweep() { generation++; if (timer) clearTimeout(timer); timer = null; }
