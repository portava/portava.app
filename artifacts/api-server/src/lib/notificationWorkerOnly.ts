/**
 * Worker-only mode (owner decision B, 2026-12-18).
 *
 * Runs the two notification workers and nothing else: the dispatcher's recovery pass (notices
 * stored and handed over but not yet sent) and the push retry worker. No HTTP intake, no
 * schedulers. It is the same code the full server runs on its five-second timer
 * (lib/pushRetryWorker.ts); this loop only adds a way to stop it cleanly.
 *
 * Stopping for a deployment: `stop()` starts no further pass and waits for the one in flight.
 * A pass that does not end inside the limit is reported as "unfinished": its retry rows stay
 * in `processing` and stale recovery on another worker takes them after two minutes; a first
 * dispatch that had started stays a started delivery and needs the reconciliation the
 * rollback procedure describes. Nothing is cut off in the middle by this module itself.
 *
 * Draining before a rollback: with `exitWhenEmpty` the loop ends by itself once nothing is
 * waiting: no handoff row without a start, no retry row queued or in processing, and no
 * recovery pass of its own still sending. A retry that is not due yet still counts as waiting.
 *
 * "Empty" is NOT "safe to roll back". A first dispatch that was started and never confirmed
 * (by this or another process, also one that is still sending right now) is a handoff row
 * WITH a start. No worker ever sends it again, so the loop cannot drain it; it is counted and
 * reported as `startedUnconfirmed`, and the entry script ends with exit code 2 when there is
 * one. Each needs the reconciliation the rollback procedure describes.
 *
 * While something is left, what is left is logged on the first pass and then once a minute, so
 * that a drain that does not end (a row that can never be started, a backlog that cannot be
 * read) shows why.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "./logger.js";
import { recoverNotificationDispatches } from "../services/notifications/NotificationDispatch.js";
import { PushRetryQueue } from "./pushRetryQueue.js";

const logger = rootLogger.child({ service: "NotificationWorkerOnly" });

export const WORKER_ONLY_POLL_MS = 5_000;
export const WORKER_ONLY_STOP_LIMIT_MS = 25_000;

export interface WorkerOnlyOptions {
  /** The service client, or null while it is not configured (the pass is skipped). */
  db: () => SupabaseClient | null;
  pollMs?: number;
  exitWhenEmpty?: boolean;
  /** Replaceable in tests. */
  recover?: (db: SupabaseClient) => Promise<void>;
  retry?: (db: SupabaseClient) => Promise<void>;
  backlog?: (db: SupabaseClient) => Promise<WorkerBacklog | null>;
  reportEveryMs?: number;
}
export interface WorkerBacklog { unstarted: number; retries: number; startedUnconfirmed: number }
export interface WorkerOnly {
  /**
   * Resolves when the loop has ended AND its own recovery pass has: "emptied" (exitWhenEmpty)
   * or "stopped". It has no time limit: after a stop was asked for, only `stop()` decides.
   */
  done: Promise<"emptied" | "stopped">;
  /** The last backlog read, for the caller's report. Null when none was read or it failed. */
  lastBacklog(): WorkerBacklog | null;
  /** No further pass; waits for the one in flight. "unfinished" when it outlasts the limit. */
  stop(limitMs?: number): Promise<"drained" | "unfinished">;
}

/** What is still waiting, or null when it cannot be read (then the loop does not claim to be empty). */
export async function notificationBacklog(db: SupabaseClient): Promise<WorkerBacklog | null> {
  const [handoff, retries, started] = await Promise.all([
    db.from("notification_dispatch_pending").select("*", { count: "exact", head: true }).is("started_at", null),
    db.from("push_retry_queue").select("*", { count: "exact", head: true }).in("status", ["queued", "processing"]),
    db.from("notification_dispatch_pending").select("*", { count: "exact", head: true }).not("started_at", "is", null),
  ]);
  if (handoff.error || retries.error || started.error
    || typeof handoff.count !== "number" || typeof retries.count !== "number" || typeof started.count !== "number") return null;
  return { unstarted: handoff.count, retries: retries.count, startedUnconfirmed: started.count };
}

