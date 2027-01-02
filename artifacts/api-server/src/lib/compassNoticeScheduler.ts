/**
 * compassNoticeScheduler: looks for something worth telling, person by person
 * (compass/CompassNoticeProducer.ts), every half hour.
 *
 * Off until the owner switches `compass_personal_notices_enabled` on: no row,
 * off and unreadable all mean that a pass reads two flags and ends.
 *
 * It asks only people with a phone registered for pushes, a share of them per
 * pass, in the order of their ids. The share grows with their number, so that
 * everybody is asked again within about eight hours: a round of a whole day
 * would find the same people asleep every time. A process starts at a random id,
 * so several processes and frequent restarts still reach everybody. Two processes
 * that meet at one person cannot tell them twice; see the producer.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceClient, isServiceClientReady } from "./supabase.js";
import { logger as rootLogger } from "./logger.js";
import { compassNoticesState } from "./compassNoticeSwitches.js";
import { isCompassEnabled } from "../compass/flags.js";
import { tellOnePerson } from "../compass/CompassNoticeProducer.js";
import { apiShutdown } from "./apiShutdown.js";
const logger = rootLogger.child({ job: "compassNotices" });
const JOB_KEY = "compass_notices";

const STARTUP_DELAY_MS = 7 * 60_000;
const NOTICE_SWEEP_INTERVAL_MS = 30 * 60_000;
/** The least of a pass, and the most of one read. */
const PHONES_PER_READ = 300;
/** Sixteen passes of half an hour: eight hours. */
const PASSES_PER_ROUND = 16;
/** People at the same moment. More of them only once there are more to ask, so that the load stays level through the half hour. */
const MOST_AT_ONCE = 8;
/** One slow person must not hold up the others. */
const PER_PERSON_MS = 30_000;

interface NoticeSweepStatus {
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  consecutiveFailures: number;
  off: boolean;
  people: number;
  sent: number;
  errors: number;
}
const _status: NoticeSweepStatus = { lastRunAt: null, lastSuccessAt: null, consecutiveFailures: 0, off: true, people: 0, sent: 0, errors: 0 };
export const getCompassNoticeStatus = (): Readonly<NoticeSweepStatus> => ({ ..._status });

let after = randomUUID() as string;
let running = false;

function within<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("took too long")), PER_PERSON_MS); timer.unref(); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** The next page of phones; from the start again when the end is reached. Null: unreadable. */
async function nextPhones(db: SupabaseClient, most: number): Promise<{ people: string[]; phones: number } | null> {
  const page = (from: string) => db.from("notification_devices").select("user_id").gt("user_id", from).order("user_id", { ascending: true }).limit(Math.min(PHONES_PER_READ, most));
  let read = await page(after);
  if (!read.error && read.data?.length === 0) read = await page("00000000-0000-0000-0000-000000000000");
  if (read.error || !Array.isArray(read.data)) return null;
  const people = [...new Set(read.data.map((row) => String(row.user_id)))];
  after = people.at(-1) ?? after;
  return { people, phones: read.data.length };
}

let share = PHONES_PER_READ;
/** How many phones this pass has to reach. */
async function shareOfARound(db: SupabaseClient): Promise<number> {
  const { count, error } = await db.from("notification_devices").select("user_id", { count: "exact", head: true });
  if (error) logger.warn({ err: error }, "compassNotices: the phones could not be counted; the share of the last pass is taken");
  else share = Math.max(PHONES_PER_READ, Math.ceil((count ?? 0) / PASSES_PER_ROUND));
  return share;
}

/** One pass. Never throws. `db` is for tests. */
export async function runCompassNoticeSweep(db?: SupabaseClient): Promise<Readonly<NoticeSweepStatus>> {
  const client = db ?? (isServiceClientReady ? getServiceClient() : null);
  if (!client || running) return getCompassNoticeStatus();
  running = true;
  let failed = false;
  try {
    Object.assign(_status, { lastRunAt: new Date().toISOString(), people: 0, sent: 0, errors: 0 });
    _status.off = (await compassNoticesState(client)) !== "on" || !(await isCompassEnabled(client));
    if (!_status.off) {
      const wanted = await shareOfARound(client), asked = new Set<string>();
      const atOnce = Math.min(MOST_AT_ONCE, Math.ceil(wanted / PHONES_PER_READ));
      for (let reached = 0; reached < wanted;) {
        const next = await nextPhones(client, wanted - reached);
        if (!next) { failed = true; break; }
        const waiting = next.people.filter((userId) => !asked.has(userId));
        if (waiting.length === 0) break; // once round already
        for (const userId of waiting) asked.add(userId);
        reached += next.phones;
        await Promise.all(Array.from({ length: atOnce }, async () => {
          for (let userId = waiting.shift(); userId; userId = waiting.shift()) {
            _status.people += 1;
            try { if ((await within(tellOnePerson(client, userId))).sent) _status.sent += 1; }
            catch (err) { _status.errors += 1; logger.warn({ err }, "compassNotices: one person failed; going on"); }
          }
        }));
      }
      failed ||= _status.people > 0 && _status.errors === _status.people;
      logger.info({ people: _status.people, sent: _status.sent, errors: _status.errors }, "compassNotices: pass finished");
    }
  } catch (err) {
    failed = true;
    logger.error({ err }, "compassNotices: pass failed");
  } finally {
    running = false;
  }
  _status.consecutiveFailures = failed ? _status.consecutiveFailures + 1 : 0;
  if (!failed) _status.lastSuccessAt = _status.lastRunAt;
  if (!_status.off) {
    const { error } = await client.from("job_health").upsert(
      { job: JOB_KEY, last_run_at: _status.lastRunAt, ...(failed ? {} : { last_success_at: _status.lastSuccessAt }) }, { onConflict: "job" });
    if (error) logger.warn({ err: error }, "compassNotices: could not store that the job ran");
  }
  return getCompassNoticeStatus();
}

export function startCompassNoticeScheduler(): ReturnType<typeof setInterval> {
  const tick = () => { apiShutdown.job(() => runCompassNoticeSweep().catch((err) => logger.warn({ err }, "compassNotices: tick error"))); };
  setTimeout(tick, STARTUP_DELAY_MS).unref();
  const interval = setInterval(tick, NOTICE_SWEEP_INTERVAL_MS);
  interval.unref();
  return interval;
}
