/**
 * "Private" on the Compass Preferences page, seen by a SECOND person: what was
 * saved before the page wrote to location_preferences, what is saved now, and
 * the way back.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { _clearTestClient } from "../lib/http.js";
import { _clearMapTravelersCache, listMapTravelers } from "../lib/mapTravelers.js";
import { readDiscoveryInvisiblePeople } from "../lib/discoveryPeoplePrivacy.js";
import { readCircleLocations } from "../lib/circleLocationsRead.js";
import { withPrivateCopy } from "../lib/locationPrivateCopy.js";
import { publishableUserIds } from "../services/airport/LayoverPrivacyGuard.js";
import { whoLetsOthersSee } from "../services/location/locationSharingAllowed.js";
import { isSharingActive, loadPreferences } from "../services/location/LocationPermissionService.js";
import { NotificationPrivacyGuard } from "../services/notifications/NotificationPrivacyGuard.js";
import { availabilityWithheldOwners } from "../services/telegraph/availabilityInvisibility.js";
import { loadReachablePeople } from "../services/telegraph/reachablePeopleQuery.js";
import locationPreferencesRouter from "../routes/locationPreferences.js";
import { choose, chooseElsewhere, HOST, look, makeWorld, VIEWER } from "./helpers/secondPerson.js";

const at = { lat: 38.72, lng: -9.14 };
const seenNow = () => new Date().toISOString();
const world = (location: object[] = [{ user_id: HOST, location_mode: "nearby", sharing_paused: false, trusted_circle_share: true }]) => makeWorld({
  user_location_state: [VIEWER, HOST].map((user_id) => ({ user_id, ...at, city: "Lisbon", country: "Portugal", last_known_at: seenNow(), updated_at: seenNow() })),
  location_preferences: location,
  circle_invites: [{ owner_id: VIEWER, recipient_id: HOST, status: "accepted" }],
  circle_memberships: [{ user_id: VIEWER, other_id: HOST, status: "accepted" }, { user_id: HOST, other_id: VIEWER, status: "accepted" }],
});
const onMap = async (db: any) => (await listMapTravelers(db, { viewerId: VIEWER, ...at, radiusKm: 5, blockedSet: new Set() }))?.some((one) => one.id === HOST) ?? null;
const notice = (db: any, eventType: string, category: string) => new NotificationPrivacyGuard(db).sanitise("t", "b", { recipientId: VIEWER, senderId: HOST, category, eventType } as any);

/** Every reader of location_preferences that decides what others see. True: HOST is seen. */
async function seenBy(db: any) {
  _clearMapTravelersCache();
  const invisible = await readDiscoveryInvisiblePeople(db, [HOST], VIEWER), circle = await readCircleLocations(db, VIEWER, { blockedSet: new Set() });
  const withheld = await availabilityWithheldOwners([HOST], db), layover = await publishableUserIds(db, [HOST]);
  return {
    map: await onMap(db) === true,
    discovery: invisible.ok && !invisible.hidden.has(HOST),
    circle: circle.ok && circle.locations.some((one) => one.userId === HOST),
    availability: withheld !== null && !withheld.has(HOST),
    layover: layover.kind === "read" && layover.value.allowed.includes(HOST),
    crew: (await whoLetsOthersSee(db, [HOST]))?.has(HOST) ?? false,
    own: isSharingActive(await loadPreferences(db, HOST)),
  };
}
const everywhere = (seen: boolean) => ({ map: seen, discovery: seen, circle: seen, availability: seen, layover: seen, crew: seen, own: seen });
afterEach(() => { _clearTestClient(); _clearMapTravelersCache(); });

