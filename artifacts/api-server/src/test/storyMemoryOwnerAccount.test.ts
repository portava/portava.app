/**
 * A story and a memory follow the account of their owner, at every door.
 *
 * What a banned, suspended, deactivated or leaving person had published stayed
 * open to everybody: the story in the feed, its page, its picture, reactions
 * and replies, and the memory in the public list, on the profile, by link, in
 * search and in what others had saved. Highlights and posts were closed.
 *
 * Every door is the real route over a real supabase-js client. What stands in
 * is the database behind it (helpers/ownedFilesWorld.ts), which answers the
 * requests that client sends, so a column or an embed that a query forgets is
 * missing here too.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/storyMemoryOwnerAccount.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { logger } from "../lib/logger.js";
import { authorizeMediaAccess } from "../lib/mediaAccess.js";
import { askOwners } from "../lib/contentOwnerAccounts.js";
import { checkStoryAccess } from "../routes/stories.js";
import { canReadMemory } from "../services/memory/memoryReadPolicy.js";
import { executeMemoryCompassTool } from "../compass/MemoryCompassTools.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const person = (n: number) => `a7000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const OWNER = person(1), VIEWER = person(2), NEIGHBOUR = person(3);
const THREAD = "a7000000-0000-4000-b000-000000000001";
const COLLECTION = "a7000000-0000-4000-b000-000000000002";
const TRIP = "a7000000-0000-4000-b000-000000000003";
const TITLE = "Evening on the pier";
const STORY_FILE = `${OWNER}/story.jpg`, MEMORY_FILE = `memories/${OWNER}/evening.jpg`;
const hour = 3_600_000;
const inHours = (n: number) => new Date(Date.now() + n * hour).toISOString();

type Row = Record<string, any>;
let w: OwnedFilesWorld;
let client: SupabaseClient;
let server: http.Server;
let base = "", site = "";
let logged: string[] = [];
/** Every request that asks for the account of somebody other than the caller. */
let ownerReads: URL[] = [];
let caller = "";
let ownersUnreadable = false;

/** The wire between the client and the stand-in: counts the reads of an owner's account, and can break them. */
const wireTo = (database: typeof fetch): typeof fetch => async (input, init = {}) => {
  const url = new URL(String(input));
  if (url.pathname === "/rest/v1/profiles" && (url.searchParams.get("select") ?? "").includes("account_status") && url.searchParams.get("id") !== `eq.${caller}`) {
    ownerReads.push(url);
    if (ownersUnreadable) return new Response(JSON.stringify({ code: "57014", message: "statement timeout" }), { status: 500 });
  }
  return database(url, init);
};

const profile = (id: string, over: Row = {}): Row => ({
  id, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: id.slice(-4), name: "N", avatar_url: null,
  cover_photo_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z", verified: false, ...over,
});
const story = (owner: string, over: Row = {}): Row => ({
  id: randomUUID(), owner_id: owner, media_url: `post-media/${owner}/story.jpg`, media_type: "image/jpeg", caption: TITLE, state: "active",
  visibility: "public", close_friends_only: false, allowed_user_ids: [], hidden_user_ids: [], trip_id: null, event_id: null, place_id: null,
  hide_viewer_list: false, saved_to_highlight_id: null, created_at: inHours(-2), expires_at: inHours(22), deleted_at: null, ...over,
});
const memory = (owner: string, over: Row = {}): Row => ({
  id: randomUUID(), owner_id: owner, title: TITLE, caption: null, state: "published", visibility: "public", allowed_user_ids: [], hidden_user_ids: [],
  trip_id: null, place_id: null, location_city: "Da Nang", location_country: "Vietnam", starts_at: null, ends_at: null, passport_section: null,
  created_at: inHours(-2), updated_at: inHours(-2), published_at: inHours(-2), ...over,
});
const photo = (m: Row, path: string): Row =>
  ({ id: randomUUID(), memory_id: m.id, media_url: `post-media/${path}`, media_type: "image/jpeg", caption: null, position: 0, created_at: inHours(-2) });

