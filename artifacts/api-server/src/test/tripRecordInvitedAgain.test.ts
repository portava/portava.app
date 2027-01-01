/**
 * Inviting somebody again who holds only the record of a trip that goes on with new dates.
 *
 * The organizer finds them among the people to invite, not among the crew. They are on the trip only after they accept:
 * no list, role change, approval, request or link brings them back before. While the trip is over, nothing changes.
 * The invitation itself is written by the database (test/db/tripRecordInvitedAgain.db.test.ts); here its functions are
 * stood in for, and the tests look at what the routes ask of them.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripRecordInvitedAgain.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest, _setTestServiceClient } from "../lib/supabase.js";
import { _resetHotPathCachesForTest } from "../lib/hotPathCache.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { mayInviteAgain, returnUnansweredRecords } from "../domain/trips/commands/tripInviteResponse.js";
import { pollOnce } from "../server/trips/projectionWorkers/tripReminderScheduler.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

type Row = Record<string, any>;
const person = (n: number) => `ad000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const PEOPLE = { host: person(1), guest: person(2), crew: person(3), friend: person(4) } as const;
type Person = keyof typeof PEOPLE;
const TRIP = "ad000000-0000-4000-b000-000000000001", REQUEST = "ad000000-0000-4000-b000-000000000002", LINK = "ad000000-0000-4000-b000-000000000003";
const RECORD = { access: "retained_record_only", restored_by_appeal: "appeal-1" };
const SINCE = "2026-03-04T05:06:07.123456+00:00";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

let w: OwnedFilesWorld, server: http.Server, base = "", asked: Array<{ fn: string; args: Row }>, answers: Record<string, { data?: unknown; error?: unknown }>;
const seat = (who: Person = "guest") => w.tables.trip_members!.find((m) => m.user_id === PEOPLE[who]) as Row;
const trip = () => w.tables.trips![0]!;
/** The two ways a trip is over: it was closed, or its last day has passed. */
const OVER: Record<string, Row> = { "was closed": { status: "completed" }, "has passed its last day": { end_date: day(-3) } };

