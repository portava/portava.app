/**
 * Worker-only mode (owner decision B, 2026-12-18).
 *
 * Runs the two notification workers and nothing else: the dispatcher's recovery pass (notices
 * stored and handed over but not yet sent) and the push retry worker. No HTTP intake, no
 * schedulers. It is the same code the full server runs on its five-second timer
 * (lib/pushRetryWorker.ts); this loop only adds a way to stop it cleanly.
 *
 * Every tick starts a retry pass, whether the one before has ended or not, as the full
 * server's timer does: one push that hangs, or one database answer that never comes, must not
 * stop every other retry. Two passes of one process are two workers to the queue (each row is
 * taken under its own claim). At most one recovery pass runs at a time. Every pass still
 * running is kept, for the stop and for the "is it empty" answer.
 *
 * Stopping for a deployment: `stop()` starts no further pass, and a pass in flight makes no
 * further claim and starts no further send (it asks just before each). A row it already holds
 * and has not sent goes back as it was. The stop then waits for the sends already with the
 * provider. A pass that does not end inside the limit is reported as "unfinished": its retry
 * rows stay in `processing` and stale recovery on another worker takes them after two
 * minutes; a first dispatch that had started stays a started delivery and needs the
 * reconciliation the rollback procedure describes. Nothing is cut off in the middle by this
 * module itself.
 *
 * Draining before a rollback: with `exitWhenEmpty` the loop ends by itself once nothing is
 * waiting: no handoff row without a start, no retry row queued or in processing, no alarm
 * still owed for a lost safety push, and no pass of its own still running. That is read twice, a moment apart, before it is believed. A
 * retry that is not due yet still counts as waiting. A pass that hangs keeps the loop from
 * ever calling itself empty; the report shows it, and a stop then ends with exit code 1 or 3.
 *
 * "Empty" is NOT "safe to roll back". A first dispatch that was started and never confirmed
 * (by this or another process, also one that is still sending right now) is a handoff row
 * WITH a start. No worker ever sends it again, so the loop cannot drain it; it is counted and
 * reported as `startedUnconfirmed`, and the entry script ends with exit code 2 when there is
 * one. Each needs the reconciliation the rollback procedure describes.
 *
 * What is left is logged from a timer of its own: after the first tick and then once a
 * minute, with or without `exitWhenEmpty`, also while a pass hangs. The line carries the push
 * switch, because with push switched off queued retries are kept, not sent, and a drain does
 * not end by itself.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "./logger.js";
import { readFlagState } from "./featureFlags.js";
import { recoverNotificationDispatches } from "../services/notifications/NotificationDispatch.js";
import { PushRetryQueue } from "./pushRetryQueue.js";

const logger = rootLogger.child({ service: "NotificationWorkerOnly" });

export const WORKER_ONLY_POLL_MS = 5_000;
export const WORKER_ONLY_STOP_LIMIT_MS = 25_000;
/** A stop never waits longer than this, whatever was asked for. */
export const WORKER_ONLY_STOP_LIMIT_MAX_MS = 300_000;
/** More retry passes than this running at once is reported as an error: they are not ending. */
export const WORKER_ONLY_RETRY_PASSES_EXPECTED = 6; // review of 2026-12-19: one provider request may take 20 s and a pass starts every 5 s, so four or five run at once during ordinary slowness; three raised the error falsely

