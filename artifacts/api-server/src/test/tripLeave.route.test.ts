/**
 * D18-2: GET and POST /api/trips/:tripId/leave. What the database does is proven by db/tripLeave.db.test.ts; here the
 * database is a double, and the subject is what the server asks it, what it answers, and when it withdraws the rest.
 * Run: node --import tsx/esm --test src/test/tripLeave.route.test.ts
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { leaveEffects, tripLeave } from "../routes/tripLeave.js";
import { createClient } from "@supabase/supabase-js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { _setTestFetch } from "../lib/push.js";
import { _resetTripPushBudget } from "../domain/trips/policies/tripPush.js";
import { noticeTripId } from "../services/notifications/noticeAudience.js";
import { randomUUID } from "node:crypto";
import { logger } from "../lib/logger.js";
import { subscribe } from "../lib/telegraphEvents.js";
import { captureCacheBuild, getCachedFeed, setCachedFeed } from "../compass/CompassCacheEngine.js";
import { admitCrewPresence } from "../domain/trips/services/TripCrewLocationService.js";
import { buildCrewCard } from "../domain/trips/services/tripCrewLocation.js";
import { presenceFusion } from "../presence/fusion/store.js";
import { makeClient } from "./highlightRouteHarness.js";

const ANA = "aaaaaaaa-0000-4000-8000-000000000001", BEN = "bbbbbbbb-0000-4000-8000-000000000002", TRIP = "11111111-0000-4000-8000-000000000001";
const JOINED = "2026-10-01T10:00:00.123456+00:00";
type Row = Record<string, any>;
type Answer = { data: any; error: any };
let trips: Row[], members: Row[], kernelOn: boolean, failing: Set<string>, sent: { fn: string; args: any }[], did: string[];
let rpc: (fn: string, args: any) => Answer;
const originals = { ...leaveEffects };

const client: any = {
  auth: { getUser: async (token: string) => ({ data: { user: token === "ben" ? { id: BEN } : token === "ana" ? { id: ANA } : null }, error: null }) },
  from(table: string) {
    const filters: [string, any][] = [];
    const rows = () => (table === "trips" ? trips : table === "trip_members" ? members : table === "feature_flags" ? [{ flag: "trip_kernel_enabled", enabled: kernelOn }] : [])
      .filter((r) => filters.every(([c, v]) => r[c] === undefined || r[c] === v));
    const answer = () => failing.has(table) ? { data: null, error: { code: "08006" } } : { data: rows(), error: null };
    const q: any = new Proxy({}, { get: (_t, key) => {
      if (key === "eq") return (c: string, v: any) => { filters.push([c, v]); return q; };
      if (key === "maybeSingle" || key === "single") return async () => { const a = answer(); return { ...a, data: a.data?.[0] ?? null }; };
      if (key === "then") return (ok: any, no: any) => Promise.resolve(answer()).then(ok, no);
      return () => q;
    } });
    return q;
  },
  rpc: async (fn: string, args: any) => { sent.push({ fn, args }); return rpc(fn, args); },
};
const NO_FUNCTION = { data: null, error: { code: "PGRST202", message: "no function" } };
/** The database as installed: the probe finds no trip, a departure ends the row once. */
const installed = (fn: string, args: any): Answer => {
  const real = fn === "trip_kernel_execute" ? args.p_command : args;
  if ((real.trip_id ?? real.p_trip) !== TRIP) return { data: { ok: false, reason: "TRIP_NOT_FOUND" }, error: null };
  members[0]!.status = "left";
  return { data: fn === "trip_kernel_execute" ? { ok: true, duplicate: false, version: 8, event_id: "e", result: {}, contract_version: 2 } : { ok: true, duplicate: false }, error: null };
};
const kernelSays = (reason: string) => (fn: string, args: any): Answer => fn === "trip_kernel_execute" ? { data: { ok: false, reason, contract_version: 2 }, error: null } : installed(fn, args);

beforeEach(() => {
  trips = [{ id: TRIP, owner_id: ANA, status: "planning", end_date: "2999-01-01", timezone: "UTC", title: "Porto" }];
  members = [{ trip_id: TRIP, user_id: BEN, role: "member", status: "accepted", permissions: {}, created_at: JOINED }];
  _resetRateLimit(); kernelOn = true; failing = new Set(); sent = []; did = []; rpc = installed;
  leaveEffects.withdraw = async (_sc, trip, user, first) => { did.push(`withdraw ${trip === TRIP && user === BEN}${first ? "" : " again"}`); };
  leaveEffects.tellOwnDeparture = async (res) => { did.push("payment"); res.setHeader("X-Trail-Payment", "pending"); };
  leaveEffects.tellOrganizer = async (_sc, _id, _user, joined) => { did.push(`organizer ${joined}`); };
  _setTestClient(client, true); _setTestServiceClient(client);
});
afterEach(() => { Object.assign(leaveEffects, originals); _setTestClient(null as never, false); _setTestServiceClient(null); });

