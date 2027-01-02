/**
 * What hangs on a post opens for the people the post itself opens for.
 *
 * The answers under a comment, a like, a comment, a stamp, a reaction, a save, the names of who
 * liked it, its translation and the comments of the media viewer each asked only a part of the
 * question of GET /posts/:postId. Somebody the author had blocked read the answers under a
 * comment, a stranger wrote under the post of a private account, and a follower read what was
 * said under a private post.
 *
 * Every case asks the post's own page first and holds each door against that answer.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/postDoorsAskAsThePost.test.ts
 */
import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { SelfHostedTranslationProvider } from "../lib/selfHostedTranslation.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";
import postsRouter from "../routes/posts.js";
import mediaFeedRouter from "../routes/mediaFeed.js";
import mediaActionsRouter from "../routes/mediaActions.js";
import contentStampsRouter from "../routes/contentStamps.js";
import engagementRouter from "../routes/engagement.js";
import translationRouter from "../routes/contentTranslation.js";
import { buildCompassMediaContext } from "../compass/CompassMediaContext.js";
import { resolveViewer } from "../services/media/MediaProjectionService.js";

mock.method(SelfHostedTranslationProvider.prototype, "translateText", async (text: string) => ({ translatedText: `[en] ${text}`, provider: "self-hosted", providerVersion: "fixture-1" }));

type Row = Record<string, any>;
const id = (kind: string, n: number) => `ab000000-0000-4000-${kind}-00000000000${n}`;
const PEOPLE = { author: id("a000", 1), follower: id("a000", 2), stranger: id("a000", 3), blocked: id("a000", 4), crew: id("a000", 5), left: id("a000", 6) };
type Who = keyof typeof PEOPLE;
const POST = id("b000", 1), TRIP = id("c000", 1), ROOT = id("d000", 1), ANSWER = id("d000", 2);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const WORDS = "habitacion doce, puerta abierta";

let w: OwnedFilesWorld, server: http.Server, base = "";
const person = (who: Who, more: Row = {}): Row => ({ id: PEOPLE[who], handle: who, username: who, name: who, account_status: "active", role: "user", is_admin: false, is_private: false, user_account_states: [], preferred_language: "en", avatar_url: null, verified: false, ...more });

function world(post: Row = {}, author: Row = {}): void {
  _resetRateLimit();
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  _setTestClient(w.client, true);
  for (const who of Object.keys(PEOPLE) as Who[]) w.tokens[who] = PEOPLE[who];
  const t = w.tables as Record<string, Row[]>;
  for (const name of ["blocks", "post_reactions", "post_saves", "comment_likes", "content_stamps", "content_translations", "content_tags", "hashtag_usages", "hashtag_usage", "hashtags", "notifications", "feature_flags", "hidden_gems", "post_entity_mentions", "user_restrictions", "friend_requests", "media_comments", "media_stamp_reactions", "media_saves", "user_privacy_settings", "outcome_signals", "post_media"]) t[name] = [];
  t.feature_flags = ["MEDIA_COMMENTS_ENABLED", "MEDIA_SAVES_ENABLED", "MEDIA_LIKES_ENABLED"].map((flag) => ({ flag, enabled: true }));
  t.profiles = [person("author", { preferred_language: "es", ...author }), ...(Object.keys(PEOPLE) as Who[]).slice(1).map((who) => person(who))];
  t.user_account_states = ((author.user_account_states ?? []) as Row[]).map((state) => ({ user_id: PEOPLE.author, ...state }));
  t.user_follows = [{ follower_id: PEOPLE.follower, following_id: PEOPLE.author }];
  t.blocks = [{ id: "b", blocker_id: PEOPLE.author, blocked_id: PEOPLE.blocked }];
  t.trips = [{ id: TRIP, owner_id: PEOPLE.crew, title: "Trip", status: "upcoming", visibility: "private" }];
  t.trip_members = [{ trip_id: TRIP, user_id: PEOPLE.crew, role: "owner", status: "accepted" }];
  t.posts = [{ id: POST, author_id: PEOPLE.author, content: "vivo en la calle Mayor", original_language: "es", visibility: "public", status: "active", post_status: "published", trip_id: null, location_privacy_mode: "none", comments_setting: "everyone", sharing_disabled: false, reposting_disabled: false, media_urls: [], media_count: 0, created_at: ago(1440), deleted_at: null, profiles: t.profiles[0], post_media: [], ...post }];
  t.posts_comments = [
    { id: ROOT, post_id: POST, user_id: PEOPLE.follower, body: "donde estas", original_language: "es", parent_comment_id: null, deleted_at: null, created_at: ago(60) },
    { id: ANSWER, post_id: POST, user_id: PEOPLE.author, body: WORDS, original_language: "es", parent_comment_id: ROOT, deleted_at: null, created_at: ago(50) },
  ];
}

