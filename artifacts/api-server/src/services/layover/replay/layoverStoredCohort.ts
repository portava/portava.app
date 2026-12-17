/**
 * layoverStoredCohort — the bridge between STORED Layover decisions and the
 * replay / decision diff that already exist (census-layover L241's historical
 * half; layover-certification R-2).
 *
 * ── WHAT WAS ALREADY BUILT ──────────────────────────────────────────────────
 *   - `replayStoredComputation(s)` (services/airport/layoverReplay.ts) replays
 *     one row AS WRITTEN and refuses a row of other arithmetic;
 *   - `decisionDiffCorpus` compares two behaviours and splits later deadlines
 *     from earlier ones;
 *   - `storedComputationsInWindow` / `replaySessionDecisions` read the rows as
 *     written, bounded (5,000 / 50), refusing a failed read.
 *
 * ── WHAT WAS MISSING, AND IS ALL THIS FILE ADDS ─────────────────────────────
 *   1. a COLLECTOR that reads a whole cohort through the same storage path, page
 *      by page, and refuses anything that is not provably the whole cohort: a
 *      count that moves while it is read, a short, overflowing, reordered or
 *      repeated page, an incomplete row, an interruption, an empty scope;
 *   2. a FROZEN form of that cohort (per-row and whole-cohort sha256) that a
 *      second process, or an owner's offline export, can be verified against;
 *   3. the OWNER boundary the replay itself does not check: the row's owner is
 *      the session's owner, and the hashed inputs name the row's session;
 *   4. a FACT EXPORT from a stored input set, so two engines can be handed the
 *      identical facts with the original clock, each projecting them through
 *      its OWN `feasibilityInputs` (so neither version tag is ever rewritten),
 *      and the facts a previous input contract cannot carry are NAMED instead of
 *      silently dropped;
 *   5. a classification over `decisionDiffCorpus` that puts later deadlines and
 *      newly permissive verdicts first, beside the facts they were decided on.
 *
 * No arithmetic, no engine, no comparator of its own. Every number in a report
 * is a stored column or an engine's own output.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  decisionDiffCorpus,
  replayStoredComputation,
  type CorpusDiff,
  type ReplayResult,
  type ReplaySummary,
  type StoredComputationRow,
} from "../../airport/layoverReplay.js";
import type { DecisionRecord } from "../../airport/layoverLedger.js";
import { isMissingSchemaError } from "../../../lib/capability/schemaCapability.js";
import { canonicalJson } from "./layoverDecisionGolden.js";
import { sha256, type EngineFacts, type EngineRun } from "./layoverEngineRunFormat.js";
export { sha256, stableJson, leafPaths, droppedFacts, ENGINE_RUN_FORMAT, type EngineFacts, type EngineRun, type EngineRunRow } from "./layoverEngineRunFormat.js";

// ── the rows, as written ─────────────────────────────────────────────────────

/**
 * `LayoverDecisionStore`'s STORED_COMPUTATION_COLUMNS (the list
 * `storedComputationsInWindow` and the L191 replay read) plus `user_id`, which
 * the owner boundary needs. A test pins the first part to the store's own list.
 */
export const COHORT_COLUMNS =
  "session_id,snapshot_id,engine_version,feasibility_version,input_hash,computed_at,verdict,confidence,buffer_percentile,cutoff_at,hard_return_time,total_buffer_min,usable_minutes,breakdown,reason_codes,rules_applied,inputs,user_id";
const COLUMN_LIST = COHORT_COLUMNS.split(",");

export interface CohortRow extends StoredComputationRow {
  snapshot_id: string;
  user_id: string;
}

/** The read bound for one page. One cohort read is never a single unbounded SELECT. */
export const COHORT_MAX_PAGE_SIZE = 1000;

export interface CohortScope {
  /** `[fromIso, toIso)` on `computed_at`, the instant each decision was FOR. */
  fromIso: string;
  toIso: string;
  /** Optional: only these sessions (the synthetic cohort's own). */
  sessionIds?: readonly string[];
}

export interface CohortCursor { computedAt: string; snapshotId: string }

export const COHORT_COLLECT_REFUSALS = [
  "invalid_scope",
  "storage_unavailable",
  "read_failed",
  "empty_cohort",
  "row_incomplete",
  "order_violation",
  "duplicate_identity",
  "page_overflow",
  "short_page",
  "count_drift",
  "page_budget_exhausted",
  "expected_count_mismatch",
  "interrupted",
] as const;
export type CohortCollectRefusal = (typeof COHORT_COLLECT_REFUSALS)[number];

export type CohortCollection =
  | { ok: true; rows: CohortRow[]; pages: number; total: number; scope: CohortScope; pageSize: number }
  | {
      ok: false;
      reason: CohortCollectRefusal;
      /** Says what was seen and where, so the operator knows what to look at. */
      detail: string;
      pages: number;
      collected: number;
      total: number | null;
      /** The last row accepted before the refusal; `null` before the first page. */
      cursor: CohortCursor | null;
    };

