/**
 * census-trips §81 — ONE owner-only rule on EVERY reader of a plan item's
 * location (verifier finding 2, 2026-10-05).
 *
 * THE DEFECT. At `85bb3c5339` the owner-only rule (TR256) was applied to the
 * map projection's `privateAnchors` layer and nowhere else. Every sibling path
 * that reads `trip_plan_items` — the route chain, Pulse, Today, the timeline,
 * the Telegraph trip context, closeout, the impact preview, the meeting point,
 * the offline bundle, the route-plan stay, the plan list and plan map, the
 * feasibility check, the memory candidates, the daily brief, the Neighbourhoods
 * location check, the trip's Hidden Gems and the Compass trip context — served
 * another member's private place (coordinates, place name, title, notes, or a
 * value derived from them) to every accepted member, the organizer included.
 *
 * THE RULE (LEAD'S READING, for the owner to confirm — OD-TRIP-3 says "access",
 * not which fields): a viewer who is neither the item's creator nor the holder
 * of a grant still true receives the item's TIME WINDOW and a neutral label
 * ("Private plan"), and no coordinate, address, place id, location name, title
 * or notes. A value DERIVED from those (a distance, a centre of gravity, a
 * location band, a linked gem) is withheld with them.
 *
 * WHAT IS ASSERTED, per path, through the real routes over the certification
 * harness (the response the client receives):
 *   0. CONTROL — the item's creator sees it (the path really carries it; a
 *      test that cannot see the place when it should proves nothing);
 *   1. a crew member with no grant does not;
 *   2. the trip's ORGANIZER does not;
 *   3. a member granted it, sharing ON, does;
 *   4. the same member, sharing OFF, does not;
 *   5. the same member, sharing ON, grant list UNREADABLE, does not.
 *
 * SHOWN RED at `85bb3c5339` (this file run against that tree): 76 of 122 fail.
 * Cases 1, 2, 4 and 5 fail on every path except `map-projection` (wave 1's
 * fix). daily-brief 6 and 7 fail too. `plan-map` (GET /trips/:id/plan/map) is
 * asserted separately below: it is a public-coordinates-only surface by design
 * and shows no private place to anyone, its creator included; what was wrong
 * there was narrower — it read `!location_is_private`, so a row with privacy
 * UNSET (null) was drawn as public. Each path's mutation — that path's own call to the
 * rule replaced by the raw rows — is applied alone and turns that path's cases
 * 1, 2, 4 and 5 red (census-trips §81 lists each mutation and its result).
 *
 * Run:
 *   SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *     node --import tsx/esm --test src/test/tripPrivateAnchorReaders.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { readFileSync, readdirSync } from "node:fs";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import tripProjectionsRouter from "../server/trips/readRoutes/tripProjections.js";
import tripOfflineRouter from "../routes/tripOffline.js";
import routePlanRouter from "../routes/routePlan.js";
import tripCommandRouter from "../server/trips/commandRoute.js";
import telegraphSharedContextRouter from "../routes/telegraphSharedContext.js";
import tripsRouter from "../routes/trips.js";
import tripFeasibilityRouter from "../routes/tripFeasibility.js";
import tripPostTripRouter from "../routes/tripPostTrip.js";
import dailyBriefRouter from "../routes/dailyBrief.js";
import neighborhoodsRouter from "../routes/neighborhoods.js";
import hiddenGemsRouter from "../routes/hiddenGems.js";
import { resolveGemCoords } from "../services/hiddenGems/HiddenGemPrivacyGuard.js";
import { makeFakeClient, startRouter, call, type RouterHarness, type FakeDbOptions } from "./telegraphCertificationHarness.js"; import { executeCompassTool } from "../compass/CompassTools.js"; import { currentRoutesRequestBudget } from "../domain/trips/contracts/RoutesRequestBudget.js";

const ORGANIZER = "11111111-0000-4000-8000-000000000001";
const ANA = "22222222-0000-4000-8000-000000000002";   // adds a private stay
const BEN = "33333333-0000-4000-8000-000000000003";   // Ana grants him sight of it
const CLEO = "44444444-0000-4000-8000-000000000004";  // a crew member with no grant
const TRIP = "aaaaaaaa-0000-4000-8000-00000000000a";
const HOTEL = "bbbbbbbb-0000-4000-8000-00000000000b";
const DINNER = "cccccccc-0000-4000-8000-00000000000c";
const STAGE = "eeeeeeee-0000-4000-8000-00000000000e";
const PORTO = "ffffffff-0000-4000-8000-00000000000f";
const GEM = "99999999-0000-4000-8000-000000000099";
const ANA_ROUTE = "dddddddd-0000-4000-8000-0000000000a0"; // Ana's route plan (§86)
const TRIP_THREAD = "7e7e7e7e-0000-4000-8000-00000000007e"; // the trip's Telegraph thread (R1)
const GEM_AUTHOR = "55555555-0000-4000-8000-000000000005"; // submitted the gem; on the trip only where a case says so (CB102)

const HOTEL_LAT = 38.70417;
const DINNER_LAT = 38.71;
/** Every value of Ana's private stay, and the gem it links. Any of them in a response is the place. */
const SECRET = /Casa Segreta|Rua do Segredo|door code 4471|ChIJ-secret-place|38\.70417|-9\.13853|99999999-0000-4000-8000-000000000099|Segreta Gem|Vila Segreta|suite over the garden/; // D-65: the town and the description too

const CLOCK = Date.now(); const iso = (h: number) => new Date(CLOCK + h * 3_600_000).toISOString(); // one clock: the hours of the plan are part of what a cached brief is kept for
const dayOff = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);

type Rows = Array<Record<string, unknown>>;
type Scenario = "on" | "off" | "unread";

