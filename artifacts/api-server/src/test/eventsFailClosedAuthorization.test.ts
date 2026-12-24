/**
 * routes/events.ts — the reads that decide ACCESS must fail CLOSED.
 *
 * ── WHY THIS FILE EXISTS ─────────────────────────────────────────────────────
 * `checkEventEligibility` is an authorization gate: it decides whether a caller
 * may join, RSVP to, or see an event. Two of its reads discarded `error`, and
 * supabase-js RESOLVES on a database error rather than throwing, so:
 *
 *     const { data: bannedRole } = await sc.from("event_roles")...;
 *     if (bannedRole) return { ok: false, ... };      // ← the defect
 *
 * produced the SAME falsy `bannedRole` when the caller is not banned and when
 * `event_roles` could not be read. A banned caller was therefore ADMITTED
 * during any database blip. The block check above it had the identical shape.
 *
 * A ban is the most deliberate exclusion an organiser can express. It must not
 * evaporate because a table was briefly unreadable.
 *
 * ── WHAT IS PROVEN, AND THE TRAP THAT MAKES IT WORTH PROVING ────────────────
 * Every case has BOTH halves:
 *
 *   failure  the table errors  → the caller is DENIED
 *   healthy  the table reads   → the normal answer is unchanged
 *
 * The healthy half is not padding. A "fix" that denied unconditionally would
 * pass every failure case in this file and be a total outage; only the healthy
 * cases catch it. Likewise a test asserting merely "not ok" would pass for a
 * gate that rejected for some unrelated reason — so each case asserts the
 * specific `message`, which differs between "you are banned" (a verdict about
 * the caller) and "temporarily unavailable" (an admission that the check could
 * not run).
 *
 * The `/events` feed case additionally asserts the exact `error` code in the
 * JSON envelope rather than `status !== 200`: a request rejected at VALIDATION
 * never reaches the code under test and would satisfy the looser assertion.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/eventsFailClosedAuthorization.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import eventsRouter, { checkEventEligibility } from "../routes/events.js";

const HOST    = "aaaaaaaa-1111-4000-a000-000000000001";
const ME      = "bbbbbbbb-1111-4000-a000-000000000002";
const BLOCKER = "cccccccc-1111-4000-a000-000000000003"; // hosts an event, blocks ME
const EVENT   = "dddddddd-1111-4000-a000-000000000004";
const EVENT2  = "eeeeeeee-1111-4000-a000-000000000005";
const TOK     = "tok-me";

const EV = {
  id: EVENT,
  host_id: HOST,
  age_min: null,
  age_max: null,
  trust_score_min: null,
  verified_only: false,
  state: "open",
  visibility: "public",
  starts_at: new Date(Date.now() + 86_400_000).toISOString(),
};

type Rows = Record<string, any[]>;

/**
 * Table-driven fake. `failTables` answers `{ data: null, error }` — the
 * RESOLVED failure supabase-js really produces, never a throw. Everything else
 * succeeds, so the fail-open path stays survivable end to end: if the failure
 * were accidentally fatal, "denied" would prove nothing about the guard.
 */
