/**
 * A trip is listed for whoever may open its page.
 *
 * The page of a trip (GET /trips/:id) says who may see it. A Passport and the
 * search in Media show the same trips somewhere else. These tests ask the real
 * routes for one person after the other and hold each list against the page, so
 * a list that answers by a rule of its own fails here.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripListsFollowThePage.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

type Row = Record<string, any>;
type Answer = { status: number; body: any };

const person = (n: number) => `ac000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const PEOPLE = {
  traveller: person(1), // whose Passport is read; on every trip below
  organizer: person(2), // of those trips
  crew: person(3), // on every trip below as well
  stranger: person(4),
  friendOfOrganizer: person(5),
  friendOfTraveller: person(6),
  otherCrew: person(7), // on another trip with the traveller
  blocked: person(8),
} as const;
type Person = keyof typeof PEOPLE;
type Reader = Person | "signedOut";
const READERS: Reader[] = ["traveller", "organizer", "crew", "stranger", "friendOfOrganizer", "friendOfTraveller", "otherCrew", "blocked", "signedOut"];

const RECORD = { access: "retained_record_only", restored_by_appeal: "appeal-1" };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const tripId = (n: number) => `ac000000-0000-4000-b000-${String(n).padStart(12, "0")}`;

let w: OwnedFilesWorld;
let server: http.Server;
let base = "";
let names: Record<string, string> = {};

function addTrip(name: string, over: Row = {}, crew: Person[] = ["traveller", "crew"]): Row {
  const row = {
    id: tripId(Object.keys(names).length + 1), owner_id: PEOPLE.organizer, title: `Harvest ${name}`, status: "active", visibility: "public",
    destination_city: `City of ${name}`, destination_country: "Portugal", start_date: day(-2), end_date: day(6), timezone: null,
    show_on_profile: true, show_exact_dates: true, show_in_discovery: true, created_at: "2026-01-01T00:00:00Z", ...over,
  };
  names[row.id] = name;
  w.tables.trips!.push(row);
  for (const who of crew) w.tables.trip_members!.push({ trip_id: row.id, user_id: PEOPLE[who], role: "member", status: "accepted", permissions: {} });
  return row;
}
const friends = (a: Person, b: Person) => {
  w.tables.user_follows!.push({ follower_id: PEOPLE[a], following_id: PEOPLE[b] }, { follower_id: PEOPLE[b], following_id: PEOPLE[a] });
  const [user_a, user_b] = [PEOPLE[a], PEOPLE[b]].sort();
  w.tables.user_friendships!.push({ user_a, user_b });
};
const flag = (name: string) => w.tables.feature_flags!.push({ flag: name, enabled: true });

beforeEach(() => {
  _resetRateLimit();
  w = ownedFilesWorld();
  names = {};
  _markPostgrestBackedForTest(w.client);
  const everyone = Object.entries(PEOPLE) as Array<[Person, string]>;
  for (const [name, userId] of everyone) w.tokens[name] = userId;
  for (const table of ["trips", "trip_members", "blocks", "user_follows", "user_friendships", "feature_flags", "user_privacy_settings", "events", "event_rsvps"]) w.tables[table] = [];
  w.tables.profiles = everyone.map(([name, userId]) => ({
    id: userId, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: name, username: name, name,
    avatar_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z", verified: false,
  }));
  friends("friendOfOrganizer", "organizer");
  friends("friendOfTraveller", "traveller");
  w.tables.blocks!.push({ id: "block-1", blocker_id: PEOPLE.organizer, blocked_id: PEOPLE.blocked });
  _setTestClient(w.client, true);
});

const realFetch = globalThis.fetch;
before(async () => {
  // Nothing outside is asked: the day's page looks for weather and events of a city.
  globalThis.fetch = async (input, init) => {
    const { hostname } = new URL(input instanceof Request ? input.url : String(input));
    if (hostname !== "127.0.0.1") throw new TypeError(`not asked in a test: ${hostname}`);
    return realFetch(input, init);
  };
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  for (const name of ["trips", "trips-expansion", "passport", "mediaWorld", "pulse", "dailyBrief"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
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
const inOrder = (ids: string[]) => ids.map((id) => names[id]!).sort();

/** The trips whose page opens for this person. */
async function pages(who: Reader): Promise<string[]> {
  const open: string[] = [];
  for (const id of Object.keys(names)) {
    const r = await get(who, `/trips/${id}`);
    if (r.status === 200 && r.body.locked !== true) open.push(id);
  }
  return inOrder(open);
}
const journeysOf = (r: Answer): Row[] => r.body.journeys.years.flatMap((y: Row) => y.countries.flatMap((c: Row) => c.cities.flatMap((x: Row) => x.journeys)));
async function passportOf(who: Reader, of: Person = "traveller") {
  const [projection, journeys] = [await get(who, `/passport/${PEOPLE[of]}/projection`), await get(who, `/passport/${PEOPLE[of]}/journeys`)];
  assert.equal(projection.status, 200, JSON.stringify(projection.body));
  assert.equal(journeys.status, 200, JSON.stringify(journeys.body));
  const passport = projection.body.projection;
  return {
    plans: inOrder(passport.upcomingPlans.map((p: Row) => p.tripId)),
    journeys: inOrder(journeysOf(journeys).map((j) => j.tripId)),
    text: JSON.stringify([projection.body, journeys.body]),
    passport,
  };
}

