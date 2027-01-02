/**
 * Discovery trend corrections across cached pages — the OWNERS, in process
 * (work/REPORT.md, "library scenarios"). SYNTHETIC evidence only: the real
 * lib/discoveryLocalMomentum, lib/discoveryTrendState, lib/discoveryTrendRediscovery
 * and services/trails/TrailService over the controlled store; no network, no
 * real project, no device. Only exports that exist before AND after the fix are
 * used, so the same file runs on both trees.
 *
 * L1 review reads are bounded and batched: one read for a set, not one per place
 * L2 CONTROL: unchanged, non-tied review histories give the same verdicts as before
 * L3 tied `created_at`: the verdict in force does not depend on physical row order
 * L4 a truncated review read never publishes a claim it could not see the end of
 * L5 a cached reading is re-reviewed on a hit: suppress, clear, outage, recovery
 * L6 late success: a review answer that arrives after a fresher one never replaces it
 * L7 late success after invalidation: a refresh begun before a protected zone never repopulates the pool
 * L8 CONTROL: expiry boundary and the window read count
 * L9 CONTROL: the momentum loader pages >1000 tied `served_at` rows exactly once each
 * L10 CONTROL: an unrelated candidate set keeps its reading and its zero-read hit
 * L11 DECISION (both trees): a suppressed place's momentum SCALAR still reaches ranking (census §93.8 item 4)
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { newControlledStore, readsTable, type ControlledStore } from "./helpers/trendControlledStore.js";
import {
  loadLocalMomentum, readLocalTrendStates, readRetestReadings, _resetLocalMomentumCacheForTest,
  MOMENTUM_CACHE_TTL_MS, computeLocalMomentum,
} from "../lib/discoveryLocalMomentum.js";
import {
  applyPlaceTrendReviews, applyPlaceTrendReviewsToRows, computeTrendStates, trendReasonFor, type TrendReading,
} from "../lib/discoveryTrendState.js";
import { discoveryPage } from "../lib/discoveryPageWalk.js";
import { pickRetest } from "../lib/discoveryTrendRediscovery.js";
import { readTrendReviewVerdict, readTrendReviewVerdicts } from "../services/trails/TrailService.js";

const FX = JSON.parse(readFileSync(new URL("./fixtures/discoveryTrendLab.fixture.json", import.meta.url), "utf8"));
const NOW = Date.parse(FX.now);
const OUT = process.env["TREND_LAB_OUT"] ?? null;
const IDS = ["db/p1", "db/p2", "db/p3", "node/1", "node/2", "node/3", "node/4"];
const KEY = "lab:miami:7";
const OTHER_IDS = ["node/140", "node/141", "node/142", "node/100"];
const OTHER_KEY = "lab:miami:other";

function record(name: string, data: unknown): void {
  if (!OUT) return;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/lib-${name}.json`, JSON.stringify(data, null, 1) + "\n");
}

let reviewN = 0;
function review(subject_id: string, verdict: string, atMs: number, subject_kind = "place") {
  reviewN += 1;
  return { id: `rev-${String(reviewN).padStart(5, "0")}`, subject_kind, subject_id, verdict, evidence: {}, reason: "lab", reviewed_by: null, created_at: new Date(atMs).toISOString() };
}

function newStore(extra: { reviews?: any[]; wide?: boolean } = {}): ControlledStore {
  const tables = structuredClone(FX.tables);
  if (extra.wide) tables.rank_events = [...tables.rank_events, ...structuredClone(FX.tablesWideRankEvents)];
  tables.trend_integrity_reviews = extra.reviews ?? [];
  return newControlledStore({ tables });
}
const last = (s: ControlledStore) => (s.log.length ? s.log[s.log.length - 1]!.seq : 0);
const reviewReads = (s: ControlledStore, mark: number) => s.countSince(mark, readsTable("trend_integrity_reviews"));
const windowReads = (s: ControlledStore, mark: number) => s.countSince(mark, (q) => q.table === "rank_events" && q.ops.some((o) => o.m === "range"));
const push = (s: ControlledStore, ...rows: any[]) => { s.world.tables["trend_integrity_reviews"]!.push(...rows); };

/** What the served path reads back for a key: per place state, lifecycle, driver, reason text and code; the pool and its pick. */
function readBack(key: string, ids: readonly string[], nowMs: number) {
  const states = readLocalTrendStates(key, nowMs);
  const pool = readRetestReadings(key, nowMs);
  const byId: Record<string, unknown> = {};
  for (const id of Object.keys(states).sort()) {
    const r = states[id]!;
    const reason = trendReasonFor(r.state);
    byId[id] = { state: r.state, lifecycle: r.lifecycle ?? null, driver: r.driver ?? null, reason: reason ? reason.text : null, code: reason ? reason.code : null };
  }
  return { states: byId, pool: Object.keys(pool).sort(), pick: pickRetest([...ids], pool, nowMs) };
}

