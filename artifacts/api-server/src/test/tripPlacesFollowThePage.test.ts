/**
 * What other places tell of a trip is what its own page tells.
 *
 * tripListsFollowThePage.test.ts holds the plans, the journeys and the search
 * by name against the page of a trip (GET /trips/:id). This file does the same
 * for the list of a person's trips on their profile, for the city somebody
 * travels in, for what hangs on a journey (its events and its people), for the
 * trips that a search in Media names beside a photo, for the line "Both going to"
 * beside a person, for what they are doing now, which an event's page decides,
 * and for the travellers that Compass names. Every answer comes from the real route, and so does the page it is
 * held against.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripPlacesFollowThePage.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { _clearAllSeen } from "../lib/suggestionSeenCache.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { clearCompassProfileCache } from "../compass/CompassProfileService.js";
import { loadOwnerFieldVisibility } from "../services/passport/PassportPrivacyGuard.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

type Row = Record<string, any>;
type Answer = { status: number; body: any };

const person = (n: number) => `ad000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const PEOPLE = {
  traveller: person(1), // whose profile and Passport are read; the organizer of the trips below
  crew: person(2), // on every trip below
  stranger: person(3),
  friend: person(4), // of the traveller
  otherCrew: person(5), // on another trip with the traveller
  host: person(6), // of the events
  friendOfHost: person(7),
  friendOfBoth: person(8),
  blocked: person(9), // by the traveller
} as const;
type Person = keyof typeof PEOPLE;
type Reader = Person | "signedOut";
const OTHERS: Reader[] = ["crew", "stranger", "friend", "otherCrew", "host", "friendOfHost", "friendOfBoth", "blocked", "signedOut"];

const RECORD = { access: "retained_record_only", restored_by_appeal: "appeal-1" };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const tripId = (n: number) => `ad000000-0000-4000-b000-${String(n).padStart(12, "0")}`;

let w: OwnedFilesWorld;
let server: http.Server;
let base = "";
let names: Record<string, string> = {};

function addTrip(name: string, over: Row = {}, crew: Person[] = ["crew"]): Row {
  const n = Object.keys(names).length + 1;
  const row = {
    id: tripId(n), owner_id: PEOPLE.traveller, title: `Harvest ${name}`, status: "active", visibility: "public",
    destination_city: `City of ${name}`, destination_country: "Portugal", start_date: day(-2), end_date: day(6), timezone: null, cover_url: `https://covers.invalid/${n}.jpg`,
    show_on_profile: true, show_exact_dates: true, show_destination_city: true, show_header_publicly: true, show_in_discovery: true, created_at: `2026-01-${String(n).padStart(2, "0")}T00:00:00Z`, ...over,
  };
  names[row.id] = name;
  w.tables.trips!.push(row);
  if (row.owner_id === PEOPLE.traveller) w.tables.trip_members!.push({ trip_id: row.id, user_id: row.owner_id, role: "owner", status: "accepted", permissions: {}, trips: row });
  for (const who of crew) w.tables.trip_members!.push({ trip_id: row.id, user_id: PEOPLE[who], role: "member", status: "accepted", permissions: {}, trips: row });
  return row;
}
const friends = (a: Person, b: Person) => {
  w.tables.user_follows!.push({ follower_id: PEOPLE[a], following_id: PEOPLE[b] }, { follower_id: PEOPLE[b], following_id: PEOPLE[a] });
  const [user_a, user_b] = [PEOPLE[a], PEOPLE[b]].sort();
  w.tables.user_friendships!.push({ user_a, user_b });
};

beforeEach(() => {
  _resetRateLimit();
  w = ownedFilesWorld();
  names = {};
  _markPostgrestBackedForTest(w.client);
  const everyone = Object.entries(PEOPLE) as Array<[Person, string]>;
  for (const [name, userId] of everyone) w.tokens[name] = userId;
  for (const table of ["trips", "trip_members", "blocks", "user_follows", "user_friendships", "feature_flags", "user_privacy_settings", "profile_privacy_settings", "user_account_states", "events", "event_rsvps", "event_roles", "posts", "friend_requests", "message_thread_members", "users_seen_suggestions", "passport_memories", "user_stamps", "passport_stamps", "plan_checkins", "hidden_gems"]) w.tables[table] = [];
  w.tables.profiles = everyone.map(([name, userId]) => ({
    id: userId, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: name, username: name, name,
    home_city: "Oslo", current_city: "Oslo", avatar_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z", verified: false, date_of_birth: "1990-01-01",
  }));
  w.tables.profile_privacy_settings!.push({ user_id: PEOPLE.traveller, profile_visibility: "public", show_current_city: true });
  friends("friend", "traveller");
  friends("friendOfBoth", "traveller");
  friends("friendOfBoth", "host");
  friends("friendOfHost", "host");
  w.tables.blocks!.push({ id: "block-1", blocker_id: PEOPLE.traveller, blocked_id: PEOPLE.blocked });
  _setTestClient(w.client, true);
});

const realFetch = globalThis.fetch;
before(async () => {
  globalThis.fetch = async (input, init) => {
    const { hostname } = new URL(input instanceof Request ? input.url : String(input));
    if (hostname !== "127.0.0.1") throw new TypeError(`not asked in a test: ${hostname}`);
    return realFetch(input, init);
  };
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  for (const name of ["trips", "trips-expansion", "passport", "events", "profileTabs", "mediaWorld", "follows", "compass"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
  app.use(globalErrorHandler);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => { globalThis.fetch = realFetch; server.closeAllConnections(); server.close(); _clearTestClient(); });

async function get(who: Reader, path: string): Promise<Answer> {
  const r = await fetch(base + path, { headers: who === "signedOut" ? {} : { authorization: `Bearer ${who}` } });
  return { status: r.status, body: await r.json().catch(() => null) };
}

/** What the page of a trip answers this person, or null when it is closed to them. */
async function pageOf(who: Reader, id: string): Promise<Row | null> {
  const r = await get(who, `/trips/${id}`);
  return r.status === 200 && r.body.locked !== true ? r.body : null;
}
const journeysOf = (r: Answer): Row[] => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.journeys.years.flatMap((y: Row) => y.countries.flatMap((c: Row) => c.cities.flatMap((x: Row) => x.journeys)));
};
async function passportOf(who: Reader): Promise<Row> {
  const r = await get(who, `/passport/${PEOPLE.traveller}/projection`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.projection;
}

describe("the list of a person's trips", () => {
  const list = async (who: Reader, more = "") => {
    const r = await get(who, `/users/${PEOPLE.traveller}/trips${more}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as { items: Row[]; nextCursor: string | null };
  };
  const listed = async (who: Reader) => (await list(who)).items.map((t) => names[t.id]!).sort();

  it("has the public ones that are planned and shown on the profile", async () => {
    for (const visibility of ["public", "buddies", "invite", "private"]) addTrip(visibility, { visibility });
    addTrip("draft", { status: "draft" });
    addTrip("called off", { status: "cancelled" });
    addTrip("over", { status: "completed", start_date: day(-20), end_date: day(-12) });
    addTrip("off the profile", { show_on_profile: false });
    for (const who of OTHERS) {
      const seen = await listed(who);
      assert.deepEqual(seen, who === "blocked" ? [] : ["over", "public"], who);
      for (const t of w.tables.trips!) if (seen.includes(names[t.id]!)) assert.ok(await pageOf(who, t.id), `${who}: the page of ${names[t.id]} opens`);
    }
    assert.deepEqual(await listed("traveller"), ["called off", "draft", "off the profile", "over", "public"], "the person themselves");
  });

  it("tells of a trip what the page tells a visitor", async () => {
    addTrip("open");
    addTrip("city hidden", { show_destination_city: false });
    addTrip("picture hidden", { show_header_publicly: false });
    addTrip("dates hidden", { show_exact_dates: false });
    for (const who of ["stranger", "friend", "signedOut"] as const) {
      const { items } = await list(who);
      assert.equal(items.length, 4, who);
      for (const t of items) {
        const page = (await pageOf(who, t.id))!;
        const said = (x: Row) => [x.title, x.destinationCity, x.destinationCountry, x.startDate, x.endDate, x.coverUrl];
        assert.deepEqual(said(t), said(page), `${who}: ${names[t.id]}`);
      }
    }
    const own = Object.fromEntries((await list("traveller")).items.map((t) => [names[t.id], t]));
    assert.deepEqual([own["city hidden"]!.destinationCity, own["dates hidden"]!.startDate, own["picture hidden"]!.coverUrl], ["City of city hidden", day(-2), "https://covers.invalid/3.jpg"], "the person themselves");
  });

  it("has pages that say no day the trip's page does not say", async () => {
    addTrip("first", { show_exact_dates: false, start_date: day(-4) });
    addTrip("second", { show_exact_dates: false, start_date: day(-3) });
    addTrip("third", { show_exact_dates: false, start_date: day(-5) });
    addTrip("private", { visibility: "private", start_date: day(-1) });
    const read: string[] = [];
    for (let cursor: string | null = "", at = 0; cursor !== null && at < 9; at++) {
      const page: { items: Row[]; nextCursor: string | null } = await list("stranger", `?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      read.push(...page.items.map((t) => names[t.id]!));
      for (const n of [-1, -3, -4, -5]) assert.equal(JSON.stringify(page).includes(day(n)), false, "no day");
      cursor = page.nextCursor;
    }
    assert.deepEqual(read, ["third", "second", "first"], "each of them once, the newest first, whenever it begins");
  });
});