function seed(viewer: string, scenario: Scenario, hotelOver: Record<string, unknown> = {}): Record<string, Rows> {
  const flags: Rows = [
    { flag: "trip_operational_projections_enabled", enabled: true },
    { flag: "hidden_gems_enabled", enabled: true },
  ];
  if (scenario !== "off") flags.push({ flag: "trip_private_anchor_sharing_enabled", enabled: true });
  return {
    feature_flags: flags,
    trips: [{ id: TRIP, owner_id: ORGANIZER, version: 3, title: "Lisbon", destination: "Lisbon", destination_city: "Lisbon", city: "Lisbon",
      start_date: dayOff(-1), end_date: dayOff(3), status: "active", created_at: "2026-10-01T00:00:00Z" }],
    trip_members: [ORGANIZER, ANA, BEN, CLEO].map((u) => ({ trip_id: TRIP, user_id: u, role: u === ORGANIZER ? "owner" : "member", status: "accepted" })),
    trip_plan_items: [
      { id: HOTEL, trip_id: TRIP, creator_id: ANA, title: "Casa Segreta", category: "accommodation", status: "in_progress",
        lat: HOTEL_LAT, lng: -9.13853, location_is_private: true, location_name: "Rua do Segredo 7", notes: "door code 4471",
        place_id: "ChIJ-secret-place", source_type: "hidden_gem", source_id: GEM, stage_id: STAGE, day_date: dayOff(0), city: "Vila Segreta", description: "suite over the garden",
        starts_at: iso(-1), ends_at: iso(2), sort_order: 1, removed_at: null, created_at: "2026-10-01T00:00:00Z", privacy_scope: "crew", ...hotelOver },
      { id: DINNER, trip_id: TRIP, creator_id: BEN, title: "Dinner", category: "food", status: "planned", lat: DINNER_LAT, lng: -9.14,
        location_is_private: false, location_name: "Praca", notes: null, day_date: dayOff(0), starts_at: iso(3), ends_at: iso(4),
        sort_order: 0, removed_at: null, created_at: "2026-10-01T00:00:00Z", privacy_scope: "crew" },
    ],
    trip_private_anchor_shares: [{ plan_item_id: HOTEL, trip_id: TRIP, owner_id: ANA, member_id: BEN, created_at: "2026-10-05T00:00:00Z" }],
    trip_stages: [{ id: STAGE, trip_id: TRIP, starts_at: iso(-30), ends_at: iso(70), timezone: "Europe/Lisbon", place_id: PORTO, title: "Porto" }],
    places: [{ id: PORTO, name: "Porto", latitude: 41.15, longitude: -8.61, lat: 41.15, lng: -8.61 }],
    hidden_gems: [{ id: GEM, status: "active", visibility: "public", title: "Segreta Gem", created_at: "2026-10-01T00:00:00Z" }],
    // verifier L4: a stored snapshot (2773's fold names each plan by its title).
    trip_snapshots: [{ id: "5c000000-0000-4000-8000-0000000000c1", trip_id: TRIP, aggregate_version: 3, created_at: "2026-10-02T00:00:00Z",
      engine_versions_json: { snapshot_fold: 1 },
      snapshot_json: { aggregate_version: 3, plans: { [HOTEL]: { title: "Casa Segreta", status: "in_progress" }, [DINNER]: { title: "Dinner", status: "planned" } } } }],
    // census-trips §85 (verifier R1): the trip's Telegraph thread.
    message_threads: [{ id: TRIP_THREAD, thread_type: "trip", trip_id: TRIP, status: "active", circle_owner_id: null, is_e2ee: false }],
    message_thread_members: [ORGANIZER, ANA, BEN, CLEO].map((u) => ({ thread_id: TRIP_THREAD, user_id: u, role: "member", left_at: null, last_read_at: null })),
    route_plans: [{ id: "dddddddd-0000-4000-8000-00000000000d", trip_id: TRIP, owner_user_id: viewer, status: "active",
      updated_at: "2026-10-02T00:00:00Z", created_at: "2026-10-02T00:00:00Z" },
      // census-trips §86: ANA's own route on this trip, one stop made from her private stay.
      { id: ANA_ROUTE, trip_id: TRIP, owner_user_id: ANA, status: "active", updated_at: "2026-10-01T00:00:00Z", created_at: "2026-10-01T00:00:00Z" }],
    route_stops: [
      { id: "5a000000-0000-4000-8000-0000000000a1", route_plan_id: ANA_ROUTE, source_type: "plan_item", source_id: HOTEL, title: "Casa Segreta",
        structured_location: { label: "Casa Segreta", lat: HOTEL_LAT, lng: -9.13853 }, order_index: 0, notes: "door code 4471", checkpoint_status: "pending" },
      { id: "5a000000-0000-4000-8000-0000000000a2", route_plan_id: ANA_ROUTE, source_type: "plan_item", source_id: DINNER, title: "Dinner",
        structured_location: { label: "Dinner", lat: DINNER_LAT, lng: -9.14 }, order_index: 1, notes: null, checkpoint_status: "pending" },
    ],
    route_legs: [{ id: "5b000000-0000-4000-8000-0000000000b1", route_plan_id: ANA_ROUTE, from_stop_id: "5a000000-0000-4000-8000-0000000000a1",
      to_stop_id: "5a000000-0000-4000-8000-0000000000a2", distance_meters: 1234, duration_seconds: 900, mode: "walk", provider: "approximated", created_at: "2026-10-01T00:00:00Z" }],
  };
}

const UNREAD_GRANTS: FakeDbOptions = { errors: { trip_private_anchor_shares: { message: "grants unavailable", code: "57P01", ops: ["select"] } } };

interface ReaderPath {
  name: string;
  method: "GET" | "POST";
  path: string;
  body?: unknown;
  hotel?: Record<string, unknown>;
  /** Did the private stay reach this viewer? Default: any of its values appears in the response. */
  shown?: (body: any, text: string) => boolean;
}

const PATHS: ReaderPath[] = [
  { name: "route-chain", method: "GET", path: `/trips/${TRIP}/route-chain` },
  { name: "pulse", method: "GET", path: `/trips/${TRIP}/pulse` },
  { name: "today", method: "GET", path: `/trips/${TRIP}/today` },
  { name: "timeline", method: "GET", path: `/trips/${TRIP}/timeline` },
  { name: "telegraph-context", method: "GET", path: `/trips/${TRIP}/telegraph-context` },
  // verifier L4 (1867c97df): GET /trips/:id/snapshots/:version, redacted at the API.
  { name: "trip-snapshot", method: "GET", path: `/trips/${TRIP}/snapshots/latest` },
  // verifier R1 (1867c97df): the OTHER Telegraph trip-context door, read from inside the trip's thread.
  { name: "telegraph-thread-trip-context", method: "GET", path: `/threads/${TRIP_THREAD}/trip-context` },
  { name: "compass-context", method: "GET", path: `/trips/${TRIP}/context` },
  { name: "closeout", method: "GET", path: `/trips/${TRIP}/closeout` },
  { name: "impact-simulate", method: "POST", path: `/trips/${TRIP}/simulate`,
    body: { change: { kind: "move_plan", targetId: HOTEL, startsAt: iso(5), endsAt: iso(6) } } },
  { name: "meeting-point", method: "POST", path: `/trips/${TRIP}/meeting-point`, body: {} },
  { name: "offline-bundle", method: "GET", path: `/trips/${TRIP}/offline-bundle` },
  { name: "route-plan-stay", method: "GET", path: `/route-plans/for-trip/${TRIP}` },
  // census-trips §86: another member's route, read by id — a stop made from the private stay, and the leg from it.
  { name: "route-plan-stops", method: "GET", path: `/route-plans/${ANA_ROUTE}`,
    shown: (b, t) => SECRET.test(t) || ((b?.legs ?? []) as any[]).some((l) => l.distanceMeters === 1234) },
  { name: "plan-list", method: "GET", path: `/trips/${TRIP}/plan` },
  { name: "map-projection", method: "GET", path: `/trips/${TRIP}/map` },
  { name: "feasibility", method: "GET", path: `/trips/${TRIP}/feasibility`,
    // Derived: the stay's distance from its stage anchor. Without the stay's point the check is UNCHECKABLE for it.
    shown: (b) => ((b?.consistency?.findings ?? []) as any[]).some((f) => (f.planIds ?? []).includes(HOTEL) && f.reason !== "NO_COORDINATES") },
  { name: "memory-candidates", method: "GET", path: `/trips/${TRIP}/memory-candidates`, hotel: { status: "done" } },
  { name: "daily-brief", method: "GET", path: `/trips/${TRIP}/daily-brief` },
  { name: "location-check", method: "POST", path: `/trips/${TRIP}/location-check`, body: { lat: 38.7, lng: -9.1 },
    // Derived: the crew's centre of gravity. With the stay withheld it is the dinner alone.
    shown: (b, t) => SECRET.test(t) || b?.centerOfGravity?.lat !== DINNER_LAT },
  { name: "trip-gems", method: "GET", path: `/hidden-gems?tripId=${TRIP}` },
];