/** A publishable cooled reading, for the pure-rule tests. */
const cooled = (): TrendReading => ({
  state: "cooling", lifecycle: "cooling", driver: null,
  evidence: { recentRate: 1, midRate: 2, priorRate: 0, totalWeight: 5, midGroups: 2 } as TrendReading["evidence"],
  provenance: { window: { kind: "bounded", startMs: 0, endMs: 1 }, modelVersion: "m", featureVersion: "f", computedAt: 1 },
} as TrendReading);

beforeEach(() => { _resetLocalMomentumCacheForTest(); });

describe("review reads: the rule and its cost", () => {
  it("L1 review reads are bounded and batched: 12 claim-capable places cost ONE read, on both the computed and the stored-row path", async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `node/${200 + i}`);
    const s = newStore({ reviews: [review("node/203", "suppressed", NOW - 1_000)] });
    const sc = s.client("lib");
    const readings = Object.fromEntries(ids.map((id) => [id, cooled()]));
    let m = last(s);
    const out = await applyPlaceTrendReviews(sc, readings);
    const computed = reviewReads(s, m);
    m = last(s);
    const rows = await applyPlaceTrendReviewsToRows(sc, ids.map((place_id) => ({ place_id, trend_state: "cooling", lifecycle_state: "cooling", driver: null })));
    const stored = reviewReads(s, m);
    record("L1-read-count", { places: ids.length, computedPathReviewReads: computed, storedRowPathReviewReads: stored });
    assert.equal(out["node/203"]!.state, "unknown"); assert.equal(out["node/203"]!.lifecycle, "inactive");
    assert.equal(rows.find((r) => r.place_id === "node/203")!.trend_state, "unknown");
    assert.equal(Object.values(out).filter((r) => r.state === "cooling").length, 11, "the other eleven are untouched");
    assert.equal(computed, 1, "computed path: one batched read, not one per place");
    assert.equal(stored, 1, "stored-row path: one batched read, not one per place");
  });

  it("L2 CONTROL: unchanged, non-tied histories answer as they always did (newest in force; cleared lifts; other kinds, ids and spellings do not count; 3486 absent is none)", async () => {
    const t = (h: number) => NOW - h * 3_600_000;
    const s = newStore({ reviews: [
      review("node/1", "suppressed", t(5)), review("node/2", "suppressed", t(5)), review("node/2", "cleared", t(1)),
      review("node/3", "suppressed", t(1), "trail"), review("NODE/4", "suppressed", t(1)), review("4", "suppressed", t(1)),
      review("db/p1", "confirmed", t(2)), review("db/p2", "suspect", t(2)), review("db/p3", "cleared", t(3)), review("db/p3", "suppressed", t(2)),
    ] });
    const ids = ["node/1", "node/2", "node/3", "node/4", "db/p1", "db/p2", "db/p3"];
    const out = await applyPlaceTrendReviews(s.client("lib"), Object.fromEntries(ids.map((id) => [id, cooled()])));
    const got = Object.fromEntries(ids.map((id) => [id, out[id] ? out[id]!.state : "removed"]));
    const single: Record<string, string> = {};
    for (const id of ids) single[id] = await readTrendReviewVerdict(s.client("lib"), "place", id);
    record("L2-verdicts", { computed: got, single });
    assert.deepEqual(got, { "node/1": "unknown", "node/2": "cooling", "node/3": "cooling", "node/4": "cooling", "db/p1": "cooling", "db/p2": "cooling", "db/p3": "unknown" });
    assert.deepEqual(single, { "node/1": "suppressed", "node/2": "none", "node/3": "none", "node/4": "none", "db/p1": "none", "db/p2": "none", "db/p3": "suppressed" });
    const missing = newControlledStore({ tables: { ...structuredClone(FX.tables) } });   // no trend_integrity_reviews table: 42P01
    const r = { "node/1": cooled() };
    assert.equal(await applyPlaceTrendReviews(missing.client("lib"), r), r, "3486 absent: the SAME object");
  });

  it("L3 tied created_at: the same two reviews in either physical order give ONE answer (a suppression in force at the newest instant is not lost to row order)", async () => {
    const at = NOW - 60_000;
    const answers: Record<string, unknown> = {};
    for (const order of ["cleared-first", "suppressed-first"] as const) {
      const pair = (id: string, kind: string) => order === "cleared-first"
        ? [review(id, "cleared", at, kind), review(id, "suppressed", at, kind)]
        : [review(id, "suppressed", at, kind), review(id, "cleared", at, kind)];
      const s = newStore({ reviews: [...pair("node/1", "place"), ...pair("trail-1", "trail")] });
      const out = await applyPlaceTrendReviews(s.client("lib"), { "node/1": cooled() });
      answers[order] = { computed: out["node/1"]?.state ?? "removed", single: await readTrendReviewVerdict(s.client("lib"), "place", "node/1"), trail: await readTrendReviewVerdict(s.client("lib"), "trail", "trail-1") };
    }
    record("L3-ties", answers);
    assert.deepEqual(answers["cleared-first"], answers["suppressed-first"], "physical order decides nothing");
    assert.deepEqual(answers["cleared-first"], { computed: "unknown", single: "suppressed", trail: "suppressed" });
  });

  it("bounds long lists, keeps failures local and never publishes across a lower server cap", async () => {
    const keys = Array.from({ length: 131 }, (_, i) => "node/" + i);
    const s = newStore({ reviews: [review(keys[130]!, "suppressed", NOW)] });
    const mark = last(s);
    s.fail(readsTable("trend_integrity_reviews"), 1);
    const out = await readTrendReviewVerdicts(s.client("lib"), "place", [...keys, ...keys]);
    assert.equal(reviewReads(s, mark), 3);
    assert.equal(out.size, 131);
    assert.equal(out.get(keys[2]!), "unread");
    assert.equal(out.get(keys[100]!), "none");
    assert.equal(out.get(keys[130]!), "suppressed");
    const cap = (count: number | null) => {
      const b = { select: () => b, eq: () => b, in: () => b, order: () => b, limit: () => ({
        data: [review("node/1", "cleared", NOW)], error: null, count,
      }) };
      return { from: () => b };
    };
    for (const count of [2, null]) {
      const short = await readTrendReviewVerdicts(cap(count), "place", ["node/1", "node/2"]);
      assert.deepEqual([...short.values()], ["unread", "unread"]);
    }
  });

  it("L4 a review read that hits its row bound never publishes a claim for a place whose newest review it may not have seen", async () => {
    const hot = Array.from({ length: 1_000 }, (_, i) => review("node/1", i % 2 ? "confirmed" : "cleared", NOW - 1_000 - i));
    const s = newStore({ reviews: [...hot, review("node/3", "suppressed", NOW - 10 * 86_400_000)] });
    const m = last(s);
    const out = await applyPlaceTrendReviews(s.client("lib"), { "node/1": cooled(), "node/3": cooled() });
    const reads = reviewReads(s, m);
    record("L4-truncation", { node1: out["node/1"]?.state ?? "removed", node3: out["node/3"]?.state ?? "removed", reviewReads: reads });
    assert.equal(out["node/1"]?.state, "cooling", "its newest review is inside the page: decided (none)");
    assert.notEqual(out["node/3"]?.state, "cooling", "its only review is past the bound: never a claim (suppressed or not computed)");
    assert.ok(reads <= 2, "bounded");
  });
});

