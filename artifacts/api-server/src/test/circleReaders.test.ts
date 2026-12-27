/**
 * Who is in a trusted circle, for everything that asks circle_memberships (lib/circleMembers.ts).
 *
 * A block ends the membership, but a row can be left: that write failed, or the block is older than it. So a leftover row
 * across a block with the circle's owner opens nothing, in either direction, and blocks that cannot be read are "try
 * again", never "you are not in it". Ben has such a row here. Also: what somebody across a block with the owner may do
 * with a meetup of the circle, whom an invitation reaches, who writes into the circle's chat through a meetup, into which
 * circle a host may put an event, and that ending a block puts nobody back.
 *
 * The events here are for a circle or for a trip, as they will be once src/test/db/fixtures/eventAudienceProposal.sql is
 * applied. The database of today has no such label and stores no such event: so every world of this file says
 * eventAudiences "proposed". What is answered today is in eventLists.test.ts.
 *
 * The last part holds the list of all readers.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/circleReaders.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { buildStructuredCompassContext } from "../compass/CompassStructuredContext.js";
import { buildMemoryPromptBlock, isCircleMember, teachMemory } from "../compass/CompassMemoryService.js";
import { loadCircleMemoryPreferenceTags } from "../compass/CompassRecommendationEngine.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { runLiveCheck } from "../compass/CompassLiveEngine.js";
import { runSense } from "../compass/CompassSenseEngine.js";
import { getWhosAround } from "../compass/CompassSocialEngine.js";
import { executeCompassTool } from "../compass/CompassTools.js";
import { membersOfCircles, withoutBlockedMembers } from "../lib/circleMembers.js";
import { retrieveCircleContext } from "../lib/discoveryCandidates/retrievals.js";
import { openPlace } from "../lib/eventListWindow.js";
import { readEventViewAccess, savedEventIds } from "../lib/eventViewAccess.js";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { circleMeetupsClosedTo, meetupEntry, openMeetups, readMeetupTripPeople } from "../lib/meetupTripAccess.js";
import { resolveContext } from "../lib/privacyResolver.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { verifyScopeMembership } from "../routes/locateFriends.js";
import { canReadMemory } from "../services/memory/memoryReadPolicy.js";
import { resolveSharedMeetups } from "../services/telegraph/sharedContext.js";
import { resolvePrivacyVerdict } from "../services/telegraphChatSuggestions.js";
import { ANA, BEN, CAM, DAN, DIRECTIONS, JOINED, world, type Row, type World } from "./helpers/circleWorld.js";
import { databaseReaders, databaseReadersUsed, migrations, namesOf, readers, readsOf, serverCode } from "./helpers/tableReaders.js";

const uuid = (n: number) => `${String(n).repeat(8)}-2222-4222-8222-222222222222`;
const [EVENT, OWN_EVENT, DRAFT, MEET, BENS, ON_TRIP, TRIP, POST, OPTION] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(uuid) as [string, string, string, string, string, string, string, string, string];
process.env.SESSION_SECRET ??= "test-only-key-of-the-event-list-cursor"; const PLACE = uuid(0), SOON = new Date(Date.now() + 86_400_000).toISOString(), LATER = new Date(Date.now() + 90_000_000).toISOString();
const DOWN = (op: { table: string }) => op.table === "blocks";

let server: http.Server, base = "";
const logged: string[] = [];
const log = { error: (_o: unknown, m: string) => { logged.push(m); }, warn() {}, info() {}, debug() {} };
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = log; next(); });
  for (const name of ["friends", "requests", "blocks", "availability", "events", "meetups", "profileTabs", "contentStamps", "contentTranslation", "posts", "messaging"]) app.use((await import(`../routes/${name}.js`)).default);
  app.use((err: any, _req: any, res: any, _next: any) => { res.status(err.status ?? 500).json({ error: err.code ?? "internal", message: err.message }); });
  await new Promise<void>((done) => { server = app.listen(0, "127.0.0.1", () => done()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); _clearTestClient(); _setTestServiceClient(null); });

async function call(w: World, who: string, method: string, path: string, body?: Row) {
  w.as(who); _setTestClient(w.sc, true); _setTestServiceClient(w.sc);
  logged.length = 0; w.writes.length = 0;
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const text = await r.text();
  const answer = (text ? JSON.parse(text) : null) as any;
  return { status: answer?.locked ? 403 : r.status, body: answer }; // an event that is closed to somebody says only that it is locked
}

const event = (id: string, host_id: string, circle_id: string | null, over: Row = {}) => ({ id, host_id, circle_id, title: "Dinner", visibility: "circle", state: "open", trip_id: null, starts_at: SOON, ends_at: null, updated_at: JOINED, ...over });
const meetup = (id: string, creator_id: string, over: Row = {}) => ({ id, creator_id, circle_owner_id: ANA, trip_id: null, title: "Coffee", visibility: "circle", status: "active", starts_at: null, updated_at: new Date().toISOString(), ...over });
const invited = (meetup_id: string, user_id: string, status = "going") => ({ id: `${meetup_id}:${user_id}`, meetup_id, user_id, status, invited_at: JOINED });

/** Ben has the membership row, everywhere it opens something. With `by` and `whom` a block came after it. */
function leftover(by?: string, whom?: string, over: Parameters<typeof world>[0] = {}): World {
  const w = world({ ...over, eventAudiences: "proposed" });
  Object.assign(w.tables.circle_memberships![0]!, { created_at: JOINED, status: "accepted" });
  w.tables.circle_memberships!.push({ user_id: ANA, other_id: BEN, created_at: JOINED, status: "accepted", owner: { id: ANA, handle: "ana" } });
  Object.assign(w.tables, {
    feature_flags: ["events_enabled", "COMPASS_ENABLED"].map((flag) => ({ flag, enabled: true })),
    circles: [{ id: "circle", name: "Family", owner_id: ANA }],
    events: [event(EVENT, CAM, ANA), event(OWN_EVENT, BEN, null, { visibility: "public", starts_at: JOINED })],
    event_drafts: [{ id: DRAFT, host_id: BEN, data: { title: "Dinner", startsAt: SOON, locationName: "Alfama", visibility: "circle", circleId: ANA } }],
    meetups: [meetup(MEET, CAM), meetup(BENS, BEN), meetup(ON_TRIP, CAM, { trip_id: TRIP, visibility: "invitees" })],
    meetup_invites: [], meetup_time_options: [{ id: OPTION, meetup_id: BENS, proposed_date: "2027-01-02", proposed_time: "18:00:00" }], meetup_time_votes: [],
    trips: [{ id: TRIP, owner_id: ANA }],
    trip_members: [[ANA, "owner"], [BEN, "member"], [CAM, "member"]].map(([user_id, role]) => ({ trip_id: TRIP, user_id, role, status: "accepted" })),
    posts: [{ id: POST, author_id: ANA, visibility: "public", status: "active", post_status: "published", comments_setting: "circle", trip_id: null, deleted_at: null }],
    compass_memories: [{ id: "m", user_id: BEN, scope: "circle", circle_owner_id: ANA, content: "museums", category: "food", source: "taught", confidence: 1 }],
    compass_graph_edges: [BEN, CAM].flatMap((who) => [{ edge_type: "experienced", src_key: who, dst_key: `at-${who}` }, { edge_type: "at_place", src_key: `at-${who}`, dst_key: PLACE }]),
  });
  if (by && whom) w.block(by, whom);
  return w;
}

describe("the rule", () => {
  const rows = (w: World, at: Row, make = (q: any) => q) => withoutBlockedMembers<any>(w.sc, at, make(w.sc.from("circle_memberships").select("*")));
  const one = (q: any) => q.eq("user_id", ANA).eq("other_id", BEN).maybeSingle();
  for (const [who, by, whom] of DIRECTIONS) it(`${who}: the row is no membership, alone and in a list, whatever form the ids have`, async () => {
    const w = leftover(by, whom);
    assert.deepEqual(await rows(w, { ownerId: ANA, memberId: BEN }, one), { data: null, error: null });
    const from = w.sc.from, small = (v: any) => (Array.isArray(v) ? v.map((x) => x.toLowerCase()) : v.toLowerCase()); // the database compares ids, not letters
    w.sc.from = (table: string) => { const q = from(table); for (const k of ["eq", "in"]) { const was = q[k]; q[k] = (c: string, v: unknown) => was(c, small(v)); } return q; };
    for (const at of [{ ownerId: ANA.toUpperCase(), memberId: BEN }, { ownerId: ANA, memberId: BEN.toUpperCase() }]) assert.equal((await rows(w, at, one)).data, null);
    assert.deepEqual((await rows(w, { ownerId: ANA })).data.map((r: Row) => r.other_id), [CAM]);
    assert.deepEqual((await rows(w, {})).data.map((r: Row) => r.other_id), [CAM]);
    assert.deepEqual((await rows(w, { memberId: BEN }, (q) => q.eq("other_id", BEN))).data, []);
  });
  it("a block between two members, or with somebody else, changes nothing", async () => {
    const w = leftover(BEN, CAM);
    w.block(DAN, BEN);
    assert.ok((await rows(w, { ownerId: ANA, memberId: BEN }, one)).data);
    assert.deepEqual((await rows(w, { ownerId: ANA })).data.map((r: Row) => r.other_id), [CAM, BEN]);
  });
  it("blocks that cannot be read, and a row that does not say whose it is, are a failed read", async () => {
    for (const [w, at, make] of [[leftover(undefined, undefined, { fail: DOWN }), { ownerId: ANA, memberId: BEN }, one], [leftover(), {}, () => Promise.resolve({ data: [{ other_id: BEN }], error: null })]] as const) {
      const r = await rows(w, at, make);
      assert.deepEqual([r.data, r.error.code], [null, "degraded_unavailable"]);
    }
  });
  it("a failed read and no row stay what they are, without a read of the blocks", async () => {
    const down = leftover(undefined, undefined, { fail: (op) => op.table === "circle_memberships" });
    assert.equal((await rows(down, { ownerId: ANA, memberId: BEN }, one)).error.code, "57P01");
    const w = leftover();
    assert.deepEqual(await rows(w, { ownerId: ANA, memberId: DAN }, (q) => q.eq("other_id", DAN).maybeSingle()), { data: null, error: null });
    assert.equal(w.counts.get("blocks:select"), undefined);
  });
  it("one person in many circles is one read of the blocks in each direction", async () => {
    const w = leftover(DAN, BEN);
    w.tables.circle_memberships!.push({ user_id: DAN, other_id: BEN }, { user_id: CAM, other_id: BEN });
    assert.deepEqual((await rows(w, { memberId: BEN }, (q) => q.eq("other_id", BEN))).data.map((r: Row) => r.user_id), [ANA, CAM]);
    assert.equal(w.counts.get("blocks:select"), 2);
  });

  describe("many people, each asked about another circle", () => {
    const id = (kind: number, i: number) => `00000000-0000-4000-8000-${String(kind * 1000 + i).padStart(12, "0")}`;
    const pairs = Array.from({ length: 60 }, (_, i) => ({ ownerId: id(1, i), personId: id(2, i) }));
    /** The two tables, with the row cap of the database and the exact count; `asked` holds the table of every read. */
    const database = (blocks: Row[], { cap = 1000, down = "", more = [] as Row[] } = {}) => {
      const tables: Record<string, Row[]> = { circle_memberships: [...pairs.slice(1).map((p) => ({ user_id: p.ownerId, other_id: p.personId })), ...more], blocks }, asked: string[] = [];
      const sc = { from: (table: string) => {
        asked.push(table);
        let rows = tables[table]!;
        const q: any = {
          select: () => q, in: (column: string, ids: string[]) => { rows = rows.filter((row) => ids.includes(row[column])); return q; },
          then: (done: any, failed: any) => Promise.resolve(table === down ? { data: null, count: null, error: { message: "down" } } : { data: rows.slice(0, cap), count: rows.length, error: null }).then(done, failed),
        };
        return q;
      } };
      return { sc, asked };
    };
    const inside = async (sc: any) => { const read = await membersOfCircles(sc, pairs); return read.ok && pairs.filter((p) => read.has(p.ownerId, p.personId)).map((p) => pairs.indexOf(p)); };
    const from2 = pairs.map((_, i) => i).slice(3);
    const across = [{ blocker_id: pairs[1]!.ownerId, blocked_id: pairs[1]!.personId }, { blocker_id: pairs[2]!.personId, blocked_id: pairs[2]!.ownerId }];

    it("is one read of the memberships and one of the blocks in each direction", async () => {
      const { sc, asked } = database(across);
      assert.deepEqual(await inside(sc), from2);
      assert.deepEqual(asked, ["circle_memberships", "blocks", "blocks"]);
    });
    it("a member of a circle that nobody asked about is not mixed in, nor is a block between two others", async () => {
      const more = [{ user_id: pairs[0]!.ownerId, other_id: pairs[5]!.personId }], other = { blocker_id: pairs[4]!.ownerId, blocked_id: pairs[5]!.personId };
      const { sc } = database([...across, other], { more });
      assert.deepEqual(await inside(sc), from2);
      const read = await membersOfCircles(sc, pairs);
      assert.equal(read.ok && read.has(pairs[0]!.ownerId, pairs[5]!.personId), false);
    });
    it("an answer that the database cut short is asked again in parts, never taken as whole", async () => {
      // Every owner blocked twenty people of the other circles: more rows than one answer holds, and the ones that count stand last.
      const others = pairs.flatMap((p, i) => Array.from({ length: 20 }, (_, n) => ({ blocker_id: p.ownerId, blocked_id: pairs[(i + n + 5) % 60]!.personId })));
      const { sc, asked } = database([...others, ...across]);
      assert.deepEqual(await inside(sc), from2);
      assert.equal(asked.filter((table) => table === "blocks").length, 6, "the two directions, and then each half of the pairs");
    });
    it("a table that cannot be read is a failed read", async () => {
      for (const down of ["circle_memberships", "blocks"]) assert.equal(await inside(database(across, { down }).sc), false, down);
    });
  });
});

