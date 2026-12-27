/**
 * What is decided about the place of a post at the moment it is made, through the
 * real routes, and what somebody else then reads of it:
 *
 *   A PAUSE of sharing (or sharing that is off) hides the place while it lasts.
 *   Afterwards the post shows what the composer said.
 *   A WORD that the person chose, for this post or for "Pulse posts", stays with it.
 *   SETTINGS THAT CANNOT BE READ: nothing is posted, and the app can try again.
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
    for (const [word, told] of [["nobody", []], ["exact_hidden", []], ["city_only", [TOWN, COUNTRY]], ["venue_tagged", ALL]] as const) {
      save({ pulse_visibility: word });
      const id = await send();
      save({ pulse_visibility: "venue_tagged" });
      assert.deepEqual([await reads(BEN, id), await reads(ANA, id)], [told, ALL], word);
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