function makeClient(rows: Rows, failTables: ReadonlySet<string>, updates?: Array<{ table: string; patch: any }>) {
  function chain(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    // An INSERT ... .select().single() must return the inserted row. Without
    // this the fake answers `null` and a perfectly correct legacy path throws —
    // the harness, not the code, would be the thing under test.
    let inserted: any = null;
    function settle(single: boolean) {
      if (failTables.has(table)) {
        return Promise.resolve({
          data: null,
          error: { message: `${table} read failed`, code: "57014" },
          count: null,
        });
      }
      if (inserted) {
        const row = { id: `${table}-inserted`, ...inserted };
        return Promise.resolve({ data: single ? row : [row], error: null, count: 1 });
      }
      const out = (rows[table] ?? []).filter((r) => filters.every((f) => f(r)));
      return Promise.resolve({ data: single ? (out[0] ?? null) : out, error: null, count: out.length });
    }
    const b: any = {
      select() { return b; },
      eq(c: string, v: any)  { filters.push((r) => r[c] === v); return b; },
      neq(c: string, v: any) { filters.push((r) => r[c] !== v); return b; },
      in(c: string, v: any[]) { filters.push((r) => v.includes(r[c])); return b; },
      is(c: string, v: any)  { filters.push((r) => (r[c] ?? null) === v); return b; },
      not() { return b; },
      gt(c: string, v: any)  { filters.push((r) => String(r[c] ?? "") > String(v)); return b; },
      gte() { return b; }, lte() { return b; }, lt() { return b; },
      ilike() { return b; },
      contains() { return b; }, overlaps() { return b; },
      order() { return b; }, range() { return b; }, limit() { return b; },
      upsert() { return b; },
      insert(payload: any) { inserted = Array.isArray(payload) ? payload[0] : payload; return b; },
      update(patch: any) { updates?.push({ table, patch }); return b; },
      delete() { return b; },
      or(expr: string) {
        const clauses = splitTop(expr).map(parseClause);
        filters.push((r) => clauses.some((c) => c(r)));
        return b;
      },
      maybeSingle() { return settle(true); },
      single() { return settle(true); },
      then(f: any, j: any) { return settle(false).then(f, j); },
    };
    return b;
  }
  return {
    from: (t: string) => chain(t),
    rpc: () => Promise.resolve({ data: null, error: null }),
    auth: {
      getUser: async (tok: string) =>
        tok === TOK
          ? { data: { user: { id: ME } }, error: null }
          : { data: { user: null }, error: { message: "bad token" } },
    },
  };
}

function splitTop(expr: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const ch of expr) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

function parseClause(c: string): (r: any) => boolean {
  const and = c.match(/^and\((.*)\)$/s);
  if (and) {
    const parts = splitTop(and[1]).map(parseClause);
    return (r) => parts.every((p) => p(r));
  }
  const m = c.match(/^(\w+)\.(\w+)\.(.*)$/s);
  if (!m) return () => false;
  const [, col, op, raw] = m;
  if (op === "eq") return (r) => String(r[col]) === raw;
  if (op === "is") return (r) => (r[col] ?? null) === (raw === "null" ? null : raw);
  return () => false;
}

// ── checkEventEligibility: the two authorization reads ────────────────────────

describe("checkEventEligibility — the ban lookup", () => {
  it("DENIES when event_roles cannot be read (was: admitted the banned caller)", async () => {
    const sc = makeClient({ event_roles: [], blocks: [] }, new Set(["event_roles"]));
    const r = await checkEventEligibility(sc, EV, ME);
    assert.equal(r.ok, false);
    // The message must say the check could not RUN, not assert a verdict about
    // this caller — they may well not be banned.
    assert.match((r as any).message, /temporarily unavailable/i);
  });

  it("still denies a genuinely banned caller when the table reads fine", async () => {
    const sc = makeClient(
      { event_roles: [{ event_id: EVENT, user_id: ME, role: "banned" }], blocks: [] },
      new Set(),
    );
    const r = await checkEventEligibility(sc, EV, ME);
    assert.equal(r.ok, false);
    assert.match((r as any).message, /banned/i);
  });

  it("still ADMITS an ordinary caller when the table reads fine", async () => {
    const sc = makeClient({ event_roles: [], blocks: [] }, new Set());
    const r = await checkEventEligibility(sc, EV, ME);
    assert.equal(r.ok, true);
  });

  it("still admits the host without consulting event_roles at all", async () => {
    // The host short-circuits before any read, so even a fully broken database
    // must not lock an organiser out of their own event.
    const sc = makeClient({}, new Set(["event_roles", "blocks", "profiles", "trust_profiles"]));
    const r = await checkEventEligibility(sc, EV, HOST);
    assert.equal(r.ok, true);
  });
});

describe("checkEventEligibility — the block lookup", () => {
  it("DENIES when blocks cannot be read (was: admitted a blocked caller)", async () => {
    const sc = makeClient({ event_roles: [], blocks: [] }, new Set(["blocks"]));
    const r = await checkEventEligibility(sc, EV, ME);
    assert.equal(r.ok, false);
    // census-trust wave 5 (event reads): the denial says the check could not RUN
    // (unavailable, 503 at a route) — not "Cannot join this event", a verdict
    // about a pair whose block state was never read.
    assert.equal((r as any).unavailable, true);
    assert.equal((r as any).errorCode, "degraded_unavailable");
    assert.match((r as any).message, /temporarily unavailable/i);
  });

  it("still denies a genuinely blocked caller", async () => {
    const sc = makeClient(
      { event_roles: [], blocks: [{ blocker_id: HOST, blocked_id: ME }] },
      new Set(),
    );
    const r = await checkEventEligibility(sc, EV, ME);
    assert.equal(r.ok, false);
    assert.match((r as any).message, /cannot join/i);
  });

  it("still admits when there is no block", async () => {
    const sc = makeClient({ event_roles: [], blocks: [] }, new Set());
    assert.equal((await checkEventEligibility(sc, EV, ME)).ok, true);
  });
});