describe("a leftover row opens nothing: routes", () => {
  type Door = readonly [name: string, method: string, path: string, body: Row | undefined, open: number, closed: number];
  const DOORS: readonly Door[] = [
    ["the members", "GET", `/circles/${ANA}/members`, undefined, 200, 403],
    ["whom to invite", "GET", `/circles/${ANA}/invitable-users`, undefined, 200, 403],
    ["the availability", "GET", `/circles/${ANA}/availability`, undefined, 200, 403],
    ["changing the availability", "PATCH", `/circles/${ANA}/availability`, { openToMeet: true }, 200, 403],
    ["a new meetup", "POST", "/meetups", { title: "Coffee", circleOwnerId: ANA, visibility: "circle" }, 201, 403],
    ["a meetup of the circle", "GET", `/meetups/${MEET}`, undefined, 200, 404],
    ["an event of the circle", "GET", `/events/${EVENT}`, undefined, 200, 403],
    ["a new event", "POST", "/events", { title: "Dinner", visibility: "circle", circleId: ANA }, 201, 403],
    ["publishing a draft", "POST", `/events/drafts/${DRAFT}/publish`, {}, 201, 403],
    ["moving an event there", "PATCH", `/events/${OWN_EVENT}`, { circleId: ANA }, 200, 403],
    ["linking an event", "POST", `/events/${OWN_EVENT}/link-circle`, { circleId: ANA }, 200, 403],
    ["a stamp on an event", "POST", "/stamps", { entityType: "event", entityId: EVENT, stampType: "loved_it" }, 200, 404],
    ["the translation of an event", "GET", `/content/event/${EVENT}/translation?lang=pt`, undefined, 200, 404],
  ];
  const mine = (w: World) => ["events", "meetups"].flatMap((t) => w.tables[t]!.filter((r) => ![EVENT, OWN_EVENT, MEET, BENS, ON_TRIP].includes(r.id))).length
    + w.tables.events!.filter((r) => r.id === OWN_EVENT && r.circle_id !== null).length + (w.tables.messages ?? []).length;
  for (const [name, method, path, body, open, closed] of DOORS) {
    it(`${name}: a member (control)`, async () => {
      const w = leftover();
      const r = await call(w, BEN, method, path, body);
      if (name === "the translation of an event" || name === "a stamp on an event") assert.ok(![closed, 503].includes(r.status), JSON.stringify(r));
      else assert.equal(r.status, open, JSON.stringify(r));
    });
    for (const [who, by, whom] of DIRECTIONS) it(`${name}: ${who}`, async () => {
      const w = leftover(by, whom);
      const r = await call(w, BEN, method, path, body);
      assert.deepEqual([r.status, mine(w)], [closed, 0], JSON.stringify(r));
    });
    it(`${name}: blocks that cannot be read`, async () => {
      const w = leftover(undefined, undefined, { fail: DOWN });
      const r = await call(w, BEN, method, path, body);
      if (name !== "the translation of an event" && name !== "a stamp on an event") assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"], JSON.stringify(r));
      else assert.ok([404, 503].includes(r.status), JSON.stringify(r)); // the block with the host is asked first there
      assert.equal(mine(w), 0);
    });
  }

  it("the owner's lists leave the person out, and the member who stays sees the same", async () => {
    for (const [, by, whom] of DIRECTIONS) for (const viewer of [ANA, CAM]) {
      const w = leftover(by, whom);
      const ids = (rows: Row[]) => rows.map((r) => r.id ?? r.userId).filter((id: string) => id !== viewer);
      const other = viewer === ANA ? CAM : ANA;
      assert.deepEqual(ids((await call(w, viewer, "GET", `/circles/${ANA}/members`)).body.members), [other]);
      assert.deepEqual(ids((await call(w, viewer, "GET", `/circles/${ANA}/invitable-users`)).body.groupMembers), [other]);
    }
    const w = leftover();
    assert.equal((await call(w, ANA, "GET", `/circles/${ANA}/members`)).body.members.length, 2, "control");
  });

  it("the availability of a circle leaves the person out", async () => {
    const people = async (w: World) => ((await call(w, CAM, "GET", `/circles/${ANA}/availability`)).body.members as Row[]).map((m) => m.userId).sort();
    const accepted = (w: World) => { w.invite().status = "accepted"; return w; };
    assert.deepEqual(await people(accepted(leftover())), [ANA, BEN, CAM], "control");
    for (const [, by, whom] of DIRECTIONS) assert.deepEqual(await people(accepted(leftover(by, whom))), [ANA, CAM]);
  });

  it("the events of circles, and the circles on a profile", async () => {
    const seen = async (w: World) => [(await call(w, BEN, "GET", "/events/circles")).body.events.length, (await call(w, CAM, "GET", "/users/ben/circles")).body.items.length];
    const named = (w: World) => { Object.assign(w.tables.profiles![1]!, { username: "ben", handle: "ben" }); w.tables.profiles!.unshift(w.tables.profiles!.splice(1, 1)[0]!); return w; };
    assert.deepEqual(await seen(named(leftover())), [1, 1], "control");
    for (const [, by, whom] of DIRECTIONS) assert.deepEqual(await seen(named(leftover(by, whom))), [0, 0]);
    assert.equal((await call(leftover(undefined, undefined, { fail: DOWN }), BEN, "GET", "/events/circles")).status, 503);
    const fine = named(leftover());
    await call(fine, CAM, "GET", "/users/ben/circles");
    const last = fine.counts.get("blocks:select")!; // the profile and the viewer's own blocks are read before
    const r = await call(named(leftover(undefined, undefined, { fail: (op) => op.table === "blocks" && op.n === last })), CAM, "GET", "/users/ben/circles");
    assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"]);
  });

  it("somebody who may no longer comment does not count as writing a comment", async () => {
    const typing = async (between: () => void, w: World) => {
      assert.equal((await call(w, BEN, "POST", `/posts/${POST}/comments/typing`, { typing: true })).status, 200);
      between();
      const r = await call(w, CAM, "GET", `/posts/${POST}/comments/typing`);
      return r.status === 200 ? r.body.typingCount : r.status;
    };
    assert.equal(await typing(() => {}, leftover()), 1, "control");
    for (const [, by, whom] of DIRECTIONS) { const w = leftover(); assert.equal(await typing(() => w.block(by, whom), w), 0); }
  });

  it("a member read that fails is a 503, not an empty circle", async () => {
    for (const path of ["members", "invitable-users"]) for (const who of [ANA, BEN]) {
      const w = leftover(undefined, undefined, { fail: (op) => op.table === "circle_memberships" });
      assert.equal((await call(w, who, "GET", `/circles/${ANA}/${path}`)).status, 503, `${path} ${who}`);
    }
    const w = leftover(undefined, undefined, { fail: (op) => op.table === "user_friendships" });
    assert.equal((await call(w, ANA, "GET", `/circles/${ANA}/invitable-users`)).status, 503);
  });

  it("whom to invite: profiles that cannot be read are a 503, a circle without members is an empty list", async () => {
    const reads = leftover();
    await call(reads, ANA, "GET", `/circles/${ANA}/invitable-users`);
    const last = reads.counts.get("profiles:select")!; // the caller's own profile is read before
    const r = await call(leftover(undefined, undefined, { fail: (op) => op.table === "profiles" && op.n === last }), ANA, "GET", `/circles/${ANA}/invitable-users`);
    assert.deepEqual([r.status, r.body.error, r.body.groupMembers], [503, "degraded_unavailable", undefined]);
    const alone = leftover();
    alone.tables.circle_memberships = [];
    assert.deepEqual(await call(alone, ANA, "GET", `/circles/${ANA}/invitable-users`), { status: 200, body: { groupMembers: [], otherFollowers: [] } });
  });
});

describe("a leftover row opens nothing: everything that is not a route", () => {
  const profile = (userId: string) => ({ userId, blockedUserIds: [], blockerUserIds: [], mutedUserIds: [] }) as any;
  const context = (userId: string) => (w: World) => buildStructuredCompassContext(w.sc, profile(userId));
  const LOOKS: ReadonlyArray<readonly [string, (w: World) => Promise<boolean>]> = [
    ["an event", async (w) => (await readEventViewAccess(w.sc, event(EVENT, CAM, ANA), BEN)) === "allowed"],
    ["a saved event", async (w) => (await savedEventIds(w.sc, [event(EVENT, CAM, ANA)], BEN, new Map(), new Set(), new Map())).has(EVENT)],
    ["a memory for the circle", (w) => canReadMemory(w.sc, { id: "m", owner_id: ANA, state: "published", visibility: "circle_only" }, BEN, "single")],
    ["a shared location session", (w) => verifyScopeMembership(w.sc, "circle", "circle", BEN)],
    ["Compass: is a member", (w) => isCircleMember(w.sc, BEN, ANA)],
    ["Compass: memories in the prompt", async (w) => (await buildMemoryPromptBlock(w.sc, BEN, { circleOwnerId: ANA })).join().includes("[circle]")],
    ["Compass: memories in a recommendation", async (w) => (await loadCircleMemoryPreferenceTags(w.sc, BEN, ANA)).has("museums")],
    ["Compass: the circles in the context", async (w) => (await context(BEN)(w)).circles.length === 1],
    ["Compass: the members in the context of another member", async (w) => (await context(CAM)(w)).circles[0]?.memberHandles.join().includes("ben") ?? false],
    ["the privacy of a trip", async (w) => (await resolveContext(w.sc, BEN, TRIP)).isInTripOwnerCircle],
    ["suggestions in the chat", async (w) => (await resolvePrivacyVerdict(w.sc, BEN, "chat")).canUseCircleContext],
    ["places that two people of the circle know", async (w) => JSON.stringify(await retrieveCircleContext({ sc: w.sc, userId: ANA, cityPrefix: null, followedIds: new Set(), viewedPlaceIds: [], nowMs: Date.now(), memo: new Map() } as any)).includes(PLACE)],
  ];
  const ready = (w: World) => { w.tables.profiles![1]!.handle = "ben"; w.tables.message_threads![0]!.is_e2ee = false; return w; };
  for (const [name, looks] of LOOKS) it(name, async () => {
    assert.equal(await looks(ready(leftover())), true, "control");
    for (const [who, by, whom] of DIRECTIONS) assert.equal(await looks(ready(leftover(by, whom))), false, who);
    assert.notEqual(await looks(ready(leftover(undefined, undefined, { fail: DOWN }))).catch((e) => (e.status === 503 ? "refused" : e)), true, "unreadable");
  });

  it("an event says that it could not be checked", async () => {
    assert.equal(await readEventViewAccess(leftover(undefined, undefined, { fail: DOWN }).sc, event(EVENT, CAM, ANA), BEN), "unavailable");
  });

  it("Compass teaches a circle nothing on behalf of somebody across a block", async () => {
    for (const [, by, whom] of DIRECTIONS) await assert.rejects(teachMemory(leftover(by, whom).sc, BEN, "We like museums", { circleOwnerId: ANA }));
  });

  it("Compass: a recommendation for the group, for a former member and for one who stays", async () => {
    const asked = async (w: World, who: string) => {
      const people: string[][] = [], from = w.sc.from;
      w.sc.from = (table: string) => { const q = from(table), was = q.in; if (table === "profiles") q.in = (c: string, v: string[]) => { if (c === "id") people.push([...v]); return was(c, v); }; return q; };
      const r: any = await executeCompassTool(w.sc, who, profile(who), "get_group_recommendation", { circleName: "Family" });
      return { info: JSON.stringify(r), people: people[0] ?? [] };
    };
    assert.deepEqual((await asked(leftover(), CAM)).people.sort(), [ANA, BEN, CAM], "control");
    for (const [, by, whom] of DIRECTIONS) {
      assert.deepEqual((await asked(leftover(by, whom), CAM)).people.sort(), [ANA, CAM]);
      assert.match((await asked(leftover(by, whom), BEN)).info, /not a member of a circle by that name/);
    }
    for (const [table, n] of [["blocks", 3], ["blocks", 5], ["circles", 1], ["circles", 2], ["circle_memberships", 1], ["circle_memberships", 2]] as const) /* two reads of the blocks come first, for the viewer */ assert.match((await asked(leftover(undefined, undefined, { fail: (op) => op.table === table && op.n === n }), CAM)).info, /could not be read/, `${table} ${n}`);
  });
});