export interface CohortCollectOptions {
  pageSize: number;
  /** A collection that needs more pages than this is refused, never cut short. */
  maxPages?: number;
  /** The row count frozen before collection. A different count is refused. */
  expectedRows?: number;
  /** Test and operator seam: called before every page; a throw is an interruption. */
  beforePage?: (page: number, cursor: CohortCursor | null) => void | Promise<void>;
  signal?: AbortSignal;
}

/**
 * An instant as microseconds since the epoch, so two `timestamptz` spellings
 * that differ below a millisecond still order the way PostgreSQL orders them.
 */
export function instantMicros(text: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(text.trim());
  if (!m) return null;
  let zone = m[4]!;
  if (zone !== "Z" && /^[+-]\d{2}$/.test(zone)) zone += ":00";
  const whole = Date.parse(`${m[1]}T${m[2]}${zone === "Z" ? "Z" : zone.replace(/^([+-]\d{2})(\d{2})$/, "$1:$2")}`);
  if (!Number.isFinite(whole)) return null;
  return whole * 1000 + Number((m[3] ?? "").padEnd(6, "0"));
}

const quote = (v: string) => `"${v.replace(/["\\]/g, (c) => `\\${c}`)}"`;

function after(a: CohortCursor, b: CohortCursor): boolean {
  const ta = instantMicros(a.computedAt)!, tb = instantMicros(b.computedAt)!;
  return ta > tb || (ta === tb && a.snapshotId > b.snapshotId);
}

/** A row carries every selected column, with the types a replay needs. */
function rowProblem(row: unknown): string | null {
  if (row === null || typeof row !== "object" || Array.isArray(row)) return "not an object";
  const r = row as Record<string, unknown>;
  for (const c of COLUMN_LIST) if (!Object.hasOwn(r, c) || r[c] === undefined) return `column ${c} is missing`;
  for (const c of ["session_id", "snapshot_id", "engine_version", "feasibility_version", "input_hash", "computed_at", "user_id"]) {
    if (typeof r[c] !== "string" || (r[c] as string).length === 0) return `column ${c} is not a non-empty string`;
  }
  if (instantMicros(r["computed_at"] as string) === null) return "computed_at is not an instant";
  return null;
}

/**
 * Collect every stored computation in `scope`, through the storage path the
 * application reads (`layover_certified_computations` over the service client),
 * one bounded page at a time.
 *
 * KEYSET, NOT OFFSET. Pages walk `(computed_at, snapshot_id)` ascending, and each
 * page asks only for rows strictly after the last accepted one. `snapshot_id` is
 * unique (2992's index), so tied instants are a total order and a tie cannot
 * hide a row between two pages or show one twice.
 *
 * EVERY PAGE PROVES ITS PLACE. The store reports, with each page, how many rows
 * remain at or after the cursor (`count: "exact"`, the same statement as the
 * page). That figure must be exactly the first page's total minus what has been
 * accepted. A row inserted or deleted mid-collection, or a page the client lost,
 * breaks that equation and the collection is refused. A closing count over the
 * whole scope must still equal the total, which catches a change behind the
 * cursor.
 *
 * NEVER A PARTIAL PASS. Any refusal returns `ok: false` with what was read so
 * far for diagnosis, and no rows a caller could replay as if they were the
 * cohort.
 */
