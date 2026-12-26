/**
 * Who another person's passport is open to, and what each of them sees in it.
 *
 * The same people ask at every way into a passport, over the real routes: the
 * card with all of it, its journeys, contributions and shared context, its
 * memories and stamps, and the photo of a memory. For everything a person can
 * choose about their passport, and for every state an account can be in, all of
 * them have to give the same answer.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/passportAudience.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { authorizeMediaAccess } from "../lib/mediaAccess.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { buildConsumerProjection } from "../services/passport/PassportConsumerProjections.js";
import { loadCollectionVisibility } from "../services/passport/PassportProjectionService.js";
import { isVisible, isVisibleV2, type CallerContext } from "../services/passport/PassportPrivacyGuard.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const person = (n: number) => `a9000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const OWNER = person(1);
/** Everybody who could ask, by what they are to the owner. Nobody is more than their name says. */
const PEOPLE = {
  owner: OWNER,
  stranger: person(2),
  follower: person(3),
  friend: person(4),
  friendOnTrip: person(5),
  friendOnceOnTrip: person(6), // their trip together is over
  onTrip: person(7),
  onceOnTrip: person(8),
  blockedByOwner: person(9),
  blockedTheOwner: person(10),
} as const;
type Known = keyof typeof PEOPLE;
type Person = Known | "signedOut";
type Row = Record<string, any>;
const EVERYONE = [...(Object.keys(PEOPLE) as Known[]), "signedOut"] as Person[];

const FRIENDS: Person[] = ["owner", "friend", "friendOnTrip", "friendOnceOnTrip"];
const NOT_BLOCKED: Person[] = EVERYONE.filter((p) => !p.startsWith("blocked"));

const GONE_BY = "a9000000-0000-4000-b000-000000000001"; // a public trip of the owner alone, with the memories in it
const TOGETHER = "a9000000-0000-4000-b000-000000000002";
const ONCE_TOGETHER = "a9000000-0000-4000-b000-000000000003";
const TIERS = ["public", "circle_only", "trip_crew", "private"] as const;
type Tier = (typeof TIERS)[number];
const photo = (tier: Tier) => `${OWNER}/${tier}.jpg`;

let w: OwnedFilesWorld;
let server: http.Server;
let base = "";

const ownersRow = () => w.tables.profiles!.find((p) => p.id === OWNER)!;

