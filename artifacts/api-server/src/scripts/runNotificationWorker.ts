/**
 * Entry point for worker-only mode (owner decision B): `pnpm run notification:worker`.
 * No port is opened and no scheduler is started. See lib/notificationWorkerOnly.ts.
 *
 *   NOTIFICATION_WORKER_EXIT_WHEN_EMPTY=true   end by itself once nothing is waiting
 *                                              (draining before a rollback or a cutover).
 *                                              "true" or "false"; any other value refuses the start
 *   SIGTERM / SIGINT / SIGHUP                  no further pass, claim or send; wait for the sends
 *                                              in flight. A second signal changes nothing.
 *   NOTIFICATION_WORKER_STOP_LIMIT_MS          how long a stop waits (default 25000, at most 300000)
 *
 * It refuses to start (exit 1) when the deployment environment guard refuses, when the
 * database is not configured, and when the connected database has no receipt for migration
 * 4362 or 4387 or the receipts cannot be read (owner decision A: no worker runs against a
 * database behind that boundary).
 *
 * The last line on stdout says how it ended and what is left. Exit codes:
 *   0  nothing is waiting. Only together with `"emptied": true` (NOTIFICATION_WORKER_EXIT_WHEN_EMPTY)
 *      is that the answer a rollback may rely on; after a signal it is one read at one moment.
 *   1  a pass outlasted the stop limit, or the worker could not start.
 *   2  nothing is waiting, but started first dispatches were never confirmed and need reconciliation.
 *   3  stopped by a signal while something was still waiting (an alarm still owed for a lost
 *      safety push counts as waiting), or what is waiting could not be read.
 */
import "../lib/deploymentEnvironmentGuard.js"; // First, as in index.ts: a process the guard refuses exits before anything else is loaded.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Sentry } from "../lib/sentry.js";
import { logger } from "../lib/logger.js";
import { getServiceClient } from "../lib/supabase.js";
import { type WorkerBacklog, startNotificationWorkerOnly, workerStopLimitMs } from "../lib/notificationWorkerOnly.js";

export const WORKER_EXIT = { nothingWaiting: 0, failed: 1, startedUnconfirmed: 2, stoppedBeforeEmpty: 3 } as const;
const STOP_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
/** The read for the last line must not keep a stopped process alive. */
const LAST_READ_LIMIT_MS = 5_000;

/**
 * The service client refuses a request to an object of migration 4362 or 4387 itself when the
 * connected database has no matching receipt (lib/capability/v2SchemaCapability.ts). Asked once
 * at the start, so that the worker says so and ends, and does not run on with every pass refused.
 */
export async function workerSchemaRefusal(db: SupabaseClient): Promise<"worker_schema_missing" | "worker_schema_unreadable" | null> {
  const thrown = { error: { code: "THROWN" } };
  const answers: Array<{ error: { code?: string } | null }> = await Promise.all([
    Promise.resolve(db.from("notification_dispatch_pending").select("notification_id").limit(1)).then((r) => r, () => thrown),
    Promise.resolve(db.from("push_retry_queue").select("claim_nonce").limit(1)).then((r) => r, () => thrown),
  ]);
  if (answers.some((a) => a.error?.code === "SCHEMA_MISSING")) return "worker_schema_missing";
  if (answers.some((a) => a.error)) return "worker_schema_unreadable";
  return null;
}

/** NOTIFICATION_WORKER_EXIT_WHEN_EMPTY as written: not set or empty is false; "true" and "false" in any letter case, spaces around them allowed; anything else cannot be read. */
export function workerDrainSetting(value: string | undefined): boolean | "unreadable" {
  const v = (value ?? "").trim().toLowerCase();
  return v === "" || v === "false" ? false : v === "true" ? true : "unreadable";
}

const say = (stream: NodeJS.WriteStream, line: Record<string, unknown>): void => { stream.write(JSON.stringify(line) + "\n"); };

