/**
 * Once a minute: the server's two timed layover return reminders
 * (services/airport/LayoverReturnReminders.ts, roadmap line 342).
 *
 * `layover_server_return_reminders_enabled` (4462, seeded off) is read at every
 * pass. While it is off nothing is read but the switch, and nothing is sent.
 * `sendingSince` is when this server began to send: a reminder whose instant
 * had passed by then is never sent, neither after a start nor after the switch
 * was off for a while.
 */
import { logger } from "./logger.js";
import { getServiceClient } from "./supabase.js";
import { auditedLayoverClient, withLayoverSystemAudit } from "./layoverServiceAudit.js";
import { sendDueReturnReminders, serverSendsReturnReminders, type ReminderPass } from "../services/airport/LayoverReturnReminders.js";
import { apiShutdown } from "./apiShutdown.js";
export const LAYOVER_RETURN_REMINDER_POLL_MS = 60_000;
const STARTUP_DELAY_MS = 20_000;

interface ReminderStatus { off: boolean; lastRunAt: string | null; lastSuccessAt: string | null; consecutiveFailures: number; last: ReminderPass | null }
const fresh = (): ReminderStatus => ({ off: true, lastRunAt: null, lastSuccessAt: null, consecutiveFailures: 0, last: null });
let status = fresh();
let sendingSince: number | null = null;
export const getLayoverReturnReminderStatus = (): Readonly<ReminderStatus> => ({ ...status });
/** @internal Only call from tests. */
export function _resetLayoverReturnReminders(): void { status = fresh(); sendingSince = null; }

/** One pass. Never rejects. */
export async function runLayoverReturnReminderTick(opts: { client?: any; clock?: () => number } = {}): Promise<Readonly<ReminderStatus>> {
  const clock = opts.clock ?? Date.now;
  status.lastRunAt = new Date(clock()).toISOString();
  try {
    await withLayoverSystemAudit("layover:return-reminders", async () => {
      const db = auditedLayoverClient("client" in opts ? opts.client : getServiceClient());
      if (!db) throw new Error("no service client");
      status.off = !await serverSendsReturnReminders(db);
      if (status.off) { sendingSince = null; status.last = null; return; }
      sendingSince ??= clock();
      status.last = await sendDueReturnReminders(db, sendingSince, clock);
      // The others were handled; which time could not be certified is in the log.
      if (status.last.failed > 0) throw new Error(`${status.last.failed} of ${status.last.examined} layovers could not be decided`);
    });
    status.consecutiveFailures = 0;
    status.lastSuccessAt = new Date(clock()).toISOString();
  } catch (err) {
    status.consecutiveFailures += 1;
    logger.warn({ err, failures: status.consecutiveFailures }, "layover return reminders: a pass did not decide about every layover; the phones' own alerts are the backup");
  }
  return getLayoverReturnReminderStatus();
}

let timer: ReturnType<typeof setTimeout> | null = null;
let generation = 0; // which loop is current: a stop() and start() during a pass must not leave two loops

export function startLayoverReturnReminderScheduler(): void {
  if (timer !== null) return;
  const mine = ++generation;
  timer = setTimeout(function tick() {
    apiShutdown.job(() => runLayoverReturnReminderTick().finally(() => {
      if (timer !== null && mine === generation) { timer = setTimeout(tick, LAYOVER_RETURN_REMINDER_POLL_MS); timer.unref?.(); }
    }));
  }, STARTUP_DELAY_MS);
  timer.unref?.();
}

export function stopLayoverReturnReminderScheduler(): void {
  generation += 1;
  if (timer !== null) { clearTimeout(timer); timer = null; }
}
