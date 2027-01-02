/**
 * layoverLegacyReplayAdapter — stored-row replay for a Layover engine that was
 * written before `replayStoredComputations` existed (2026-10-14).
 *
 * OFFLINE TOOLING ONLY. Reached from `runLayoverEngineFacts`, one engine tree
 * per process; no route, job or service imports it.
 *
 * WHAT IT DOES NOT DO. It holds no arithmetic, no default and no historical
 * rule. The decision is made by the OLD engine's own `certifyFeasibility`, from
 * the stored inputs exactly as recorded (the decision instant is one of them),
 * and serialized by that engine's own ledger. This file supplies only what those
 * trees lack: the comparison of that result with the stored columns, which is
 * the native comparator's (services/airport/layoverReplay.ts), column by column.
 * An input the old engine needs and the row lacks is a refusal, never a default.
 *
 * DELIBERATELY IMPORTS NO ENGINE MODULE (types only): a value import would load
 * this tree's engine beside the one under replay.
 */
import type { ReplayRefusalReason, ReplayResult, ReplaySummary, StoredComputationRow } from "../../airport/layoverReplay.js";

/** What an engine tree must export for its rows to be replayed as written. */
export interface LegacyEngine {
  engineVersion: string;
  feasibilityVersion: string;
  certifyFeasibility(inputs: any): any;
  feasibilityInputHash(inputs: any): string;
  decisionRecordFor(sessionId: string, record: any): { rulesApplied: string[] };
  snapshotIdFor(sessionId: string, inputHash: string): string;
}

type Module = Record<string, unknown> | null;

/**
 * The engine a tree's own modules make, or null when a part is missing. A tree
 * without a ledger cannot say which rules it applied or which snapshot it wrote,
 * so it is not adapted: borrowing this tree's ledger would be reconstruction.
 */
export function legacyEngine(safety: Module, feasibility: Module, ledger: Module): LegacyEngine | null {
  const engine = {
    engineVersion: safety?.["LAYOVER_ENGINE_VERSION"],
    feasibilityVersion: feasibility?.["LAYOVER_FEASIBILITY_VERSION"],
    certifyFeasibility: feasibility?.["certifyFeasibility"],
    feasibilityInputHash: feasibility?.["feasibilityInputHash"],
    decisionRecordFor: ledger?.["decisionRecordFor"],
    snapshotIdFor: ledger?.["snapshotIdFor"],
  };
  const { engineVersion, feasibilityVersion, ...functions } = engine;
  if (typeof engineVersion !== "string" || typeof feasibilityVersion !== "string") return null;
  return Object.values(functions).every((f) => typeof f === "function") ? engine as LegacyEngine : null;
}

/**
 * An instant as microseconds since the epoch, so two `timestamptz` spellings
 * that differ below a millisecond still order the way PostgreSQL orders them.
 */
export function instantMicros(text: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(text.trim());
  if (!m) return null;
  // Validate the written wall clock before applying its offset. Date.parse
  // silently rolls an impossible date or 24:00 into the following day.
  const wall = `${m[1]}T${m[2]}`;
  const local = new Date(`${wall}Z`);
  if (!Number.isFinite(local.getTime()) || local.toISOString().slice(0, 19) !== wall) return null;
  let zone = m[4]!;
  if (zone !== "Z" && /^[+-]\d{2}$/.test(zone)) zone += ":00";
  const whole = Date.parse(`${m[1]}T${m[2]}${zone === "Z" ? "Z" : zone.replace(/^([+-]\d{2})(\d{2})$/, "$1:$2")}`);
  if (!Number.isFinite(whole)) return null;
  const micros = whole * 1000 + Number((m[3] ?? "").padEnd(6, "0"));
  return Number.isSafeInteger(micros) ? micros : null;
}

// Released engines emit millisecond instants and atomic codes. Validate these
// invariants before trusting historical comparators that truncate or join values.
const validCodes = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every(x => typeof x === "string" && x.trim() !== "" && !x.includes("|"));

export function invalidReplayFields(row: StoredComputationRow): string[] {
  const fields: string[] = [];
  for (const key of ["computed_at", "cutoff_at", "hard_return_time"] as const) {
    const value = row[key];
    const micros = typeof value === "string" ? instantMicros(value) : null;
    if (micros === null || micros % 1000 !== 0) fields.push(key);
  }
  if (!validCodes(row.reason_codes)) fields.push("reason_codes");
  const rules = row.rules_applied;
  if (!validCodes(rules) || !rules.length || new Set(rules).size !== rules.length) fields.push("rules_applied");
  return fields;
}

export function strictReplayResult(row: StoredComputationRow, result: ReplayResult): ReplayResult {
  if (result.status !== "match") return result;
  const fields = invalidReplayFields(row);
  return fields.length ? { ...result, status: "mismatch", mismatchedFields: fields } : result;
}

export function strictNativeReplay(rows: readonly StoredComputationRow[], summary: ReplaySummary): ReplaySummary {
  let changed = 0;
  const results = summary.results.map((r, i) => {
    const checked = strictReplayResult(rows[i]!, r);
    if (checked !== r) changed++;
    return checked;
  });
  if (!changed) return summary;
  const mismatched = summary.mismatched + changed;
  return { ...summary, results, matched: summary.matched - changed, mismatched, mismatchRate: mismatched / summary.replayed };
}

