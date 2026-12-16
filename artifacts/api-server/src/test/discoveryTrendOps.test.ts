/**
 * discoveryTrendOps — census-discovery §84 (lane W10-R1): the rebuild scheduler
 * (DC-07), the rediscovery retest (DV-31), and the Ecosystem Governor's two
 * defined monitors and proposal-only adjust half (DV-80).
 *
 *   S  the scheduler: off by default, the five-minute boundary, the retention
 *      arm inert until the owner sets both its flag and keep_days
 *   R  the retest: which places, which period, which slot; off by default
 *   G  new-creator success and stale content measured; bound proposals only
 *
 * Controlled data; no production claim.
 * Run: node --import tsx/esm --test src/test/discoveryTrendOps.test.ts
 */
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  runTrendRebuildTick, rebuildInstant, keepDaysOf, _setTestClient, TREND_REBUILD_INTERVAL_MS,
} from "../lib/discoveryTrendRebuildScheduler.js";
import { TREND_SNAPSHOT_MAX_AGE_MS } from "../lib/discoveryTrendExplanation.js";
import {
  isRetestCandidate, pickRetest, applyRediscoveryRetest, planRediscoveryRetest, RETEST_PERIOD_MS, RETEST_MIN_PAGE,
} from "../lib/discoveryTrendRediscovery.js";
import { loadLocalMomentum, _resetLocalMomentumCacheForTest } from "../lib/discoveryLocalMomentum.js";
import type { TrendReading } from "../lib/discoveryTrendState.js";
import {
  buildEcosystemReport, readNewCreatorSuccess, readStaleContent, ECOSYSTEM_NEW_CREATORS_SQL, ECOSYSTEM_STALE_SQL, ECOSYSTEM_READS_84,
  ECOSYSTEM_MONITORS, type EcosystemInputs, type EcosystemReport, type ReadOutcome,
} from "../lib/discoveryEcosystemGovernor.js";
import { proposePolicyBounds, POLICY_BOUND_RULES, MONITORS_WITHOUT_BOUND, SEEN_WINDOW_MS_NOW } from "../lib/discoveryEcosystemBounds.js";
import { WRITE_KEYWORDS } from "../lib/discoveryTraceRead.js";

const __dir = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dir, "..");
const NOW = Date.parse("2026-09-27T12:03:17Z");
const H = 3_600_000;

// ── S: the scheduler ────────────────────────────────────────────────────────
function schedDb(
  flags: Record<string, { enabled: boolean; metadata?: unknown } | "error">,
  rpc: { data?: unknown; error?: unknown } = { data: 7 },
  zonePolicy: { data: unknown; error: unknown } = { data: [], error: null },
) {
  const calls: string[] = [];
  return {
    calls,
    rpc(name: string, args: Record<string, unknown>) { calls.push(`rpc:${name}:${String(args["p_now"])}`); return Promise.resolve({ data: rpc.data ?? null, error: rpc.error ?? null }); },
    from(table: string) {
      if (table === "protected_zones") {
        const policy = { select: () => policy, eq: () => policy, limit: async () => zonePolicy };
        return policy;
      }
      let flag = ""; let op = "select";
      const b: any = {
        select() { return b; },
        eq(_c: string, v: string) { flag = v; return b; },
        delete() { op = "delete"; return b; },
        lt(c: string, v: string) { calls.push(`delete:${table}:${c}<${v}`); return Promise.resolve({ error: null }); },
        maybeSingle() {
          const f = flags[flag];
          if (f === "error") return Promise.resolve({ data: null, error: { message: "boom" } });
          return Promise.resolve({ data: f ? { enabled: f.enabled, metadata: f.metadata ?? null } : null, error: null });
        },
      };
      void op;
      return b;
    },
  };
}
afterEach(() => _setTestClient(null));