let harness: RouterHarness;
before(async () => {
  process.env.TRIP_OFFLINE_BUNDLE_SECRET ??= "lane-c-test-offline-bundle-secret-0123456789";
  const all = express.Router();
  for (const r of [tripProjectionsRouter, tripOfflineRouter, routePlanRouter, tripsRouter, tripFeasibilityRouter,
    tripPostTripRouter, dailyBriefRouter, neighborhoodsRouter, hiddenGemsRouter, telegraphSharedContextRouter, tripCommandRouter]) all.use(r);
  harness = await startRouter(all);
  // The synchronous source scan can outlast the server's keep-alive window.
  harness.server.maxRequestsPerSocket = 1;
});
after(async () => {
  _setTestClient(null, false);
  _setTestServiceClient(null as never);
  await harness.close();
});

async function read(p: ReaderPath, viewer: string, scenario: Scenario): Promise<boolean> {
  const c = makeFakeClient(seed(viewer, scenario, p.hotel), scenario === "unread" ? UNREAD_GRANTS : {});
  _setTestClient(c as never, true);
  _setTestServiceClient(c as never);
  const r = await call(harness.base, p.method, p.path, viewer, p.body);
  assert.ok(r.status >= 200 && r.status < 300, `${p.name} as ${viewer} (${scenario}): ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  const text = JSON.stringify(r.body);
  return p.shown ? p.shown(r.body, text) : SECRET.test(text);
}

for (const p of PATHS) {
  describe(`§81 path ${p.name}`, () => {
    it(`${p.name} 0. CONTROL: the stay's creator sees it — the path really carries it`, async () => {
      assert.equal(await read(p, ANA, "on"), true);
    });
    it(`${p.name} 1. a crew member with no grant does not receive it`, async () => {
      assert.equal(await read(p, CLEO, "on"), false);
    });
    it(`${p.name} 2. the trip's organizer does not receive it`, async () => {
      assert.equal(await read(p, ORGANIZER, "on"), false);
    });
    it(`${p.name} 3. a member granted it, sharing on, receives it`, async () => {
      assert.equal(await read(p, BEN, "on"), true);
    });
    it(`${p.name} 4. the same member with sharing OFF does not`, async () => {
      assert.equal(await read(p, BEN, "off"), false);
    });
    it(`${p.name} 5. the same member with the grant list UNREADABLE does not`, async () => {
      assert.equal(await read(p, BEN, "unread"), false);
    });
  });
}

// ── census-trips §90 (TR116): §6.3's privacy_scope on the same twenty-one paths ─────────────────────────────────────
//
// The stay is made a PUBLIC place (location_is_private = false) on a plan its creator scoped `private`, so the
// anchor rule alone would serve it to every member — the only thing that may withhold it is the scope. Ben still
// holds Ana's anchor grant and sharing is on: a grant shares an anchor's LOCATION, it does not widen a plan's audience.
//   0. CONTROL — Ana, the creator, sees her private plan;
//   1. a crew member does not;            2. the organizer does not;
//   3. Ben, holding a grant, does not;    4. `selected_participants` (no selection is stored): Ben does not, Ana does;
//   5. scope UNREAD (absent from the row, or null): a crew member does not;
//   6. CONTROL — the same public place on a `crew` plan reaches the crew member (the path carries a public place).
const scoped = (scope: unknown, p: ReaderPath): ReaderPath => {
  const hotel: Record<string, unknown> = { ...(p.hotel ?? {}), location_is_private: false };
  if (scope !== undefined) hotel.privacy_scope = scope;
  return { ...p, hotel };
};
const unscoped = (p: ReaderPath): ReaderPath => ({ ...p, hotel: { ...(p.hotel ?? {}), location_is_private: false, privacy_scope: undefined } });
for (const p of PATHS) {
  describe(`§90 path ${p.name} (privacy_scope)`, () => {
    it(`${p.name} §90.0 CONTROL: the creator sees her private plan`, async () => {
      assert.equal(await read(scoped("private", p), ANA, "on"), true);
    });
    it(`${p.name} §90.1 a crew member does not receive a private plan`, async () => {
      assert.equal(await read(scoped("private", p), CLEO, "on"), false);
    });
    it(`${p.name} §90.2 the organizer does not receive a private plan`, async () => {
      assert.equal(await read(scoped("private", p), ORGANIZER, "on"), false);
    });
    it(`${p.name} §90.3 a private-place grant does not widen a private plan`, async () => {
      assert.equal(await read(scoped("private", p), BEN, "on"), false);
    });
    it(`${p.name} §90.4 selected_participants (no selection stored): the creator sees it, nobody else does`, async () => {
      assert.equal(await read(scoped("selected_participants", p), ANA, "on"), true);
      assert.equal(await read(scoped("selected_participants", p), BEN, "on"), false);
    });
    it(`${p.name} §90.5 an UNREAD scope (absent, or null) withholds it from a crew member`, async () => {
      assert.equal(await read(unscoped(p), CLEO, "on"), false);
      assert.equal(await read(scoped(null, p), CLEO, "on"), false);
    });
    it(`${p.name} §90.6 CONTROL: the same public place on a crew plan reaches the crew member`, async () => {
      assert.equal(await read(scoped("crew", p), CLEO, "on"), true);
    });
  });
}

