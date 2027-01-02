/**
 * A co-host and a viewer are on the trip. The two roles came after the first
 * two, and several places went on asking for owners and members only: there a
 * co-host was a stranger to the people they travel with. An invitation that
 * nobody answered and the mere record of a trip are no place on it.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripEveryRoleCounts.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { day, freshWorld, openDoors, person, seatRow, thing, tripRow, RECORD, type Doors, type Row } from "./helpers/tripDoorsWorld.js";
import { canMessage } from "../lib/messagingPermissions.js";
import { resolveInteractionPermissions } from "../services/interactionPermissions.js";
import { fetchRecipientCandidateIds } from "../lib/inputAssistance/socialIdentity.js";
import { readCrewScope } from "../lib/inputAssistance/searchScope.js";
import { readMeetingPoints } from "../lib/mapProducers/meetingPointProducer.js";
import { sendAvailabilityNudges } from "../routes/availability.js";

const PEOPLE = { host: person(1), cohost: person(2), member: person(3), viewer: person(4), invited: person(5), record: person(6), stranger: person(7) };
type Who = keyof typeof PEOPLE;
const ON_IT = ["cohost", "viewer", "member"] as const, NOT_ON_IT = ["invited", "record", "stranger"] as const;
let doors: Doors;
before(async () => { doors = await openDoors(["routes/availability", "routes/dailyBrief", "routes/events", "routes/follows", "routes/mediaFile"]); });
after(() => doors.close());

function world(over: Row = {}) {
  const w = freshWorld(PEOPLE);
  const trip = tripRow({ owner_id: PEOPLE.host, title: "Harvest", status: "active", start_date: day(-1), end_date: day(10), ...over });
  w.tables.trips = [trip];
  w.tables.trip_members = [seatRow(trip, PEOPLE.host, "owner"), seatRow(trip, PEOPLE.cohost, "co_host"), seatRow(trip, PEOPLE.member), seatRow(trip, PEOPLE.viewer, "viewer"),
    seatRow(trip, PEOPLE.invited, "invited"), seatRow(trip, PEOPLE.record, "member", { permissions: RECORD })];
  // Nobody here follows anybody or has written to anybody: only the trip joins them.
  w.tables.user_message_settings = Object.values(PEOPLE).map((user_id) => ({ user_id, message_privacy: "trip_members", allow_message_requests: false, allow_trip_member_messages: true, allow_circle_member_messages: false }));
  for (const t of ["circle_memberships", "user_restrictions", "rent_buddy_bookings", "message_threads", "message_thread_members"]) w.tables[t] ??= [];
  return { w, trip, client: w.client as any };
}
type World = ReturnType<typeof world>;

/** Whether this place treats `who` as a person of the trip `other` is on. */
type Asks = (who: Who, other: Who, world: World) => Promise<boolean>;
function holds(places: Record<string, Asks>): void {
  for (const [place, asks] of Object.entries(places)) {
    for (const who of ON_IT) {
      const other: Who = who === "member" ? "host" : "member";
      it(`${place}: a ${who} and somebody else on the trip, both ways`, async () => {
        assert.deepEqual([await asks(who, other, world()), await asks(other, who, world())], [true, true]);
      });
    }
    for (const who of NOT_ON_IT) it(`${place}: not ${{ invited: "who was only invited", record: "who holds only the record", stranger: "a stranger" }[who]}, in neither way`, async () => {
      assert.deepEqual([await asks(who, "member", world()), await asks("member", who, world())], [false, false]);
    });
  }
}

describe("people of one trip may write to each other and find each other", () => holds({
  "a message": async (who, other, { client }) => { const v = await canMessage(client, PEOPLE[who], PEOPLE[other]); assert.equal(v.relationship_context.sharedTrip, v.allowed); return v.allowed; },
  "what one may do on a profile": async (who, other, { client }) => (await resolveInteractionPermissions(client, PEOPLE[who], PEOPLE[other])).relationshipLabel === "same_trip",
  "whom to write to": async (who, other, { client }) => (await fetchRecipientCandidateIds(client, PEOPLE[who]))!.has(PEOPLE[other]),
  "the crew to search among": async (who, other, { client }) => (await readCrewScope(client, PEOPLE[who], null, new Set()))!.ids.includes(PEOPLE[other]),
}));

/** The question of a place that is about one person: is `who` on this trip? */
function countsEverybody(place: string, asks: (who: Who, world: World) => Promise<boolean>, notOnIt: readonly Who[] = NOT_ON_IT): void {
  it(place, async () => {
    const answers: Record<string, boolean> = {}, right: Record<string, boolean> = {};
    for (const who of ON_IT) { right[who] = true; answers[who] = await asks(who, world()); }
    for (const who of notOnIt) { right[who] = false; answers[who] = await asks(who, world()); }
    assert.deepEqual(answers, right);
  });
}

