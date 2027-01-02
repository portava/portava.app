/**
 * Events admission after a host or attendee loses permission — route regressions.
 *
 * Run: env -i PATH="$PATH" HOME=$TMPDIR TMPDIR=$TMPDIR TZ=UTC \
 *      SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/eventAdmissionAuthority.test.ts
 * The route cases listen on 127.0.0.1 (run with loopback allowed).
 *
 * WHAT THIS IS AND IS NOT. Each case reproduces, through the real events router and the
 * schema-strict double (writes applied to the seed), the ROUTE half of a defect first
 * reproduced against real PostgreSQL 17 + PostgREST with two mounted API workers, barrier
 * holds and lock evidence (events-admission lab, fixtures/expected-v1.json + addendum 1;
 * the schedule each case mirrors is named in its title). A stale read is modelled here by
 * a statement override. Migrations 4356–4358 and the PostgreSQL worker
 * schedules exercise commit-time decisions on the database itself.
 */
import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { _setTestFetch } from "../lib/push.js";
import { logger } from "../lib/logger.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { runSweep, _resetStatus } from "../lib/eventWaitlistSweeper.js";
import { PushRetryQueue, _setTestNow } from "../lib/pushRetryQueue.js";
import eventsRouter, { pushOfferWithdrawals as push } from "../routes/events.js";
import { makeSchemaStrictClient, type Seed, type Row } from "./helpers/schemaStrictSupabase.js"; import { liveColumns } from "./helpers/liveColumns.js"; import { invitationRecord } from "./helpers/invitationRecord.js";

// ── people, event, tokens ─────────────────────────────────────────────────────
const HOST   = "f1111111-1111-4111-8111-111111111101";
const COHOST = "f1111111-1111-4111-8111-111111111102";
const A1     = "f1111111-1111-4111-8111-111111111103"; // Going
const W1     = "f1111111-1111-4111-8111-111111111104"; // the person each case is about
const W2     = "f1111111-1111-4111-8111-111111111105"; // queued behind
const EV     = "f2222222-2222-4222-8222-222222222201";
const JR     = "f2222222-2222-4222-8222-222222222202";
const INV    = "f2222222-2222-4222-8222-222222222203";
const TOKENS: Record<string, string> = { host: HOST, cohost: COHOST, w1: W1 };
const FUTURE = "2099-01-01T00:00:00.000Z", STARTS_AT = new Date(Date.now() + 30 * 86_400_000).toISOString(); // the event is still a month away
const PAST   = "2001-01-01T00:00:00.000Z";
const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString();

interface WorldOpts {
  max?: number; state?: string; visibility?: string; goingCount?: number; startsAt?: string;
  going?: string[]; queue?: Array<[string, number, string | null]>;
  joinRequest?: string; invite?: string; attendance?: Row[];
}
function world(o: WorldOpts = {}): Seed {
  const person = (id: string, handle: string) => ({ id, handle, username: handle, name: handle, display_name: handle, role: "user", account_status: "active", created_at: at(0), expo_push_token: `ExponentPushToken[${handle}]`, verified: true, date_of_birth: "1990-01-01" });
  const going = o.going ?? [A1];
  return {
    profiles: [person(HOST, "host"), person(COHOST, "cohost"), person(A1, "a1"), person(W1, "w1"), person(W2, "w2")],
    user_account_states: [], profile_privacy_settings: [], identity_verifications: [], blocks: [], user_friendships: [], user_follows: [],
    compass_user_preferences: [], trust_profiles: [], trust_events: [], notifications: [], admin_access_log: [], moderation_actions: [],
    feature_flags: ["events_enabled", "events_chat_enabled", "push_notifications_enabled", "events_waitlist_enabled"].map((flag) => ({ flag, enabled: true })),
    events: [{
      id: EV, host_id: HOST, title: "Harbour walk", description: null, state: o.state ?? "open", visibility: o.visibility ?? "public", city: "Da Nang", country: "VN",
      location_name: "Han river", location_lat: 16.06, location_lng: 108.22, starts_at: o.startsAt ?? STARTS_AT, ends_at: null, chat_enabled: false, chat_thread_id: null,
      waitlist_enabled: true, max_attendees: o.max ?? 1, going_count: o.goingCount ?? going.length, waitlist_count: (o.queue ?? []).length, avg_rating: null, review_count: 0,
      rsvp_closed: false, verified_only: false, trust_score_min: null, age_min: null, age_max: null, circle_id: null, trip_id: null, attendee_comments_enabled: true,
      show_exact_location: true, price_type: "free", price_url: null, ticket_url: null, featured: false, created_at: at(1), updated_at: at(1),
    }],
    event_roles: [{ event_id: EV, user_id: COHOST, role: "co_host", created_at: at(2) }],
    event_cohosts: [{ id: "f2222222-2222-4222-8222-222222222204", event_id: EV, user_id: COHOST, permissions: { manage_rsvps: true }, added_by: HOST, added_at: at(2) }],
    event_rsvps: going.map((u, i) => ({ event_id: EV, user_id: u, status: "going", created_at: at(3 + i), updated_at: at(3 + i) })),
    event_waitlist: (o.queue ?? []).map(([u, p, offer], i) => ({ event_id: EV, user_id: u, position: p, offer_expires_at: offer, created_at: at(10 + i) })),
    event_join_requests: o.joinRequest ? [{ id: JR, event_id: EV, user_id: W1, status: o.joinRequest, message: null, created_at: at(20) }] : [],
    event_invites: o.invite ? [{ id: INV, event_id: EV, inviter_id: HOST, invitee_id: W1, status: o.invite, created_at: at(21), updated_at: at(21) }] : [],
    event_attendee_states: o.attendance ?? [],
    event_attendees: going.map((u) => ({ event_id: EV, user_id: u })), event_activity_log: o.invite ? [invitationRecord({ id: INV, event_id: EV, inviter_id: HOST, invitee_id: W1 })] : [], event_reports: [],
  };
}