export async function collectStoredCohort(
  db: SupabaseClient,
  scope: CohortScope,
  opts: CohortCollectOptions,
): Promise<CohortCollection> {
  const pageSize = opts.pageSize;
  const maxPages = opts.maxPages ?? 10_000;
  const rows: CohortRow[] = [];
  let pages = 0;
  let total: number | null = null;
  let cursor: CohortCursor | null = null;
  const refuse = (reason: CohortCollectRefusal, detail: string): CohortCollection =>
    ({ ok: false, reason, detail, pages, collected: rows.length, total, cursor });

  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > COHORT_MAX_PAGE_SIZE) {
    return refuse("invalid_scope", `pageSize must be an integer in 1..${COHORT_MAX_PAGE_SIZE}`);
  }
  const fromMicros = instantMicros(scope.fromIso), toMicros = instantMicros(scope.toIso);
  if (fromMicros === null || toMicros === null || fromMicros >= toMicros) {
    return refuse("invalid_scope", "the window must be two instants with fromIso < toIso");
  }
  if (scope.sessionIds && scope.sessionIds.length === 0) {
    return refuse("empty_cohort", "the scope names no session: a filter that admits nothing is not a cohort");
  }

  const base = (select: string, head: boolean) => {
    let q = db.from("layover_certified_computations")
      .select(select, { count: "exact", head })
      .gte("computed_at", scope.fromIso)
      .lt("computed_at", scope.toIso);
    if (scope.sessionIds) q = q.in("session_id", [...scope.sessionIds]);
    return q;
  };
  const failed = (error: unknown) =>
    isMissingSchemaError(error)
      ? refuse("storage_unavailable", "layover_certified_computations or one of its columns is not in this database")
      : refuse("read_failed", `the store refused page ${pages + 1}: ${String((error as { message?: unknown })?.message ?? error)}`);

  const seenSnapshots = new Set<string>();
  const seenComputations = new Set<string>();

  for (;;) {
    if (pages >= maxPages) {
      return refuse("page_budget_exhausted", `${pages} page(s) read and the cohort is not finished; raise maxPages or narrow the scope`);
    }
    try {
      if (opts.signal?.aborted) throw new Error("aborted");
      await opts.beforePage?.(pages + 1, cursor);
      if (opts.signal?.aborted) throw new Error("aborted");
    } catch (err) {
      return refuse("interrupted", `collection stopped before page ${pages + 1}: ${err instanceof Error ? err.message : String(err)}`);
    }

    let q = base(COHORT_COLUMNS, false);
    if (cursor) {
      q = q.or(`computed_at.gt.${quote(cursor.computedAt)},and(computed_at.eq.${quote(cursor.computedAt)},snapshot_id.gt.${quote(cursor.snapshotId)})`);
    }
    let response: { data: unknown; count?: unknown; error?: unknown };
    try {
      response = await q.order("computed_at", { ascending: true }).order("snapshot_id", { ascending: true }).limit(pageSize);
    } catch (err) {
      return failed(err);
    }
    if (response.error) return failed(response.error);
    const data = response.data;
    const remaining = response.count;
    if (!Array.isArray(data) || typeof remaining !== "number" || !Number.isSafeInteger(remaining) || remaining < 0) {
      return refuse("read_failed", `page ${pages + 1} came back without a row list and an exact count`);
    }
    pages += 1;
    if (total === null) total = remaining;
    else if (remaining !== total - rows.length) {
      return refuse("count_drift", `page ${pages}: ${total - rows.length} row(s) should remain after ${rows.length} accepted, the store reports ${remaining} — the cohort changed while it was read, or a page was lost`);
    }
    if (data.length > pageSize) return refuse("page_overflow", `page ${pages} returned ${data.length} rows for a page of ${pageSize}`);
    if (data.length > remaining) return refuse("count_drift", `page ${pages} returned ${data.length} rows but the store counts ${remaining} remaining`);
    const expected = Math.min(pageSize, remaining);
    if (data.length < expected) {
      return refuse("short_page", `page ${pages} returned ${data.length} of the ${expected} row(s) the store counted — a truncated or lost read`);
    }

    for (const raw of data) {
      const problem = rowProblem(raw);
      if (problem) return refuse("row_incomplete", `page ${pages}: a row is incomplete (${problem})`);
      const row = raw as CohortRow;
      const key: CohortCursor = { computedAt: row.computed_at, snapshotId: row.snapshot_id };
      const micros = instantMicros(key.computedAt)!;
      if (micros < fromMicros || micros >= toMicros) return refuse("order_violation", `page ${pages}: ${row.snapshot_id} is outside the window`);
      if (cursor && !after(key, cursor)) {
        return refuse("order_violation", `page ${pages}: ${row.snapshot_id} at ${row.computed_at} does not come after ${cursor.snapshotId} at ${cursor.computedAt}`);
      }
      if (seenSnapshots.has(row.snapshot_id)) return refuse("duplicate_identity", `snapshot ${row.snapshot_id} was read twice`);
      const computation = `${row.session_id}|${row.input_hash}`;
      if (seenComputations.has(computation)) return refuse("duplicate_identity", `session ${row.session_id} stores input hash ${row.input_hash} twice`);
      seenSnapshots.add(row.snapshot_id);
      seenComputations.add(computation);
      rows.push(row);
      cursor = key;
    }
    if (rows.length === total) break;
    if (data.length === 0) return refuse("short_page", `page ${pages} was empty with ${total - rows.length} row(s) still counted`);
  }

  // The closing count: a row added or removed BEHIND the cursor is invisible to
  // the per-page equation, so the whole scope is counted once more.
  let closing: { count?: unknown; error?: unknown };
  try { closing = await base("snapshot_id", true); } catch (err) { return failed(err); }
  if (closing.error) return failed(closing.error);
  if (closing.count !== total) {
    return refuse("count_drift", `the scope counted ${total} row(s) when collection began and ${String(closing.count)} when it ended`);
  }
  if (total === 0) return refuse("empty_cohort", "the scope holds no stored decision: nothing replayed is not a pass");
  if (opts.expectedRows !== undefined && rows.length !== opts.expectedRows) {
    return refuse("expected_count_mismatch", `the frozen cohort expects ${opts.expectedRows} row(s); the store holds ${rows.length}`);
  }
  return { ok: true, rows, pages, total: total!, scope, pageSize };
}

// ── owners ───────────────────────────────────────────────────────────────────

export type OwnerRead = { ok: true; owners: Map<string, string> } | { ok: false; reason: "read_failed" | "storage_unavailable"; detail: string };