async function ask(method: "GET" | "POST", { who = "ben", key = "k1", trip = TRIP } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, info() {}, warn() {} }; next(); });
  app.use("/api/trips/:tripId/leave", tripLeave);
  app.use(globalErrorHandler);
  const server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/trips/${trip}/leave`, { method, headers: { authorization: `Bearer ${who}`, "idempotency-key": key } });
    return { status: res.status, body: await res.json() as any, headers: res.headers };
  } finally { server.close(); }
}
const NOTHING = { member: false, canLeave: false };
const commands = () => sent.filter((s) => s.fn === "trip_kernel_execute").map((s) => s.args.p_command);

describe("GET: whether this person is on the trip and may leave it", () => {
  it("a member may, when the database can do it", async () => {
    const r = await ask("GET");
    assert.deepEqual([r.status, r.body], [200, { member: true, canLeave: true }]);
    assert.equal(r.headers.get("cache-control"), "private, no-store");
    assert.equal(members[0]!.status, "accepted", "asking changes nothing");
  });
  for (const [what, change, expected] of [
    ["the database cannot do it yet", () => { rpc = () => NO_FUNCTION; }, { member: true, canLeave: false }],
    ["the trip ended", () => { trips[0]!.end_date = "2020-01-01"; }, { member: true, canLeave: false }],
    ["the trip was cancelled", () => { trips[0]!.status = "cancelled"; }, { member: true, canLeave: false }],
    ["the place is kept only as a record", () => { members[0]!.permissions = { access: "retained_record_only" }; }, { member: true, canLeave: false }],
    ["the person organizes it", () => { trips[0]!.owner_id = BEN; }, { member: true, canLeave: false }],
    ["the person was only invited", () => { members[0]!.role = "invited"; }, NOTHING],
    ["the person left", () => { members[0]!.status = "left"; }, NOTHING],
    ["the person was removed", () => { members[0]!.status = "removed"; }, NOTHING],
    ["the person was never on it", () => { members = []; }, NOTHING],
    ["there is no such trip", () => { trips = []; }, NOTHING],
  ] as const) it(`${what}: ${JSON.stringify(expected)}`, async () => {
    change();
    assert.deepEqual((await ask("GET")).body, expected);
  });
  it("a database that does not answer is 503, not \"leaving is not possible\"", async () => {
    rpc = () => ({ data: null, error: { code: "57014", message: "timeout" } });
    assert.equal((await ask("GET")).status, 503);
    rpc = () => { throw new Error("socket closed"); };
    assert.equal((await ask("GET")).status, 503);
  });
  for (const table of ["trips", "trip_members"]) it(`an unreadable ${table} is 503, not "not on this trip"`, async () => {
    failing.add(table);
    assert.equal((await ask("GET")).status, 503);
  });
  it("needs a signed-in person and a real id", async () => {
    assert.equal((await ask("GET", { who: "nobody" })).status, 401);
    assert.equal((await ask("GET", { trip: "x" })).status, 400);
  });
});

describe("POST: the departure", () => {
  for (const on of [true, false]) it(`kernel ${on ? "on" : "off"}: leaves once, withdraws the rest, tells the payer and the organizer`, async () => {
    kernelOn = on;
    const r = await ask("POST");
    assert.deepEqual([r.status, r.body], [200, { status: "left", tripId: TRIP }]);
    assert.deepEqual(did, ["withdraw true", "payment", `organizer ${JOINED}`]);
    assert.equal(r.headers.get("x-trail-payment"), "pending");
    assert.equal(sent.length, 1);
    if (on) {
      const { type, actor_user_id, payload } = commands()[0];
      assert.deepEqual({ type, actor_user_id, payload }, { type: "LEAVE_TRIP", actor_user_id: BEN, payload: { created_at: JOINED } }, "microseconds are kept");
    } else assert.deepEqual(sent[0], { fn: "trip_apply_departure", args: { p_trip: TRIP, p_person: BEN, p_joined: JOINED } });
  });

  it("asked again soon: withdrawn again, and an organizer the first request did not reach is told", async () => {
    Object.assign(members[0]!, { status: "left", updated_at: new Date(Date.now() - 60_000).toISOString() });
    const r = await ask("POST");
    assert.deepEqual([r.status, r.body], [200, { status: "left", tripId: TRIP, idempotent: true }]);
    assert.deepEqual([did, sent], [["withdraw true again", "payment", `organizer ${JOINED}`], []]);
  });

  it("asked again days later, or with no known time: nobody is told, because the notice can no longer be compared", async () => {
    for (const updated_at of [new Date(Date.now() - 24 * 3_600_000).toISOString(), null]) {
      did = []; Object.assign(members[0]!, { status: "left", updated_at });
      assert.equal((await ask("POST")).status, 200);
      assert.deepEqual(did, ["withdraw true again", "payment"]);
    }
  });

  it("a late request after a declined return invitation tells the organizer of no departure: the invitation was never joined", async () => {
    // 4328 closes the invitation as `left`, with the time of the invitation as created_at and joined_at empty.
    Object.assign(members[0]!, { status: "left", created_at: "2026-11-01T10:00:00+00:00", updated_at: new Date().toISOString(), joined_at: null });
    assert.equal((await ask("POST")).status, 200);
    assert.deepEqual(did, ["withdraw true again", "payment"]);
    did = []; members[0]!.joined_at = JOINED;
    await ask("POST");
    assert.deepEqual(did, ["withdraw true again", "payment", "organizer 2026-11-01T10:00:00+00:00"], "a departure always has it");
  });

  it("somebody who left cannot repeat it without limit", async () => {
    members[0]!.status = "left";
    for (let i = 0; i < 10; i++) assert.equal((await ask("POST")).status, 200);
    did = [];
    const r = await ask("POST");
    assert.deepEqual([r.status, r.body.error, did], [429, "rate_limited", []]);
  });

  it("the kernel key is the same for a retry and different after a return, for another person's key and for another key", async () => {
    await ask("POST"); members[0]!.status = "accepted";
    await ask("POST"); members[0]!.status = "accepted";
    await ask("POST", { key: "k2" }); Object.assign(members[0]!, { status: "accepted", created_at: "2026-11-01T10:00:00.5+00:00" });
    await ask("POST");
    const [a, b, c, d] = commands().map((x) => x.idempotency_key);
    assert.equal(a, b);
    assert.equal(new Set([a, c, d]).size, 3);
    assert.ok(!a.includes("k1"), "a key another command used cannot match it");
  });

  it("a duplicate answer for a place that still stands is not a departure", async () => {
    rpc = () => ({ data: { ok: true, duplicate: true, version: 8, event_id: "e", contract_version: 2 }, error: null });
    const r = await ask("POST");
    assert.deepEqual([r.status, r.body.error, did], [409, "membership_changed", []]);
  });

  for (const [what, change, status, error] of [
    ["the organizer", () => { trips[0]!.owner_id = BEN; }, 409, "organizer_must_stay"],
    ["an invited person", () => { members[0]!.role = "invited"; }, 409, "invitation_pending"],
    ["a trip that ended", () => { trips[0]!.end_date = "2020-01-01"; }, 409, "trip_ended"],
    ["a removed person", () => { members[0]!.status = "removed"; }, 404, "not_found"],
    ["somebody never on it", () => { members = []; }, 404, "not_found"],
    ["no such trip", () => { trips = []; }, 404, "not_found"],
    ["an unreadable place", () => { failing.add("trip_members"); }, 503, "degraded_unavailable"],
  ] as const) it(`${what}: ${status} ${error}, and the database is not asked`, async () => {
    change();
    const r = await ask("POST");
    assert.deepEqual([r.status, r.body.error, sent, did], [status, error, [], []]);
  });

  for (const [reason, status, error] of [
    ["TRIP_PARTICIPANT_IS_OWNER", 409, "organizer_must_stay"], ["TRIP_LIFECYCLE_ENDED", 409, "trip_ended"],
    ["TRIP_PARTICIPANT_CHANGED", 409, "membership_changed"], ["TRIP_PARTICIPANT_NOT_FOUND", 409, "membership_changed"],
    ["TRIP_AUTH_NOT_CREW", 409, "membership_changed"], ["TRIP_COMMAND_UNKNOWN_TYPE", 503, "degraded_unavailable"],
    ["TRIP_SOMETHING_NEW", 503, "degraded_unavailable"],
  ] as const) it(`the kernel's ${reason} is ${status} ${error}, with nothing withdrawn`, async () => {
    rpc = kernelSays(reason);
    const r = await ask("POST");
    assert.deepEqual([r.status, r.body.error, did], [status, error, []]);
  });

  for (const code of ["SCHEMA_MISSING", "SCHEMA_UNKNOWN", "PGRST202", "42883", "42P01", "42703", "42501"]) it(`without the kernel, ${code} says that leaving is not available`, async () => {
    kernelOn = false; rpc = () => ({ data: null, error: { code, message: "x" } });
    const r = await ask("POST");
    assert.deepEqual([r.status, did], [503, []]);
    assert.match(r.body.message, /isn't available right now\. Nothing was changed/);
  });

  it("an unreachable kernel: the row decides whether it happened", async () => {
    rpc = (fn, args) => { if (fn === "trip_kernel_execute") return { data: null, error: { code: "57014", message: "lost" } }; return installed(fn, args); };
    const open = await ask("POST");
    assert.deepEqual([open.status, did], [503, []]);
    assert.match(open.body.message, /couldn't confirm that you left/);
    rpc = (fn, args) => { if (fn === "trip_kernel_execute") { members[0]!.status = "left"; return { data: null, error: { code: "57014" } }; } return installed(fn, args); };
    const saved = await ask("POST");
    assert.deepEqual([saved.status, saved.body], [200, { status: "left", tripId: TRIP }]);
    assert.deepEqual(did, ["withdraw true", "payment", `organizer ${JOINED}`], "this request ended the place, so the organizer hears of it");
  });

  it("a departure that was saved is never answered with \"nothing was changed\" when the connection stays down", async () => {
    rpc = (fn) => { if (fn === "trip_kernel_execute") members[0]!.status = "left"; return { data: null, error: { code: "08006", message: "down" } }; };
    const saved = await ask("POST");
    assert.deepEqual([saved.status, did[0]], [200, "withdraw true"]);
    members[0]!.status = "accepted"; did = [];
    rpc = (fn) => { if (fn === "trip_kernel_execute") { members[0]!.status = "left"; failing.add("trip_members"); } return { data: null, error: { code: "08006", message: "down" } }; };
    const unknown = await ask("POST");
    assert.equal(unknown.status, 503);
    assert.match(unknown.body.message, /couldn't confirm that you left/);
  });

  it("a kernel that fails where the function is missing says that leaving is not available", async () => {
    rpc = (fn) => fn === "trip_kernel_execute" ? { data: null, error: { code: "57014", message: "lost" } } : NO_FUNCTION;
    const r = await ask("POST");
    assert.deepEqual([r.status, did], [503, []]);
    assert.match(r.body.message, /isn't available right now\. Nothing was changed/);
  });

  it("an organizer who cannot be told does not undo the departure", async () => {
    leaveEffects.tellOrganizer = async () => { throw new Error("push is down"); };
    assert.equal((await ask("POST")).status, 200);
  });
});

describe("the organizer's notice, stored by the real notification service", () => {
  const CAM = "cccccccc-0000-4000-8000-000000000003";
  /** The trip now, and each person's place on it: what the notice asks before every attempt. */
  let trip: Row, seats: Record<string, Row>;
  let blocks: Row[] = [], named: string[] = []; // `named`: who shows their name
  let stored: Row[], pushed: Row[], down: (path: string, method: string) => boolean;
  /** A ledger that applies the filters the duplicate rules send. The guarded insert is not installed here. */
  const ledger = (queue?: (name: string, args: Row) => unknown, lostInsert?: (args: Row) => void) => createClient("http://supabase.test", "key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (async (input: any, init: any = {}) => {
    const url = new URL(String(input?.url ?? input)), one = /vnd\.pgrst\.object/.test(new Headers(init.headers).get("accept") ?? "");
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (down(url.pathname, init.method ?? "GET")) return json(500, { code: "57P01", message: "terminating connection" });
    if (queue && /\/rpc\/(claim|finish)_trip_departure_notice$/.test(url.pathname)) {
      return json(200, queue(url.pathname.split("/").pop()!, JSON.parse(String(init.body))));
    }
    if (lostInsert && url.pathname.endsWith("/rpc/notification_insert_unless_duplicate")) {
      lostInsert(JSON.parse(String(init.body)));
      return json(500, { code: "57P01", message: "lost reply" });
    }
    if (url.pathname.includes("/rpc/")) return json(404, { code: "PGRST202", message: "Could not find the function" });
    if (url.pathname.endsWith("/profiles")) {
      const id = url.searchParams.get("id")?.slice(3), row = { id, handle: id === BEN ? "ben" : "cam", display_name: id && named.includes(id) ? "Ben Reis" : null, expo_push_token: id === ANA ? "ExponentPushToken[ana]" : null };
      return json(200, one ? row : [row]);
    }
    if (url.pathname.endsWith("/trips")) return json(200, one ? trip : [trip]);
    if (url.pathname.endsWith("/trip_members")) { const row = seats[url.searchParams.get("user_id")!.slice(3)]; return json(200, one ? row ?? null : row ? [row] : []); }
    if (url.pathname.endsWith("/feature_flags")) { const on = { flag: "push_notifications_enabled", enabled: true }; return json(200, one ? on : [on]); }
    if (url.pathname.endsWith("/blocks")) return json(200, blocks);
    if (url.pathname.endsWith("/profile_privacy_settings")) return json(200, named.map((user_id) => ({ user_id, show_real_name: true })));
    if (!url.pathname.endsWith("/notifications")) return json(200, one ? null : []);
    if (init.method === "POST") {
      const row = { ...JSON.parse(String(init.body)), id: `n${stored.length}`, created_at: new Date().toISOString() };
      stored.push(row); return json(201, one ? row : [row]);
    }
    const value = (r: Row, column: string) => column.split("->>").reduce<any>((at, key) => at?.[key], r);
    return json(200, stored.filter((r) => [...url.searchParams].every(([column, test]) => {
      const [, op, want] = /^(eq|gt)\.(.*)$/.exec(test) ?? [];
      return !op || (op === "eq" ? String(value(r, column)) === want : String(value(r, column)) > want!);
    })));
  }) as typeof fetch } });
  beforeEach(() => {
    trip = { owner_id: ANA, status: "planning", end_date: null, timezone: "UTC", title: "Porto" };
    seats = Object.fromEntries([BEN, CAM].map((who) => [who, { role: "member", status: "left", permissions: {}, created_at: JOINED, updated_at: JOINED, joined_at: JOINED }]));
    blocks = []; named = []; stored = []; pushed = []; down = () => false; leaveEffects.retryAfterMs = [1, 1]; _resetTripPushBudget();
    _setTestFetch((async (_url: string, init: any) => { pushed.push(...[JSON.parse(init.body)].flat()); return { ok: true, status: 200, json: async () => ({ data: [{ status: "ok", id: "t" }] }) }; }) as never);
  });
  afterEach(() => { _setTestFetch(null as never); });

  it("keeps one queued dispatch across an interrupted insert reply and a second departure claim", async () => {
    const previous = process.env.TRIP_DEPARTURE_NOTICE_WORKER;
    process.env.TRIP_DEPARTURE_NOTICE_WORKER = "1";
    try {
      const dispatches: string[] = [], finished: string[] = [];
      let attempts = 0;
      const sc = ledger((name, args) => {
        if (name === "claim_trip_departure_notice") {
          return { trip: TRIP, person: BEN, membership: JOINED, lease: String(++attempts) };
        }
        finished.push(args.p_lease);
        return true;
      }, args => {
        const row = { ...args.p_row, id: "n0", created_at: new Date().toISOString() };
        stored.push(row);
        if (args.p_dispatch) dispatches.push(row.id);
      });
      const deliver = () => originals.tellOrganizer(sc, TRIP, BEN, JOINED);
      await assert.rejects(deliver());
      assert.deepEqual(dispatches, ["n0"]);
      await deliver();
      assert.deepEqual(finished, ["2"]);
      assert.equal(stored.length, 1);
      assert.deepEqual(dispatches, ["n0"]);
      assert.deepEqual(pushed, [], "the dispatch queue owns delivery");
    } finally {
      if (previous === undefined) delete process.env.TRIP_DEPARTURE_NOTICE_WORKER;
      else process.env.TRIP_DEPARTURE_NOTICE_WORKER = previous;
    }
  });

  it("durable receipt survives an interrupted acknowledgement and suppresses a later stale membership", async () => {
    const previous = process.env.TRIP_DEPARTURE_NOTICE_WORKER;
    process.env.TRIP_DEPARTURE_NOTICE_WORKER = "1";
    try {
      const finished: string[] = [];
      let attempts = 0;
      const sc = ledger((name, args) => {
        if (name === "claim_trip_departure_notice") {
          assert.deepEqual(args, { p_trip: TRIP, p_person: BEN, p_membership: JOINED });
          return { trip: TRIP, person: BEN, membership: JOINED.replace("+00:00", "Z"), lease: String(++attempts) };
        }
        finished.push(args.p_lease);
        return attempts !== 1;
      });
      const deliver = () => originals.tellOrganizer(sc, TRIP, BEN, JOINED);
      await assert.rejects(deliver(), /lease changed/);
      assert.deepEqual([stored.length, pushed.length], [1, 1]);
      await deliver();
      assert.deepEqual([stored.length, pushed.length], [1, 1]);
      seats[BEN]!.created_at = JOINED.replace("123456", "123457");
      stored = [];
      await deliver();
      assert.deepEqual([stored.length, pushed.length, finished], [0, 1, ["1", "2", "3"]]);
    } finally {
      if (previous === undefined) delete process.env.TRIP_DEPARTURE_NOTICE_WORKER;
      else process.env.TRIP_DEPARTURE_NOTICE_WORKER = previous;
    }
  });

  it("each departure is told once: two travelers in the same minute, and one who came back and left again", async () => {
    const sc = ledger() as never, tell = (who: string, joined = JOINED) => { seats[who]!.created_at = joined; return originals.tellOrganizer(sc, TRIP, who, joined); };
    await tell(BEN); await tell(CAM); await tell(BEN); await tell(BEN, "2026-11-01T10:00:00+00:00");
    assert.deepEqual(stored.map((r) => r.source_id), [`${TRIP}:${BEN}:${Date.parse(JOINED)}`, `${TRIP}:${CAM}:${Date.parse(JOINED)}`, `${TRIP}:${BEN}:${Date.parse("2026-11-01T10:00:00+00:00")}`]);
    assert.deepEqual([...new Set(stored.map((r) => [r.user_id, r.event_type, r.source_type].join()))], [`${ANA},trip.member_left,trip_departure`]);
    assert.deepEqual(pushed.map((p) => [p.to, p.data.actionUrl]), stored.map(() => ["ExponentPushToken[ana]", `/trip/${TRIP}`]), "each one reaches the organizer's phone and opens the trip");
  });

  for (const [way, row] of [["the organizer blocked them", { blocker_id: ANA, blocked_id: BEN }], ["they blocked the organizer", { blocker_id: BEN, blocked_id: ANA }]] as const) {
    it(`across a block (${way}) the organizer hears that someone left, not who; the next traveler is named`, async () => {
      blocks = [row];
      for (const who of [BEN, CAM]) await originals.tellOrganizer(ledger() as never, TRIP, who, JOINED);
      assert.deepEqual(pushed.map((p) => p.body), ["Someone left your trip.", "@cam left your trip."]);
      assert.doesNotMatch(JSON.stringify([stored[0], pushed[0]]), /@ben/);
      assert.match(JSON.stringify(stored[1]), /@cam/);
    });
    it(`nor is somebody who shows their name to everybody named then (${way})`, async () => {
      named = [BEN];
      for (const rows of [[], [row]]) { blocks = rows; stored = []; await originals.tellOrganizer(ledger() as never, TRIP, BEN, JOINED); }
      assert.deepEqual(pushed.map((p) => p.body), ["Ben Reis left your trip.", "Someone left your trip."]);
      assert.doesNotMatch(JSON.stringify([stored, pushed[1]]), /Ben Reis|@ben/);
    });
  }

  it("while blocks cannot be read the organizer is told without a name", async () => {
    down = (path) => path.endsWith("/blocks");
    await originals.tellOrganizer(ledger() as never, TRIP, CAM, JOINED);
    assert.deepEqual(pushed.map((p) => p.body), ["Someone left your trip."]);
  });

  const tellBen = () => originals.tellOrganizer(ledger() as never, TRIP, BEN, JOINED);
  const errors = (t: any) => { const said: any[][] = []; t.mock.method(logger as any, "error", (...a: any[]) => { said.push(a); }); return () => said.filter(([, text]) => /the organizer was not told/.test(text)).map(([about]) => [about.tripId, about.userId, about.reason, about.err]); };

  for (const [what, breaks] of [
    ["the notice cannot be stored", (path: string, method: string) => path.endsWith("/notifications") && method === "POST"],
    ["the earlier notices cannot be read", (path: string, method: string) => path.endsWith("/notifications") && method === "GET"],
    ["the traveler's name cannot be read", (path: string) => path.endsWith("/profiles")],
    ["nothing answers", () => true],
  ] as [string, (path: string, method: string) => boolean][]) it(`${what}: it is tried again until the organizer has one notice and one push`, async (t) => {
    const failed = errors(t);
    down = breaks;
    leaveEffects.retryAfterMs = [1, 30, 30];
    const telling = tellBen();
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual([stored, pushed], [[], []]);
    down = () => false;
    await telling;
    assert.deepEqual([stored.length, `${stored[0]!.title} ${stored[0]!.body}`.includes("@ben"), pushed.length, failed()], [1, true, 1, []]);
  });

  /** The first try fails, then `change` happens, then notices can be stored again. */
  async function meanwhile(change: () => void) {
    leaveEffects.retryAfterMs = [30, 30];
    down = (path, method) => path.endsWith("/notifications") && method === "POST";
    const telling = tellBen();
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(stored, []);
    change(); down = () => false;
    await telling;
  }
  it("a trip handed over during the waits: the organizer it has now is told, and the former one is not", async () => {
    await meanwhile(() => { trip.owner_id = CAM; });
    assert.deepEqual([stored.map((r) => r.user_id), pushed], [[CAM], []]);
  });
  for (const [what, change] of [
    ["was invited back", () => { Object.assign(seats[BEN]!, { status: "invited", role: "invited", created_at: "2026-11-01T10:00:00+00:00" }); }],
    ["is on the trip again", () => { Object.assign(seats[BEN]!, { status: "accepted", created_at: "2026-11-01T10:00:00+00:00" }); }],
    ["left a second time", () => { seats[BEN]!.created_at = "2026-11-01T10:00:00+00:00"; }],
    ["has no place left to speak of", () => { delete seats[BEN]; }],
  ] as const) it(`somebody who ${what} during the waits is not reported for the earlier departure`, async (t) => {
    const failed = errors(t);
    await meanwhile(change);
    assert.deepEqual([stored, pushed, failed()], [[], [], []]);
  });
  it("a place that cannot be read before a try is a failed try, not a reason to stop", async (t) => {
    const failed = errors(t);
    for (const table of ["/trips", "/trip_members"]) {
      stored = []; let tries = 0;
      down = (path) => path.endsWith(table) && ++tries < 3;
      await tellBen();
      assert.deepEqual([tries, stored.map((r) => r.user_id), failed()], [3, [ANA], []], table);
    }
  });
  it("the first failure is written down at once, and only the first: a restart loses the rest", async (t) => {
    const said: any[][] = [];
    t.mock.method(logger as any, "warn", (...a: any[]) => { if (/not told yet, and will not be if the server stops/.test(a[1])) said.push(a); });
    leaveEffects.retryAfterMs = [30, 1];
    down = (path, method) => path.endsWith("/notifications") && method === "POST";
    const telling = tellBen();
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(said.map(([about]) => [about.tripId, about.userId, about.reason, about.err]), [[TRIP, BEN, "insert_failed", undefined]], "before the first wait ends, with the reason where the logger keeps it");
    await telling;
    assert.equal(said.length, 1);
    down = () => false;
    await tellBen();
    assert.deepEqual([said.length, stored.length], [1, 1], "a notice stored at the first try leaves no such line");
  });

  it("gives up after the last try, and names the trip", async (t) => {
    const failed = errors(t);
    let tries = 0;
    down = (path, method) => path.endsWith("/notifications") && method === "POST" && ++tries > 0;
    await tellBen();
    assert.equal(tries, 3);
    assert.deepEqual([stored, pushed, failed()], [[], [], [[TRIP, BEN, "insert_failed", undefined]]]);
  });

  it("the log says why: words as the reason, a database error as the error whose code the logger keeps", async (t) => {
    const failed = errors(t);
    down = (path) => path.endsWith("/trips");
    await tellBen();
    down = (path) => path.endsWith("/profiles");
    await tellBen();
    const [place, name] = failed();
    assert.deepEqual(place, [TRIP, BEN, "the place could not be read", undefined]);
    assert.deepEqual([name![2], name![3]?.code], [undefined, "57P01"]);
  });

  it("two requests for one departure do not tell it twice while the first still tries", async () => {
    await Promise.all([tellBen(), tellBen()]);
    assert.deepEqual([stored.length, pushed.length], [1, 1]);
  });

  it("the waits end while a stored notice is still recognized", () => {
    assert.ok(originals.retryAfterMs.length > 0 && originals.retryAfterMs.reduce((a, b) => a + b, 0) < 60 * 60_000);
  });

  it("the notice still belongs to its trip for the audience and digest rules", () => {
    assert.equal(noticeTripId("trip_departure", `${TRIP}:${BEN}:1`), TRIP);
    assert.deepEqual([noticeTripId("trips", TRIP), noticeTripId("trips", null), noticeTripId("trip_departure", ""), noticeTripId("post", "x")], [TRIP, null, null, undefined]);
  });
});

