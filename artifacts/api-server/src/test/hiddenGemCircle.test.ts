/**
 * A hidden gem for "My circle" (visibility circle_only) is shown to the people in
 * its submitter's circle, and to nobody else besides the submitter.
 *
 * In the circle: circle_memberships has a row with user_id = the submitter and
 * other_id = the viewer, and no block stands between them. The other way round gives
 * nothing. The circle decides who sees the gem, never where it is: the place stays
 * under the gem's sensitivity level.
 *
 * Open to the circle: the lists, the map, search, the page of the gem and what a
 * person does there for themself, their own saved places, and the copy in a plan of a
 * trip they share. Closed: whatever shows the gem to other people.
 *
 * The database double evaluates `.or()`, `.range()` and `.limit()`, gives only the
 * columns that were asked for, and cuts every read at 1000 rows as PostgREST does.
 *
 * Run: node --import tsx/esm --test src/test/hiddenGemCircle.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http"; import { readdirSync, readFileSync } from "node:fs"; import { dirname, join } from "node:path"; import { fileURLToPath } from "node:url";
import express from "express";

import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { scanDuplicateGems } from "../lib/inputAssistance/duplicateDetection.js";
import { dispatchSearch } from "../lib/inputAssistance/searchCandidates.js"; import { viewerTripPlaceIds } from "../lib/inputAssistance/zeroStatePlaces.js";
import { readMeetingPoints } from "../lib/mapProducers/meetingPointProducer.js";
import { readSavedPlacePins } from "../lib/mapProducers/savedPlaceProducer.js";
import { savedPlaceLibrary } from "../lib/savedPlaceLibrary.js";
import { savedGemPreviews } from "../lib/savedGemPreviews.js";
import collectionsRouter from "../routes/collections.js";
import contentStampsRouter from "../routes/contentStamps.js";
import discoverySearchRouter from "../routes/discoverySearch.js";
import hiddenGemsRouter from "../routes/hiddenGems.js";
import mapProjectionRouter, { _clearProtectedZoneCache } from "../routes/mapProjection.js";
import mapProjectionTemporalRouter from "../routes/mapProjectionTemporal.js";
import mapSearchRouter from "../routes/mapSearch.js";
import mediaFeedRouter from "../routes/mediaFeed.js";
import planRouter from "../routes/plan.js";
import reviewsRouter from "../routes/reviews.js";
import routePlanRouter from "../routes/routePlan.js";
import tripOfflineRouter from "../routes/tripOffline.js";
import tripStructureRouter from "../routes/tripStructure.js";
import tripsRouter from "../routes/trips.js";
import tripsExpansionRouter from "../routes/trips-expansion.js";
import wellKnownShareRouter from "../routes/wellKnownShare.js";
import wishlistRouter from "../routes/wishlist.js";
import { hydrateCompassItems } from "../compass/CompassItemHydrator.js";
import { evaluateSenseSignals } from "../compass/CompassSenseEngine.js"; import { computeHeartbeat, fetchPlanItems, runAutopilotCheck } from "../compass/CompassAutopilotEngine.js"; import { buildLiveRollingContext } from "../compass/CompassLiveEngine.js"; import { toolGetCurrentTrip, toolGetRouteChain, toolReplanDay, toolSimulatePlan } from "../compass/CompassTools.js"; import { buildTripCompassDayPlanProjection, buildTripCompassPlanProjection } from "../domain/trips/projections/TripCompassPlanProjection.js";
import { computeMeetingPoint } from "../domain/trips/services/TripReplanService.js";
import { notifyTrustedCircle } from "../services/safeReturn/SafeReturnNotificationService.js"; import { processExpiredSessions } from "../lib/safeReturnScheduler.js";
import { getCompassGemContext } from "../services/hiddenGems/CompassHiddenGemService.js";
import { buildCompassContext } from "../services/location/CompassLocationContext.js";
import { resolveMediaEntities } from "../services/media/MediaActionResolver.js";
import { buildGemStateProjection } from "../services/media/MediaGemStateService.js";
import { buildGemLiveCandidates } from "../services/wall/LiveForYouService.js";
import { planItemAccessFor, withheldPlanItemStopIds } from "../server/trips/privateAnchorShares.js";
import { gemItemClosedTo, withholdPrivatePlanItems } from "../domain/trips/policies/privateAnchorAccess.js";
import { gemVisibleFilter, gemVisibleTo, newestFirst, readVisibleGems } from "../services/hiddenGems/HiddenGemPrivacyGuard.js";
import { closedGemCopies, opportunityCopyId, readCrewPlaces, withoutGems } from "../services/hiddenGems/gemPlanItems.js"; import { buildTripCompassSavedIdeasProjection } from "../domain/trips/projections/TripCompassSavedIdeasProjection.js"; import neighborhoodsRouter from "../routes/neighborhoods.js";
import { listGems } from "../services/hiddenGems/HiddenGemService.js";
import { gemShownByCircle, gemViewerFor } from "../services/hiddenGems/gemViewer.js";
import { resolveShareProjections } from "../services/telegraph/shareables.js";
import tripMapProjectionRouter from "../server/trips/readRoutes/tripMapProjection.js"; import tripProjectionsRouter from "../server/trips/readRoutes/tripProjections.js"; import tripPostTripRouter from "../routes/tripPostTrip.js"; import tripFeasibilityRouter from "../routes/tripFeasibility.js"; import { readTrailLiveIntel } from "../lib/trailLiveIntel.js"; import { applyGemPrivacyBatch } from "../services/hiddenGems/HiddenGemPrivacyGuard.js";

type Row = Record<string, any>;

const id = (n: number) => `10000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
/** In the owner's circle. */ const FRIEND = id(1);
/** The submitter. */ const OWNER = id(2);
/** In nobody's circle. */ const STRANGER = id(3);
/** Has the owner in their own circle. */ const REVERSE = id(4);
const TOKENS: Record<string, string> = { friend: FRIEND, owner: OWNER, stranger: STRANGER, reverse: REVERSE };
const GEM = id(100);
const TRIP = id(800);
const NOW = "2026-10-02T00:00:00Z";

/** The gem's true point, and the approximate one the app shows, about 4 km apart. */
const EXACT = { lat: 16.06, lng: 108.21 }; const untimed = (text: string) => text.replace(/T\d\d:\d\d:\d\d(\.\d+)?/g, "T"); // the time of an answer reads "16:06" or "16.061" once a day
const APPROX = { lat: 16.09, lng: 108.23 };

// ── the database double ───────────────────────────────────────────────────────

const MAX_ROWS = 1000;

function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") depth -= 1;
    else if (text[i] === "," && depth === 0) { parts.push(text.slice(from, i)); from = i + 1; }
  }
  return [...parts, text.slice(from)];
}