describe("the meeting points on the map", () => {
  countsEverybody("are those of everybody on the trip", async (who, { w, trip, client }) => {
    const on = day(1);
    w.tables.trip_plan_items = [{ id: thing(54), trip_id: trip.id, category: "meeting_point", title: "Meet at the chapel", location_name: "Chapel door", lat: 35.01, lng: 135.76, creator_id: PEOPLE.host, location_is_private: false, privacy_scope: "crew",
      status: "confirmed", source_type: null, source_id: null, day_date: on, starts_at: `${on}T10:00:00Z`, ends_at: `${on}T11:00:00Z`, removed_at: null, lock_type: null, sort_order: 1 }];
    for (const t of ["trip_stages", "trip_proposals", "trip_destinations", "meetups", "hidden_gems"]) w.tables[t] ??= [];
    const r = await readMeetingPoints(client, PEOPLE[who], { bbox: { west: 135, south: 34, east: 136, north: 36 }, now: Date.now() });
    assert.ok(r.ok, JSON.stringify(r));
    return r.ok && r.points.length === 1;
  });
});

describe("the days on which the people of a trip are free", () => {
  const free = day(3);
  const days = ({ w, trip }: World) => {
    w.tables.trip_availability = Object.values(PEOPLE).filter((user_id) => user_id !== PEOPLE.host).map((user_id) => ({ trip_id: trip.id, user_id, open_days: { [free]: ["morning"] } }));
    for (const t of ["user_availability", "quick_availability_status", "availability_nudges", "user_presence_settings"]) w.tables[t] ??= [];
  };
  it("are asked of everybody on it, and everybody's answer counts", async () => {
    const at = world(); days(at);
    for (const reader of ["host", ...ON_IT] as const) {
      const { status, body, text } = await doors.ask(reader, `/trips/${at.trip.id}/availability`);
      assert.equal(status, 200, text);
      assert.deepEqual(body.members.map((m: Row) => m.userId).sort(), [PEOPLE.host, PEOPLE.cohost, PEOPLE.member, PEOPLE.viewer].sort(), reader);
      assert.deepEqual(body.bestDays[0], { date: free, count: 3 }, reader);
    }
  });
  it("a hint that somebody is free goes to everybody who has not answered", async () => {
    const at = world(); days(at); at.w.tables.trip_availability = [];
    await sendAvailabilityNudges(at.trip.id, PEOPLE.host, [free], { info() {}, warn() {}, error() {} });
    assert.deepEqual(at.w.tables.availability_nudges!.map((n) => n.recipient_id).sort(), [PEOPLE.cohost, PEOPLE.member, PEOPLE.viewer].sort());
  });
});

describe("the brief of the day", () => {
  countsEverybody("is about the trip for everybody on it", async (who, { w, trip }) => {
    for (const t of ["daily_briefs", "daily_brief_dismissals", "user_preference_profiles", "trip_plan_items", "meetups", "meetup_invites", "trip_stages", "trip_proposals", "trip_destinations", "discovery_places"]) w.tables[t] ??= [];
    const { status, body, text } = await doors.ask(who, `/trips/${trip.id}/daily-brief?date=${day(0)}`);
    assert.equal(status, 200, text);
    if (body.access !== "full") { assert.equal(body.brief, null); return false; }
    assert.equal(body.brief.activeTripId, trip.id, text);
    return true;
  });
});