describe("the city somebody travels in", () => {
  const city = async (who: Reader) => { const s = (await passportOf(who)).travelerState; return [s.state, s.city, s.label] as const; };
  const cases: Array<[string, Row]> = [
    ["public", {}],
    ["buddies", { visibility: "buddies" }],
    ["invite", { visibility: "invite" }],
    ["private", { visibility: "private" }],
    ["off the profile", { show_on_profile: false }],
    ["city hidden", { show_destination_city: false }],
    ["draft", { status: "draft" }],
  ];

  it("is the one of a trip whose page tells it to the reader", async () => {
    for (const [name, over] of cases) {
      w.tables.trips = []; w.tables.trip_members = []; names = {};
      const t = addTrip(name, over);
      addTrip("another", { owner_id: PEOPLE.otherCrew, visibility: "private", status: "upcoming", start_date: day(20), end_date: day(28) }, ["traveller", "otherCrew"]);
      for (const who of ["friend", "crew", "otherCrew", "stranger", "signedOut"] as const) {
        const page = await pageOf(who, t.id);
        const [state, told, label] = await city(who);
        const open = page !== null && t.show_on_profile && t.status === "active";
        assert.equal(state, open ? "traveling" : "home", `${who}: ${name}`);
        const mayKnow = who === "friend" || who === "crew" || who === "otherCrew"; // the Passport tells a city to nobody else
        assert.equal(told, open && mayKnow ? page.destinationCity : null, `${who}: the city of ${name}`);
        assert.equal(label.includes("City of"), told !== null, `${who}: the label of ${name}`);
      }
      assert.deepEqual((await city("traveller")).slice(0, 2), t.status === "active" ? ["traveling", t.destination_city] : ["home", null], `the person themselves: ${name}`);
    }
  });

  it("is of the latest trip the reader may open, when there are several", async () => {
    addTrip("earlier", { start_date: day(-6) });
    addTrip("ended", { start_date: day(-5), end_date: day(-4) }); // "active" is still stored
    addTrip("later", { visibility: "private", start_date: day(-1) }, []);
    assert.equal((await city("friend"))[1], "City of earlier");
    assert.equal((await city("traveller"))[1], "City of later");
  });

  it("is what they entered themselves, when no trip tells it", async () => {
    addTrip("private", { visibility: "private" }, []);
    w.tables.profiles!.find((p) => p.id === PEOPLE.traveller)!.current_city = "Bergen";
    assert.deepEqual(await city("friend"), ["traveling", "Bergen", "Traveling · Bergen"]);
  });
});

