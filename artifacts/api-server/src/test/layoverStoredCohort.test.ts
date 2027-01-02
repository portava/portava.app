/**
 * layoverStoredCohort — the bridge from STORED Layover decisions to the replay
 * and decision diff (census-layover L241's historical half; layover-certification
 * R-2). No database: the store is a fake that answers the exact queries the
 * collector sends, so every way a read can lie is reproducible here. The same
 * paths run against real PostgreSQL in db/layoverStoredCohortRoundTrip.db.test.ts.
 *
 * Rows are made by the REAL engine (`certifySessionFeasibility`) and the REAL
 * serializer (`certifiedComputationRowFor`) from the fixed synthetic cohort.
 *
 * Run: node --import tsx/esm --test src/test/layoverStoredCohort.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  COHORT_COLUMNS,
  COHORT_MAX_PAGE_SIZE,
  collectStoredCohort,
  compareEngineRuns,
  factSummary,
  factsFromStoredRow,
  freezeCohort,
  instantMicros,
  readSessionOwners,
  replayCohort,
  rowDigest,
  sha256,
  stableJson,
  verifyFrozenCohort,
  droppedFacts,
  ENGINE_RUN_FORMAT,
  type CohortRow,
  type CohortProvenance,
  type FrozenCohort,
  type EngineRun,
} from "../services/layover/replay/layoverStoredCohort.js";
import { canonicalJson } from "../services/layover/replay/layoverDecisionGolden.js";
import { certifySessionFeasibility, feasibilityInputs, feasibilityInputHash, certifyFeasibility, LAYOVER_FEASIBILITY_VERSION } from "../services/airport/LayoverFeasibility.js";
import { LAYOVER_ENGINE_VERSION } from "../services/airport/LayoverSafetyEngine.js";
import { decisionRecordFor, snapshotIdFor } from "../services/airport/layoverLedger.js";
import * as currentFeasibility from "../services/airport/LayoverFeasibility.js";
import * as currentLedger from "../services/airport/layoverLedger.js";
import * as currentSafety from "../services/airport/LayoverSafetyEngine.js";
import { REPLAY_COMPARED_COLUMNS, replayStoredComputations } from "../services/airport/layoverReplay.js";
import { adaptedReplay, legacyEngine, strictNativeReplay } from "../services/layover/replay/layoverLegacyReplayAdapter.js";
import { engineSource, sourcesOnDisk } from "../services/layover/replay/layoverEngineSource.js";
import { boundaryProblems, sideOf, splitCohort, type DeploymentBoundary } from "../services/layover/replay/layoverDeploymentBoundary.js";
import { HISTORICAL_ENGINES, ruleSetsOf, treatmentOf } from "../services/layover/replay/layoverHistoricalEngines.js";
import { certifiedComputationRowFor } from "../services/layover/LayoverDecisionStore.js";
import { COHORT_SESSIONS, COHORT_WINDOW, resolvedSteps, sessionIdOf, travellerIdOf } from "./fixtures/layoverStoredCohortSpec.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COLUMNS = COHORT_COLUMNS.split(",");
const pick = <T extends object>(r: T) => Object.fromEntries(COLUMNS.map((c) => [c, r[c as keyof T]]));

/** Every decision of the named sessions, as the writer serializes it and the store returns it. */
function cohortRows(keys: readonly string[]): CohortRow[] {
  const rows: CohortRow[] = [];
  for (const s of COHORT_SESSIONS.filter((x) => keys.includes(x.key))) {
    for (const r of resolvedSteps(s)) {
      const record = certifySessionFeasibility(r.airport, { id: sessionIdOf(s), ...r.session } as never, {
        nowMs: r.step.nowMs, entry: r.entry as never, liveConditions: r.liveConditions as never, landsideProbe: r.landsideProbe as never, constraints: r.constraints as never,
      });
      rows.push(pick(certifiedComputationRowFor(travellerIdOf(s.traveller), sessionIdOf(s), record)) as unknown as CohortRow);
    }
  }
  return rows.sort((a, b) => (instantMicros(a.computed_at)! - instantMicros(b.computed_at)!) || (a.snapshot_id < b.snapshot_id ? -1 : 1));
}

const KEYS = ["S01-tpe-6h-ladder", "S12-exact-cutoffs", "S14a-shared-flight", "S14b-shared-flight", "S15-second-session-same-traveller", "S05-baggage-uncertain"];
const ROWS = cohortRows(KEYS);

// ── a store that answers the collector's queries, and can be made to lie ─────

interface Resp { data: unknown; count: number | null; error: unknown }
interface FakeState {
  rows: CohortRow[];
  sessions?: Array<{ id: string; user_id: string }>;
  /** Page n (1-based, row selects only) — return a different response. */
  page?: (n: number, resp: Resp) => Resp;
  /** The closing HEAD count — return a different response. */
  head?: (resp: Resp) => Resp;
  throwOn?: number;
  selects: number;
}
function fakeStore(state: FakeState) {
  return {
    from(table: string) {
      const filters: Array<(r: Record<string, any>) => boolean> = [];
      let limit = Infinity, head = false, cols: string[] = [];
      const b: any = {
        select(c: string, o: { head?: boolean } = {}) { cols = c.split(","); head = Boolean(o.head); return b; },
        gte(c: string, v: string) { filters.push((r) => instantMicros(r[c])! >= instantMicros(v)!); return b; },
        lt(c: string, v: string) { filters.push((r) => instantMicros(r[c])! < instantMicros(v)!); return b; },
        in(c: string, vs: string[]) { filters.push((r) => vs.includes(r[c])); return b; },
        or(expr: string) {
          const m = /^computed_at\.gt\."(.+)",and\(computed_at\.eq\."(.+)",snapshot_id\.gt\."(.+)"\)$/.exec(expr);
          if (!m || m[1] !== m[2]) throw new Error(`fake store: unexpected or() ${expr}`);
          const t = instantMicros(m[1]!)!, s = m[3]!;
          filters.push((r) => instantMicros(r.computed_at)! > t || (instantMicros(r.computed_at)! === t && r.snapshot_id > s));
          return b;
        },
        order() { return b; },
        limit(n: number) { limit = n; return b; },
        then(res: (v: Resp) => unknown, rej: (e: unknown) => unknown) {
          try {
            if (table === "layover_sessions") {
              const data = (state.sessions ?? []).filter((r) => filters.every((f) => f(r)));
              return Promise.resolve({ data, count: null, error: null }).then(res, rej);
            }
            const matched = state.rows.filter((r) => filters.every((f) => f(r)))
              .sort((x, y) => (instantMicros(x.computed_at)! - instantMicros(y.computed_at)!) || (x.snapshot_id < y.snapshot_id ? -1 : 1));
            let resp: Resp = { data: head ? null : matched.slice(0, limit).map((r) => Object.fromEntries(cols.map((c) => [c, (r as any)[c]]))), count: matched.length, error: null };
            if (head) { if (state.head) resp = state.head(resp); }
            else {
              state.selects += 1;
              if (state.throwOn === state.selects) throw new Error("socket hang up");
              if (state.page) resp = state.page(state.selects, resp);
            }
            return Promise.resolve(resp).then(res, rej);
          } catch (err) { return Promise.reject(err).then(res, rej); }
        },
      };
      return b;
    },
  } as any;
}
const store = (over: Partial<FakeState> = {}) => { const s: FakeState = { rows: ROWS, selects: 0, ...over }; return { s, db: fakeStore(s) }; };
const collect = (db: any, opts: Partial<Parameters<typeof collectStoredCohort>[2]> = {}, scope = COHORT_WINDOW as { fromIso: string; toIso: string; sessionIds?: string[] }) =>
  collectStoredCohort(db, scope, { pageSize: 4, ...opts });
const refusedWith = (r: Awaited<ReturnType<typeof collectStoredCohort>>, reason: string) => {
  assert.equal(r.ok, false, `expected a refusal (${reason}), got ok`);
  if (!r.ok) { assert.equal(r.reason, reason, r.detail); assert.ok(!("rows" in r), "a refusal never carries rows a caller could replay"); }
};

describe("the fixed synthetic cohort", () => {
  it("is deterministic: the same rows twice", () => {
    assert.equal(stableJson(cohortRows(KEYS)), stableJson(ROWS));
  });
  it("the writer's row carries every column the reader selects (the store's list plus user_id)", () => {
    const src = readFileSync(path.join(HERE, "../services/layover/LayoverDecisionStore.ts"), "utf8");
    const m = /const STORED_COMPUTATION_COLUMNS =\s*"([^"]+)"/.exec(src);
    assert.ok(m, "STORED_COMPUTATION_COLUMNS not found in LayoverDecisionStore.ts");
    assert.equal(COHORT_COLUMNS, `${m![1]},user_id`, "COHORT_COLUMNS must stay the store's replay column list plus user_id");
    for (const r of ROWS) for (const c of COLUMNS) assert.ok(r[c as keyof CohortRow] !== undefined, `serializer omits ${c}`);
  });
  it("has ties: several decisions at one instant, so a page boundary can fall inside a tie", () => {
    const n = new Map<string, number>();
    for (const r of ROWS) n.set(r.computed_at, (n.get(r.computed_at) ?? 0) + 1);
    assert.ok(Math.max(...n.values()) >= 4, "the fixture must hold a tie of at least 4");
  });
  it("stableJson is byte-identical to the golden comparator's canonicalJson", () => {
    for (const r of ROWS) assert.equal(stableJson(r), canonicalJson(r));
    assert.equal(stableJson({ b: [1, { d: null, c: "x" }], a: -0.5 }), canonicalJson({ b: [1, { d: null, c: "x" }], a: -0.5 }));
  });
});