describe("the page's Private hides the person from others", () => {
  it("saved before, while the location settings still said sharing", async () => {
    const db = world();
    assert.deepEqual(await seenBy(db), everywhere(true));
    chooseElsewhere(db, { location_privacy_mode: "private" });
    assert.deepEqual(await seenBy(db), everywhere(false));
  });

  it("also without any row of location settings", async () => {
    const db = world([]);
    assert.deepEqual(await seenBy(db), { ...everywhere(true), circle: false }, "the circle needs a yes of its own");
    chooseElsewhere(db, { location_privacy_mode: "private" });
    assert.deepEqual(await seenBy(db), everywhere(false));
  });

  it("saved now, and switched back", async () => {
    const db = world();
    await choose(db, { location_privacy_mode: "private" });
    assert.equal(db.tables.location_preferences![0]!.sharing_paused, true);
    db.tables.compass_user_preferences = [];
    assert.deepEqual(await seenBy(db), everywhere(false), "the real setting hides on its own");
    await choose(db, { location_privacy_mode: "full_sharing" });
    assert.deepEqual(await seenBy(db), everywhere(true));
  });

  it("'city only' and 'full sharing' in the old copy change nothing", async () => {
    for (const location_privacy_mode of ["city_only", "full_sharing", null]) {
      const db = world(); chooseElsewhere(db, { location_privacy_mode });
      assert.deepEqual(await seenBy(db), everywhere(true), String(location_privacy_mode));
      db.tables.location_preferences![0]!.sharing_paused = true;
      assert.deepEqual(await seenBy(db), everywhere(false), `${location_privacy_mode}, paused`);
    }
  });

  it("a copy that cannot be read shows nobody", async () => {
    const db = world(); db.unreadable.add("compass_user_preferences");
    assert.deepEqual(await seenBy(db), everywhere(false));
    assert.equal(await onMap(db), null, "refused, not an empty map");
  });

  it("a map that another process still has in its cache lets go at once", async () => {
    const db = world(); _clearMapTravelersCache();
    assert.equal(await onMap(db), true);
    chooseElsewhere(db, { location_privacy_mode: "private" });
    assert.equal(await onMap(db), false);
    await choose(db, { location_privacy_mode: "full_sharing" });
    assert.equal(await onMap(db), true);
    const precision = async () => (await listMapTravelers(db as any, { viewerId: VIEWER, ...at, radiusKm: 5, blockedSet: new Set() }))![0]!.precision;
    assert.equal(await precision(), "area");
    db.tables.location_preferences![0]!.location_mode = "city_only";
    assert.equal(await precision(), "city", "nor does it stay more precise than allowed");
  });

  it("holds back the notice that somebody is near, never a safety alert", async () => {
    const db = world();
    const presence = "location.nearby_traveler";
    const blocked = async (type: string, category: string) => (await notice(db, type, category)).blocked;
    assert.deepEqual([await blocked(presence, "location"), await blocked("safe_return.alert", "safe_return")], [false, false]);
    chooseElsewhere(db, { location_privacy_mode: "private" });
    assert.deepEqual([await blocked(presence, "location"), await blocked("safe_return.alert", "safe_return")], [true, false]);
    db.unreadable.add("compass_user_preferences");
    assert.deepEqual([await blocked(presence, "location"), await blocked("safe_return.alert", "safe_return")], [true, false]);
  });

  it("a list keeps its other people, and an empty 404 stays no answer", async () => {
    const db = world(); chooseElsewhere(db, { location_privacy_mode: "private" });
    const read = async (own: object) => withPrivateCopy(db as any, [HOST, VIEWER], Promise.resolve(own as any));
    assert.deepEqual((await read({ data: [{ user_id: VIEWER, sharing_paused: false }], error: null })).data,
      [{ user_id: VIEWER, sharing_paused: false }, { user_id: HOST, sharing_paused: true }]);
    assert.equal((await read({ data: null, error: null })).data, null);
  });
});

describe("the location settings tell the same", () => {
  const mine = (db: any, init?: object) => look(db, locationPreferencesRouter, "/me/location-preferences", init);
  it("shows an old Private as paused, and only switching sharing on ends it", async () => {
    const db = world([{ user_id: VIEWER, location_mode: "city_only", sharing_paused: false }]);
    chooseElsewhere(db, { location_privacy_mode: "private" }, VIEWER);
    assert.equal((await mine(db)).sharingPaused, true);
    await mine(db, { method: "PATCH", body: { locationMode: "nearby" } });
    assert.equal((await mine(db)).sharingPaused, true, "another mode is not switching on");
    await mine(db, { method: "PATCH", body: { sharingPaused: false } });
    assert.equal((await mine(db)).sharingPaused, false);
    assert.equal((await whoLetsOthersSee(db as any, [VIEWER]))?.has(VIEWER), true);
  });
  it("still open when only the copy of the Compass page is unread, and say so; the settings themselves must be read", async () => {
    const db = world([{ user_id: VIEWER, location_mode: "nearby", sharing_paused: false }]);
    assert.equal((await mine(db)).compassCopyUnknown, undefined);
    db.unreadable.add("compass_user_preferences");
    const seen = await mine(db);
    assert.deepEqual([seen.locationMode, seen.sharingPaused, seen.compassCopyUnknown], ["nearby", false, true]);
    await mine(db, { method: "PATCH", body: { sharingPaused: true } });
    assert.equal((await mine(db)).sharingPaused, true, "the switch can be reached");
    assert.equal((await whoLetsOthersSee(db as any, [VIEWER]))?.has(VIEWER) ?? false, false, "others still see nothing");
    db.unreadable.add("location_preferences");
    assert.ok((await mine(db)).error);
  });
});

describe("Show me in Nearby Travelers", () => {
  const nearby = async (db: any) => {
    const read = await loadReachablePeople(db, { viewerId: VIEWER, nowMs: Date.now(),
      resolveRelationship: async () => ({ allowed: true, reason: "circle", relationship_context: "circle", degraded: false }) as any });
    return read.ok ? read.people.some((one) => one.personId === HOST) : null;
  };
  const ready = () => { const db = world(); db.tables.quick_availability_status = [{ user_id: HOST, status: "free_now", expires_at: null }]; db.tables.user_availability = [{ user_id: HOST, open_to_meet: true }]; return db; };

  it("off: not on the map, also from a cache, and not in the nearby list; on again: back", async () => {
    const db = ready(); _clearMapTravelersCache();
    assert.deepEqual([await onMap(db), await nearby(db)], [true, true]);
    chooseElsewhere(db, { visibility_sub_controls: { show_in_nearby: false } });
    assert.deepEqual([await onMap(db), await nearby(db)], [false, false]);
    await choose(db, { visibility_sub_controls: { show_in_nearby: true } });
    assert.deepEqual([await onMap(db), await nearby(db)], [true, true]);
    await choose(db, { visibility_sub_controls: { recommend_crew: false, recommend_events: false } });
    assert.deepEqual([await onMap(db), await nearby(db)], [true, true], "the other switches do not hide");
  });
  it("unread: refused", async () => {
    const db = ready(); db.unreadable.add("compass_user_preferences"); _clearMapTravelersCache();
    assert.deepEqual([await onMap(db), await nearby(db)], [null, null]);
  });
});
