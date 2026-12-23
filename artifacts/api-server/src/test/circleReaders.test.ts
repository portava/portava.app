/**
 * Who is in a trusted circle, for everything that asks circle_memberships (lib/circleMembers.ts).
 *
 * A block ends the membership, but a row can be left: that write failed, or the block is older than it. So a leftover row
 * across a block with the circle's owner opens nothing, in either direction, and blocks that cannot be read are "try
 * again", never "you are not in it". Ben has such a row here. Also: what somebody across a block with the owner may do
 * with a meetup of the circle, whom an invitation reaches, who writes into the circle's chat through a meetup, into which
 * circle a host may put an event, and that ending a block puts nobody back.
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
import { runSense } from "../compass/CompassSenseEngine.js";
import { executeCompassTool } from "../compass/CompassTools.js";
import { withoutBlockedMembers } from "../lib/circleMembers.js";
import { retrieveCircleContext } from "../lib/discoveryCandidates/retrievals.js";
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

const uuid = (n: number) => `${String(n).repeat(8)}-2222-4222-8222-222222222222`;
const [EVENT, OWN_EVENT, DRAFT, MEET, BENS, ON_TRIP, TRIP, POST, OPTION] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(uuid) as [string, string, string, string, string, string, string, string, string];
const PLACE = uuid(0), SOON = new Date(Date.now() + 86_400_000).toISOString(), LATER = new Date(Date.now() + 90_000_000).toISOString();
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
  const w = world(over);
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
   * Every file that asks for circle_memberships: how often, how many answers pass withoutBlockedMembers, and why the rest
   * need not. A new read changes the numbers here. If it decides who is in a circle, pass it through
   * withoutBlockedMembers; otherwise say here why it does not have to.
   */
  const LIST: Record<string, readonly [number, number, string?]> = {
    "compass/CompassMemoryService.ts": [1, 1],
    "compass/CompassStructuredContext.ts": [2, 2],
    "compass/CompassTools.ts": [2, 2],
    "lib/chatSync.ts": [2, 0, "writes the seats of the chat; leaves out who is across a block itself (circleConsent.ts)"],
    "lib/circleLocationsRead.ts": [1, 0, "the viewer's own circle; asks the viewer's blocks itself"],
    "lib/circleStanding.ts": [3, 0, "writes a membership and ends it"],
    "lib/discoveryCandidates/retrievals.ts": [1, 1],
    "lib/eventViewAccess.ts": [2, 2],
    "lib/meetupTripAccess.ts": [1, 0, "asks the block with the owner itself, together with the one for an invitation (unlessBlockedByOwner)"],
    "lib/messagingPermissions.ts": [2, 0, "between two people, after the block of the two"],
    "lib/privacyResolver.ts": [1, 1],
    "routes/availability.ts": [3, 3],
    "routes/contentStamps.ts": [2, 1, "a memory: after the block with its owner"],
    "routes/contentTranslation.ts": [1, 1],
    "routes/events.ts": [2, 2],
    "routes/friends.ts": [7, 4, "a new invitation, after the block of the two, and the owner who removes a member, which stays possible"],
    "routes/groupChat.ts": [1, 1],
    "routes/hashtags.ts": [1, 0, "posts for the circle, without the authors across a block"],
    "routes/highlights.ts": [5, 0, "highlights for the circle, after the block with their owner"],
    "routes/locateFriends.ts": [1, 1],
    "routes/meetups.ts": [2, 2],
    "routes/messaging.ts": [2, 0, "the viewer's own circle without who is across a block, and a pair after the block of the two"],
    "routes/posts.ts": [3, 1, "after the block with the author"],
    "routes/profileTabs.ts": [1, 1],
    "routes/stories.ts": [2, 0, "stories for the circle, after the block with their owner"],
    "routes/tags.ts": [1, 0, "the viewer's own circle, without who is across a block"],
    "services/groupChatSync.ts": [1, 0, "writes the seats of the chat; leaves out who is across a block itself (circleConsent.ts)"],
    "services/interactionPermissions.ts": [1, 0, "between two people, after the block of the two"],
    "services/memory/memoryAudienceRevocation.ts": [1, 0, "whose caches are cleared: one too many is no harm"],
    "services/memory/memoryReadPolicy.ts": [1, 1],
    "services/telegraph/reachablePeopleQuery.ts": [1, 0, "the viewer's own circle, without who is across a block"],
    "services/telegraphChatSuggestions.ts": [1, 1],
  };
  /** Who looks up a circle's chat by its owner. Only the sync, the seats and the messages of a meetup do. */
  const CHATS = { "lib/chatSync.ts": 2, "lib/circleSeat.ts": 1, "routes/meetups.ts": 3, "services/groupChatSync.ts": 2 };
  const src = join(dirname(fileURLToPath(import.meta.url)), "..");
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !/^(test|scripts)\//.test(f));
  const codeOf = (file: string) => readFileSync(join(src, file), "utf8");
  const countIn = (code: string, what: RegExp) => code.match(what)?.length ?? 0;
  it("is complete", () => {
    const found: Record<string, [number, number]> = {};
    for (const file of files) {
      const code = codeOf(file), reads = countIn(code, /from\(\s*["'`]circle_memberships["'`]\s*\)/g);
      if (reads > 0) found[file] = [reads, countIn(code, /withoutBlockedMembers(?:<.*?>)?\(/g)];
    }
    assert.ok(files.length > 500);
    assert.deepEqual(found, Object.fromEntries(Object.entries(LIST).map(([file, [reads, gated]]) => [file, [reads, gated]])));
    for (const [file, [reads, gated, why]] of Object.entries(LIST)) assert.ok(reads === gated || why, `${file}: why is a read not gated?`);
  });
  it("no read embeds the table, and nothing on the server asks the database function that knows no blocks", () => {
    for (const file of files.filter((f) => f !== "lib/database.types.ts")) {
      const code = codeOf(file);
      assert.doesNotMatch(code, /select\([^)]*circle_memberships\s*[(!]/, file);
      assert.doesNotMatch(code, /rpc\(\s*["'`](?:in_accepted_circle|caller_in_circle_of)/, file);
    }
  });
  it("a circle's chat is looked up by its owner only where somebody's place in it is asked", () => {
    const found = Object.fromEntries(files.map((f) => [f, countIn(codeOf(f), /eq\(\s*["']thread_type["'],\s*["']circle["']\s*\)/g)] as const).filter(([, n]) => n > 0));
    assert.deepEqual(found, CHATS);
    assert.equal(countIn(codeOf("routes/meetups.ts"), /await circleChatOpenTo\(/g), 3);
  });
});
