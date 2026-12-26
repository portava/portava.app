/**
 * Whoever opens a story or a memory can open its photo or video, and nobody
 * else can.
 *
 * The lists, the page and the file check are asked the same question for every
 * audience a story and a memory can have and every person who could ask, over
 * the real routes. The file check used to answer with a rule of its own: a
 * story for friends, the circle or chosen people opened with an empty picture,
 * and so did every memory somebody shared.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/storyMemoryFileAudience.test.ts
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
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const person = (n: number) => `a8000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const OWNER = person(1);
/** Everybody who could ask, by what they are to the owner. All but the stranger follow the owner. */
const PEOPLE = {
  owner: OWNER,
  stranger: person(2),
  follower: person(3),
  friend: person(4), // the owner follows them back
  closeFriend: person(5),
  inCircle: person(6),
  onTrip: person(7),
  invitedToTrip: person(8),
  leftTrip: person(9),
  onlyTheTripsRecord: person(10), // given back the record of the ended trip, and no more
  blockedByOwner: person(11),
  blockedTheOwner: person(12),
} as const;
type Person = keyof typeof PEOPLE;
type Row = Record<string, any>;
const EVERYONE = Object.keys(PEOPLE) as Person[];
const NOT_BLOCKED = EVERYONE.filter((p) => !p.startsWith("blocked"));

const PATH = `${OWNER}/evening.jpg`;
const FILE = `post-media/${PATH}`;
const TRIP = "a8000000-0000-4000-b000-000000000001";
const inHours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();

let w: OwnedFilesWorld;
let server: http.Server;
let base = "";

const story = (over: Row = {}): Row => ({
  id: randomUUID(), owner_id: OWNER, media_url: FILE, media_type: "image/jpeg", caption: "Evening", state: "active", visibility: "public",
  close_friends_only: false, allowed_user_ids: [], hidden_user_ids: [], trip_id: null, event_id: null, place_id: null, hide_viewer_list: false,
  saved_to_highlight_id: null, created_at: inHours(-2), expires_at: inHours(22), deleted_at: null, ...over,
});
const memory = (over: Row = {}): Row => ({
  id: randomUUID(), owner_id: OWNER, title: "Evening", caption: null, state: "published", visibility: "public", allowed_user_ids: [], hidden_user_ids: [],
  trip_id: null, place_id: null, starts_at: null, ends_at: null, created_at: inHours(-2), updated_at: inHours(-2), published_at: inHours(-2), ...over,
});
const photoIn = (m: Row, over: Row = {}): Row =>
  ({ id: randomUUID(), memory_id: m.id, media_url: FILE, media_type: "image/jpeg", caption: null, position: 0, visibility: null, created_at: inHours(-2), ...over });
const highlight = (over: Row = {}): Row => ({
  id: randomUUID(), owner_id: OWNER, media_url: FILE, media_type: "image/jpeg", visibility: "public", created_at: inHours(-1), expires_at: inHours(5),
  deleted_at: null, archived_at: null, pinned_at: null, ...over,
});
const post = (over: Row = {}): Row => ({
  id: randomUUID(), author_id: OWNER, visibility: "public", status: "active", post_status: "published", trip_id: null, deleted_at: null,
  postcard_draft_state: null, media_urls: [FILE], created_at: inHours(-3), ...over,
});
/** The file attached to a post, checked and ready. */
const attached = (p: Row): Row => ({
  id: randomUUID(), post_id: p.id, user_id: OWNER, storage_bucket: "post-media", storage_path: PATH, public_url: FILE,
  moderation_status: "approved", processing_status: "ready", deleted_at: null,
});
/** The memories there are, each with the one photo. */
const remember = (...memories: Row[]) => {
  w.tables.memories = memories;
  w.tables.memory_items = memories.map((m) => photoIn(m));
};

