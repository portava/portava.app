/**
 * discoveryCandidateSources — census-discovery §85 (lane W10-R3), DC-12 and
 * DV-49: `06` §2's candidate sources on the PDE path, behind
 * `discovery_candidate_sources_enabled` (3480, seeded FALSE).
 *
 * CONTROLLED DATA (helpers/candidateWorld.ts). These tests prove the code does
 * what it says over a fixed corpus; they are not production evidence and claim
 * nothing about effectiveness.
 *
 *   S1  each built retrieval returns exactly the rows its source names
 *   S2  generated rows reach the ranked output on the served path; pool rows a
 *       retrieval names are CLAIMED, not duplicated
 *   S3  eligibility: blocked, inactive, demo, other-city and off-tab rows are
 *       never generated
 *   S4  the Map reader and shadow runs (served:false) never add a row
 *   S5  graph (DV-49): a place needs two distinct travellers
 *   S6  circle context runs only under its own consent-gated flag
 *   S7  a failed read is reported per source and the others still run
 *   S8  every scored row carries its sources to rank_events (record_metadata)
 *   S9  the flag is read from feature_flags, fail-closed
 *   M1–M3  a generated row is the route's row, field for field
 *
 * Runtime: node:test + node:assert/strict.
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rankForViewer } from "../lib/discoveryPde.js";
import { invalidateDiscoveryModifiersFlagCache } from "../lib/discoveryModifiers.js";
import { PIPELINE_FLAGS_OFF, loadPipelineFlags, type PipelineFlags } from "../lib/discoveryCandidates/pipelineFlags.js";
import { generateCandidates, MAX_GENERATED } from "../lib/discoveryCandidates/generate.js";
import {
  retrieveFollowedCreators, retrieveCurrentTrail, retrieveRelatedTrails, retrieveTripDestination, retrieveSavedSimilar,
  retrieveTrendingLocal, retrieveEmergingDiscoveries, retrieveExplorationPool, retrieveGraphRelated, retrieveCircleContext,
  type RetrievalContext,
} from "../lib/discoveryCandidates/retrievals.js";
import { DISCOVERY_PLACES_SELECT, CANONICAL_PLACES_SELECT, DEMO_SOURCES, mapDiscoveryPlacesRow } from "../lib/discoveryCandidates/materialize.js";
import { DISCOVERY_CANDIDATE_SOURCES, SPEC_06_CANDIDATE_SOURCES } from "../lib/discoveryCandidates/candidateSources.js";
import { pdeFeatureProvenanceFeatures, PDE_ITEM_PIPELINE_KEYS } from "../lib/discoveryRankProvenance.js";
import { DISCOVERY_FEATURE_KEY_CLASSES } from "../lib/discoveryRecommendationRecord.js";
import { makeFakeCandidateDb, flagRow } from "./helpers/fakeCandidateDb.js";
import { NOW, P, VIEWER, pool, viewer, world } from "./helpers/candidateWorld.js";

const ON: PipelineFlags = { ...PIPELINE_FLAGS_OFF, candidateSources: true };
const db = (over: Parameters<typeof makeFakeCandidateDb>[1] = {}) => makeFakeCandidateDb(world(), over);
const ctxOf = (sc: unknown): RetrievalContext => ({
  sc, userId: VIEWER, cityPrefix: "miami", followedIds: viewer().followedIds,
  viewedPlaceIds: Object.keys(viewer().placeAffinities ?? {}), nowMs: NOW, memo: new Map(),
});

beforeEach(() => invalidateDiscoveryModifiersFlagCache());

describe("S1 — each §85 retrieval returns what its source names", () => {
  it("followed creators: the followed authors' active Miami rows (eligibility is materialisation's)", async () => {
    const r = await retrieveFollowedCreators(ctxOf(db()));
    assert.equal(r.status, "ok");
    assert.ok(r.ids.includes(`db/${P.FOLLOWED}`));
    assert.ok(!r.ids.includes(`db/${P.OTHER_CITY}`), "the city filter is in the read");
  });
  it("current Trail: members of followed, non-archived Trails", async () => {
    const r = await retrieveCurrentTrail(ctxOf(db()));
    assert.deepEqual(r.ids, [`db/${P.TRAIL_MEMBER}`]);
  });
  it("lead ruling D-66: a followed Trail that is PENDING review (or rejected) is no ranking source at all", async () => {
    for (const state of ["pending", "rejected"]) {
      const w = world();
      w.trails = (w.trails as any[]).map((t) => ({ ...t, review_state: state }));
      const r = await retrieveCurrentTrail(ctxOf(makeFakeCandidateDb(w)));
      assert.deepEqual(r.ids, [], state);
    }
  });
  it("related Trails: members of Trails related to a followed one, never the followed one's", async () => {
    const r = await retrieveRelatedTrails(ctxOf(db()));
    assert.deepEqual(r.ids, [`db/${P.RELATED_MEMBER}`]);
  });
  it("trip destination: the viewer's own saved trip ideas, in served id space", async () => {
    const r = await retrieveTripDestination(ctxOf(db()));
    assert.deepEqual(r.ids, [`db/${P.TRIP_IDEA}`, "node/5"]);
  });
  it("saved-similar: same category as a saved place, the saved place itself excluded", async () => {
    const r = await retrieveSavedSimilar(ctxOf(db()));
    assert.ok(r.ids.includes(`db/${P.SIMILAR}`));
    assert.ok(!r.ids.includes(`db/${P.SAVED}`));
    assert.equal(r.ids[0], `db/${P.SIMILAR}`, "ordered by saved_count");
  });
  it("trending local / emerging: the LATEST run's claims only", async () => {
    const t = await retrieveTrendingLocal(ctxOf(db()));
    const e = await retrieveEmergingDiscoveries(ctxOf(db()));
    assert.deepEqual(t.ids, [`db/${P.TRENDING}`, "node/101"]);
    assert.deepEqual(e.ids, [`db/${P.EMERGING}`]);
    assert.ok(!t.ids.includes(`db/${P.STALE_RUN}`), "an older run's claim is not current");
  });
  it("exploration pool: Miami places first submitted inside the window", async () => {
    const r = await retrieveExplorationPool(ctxOf(db()));
    assert.ok(r.ids.includes(`db/${P.NEW_PLACE}`));
    assert.ok(!r.ids.includes(`db/${P.SIMILAR}`), "an old place is not new");
  });
  it("the registry names all eleven `06` §2 sources, and each is built or the caller's", () => {
    assert.equal(SPEC_06_CANDIDATE_SOURCES.length, 11);
    for (const s of SPEC_06_CANDIDATE_SOURCES) assert.ok(DISCOVERY_CANDIDATE_SOURCES[s], s);
    assert.ok(DISCOVERY_CANDIDATE_SOURCES["graph_related"], "DV-49's graph retrieval is declared");
  });
});

describe("S2–S4 — generation on the PDE path", () => {
  it("S2. with the flag on, served: generated rows are ranked and returned; a claimed pool row is not duplicated", async () => {
    const o = await rankForViewer(pool(), viewer(), { sc: db(), served: true, nowMs: NOW, pipelineFlags: ON, category: "food" });
    const ids = o.ranked.map((p) => p.id);
    for (const id of [P.FOLLOWED, P.TRAIL_MEMBER, P.RELATED_MEMBER, P.TRIP_IDEA, P.SIMILAR, P.TRENDING, P.EMERGING, P.NEW_PLACE, P.GRAPH_TWO]) {
      assert.ok(ids.includes(`db/${id}`), `db/${id} generated`);
    }
    assert.equal(ids.filter((i) => i === `db/${P.POOL_DB}`).length, 1, "the pool row appears once");
    const poolDb = o.candidateSources?.get(`db/${P.POOL_DB}`) ?? [];
    assert.equal(poolDb[0], "caller_pool", "a pool row is attributed to the caller's reads first");
    assert.ok(poolDb.includes("followed_creators"), "…and claimed by every retrieval that named it");
    assert.deepEqual(o.candidateSources?.get("node/5"), ["caller_pool", "trip_destination"], "an OSM id can only CLAIM a pool row");
    assert.ok(o.scoredById.has(`db/${P.FOLLOWED}`), "a generated row is SCORED like any other");
    assert.equal(o.stages.candidateGeneration?.sources.followed_creators?.added, 1);
  });

  it("S3. eligibility: blocked, inactive, demo, other-city and off-tab rows are never generated", async () => {
    const o = await rankForViewer(pool(), viewer(), { sc: db(), served: true, nowMs: NOW, pipelineFlags: ON, category: "food" });
    const ids = new Set(o.ranked.map((p) => p.id));
    // (An archived Trail's member, an older run's claim and a one-traveller graph
    // place are excluded by their RETRIEVALS — S1 and S5; other sources, such as
    // saved-similar, may still name them legitimately.)
    for (const id of [P.BLOCKED, P.INACTIVE, P.DEMO, P.OTHER_CITY, P.NIGHTLIFE]) {
      assert.ok(!ids.has(`db/${id}`), `db/${id} must not be generated`);
    }
    const g = o.stages.candidateGeneration!;
    assert.equal(g.refused.blocked, 1);
    assert.equal(g.refused.standing, 1);
    assert.equal(g.refused.demo, 1);
    assert.ok(g.refused.category >= 1, "the nightlife row is refused on the food tab");
  });

  it("S3b. an unreadable block set drops every authored generated row (fail closed)", async () => {
    const o = await rankForViewer(pool(), viewer(), { sc: db({ erroring: ["blocks"] }), served: true, nowMs: NOW, pipelineFlags: ON, category: "food" });
    const ids = new Set(o.ranked.map((p) => p.id));
    assert.ok(!ids.has(`db/${P.FOLLOWED}`), "an authored row is not served when blocks cannot be read");
    assert.ok(ids.has(`db/${P.NEW_PLACE}`), "an authorless venue fact still is");
    assert.ok(o.stages.candidateGeneration!.materialiseFailedReads.includes("blocks"));
  });

  it("S4. served:false (the Map reader, shadow runs) never adds a row", async () => {
    const o = await rankForViewer(pool(), viewer(), { sc: db(), served: false, nowMs: NOW, pipelineFlags: ON, category: "food" });
    assert.deepEqual(o.ranked.map((p) => p.id).sort(), pool().map((p) => p.id).sort());
    assert.equal(o.stages.candidateGeneration?.skipped, "not_served");
    assert.equal(o.candidateSources, undefined);
  });

  it("S4b. with the flag OFF nothing is generated and no §85 stage key is written", async () => {
    const o = await rankForViewer(pool(), viewer(), { sc: db(), served: true, nowMs: NOW, pipelineFlags: { ...PIPELINE_FLAGS_OFF }, category: "food" });
    assert.deepEqual(o.ranked.map((p) => p.id).sort(), pool().map((p) => p.id).sort());
    for (const k of ["candidateGeneration", "coldStart", "explorationInventory", "integrity", "outcomeLearning"]) assert.ok(!(k in o.stages), k);
    assert.ok(!("candidateSources" in o));
    for (const s of o.scoredById.values()) for (const k of PDE_ITEM_PIPELINE_KEYS) assert.ok(!(k in pdeFeatureProvenanceFeatures(s)), k);
  });

  it("cap: at most MAX_GENERATED rows are added", async () => {
    const w = world();
    for (let i = 0; i < 150; i++) w["discovery_places"]!.push({ ...w["discovery_places"]![1]!, id: `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`, name: `bulk ${i}`, lat: 20 + i / 10, created_at: new Date(NOW - 1000 * i).toISOString() });
    const g = await generateCandidates(makeFakeCandidateDb(w), pool(), viewer(), { nowMs: NOW, category: "food", circle: false });
    assert.ok(g.report.generated <= MAX_GENERATED);
  });
});

describe("S5–S7 — the graph, the circle, and failure", () => {
  it("S5. graph (DV-49): the graph GENERATES a place two travellers reached from the viewer's seed; one traveller is not enough", async () => {
    const r = await retrieveGraphRelated(ctxOf(db()));
    assert.deepEqual(r.ids, [`db/${P.GRAPH_TWO}`]);
  });
  it("S6. circle context: nothing without its own flag; with it, places ≥2 circle mates publicly experienced", async () => {
    const off = await generateCandidates(db(), pool(), viewer(), { nowMs: NOW, category: "food", circle: false });
    assert.equal(off.report.sources.social_circle?.status, "flag_off");
    const r = await retrieveCircleContext(ctxOf(db()));
    assert.deepEqual(r.ids.sort(), [`db/${P.GRAPH_SEED}`, `db/${P.GRAPH_TWO}`].sort());
  });
  it("S7. a failed read is named on its source; the other sources still run", async () => {
    const g = await generateCandidates(db({ erroring: ["trail_follows"] }), pool(), viewer(), { nowMs: NOW, category: "food", circle: false });
    assert.equal(g.report.sources.current_trail?.status, "read_failed");
    assert.equal(g.report.sources.current_trail?.failedRead, "trail_follows");
    assert.equal(g.report.sources.related_trails?.status, "read_failed");
    assert.equal(g.report.sources.followed_creators?.status, "ok");
    assert.ok(g.report.generated > 0);
  });
});

describe("S8–S9 — the record and the flag", () => {
  it("S8. every scored row carries its candidate sources as record_metadata", async () => {
    const o = await rankForViewer(pool(), viewer(), { sc: db(), served: true, nowMs: NOW, pipelineFlags: ON, category: "food" });
    const s = o.scoredById.get(`db/${P.FOLLOWED}`)!;
    const srcs = pdeFeatureProvenanceFeatures(s)["candidateSources"] as string[];
    assert.equal(srcs[0], "followed_creators", "the source that ADDED the row comes first");
    assert.ok(!srcs.includes("caller_pool"), "a generated row was not the caller's");
    assert.deepEqual(pdeFeatureProvenanceFeatures(o.scoredById.get("node/100")!)["candidateSources"], ["caller_pool"]);
    for (const k of PDE_ITEM_PIPELINE_KEYS) assert.equal(DISCOVERY_FEATURE_KEY_CLASSES[k], "record_metadata", k);
  });
  it("S9. the flag row turns generation on; an unreadable flag read is off", async () => {
    const w = world(); w["feature_flags"] = [flagRow("discovery_candidate_sources_enabled", true)];
    const on = await rankForViewer(pool(), viewer(), { sc: makeFakeCandidateDb(w), served: true, nowMs: NOW, category: "food" });
    assert.ok((on.stages.candidateGeneration?.generated ?? 0) > 0);
    const bad = await rankForViewer(pool(), viewer(), { sc: makeFakeCandidateDb(w, { erroring: ["feature_flags"] }), served: true, nowMs: NOW, category: "food" });
    assert.equal(bad.stages.candidateGeneration, undefined);
    const bare = world(); bare["feature_flags"] = [{ enabled: true }];
    const b = await rankForViewer(pool(), viewer(), { sc: makeFakeCandidateDb(bare), served: true, nowMs: NOW, category: "food" });
    assert.equal(b.stages.candidateGeneration, undefined, "a row that does not name the flag turns nothing on");
    // A client (a view, a stub, a proxy) that ignores the `in(flag, …)` filter
    // and answers a bare `{ enabled: true }`, or a truthy non-boolean, must still turn nothing on.
    const careless = { from: () => ({ select: () => ({ in: async () => ({ data: [{ enabled: true }, { flag: "some_other_flag", enabled: true }, { flag: "discovery_candidate_sources_enabled", enabled: "false" }], error: null }) }) }) };
    assert.deepEqual(await loadPipelineFlags(careless, NOW), { ...PIPELINE_FLAGS_OFF });
  });
});

describe("M — a generated row is the route's row", () => {
  const route = readFileSync(new URL("../routes/discovery.ts", import.meta.url), "utf8");
  it("M1. the two selects are the route's, verbatim", () => {
    assert.ok(route.includes(`.select("${DISCOVERY_PLACES_SELECT}")`), "queryDbPlaces select");
    assert.ok(route.includes(`.select("${CANONICAL_PLACES_SELECT}")`), "queryCanonicalPlaces select");
  });
  it("M2. the demo sources are the route's", async () => {
    const { DEMO_DISCOVERY_SOURCES } = await import("../routes/discovery.js");
    assert.deepEqual([...DEMO_SOURCES].sort(), [...DEMO_DISCOVERY_SOURCES].sort());
  });
  it("M3. every field queryDbPlaces maps is mapped, and no other", () => {
    const start = route.indexOf(".map((row: any): DiscoveryPlace => {", route.indexOf("async function queryDbPlaces("));
    const body = route.slice(start, route.indexOf("});", start));
    const routeKeys = new Set([
      ...[...body.matchAll(/^\s+([a-zA-Z]+):/gm)].map((m) => m[1]!),
      ...[...body.matchAll(/, ([a-zA-Z]+): \(/g)].map((m) => m[1]!),
      ...[...body.matchAll(/^\s+([a-zA-Z]+),\s*$/gm)].map((m) => m[1]!),   // shorthand `lat,`
    ]);
    const ours = new Set(Object.keys(mapDiscoveryPlacesRow(world()["discovery_places"]![1])));
    assert.deepEqual([...ours].sort(), [...routeKeys].sort());
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2026-10-17 — the independent privacy gate on 3988 (PASS-WITH-CONDITIONS)
// asked, before any protected zone is activated while trend lists are ON, that
// the candidate retrievals stop reading the newest place_momentum run with no
// age bound and no zone pass: a run stored BEFORE a zone was switched on is
// neither rebuilt nor purged when it is (docs/verification/discovery-remaining-20261016.md).
//   Z1–Z3  AGE — a run is used only while the trend API would serve it
//          (lib/discoveryTrendExplanation isCurrentRun, TREND_SNAPSHOT_MAX_AGE_MS).
//   Z4–Z6  ZONES — while ANY active protected zone exists no run is used (the
//          global guard loadLocalMomentum and the rebuild scheduler apply); an
//          unreadable zone policy is a FAILED read, never "no zones".
//   Z7     the generation stage the served path runs.
// Appended at the foot so no line above that a census cites moves.
// ═════════════════════════════════════════════════════════════════════════════
import { TREND_SNAPSHOT_MAX_AGE_MS, isCurrentRun } from "../lib/discoveryTrendExplanation.js";
import type { Row } from "./helpers/fakeCandidateDb.js";

/** world() with its LATEST momentum run moved to `agoMs` before NOW (negative = in the future); the older run stays older. */
function worldWithRunAgo(agoMs: number): Record<string, Row[]> {
  const w = world();
  const latest = w["place_momentum"]![0]!["computed_at"];
  const at = new Date(NOW - agoMs).toISOString();
  w["place_momentum"] = w["place_momentum"]!.map((r) => (r["computed_at"] === latest ? { ...r, computed_at: at } : r));
  return w;
}
const ACTIVE_ZONE: Row = { id: "zone-1", active: true };