// ── census-trips §96 (OD-1012-PRIV-5): explicit selections, and a plan's slot inheriting its privacy ──────────────
//
// The same public place, on a plan Ana scoped `selected_participants` and shared with Ben ALONE (3727's
// trip_plan_item_audience). Cleo and the organizer are crew and were not chosen.
//   1. Ben, selected, receives it on every path (the one rule reads the selection);
//   2. Cleo and the organizer do not;
//   3. a plan its scope keeps from a viewer leaves NOTHING behind — not the "Private plan" slot, not its id.
async function readSelected(p: ReaderPath, viewer: string, selected: string[]): Promise<{ shown: boolean; text: string }> {
  const db = seed(viewer, "on", { ...(p.hotel ?? {}), location_is_private: false, privacy_scope: "selected_participants" });
  db.feature_flags = [...(db.feature_flags ?? []), { flag: "trip_plan_selected_participants_enabled", enabled: true }];
  db.trip_plan_item_audience = selected.map((m) => ({ plan_item_id: HOTEL, trip_id: TRIP, member_id: m, added_by: ANA, added_at: "2026-10-12T00:00:00Z" }));
  const c = makeFakeClient(db, {});
  _setTestClient(c as never, true);
  _setTestServiceClient(c as never);
  const r = await call(harness.base, p.method, p.path, viewer, p.body);
  assert.ok(r.status >= 200 && r.status < 300, `${p.name} as ${viewer}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  const text = JSON.stringify(r.body);
  return { shown: p.shown ? p.shown(r.body, text) : SECRET.test(text), text };
}
for (const p of PATHS) {
  describe(`§96 path ${p.name} (explicit selection)`, () => {
    it(`${p.name} §96.1 the person Ana selected receives her selected_participants plan`, async () => {
      assert.equal((await readSelected(p, BEN, [BEN])).shown, true);
    });
    it(`${p.name} §96.2 crew she did not select, and the organizer, do not`, async () => {
      assert.equal((await readSelected(p, CLEO, [BEN])).shown, false);
      assert.equal((await readSelected(p, ORGANIZER, [BEN])).shown, false);
    });
    it(`${p.name} §96.3 time slots inherit plan privacy: nothing of it reaches Cleo, not even its id`, async () => {
      const { text: raw } = await readSelected(p, CLEO, [BEN]);
      // impact-simulate's request NAMES the plan (targetId) and the answer echoes the request; the echo is the caller's own input.
      const text = p.name === "impact-simulate" ? raw.split(`"targetId":"${HOTEL}"`).join("") : raw;
      const i = text.indexOf(HOTEL); assert.equal(i, -1, text.slice(Math.max(0, i - 400), i + 200));
    });
  });
}

describe("§96 trip snapshot: a plan the snapshot names but whose row cannot be read is kept only for its creator", () => {
  it("Cleo does not get Ana's unreadable plan's key; Ana keeps hers (title withheld)", async () => {
    const GHOST = "abababab-0000-4000-8000-0000000000ab";
    const keys = async (viewer: string) => {
      const db = seed(viewer, "on");
      const snap = (db.trip_snapshots![0] as any).snapshot_json;
      snap.plans[GHOST] = { title: "Ghost party", status: "planned", creator_id: ANA };
      const c = makeFakeClient(db, {});
      _setTestClient(c as never, true); _setTestServiceClient(c as never);
      const r = await call(harness.base, "GET", `/trips/${TRIP}/snapshots/latest`, viewer);
      assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
      const text = JSON.stringify(r.body);
      assert.doesNotMatch(text, /Ghost party/, "an unread row's title never reaches anyone");
      return text.includes(GHOST);
    };
    assert.equal(await keys(CLEO), false, "not the viewer's, row unread: dropped");
    assert.equal(await keys(ANA), true, "CONTROL: the creator keeps her own plan's key");
  });
});

describe("§96 map projection: the selection reaches the plan LAYER, not only the route stops", () => {
  it("Ben (selected) gets Ana's selected_participants plan on activePlans; Cleo does not", async () => {
    const mp = PATHS.find((p) => p.name === "map-projection")!;
    const layerIds = async (viewer: string) => {
      const db = seed(viewer, "on", { location_is_private: false, privacy_scope: "selected_participants", status: "planned" });
      db.feature_flags = [...(db.feature_flags ?? []), { flag: "trip_plan_selected_participants_enabled", enabled: true }];
      db.trip_plan_item_audience = [{ plan_item_id: HOTEL, trip_id: TRIP, member_id: BEN, added_by: ANA, added_at: "2026-10-12T00:00:00Z" }];
      const c = makeFakeClient(db, {});
      _setTestClient(c as never, true); _setTestServiceClient(c as never);
      const r = await call(harness.base, mp.method, mp.path, viewer);
      assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
      const layer = (r.body as any)?.activePlans ?? (r.body as any)?.projection?.activePlans;
      return ((layer?.items ?? []) as Array<{ id: string }>).map((i) => i.id);
    };
    assert.ok((await layerIds(BEN)).includes(HOTEL), "selected");
    assert.ok(!(await layerIds(CLEO)).includes(HOTEL), "not selected");
    assert.ok((await layerIds(CLEO)).includes(DINNER), "vacuity guard: the layer is read and carries the crew dinner");
  });
});

describe("verifier L1 (1867c97df): GET /hidden-gems?tripId reads the link rows WITH their id", () => {
  it("the grant is keyed by the plan item's id, so the select must carry it (the harness returns whole rows, so this is read from the source)", () => {
    const src = readFileSync(new URL("../routes/hiddenGems.ts", import.meta.url), "utf8");
    const i = src.indexOf('.in("source_type", [...GEM_PLAN_SOURCES]); if (planItemsErr)');
    assert.ok(i > 0, "the trip-gems link read moved; re-point this test");
    const select = src.slice(src.lastIndexOf(".select(", i), i);
    assert.match(select, /\.select\("id, source_id, removed_at, creator_id, location_is_private, privacy_scope" satisfies `\$\{string\}, \$\{typeof PLAN_ITEM_PRIVACY_COLUMNS\}`\)/);
  });
});

describe("the privacy columns are read in select lists check:write-path-columns can read (CI's live-DB tier)", () => {
  // checkWritePathColumns resolves a select list only when it is a literal or a SAME-FILE const; an imported constant
  // interpolated into a template is a NEW unresolvable site there (17 of them, measured on this branch before the fix).
  // Every reader therefore writes the two columns out, tied to the constant by a `satisfies` type.
  it("no source file interpolates PLAN_ITEM_PRIVACY_COLUMNS into a select list", () => {
    const root = new URL("../", import.meta.url);
    // Exactly the trees checkWritePathColumns scans (its SCAN_DIRS): routes, services, domain, server (and one Input
    // file). A select outside them (e.g. compass/) is not that checker's blind spot, so it is not this guard's.
    const scanned = (f: string) => /^(routes|services|domain|server)[\/]/.test(f) || f === "lib/inputAssistance/searchCandidates.ts";
    const scanDirs = readFileSync(new URL("../scripts/checkWritePathColumns.ts", import.meta.url), "utf8");
    for (const d of ['"../routes"', '"../services"', '"../domain"', '"../server"']) assert.ok(scanDirs.includes(d), `checkWritePathColumns no longer scans ${d}; re-derive this guard's scope`);
    const files = (readdirSync(root, { recursive: true }) as string[])
      .filter((f) => f.endsWith(".ts") && scanned(f.replace(/\\/g, "/")));
    assert.ok(files.length > 400, `vacuity guard: only ${files.length} source files were read`);
    const hits = files.filter((f) => readFileSync(new URL(f, root), "utf8").includes("${PLAN_ITEM_PRIVACY_COLUMNS"));
    assert.deepEqual(hits, []);
    // ...and the readers do still read the two columns (the literal form is in use, not dropped).
    const literal = files.filter((f) => readFileSync(new URL(f, root), "utf8").includes('creator_id, location_is_private, privacy_scope" satisfies `${string}, ${typeof PLAN_ITEM_PRIVACY_COLUMNS}`'));
    assert.ok(literal.length >= 17, `only ${literal.length} files carry the literal form`);
  });
});

describe("§96 daily-brief isStale: only a plan the viewer may see can mark their cached brief stale", () => {
  const briefP = PATHS.find((p) => p.name === "daily-brief")!;
  const getBrief = async (viewer: string, hotel: Record<string, unknown>) => {
    const c = makeFakeClient(seed(viewer, "on", hotel), {});
    _setTestClient(c as never, true); _setTestServiceClient(c as never);
    const r = await call(harness.base, briefP.method, briefP.path, viewer);
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    return r.body as any;
  };
  for (const [scope, stale] of [["crew", true], ["private", false]] as const) {
    it(`a ${scope} plan edited after the build ${stale ? "marks" : "does NOT mark"} Cleo's cached brief stale`, async () => {
      const hotel = { location_is_private: false, privacy_scope: scope, updated_at: "2000-01-01T00:00:00.000Z" };
      await getBrief(CLEO, hotel);
      const second = await getBrief(CLEO, { ...hotel, updated_at: "2999-01-01T00:00:00.000Z" });
      assert.equal(second.fromCache, true, "vacuity guard: the second read is the cached brief");
      assert.equal(second.brief?.isStale, stale);
    });
  }
});

