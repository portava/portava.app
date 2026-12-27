/**
 * Whoever is shown the picture of an event, a gem, a trip or a Buddy can open
 * its file, and nobody else can.
 *
 * The page and the file check are asked the same question for the same people,
 * over the real routes. The page handed out the address of the picture, and the
 * file check knew none of these uses: everybody but the person who had uploaded
 * the picture saw an empty frame.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/sharedPictureFileAudience.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { authorizeMediaAccess, mediaAccessDeadline, publicUrlFor } from "../lib/mediaAccess.js";
import { COHOST_COVER_ACTION } from "../lib/sharedCover.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const person = (n: number) => `ad000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const OWNER = person(1);
/** Everybody who could ask, by what they are to the person who uploaded the picture, or to the event or trip it hangs on. */
const PEOPLE = {
  owner: OWNER,
  stranger: person(2), // signed in, and nothing else
  follower: person(3),
  friend: person(4), // they follow each other
  inCircle: person(5),
  going: person(6), // to the event
  maybe: person(7),
  interested: person(8),
  coHost: person(9),
  moderator: person(10), // of the event
  bannedFromEvent: person(11),
  onTrip: person(12),
  invitedToTrip: person(13),
  declinedTrip: person(14),
  leftTrip: person(15),
  onlyTheTripsRecord: person(16), // given back the record of an ended trip, and no more
  blockedByOwner: person(17), // the two are also in every group above that can hold them
  blockedTheOwner: person(18),
} as const;
type Person = keyof typeof PEOPLE;
type Row = Record<string, any>;
const EVERYONE = Object.keys(PEOPLE) as Person[];
const NOT_BLOCKED = EVERYONE.filter((p) => !p.startsWith("blocked"));
const BLOCKED = EVERYONE.filter((p) => p.startsWith("blocked"));
/** Everybody the page of a public event opens to: it does not for somebody the host banned from it. */
const EVENT_READERS = NOT_BLOCKED.filter((p) => p !== "bannedFromEvent");

const PATH = `${OWNER}/1766700000000.jpg`;
const FILE = `post-media/${PATH}`;
const [EVENT, TRIP, GEM, PLACE, BUDDY] = [1, 2, 3, 4, 5].map((n) => `ad000000-0000-4000-b000-00000000000${n}`) as [string, string, string, string, string];
const inHours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
const day = (n: number) => inHours(24 * n).slice(0, 10);
const DOWN = { code: "57014", message: "statement timeout" };

let w: OwnedFilesWorld;
let server: http.Server;
let base = "";

const event = (over: Row = {}): Row => ({
  id: EVENT, host_id: OWNER, title: "Picnic", description: null, state: "open", visibility: "public", circle_id: null, trip_id: null, cover_url: null,
  cover_media_type: "image", show_header_publicly: true, starts_at: inHours(48), ends_at: inHours(52), location_name: "Park", location_lat: null, location_lng: null,
  show_exact_location: false, verified_only: false, age_min: null, age_max: null, trust_score_min: null, created_at: inHours(-9), updated_at: inHours(-9), ...over,
});
const trip = (over: Row = {}): Row => ({
  id: TRIP, owner_id: OWNER, title: "Da Nang", destination_city: "Da Nang", destination_country: "Vietnam", cover_url: FILE, cover_media_type: "image", status: "upcoming",
  visibility: "public", show_header_publicly: true, show_exact_dates: true, show_destination_city: true, start_date: day(5), end_date: day(9), timezone: "UTC",
  created_at: inHours(-9), updated_at: inHours(-9), ...over,
});
const gem = (over: Row = {}): Row => ({
  id: GEM, submitted_by: OWNER, name: "Rooftop", status: "active", visibility: "public", moderation_status: "approved", sensitivity_level: "public", image_url: FILE,
  city: "Da Nang", country: "Vietnam", category: "view", canonical_place_id: null, created_at: inHours(-9), ...over,
});
const buddy = (over: Row = {}): Row => ({
  id: BUDDY, user_id: OWNER, display_name: "N", city: "Da Nang", country: "Vietnam", categories: [], status: "active", admin_status: "active", risk_hold: false,
  cover_photo_url: null, gallery_urls: [], intro_video_url: null, review_count: 0, created_at: inHours(-9), ...over,
});
const eventPhoto = (over: Row = {}): Row => ({ id: randomUUID(), event_id: EVENT, uploader_id: OWNER, media_url: FILE, media_type: "image", caption: null, created_at: inHours(-1), ...over });
const eventPost = (over: Row = {}): Row => ({ id: randomUUID(), event_id: EVENT, author_id: OWNER, body: "Look", media_urls: [FILE], pinned: false, created_at: inHours(-1), updated_at: inHours(-1), ...over });
const story = (over: Row = {}): Row => ({
  id: randomUUID(), owner_id: OWNER, media_url: FILE, state: "active", visibility: "public", close_friends_only: false, allowed_user_ids: [], hidden_user_ids: [],
  trip_id: null, saved_to_highlight_id: null, created_at: inHours(-2), expires_at: inHours(22), deleted_at: null, ...over,
});

