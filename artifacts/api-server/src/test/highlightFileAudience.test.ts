/**
 * The picture or video of a highlight opens for the people who see that
 * highlight in a list, and for nobody else.
 *
 * Both sides are the real ones, asked over HTTP: the lists (a person's profile,
 * the active highlights, the feed of the people one follows) and
 * GET /media/file. Behind them stands the real database client in front of
 * tables in memory. Every case says by hand who should see the highlight, and
 * both sides are asked for each of the people.
 *
 * What was there on purpose has its cases too: only highlights of the file's
 * owner count, an ended, archived or deleted one opens nothing, a block counts
 * in both directions, a lookup that failed opens nothing, and what is wrong with
 * the file itself closes it whatever uses it.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/highlightFileAudience.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import type { HighlightVisibility } from "../lib/highlightPermissions.js";
import { mediaAccessDeadline } from "../lib/mediaAccess.js";
import { posterPathFor } from "../lib/mediaPosterPath.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { installMediaDeliveryFixture } from "./helpers/mediaDeliveryFixture.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

type Row = Record<string, any>;
const person = (n: number) => `a1000000-0000-4000-a000-${String(n).padStart(12, "0")}`;

/** Everybody who asks. All of them follow the owner, so that the owner is in their feed. */
const PEOPLE = {
  owner: person(1),
  circle: person(2), //   in the owner's circle
  crew: person(3), //     on a trip with the owner
  invited: person(4), //  asked to join that trip, no answer yet
  left: person(5), //     was on that trip
  record: person(9), //   on that trip only as a record: restored after the trip had ended
  follower: person(6), // follows the owner, nothing more
  blocked: person(7), //  in the circle and on the trip, and blocked by the owner
  blocker: person(8), //  in the circle and on the trip, and has blocked the owner
} as const;
type Person = keyof typeof PEOPLE;
const ALL = Object.keys(PEOPLE) as Person[];
const NOT_BLOCKED = ALL.filter((who) => who !== "blocked" && who !== "blocker");

const ORIGIN = "https://files.example.test";
const TRIP = "b1000000-0000-4000-a000-000000000001";
const FILE = `${PEOPLE.owner}/photo.jpg`;
const inHours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
const LONG_AGO = "2020-01-01T00:00:00.000Z";

let w: OwnedFilesWorld;
let server: http.Server;
let base = "";
let restoreDelivery: () => void;
const savedUrl = process.env.SUPABASE_URL;

