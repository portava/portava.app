/**
 * Who was only given back the record of an ended trip is no crew of it: not for
 * a memory, and not for a highlight. A story has had that rule before.
 *
 * It holds for both people. They do not get what the crew shares, and the crew
 * does not get what they share with "the crew". Every door is the real route
 * over a real supabase-js client; the database behind it answers with the
 * columns a query asks for and no others (helpers/ownedFilesWorld.ts), so a
 * query that forgets the member's access fails here.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripRecordIsNoCrew.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { authorizeMediaAccess } from "../lib/mediaAccess.js";
import { executeMemoryCompassTool } from "../compass/MemoryCompassTools.js";
import { resolveRevocationTargets } from "../services/memory/memoryAudienceRevocation.js";
import { viewerRosters } from "../services/layover/LayoverPresenceStore.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const person = (n: number) => `a9000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
/** The organizer, somebody on the trip, and somebody who holds its record and no more. */
const ORGANIZER = person(1), CREW = person(2), RECORD = person(3);
const TRIP = "a9000000-0000-4000-b000-000000000001", OTHER_TRIP = "a9000000-0000-4000-b000-000000000002";
const COLLECTION = "a9000000-0000-4000-b000-000000000003";
const TITLE = "Evening on the pier";
const inHours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
const day = (n: number) => inHours(n * 24).slice(0, 10);

type Row = Record<string, any>;
let w: OwnedFilesWorld;
let server: http.Server;
let base = "";

const pathOf = (owner: string) => `${owner}/evening.jpg`;
const memoryOf = (owner: string, over: Row = {}): Row => ({
  id: randomUUID(), owner_id: owner, title: TITLE, caption: null, state: "published", visibility: "trip_crew", allowed_user_ids: [], hidden_user_ids: [],
  trip_id: TRIP, place_id: null, location_city: "Da Nang", location_country: "Vietnam", starts_at: null, ends_at: null, passport_section: null,
  created_at: inHours(-2), updated_at: inHours(-2), published_at: inHours(-2), ...over,
});
const highlightOf = (owner: string, over: Row = {}): Row => ({
  id: randomUUID(), owner_id: owner, media_url: `post-media/${pathOf(owner)}`, media_type: "image/jpeg", visibility: "trip_only",
  created_at: inHours(-1), expires_at: inHours(5), deleted_at: null, archived_at: null, pinned_at: null, ...over,
});
const seat = (trip: string, id: string, over: Row = {}): Row => ({ trip_id: trip, user_id: id, role: "member", status: "accepted", permissions: {}, ...over });
const RECORD_ONLY = { permissions: { access: "retained_record_only" } };
const seatOf = (id: string) => w.tables.trip_members!.find((r) => r.trip_id === TRIP && r.user_id === id)!;

/** The one memory there is, with its photo, saved and collected by everybody. */
const remember = (m: Row): Row => {
  const readers = [ORGANIZER, CREW, RECORD].filter((id) => id !== m.owner_id);
  w.tables.memories = [m];
  w.tables.memory_items = [{ id: randomUUID(), memory_id: m.id, media_url: `post-media/${pathOf(m.owner_id)}`, media_type: "image/jpeg", caption: null, position: 0, visibility: null, created_at: inHours(-2) }];
  w.tables.memory_saves = readers.map((id) => ({ memory_id: m.id, user_id: id, created_at: inHours(-1) }));
  w.tables.collections = readers.map((id, i) => ({ id: `${COLLECTION.slice(0, -1)}${i + 4}`, owner_id: id }));
  w.tables.collection_items = w.tables.collections.map((c) => ({ id: randomUUID(), collection_id: c.id, entity_type: "memory", entity_id: m.id, saved_at: inHours(-1) }));
  return m;
};