const ask = async (who: Who, method: string, path: string, body?: unknown) => {
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, text };
};

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} }; next(); });
  for (const router of [postsRouter, mediaFeedRouter, mediaActionsRouter, contentStampsRouter, engagementRouter, translationRouter]) app.use(router);
  await new Promise<void>((ready) => { server = app.listen(0, "127.0.0.1", () => ready()); });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(() => { _clearTestClient(); server.close(); });

/** Reading what is there. The author of a post keeps all of these, whoever else may open it. */
const READS: Record<string, (who: Who) => Promise<{ status: number; text: string }>> = {
  "the comments": (who) => ask(who, "GET", `/posts/${POST}/comments`),
  "the answers under a comment": (who) => ask(who, "GET", `/posts/${POST}/comments/${ROOT}/replies`),
  "the reactions": (who) => ask(who, "GET", `/posts/${POST}/reactions`),
  "the comments in the media viewer": (who) => ask(who, "GET", `/media/${POST}/comments`),
  "the translation of the post": (who) => ask(who, "GET", `/content/post/${POST}/translation?lang=en`),
  "the translation of an answer": (who) => ask(who, "GET", `/content/comment/${ANSWER}/translation?lang=en`),
};
/** Doing something there. */
const WRITES: Record<string, (who: Who) => Promise<{ status: number; text: string }>> = {
  "a like": (who) => ask(who, "POST", `/posts/${POST}/like`),
  "a comment": (who) => ask(who, "POST", `/posts/${POST}/comments`, { body: "hello from me" }),
  "an answer": (who) => ask(who, "POST", `/posts/${POST}/comments/${ROOT}/replies`, { body: "me too" }),
  "a like for a comment": (who) => ask(who, "POST", `/posts/${POST}/comments/${ROOT}/like`),
  "a reaction": (who) => ask(who, "POST", `/posts/${POST}/reactions`, { emoji: "🔥" }),
  "a save": (who) => ask(who, "POST", `/posts/${POST}/save`),
  "a stamp": (who) => ask(who, "POST", `/stamps`, { entityType: "post", entityId: POST }),
  "a stamp in the media viewer": (who) => ask(who, "POST", `/stamps`, { entityType: "media", entityId: POST }),
  "a save in the media viewer": (who) => ask(who, "POST", `/media/${POST}/save`),
};
const CASES: Array<[string, Row, Row, Who[]]> = [
  ["a public post", {}, {}, ["follower", "stranger"]],
  ["a public post of a private account", {}, { is_private: true }, ["follower"]],
  ["a public post of a deactivated account", {}, { account_status: "deactivated" }, []],
  ["a public post of a suspended account", {}, { user_account_states: [{ state: "suspended", expires_at: null }] }, []],
  ["a post for followers only", { visibility: "followers_only" }, {}, ["follower"]],
  ["a private post", { visibility: "private" }, {}, []],
  ["a post for a trip's crew", { visibility: "trip_only", trip_id: TRIP }, {}, ["crew"]],
  ["a post that is not out yet", { post_status: "pending_location_exit" }, {}, []],
];
const OTHERS: Who[] = ["follower", "stranger", "blocked", "crew"];