describe("§81 daily-brief cache: a brief built while a grant held is not served after it stopped holding", () => {
  // Both brief caches are keyed per user per day. Measured: with no access
  // digest on the cached brief, Ben's brief built under a grant (sharing on)
  // was served to him, Ana's stay in it, after sharing was turned off and
  // after the grant list became unreadable — the rule applied at build time
  // and bypassed at serve time.
  const brief = PATHS.find((p) => p.name === "daily-brief")!;
  it("daily-brief 6. built under a grant, then sharing OFF: the cached brief is rebuilt without the stay", async () => {
    assert.equal(await read(brief, BEN, "on"), true, "vacuity guard: the first build carried the stay");
    assert.equal(await read(brief, BEN, "off"), false);
  });
  it("daily-brief 7. built under a grant, then the grant list unreadable: rebuilt without the stay", async () => {
    assert.equal(await read(brief, BEN, "on"), true, "vacuity guard: the first build carried the stay");
    assert.equal(await read(brief, BEN, "unread"), false);
  });
  it("daily-brief 8 (R2). built while the stay was PUBLIC, then its creator made it private: the cached brief is rebuilt without it", async () => {
    // No grant moves when an item turns private, so a digest of grants alone
    // kept serving the brief built from the public item (verifier R2, 87df318f4).
    assert.equal(await read({ ...brief, hotel: { location_is_private: false } }, CLEO, "on"), true, "vacuity guard: the public stay is in the first build");
    assert.equal(await read(brief, CLEO, "on"), false);
  });
  it("daily-brief 9 (R2). a digest that could not be computed never matches: built and checked with the grants unreadable, the private stay is not served from cache", async () => {
    // Built with the grant list unreadable (key "unread") while the stay was
    // public, then checked with the grant list still unreadable after it went
    // private: "unread" equal to "unread" must not count as "unchanged".
    assert.equal(await read({ ...brief, hotel: { location_is_private: false } }, CLEO, "unread"), true, "vacuity guard: the public stay is in the first build");
    assert.equal(await read(brief, CLEO, "unread"), false);
  });
});

describe("§81 path gem-coords (a private plan item names its gem to its author's own crew only when they submitted that gem)", () => {
  const gem = { id: GEM, visibility: "public", sensitivity_level: "reveal_after_acceptance", latitude: 10.7769, longitude: 106.7009, approx_latitude: 10.78, approx_longitude: 106.7 } as any;
  const ACCEPTED = { role: "member", status: "accepted" };
  /**
   * The link is Ana's private stay. `submitter`: who submitted the gem, Ana unless a case says otherwise.
   * `author`: the seat of GEM_AUTHOR on this trip, or null when they have none.
   */
  const precise = async (viewer: string, scenario: Scenario, author: Record<string, unknown> | null = ACCEPTED, link: Record<string, unknown> = {}, submitter: string | null = ANA) => {
    const rows = seed(viewer, scenario, link);
    if (author) rows.trip_members.push({ trip_id: TRIP, user_id: GEM_AUTHOR, ...author });
    const c = makeFakeClient(rows, scenario === "unread" ? UNREAD_GRANTS : {});
    return (await resolveGemCoords(gem, c as never, viewer, submitter, TRIP)).coordsPrecision === "exact";
  };
  // Anybody can put a gem they only read about in a trip of their own, and add its author to that trip without
  // asking them. So only a plan the gem's author made themself reveals it; their seat on the trip says nothing.
  it("gem-coords 0. CONTROL: a crew member gets the exact point from a public plan its author made", async () => { assert.equal(await precise(CLEO, "on", null, { location_is_private: false }), true); });
  it("gem-coords 0a. a gem of somebody else is revealed to nobody, whether its author is on the trip or not", async () => {
    for (const seat of [null, ACCEPTED, { role: "co_host", status: "accepted" }]) for (const v of [ANA, BEN, ORGANIZER]) {
      assert.equal(await precise(v, "on", seat, {}, GEM_AUTHOR), false, `${v} ${JSON.stringify(seat)}`);
      assert.equal(await precise(v, "on", seat, { location_is_private: false }, GEM_AUTHOR), false, `public plan, ${v} ${JSON.stringify(seat)}`);
    }
  });
  it("gem-coords 0b. nor by an author who is only invited, declined, was removed or has left", async () => {
    for (const seat of [{ role: "invited", status: "invited" }, { role: "member", status: "invited" }, { role: "member", status: "declined" }, { role: "member", status: "removed" }, { role: "member", status: "left" }]) {
      assert.equal(await precise(ANA, "on", seat, {}, GEM_AUTHOR), false, JSON.stringify(seat));
    }
  });
  it("gem-coords 0c. a gem its author attached themself is revealed to who may see that plan, also after the author left", async () => {
    const attached = { creator_id: GEM_AUTHOR, location_is_private: false };
    assert.equal(await precise(CLEO, "on", ACCEPTED, attached, GEM_AUTHOR), true);
    assert.equal(await precise(CLEO, "on", { role: "member", status: "left" }, attached, GEM_AUTHOR), true);
    // Both gem writers store the private value, so it is no refusal here; a scope the author chose is one.
    assert.equal(await precise(CLEO, "on", ACCEPTED, { creator_id: GEM_AUTHOR }, GEM_AUTHOR), true);
    for (const privacy_scope of ["private", "selected_participants", "something new"]) {
      assert.equal(await precise(CLEO, "on", ACCEPTED, { creator_id: GEM_AUTHOR, privacy_scope }, GEM_AUTHOR), false, privacy_scope);
    }
  });
  it("gem-coords 0d. a plan taken out is no link: not a public one, not one that was shared", async () => {
    const removed = { removed_at: "2026-10-05T00:00:00Z" };
    assert.equal(await precise(BEN, "on", ACCEPTED, removed), false);
    assert.equal(await precise(CLEO, "on", ACCEPTED, { ...removed, location_is_private: false }), false);
    assert.equal(await precise(CLEO, "on", ACCEPTED, { location_is_private: false }), true, "CONTROL: the live public one is");
  });
  it("gem-coords 0e. a gem without an author is revealed by no trip", async () => {
    assert.equal(await precise(ANA, "on", ACCEPTED, {}, null), false);
    assert.equal(await precise(ANA, "on", ACCEPTED, { creator_id: null, location_is_private: false }, null), false);
  });
  // "Exact location only in trips where you add it to the plan yourself" goes to every accepted member. The anchor
  // grants are about somebody's private address, so neither having one nor an unreadable list changes the answer.
  it("gem-coords 1. the submitter's own stored-private item: a crew member with no grant does", async () => { assert.equal(await precise(CLEO, "on"), true); });
  it("gem-coords 2. the organizer does", async () => { assert.equal(await precise(ORGANIZER, "on"), true); });
  it("gem-coords 3. a granted member, sharing on, does", async () => { assert.equal(await precise(BEN, "on"), true); });
  it("gem-coords 4. sharing off: does as well", async () => { assert.equal(await precise(BEN, "off"), true); });
  it("gem-coords 5. grant list unreadable: does as well", async () => { assert.equal(await precise(BEN, "unread"), true); });
  it("gem-coords 6. a scope narrower than the crew: neither the crew nor the organizer does, granted or not", async () => {
    for (const privacy_scope of ["private", "selected_participants"]) for (const v of [CLEO, ORGANIZER]) {
      assert.equal(await precise(v, "on", ACCEPTED, { privacy_scope }), false, `${privacy_scope}, ${v}`);
    }
    assert.equal(await precise(BEN, "on", ACCEPTED, { privacy_scope: "private" }), false);
  });
});