export async function runNotificationWorker(): Promise<number> {
  const db = getServiceClient();
  if (!db) {
    say(process.stderr, { state: "degraded", errorCode: "worker_database_unconfigured" });
    return WORKER_EXIT.failed;
  }
  const refusal = await workerSchemaRefusal(db);
  if (refusal) {
    say(process.stderr, { state: "refused", errorCode: refusal, message: refusal === "worker_schema_missing"
      ? "The connected database has no matching receipt for migration 4362 or 4387. The notification worker does not run against it."
      : "The migration receipts of the connected database could not be read. The notification worker does not start without them." });
    return WORKER_EXIT.failed;
  }
  // Review of 2026-12-19 (low): only the exact value "true" switched the drain on. An operator who
  // set "1" for a rollback drain got an endless worker and nothing said so. Any value that is
  // set and is neither "true" nor "false" now refuses the start.
  const drainSetting = workerDrainSetting(process.env.NOTIFICATION_WORKER_EXIT_WHEN_EMPTY);
  if (drainSetting === "unreadable") {
    say(process.stderr, { state: "refused", errorCode: "worker_drain_setting_unreadable",
      message: 'NOTIFICATION_WORKER_EXIT_WHEN_EMPTY must be "true" or "false" (or not set). The notification worker does not guess which was meant.' });
    return WORKER_EXIT.failed;
  }
  const exitWhenEmpty = drainSetting;
  const stopLimitMs = workerStopLimitMs(process.env.NOTIFICATION_WORKER_STOP_LIMIT_MS);
  const worker = startNotificationWorkerOnly({ db: () => getServiceClient(), exitWhenEmpty });

  let signal: string | null = null;
  let onStop: (result: Promise<"drained" | "unfinished">) => void = () => {};
  const stopped = new Promise<"drained" | "unfinished">((done) => { onStop = done; });
  // The handlers stay for the life of the process: `once` would hand the second signal of a
  // kind back to the default action, which ends the process in the middle of a send. One
  // Ctrl-C through `pnpm run` arrives twice.
  for (const name of STOP_SIGNALS) {
    process.on(name, () => {
      if (signal) { say(process.stderr, { state: "stopping", signal: name, ignored: "a stop is already in progress" }); return; }
      signal = name;
      say(process.stderr, { state: "stopping", signal: name, stopLimitMs });
      onStop(worker.stop(stopLimitMs));
    });
  }

  // A supervisor can signal immediately after reading this line.
  say(process.stdout, { state: "started", exitWhenEmpty, stopLimitMs });

  // Once a signal has arrived only stop() decides: it waits for the sends in flight and holds
  // the limit. Without one, the loop ended by itself (exitWhenEmpty).
  const ended = await Promise.race([worker.done, stopped]);
  const pass = signal ? await stopped : "drained";
  const emptied = ended === "emptied";
  let left: WorkerBacklog | null = worker.lastBacklog();
  if (!emptied) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    left = await Promise.race([
      worker.whatIsLeft().catch(() => null),
      new Promise<null>((done) => { timer = setTimeout(() => done(null), LAST_READ_LIMIT_MS); }),
    ]);
    clearTimeout(timer);
  }
  const code = pass !== "drained" ? WORKER_EXIT.failed
    : !left || left.unstarted > 0 || left.retries > 0 || (left.alarmsOwed ?? 0) > 0 ? WORKER_EXIT.stoppedBeforeEmpty
    : left.startedUnconfirmed > 0 ? WORKER_EXIT.startedUnconfirmed
    : WORKER_EXIT.nothingWaiting;
  say(process.stdout, { state: "ended", pass, emptied, ...(signal ? { signal } : {}), left: left ?? "unreadable",
    ...(emptied ? { startedUnconfirmed: left?.startedUnconfirmed ?? 0 } : {}), exitCode: code });
  return code;
}

/** True when this file is the program that was started, also through a symbolic link. */
function startedAsProgram(): boolean {
  if (!process.argv[1]) return false;
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1])); }
  catch { return false; }
}

if (startedAsProgram()) {
  // As in index.ts: a rejected promise nobody awaited would otherwise end the process in the
  // middle of a send (Node's default since 15).
  process.on("unhandledRejection", (reason) => {
    logger.error({ err: reason }, "worker-only: unhandled promise rejection; the worker goes on");
    Sentry.captureException(reason);
  });
  runNotificationWorker().then((code) => process.exit(code), () => {
    say(process.stderr, { state: "degraded", errorCode: "worker_startup_failed" });
    process.exit(WORKER_EXIT.failed);
  });
}
