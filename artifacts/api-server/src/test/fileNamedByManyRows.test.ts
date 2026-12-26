/**
 * One photo that its owner used more than once opens for everybody one of
 * those uses shows it to, whichever row the database gives first.
 *
 * The file check found the use of a file with `limit(1)` and decided on that
 * one row. With a private and a public post, a chat of others and a chat of
 * one's own, or an ended and a running story, the answer was the answer of the
 * row that happened to come first. Every case here is asked in both orders,
 * over the real file route: the bytes themselves, 200 or 403.
 *
 * The same holds for uses of different kinds (owner decision 2026-12-26): a
 * private post or a message to a chat used to close the photo of a public
 * story. Now each use opens it for its own people.
 *
 * Each row is judged by itself. The other half of the suite holds that: the
 * audience of one row and the life of another never open a file together, and
 * what closes the file for everybody closes it whatever else would open it.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/fileNamedByManyRows.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { mediaAccessDeadline, publicUrlFor } from "../lib/mediaAccess.js";
import { installMediaDeliveryFixture } from "./helpers/mediaDeliveryFixture.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const person = (n: number) => `ab000000-0000-4000-a000-00000000000${n}`;
const OWNER = person(1);
/** Everybody who could ask. The two blocked ones are also in every chat, in the circle and on the trip. */
const PEOPLE = {
  owner: OWNER,
  stranger: person(2),
  inChatA: person(3),
  inChatB: person(4),
  leftChatB: person(5),
  inCircle: person(6),
  onTrip: person(7),
  blockedByOwner: person(8),
  blockedTheOwner: person(9),
} as const;
type Person = keyof typeof PEOPLE;
type Row = Record<string, any>;
const EVERYONE = Object.keys(PEOPLE) as Person[];
const NOT_BLOCKED = EVERYONE.filter((p) => !p.startsWith("blocked"));

const PATH = `${OWNER}/evening.jpg`;
const FILE = `post-media/${PATH}`;
const [CHAT_A, CHAT_B, TRIP] = [1, 2, 3].map((n) => `ab000000-0000-4000-b000-00000000000${n}`) as [string, string, string];
const inHours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
const DOWN = { code: "57014", message: "statement timeout" };

let w: OwnedFilesWorld;
let server: http.Server;
let base = "";
let restoreFiles: () => void;

const post = (over: Row = {}): Row => ({
  id: randomUUID(), author_id: OWNER, visibility: "public", status: "active", post_status: "published", trip_id: null, deleted_at: null, media_urls: [FILE], ...over,
});
const message = (thread_id: string, over: Row = {}): Row => ({
  id: randomUUID(), thread_id, sender_id: OWNER, body: "", msg_type: "media", media_url: FILE, media_type: "image", media_thumbnail_url: null, deleted_at: null, ...over,
});
const story = (over: Row = {}): Row => ({
  id: randomUUID(), owner_id: OWNER, media_url: FILE, state: "active", visibility: "public", close_friends_only: false, allowed_user_ids: [], hidden_user_ids: [],
  trip_id: null, saved_to_highlight_id: null, created_at: inHours(-2), expires_at: inHours(5), deleted_at: null, ...over,
});
const ENDED = { expires_at: inHours(-1) };
/** A story deleted so long ago that its owner can no longer restore it. */
const GONE = { state: "deleted", expires_at: inHours(-24 * 401), deleted_at: inHours(-24 * 400) };
const highlight = (over: Row = {}): Row => ({
  id: randomUUID(), owner_id: OWNER, media_url: FILE, visibility: "public", created_at: inHours(-1), expires_at: inHours(5), deleted_at: null, archived_at: null, ...over,
});
/** A published memory of the owner with this photo. */
const remember = (visibility: string, allowed_user_ids: string[] = []) => {
  const id = randomUUID();
  w.tables.memories = [{ id, owner_id: OWNER, state: "published", visibility, trip_id: null, allowed_user_ids, hidden_user_ids: [] }];
  w.tables.memory_items = [{ id: randomUUID(), memory_id: id, media_url: FILE, position: 0, visibility: null, created_at: inHours(-2) }];
};
const seat = (thread_id: string, who: Person, over: Row = {}): Row => ({ thread_id, user_id: PEOPLE[who], role: "member", left_at: null, visible_from_at: null, trip_return_from_at: null, ...over });