before(async () => {
  process.env.SUPABASE_URL = ORIGIN;
  restoreDelivery = installMediaDeliveryFixture();
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  for (const name of ["highlights", "mediaFile"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  restoreDelivery();
  if (savedUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = savedUrl;
  _clearTestClient();
});

beforeEach(() => {
  _resetRateLimit();
  w = ownedFilesWorld();
  Object.assign(w.tokens, PEOPLE); // the token of a person is their name above
  w.tables.profiles = ALL.map((who) => ({
    id: PEOPLE[who], handle: who, name: who, account_status: "active", role: "user", is_private: false,
    passport_visibility: "public", avatar_url: null, user_account_states: [],
  }));
  w.tables.user_follows = ALL.filter((who) => who !== "owner").map((who) => ({ follower_id: PEOPLE[who], following_id: PEOPLE.owner }));
  w.tables.circle_memberships = (["circle", "blocked", "blocker"] as const).map((who) => ({ user_id: PEOPLE.owner, other_id: PEOPLE[who] }));
  const seat = (who: Person, status: string, role = "member", permissions: Row = {}) => ({ trip_id: TRIP, user_id: PEOPLE[who], role, status, permissions });
  w.tables.trips = [{ id: TRIP, owner_id: PEOPLE.owner }];
  w.tables.trip_members = [
    seat("owner", "accepted", "owner"), seat("crew", "accepted"), seat("blocked", "accepted"), seat("blocker", "accepted"),
    seat("invited", "invited"), seat("left", "left"), seat("record", "accepted", "member", { access: "retained_record_only" }),
  ];
  w.tables.blocks = [
    { id: "1", blocker_id: PEOPLE.owner, blocked_id: PEOPLE.blocked },
    { id: "2", blocker_id: PEOPLE.blocker, blocked_id: PEOPLE.owner },
  ];
  _setTestClient(w.client, true);
});

/** A public highlight of the owner that runs for another hour. */
const highlight = (over: Row = {}): Row => ({
  id: randomUUID(), owner_id: PEOPLE.owner, media_url: `post-media/${FILE}`, media_type: "image/jpeg", visibility: "public",
  expires_at: inHours(1), deleted_at: null, archived_at: null, created_at: inHours(-1), ...over,
});

async function call(who: Person, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const r = await fetch(`${base}/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}

/** Whether a list shows this person one of the highlights in the table. */
async function sees(who: Person): Promise<boolean> {
  const lists = await Promise.all([`/users/${PEOPLE.owner}/highlights`, "/highlights/active", "/highlights/following-feed"].map((path) => call(who, path)));
  for (const list of lists) assert.equal(list.status, 200, JSON.stringify(list.body));
  const shown = JSON.stringify(lists.map((list) => list.body));
  return w.tables.highlights!.some((h) => shown.includes(h.id));
}

/** Whether this person gets the bytes of the file. */
async function opens(who: Person, path = FILE): Promise<boolean> {
  const r = await fetch(`${base}/api/media/file/post-media/${path}?viewer=${PEOPLE[who]}`, { headers: { authorization: `Bearer ${who}` } });
  const body = await r.text();
  if (r.status !== 200) { assert.equal(r.status, 403, body); return false; }
  assert.equal(body, "media-fixture-bytes");
  return true;
}

async function which(ask: (who: Person) => Promise<boolean>): Promise<Person[]> {
  const yes: Person[] = [];
  for (const who of ALL) if (await ask(who)) yes.push(who);
  return yes;
}
const whoOpens = (path?: string) => which((who) => opens(who, path));

/** These people see it in a list, these people open the file, and nobody else does either. */
async function exactly(people: readonly Person[], message?: string): Promise<void> {
  assert.deepEqual({ see: await which(sees), open: await whoOpens() }, { see: people, open: people }, message);
}

describe("whoever sees a highlight in a list opens its picture, and nobody else", () => {
  const AUDIENCE: Record<HighlightVisibility, readonly Person[]> = {
    public: NOT_BLOCKED,
    travelers_nearby: NOT_BLOCKED,
    circle_only: ["owner", "circle"],
    trip_only: ["owner", "crew"],
    private: ["owner"],
  };
  for (const [visibility, people] of Object.entries(AUDIENCE)) {
    it(`${visibility}: ${people.join(", ")}`, async () => {
      w.tables.highlights = [highlight({ visibility })];
      await exactly(people);
    });
  }

  it("a highlight without an end is open too", async () => {
    w.tables.highlights = [highlight({ visibility: "circle_only", expires_at: null })];
    await exactly(["owner", "circle"]);
  });

  it("a row that still holds the full storage address counts the same", async () => {
    w.tables.highlights = [highlight({ visibility: "trip_only", media_url: `${ORIGIN}/storage/v1/object/public/post-media/${FILE}` })];
    await exactly(["owner", "crew"]);
  });

  it("the address that the list gives leads to the picture, the way the app asks for it", async () => {
    w.tables.highlights = [highlight({ visibility: "circle_only" })];
    const { body: list } = await call("circle", `/users/${PEOPLE.owner}/highlights`);
    const url: string = list.highlights[0].media_url;
    const { body: mine } = await call("circle", "/media/sign", { urls: [url] });
    const r = await fetch(base + mine.signed[url], { headers: { authorization: "Bearer circle" } });
    assert.deepEqual([r.status, await r.text()], [200, "media-fixture-bytes"]);
    const { body: theirs } = await call("follower", "/media/sign", { urls: [url] });
    assert.deepEqual(theirs.signed, { [url]: null }, "somebody who does not see it gets no address");
  });

  it("a video and its still picture open for the same people", async () => {
    const video = `${PEOPLE.owner}/clip.mp4`, still = posterPathFor(video);
    w.tables.highlights = [highlight({ visibility: "trip_only", media_type: "video/mp4", media_url: `post-media/${video}`, media_thumbnail_url: `post-media/${still}` })];
    assert.deepEqual(await which(sees), ["owner", "crew"]);
    assert.deepEqual(await whoOpens(video), ["owner", "crew"], "the video");
    assert.deepEqual(await whoOpens(still), ["owner", "crew"], "its still picture");
  });

  it("the owner's own place counts too: one that is only a restored record shares the highlight with nobody", async () => {
    w.tables.highlights = [highlight({ visibility: "trip_only" })];
    const mine = w.tables.trip_members!.find((seat) => seat.user_id === PEOPLE.owner)!;
    // On somebody else's trip, and on a trip of their own, where the trip itself still names them.
    for (const [tripOf, role] of [["crew", "member"], ["owner", "owner"]] as const) {
      w.tables.trips![0]!.owner_id = PEOPLE[tripOf];
      Object.assign(mine, { role, permissions: {} });
      await exactly(["owner", "crew"], `control, as ${role}`);
      mine.permissions = { access: "retained_record_only" };
      await exactly(["owner"], `restored as a record, as ${role}`);
    }
  });

  it("a highlight of somebody else opens the file for nobody", async () => {
    for (const visibility of Object.keys(AUDIENCE)) {
      w.tables.highlights = [highlight({ visibility, owner_id: PEOPLE.follower })];
      assert.deepEqual(await whoOpens(), ["owner"], visibility);
    }
  });
});

describe("a highlight that is no longer shown opens nothing", () => {
  const GONE = { ended: { expires_at: inHours(-1) }, archived: { archived_at: inHours(-1) }, deleted: { deleted_at: inHours(-1) } };
  for (const [what, over] of Object.entries(GONE)) {
    it(`${what}: in nobody's list, and the file is the owner's alone`, async () => {
      for (const visibility of ["public", "travelers_nearby", "circle_only", "trip_only"]) {
        w.tables.highlights = [highlight({ visibility, ...over })];
        assert.deepEqual({ see: await which(sees), open: await whoOpens() }, { see: [], open: ["owner"] }, visibility);
      }
    });
  }
});

describe("what the owner decided about other people counts for the file as well", () => {
  const control = (h: Row, name: string) => ({ id: randomUUID(), owner_id: PEOPLE.owner, control: name, subject_type: "highlight", subject_id: h.id });
  const policy = (h: Row, over: Row) => ({ id: randomUUID(), highlight_id: h.id, owner_id: PEOPLE.owner, ...over });

  it("kept private forever, or not to be shared: hidden from others, and closed to them", async () => {
    const h = highlight();
    w.tables.highlights = [h];
    await exactly(NOT_BLOCKED, "control");
    w.tables.highlight_resurfacing_preferences = [control(h, "KEEP_PRIVATE_FOREVER")];
    await exactly(["owner"], "kept private forever");
    w.tables.highlight_resurfacing_preferences = [];
    w.tables.highlight_projection_policies = [policy(h, { consent_share: false })];
    await exactly(["owner"], "no consent to share");
  });

  it("only out of the feeds: the profile still shows it, and the file opens", async () => {
    const h = highlight({ visibility: "circle_only" });
    w.tables.highlights = [h];
    w.tables.highlight_resurfacing_preferences = [control(h, "DO_NOT_RESURFACE")];
    w.tables.highlight_projection_policies = [policy(h, { consent_resurface: false })];
    const { body: feed } = await call("circle", "/highlights/active");
    assert.deepEqual(feed.highlights, [], "control: it is out of the feed");
    await exactly(["owner", "circle"]);
  });
});

describe("a lookup that failed opens nothing", () => {
  const NEEDED: ReadonlyArray<[table: string, visibility: HighlightVisibility, who: Person]> = [
    ["highlights", "public", "follower"],
    ["blocks", "public", "follower"],
    ["circle_memberships", "circle_only", "circle"],
    ["trip_members", "trip_only", "crew"],
    ["trips", "trip_only", "crew"],
    ["highlight_resurfacing_preferences", "travelers_nearby", "follower"],
    ["highlight_projection_policies", "travelers_nearby", "follower"],
  ];
  for (const [table, visibility, who] of NEEDED) {
    it(`${table}, for a highlight that is ${visibility}`, async () => {
      w.tables.highlights = [highlight({ visibility })];
      assert.equal(await opens(who), true, "control: it opens while the table can be read");
      w.readErrors[table] = { code: "57014", message: "canceling statement due to statement timeout" };
      assert.equal(await opens(who), false);
    });
  }

  // Who shares a trip takes four reads of two tables. Each one fails alone here, while the other three answer.
  // Whose trip it is matters: without a place read, only that would still name a person as crew.
  const TRIP_READS: ReadonlyArray<[what: string, table: string, only: string, tripOf: Person]> = [
    ["the viewer's places", "trip_members", "user_id=eq.", "crew"],
    ["the viewer's own trips", "trips", "owner_id=eq.", "owner"],
    ["the owner's places", "trip_members", "user_id=in.", "owner"],
    ["the owner's own trips", "trips", "owner_id=in.", "owner"],
  ];
  for (const [what, table, only, tripOf] of TRIP_READS) {
    it(`only ${what}: a trip_only highlight is in nobody else's list, and closed to them`, async () => {
      w.tables.highlights = [highlight({ visibility: "trip_only" })];
      w.tables.trips![0]!.owner_id = PEOPLE[tripOf];
      await exactly(["owner", "crew"], "control");
      w.readErrors[table] = { code: "57014", message: "canceling statement due to statement timeout", only };
      await exactly(["owner"]);
    });
  }
});