describe("§81 path plan-map (public coordinates only — no private place, for anyone)", () => {
  const map = async (viewer: string, hotelOver: Record<string, unknown> = {}) => {
    const c = makeFakeClient(seed(viewer, "on", hotelOver));
    _setTestClient(c as never, true);
    _setTestServiceClient(c as never);
    const r = await call(harness.base, "GET", `/trips/${TRIP}/plan/map`, viewer);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (r.body.items as Array<{ id: string }>).map((i) => i.id);
  };
  it("plan-map 0. CONTROL: the public dinner is on the map — the surface works", async () => {
    assert.ok((await map(CLEO)).includes(DINNER));
  });
  it("plan-map 1. the private stay is on nobody's map: not the creator's, not a grantee's, not the organizer's, not a member's", async () => {
    for (const v of [ANA, BEN, ORGANIZER, CLEO]) assert.ok(!(await map(v)).includes(HOTEL), v);
  });
  it("plan-map 2. THE POINT: a row whose privacy is UNSET (null) is private here, not public", async () => {
    for (const v of [ANA, CLEO]) assert.ok(!(await map(v, { location_is_private: null })).includes(HOTEL), v);
  });
  it("plan-map §90. a public place on a plan scoped private / selected_participants / unread is on nobody's map; on a crew plan it is", async () => {
    for (const scope of ["private", "selected_participants", null, undefined]) {
      for (const v of [ANA, BEN, ORGANIZER, CLEO]) {
        assert.ok(!(await map(v, { location_is_private: false, privacy_scope: scope })).includes(HOTEL), `${String(scope)} / ${v}`);
      }
    }
    assert.ok((await map(CLEO, { location_is_private: false, privacy_scope: "crew" })).includes(HOTEL), "CONTROL: the crew plan's public place is drawn");
  });
});

// ── Verifier F5 on 1a0f6b7219: the Compass trip tools build their projections FOR the caller ─────────────────────────
//
// 1a0f6b721 passes the authenticated tool caller as `viewerId` at four CompassTools sites; only get_current_trip was
// pinned. Without a viewer the route chain falls to owner-only-for-nobody (the caller's OWN private stay withheld from
// them, VC4 R5's over-closure) and the freedom read loses §82's attribution (the Routes spend is charged to nobody's
// share). Each case drives executeCompassTool over the §81 fixture.
describe("verifier F5: get_route_chain, get_freedom_windows and simulate_plan are built FOR the caller", () => {
  const COMPASS_ON = { flag: "COMPASS_ENABLED", enabled: true };
  /** The fixture, plus a record of WHOSE read every table access inside a Routes budget belonged to. */
  function spied(viewer: string) {
    const rows = seed(viewer, "on");
    rows.feature_flags = [...rows.feature_flags, COMPASS_ON];
    const c = makeFakeClient(rows);
    const inBudget: Array<{ table: string; userId: string | null }> = [];
    const from = c.from.bind(c);
    c.from = (table: string) => { const b = currentRoutesRequestBudget(); if (b) inBudget.push({ table, userId: b.userId }); return from(table); };
    return { c, inBudget };
  }
  const tool = (c: unknown, viewer: string, name: string, args: Record<string, unknown>) =>
    executeCompassTool(c as never, viewer, { userId: viewer, blockedUserIds: [], blockerUserIds: [], mutedUserIds: [] } as never, name, { tripId: TRIP, ...args }) as Promise<any>;

  it("F5a. get_route_chain: the caller's OWN private stay keeps its name for them; another member sees only a slot", async () => {
    const own = await tool(spied(ANA).c, ANA, "get_route_chain", {});
    assert.ok(own.chain, `the chain was built: ${JSON.stringify(own).slice(0, 300)}`);
    assert.match(JSON.stringify(own), /Casa Segreta/, "built for nobody, the creator's own stay is withheld from her (VC4 R5)");
    const other = await tool(spied(CLEO).c, CLEO, "get_route_chain", {});
    assert.ok(other.chain);
    assert.doesNotMatch(JSON.stringify(other), SECRET);
  });
  it("F5b. get_route_chain: the read inside the Routes budget is the caller's (§82)", async () => {
    const { c, inBudget } = spied(ANA);
    await tool(c, ANA, "get_route_chain", {});
    assert.ok(inBudget.length > 0, "vacuity guard: the chain read ran inside a Routes budget");
    assert.deepEqual([...new Set(inBudget.map((x) => x.userId))], [ANA]);
  });
  it("F5c. get_freedom_windows: the read inside the Routes budget is the caller's (§82) — never nobody's", async () => {
    const { c, inBudget } = spied(CLEO);
    const r = await tool(c, CLEO, "get_freedom_windows", {});
    assert.ok(Array.isArray(r.windows), JSON.stringify(r).slice(0, 300));
    assert.ok(inBudget.some((x) => x.table === "trips"), "vacuity guard: the freedom read ran inside a Routes budget");
    assert.deepEqual([...new Set(inBudget.map((x) => x.userId))], [CLEO]);
  });
  it("F5d. simulate_plan: its freedom read inside the Routes budget is the caller's (§82)", async () => {
    const { c, inBudget } = spied(CLEO);
    const r = await tool(c, CLEO, "simulate_plan", { kind: "move_plan", targetId: DINNER, startsAt: iso(5), endsAt: iso(6) });
    assert.ok(r.simulation, JSON.stringify(r).slice(0, 300));
    assert.ok(inBudget.some((x) => x.table === "trips"), "vacuity guard: the freedom read ran inside a Routes budget");
    assert.deepEqual([...new Set(inBudget.map((x) => x.userId))], [CLEO]);
  });
});