describe("S — DC-07: the rebuild scheduler", () => {
  it("S1. flag absent, OFF or unreadable: the tick reads one flag and calls nothing", async () => {
    for (const f of [{}, { discovery_trend_rebuild_scheduler_enabled: { enabled: false } }, { discovery_trend_rebuild_scheduler_enabled: "error" as const }]) {
      const db = schedDb(f as never);
      _setTestClient(db);
      assert.deepEqual(await runTrendRebuildTick(NOW), { status: "skipped", reason: "disabled" });
      assert.deepEqual(db.calls, []);
    }
  });

  it("S2. ON: one rebuild at the five-minute boundary; two ticks in one window name one run", async () => {
    const db = schedDb({ discovery_trend_rebuild_scheduler_enabled: { enabled: true } });
    _setTestClient(db);
    const a = await runTrendRebuildTick(NOW);
    const b = await runTrendRebuildTick(NOW + 60_000);
    assert.deepEqual(a, { status: "ran", pNow: "2026-09-27T12:00:00.000Z", written: 7, pruned: "retention_off" });
    assert.equal((b as { pNow: string }).pNow, "2026-09-27T12:00:00.000Z");
    assert.deepEqual(db.calls, ["rpc:rebuild_place_momentum:2026-09-27T12:00:00.000Z", "rpc:rebuild_place_momentum:2026-09-27T12:00:00.000Z"]);
    assert.equal(rebuildInstant(NOW + 5 * 60_000), "2026-09-27T12:05:00.000Z");
  });

  it("S3. the cadence is half the freshness bound the API serves a run for", () => {
    assert.equal(TREND_REBUILD_INTERVAL_MS, 5 * 60_000);
    assert.equal(TREND_REBUILD_INTERVAL_MS * 2, TREND_SNAPSHOT_MAX_AGE_MS);
  });

  it("S4. retention: nothing is deleted unless its flag is ON and keep_days is a positive whole number", async () => {
    const on = { discovery_trend_rebuild_scheduler_enabled: { enabled: true } };
    for (const [meta, want] of [[{ keep_days: null }, "keep_days_unset"], [{ keep_days: 0 }, "keep_days_unset"], [{ keep_days: 2.5 }, "keep_days_unset"], [null, "keep_days_unset"]] as const) {
      const db = schedDb({ ...on, discovery_trend_snapshot_retention_enabled: { enabled: true, metadata: meta } });
      _setTestClient(db);
      assert.equal(((await runTrendRebuildTick(NOW)) as { pruned: string }).pruned, want);
      assert.ok(!db.calls.some((c) => c.startsWith("delete:")), JSON.stringify(meta));
    }
    const off = schedDb({ ...on, discovery_trend_snapshot_retention_enabled: { enabled: false, metadata: { keep_days: 30 } } });
    _setTestClient(off);
    assert.equal(((await runTrendRebuildTick(NOW)) as { pruned: string }).pruned, "retention_off");
    const db = schedDb({ ...on, discovery_trend_snapshot_retention_enabled: { enabled: true, metadata: { keep_days: 30 } } });
    _setTestClient(db);
    assert.equal(((await runTrendRebuildTick(NOW)) as { pruned: string }).pruned, "pruned");
    assert.deepEqual(db.calls.slice(1), ["delete:place_momentum:computed_at<2026-08-28T12:00:00.000Z", "delete:area_momentum:computed_at<2026-08-28T12:00:00.000Z"]);
    assert.equal(keepDaysOf({ keep_days: 7 }), 7);
  });

  it("S5. a failed rebuild is reported, and nothing is pruned after it", async () => {
    const db = schedDb({ discovery_trend_rebuild_scheduler_enabled: { enabled: true }, discovery_trend_snapshot_retention_enabled: { enabled: true, metadata: { keep_days: 30 } } },
      { error: { code: "42883", message: "function does not exist" } });
    _setTestClient(db);
    assert.deepEqual(await runTrendRebuildTick(NOW), { status: "failed", reason: "42883", pNow: "2026-09-27T12:00:00.000Z" });
    assert.ok(!db.calls.some((c) => c.startsWith("delete:")));
  });

  for (const mode of ["active", "unreadable"] as const) {
    const zonePolicy = mode === "active" ? { data: [{ id: "protected-place" }], error: null }
      : { data: null, error: { code: "57014" } };
    const reason = mode === "active" ? "protected_zone_filter_required" : "protected_zone_policy_unreadable";

    it(`S7. ${mode} zone policy blocks rebuilding without blocking approved retention`, async () => {
      const db = schedDb({
        discovery_trend_rebuild_scheduler_enabled: { enabled: true },
        discovery_trend_snapshot_retention_enabled: { enabled: true, metadata: { keep_days: 30 } },
      }, undefined, zonePolicy);
      _setTestClient(db);
      assert.deepEqual(await runTrendRebuildTick(NOW), { status: "skipped", reason, pruned: "pruned" });
      assert.deepEqual(db.calls, [
        "delete:place_momentum:computed_at<2026-08-28T12:00:00.000Z",
        "delete:area_momentum:computed_at<2026-08-28T12:00:00.000Z",
      ]);
    });

    it(`S7. ${mode} zone policy does not authorize retention or enable a disabled scheduler`, async () => {
      for (const retention of [undefined, "error", { enabled: false, metadata: { keep_days: 30 } },
        { enabled: true }, { enabled: true, metadata: { keep_days: 0 } }, { enabled: true, metadata: { keep_days: 1.5 } }] as const) {
        const db = schedDb({
          discovery_trend_rebuild_scheduler_enabled: { enabled: true },
          ...(retention === undefined ? {} : { discovery_trend_snapshot_retention_enabled: retention }),
        }, undefined, zonePolicy);
        _setTestClient(db);
        assert.equal((await runTrendRebuildTick(NOW)).status, "skipped");
        assert.deepEqual(db.calls, []);
      }
      const disabled = schedDb({
        discovery_trend_rebuild_scheduler_enabled: { enabled: false },
        discovery_trend_snapshot_retention_enabled: { enabled: true, metadata: { keep_days: 30 } },
      }, undefined, zonePolicy);
      _setTestClient(disabled);
      assert.deepEqual(await runTrendRebuildTick(NOW), { status: "skipped", reason: "disabled" });
      assert.deepEqual(disabled.calls, []);
    });
  }

  it("S6. the API server starts it (one call site)", () => {
    const idx = readFileSync(join(SRC, "index.ts"), "utf8");
    assert.equal(idx.match(/startDiscoveryTrendRebuildScheduler\(\)/g)?.length, 1);
  });
});