describe("a meetup of the circle, across a block with its owner", () => {
  /** Ben is invited to Cam's meetup in Ana's circle, and to one on a trip. The membership is gone, as after a block. */
  const setup = (by?: string, whom?: string, over = {}) => {
    const w = leftover(by, whom, over);
    if (by) w.tables.circle_memberships!.splice(1, 1);
    w.tables.meetup_invites!.push(invited(MEET, BEN), invited(MEET, CAM), invited(ON_TRIP, BEN));
    return w;
  };
  const listed = async (w: World, path: string, who = BEN) => ((await call(w, who, "GET", path)).body as any);
  const ids = (rows: Row[]) => rows.map((r) => r.meetupId ?? r.id).sort();

  for (const [who, by, whom] of DIRECTIONS) {
    it(`${who}: the invitation opens nothing any more; the meetup on a trip and the own one stay`, async () => {
      const w = setup(by, whom);
      assert.deepEqual([(await call(w, BEN, "GET", `/meetups/${MEET}`)).status, (await call(w, BEN, "POST", `/meetups/${MEET}/rsvp`, { status: "maybe" })).status, w.writes], [404, 404, []]);
      assert.deepEqual(ids((await listed(w, "/me/meetups")).meetups), [BENS, ON_TRIP]);
      assert.equal((await call(w, BEN, "GET", `/meetups/${ON_TRIP}`)).status, 200);
      for (const i of w.tables.meetup_invites!) i.status = "pending";
      assert.deepEqual(ids((await listed(w, "/me/meetup-invites")).invites.map((i: Row) => i.meetup ?? i)), [ON_TRIP]);
      assert.equal((await listed(w, "/me/requests/count")).count, 1);
      assert.deepEqual((await openMeetups(w.sc, w.tables.meetups as any, BEN))?.map((m: any) => m.id).sort(), [BENS, ON_TRIP]);
    });
    it(`${who}: the others no longer count the person as going, and do not share the meetup with them`, async () => {
      const w = setup(by, whom);
      const going = (m: Row) => m.rsvpCounts?.going ?? m.counts?.going;
      assert.equal(going((await listed(w, `/meetups/${MEET}`, CAM)).meetup ?? (await listed(w, `/meetups/${MEET}`, CAM))), 1);
      const row = (await listed(w, "/me/meetups", CAM)).meetups.find((m: Row) => m.id === MEET);
      assert.equal(going(row), 1);
      const attending = async (on: World) => (await resolveSharedMeetups(on.sc, CAM, [CAM, BEN])).candidates.find((c) => c.objectId === MEET)?.counterpartIds;
      assert.deepEqual([await attending(setup()), await attending(w)], [[BEN], []]);
    });
    it(`${who}: no other way in opens it, and the block ends only the way through the circle to a meetup on a trip`, async () => {
      const entry = async (w: World, over: Row) => { const m = meetup(MEET, CAM, over); return meetupEntry(w.sc, m as any, BEN, await readMeetupTripPeople(w.sc, [m.trip_id], [BEN])); };
      const ways = async (w: World) => { w.tables.meetup_invites = []; w.tables.user_friendships = [{ user_a: BEN, user_b: CAM }]; return [await entry(w, {}), await entry(w, { visibility: "friends" }), await entry(w, { trip_id: TRIP }), await entry(w, { trip_id: TRIP, visibility: "friends" }), await entry(w, { trip_id: TRIP, visibility: "trip" })]; };
      assert.deepEqual(await ways(leftover()), ["open", "open", "open", "open", "open"], "control");
      assert.deepEqual(await ways(leftover(by, whom)), ["closed", "closed", "closed", "open", "open"]);
      assert.deepEqual((await ways(leftover(undefined, undefined, { fail: DOWN }))).slice(0, 3), ["unread", "unread", "unread"]);
    });
    it(`${who}: is not told the confirmed time, nor by Compass that it changed`, async () => {
      const told = async (w: World) => {
        w.tables.meetup_time_options![0]!.meetup_id = MEET;
        assert.equal((await call(w, CAM, "POST", `/meetups/${MEET}/confirm-time`, { optionId: OPTION })).status, 200);
        await new Promise((done) => setTimeout(done, 40));
        const byRoute = (w.tables.notifications ?? []).filter((n) => n.user_id === BEN).length;
        w.tables.notifications = [];
        w.tables.compass_sense_settings = [{ user_id: BEN, presence_level: "active", categories: {} }];
        invalidateFlagsCache();
        return [byRoute, (await runSense(w.sc, BEN, { hourUtc: 12, nowMinutes: 720 })).delivered.filter((d) => d.type === "circle_plan_change").length];
      };
      assert.deepEqual(await told(setup()), [1, 1], "control");
      assert.deepEqual(await told(setup(by, whom)), [0, 0]);
    });
    it(`${who}: the person who made it still sees it and calls it off, and it says nothing in the circle's chat`, async () => {
      const w = setup(by, whom);
      assert.equal((await call(w, BEN, "GET", `/meetups/${BENS}`)).status, 200);
      assert.equal((await call(w, BEN, "DELETE", `/meetups/${BENS}`)).status, 200);
      assert.deepEqual([w.tables.meetups!.find((m) => m.id === BENS)!.status, w.tables.messages ?? []], ["cancelled", []]);
    });
  }
  describe("somebody the owner removed, without a block", () => {
    /** Ben said he is going to Cam's meetup and to the one on a trip, and Ana removed him from her circle. */
    const removed = (over = {}) => { const w = setup(undefined, undefined, over); w.tables.circle_memberships = w.tables.circle_memberships!.filter((r) => r.other_id !== BEN); return w; };
    it("the page, the answer and the lists are closed; the own meetup and the one on a trip stay", async () => {
      const w = removed();
      assert.deepEqual([(await call(w, BEN, "GET", `/meetups/${MEET}`)).status, (await call(w, BEN, "POST", `/meetups/${MEET}/rsvp`, { status: "maybe" })).status, w.writes], [404, 404, []]);
      assert.deepEqual(ids((await listed(w, "/me/meetups")).meetups), [BENS, ON_TRIP]);
      for (const id of [ON_TRIP, BENS]) assert.equal((await call(w, BEN, "GET", `/meetups/${id}`)).status, 200);
      assert.equal((await call(w, BEN, "DELETE", `/meetups/${BENS}`)).status, 200, "the creator calls it off");
      for (const i of w.tables.meetup_invites!) i.status = "pending";
      assert.deepEqual(ids((await listed(w, "/me/meetup-invites")).invites.map((i: Row) => i.meetup ?? i)), [ON_TRIP]);
      const badge = async (on: World) => { for (const i of on.tables.meetup_invites!) i.status = "pending"; return (await listed(on, "/me/requests/count")).count; };
      assert.deepEqual([await badge(setup()), await badge(w)], [3, 2], "Ana's invitation to her circle waits as well");
    });
    it("the friend of its creator gets no other way in, and the owner and the others open it as before", async () => {
      const w = removed();
      w.tables.user_friendships = [{ user_a: BEN, user_b: CAM }];
      for (const visibility of ["circle", "friends", "invitees"]) {
        const m = meetup(MEET, CAM, { visibility });
        assert.equal(await meetupEntry(w.sc, m as any, BEN, await readMeetupTripPeople(w.sc, [null], [BEN])), "closed", visibility);
      }
      for (const who of [ANA, CAM]) assert.equal((await call(w, who, "GET", `/meetups/${MEET}`)).status, 200, who);
    });
    it("the others do not count them as going, and they do not share it", async () => {
      const w = removed(), going = (m: Row) => m.rsvpCounts?.going ?? m.counts?.going, page = await listed(w, `/meetups/${MEET}`, CAM);
      assert.deepEqual([going(page.meetup ?? page), going((await listed(w, "/me/meetups", CAM)).meetups.find((m: Row) => m.id === MEET))], [1, 1]);
      assert.deepEqual((await resolveSharedMeetups(w.sc, CAM, [CAM, BEN])).candidates.find((c) => c.objectId === MEET)?.counterpartIds, []);
    });
    it("the members cannot be read: a 503 everywhere, never 'not found'", async () => {
      const w = setup(undefined, undefined, { fail: (op: Row) => op.table === "circle_memberships" });
      for (const path of [`/meetups/${MEET}`, "/me/meetups", "/me/meetup-invites"]) {
        for (const i of w.tables.meetup_invites!) i.status = path.endsWith("invites") ? "pending" : "going";
        assert.equal((await call(w, BEN, "GET", path)).status, 503, path);
      }
      assert.equal(await circleMeetupsClosedTo(w.sc, [[meetup(MEET, CAM), BEN]]), null);
    });
  });
  it("control: without a block the invitation opens it", async () => {
    const w = setup();
    assert.equal((await call(w, BEN, "GET", `/meetups/${MEET}`)).status, 200);
    assert.equal((await call(w, BEN, "POST", `/meetups/${MEET}/rsvp`, { status: "maybe" })).status, 200);
    assert.deepEqual(ids((await listed(w, "/me/meetups")).meetups), [MEET, BENS, ON_TRIP].sort());
  });
  it("the badge counts what /me/meetups lists, and says when it cannot know", async () => {
    const badge = async (by?: string, whom?: string, over = {}, left = [MEET, ON_TRIP, BENS]) => {
      const w = setup(by, whom, over);
      w.tables.meetup_invites = left.map((id) => invited(id, BEN));
      for (const m of w.tables.meetups!) Object.assign(m, { status: "confirmed", starts_at: SOON });
      const from = w.sc.from; // the database answers only the columns that were asked for
      w.sc.from = (table: string) => {
        const q = from(table), { select, then } = q;
        if (table !== "meetups") return q;
        let columns: string[] = [];
        q.select = (c: string, o?: Row) => { columns = c.split(/,\s*/); return select(c, o); };
        q.then = (done: any, failed: any) => then((r: any) => done({ ...r, data: r.data?.map((row: Row) => Object.fromEntries(columns.map((c) => [c, row[c]]))) }), failed);
        return q;
      };
      const { status, body } = await call(w, BEN, "GET", "/me/unread-counts");
      return [status, body.meetups, (body.degraded ?? []).includes("meetups")];
    };
    assert.deepEqual(await badge(), [200, 3, false], "control");
    for (const [who, by, whom] of DIRECTIONS) {
      assert.deepEqual(await badge(by, whom), [200, 2, false], `${who}: without Cam's, with the own one and the one on a trip`);
      assert.deepEqual(await badge(by, whom, {}, [BENS]), [200, 1, false], `${who}: the person who made it`);
    }
    assert.deepEqual(await badge(undefined, undefined, { fail: DOWN }), [200, 0, true], "unreadable");
    assert.deepEqual(await badge(undefined, undefined, { fail: DOWN }, [ON_TRIP, BENS]), [200, 2, false], "these do not depend on a block");
  });
  it("blocks that cannot be read: every one of these answers is a 503, and nothing is written", async () => {
    const w = setup(undefined, undefined, { fail: DOWN });
    for (const [method, path, body] of [["GET", `/meetups/${MEET}`], ["POST", `/meetups/${MEET}/rsvp`, { status: "maybe" }], ["GET", "/me/meetups"], ["GET", "/me/meetup-invites"]] as const) {
      for (const i of w.tables.meetup_invites!) i.status = path.endsWith("invites") ? "pending" : "going";
      const r = await call(w, BEN, method, path, body);
      assert.deepEqual([r.status, w.writes], [503, []], path);
    }
    assert.equal(await openMeetups(w.sc, w.tables.meetups as any, BEN), null);
    assert.equal(await circleMeetupsClosedTo(w.sc, [[meetup(MEET, CAM), BEN]]), null);
  });
});