describe("the trips of a Passport", () => {
  beforeEach(() => {
    for (const audience of ["public", "buddies", "invite", "private"]) addTrip(audience, { visibility: audience });
    addTrip("another trip", { visibility: "invite", show_on_profile: false }, ["traveller", "otherCrew"]);
  });

  const OPEN: Record<Reader, string[]> = {
    traveller: ["another trip", "buddies", "invite", "private", "public"], // everything of their own
    organizer: ["buddies", "invite", "private", "public"],
    crew: ["buddies", "invite", "private", "public"],
    stranger: ["public"],
    friendOfOrganizer: ["buddies", "public"],
    friendOfTraveller: ["public"],
    otherCrew: ["public"],
    blocked: [],
    signedOut: ["public"],
  };

  it("are those whose page the reader may open, as plans and as journeys", async () => {
    for (const who of READERS) {
      const seen = await passportOf(who);
      assert.deepEqual(seen.plans, OPEN[who], `${who}: plans`);
      assert.deepEqual(seen.journeys, who === "signedOut" ? [] : OPEN[who], `${who}: journeys`); // which need a sign-in
      // The one trip that is kept off the profile is on nobody else's screen here, also when they are on it.
      assert.deepEqual((await pages(who)).filter((name) => name !== "another trip" || who === "traveller"), OPEN[who], `${who}: the pages themselves`);
      for (const name of ["public", "buddies", "invite", "private"]) {
        assert.equal(seen.text.includes(`of ${name}`) || seen.text.includes(`Harvest ${name}`), OPEN[who].includes(name), `${who}: ${name} is named nowhere else`);
      }
    }
    for (const t of w.tables.trips!) t.show_on_profile = false;
    for (const who of READERS) {
      const seen = await passportOf(who), own = who === "traveller" ? OPEN.traveller : [];
      assert.deepEqual([seen.plans, seen.journeys], [own, own], `${who}: kept off the profile`);
    }
  });

  it("do not include one for buddies while it cannot be read who follows whom", async () => {
    assert.deepEqual((await passportOf("friendOfOrganizer")).plans, ["buddies", "public"], "control");
    w.readErrors.user_follows = { code: "XX000", message: "down" };
    const seen = await passportOf("friendOfOrganizer");
    assert.deepEqual(seen.plans, ["public"]);
    assert.deepEqual(seen.journeys, ["public"]);
    assert.deepEqual((await passportOf("crew")).plans, ["buddies", "invite", "private", "public"], "whoever is on them needs no follow");
  });

  it("say where both are heading only of a trip the reader may open", async () => {
    for (const who of ["stranger", "crew", "friendOfOrganizer"] as const) {
      for (const name of ["public", "buddies", "private"]) {
        w.tables.trips = w.tables.trips!.filter((t) => t.id !== tripId(90));
        w.tables.trips.push({ ...w.tables.trips[0]!, id: tripId(90), owner_id: PEOPLE[who], visibility: "private", title: "Mine", destination_city: `City of ${name}` });
        const { body } = await get(who, `/passport/${PEOPLE.traveller}/shared-context`);
        const told = body.sharedContext.facts.some((f: Row) => f.key === "both_going_to");
        assert.equal(told, OPEN[who].includes(name), `${who}: ${name}`);
      }
    }
    // The last of them is heading for a trip that is kept off the Passport.
    w.tables.trips!.find((t) => t.id === tripId(90))!.destination_city = "City of public";
    const heading = async () => (await get("friendOfOrganizer", `/passport/${PEOPLE.traveller}/shared-context`)).body.sharedContext.facts.some((f: Row) => f.key === "both_going_to");
    assert.equal(await heading(), true, "control");
    w.tables.trips!.find((t) => t.id === tripId(1))!.show_on_profile = false;
    assert.equal(await heading(), false, "kept off the profile");
  });

  it("carry a friends-only event for friends of its host", async () => {
    const event = { id: "ac000000-0000-4000-c000-000000000001", trip_id: tripId(1), host_id: PEOPLE.traveller, title: "Farewell dinner", city: null, country: null, starts_at: `${day(0)}T18:00:00Z`, ends_at: null, state: "open", visibility: "friends_only" };
    w.tables.events!.push(event);
    w.tables.trips = w.tables.trips!.filter((t) => t.id === tripId(1)); // so that it is the featured one as well
    for (const [who, told] of [["friendOfTraveller", true], ["crew", false], ["stranger", false], ["friendOfOrganizer", false]] as const) {
      const journey = journeysOf(await get(who, `/passport/${PEOPLE.traveller}/journeys`)).find((j) => j.tripId === tripId(1));
      assert.ok(journey, `${who}: the public trip is there`);
      assert.equal(JSON.stringify(journey).includes("Farewell dinner"), told, who);
      const { passport } = await passportOf(who);
      assert.equal(passport.featuredJourney?.tripId, tripId(1), who);
      assert.equal(JSON.stringify(passport.featuredJourney).includes("Farewell dinner"), told, `${who}: the featured journey`);
    }
  });
});