/** `layover_sessions.user_id` for each session, read in bounded chunks. A failed chunk fails the read. */
export async function readSessionOwners(db: SupabaseClient, sessionIds: readonly string[]): Promise<OwnerRead> {
  const owners = new Map<string, string>();
  const ids = [...new Set(sessionIds)].sort();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    let r: { data: unknown; error?: unknown };
    try { r = await db.from("layover_sessions").select("id,user_id").in("id", chunk); } catch (err) {
      return { ok: false, reason: "read_failed", detail: String(err) };
    }
    if (r.error) return { ok: false, reason: isMissingSchemaError(r.error) ? "storage_unavailable" : "read_failed", detail: String((r.error as { message?: unknown }).message ?? r.error) };
    if (!Array.isArray(r.data)) return { ok: false, reason: "read_failed", detail: "no row list" };
    for (const s of r.data as Array<{ id: unknown; user_id: unknown }>) {
      if (typeof s.id === "string" && typeof s.user_id === "string") owners.set(s.id, s.user_id);
    }
  }
  return { ok: true, owners };
}

// ── the frozen cohort ────────────────────────────────────────────────────────

export const FROZEN_COHORT_FORMAT = "rumazi.layover.stored-cohort/1";

/** One row's digest: canonical JSON of the row exactly as it was read. */
export function rowDigest(row: CohortRow): string {
  return sha256(canonicalJson(row));
}

export interface CohortProvenance {
  /** `synthetic-lab` for anything generated here. Only an owner export may say otherwise. */
  origin: "synthetic-lab" | "owner-export";
  /** Free label, e.g. the lab run id or the owner's export id. */
  label: string;
  /** The server revision that WROTE the rows, as the producer states it. */
  writerRevision: string | null;
  /** The revision that READ them. */
  readerRevision: string | null;
  collectedAt: string;
  scope: { fromIso: string; toIso: string; sessionCount: number | null };
  pageSize: number;
  pages: number;
  rowCountAtStart: number;
  rowCountAtEnd: number;
}

export interface FrozenCohort {
  format: typeof FROZEN_COHORT_FORMAT;
  provenance: CohortProvenance;
  counts: {
    rows: number;
    sessions: number;
    owners: number;
    byEngineVersion: Record<string, number>;
    byFeasibilityVersion: Record<string, number>;
    byVerdict: Record<string, number>;
  };
  clock: { firstComputedAt: string; lastComputedAt: string };
  rows: Array<{ sha256: string; row: CohortRow }>;
  /** sha256 over canonical JSON of everything above. */
  cohortSha256: string;
}

const tally = (values: string[]) => {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
};

function countsOf(rows: readonly CohortRow[]): FrozenCohort["counts"] {
  return {
    rows: rows.length,
    sessions: new Set(rows.map((r) => r.session_id)).size,
    owners: new Set(rows.map((r) => r.user_id)).size,
    byEngineVersion: tally(rows.map((r) => r.engine_version)),
    byFeasibilityVersion: tally(rows.map((r) => r.feasibility_version)),
    byVerdict: tally(rows.map((r) => r.verdict)),
  };
}

export function freezeCohort(rows: readonly CohortRow[], provenance: CohortProvenance): FrozenCohort {
  const body = {
    format: FROZEN_COHORT_FORMAT,
    provenance,
    counts: countsOf(rows),
    clock: { firstComputedAt: rows[0]?.computed_at ?? "", lastComputedAt: rows[rows.length - 1]?.computed_at ?? "" },
    rows: rows.map((row) => ({ sha256: rowDigest(row), row })),
  } as Omit<FrozenCohort, "cohortSha256">;
  return { ...body, cohortSha256: sha256(canonicalJson(body)) };
}

export interface FrozenExpectations {
  rows?: number;
  cohortSha256?: string;
  sessions?: number;
  byEngineVersion?: Record<string, number>;
}

/**
 * Everything a frozen cohort claims about itself, re-derived. Returns every
 * problem, not the first: an operator holding an altered export needs to know
 * which rows, not that one was found.
 */
