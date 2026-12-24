/**
 * "Use delayed posting by default": saved through the page's own store, posted
 * through the publishing route, and looked at by a second person.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { runDelayedPostPublisher } from "../lib/delayedPostPublisher.js";
import { saveCompassPreferences } from "../compass/CompassPreferencesStore.js";
import postsRouter from "../routes/posts.js";
import postcardsRouter from "../routes/postcards.js";
import passportRouter from "../routes/passport.js";
import locationRouter from "../routes/location.js";
import highlightsRouter from "../routes/highlights.js";
import storiesRouter from "../routes/stories.js";
import hiddenGemsRouter from "../routes/hiddenGems.js";
import { makeChoicesDb, type ChoicesDb } from "./helpers/choicesDb.js";

const ANA = "a0000000-0000-4000-8000-000000000001", BEN = "b0000000-0000-4000-8000-000000000002";
const person = (id: string, handle: string) => ({
  id, handle, username: handle, name: handle, account_status: "active", user_account_states: [], is_private: false, passport_visibility: "public",
});

let world: ChoicesDb, base = "", server: http.Server, ids = 0;

function fresh() {
  world = makeChoicesDb({
    profiles: [person(ANA, "ana"), person(BEN, "ben")], posts: [], compass_user_preferences: [], highlights: [], stories: [],
    feature_flags: ["stories_enabled", "hidden_gems_enabled", "hidden_gem_verification_enabled", "hidden_gems_pulse_enabled"].map((flag) => ({ flag, enabled: true })),
  });
  const from = world.from.bind(world);
  // What the database fills in itself.
  world.from = (table: string) => {
    const b = from(table), insert = b.insert;
    b.insert = (sent: any) => insert([sent].flat().map((row: any) => ({
      id: `c0000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`, created_at: new Date().toISOString(), deleted_at: null,
      ...(table === "posts" ? { status: "active", location_privacy_mode: "none", post_status: "published", exited_geofence_at: null, publish_after_exit: false } : {}), ...row,
    })));
    return b;
  };
  Object.assign(world, {
    auth: { getUser: async (token: string) => ({ data: { user: { id: token === "ana" ? ANA : BEN } }, error: null }) },
    rpc: async (name: string, args: any) => {
      if (name !== "publish_postcard_draft") return { data: null, error: { message: "no such function", code: "PGRST202" } };
      // As migration 4028: public at once, with the audience that was asked for.
      const post = world.tables.posts!.find((p) => p.id === args.p_post)!;
      if (post.postcard_draft_state === "published") return { data: { ok: true, repeated: true }, error: null };
      Object.assign(post, { postcard_draft_state: "published", visibility: post.postcard_requested_visibility, postcard_requested_visibility: null, post_status: "published", published_at: new Date().toISOString() });
      return { data: { ok: true, repeated: false }, error: null };
    },
  });
  _setTestClient(world, true);
}

const as = async (who: "ana" | "ben", method: string, path: string, body?: object) => {
  const res = await fetch(`${base}/api${path}`, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", connection: "close" }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json().catch(() => null) as any };
};
const setting = (on: boolean) => saveCompassPreferences(world as any, ANA, { delayed_post_default: on });
const hotel = { content: "Checked in", locationName: "Grand Hotel Lisboa", venueName: "Grand Hotel Lisboa", locationCity: "Lisbon", locationCountry: "Portugal", locationLat: 38.71, locationLng: -9.14, locationSource: "gps" };
const cafe = { ...hotel, content: "Coffee", locationName: "Blue Cup", venueName: "Blue Cup" };
const publish = async (body: object) => {
  const made = await as("ana", "POST", "/posts", body);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return made.body.id as string;
};
const benSees = async (id: string) => (await as("ben", "GET", `/posts/${id}`)).status === 200;
const anaLeaves = async (postId: string) => {
  assert.equal((await as("ana", "POST", "/location/exit-geofence", { postId, lat: 38.8, lng: -9.3 })).status, 200);
  for (const post of world.tables.posts!) if (post.publish_eligible_at) post.publish_eligible_at = new Date(Date.now() - 1000).toISOString();
  await runDelayedPostPublisher({ client: world });
};

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, info() {}, warn() {} }; next(); });
  for (const router of [postsRouter, postcardsRouter, passportRouter, locationRouter, highlightsRouter, storiesRouter, hiddenGemsRouter]) app.use("/api", router);
  server = http.createServer(app);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(fresh);

describe("a post", () => {
  it("waits until its author has left, and never names the hotel", async () => {
    await setting(true);
    const id = await publish(hotel);
    assert.equal(await benSees(id), false);
    await anaLeaves(id);
    const seen = await as("ben", "GET", `/posts/${id}`);
    assert.equal(seen.status, 200);
    const post = seen.body.post ?? seen.body;
    assert.deepEqual([post.location_name, post.public_location_label, post.public_lat ?? null], [null, "Lisbon, Portugal", null]);
  });

  it("switched off again, it goes out as it did before", async () => {
    await setting(true);
    await setting(false);
    assert.equal(await benSees(await publish(hotel)), true); // a hotel: at once, with the city only
    assert.equal(await benSees(await publish(cafe)), false); // an exact place always waited
  });

  it("never chosen is the same as off", async () => {
    assert.equal(await benSees(await publish(hotel)), true);
    assert.equal(await benSees(await publish({ ...cafe, locationPrivacyMode: "none" })), true);
  });

  it("waits when the setting cannot be read", async () => {
    world.unreadable.add("compass_user_preferences");
    assert.equal(await benSees(await publish(hotel)), false);
  });

  it("a place that came without its source waits as well", async () => {
    await setting(true);
    const { locationSource: _, ...unnamed } = cafe;
    assert.equal(await benSees(await publish(unnamed)), false);
  });

  it("the starting value of an older app is not a choice; a tap on now is", async () => {
    await setting(true);
    assert.equal(await benSees(await publish({ ...cafe, locationPrivacyMode: "none" })), false);
    assert.equal(await benSees(await publish({ ...cafe, locationPrivacyMode: "none", showPlaceNow: true })), true);
    assert.equal(await benSees(await publish({ ...cafe, locationPrivacyMode: "city_only" })), true);
  });

  it("without a place there is nothing to wait for", async () => {
    await setting(true);
    assert.equal(await benSees(await publish({ content: "Hello" })), true);
  });
});

it("the post that Rumazi writes at a hidden gem waits as well", async () => {
  const GEM = "e0000000-0000-4000-8000-000000000001";
  for (const on of [true, false]) {
    fresh();
    await setting(on);
    world.tables.hidden_gems = [{ id: GEM, name: "Quiet cove", city: "Lisbon", country: "Portugal", latitude: 38.71, longitude: -9.14, status: "active", visibility: "public", submitted_by: BEN, sensitivity_level: "public" }];
    const visit = await as("ana", "POST", `/hidden-gems/${GEM}/verify-visit`, { latitude: 38.71, longitude: -9.14, accuracyM: 5 });
    assert.equal(visit.body.ok, true, JSON.stringify(visit.body));
    for (let i = 0; i < 50 && world.tables.posts!.length === 0; i++) await new Promise((done) => setTimeout(done, 10));
    assert.equal(await benSees(world.tables.posts![0]!.id), !on);
  }
});

describe("a postcard", () => {
  const draft = async () => {
    const id = `d0000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`;
    world.tables.posts!.push({
      id, author_id: ANA, content: "Sunset", status: "active", deleted_at: null, visibility: "private", post_status: "draft", postcard_draft_state: "draft",
      postcard_requested_visibility: "public", location_privacy_mode: "none", publish_after_exit: false, exited_geofence_at: null, trip_id: null, add_to_passport: true,
      location_name: "Blue Cup", location_city: "Lisbon", location_country: "Portugal", location_lat: 38.71, location_lng: -9.14, media_urls: [], created_at: new Date().toISOString(),
    });
    (world.tables.post_media ??= []).push({ id, post_id: id, user_id: ANA, processing_status: "ready", moderation_status: "approved", public_url: `post-media/${ANA}/1.jpg`, media_type: "image", sort_order: 0 });
    return id;
  };
  const inPassport = async () => (await as("ben", "GET", "/users/ana/passport/postcards")).body.postcards.length as number;

  it("waits, in the feed and in the passport, and comes out afterwards", async () => {
    await setting(true);
    const id = await draft();
    assert.equal((await as("ana", "POST", `/postcards/${id}/publish`)).status, 200);
    assert.equal(world.tables.passport_postcards!.length, 1);
    assert.equal(await benSees(id), false);
    assert.equal(await inPassport(), 0);
    await anaLeaves(id);
    assert.equal(await benSees(id), true);
    assert.equal(await inPassport(), 1);
    // The app may ask again after a lost answer: a postcard that is out stays out.
    assert.equal((await as("ana", "POST", `/postcards/${id}/publish`)).status, 200);
    assert.equal(await benSees(id), true);
  });

  it("goes out at once when the setting is off", async () => {
    const id = await draft();
    await as("ana", "POST", `/postcards/${id}/publish`);
    assert.equal(await benSees(id), true);
    assert.equal(await inPassport(), 1);
  });

  it("a publication that broke off is seen by nobody, and the next try finishes it", async () => {
    await setting(true);
    const id = await draft();
    const from = world.from;
    world.from = (table: string) => {
      const b = from(table), update = b.update;
      b.update = (patch: any) => (patch.post_status === "pending_location_exit" ? { eq: () => b.update(patch), then: (done: any) => done({ data: null, error: { message: "gone" } }) } : update(patch));
      return b;
    };
    assert.equal((await as("ana", "POST", `/postcards/${id}/publish`)).status, 503);
    assert.equal(await benSees(id), false);
    world.from = from;
    assert.equal((await as("ana", "POST", `/postcards/${id}/publish`)).status, 200);
    const post = world.tables.posts!.find((p) => p.id === id)!;
    assert.deepEqual([post.visibility, post.post_status], ["public", "pending_location_exit"]);
  });
});

describe("what cannot wait goes out without its place", () => {
  const highlight = { mediaUrl: `post-media/${ANA}/1.jpg`, mediaType: "image/jpeg", caption: "Sunset", locationName: "Blue Cup", locationCity: "Lisbon", locationCountry: "Portugal" };
  const places = () => world.tables.highlights!.map((h) => [h.location_name, h.location_city, h.location_country]);

  it("a Highlight", async () => {
    await setting(true);
    const made = await as("ana", "POST", "/highlights", highlight);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.doesNotMatch(JSON.stringify((await as("ben", "GET", "/highlights/feed")).body), /Blue Cup|Lisbon/);
    await as("ana", "POST", "/highlights", { ...highlight, showPlaceNow: true });
    await setting(false);
    await as("ana", "POST", "/highlights", highlight);
    world.unreadable.add("compass_user_preferences");
    await as("ana", "POST", "/highlights", highlight);
    const all = ["Blue Cup", "Lisbon", "Portugal"], none = [null, null, null];
    assert.deepEqual(places(), [none, all, all, none]);
  });

  it("a story", async () => {
    const story = { mediaUrl: `post-media/${ANA}/1.jpg`, mediaType: "image/jpeg", placeId: "place-1" };
    for (const on of [true, false]) { await setting(on); assert.equal((await as("ana", "POST", "/stories", story)).status, 201); }
    assert.deepEqual(world.tables.stories!.map((s) => s.place_id), [null, "place-1"]);
  });
});