describe("several highlights with the same file", () => {
  const PAIRS: Record<string, [Row, Row, readonly Person[]]> = {
    "an ended public one, and one for the circle": [{ expires_at: inHours(-1) }, { visibility: "circle_only" }, ["owner", "circle"]],
    "a deleted public one, and one for the trip": [{ deleted_at: inHours(-1) }, { visibility: "trip_only" }, ["owner", "crew"]],
    "an archived one, and one for travelers nearby": [{ archived_at: inHours(-1) }, { visibility: "travelers_nearby" }, NOT_BLOCKED],
    "a private one, and a public one": [{ visibility: "private" }, {}, NOT_BLOCKED],
    "one for the circle, and one for the trip": [{ visibility: "circle_only" }, { visibility: "trip_only" }, ["owner", "circle", "crew"]],
  };
  for (const [what, [one, other, people]] of Object.entries(PAIRS)) {
    it(`${what}: each opens it for its own people, in either order`, async () => {
      for (const over of [[one, other], [other, one]]) {
        w.tables.highlights = over.map(highlight);
        await exactly(people);
      }
    });
  }

  it("one kept private forever does not close another one, and lends it nobody", async () => {
    const kept = highlight(), shown = highlight({ visibility: "circle_only" });
    w.tables.highlight_resurfacing_preferences = [{ id: "c", owner_id: PEOPLE.owner, control: "KEEP_PRIVATE_FOREVER", subject_type: "highlight", subject_id: kept.id }];
    for (const rows of [[kept, shown], [shown, kept]]) {
      w.tables.highlights = rows;
      await exactly(["owner", "circle"]);
    }
  });

  it("many ended ones do not push out the one that is shown", async () => {
    w.tables.highlights = [...Array.from({ length: 150 }, (_, n) => highlight({ expires_at: inHours(-1 - n) })), highlight({ visibility: "trip_only" })];
    await exactly(["owner", "crew"]);
  });
});