// ── the double (as eventsWaitlistAcceptAndHostSeat.test.ts wraps it) ────────────
type Call = [string, unknown[]];
type Answer = { data: unknown; error: unknown; count?: unknown };
type Override = (calls: Call[]) => Answer | null | undefined;
const isWrite = (calls: Call[]) => calls.some(([m]) => m === "update" || m === "insert" || m === "upsert" || m === "delete");
const has = (calls: Call[], m: string, ...args: unknown[]) => calls.some(([n, a]) => n === m && args.every((x, i) => JSON.stringify(a[i]) === JSON.stringify(x)));
const op = (calls: Call[]) => calls.find(([m]) => ["update", "insert", "upsert", "delete"].includes(m))?.[0] ?? "select";

function install(seed: Seed, o: { overrides?: Record<string, Override>; rpc?: (fn: string, args: unknown) => Answer | Promise<Answer>; unchecked?: string[] } = {}) {
  const strict = makeSchemaStrictClient(seed, { unchecked: o.unchecked });
  const statements: Array<{ table: string; calls: Call[] }> = [];
  const from = (table: string) => {
    const b = strict.from(table);
    const st = { table, calls: [] as Call[] };
    statements.push(st);
    const calls = st.calls;
    for (const m of ["select", "eq", "neq", "in", "is", "not", "gt", "gte", "lt", "lte", "order", "ilike", "like", "update", "upsert", "insert", "delete"]) {
      const orig = b[m];
      b[m] = (...args: unknown[]) => { calls.push([m, args]); return orig(...args); };
    }
    const gt = b.gt; const not = b.not; const lt = b.lt;
    b.gt = (col: string, v: unknown) => { gt(col, v); not(col, "is", null); return b; }; // SQL: NULL > x is not true
    b.lt = (col: string, v: unknown) => { lt(col, v); not(col, "is", null); return b; }; // nor NULL < x
    let lim: number | null = null;
    b.or = () => b; b.range = () => b;
    b.limit = (n: number) => { calls.push(["limit", [n]]); lim = n; return b; };
    const origThen = b.then;
    const runList = () => new Promise<Answer>((res, rej) => origThen(res, rej));
    const exec = async (kind: "list" | "maybe" | "single"): Promise<Answer> => {
      const ov = o.overrides?.[table]?.(calls);
      if (ov) return ov;
      const a = await runList();
      if (Array.isArray(a?.data) && !isWrite(calls) && lim !== null) a.data = (a.data as Row[]).slice(0, lim);
      if (kind === "list" || a.error || a.data === null) return kind === "list" ? a : { data: a.data, error: a.error };
      const rows = a.data as Row[];
      if (kind === "maybe") return rows.length > 1 ? { data: null, error: { code: "PGRST116", message: "multiple rows" } } : { data: rows[0] ?? null, error: null };
      return rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { code: "PGRST116", message: `${rows.length} rows` } };
    };
    b.then = (onF: any, onR: any) => exec("list").then(onF, onR);
    b.maybeSingle = () => exec("maybe");
    b.single = () => exec("single");
    return b;
  };
  const client = {
    from,
    rpc: (fn: string, args: unknown) => { statements.push({ table: `rpc:${fn}`, calls: [["rpc", [args]]] }); return Promise.resolve(o.rpc?.(fn, args) ?? { data: null, error: fn === "leave_event" ? { code: "PGRST202", message: "this double models the store before 4470" } : { message: "no rpc in this double" } }); },
    auth: { getUser: async (token: string) => (TOKENS[token] ? { data: { user: { id: TOKENS[token] } }, error: null } : { data: { user: null }, error: { message: "bad token", status: 401 } }) },
  };
  _setTestClient(client, true);
  _setTestServiceClient(client as any);
  return { seed, strict, statements, client };
}
type Rig = ReturnType<typeof install>;
const ev = (s: Seed) => s.events![0];
const queueRow = (s: Seed, u: string) => (s.event_waitlist ?? []).find((r) => r.event_id === EV && r.user_id === u) ?? null;
const goingIds = (s: Seed) => (s.event_rsvps ?? []).filter((r) => r.event_id === EV && r.status === "going").map((r) => r.user_id);
const firstIndex = (d: Rig, table: string, kind: string) => d.statements.findIndex((s) => s.table === table && op(s.calls) === kind);
/** A read whose answer is the state some other request already changed (the barrier, in the lab). */
const staleOnce = (when: (c: Call[]) => boolean, answer: () => Answer): Override => { let used = false; return (c) => (!used && !isWrite(c) && when(c) ? (used = true, answer()) : null); };

