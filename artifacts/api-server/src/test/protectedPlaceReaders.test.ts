/**
 * "These areas suppress your location": somebody inside one of their own protected places (home, work, school) is shown to
 * nobody, by any reader that hands out a position or something named or measured from it. Here: the trusted circle's map,
 * the reachable people, the trip crew's map and the city beside a message request. The layover crew is in
 * layoverCrewLocationRoute.test.ts, the public map and "Locate friends" in their own files.
 *
 * A Safe Return that the person shares is the exception: whoever watches over the way home still sees the area.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/protectedPlaceReaders.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { CrewMapUnavailableError, getCrewMap } from "../domain/trips/services/TripCrewLocationService.js";
import { readCircleLocations } from "../lib/circleLocationsRead.js";
import { _setTestClient } from "../lib/http.js";
import { insideOwnProtectedPlaces } from "../lib/mapPersonalProtection.js";
import { clearProtectedZoneCache } from "../lib/protectedZoneStore.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import messagingRouter from "../routes/messaging.js";
import { loadReachablePeople } from "../services/telegraph/reachablePeopleQuery.js";
import { crewStore, type CrewStore } from "./helpers/crewStore.js";

const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", ANA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", BEN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TRIP = "11111111-1111-4111-8111-111111111111", PLACES = "map_personal_protected_places", STATE = "user_location_state";
const HOME = { lat: 41.15, lng: -8.61 }, AWAY = { lat: 41.4, lng: -8.3 };
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const place = (owner_user_id: string, over: object = {}) => ({ id: `p-${owner_user_id.slice(0, 4)}`, owner_user_id, category: "home", center_lat: 41.15, center_lng: -8.61, radius_meters: 1500, ...over });
const fix = (user_id: string, at: object = HOME) => ({ user_id, city: "Porto", district: "Bonfim", country: "PT", source: "gps", accuracy_meters: 10, updated_at: ago(60_000), last_known_at: ago(60_000), ...at });

/** Ana and Ben share with everybody who may see anything here, from the same spot. Only Ana ever protects it. */
function world(over: Record<string, any[]> = {}): CrewStore {
  return crewStore({
    feature_flags: [{ flag: "trip_crew_map_enabled", enabled: true }],
    profiles: [ME, ANA, BEN].map((id) => ({ id, handle: id.slice(0, 4), username: id.slice(0, 4), name: "N", account_status: "active", user_account_states: [] })),
    circle_memberships: [ANA, BEN].map((other_id) => ({ user_id: ME, other_id })),
    circle_invites: [ANA, BEN].map((recipient_id) => ({ owner_id: ME, recipient_id, status: "accepted" })),
    location_preferences: [ME, ANA, BEN].map((user_id) => ({ user_id, location_mode: "nearby", sharing_paused: false, discovery_visibility: "everyone", trusted_circle_share: true })),
    trips: [{ id: TRIP, owner_id: ME, status: "active", end_date: null, timezone: null, title: "Porto" }],
    trip_members: [ANA, BEN].map((user_id) => ({ trip_id: TRIP, user_id, role: "member", status: "accepted" })),
    trip_crew_location_preferences: [ANA, BEN].map((user_id) => ({ trip_id: TRIP, user_id, default_visibility: "neighborhood", ghost_mode_enabled: false, share_arrival_status: true, share_safe_return_status: true, updated_at: ago(60_000) })),
    message_requests: [ANA, BEN].map((sender_id, i) => ({ id: `r-${i}`, sender_id, recipient_id: ME, status: "pending", preview_text: "Hi", created_at: ago(60_000) })),
    [STATE]: [fix(ME), fix(ANA), fix(BEN)], ...over,
  }, { me: ME });
}

