/**
 * What is decided about the place of a post at the moment it is made, through the
 * real routes, and what somebody else then reads of it:
 *
 *   A PAUSE of sharing (or sharing that is off) hides the place while it lasts.
 *   Afterwards the post shows what the composer said.
 *   A WORD that the person chose, for this post or for "Pulse posts", stays with it.
 *   SETTINGS THAT CANNOT BE READ: nothing is posted, and the app can try again.
 *   "Privacy blur near stays": beside the place where they sleep, others are not
 *   told the venue, and the author hears so in the answer.
 *
 * Run: node --import tsx/esm --test src/test/newPostPlace.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { runDelayedPostPublisher } from "../lib/delayedPostPublisher.js";
import postsRouter from "../routes/posts.js";
import postcardsRouter from "../routes/postcards.js";
import pulseRouter from "../routes/pulse.js";
import { choose, makeWorld, person } from "./helpers/secondPerson.js";

const ANA = "a0000000-0000-4000-8000-000000000001", BEN = "b0000000-0000-4000-8000-000000000002";
type Row = Record<string, any>;
let world: any, base = "", server: http.Server, ids = 0;

const setting = (over: Row = {}) => ({ user_id: ANA, location_mode: "nearby", sharing_paused: false, pulse_visibility: "everyone", hotel_blur_enabled: true, ...over });
/** As the settings page saves it. */
const save = (over: Row) => Object.assign(world.tables.location_preferences[0], over);

beforeEach(() => {
  world = makeWorld({ profiles: [ANA, BEN].map((id) => person(id, { user_account_states: [] })), posts: [], pulse_geo_tags: [], location_preferences: [setting()] });
  const from = world.from.bind(world);
  world.from = (table: string) => { // what the database fills in itself
    const b = from(table);
    return new Proxy(b, { get: (at, key) => key !== "insert" ? at[key] : (sent: any) => at.insert([sent].flat().map((row: Row) => ({
      id: `c0000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`, created_at: new Date().toISOString(), deleted_at: null, ...(table === "posts" ? { status: "active", location_privacy_mode: "none", post_status: "published" } : {}), ...row }))) });
  };
  world.stamps = [];
  world.rpc = async (name: string, args: Row) => {
    if (name === "upsert_city_stamp") { world.stamps.push(args.p_location_city.toLowerCase()); return { data: null, error: null }; }
    if (name !== "publish_postcard_draft") return { data: null, error: { message: "no such function", code: "PGRST202" } };
    const post = world.tables.posts.find((p: Row) => p.id === args.p_post); // as migration 4028
    if (post.postcard_draft_state !== "published") Object.assign(post, { postcard_draft_state: "published", visibility: post.postcard_requested_visibility, postcard_requested_visibility: null, post_status: "published", published_at: new Date().toISOString() });
    return { data: { ok: true }, error: null };
  };
  world.auth = { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) };
  _setTestClient(world, true);
});
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, info() {}, warn() {} }; next(); });
  for (const router of [postsRouter, postcardsRouter, pulseRouter]) app.use("/api", router);
  server = http.createServer(app);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