export function verifyFrozenCohort(frozen: unknown, expect: FrozenExpectations = {}): string[] {
  const problems: string[] = [];
  if (frozen === null || typeof frozen !== "object") return ["not a frozen cohort object"];
  const f = frozen as Partial<FrozenCohort>;
  if (f.format !== FROZEN_COHORT_FORMAT) problems.push(`format is ${JSON.stringify(f.format)}, expected ${FROZEN_COHORT_FORMAT}`);
  if (!Array.isArray(f.rows)) return [...problems, "rows is not a list"];
  const p = f.provenance as Partial<CohortProvenance> | undefined;
  const required: (keyof CohortProvenance)[] = ["origin", "label", "writerRevision", "readerRevision", "collectedAt", "scope", "pageSize", "pages", "rowCountAtStart", "rowCountAtEnd"];
  for (const k of required) if (!p || !Object.hasOwn(p, k)) problems.push(`provenance.${k} is missing`);
  if (p && p.origin !== "synthetic-lab" && p.origin !== "owner-export") problems.push(`provenance.origin ${JSON.stringify(p.origin)} is not a known origin`);
  if (p && Object.keys(p).some(k => !required.includes(k as keyof CohortProvenance))) problems.push("unexpected provenance field");
  const scope = p?.scope;
  const from = typeof scope?.fromIso === "string" ? instantMicros(scope.fromIso) : null;
  const to = typeof scope?.toIso === "string" ? instantMicros(scope.toIso) : null;
  if (from === null || to === null || from >= to) problems.push("invalid provenance window");
  if (scope && Object.keys(scope).some(k => !["fromIso", "toIso", "sessionCount"].includes(k))) problems.push("unexpected scope field");
  if (typeof p?.collectedAt !== "string" || instantMicros(p.collectedAt) === null) problems.push("invalid collection time");
  if (!p || !Number.isSafeInteger(p.pageSize) || !p.pageSize || p.pageSize < 1 ||
      p.pages !== Math.ceil(f.rows.length / p.pageSize)) problems.push("page count or size does not match the rows");
  if (p && (p.rowCountAtStart !== f.rows.length || p.rowCountAtEnd !== f.rows.length)) {
    problems.push(`provenance counts ${p.rowCountAtStart} at start and ${p.rowCountAtEnd} at end, the file holds ${f.rows.length}: an incomplete or mixed collection`);
  }
  const rows: CohortRow[] = [];
  const seen = new Set<string>();
  const seenComputation = new Set<string>();
  let previous: CohortCursor | null = null;
  f.rows.forEach((entry, i) => {
    const problem = rowProblem(entry?.row);
    if (problem) { problems.push(`row ${i}: ${problem}`); return; }
    const row = entry.row as CohortRow;
    const at = instantMicros(row.computed_at)!;
    if (from !== null && to !== null && (at < from || at >= to)) problems.push(`row ${i}: outside declared window`);
    if (rowDigest(row) !== entry.sha256) problems.push(`row ${i} (${row.snapshot_id}): its content does not match its sha256 — altered after freezing`);
    if (seen.has(row.snapshot_id)) problems.push(`row ${i}: snapshot ${row.snapshot_id} appears twice`);
    const computation = `${row.session_id}|${row.input_hash}`;
    if (seenComputation.has(computation)) problems.push(`row ${i}: session/input hash pair appears twice`);
    seen.add(row.snapshot_id);
    seenComputation.add(computation);
    const key = { computedAt: row.computed_at, snapshotId: row.snapshot_id };
    if (previous && !after(key, previous)) problems.push(`row ${i}: out of (computed_at, snapshot_id) order`);
    previous = key;
    rows.push(row);
  });
  if (scope?.sessionCount !== null && scope?.sessionCount !== new Set(rows.map(r => r.session_id)).size) {
    problems.push("declared session count does not match the rows");
  }
  if (f.clock?.firstComputedAt !== rows[0]?.computed_at || f.clock?.lastComputedAt !== rows.at(-1)?.computed_at) {
    problems.push("decision clock differs from the stored interval");
  }
  if (f.rows.length === 0) problems.push("the cohort is empty: nothing replayed is not a pass");
  const { cohortSha256, ...body } = f as FrozenCohort;
  if (typeof cohortSha256 !== "string" || sha256(canonicalJson(body)) !== cohortSha256) problems.push("cohortSha256 does not match the file — altered after freezing");
  if (rows.length === f.rows.length && canonicalJson(countsOf(rows)) !== canonicalJson(f.counts)) problems.push("counts do not match the rows");
  if (expect.rows !== undefined && f.rows.length !== expect.rows) problems.push(`expected ${expect.rows} row(s), the file holds ${f.rows.length}`);
  if (expect.cohortSha256 !== undefined && cohortSha256 !== expect.cohortSha256) problems.push(`expected cohort sha256 ${expect.cohortSha256}, the file is ${String(cohortSha256)}`);
  if (expect.sessions !== undefined && f.counts?.sessions !== expect.sessions) problems.push(`expected ${expect.sessions} session(s), the file counts ${f.counts?.sessions}`);
  if (expect.byEngineVersion !== undefined && canonicalJson(expect.byEngineVersion) !== canonicalJson(f.counts?.byEngineVersion)) {
    problems.push(`expected engine versions ${JSON.stringify(expect.byEngineVersion)}, the file counts ${JSON.stringify(f.counts?.byEngineVersion)}`);
  }
  return problems;
}

// ── same-version replay with the owner boundary ──────────────────────────────

export interface CohortReplayRow {
  snapshotId: string;
  sessionId: string;
  engineVersion: string;
  status: ReplayResult["status"];
  refusal: ReplayResult["refusal"];
  mismatchedFields: string[];
  /** `ok`, or why the row does not belong where it says it does. */
  owner: "ok" | "session_unknown" | "owner_mismatch" | "owner_not_checked";
  /** The hashed inputs name this row's session. */
  inputsSession: "ok" | "mismatch" | "unreadable";
}

export interface CohortReplay {
  summary: Omit<ReplaySummary, "results">;
  rows: CohortReplayRow[];
  ownerViolations: CohortReplayRow[];
  /** Rows not replayed, each with its reason. Never silently dropped. */
  skipped: CohortReplayRow[];
  /** TRUE when nothing was replayed. Never a pass. */
  vacuous: boolean;
}

/**
 * Replay every row with `replayStoredComputation` (this tree's engine; rows of
 * other arithmetic are refused, not recomputed) and check the owner boundary.
 *
 * `owners` maps session → owner as `layover_sessions` holds it. `null` checks
 * only that each session has ONE owner across the cohort (an offline export
 * carries no session table).
 */