describe("another use of the same file, not for this viewer, does not take the picture away", () => {
  const POST = randomUUID(), STRANGER = person(99);
  const ASSET = { id: "a", storage_bucket: "post-media", storage_path: FILE, owner_user_id: PEOPLE.owner, moderation_status: "active", deleted_at: null };
  const post = (over: Row = {}) => ({ id: POST, author_id: PEOPLE.owner, visibility: "private", status: "active", post_status: "published", trip_id: null, deleted_at: null, media_urls: [`post-media/${FILE}`], ...over });
  const postMedia = (over: Row = {}) => ({ id: "m", post_id: POST, storage_path: FILE, moderation_status: "approved", processing_status: "ready", deleted_at: null, ...over });
  const chat = (seats: Row[]) => {
    w.tables.messages = [{ id: "c", thread_id: "t", sender_id: PEOPLE.owner, media_url: `post-media/${FILE}`, media_thumbnail_url: null, deleted_at: null, created_at: inHours(-2) }];
    w.tables.message_thread_members = seats.map((seat) => ({ thread_id: "t", left_at: null, ...seat }));
  };
  const story = (over: Row = {}) => ({ id: "s", owner_id: PEOPLE.owner, media_url: `post-media/${FILE}`, state: "active", visibility: "public", close_friends_only: false, expires_at: inHours(5), deleted_at: null, ...over });
  const OTHER_USES: Record<string, () => void> = {
    "a private post": () => { w.tables.posts = [post()]; },
    "a private post with a media row": () => { w.tables.posts = [post()]; w.tables.post_media = [postMedia()]; },
    "a post for a trip's crew": () => { w.tables.posts = [post({ visibility: "trip_only", trip_id: TRIP })]; },
    "a post on a trip where the owner hides from this person": () => {
      w.tables.posts = [post({ visibility: "public", trip_id: TRIP })];
      w.tables.circle_member_visibility_overrides = [{ id: "o", user_id: PEOPLE.owner, target_user_id: PEOPLE.follower, context_type: "trip", context_id: TRIP, direction: "hide_me_from", hidden: true }];
    },
    "a post whose photo is set to private": () => {
      w.tables.posts = [post({ visibility: "public" })];
      w.tables.media_assets = [ASSET];
      w.tables.media_attachments = [{ id: "x", media_asset_id: ASSET.id, entity_type: "post", entity_id: POST, visibility_override: "private" }];
    },
    "a post of a private account that this person does not follow": () => {
      w.tables.posts = [post({ visibility: "public" })];
      w.tables.profiles!.find((p) => p.id === PEOPLE.owner)!.is_private = true;
      w.tables.user_follows = w.tables.user_follows!.filter((f) => f.follower_id !== PEOPLE.follower);
    },
    "a deleted post": () => { w.tables.posts = [post({ visibility: "public", deleted_at: inHours(-1) })]; w.tables.post_media = [postMedia({ deleted_at: inHours(-1) })]; },
    "a chat with somebody else": () => { chat([{ user_id: PEOPLE.owner }, { user_id: STRANGER }]); },
    "a chat message from before this person joined": () => {
      chat([{ user_id: PEOPLE.owner }, { user_id: PEOPLE.follower, visible_from_at: inHours(-1) }]);
      w.tables.feature_flags = [{ flag: "telegraph_history_bound_enabled", enabled: true }];
    },
    "a story that ended": () => { w.tables.stories = [story({ state: "expired", expires_at: inHours(-1) })]; },
    "a story that ended and was not marked yet": () => { w.tables.stories = [story({ expires_at: inHours(-1) })]; },
    "a story that the owner deleted": () => { w.tables.stories = [story({ state: "deleted", deleted_at: inHours(-1) })]; },
    "a story that was saved as this highlight": () => { w.tables.stories = [story({ state: "saved", expires_at: inHours(-1) })]; },
    "a story for close friends": () => { w.tables.stories = [story({ visibility: "close_friends" })]; },
    "a story for friends only": () => { w.tables.stories = [story({ visibility: "friends_only" })]; },
    "a story that is hidden from this person": () => { w.tables.stories = [story({ hidden_user_ids: [PEOPLE.follower] })]; },
    "a story for a trip's crew": () => { w.tables.stories = [story({ visibility: "trip_crew", trip_id: TRIP })]; },
  };
  for (const [what, use] of Object.entries(OTHER_USES)) {
    it(what, async () => {
      use();
      w.tables.highlights = [];
      assert.equal(await opens("follower"), false, "control: this use does not open it");
      w.tables.highlights = [highlight()];
      await exactly(NOT_BLOCKED, "with a public highlight");
      w.tables.highlights = [highlight({ visibility: "circle_only" })];
      assert.deepEqual([await opens("circle"), await opens("follower")], [true, false], "with a highlight for the circle");
    });
  }

  it("nor does a highlight that is not for this viewer take away what another use shows: a trip's cover", async () => {
    w.tables.trips![0]!.cover_url = `post-media/${FILE}`;
    for (const over of [{ visibility: "private" }, { visibility: "circle_only" }, { expires_at: inHours(-1) }]) {
      w.tables.highlights = [highlight(over)];
      assert.deepEqual([await opens("crew"), await opens("follower")], [true, false], JSON.stringify(over));
    }
  });

  it("the owner keeps the picture of a highlight after deleting its story for good", async () => {
    w.tables.stories = [story({ state: "deleted", deleted_at: LONG_AGO, expires_at: LONG_AGO })];
    w.tables.highlights = [];
    assert.equal(await opens("owner"), false, "control: without the highlight the story's file is gone for the owner too");
    w.tables.highlights = [highlight()];
    await exactly(NOT_BLOCKED);
  });

  const CLOSED: Record<string, () => void> = {
    "its media record was rejected": () => { w.tables.media_assets = [{ ...ASSET, moderation_status: "rejected" }]; },
    "a post's copy of it was rejected": () => { w.tables.posts = [post()]; w.tables.post_media = [postMedia({ moderation_status: "rejected" })]; },
    "a post's copy of it is flagged": () => { w.tables.posts = [post()]; w.tables.post_media = [postMedia({ moderation_status: "flagged" })]; },
    "it was rejected on a post that is deleted now": () => {
      w.tables.posts = [post({ deleted_at: inHours(-1) })]; w.tables.post_media = [postMedia({ deleted_at: inHours(-1) })];
      w.tables.post_media_moderation_ledger = [{ storage_path: FILE, verdict: "rejected" }];
    },
    "it is not ready yet": () => { w.tables.posts = [post()]; w.tables.post_media = [postMedia({ processing_status: "processing" })]; },
    "a moderator took down the story with it": () => { w.tables.stories = [story({ state: "removed" })]; },
  };
  for (const [what, make] of Object.entries(CLOSED)) {
    it(`but the file stays closed to others when ${what}`, async () => {
      w.tables.highlights = [highlight()];
      assert.equal(await opens("follower"), true, "control");
      make();
      for (const who of ALL) if (who !== "owner") assert.equal(await opens(who), false, who);
    });
  }
});