// ── the server ───────────────────────────────────────────────────────────────
let server: http.Server;
let base = "";
const origLogger = { warn: logger.warn, error: logger.error, info: logger.info };
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {}, child() { return req.log; } }; next(); });
  app.use(eventsRouter);
  app.use(globalErrorHandler);
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  _setTestClient(null, false);
  _setTestServiceClient(null);
});
beforeEach(() => {
  _resetRateLimit(); _resetStatus();
  for (const k of ["warn", "error", "info"] as const) (logger as any)[k] = () => {};
  _setTestFetch((async (_u: any, init: any) => new Response(JSON.stringify({ data: (JSON.parse(String(init?.body ?? "[]")) as any[]).map(() => ({ status: "ok", id: "t" })) }), { status: 200, headers: { "content-type": "application/json" } })) as any);
});
afterEach(() => { _setTestFetch(null); Object.assign(logger as any, origLogger); });

async function call(method: string, path: string, token: string, body?: unknown) {
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text();
  let parsed: any; try { parsed = JSON.parse(raw); } catch { parsed = raw; }
  return { status: r.status, body: parsed, raw };
}
const settle = () => new Promise((r) => setTimeout(r, 40));

// ═════════════════════════════════════════════════════════════════════════════
describe("a retry after a lost reply returns what was committed and completes what it skipped", () => {
  it("A6/A11 — waitlist accept retried after the seat was taken answers Going and corrects the stale count", async () => {
    const d = install(world({ state: "waitlist", going: [W1], goingCount: 0 }));
    const r = await call("POST", `/events/${EV}/waitlist/accept`, "w1");
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(r.body, { status: "going", eventId: EV });
    assert.equal(ev(d.seed).going_count, 1);
  });

  it("A10 — /join retried after a lost reply moves the filled event out of 'open' and corrects the count", async () => {
    const d = install(world({ state: "open", going: [W1], goingCount: 0 }));
    const r = await call("POST", `/events/${EV}/join`, "w1", {});
    assert.equal(r.status, 200, r.raw);
    assert.equal(ev(d.seed).going_count, 1);
    assert.equal(ev(d.seed).state, "waitlist");
  });

  it("A9 — /leave retried after the RSVP was removed offers the freed seat to the queue (still 404)", async () => {
    const d = install(world({ state: "waitlist", going: [], goingCount: 1, queue: [[W2, 1, null]] }));
    const r = await call("POST", `/events/${EV}/leave`, "w1", {});
    await settle();
    assert.equal(r.status, 404, r.raw);
    assert.notEqual(queueRow(d.seed, W2)?.offer_expires_at ?? null, null, "the queue head holds an offer for the freed seat");
    assert.equal(ev(d.seed).going_count, 0);
  });

  it("A8 — a duplicate /leave whose read was stale writes no second 'left' entry", async () => {
    const d = install(world({ state: "waitlist", going: [], goingCount: 0, queue: [[W2, 1, FUTURE]] }), { overrides: {
      event_rsvps: staleOnce((c) => has(c, "select", "status") && has(c, "eq", "user_id", W1), () => ({ data: { status: "going" }, error: null })),
    } });
    const r = await call("POST", `/events/${EV}/leave`, "w1", {});
    await settle();
    assert.equal(r.status, 200, r.raw);
    assert.equal(d.strict.writes.filter((w) => w.table === "event_activity_log").length, 0);
  });
});