async function as(who: string, method: string, path: string, body?: object) {
  const res = await fetch(`${base}/api${path}`, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", connection: "close" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
const VENUE = "Blue Cup", TOWN = "Testhaven", COUNTRY = "Nowhereland", AT = { lat: 12.345678, lng: 98.765432 };
const cafe = { content: "Coffee", locationName: VENUE, venueName: VENUE, locationCity: TOWN, locationCountry: COUNTRY, locationLat: AT.lat, locationLng: AT.lng, locationSource: "manual", locationPrivacyMode: "none", showPlaceNow: true };
const post = (id: string): Row => world.tables.posts.find((p: Row) => p.id === id);
/** The tag is written after the answer. */
const settled = () => new Promise((done) => setTimeout(done, 20));
const publish = async (over: Row = {}) => {
  const made = await as(ANA, "POST", "/posts", { ...cafe, ...over });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  await settled();
  return made.body.id as string;
};
/** What of the place stands in the whole answer that this person gets. */
const reads = async (who: string, id: string) => {
  const answer = await as(who, "GET", `/posts/${id}`);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const { venue_name: _notSelected, ...told } = answer.body; // the route does not ask for this column (POST_COLUMNS); this database hands out whole rows
  return [VENUE, TOWN, COUNTRY].filter((name) => JSON.stringify(told).includes(name));
};
const ALL = [VENUE, TOWN, COUNTRY];

describe("a post made while sharing is paused or off", () => {
  for (const [name, away, back] of [["paused", { sharing_paused: true }, { sharing_paused: false }], ["off", { location_mode: "off" }, { location_mode: "nearby" }]] as const) {
    it(`${name}: hides its place while that lasts, and then shows what the composer said`, async () => {
      save(away);
      const id = await publish();
      assert.deepEqual([await reads(BEN, id), await reads(ANA, id)], [[], ALL]);
      save(back);
      assert.deepEqual(await reads(BEN, id), ALL);
    });
    it(`${name}: the same for "publish after I leave", and for a post that shows the town only`, async () => {
      save(away);
      const waiting = await publish({ locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 3_600_000).toISOString() });
      post(waiting).publish_eligible_at = new Date(Date.now() - 1000).toISOString();
      assert.equal((await runDelayedPostPublisher({ client: world })).published, 1);
      const town = await publish({ locationPrivacyMode: "city_only" });
      assert.deepEqual([await reads(BEN, waiting), await reads(BEN, town)], [[], []]);
      save(back);
      assert.deepEqual([await reads(BEN, waiting), await reads(BEN, town)], [ALL, [TOWN, COUNTRY]]);
    });
    it(`${name}: also hides the place of a post from before, for as long as it lasts`, async () => {
      const id = await publish();
      assert.deepEqual(await reads(BEN, id), ALL);
      save(away);
      assert.deepEqual([await reads(BEN, id), await reads(ANA, id)], [[], ALL]);
      save(back);
      assert.deepEqual(await reads(BEN, id), ALL);
    });
  }
  it("gives no stamp that names the town to everybody; without the pause it does", async () => {
    const verified = { mediaUrls: ["https://cdn.example/a.jpg"], locationSource: "gps", userGpsLat: AT.lat, userGpsLng: AT.lng };
    save({ sharing_paused: true });
    await publish(verified);
    assert.deepEqual(world.stamps, []);
    assert.equal(world.tables.passport_postcards[0].stamp_eligible, true, "the evidence for the author's own Passport stays");
    save({ sharing_paused: false });
    await publish(verified);
    assert.deepEqual(world.stamps, [TOWN.toLowerCase()], "the control");
  });
});

describe("a word that the person chose stays with the post", () => {
  it("for Pulse posts", async () => {
    save({ pulse_visibility: "nobody" });
    const id = await publish();
    assert.equal(post(id).location_privacy_mode, "hidden");
    save({ pulse_visibility: "venue_tagged" });
    assert.deepEqual([await reads(BEN, id), await reads(ANA, id)], [[], ALL]);
  });
  const NARROWER = ["city_only", "neighborhood"], WIDER = ["everyone", "venue_tagged"];
  it("for Pulse posts, also when it is set back to Default", async () => {
    for (const word of NARROWER) for (const later of WIDER) {
      save({ pulse_visibility: word });
      const now = await publish(), waiting = await publish({ locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 3_600_000).toISOString() });
      assert.equal(post(waiting).post_status, "pending_delay");
      save({ pulse_visibility: later });
      post(waiting).publish_eligible_at = new Date(Date.now() - 1000).toISOString();
      assert.equal((await runDelayedPostPublisher({ client: world })).published, 1);
      for (const id of [now, waiting]) assert.deepEqual([await reads(BEN, id), await reads(ANA, id)], [[TOWN, COUNTRY], ALL], `${word}, then ${later}`);
    }
  });
  it("for this one post, also when sharing is paused meanwhile", async () => {
    save({ sharing_paused: true });
    const hidden = await publish({ locationVisibility: "exact_hidden" }), town = await publish({ locationVisibility: "city_only" });
    save({ sharing_paused: false });
    assert.deepEqual([await reads(BEN, hidden), await reads(BEN, town)], [[], [TOWN, COUNTRY]]);
  });
});