describe("how long the address of the file may be kept", () => {
  const until = () => mediaAccessDeadline(w.client, PEOPLE.follower, "post-media", FILE);
  const over = { id: "s", owner_id: PEOPLE.owner, media_url: `post-media/${FILE}`, visibility: "public", expires_at: inHours(-1) };

  it("a story that is over leaves it to the highlights: until the first of them ends", async () => {
    for (const state of ["saved", "expired", "deleted", "active"]) {
      w.tables.stories = [{ ...over, state }];
      const first = highlight({ expires_at: inHours(1) });
      w.tables.highlights = [
        highlight({ expires_at: inHours(-1) }), highlight({ expires_at: inHours(0.5), deleted_at: inHours(-1) }), highlight({ expires_at: inHours(0.5), archived_at: inHours(-1) }),
        highlight({ expires_at: inHours(9) }), highlight({ expires_at: null }), first,
      ];
      assert.equal(await until(), Date.parse(first.expires_at), state);
      w.tables.highlights = [highlight({ expires_at: null })];
      assert.equal(await until(), null, `${state}: a highlight without an end sets none`);
      w.tables.highlights = [highlight({ expires_at: inHours(-1) })];
      assert.ok((await until())! <= Date.now(), `${state}: nothing shows it any more`);
    }
  });

  it("a story that still runs sets it, as before", async () => {
    const running = { ...over, state: "active", expires_at: inHours(2) };
    w.tables.stories = [running];
    w.tables.highlights = [highlight({ expires_at: inHours(9) })];
    assert.equal(await until(), Date.parse(running.expires_at));
  });
});