describe("an invitation to a meetup", () => {
  /** Cam invites Ben, with a block between the two; Dan is a friend of Cam and in the circle and on the trip as well. */
  const setup = (by?: string, whom?: string, over = {}) => {
    const w = leftover(by, whom, over);
    w.tables.circle_memberships!.push({ user_id: ANA, other_id: DAN });
    w.tables.trip_members!.push({ trip_id: TRIP, user_id: DAN, role: "member", status: "accepted" });
    w.tables.user_friendships = [BEN, DAN].map((user_b) => ({ user_a: CAM, user_b }));
    w.tables.meetups!.push(meetup(EVENT, CAM, { circle_owner_id: null, visibility: "friends" }));
    return w;
  };
  const SCOPES = [["friends", EVENT, {}], ["circle", MEET, { circleOwnerId: ANA, visibility: "circle" }], ["trip", ON_TRIP, { tripId: TRIP, visibility: "trip" }]] as const;
  for (const [scope, id, body] of SCOPES) for (const [who, by, whom] of [["the person who invites blocked", CAM, BEN], ["the invited person blocked", BEN, CAM]] as const) {
    it(`${scope}, ${who}: not sent, and named as every other one who cannot be invited`, async () => {
      const w = setup(by, whom);
      const later = await call(w, CAM, "POST", `/meetups/${id}/invites`, { userIds: [BEN, DAN] });
      assert.deepEqual(w.tables.meetup_invites!.map((i) => i.user_id), [DAN], JSON.stringify(later));
      assert.ok(later.body.ineligible.includes(BEN) && !JSON.stringify(later.body).includes("block"), JSON.stringify(later));
      w.tables.meetup_invites = [];
      const made = await call(w, CAM, "POST", "/meetups", { title: "Coffee", inviteeIds: [BEN, DAN], ...body });
      assert.equal(made.status, 201);
      assert.deepEqual(w.tables.meetup_invites!.map((i) => i.user_id).filter((u) => u !== CAM), [DAN], JSON.stringify(made));
    });
  }
  it("control: without a block both are invited in every scope", async () => {
    for (const [, id] of SCOPES) {
      const w = setup();
      await call(w, CAM, "POST", `/meetups/${id}/invites`, { userIds: [BEN, DAN] });
      assert.deepEqual(w.tables.meetup_invites!.map((i) => i.user_id), [BEN, DAN]);
    }
  });
  it("a circle's meetup reaches nobody across a block with the circle's owner", async () => {
    for (const [, by, whom] of DIRECTIONS) {
      const w = setup(by, whom);
      await call(w, CAM, "POST", `/meetups/${MEET}/invites`, { userIds: [BEN, DAN] });
      assert.deepEqual(w.tables.meetup_invites!.map((i) => i.user_id), [DAN]);
    }
  });
  it("blocks that cannot be read: a 503, and nobody is invited", async () => {
    const w = setup(undefined, undefined, { fail: DOWN });
    const r = await call(w, CAM, "POST", `/meetups/${EVENT}/invites`, { userIds: [BEN, DAN] });
    assert.deepEqual([r.status, w.tables.meetup_invites], [503, []]);
  });
});

describe("what a meetup says in the circle's chat", () => {
  /** Ben's own meetup in Ana's circle: a new one, its time confirmed, called off. */
  const ACTS = [
    ["a new meetup", "POST", "/meetups", { title: "Coffee", circleOwnerId: ANA, visibility: "circle" }],
    ["the confirmed time", "POST", `/meetups/${BENS}/confirm-time`, { optionId: OPTION }],
    ["called off", "DELETE", `/meetups/${BENS}`, undefined],
  ] as const;
  const said = async (w: World, [, method, path, body]: (typeof ACTS)[number]) => { const r = await call(w, BEN, method, path, body); return [r.status < 300, (w.tables.messages ?? []).length]; };
  const seated = (over = {}) => { const w = leftover(undefined, undefined, over); w.tables.message_thread_members!.push({ thread_id: "chat", user_id: BEN, role: "member", joined_at: JOINED, left_at: null }); return w; };
  for (const act of ACTS) it(act[0], async () => {
    assert.deepEqual(await said(seated(), act), [true, 1], "control: a member");
    const left = seated();
    left.seat(BEN)!.left_at = JOINED;
    assert.deepEqual(await said(left, act), [true, 0], "somebody who left the chat");
    const never = leftover();
    assert.deepEqual(await said(never, act), [true, 0], "somebody without a place in it");
    const warn = console.warn, warned: string[] = [];
    console.warn = (...a: unknown[]) => { warned.push(String(a[0])); };
    try {
      const unread = seated({ fail: (op: Row) => op.table === "message_thread_members" });
      assert.deepEqual(await said(unread, act), [true, 0], "the seat cannot be read");
      assert.equal(warned.filter((m) => m.startsWith("meetup message not posted")).length, 1);
    } finally { console.warn = warn; }
    if (act[1] === "POST" && act[2] === "/meetups") return; // the door before it is closed already
    for (const [who, by, whom] of DIRECTIONS) { const w = seated(); w.block(by, whom); assert.deepEqual(await said(w, act), [true, 0], who); }
  });
});

describe("the circle of an event", () => {
  /** Ben's event is in Ana's circle since before the block. */
  const setup = (by = ANA, whom = BEN) => { const w = leftover(by, whom); Object.assign(w.tables.events![1]!, { circle_id: ANA, visibility: "circle" }); return w; };
  const own = (w: World) => w.tables.events!.find((e) => e.id === OWN_EVENT)!;
  it("a host who is no longer in it still corrects the event and calls it off, also when the app sends the circle again", async () => {
    const w = setup();
    assert.equal((await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { title: "Lunch", circleId: ANA.toUpperCase(), visibility: "circle" })).status, 200);
    assert.equal(own(w).title, "Lunch");
    assert.equal((await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { circleId: ANA, state: "cancelled" })).status, 200);
    assert.equal(own(w).state, "cancelled");
  });
  it("taking it out of the circle, and putting it into the own one, stay possible", async () => {
    for (const circleId of [null, BEN]) { const w = setup(); assert.equal((await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { circleId })).status, 200); assert.equal(own(w).circle_id, circleId); }
  });
  it("opening it to that circle again is refused, and then nothing of the edit is stored", async () => {
    const w = setup();
    own(w).visibility = "invite_only";
    const r = await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { title: "Lunch", visibility: "circle", state: "cancelled" });
    assert.deepEqual([r.status, own(w).title, own(w).visibility, own(w).state], [403, "Dinner", "invite_only", "open"]);
  });
  it("a co-host puts it only into a circle its host is in", async () => {
    const w = leftover(ANA, BEN);
    w.tables.event_roles = [{ event_id: OWN_EVENT, user_id: CAM, role: "co_host" }];
    assert.equal((await call(w, CAM, "PATCH", `/events/${OWN_EVENT}`, { circleId: ANA })).status, 403);
    assert.equal(own(w).circle_id, null);
  });
  it("a stranger puts nothing into a circle", async () => {
    const w = leftover();
    assert.equal((await call(w, DAN, "POST", "/events", { title: "Dinner", visibility: "circle", circleId: ANA })).status, 403);
  });
});