describe("settings that cannot be read while a post is made", () => {
  it("nothing is posted, the answer says so, and trying again works", async () => {
    for (const table of ["location_preferences", "compass_user_preferences"]) {
      world.unreadable.add(table);
      const refused = await as(ANA, "POST", "/posts", cafe);
      assert.deepEqual([refused.status, refused.body.error, world.tables.posts.length], [503, "degraded_unavailable", 0], JSON.stringify(refused.body));
      assert.match(refused.body.message, /nothing was posted\. Please try again\.$/);
      world.unreadable.clear();
    }
    assert.deepEqual(await reads(BEN, await publish()), ALL);
  });
  it("a post without a place, or with a hidden one, does not depend on them", async () => {
    world.unreadable.add("location_preferences");
    assert.equal((await as(ANA, "POST", "/posts", { content: "Hello" })).status, 201);
    assert.equal((await as(ANA, "POST", "/posts", { ...cafe, locationPrivacyMode: "hidden" })).status, 201);
  });
  it("a post that waits is taken, and the settings of the day it goes out decide", async () => {
    world.unreadable.add("location_preferences");
    const id = await publish({ locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 3_600_000).toISOString() });
    world.unreadable.clear();
    assert.equal(world.tables.pulse_geo_tags.some((tag: Row) => tag.location_visibility === "no_location"), false, "nothing is hidden for good without a word to its author");
    post(id).publish_eligible_at = new Date(Date.now() - 1000).toISOString();
    assert.equal((await runDelayedPostPublisher({ client: world })).published, 1);
    assert.ok((await reads(BEN, id)).includes(TOWN));
  });
});

describe("a postcard is a post with a place too", () => {
  const card = { caption: "Coffee", locationName: VENUE, locationCity: TOWN, locationCountry: COUNTRY, locationLat: AT.lat, locationLng: AT.lng, deferPublication: true };
  const draft = async (over: Row = {}) => {
    const made = await as(ANA, "POST", "/postcards", { ...card, ...over });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    return made.body.id as string;
  };
  const send = async (over: Row = {}) => {
    const id = await draft(over), sent = await as(ANA, "POST", `/postcards/${id}/publish`);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    return id;
  };
  it("keeps the word its author had chosen when it was made, when the setting changes later", async () => {
    for (const [word, told] of [["nobody", []], ["exact_hidden", []], ["city_only", [TOWN, COUNTRY]], ["neighborhood", [TOWN, COUNTRY]], ["venue_tagged", ALL]] as const) for (const later of ["venue_tagged", "everyone"]) {
      save({ pulse_visibility: word });
      const id = await send();
      save({ pulse_visibility: later });
      assert.deepEqual([await reads(BEN, id), await reads(ANA, id)], [told, ALL], `${word}, then ${later}`);
    }
  });
  it("made during a pause: hidden while that lasts, and then as the composer said", async () => {
    save({ sharing_paused: true });
    const id = await send();
    assert.deepEqual(await reads(BEN, id), []);
    save({ sharing_paused: false });
    assert.deepEqual(await reads(BEN, id), ALL);
  });
  it("settings that cannot be read: nothing is made, and trying again works", async () => {
    world.unreadable.add("location_preferences");
    const operationId = "00000000-0000-4000-8000-0000000000aa", refused = await as(ANA, "POST", "/postcards", { ...card, operationId });
    assert.deepEqual([refused.status, refused.body.error, world.tables.posts.length], [503, "degraded_unavailable", 0]);
    world.unreadable.clear();
    const id = await draft({ operationId });
    world.unreadable.add("location_preferences");
    assert.equal(await draft({ operationId }), id, "one that is stored is answered as before");
    assert.equal(world.tables.pulse_geo_tags.length, 1);
  });
  it("with delayed posting it still waits, and afterwards keeps to the word", async () => {
    await choose(world, { delayed_post_default: true }, ANA);
    save({ pulse_visibility: "nobody" });
    const id = await send();
    save({ pulse_visibility: "venue_tagged" });
    assert.deepEqual([post(id).post_status, post(id).visibility, post(id).location_privacy_mode], ["pending_location_exit", "public", "hidden"]);
    Object.assign(post(id), { post_status: "pending_delay", publish_eligible_at: new Date(Date.now() - 1000).toISOString() });
    assert.equal((await runDelayedPostPublisher({ client: world })).published, 1);
    assert.deepEqual(await reads(BEN, id), []);
  });
  it("also when the publication broke off in between", async () => {
    await choose(world, { delayed_post_default: true }, ANA);
    save({ pulse_visibility: "nobody" });
    const id = await draft(), rpc = world.rpc;
    world.rpc = async () => ({ data: null, error: { message: "connection lost" } });
    assert.equal((await as(ANA, "POST", `/postcards/${id}/publish`)).status, 503);
    assert.equal(post(id).visibility, "private");
    world.rpc = rpc;
    assert.equal((await as(ANA, "POST", `/postcards/${id}/publish`)).status, 200);
    assert.deepEqual([post(id).post_status, post(id).visibility, post(id).location_privacy_mode], ["pending_location_exit", "public", "hidden"]);
  });
});