export function startNotificationWorkerOnly(o: WorkerOnlyOptions): WorkerOnly {
  const pollMs = o.pollMs ?? WORKER_ONLY_POLL_MS;
  const recover = o.recover ?? recoverNotificationDispatches;
  const retry = o.retry ?? ((db: SupabaseClient) => new PushRetryQueue(db).processQueue());
  const backlog = o.backlog ?? notificationBacklog;
  let stopping = false;
  let wake: (() => void) | null = null;
  // The recovery pass is not awaited by the loop, as in the full server: a first dispatch that
  // stalls must not hold up the retries. It is awaited when the worker stops.
  let recovering: Promise<void> | null = null;
  let retrying: Promise<void> | null = null;
  let last: WorkerBacklog | null = null;
  let reportedAt = 0;
  const reportEveryMs = o.reportEveryMs ?? 60_000;

  const pass = async (db: SupabaseClient): Promise<void> => {
    recovering ??= recover(db)
      .catch((err) => { logger.warn({ err }, "worker-only: the dispatch recovery pass failed; it runs again on the next pass"); })
      .finally(() => { recovering = null; });
    retrying = retry(db).catch((err) => { logger.warn({ err }, "worker-only: the retry pass failed; it runs again on the next pass"); });
    await retrying;
    retrying = null;
  };

  const loop = (async (): Promise<"emptied" | "stopped"> => {
    logger.info({ pollMs, exitWhenEmpty: o.exitWhenEmpty === true }, "worker-only: started (no intake, no schedulers)");
    while (!stopping) {
      const db = o.db();
      if (db) {
        await pass(db);
        if (o.exitWhenEmpty && !stopping) {
          // The recovery pass is not waited for here either: a first dispatch that stalls must
          // not hold up the next retry pass. While it is still sending, the loop is not empty.
          const sending = recovering !== null;
          last = await backlog(db).catch(() => null);
          if (!sending && recovering === null && last && last.unstarted === 0 && last.retries === 0) {
            logger[last.startedUnconfirmed ? "error" : "info"]({ startedUnconfirmed: last.startedUnconfirmed }, last.startedUnconfirmed
              ? "worker-only: nothing is waiting, but started first dispatches were never confirmed; they need reconciliation before a rollback"
              : "worker-only: nothing is waiting; ending");
            return "emptied";
          }
          if (Date.now() - reportedAt >= reportEveryMs) {
            reportedAt = Date.now();
            logger.warn({ ...(last ?? { backlog: "unreadable" }), firstDispatchStillSending: sending }, "worker-only: still draining; this is what is left");
          }
        }
      }
      if (stopping) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, pollMs);
        wake = () => { clearTimeout(timer); resolve(); };
      });
      wake = null;
    }
    return "stopped";
  })();
  // A loop that ended between two passes may have left its recovery pass sending.
  const done = loop.then(async (ended) => { await recovering; return ended; });

  return {
    done,
    lastBacklog: () => last,
    async stop(limitMs = WORKER_ONLY_STOP_LIMIT_MS) {
      stopping = true;
      wake?.();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finished = done.then(() => "drained" as const);
      const limit = new Promise<"unfinished">((resolve) => { timer = setTimeout(() => resolve("unfinished"), limitMs); });
      const result = await Promise.race([finished, limit]);
      clearTimeout(timer);
      if (result === "unfinished") {
        logger.error({ limitMs }, "worker-only: a pass did not end inside the stop limit; stale recovery on another worker takes its retry rows, and a started first dispatch needs reconciliation");
      } else {
        logger.info("worker-only: stopped with no pass in flight");
      }
      return result;
    },
  };
}