describe("a decided request or invitation keeps its decision", () => {
  it("A12a — declining an accepted invitation is refused and the acceptance stands", async () => {
    const d = install(world({ invite: "accepted", going: [A1, W1], max: 3 }));
    const r = await call("POST", `/events/${EV}/invites/${INV}/decline`, "w1", {});
    assert.equal(r.status, 400, r.raw);
    assert.equal(d.seed.event_invites![0].status, "accepted");
  });
  it("A12a — a decline that read 'pending' before the acceptance landed answers 409", async () => {
    const d = install(world({ invite: "accepted", going: [A1, W1], max: 3 }), { overrides: {
      event_invites: staleOnce(() => true, () => ({ data: { invitee_id: W1, status: "pending" }, error: null })),
    } });
    const r = await call("POST", `/events/${EV}/invites/${INV}/decline`, "w1", {});
    assert.equal(r.status, 409, r.raw);
    assert.equal(d.seed.event_invites![0].status, "accepted");
  });
  it("A13b — declining an approved join request is refused and the approval stands", async () => {
    const d = install(world({ joinRequest: "approved", visibility: "invite_only", going: [A1, W1], max: 3 }));
    const r = await call("POST", `/events/${EV}/join-requests/${JR}/decline`, "host", {});
    assert.equal(r.status, 400, r.raw);
    assert.equal(d.seed.event_join_requests![0].status, "approved");
  });
  it("A13b — a decline that read 'pending' before the approval landed answers 409", async () => {
    const d = install(world({ joinRequest: "approved", visibility: "invite_only", going: [A1, W1], max: 3 }), { overrides: {
      event_join_requests: staleOnce(() => true, () => ({ data: { user_id: W1, status: "pending" }, error: null })),
    } });
    const r = await call("POST", `/events/${EV}/join-requests/${JR}/decline`, "cohost", {});
    assert.equal(r.status, 409, r.raw);
    assert.equal(d.seed.event_join_requests![0].status, "approved");
  });
  it("A13a — a cancellation that read 'pending' before the approval landed answers 409 and keeps the approval", async () => {
    const d = install(world({ joinRequest: "approved", visibility: "invite_only", going: [A1, W1], max: 3 }), { overrides: {
      event_join_requests: staleOnce(() => true, () => ({ data: { user_id: W1, status: "pending" }, error: null })),
    } });
    const r = await call("POST", `/events/${EV}/join-requests/${JR}/cancel`, "w1", {});
    assert.equal(r.status, 409, r.raw);
    assert.equal(d.seed.event_join_requests!.length, 1);
    assert.equal(d.seed.event_join_requests![0].status, "approved");
  });
});

describe("an accepted invitation admits to an invite_only event", () => {
  it("A12d — RSVP on the full restricted event queues the invitee (202), not 403", async () => {
    const d = install(world({ visibility: "invite_only", invite: "accepted", state: "waitlist", going: [A1] }));
    const r = await call("POST", `/events/${EV}/rsvp`, "w1", { status: "going" });
    assert.equal(r.status, 202, r.raw);
    assert.notEqual(queueRow(d.seed, W1), null);
  });
  it("A12c — the invitee accepts their offer and is seated; the queue place is not deleted by a refusal", async () => {
    const d = install(world({ visibility: "invite_only", invite: "accepted", state: "waitlist", going: [], goingCount: 0, queue: [[W1, 1, FUTURE]] }));
    const r = await call("POST", `/events/${EV}/waitlist/accept`, "w1");
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(goingIds(d.seed), [W1]);
  });
});

describe("a door that read 'full' queues its person, and the seat freed meanwhile is offered", () => {
  it("A14 — /join read the event as waitlisted; the seat was already free: the person queued holds the offer", async () => {
    const d = install(world({ state: "open", going: [], goingCount: 0 }), { overrides: {
      events: staleOnce((c) => has(c, "select", "*"), () => ({ data: { ...ev(seedOf()), state: "waitlist" }, error: null })),
    } });
    function seedOf() { return d.seed; }
    const r = await call("POST", `/events/${EV}/join`, "w1", {});
    await settle();
    assert.equal(r.status, 202, r.raw);
    assert.notEqual(queueRow(d.seed, W1)?.offer_expires_at ?? null, null);
  });
});

describe("the sweeper deletes only offers that lapsed", () => {
  it("A7 — a row re-offered after the sweeper's read keeps its live offer", async () => {
    const d = install(world({ state: "waitlist", max: 2, going: [A1], queue: [[W1, 3, FUTURE]] }), { overrides: {
      event_waitlist: staleOnce((c) => has(c, "select", "event_id, user_id"), () => ({ data: [{ event_id: EV, user_id: W1 }], error: null })),
    } });
    const pass = await runSweep({ client: d.client as any });
    await settle();
    assert.equal(pass.cleared, 0);
    assert.equal(queueRow(d.seed, W1)?.offer_expires_at, FUTURE);
  });
});

