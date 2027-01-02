/**
 * Discovery trend corrections across cached pages — the SERVED path
 * (work/REPORT.md, "serve scenarios"). SYNTHETIC evidence only: real
 * `routes/discovery.ts` workers (child processes, ephemeral loopback ports)
 * over ONE controlled store; no network, no real project, no device.
 *
 * What is under test: after the first successful GET /discovery, which stale
 * or revoked trend facts still shape the NEXT response — its rows, its
 * rediscovery re-test (the one ordering change a trend reading makes on this
 * path) and the exposure row that records it — on the same worker, another
 * worker, and a restarted one. The place itself stays public throughout: a
 * suppressed trend is no claim and no re-test, never a hidden row.
 *
 * The contract each step asserts (census-discovery §47, §58.2, §93; REPORT.md
 * "contract"): a revocation (a suppressing or unreadable review, a protected
 * zone) holds on the next request; an addition (a clearance) may wait for the
 * 10-minute TTL but must arrive by it; an unread source is never cached past
 * the outage; unchanged facts replay the cached reading exactly.
 *
 * Every scenario writes its observations to $TREND_LAB_OUT/<name>.json when
 * set, so the same inputs, versions and clock can be compared before and after.
 */
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { newControlledStore, type ControlledStore } from "./helpers/trendControlledStore.js";
import { WorkerPool, type Served } from "./helpers/trendWorkerPool.js";
import { applyRediscoveryRetest } from "../lib/discoveryTrendRediscovery.js";
import { MOMENTUM_CACHE_TTL_MS } from "../lib/discoveryLocalMomentum.js";

const FIXTURE_PATH = new URL("./fixtures/discoveryTrendLab.fixture.json", import.meta.url);
const FIXTURE_RAW = readFileSync(FIXTURE_PATH);
/** Frozen: the fixture's sha256 (work/evidence/fixture-hashes.txt). A changed input is a different experiment. */
const FIXTURE_SHA256 = "04a4a1e5ef4010ce8a0d490c9ef7bb282f12decf07e9feea55082ad285f10f13";
const FX = JSON.parse(FIXTURE_RAW.toString("utf8"));
const NOW = Date.parse(FX.now);
const API_DIR = fileURLToPath(new URL("../..", import.meta.url));
const OUT = process.env["TREND_LAB_OUT"] ?? null;
const TOK_A = "tok-a";
const TOK_B = "tok-b";
const PATH: string = FX.path;

let reviewN = 0;
function review(subject_id: string, verdict: string, atMs: number, subject_kind = "place") {
  reviewN += 1;
  return { id: `rev-${String(reviewN).padStart(4, "0")}`, subject_kind, subject_id, verdict, evidence: {}, reason: "lab", reviewed_by: null, created_at: new Date(atMs).toISOString() };
}

interface Lab { store: ControlledStore; pool: WorkerPool }
// Keep the historical input byte-for-byte. Only the worker seed uses the
// newer key format, with the exact centre from this fixture's request.
function seedAtFixtureCentre(cache: Record<string, unknown[]>) {
  const params = new URLSearchParams(PATH.split("?")[1]);
  const lat = params.get("lat"), lng = params.get("lng");
  assert.ok(lat && lng);
  return Object.fromEntries(Object.entries(cache).map(([key, rows]) => [key + `:at(${lat},${lng})`, rows]));
}

const live: Lab[] = [];
function newLab(opts: { wide?: boolean; retest?: boolean; now?: number } = {}): Lab {
  const tables = structuredClone(FX.tables);
  if (opts.wide) tables.rank_events = structuredClone(FX.tablesWideRankEvents);
  if (opts.retest === false) tables.feature_flags = tables.feature_flags.map((f: any) => (f.flag === "discovery_trend_rediscovery_retest_enabled" ? { ...f, enabled: false } : f));
  const store = newControlledStore({ users: FX.tokens, tables });
  const pool = new WorkerPool(store, API_DIR, opts.now ?? NOW, seedAtFixtureCentre(opts.wide ? FX.cacheAWide : FX.cacheA));
  const lab = { store, pool };
  live.push(lab);
  return lab;
}
after(async () => { for (const l of live) await l.pool.stopAll(); });