/** One PostgREST condition. An operator it does not know throws. */
function matches(row: Row, condition: string): boolean {
  if (condition.startsWith("and(")) return splitTop(condition.slice(4, -1)).every((c) => matches(row, c));
  if (condition.startsWith("or(")) return splitTop(condition.slice(3, -1)).some((c) => matches(row, c));
  const m = /^(\w+)\.(not\.)?(\w+)\.(.*)$/s.exec(condition);
  if (!m) throw new Error(`unreadable condition: ${condition}`);
  const [, column, negated, op, raw] = m as unknown as [string, string, string | undefined, string, string];
  const value = row[column];
  if (op === "is") return (raw === "null" ? value == null : String(value) === raw) !== !!negated;
  if (value == null) return false; // SQL: null compared with anything is not true, negated or not
  const number = (x: unknown) => (typeof value === "number" ? Number(x) : String(x));
  const answer = (() => {
    switch (op) {
      case "eq": return String(value) === raw;
      case "neq": return String(value) !== raw;
      case "gte": return value >= number(raw);
      case "lte": return value <= number(raw);
      case "gt": return value > number(raw);
      case "lt": return value < number(raw);
      case "in": return raw.slice(1, -1).split(",").includes(String(value));
      case "ilike": return String(value).toLowerCase().includes(raw.replace(/[%"*]/g, "").toLowerCase());
      default: throw new Error(`unknown operator: ${op}`);
    }
  })();
  return answer !== !!negated;
}

interface World {
  tables: Record<string, Row[]>;
  unreadable: Set<string>;
  /** Each read of hidden_gems: its filters and how many rows it was allowed to give. */
  gemReads: Array<{ filters: string[]; limit: number }>;
  readsOf: string[];
}
let world: World;
let nextId = 500_000;

function clientFor(): any {
  const from = (table: string) => {
    world.readsOf.push(table);
    let rows = [...(world.tables[table] ?? [])];
    let [first, last] = [0, Infinity];
    let head = false;
    let columns = "*";
    let write: (() => void) | null = null;
    const filters: string[] = [];
    const orders: Array<{ column: string; up: boolean }> = [];
    const at = (r: Row, c: string) => c.split(/->>|\./).reduce<any>((value, key) => value?.[key], r);
    const keep = (test: (r: Row) => boolean) => { rows = rows.filter(test); return q; };
    const project = (r: Row): Row => {
      const names = splitTop(columns).map((c) => c.trim());
      if (names.some((c) => c === "*" || /[(:]/.test(c))) return { ...r };
      return Object.fromEntries(names.map((c) => [c, r[c]]));
    };
    const answer = () => {
      if (table === "hidden_gem_admin_levels") return { data: null, error: { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` }, count: null };
      if (world.unreadable.has(table)) return { data: null, error: { code: "57P01", message: `${table} is unreadable` }, count: null };
      write?.(); write = null;
      const count = rows.length;
      const sorted = [...rows].sort((a, b) => {
        for (const { column, up } of orders) if (a[column] !== b[column]) return (a[column] > b[column]) === up ? 1 : -1;
        return 0;
      });
      if (table === "hidden_gems") world.gemReads.push({ filters, limit: last - first });
      return { data: head ? null : sorted.slice(first, last).slice(0, MAX_ROWS).map(project), error: null, count };
    };
    const one = async () => { const a = answer(); return { ...a, data: a.data?.[0] ?? null }; };
    const add = (added: Row | Row[]) => {
      rows = [added].flat().map((r) => ({ id: id(++nextId), saved_at: NOW, created_at: NOW, ...r }));
      write = () => { world.tables[table] = [...(world.tables[table] ?? []), ...rows]; };
      return q;
    };
    const known: any = {
      select: (c = "*", o: Row = {}) => {
        columns = c; head = o.head === true;
        if (table === "hidden_gem_saves" && /hidden_gems/.test(c)) {
          rows = rows.map((r) => ({ ...r, hidden_gems: (world.tables.hidden_gems ?? []).find((g) => g.id === r.gem_id) ?? null })).filter((r) => r.hidden_gems);
        }
        return q;
      },
      order: (column: string, o: { ascending?: boolean } = {}) => { orders.push({ column, up: o.ascending !== false }); return q; },
      limit: (n: number) => { last = Math.min(last, first + n); return q; },
      range: (a: number, b: number) => { [first, last] = [a, b + 1]; return q; },
      insert: add,
      upsert: (row: Row | Row[], o: { onConflict?: string } = {}) => {
        const keys = (o.onConflict ?? "id").split(",").map((k) => k.trim());
        const list = [row].flat();
        world.tables[table] = (world.tables[table] ?? []).filter((r) => !list.some((n) => keys.every((k) => n[k] === r[k])));
        return add(row);
      },
      delete: () => { write = () => { const gone = new Set(rows); world.tables[table] = (world.tables[table] ?? []).filter((r) => !gone.has(r)); }; return q; },
      update: (patch: Row) => { write = () => { for (const r of rows) Object.assign(r, patch); }; return q; },
      eq: (c: string, v: any) => keep((r) => at(r, c) === v),
      neq: (c: string, v: any) => keep((r) => at(r, c) != null && at(r, c) !== v),
      in: (c: string, vs: any[]) => keep((r) => vs.includes(at(r, c))),
      not: (c: string, op: string, v: any) => keep((r) => (op === "is" ? at(r, c) != null : !String(v).includes(String(at(r, c))))),
      is: (c: string, v: any) => keep((r) => (v === null ? at(r, c) == null : at(r, c) === v)),
      ilike: (c: string, v: string) => keep((r) => String(at(r, c) ?? "").toLowerCase().includes(v.replace(/%/g, "").toLowerCase())),
      gte: (c: string, v: any) => keep((r) => at(r, c) >= v), lte: (c: string, v: any) => keep((r) => at(r, c) <= v),
      gt: (c: string, v: any) => keep((r) => at(r, c) > v), lt: (c: string, v: any) => keep((r) => at(r, c) < v),
      or: (text: string, o: { referencedTable?: string } = {}) => {
        filters.push(text);
        return keep((r) => splitTop(text).some((c) => matches(o.referencedTable ? r[o.referencedTable] : r, c)));
      },
      maybeSingle: one,
      single: async () => { const a = await one(); return a.error || a.data ? a : { data: null, error: { code: "PGRST116", message: "no rows" } }; },
      then: (ok: any, no: any) => Promise.resolve(answer()).then(ok, no),
    };
    const q: any = new Proxy(known, { get: (t, k) => t[k] ?? (typeof k === "string" ? () => q : undefined) });
    return q;
  };
  return {
    from,
    rpc: async () => ({ data: [], error: null }),
    auth: { getUser: async (token: string) => (TOKENS[token] ? { data: { user: { id: TOKENS[token] } }, error: null } : { data: { user: null }, error: { message: "Unauthorized" } }) },
  };
}

function gem(over: Row = {}): Row {
  return {
    id: GEM, name: "Quiet cove", category: "nature", city: "Da Nang", country: "Vietnam", neighborhood: "Son Tra",
    description: null, latitude: EXACT.lat, longitude: EXACT.lng, approx_latitude: APPROX.lat, approx_longitude: APPROX.lng,
    vibe_tags: [], price_range: null, safety_notes: null, best_time_to_go: null, local_etiquette: null,
    layover_safe: true, minimum_layover_minutes: null, sensitivity_level: "public", visibility: "circle_only",
    verification_level: "community", status: "active", crowd_level: null, submitted_by: OWNER, guide_verified_by: null,
    save_count: 0, visit_count: 0, report_count: 0, image_url: null, canonical_place_id: null, source_type: "user", merged_into: null,
    moderation_status: "approved", created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z", ...over,
  };
}
const inCircle = (owner: string, member: string) => ({ user_id: owner, other_id: member });
const FLAGS = ["hidden_gems_enabled", "hidden_gem_verification_enabled", "map_search_enabled", "map_projection_enabled", "MEDIA_VIEW_MODE_HIDDEN_GEMS_ENABLED"];

function useWorld(gems: Row[], over: Record<string, Row[]> = {}): void {
  const everybody = Object.values(TOKENS);
  world = {
    unreadable: new Set(), gemReads: [], readsOf: [],
    tables: {
      feature_flags: FLAGS.map((flag) => ({ flag, enabled: true })),
      profiles: everybody.map((p) => ({ id: p, account_status: "active", role: "user", handle: `h${p.slice(-1)}`, name: "N" })),
      circle_memberships: [inCircle(OWNER, FRIEND), inCircle(REVERSE, OWNER)],
      trips: [{ id: TRIP, owner_id: OWNER, status: "active", destination_city: "Da Nang", plan_edit_permission: "all_members" }],
      trip_members: everybody.map((user_id) => ({ id: id(++nextId), trip_id: TRIP, user_id, role: user_id === OWNER ? "owner" : "member", status: "accepted" })),
      hidden_gems: gems, ...over,
    },
  };
  const client = clientFor();
  _setTestClient(client, true);
  _setTestServiceClient(client);
  _clearProtectedZoneCache();
}
const leaveCircle = () => { world.tables.circle_memberships = world.tables.circle_memberships!.filter((r) => r.user_id !== OWNER); };
const stored = () => world.tables.hidden_gems!.find((g) => g.id === GEM)!;

let server: http.Server;
let base: string;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  for (const router of [neighborhoodsRouter, hiddenGemsRouter, mapSearchRouter, mapProjectionRouter, discoverySearchRouter, collectionsRouter, wishlistRouter, tripsRouter, tripsExpansionRouter, planRouter, reviewsRouter, contentStampsRouter, mediaFeedRouter, wellKnownShareRouter, routePlanRouter, mapProjectionTemporalRouter, tripStructureRouter, tripOfflineRouter, tripMapProjectionRouter, tripProjectionsRouter, tripPostTripRouter, tripFeasibilityRouter]) app.use(router);
  app.use(globalErrorHandler);
  await new Promise<void>((ready) => { server = app.listen(0, "127.0.0.1", () => ready()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(async () => {
  _setTestServiceClient(null);
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
});

async function call(who: string | null, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", connection: "close", ...(who ? { authorization: `Bearer ${who}` } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  assert.ok(!text.startsWith("<"), `${path}: ${text}`);
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const post = (who: string, path: string, body: unknown = {}) => call(who, path, { method: "POST", body });

// ── the six surfaces ──────────────────────────────────────────────────────────

const BOX = `${EXACT.lng - 0.1},${EXACT.lat - 0.1},${EXACT.lng + 0.1},${EXACT.lat + 0.1}`;
interface Surface {
  name: string;
  ask(who: string | null): Promise<{ status: number; body: any }>;
  gems(answer: { status: number; body: any }): any[];
  /** What it answers when the circles cannot be read. */
  tryAgain(answer: { status: number; body: any }): void;
}
const refused503 = (a: { status: number; body: any }) => assert.deepEqual([a.status, a.body.error], [503, "degraded_unavailable"], JSON.stringify(a.body));
const listOf = (key: string) => (a: { status: number; body: any }) => (a.status === 401 ? [] : (assert.equal(a.status, 200, JSON.stringify(a.body)), assert.ok(Array.isArray(a.body[key]), JSON.stringify(a.body)), a.body[key]));

const SURFACES: Surface[] = [
  { name: "GET /hidden-gems", ask: (who) => call(who, "/hidden-gems?city=Da%20Nang"), gems: listOf("gems"), tryAgain: refused503 },
  { name: "GET /hidden-gems/nearby", ask: (who) => call(who, `/hidden-gems/nearby?lat=${EXACT.lat}&lng=${EXACT.lng}&radiusKm=20`), gems: listOf("gems"), tryAgain: refused503 },
  { name: "GET /discovery/search", ask: (who) => call(who, "/discovery/search?q=quiet&type=hidden_gems"), gems: listOf("results"), tryAgain: (a) => assert.equal(a.body.refusal?.coverage, "nothing", JSON.stringify(a.body)) },
  {
    name: "GET /map/projection", ask: (who) => call(who, `/map/projection?kinds=hidden_gem&zoom=16&bbox=${BOX}`), gems: listOf("objects"),
    tryAgain: (a) => { assert.deepEqual(a.body.objects, []); assert.ok(!a.body.sources.includes("gems"), "the layer is not claimed as read"); },
  },
  {
    name: "GET /map/search", ask: (who) => call(who, `/map/search?types=gem&lat=${EXACT.lat}&lng=${EXACT.lng}&radiusKm=20`), gems: listOf("results"),
    tryAgain: (a) => { assert.deepEqual(a.body.results, []); assert.deepEqual(a.body.sources.gem, { refusal: "circles_unreadable", collected: 0 }); },
  },
  {
    name: "GET /hidden-gems/:id", ask: (who) => call(who, `/hidden-gems/${GEM}`), tryAgain: refused503,
    gems: (a) => { assert.ok([200, 401, 404].includes(a.status), JSON.stringify(a.body)); return a.status === 200 ? [a.body.gem] : []; },
  },
];
const sees = async (surface: Surface, who: string | null) => surface.gems(await surface.ask(who)).length;

for (const surface of SURFACES) {
  describe(surface.name, () => {
    beforeEach(() => useWorld([gem()]));

    it("shows it to somebody in the submitter's circle, and to the submitter", async () => {
      assert.equal(await sees(surface, "friend"), 1);
      assert.equal(await sees(surface, "owner"), 1);
    });

    it("not to a stranger, not to somebody signed out, and not to somebody whose circle the submitter is in", async () => {
      for (const who of ["stranger", null, "reverse"]) assert.equal(await sees(surface, who), 0, String(who));
    });

    it("not to a friend of the submitter who is not in the circle", async () => {
      useWorld([gem()], { user_friendships: [{ user_id: OWNER, friend_id: STRANGER, status: "accepted" }, { user_id: STRANGER, friend_id: OWNER, status: "accepted" }] });
      assert.equal(await sees(surface, "stranger"), 0);
    });

    it("not to somebody taken out of the circle, at the next answer", async () => {
      assert.equal(await sees(surface, "friend"), 1);
      leaveCircle();
      assert.equal(await sees(surface, "friend"), 0);
    });

    for (const [name, blocker_id, blocked_id] of [["the member blocked the submitter", FRIEND, OWNER], ["the submitter blocked the member", OWNER, FRIEND]] as const) {
      it(`not when ${name}, although the membership row is still there`, async () => {
        world.tables.blocks = [{ id: id(9001), blocker_id, blocked_id }];
        assert.equal(await sees(surface, "friend"), 0);
      });
    }

    it("not when it is for the submitter only, not when it has no submitter, not when it is no longer active, not once it is removed", async () => {
      for (const over of [{ visibility: "private" }, { submitted_by: null }, { status: "pending" }, { status: "hidden" }, { moderation_status: "withdrawn" }, { visibility: "private", moderation_status: "withdrawn" }]) {
        useWorld([gem(over)]);
        assert.equal(await sees(surface, "friend"), 0, JSON.stringify(over));
      }
      useWorld([gem({ moderation_status: "withdrawn" })]);
      assert.equal(await sees(surface, "owner"), 0, "removed: for the submitter neither");
    });

    it("an unreadable circle is \"try again\", and an unreadable block too", async () => {
      for (const table of ["circle_memberships", "blocks"]) {
        useWorld([gem(), gem({ id: id(101), visibility: "public" })]);
        world.unreadable.add(table);
        const answer = await surface.ask("friend");
        assert.ok(!JSON.stringify(answer.body).includes("Quiet cove"), table);
        if (table === "circle_memberships") surface.tryAgain(answer);
      }
    });

    for (const level of ["approximate", "reveal_after_save", "reveal_after_acceptance", "protected"]) {
      it(`${level}: the circle does not open the exact point, the neighbourhood of a protected gem or the linked place`, async () => {
        useWorld([gem({ sensitivity_level: level, canonical_place_id: id(300) })], { places: [{ id: id(300), moderation_status: "visible", merged_into_place_id: null }] });
        const text = JSON.stringify(surface.gems(await surface.ask("friend")));
        for (const secret of [String(EXACT.lat), String(EXACT.lng), id(300), ...(level === "protected" ? ["Son Tra"] : [])]) assert.ok(!untimed(text).includes(secret), `${secret}: ${text}`);
      });
    }

    it("carries nothing of what only the submitter is told", async () => {
      const text = JSON.stringify(surface.gems(await surface.ask("friend")));
      for (const field of ["visibility", "circle_only", "report_count", "reportCount"]) assert.ok(!text.includes(`"${field}"`), `${field}: ${text}`);
    });
  });
}

describe("the exact point of a \"My circle\" gem", () => {
  it("is shown to the circle at the level \"public\", and after a save at \"reveal_after_save\"", async () => {
    useWorld([gem()]);
    assert.equal((await call("friend", `/hidden-gems/${GEM}`)).body.gem.lat, EXACT.lat);
    useWorld([gem({ sensitivity_level: "reveal_after_save" })]);
    assert.notEqual((await call("friend", `/hidden-gems/${GEM}`)).body.gem.lat, EXACT.lat);
    assert.equal((await post("friend", `/hidden-gems/${GEM}/save`)).status, 200);
    assert.equal((await call("friend", `/hidden-gems/${GEM}`)).body.gem.lat, EXACT.lat, "the level says so, not the circle");
  });
});

// ── many circles ──────────────────────────────────────────────────────────────

describe("somebody in very many circles", () => {
  const owner = (n: number) => id(20_000 + n);
  const CIRCLES = 2_300; // more than two pages of 1000 rows
  const memberships = Array.from({ length: CIRCLES }, (_, n) => inCircle(owner(n), FRIEND));

  it("reads every circle, and finds the gem of the last one", async () => {
    useWorld([gem({ submitted_by: owner(CIRCLES - 1) })], { circle_memberships: memberships });
    world.tables.profiles!.push({ id: owner(CIRCLES - 1), account_status: "active", role: "user" });
    const viewer = await gemViewerFor(clientFor(), FRIEND);
    assert.equal(viewer!.circles.size, CIRCLES);
    for (const surface of SURFACES) assert.equal(await sees(surface, "friend"), 1, surface.name);
  });

  it("keeps every filter text short, whatever the number of circles", async () => {
    useWorld([gem()], { circle_memberships: memberships });
    await sees(SURFACES[0]!, "friend");
    assert.ok(world.gemReads.length >= CIRCLES / 50, `${world.gemReads.length} reads`);
    for (const { filters } of world.gemReads) for (const filter of filters) assert.ok(filter.length < 4_000, `${filter.length} characters`);
  });

  it("gives over several reads the rows, the order and the page that one read would have given", async () => {
    const gems = Array.from({ length: 300 }, (_, n) => gem({ id: id(3000 + n), submitted_by: n % 3 ? owner((n * 7) % 120) : null, visibility: n % 3 ? "circle_only" : "public", created_at: new Date(Date.UTC(2026, 0, 1) + ((n * 37) % 300) * 60_000).toISOString() }));
    useWorld(gems, { circle_memberships: memberships.slice(0, 120) });
    const viewer = (await gemViewerFor(clientFor(), FRIEND))!;
    const expected = gems.filter((g) => gemVisibleTo(g as any, viewer)).sort(newestFirst("created_at")).map((g) => g.id);
    assert.equal(expected.length, 300, "every one of them is visible");
    const got: string[] = [];
    for (let offset = 0; offset < 300; offset += 60) {
      const { data } = await readVisibleGems<Row>(viewer, (visible, reads) => visible(clientFor().from("hidden_gems").select("*").eq("status", "active")).order("created_at", { ascending: false }).range(reads > 1 ? 0 : offset, offset + 59), { order: newestFirst("created_at"), offset, limit: 60 });
      got.push(...data!.map((g) => g.id));
    }
    assert.deepEqual(got, expected);
  });

  it("a read that fails among several fails the answer", async () => {
    useWorld([gem()], { circle_memberships: memberships.slice(0, 120) });
    const viewer = await gemViewerFor(clientFor(), FRIEND);
    let n = 0;
    const answer = await readVisibleGems(viewer, async () => (++n === 3 ? { data: null, error: { message: "no answer" } } : { data: [{ id: "x" }], error: null }));
    assert.deepEqual([answer.data, (answer.error as any).message], [null, "no answer"]);
  });

  it("gems nobody shows this viewer do not use up a row limit", async () => {
    const hidden = Array.from({ length: 900 }, (_, n) => gem({ id: id(3000 + n), submitted_by: STRANGER, visibility: n % 2 ? "private" : "circle_only", created_at: "2026-12-01T00:00:00Z" }));
    useWorld([...hidden, gem()]);
    for (const surface of SURFACES) assert.equal(await sees(surface, "friend"), 1, surface.name);
  });
});

describe("closed by default: the rules with a plain id", () => {
  it("a plain id is public or own; only a viewer that carries the circle opens the gem", async () => {
    useWorld([gem()]);
    assert.equal(gemVisibleTo(gem() as any, FRIEND), false);
    assert.equal(gemVisibleTo(gem() as any, OWNER), true);
    assert.equal(gemVisibleTo(gem() as any, { id: FRIEND, circles: new Set([OWNER]) }), true);
    assert.equal(gemVisibleTo(gem() as any, { id: null, circles: new Set([OWNER]) }), false, "signed out");
    assert.equal(gemVisibleTo(gem({ visibility: "private" }) as any, { id: FRIEND, circles: new Set([OWNER]) }), false);
    assert.ok(!gemVisibleFilter(FRIEND).includes("circle_only"));
  });

  it("a circle across a block does not count, and a removed gem opens through none", async () => {
    for (const [blocker_id, blocked_id] of [[FRIEND, OWNER], [OWNER, FRIEND]]) {
      useWorld([gem()], { blocks: [{ id: id(9001), blocker_id, blocked_id }] });
      assert.deepEqual([...(await gemViewerFor(clientFor(), FRIEND))!.circles], []);
      assert.deepEqual([...(await closedGemCopies(clientFor(), FRIEND, [{ id: "copy", source_id: GEM }])).closed], ["copy"]);
    }
    assert.equal(gemShownByCircle(gem(), { id: FRIEND, circles: new Set([OWNER]) }), true);
    assert.equal(gemShownByCircle(gem({ moderation_status: "withdrawn" }), { id: FRIEND, circles: new Set([OWNER]) }), false);
  });

  it("somebody who stands in their own circle is not a member of it: their own gem is theirs", async () => {
    useWorld([gem()], { circle_memberships: [inCircle(FRIEND, FRIEND), inCircle(OWNER, FRIEND)] });
    assert.deepEqual([...(await gemViewerFor(clientFor(), FRIEND))!.circles], [OWNER]);
  });

  it("search finds it only where the caller asks for the circle's gems", async () => {
    useWorld([gem()]);
    const search = (ctx?: Row) => dispatchSearch(clientFor(), "quiet", FRIEND, new Set(), new Set(), "hidden_gems", 0, 10, ctx as any);
    assert.deepEqual(await search(), []);
    assert.deepEqual(await search({ lat: null, lng: null }), [], "a suggestion for an input field");
    assert.equal((await search({ circleGems: true })).length, 1);
  });

  it("a mixed search names the gems among what is missing", async () => {
    useWorld([gem()]);
    world.unreadable.add("circle_memberships");
    const { body } = await call("friend", "/discovery/search?q=quiet&type=all");
    assert.equal(body.refusal?.coverage, "partial", JSON.stringify(body));
    assert.ok(body.refusal.failedSources.includes("hidden_gems"));
  });
});

// ── the page: what somebody in the circle does there for themself ─────────────

describe("the page of a \"My circle\" gem", () => {
  const G = `/hidden-gems/${GEM}`;
  const DOING: Array<[string, (who: string) => Promise<{ status: number; body: any }>, string]> = [
    ["save", (who) => post(who, `${G}/save`), "hidden_gem_saves"],
    ["check in", (who) => post(who, `${G}/verify-visit`, { latitude: EXACT.lat, longitude: EXACT.lng }), "hidden_gem_visits"],
    ["a visit report", (who) => post(who, `${G}/contribute`, { contributionType: "still_here" }), "hidden_gem_contributions"],
    ["report", (who) => post(who, `${G}/report`, { reason: "unsafe" }), "hidden_gem_reports"],
    ["add to a trip", (who) => post(who, `${G}/plan`, { tripId: TRIP }), "trip_plan_items"],
  ];
  for (const [name, act, table] of DOING) {
    it(`${name}: for the circle, for nobody else, and "try again" when the circle cannot be read`, async () => {
      for (const who of ["stranger", "reverse"]) {
        useWorld([gem()]);
        const answer = await act(who);
        assert.equal(answer.status, 404, `${who}: ${JSON.stringify(answer.body)}`);
        assert.deepEqual(world.tables[table] ?? [], []);
      }
      useWorld([gem()]);
      world.unreadable.add("circle_memberships");
      refused503(await act("friend"));
      assert.deepEqual(world.tables[table] ?? [], []);
      useWorld([gem()]);
      const answer = await act("friend");
      assert.ok(answer.status === 200 || answer.status === 201, `${answer.status} ${JSON.stringify(answer.body)}`);
      assert.ok((world.tables[table] ?? []).length > 0 || name === "report", JSON.stringify(answer.body));
    });
  }

  it("says that it cannot be shared or reacted to, to the circle; to the submitter only that it cannot be shared", async () => {
    useWorld([gem()]);
    const offers = async (who: string) => { const { canShare, canReact } = (await call(who, G)).body.gem; return { canShare, canReact }; };
    assert.deepEqual(await offers("friend"), { canShare: false, canReact: false });
    assert.deepEqual(await offers("owner"), { canShare: false, canReact: true });
    useWorld([gem({ visibility: "public" })]);
    for (const who of ["friend", "owner"]) assert.deepEqual(await offers(who), { canShare: true, canReact: true }, who);
    assert.deepEqual((await call(null, G)).body.gem?.canShare, true);
  });
});

// ── one saved gem, somebody taken out of the circle ───────────────────────────

describe("saved, then taken out of the circle", () => {
  const item = (over: Row = {}): Row => ({
    id: id(810), trip_id: TRIP, title: "Quiet cove", category: "activity", status: "idea", source_type: "hidden_gem", source_id: GEM, creator_id: FRIEND, added_by: FRIEND,
    location_name: "Da Nang", lat: EXACT.lat, lng: EXACT.lng, location_is_private: false, privacy_scope: "crew", visibility: "members", removed_at: null, sort_order: 0, ...over,
  });
  const AREA = `/map/projection?kinds=hidden_gem&zoom=16&bbox=${BOX}`;

  it("the next answers have it nowhere: the saved lists, a map area asked before, the plan item", async () => {
    useWorld([gem()], { trip_plan_items: [item()], collections: [{ id: id(700), owner_id: FRIEND, name: "C" }], collection_items: [{ id: id(701), collection_id: id(700), entity_type: "gem", entity_id: GEM, saved_at: NOW }] });
    assert.equal((await post("friend", `/hidden-gems/${GEM}/save`)).status, 200);
    assert.equal((await post("friend", "/wishlist", { placeId: GEM, placeData: { name: "Quiet cove", city: "Da Nang", type: "hidden_gem" } })).status < 300, true);
    const holding = async () => {
      const answers: Record<string, any> = {
        saved: await call("friend", "/hidden-gems/saved"), wishlist: await call("friend", "/wishlist"), collection: await call("friend", `/users/me/collections/${id(700)}/items`), savedGems: await call("friend", "/users/me/saved-gems"),
        area: await call("friend", AREA), plan: await call("friend", `/trips/${TRIP}/plan`), planMap: await call("friend", `/trips/${TRIP}/plan/map`), search: await call("friend", "/discovery/search?q=quiet&type=saved"),
      };
      for (const [name, a] of Object.entries(answers)) assert.equal(a.status, 200, `${name}: ${JSON.stringify(a.body)}`);
      return Object.keys(answers).filter((name) => /Quiet cove/.test(JSON.stringify(answers[name].body)));
    };
    assert.deepEqual(await holding(), ["saved", "wishlist", "collection", "savedGems", "area", "plan", "planMap", "search"]);
    leaveCircle();
    assert.deepEqual(await holding(), []);
    const plan = (await call("friend", `/trips/${TRIP}/plan`)).body.items;
    assert.deepEqual([plan.length, plan[0].title, plan[0].lat, plan[0].sourceId], [1, "Private plan", null, null], "the slot stays, although they added it");
  });

  it("the saved lists answer \"try again\" while the circle cannot be read", async () => {
    useWorld([gem()], {
      hidden_gem_saves: [{ gem_id: GEM, user_id: FRIEND, saved_at: NOW }],
      wishlist_places: [{ id: id(720), user_id: FRIEND, place_id: GEM, list_id: "global", place_data: { name: "Quiet cove", type: "hidden_gem", lat: EXACT.lat, lng: EXACT.lng }, saved_at: NOW }],
    });
    world.unreadable.add("circle_memberships");
    refused503(await call("friend", "/hidden-gems/saved"));
    refused503(await call("friend", "/wishlist"));
    await assert.rejects(savedGemPreviews(clientFor(), FRIEND, [GEM]));
    const library = await savedPlaceLibrary(clientFor(), FRIEND);
    assert.deepEqual([library.state, library.unavailableSources, library.places], ["partial", ["wishlist"], []]);
    assert.deepEqual(await readSavedPlacePins(clientFor(), FRIEND, { bbox: { west: 108, east: 109, south: 16, north: 17 } as any }), { ok: false, reason: "saved_gems_unreadable" });
    const search = await call("friend", "/discovery/search?q=quiet&type=saved");
    assert.deepEqual([search.body.results, search.body.refusal?.coverage], [[], "partial"], JSON.stringify(search.body));
  });

  describe("the copy in a trip's plan", () => {
    const planOf = async (who: string) => (await call(who, `/trips/${TRIP}/plan`)).body.items as any[];
    const names = async (who: string) => /Quiet cove/.test(JSON.stringify([await planOf(who), (await call(who, `/trips/${TRIP}/plan/map`)).body]));

    it("is shown to the submitter and the crew inside the circle; the others get the slot, whatever the item says about its place", async () => {
      for (const over of [{}, { source_type: "hidden_gem_by_submitter", creator_id: OWNER }]) {
        useWorld([gem()], { trip_plan_items: [item(over)] });
        assert.deepEqual(await Promise.all(["friend", "owner", "stranger", "reverse"].map(names)), [true, true, false, false], JSON.stringify(over));
        const [slot] = await planOf("stranger");
        assert.deepEqual([slot.title, slot.lat, slot.locationName, slot.sourceId], ["Private plan", null, null, null]);
      }
    });

    it("stays with the submitter only once they have removed the gem: it answers like one that does not exist", async () => {
      useWorld([gem()], { trip_plan_items: [item()] });
      assert.equal((await call("owner", `/media/${GEM}`, { method: "DELETE" })).status, 200);
      assert.deepEqual([stored().moderation_status, stored().visibility], ["withdrawn", "circle_only"]);
      for (const surface of SURFACES) for (const who of ["friend", "owner"]) assert.equal(await sees(surface, who), 0, `${surface.name} ${who}`);
      assert.deepEqual(await Promise.all(["friend", "owner", "stranger"].map(names)), [false, true, false]);
    });

    it("a public gem's item and an item of another kind are as before, and no circle is read", async () => {
      useWorld([gem({ visibility: "public" })], { trip_plan_items: [item(), item({ id: id(811), source_type: "manual", source_id: null, title: "Quiet cove dinner" })] });
      assert.equal(await names("stranger"), true);
      assert.ok(!world.readsOf.includes("circle_memberships"));
    });

    it("what cannot be decided is withheld and reported, for the gem's items only", async () => {
      for (const table of ["circle_memberships", "hidden_gems"]) {
        useWorld([gem()], { trip_plan_items: [item(), item({ id: id(811), source_type: "manual", source_id: null, title: "Dinner" })] });
        world.unreadable.add(table);
        const access = await planItemAccessFor(clientFor(), TRIP, FRIEND);
        assert.equal(access.status, "unread", table);
        const rows = withholdPrivatePlanItems(world.tables.trip_plan_items as any[], access) as any[];
        assert.deepEqual(rows.map((r) => r.title), ["Private plan", "Dinner"], table);
        refused503(await call("friend", `/trips/${TRIP}/plan/map`));
      }
    });

    it("a route stop made from the gem follows the same rule, for the route's owner too", async () => {
      useWorld([gem()]);
      world.tables.trip_plan_items = [item(), item({ id: id(811), source_type: "manual", source_id: null })];
      const stops = [
        { id: "gem", source_type: "hidden_gem", source_id: GEM }, { id: "gem item", source_type: "plan_item", source_id: id(810) },
        { id: "place", source_type: "place", source_id: id(300) }, { id: "other item", source_type: "plan_item", source_id: id(811) },
      ];
      const withheld = async (who: string, owner = who) => [...await withheldPlanItemStopIds(clientFor(), stops, TRIP, who, () => owner)].sort();
      assert.deepEqual(await withheld(FRIEND), []);
      assert.deepEqual(await withheld(FRIEND, OWNER), []);
      assert.deepEqual(await withheld(STRANGER, OWNER), ["gem", "gem item"]);
      leaveCircle();
      assert.deepEqual(await withheld(FRIEND), ["gem", "gem item"]);
    });

    it("a meeting point made from the gem is on the map for the circle only", async () => {
      useWorld([gem()], { trip_plan_items: [item({ category: "meeting_point", starts_at: "2030-01-01T10:00:00Z" })] });
      const at = (who: string) => readMeetingPoints(clientFor(), who, { bbox: { west: 108, east: 109, south: 16, north: 17 } as any, now: Date.parse("2030-01-01T02:00:00Z") }) as Promise<any>;
      assert.equal((await at(FRIEND)).points.length, 1, JSON.stringify(await at(FRIEND)));
      assert.equal((await at(STRANGER)).points.length, 0);
      world.unreadable.add("circle_memberships");
      assert.equal((await at(FRIEND)).ok, false);
    });
  });
});

// ── the doors that stay closed ────────────────────────────────────────────────

describe("what shows the gem to other people stays closed to its circle", () => {
  beforeEach(() => useWorld([gem()]));
  const nothingWritten = (table: string) => assert.deepEqual(world.tables[table] ?? [], [], table);

  it("a card sent into a chat: by the circle and by the submitter", async () => {
    for (const who of ["friend", "owner"]) {
      const answer = await post(who, `/hidden-gems/${GEM}/share-telegraph`, { threadId: id(850) });
      assert.ok(answer.status === 403 || answer.status === 404, `${who}: ${answer.status} ${JSON.stringify(answer.body)}`);
      nothingWritten("messages");
    }
  });

  it("a card already in a chat shows nothing", async () => {
    const [card] = await resolveShareProjections(clientFor(), FRIEND, id(850), [{ objectType: "HIDDEN_GEM", objectId: GEM }]) as any[];
    assert.deepEqual([card.available, card.projection], [false, null], JSON.stringify(card));
  });

  it("a public review, vote and stamp", async () => {
    for (const [answer, table] of [
      [await post("friend", "/reviews", { entityType: "place", entityId: GEM, rating: 5 }), "reviews"],
      [await post("friend", `/places/${GEM}/votes`, { vote: "worth_it", entityType: "gem" }), "place_votes"],
      [await post("friend", "/stamps", { entityType: "gem", entityId: GEM }), "content_stamps"],
    ] as const) {
      assert.equal(answer.status, 404, `${table}: ${JSON.stringify(answer.body)}`);
      nothingWritten(table);
    }
  });

  it("reading its reviews and votes says the same as for an id nobody knows", async () => {
    const reads = async (who: string, at: string) => Promise.all([`/places/${at}/reviews`, `/places/${at}/votes?entityType=gem`, `/reviews/my-review?entityType=place&entityId=${at}`].map((path) => call(who, path)));
    for (const over of [{}, { visibility: "private" }, { status: "hidden" }]) {
      useWorld([gem(over)], { reviews: [{ id: id(920), entity_type: "place", entity_id: GEM, user_id: OWNER, rating: 4, body: "Quiet", visibility: "public" }] });
      const unknown = await reads("friend", id(999));
      assert.deepEqual(unknown.map((a) => a.status), [200, 200, 200], JSON.stringify(unknown));
      assert.deepEqual(await reads("friend", GEM), unknown, JSON.stringify(over));
    }
    world.unreadable.add("hidden_gems");
    for (const answer of await reads("friend", GEM)) refused503(answer);
  });

  it("the public post of a check-in", async () => {
    assert.ok((await post("friend", `/hidden-gems/${GEM}/verify-visit`, { latitude: EXACT.lat, longitude: EXACT.lng })).status < 300);
    await new Promise((r) => setTimeout(r, 30));
    nothingWritten("posts");
    assert.ok(!/Quiet cove/.test(JSON.stringify(world.tables.pulse_items ?? [])));
  });

  it("the public feed of gems, and the photo's page there", async () => {
    const feed = await call("friend", "/media/gems-feed");
    assert.ok(!/Quiet cove/.test(JSON.stringify(feed.body)) && !JSON.stringify(feed.body).includes(GEM), JSON.stringify(feed.body));
    assert.equal((await call("friend", `/media/${GEM}`)).status, 404);
  });

  it("\"this gem already exists\": told to the submitter only", async () => {
    const same = (who: string) => scanDuplicateGems(clientFor(), { name: "Quiet cove", city: "Da Nang", ...EXACT } as any, { viewerId: who } as any);
    for (const who of [FRIEND, STRANGER]) assert.ok(!/Quiet cove|10000000-0000-4000-a000-000000000100/.test(JSON.stringify(await same(who))), who);
    assert.match(JSON.stringify(await same(OWNER)), /Quiet cove/);
  });

  it("the trip's shared saved places: not by the circle, by the submitter yes, and nothing on an unread gem", async () => {
    const save = (who: string) => post(who, `/trips/${TRIP}/saved-places`, { placeId: GEM, placeName: "Quiet cove" });
    assert.equal((await save("friend")).status, 403);
    nothingWritten("trip_saved_places");
    world.unreadable.add("hidden_gems");
    refused503(await save("friend"));
    nothingWritten("trip_saved_places");
    world.unreadable.clear();
    for (const who of ["stranger", "reverse"]) assert.equal((await save(who)).status, 201, `${who}: a refusal would say that the id is a gem`);
    world.tables.trip_saved_places = [];
    world.unreadable.clear();
    assert.equal((await save("owner")).status, 201);
  });

  it("the Wall takes no copy of it, not even for the submitter", async () => {
    const copies = [{ id: "i1", source_id: GEM }];
    assert.deepEqual([...(await closedGemCopies(clientFor(), null, copies)).closed], ["i1"]);
  });

  /** What each door says of the gem to somebody in the circle; `open` is the same gem for everyone. */
  const PLACE = id(700);
  const viewer = { viewerId: FRIEND, viewerCountry: null, viewerAge: 30, followedCreatorIds: new Set<string>(), viewerTripIds: new Set<string>() };
  const OTHERS: Array<[string, () => Promise<unknown>]> = [
    ["the share page", async () => (await fetch(`${base}/gems/${GEM}`, { headers: { connection: "close" } })).text()],
    ["the gems a photo is tagged with", async () => (await resolveMediaEntities(clientFor(), viewer as any, { id: id(860), author_id: OWNER, canonical_place_id: PLACE, location_privacy_mode: "none", city: "Da Nang" } as any, Date.parse(NOW))).refs.filter((r: any) => r.kind === "gem")],
    ["the media view of gems", () => buildGemStateProjection(clientFor(), viewer as any, { city: "Da Nang" } as any, Date.parse(NOW))],
    ["the Compass feed", () => hydrateCompassItems(clientFor(), { userId: FRIEND, currentCity: "Da Nang", blockedUserIds: [], blockerUserIds: [], mutedUserIds: [] } as any)],
    ["the Compass prompt", () => getCompassGemContext(clientFor(), "Da Nang")],
    ["the Compass location context", async () => (await buildCompassContext(clientFor(), FRIEND)).hiddenGems],
    ["the Wall's live items", () => buildGemLiveCandidates(clientFor(), [{ placeId: PLACE, name: "Cove", city: "Da Nang" } as any], { now: new Date(NOW) })],
  ];
  for (const [door, ask] of OTHERS) {
    it(`${door}: not to the circle, and a gem for everyone as before`, async () => {
      const says = async (visibility: string) => {
        useWorld([gem({ visibility, canonical_place_id: PLACE, save_count: 30, visit_count: 30, crowd_level: "quiet" })], {
          feature_flags: [...FLAGS, "hidden_gems_compass_enabled"].map((flag) => ({ flag, enabled: true })),
          user_location_state: [{ user_id: FRIEND, current_city: "Da Nang", city: "Da Nang", current_country: "Vietnam", updated_at: NOW }],
          places: [{ id: PLACE, moderation_status: "visible", merged_into_place_id: null }], // a gem linked to a place that is not there is not offered
        });
        return JSON.stringify(await ask());
      };
      const told = (text: string) => text.includes("Quiet cove") || text.includes(GEM) && /hidden_gem|gemId|gem-/.test(text);
      assert.ok(told(await says("public")), `CONTROL: ${await says("public")}`);
      const closed = await says("circle_only");
      assert.ok(!told(closed), closed);
    });
  }

  it("another person's edit of the gem", async () => {
    assert.equal((await call("friend", `/hidden-gems/${GEM}`, { method: "PATCH", body: { name: "Mine" } })).status, 404);
    assert.equal(stored().name, "Quiet cove");
  });
});

// ── copies whose gem cannot be asked any more, or that do not say they are a gem ──

describe("copies of the gem outside its page", () => {
  const PLAN = id(900);
  const copy = (over: Row = {}): Row => ({
    id: id(810), trip_id: TRIP, title: "Quiet cove", category: "activity", status: "idea", source_type: "place", source_id: GEM, creator_id: FRIEND, added_by: FRIEND,
    location_name: "Quiet cove, Da Nang", lat: EXACT.lat, lng: EXACT.lng, location_is_private: false, privacy_scope: "crew", visibility: "members", removed_at: null, sort_order: 0, ...over,
  });
  const stop = (over: Row = {}): Row => ({
    id: id(910), route_plan_id: PLAN, title: "Quiet cove", source_type: "hidden_gem", source_id: GEM, order_index: 0, checkpoint_status: "pending",
    structured_location: { lat: EXACT.lat, lng: EXACT.lng, name: "Quiet cove" }, planned_arrival_time: null, planned_departure_time: null, ...over,
  });
  const route = (owner: string, stops: Row[], over: Row = {}): Record<string, Row[]> => ({
    route_plans: [{ id: PLAN, owner_user_id: owner, trip_id: TRIP, title: "Day", status: "active", travel_mode: "walk" }], route_stops: stops, route_legs: [], ...over,
  });
  const secret = (body: unknown) => ["Quiet cove", GEM, String(EXACT.lat)].some((x) => untimed(JSON.stringify(body)).includes(x));
  const named = async (who: string) => /Quiet cove/.test(JSON.stringify([(await call(who, `/trips/${TRIP}/plan`)).body, (await call(who, `/trips/${TRIP}/plan/map`)).body]));

  describe("changing a stop of a route", () => {
    const patch = (who: string) => call(who, `/route-plans/${PLAN}/stops/${id(910)}`, { method: "PATCH", body: { checkpointStatus: "arrived" } });

    it("answers with the stop as this person may see it: the crew outside the circle, and the route's owner once out of it", async () => {
      useWorld([gem()], route(OWNER, [stop()]));
      for (const [who, told] of [["stranger", false], ["reverse", false], ["friend", true], ["owner", true]] as const) {
        const answer = await patch(who);
        assert.equal(answer.status, 200, JSON.stringify(answer.body));
        assert.equal(answer.body.checkpointStatus, "arrived");
        assert.equal(secret(answer.body), told, `${who}: ${JSON.stringify(answer.body)}`);
        assert.equal(secret((await call(who, `/route-plans/${PLAN}`)).body), told, `${who}: the route says the same`);
      }
      useWorld([gem()], route(FRIEND, [stop()]));
      assert.equal(secret((await patch("friend")).body), true);
      leaveCircle();
      assert.equal(secret((await patch("friend")).body), false);
    });

    it("and not with a place of the plan that is private to somebody else", async () => {
      const own = copy({ source_type: "manual", source_id: null, creator_id: OWNER, location_is_private: true });
      useWorld([], { ...route(OWNER, [stop({ source_type: "plan_item", source_id: id(810) })]), trip_plan_items: [own] });
      assert.equal(secret((await patch("stranger")).body), false);
      assert.equal(secret((await patch("owner")).body), true);
    });

    it("the explanation of a route does not name a stop that is withheld", async () => {
      useWorld([gem()], route(OWNER, [stop()]));
      world.tables.route_plans![0]!.compass_explanation = "Past Quiet cove in the evening";
      assert.equal(secret((await call("stranger", `/route-plans/${PLAN}`)).body), false);
      assert.match(JSON.stringify((await call("friend", `/route-plans/${PLAN}`)).body), /in the evening/);
    });
  });

  it("a gem whose row is gone with its submitter's account: the copies stay closed", async () => {
    useWorld([], { trip_plan_items: [copy({ source_type: "hidden_gem" })], ...route(FRIEND, [stop()]) });
    assert.deepEqual([await named("friend"), await named("stranger"), await named("reverse")], [true, false, false], "the person who added it keeps their own note");
    assert.equal(secret((await call("stranger", `/route-plans/${PLAN}`)).body), false);
    assert.deepEqual([...(await closedGemCopies(clientFor(), null, [{ id: "x", source_id: GEM, source_type: "hidden_gem" }])).closed], ["x"], "a page for everybody");
    useWorld([], { wishlist_places: [[720, GEM, "hidden_gem"], [721, id(300), null]].map(([n, place_id, type]) => ({ id: id(n as number), user_id: FRIEND, place_id, list_id: "global", place_data: { name: type ? "Quiet cove" : "Dinner", type }, saved_at: NOW })) });
    const list = JSON.stringify((await call("friend", "/wishlist")).body);
    assert.ok(!list.includes("Quiet cove") && list.includes("Dinner"), list);
    useWorld([], { trip_plan_items: [copy({ source_id: id(300) })] });
    assert.equal(await named("stranger"), true, "an ordinary place has no gem's row either");
  });

  it("the map's \"Add to plan\" sends the gem as a place: it is stored as the gem's item, and only the circle reads it", async () => {
    const add = (who: string, over: Row = {}) => post(who, `/trips/${TRIP}/plan/items`, { title: "Quiet cove", category: "activity", sourceType: "place", sourceId: GEM, locationName: "Quiet cove", lat: EXACT.lat, lng: EXACT.lng, ...over });
    useWorld([gem()]);
    const answer = await add("friend");
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
    const [saved] = world.tables.trip_plan_items!;
    assert.deepEqual([saved!.source_type, saved!.source_id, saved!.location_is_private], ["hidden_gem", GEM, true]);
    assert.deepEqual(await Promise.all(["friend", "stranger", "reverse"].map(named)), [true, false, false]);
    assert.equal((await add("friend")).status, 409, "the same gem twice");
    assert.equal((await add("friend", { sourceId: `gem:${GEM}` })).status, 409, "with the id as Compass writes it");

    useWorld([gem()], { trip_plan_items: [copy({ source_type: "hidden_gem", creator_id: OWNER, location_is_private: true })] });
    assert.equal((await add("friend")).status, 201, "somebody else's private item is no reason to refuse");
    assert.equal(world.tables.trip_plan_items![1]!.source_type, "place");
    assert.equal(world.tables.trip_plan_items![1]!.location_is_private, true);

    useWorld([gem()]);
    world.unreadable.add("circle_memberships");
    refused503(await add("friend"));
    assert.deepEqual(world.tables.trip_plan_items ?? [], []);

    for (const over of [{ visibility: "public" }, { submitted_by: STRANGER }]) {
      useWorld([gem(over)]);
      assert.equal((await add("friend")).status, 201);
      assert.equal(world.tables.trip_plan_items![0]!.source_type, "place", "a public gem, and a gem they do not see, as sent");
    }
  });

  // Each of these is there for its submitter alone.
  const NOT_PUBLIC: Array<[string, Row]> = [
    ["private", { visibility: "private" }], ["waiting for review", { visibility: "public", status: "pending", moderation_status: "pending" }], ["taken down", { visibility: "public", status: "hidden" }],
    ["merged into another", { visibility: "public", status: "merged" }], ["withdrawn", { visibility: "circle_only", status: "hidden", moderation_status: "withdrawn" }], ["withdrawn, still active", { visibility: "public", moderation_status: "withdrawn" }],
    ["of a state nobody knows", { visibility: "public", status: null }],
  ];
  const ALL = ["owner", "friend", "stranger"];
  const savedPlace = (over: Row = {}): Row => ({ id: id(930), trip_id: TRIP, user_id: OWNER, place_id: GEM, place_name: "Quiet cove", place_type: "nature", lat: EXACT.lat, lng: EXACT.lng, notes: null, saved_at: NOW, ...over });

  for (const [state, over] of NOT_PUBLIC) {
    it(`a gem that is ${state}: its submitter adds it to the trip from the map, and the crew does not read its name`, async () => {
      useWorld([gem(over)]);
      const answer = await post("owner", `/trips/${TRIP}/plan/items`, { title: "Quiet cove", category: "activity", sourceType: "place", sourceId: GEM, locationName: "Quiet cove", lat: EXACT.lat, lng: EXACT.lng });
      assert.equal(answer.status, 201, JSON.stringify(answer.body));
      assert.deepEqual([answer.body.title, answer.body.sourceId], ["Quiet cove", GEM], "the submitter keeps their own item");
      const [stored] = world.tables.trip_plan_items!;
      assert.deepEqual([stored!.source_type, stored!.source_id, stored!.location_is_private], ["hidden_gem", GEM, true]);
      assert.deepEqual(await Promise.all(ALL.map(named)), [true, false, false]);

      for (const source_type of ["place", "hidden_gem"]) {
        useWorld([gem(over)], { trip_plan_items: [copy({ source_type, creator_id: OWNER })], ...route(OWNER, [stop({ source_type })]), trip_saved_places: [savedPlace()] });
        assert.deepEqual(await Promise.all(ALL.map(named)), [true, false, false], `stored before, as a ${source_type}, with its place open`);
        for (const who of ALL) {
          assert.equal(secret((await call(who, `/route-plans/${PLAN}`)).body), who === "owner", `the route: ${who}`);
          assert.equal(secret((await call(who, `/trips/${TRIP}/saved-places`)).body), who === "owner", `the saved places: ${who}`);
        }
      }
    });
  }

  it("the trip's saved places: what each reader tells this member, and what goes on to the whole crew names public gems only", async () => {
    const doors: Array<[string, (who: string) => Promise<unknown>]> = [
      ["the list", async (who) => { const a = await call(who, `/trips/${TRIP}/saved-places`); assert.equal(a.status, 200); return a.body; }],
      ["Compass", async (who) => { const a = await buildTripCompassSavedIdeasProjection(clientFor(), TRIP, TOKENS[who]!); assert.ok(a.ok); return a; }],
      ["the neighbourhood", async (who) => { const a = await post(who, `/trips/${TRIP}/location-check`, { lat: EXACT.lat, lng: EXACT.lng }); assert.equal(a.status, 200, JSON.stringify(a.body)); return a.body; }],
    ];
    for (const [door, ask] of doors) for (const [over, told] of [[{ visibility: "public" }, ALL], [{}, ["owner", "friend"]], [{ visibility: "private" }, ["owner"]], [{ status: "hidden" }, ["owner"]]] as const) {
      useWorld([gem(over)], { trip_saved_places: [savedPlace(), savedPlace({ id: id(931), place_id: id(300), place_name: "Dinner" })] });
      for (const who of ALL) {
        const text = JSON.stringify(await ask(who));
        assert.equal(text.includes("Quiet cove"), (told as readonly string[]).includes(who), `${door}, ${JSON.stringify(over)}, ${who}: ${text}`);
        assert.ok(text.includes("Dinner"), `${door}: an ordinary place stays`);
      }
    }
    const crew = async (over: Row) => { useWorld([gem(over)], { trip_saved_places: [savedPlace()] }); return (await readCrewPlaces(clientFor(), null, clientFor().from("trip_saved_places").select("place_id, user_id, place_name"))).data!.length; };
    assert.deepEqual([await crew({ visibility: "public" }), await crew({}), await crew({ visibility: "private" })], [1, 0, 0]);
  });

  it("the trip's saved places are not presented as read while the gems cannot be", async () => {
    useWorld([gem()], { trip_saved_places: [savedPlace()] });
    world.unreadable.add("hidden_gems");
    assert.ok((await call("owner", `/trips/${TRIP}/saved-places`)).status >= 500);
    assert.equal((await buildTripCompassSavedIdeasProjection(clientFor(), TRIP, OWNER)).ok, false);
  });

  it("every reader of the trip's saved places asks for the gems", () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), "..");
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts") && !/^(test|scripts)\//.test(f) && !f.endsWith(".test.ts"));
    /** They read ids, never a name: the duplicate checks and deletes of one's own row, one's own ids for a feed, a count. The last one names an idea of a proposal the crew already reads. */
    const IDS_ONLY = ["lib/discoveryCandidates/retrievals.ts", "lib/discoveryCandidates/viewerColdStart.ts", "routes/tripOffline.ts", "services/memory/memoryQualityMetrics.ts", "services/wall/LiveForYouService.ts", "domain/trips/services/ReviewedVenueHours.ts"];
    const bare = files.filter((f) => { const code = readFileSync(join(src, f), "utf8"); return /\.from\(\s*["']trip_saved_places["']\s*\)/.test(code) && !code.includes("readCrewPlaces("); });
    assert.deepEqual(bare.sort(), IDS_ONLY.sort());
  });

  describe("a copy keeps the mark of its gem, and stays closed when the row goes with the submitter's account", () => {
    const goneWithAccount = () => { world.tables.hidden_gems = []; };
    /** What the database fills in for an item stored without a scope. */
    const withDefaults = () => { for (const row of world.tables.trip_plan_items!) row.privacy_scope ??= "crew"; };

    it("an item sent as a place, for a public gem and for one the sender does not see; the app gets its id back as it sent it", async () => {
      for (const over of [{ visibility: "public" }, { visibility: "private" }]) {
        useWorld([gem(over)]);
        const add = () => post("friend", `/trips/${TRIP}/plan/items`, { title: "Quiet cove", category: "activity", sourceType: "place", sourceId: GEM, locationName: "Quiet cove" });
        const answer = await add();
        assert.deepEqual([answer.status, answer.body.sourceType, answer.body.sourceId, answer.body.locationIsPrivate], [201, "place", GEM, false], JSON.stringify(answer.body));
        assert.ok(!JSON.stringify([answer.body, (await call("friend", `/trips/${TRIP}/plan`)).body]).includes("hidden_gem"), "nothing says that it is a gem");
        assert.deepEqual([world.tables.trip_plan_items![0]!.source_type, world.tables.trip_plan_items![0]!.source_id], ["place", `hidden_gem:${GEM}`]);
        if (over.visibility === "public") assert.equal((await add()).status, 409, "the same place twice");
        withDefaults();
        if (over.visibility === "public") assert.deepEqual(await Promise.all(["friend", "stranger"].map(named)), [true, true], "CONTROL: open while the gem is public");
        goneWithAccount();
        assert.deepEqual(await Promise.all(["friend", "stranger"].map(named)), [true, false]);
      }
    });

    it("an item from before the mark is still found as a duplicate, and an ordinary place gets no mark", async () => {
      useWorld([gem({ visibility: "public" })], { trip_plan_items: [copy()] });
      assert.equal((await post("friend", `/trips/${TRIP}/plan/items`, { title: "Quiet cove", category: "activity", sourceType: "place", sourceId: GEM })).status, 409);
      assert.equal((await post("friend", `/trips/${TRIP}/plan/items`, { title: "Dinner", category: "activity", sourceType: "place", sourceId: id(300) })).status, 201);
      assert.equal(world.tables.trip_plan_items![1]!.source_id, id(300));
      withDefaults();
      goneWithAccount();
      assert.match(JSON.stringify((await call("stranger", `/trips/${TRIP}/plan`)).body), /Dinner/);
    });

    it("a saved place, online and offline", async () => {
      const list = async (who: string) => (await call(who, `/trips/${TRIP}/saved-places`)).body.savedPlaces as any[];
      const save = () => post("friend", `/trips/${TRIP}/saved-places`, { placeId: GEM, placeName: "Quiet cove", placeType: "nature" });
      useWorld([gem({ visibility: "public" })], { trips: [{ id: TRIP, owner_id: OWNER, status: "active", version: 3 }] });
      const answer = await save();
      assert.deepEqual([answer.status, answer.body.place_id, answer.body.place_type], [201, GEM, "nature"]);
      assert.equal(world.tables.trip_saved_places![0]!.place_id, `hidden_gem:${GEM}`);
      assert.equal((await save()).status, 409);
      assert.deepEqual((await list("stranger")).map((r) => r.place_id), [GEM]);
      const offline = (type: string, n: number) => post("friend", `/trips/${TRIP}/operations`, { operations: [{ operationId: id(950 + n), tripId: TRIP, type, idempotencyKey: `k${n}`, payload: { placeId: GEM, ...(type === "SAVE_IDEA" ? { placeName: "Quiet cove" } : {}) }, clientOccurredAt: new Date().toISOString(), expectedTripVersion: 3 }] });
      await offline("SAVE_IDEA", 1);
      assert.equal(world.tables.trip_saved_places!.length, 1, "in the set already");
      const undone = await offline("UNSAVE_IDEA", 2);
      assert.equal(undone.body.results[0].ok, true, JSON.stringify(undone.body)); assert.equal(undone.status, 200, JSON.stringify(undone.body));
      assert.equal(world.tables.trip_saved_places!.length, 0);
      await offline("SAVE_IDEA", 3);
      assert.equal(world.tables.trip_saved_places![0]!.place_id, `hidden_gem:${GEM}`);
      goneWithAccount();
      assert.deepEqual([(await list("friend")).length, (await list("stranger")).length], [1, 0]);
    });

    it("a stop of a route, whatever the app says it is", async () => {
      for (const sourceType of ["place", "manual", "discovery", undefined]) {
        useWorld([gem({ visibility: "public" })]);
        const answer = await post("friend", "/route-plans", { tripId: TRIP, title: "Day", stops: [{ title: "Quiet cove", lat: EXACT.lat, lng: EXACT.lng, ...(sourceType ? { sourceType } : {}), sourceId: GEM }, { title: "Dinner", lat: 16.05, lng: 108.2, sourceType: "place", sourceId: id(300) }] });
        assert.ok(answer.status < 300, JSON.stringify(answer.body));
        const stops = Object.fromEntries(world.tables.route_stops!.map((s) => [s.title, [s.source_type, s.source_id]]));
        assert.deepEqual(stops, { "Quiet cove": ["hidden_gem", GEM], Dinner: ["place", id(300)] }, String(sourceType));
      }
      useWorld([gem()]);
      world.unreadable.add("hidden_gems");
      refused503(await post("friend", "/route-plans", { title: "Day", stops: [{ title: "Quiet cove", lat: 1, lng: 1, sourceType: "place", sourceId: GEM }, { title: "Dinner", lat: 2, lng: 2 }] }));
      assert.deepEqual(world.tables.route_plans ?? [], []);
    });

    it("with what is not known of the item, one with the mark may be a gem's", () => {
      const access = { viewerId: STRANGER, status: "unread", grants: new Map(), closedGemItems: null } as any;
      assert.deepEqual([`hidden_gem:${GEM}`, GEM, "manual-1"].map((source_id) => gemItemClosedTo(access, { source_id } as any)), [true, true, false]);
    });
  });

  it("the submitter's own item stands beside somebody else's: it is stored as theirs, not as a place", async () => {
    useWorld([gem()], { trip_plan_items: [copy({ source_type: "hidden_gem", creator_id: FRIEND, location_is_private: true })] });
    assert.equal((await post("owner", `/trips/${TRIP}/plan/items`, { title: "Quiet cove", category: "activity", sourceType: "place", sourceId: GEM })).status, 201);
    assert.deepEqual([world.tables.trip_plan_items![1]!.source_type, world.tables.trip_plan_items![1]!.source_id], ["hidden_gem_by_submitter", GEM]);
  });

  it("an item stored as a \"place\" before is read by the gem's id: the crew outside the circle gets the slot", async () => {
    useWorld([gem()], { trip_plan_items: [copy()] });
    assert.deepEqual(await Promise.all(["friend", "owner", "stranger"].map(named)), [true, true, false]);
    leaveCircle();
    assert.equal(await named("friend"), false);
    useWorld([gem()], { trip_plan_items: [copy({ source_id: `gem:${GEM}`, creator_id: OWNER })] });
    assert.deepEqual(await Promise.all(["friend", "owner", "stranger"].map(named)), [true, true, false], "added from Compass by the submitter");
  });

  it("a gem saved from the map has no type, or only a category: the saved list knows it by its id", async () => {
    for (const place_data of [{ name: "Quiet cove", type: null }, { name: "Quiet cove", category: "hidden_gem" }, { name: "Quiet cove" }]) {
      useWorld([gem()], { wishlist_places: [{ id: id(720), user_id: FRIEND, place_id: GEM, list_id: "global", place_data, saved_at: NOW }, { id: id(721), user_id: FRIEND, place_id: id(300), list_id: "global", place_data: { name: "Dinner", category: "hidden_gem" }, saved_at: NOW }] });
      const list = async () => JSON.stringify((await call("friend", "/wishlist")).body);
      assert.match(await list(), /Quiet cove/);
      leaveCircle();
      const after = await list();
      assert.ok(!after.includes("Quiet cove") && after.includes("Dinner"), after);
    }
  });

  describe("the person's own route, for the map's forecast and for Compass", () => {
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    const own = () => route(FRIEND, [stop({ planned_arrival_time: at(30) }), stop({ id: id(911), title: "Dinner", source_type: "manual", source_id: null, planned_arrival_time: at(31), order_index: 1 })], { route_legs: [{ route_plan_id: PLAN, to_stop_id: id(910), duration_seconds: 7200 }] });

    it("the forecast leaves out a gem they may no longer see, and does not name the itinerary as read when that is unknown", async () => {
      const forecast = async () => { const a = await call("friend", `/map/projection/temporal?bbox=${BOX}&zoom=14&offsetMinutes=30&kinds=prediction`); assert.equal(a.status, 200, JSON.stringify(a.body)); return a.body; };
      useWorld([gem()], own());
      let body = await forecast();
      assert.match(JSON.stringify(body.objects), /Quiet cove/);
      leaveCircle();
      body = await forecast();
      assert.ok(!/Quiet cove/.test(JSON.stringify(body.objects)) && /Dinner/.test(JSON.stringify(body.objects)), JSON.stringify(body.objects));
      assert.ok(body.sources.includes("itinerary"));
      useWorld([gem()], own());
      world.unreadable.add("circle_memberships");
      body = await forecast();
      assert.ok(!/Quiet cove/.test(JSON.stringify(body)) && !body.sources.includes("itinerary"), JSON.stringify(body));
    });

    it("the Compass nudge does not name the gem, and none that could not be read; an ordinary stop yes", async () => {
      const nudge = async () => (await evaluateSenseSignals(clientFor(), FRIEND, { hourUtc: 12 })).candidates.find((c) => c.type === "leave_earlier")?.body ?? "";
      useWorld([gem()], own());
      assert.match(await nudge(), /Travel to your next stop takes/);
      world.unreadable.add("hidden_gems");
      assert.match(await nudge(), /Travel to your next stop takes/);
      useWorld([gem({ visibility: "public" })], own());
      assert.match(await nudge(), /Travel to Quiet cove takes/);
    });
  });

  it("a set saved offline: refused to the circle, and to nobody else, because a refusal would confirm the gem", async () => {
    const sync = async (who: string) => {
      useWorld([gem()], { trips: [{ id: TRIP, owner_id: OWNER, status: "active", version: 3 }] });
      const answer = await post(who, `/trips/${TRIP}/operations`, { operations: [{ operationId: id(950), tripId: TRIP, type: "SAVE_IDEA", idempotencyKey: "k1", payload: { placeId: GEM, placeName: "Quiet cove" }, clientOccurredAt: new Date().toISOString(), expectedTripVersion: 3 }] });
      return { answer, saved: (world.tables.trip_saved_places ?? []).length };
    };
    for (const [who, saved] of [["friend", 0], ["stranger", 1], ["owner", 1]] as const) {
      const got = await sync(who);
      assert.equal(got.saved, saved, `${who}: ${JSON.stringify(got.answer.body)}`);
    }
  });

  it("what is known of a plan's outcome does not name the gem to the crew outside the circle", async () => {
    useWorld([gem()], { trip_plan_items: [copy()], trip_outcomes: [{ id: id(960), trip_id: TRIP, stage_id: null, plan_id: id(810), outcome_type: "completed", occurred_at: NOW, evidence_json: { source: "closeout", plan_status: "done", title: "Quiet cove, Da Nang", question: "Did you go to Quiet cove?" } }] });
    const evidence = async (who: string) => (await call(who, `/trips/${TRIP}/structure`)).body.outcomes[0].evidence;
    assert.deepEqual(await evidence("stranger"), { source: "closeout", plan_status: "done" });
    assert.match(JSON.stringify(await evidence("friend")), /Quiet cove, Da Nang/);
  });

  it("a meeting point for the crew is never the gem, whoever asks", async () => {
    for (const who of [FRIEND, OWNER, STRANGER]) {
      useWorld([gem()], { trip_plan_items: [copy(), copy({ id: id(811), title: "Station", source_type: "manual", source_id: null })], feature_flags: [...FLAGS, "trip_operational_projections_enabled"].map((flag) => ({ flag, enabled: true })) });
      const found = await computeMeetingPoint(clientFor(), TRIP, who) as any;
      assert.equal(found.ok, true, JSON.stringify(found));
      const { recommended, alternatives } = found.result;
      assert.ok(!/Quiet cove/.test(JSON.stringify([recommended, alternatives, who === STRANGER ? found : null])), JSON.stringify(found.result));
      assert.deepEqual(found.result.refused.filter((c: Row) => c.name === "Quiet cove").map((c: Row) => c.refusals), who === STRANGER ? [] : [["PRIVATE_ANCHOR"]], "whoever sees the gem is told that it cannot be the meeting point");
      if (who === FRIEND) assert.match(JSON.stringify(found.candidates), /Station/);
    }
  });

  it("the memory suggested after a check-in names a gem for everybody only", async () => {
    const remembered = async (visibility: string) => {
      useWorld([gem({ visibility })], { feature_flags: [...FLAGS, "hidden_gems_passport_enabled", "passport_memories_enabled"].map((flag) => ({ flag, enabled: true })) });
      assert.ok((await post("friend", `/hidden-gems/${GEM}/verify-visit`, { latitude: EXACT.lat, longitude: EXACT.lng })).status < 300);
      for (let i = 0; i < 40 && !world.tables.passport_memories?.length; i += 1) await new Promise((r) => setTimeout(r, 10));
      const [memory] = world.tables.passport_memories ?? [];
      return [memory?.title, memory?.neighborhood, memory?.city];
    };
    assert.deepEqual(await remembered("public"), ["Hidden Gem: Quiet cove", "Son Tra", "Da Nang"]);
    assert.deepEqual(await remembered("circle_only"), ["Visited a hidden gem", null, "Da Nang"]);
  });

  it("the alert of a missed Safe Return names the traveller's own place, although a closed gem is in the same plan", async () => {
    const session = { id: id(970), userId: FRIEND, planItemId: id(811), tripId: TRIP, status: "missed", escalationLevel: 2, timerEndAt: NOW, trustedCircleEnabled: true } as any;
    const contact = { id: "c", sessionId: id(970), contactUserId: OWNER, contactName: "Ana", contactMethod: "in_app" } as any;
    for (const table of [null, "hidden_gems"]) {
      useWorld([gem({ submitted_by: STRANGER })], { trip_plan_items: [copy(), copy({ id: id(811), title: "Dinner", location_name: "Harbour grill", source_type: "manual", source_id: null })], safe_return_sessions: [{ id: id(970), status: "missed" }] });
      if (table) world.unreadable.add(table);
      await notifyTrustedCircle({ ...clientFor(), rpc: async () => ({ data: null, error: { code: "PGRST202", message: "no such function" } }) } as any, session, [contact]);
      assert.match(JSON.stringify(world.tables.notifications ?? []), /Harbour grill/, String(table));
    }
  });
});

describe("Share on the map and in search", () => {
  for (const [visibility, shared] of [["circle_only", false], ["public", true]] as const) {
    it(`${visibility}: ${shared ? "offered" : "not offered"}, to the circle and to the submitter`, async () => {
      useWorld([gem({ visibility })]);
      for (const who of ["friend", "owner"]) {
        const [object] = (await call(who, `/map/projection?kinds=hidden_gem&zoom=16&bbox=${BOX}`)).body.objects;
        const [result] = (await call(who, `/map/search?types=gem&lat=${EXACT.lat}&lng=${EXACT.lng}&radiusKm=20`)).body.results;
        const [listed] = (await call(who, `/hidden-gems/nearby?lat=${EXACT.lat}&lng=${EXACT.lng}&radiusKm=20`)).body.gems;
        assert.deepEqual([object.interaction.actions.includes("share"), result.actions.includes("share"), listed.canShare], [shared, shared, shared], who);
        assert.ok(object.interaction.actions.includes("save") && result.actions.includes("save"));
      }
    });
  }
});

describe("a page far down a list over many circles", () => {
  it("is complete at 980 and at 1000 rows, although one read gives 1000 at most", async () => {
    const owner = (n: number) => id(20_000 + n);
    const memberships = Array.from({ length: 51 }, (_, n) => inCircle(owner(n), FRIEND));
    // The rows of the first part alone go past 1000: its circles have nearly all of them.
    const gems = Array.from({ length: 1_200 }, (_, n) => gem({ id: id(30_000 + n), name: `Quiet cove ${String(n).padStart(4, "0")}`, submitted_by: owner(n % 100 === 0 ? 50 : n % 50), updated_at: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString(), created_at: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString() }));
    useWorld(gems, { circle_memberships: memberships });
    world.tables.profiles!.push(...memberships.map((m) => ({ id: m.user_id, account_status: "active", role: "user" })));
    const newest = gems.map((g) => g.id).reverse();
    const viewer = (await gemViewerFor(clientFor(), FRIEND))!;
    for (const offset of [0, 980, 1_000, 1_190]) {
      const listed = (await listGems(clientFor(), { viewer, limit: 40, offset })).map((g: any) => g.id);
      assert.deepEqual(listed, newest.slice(offset, offset + 40), `the list at ${offset}`);
    }
    for (const offset of [980, 1_000]) {
      const found = await dispatchSearch(clientFor(), "quiet", FRIEND, new Set(), new Set(), "hidden_gems", offset, 20, { circleGems: true } as any);
      assert.deepEqual(found.map((r) => r.id), newest.slice(offset, offset + 20), `search at ${offset}`);
    }
    assert.equal(viewer.circles.size, 51);
  });
});

// ── what the last check found ─────────────────────────────────────────────────
describe("the copy of a gem is judged by every reader of the plan", () => {
  const BOOKING = id(820);
  const TODAY = new Date().toISOString().slice(0, 10);
  const copy = (over: Row = {}): Row => ({
    id: id(810), trip_id: TRIP, title: "Quiet cove", category: "nature", status: "tentative", source_type: "hidden_gem", source_id: GEM, creator_id: FRIEND, added_by: FRIEND, notes: "bring water",
    location_name: "Quiet cove, Da Nang", lat: EXACT.lat, lng: EXACT.lng, location_is_private: false, privacy_scope: "crew", visibility: "members", removed_at: null, sort_order: 0, day_date: TODAY, starts_at: null, ends_at: null, ...over,
  });
  /** An ordinary place in the plan. Only the gems can tell that it is none. */
  const booking = (over: Row = {}): Row => copy({ id: BOOKING, title: "Hotel Sun", category: "accommodation", source_type: "place", source_id: id(300), location_name: "Hotel Sun", notes: "room 12", ...over });
  const operational = () => { world.tables.feature_flags!.push({ flag: "trip_operational_projections_enabled", enabled: true }); Object.assign(world.tables.trips![0]!, { version: 1 }); };
  const ask = (path: string, who = "friend") => call(who, `/trips/${TRIP}/${path}`);
  const told = (body: unknown) => ["Quiet cove", GEM, String(EXACT.lat)].some((x) => untimed(JSON.stringify(body)).includes(x));
  const item = (n: string) => world.tables.trip_plan_items!.find((r) => r.id === n)!;

  it("the trip map draws it for the submitter and the circle only, on no layer for anybody else", async () => {
    for (const over of [{}, { source_type: "place" }, { source_id: `gem:${GEM}` }, { category: "meeting_point" }, { location_is_private: true }]) {
      useWorld([gem()], { trip_plan_items: [copy(over)] });
      assert.equal(told((await ask("map-projection")).body), true, `the person who added it: ${JSON.stringify(over)}`);
      for (const who of ["stranger", "reverse"]) assert.equal(told((await ask("map-projection", who)).body), false, `${who} ${JSON.stringify(over)}`);
      leaveCircle();
      assert.equal(told((await ask("map-projection")).body), false, `once out of the circle: ${JSON.stringify(over)}`);
    }
  });

  describe("while the gems cannot be read, a plan that may hold one is not presented as read", () => {
    const REFUSED = ["plan", "plan/map", "timeline", "today", "pulse", "health", "route-chain", "telegraph-context", "structure", "feasibility", "memory-candidates", "passport-projection", "opportunities", "offline-bundle"];
    const LAYER: Record<string, (body: any) => unknown> = {
      "map-projection": (b) => [b.activePlans.status, b.meetupPoints.status], context: (b) => b.planItems.status, closeout: (b) => b.unread,
    };
    before(() => { process.env.TRIP_OFFLINE_BUNDLE_SECRET ??= "test-only-secret-of-a-test-file-0123456789"; });

    for (const path of [...REFUSED, ...Object.keys(LAYER)]) {
      it(`GET /trips/:id/${path}: "try again", not somebody's own hotel as "Private plan"`, async () => {
        useWorld([gem()], { trip_plan_items: [booking()] }); operational();
        const before = await ask(path);
        assert.equal(before.status, 200, `CONTROL: ${JSON.stringify(before.body)}`);
        assert.doesNotMatch(JSON.stringify(before.body), /Private plan/);
        world.unreadable.add("hidden_gems");
        const answer = await ask(path);
        assert.doesNotMatch(JSON.stringify(answer.body), /Private plan|Hotel Sun/);
        if (REFUSED.includes(path)) return refused503(answer);
        assert.equal(answer.status, 200);
        assert.match(JSON.stringify(LAYER[path]!(answer.body)), /unread|trip_plan_items/);
      });
    }

    it("a plan of items that cannot be a gem's is answered as before", async () => {
      useWorld([], { trip_plan_items: [booking({ source_type: "manual", source_id: null })] }); operational();
      world.unreadable.add("hidden_gems");
      for (const path of REFUSED.filter((p) => p !== "plan/map")) assert.equal((await ask(path)).status, 200, path);
      assert.equal((await ask("plan")).body.items[0].title, "Hotel Sun");
    });

    it("the search of plans does not say that there is no such plan", async () => {
      useWorld([gem()], { trip_plan_items: [booking({ creator_id: OWNER })] });
      const search = () => call("owner", "/discovery/search?q=hotel&type=plans");
      assert.match(JSON.stringify((await search()).body.results), /Hotel Sun/, "CONTROL");
      world.unreadable.add("hidden_gems");
      const { body } = await search();
      assert.deepEqual([body.results, body.refusal?.coverage], [[], "nothing"], JSON.stringify(body));
    });

    it("nor are the places of a trip called none", async () => {
      useWorld([gem()], { trip_plan_items: [booking()] });
      assert.deepEqual([...(await viewerTripPlaceIds(clientFor(), FRIEND, [id(300)]))!], [id(300)], "CONTROL");
      world.unreadable.add("hidden_gems");
      assert.equal(await viewerTripPlaceIds(clientFor(), FRIEND, [id(300)]), null);
    });

    it("nor is a route: neither its stops nor what became of them is called somebody's private plan", async () => {
      const PLAN = id(900);
      useWorld([], {
        route_plans: [{ id: PLAN, owner_user_id: FRIEND, trip_id: TRIP, title: "Day", status: "active", travel_mode: "walk" }], route_legs: [],
        route_stops: [{ id: id(910), route_plan_id: PLAN, title: "Hotel Sun", source_type: "place", source_id: id(300), order_index: 0, checkpoint_status: "pending", structured_location: { lat: 16, lng: 108 } }],
      });
      assert.match(JSON.stringify((await call("friend", `/route-plans/${PLAN}`)).body), /Hotel Sun/);
      world.unreadable.add("hidden_gems");
      const answer = await call("friend", `/route-plans/${PLAN}`);
      assert.ok(answer.status >= 500, JSON.stringify(answer.body));
      assert.doesNotMatch(JSON.stringify(answer.body), /Private plan/);
    });

    it("nor is a route answered as if the person had no hotel", async () => {
      const PLAN = id(900);
      const route = () => call("friend", `/route-plans/${PLAN}`);
      useWorld([gem()], { trip_plan_items: [booking()], route_plans: [{ id: PLAN, owner_user_id: FRIEND, trip_id: TRIP, title: "Day", status: "active", travel_mode: "walk" }], route_legs: [],
        route_stops: [{ id: id(910), route_plan_id: PLAN, title: "Bridge", source_type: "custom", source_id: null, order_index: 0, checkpoint_status: "pending", structured_location: { lat: 16, lng: 108 } }] });
      assert.equal((await route()).body.plan.tripAccommodationLocation?.label, "Hotel Sun", "CONTROL");
      world.unreadable.add("hidden_gems");
      const answer = await route();
      assert.ok(answer.status >= 500, JSON.stringify(answer.body));
    });

    it("Compass finds no trouble in it, stores no proposal and gives no nudge", async () => {
      const at = (h: number) => `${TODAY}T${String(h).padStart(2, "0")}:00:00.000Z`;
      const setUp = () => {
        useWorld([gem()], { trip_plan_items: [booking({ starts_at: at(9), ends_at: at(11) }), booking({ id: id(821), title: "Museum", location_name: "Museum", source_id: id(301), starts_at: at(10), ends_at: at(12) })], trip_autopilot_proposals: [] });
        Object.assign(world.tables.trips![0]!, { destination_city: null, timezone: "UTC", start_date: TODAY, end_date: TODAY, version: 1 });
      };
      setUp();
      const read = await fetchPlanItems(clientFor(), TRIP, FRIEND);
      assert.deepEqual(read.status === "ok" && read.items.map((i) => i.title).sort(), ["Hotel Sun", "Museum"], "CONTROL");
      assert.ok((await runAutopilotCheck(clientFor(), TRIP, FRIEND)).issues.length > 0, "CONTROL: the two overlap");
      assert.ok(world.tables.trip_autopilot_proposals!.length > 0, "CONTROL");
      const sensed = () => evaluateSenseSignals(clientFor(), FRIEND, { hourUtc: 13, nowMs: Date.parse(at(13)) });
      const free = await sensed();
      assert.deepEqual([free.failedSources, free.candidates.map((c) => c.type)], [[], ["free_time_block"]], "CONTROL");
      setUp();
      world.unreadable.add("hidden_gems");
      const check = await runAutopilotCheck(clientFor(), TRIP, FRIEND);
      assert.deepEqual([check.issues, check.proposalsCreated, check.unreadSources.includes("trip_plan_items")], [[], [], true]);
      assert.deepEqual(world.tables.trip_autopilot_proposals, [], "nothing is stored");
      const heartbeat = await computeHeartbeat(clientFor(), TRIP, FRIEND);
      assert.deepEqual([heartbeat.status, heartbeat.itemCounts, heartbeat.nextItem, heartbeat.unreadSources.includes("trip_plan_items")], ["unknown", null, null, true]);
      const sense = await sensed();
      assert.deepEqual([sense.failedSources, sense.candidates], [["free_time_block"], []]);
      assert.doesNotMatch(JSON.stringify([check, heartbeat, sense, world.tables.notifications ?? []]), /Private plan/);
    });

    it("Compass answers a question about the plan, one day of it and the live day with \"not read\"", async () => {
      const readers: Record<string, () => Promise<unknown>> = {
        plan: () => buildTripCompassPlanProjection(clientFor(), TRIP, FRIEND), day: () => buildTripCompassDayPlanProjection(clientFor(), TRIP, FRIEND, TODAY),
        live: () => buildLiveRollingContext(clientFor(), FRIEND, null, Date.parse(`${TODAY}T10:00:00.000Z`)), trip: () => toolGetCurrentTrip(clientFor(), FRIEND, TRIP),
      };
      for (const [name, read] of Object.entries(readers)) {
        useWorld([gem()], { trip_plan_items: [booking({ starts_at: `${TODAY}T09:00:00.000Z`, ends_at: `${TODAY}T11:00:00.000Z` })] }); operational();
        Object.assign(world.tables.trips![0]!, { timezone: "UTC", start_date: TODAY, end_date: TODAY });
        assert.match(JSON.stringify(await read()), /Hotel Sun/, `CONTROL: ${name}`);
        world.unreadable.add("hidden_gems");
        const answer = JSON.stringify(await read());
        assert.doesNotMatch(answer, /Private plan|Hotel Sun/, name);
        assert.match(answer, /unavailable|"planUnread":true|could not/i, `${name}: ${answer}`);
      }
    });

    it("the tools of Compass say that the plan could not be checked, and simulate nothing over it", async () => {
      const tools: Record<string, () => Promise<any>> = {
        planItems: () => toolGetCurrentTrip(clientFor(), FRIEND, TRIP), chain: () => toolGetRouteChain(clientFor(), FRIEND, { tripId: TRIP, day: TODAY }),
        simulation: () => toolSimulatePlan(clientFor(), FRIEND, { tripId: TRIP, kind: "add_plan", title: "Lunch", startsAt: `${TODAY}T02:30:00.000Z`, endsAt: `${TODAY}T03:30:00.000Z` }),
        replan: () => toolReplanDay(clientFor(), FRIEND, { tripId: TRIP, day: TODAY }),
      };
      for (const [key, ask] of Object.entries(tools)) {
        const setUp = () => { useWorld([gem()], { trip_plan_items: [booking({ starts_at: `${TODAY}T09:00:00.000Z`, ends_at: `${TODAY}T10:00:00.000Z` })] }); operational(); Object.assign(world.tables.trips![0]!, { start_date: TODAY, end_date: TODAY }); };
        setUp();
        assert.match(JSON.stringify((await ask())[key]), key === "simulation" ? /overlap/i : /Hotel Sun/, `CONTROL: ${key}`);
        setUp();
        world.unreadable.add("hidden_gems");
        const answer = await ask();
        assert.ok(answer[key] === null || answer[key].length === 0, `${key}: ${JSON.stringify(answer)}`);
        assert.match(String(answer.info), /could not be (read|checked)|unavailable/i, `${key}: ${JSON.stringify(answer)}`);
      }
    });

    it("whether a new place fits the trip is said not to be complete", async () => {
      useWorld([gem()], { trip_plan_items: [booking()] });
      const fit = async () => { const a = await post("friend", `/trips/${TRIP}/location-check`, { lat: 16, lng: 108, name: "Hotel" }); assert.equal(a.status, 200, JSON.stringify(a.body)); return a.body; };
      assert.equal((await fit()).incomplete, undefined, "CONTROL");
      world.unreadable.add("hidden_gems");
      const answer = await fit();
      assert.deepEqual([answer.incomplete, /could not be read/.test(answer.info)], [true, true], JSON.stringify(answer));
    });
  });

  describe("an app that saves every field sends back the slot it was shown", () => {
    const patch = (who: string, body: Row) => call(who, `/trips/${TRIP}/plan/items/${id(810)}`, { method: "PATCH", body });
    /** The whole form of the installed app, filled from what the plan answers. */
    const form = async (who: string, over: Row = {}) => {
      const shown = (await ask("plan", who)).body.items[0];
      return { title: shown.title, category: shown.category, dayDate: shown.dayDate, startsAt: null, locationName: shown.locationName, status: shown.status, lockType: "flexible", notes: shown.notes, ...over };
    };
    const kept = () => { const r = item(id(810)); return [r.title, r.category, r.location_name, r.lat, r.notes]; };
    const STORED = ["Quiet cove", "nature", "Quiet cove, Da Nang", EXACT.lat, "bring water"];

    it("what is stored stays, for the person who added it and for the trip's owner; what they changed is saved, unless it is somebody else's private plan", async () => {
      for (const who of ["friend", "stranger"]) for (const private_ of [false, true]) {
        useWorld([gem({ submitted_by: REVERSE })], { trip_plan_items: [copy({ location_is_private: private_ })], trips: [{ id: TRIP, owner_id: STRANGER, status: "active", destination_city: "Da Nang", plan_edit_permission: "all_members" }] });
        for (const m of world.tables.trip_members!) m.role = m.user_id === STRANGER ? "owner" : "member"; // the owner may edit everybody's items
        assert.equal((await form(who)).title, "Private plan");
        const answer = await patch(who, await form(who, { status: "confirmed", lat: null, lng: null }));
        const theirs = who === "stranger" && private_; assert.equal(answer.status, theirs ? 403 : 200, `${who}: ${JSON.stringify(answer.body)}`);
        assert.deepEqual([kept(), item(id(810)).status], [STORED, theirs ? copy().status : "confirmed"], who);
        assert.equal(told(answer.body), false, JSON.stringify(answer.body));
        if (!theirs) assert.equal(answer.body.title, "Private plan");
      }
    });

    it("a title or a place of their own is a change; so is a note that its writer deletes", async () => {
      useWorld([gem()], { trip_plan_items: [copy()] });
      leaveCircle();
      assert.equal((await patch("friend", await form("friend", { title: "Swim", locationName: "The beach", notes: null }))).status, 200);
      assert.deepEqual(kept(), ["Swim", "nature", "The beach", EXACT.lat, null]);
      useWorld([gem()], { trip_plan_items: [copy()] });
      assert.equal((await patch("friend", { title: "Private plan", notes: null })).status, 200, "CONTROL: in the circle it is what they typed");
      assert.deepEqual([kept()[0], kept()[4]], ["Private plan", null]);
    });

    it("only the slot sent back: nothing is written", async () => {
      useWorld([gem()], { trip_plan_items: [copy({ updated_at: NOW })] });
      leaveCircle();
      const answer = await patch("friend", { title: "Private plan", locationName: "" });
      assert.deepEqual([answer.status, answer.body.title, kept(), item(id(810)).updated_at], [200, "Private plan", STORED, NOW]);
    });

    it("choosing other people for a plan answers with the slot too", async () => {
      const chosen = () => useWorld([gem()], { trip_plan_items: [copy({ privacy_scope: "selected_participants" })], trip_plan_item_audience: [] });
      chosen();
      const before = await patch("friend", { selectedMemberIds: [STRANGER] });
      assert.deepEqual([before.status, before.body.title, before.body.selectedMemberIds], [200, "Quiet cove", [STRANGER]], `CONTROL: ${JSON.stringify(before.body)}`);
      chosen();
      leaveCircle();
      const answer = await patch("friend", { selectedMemberIds: [STRANGER] });
      assert.deepEqual([answer.status, answer.body.title, answer.body.notes, told(answer.body), answer.body.selectedMemberIds], [200, "Private plan", "bring water", false, [STRANGER]]);
    });

    it("while the gems cannot be read nothing is saved at all", async () => {
      useWorld([gem()], { trip_plan_items: [copy(), booking()] });
      world.unreadable.add("hidden_gems");
      for (const n of [id(810), BOOKING]) {
        const was = { ...item(n) };
        refused503(await call("friend", `/trips/${TRIP}/plan/items/${n}`, { method: "PATCH", body: { title: "Private plan", notes: null, status: "confirmed" } }));
        assert.deepEqual(item(n), was);
      }
    });

    it("the slot sent back after the gem has opened again takes nothing away", async () => {
      for (const over of [{}, { location_name: undefined }]) {
        useWorld([gem()], { trip_plan_items: [copy(over)] });
        const at = kept();
        leaveCircle();
        const held = await form("friend", { status: "confirmed", lat: null, lng: null });
        assert.equal(held.title, "Private plan", "CONTROL");
        world.tables.circle_memberships!.push(inCircle(OWNER, FRIEND));
        const answer = await patch("friend", held);
        assert.deepEqual([answer.status, answer.body.title, answer.body.status], [200, "Quiet cove", "confirmed"], JSON.stringify(answer.body));
        assert.deepEqual([kept(), item(id(810)).status], [at, "confirmed"]);
      }
    });

    it("nor does what was shown while nothing could be checked; a new title beside it is a change", async () => {
      useWorld([gem()], { trip_plan_items: [booking({ id: id(810) })] });
      const at = kept();
      world.unreadable.add("hidden_gems");
      const shown = (await patch("friend", { status: "confirmed" })).body;
      world.unreadable.clear();
      const held = { title: shown.title, category: shown.category, locationName: shown.locationName, status: "tentative", notes: shown.notes };
      assert.equal((await patch("friend", held)).status, 200);
      assert.deepEqual([kept(), item(id(810)).status], [at, "tentative"]);
      assert.equal((await patch("friend", { ...held, title: "Hotel Moon", locationName: "Hotel Moon", notes: "room 3" })).status, 200);
      assert.deepEqual([kept()[0], kept()[2], kept()[4]], ["Hotel Moon", "Hotel Moon", "room 3"]);
    });
  });

  it("while the gems cannot be read a change of status, order or lock is saved, and the answer names nothing", async () => {
    for (const [who, over] of [["friend", {}], ["stranger", {}], ["owner", { source_type: "place" }]] as const) for (const make of [copy, booking]) {
      for (const [body, column, value] of [[{ status: "confirmed" }, "status", "confirmed"], [{ sortOrder: 4 }, "sort_order", 4], [{ lockType: "fixed" }, "lock_type", "fixed"]] as const) {
        useWorld([gem()], { trip_plan_items: [make(over)] });
        world.tables.trips![0]!.owner_id = who === "stranger" ? STRANGER : OWNER;
        for (const m of world.tables.trip_members!) m.role = m.user_id === world.tables.trips![0]!.owner_id ? "owner" : "member";
        const n = make().id;
        world.unreadable.add("hidden_gems");
        const answer = await call(who, `/trips/${TRIP}/plan/items/${n}`, { method: "PATCH", body });
        assert.equal(answer.status, 200, `${who} ${column}: ${JSON.stringify(answer.body)}`);
        assert.equal(item(n)[column], value);
        assert.deepEqual([item(n).title, item(n).notes], [make().title, make().notes]);
        assert.deepEqual([answer.body.id, answer.body.incomplete], [n, true]);
        assert.doesNotMatch(JSON.stringify(answer.body), /Private plan|Hotel Sun|Quiet cove/);
        assert.equal(answer.body.notes, who === "friend" ? make().notes : null, "a note is its writer's own");
      }
    }
  });

  it("what is refused then does not speak of hidden gems: it may be somebody's own hotel", async () => {
    useWorld([gem()], { trip_plan_items: [booking()] });
    world.unreadable.add("hidden_gems");
    for (const answer of [await call("friend", `/trips/${TRIP}/plan/items/${BOOKING}`, { method: "PATCH", body: { title: "Hotel Moon" } }), await ask("plan")]) {
      refused503(answer);
      assert.doesNotMatch(answer.body.message, /gem/i);
    }
    assert.equal(item(BOOKING).title, "Hotel Sun");
  });

  describe("a copy made by the server itself closes with its gem", () => {
    const SAVED = id(830);
    const saved = (over: Row = {}): Row => ({ id: SAVED, trip_id: TRIP, user_id: OWNER, place_id: GEM, place_name: "Quiet cove", place_type: "nature", lat: EXACT.lat, lng: EXACT.lng, ...over });
    const titles = async () => { const a = await ask("plan"); assert.equal(a.status, 200, JSON.stringify(a.body)); return a.body.items.map((i: any) => i.title); };
    const close = (over: Row = {}) => { Object.assign(stored(), { visibility: "private", ...over }); };
    const open = gem({ visibility: "public" });

    it("an accepted opportunity, by the gem's id or by the saved place it was made from", async () => {
      for (const source_id of [`hidden_gem:${GEM}`, `fw:A:B:${SAVED}`]) for (const closing of [{ visibility: "private" }, { status: "hidden", visibility: "public" }, { status: "pending", visibility: "public" }]) {
        useWorld([{ ...open }], { trip_plan_items: [copy({ source_type: "opportunity", source_id })], trip_saved_places: [saved()] });
        assert.deepEqual(await titles(), ["Quiet cove"], "CONTROL");
        close(closing);
        assert.deepEqual(await titles(), ["Private plan"], `${source_id} ${JSON.stringify(closing)}`);
      }
      useWorld([], { trip_plan_items: [copy({ title: "Harbour", source_type: "opportunity", source_id: `fw:A:B:${SAVED}` })], trip_saved_places: [saved({ place_id: id(300) })] });
      assert.deepEqual(await titles(), ["Harbour"], "an ordinary place stays");
      world.unreadable.add("trip_saved_places");
      refused503(await ask("plan"));
    });

    it("the gem accepted for a second time closes too, once the idea has left the list; an ordinary place stays open", async () => {
      const second = opportunityCopyId(`fw:C:D:${SAVED}`, `hidden_gem:${GEM}`), plain = opportunityCopyId(`fw:C:D:${SAVED}`, null);
      useWorld([{ ...open }], { trip_saved_places: [], trip_plan_items: [
        copy({ source_type: "opportunity", source_id: opportunityCopyId(`fw:A:B:${SAVED}`, `gem:${GEM}`) }), copy({ id: id(811), source_type: "opportunity", source_id: second }),
        copy({ id: id(812), title: "Harbour", source_type: "opportunity", source_id: plain }),
      ] });
      const shown = async (who: string) => (await ask("plan", who)).body.items.map((i: any) => i.title);
      assert.deepEqual((await ask("plan")).body.items.map((i: any) => i.sourceId), [`fw:A:B:${SAVED}`, `fw:C:D:${SAVED}`, `fw:C:D:${SAVED}`], "the app gets the opportunity's own id");
      assert.deepEqual(await shown("reverse"), ["Quiet cove", "Quiet cove", "Harbour"], "CONTROL");
      close();
      for (const who of ["friend", "reverse", "stranger"]) assert.deepEqual(await shown(who), ["Private plan", "Private plan", "Harbour"], who);
      world.tables.hidden_gems = [];
      assert.deepEqual(await shown("reverse"), ["Private plan", "Private plan", "Harbour"], "the gem's row is gone");
      world.unreadable.add("trip_saved_places");
      assert.deepEqual(await shown("reverse"), ["Private plan", "Private plan", "Harbour"], "the list is not needed");
    });

    it("an older one whose saved place is gone is read by nobody but the person who added it", async () => {
      useWorld([{ ...open }], { trip_plan_items: [copy({ source_type: "opportunity", source_id: `fw:C:D:${SAVED}` }), booking({ source_id: `import:${SAVED}` })], trip_saved_places: [saved()] });
      assert.deepEqual((await ask("plan", "reverse")).body.items.map((i: any) => i.title), ["Quiet cove", "Hotel Sun"], "CONTROL");
      world.tables.trip_saved_places = [];
      for (const who of ["owner", "reverse", "stranger"]) assert.deepEqual((await ask("plan", who)).body.items.map((i: any) => i.title), ["Private plan", "Hotel Sun"], who);
      assert.deepEqual(await titles(), ["Quiet cove", "Hotel Sun"], "who added it");
    });

    it("a replan never offers a gem as the place to add: the item made from it would have no source", async () => {
      const places = [{ placeId: GEM, n: 1 }, { placeId: `gem:${GEM}`, n: 2 }, { placeId: id(300), n: 3 }, { placeId: null, n: 4 }];
      useWorld([{ ...open }]);
      assert.deepEqual((await withoutGems(clientFor(), places))?.map((p) => p.n), [3, 4]);
      world.unreadable.add("hidden_gems");
      assert.equal(await withoutGems(clientFor(), places), null);
      const service = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../domain/trips/services/TripReplanService.ts"), "utf8");
      assert.match(service, /opportunities = await withoutGems\(sc, .*w\.executable/, "computeReplan asks (no window is certified yet, so the route itself never adds a place)");
    });

    it("a hand-written item needs no proposals and no events: every reader answers while they cannot be read", async () => {
      process.env.TRIP_OFFLINE_BUNDLE_SECRET ??= "test-only-secret-of-a-test-file-0123456789";
      for (const path of ["plan", "timeline", "today", "pulse", "health", "route-chain", "telegraph-context", "structure", "feasibility", "offline-bundle"]) {
        useWorld([], { trip_plan_items: [booking({ source_type: "manual", source_id: null }), booking({ id: id(821), title: "Dinner", source_type: "manual", source_id: null, location_name: null })] }); operational();
        world.unreadable = new Set(["trip_proposals", "trip_events"]);
        const answer = await ask(path);
        assert.equal(answer.status, 200, `${path}: ${JSON.stringify(answer.body)}`);
        assert.doesNotMatch(JSON.stringify(answer.body), /Private plan|Plan not loaded/, path);
      }
    });
  });

  describe("the alert of a missed Safe Return whose plan cannot be decided", () => {
    const client = () => ({ ...clientFor(), rpc: async () => ({ data: null, error: { code: "PGRST202", message: "no such function" } }) }) as any;
    const contact = { id: "c", sessionId: id(970), contactUserId: OWNER, contactName: "Ana", contactMethod: "in_app" } as any;
    const UNCHECKED = /they had a plan, but we could not check its place/;
    const alerted = async (plan: Row | null, prepare: () => void, db = client) => {
      useWorld([gem()], { trip_plan_items: plan ? [plan] : [], safe_return_sessions: [{ id: id(970), status: "missed" }], discovery_places: [], meetups: [], events: [], notifications: [] });
      prepare();
      const session = { id: id(970), userId: FRIEND, planItemId: plan ? plan.id : null, tripId: TRIP, status: "missed", escalationLevel: 2, timerEndAt: NOW, trustedCircleEnabled: true } as any;
      const began = Date.now();
      const outcome = await notifyTrustedCircle(db(), session, [contact]);
      assert.equal(outcome.delivered, 1, JSON.stringify(outcome));
      return { text: JSON.stringify(world.tables.notifications), ms: Date.now() - began };
    };

    it("goes out and says so, unlike the alert of a session without a plan", async () => {
      const plain = await alerted(null, () => {});
      assert.doesNotMatch(plain.text, UNCHECKED);
      for (const table of ["hidden_gems", "trip_plan_items"]) {
        const { text, ms } = await alerted(booking(), () => { world.unreadable.add(table); });
        assert.match(text, UNCHECKED, table);
        assert.doesNotMatch(text, /Hotel Sun/);
        assert.ok(ms < 5_000, `${table}: ${ms} ms`);
      }
    });

    it("names the traveller's own ordinary place without the gems, and their own gem when it can be read", async () => {
      for (const table of ["places", "discovery_places", "meetups", "events", "trip_reservations"]) {
        const known = await alerted(booking(), () => { world.tables[table] = [{ id: id(300) }]; world.unreadable.add("hidden_gems"); });
        assert.match(known.text, /around Hotel Sun/, table);
      }
      const byHand = await alerted(booking({ source_type: "manual", source_id: null }), () => { for (const table of ["hidden_gems", "trip_proposals", "trip_events"]) world.unreadable.add(table); });
      assert.match(byHand.text, /around Hotel Sun/, "written by hand");
      const submitted = (creator_id: string) => alerted(copy({ creator_id, source_type: "hidden_gem_by_submitter" }), () => { world.unreadable.add("hidden_gems"); });
      assert.match((await submitted(FRIEND)).text, /around Quiet cove, Da Nang/, "the item itself says that it is their own gem");
      assert.match((await submitted(OWNER)).text, UNCHECKED, "somebody else's is not theirs to name");
      const ownGem = await alerted(copy({ creator_id: FRIEND }), () => { stored().submitted_by = FRIEND; });
      assert.match(ownGem.text, /around Quiet cove, Da Nang/);
    });

    it("reads again after a short time, and names the place when it can", async () => {
      const { text } = await alerted(booking(), () => { world.unreadable.add("hidden_gems"); setTimeout(() => world.unreadable.clear(), 100); });
      assert.match(text, /around Hotel Sun/);
    });

    it("does not wait for a read that hangs", async () => {
      const hanging: any = new Proxy({}, { get: (_t, key) => (key === "then" ? () => {} : key === "maybeSingle" ? () => new Promise(() => {}) : () => hanging) });
      const { text, ms } = await alerted(booking(), () => {}, () => { const c = client(); return { ...c, from: (table: string) => (table === "trip_plan_items" ? hanging : c.from(table)) }; });
      assert.match(text, UNCHECKED);
      assert.ok(ms < 5_000, `${ms} ms`);
    });

    it("an item without a place has nothing to check: no wait, and no word about a place", async () => {
      const { text, ms } = await alerted(booking({ location_name: null }), () => { world.unreadable.add("hidden_gems"); });
      assert.doesNotMatch(text, UNCHECKED);
      assert.ok(ms < 900, `${ms} ms`);
    });

    it("while the blocks cannot be read it goes out without place and city, says that there was a plan, and leaves a mark", async () => {
      const city = () => { world.tables.user_location_state = [{ user_id: FRIEND, city: "Da Nang", country: "Vietnam" }]; };
      const named = await alerted(booking({ source_type: "manual", source_id: null }), city);
      assert.match(named.text, /around Hotel Sun in Da Nang, Vietnam/, "CONTROL");
      for (const table of [[], ["hidden_gems"]]) {
        const { text, ms } = await alerted(booking(), () => { city(); for (const t of ["blocks", ...table]) world.unreadable.add(t); });
        assert.match(text, /in an unknown area \(they had a plan, but we could not check its place\)/);
        assert.doesNotMatch(text, /Hotel Sun|Da Nang/);
        assert.ok(ms < 5_000, `${ms} ms`);
        assert.equal(world.tables.safe_return_events!.find((e) => e.event_type === "trusted_circle_notified")?.metadata.blocksUnread, true);
      }
      assert.doesNotMatch((await alerted(null, () => { world.unreadable.add("blocks"); })).text, UNCHECKED, "there was no plan");
      const hanging: any = new Proxy({}, { get: (_t, key) => (key === "then" ? () => {} : () => hanging) });
      const held = await alerted(booking(), () => {}, () => { const c = client(); return { ...c, from: (table: string) => (table === "blocks" ? hanging : c.from(table)) }; });
      assert.match(held.text, UNCHECKED);
      assert.ok(held.ms < 5_000, `${held.ms} ms`);
    });

    it("the blocks are read again after a short time; a contact who is blocked still gets neither", async () => {
      const again = await alerted(booking(), () => { world.unreadable.add("blocks"); setTimeout(() => world.unreadable.clear(), 100); });
      assert.match(again.text, /around Hotel Sun/);
      const blocked = await alerted(booking(), () => { world.unreadable.add("blocks"); world.tables.blocks = [{ id: id(960), blocker_id: OWNER, blocked_id: FRIEND, created_at: NOW }]; setTimeout(() => world.unreadable.clear(), 100); });
      assert.doesNotMatch(blocked.text, /Hotel Sun|they had a plan/);
      assert.match(blocked.text, /an unknown area/);
    });

    it("no session waits for another, new or resumed; each keeps the order of its own alerts, and nobody gets one twice", async () => {
      const N = 10, sessions = Array.from({ length: N }, (_, n) => n), sid = (n: number) => id(2000 + n), missed_at = NOW;
      for (const resumed of [false, true]) {
        const person = (n: number) => id(2100 + n);
        useWorld([gem()], {
          feature_flags: ["safe_return_enabled", "safe_return_trusted_circle_alerts_enabled"].map((flag) => ({ flag, enabled: true })), notifications: [],
          trip_plan_items: sessions.map((n) => booking({ id: id(2200 + n), creator_id: person(n) })),
          safe_return_sessions: sessions.map((n) => ({ id: sid(n), user_id: person(n), trip_id: TRIP, plan_item_id: id(2200 + n), status: resumed ? "missed" : "active", escalation_level: 2, trusted_circle_enabled: true, timer_end_at: NOW, last_prompt_at: resumed ? missed_at : null })),
          safe_return_contacts: sessions.map((n) => ({ id: id(2300 + n), session_id: sid(n), user_id: person(n), contact_user_id: OWNER, contact_method: "in_app" })),
          safe_return_pending_alerts: resumed ? sessions.flatMap((n) => ["trustedCircle", "traveller"].map((audience, i) => ({ id: id(2400 + n * 2 + i), session_id: sid(n), missed_at, audience, attempt: 0, retry_at: NOW }))) : [],
        });
        world.unreadable.add("hidden_gems");
        const began = Date.now();
        await processExpiredSessions(client());
        const ms = Date.now() - began;
        const sent = world.tables.notifications!;
        assert.equal(sent.length, 2 * N, JSON.stringify(sent.map((s) => [s.source_id, s.event_type])));
        const own = (n: number) => [[person(n), "safe_return.missed"], [OWNER, "safe_return.trusted_circle_alert"]];
        for (const n of sessions) assert.deepEqual(sent.filter((s) => s.source_id === sid(n)).map((s) => [s.user_id, s.event_type]), resumed ? own(n).reverse() : own(n), `resumed ${resumed}: the order of its queue`);
        assert.ok(ms < 6_000, `resumed ${resumed}: ${ms} ms for ${N} sessions of about one second each`);
        assert.deepEqual(world.tables.safe_return_pending_alerts, []);
      }
    });

    it("a crewmate's private place is still not named, and nothing is said of it", async () => {
      const { text } = await alerted(booking({ creator_id: STRANGER, location_is_private: true }), () => {});
      assert.doesNotMatch(text, /Hotel Sun|they had a plan/);
    });
  });

  it("the slot does not say what it was made from; the person who added it still reads their own note", async () => {
    for (const source_type of ["hidden_gem", "hidden_gem_by_submitter", "place"]) {
      useWorld([gem()], { trip_plan_items: [copy({ source_type })] });
      assert.equal((await ask("plan")).body.items[0].sourceType, source_type, "CONTROL");
      leaveCircle();
      const [slot] = (await ask("plan")).body.items;
      assert.deepEqual([slot.sourceType, slot.category, slot.title, slot.locationName, slot.lat, slot.notes], ["manual", "other", "Private plan", null, null, "bring water"]);
      const [others] = (await ask("plan", "stranger")).body.items;
      assert.deepEqual([others.sourceType, others.title, others.notes], ["manual", "Private plan", null]);
    }
  });

  it("a stop that is withheld does not say what it was made from either", async () => {
    useWorld([gem()], {
      route_plans: [{ id: id(900), owner_user_id: OWNER, trip_id: TRIP, title: "Day", status: "active", travel_mode: "walk" }], route_legs: [],
      route_stops: [{ id: id(910), route_plan_id: id(900), title: "Quiet cove", source_type: "hidden_gem", source_id: GEM, order_index: 0, checkpoint_status: "pending", structured_location: EXACT }],
    });
    assert.equal((await call("friend", `/route-plans/${id(900)}`)).body.stops[0].sourceType, "hidden_gem", "CONTROL");
    assert.equal((await call("stranger", `/route-plans/${id(900)}`)).body.stops[0].sourceType, "manual");
  });

  it("the live notes of a trail do not name a stop made from the gem when it was still stored as a place", async () => {
    useWorld([gem()], {
      route_plans: [{ id: id(900), owner_user_id: OWNER, trip_id: TRIP }],
      route_stops: [GEM, id(300)].map((source_id, n) => ({ id: id(910 + n), route_plan_id: id(900), source_type: "place", source_id, title: n ? "Harbour" : "Quiet cove", order_index: n })),
    });
    const titles = async (who: string) => (await readTrailLiveIntel(clientFor(), who, id(900))).stops.map((s) => s.title);
    assert.deepEqual([await titles(OWNER), await titles(FRIEND), await titles(STRANGER)], [["Quiet cove", "Harbour"], ["Quiet cove", "Harbour"], ["Harbour"]]);
    world.unreadable.add("hidden_gems");
    assert.deepEqual(await readTrailLiveIntel(clientFor(), OWNER, id(900)).then((r) => [r.refusal, r.stops]), ["read_failed", []]);
  });
});

describe("a copy filed into a collection", () => {
  const [REF, PLAIN, C] = [id(730), id(731), id(700)];
  for (const mark of ["", "gem:", "hidden_gem:"]) it(`leaves the collection and the library with the gem (${mark || "without a mark"})`, async () => {
    const filed = () => useWorld([gem()], {
      collections: [{ id: C, owner_id: FRIEND, name: "C" }],
      collection_items: [REF, PLAIN].map((entity_id, n) => ({ id: id(701 + n), collection_id: C, entity_type: "place", entity_id, saved_at: NOW })),
      wishlist_places: [[REF, `${mark}${GEM}`, "Quiet cove"], [PLAIN, "node/77", "Harbour"]].map(([n, place_id, name]) => ({ id: n, user_id: FRIEND, place_id, list_id: "__portava_collection_place_ref_v1__", place_data: { name, city: "Da Nang", lat: 16.06, lng: 108.21 }, saved_at: NOW })),
    });
    const page = async () => JSON.stringify((await call("friend", `/users/me/collections/${C}/items`)).body);
    const library = () => savedPlaceLibrary(clientFor(), FRIEND);
    for (const [why, close] of [["out of the circle", leaveCircle], ["closed", () => { stored().status = "hidden"; }], ["withdrawn", () => { Object.assign(stored(), { visibility: "private", moderation_status: "withdrawn" }); }]] as const) {
      filed();
      if (mark) assert.match(await page() + JSON.stringify(await library()), /Quiet cove.*Quiet cove/s, "CONTROL"); // an id without a mark is no place of the catalog, and shows no name
      close();
      assert.doesNotMatch(await page() + JSON.stringify(await library()), /Quiet cove/, why);
      assert.match(await page(), /Harbour/, "an ordinary place stays");
      assert.deepEqual((await library()).places.map((p) => p.title), ["Harbour"]);
    }
    filed();
    world.unreadable.add("circle_memberships");
    assert.deepEqual((await library()).unavailableSources, ["wishlist", "collections"], "not known: not presented as read");
    assert.doesNotMatch(await page(), /Quiet cove/);
  });
});

describe("a list of gems whose exact point waits for a save", () => {
  const many = Array.from({ length: 120 }, (_, n) => gem({ id: id(2000 + n), visibility: "public", sensitivity_level: "reveal_after_save" }));
  const points = async () => {
    const before = world.readsOf.filter((t) => t === "hidden_gem_saves").length;
    const answers = await applyGemPrivacyBatch(many, clientFor(), FRIEND);
    return { exact: answers.filter((g) => g.coordsPrecision === "exact").map((g) => g.id), leaked: answers.filter((g) => g.coordsPrecision !== "exact" && untimed(JSON.stringify(g)).includes(String(EXACT.lat))).length, reads: world.readsOf.filter((t) => t === "hidden_gem_saves").length - before };
  };

  it("asks once for the page, opens the saved ones, and keeps all of them closed when it cannot ask", async () => {
    useWorld(many, { hidden_gem_saves: [[2003, FRIEND], [2115, FRIEND], [2004, OWNER]].map(([n, user_id]) => ({ gem_id: id(n as number), user_id, saved_at: NOW })) });
    assert.deepEqual(await points(), { exact: [id(2003), id(2115)], leaked: 0, reads: 2 }, "120 gems: two groups of ids");
    world.unreadable.add("hidden_gem_saves");
    assert.deepEqual(await points(), { exact: [], leaked: 0, reads: 2 });
  });
});