describe("TR116 daily-brief visibility cache: a hidden plan loses its cached slot", () => {
  let scenarioNumber = 0;
  for (const layer of ["memory", "stored"] as const) {
    for (const change of ["private", "unread scope", "selection revoked"] as const) {
      it(`${layer}: ${change} invalidates a cached private-place slot`, async (context) => {
        const now = Date.UTC(2030, 0, ++scenarioNumber, 12);
        context.mock.timers.enable({ apis: ["Date"], now });
        const date = new Date().toISOString().slice(0, 10);
        const rows = seed(CLEO, "off");
        rows.feature_flags = change === "selection revoked"
          ? [{ flag: "trip_plan_selected_participants_enabled", enabled: true }]
          : [];
        Object.assign(rows.trips[0], { destination_city: null, destination_country: null });
        if (change === "selection revoked") {
          rows.trip_plan_items[0].privacy_scope = "selected_participants";
          rows.trip_plan_item_audience = [{ plan_item_id: HOTEL, trip_id: TRIP, member_id: CLEO }];
        }
        const client = makeFakeClient(rows);
        _setTestClient(client as never, true);
        _setTestServiceClient(client as never);
        const getBrief = async () => {
          const response = await call(harness.base, "GET", `/trips/${TRIP}/daily-brief?date=${date}`, CLEO);
          assert.equal(response.status, 200, JSON.stringify(response.body));
          return response.body as any;
        };

        const first = await getBrief();
        const slot = first.brief.planPreview.find((item: { id: string }) => item.id === HOTEL);
        assert.equal(slot?.title, "Private plan", "the initial brief actually carries the private-place slot");
        assert.equal(slot.startsAt, rows.trip_plan_items[0].starts_at);
        assert.doesNotMatch(JSON.stringify(first), SECRET);
        assert.equal(client._store.daily_briefs.length, 1, "the first build also populated the durable cache");

        if (layer === "stored") context.mock.timers.setTime(now + 86_400_001);
        client._observed.selects.length = 0;
        const unchanged = await getBrief();
        assert.equal(unchanged.fromCache, true, "unchanged permissions still use the cache");
        assert.equal(client._observed.selects.some((read) => read.table === "daily_briefs"), layer === "stored");
        assert.deepEqual(unchanged.brief.planPreview, first.brief.planPreview);

        if (change === "selection revoked") client._store.trip_plan_item_audience = [];
        else client._store.trip_plan_items[0].privacy_scope = change === "private" ? "private" : null;

        const narrowed = await getBrief();
        assert.doesNotMatch(JSON.stringify(narrowed), new RegExp(HOTEL));
        assert.ok(!narrowed.fromCache, "narrowing slot visibility must rebuild, not serve the old cached brief");
        assert.deepEqual(narrowed.brief.planPreview.map((item: { id: string }) => item.id), [DINNER]);
        assert.notEqual(narrowed.brief.privatePlanAccessKey, first.brief.privatePlanAccessKey);
        const stored = JSON.parse(client._store.daily_briefs[0].brief_json);
        assert.doesNotMatch(JSON.stringify(stored), new RegExp(HOTEL));
        const repeated = await getBrief();
        assert.equal(repeated.fromCache, true);
        assert.doesNotMatch(JSON.stringify(repeated), new RegExp(HOTEL));
      });
    }
  }

  it("an author's unchanged full access keeps their own cached plan", async (context) => {
    context.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2030, 0, ++scenarioNumber, 12) });
    const rows = seed(ANA, "off");
    rows.feature_flags = [];
    Object.assign(rows.trips[0], { destination_city: null, destination_country: null });
    const client = makeFakeClient(rows);
    _setTestClient(client as never, true);
    _setTestServiceClient(client as never);
    const first = await call(harness.base, "GET", `/trips/${TRIP}/daily-brief`, ANA);
    assert.equal(first.status, 200);
    assert.match(JSON.stringify(first.body), /Casa Segreta/);
    client._store.trip_plan_items[0].privacy_scope = "private";
    const narrowed = await call(harness.base, "GET", `/trips/${TRIP}/daily-brief`, ANA);
    assert.equal(narrowed.status, 200);
    assert.equal((narrowed.body as any).fromCache, true);
    assert.match(JSON.stringify(narrowed.body), /Casa Segreta/);
  });
});

// ── POST /route-plans STORES what the caller sends: title and coordinates of each stop ───────────────────────────
//
// The sheet keeps its own copy of the stops, so a request can still name a plan item that was withdrawn a moment ago.
// The door asks the plan read's own rule again, right before the write.
describe("POST /route-plans: a stop made from a plan item is stored only while the caller may see that item", () => {
  const ALREADY = { plans: 2, stops: 2 };
  const stop = (over: Record<string, unknown> = {}) => ({ title: "Casa Segreta", lat: HOTEL_LAT, lng: -9.13853, sourceType: "plan_item", sourceId: HOTEL, ...over });
  const other = { title: "Bakery", lat: 38.72, lng: -9.15, sourceType: "discovery", sourceId: "bakery" };
  async function create(viewer: string, o: { scenario?: Scenario; hotel?: Record<string, unknown>; stops?: unknown[]; tripId?: string | null; errors?: FakeDbOptions["errors"]; mutate?: (db: Record<string, Rows>) => void } = {}) {
    const db = seed(viewer, o.scenario ?? "on", o.hotel);
    o.mutate?.(db);
    const c = makeFakeClient(db, { errors: { ...(o.scenario === "unread" ? UNREAD_GRANTS.errors : {}), ...o.errors } });
    _setTestClient(c as never, true);
    _setTestServiceClient(c as never);
    const r = await call(harness.base, "POST", "/route-plans", viewer, { ...(o.tripId === null ? {} : { tripId: o.tripId ?? TRIP }), stops: o.stops ?? [stop(), other] });
    return { status: r.status, body: r.body as any, plans: c._store.route_plans.length - ALREADY.plans, stops: c._store.route_stops.length - ALREADY.stops, stored: (c._store.route_stops as Rows).slice(ALREADY.stops) };
  }
  const refused = (r: Awaited<ReturnType<typeof create>>, why: string) => {
    assert.deepEqual([r.status, r.body.reason, r.plans, r.stops], [409, "TRIP_IDENTITY_STOP_NOT_IN_PLAN", 0, 0], `${why}: ${JSON.stringify(r.body)}`);
    assert.doesNotMatch(JSON.stringify(r.body), new RegExp(`${SECRET.source}|Bakery|${HOTEL}|private|hidden|shared|removed`, "i"), why);
  };
  const retry = (r: Awaited<ReturnType<typeof create>>, why: string) => {
    assert.deepEqual([r.status, r.body.error, r.body.retryable, r.plans, r.stops], [503, "degraded_unavailable", true, 0, 0], `${why}: ${JSON.stringify(r.body)}`);
    assert.doesNotMatch(JSON.stringify(r.body), new RegExp(`${SECRET.source}|Bakery|${HOTEL}`), why);
  };
  // The rule itself, without the operational-projections gate, which is closed wherever this runs today.
  const gateOff = (db: Record<string, Rows>) => { db.feature_flags = db.feature_flags.filter((f) => f.flag !== "trip_operational_projections_enabled"); };

  it("CONTROL: the creator, a person it is shared with, and any crew member of an open stop get their route", async () => {
    assert.deepEqual(await create(ANA, { mutate: gateOff }).then((r) => [r.status, r.plans, r.stops]), [201, 1, 2]);
    assert.deepEqual(await create(BEN, { mutate: gateOff }).then((r) => [r.status, r.plans, r.stops]), [201, 1, 2]);
    assert.deepEqual(await create(CLEO, { mutate: gateOff, hotel: { location_is_private: false } }).then((r) => [r.status, r.plans, r.stops]), [201, 1, 2]);
  });
  it("a private place, a plan set to its author only, and a stop taken out of the plan are refused and nothing is stored", async () => {
    refused(await create(CLEO, { mutate: gateOff }), "another member's private place");
    refused(await create(ORGANIZER, { mutate: gateOff }), "the organizer");
    refused(await create(BEN, { mutate: gateOff, scenario: "off" }), "sharing is off");
    refused(await create(BEN, { mutate: gateOff, hotel: { location_is_private: false, privacy_scope: "private" } }), "only its author");
    refused(await create(ANA, { mutate: gateOff, hotel: { removed_at: "2026-10-05T00:00:00Z" } }), "taken out");
  });
  it("the same answer with the operational gate open, which compares ids only", async () => {
    const r = await create(CLEO, { stops: [stop(), { ...stop(), title: "Dinner", sourceId: DINNER }] });
    refused(r, "gate open");
  });
  it("an item of another trip, or an id that is no item, is refused; leaving the trip out does not avoid the check", async () => {
    const elsewhere = "aaaaaaaa-0000-4000-8000-00000000000e";
    const alsoElsewhere = (db: Record<string, Rows>) => { gateOff(db); db.trips.push({ ...db.trips[0], id: elsewhere, owner_id: CLEO }); };
    refused(await create(CLEO, { mutate: alsoElsewhere, tripId: elsewhere, hotel: { location_is_private: false } }), "another trip's item");
    refused(await create(CLEO, { mutate: gateOff, stops: [stop({ sourceId: "no-such-item" }), other] }), "no item");
    refused(await create(CLEO, { mutate: gateOff, stops: [stop({ sourceId: "no-such-item" }), other], tripId: null }), "no item, no trip");
    refused(await create(CLEO, { mutate: gateOff, tripId: null }), "private, no trip");
    refused(await create(GEM_AUTHOR, { mutate: gateOff, tripId: null, hotel: { location_is_private: false } }), "not on the item's trip");
    assert.equal((await create(CLEO, { mutate: gateOff, tripId: null, hotel: { location_is_private: false } })).status, 201, "CONTROL: an open stop without a trip");
  });
  it("a check that cannot be read asks to try again and stores nothing", async () => {
    const down = { message: "unavailable", code: "57P01", ops: ["select" as const] };
    retry(await create(BEN, { mutate: gateOff, scenario: "unread" }), "the shares");
    retry(await create(BEN, { mutate: gateOff, errors: { trip_plan_items: down } }), "the plan");
    retry(await create(BEN, { mutate: gateOff, tripId: null, errors: { trip_plan_items: down } }), "the plan, no trip");
    retry(await create(BEN, { errors: { trip_plan_item_audience: down }, hotel: { location_is_private: false, privacy_scope: "selected_participants" },
      mutate: (db) => { gateOff(db); db.feature_flags.push({ flag: "trip_plan_selected_participants_enabled", enabled: true }); } }), "the selected people");
  });
  it("an item that was moved or renamed is stored as the plan has it, not as the request has it; other stops stay as sent", async () => {
    const moved = { location_is_private: false, title: "Restaurant B", lat: 38.75, lng: -9.2 };
    for (const tripId of [TRIP, null]) for (const sourceId of [HOTEL, HOTEL.toUpperCase()]) {
      const r = await create(CLEO, { mutate: gateOff, tripId, hotel: moved, stops: [stop({ sourceId }), other] });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const byType = (type: string) => r.stored.filter((row) => row.source_type === type).map((row) => [row.title, row.structured_location]);
      assert.deepEqual(byType("plan_item"), [["Restaurant B", { label: "Restaurant B", lat: 38.75, lng: -9.2 }]]);
      assert.deepEqual(byType("discovery"), [["Bakery", { label: "Bakery", lat: other.lat, lng: other.lng }]]);
      assert.doesNotMatch(JSON.stringify([r.stored, r.body]), /Casa Segreta|38\.70417|-9\.13853/, "nothing of the older copy is kept");
    }
    const [leg] = (await create(CLEO, { mutate: gateOff, hotel: moved })).body.legs as Array<{ distanceMeters: number }>;
    assert.ok(leg!.distanceMeters > 4000, `measured from the new place, not the old one (1.9 km): ${leg!.distanceMeters}`);
  });
  it("an item whose place was taken away is refused, and the place in the request is not stored", async () => {
    refused(await create(CLEO, { mutate: gateOff, hotel: { location_is_private: false, lat: null, lng: null } }), "no place any more");
    refused(await create(ANA, { mutate: gateOff, hotel: { lat: null, lng: null } }), "its own creator");
  });
  it("an app that sends no plan item id gets its route as before", async () => {
    const older = await create(CLEO, { mutate: gateOff, stops: [stop({ title: "Museum", sourceId: undefined }), other], errors: { trip_plan_items: { message: "unavailable", code: "57P01", ops: ["select"] } } });
    assert.deepEqual([older.status, older.plans, older.stops], [201, 1, 2]);
  });
});