describe("a ban is recorded before its cleanup, and a ban the database enforces is answered as a conflict", () => {
  it("B19 — POST /roles writes the 'banned' role before it removes the RSVP and the queue place", async () => {
    const d = install(world({ going: [A1, W1], max: 3 }));
    const r = await call("POST", `/events/${EV}/roles`, "host", { userId: W1, role: "banned" });
    assert.equal(r.status, 200, r.raw);
    const role = d.statements.findIndex((s) => s.table === "event_roles" && op(s.calls) === "upsert");
    assert.ok(role >= 0 && role < firstIndex(d, "event_rsvps", "delete") && role < firstIndex(d, "event_waitlist", "delete"), "role first");
    assert.deepEqual(goingIds(d.seed), [A1]);
  });
  it("B6 — a /join whose seat write the standing guard refuses (P4339) answers 409, not 500", async () => {
    install(world({ going: [], goingCount: 0 }), { overrides: {
      event_rsvps: (c) => (has(c, "upsert") ? { data: null, error: { code: "P4339", message: "Banned from event" } } : null),
    } });
    const r = await call("POST", `/events/${EV}/join`, "w1", {});
    assert.equal(r.status, 409, r.raw);
    assert.match(String(r.body?.message), /access to this event changed/);
  });
  it("B11 — a queue insert the standing guard refuses (P4339) answers 409, not 503", async () => {
    install(world({ state: "waitlist", going: [A1] }), { overrides: {
      event_waitlist: (c) => (has(c, "insert") ? { data: null, error: { code: "P4339", message: "Banned from event" } } : null),
    } });
    const r = await call("POST", `/events/${EV}/waitlist`, "w1", {});
    assert.equal(r.status, 409, r.raw);
  });
});

describe("a second staff decision keeps the first receipt", () => {
  const started = { state: "started", startsAt: new Date(Date.now() - 600_000).toISOString(), max: 3, going: [A1, W1] };
  /** The double has no unique key: answer an upsert on (event_id, user_id) as PostgreSQL does — a plain upsert updates the row, ignoreDuplicates leaves it. */
  const uniqueAttendance = (seed: Seed): Override => (c) => {
    const u = c.find(([m]) => m === "upsert"); if (!u) return null;
    const [row, opts] = u[1] as [Row, { ignoreDuplicates?: boolean } | undefined];
    const existing = (seed.event_attendee_states ?? []).find((r) => r.event_id === row.event_id && r.user_id === row.user_id);
    if (!existing) return null;
    if (opts?.ignoreDuplicates) return { data: [], error: null };
    Object.assign(existing, row); return { data: [existing], error: null };
  };
  it("C5 — a second confirmation answers the first receipt and leaves it unchanged", async () => {
    const seed = world({ ...started, attendance: [{ event_id: EV, user_id: W1, confirmed_at: at(30), confirmed_by: COHOST, created_at: at(30), updated_at: at(30) }] });
    const d = install(seed, { overrides: { event_attendee_states: uniqueAttendance(seed) } });
    const r = await call("POST", `/events/${EV}/attendance/${W1}`, "host", {});
    await settle();
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.confirmedAt, at(30));
    assert.equal(r.body.eventId, EV);
    assert.equal(r.body.userId, W1);
    assert.equal(d.seed.event_attendee_states![0].confirmed_by, COHOST);
  });
  it("C7 — a second no-show mark answers the first receipt and leaves it unchanged", async () => {
    const seed = world({ ...started, attendance: [{ event_id: EV, user_id: W1, no_show_at: at(31), no_show_by: COHOST, created_at: at(31), updated_at: at(31) }] });
    const d = install(seed, { overrides: { event_attendee_states: uniqueAttendance(seed) } });
    const r = await call("POST", `/events/${EV}/noshow/${W1}`, "host", {});
    await settle();
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.noShowAt, at(31));
    assert.equal(r.body.eventId, EV);
    assert.equal(r.body.userId, W1);
    assert.equal(d.seed.event_attendee_states![0].no_show_by, COHOST);
  });
});