/** The owner's story and memory, the ones all doors below are asked about. */
let S: Row, M: Row;

beforeEach(() => {
  w = ownedFilesWorld();
  client = w.client;
  const rest = (client as unknown as { rest: { fetch: typeof fetch } }).rest;
  rest.fetch = wireTo(rest.fetch);
  _markPostgrestBackedForTest(client);
  for (const id of [OWNER, VIEWER, NEIGHBOUR]) w.tokens[id] = id;
  w.tables.feature_flags = ["stories_enabled", "memory_shared_experiences_enabled"].map((flag) => ({ flag, enabled: true }));
  w.tables.profiles = [OWNER, VIEWER, NEIGHBOUR].map((id) => profile(id));
  w.tables.user_follows = [OWNER, NEIGHBOUR].map((id) => ({ follower_id: VIEWER, following_id: id }));
  w.tables.message_threads = [{ id: THREAD }];
  w.tables.message_thread_members = [VIEWER, OWNER].map((id) => ({ thread_id: THREAD, user_id: id, joined_at: inHours(-9), left_at: null, trip_return_from_at: null }));
  w.tables.collections = [{ id: COLLECTION, owner_id: VIEWER }];
  w.tables.trips = [{ id: TRIP, owner_id: OWNER, cover_url: null, created_at: inHours(-9) }];
  w.tables.trip_members = [OWNER, VIEWER].map((id) => ({ trip_id: TRIP, user_id: id, role: "member", status: "accepted" }));
  S = story(OWNER);
  M = memory(OWNER, { trip_id: TRIP });
  w.tables.stories = [S];
  w.tables.memories = [M];
  w.tables.memory_items = [photo(M, MEMORY_FILE)];
  w.tables.memory_saves = [{ memory_id: M.id, user_id: VIEWER, created_at: inHours(-1) }];
  w.tables.collection_items = [{ id: randomUUID(), collection_id: COLLECTION, entity_type: "memory", entity_id: M.id, saved_at: inHours(-1) }];
  w.tables.memory_tags = [{ id: randomUUID(), memory_id: M.id, tagged_user_id: VIEWER, status: "approved", created_at: inHours(-1) }];
  w.tables.memory_shared_experience_invitations = [{ id: randomUUID(), host_id: OWNER, host_memory_id: M.id, invitee_id: VIEWER, status: "pending", created_at: inHours(-1), experience_id: null, participant_memory_id: null }];
  logged = []; ownerReads = []; ownersUnreadable = false;
  _setTestClient(client, true);
});

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const say = (...parts: unknown[]) => { logged.push(JSON.stringify(parts)); };
    req.log = { info() {}, debug() {}, warn: say, error: say };
    next();
  });
  for (const name of ["stories", "storyArchive", "memories", "collections", "contentStamps", "telegraphShare", "engagement", "mediaFile", "memorySharedExperiences"])
    app.use("/api", (await import(`../routes/${name}.js`)).default);
  app.use("/", (await import("../routes/wellKnownShare.js")).default);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  site = `http://127.0.0.1:${(server.address() as any).port}`;
  base = `${site}/api`;
});
after(() => { server.closeAllConnections(); server.close(); _clearTestClient(); });