// ── GET /events: the feed must not serve an unfiltered roster ────────────────

let server: Server;
let base = "";

function startApp() {
  const app = express();
  app.use(express.json());
  // The real server installs a logger. Without it these routes CRASH with a
  // TypeError and a 500-from-crash would masquerade as fail-closed.
  app.use((req: any, _res, next) => {
    req.log = { info() {}, warn() {}, error() {}, debug() {} };
    next();
  });
  app.use(eventsRouter);
  return app;
}

before(async () => {
  server = createServer(startApp());
  // 127.0.0.1 explicitly: a host-less listen(0) binds the IPv6 wildcard, and the
  // kernel may hand back a port a foreign process already holds on loopback —
  // the request then reaches the stranger and a random case in this file fails on
  // whatever it answered. The address makes the bind DEFERRED (node routes it
  // through lookupAndListen), so the callback, not the next line, is when
  // address() is readable. check:loopback-bind enforces this.
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

after(async () => {
  _setTestClient(null as any, false);
  _setTestServiceClient(null as any);
  await new Promise<void>((r) => server.close(() => r()));
});

const FEED_ROWS: Rows = {
  events: [
    { id: EVENT,  host_id: HOST,    state: "open", visibility: "public", starts_at: EV.starts_at, title: "ok" },
    { id: EVENT2, host_id: BLOCKER, state: "open", visibility: "public", starts_at: EV.starts_at, title: "from a blocker" },
  ],
  blocks: [{ blocker_id: BLOCKER, blocked_id: ME }],
  event_rsvps: [], event_attendees: [], profiles: [], user_friendships: [],
  feature_flags: [], event_roles: [], circle_memberships: [], trip_members: [],
};

describe("GET /events — the block-scoped feed", () => {
  it("REFUSES with degraded_unavailable when blocks cannot be read", async () => {
    const c = makeClient(FEED_ROWS, new Set(["blocks"]));
    _setTestClient(c as any, true);
    _setTestServiceClient(c as any);
    const res = await fetch(`${base}/events`, { headers: { authorization: `Bearer ${TOK}` } });
    const body = await res.json().catch(() => ({}));
    // Assert the CODE, not merely a non-200: a request rejected at validation
    // would never reach the filter and would still be non-200.
    assert.equal((body as any)?.error, "degraded_unavailable");
    assert.notEqual(res.status, 200);
  });

  it("serves the feed normally when blocks reads fine, and omits the blocker's event", async () => {
    const c = makeClient(FEED_ROWS, new Set());
    _setTestClient(c as any, true);
    _setTestServiceClient(c as any);
    const res = await fetch(`${base}/events`, { headers: { authorization: `Bearer ${TOK}` } });
    assert.equal(res.status, 200);
    const body: any = await res.json();
    const items: any[] = body?.events ?? body?.data ?? body?.items ?? [];
    const ids = items.map((e) => e.id);
    // The healthy half: a real block still filters, and the unblocked host's
    // event still appears. Without this, "always refuse" would pass the case
    // above and be a total outage.
    assert.ok(!ids.includes(EVENT2), "an event from a blocking host must not be served");
  });
});

// ── POST /events: a guard that could not run must not fabricate a verdict ────

const CREATE_ROWS: Rows = {
  feature_flags: [{ flag: "events_enabled", enabled: true }],
  events: [], event_rsvps: [], event_attendees: [], profiles: [],
  blocks: [], event_roles: [], user_friendships: [],
};

const CREATE_BODY = {
  title: "Duplicate check probe",
  locationName: "The Same Bar",
  startsAt: new Date(Date.now() + 86_400_000).toISOString(),
  visibility: "public",
  // The duplicate check only runs on the publish path — without this the
  // request falls straight through to the INSERT and this test would be
  // exercising nothing.
  publishNow: true,
};

describe("POST /events — duplicate detection", () => {
  it("REFUSES retryably when the events table cannot be read", async () => {
    // The tempting repair is to answer "duplicate" on error. That is worse than
    // the defect: it tells the host an event of theirs already exists, which is
    // a fabricated verdict about their own data, and blocks a legitimate
    // creation. A guard that could not be EVALUATED has not found anything.
    const c = makeClient(CREATE_ROWS, new Set(["events"]));
    _setTestClient(c as any, true);
    _setTestServiceClient(c as any);
    const res = await fetch(`${base}/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOK}`, "content-type": "application/json" },
      body: JSON.stringify(CREATE_BODY),
    });
    const body: any = await res.json().catch(() => ({}));
    assert.equal(body?.error, "degraded_unavailable");
    // Specifically NOT the duplicate verdict — that would be the false claim.
    assert.notEqual(body?.error, "duplicate_event");
  });

  it("still reports a REAL duplicate as duplicate_event when the table reads", async () => {
    const rows: Rows = {
      ...CREATE_ROWS,
      events: [{
        id: EVENT, host_id: ME, location_name: "The Same Bar",
        starts_at: CREATE_BODY.startsAt, state: "open",
      }],
    };
    const c = makeClient(rows, new Set());
    _setTestClient(c as any, true);
    _setTestServiceClient(c as any);
    const res = await fetch(`${base}/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOK}`, "content-type": "application/json" },
      body: JSON.stringify(CREATE_BODY),
    });
    const body: any = await res.json().catch(() => ({}));
    // The healthy half: without this, "always refuse" would pass the case above
    // while making event creation impossible.
    assert.equal(body?.error, "duplicate_event");
  });
});


