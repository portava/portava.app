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
 * waiting: no handoff row without a start, and no retry row queued or in processing. A retry
 * that is not due yet still counts as waiting, so "empty" means empty.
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
}
export interface WorkerBacklog { unstarted: number; retries: number }
export interface WorkerOnly {
  /** Resolves when the loop has ended: "emptied" (exitWhenEmpty) or "stopped". */
  done: Promise<"emptied" | "stopped">;
  /** No further pass; waits for the one in flight. "unfinished" when it outlasts the limit. */
  stop(limitMs?: number): Promise<"drained" | "unfinished">;
}

/** What is still waiting, or null when it cannot be read (then the loop does not claim to be empty). */
export async function notificationBacklog(db: SupabaseClient): Promise<WorkerBacklog | null> {
  const [handoff, retries] = await Promise.all([
    db.from("notification_dispatch_pending").select("*", { count: "exact", head: true }).is("started_at", null),
    db.from("push_retry_queue").select("*", { count: "exact", head: true }).in("status", ["queued", "processing"]),
  ]);
  if (handoff.error || retries.error || typeof handoff.count !== "number" || typeof retries.count !== "number") return null;
  return { unstarted: handoff.count, retries: retries.count };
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

  const pass = async (db: SupabaseClient): Promise<void> => {
    recovering ??= recover(db)
      .catch((err) => { logger.warn({ err }, "worker-only: the dispatch recovery pass failed; it runs again on the next pass"); })
      .finally(() => { recovering = null; });
    retrying = retry(db).catch((err) => { logger.warn({ err }, "worker-only: the retry pass failed; it runs again on the next pass"); });
    await retrying;
    retrying = null;
  };

  const done = (async (): Promise<"emptied" | "stopped"> => {
    logger.info({ pollMs, exitWhenEmpty: o.exitWhenEmpty === true }, "worker-only: started (no intake, no schedulers)");
    while (!stopping) {
      const db = o.db();
      if (db) {
        await pass(db);
        if (o.exitWhenEmpty && !stopping) {
          // Recovery may still be sending; wait for it before counting what is left.
          await recovering;
          const left = await backlog(db).catch(() => null);
          if (left && left.unstarted === 0 && left.retries === 0) {
            logger.info("worker-only: nothing is waiting; ending");
            return "emptied";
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

  return {
    done,
    async stop(limitMs = WORKER_ONLY_STOP_LIMIT_MS) {
      stopping = true;
      wake?.();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finished = Promise.all([done, recovering, retrying]).then(() => "drained" as const);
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