describe("the events of a journey", () => {
  let trip: Row;
  const eventId = (n: number) => `ad000000-0000-4000-c000-${String(n).padStart(12, "0")}`;
  function addEvent(title: string, over: Row = {}): Row {
    const row = {
      id: eventId(w.tables.events!.length + 1), trip_id: trip.id, circle_id: null, host_id: PEOPLE.host, title, city: null, country: null, starts_at: `${day(0)}T18:00:00Z`, ends_at: null, state: "open", visibility: "public",
      verified_only: false, trust_score_min: null, age_min: null, age_max: null, created_at: "2026-01-01T00:00:00Z", ...over,
    };
    w.tables.events!.push(row);
    w.tables.event_rsvps!.push({ event_id: row.id, user_id: PEOPLE.traveller, status: "going" });
    return row;
  }
  const eventPageOpens = async (who: Reader, id: string) => { const r = await get(who, `/events/${id}`); return r.status === 200 && r.body.locked !== true; };
  const onJourney = async (who: Reader) => (journeysOf(await get(who, `/passport/${PEOPLE.traveller}/journeys`))[0]?.events ?? []).map((e: Row) => e.title).sort() as string[];
  const onFeatured = async (who: Reader) => ((await passportOf(who)).featuredJourney?.events ?? []).map((e: Row) => e.title).sort() as string[];
  beforeEach(() => { trip = addTrip("public"); });

  it("for friends are those of a host who is a friend of the reader", async () => {
    addEvent("Dinner of the host", { visibility: "friends_only" });
    addEvent("Dinner of the traveller", { visibility: "friends_only", host_id: PEOPLE.traveller });
    const told: Partial<Record<Reader, string[]>> = {
      friend: ["Dinner of the traveller"],
      friendOfBoth: ["Dinner of the host", "Dinner of the traveller"],
      traveller: ["Dinner of the host", "Dinner of the traveller"],
    };
    for (const who of ["friend", "friendOfBoth", "friendOfHost", "crew", "stranger", "traveller"] as const) {
      const seen = await onJourney(who);
      assert.deepEqual(seen, told[who] ?? [], who);
      assert.deepEqual(await onFeatured(who), seen, `${who}: the featured journey`);
      for (const e of w.tables.events!) if (seen.includes(e.title)) assert.ok(await eventPageOpens(who, e.id), `${who}: the page of ${e.title} opens`);
    }
    // Whoever answered the event, or helps with it, may open its page.
    w.tables.event_rsvps!.push({ event_id: eventId(1), user_id: PEOPLE.friend, status: "going" });
    assert.ok(await eventPageOpens("friend", eventId(1)), "control");
    assert.deepEqual(await onJourney("friend"), ["Dinner of the host", "Dinner of the traveller"]);
  });

  it("are not told of a page that is closed to the reader", async () => {
    w.tables.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
    addEvent("Open evening");
    addEvent("Evening for verified people", { verified_only: true });
    addEvent("Without its host", { host_id: null });
    w.tables.profiles!.find((p) => p.id === PEOPLE.crew)!.verified = true;
    const all = w.tables.events!.map((e) => e.title as string).sort();
    for (const who of ["friend", "crew", "stranger", "traveller"] as const) {
      const seen = await onJourney(who);
      assert.deepEqual(seen, who === "traveller" ? all : who === "crew" ? ["Evening for verified people", "Open evening"] : ["Open evening"], who);
      assert.deepEqual(await onFeatured(who), seen, `${who}: the featured journey`);
      if (who === "traveller") continue; // they were there, whatever has become of its page
      for (const e of w.tables.events!) assert.equal(await eventPageOpens(who, e.id), seen.includes(e.title), `${who}: the page of ${e.title}`);
    }
    w.tables.blocks!.push({ id: "block-2", blocker_id: PEOPLE.host, blocked_id: PEOPLE.friend });
    assert.deepEqual(await onJourney("friend"), [], "a block with the host");
    assert.equal(await eventPageOpens("friend", eventId(1)), false, "control: the page");
    assert.deepEqual(await onJourney("stranger"), ["Open evening"], "control: somebody else");
  });

  it("are also those the person went to meanwhile, and all of them are asked about, however many", async () => {
    w.tables.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
    for (let n = 1; n <= 105; n++) addEvent(`For verified people ${n}`, { verified_only: true });
    addEvent("Festival", { trip_id: null });
    addEvent("Festival for friends", { trip_id: null, visibility: "friends_only" });
    addEvent("Festival, called off", { trip_id: null, state: "cancelled" });
    addEvent("Festival a month later", { trip_id: null, starts_at: `${day(36)}T18:00:00Z` });
    assert.deepEqual(await onJourney("stranger"), ["Festival"]);
    assert.deepEqual(await onJourney("friendOfBoth"), ["Festival", "Festival for friends"]);
  });

  it("are left out while it cannot be read whether their page opens", async () => {
    addEvent("Open evening");
    addEvent("Dinner of the traveller", { visibility: "friends_only", host_id: PEOPLE.traveller });
    assert.equal((await onJourney("friend")).length, 2, "control");
    w.readErrors.event_roles = { code: "XX000", message: "down" };
    assert.deepEqual(await onJourney("friend"), []);
    assert.equal(journeysOf(await get("friend", `/passport/${PEOPLE.traveller}/journeys`)).length, 1, "the journey itself stays");
    assert.equal((await onJourney("traveller")).length, 2, "the person themselves");
  });
});

describe("the people of a journey", () => {
  const handles = (people: Row[] | undefined) => (people ?? []).map((p) => p.handle as string).sort();
  const onJourney = async (who: Reader) => handles(journeysOf(await get(who, `/passport/${PEOPLE.traveller}/journeys`))[0]?.people);
  const onFeatured = async (who: Reader) => handles((await passportOf(who)).featuredJourney?.people);

  it("are named to whoever the trip's page names its crew to", async () => {
    for (const visibility of ["public", "buddies"]) {
      w.tables.trips = []; w.tables.trip_members = []; names = {};
      const t = addTrip(visibility, { visibility }, ["crew", "host"]);
      const told: Partial<Record<Reader, string[]>> = { crew: ["host"], host: ["crew"], traveller: ["crew", "host"] };
      for (const who of [...OTHERS, "traveller"] as Reader[]) {
        const people = who === "signedOut" ? await onFeatured(who) : await onJourney(who);
        assert.deepEqual(people, told[who] ?? [], `${who}: ${visibility}`);
        assert.deepEqual(await onFeatured(who), people, `${who}: the featured journey, ${visibility}`);
        assert.equal((await get(who, `/trips/${t.id}/members`)).status === 200, people.length > 0, `${who}: the crew on the trip's page, ${visibility}`);
      }
    }
  });

  it("are named to who has the record of a trip that is over, until it has new dates", async () => {
    const t = addTrip("over", { status: "completed", start_date: day(-20), end_date: day(-12) }, ["crew", "host"]);
    w.tables.trip_members!.find((m) => m.user_id === PEOPLE.crew)!.permissions = RECORD;
    assert.equal((await get("crew", `/trips/${t.id}/members`)).status, 200, "control: the crew on the trip's page");
    assert.deepEqual(await onJourney("crew"), ["host"]);
    Object.assign(t, { status: "active", start_date: day(-1), end_date: day(3) });
    assert.equal((await get("crew", `/trips/${t.id}/members`)).status, 403, "control: with new dates");
    assert.deepEqual(await onJourney("crew"), []);
    assert.equal(journeysOf(await get("crew", `/passport/${PEOPLE.traveller}/journeys`)).length, 1, "the public trip itself stays");
  });

  it("who shared a moment on the trip are named to the same readers", async () => {
    const t = addTrip("public", {}, ["crew"]);
    w.tables.shared_moments = [{ id: "moment-1", trip_id: t.id, owner_id: PEOPLE.traveller }];
    w.tables.shared_moment_memberships = [{ moment_id: "moment-1", user_id: PEOPLE.host, status: "accepted" }];
    assert.deepEqual(await onJourney("crew"), ["host"]);
    for (const who of ["stranger", "friend"] as const) assert.deepEqual(await onJourney(who), [], who);
  });
});

