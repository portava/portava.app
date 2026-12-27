/**
 * "Available nearby" lists the people on a trip with the reader. Somebody who
 * was only invited to one is not on it: neither do they see whether the
 * organizer is free and close by, nor the organizer whether they are.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripInvitedNearby.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshWorld, openDoors, person, seatRow, tripRow, RECORD, type Doors, type Row } from "./helpers/tripDoorsWorld.js";

const HOST = person(2), OTHER = person(3);
let doors: Doors;
before(async () => { doors = await openDoors(["routes/nearbyReachable"]); });
after(() => doors.close());

function world(seat: Row | null) {
  const w = freshWorld({ host: HOST, other: OTHER });
  w.tables.feature_flags!.push({ flag: "nearby_reachable_enabled", enabled: true });
  const trip = tripRow({ owner_id: HOST });
  w.tables.trips = [trip];
  w.tables.trip_members = [seatRow(trip, HOST, "owner"), ...(seat ? [seatRow(trip, OTHER, "member", seat)] : [])];
  for (const [user_id, lat] of [[HOST, 35.01], [OTHER, 35.03]] as const) {
    (w.tables.location_preferences ??= []).push({ user_id, location_mode: "nearby", sharing_paused: false, discovery_visibility: "everyone" });
    (w.tables.user_location_state ??= []).push({ user_id, lat, lng: 135.76, last_known_at: new Date(Date.now() - 300_000).toISOString(), city: "Kyoto" });
    (w.tables.user_availability ??= []).push({ user_id, open_to_meet: true });
    (w.tables.quick_availability_status ??= []).push({ user_id, status: "free_now", expires_at: new Date(Date.now() + 3 * 3_600_000).toISOString() });
  }
  return w;
}
async function listed(who: string): Promise<number> {
  const r = await doors.ask(who, "/nearby/reachable");
  assert.equal(r.status, 200, r.text);
  return r.body.people.length;
}

describe("the people on a trip, in the list of who is reachable nearby", () => {
  for (const role of ["member", "co_host", "viewer"]) {
    it(`a ${role} and the organizer see each other`, async () => {
      world({ role });
      assert.equal(await listed("host"), 1);
      assert.equal(await listed("other"), 1);
    });
  }
  const notOnTrip: Array<[string, Row | null]> = [
    ["who was invited and has not answered", { role: "invited" }], ["who holds only the record of the trip", { permissions: RECORD }],
    ["who left", { status: "left" }], ["who was never on the trip", null],
  ];
  for (const [name, seat] of notOnTrip) {
    it(`somebody ${name} and the organizer do not see each other`, async () => {
      world(seat);
      assert.equal(await listed("host"), 0, "the organizer");
      assert.equal(await listed("other"), 0, "the other one");
    });
  }
  it("two people who were both only invited do not see each other", async () => {
    const w = world({ role: "invited" });
    w.tables.trip_members!.find((m) => m.user_id === HOST)!.role = "invited";
    assert.equal(await listed("host"), 0);
    assert.equal(await listed("other"), 0);
  });
});