// ── syncEventState: a reserved waitlist slot must not be given away ──────────

const FULL_EVENT = "ffffffff-1111-4000-a000-000000000006";

function waitlistRows(): Rows {
  return {
    feature_flags: [{ flag: "events_enabled", enabled: true }],
    events: [{
      id: FULL_EVENT, host_id: HOST, state: "full", max_attendees: 5,
      waitlist_enabled: false, rsvp_closed: false, visibility: "public",
      starts_at: EV.starts_at,
    }],
    // Nobody is going, so `going (0) < max (5)` and syncEventState reaches the
    // reopen branch — which is the branch under test.
    event_rsvps: [],
    // A live offer exists: the slot is RESERVED and must not be released.
    event_waitlist: [{
      event_id: FULL_EVENT, user_id: BLOCKER, position: 1,
      offer_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    }],
    event_roles: [], blocks: [], profiles: [], event_attendees: [],
    event_join_requests: [], message_threads: [], notifications: [],
  };
}

async function rsvpCantGo() {
  return fetch(`${base}/events/${FULL_EVENT}/rsvp`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOK}`, "content-type": "application/json" },
    body: JSON.stringify({ status: "cant_go" }),
  });
}

describe("syncEventState — the waitlist offer check", () => {
  it("does NOT reopen the event when event_waitlist cannot be read", async () => {
    // The read used to discard `error`, so an unreadable event_waitlist answered
    // "no live offer" and syncEventState reopened the event to `open` — giving
    // away the slot reserved for the offer holder, to whoever asked next.
    const updates: Array<{ table: string; patch: any }> = [];
    const c = makeClient(waitlistRows(), new Set(["event_waitlist"]), updates);
    _setTestClient(c as any, true);
    _setTestServiceClient(c as any);
    await rsvpCantGo();
    const reopened = updates.some((u) => u.table === "events" && u.patch?.state === "open");
    assert.equal(reopened, false, "an unreadable waitlist must not release the reserved slot");
  });

  it("does not reopen when a live offer genuinely exists", async () => {
    const updates: Array<{ table: string; patch: any }> = [];
    const c = makeClient(waitlistRows(), new Set(), updates);
    _setTestClient(c as any, true);
    _setTestServiceClient(c as any);
    await rsvpCantGo();
    assert.equal(updates.some((u) => u.table === "events" && u.patch?.state === "open"), false);
  });

  it("DOES reopen once the offer has expired and the table reads fine", async () => {
    // The healthy half. Without it, "never reopen" would pass both cases above
    // and quietly break waitlist recovery: a full event would stay full forever.
    const rows = waitlistRows();
    rows.event_waitlist = [{
      event_id: FULL_EVENT, user_id: BLOCKER, position: 1,
      offer_expires_at: new Date(Date.now() - 3_600_000).toISOString(),
    }];
    const updates: Array<{ table: string; patch: any }> = [];
    const c = makeClient(rows, new Set(), updates);
    _setTestClient(c as any, true);
    _setTestServiceClient(c as any);
    await rsvpCantGo();
    assert.equal(updates.some((u) => u.table === "events" && u.patch?.state === "open"), true,
      "an expired offer must let the event reopen");
  });
});


// ── POST /events/:id/add-to-trip must go through the Trip Kernel ─────────────

const TRIP = "aaaaaaaa-2222-4000-a000-000000000010";
const PLAN = "bbbbbbbb-2222-4000-a000-000000000011";

/**
 * Adding a plan item IS a change to the trip aggregate. A direct INSERT makes
 * the row appear while `trips.version` does not move, no `trip.plan_added` event
 * is emitted, nothing lands in `trip_outbox`, and the Map projection therefore
 * keeps serving a stale trip while looking perfectly healthy. These cases prove
 * the route issues ADD_PLAN when the kernel is available, and that the legacy
 * INSERT still works byte-for-byte when the flag is off.
 */
function kernelRows(kernelOn: boolean): Rows {
  return {
    feature_flags: [{ flag: "events_enabled", enabled: true }, { flag: "trip_kernel_enabled", enabled: kernelOn }],
    events: [{
      id: EVENT, host_id: HOST, state: "open", visibility: "public",
      starts_at: EV.starts_at, ends_at: null, title: "Rooftop set",
      location_name: "The Roof", location_lat: 51.5, location_lng: -0.12,
    }],
    trip_members: [{ trip_id: TRIP, user_id: ME, role: "owner" }],
    // The door's Trust gate reads the trip (census-trips §85): ME's own trip, so it is solo and not gated.
    trips: [{ id: TRIP, owner_id: ME }],
    trip_plan_items: [],
    blocks: [], event_roles: [], profiles: [], event_rsvps: [],
  };
}

async function addToTrip() {
  return fetch(`${base}/events/${EVENT}/add-to-trip`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOK}`, "content-type": "application/json" },
    body: JSON.stringify({ tripId: TRIP }),
  });
}

