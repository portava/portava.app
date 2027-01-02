/**
 * A post follows the account of its author at every place that shows it.
 *
 * A private account's posts are for its followers, and nobody else sees the posts of an account that is closed. The post's
 * own page (GET /posts/:id) says so. This file sends one and the same public post through every other reader and holds
 * each answer against that page: a new reader of other people's posts belongs in PLACES.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/privateAccountPosts.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { Answer, ReadersWorld, Row, Routes } from "./helpers/readersWorld.js";

// A stand-in for the translator, in this process. Its address is read when the translation module loads, so the routes are imported below.
const translator = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const ask = JSON.parse(body);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url!.endsWith("detect") ? { language: "en", confidence: "high" }
      : { translatedText: `[es] ${ask.text}`, source: ask.source, target: ask.target, provider: "self-hosted", providerVersion: "stand-in-1", confidence: "high" }));
  });
});
await new Promise<void>((done) => translator.listen(0, "127.0.0.1", () => done()));
process.env.TRANSLATION_SELF_HOSTED_URL = `http://127.0.0.1:${(translator.address() as any).port}/`;
process.env.TRANSLATION_SELF_HOSTED_TOKEN = "x".repeat(40);

const { readersWorld, serveRoutes, person, idOf, at } = await import("./helpers/readersWorld.js");
const { _clearEventPostsCache } = await import("../lib/eventPostsDiscovery.js");

const ANNA = person(1), BEN = person(2), CARL = person(3), POST = idOf("b", 1), COMMENT = idOf("b", 2), TAG = idOf("e", 1), EVENT = idOf("d", 1);
const TEXT = "Moved to the blue house by the river";
const FLAGS = ["COMPASS_ENABLED", "COMPASS_FEED_ENABLED", "airport_mode_enabled", "airport_pulse_enabled"];
let w: ReadersWorld;
let routes: Routes;

before(async () => {
  routes = await serveRoutes(["posts", "hashtags", "discoverySearch", "contentTranslation", "compass", "airport", "engagement", "discovery"], ["wellKnownShare"]);
});
after(async () => { await routes.close(); await new Promise<void>((done) => translator.close(() => done())); });

function make(over: Row = {}, flags: string[] = FLAGS) {
  _clearEventPostsCache();
  w = readersWorld({ anna: ANNA, ben: BEN, carl: CARL }, flags);
  w.profile(BEN).preferred_language = "es";
  w.add("user_location_state", { user_id: BEN, city: "Da Nang", country: "Vietnam", source: "gps", permission_status: "granted", manual_city: null, manual_country: null, last_known_at: at(-0.2), lat: 16.05, lng: 108.2 });
  const post = {
    id: POST, author_id: ANNA, content: `${TEXT} #danang`, title: null, visibility: "public", status: "active", post_status: "published", deleted_at: null, created_at: at(-20), published_at: at(-20),
    publish_eligible_at: null, category: "event", location_verified: true, location_city: "Da Nang", location_country: "Vietnam", location_name: null, public_lat: null, public_lng: null, location_privacy_mode: "show_now",
    media_urls: [], media_count: 0, has_video: false, like_count: 3, comment_count: 0, original_language: "en", trip_id: null, canonical_place_id: null, ...over,
  };
  w.add("posts", post);
  w.add("hashtags", { id: TAG, slug: "danang", name: "danang", usage_count: 1, is_blocked: false, is_hidden_from_trending: false, created_at: at(-20) });
  w.add("hashtag_usage", { id: idOf("f", 1), hashtag_id: TAG, source_type: "post", source_id: POST, author_id: ANNA, city: "Da Nang", country: "Vietnam", created_at: at(-20) });
  w.add("posts_comments", { id: COMMENT, post_id: POST, user_id: CARL, body: "The yellow door is nice", original_language: "en", deleted_at: null, created_at: at(-1) });
  w.add("entity_likes", { id: idOf("f", 2), entity_type: "post_like", entity_id: POST, user_id: CARL, created_at: at(-1) });
  const event = {
    id: EVENT, title: "Harbour dinner", description: "", host_id: CARL, visibility: "public", state: "open", city: "Da Nang", country: "Vietnam", location_name: "Pier 4", location_lat: 16.05, location_lng: 108.2,
    starts_at: at(-0.5), ends_at: at(3), tags: [], created_at: at(-50), verified_only: false, trust_score_min: null, age_min: null, age_max: null, circle_id: null, trip_id: null,
  };
  w.add("events", event);
  w.add("post_event_links", { post_id: POST, event_id: EVENT, created_at: at(-1), posts: post, events: event });
}

const said = (r: Answer, part: unknown = r.body) => (part === null || part === undefined ? r.text : JSON.stringify(part)).includes("blue house");
/** Every place that shows this post, and whether it did. */
const PLACES: Record<string, () => Promise<boolean>> = {
  "the post's own page": async () => said(await routes.call("ben", `/api/posts/${POST}`)),
  "search": async () => { const r = await routes.call("ben", "/api/discovery/search?q=blue%20house&type=posts"); return said(r, r.body?.results ?? []); }, // the answer repeats the question
  "the page of a hashtag, newest": async () => said(await routes.call("ben", "/api/hashtags/danang/feed?tab=recent")),
  "the page of a hashtag, top": async () => said(await routes.call("ben", "/api/hashtags/danang/feed?tab=top")),
  "the translation": async () => said(await routes.call("ben", `/api/content/post/${POST}/translation?lang=es`)),
  "the translation of a comment": async () => (await routes.call("ben", `/api/content/comment/${COMMENT}/translation?lang=es`)).text.includes("yellow door"),
  "Compass": async () => said(await routes.call("ben", "/api/compass/feed")),
  "the town on Home": async () => {
    const r = await routes.call("ben", "/api/compass/frontload");
    return JSON.stringify([...(r.body?.tier0 ?? []), ...(r.body?.tier1 ?? []), ...(r.body?.tier2 ?? [])].find((x: any) => x.type === "city_pulse_preview") ?? null).includes("blue house");
  },
  "the airport": async () => said(await routes.call("ben", "/api/airport/pulse?city=Da%20Nang")),
  "posts from events": async () => said(await routes.call("ben", "/api/discovery/feed?lat=16.05&lng=108.2&includePlaces=0")),
  "who liked it": async () => (await routes.call("ben", `/api/engagement/likes?targetType=post_like&targetId=${POST}`)).status === 200,
};
const shown = async () => {
  const out: string[] = [];
  for (const [name, ask] of Object.entries(PLACES)) if (await ask()) out.push(name);
  return out;
};
const EVERYWHERE = Object.keys(PLACES);