describe("a draft is published into the circle it has", () => {
  const HOW = [["publish", "POST", `/events/${OWN_EVENT}/publish`, undefined], ["PATCH", "PATCH", `/events/${OWN_EVENT}`, { state: "open" }]] as const;
  const draft = (by?: string, whom?: string, over = {}, event: Row = {}) => { const w = leftover(by, whom, over); Object.assign(w.tables.events![1]!, { state: "draft", visibility: "circle", circle_id: ANA, starts_at: SOON, location_name: "Alfama", ...event }); return w; };
  const own = (w: World) => w.tables.events!.find((e) => e.id === OWN_EVENT)!;
  for (const [name, method, path, body] of HOW) {
    const open = (w: World) => call(w, BEN, method, path, body);
    it(`${name}: a host who is out of that circle is refused, is told what to do, and the draft stays as it is`, async () => {
      const removed = draft();
      removed.tables.circle_memberships = removed.tables.circle_memberships!.filter((r) => r.other_id !== BEN);
      for (const w of [draft(ANA, BEN), draft(BEN, ANA), removed]) {
        const was = structuredClone(own(w)), r = await open(w);
        assert.deepEqual([r.status, r.body.error, own(w)], [403, "forbidden", was]);
        assert.match(r.body.message, /Choose another circle, or change who can see the event/);
      }
    });
    it(`${name}: blocks or a membership that cannot be read are a 503, and the draft stays as it is`, async () => {
      for (const table of ["blocks", "circle_memberships"]) {
        const w = draft(undefined, undefined, { fail: (op: Row) => op.table === table }), was = structuredClone(own(w));
        assert.deepEqual([(await open(w)).status, own(w)], [503, was], table);
      }
    });
    it(`${name}: a member, the owner and a draft without a circle are published; the id in circles becomes the owner's`, async () => {
      for (const [event, circle] of [[{}, ANA], [{ circle_id: BEN }, BEN], [{ circle_id: null, visibility: "public" }, null], [{ circle_id: PLACE }, ANA]] as const) {
        const w = draft(undefined, undefined, {}, event);
        w.tables.circles = [{ id: PLACE, name: "Family", owner_id: ANA }];
        assert.deepEqual([(await open(w)).status, own(w).state, own(w).circle_id], [200, "open", circle]);
      }
    });
    it(`${name}: after the refusal another circle is chosen, and then it is published`, async () => {
      const w = draft(ANA, BEN);
      assert.equal((await open(w)).status, 403);
      assert.equal((await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { circleId: BEN })).status, 200);
      assert.deepEqual([(await open(w)).status, own(w).state, own(w).circle_id], [200, "open", BEN]);
    });
  }
  it("a postponed event is a draft again and follows the same rule; an open one can still be called off", async () => {
    const w = draft(ANA, BEN, {}, { state: "open" });
    assert.equal((await call(w, BEN, "POST", `/events/${OWN_EVENT}/postpone`, {})).status, 200);
    assert.equal(own(w).state, "draft");
    for (const [, method, path, body] of HOW) assert.deepEqual([(await call(w, BEN, method, path, body)).status, own(w).state], [403, "draft"]);
    own(w).state = "open";
    assert.deepEqual([(await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { state: "cancelled" })).status, own(w).state], [200, "cancelled"]);
  });

  /** Ben postponed his event in Ana's circle and is out of it. Cam and Dan are in it; Cam said he is going, Dan did not. */
  const postponed = (event: Row = {}, over = {}) => {
    const w = draft(ANA, BEN, over, { chat_thread_id: "chat-of-the-event", ...event });
    w.tables.circle_memberships!.push({ user_id: ANA, other_id: DAN, created_at: JOINED, status: "accepted" });
    w.tables.event_rsvps = [{ event_id: OWN_EVENT, user_id: CAM, status: "going" }];
    w.tables.event_invites = [{ id: "i", event_id: OWN_EVENT, inviter_id: BEN, invitee_id: CAM, status: "accepted" }];
    return w;
  };
  const inCircles = async (w: World, who: string) => { const r = await call(w, who, "GET", "/events/circles"); assert.equal(r.status, 200); return r.body.events.some((e: Row) => e.id === OWN_EVENT); };
  const opens = async (w: World, who: string) => (await call(w, who, "GET", `/events/${OWN_EVENT}`)).status === 200;
  const WAYS = HOW.flatMap(([name, method, path, body]) => ["public", "friends_only", "invite_only"].flatMap((to) => [
    { name: `${name}, after the visibility became ${to}`, to, before: true, method, path, body: body as Row | undefined },
    ...(name === "PATCH" ? [{ name: `PATCH with ${to} in the same edit`, to, before: false, method, path, body: { state: "open", visibility: to } as Row }] : []),
  ]));
  for (const { name, to, before: first, method, path, body } of WAYS) {
    it(`${name}: published without the circle its host is out of; the guests, their answers and the chat stay`, async () => {
      const w = postponed();
      assert.equal((await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { state: "open" })).status, 403, "the case");
      if (first) assert.equal((await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { visibility: to })).status, 200);
      const guests = structuredClone([w.tables.event_rsvps, w.tables.event_invites]);
      let r: any;
      await w.during(async () => { r = await call(w, BEN, method, path, body); }, async (n) => { assert.ok(own(w).state === "draft" || own(w).circle_id === null, `before statement ${n} it was open in the old circle`); });
      assert.deepEqual([r.status, own(w).state, own(w).visibility, own(w).circle_id, own(w).chat_thread_id], [200, "open", to, null, "chat-of-the-event"]);
      assert.deepEqual([w.tables.event_rsvps, w.tables.event_invites], guests);
      assert.deepEqual([await inCircles(w, CAM), await inCircles(w, DAN)], [false, false], "the circle does not list it");
      assert.deepEqual([await opens(w, CAM), await opens(w, DAN)], [true, to === "public"], "the guest opens it; the circle opens nothing");
    });
  }
  it("the state or the circle cannot be written, or the circle was changed meanwhile: an error, and the draft keeps the circle it has", async () => {
    for (const [, method, path, body] of HOW) {
      for (const failing of [1, 2]) {
        const w = postponed({ visibility: "public" }, { fail: (op: Row) => op.table === "events" && op.kind === "update" && op.n === failing });
        assert.deepEqual([(await call(w, BEN, method, path, body)).status, own(w).state, own(w).circle_id], [500, "draft", ANA], `write ${failing}`);
      }
      const ends = new Set<string>();
      for (let at = 0, ran = true; ran; at += 1) {
        const w = postponed({ visibility: "public" });
        let r: any;
        ran = false;
        await w.during(async () => { r = await call(w, BEN, method, path, body); }, async (n) => { if (n === at) { ran = true; if (own(w).state === "draft" && own(w).circle_id === ANA) own(w).circle_id = CAM; } });
        assert.ok(own(w).state === "draft" || own(w).circle_id === null, `before statement ${at}: open in a circle nobody checked`);
        ends.add(`${r.status} ${own(w).state}`);
      }
      assert.ok(ends.has("409 draft") && ends.has("200 open"), [...ends].join());
    }
  });
  it("a host who is in the circle keeps it, whatever the visibility", async () => {
    for (const [, method, path, body] of HOW) {
      const w = draft(undefined, undefined, {}, { visibility: "public" });
      assert.deepEqual([(await call(w, BEN, method, path, body)).status, own(w).state, own(w).circle_id], [200, "open", ANA]);
    }
  });
  it("a circle that cannot be checked is a 503 for a public event too, and the draft stays as it is", async () => {
    for (const [, method, path, body] of HOW) {
      const w = draft(undefined, undefined, { fail: (op: Row) => op.table === "circle_memberships" }, { visibility: "public" }), was = structuredClone(own(w));
      assert.deepEqual([(await call(w, BEN, method, path, body)).status, own(w)], [503, was]);
    }
  });
  it("PATCH that names a circle: the old one, under either id, is left; another one its host is not in is refused; the own one is taken", async () => {
    const sent = async (circleId: string) => {
      const w = postponed({ visibility: "public" });
      w.tables.circles = [{ id: PLACE, name: "Family", owner_id: ANA }];
      const r = await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { state: "open", circleId });
      return [r.status, own(w).state, own(w).circle_id];
    };
    assert.deepEqual(await sent(ANA), [200, "open", null]);
    assert.deepEqual(await sent(PLACE), [200, "open", null]);
    assert.deepEqual(await sent(CAM), [403, "draft", ANA]);
    assert.deepEqual(await sent(BEN), [200, "open", BEN]);
  });
  it("an event that was open already is not opened by going from full or waitlist to open: an older app sends that with every edit", async () => {
    for (const state of ["full", "waitlist"]) for (const visibility of ["circle", "public"]) {
      const w = draft(ANA, BEN, {}, { state, visibility });
      const r = await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { state: "open", title: "Fixed" });
      assert.deepEqual([r.status, own(w).title, own(w).state, own(w).circle_id], [200, "Fixed", "open", ANA]);
      const again = draft(ANA, BEN, {}, { state, visibility: "public" });
      assert.deepEqual([(await call(again, BEN, "PATCH", `/events/${OWN_EVENT}`, { state: "open", visibility: "circle" })).status, own(again).state], [403, state], "opening it to that circle again stays refused");
    }
  });

  /** The event is published in Ana's circle; Ben is out of it, by a block or because Ana removed him. */
  const published = (event: Row = {}, removed = false, over = {}) => {
    const w = postponed({ state: "open", ...event }, over);
    if (removed) { w.tables.blocks = []; w.tables.circle_memberships = w.tables.circle_memberships!.filter((r) => r.other_id !== BEN); }
    return w;
  };
  for (const to of ["public", "friends_only", "invite_only"]) it(`an open event that becomes ${to} leaves the circle its host is out of; the guests, their answers and the chat stay`, async () => {
    for (const state of ["open", "full", "waitlist"]) for (const removed of [false, true]) for (const sent of [{}, { circleId: ANA }]) {
      const w = published({ state }, removed), guests = structuredClone([w.tables.event_rsvps, w.tables.event_invites]);
      assert.deepEqual([await inCircles(w, CAM), await inCircles(w, DAN)], [true, true], "the case");
      const r = await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { visibility: to, ...sent });
      assert.deepEqual([r.status, own(w).state, own(w).visibility, own(w).circle_id, own(w).chat_thread_id], [200, state, to, null, "chat-of-the-event"]);
      assert.deepEqual([w.tables.event_rsvps, w.tables.event_invites], guests);
      assert.deepEqual([await inCircles(w, CAM), await inCircles(w, DAN)], [false, false], "the circle does not list it");
      assert.deepEqual([await opens(w, CAM), await opens(w, DAN)], [true, to === "public"], "the guest opens it; the circle opens nothing");
    }
  });
  it("changing who can see an open event: a host who is in the circle keeps it there; one that cannot be checked is a 503, and nothing is stored", async () => {
    const inIt = published();
    inIt.tables.blocks = [];
    assert.deepEqual([(await call(inIt, BEN, "PATCH", `/events/${OWN_EVENT}`, { visibility: "invite_only" })).status, own(inIt).visibility, own(inIt).circle_id], [200, "invite_only", ANA]);
    for (const table of ["blocks", "circle_memberships"]) {
      const w = published({}, false, { fail: (op: Row) => op.table === table }), was = structuredClone(own(w));
      if (table === "blocks") w.tables.blocks = [];
      assert.deepEqual([(await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { visibility: "invite_only", title: "Lunch" })).status, own(w)], [503, was], table);
    }
  });

  describe("GET /events/circles lists only what the reader can open", () => {
    /** An event of Ben in Ana's circle, as it was stored before a change of the visibility took it out. Cam is a guest; Dan is in the circle and nothing else. */
    const stored = (visibility: string, over = {}) => { const w = published({ visibility }, false, over); w.tables.trip_members!.push({ trip_id: TRIP, user_id: DAN, role: "member", status: "invited" }); return w; };
    it("whatever the visibility, for the owner, a guest, another member, a friend, somebody of the trip, helpers and somebody banned: the list and the event page agree", async () => {
      const listed: string[] = [];
      const WHO: ReadonlyArray<readonly [string, string, (w: World) => void]> = [
        ["owner", ANA, (w) => { w.tables.blocks = []; }], ["guest", CAM, () => {}], ["member", DAN, () => {}],
        ["friend", DAN, (w) => { w.tables.user_friendships = [{ user_a: BEN, user_b: DAN }]; }], ["friend, stored the other way", DAN, (w) => { w.tables.user_friendships = [{ user_a: DAN, user_b: BEN }]; }],
        ["on the trip", DAN, (w) => { w.tables.trip_members!.find((m) => m.user_id === DAN)!.status = "accepted"; }],
        ...["co_host", "moderator", "banned"].map((role) => [role, DAN, (w: World) => { w.tables.event_roles = [{ event_id: OWN_EVENT, user_id: DAN, role }]; }] as const),
        ["across a block with the host", CAM, (w) => w.block(CAM, BEN)],
      ];
      for (const visibility of ["circle", "public", "friends_only", "invite_only", "trip"]) for (const [name, who, set] of WHO) {
        const w = stored(visibility);
        own(w).trip_id = TRIP;
        set(w);
        const [there, page] = [await inCircles(w, who), await opens(w, who)];
        assert.equal(there, page, `${visibility}, ${name}`);
        if (there) listed.push(`${visibility}: ${name}`);
      }
      const helpers = ["co_host", "moderator"], friends = ["friend", "friend, stored the other way"];
      const lines = (visibility: string, names: string[]) => names.map((name) => `${visibility}: ${name}`);
      const everybody = ["owner", "guest", "member", ...friends, "on the trip", ...helpers];
      assert.deepEqual(listed, [...lines("circle", everybody), ...lines("public", everybody), ...lines("friends_only", ["guest", ...friends, ...helpers]), ...lines("invite_only", ["guest", ...helpers]), ...lines("trip", ["owner", "guest", "on the trip", ...helpers])]);
    });
    it("the event that is left out says nothing of itself, and does not take the place of another", async () => {
      const w = stored("invite_only");
      w.tables.events!.unshift(w.tables.events!.splice(1, 1)[0]!);
      const r = await call(w, DAN, "GET", "/events/circles?limit=1");
      assert.deepEqual(r.body.events.map((e: Row) => e.id), [EVENT]);
      assert.ok(!JSON.stringify(r.body).includes(OWN_EVENT));
    });
    it("the reader's own answer is on the card", async () => {
      const mine = async (who: string) => (await call(stored("circle"), who, "GET", "/events/circles")).body.events.find((e: Row) => e.id === OWN_EVENT).myRsvp;
      assert.deepEqual([await mine(CAM), await mine(DAN)], ["going", null]);
    });
    it("the number of reads does not grow with the events", async () => {
      const reads = async (n: number) => {
        const w = stored("friends_only");
        w.tables.events!.push(...Array.from({ length: n }, (_, i) => event(`${String(i).padStart(8, "0")}-4444-4444-8444-444444444444`, BEN, ANA, { visibility: ["circle", "friends_only", "invite_only"][i % 3] })));
        w.counts.clear();
        assert.ok((await call(w, DAN, "GET", "/events/circles?limit=50")).body.events.length >= n / 3);
        return [...w.counts.values()].reduce((a, b) => a + b, 0);
      };
      assert.equal(await reads(30), await reads(3));
    });
    it("something that decides it and cannot be read: a 503, not a list without the event", async () => {
      for (const [table, visibility, from] of [["blocks", "circle", 1], ["blocks", "circle", 3], ["event_roles", "circle", 1], ["event_rsvps", "invite_only", 1], ["user_friendships", "friends_only", 1], ["trip_members", "trip", 1]] as const) { // the blocks with the circle's owner are the first two reads, those with the hosts come after them
        const w = stored(visibility, { fail: (op: Row) => op.table === table && op.n >= from });
        own(w).trip_id = TRIP;
        const r = await call(w, DAN, "GET", "/events/circles");
        assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"], `${table}, from read ${from}`);
      }
    });
    it("a limit of age, trust or verified profiles that cannot be checked: a 503 when it decides an event, and only then, as on the event page", async () => {
      const AGE = { age_min: 18 }, TRUST = { trust_score_min: 40 }, VERIFIED = { verified_only: true };
      const answers = async (limits: Row, table: string, visibility = "circle") => {
        const w = stored(visibility, { fail: (op: Row) => op.table === table && armed && (table !== "profiles" || op.n === 2) }); // the first read of the profile is the one of the sign-in
        let armed = true;
        w.tables.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
        Object.assign(w.tables.profiles!.find((p) => p.id === DAN)!, { date_of_birth: "1990-01-01", verified: true });
        Object.assign(own(w), limits);
        const [list, page] = [await call(w, DAN, "GET", "/events/circles"), (w.counts.clear(), await call(w, DAN, "GET", `/events/${OWN_EVENT}`))];
        armed = false;
        assert.equal((await call(w, DAN, "GET", `/events/${OWN_EVENT}`)).status, visibility === "circle" ? 200 : 403, "with every answer read");
        return [list.status, list.status === 200 ? list.body.events.some((e: Row) => e.id === OWN_EVENT) : /^event access input (profiles|trust_profiles|identity_verifications) unavailable/.exec(list.body.message)?.[1], page.status];
      };
      const REFUSED = (table: string) => [503, table, 503], SHOWN = [200, true, 200];
      assert.deepEqual(await answers(AGE, "identity_verifications"), REFUSED("identity_verifications"), "the age");
      assert.deepEqual(await answers(TRUST, "trust_profiles"), REFUSED("trust_profiles"), "the trust");
      for (const limits of [AGE, VERIFIED]) assert.deepEqual(await answers(limits, "profiles"), REFUSED("profiles"), `the profile: ${JSON.stringify(limits)}`);
      for (const limits of [AGE, VERIFIED]) assert.deepEqual(await answers(limits, "trust_profiles"), SHOWN, `no trust is asked: ${JSON.stringify(limits)}`);
      assert.deepEqual(await answers(TRUST, "profiles"), SHOWN, "nothing of the profile is asked");
      for (const limits of [TRUST, VERIFIED]) assert.deepEqual(await answers(limits, "identity_verifications"), SHOWN, `no age is asked: ${JSON.stringify(limits)}`);
      assert.deepEqual(await answers(AGE, "identity_verifications", "invite_only"), [200, false, 403], "closed to the reader whatever the age is");
    });

    /** The events in the order and the pages a database gives; the small one gives all of them, as they were stored. */
    const paged = (w: World) => {
      const from = w.sc.from, reads: number[] = [];
      w.sc.from = (table: string) => {
        const query = from(table);
        if (table !== "events") return query;
        let first = 0, size = Infinity, tie = reads.length % 2 ? 1 : -1; // without an order for them, events at the same time come as they like
        const q: any = new Proxy(query, { get: (t, k) => {
          if (k === "range") return (a: number, b: number) => { [first, size] = [a, b - a + 1]; return q; };
          if (k === "order") return (column: string) => { if (column === "id") tie = -1; return q; };
          if (k === "limit") return (n: number) => { size = n; return q; };
          if (k === "then") return (done: any, failed: any) => t.then((r: any) => {
            const rows = r.data && [...r.data].sort((a: Row, b: Row) => a.starts_at < b.starts_at ? -1 : a.starts_at > b.starts_at ? 1 : a.id < b.id ? tie : -tie).slice(first, first + size);
            if (size < Infinity) reads.push(rows.length);
            return done({ ...r, data: rows });
          }, failed);
          return (...a: unknown[]) => { const r = t[k](...a); return r === query ? q : r; };
        } });
        return q;
      };
      return reads;
    };
    /** `closed` older events that Dan cannot open, two and two at the same time, then five that he can; the first two of these also. */
    const crowded = (closed: number) => {
      const w = stored("invite_only"), at = (n: number) => new Date(Date.parse(SOON) + n * 60_000).toISOString();
      const row = (n: number, visibility: string, when: number) => event(`${String(n).padStart(8, "0")}-4444-4444-8444-444444444444`, CAM, ANA, { visibility, starts_at: at(when) });
      const opened = Array.from({ length: 5 }, (_, i) => row(90_000 + i, "circle", closed + Math.max(i, 1)));
      w.tables.events = [...opened, ...Array.from({ length: closed }, (_, i) => row(i, "invite_only", Math.floor(i / 2)))];
      return { w, opened: opened.map((e) => e.id), reads: paged(w) };
    };
    it("many closed events at the front do not end the list", async () => {
      const { w, opened, reads } = crowded(29); // the first round ends between two events at the same time
      const r = await call(w, DAN, "GET", "/events/circles?limit=10");
      assert.deepEqual([r.status, r.body.events.map((e: Row) => e.id), r.body.cursor], [200, opened, null]);
      assert.deepEqual(reads, [30, 4]);
    });
    it("more of them than one request reads: it stops, and the cursor leads on to the others", async () => {
      const { w, opened, reads } = crowded(400);
      const first = await call(w, DAN, "GET", "/events/circles?limit=10");
      assert.deepEqual([first.status, first.body.events, reads], [200, [], [30, 150, 150]]);
      assert.ok(first.body.cursor, "there is more");
      const next = await call(w, DAN, "GET", `/events/circles?limit=10&cursor=${encodeURIComponent(first.body.cursor)}`);
      assert.deepEqual([next.body.events.map((e: Row) => e.id), next.body.cursor], [opened, null]);
    });
    it("a full page still ends with its last event, and a list that was read to its end has no cursor", async () => {
      const { w, opened, reads } = crowded(4);
      const first = await call(w, DAN, "GET", "/events/circles?limit=3");
      assert.deepEqual([first.body.events.map((e: Row) => e.id), openPlace(first.body.cursor, false), reads], [opened.slice(0, 3), { place: { startsAt: first.body.events[2].startsAt, id: opened[2] } }, [9]]);
      const next = await call(w, DAN, "GET", `/events/circles?limit=3&cursor=${encodeURIComponent(first.body.cursor)}`);
      assert.deepEqual([next.body.events.map((e: Row) => e.id), next.body.cursor], [opened.slice(3), null]);
    });
  });

  it("an event that would have no circle is not opened to a circle: it is said, nothing is stored, and the guest still opens it", async () => {
    for (const state of ["open", "draft"]) {
      const w = published({ state });
      assert.equal((await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { visibility: "friends_only" })).status, 200);
      const was = structuredClone(own(w));
      assert.deepEqual([was.visibility, was.circle_id], ["friends_only", null], "the case");
      for (const body of [{ visibility: "circle" }, { visibility: "circle", circleId: null }, { visibility: "circle", title: "Lunch", state: "open" }]) {
        const r = await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, body);
        assert.deepEqual([r.status, r.body.error, own(w)], [400, "invalid_payload", was], JSON.stringify(body));
        assert.match(r.body.message, /needs a circle, and none is chosen for this event\. Choose a circle/);
      }
      if (state === "open") assert.equal(await opens(w, CAM), true);
      assert.deepEqual([(await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { visibility: "circle", circleId: BEN })).status, own(w).visibility, own(w).circle_id], [200, "circle", BEN], "with a circle it is");
    }
  });
  it("an edit that leaves the visibility as it is passes, also for a circle event without a circle", async () => {
    for (const body of [{ title: "Lunch" }, { title: "Lunch", visibility: "circle" }]) {
      const w = published({ circle_id: null });
      assert.deepEqual([(await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, body)).status, own(w).title], [200, "Lunch"]);
    }
  });

  describe("PATCH that publishes a draft and changes who can see it", () => {
    const hide = (w: World) => { w.tables.event_activity_log!.unshift({ id: "hide", event_id: OWN_EVENT, actor_id: DAN, action: "admin_hide", metadata: { from_visibility: own(w).visibility, to_visibility: "invite_only" }, created_at: LATER }); Object.assign(own(w), { visibility: "invite_only", updated_at: LATER }); };
    /** What a restore of the hide would put back, and the circle the event has then. */
    const restored = (w: World) => [w.tables.event_activity_log!.find((r) => r.id === "hide")!.metadata.from_visibility, own(w).circle_id];
    /** Hides it before each statement in turn. The writes of events that `failing` names cannot be stored. */
    const hiddenAtEveryPoint = async (to: string, failing: number[], check: (w: World, r: any, at: number) => void) => {
      for (let at = 0, ran = true; ran; at += 1) {
        const w = postponed({}, { fail: (op: Row) => op.table === "events" && op.kind === "update" && failing.includes(op.n) });
        w.tables.event_activity_log = [];
        let r: any;
        ran = false;
        await w.during(async () => { r = await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { state: "open", visibility: to }); }, async (n) => { if (n === at) { ran = true; hide(w); } });
        if (ran) check(w, r, at);
      }
    };
    for (const to of ["public", "friends_only", "invite_only"]) {
      it(`${to}: a moderator's hide at any point stands, and a restore never makes it a circle event without a circle`, async () => {
        const ends = new Set<string>();
        for (const failing of [[], [2], [3]]) await hiddenAtEveryPoint(to, failing, (w, r, at) => {
          const [visibility, circle] = restored(w), where = `write that fails: ${failing}, before statement ${at}`;
          assert.equal(own(w).visibility, "invite_only", `${where}: the hide stands`);
          assert.deepEqual([visibility, circle], visibility === "circle" ? ["circle", ANA] : [to, null], where);
          ends.add(`${visibility} ${r.status}`);
        });
        assert.ok(ends.has("circle 409") && ends.has(`${to} 200`) && ends.has(`${to} 500`), [...ends].join());
      });
    }
    it("the state cannot be written: the draft has its circle and its visibility back; the last write fails: it is open as the host chose, without the circle", async () => {
      for (const [failing, end] of [[1, ["draft", "circle", ANA]], [2, ["draft", "circle", ANA]], [3, ["open", "friends_only", null]]] as const) {
        const w = postponed({}, { fail: (op: Row) => op.table === "events" && op.kind === "update" && op.n === failing });
        const r = await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { state: "open", visibility: "friends_only" });
        assert.deepEqual([r.status, own(w).state, own(w).visibility, own(w).circle_id], [500, ...end], `write ${failing}`);
      }
    });
    it("it is never open to those it was for before, and the change is recorded once, from what it was", async () => {
      for (const [was, body, end] of [[{ visibility: "public" }, { visibility: "friends_only" }, ["friends_only", null]], [{ visibility: "public", circle_id: null }, { visibility: "circle", circleId: BEN }, ["circle", BEN]]] as const) {
        const w = postponed(was);
        w.tables.event_activity_log = [];
        await w.during(() => call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { state: "open", ...body }), async (n) => { assert.ok(own(w).state === "draft" || own(w).visibility === end[0], `before statement ${n}`); });
        assert.deepEqual([own(w).state, own(w).visibility, own(w).circle_id], ["open", ...end]);
        assert.deepEqual(w.tables.event_activity_log!.filter((r) => r.action === "visibility_changed").map((r) => [r.metadata.from_visibility, r.metadata.to_visibility]), [["public", end[0]]]);
      }
    });
  });

  describe("while a moderator's hide holds", () => {
    const record = (action: string, from?: string, to?: string) => ({ id: `${action}-${from}`, event_id: OWN_EVENT, actor_id: DAN, action, metadata: from ? { from_visibility: from, to_visibility: to } : {}, created_at: JOINED });
    /** Ben's postponed event. It reads invite_only, and `log` is its record, newest first. */
    const hidden = (log: Row[], over = {}) => { const w = postponed({ visibility: "invite_only" }, over); w.tables.event_activity_log = log; return w; };
    const HIDE = (from: string) => record("admin_hide", from, "invite_only");
    for (const [name, method, path, body] of HOW) {
      it(`${name}: an event that goes back to the circle is refused, is told why, and keeps its circle; another circle can be chosen`, async () => {
        for (const log of [[HIDE("circle")], [record("admin_hide", "invite_only", "invite_only"), HIDE("circle")]]) {
          const w = hidden(log), was = structuredClone(own(w)), r = await call(w, BEN, method, path, body);
          assert.deepEqual([r.status, r.body.error, own(w)], [403, "forbidden", was]);
          assert.match(r.body.message, /A moderator has hidden this event, so who can see it cannot be changed until a moderator restores it or an appeal is approved\. You can still choose another circle\./);
          assert.equal((await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { visibility: "public" })).status, 409, "the text is true: it cannot be changed");
          assert.equal((await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { circleId: BEN })).status, 200, "and another circle can be chosen");
          assert.deepEqual([(await call(w, BEN, method, path, body)).status, own(w).state, own(w).circle_id], [200, "open", BEN]);
        }
      });
      it(`${name}: an event that was not for the circle, or that its host made invite-only, is published without it`, async () => {
        for (const log of [[], [HIDE("public")], [HIDE("friends_only")], [record("admin_hide", "invite_only", "invite_only")], [record("visibility_changed", "circle", "invite_only"), record("admin_restore", "invite_only", "circle"), HIDE("circle")]]) {
          const w = hidden(log);
          assert.deepEqual([(await call(w, BEN, method, path, body)).status, own(w).state, own(w).circle_id], [200, "open", null], JSON.stringify(log));
        }
      });
      it(`${name}: a hide that did not record what it found: published, the circle stays stored, and the circle does not list it`, async () => {
        const w = hidden([record("admin_hide")]);
        assert.deepEqual([(await call(w, BEN, method, path, body)).status, own(w).state, own(w).circle_id], [200, "open", ANA]);
        assert.deepEqual([await inCircles(w, DAN), await opens(w, DAN)], [false, false]);
      });
      it(`${name}: a record that cannot be read is a 503, and the draft stays as it is`, async () => {
        const w = hidden([HIDE("circle")], { fail: (op: Row) => op.table === "event_activity_log" && op.kind === "select" }), was = structuredClone(own(w));
        assert.deepEqual([(await call(w, BEN, method, path, body)).status, own(w)], [503, was]);
      });
      it(`${name}: restored at any point of it: an event that is for the circle again has kept its circle`, async () => {
        const ends = new Set<number>();
        for (let at = 0, ran = true; ran; at += 1) {
          const w = hidden([HIDE("circle")]);
          let r: any;
          ran = false;
          await w.during(async () => { r = await call(w, BEN, method, path, body); }, async (n) => { if (n === at) { ran = true; own(w).visibility = "circle"; w.tables.event_activity_log!.unshift(record("admin_restore", "invite_only", "circle")); } });
          assert.deepEqual([own(w).state, own(w).circle_id], ["draft", ANA], `before statement ${at}`);
          ends.add(r.status);
        }
        assert.deepEqual([...ends].sort(), [403, 409], "both orders happened");
      });
    }
  });
});