beforeEach(() => {
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  _resetRateLimit();
  const rpc = w.client.rpc.bind(w.client) as any;
  (w.client as any).rpc = (name: string, args: unknown) => (name === "rab_passport_service_reviews" ? Promise.resolve({ data: { asBuddy: 0 }, error: null }) : rpc(name, args));
  for (const [name, id] of Object.entries(PEOPLE)) w.tokens[name] = id;
  const ids = Object.values(PEOPLE);
  w.tables.feature_flags = ["passport_memories_enabled", "passport_stamps_enabled"].map((flag) => ({ flag, enabled: true }));
  w.tables.profiles = ids.map((id) => ({
    id, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: id === OWNER ? "ana_travels" : `p${id.slice(-4)}`,
    username: id === OWNER ? "ana_travels" : `p${id.slice(-4)}`, name: "Ana Cruz", display_name: "Ana Cruz", avatar_url: "https://pictures.example/face.jpg",
    cover_photo_url: "https://pictures.example/cover.jpg", home_city: "Cebu", home_country: "PH", current_city: null, show_profile_picture_publicly: true,
    interests: [], spoken_languages: [], created_at: "2026-01-01T00:00:00Z", verified: false, user_account_states: [],
  }));
  w.tables.user_follows = [{ follower_id: PEOPLE.follower, following_id: OWNER }];
  w.tables.user_friendships = [PEOPLE.friend, PEOPLE.friendOnTrip, PEOPLE.friendOnceOnTrip].map((id) => ({ user_a: OWNER, user_b: id }));
  w.tables.blocks = [
    { blocker_id: OWNER, blocked_id: PEOPLE.blockedByOwner },
    { blocker_id: PEOPLE.blockedTheOwner, blocked_id: OWNER },
  ];
  const trip = (id: string, over: Row): Row => ({ id, owner_id: OWNER, title: "Trip", destination_city: "Bohol", destination_country: "PH", show_on_profile: true, show_exact_dates: true, created_at: "2026-01-02T00:00:00Z", ...over });
  w.tables.trips = [
    trip(GONE_BY, { title: "Bohol in May", visibility: "public", status: "completed", start_date: "2026-05-01", end_date: "2026-05-05" }),
    trip(TOGETHER, { visibility: "private", status: "planning", start_date: "2099-06-01", end_date: "2099-06-05", show_on_profile: false }),
    trip(ONCE_TOGETHER, { visibility: "private", status: "completed", start_date: "2026-03-01", end_date: "2026-03-05", show_on_profile: false }),
  ];
  const on = (trip_id: string, user_id: string, role = "member") => ({ trip_id, user_id, role, status: "accepted", permissions: {} });
  w.tables.trip_members = [
    on(GONE_BY, OWNER, "owner"), on(TOGETHER, OWNER, "owner"), on(ONCE_TOGETHER, OWNER, "owner"),
    on(TOGETHER, PEOPLE.friendOnTrip), on(TOGETHER, PEOPLE.onTrip),
    on(ONCE_TOGETHER, PEOPLE.friendOnceOnTrip), on(ONCE_TOGETHER, PEOPLE.onceOnTrip),
  ];
  // One memory and one stamp for each audience, each in a place and on a photo of its own.
  w.tables.passport_memories = TIERS.map((tier, i) => ({
    id: `memory-${tier}`, user_id: OWNER, status: "active", title: `memory ${tier}`, description: null, country: "PH", city: "Bohol", neighborhood: null, category: "city",
    visibility: tier, verification_level: "self", source_type: null, source_id: null, photo_url: `post-media/${photo(tier)}`, media_type: "image", plan_id: null,
    trip_id: GONE_BY, place_id: null, suggestion_reason: null, earned_at: `2026-05-0${i + 1}T10:00:00Z`, created_at: `2026-05-0${i + 1}T10:00:00Z`,
  }));
  w.tables.passport_stamps = TIERS.map((tier, i) => ({
    id: `stamp-${tier}`, user_id: OWNER, stamp_type: "city", country: "PH", city: `stamp ${tier}`, neighborhood: null, place_id: null, plan_id: null, trip_id: null,
    source_type: "manual", source_id: null, verification_level: "self", visibility: tier, status: "active",
    earned_at: `2026-05-0${i + 1}T10:00:00Z`, awarded_at: `2026-05-0${i + 1}T10:00:00Z`, created_at: `2026-05-0${i + 1}T10:00:00Z`,
  }));
  _setTestClient(w.client, true);
});

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  for (const name of ["passport", "passportStamps"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
  app.use(globalErrorHandler);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => { server.closeAllConnections(); server.close(); _clearTestClient(); });

async function get(who: Person, path: string): Promise<{ status: number; body: any }> {
  const r = await fetch(base + path, { headers: who === "signedOut" ? {} : { authorization: `Bearer ${who}` } });
  return { status: r.status, body: await r.json().catch(() => null) };
}

/** What one person finds at one way into the owner's passport. An answer that is an error holds nothing. */
type Door = (who: Person) => Promise<string[]>;
const holding = (door: string, read: (body: any) => string[]): Door => async (who) => {
  const { status, body } = await get(who, door);
  return status === 200 ? read(body) : [];
};
const titles = (list: any[] | undefined, field: string) => (list ?? []).map((one) => String(one[field])).sort();
const journeys = (body: any): any[] => (body.journeys?.years ?? []).flatMap((y: any) => y.countries).flatMap((c: any) => c.cities).flatMap((c: any) => c.journeys);

const MEMORY_DOORS: Record<string, Door> = {
  "the card": holding(`/passport/${OWNER}/projection`, (b) => titles(b.projection.memories, "title")),
  "the memories": holding("/users/ana_travels/passport/memories", (b) => titles(b.memories, "title")),
  "the journeys": holding(`/passport/${OWNER}/journeys`, (b) => titles(journeys(b).flatMap((j) => j.memories), "title")),
  "the photos": async (who) => {
    const open: string[] = [];
    if (who !== "signedOut") for (const tier of TIERS) if (await authorizeMediaAccess(w.client, PEOPLE[who], "post-media", photo(tier))) open.push(`memory ${tier}`);
    return open.sort();
  },
};
const STAMP_DOORS: Record<string, Door> = {
  "the card": holding(`/passport/${OWNER}/projection`, (b) => titles(b.projection.stamps, "city")),
  "the stamps": holding("/users/ana_travels/passport/stamps", (b) => titles(b.stamps, "city")),
};

/** Every way in, and who finds something there while the passport is public. */
const DOORS: Record<string, { door: Door; people: Person[] }> = {
  "the card": { door: holding(`/passport/${OWNER}/projection`, (b) => [...titles(b.projection.memories, "title"), ...titles(b.projection.stamps, "city")]), people: NOT_BLOCKED },
  "the journeys": { door: holding(`/passport/${OWNER}/journeys`, (b) => titles(journeys(b), "title")), people: NOT_BLOCKED.filter((p) => p !== "signedOut") }, // trips on a profile ask for a sign-in
  "the contributions": { door: holding(`/passport/${OWNER}/contributions`, (b) => (b.contributions ? ["contributions"] : [])), people: NOT_BLOCKED },
  "the shared context": { door: holding(`/passport/${OWNER}/shared-context`, (b) => (b.sharedContext ? ["shared context"] : [])), people: NOT_BLOCKED.filter((p) => p !== "signedOut" && p !== "owner") }, // nobody shares it with themselves
  "the memories": { door: MEMORY_DOORS["the memories"]!, people: NOT_BLOCKED },
  "the stamps": { door: STAMP_DOORS["the stamps"]!, people: NOT_BLOCKED },
  "the photos": { door: MEMORY_DOORS["the photos"]!, people: NOT_BLOCKED.filter((p) => p !== "signedOut") }, // a file is given to somebody who is signed in
};
/** The people who find something at this way in. */
async function whoGetsIn(door: Door, asking: Person[] = EVERYONE): Promise<Person[]> {
  const people: Person[] = [];
  for (const who of asking) if ((await door(who)).length > 0) people.push(who);
  return people;
}

describe("a passport is open to the people its owner chose, at every way into it", () => {
  const settings = (profile_visibility: string) => { w.tables.profile_privacy_settings = [{ user_id: OWNER, profile_visibility, show_stamps: true, show_real_name: true }]; };
  const CHOICES: Record<string, { set: () => void; people: Person[]; /** Ways in that this choice closes to everybody. */ closed?: string[] }> = {
    "public": { set: () => {}, people: NOT_BLOCKED },
    "public on the privacy screen": { set: () => settings("public"), people: NOT_BLOCKED },
    "private on the privacy screen": { set: () => { settings("private"); ownersRow().is_private = true; }, people: FRIENDS },
    "private in the settings row alone": { set: () => settings("private"), people: FRIENDS },
    "private in the profile row alone": { set: () => { ownersRow().is_private = true; }, people: FRIENDS },
    "private in the profile row, public in the settings row": { set: () => { settings("public"); ownersRow().is_private = true; }, people: FRIENDS },
    "the switch Public Passport is off": { set: () => { ownersRow().passport_visibility = "private"; }, people: FRIENDS, closed: ["the memories", "the stamps"] },
    "the switch is off, and the privacy screen was opened": { set: () => { settings("public"); ownersRow().passport_visibility = "private"; }, people: FRIENDS, closed: ["the memories", "the stamps"] },
    "for followers, on the privacy screen": { set: () => settings("followers_only"), people: [...FRIENDS, "follower"] },
    "for followers, in the profile row": { set: () => { ownersRow().passport_visibility = "followers_only"; }, people: [...FRIENDS, "follower"] },
    "for followers in the profile row, public in the settings row": { set: () => { settings("public"); ownersRow().passport_visibility = "followers_only"; }, people: [...FRIENDS, "follower"] },
    "for followers on the privacy screen, while the switch is off": { set: () => { settings("followers_only"); ownersRow().passport_visibility = "private"; }, people: FRIENDS, closed: ["the memories", "the stamps"] },
  };
  for (const [choice, { set, people, closed = [] }] of Object.entries(CHOICES)) {
    it(choice, async () => {
      set();
      for (const [name, way] of Object.entries(DOORS)) {
        const expected = closed.includes(name) ? [] : way.people.filter((p) => people.includes(p));
        assert.deepEqual(await whoGetsIn(way.door), expected, name);
      }
    });
  }
});

describe("the passport of an account that is not in use is open to nobody else", () => {
  const others = EVERYONE.filter((p) => p !== "owner");
  const inState = (state: string, expires_at: string | null = null) => () => { w.tables.user_account_states = [{ user_id: OWNER, state, expires_at }]; };
  const ACCOUNTS: Record<string, () => void> = {
    suspended: inState("suspended"),
    "suspended until next year": inState("suspended", new Date(Date.now() + 300 * 86_400_000).toISOString()),
    banned: inState("banned"),
    deactivated: inState("deactivated"),
    deleted: inState("deleted"),
    "suspended in the profile row": () => { ownersRow().account_status = "suspended"; },
  };
  for (const [name, set] of Object.entries(ACCOUNTS)) {
    it(name, async () => {
      set();
      for (const [way, { door }] of Object.entries(DOORS)) assert.deepEqual(await whoGetsIn(door, others), [], way);
      for (const who of ["stranger", "friend", "signedOut"] as const) {
        const { status, body } = await get(who, `/passport/${OWNER}/projection`);
        assert.equal(status, 200);
        assert.equal(body.projection.restricted?.reason, "account_unavailable", who);
        assert.doesNotMatch(JSON.stringify(body), /ana_travels|Ana Cruz|pictures\.example|"PH"/, `${who}: it names nobody`);
      }
    });
  }

  it("a suspension that is over closes nothing", async () => {
    inState("suspended", "2026-01-01T00:00:00Z")();
    for (const [way, { door, people }] of Object.entries(DOORS)) assert.deepEqual(await whoGetsIn(door), people, way);
  });
});

describe("the answer to somebody a passport is not open to", () => {
  const card = async (who: Person) => (await get(who, `/passport/${OWNER}/projection`)).body.projection;
  const makePrivate = (over: Row = {}) => {
    ownersRow().is_private = true;
    w.tables.profile_privacy_settings = [{ user_id: OWNER, profile_visibility: "private", show_real_name: false, ...over }];
  };

  it("the card says that it is private and holds no more than the preview of the profile", async () => {
    makePrivate();
    for (const who of ["stranger", "signedOut", "follower", "onTrip", "onceOnTrip"] as const) {
      const p = await card(who);
      assert.deepEqual(p.restricted, { reason: "private" }, who);
      const { userId, name, handle, avatarUrl, coverUrl, homeCity, homeCountry, homeBase } = p.identity;
      assert.deepEqual({ userId, name, handle, avatarUrl, coverUrl, homeCity, homeCountry, homeBase }, {
        userId: OWNER, name: null, handle: "ana_travels", avatarUrl: null, coverUrl: null, homeCity: undefined, homeCountry: null, homeBase: null,
      }, who);
      assert.deepEqual([p.memories, p.stamps, p.upcomingPlans, p.credentials], [[], [], [], []], who);
      assert.deepEqual(p.stats, { countries: 0, cities: 0, stamps: 0, trips: 0 }, who);
      assert.deepEqual(Object.values(p.capabilities.actions).filter(Boolean), [], `${who}: it offers nothing`);
      for (const part of ["travelerState", "availability", "intent", "trust", "featuredJourney", "travelIdentity", "sharedContext"]) assert.equal(p[part], undefined, `${who}: ${part}`);
    }
  });

  it("a name the owner shows to everybody is in the card, as in the preview", async () => {
    makePrivate({ show_real_name: true });
    assert.equal((await card("stranger")).identity.name, "Ana Cruz");
  });

  it("across a block it says no more than before, also when the passport is private", async () => {
    makePrivate({ show_real_name: true });
    const seen = async (who: Person) => { const p = await card(who); return [p.restricted.reason, p.identity.handle, p.identity.avatarUrl]; };
    assert.deepEqual(await seen("blockedByOwner"), ["blocked", null, null]);
    assert.deepEqual(await seen("blockedTheOwner"), ["blocked", "ana_travels", "https://pictures.example/face.jpg"]);
  });

  it("the other ways in answer as they do across a block", async () => {
    makePrivate();
    assert.deepEqual((await get("stranger", `/passport/${OWNER}/journeys`)).body, { journeys: { userId: OWNER, years: [], featured: null, totalJourneys: 0 }, restricted: true });
    assert.deepEqual((await get("stranger", `/passport/${OWNER}/contributions`)).body, { contributions: null, restricted: true });
    assert.deepEqual((await get("stranger", `/passport/${OWNER}/shared-context`)).body, { sharedContext: null, restricted: true });
    assert.deepEqual((await get("stranger", "/users/ana_travels/passport/memories")).body, { memories: [] });
    assert.deepEqual((await get("stranger", "/users/ana_travels/passport/stamps")).body, { stamps: [] });
  });

  it("a friend of a private person gets the whole card", async () => {
    makePrivate({ show_real_name: true });
    const p = await card("friend");
    assert.equal(p.restricted, undefined);
    assert.deepEqual([p.identity.name, p.identity.avatarUrl, p.identity.homeCountry], ["Ana Cruz", "https://pictures.example/face.jpg", "PH"]);
  });

  it("the header of a chat with a private person stays as it is", async () => {
    makePrivate({ show_real_name: true });
    const header = (await buildConsumerProjection(w.client, "telegraph", OWNER, PEOPLE.stranger))!;
    assert.deepEqual([header.restricted, header.identity.name, header.identity.handle], [undefined, "Ana Cruz", "ana_travels"]);
  });
});

describe("a read that fails opens no passport", () => {
  const down = { code: "57014", message: "statement timeout" };
  const others = EVERYONE.filter((p) => p !== "owner" && !p.startsWith("blocked"));

  it("a private one", async () => {
    ownersRow().is_private = true;
    for (const table of ["profiles", "user_account_states", "blocks", "profile_privacy_settings", "user_friendships"]) {
      w.readErrors[table] = down;
      const asking = table === "profile_privacy_settings" ? others.filter((p) => !FRIENDS.includes(p)) : others; // unread settings count as private: friends keep what they see
      for (const [way, { door }] of Object.entries(DOORS)) assert.deepEqual(await whoGetsIn(door, asking), [], `${table}: ${way}`);
      delete w.readErrors[table];
    }
  });

  it("one for followers", async () => {
    ownersRow().passport_visibility = "followers_only";
    for (const table of ["user_friendships", "user_follows"]) {
      w.readErrors[table] = down;
      for (const [way, { door }] of Object.entries(DOORS)) assert.deepEqual(await whoGetsIn(door, ["stranger", "follower", "signedOut"]), [], `${table}: ${way}`);
      delete w.readErrors[table];
    }
  });

  it("a public one, while the block, the account or the settings cannot be read", async () => {
    for (const table of ["profiles", "user_account_states", "blocks", "profile_privacy_settings"]) {
      w.readErrors[table] = down;
      for (const [way, { door }] of Object.entries(DOORS)) assert.deepEqual(await whoGetsIn(door, ["stranger", "blockedByOwner", "blockedTheOwner"]), [], `${table}: ${way}`);
      delete w.readErrors[table];
    }
  });
});

describe("a friend who is on a trip with the owner is both", () => {
  const SEES: Record<Person, Tier[]> = {
    owner: ["public", "circle_only", "trip_crew", "private"],
    friend: ["public", "circle_only"],
    friendOnTrip: ["public", "circle_only", "trip_crew"],
    friendOnceOnTrip: ["public", "circle_only", "trip_crew"],
    onTrip: ["public", "trip_crew"],
    onceOnTrip: ["public", "trip_crew"],
    follower: ["public"],
    stranger: ["public"],
    signedOut: ["public"],
    blockedByOwner: [],
    blockedTheOwner: [],
  };
  const expected = (what: string, who: Person) => SEES[who].map((tier) => `${what} ${tier}`).sort();

  for (const [name, door] of Object.entries(MEMORY_DOORS)) {
    it(`memories in ${name}`, async () => {
      for (const who of EVERYONE) {
        if (who === "signedOut" && name !== "the card" && name !== "the memories") { assert.deepEqual(await door(who), []); continue; } // trips and files ask for a sign-in
        assert.deepEqual(await door(who), expected("memory", who), who);
      }
    });
  }
  for (const [name, door] of Object.entries(STAMP_DOORS)) {
    it(`stamps in ${name}`, async () => {
      for (const who of EVERYONE) assert.deepEqual(await door(who), expected("stamp", who), who);
    });
  }

  it("a private person's friend stays both, and somebody who was only on the trip gets nothing", async () => {
    ownersRow().is_private = true;
    for (const [name, door] of Object.entries(MEMORY_DOORS)) {
      assert.deepEqual(await door("friendOnTrip"), expected("memory", "friendOnTrip"), name);
      assert.deepEqual(await door("onTrip"), [], name);
    }
  });

  it("a choice for the whole collection counts for a friend, for the crew and for whoever is both", async () => {
    const callers: Array<[CallerContext, boolean]> = [["circle", true], ["trip_crew", true], ["circle_and_trip_crew", true], ["public", false]];
    w.tables.passport_visibility_preferences = [{ user_id: OWNER, stamps_visible: "circle", memories_visible: "circle" }];
    for (const [caller, sees] of callers) assert.deepEqual(await loadCollectionVisibility(w.client, OWNER, caller), { stamps: sees, memories: sees }, caller);
    w.tables.passport_visibility_preferences = [{ user_id: OWNER, stamps_visible: "private", memories_visible: "private" }];
    for (const [caller] of callers) assert.deepEqual(await loadCollectionVisibility(w.client, OWNER, caller), { stamps: false, memories: false }, caller);
  });

  it("each single item asks for the one thing it needs", () => {
    const both: CallerContext = "circle_and_trip_crew";
    assert.deepEqual(TIERS.map((tier) => isVisible(tier, both)), [true, true, true, false]);
    assert.deepEqual(TIERS.map((tier) => isVisible(tier, "circle")), [true, true, false, false]);
    assert.deepEqual(TIERS.map((tier) => isVisible(tier, "trip_crew")), [true, false, true, false]);
    assert.deepEqual((["public", "friends_only", "private"] as const).map((tier) => isVisibleV2(tier, both)), [true, true, false]);
  });
});