describe("the trips that a search in Media names beside a photo", () => {
  function addPhoto(trip: Row): void {
    const id = `ad000000-0000-4000-d000-${String(w.tables.posts!.length + 1).padStart(12, "0")}`;
    w.tables.posts!.push({
      id, author_id: PEOPLE.traveller, content: "Lantern photo", visibility: "public", status: "active", post_status: "published", publish_at: null, category: null,
      canonical_place_id: null, trip_id: trip.id, location_city: "Porto", location_country: "Portugal", created_at: `${day(-1)}T10:00:00Z`,
      post_media: [{ id: `ad000000-0000-4000-e000-${id.slice(-12)}`, post_id: id, media_type: "image", processing_status: "ready", moderation_status: "approved", public_url: "https://media.invalid/1.jpg", sort_order: 0, width: 10, height: 10 }],
      profiles: { ...w.tables.profiles!.find((p) => p.id === PEOPLE.traveller)! },
    });
  }
  async function search(who: Reader): Promise<{ photos: number; trips: string[]; undetermined: string[] }> {
    const r = await get(who, "/media/search?q=lantern");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { photos: r.body.media.length, trips: r.body.experiences.map((x: Row) => names[x.id]).sort(), undetermined: r.body.undetermined };
  }

  it("are those shown in Discover, and the reader's own", async () => {
    addPhoto(addTrip("in Discover"));
    addPhoto(addTrip("not in Discover", { show_in_discovery: false }));
    addPhoto(addTrip("over", { status: "completed", start_date: day(-20), end_date: day(-12) }));
    addPhoto(addTrip("private", { visibility: "private" }));
    const all = ["in Discover", "not in Discover", "over", "private"];
    for (const who of ["stranger", "friend", "crew", "traveller"] as const) {
      const own = who === "crew" || who === "traveller";
      assert.deepEqual(await search(who), { photos: 4, trips: own ? all : ["in Discover", "over"], undetermined: [] }, who);
    }
  });

  it("leave their place in the answer to others when they are not named", async () => {
    for (let n = 1; n <= 12; n++) addPhoto(addTrip(`hidden ${n}`, { show_in_discovery: false }));
    addPhoto(addTrip("shown"));
    assert.deepEqual((await search("stranger")).trips, ["shown"]);
  });

  it("are not known, rather than absent, while it cannot be read which are shown", async () => {
    addPhoto(addTrip("in Discover"));
    w.readErrors.trips = { code: "XX000", message: "down" };
    const seen = await search("stranger");
    assert.deepEqual([seen.photos, seen.trips], [1, []]);
    assert.ok(seen.undetermined.includes("experiences"));
    delete w.readErrors.trips;
    assert.deepEqual((await search("stranger")).trips, ["in Discover"], "control");
  });
});

