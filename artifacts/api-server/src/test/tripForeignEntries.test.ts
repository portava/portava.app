/**
 * An event or a shared moment may name a trip only when its maker is on that
 * trip, and the journeys of a Passport tell only what is the person's own:
 * events they host or said they go to, and the people of moments that somebody
 * on the trip made. Rows stored before this rule are not told either.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripForeignEntries.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { day, freshWorld, openDoors, person, seatRow, thing, tripRow, RECORD, type Doors, type Row } from "./helpers/tripDoorsWorld.js";

const PEOPLE = { host: person(1), crew: person(2), invited: person(3), stranger: person(4), record: person(5), reader: person(6) };
type Who = keyof typeof PEOPLE;
const DRAFT = thing(40), EVENT = thing(41), MOMENT = thing(42);
let doors: Doors;
before(async () => { doors = await openDoors(["routes/events", "routes/sharedMoments", "routes/passport"]); });
after(() => doors.close());

function world(visibility = "public") {
  const w = freshWorld(PEOPLE);
  for (const flag of ["events_enabled", "event_publishing_enabled", "shared_moments_enabled", "live_places_enabled", "place_days_enabled", "external_places_enabled"]) w.tables.feature_flags!.push({ flag, enabled: true });
  for (const t of ["event_drafts", "event_roles", "event_activity_log", "event_media", "shared_moments", "shared_moment_memberships", "shared_moment_audit", "shared_moment_audit_events", "user_stamps", "passport_stamps",
    "memories", "passport_memories", "trust_profiles", "route_plans", "route_stops", "content_hides"]) w.tables[t] ??= [];
  const trip = tripRow({ owner_id: PEOPLE.host, visibility, title: "Lima", destination_city: "Lima", destination_country: "Peru", status: "active", start_date: day(-1), end_date: day(12) });
  w.tables.trips = [trip];
  w.tables.trip_members = [seatRow(trip, PEOPLE.host, "owner"), seatRow(trip, PEOPLE.crew), seatRow(trip, PEOPLE.invited, "invited"), seatRow(trip, PEOPLE.record, "member", { permissions: RECORD })];
  return { w, trip };
}
const eventBody = (over: Row = {}) => ({ title: "Dinner at Bar X", locationName: "Bar X", locationLat: -12.05, locationLng: -77.04, startsAt: `${day(7)}T20:00:00Z`, endsAt: `${day(7)}T23:00:00Z`, visibility: "public", ...over });
const eventRow = (host: Who, over: Row = {}): Row => ({
  id: EVENT, host_id: PEOPLE[host], title: "Dinner at Bar X", city: "Lima", country: "Peru", location_name: "Bar X", starts_at: `${day(7)}T20:00:00Z`, ends_at: `${day(7)}T23:00:00Z`, state: "open", visibility: "public",
  circle_id: null, trip_id: null, verified_only: false, trust_score_min: null, age_min: null, age_max: null, cover_url: null, updated_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", ...over,
});

const MAKES: Record<string, (who: Who, tripId: string, w: any) => Promise<{ status: number; stored: string | null; text: string }>> = {
  "a new event": async (who, tripId, w) => {
    const r = await doors.ask(who, "/events", eventBody({ publishNow: true, tripId }));
    return { ...r, stored: w.tables.events[0]?.trip_id ?? null };
  },
  "a published draft": async (who, tripId, w) => {
    w.tables.event_drafts = [{ id: DRAFT, host_id: PEOPLE[who], data: eventBody({ tripId }) }];
    const r = await doors.ask(who, `/events/drafts/${DRAFT}/publish`, {});
    return { ...r, stored: w.tables.events[0]?.trip_id ?? null };
  },
  "a changed event": async (who, tripId, w) => {
    w.tables.events = [eventRow(who)];
    const r = await doors.ask(who, `/events/${EVENT}`, { tripId }, "PATCH");
    return { ...r, stored: w.tables.events[0]?.trip_id ?? null };
  },
  "a shared moment": async (who, tripId, w) => {
    const r = await doors.ask(who, "/shared-moments", { title: "I was there too", tripId, joinPolicy: "invite_only" });
    return { ...r, stored: w.tables.shared_moments[0]?.trip_id ?? null };
  },
};

describe("naming a trip", () => {
  for (const [what, make] of Object.entries(MAKES)) {
    for (const who of ["host", "crew"] as const) {
      it(`${what}: ${who === "host" ? "the organizer" : "somebody on the trip"} may`, async () => {
        const { w, trip } = world("private");
        const r = await make(who, trip.id, w);
        assert.ok(r.status < 300, `${r.status} ${r.text}`);
        assert.equal(r.stored, trip.id);
      });
    }
    for (const who of ["stranger", "invited", "record"] as const) {
      it(`${what}: ${{ stranger: "a stranger", invited: "who was only invited", record: "who holds only the record of its earlier dates" }[who]} may not`, async () => {
        for (const visibility of ["public", "private"]) {
          const { w, trip } = world(visibility);
          const r = await make(who, trip.id, w);
          assert.equal(r.status, 403, `${visibility}: ${r.status} ${r.text}`);
          assert.equal(r.stored, null);
        }
      });
    }
  }
  it("a trip that does not exist is answered as one the maker is not on", async () => {
    const { w } = world();
    assert.equal((await MAKES["a new event"]!("stranger", thing(999), w)).status, 403);
  });
  it("other changes of an event that already names the trip go through for its co-host", async () => {
    const { w, trip } = world();
    w.tables.events = [eventRow("crew", { trip_id: trip.id })];
    w.tables.event_roles = [{ event_id: EVENT, user_id: PEOPLE.stranger, role: "co_host" }];
    const r = await doors.ask("stranger", `/events/${EVENT}`, { tripId: trip.id, description: "Bring a coat" }, "PATCH");
    assert.equal(r.status, 200, r.text);
    assert.equal(w.tables.events[0]!.description, "Bring a coat");
  });
});

async function journey(reader: Who): Promise<{ events: string[]; people: string[] }> {
  const r = await doors.ask(reader, `/passport/${PEOPLE.host}/journeys`);
  assert.equal(r.status, 200, r.text);
  const all = r.body.journeys.years.flatMap((y: any) => y.countries.flatMap((c: any) => c.cities.flatMap((x: any) => x.journeys)));
  assert.equal(all.length, 1, r.text);
  return { events: all[0].events.map((e: any) => `${e.title}, ${e.role}`), people: all[0].people.map((p: any) => p.handle).sort() };
}

describe("the journey of the organizer's Passport", () => {
  const own = { host: "Dinner at Bar X, host", going: "Dinner at Bar X, attendee" };
  it("tells an event the organizer hosts, and one they said they go to", async () => {
    for (const reader of ["host", "crew", "reader"] as const) {
      const a = world(); a.w.tables.events = [eventRow("host", { trip_id: a.trip.id })];
      assert.deepEqual((await journey(reader)).events, [own.host], reader);
      const b = world(); b.w.tables.events = [eventRow("crew", { trip_id: b.trip.id })];
      b.w.tables.event_rsvps = [{ event_id: EVENT, user_id: PEOPLE.host, status: "going" }];
      assert.deepEqual((await journey(reader)).events, [own.going], reader);
    }
  });
  it("does not say that they were at an event of the trip they never answered", async () => {
    for (const maker of ["stranger", "crew"] as const) for (const visibility of ["public", "invite_only"]) for (const reader of ["host", "crew", "reader"] as const) {
      const { w, trip } = world();
      w.tables.events = [eventRow(maker, { trip_id: trip.id, visibility })];
      assert.deepEqual((await journey(reader)).events, [], `${visibility}, by the ${maker}, read by the ${reader}`);
    }
  });
  const moment = (w: any, trip: Row, maker: Who, people: Who[]) => {
    w.tables.shared_moments = [{ id: MOMENT, trip_id: trip.id, owner_id: PEOPLE[maker], title: "The pier", status: "active" }];
    w.tables.shared_moment_memberships = [maker, ...people].map((name) => ({ moment_id: MOMENT, user_id: PEOPLE[name], role: name === maker ? "owner" : "member", status: "accepted" }));
  };
  it("names the crew and the people of a moment that somebody on the trip made", async () => {
    const { w, trip } = world();
    moment(w, trip, "crew", ["stranger"]);
    assert.deepEqual((await journey("host")).people, ["crew", "record", "stranger"]);
  });
  it("names nobody from a moment that somebody else gave the trip's id", async () => {
    const { w, trip } = world();
    moment(w, trip, "stranger", ["reader"]);
    assert.deepEqual((await journey("host")).people, ["crew", "record"]);
  });
  it("does not name who was invited and has not answered", async () => {
    const { w, trip } = world();
    Object.assign(trip, { status: "completed", start_date: day(-9), end_date: day(-3) });
    assert.equal(w.tables.trip_members!.some((m) => m.role === "invited"), true);
    assert.deepEqual((await journey("host")).people, ["crew", "record"]);
  });
});