describe("Event attendance manager decisions", () => {
  it("B5: an explicit RSVP revocation applies to every manager action without erasing history", async () => {
    const seed = world({ joinRequest: "pending", max: 3 });
    seed.event_cohosts![0].permissions = { manage_rsvps: false, post_updates: true };
    const d = install(seed);
    for (const [method, tail, body] of [
      ["POST", `join-requests/${JR}/approve`, {}],
      ["POST", `join-requests/${JR}/decline`, {}],
      ["DELETE", `attendees/${A1}`, undefined],
      ["PATCH", `attendees/${W1}/status`, { status: "maybe" }],
      ["POST", `attendance/${A1}`, {}],
      ["POST", `noshow/${A1}`, {}],
    ] as const) {
      const result = await call(method, `/events/${EV}/${tail}`, "cohost", body);
      assert.equal(result.status, 403, tail);
    }
    assert.deepEqual(goingIds(d.seed), [A1]);
    assert.equal(d.seed.event_join_requests![0].status, "pending");
    assert.equal(d.statements.filter(x => isWrite(x.calls) && ["event_join_requests","event_rsvps","event_attendee_states"].includes(x.table)).length, 0);
  });

  it("an unreadable permission is retryable and no decision is made", async () => {
    const d = install(world({ joinRequest: "pending" }), { overrides: {
      event_cohosts: () => ({ data: null, error: { code: "57P01", message: "unavailable" } }),
    } });
    assert.equal((await call("POST", `/events/${EV}/join-requests/${JR}/decline`, "cohost", {})).status, 503);
    assert.equal(d.seed.event_join_requests![0].status, "pending");
  });

  for (const role of ["moderator", "co_host"]) {
    it(`preserves ${role} assigned through the role-only route`, async () => {
      const seed = world({ joinRequest: "pending" });
      seed.event_roles![0].role = role;
      seed.event_cohosts = [];
      const d = install(seed);
      assert.equal((await call("POST", `/events/${EV}/join-requests/${JR}/decline`, "cohost", {})).status, 200);
      assert.equal(d.seed.event_join_requests![0].status, "denied");
    });
  }

  it("answers a decision-time authority loss without reporting success or publishing a receipt", async () => {
    const d = install(world({ state: "started", startsAt: PAST }), { overrides: {
      event_attendee_states: c => isWrite(c) ? {data: null, error: {code: "P4358"}} : null,
    } });
    const r = await call("POST", `/events/${EV}/attendance/${A1}`, "cohost", {});
    assert.equal(r.status, 403);
    assert.equal(d.seed.event_attendee_states!.length, 0);
    assert.equal(d.seed.trust_events!.length, 0);
  });
});