beforeEach(() => {
  _resetRateLimit();
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  for (const [name, id] of Object.entries(PEOPLE)) w.tokens[name] = id;
  const ids = Object.values(PEOPLE);
  w.tables.profiles = ids.map((id) => ({
    id, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: id.slice(-4), name: "N",
    avatar_url: null, cover_photo_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z",
  }));
  const blocked = ["blockedByOwner", "blockedTheOwner"] as const;
  w.tables.message_threads = [CHAT_A, CHAT_B].map((id) => ({ id, thread_type: "group", circle_owner_id: null, trip_id: null, is_e2ee: false, status: "active" }));
  w.tables.message_thread_members = [
    ...[CHAT_A, CHAT_B].flatMap((chat) => [seat(chat, "owner"), ...blocked.map((who) => seat(chat, who))]),
    seat(CHAT_A, "inChatA"), seat(CHAT_B, "inChatB"), seat(CHAT_B, "leftChatB", { left_at: inHours(-1) }),
  ];
  w.tables.circle_memberships = (["inCircle", ...blocked] as const).map((who) => ({ user_id: OWNER, other_id: PEOPLE[who], status: "accepted" }));
  w.tables.trips = [{ id: TRIP, owner_id: OWNER, cover_url: null, created_at: inHours(-9) }];
  w.tables.trip_members = (["owner", "onTrip", ...blocked] as const).map((who) => ({ trip_id: TRIP, user_id: PEOPLE[who], role: who === "owner" ? "owner" : "member", status: "accepted" }));
  w.tables.blocks = [{ blocker_id: OWNER, blocked_id: PEOPLE.blockedByOwner }, { blocker_id: PEOPLE.blockedTheOwner, blocked_id: OWNER }];
  _setTestClient(w.client, true);
});