describe("GET plan, Today and the offline bundle say when it could not be checked what was shared with the reader", () => {
  const down = (table: string): FakeDbOptions => ({ errors: { [table]: { message: "connection reset", code: "08006", ops: ["select"] } } });
  const signs: Array<[string, (body: any) => unknown, unknown, unknown]> = [
    ["plan-list", (b) => b.incomplete, true, undefined],
    ["today", (b) => (b.projection ?? b).unreadSources, ["trip_private_anchor_shares"], []],
    ["offline-bundle", (b) => typeof b.bundle.notCarried.plans, "string", "undefined"],
  ];
  async function answer(name: string, viewer: string, options: FakeDbOptions = {}, scenario: Scenario = "on", hotel: Record<string, unknown> = {}, edit: (rows: Record<string, Rows>) => void = () => {}) {
    const rows = seed(viewer, scenario, hotel); edit(rows);
    const c = makeFakeClient(rows, options);
    _setTestClient(c as never, true); _setTestServiceClient(c as never);
    const p = PATHS.find((x) => x.name === name)!;
    const r = await call(harness.base, p.method, p.path, viewer);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as any;
  }
  for (const [name, sign, unread, complete] of signs) {
    for (const table of ["blocks", "trip_private_anchor_shares"]) {
      it(`${name}: ${table} cannot be read: the plan is answered, the place is withheld, and the answer says so`, async () => {
        const body = await answer(name, BEN, down(table));
        assert.doesNotMatch(JSON.stringify(body), SECRET);
        assert.match(JSON.stringify(body), /Dinner|unreadSources/, "the rest of the plan is there");
        assert.deepEqual(sign(body), unread);
      });
    }
    it(`${name}: nothing is said when it was read, when nothing was withheld, or when no share could open it`, async () => {
      assert.match(JSON.stringify(await answer(name, BEN)), SECRET);
      assert.deepEqual(sign(await answer(name, BEN)), complete, "shared and shown");
      assert.deepEqual(sign(await answer(name, CLEO)), complete, "never shared: that is certain");
      assert.deepEqual(sign(await answer(name, BEN, down("blocks"), "off")), complete, "sharing is off");
      assert.deepEqual(sign(await answer(name, ANA, down("trip_private_anchor_shares"))), complete, "her own place");
      assert.deepEqual(sign(await answer(name, BEN, down("trip_private_anchor_shares"), "on", { location_is_private: false })), complete, "no private place");
      assert.deepEqual(sign(await answer(name, BEN, down("trip_private_anchor_shares"), "on", { privacy_scope: "private" })), complete, "a plan kept from Ben is not hinted at");
    });
  }
  it("a selection that could not be read is said, whether or not there is one", async () => {
    const on = (rows: Record<string, Rows>) => { rows.feature_flags!.push({ flag: "trip_plan_selected_participants_enabled", enabled: true }); };
    for (const privacy_scope of ["crew", "selected_participants"]) {
      const at = (name: string) => answer(name, CLEO, down("trip_plan_item_audience"), "on", { privacy_scope }, on);
      assert.equal((await at("plan-list")).incomplete, true);
      const today = await at("today");
      assert.deepEqual((today.projection ?? today).unreadSources, ["trip_plan_item_audience"]);
      assert.equal(typeof (await at("offline-bundle")).bundle.notCarried.plans, "string");
    }
  });
});