describe("the momentum cache: corrections on a hit", () => {
  it("L5 a cached reading is re-reviewed on every load: suppression and clearance reach the NEXT load, an outage withholds and is not cached past recovery; the window is still read once per TTL", async () => {
    const s = newStore();
    const sc = s.client("lib");
    const steps: Record<string, unknown>[] = [];
    const step = async (label: string, at: number) => {
      const m = last(s);
      await loadLocalMomentum(sc, IDS, { cacheKey: KEY, nowMs: at });
      const v = { label, ...readBack(KEY, IDS, at), windowReads: windowReads(s, m), reviewReads: reviewReads(s, m) };
      steps.push(v);
      return v;
    };
    const warm = await step("warm", NOW);
    const hit = await step("hit, nothing changed", NOW + 500);
    push(s, review("node/1", "suppressed", NOW + 1_000));
    const sup = await step("hit after suppression", NOW + 1_500);
    push(s, review("node/1", "cleared", NOW + 2_000));
    const clr = await step("hit after clearance", NOW + 2_500);
    s.fail(readsTable("trend_integrity_reviews"), 1);
    const out = await step("hit during a review outage", NOW + 3_000);
    const rec = await step("hit after recovery", NOW + 3_500);
    record("L5-hit-rereview", steps);
    assert.equal(warm.pick, "node/1"); assert.deepEqual(warm.pool, ["node/1", "node/3", "node/4"]);
    assert.deepEqual(hit.states, warm.states, "CONTROL: unchanged facts replay exactly"); assert.equal(hit.pick, "node/1");
    assert.equal(hit.windowReads, 0, "CONTROL: a hit reads no rank_events window");
    assert.ok(hit.reviewReads <= 1, "a hit costs at most one batched review read");
    assert.deepEqual((sup.states as any)["node/1"], { state: "unknown", lifecycle: "inactive", driver: null, reason: null, code: null }, "suppressed: no claim, no reason");
    assert.equal(sup.pick, "node/3", "and no re-test; the next pick re-tests");
    assert.deepEqual(clr.states, warm.states, "a valid clearance restores the reading on the next load"); assert.equal(clr.pick, "node/1");
    assert.deepEqual(out.states, {}, "outage: every claim withheld (fail closed)"); assert.equal(out.pick, null);
    assert.deepEqual(rec.states, warm.states, "recovery: the outage is not cached"); assert.equal(rec.pick, "node/1");
    for (const v of [hit, sup, clr, out, rec]) assert.equal(v.windowReads, 0, `${v.label}: the window is read once per TTL`);
  });

  it("L6 late success: a review answer read BEFORE a suppression and delivered after a fresher load stored its answer never replaces it", async () => {
    const s = newStore();
    const gate = s.holdAnswered(readsTable("trend_integrity_reviews"), 1);
    const p = loadLocalMomentum(s.client("P"), IDS, { cacheKey: KEY, nowMs: NOW });
    await gate.hit;
    push(s, review("node/1", "suppressed", NOW + 1));
    await loadLocalMomentum(s.client("Q"), IDS, { cacheKey: KEY, nowMs: NOW + 2 });
    const afterQ = readBack(KEY, IDS, NOW + 3);
    gate.release();
    await p;
    const afterP = readBack(KEY, IDS, NOW + 4);
    record("L6-late-review-answer", { afterQ, afterP });
    assert.equal(afterQ.pick, "node/3", "precondition: Q stored the suppression");
    assert.deepEqual(afterP, afterQ, "P's older answer does not overwrite Q's");
  });

  it("L7 late success after invalidation: a refresh that passed the zone check before a protected zone appeared never repopulates the pool; the zone's removal restores it", async () => {
    const s = newStore();
    const gate = s.hold((q) => q.table === "rank_events" && q.ops.some((o) => o.m === "range") && q.tag === "P", 1);
    const p = loadLocalMomentum(s.client("P"), IDS, { cacheKey: KEY, nowMs: NOW });
    await gate.hit;
    s.world.tables["protected_zones"]!.push({ id: "zone-1", active: true });
    await loadLocalMomentum(s.client("C"), IDS, { cacheKey: KEY, nowMs: NOW + 1 });
    gate.release();
    assert.deepEqual((await p).values, {}, "a protected zone fences the in-flight scalar too");
    const blocked = readBack(KEY, IDS, NOW + 2);
    s.world.tables["protected_zones"] = [];
    await loadLocalMomentum(s.client("R"), IDS, { cacheKey: KEY, nowMs: NOW + 3 });
    const restored = readBack(KEY, IDS, NOW + 3);
    record("L7-zone-late-success", { blocked, restored });
    assert.deepEqual(blocked, { states: {}, pool: [], pick: null }, "nothing a blocked request could read");
    assert.equal(restored.pick, "node/1", "CONTROL: removal restores the reading");
  });
});