beforeEach(() => {
  _resetRateLimit();
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  for (const [name, id] of Object.entries(PEOPLE)) w.tokens[name] = id;
  const ids = Object.values(PEOPLE);
  w.tables.feature_flags = ["hidden_gems_enabled", "rent_buddy_enabled", "events_trust_gates_enabled"].map((flag) => ({ flag, enabled: true }));
  w.tables.profiles = ids.map((id) => ({
    id, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: id.slice(-4), username: id.slice(-4), name: "N",
    avatar_url: null, cover_photo_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z", verified: false,
  }));
  w.tables.user_follows = [
    ...[PEOPLE.follower, PEOPLE.friend].map((id) => ({ follower_id: id, following_id: OWNER })), { follower_id: OWNER, following_id: PEOPLE.friend },
    ...BLOCKED.flatMap((p) => [{ follower_id: PEOPLE[p], following_id: OWNER }, { follower_id: OWNER, following_id: PEOPLE[p] }]),
  ];
  w.tables.user_friendships = [PEOPLE.friend, ...BLOCKED.map((p) => PEOPLE[p])].map((id) => ({ user_a: OWNER, user_b: id }));
  w.tables.circle_memberships = (["inCircle", ...BLOCKED] as Person[]).map((p) => ({ user_id: OWNER, other_id: PEOPLE[p], status: "accepted", created_at: inHours(-9) }));
  w.tables.events = [event()];
  const answer = (p: Person, status: string) => ({ id: randomUUID(), event_id: EVENT, user_id: PEOPLE[p], status, created_at: inHours(-8) });
  w.tables.event_rsvps = [answer("going", "going"), answer("maybe", "maybe"), answer("interested", "interested"), ...BLOCKED.map((p) => answer(p, "going"))];
  const role = (p: Person, name: string) => ({ id: randomUUID(), event_id: EVENT, user_id: PEOPLE[p], role: name });
  w.tables.event_roles = [role("coHost", "co_host"), role("moderator", "moderator"), role("bannedFromEvent", "banned")];
  w.tables.trips = [trip({ cover_url: null })];
  const on = (p: Person, name: string, status: string, permissions: Row = {}) => ({ trip_id: TRIP, user_id: PEOPLE[p], role: name, status, permissions, created_at: inHours(-8) });
  w.tables.trip_members = [
    on("owner", "owner", "accepted"), on("onTrip", "member", "accepted"), on("invitedToTrip", "invited", "invited"), on("declinedTrip", "invited", "declined"),
    on("leftTrip", "member", "left"), on("onlyTheTripsRecord", "member", "accepted", { access: "retained_record_only" }), ...BLOCKED.map((p) => on(p, "member", "accepted")),
  ];
  w.tables.blocks = [
    { blocker_id: OWNER, blocked_id: PEOPLE.blockedByOwner },
    { blocker_id: PEOPLE.blockedTheOwner, blocked_id: OWNER },
  ];
  _setTestClient(w.client, true);
});

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  for (const name of ["events", "trips", "trips-expansion", "hiddenGems", "rentABuddy", "mediaFile"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
  app.use((await import("../lib/errorEnvelope.js")).globalErrorHandler);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => { server.closeAllConnections(); server.close(); _clearTestClient(); });

async function call(who: Person | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const r = await fetch(base + path, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${who}` } : {}), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const filter = async (test: (who: Person) => Promise<boolean>): Promise<Person[]> => {
  const out: Person[] = [];
  for (const who of EVERYONE) { _resetRateLimit(); if (await test(who)) out.push(who); } // one computer asks for all of them here
  return out;
};
/** Who gets the file: by the check itself, and by the address the app asks for. */
const whoOpens = async (path = PATH): Promise<Person[]> => {
  const opens = await filter((who) => authorizeMediaAccess(w.client, PEOPLE[who], "post-media", path));
  const ownerProfile = w.tables.profiles!.find(p => p.id === OWNER);
  const unreadable = Boolean(w.readErrors.profiles);
  const restricted = ownerProfile?.user_account_states?.some((r: Row) => r.active && ["banned", "suspended"].includes(r.state));
  const signed = await filter(async (who) => {
    const key = `post-media/${path}`;
    const response = await call(who, "POST", "/media/sign", { urls: [key] });
    // The HTTP account gate runs before file authorization, even on one's own files.
    if (unreadable || (who === "owner" && restricted)) {
      assert.equal(response.status, unreadable ? 503 : 403);
      assert.ok(!response.body?.signed?.[key]);
    }
    return Boolean(response.body?.signed?.[key]);
  });
  assert.deepEqual(signed, unreadable ? [] : opens.filter(p => p !== "owner" || !restricted), "an address is given to exactly those who may open the file");
  assert.equal((await call(null, "POST", "/media/sign", { urls: [`post-media/${path}`] })).status, 401, "and to nobody who is not signed in");
  return opens;
};
/** Who finds the picture on a page. A refusal is no picture; an error fails the test, unless the page may be down. */
const whoIsShown = (method: string, path: string, pictures: (body: any) => unknown[], { body, down = false }: { body?: unknown; down?: boolean } = {}, file = FILE) => filter(async (who) => {
  const r = await call(who, method, path, body);
  assert.ok([200, 403, 404].includes(r.status) || (down && r.status >= 500), `${path} as ${who}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.status === 200 && pictures(r.body).includes(file);
});

type Page = (opts?: { body?: unknown; down?: boolean }, file?: string) => Promise<Person[]>;
const PAGES: Record<"event" | "eventPhotos" | "eventPosts" | "gem" | "trip" | "invitations" | "buddies", Page> = {
  event: (opts, file) => whoIsShown("GET", `/events/${EVENT}`, (b) => [b.coverUrl], opts, file),
  eventPhotos: (opts, file) => whoIsShown("GET", `/events/${EVENT}/media`, (b) => b.media.map((m: any) => m.media_url), opts, file),
  eventPosts: (opts, file) => whoIsShown("GET", `/events/${EVENT}/posts`, (b) => b.posts.flatMap((p: any) => p.mediaUrls), opts, file),
  gem: (opts, file) => whoIsShown("GET", `/hidden-gems/${GEM}`, (b) => [b.gem?.image_url ?? b.image_url], opts, file),
  trip: (opts, file) => whoIsShown("GET", `/trips/${TRIP}`, (b) => [b.coverUrl], opts, file),
  invitations: (opts, file) => whoIsShown("GET", "/me/trip-invites/pending", (b) => b.invites.map((i: any) => i.coverUrl), opts, file),
  buddies: (opts, file) => whoIsShown("POST", "/rent-a-buddy/search", (b) => b.buddies.flatMap((x: any) => [x.coverPhotoUrl, x.introVideoUrl, ...x.galleryUrls]), { body: {}, ...opts }, file),
};
/** The page shows it to these people, and the file opens to the same ones. */
async function bothFor(page: Page, people: Person[], what = ""): Promise<void> {
  assert.deepEqual(await page(), people, `the page ${what}`);
  assert.deepEqual(await whoOpens(), people, `the file ${what}`);
}
/** Who the file opens to besides the person who uploaded it. */
const othersWhoOpen = async (path = PATH) => (await whoOpens(path)).filter((p) => p !== "owner");

describe("the cover of an event has the audience of the event's page", () => {
  const cover = (over: Row = {}) => { w.tables.events = [event({ cover_url: FILE, ...over })]; };
  const answeredOrStaff: Person[] = ["going", "maybe", "interested", "coHost", "moderator"];

  const AUDIENCES: Record<string, { row: Row; people: Person[] }> = {
    public: { row: {}, people: EVENT_READERS },
    friends_only: { row: {}, people: ["owner", "friend", ...answeredOrStaff] },
    circle: { row: { circle_id: OWNER }, people: ["owner", "inCircle", "coHost", "moderator"] },
    trip: { row: { trip_id: TRIP }, people: ["owner", "coHost", "moderator", "onTrip"] },
    invite_only: { row: {}, people: ["owner", ...answeredOrStaff] },
  };
  for (const [visibility, { row, people }] of Object.entries(AUDIENCES)) {
    it(`${visibility}: ${people === EVENT_READERS ? "everybody but those a block or a ban parts from it" : people.join(", ")}`, async () => {
      cover({ visibility, ...row });
      await bothFor(PAGES.event, people);
      cover({ visibility, ...row, cover_url: publicUrlFor("post-media", PATH) });
      assert.deepEqual(await whoOpens(), people, "the full address is the same picture");
    });
  }

  it("an event for some people, whose host does not show the cover to the others: only whoever takes part", async () => {
    for (const [visibility, { row, people }] of Object.entries(AUDIENCES)) {
      if (visibility === "public") continue;
      cover({ visibility, ...row, show_header_publicly: false });
      const part = people.filter((p) => ["owner", "going", "maybe", "coHost", "moderator"].includes(p));
      assert.deepEqual(await whoOpens(), part, visibility);
    }
    cover({ show_header_publicly: false });
    await bothFor(PAGES.event, EVENT_READERS, "of a public event: the switch is for the others");
  });

  it("a draft and an event that was called off show it to nobody new, and an archived one to its host and helpers", async () => {
    for (const state of ["draft", "cancelled"]) {
      cover({ state });
      await bothFor(PAGES.event, ["owner", "going", "maybe", "coHost", "moderator"], state);
    }
    cover({ state: "archived" });
    await bothFor(PAGES.event, ["owner", "coHost", "moderator"], "archived");
    w.tables.events = [];
    assert.deepEqual(await whoOpens(), ["owner"], "deleted");
  });

  it("whom the event does not admit finds neither", async () => {
    w.tables.profiles!.find((p) => p.id === PEOPLE.stranger)!.verified = true;
    cover({ verified_only: true });
    await bothFor(PAGES.event, ["owner", "stranger", "coHost", "moderator"], "for verified people only");
  });

  it("a co-host's own upload counts where they put it on the event, and nowhere else", async () => {
    const hostedByFriend = { host_id: PEOPLE.friend, visibility: "invite_only" };
    w.tables.event_roles!.push({ id: randomUUID(), event_id: EVENT, user_id: OWNER, role: "co_host" });
    cover(hostedByFriend);
    assert.deepEqual(await whoOpens(), ["owner"], "the role alone is no proof");
    const put = { id: randomUUID(), event_id: EVENT, actor_id: OWNER, action: COHOST_COVER_ACTION, created_at: inHours(-1) };
    for (const other of [{ event_id: randomUUID() }, { actor_id: PEOPLE.friend }, { action: "cover_seen" }]) {
      w.tables.event_activity_log = [{ ...put, ...other }];
      assert.deepEqual(await whoOpens(), ["owner"], JSON.stringify(Object.keys(other)));
    }
    w.tables.event_activity_log = [put];
    // The two who are blocked are parted from the co-host, whose picture it is, and not from the host.
    assert.deepEqual((await PAGES.event()).filter((p) => !BLOCKED.includes(p)), ["owner", "friend", ...answeredOrStaff], "the page");
    assert.deepEqual(await whoOpens(), ["owner", "friend", ...answeredOrStaff], "the file");
    w.tables.blocks!.push({ blocker_id: PEOPLE.friend, blocked_id: PEOPLE.going });
    assert.equal((await whoOpens()).includes("going"), false, "a block with the host");
  });
});

describe("the photos of an event and of its posts have the audience of those lists", () => {
  const takesPart: Person[] = ["owner", "going", "maybe", "coHost"];
  const KINDS: Record<string, { put(over?: Row): void; page: Page }> = {
    "a photo": { put: (over) => { w.tables.event_media = [eventPhoto(over)]; }, page: PAGES.eventPhotos },
    "a picture in a post": { put: (over) => { w.tables.event_posts = [eventPost(over)]; }, page: PAGES.eventPosts },
  };
  for (const [kind, { put, page }] of Object.entries(KINDS)) {
    it(`${kind}: whoever takes part, also when anybody may open the event`, async () => {
      put();
      for (const visibility of ["public", "friends_only", "invite_only"]) {
        w.tables.events = [event({ visibility })];
        await bothFor(page, takesPart, visibility);
      }
    });

    it(`${kind}: a guest who is no longer in the event's circle or trip is not shown it`, async () => {
      put();
      w.tables.event_rsvps!.push(...["inCircle", "onTrip"].map((p) => ({ id: randomUUID(), event_id: EVENT, user_id: PEOPLE[p as Person], status: "going" })));
      w.tables.events = [event({ visibility: "circle", circle_id: OWNER })];
      await bothFor(page, ["owner", "inCircle", "coHost"], "of a circle");
      w.tables.events = [event({ visibility: "trip", trip_id: TRIP })];
      await bothFor(page, ["owner", "coHost", "onTrip"], "of a trip");
    });

    it(`${kind} of somebody who is a guest themselves`, async () => {
      w.tables.events = [event({ host_id: PEOPLE.friend })];
      w.tables.event_rsvps!.push({ id: randomUUID(), event_id: EVENT, user_id: OWNER, status: "going" });
      put();
      const people: Person[] = ["owner", "friend", "going", "maybe", "coHost"];
      assert.deepEqual((await page()).filter((p) => !BLOCKED.includes(p)), people, "the list");
      assert.deepEqual(await whoOpens(), people, "the file: whom a block parts from its owner does not get it");
      w.tables.blocks!.push({ blocker_id: PEOPLE.maybe, blocked_id: PEOPLE.friend });
      assert.deepEqual(await whoOpens(), people.filter((p) => p !== "maybe"), "nor whom one parts from the host");
    });

    it(`${kind}: with the event, or once it was taken out, it is closed again`, async () => {
      put();
      w.tables.events = [event({ state: "archived" })];
      await bothFor(page, ["owner", "coHost"], "archived");
      w.tables.events = [];
      assert.deepEqual(await whoOpens(), ["owner"], "the event is gone");
      w.tables.events = [event()];
      assert.deepEqual(await whoOpens(), takesPart, "control");
      w.tables.event_media = []; w.tables.event_posts = [];
      assert.deepEqual(await whoOpens(), ["owner"], "it was taken out");
    });

    it(`${kind}: not where one of the two has hidden the other at that event`, async () => {
      put();
      const hide = { id: randomUUID(), context_type: "event", context_id: EVENT, hidden: true };
      w.tables.circle_member_visibility_overrides = [
        { ...hide, user_id: OWNER, target_user_id: PEOPLE.going, direction: "hide_me_from" }, { ...hide, user_id: PEOPLE.maybe, target_user_id: OWNER, direction: "hide_from_me" },
      ];
      assert.deepEqual(await whoOpens(), ["owner", "coHost"]);
      for (const row of w.tables.circle_member_visibility_overrides) row.context_id = randomUUID();
      assert.deepEqual(await whoOpens(), takesPart, "at another event");
    });
  }
});

describe("the picture of a gem has the audience of the gem's page", () => {
  const put = (over: Row = {}) => { w.tables.hidden_gems = [gem(over)]; };

  it("a public gem: everybody who is not blocked", async () => { put(); await bothFor(PAGES.gem, NOT_BLOCKED); });
  it("a gem for the circle: the people in it", async () => { put({ visibility: "circle_only" }); await bothFor(PAGES.gem, ["owner", "inCircle"]); });

  it("one that is private, waits, was hidden, merged, rejected or taken back is shown to nobody else", async () => {
    for (const over of [{ visibility: "private" }, { status: "pending" }, { status: "hidden" }, { status: "merged" }, { status: "removed", moderation_status: "withdrawn" }]) {
      put(over);
      assert.deepEqual((await PAGES.gem()).filter((p) => p !== "owner"), [], `${JSON.stringify(over)}: the page`);
      assert.deepEqual(await othersWhoOpen(), [], `${JSON.stringify(over)}: the file`);
    }
  });

  it("a gem at a place that is not shown any more takes its picture with it", async () => {
    w.tables.places = [{ id: PLACE, moderation_status: "visible", merged_into_place_id: null, name: "Rooftop" }];
    put({ canonical_place_id: PLACE });
    await bothFor(PAGES.gem, NOT_BLOCKED, "control");
    w.tables.places = [];
    assert.deepEqual(await PAGES.gem(), [], "the page");
    assert.deepEqual(await othersWhoOpen(), [], "the file");
  });
});

describe("the cover of a trip opens to whoever the trip's page or an invitation shows it to", () => {
  const put = (over: Row = {}) => { w.tables.trips = [trip(over)]; };
  const crew: Person[] = ["owner", "onTrip"];

  it("a public trip: also people outside it, when its organizer shows them the cover", async () => {
    put();
    await bothFor(PAGES.trip, NOT_BLOCKED);
    put({ show_header_publicly: false });
    await bothFor(PAGES.trip, crew, "that is not for them");
  });

  it("a trip for friends: those who follow each other", async () => {
    put({ visibility: "buddies" });
    assert.deepEqual(await PAGES.trip(), ["owner", "friend", "onTrip"], "the page");
    assert.deepEqual(await whoOpens(), ["owner", "friend", "onTrip", "invitedToTrip"], "the file: also whoever is invited");
    put({ visibility: "buddies", show_header_publicly: false });
    await bothFor(PAGES.trip, crew, "that is not for them");
  });

  it("a private trip: whoever holds an invitation that waits for an answer", async () => {
    put({ visibility: "private" });
    assert.deepEqual(await PAGES.trip(), crew, "the page");
    assert.deepEqual(await PAGES.invitations(), ["invitedToTrip"], "the list of invitations");
    assert.deepEqual(await whoOpens(), [...crew, "invitedToTrip"], "the file");
    w.tables.trip_members!.find((m) => m.user_id === PEOPLE.invitedToTrip)!.status = "accepted"; // as older rows have it
    assert.deepEqual(await PAGES.invitations(), ["invitedToTrip"]);
    assert.deepEqual(await whoOpens(), [...crew, "invitedToTrip"], "an invitation written the older way");
    put({ visibility: "private", show_header_publicly: false });
    assert.deepEqual(await whoOpens(), crew, "not while the organizer keeps the cover to the members");
  });

  it("a trip that is over: whoever kept its record, and nobody by an old invitation", async () => {
    put({ visibility: "private", show_header_publicly: false, status: "completed", start_date: day(-9), end_date: day(-5) });
    await bothFor(PAGES.trip, [...crew, "onlyTheTripsRecord"]);
    put({ visibility: "private", status: "completed", start_date: day(-9), end_date: day(-5) });
    assert.deepEqual(await PAGES.invitations(), [], "the list of invitations");
    assert.deepEqual(await whoOpens(), [...crew, "onlyTheTripsRecord"], "the file");
  });

  it("a draft and a cancelled trip open it to the crew alone", async () => {
    for (const status of ["draft", "cancelled"]) {
      put({ status });
      w.tables.trip_members = w.tables.trip_members!.filter((m) => m.user_id !== PEOPLE.onlyTheTripsRecord && m.user_id !== PEOPLE.invitedToTrip);
      assert.deepEqual(await whoOpens(), crew, status);
    }
  });

  it("a trip that was handed over keeps the cover its first organizer left on it, for the same people", async () => {
    const NEXT = PEOPLE.friend;
    put({ owner_id: NEXT });
    w.tables.trip_members!.push({ trip_id: TRIP, user_id: NEXT, role: "owner", status: "accepted", permissions: {} });
    assert.deepEqual(await whoOpens(), ["owner"], "without the record of it, it is another person's trip");
    w.tables.trip_events = [
      { event_id: randomUUID(), trip_id: TRIP, sequence: 1, type: "trip.created", actor_user_id: OWNER, payload_json: { family: "trip", result: { id: TRIP, owner_id: OWNER, cover_url: FILE } } },
      { event_id: randomUUID(), trip_id: TRIP, sequence: 2, type: "trip.organizer_offer", actor_user_id: OWNER, payload_json: {} },
    ];
    assert.deepEqual(await whoOpens(), NOT_BLOCKED);
    w.tables.blocks!.push({ blocker_id: NEXT, blocked_id: PEOPLE.stranger }, { blocker_id: PEOPLE.invitedToTrip, blocked_id: NEXT });
    assert.deepEqual(await whoOpens(), NOT_BLOCKED.filter((p) => p !== "stranger" && p !== "invitedToTrip"), "a block with who organizes it now");
  });
});

describe("the pictures of a Buddy have the audience of their listing", () => {
  const PLACES: Record<string, Row> = { "the cover": { cover_photo_url: FILE }, "the gallery": { gallery_urls: [`post-media/${OWNER}/1.jpg`, FILE] }, "the intro video": { intro_video_url: FILE } };
  for (const [place, row] of Object.entries(PLACES)) {
    it(`${place}: everybody who is not blocked, while the marketplace shows the listing`, async () => {
      w.tables.rent_buddy_profiles = [buddy(row)];
      await bothFor(PAGES.buddies, NOT_BLOCKED);
      for (const over of [{ status: "pending" }, { status: "paused" }, { admin_status: "suspended" }, { admin_status: "pending" }]) {
        w.tables.rent_buddy_profiles = [buddy({ ...row, ...over })];
        assert.deepEqual(await PAGES.buddies(), [], `${JSON.stringify(over)}: the marketplace`);
        assert.deepEqual(await whoOpens(), ["owner"], `${JSON.stringify(over)}: the file`);
      }
    });
  }
});

/** Each kind in the state in which it is for as many people as it can be, and who gets it then. */
const KINDS: Record<string, { put(file?: string, owner?: string): void; people: Person[]; page: Page; reads: string[] }> = {
  "the cover of an event": {
    put: (file = FILE, owner = OWNER) => { w.tables.events = [event({ cover_url: file, host_id: owner })]; },
    people: EVENT_READERS, page: PAGES.event, reads: ["events", "event_roles", "blocks"],
  },
  "a photo of an event": {
    put: (file = FILE, owner = OWNER) => { w.tables.event_media = [eventPhoto({ media_url: file, uploader_id: owner })]; },
    people: ["owner", "going", "maybe", "coHost"], page: PAGES.eventPhotos, reads: ["event_media", "events", "event_roles", "event_rsvps"],
  },
  "a picture in an event's post": {
    put: (file = FILE, owner = OWNER) => { w.tables.event_posts = [eventPost({ media_urls: [file], author_id: owner })]; },
    people: ["owner", "going", "maybe", "coHost"], page: PAGES.eventPosts, reads: ["event_posts", "events", "event_roles", "event_rsvps"],
  },
  "a gem": {
    put: (file = FILE, owner = OWNER) => { w.tables.hidden_gems = [gem({ image_url: file, submitted_by: owner })]; },
    people: NOT_BLOCKED, page: PAGES.gem, reads: ["hidden_gems", "blocks"],
  },
  "the cover of a trip": {
    put: (file = FILE, owner = OWNER) => { w.tables.trips = [trip({ cover_url: file, owner_id: owner })]; },
    people: NOT_BLOCKED, page: PAGES.trip, reads: ["trips", "blocks"],
  },
  "the cover of a Buddy": {
    put: (file = FILE, owner = OWNER) => { w.tables.rent_buddy_profiles = [buddy({ cover_photo_url: file, user_id: owner })]; },
    people: NOT_BLOCKED, page: PAGES.buddies, reads: ["rent_buddy_profiles", "blocks"],
  },
};

describe("for each kind", () => {
  for (const [kind, { put, people, page, reads }] of Object.entries(KINDS)) {
    it(`${kind}: a video and its poster picture open to the same people`, async () => {
      const VIDEO = `${OWNER}/1766700000000.mp4`;
      put(`post-media/${VIDEO}`);
      assert.deepEqual(await page({}, `post-media/${VIDEO}`), people, "the page");
      assert.deepEqual(await whoOpens(VIDEO), people, "the video");
      assert.deepEqual(await whoOpens(`${VIDEO}.poster.jpg`), people, "the poster");
      assert.deepEqual(await whoOpens(`${OWNER}/1766700000001.mp4.poster.jpg`), ["owner"], "the poster of another video");
    });

    it(`${kind}: another person's, with the address of this file, opens nothing`, async () => {
      put(FILE, PEOPLE.follower);
      assert.ok((await page()).length > 0, "control: it is on their page");
      assert.deepEqual(await whoOpens(), ["owner"]);
    });

    it(`${kind}: nobody else gets it while the account of its owner is closed`, async () => {
      put();
      const profile = w.tables.profiles!.find((p) => p.id === OWNER)!;
      for (const over of [{ account_status: "deactivated" }, { user_account_states: [{ state: "banned", active: true, expires_at: null, ends_at: null }] }, { user_account_states: [{ state: "suspended", active: true, expires_at: null, ends_at: null }] }]) {
        const was = { ...profile };
        Object.assign(profile, over);
        assert.deepEqual(await othersWhoOpen(), [], JSON.stringify(over));
        Object.assign(profile, was);
      }
      assert.deepEqual(await whoOpens(), people, "control: it opens again with the account");
    });

    it(`${kind}: a read that fails opens nothing`, async () => {
      put();
      for (const table of [...reads, "profiles"]) {
        w.readErrors[table] = DOWN;
        const others = await othersWhoOpen();
        // Hosts have an independent role grant and do not rely on an RSVP.
        if (table === "event_rsvps" && (kind === "a photo of an event" || kind === "a picture in an event's post")) {
          assert.deepEqual(others, ["coHost"], table);
          w.readErrors.event_roles = DOWN;
          assert.deepEqual(await othersWhoOpen(), [], "neither role nor RSVP can be confirmed");
          delete w.readErrors.event_roles;
        } else {
          assert.deepEqual(others, [], table);
        }
        delete w.readErrors[table];
      }
      assert.deepEqual(await whoOpens(), people, "control");
    });

    it(`${kind}: a file that was turned down, flagged or is not ready stays closed`, async () => {
      put();
      for (const over of [{ moderation_status: "rejected" }, { moderation_status: "flagged" }, { processing_status: "processing" }]) {
        const post = { id: randomUUID(), author_id: OWNER, visibility: "private", status: "active", post_status: "published", trip_id: null, deleted_at: null, media_urls: [] };
        w.tables.posts = [post];
        w.tables.post_media = [{ id: randomUUID(), post_id: post.id, user_id: OWNER, storage_path: PATH, public_url: FILE, moderation_status: "approved", processing_status: "ready", deleted_at: null, ...over }];
        assert.deepEqual(await othersWhoOpen(), [], JSON.stringify(over));
      }
      w.tables.post_media[0]!.processing_status = "ready";
      assert.deepEqual(await whoOpens(), people, "control: a private post beside it closes nothing");
    });

    const isTrip = kind === "the cover of a trip";
    it(`${kind}: ${isTrip ? "a story that is over does not leave the photo to it" : "a story that is over leaves the photo to it, and sets no end to it"}`, async () => {
      put();
      for (const over of [{ state: "expired", expires_at: inHours(-1) }, { state: "deleted", deleted_at: inHours(-2), expires_at: inHours(-1) }]) {
        w.tables.stories = [story(over)];
        assert.deepEqual(await whoOpens(), isTrip ? ["owner"] : people, JSON.stringify(over));
        if (!isTrip) assert.equal(await mediaAccessDeadline(w.client, PEOPLE.going, "post-media", PATH), null, "an address given now is not already over");
        assert.ok(await mediaAccessDeadline(w.client, PEOPLE.blockedByOwner, "post-media", PATH) !== null || isTrip, "nothing changes for somebody it is not shown to");
      }
      w.tables.stories = [story({ state: "removed" })];
      assert.deepEqual(await whoOpens(), ["owner"], "a story a moderator removed closes it everywhere");
    });

    if (!isTrip) it(`${kind}: its owner keeps the photo of a story they deleted long ago`, async () => {
      w.tables.stories = [story({ state: "deleted", deleted_at: inHours(-24 * 400), expires_at: inHours(-24 * 401) })];
      assert.deepEqual(await whoOpens(), [], "control: without it the photo is gone for them too");
      put();
      assert.deepEqual(await whoOpens(), people);
    });
  }
});