describe("what the server withdraws after a departure, by the real services", () => {
  const CAM = "cccccccc-0000-4000-8000-000000000003", OTHER = "22222222-0000-4000-8000-000000000001", soon = new Date(Date.now() + 1_800_000).toISOString();
  type Broken = (table: string, method: string, payload: any) => boolean;
  /** Each part still open, as if the transaction had ended only the membership. `leaver` is new each time: Compass remembers per person. */
  async function world(broken: Broken = () => false) {
    const leaver = randomUUID();
    const share = (id: string, trip: string, user: string, allowed: string[] | null) => ({ id, trip_id: trip, user_id: user, status: "active", allowed_member_ids: allowed, expires_at: soon });
    const db: any = makeClient({
      feature_flags: [{ flag: "trip_kernel_enabled", enabled: false }],
      trips: [{ id: TRIP, owner_id: ANA, status: "planning", end_date: "2999-01-01", timezone: "UTC", title: "Porto" }],
      trip_members: [[ANA, "owner"], [leaver, "member"], [CAM, "member"]].map(([user_id, role]) => ({ trip_id: TRIP, user_id, role, status: "accepted", permissions: {}, created_at: JOINED })),
      message_threads: [{ id: "chat", trip_id: TRIP, thread_type: "trip", title: "Porto" }],
      message_thread_members: [[ANA, "admin"], [leaver, "member"], [CAM, "member"]].map(([user_id, role]) => ({ thread_id: "chat", user_id, role, joined_at: JOINED, left_at: null })),
      trip_crew_location_sessions: [share("own", TRIP, leaver, [CAM]), share("cam", TRIP, CAM, [ANA, leaver]), share("other", OTHER, CAM, [leaver])],
      trip_private_anchor_shares: [["to", leaver, CAM, TRIP], ["by", CAM, leaver, TRIP], ["none", CAM, ANA, TRIP], ["elsewhere", leaver, CAM, OTHER]].map(([id, member_id, owner_id, trip_id]) => ({ id, member_id, owner_id, trip_id })),
      call_sessions: [{ id: "call", call_type: "group_voice", context_type: "trip_crew", context_id: TRIP, room_name: "room", status: "active", started_at: JOINED }],
      call_participants: [leaver, CAM].map((user_id) => ({ call_id: "call", user_id, role: "member", status: "joined", join_id: "j" })),
      compass_feed_cache: [],
    });
    const { from } = db;
    db.from = (table: string) => {
      const q = from(table);
      return new Proxy(q, { get: (_t, method: string) => ["select", "insert", "update", "delete", "upsert"].includes(method) && broken(table, method, null) ? () => refusing
        : method === "update" ? (payload: any) => broken(table, "update to", payload) ? refusing : q.update(payload) : q[method] });
    };
    const refusing: any = new Proxy({}, { get: (_t, key) => {
      const answer = { data: null, error: { code: "08006", message: "down" }, count: null };
      return key === "then" ? (ok: any) => Promise.resolve(answer).then(ok) : key === "maybeSingle" || key === "single" ? async () => answer : () => refusing;
    } });
    const row = () => db._store.trip_members.find((m: Row) => m.user_id === leaver);
    db.rpc = async (fn: string, args: any) => {
      if (fn === "end_empty_group_call") return { data: false, error: null };
      if (fn !== "trip_apply_departure" || args.p_trip !== TRIP) return NO_FUNCTION;
      row().status = "left";
      return { data: { ok: true, duplicate: false }, error: null };
    };
    presenceFusion.clear();
    const now = Date.now(), at = new Date(now - 60_000).toISOString();
    const raw: any = { userId: leaver, name: "Ben", handle: "ben", avatarUrl: null, prefs: { defaultVisibility: "neighborhood", ghostModeEnabled: false, shareArrivalStatus: true, shareSafeReturnStatus: false },
      locationState: { city: "Porto", district: "Baixa", country: "PT", updatedAt: at, lastKnownAt: at, source: "gps", accuracyMeters: 20, lat: 41.1, lng: -8.6 },
      hotelBlurEnabled: false, checkInStatus: null, hasSafeReturnActive: false, liveShare: { id: "own", visibilityLevel: "nearby", expiresAt: soon } };
    admitCrewPresence(buildCrewCard(raw, now), raw, now, TRIP);
    assert.equal(presenceFusion.size, 1);
    await setCachedFeed(null, leaver, captureCacheBuild(leaver), "feed", "feed", { plans: ["Porto"] });
    assert.ok(await getCachedFeed(null, leaver, "feed", "feed"));
    const t = db._store, find = (table: string, key: string, value: string) => t[table].find((r: Row) => r[key] === value);
    /** Which parts are withdrawn. */
    const ended = async () => ({
      chat: find("message_thread_members", "user_id", leaver).left_at !== null,
      own_location: presenceFusion.size === 0 && find("trip_crew_location_sessions", "id", "own").status === "stopped",
      crew_locations: !find("trip_crew_location_sessions", "id", "cam").allowed_member_ids.includes(leaver),
      private_places: !t.trip_private_anchor_shares.some((r: Row) => r.id === "to" || r.id === "by"),
      call: find("call_participants", "user_id", leaver).status === "left",
      suggestions: (await getCachedFeed(null, leaver, "feed", "feed")) === null,
    });
    /** What belongs to somebody else or to another trip. */
    const others = () => [find("message_thread_members", "user_id", CAM).left_at, find("trip_crew_location_sessions", "id", "cam").status, find("trip_crew_location_sessions", "id", "cam").allowed_member_ids.includes(ANA),
      find("trip_crew_location_sessions", "id", "other").allowed_member_ids, t.trip_private_anchor_shares.map((r: Row) => r.id).filter((id: string) => id === "none" || id === "elsewhere"), find("call_participants", "user_id", CAM).status];
    const untouched = [null, "active", true, [leaver], ["none", "elsewhere"], "joined"];
    return { db, leaver, row, ended, others, untouched };
  }
  type World = Awaited<ReturnType<typeof world>>;
  const ALL = { chat: true, own_location: true, crew_locations: true, private_places: true, call: true, suggestions: true };
  async function leaves(w: World, t: any) {
    const said: string[] = [];
    t.mock.method(logger as any, "error", (about: any, text: string) => { if (/this part was not withdrawn/.test(text)) said.push(about.part); });
    t.mock.method(console, "error", () => {});
    leaveEffects.withdraw = originals.withdraw;
    w.db.auth = { getUser: async () => ({ data: { user: { id: w.leaver } }, error: null }) };
    _setTestClient(w.db, true); _setTestServiceClient(w.db);
    const r = await ask("POST");
    return { status: r.status, body: r.body, failed: said.sort() };
  }

  it("ends every part, tells the open chats once, and touches nobody else", async (t) => {
    const w = await world(), heard: string[] = [], stop = [CAM, w.leaver].map((who) => subscribe(who, (e: any) => { if (e.type === "member.left") heard.push(`${who === CAM ? "crew" : "leaver"} ${e.payload.userId === w.leaver}`); }));
    try {
      assert.deepEqual(await leaves(w, t), { status: 200, body: { status: "left", tripId: TRIP }, failed: [] });
      assert.deepEqual(await w.ended(), ALL);
      assert.deepEqual(w.others(), w.untouched);
      // The person's own devices hear it too: they keep a copy of the chat for offline reading, and it goes with the seat.
      assert.deepEqual(heard.sort(), ["crew true", "leaver true"]);
      assert.deepEqual(await leaves(w, t), { status: 200, body: { status: "left", tripId: TRIP, idempotent: true }, failed: [] }, "repeating it is safe");
      assert.deepEqual([await w.ended(), w.others(), heard], [ALL, w.untouched, ["crew true", "leaver true"]]);
    } finally { stop.forEach((end) => end()); }
  });

  for (const [part, broken, logged = [part]] of [
    ["chat", (table) => table === "message_threads"],
    ["own_location", (table, method, payload) => table === "trip_crew_location_sessions" && method === "update to" && payload.status === "stopped"],
    ["crew_locations", (table, method) => table === "trip_crew_location_sessions" && method === "select"],
    ["private_places", (table) => table === "trip_private_anchor_shares"],
    ["call", (table) => table === "call_sessions"],
    // Nothing is logged here: the person is shown no stored suggestions until a later try succeeds.
    ["suggestions", (table) => table === "compass_feed_cache", []],
  ] as [keyof typeof ALL, Broken, string[]?][]) it(`${part} fails alone: the rest is withdrawn, and the person has left`, async (t) => {
    const w = await world(broken);
    assert.deepEqual(await leaves(w, t), { status: 200, body: { status: "left", tripId: TRIP }, failed: logged });
    assert.equal(w.row().status, "left");
    assert.deepEqual(await w.ended(), { ...ALL, [part]: part === "suggestions" });
    assert.deepEqual(w.others(), w.untouched);
    if (part === "own_location") assert.equal(presenceFusion.size, 0, "the position in memory is gone all the same");
  });
});
