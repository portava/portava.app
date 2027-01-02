/**
 * Somebody who was given back only the record of an ended trip is not on that
 * trip now.
 *
 * After a successful appeal about a trip that has ended, a place comes back as
 * `trip_members.status = 'accepted'` with `permissions.access =
 * 'retained_record_only'`. Posts and events for the trip's people, the crew's
 * part of a passport and "you share a trip, so you may write to each other"
 * counted such a place as a full one. These tests ask the real routes, for that
 * person and for the people on the other side.
 *
 * Every door is asked by the trip's organizer, by the restored person, by
 * somebody who left, and by the restored person again once the place is a full
 * one. The last answer is what every door gave before the repair, so a door that
 * forgets the rule fails here.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripRecordAudience.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { RETAINED_RECORD_ONLY_MESSAGE } from "../lib/tripTrustGate.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

type Row = Record<string, any>;
type Answer = { status: number; body: any };

const person = (n: number) => `a9000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const PEOPLE = {
  organizer: person(1),
  crew: person(2), // wrote the post and holds the event
  restored: person(3),
  left: person(4),
  stranger: person(5),
} as const;
type Person = keyof typeof PEOPLE;

const TRIP = "a9000000-0000-4000-b000-000000000001";
const id = (n: number) => `a9000000-0000-4000-c000-${String(n).padStart(12, "0")}`;
const POST = id(1), OWN_POST = id(2), OPEN_POST = id(3), COMMENT = id(20), OWN_POST_COMMENT = id(21);
const EVENT = id(30), OWN_EVENT = id(31), STAMP_FILE = `${PEOPLE.crew}/clip.jpg`;
const inHours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();

let w: OwnedFilesWorld;
let server: http.Server;
let base = "";

const seatOf = (who: Person): Row => w.tables.trip_members!.find((m) => m.user_id === PEOPLE[who])!;
/** The place this person would have if they had never been removed. */
const fullPlace = () => { seatOf("restored").permissions = {}; };
const onlyTheRecord = () => { seatOf("restored").permissions = { access: "retained_record_only", restored_by_appeal: "appeal-1" }; };

const post = (postId: string, author: Person, over: Row = {}): Row => ({
  id: postId, author_id: PEOPLE[author], content: "Our last evening", visibility: "trip_only", status: "active", post_status: "published",
  trip_id: TRIP, deleted_at: null, media_urls: [], created_at: inHours(-2), comments_setting: "everyone", sharing_disabled: false,
  reposting_disabled: false, original_language: "pt", ...over,
});
const comment = (commentId: string, postId: string, author: Person): Row => ({
  id: commentId, post_id: postId, user_id: PEOPLE[author], body: "What a night", parent_comment_id: null, created_at: inHours(-1),
  updated_at: null, deleted_at: null, original_language: "pt",
});
const event = (eventId: string, host: Person, over: Row = {}): Row => ({
  id: eventId, host_id: PEOPLE[host], title: "Farewell dinner", state: "open", visibility: "trip", trip_id: TRIP, circle_id: null,
  starts_at: inHours(48), ends_at: inHours(50), going_count: 0, original_language: "pt", ...over,
});