for (const [what, post, author, open] of CASES) {
  describe(what, () => {
    for (const who of OTHERS) {
      const may = open.includes(who) || (what === "a public post" && who === "crew");
      it(`${may ? "opens" : "stays closed"} for the ${who}, by its page and by every door beside it`, async () => {
        world(post, author);
        assert.equal((await ask(who, "GET", `/posts/${POST}`)).status, may ? 200 : 404, "the page");
        const wrong: string[] = [];
        for (const [door, go] of Object.entries({ ...READS, ...WRITES })) {
          world(post, author);
          const { status, text } = await go(who);
          if ((status < 300) !== may) wrong.push(`${door}: ${status}`);
          if (!may && text.includes(WORDS)) wrong.push(`${door}: tells the words`);
        }
        if (!may) {
          world(post, author);
          w.tables.content_stamps!.push({ id: "s", user_id: PEOPLE.follower, entity_type: "post", entity_id: POST, created_at: ago(5) });
          const { status } = await ask(who, "GET", `/engagement/likes?targetType=post_like&targetId=${POST}`);
          if (status < 300) wrong.push(`who liked it: ${status}`);
        }
        assert.deepEqual(wrong, []);
      });
    }
  });
}

describe("the page of its picture in Media", () => {
  const picture = { post_media: [{ id: id("e000", 1), post_id: POST, media_type: "image", public_url: "https://x.test/p.jpg", thumbnail_url: null, processing_status: "ready", moderation_status: "approved", sort_order: 0, deleted_at: null }] };
  for (const [what, post, author, open] of CASES) {
    for (const who of OTHERS) {
      const may = open.includes(who) || (what === "a public post" && who === "crew");
      it(`${what} ${may ? "opens" : "stays closed"} for the ${who}`, async () => {
        world({ ...post, ...picture }, author);
        assert.equal((await ask(who, "GET", `/media/${POST}`)).status, may ? 200 : 404);
      });
    }
  }
  for (const who of [...OTHERS, "left", "author"] as Who[]) {
    const may = who === "crew" || who === "author";
    it(`what can be done with it ${may ? "opens" : "stays closed"} for the ${who} of a post for a trip's crew, as the picture does`, async () => {
      world({ visibility: "trip_only", trip_id: TRIP, ...picture });
      w.tables.trip_members!.push({ trip_id: TRIP, user_id: PEOPLE.left, role: "member", status: "left" });
      assert.deepEqual([(await ask(who, "GET", `/media/${POST}`)).status, (await ask(who, "GET", `/media/${POST}/actions`)).status], may ? [200, 200] : [404, 404]);
    });
  }
  const PICTURE = async (who: Who) => (await ask(who, "GET", `/media/${POST}`)).status;
  /** What can be done with a picture, the wish kept on it, and what Compass is told of it. */
  const BESIDE: Record<string, (who: Who) => Promise<number>> = {
    "the actions": async (who) => (await ask(who, "GET", `/media/${POST}/actions`)).status,
    "a wish": async (who) => (await ask(who, "POST", `/media/${POST}/intent`, {})).status,
    "Compass": async (who) => (await buildCompassMediaContext(w.client, await resolveViewer(w.client, PEOPLE[who], { needFollows: true }), POST, Date.now())) ? 200 : 404,
  };
  const forTheTrip = { visibility: "trip_only", trip_id: TRIP }, inForce = (state: string) => ({ user_account_states: [{ state, expires_at: null }] });
  const restricted: typeof CASES = [
    ["a public post of a banned account", {}, inForce("banned"), []],
    ["a trip post of a suspended account", forTheTrip, inForce("suspended"), []],
    ["a trip post of a banned account", forTheTrip, inForce("banned"), []],
    ["a trip post of an account whose suspension is over", forTheTrip, { user_account_states: [{ state: "suspended", expires_at: ago(5) }] }, ["crew"]],
  ];
  for (const [what, post, author, open] of [...CASES, ...restricted]) {
    for (const who of OTHERS) {
      const may = open.includes(who) || (what === "a public post" && who === "crew");
      it(`${what}: its actions, a wish and Compass ${may ? "open" : "stay closed"} for the ${who}, as the picture does`, async () => {
        const got: Record<string, number> = {}, wanted: Record<string, number> = {};
        for (const [door, go] of Object.entries({ "the picture": PICTURE, ...BESIDE })) {
          world({ ...post, ...picture }, author);
          got[door] = await go(who); wanted[door] = may ? 200 : 404;
        }
        assert.deepEqual(got, wanted);
      });
    }
  }
  for (const [what, post, who] of [["public", {}, "stranger"], ["trip", forTheTrip, "crew"]] as Array<[string, Row, Who]>) {
    it(`a ${what} post of an account that cannot be read: no door opens, and none says that it is not there`, async () => {
      const got: Record<string, number> = {};
      for (const [door, go] of Object.entries({ "the picture": PICTURE, ...BESIDE })) {
        world({ ...post, ...picture }, { user_account_states: null });
        got[door] = await go(who).catch((err) => err.status);
      }
      assert.deepEqual(got, { "the picture": 503, "the actions": 503, "a wish": 503, "Compass": 503 });
    });
  }
  for (const post of [{ visibility: "public" }, { visibility: "followers_only" }, { visibility: "private" }, { visibility: "trip_only", trip_id: TRIP }]) {
    it(`a ${post.visibility} post opens for its author`, async () => {
      world({ ...post, ...picture });
      assert.deepEqual([(await ask("author", "GET", `/posts/${POST}`)).status, (await ask("author", "GET", `/media/${POST}`)).status], [200, 200]);
    });
    it(`a ${post.visibility} post opens for its author also while nobody's trips can be read`, async () => {
      world({ post_reference_id: null, ...post, ...picture });
      w.tables.feature_flags!.push({ flag: "roam_v2_for_you_enabled", enabled: true }); // the trips come from roam_viewer_trips now, which this database does not answer
      assert.equal((await ask("author", "GET", `/media/${POST}`)).status, 200);
      if (post.visibility === "trip_only") assert.ok((await ask("crew", "GET", `/media/${POST}`)).status >= 500, "control: for the crew the trips decide, and unread is not open");
    });
  }
});