const pushOfferWithdrawals = (sc: unknown, eventId: string): Promise<number> => push(sc as Parameters<typeof push>[0], eventId);
describe("a holder whose offer a capacity cut withdrew is pushed once (A20)", () => {
  const WITHDRAWN = "event_waitlist_offer_withdrawn";
  const pushes = () => {
    const sent: Array<{ to: string; type: string; text: string }> = [];
    _setTestFetch((async (_u: any, init: any) => {
      const msgs = JSON.parse(String(init?.body ?? "[]")) as any[];
      for (const m of msgs) sent.push({ to: m.to, type: m.data?.type, text: `${m.title} ${m.body}` });
      return new Response(JSON.stringify({ data: msgs.map(() => ({ status: "ok", id: "t" })) }), { status: 200, headers: { "content-type": "application/json" } });
    }) as any);
    return sent;
  };
  const claims = (d: Rig) => d.statements.filter((s) => s.table === "rpc:event_claim_offer_withdrawal_pushes");

  it("W1 — only holders the claim returns as 'claimed' are pushed; a 'superseded' holder (live offer again) is not", async () => {
    const sent = pushes();
    const d = install(world({ max: 2, queue: [[W1, 1, null], [W2, 2, FUTURE]] }), {
      rpc: (fn) => (fn === "event_claim_offer_withdrawal_pushes" ? { data: [{ notification_id: "n1", holder: W1, outcome: "claimed" }, { notification_id: "n2", holder: W2, outcome: "superseded" }], error: null } : null as any),
    });
    assert.equal(await pushOfferWithdrawals(d.client, EV), 1);
    assert.deepEqual(claims(d).map((s) => s.calls[0][1][0]), [{ p_event: EV }]);
    assert.deepEqual(sent.map((m) => [m.to, m.type]), [["ExponentPushToken[w1]", WITHDRAWN]], "W1 only");
    assert.ok(!sent[0]!.text.includes("Harbour walk"), "no event title in the push");
  });

  it("W1b — every phone of the holder is pushed, also when the profile holds no address; a row registered to someone else is not (D33-2)", async () => {
    const one = (fn: string) => (fn === "event_claim_offer_withdrawal_pushes" ? { data: [{ notification_id: "n1", holder: W1, outcome: "claimed" }], error: null } : null as any);
    const sent = pushes();
    const two = world({ max: 2, queue: [[W1, 1, null]] });
    two.notification_devices = [{ user_id: W1, push_token: "ExponentPushToken[w1-old-phone]" }, { user_id: W1, push_token: "ExponentPushToken[w1]" },
      // A third row of W1's for a phone that W2 has registered since: that address goes to neither.
      { user_id: W1, push_token: "ExponentPushToken[sold]" }, { user_id: W2, push_token: "ExponentPushToken[sold]" }];
    assert.equal(await pushOfferWithdrawals(install(two, { rpc: one }).client, EV), 2, "the count is of messages: one for each phone");
    assert.deepEqual(sent.map((m) => m.to).sort(), ["ExponentPushToken[w1-old-phone]", "ExponentPushToken[w1]"].sort(), "both phones");
    sent.length = 0;
    const removed = world({ max: 2, queue: [[W1, 1, null]] });
    (removed.profiles as Array<{ id: string; expo_push_token: string | null }>).find((p) => p.id === W1)!.expo_push_token = null;
    removed.notification_devices = [{ user_id: W1, push_token: "ExponentPushToken[w1-old-phone]" }];
    assert.equal(await pushOfferWithdrawals(install(removed, { rpc: one }).client, EV), 1);
    assert.deepEqual(sent.map((m) => m.to), ["ExponentPushToken[w1-old-phone]"], "the remaining phone, with no profile address");
  });

  it("W1d — a holder across a block with the host, or out of the circle, is not pushed; unreadable blocks: nobody", async () => {
    const one = (fn: string) => (fn === "event_claim_offer_withdrawal_pushes" ? { data: [{ notification_id: "n1", holder: W1, outcome: "claimed" }], error: null } : null as any);
    for (const [name, change, want] of [
      ["control", () => {}, 1],
      ["blocked", (s: any) => { s.blocks = [{ blocker_id: s.events[0].host_id, blocked_id: W1 }]; }, 0],
      ["blocked by the holder", (s: any) => { s.blocks = [{ blocker_id: W1, blocked_id: s.events[0].host_id }]; }, 0],
      ["out of the circle", (s: any) => { Object.assign(s.events[0], { visibility: "circle", circle_id: s.events[0].host_id }); s.circle_memberships = []; }, 0],
    ] as Array<[string, (s: any) => void, number]>) {
      const sent = pushes(), s = world({ max: 2, queue: [[W1, 1, null]] });
      change(s);
      assert.equal(await pushOfferWithdrawals(install(s, { rpc: one }).client, EV), want, name);
      assert.equal(sent.length, want, name);
    }
    const sent = pushes();
    assert.equal(await pushOfferWithdrawals(install(world({ max: 2, queue: [[W1, 1, null]] }), { rpc: one, overrides: { blocks: () => ({ data: null, error: { code: "57014" } }) } }).client, EV), 0);
    assert.deepEqual(sent, []);
  });

  it("W1c — the device registry cannot be read: nothing is pushed and nothing throws (D33-7)", async () => {
    const one = (fn: string) => (fn === "event_claim_offer_withdrawal_pushes" ? { data: [{ notification_id: "n1", holder: W1, outcome: "claimed" }], error: null } : null as any);
    const sent = pushes();
    const d = install(world({ max: 2, queue: [[W1, 1, null]] }), { rpc: one, overrides: { notification_devices: () => ({ data: null, error: { code: "57014" } }) } });
    assert.equal(await pushOfferWithdrawals(d.client, EV), 0);
    assert.deepEqual(sent, []);
  });

  it("W2 — a claim that fails sends nothing, never throws, and warns; without the proposal (no function) it is silent", async () => {
    const sent = pushes();
    const warned: unknown[] = []; (logger as any).warn = (...a: unknown[]) => { warned.push(a); };
    const failing = install(world({ max: 2 }), { rpc: () => ({ data: null, error: { code: "57014", message: "statement timeout" } }) });
    assert.equal(await pushOfferWithdrawals(failing.client, EV), 0);
    assert.equal(warned.length, 1, "a failed claim is reported");
    const missing = install(world({ max: 2 }), { rpc: () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }) });
    assert.equal(await pushOfferWithdrawals(missing.client, EV), 0);
    assert.equal(warned.length, 1, "no function means no withdrawal, so nothing to report");
    assert.equal(sent.length, 0);
  });

  it("W3 — PATCH /events/:id claims after a capacity edit, after the capacity sync; an edit without maxAttendees does not claim", async () => {
    pushes();
    const d = install(world({ max: 3, state: "waitlist", going: [A1], queue: [[W1, 1, FUTURE], [W2, 2, null]] }), { rpc: () => ({ data: [], error: null }) });
    const r = await call("PATCH", `/events/${EV}`, "host", { maxAttendees: 2 });
    assert.equal(r.status, 200, r.raw);
    await settle();
    assert.equal(claims(d).length, 1, "one claim for the capacity edit");
    const lastSync = d.statements.map((s, i) => [s, i] as const).filter(([s]) => s.table === "events" && op(s.calls) === "select").map(([, i]) => i).pop() ?? -1;
    assert.ok(d.statements.indexOf(claims(d)[0]!) > firstIndex(d, "events", "update"), "after the capacity write");
    assert.ok(d.statements.indexOf(claims(d)[0]!) > lastSync, "after the capacity sync's reads");
    const t = install(world({ max: 3 }), { rpc: () => ({ data: [], error: null }) });
    assert.equal((await call("PATCH", `/events/${EV}`, "host", { title: "Harbour walk at dawn" })).status, 200);
    await settle();
    assert.equal(claims(t).length, 0, "no capacity edit, no claim");
  });

  it("W6 — the saved capacity edit returns while the push claim is held", async () => {
    let release!: (result: Answer) => void;
    const held = new Promise<Answer>(resolve => { release = resolve; });
    const d = install(world({ max: 3, state: "waitlist", going: [A1], queue: [[W1, 1, FUTURE], [W2, 2, null]] }),
      { rpc: fn => fn === "event_claim_offer_withdrawal_pushes" ? held : { data: [], error: null } });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("capacity response blocked by push")), 3000);
    });
    try {
      const result = await Promise.race([call("PATCH", `/events/${EV}`, "host", { maxAttendees: 2 }), deadline]);
      assert.equal(result.status, 200);
      assert.equal(claims(d).length, 1);
      assert.equal(ev(d.seed).max_attendees, 2);
    } finally {
      clearTimeout(timer);
      release({ data: [], error: null });
      await settle();
    }
  });

  const one = () => ({data: [{ notification_id: "n1", holder: W1, outcome: "claimed", queue_since: at(10) }], error: null});
  for (const mode of ["mute", "plans", "quiet", "ambiguous", "rejoined", "offered", "truncated", "unavailable"]) {
    it(`W4 — no withdrawal push after ${mode}`, async () => {
      const sent = pushes();
      const seed = world({queue: [[W1, 1, mode === "offered" ? FUTURE : null]]});
      if (mode === "mute") seed.notification_preferences = [{ user_id: W1, push_enabled: false }];
      if (mode === "plans") seed.notification_category_preferences = [{ user_id: W1, category: "plans", push_enabled: false }];
      if (mode === "quiet") seed.notification_preferences = [{ user_id: W1, quiet_hours_enabled: true, quiet_start: "00:00", quiet_end: "00:00" }];
      if (mode === "ambiguous") seed.notification_devices = [{ user_id: W2, push_token: "ExponentPushToken[w1]" }];
      if (mode === "rejoined") queueRow(seed, W1)!.created_at = at(11);
      const d = install(seed, { rpc: one, overrides: {
        notification_category_preferences: () => mode === "truncated" ? { data: [], count: 1, error: null } : null,
        notification_preferences: () => mode === "unavailable" ? { data: null, error: {code: "57014"} } : null,
      } });
      assert.equal(await pushOfferWithdrawals(d.client, EV), 0);
      assert.deepEqual(sent, []);
    });
  }

  // Owner decision E (2026-12-18): a retry ends once the push is older than its useful time, counted
  // from the notice's own time. This fixture's notice has a fixed time, so the worker's clock is set
  // eight seconds after it; `expired` leaves the real clock, weeks later, and nothing is sent.
  for (const mode of ["current", "mute", "offered", "rejoined", "read", "newer", "ended", "expired"]) {
    it(`W5 — transient delivery checks its own notice and audience again on retry (${mode})`, async () => {
      const seed = world({queue: [[W1, 1, null]]});
      seed.push_retry_queue = [];
      seed.notifications = [{id: "n1", user_id: W1, source_type: "event", source_id: EV, created_at: at(12),
        event_type: "event.waitlist_offer_withdrawn", metadata: {push: "claimed", queueCreatedAt: at(10)} }];
      // 4387 adds claim_nonce, which the live snapshot predates. Every column written is checked below.
      const d = install(seed, {rpc: one, unchecked: ["push_retry_queue"]});
      _setTestFetch(async () => new Response("temporary", { status: 503 }));
      assert.equal(await pushOfferWithdrawals(d.client, EV), 0);
      assert.equal(d.seed.push_retry_queue!.length, 1);
      const job = d.seed.push_retry_queue![0]!;
      assert.equal(job.notification_id, "n1");
      job.id = "j1";
      job.next_retry_at = PAST;
      if (mode === "mute") d.seed.notification_preferences = [{user_id: W1, push_enabled: false}];
      if (mode === "offered") queueRow(d.seed, W1)!.offer_expires_at = FUTURE;
      if (mode === "rejoined") queueRow(d.seed, W1)!.created_at = at(13);
      if (mode === "read") d.seed.notifications![0]!.read_at = at(13);
      if (mode === "newer") d.seed.notifications!.push({...d.seed.notifications![0], id: "n2", created_at: at(14)});
      if (mode === "ended") ev(d.seed).state = "cancelled";
      const sent = pushes();
      const queue = new PushRetryQueue(d.client as any);
      if (mode !== "expired") _setTestNow(() => at(20));
      try {
        await queue.processQueue();
        await queue.processQueue();
      } finally { _setTestNow(null); }
      assert.deepEqual(sent.map(m => m.to), mode === "current" ? ["ExponentPushToken[w1]"] : []);
      assert.equal(d.seed.push_retry_queue![0]!.status, mode === "current" ? "sent" : "failed");
      const known = new Set([...liveColumns("push_retry_queue"), "claim_nonce"]);
      const written = d.strict.writes.filter(w => w.table === "push_retry_queue").flatMap(w => w.rows.flatMap(r => Object.keys(r)));
      assert.ok(written.includes("claim_nonce"));
      assert.deepEqual(written.filter(c => !known.has(c)), []);
    });
  }
});