describe("collectStoredCohort — the whole cohort or a refusal, never a partial pass", () => {
  it("collects every row in order across several pages, ties included", async () => {
    for (const pageSize of [1, 3, 4, 7, ROWS.length, COHORT_MAX_PAGE_SIZE]) {
      const { db } = store();
      const r = await collect(db, { pageSize, expectedRows: ROWS.length });
      assert.ok(r.ok, r.ok ? "" : `${r.reason}: ${r.detail}`);
      assert.deepEqual(r.rows.map((x) => x.snapshot_id), ROWS.map((x) => x.snapshot_id));
      assert.equal(r.pages, Math.ceil(ROWS.length / pageSize));
    }
  });
  it("an instant spelled to the microsecond orders as PostgreSQL orders it", () => {
    assert.ok(instantMicros("2026-10-01 02:20:00.000001+00")! > instantMicros("2026-10-01T02:20:00Z")!);
    assert.equal(instantMicros("2026-10-01T10:20:00+08:00"), instantMicros("2026-10-01T02:20:00.000000Z"));
    assert.equal(instantMicros("yesterday"), null);
  });
  it("rejects normalized calendar overflow while accepting a real leap day across an offset", () => {
    for (const text of ["2026-02-29T00:00:00Z", "2026-04-31T01:00:00+03:00", "2026-02-28T24:00:00Z"]) {
      assert.equal(instantMicros(text), null, text);
    }
    const leap = instantMicros("2024-02-29 23:59:59.000001-02");
    assert.ok(leap !== null);
    assert.equal(leap, instantMicros("2024-03-01T01:59:59.000001Z"));
  });
  it("an empty scope, a fully filtered scope and an empty session filter are refused, not passed", async () => {
    refusedWith(await collect(store({ rows: [] }).db), "empty_cohort");
    refusedWith(await collect(store().db, {}, { ...COHORT_WINDOW, sessionIds: ["00000000-0000-4000-8000-000000000000"] }), "empty_cohort");
    refusedWith(await collect(store().db, {}, { ...COHORT_WINDOW, sessionIds: [] }), "empty_cohort");
    refusedWith(await collect(store().db, {}, { fromIso: "2027-01-01T00:00:00Z", toIso: "2028-01-01T00:00:00Z" }), "empty_cohort");
  });
  it("a bad scope or page size is refused before any read", async () => {
    const { s, db } = store();
    refusedWith(await collect(db, {}, { fromIso: COHORT_WINDOW.toIso, toIso: COHORT_WINDOW.fromIso }), "invalid_scope");
    refusedWith(await collect(db, { pageSize: 0 }), "invalid_scope");
    refusedWith(await collect(db, { pageSize: COHORT_MAX_PAGE_SIZE + 1 }), "invalid_scope");
    assert.equal(s.selects, 0);
  });
  it("a lost page (the store skips ahead) is a count drift", async () => {
    const { db } = store({ page: (n, resp) => (n === 2 ? { ...resp, data: (resp.data as unknown[]).slice(0) } : resp) });
    assert.ok((await collect(db)).ok, "control: an honest page 2 passes");
    const lost = store();
    lost.s.page = (n, resp) => {
      if (n !== 2) return resp;
      // page 2 answered with page 3's rows and page 3's count
      const after = ROWS.slice(8);
      return { data: after.slice(0, 4).map(pick), count: after.length, error: null };
    };
    refusedWith(await collect(lost.db), "count_drift");
  });
  it("a truncated read (fewer rows than the store counted) is a short page", async () => {
    const { db } = store({ page: (n, resp) => (n === 2 ? { ...resp, data: (resp.data as unknown[]).slice(0, 2) } : resp) });
    refusedWith(await collect(db), "short_page");
    const last = store({ page: (n, resp) => (n === Math.ceil(ROWS.length / 4) ? { ...resp, data: (resp.data as unknown[]).slice(0, -1) } : resp) });
    refusedWith(await collect(last.db), "short_page");
  });
  it("an overflowing page, or rows beyond the count, are refused", async () => {
    refusedWith(await collect(store({ page: (n, resp) => (n === 1 ? { ...resp, data: [...(resp.data as unknown[]), pick(ROWS[9]!)] } : resp) }).db), "page_overflow");
    refusedWith(await collect(store({ page: (n, resp) => (n === 1 ? { ...resp, count: 2 } : resp) }).db), "count_drift");
  });
  it("a row repeated, reordered or from outside the window is refused", async () => {
    refusedWith(await collect(store({ page: (n, resp) => (n === 2 ? { ...resp, data: [pick(ROWS[3]!), ...(resp.data as unknown[]).slice(1)] } : resp) }).db), "order_violation");
    refusedWith(await collect(store({ page: (n, resp) => (n === 1 ? { ...resp, data: [...(resp.data as unknown[])].reverse() } : resp) }).db), "order_violation");
    const outside = { ...pick(ROWS[0]!), computed_at: "2025-01-01T00:00:00+00:00" };
    refusedWith(await collect(store({ page: (n, resp) => (n === 1 ? { ...resp, data: [outside, ...(resp.data as unknown[]).slice(1)] } : resp) }).db), "order_violation");
  });
  it("one computation stored twice under two snapshot ids is a duplicate identity", async () => {
    const twin = { ...ROWS[5]!, snapshot_id: "snap:" + "f".repeat(32) } as CohortRow;
    refusedWith(await collect(store({ rows: [...ROWS, twin] }).db, { pageSize: 50 }), "duplicate_identity");
  });
  it("a row that lacks a column, or carries the wrong type, is refused", async () => {
    refusedWith(await collect(store({ page: (n, resp) => (n === 1 ? { ...resp, data: (resp.data as any[]).map((r, i) => (i === 0 ? (({ inputs: _x, ...rest }) => rest)(r) : r)) } : resp) }).db), "row_incomplete");
    refusedWith(await collect(store({ page: (n, resp) => (n === 1 ? { ...resp, data: (resp.data as any[]).map((r, i) => (i === 0 ? { ...r, user_id: null } : r)) } : resp) }).db), "row_incomplete");
  });
  it("a row inserted or deleted while the cohort is read is a count drift, behind the cursor included", async () => {
    const live = store({ rows: [...ROWS] });
    refusedWith(await collect(live.db, { beforePage: (n) => { if (n === 2) live.s.rows.push({ ...ROWS[0]!, snapshot_id: "snap:" + "9".repeat(32), input_hash: "9".repeat(64), computed_at: "2026-11-30T00:00:00+00:00" }); } }), "count_drift");
    const behind = store({ rows: [...ROWS] });
    refusedWith(await collect(behind.db, { beforePage: (n) => { if (n === Math.ceil(ROWS.length / 4)) behind.s.rows.splice(0, 1); } }), "count_drift");
    refusedWith(await collect(store({ head: (resp) => ({ ...resp, count: ROWS.length + 1 }) }).db), "count_drift");
  });
  it("an interrupted collection is refused with where it stopped", async () => {
    const r = await collect(store().db, { beforePage: (n) => { if (n === 3) throw new Error("operator stopped"); } });
    refusedWith(r, "interrupted");
    if (!r.ok) { assert.equal(r.pages, 2); assert.equal(r.collected, 8); assert.ok(r.cursor); }
    const ac = new AbortController(); ac.abort();
    refusedWith(await collect(store().db, { signal: ac.signal }), "interrupted");
  });
  it("an unavailable store and a failed read are told apart, and neither is an empty cohort", async () => {
    refusedWith(await collect(store({ page: () => ({ data: null, count: null, error: { code: "42P01", message: 'relation "layover_certified_computations" does not exist' } }) }).db), "storage_unavailable");
    refusedWith(await collect(store({ page: () => ({ data: null, count: null, error: { code: "PGRST205", message: "Could not find the table 'public.layover_certified_computations' in the schema cache" } }) }).db), "storage_unavailable");
    refusedWith(await collect(store({ page: () => ({ data: null, count: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }) }).db), "read_failed");
    refusedWith(await collect(store({ throwOn: 2 }).db), "read_failed");
    refusedWith(await collect(store({ page: (_n, resp) => ({ ...resp, count: null }) }).db), "read_failed");
    refusedWith(await collect(store({ head: () => ({ data: null, count: null, error: { code: "57014", message: "timeout" } }) }).db), "read_failed");
  });
  it("the frozen row count, page budget and expected count hold", async () => {
    refusedWith(await collect(store().db, { expectedRows: ROWS.length - 1 }), "expected_count_mismatch");
    refusedWith(await collect(store().db, { pageSize: 1, maxPages: 3 }), "page_budget_exhausted");
  });
});

const provenance = (rows: readonly CohortRow[], over: Partial<CohortProvenance> = {}): CohortProvenance => ({
  origin: "synthetic-lab", label: "unit", writerRevision: "test", readerRevision: "test", collectedAt: "2026-12-17T00:00:00.000Z",
  scope: { ...COHORT_WINDOW, sessionCount: new Set(rows.map((r) => r.session_id)).size }, pageSize: 4, pages: Math.ceil(rows.length / 4),
  rowCountAtStart: rows.length, rowCountAtEnd: rows.length, ...over,
});

describe("the frozen cohort", () => {
  const frozen = freezeCohort(ROWS, provenance(ROWS));
  it("verifies as frozen, and carries counts, versions and the clock", () => {
    assert.deepEqual(verifyFrozenCohort(JSON.parse(JSON.stringify(frozen)), { rows: ROWS.length, cohortSha256: frozen.cohortSha256 }), []);
    assert.equal(frozen.counts.byEngineVersion[LAYOVER_ENGINE_VERSION], ROWS.length);
    assert.equal(frozen.clock.firstComputedAt, ROWS[0]!.computed_at);
  });
  it("names every alteration: a row, its hash, the cohort hash, the order, a duplicate, a truncation, a mix", () => {
    const f = () => JSON.parse(JSON.stringify(frozen));
    const a = f(); a.rows[2].row.usable_minutes += 5;
    assert.ok(verifyFrozenCohort(a).some((p) => /row 2 .*does not match its sha256/.test(p)));
    const b = f(); b.cohortSha256 = "0".repeat(64);
    assert.ok(verifyFrozenCohort(b).some((p) => /cohortSha256/.test(p)));
    const c = f(); [c.rows[0], c.rows[1]] = [c.rows[1], c.rows[0]];
    assert.ok(verifyFrozenCohort(c).some((p) => /order/.test(p)) || verifyFrozenCohort(c).some((p) => /cohortSha256/.test(p)));
    const d = freezeCohort([...ROWS, ROWS[3]!], provenance([...ROWS, ROWS[3]!]));
    assert.ok(verifyFrozenCohort(d).some((p) => /appears twice/.test(p)));
    const e = f(); e.rows.pop();
    assert.ok(verifyFrozenCohort(e).some((p) => /incomplete or mixed/.test(p)));
    assert.ok(verifyFrozenCohort(freezeCohort([], provenance([]))).some((p) => /empty/.test(p)));
    assert.ok(verifyFrozenCohort(frozen, { rows: ROWS.length + 1 }).some((p) => /expected/.test(p)));
    assert.ok(verifyFrozenCohort({ ...frozen, format: "x" }).some((p) => /format/.test(p)));
    assert.deepEqual(verifyFrozenCohort(null), ["not a frozen cohort object"]);
  });
  it("a row's digest is its canonical JSON, so key order does not matter and a value does", () => {
    const r = ROWS[0]!;
    const shuffled = Object.fromEntries(Object.entries(r).reverse()) as unknown as CohortRow;
    assert.equal(rowDigest(shuffled), rowDigest(r));
    assert.notEqual(rowDigest({ ...r, verdict: "yes" === r.verdict ? "no" : "yes" }), rowDigest(r));
  });
});

describe("replayCohort — same-version replay with the owner boundary", () => {
  const owners = new Map(ROWS.map((r) => [r.session_id, r.user_id]));
  it("replays every row of this engine and finds the owners", () => {
    const r = replayCohort(ROWS, owners);
    assert.equal(r.summary.matched, ROWS.length);
    assert.equal(r.ownerViolations.length, 0);
    assert.equal(r.vacuous, false);
  });
  it("a wrong traveller, an unknown session and inputs naming another session are violations", () => {
    const rows = ROWS.map((r) => ({ ...r }));
    const s01 = sessionIdOf(COHORT_SESSIONS.find((s) => s.key === "S01-tpe-6h-ladder")!);
    const s15 = sessionIdOf(COHORT_SESSIONS.find((s) => s.key === "S15-second-session-same-traveller")!);
    const moved = rows.findIndex((r) => r.session_id === s01);
    const robbed = rows.findIndex((r) => r.session_id !== s01 && r.session_id !== s15);
    rows[robbed]!.user_id = travellerIdOf("traveller-13");
    // the same traveller's OTHER session: the owner is right, the hashed inputs still name S01
    rows[moved] = { ...rows[moved]!, session_id: s15 };
    const r = replayCohort(rows, owners);
    assert.deepEqual(r.ownerViolations.map((v) => [v.owner, v.inputsSession]).sort(), [["ok", "mismatch"], ["owner_mismatch", "ok"]].sort());
    assert.equal(replayCohort(ROWS, new Map()).ownerViolations.every((v) => v.owner === "session_unknown"), true);
  });
  it("an export without a session table still catches one session with two owners", () => {
    const rows = ROWS.map((r) => ({ ...r }));
    const i = rows.findIndex((r, j) => rows.some((x, k) => k < j && x.session_id === r.session_id));
    rows[i]!.user_id = travellerIdOf("traveller-13");
    assert.equal(replayCohort(rows, null).ownerViolations.length, 1);
  });
  it("another engine's rows are refused and listed, never recomputed; only those rows is vacuous", () => {
    const old = ROWS.map((r) => ({ ...r, engine_version: "2026.09.22-1" }));
    const r = replayCohort(old, owners);
    assert.equal(r.summary.refusalsByReason.ENGINE_VERSION_CHANGED, ROWS.length);
    assert.equal(r.skipped.length, ROWS.length);
    assert.equal(r.vacuous, true);
  });
  it("an altered stored decision or input is a mismatch, not a refusal", () => {
    const rows = ROWS.map((r) => ({ ...r }));
    rows[0] = { ...rows[0]!, hard_return_time: new Date(Date.parse(rows[0]!.hard_return_time) + 15 * 60_000).toISOString() };
    rows[1] = { ...rows[1]!, inputs: { ...(rows[1]!.inputs as object), nowMs: (rows[1]!.inputs as { nowMs: number }).nowMs + 1 } };
    const r = replayCohort(rows, owners);
    assert.equal(r.summary.mismatched, 2);
  });
  it("readSessionOwners reads in chunks and fails closed", async () => {
    const sessions = [...owners].map(([id, user_id]) => ({ id, user_id }));
    const ok = await readSessionOwners(fakeStore({ rows: [], sessions, selects: 0 }), [...owners.keys()]);
    assert.ok(ok.ok && ok.owners.size === owners.size);
    const bad = { from: () => ({ select: () => ({ in: () => Promise.resolve({ data: null, error: { code: "57014", message: "timeout" } }) }) }) } as any;
    assert.deepEqual((await readSessionOwners(bad, ["x"])).ok, false);
  });
});