export function replayCohort(rows: readonly CohortRow[], owners: ReadonlyMap<string, string> | null): CohortReplay {
  const ownerOf = new Map<string, string>();
  const out: CohortReplayRow[] = rows.map((row) => {
    const r = replayStoredComputation(row);
    let owner: CohortReplayRow["owner"] = "ok";
    if (owners) {
      const o = owners.get(row.session_id);
      owner = o === undefined ? "session_unknown" : o === row.user_id ? "ok" : "owner_mismatch";
    } else {
      const first = ownerOf.get(row.session_id);
      if (first === undefined) ownerOf.set(row.session_id, row.user_id);
      owner = first === undefined || first === row.user_id ? "owner_not_checked" : "owner_mismatch";
    }
    const inputs = row.inputs as { session?: { id?: unknown } } | null;
    const inputsSession: CohortReplayRow["inputsSession"] =
      !inputs || typeof inputs !== "object" || typeof inputs.session?.id !== "string" ? "unreadable" : inputs.session.id === row.session_id ? "ok" : "mismatch";
    return {
      snapshotId: row.snapshot_id, sessionId: row.session_id, engineVersion: row.engine_version,
      status: r.status, refusal: r.refusal, mismatchedFields: r.mismatchedFields, owner, inputsSession,
    };
  });
  const matched = out.filter((r) => r.status === "match").length;
  const mismatched = out.filter((r) => r.status === "mismatch").length;
  const refused = out.filter((r) => r.status === "refused").length;
  const refusalsByReason: ReplaySummary["refusalsByReason"] = { ENGINE_VERSION_CHANGED: 0, RECORD_SHAPE_CHANGED: 0, INPUTS_UNUSABLE: 0 };
  for (const r of out) if (r.refusal) refusalsByReason[r.refusal] += 1;
  const replayed = matched + mismatched;
  return {
    summary: { read: rows.length, replayed, matched, mismatched, refused, refusalsByReason, mismatchRate: replayed === 0 ? 0 : mismatched / replayed },
    rows: out,
    ownerViolations: out.filter((r) => (r.owner !== "ok" && r.owner !== "owner_not_checked") || r.inputsSession !== "ok"),
    skipped: out.filter((r) => r.status === "refused"),
    vacuous: replayed === 0,
  };
}

// ── the fact export, for two engines ─────────────────────────────────────────

/** Keys of a stored input set every `feasibilityInputs` on this line produces itself. */
const PROJECTED_TOP_LEVEL = new Set([
  "engineVersion", "feasibilityVersion", "airport", "session", "nowMs", "bufferPercentile",
  "landsideProbe", "liveConditions", "entry", "constraints", "policy", "freedomPolicy",
]);

export type FactExport = { ok: true; facts: EngineFacts } | { ok: false; rowKey: string; reason: string };

export function factsFromStoredRow(row: CohortRow): FactExport {
  const rowKey = `${row.session_id}#${row.snapshot_id}`;
  const inputs = row.inputs as Record<string, any> | null;
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) return { ok: false, rowKey, reason: "stored inputs are not an object" };
  if (typeof inputs.nowMs !== "number" || !inputs.airport || !inputs.session) return { ok: false, rowKey, reason: "stored inputs lack nowMs, airport or session" };

  const session: Record<string, unknown> = { ...inputs.session };
  // `freedomPolicy.softConstraints` is the projection of the session's comfort level
  // and vibe chips (namedFreedomPolicy); hand them back as the session fields they were.
  const soft = Array.isArray(inputs.freedomPolicy?.softConstraints) ? inputs.freedomPolicy.softConstraints as Array<{ key: string; value: string }> : [];
  const comfort = soft.find((s) => s.key === "comfortLevel");
  if (comfort) session.comfortLevel = comfort.value;
  const vibes = soft.filter((s) => s.key === "vibe").map((s) => s.value);
  if (vibes.length) session.vibeChips = vibes;

  // Inverse of namedConstraintInputs (LayoverConstraints.ts), arm by arm.
  const c = inputs.constraints as Record<string, unknown> | undefined;
  const policyOn = inputs.policy?.entryForbidsLandside === true;
  let constraints: EngineFacts["constraints"] = null;
  if (c && c.read === "declared") {
    constraints = { read: "declared", set: { version: c.version, baggageMode: c.baggageMode, recheckRequired: c.recheckRequired, airportChangeRequired: c.airportChangeRequired }, entryForbidsLandside: policyOn };
  } else if (c && (c.read === "unreadable" || c.read === "undeclared")) {
    constraints = { read: c.read as string, set: null, entryForbidsLandside: policyOn };
  } else if (c) {
    return { ok: false, rowKey, reason: `stored constraints.read ${JSON.stringify(c.read)} is not a shape this export knows` };
  } else if (policyOn) {
    constraints = { read: "storage_off", set: null, entryForbidsLandside: true };
  }

  const verbatim: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(inputs)) if (!PROJECTED_TOP_LEVEL.has(k)) verbatim[k] = v;

  return {
    ok: true,
    facts: {
      rowKey,
      sessionId: row.session_id,
      storedEngineVersion: row.engine_version,
      storedFeasibilityVersion: row.feasibility_version,
      storedInputHash: row.input_hash,
      airport: { ...inputs.airport },
      session,
      nowMs: inputs.nowMs,
      bufferPercentile: inputs.bufferPercentile,
      landsideProbe: inputs.landsideProbe ?? null,
      liveConditions: inputs.liveConditions ?? null,
      entry: inputs.entry ?? null,
      constraints,
      verbatim,
      storedInputs: inputs,
    },
  };
}