describe("an event that was saved, or answered with going, in Compass", () => {
  const SOON_TOO = () => new Date(Date.now() + 60 * 60_000).toISOString();
  /** Ben saved Cam's event in Ana's circle and said he is going. */
  const setup = (by?: string, whom?: string, over = {}, event: Row = {}) => {
    const w = leftover(by, whom, over);
    w.tables.meetups = [];
    Object.assign(w.tables.events![0]!, { starts_at: SOON_TOO(), ...event });
    w.tables.event_saves = [{ event_id: EVENT, user_id: BEN }];
    w.tables.event_rsvps = [{ event_id: EVENT, user_id: BEN, status: "going" }];
    w.tables.compass_sense_settings = [{ user_id: BEN, presence_level: "active", categories: {} }];
    w.tables.compass_live_sessions = [{ id: "live", user_id: BEN, trip_id: null, status: "active", context: {}, nudges_delivered: 0, started_at: JOINED, last_checked_at: null }];
    invalidateFlagsCache();
    return w;
  };
  const reminders = (r: { delivered: Row[]; suppressed: Row[] }) => [...r.delivered, ...r.suppressed].filter((d) => d.type === "saved_event_starting").length;
  const WAYS: ReadonlyArray<readonly [string, (w: World) => Promise<readonly [number, boolean]>]> = [
    ["the reminder", async (w) => { const r = await runSense(w.sc, BEN, { hourUtc: 12, nowMinutes: 720 }); return [reminders(r), r.failedSources.includes("saved_event_starting")]; }],
    ["the live session", async (w) => { const r = await runLiveCheck(w.sc, BEN, { nowMs: Date.now(), hourUtc: 12 }) as any; assert.equal(r.active, true); return [reminders(r), (r.failedSources ?? []).includes("saved_event_starting")]; }],
    ["who is around", async (w) => { w.tables.trip_members = []; w.tables.trips = []; const r = await getWhosAround(w.sc, BEN, new Set()); return [r.contextsChecked, r.unreadSources.includes("events")]; }],
  ];
  for (const [name, ask] of WAYS) {
    it(`${name}: a member (control), and a public event`, async () => {
      assert.deepEqual(await ask(setup()), [1, false]);
      assert.deepEqual(await ask(setup(ANA, BEN, {}, { visibility: "public" })), [1, false], "a block with somebody else than the host closes nothing public");
      assert.deepEqual(await ask(setup(undefined, undefined, {}, { host_id: BEN, visibility: "invite_only" })), [1, false], "the own event");
    });
    it(`${name}: not across a block with the circle's owner or with the host, and not to somebody who was removed`, async () => {
      const removed = setup();
      removed.tables.circle_memberships = removed.tables.circle_memberships!.filter((r) => r.other_id !== BEN);
      assert.deepEqual(await ask(removed), [0, false], "removed");
      for (const [who, by, whom] of DIRECTIONS) assert.deepEqual(await ask(setup(by, whom)), [0, false], who);
      for (const [by, whom] of [[CAM, BEN], [BEN, CAM]] as const) for (const visibility of ["circle", "public"]) assert.deepEqual(await ask(setup(by, whom, {}, { visibility })), [0, false], `the host, ${visibility}`);
      const helper = setup(CAM, BEN);
      helper.tables.event_roles = [{ event_id: EVENT, user_id: BEN, role: "co_host" }];
      assert.deepEqual(await ask(helper), [0, false], "a co-host across a block with the host, as at GET /events/:id");
    });
    it(`${name}: nothing while the blocks or the circle cannot be read, and that is said`, async () => {
      for (const table of ["blocks", "circle_memberships"]) assert.deepEqual(await ask(setup(undefined, undefined, { fail: (op: Row) => op.table === table })), [0, true], table);
    });
  }
  it("closed events do not crowd out the open ones", async () => {
    const w = setup(ANA, BEN);
    const open = [5, 6].map(uuid);
    w.tables.events = [...[1, 2, 3, 4].map((n) => event(uuid(n), CAM, ANA, { starts_at: SOON_TOO() })), ...open.map((id) => event(id, CAM, null, { visibility: "public", starts_at: SOON }))];
    w.tables.event_rsvps = w.tables.events.map((e) => ({ event_id: e.id, user_id: BEN, status: "going" }));
    w.tables.trip_members = []; w.tables.trips = [];
    const from = w.sc.from; // here a limit cuts the answer, as the database does
    w.sc.from = (table: string) => { const q = from(table); if (table === "events") q.limit = (n: number) => { const then = q.then; q.then = (done: any, failed: any) => then((r: any) => ({ ...r, data: r.data?.slice(0, n) }), failed).then(done, failed); return q; }; return q; };
    assert.equal((await getWhosAround(w.sc, BEN, new Set())).contextsChecked, 2);
  });
});

