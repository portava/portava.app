/**
 * Entry point for worker-only mode (owner decision B): `pnpm run notification:worker`.
 * No port is opened and no scheduler is started. See lib/notificationWorkerOnly.ts.
 *
 *   NOTIFICATION_WORKER_EXIT_WHEN_EMPTY=true   end with exit code 0 once nothing is waiting
 *                                              (draining before a rollback or a cutover)
 *   SIGTERM / SIGINT                           start no further pass, wait for the one in
 *                                              flight; exit 0 when it ended, 1 when it did not
 *   NOTIFICATION_WORKER_STOP_LIMIT_MS          how long a stop waits (default 25000)
 *
 * Exit codes: 0 ended with no pass in flight; 1 a pass outlasted the stop limit, or the worker
 * could not start; 2 ended empty, but started first dispatches were never confirmed and need
 * reconciliation. 0 after NOTIFICATION_WORKER_EXIT_WHEN_EMPTY is the only "nothing left" answer.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getServiceClient } from "../lib/supabase.js";
import { WORKER_ONLY_STOP_LIMIT_MS, startNotificationWorkerOnly } from "../lib/notificationWorkerOnly.js";

export async function runNotificationWorker(): Promise<number> {
  if (!getServiceClient()) {
    process.stderr.write(JSON.stringify({ state: "degraded", errorCode: "worker_database_unconfigured" }) + "\n");
    return 1;
  }
  const worker = startNotificationWorkerOnly({
    db: () => getServiceClient(),
    exitWhenEmpty: process.env.NOTIFICATION_WORKER_EXIT_WHEN_EMPTY === "true",
  });
  const limit = Number(process.env.NOTIFICATION_WORKER_STOP_LIMIT_MS);
  let stop: () => void = () => {};
  let signalled = false;
  const stopped = new Promise<"drained" | "unfinished">((resolve) => {
    stop = () => { signalled = true; resolve(worker.stop(Number.isFinite(limit) && limit > 0 ? limit : WORKER_ONLY_STOP_LIMIT_MS)); };
  });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    // Once a signal has arrived only stop() decides: it waits for the first dispatch still
    // sending and holds the limit. Without one, the loop ended by itself (exitWhenEmpty).
    const ended = await Promise.race([worker.done, stopped]);
    const result = signalled ? await stopped : "drained";
    const left = worker.lastBacklog();
    const unconfirmed = ended === "emptied" ? left?.startedUnconfirmed ?? 0 : 0;
    process.stdout.write(JSON.stringify({ state: "ended", pass: result, ...(ended === "emptied" ? { emptied: true, startedUnconfirmed: unconfirmed } : {}) }) + "\n");
    return result !== "drained" ? 1 : unconfirmed > 0 ? 2 : 0;
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runNotificationWorker().then((code) => process.exit(code), () => {
    process.stderr.write(JSON.stringify({ state: "degraded", errorCode: "worker_startup_failed" }) + "\n");
    process.exit(1);
  });
}