describe("the line 'Both going to' beside a person", () => {
  /** What the search, the suggestions and both doors of the profile say to this reader about the traveller. They agree, or have no such person. */
  async function said(who: Reader): Promise<string | null> {
    _clearAllSeen(); // whoever was suggested once is not suggested again at once
    const found = await get(who, "/users/search?q=traveller"), suggested = await get(who, "/users/suggestions");
    const page = await get(who, `/users/${PEOPLE.traveller}`), byHandle = await get(who, "/users/by-handle/traveller");
    for (const r of [found, suggested, page, byHandle]) assert.equal(r.status, 200, JSON.stringify(r.body));
    const inList = (r: Answer) => r.body.users.find((u: Row) => u.id === PEOPLE.traveller)?.reason as string | null;
    const all = [inList(found), page.body.reason, byHandle.body.reason] as Array<string | null>;
    if (who !== "friend" && who !== "friendOfBoth") all.push(inList(suggested)); // who follows somebody already gets no suggestion of them
    assert.equal(new Set(all).size, 1, `${who}: ${JSON.stringify(all)}`);
    return all[0]!;
  }
  /** The reader plans a trip of their own to the same city, at another time. */
  const alsoPlans = (who: Person, like: Row, over: Row = {}) =>
    addTrip(`own trip of ${who}`, { owner_id: PEOPLE[who], visibility: "private", status: "planning", destination_city: like.destination_city, start_date: day(300), end_date: day(301), ...over }, []);
  const READERS = ["stranger", "friend", "crew"] as const;

  it("is about a trip whose page tells the reader where it goes", async () => {
    const cases: Array<[string, Row]> = [
      ["public", {}], ["buddies", { visibility: "buddies" }], ["invite", { visibility: "invite" }], ["private", { visibility: "private" }],
      ["off the profile", { show_on_profile: false }], ["city hidden", { show_destination_city: false }],
      ["draft", { status: "draft" }], ["called off", { status: "cancelled" }], ["done", { status: "completed" }], ["planning", { status: "planning" }], ["upcoming", { status: "upcoming" }],
    ];
    for (const [name, over] of cases) {
      w.tables.trips = []; w.tables.trip_members = []; names = {};
      const t = addTrip(name, over);
      for (const who of READERS) alsoPlans(who, t);
      for (const who of READERS) {
        const page = await pageOf(who, t.id);
        const told = page !== null && !["draft", "cancelled", "completed"].includes(t.status) && (who === "crew" || t.show_on_profile);
        assert.equal(await said(who), told ? `Both going to ${page!.destinationCity ?? page!.destinationCountry}` : null, `${who}: ${name}`);
      }
    }
  });

  it("names the country when only that is the same", async () => {
    const t = addTrip("public");
    alsoPlans("stranger", t, { destination_city: "Faro" });
    assert.equal(await said("stranger"), "Both going to Portugal");
    t.visibility = "private";
    assert.equal(await said("stranger"), null);
  });

  it("is also about a trip of somebody else that the person is on, if its page opens", async () => {
    const t = addTrip("of the host", { owner_id: PEOPLE.host }, ["traveller", "crew"]);
    for (const who of READERS) alsoPlans(who, t);
    const line = "Both going to City of of the host", seat = w.tables.trip_members!.find((m) => m.trip_id === t.id && m.user_id === PEOPLE.traveller)!;
    for (const who of READERS) assert.equal(await said(who), line, who);
    Object.assign(t, { start_date: day(-9), end_date: day(-8) }); // "active" is still stored
    for (const who of READERS) assert.equal(await said(who), null, `${who}: over`);
    Object.assign(t, { start_date: day(-2), end_date: day(6) });
    seat.permissions = RECORD;
    for (const who of READERS) assert.equal(await said(who), null, `${who}: they only have the record of it`);
    seat.permissions = {};
    w.tables.blocks!.push({ id: "block-2", blocker_id: PEOPLE.host, blocked_id: PEOPLE.stranger });
    assert.equal(await pageOf("stranger", t.id), null, "control: the page is closed after a block");
    assert.equal(await said("stranger"), null, "a block with its organizer");
    t.visibility = "private";
    for (const who of READERS) assert.equal(await said(who), who === "crew" ? line : null, `${who}: private`);
  });

  it("is about trips the reader is on themselves, not one they only have the record of", async () => {
    const t = addTrip("public"), other = addTrip("of the host", { owner_id: PEOPLE.host, visibility: "private", destination_city: t.destination_city }, ["stranger"]);
    assert.equal(await said("stranger"), "Both going to City of public", "control");
    w.tables.trip_members!.find((m) => m.trip_id === other.id)!.permissions = RECORD;
    assert.equal(await pageOf("stranger", other.id), null, "control: its page");
    assert.equal(await said("stranger"), null);
  });

  it("is left out by whoever does not show their coming trips, except to who is on the trip", async () => {
    const t = addTrip("public"), settings = w.tables.profile_privacy_settings!.find((p) => p.user_id === PEOPLE.traveller)!;
    for (const who of READERS) alsoPlans(who, t);
    settings.show_upcoming_trips = true;
    for (const who of READERS) assert.equal(await said(who), "Both going to City of public", `${who}: control`);
    settings.show_upcoming_trips = false;
    for (const who of READERS) assert.equal(await said(who), who === "crew" ? "Both going to City of public" : null, who);
  });

  it("is left out for a profile or a Passport that is private", async () => {
    const t = addTrip("public"), profile = w.tables.profiles!.find((p) => p.id === PEOPLE.traveller)!;
    alsoPlans("stranger", t);
    assert.equal(await said("stranger"), "Both going to City of public", "control");
    for (const over of [{ passport_visibility: "private" }, { is_private: true }]) {
      Object.assign(profile, { passport_visibility: "public", is_private: false }, over);
      const found = await get("stranger", "/users/search?q=traveller");
      assert.equal(found.body.users.find((u: Row) => u.id === PEOPLE.traveller).reason, null, JSON.stringify(over));
      for (const path of [`/users/${PEOPLE.traveller}`, "/users/by-handle/traveller"]) assert.equal((await get("stranger", path)).body.reason, null, `${path} ${JSON.stringify(over)}`);
    }
  });

  it("is left out while it cannot be read what the reader may know", async () => {
    alsoPlans("stranger", addTrip("public"));
    const reason = async () => {
      const r = await get("stranger", `/users/${PEOPLE.traveller}`);
      assert.equal(r.status, 200, "the profile itself is there");
      return r.body.reason;
    };
    assert.equal(await reason(), "Both going to City of public", "control");
    w.readErrors.profile_privacy_settings = { code: "XX000", message: "down" };
    assert.equal(await reason(), null);
    delete w.readErrors.profile_privacy_settings;
    assert.equal(await reason(), "Both going to City of public", "control: afterwards");
  });
});

