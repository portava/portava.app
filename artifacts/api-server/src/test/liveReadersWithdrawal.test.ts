/**
 * What ends the view of somebody's position for a SECOND person, at the readers that serve a stored position:
 * the travelers on the map, the circle's locations, the people nearby in Telegraph and Locate My Friends.
 *
 * A ban or a suspension is a row of user_account_states and stands nowhere else (lib/accountStateGate.ts). A reader that
 * looks only at profiles.account_status therefore shows a banned person as before.
 *
 * Which reader is proved where: docs/qualification/live-share-readers.md
 *
 * Run: node --import tsx/esm --test src/test/liveReadersWithdrawal.test.ts
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { _clearTestClient } from "../lib/http.js";
import { readCircleLocations } from "../lib/circleLocationsRead.js";
import { readSessionForViewer } from "../lib/locateFriendsSession.js";
import { _clearMapTravelersCache, listMapTravelers } from "../lib/mapTravelers.js";
import { loadReachablePeople } from "../services/telegraph/reachablePeopleQuery.js";
import { HOST, makeWorld, person, VIEWER } from "./helpers/secondPerson.js";

const at = { lat: 38.72, lng: -9.14 }, SESSION = "00000000-0000-4000-8000-0000000000c1";
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString(), HOUR = 3_600_000;

/** HOST shares with everybody who may see it: on the map, with the circle, nearby and in a Locate session. */
function world(host: object = {}) {
  _clearMapTravelersCache();
  return makeWorld({
    profiles: [person(VIEWER, { user_account_states: [] }), person(HOST, { user_account_states: [], ...host })],
    user_location_state: [VIEWER, HOST].map((user_id) => ({ user_id, ...at, city: "Lisbon", country: "Portugal", last_known_at: iso(), updated_at: iso() })),
    location_preferences: [{ user_id: HOST, location_mode: "nearby", sharing_paused: false, trusted_circle_share: true }],
    circle_invites: [{ owner_id: VIEWER, recipient_id: HOST, status: "accepted" }],
    circle_memberships: [{ user_id: VIEWER, other_id: HOST, status: "accepted" }, { user_id: HOST, other_id: VIEWER, status: "accepted" }],
    quick_availability_status: [{ user_id: HOST, status: "free_now", expires_at: null }], user_availability: [{ user_id: HOST, open_to_meet: true }],
    locate_friends_sessions: [{ id: SESSION, group_scope_kind: "circle", group_scope_id: "c-1", created_by: VIEWER, started_at: iso(-60_000), expires_at: iso(HOUR), ended_at: null, ceiling: "precise", label: null }],
    locate_friends_members: [VIEWER, HOST].map((user_id) => ({ session_id: SESSION, user_id, opted_in_at: iso(-60_000), consent_source: "group_join", left_at: null })),
    locate_friends_positions: [{ session_id: SESSION, user_id: HOST, rung: "network_location", precision: "precise", ...at, proximity_bucket: null, checkpoint_label: null, observed_at: iso(-30_000), expires_at: iso(HOUR) }],
  });
}

const onMap = async (db: any) => (await listMapTravelers(db, { viewerId: VIEWER, ...at, radiusKm: 5, blockedSet: new Set() }))?.some((one) => one.id === HOST) ?? "unread";
const READERS: Record<string, (db: any) => Promise<boolean | "unread">> = {
  "the travelers on the map": onMap,
  "the circle's locations": async (db) => { const r = await readCircleLocations(db, VIEWER, { blockedSet: new Set() }); return r.ok ? r.locations.some((one) => one.userId === HOST) : "unread"; },
  "the people nearby in Telegraph": async (db) => {
    const r = await loadReachablePeople(db, { viewerId: VIEWER, nowMs: Date.now(), resolveRelationship: async () => ({ allowed: true, reason: "circle", relationship_context: "circle", degraded: false }) as any });
    return r.ok ? r.people.some((one) => one.personId === HOST) : "unread";
  },
  "Locate My Friends": async (db) => { const r = await readSessionForViewer(db, SESSION, VIEWER, Date.now()); return r.status === "ok" ? r.members.some((one) => one.memberId === HOST) : "unread"; },
};
afterEach(() => { _clearTestClient(); _clearMapTravelersCache(); });

/** The list of a map window is kept for 20 seconds. What the person changes meanwhile, or somebody decides about them, counts at the next look. */
describe("the travelers on the map, from the kept list", () => {
  const host = (db: any) => db.tables.profiles.find((row: any) => row.id === HOST);
  const CHANGES: Array<[string, (db: any) => void]> = [
    ["they are banned", (db) => { host(db).user_account_states = [{ state: "banned", expires_at: null }]; }],
    ["they ask for deletion", (db) => { host(db).account_status = "deactivated"; }],
    ["they make their profile private", (db) => { host(db).is_private = true; }],
    ["they switch location sharing off", (db) => { db.tables.user_privacy_settings = [{ user_id: HOST, allow_location_sharing: false }]; }],
    ["they do not want to be discovered", (db) => { db.tables.profile_privacy_settings = [{ user_id: HOST, allow_profile_discovery: false }]; }],
    ["they pause sharing", (db) => { db.tables.location_preferences[0].sharing_paused = true; }],
  ];
  for (const [what, change] of CHANGES) it(`${what}: gone at the next look`, async () => {
    const db = world();
    assert.equal(await onMap(db), true);
    change(db);
    assert.equal(await onMap(db), false);
  });

  it("whether they still want to be shown cannot be read: refused", async () => {
    for (const table of ["profiles", "user_privacy_settings", "profile_privacy_settings", "location_preferences"]) {
      const db = world();
      assert.equal(await onMap(db), true);
      db.unreadable.add(table);
      assert.equal(await onMap(db), "unread", table);
    }
  });
});

const CLOSED: Array<[string, object]> = [
  ["banned", { user_account_states: [{ state: "banned", expires_at: null }] }],
  ["suspended", { user_account_states: [{ state: "suspended", expires_at: iso(HOUR) }] }],
  ["deactivated", { account_status: "deactivated" }],
  ["being deleted", { account_status: "pending_deletion" }],
];

for (const [name, sees] of Object.entries(READERS)) describe(`${name}: the account of the person who shares`, () => {
  it("control: an open account is seen, also after a suspension that is over", async () => {
    assert.equal(await sees(world()), true);
    assert.equal(await sees(world({ user_account_states: [{ state: "suspended", expires_at: iso(-1000) }] })), true);
  });

  for (const [what, host] of CLOSED) it(`${what}: not seen`, async () => { assert.equal(await sees(world(host)), false); });

  it("profiles that cannot be read: refused, and never served", async () => {
    const db = world(); db.unreadable.add("profiles");
    assert.equal(await sees(db), "unread");
  });
});