describe("controls", () => {
  it("L8 CONTROL: a hit just inside the TTL, a recompute at it", async () => {
    const s = newStore();
    const sc = s.client("lib");
    await loadLocalMomentum(sc, IDS, { cacheKey: KEY, nowMs: NOW });
    let m = last(s);
    await loadLocalMomentum(sc, IDS, { cacheKey: KEY, nowMs: NOW + MOMENTUM_CACHE_TTL_MS - 1 });
    const inside = windowReads(s, m);
    m = last(s);
    await loadLocalMomentum(sc, IDS, { cacheKey: KEY, nowMs: NOW + MOMENTUM_CACHE_TTL_MS });
    const at = windowReads(s, m);
    record("L8-expiry", { insideTtlWindowReads: inside, atTtlWindowReads: at });
    assert.equal(inside, 0); assert.equal(at, 1);
    assert.deepEqual(readLocalTrendStates(KEY, NOW + 2 * MOMENTUM_CACHE_TTL_MS), {}, "an expired entry reads as not computed");
  });

  it("L9 CONTROL: 1,500 rows with ONE served_at page across the 1,000-row boundary exactly once each", async () => {
    const at = new Date(NOW - 3_600_000).toISOString();
    const rows = Array.from({ length: 1_500 }, (_, i) => ({ id: `tie#${String(i).padStart(5, "0")}`, surface: "discovery", item_id: i % 2 ? "node/1" : "node/2", outcome: i % 10 ? "impression" : "tap", served_at: at, outcome_at: null, user_id: `u${i}`, session_id: `s${i}` }));
    const tables = structuredClone(FX.tables);
    tables.rank_events = rows;
    tables.feature_flags = tables.feature_flags.map((f: any) => (f.flag === "discovery_trend_normalised_enabled" ? { ...f, enabled: false } : f));
    tables.trend_integrity_reviews = [];
    const s = newControlledStore({ tables });
    const m = last(s);
    const map = await loadLocalMomentum(s.client("lib"), ["node/1", "node/2"], { cacheKey: "lab:ties", nowMs: NOW });
    const expected = computeLocalMomentum(rows as any, NOW);
    const expectedTrends = computeTrendStates(rows as any, NOW);
    record("L9-tied-pages", { windowReads: windowReads(s, m), values: map.values, expected: expected.values });
    assert.equal(windowReads(s, m), 2);
    assert.deepEqual(map.values, expected.values);
    const states = readLocalTrendStates("lab:ties", NOW);
    assert.deepEqual(Object.fromEntries(Object.entries(states).map(([k, r]) => [k, r.state])), Object.fromEntries(Object.entries(expectedTrends).map(([k, r]) => [k, r.state])));
  });

  it("L10 CONTROL: a correction in one candidate set leaves an unrelated set's reading, pick and zero-window hit alone", async () => {
    const s = newStore({ wide: true });
    const sc = s.client("lib");
    await loadLocalMomentum(sc, IDS, { cacheKey: KEY, nowMs: NOW });
    await loadLocalMomentum(sc, OTHER_IDS, { cacheKey: OTHER_KEY, nowMs: NOW });
    const before = readBack(OTHER_KEY, OTHER_IDS, NOW);
    push(s, review("node/1", "suppressed", NOW + 1));
    const m = last(s);
    await loadLocalMomentum(sc, OTHER_IDS, { cacheKey: OTHER_KEY, nowMs: NOW + 2 });
    const afterOther = readBack(OTHER_KEY, OTHER_IDS, NOW + 2);
    const otherWindow = windowReads(s, m);
    await loadLocalMomentum(sc, IDS, { cacheKey: KEY, nowMs: NOW + 3 });
    const mine = readBack(KEY, IDS, NOW + 3);
    record("L10-unrelated-set", { before, afterOther, otherWindow, mine });
    assert.ok(before.pool.length > 0, "precondition: the other set has a pool");
    assert.deepEqual(afterOther, before); assert.equal(otherWindow, 0);
    assert.ok(mine.pool.length > 0, "the corrected set still serves its other readings (its own correction is L5's assertion)");
  });

  it("L11 DECISION (both trees): suppression withdraws the claim, the reason and the re-test, NOT the momentum scalar a surging place adds to ranking (census-discovery §93.8 item 4)", async () => {
    const H = 3_600_000;
    const ev: any[] = [];
    let n = 0;
    const row = (item: string, outcome: string, ago: number, u: string) => ev.push({ id: `surge#${String(++n).padStart(5, "0")}`, surface: "discovery", item_id: item, outcome, served_at: new Date(NOW - ago).toISOString(), outcome_at: outcome === "impression" ? null : new Date(NOW - ago + 60_000).toISOString(), user_id: u, session_id: `s${n}` });
    for (let i = 0; i < 25; i++) row("node/9", "impression", (72 + i * 24) * H, `b${i}`);
    for (let i = 0; i < 60; i++) { row("node/9", "impression", (1 + i * 0.5) * H, `r${i}`); if (i % 2 === 0) row("node/9", "save", (1 + i * 0.5) * H, `r${i}`); }
    const tables = structuredClone(FX.tables);
    tables.rank_events = ev;
    tables.feature_flags = tables.feature_flags.map((f: any) => (f.flag === "discovery_trend_normalised_enabled" ? { ...f, enabled: false } : f));  // v1: the scalar every ranker multiplies today
    tables.trend_integrity_reviews = [review("node/9", "suppressed", NOW - 1_000)];
    const s = newControlledStore({ tables });
    const map = await loadLocalMomentum(s.client("lib"), ["node/9", "node/2"], { cacheKey: "lab:surge", nowMs: NOW });
    const states = readLocalTrendStates("lab:surge", NOW);
    record("L11-momentum-scalar", { momentum: map.values, state: states["node/9"] ?? null });
    assert.ok((map.values["node/9"] ?? 0) > 0, "the scalar is still served to the ranker");
    assert.equal(states["node/9"]?.state, "unknown"); assert.equal(states["node/9"]?.lifecycle ?? "inactive", "inactive");
    assert.equal(trendReasonFor(states["node/9"]!.state), null, "no claim and no reason");
  });
});