async function call(who: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  caller = who;
  const r = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const gives = async (who: string, path: string): Promise<any> => {
  const r = await call(who, "GET", path);
  assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`);
  return r.body;
};
type Door = (who: string) => Promise<boolean>;
type Doors = Record<string, Door>;

/** A door to one story or memory: open when it did what it is for, shut when it says there is no such thing. */
const acts = (method: string, path: () => string, body?: () => unknown): Door => async (who) => {
  const r = await call(who, method, path(), body?.());
  assert.ok([200, 201, 204, 404].includes(r.status), `${method} ${path()}: ${r.status} ${JSON.stringify(r.body)}`);
  if (r.status === 404) assert.ok(!JSON.stringify(r.body).includes(TITLE));
  return r.status !== 404;
};
/** The file check itself, and the address the app asks for. */
const file = (path: string): Door => async (who) => {
  caller = who;
  const opens = await authorizeMediaAccess(client, who, "post-media", path);
  const signed = (await call(who, "POST", "/media/sign", { urls: [`post-media/${path}`] })).body?.signed ?? {};
  assert.equal(Boolean(signed[`post-media/${path}`]), opens, "an address is given to exactly those who may open the file");
  return opens;
};
const card = async (who: string) =>
  (await call(who, "POST", `/threads/${THREAD}/share-projections`, { refs: [{ objectType: "MEMORY", objectId: M.id }] })).body.projections[0];
const linkPage = async (): Promise<string> => { caller = ""; return (await fetch(`${site}/memory/${M.id}`)).text(); };
const finds = (intent: () => unknown): Door => async (who) => {
  const r = await call(who, "POST", "/memories/search", { intent: intent() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return JSON.stringify(r.body.hits).includes(M.id);
};
/** What the assistant is told when it asks for this reader. */
const told = (tool: string, args: () => Record<string, unknown>): Door => async (who) => {
  caller = who;
  return JSON.stringify(await executeMemoryCompassTool(client, who, tool, args())).includes(TITLE);
};

const storyFeed = async (who: string): Promise<string[]> =>
  (await gives(who, "/stories/feed")).users.flatMap((u: any) => u.stories).map((s: any) => s.id);
const memoryIds = async (who: string, path: string): Promise<string[]> => (await gives(who, path)).memories.map((m: any) => m.id);

const STORY_DOORS: Doors = {
  "the feed": async (who) => (await storyFeed(who)).includes(S.id),
  "the page": acts("GET", () => `/stories/${S.id}`),
  "a reaction": acts("POST", () => `/stories/${S.id}/react`, () => ({ emoji: "🔥" })),
  "a reply": acts("POST", () => `/stories/${S.id}/reply`, () => ({ message: "Where is this?" })),
  "the picture": file(STORY_FILE),
};
const MEMORY_LISTS: Doors = {
  "the public list": async (who) => (await memoryIds(who, "/memories")).includes(M.id),
  "the list on the profile": async (who) => (await memoryIds(who, `/users/${OWNER}/memories`)).includes(M.id),
  "what the reader saved": async (who) => (await memoryIds(who, "/me/saved-memories")).includes(M.id),
  "the preview in a collection": async (who) => {
    const { items } = await gives(who, `/users/me/collections/${COLLECTION}/items?limit=100`);
    assert.deepEqual(items.map((i: any) => i.entityId), [M.id], "the saved item itself stays");
    return items[0].title === TITLE;
  },
  "the search on the profile": finds(() => ({ kind: "public", ownerId: OWNER })),
  "the search in a trip": finds(() => ({ kind: "crew_trip", tripId: TRIP })),
  "an invitation to share the experience": async (who) => {
    const { invitations } = await gives(who, "/me/shared-experience-invitations");
    assert.equal(invitations.length, 1, "the invitation itself stays");
    assert.equal(invitations[0].memoryId === null, invitations[0].memoryTitle === null);
    return invitations[0].memoryTitle === TITLE;
  },
};
const MEMORY_DOORS: Doors = {
  ...MEMORY_LISTS,
  "the page": acts("GET", () => `/memories/${M.id}`),
  "a like": acts("POST", () => `/memories/${M.id}/like`),
  "a save": acts("POST", () => `/memories/${M.id}/save`),
  "a share": acts("POST", () => `/memories/${M.id}/share`),
  "a stamp": acts("POST", () => "/stamps", () => ({ entityType: "memory", entityId: M.id })),
  "the card in a chat": async (who) => {
    const c = await card(who);
    assert.equal(c.available, c.projection !== null, JSON.stringify(c));
    return c.available;
  },
  "the assistant, about the memory": told("memory_get", () => ({ memoryId: M.id })),
  "the assistant, about the trip": told("memory_get_trip_memories", () => ({ tripId: TRIP })),
  "the assistant, about where the reader is tagged": told("memory_search", () => ({ query: "pier" })),
  "the page behind a link": async () => (await linkPage()).includes(TITLE),
  "the picture": file(MEMORY_FILE),
};
const openDoors = async (who: string, doors: Doors): Promise<string[]> => {
  const open: string[] = [];
  for (const [name, door] of Object.entries(doors)) if (await door(who)) open.push(name);
  return open;
};
/** What the actions leave behind. */
const traces = () => Object.fromEntries(["story_views", "story_reactions", "story_replies", "messages", "memory_likes", "content_stamps"].map((t) => [t, (w.tables[t] ?? []).length]));

const ownerRow = () => w.tables.profiles!.find((p) => p.id === OWNER)!;
const moderated = (state: string, until: string | null) => ({
  begin: () => { ownerRow().user_account_states = [{ state, expires_at: until }]; },
  // An end that has passed, or an unban: the row stays and its end is in the past (lib/accountStateGate.ts).
  end: () => { ownerRow().user_account_states = [{ state, expires_at: inHours(-0.01) }]; },
});
const status = (value: string) => ({
  begin: () => { ownerRow().account_status = value; },
  end: () => { ownerRow().account_status = "active"; },
});
const RESTRICTIONS = {
  banned: moderated("banned", null),
  suspended: moderated("suspended", inHours(24)),
  deactivated: status("deactivated"),
  pending_deletion: status("pending_deletion"),
};

describe("the story and the memory of a restricted owner", () => {
  for (const [name, restriction] of Object.entries(RESTRICTIONS)) {
    it(`${name}: in nobody's list and behind no door, and back when it ends`, async () => {
      const before = traces();
      restriction.begin();
      assert.deepEqual(await openDoors(VIEWER, STORY_DOORS), [], `doors to the story that still open while the owner is ${name}`);
      assert.deepEqual(await openDoors(VIEWER, MEMORY_DOORS), [], `doors to the memory that still open while the owner is ${name}`);
      assert.deepEqual(traces(), before, "nothing was written");

      restriction.end();
      assert.deepEqual(await openDoors(VIEWER, STORY_DOORS), Object.keys(STORY_DOORS), `doors to the story that open again when the owner is no longer ${name}`);
      assert.deepEqual(await openDoors(VIEWER, MEMORY_DOORS), Object.keys(MEMORY_DOORS), `doors to the memory that open again when the owner is no longer ${name}`);
    });
  }

  it("a suspension that had already ended withholds nothing", async () => {
    RESTRICTIONS.suspended.end();
    assert.deepEqual(await openDoors(VIEWER, STORY_DOORS), Object.keys(STORY_DOORS));
    assert.deepEqual(await openDoors(VIEWER, MEMORY_DOORS), Object.keys(MEMORY_DOORS));
  });

  it("the audience does not matter: friends, the circle and the crew are refused too", async () => {
    w.tables.user_follows!.push({ follower_id: OWNER, following_id: VIEWER });
    w.tables.circle_memberships = [{ user_id: OWNER, other_id: VIEWER, status: "accepted", created_at: inHours(-9) }];
    const doorsToStory = { "the feed": STORY_DOORS["the feed"]!, "the page": STORY_DOORS["the page"]!, "the picture": STORY_DOORS["the picture"]! };
    const doorsToMemory = { "the page": MEMORY_DOORS["the page"]!, "the picture": MEMORY_DOORS["the picture"]! };
    for (const visibility of ["friends_only", "circle_only", "trip_crew", "custom"]) {
      Object.assign(S, { visibility, trip_id: TRIP, allowed_user_ids: [VIEWER] });
      Object.assign(M, { visibility, allowed_user_ids: [VIEWER] });
      assert.deepEqual(await openDoors(VIEWER, doorsToStory), Object.keys(doorsToStory), `${visibility}: control`);
      assert.deepEqual(await openDoors(VIEWER, doorsToMemory), Object.keys(doorsToMemory), `${visibility}: control`);
      RESTRICTIONS.banned.begin();
      assert.deepEqual(await openDoors(VIEWER, doorsToStory), [], visibility);
      assert.deepEqual(await openDoors(VIEWER, doorsToMemory), [], visibility);
      RESTRICTIONS.banned.end();
    }
  });

  it("the owner keeps their own, and nobody's account is read for it", async () => {
    // A banned or suspended person is refused at sign-in, before any of these doors, so for them the rules are asked directly.
    caller = OWNER;
    for (const [name, restriction] of Object.entries(RESTRICTIONS)) {
      restriction.begin();
      assert.equal((await checkStoryAccess(client, S, OWNER)).allowed, true, `${name}: story`);
      assert.equal(await canReadMemory(client, M as any, OWNER, "single"), true, `${name}: memory`);
      assert.equal(await authorizeMediaAccess(client, OWNER, "post-media", STORY_FILE), true, `${name}: picture of the story`);
      assert.equal(await authorizeMediaAccess(client, OWNER, "post-media", MEMORY_FILE), true, `${name}: picture of the memory`);
      restriction.end();
    }
    for (const name of ["deactivated", "pending_deletion"] as const) {
      RESTRICTIONS[name].begin();
      assert.equal((await gives(OWNER, `/stories/${S.id}`)).id, S.id, name);
      assert.equal((await call(OWNER, "GET", `/memories/${M.id}`)).status, 200, name);
      assert.deepEqual(await memoryIds(OWNER, `/users/${OWNER}/memories`), [M.id], name);
      RESTRICTIONS[name].end();
    }
    assert.deepEqual(ownerReads.map(String), []);
  });
});