describe("nobody is told of a comment that was refused", () => {
  it("a stranger under the post of a private account", async () => {
    world({}, { is_private: true });
    await ask("stranger", "POST", `/posts/${POST}/comments`, { body: "hello from me" });
    await new Promise((go) => setTimeout(go, 60));
    assert.equal(w.tables.posts_comments!.length, 2);
    assert.equal(w.tables.notifications!.length, 0);
  });
});

describe("the author of a post", () => {
  for (const [what, post] of [["a private post", { visibility: "private" }], ["a post for the crew of a trip they have left", { visibility: "trip_only", trip_id: TRIP }]] as const) {
    it(`reads everything that is under ${what}`, async () => {
      const wrong: string[] = [];
      for (const [door, go] of Object.entries(READS)) {
        world(post);
        const { status } = await go("author");
        if (status !== 200) wrong.push(`${door}: ${status}`);
      }
      assert.deepEqual(wrong, []);
    });
    it(`writes nothing under ${what}`, async () => {
      const wrong: string[] = [];
      for (const door of ["a comment", "an answer", "a reaction", "a stamp"]) {
        world(post);
        const { status } = await WRITES[door]!("author");
        if (status !== 403) wrong.push(`${door}: ${status}`);
      }
      assert.deepEqual(wrong, []);
    });
  }
});

describe("what decides it cannot be read", () => {
  for (const table of ["blocks", "user_follows"]) {
    it(`${table}: no door opens`, async () => {
      const wrong: string[] = [];
      for (const [door, go] of Object.entries({ ...READS, ...WRITES })) {
        world({ visibility: "followers_only" });
        w.readErrors[table] = { code: "57014", message: "statement timeout" };
        const { status } = await go("follower");
        if (status < 300) wrong.push(`${door}: ${status}`);
      }
      assert.deepEqual(wrong, []);
    });
  }
});