const sameInstant = (stored: unknown, ms: number): boolean =>
  typeof stored === "string" && instantMicros(stored) === ms * 1000;

/** Key-order-insensitive JSON equality, for a JSONB column against a fresh object. */
function sameJson(a: unknown, b: unknown): boolean {
  const canon = (v: unknown): unknown => {
    if (v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(canon);
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => [k, canon(o[k])]));
  };
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

/** Same order and same refusals as the native replay: versions first, before anything is computed. */
function refusalOf(engine: LegacyEngine, row: StoredComputationRow): ReplayRefusalReason | null {
  const inputs = row.inputs as { engineVersion?: unknown; feasibilityVersion?: unknown } | null;
  const usable = inputs !== null && typeof inputs === "object" && !Array.isArray(inputs);
  if (row.engine_version !== engine.engineVersion || (usable && inputs.engineVersion !== engine.engineVersion)) return "ENGINE_VERSION_CHANGED";
  if (row.feasibility_version !== engine.feasibilityVersion || (usable && inputs.feasibilityVersion !== engine.feasibilityVersion)) return "RECORD_SHAPE_CHANGED";
  return usable ? null : "INPUTS_UNUSABLE";
}

export function adaptedReplayOne(engine: LegacyEngine, row: StoredComputationRow): ReplayResult {
  const base = {
    sessionId: row.session_id,
    snapshotId: row.snapshot_id ?? engine.snapshotIdFor(row.session_id, row.input_hash),
    mismatchedFields: [] as string[], rulesAdded: [] as string[], rulesRemoved: [] as string[],
  };
  const refused = (refusal: ReplayRefusalReason): ReplayResult => ({ ...base, status: "refused", refusal });
  const refusal = refusalOf(engine, row);
  if (refusal) return refused(refusal);

  let replay: any;
  let rulesNow: string[];
  try {
    replay = engine.certifyFeasibility(row.inputs);
    if (!Number.isFinite(replay.deadline.hardReturnTime.getTime())) return refused("INPUTS_UNUSABLE");
    rulesNow = engine.decisionRecordFor(row.session_id, replay).rulesApplied;
  } catch {
    return refused("INPUTS_UNUSABLE");
  }

  const hash = engine.feasibilityInputHash(row.inputs);
  const agrees: Record<string, boolean> = {
    input_hash: row.input_hash === hash,
    snapshot_id: row.snapshot_id == null || row.snapshot_id === engine.snapshotIdFor(row.session_id, hash),
    computed_at: sameInstant(row.computed_at, Date.parse(replay.computedAt)),
    verdict: row.verdict === replay.verdict,
    confidence: row.confidence === replay.confidence,
    buffer_percentile: row.buffer_percentile === replay.inputs.bufferPercentile,
    cutoff_at: sameInstant(row.cutoff_at, replay.deadline.cutoffMs),
    hard_return_time: sameInstant(row.hard_return_time, replay.deadline.hardReturnTime.getTime()),
    total_buffer_min: row.total_buffer_min === replay.deadline.breakdown.totalBuffer,
    usable_minutes: row.usable_minutes === replay.envelope.usableMinutes,
    breakdown: sameJson(row.breakdown, replay.deadline.breakdown),
    reason_codes: validCodes(row.reason_codes) && row.reason_codes.length === replay.reasonCodes.length
      && row.reason_codes.every((code, i) => code === replay.reasonCodes[i]),
  };
  let rulesAdded: string[] = [], rulesRemoved: string[] = [];
  if (row.rules_applied != null) {
    const stored = new Set(Array.isArray(row.rules_applied) ? row.rules_applied : []), now = new Set(rulesNow);
    rulesAdded = [...now].filter((r) => !stored.has(r)).sort();
    rulesRemoved = [...stored].filter((r) => !now.has(r)).sort();
    agrees["rules_applied"] = Array.isArray(row.rules_applied) && rulesAdded.length === 0 && rulesRemoved.length === 0;
  }
  for (const field of invalidReplayFields(row)) agrees[field] = false;
  const mismatchedFields = Object.keys(agrees).filter((k) => !agrees[k]);
  return { ...base, status: mismatchedFields.length === 0 ? "match" : "mismatch", refusal: null, mismatchedFields, rulesAdded, rulesRemoved };
}

/** The native summary's shape and rule: a refusal is never in the denominator. */
export function adaptedReplay(engine: LegacyEngine, rows: readonly StoredComputationRow[]): ReplaySummary {
  const results = rows.map((row) => adaptedReplayOne(engine, row));
  const count = (status: ReplayResult["status"]) => results.filter((r) => r.status === status).length;
  const refusalsByReason: Record<ReplayRefusalReason, number> = { ENGINE_VERSION_CHANGED: 0, RECORD_SHAPE_CHANGED: 0, INPUTS_UNUSABLE: 0 };
  for (const r of results) if (r.refusal) refusalsByReason[r.refusal] += 1;
  const matched = count("match"), mismatched = count("mismatch"), replayed = matched + mismatched;
  return { read: rows.length, replayed, matched, mismatched, refused: count("refused"), refusalsByReason, mismatchRate: replayed === 0 ? 0 : mismatched / replayed, results };
}