beforeEach(() => {
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  const ids = [ORGANIZER, CREW, RECORD];
  for (const id of ids) w.tokens[id] = id;
  w.tables.feature_flags = [];
  w.tables.profiles = ids.map((id) => ({
    id, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: id.slice(-4), name: "N",
    avatar_url: null, cover_photo_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z", verified: false,
  }));
  w.tables.user_follows = ids.flatMap((a) => ids.filter((b) => b !== a).map((b) => ({ follower_id: a, following_id: b })));
  w.tables.trips = [{ id: TRIP, owner_id: ORGANIZER, title: "Da Nang", destination_city: "Da Nang", destination_country: "Vietnam", cover_url: null, status: "completed", start_date: day(-9), end_date: day(-3), timezone: "Asia/Ho_Chi_Minh", created_at: inHours(-300) }];
  w.tables.trip_members = [seat(TRIP, ORGANIZER, { role: "owner" }), seat(TRIP, CREW), seat(TRIP, RECORD, RECORD_ONLY)];
  _setTestClient(w.client, true);
});

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  for (const name of ["memories", "highlights", "collections", "contentStamps", "mediaFile"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => { server.closeAllConnections(); server.close(); _clearTestClient(); });

async function call(who: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const r = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${who}`, "content-type": "application/json", "idempotency-key": randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
type Door = (who: string) => Promise<boolean>;
/** Open when the answer names the thing; shut when there is no such thing for this person. Any other answer is a fault of the test. */
const acts = (method: string, path: string, body?: unknown): Door => async (who) => {
  const r = await call(who, method, path, body);
  assert.ok([200, 201, 204, 404].includes(r.status), `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.status !== 404;
};
/** `refused`: the word with which a list that is not for everybody turns this person away. */
const lists = (path: string, id: string, refused?: string): Door => async (who) => {
  const r = await call(who, "GET", path);
  if (refused && r.status === 403 && r.body?.error === refused) return false;
  assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`);
  return JSON.stringify(r.body).includes(id);
};
const picture = (owner: string): Door => async (who) => {
  const opens = await authorizeMediaAccess(w.client, who, "post-media", pathOf(owner));
  const signed = (await call(who, "POST", "/media/sign", { urls: [`post-media/${pathOf(owner)}`] })).body?.signed ?? {};
  assert.equal(Boolean(signed[`post-media/${pathOf(owner)}`]), opens, "an address is given to exactly those who may open the file");
  return opens;
};
const told = (tool: string, args: Record<string, unknown>): Door => async (who) =>
  JSON.stringify(await executeMemoryCompassTool(w.client, who, tool, args)).includes(TITLE);

const memoryDoors = (m: Row): Record<string, Door> => ({
  "the page": acts("GET", `/memories/${m.id}`),
  "the list on the profile": lists(`/users/${m.owner_id}/memories`, m.id),
  "what the reader saved": lists("/me/saved-memories", m.id),
  "the preview in a collection": async (who) => {
    const own = w.tables.collections!.find((c) => c.owner_id === who)!;
    return lists(`/users/me/collections/${own.id}/items?limit=100`, TITLE)(who);
  },
  "the search in the trip": async (who) => {
    const r = await call(who, "POST", "/memories/search", { intent: { kind: "crew_trip", tripId: TRIP } });
    assert.ok([200, 403, 404].includes(r.status), JSON.stringify(r.body));
    return JSON.stringify(r.body).includes(m.id);
  },
  "a like": acts("POST", `/memories/${m.id}/like`),
  "a save": acts("POST", `/memories/${m.id}/save`),
  "a stamp": acts("POST", "/stamps", { entityType: "memory", entityId: m.id }),
  "the assistant, about the memory": told("memory_get", { memoryId: m.id }),
  "the assistant, about the trip": told("memory_get_trip_memories", { tripId: TRIP }),
  "the picture": picture(m.owner_id),
  // These two are made of the organizer's memories alone.
  ...(m.owner_id === ORGANIZER ? {
    "the memory of the trip": acts("GET", `/trips/${TRIP}/memory`),
    "the recap of the trip": acts("GET", `/trips/${TRIP}/memories/recap`),
  } : {}),
});
const highlightDoors = (h: Row): Record<string, Door> => ({
  "the page": acts("GET", `/highlights/${h.id}`),
  "the list on the profile": lists(`/users/${h.owner_id}/highlights`, h.id),
  "the active list": lists("/highlights/active", h.id),
  "the active list of the trip": lists(`/highlights/active?tripId=${TRIP}`, h.id, "not_member"),
  "the feed of the people one follows": lists("/highlights/following-feed", h.id),
  "a view": acts("POST", `/highlights/${h.id}/view`),
  "a like": acts("POST", `/highlights/${h.id}/like`),
  "the picture": picture(h.owner_id),
});
const open = async (who: string, doors: Record<string, Door>): Promise<string[]> => {
  const out: string[] = [];
  for (const [name, door] of Object.entries(doors)) if (await door(who)) out.push(name);
  return out;
};

const KINDS = {
  memory: (owner: string) => memoryDoors(remember(memoryOf(owner))),
  highlight: (owner: string) => { const h = highlightOf(owner); w.tables.highlights = [h]; return highlightDoors(h); },
};

for (const [kind, shareAs] of Object.entries(KINDS)) {
  describe(`a ${kind} for the crew of a trip`, () => {
    it("opens every door to the crew, and none to who only holds the trip's record", async () => {
      const doors = shareAs(ORGANIZER);
      assert.deepEqual(await open(CREW, doors), Object.keys(doors), "the crew");
      assert.deepEqual(await open(RECORD, doors), [], "the record of the trip");
    });

    it("opens none to the crew when its owner only holds the record", async () => {
      const doors = shareAs(RECORD);
      assert.deepEqual(await open(CREW, doors), [], "the crew");
      assert.deepEqual(await open(ORGANIZER, doors), [], "the organizer");
      assert.equal(await doors["the page"]!(RECORD), true, "it stays its owner's own");
      assert.equal(await doors["the picture"]!(RECORD), true, "with its picture");
    });

    it("opens again both ways once they are on the trip again", async () => {
      seatOf(RECORD).permissions = {};
      const doors = shareAs(ORGANIZER);
      assert.deepEqual(await open(RECORD, doors), Object.keys(doors));
      const theirs = shareAs(RECORD);
      assert.deepEqual(await open(CREW, theirs), Object.keys(theirs));
    });

    it("an organizer who only holds the record is no crew either: their row counts, not that the trip was theirs", async () => {
      const doors = shareAs(CREW);
      assert.deepEqual(await open(ORGANIZER, doors), Object.keys(doors), "control");
      Object.assign(seatOf(ORGANIZER), RECORD_ONLY);
      assert.deepEqual(await open(ORGANIZER, shareAs(CREW)), []);
    });
  });
}

describe("what the record of a trip does not take away", () => {
  it("a memory of the trip for everybody opens for them too", async () => {
    const m = remember(memoryOf(ORGANIZER, { visibility: "public" }));
    const doors = memoryDoors(m);
    for (const door of ["the page", "the list on the profile", "a like", "a stamp", "the picture"]) assert.equal(await doors[door]!(RECORD), true, door);
  });

  it("a highlight for trips opens through another trip they are both on", async () => {
    w.tables.trips!.push({ id: OTHER_TRIP, owner_id: CREW, cover_url: null, status: "active", created_at: inHours(-9) });
    w.tables.trip_members!.push(seat(OTHER_TRIP, ORGANIZER), seat(OTHER_TRIP, RECORD));
    const h = highlightOf(ORGANIZER);
    w.tables.highlights = [h];
    const doors = highlightDoors(h);
    delete doors["the active list of the trip"]; // the list of the ended trip
    assert.deepEqual(await open(RECORD, doors), Object.keys(doors));
  });
});

describe("what is made for the crew leaves the holder of the record out", () => {
  it("the page of the trip's highlights shows none of theirs, not even one for everybody", async () => {
    const theirs = highlightOf(RECORD, { visibility: "public" });
    w.tables.highlights = [theirs];
    assert.equal(await lists(`/highlights/active?tripId=${TRIP}`, theirs.id)(CREW), false);
    assert.equal(await lists("/highlights/active", theirs.id)(CREW), true, "elsewhere it is there for everybody");
    seatOf(RECORD).permissions = {};
    assert.equal(await lists(`/highlights/active?tripId=${TRIP}`, theirs.id)(CREW), true, "control");
  });

  it("a new memory of the trip tags the crew, and not them", async () => {
    const r = await call(ORGANIZER, "POST", `/trips/${TRIP}/memory`);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual((w.tables.memory_tags ?? []).map((t) => t.tagged_user_id), [CREW]);
  });

  it("they cannot share with the crew: nobody would get it, and they are told so", async () => {
    const share = () => call(RECORD, "POST", "/memories", { title: TITLE, visibility: "trip_crew", tripId: TRIP, state: "published" });
    const refused = await share();
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.reason, "trip_crew_owner_not_crew");
    assert.deepEqual(w.tables.memories ?? [], []);
    seatOf(RECORD).permissions = {};
    assert.equal((await share()).status, 201, "control");
  });
});

describe("a stamp on a memory for the crew asks who the crew is, as the page does", () => {
  it("a crew that cannot be read takes no stamp", async () => {
    const stamp = memoryDoors(remember(memoryOf(ORGANIZER)))["a stamp"]!;
    for (const table of ["trip_members", "trips"]) {
      w.readErrors[table] = { code: "57014", message: "statement timeout" };
      assert.equal(await stamp(CREW), false, table);
      delete w.readErrors[table];
    }
    assert.deepEqual(w.tables.content_stamps ?? [], []);
    assert.equal(await stamp(CREW), true, "control");
  });
});

describe("two places still count the holder of the record, so that nothing more is shown", () => {
  it("a changed audience also clears what they may have kept from before", async () => {
    const audience = { visibility: "trip_crew", trip_id: TRIP };
    const { targets, degraded } = await resolveRevocationTargets(w.client, { memoryId: randomUUID(), ownerId: ORGANIZER, previous: audience, next: { ...audience, visibility: "only_me" } });
    assert.deepEqual(targets, [ORGANIZER, CREW, RECORD]);
    assert.deepEqual(degraded, []);
  });

  it("the people of the trip are still known by name, so no count is shown beside them", async () => {
    w.tables.trip_members = [seat(TRIP, ORGANIZER, { role: "owner" }), seat(TRIP, RECORD, RECORD_ONLY)];
    const read = await viewerRosters(w.client, ORGANIZER, TRIP, new Date().toISOString(), null);
    assert.deepEqual(read, { ok: true, nonEmpty: true, rosters: ["trip_crew"] });
  });
});