/** What one served response says about trends: order, re-test, attribution. */
function view(s: Served, label: string) {
  const stamped = s.impressions.filter((r) => r.rediscoveryRetest === 1).map((r) => r.item_id);
  const attribution = s.rows.every((row, i) => s.impressions.some((imp) => imp.item_id === row.id && imp.position === i && imp.recommendation_id === row.recommendationId));
  return {
    label, worker: s.worker, status: s.status, ids: s.rows.map((r) => r.id), retest: stamped,
    recommendationIds: s.rows.map((r) => r.recommendationId), attribution,
    reads: { rank_events: s.reads["rank_events"] ?? 0, trend_integrity_reviews: s.reads["trend_integrity_reviews"] ?? 0, protected_zones: s.reads["protected_zones"] ?? 0, feature_flags: s.reads["feature_flags"] ?? 0, total: Object.values(s.reads).reduce((a, b) => a + b, 0) },
  };
}
type View = ReturnType<typeof view> & { cache?: any };
/** view() plus the worker's cached readings, reason strings and pick for the served candidate set. */
async function look(pool: WorkerPool, s: Served, label: string, ids?: readonly string[]): Promise<View> {
  const v = view(s, label);
  return { ...v, cache: await pool.introspect(s.worker, ids ?? v.ids) };
}
const momentumReads = (store: ControlledStore, mark: number) => store.log.filter((q) => q.seq > mark && q.table === "rank_events" && q.ops.some((o) => o.m === "range")).length;
const lastSeq = (store: ControlledStore) => (store.log.length ? store.log[store.log.length - 1]!.seq : 0);