describe("something of one's own can still be taken back", () => {
  it("a stamp, a save and a reaction, from a post that has closed since", async () => {
    world({}, { is_private: true });
    w.tables.content_stamps!.push({ id: "s", user_id: PEOPLE.stranger, entity_type: "post", entity_id: POST, created_at: ago(5) });
    for (const path of [`/posts/${POST}/like`, `/posts/${POST}/save`, `/posts/${POST}/reactions`, `/stamps/post/${POST}`]) {
      const { status } = await ask("stranger", "DELETE", path);
      assert.ok(status < 300, `${path}: ${status}`);
    }
  });
  const closed: Record<string, [Who, Row, Row]> = {
    "for followers only, and they follow no longer": ["stranger", { visibility: "followers_only" }, {}],
    "private now": ["follower", { visibility: "private" }, {}],
    "of a suspended account": ["follower", {}, { user_account_states: [{ state: "suspended", expires_at: null }] }],
    "of somebody who blocked them": ["blocked", {}, {}],
    "deleted": ["follower", { status: "deleted", deleted_at: ago(1) }, {}],
  };
  for (const [what, [who, post, author]] of Object.entries(closed)) {
    it(`a save and a like made in the media viewer, of a post that is ${what}; nothing else goes and nothing is told`, async () => {
      world(post, author);
      const mine = PEOPLE[who], other = PEOPLE.crew, list = id("f000", 1);
      w.tables.post_saves = [mine, other].map((user_id) => ({ user_id, post_id: POST }));
      w.tables.content_stamps = [mine, other].map((user_id, n) => ({ id: `s${n}`, user_id, entity_type: "media", entity_id: POST, created_at: ago(5) }));
      w.tables.collections = [{ id: list, owner_id: mine }];
      w.tables.collection_items = [{ id: "i", collection_id: list, entity_type: "post", entity_id: POST }];
      const save = await ask(who, "DELETE", `/media/${POST}/save`), like = await ask(who, "DELETE", `/media/${POST}/like`);
      assert.deepEqual([save.status, like.status], [200, 200]);
      assert.deepEqual([w.tables.post_saves, w.tables.content_stamps].map((rows) => rows!.map((row) => row.user_id)), [[other], [other]]);
      assert.equal(w.tables.collection_items!.length, 0);
      assert.deepEqual([JSON.parse(save.text), JSON.parse(like.text)], [{ saved: false, mediaId: POST }, { ok: true }]);
    });
  }
  it("a save of a hidden gem that is no longer shown", async () => {
    world();
    const GEM = id("f000", 2);
    w.tables.hidden_gems = [{ id: GEM, submitted_by: PEOPLE.author, status: "archived", visibility: "public", moderation_status: "approved" }];
    w.tables.hidden_gem_saves = [PEOPLE.follower, PEOPLE.crew].map((user_id) => ({ user_id, gem_id: GEM }));
    assert.equal((await ask("follower", "DELETE", `/media/${GEM}/save`)).status, 200);
    assert.deepEqual(w.tables.hidden_gem_saves!.map((row) => row.user_id), [PEOPLE.crew]);
  });
  it("control: what decides it cannot be read, and nothing is removed", async () => {
    world({ visibility: "followers_only" });
    w.tables.post_saves = [{ user_id: PEOPLE.follower, post_id: POST }];
    w.readErrors.user_follows = { code: "57014", message: "statement timeout" };
    assert.equal((await ask("follower", "DELETE", `/media/${POST}/save`)).status, 503);
    assert.equal(w.tables.post_saves!.length, 1);
  });
});

describe("the page of a trip post in Media when the trips of the reader cannot be read", () => {
  it("answers the crew that it could not be checked, which can be tried again, and never an internal error", async () => {
    world({ visibility: "trip_only", trip_id: TRIP, post_reference_id: null, post_media: [{ id: id("e000", 1), post_id: POST, media_type: "image", public_url: "https://x.test/p.jpg", thumbnail_url: null, processing_status: "ready", moderation_status: "approved", sort_order: 0, deleted_at: null }] });
    const rpc = w.client.rpc.bind(w.client);
    let trips: { data: unknown; error: unknown } = { data: [TRIP], error: null };
    (w.client as any).rpc = (name: string, ...rest: any[]) => name === "roam_viewer_trips" ? Promise.resolve(trips) : (rpc as any)(name, ...rest);
    w.tables.feature_flags!.push({ flag: "roam_v2_for_you_enabled", enabled: true });
    const open = await ask("crew", "GET", `/media/${POST}`);
    assert.equal(open.status, 200, `control: ${open.text}`);
    trips = { data: null, error: { code: "57014", message: "statement timeout" } };
    const { status, text } = await ask("crew", "GET", `/media/${POST}`);
    assert.equal(status, 503);
    assert.equal(JSON.parse(text).error, "degraded_unavailable");
  });
});