// ── R: the retest ───────────────────────────────────────────────────────────
const reading = (state: string, lifecycle: string | undefined, midGroups = 0, priorGroups = 0): TrendReading => ({
  state: state as TrendReading["state"],
  evidence: { recentRate: 0, midRate: 0, priorRate: 0, totalWeight: 0, midGroups, priorGroups } as TrendReading["evidence"],
  provenance: { window: { kind: "bounded", startMs: 0, endMs: 1 }, modelVersion: "m", featureVersion: "f", computedAt: 1 },
  ...(lifecycle ? { lifecycle: lifecycle as NonNullable<TrendReading["lifecycle"]> } : {}),
});

describe("R — DV-31: cooled places are retested, periodically, in a bounded slot", () => {
  it("R1. who is a candidate", () => {
    assert.equal(isRetestCandidate(reading("cooling", "cooling")), true);
    assert.equal(isRetestCandidate(reading("unknown", "unknown", 3)), true, "confirmed before, quiet now");
    assert.equal(isRetestCandidate(reading("unknown", "unknown", 2, 2)), false, "never broadly confirmed");
    assert.equal(isRetestCandidate(reading("cooling", "inactive")), false, "past its content-type horizon");
    assert.equal(isRetestCandidate(reading("cooling", undefined)), false, "a v1 reading is not a pool");
    for (const s of ["emerging", "trending", "established", "rediscovered"]) assert.equal(isRetestCandidate(reading(s, "growing", 5, 5)), false, s);
  });

  it("R2. one pick per period, the same on every request, rotating so every candidate comes round", () => {
    const page = ["a", "b", "c", "d", "e", "f"];
    const pool = { b: reading("cooling", "cooling"), d: reading("unknown", "unknown", 4), f: reading("cooling", "cooling"), a: reading("trending", "growing") };
    const p0 = pickRetest(page, pool, NOW);
    assert.equal(pickRetest(page, pool, NOW + 1_000), p0, "deterministic within a period");
    const seen = new Set<string | null>();
    for (let d = 0; d < 60; d++) seen.add(pickRetest(page, pool, NOW + d * RETEST_PERIOD_MS));
    assert.deepEqual([...seen].sort(), ["b", "d", "f"], "only candidates, and each of them in time");
    assert.equal(pickRetest(["a", "c"], pool, NOW), null, "nothing outside the page");
  });

  it("R3. the slot: the middle, never the top, a permutation, and never a demotion", () => {
    const page = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const plan = applyRediscoveryRetest(page, "h");
    assert.deepEqual(plan.order, ["a", "b", "c", "d", "h", "e", "f", "g"]);
    assert.deepEqual(plan.retest, { id: "h", slot: 4, fromIndex: 7 });
    assert.deepEqual([...plan.order].sort(), [...page].sort());
    assert.deepEqual(applyRediscoveryRetest(page, "b"), { order: page, retest: null }, "already above the middle: not moved down");
    assert.deepEqual(applyRediscoveryRetest(page.slice(0, RETEST_MIN_PAGE - 1), "c").retest, null);
    assert.deepEqual(applyRediscoveryRetest(page, null).retest, null);
  });

  it("R4. the serve-path entry: OFF (or unreadable) returns the page unchanged; ON with a v2 pool moves the pick", async () => {
    const page = ["db/a", "db/b", "db/c", "db/d", "db/e", "db/f"];
    const fake = (flags: Record<string, boolean>, events: unknown[] = []) => ({
      from(table: string) {
        let flag = "";
        const b: any = {
          select() { return b; }, eq(_c: string, v: string) { flag = v; return b; }, neq() { return b; }, in() { return b; },
          gte() { return b; }, order() { return b; }, range() { return b; }, limit() { return b; },  // limit: §93 (H-W10T-1) reads trend_integrity_reviews — none recorded here
          maybeSingle() { return Promise.resolve({ data: flag in flags ? { enabled: flags[flag] } : null, error: null }); },
          then(res: (v: unknown) => unknown) { return Promise.resolve({ data: table === "rank_events" ? events : [], error: null }).then(res); },
        };
        return b;
      },
    });
    assert.deepEqual(await planRediscoveryRetest(fake({}), "k", page, NOW), { order: page, retest: null });
    // A cooling place: 40 exposures now with 3 unrelated taps, against 40 with 12 in the middle window.
    const ev: unknown[] = [];
    const t = (h: number) => new Date(NOW - h * H).toISOString();
    for (let i = 0; i < 40; i++) ev.push({ item_id: "db/f", outcome: "impression", served_at: t(1 + i * 0.5), outcome_at: null, user_id: `v${i}` });
    for (let i = 0; i < 3; i++) ev.push({ item_id: "db/f", outcome: "tap", served_at: t(2 + i), outcome_at: t(1.9 + i), user_id: `r${i}` });
    for (let i = 0; i < 40; i++) ev.push({ item_id: "db/f", outcome: "impression", served_at: t(50 + i * 2), outcome_at: null, user_id: `w${i}` });
    for (let i = 0; i < 12; i++) ev.push({ item_id: "db/f", outcome: "save", served_at: t(60 + i * 4), outcome_at: t(59.9 + i * 4), user_id: `m${i}` });
    _resetLocalMomentumCacheForTest();
    const sc = fake({ discovery_trend_normalised_enabled: true, discovery_trend_rediscovery_retest_enabled: true }, ev);
    await loadLocalMomentum(sc, page, { cacheKey: "retest", nowMs: NOW });
    const plan = await planRediscoveryRetest(sc, "retest", page, NOW);
    assert.deepEqual(plan.retest, { id: "db/f", slot: 3, fromIndex: 5 });
    _resetLocalMomentumCacheForTest();
    const v1 = fake({ discovery_trend_rediscovery_retest_enabled: true }, ev);
    await loadLocalMomentum(v1, page, { cacheKey: "retest-v1", nowMs: NOW });
    assert.equal((await planRediscoveryRetest(v1, "retest-v1", page, NOW)).retest, null, "no v2 model, no pool");
  });

  it("R5. RESTATED by §93 (W11-X1, D-W11X1-2): H-W10R1-1 landed — lib/discoveryPde.ts is the ONE serve-path caller", () => {
    const callers = ["lib", "routes"].flatMap((d) => readdirSync(join(SRC, d)).filter((f) => f.endsWith(".ts")).map((f) => `${d}/${f}`))
      .filter((f) => f !== "lib/discoveryTrendRediscovery.ts" && /discoveryTrendRediscovery\.js/.test(readFileSync(join(SRC, f), "utf8")));
    assert.deepEqual(callers, ["lib/discoveryPde.ts"]);  // was []: the page consumer is src/test/discoveryRediscoveryRetestServe.test.ts's subject
  });
});