describe("the fact export — what two engines are handed", () => {
  it("is lossless for this engine: every row's facts re-certify to the stored hash and decision", () => {
    for (const row of ROWS) {
      const f = factsFromStoredRow(row);
      assert.ok(f.ok);
      if (!f.ok) continue;
      let inputs = feasibilityInputs(f.facts.airport as never, f.facts.session as never, {
        nowMs: f.facts.nowMs, landsideProbe: f.facts.landsideProbe as never, bufferPercentile: f.facts.bufferPercentile as never,
        liveConditions: f.facts.liveConditions as never, entry: f.facts.entry as never, constraints: f.facts.constraints as never,
      });
      inputs = { ...inputs, ...f.facts.verbatim } as typeof inputs;
      const record = certifyFeasibility(inputs);
      assert.equal(record.inputHash, row.input_hash, `${row.snapshot_id}: exported facts do not re-certify to the stored hash`);
      assert.deepEqual(droppedFacts(row.inputs, inputs), { facts: [], policy: [] });
      assert.equal(decisionRecordFor(row.session_id, record).result.verdict, row.verdict);
    }
  });
  it("names the facts a narrower contract drops instead of approximating them", () => {
    const [terminalRow] = cohortRows(["S04-changed-terminal"]);
    const f = factsFromStoredRow(terminalRow!);
    assert.ok(f.ok);
    if (!f.ok) return;
    const narrowed = JSON.parse(JSON.stringify(f.facts.storedInputs));
    delete narrowed.session.arrivalTerminalId; delete narrowed.airport.timingEvidence;
    const d = droppedFacts(f.facts.storedInputs, narrowed);
    assert.ok(d.facts.includes("session.arrivalTerminalId"));
    assert.ok(d.facts.some((p) => p.startsWith("airport.timingEvidence.")));
  });
  it("a report's fact summary carries no free text, countries, coordinates or evidence references", () => {
    const rows = cohortRows(["S13d-landside-probe", "S04-changed-terminal"]);
    for (const row of rows) {
      const f = factsFromStoredRow(row);
      assert.ok(f.ok);
      if (!f.ok) continue;
      const text = JSON.stringify(factSummary(f.facts));
      for (const banned of ["synthetic probe", "passportCountry", "destinationCountry", "\"US\"", "example.test", "lat", "lng", "factId"]) assert.ok(!text.includes(banned), `${banned} leaked into a fact summary`);
    }
  });
  it("refuses a stored input set it cannot read", () => {
    assert.equal(factsFromStoredRow({ ...ROWS[0]!, inputs: null } as never).ok, false);
    assert.equal(factsFromStoredRow({ ...ROWS[0]!, inputs: { ...(ROWS[0]!.inputs as object), constraints: { read: "mystery" } } } as never).ok, false);
  });
});

describe("compareEngineRuns — later deadlines and newly permissive verdicts first", () => {
  const run = (engineVersion: string, mutate?: (d: any, i: number) => any, over: Partial<EngineRun["rows"][number]> = {}): EngineRun => ({
    format: ENGINE_RUN_FORMAT, engineRoot: "/unit", engineVersion, feasibilityVersion: LAYOVER_FEASIBILITY_VERSION, ledgerVersion: "x", factsSha256: "x",
    rows: ROWS.map((row, i) => {
      const key = `${row.session_id}#${row.snapshot_id}`;
      const inputs = { ...(row.inputs as Record<string, unknown>), engineVersion } as never;
      let decision = decisionRecordFor(key, certifyFeasibility(inputs));
      if (mutate) decision = mutate(JSON.parse(JSON.stringify(decision)), i) ?? decision;
      return { rowKey: key, decision, inputHash: decision.inputHash, reproducedStoredHash: false, dropped: { facts: [], policy: [] }, clockReads: 0, error: null, ...over };
    }),
  });
  it("two engines that agree produce no change; a comparison of nothing is vacuous", () => {
    const c = compareEngineRuns(run("prev"), run("cand"));
    assert.equal(c.comparable.length, ROWS.length);
    assert.equal(c.changes.length, 0, JSON.stringify(c.changes[0]));
    assert.equal(compareEngineRuns({ ...run("prev"), rows: [] }, { ...run("cand"), rows: [] }).vacuous, true);
  });
  it("counts omissions in either direction, including the same row omitted by both processes", () => {
    const previous = run("prev"), candidate = run("cand");
    const partial = { ...candidate, rows: candidate.rows.slice(1) };
    const keys = previous.rows.map(r => r.rowKey);
    for (const [a, b] of [[previous, partial], [partial, previous], [partial, partial]] as const) {
      const result = compareEngineRuns(a, b, { keys, sha256: "x" });
      assert.equal(result.comparable.length, keys.length - 1);
      assert.equal(result.failed[0]?.rowKey, keys[0]);
    }
  });
  it("does not pair duplicate decisions or mismatched decision identities", () => {
    const candidate = run("cand");
    const duplicate = { ...candidate, rows: [...candidate.rows, candidate.rows[0]!] };
    for (const b of [duplicate, run("cand", (d, i) => { if (i === 0) d.sessionId = "elsewhere"; return d; })]) {
      const result = compareEngineRuns(run("prev"), b);
      assert.equal(result.comparable.length, ROWS.length - 1);
      assert.equal(result.failed.length, 1);
    }
  });
  it("fails when an engine reads the clock or compares a different fact file", () => {
    const previous = run("prev"), candidate = run("cand");
    for (const b of [run("cand", undefined, { clockReads: 1 }), { ...candidate, factsSha256: "y" }]) {
      const result = compareEngineRuns(previous, b);
      assert.equal(result.comparable.length, 0);
      assert.equal(result.failed.length, ROWS.length);
    }
  });
  it("a later deadline and a newly permissive verdict are highlighted and sorted first; earlier ones are not", () => {
    const later = (d: any, i: number) => {
      if (i === 0) { d.result.hardReturnTime = new Date(Date.parse(d.result.hardReturnTime) + 20 * 60_000).toISOString(); }
      if (i === 1) { d.result.verdict = "yes"; d.result.usableMinutes += 30; }
      if (i === 2) { d.result.hardReturnTime = new Date(Date.parse(d.result.hardReturnTime) - 10 * 60_000).toISOString(); }
      return d;
    };
    const base = run("prev", (d, i) => { if (i === 1) d.result.verdict = "tight"; return d; });
    const c = compareEngineRuns(base, run("cand", later));
    assert.equal(c.highlights.length, 2);
    assert.deepEqual(c.changes.slice(0, 2).map((x) => x.highlight), [true, true]);
    assert.equal(c.changes[0]!.laterDeadlineMin, 20, "the largest later deadline is listed first");
    assert.equal(c.changes.find((x) => x.verdict)!.verdict!.direction, "more_permissive");
    const earlier = c.changes.find((x) => x.earlierDeadlineMin)!;
    assert.equal(earlier.highlight, false);
    assert.equal(earlier.earlierDeadlineMin, 10);
  });
  it("a verdict into or out of stay_airside is a preference change and is read first", () => {
    const c = compareEngineRuns(run("prev"), run("cand", (d, i) => { if (i === 0) d.result.verdict = "stay_airside"; return d; }));
    assert.equal(c.highlights[0]!.verdict!.direction, "preference_arm");
  });
  it("rows with dropped facts are not compared; rows an engine could not decide are failures", () => {
    const c = compareEngineRuns(run("prev", undefined, { dropped: { facts: ["session.arrivalTerminalId"], policy: [] } }), run("cand"));
    assert.equal(c.notComparable.length, ROWS.length);
    assert.equal(c.vacuous, true);
    const f = compareEngineRuns(run("prev"), run("cand", undefined, { error: "boom" }));
    assert.equal(f.failed.length, ROWS.length);
  });
});