describe("trips in the search of Media", () => {
  const search = async (who: Reader, q = "harvest") => {
    const r = await get(who, `/media/search?q=${q}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as { trips: Row[]; undetermined: string[] };
  };
  const experience = async (who: Reader, id: string) => (await get(who, `/media/experiences/${id}`)).body as Row;
  const cases: Array<[string, Row]> = [
    ["open", {}],
    ["not in Discover", { show_in_discovery: false }],
    ["dates hidden", { show_exact_dates: false }],
    ["draft", { status: "draft" }],
    ["private", { visibility: "private" }],
    ["for buddies", { visibility: "buddies" }],
    ["over", { status: "active", start_date: day(-20), end_date: day(-12) }],
    ["completed", { status: "completed", start_date: day(-20), end_date: day(-12) }],
  ];
  const FINDABLE = ["open", "dates hidden"];

  it("are found by name as in Discover, and by whoever is on them", async () => {
    for (const [name, over] of cases) {
      // One trip at a time: an answer holds three.
      w.tables.trips = []; w.tables.trip_members = []; names = {};
      const t = addTrip(name, over);
      for (const who of ["stranger", "friendOfOrganizer", "crew", "organizer", "blocked"] as const) {
        const { trips, undetermined } = await search(who);
        const onTrip = who === "crew" || who === "organizer";
        assert.deepEqual(trips.map((x) => x.id), onTrip || (who !== "blocked" && FINDABLE.includes(name)) ? [t.id] : [], `${who}: ${name}`);
        assert.deepEqual(undetermined, [], who);
        const told = onTrip || name !== "dates hidden";
        for (const x of trips) assert.deepEqual([x.startedAt, x.expectedEndAt], told ? [t.start_date, t.end_date] : [null, null], `${who}: the dates of ${name}`);
      }
    }
  });

  it("open for whoever may open the page, with the dates the page tells", async () => {
    for (const [name, over] of cases) addTrip(name, over);
    for (const who of ["stranger", "crew", "organizer", "blocked"] as const) {
      const open = await pages(who);
      for (const t of w.tables.trips!) {
        const x = await experience(who, t.id), page = (await get(who, `/trips/${t.id}`)).body as Row;
        const label = `${who}: ${names[t.id]}`;
        assert.equal(x.available, open.includes(names[t.id]!), label);
        assert.equal(x.title, x.available ? t.title : null, label);
        if (!x.available) assert.equal(x.startedAt, undefined, label);
        else assert.deepEqual([x.startedAt, x.expectedEndAt], [page.startDate ?? null, page.endDate ?? null], label);
      }
    }
    // A draft has no title or no town yet. Its page is closed to visitors, as the shared link and the lists of the profile always were.
    assert.deepEqual(await pages("stranger"), ["completed", "dates hidden", "not in Discover", "open", "over"], "what the page opens for a visitor");
    assert.deepEqual(await pages("blocked"), []);

    // Narrower than the page, and left so: who only follows the organizer, and who has the record of one that is over.
    w.tables.trips = []; w.tables.trip_members = []; names = {};
    const buddies = addTrip("for buddies", { visibility: "buddies" });
    const over = addTrip("over, private", { visibility: "private", status: "completed", start_date: day(-20), end_date: day(-12) });
    assert.deepEqual(await pages("friendOfOrganizer"), ["for buddies"], "control: the page opens");
    assert.equal((await experience("friendOfOrganizer", buddies.id)).available, false);
    w.tables.trip_members!.find((m) => m.trip_id === over.id && m.user_id === PEOPLE.crew)!.permissions = RECORD;
    assert.ok((await pages("crew")).includes("over, private"), "control: the record opens");
    assert.equal((await experience("crew", over.id)).available, false);
    assert.equal((await experience("crew", buddies.id)).available, true, "control: somebody on it");
  });

  it("do not say when somebody will be away", async () => {
    flag("trip_absence_guard_enabled");
    const ahead = addTrip("ahead", { status: "upcoming", start_date: day(20), end_date: day(28) });
    for (const [who, dates] of [["stranger", [null, null]], ["crew", [ahead.start_date, ahead.end_date]]] as const) {
      const { trips } = await search(who);
      assert.deepEqual(trips.map((x) => [x.startedAt, x.expectedEndAt]), [dates], who);
      const x = await experience(who, ahead.id);
      assert.deepEqual([x.startedAt, x.expectedEndAt], dates, who);
    }
  });

  it("of an organizer whose account is closed are for whoever is on them", async () => {
    const t = addTrip("open");
    const organizer = w.tables.profiles!.find((p) => p.id === PEOPLE.organizer)!;
    organizer.user_account_states = [{ state: "suspended", expires_at: null }];
    assert.deepEqual((await search("stranger")).trips, []);
    assert.equal((await experience("stranger", t.id)).available, false);
    assert.deepEqual((await search("crew")).trips.map((x) => x.id), [t.id]);
    assert.equal((await experience("crew", t.id)).available, true);
    organizer.user_account_states = [];
    w.tables.user_privacy_settings!.push({ user_id: PEOPLE.organizer, age_restriction_enabled: true });
    assert.deepEqual((await search("stranger")).trips, [], "nor with an age restriction, as in Discover");
  });

  it("are not known, rather than absent, while a list that closes them cannot be read", async () => {
    addTrip("open");
    for (const table of ["blocks", "user_privacy_settings"]) {
      w.readErrors[table] = { code: "XX000", message: "down" };
      const { trips, undetermined } = await search("stranger");
      assert.deepEqual(trips, [], table);
      assert.ok(undetermined.includes("trips"), table);
      delete w.readErrors[table];
    }
    assert.equal((await search("stranger")).trips.length, 1, "control");
  });
});

describe("the record of a trip that got new dates", () => {
  const own = async (path: string) => (await get("crew", path)).body.trips.map((t: Row) => t.id) as string[];

  it("opens what any visitor may open until the trip is over again", async () => {
    flag("trip_absence_guard_enabled");
    for (const visibility of ["private", "public"]) {
      w.tables.trips = []; w.tables.trip_members = []; names = {};
      const t = addTrip("again", { visibility, status: "completed", start_date: day(-20), end_date: day(-12) });
      const seat = w.tables.trip_members.find((m) => m.user_id === PEOPLE.crew)!;
      seat.permissions = RECORD;
      const page = async (who: Person) => (await get(who, `/trips/${t.id}`)).body as Row;

      assert.equal((await page("crew")).startDate, day(-20), "the record of a trip that is over");
      assert.deepEqual((await passportOf("crew")).journeys, ["again"]);
      assert.deepEqual((await passportOf("crew", "crew")).journeys, ["again"], "and it is among their own journeys");
      assert.deepEqual(await own("/trips/me"), [t.id]);

      Object.assign(t, { status: "upcoming", start_date: day(20), end_date: day(28) });
      const visitor = visibility === "public" ? ["again"] : [];
      assert.deepEqual(await page("crew"), await page("stranger"), `${visibility}: the page a visitor gets`);
      assert.equal(JSON.stringify(await page("crew")).includes(day(20)), false, `${visibility}: without the new dates`);
      const seen = await passportOf("crew");
      assert.deepEqual([seen.plans, seen.journeys], [visitor, visitor], visibility);
      assert.equal(seen.text.includes(day(20)), false, `${visibility}: nor on the Passport`);
      assert.deepEqual((await passportOf("crew", "crew")).journeys, [], `${visibility}: nor among their own`);
      for (const path of ["/trips/me", "/trips/upcoming", "/trips/active", "/trips/past"]) assert.deepEqual(await own(path), [], `${visibility}: ${path}`);
      Object.assign(t, { status: "active", start_date: day(-1), plan_edit_permission: "all_members" });
      const lists = ["/trips/active", "/me/plan-editable-trips"];
      const inPulse = async () => JSON.stringify((await get("crew", "/pulse/live")).body).includes(`trip:${t.id}`);
      for (const path of lists) assert.deepEqual(await own(path), [], `${visibility}: under way, ${path}`);
      assert.equal(await inPulse(), false, `${visibility}: under way, Pulse`);
      // The day's page of another trip, one of their own, says which trip they are on now.
      const underWay = async (date: string) => {
        const { trips, trip_members } = w.tables;
        w.tables.trips = [...trips!]; w.tables.trip_members = [...trip_members!];
        const home = addTrip("home", { owner_id: PEOPLE.crew, visibility: "private", status: "planning", start_date: null, end_date: null }, []);
        w.tables.trip_members.push({ trip_id: home.id, user_id: PEOPLE.crew, role: "owner", status: "accepted", permissions: {} });
        const r = await get("crew", `/trips/${home.id}/daily-brief?date=${date}`);
        delete names[home.id as string];
        Object.assign(w.tables, { trips, trip_members });
        return r.body.brief.activeTripId;
      };
      assert.equal(await underWay(day(visibility === "public" ? 41 : 42)), null, `${visibility}: under way, the day's page`);

      seat.permissions = {};
      for (const path of lists) assert.deepEqual(await own(path), [t.id], `control: with a full place, ${path}`);
      assert.equal(await inPulse(), true, "control: with a full place, Pulse");
      assert.equal(await underWay(day(visibility === "public" ? 43 : 44)), t.id, "control: with a full place, the day's page");
      assert.equal((await page("crew")).startDate, day(-1), "control: with a full place");

      seat.permissions = RECORD;
      Object.assign(t, { status: "completed", start_date: day(-9), end_date: day(-3) });
      assert.equal((await page("crew")).startDate, day(-9), "and the record is back when it is over");
      assert.deepEqual(await own("/trips/past"), [t.id]);
    }
  });
});