beforeEach(() => {
  _resetRateLimit();
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  // The recording stamp of a post is read by a database function; the rest of the world answers over HTTP.
  const rpc = w.client.rpc.bind(w.client);
  (w.client as any).rpc = (name: string, args: any) => (name === "read_recording_capture"
    ? Promise.resolve({ data: [{ id: id(90), target_type: args.p_type, target_id: args.p_target, storage_path: STAMP_FILE, captured_at: inHours(-3), started_at: inHours(-3), issued_at: inHours(-2) }], error: null })
    : rpc(name as never, args));
  const everyone = Object.entries(PEOPLE) as Array<[Person, string]>;
  for (const [name, userId] of everyone) w.tokens[name] = userId;
  w.tables.feature_flags = ["wall_enabled"].map((flag) => ({ flag, enabled: true }));
  w.tables.profiles = everyone.map(([name, userId]) => ({
    id: userId, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: name, username: name, name,
    avatar_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z", verified: false,
  }));
  w.tables.trips = [{
    id: TRIP, owner_id: PEOPLE.organizer, status: "completed", title: "Lisbon", visibility: "private", destination_city: "Lisbon",
    destination_country: "Portugal", start_date: "2026-09-01", end_date: "2026-09-05", timezone: null, show_on_profile: true, show_exact_dates: true,
  }];
  const seat = (who: Person, role: string, status: string): Row => ({ trip_id: TRIP, user_id: PEOPLE[who], role, status, permissions: {} });
  w.tables.trip_members = [seat("organizer", "owner", "accepted"), seat("crew", "member", "accepted"), seat("restored", "member", "accepted"), seat("left", "member", "left")];
  onlyTheRecord();
  w.tables.posts = [post(POST, "crew"), post(OWN_POST, "restored"), post(OPEN_POST, "crew", { visibility: "public", comments_setting: "trip_crew" })];
  w.tables.posts_comments = [comment(COMMENT, POST, "crew"), comment(OWN_POST_COMMENT, OWN_POST, "crew")];
  w.tables.events = [event(EVENT, "crew"), event(OWN_EVENT, "restored")];
  w.tables.event_saves = everyone.map(([, userId]) => ({ user_id: userId, event_id: EVENT, saved_at: inHours(-1) }));
  w.tables.collections = everyone.map(([, userId], i) => ({ id: id(60 + i), owner_id: userId }));
  w.tables.collection_items = everyone.flatMap((_, i) => [["post", POST], ["event", EVENT]].map(([type, entity], n) => ({
    id: id(70 + i * 2 + n), collection_id: id(60 + i), entity_type: type, entity_id: entity, saved_at: inHours(-1),
  })));
  // Everybody follows the author, so that the Wall has something to look through.
  w.tables.user_follows = everyone.filter(([name]) => name !== "crew").map(([, userId]) => ({ follower_id: userId, following_id: PEOPLE.crew }));
  // Nobody can be written to except by somebody they are on a trip with.
  w.tables.user_message_settings = everyone.map(([, userId]) => ({
    user_id: userId, message_privacy: "trip_members", allow_message_requests: false, allow_trip_member_messages: true, allow_circle_member_messages: true,
  }));
  _setTestClient(w.client, true);
});

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  for (const name of ["posts", "events", "contentStamps", "contentTranslation", "engagement", "passport", "messaging", "interactionContext", "collections", "wall", "postcards", "recordingCaptureStamps"]) {
    app.use("/api", (await import(`../routes/${name}.js`)).default);
  }
  app.use(globalErrorHandler);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => { server.closeAllConnections(); server.close(); _clearTestClient(); });

