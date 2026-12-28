import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mirrorSessionToTrip, retireLayoverMirror } from "../routes/airport.js";
import { crewStore, type Query } from "./helpers/crewStore.js";

const TRIP = "trip-1", USER = "traveller", SESSION = "layover-1", ITEM = "mirror-1";
const session = {
  id: SESSION, tripId: TRIP, userId: USER, arrivalTime: "2031-06-03T08:00:00.000Z",
  departureTime: "2031-06-03T16:00:00.000Z", manualCity: "Cebu", manualIata: null, manualAirportName: null,
} as any;

function world(status = "confirmed") {
  const store = crewStore({
    trip_members: [{ trip_id: TRIP, user_id: USER, status: "accepted", role: "member" }],
    feature_flags: [{ flag: "trip_kernel_enabled", enabled: false }],
    trip_plan_items: [{ id: ITEM, trip_id: TRIP, source_type: "layover_session", source_id: SESSION, status,
      removed_at: null, location_is_private: false, notes: "Traveller's note", plan_order: 9 }],
  });
  const writes: Query[] = [];
  store.before = (q) => { if (q.table === "trip_plan_items" && q.op !== "select") writes.push(q); };
  return { store, writes };
}

describe("flag-off layover mirror payloads preserve every caller field", () => {
  it("updates the complete mirror, preserving an explicit unknown location and unrelated existing fields", async () => {
    const { store, writes } = world();
    await mirrorSessionToTrip(store.client, store.client, session, null, USER);
    assert.equal(writes.length, 1);
    assert.equal(writes[0]!.op, "update");
    const { updated_at, ...row } = writes[0]!.row;
    assert.ok(Number.isFinite(Date.parse(updated_at)));
    assert.deepEqual(row, {
      trip_id: TRIP, creator_id: USER, title: "Layover in Cebu", category: "layover", status: "confirmed",
      source_type: "layover_session", source_id: SESSION, day_date: "2031-06-03",
      starts_at: session.arrivalTime, ends_at: session.departureTime, location_name: null, plan_scope: "solo",
    });
    const stored = store.tables.trip_plan_items![0]!;
    assert.deepEqual([stored.notes, stored.plan_order, stored.location_is_private, stored.removed_at], ["Traveller's note", 9, false, null]);
  });

  it("keeps a stated airport identity and the airport's local day", async () => {
    const { store, writes } = world();
    const airport = { city: "Tokyo", iataCode: "HND", name: "Haneda", timezone: "Asia/Tokyo" };
    await mirrorSessionToTrip(store.client, store.client, { ...session, arrivalTime: "2031-06-03T20:00:00.000Z" }, airport, USER);
    assert.equal(writes.length, 1);
    assert.equal(writes[0]!.row.title, "Layover in Tokyo (HND)");
    assert.equal(writes[0]!.row.location_name, "Haneda");
    assert.equal(writes[0]!.row.day_date, "2031-06-04");
  });

  for (const outcome of ["moved", "completed", "cancelled"] as const) it(`writes only the ${outcome} retirement fields`, async () => {
    const { store, writes } = world();
    await retireLayoverMirror(store.client, SESSION, TRIP, USER, outcome);
    assert.equal(writes.length, 1);
    const row = writes[0]!.row;
    if (outcome === "moved") {
      assert.deepEqual(Object.keys(row), ["removed_at"]);
      assert.ok(Number.isFinite(Date.parse(row.removed_at)));
      assert.equal(store.tables.trip_plan_items![0]!.status, "confirmed");
    } else {
      assert.deepEqual(Object.keys(row).sort(), ["status", "updated_at"]);
      assert.equal(row.status, outcome === "completed" ? "done" : "cancelled");
      assert.ok(Number.isFinite(Date.parse(row.updated_at)));
    }
    assert.equal(store.tables.trip_plan_items![0]!.notes, "Traveller's note");
    assert.equal(store.tables.trip_plan_items![0]!.location_is_private, false);
  });

  it("does not reopen an already completed mirror", async () => {
    const { store, writes } = world("done");
    await mirrorSessionToTrip(store.client, store.client, session, null, USER);
    await retireLayoverMirror(store.client, SESSION, TRIP, USER, "cancelled");
    assert.deepEqual(writes, []);
  });
});