beforeEach(() => {
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  for (const [name, id] of Object.entries(PEOPLE)) w.tokens[name] = id;
  const ids = Object.values(PEOPLE);
  w.tables.feature_flags = [{ flag: "stories_enabled", enabled: true }];
  w.tables.profiles = ids.map((id) => ({
    id, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: id.slice(-4), name: "N",
    avatar_url: null, cover_photo_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z", verified: false,
  }));
  w.tables.user_follows = [
    ...ids.filter((id) => id !== OWNER && id !== PEOPLE.stranger).map((id) => ({ follower_id: id, following_id: OWNER })),
    { follower_id: OWNER, following_id: PEOPLE.friend },
  ];
  w.tables.close_friends = [{ owner_id: OWNER, friend_user_id: PEOPLE.closeFriend }];
  w.tables.circle_memberships = [{ user_id: OWNER, other_id: PEOPLE.inCircle, status: "accepted", created_at: inHours(-9) }];
  w.tables.trips = [{ id: TRIP, owner_id: OWNER, cover_url: null, created_at: inHours(-9) }];
  const on = (who: Person, status: string, permissions: Row = {}) => ({ trip_id: TRIP, user_id: PEOPLE[who], role: "member", status, permissions });
  w.tables.trip_members = [
    { ...on("owner", "accepted"), role: "owner" }, on("onTrip", "accepted"), on("invitedToTrip", "invited"), on("leftTrip", "removed"),
    on("onlyTheTripsRecord", "accepted", { access: "retained_record_only" }),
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
  for (const name of ["stories", "memories", "highlights", "mediaFile"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => { server.closeAllConnections(); server.close(); _clearTestClient(); });

async function call(who: Person, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const r = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const filter = async (test: (who: Person) => Promise<boolean>): Promise<Person[]> => {
  const out: Person[] = [];
  for (const who of EVERYONE) if (await test(who)) out.push(who);
  return out;
};
/** Who gets the file: by the check itself, and by the address the app asks for. */
const whoOpens = async (path = PATH): Promise<Person[]> => {
  _resetRateLimit(); // one person asks for more addresses here than the app lets them in a minute
  const opens = await filter((who) => authorizeMediaAccess(w.client, PEOPLE[who], "post-media", path));
  const signed = await filter(async (who) => Boolean((await call(who, "POST", "/media/sign", { urls: [`post-media/${path}`] })).body?.signed?.[`post-media/${path}`]));
  assert.deepEqual(signed, opens, "an address is given to exactly those who may open the file");
  return opens;
};
const pageOf = async (who: Person, path: string): Promise<any> => {
  const r = await call(who, "GET", path);
  assert.ok(r.status === 200 || r.status === 404, `${path} as ${who}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.status === 200 ? r.body : null;
};
const whoOpensStory = (s: Row) => filter(async (who) => (await pageOf(who, `/stories/${s.id}`))?.media_url === FILE);
const whoHasStoryInFeed = (s: Row) => filter(async (who) => (await pageOf(who, "/stories/feed")).users.some((u: any) => u.stories.some((x: any) => x.id === s.id)));
/** Who opens the memory, and finds this photo on it. */
const whoOpensMemory = (m: Row) => filter(async (who) => JSON.stringify(await pageOf(who, `/memories/${m.id}`) ?? "").includes("evening.jpg"));

/** What an audience adds to the row, and who is in it besides the owner. */
const AUDIENCE: Record<string, { row: Row; people: Person[] }> = {
  public: { row: {}, people: NOT_BLOCKED },
  friends_only: { row: {}, people: ["owner", "friend"] },
  circle_only: { row: {}, people: ["owner", "inCircle"] },
  trip_crew: { row: { trip_id: TRIP }, people: ["owner", "onTrip"] },
  custom: { row: { allowed_user_ids: [PEOPLE.follower, PEOPLE.stranger, PEOPLE.blockedByOwner] }, people: ["owner", "stranger", "follower"] },
};
const STORY_AUDIENCE = { ...AUDIENCE, close_friends: { row: { close_friends_only: true }, people: ["owner", "closeFriend"] as Person[] } };
/** A memory has no close friends, and an audience of nobody. Its crew is the crew of a story:
 *  who only holds the record of the ended trip is in neither. */
const MEMORY_AUDIENCE = {
  ...AUDIENCE,
  only_me: { row: { allowed_user_ids: [PEOPLE.friend] }, people: ["owner"] as Person[] },
};

describe("the file of a story has the audience of the story", () => {
  for (const [visibility, { row, people }] of Object.entries(STORY_AUDIENCE)) {
    it(`${visibility}: ${people.length === NOT_BLOCKED.length ? "everybody who is not blocked" : people.join(", ")}`, async () => {
      const s = story({ visibility, ...row });
      w.tables.stories = [s];
      assert.deepEqual(await whoOpensStory(s), people, "the page");
      assert.deepEqual(await whoOpens(), people, "the file");
      // The feed is of the people one follows, and has nothing of one's own.
      assert.deepEqual(await whoHasStoryInFeed(s), people.filter((p) => p !== "owner" && p !== "stranger"), "the feed");
    });

    it(`${visibility}: not the ones its owner has hidden it from`, async () => {
      const hidden = people.find((p) => p !== "owner")!;
      const s = story({ visibility, ...row, hidden_user_ids: [PEOPLE[hidden]] });
      w.tables.stories = [s];
      const rest = people.filter((p) => p !== hidden);
      assert.deepEqual(await whoOpensStory(s), rest, "the page");
      assert.deepEqual(await whoOpens(), rest, "the file");
    });
  }

  it("a story that is over, deleted, removed or saved opens its file to its owner alone", async () => {
    for (const over of [{ expires_at: inHours(-1) }, { state: "expired" }, { state: "deleted", deleted_at: inHours(-1) }, { state: "removed" }, { state: "saved" }]) {
      const s = story({ visibility: "circle_only", ...over });
      w.tables.stories = [s];
      assert.deepEqual(await whoOpens(), ["owner"], JSON.stringify(over));
      assert.deepEqual((await whoOpensStory(s)).filter((p) => p !== "owner"), [], JSON.stringify(over));
    }
  });

  it("another person's story with this file opens nothing", async () => {
    w.tables.stories = [story({ owner_id: PEOPLE.follower })];
    assert.deepEqual(await whoOpens(), ["owner"]);
  });
});

describe("the file of a memory has the audience of the memory", () => {
  for (const [visibility, { row, people }] of Object.entries(MEMORY_AUDIENCE)) {
    it(`${visibility}: ${people.length === NOT_BLOCKED.length ? "everybody who is not blocked" : people.join(", ")}`, async () => {
      const m = memory({ visibility, ...row });
      remember(m);
      assert.deepEqual(await whoOpensMemory(m), people, "the page");
      assert.deepEqual(await whoOpens(), people, "the file");
    });

    if (people.length > 1) it(`${visibility}: not the ones its owner has hidden it from`, async () => {
      const hidden = people.find((p) => p !== "owner")!;
      const m = memory({ visibility, ...row, hidden_user_ids: [PEOPLE[hidden]] });
      remember(m);
      const rest = people.filter((p) => p !== hidden);
      assert.deepEqual(await whoOpensMemory(m), rest, "the page");
      assert.deepEqual(await whoOpens(), rest, "the file");
    });
  }

  it("a draft, an archived, a deleted and a removed memory open it to the owner alone", async () => {
    for (const state of ["draft", "archived", "deleted", "removed"]) {
      remember(memory({ state }));
      assert.deepEqual(await whoOpens(), ["owner"], state);
    }
  });

  it("a photo its owner has hidden is on nobody else's page, and its file is closed", async () => {
    const m = memory();
    remember(m);
    w.tables.memory_items = [photoIn(m, { visibility: "only_me" }), photoIn(m, { media_url: `post-media/${OWNER}/morning.jpg`, position: 1 })];
    assert.deepEqual(await whoOpensMemory(m), ["owner"]);
    assert.deepEqual(await whoOpens(), ["owner"]);
    assert.deepEqual(await whoOpens(`${OWNER}/morning.jpg`), NOT_BLOCKED, "the other photo of the same memory stays open");
    // The same photo in a second memory, where it is not hidden.
    const second = memory({ visibility: "circle_only" });
    w.tables.memories!.push(second);
    w.tables.memory_items!.push(photoIn(second));
    assert.deepEqual(await whoOpens(), ["owner", "inCircle"]);
  });

  it("a photo that was taken out of the memory is closed again", async () => {
    remember(memory());
    assert.deepEqual(await whoOpens(), NOT_BLOCKED, "control");
    w.tables.memory_items = [];
    assert.deepEqual(await whoOpens(), ["owner"]);
  });

  it("another person's memory with this file opens nothing", async () => {
    remember(memory({ owner_id: PEOPLE.follower }));
    assert.deepEqual(await whoOpens(), ["owner"]);
  });

  it("every memory of the owner with this photo opens it for its own people", async () => {
    remember(memory({ visibility: "only_me" }), memory({ visibility: "friends_only" }), memory({ visibility: "trip_crew", trip_id: TRIP }));
    assert.deepEqual(await whoOpens(), ["owner", "friend", "onTrip"]);
  });

  it("the full address of the file is the same photo", async () => {
    const m = memory({ visibility: "circle_only" });
    remember(m);
    w.tables.memory_items![0]!.media_url = publicUrlFor("post-media", PATH);
    assert.deepEqual(await whoOpens(), ["owner", "inCircle"]);
  });
});

describe("a video and its poster picture have the audience of the story or memory", () => {
  const VIDEO = `${OWNER}/1766700000000.mp4`;
  const POSTER = `${VIDEO}.poster.jpg`; // the app asks for it by this name, no row names it
  const inVideo = { media_url: `post-media/${VIDEO}`, media_type: "video/mp4" };
  const videoStory = (over: Row = {}) => { w.tables.stories = [story({ ...inVideo, ...over })]; };
  const videoMemory = (m: Row, item: Row = {}) => { w.tables.memories = [m]; w.tables.memory_items = [photoIn(m, { ...inVideo, ...item })]; };
  const bothOpenTo = async (people: Person[], why?: string) => {
    assert.deepEqual(await whoOpens(VIDEO), people, `the video ${why ?? ""}`);
    assert.deepEqual(await whoOpens(POSTER), people, `the poster ${why ?? ""}`);
  };

  for (const [visibility, { row, people }] of Object.entries(STORY_AUDIENCE)) {
    it(`a story, ${visibility}`, async () => {
      videoStory({ visibility, ...row });
      await bothOpenTo(people);
      const hidden = people.find((p) => p !== "owner")!;
      videoStory({ visibility, ...row, hidden_user_ids: [PEOPLE[hidden]] });
      await bothOpenTo(people.filter((p) => p !== hidden), "that is hidden from one of them");
    });
  }

  for (const [visibility, { row, people }] of Object.entries(MEMORY_AUDIENCE)) {
    it(`a memory, ${visibility}`, async () => {
      videoMemory(memory({ visibility, ...row }));
      await bothOpenTo(people);
      const hidden = people.find((p) => p !== "owner");
      if (!hidden) return;
      videoMemory(memory({ visibility, ...row, hidden_user_ids: [PEOPLE[hidden]] }));
      await bothOpenTo(people.filter((p) => p !== hidden), "that is hidden from one of them");
    });
  }

  it("a story that is over, a memory that is a draft and a hidden video open neither", async () => {
    videoStory({ visibility: "circle_only", expires_at: inHours(-1) });
    await bothOpenTo(["owner"], "of a story that is over");
    w.tables.stories = [];
    videoMemory(memory({ visibility: "circle_only", state: "draft" }));
    await bothOpenTo(["owner"], "of a draft");
    videoMemory(memory({ visibility: "circle_only" }), { visibility: "only_me" });
    await bothOpenTo(["owner"], "its owner has hidden");
  });

  it("nobody else sees them while the owner is banned", async () => {
    w.tables.profiles!.find((p) => p.id === OWNER)!.account_status = "banned";
    videoStory();
    videoMemory(memory());
    await bothOpenTo(["owner"]);
  });

  it("the poster of another video says nothing about this one", async () => {
    videoStory({ visibility: "circle_only" });
    assert.deepEqual(await whoOpens(`${OWNER}/1766700000001.mp4.poster.jpg`), ["owner"]);
  });

  it("a video taken from a post, with its recorded poster, opens for the memory's people", async () => {
    const p = post({ visibility: "followers", media_urls: [`post-media/${VIDEO}`] });
    w.tables.posts = [p];
    w.tables.post_media = [{ ...attached(p), storage_path: VIDEO, public_url: `post-media/${VIDEO}`, media_type: "video", thumbnail_storage_path: POSTER, thumbnail_url: `post-media/${POSTER}` }];
    const ofThePost = await whoOpens(VIDEO);
    assert.equal(ofThePost.includes("stranger"), false, "control: the post is not for strangers");
    videoMemory(memory({ visibility: "custom", allowed_user_ids: [PEOPLE.stranger] }));
    await bothOpenTo(EVERYONE.filter((who) => ofThePost.includes(who) || who === "stranger"));
  });

  it("a poster is given out for as long as its video", async () => {
    videoStory({ visibility: "circle_only" });
    const until = (path: string) => mediaAccessDeadline(w.client, PEOPLE.inCircle, "post-media", path);
    assert.equal(await until(VIDEO), Date.parse(w.tables.stories![0]!.expires_at));
    assert.equal(await until(POSTER), await until(VIDEO));
  });
});

describe("one photo in more than one place", () => {
  it("a story, a highlight and a memory each open it for their own people", async () => {
    w.tables.stories = [story({ visibility: "custom", allowed_user_ids: [PEOPLE.stranger] })];
    w.tables.highlights = [highlight({ visibility: "circle_only" })];
    remember(memory({ visibility: "friends_only" }));
    assert.deepEqual(await whoOpens(), ["owner", "stranger", "friend", "inCircle"]);
  });

  it("a story that is over leaves the photo to the memory, and sets no end to it", async () => {
    for (const over of [{ expires_at: inHours(-1) }, { state: "expired", expires_at: inHours(-1) }, { state: "deleted", deleted_at: inHours(-2), expires_at: inHours(-1) }, { state: "saved" }]) {
      w.tables.stories = [story(over)];
      remember(memory({ visibility: "circle_only" }));
      assert.deepEqual(await whoOpens(), ["owner", "inCircle"], JSON.stringify(over));
      assert.equal(await mediaAccessDeadline(w.client, PEOPLE.inCircle, "post-media", PATH), null, "an address given now is not already over");
      const forOthers = await mediaAccessDeadline(w.client, PEOPLE.follower, "post-media", PATH);
      assert.ok(forOthers !== null, `${JSON.stringify(over)}: the memory changes nothing for somebody it is not shown to`);
    }
  });

  it("a story a moderator removed closes the photo in the memory too", async () => {
    w.tables.stories = [story({ state: "removed" })];
    remember(memory());
    assert.deepEqual(await whoOpens(), ["owner"]);
  });

  it("a memory made from a post for friends shows the photo to its own readers", async () => {
    remember(memory({ visibility: "circle_only" }));
    w.tables.posts = [post({ visibility: "private" })];
    assert.deepEqual(await whoOpens(), ["owner", "inCircle"], "a post that lists the file");
    w.tables.posts[0]!.media_urls = [];
    w.tables.post_media = [attached(w.tables.posts[0]!)];
    assert.deepEqual(await whoOpens(), ["owner", "inCircle"], "a post with the file attached");
  });

  it("whatever a listed post refuses, the memory still shows the photo to its own readers", async () => {
    // A private profile: the post is for followers, the memory for one person who follows nobody.
    w.tables.profiles!.find((p) => p.id === OWNER)!.is_private = true;
    w.tables.posts = [post()];
    const byPost = await whoOpens();
    assert.ok(byPost.includes("follower") && !byPost.includes("stranger"), byPost.join(", "));
    remember(memory({ visibility: "custom", allowed_user_ids: [PEOPLE.stranger] }));
    assert.deepEqual((await whoOpens()).filter((who) => !byPost.includes(who)), ["stranger"], "a private profile");
    w.tables.profiles!.find((p) => p.id === OWNER)!.is_private = false;

    w.tables.posts = [post({ visibility: "trip_only", trip_id: TRIP })];
    remember(memory({ visibility: "circle_only" }));
    assert.deepEqual(await whoOpens(), ["owner", "inCircle", "onTrip"], "a post for a trip");

    const asset = randomUUID();
    w.tables.media_assets = [{ id: asset, owner_user_id: OWNER, storage_bucket: "post-media", storage_path: PATH, moderation_status: "active", deleted_at: null }];
    w.tables.posts = [post()];
    w.tables.media_attachments = [{ id: randomUUID(), media_asset_id: asset, entity_type: "post", entity_id: w.tables.posts[0]!.id, visibility_override: "private" }];
    assert.deepEqual(await whoOpens(), ["owner", "inCircle"], "a photo the post keeps to its owner");
  });

  it("a post that was taken down or deleted keeps the photo closed in the memory", async () => {
    remember(memory());
    for (const gone of [{ status: "removed" }, { deleted_at: inHours(-1) }, { post_status: "draft" }]) {
      const p = post(gone);
      w.tables.posts = [p];
      w.tables.post_media = [];
      assert.deepEqual(await whoOpens(), ["owner"], `listed: ${JSON.stringify(gone)}`);
      p.media_urls = [];
      w.tables.post_media = [attached(p)];
      assert.deepEqual(await whoOpens(), ["owner"], `attached: ${JSON.stringify(gone)}`);
    }
  });

  it("the owner keeps the photo of a story deleted long ago while it is in one of their memories", async () => {
    w.tables.stories = [story({ state: "deleted", deleted_at: inHours(-24 * 400), expires_at: inHours(-24 * 401) })];
    assert.deepEqual(await whoOpens(), [], "control: without a memory it is gone for the owner too");
    for (const state of ["draft", "published", "archived"]) {
      remember(memory({ state, visibility: "only_me" }));
      assert.deepEqual(await whoOpens(), ["owner"], state);
    }
    remember(memory({ state: "deleted" }));
    assert.deepEqual(await whoOpens(), [], "a deleted memory keeps nothing");
  });
});

describe("a read that fails", () => {
  const down = { code: "57014", message: "statement timeout" };

  it("opens no story: neither its page nor its file", async () => {
    const needs: Record<string, string> = { friends_only: "user_follows", circle_only: "circle_memberships", trip_crew: "trip_members", close_friends: "close_friends" };
    for (const [visibility, table] of Object.entries(needs)) {
      const s = story({ visibility, ...STORY_AUDIENCE[visibility as keyof typeof STORY_AUDIENCE].row });
      w.tables.stories = [s];
      w.readErrors[table] = down;
      assert.deepEqual(await whoOpensStory(s), ["owner"], `${table}: the page`);
      assert.deepEqual(await whoOpens(), ["owner"], `${table}: the file`);
      delete w.readErrors[table];
    }
  });

  it("opens no memory: neither its page nor its file", async () => {
    const needs: Record<string, string> = { friends_only: "user_follows", circle_only: "circle_memberships", trip_crew: "trip_members" };
    for (const [visibility, table] of Object.entries(needs)) {
      const m = memory({ visibility, ...AUDIENCE[visibility]!.row });
      remember(m);
      w.readErrors[table] = down;
      assert.deepEqual(await whoOpensMemory(m), ["owner"], `${table}: the page`);
      assert.deepEqual(await whoOpens(), ["owner"], `${table}: the file`);
      delete w.readErrors[table];
    }
    remember(memory());
    w.readErrors.memory_items = down;
    assert.deepEqual(await whoOpens(), ["owner"], "the photos themselves");
  });

  it("opens no photo of a story that was taken down, not through a highlight, a memory or a cover either", async () => {
    const places: Record<string, () => void> = {
      "a highlight": () => { w.tables.highlights = [highlight()]; },
      "a memory": () => remember(memory()),
      "the cover of a trip": () => { w.tables.trips![0]!.cover_url = FILE; },
    };
    for (const [place, shows] of Object.entries(places)) {
      shows();
      assert.ok((await whoOpens()).length > 1, `${place}: control, it opens while there is no such story`);
      w.tables.stories = [story({ state: "removed" })];
      assert.deepEqual(await whoOpens(), ["owner"], `${place}: control, the story is read`);
      w.readErrors.stories = down;
      assert.deepEqual(await whoOpens(), [], `${place}: the story is not read, and nobody can tell whether it was deleted or taken down`);
      delete w.readErrors.stories;
      w.tables.stories = []; w.tables.highlights = []; w.tables.trips![0]!.cover_url = null;
      remember();
    }
  });
});

describe("the file of a memory in the passport has the audience of the passport", () => {
  const VIDEO = `${OWNER}/1766700000000.mov`;
  const entry = (over: Row = {}): Row => ({
    id: randomUUID(), user_id: OWNER, status: "active", title: "Evening", description: null, country: null, city: "Cebu", neighborhood: null, category: "city",
    visibility: "public", verification_level: "self", source_type: null, source_id: null, photo_url: FILE, media_type: "image", plan_id: null, trip_id: null,
    place_id: null, suggestion_reason: null, earned_at: inHours(-2), created_at: inHours(-2), ...over,
  });
  const inPassport = (...entries: Row[]) => { w.tables.passport_memories = entries; };
  /** Who finds this photo in the owner's passport. */
  const whoSeesEntry = (file = FILE) => filter(async (who) => {
    const passport = await buildPassportProjection(w.client, OWNER, PEOPLE[who]);
    return passport!.memories.some((m) => m.photoUrl === file);
  });
  const ownersProfile = () => w.tables.profiles!.find((p) => p.id === OWNER)!;
  beforeEach(() => { w.tables.user_friendships = [{ user_a: OWNER, user_b: PEOPLE.friend }]; }); // what the passport calls the circle

  const AUDIENCES: Record<string, Person[]> = {
    public: NOT_BLOCKED,
    circle_only: ["owner", "friend"],
    trip_crew: ["owner", "onTrip"], // on a trip together now: the restored record of an ended one is not (test/tripRecordAudience.test.ts)
    private: ["owner"],
  };
  for (const [visibility, people] of Object.entries(AUDIENCES)) {
    it(`${visibility}: ${people === NOT_BLOCKED ? "everybody who is not blocked" : people.join(", ")}`, async () => {
      inPassport(entry({ visibility }));
      assert.deepEqual(await whoSeesEntry(), people, "the passport");
      assert.deepEqual(await whoOpens(), people, "the file");
      inPassport(entry({ visibility, photo_url: publicUrlFor("post-media", PATH) }));
      assert.deepEqual(await whoOpens(), people, "the full address is the same photo");
    });
  }

  it("a video and its poster picture have the same audience", async () => {
    inPassport(entry({ visibility: "circle_only", photo_url: `post-media/${VIDEO}`, media_type: "video" }));
    assert.deepEqual(await whoSeesEntry(`post-media/${VIDEO}`), ["owner", "friend"]);
    assert.deepEqual(await whoOpens(VIDEO), ["owner", "friend"]);
    assert.deepEqual(await whoOpens(`${VIDEO}.poster.jpg`), ["owner", "friend"]);
  });

  it("the owner's choice for all memories counts for the file as well", async () => {
    inPassport(entry());
    for (const [memories_visible, people] of Object.entries({ private: ["owner"], friends_only: ["owner", "friend", "onTrip"], public: NOT_BLOCKED })) {
      w.tables.passport_visibility_preferences = [{ user_id: OWNER, stamps_visible: "public", memories_visible }];
      assert.deepEqual(await whoSeesEntry(), people, `${memories_visible}: the passport`);
      assert.deepEqual(await whoOpens(), people, `${memories_visible}: the file`);
    }
  });

  it("a suggestion, one that was turned down and one without this photo open nothing", async () => {
    for (const over of [{ status: "suggested" }, { status: "dismissed" }, { photo_url: null }, { photo_url: `post-media/${OWNER}/morning.jpg` }]) {
      inPassport(entry(over));
      assert.deepEqual(await whoOpens(), ["owner"], JSON.stringify(over));
    }
  });

  it("another person's passport with this file opens nothing", async () => {
    inPassport(entry({ user_id: PEOPLE.follower }));
    assert.deepEqual(await whoOpens(), ["owner"]);
  });

  it("a private profile keeps it to friends, a closed account to the owner", async () => {
    inPassport(entry());
    ownersProfile().is_private = true;
    assert.deepEqual(await whoOpens(), ["owner", "friend"]);
    ownersProfile().is_private = false;
    ownersProfile().passport_visibility = "followers_only";
    assert.deepEqual(await whoOpens(), NOT_BLOCKED.filter((who) => who !== "stranger"), "a profile for followers");
    ownersProfile().passport_visibility = "public";
    for (const state of ["banned", "suspended", "deactivated", "deleted"]) {
      w.tables.user_account_states = [{ user_id: OWNER, state, expires_at: null }];
      assert.deepEqual(await whoOpens(), ["owner"], state);
    }
    w.tables.user_account_states = [{ user_id: OWNER, state: "banned", expires_at: inHours(-1) }];
    assert.deepEqual(await whoOpens(), NOT_BLOCKED, "a ban that is over");
  });

  it("a read that fails opens nothing", async () => {
    inPassport(entry({ visibility: "circle_only" }));
    assert.deepEqual(await whoOpens(), ["owner", "friend"], "control");
    for (const table of ["passport_memories", "passport_visibility_preferences", "user_friendships", "profiles", "user_account_states"]) {
      w.readErrors[table] = { code: "57014", message: "statement timeout" };
      assert.deepEqual(await filter((who) => authorizeMediaAccess(w.client, PEOPLE[who], "post-media", PATH)), ["owner"], table);
      delete w.readErrors[table];
    }
  });

  it("a memory with items and one in the passport each open the photo for their own people", async () => {
    remember(memory({ visibility: "circle_only" }));
    inPassport(entry({ visibility: "circle_only" }));
    assert.deepEqual(await whoOpens(), ["owner", "friend", "inCircle"]);
  });

  it("the owner keeps the photo of a story deleted long ago while their passport has it", async () => {
    w.tables.stories = [story({ state: "deleted", deleted_at: inHours(-24 * 400), expires_at: inHours(-24 * 401) })];
    assert.deepEqual(await whoOpens(), [], "control");
    inPassport(entry({ visibility: "private" }));
    assert.deepEqual(await whoOpens(), ["owner"]);
    inPassport(entry({ status: "dismissed" }));
    assert.deepEqual(await whoOpens(), [], "one they turned down keeps nothing");
  });

  it("a story that is over leaves the photo to the passport, and sets no end to it", async () => {
    w.tables.stories = [story({ state: "expired", expires_at: inHours(-1) })];
    inPassport(entry({ visibility: "circle_only" }));
    assert.deepEqual(await whoOpens(), ["owner", "friend"]);
    assert.equal(await mediaAccessDeadline(w.client, PEOPLE.friend, "post-media", PATH), null);
  });
});

import { buildPassportProjection } from "../services/passport/PassportProjectionService.js";