describe("a post follows its author's account wherever it is shown", () => {
  it("everybody sees the post of a public account, and a follower the one of a private account", async () => {
    make();
    assert.deepEqual(await shown(), EVERYWHERE);
    make(); w.profile(ANNA).is_private = true; w.follow(BEN, ANNA);
    assert.deepEqual(await shown(), EVERYWHERE);
  });
  it("nobody else sees the post of a private account", async () => {
    make(); w.profile(ANNA).is_private = true;
    assert.deepEqual(await shown(), []);
  });
  it("nobody sees the post of an account that is closed or banned, followers neither", async () => {
    make(); w.profile(ANNA).account_status = "deactivated"; w.follow(BEN, ANNA);
    assert.deepEqual(await shown(), []);
    make(); w.profile(ANNA).user_account_states = [{ state: "banned", expires_at: null }]; w.follow(BEN, ANNA);
    assert.deepEqual(await shown(), []);
  });
  it("a comment of a banned person is not translated under a post that is open", async () => {
    make(); w.profile(CARL).user_account_states = [{ state: "banned", expires_at: null }];
    assert.equal(await PLACES["the translation of a comment"]!(), false);
  });
  it("a private account that cannot be told from a public one shows nothing", async () => {
    make(); w.profile(ANNA).is_private = true; w.follow(BEN, ANNA);
    w.readErrors.user_follows = { code: "XX000", message: "no answer" };
    assert.deepEqual(await shown(), []);
    for (const path of ["/api/hashtags/danang/feed?tab=recent", "/api/airport/pulse?city=Da%20Nang"]) assert.equal((await routes.call("ben", path)).status, 503, path);
  });
  it("the author keeps seeing their own", async () => {
    make(); w.profile(ANNA).is_private = true;
    assert.ok(said(await routes.call("anna", "/api/hashtags/danang/feed?tab=recent")));
    assert.ok(said(await routes.call("anna", "/api/compass/feed")));
  });
});

describe("the web page of a post, which anybody can open", () => {
  const page = async () => said(await routes.call(null, `/posts/${POST}`), null);
  it("tells the post of a public account only", async () => {
    make(); assert.equal(await page(), true);
    make(); w.profile(ANNA).is_private = true; assert.equal(await page(), false, "private");
    make(); w.profile(ANNA).account_status = "deactivated"; assert.equal(await page(), false, "deactivated");
    make(); w.profile(ANNA).user_account_states = [{ state: "banned", expires_at: null }]; assert.equal(await page(), false, "banned");
    make(); w.readErrors.profiles = { code: "XX000", message: "no answer" }; assert.equal(await page(), false, "unread");
  });
});

describe("the emergency list of Compass", () => {
  const EMERGENCY = [...FLAGS, "COMPASS_FALLBACK_MODE_ENABLED"];
  const listed = async () => { const r = await routes.call("ben", "/api/compass/feed"); assert.equal(r.status, 200); assert.equal(r.body.fallback, true); return said(r); };
  it("shows the posts that everybody may read", async () => {
    make({}, EMERGENCY); assert.equal(await listed(), true);
    make({ category: "food" }, EMERGENCY); assert.equal(await listed(), true, "a popular post");
  });
  it("shows no post that is meant for few, deleted or taken down", async () => {
    for (const over of [{ visibility: "followers_only" }, { visibility: "private" }, { visibility: "trip_only", trip_id: idOf("c", 1) }, { status: "deleted", deleted_at: at(-1) }, { status: "hidden" }]) {
      make(over, EMERGENCY); assert.equal(await listed(), false, JSON.stringify(over));
    }
  });
  it("and follows the account of the author", async () => {
    for (const category of ["event", "food"]) {
      make({ category }, EMERGENCY); w.profile(ANNA).is_private = true; assert.equal(await listed(), false, category);
      make({ category }, EMERGENCY); w.profile(ANNA).account_status = "deactivated"; assert.equal(await listed(), false, category);
    }
  });
});