before(async () => {
  restoreFiles = installMediaDeliveryFixture(); // the storage behind the file route: it has every file
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  for (const name of ["mediaFile", "messaging", "posts"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => {
  server.closeAllConnections(); server.close(); _clearTestClient(); restoreFiles();
});

/** Whether this person is given the bytes. Anything but the file or a refusal fails the test. */
async function gets(who: Person, path = PATH): Promise<boolean> {
  const r = await fetch(`${base}/media/file/post-media/${path}?viewer=${PEOPLE[who]}`, { headers: { authorization: `Bearer ${who}` } });
  const body = await r.text();
  assert.ok(r.status === 200 || r.status === 403, `the file as ${who}: ${r.status}`);
  assert.equal(body === "media-fixture-bytes", r.status === 200, "the bytes come with a 200, and with nothing else");
  return r.status === 200;
}
async function whoGets(path = PATH): Promise<Person[]> {
  const answers = await Promise.all(EVERYONE.map((who) => gets(who, path)));
  return EVERYONE.filter((_, i) => answers[i]);
}
async function send(who: Person, method: string, path: string, body: unknown): Promise<{ status: number; body: any }> {
  const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}

/**
 * Ask with these rows in this order and in the other one. The first row of the
 * table is also the oldest, so the order of storage and the order of time turn
 * round together, and no order a query could ask for hides one of the two.
 */
async function inBothOrders(table: string, rows: Row[], ask: (order: string) => Promise<void>): Promise<void> {
  for (const [order, list] of [["as listed", rows], ["turned round", [...rows].reverse()]] as const) {
    w.tables[table] = list.map((row, i) => ({ ...row, created_at: row.created_at ?? inHours(-48 + i) }));
    await ask(order);
  }
}
const opensFor = async (table: string, rows: Row[], people: Person[], what = "") => {
  await inBothOrders(table, rows, async (order) => assert.deepEqual(await whoGets(), people, `${what} ${order}`));
};

describe("posts that list one file", () => {
  it("a private and a public post: the public one opens it", async () => {
    await opensFor("posts", [post({ visibility: "private" })], ["owner"], "control: the private one alone");
    await opensFor("posts", [post({ visibility: "private" }), post()], NOT_BLOCKED);
  });

  it("each post opens it for its own people", async () => {
    await opensFor("posts", [post({ visibility: "private" }), post({ visibility: "trip_only", trip_id: TRIP })], ["owner", "onTrip"]);
    await opensFor("posts", [post({ visibility: "trip_only", trip_id: randomUUID() }), post({ visibility: "trip_only", trip_id: TRIP })], ["owner", "onTrip"], "two trips");
  });

  it("a post on a trip where the owner hides from somebody is closed to them; another post is not", async () => {
    w.tables.circle_member_visibility_overrides = [{ id: randomUUID(), user_id: OWNER, target_user_id: PEOPLE.onTrip, context_type: "trip", context_id: TRIP, direction: "hide_me_from", hidden: true }];
    await opensFor("posts", [post({ trip_id: TRIP })], NOT_BLOCKED.filter((p) => p !== "onTrip"), "control");
    await opensFor("posts", [post({ trip_id: TRIP }), post()], NOT_BLOCKED);
  });

  it("no post opens it to strangers while the owner's profile is private", async () => {
    w.tables.profiles!.find((p) => p.id === OWNER)!.is_private = true;
    await opensFor("posts", [post(), post()], ["owner"]);
  });

  it("the audience of one post and the life of another open nothing together", async () => {
    for (const over of [{ status: "removed" }, { deleted_at: inHours(-1) }, { post_status: "pending_delay" }]) {
      await opensFor("posts", [post(over), post({ visibility: "private" })], ["owner"], JSON.stringify(over));
    }
    await opensFor("posts", [post({ visibility: "private", trip_id: TRIP }), post({ visibility: "trip_only", trip_id: randomUUID() })], ["owner"], "the trip of one, the audience of the other");
  });

  it("another person's post neither opens it nor stands in front of the owner's", async () => {
    const theirs = post({ author_id: PEOPLE.stranger });
    await opensFor("posts", [theirs], ["owner"]);
    await opensFor("posts", [theirs, post({ visibility: "private" })], ["owner"]);
    await opensFor("posts", [theirs, post()], NOT_BLOCKED);
  });

  it("the full address of the file is the same file", async () => {
    await opensFor("posts", [post({ visibility: "private" }), post({ media_urls: [publicUrlFor("post-media", PATH)] })], NOT_BLOCKED);
  });

  it("a photo kept to its owner in one post stays open in the other", async () => {
    const [kept, open] = [post(), post()], asset = randomUUID();
    w.tables.media_assets = [{ id: asset, owner_user_id: OWNER, storage_bucket: "post-media", storage_path: PATH, moderation_status: "active", deleted_at: null }];
    w.tables.media_attachments = [{ id: randomUUID(), media_asset_id: asset, entity_type: "post", entity_id: kept.id, visibility_override: "private" }];
    await opensFor("posts", [kept], ["owner"]);
    await opensFor("posts", [kept, open], NOT_BLOCKED);
  });

  it("a memory shows it to its own people when no post does, but not after one of the posts was taken down", async () => {
    remember("circle_only");
    await opensFor("posts", [post({ visibility: "private" }), post({ visibility: "private" })], ["owner", "inCircle"]);
    await opensFor("posts", [post({ visibility: "private" }), post({ status: "removed" })], ["owner"]);
  });

  it("many private posts do not hide a public one, and past the limit a memory stays closed", async () => {
    const many = (n: number) => Array.from({ length: n }, () => post({ visibility: "private" }));
    await opensFor("posts", [...many(48), post()], NOT_BLOCKED);
    remember("circle_only");
    await opensFor("posts", many(49), ["owner", "inCircle"], "control: all of them were read");
    await opensFor("posts", many(60), ["owner"], "one that was not read may have been taken down");
  });

  it("the newest posts are the ones that are asked when there are too many", async () => {
    w.tables.posts = [post(), ...Array.from({ length: 70 }, () => post({ visibility: "private" }))].map((p, i) => ({ ...p, created_at: inHours(-i) })).reverse();
    assert.deepEqual(await whoGets(), NOT_BLOCKED);
  });

  it("two posts the app makes today of one upload: the public one opens it", async () => {
    for (const order of [["private", "public"], ["public", "private"]]) {
      w.tables.posts = []; w.tables.post_media = [];
      for (const visibility of order) {
        const made = await send("owner", "POST", "/posts", { content: "Evening", mediaUrls: [FILE], mediaType: "image", visibility });
        assert.equal(made.status, 201, JSON.stringify(made.body));
      }
      assert.equal(w.tables.post_media.filter((m) => m.storage_path === PATH).length, 2, "both posts hold the file");
      assert.ok(w.tables.posts.every((p) => p.media_urls.length === 0), "as an attachment, no longer in the list");
      assert.deepEqual(await whoGets(), NOT_BLOCKED, order.join(", "));
    }
  });
});

describe("messages with one file", () => {
  it("the owner sends one upload to two chats: everybody in either of them gets it", async () => {
    for (const chats of [[CHAT_A, CHAT_B], [CHAT_B, CHAT_A]]) {
      w.tables.messages = [];
      for (const chat of chats) {
        const sent = await send("owner", "POST", `/threads/${chat}/media`, { mediaUrl: FILE, mediaType: "image" });
        assert.equal(sent.status, 201, JSON.stringify(sent.body));
      }
      assert.deepEqual(w.tables.messages.map((m) => m.thread_id), chats, "one upload, two messages");
      assert.deepEqual(await whoGets(), ["owner", "inChatA", "inChatB"]);
    }
  });

  it("a message that was taken back opens nothing, and leaves the other one", async () => {
    await opensFor("messages", [message(CHAT_A), message(CHAT_B, { deleted_at: inHours(-1) })], ["owner", "inChatA"]);
  });

  it("another person's message neither opens it nor stands in front of the owner's", async () => {
    const theirs = message(CHAT_B, { sender_id: PEOPLE.inChatB });
    await opensFor("messages", [theirs], ["owner"]);
    await opensFor("messages", [theirs, message(CHAT_A)], ["owner", "inChatA"]);
  });

  it("the still picture of a video counts as the video", async () => {
    await opensFor("messages", [message(CHAT_A), message(CHAT_B, { media_url: `post-media/${OWNER}/evening.mp4`, media_thumbnail_url: FILE })], ["owner", "inChatA", "inChatB"]);
  });

  describe("for somebody who sees a chat only from a moment on", () => {
    const [EARLY, JOINED, LATE] = [inHours(-30), inHours(-20), inHours(-10)];
    beforeEach(() => {
      w.tables.feature_flags = [{ flag: "telegraph_history_bound_enabled", enabled: true }];
      w.tables.message_thread_members!.find((m) => m.user_id === PEOPLE.inChatB)!.visible_from_at = JOINED;
    });

    it("the same photo sent before and after it: they get it", async () => {
      await opensFor("messages", [message(CHAT_B, { created_at: EARLY })], ["owner"], "control: before it alone");
      await opensFor("messages", [message(CHAT_B, { created_at: EARLY }), message(CHAT_B, { created_at: LATE })], ["owner", "inChatB"]);
    });

    it("an old message of their chat and a new one of another chat open nothing together", async () => {
      await opensFor("messages", [message(CHAT_B, { created_at: EARLY }), message(CHAT_A, { created_at: LATE })], ["owner", "inChatA"]);
    });

    it("each of two chats has a moment of its own", async () => {
      w.tables.message_thread_members!.push(seat(CHAT_A, "inChatB", { visible_from_at: LATE }));
      await opensFor("messages", [message(CHAT_A, { created_at: JOINED })], ["owner", "inChatA"], "the moment of chat B does not count in chat A");
      await opensFor("messages", [message(CHAT_A, { created_at: JOINED }), message(CHAT_B, { created_at: JOINED })], ["owner", "inChatA", "inChatB"]);
    });
  });

  it("a circle's chat across a block with the circle's owner opens nothing; another chat does", async () => {
    Object.assign(w.tables.message_threads!.find((t) => t.id === CHAT_A)!, { thread_type: "circle", circle_owner_id: PEOPLE.inCircle });
    w.tables.message_thread_members!.push(seat(CHAT_A, "stranger"));
    await opensFor("messages", [message(CHAT_A)], ["owner", "stranger", "inChatA"], "control");
    w.tables.blocks!.push({ blocker_id: PEOPLE.inCircle, blocked_id: PEOPLE.stranger }, { blocker_id: PEOPLE.inChatA, blocked_id: PEOPLE.inCircle });
    w.tables.message_thread_members!.push(seat(CHAT_B, "stranger"));
    await opensFor("messages", [message(CHAT_A), message(CHAT_B)], ["owner", "stranger", "inChatB"]);
  });

  it("many messages in another chat do not hide the one in the viewer's own", async () => {
    await opensFor("messages", [...Array.from({ length: 49 }, () => message(CHAT_A)), message(CHAT_B)], ["owner", "inChatA", "inChatB"]);
  });

  it("the newest messages are the ones that are asked when there are too many", async () => {
    w.tables.messages = [message(CHAT_B), ...Array.from({ length: 70 }, () => message(CHAT_A))].map((m, i) => ({ ...m, created_at: inHours(-i) })).reverse();
    assert.deepEqual(await whoGets(), ["owner", "inChatA", "inChatB"]);
  });
});

describe("stories with one file", () => {
  it("an ended and a running public story: the running one opens it", async () => {
    await opensFor("stories", [story(ENDED)], ["owner"], "control: the ended one alone");
    for (const over of [ENDED, { state: "expired", ...ENDED }, { state: "deleted", deleted_at: inHours(-1) }, { state: "saved" }]) {
      await opensFor("stories", [story(over), story()], NOT_BLOCKED, JSON.stringify(over));
    }
  });

  it("the audience of the ended one and the life of the running one open nothing together", async () => {
    await opensFor("stories", [story(ENDED), story({ visibility: "circle_only" })], ["owner", "inCircle"]);
    await opensFor("stories", [story(ENDED), story({ hidden_user_ids: [PEOPLE.stranger] })], NOT_BLOCKED.filter((p) => p !== "stranger"));
  });

  it("each story opens it for its own people", async () => {
    await opensFor("stories", [story({ visibility: "circle_only" }), story({ visibility: "trip_crew", trip_id: TRIP })], ["owner", "inCircle", "onTrip"]);
  });

  it("another person's story neither opens it nor closes it", async () => {
    await opensFor("stories", [story({ owner_id: PEOPLE.stranger })], ["owner"]);
    await opensFor("stories", [story({ owner_id: PEOPLE.stranger, state: "removed" }), story()], NOT_BLOCKED);
  });

  it("one that a moderator removed closes it, whatever else would open it, and however many there are", async () => {
    w.tables.highlights = [highlight()];
    remember("public");
    const removed = story({ state: "removed", ...ENDED });
    await opensFor("stories", [story(), story()], NOT_BLOCKED, "control");
    await opensFor("stories", [removed, story()], ["owner"]);
    await opensFor("stories", [removed, ...Array.from({ length: 60 }, () => story())], ["owner"], "sixty running ones");
    await opensFor("stories", [story(ENDED), ...Array.from({ length: 60 }, () => story())], NOT_BLOCKED, "control: sixty and none removed");
    await opensFor("stories", [{ ...removed, owner_id: PEOPLE.stranger }, ...Array.from({ length: 60 }, () => story())], NOT_BLOCKED, "sixty, and another person's removed one");
  });

  it("when there are too many to read, and it cannot be read whether one was removed, it stays closed", async () => {
    w.tables.stories = Array.from({ length: 60 }, () => story());
    assert.deepEqual(await whoGets(), NOT_BLOCKED, "control");
    const from = w.client.from.bind(w.client);
    w.readErrors.unread = DOWN;
    (w.client as any).from = (table: string) => {
      const query: any = from(table), select = query.select.bind(query);
      if (table === "stories") query.select = (columns: string) => (columns === "id" ? from("unread").select(columns) : select(columns));
      return query;
    };
    assert.deepEqual(await whoGets(), ["owner"]);
  });

  it("many that are over do not hide the one that runs, and still end the use as a cover", async () => {
    const over = Array.from({ length: 60 }, (_, i) => story({ state: "expired", expires_at: inHours(-i - 1) }));
    await opensFor("stories", [...over, story({ visibility: "circle_only" })], ["owner", "inCircle"]);
    w.tables.trips![0]!.cover_url = FILE;
    await opensFor("stories", [...Array.from({ length: 60 }, () => story({ state: "saved" })), story({ state: "expired", expires_at: inHours(-90) })], ["owner"], "a story that is over closes the cover");
  });

  it("the owner keeps the file of a story deleted for good while they still have another one", async () => {
    await opensFor("stories", [story(GONE)], [], "control: that story alone");
    await opensFor("stories", [story(GONE), story({ ...GONE, expires_at: inHours(-24 * 402) })], [], "two that are gone");
    for (const over of [{ state: "expired", ...ENDED }, { state: "expired", expires_at: inHours(-24 * 405) }, { state: "saved" }, { state: "deleted", deleted_at: inHours(-1) }, { visibility: "private" }]) {
      await opensFor("stories", [story(GONE), story(over)], ["owner"], JSON.stringify(over));
    }
    await opensFor("stories", [story(GONE), story({ owner_id: PEOPLE.stranger })], [], "another person's keeps nothing");
    await opensFor("stories", [...Array.from({ length: 60 }, () => story(GONE)), story({ state: "expired", ...ENDED })], ["owner"], "sixty that are gone");
  });
});

describe("how long the app may keep the address", () => {
  const until = (who: Person = "inCircle") => mediaAccessDeadline(w.client, PEOPLE[who], "post-media", PATH);
  const isUntil = async (rows: Row[], at: string | null, what: string) =>
    inBothOrders("stories", rows, async (order) => assert.equal(await until(), at === null ? null : Date.parse(at), `${what} ${order}`));
  const isOver = async (rows: Row[], what: string) =>
    inBothOrders("stories", rows, async (order) => assert.ok((await until())! <= Date.now(), `${what} ${order}`));

  it("an ended and a running story: until the running one ends", async () => {
    const runs = story({ expires_at: inHours(3) });
    for (const over of [ENDED, { state: "expired", ...ENDED }, { state: "deleted", deleted_at: inHours(-1) }, { state: "saved" }]) await isUntil([story(over), runs], runs.expires_at, JSON.stringify(over));
  });

  it("two running ones: until the first of them ends, because the later one may be for others", async () => {
    const [soon, late] = [story({ visibility: "circle_only", expires_at: inHours(1) }), story({ visibility: "trip_crew", trip_id: TRIP, expires_at: inHours(9) })];
    await isUntil([soon, late], soon.expires_at, "soon and late");
  });

  it("the app is told so with the address itself", async () => {
    await inBothOrders("stories", [story(ENDED), story({ expires_at: inHours(0.5) })], async (order) => {
      const r = await send("stranger", "POST", "/media/sign", { urls: [FILE] });
      assert.ok(r.body.signed[FILE], JSON.stringify(r.body));
      assert.ok(r.body.ttlSeconds > 1700 && r.body.ttlSeconds <= 1800, `${order}: ${r.body.ttlSeconds} seconds`);
    });
  });

  it("none runs: as long as the highlight, or no longer than now", async () => {
    const h = highlight({ visibility: "circle_only", expires_at: inHours(2) });
    const over = [story({ state: "saved", ...ENDED }), story({ state: "expired", expires_at: inHours(-3) })];
    await isOver(over, "no highlight");
    w.tables.highlights = [h];
    await isUntil(over, h.expires_at, "a highlight");
  });

  it("one that was deleted before its end does not lengthen one that is over", async () => {
    await isOver([story({ state: "deleted", deleted_at: inHours(-1), expires_at: inHours(20) }), story(ENDED)], "deleted and over");
  });

  it("too many to know them all: no longer than now", async () => {
    await isOver(Array.from({ length: 60 }, () => story()), "sixty");
  });

  it("a file in the story folder that names nobody: another person's story still ends it", async () => {
    const path = "stories/evening.jpg", at = inHours(3), untilFor = () => mediaAccessDeadline(w.client, PEOPLE.inCircle, "post-media", path);
    const [own, theirs] = [story({ media_url: `post-media/${path}`, owner_id: PEOPLE.inCircle, expires_at: inHours(1) }), story({ media_url: `post-media/${path}`, expires_at: at })];
    await inBothOrders("stories", [own, theirs], async (order) => assert.equal(await untilFor(), Date.parse(at), order));
    await inBothOrders("stories", [own], async () => assert.equal(await untilFor(), null, "one's own story ends nothing"));
  });
});

/** The ways the owner can use the photo, each with the people it shows it to. */
const USES: Record<string, { put(): void; people: Person[] }> = {
  "a private post that lists it": { put: () => { (w.tables.posts ??= []).push(post({ visibility: "private" })); }, people: ["owner"] },
  "a private post it is attached to": { put: () => attach({ visibility: "private" }), people: ["owner"] },
  "a trip's post that lists it": { put: () => { (w.tables.posts ??= []).push(post({ visibility: "trip_only", trip_id: TRIP })); }, people: ["owner", "onTrip"] },
  "a trip's post it is attached to": { put: () => attach({ visibility: "trip_only", trip_id: TRIP }), people: ["owner", "onTrip"] },
  "a message": { put: () => { w.tables.messages = [{ ...message(CHAT_A), created_at: inHours(-2) }]; }, people: ["owner", "inChatA"] },
  "a public story": { put: () => { (w.tables.stories ??= []).push(story()); }, people: NOT_BLOCKED },
  "a story for the circle": { put: () => { (w.tables.stories ??= []).push(story({ visibility: "circle_only" })); }, people: ["owner", "inCircle"] },
  "a public highlight": { put: () => { (w.tables.highlights ??= []).push(highlight()); }, people: NOT_BLOCKED },
  "a highlight for the circle": { put: () => { (w.tables.highlights ??= []).push(highlight({ visibility: "circle_only" })); }, people: ["owner", "inCircle"] },
  "a memory for one person": { put: () => remember("custom", [PEOPLE.stranger]), people: ["owner", "stranger"] },
  "a memory in the passport": { put: () => { w.tables.passport_memories = [{ id: randomUUID(), user_id: OWNER, status: "active", visibility: "public", photo_url: FILE }]; }, people: NOT_BLOCKED },
  "the cover of a trip": { put: () => { w.tables.trips![0]!.cover_url = FILE; }, people: ["owner", "onTrip"] },
};
/** A post of the owner that holds the file as the app stores it today: an attachment, and nothing in the list. */
function attach(over: Row = {}, on: Row = {}): void {
  const p = post({ media_urls: [], ...over });
  (w.tables.posts ??= []).push(p);
  (w.tables.post_media ??= []).push({ id: randomUUID(), post_id: p.id, user_id: OWNER, storage_bucket: "post-media", storage_path: PATH, public_url: FILE, moderation_status: "approved", processing_status: "ready", deleted_at: null, ...on });
}
const unused = () => {
  for (const table of ["posts", "post_media", "messages", "stories", "highlights", "memories", "memory_items", "passport_memories", "media_assets"]) w.tables[table] = [];
  w.tables.trips![0]!.cover_url = null;
};
const names = Object.keys(USES);

describe("uses of different kinds", () => {
  it("each alone opens it for its own people", async () => {
    for (const name of names) {
      unused();
      USES[name]!.put();
      assert.deepEqual(await whoGets(), USES[name]!.people, name);
    }
  });

  for (const [i, one] of names.entries()) {
    it(`${one}: together with any other use, for the people of both`, async () => {
      for (const other of names.slice(i + 1)) {
        // A story that is not shown to somebody has always closed the cover to them (highlightFileAudience.test.ts).
        if (one === "a story for the circle" && other === "the cover of a trip") continue;
        unused();
        USES[one]!.put(); USES[other]!.put();
        const people = EVERYONE.filter((who) => USES[one]!.people.includes(who) || USES[other]!.people.includes(who));
        assert.deepEqual(await whoGets(), people, `and ${other}`);
      }
    });
  }

  it("a use that cannot be read opens nothing, and leaves the others to decide", async () => {
    for (const other of ["a story for the circle", "a highlight for the circle"]) {
      unused();
      USES["a message"]!.put(); USES[other]!.put();
      assert.deepEqual(await whoGets(), ["owner", "inChatA", "inCircle"], `control: ${other}`);
      w.readErrors.message_thread_members = DOWN;
      assert.deepEqual(await whoGets(), ["owner", "inCircle"], other);
      delete w.readErrors.message_thread_members;
    }
  });

  const everyOther = () => { for (const name of names) if (!name.includes("post")) USES[name]!.put(); };

  it("a post that was taken down, deleted or not released yet closes every other use", async () => {
    unused(); everyOther();
    assert.deepEqual(await whoGets(), NOT_BLOCKED, "control");
    for (const over of [{ status: "removed" }, { deleted_at: inHours(-1) }, { post_status: "pending_delay" }]) {
      for (const hold of [() => { w.tables.posts!.push(post(over)); }, () => attach(over)]) {
        unused(); everyOther(); hold();
        assert.deepEqual(await whoGets(), ["owner"], `${JSON.stringify(over)}, ${w.tables.post_media!.length ? "attached" : "listed"}`);
        USES["a private post that lists it"]!.put(); USES["a private post it is attached to"]!.put();
        assert.deepEqual(await whoGets(), ["owner"], `${JSON.stringify(over)}, beside private posts`);
      }
    }
  });

  it("a post it is attached to that cannot be read closes every other use: it may have been taken down", async () => {
    unused(); everyOther(); attach({ visibility: "private" });
    w.readErrors.posts = DOWN;
    assert.deepEqual(await whoGets(), ["owner"]);
    delete w.readErrors.posts;
    assert.deepEqual(await whoGets(), NOT_BLOCKED, "control");
  });

  it("more posts than are read close every other use: one of the rest may have been taken down", async () => {
    unused(); everyOther();
    w.tables.posts = Array.from({ length: 60 }, () => post({ visibility: "private" }));
    assert.deepEqual(await whoGets(), ["owner"]);
  });

  it("a story a moderator removed closes the highlight, the memory and the cover beside a private post too", async () => {
    for (const held of ["a private post that lists it", "a private post it is attached to"]) {
      unused(); everyOther();
      w.tables.messages = [];
      USES[held]!.put();
      w.tables.stories = [story({ state: "removed" })];
      assert.deepEqual(await whoGets(), ["owner"], held);
    }
  });

  it("a rejected, flagged or unready file is closed in every use at once", async () => {
    const all = () => { unused(); for (const name of names) USES[name]!.put(); };
    all();
    assert.deepEqual(await whoGets(), NOT_BLOCKED, "control");
    for (const [over, left] of [[{ moderation_status: "rejected" }, []], [{ moderation_status: "flagged" }, ["owner"]], [{ processing_status: "processing" }, ["owner"]]] as Array<[Row, Person[]]>) {
      all();
      attach({ visibility: "private" }, over);
      assert.deepEqual(await whoGets(), left, JSON.stringify(over));
    }
  });
});

describe("a file that is closed for everybody stays closed", () => {
  const opened: Array<[table: string, rows: () => Row[], people: Person[]]> = [
    ["posts", () => [post({ visibility: "private" }), post()], NOT_BLOCKED],
    ["messages", () => [message(CHAT_A), message(CHAT_B)], ["owner", "inChatA", "inChatB"]],
    ["stories", () => [story(ENDED), story()], NOT_BLOCKED],
  ];
  for (const [table, rows, people] of opened) {
    it(`rejected, flagged, withdrawn or not ready, whatever ${table} name it`, async () => {
      const holder = post({ author_id: PEOPLE.stranger, media_urls: [] }); // the post of the attachment below, which decides nothing about the owner's file
      const asked = table === "posts" ? [...rows(), holder] : rows();
      if (table !== "posts") w.tables.posts = [holder];
      await opensFor(table, asked, people, "control");
      const asset = { id: randomUUID(), owner_user_id: OWNER, storage_bucket: "post-media", storage_path: PATH, moderation_status: "active", deleted_at: null };
      for (const over of [{ moderation_status: "rejected" }, { moderation_status: "removed" }, { deleted_at: inHours(-1) }]) {
        w.tables.media_assets = [{ ...asset, ...over }];
        await opensFor(table, asked, [], JSON.stringify(over));
      }
      w.tables.media_assets = [];
      const attached = { id: randomUUID(), post_id: holder.id, user_id: OWNER, storage_bucket: "post-media", storage_path: PATH, public_url: FILE, moderation_status: "approved", processing_status: "ready", deleted_at: null };
      for (const [over, left] of [[{}, people], [{ moderation_status: "rejected" }, []], [{ moderation_status: "flagged" }, ["owner"]], [{ processing_status: "processing" }, ["owner"]]] as Array<[Row, Person[]]>) {
        w.tables.post_media = [{ ...attached, ...over }];
        await opensFor(table, asked, left, `attached, ${JSON.stringify(over)}`);
      }
    });
  }
});

describe("a read that fails opens nothing", () => {
  const cases: Array<[unread: string, table: string, rows: () => Row[], who: Person]> = [
    ["posts", "posts", () => [post({ visibility: "private" }), post()], "stranger"],
    ["blocks", "posts", () => [post({ visibility: "private" }), post()], "stranger"],
    ["messages", "messages", () => [message(CHAT_A), message(CHAT_B)], "inChatB"],
    ["message_thread_members", "messages", () => [message(CHAT_A), message(CHAT_B)], "inChatB"],
    ["message_threads", "messages", () => [message(CHAT_A), message(CHAT_B)], "inChatB"],
    ["stories", "stories", () => [story(ENDED), story()], "stranger"],
    ["circle_memberships", "stories", () => [story(ENDED), story({ visibility: "circle_only" })], "inCircle"],
  ];
  for (const [unread, table, rows, who] of cases) {
    it(`${unread}, for ${table}`, async () => {
      const asked = rows();
      w.readErrors[unread] = DOWN;
      await inBothOrders(table, asked, async (order) => assert.equal(await gets(who), false, order));
      delete w.readErrors[unread]; // the control comes last: whose chat a thread is, is read once and then remembered
      await inBothOrders(table, asked, async (order) => assert.equal(await gets(who), true, `control, ${order}`));
    });
  }
});