describe("two members of a circle across a block", () => {
  const seen = async (w: World, who: string) => { const r = await call(w, who, "GET", `/circles/${ANA}/members`); assert.equal(r.status, 200); return Object.fromEntries(r.body.members.map(({ id, ...rest }: Row) => [id, rest])); };
  const setup = (by?: string, whom?: string, over = {}) => {
    const w = leftover(by, whom, over);
    w.tables.circle_memberships!.push({ user_id: ANA, other_id: DAN, created_at: JOINED, status: "accepted" });
    w.tables.profiles = [ANA, BEN, CAM, DAN].map((id) => ({ id, name: `Name ${id[0]}`, handle: `handle-${id[0]}`, avatar_url: `https://photo/${id[0]}`, account_status: "active" }));
    return w;
  };
  const NOBODY = { handle: "", name: "", avatarUrl: null };
  for (const [by, whom] of [[BEN, CAM], [CAM, BEN]] as const) it(`${by === BEN ? "the reader" : "the other"} blocked: no name, handle or photo of each other, the others as before`, async () => {
    const before = setup(), w = setup(by, whom);
    for (const [who, other] of [[BEN, CAM], [CAM, BEN]] as const) {
      const was = await seen(before, who), now = await seen(w, who);
      assert.deepEqual([was[other].handle, was[other].avatarUrl], [`handle-${other[0]}`, `https://photo/${other[0]}`], "control");
      assert.deepEqual(now[other], NOBODY);
      assert.deepEqual(now[DAN], was[DAN]);
    }
    assert.deepEqual(await seen(w, ANA), await seen(before, ANA), "the owner sees every member");
    assert.deepEqual(await seen(w, DAN), await seen(before, DAN), "and so does a third member");
  });
  it("the block between members cannot be read: everybody else without a name; the owner's list is a 503, as before", async () => {
    const good = setup();
    await call(good, BEN, "GET", `/circles/${ANA}/members`);
    const reads = good.counts.get("blocks:select")!;
    let failed = 0;
    for (let n = 1; n <= reads; n += 1) {
      const w = setup(undefined, undefined, { fail: (op: Row) => op.table === "blocks" && op.n >= n }), r = await call(w, BEN, "GET", `/circles/${ANA}/members`);
      if (r.status === 503) continue; // whether the reader is in the circle was not readable either
      failed += 1;
      assert.deepEqual(r.body.members.map(({ id: _id, ...rest }: Row) => rest), [NOBODY, NOBODY, NOBODY]);
    }
    assert.ok(failed > 0);
    assert.equal((await call(setup(undefined, undefined, { fail: DOWN }), ANA, "GET", `/circles/${ANA}/members`)).status, 503);
  });
});

describe("the circle of an event, named by the id in `circles`, as the app sends it", () => {
  const [ANAS, OWN, CAMS, NONE] = ["a", "b", "c", "f"].map((c) => `${c.repeat(8)}-3333-4333-8333-333333333333`) as [string, string, string, string];
  /** The event and the draft are `host`'s. Ben is a member of Ana's circle, Dan is in none; every one of the three owns one. */
  const setup = (host = BEN, by?: string, whom?: string, over = {}) => {
    const w = leftover(by, whom, over);
    w.tables.circles = [[ANAS, ANA], [OWN, BEN], [CAMS, CAM]].map(([id, owner_id]) => ({ id, owner_id, name: "Family" }));
    Object.assign(w.tables.events![1]!, { host_id: host });
    Object.assign(w.tables.event_drafts![0]!, { host_id: host });
    return w;
  };
  const own = (w: World) => w.tables.events!.find((e) => e.id === OWN_EVENT)!;
  const WAYS: ReadonlyArray<readonly [string, string, string, (circleId: string) => Row]> = [
    ["a new event", "POST", "/events", (circleId) => ({ title: "Dinner", visibility: "circle", circleId })],
    ["publishing a draft", "POST", `/events/drafts/${DRAFT}/publish`, (circleId) => ({ circleId })],
    ["moving an event there", "PATCH", `/events/${OWN_EVENT}`, (circleId) => ({ circleId })],
    ["linking an event", "POST", `/events/${OWN_EVENT}/link-circle`, (circleId) => ({ circleId })],
  ];
  for (const [name, method, path, body] of WAYS) {
    /** The status, and the circle of every event but the one that was there before. */
    const put = async (w: World, host: string, id: string) => {
      const r = await call(w, host, method, path, body(id));
      return [r.status < 300 ? "ok" : r.status, w.tables.events!.filter((e) => e.id !== EVENT && e.circle_id).map((e) => e.circle_id)];
    };
    it(`${name}: the owner and a member, and what is stored is the owner's id`, async () => {
      assert.deepEqual(await put(setup(), BEN, OWN), ["ok", [BEN]], "the own circle");
      assert.deepEqual(await put(setup(), BEN, ANAS), ["ok", [ANA]], "a member");
      assert.deepEqual(await put(setup(), BEN, ANAS.toUpperCase()), ["ok", [ANA]], "a member, in capitals");
      for (const id of [ANA, BEN]) assert.deepEqual(await put(setup(), BEN, id), ["ok", [id]], "the owner's id, as before");
    });
    it(`${name}: a member across a block, a stranger and an id that is no circle get one and the same refusal`, async () => {
      for (const [who, by, whom] of DIRECTIONS) assert.deepEqual(await put(setup(BEN, by, whom), BEN, ANAS), [403, []], who);
      for (const id of [ANAS, NONE, ANA]) assert.deepEqual(await put(setup(DAN), DAN, id), [403, []], id);
      const [there, none] = [await call(setup(DAN), DAN, method, path, body(ANAS)), await call(setup(DAN), DAN, method, path, body(NONE))];
      assert.deepEqual([there.body.error, there.body.message], [none.body.error, none.body.message]);
    });
    it(`${name}: a circle, its members or its blocks that cannot be read are a 503, and nothing is stored`, async () => {
      for (const table of ["circles", "circle_memberships", "blocks"]) assert.deepEqual(await put(setup(BEN, undefined, undefined, { fail: (op: Row) => op.table === table }), BEN, ANAS), [503, []], table);
    });
  }
  it("the members of the circle see the new event", async () => {
    const w = setup();
    await call(w, BEN, "POST", "/events", { title: "Dinner", visibility: "circle", circleId: ANAS, publishNow: true, startsAt: SOON, locationName: "Alfama" });
    const made = w.tables.events!.find((e) => ![EVENT, OWN_EVENT].includes(e.id))!;
    assert.equal(made.state, "open");
    made.id = NONE; // the fake numbers its rows, the route wants a uuid
    for (const who of [ANA, CAM]) assert.equal((await call(w, who, "GET", `/events/${made.id}`)).status, 200, who);
    assert.equal((await call(w, DAN, "GET", `/events/${made.id}`)).status, 403);
  });

  const edit = async (w: World, body: Row) => { const r = await call(w, BEN, "PATCH", `/events/${OWN_EVENT}`, { title: "Lunch", ...body }); return [r.status, own(w).title, own(w).circle_id]; };
  const stored = (circle_id: string, over: Row = {}, ...at: [string?, string?, object?]) => { const w = setup(BEN, ...at); Object.assign(own(w), { circle_id, visibility: "circle", ...over }); return w; };
  it("an edit that names the circle the event has is not refused, under either id, to a host who is out of the circle", async () => {
    for (const [, by, whom] of DIRECTIONS) for (const [has, sent] of [[ANAS, ANAS], [ANAS, ANAS.toUpperCase()], [ANA, ANAS], [ANAS, ANA]] as const) {
      assert.deepEqual(await edit(stored(has, {}, by, whom), { circleId: sent }), [200, "Lunch", has], `${has} ${sent}`);
    }
    assert.deepEqual(await edit(stored(ANAS), { circleId: ANAS }), [200, "Lunch", ANAS], "a member: what was stored earlier stays");
    assert.deepEqual(await edit(stored(ANAS, {}, undefined, undefined, { fail: (op: Row) => op.table === "circles" }), { circleId: ANAS }), [200, "Lunch", ANAS], "nothing is looked up for it");
  });
  it("another circle is refused, also from an event that has the id in `circles`", async () => {
    for (const has of [ANA, ANAS]) for (const sent of [CAMS, CAM, NONE]) assert.deepEqual(await edit(stored(has, {}, ANA, BEN), { circleId: sent }), [403, "Dinner", has]);
  });
  it("opening an event to the circle it has asks the owner of that circle, and stores them", async () => {
    const hidden = { visibility: "invite_only" };
    assert.deepEqual(await edit(stored(ANAS, hidden), { visibility: "circle" }), [200, "Lunch", ANA]);
    for (const [, by, whom] of DIRECTIONS) for (const circleId of [undefined, ANAS, ANA]) assert.deepEqual(await edit(stored(ANAS, hidden, by, whom), { visibility: "circle", circleId }), [403, "Dinner", ANAS]);
  });
});

