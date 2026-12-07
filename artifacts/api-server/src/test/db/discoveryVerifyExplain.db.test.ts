/**
 * discoveryVerifyExplain.db.test.ts — census-discovery §59 (verification lane
 * P12), DV-52: `05` §9 *"Graph Engine is useful when: … it remains explainable
 * enough for debugging"* (docs/specs/discovery-v1/05_Graph_Engine.md:125).
 *
 * Every debug / explain surface the tree has for the graph and for Discovery's
 * ranking, driven through its REAL route on a real PostgreSQL 16 with
 * CONTROLLED rows, and each asked the two questions the verification brief
 * sets: does it explain, and does it ever hand another viewer's data or a raw
 * score to a non-admin?
 *
 *   X1  Scoped samples retain masked scores and exclude identifying fields.
 *   X2  Only an assigned incident reader receives the masked view.
 *   X3  GET /compass/graph/status (the graph's debug read): admin-only, counts
 *       equal to the tables', each city's depth; the non-admin is refused.
 *   X4  GET /compass/city-confidence (the graph read any signed-in user has):
 *       exactly five aggregate keys — never `signals`, never a person node key.
 *   X5  GET /discovery to a signed-in non-admin, on the legacy-ranked cold
 *       fetch: no score, component or feature vector on the response, and no
 *       other viewer's id anywhere in it. With a scoped ranking incident open
 *       (in memory) the same serve exercises X1 on the LIVE path: one debug
 *       sample per candidate, every one landed (§62; was: every one refused).
 *   X0  the flag rows were never written; every request was modelled; the
 *       database refused nothing (§62; was: exactly the five samples above).
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import pino from "pino";
import { HAVE_DB, exec, scalar, seedUser } from "./localDb.js";
import { bridge, lit, type Bridge } from "./discoveryVerifyBridge.js";
import { _setTestClient } from "../../lib/http.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import discoveryRouter, {
  _setTestDbPlacesOverride, _clearTestCacheEntry, _clearTestCompassCache, type DiscoveryPlace,
} from "../../routes/discovery.js";
import adminRankingConfigRouter from "../../routes/adminRankingConfig.js";
import compassGraphRouter from "../../routes/compassGraph.js";
import { invalidateServeLogFlagCache, _resetServeRequestTableLatch } from "../../lib/discoveryServeLog.js";
import { invalidateDiscoveryEngineModeCache } from "../../lib/discoveryEngineMode.js";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { rankItems, type RankingInput, type RankingViewerContext } from "../../services/ranking/DiscoveryRankingService.js";

const CITY = "p12explaincity";
const KEY = `${CITY}:for_you:10`;
let viewerA = "", viewerB = "", admin = "";
const users: string[] = [];

let server: Server | null = null;
let base = "";
let b: Bridge;

const _originalFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const s = String(typeof url === "string" ? url : (url as URL).href ?? "");
  if (s.includes("overpass-api.de") || s.includes("nominatim.openstreetmap.org")) throw new Error("network blocked");
  return _originalFetch(url, init);
}) as typeof globalThis.fetch;

async function call(path: string, token: string | null): Promise<{ status: number; body: any; text: string }> {
  const res = await _originalFetch(`${base}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const text = await res.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body, text };
}

function drsInput(itemId: string): RankingInput {
  return {
    itemId, itemType: "place", creatorId: null, createdAt: null, city: CITY, country: null, tags: ["food"],
    category: "for_you", languageCode: null, hasMedia: false, completeness: 0.5, positiveReviewRate: null,
    flagCount: 0, saveCount: 3, shareCount: 0, commentCount: 0, impressionCount: 3, uniqueViewerCount: 3,
    lat: null, lng: null, distanceKm: 1,
    isDeleted: false, isExpired: false, isSuspended: false, isModerated: false, isPrivate: false,
    isAgeRestricted: false, minAgeRequired: null, isGeoRestricted: false, geoRestrictionCountries: null,
    authorIsBlockedByViewer: false, authorBlocksViewer: false, authorIsMutedByViewer: false,
    viewerHasReportedItem: false, viewerHasHiddenItem: false, viewerHasHiddenCreator: false,
    repeatCount: null, expiresAt: null, accountAgeDays: null, isUnfamiliarCategory: false, isFirstImpression: false,
  } as unknown as RankingInput;
}

describe("DV-52 — the graph and Discovery's debug surfaces explain, and only to an admin (census-discovery §59)", { skip: !HAVE_DB }, () => {
  let flagRowsBefore = ""; const incident=randomUUID();
  const seeded = { nodes: [] as string[], edges: [] as string[] };

  before(async () => {
    viewerA = seedUser("p12xA"); viewerB = seedUser("p12xB"); admin = seedUser("p12xAdmin");
    users.push(viewerA, viewerB, admin);
    exec(`UPDATE public.profiles SET role = 'admin' WHERE id = '${admin}';`);
    flagRowsBefore = scalar(`SELECT COALESCE(json_agg(t ORDER BY flag), '[]'::json)::text FROM (SELECT flag, enabled FROM public.feature_flags WHERE flag IN ('RANKING_EXPERIMENT_ENABLED','discovery_serve_log_enabled','DISCOVERY_ENGINE_MODE')) t`) ?? "";
    exec(`SELECT public.open_ranking_debug_incident('${incident}','test-${incident}','discovery',ARRAY['${viewerA}'::uuid],now()+interval '2 hours','${viewerB}',now()+interval '2 hours');`);
    b = bridge({
      flags: { ranking_debug_incident_capture_enabled: {enabled:true}, discovery_serve_log_enabled: { enabled: true }, RANKING_EXPERIMENT_ENABLED: { enabled: true } },
      tokens: { "a-token": viewerA, "b-token": viewerB, "admin-token": admin },
    });
    _setTestClient(b.client, true);
    _setTestServiceClient(b.client);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as any).log = pino({ level: "silent" }); next(); });
    app.use("/api", discoveryRouter);
    app.use("/api", adminRankingConfigRouter);
    app.use("/api", compassGraphRouter);
    server = createServer(app);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    base = `http://127.0.0.1:${(server!.address() as any).port}`;
  });

  after(async () => {
    globalThis.fetch = _originalFetch;
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    _clearTestCacheEntry(KEY);
    _setTestDbPlacesOverride(null);
    _setTestClient(null as any, false);
    _setTestServiceClient(null as any);
    const u = users.map(lit).join(",");
    exec(
      `SELECT public.close_ranking_debug_incident('${incident}'); DELETE FROM public.ranking_debug_access_log WHERE incident_id='${incident}'; DELETE FROM public.ranking_debug_incidents WHERE id='${incident}';\n` +
      `DELETE FROM public.ranking_debug_samples WHERE viewer_id IN (${u});\n` +
      `DELETE FROM public.compass_graph_edges WHERE src_key LIKE 'p12x-%' OR dst_key LIKE 'p12x-%' OR src_key IN (${u}) OR dst_key IN (${u});\n` +
      `DELETE FROM public.compass_graph_nodes WHERE node_key LIKE 'p12x-%' OR node_key IN (${u});\n` +
      `DELETE FROM public.compass_city_confidence WHERE city = ${lit(CITY)};\n` +
      `DELETE FROM public.rank_events WHERE user_id IN (${u});\n` +
      `DELETE FROM public.recommendations WHERE user_id IN (${u});\n` +
      `DELETE FROM public.profiles WHERE id IN (${u});\n` +
      `DELETE FROM auth.users WHERE id IN (${u});`,
    );
  });

  // §59 pinned DV-52 here as test("X1. DEFECT, pinned: the DRS debug sample omits production's NOT NULL content_type/content_id — every sample is refused and swallowed"). §62 flipped it:
  test("X1. approved sampled candidates yield masked scores without viewer, item or session IDs", async () => {
    const x1Session = randomUUID(), dbItem = "db/" + randomUUID(), uuidItem = randomUUID();   // uuidItem: a post-shaped item whose id IS a uuid
    const viewer = {
      viewerId: viewerA, travelStyles: ["food"], preferredLanguages: [], preferredCities: [CITY], currentCity: CITY,
      currentCountry: null, lat: null, lng: null, viewerAge: null, followedCreatorIds: new Set<string>(),
      mutedCreatorIds: new Set<string>(), blockedCreatorIds: new Set<string>(), seenItemIds: new Set<string>(),
      sessionId: x1Session, lastActiveAt: null,
    } as RankingViewerContext;
    const realRandom = Math.random;
    Math.random = () => 0;   // sample EVERY item (the writer samples 1-in-10)
    let out: unknown[] = [];
    try {
      out = await rankItems([drsInput(dbItem), drsInput("node/9912001"), { ...drsInput(uuidItem), itemType: "post" } as RankingInput], "discovery", viewer, b.client,
        { flags: { RANKING_EXPERIMENT_ENABLED: false, ranking_debug_incident_capture_enabled: true } } as any, { emitPerCandidateAnalytics: false });
    } finally { Math.random = realRandom; }
    assert.equal(out.length, 3, "precondition: the ranker ran and scored all three items");
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(b.failed.filter((f) => f.includes("/rest/v1/ranking_debug_samples")), [], `no sample was refused (was: each refused 23502):\n${b.failed.join("\n")}`);
    const landed = scalar(`SELECT count(*) FROM public.ranking_debug_samples d JOIN public.ranking_debug_incident_subjects s ON s.id=d.incident_subject_id WHERE s.incident_id='${incident}' AND d.viewer_id IS NULL`);
    assert.equal(landed,"3");
    const engineer = await call(`/api/admin/ranking/debug-samples?incident=${incident}`, "b-token");
    assert.equal(engineer.status,200); assert.equal(engineer.body.samples.length,3);
    for (const secret of [viewerA, x1Session, dbItem, uuidItem]) assert.ok(!engineer.text.includes(secret));
  });

  test("X2. only the named engineer has a logged masked read", async () => {
    for (const token of ["admin-token","a-token"]) {
      const denied=await call(`/api/admin/ranking/debug-samples?incident=${incident}`,token);
      assert.equal(denied.status,403);
    }
    assert.equal((await call(`/api/admin/ranking/debug-samples?incident=${incident}`,null)).status,401);
    assert.equal(scalar(`SELECT count(*) FROM public.ranking_debug_access_log WHERE incident_id='${incident}' AND granted`),"1");
  });

  test("X3. the graph's debug read is admin-only and its counts are the tables' own", async () => {
    const node = (type: string, key: string) => {
      const id = scalar(`INSERT INTO public.compass_graph_nodes (node_type, node_key, city, attrs) VALUES ('${type}', ${lit(key)}, ${lit(CITY)}, '{}'::jsonb) RETURNING id`)!;
      seeded.nodes.push(id);
    };
    node("person", viewerB);           // a person node's key IS a user id
    node("place", "p12x-place-1");
    node("city", `p12x-${CITY}`);
    seeded.edges.push(scalar(
      `INSERT INTO public.compass_graph_edges (src_type, src_key, dst_type, dst_key, edge_type, weight, observed_count, first_seen, last_seen, attrs) ` +
      `VALUES ('person', '${viewerB}', 'place', 'p12x-place-1', 'visited', 1, 3, now() - interval '9 days', now() - interval '1 day', '{}'::jsonb) RETURNING id`)!);
    exec(`INSERT INTO public.compass_city_confidence (city, depth_score, tier, signals, computed_at) VALUES (${lit(CITY)}, 41, 'moderate', '{"visitors": 3, "p12x_marker": 7}'::jsonb, now());`);

    const status = await call("/api/compass/graph/status", "admin-token");
    assert.equal(status.status, 200, status.text.slice(0, 300));
    assert.equal(status.body.nodes, Number(scalar(`SELECT count(1) FROM public.compass_graph_nodes`)));
    assert.equal(status.body.edges, Number(scalar(`SELECT count(1) FROM public.compass_graph_edges`)));
    const city = (status.body.cities as any[]).find((c) => c.city === CITY);
    assert.deepEqual([Number(city?.depth_score), city?.tier], [41, "moderate"], "each city's depth, as stored");
    assert.ok("lastRebuildAt" in status.body && "lastOutcome" in status.body, "and the last rebuild's time and outcome");

    const asA = await call("/api/compass/graph/status", "a-token");
    assert.equal(asA.status, 403);
    assert.ok(!asA.text.includes(CITY) && !asA.text.includes(viewerB));
  });

  test("X4. the graph read any signed-in user has returns five aggregate keys — never signals, never a person node key", async () => {
    const r = await call(`/api/compass/city-confidence?city=${CITY}`, "a-token");
    assert.equal(r.status, 200, r.text.slice(0, 300));
    assert.deepEqual(Object.keys(r.body).sort(), ["city", "computedAt", "depthScore", "note", "tier"]);
    assert.equal(r.body.depthScore, 41);
    for (const leak of [viewerB, "signals", "p12x_marker", "visitors", "p12x-place-1"]) {
      assert.ok(!r.text.includes(leak), `no ${leak} reaches a non-admin`);
    }
  });

  test("X5. a Discovery serve to a signed-in non-admin carries no score, component or feature vector, and no other viewer's id", async () => {
    invalidateServeLogFlagCache(); invalidateDiscoveryEngineModeCache(); invalidateFlagsCache();
    _resetServeRequestTableLatch(); _clearTestCompassCache(); _clearTestCacheEntry(KEY);
    const places: DiscoveryPlace[] = [0, 1, 2].map((i) => ({
      id: `db/${randomUUID()}`, name: `p12x-${i}`, category: "for_you", type: "traveler_pick", description: null,
      distanceKm: 1 + i, lat: 38.7, lng: -9.1, tags: [], address: CITY, website: null, phone: null, openingHours: null,
      rating: null, isOpenNow: null, savedCount: 5 + i,
    }) as DiscoveryPlace);
    _setTestDbPlacesOverride(async () => places);
    const realRandom = Math.random;
    Math.random = () => 0;   // the in-request ranker's debug sample fires for EVERY candidate (X1, on the live path)
    let r: Awaited<ReturnType<typeof call>>;
    try {
      r = await call(`/api/discovery?destination=${CITY}&lat=38.7&lng=-9.1`, "a-token");
      await new Promise((res) => setTimeout(res, 500));
    } finally {
      Math.random = realRandom;
    }
    assert.equal(r.status, 200, r.text.slice(0, 300));
    const refused = b.failed.filter((f) => f.includes("/rest/v1/ranking_debug_samples") && /23502/.test(f));
    assert.equal(refused.length, 0, `the cold fetch's ranker sampled every candidate and none was refused (was: 2 + 3 refused 23502):\n${b.failed.join("\n")}`);
    assert.equal(Number(scalar(`SELECT count(*) FROM public.ranking_debug_samples d JOIN public.ranking_debug_incident_subjects s ON s.id=d.incident_subject_id WHERE s.incident_id='${incident}'`)),6, "the authorized cold fetch added three samples");
    assert.equal(r.body?.meta?.cacheLevel, "miss", "precondition: the cold fetch, which ranks in-request");
    const items = r.body.places as any[];
    assert.equal(items.length, 3);
    const forbidden = ["score", "finalScore", "final_score", "components", "features", "scoreBreakdown", "rankScore"];
    for (const it of items) for (const k of forbidden) assert.ok(!(k in it), `no ${k} on a served item`);
    assert.ok(!r.text.includes(viewerB) && !r.text.includes(admin), "no other viewer's id anywhere in the response");
  });

  test("X0. the flag rows were never written, and every request was modelled", () => {
    const after = scalar(`SELECT COALESCE(json_agg(t ORDER BY flag), '[]'::json)::text FROM (SELECT flag, enabled FROM public.feature_flags WHERE flag IN ('RANKING_EXPERIMENT_ENABLED','discovery_serve_log_enabled','DISCOVERY_ENGINE_MODE')) t`) ?? "";
    assert.equal(after, flagRowsBefore);
    assert.deepEqual(b.unmodelled, [], b.unmodelled.join("\n"));
    // §62: the database refused NOTHING on any path this suite drove. Before the
    // fix it refused exactly the five debug samples X1 (2) and X5 (3) provoked.
    assert.equal(b.failed.length, 0, b.failed.join("\n"));
    assert.ok(b.failed.every((f) => f.startsWith("POST /rest/v1/ranking_debug_samples :: 23502 ")), b.failed.join("\n"));
  });
});

describe("4033 incident authority and seven-day expiry", {skip: !HAVE_DB}, () => {
  test("operator-only grants, masked audited reads, bounded capture, replay, close, expiry and audit outage", () => {
    const [subject, engineer, reviewer, outsider, id, other] = Array.from({ length: 6 }, () => randomUUID());
    const args = `'${id}','test-${id}','discovery',ARRAY['${subject}'::uuid],now()+interval '1 hour','${engineer}',now()+interval '2 hours','${reviewer}',now()+interval '90 minutes'`;
    const scope = (who:string, surface:string) => `public.current_ranking_debug_scope('${who}','${surface}')`;
    const read = (who:string) => `public.read_ranking_debug_samples('${id}','${who}')`;
    const capture = (who:string, surface:string) => `public.capture_ranking_debug_sample('${id}','${who}','${surface}','sensitive-item','place','sensitive-session',
      33.1256,'{"viewerRelevance":3,"secret":"sensitive-payload","freshness":"sensitive-text"}')`;
    const check = (condition:string, note:string) => `DO $x$ BEGIN IF (${condition}) IS NOT TRUE THEN RAISE EXCEPTION '${note}'; END IF; END $x$;`;
    const denied = (stmt:string, code:string) => `DO $x$ BEGIN BEGIN ${stmt}; EXCEPTION WHEN SQLSTATE '${code}' THEN RETURN; END; RAISE EXCEPTION 'expected ${code}'; END $x$;`;
    const sql = [
      'BEGIN;',
      `INSERT INTO auth.users(id,email) VALUES ${[subject,engineer,reviewer,outsider].map(u=>`('${u}','${u}@test.invalid')`).join(',')};`,
      check(`${scope(subject,'discovery')} IS NULL`,'default off'),
      denied(`PERFORM public.open_ranking_debug_incident('${other}','too-long-${id}','discovery',ARRAY['${subject}'::uuid],now()+interval '25 hours','${engineer}',now()+interval '2 hours')`,'23514'),
      `SELECT public.open_ranking_debug_incident(${args}); SELECT public.open_ranking_debug_incident(${args});`,
      denied(`PERFORM public.open_ranking_debug_incident(${args.replace("interval '1 hour'","interval '3 hours'")})`,'23505'),
      'SET LOCAL ROLE authenticated;',
      check(`NOT EXISTS (SELECT 1 FROM public.feature_flags WHERE flag='ranking_debug_incident_capture_enabled')`,'flag hidden from authenticated clients'),
      denied(`PERFORM public.open_ranking_debug_incident(${args})`,'42501'),
      denied(`PERFORM * FROM public.ranking_debug_samples`,'42501'),
      denied(`PERFORM ${read(engineer)}`,'42501'),
      'RESET ROLE; SET LOCAL ROLE service_role;',
      denied(`PERFORM public.close_ranking_debug_incident('${id}')`,'42501'),
      denied('PERFORM viewer_id FROM public.ranking_debug_samples','42501'),
      denied("INSERT INTO public.ranking_debug_samples(content_type,final_score) VALUES('post',3)",'42501'),
      check(`${scope(subject,'discovery')}='${id}'::uuid AND ${scope(outsider,'discovery')} IS NULL AND ${scope(subject,'pulse')} IS NULL`,'scope'),
      check(`NOT ${capture(outsider,'discovery')} AND NOT ${capture(subject,'pulse')}`,'out of scope'),
      check(capture(subject,'discovery'),'first write'),check(`NOT ${capture(subject,'discovery')}`,'capture replay'),
      check(`jsonb_array_length(${read(engineer)})=1 AND jsonb_array_length(${read(reviewer)})=1 AND ${read(outsider)} IS NULL`,'named read only'),
      'RESET ROLE;',
      check(`(SELECT components='{"viewerRelevance":3}'::jsonb AND d.viewer_id IS NULL AND session_id IS NULL AND item_id IS NULL AND content_id IS NULL AND explanation_key IS NULL
        FROM public.ranking_debug_samples d JOIN public.ranking_debug_incident_subjects s ON s.id=d.incident_subject_id WHERE s.incident_id='${id}')`,'masked storage'),
      check(`(SELECT count(*) FILTER(WHERE granted)=2 AND count(*) FILTER(WHERE NOT granted)=1 FROM public.ranking_debug_access_log WHERE incident_id='${id}')`,'access auditing'),
      `UPDATE public.ranking_debug_incidents SET approved_at=now()-interval '2 hours',capture_until=now()-interval '1 second',reviewer_until=now()-interval '1 second' WHERE id='${id}';`,
      check(`${scope(subject,'discovery')} IS NULL AND NOT ${capture(subject,'discovery')} AND ${read(reviewer)} IS NULL`,'capture and individual access expire'),
      `UPDATE public.ranking_debug_samples SET sampled_at=now()-interval '7 days' WHERE incident_subject_id IN(SELECT id FROM public.ranking_debug_incident_subjects WHERE incident_id='${id}');`,
      check(`${read(engineer)}='[]'::jsonb`,'expired samples inaccessible before deletion'),
      'SAVEPOINT audit_simulation;',
      `ALTER TABLE public.ranking_debug_access_log ADD CONSTRAINT test_audit_down CHECK (incident_id<>'${id}'::uuid) NOT VALID;`,
      denied(`PERFORM ${read(engineer)}`,'23514'),'ROLLBACK TO SAVEPOINT audit_simulation;',
      `SELECT public.close_ranking_debug_incident('${id}'); SELECT public.close_ranking_debug_incident('${id}');`,
      check(`${read(engineer)} IS NULL AND NOT ${capture(subject,'discovery')}`,'closed'),
      check(`NOT (SELECT prosecdef FROM pg_proc WHERE oid='public.purge_old_ranking_debug_samples()'::regprocedure)`,'legacy purge delegates as invoker'),
      'SET LOCAL ROLE authenticated;', denied('PERFORM public.purge_old_ranking_debug_samples()','42501'),
      'SET LOCAL ROLE service_role;', 'SELECT public.purge_old_ranking_debug_samples();', 'RESET ROLE;',
      check(`NOT EXISTS(SELECT 1 FROM public.ranking_debug_samples d JOIN public.ranking_debug_incident_subjects s ON d.incident_subject_id=s.id WHERE s.incident_id='${id}')`,'physical expiry'),
      'ROLLBACK;',
    ].join('\n');
    exec(sql);
  });
});