describe("the city of a trip in the Passport", () => {
  const CITY = "City of the harvest";
  let t: Row;
  /** On the trip: a memory, a stamp with a check-in, an event and a place they recommend, all in its city and open to everybody. */
  beforeEach(() => {
    t = addTrip("the harvest");
    const at = `${day(-1)}T10:00:00Z`, mine = { user_id: PEOPLE.traveller, country: "Portugal", city: CITY, earned_at: at, created_at: at };
    w.tables.passport_memories!.push({ ...mine, id: "memory-1", status: "active", title: "Morning walk", visibility: "public", trip_id: t.id });
    w.tables.user_stamps!.push({ ...mine, id: "stamp-1", source_type: "trips", source_id: t.id, is_revoked: false, visibility: "public", stamp_definitions: { slug: "long_haul", name: "Long haul", evidences_presence: true } });
    w.tables.plan_checkins!.push({ user_id: PEOPLE.traveller, trip_id: t.id, status: "arrived", checked_in_at: at });
    w.tables.events!.push({
      id: "ad000000-0000-4000-c000-000000000001", trip_id: t.id, circle_id: null, host_id: PEOPLE.traveller, title: "Dinner", city: CITY, country: "Portugal", starts_at: at, ends_at: null, state: "open", visibility: "public",
      verified_only: false, trust_score_min: null, age_min: null, age_max: null, created_at: at,
    });
    w.tables.hidden_gems!.push({ id: "gem-1", submitted_by: PEOPLE.traveller, name: "Rooftop", category: "food", city: CITY, country: "Portugal", neighborhood: null, status: "active", visibility: "public", sensitivity_level: "public", moderation_status: "visible", merged_into: null, created_at: at });
  });
  const READERS = ["stranger", "friend", "signedOut", "crew", "traveller"] as const;
  const onTrip = (who: Reader) => who === "crew" || who === "traveller";

  it("stands in the plans when the trip's page tells it", async () => {
    for (const shown of [true, false]) {
      t.show_destination_city = shown;
      for (const who of READERS) {
        const plan = (await passportOf(who)).upcomingPlans.find((p: Row) => p.tripId === t.id), page = (await pageOf(who, t.id))!;
        assert.deepEqual([plan.destinationCity, plan.destinationCountry], [shown || onTrip(who) ? CITY : null, "Portugal"], `${who}: ${shown}`);
        assert.equal(plan.destinationCity, page.destinationCity ?? null, `${who}: as on the page, ${shown}`);
      }
    }
  });

  it("stands in a journey, and in what hangs on it, when the trip's page tells it", async () => {
    for (const shown of [true, false]) {
      t.show_destination_city = shown;
      for (const who of READERS) {
        const about = `${who}: ${shown}`, told = shown || onTrip(who);
        const featured = (await passportOf(who)).featuredJourney as Row | null;
        if (who === "signedOut") { assert.equal(featured ?? null, null, "journeys are for who is signed in"); continue; }
        const answer = await get(who, `/passport/${PEOPLE.traveller}/journeys`), [j] = journeysOf(answer);
        for (const x of [j!, answer.body.journeys.featured, featured!]) {
          assert.deepEqual([x.city, x.country, x.title], [told ? CITY : null, "Portugal", "Harvest the harvest"], about);
          assert.deepEqual([x.memories.map((m: Row) => [m.title, m.city]), x.stamps.map((m: Row) => [m.name, m.city])], [[["Morning walk", told ? CITY : null]], [["Long haul", told ? CITY : null]]], about);
          assert.deepEqual([x.events.map((e: Row) => e.city), x.recommendations.map((e: Row) => e.city)], told ? [[CITY], [CITY]] : [[], []], about);
        }
        assert.equal(JSON.stringify([answer.body, featured]).includes(CITY), told, `${about}: anywhere`);
      }
    }
  });

  it("counts for 'heading to the same place' when the trip's page tells it", async () => {
    for (const who of ["friend", "crew"] as const) addTrip(`own trip of ${who}`, { owner_id: PEOPLE[who], visibility: "private", status: "upcoming", destination_city: CITY, start_date: day(300), end_date: day(301) }, []);
    const same = async (who: Reader) => (await get(who, `/passport/${PEOPLE.traveller}/shared-context`)).body.sharedContext.facts.some((f: Row) => f.key === "both_going_to");
    for (const shown of [true, false]) {
      t.show_destination_city = shown;
      for (const who of ["friend", "crew"] as const) assert.equal(await same(who), shown || onTrip(who), `${who}: ${shown}`);
    }
  });
});

describe("what somebody is doing now, in the Passport", () => {
  const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const eventId = (n: number) => `ad000000-0000-4000-c000-${String(n).padStart(12, "0")}`;
  /** An event that is on and that the traveller goes to. The first one ends first. */
  function addEvent(over: Row = {}): Row {
    const n = w.tables.events!.length + 1;
    const row = {
      id: eventId(n), trip_id: null, circle_id: null, host_id: PEOPLE.host, title: "Dinner", city: `Town ${n}`, country: "Portugal", starts_at: at(-n), ends_at: at(n), state: "started", visibility: "public",
      verified_only: false, trust_score_min: null, age_min: null, age_max: null, created_at: at(-99), ...over,
    };
    w.tables.events!.push(row);
    w.tables.event_rsvps!.push({ event_id: row.id, user_id: PEOPLE.traveller, status: "going" });
    return row;
  }
  const opens = async (who: Reader, id: string) => { const r = await get(who, `/events/${id}`); return r.status === 200 && r.body.locked !== true; };
  const now = async (who: Reader): Promise<Row> => (await passportOf(who)).travelerState;
  /** Friends of the traveller, people on a trip with them, and the traveller. */
  const NEAR: Reader[] = ["traveller", "friend", "friendOfBoth", "crew"];
  const ALL: Reader[] = ["traveller", ...OTHERS.filter((who) => who !== "blocked")];
  beforeEach(() => { addTrip("the shared one", { status: "upcoming", start_date: day(30), end_date: day(40) }); });

  it("is an event for friends and people on a trip with them, when its page opens to them", async () => {
    const e = addEvent(), seen: Record<string, Reader[]> = {};
    for (const visibility of ["public", "friends_only", "invite_only"]) {
      e.visibility = visibility;
      seen[visibility] = [];
      for (const who of ALL) {
        const s = await now(who), told = NEAR.includes(who) && await opens(who, e.id);
        assert.deepEqual([s.state === "at_event", s.validFrom, s.expiresAt, s.city === e.city], [told, told ? e.starts_at : null, told ? e.ends_at : null, told], `${who}: ${visibility}`);
        if (told) seen[visibility]!.push(who);
      }
    }
    assert.deepEqual(seen, { public: ["traveller", "crew", "friend", "friendOfBoth"], friends_only: ["traveller", "friendOfBoth"], invite_only: ["traveller"] });
  });

  it("is, of several events, the first to end whose page opens", async () => {
    const closed = addEvent({ visibility: "invite_only" }), open = addEvent();
    assert.deepEqual([(await now("traveller")).city, (await now("friend")).city, (await now("friend")).expiresAt], [closed.city, open.city, open.ends_at]);
    w.tables.event_rsvps!.push({ event_id: closed.id, user_id: PEOPLE.friend, status: "going" });
    assert.equal(await opens("friend", closed.id), true, "a guest may open it");
    assert.equal((await now("friend")).city, closed.city);
  });

  it("is no event while it cannot be read whether its page opens", async () => {
    addEvent();
    assert.equal((await now("friend")).state, "at_event", "control");
    w.readErrors.event_roles = { code: "XX000", message: "down" };
    assert.deepEqual([(await now("friend")).state, (await now("traveller")).state], ["home", "at_event"]);
  });

  it("is a stop on the way for the same people", async () => {
    w.tables.route_plans = [{ id: "route-1", owner_user_id: PEOPLE.traveller, status: "active" }];
    const stop = { route_plan_id: "route-1", checkpoint_status: "arrived", arrived_at: at(-1), planned_arrival_time: at(-1), planned_departure_time: at(2) };
    w.tables.route_stops = [stop];
    for (const who of ALL) {
      const s = await now(who), told = NEAR.includes(who);
      assert.deepEqual([s.state === "exploring", s.validFrom, s.expiresAt], [told, told ? stop.arrived_at : null, told ? stop.planned_departure_time : null], who);
    }
  });

  it("is told to nobody else by a person who does not show their current city", async () => {
    addEvent();
    w.tables.profile_privacy_settings![0]!.show_current_city = false;
    for (const who of ALL) assert.equal((await now(who)).state === "at_event", who === "traveller", who);
  });
});