type PushSwitch = "on" | "off" | "unknown";
export interface WorkerOnlyOptions {
  /** The service client, or null while it is not configured (the pass is skipped). */
  db: () => SupabaseClient | null;
  pollMs?: number;
  exitWhenEmpty?: boolean;
  /** Replaceable in tests. `stopping` is asked before each claim. */
  recover?: (db: SupabaseClient, stopping: () => boolean) => Promise<void>;
  retry?: (db: SupabaseClient, stopping: () => boolean) => Promise<void>;
  backlog?: (db: SupabaseClient) => Promise<WorkerBacklog | null>;
  pushSwitch?: (db: SupabaseClient) => Promise<PushSwitch>;
  /** How often what is left is logged. 0 turns the report off (tests that count reads). */
  reportEveryMs?: number;
  /** The pause between the two reads that must both say "empty". */
  confirmEmptyAfterMs?: number;
  /** How long retry passes still running get to end once nothing is waiting. Default: six ticks. */
  settleMs?: number;
}
export interface WorkerBacklog {
  /** Handoff rows no dispatch has started. */
  unstarted: number;
  /** Retry rows queued or in processing, due or not. */
  retries: number;
  /**
   * Of those, rows in processing whose send was started and has no result yet. With no other
   * worker running they were cut off: an ordinary push among them ends "outcome unknown" and
   * is not sent again (decision G), a safety push is sent again.
   */
  retriesAsked: number;
  /** Handoff rows with a start and no confirmation. No worker sends them again. */
  startedUnconfirmed: number;
  /**
   * Safety pushes that ended undelivered whose alarm nobody has raised yet (the owed mark on a
   * failed row). The retry pass raises it once the row is a minute old, with push on or off. A
   * drain is not empty before that: after a rollback no server may be left to raise it.
   */
  alarmsOwed?: number;
}
export interface WorkerOnly {
  /**
   * Resolves when the loop has ended AND every pass of its own has: "emptied" (exitWhenEmpty)
   * or "stopped". It has no time limit: after a stop was asked for, only `stop()` decides.
   */
  done: Promise<"emptied" | "stopped">;
  /** The last backlog read, for the caller's report. Null when none was read or it failed. */
  lastBacklog(): WorkerBacklog | null;
  /** Reads now what is left. Null when it cannot be read. */
  whatIsLeft(): Promise<WorkerBacklog | null>;
  /**
   * No further pass, claim or send; waits for the sends in flight. "unfinished" when they
   * outlast the limit. A second call changes nothing and gets the first call's answer.
   */
  stop(limitMs?: number): Promise<"drained" | "unfinished">;
}

/** The stop limit in use: the default for anything that is not a positive number, never above the cap. */
export function workerStopLimitMs(asked: unknown): number {
  const n = typeof asked === "number" ? asked : typeof asked === "string" && asked.trim() !== "" ? Number(asked) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.min(n, WORKER_ONLY_STOP_LIMIT_MAX_MS) : WORKER_ONLY_STOP_LIMIT_MS;
}

/** What is still waiting, or null when it cannot be read (then the loop does not claim to be empty). */
export async function notificationBacklog(db: SupabaseClient): Promise<WorkerBacklog | null> {
  const [handoff, retries, asked, started, owed, owedByReceipt] = await Promise.all([
    db.from("notification_dispatch_pending").select("*", { count: "exact", head: true }).is("started_at", null),
    db.from("push_retry_queue").select("*", { count: "exact", head: true }).in("status", ["queued", "processing"]),
    db.from("push_retry_queue").select("*", { count: "exact", head: true }).eq("status", "processing").eq("payload->>asked", "true"),
    db.from("notification_dispatch_pending").select("*", { count: "exact", head: true }).not("started_at", "is", null),
    db.from("push_retry_queue").select("*", { count: "exact", head: true }).eq("status", "failed").eq("payload->>alarmOwed", "true"),
    // A loss the provider's receipts reported whose alarm is still owed (independent tests of 2026-12-22, R6-B): a drain is not empty while one waits.
    db.from("notification_delivery_attempts").select("*", { count: "exact", head: true }).eq("channel", "push").eq("status", "failed").eq("metadata->>alarmOwed", "true"),
  ]);
  const counts = [handoff, retries, asked, started, owed, owedByReceipt];
  if (counts.some((c) => c.error || typeof c.count !== "number")) return null;
  return { unstarted: handoff.count!, retries: retries.count!, retriesAsked: asked.count!, startedUnconfirmed: started.count!, alarmsOwed: owed.count! + owedByReceipt.count! };
}

