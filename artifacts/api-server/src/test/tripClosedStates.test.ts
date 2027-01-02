/**
 * "Delete trip" stores the trip as archived. A trip that is archived, cancelled
 * or still a draft is closed to everybody who is not on it, whatever audience it
 * was given: its page, the lists of the profile and the Passport, the link
 * preview, a card in a chat and the places near it. The people of the trip keep
 * it.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripClosedStates.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { day, freshWorld, openDoors, person, seatRow, thing, tripRow, type Doors } from "./helpers/tripDoorsWorld.js";

const PEOPLE = { host: person(1), crew: person(2), friend: person(3), stranger: person(4) };
const THREAD = thing(50);
let doors: Doors;
before(async () => { doors = await openDoors(["routes/trips-expansion", "routes/profileTabs", "routes/og", "routes/passport", "routes/telegraphShare"]); });
after(() => doors.close());

function world(status: string, visibility = "public") {
  const w = freshWorld(PEOPLE);
  const over = status === "archived" || status === "completed";
  const trip = tripRow({ owner_id: PEOPLE.host, title: "Harvest in Kyoto", status, visibility, start_date: day(over ? -9 : 9), end_date: day(over ? -3 : 12) });
  w.tables.trips = [trip];
  w.tables.trip_members = [seatRow(trip, PEOPLE.host, "owner"), seatRow(trip, PEOPLE.crew)];
  w.tables.user_follows = [{ follower_id: PEOPLE.friend, following_id: PEOPLE.host }, { follower_id: PEOPLE.host, following_id: PEOPLE.friend }];
  w.tables.message_threads = [{ id: THREAD, thread_type: "direct", trip_id: null, circle_owner_id: null }];
  w.tables.message_thread_members = Object.values(PEOPLE).map((user_id) => ({ thread_id: THREAD, user_id, joined_at: "2026-01-01T00:00:00Z", left_at: null, trip_return_from_at: null, visible_from_at: null }));
  return trip;
}
const DOORS: Record<string, (who: string | null, trip: any) => Promise<{ status: number; text: string }>> = {
  "the trip's page": (who, t) => doors.ask(who, `/trips/${t.id}`),
  "the trips on the profile": (who) => doors.ask(who, "/users/host/trips"),
  "the journeys of the Passport": (who) => doors.ask(who, `/passport/${PEOPLE.host}/journeys`),
  "the Passport": (who) => doors.ask(who, `/passport/${PEOPLE.host}/projection`),
  "the link preview": (who, t) => doors.ask(who, `/og/trip/${t.id}`),
  "a card in a chat": (who, t) => doors.ask(who, `/threads/${THREAD}/share-projections`, { refs: [{ objectType: "TRIP", objectId: t.id }] }),
};
const tells = async (door: string, who: string | null, trip: any) => (await DOORS[door]!(who, trip)).text.includes("Harvest in Kyoto");
/** Who asks: the preview and the page also answer without a sign-in. */
const outsiders = (door: string) => (door === "a card in a chat" ? ["stranger", "friend"] : ["stranger", "friend", null]);

describe("a trip that was deleted, cancelled or is not finished", () => {
  for (const door of Object.keys(DOORS)) {
    it(`${door}: a public trip that goes on, or is over, is told to a visitor`, async () => {
      const status = door === "the journeys of the Passport" ? "completed" : "upcoming";
      assert.equal(await tells(door, "stranger", world(status)), true);
    });
    for (const status of ["archived", "cancelled", "draft"]) {
      it(`${door}: ${status}, it is told to nobody outside`, async () => {
        for (const visibility of ["public", "buddies"]) for (const who of outsiders(door)) {
          assert.equal(await tells(door, who, world(status, visibility)), false, `${visibility}, ${who ?? "signed out"}`);
        }
      });
    }
  }

  it("its page still opens for the organizer and the crew", async () => {
    for (const status of ["archived", "cancelled", "draft"]) for (const who of ["host", "crew"]) {
      assert.equal(await tells("the trip's page", who, world(status)), true, `${status}, ${who}`);
      assert.equal(await tells("a card in a chat", who, world(status)), true, `${status}, ${who}, the card`);
    }
  });

  it("the page says to a visitor what a private trip says, and nothing of the trip", async () => {
    const trip = world("archived");
    const r = await doors.ask("stranger", `/trips/${trip.id}`);
    assert.deepEqual(r.body, { locked: true, tripId: trip.id, reason: "TRIP_PRIVACY_NOT_VISIBLE" });
  });

  it("the places near it are for the people on it", async () => {
    const trip = world("archived");
    assert.equal((await doors.ask("stranger", `/trips/${trip.id}/nearby-places`)).status, 403);
    assert.equal((await doors.ask("stranger", `/trips/${world("upcoming").id}/nearby-places`)).status, 200);
  });
});
