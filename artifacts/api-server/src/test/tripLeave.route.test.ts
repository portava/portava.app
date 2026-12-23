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
  kernelOn = true; failing = new Set(); sent = []; did = []; rpc = installed;
  leaveEffects.withdraw = async (_sc, trip, user) => { did.push(`withdraw ${trip === TRIP && user === BEN}`); };
  leaveEffects.tellOwnDeparture = async (res) => { did.push("payment"); res.setHeader("X-Trail-Payment", "pending"); };
  leaveEffects.tellOrganizer = async (_sc, _trip, _id, _user, joined) => { did.push(`organizer ${joined}`); };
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

  it("asked again after a lost answer: still left, withdrawn again, and the organizer is not told twice", async () => {
    members[0]!.status = "left";
    const r = await ask("POST");
    assert.deepEqual([r.status, r.body], [200, { status: "left", tripId: TRIP, idempotent: true }]);
    assert.deepEqual([did, sent], [["withdraw true", "payment"], []]);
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

  for (const code of ["PGRST202", "42883", "42P01", "42703", "42501"]) it(`without the kernel, ${code} says that leaving is not available`, async () => {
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
    assert.deepEqual([saved.status, saved.body.idempotent], [200, true]);
    assert.equal(did[0], "withdraw true");
  });

  it("an organizer who cannot be told does not undo the departure", async () => {
    leaveEffects.tellOrganizer = async () => { throw new Error("push is down"); };
    assert.equal((await ask("POST")).status, 200);
  });
});