// ── G: the governor ─────────────────────────────────────────────────────────
const ok = (v: unknown): ReadOutcome => ({ ok: true, value: JSON.stringify(v) });
const report = (over: Partial<EcosystemInputs> = {}): EcosystemReport => buildEcosystemReport({
  window: { since: "2031-04-01T00:00:00.000Z", until: "2031-04-08T00:00:00.000Z" },
  stop: { ok: false, error: "x" }, corpus: { ok: false, error: "x" }, repeats: { ok: false, error: "x" }, spam: { ok: false, error: "x" },
  trails: { ok: false, error: "x" }, pages: { ok: false, error: "x" }, ...over,
});
const reading84 = (r: EcosystemReport, id: string) => r.monitors.find((m) => m.id === id)!.reading;

describe("G — DV-80: the two monitors defined and measured; bounds only proposed", () => {
  it("G1. new-creator success and stale content are measured with their denominators; no monitor is 'unmeasured' now", () => {
    const r = report({ newCreators: ok({ new_creators: 10, served_new_creators: 4, successful_new_creators: 1 }), stale: ok({ exposures: 200, stale_exposures: 50, served_items: 40, stale_items: 5 }) });
    assert.deepEqual(reading84(r, "new_creator_success"), { state: "measured", value: 0.25, sample: 4, detail: (reading84(r, "new_creator_success") as { detail: Record<string, unknown> }).detail });
    const nc = reading84(r, "new_creator_success");
    assert.equal(nc.state === "measured" ? nc.detail["opportunity"] : null, 0.4);
    assert.equal((reading84(r, "stale_content") as { value: number }).value, 0.25);
    assert.ok(r.monitors.every((m) => m.reading.state !== "unmeasured"));
    assert.ok(ECOSYSTEM_MONITORS.every((m) => m.missingInput === undefined));
    assert.ok(ECOSYSTEM_MONITORS.filter((m) => m.definition).map((m) => m.id).sort().join() === "new_creator_success,stale_content");
  });

  it("G2. failure is a reading: unread, failed, malformed, empty — never a zero", () => {
    assert.equal(readNewCreatorSuccess(undefined).state, "input_absent");
    assert.equal(readStaleContent({ ok: false, error: "psql" }).state, "unreadable");
    assert.equal(readNewCreatorSuccess(ok({ new_creators: 1, served_new_creators: 2, successful_new_creators: 0 })).state, "unreadable");
    assert.equal(readStaleContent(ok({ exposures: 0, stale_exposures: 0, served_items: 0, stale_items: 0 })).state, "insufficient_sample");
  });

  it("G3. the two reads write nothing and return no user id", () => {
    for (const sql of ECOSYSTEM_READS_84) assert.equal(WRITE_KEYWORDS.test(sql), false);
    for (const sql of [ECOSYSTEM_NEW_CREATORS_SQL, ECOSYSTEM_STALE_SQL]) {
      const out = /json_build_object\(([\s\S]*)\)::text/.exec(sql)![1]!;
      assert.ok(!/'user|'creator'|user_id'/.test(out), "an id is a key of the output");
    }
  });

  it("G4. a proposal only outside its band, over ≥ 30, inside the bound's range; never per user; never applied", () => {
    const hi = report({ stop: ok({ creator_concentration: { state: "measured", exposures: 400, resolved: 300, creators: 3, hhi: 0.6, top_creator_share: 0.7 } }),
      repeats: ok({ exposures: 100, viewer_item_pairs: 30, repeated_pairs: 20, viewers: 9, max_per_pair: 5 }) });
    const p = proposePolicyBounds(hi);
    assert.deepEqual(p.map((x) => [x.bound, x.current, x.proposed]), [["MAX_PER_CONTRIBUTOR_PER_PAGE", 2, 1], ["SEEN_WINDOW_MS", 24 * H, 48 * H]]);
    assert.ok(p.every((x) => x.kind === "proposal" && x.proposed >= x.range[0] && x.proposed <= x.range[1]));
    const small = report({ repeats: ok({ exposures: 20, viewer_item_pairs: 2, repeated_pairs: 2, viewers: 1, max_per_pair: 10 }) });
    assert.deepEqual(proposePolicyBounds(small), [], "a sample under 30 proposes nothing");
    const inBand = report({ repeats: ok({ exposures: 100, viewer_item_pairs: 90, repeated_pairs: 5, viewers: 9, max_per_pair: 2 }) });
    assert.deepEqual(proposePolicyBounds(inBand), []);
    const nc = report({ newCreators: ok({ new_creators: 80, served_new_creators: 40, successful_new_creators: 4 }) });
    assert.deepEqual(proposePolicyBounds(nc).map((x) => [x.bound, x.proposed]), [["GOVERNOR_BUDGET_MIN_PCT", 20]]);
  });

  it("G5. every monitor is either bound by one rule or named as moving none, and the seen window is lib/discoveryPde's", () => {
    const bound = POLICY_BOUND_RULES.map((r) => r.monitor);
    assert.deepEqual([...bound, ...Object.keys(MONITORS_WITHOUT_BOUND)].sort(), ECOSYSTEM_MONITORS.filter((m) => m.id !== "concentration" || true).map((m) => m.id).sort());
    const pde = readFileSync(join(SRC, "lib", "discoveryPde.ts"), "utf8");
    assert.match(pde, /const SEEN_WINDOW_MS = 24 \* 60 \* 60 \* 1_000;/);
    assert.equal(SEEN_WINDOW_MS_NOW, 24 * 60 * 60 * 1_000);
  });

  it("G6. no serve or ranking path imports the proposal module", () => {
    const scan = ["lib", "routes", "services/ranking", "services/trails"].flatMap((d) => readdirSync(join(SRC, d)).filter((f) => f.endsWith(".ts")).map((f) => `${d}/${f}`));
    assert.deepEqual(scan.filter((f) => f !== "lib/discoveryEcosystemBounds.ts" && /discoveryEcosystemBounds\.js/.test(readFileSync(join(SRC, f), "utf8"))), []);
  });
});