beforeEach(() => {
  _resetRateLimit(); _resetHotPathCachesForTest();
  w = ownedFilesWorld();
  asked = []; answers = {};
  const rpc = w.client.rpc.bind(w.client);
  w.client.rpc = ((fn: string, args: Row) => {
    if (fn in answers) { asked.push({ fn, args }); return Promise.resolve({ data: null, error: null, ...answers[fn] }); }
    return rpc(fn, args);
  }) as typeof w.client.rpc;
  _markPostgrestBackedForTest(w.client);
  const everyone = Object.entries(PEOPLE) as Array<[Person, string]>;
  for (const [name, userId] of everyone) w.tokens[name] = userId;
  w.tables.profiles = everyone.map(([name, userId]) => ({ id: userId, account_status: "active", role: "user", handle: name, username: name, name, avatar_url: null, user_account_states: [] }));
  w.tables.trips = [{ id: TRIP, owner_id: PEOPLE.host, title: "Harvest", status: "active", visibility: "public", start_date: day(-2), end_date: day(9), timezone: null, allow_join_requests: true, max_members: null }];
  const at = { trip_id: TRIP, status: "accepted", permissions: null, permissions_version: 0, created_at: SINCE, joined_at: SINCE };
  w.tables.trip_members = [{ ...at, user_id: PEOPLE.host, role: "owner" }, { ...at, user_id: PEOPLE.crew, role: "member" }, { ...at, user_id: PEOPLE.guest, role: "member", permissions: RECORD, permissions_version: 7 }];
  w.tables.user_friendships = (["guest", "crew", "friend"] as const).map((who) => ({ user_a: PEOPLE.host, user_b: PEOPLE[who] }));
  w.tables.trip_join_requests = [];
  w.tables.trip_invite_links = [{ id: LINK, token: "harvest-link", trip_id: TRIP, created_by: PEOPLE.host, revoked_at: null, expires_at: null, max_uses: null, use_count: 0 }];
  _setTestClient(w.client, true);
  _setTestServiceClient(w.client);
});
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  for (const name of ["trips-expansion", "trips"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
  app.use(globalErrorHandler);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api/trips/`;
});
after(() => { server.closeAllConnections(); server.close(); _clearTestClient(); _setTestServiceClient(null as any); });

async function call(who: Person, path: string, body?: Row): Promise<{ status: number; body: any }> {
  const r = await fetch(base + path, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const ids = (list: Row[]) => list.map((u) => u.id).sort();
const some = (...who: Person[]) => who.map((name) => PEOPLE[name]).sort();
/** The guest's place, before and after: none of these doors writes it. */
async function untouched(run: () => Promise<void>) {
  const kept = structuredClone(w.tables.trip_members);
  await run();
  assert.deepEqual(w.tables.trip_members, kept);
}

describe("who may be invited again", () => {
  it("somebody who left, or who holds only the record; nobody else", () => {
    const may = (role: string, status: string, access?: string) => mayInviteAgain({ role, status, permissions: access ? { access } : null });
    for (const role of ["member", "co_host", "viewer"]) {
      assert.deepEqual([may(role, "left"), may(role, "accepted", RECORD.access)], [true, true], role);
      assert.deepEqual([may(role, "accepted"), may(role, "left", RECORD.access), may(role, "removed", RECORD.access), may(role, "removed"), may(role, "declined"), may(role, "accepted", "full")], [false, false, false, false, false, false], role);
    }
    for (const role of ["owner", "invited"]) assert.deepEqual([may(role, "accepted", RECORD.access), may(role, "left")], [false, false], role);
  });
});

describe("the lists of a trip", () => {
  it("name the holder of its record among the people to invite while it goes on, never as crew", async () => {
    const lists = async () => {
      const [people, guests] = [await call("host", `${TRIP}/invitable-users`), await call("host", `${TRIP}/members`)];
      assert.deepEqual([people.status, guests.status], [200, 200]);
      return { crew: ids(people.body.groupMembers), toInvite: ids(people.body.otherFollowers), members: ids(guests.body.members), invited: ids(guests.body.invited) };
    };
    assert.deepEqual(await lists(), { crew: some("crew"), toInvite: some("friend", "guest"), members: some("crew"), invited: [] });
    seat().permissions = null;
    assert.deepEqual(await lists(), { crew: some("crew", "guest"), toInvite: some("friend"), members: some("crew", "guest"), invited: [] }, "a full member");
    Object.assign(seat(), { role: "invited", status: "invited" });
    assert.deepEqual(await lists(), { crew: some("crew"), toInvite: some("friend"), members: some("crew"), invited: some("guest") }, "somebody with an invitation");
    for (const [how, over] of Object.entries(OVER)) {
      Object.assign(trip(), { status: "active", end_date: day(9) }, over);
      Object.assign(seat(), { role: "member", status: "accepted", permissions: RECORD });
      assert.deepEqual(await lists(), { crew: some("crew"), toInvite: some("friend"), members: some("crew", "guest"), invited: [] }, `the trip ${how}: as before`);
    }
  });
});

describe("the organizer invites the holder of the record", () => {
  for (const [door, body] of [["invite", {}], ["members", { role: "invited" }]] as const) it(`POST /${door} asks the database for an invitation in place of this very record`, async () => {
    const send = () => call("host", `${TRIP}/${door}`, { userId: PEOPLE.guest, ...body });
    answers.trip_open_return_invite = { data: true };
    await untouched(async () => {
      const r = await send();
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(asked.length, 1);
      assert.deepEqual({ ...asked[0]!.args, p_key: "" }, { p_trip: TRIP, p_host: PEOPLE.host, p_guest: PEOPLE.guest, p_key: "", p_previous: { role: "member", created_at: SINCE, permissions_version: 7 } });
    });
    // A database that does not know this yet answers no: nobody is told of an invitation that is not there.
    answers.trip_open_return_invite = { data: false };
    await untouched(async () => {
      const r = await send();
      assert.deepEqual([r.status, r.body.error], [409, "invitation_changed"]);
    });
    asked = [];
    for (const [how, over] of Object.entries(OVER)) {
      Object.assign(trip(), { status: "active", end_date: day(9) }, over);
      assert.equal((await send()).status, 410, how);
    }
    Object.assign(trip(), { status: "active", end_date: day(9) });
    w.tables.user_interaction_cooldowns = [{ user_id: PEOPLE.host, target_user_id: PEOPLE.guest, cooldown_type: "trip_invite", expires_at: new Date(Date.now() + 3_600_000).toISOString() }];
    assert.equal((await send()).status, 403, "the wait after a decline");
    assert.equal((await call("crew", `${TRIP}/${door}`, { userId: PEOPLE.guest, ...body })).status, 403, "only the organizer");
    assert.equal(asked.length, 0);
  });

  it("no role is given to them directly: they have to accept", async () => {
    await untouched(async () => {
      for (const role of ["member", "co_host", "viewer"]) { // also when the record is of another role than the one asked for
        seat().role = role;
        const r = await call("host", `${TRIP}/members`, { userId: PEOPLE.guest, role: "member" });
        assert.deepEqual([r.status, r.body.error], [409, "membership_inactive"], role);
      }
      seat().role = "member";
    });
    seat("crew").role = "viewer";
    const control = await call("host", `${TRIP}/members`, { userId: PEOPLE.crew, role: "member" });
    assert.ok(control.status < 300, JSON.stringify(control.body));
    assert.equal(seat("crew").role, "member", "somebody on the trip can get another one");
  });
});

describe("the holder of the record does not come back on their own", () => {
  it("not by asking to join, and not by an approval of an older request", async () => {
    await untouched(async () => {
      const r = await call("guest", `${TRIP}/join-request`, {});
      assert.deepEqual([r.status, r.body.error, r.body.message], [409, "membership_inactive", "Ask the organizer to invite you again."]);
      assert.deepEqual(w.tables.trip_join_requests, []);
      w.tables.trip_join_requests = [{ id: REQUEST, trip_id: TRIP, user_id: PEOPLE.guest, status: "pending" }];
      const approval = await call("host", `${TRIP}/join-requests/${REQUEST}/approve`, {});
      assert.deepEqual([approval.status, approval.body.error], [409, "membership_inactive"]);
      assert.match(approval.body.message, /^This person is not on this trip now\. Send them a new invitation/);
      assert.equal(w.tables.trip_join_requests![0]!.status, "pending");
    });
    // An invitation says it is one, also where it still carries the note of an earlier record.
    Object.assign(seat(), { role: "invited", status: "invited" });
    assert.match((await call("host", `${TRIP}/join-requests/${REQUEST}/approve`, {})).body.message, /already has an invitation/);
    assert.equal((await call("guest", `${TRIP}/join-request`, {})).body.status, "already_member", "as for every open invitation");
    // Somebody who never was on the trip is let in as before.
    w.tables.trip_join_requests![0]!.user_id = PEOPLE.friend;
    assert.equal((await call("host", `${TRIP}/join-requests/${REQUEST}/approve`, {})).status, 200);
    assert.deepEqual([seat("friend").role, seat("friend").status], ["member", "accepted"]);
  });

  it("not by an approval through the trip kernel either", async () => {
    w.tables.feature_flags = [{ flag: "trip_kernel_enabled", enabled: true }];
    answers.trip_kernel_execute = { error: { code: "XX000", message: "not reached for a record" } };
    w.tables.trip_join_requests = [{ id: REQUEST, trip_id: TRIP, user_id: PEOPLE.guest, status: "pending" }];
    await untouched(async () => {
      const r = await call("host", `${TRIP}/join-requests/${REQUEST}/approve`, {});
      assert.deepEqual([r.status, r.body.error, asked.length], [409, "membership_inactive", 0], JSON.stringify(r.body));
    });
    w.tables.trip_join_requests[0]!.user_id = PEOPLE.friend;
    await call("host", `${TRIP}/join-requests/${REQUEST}/approve`, {});
    assert.deepEqual(asked.map((a) => a.fn), ["trip_kernel_execute"], "control: this is the kernel's path");
  });

  it("not by a link, which does not say either that they are on the trip", async () => {
    answers.claim_invite_link_slot_for_user = { data: "claimed" };
    const preview = async (who: Person) => (await call(who, "invite-link/harvest-link/preview")).body.alreadyMember;
    assert.deepEqual([await preview("guest"), await preview("crew"), await preview("friend")], [false, true, false]);
    await untouched(async () => {
      const r = await call("guest", "invite-link/harvest-link/accept", {});
      assert.deepEqual([r.status, r.body.error, r.body.message], [409, "membership_inactive", "Ask the organizer to invite you again."]);
      assert.equal(asked.length, 0, "no use of the link is counted");
    });
    assert.equal((await call("crew", "invite-link/harvest-link/accept", {})).body.status, "already_member");
  });
});

describe("invitations nobody answered", () => {
  it("are asked back once an hour, also when the reminders fail", async () => {
    answers.trip_return_unanswered_records = { data: 2 };
    w.readErrors.trips = { code: "XX000", message: "down" };
    await pollOnce();
    assert.deepEqual(asked.map((a) => a.fn), ["trip_return_unanswered_records"]);
  });

  it("requires proof of a valid count after beta opts into release 4427", async () => {
    await assert.rejects(returnUnansweredRecords(null, "required"), /service client/);
    for (const code of ["PGRST202", "42883", "XX000"]) {
      answers.trip_return_unanswered_records = { error: { code, message: "unavailable" } };
      await assert.rejects(returnUnansweredRecords(w.client, "required"), /valid count/);
    }
    for (const data of [null, "0", -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      answers.trip_return_unanswered_records = { data };
      await assert.rejects(returnUnansweredRecords(w.client, "required"), /valid count/);
    }
    for (const data of [0, 2]) {
      answers.trip_return_unanswered_records = { data };
      assert.equal(await returnUnansweredRecords(w.client, "required"), data);
    }
  });

  it("a database without the function, one that fails and one that answers nonsense stop nothing", async () => {
    assert.equal(await returnUnansweredRecords(w.client), 0, "not installed");
    answers.trip_return_unanswered_records = { error: { code: "XX000", message: "down" } };
    assert.equal(await returnUnansweredRecords(w.client), 0);
    answers.trip_return_unanswered_records = { data: "many" };
    assert.equal(await returnUnansweredRecords(w.client), 0);
    assert.equal(await returnUnansweredRecords(null), 0);
    answers.trip_return_unanswered_records = { data: 3 };
    assert.equal(await returnUnansweredRecords(w.client), 3);
    w.client.rpc = (() => { throw new Error("no connection"); }) as unknown as typeof w.client.rpc;
    await pollOnce();
  });
});
