/**
 * What somebody who is not on a trip is told of it away from its page: by an old
 * invitation link and by asking to join after a block, by an old reminder, by
 * the search, by the journeys of a Passport and by the suggested people.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripOutsideNotices.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { day, freshWorld, openDoors, person, seatRow, thing, tripRow, RECORD, type Doors, type Row } from "./helpers/tripDoorsWorld.js";

const PEOPLE = { host: person(1), crew: person(2), stranger: person(3), friend: person(4), candidate: person(5) };
type Who = keyof typeof PEOPLE;
let doors: Doors;
before(async () => { doors = await openDoors(["routes/trips-expansion", "routes/availability", "routes/discoverySearch", "routes/passport", "routes/follows"]); });
after(() => doors.close());

function world(over: Row = {}, seats: Array<[Who, Row]> = [["crew", {}]]) {
  const w = freshWorld(PEOPLE);
  for (const t of ["trip_invite_links", "trip_invite_link_uses", "trip_join_requests", "availability_nudges", "trip_plan_items", "trip_private_anchor_shares", "trip_plan_item_audience", "trip_plan_item_selected_members",
    "hidden_gems", "search_history", "user_stamps", "passport_stamps", "memories", "passport_memories", "shared_moments", "shared_moment_memberships", "trust_profiles", "content_hides", "user_suggestion_history", "users_seen_suggestions"]) w.tables[t] ??= [];
  const trip = tripRow({ owner_id: PEOPLE.host, title: "Harvest", ...over });
  w.tables.trips = [trip];
  w.tables.trip_members = [seatRow(trip, PEOPLE.host, "owner"), ...seats.map(([who, seat]) => seatRow(trip, PEOPLE[who], seat.role ?? "member", seat))];
  return { w, trip };
}

describe("after the organizer blocked somebody", () => {
  const link = (w: any, trip: Row) => { w.tables.trip_invite_links = [{ id: thing(60), token: "tok", trip_id: trip.id, created_by: PEOPLE.host, revoked_at: null, expires_at: null, max_uses: null, use_count: 0 }]; };
  for (const [name, over] of [["a trip that goes on", {}], ["a trip that is over", { status: "completed", start_date: day(-9), end_date: day(-3) }]] as Array<[string, Row]>) {
    it(`an old invitation link to ${name} is answered like one that does not exist`, async () => {
      for (const [blocker_id, blocked_id] of [[PEOPLE.host, PEOPLE.stranger], [PEOPLE.stranger, PEOPLE.host]]) {
        const { w, trip } = world(over);
        link(w, trip);
        assert.match((await doors.ask("stranger", "/trips/invite-link/tok/preview")).text, /Harvest/, "without a block the link tells the trip");
        w.tables.blocks = [{ blocker_id, blocked_id }];
        const known = await doors.ask("stranger", "/trips/invite-link/tok/preview"), unknown = await doors.ask("stranger", "/trips/invite-link/other/preview");
        assert.equal(known.status, 404, known.text);
        assert.deepEqual(known.body, unknown.body);
        const join = await doors.ask("stranger", "/trips/invite-link/tok/accept", {}), joinUnknown = await doors.ask("stranger", "/trips/invite-link/other/accept", {});
        assert.equal(join.status, 404, join.text);
        assert.deepEqual(join.body, joinUnknown.body);
      }
    });
  }
  it("asking to join is answered as for a trip that does not exist", async () => {
    for (const over of [{ allow_join_requests: true }, { allow_join_requests: false }, { allow_join_requests: true, status: "completed", start_date: day(-9), end_date: day(-3) }]) {
      const { w, trip } = world(over);
      w.tables.blocks = [{ blocker_id: PEOPLE.host, blocked_id: PEOPLE.stranger }];
      const known = await doors.ask("stranger", `/trips/${trip.id}/join-request`, { message: "hello" });
      const unknown = await doors.ask("stranger", `/trips/${thing(999)}/join-request`, { message: "hello" });
      assert.equal(known.status, 404, `${JSON.stringify(over)} ${known.text}`);
      assert.deepEqual(known.body, unknown.body);
    }
  });
  it("without a block the refusals stay as they were", async () => {
    assert.equal((await doors.ask("stranger", `/trips/${world({ allow_join_requests: false }).trip.id}/join-request`, {})).status, 403);
    assert.equal((await doors.ask("stranger", `/trips/${world({ allow_join_requests: true, status: "completed", start_date: day(-9), end_date: day(-3) }).trip.id}/join-request`, {})).status, 409);
  });
});

describe("somebody asks to join a trip", () => {
  // Only a push went out: with push off, or without a token, the owner never heard of the request in the Activity Center.
  it("the owner finds it in the Activity Center, once for each time it is asked", async () => {
    const { w, trip } = world({ allow_join_requests: true });
    w.tables.notifications = [];
    const client = w.client as any, rpc = client.rpc.bind(client); // the database's own writer of notices
    client.rpc = (fn: string, args: any) => {
      if (fn !== "notification_insert_unless_duplicate") return rpc(fn, args);
      const row = { id: thing(700 + w.tables.notifications!.length), created_at: new Date().toISOString(), ...args.p_row };
      w.tables.notifications!.push(row);
      return Promise.resolve({ data: { outcome: "created", row }, error: null });
    };
    const mine = () => w.tables.notifications!.filter((n) => n.event_type === "trip.join_requested");
    const settled = async (n: number) => { for (let i = 0; i < 100 && mine().length < n; i++) await new Promise((r) => setTimeout(r, 10)); await new Promise((r) => setTimeout(r, 30)); return mine().length; };
    const ask = () => doors.ask("stranger", `/trips/${trip.id}/join-request`, { message: "hello" });
    const first = await ask();
    assert.equal(first.status, 201, first.text);
    assert.equal(await settled(1), 1);
    const [row] = mine();
    assert.equal(row!.user_id, PEOPLE.host);
    assert.equal(row!.action_url, `/trip/${trip.id}`);
    assert.doesNotMatch(`${row!.title} ${row!.body}`, /Harvest|Kyoto/, "the kept notice does not name the trip");
    assert.equal((await ask()).status, 200, "a pending request is not made twice");
    assert.equal(await settled(1), 1);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal((await doors.ask("stranger", `/trips/${trip.id}/join-requests/${first.body.requestId}/cancel`, {})).status, 200);
    assert.equal((await ask()).status, 201);
    assert.equal(await settled(2), 2, "a request made again after it was withdrawn is a new one");
  });
});

describe("an old reminder to enter one's free days", () => {
  const reminded = async (seats: Array<[Who, Row]>) => {
    const { w, trip } = world({}, seats);
    w.tables.availability_nudges = [{ id: thing(61), sender_id: PEOPLE.host, recipient_id: PEOPLE.crew, trip_id: trip.id, nudge_date: day(-3), created_at: "2026-01-02T00:00:00Z" }];
    const r = await doors.ask("crew", "/me/availability-nudges");
    assert.equal(r.status, 200, r.text);
    return r.body.nudges.map((n: any) => [n.senderId, n.tripTitle, n.destinationCity]);
  };
  it("tells somebody on the trip its name and town", async () => {
    assert.deepEqual(await reminded([["crew", {}]]), [[PEOPLE.host, "Harvest", "Kyoto"]]);
  });
  for (const [name, seat] of [["was taken off", { status: "removed" }], ["left", { status: "left" }], ["holds only the record of its earlier dates", { permissions: RECORD }], ["has no place on it", null]] as Array<[string, Row | null]>) {
    it(`does not tell them to somebody who ${name}`, async () => {
      assert.deepEqual(await reminded(seat ? [["crew", seat]] : []), [[PEOPLE.host, null, null]]);
    });
  }
});

describe("the search", () => {
  const found = async (who: Who, q: string, type: string) => {
    const r = await doors.ask(who, `/discovery/search?q=${q}&type=${type}`);
    assert.equal(r.status, 200, r.text);
    return r;
  };
  it("names nobody who made a plan of a public trip", async () => {
    const { w, trip } = world({ visibility: "public", show_in_discovery: true });
    w.tables.trip_plan_items = [{ id: thing(62), trip_id: trip.id, creator_id: PEOPLE.crew, category: "food", title: "Dinner at Bar X", location_name: null, city: "Kyoto", country: "Japan", lat: null, lng: null, location_is_private: false,
      privacy_scope: "crew", status: "confirmed", source_type: null, source_id: null, removed_at: null, created_at: "2026-01-02T00:00:00Z" }];
    const r = await found("stranger", "dinner", "plans");
    assert.match(r.text, /Dinner at Bar X/);
    assert.equal(r.text.includes(PEOPLE.crew), false, r.text);
  });
});

describe("the journeys of a Passport whose person does not show past trips", () => {
  const journeys = async (reader: Who, settings: Row | null, over: Row = {}) => {
    const { w } = world({ visibility: "public", status: "completed", start_date: day(-9), end_date: day(-3), ...over });
    if (settings) w.tables.profile_privacy_settings = [{ user_id: PEOPLE.host, show_upcoming_trips: true, show_past_trips: true, show_current_city: true, show_home_country: true, show_stamps: true, ...settings }];
    const r = await doors.ask(reader, `/passport/${PEOPLE.host}/journeys`);
    assert.equal(r.status, 200, r.text);
    return r.text.includes("Harvest");
  };
  it("leave out a trip that is over, and keep one that goes on", async () => {
    assert.equal(await journeys("stranger", null), true, "nothing chosen");
    assert.equal(await journeys("stranger", { show_past_trips: true }), true, "shown");
    assert.equal(await journeys("stranger", { show_past_trips: false }), false, "not shown");
    assert.equal(await journeys("host", { show_past_trips: false }), true, "their own Passport");
    assert.equal(await journeys("stranger", { show_past_trips: false }, { status: "active", start_date: day(-1), end_date: day(5) }), true, "a trip that goes on");
  });
});

describe("suggested people", () => {
  const reason = async (over: Row, passport = "public") => {
    const w = freshWorld(PEOPLE);
    for (const t of ["user_suggestion_history", "users_seen_suggestions", "content_hides"]) w.tables[t] ??= [];
    const trip = tripRow({ owner_id: PEOPLE.friend, title: "Harvest", ...over });
    w.tables.trips = [trip];
    w.tables.trip_members = [seatRow(trip, PEOPLE.friend, "owner"), seatRow(trip, PEOPLE.stranger)];
    w.tables.user_follows = [{ follower_id: PEOPLE.stranger, following_id: PEOPLE.friend }, { follower_id: PEOPLE.friend, following_id: PEOPLE.candidate }];
    w.tables.profiles!.find((p) => p.id === PEOPLE.candidate)!.passport_visibility = passport;
    const r = await doors.ask("stranger", "/users/suggestions");
    assert.equal(r.status, 200, r.text);
    const one = r.body.users.find((u: any) => u.id === PEOPLE.candidate);
    assert.ok(one, r.text);
    return one.reason as string | null;
  };
  const RECENTLY = /Traveled together recently/;
  it("say that a common friend travelled with the reader only about a trip that began", async () => {
    assert.match(String(await reason({ status: "completed", start_date: day(-20), end_date: day(-10) })), RECENTLY);
    assert.match(String(await reason({ status: "active", start_date: day(-2), end_date: day(10) })), RECENTLY, "a trip that is on now");
    assert.doesNotMatch(String(await reason({ status: "upcoming", start_date: day(10), end_date: day(14) })), RECENTLY);
    assert.doesNotMatch(String(await reason({ status: "completed", start_date: day(-200), end_date: day(-190) })), RECENTLY);
  });
  it("give no reason about somebody whose Passport is private", async () => {
    assert.equal(await reason({ status: "completed", start_date: day(-20), end_date: day(-10) }, "private"), null);
  });
});