// ── the comparison ───────────────────────────────────────────────────────────

/** How far a verdict lets a traveller go. `stay_airside` is a preference, not a ruling, and is ranked apart. */
export const VERDICT_PERMISSIVENESS: Readonly<Record<string, number>> = { no: 0, entry_unverified: 1, tight: 2, yes: 3 };

export interface PairChange {
  rowKey: string;
  sessionId: string;
  laterDeadlineMin: number | null;
  earlierDeadlineMin: number | null;
  verdict: { from: string; to: string; direction: "more_permissive" | "less_permissive" | "preference_arm" } | null;
  usableMinutes: { from: number; to: number } | null;
  fields: string[];
  rulesAdded: string[];
  rulesRemoved: string[];
  reasonCodesAdded: string[];
  reasonCodesRemoved: string[];
  /** Highlighted: the candidate gives the traveller more time or more freedom than the previous engine did. */
  highlight: boolean;
}

export interface EngineComparison {
  previous: { engineVersion: string; feasibilityVersion: string };
  candidate: { engineVersion: string; feasibilityVersion: string };
  /** Rows both engines decided from every exported fact. */
  comparable: string[];
  /** Rows a previous input contract cannot carry, with the facts it would drop. Never compared. */
  notComparable: Array<{ rowKey: string; droppedFacts: string[]; engine: "previous" | "candidate" }>;
  /** Rows an engine could not decide at all. */
  failed: Array<{ rowKey: string; engine: "previous" | "candidate"; error: string }>;
  diff: CorpusDiff;
  changes: PairChange[];
  /** The rows to read first: later deadline or newly permissive verdict. */
  highlights: PairChange[];
  vacuous: boolean;
}

/** Reason codes, diffed as sets, because `diffDecisions` only says THAT they moved. */
function setDiff(a: readonly string[], b: readonly string[]) {
  const A = new Set(a), B = new Set(b);
  return { added: [...B].filter((x) => !A.has(x)).sort(), removed: [...A].filter((x) => !B.has(x)).sort() };
}

/** Fields that move whenever the engine version moves, and say nothing about the traveller. */
const IDENTITY_FIELDS = new Set(["inputHash", "snapshotId", "engineVersion"]);