describe("Discovery list continuity", () => {
  it("carries 1,601 eligible rows across 81 changing orders without exposing content or reusing a prior offset", () => {
    const previous = process.env.SESSION_SECRET;
    try {
      process.env.SESSION_SECRET = "local-only-page-list-fixture-key-for-tests";
      const rows = Array.from({length: 1601}, (_, i) => ({id: "place/" + i, revision: 0}));
      const keys = new Set<string>();
      let walk: string | null = "start";
      let offset = 0;
      let pages = 0;
      let maxLength = 0;
      while (walk) {
        const current = rows.reverse().map(row => ({...row, revision: ++row.revision}));
        const page: ReturnType<typeof discoveryPage<typeof current[number]>> = discoveryPage(current, "test-viewer", {walk, category:"food"}, offset, 20, NOW + pages);
        assert.ok(page);
        assert.ok(++pages <= 81);
        for (const p of page.places) {
          assert.equal(p.revision, pages);
          assert.ok(!keys.has(p.id));
          keys.add(p.id);
        }
        offset += page.places.length;
        walk = page.fields.pageWalk ?? null;
        maxLength = Math.max(maxLength, walk?.length ?? 0);
        if (walk) {
          assert.equal(discoveryPage(current, "test-viewer", {walk, category:"food"}, offset + 20, 20, NOW + pages), null);
          assert.equal(discoveryPage(current, "test-viewer", {walk, category:"food"}, offset, 20, NOW - 1), null);
          assert.equal(discoveryPage(current, "test-viewer", {walk, category:"food"}, offset, 20, NOW + 600_000), null);
        }
      }
      assert.equal(keys.size, 1601);
      assert.equal(pages, 81);
      assert.ok(maxLength < 330);
      record("walk-large", { places: keys.size, pages, maxLength });
      assert.equal(discoveryPage([rows[0]!,rows[0]!], "test-viewer", {walk:"start"}, 0, 20, NOW), null);
      delete process.env.SESSION_SECRET;
      assert.equal(discoveryPage(rows, "test-viewer", {walk:"start"}, 0, 20, NOW), null);
      assert.deepEqual(discoveryPage(rows, "test-viewer", {}, 5, 20, NOW)?.places, rows.slice(5, 25));
    } finally {
      if (previous === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = previous;
    }
  });
});