function record(name: string, data: unknown): void {
  if (!OUT) return;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/${name}.json`, JSON.stringify(data, null, 1) + "\n");
}

/** The page with the re-test flag OFF (same store, same clock): the order a re-test permutes. */
let naturalCache: string[] | null = null;
async function naturalOrder(): Promise<string[]> {
  if (naturalCache) return naturalCache;
  const lab = newLab({ retest: false });
  await lab.pool.start("nat");
  const s = await lab.pool.get("nat", PATH, TOK_A);
  await lab.pool.stop("nat");
  assert.equal(s.status, 200);
  naturalCache = s.rows.map((r) => r.id);
  return naturalCache;
}
const withRetest = (natural: string[], pick: string | null) => applyRediscoveryRetest(natural, pick).order;

describe("fixture", () => {
  it("F0 the fixture is the frozen one", () => {
    assert.equal(createHash("sha256").update(FIXTURE_RAW).digest("hex"), FIXTURE_SHA256);
    for (const cache of [FX.cacheA, FX.cacheAWide]) {
      assert.deepEqual(seedAtFixtureCentre(cache), { "miami:for_you:10:at(25.77,-80.19)": cache["miami:for_you:10"] });
    }
  });
});

describe("served path — GET /discovery (Cache A hit, PDE rank every request, modifiers + v2 + re-test ON)", () => {
  it("S0 CONTROL: unchanged facts replay the cached reading exactly; the re-test and attribution hold; the hit re-reads no rank_events window", async () => {
    const nat = await naturalOrder();
    const { store, pool } = newLab();
    await pool.start("w1");
    const m0 = lastSeq(store);
    const warm = await look(pool, await pool.get("w1", PATH, TOK_A), "warm");
    const m1 = lastSeq(store);
    const hit = await look(pool, await pool.get("w1", PATH, TOK_A), "hit");
    const obs = { natural: nat, steps: [warm, hit], momentumWindowReads: { warm: momentumReads(store, m0) - momentumReads(store, m1), hit: momentumReads(store, m1) } };
    record("S0-control", obs);
    assert.deepEqual(warm.ids, withRetest(nat, "node/1"), "the period's pick, node/1, moves to the middle slot");
    assert.deepEqual(warm.retest, ["node/1"]);
    assert.deepEqual(hit.ids, warm.ids, "a hit replays the same order");
    assert.deepEqual(hit.retest, ["node/1"]);
    assert.ok(warm.attribution && hit.attribution, "every served row joins its own impression row (item, position, recommendation id)");
    assert.notDeepEqual(hit.recommendationIds, warm.recommendationIds, "each response mints its own exposure");
    assert.equal(obs.momentumWindowReads.hit, 0, "the cache is not disabled: a hit reads no rank_events window");
    assert.ok(hit.reads.trend_integrity_reviews <= 1, "at most one (batched) review read on a hit");
  });

  it("S1 suppress after warm: the NEXT request on the same worker drops node/1's re-test and re-tests node/3; node/1 stays served (public)", async () => {
    const nat = await naturalOrder();
    const { store, pool } = newLab();
    await pool.start("w1");
    const warm = await look(pool, await pool.get("w1", PATH, TOK_A), "warm");
    await pool.setClock(NOW + 1_000);
    store.world.tables["trend_integrity_reviews"]!.push(review("node/1", "suppressed", NOW + 1_000));
    const next = await look(pool, await pool.get("w1", PATH, TOK_A), "next request after suppression (same worker, inside TTL)");
    await pool.setClock(NOW + MOMENTUM_CACHE_TTL_MS + 1);
    const expired = await look(pool, await pool.get("w1", PATH, TOK_A), "after the TTL");
    record("S1-suppress-after-warm", { natural: nat, steps: [warm, next, expired] });
    assert.deepEqual(warm.retest, ["node/1"]);
    assert.ok(next.ids.includes("node/1"), "a suppressed trend does not hide the public place");
    assert.deepEqual(next.retest, ["node/3"], `the suppression must hold on the next request; served ${JSON.stringify(next.retest)}`);
    assert.deepEqual(next.ids, withRetest(nat, "node/3"));
    assert.ok(next.attribution);
    assert.deepEqual(expired.retest, ["node/3"]);
  });

  it("S2 suppressed before warm, then CLEARED: clearance arrives no later than the TTL (positive control for a valid clearance)", async () => {
    const nat = await naturalOrder();
    const { store, pool } = newLab();
    store.world.tables["trend_integrity_reviews"]!.push(review("node/1", "suppressed", NOW - 60_000));
    await pool.start("w1");
    const warm = await look(pool, await pool.get("w1", PATH, TOK_A), "warm, node/1 suppressed");
    await pool.setClock(NOW + 1_000);
    store.world.tables["trend_integrity_reviews"]!.push(review("node/1", "cleared", NOW + 1_000));
    const next = await look(pool, await pool.get("w1", PATH, TOK_A), "next request after clearance");
    await pool.setClock(NOW + MOMENTUM_CACHE_TTL_MS + 1);
    const expired = await look(pool, await pool.get("w1", PATH, TOK_A), "after the TTL");
    record("S2-suppressed-then-cleared", { natural: nat, steps: [warm, next, expired] });
    assert.deepEqual(warm.retest, ["node/3"]);
    assert.deepEqual(expired.retest, ["node/1"], "a valid clearance must take effect by the TTL");
    assert.deepEqual(expired.ids, withRetest(nat, "node/1"));
    // Allowed either way by the freshness contract; recorded, and pinned to the fixed behaviour:
    assert.deepEqual(next.retest, ["node/1"], "after the fix the clearance is read on the next request");
  });

  it("S3 unreadable review at warm, then recovery: fail closed during the outage, and the outage is not cached past recovery", async () => {
    const { store, pool } = newLab();
    await pool.start("w1");
    store.world.errorTables.add("trend_integrity_reviews");
    const during = await look(pool, await pool.get("w1", PATH, TOK_A), "warm during review outage");
    const during2 = await look(pool, await pool.get("w1", PATH, TOK_A), "retry during outage");
    store.world.errorTables.delete("trend_integrity_reviews");
    const recovered = await look(pool, await pool.get("w1", PATH, TOK_A), "first request after recovery (inside TTL)");
    record("S3-unread-review", { steps: [during, during2, recovered] });
    assert.deepEqual(during.retest, [], "an unread review is no claim and no re-test");
    assert.deepEqual(during2.retest, []);
    assert.deepEqual(recovered.retest, ["node/1"], `the withheld reading must not outlive the outage; served ${JSON.stringify(recovered.retest)}`);
  });

  it("S4 withdrawal while a refresh is in flight: the in-flight response may keep the claim, the NEXT one may not", async () => {
    const { store, pool } = newLab();
    await pool.start("w1");
    // Hold the cold request after its momentum load (its first trail_follows read comes after it).
    const held = store.hold((q) => q.table === "trail_follows" && q.tag === "w1");
    const inflight = pool.get("w1", PATH, TOK_A);
    await held.hit;
    store.world.tables["trend_integrity_reviews"]!.push(review("node/1", "suppressed", NOW));
    held.release();
    const a = await look(pool, await inflight, "in-flight cold request (review read before the withdrawal)");
    const d = await look(pool, await pool.get("w1", PATH, TOK_A), "next request");
    record("S4-withdrawal-in-flight", { steps: [a, d] });
    assert.deepEqual(a.retest, ["node/1"], "precondition: the in-flight request read its review before the withdrawal");
    assert.deepEqual(d.retest, ["node/3"], `the withdrawal must hold on the next request; served ${JSON.stringify(d.retest)}`);
  });

  it("S5 late success after invalidation: a refresh that started before a protected zone appeared cannot repopulate the pool a blocked request reads", async () => {
    const { store, pool } = newLab();
    await pool.start("w1");
    const isWindowRead = (q: any) => q.table === "rank_events" && q.tag === "w1" && q.ops.some((o: any) => o.m === "range");
    const heldA = store.hold(isWindowRead);
    const reqA = pool.get("w1", PATH, TOK_A);
    await heldA.hit;
    store.world.tables["protected_zones"]!.push({ id: "zone-lab-1", active: true });
    const heldC = store.hold((q) => q.table === "trail_follows" && q.tag === "w1");
    const reqC = pool.get("w1", PATH, TOK_B);
    await heldC.hit;          // C has seen the zone (cleared the cache, no momentum) and waits before its re-test
    heldA.release();
    const a = await look(pool, await reqA, "A: refresh that passed the zone check before the zone appeared");
    heldC.release();
    const c = await look(pool, await reqC, "C: request that saw the zone, completed after A's late success");
    const e = await look(pool, await pool.get("w1", PATH, TOK_A), "E: next request, zone still active");
    store.world.tables["protected_zones"] = [];
    const f = await look(pool, await pool.get("w1", PATH, TOK_A), "F: zone removed");
    record("S5-late-success-zone", { steps: [a, c, e, f] });
    assert.deepEqual(c.retest, [], `a request that observed the zone rule was served a re-test from a late, unfiltered refresh: ${JSON.stringify(c.retest)}`);
    assert.deepEqual(e.retest, [], "while the zone is active nothing is re-tested");
    assert.deepEqual(f.retest, ["node/1"], "positive control: lifting the zone restores the reading");
  });

  it("S6 independent workers and restart: a warm second worker and the restarted first agree with a cold third", async () => {
    const { store, pool } = newLab();
    await pool.start("w1"); await pool.start("w2");
    const w1warm = await look(pool, await pool.get("w1", PATH, TOK_A), "w1 warm");
    const w2warm = await look(pool, await pool.get("w2", PATH, TOK_A), "w2 warm");
    await pool.setClock(NOW + 1_000);
    store.world.tables["trend_integrity_reviews"]!.push(review("node/1", "suppressed", NOW + 1_000));
    const w2next = await look(pool, await pool.get("w2", PATH, TOK_A), "w2 next (warm, other worker)");
    await pool.start("w3");
    const w3cold = await look(pool, await pool.get("w3", PATH, TOK_A), "w3 cold");
    await pool.stop("w1"); await pool.start("w1");
    const w1restart = await look(pool, await pool.get("w1", PATH, TOK_A), "w1 after restart");
    record("S6-workers-restart", { steps: [w1warm, w2warm, w2next, w3cold, w1restart] });
    assert.deepEqual(w1warm.retest, ["node/1"]); assert.deepEqual(w2warm.retest, ["node/1"]);
    assert.deepEqual(w3cold.retest, ["node/3"], "a cold worker computes the corrected reading");
    assert.deepEqual(w1restart.retest, ["node/3"], "a restart keeps nothing stale (the store is the only shared state)");
    assert.deepEqual(w2next.retest, ["node/3"], `a warm worker must not lag the cold one past the next request: ${JSON.stringify(w2next.retest)}`);
  });

  it("S7 a new viewer shares the public reading and none of the first viewer's exposure; reads stay bounded", async () => {
    const { store, pool } = newLab();
    await pool.start("w1");
    const a = await look(pool, await pool.get("w1", PATH, TOK_A), "viewer A warm");
    const m = lastSeq(store);
    const b = await look(pool, await pool.get("w1", PATH, TOK_B), "viewer B first request");
    const bWindow = momentumReads(store, m);
    await pool.setClock(NOW + 1_000);
    store.world.tables["trend_integrity_reviews"]!.push(review("node/1", "suppressed", NOW + 1_000));
    const b2 = await look(pool, await pool.get("w1", PATH, TOK_B), "viewer B after suppression");
    const a2 = await look(pool, await pool.get("w1", PATH, TOK_A), "viewer A after suppression");
    record("S7-new-viewer", { steps: [a, b, b2, a2], viewerBMomentumWindowReads: bWindow });
    assert.deepEqual([...b.ids].sort(), [...a.ids].sort(), "the same candidate set (final order is the viewer's own)");
    assert.deepEqual(b.cache.states, a.cache.states, "the same public reading");
    assert.deepEqual(b.retest, ["node/1"]);
    assert.equal(bWindow, 0, "the second viewer reuses the user-independent entry");
    assert.ok(a.recommendationIds.every((id) => !b.recommendationIds.includes(id)), "no exposure id crosses viewers");
    // The pick is public (node/3 for both); whether it MOVES is the viewer's own order: the re-test only
    // moves a pick that sits below the middle slot, so B (node/3 already above it) is stamped nothing.
    for (const v of [b2, a2]) {
      assert.equal(v.cache.pick, "node/3", `${v.label}: the suppressed node/1 is no longer the pick`);
      assert.ok(!v.retest.includes("node/1"), `${v.label}: node/1 is not re-tested`);
      const slot = Math.floor(v.ids.length / 2);
      if (v.retest.length === 0) assert.ok(v.ids.indexOf("node/3") <= slot, `${v.label}: unstamped only because node/3 already sat at or above the slot`);
      else { assert.deepEqual(v.retest, ["node/3"]); assert.equal(v.ids.indexOf("node/3"), slot, `${v.label}: a stamped pick sits at the slot`); }
    }
    assert.deepEqual(a2.retest, ["node/3"]);
  });

  it("S8 blocked creator, both directions: viewer-specific eligibility changes the viewer's rows, never the public reading or another viewer's page", async () => {
    const { store, pool } = newLab();
    const A = FX.ids.VIEWER_A, S = FX.ids.SUB_S;
    await pool.start("w1");
    const a0 = await look(pool, await pool.get("w1", PATH, TOK_A), "A warm");
    const b0 = await look(pool, await pool.get("w1", PATH, TOK_B), "B warm");
    store.world.tables["blocks"]!.push({ blocker_id: A, blocked_id: S });
    const a1 = await look(pool, await pool.get("w1", PATH, TOK_A), "A after A blocks S");
    const b1 = await look(pool, await pool.get("w1", PATH, TOK_B), "B while A blocks S");
    store.world.tables["blocks"] = [{ blocker_id: S, blocked_id: A }];
    const a2 = await look(pool, await pool.get("w1", PATH, TOK_A), "A after S blocks A");
    store.world.tables["blocks"] = [];
    const a3 = await look(pool, await pool.get("w1", PATH, TOK_A), "A after unblock");
    record("S8-blocked-creator", { steps: [a0, b0, a1, b1, a2, a3] });
    for (const s of [a1, a2]) {
      assert.ok(!s.ids.includes("db/p2"), `${s.label}: the blocked creator's place is withheld`);
      assert.deepEqual(s.ids, a0.ids.filter((id) => id !== "db/p2"), `${s.label}: nothing else on A's page moves`);
      assert.equal(s.cache.pick, "node/1", `${s.label}: the public reading picks the same re-test (already at the slot, so no move is stamped)`);
      assert.deepEqual(s.cache.states, a0.cache.states, `${s.label}: the per-place readings are the public aggregate, unchanged`);
    }
    assert.deepEqual(b1.ids, b0.ids, "another viewer's page is untouched");
    assert.deepEqual(a3.ids, a0.ids, "unblocking restores the row on the next request");
  });

  it("S9 unrelated lawful material and other id spellings do not move the reading (the review key is the trend key, verbatim)", async () => {
    const { store, pool } = newLab();
    await pool.start("w1");
    const warm = await look(pool, await pool.get("w1", PATH, TOK_A), "warm");
    store.world.tables["trend_integrity_reviews"]!.push(
      review("node/99", "suppressed", NOW), review("node/1", "suppressed", NOW, "trail"),
      review("NODE/1", "suppressed", NOW), review("1", "suppressed", NOW), review("node/1", "confirmed", NOW),
    );
    store.world.tables["rank_events"]!.push(...FX.tables.rank_events.filter((r: any) => r.item_id === "node/1").map((r: any) => ({ ...r, id: r.id.replace("node/1", "node/99"), item_id: "node/99" })));
    const next = await look(pool, await pool.get("w1", PATH, TOK_A), "after unrelated reviews, a variant spelling and a confirmed verdict");
    record("S9-unrelated-material", { steps: [warm, next] });
    assert.deepEqual(next.ids, warm.ids);
    assert.deepEqual(next.retest, ["node/1"]);
    assert.deepEqual(next.cache.states, warm.cache.states);
  });

  it("S10 tied review timestamps: the verdict in force does not depend on physical row order", async () => {
    const outs: View[] = [];
    for (const order of [["suppressed", "cleared"], ["cleared", "suppressed"]]) {
      const { store, pool } = newLab();
      for (const v of order) store.world.tables["trend_integrity_reviews"]!.push(review("node/1", v, NOW - 1_000));
      await pool.start("w1");
      outs.push(await look(pool, await pool.get("w1", PATH, TOK_A), `tie inserted ${order.join(" then ")}`));
      await pool.stop("w1");
    }
    record("S10-tied-reviews", { steps: outs });
    assert.deepEqual(outs[0]!.retest, outs[1]!.retest, `the in-force verdict flipped with insertion order: ${JSON.stringify(outs.map((o) => o.retest))}`);
    assert.deepEqual(outs[0]!.retest, ["node/3"], "a tie that includes a suppression is held suppressed (fail closed)");
  });

  it("S11 expired entries: hit just inside the TTL, recompute at it; a clock rollback cannot replay a future window", async () => {
    const { store, pool } = newLab();
    await pool.start("w1");
    const warm = await look(pool, await pool.get("w1", PATH, TOK_A), "warm at NOW");
    await pool.setClock(NOW + MOMENTUM_CACHE_TTL_MS - 1);
    let m = lastSeq(store);
    const inside = await look(pool, await pool.get("w1", PATH, TOK_A), "NOW + TTL - 1 ms");
    const insideReads = momentumReads(store, m);
    await pool.setClock(NOW + MOMENTUM_CACHE_TTL_MS);
    m = lastSeq(store);
    const at = await look(pool, await pool.get("w1", PATH, TOK_A), "NOW + TTL");
    const atReads = momentumReads(store, m);
    await pool.setClock(NOW + MOMENTUM_CACHE_TTL_MS - 5_000);
    m = lastSeq(store);
    const back = await look(pool, await pool.get("w1", PATH, TOK_A), "clock stepped back 5 s (entry newer than the request)");
    const backReads = momentumReads(store, m);
    record("S11-expiry", { steps: [warm, inside, at, back], momentumWindowReads: { inside: insideReads, at: atReads, back: backReads } });
    assert.equal(insideReads, 0, "inside the TTL: a hit");
    assert.ok(atReads >= 1, "at the TTL: the window is read again");
    assert.ok(backReads >= 1, "future window must be discarded");
    for (const s of [inside, at, back]) assert.deepEqual(s.retest, ["node/1"]);
  });

  it("S12 a second page with tied rows: pages partition the list with unchanged facts, on any worker; a correction between pages takes effect on the next page", async () => {
    const { store, pool } = newLab({ wide: true });
    await pool.start("w1"); await pool.start("w2");
    const tokens = ["", "start"];
    const page = async (w: string, n: number) => {
      const s = await pool.get(w, `${PATH}&page=${n}&walk=${tokens[n]}`, TOK_A);
      if (n < 3 && !tokens[n + 1]) tokens[n + 1] = s.body.pageWalk;
      return s;
    };
    const p1 = view(await page("w1", 1), "w1 page 1");
    const p2 = view(await page("w1", 2), "w1 page 2");
    const p3 = view(await page("w1", 3), "w1 page 3");
    const p2w2 = view(await page("w2", 2), "w2 page 2 (cold worker)");
    const all = [...p1.ids, ...p2.ids, ...p3.ids];
    const cacheBefore = await pool.introspect("w1", all);
    await pool.setClock(NOW + 1_000);
    const pick1 = [...p1.retest, ...p2.retest, ...p3.retest];
    store.world.tables["trend_integrity_reviews"]!.push(review(pick1[0] ?? "none", "suppressed", NOW + 1_000));
    const q3 = view(await page("w1", 3), "w1 page 3 after the pick was suppressed (pages 1–2 served before)");
    const q2 = view(await page("w1", 2), "w1 page 2 re-requested after the suppression");
    const cacheAfter = await pool.introspect("w1", all);
    record("S12-paging-ties", { steps: [p1, p2, p3, p2w2, q2, q3], pick: pick1, cacheBefore, cacheAfter });
    assert.deepEqual([...p1.ids, ...p2.ids, ...q3.ids].sort(), [...all].sort(), "a correction must neither skip nor repeat any row");
    assert.ok([p1,p2,p3,q2,q3,p2w2].every(s => s.attribution && s.status === 200));
    assert.equal(new Set(all).size, all.length, "no row twice across pages");
    assert.equal(all.length, 47, "44 tied OSM rows + 3 community rows, each served once");
    assert.deepEqual(p2w2.ids, p2.ids, "tied rows order identically on another worker");
    assert.equal(pick1.length, 1, "exactly one re-test across the three pages");
    assert.ok(!q2.retest.includes(pick1[0]!) && !q3.retest.includes(pick1[0]!), "the suppressed pick is not re-tested on a later page");
  });

  it("S13 a re-test period change after page 2 still serves all 47 places once", async () => {
    const T0 = Date.parse("2026-09-27T23:59:58Z");   // the last seconds of a 24 h re-test period
    const { pool } = newLab({ wide: true, now: T0 });
    await pool.start("w1");
    let token = "start";
    const page = async (n: number) => {
      const s = await pool.get("w1", `${PATH}&page=${n}&walk=${token}`, TOK_A);
      token = s.body.pageWalk;
      return s;
    };
    const p1 = view(await page(1), "page 1 at 23:59:58");
    const p2 = view(await page(2), "page 2 at 23:59:58");
    await pool.setClock(T0 + 3_000);                   // 00:00:01: inside the momentum TTL, a new period
    const p3 = view(await page(3), "page 3 at 00:00:01 (cache hit, new period)");
    const walked = [...p1.ids, ...p2.ids, ...p3.ids];
    const dup = [...new Set(walked.filter((id, i) => walked.indexOf(id) !== i))];
    const picks = [...p1.retest, ...p2.retest, ...p3.retest];
    record("S13-period-rollover-walk", { steps: [p1, p2, p3], duplicated: dup, distinct: new Set(walked).size, picks });
    assert.deepEqual(picks, ["node/141"], "the old period's pick was stamped on page 2");
    assert.deepEqual(dup, []);
    assert.equal(new Set(walked).size, 47);
    assert.equal(token, null);
    assert.ok([p1,p2,p3].every(s => s.attribution && s.status === 200));
  });

  it("S14 continuation follows a restart and rejects changes to scope, membership, offset, proof or expiry before exposure", async () => {
    const { store, pool } = newLab({ wide: true });
    await pool.start("w1");
    const first = await pool.get("w1", PATH + "&walk=start", TOK_A);
    const { pageWalk, cursor } = first.body;
    assert.equal(typeof pageWalk, "string");
    assert.ok(!pageWalk.includes("node") && !pageWalk.includes(FX.ids.VIEWER_A));
    await pool.stop("w1");
    await pool.start("w1");
    const next = PATH + "&cursor=" + cursor + "&walk=" + pageWalk;
    const second = await pool.get("w1", next, TOK_A);
    assert.equal(second.status, 200);
    assert.equal(new Set([...first.rows,...second.rows].map(r => r.id)).size, 40);
    const before = store.world.writes.length;
    async function refused(path: string, token = TOK_A) {
      const response = await pool.get("w1", path, token);
      assert.equal(response.status, 409);
      assert.deepEqual(response.body, { error: "discovery_walk_changed" });
    }
    await refused(next, TOK_B);
    await refused(next + "&context=in_city");
    await refused(next.replace("cursor=" + cursor, "page=3"));
    await refused(next + "z");
    store.world.tables["blocks"]!.push({ blocker_id: FX.ids.SUB_S, blocked_id: FX.ids.VIEWER_A });
    await refused(next);
    assert.equal(store.world.writes.slice(before).filter((w: any) => w.table === "rank_events" || w.table === "rpc:record_discovery_serve_request").length, 0);
    const restart = await pool.get("w1", PATH + "&walk=start", TOK_A);
    assert.equal(restart.body.total, 46);
    assert.ok(!restart.rows.some(r => r.id === "db/p2"));
    store.world.tables["blocks"] = [];
    await pool.setClock(NOW + MOMENTUM_CACHE_TTL_MS);
    await refused(next);
  });
});
