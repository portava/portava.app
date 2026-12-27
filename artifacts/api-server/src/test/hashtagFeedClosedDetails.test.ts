/**
 * The trips and events of a hashtag tell no more than their own pages: no town
 * that the organizer of a trip does not show, and no event whose page is closed
 * to the reader.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/hashtagFeedClosedDetails.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshWorld, openDoors, person, seatRow, thing, tripRow, type Doors, type Row } from "./helpers/tripDoorsWorld.js";

const PEOPLE = { host: person(1), crew: person(2), stranger: person(3) };
const TAG = thing(50), EVENT = thing(51);
let doors: Doors;
before(async () => { doors = await openDoors(["routes/hashtags"]); });
after(() => doors.close());

function world(kind: string, id: string) {
  const w = freshWorld(PEOPLE);
  w.tables.hashtags = [{ id: TAG, slug: "harvest", is_blocked: false }];
  w.tables.hashtag_usage = [{ hashtag_id: TAG, source_type: kind, source_id: id, city: null, created_at: "2026-01-02T00:00:00Z" }];
  for (const t of ["event_roles", "circle_memberships"]) w.tables[t] ??= [];
  return w;
}
const feed = async (who: string, tab: string) => {
  const r = await doors.ask(who, `/hashtags/harvest/feed?tab=${tab}`);
  assert.equal(r.status, 200, r.text);
  return r.body.items as Row[];
};

describe("the trips of a hashtag", () => {
  const trip = (over: Row) => {
    const w = world("trip", thing(1)), row = tripRow({ owner_id: PEOPLE.host, visibility: "public", ...over });
    w.tables.trips = [row];
    w.tables.trip_members = [seatRow(row, PEOPLE.host, "owner"), seatRow(row, PEOPLE.crew)];
  };
  it("name the town when the organizer shows it", async () => {
    trip({});
    assert.equal((await feed("stranger", "trips"))[0]!.destination, "Kyoto");
  });
  it("do not name a town that is not shown, except to those on the trip", async () => {
    trip({ show_destination_city: false });
    const told: Row = {};
    for (const who of Object.keys(PEOPLE)) { const [item] = await feed(who, "trips"); assert.equal(item!.name, "Harvest"); told[who] = item!.destination; }
    assert.deepEqual(told, { host: "Kyoto", crew: "Kyoto", stranger: null });
  });
});

describe("the events of a hashtag", () => {
  const event = (over: Row) => {
    const w = world("event", EVENT);
    w.tables.events = [{ id: EVENT, title: "Lantern night", location_name: "Shijo 12", starts_at: "2099-01-01T10:00:00Z", ends_at: null, host_id: PEOPLE.host, location_lat: null, location_lng: null,
      state: "open", visibility: "public", circle_id: null, trip_id: null, verified_only: false, trust_score_min: null, age_min: null, age_max: null, ...over }];
    return w;
  };
  it("are listed when everybody may open them", async () => {
    event({});
    assert.deepEqual((await feed("stranger", "events")).map((e) => e.name), ["Lantern night"]);
  });
  for (const over of [{ visibility: "invite_only" }, { visibility: "friends_only" }, { visibility: "circle", circle_id: PEOPLE.host }, { visibility: "trip", trip_id: thing(1) }, { state: "draft" }, { state: "cancelled" }]) {
    it(`leave out one whose page is closed: ${Object.values(over)[0]}`, async () => {
      event(over);
      assert.deepEqual(await feed("stranger", "events"), []);
      assert.deepEqual((await feed("host", "events")).map((e) => e.name), ["Lantern night"]);
    });
  }
  it("say so when it cannot be read who may open them", async () => {
    const w = event({ visibility: "invite_only" }), from = w.client.from.bind(w.client);
    (w.client as any).from = (table: string) => { if (table === "event_roles") throw new Error("not reachable"); return from(table); };
    const r = await doors.ask("stranger", "/hashtags/harvest/feed?tab=events");
    assert.equal(r.status, 503, r.text);
    assert.ok(!r.text.includes("Lantern"));
  });
});