describe("the switch 'Show upcoming trips' in the Passport", () => {
  let coming: Row;
  beforeEach(() => {
    coming = addTrip("the coming one", { status: "upcoming", start_date: day(30), end_date: day(40) });
    addTrip("the present one", { start_date: day(-1), end_date: day(3) });
    addTrip("the past one", { status: "completed", start_date: day(-40), end_date: day(-30) });
  });
  const shows = (on: boolean) => { w.tables.profile_privacy_settings![0]!.show_upcoming_trips = on; };
  const told = async (who: Reader) => {
    const plans = (await passportOf(who)).upcomingPlans.map((p: Row) => names[p.tripId]).sort();
    const journeys = who === "signedOut" ? [] : journeysOf(await get(who, `/passport/${PEOPLE.traveller}/journeys`)).map((j) => names[j.tripId]).sort();
    return [plans, journeys];
  };
  const ALL: Reader[] = OTHERS.filter((who) => who !== "blocked");

  it("keeps plans, and journeys that are not over, to the person", async () => {
    const PLANS = ["the coming one", "the present one"], EVERY = [...PLANS, "the past one"].sort();
    for (const on of [true, false]) {
      shows(on);
      assert.deepEqual(await told("traveller"), [PLANS, EVERY], `their own: ${on}`);
      for (const who of ALL) assert.deepEqual(await told(who), [on ? PLANS : [], who === "signedOut" ? [] : on ? EVERY : ["the past one"]], `${who}: ${on}`);
    }
  });

  it("is also followed by the featured journey", async () => {
    w.tables.passport_memories!.push({ id: "memory-1", user_id: PEOPLE.traveller, status: "active", title: "Packing", visibility: "public", trip_id: coming.id, city: null, country: null, earned_at: at0, created_at: at0 });
    for (const on of [true, false]) {
      shows(on);
      const journey = async (who: Reader) => names[(await passportOf(who)).featuredJourney.tripId];
      assert.deepEqual([await journey("traveller"), await journey("friend")], ["the coming one", on ? "the coming one" : "the past one"], String(on));
    }
  });
  const at0 = `${day(-1)}T10:00:00Z`;

  it("is followed by 'heading to the same place', except for who is on the trip", async () => {
    for (const who of ["friend", "crew"] as const) addTrip(`own trip of ${who}`, { owner_id: PEOPLE[who], visibility: "private", status: "upcoming", destination_city: coming.destination_city, start_date: day(300), end_date: day(301) }, []);
    const same = async (who: Reader) => (await get(who, `/passport/${PEOPLE.traveller}/shared-context`)).body.sharedContext.facts.some((f: Row) => f.key === "both_going_to");
    for (const on of [true, false]) {
      shows(on);
      assert.deepEqual([await same("friend"), await same("crew")], [on, true], String(on));
    }
  });

  it("counts as on when nothing is stored, and as off while it cannot be read", async () => {
    const stored = w.tables.profile_privacy_settings!.splice(0);
    assert.deepEqual((await told("friend"))[0], ["the coming one", "the present one"], "nothing stored");
    w.tables.profile_privacy_settings!.push(...stored);
    w.readErrors.profile_privacy_settings = { code: "XX000", message: "down" };
    assert.equal((await loadOwnerFieldVisibility(w.client, PEOPLE.traveller)).showUpcomingTrips, false);
    for (const path of ["projection", "journeys"]) assert.equal((await get("friend", `/passport/${PEOPLE.traveller}/${path}`)).body.error, "db_error", path); // the relationship is not known either
  });
});