describe("2026-10-17 privacy gate on 3988 — the momentum run's age bound and zone pass", () => {
  it("Z1. a run older than the trend API's stale-snapshot bound is no run: neither trend source names a place, and no older run stands in", async () => {
    const sc = makeFakeCandidateDb(worldWithRunAgo(TREND_SNAPSHOT_MAX_AGE_MS + 1));
    const t = await retrieveTrendingLocal(ctxOf(sc));
    const e = await retrieveEmergingDiscoveries(ctxOf(sc));
    assert.equal(t.status, "ok"); assert.deepEqual(t.ids, []);
    assert.equal(e.status, "ok"); assert.deepEqual(e.ids, []);
  });

  it("Z2. a run dated in the future is not current either", async () => {
    const sc = makeFakeCandidateDb(worldWithRunAgo(-60_000));
    assert.deepEqual((await retrieveTrendingLocal(ctxOf(sc))).ids, []);
    assert.deepEqual((await retrieveEmergingDiscoveries(ctxOf(sc))).ids, []);
  });

  it("Z3. the bound IS the trend API's: at every age around it the retrieval agrees with isCurrentRun", async () => {
    const ages = [-1, 0, 60_000, TREND_SNAPSHOT_MAX_AGE_MS - 1, TREND_SNAPSHOT_MAX_AGE_MS, TREND_SNAPSHOT_MAX_AGE_MS + 1, 2 * TREND_SNAPSHOT_MAX_AGE_MS];
    let current = 0;
    for (const ago of ages) {
      const computedAt = new Date(NOW - ago).toISOString();
      const api = isCurrentRun({ computedAt, modelVersion: "", featureVersion: null, priorMs: null }, NOW);
      const t = await retrieveTrendingLocal(ctxOf(makeFakeCandidateDb(worldWithRunAgo(ago))));
      assert.equal(t.status, "ok", `age ${ago}`);
      assert.equal(t.ids.length > 0, api, `age ${ago}: the retrieval and the trend API disagree`);
      if (api) { current++; assert.deepEqual(t.ids, [`db/${P.TRENDING}`, "node/101"], `age ${ago}`); }
    }
    assert.equal(current, 4, "both sides of the bound were exercised");
  });

  it("Z4. while ANY active protected zone exists, no momentum claim is a candidate — the guard loadLocalMomentum and the rebuild scheduler apply", async () => {
    const w = world(); w["protected_zones"] = [ACTIVE_ZONE];
    const sc = makeFakeCandidateDb(w);
    const t = await retrieveTrendingLocal(ctxOf(sc));
    const e = await retrieveEmergingDiscoveries(ctxOf(sc));
    assert.equal(t.status, "ok"); assert.deepEqual(t.ids, []);
    assert.equal(e.status, "ok"); assert.deepEqual(e.ids, []);
    assert.ok(sc.reads.some((r) => r.table === "protected_zones" && r.ops.includes("eq(active)")), "the active-zone policy was asked");
  });

  it("Z5. an inactive zone is no zone: the current run's claims stand", async () => {
    const w = world(); w["protected_zones"] = [{ ...ACTIVE_ZONE, active: false }];
    const sc = makeFakeCandidateDb(w);
    assert.deepEqual((await retrieveTrendingLocal(ctxOf(sc))).ids, [`db/${P.TRENDING}`, "node/101"]);
    assert.deepEqual((await retrieveEmergingDiscoveries(ctxOf(sc))).ids, [`db/${P.EMERGING}`]);
  });

  it("Z6. an unreadable zone policy is a FAILED read, named on the source — never 'no zones'", async () => {
    const sc = db({ erroring: ["protected_zones"] });
    for (const r of [await retrieveTrendingLocal(ctxOf(sc)), await retrieveEmergingDiscoveries(ctxOf(sc))]) {
      assert.equal(r.status, "read_failed", r.source);
      assert.equal(r.failedRead, "protected_zones", r.source);
      assert.deepEqual(r.ids, [], r.source);
    }
  });

  it("Z7. generation (the served path's stage): with a zone active the trend sources add nothing and the others still run", async () => {
    const open = await generateCandidates(db(), pool(), viewer(), { nowMs: NOW, category: "food", circle: false });
    assert.ok((open.report.sources.trending_local?.retrieved ?? 0) > 0, "control: with no zone the trend source retrieves");
    assert.ok(open.sourcesById.get(`db/${P.TRENDING}`)?.includes("trending_local"), "control: and names the trending place");
    const w = world(); w["protected_zones"] = [ACTIVE_ZONE];
    const g = await generateCandidates(makeFakeCandidateDb(w), pool(), viewer(), { nowMs: NOW, category: "food", circle: false });
    for (const s of ["trending_local", "emerging_discoveries"] as const) {
      assert.equal(g.report.sources[s]?.status, "ok", s);
      assert.equal(g.report.sources[s]?.retrieved, 0, s);
    }
    for (const [id, srcs] of g.sourcesById) assert.ok(!srcs.includes("trending_local") && !srcs.includes("emerging_discoveries"), id);
    assert.equal(g.report.sources.followed_creators?.status, "ok");
    assert.ok(g.report.generated > 0, "the other sources still generate");
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2026-10-17 (wave 4) — the retrievals read the PRODUCT's corpus, as the trend
// API does. `place_momentum.source_surface` (3410) names the corpus a row was
// computed over: 'discovery' is lib/discoveryLocalMomentum's, and NULL is 2892's
// all-surfaces function — "not the product's reading" (3410's column comment).
// The trend API filters BOTH its reads on 'discovery'
// (lib/discoveryTrendExplanation readTrendSnapshot); the retrievals' newest-run
// read and its body read filtered on nothing, so a newer run over another
// corpus became the candidates' reading (wave-3 handback, "The retrievals' head
// read has no source_surface filter").
//   SS1  a NEWER run over another corpus does not displace the product's run
//   SS2  a store with no 'discovery' run has no reading at all
//   SS3  a row of another corpus sharing the run's instant is not a claim
//   SS4  both reads name the filter
// Appended at the foot so no line above that a census cites moves.
// ═════════════════════════════════════════════════════════════════════════════
const otherCorpusRow = (placeId: string, state: string, computedAt: unknown): Row =>
  ({ place_id: placeId, trend_state: state, recent_rate: 50, computed_at: computedAt, recent_unique_travelers: 20, window_unique_travelers: 20, source_surface: null });

describe("2026-10-17 (wave 4) — the momentum retrievals read only source_surface = 'discovery', as the trend API does", () => {
  it("SS1. a newer, current run computed over another corpus does not displace the product's run", async () => {
    const w = world();
    const newer = new Date(NOW - 30_000).toISOString();   // newer than world()'s run, and current
    w["place_momentum"]!.push(otherCorpusRow(`db/${P.STALE_RUN}`, "trending", newer), otherCorpusRow(`db/${P.NIGHTLIFE}`, "emerging", newer));
    const sc = makeFakeCandidateDb(w);
    assert.deepEqual((await retrieveTrendingLocal(ctxOf(sc))).ids, [`db/${P.TRENDING}`, "node/101"]);
    assert.deepEqual((await retrieveEmergingDiscoveries(ctxOf(sc))).ids, [`db/${P.EMERGING}`]);
  });

  it("SS2. with no 'discovery' run at all there is no reading: nothing is a candidate, and nothing failed", async () => {
    const w = world();
    w["place_momentum"] = w["place_momentum"]!.map((r) => ({ ...r, source_surface: null }));
    const sc = makeFakeCandidateDb(w);
    for (const r of [await retrieveTrendingLocal(ctxOf(sc)), await retrieveEmergingDiscoveries(ctxOf(sc))]) {
      assert.equal(r.status, "ok", r.source);
      assert.deepEqual(r.ids, [], r.source);
    }
  });

  it("SS3. a row of another corpus that shares the product run's instant is not a claim of that run", async () => {
    const w = world();
    const run = w["place_momentum"]![0]!["computed_at"];
    w["place_momentum"]!.push(otherCorpusRow(`db/${P.STALE_RUN}`, "trending", run));
    const sc = makeFakeCandidateDb(w);
    assert.deepEqual((await retrieveTrendingLocal(ctxOf(sc))).ids, [`db/${P.TRENDING}`, "node/101"]);
  });

  it("SS4. both place_momentum reads — the newest run and its rows — filter on source_surface", async () => {
    const sc = db();
    await retrieveTrendingLocal(ctxOf(sc));
    const reads = sc.reads.filter((r) => r.table === "place_momentum");
    assert.equal(reads.length, 2, "the head read and the body read");
    for (const r of reads) assert.ok(r.ops.includes("eq(source_surface)"), r.ops.join(" "));
  });
});

// A generated row passes the author policy of GET /discovery (census-discovery
// §47), and mutes are part of it. Appended at the foot: the census cites lines above.
import { AUTHOR_FOLLOWED, AUTHOR_NEW } from "./helpers/candidateWorld.js";

describe("MU — a place added by somebody the viewer muted is never generated", () => {
  const OTHER = "11111111-1111-4111-8111-1111111111d1";
  const run = async (sc: unknown, userId = VIEWER) => {
    const o = await rankForViewer(pool(), viewer({ userId }), { sc, served: true, nowMs: NOW, pipelineFlags: ON, category: "food" });
    return { ids: new Set(o.ranked.map((p) => p.id)), failed: o.stages.candidateGeneration!.materialiseFailedReads };
  };

  it("MU1. it is left out for the viewer who muted, new creators included, and only for that viewer", async () => {
    const w = world();
    w["user_mutes"] = [{ muter_id: VIEWER, muted_id: AUTHOR_FOLLOWED }, { muter_id: VIEWER, muted_id: AUTHOR_NEW }];
    const sc = makeFakeCandidateDb(w);
    const mine = await run(sc), theirs = await run(sc, OTHER), again = await run(sc);
    for (const id of [P.FOLLOWED, P.NEW_CREATOR_ROW]) {
      assert.ok(!mine.ids.has(`db/${id}`), `db/${id}: a muted person's place was generated`);
      assert.ok(theirs.ids.has(`db/${id}`), `db/${id}: one viewer's mute reached another viewer`);
      assert.ok(!again.ids.has(`db/${id}`), `db/${id}`);
    }
    assert.ok(mine.ids.has(`db/${P.NEW_PLACE}`), "a place nobody is named on stays");
    assert.deepEqual(mine.failed, []);
  });

  it("MU2. an unreadable mute list drops every authored row, keeps venue facts, and names the read", async () => {
    const r = await run(db({ erroring: ["user_mutes"] }));
    assert.ok(!r.ids.has(`db/${P.FOLLOWED}`), "an authored row was generated without the rule");
    assert.ok(r.ids.has(`db/${P.NEW_PLACE}`));
    assert.deepEqual(r.failed, ["user_mutes"]);
  });
});
