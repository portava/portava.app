/**
 * A word with # goes to a list for everybody: it is suggested while typing, counted, and shown in "trending near". So a
 * word is recorded only when everybody may read the words it stands in. A word typed into a private chat, or into a post
 * for a few people, must not reach that list. And somebody named in a comment hears of it only while the post is open to them.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { at, idOf, person, readersWorld, serveRoutes, type ReadersWorld, type Routes } from "./helpers/readersWorld.js";
import { processTagging } from "../services/tagging/TaggingService.js";

const ANNA = person(1), BEN = person(2), SAM = person(3), POST = idOf("b", 1), COMMENT = idOf("c", 1), THREAD = idOf("d", 1);
let w: ReadersWorld, routes: Routes;
before(async () => { routes = await serveRoutes(["hashtags", "messaging"]); });
after(() => routes.close());

function world(post: Record<string, unknown> = {}) {
  w = readersWorld({ anna: ANNA, ben: BEN, sam: SAM });
  for (const table of ["hashtags", "hashtag_usage", "tags", "user_hashtag_follows"]) w.tables[table] ??= [];
  w.add("posts", { id: POST, author_id: ANNA, content: "x", visibility: "public", status: "active", post_status: "published", trip_id: null, deleted_at: null, created_at: at(-2), ...post });
  w.add("posts_comments", { id: COMMENT, post_id: POST, user_id: SAM, body: "x", parent_comment_id: null, deleted_at: null, created_at: at(-1) });
  w.functions.upsert_hashtag_usage_and_increment = (a) => {
    w.add("hashtag_usage", { hashtag_id: a.p_hashtag_id, source_type: a.p_source_type, source_id: a.p_source_id, author_id: a.p_author_id, city: a.p_city });
    return { data: true, error: null };
  };
}
beforeEach(() => world());
const write = (sourceType: "post" | "comment" | "message", authorId: string, content = "only between us #lanternsecret") =>
  processTagging({ db: w.client as any, authorId, sourceType, sourceId: sourceType === "post" ? POST : sourceType === "comment" ? COMMENT : idOf("e", 1), content, city: "Da Nang", country: "Vietnam" });
const recorded = () => [...w.tables.hashtags!.map((h) => h.slug), ...w.tables.hashtag_usage!.map((u) => u.source_type)];

describe("a word with #", () => {
  it("control: is recorded from a post for everybody and from a comment on it", async () => {
    await write("post", ANNA);
    assert.deepEqual(recorded(), ["lanternsecret", "post"]);
    world();
    await write("comment", SAM);
    assert.deepEqual(recorded(), ["lanternsecret", "comment"]);
  });

  it("is never recorded from a message, and nobody is offered it", async () => {
    w.add("message_threads", { id: THREAD, thread_type: "direct", status: "active", trip_id: null, circle_owner_id: null, is_e2ee: false, created_at: at(-50) });
    for (const user_id of [ANNA, BEN]) w.add("message_thread_members", { thread_id: THREAD, user_id, role: "member", joined_at: at(-50), left_at: null });
    w.friends(ANNA, BEN);
    const sent = await routes.call("anna", `/api/threads/${THREAD}/messages`, "POST", { body: "only between us #lanternsecret" });
    assert.equal(sent.status, 201, sent.text);
    await new Promise((done) => setTimeout(done, 100));
    assert.deepEqual(recorded(), []);
    const offered = await routes.call("sam", "/api/hashtags/suggestions?q=lantern");
    assert.equal(offered.status, 200);
    assert.equal(offered.text.includes("lanternsecret"), false);
  });

  for (const [name, post] of [
    ["for its author only", { visibility: "private" }], ["for followers", { visibility: "followers" }], ["for a trip", { visibility: "trip_only", trip_id: idOf("d", 9) }],
    ["still waiting to be published", { post_status: "pending_location_exit" }], ["taken away", { status: "deleted" }],
  ] as const) it(`is not recorded from a post ${name}, nor from a comment on it`, async () => {
    world(post);
    await write("post", ANNA); await write("comment", SAM);
    assert.deepEqual(recorded(), []);
  });

  it("is not recorded while the account of the author is private or closed", async () => {
    for (const closed of [{ is_private: true }, { account_status: "banned" }]) {
      world(); Object.assign(w.profile(ANNA), closed);
      await write("post", ANNA); await write("comment", SAM);
      assert.deepEqual(recorded(), []);
    }
    world(); w.profile(SAM).is_private = true;
    await write("comment", SAM);
    assert.deepEqual(recorded(), [], "a comment of a private account");
  });

  it("is not recorded when the post cannot be read", async () => {
    w.tables.posts = [];
    await write("post", ANNA); await write("comment", SAM);
    assert.deepEqual(recorded(), []);
  });
});

describe("somebody named in a comment", () => {
  const named = async () => write("comment", SAM, "ask @ben about the house");
  it("control: hears of it while the post is open to them", async () => { assert.deepEqual(await named(), [BEN]); });
  it("hears nothing once the post is closed to them", async () => {
    const told: string[] = [];
    for (const [name, close] of [
      ["the author blocked them", () => w.block(ANNA, BEN)], ["they blocked the author", () => w.block(BEN, ANNA)],
      ["the account of the author is private", () => { w.profile(ANNA).is_private = true; }],
      ["the post is for followers, and they follow only who wrote the comment", () => { w.tables.posts![0]!.visibility = "followers"; w.follow(BEN, SAM); }],
    ] as const) { world(); close(); if ((await named()).length > 0) told.push(name); }
    assert.deepEqual(told, []);
  });
});