describe("POST /events/:id/add-to-trip — Trip Kernel gating", () => {
  it("issues ADD_PLAN through the kernel when trip_kernel_enabled is ON", async () => {
    const calls: any[] = [];
    const c: any = makeClient(kernelRows(true), new Set());
    // Record the RPC the kernel client makes, and answer as the kernel would.
    c.rpc = (fn: string, args: any) => {
      calls.push({ fn, args });
      return Promise.resolve({
        data: {
          ok: true, duplicate: false, version: 7, event_id: "evt-1", sequence: 1,
          contract_version: 1,
          result: { id: PLAN, title: "Rooftop set", category: "activity", status: "tentative",
                    source_type: "event", source_id: EVENT, starts_at: EV.starts_at, ends_at: null,
                    location_name: "The Roof", lat: 51.5, lng: -0.12 },
        },
        error: null,
      });
    };
    _setTestClient(c, true);
    _setTestServiceClient(c);

    const res = await addToTrip();
    assert.equal(res.status, 201, await res.text());

    const kernelCalls = calls.filter((k) => k.fn === "trip_kernel_execute");
    assert.equal(kernelCalls.length, 1, "the route must issue exactly one kernel command");
    const cmd = kernelCalls[0].args?.p_command ?? kernelCalls[0].args?.command ?? kernelCalls[0].args;
    assert.equal(cmd.type, "ADD_PLAN");
    assert.equal(cmd.trip_id, TRIP);
    assert.equal(cmd.actor_user_id, ME, "the actor is the caller, never the body");
    assert.equal(cmd.actor_role, "user", "adding an event to your own trip is not an admin act");
    // Derived, not random: a double-tap must replay the receipt rather than add twice.
    assert.equal(cmd.idempotency_key, `event-to-trip:${TRIP}:${EVENT}`);
    assert.equal(cmd.payload.source_type, "event");
    assert.equal(cmd.payload.source_id, EVENT);
    // The aggregate version reaches the client so it can hold an If-Match token.
    assert.equal(res.headers.get("x-trip-version"), "7");
  });

  it("refuses when the kernel refuses, instead of falling back to a direct insert", async () => {
    // A refusal must be LOUDER than the legacy write, not weaker — the legacy
    // path would have written the row and left the aggregate behind.
    const c: any = makeClient(kernelRows(true), new Set());
    c.rpc = () => Promise.resolve({
      data: { ok: false, reason: "TRIP_AUTH_NOT_CREW", contract_version: 1 },
      error: null,
    });
    _setTestClient(c, true);
    _setTestServiceClient(c);
    const res = await addToTrip();
    assert.notEqual(res.status, 201);
    const body: any = await res.json().catch(() => ({}));
    assert.equal(body?.error, "forbidden");
  });

  it("an hour that is already taken in the trip is said in words, not as an outage with a code in it", async () => {
    const c: any = makeClient(kernelRows(true), new Set());
    c.rpc = () => Promise.resolve({ data: { ok: false, reason: "TRIP_TEMPORAL_CONFLICT", contract_version: 2 }, error: null });
    _setTestClient(c, true);
    _setTestServiceClient(c);
    const res = await addToTrip();
    assert.equal(res.status, 409);
    const body: any = await res.json();
    assert.equal(body.error, "conflict");
    assert.equal(body.message, "Something in this trip is already fixed at that time.");
  });

  it("uses the legacy INSERT when trip_kernel_enabled is OFF", async () => {
    // The flag-off twin must still work, or turning the kernel off would break
    // the feature rather than restore the previous behaviour.
    const calls: any[] = [];
    const c: any = makeClient(kernelRows(false), new Set());
    c.rpc = (fn: string) => { calls.push(fn); return Promise.resolve({ data: null, error: null }); };
    _setTestClient(c, true);
    _setTestServiceClient(c);
    const res = await addToTrip();
    assert.equal(res.status, 201, await res.text());
    assert.equal(calls.filter((f) => f === "trip_kernel_execute").length, 0,
      "with the flag off no kernel command may be issued");
  });
});

