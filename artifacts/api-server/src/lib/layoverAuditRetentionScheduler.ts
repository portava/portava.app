/**
 * layoverAuditRetentionScheduler — the "then delete it" half of OD-MAP-4 for
 * the layover decision ledger (census-layover L163; lead ruling 2026-10-07).
 *
 * OD-MAP-4 (docs/ops/owner-decisions-20261004.md): "Keep a pseudonymized,
 * access-restricted audit record for up to 12 months, then delete it, unless a
 * specific local legal obligation requires a different period."
 *
 * Account deletion (services/accountDeletion/AccountDeletionService.ts,
 * `pseudonymise_layover_events`) turns a departed traveller's layover_events
 * into pseudonymised rows with a `retain_until` 365 days out; migration 3621's
 * CHECK forbids a `retain_until` past 12 months. A retention promise nothing
 * keeps is not retention, so this sweep deletes every pseudonymised row whose
 * `retain_until` has passed. Named rows (pseudonymised_at IS NULL) are never
 * touched: the read filters on `pseudonymised_at IS NOT NULL`.
 *
 * Shaped as lib/layoverCrewExpiryScheduler.ts is, for the same reasons: the
 * clock is an argument (`opts.now`), the result is four-way rather than a
 * count, a read failure is never "nothing due", and the schema is the gate —
 * where 3621 is not applied the probe fails and nothing is attempted. No flag:
 * the rows it deletes are past the retention the owner set, and a flag would
 * only be a way to keep them longer.
 *
 * PR-R-L163a (lead ruling, 2026-10-07) adds a FIRST phase to the same tick:
 * lib/layoverEventPseudonymisation.ts pseudonymises the named events of every
 * session that departed more than 30 days ago, behind its own flag
 * (`layover_events_post_session_pseudonymisation_enabled`, seeded FALSE by 3622)
 * and with its own dead letters. It is one OD-MAP-4 job: name off at +30 days,
 * row gone at +12 months. The phase cannot stop the delete sweep: it never
 * throws into it, and a failure in either counts against the job.
 *
 * Loop: a generation counter (PR #652's pattern) — start() takes one, stop()
 * bumps it, and a pass re-arms only if its own generation is still current, so a
 * stop()/start() while a pass is in flight leaves exactly one loop.
 */
import { logger } from "./logger.js";
import { getServiceClient } from "./supabase.js";
import { runLayoverPostSessionPseudonymisation, type LayoverPostSessionResult } from "./layoverEventPseudonymisation.js"; import { runSnapshotCompactionSweep, type CompactionSweepResult } from "../services/layover/LayoverDecisionService.js"; // census L261 phase (3624, seeded FALSE)


/** Hourly when caught up; overdue evidence or a failed pass retries promptly. */
export const LAYOVER_AUDIT_RETENTION_INTERVAL_MS = 60 * 60_000;
export const LAYOVER_AUDIT_RETENTION_BATCH_SIZE = 500;
const STARTUP_DELAY_MS = 90_000;
import { apiShutdown } from "./apiShutdown.js";
export type LayoverAuditRetentionOutcome = "swept" | "idle" | "refused" | "failed";
export interface LayoverAuditRetentionResult {
  outcome: LayoverAuditRetentionOutcome;
  reason: "no_client" | "schema_absent" | "probe_failed" | "read_failed" | "delete_failed" | "service_audit_failed" | "retention_backlog" | null;
  deleted: number;
  complete: boolean;
}

/**
 * 3621 applied here? Only the database saying the COLUMN is missing (42703 from
 * Postgres, PGRST204 from PostgREST's schema cache) is "absent". Any other
 * error, or a throw, is "error": a probe that could not reach the table has not
 * learned that the schema is old, and reading it as absent would report a
 * broken connection as a sweep with nothing to do.
 */
async function auditColumnsProbe(db: any): Promise<"present" | "absent" | "error"> {
  try {
    const { error } = await db.from("layover_events").select("retain_until", { head: true }).limit(1);
    if (!error) return "present";
    const code = String((error as { code?: unknown }).code ?? "");
    return code === "42703" || code === "PGRST204" ? "absent" : "error";
  } catch {
    return "error";
  }
}