let server: http.Server, base = "";
before(async () => {
  const app = express();
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use("/api", messagingRouter);
  await new Promise<void>((ok) => { server = app.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${(server.address() as any).port}/api`; ok(); }); });
});
after(() => new Promise<void>((ok) => server.close(() => ok())));
beforeEach(() => clearProtectedZoneCache());

const reachable = (store: CrewStore) => loadReachablePeople(store.client, {
  viewerId: ME, nowMs: Date.now(),
  resolveRelationship: async () => ({ allowed: true, verdict: "allowed", relationship_context: { isFriend: false, senderFollowsRecipient: false, recipientFollowsSender: false, sharedTrip: true, sharedCircle: true } }) as any,
});

/** Who of Ana and Ben is shown at a place by each reader. "refused": it says that it could not tell. */
const READERS: Array<[string, (store: CrewStore) => Promise<string[] | "refused">, unread: string[] | "refused"]> = [
  ["the trusted circle's map", async (store) => {
    const read = await readCircleLocations(store.client, ME);
    if (!read.ok) { assert.equal(read.stage, "protected_places"); return "refused"; }
    return read.locations.map((l) => l.userId);
  }, "refused"],
  ["the reachable people", async (store) => {
    const read = await reachable(store);
    if (!read.ok) { assert.equal(read.stage, "protected_zones"); return "refused"; }
    return read.people.filter((p) => p.proximity.bucket !== "unknown").map((p) => p.personId);
  }, "refused"],
  ["the trip crew's map", async (store) => {
    try {
      const { members } = await getCrewMap(store.client, TRIP, ME);
      for (const card of members) assert.doesNotMatch(JSON.stringify(card), /"lat"|"lng"/, "no card carries a coordinate");
      return members.filter((m) => m.areaLabel !== null).map((m) => m.userId);
    } catch (err) {
      assert.ok(err instanceof CrewMapUnavailableError, String(err));
      return "refused";
    }
  }, "refused"],
  ["the city beside a message request", async (store) => {
    _setTestClient(store.client, true); _setTestServiceClient(store.client);
    const res = await fetch(`${base}/me/message-requests`, { headers: { authorization: "Bearer me" } });
    const { requests } = (await res.json()) as { requests: any[] };
    assert.equal(requests.length, 2, "both requests are listed");
    return requests.filter((r) => r.sender.city !== null).map((r) => r.sender.id);
  }, []],
];

for (const [name, read, unread] of READERS) describe(name, () => {
  const shown = async (store: CrewStore) => { const ids = await read(store); return ids === "refused" ? ids : [...ids].sort(); };

  it("without protected places both are shown", async () => assert.deepEqual(await shown(world()), [ANA, BEN]));
  for (const category of ["home", "work", "school"]) it(`${category}: whoever is inside their own is not shown, and the other person at the same spot is`, async () => {
    assert.deepEqual(await shown(world({ [PLACES]: [place(ANA, { category })] })), [BEN]);
  });
  it("outside it the person is shown as before", async () => {
    assert.deepEqual(await shown(world({ [PLACES]: [place(ANA)], [STATE]: [fix(ME), fix(ANA, AWAY), fix(BEN)] })), [ANA, BEN]);
  });
  it("a place that cannot be understood counts as one that the person is in", async () => {
    assert.deepEqual(await shown(world({ [PLACES]: [place(ANA, { radius_meters: null })], [STATE]: [fix(ME), fix(ANA, AWAY), fix(BEN)] })), [BEN]);
  });
  it("when the places cannot be read, nobody is shown", async () => {
    for (const way of ["fails", "silent"] as const) {
      const store = world({ [PLACES]: [place(ANA)] }); store[way] = (q) => q.table === PLACES;
      assert.deepEqual(await shown(store), unread, way);
    }
  });
});

describe("what it leaves alone", () => {
  it("the card of somebody at home is that of somebody without a position on file, and says nothing of a protected place", async () => {
    const card = async (over: Record<string, any[]>) => (await getCrewMap(world(over).client, TRIP, ME)).members.find((m) => m.userId === ANA)!;
    const home = await card({ [PLACES]: [place(ANA)] });
    assert.deepEqual(home, await card({ [STATE]: [fix(ME), fix(BEN)] }));
    assert.deepEqual([home.areaLabel, home.updatedAt, home.observedAt, home.freshness], [null, null, null, null]);
  });
  it("a Safe Return that the person shares with the crew keeps its area, also at home", async () => {
    const running = { safe_return_sessions: [{ id: "s", user_id: ANA, trip_id: TRIP, status: "active" }], [PLACES]: [place(ANA)] };
    const card = async (over: Record<string, any[]>) => { const m = (await getCrewMap(world(over).client, TRIP, ME)).members.find((c) => c.userId === ANA)!; return [m.statusLabel, m.areaLabel]; };
    assert.deepEqual(await card(running), ["safe_return_active", "Bonfim, Porto"]);
    const kept = world().tables.trip_crew_location_preferences!.map((p) => ({ ...p, share_safe_return_status: false }));
    assert.deepEqual(await card({ ...running, trip_crew_location_preferences: kept }), ["neighborhood", null], "one that is not shared with the crew is no reason to show the area");
  });
  it("the viewer's own entry in the circle stays", async () => {
    const read = await readCircleLocations(world({ circle_memberships: [{ user_id: ME, other_id: ME }], circle_invites: [{ owner_id: ME, recipient_id: ME, status: "accepted" }], [PLACES]: [place(ME)] }).client, ME);
    assert.deepEqual(read.ok && read.locations.map((l) => l.userId), [ME]);
  });
  it("a viewer at home gets no distance to anybody, as inside any other protected zone", async () => {
    const read = await reachable(world({ [PLACES]: [place(ME)] }));
    assert.ok(read.ok);
    assert.deepEqual(read.people.filter((p) => p.proximity.bucket !== "unknown"), []);
  });
});

describe("insideOwnProtectedPlaces", () => {
  const ask = async (row: object) => [...(await insideOwnProtectedPlaces(world({ [PLACES]: [place(ANA)] }).client, [{ user_id: ANA, ...row }]))!];
  it("compares numbers and numbers in words, and does not take half a position for one outside", async () => {
    assert.deepEqual(await ask(HOME), [ANA]);
    assert.deepEqual(await ask({ lat: "41.15", lng: "-8.61" }), [ANA]);
    assert.deepEqual(await ask({ lat: 41.4, lng: null }), [ANA]);
    assert.deepEqual(await ask(AWAY), []);
    assert.deepEqual(await ask({ lat: null, lng: null }), [], "a row without a position names a place only");
  });
});