/**
 * HOW THESE TESTS WERE SHOWN TO FAIL (2026-12-24)
 *
 * On the code before the change 42 of the 56 are red. The other 14 hold what was
 * there already and had to stay.
 *
 * Then the code was broken in one place at a time, 65 ways, in copies of the
 * tree: every refusal by a post, a chat, a story or a highlight made final again;
 * the filter on the owner, the order and the number of the rows that are read;
 * every way in which a highlight ends; every visibility and the direction of the
 * circle; every failed lookup taken for a yes; the owner's decisions; blocks;
 * moderation; the still picture of a video; the time an address may be kept. Each
 * of the 56 went red for at least one of them.
 *
 * Four breaks stay green, because a second check stands behind the first: the
 * archive and the deletion of a highlight (the query and the rule both ask), a
 * rejected copy (asked before the owner's own access and again in branch 3a), and
 * blocks (asked for the file and again for the highlight). With both checks gone
 * the tests are red.
 *
 * The person whose place on the trip is only a restored record was added after
 * that. On 2026-12-26 the same place on the owner's side was added, and the four
 * reads behind a shared trip, each failing alone. On the code that counted such a
 * place 11 of the 61 are red.
 *
 * In sharesAcceptedTrip each of these seven breaks alone turns one of the five new
 * cases red: the owner's record counted, `permissions` left out of the owner's
 * read, the owner of a trip let back in past their own row, and each of the four
 * failed reads passed over. Four of them had left this file and
 * highlightsTripMembership.test.ts green before: the owner let back in, and every
 * failed read except the one of the viewer's places.
 */