describe("the travellers that Compass names", () => {
  beforeEach(() => {
    invalidateFlagsCache();
    clearCompassProfileCache();
    w.tables.feature_flags!.push({ flag: "COMPASS_ENABLED", enabled: true });
    for (const p of w.tables.profiles!) Object.assign(p, { home_city: p.id === PEOPLE.traveller ? "Lima" : "Oslo", current_city: null, spoken_languages: [], interests: [], travel_styles: [] });
    // One step ahead of the traveller, as long as nothing is said for the traveller.
    of("host").verified = true;
  });
  const of = (who: Person) => w.tables.profiles!.find((p) => p.id === PEOPLE[who])!;
  const people = async (who: Person, more = ""): Promise<Row[]> => {
    clearCompassProfileCache();
    const r = await get(who, `/compass/recommendations?surface=traveler&limit=20${more}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.recommendations;
  };
  /** What the list gives as the reason for the traveller, and whether it puts them before the host. */
  const said = async (who: Person, more = ""): Promise<[string, string, boolean]> => {
    const list = await people(who, more), place = (p: Person) => list.findIndex((x) => x.id === PEOPLE[p]);
    assert.ok(place("traveller") >= 0 && place("host") >= 0, `${who}: ${JSON.stringify(list).slice(0, 300)}`);
    const { reason, data } = list[place("traveller")]!;
    return [reason, data.reasonCode, place("traveller") < place("host")];
  };
  const NOTHING: [string, string, boolean] = ["Similar travel style", "similar_interests", false];
  const SAME_WAY: [string, string, boolean] = ["Heading to the same destination", "destination_overlap", true];
  /** The reader plans a trip of their own to the same city, at another time. */
  const alsoPlans = (who: Person, like: Row, over: Row = {}) =>
    addTrip(`own trip of ${who}`, { owner_id: PEOPLE[who], visibility: "private", status: "upcoming", destination_city: like.destination_city, start_date: day(300), end_date: day(301), ...over }, []);
  const READERS = ["stranger", "friend", "crew"] as const;

  it("are 'heading to the same destination' when a trip's page tells the reader so", async () => {
    const cases: Array<[string, Row]> = [
      ["public", {}], ["buddies", { visibility: "buddies" }], ["invite", { visibility: "invite" }], ["private", { visibility: "private" }], ["upcoming", { status: "upcoming", visibility: "buddies" }],
      ["off the profile", { show_on_profile: false }], ["city hidden", { show_destination_city: false }], ["done", { status: "completed" }], ["over", { start_date: day(-9), end_date: day(-8) }],
    ];
    w.tables.user_follows!.push({ follower_id: PEOPLE.stranger, following_id: PEOPLE.traveller }); // one way only
    for (const [name, over] of cases) {
      w.tables.trips = []; w.tables.trip_members = []; names = {};
      const t = addTrip(name, over);
      for (const who of READERS) alsoPlans(who, t);
      for (const who of READERS) {
        const page = await pageOf(who, t.id);
        const told = ["public", "buddies"].includes(t.visibility) && !["done", "over"].includes(name) && page?.destinationCity === t.destination_city && (who === "crew" || t.show_on_profile);
        assert.deepEqual(await said(who), told ? SAME_WAY : NOTHING, `${who}: ${name}`);
      }
    }
  });

  it("are so for the reader's own cities, and for trips of their own only", async () => {
    const t = addTrip("public"), mine = alsoPlans("stranger", t);
    assert.deepEqual(await said("stranger"), SAME_WAY, "control");
    mine.destination_city = "Faro";
    assert.deepEqual(await said("stranger"), NOTHING, "another city");
    Object.assign(mine, { destination_city: t.destination_city });
    Object.assign(t, { owner_id: PEOPLE.crew });
    assert.deepEqual(await said("stranger"), NOTHING, "a trip they are only on");
  });

  it("are not so when they do not show their coming trips, except to who is on the trip", async () => {
    const t = addTrip("public"), settings = w.tables.profile_privacy_settings![0]!;
    for (const who of READERS) alsoPlans(who, t);
    for (const on of [true, false]) {
      settings.show_upcoming_trips = on;
      for (const who of READERS) assert.deepEqual(await said(who), on || who === "crew" ? SAME_WAY : NOTHING, `${who}: ${on}`);
    }
  });

  it("are not so while it cannot be read what the reader may know", async () => {
    const t = addTrip("buddies", { visibility: "buddies" });
    alsoPlans("friend", t);
    assert.deepEqual(await said("friend"), SAME_WAY, "control");
    w.readErrors.blocks = { code: "XX000", message: "down" };
    assert.deepEqual(await people("friend"), [], "nobody at all");
    delete w.readErrors.blocks;
    w.readErrors.user_follows = { code: "XX000", message: "down" };
    assert.deepEqual(await said("friend"), NOTHING);
  });

  it("are named with one reason and in one place by a private account or Passport, except to its friends", async () => {
    const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    const open = (who: Person) => ({ id: `window-of-${who}`, user_id: PEOPLE[who], type: "now", start_at: at(-1), end_at: at(5), trip_id: null, open_to_plans: true, intents: ["Food"], group_preference: null, max_travel_minutes: null, visibility: "public", source: "explicit", social_availability: null, expires_at: null, created_at: at(-1), updated_at: at(-1) });
    const styles = ["hiking", "food", "museums"];
    const alike: Array<[string, string, () => void]> = [
      ["destination_overlap", "", () => { const t = addTrip("public"); for (const who of ["stranger", "friend"] as const) alsoPlans(who, t); }],
      ["city_overlap", "&city=Lima", () => {}],
      ["language_match", "", () => { for (const who of ["traveller", "stranger", "friend"] as const) of(who).spoken_languages = ["pt"]; }],
      ["shared_interests", "", () => { of("traveller").interests = styles; for (const who of ["stranger", "friend"] as const) of(who).travel_styles = styles; }],
      ["explicit_intent", "", () => { w.tables.availability_windows = [open("traveller"), open("stranger"), open("friend")]; }],
    ];
    const profile = of("traveller"), PUBLIC = { is_private: false, passport_visibility: "public" };
    w.tables.user_follows!.push({ follower_id: PEOPLE.stranger, following_id: PEOPLE.traveller }); // from before the account was private, say
    for (const [code, more, set] of alike) {
      w.tables.trips = []; w.tables.trip_members = []; w.tables.availability_windows = []; names = {};
      for (const p of w.tables.profiles!) Object.assign(p, { spoken_languages: [], interests: [], travel_styles: [] });
      set();
      const weight = async () => (await people("stranger", more)).find((x) => x.id === PEOPLE.traveller)!.data.explicitIntentWeight as number;
      for (const who of ["stranger", "friend"] as const) assert.deepEqual((await said(who, more)).slice(1), [code, true], `control, ${who}: ${code}`);
      assert.equal(await weight() > 0, code === "explicit_intent", `control: ${code}`);
      for (const over of [{ is_private: true }, { passport_visibility: "private" }]) {
        Object.assign(profile, PUBLIC, over);
        assert.deepEqual(await said("stranger", more), NOTHING, `${code} ${JSON.stringify(over)}`);
        assert.equal(await weight(), 0, `${code} ${JSON.stringify(over)}`);
        const { city, data } = (await people("stranger", more)).find((x) => x.id === PEOPLE.traveller)!;
        assert.deepEqual([city, data.homeCity, data.sharedInterests, data.sharedExplicitIntents], [null, null, [], []], `${code} ${JSON.stringify(over)}`);
        assert.deepEqual((await said("friend", more)).slice(1), [code, true], `friend: ${code} ${JSON.stringify(over)}`);
        w.readErrors.user_friendships = { code: "XX000", message: "down" };
        assert.deepEqual(await said("friend", more), NOTHING, `not known whether a friend: ${code}`);
        delete w.readErrors.user_friendships;
      }
      Object.assign(profile, PUBLIC);
    }
    w.tables.availability_windows = [];
    Object.assign(of("friend"), { is_private: true, home_city: "Lima" }); // and the other way round
    for (const [who, code] of [["traveller", "city_overlap"], ["stranger", "similar_interests"]] as const) {
      assert.equal((await people(who, "&city=Lima")).find((x) => x.id === PEOPLE.friend)!.data.reasonCode, code, who);
    }
  });

  it("are, from a private account, also those somebody follows whom the reader follows, without saying so", async () => {
    const both = () => { w.tables.user_follows!.push({ follower_id: PEOPLE.stranger, following_id: PEOPLE.crew }, { follower_id: PEOPLE.crew, following_id: PEOPLE.traveller }); };
    both();
    assert.equal((await said("stranger"))[1], "mutual_connections", "control");
    of("traveller").is_private = true;
    assert.deepEqual((await said("stranger")).slice(0, 2), NOTHING.slice(0, 2));
  });
});