describe("the page of a list", () => {
  it("one read of the accounts, however many stories, memories and owners it has", async () => {
    const owners = Array.from({ length: 6 }, (_, i) => person(20 + i));
    w.tables.profiles!.push(...owners.map((id) => profile(id)));
    w.tables.profiles!.find((p) => p.id === owners[2])!.user_account_states = [{ state: "suspended", expires_at: inHours(1) }];
    w.tables.profiles!.find((p) => p.id === owners[4])!.account_status = "deactivated";
    const open = (r: Row) => r.owner_id !== owners[2] && r.owner_id !== owners[4];
    w.tables.user_follows = owners.map((id) => ({ follower_id: VIEWER, following_id: id }));
    w.tables.stories = owners.flatMap((id) => [story(id), story(id)]);
    w.tables.memories = owners.flatMap((id) => [memory(id), memory(id)]);
    w.tables.memory_saves = w.tables.memories.map((m) => ({ memory_id: m.id, user_id: VIEWER, created_at: inHours(-1) }));
    w.tables.collection_items = w.tables.memories.map((m) => ({ id: randomUUID(), collection_id: COLLECTION, entity_type: "memory", entity_id: m.id, saved_at: inHours(-1) }));
    const ids = (rows: Row[]) => rows.filter(open).map((r) => r.id).sort();
    assert.equal(ids(w.tables.memories).length, 8);

    const pages: Record<string, [() => Promise<string[]>, Row[]]> = {
      "the story feed": [() => storyFeed(VIEWER), w.tables.stories],
      "the public list": [() => memoryIds(VIEWER, "/memories"), w.tables.memories],
      "what the reader saved": [() => memoryIds(VIEWER, "/me/saved-memories"), w.tables.memories],
      "the preview in a collection": [async () => (await gives(VIEWER, `/users/me/collections/${COLLECTION}/items?limit=100`)).items.filter((i: any) => i.title !== null).map((i: any) => i.entityId), w.tables.memories],
    };
    for (const [name, [page, rows]] of Object.entries(pages)) {
      ownerReads = [];
      assert.deepEqual((await page()).sort(), ids(rows), name);
      assert.equal(ownerReads.length, 1, `${name}: ${ownerReads.map(String).join("\n")}`);
    }
    ownerReads = [];
    assert.equal((await memoryIds(VIEWER, `/users/${owners[0]}/memories`)).length, 2);
    assert.equal(ownerReads.length, 1, "the list on a profile has one owner");
  });

  it("the public list is filled up behind a closed account, and goes on to its end", async () => {
    const theirs = Array.from({ length: 5 }, (_, i) => memory(NEIGHBOUR, { created_at: inHours(-10 - i) }));
    // The newest eight are the closed account's: more than a page of three.
    w.tables.memories = [...Array.from({ length: 8 }, (_, i) => memory(OWNER, { created_at: inHours(-1 - i) })), ...theirs];
    RESTRICTIONS.banned.begin();
    const seen: string[][] = [];
    let cursor: string | null = null;
    do {
      const page: any = await gives(VIEWER, `/memories?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      seen.push(page.memories.map((m: any) => m.id));
      cursor = page.nextCursor;
      assert.ok(seen.length < 5, "it ends");
    } while (cursor);
    assert.deepEqual(seen, [theirs.slice(0, 3).map((m) => m.id), theirs.slice(3).map((m) => m.id)]);
  });

  it("the public list goes on behind more closed accounts than one request asks about", async () => {
    const gone = Array.from({ length: 950 }, (_, i) => person(1000 + i));
    w.tables.profiles!.push(...gone.map((id) => profile(id, { account_status: "deactivated" })));
    const theirs = memory(NEIGHBOUR, { created_at: inHours(-2000) });
    w.tables.memories = [...gone.map((id, i) => memory(id, { created_at: inHours(-1 - i) })), theirs];
    const first = await gives(VIEWER, "/memories?limit=3");
    assert.deepEqual(first.memories, []);
    assert.ok(first.nextCursor, "an empty page that is not the last one says where to go on");
    const next = await gives(VIEWER, `/memories?limit=3&cursor=${encodeURIComponent(first.nextCursor)}`);
    assert.deepEqual(next.memories.map((m: any) => m.id), [theirs.id]);
    assert.equal(next.nextCursor, null);
  });

  it("the list of one place leaves out a closed account, and says so when an account cannot be read", async () => {
    const theirs = memory(NEIGHBOUR, { created_at: inHours(-3) });
    w.tables.memories!.push(theirs);
    const here = "/memories?city=Da%20Nang";
    assert.deepEqual(await memoryIds(VIEWER, here), [M.id, theirs.id], "control");
    for (const [name, restriction] of Object.entries(RESTRICTIONS)) {
      restriction.begin();
      assert.deepEqual(await memoryIds(VIEWER, here), [theirs.id], name);
      restriction.end();
    }
    ownersUnreadable = true;
    assert.equal((await call(VIEWER, "GET", here)).status, 503);
  });

  it("a shared experience keeps its people, and links to no memory of a closed account", async () => {
    const experience = randomUUID();
    w.tables.memory_shared_experiences = [{ id: experience, host_id: OWNER, host_memory_id: M.id }];
    Object.assign(w.tables.memory_shared_experience_invitations![0]!, { status: "accepted", experience_id: experience });
    const host = async () => (await gives(VIEWER, `/memories/${M.id}/shared-experience`)).sharedExperience.members.find((m: any) => m.role === "host");
    assert.equal((await host()).memoryId, M.id, "control");
    RESTRICTIONS.banned.begin();
    const closed = await host();
    assert.deepEqual([closed.userId, closed.memoryId], [OWNER, null]);
  });

  it("an owner nobody asked about is closed", async () => {
    const owners = await askOwners(client, VIEWER, [NEIGHBOUR], undefined, "test");
    assert.deepEqual([VIEWER, NEIGHBOUR, OWNER].map((id) => owners.isOpen(id)), [true, true, false]);
  });

  it("the stories of everybody else stay in the feed", async () => {
    const theirs = story(NEIGHBOUR);
    w.tables.stories!.push(theirs);
    RESTRICTIONS.deactivated.begin();
    assert.deepEqual(await storyFeed(VIEWER), [theirs.id]);
  });
});

describe("an account that cannot be read", () => {
  const says = () => logged.filter((l) => l.includes("account") && l.includes("withheld"));

  it("shows nothing it decides: a list says it could not load, everything else is refused, and each says so in the log", async () => {
    const before = traces();
    ownersUnreadable = true;
    const could = { 503: "could not check", 404: "no such thing" } as const;
    const answers: Record<string, [string, string, unknown?]> = {
      "the story feed": ["GET", "/stories/feed"],
      "the page of the story": ["GET", `/stories/${S.id}`],
      "a reaction": ["POST", `/stories/${S.id}/react`, { emoji: "🔥" }],
      "a reply": ["POST", `/stories/${S.id}/reply`, { message: "Where?" }],
      "the public list": ["GET", "/memories"],
      "the list on the profile": ["GET", `/users/${OWNER}/memories`],
      "what the reader saved": ["GET", "/me/saved-memories"],
      "the search on the profile": ["POST", "/memories/search", { intent: { kind: "public", ownerId: OWNER } }],
      "the search in a trip": ["POST", "/memories/search", { intent: { kind: "crew_trip", tripId: TRIP } }],
      "the page of the memory": ["GET", `/memories/${M.id}`],
      "a like": ["POST", `/memories/${M.id}/like`],
      "a stamp": ["POST", "/stamps", { entityType: "memory", entityId: M.id }],
    };
    // Some doors have no logger of the request; there the line goes to the server's own.
    const serverLog = logger.error;
    logger.error = ((...parts: unknown[]) => { logged.push(JSON.stringify(parts)); }) as typeof logger.error;
    try {
      for (const [name, [method, path, body]] of Object.entries(answers)) {
        logged = [];
        const r = await call(VIEWER, method, path, body);
        assert.ok(r.status in could, `${name}: ${r.status} ${JSON.stringify(r.body)}`);
        assert.equal(r.status === 503, /list|feed|saved|search/.test(name), `${name}: ${r.status}`);
        assert.ok(!JSON.stringify(r.body).includes(TITLE), name);
        assert.ok(says().length >= 1, `${name}: ${logged.join("\n")}`);
      }
      const quiet = Object.entries(MEMORY_DOORS).filter(([name]) => /picture|card|link|preview|invitation|assistant/.test(name));
      assert.equal(quiet.length, 8);
      for (const [name, door] of [["the picture of the story", STORY_DOORS["the picture"]!] as const, ...quiet]) {
        logged = [];
        assert.equal(await door(VIEWER), false, name);
        if (!name.startsWith("the assistant")) assert.ok(says().length >= 1, `${name}: ${logged.join("\n")}`); // its tools write with a logger of their own
      }
    } finally { logger.error = serverLog; }
    assert.deepEqual(traces(), before, "nothing was written");

    ownersUnreadable = false;
    assert.deepEqual(await openDoors(VIEWER, STORY_DOORS), Object.keys(STORY_DOORS), "control: the same doors open when it can be read");
    assert.deepEqual(await openDoors(VIEWER, MEMORY_DOORS), Object.keys(MEMORY_DOORS), "control");
  });

  it("one account that comes back broken, or not at all, closes itself and nobody else's list", async () => {
    const theirStory = story(NEIGHBOUR), theirMemory = memory(NEIGHBOUR);
    w.tables.stories!.push(theirStory);
    w.tables.memories!.push(theirMemory);
    w.tables.memory_saves!.push({ memory_id: theirMemory.id, user_id: VIEWER, created_at: inHours(-1) });
    const lists: Record<string, [() => Promise<string[]>, Row, Row]> = {
      "the story feed": [() => storyFeed(VIEWER), S, theirStory],
      "the public list": [() => memoryIds(VIEWER, "/memories"), M, theirMemory],
      "the list of one place": [() => memoryIds(VIEWER, "/memories?city=Da%20Nang"), M, theirMemory],
      "what the reader saved": [() => memoryIds(VIEWER, "/me/saved-memories"), M, theirMemory],
    };
    for (const [name, [list, ofOwner, ofNeighbour]] of Object.entries(lists)) assert.deepEqual((await list()).sort(), [ofOwner.id, ofNeighbour.id].sort(), `${name}: control`);
    const broken: Record<string, () => void> = {
      "the restrictions are not a list": () => { ownerRow().user_account_states = null; },
      "there is no profile": () => { w.tables.profiles = w.tables.profiles!.filter((p) => p.id !== OWNER); },
    };
    for (const [what, breaks] of Object.entries(broken)) {
      breaks();
      for (const [name, [list, , ofNeighbour]] of Object.entries(lists)) {
        logged = [];
        assert.deepEqual(await list(), [ofNeighbour.id], `${what}: ${name}`);
        assert.equal(says().length, 1, `${what}: ${name}: ${logged.join("\n")}`);
      }
      assert.equal((await call(VIEWER, "GET", `/stories/${S.id}`)).status, 404, what);
      assert.equal((await call(VIEWER, "GET", `/memories/${M.id}`)).status, 404, what);
      assert.equal(await STORY_DOORS["the picture"]!(VIEWER), false, what);
      assert.equal(await MEMORY_DOORS["the picture"]!(VIEWER), false, what);
    }
  });

  it("leaves the reader's own memories and stories alone", async () => {
    const mine = memory(VIEWER), myStory = story(VIEWER);
    w.tables.memories = [mine];
    w.tables.stories = [myStory];
    ownersUnreadable = true;
    assert.deepEqual(await memoryIds(VIEWER, "/memories"), [mine.id]);
    assert.deepEqual(await memoryIds(VIEWER, `/users/${VIEWER}/memories`), [mine.id]);
    assert.equal((await gives(VIEWER, `/stories/${myStory.id}`)).id, myStory.id);
    assert.deepEqual(ownerReads.map(String), []);
  });
});

describe("what a trip and a profile make of the memories of one person", () => {
  for (const [name, path] of Object.entries({ "the recap of a trip": `/trips/${TRIP}/memories/recap`, "the highlights of a profile": `/users/${OWNER}/memories/highlights` })) {
    it(`${name}: refused while that person's account is closed`, async () => {
      assert.ok(JSON.stringify(await gives(VIEWER, path)).includes(M.id), "control");
      RESTRICTIONS.suspended.begin();
      const closed = await call(VIEWER, "GET", path);
      assert.equal(closed.status, 404, JSON.stringify(closed.body));
      RESTRICTIONS.suspended.end();
      ownersUnreadable = true;
      assert.equal((await call(VIEWER, "GET", path)).status, 503);
    });
  }
});

describe("posting an old story again", () => {
  const again = () => call(OWNER, "POST", `/stories/${S.id}/repost`);
  beforeEach(() => { Object.assign(S, { expires_at: inHours(-3), state: "expired" }); });

  for (const name of ["deactivated", "pending_deletion"] as const) {
    it(`${name}: refused, and the story stays where it was`, async () => {
      RESTRICTIONS[name].begin();
      const row = { ...S };
      assert.equal((await again()).status, 403);
      assert.deepEqual(S, row);
    });
  }

  it("works for an active account", async () => {
    const r = await again();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(S.state, "active");
    assert.ok(Date.parse(S.expires_at) > Date.now());
  });
});