async function call(who: Person, method: string, path: string, body?: unknown): Promise<Answer> {
  const r = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const get = (who: Person, path: string) => call(who, "GET", path);
const said = (label: string, r: Answer) => `${label}: ${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`;

/** What each of them gets from one door: the crew in, the restored record out as somebody who left, and in with a full place. */
async function onlyForTheTripsPeople(label: string, opens: (who: Person) => Promise<boolean>): Promise<void> {
  assert.equal(await opens("organizer"), true, `${label}: the organizer`);
  assert.equal(await opens("left"), false, `${label}: somebody who left`);
  onlyTheRecord();
  assert.equal(await opens("restored"), false, `${label}: only a restored record`);
  fullPlace();
  assert.equal(await opens("restored"), true, `${label}: control, the same person with a full place`);
  onlyTheRecord();
}
const written = (table: string, who: Person, match: Row = {}): number =>
  (w.tables[table] ?? []).filter((r) => (r.user_id ?? r.author_id) === PEOPLE[who] && Object.entries(match).every(([k, v]) => r[k] === v)).length;

describe("a post for the trip's people", () => {
  it("opens, with everything under it, for who is on the trip now", async () => {
    const reads: Array<[string, string]> = [
      ["the post", `/posts/${POST}`],
      ["the check before sharing", `/posts/${POST}?check=share`],
      ["its comments", `/posts/${POST}/comments`],
      ["the answers to a comment", `/posts/${POST}/comments/${COMMENT}/replies`],
      ["its reactions", `/posts/${POST}/reactions`],
      ["who is writing", `/posts/${POST}/comments/typing`],
      ["who liked it", `/engagement/likes?targetType=post_like&targetId=${POST}`],
      ["who liked a comment", `/engagement/likes?targetType=comment_like&targetId=${COMMENT}`],
      ["its translation", `/content/post/${POST}/translation?lang=pt`],
      ["the translation of a comment", `/content/comment/${COMMENT}/translation?lang=pt`],
    ];
    for (const [label, path] of reads) await onlyForTheTripsPeople(label, async (who) => (await get(who, path)).status === 200);
  });

  it("is in the lists of who is on the trip now", async () => {
    await onlyForTheTripsPeople("the trip's posts", async (who) => {
      const r = await get(who, `/trips/${TRIP}/posts`);
      assert.equal(r.status, 200, said(who, r));
      const seen = r.body.posts.map((p: Row) => p.id);
      assert.ok(seen.includes(OPEN_POST), "what is public stays for everybody");
      assert.equal(r.body.isMember, seen.includes(POST), "the app offers to add a post to the same people");
      return seen.includes(POST);
    });
    await onlyForTheTripsPeople("the Wall", async (who) => {
      const r = await get(who, "/wall?mode=following");
      assert.equal(r.status, 200, said(who, r));
      const shown = JSON.stringify(r.body.items);
      assert.ok(shown.includes(OPEN_POST), "the Wall has the public one, so it did look");
      return shown.includes(POST);
    });
    await onlyForTheTripsPeople("a collection", async (who) => {
      const r = await get(who, `/users/me/collections/${id(60 + Object.keys(PEOPLE).indexOf(who))}/items`);
      const item = r.body.items.find((i: Row) => i.entityId === POST);
      assert.ok(item, "the bookmark itself stays");
      return JSON.stringify(item).includes("Our last evening");
    });
  });

  it("takes a like, a comment, a reaction, a bookmark, a share and a stamp from who is on the trip now", async () => {
    const acts: Array<[string, string, string, unknown, string, Row]> = [
      ["a like", "POST", `/posts/${POST}/like`, undefined, "content_stamps", { entity_id: POST }],
      ["a stamp", "POST", "/stamps", { entityType: "post", entityId: POST }, "content_stamps", { entity_id: POST, entity_type: "post" }],
      ["a stamp on its picture", "POST", "/stamps", { entityType: "media", entityId: POST }, "content_stamps", { entity_id: POST, entity_type: "post" }], // kept as the post's one stamp
      ["a comment", "POST", `/posts/${POST}/comments`, { body: "Me too" }, "posts_comments", { post_id: POST, parent_comment_id: undefined }],
      ["an answer", "POST", `/posts/${POST}/comments/${COMMENT}/replies`, { body: "Me too" }, "posts_comments", { parent_comment_id: COMMENT }],
      ["a like on a comment", "POST", `/posts/${POST}/comments/${COMMENT}/like`, undefined, "comment_likes", { comment_id: COMMENT }],
      ["a reaction", "POST", `/posts/${POST}/reactions`, { emoji: "❤️" }, "post_reactions", { post_id: POST }],
      ["a bookmark", "POST", `/posts/${POST}/save`, undefined, "post_saves", { post_id: POST }],
      ["a share", "POST", `/posts/${POST}/share`, { target: "copy_link" }, "post_shares", { post_id: POST }],
      ["a comment only the trip's crew may write", "POST", `/posts/${OPEN_POST}/comments`, { body: "Hello" }, "posts_comments", { post_id: OPEN_POST }],
      ["an answer only the trip's crew may write", "POST", `/posts/${OPEN_POST}/comments/${id(22)}/replies`, { body: "Hello" }, "posts_comments", { post_id: OPEN_POST, parent_comment_id: id(22) }],
    ];
    w.tables.posts_comments!.push(comment(id(22), OPEN_POST, "crew"));
    for (const [label, method, path, body, table, match] of acts) {
      await onlyForTheTripsPeople(label, async (who) => {
        w.tables[table] = (w.tables[table] ?? []).filter((r) => r.user_id === PEOPLE.crew);
        const r = await call(who, method, path, body);
        const there = written(table, who, match) > 0;
        assert.equal(there, r.status < 300, said(`${label}, ${who}: the answer says what was stored`, r));
        return there;
      });
    }
  });

  it("does not announce somebody's writing who may not comment", async () => {
    const typing = (who: Person, postId: string) => call(who, "POST", `/posts/${postId}/comments/typing`, { typing: true });
    await onlyForTheTripsPeople("writing under the trip's post", async (who) => (await typing(who, POST)).status === 200);
    await onlyForTheTripsPeople("writing where only the crew may comment", async (who) => (await typing(who, OPEN_POST)).status === 200);
    // The count beside a post asks again who may still comment.
    fullPlace();
    assert.equal((await typing("restored", OPEN_POST)).status, 200);
    const counted = async () => (await get("organizer", `/posts/${OPEN_POST}/comments/typing`)).body.typingCount;
    const before = await counted();
    onlyTheRecord();
    assert.equal(await counted(), before - 1);
  });

  it("tells only who is on the trip now that they were mentioned in it", async () => {
    const { processTagging } = await import("../services/tagging/TaggingService.js");
    for (const [sourceType, sourceId] of [["post", POST], ["comment", COMMENT]] as const) {
      await onlyForTheTripsPeople(`mentioned in a ${sourceType}`, async (who) => {
        w.tables.content_tags = []; w.tables.tags = [];
        const told = await processTagging({ db: w.client as any, authorId: PEOPLE.crew, sourceType, sourceId, content: `with @${who}` });
        return told.includes(PEOPLE[who]);
      });
    }
  });

  it("shows its recording stamp to who is on the trip now", async () => {
    w.files.add(`post-media/${STAMP_FILE}`);
    w.tables.media_assets = [{ id: id(91), owner_user_id: PEOPLE.crew, storage_bucket: "post-media", storage_path: STAMP_FILE, moderation_status: "approved", processing_status: "ready", visibility: "public" }];
    // The file check has the rule already; an open post with the same picture lets this door be asked on its own.
    w.tables.posts!.push(post(id(4), "crew", { visibility: "public", media_urls: [`post-media/${STAMP_FILE}`] }));
    await onlyForTheTripsPeople("the recording stamp", async (who) => {
      const r = await get(who, `/capture-stamps/post/${POST}`);
      assert.equal(r.status, 200, said(who, r));
      return r.body.stamp !== null;
    });
  });

  it("is written by who is on the trip now: a post or a postcard on the trip of a restored record is refused, and nothing is stored", async () => {
    for (const [path, body] of [
      ["/posts", { content: "One more", tripId: TRIP, visibility: "trip_only" }],
      ["/posts", { content: "One more", tripId: TRIP, visibility: "public" }],
      ["/postcards", { caption: "One more", tripId: TRIP, visibility: "trip_only" }],
    ] as const) {
      onlyTheRecord();
      const stored = w.tables.posts!.length;
      const refused = await call("restored", "POST", path, body);
      assert.equal(refused.status, 403, said(path, refused));
      assert.deepEqual(refused.body, { error: "trip_record_read_only", message: RETAINED_RECORD_ONLY_MESSAGE });
      assert.equal(w.tables.posts!.length, stored, "nothing was stored");
      const elsewhere = await call("restored", "POST", path, { ...body, tripId: undefined, visibility: "public" });
      assert.equal(elsewhere.status, 201, said("without the trip", elsewhere));
      fullPlace();
      assert.equal((await call("restored", "POST", path, body)).status, 201, "control, with a full place");
      assert.equal(w.tables.posts!.filter((p) => p.author_id === PEOPLE.restored && p.trip_id === TRIP && p.id !== OWN_POST).length, 1);
      w.tables.posts = w.tables.posts!.slice(0, 3);
    }
  });
});

describe("what is their own stays theirs", () => {
  it("their own post for the trip opens for them, with what is under it", async () => {
    for (const path of [`/posts/${OWN_POST}`, `/posts/${OWN_POST}/comments`, `/posts/${OWN_POST}/comments/${OWN_POST_COMMENT}/replies`, `/posts/${OWN_POST}/reactions`, `/posts/${OWN_POST}/comments/typing`, `/content/post/${OWN_POST}/translation?lang=pt`]) {
      const r = await get("restored", path);
      assert.equal(r.status, 200, said(path, r));
    }
    assert.equal((await get("restored", `/posts/${OWN_POST}/comments`)).body.comments.length, 1);
    const listed = (await get("restored", `/trips/${TRIP}/posts`)).body.posts.map((p: Row) => p.id).sort();
    assert.deepEqual(listed, [OWN_POST, OPEN_POST], "and it is in the trip's posts, beside what is public");
  });

  it("but they do not share it or write under it any more", async () => {
    assert.equal((await get("restored", `/posts/${OWN_POST}?check=share`)).body.canShare, false);
    for (const [path, body, table] of [
      [`/posts/${OWN_POST}/share`, { target: "copy_link" }, "post_shares"],
      [`/posts/${OWN_POST}/comments`, { body: "Hello" }, "posts_comments"],
      [`/posts/${OWN_POST}/comments/typing`, { typing: true }, null],
    ] as const) {
      onlyTheRecord();
      const r = await call("restored", "POST", path, body);
      assert.equal(r.status, 403, said(path, r));
      if (table) assert.equal(written(table, "restored"), 0);
      fullPlace();
      assert.ok((await call("restored", "POST", path, body)).status < 300, `control: ${path}`);
      if (table) assert.equal(written(table, "restored"), 1);
    }
  });

  it("they can take back what they did when they were on the trip", async () => {
    fullPlace();
    await call("restored", "POST", `/posts/${POST}/like`);
    await call("restored", "POST", `/posts/${POST}/save`);
    await call("restored", "POST", `/posts/${POST}/reactions`, { emoji: "❤️" });
    await call("restored", "POST", `/posts/${POST}/comments/${COMMENT}/like`);
    const tables = ["content_stamps", "post_saves", "post_reactions", "comment_likes"];
    assert.deepEqual(tables.map((t) => written(t, "restored")), [1, 1, 1, 1]);
    onlyTheRecord();
    for (const path of ["like", "save", "reactions", `comments/${COMMENT}/like`]) {
      const r = await call("restored", "DELETE", `/posts/${POST}/${path}`);
      assert.equal(r.status, 200, said(path, r));
    }
    assert.deepEqual(tables.map((t) => written(t, "restored")), [0, 0, 0, 0]);
  });

  it("the other side: a post they left on the trip still opens for the trip's people, as one of somebody who left does", async () => {
    w.tables.posts!.push(post(id(5), "left"));
    for (const postId of [OWN_POST, id(5)]) {
      assert.equal((await get("crew", `/posts/${postId}`)).status, 200);
      assert.equal((await get("stranger", `/posts/${postId}`)).status, 404);
    }
  });
});

describe("an event for the trip's people", () => {
  it("opens for who is on the trip now", async () => {
    await onlyForTheTripsPeople("the event", async (who) => {
      const r = await get(who, `/events/${EVENT}`);
      assert.equal(r.status, 200, said(who, r));
      if (r.body.locked) assert.deepEqual(r.body, { locked: true, eventId: EVENT }, "a closed event says nothing about itself");
      return r.body.title === "Farewell dinner";
    });
    await onlyForTheTripsPeople("their saved events", async (who) => (await get(who, "/events/saved")).body.events.some((e: Row) => e.id === EVENT));
    await onlyForTheTripsPeople("a collection", async (who) => JSON.stringify((await get(who, `/users/me/collections/${id(60 + Object.keys(PEOPLE).indexOf(who))}/items`)).body).includes("Farewell dinner"));
    await onlyForTheTripsPeople("its translation", async (who) => (await get(who, `/content/event/${EVENT}/translation?lang=pt`)).status === 200);
  });

  it("takes an answer, a seat and a stamp from who is on the trip now", async () => {
    const acts: Array<[string, string, unknown, string, Row]> = [
      ["an answer", `/events/${EVENT}/rsvp`, { status: "going" }, "event_rsvps", { event_id: EVENT }],
      ["a seat", `/events/${EVENT}/join`, undefined, "event_rsvps", { event_id: EVENT }],
      ["a stamp", "/stamps", { entityType: "event", entityId: EVENT }, "content_stamps", { entity_id: EVENT }],
    ];
    for (const [label, path, body, table, match] of acts) {
      await onlyForTheTripsPeople(label, async (who) => {
        w.tables[table] = [];
        const r = await call(who, "POST", path, body);
        assert.equal(written(table, who, match) > 0, r.status < 300, said(`${label}, ${who}`, r));
        return written(table, who, match) > 0;
      });
    }
    // The place in a queue is asked in the same words.
    w.tables.feature_flags!.push({ flag: "events_waitlist_enabled", enabled: true });
    Object.assign(w.tables.events![0]!, { state: "waitlist", waitlist_enabled: true, max_attendees: 1 });
    assert.equal((await call("restored", "POST", `/events/${EVENT}/waitlist`)).status, 403);
  });

  it("is announced to who is on the trip now", async () => {
    const { whoMayHearOfEvent } = await import("../lib/eventViewAccess.js");
    const hears = async () => [...await whoMayHearOfEvent(w.client as any, EVENT, Object.values(PEOPLE))].sort();
    assert.deepEqual(await hears(), [PEOPLE.organizer, PEOPLE.crew]);
    fullPlace();
    assert.deepEqual(await hears(), [PEOPLE.organizer, PEOPLE.crew, PEOPLE.restored]);
  });

  it("the other side: the event a restored person holds stays theirs, and open to the trip's people", async () => {
    for (const who of ["restored", "crew", "organizer"] as const) {
      assert.equal((await get(who, `/events/${OWN_EVENT}`)).body.title, "Farewell dinner", who);
    }
    assert.equal((await get("left", `/events/${OWN_EVENT}`)).body.locked, true);
  });

  it("who helps to run it opens it whatever their place on the trip is", async () => {
    w.tables.event_roles = [{ event_id: EVENT, user_id: PEOPLE.restored, role: "co_host" }];
    assert.equal((await get("restored", `/events/${EVENT}`)).body.title, "Farewell dinner");
  });
});

describe("a memory for the trip's people", () => {
  it("takes a stamp from who is on the trip now", async () => {
    w.tables.memories = [{ id: id(50), owner_id: PEOPLE.crew, state: "published", visibility: "trip_crew", trip_id: TRIP, allowed_user_ids: [], hidden_user_ids: [] }];
    await onlyForTheTripsPeople("a stamp on it", async (who) => {
      w.tables.content_stamps = [];
      const r = await call(who, "POST", "/stamps", { entityType: "memory", entityId: id(50) });
      assert.equal(written("content_stamps", who) > 0, r.status < 300, said(who, r));
      return written("content_stamps", who) > 0;
    });
  });
});

describe("the part of a passport for the trip's people", () => {
  const passport = async (viewer: Person, owner: Person) => {
    const r = await get(viewer, `/passport/${PEOPLE[owner]}/projection`);
    assert.equal(r.status, 200, said(`${viewer} reads ${owner}`, r));
    return r.body.projection;
  };
  beforeEach(() => {
    w.tables.passport_stamps = (["crew", "restored", "organizer"] as const).flatMap((who, i) => ["trip_crew", "public"].map((visibility, n) => ({
      id: id(100 + i * 2 + n), user_id: PEOPLE[who], stamp_type: "city", city: `${visibility} city`, country: "Portugal", visibility, awarded_at: inHours(-90 * 24),
      verification_level: "gps", source_type: "gps", locked: false,
    })));
    w.tables.passport_visibility_preferences = Object.values(PEOPLE).map((userId) => ({ user_id: userId, stamps_visibility: "public", memories_visibility: "public" }));
  });

  it("opens between people who are both on a trip now, whoever of the two looks", async () => {
    for (const [viewer, owner, crewsView] of [
      ["restored", "crew", "trip_crew"], ["crew", "restored", "trip_crew"], ["restored", "organizer", "trip_host"], ["organizer", "restored", "trip_crew"],
    ] as const) {
      onlyTheRecord();
      const record = await passport(viewer, owner);
      assert.ok(!["trip_crew", "trip_host"].includes(record.viewerContext), `${viewer} reads ${owner}: ${record.viewerContext}`);
      assert.ok(!JSON.stringify(record).includes("trip_crew city"), "the stamp for the crew is not in it");
      fullPlace();
      const full = await passport(viewer, owner);
      assert.equal(full.viewerContext, crewsView, `control: ${viewer} reads ${owner}`);
      assert.ok(JSON.stringify(full).includes("trip_crew city"), "control: the stamp for the crew is there");
    }
    assert.equal((await passport("organizer", "crew")).viewerContext, "trip_crew", "between the others nothing changed");
  });

  it("a second trip they are both on now still counts, and lends nothing of the first", async () => {
    const SECOND = "a9000000-0000-4000-b000-000000000002";
    w.tables.trips!.push({ ...w.tables.trips![0], id: SECOND, owner_id: PEOPLE.crew, title: "Porto", status: "active" });
    for (const who of ["organizer", "crew", "restored"] as const) w.tables.trip_members!.push({ ...seatOf(who), trip_id: SECOND, role: "member", permissions: {} });
    for (const [from, to] of [["restored", "organizer"], ["organizer", "restored"]] as const) {
      assert.equal((await get(from, `/users/${PEOPLE[to]}/message-permission`)).body.verdict, "allowed", `${from} to ${to}`);
      assert.equal((await get(from, `/users/${PEOPLE[to]}/interaction-context`)).body.canMessage, true, `${from} to ${to}`);
    }
    // The organizer runs the first trip only, and on that one the two are not together now.
    assert.equal((await passport("restored", "organizer")).viewerContext, "trip_crew");
    fullPlace();
    assert.equal((await passport("restored", "organizer")).viewerContext, "trip_host", "control: together on the organizer's trip as well");
    seatOf("organizer").permissions = { access: "retained_record_only" };
    assert.equal((await passport("restored", "organizer")).viewerContext, "trip_crew", "nor when the organizer is the one with only a record");
  });

  it("a trip that was opened again is not among the plans of somebody who only has its record", async () => {
    Object.assign(w.tables.trips![0]!, { status: "planning", visibility: "public", start_date: inHours(240).slice(0, 10), end_date: inHours(480).slice(0, 10) });
    const plans = async (viewer: Person) => JSON.stringify((await passport(viewer, "restored")).upcomingPlans);
    for (const viewer of ["stranger", "restored"] as const) {
      onlyTheRecord();
      assert.equal(await plans(viewer), "[]", viewer);
      fullPlace();
      assert.ok((await plans(viewer)).includes("Lisbon"), `control: ${viewer}`);
    }
  });
});

describe("who may write to whom", () => {
  beforeEach(() => { w.tables.user_follows = []; }); // a follow has a word of its own for how two people know each other

  it("sharing a trip opens a conversation between people who are both on it now, whoever starts", async () => {
    for (const [from, to] of [["restored", "crew"], ["crew", "restored"], ["restored", "organizer"], ["organizer", "restored"]] as const) {
      const label = `${from} to ${to}`;
      const ask = async () => ({
        permission: (await get(from, `/users/${PEOPLE[to]}/message-permission`)).body,
        relation: (await get(from, `/users/${PEOPLE[to]}/interaction-context`)).body,
        opened: (await call(from, "POST", `/users/${PEOPLE[to]}/open-thread`)).status,
      });
      const none = () => { w.tables.message_threads = []; w.tables.message_thread_members = []; };
      none(); onlyTheRecord();
      const record = await ask();
      assert.equal(record.permission.verdict, "denied", label);
      assert.equal(record.permission.relationship_context.sharedTrip, false, label);
      assert.equal(record.relation.relationshipLabel, "stranger", label);
      assert.equal(record.relation.canMessage, false, label);
      assert.equal(record.opened, 403, label);
      assert.equal(w.tables.message_threads!.length, 0, "no conversation was made");
      none(); fullPlace();
      const full = await ask();
      assert.equal(full.permission.verdict, "allowed", `control: ${label}`);
      assert.equal(full.relation.relationshipLabel, "same_trip", `control: ${label}`);
      assert.equal(full.relation.canMessage, true, `control: ${label}`);
      assert.equal(full.opened, 201, `control: ${label}`);
      assert.equal(w.tables.message_threads!.length, 1, "control: a conversation was made");
    }
    assert.equal((await get("crew", `/users/${PEOPLE.organizer}/message-permission`)).body.verdict, "allowed", "between the others nothing changed");
  });

  it("the people to choose from are those of the trips somebody is on now, on both sides", async () => {
    const { fetchRecipientCandidateIds } = await import("../lib/inputAssistance/socialIdentity.js");
    const offered = async (who: Person) => [...(await fetchRecipientCandidateIds(w.client, PEOPLE[who]))!].sort();
    assert.deepEqual(await offered("restored"), []);
    assert.deepEqual(await offered("crew"), [PEOPLE.organizer]);
    fullPlace();
    assert.deepEqual(await offered("restored"), [PEOPLE.organizer, PEOPLE.crew], "control");
    assert.deepEqual(await offered("crew"), [PEOPLE.organizer, PEOPLE.restored], "control");
  });
});

describe("who is reachable nearby", () => {
  it("names the people of the trips somebody is on now, on both sides", async () => {
    const { loadReachablePeople } = await import("../services/telegraph/reachablePeopleQuery.js");
    const two = [PEOPLE.crew, PEOPLE.restored];
    w.tables.location_preferences = two.map((userId) => ({ user_id: userId, location_mode: "nearby", sharing_paused: false, discovery_visibility: "everyone" }));
    w.tables.user_privacy_settings = two.map((userId) => ({ user_id: userId, allow_location_sharing: true }));
    w.tables.profile_privacy_settings = two.map((userId) => ({ user_id: userId, allow_profile_discovery: true }));
    w.tables.user_location_state = two.map((userId, i) => ({ user_id: userId, lat: 41.15 + i / 1000, lng: -8.61, last_known_at: inHours(-0.01) }));
    w.tables.user_availability = two.map((userId) => ({ user_id: userId, open_to_meet: true }));
    w.tables.quick_availability_status = two.map((userId) => ({ user_id: userId, status: "free_now", expires_at: inHours(2) }));
    const nearby = async (who: Person) => {
      // The question of who may write to whom has its own test; here everybody may.
      const verdict = { allowed: true, verdict: "allowed", relationship_context: { isFriend: true, senderFollowsRecipient: true, recipientFollowsSender: true, sharedTrip: true, sharedCircle: false } } as const;
      const r = await loadReachablePeople(w.client as any, { viewerId: PEOPLE[who], nowMs: Date.now(), resolveRelationship: async () => verdict });
      assert.ok(r.ok, JSON.stringify(r));
      return r.people.map((p) => p.personId);
    };
    assert.deepEqual([await nearby("crew"), await nearby("restored")], [[], []]);
    fullPlace();
    assert.deepEqual([await nearby("crew"), await nearby("restored")], [[PEOPLE.restored], [PEOPLE.crew]], "control");
  });
});

describe("a row wins over owning the trip, and a failed read opens nothing", () => {
  it("an organizer whose own row is only a record does not come back in through trips.owner_id", async () => {
    const { loadViewerTripIds } = await import("../lib/mediaEligibility.js");
    const mine = async () => [...await loadViewerTripIds(w.client as any, PEOPLE.organizer)];
    assert.deepEqual(await mine(), [TRIP]);
    assert.equal((await get("organizer", `/posts/${POST}`)).status, 200);
    seatOf("organizer").permissions = { access: "retained_record_only" };
    assert.deepEqual(await mine(), []);
    assert.equal((await get("organizer", `/posts/${POST}`)).status, 404);
    assert.equal((await get("organizer", `/events/${EVENT}`)).body.locked, true);
    w.tables.trip_members = w.tables.trip_members!.filter((m) => m.user_id !== PEOPLE.organizer);
    assert.deepEqual(await mine(), [TRIP], "an organizer without a row stays on the trip");
    assert.equal((await get("organizer", `/posts/${POST}`)).status, 200);
  });

  it("when the places on a trip cannot be read, nobody gets in on the strength of one", async () => {
    w.readErrors.trip_members = { code: "XX000", message: "unreadable" };
    assert.equal((await get("restored", `/posts/${POST}`)).status, 503);
    assert.equal((await get("restored", `/posts/${POST}/comments`)).status, 503);
    assert.equal((await call("restored", "POST", `/posts/${POST}/like`)).status, 503);
    assert.equal(written("content_stamps", "restored"), 0);
    assert.equal((await call("restored", "POST", "/posts", { content: "One more", tripId: TRIP, visibility: "trip_only" })).status, 503);
    assert.equal(written("posts", "restored"), 1, "only the one that was there");
    assert.equal((await get("restored", `/engagement/likes?targetType=post_like&targetId=${POST}`)).status, 404);
    assert.equal((await get("restored", `/events/${EVENT}`)).status, 503);
    assert.ok(!JSON.stringify((await get("restored", "/wall?mode=following")).body).includes(POST));
    const permission = (await get("restored", `/users/${PEOPLE.crew}/message-permission`)).body;
    assert.deepEqual([permission.verdict, permission.degraded], ["denied", true]);
    const relation = (await get("crew", `/users/${PEOPLE.restored}/interaction-context`)).body;
    assert.equal(relation.canMessage, false);
    const view = (await get("restored", `/passport/${PEOPLE.crew}/projection`)).body.projection.viewerContext;
    assert.ok(!["trip_crew", "trip_host"].includes(view), view);
  });
});