describe("events beside a trip", () => {
  const EVENT = thing(60);
  const events = ({ w }: World) => {
    w.tables.feature_flags!.push({ flag: "events_enabled", enabled: true });
    w.tables.events = [{ id: EVENT, host_id: PEOPLE.host, title: "Lanterns", visibility: "public", state: "open", status: "active", city: "Kyoto", location_name: "Gion", starts_at: `${day(2)}T18:00:00Z`, ends_at: `${day(2)}T20:00:00Z`, circle_id: null, trip_id: null }];
    for (const t of ["event_roles", "event_bans", "trip_plan_items", "user_restrictions", "trust_restrictions", "event_media"]) w.tables[t] ??= [];
  };
  countsEverybody("those near it are for everybody on it", async (who, at) => {
    events(at);
    const { status, text } = await doors.ask(who, `/events/near-trip/${at.trip.id}`);
    assert.ok(status === 200 || status === 403, text);
    return status === 200;
  });
  /** The app asks for a receipt of the list, and the database makes one for an owner or a member only (migration 4263). */
  const asTheApp = async (who: Who, at: World) => {
    const HIDDEN = thing(62), session = thing(63), token = `a.${Buffer.from(JSON.stringify({ session_id: session })).toString("base64url")}.${who}`;
    events(at); at.w.tables.events!.push({ ...at.w.tables.events![0]!, id: HIDDEN });
    at.w.tables.event_menu_private_hides = [{ viewer: PEOPLE[who], event: HIDDEN }, { viewer: PEOPLE.host, event: EVENT }];
    at.w.tokens[token] = PEOPLE[who];
    return doors.ask(token, `/events/near-trip/${at.trip.id}`, undefined, "GET", { "x-event-menu-evidence": "1" });
  };
  for (const who of ["cohost", "viewer"] as const) {
    it(`the app of a ${who} gets them as well, without a receipt and without the one they hid`, async () => {
      const { status, body, text } = await asTheApp(who, world());
      assert.equal(status, 200, text);
      assert.deepEqual(body.events.map((e: Row) => e.id), [EVENT]);
      assert.equal(body.evidenceResponse, null);
    });
    it(`the app of a ${who} is told when it can not be read what they hid`, async () => {
      const at = world(); at.w.readErrors.event_menu_private_hides = { code: "57014", message: "canceling statement" };
      const { status, body, text } = await asTheApp(who, at);
      assert.equal(status, 503, text);
      assert.equal(body.error, "degraded_unavailable");
      assert.equal(body.message, "Event preferences could not be checked");
    });
  }
  /** A viewer reads the trip and does not write its plan (domain/trips/policies/tripPolicy.ts, CONTRIBUTING_ROLES). */
  for (const [who, right] of Object.entries({ host: true, cohost: true, member: true, viewer: false, invited: false, record: false, stranger: false }) as [Who, boolean][]) {
    it(`one of them ${right ? "goes" : "does not go"} into its plan when a ${who} adds it`, async () => {
      const at = world(); events(at);
      const { status, text } = await doors.ask(who, `/events/${EVENT}/add-to-trip`, { tripId: at.trip.id });
      assert.equal(status, right ? 201 : 403, text);
      assert.equal(at.w.tables.trip_plan_items!.length, right ? 1 : 0);
    });
  }
});

describe("who is going to the same place", () => {
  const going = ({ w }: World) => { for (const t of ["user_suggestion_seen", "circle_memberships", "user_restrictions", "event_rsvps", "posts", "user_mutes", "recommendation_hides"]) w.tables[t] ??= []; };
  const both = "Both going to Kyoto";
  const PAGES: Record<string, (who: Who, other: Who) => Promise<boolean>> = {
    "on a profile": async (who, other) => { const { status, text } = await doors.ask(who, `/users/${PEOPLE[other]}`); assert.equal(status, 200, text); return text.includes(both); },
    "in a search": async (who, other) => { const { status, body, text } = await doors.ask(who, `/users/search?q=${other}`); assert.equal(status, 200, text); return JSON.stringify(body.users.find((u: Row) => u.id === PEOPLE[other]) ?? {}).includes(both); },
    "among the suggestions": async (who, other) => { const { status, body, text } = await doors.ask(who, "/users/suggestions"); assert.equal(status, 200, text); return JSON.stringify((body.users ?? body.suggestions).find((u: Row) => u.id === PEOPLE[other]) ?? {}).includes(both); },
  };
  for (const [page, told] of Object.entries(PAGES)) {
    countsEverybody(`${page}: everybody on the trip is told of it`, async (who, at) => { going(at); return told(who, "host"); });
    countsEverybody(`${page}: and everybody on it is named`, async (who, at) => { going(at); return told("host", who); });
  }
});

describe("the drawn cover of a trip that is not shown to people outside", () => {
  const PATH = (trip: Row) => `generated-visuals/trip/${trip.id}/${thing(61)}/hero.webp`;
  const drawn = (over: Row = {}) => {
    const at = world({ show_header_publicly: false, ...over });
    at.trip.cover_url = `https://x.test/storage/v1/object/public/post-media/${PATH(at.trip)}`;
    at.w.tables.generated_visuals = [{ id: thing(61), hero_path: PATH(at.trip), entity_type: "trip", entity_id: at.trip.id, owner_user_id: PEOPLE.host, status: "ready" }];
    for (const t of ["circle_member_visibility_overrides", "trip_ownership_transfers"]) at.w.tables[t] ??= [];
    at.w.files.add(`post-media/${PATH(at.trip)}`);
    return at;
  };
  const seen = async (who: Who, { trip }: World): Promise<"the picture" | "the general one" | "nothing"> => {
    const url = `post-media/${PATH(trip)}`, { status, body, text } = await doors.ask(who, "/media/sign", { urls: [url] });
    assert.equal(status, 200, text);
    return body.signed[url] === null ? "nothing" : body.signed[url].includes("generic-event-cover") ? "the general one" : "the picture";
  };
  for (const who of ["host", ...ON_IT] as const) it(`a ${who} sees it`, async () => { assert.equal(await seen(who, drawn()), "the picture"); });
  for (const who of NOT_ON_IT) it(`${who}: nothing while the trip goes on`, async () => { assert.equal(await seen(who, drawn()), "nothing"); });
});