export function startNotificationWorkerOnly(o: WorkerOnlyOptions): WorkerOnly {
  const pollMs = o.pollMs ?? WORKER_ONLY_POLL_MS;
  const recover = o.recover ?? recoverNotificationDispatches;
  const retry = o.retry ?? ((db: SupabaseClient, stopping: () => boolean) => new PushRetryQueue(db, stopping).processQueue());
  const backlog = o.backlog ?? notificationBacklog;
  const pushSwitch = o.pushSwitch ?? ((db: SupabaseClient) => readFlagState(db, "push_notifications_enabled"));
  const reportEveryMs = o.reportEveryMs ?? 60_000;
  const confirmEmptyAfterMs = o.confirmEmptyAfterMs ?? 250;
  const settleMs = o.settleMs ?? 6 * pollMs;
  let stopping = false;
  const isStopping = (): boolean => stopping;
  const wakers = new Set<() => void>();
  // Neither pass is awaited by the loop. They are awaited when the worker stops.
  let recovering: Promise<void> | null = null;
  const retrying = new Set<Promise<void>>();
  const idle = (): boolean => recovering === null && retrying.size === 0;
  let last: WorkerBacklog | null = null;
  const latest = (): WorkerBacklog | null => last;

  /** A wait the stop can end early. */
  const pause = (ms: number): Promise<void> => new Promise<void>((resolve) => {
    if (stopping || ms <= 0) { resolve(); return; }
    const waker = (): void => { clearTimeout(timer); wakers.delete(waker); resolve(); };
    const timer = setTimeout(waker, ms);
    wakers.add(waker);
  });

  const readLeft = async (db: SupabaseClient): Promise<WorkerBacklog | null> => {
    let read: WorkerBacklog | null = null;
    let err: unknown;
    try { read = await backlog(db); } catch (thrown) { err = thrown; }
    if (!read) logger.error({ err }, "worker-only: what is waiting could not be read; it is not taken as empty");
    last = read;
    return read;
  };

  const startPasses = (db: SupabaseClient): Promise<void> => {
    recovering ??= Promise.resolve().then(() => recover(db, isStopping))
      .catch((err) => { logger.warn({ err }, "worker-only: the dispatch recovery pass failed; it runs again on the next tick"); })
      .finally(() => { recovering = null; });
    const pass: Promise<void> = Promise.resolve().then(() => retry(db, isStopping))
      .catch((err) => { logger.warn({ err }, "worker-only: the retry pass failed; it runs again on the next tick"); })
      .finally(() => { retrying.delete(pass); });
    retrying.add(pass);
    return pass;
  };

  /**
   * Nothing waiting and no pass running, on two reads a moment apart. No pass is started while
   * this looks. A first dispatch still sending means "not empty" at once. Retry passes still
   * running when nothing is waiting are finishing their last writes: they get `settleMs` to
   * end, so that a pass that merely takes longer than a tick cannot keep the drain from ever
   * seeing a quiet moment. One that does not end (a hung pass) keeps the loop "not empty".
   */
  const empty = async (db: SupabaseClient): Promise<boolean> => {
    const nothingWaiting = async (): Promise<boolean> => {
      const left = await readLeft(db);
      return left !== null && left.unstarted === 0 && left.retries === 0 && (left.alarmsOwed ?? 0) === 0;
    };
    if (stopping || recovering !== null || !await nothingWaiting()) return false;
    if (retrying.size > 0) await Promise.race([Promise.allSettled([...retrying]), pause(settleMs)]);
    if (stopping || !idle()) return false;
    await pause(confirmEmptyAfterMs);
    return !stopping && idle() && await nothingWaiting() && !stopping && idle();
  };

  let reportTimer: ReturnType<typeof setTimeout> | undefined;
  let reportingEnded = false;
  const stopReporting = () => {
    reportingEnded = true;
    clearTimeout(reportTimer);
  };
  const report = async (): Promise<void> => {
    try {
      const db = o.db();
      const left = db ? await readLeft(db) : null;
      const state: PushSwitch = db ? await pushSwitch(db).catch(() => "unknown" as const) : "unknown";
      const stalled = retrying.size > WORKER_ONLY_RETRY_PASSES_EXPECTED;
      const nothing = left !== null && left.unstarted === 0 && left.retries === 0 && left.startedUnconfirmed === 0 && (left.alarmsOwed ?? 0) === 0;
      // With push switched off, queued retries are kept and not sent: a drain does not end by itself.
      const cannotEnd = o.exitWhenEmpty === true && state === "off" && (left?.retries ?? 0) > 0;
      logger[stalled || cannotEnd ? "error" : nothing ? "info" : "warn"]({
        ...(left ?? { backlog: "unreadable" }), pushSwitch: state, firstDispatchStillSending: recovering !== null,
        retryPassesRunning: retrying.size, ...(cannotEnd ? { drainCannotEnd: "push is switched off; queued retries are kept, not sent" } : {}),
      }, stalled ? "worker-only: retry passes are not ending; this is what is left" : "worker-only: this is what is left");
    } catch (err) {
      logger.error({ err }, "worker-only: the report of what is left failed");
    }
  };
  const scheduleReport = (ms: number): void => {
    reportTimer = setTimeout(() => { void report().finally(() => { if (!reportingEnded) scheduleReport(reportEveryMs); }); }, ms);
    // The report alone never keeps the process alive.
    if (typeof reportTimer.unref === "function") reportTimer.unref();
  };

  const loop = (async (): Promise<"emptied" | "stopped"> => {
    logger.info({ pollMs, exitWhenEmpty: o.exitWhenEmpty === true }, "worker-only: started (no intake, no schedulers)");
    if (reportEveryMs > 0) scheduleReport(Math.min(pollMs, reportEveryMs));
    while (!stopping) {
      const began = Date.now();
      const db = o.db();
      if (db) {
        const pass = startPasses(db);
        if (o.exitWhenEmpty) {
          // Looked at as soon as this tick's retry pass has ended, or at the next tick if it has not.
          await Promise.race([pass, pause(pollMs)]);
          if (!stopping && await empty(db)) {
            // Read through a call: `last` is written by the reads above, which the compiler does not follow.
            const left = latest() ?? { unstarted: 0, retries: 0, retriesAsked: 0, startedUnconfirmed: 0 };
            logger[left.startedUnconfirmed ? "error" : "info"]({ ...left }, left.startedUnconfirmed
              ? "worker-only: nothing is waiting, but started first dispatches were never confirmed; they need reconciliation before a rollback"
              : "worker-only: nothing is waiting; ending");
            return "emptied";
          }
        }
      }
      if (stopping) break;
      await pause(pollMs - (Date.now() - began));
    }
    return "stopped";
  })();
  // A loop that ended may have left passes running: a first dispatch or a retry still sending.
  const done = loop.then(async (result) => {
    while (!idle()) await Promise.allSettled([recovering, ...retrying]);
    stopReporting();
    return result;
  });

  let stopped: Promise<"drained" | "unfinished"> | null = null;
  return {
    done,
    lastBacklog: latest,
    async whatIsLeft() { const db = o.db(); return db ? readLeft(db) : null; },
    stop(limitMs?: number) {
      stopped ??= (async () => {
        const limit = workerStopLimitMs(limitMs);
        stopping = true;
        for (const waker of [...wakers]) waker();
        logger.info({ stopLimitMs: limit }, "worker-only: stop asked; no further pass, claim or send starts");
        let timer: ReturnType<typeof setTimeout> | undefined;
        const result = await Promise.race([
          done.then(() => "drained" as const),
          new Promise<"unfinished">((resolve) => { timer = setTimeout(() => resolve("unfinished"), limit); }),
        ]);
        clearTimeout(timer);
        if (result === "unfinished") {
          // A hung send can outlive the stop limit. Keep done pending and
          // allow a final explicit backlog read, but retire the periodic poll.
          stopReporting();
          logger.error({ stopLimitMs: limit, firstDispatchStillSending: recovering !== null, retryPassesRunning: retrying.size },
            "worker-only: a pass did not end inside the stop limit; stale recovery on another worker takes its retry rows, and a started first dispatch needs reconciliation");
        } else {
          logger.info("worker-only: stopped with no pass in flight");
        }
        return result;
      })();
      return stopped;
    },
  };
}