// ── D12-1: a stale event list is not a statement about the caller's membership ─
const DEVICE = "abababab-2222-4000-a000-000000000012";
const LIST = "acacacac-2222-4000-a000-000000000013";
const SESSION_TOK = `h.${Buffer.from(JSON.stringify({ session_id: DEVICE })).toString("base64url")}.s`;

describe("a served event list the database no longer accepts (42501)", () => {
  for (const [name, path, kernelOn, rpc] of [
    ["save", "save", false, "event_menu_owned_save"],
    ["add to trip, kernel on", "add-to-trip", true, "event_menu_kernel_add"],
    ["add to trip, kernel off", "add-to-trip", false, "event_menu_legacy_add"],
  ] as const) {
    it(`${name}: asks for a refresh and never says the member is not on the trip`, async () => {
      const calls: string[] = [];
      const c: any = makeClient(kernelRows(kernelOn), new Set());
      const getUser = c.auth.getUser;
      c.auth.getUser = async (tok: string) => getUser(tok === SESSION_TOK ? TOK : tok);
      c.rpc = (fn: string) => {
        calls.push(fn);
        return Promise.resolve(fn === rpc ? { data: null, error: { code: "42501", message: "Event list is unavailable" } } : { data: null, error: null });
      };
      _setTestClient(c, true);
      _setTestServiceClient(c);
      const res = await fetch(`${base}/events/${EVENT}/${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${SESSION_TOK}`, "content-type": "application/json", "x-event-menu-response": LIST },
        body: JSON.stringify({ tripId: TRIP }),
      });
      const body: any = await res.json();
      assert.ok(calls.includes(rpc), JSON.stringify({ calls, body }));
      assert.equal(res.status, 409, JSON.stringify(body));
      assert.equal(body.error, "conflict");
      assert.match(body.message, /[Rr]efresh/);
      assert.doesNotMatch(body.message, /trip member/);
    });
  }
});
