/**
 * Entry point for worker-only mode (owner decision B): `pnpm run notification:worker`.
 * No port is opened and no scheduler is started. See lib/notificationWorkerOnly.ts.
 *
 *   NOTIFICATION_WORKER_EXIT_WHEN_EMPTY=true   end with exit code 0 once nothing is waiting
 *                                              (draining before a rollback or a cutover)
 *   SIGTERM / SIGINT                           start no further pass, wait for the one in
 *                                              flight; exit 0 when it ended, 1 when it did not
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getServiceClient } from "../lib/supabase.js";
import { startNotificationWorkerOnly } from "../lib/notificationWorkerOnly.js";

export async function runNotificationWorker(): Promise<number> {
  if (!getServiceClient()) {
    process.stderr.write(JSON.stringify({ state: "degraded", errorCode: "worker_database_unconfigured" }) + "\n");
    return 1;
  }
  const worker = startNotificationWorkerOnly({
    db: () => getServiceClient(),
    exitWhenEmpty: process.env.NOTIFICATION_WORKER_EXIT_WHEN_EMPTY === "true",
  });
  let stop: () => void = () => {};
  const stopped = new Promise<"drained" | "unfinished">((resolve) => { stop = () => resolve(worker.stop()); });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    // A pass that outlasts the stop limit never ends `done`, so the stop result is raced with it.
    const result = await Promise.race([worker.done.then(() => "drained" as const), stopped]);
    process.stdout.write(JSON.stringify({ state: "ended", pass: result }) + "\n");
    return result === "drained" ? 0 : 1;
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