describe("privacy blur near stays", () => {
  const TRIP = "00000000-0000-4000-8000-0000000000d1", CAT = "e0000000-0000-4000-8000-000000000003";
  const day = (from: number) => new Date(Date.now() + from * 86_400_000).toISOString().slice(0, 10);
  const trip = (over: Row = {}) => ({ id: TRIP, owner_id: ANA, status: "active", start_date: day(-2), end_date: day(3), timezone: "UTC", ...over });
  const stay = (over: Row = {}) => ({ id: "00000000-0000-4000-8000-0000000000d9", trip_id: TRIP, creator_id: ANA, category: "accommodation", status: "confirmed", removed_at: null,
    location_is_private: true, privacy_scope: "crew", source_id: null, title: "Hotel", lat: AT.lat, lng: AT.lng, ...over });
  /** About 100 m, and about 1.1 km, north of the stay. */
  const BESIDE = AT.lat + 0.0009, AWAY = AT.lat + 0.01;
  const during = (trips: Row[], stays: Row[]) => Object.assign(world.tables, { trips, trip_plan_items: stays, trip_members: trips.map((one) => ({ trip_id: one.id, user_id: ANA, role: one.owner_id === ANA ? "owner" : "member", status: "accepted", permissions: null })) });
  const made = async (over: Row = {}) => {
    const answer = await as(ANA, "POST", "/posts", { ...cafe, ...over });
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
    await settled();
    return { told: answer.body.exactPlaceHidden, others: await reads(BEN, answer.body.id), own: await reads(ANA, answer.body.id), id: answer.body.id as string };
  };
  const hidden = async (over?: Row, why = "") => { const { told, others, own } = await made(over); assert.deepEqual([told, others, own], ["near_stay", [TOWN, COUNTRY], ALL], why); };
  const shown = async (over?: Row, why = "") => { const { told, others } = await made(over); assert.deepEqual([told, others], [undefined, ALL], why); };

  it("at the hotel, and 100 m beside it", async () => {
    during([trip()], [stay()]);
    await hidden();
    await hidden({ locationLat: BESIDE });
    assert.deepEqual(world.tables.pulse_geo_tags.map((tag: Row) => [tag.location_visibility, tag.hotel_blur_applied, tag.venue_name]), [["neighborhood", true, null], ["neighborhood", true, null]]);
  });
  it("by the phone's own position, when what is tagged has another point or none", async () => {
    during([trip()], [stay()]);
    await hidden({ locationLat: AWAY, userGpsLat: BESIDE, userGpsLng: AT.lng });
    await hidden({ locationLat: undefined, locationLng: undefined, userGpsLat: AT.lat, userGpsLng: AT.lng });
  });
  it("far away it does not act, and neither without a stay that counts", async () => {
    during([trip()], [stay()]);
    await shown({ locationLat: AWAY, userGpsLat: AWAY, userGpsLng: AT.lng });
    during([], []); await shown({}, "no trip");
    during([trip()], [stay({ category: "dining" })]); await shown({}, "a restaurant of the plan");
    for (const status of ["cancelled", "skipped"]) { during([trip()], [stay({ status })]); await shown({}, status); }
    during([trip()], [stay({ removed_at: new Date().toISOString() })]); await shown({}, "removed");
    during([trip()], [stay({ lat: null, lng: null })]); await shown({}, "a stay without a point");
    during([trip({ start_date: day(-9), end_date: day(-3) })], [stay()]); await shown({}, "a trip that is over");
    during([trip({ status: "cancelled" })], [stay()]); await shown({}, "a trip that was cancelled");
    during([trip({ start_date: day(20), end_date: day(25) })], [stay()]); await shown({}, "a trip in some weeks");
  });
  it("also on somebody else's trip: a stay the person may see, and only such a one", async () => {
    during([trip({ owner_id: CAT })], [stay({ creator_id: CAT, location_is_private: false })]);
    await hidden({}, "the crew's hotel");
    during([trip({ owner_id: CAT })], [stay({ creator_id: CAT })]);
    await shown({}, "a private stay of somebody else: a notice would tell where they sleep");
    during([trip({ owner_id: CAT })], [stay({ creator_id: CAT, location_is_private: false })]);
    world.tables.trip_members[0].status = "pending";
    await shown({}, "invited only");
  });
  it("switched off it does not act", async () => {
    during([trip()], [stay()]);
    save({ hotel_blur_enabled: false });
    await shown();
  });
  it("what cannot be read counts as near, and the author is told", async () => {
    for (const table of ["trips", "trip_members", "trip_plan_items"]) {
      during([trip()], [stay()]);
      world.unreadable.add(table);
      const { told, others, own } = await made();
      assert.deepEqual([told, others, own], ["near_stay_unknown", [TOWN, COUNTRY], ALL], table);
      world.unreadable.clear();
    }
  });
  it("a narrower word that the person chose holds, and there is nothing to add to it", async () => {
    during([trip()], [stay()]);
    for (const [over, word] of [[{ locationVisibility: "exact_hidden" }, "everyone"], [{}, "nobody"], [{ locationPrivacyMode: "hidden" }, "everyone"]] as const) {
      save({ pulse_visibility: word });
      const { told, others } = await made(over);
      assert.deepEqual([told, others], [undefined, []]);
    }
    for (const word of ["city_only", "neighborhood"]) {
      save({ pulse_visibility: word });
      const { told, others, id } = await made();
      assert.deepEqual([told, others], [undefined, [TOWN, COUNTRY]]);
      save({ pulse_visibility: "everyone" });
      assert.deepEqual(await reads(BEN, id), [TOWN, COUNTRY], `${word}: the hotel is not told later either`);
    }
  });
  it("a post that waits: neither when it goes out nor when its author lets it out early", async () => {
    during([trip()], [stay()]);
    const later = { locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 3_600_000).toISOString() };
    const wait = async (over: Row) => { const answer = await as(ANA, "POST", "/posts", { ...cafe, ...over }); assert.deepEqual([answer.status, answer.body.exactPlaceHidden], [201, "near_stay"]); await settled(); return answer.body.id as string; };
    const timed = await wait(later), left = await wait({ locationPrivacyMode: "delayed_until_exit" }), early = await wait(later);
    assert.deepEqual([timed, left].map((id) => post(id).post_status), ["pending_delay", "pending_location_exit"]);
    for (const id of [timed, left]) Object.assign(post(id), { post_status: "pending_delay", publish_eligible_at: new Date(Date.now() - 1000).toISOString() });
    assert.equal((await runDelayedPostPublisher({ client: world })).published, 2);
    assert.equal((await as(ANA, "PATCH", `/posts/${early}/location-privacy`, { locationPrivacyMode: "none" })).status, 200);
    for (const id of [timed, left, early]) assert.deepEqual(await reads(BEN, id), [TOWN, COUNTRY]);
  });
  it("a postcard, at once and with delayed posting", async () => {
    during([trip()], [stay()]);
    const card = { caption: "Coffee", locationName: VENUE, locationCity: TOWN, locationCountry: COUNTRY, locationLat: BESIDE, locationLng: AT.lng, deferPublication: true };
    for (const delayed of [false, true]) {
      await choose(world, { delayed_post_default: delayed }, ANA);
      const drafted = await as(ANA, "POST", "/postcards", card);
      assert.deepEqual([drafted.status, drafted.body.exactPlaceHidden], [201, "near_stay"]);
      const id = drafted.body.id as string;
      assert.equal((await as(ANA, "POST", `/postcards/${id}/publish`)).status, 200);
      assert.equal(post(id).post_status, delayed ? "pending_location_exit" : "published");
      if (delayed) { Object.assign(post(id), { post_status: "pending_delay", publish_eligible_at: new Date(Date.now() - 1000).toISOString() }); await runDelayedPostPublisher({ client: world }); }
      assert.deepEqual([await reads(BEN, id), await reads(ANA, id)], [[TOWN, COUNTRY], ALL]);
    }
  });
  it("an answer that was lost says it again", async () => {
    during([trip()], [stay()]);
    const again = { ...cafe, composerPublicationOperationId: "00000000-0000-4000-8000-0000000000ab" };
    const first = await as(ANA, "POST", "/posts", again); await settled();
    const second = await as(ANA, "POST", "/posts", again);
    assert.deepEqual([second.body.id, first.body.exactPlaceHidden, second.body.exactPlaceHidden], [first.body.id, "near_stay", "near_stay"]);
  });
});