export function compareEngineRuns(
  previous: EngineRun, candidate: EngineRun,
  exported?: { keys: readonly string[]; sha256: string },
): EngineComparison {
  const notComparable: EngineComparison["notComparable"] = [];
  const failed: EngineComparison["failed"] = [];
  const base: DecisionRecord[] = [], cand: DecisionRecord[] = [];
  const comparable: string[] = [];
  // Both processes must account for every exported decision exactly once.
  // Session IDs alone cannot distinguish two snapshots of the same layover.
  const expected = exported && new Set(exported.keys);
  const digest = exported?.sha256 ?? previous.factsSha256;
  const keys = new Set(expected);
  function index(run: EngineRun, engine: "previous" | "candidate") {
    const entries = new Map<string, EngineRun["rows"][number] | null>();
    for (const row of run.rows) {
      keys.add(row.rowKey);
      entries.set(row.rowKey, entries.has(row.rowKey) ? null : row);
    }
    return (rowKey: string) => {
      const row = entries.get(rowKey);
      let error: string;
      if (run.factsSha256 !== digest) error = "different exported facts";
      else if (row === undefined) error = "missing decision";
      else if (row === null) error = "duplicate decision";
      else if (expected && !expected.has(rowKey)) error = "unexpected decision";
      else if (row.error !== null) error = "decision failed";
      else if (row.clockReads !== 0) error = "read the wall clock";
      else if (row.decision?.sessionId !== rowKey) error = "decision identity mismatch";
      else return row;
      failed.push({ rowKey, engine, error });
      return null;
    };
  }
  const before = index(previous, "previous"), after = index(candidate, "candidate");
  for (const key of keys) {
    const p = before(key), c = after(key);
    if (!p || !c) continue;
    if (c.dropped.facts.length) { notComparable.push({ rowKey: c.rowKey, droppedFacts: c.dropped.facts, engine: "candidate" }); continue; }
    if (p.dropped.facts.length) { notComparable.push({ rowKey: c.rowKey, droppedFacts: p.dropped.facts, engine: "previous" }); continue; }
    comparable.push(c.rowKey);
    base.push(p.decision);
    cand.push(c.decision);
  }
  const diff = decisionDiffCorpus(base, cand);
  const later = new Map(diff.deadlineMovedLater.map((m) => [m.sessionId, m.byMinutes]));
  const earlier = new Map(diff.deadlineMovedEarlier.map((m) => [m.sessionId, m.byMinutes]));
  const candByKey = new Map(cand.map((d) => [d.sessionId, d]));
  const changes: PairChange[] = [];
  const changesByKey = new Map(diff.perSession.map(x => [x.sessionId, x]));
  for (const a of base) {
    const b = candByKey.get(a.sessionId)!;
    const per = changesByKey.get(a.sessionId);
    const fields = (per?.diff.fields ?? []).filter((f) => !IDENTITY_FIELDS.has(f));
    if (fields.length === 0) continue;
    let verdict: PairChange["verdict"] = null;
    if (a.result.verdict !== b.result.verdict) {
      const ra = VERDICT_PERMISSIVENESS[a.result.verdict], rb = VERDICT_PERMISSIVENESS[b.result.verdict];
      verdict = { from: a.result.verdict, to: b.result.verdict, direction: ra === undefined || rb === undefined ? "preference_arm" : rb > ra ? "more_permissive" : "less_permissive" };
    }
    const codes = setDiff(a.reasonCodes, b.reasonCodes);
    const change: PairChange = {
      rowKey: a.sessionId,
      sessionId: a.sessionId.split("#")[0]!,
      laterDeadlineMin: later.get(a.sessionId) ?? null,
      earlierDeadlineMin: earlier.get(a.sessionId) ?? null,
      verdict,
      usableMinutes: a.result.usableMinutes !== b.result.usableMinutes ? { from: a.result.usableMinutes, to: b.result.usableMinutes } : null,
      fields,
      rulesAdded: per?.diff.rulesAdded ?? [],
      rulesRemoved: per?.diff.rulesRemoved ?? [],
      reasonCodesAdded: codes.added,
      reasonCodesRemoved: codes.removed,
      highlight: (later.get(a.sessionId) ?? 0) > 0 || verdict?.direction === "more_permissive" || verdict?.direction === "preference_arm",
    };
    changes.push(change);
  }
  const order = (x: PairChange) => (x.highlight ? 0 : x.earlierDeadlineMin || x.verdict ? 1 : 2);
  changes.sort((x, y) => order(x) - order(y) || (y.laterDeadlineMin ?? 0) - (x.laterDeadlineMin ?? 0) || (x.rowKey < y.rowKey ? -1 : 1));
  return {
    previous: { engineVersion: previous.engineVersion, feasibilityVersion: previous.feasibilityVersion },
    candidate: { engineVersion: candidate.engineVersion, feasibilityVersion: candidate.feasibilityVersion },
    comparable,
    notComparable,
    failed,
    diff,
    changes,
    highlights: changes.filter((c) => c.highlight),
    vacuous: comparable.length === 0,
  };
}

// ── what a report may say about the facts ────────────────────────────────────

/**
 * The facts a reviewer needs beside a changed decision, and nothing private:
 * no free text (a probe title), no passport or destination country, no
 * coordinates, no evidence references — only the airport code, instants,
 * booleans, minutes and named states.
 */
export function factSummary(f: EngineFacts): Record<string, unknown> {
  const a = f.airport, s = f.session as Record<string, any>;
  const live = f.liveConditions as Record<string, any> | null;
  const probe = f.landsideProbe as Record<string, any> | null;
  const entry = f.entry as Record<string, any> | null;
  const timing = a["timingEvidence"] as Record<string, any> | undefined;
  return {
    airport: a["iataCode"], timezone: a["timezone"], profile: a["id"] ? "airport_profile" : "generic", verified: a["verified"],
    now: new Date(f.nowMs).toISOString(),
    arrival: s.arrivalTime, departure: s.departureTime, boarding: s.boardingTime ?? null,
    flightType: s.flightType, immigrationRequired: s.immigrationRequired, checkedBags: s.checkedBags, wantsToLeave: s.wantsToLeave,
    ...(s.arrivalTerminalId !== undefined ? { arrivalTerminal: s.arrivalTerminalId } : {}),
    ...(s.departureTerminalId !== undefined ? { departureTerminal: s.departureTerminalId } : {}),
    entry: entry ? { state: entry.state, ...(entry.status ? { status: entry.status } : {}), ...(entry.reason ? { reason: entry.reason } : {}) } : null,
    live: live ? { securityMin: live.securityWaitExtraMin, immigrationMin: live.immigrationWaitExtraMin, groundMin: live.groundTransportExtraMin, observedAt: live.observedAt, expiresAt: live.expiresAt } : null,
    constraints: f.constraints ? { read: f.constraints.read, ...(f.constraints.set ?? {}), entryForbidsLandside: f.constraints.entryForbidsLandside } : null,
    probe: probe ? { travelTimeMin: probe.travelTimeMin, activityTimeMin: probe.activityTimeMin, travelTimeSource: probe.travelTimeSource } : null,
    timingEvidence: timing ? { observedAt: timing.observedAt, expiresAt: timing.expiresAt, context: timing.context } : a["timingEvidenceUnavailable"] ? "unavailable" : null,
  };
}

/** A short, stable handle for a row in a report (no raw session id). */
export const rowHandle = (rowKey: string) => `row:${sha256(rowKey).slice(0, 12)}`;
