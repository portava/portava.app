/**
 * Delete expired ranking diagnostics regardless of incident or experiment state.
 * The migration supplies a dedicated seven-day purge; before it is installed a
 * verified absence is reported separately. An API failure never authorizes the legacy purge.
 */
import { getServiceClient, isServiceClientReady } from "./supabase.js";
import { logger } from "./logger.js";

export const JOB_KEY = "rankingDebugSamplePurge";

export const PURGE_RPC = "purge_ranking_incident_samples";

/** Reads expire at seven days even while the physical cleanup is unavailable. */
export const PURGE_INTERVAL_MS = 60 * 1_000;

/** Let the process finish booting before the first pass. */
export const PURGE_STARTUP_DELAY_MS = 1_000;

export type DebugSamplePurgeOutcome = "purged" | "not_deployed" | "failed";

export interface DebugSamplePurgeStatus {
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  consecutiveFailures: number;
  lastOutcome: DebugSamplePurgeOutcome | null;
  lastDeleted: number | null;
  lastFailure: string | null;
}

const _status: DebugSamplePurgeStatus = {
  lastAttemptAt: null, lastSuccessAt: null, consecutiveFailures: 0, lastOutcome: null, lastDeleted: null, lastFailure: null,
};

export function getDebugSamplePurgeStatus(): Readonly<DebugSamplePurgeStatus> {
  return { ..._status };
}

/** Test seam. */
export function _resetDebugSamplePurgeStatus(): void {
  Object.assign(_status, { lastAttemptAt: null, lastSuccessAt: null, consecutiveFailures: 0, lastOutcome: null, lastDeleted: null, lastFailure: null });
}

let _testClient: any | null = null;
/** Inject a client for the timer-driven path in tests; pass null to restore. */
export function _setTestClient(sc: any | null): void { _testClient = sc; }

function resolveClient(db?: any): any | null {
  if (db !== undefined) return db;
  if (_testClient) return _testClient;
  return isServiceClientReady ? getServiceClient() : null;
}

/** The health detail line for this job. */
export function debugSamplePurgeHealthDetail(s: Readonly<DebugSamplePurgeStatus>): string | undefined {
  switch (s.lastOutcome) {
    case null: return undefined;
    case "not_deployed": return "incident cleanup is not deployed; no rows deleted";
    case "purged": return `last pass: deleted ${s.lastDeleted ?? 0} sample(s) older than the purge's 7 days`;
    case "failed": return `last pass FAILED: ${s.lastFailure ?? "unknown"}`;
  }
}

/** One tick. Never throws. */
export async function runDebugSamplePurgeTick(db?: any, now: Date = new Date()): Promise<Readonly<DebugSamplePurgeStatus>> {
  const client = resolveClient(db);
  const attemptAt = now.toISOString();
  _status.lastAttemptAt = attemptAt;
  let outcome: DebugSamplePurgeOutcome;
  let deleted: number | null = null;
  let failure: string | null = null;

  if (!client) {
    outcome = "failed"; failure = "no service client";
  } else {
    try {
      const { data, error } = await client.rpc(PURGE_RPC);
      const count = typeof data === "string" && /^\d+$/.test(data) ? Number(data) : data;
      if (error) {
        outcome = "failed"; failure = `${PURGE_RPC}: ${error.code ?? "database error"}`;
        // A missing RPC on a fresh pre-4033 installation is different from a
        // broken retention worker. Never consult the capture switch to skip a purge.
        const missing = error.code === "PGRST202" ||
          (error.code === "42883" && String(error.message).includes(PURGE_RPC));
        if (missing && !_status.lastSuccessAt) {
          const marker = await client.from("feature_flags").select("flag")
            .eq("flag", "ranking_debug_incident_capture_enabled").maybeSingle();
          if (!marker.error && marker.data === null) {
            outcome = "not_deployed"; failure = null;
          }
        }
      } else if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
        outcome = "failed"; failure = `${PURGE_RPC} returned an invalid count`;
      } else {
        outcome = "purged"; deleted = count;
      }
    } catch {
      outcome = "failed"; failure = `${PURGE_RPC} unavailable`;
    }
  }

  _status.lastOutcome = outcome;
  _status.lastDeleted = deleted;
  _status.lastFailure = failure;
  if (outcome === "failed") _status.consecutiveFailures += 1;
  else {
    _status.consecutiveFailures = 0;
    if (outcome === "purged") _status.lastSuccessAt = attemptAt;
  }

  if (client) {
    const row: Record<string, unknown> = { job: JOB_KEY, last_run_at: attemptAt };
    if (outcome === "purged") row["last_success_at"] = attemptAt;
    try {
      const { error } = await client.from("job_health").upsert(row, { onConflict: "job" });
      if (error) logger.warn({ job: JOB_KEY, err: error }, "rankingDebugSamplePurge: could not persist job health");
    } catch (err) {
      logger.warn({ job: JOB_KEY, err }, "rankingDebugSamplePurge: could not persist job health");
    }
  }
  if (outcome === "failed") logger.error({ job: JOB_KEY, failure, consecutiveFailures: _status.consecutiveFailures }, "rankingDebugSamplePurge: pass did NOT succeed");
  else if (outcome === "purged") logger.info({ job: JOB_KEY, deleted }, "rankingDebugSamplePurge: pass complete");
  return getDebugSamplePurgeStatus();
}

let _timer: ReturnType<typeof setInterval> | null = null;
let _startup: ReturnType<typeof setTimeout> | null = null;

/** Start the retention scheduler. Idempotent. */
export function startRankingDebugSamplePurgeScheduler(): void {
  if (_timer || _startup) return;
  _startup = setTimeout(() => {
    _startup = null;
    void runDebugSamplePurgeTick();
    _timer = setInterval(() => void runDebugSamplePurgeTick(), PURGE_INTERVAL_MS);
    if (typeof _timer.unref === "function") _timer.unref();
  }, PURGE_STARTUP_DELAY_MS);
  if (typeof _startup.unref === "function") _startup.unref();
}

/** Stop the scheduler. For tests and a clean shutdown. */
export function stopRankingDebugSamplePurgeScheduler(): void {
  if (_startup) { clearTimeout(_startup); _startup = null; }
  if (_timer) { clearInterval(_timer); _timer = null; }
}