// ── census-discovery §133 (DV-28 …): 3920's canonical producer and context ──
//
//   K1  the scheduler: 3920's flag absent, OFF or unreadable → rebuild_place_momentum,
//       exactly as before; TRUE → rebuild_place_momentum_canonical, once
//   K2  the in-process context: flag OFF, absent or unreadable → no `places` read
//       at all and the discovery_places context alone (byte for byte)
//   K3  flag ON: the candidates no discovery_places row shadows are read from
//       `places` (active, unmerged), mapped as 3920's SQL maps them
//   K4  a failed or throwing `places` read is an unread context (null), never a
//       context without the served places
//   K5  wired: the loader and the scheduler both import and call it
describe("K — §133: the trend context keys the places Discovery serves (3920, behind its flag)", () => {
  type Rows = Record<string, unknown>[];
  function ctxDb(flag: boolean | "error" | "absent", data: { dp?: Rows; places?: Rows | "error" | "throw" } = {}) {
    const log: string[] = [];
    return {
      log,
      from(table: string) {
        const f: string[] = [];
        const filters: Array<(row: Record<string, unknown>) => boolean> = [];
        let limitN = Infinity;
        let flagName = "";
        const b: any = {
          select(s: string) { f.push(`select ${s}`); return b; },
          eq(c: string, v: unknown) { if (c === "flag") flagName = String(v); filters.push(row => row[c] === v); f.push(`eq ${c}=${String(v)}`); return b; },
          neq(c: string, v: unknown) { filters.push(row => row[c] !== v); f.push(`neq ${c}=${String(v)}`); return b; },
          in(c: string, v: unknown[]) { filters.push(row => v.includes(row[c])); f.push(`in ${c}=${v.join("|")}`); return b; },
          is(c: string, v: unknown) { filters.push(row => (row[c] ?? null) === v); f.push(`is ${c}=${String(v)}`); return b; },
          limit(n: number) { limitN = n; return b; },
          maybeSingle() {
            log.push(`${table}:${flagName}`);
            if (flagName !== "discovery_trend_canonical_place_context_enabled") return Promise.resolve({ data: { enabled: false }, error: null });
            if (flag === "error") return Promise.resolve({ data: null, error: { message: "boom" } });
            return Promise.resolve({ data: flag === "absent" ? null : { enabled: flag }, error: null });
          },
          then(res: (v: unknown) => unknown, rej: (e: unknown) => unknown) {
            log.push(`${table}:${f.join(";")}`);
            if (table === "places") {
              if (data.places === "throw") return Promise.reject(new Error("socket")).then(res, rej);
              if (data.places === "error") return Promise.resolve({ data: null, error: { code: "57014", message: "timeout" } }).then(res, rej);
            }
            const raw = table === 'discovery_places' ? data.dp ?? [] : table === 'places' && Array.isArray(data.places)
              ? data.places.map(row => ({ status: 'active', moderation_status: 'visible', merged_into_place_id: null, ...row })) : [];
            const matched = raw.filter(row => filters.every(filter => filter(row)));
            return Promise.resolve({ data: matched.slice(0, limitN), error: null, count: matched.length }).then(res, rej);
          },
        };
        return b;
      },
    };
  }
  const ID_DP = "00000000-0000-4000-8000-0000000000d1";
  const ID_CANON = "00000000-0000-4000-8000-0000000000c1";
  const ID_BOTH = "00000000-0000-4000-8000-0000000000b1";
  const DP: Rows = [
    { id: ID_DP, submitted_by: "11111111-1111-4111-8111-111111111111", city: "Da Nang", neighborhood: "An Thuong", lat: 16.05, lng: 108.24, created_at: "2026-01-01T00:00:00Z", category: "cafe", place_type: "venue" },
    { id: ID_BOTH, submitted_by: null, city: "Da Nang", neighborhood: null, lat: 16.06, lng: 108.25, created_at: "2026-01-01T00:00:00Z", category: "bar", place_type: "venue" },
  ];
  const CANON: Rows = [{ id: ID_CANON, city: "Da Nang", neighborhood: "an thuong", latitude: 16.051, longitude: 108.241, created_at: "2026-02-01T00:00:00Z", primary_category: "temple" }];
  const items = [`db/${ID_DP}`, `db/${ID_CANON}`, `db/${ID_BOTH}`];

  it("K1. the scheduler calls the canonical rebuild only while 3920's flag reads TRUE", async () => {
    for (const [f, want] of [[undefined, "rebuild_place_momentum"], [{ enabled: false }, "rebuild_place_momentum"], ["error", "rebuild_place_momentum"],
      [{ enabled: true }, "rebuild_place_momentum_canonical"]] as const) {
      const flags: Record<string, unknown> = { discovery_trend_rebuild_scheduler_enabled: { enabled: true } };
      if (f !== undefined) flags["discovery_trend_canonical_place_context_enabled"] = f;
      const db = schedDb(flags as never);
      _setTestClient(db);
      const r = await runTrendRebuildTick(NOW);
      assert.equal(r.status, "ran", JSON.stringify(f));
      assert.deepEqual(db.calls, [`rpc:${want}:2026-09-27T12:00:00.000Z`], JSON.stringify(f));
    }
  });

  it("K2. flag OFF, absent or unreadable: no canonical ranking context, with current visibility still enforced", async () => {
    const expected = buildPlaceTrendContext(DP as never, []);
    for (const flag of [false, "absent", "error"] as const) {
      const db = ctxDb(flag, { dp: DP, places: CANON });
      const c = await loadTrendContext(db, items);
      assert.deepEqual(c, expected, String(flag));
      assert.ok(!db.log.some((l) => l.startsWith(`places:select ${CANONICAL_CONTEXT_PLACES_SELECT}`)), `${String(flag)}: ${db.log.join(" | ")}`);
    }
  });

  it("K3. flag ON: the unshadowed candidates are read from `places` (active, unmerged) and mapped as 3920 maps them", async () => {
    const db = ctxDb(true, { dp: DP, places: CANON });
    const c = await loadTrendContext(db, items);
    const read = db.log.filter((l) => l.startsWith(`places:select ${CANONICAL_CONTEXT_PLACES_SELECT}`));
    assert.equal(read.length, 1);
    assert.equal(read[0], `places:select ${CANONICAL_CONTEXT_PLACES_SELECT};in id=${ID_CANON};eq status=active;is merged_into_place_id=null`,
      "only the id no discovery_places row shadows; the materialiser's status and merge filters");
    assert.deepEqual(c, buildPlaceTrendContext([...(DP as never[]), canonicalContextPlaceRow(CANON[0]!)], []));
    const k = c![ID_CANON]!;
    assert.equal(k.cellKey, "n:da nang:an thuong", "the served place has its neighbourhood cell");
    assert.equal(k.cellLabel, "An Thuong", "shared with the discovery_places row in it");
    assert.equal(k.creatorId, null, "no submitter column: no creator, never inferred");
    assert.equal(k.contentClass, "enduring");
    assert.equal(c![ID_BOTH]!.contentClass, "standard", "a shadowed id keeps its discovery_places row");
    assert.deepEqual(canonicalContextPlaceRow({ id: "x", latitude: "16", longitude: null }), {
      id: "x", submitted_by: null, city: null, neighborhood: null, lat: null, lng: null, created_at: null, category: null, place_type: null,
    }, "a non-number coordinate is no coordinate");
  });

  it("K4. a failed or throwing `places` read is an unread context, never one without the served places", async () => {
    for (const places of ["error", "throw"] as const) assert.equal(await loadTrendContext(ctxDb(true, { dp: DP, places }), items), null, places);
  });

  it("K5. wired: the loader and the scheduler both reach it", () => {
    const loader = readFileSync(join(SRC, "lib/discoveryLocalMomentum.ts"), "utf8");
    assert.match(loader, /const canonical = await loadCanonicalContextRows\(sc, ids, places\.data as ContextPlaceRow\[\]\); if \(canonical === null\) return null;/);
    assert.match(loader, /const governed = await governDiscoveryPlaces\(sc,/);
    assert.match(loader, /governed\.readable \? buildPlaceTrendContext\(governed\.rows, memberships\) : null/);
    const sched = readFileSync(join(SRC, "lib/discoveryTrendRebuildScheduler.ts"), "utf8");
    // #790 verifier finding 3: the scheduler dispatches through trendRebuildRpc, the one place the rule lives (K1 drives it end to end).
    assert.match(sched, /import \{ trendRebuildRpc \} from "\.\/discoveryTrendCanonicalContext\.js";/);
    assert.match(sched, /const rebuildRpc = \(await trendRebuildRpc\(sc\)\) satisfies "rebuild_place_momentum" \| "rebuild_place_momentum_canonical"; const \{ data, error \} = await sc\.rpc\(rebuildRpc, \{ p_now: pNow \}\);/);
    const ctx = readFileSync(join(SRC, "lib/discoveryTrendCanonicalContext.ts"), "utf8");
    assert.match(ctx, /return \(await isFlagEnabled\(sc, "discovery_trend_canonical_place_context_enabled"\)\) \? TREND_REBUILD_RPC_CANONICAL : TREND_REBUILD_RPC;/);
    const mig = readFileSync(join(SRC, "migrations/3920_discovery_trend_canonical_place_context.sql"), "utf8");
    assert.match(mig, /\(\s*'discovery_trend_canonical_place_context_enabled',\s*false,/, "seeded FALSE");
    assert.match(mig, /ON CONFLICT \(flag\) DO NOTHING;/);
  });
});
import { loadTrendContext } from "../lib/discoveryLocalMomentum.js";
import { buildPlaceTrendContext } from "../lib/discoveryTrendNormalised.js";
import { canonicalContextPlaceRow, CANONICAL_CONTEXT_PLACES_SELECT } from "../lib/discoveryTrendCanonicalContext.js";

describe("DV-80 monitor input integrity", () => {
  it("distinguishes an explicit database zero from missing or inexact numeric text", () => {
    for (const invalid of ["", "   ", "1e2", "9007199254740993", Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal(readNewCreatorSuccess(ok({ new_creators: invalid, served_new_creators: 0, successful_new_creators: 0 })).state, "unreadable");
    }
    assert.equal(readNewCreatorSuccess(ok({ new_creators: "0", served_new_creators: "0", successful_new_creators: "0" })).state, "insufficient_sample");
  });

  it("rejects stale and fresh item counts that the reported exposures cannot support", () => {
    for (const [exposures, stale_exposures, served_items, stale_items] of [[4, 1, 3, 2], [4, 3, 3, 0], [4, 2, 2, 2], [2, 0, 0, 0]]) {
      assert.equal(readStaleContent(ok({ exposures, stale_exposures, served_items, stale_items })).state, "unreadable");
    }
    assert.equal(readStaleContent(ok({ exposures: 4, stale_exposures: 2, served_items: 3, stale_items: 1 })).state, "measured");
  });
});

describe("daily history and Trail record retention", () => {
  it("keeps each job off until its independent control is readable and enabled", async () => {
    const { runDiscoveryHistoryRetentionTick } = await import("../lib/discoveryHistoryRetention.js");
    for (const [daily, trail] of [[false,false],[true,false],[false,true],[true,true]] as const) {
      const db = schedDb({
        discovery_daily_trend_history_enabled: {enabled: daily},
        discovery_trail_record_retention_enabled: {enabled: trail},
      });
      await runDiscoveryHistoryRetentionTick(db as any);
      assert.deepEqual(db.calls.filter(name => name.startsWith("rpc:")).map(name => name.split(":")[1]), [
        "prune_discovery_trail_open_history", "purge_expired_booking_referral_activity",
        ...(daily ? ["refresh_discovery_daily_trend_history"] : []),
        ...(trail ? ["prune_discovery_trail_records"] : []),
      ]);
    }
    const shadow = schedDb({ discovery_shadow_retention_enabled: { enabled: true } });
    await runDiscoveryHistoryRetentionTick(shadow as any);
    assert.equal(shadow.calls.filter(name => name.startsWith("rpc:purge_expired_discovery_shadow_serves")).length, 1);
    const unreadable = schedDb({ discovery_daily_trend_history_enabled: "error", discovery_trail_record_retention_enabled: "error", discovery_shadow_retention_enabled: "error" });
    await runDiscoveryHistoryRetentionTick(unreadable as any);
    assert.deepEqual(unreadable.calls.filter(name => name.startsWith("rpc:")), ["rpc:prune_discovery_trail_open_history:undefined", "rpc:purge_expired_booking_referral_activity:undefined"]);
  });
});