describe("offline stored replay evidence", () => {
  const marker = "private-example-664";
  const one = ROWS.slice(0, 1);
  const valid = freezeCohort(one, provenance(one, { label: marker }));

  function run(body: string, exit: number) {
    const dir = mkdtempSync(path.join(tmpdir(), "layover-cli-test-"));
    try {
      const source = path.join(dir, "frozen.json");
      const report = path.join(dir, "report");
      writeFileSync(source, body);
      const result = spawnSync(process.execPath, [
        "--import", "tsx/esm", "src/scripts/checkLayoverStoredReplay.ts",
        "--export", source, "--report", report, "--require-replay-all",
      ], { cwd: path.resolve(HERE, "../.."), encoding: "utf8", env: { ...process.env, TMPDIR: dir, TSX_DISABLE_CACHE: "1" } });
      assert.equal(result.status, exit);
      assert.deepEqual(readdirSync(dir).filter(n => n.startsWith("layover-stored-replay-")), []);
      assert.deepEqual(readdirSync(report).sort(), ["report.json", "report.txt"]);
      const files = readdirSync(report).map(name => path.join(report, name));
      const text = [result.stdout, result.stderr, ...files.map(p => readFileSync(p, "utf8"))].join("\n");
      for (const id of [marker, one[0]!.user_id, one[0]!.session_id, one[0]!.snapshot_id]) {
        assert.ok(!text.includes(id), "reports must omit raw identifiers and free-text labels");
      }
      if (process.platform !== "win32") for (const p of files) assert.equal(statSync(p).mode & 0o077, 0);
      return { status: result.status, text };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("writes only shareable reports, labels synthetic evidence and removes temporary facts", () => {
    const replay = run(stableJson(valid), 0);
    assert.equal(replay.status, 0);
    assert.match(replay.text, /SYNTHETIC COHORT/);
  });

  it("refuses malformed JSON and null without printing input fragments", () => {
    run('{"bad":"' + marker + '" bad}', 2);
    run("null", 2);
  });

  it("does not publish rejected evidence or echo unknown provenance", () => {
    const invalid = { ...valid, provenance: { ...valid.provenance, email: marker } };
    run(stableJson(invalid), 2);
    run(stableJson(freezeCohort(one, invalid.provenance)), 2);
  });

  it("checks the declared window, clock and session count even on a newly hashed file", () => {
    const p = provenance(one);
    for (const scope of [{ ...p.scope, toIso: one[0]!.computed_at }, { ...p.scope, sessionCount: 2 }]) {
      assert.ok(verifyFrozenCohort(freezeCohort(one, { ...p, scope })).length > 0);
    }
    const { cohortSha256, ...body } = valid;
    const drift = { ...body, clock: { ...body.clock, lastComputedAt: "2027-01-01T00:00:00Z" } };
    assert.ok(verifyFrozenCohort({ ...drift, cohortSha256: sha256(canonicalJson(drift)) }).some(p => p.includes("clock")));
  });
});

/**
 * The command itself, over synthetic evidence and stand-in engine trees. A
 * stand-in re-exports THIS tree's engine and changes only what a case names, so
 * the engine under test is never edited.
 */
describe("offline stored replay — refusals, changed outcomes and stale reviews", () => {
  const API_DIR = path.resolve(HERE, "../..");
  const marker = "private-example-664";
  const NEXT_ENGINE = "2099.01.01-1";
  const DST = cohortRows(COHORT_SESSIONS.filter((s) => /^S(08|09|10)/.test(s.key)).map((s) => s.key));
  const two = ROWS.slice(0, 2);
  const handleOf = (r: CohortRow) => `row:${sha256(`${r.session_id}#${r.snapshot_id}`).slice(0, 12)}`;
  const frozenOf = (rows: readonly CohortRow[], over: Partial<CohortProvenance> = {}) => freezeCohort(rows, provenance(rows, { label: marker, ...over }));

  function inDir<T>(fn: (dir: string) => T): T {
    const dir = mkdtempSync(path.join(tmpdir(), "layover-cli-case-"));
    try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  /** Runs the command, reads its report, and holds every case to the privacy rule. */
  function cli(dir: string, args: string[], env: Record<string, string> = {}) {
    const report = path.join(dir, "report");
    rmSync(report, { recursive: true, force: true });
    const r = spawnSync(process.execPath, ["--import", "tsx/esm", "src/scripts/checkLayoverStoredReplay.ts", ...args, "--report", report],
      { cwd: API_DIR, encoding: "utf8", env: { ...process.env, TMPDIR: dir, TSX_DISABLE_CACHE: "1", ...env } });
    return inspect(dir, report, r);
  }
  function inspect(dir: string, report: string, r: { status: number | null; stdout: string; stderr: string }) {
    assert.ok(existsSync(path.join(report, "report.json")), `no report was written: ${r.stderr}`);
    const text = readFileSync(path.join(report, "report.txt"), "utf8"), json = readFileSync(path.join(report, "report.json"), "utf8");
    const all = [r.stdout, r.stderr, text, json].join("\n");
    for (const id of [marker, dir, ...[...ROWS, ...DST].flatMap((x) => [x.user_id, x.session_id, x.snapshot_id])]) {
      assert.ok(!all.includes(id), "a raw identifier, label or path reached the output");
    }
    // Broadly shared output: no exact time and no digest of the export, whatever the case did.
    const shared = [r.stdout, r.stderr, text, json].join("\n");
    assert.doesNotMatch(shared, /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/, "an exact time reached shared output");
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
      const digest = /"cohortSha256": "([0-9a-f]{64})"/.exec(readFileSync(path.join(dir, name), "utf8"))?.[1];
      if (digest) assert.ok(!shared.includes(digest.slice(0, 12)), "the export digest reached shared output");
    }
    assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith("layover-stored-replay-")), [], "temporary facts were left behind");
    return { status: r.status, text, json: JSON.parse(json) };
  }
  function evidence(dir: string, frozen: unknown, name = "frozen.json") {
    const file = path.join(dir, name);
    writeFileSync(file, typeof frozen === "string" ? frozen : stableJson(frozen));
    return file;
  }
  /** A stand-in engine tree. `decision` and `replay` are statements over `d` / `s`. */
  function engine(dir: string, name: string, o: { version?: string; decision?: string; replay?: string } = {}) {
    const root = path.join(dir, name), at = path.join(root, "src/services/airport");
    mkdirSync(at, { recursive: true });
    writeFileSync(path.join(root, "package.json"), '{"type":"module"}');
    const real = (f: string) => JSON.stringify(pathToFileURL(path.join(API_DIR, "src/services/airport", f)).href);
    const version = JSON.stringify(o.version ?? LAYOVER_ENGINE_VERSION);
    writeFileSync(path.join(at, "LayoverSafetyEngine.ts"), `export const LAYOVER_ENGINE_VERSION = ${version};\n`);
    writeFileSync(path.join(at, "LayoverFeasibility.ts"), `import * as real from ${real("LayoverFeasibility.ts")};
export const LAYOVER_FEASIBILITY_VERSION = real.LAYOVER_FEASIBILITY_VERSION;
export const certifyFeasibility = real.certifyFeasibility;
export const feasibilityInputs = (...a: any[]) => ({ ...(real.feasibilityInputs as any)(...a), engineVersion: ${version} });\n`);
    writeFileSync(path.join(at, "layoverLedger.ts"), `import * as real from ${real("layoverLedger.ts")};
export const LAYOVER_LEDGER_VERSION = real.LAYOVER_LEDGER_VERSION;
export const decisionRecordFor = (key: string, record: any) => { const d: any = structuredClone(real.decisionRecordFor(key, record)); d.engineVersion = ${version}; ${o.decision ?? ""}; return d; };\n`);
    writeFileSync(path.join(at, "layoverReplay.ts"), `import * as real from ${real("layoverReplay.ts")};
export const replayStoredComputations = (rows: any[]) => {
  const mine = ${version} === ${JSON.stringify(LAYOVER_ENGINE_VERSION)};
  const s: any = real.replayStoredComputations(mine ? rows : rows.map((r) => ({ ...r, engine_version: "other" })));
  ${o.replay ?? ""}; return s; };\n`);
    return root;
  }
  const first = (statement: string) => `if (key === ${JSON.stringify(`${two[0]!.session_id}#${two[0]!.snapshot_id}`)}) { ${statement} }`;
  const LATER = (min: number) => first(`d.result.hardReturnTime = new Date(Date.parse(d.result.hardReturnTime) + ${min} * 60000).toISOString()`);

  it("KNOWN-GOOD CONTROL: agreeing engines pass; one deliberately later deadline is a finding", () => inDir((dir) => {
    const file = evidence(dir, frozenOf(two));
    const compare = (candidate: string) => cli(dir, ["--export", file, "--expect-rows", "2", "--previous-engine", API_DIR, "--candidate-engine", candidate, "--require-replay-all"]);
    const good = compare(engine(dir, "same", { version: NEXT_ENGINE }));
    assert.equal(good.status, 0, good.text);
    assert.equal(good.json.comparison.comparable, 2);
    assert.deepEqual(good.json.comparison.changes, []);
    const changed = compare(engine(dir, "later", { version: NEXT_ENGINE, decision: LATER(20) }));
    assert.equal(changed.status, 1);
    assert.match(changed.text, /deadline LATER by 20 min.*NOT REVIEWED/);
    assert.deepEqual(changed.json.comparison.changes.map((c: any) => [c.row, c.laterDeadlineMin, c.reviewed]), [[handleOf(two[0]!), 20, false]]);
  }));

  it("a review covers only the exact outcome reviewed; a stale, unbound or unknown one is a finding", () => inDir((dir) => {
    const file = evidence(dir, frozenOf(two));
    const run = (candidate: string, list: unknown) => cli(dir, ["--export", file, "--previous-engine", API_DIR, "--candidate-engine", candidate, "--accept", evidence(dir, list, "accept.json")]);
    const later20 = engine(dir, "later20", { version: NEXT_ENGINE, decision: LATER(20) });
    const row = handleOf(two[0]!), reason = "synthetic review of this case";
    const unbound = run(later20, [{ row, reason }]);
    assert.equal(unbound.status, 1, "a review that names no outcome cannot be told from a stale one");
    const outcome = unbound.json.comparison.changes[0].outcomeSha256;
    assert.match(outcome, /^[0-9a-f]{64}$/);
    const reviewed = run(later20, [{ row, outcome, reason }]);
    assert.equal(reviewed.status, 0, reviewed.text);
    assert.equal(reviewed.json.comparison.acceptances.applied, 1);

    const later45 = run(engine(dir, "later45", { version: NEXT_ENGINE, decision: LATER(45) }), [{ row, outcome, reason }]);
    assert.equal(later45.status, 1, "a review of +20 min must not cover +45 min");
    assert.equal(later45.json.comparison.acceptances.stale, 1);
    assert.equal(later45.json.comparison.changes[0].reviewed, false);
    const newer = run(engine(dir, "newer", { version: "2099.01.02-1", decision: LATER(20) }), [{ row, outcome, reason }]);
    assert.equal(newer.status, 1, "a review of one engine must not cover the next");
    const gone = run(engine(dir, "gone", { version: NEXT_ENGINE }), [{ row, outcome, reason }]);
    assert.equal(gone.status, 1, "a review of a change that no longer happens is stale");
    assert.equal(gone.json.comparison.acceptances.stale, 1);
    for (const partial of [{ row, outcome }, { outcome, reason }, { rowKey: row, outcome, reason }, { row, outcome, reason: "ok" }]) {
      const r = run(later20, [partial]);
      assert.equal(r.status, 1, JSON.stringify(Object.keys(partial)));
      assert.deepEqual([r.json.comparison.acceptances.applied, r.json.comparison.acceptances.incomplete], [0, 1]);
    }
    const unknown = run(later20, [{ row, outcome, reason }, { row: "row:000000000000", outcome, reason }]);
    assert.equal(unknown.status, 1);
    assert.equal(run(later20, [{ row, outcome, reason }, { row, outcome, reason }]).status, 2, "two reviews of one row");
    assert.equal(cli(dir, ["--export", file, "--accept", path.join(dir, "accept.json")]).status, 2, "a review with nothing to compare");
  }));

  it("an engine whose output is not a decision is a failure, never an unremarkable change", () => inDir((dir) => {
    const file = evidence(dir, frozenOf(two));
    for (const [name, decision] of Object.entries({
      instant: first('d.result.hardReturnTime = "not an instant"'),
      verdict: first('d.result.verdict = "maybe"'),
      minutes: first("d.result.usableMinutes = null"),
      result: first("delete d.result"),
      rules: first("d.rulesApplied = null"),
      version: first('d.engineVersion = "someone-else"'),
    })) {
      const r = cli(dir, ["--export", file, "--previous-engine", API_DIR, "--candidate-engine", engine(dir, name, { version: NEXT_ENGINE, decision })]);
      assert.equal(r.status, 1, `${name}: ${r.text}`);
      assert.deepEqual(r.json.comparison.failed, [{ row: handleOf(two[0]!), engine: "candidate", error: "incompatible decision output" }], name);
      assert.equal(r.json.comparison.comparable, 1, `${name}: the other row is still compared`);
    }
  }));

  it("an engine whose replay summary is malformed or contradicts its rows is refused with a report", () => inDir((dir) => {
    const file = evidence(dir, frozenOf(two));
    for (const [name, replay] of Object.entries({
      missing: "return undefined",
      hidden: 's.results[0] = { ...s.results[0], status: "mismatch", mismatchedFields: ["verdict"] }',
      status: 's.results[0] = { ...s.results[0], status: "fine" }',
      dropped: "s.results.pop()",
    })) {
      const r = cli(dir, ["--export", file, "--candidate-engine", engine(dir, name, { replay })]);
      assert.equal(r.status, 2, `${name}: ${r.text}`);
    }
  }));

  it("a mistyped, valueless or repeated option is refused, never silently dropped", () => inDir((dir) => {
    const file = evidence(dir, frozenOf(two));
    assert.equal(cli(dir, ["--export", file, "--expect-rows", "2"]).status, 0, "control");
    for (const args of [["--expected-rows", "9"], ["--expect-sha256"], ["--expect-rows", "two"], ["--expect-rows", "2", "--expect-rows", "9"], ["--require-replay-al"], [marker]]) {
      assert.equal(cli(dir, [...args, "--export", file]).status, 2, args.join(" "));
    }
  }));

  it("the producer's rows, sha256 and sessions are enforced, and an owner export cannot omit them", () => inDir((dir) => {
    const frozen = frozenOf(two), file = evidence(dir, frozen);
    const good = ["--expect-rows", "2", "--expect-sha256", frozen.cohortSha256, "--expect-sessions", String(frozen.counts.sessions)];
    assert.equal(cli(dir, ["--export", file, ...good]).status, 0);
    // One row lost, then honestly refrozen: only the producer's figures can tell.
    const short = evidence(dir, frozenOf(two.slice(0, 1)), "short.json");
    assert.equal(cli(dir, ["--export", short]).status, 0, "control: internally consistent");
    const refused = cli(dir, ["--export", short, ...good]);
    assert.equal(refused.status, 2);
    assert.deepEqual(refused.json.evidence.problems.map((p: any) => p.problem).sort(), ["cohort sha256 is not the producer's", "row count is not the producer's", "session count is not the producer's"]);
    assert.equal(cli(dir, ["--export", file, "--expect-sessions", "9"]).status, 2);
    // The banner is what is under test: these rows are synthetic, and the file is discarded.
    const owned = evidence(dir, frozenOf(two, { origin: "owner-export" }), "owned.json");
    const ownedSha = JSON.parse(readFileSync(owned, "utf8")).cohortSha256;
    const figures = ["--expect-rows", "2", "--expect-sha256", ownedSha];
    assert.equal(cli(dir, ["--export", owned, "--require-replay-all"]).status, 2, "without the producer's figures");
    assert.equal(cli(dir, ["--export", owned, ...figures]).status, 2, "without --require-replay-all");
    assert.equal(cli(dir, ["--export", owned, ...figures, "--require-replay-all"]).status, 0);
  }));

  it("a refusal names each problem and its row number, and nothing from the file", () => inDir((dir) => {
    const twice = frozenOf([...ROWS.slice(0, 3), ROWS[2]!]);
    const dup = cli(dir, ["--export", evidence(dir, twice)]);
    assert.equal(dup.status, 2);
    assert.deepEqual(dup.json.evidence.problems.find((p: any) => p.problem === "snapshot appears twice"), { problem: "snapshot appears twice", rows: [3] });
    const altered = JSON.parse(JSON.stringify(frozenOf(two)));
    altered.rows[1].row.usable_minutes += 5;
    assert.deepEqual(cli(dir, ["--export", evidence(dir, altered)]).json.evidence.problems.find((p: any) => /own sha256/.test(p.problem)).rows, [1]);
    const whole = stableJson(frozenOf(two));
    assert.equal(cli(dir, ["--export", evidence(dir, whole.slice(0, Math.floor(whole.length / 2)))]).status, 2, "a truncated file");
    const named = two.map((r, i) => (i === 0 ? { ...r, inputs: { ...(r.inputs as object), contactEmail: marker } } : r));
    const priv = cli(dir, ["--export", evidence(dir, frozenOf(named))]);
    assert.equal(priv.status, 2, "a camelCase private key");
    assert.deepEqual(priv.json.evidence.problems, [{ problem: "keys that look private", rows: [0] }]);
    const label = cli(dir, ["--export", evidence(dir, frozenOf(two.map((r) => ({ ...r, engine_version: `x ${marker}` }))))]);
    assert.equal(label.status, 2, "free text in a version column would be printed");
  }));

  it("truncated stored inputs are a finding, not another engine's row", () => inDir((dir) => {
    const { engineVersion: _gone, ...cut } = two[0]!.inputs as Record<string, unknown>;
    const r = cli(dir, ["--export", evidence(dir, frozenOf([{ ...two[0]!, inputs: cut }, two[1]!]))]);
    assert.equal(r.status, 1, r.text);
    assert.deepEqual(r.json.inputVersionMismatch, [handleOf(two[0]!)]);
  }));

  it("keeps every finding when there are several, a vacuous replay included", () => inDir((dir) => {
    const session = ROWS.find((r) => ROWS.filter((x) => x.session_id === r.session_id).length > 1)!.session_id;
    const old = ROWS.filter((r) => r.session_id === session).slice(0, 2).map((r) => ({ ...r, engine_version: "2026.09.22-1", inputs: { ...(r.inputs as object), engineVersion: "2026.09.22-1" } }));
    old[1] = { ...old[1]!, user_id: travellerIdOf("traveller-13") };
    const r = cli(dir, ["--export", evidence(dir, frozenOf(old)), "--require-replay-all"]);
    assert.equal(r.status, 1);
    assert.equal(r.json.owner.violations.length, 1);
    assert.equal(r.json.findings.length, 3, JSON.stringify(r.json.findings));
  }));

  it("DST and overnight decisions replay to the same report in every host time zone", () => inDir((dir) => {
    assert.ok(DST.length >= 10);
    const file = evidence(dir, frozenOf(DST));
    const reports = ["UTC", "America/New_York", "Asia/Kathmandu", "Pacific/Kiritimati"].map((TZ) => cli(dir, ["--export", file, "--previous-engine", API_DIR], { TZ }));
    for (const r of reports) { assert.equal(r.status, 0, r.text); assert.equal(r.text, reports[0]!.text); }
    assert.equal(reports[0]!.json.comparison.comparable, DST.length);
  }));

  it("freeze takes the window as instants: offsets agree, the end is exclusive, impossible or zoneless times are refused", () => inDir((dir) => {
    const rowsFile = evidence(dir, DST, "rows.json");
    let n = 0;
    const freeze = (from: string, to: string, counted = DST.length, collected = "2026-12-17T00:00:00Z") => {
      const out = path.join(dir, `out-${n += 1}.json`);
      const r = cli(dir, ["freeze", "--origin", "synthetic-lab", "--rows", rowsFile, "--counted-rows", String(counted), "--from", from, "--to", to, "--label", marker, "--writer-revision", "test", "--collected-at", collected, "--out", out]);
      assert.equal(existsSync(out), r.status === 0, "a refused export leaves no frozen file");
      return r;
    };
    const ok = freeze("2026-03-01T00:00:00Z", "2026-12-01T00:00:00Z");
    assert.equal(ok.status, 0, ok.text);
    const start = DST[0]!.computed_at, last = DST[DST.length - 1]!.computed_at;
    const plus14 = `${new Date(Date.parse(start) + 14 * 3_600_000).toISOString().slice(0, 19)}+14:00`;
    assert.equal(freeze(plus14, "2026-12-01T00:00:00Z").status, 0, "the start is inclusive, in any offset");
    const end = freeze(start, last);
    assert.equal(end.status, 2, "a decision exactly at --to is outside");
    assert.ok(end.json.evidence.problems.some((p: any) => p.problem === "outside the declared window"));
    assert.equal(freeze("2026-03-01T00:00:00Z", "2026-12-01T00:00:00Z", DST.length + 1).status, 2, "a lost row");
    assert.equal(freeze("2026-02-30T00:00:00Z", "2026-12-01T00:00:00Z").status, 2, "30 February");
    assert.equal(freeze("2026-03-01T00:00:00Z", "2026-12-01T00:00:00Z", DST.length, "2026-11-31T00:00:00Z").status, 2, "31 November");
    assert.equal(freeze("2026-03-01T00:00:00", "2026-12-01T00:00:00Z").status, 2, "no zone");
  }));

  it("more usable time under the same deadline and verdict needs its own review, recorded apart from regressions", () => inDir((dir) => {
    const file = evidence(dir, frozenOf(two));
    const run = (name: string, decision: string, list?: unknown) => cli(dir, ["--export", file, "--previous-engine", API_DIR, "--candidate-engine", engine(dir, name, { version: NEXT_ENGINE, decision }),
      ...(list ? ["--accept", evidence(dir, list, "accept.json")] : [])]);
    const more = run("more", first("d.result.usableMinutes += 15"));
    assert.equal(more.status, 1, more.text);
    const [increase] = more.json.comparison.usableTimeIncreases;
    assert.deepEqual([increase.row, increase.byMinutes, increase.reviewed], [handleOf(two[0]!), 15, false]);
    assert.deepEqual(more.json.comparison.regressions, [], "an increase alone is not a regression");
    assert.deepEqual(more.json.findings, ["1 usable-time increase(s) not reviewed"]);
    const review = [{ row: increase.row, outcome: increase.outcomeSha256, reason: "synthetic review of this case" }];
    assert.equal(run("more", first("d.result.usableMinutes += 15"), review).status, 0);
    assert.equal(run("evenmore", first("d.result.usableMinutes += 16"), review).status, 1, "one more minute is another result");
    const less = run("less", first("d.result.usableMinutes -= 15"));
    assert.equal(less.status, 0, "control: less usable time is conservative");
    assert.deepEqual(less.json.comparison.usableTimeIncreases, []);
    const both = run("both", LATER(20) + first("d.result.usableMinutes += 20"));
    assert.equal(both.json.comparison.regressions.length, 1);
    assert.deepEqual(both.json.comparison.usableTimeIncreases, [], "a later deadline is read as the regression it is");
  }));

  it("a stored decision whose engine was not supplied blocks, with or without the option", () => inDir((dir) => {
    const old = { ...two[1]!, engine_version: "2026.09.22-1", inputs: { ...(two[1]!.inputs as object), engineVersion: "2026.09.22-1" } };
    const file = evidence(dir, frozenOf([two[0]!, old]));
    for (const option of [[], ["--require-replay-all"]]) {
      const r = cli(dir, ["--export", file, ...option]);
      assert.equal(r.status, 1, r.text);
      assert.deepEqual(r.json.unreplayed.map((u: any) => u.row), [handleOf(old)]);
    }
  }));

  it("exact times and the export digest are written only to a separate restricted audit report", () => inDir((dir) => {
    const frozen = frozenOf(two), file = evidence(dir, frozen), audit = path.join(dir, "audit");
    const r = cli(dir, ["--export", file, "--previous-engine", API_DIR, "--candidate-engine", engine(dir, "later", { version: NEXT_ENGINE, decision: LATER(20) }), "--audit-report", audit]);
    assert.equal(r.status, 1);
    assert.deepEqual(readdirSync(audit).sort(), ["audit.json", "audit.txt"]);
    const text = readFileSync(path.join(audit, "audit.txt"), "utf8"), json = JSON.parse(readFileSync(path.join(audit, "audit.json"), "utf8"));
    assert.match(text, /^RESTRICTED/);
    assert.equal(json.restricted.cohortSha256, frozen.cohortSha256);
    assert.ok(text.includes(frozen.cohortSha256) && text.includes(two[0]!.computed_at));
    const [changed] = json.restricted.decisions;
    assert.equal(changed.row, handleOf(two[0]!));
    assert.equal(Date.parse(changed.candidateReturnBy) - Date.parse(changed.previousReturnBy), 20 * 60_000);
    assert.deepEqual(json.findings, r.json.findings, "both reports carry the same findings");
    for (const id of [marker, two[0]!.user_id, two[0]!.session_id, two[0]!.snapshot_id]) assert.ok(!text.includes(id) && !JSON.stringify(json).includes(id), "the audit report still carries no raw identifier");
    if (process.platform !== "win32") {
      assert.equal(statSync(audit).mode & 0o077, 0);
      for (const n of readdirSync(audit)) assert.equal(statSync(path.join(audit, n)).mode & 0o077, 0);
    }
    for (const inside of [path.join(dir, "report"), path.join(dir, "report", "audit")]) {
      assert.equal(cli(dir, ["--export", file, "--audit-report", inside]).status, 2, "the restricted report may not sit in the shared one");
      assert.equal(existsSync(path.join(inside, "audit.json")), false);
    }
  }));

  // ── several historical engines ─────────────────────────────────────────────
  type Pair = readonly [engineVersion: string, feasibilityVersion: string];
  const V1: Pair = ["2098.01.01-1", "2098.01.01-1"], V2: Pair = ["2098.02.01-1", "2098.01.01-1"], V2B: Pair = ["2098.02.01-1", "2098.02.02-1"];
  const NOW: Pair = [LAYOVER_ENGINE_VERSION, LAYOVER_FEASIBILITY_VERSION];
  /** The same decision as the named version would have stored it: its own tags, hash and snapshot. */
  const writtenBy = (r: CohortRow, [engineVersion, feasibilityVersion]: Pair): CohortRow => {
    const inputs = { ...(r.inputs as object), engineVersion, feasibilityVersion };
    const input_hash = feasibilityInputHash(inputs as never);
    return { ...r, engine_version: engineVersion, feasibility_version: feasibilityVersion, inputs, input_hash, snapshot_id: snapshotIdFor(r.session_id, input_hash) };
  };
  const ordered = (rows: CohortRow[]) => [...rows].sort((a, b) => Date.parse(a.computed_at) - Date.parse(b.computed_at) || (a.snapshot_id < b.snapshot_id ? -1 : 1));

  /** A stand-in historical tree. `legacy` leaves out stored replay, as trees before 2026-10-14 do. */
  function past(dir: string, name: string, pair: Pair, o: { legacy?: boolean; certify?: string; replay?: string; noLedger?: boolean; top?: string } = {}) {
    const root = path.join(dir, name), at = path.join(root, "src/services/airport");
    mkdirSync(at, { recursive: true });
    writeFileSync(path.join(root, "package.json"), '{"type":"module"}');
    const real = (f: string) => JSON.stringify(pathToFileURL(path.join(API_DIR, "src/services/airport", f)).href);
    const [ev, fv] = pair.map((v) => JSON.stringify(v));
    writeFileSync(path.join(at, "LayoverSafetyEngine.ts"), `export const LAYOVER_ENGINE_VERSION = ${ev};\n${o.top ?? ""}\n`);
    writeFileSync(path.join(at, "LayoverFeasibility.ts"), `import * as real from ${real("LayoverFeasibility.ts")};
export const LAYOVER_FEASIBILITY_VERSION = ${fv};
export const feasibilityInputHash = real.feasibilityInputHash;
export const feasibilityInputs = (...a: any[]) => ({ ...(real.feasibilityInputs as any)(...a), engineVersion: ${ev}, feasibilityVersion: ${fv} });
export const certifyFeasibility = (inputs: any) => { const d: any = structuredClone(real.certifyFeasibility(inputs)); ${o.certify ?? ""}; return d; };\n`);
    if (!o.noLedger) writeFileSync(path.join(at, "layoverLedger.ts"), `import * as real from ${real("layoverLedger.ts")};
export const LAYOVER_LEDGER_VERSION = real.LAYOVER_LEDGER_VERSION;
export const snapshotIdFor = real.snapshotIdFor;
export const decisionRecordFor = real.decisionRecordFor;\n`);
    // Native stored replay under this tree's own version: the REAL comparator over the row's facts.
    writeFileSync(path.join(at, "layoverReplay.ts"), o.legacy ? "export const replayLedger = () => { throw new Error('not stored replay'); };\n" : `import * as real from ${real("layoverReplay.ts")};
import { feasibilityInputHash } from ${real("LayoverFeasibility.ts")};
import { snapshotIdFor } from ${real("layoverLedger.ts")};
export const replayStoredComputations = (rows: any[]) => {
  const s: any = real.replayStoredComputations(rows.map((r) => {
    if (r.engine_version !== ${ev}) return { ...r, engine_version: "other" };
    if (r.feasibility_version !== ${fv}) return { ...r, engine_version: ${JSON.stringify(NOW[0])}, feasibility_version: "other", inputs: null };
    const inputs = { ...r.inputs, engineVersion: ${JSON.stringify(NOW[0])}, feasibilityVersion: ${JSON.stringify(NOW[1])} };
    const hash = feasibilityInputHash(inputs), own = feasibilityInputHash(r.inputs);
    return { ...r, engine_version: ${JSON.stringify(NOW[0])}, feasibility_version: ${JSON.stringify(NOW[1])}, inputs, input_hash: r.input_hash === own ? hash : r.input_hash, snapshot_id: r.snapshot_id === snapshotIdFor(r.session_id, own) ? snapshotIdFor(r.session_id, hash) : r.snapshot_id };
  }));
  s.results.forEach((x: any, i: number) => { x.snapshotId = rows[i].snapshot_id; });
  ${o.replay ?? ""}; return s; };\n`);
    return root;
  }

  // One session of four decisions, written by four engines, plus one more session.
  const four = ROWS.filter((r) => r.session_id === ROWS.find((x) => ROWS.filter((y) => y.session_id === x.session_id).length >= 4)!.session_id).slice(0, 4);
  const other = ROWS.find((r) => r.session_id !== four[0]!.session_id)!;
  const MIXED = ordered([writtenBy(four[0]!, V1), writtenBy(four[1]!, V2), writtenBy(four[2]!, V2B), four[3]!, writtenBy(other, V1)]);

  async function inDirAsync(fn: (dir: string) => Promise<void>): Promise<void> {
    const dir = mkdtempSync(path.join(tmpdir(), "layover-cli-case-"));
    try { await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  let runs = 0;
  /** `cli`, but several can run at once: each has its own report and temporary directory. */
  async function run(args: string[], o: { preload?: string; stop?: { signal: NodeJS.Signals; when: () => boolean }; report?: string; dir: string }) {
    const own = path.join(o.dir, `run-${runs += 1}`), report = o.report ?? path.join(own, "report");
    mkdirSync(own, { recursive: true });
    const preload = o.preload ? ["--require", o.preload] : [];
    const p = spawn(process.execPath, [...preload, "--import", "tsx/esm", "src/scripts/checkLayoverStoredReplay.ts", ...args, "--report", report], { cwd: API_DIR, env: { ...process.env, TMPDIR: own, TSX_DISABLE_CACHE: "1" } });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => { stdout += d; }); p.stderr.on("data", (d) => { stderr += d; });
    const watch = o.stop && setInterval(() => { if (!p.killed && o.stop!.when()) p.kill(o.stop!.signal); }, 25);
    const status = await new Promise<number | null>((done) => p.once("close", done));
    if (watch) clearInterval(watch);
    // SIGKILL cannot be caught, so its temporary directory is the one thing left to the operating system.
    if (o.stop?.signal === "SIGKILL") for (const n of readdirSync(own)) if (n.startsWith("layover-stored-replay-")) rmSync(path.join(own, n), { recursive: true });
    return inspect(own, report, { status, stdout, stderr });
  }
  const withEngines = (roots: string[]) => roots.flatMap((r) => ["--replay-engine", r]);
  const strip = (r: { text: string; json: unknown }) => ({ text: r.text, json: r.json });

  describe("several historical engines", { concurrency: 3 }, () => {
    it("one cohort, one session, four engines: every row counted once, in any registration order", () => inDirAsync(async (dir) => {
      const frozen = frozenOf(MIXED), file = evidence(dir, frozen), before = readFileSync(file, "utf8");
      const roots = [past(dir, "v1", V1), past(dir, "v2", V2, { legacy: true }), past(dir, "v2b", V2B)];
      const base = ["--export", file, "--expect-rows", "5", "--expect-sha256", frozen.cohortSha256, "--expect-sessions", "2", "--require-replay-all"];
      const [a, b, c] = await Promise.all([[0, 1, 2], [2, 0, 1], [1, 2, 0]].map((order) => run([...base, ...withEngines(order.map((i) => roots[i]!))], { dir })));
      assert.equal(a!.status, 0, a!.text);
      assert.deepEqual(strip(b!), strip(a!)); assert.deepEqual(strip(c!), strip(a!));
      const cover = a!.json.coverage;
      assert.deepEqual([cover.rows, cover.sessions, cover.replayed, cover.matched, cover.mismatched, cover.unreplayed], [5, 2, 5, 5, 0, 0]);
      assert.deepEqual(cover.byEngine.map((e: any) => [e.engineVersion, e.feasibilityVersion, e.rows]), [[...NOW, 1], [...V1, 2], [...V2, 1], [...V2B, 1]]);
      assert.deepEqual(a!.json.unreplayed, []);
      assert.equal(readFileSync(file, "utf8"), before, "the frozen cohort is read, never rewritten");
      assert.equal(a!.json.certification.eligible, false, "a synthetic cohort is never eligible");
    }));

    it("a missing engine, a right version with the wrong record format, and a tree that cannot replay all block", () => inDirAsync(async (dir) => {
      const file = evidence(dir, frozenOf(MIXED)), v1 = past(dir, "v1", V1), v2 = past(dir, "v2", V2), v2b = past(dir, "v2b", V2B);
      const [missing, wrongFormat, bare, empty] = await Promise.all([
        run(["--export", file, ...withEngines([v1, v2])], { dir }),
        run(["--export", file, ...withEngines([v1, v2, past(dir, "v3", [V2B[0], "2098.09.09-1"])])], { dir }),
        run(["--export", file, ...withEngines([v1, v2, v2b, past(dir, "bare", ["2097.01.01-1", "2097.01.01-1"], { legacy: true, noLedger: true })])], { dir }),
        run(["--export", file, ...withEngines([dir])], { dir }),
      ]);
      const gap = MIXED.find((r) => r.feasibility_version === V2B[1])!;
      for (const r of [missing!, wrongFormat!]) {
        assert.equal(r.status, 1, r.text);
        assert.deepEqual(r.json.unreplayed.map((u: any) => u.row), [handleOf(gap)]);
        assert.deepEqual([r.json.coverage.replayed, r.json.coverage.unreplayed], [4, 1]);
      }
      assert.equal(bare!.status, 2, "no ledger: it is refused, not given this tree's");
      assert.equal(empty!.status, 2);
    }));

    it("two engines for the same rows are refused, whether or not they are the same source", () => inDirAsync(async (dir) => {
      const file = evidence(dir, frozenOf(MIXED)), v1 = past(dir, "v1", V1);
      const [twice, conflict, asPrevious, asCandidate] = await Promise.all([
        run(["--export", file, ...withEngines([v1, v1])], { dir }),
        run(["--export", file, ...withEngines([v1, past(dir, "v1x", V1, { top: "export const edited = 1;" })])], { dir }),
        run(["--export", file, "--previous-engine", v1, ...withEngines([v1])], { dir }),
        run(["--export", file, ...withEngines([API_DIR])], { dir }),
      ]);
      for (const r of [twice!, conflict!, asPrevious!, asCandidate!]) { assert.equal(r.status, 2, r.text); assert.match(r.text, /registered twice/); assert.equal(r.json.coverage, undefined, "nothing was replayed"); }
      assert.match(twice!.text, /from the same source/);
      assert.match(conflict!.text, /from two different sources/);
    }));

    it("a crash, an incomplete or miscounted result, a clock read or an answer for another engine's row refuses the run", () => inDirAsync(async (dir) => {
      const file = evidence(dir, frozenOf(MIXED));
      const bad: Record<string, Parameters<typeof past>[3]> = {
        crash: { replay: "process.exit(3)" },
        killed: { replay: 'process.kill(process.pid, "SIGKILL")' },
        silent: { replay: "process.exit(0)" },
        dropped: { replay: "s.results.pop()" },
        miscounted: { replay: "s.matched += 1; s.replayed += 1" },
        reordered: { replay: "s.results.reverse()" },
        greedy: { replay: 's.results.forEach((r: any) => { r.status = "match"; r.refusal = null; }); s.matched = s.replayed = rows.length; s.refused = 0; s.refusalsByReason = {}' },
        clock: { replay: "Date.now()" },
      };
      const names = Object.keys(bad);
      for (let i = 0; i < names.length; i += 4) {
        await Promise.all(names.slice(i, i + 4).map(async (name) => {
          const r = await run(["--export", file, ...withEngines([past(dir, name, V1, bad[name])])], { dir });
          assert.equal(r.status, 2, `${name}: ${r.text}`);
          assert.equal(r.json.certification.eligible, false);
        }));
      }
    }));

    it("a changed historical decision is found natively and through the adapter; the wrong rules cannot pass", () => inDirAsync(async (dir) => {
      const altered = MIXED.map((r) => (r.engine_version === V1[0] && r.session_id === other.session_id ? { ...r, hard_return_time: new Date(Date.parse(r.hard_return_time) + 15 * 60_000).toISOString() } : r));
      const rest = withEngines([past(dir, "v2", V2), past(dir, "v2b", V2B)]);
      const file = evidence(dir, frozenOf(altered)), honest = evidence(dir, frozenOf(MIXED), "honest.json");
      const [native, legacy, wrong] = await Promise.all([
        run(["--export", file, ...rest, ...withEngines([past(dir, "n", V1)])], { dir }),
        run(["--export", file, ...rest, ...withEngines([past(dir, "a", V1, { legacy: true })])], { dir }),
        // The right version tags over different arithmetic: every row it answers for is a mismatch.
        run(["--export", honest, ...rest, ...withEngines([past(dir, "w", V1, { legacy: true, certify: "d.envelope.usableMinutes += 1" })])], { dir }),
      ]);
      const changed = altered.find((r) => r.session_id === other.session_id)!;
      for (const r of [native!, legacy!]) {
        assert.equal(r.status, 1, r.text);
        assert.match(r.text, new RegExp(`MISMATCH ${handleOf(changed)}: hard_return_time`));
        assert.deepEqual([r.json.coverage.matched, r.json.coverage.mismatched], [4, 1]);
      }
      assert.equal(wrong!.status, 1);
      assert.deepEqual([wrong!.json.coverage.matched, wrong!.json.coverage.mismatched], [3, 2]);
    }));

    it("historical coverage leaves the comparison and its reviews alone, and a stale review stays stale", () => inDirAsync(async (dir) => {
      const rows = ordered([two[0]!, two[1]!, writtenBy(other, V1)]), file = evidence(dir, frozenOf(rows)), v1 = past(dir, "v1", V1);
      const compare = (candidate: string, extra: string[] = []) => run(["--export", file, "--previous-engine", API_DIR, "--candidate-engine", candidate, ...extra], { dir });
      const later = engine(dir, "later", { version: NEXT_ENGINE, decision: LATER(20) });
      const [without, withV1] = await Promise.all([compare(later), compare(later, withEngines([v1]))]);
      assert.deepEqual(withV1!.json.comparison, without!.json.comparison, "same comparison, same outcome digests");
      assert.equal(without!.json.coverage.unreplayed, 1);
      assert.equal(withV1!.json.coverage.unreplayed, 0);
      const list = evidence(dir, [{ row: handleOf(two[0]!), outcome: without!.json.comparison.changes[0].outcomeSha256, reason: "synthetic review of this case" }], "accept.json");
      const [reviewed, stale] = await Promise.all([
        compare(later, [...withEngines([v1]), "--accept", list]),
        compare(engine(dir, "later45", { version: NEXT_ENGINE, decision: LATER(45) }), [...withEngines([v1]), "--accept", list]),
      ]);
      assert.equal(reviewed!.status, 0, reviewed!.text);
      assert.equal(stale!.status, 1);
      assert.equal(stale!.json.comparison.acceptances.stale, 1);
    }));

    it("preflight names required and missing engines and replays nothing", () => inDirAsync(async (dir) => {
      const file = evidence(dir, frozenOf(MIXED));
      const noisy = past(dir, "v1", V1, { replay: "throw new Error('replayed')" });
      const [short, full] = await Promise.all([
        run(["preflight", "--export", file, ...withEngines([noisy])], { dir }),
        run(["preflight", "--export", file, ...withEngines([noisy, past(dir, "v2", V2, { legacy: true }), past(dir, "v2b", V2B)])], { dir }),
      ]);
      assert.equal(short!.status, 1, short!.text);
      assert.deepEqual(short!.json.engines.required.filter((q: any) => !q.supplied).map((q: any) => [q.engineVersion, q.feasibilityVersion, q.rows]), [[...V2, 1], [...V2B, 1]]);
      assert.equal(full!.status, 0, full!.text);
      for (const r of [short!, full!]) { assert.equal(r.json.coverage, undefined); assert.equal(r.json.replay, undefined); assert.equal(r.json.certification.eligible, false); }
      const cut = await run(["preflight", "--export", evidence(dir, "{", "cut.json")], { dir });
      assert.equal(cut.status, 2, "the evidence is verified first");
    }));

    it("an owner export does not certify on an engine source nobody verified", () => inDirAsync(async (dir) => {
      const rows = ordered([two[0]!, writtenBy(other, V1)]), frozen = frozenOf(rows, { origin: "owner-export" }), file = evidence(dir, frozen);
      const figures = ["--expect-rows", "2", "--expect-sha256", frozen.cohortSha256, "--require-replay-all"];
      const own = frozenOf([two[0]!], { origin: "owner-export" });
      const [unlisted, control] = await Promise.all([
        run(["--export", file, ...figures, ...withEngines([past(dir, "v1", V1)])], { dir }),
        run(["--export", evidence(dir, own, "own.json"), "--expect-rows", "1", "--expect-sha256", own.cohortSha256, "--require-replay-all"], { dir }),
      ]);
      assert.equal(unlisted!.status, 1, unlisted!.text);
      assert.equal(unlisted!.json.coverage.matched, 2, "the rows do replay; the source is what is unproven");
      assert.match(unlisted!.json.findings.join(), /not in the verified register/);
      assert.equal(control!.status, 0, control!.text);
      assert.equal(control!.json.certification.eligible, true);
    }));

    it("refuses a replay if scratch removal fails, retries at exit and keeps the path private", () => inDirAsync(async (dir) => {
      const frozen = frozenOf(two, { origin: "owner-export" });
      const file = evidence(dir, frozen);
      const preload = path.join(dir, "busy.cjs"), audit = path.join(dir, "audit");
      // Only the test CLI loads this. Simulate a late file appearing during removal.
      writeFileSync(preload, `
        const fs = require("node:fs"), remove = fs.rmSync;
        fs.rmSync = function(file, ...rest) {
          if (require("node:path").basename(file).startsWith("layover-stored-replay-")) {
            fs.rmSync = remove;
            require("node:module").syncBuiltinESMExports();
            throw Object.assign(new Error("directory not empty: " + file), { code: "ENOTEMPTY" });
          }
          return remove.call(this, file, ...rest);
        };
        require("node:module").syncBuiltinESMExports();
      `);
      const result = await run(["--export", file, "--expect-rows", "2", "--expect-sha256", frozen.cohortSha256, "--require-replay-all", "--audit-report", audit], { dir, preload });
      assert.equal(result.status, 2);
      assert.match(result.text, /temporary replay files/);
      const restricted = JSON.parse(readFileSync(path.join(audit, "audit.json"), "utf8"));
      for (const report of [result.json, restricted]) {
        assert.equal(report.exit.code, 2);
        assert.equal(report.certification.eligible, false);
        assert.ok(!JSON.stringify(report).includes(dir));
      }
    }));

    for (const scenario of ["SIGTERM", "SIGKILL", "report", "cleanup"] as const) {
      const repeat = scenario === "report" || scenario === "cleanup";
      const title = repeat ? `repeated SIGTERM during ${scenario} preserves refusal and removes scratch files`
        : `a stopped run leaves INCOMPLETE or a refusal, never the previous run's pass (${scenario})`;
      it(title, () => inDirAsync(async (dir) => {
        const file = evidence(dir, frozenOf(two));
        const slow = (name: string) => { const mark = path.join(dir, `${name}.started`); return { mark, root: engine(dir, name, { version: NEXT_ENGINE, replay: `require("node:fs").writeFileSync(${JSON.stringify(mark)}, "x"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000)` }) }; };
        const signal = scenario === "SIGKILL" ? "SIGKILL" : "SIGTERM";
        const report = path.join(dir, `report-${signal}`), audit = path.join(dir, `audit-${signal}`);
        const good = await run(["--export", file, "--audit-report", audit], { dir, report });
        assert.equal(good.status, 0, good.text);
        const { mark, root } = slow(signal);
        // The stand-in is ESM; give it `require`.
        const replayFile = path.join(root, "src/services/airport/layoverReplay.ts");
        writeFileSync(replayFile, `import { createRequire } from "node:module"; const require = createRequire(import.meta.url);\n${readFileSync(replayFile, "utf8")}`);
        // Deliver the second real signal inside the synchronous shutdown work.
        // Only the CLI under test loads this hook. No timer races or production test switches.
        const marker = path.join(dir, "second-signal");
        const preload = repeat ? path.join(dir, "interrupt.cjs") : undefined;
        if (preload) {
          writeFileSync(preload, `
            const fs = require("node:fs");
            const method = ${JSON.stringify(scenario === "report" ? "writeFileSync" : "rmSync")};
            const original = fs[method];
            fs[method] = function(file, data, ...rest) {
              const ready = method === "writeFileSync"
                ? String(data).includes("interrupted before it finished")
                : require("node:path").basename(file).startsWith("layover-stored-replay-");
              if (ready) {
                fs[method] = original;
                require("node:module").syncBuiltinESMExports();
                fs.writeFileSync(${JSON.stringify(marker)}, "sent");
                process.kill(process.pid, "SIGTERM");
              }
              return original.call(this, file, data, ...rest);
            };
            require("node:module").syncBuiltinESMExports();
          `);
        }
        const stopped = await run(["--export", file, "--candidate-engine", root, "--audit-report", audit], { dir, report, preload, stop: { signal, when: () => existsSync(mark) } });
        if (repeat) assert.ok(existsSync(marker), "the second signal was triggered");
        assert.equal(stopped.status, signal === "SIGKILL" ? null : 2);
        assert.notEqual(stopped.json.exit.code, 0);
        assert.equal(stopped.json.certification.eligible, false);
        const restricted = JSON.parse(readFileSync(path.join(audit, "audit.json"), "utf8"));
        assert.equal(restricted.exit.code, stopped.json.exit.code);
        assert.equal(restricted.certification.eligible, false);
        if (signal === "SIGTERM") assert.equal(stopped.json.exit.code, 2);
        assert.doesNotMatch(stopped.text + readFileSync(path.join(audit, "audit.txt"), "utf8"), /exit 0|eligible for/);
        assert.match(stopped.text, signal === "SIGKILL" ? /^INCOMPLETE/ : /interrupted before it finished/);
      }));
    }

    it("an engine's own error text reaches neither report", () => inDirAsync(async (dir) => {
      const file = evidence(dir, frozenOf(two)), audit = path.join(dir, "audit");
      const r = await run(["--export", file, "--previous-engine", API_DIR, "--candidate-engine", engine(dir, "throws", { version: NEXT_ENGINE, decision: first('throw new Error("cannot read /private/place")') }), "--audit-report", audit], { dir });
      assert.equal(r.status, 1);
      assert.deepEqual(r.json.comparison.failed, [{ row: handleOf(two[0]!), engine: "candidate", error: "decision failed" }]);
      assert.doesNotMatch(r.text + JSON.stringify(r.json) + readFileSync(path.join(audit, "audit.json"), "utf8"), /cannot read|private\/place/);
    }));
  });

  describe("a version pair with two rule sets, split at the deployment boundary", { concurrency: 3 }, () => {
    const TWO_RULES: Pair = ["2026.09.22-1", "2026.10.06-1"];
    const listed = (ruleSet: 1 | 2) => HISTORICAL_ENGINES.filter((e) => e.engineVersion === TWO_RULES[0] && e.feasibilityVersion === TWO_RULES[1] && e.ruleSet === ruleSet).map((e) => e.source);
    const pairRows = ordered([...ROWS].map((r) => writtenBy(r, TWO_RULES)));
    const times = [...new Set(pairRows.map((r) => r.computed_at))];
    const mid = times[Math.floor(times.length / 2)]!, prior = times[Math.floor(times.length / 2) - 1]!;
    const boundary = (over: Record<string, unknown> = {}): DeploymentBoundary => ({
      format: "rumazi.layover.deployment-boundary/1", record: marker, confirmedBy: marker, engineVersion: TWO_RULES[0], feasibilityVersion: TWO_RULES[1],
      before: { lastServedAt: prior, sources: listed(1).slice(0, 1) }, after: { firstServedAt: mid, sources: listed(2).slice(0, 1) }, noOverlap: true, noRollback: true, ...over,
    } as DeploymentBoundary);

    it("a record that leaves any doubt about who served is refused", () => {
      assert.deepEqual(boundaryProblems(boundary()), []);
      const b = boundary();
      for (const [name, over] of Object.entries({
        overlap: { noOverlap: false }, rollback: { noRollback: false }, unsaid: { noRollback: undefined }, extra: { note: "x" }, unsourced: { record: "" }, unconfirmed: { confirmedBy: " " },
        crossed: { before: { ...b.before, lastServedAt: mid }, after: { ...b.after, firstServedAt: prior } }, touching: { before: { ...b.before, lastServedAt: mid } },
        dayOnly: { after: { ...b.after, firstServedAt: "2026-10-10" } }, noSuchDay: { before: { ...b.before, lastServedAt: "2026-02-30T00:00:00Z" } },
        noBuild: { before: { ...b.before, sources: [] } }, unknownBuild: { before: { ...b.before, sources: ["0".repeat(64)] } }, mixedBuilds: { before: { ...b.before, sources: [listed(1)[0], listed(2)[0]] } },
        reversed: { before: { ...b.before, sources: b.after.sources }, after: { ...b.after, sources: b.before.sources } },
        sameRules: { after: { ...b.after, sources: b.before.sources } }, otherPair: { feasibilityVersion: "2026.10.04-1" },
      })) assert.ok(boundaryProblems(boundary(over)).length > 0, name);
      assert.ok(boundaryProblems(null).length > 0);
    });

    it("every row goes to exactly one side, and a row at the boundary refuses the split", () => {
      const original = frozenOf(pairRows), before = stableJson(original), split = splitCohort(original, boundary());
      assert.ok(split.ok);
      assert.deepEqual([...split.before.rows, ...split.after.rows].map((e) => e.sha256).sort(), original.rows.map((e) => e.sha256).sort());
      assert.ok(split.before.rows.every((e) => e.row.computed_at < mid) && split.after.rows.every((e) => e.row.computed_at >= mid));
      for (const f of [split.before, split.after]) assert.deepEqual(verifyFrozenCohort(f), []);
      assert.equal(new Set([original.cohortSha256, split.before.cohortSha256, split.after.cohortSha256]).size, 3);
      assert.equal(stableJson(original), before, "the original is untouched");
      assert.deepEqual(splitCohort(original, boundary()), split, "deterministic");
      const early = new Date(Date.parse(prior) - 1).toISOString();
      assert.equal(sideOf(boundary({ before: { lastServedAt: early, sources: listed(1) } }), prior), null);
      assert.equal(splitCohort(original, boundary({ before: { lastServedAt: early, sources: listed(1) } })).ok, false, "a row while neither build served");
      assert.equal(splitCohort(original, boundary({ before: { lastServedAt: "2030-01-01T00:00:00Z", sources: listed(1) }, after: { firstServedAt: "2030-01-02T00:00:00Z", sources: listed(2) } })).ok, false, "nothing to split");
      assert.equal(splitCohort(split.before, boundary()).ok, false, "a part is not split again");
    });

    it("without a record, across the boundary, or with an engine the record does not name, matching rows stay blocked", () => inDirAsync(async (dir) => {
      const owned = frozenOf(pairRows, { origin: "owner-export" }), file = evidence(dir, owned), record = evidence(dir, boundary(), "record.json"), passes = past(dir, "passes", TWO_RULES);
      const figures = ["--expect-rows", String(owned.counts.rows), "--expect-sha256", owned.cohortSha256];
      const split = await run(["split", "--export", file, ...figures, "--deployment-record", record, "--out-before", path.join(dir, "b.json"), "--out-after", path.join(dir, "a.json")], { dir });
      assert.equal(split.status, 0, split.text);
      assert.equal(readFileSync(file, "utf8"), stableJson(owned));
      const b = JSON.parse(readFileSync(path.join(dir, "b.json"), "utf8"));
      const [none, spans, wrong, again, doubtful] = await Promise.all([
        run(["--export", file, ...figures, "--require-replay-all", ...withEngines([passes])], { dir }),
        run(["--export", file, ...figures, "--require-replay-all", "--deployment-record", record, ...withEngines([passes])], { dir }),
        run(["--export", path.join(dir, "b.json"), "--expect-rows", String(b.counts.rows), "--expect-sha256", b.cohortSha256, "--require-replay-all", "--deployment-record", record, ...withEngines([passes])], { dir }),
        run(["split", "--export", file, ...figures, "--deployment-record", record, "--out-before", path.join(dir, "new.json"), "--out-after", path.join(dir, "a.json")], { dir }),
        run(["--export", file, ...figures, "--require-replay-all", "--deployment-record", evidence(dir, boundary({ noRollback: false }), "doubt.json"), ...withEngines([passes])], { dir }),
      ]);
      for (const [r, why] of [[none!, /no deployment record/], [spans!, /span the deployment boundary/], [wrong!, /not a build the record says was serving/]] as const) {
        assert.equal(r.status, 1, r.text);
        assert.equal(r.json.coverage.matched, r.json.coverage.rows, "every row matches: passing is not what settles it");
        assert.match(r.json.findings.join(), why);
        assert.equal(r.json.certification.eligible, false);
      }
      assert.equal(again!.status, 2);
      assert.equal(existsSync(path.join(dir, "new.json")), false, "no half of a failed split is left behind");
      assert.equal(doubtful!.status, 2);
    }));

    it("a part that passes is not eligible alone; both real audits together are", () => inDirAsync(async (dir) => {
      // This tree's own rows, so that every other certification requirement is really met.
      const own = [...new Set(ROWS.map((r) => r.computed_at))], cut = Math.floor(own.length / 2);
      const b = boundary({ before: { lastServedAt: own[cut - 1], sources: listed(1) }, after: { firstServedAt: own[cut], sources: listed(2) } });
      const owned = frozenOf(ROWS, { origin: "owner-export" }), split = splitCohort(owned, b);
      assert.ok(split.ok);
      const record = ["--deployment-record", evidence(dir, b, "record.json")];
      const figures = (f: FrozenCohort, name: string) => ["--export", evidence(dir, f, `${name}.json`), "--expect-rows", String(f.counts.rows), "--expect-sha256", f.cohortSha256, ...record];
      const [whole, ...parts] = await Promise.all([["whole", owned], ["before", split.before], ["after", split.after]].map(([name, f]) =>
        run([...figures(f as FrozenCohort, name as string), "--require-replay-all", "--audit-report", path.join(dir, `${name as string}-audit`)], { dir })));
      assert.deepEqual([whole!.status, whole!.json.certification.eligible], [0, true], whole!.text);
      for (const r of parts) {
        assert.equal(r.status, 0, r.text);
        assert.equal(r.json.certification.eligible, false);
        assert.equal(r.json.certification.blockedBy.length, 1, "being half is the only reason left");
        assert.match(r.json.certification.blockedBy[0], /one part of a split/);
      }
      const both = await run(["combine", ...figures(owned, "again"), "--before-audit", path.join(dir, "before-audit"), "--after-audit", path.join(dir, "after-audit")], { dir });
      assert.deepEqual([both.status, both.json.certification.eligible], [0, true], both.text);
    }));

    it("combined eligibility needs both parts, each finished, passing and bound to this original and record", () => inDirAsync(async (dir) => {
      const owned = frozenOf(pairRows, { origin: "owner-export" }), b = boundary(), split = splitCohort(owned, b);
      assert.ok(split.ok);
      const file = evidence(dir, owned), record = evidence(dir, b, "record.json");
      const HALF = "this cohort is one part of a split: eligibility needs both parts, through `combine`";
      const audit = (name: string, side: "before" | "after", change: (a: any) => void = () => {}) => {
        const n = split[side].counts.rows;
        const a = { part: side, command: "check:layover-stored-replay", audience: "restricted", complete: true, exit: { code: 0 }, certification: { eligible: false, blockedBy: [HALF] }, coverage: { rows: n, matched: n, mismatched: 0, unreplayed: 0 },
          engines: { supplied: [{ role: "candidate", sourceSha256: "c".repeat(64) }] }, restricted: { cohortSha256: split[side].cohortSha256, deploymentRecordSha256: sha256(stableJson(b)) } };
        change(a);
        mkdirSync(path.join(dir, name)); writeFileSync(path.join(dir, name, "audit.json"), JSON.stringify(a));
        return path.join(dir, name);
      };
      const before = audit("before", "before"), after = audit("after", "after");
      const combine = (x: string, y: string) => run(["combine", "--export", file, "--expect-rows", String(owned.counts.rows), "--expect-sha256", owned.cohortSha256, "--deployment-record", record, "--before-audit", x, "--after-audit", y], { dir });
      const compared = (side: "before" | "after", digest: string) => audit(side + digest, side, (a) => {
        a.comparison = {};
        a.engines.supplied.push({ role: "previous", sourceSha256: digest.repeat(64) });
      });
      const baseline = compared("before", "a");
      const cases: Array<[string, string, number]> = [
        [before, after, 0],
        [baseline, compared("after", "a"), 0],
        [baseline, compared("after", "b"), 1],
        [before, audit("wrongside", "after", (a) => { a.part = "before"; }), 2],
        [before, audit("nohalf", "after", (a) => { a.certification.blockedBy = []; }), 2],
        [before, audit("duplicate", "after", (a) => { a.engines.supplied.push(a.engines.supplied[0]); }), 1],
        [before, audit("failed", "after", (a) => { a.exit.code = 1; }), 1],
        [before, audit("mismatch", "after", (a) => { a.coverage.matched -= 1; a.coverage.mismatched = 1; }), 1],
        [before, audit("othertool", "after", (a) => { a.engines.supplied[0].sourceSha256 = "d".repeat(64); }), 1],
        [before, audit("onecompared", "after", (a) => { a.comparison = {}; }), 1],
        [before, before, 2],
        [before, audit("stopped", "after", (a) => { a.complete = false; }), 2],
        [before, audit("preflight", "after", (a) => { delete a.coverage; }), 2],
        [before, audit("otherrecord", "after", (a) => { a.restricted.deploymentRecordSha256 = "0"; }), 2],
      ];
      for (let i = 0; i < cases.length; i += 3) await Promise.all(cases.slice(i, i + 3).map(async ([x, y, code]) => {
        const r = await combine(x, y);
        assert.equal(r.status, code, `${path.basename(y)}: ${r.text}`);
        assert.equal(r.json.certification.eligible, code === 0, path.basename(y));
      }));
      const blocked = await combine(before, audit("unreviewed", "after", (a) => { a.certification.blockedBy.push("an open reason"); }));
      assert.deepEqual(blocked.json.certification, { eligible: false, blockedBy: ["an open reason"] }, "a part's own reason carries over");
    }));
  });

  describe("the compatibility adapter and the engine register", () => {
    const adapter = legacyEngine(currentSafety, currentFeasibility, currentLedger)!;
    const both = (rows: readonly unknown[]) => [adaptedReplay(adapter, rows as never), strictNativeReplay(rows as never, replayStoredComputations(rows as never))] as const;

    it("agrees with native replay on every synthetic decision", () => {
      const [adapted, native] = both([...ROWS, ...DST]);
      assert.deepEqual(adapted, native);
      assert.equal(native.matched, ROWS.length + DST.length);
    });

    it("agrees with native replay on every altered column, and neither lets one pass", () => {
      const change: Record<string, unknown> = {
        input_hash: "sha256:0", snapshot_id: "snap:0", computed_at: "2020-01-01T00:00:00.000Z", verdict: "maybe", confidence: "CERTAIN", buffer_percentile: "p99",
        cutoff_at: "2020-01-01T00:00:00.000Z", hard_return_time: "2020-01-01T00:00:00.000Z", total_buffer_min: -1, usable_minutes: -1, breakdown: {}, reason_codes: ["NONE_SUCH"], rules_applied: ["none.such"],
      };
      assert.deepEqual(Object.keys(change).sort(), [...REPLAY_COMPARED_COLUMNS].sort(), "every compared column is altered once");
      for (const [column, value] of Object.entries(change)) {
        const [adapted, native] = both(ROWS.map((r) => ({ ...r, [column]: value })));
        assert.deepEqual(adapted, native, column);
        assert.equal(native.matched, 0, column);
        assert.ok(native.results.every((r) => r.mismatchedFields.includes(column as never)), column);
      }
    });

    it("refuses an incomplete record as native replay does, and supplies nothing for it", () => {
      const r = two[0]!, inputs = r.inputs as Record<string, unknown>;
      const without = (k: string) => Object.fromEntries(Object.entries(inputs).filter(([x]) => x !== k));
      const incomplete: unknown[] = [null, [], "text", ...Object.keys(inputs).map(without), { ...inputs, session: { ...(inputs.session as object), departureTime: "soon" } }, { ...inputs, nowMs: null }].map((i) => ({ ...r, inputs: i }));
      incomplete.push({ ...r, engine_version: V1[0] }, { ...r, feasibility_version: V1[1] }, { ...r, rules_applied: null }, { ...r, reason_codes: null }, { ...r, snapshot_id: null });
      const [adapted, native] = both(incomplete);
      assert.deepEqual(adapted, native);
      assert.equal(adapted.matched, 1, "only snapshot_id is optional for direct replay");
      const inputsOf = structuredClone(r);
      adaptedReplay(adapter, [r] as never);
      assert.deepEqual(r, inputsOf, "the stored row is not written to");
    });

    function rejectColumn(row: CohortRow, field: string) {
      assert.ok(verifyFrozenCohort(frozenOf([row])).some(p => p.includes(field)), field);
      for (const summary of both([row])) {
        assert.equal(summary.matched, 0);
        assert.equal(summary.mismatched, 1);
        assert.equal(summary.mismatchRate, 1);
        assert.ok(summary.results[0]!.mismatchedFields.includes(field));
      }
      assert.equal(replayCohort([row], null).summary.matched, 0);
    }

    it("requires complete, unique rule evidence even when the version matches", () => {
      const r = two[0]!;
      for (const rules_applied of [null, [], [" "], [1], [...r.rules_applied!, r.rules_applied![0]]]) {
        rejectColumn({ ...r, rules_applied } as CohortRow, "rules_applied");
      }
    });

    it("rejects collapsed reason codes and malformed elements", () => {
      const r = ROWS.find(x => x.reason_codes!.length > 1)!;
      for (const reason_codes of [[r.reason_codes!.join("|")], [null], [""]]) {
        rejectColumn({ ...r, reason_codes } as CohortRow, "reason_codes");
      }
      for (const summary of both([{ ...r, reason_codes: [...r.reason_codes!].reverse() }])) assert.equal(summary.matched, 0);
    });

    for (const field of ["computed_at", "cutoff_at", "hard_return_time"] as const) {
      it("compares " + field + " to the microsecond while accepting equivalent offsets", () => {
        const r = two[0]!;
        const prefix = new Date(r[field]!).toISOString().slice(0, -1);
        rejectColumn({ ...r, [field]: prefix + "001Z" }, field);
        const valid = { ...r, [field]: prefix + "000+00:00" };
        assert.deepEqual(verifyFrozenCohort(frozenOf([valid])), []);
        for (const summary of both([valid])) assert.equal(summary.matched, 1);
      });
    }

    it("does not adapt a tree that lacks a part", () => {
      assert.equal(legacyEngine(currentSafety, currentFeasibility, null), null);
      assert.equal(legacyEngine(currentSafety, { ...currentFeasibility, feasibilityInputHash: undefined }, currentLedger), null);
      assert.equal(legacyEngine({}, currentFeasibility, currentLedger), null);
    });

    it("identifies a tree by its source: an edit under an unchanged version is another engine", async () => {
      const disk = sourcesOnDisk(API_DIR), real = (await engineSource(disk))!;
      assert.ok(real.files.includes("src/services/airport/layoverReplay.ts") && real.files.includes("src/services/airport/LayoverConstraints.ts"));
      assert.equal((await engineSource(disk))!.digest, real.digest);
      for (const file of ["src/services/airport/LayoverConstraints.ts", "src/services/airport/layoverReplay.ts"]) {
        const edited = (await engineSource((f) => (f === file ? `${disk(f)}\nexport const edited = 1;` : disk(f))))!;
        assert.notEqual(edited.digest, real.digest, file);
      }
      assert.equal(await engineSource((f) => (f.endsWith("LayoverConstraints.ts") ? null : disk(f))), null, "an incomplete tree has no identity");
    });

    it("counts a listed native source and a reviewed adapter, and nothing else", () => {
      const native = HISTORICAL_ENGINES.find((e) => e.replay === "native")!, adapted = HISTORICAL_ENGINES.find((e) => e.replay === "adapter")!;
      assert.equal(treatmentOf(native), "native");
      const reviewed = HISTORICAL_ENGINES.filter(e => e.replay === "adapter" && e.independentReview);
      assert.equal(reviewed.length, 11);
      const adapterSha256 = sha256(readFileSync(path.join(API_DIR, "src/services/layover/replay/layoverLegacyReplayAdapter.ts"), "utf8"));
      for (const entry of reviewed) {
        assert.equal(treatmentOf({ ...entry, adapterSha256 }), "verified_adapter");
        assert.equal(treatmentOf(entry), "adapter_unreviewed");
        assert.equal(treatmentOf({ ...entry, adapterSha256: "0".repeat(64) }), "adapter_unreviewed");
        const evidence = readFileSync(path.resolve(API_DIR, "../..", entry.independentReview!.evidence), "utf8");
        assert.ok(evidence.split("\n").some(line => line.includes(entry.commit) && line.includes(entry.source)));
      }
      assert.equal(treatmentOf({ ...adapted, adapterSha256 }, [{ ...adapted, independentReview: null }]), "adapter_unreviewed");
      assert.equal(treatmentOf({ ...native, source: null }), "unverified_source");
      assert.equal(treatmentOf({ ...native, replay: "adapter" }), "unverified_source", "a tree that lost its native replay");
      assert.equal(treatmentOf({ ...native, feasibilityVersion: V1[1] }), "unverified_source");
      assert.equal(new Set(HISTORICAL_ENGINES.map((e) => e.source)).size, HISTORICAL_ENGINES.length);
      for (const e of HISTORICAL_ENGINES) { assert.match(e.source, /^[0-9a-f]{64}$/); assert.match(e.commit, /^[0-9a-f]{12}$/); }
      assert.equal(ruleSetsOf("2026.09.22-1", "2026.10.06-1"), 2, "one released pair carried two rule sets");
      assert.equal(ruleSetsOf(...NOW), 1);
    });
  });
});