describe("DELETE /users/:userId/block", () => {
  const setup = (over = {}) => { const w = leftover(ANA, BEN, over); w.tables.circle_memberships!.push({ user_id: BEN, other_id: ANA }); w.invite().status = "accepted"; return w; };
  it("puts nobody back into a circle: what was left goes before the block", async () => {
    const w = setup();
    assert.equal((await call(w, ANA, "DELETE", `/users/${BEN}/block`)).status, 200);
    assert.deepEqual([w.tables.blocks, w.inCircle(BEN), w.inCircle(ANA, BEN), w.invite().status, w.inCircle(CAM)], [[], false, false, "cancelled", true]);
    assert.ok(w.writes.lastIndexOf("circle_memberships:delete") < w.writes.indexOf("blocks:delete"));
  });
  it("a circle that cannot be cleared, on either side: a 503, the block stays, and the next attempt completes it", async () => {
    for (const n of [1, 2]) {
      const w = setup({ fail: (op: Row) => op.table === "circle_memberships" && op.kind === "delete" && op.n === n });
      const r = await call(w, ANA, "DELETE", `/users/${BEN}/block`);
      assert.deepEqual([r.status, r.body.error, r.body.retryable, w.tables.blocks!.length], [503, "degraded_unavailable", true, 1]);
      assert.equal((await call(w, ANA, "DELETE", `/users/${BEN}/block`)).status, 200);
      assert.deepEqual([w.tables.blocks, w.inCircle(BEN), w.inCircle(ANA, BEN)], [[], false, false]);
    }
  });
  it("a block that cannot be deleted after the circles were cleared: the next attempt completes it", async () => {
    const w = setup({ fail: (op: Row) => op.table === "blocks" && op.kind === "delete" && op.n === 1 });
    assert.ok((await call(w, ANA, "DELETE", `/users/${BEN}/block`)).status >= 500);
    assert.deepEqual([w.tables.blocks!.length, w.inCircle(BEN)], [1, false]);
    assert.equal((await call(w, ANA, "DELETE", `/users/${BEN}/block`)).status, 200);
    assert.deepEqual(w.tables.blocks, []);
  });

  /** Ana and Ben are in each other's circle and Ben is in the chat, by an accepted invitation. */
  const members = (over = {}) => { const w = setup(over); w.tables.blocks = []; w.tables.message_thread_members!.push({ thread_id: "chat", user_id: BEN, role: "member", joined_at: JOINED, left_at: null }); return w; };
  const standing = (w: World) => structuredClone(["circle_memberships", "circle_invites", "message_thread_members", "blocks"].map((t) => w.tables[t]));
  for (const [caller, other] of [[ANA, BEN], [BEN, ANA]] as const) {
    it(`without a block it changes nothing, asked by ${caller === ANA ? "the owner" : "the member"}`, async () => {
      const w = members(), before = standing(w);
      const r = await call(w, caller, "DELETE", `/users/${other}/block`);
      assert.deepEqual([r.status, r.body], [200, { blocked: false, userId: other }]);
      assert.deepEqual([standing(w), w.writes], [before, []]);
    });
    it(`a block of the other person only: ${caller === ANA ? "the owner" : "the member"} changes nothing`, async () => {
      const w = members();
      w.block(other, caller);
      const before = standing(w);
      assert.equal((await call(w, caller, "DELETE", `/users/${other}/block`)).status, 403); // the permission engine's answer, as before
      assert.deepEqual([standing(w), w.writes], [before, []]);
    });
  }
  it("whether there is a block cannot be read: a 503, and nothing is changed", async () => {
    const seen = members();
    await call(seen, ANA, "DELETE", `/users/${BEN}/block`);
    const reads = seen.counts.get("blocks:select")!; // the last two are the look before the clean-up
    const w = members({ fail: (op: Row) => op.table === "blocks" && op.kind === "select" && op.n === reads - 1 }), before = standing(w);
    const r = await call(w, ANA, "DELETE", `/users/${BEN}/block`);
    assert.deepEqual([r.status, r.body.error, r.body.retryable, standing(w), w.writes], [503, "degraded_unavailable", true, before, []]);
  });
  it("a block placed at the same moment: it stands, or the circles are cleared, never a membership that outlives it", async () => {
    const run = async (at: number) => { const w = members(); const total = await w.during(() => call(w, ANA, "DELETE", `/users/${BEN}/block`), async (n) => { if (n === at) w.block(ANA, BEN); }); return { w, total }; };
    const { total } = await run(-1);
    assert.ok(total > 4);
    const ends = new Set<string>();
    for (let at = 0; at < total; at += 1) {
      const { w } = await run(at), blocked = w.tables.blocks!.length === 1;
      assert.ok(blocked || !w.inCircle(BEN), `placed before statement ${at}`);
      ends.add(blocked ? "stands" : "cleared");
    }
    assert.deepEqual([...ends].sort(), ["cleared", "stands"]);
  });
});

describe("the list of the readers", () => {
  /**
   * Every file that asks for circle_memberships: how often, how many calls of withoutBlockedMembers it has, and why the
   * reads that do not stand directly inside such a call need not. Those are named one by one, by their function or
   * route (helpers/tableReaders.ts). A new read changes the list. If it decides who is in a circle, pass it through
   * withoutBlockedMembers; otherwise say here why it does not have to.
   */
  const LIST: Record<string, readonly [reads: number, gates: number, why?: string, ...open: string[]]> = {
    "compass/CompassMemoryService.ts": [1, 1],
    "compass/CompassStructuredContext.ts": [2, 2],
    "compass/CompassTools.ts": [2, 2],
    "lib/chatSync.ts": [2, 0, "writes the seats of the chat; leaves out who is across a block itself (circleConsent.ts)", "syncCircleChatMembers", "settleCircleSeats"],
    "lib/circleLocationsRead.ts": [1, 0, "the viewer's own circle; asks the viewer's blocks itself", "readCircleLocations"],
    "lib/circleStanding.ts": [3, 0, "writes a membership and ends it", "membershipOf", "enterCircle", "leaveCircle"],
    "lib/discoveryCandidates/retrievals.ts": [1, 1],
    "lib/circleMembers.ts": [1, 1, "a cut answer is asked again first, and the whole one is then given to the gate", "membersOfCircles"],
    "lib/eventViewAccess.ts": [3, 3],
    "lib/meetupTripAccess.ts": [2, 1, "one list is read whole first and then given to the gate; the other asks the block with the owner itself", "peopleOfCircleMeetup", "inTheCircle"],
    "lib/messagingPermissions.ts": [2, 0, "between two people, after the block of the two", "canMessage", "circleWithConsent"],
    "lib/privacyResolver.ts": [1, 1],
    "routes/availability.ts": [3, 3],
    "routes/contentStamps.ts": [2, 1, "a memory: after the block with its owner", "verifyMemoryStampAccess"],
    "routes/contentTranslation.ts": [1, 1],
    "routes/events.ts": [2, 2],
    "routes/friends.ts": [7, 4, "a new invitation, after the block of the two, and the owner who removes a member, which stays possible", "POST /circle-invites", "DELETE /circles/:circleOwnerId/members/:memberId", "DELETE /circles/:circleOwnerId/members/:memberId (2)"],
    "routes/groupChat.ts": [1, 1],
    "routes/hashtags.ts": [1, 0, "posts for the circle, without the authors across a block", "GET ['/hashtags/:slug/feed', '/hashtags/:slug/by-id/:hashtagId/feed']"],
    "routes/highlights.ts": [5, 0, "highlights for the circle, after the block with their owner", "decideHighlightRecordAccess", "decideHighlightViewAccessMany", "GET /users/:userId/highlights", "GET /highlights/active", "GET /highlights/following-feed"],
    "routes/locateFriends.ts": [1, 1],
    "routes/meetups.ts": [2, 2],
    "routes/messaging.ts": [3, 0, "the viewer's own circle without who is across a block, a pair after the block of the two, and which of that circle let the viewer into theirs", "GET /me/unread-counts", "GET /circles/:circleOwnerId/chat", "withheldHighlights"],
    "routes/posts.ts": [3, 1, "after the block with the author", "POST /posts/:postId/comments", "POST /posts/:postId/comments/:commentId/replies"],
    "routes/profileTabs.ts": [1, 1, "the query is built first and then given to the gate", "GET /users/:username/circles"],
    "routes/stories.ts": [2, 0, "stories for the circle, after the block with their owner", "checkStoryAccess", "GET /stories/feed"],
    "routes/tags.ts": [1, 0, "the viewer's own circle, without who is across a block", "GET /tags/suggestions"],
    "services/groupChatSync.ts": [1, 0, "writes the seats of the chat; leaves out who is across a block itself (circleConsent.ts)", "syncCircleChatMembers"],
    "services/hiddenGems/gemViewer.ts": [1, 1, "the list is read whole first and then given to the gate", "memberships"],
    "services/interactionPermissions.ts": [1, 0, "between two people, after the block of the two", "resolveInteractionPermissions"],
    "services/memory/memoryAudienceRevocation.ts": [1, 0, "whose caches are cleared: one too many is no harm", "resolveRevocationTargets"],
    "services/memory/memoryReadPolicy.ts": [1, 1],
    "services/telegraph/reachablePeopleQuery.ts": [1, 0, "the viewer's own circle, without who is across a block", "loadReachablePeople"],
    "services/telegraphChatSuggestions.ts": [1, 1],
  };
  /** Where the name of the table stands without a read of it. An embedded read, a helper or a constant would be one of them. */
  const NAMED = {
    "lib/deletionDispositions.ts": ["the file"], // the deletion of an account
    "lib/discoveryCandidates/retrievals.ts": ["retrieveCircleContext"], // names the read beside it for a failure
    "lib/messagingPermissions.ts": ["canMessage"], // the same
    "services/memory/memoryAudienceRevocation.ts": ["resolveRevocationTargets"], // the same
  };
  /** The database functions that read the table know no blocks. in_accepted_circle is older than the migrations.
   * The two checks of a chat suggestion (4453, 4454) do look for a block. They are triggers, so no server code calls
   * them: they ask whether the one who saves is still in the circle of that chat, and show nobody anyone. */
  const FUNCTIONS = ["account_table_rulings", "account_table_rulings_ready", "apply_account_table_ruling", "caller_in_circle_of", "check_telegraph_plan_suggestion", "check_telegraph_poll_suggestion", "compass_commit_memory", "in_accepted_circle"];
  const CALLED = {
    "compass/CompassMemoryService.ts": ["compass_commit_memory in createMemory"], // after teachingMembership, which passes the gate
    "domain/telegraph/policies/conversationMemoryBoundary.ts": ["compass_commit_memory in the file"], // a list of names
    "services/accountDeletion/approvedRulings.ts": ["account_table_rulings_ready in approvedRulingsReady", "apply_account_table_ruling in carryOut"], // whether somebody else is still in the circle of a deleted account; shows nobody anything
  };
  /** Who looks up a circle's chat by its owner. Only the sync, the seats and the messages of a meetup do. */
  const CHATS = { "lib/chatSync.ts": 2, "lib/circleSeat.ts": 1, "routes/meetups.ts": 3, "services/groupChatSync.ts": 2 };
  const src = join(dirname(fileURLToPath(import.meta.url)), "..");
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !/^(test|scripts)\//.test(f));
  const codeOf = (file: string) => readFileSync(join(src, file), "utf8");
  const countIn = (code: string, what: RegExp) => code.match(what)?.length ?? 0;
  const code = serverCode();
  it("is complete, whichever way the table is read", () => {
    const found = readers(code, "circle_memberships", "withoutBlockedMembers");
    assert.ok(files.length > 500 && code.size > 500);
    assert.deepEqual(readsOf(found), Object.fromEntries(Object.entries(LIST).map(([file, [reads, gates, , ...open]]) => [file, [reads, gates, ...open]])));
    for (const [file, [reads, gates, why]] of Object.entries(LIST)) assert.ok(reads === gates || why, `${file}: why is a read not gated?`);
    assert.deepEqual(namesOf(found), NAMED);
  });
  it("the database functions that read it are known, and so is who calls them", () => {
    const names = databaseReaders(migrations(), "circle_memberships", ["in_accepted_circle"]);
    assert.deepEqual([...names].sort(), FUNCTIONS);
    assert.deepEqual(databaseReadersUsed(code, names), CALLED);
  });
  it("a circle's chat is looked up by its owner only where somebody's place in it is asked", () => {
    const found = Object.fromEntries(files.map((f) => [f, countIn(codeOf(f), /eq\(\s*["']thread_type["'],\s*["']circle["']\s*\)/g)] as const).filter(([, n]) => n > 0));
    assert.deepEqual(found, CHATS);
    assert.equal(countIn(codeOf("routes/meetups.ts"), /await circleChatOpenTo\(/g), 3);
  });
});
