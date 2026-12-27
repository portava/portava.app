/**
 * Somebody who made a route for a trip keeps that route when they leave the trip or are taken off it. The answer used
 * to carry the trip's present place to sleep as well, with name and exact position, also one that was booked long
 * after they were gone.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { idOf, person, readersWorld, serveRoutes, type ReadersWorld, type Routes } from "./helpers/readersWorld.js";

const ANNA = person(1), BEN = person(2), CARL = person(3);
const TRIP = idOf("b", 1), ROUTE = idOf("b", 2);

let routes: Routes, w: ReadersWorld;
before(async () => { routes = await serveRoutes(["routePlan"]); });
after(() => routes.close());

/** Ben made a route for Anna's trip; `status` is where he stands with the trip now. */
function world(status: string | null, more: Record<string, unknown> = {}): void {
  w = readersWorld({ anna: ANNA, ben: BEN, carl: CARL });
  w.add("trips", { id: TRIP, owner_id: ANNA, title: "Family week", visibility: "private", status: "planning", start_date: "2027-01-04", end_date: "2027-01-10" });
  w.add("trip_members", { trip_id: TRIP, user_id: ANNA, role: "owner", status: "accepted", permissions: {} });
  if (status) w.add("trip_members", { trip_id: TRIP, user_id: BEN, role: "member", status, permissions: {}, ...more });
  w.add("route_plans", { id: ROUTE, owner_user_id: BEN, trip_id: TRIP, title: "My walk", route_style: "balanced", status: "draft", compass_explanation: null, updated_at: "2026-12-01T00:00:00Z", created_at: "2026-12-01T00:00:00Z" });
  w.add("route_stops", { id: idOf("b", 3), route_plan_id: ROUTE, source_type: "manual", source_id: null, title: "Station", structured_location: { lat: 1, lng: 1, label: "Station" }, order_index: 0, checkpoint_status: "pending" });
  w.add("trip_plan_items", { id: idOf("b", 4), trip_id: TRIP, category: "accommodation", title: "Hotel Aurora", location_name: "Hotel Aurora, room 12", lat: 35.01, lng: 135.76, creator_id: ANNA, location_is_private: false, privacy_scope: "crew", source_type: null, source_id: null, removed_at: null, day_date: "2027-01-05" });
  w.tables.route_legs ??= []; w.tables.trip_private_anchor_shares ??= []; w.tables.trip_plan_item_selected_members ??= [];
}
const doors = [`/api/route-plans/${ROUTE}`, `/api/route-plans/for-trip/${TRIP}`];

describe("a route of a trip, after its maker left the trip", () => {
  it("on the trip it says where the group sleeps (control)", async () => {
    world("accepted");
    for (const door of doors) assert.equal((await routes.call("ben", door)).body?.plan?.tripAccommodationLocation?.label, "Hotel Aurora", door);
  });

  for (const [name, status, more] of [
    ["taken off it", "removed", {}], ["left", "left", {}], ["only invited", "invited", { role: "invited" }], ["no longer listed", null, {}],
    ["with the record of it only", "accepted", { permissions: { access: "retained_record_only" } }],
  ] as const) {
    it(`${name}: the route is still theirs, the place to sleep is not told`, async () => {
      world(status, more);
      for (const door of doors) {
        const { status: answer, body, text } = await routes.call("ben", door);
        assert.equal(answer, 200, door);
        assert.equal(body.plan.title, "My walk");
        assert.equal(body.plan.tripAccommodationLocation, null, door);
        assert.ok(!text.includes("Aurora"), door);
      }
    });
  }

  it("when nobody can tell whether they are on the trip, the route is not answered as if there were no stay", async () => {
    world("accepted");
    w.readErrors.trip_members = { code: "57014", message: "canceling statement due to statement timeout" };
    for (const door of doors) assert.equal((await routes.call("ben", door)).status, 503, door);
  });
});