/** One sweep, deterministic in its instant: `opts.now` IS the cutoff. */
async function runLayoverAuditRetentionSweepImpl(
  opts: { client?: any; now: Date; batchSize?: number },
): Promise<LayoverAuditRetentionResult> {
  const db = auditedLayoverClient("client" in opts && opts.client !== undefined ? opts.client : getServiceClient());
  if (!db) return { outcome: "refused", reason: "no_client", deleted: 0, complete: false };
  const probe = await auditColumnsProbe(db);
  if (probe === "absent") return { outcome: "refused", reason: "schema_absent", deleted: 0, complete: false };
  if (probe === "error") return { outcome: "failed", reason: "probe_failed", deleted: 0, complete: false };

  const limit = opts.batchSize ?? LAYOVER_AUDIT_RETENTION_BATCH_SIZE;
  const read = await db
    .from("layover_events")
    .select("id")
    .not("pseudonymised_at", "is", null)
    .lt("retain_until", opts.now.toISOString())
    .order("retain_until", { ascending: true })
    .limit(limit);
  if (read?.error) {
    logger.warn({ err: read.error }, "layover audit retention sweep could not read due rows — 0 deleted is not a measurement here");
    return { outcome: "failed", reason: "read_failed", deleted: 0, complete: false };
  }
  const ids = ((read?.data ?? []) as Array<{ id: unknown }>)
    .map((r) => r.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (ids.length === 0) return { outcome: "idle", reason: null, deleted: 0, complete: true };

  // Deleted by id AND still pseudonymised: a row cannot be re-identified, but
  // the second filter keeps this statement from ever reaching a named row.
  const del = await db.from("layover_events").delete().in("id", ids).not("pseudonymised_at", "is", null);
  if (del?.error) {
    logger.warn({ err: del.error, due: ids.length }, "layover audit retention sweep could not delete due rows — they outlive OD-MAP-4's 12 months");
    return { outcome: "failed", reason: "delete_failed", deleted: 0, complete: false };
  }
  const confirmed = Array.isArray(del?.data) ? del.data.length : ids.length;
  logger.info({ deleted: confirmed, complete: ids.length < limit }, "layover audit retention sweep deleted expired pseudonymised events");
  return { outcome: "swept", reason: null, deleted: confirmed, complete: ids.length < limit };
}

/**
 * What GET /healthz/schedulers reads (job "layoverAuditRetention"). A retention
 * job that silently stopped would keep pseudonymised rows past OD-MAP-4's 12
 * months with nothing to say so, so this sweep is one of the REPORTED jobs, not
 * one of the invisible ones (lib/schedulerCoverage.ts).
 *   lastAttemptAt        a tick began — never evidence that it worked;
 *   lastSuccessAt        a tick swept or found nothing due;
 *   consecutiveFailures  no client, a failed read or delete, or a throw;
 *   lastOutcome/Reason   the four-way result. `refused`/`schema_absent` (3621
 *                        not applied) is neither a success nor a failure:
 *                        without 3621 deletion erases the events outright, so
 *                        there is nothing for this sweep to keep honest.
 */
export interface LayoverAuditRetentionStatus {
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  consecutiveFailures: number;
  lastOutcome: LayoverAuditRetentionOutcome | null;
  lastReason: LayoverAuditRetentionResult["reason"];
  lastDeleted: number;
  /** PR-R-L163a's phase on the last tick: null before the first tick, or when there was no client to run it with. */
  lastPostSession: LayoverPostSessionResult | null; lastServiceAudit: Awaited<ReturnType<typeof expireLayoverServiceAudit>> | null;
}

const _status: LayoverAuditRetentionStatus = {
  lastAttemptAt: null, lastSuccessAt: null, consecutiveFailures: 0, lastOutcome: null, lastReason: null, lastDeleted: 0, lastPostSession: null, lastServiceAudit: null,
};

/** Snapshot for /healthz/schedulers. */
export function getLayoverAuditRetentionStatus(): Readonly<LayoverAuditRetentionStatus> {
  return { ..._status };
}

/** Test seam: reset module state between cases. */
export function _resetLayoverAuditRetentionStatus(): void {
  Object.assign(_status, { lastAttemptAt: null, lastSuccessAt: null, consecutiveFailures: 0, lastOutcome: null, lastReason: null, lastDeleted: 0, lastPostSession: null, lastServiceAudit: null });
}

/** One tick: reads the clock once, never rejects, keeps a failure count. */
async function runLayoverAuditRetentionTickImpl(
  opts: { client?: any; now?: Date; batchSize?: number } = {},
): Promise<LayoverAuditRetentionResult> {
  const now = opts.now ?? new Date();
  _status.lastAttemptAt = now.toISOString();
  // Phase 1 (PR-R-L163a): flag-gated post-session pseudonymisation. Throw-safe,
  // so it can never keep the delete sweep below from running.
  const db = auditedLayoverClient("client" in opts && opts.client !== undefined ? opts.client : getServiceClient());
  let post: LayoverPostSessionResult | null = null;
  if (db) {
    try {
      post = await runLayoverPostSessionPseudonymisation(db, now);
    } catch (err) {
      logger.warn({ err }, "layover post-session pseudonymisation threw");
      post = { outcome: "failed", reason: "threw", sessions: 0, events: 0, failedSessions: 0, parked: 0 };
    }
  }
  _status.lastPostSession = post; await runLayoverSnapshotCompactionPhase(db, now); // census L261: flag-gated (layover_snapshot_compaction_enabled, 3624, seeded FALSE), never throws, logs its own result and never changes this sweep's outcome
  const serviceAudit = await expireLayoverServiceAudit(db,now); _status.lastServiceAudit=serviceAudit; const postFailed = post?.outcome === "failed" || serviceAudit.outcome === "failed";
  let result: LayoverAuditRetentionResult;
  try {
    result = await runLayoverAuditRetentionSweep({ ...opts, now }); if(serviceAudit.outcome==='failed' && result.outcome!=='failed' && result.reason!=='no_client')result={...result,outcome:'failed',reason:'service_audit_failed',complete:false}; else if((serviceAudit.outcome==='expired'&&!serviceAudit.complete)||((result.outcome==='swept'||result.outcome==='idle')&&!result.complete))result={...result,outcome:'failed',reason:'retention_backlog',complete:false};
  } catch (err) {
    _status.consecutiveFailures += 1;
    _status.lastOutcome = "failed";
    _status.lastReason = null;
    _status.lastDeleted = 0;
    logger.warn({ err, consecutiveFailures: _status.consecutiveFailures }, "layover audit retention tick threw");
    return { outcome: "failed", reason: null, deleted: 0, complete: false };
  }
  _status.lastOutcome = result.outcome;
  _status.lastReason = result.reason;
  _status.lastDeleted = result.deleted;
  if (result.outcome === "failed" || result.reason === "no_client" || postFailed) {
    _status.consecutiveFailures += 1;
    const log = _status.consecutiveFailures >= 3 ? logger.error.bind(logger) : logger.warn.bind(logger);
    log({ consecutiveFailures: _status.consecutiveFailures, reason: result.reason, postSession: post?.reason ?? null }, "layover audit retention sweep failed");
  } else if (result.outcome === "swept" || result.outcome === "idle") {
    _status.consecutiveFailures = 0;
    _status.lastSuccessAt = now.toISOString();
  }
  return result;
}

let _timer: ReturnType<typeof setTimeout> | null = null; let _generation = 0; // which loop is current: a pass re-arms only if no stop() came after its own start() (PR #652's pattern)

export function startLayoverAuditRetentionScheduler(): void {
  if (_timer !== null) return;
  logger.info(
    { intervalMs: LAYOVER_AUDIT_RETENTION_INTERVAL_MS, gate: "layover_events.retain_until must exist (migration 3621)" },
    "LayoverAuditRetentionScheduler scheduled (no-op wherever migration 3621 is not applied)",
  );
  const generation = ++_generation; _timer = setTimeout(function tick() {
    apiShutdown.job(() => runLayoverAuditRetentionTick().finally(() => {
      if (_timer !== null && generation === _generation) { _timer = setTimeout(tick, _status.consecutiveFailures>0 ? LAYOVER_AUDIT_RETENTION_RETRY_MS : LAYOVER_AUDIT_RETENTION_INTERVAL_MS); _timer.unref?.(); }
    }));
  }, STARTUP_DELAY_MS);
  _timer.unref?.();
}

export function stopLayoverAuditRetentionScheduler(): void {
  _generation += 1; if (_timer !== null) {
    clearTimeout(_timer);
    _timer = null;
  }
}

// ── census-layover L261: the snapshot compaction phase, observable ──────────
//
// Appended so every cited line above holds. The compaction sweep DELETES
// (when `layover_snapshot_compaction_enabled`, 3624, is ON), so it must not be
// a job whose stopping leaves no trace (lib/schedulerCoverage.ts). It reports
// at GET /healthz/schedulers as SNAPSHOT_COMPACTION_JOB_KEY and, on every pass
// that RUNS, writes that job_health row — the attempt always, the success only
// when there was one (storyRetention's rule), so a restart cannot launder a
// pass that never succeeded.
//
// A flag-OFF pass writes NOTHING durable (one flag read a tick); the in-process
// status says "disabled" and OFF is not a failure. A failure of the job: no
// service client, a due-row page unreadable, any session whose compaction was
// refused (read or delete failure), or the sweep throwing. It never changes the
// audit-retention sweep's own outcome.

export const SNAPSHOT_COMPACTION_JOB_KEY = "layoverSnapshotCompaction";

export interface LayoverSnapshotCompactionStatus {
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  consecutiveFailures: number;
  lastResult: CompactionSweepResult | null;
  /** True when the pass had no service client to run with (counted as a failure). */
  lastNoClient: boolean;
}

const _compactionStatus: LayoverSnapshotCompactionStatus = {
  lastAttemptAt: null, lastSuccessAt: null, consecutiveFailures: 0, lastResult: null, lastNoClient: false,
};

/** Snapshot for /healthz/schedulers. */
export function getLayoverSnapshotCompactionStatus(): Readonly<LayoverSnapshotCompactionStatus> {
  return { ..._compactionStatus };
}

/** Test seam. */
export function _resetLayoverSnapshotCompactionStatus(): void {
  Object.assign(_compactionStatus, { lastAttemptAt: null, lastSuccessAt: null, consecutiveFailures: 0, lastResult: null, lastNoClient: false });
}

/** The health detail line for this job. */
export function snapshotCompactionHealthDetail(s: Readonly<LayoverSnapshotCompactionStatus>): string | undefined {
  if (s.lastNoClient) return "last pass: no service client";
  const r = s.lastResult;
  if (!r) return undefined;
  if (r.outcome === "disabled") return "last pass: disabled (layover_snapshot_compaction_enabled is OFF)";
  return `last pass: ${r.outcome}, ${r.sessions} session(s), ${r.dropped} record(s) deleted, ${r.failedSessions} session(s) refused`;
}

/** One compaction phase. Never throws. */
async function runLayoverSnapshotCompactionPhaseImpl(db: any, now: Date): Promise<Readonly<LayoverSnapshotCompactionStatus>> {
  const attemptAt = now.toISOString();
  _compactionStatus.lastAttemptAt = attemptAt;
  if (!db) {
    _compactionStatus.lastNoClient = true;
    _compactionStatus.lastResult = null;
    _compactionStatus.consecutiveFailures += 1;
    return getLayoverSnapshotCompactionStatus();
  }
  _compactionStatus.lastNoClient = false;
  const result = await runSnapshotCompactionSweep(db, now); // never throws
  _compactionStatus.lastResult = result;
  const succeeded = result.outcome !== "failed";
  if (succeeded) {
    _compactionStatus.consecutiveFailures = 0;
    _compactionStatus.lastSuccessAt = attemptAt;
  } else {
    _compactionStatus.consecutiveFailures += 1;
    logger.error({ job: SNAPSHOT_COMPACTION_JOB_KEY, ...result, consecutiveFailures: _compactionStatus.consecutiveFailures }, "layover snapshot compaction: pass did NOT succeed");
  }
  if (result.outcome !== "disabled") {
    const row: Record<string, unknown> = { job: SNAPSHOT_COMPACTION_JOB_KEY, last_run_at: attemptAt };
    if (succeeded) row["last_success_at"] = attemptAt;
    try {
      const { error } = await db.from("job_health").upsert(row, { onConflict: "job" });
      if (error) logger.warn({ job: SNAPSHOT_COMPACTION_JOB_KEY, err: error }, "layover snapshot compaction: could not persist job health");
    } catch (err) {
      logger.warn({ job: SNAPSHOT_COMPACTION_JOB_KEY, err }, "layover snapshot compaction: could not persist job health");
    }
  }
  return getLayoverSnapshotCompactionStatus();
}

import { auditedLayoverClient, withLayoverSystemAudit, expireLayoverServiceAudit } from './layoverServiceAudit.js';
export function runLayoverAuditRetentionSweep(...args: Parameters<typeof runLayoverAuditRetentionSweepImpl>): ReturnType<typeof runLayoverAuditRetentionSweepImpl> { return withLayoverSystemAudit('layover:audit-retention', () => runLayoverAuditRetentionSweepImpl(...args)); }
export function runLayoverAuditRetentionTick(...args: Parameters<typeof runLayoverAuditRetentionTickImpl>): ReturnType<typeof runLayoverAuditRetentionTickImpl> { return withLayoverSystemAudit('layover:audit-retention', () => runLayoverAuditRetentionTickImpl(...args)); }
export function runLayoverSnapshotCompactionPhase(db: any, now: Date): ReturnType<typeof runLayoverSnapshotCompactionPhaseImpl> { return withLayoverSystemAudit('layover:snapshot-compaction', () => runLayoverSnapshotCompactionPhaseImpl(auditedLayoverClient(db), now)); }
export const LAYOVER_AUDIT_RETENTION_RETRY_MS=30_000;
