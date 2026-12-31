/**
 * census-trust (wave 5, 2026-10-18) — EVENT READS: a failed read is never
 * not-found, not-allowed or a default.
 *
 * Run: env -i PATH="$PATH" HOME=$TMPDIR TMPDIR=$TMPDIR TZ=UTC \
 *      SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/eventFailedReads.test.ts
 * The route cases listen on 127.0.0.1 (run with loopback allowed).
 *
 * THE DEFECT. supabase-js RESOLVES on a database error. routes/events.ts held
 * 152 reads (checkUncheckedSupabaseReads, every tier) that bound `data` only,
 * and a handful more that bound the error and folded it into the empty answer
 * (canViewEvent's "unavailable" → false, isBlockedBetween's unread → "blocked",
 * isTripEventMember / isGoingAttendee `error || !data → false`,
 * checkEventEligibility's "temporarily unavailable" sent as 403 `forbidden`).
 * So a read that never answered became: 404 "Event not found" (publish,
 * postpone, complete, rsvp, …), 403 "only the host / not a member / you must
 * have a Going RSVP", an event silently missing from a list, `myRsvp: null`,
 * `isSaved: false`, `waitlist_count: 0` WRITTEN over the real count, an
 * average rating rewritten from nothing, a FIRST-event trust bonus for a
 * veteran host, and — at waitlist accept — a DELETED queue place (the join
 * gate's unread request read as "not approved", and the refusal removed them).
 *
 * THE RULE (appendix of routes/events.ts). Every read is one of three classes:
 *   (a) an authorization / existence gate → 503 `degraded_unavailable` (the
 *       EventAccessUnavailableError device, answered by the global handler);
 *       never 404 / 403 / allowed, and nothing written after it.
 *   (b) data the response states as fact → refused the same way; a list
 *       route's PRIMARY read answers as its sibling reads do (500 db_error).
 *   (c) best-effort side data → degrades, LOGS, never widens access, never
 *       claims success, never writes a value derived from the failed read.
 *
 * DOUBLE: schemaStrictSupabase (every column checked against the live schema),
 * wrapped here with a real `.or()` (helpers/postgrestOrFilter — the blocks and
 * friendship reads narrow entirely inside it), `.range()`, a statement log, and
 * READ faults: a fault answers one read statement `{ data: null, error }`,
 * resolved, exactly as supabase-js does; writes are never faulted. The real
 * events router and the real global error handler (lib/errorEnvelope.ts).
 *
 * Each case says whether it was RED or GREEN on the code before this change
 * (54abd5f2e).
 */
import { installEventManagerRpc } from "./helpers/eventManagerRpc.js";
import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import {linkedOptionalBooking} from './helpers/linkedOptionalBooking.js';
import { readTrailFundedOptions } from "../lib/masterRanking/wholeTrail.js";
import { checkSelectedTrip, _setTripsWorkerLimitForTest, type TripsJob } from "../lib/masterRanking/tripsHandoff.js";
import { rankMasterMenu, scoreMasterCandidates, rankingDigest } from "../lib/masterRanking/rank.js";
import express from "express";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { _setTestClient } from "../lib/http.js";
import { createMemoryLedger, createMemoryStore } from './helpers/memoryBookingPayments.js';
import { processPaymentWebhook } from '../services/payments/bookingPayments/webhookProcessor.js';
import { bookedTrailDay } from './helpers/bookedTrailDay.js';
import { buildCharge, fakeTax, LOCAL_ENV } from './helpers/paymentFixtures.js';
import { createFakePaymentProvider } from '../services/payments/FakePaymentProvider.js';
import { intentHandle, type PaymentIntentSnapshot } from '../services/payments/PaymentProvider.js';
import { openTrailFareIntent, recoverTrailFareIntent } from '../services/payments/trailFareAuthority.js';
import { _setTestServiceClient } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { _setTestFetch } from "../lib/push.js";
import { logger } from "../lib/logger.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js";
import placesDetail from '../routes/placesCanonical.js';
import trailsDetail from '../routes/trails.js';
import outingDetail from '../routes/roamOutings.js';
import { createDiscoveryMenuShadow, createEventMenuShadow } from "../lib/masterRanking/reader.js";
import type { MasterRankingShadow } from "../lib/masterRanking/shadow.js";
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { recordTitle, titleHistoryTables, verifyTitleHistory } from './helpers/trailTitleReview.js';
import { openRaceFixture, raceDatabaseConfigured } from './helpers/nativeTrailFixture.js';
import { PGlite } from '@electric-sql/pglite';
import { discoveryMenuOwnerSchema, eventMenuOwnerSchema, installMenuSources } from './helpers/eventMenuOwnerSchema.js';
import pulseOwner from '../routes/pulse.js';
import tripsOwner from '../routes/trips.js';
import routeOwner from '../routes/routePlan.js';
import compassOwner from '../routes/compass.js';
import eventsRouter, { checkEventEligibility } from "../routes/events.js";
import adminRouter from "../routes/admin.js";
import * as claimLib from "../lib/eventModerationClaim.js";
import { scanSource } from "../scripts/checkUncheckedSupabaseReads.js";
import { sanitize } from "../scripts/lib/supabaseCallScan.js";
import { makeSchemaStrictClient, type Seed, type Row } from "./helpers/schemaStrictSupabase.js";
import { orPredicate } from "./helpers/postgrestOrFilter.js";
import { projectionKeys, projectRow } from "./helpers/selectProjection.js"; import { invitationRecord } from "./helpers/invitationRecord.js";

const SRC = fileURLToPath(new URL("..", import.meta.url));

// ── people, event, tokens ─────────────────────────────────────────────────────
const HOST   = "a1111111-1111-4111-8111-111111111101";
const COHOST = "a1111111-1111-4111-8111-111111111102";
const ATT    = "a1111111-1111-4111-8111-111111111103"; // a Going attendee
const VIEWER = "a1111111-1111-4111-8111-111111111104"; // the host's friend; no RSVP
const WL     = "a1111111-1111-4111-8111-111111111105"; // waitlisted, holds a live offer
const WL2    = "a1111111-1111-4111-8111-111111111106"; // waitlisted behind them
const OTHER  = "a1111111-1111-4111-8111-111111111107"; // a circle's owner
const ADMIN  = "a1111111-1111-4111-8111-1111111111ad";
const EV     = "b2222222-2222-4222-8222-222222222201";
const DRAFT  = "c3333333-3333-4333-8333-333333333301";
const JR     = "c3333333-3333-4333-8333-333333333302";
const INV    = "c3333333-3333-4333-8333-333333333303";
const REM    = "c3333333-3333-4333-8333-333333333304";
const TRIP   = "c3333333-3333-4333-8333-333333333305";
const COL    = "c3333333-3333-4333-8333-333333333306";
const LINK   = "c3333333-3333-4333-8333-333333333307";
const FIXTURE_SESSION = "a1111111-1111-4111-8111-111111111199";
const scopedViewer = "fixture." + Buffer.from(JSON.stringify({ session_id: FIXTURE_SESSION })).toString("base64url") + ".fixture";
const TOKENS: Record<string, string> = { [scopedViewer]: VIEWER, host: HOST, cohost: COHOST, att: ATT, viewer: VIEWER, wl: WL, admin: ADMIN };
const FAIL = { message: "simulated read failure", code: "57014" };
const at = (n: number) => new Date(Date.UTC(2026, 9, 4, 0, 0, n)).toISOString();
const FUTURE = new Date(Date.now() + 3 * 86_400_000).toISOString();

function world(): Seed {
  const person = (id: string, handle: string) => ({ id, handle, username: handle, name: handle, display_name: handle, role: "user", account_status: "active", created_at: at(0), expo_push_token: `ExponentPushToken[${handle}]`, verified: true, date_of_birth: "1990-01-01" });
  return {
    profiles: [person(HOST, "host"), person(COHOST, "cohost"), person(ATT, "att"), person(VIEWER, "viewer"), person(WL, "wl"), person(WL2, "wl2"), person(OTHER, "other"), { ...person(ADMIN, "admin"), role: "admin" }],
    admin_access_log: [], moderation_actions: [], reports: [], report_evidence: [], compass_settings: [],
    user_account_states: [], profile_privacy_settings: [], identity_verifications: [],
    blocks: [],
    user_friendships: [{ user_a: VIEWER, user_b: HOST, created_at: at(1) }],
    user_follows: [{ follower_id: VIEWER, following_id: HOST, created_at: at(1) }],
    compass_user_preferences: [],
    feature_flags: ["events_enabled", "events_waitlist_enabled", "events_chat_enabled", "push_notifications_enabled"].map((flag) => ({ flag, enabled: true })),
    events: [{
      id: EV, host_id: HOST, title: "Night market", description: null, state: "open", visibility: "public", city: "Tokyo", country: "JP",
      location_name: "Ameyoko", location_lat: 35.7, location_lng: 139.77, starts_at: FUTURE, ends_at: null, chat_enabled: true, chat_thread_id: null,
      waitlist_enabled: true, max_attendees: null, going_count: 7, waitlist_count: 2, avg_rating: 4.5, review_count: 3, rsvp_closed: false, verified_only: false,
      trust_score_min: null, age_min: null, age_max: null, circle_id: null, trip_id: null, attendee_comments_enabled: true, show_exact_location: true,
      price_type: null, price_url: null, ticket_url: null, featured: false, created_at: at(10), updated_at: at(10),
    }],
    event_roles: [{ event_id: EV, user_id: COHOST, role: "co_host", created_at: at(2) }],
    event_rsvps: [{ event_id: EV, user_id: ATT, status: "going", created_at: at(3), updated_at: at(3) }],
    event_waitlist: [
      { event_id: EV, user_id: WL, position: 1, offer_expires_at: FUTURE, created_at: at(4) },
      { event_id: EV, user_id: WL2, position: 2, offer_expires_at: null, created_at: at(5) },
    ],
    event_attendee_states: [{ event_id: EV, user_id: ATT, checked_in_at: at(6), confirmed_at: at(7), created_at: at(6), updated_at: at(7) }],
    event_join_requests: [{ id: JR, event_id: EV, user_id: VIEWER, status: "pending", message: null, created_at: at(8) }],
    event_invites: [{ id: INV, event_id: EV, inviter_id: HOST, invitee_id: VIEWER, status: "pending", created_at: at(8), updated_at: at(8) }],
    event_cohosts: [{ id: "c3333333-3333-4333-8333-333333333308", event_id: EV, user_id: COHOST, permissions: { manage_rsvps: true }, added_by: HOST, added_at: at(2) }],
    event_saves: [{ event_id: EV, user_id: VIEWER, saved_at: at(9) }],
    event_share_links: [{ id: LINK, event_id: EV, creator_id: HOST, token: "share-token-1234", use_count: 0, max_uses: null, expires_at: null, created_at: at(9) }],
    event_drafts: [{ id: DRAFT, host_id: HOST, data: { title: "Draft night" }, last_saved_at: at(9), created_at: at(9) }],
    event_reminders: [{ id: REM, event_id: EV, user_id: VIEWER, remind_at: FUTURE, note: null, sent: false, created_at: at(9) }],
    event_reviews: [], event_posts: [], event_media: [], event_updates: [], event_activity_log: [invitationRecord({ id: INV, event_id: EV, inviter_id: HOST, invitee_id: VIEWER })], event_reports: [], event_attendees: [], event_agenda_items: [],
    collections: [{ id: COL, owner_id: VIEWER, name: "Saved", is_default: true, created_at: at(1), updated_at: at(1) }],
    collection_items: [{ id: "c3333333-3333-4333-8333-333333333309", collection_id: COL, entity_type: "event", entity_id: EV, saved_at: at(9) }],
    circle_memberships: [],
    trip_members: [{ trip_id: TRIP, user_id: VIEWER, role: "member", status: "accepted", created_at: at(1) }],
    trips: [{ id: TRIP, owner_id: VIEWER, title: "Tokyo", destination_city: "Tokyo", start_date: null, end_date: null, created_at: at(1) }],
    trust_profiles: [], trust_events: [], notifications: [], passport_memories: [], message_threads: [], message_thread_members: [], messages: [], trip_plan_items: [],
  };
}
const ev = (s: Seed) => s.events!.find((e) => e.id === EV)!;

// ── the double ────────────────────────────────────────────────────────────────
type Call = [string, unknown[]];
type Answer = { data: unknown; error: unknown; count?: unknown };
/** Fail matching READ statements of `table` (all of them unless `when` narrows; `times` caps how many). */
interface Fault { table: string; when?: (calls: Call[]) => boolean; times?: number }
/** Replace one statement's answer (after its schema check); null = run it for real. */
type Override = (calls: Call[]) => Answer | null | undefined;

const selectOf = (calls: Call[]) => String(calls.find(([m]) => m === "select")?.[1]?.[0] ?? "");
const has = (calls: Call[], m: string, ...args: unknown[]) => calls.some(([n, a]) => n === m && args.every((x, i) => JSON.stringify(a[i]) === JSON.stringify(x)));
const isWriteCalls = (calls: Call[]) => calls.some(([m]) => m === "update" || m === "insert" || m === "upsert" || m === "delete");
const sel = (s: string) => (calls: Call[]) => selectOf(calls) === s;

function install(seed: Seed, o: { faults?: Fault[]; overrides?: Record<string, Override>; rpc?: (fn:string,args:Record<string,unknown>) => Promise<{data:unknown;error:unknown}> } = {}) {
  const strict = makeSchemaStrictClient(seed);
  const statements: Array<{ table: string; calls: Call[]; faulted: boolean }> = [];
  const faults = (o.faults ?? []).map((f) => ({ ...f, left: f.times ?? Infinity }));
  const from = (table: string) => {
    const b = strict.from(table);
    const st = { table, calls: [] as Call[], faulted: false };
    statements.push(st);
    const calls = st.calls;
    for (const m of ["select", "eq", "neq", "in", "is", "not", "gt", "gte", "lt", "lte", "order", "ilike", "like", "update", "upsert", "insert", "delete"]) {
      const orig = b[m];
      b[m] = (...args: unknown[]) => { calls.push([m, args]); return orig(...args); };
    }
    let orPred: ((r: Row) => boolean) | null = null;
    let lim: number | null = null;
    let rng: [number, number] | null = null;
    // `.or()` narrows on columns the select list may not carry (blocks: select blocker_id, or on blocked_id),
    // so the statement is re-selected whole (its columns were already checked) and projected after the filter.
    const origSelect = b.select;
    b.or = (expr: string) => { calls.push(["or", [expr]]); const before = orPred, one = orPredicate(expr); orPred = (r) => (!before || before(r)) && one(r); origSelect("*"); return b; };
    b.range = (lo: number, hi: number) => { calls.push(["range", [lo, hi]]); rng = [lo, hi]; return b; };
    b.limit = (n: number) => { calls.push(["limit", [n]]); lim = n; return b; };
    const origThen = b.then;
    const runList = () => new Promise<Answer>((res, rej) => origThen(res, rej));
    const post = (a: Answer): Answer => {
      if (!Array.isArray(a?.data) || isWriteCalls(calls)) return a;
      let rows = a.data as Row[];
      if (orPred) { rows = rows.filter(orPred); const keys = projectionKeys(selectOf(calls)); if (keys) rows = rows.map((r) => projectRow(r, keys) as Row); }
      if (rng) rows = rows.slice(rng[0], rng[1] + 1);
      if (lim !== null) rows = rows.slice(0, lim);
      return { ...a, data: rows };
    };
    const pgrst116 = (n: number) => ({ data: null, error: { code: "PGRST116", message: `JSON object requested, ${n} rows returned` } });
    const exec = async (kind: "list" | "maybe" | "single"): Promise<Answer> => {
      if (kind !== "list") calls.push([kind === "maybe" ? "maybeSingle" : "single", []]);
      if (!isWriteCalls(calls)) {
        const f = faults.find((x) => x.table === table && x.left > 0 && (!x.when || x.when(calls)));
        if (f) { f.left--; st.faulted = true; return { data: null, error: FAIL, count: null }; }
      }
      const ov = o.overrides?.[table]?.(calls);
      if (ov) return ov;
      const a = post(await runList());
      if (kind === "list" || a.error || a.data === null) return kind === "list" ? a : { data: a.data, error: a.error };
      const rows = a.data as Row[];
      if (kind === "maybe") return rows.length > 1 ? pgrst116(rows.length) : { data: rows[0] ?? null, error: null };
      return rows.length === 1 ? { data: rows[0], error: null } : pgrst116(rows.length);
    };
    b.then = (onF: any, onR: any) => exec("list").then(onF, onR);
    b.maybeSingle = () => exec("maybe");
    b.single = () => exec("single");
    return b;
  };
  const client = {
    from,
    rpc: o.rpc ?? (() => Promise.resolve({ data: null, error: { message: "no rpc in this double" } })),
    auth: { getUser: async (token: string) => (TOKENS[token] ? { data: { user: { id: TOKENS[token] } }, error: null } : { data: { user: null }, error: { message: "bad token", status: 401 } }) },
  };
  installEventManagerRpc(client, HOST);
  _setTestClient(client, true);
  _setTestServiceClient(client as any);
  return { seed, strict, statements, faulted: () => statements.filter((s) => s.faulted).map((s) => s.table) };
}
type Rig = ReturnType<typeof install>;
const writesTo = (d: Rig, table: string) => d.strict.writes.filter((w) => w.table === table);

// ── the server, the logs, the pushes ──────────────────────────────────────────
let server: http.Server;
let base = "";
const logs: Array<{ level: string; msg: string }> = []; const comparisons = { started: 0, ended: 0 }; // each accepted whole-Trail review starts one after its reply; only one may run at a time
const pushes: unknown[] = [];
const origLogger = { warn: logger.warn, error: logger.error };
const app = express();
before(async () => {
  (logger as any).warn = (o: unknown, m?: string) => { logs.push({ level: "warn", msg: String(m ?? o) }); };
  (logger as any).error = (o: unknown, m?: string) => { logs.push({ level: "error", msg: String(m ?? o) }); };
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const cap = (level: string) => (o: unknown, m?: string) => { logs.push({ level, msg: String(m ?? o) }); };
    req.log = { error: cap("error"), warn: cap("warn"), info(data:{outcome?:string},message?:string) {
      if (message==='Whole Trail proposal review') { comparisons.started++; logs.push({level:'info',msg:'whole '+data.outcome}); } else if (message?.startsWith('Whole Trail ')) comparisons.ended++;
      if (message==='Whole Trail optional comparison') logs.push({level:'info',msg:JSON.stringify(data)});
    }, debug() {} };
    next();
  });
  app.use(tripsOwner,pulseOwner,routeOwner,compassOwner,placesDetail,trailsDetail,outingDetail);
  app.use(adminRouter);
  app.use(eventsRouter);
  app.use(globalErrorHandler);
  server = http.createServer(app); server.keepAliveTimeout = 0; // building a PostgreSQL in this process can take longer than an idle connection is kept (5 s), and the next request would be reset
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  (logger as any).warn = origLogger.warn;
  (logger as any).error = origLogger.error;
  _setTestClient(null, false);
  _setTestServiceClient(null);
});
beforeEach(() => {
  _resetRateLimit();
  logs.length = 0;
  pushes.length = 0;
  _setTestFetch((async (_u: any, init: any) => { pushes.push(JSON.parse(String(init?.body ?? "null"))); return new Response(JSON.stringify({ data: (JSON.parse(String(init?.body ?? "[]")) as any[]).map(() => ({ status: "ok" })) }), { status: 200, headers: { "content-type": "application/json" } }); }) as any);
});
afterEach(() => _setTestFetch(null));

async function call(method: string, path: string, token: string, body?: unknown, extraHeaders:Record<string,string>={}) {
  const r = await fetch(`${base}${path}`, { method, headers: { ...extraHeaders, authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text();
  let parsed: any; try { parsed = JSON.parse(raw); } catch { parsed = raw; }
  return { status: r.status, body: parsed, raw, etag:r.headers.get('etag'), cacheControl:r.headers.get('cache-control') };
}
/** Fire-and-forget work the route started after answering. */
const settle = () => new Promise((r) => setTimeout(r, 60)); _setTripsWorkerLimitForTest(60_000); // these cases are about the comparison, not about how fast Python starts
const logged = (re: RegExp, level?: string) => logs.some((l) => re.test(l.msg) && (!level || l.level === level));

/** (a)/(b): refused — 503 degraded_unavailable, retryable, naming the input that could not be read. */
function assertRefused(r: { status: number; body: any; raw: string }, input?: RegExp) {
  assert.equal(r.status, 503, r.raw);
  assert.equal(r.body?.error, "degraded_unavailable", r.raw);
  assert.equal(r.body?.retryable, true, r.raw);
  if (input) assert.match(String(r.body?.message), input, r.raw);
}
/** A list route's primary read: answered as its sibling reads are (500 db_error). */
function assertDbError(r: { status: number; body: any; raw: string }) {
  assert.equal(r.status, 500, r.raw);
  assert.equal(r.body?.error, "db_error", r.raw);
}

const evRead = (s: string) => ({ table: "events", when: sel(s) });
const rsvpOf = (userId: string) => ({ table: "event_rsvps", when: (c: Call[]) => has(c, "eq", "user_id", userId) && has(c, "eq", "event_id", EV) });

// ═════════════════════════════════════════════════════════════════════════════
describe("A. the feed, the city / nearby / search / circles / near-trip / following lists, and the personal lists", () => {
  it("RED before: GET /events — an unread friendship is 503, not a feed with the friends-only event silently missing", async () => {
    const s = world(); ev(s).visibility = "friends_only";
    install(world2(s));
    const control = await call("GET", "/events", "viewer");
    assert.equal(control.status, 200, control.raw);
    assert.deepEqual(control.body.events.map((e: any) => e.id), [EV], "control: a friend sees the friends-only event");
    install(world2(s), { faults: [{ table: "user_friendships" }] });
    assertRefused(await call("GET", "/events", "viewer"), /user_friendships/);
  });

  it("RED before: GET /events — an unread own RSVP is 503, not `myRsvp: null`", async () => {
    const s = world(); s.event_rsvps!.push({ event_id: EV, user_id: VIEWER, status: "going", created_at: at(3), updated_at: at(3) });
    install(s, { faults: [{ table: "event_rsvps", when: (c) => selectOf(c) === "event_id, status" }] });
    assertRefused(await call("GET", "/events", "viewer"), /event_rsvps/);
  });

  it("GREEN before (CONTROL): GET /events — a readable saved state is served (`isSaved: true` for the viewer's bookmark)", async () => {
    install(world());
    const r = await call("GET", "/events", "viewer");
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.events[0].isSaved, true);
  });

  it("RED before: GET /events (c) — an unread collections list serves `isSaved: null` (unknown), never false; the feed is KEPT, and LOGGED", async () => {
    install(world(), { faults: [{ table: "collections" }] });
    const r = await call("GET", "/events", "viewer");
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(r.body.events.map((e: any) => e.id), [EV], "the feed is kept");
    assert.strictEqual(r.body.events[0].isSaved, null, "unknown, not false");
    assert.ok(logged(/saved state unreadable — isSaved served as null/, "warn"), JSON.stringify(logs));
  });

  it("RED before: GET /events (c) — unread collection items likewise serve `isSaved: null`, never false", async () => {
    install(world(), { faults: [{ table: "collection_items" }] });
    const r = await call("GET", "/events", "viewer");
    assert.equal(r.status, 200, r.raw);
    assert.strictEqual(r.body.events[0].isSaved, null);
  });

  it("RED before: GET /events — verified-only gate: an unread profile is 503, not the event silently hidden", async () => {
    const s = world(); ev(s).verified_only = true;
    s.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
    install(s, { faults: [{ table: "profiles", when: sel("verified, date_of_birth") }] });
    assertRefused(await call("GET", "/events", "viewer"), /profiles/);
  });

  it("RED before: GET /events (c) — unread live going counts serve the STORED going_count (7), never 0, and say so", async () => {
    install(world(), { faults: [{ table: "event_rsvps", when: (c) => selectOf(c) === "event_id" && has(c, "eq", "status", "going") }] });
    const r = await call("GET", "/events", "viewer");
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.events[0].goingCount, 7, "the stored counter, not a count of nothing");
    assert.ok(logged(/live going counts unreadable/, "warn"), JSON.stringify(logs));
  });

  it("RED before: GET /events (c) — unread host profiles and follows degrade the card / ranking and are LOGGED", async () => {
    install(world(), { faults: [{ table: "profiles", when: sel("id, name, handle, avatar_url") }, { table: "user_follows" }] });
    const r = await call("GET", "/events", "viewer");
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.events[0].hostName, null);
    assert.ok(logged(/host profiles unreadable/, "warn") && logged(/follows unreadable/, "warn"), JSON.stringify(logs));
  });

  it("RED before: GET /events/city/:city — an unreadable blocks table is 503, not the event silently dropped", async () => {
    install(world(), { faults: [{ table: "blocks" }] });
    assertRefused(await call("GET", "/events/city/Tokyo", "viewer"), /blocks/);
  });

  it("RED before: GET /events/city/:city — an unread staff role (eligibility) is 503, not a co-host judged by the viewer gates", async () => {
    install(world(), { faults: [{ table: "event_roles", when: (c) => has(c, "in", "role", ["co_host", "moderator"]) }] });
    assertRefused(await call("GET", "/events/city/Tokyo", "cohost"), /eligibility/);
  });

  it("RED before: GET /events/city/:city — an unread friendship is 503, not the friends-only event silently dropped", async () => {
    const s = world(); ev(s).visibility = "friends_only";
    install(world2(s));
    const control = await call("GET", "/events/city/Tokyo", "viewer");
    assert.deepEqual(control.body.events.map((e: any) => e.id), [EV], "control: a friend sees it");
    install(world2(s), { faults: [{ table: "user_friendships" }] });
    assertRefused(await call("GET", "/events/city/Tokyo", "viewer"), /user_friendships/);
  });

  it("RED before: GET /events/nearby — an unread friendship is 503, not the friends-only event silently dropped", async () => {
    const s = world(); ev(s).visibility = "friends_only";
    install(s, { faults: [{ table: "user_friendships" }] });
    assertRefused(await call("GET", "/events/nearby?lat=35.7&lng=139.77", "viewer"), /user_friendships/);
  });

  it("RED before: GET /events/search — an unread events table is 500 db_error, not \"no events match\"", async () => {
    install(world(), { faults: [{ table: "events" }] });
    assertDbError(await call("GET", "/events/search?q=Night", "viewer"));
  });

  it("GREEN before (CONTROL): GET /events/search finds the event when everything reads", async () => {
    install(world());
    const r = await call("GET", "/events/search?q=Night", "viewer");
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(r.body.events.map((e: any) => e.id), [EV]);
  });

  it("RED before: GET /events/circles — an unread membership is 503, not the viewer's own circle only", async () => {
    install(world(), { faults: [{ table: "circle_memberships" }] });
    assertRefused(await call("GET", "/events/circles", "viewer"), /circle_memberships/);
  });

  it("RED before: GET /events/near-trip/:tripId — an unread trip membership is 503, not 403 \"must be a trip member\"", async () => {
    install(world(), { faults: [{ table: "trip_members" }] });
    assertRefused(await call("GET", `/events/near-trip/${TRIP}`, "viewer"), /trip_members/);
  });

  it("RED before: GET /events/following — an unread follows list is 500 db_error, not `events: []`", async () => {
    install(world(), { faults: [{ table: "user_follows" }] });
    assertDbError(await call("GET", "/events/following", "viewer"));
  });

  it("RED before: GET /events/following — an unreadable view-access input is 503, not the event silently skipped", async () => {
    const s = world(); ev(s).visibility = "friends_only";
    install(s, { faults: [{ table: "user_friendships" }] });
    assertRefused(await call("GET", "/events/following", "viewer"), /user_friendships/); // the list is judged in one batch now, and says which input it could not read
  });

  it("RED before: GET /events/me — an unread hosted list is 500 db_error, not \"no events\"", async () => {
    install(world(), { faults: [{ table: "events" }] });
    assertDbError(await call("GET", "/events/me", "host"));
  });

  it("RED before: GET /events/joined — an unread RSVP list is 500 db_error, not \"no events\"", async () => {
    install(world(), { faults: [{ table: "event_rsvps" }] });
    assertDbError(await call("GET", "/events/joined", "att"));
  });

  it("RED before: GET /events/saved — an unread saves list is 500 db_error, not \"nothing saved\"", async () => {
    install(world(), { faults: [{ table: "event_saves" }] });
    assertDbError(await call("GET", "/events/saved", "viewer"));
  });

  it("RED before: GET /events/invites — an unread events table is 500 db_error, not `event: null` on the invite", async () => {
    install(world(), { faults: [{ table: "events" }] });
    assertDbError(await call("GET", "/events/invites", "viewer"));
  });

  it("RED before: GET /events/requests — an unread events table is 500 db_error, not `event: null` on the request", async () => {
    install(world(), { faults: [{ table: "events" }] });
    assertDbError(await call("GET", "/events/requests", "viewer"));
  });
});

/** A fresh copy of a seed (each install mutates its seed). */
function world2(s: Seed): Seed { return JSON.parse(JSON.stringify(s)); }

// ═════════════════════════════════════════════════════════════════════════════
describe("B. drafts and the share-link preview", () => {
  it("RED before: PATCH /events/drafts/:id — an unread draft is 503, not 404; nothing written", async () => {
    const d = install(world(), { faults: [{ table: "event_drafts" }] });
    assertRefused(await call("PATCH", `/events/drafts/${DRAFT}`, "host", { title: "x" }), /event_drafts/);
    assert.equal(writesTo(d, "event_drafts").length, 0);
  });

  it("draft identity comes from the row even when saved data includes a stale ID", async () => {
    const s = world();
    s.event_drafts![0]!.data = { id: EV, title: "Edited walk", updatedAt: at(10) };
    install(s);
    const result = await call("GET", "/events/drafts", "host");
    assert.equal(result.status, 200, result.raw);
    assert.equal(result.body.drafts[0].id, DRAFT);
    assert.equal(result.body.drafts[0].updatedAt, at(9));
    assert.equal(result.body.drafts[0].title, "Edited walk");
    assert.equal(result.cacheControl, "private, no-store");
  });

  for (const mode of ["failed", "no match", "stale", "malformed", "racing edit", "owner change", "acknowledged"] as const) {
    it(`draft discard checks the displayed version and write receipt — ${mode}`, async () => {
      const s = world();
      const d = install(s, { overrides: { event_drafts: calls => {
        if (!has(calls, "delete")) return null;
        if (mode === "failed") return { data: null, error: FAIL };
        if (mode === "no match") return { data: [], error: null };
        if (mode === "racing edit") s.event_drafts![0]!.last_saved_at = at(10);
        if (mode === "owner change") s.event_drafts![0]!.host_id = OTHER;
        return null;
      } } });
      const revision = mode === "malformed" ? "not-a-time" : mode === "stale" ? at(8) : at(9);
      const result = await call("DELETE", `/events/drafts/${DRAFT}`, "host", undefined, { "x-event-draft-revision": revision });
      const expected = mode === "acknowledged" ? 200 : mode === "failed" ? 500 : mode === "malformed" ? 400 : 409;
      assert.equal(result.status, expected, result.raw);
      assert.equal(d.seed.event_drafts!.length, expected === 200 ? 0 : 1);
      if (expected === 200) assert.deepEqual(result.body, { ok: true });
      else assert.notEqual(result.body.ok, true);
    });
  }

  it("RED before: DELETE /events/drafts/:id — an unread draft is 503, not 404; the draft is still there", async () => {
    const d = install(world(), { faults: [{ table: "event_drafts" }] });
    assertRefused(await call("DELETE", `/events/drafts/${DRAFT}`, "host"), /event_drafts/);
    assert.equal(d.seed.event_drafts!.length, 1);
  });

  it("RED before: POST /events/drafts/:id/publish — an unread draft is 503, not 404; no event created", async () => {
    const d = install(world(), { faults: [{ table: "event_drafts" }] });
    assertRefused(await call("POST", `/events/drafts/${DRAFT}/publish`, "host", {}), /event_drafts/);
    assert.equal(writesTo(d, "events").length, 0);
  });

  it("RED before: GET /events/share-link/:token/preview — an unread link is 503, not 404", async () => {
    install(world(), { faults: [{ table: "event_share_links" }] });
    assertRefused(await call("GET", "/events/share-link/share-token-1234/preview", "viewer"), /event_share_links/);
  });

  it("RED before: share-link preview — an unread event is 503, not 404; the link's use is not counted", async () => {
    const d = install(world(), { faults: [{ table: "events" }] });
    assertRefused(await call("GET", "/events/share-link/share-token-1234/preview", "viewer"), /events/);
    assert.equal(d.seed.event_share_links![0].use_count, 0);
  });

  it("RED before: share-link preview — an unreadable blocks table is 503, not 404", async () => {
    install(world(), { faults: [{ table: "blocks" }] });
    assertRefused(await call("GET", "/events/share-link/share-token-1234/preview", "viewer"), /blocks/);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
describe("C. GET /events/:id", () => {
  it("event bookmark belongs to the viewer, independently of a collection entry", async () => {
    const seed = world();
    seed.collection_items = [];
    install(seed);
    const detail = await call("GET", `/events/${EV}`, "viewer");
    assert.equal(detail.cacheControl, "private, no-store");
    assert.equal(detail.body.isSaved, true);
    assert.equal((await call("GET", `/events/${EV}`, "att")).body.isSaved, false);
  });

  it("unreadable event bookmark leaves the detail available and the bookmark unknown", async () => {
    install(world(), { faults: [{ table: "event_saves" }] });
    const detail = await call("GET", `/events/${EV}`, "viewer");
    assert.equal(detail.status, 200);
    assert.equal(detail.body.isSaved, null);
  });

  it("failed event bookmark removal never acknowledges success", async () => {
    install(world(), { overrides: { event_saves: calls => has(calls,"delete") ? { data:null, error:FAIL } : null } });
    const result = await call("DELETE", `/events/${EV}/save`, "viewer");
    assert.equal(result.status, 500);
    assert.equal(result.body.saved, undefined);
  });

  it("GREEN before (CONTROL): the detail answers with live counts when everything reads", async () => {
    install(world());
    const r = await call("GET", `/events/${EV}`, "att");
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.counts.going, 1);
    assert.equal(r.body.myRsvp, "going");
    assert.equal(r.body.waitlistCount, 2);
  });

  it("GREEN before (CONTROL): a missing event is still 404, not 503", async () => {
    install(world());
    const r = await call("GET", "/events/b2222222-2222-4222-8222-2222222222ff", "viewer");
    assert.equal(r.status, 404, r.raw);
  });

  it("RED before: an unread event row is 503, not 404", async () => {
    install(world(), { faults: [evRead("*")] });
    assertRefused(await call("GET", `/events/${EV}`, "viewer"), /events/);
  });

  it("RED before: an unreadable blocks table is 503, not 404", async () => {
    install(world(), { faults: [{ table: "blocks" }] });
    assertRefused(await call("GET", `/events/${EV}`, "viewer"), /blocks/);
  });

  it("RED before: a friends-only event whose friendship cannot be read is 503, not the locked sentinel", async () => {
    const s = world(); ev(s).visibility = "friends_only";
    install(s, { faults: [{ table: "user_friendships" }] });
    assertRefused(await call("GET", `/events/${EV}`, "viewer"), /view access/);
  });

  it("RED before: an unread ban role (eligibility) is 503, not 404", async () => {
    install(world(), { faults: [{ table: "event_roles", when: (c) => has(c, "eq", "role", "banned") }] });
    assertRefused(await call("GET", `/events/${EV}`, "viewer"), /eligibility/);
  });

  it("RED before: the attendee's own unread RSVP is 503, not `myRsvp: null` and a hidden attendee list", async () => {
    install(world(), { faults: [{ table: "event_rsvps", when: (c) => selectOf(c) === "status" && has(c, "eq", "user_id", ATT) }] });
    assertRefused(await call("GET", `/events/${EV}`, "att"), /event_rsvps/);
  });

  it("RED before: an unread waitlist is 503, not `waitlistCount: 0`", async () => {
    install(world(), { faults: [{ table: "event_waitlist", when: (c) => selectOf(c) === "user_id" }] });
    assertRefused(await call("GET", `/events/${EV}`, "att"), /event_waitlist/);
  });

  it("RED before: (c) an unread host profile serves the detail without the host card, LOGGED", async () => {
    install(world(), { faults: [{ table: "profiles", when: (c) => selectOf(c) === "id, handle, name, avatar_url" && has(c, "eq", "id", HOST) }] });
    const r = await call("GET", `/events/${EV}`, "att");
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.host, null);
    assert.ok(logged(/host profile unreadable/, "warn"), JSON.stringify(logs));
  });
});

// ═════════════════════════════════════════════════════════════════════════════
describe("D. RSVP, join, leave, waitlist", () => {
  it("RED before: POST /events/:id/rsvp — an unread event is 503, not 404; no RSVP written", async () => {
    const d = install(world(), { faults: [evRead("*")] });
    assertRefused(await call("POST", `/events/${EV}/rsvp`, "viewer", { status: "going" }), /events/);
    assert.equal(writesTo(d, "event_rsvps").length, 0);
  });

  it("RED before: rsvp on an invite-only event — an unread join request is 503, not 403 \"requires host approval\"", async () => {
    const s = world(); ev(s).visibility = "invite_only";
    const d = install(s, { faults: [{ table: "event_join_requests" }] });
    assertRefused(await call("POST", `/events/${EV}/rsvp`, "viewer", { status: "going" }), /event_join_requests/);
    assert.equal(writesTo(d, "event_rsvps").length, 0);
  });

  it("RED before: rsvp on a circle event — an unread circle membership is 503, not 403 \"only open to circle members\"", async () => {
    const s = world(); ev(s).visibility = "circle"; ev(s).circle_id = OTHER;
    install(s, { faults: [{ table: "circle_memberships" }] });
    assertRefused(await call("POST", `/events/${EV}/rsvp`, "viewer", { status: "going" }), /circle_memberships/);
  });

  it("RED before: DELETE /events/:id/rsvp — an unread RSVP is 503, not 404 \"No RSVP found\"; the RSVP stays", async () => {
    const d = install(world(), { faults: [rsvpOf(ATT)] });
    assertRefused(await call("DELETE", `/events/${EV}/rsvp`, "att"), /event_rsvps/);
    assert.equal(d.seed.event_rsvps!.filter((r) => r.user_id === ATT).length, 1);
  });

  it("GREEN before (CONTROL): DELETE /events/:id/rsvp with no RSVP is still 404", async () => {
    install(world());
    const r = await call("DELETE", `/events/${EV}/rsvp`, "viewer");
    assert.equal(r.status, 404, r.raw);
  });

  it("RED before: (c) the capacity sync's unread event writes no state and is LOGGED (it returned in silence)", async () => {
    const d = install(world(), { faults: [evRead("state, max_attendees, waitlist_enabled")] });
    const r = await call("DELETE", `/events/${EV}/rsvp`, "att");
    assert.equal(r.status, 200, r.raw);
    assert.ok(!writesTo(d, "events").some((w) => "state" in (w.rows[0] ?? {})), "no state written");
    assert.ok(logged(/event capacity sync: event unreadable/, "warn"), JSON.stringify(logs));
  });

  it("RED before: (c) a promoted waitlister's unread push token: the offer stands, the push is skipped and LOGGED", async () => {
    const s = world(); s.event_waitlist = [{ event_id: EV, user_id: WL2, position: 1, offer_expires_at: null, created_at: at(5) }];
    const d = install(s, { faults: [{ table: "profiles", when: sel("expo_push_token") }] });
    const r = await call("DELETE", `/events/${EV}/rsvp`, "att");
    assert.equal(r.status, 200, r.raw);
    assert.ok(d.seed.event_waitlist![0].offer_expires_at, "the offer was written");
    assert.ok(logged(/push token unreadable — the offer stands/, "warn"), JSON.stringify(logs));
  });

  it("RED before: POST /events/:id/join — an unread event is 503, not 404", async () => {
    install(world(), { faults: [evRead("*")] });
    assertRefused(await call("POST", `/events/${EV}/join`, "viewer"), /events/);
  });

  it("RED before: join a trip event — an unread trip membership is 503, not 403 \"only open to trip members\"", async () => {
    const s = world(); ev(s).visibility = "trip"; ev(s).trip_id = TRIP;
    install(s, { faults: [{ table: "trip_members" }] });
    assertRefused(await call("POST", `/events/${EV}/join`, "viewer"), /trip_members/);
  });

  it("RED before: POST /events/:id/leave — an unread RSVP is 503, not 404; nothing deleted", async () => {
    const d = install(world(), { faults: [rsvpOf(ATT)] });
    assertRefused(await call("POST", `/events/${EV}/leave`, "att"), /event_rsvps/);
    assert.equal(d.seed.event_rsvps!.length, 1);
  });

  it("RED before: POST /events/:id/waitlist — an unread event is 503, not 404", async () => {
    install(world(), { faults: [{ table: "events", when: (c) => selectOf(c).startsWith("state, waitlist_enabled") }] });
    assertRefused(await call("POST", `/events/${EV}/waitlist`, "viewer"), /events/);
  });

  it("RED before: waitlist join — an unreadable blocks table is 503, not 403 \"Cannot join waitlist\"", async () => {
    const s = world(); ev(s).state = "full";
    const d = install(s, { faults: [{ table: "blocks" }] });
    assertRefused(await call("POST", `/events/${EV}/waitlist`, "viewer"), /blocks/);
    assert.equal(writesTo(d, "event_waitlist").length, 0);
  });

  it("RED before: waitlist join — an unread verified flag is 503, not 403 \"for verified users only\"", async () => {
    const s = world(); ev(s).state = "full"; ev(s).verified_only = true;
    s.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
    install(s, { faults: [{ table: "profiles", when: sel("verified") }] });
    assertRefused(await call("POST", `/events/${EV}/waitlist`, "viewer"), /profiles/);
  });

  it("RED before: waitlist join — an unreadable trust profile is 503, not 403 `forbidden` \"temporarily unavailable\"", async () => {
    const s = world(); ev(s).state = "full"; ev(s).trust_score_min = 40;
    s.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
    install(s, { faults: [{ table: "trust_profiles" }] });
    const r = await call("POST", `/events/${EV}/waitlist`, "viewer");
    assert.equal(r.status, 503, r.raw);
    assert.equal(r.body.error, "degraded_unavailable");
  });

  it("RED before: waitlist join — an unreadable age is 503, not 403 `forbidden` with the age-check-unavailable message", async () => {
    const s = world(); ev(s).state = "full"; ev(s).age_min = 21;
    s.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
    const d = install(s, { faults: [{ table: "profiles", when: sel("date_of_birth") }] });
    const r = await call("POST", `/events/${EV}/waitlist`, "viewer");
    assert.equal(r.status, 503, r.raw);
    assert.equal(r.body.error, "degraded_unavailable");
    assert.equal(writesTo(d, "event_waitlist").length, 0);
  });

  it("RED before: waitlist accept on an invite-only event — an unread join request is 503 and the queue place is KEPT (it was deleted, and the next person promoted)", async () => {
    const s = world(); ev(s).visibility = "invite_only";
    const d = install(s, { faults: [{ table: "event_join_requests" }] });
    assertRefused(await call("POST", `/events/${EV}/waitlist/accept`, "wl"), /event_join_requests/);
    assert.ok(d.seed.event_waitlist!.some((w) => w.user_id === WL), "WL's place is still in the queue");
    assert.equal(d.seed.event_waitlist!.find((w) => w.user_id === WL2)!.offer_expires_at, null, "nobody else was offered their seat");
  });

  it("RED before: waitlist accept — an unread queue entry is 503, not 404 \"Not on waitlist\"", async () => {
    install(world(), { faults: [{ table: "event_waitlist", when: sel("position, offer_expires_at") }] });
    assertRefused(await call("POST", `/events/${EV}/waitlist/accept`, "wl"), /event_waitlist/);
  });

  it("RED before: waitlist accept — the post-accept recount that cannot read leaves waitlist_count alone (it wrote 0)", async () => {
    const d = install(world(), { faults: [{ table: "event_waitlist", when: (c) => selectOf(c) === "user_id" && !c.some(([m]) => m === "gt" || m === "is" || m === "order") }] });
    const r = await call("POST", `/events/${EV}/waitlist/accept`, "wl");
    assert.equal(r.status, 200, r.raw);
    const counted = writesTo(d, "events").filter((w) => "waitlist_count" in (w.rows[0] ?? {}));
    assert.ok(counted.every((w) => w.rows[0].waitlist_count === undefined), `waitlist_count written from nothing: ${JSON.stringify(counted)}`);
    assert.ok(logged(/queue recount unreadable/, "warn"), JSON.stringify(logs));
  });

  it("RED before: DELETE /events/:id/waitlist — an unread recount writes no waitlist_count (it wrote 0)", async () => {
    const d = install(world(), { faults: [{ table: "event_waitlist", when: (c) => selectOf(c) === "user_id" && !isWriteCalls(c) }] });
    const r2 = await call("DELETE", `/events/${EV}/waitlist`, "wl");
    assert.equal(r2.status, 200, r2.raw);
    assert.equal(writesTo(d, "events").length, 0, JSON.stringify(writesTo(d, "events")));
    assert.ok(logged(/waitlist leave: recount unreadable/, "warn"), JSON.stringify(logs));
  });
});

// ═════════════════════════════════════════════════════════════════════════════
describe("E. join requests, roles, invites, co-hosts", () => {
  it("RED before: POST /events/:id/requests — an unread event is 503, not 404; no request written", async () => {
    const d = install(world(), { faults: [{ table: "events", when: sel("visibility, state, host_id, title") }] });
    assertRefused(await call("POST", `/events/${EV}/requests`, "viewer", {}), /events/);
    assert.equal(writesTo(d, "event_join_requests").length, 0);
  });

  it("RED before: GET /events/:id/requests — an unread request list is 500 db_error, not \"no requests\"", async () => {
    install(world(), { faults: [{ table: "event_join_requests" }] });
    assertDbError(await call("GET", `/events/${EV}/requests`, "host"));
  });

  it("RED before: PATCH /events/:id/requests/:userId approve — an unread event is 503, not 404; nothing approved", async () => {
    const d = install(world(), { faults: [evRead("*")] });
    assertRefused(await call("PATCH", `/events/${EV}/requests/${VIEWER}`, "host", { action: "approve" }), /events/);
    assert.equal(writesTo(d, "event_join_requests").length, 0);
  });

  it("RED before: POST /events/:id/join-request — an unread event is 503, not 404", async () => {
    install(world(), { faults: [{ table: "events", when: sel("visibility, state, host_id, title") }] });
    assertRefused(await call("POST", `/events/${EV}/join-request`, "viewer", {}), /events/);
  });

  it("RED before: join-requests/:id/approve — an unread request is 503, not 404", async () => {
    install(world(), { faults: [{ table: "event_join_requests" }] });
    assertRefused(await call("POST", `/events/${EV}/join-requests/${JR}/approve`, "host"), /event_join_requests/);
  });

  it("RED before: join-requests/:id/approve — the target's unread ban role is 503, not 403 \"Cannot approve\"", async () => {
    const d = install(world(), { faults: [{ table: "event_roles", when: (c) => has(c, "eq", "role", "banned") }] });
    assertRefused(await call("POST", `/events/${EV}/join-requests/${JR}/approve`, "host"));
    assert.equal(writesTo(d, "event_rsvps").length, 0);
  });

  it("RED before: join-requests/:id/decline — an unread request is 503, not 404", async () => {
    install(world(), { faults: [{ table: "event_join_requests" }] });
    assertRefused(await call("POST", `/events/${EV}/join-requests/${JR}/decline`, "host"), /event_join_requests/);
  });

  it("RED before: join-requests/:id/cancel — an unread request is 503, not 404; nothing deleted", async () => {
    const d = install(world(), { faults: [{ table: "event_join_requests" }] });
    assertRefused(await call("POST", `/events/${EV}/join-requests/${JR}/cancel`, "viewer"), /event_join_requests/);
    assert.equal(d.seed.event_join_requests!.length, 1);
  });

  it("RED before: POST /events/:id/roles ban — an unread event chat is 503 \"recorded, but not removed from the chat\", not ok", async () => {
    const s = world(); ev(s).chat_thread_id = "d4444444-4444-4444-8444-444444444401";
    const d = install(s, { faults: [evRead("chat_thread_id")] });
    const r = await call("POST", `/events/${EV}/roles`, "host", { userId: ATT, role: "banned" });
    assertRefused(r);
    assert.match(r.body.message, /ban was recorded/);
    assert.ok(d.seed.event_roles!.some((x) => x.user_id === ATT && x.role === "banned"), "the ban itself stands");
  });

  it("RED before: roles ban — an unread queue recount leaves waitlist_count alone (it wrote 0)", async () => {
    const d = install(world(), { faults: [{ table: "event_waitlist", when: (c) => selectOf(c) === "user_id" && !c.some(([m]) => m === "gt" || m === "is" || m === "order") && !isWriteCalls(c) }] });
    const r = await call("POST", `/events/${EV}/roles`, "host", { userId: WL2, role: "banned" });
    assert.equal(r.status, 200, r.raw);
    const counted = writesTo(d, "events").filter((w) => "waitlist_count" in (w.rows[0] ?? {}));
    assert.ok(counted.length > 0 && counted.every((w) => w.rows[0].waitlist_count === undefined), JSON.stringify(counted));
  });

  it("RED before: POST /events/:id/invite — an unreadable blocks table is 503, not 403 \"Cannot invite\"; no invite written", async () => {
    const d = install(world(), { faults: [{ table: "blocks" }] });
    assertRefused(await call("POST", `/events/${EV}/invite`, "host", { userId: WL2 }), /blocks/);
    assert.equal(writesTo(d, "event_invites").length, 0);
  });

  it("RED before: invites/:id/accept — an unread invite is 503, not 404", async () => {
    install(world(), { faults: [{ table: "event_invites" }] });
    assertRefused(await call("POST", `/events/${EV}/invites/${INV}/accept`, "viewer"), /event_invites/);
  });

  it("RED before: invites/:id/accept — an unread trust profile is 503, not 403 \"Cannot accept invite\"; the invite stays pending", async () => {
    const s = world(); ev(s).trust_score_min = 40;
    s.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
    const d = install(s, { faults: [{ table: "trust_profiles" }] });
    const r = await call("POST", `/events/${EV}/invites/${INV}/accept`, "viewer");
    assert.equal(r.status, 503, r.raw);
    assert.equal(d.seed.event_invites![0].status, "pending");
  });

  it("RED before: invites/:id/decline — an unread invite is 503, not 404", async () => {
    install(world(), { faults: [{ table: "event_invites" }] });
    assertRefused(await call("POST", `/events/${EV}/invites/${INV}/decline`, "viewer"), /event_invites/);
  });

  it("RED before: GET /events/:id/cohosts — an unread event is 503, not 404", async () => {
    install(world(), { faults: [evRead("host_id, state")] });
    assertRefused(await call("GET", `/events/${EV}/cohosts`, "host"), /events/);
  });

  it("RED before: POST /events/:id/cohosts — an unreadable blocks table is 503, not 403 blocked_user; nothing written", async () => {
    const d = install(world(), { faults: [{ table: "blocks" }] });
    assertRefused(await call("POST", `/events/${EV}/cohosts`, "host", { userId: VIEWER }), /blocks/);
    assert.equal(writesTo(d, "event_cohosts").length, 0);
  });

  it("RED before: PATCH cohost permissions — an unread co-host row is 503, not 404; nothing merged", async () => {
    const d = install(world(), { faults: [{ table: "event_cohosts" }] });
    assertRefused(await call("PATCH", `/events/${EV}/cohosts/${COHOST}/permissions`, "host", { manage_chat: false }), /event_cohosts/);
    assert.equal(writesTo(d, "event_cohosts").length, 0);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
describe("F. attendance, chat, memory, reviews, lifecycle", () => {
  for (const [name, change] of Object.entries({
    "host block": (s: Seed) => { s.blocks = [{ blocker_id: HOST, blocked_id: ATT }]; },
    "attendee block": (s: Seed) => { s.blocks = [{ blocker_id: ATT, blocked_id: HOST }]; },
    "removed circle member": (s: Seed) => { Object.assign(ev(s), { visibility: "circle", circle_id: HOST }); s.circle_memberships = []; },
    "removed trip member": (s: Seed) => { Object.assign(ev(s), { visibility: "trip", trip_id: TRIP }); s.trip_members = []; },
    "withdrawn verification": (s: Seed) => {
      s.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
      ev(s).verified_only = true;
      s.profiles!.find(p => p.id === ATT)!.verified = false;
    },
  })) {
    it("check-in rechecks current access after " + name, async () => {
      const s = world();
      ev(s).starts_at = new Date().toISOString();
      change(s);
      const d = install(s);
      const reply = await call("POST", `/events/${EV}/checkin`, "att");
      assert.equal(reply.status, 404, reply.raw);
      assert.equal(writesTo(d, "event_attendee_states").length, 0);
    });
  }
  it("check-in refuses unread friendship evidence even for a Going participant", async () => {
    const s = world();
    Object.assign(ev(s), { starts_at: new Date().toISOString(), visibility: "friends_only" });
    const d = install(s, { faults: [{ table: "user_friendships" }] });
    assertRefused(await call("POST", `/events/${EV}/checkin`, "att"));
    assert.equal(writesTo(d, "event_attendee_states").length, 0);
  });
  it("RED before: POST /events/:id/checkin — an unread RSVP is 503, not 403 \"must have a Going RSVP\"", async () => {
    install(world(), { faults: [rsvpOf(ATT)] });
    assertRefused(await call("POST", `/events/${EV}/checkin`, "att"), /event_rsvps/);
  });

  it("RED before: POST /events/:id/attendance/:userId — an unread event state is 503, not 403", async () => {
    install(world(), { faults: [evRead("state")] });
    assertRefused(await call("POST", `/events/${EV}/attendance/${ATT}`, "host"), /events/);
  });

  it("RED before: POST /events/:id/noshow/:userId — the target's unread RSVP is 503, not 403", async () => {
    const s = world(); ev(s).state = "started";
    install(s, { faults: [rsvpOf(ATT)] });
    assertRefused(await call("POST", `/events/${EV}/noshow/${ATT}`, "host"), /event_rsvps/);
  });

  it("RED before: GET /events/:id/attendees — unread attendance states are 503, not \"not checked in\"", async () => {
    install(world(), { faults: [{ table: "event_attendee_states" }] });
    assertRefused(await call("GET", `/events/${EV}/attendees`, "host"), /event_attendee_states/);
  });

  it("RED before: POST /events/:id/memory — a Going attendee's unread RSVP is 503, not 403", async () => {
    const s = world(); ev(s).state = "completed";
    install(s, { faults: [rsvpOf(ATT)] });
    assertRefused(await call("POST", `/events/${EV}/memory`, "att"), /event_rsvps/);
  });

  it("RED before: POST /events/:id/memory — an unread event is 503, not 404; no memory written", async () => {
    const d = install(world(), { faults: [evRead("*")] });
    assertRefused(await call("POST", `/events/${EV}/memory`, "host"), /events/);
    assert.equal(writesTo(d, "passport_memories").length, 0);
  });

  it("RED before: POST /events/:id/chat — an unread event is 503, not 404", async () => {
    install(world(), { faults: [evRead("chat_thread_id, chat_enabled, title, host_id, state")] });
    assertRefused(await call("POST", `/events/${EV}/chat`, "host"), /events/);
  });

  it("RED before: POST /events/:id/chat/join — an unread RSVP is 503, not 403", async () => {
    install(world(), { faults: [rsvpOf(ATT)] });
    assertRefused(await call("POST", `/events/${EV}/chat/join`, "att"), /event_rsvps/);
  });

  it("RED before: chat/join — a lost claim whose winning thread cannot be read is 503, not 404 \"Event chat not found\"", async () => {
    const s = world(); ev(s).chat_thread_id = "d4444444-4444-4444-8444-444444444401"; // the winner's thread, already claimed
    let threadReads = 0;
    install(s, {
      overrides: {
        events: (c) => {
          if (selectOf(c) === "chat_thread_id, chat_enabled, state, title, id, host_id, visibility, circle_id, trip_id") return { data: { ...ev(s), chat_thread_id: null }, error: null };
          if (selectOf(c) === "chat_thread_id" && !isWriteCalls(c)) return ++threadReads === 1 ? { data: { chat_thread_id: null }, error: null } : { data: null, error: FAIL };
          return null;
        },
      },
    });
    assertRefused(await call("POST", `/events/${EV}/chat/join`, "att"), /events/);
    assert.ok(logged(/winning thread could not be read/, "error"), JSON.stringify(logs));
  });

  it("RED before: (c) a pinned update's unread event title is pushed as \"Event\" and LOGGED", async () => {
    install(world(), { faults: [evRead("title")] });
    const r = await call("POST", `/events/${EV}/updates`, "host", { body: "Gates open at 6", pinned: true });
    assert.equal(r.status, 201, r.raw);
    await settle();
    assert.ok(logged(/event-update push: title unreadable/, "warn"), JSON.stringify(logs));
  });

  it("RED before: POST /events/:id/reviews — the attendee's unread confirmation is 503, not 403 \"Only confirmed attendees\"", async () => {
    const s = world(); ev(s).state = "completed";
    install(s, { faults: [{ table: "event_attendee_states" }] });
    assertRefused(await call("POST", `/events/${EV}/reviews`, "att", { rating: 5 }), /event_attendee_states/);
  });

  it("RED before: reviews — an unread ratings list does not rewrite avg_rating / review_count (it wrote the one rating and 0)", async () => {
    const s = world(); ev(s).state = "completed";
    const d = install(s, { faults: [{ table: "event_reviews", when: sel("rating") }] });
    const r = await call("POST", `/events/${EV}/reviews`, "att", { rating: 1 });
    assert.equal(r.status, 201, r.raw);
    assert.equal(writesTo(d, "events").filter((w) => "avg_rating" in (w.rows[0] ?? {})).length, 0);
    assert.equal(ev(d.seed).avg_rating, 4.5);
    assert.ok(logged(/ratings unreadable/, "warn"), JSON.stringify(logs));
  });

  it("RED before: GET /events/:id/reviews — an unread event is 503, not 404", async () => {
    install(world(), { faults: [evRead("*")] });
    assertRefused(await call("GET", `/events/${EV}/reviews`, "viewer"), /events/);
  });

  it("RED before: GET /events/:id/reviews — an unreadable view-access input is 503, not 404", async () => {
    const s = world(); ev(s).visibility = "friends_only";
    install(s, { faults: [{ table: "user_friendships" }] });
    assertRefused(await call("GET", `/events/${EV}/reviews`, "viewer"), /view access/);
  });

  it("RED before: POST /events/:id/publish — an unread event is 503, not 404; nothing published", async () => {
    const s = world(); ev(s).state = "draft";
    const d = install(s, { faults: [evRead("*")] });
    assertRefused(await call("POST", `/events/${EV}/publish`, "host"), /events/);
    assert.equal(ev(d.seed).state, "draft");
  });

  it("RED before: publish — an unread \"prior event\" awards NO first-event trust bonus (it awarded one to a veteran host)", async () => {
    const s = world(); ev(s).state = "draft";
    const d = install(s, { faults: [{ table: "events", when: (c) => selectOf(c) === "id" && has(c, "eq", "state", "open") }] });
    const r = await call("POST", `/events/${EV}/publish`, "host");
    assert.equal(r.status, 200, r.raw);
    await settle();
    assert.equal(writesTo(d, "trust_events").filter((w) => w.rows[0]?.event_type === "first_event_hosted").length, 0);
    assert.ok(logged(/first_event_hosted: prior-event check unavailable/, "warn"), JSON.stringify(logs));
  });

  it("RED before: POST /events/:id/postpone — an unread event is 503, not 404", async () => {
    install(world(), { faults: [evRead("title, state")] });
    assertRefused(await call("POST", `/events/${EV}/postpone`, "host", {}), /events/);
  });

  it("RED before: POST /events/:id/complete — an unread event is 503, not 404", async () => {
    install(world(), { faults: [evRead("state, title, host_id")] });
    assertRefused(await call("POST", `/events/${EV}/complete`, "host"), /events/);
  });

  it("RED before: (c) complete — unread check-ins skip the attendee awards and are LOGGED (they were skipped in silence)", async () => {
    const s = world(); ev(s).state = "started";
    install(s, { faults: [{ table: "event_attendee_states" }] });
    const r = await call("POST", `/events/${EV}/complete`, "host");
    assert.equal(r.status, 200, r.raw);
    await settle();
    assert.ok(logged(/complete: check-ins unreadable/, "warn"), JSON.stringify(logs));
  });

  it("RED before: POST /events/:id/close-rsvps — an unread event is 503, not 404; nothing written", async () => {
    const d = install(world(), { faults: [evRead("id")] });
    assertRefused(await call("POST", `/events/${EV}/close-rsvps`, "host"), /events/);
    assert.equal(writesTo(d, "events").length, 0);
  });

  it("RED before: POST /events/:id/reopen-rsvps — an unread event is 503, not 404; nothing written", async () => {
    const d = install(world(), { faults: [evRead("id")] });
    assertRefused(await call("POST", `/events/${EV}/reopen-rsvps`, "host"), /events/);
    assert.equal(writesTo(d, "events").length, 0);
  });

  it("RED before: DELETE /events/:id/attendees/:userId — an unread chat lookup answers chatRemoved: false (a retry would promote a second waitlister), LOGGED", async () => {
    const s = world(); ev(s).chat_thread_id = "d4444444-4444-4444-8444-444444444401";
    install(s, { faults: [evRead("chat_thread_id")] });
    const r = await call("DELETE", `/events/${EV}/attendees/${ATT}`, "host");
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(r.body, { ok: true, chatRemoved: false });
    assert.ok(logged(/they were not removed from it/, "error"), JSON.stringify(logs));
  });
});

// ═════════════════════════════════════════════════════════════════════════════
describe("Saved events and direct trip adds use current access", () => {
  const write = (action: string, receipt?: string) =>
    call("POST", `/events/${EV}/${action}`, "viewer", { tripId: TRIP },
      receipt === undefined ? {} : { "x-event-menu-response": receipt });
  for (const action of ["save", "add-to-trip"]) {
    for (const value of ["", "invalid", EV + ", " + EV]) {
      it(`${action} refuses a malformed receipt (${value.length} characters) before dispatch`, async () => {
        const d = install(world());
        const result = await write(action, value);
        assert.equal(result.status, 400, result.raw);
        assert.equal(d.strict.writes.length, 0);
      });
    }
    it(`${action} requires a device when acting on a menu`, async () => {
      const d = install(world());
      const result = await write(action, EV);
      assert.equal(result.status, 401, result.raw);
      assert.equal(d.strict.writes.length, 0);
    });
  }
  const changes: Record<string,(s: Seed) => void> = {
    "host block": s => { s.blocks = [{ blocker_id: HOST, blocked_id: VIEWER }]; },
    "viewer block of cohost's host": s => {
      s.blocks = [{ blocker_id: VIEWER, blocked_id: HOST }];
      s.event_roles = [{ event_id: EV, user_id: VIEWER, role: "co_host" }];
    },
    "ban": s => { s.event_roles = [{ event_id: EV, user_id: VIEWER, role: "banned" }]; },
    "lost friendship": s => { ev(s).visibility = "friends_only"; s.user_friendships = []; },
    "invite only": s => { ev(s).visibility = "invite_only"; },
    "circle removal": s => { ev(s).visibility = "circle"; ev(s).circle_id = HOST; },
    "trip removal": s => { ev(s).visibility = "trip"; ev(s).trip_id = TRIP; s.trip_members![0]!.status = "left"; },
    "draft": s => { ev(s).state = "draft"; },
    "verification withdrawal": s => {
      s.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
      ev(s).verified_only = true;
      s.profiles!.find(p => p.id === VIEWER)!.verified = false;
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    for (const action of ["save","add-to-trip","saved"]) it(`${name} bars ${action}`, async () => {
      const s = world();
      change(s);
      const d = install(s);
      if (action === "saved") {
        const result = await call("GET", "/events/saved", "viewer");
        assert.equal(result.status, 200, result.raw);
        assert.deepEqual(result.body.events, []);
        assert.doesNotMatch(result.raw, /Ameyoko|Night market/);
      } else {
        const result = await write(action);
        assert.equal(result.status, 404, result.raw);
      }
      assert.equal(d.strict.writes.length, 0);
    });
  }
  for (const action of ["save", "add-to-trip", "saved"]) {
    it(`${action} refuses an unread block check`, async () => {
      const d = install(world(), { faults: [{ table: "blocks" }] });
      assertRefused(action === "saved" ? await call("GET", "/events/saved", "viewer") : await write(action));
      assert.equal(d.strict.writes.length, 0);
    });
  }
  for (const status of ["left", "removed", "declined", "invited"]) {
    it(`a ${status} membership cannot add a public event to the destination`, async () => {
      const s = world();
      s.trip_members![0]!.status = status;
      const d = install(s);
      const result = await write("add-to-trip");
      assert.equal(result.status, 403, result.raw);
      assert.equal(writesTo(d, "trip_plan_items").length, 0);
    });
  }
  it("permits an independent save and the original owner on a trip without a membership", async () => {
    const s = world();
    s.event_saves = [];
    s.trip_members = [];
    const d = install(s);
    assert.equal((await write("save")).status, 201);
    assert.equal(writesTo(d, "event_saves").length, 1);
    const result = await write("add-to-trip");
    assert.equal(result.status, 201, result.raw);
    assert.equal(writesTo(d, "trip_plan_items").length, 1);
  });
  const status = (ids: string[]) => call("POST", "/events/saved/status", "viewer", { ids });
  it("distinguishes another viewer's bookmark from a withheld card and never returns the private event", async () => {
    const s = world();
    const other = EV.slice(0, -1) + "2", hidden = EV.slice(0, -1) + "3";
    s.events!.push({ ...ev(s), id: other }, { ...ev(s), id: hidden, visibility: "invite_only" });
    s.event_saves!.push({ event_id: other, user_id: HOST, saved_at: at(2) },
      { event_id: hidden, user_id: VIEWER, saved_at: at(4) });
    const d = install(s);
    const result = await status([other, hidden, EV]);
    assert.equal(result.status, 200, result.raw);
    assert.deepEqual(result.body, { bookmarks: [{ id: other, saved: false }, { id: EV, saved: true }] });
    assert.equal(d.strict.writes.length, 0);
    assert.equal((await call("GET", "/events/saved", "viewer")).body.complete, false);
  });
  it("marks only the entire unfiltered first page complete", async () => {
    install(world());
    assert.equal((await call("GET", "/events/saved", "viewer")).body.complete, true);
    assert.equal((await call("GET", "/events/saved?page=2", "viewer")).body.complete, false);
  });
  it("rejects empty, duplicate, malformed and oversized status requests before reading saves", async () => {
    const d = install(world());
    for (const ids of [[], [EV, EV], ["-".repeat(36)], Array.from({ length: 51 }, (_, i) => EV.slice(0,-2) + String(i).padStart(2,"0"))]) {
      assert.equal((await status(ids)).status, 400);
    }
    assert.equal(d.statements.filter(st => st.table === "event_saves").length, 0);
  });
  for (const table of ["event_saves", "events", "event_roles", "event_rsvps", "blocks"]) {
    it("withholds status on unread " + table, async () => {
      install(world(), { faults: [{ table }] });
      const result = await status([EV]);
      assert.ok(result.status >= 500, result.raw);
      assert.equal(result.body.bookmarks, undefined);
    });
  }
  it("batches a full saved page and retains only the current viewer's allowed cards in saved order", async () => {
    const s = world();
    const baseEvent = ev(s);
    s.events = [];
    s.event_saves = [];
    s.circle_memberships = [{ user_id: HOST, other_id: VIEWER }];
    s.event_rsvps = [];
    const expected: string[] = [];
    for (let n = 1; n <= 51; n++) {
      const id = EV.slice(0,-3) + String(n).padStart(3, "0");
      const visibility = ["public","circle","trip","invite_only","friends_only"][n%5]!;
      s.events.push({ ...baseEvent, id, visibility, circle_id: HOST, trip_id: TRIP });
      s.event_saves.push({ event_id:id, user_id: VIEWER, saved_at: at(Math.max(2, n)) });
      if (visibility === "invite_only" && n !== 3) s.event_rsvps.push({ event_id:id, user_id:VIEWER, status:"going" });
      if (n !== 3) expected.unshift(id);
    }
    // Items 1 and 2 share the same time at the page boundary. Tie break by ID.
    expected.push(expected.splice(-2, 1)[0]!);
    s.event_saves.reverse();
    const d = install(s);
    const page = await call("GET", "/events/saved?limit=50", "viewer");
    assert.equal(page.status, 200, page.raw);
    assert.equal(page.cacheControl, "private, no-store");
    assert.deepEqual(page.body.events.map((e: Row) => e.id), expected.slice(0,-1));
    assert.equal(page.body.complete, false);
    for (const table of ["event_roles","event_rsvps","circle_memberships","trip_members"]) {
      assert.equal(d.statements.filter(st => st.table === table).length, 1, table);
    }
    const last = expected.at(-1)!;
    assert.deepEqual((await call("GET", "/events/saved?page=1", "viewer")).body.complete, false);
    const start = d.statements.length;
    const checked = await call("POST", "/events/saved/status", "viewer", { ids: expected });
    assert.equal(checked.status, 200, checked.raw);
    assert.equal(checked.cacheControl, "private, no-store");
    assert.deepEqual(checked.body, { bookmarks: expected.map(id => ({ id, saved: true })) });
    assert.equal(checked.body.bookmarks.at(-1)?.id, last);
    for (const table of ["events", "event_saves", "event_roles", "event_rsvps", "circle_memberships", "trip_members"]) {
      assert.equal(d.statements.slice(start).filter(st => st.table === table).length, 1, table);
    }
    const next = await call("GET", "/events/saved?limit=50&page=2", "viewer");
    assert.deepEqual(next.body.events.map((e: Row) => e.id), expected.slice(-1));
  });
  for (const [visibility,table] of [["trip","trip_members"],["circle","circle_memberships"],["friends_only","user_friendships"],["public","event_roles"]] as const) {
    it(`saved ${visibility} refuses unavailable ${table}`, async () => {
      const s = world();
      Object.assign(ev(s), { visibility, circle_id: HOST, trip_id: TRIP });
      install(s, { faults: [{ table }] });
      assertRefused(await call("GET", "/events/saved", "viewer"));
    });
  }
  it("withdrawal does not prevent removal of a bookmark", async () => {
    const s = world();
    changes["host block"]!(s);
    const d = install(s);
    const result = await call("DELETE", `/events/${EV}/save`, "viewer");
    assert.equal(result.status, 200, result.raw);
    assert.equal(d.statements.filter(st => st.table === "event_saves" && has(st.calls,"delete") &&
      has(st.calls,"eq","event_id",EV) && has(st.calls,"eq","user_id",VIEWER)).length, 1);
  });
});

describe("G. save, content, reports, block, reminders, cross-system", () => {
  it("RED before: POST /events/:id/save — an unread event is 503, not 404; nothing saved", async () => {
    const d = install(world(), { faults: [evRead("id, state, host_id, visibility, circle_id, trip_id, age_min, age_max, verified_only, trust_score_min")] });
    assertRefused(await call("POST", `/events/${EV}/save`, "att"), /events/);
    assert.equal(writesTo(d, "event_saves").length, 0);
  });

  it("RED before: GET /events/:id/posts — an attendee's unread RSVP is 503, not 403", async () => {
    install(world(), { faults: [rsvpOf(ATT)] });
    assertRefused(await call("GET", `/events/${EV}/posts`, "att"), /event_rsvps/);
  });

  it("GREEN before (CONTROL): GET /events/:id/posts still refuses a stranger 403", async () => {
    install(world());
    const r = await call("GET", `/events/${EV}/posts`, "viewer");
    assert.equal(r.status, 403, r.raw);
  });

  it("RED before: POST /events/:id/posts — an unread event is 503, not 404", async () => {
    install(world(), { faults: [evRead("id, host_id, state, visibility, circle_id, trip_id, attendee_comments_enabled")] });
    assertRefused(await call("POST", `/events/${EV}/posts`, "att", { body: "hi" }), /events/);
  });

  it("RED before: GET /events/:id/media — an attendee's unread RSVP is 503, not 403", async () => {
    install(world(), { faults: [rsvpOf(ATT)] });
    assertRefused(await call("GET", `/events/${EV}/media`, "att"), /event_rsvps/);
  });

  it("RED before: POST /events/:id/media — an attendee's unread RSVP is 503, not 403", async () => {
    install(world(), { faults: [rsvpOf(ATT)] });
    assertRefused(await call("POST", `/events/${EV}/media`, "att", { mediaUrl: "post-media/a.jpg" }), /event_rsvps/);
  });

  it("RED before: GET /events/:id/comments — an unread event is 503, not 404", async () => {
    install(world(), { faults: [evRead("id, host_id, state, visibility, circle_id, trip_id")] });
    assertRefused(await call("GET", `/events/${EV}/comments`, "att"), /events/);
  });

  it("RED before: POST /events/:id/comments — an attendee's unread RSVP is 503, not 403", async () => {
    install(world(), { faults: [rsvpOf(ATT)] });
    assertRefused(await call("POST", `/events/${EV}/comments`, "att", { body: "hello" }), /event_rsvps/);
  });

  it("RED before: POST /events/:id/report — an unread event is 503, not 404; no report written", async () => {
    const d = install(world(), { faults: [evRead("id")] });
    assertRefused(await call("POST", `/events/${EV}/report`, "viewer", { reason: "spam spam" }), /events/);
    assert.equal(writesTo(d, "event_reports").length, 0);
  });

  it("RED before: POST /events/:id/report-user/:userId — an unread event is 503, not 404", async () => {
    install(world(), { faults: [evRead("id")] });
    assertRefused(await call("POST", `/events/${EV}/report-user/${ATT}`, "viewer", { reason: "rude rude" }), /events/);
  });

  it("RED before: POST /events/:id/block-user/:userId — an unread recount leaves waitlist_count alone (it wrote 0)", async () => {
    const d = install(world(), { faults: [{ table: "event_waitlist", when: (c) => selectOf(c) === "user_id" && !c.some(([m]) => m === "gt" || m === "is" || m === "order") && !isWriteCalls(c) }] });
    const r = await call("POST", `/events/${EV}/block-user/${WL2}`, "host");
    assert.equal(r.status, 200, r.raw);
    const counted = writesTo(d, "events").filter((w) => "waitlist_count" in (w.rows[0] ?? {}));
    assert.ok(counted.length > 0 && counted.every((w) => w.rows[0].waitlist_count === undefined), JSON.stringify(counted));
  });

  it("RED before: POST /events/:id/reminders — an unread event is 503, not 404", async () => {
    install(world(), { faults: [evRead("id, state, host_id, visibility, circle_id, trip_id, age_min, age_max, verified_only, trust_score_min")] });
    assertRefused(await call("POST", `/events/${EV}/reminders`, "viewer", { remindAt: FUTURE }), /events/);
  });

  it("RED before: PATCH /events/:id/reminders/:id — an unread reminder is 503, not 404", async () => {
    install(world(), { faults: [{ table: "event_reminders" }] });
    assertRefused(await call("PATCH", `/events/${EV}/reminders/${REM}`, "viewer", { note: "x" }), /event_reminders/);
  });

  it("RED before: DELETE /events/:id/reminders/:id — an unread reminder is 503, not 404; nothing deleted", async () => {
    const d = install(world(), { faults: [{ table: "event_reminders" }] });
    assertRefused(await call("DELETE", `/events/${EV}/reminders/${REM}`, "viewer"), /event_reminders/);
    assert.equal(d.seed.event_reminders!.length, 1);
  });

  it("RED before: POST /events/:id/add-to-trip — an unread event is 503, not 404", async () => {
    install(world(), { faults: [evRead("*")] });
    assertRefused(await call("POST", `/events/${EV}/add-to-trip`, "viewer", { tripId: TRIP }), /events/);
  });

  it("RED before: add-to-trip — an unread trip membership is 503, not 403; nothing added", async () => {
    const d = install(world(), { faults: [{ table: "trip_members", when: sel("role, status, permissions") }] });
    assertRefused(await call("POST", `/events/${EV}/add-to-trip`, "viewer", { tripId: TRIP }), /trip_members/);
    assert.equal(writesTo(d, "trip_plan_items").length, 0);
  });

  it("RED before: POST /events/:id/link-circle — an unread circle membership is 503, not 403", async () => {
    install(world(), { faults: [{ table: "circle_memberships" }] });
    assertRefused(await call("POST", `/events/${EV}/link-circle`, "host", { circleId: OTHER }), /circle_memberships/);
  });

  it("RED before: POST /events/:id/telegraph-thread — an unread event is 503, not 404", async () => {
    install(world(), { faults: [{ table: "events", when: (c) => selectOf(c).startsWith("title, state, host_id, chat_enabled") }] });
    assertRefused(await call("POST", `/events/${EV}/telegraph-thread`, "host"), /events/);
  });

  it("RED before: GET /events/:id/agenda-items — an unread event is 503, not 404", async () => {
    install(world(), { faults: [evRead("id, host_id, state, visibility, circle_id, trip_id")] });
    assertRefused(await call("GET", `/events/${EV}/agenda-items`, "att"), /events/);
  });

  it("RED before: POST /events/:id/agenda-items — an attendee's unread RSVP is 503, not 403", async () => {
    install(world(), { faults: [rsvpOf(ATT)] });
    assertRefused(await call("POST", `/events/${EV}/agenda-items`, "att", { title: "Dinner" }), /event_rsvps/);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
describe("H. checkEventEligibility (exported: mapSearch, collections, calls and the sweeper ask it too)", () => {
  const evRow = (o: Record<string, unknown> = {}) => ({ id: EV, host_id: HOST, verified_only: false, trust_score_min: null, age_min: null, age_max: null, ...o });
  it("RED before: an unread staff role is `unavailable` (degraded_unavailable), not the viewer gates run on a co-host", async () => {
    const s = world(); s.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
    install(s, { faults: [{ table: "event_roles", when: (c) => has(c, "in", "role", ["co_host", "moderator"]) }] });
    const { getServiceClient } = await import("../lib/supabase.js");
    const r: any = await checkEventEligibility(getServiceClient(), evRow({ trust_score_min: 99 }), COHOST);
    assert.equal(r.ok, false);
    assert.equal(r.unavailable, true);
    assert.equal(r.errorCode, "degraded_unavailable");
  });

  it("RED before: every `unavailable` refusal carries degraded_unavailable (so a route that sends errorCode answers 503, not 403)", async () => {
    const s = world(); s.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
    const { getServiceClient } = await import("../lib/supabase.js");
    for (const [fault, row] of [
      [{ table: "event_roles", when: (c: Call[]) => has(c, "eq", "role", "banned") }, evRow()],
      [{ table: "profiles", when: sel("verified") }, evRow({ verified_only: true })],
      [{ table: "trust_profiles" }, evRow({ trust_score_min: 40 })],
      [{ table: "blocks" }, evRow()],
    ] as Array<[Fault, any]>) {
      install(world2(s), { faults: [fault] });
      const r: any = await checkEventEligibility(getServiceClient(), row, VIEWER);
      assert.equal(r.ok, false, fault.table);
      assert.equal(r.unavailable, true, fault.table);
      assert.equal(r.errorCode, "degraded_unavailable", fault.table);
    }
  });

  it("GREEN before (CONTROL): a co-host is admitted past every gate; a genuinely blocked user is refused `forbidden`", async () => {
    const s = world(); s.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
    s.blocks!.push({ id: "e5555555-5555-4555-8555-555555555501", blocker_id: HOST, blocked_id: VIEWER, created_at: at(1) });
    install(s);
    const { getServiceClient } = await import("../lib/supabase.js");
    assert.equal((await checkEventEligibility(getServiceClient(), evRow({ trust_score_min: 99 }), COHOST)).ok, true);
    const r: any = await checkEventEligibility(getServiceClient(), evRow(), VIEWER);
    assert.equal(r.ok, false);
    assert.equal(r.errorCode, "forbidden");
    assert.equal(r.unavailable, undefined);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
describe("I. structural — no read in routes/events.ts discards its error, and no gate folds an unread answer", () => {
  const EVENTS = join(SRC, "routes/events.ts");
  const text = readFileSync(EVENTS, "utf8");
  const code = sanitize(text);

  it("RED before: checkUncheckedSupabaseReads, judged at EVERY tier, finds no read in routes/events.ts that ignores its error (152 did)", () => {
    const scan = scanSource(text, "routes/events.ts");
    assert.ok(scan.sitesJudged >= 200, `vacuity: only ${scan.sitesJudged} read sites judged`);
    assert.deepEqual(scan.reads.map((r) => `:${r.line} ${r.fn} ${r.table}.${r.terminal} (${r.shape})`), []);
    assert.equal(scan.unresolved, 0, scan.unresolvedSamples.join("\n"));
  });

  it("RED before: the routes ask viewableOrThrow, never canViewEvent (which folds `unavailable` into false)", () => {
    const calls = [...code.matchAll(/\bcanViewEvent\(/g)].map((m) => text.slice(0, m.index!).split("\n").length);
    const decl = text.split("\n").findIndex((l) => l.startsWith("export async function canViewEvent(")) + 1;
    assert.deepEqual(calls, [decl], "canViewEvent is declared (exported for other surfaces) and called nowhere in this file");
    assert.ok([...code.matchAll(/\bviewableOrThrow\(/g)].length >= 5);
  });

  it("RED before: no list loop drops an event on an UNAVAILABLE eligibility, and no route sends a gate's \"temporarily unavailable\" as 403", () => {
    assert.equal([...code.matchAll(/if \(!elig\.ok\) continue;/g)].length, 0);
    assert.equal([...text.matchAll(/sendError\(res, "forbidden", (?:AGE_CHECK_UNAVAILABLE_MESSAGE|"[^"]*temporarily unavailable)/g)].length, 0);
    assert.equal([...text.matchAll(/errorCode: "forbidden", message: (?:AGE_CHECK_UNAVAILABLE_MESSAGE|"[^"]*temporarily unavailable)/g)].length, 0);
  });

  it("RED before: the block check, isTripEventMember and isGoingAttendee no longer fold an unread answer into \"no\"", () => {
    assert.ok(!/return isBlockedBetween\(sc, userA, userB\);/.test(code), "isBlocked still delegates to the fold");
    assert.ok(!/if \(error \|\| !data\) return false;/.test(code), "isTripEventMember still folds");
    assert.ok(!/return !error && \(data as any\)\?\.status === "going";/.test(code), "isGoingAttendee still folds");
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// J. Item 3 — a host may cancel an event a moderator hid (the owner ruling on
// holding it is open); the restore must not then stick. It refused WHOLE (no
// recorded moderation put the event in `cancelled` — its host did), so the hide
// it could reverse was never reversed: cancelled and hidden for good.
// ═════════════════════════════════════════════════════════════════════════════
describe("J. a restore keeps a state its HOST chose and still reverses the moderator's hide", () => {
  const C: any = claimLib;
  const moderate = (action: string) => call("PATCH", `/admin/events/${EV}/moderate`, "admin", { action });
  const activity = (s: Seed) => s.event_activity_log!.map((a) => ({ action: a.action, ...(a.metadata as any) }));

  it("GREEN before (CONTROL): the host may still cancel a moderator-hidden event (the hide holds visibility only)", async () => {
    const s = world();
    install(s);
    assert.equal((await moderate("hide")).status, 200);
    assert.equal(ev(s).visibility, "invite_only");
    const c = await call("POST", `/events/${EV}/cancel`, "host", {});
    assert.equal(c.status, 200, c.raw);
    assert.equal(ev(s).state, "cancelled");
  });

  it("RED before: hide, then the HOST cancels — the moderator's restore puts the visibility back (public) and keeps the host's cancel, saying why (it refused whole)", async () => {
    const s = world();
    install(s);
    assert.equal((await moderate("hide")).status, 200);
    assert.equal((await call("POST", `/events/${EV}/cancel`, "host", {})).status, 200);
    const r = await moderate("restore");
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(r.body.visibility, { from: "invite_only", to: "public" });
    assert.equal(r.body.state, undefined, "no state change");
    assert.match(String(r.body.stateKept), /no recorded moderation put it there/);
    assert.equal(ev(s).visibility, "public");
    assert.equal(ev(s).state, "cancelled", "the host's cancel stands");
    const last = activity(s).at(-1)!;
    assert.equal(last.action, "admin_restore");
    assert.equal(last.from_visibility, "invite_only");
    assert.equal(last.to_visibility, "public");
    assert.equal(last.from_state, undefined);
    const hold = C.decideEventModerationHold([...s.event_activity_log!].reverse());
    assert.deepEqual(hold, { visibility: null, state: null }, "the restore released the visibility hold");
  });

  it("RED before: hide, then the host ARCHIVES (from open) — the restore still reverses the hide and keeps `archived`", async () => {
    const s = world();
    install(s);
    assert.equal((await moderate("hide")).status, 200);
    assert.equal((await call("POST", `/events/${EV}/archive`, "host", {})).status, 200);
    const r = await moderate("restore");
    assert.equal(r.status, 200, r.raw);
    assert.equal(ev(s).visibility, "public");
    assert.equal(ev(s).state, "archived");
    assert.ok(r.body.stateKept);
  });

  it("RED before: the APPEAL path likewise — reverseModeratedEventOnAppeal restores the visibility and keeps the host's cancel", async () => {
    const s = world();
    const d = install(s);
    assert.equal((await moderate("hide")).status, 200);
    assert.equal((await call("POST", `/events/${EV}/cancel`, "host", {})).status, 200);
    const { getServiceClient } = await import("../lib/supabase.js");
    const out = await C.reverseModeratedEventOnAppeal(getServiceClient(), { eventId: EV, hostId: HOST, actorId: ADMIN, appealId: "c3333333-3333-4333-8333-3333333333ee", note: null });
    assert.equal(out.outcome, "restored", JSON.stringify(out));
    assert.deepEqual(out.visibility, { from: "invite_only", to: "public" });
    assert.equal(out.state, null);
    assert.match(String(out.stateKept), /no recorded moderation put it there/);
    assert.equal(ev(s).state, "cancelled");
    void d;
  });

  it("GREEN before (CONTROL): a host-cancelled event with NO hide to reverse is still refused, with the state's own message", async () => {
    const s = world(); ev(s).state = "cancelled";
    install(s);
    const r = await moderate("restore");
    assert.equal(r.status, 409, r.raw);
    assert.equal(r.body.error, "invalid_state_transition");
    assert.match(r.body.message, /no recorded moderation put it there.*Nothing was changed or recorded\./);
    assert.equal(ev(s).state, "cancelled");
  });

  it("GREEN before (CONTROL): a MODERATOR's hide and cancel are both reversed by the restore, as before", async () => {
    const s = world();
    install(s);
    assert.equal((await moderate("hide")).status, 200);
    assert.equal((await moderate("cancel")).status, 200);
    const r = await moderate("restore");
    assert.equal(r.status, 200, r.raw);
    assert.equal(ev(s).state, "open");
    assert.equal(ev(s).visibility, "public");
    assert.equal(r.body.stateKept, undefined);
  });

  it("GREEN before (CONTROL): an unreadable moderation record still refuses the restore — nothing written", async () => {
    const s = world();
    install(s);
    assert.equal((await moderate("hide")).status, 200);
    assert.equal((await call("POST", `/events/${EV}/cancel`, "host", {})).status, 200);
    install(s, { faults: [{ table: "event_activity_log" }] });
    const r = await moderate("restore");
    assert.ok(r.status >= 500, r.raw);
    assert.equal(ev(s).visibility, "invite_only");
  });

  it("RED before: the kept-state restore never WIDENS — a friends-only event the moderator hid comes back friends-only, not public", async () => {
    const s = world(); ev(s).visibility = "friends_only";
    install(s);
    assert.equal((await moderate("hide")).status, 200);
    assert.equal((await call("POST", `/events/${EV}/cancel`, "host", {})).status, 200);
    const r = await moderate("restore");
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(r.body.visibility, { from: "invite_only", to: "friends_only" });
    assert.equal(ev(s).visibility, "friends_only");
  });

  it("RED before: the kept-state restore never releases a moderator's STATE hold — a recorded cancel that something moved since (legacy archive) still holds; only the hide is reversed", async () => {
    const s = world(); Object.assign(ev(s), { state: "archived", visibility: "invite_only" });
    const row = (n: number, action: string, metadata: Record<string, unknown>) => ({ id: `e0000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, event_id: EV, actor_id: ADMIN, action, metadata: { reason: null, ...metadata }, created_at: at(100 + n) });
    s.event_activity_log = [row(1, "admin_cancel", { from_state: "open", to_state: "cancelled" }), row(2, "admin_hide", { from_visibility: "public", to_visibility: "invite_only" })];
    install(s);
    const r = await moderate("restore");
    assert.equal(r.status, 200, r.raw);
    assert.match(String(r.body.stateKept), /something else has moved it since/);
    assert.equal(ev(s).state, "archived", "never un-cancelled, never moved");
    assert.equal(ev(s).visibility, "public");
    const hold = C.decideEventModerationHold([...s.event_activity_log!].reverse());
    assert.deepEqual(hold, { visibility: null, state: "admin_cancel" }, "the moderator's cancel still holds the state");
  });

  it("RED before: decideModeratedEventState answers a restore of a host-cancelled event KEPT (ok, no decision, the reason) — and an unreadable record still refuses", async () => {
    const s = world(); ev(s).state = "cancelled";
    install(s);
    const { getServiceClient } = await import("../lib/supabase.js");
    const kept = await C.decideModeratedEventState(getServiceClient(), ev(s), { reverse: true });
    assert.equal(kept.ok, true, JSON.stringify(kept));
    assert.equal(kept.decision, null);
    assert.match(String(kept.kept), /no recorded moderation put it there/);
    install(world2(s), { faults: [{ table: "event_activity_log" }] });
    const failed = await C.decideModeratedEventState(getServiceClient(), ev(s), { reverse: true });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, "db_error");
  });

  it("RED before: keepHostStateOnRestore — a state refusal becomes `kept` (reason, without \"Nothing was changed\"); a failed read stays a refusal; an allowed decision passes through", () => {
    assert.equal(typeof C.keepHostStateOnRestore, "function", "keepHostStateOnRestore is not exported");
    assert.deepEqual(C.keepHostStateOnRestore({ ok: false, code: "invalid_state_transition", message: "Event is 'cancelled', and no recorded moderation put it there. Nothing was changed or recorded." }), { ok: true, decision: null, kept: "Event is 'cancelled', and no recorded moderation put it there." });
    const failed = { ok: false, code: "db_error", message: "read failed. Nothing was changed or recorded." };
    assert.deepEqual(C.keepHostStateOnRestore(failed), failed);
    const allowed = { ok: true, decision: { allowed: true, from: "cancelled", to: "open" } };
    assert.deepEqual(C.keepHostStateOnRestore(allowed), allowed);
  });
});

// Replay the two ranking surfaces through the same authenticated HTTP handlers
// the mobile screens call. The observer is private to this local host.
describe("master ranking on Pulse and Trip Plan event menus", () => {
  const fixtureDir = new URL("../../../../docs/qualification/pulse-trips/", import.meta.url);
  const fixture = JSON.parse(readFileSync(new URL("events.json", fixtureDir), "utf8"));
  const golden = JSON.parse(readFileSync(new URL("events.expected.json", fixtureDir), "utf8"));
  afterEach(() => {
    delete app.locals.masterRankingShadow;
    delete app.settings["json spaces"];
    delete app.settings["json escape"];
  });

  for (const surface of ["pulse", "trip_planning"] as const) {
    it(`replays the reference menu after ${surface} access checks and keeps the served response intact`, async t => {
      const tripId = surface === "pulse" ? null : TRIP;
      const path = tripId ? `/events/near-trip/${tripId}` : "/events?surface=pulse&city=Tokyo";
      const seed = world();
      seed.events = fixture.candidates.map((row: { candidate_id: string }) => ({ ...ev(seed), id: row.candidate_id }));
      install(seed);
      app.set("json spaces", 2);
      app.set("json escape", true);
      for (const event of seed.events!) event.title = "Café <夜>";
      const off = await call("GET", path, scopedViewer);
      assert.equal(off.status, 200, off.raw);
      const observations: Parameters<MasterRankingShadow["observe"]>[0][] = [];
      const diagnostics: Parameters<MasterRankingShadow["observe"]>[1][] = [];
      app.locals.masterRankingShadow = createEventMenuShadow((result, receipt) => {
        observations.push(result);
        diagnostics.push(receipt);
      },
        async args => {
          assert.equal(args.p_device, FIXTURE_SESSION);
          assert.deepEqual(args.p_versions, Object.fromEntries(seed.events!.map(e => [e.id, e.updated_at])));
          assert.deepEqual(new Set(args.p_events), new Set(seed.events!.map(e => e.id)));
          assert.deepEqual([args.p_viewer, args.p_surface, args.p_city, args.p_trip, args.p_now],
            [VIEWER, surface, "Tokyo", tripId, fixture.context.now_s]);
          return { city: "Tokyo", tripId, candidates: fixture.candidates, context: { ...fixture.context, surface } };
        }, () => fixture.context.now_s);
      const on = await call("GET", path, scopedViewer);
      assert.equal(on.status, 200, on.raw);
      assert.deepEqual({ ...on.body, sessionId: undefined }, { ...off.body, sessionId: undefined });
      assert.deepEqual(observations, [{ status: "ranked", menu: golden[surface] }]);
      assert.ok(on.raw.includes('\n') && on.raw.includes('Café \\u003c夜\\u003e'));
      assert.deepEqual(diagnostics, [{ mode: 'SHADOW', policy_version: golden[surface].result.policy_version,
        candidate_result_digest: rankingDigest(golden[surface].result),
        legacy_bytes_sha256: createHash('sha256').update(on.raw).digest('hex'), served: false }]);
      if (tripId) {
        assert.equal(on.raw, off.raw);
        assert.ok(on.etag);
        const conditional = await call('GET',path,scopedViewer,undefined,{'if-none-match':on.etag, 'cache-control':'max-age=60'});
        assert.equal(conditional.status,304);
        assert.equal(conditional.raw,'');
      }
      const head = await call('HEAD',path,scopedViewer);
      assert.equal(head.raw,'');
      assert.equal(diagnostics.length,1);
      t.diagnostic(JSON.stringify({ surface, displayed: off.body.events.map((e: { id: string }) => e.id),
        shadow: observations[0], reference: "events.expected.json" }));
      if (tripId) {
        const unauthorised = await call("GET", path, "wl");
        assert.equal(unauthorised.status, 403);
      } else {
        await call("GET", "/events?city=Tokyo", "viewer");
      }
      assert.equal(observations.length, 1);
    });
  }
});

// Every booking kind the publisher accepts runs the service-recovery path (capture 150, approved refund 30,
// retained exposure 120, duplicate request and webhook converge) on PGlite in CI; TRIPS_SERVICE_KIND narrows to one.
// The plain run (no service) stays first. TRIPS_RACE_DATABASE_URL or TRIPS_NATIVE_RACE_BIN swaps in real PostgreSQL for the race and separate-store proofs.
const SERVICE_KINDS: (string | undefined)[] = process.env.TRIPS_SERVICE_KIND ? [process.env.TRIPS_SERVICE_KIND] : [undefined, 'flight', 'stay', 'activity', 'transport', 'other'];
// A paid service and a mixed Roam replacement cannot own the same stop.
// Keep both layouts on PostgreSQL. Retain the original six cases on PGlite.
for (const {serviceKind,paired} of SERVICE_KINDS.flatMap(serviceKind =>
  (serviceKind && raceDatabaseConfigured() ? [false,true] : [serviceKind==='other']).map(paired=>({serviceKind,paired})))) {
it('publishes from the four HTTP owners and reads both event menus through the shadow database' +
  (serviceKind ? ` · ${serviceKind} service recovery${paired && raceDatabaseConfigured()?' with companion':''}` : ''), async t => {
  const native = raceDatabaseConfigured() ? await openRaceFixture() : null;
  const db = native ?? new PGlite();
  const key = (i: number) => '90000000-0000-4000-8000-' + String(i).padStart(12,'0');
  const clock = Math.floor(Date.now()/1000);
  const stamp = new Date((clock-200)*1000).toISOString();
  const seed = world(), origin=key(1), place=key(2), completed=key(3), other=key(4);
  seed.events=[EV,other].map((id,i) => ({...ev(seed),id,updated_at:stamp,starts_at:new Date((clock+(i?400:600))*1000).toISOString()}));
  const exported: unknown[]=[];
  const oldSecret=process.env.EVENT_MENU_FARE_PRODUCER_SECRET;
  process.env.EVENT_MENU_FARE_PRODUCER_SECRET='local-measured-quote';
  const headers={'x-route-fare-producer':'local-measured-quote'};
  function measuredQuote(i: number, command: string, request: string, until: number) {
    const originStop = key(20+i), visitStop = key(30+i);
    const measured = {provider:'measured-transit', mode:'transit', is_approximated:false, party:2, currency:'USD'};
    return {
      command, receipt:'round-trip-'+command, request,
      outbound:{...measured, receipt:'out-'+command, from_stop:originStop, to_stop:visitStop, seconds:120,
        fare_minor:125, observed_s:clock-5, until_s:until+20},
      inbound:{...measured, receipt:'back-'+command, from_stop:visitStop, to_stop:originStop, seconds:350,
        fare_minor:175, observed_s:clock-3, until_s:until},
    };
  }
  try {
    await db.exec(eventMenuOwnerSchema);
    await db.exec(discoveryMenuOwnerSchema);
    await db.exec(titleHistoryTables);
    await db.exec(`ALTER TABLE route_stops ADD COLUMN order_index int DEFAULT 0, ADD COLUMN checkpoint_status text DEFAULT 'pending',
      ADD COLUMN planned_arrival_time timestamptz;
      ALTER TABLE trips ADD COLUMN version bigint NOT NULL DEFAULT 0, ADD COLUMN status text NOT NULL DEFAULT 'planning';
      ALTER TABLE trip_plan_items ADD COLUMN place_id uuid, ADD COLUMN privacy_scope text DEFAULT 'crew', ADD COLUMN location_is_private boolean DEFAULT false;
      CREATE TABLE trip_reservations(id uuid PRIMARY KEY,trip_id uuid,user_id uuid,version bigint DEFAULT 0,status text,type text,starts_at timestamptz,ends_at timestamptz);
      CREATE TABLE trip_commitments(trip_id uuid,starts_at timestamptz,required_arrival_at timestamptz,prep_duration interval);
      CREATE TABLE trip_commitment_recurrences(trip_id uuid,effective_from date,effective_until date,timezone text,duration interval,arrival_lead interval,prep_duration interval,id uuid DEFAULT gen_random_uuid(),type text DEFAULT 'event',freq text DEFAULT 'daily',interval_count int DEFAULT 1,local_time time DEFAULT '09:00',place_id uuid,label text);
      GRANT SELECT ON trip_commitment_recurrences,trip_commitments TO service_role;
      CREATE TABLE trip_private_anchor_shares(plan_item_id uuid,trip_id uuid,owner_id uuid,member_id uuid);
      CREATE TABLE trip_plan_item_audience(plan_item_id uuid,trip_id uuid,member_id uuid,added_by uuid);
      GRANT SELECT ON trip_private_anchor_shares,trip_plan_item_audience TO service_role;
      CREATE TABLE trip_plan_participants(plan_id uuid,user_id uuid,attendance_state text);
      GRANT SELECT ON trip_plan_participants TO service_role;`);
    const migration = (name:string) => readFileSync(join(SRC,'migrations',name+'.sql'),'utf8');
    await installMenuSources(db,migration);
    await db.exec(migration('3821_payment_ledger'));
    await db.exec(migration('3822_payment_posting_and_balances'));
    const seats=migration('4233_roam_occurrence_admission');
    async function installMixedChecks() {
      // These owner records are created inside the test savepoint.
      await db.exec(seats.slice(seats.indexOf('CREATE TABLE public.roam_admission_receipts'),seats.indexOf('ALTER TABLE public.roam_occurrences ENABLE')));
      for (const file of ['4309_roam_abandoned_execution','4318_trail_replacement_identity',
        '4331_roam_request_receipt','4332_trail_mixed_admission','4333_trail_dispatch_claim']) {
        await db.exec(migration(file).replace(/^BEGIN;|COMMIT;\s*$/g,''));
      }
    }
    for (const file of ['4260_event_menu_owner_read','4261_event_menu_publication','4262_event_menu_session_editor','4263_event_menu_legacy_evidence','4264_event_menu_owner_workflows','4265_shadow_discovery_catalog','4266_trips_shadow_proposal','4267_trips_group_review_owners','4268_native_visit_selection','4269_whole_trail_reviews','4273_trail_layout_editor','4274_trail_scope_decisions','4275_trail_review_parties','4276_trail_review_choices','4277_trail_personal_routes','4278_trail_fare_authority','4279_trail_split_consent','4280_trip_calendar_routine_bounds','4281_trail_party_funding','4282_trail_personal_routines','4283_trail_mixed_recovery','4284_trail_departure','4285_trail_fare_commands','4286_trail_mixed_effect_permit','4288_discovery_reviewed_creators','4289_trail_trip_lifecycle','4290_trail_private_walks','4295_trail_imported_commitments','4296_trail_service_payments','4305_trail_private_fares','4308_trail_service_destinations']) {
      // A slow second surface must still publish its source facts before
      // the same fixture's as-of read. Pin the owners' observation clocks
      // together in this disposable database. Leave real receipt expiry alone.
      const sql=migration(file);
      const publisher=/^426[1457]_/.test(file);
      await db.exec(publisher ? sql.replaceAll('statement_timestamp()', 'to_timestamp('+clock+')') : sql);
    }
    await db.exec(migration('4319_trip_opportunity_access'));
    await db.exec(migration('4320_trail_fare_disputes'));
    await db.exec(migration('4335_trip_reviewed_hours'));
    await db.exec(migration('4336_event_menu_audience'));
    const reviewedOptionsSql=migration('4340_trip_reviewed_options');
    await db.exec(reviewedOptionsSql);
    const rollbackOptions=readFileSync(join(SRC,'../../../db/rollback/2026-12-16-4340-trip-reviewed-options-rollback.sql'),'utf8');
    await db.exec(`CREATE TABLE schema_migration_ledger(filename text PRIMARY KEY);
      INSERT INTO schema_migration_ledger VALUES ('4275_trail_review_parties.sql'),
        ('4340_trip_reviewed_options.sql'),('4342_trail_option_bookings.sql'),('4349_trail_title_history.sql')`);
    const receipts=async()=>(await db.query<{filename:string}>('SELECT filename FROM schema_migration_ledger ORDER BY 1')).rows.map(row=>row.filename.slice(0,4));
    await db.exec(rollbackOptions);
    assert.deepEqual(await receipts(),['4275','4342','4349']);
    const removed=await db.query<{reader:string|null}>("SELECT to_regprocedure('public.reviewed_trail_options(uuid,uuid,uuid,uuid,bigint)') AS reader");
    assert.equal(removed.rows[0]!.reader,null);
    await db.exec(reviewedOptionsSql);
    const bookingSql=migration('4342_trail_option_bookings');
    await db.exec(bookingSql);
    const undoBooking=readFileSync(join(SRC,'../../../db/rollback/2026-12-16-4342-trail-option-bookings-rollback.sql'),'utf8');
    await db.exec(undoBooking);
    assert.deepEqual(await receipts(),['4275','4349']);
    assert.deepEqual((await db.query(`SELECT to_regprocedure('public.reviewed_trail_option_bookings(uuid,uuid,uuid,uuid,bigint)') IS NULL gone,
      to_regprocedure('public.reviewed_trail_options(uuid,uuid,uuid,uuid,bigint)') IS NOT NULL original`)).rows,[{gone:true,original:true}]);
    await db.exec(bookingSql);
    const titleSql=migration('4349_trail_title_history');
    const definitions=()=>db.query(`SELECT proname,prosrc,proacl::text FROM pg_proc
      WHERE pronamespace='public'::regnamespace AND proname IN ('trail_request_current','open_trail_itinerary') ORDER BY proname`);
    const earlier=(await definitions()).rows;
    await db.exec(titleSql);
    if (!serviceKind) {
      const roles=await db.query<{role:string;usable:boolean}>(`SELECT role,has_function_privilege(role,
        'public.trail_review_binding_matches(uuid,jsonb,jsonb)','EXECUTE') usable
        FROM unnest(ARRAY['anon','authenticated','service_role']) role ORDER BY role`);
      assert.deepEqual(roles.rows.map(row=>row.usable),[false,false,true]);
      await db.exec(readFileSync(join(SRC,'../../../db/rollback/2026-12-16-4349-trail-title-history-rollback.sql'),'utf8'));
      assert.deepEqual((await definitions()).rows,earlier);
      assert.deepEqual(await receipts(),['4275']);
      await db.exec(titleSql);
    }
    const fenceSql=migration('4385_trail_capture_withdrawal_fence');
    const fenced=()=>db.query(`SELECT pg_get_functiondef(oid) body,proacl::text FROM pg_proc
      WHERE pronamespace='public'::regnamespace AND proname ~ '^trail_(fare|review_action|claim)' ORDER BY 1`);
    const unfenced=(await fenced()).rows;
    await db.exec(fenceSql);
    if (!serviceKind) {
      const installed=(await fenced()).rows;
      assert.notDeepEqual(installed,unfenced);
      await assert.rejects(db.exec(fenceSql),/already installed/);
      await db.exec('ROLLBACK');
      await db.exec(readFileSync(join(SRC,'../../../db/rollback/2026-12-18-4385-trail-capture-withdrawal-fence-rollback.sql'),'utf8'));
      assert.deepEqual((await fenced()).rows,unfenced);
      await db.exec(fenceSql);
      assert.deepEqual((await fenced()).rows,installed);
    }
    await db.exec(`
      INSERT INTO profiles VALUES ('${VIEWER}','user'),('${HOST}','user'),('${ADMIN}','admin');
      INSERT INTO event_menu_evidence_actors VALUES ('${VIEWER}',true);
      INSERT INTO places VALUES ('${origin}','Station plaza','Tokyo','active',null),('${place}','Museum','Tokyo','active',null);
      INSERT INTO trips VALUES ('${TRIP}','Tokyo');
      INSERT INTO trip_members VALUES ('${TRIP}','${VIEWER}','accepted','member');
      INSERT INTO compass_settings VALUES ('${VIEWER}',true);
      INSERT INTO events VALUES ('${EV}','${HOST}','${stamp}','Tokyo',to_timestamp(${clock+600}),to_timestamp(${clock+1200}),'open',false,'public','external',4,0),
        ('${other}','${HOST}','${stamp}','Tokyo',to_timestamp(${clock+400}),to_timestamp(${clock+600}),'open',false,'public','free',4,0),
        ('${completed}','${HOST}','${stamp}','Tokyo',to_timestamp(${clock-600}),to_timestamp(${clock-300}),'completed',true,'public','free',4,0);
      INSERT INTO event_attendee_states VALUES ('${VIEWER}','${completed}',to_timestamp(${clock-300}),null);
    `);
    for (const i of [0,1]) {
      await db.exec(`INSERT INTO route_plans VALUES ('${key(10+i)}','${VIEWER}',${i?"'"+TRIP+"'":'NULL'},'draft',true,'${stamp}');
        INSERT INTO route_stops VALUES ('${key(20+i)}','${key(10+i)}','place','${origin}','${stamp}'), ('${key(30+i)}','${key(10+i)}','place','${place}','${stamp}');`);
    }
    await db.exec(`INSERT INTO trip_plan_items VALUES ('${key(200)}','${TRIP}','${VIEWER}','place','${place}',NULL);
      UPDATE route_stops SET source_type='plan_item',source_id='${key(200)}' WHERE id='${key(31)}'`);
    await db.exec('GRANT UPDATE ON events,route_plans,route_stops,compass_settings TO service_role; GRANT UPDATE(status) ON trip_members TO service_role; SET ROLE service_role');
    type PublishedSnapshot = {context: {surface:string; budget_minor:number; routes:Record<string,unknown>; history_interests:Record<string,number>; personalization_consent:boolean}; candidates:unknown[]};
    const rights=await db.query<{allowed:boolean}>(`SELECT bool_or(has_function_privilege(r,'publish_event_menu(text,uuid,uuid,uuid,jsonb)','EXECUTE')
      OR has_function_privilege(r,'publish_trip_access_session(text,uuid,uuid,uuid,jsonb)','EXECUTE')
      OR has_table_privilege(r,'trip_opportunity_access','SELECT')
      OR has_table_privilege(r,'trip_opportunity_place_access','SELECT')
      OR has_table_privilege(r,'trip_opportunity_place_reviews','SELECT')
      OR has_function_privilege(r,'event_menu_session_editor(uuid,uuid,text,uuid,text,text)','EXECUTE')
      OR has_function_privilege(r,'event_menu_consent_editor(uuid,text)','EXECUTE')
      OR has_function_privilege(r,'request_route_plan_quote(uuid,uuid,uuid,uuid,uuid)','EXECUTE')
      OR has_function_privilege(r,'pending_route_plan_quotes(uuid)','EXECUTE')
      OR has_function_privilege(r,'read_discovery_menu_shadow(uuid,uuid,text,uuid,text,bigint,integer,integer)','EXECUTE')
      OR has_function_privilege(r,'publish_discovery_menu_visit(uuid,text,uuid,uuid,jsonb)','EXECUTE')
      OR has_function_privilege(r,'discovery_roam_visit(uuid,uuid,bigint)','EXECUTE')
      OR has_function_privilege(r,'claim_native_trips_detail(uuid,uuid,text,uuid,timestamptz,integer,bigint)','EXECUTE')
      OR EXISTS(SELECT FROM unnest(ARRAY['trail_fare_bookings','trail_fare_instructions','trail_fare_intent_links','trail_fare_observations']) tab
        WHERE has_table_privilege(r,tab,'SELECT,INSERT,UPDATE,DELETE'))
      OR EXISTS(SELECT FROM unnest(ARRAY['trail_fare_context(uuid,uuid,uuid)','trail_fare_instruction(uuid,uuid,uuid,text,jsonb)',
        'trail_fare_plan(uuid,uuid,uuid,uuid)','trail_link_fare_intent(uuid,text,jsonb,jsonb)','trail_record_fare_release(uuid,uuid,jsonb)',
        'trail_fare_unregistered_shares(uuid,uuid)']) fn WHERE has_function_privilege(r,fn,'EXECUTE'))
      OR has_table_privilege(r,'trip_native_suggestions','INSERT')
      OR has_table_privilege(r,'discovery_menu_visits','SELECT')
      OR has_table_privilege(r,'route_plan_quote_requests','SELECT')
      OR has_function_privilege(r,'complete_route_plan_quote(uuid,uuid,jsonb)','EXECUTE')
      OR has_function_privilege(r,'event_source_review_editor(uuid)','EXECUTE')
      OR has_table_privilege(r,'route_plan_completed_quotes','SELECT')
      OR has_table_privilege(r,'event_menu_publications','SELECT')) AS allowed FROM unnest(ARRAY['anon','authenticated']) r`);
    assert.equal(rights.rows[0]?.allowed,false);
    let captured: PublishedSnapshot | null = null;
    function observedSnapshot() { assert.ok(captured,'The owner read must finish before observation'); return captured; }
    const evidenceSnapshots:unknown[]=[];
    type Mixed = {reviewed_creators:Record<string,string>;context:PublishedSnapshot['context']; candidates:{candidate_id:string;kind:string}[];
      retrieval:{truncated_channels:string[];pool_truncated:boolean;conflicts:number;examined:number}};
    let mixed:Mixed|null=null, mixedReads=0, changeAfterRead='';
    let channelLimit=128,poolLimit=256;
    const retrievalCases:unknown[]=[];
    const catalogInputs: Record<string,unknown> = {};
    const handoffCases: unknown[] = [];
    const nativeCases: unknown[] = [];
    let wholeJob:unknown=null;
    let changeWholeOnRead=false;
    let termsForWhole='';
    const wholeCases:unknown[]=[];
    const replacementCases:unknown[]=[];
    const fareCases:unknown[]=[];
    const trail=key(303), outing=key(304);
    let lastClaim: unknown;
    seed.feature_flags!.push(...['COMPASS_ENABLED','shared_moments_enabled','place_days_enabled','live_places_enabled','external_places_enabled'].map(flag=>({flag,enabled:true})));
    seed.trails=[{id:trail,slug:'museum',title:'Museum',updated_at:stamp,created_at:stamp,lifecycle_status:'active',
      review_state:'approved',place_scope:place,created_by:HOST}];
    seed.places=[{id:place,name:'Museum',updated_at:stamp,status:'active',moderation_status:'visible',merged_into_place_id:null}];
    seed.external_place_references=[]; seed.content_trails=[];
    let selectedJob: TripsJob | null = null;
    let clientPhase=false;
    let evaluation=clock+30;
    // PGlite reads Date.now() for statement_timestamp(). Issue both the receipt
    // and the proposal at the menu's as-of time. Otherwise a slow first surface
    // can exhaust the second surface's five-minute window before its first write.
    async function atMenuTime<T>(write: () => Promise<T>): Promise<T> {
      if (native || clientPhase) return write();
      const time = t.mock.method(Date, 'now', () => evaluation * 1000);
      try { return await write(); } finally { time.mock.restore(); }
    }
    let ambiguousOccurrence:boolean|null=false;
    // Evidence is stamped by PostgreSQL when the native client acts, after
    // both planning surfaces have run. Never read that receipt as of a
    // second before it happened, even on a slow CI runner.
    const clientAsOf=()=>Math.max(clock+60,Math.floor(Date.now()/1000));
    install(seed,{rpc:async (fn,args) => {
      const wholeRpcs:Record<string,string[]>={
        reviewed_trail_option_bookings:['actor','device','item','version_id','t'],
        publish_trail_layout:['actor','item','p'],read_trail_layout:['actor','item'],search_trail_layout_stops:['actor','item','term'],open_trail_itinerary:['actor','device','target','p'],
        pending_trail_fares:['after_id'],publish_trail_fares:['plan_id','p'],list_trail_reviews:['actor','target'],trail_review_choices:['actor','device','target'],
        trail_observe_service:['actor','target','request_id','version_id','p'],trail_service_evidence:['actor','target','version_id','generation_id','c'],trail_other_reservations:['actor','target','version_id','generation_id','c'],trail_departure_facts:['actor','target','request_id','version_id'],trail_fare_posted:['instruction_id','processor_id','handle','p'],trail_mixed_status:['actor','target','request_id'],trail_mixed_register:['actor','target','request_id','p'],
        trail_reconcile_fare_credit:['instruction_id','processor_id','handle','p'],trail_claim_fare_capture:['actor','target','request_id','p','plan','budgets'],trail_fare_credit:['actor','target','request_id','p'],
        trail_member_routines:['actor','target','request_id','p'],trail_claim_funded_fare:['actor','target','request_id','p','plan','budgets'],trail_fare_posting_binding:['instruction_id','processor_id','handle'],
        trail_record_fare_release:['actor','target','p'],trail_fare_unregistered_shares:['actor','target'],trail_fare_plan:['actor','target','request_id','version_id'],trail_fare_context:['actor','target','request_id'],trail_fare_instruction:['actor','target','request_id','op','p'],
        trail_link_fare_intent:['instruction_id','provider','handle','observed'],trail_review_detail:['actor','device','target','request_id'],trail_review_action:['actor','device','target','request_id','op','p'],ready_whole_trail:['actor','device','item','version_id','t','supports_named_parties','supports_detours'],
      };
      if (wholeRpcs[fn]) {
        const keys=wholeRpcs[fn];
        if (fn==='trail_fare_instruction' || fn==='trail_fare_context') {
          // The database gateway resolves these overloads by the exact named arguments.
          assert.deepEqual(Object.keys(args).sort(),[...keys].sort(),fn);
        }
        const values=keys.map(k=>['p','handle','observed'].includes(k)?JSON.stringify(args[k]):args[k]);
        const result=await db.query<{value:unknown}>(`SELECT ${fn}(${keys.map((_,j)=>'$'+(j+1)).join(',')}) value`,values);
        if (fn==='ready_whole_trail' && args.version_id && result.rows[0]) {
          wholeJob=result.rows[0].value;
          if (changeWholeOnRead) {
            changeWholeOnRead=false;
            await db.query('UPDATE event_menu_contexts SET hidden_ids=array_append(hidden_ids,$1) WHERE id=$2',[place,termsForWhole]);
          }
        }
        return {data:['ready_whole_trail','pending_trail_fares'].includes(fn)?result.rows.map(x=>x.value):result.rows[0]?.value,error:null};
      }
      if (fn==='roam_read_admission') {
        const row=await db.query('SELECT $1::uuid AS id,checkpoint FROM discovery_roam_visit($1,$2,$3)',[args.p_outing,args.p_actor,evaluation]);
        return {data:row.rows[0] ?? {error:'not_found'},error:null};
      }
      if (fn==='claim_native_trips_detail') {
        const r=await db.query<{v:string|null}>('SELECT claim_native_trips_detail($1,$2,$3,$4,$5,$6,$7) v',
          [args.v,args.d,args.k,args.i,args.version,args.checkpoint,args.at_s]);
        lastClaim=r.rows[0]!.v;
        return {data:lastClaim,error:null};
      }
      if (fn==='trip_group_review_action') {
        const r=await db.query<{v:unknown}>('SELECT trip_group_review_action($1,$2,$3,$4,$5,$6) v',
          [args.actor,args.target,args.device,args.request_key,args.operation,JSON.stringify(args.p)]);
        return {data:r.rows[0]!.v,error:null};
      }
      if (fn==='issue_event_trips_proposals') {
        await atMenuTime(() => db.query('SELECT issue_event_trips_proposals($1,$2,$3,$4,$5)',
          [args.v,args.d,args.b,JSON.stringify(args.proposals),JSON.stringify(args.versions)]));
        return {data:null,error:null};
      }
      if (fn==='read_event_trips_proposal') {
        const r=await db.query<{v:TripsJob|null}>('SELECT read_event_trips_proposal($1,$2,$3,$4,$5) v',
          [args.v,args.d,args.b,args.i,args.at_s]);
        selectedJob=r.rows[0]!.v;
        return {data:selectedJob,error:null};
      }
      if (fn==='event_menu_legacy_add') {
        const result=await db.query<{v:Row}>('SELECT event_menu_legacy_add($1,$2,$3,$4,$5) v',[args.v,args.d,args.b,args.action_at,JSON.stringify(args.p_item)]);
        seed.trip_plan_items!.push(result.rows[0]!.v);
        return {data:result.rows[0]!.v,error:null};
      }
      if (fn==='event_menu_owned_save') {
        const result=await db.query<{v:string}>('SELECT event_menu_owned_save($1,$2,$3,$4) v',[args.v,args.d,args.b,args.i]);
        return {data:result.rows[0]!.v,error:null};
      }
      if (fn==='event_menu_legacy_list' || fn==='event_menu_legacy_action') {
        const list=fn==='event_menu_legacy_list';
        const keys=list?['v','d','s','tr','c','ids']:['v','d','b','i','k','target_trip','plan_item','action_at'];
        const values=keys.map(k=>args[k]);
        const write = () => db.query<{v:unknown}>(`SELECT ${fn}(${keys.map((_,i)=>'$'+(i+1)).join(',')}) v`,values);
        const result = await (list ? atMenuTime(write) : write());
        if (clientPhase && fn==='event_menu_legacy_action' && args.k==='visible_impression' && result.rows[0]!.v==='accepted') {
          const batch=await db.query<{surface:string;trip:string|null}>('SELECT surface,trip FROM event_menu_legacy_responses WHERE id=$1',[args.b]);
          const {surface,trip}=batch.rows[0]!;
          const snap=await db.query<{v:PublishedSnapshot}>('SELECT read_event_menu_shadow($1,$2,$3,$4,$5,$6,$7,$8) v',
            [VIEWER,FIXTURE_SESSION,surface,trip,'Tokyo',[EV,other],JSON.stringify({[EV]:stamp,[other]:stamp}),clientAsOf()]);
          const snapshot=snap.rows[0]!.v;
          const scored=scoreMasterCandidates(snapshot.candidates,snapshot.context);
          assert.equal(scored.rows.find(row=>row.candidate.candidate_id===args.i)?.features.novelty,0);
          evidenceSnapshots.push({name:surface+'/visible-impression',context:snapshot.context,candidates:snapshot.candidates,shadow:rankMasterMenu(snapshot.candidates,snapshot.context)});
        }
        return {data:result.rows[0]!.v,error:null};
      }
      if (fn==='event_menu_session_editor') {
        const result=await db.query<{v:unknown}>('SELECT event_menu_session_editor($1,$2,$3,$4,$5,$6) v',
          [args.p_viewer,args.p_device,args.p_surface,args.p_trip,args.p_city,args.p_search]);
        return {data:result.rows[0]!.v,error:null};
      }
      if (fn==='event_menu_consent_editor') {
        const result=await db.query<{v:unknown}>('SELECT event_menu_consent_editor($1,$2) v',[args.p_viewer,args.p_surface]);
        return {data:result.rows[0]!.v,error:null};
      }
      // 4395 is not installed here. Its own comparison runs in trailPaymentCancellation.db.test.ts (K40). Null: the read failed.
      if (fn==='trail_fare_occurrence_ambiguous') return ambiguousOccurrence===null ? {data:null,error:{message:'Synthetic database unavailable'}} : {data:ambiguousOccurrence,error:null}; if (fn==='trail_fare_late_credit') return {data:null,error:{code:'SCHEMA_MISSING',message:'This feature is awaiting its database upgrade.'}};
      if (fn==='publish_discovery_menu_visit' || fn==='publish_menu_creator_review') {
        const r=await db.query<{v:string}>(`SELECT ${fn}($1,$2,$3,$4,$5) v`,
          [args.p_actor,args.p_kind,args.p_object,args.p_command,JSON.stringify(args.p)]);
        return {data:r.rows[0]!.v,error:null};
      }
      if (fn==='read_discovery_menu_shadow') {
        const r=await db.query<{v:typeof mixed}>('SELECT read_discovery_menu_shadow($1,$2,$3,$4,$5,$6,$7,$8) v',
          [args.p_viewer,args.p_device,args.p_surface,args.p_trip,args.p_city,args.p_now,channelLimit,poolLimit]);
        mixed=r.rows[0]!.v;
        mixedReads++;
        if (mixedReads===1 && changeAfterRead) await db.exec(changeAfterRead);
        return {data:mixed,error:null};
      }
      if (fn==='event_source_review_editor') {
        const result=await db.query<{v:unknown}>('SELECT event_source_review_editor($1) v',[args.p_event]);
        return {data:result.rows[0]!.v,error:null};
      }
      if (fn==='request_route_plan_quote') {
        const result=await db.query<{v:unknown}>('SELECT request_route_plan_quote($1,$2,$3,$4,$5) v',
          [args.p_plan,args.p_viewer,args.p_device,args.p_origin,args.p_visit]);
        if (clientPhase) {
          // The fixture substitutes only the routing producer. The native
          // client requests its stop pair and the worker consumes the queue.
          const jobs=await call('GET','/route-plans/quote-requests/pending',scopedViewer,undefined,headers);
          assert.equal(jobs.status,200,jobs.raw);
          for (const job of jobs.body.requests) {
            const i=job.plan===key(10)?0:1;
            const fare=await call('POST',`/route-plans/${job.plan}/quotes`,scopedViewer,
              measuredQuote(i,crypto.randomUUID(),job.request,clock+600),headers);
            assert.equal(fare.status,200,fare.raw);
          }
        }
        return {data:result.rows[0]!.v,error:null};
      }
      if (fn==='pending_route_plan_quotes') {
        const result=await db.query<{v:unknown}>('SELECT pending_route_plan_quotes($1) v',[args.p_after]);
        return {data:result.rows.map(row=>row.v),error:null};
      }
      if (fn==='complete_route_plan_quote') {
        const result=await db.query<{v:string}>('SELECT complete_route_plan_quote($1,$2,$3) v',
          [args.p_plan,args.p_command,JSON.stringify(args.p)]);
        return {data:result.rows[0]!.v,error:null};
      }
      if(fn==='publish_event_menu' || fn==='publish_trip_access_session') {
        const {p_kind,p_actor,p_device,p_command,p}=args;
        const answer=await db.query<{v:string}>(fn==='publish_event_menu' ? 'SELECT publish_event_menu($1,$2,$3,$4,$5) v' : 'SELECT publish_trip_access_session($1,$2,$3,$4,$5) v',[p_kind,p_actor,p_device,p_command,JSON.stringify(p)]);
        return {data:answer.rows[0]!.v,error:null};
      }
      if(fn==='read_event_menu_shadow') {
        const {p_viewer,p_device,p_surface,p_trip,p_city,p_events,p_versions,p_now}=args;
        const answer=await db.query<{v:PublishedSnapshot}>('SELECT read_event_menu_shadow($1,$2,$3,$4,$5,$6,$7,$8) v',[p_viewer,p_device,p_surface,p_trip,p_city,p_events,JSON.stringify(p_versions),p_now]);
        captured=answer.rows[0]!.v;
        return {data:captured,error:null};
      }
      return {data:null,error:{message:'fixture does not implement this RPC'}};
    }});
    const source={command:key(40),observed_s:clock-20,until_s:clock+600,receipt:'review-1',event_revision:stamp,revision:1,
      place,safety:'PASS',categories:['food'],requirements:[],quality_bp:8000,trend_bp:10000,exposures:40,successes:20,
      quote:{minor:600,currency:'USD',party:2}};
    const sourcePath=(e:string)=>`/events/${e}/reviewed-menu-source`;
    const post=async (path:string,token:string,body:object,status=200,h:Record<string,string>={})=>{
      const reply=await call('POST',path,token,body,h); assert.equal(reply.status,status,JSON.stringify([path,reply.raw])); for(let i=0;i<1100 && comparisons.ended<comparisons.started;i++) await settle(); return reply.body;
    };
    await post(sourcePath(EV),'viewer',source,403);
    const editorPath=`/admin/events/${EV}/source-review`;
    assert.equal((await call('GET',editorPath,'viewer')).status,403);
    const editor=await call('GET',editorPath,'admin');
    assert.equal(editor.status,200,editor.raw);
    assert.equal(Date.parse(editor.body.event_revision),Date.parse(stamp));
    assert.equal(editor.body.price_type,'external');
    assert.equal(editor.body.previous_review,null);
    async function review(event:string, facts:object, status=200, token='admin') {
      const result=await call('PATCH',`/admin/events/${event}/moderate`,token,{action:'review_source',review:facts});
      assert.equal(result.status,status,result.raw);
      return result.body;
    }
    const decision={...source,revision:editor.body.next_revision,event_revision:editor.body.event_revision};
    await review(EV,decision,403,'viewer');
    await review(EV,{...decision,quote:null},400);
    await review(EV,{...decision,until_s:clock-1},409);
    await review(EV,{...decision,event_revision:new Date((clock-201)*1000).toISOString()},409);
    await review(EV,{...decision,reviewed_creator:ADMIN},409);
    await review(EV,decision);
    assert.equal((await review(EV,decision)).status,'replayed');
    const reviewed=await call('GET',editorPath,'admin');
    assert.equal(reviewed.body.next_revision,2);
    assert.equal(reviewed.body.previous_review.receipt,source.receipt);
    await review(EV,{...decision,quality_bp:9999},409);
    await post(sourcePath(EV),'admin',{...source,command:key(140),revision:1},409);
    await review(other,{...source,command:key(41),quote:null,trend_bp:0});
    await review(completed,{...source,command:key(42),quote:null,categories:['nature']});
    await review(EV,{...decision,command:key(149),reviewed_creator:HOST,receipt:'review-2',revision:reviewed.body.next_revision,
      quote:{...decision.quote,minor:650}});
    assert.equal((await review(EV,decision)).status,'replayed');
    await db.exec('RESET ROLE');
    await db.query('UPDATE places SET updated_at=$1',[stamp]);
    await db.query("INSERT INTO trails VALUES ($1,$2,$3,'approved','active',$4)",[trail,HOST,place,stamp]);
    await db.exec("GRANT SELECT ON feature_flags TO service_role; INSERT INTO feature_flags VALUES ('roam_public_live_plans_enabled',true),('shared_moments_enabled',true),('live_places_enabled',true),('external_places_enabled',true),('place_days_enabled',true)");
    await db.query('INSERT INTO posts(id,updated_at,author_id,canonical_place_id) VALUES ($1,$2,$3,$4)',[key(305),stamp,HOST,place]);
    await db.query(`INSERT INTO roam_occurrences VALUES ($1,NULL,$2,$3,$4,1,3,to_timestamp($5),to_timestamp($6),
      to_timestamp($6),to_timestamp($6),true,true,true,false,false)`,[outing,key(305),HOST,place,clock+100,clock+2000]);
    await db.exec('SET ROLE service_role');
    const visit = {command:key(310),receipt:'reviewed-visit',revision:1,place,object_revision:stamp,place_revision:stamp,
      observed_s:clock-20,until_s:clock+600,categories:['food'],channels:['nearby','interest','emerging','curated'],
      capacity:4,party:2,currency:'USD',cost_minor:150,available_from_s:clock+400,available_until_s:clock+1500,
      duration_s:300,availability:'PASS',safety:'PASS',requirements:[],quality_bp:7000,exposures:0,successes:0,trend_bp:0};
    const visitPath=(kind:string,id:string)=>`/admin/discovery/${kind}/${id}/visit-review`;
    await post(visitPath('place',place),'viewer',visit,403);
    const tokyo=(delta:number)=>new Date((clock+delta+9*3600)*1000).toISOString().replace('Z','+09:00');
    const initialHours={zone:'Asia/Tokyo',from:tokyo(-600),until:tokyo(12000),
      windows:[{opensAt:tokyo(10),closesAt:tokyo(6000)}]};
    const initialPlaceVisit={...visit,opening_hours:initialHours};
    await post(visitPath('place',place),'admin',initialPlaceVisit);
    assert.equal((await post(visitPath('place',place),'admin',initialPlaceVisit)).status,'replayed');
    await post(visitPath('place',place),'admin',{...visit,cost_minor:9000},409);
    // The canonical review is the only publisher of general venue hours.
    // Preserve the original ranking inputs after this transaction.
    await db.exec('BEGIN');
    try {
      const at=(delta:number)=>new Date((clock+delta)*1000).toISOString();
      const opening_hours={zone:'UTC',from:at(-600),until:at(7200),windows:[{opensAt:at(10),closesAt:at(6000)}]};
      const published={...visit,command:key(95351),revision:2,opening_hours};
      const path=visitPath('place',place);
      const read=async()=> (await db.query("SELECT opening_hours FROM trip_opportunity_place_reviews WHERE place_id=$1",[place])).rows;
      assert.deepEqual(await read(),[{opening_hours:initialHours}]);
      await post(path,'viewer',published,403);
      await post(visitPath('trail',trail),'admin',published,400);
      await post(visitPath('roam',outing),'admin',{...published,capacity:null,checkpoint:1},400);
      await post(path,'admin',{...published,place_revision:at(-350)},409);
      await post(path,'admin',{...published,opening_hours:{...opening_hours,zone:'Europe/Paris'}},400);
      await post(path,'admin',{...published,opening_hours:{...opening_hours,windows:[{opensAt:at(10),closesAt:at(7201)}]}},400);
      await post(path,'admin',published);
      assert.equal((await post(path,'admin',published)).status,'replayed');
      assert.deepEqual(await read(),[{opening_hours}]);
      await post(path,'admin',{...published,opening_hours:{...opening_hours,windows:[]}},409);
      for(const change of [
        "UPDATE places SET updated_at=updated_at+interval '1 second' WHERE id=$1",
        "UPDATE places SET status='inactive' WHERE id=$1",
        "UPDATE discovery_menu_visits SET terms=jsonb_set(terms,'{until_s}','0') WHERE place_id=$1",
        "UPDATE discovery_menu_visits SET terms=jsonb_set(terms,'{safety}','\"FAIL\"') WHERE place_id=$1",
      ]) {
        await db.exec('SAVEPOINT venue_change; RESET ROLE');
        await db.query(change,[place]);
        await db.exec('SET ROLE service_role');
        assert.deepEqual(await read(),[],change);
        await db.exec('ROLLBACK TO SAVEPOINT venue_change; RELEASE SAVEPOINT venue_change');
      }
      const closed={...published,command:key(95352),revision:3,opening_hours:{...opening_hours,windows:[]}};
      await post(path,'admin',closed);
      assert.equal((await post(path,'admin',published)).status,'replayed');
      assert.deepEqual(await read(),[{opening_hours:closed.opening_hours}]);
      await post(path,'admin',{...visit,command:key(95353),revision:4});
      assert.deepEqual(await read(),[{opening_hours:null}]);
      t.diagnostic('Venue hours checked against review replay, expiry, canonical changes, closure and withdrawal');
    } finally { await db.exec('ROLLBACK'); }

    await post(visitPath('trail',trail),'admin',{...visit,command:key(311),reviewed_creator:ADMIN},409);
    await post(visitPath('trail',trail),'admin',{...visit,command:key(311),reviewed_creator:HOST,channels:['curated'],quality_bp:8500});
    await post(visitPath('roam',outing),'admin',{...visit,command:key(312),checkpoint:1,capacity:null,channels:['interest','emerging']});
    type Observation = Parameters<MasterRankingShadow['observe']>;
    let receive:(entry:Observation)=>void;
    app.locals.masterRankingShadow=createEventMenuShadow((...entry)=>receive(entry),undefined,()=>evaluation);
    for (const [i,surface] of (['pulse','trip_planning'] as const).entries()) {
      const sessionPath=i?`/trips/${TRIP}/plan/event-menu/session`:'/pulse/event-menu/session';
      const terms={command:key(50+i),session:key(60+i),replaces:null,city:'Tokyo',origin,starts_s:clock,ends_s:clock+2200,until_s:clock+900,
        budget_minor:1000,currency:'USD',party:2,menu_size:1,interests:{food:2500},requirements:[],hidden_ids:[]};
      await post(sessionPath,scopedViewer,{...terms,viewer:HOST},400);
      await post(sessionPath,scopedViewer,terms);
      const editorPath=sessionPath+'?city=Tokyo&search=STATION';
      const editor=await call('GET',editorPath,scopedViewer);
      assert.equal(editor.status,200);
      assert.equal(editor.body.current.id,terms.command);
      assert.equal(editor.body.current.share_access,false);
      const shared={...terms,command:key(9591),replaces:terms.command,requirements:['step_free'],share_access:true};
      if(!i) await post(sessionPath,scopedViewer,shared,400);
      else {
        await db.exec('BEGIN');
        try {
          const grants=async()=> (await db.query('SELECT requirements FROM trip_opportunity_access WHERE trip=$1',[TRIP])).rows;
          assert.deepEqual(await grants(),[]);
          await post(sessionPath,scopedViewer,shared);
          assert.equal((await call('GET',editorPath,scopedViewer)).body.current.share_access,true);
          assert.deepEqual(await grants(),[{requirements:['step_free']}]);
          assert.equal((await db.query('SELECT verified FROM trip_opportunity_place_access WHERE place_id=$1',[place])).rows.length,1);
          for (const patch of [{capacity:1},{capacity:null},{availability:'UNKNOWN'},{availability:'FAIL'}]) {
            await db.exec('SAVEPOINT invalid_access; RESET ROLE');
            await db.query("UPDATE discovery_menu_visits SET terms=terms || $1::jsonb WHERE kind='place' AND place_id=$2",[JSON.stringify(patch),place]);
            await db.exec('SET ROLE service_role');
            assert.equal((await db.query('SELECT verified FROM trip_opportunity_place_access WHERE place_id=$1',[place])).rows.length,0);
            await db.exec('ROLLBACK TO SAVEPOINT invalid_access; RELEASE SAVEPOINT invalid_access');
          }
          await db.exec('SAVEPOINT revoke_grant');
          await post(sessionPath,scopedViewer,{...terms,command:key(9592),replaces:shared.command});
          assert.deepEqual(await grants(),[]);
          await db.exec('ROLLBACK TO SAVEPOINT revoke_grant; RESET ROLE');
          await db.exec("UPDATE trip_members SET status='left'; UPDATE trip_members SET status='accepted'; SET ROLE service_role");
          assert.equal((await post(sessionPath,scopedViewer,shared)).status,'replayed');
          assert.deepEqual(await grants(),[],'rejoin and replay must not restore group access');
          t.diagnostic('Group access grant, withdrawal and membership replay verified');
        } finally { await db.exec('ROLLBACK'); }
      }
      assert.deepEqual(editor.body.origins,[{id:origin,name:'Station plaza'}]);
      assert.equal((await call('GET',editorPath,'viewer')).status,401);
      await db.exec("RESET ROLE");
      await db.query("UPDATE places SET city='Osaka' WHERE id=$1",[origin]);
      await db.exec("SET ROLE service_role");
      const retiredOrigin=await call('GET',editorPath,scopedViewer);
      assert.equal(retiredOrigin.body.current.id,terms.command);
      assert.equal(retiredOrigin.body.current.origin_name,null);
      assert.deepEqual(retiredOrigin.body.origins,[]);
      await db.exec("RESET ROLE");
      await db.query("UPDATE places SET city='Tokyo' WHERE id=$1",[origin]);
      await db.exec("SET ROLE service_role");
      const otherCity=await call('GET',sessionPath+'?city=Osaka',scopedViewer);
      if (surface==='pulse') {
        assert.equal(otherCity.status,200);
        assert.equal(otherCity.body.current,null);
        assert.deepEqual(otherCity.body.origins,[]);
      } else {
        assert.equal(otherCity.status,403);
        await db.exec(`RESET ROLE; UPDATE trip_members SET permissions='{"access":"retained_record_only"}'; SET ROLE service_role`);
        assert.equal((await call('GET',editorPath,scopedViewer)).status,403);
        await db.exec(`RESET ROLE; UPDATE trip_members SET permissions='{}'; SET ROLE service_role`);
      }
      await post(sessionPath,scopedViewer,{...terms,command:key(150+i)},409);
      const menuPath=i?`/events/near-trip/${TRIP}`:'/events?surface=pulse&city=Tokyo';
      async function observe(name:string) {
        captured=null;
        const answer=new Promise<Observation>(resolve=>{receive=resolve;});
        const reply=await call('GET',menuPath,scopedViewer);
        assert.equal(reply.status,200,reply.raw);
        const timeout=AbortSignal.timeout(60_000);
        const [result,diagnostic]=await Promise.race([answer,new Promise<never>((_,reject)=>timeout.addEventListener('abort',
          ()=>reject(new Error('Shadow observer was not reached')),{once:true}))]);
        assert.equal(result.status,'ranked',JSON.stringify(result));
        assert.ok(diagnostic && 'legacy_bytes_sha256' in diagnostic);
        assert.equal(diagnostic.legacy_bytes_sha256,createHash('sha256').update(reply.raw).digest('hex'));
        exported.push({name:surface+'/'+name,context:observedSnapshot().context,candidates:observedSnapshot().candidates,
          shadow:result.menu,legacy_body:reply.raw,diagnostic});
        return result.menu;
      }
      assert.deepEqual((await observe('before-fare')).rejections,{ROUTE_UNKNOWN:2});
      const path=`/route-plans/${key(10+i)}/event-menu-fares`;
      const quote={command:key(70+i),observed_s:clock-5,until_s:clock+400,receipt:'round-trip-'+i,context:terms.command,
        plan_revision:stamp,origin_stop:key(20+i),visit_stop:key(30+i),origin_revision:stamp,visit_revision:stamp,place,
        outward:{provider:'measured-transit',mode:'transit',seconds:120},homeward:{provider:'measured-transit',mode:'transit',seconds:350},
        party:2,currency:'USD',cost_minor:300};
      await post(path,scopedViewer,quote,403);
      await post(path,scopedViewer,{...quote,party:3},409,headers);
      if (i) {
        await db.exec("RESET ROLE; UPDATE trip_members SET status='left'; SET ROLE service_role");
        await post(path,scopedViewer,quote,403,headers);
        await db.exec("RESET ROLE; UPDATE trip_members SET status='accepted'; SET ROLE service_role");
      }
      const completePath=`/route-plans/${key(10+i)}/quotes`;
      const requestPath=`/route-plans/${key(10+i)}/quote-requests`;
      const pair={origin_stop:key(20+i),visit_stop:key(30+i)};
      await post(requestPath,'viewer',pair,401);
      const wrongDevice='fixture.'+Buffer.from(JSON.stringify({session_id:key(290)})).toString('base64url')+'.fixture';
      TOKENS[wrongDevice]=VIEWER;
      try { await post(requestPath,wrongDevice,pair,409); } finally { delete TOKENS[wrongDevice]; }
      await post(requestPath,scopedViewer,{...pair,visit_stop:key(30+(1-i))},409);
      await post(requestPath,scopedViewer,{...pair,party:5},400);
      await post(requestPath,scopedViewer,{origin_stop:pair.visit_stop,visit_stop:pair.origin_stop},409);
      const requested=await post(requestPath,scopedViewer,pair);
      assert.equal((await post(requestPath,scopedViewer,pair)).request,requested.request);
      const pendingPath='/route-plans/quote-requests/pending';
      assert.equal((await call('GET',pendingPath,scopedViewer)).status,403);
      const work=await call('GET',pendingPath,scopedViewer,undefined,headers);
      assert.equal(work.status,200,work.raw);
      assert.equal(work.body.requests.length,1);
      assert.equal(work.body.requests[0].request,requested.request);
      assert.equal(work.body.requests[0].context,undefined);
      assert.equal(work.body.requests[0].party,2);
      const measured=measuredQuote(i,quote.command,requested.request,quote.until_s);
      const sendQuote=(body:object,status:number) => post(completePath,scopedViewer,body,status,headers);
      await post(completePath,scopedViewer,measured,403);
      await sendQuote({...measured,inbound:undefined},400);
      await sendQuote({...measured,inbound:{...measured.inbound,is_approximated:true}},400);
      await sendQuote({...measured,inbound:{...measured.inbound,to_stop:pair.visit_stop}},400);
      await sendQuote({...measured,inbound:{...measured.inbound,party:1}},400);
      await sendQuote({...measured,inbound:{...measured.inbound,currency:'CAD'}},400);
      await sendQuote({...measured,inbound:{...measured.inbound,observed_s:clock+200}},400);
      await sendQuote({...measured,inbound:{...measured.inbound,fare_minor:Number.MAX_SAFE_INTEGER}},400);
      await sendQuote({...measured,inbound:{...measured.inbound,until_s:clock-1}},409);
      await sendQuote({...measured,request:key(999)},409);
      if (i) {
        await db.exec("RESET ROLE; UPDATE trip_members SET status='left'; SET ROLE service_role");
        await sendQuote(measured,403);
        assert.deepEqual((await call('GET',pendingPath,scopedViewer,undefined,headers)).body.requests,[]);
        await db.exec("RESET ROLE; UPDATE trip_members SET status='accepted'; SET ROLE service_role");
      }
      assert.equal((await db.query('SELECT * FROM route_plan_completed_quotes WHERE command_id=$1',[quote.command])).rows.length,0);
      assert.equal((await sendQuote(measured,200)).status,'published');
      assert.equal((await sendQuote(measured,200)).status,'replayed');
      assert.deepEqual((await call('GET',pendingPath,scopedViewer,undefined,headers)).body.requests,[]);
      await sendQuote({...measured,inbound:{...measured.inbound,receipt:'changed'}},409);
      const stored=await db.query<{terms:typeof measured}>('SELECT terms FROM route_plan_completed_quotes WHERE command_id=$1',[quote.command]);
      assert.equal(stored.rows.length,1);
      assert.equal(stored.rows[0]!.terms.inbound.receipt,measured.inbound.receipt);
      await post(path,scopedViewer,{...quote,command:key(170+i),observed_s:clock-6},409,headers);
      const legacyHost=app.locals.masterRankingShadow;
      async function discover(label:string,race='') {
        mixedReads=0; changeAfterRead=race;
        let report!:(entry:Observation)=>void;
        const observed=new Promise<Observation>(resolve=>{report=resolve;});
        app.locals.masterRankingShadow=createDiscoveryMenuShadow((...entry)=>report(entry),()=>evaluation);
        try {
          const response=await call('GET',menuPath,scopedViewer);
          assert.equal(response.status,200,response.raw);
          assert.ok(response.body.events.every((row:{id:string})=>row.id!==place && row.id!==trail));
          const [result,receipt]=await Promise.race([observed,new Promise<never>((_,reject)=>
            AbortSignal.timeout(60_000).addEventListener('abort',()=>reject(Error('missing mixed observation'))))]);
          assert.equal(mixedReads,2);
          if (race) { assert.deepEqual(result,{status:'unavailable',reason:'FRESH_RANKING_REQUIRED'}); return; }
          assert.equal(result.status,'ranked',JSON.stringify(result));
          assert.ok(receipt && 'retrieval' in receipt && receipt.retrieval && mixed);
          assert.equal(receipt.legacy_bytes_sha256,createHash('sha256').update(response.raw).digest('hex'));
          assert.equal(receipt.served,false);
          const item={name:surface+'/'+label,reviewed_creators:mixed.reviewed_creators,context:mixed.context,candidates:mixed.candidates,shadow:result.menu,
            retrieval:receipt.retrieval,channelLimit,poolLimit};
          retrievalCases.push(item);
          return item;
        } finally {app.locals.masterRankingShadow=legacyHost;changeAfterRead='';}
      }
      const full=await discover('mixed');
      assert.ok(full);
      assert.deepEqual(full.candidates.map(row=>row.kind).sort(),['outing','outing','outing','place','trail']);
      assert.deepEqual(full.reviewed_creators,{[EV]:HOST,[trail]:HOST});
      assert.doesNotMatch(JSON.stringify(full),/opening_hours|opensAt|closesAt/);
      const rankedPlace=full.candidates.find(row=>row.candidate_id===place);
      assert.ok(rankedPlace);
      assert.equal(Reflect.get(rankedPlace,'available_from_s'),visit.available_from_s);
      assert.equal(Reflect.get(rankedPlace,'available_until_s'),visit.available_until_s);
      await db.exec('BEGIN');
      try {
        await post(visitPath('roam',outing),'admin',{...visit,command:key(330+i),revision:2,checkpoint:1,capacity:null,reviewed_creator:HOST});
        assert.equal((await discover('reviewed-outing'))!.reviewed_creators[outing],HOST);
        // The HTTP query saw the old row. The menu owner sees a correction
        // within the same millisecond, before an offer leaves the service.
        await db.exec(`SAVEPOINT stale_list; RESET ROLE;
          UPDATE events SET updated_at=updated_at+interval '1 microsecond' WHERE id='${EV}'; SET ROLE service_role`);
        const staleList=await call('GET',menuPath,scopedViewer,undefined,{'x-event-menu-evidence':'1'});
        assert.equal(staleList.status,409,staleList.raw);
        assert.doesNotMatch(staleList.raw,/checked|evidenceResponse|source_bindings/);
        await db.exec('ROLLBACK TO stale_list');
        const issued = await db.query<{r:{response:string}}>(
          'SELECT event_menu_legacy_list($1,$2,$3,$4,$5,$6) r',
          [VIEWER,FIXTURE_SESSION,surface,i?TRIP:null,'Tokyo',[EV,other]]);
        const receipt = issued.rows[0]!.r.response;
        assert.ok(receipt);
        await review(EV,{...decision,command:key(335+i),revision:3,receipt:'creator-review-withdrawn',quote:{...decision.quote,minor:650}});
        const cleared=await db.query('SELECT reviewed_creator,creator_review_revision FROM event_menu_source_terms WHERE event_id=$1',[EV]);
        assert.deepEqual(cleared.rows,[{reviewed_creator:null,creator_review_revision:null}]);
        const removed=await discover('creator-withdrawn');
        assert.ok(removed!.candidates.some(c=>c.candidate_id===EV));
        assert.equal(removed!.reviewed_creators[EV],undefined);
        const visible = (event:string) => post('/events/'+event+'/menu-evidence',scopedViewer,
          {response:receipt,kind:'visible_impression'},event===EV?409:200);
        await visible(EV);
        assert.equal((await visible(other)).status,'accepted');
        assert.deepEqual((await db.query('SELECT event FROM event_menu_legacy_actions WHERE response=$1',[receipt])).rows,[{event:other}]);
        t.diagnostic(surface+' refused old creator revision and preserved the unrelated impression');
        await discover('creator-binding-race',`RESET ROLE; UPDATE discovery_menu_visits SET terms=terms-'reviewed_creator'
          WHERE object_id='${outing}'; SET ROLE service_role`);
      } finally {await db.exec('ROLLBACK');}
      assert.equal(full.retrieval.status,'ok');
      assert.equal(new Set(full.candidates.map(row=>row.candidate_id)).size,5);
      // A traveler opens a delivered event that also belongs to the protected
      // slate. A separate Trips owner supplies the complete two-person review.
      const discoveryClock=evaluation;
      // Compare after the group observation and before departure at clock + 90.
      evaluation=clock+75;
      await db.exec('BEGIN');
      try {
        await db.exec('RESET ROLE');
        await db.query("INSERT INTO trip_members VALUES ($1,$2,'accepted','member')",[TRIP,HOST]);
        await db.query('UPDATE event_menu_contexts SET starts_s=$1,hidden_ids=$3 WHERE id=$2',[clock+90,terms.command,[other,trail,place,outing]]);
        await db.exec('SET ROLE service_role');
        const ownerPath=`/trips/${TRIP}/plan/event-menu/group-reviews`;
        const request=key(990+i);
        const termsPath=ownerPath+'/terms?context='+terms.command+'&event='+EV;
        const termsReply=await call('GET',termsPath,scopedViewer);
        assert.equal(termsReply.status,200,JSON.stringify(termsReply.body));
        const {context,event,replaces,currency,price_minor,fare_minor,source_revision,quote:quoteId}=termsReply.body;
        assert.equal(quoteId,quote.command);
        assert.equal((await call('GET',termsPath,'host')).status,401);
        const shared={request,replaces,context,event,attendees:[VIEWER,HOST],
          shares:{[VIEWER]:400,[HOST]:250},currency,price_minor,fare_minor,source_revision,quote:quoteId};
        // A pre-4090 receipt must not reserve the context/candidate key against its new owner.
        await db.query(`INSERT INTO event_trips_group_reviews(context_id,candidate,trip,trip_version,observed_s,expires_s,scenario)
          VALUES ($1,$2,$3,0,$4,$5,'{"participants":[{}]}')`,[context,event,TRIP,clock,clock+100]);
        await post(ownerPath,scopedViewer,{...shared,fare_minor:fare_minor+1},409);
        await post(ownerPath,scopedViewer,shared);
        const replyPath=ownerPath+'/'+request;
        const readOwn=async(token:string)=>(await call('GET',replyPath,token)).body;
        const respond=(token:string,body:object,status=200)=>post(replyPath,token,body,status);
        const approve=async(token:string)=>{
          const mine=await readOwn(token);
          return respond(token,{action:'approve_amount',expected:mine.revision,generation:mine.generation,
            currency:'USD',amount_minor:mine.my_amount_minor});
        };
        const f={calendar_complete:true,recurrence_complete:true,commitments:[],origin_confirmed:true,
          ready_at:clock+90,deadline:clock+2200,endpoint_prep:0,endpoint_access:{},
          budget_minor:1100,reserve_minor:100,walk_limit:1000,modes:['transit'],requirements:[],
          goals:{food:{target:1,weight:1}},coverage:{food:1},use_group_route:true,
          outward_walking:10,return_walking:10,outward_access:{},return_access:{}};
        assert.equal((await call('GET',replyPath,'admin')).status,403);
        assert.deepEqual((await call('GET',ownerPath,'host')).body.requests,[request]);
        await respond('host',{action:'share',expected:0,facts:f,actor:VIEWER},400);
        await respond(scopedViewer,{action:'share',expected:0,facts:f});
        await respond('host',{action:'share',expected:0,facts:f});
        await respond('host',{action:'approve_amount',expected:1,generation:2,currency:'USD',amount_minor:700},409);
        await approve(scopedViewer);
        assert.equal((await db.query('SELECT id FROM event_trips_group_reviews WHERE owner_request=$1',[request])).rows.length,0);
        await approve('host');
        const privileges=await db.query<{ok:boolean}>(`SELECT bool_and(NOT has_table_privilege(r,'event_trips_group_reviews','SELECT')
          AND NOT has_function_privilege(r,'trip_group_review_action(uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE')
          AND NOT has_table_privilege(r,'trip_group_review_responses','SELECT')
          AND NOT has_function_privilege(r,'read_event_trips_proposal(uuid,uuid,uuid,uuid,bigint)','EXECUTE')) ok
          FROM unnest(ARRAY['anon','authenticated']) r`);
        assert.equal(privileges.rows[0]!.ok,true);
        let published!: (entry: Observation) => void;
        const publication=new Promise<Observation>(resolve=>{published=resolve;});
        const handoffHost=createDiscoveryMenuShadow((...entry)=>published(entry),()=>evaluation);
        let releaseIssue!: () => void;
        const holdIssue=new Promise<void>(resolve=>{releaseIssue=resolve;});
        const remember=handoffHost.remember!;
        handoffHost.remember=async (...args)=>{await holdIssue;await remember(...args);};
        app.locals.masterRankingShadow=handoffHost;
        const reply=await call('GET',menuPath,scopedViewer,undefined,{'x-event-menu-evidence':'1'});
        assert.doesNotMatch(reply.raw,/"checked"|"source_bindings"/);
        const selection={viewer:VIEWER,device:FIXTURE_SESSION,response:reply.body.evidenceResponse,item:EV};
        assert.ok(selection.response);
        const count=async()=>db.query(`SELECT (SELECT count(*) FROM trip_plan_items) items,
          (SELECT sum(version) FROM trips) trip_versions,(SELECT count(*) FROM event_rsvps) admissions,
          (SELECT count(*) FROM event_menu_legacy_actions) actions`);
        const beforeItems=(await count()).rows;
        let finish!: (value:Awaited<ReturnType<typeof checkSelectedTrip>>) => void;
        const verdict=new Promise<Awaited<ReturnType<typeof checkSelectedTrip>>>(resolve=>{finish=resolve;});
        const check=handoffHost.reviewSelection!;
        handoffHost.reviewSelection=async input=>{const result=await check(input);finish(result);return result;};
        const detail=await call('GET','/events/'+EV,scopedViewer,undefined,{'x-event-menu-response':selection.response});
        // The public detail completed while the proposal write was still held.
        releaseIssue();
        const [comparison]=await publication;
        assert.equal(comparison.status,'ranked');
        assert.ok(comparison.menu.result.items.some(r=>r.candidate_id===EV));
        assert.equal(detail.status,200,detail.raw);
        assert.doesNotMatch(detail.raw,/proposal_digest|actual_trips_called|calendar_complete/);
        const result=await Promise.race([verdict,new Promise<never>((_,reject)=>AbortSignal.timeout(60_000)
          .addEventListener('abort',()=>reject(Error('missing selection observation'))))]);
        assert.ok('status' in result && result.status==='FEASIBLE',JSON.stringify(result));
        const job=selectedJob as TripsJob|null;
        assert.ok(job);
        if (!native) {
          const receipt = await db.query<{same_time: boolean}>(
            'SELECT issued = to_timestamp($2) AS same_time FROM event_menu_legacy_responses WHERE id=$1',
            [selection.response, job.proposal.issued_s]);
          assert.equal(receipt.rows[0]?.same_time, true, `${surface} receipt and proposal share the review clock`);
        }
        handoffCases.push({surface,job,result});
        assert.deepEqual(await check(selection),result);
        assert.deepEqual((await count()).rows,beforeItems);
        let reads=0;
        const raced=await checkSelectedTrip(selection,async()=>++reads===1 ? job : null,()=>evaluation);
        assert.deepEqual(raced,{error:'FRESH_PROPOSAL_REQUIRED'});
        let tick=evaluation;
        const clockRace=await checkSelectedTrip(selection,async()=>job,()=>tick++);
        assert.deepEqual(clockRace,{error:'FRESH_PROPOSAL_REQUIRED'});
        const expiry=await checkSelectedTrip(selection,undefined,()=>job.proposal.expires_s);
        assert.deepEqual(expiry,{error:'MISSING_REVIEWED_SELECTION'});
        await db.query('UPDATE event_menu_source_terms SET quoted_minor=quoted_minor+1 WHERE event_id=$1',[EV]);
        assert.deepEqual(await check(selection),{error:'MISSING_REVIEWED_SELECTION'});
        await db.query('UPDATE event_menu_source_terms SET quoted_minor=quoted_minor-1 WHERE event_id=$1',[EV]);
        for (const invalid of [{viewer:ADMIN},{device:key(999)},{item:other}]) {
          assert.deepEqual(await check({...selection,...invalid}),{error:'MISSING_REVIEWED_SELECTION'});
        }
        // A changed contribution retires the published receipt and every old payer decision.
        async function freshVerdict(label:string,expected:string) {
          let complete!:()=>void;
          const done=new Promise<void>(resolve=>{complete=resolve;});
          const freshHost=createDiscoveryMenuShadow(()=>complete(),()=>evaluation);
          app.locals.masterRankingShadow=freshHost;
          const page=await call('GET',menuPath,scopedViewer,undefined,{'x-event-menu-evidence':'1'});
          await done;
          const answer=await freshHost.reviewSelection!({...selection,response:page.body.evidenceResponse});
          assert.ok('status' in answer && answer.status===expected,JSON.stringify(answer));
          handoffCases.push({surface,label,job:selectedJob,result:answer});
          return {...selection,response:page.body.evidenceResponse};
        }
        const noCoverage={...f,calendar_complete:undefined};
        await respond('host',{action:'share',expected:2,facts:noCoverage});
        assert.deepEqual(await check(selection),{error:'MISSING_REVIEWED_SELECTION'});
        assert.equal((await readOwn(scopedViewer)).amount_approved,false);
        await respond(scopedViewer,{action:'approve_amount',expected:2,generation:2,currency:'USD',amount_minor:700},409);
        await approve('host'); await approve(scopedViewer);
        const incomplete=await freshVerdict('missing-calendar','NEEDS_INFORMATION');
        await respond('host',{action:'withdraw_amount',expected:4});
        assert.deepEqual(await check(incomplete),{error:'MISSING_REVIEWED_SELECTION'});
        await respond('host',{action:'approve_amount',expected:3,generation:3,currency:'USD',amount_minor:250},409);
        // Actual Trips attendance contributes a protected plan interval for the peer.
        await db.exec('RESET ROLE');
        await db.query("INSERT INTO trip_plan_items(id,trip_id,creator_id,source_type,place_id,starts_at,ends_at) VALUES($1,$2,$3,'place',$4,to_timestamp($5),to_timestamp($6))",
          [key(981),TRIP,HOST,place,clock+620,clock+700]);
        await db.query("INSERT INTO trip_plan_participants VALUES($1,$2,'going')",[key(981),HOST]);
        await db.exec('SET ROLE service_role');
        await respond('host',{action:'share',expected:5,facts:f});
        await approve('host'); await approve(scopedViewer);
        const conflicting=await freshVerdict('native-commitment','INFEASIBLE');
        assert.ok(!JSON.stringify(await readOwn(scopedViewer)).includes(key(981)));
        await db.exec('RESET ROLE');
        await db.query("UPDATE trip_plan_items SET ends_at=ends_at+interval '1 minute' WHERE id=$1",[key(981)]);
        await db.exec('SET ROLE service_role');
        assert.deepEqual(await check(conflicting),{error:'MISSING_REVIEWED_SELECTION'});
        await respond('host',{action:'withdraw_participant',expected:7});
        assert.equal((await readOwn('host')).shared,false);
        assert.equal((await db.query('SELECT id FROM event_trips_group_reviews WHERE owner_request=$1',[request])).rows.length,0);
        await db.exec('RESET ROLE');
        await db.query("UPDATE trip_plan_items SET privacy_scope='private',creator_id=$1 WHERE id=$2",[VIEWER,key(981)]);
        const privatePlace=await db.query<{facts:{complete:boolean,commitments:unknown[]}}>(
          'SELECT trip_group_native_calendar($1,$2,$3,$4) AS facts',[TRIP,HOST,clock+90,clock+2200]);
        assert.equal(privatePlace.rows[0]!.facts.complete,false);
        assert.deepEqual(privatePlace.rows[0]!.facts.commitments,[]);
        await db.query('DELETE FROM trip_plan_items WHERE id=$1',[key(981)]);
        // A next-day rule can already reserve time inside the private day.
        const recBoundary=async (end:string) => {
          const r=await db.query<{complete:boolean}>(`SELECT (public.trip_group_native_calendar($1,$2,
            extract(epoch FROM timestamp with time zone '2026-03-08 23:00+00')::bigint,
            extract(epoch FROM $3::timestamptz)::bigint)->>'recurrence_complete')::boolean AS complete`,[TRIP,VIEWER,end]);
          return r.rows[0]!.complete;
        };
        await db.query(`INSERT INTO trip_commitment_recurrences VALUES
          ($1,'2026-03-09','2026-03-09','UTC',NULL,interval '10 minutes',interval '20 minutes')`,[TRIP]);
        await db.exec('SET ROLE service_role');
        assert.equal(await recBoundary('2026-03-08T23:30:00Z'),true);
        assert.equal(await recBoundary('2026-03-08T23:30:01Z'),false);
        await db.exec('RESET ROLE');
        await db.query('DELETE FROM trip_commitment_recurrences WHERE trip_id=$1',[TRIP]);
        await db.query("INSERT INTO trip_commitment_recurrences VALUES ($1,current_date-1,current_date+1,'UTC',interval '1 hour')",[TRIP]);
        await db.exec('SET ROLE service_role');
        await respond(scopedViewer,{action:'share',expected:(await readOwn(scopedViewer)).revision,facts:f});
        await respond('host',{action:'share',expected:8,facts:f});
        await approve('host'); await approve(scopedViewer);
        await freshVerdict('unassigned-recurrence','NEEDS_INFORMATION');
        await db.exec('RESET ROLE');
        await db.query('DELETE FROM trip_commitment_recurrences WHERE trip_id=$1',[TRIP]);
        await db.query("INSERT INTO trip_members VALUES ($1,$2,'accepted','member')",[TRIP,ADMIN]);
        await db.exec('SET ROLE service_role');
        const allocated={...shared,request:key(998),replaces:request,shares:{[VIEWER]:150,[HOST]:400,[ADMIN]:100}};
        await post(ownerPath,scopedViewer,allocated);
        assert.equal((await call('GET',replyPath,'host')).status,403);
        const replacementPath=ownerPath+'/'+allocated.request;
        const replacement=(await call('GET',replacementPath,'host')).body;
        assert.equal(replacement.my_amount_minor,400);
        assert.equal(replacement.amount_approved,false);
        assert.equal(replacement.shares,undefined);
        const sponsor=(await call('GET',replacementPath,'admin')).body;
        assert.equal(sponsor.my_amount_minor,100);
        assert.deepEqual(sponsor.attendees,[VIEWER,HOST]);
        await post(replacementPath,'admin',{action:'share',expected:0,facts:f});
        await post(replacementPath,'host',{action:'share',expected:0,facts:f});
        await post(replacementPath,scopedViewer,{action:'share',expected:0,facts:f});
        await post(replacementPath,'host',{action:'approve_amount',expected:1,generation:3,currency:'USD',amount_minor:250},409);
        for (const [token,amount] of [['host',400],[scopedViewer,450]] as const) {
          await post(replacementPath,token,{action:'approve_amount',expected:1,generation:3,currency:'USD',amount_minor:amount});
        }
        assert.equal((await db.query('SELECT id FROM event_trips_group_reviews WHERE owner_request=$1',[allocated.request])).rows.length,0);
        await post(replacementPath,'admin',{action:'approve_amount',expected:1,generation:3,currency:'USD',amount_minor:100});
        await freshVerdict('separate-payer','FEASIBLE');
        assert.equal((await db.query('SELECT id FROM event_trips_group_reviews WHERE owner_request=$1',[allocated.request])).rows.length,1);
        await db.exec('RESET ROLE');
        if (surface==='pulse') {
          await db.query("UPDATE trip_members SET status='left' WHERE user_id=$1",[HOST]);
          await db.query("UPDATE trip_members SET status='accepted' WHERE user_id=$1",[HOST]);
        } else {
          await db.query("UPDATE trip_members SET permissions=$1 WHERE user_id=$2",[{access:'retained_record_only'},HOST]);
          await db.query("UPDATE trip_members SET permissions='{}' WHERE user_id=$1",[HOST]);
        }
        await db.exec('SET ROLE service_role');
        assert.equal((await db.query('SELECT id FROM event_trips_group_reviews WHERE owner_request=$1',[allocated.request])).rows.length,0);
        assert.deepEqual((await call('GET',ownerPath,'host')).body.requests,[]);
        assert.equal((await call('GET',replacementPath,'host')).status,403);
        assert.deepEqual(await check(selection),{error:'MISSING_REVIEWED_SELECTION'});

        await db.exec('SAVEPOINT whole_trail');
        try {
          const second=key(700),plan=key(701),layout=key(702),request=key(703),quoteId=key(704),version=key(705);
          const ids=[key(710),key(711),key(712),key(713)];
          await db.exec('RESET ROLE');
          await db.query("UPDATE event_menu_contexts SET hidden_ids='{}' WHERE id=$1",[context]);
          await db.query("INSERT INTO places(id,name,city,status,updated_at) VALUES($1,'Second stop','Tokyo','active',$2)",[second,stamp]);
          await db.query("INSERT INTO route_plans VALUES($1,$2,$3,'active',false,$4)",[plan,VIEWER,TRIP,stamp]);
          for (const [j,pid] of [origin,place,second,origin].entries()) {
            await db.query("INSERT INTO route_stops(id,route_plan_id,source_type,source_id,updated_at,order_index,planned_arrival_time) VALUES($1,$2,'place',$3,$4,$5,to_timestamp($6))",
              [ids[j],plan,pid,stamp,j,clock+[90,450,1050,2200][j]!]);
          }
          await db.exec('SET ROLE service_role');
          const bookingService={kind:serviceKind,issuer:'local-service-owner',occurrence:'reserved-occurrence-12'};
          await post(visitPath('place',second),'admin',{...visit,command:key(707),place:second,receipt:'second reviewed place',
            ...(serviceKind?{booking_service:bookingService}:{})});
          const layoutPath='/v1/discovery/trails/'+trail+'/itinerary';
          const stopSearch=layoutPath+'/stops?q=Second';
          assert.equal((await call('GET',stopSearch,scopedViewer)).status,403);
          assert.deepEqual((await call('GET',stopSearch,'host')).body.stops,[{id:second,name:'Second stop',city:'Tokyo'}]);
          const layoutTerms={id:layout,replaces:null,trail_version:stamp,places:[place,second]};
          await post(layoutPath,scopedViewer,layoutTerms,403);
          await post(layoutPath,'host',layoutTerms);
          const publicLayout=(await call('GET',layoutPath,scopedViewer)).body;
          assert.deepEqual(publicLayout.places,[place,second]);
          assert.equal(publicLayout.can_edit,false);
          assert.equal(publicLayout.editable_stops,null);
          const editorLayout=(await call('GET',layoutPath,'host')).body;
          assert.equal(editorLayout.can_edit,true);
          assert.deepEqual(editorLayout.editable_stops.map((s:{id:string})=>s.id),[place,second]);
          assert.equal(editorLayout.editable_stops[1].name,'Second stop');
          assert.equal((await call('GET',layoutPath,'admin')).body.can_edit,true);
          await post(layoutPath,'host',layoutTerms);
          await post(layoutPath,'host',{...layoutTerms,id:key(730)},409);
          await db.exec('SAVEPOINT author_suspended; RESET ROLE');
          await db.query("INSERT INTO user_account_states(user_id,state) VALUES($1,'suspended')",[HOST]);
          await db.exec('SET ROLE service_role');
          assert.equal((await call('GET',layoutPath,'host')).status,403);
          await post(layoutPath,'host',{...layoutTerms,id:key(731),replaces:layout},403);
          await post(layoutPath,'admin',{...layoutTerms,id:key(731),replaces:layout},403);
          await db.exec('ROLLBACK TO SAVEPOINT author_suspended');
          await db.exec('SAVEPOINT concealed_stop; RESET ROLE');
          await db.query("INSERT INTO hidden_gems VALUES ($1,'sensitive')",[second]);
          await db.exec('SET ROLE service_role');
          assert.equal((await call('GET',layoutPath,scopedViewer)).status,403);
          const concealed=(await call('GET',layoutPath,'host')).body;
          assert.deepEqual((await call('GET',stopSearch,'host')).body.stops,[]);
          assert.equal(concealed.places,null);
          assert.equal(concealed.editable_stops,null);
          assert.equal(concealed.can_edit,true);
          await post(layoutPath,'host',{...layoutTerms,id:key(732),replaces:layout},409);
          assert.equal(concealed.layout,layout);
          await db.exec('ROLLBACK TO SAVEPOINT concealed_stop');
          const base='/trips/'+TRIP+'/plan/whole-trails', own=base+'/'+request;
          const selectionPath='/v1/discovery/trails/'+trail+'/whole-selection';
          const requestBody={id:request,replaces:null,context,layout,plan,attendees:[VIEWER,HOST],payers:[VIEWER,ADMIN]};
          const choices=(await call('GET',base+'/choices',scopedViewer)).body.choices;
          const sameContext=choices.filter((c:{context:string;plan:string})=>c.context===context && c.plan===plan);
          assert.equal(sameContext.length,1);
          assert.deepEqual(sameContext[0].stops.map((s:{id:string})=>s.id),[place,second]);
          assert.deepEqual(sameContext[0].members.map((m:{id:string})=>m.id).sort(),[VIEWER,HOST,ADMIN].sort());
          assert.equal((await call('GET',base+'/choices','host')).status,401);
          const personal={ready_at:f.ready_at,deadline:f.deadline,budget_minor:f.budget_minor,reserve_minor:f.reserve_minor,
            commitments:[],calendar_complete:true,recurrence_complete:true,origin_confirmed:true,endpoint_prep:0,endpoint_access:{},
            modes:['transit'],requirements:[],goals:f.goals,walk_limit:1000,use_group_route:true,stop_coverage:[{food:1},{food:1}]};
          const sessionTerms=terms;
          const compassReviewPath=(id:string,review:{version:string;quote:string;generation:number;revision:number})=>
            '/compass/trips/'+TRIP+'/trail-reviews/'+id+'?'+new URLSearchParams({version:review.version,quote:review.quote,
              generation:String(review.generation),revision:String(review.revision)});
          await db.exec('SAVEPOINT moving_service');
          try {
            const movingRequest=key(9701), movingQuote=key(9702), movingVersion=key(9703);
            // Keep the fixtures on opposite sides of midnight even when this suite runs late in the day.
            const midnight=(Math.ceil((clock+7200)/86400))*86400;
            const returnBy=midnight+1800;
            await db.exec('RESET ROLE');
            await db.query('UPDATE event_menu_contexts SET ends_s=$2 WHERE id=$1',[context,returnBy]);
            const overnight=[
              {id:key(9720),actor:HOST,from:origin,to:second,start:midnight-3600,end:midnight-2700},
              {id:key(9721),actor:HOST,from:second,to:second,start:midnight-2700,end:midnight+900},
              {id:key(9722),actor:HOST,from:second,to:origin,start:midnight+900,end:returnBy},
              {id:key(9723),actor:VIEWER,from:origin,to:origin,start:midnight-3500,end:midnight-2000},
            ];
            for(const item of overnight) {
              await db.query("INSERT INTO trip_reservations(id,trip_id,user_id,type,status,starts_at,ends_at) VALUES($1,$2,$3,'activity','confirmed',to_timestamp($4),to_timestamp($5))",
                [item.id,TRIP,item.actor,item.start,item.end]);
              const decision=await db.query<{v:{mode:string}}>('SELECT trip_reservation_calendar_review($1,$2,$3,$4) v',
                [item.actor,TRIP,item.id,{version:0,mode:'timed',origin:item.from,destination:item.to}]);
              assert.equal(decision.rows[0]?.v.mode,'timed');
            }
            await db.exec('SET ROLE service_role');
            const terms={...visit,command:key(9704),place:second,revision:2,receipt:'moving service review',channels:[],
              booking_service:{kind:'transport',issuer:'local-service-owner',occurrence:'evening-return',
                movement:{end_place:origin,end_revision:stamp,mode:'transit',travel_seconds:180,walking:25}}};
            await post(visitPath('place',second),'admin',{...terms,channels:['nearby']},400);
            await post(visitPath('place',second),'admin',terms);
            ambiguousOccurrence=true;
            assert.equal((await post(visitPath('place',second),'admin',{...terms,revision:3,command:key(9712)},409)).reason,'occurrence_ambiguous');
            ambiguousOccurrence=null;
            await post(visitPath('place',second),'admin',{...terms,revision:3,command:key(9712)},503);
            ambiguousOccurrence=false;
            await post(base,scopedViewer,{...requestBody,id:movingRequest});
            const queue=(await call('GET','/route-plans/trail-quote-requests/pending',scopedViewer,undefined,headers)).body.requests;
            assert.equal(queue.find((row:{request:string})=>row.request===movingRequest).stops[1].end_place,origin);
            const legs=ids.slice(1).map((to,j)=>({from_stop:ids[j],to_stop:to,from_place:[origin,place,origin][j],
              to_place:[place,second,origin][j],party:2,currency:'USD',fare:j===2?0:10,mode:'transit',provider:'fixture-transit',
              receipt:'moving-connection-'+j,walking:0,seconds:j===2?0:120,access:{},observed:clock-5,until:clock+600,
              depart_from:clock+[90,750,1350][j]!,depart_until:clock+[451,1051,2201][j]!}));
            const quote={id:movingQuote,replaces:null,request:movingRequest,legs};
            const quotes='/route-plans/'+plan+'/trail-quotes';
            await post(quotes,scopedViewer,{...quote,legs:legs.map((l,j)=>j===2?{...l,from_place:second}:l)},409,headers);
            await post(quotes,scopedViewer,quote,200,headers);
            const path=base+'/'+movingRequest;
            await post(path+'/allocations',scopedViewer,{id:movingVersion,quote:movingQuote,replaces:null,
              allocations:[{[VIEWER]:150},{[ADMIN]:150},{[VIEWER]:10},{[VIEWER]:10},{}]});
            await post(path+'/responses',scopedViewer,{action:'share',version:movingVersion,expected:0,
              facts:{...personal,currency_limits:{USD:{budget_minor:50000,reserve_minor:0}}}},400);
            for(const token of [scopedViewer,'host','admin']) {
              await post(path+'/responses',token,{action:'share',version:movingVersion,expected:0,
                facts:{...personal,deadline:returnBy,currency_limits:{EUR:{budget_minor:token==='admin'?4000:5000,reserve_minor:50}}}});
            }
            for(const token of [scopedViewer,'host','admin']) {
              const mine=(await call('GET',path,token)).body;
              const scope={version:movingVersion,generation:mine.generation,quote:movingQuote};
              let expected=mine.revision;
              if(mine.attending) await post(path+'/responses',token,{action:'approve_attendance',...scope,expected:expected++});
              if(mine.paying) await post(path+'/responses',token,{action:'approve_payment',...scope,expected,amount:mine.my_amount,currency:'USD'});
            }
            const mine=(await call('GET',path,scopedViewer)).body;
            const preview=(await call('GET','/compass/trips/'+TRIP+'/trail-reviews/'+movingRequest+'?'+
              new URLSearchParams({version:movingVersion,quote:movingQuote,generation:String(mine.generation),revision:String(mine.revision)}),scopedViewer)).body;
            assert.equal(preview.stops[1].end_name,'Station plaza');
            assert.equal(preview.legs[2].from_place,origin);
            assert.deepEqual(preview.additional_fare_budgets,[{currency:'EUR',remaining_minor:'4950'}]);
            const sponsorChoice=(await call('GET',path+'?accounting=selection','admin')).body;
            assert.deepEqual(sponsorChoice.additional_fare_budgets,[{currency:'EUR',remaining_minor:'3950'}]);
            const before=logs.length;
            app.locals.masterRankingShadow=createDiscoveryMenuShadow(()=>{},()=>evaluation);
            await post(selectionPath,scopedViewer,{version:movingVersion,quote:movingQuote,generation:mine.generation});
            assert.ok(logs.slice(before).some(l=>l.msg==='whole FEASIBLE'),JSON.stringify(logs.slice(before)));
            wholeCases.push({surface,label:'moving-service-return',job:wholeJob,now:evaluation,status:'FEASIBLE'});
            const calendars=await db.query<{person:string;ids:string[]}>(
              "SELECT person,ARRAY(SELECT c->>'id' FROM jsonb_array_elements(calendar->'commitments') c) ids FROM trail_itinerary_contributions WHERE version=$1",
              [movingVersion]);
            for(const member of calendars.rows) for(const item of overnight)
              assert.equal(member.ids.includes('reservation:'+item.id),member.person===item.actor);
            await db.exec('SAVEPOINT late_private_return; RESET ROLE');
            await db.query("UPDATE trip_reservations SET ends_at=ends_at+interval '1 second',version=version+1 WHERE id=$1",[key(9722)]);
            await db.exec('SET ROLE service_role');
            await post(selectionPath,scopedViewer,{version:movingVersion,quote:movingQuote,generation:mine.generation},409);
            await db.exec('ROLLBACK TO SAVEPOINT late_private_return');
            // Changed participants, service occurrence and service day all open distinct reviews.
            // Each branch starts from the same approved request and the same receipt history.
            const history=()=>db.query('SELECT to_jsonb(d) AS receipt FROM trail_itinerary_decisions d WHERE version=$1 ORDER BY person,revision',[movingVersion]);
            const originalHistory=(await history()).rows;
            assert.ok(originalHistory.length>=6);
            if (!serviceKind) {
              await verifyTitleHistory(db,TRIP,VIEWER,async()=>Boolean((await db.query<{ok:boolean}>(
                'SELECT trail_request_current(r,$2) ok FROM trail_itinerary_requests r WHERE r.id=$1',[movingRequest,clock])).rows[0]?.ok),
                status=>post(base,scopedViewer,{...requestBody,id:movingRequest},status));
              assert.deepEqual((await history()).rows,originalHistory);
              t.diagnostic('Title history retained the original approvals and replay only with complete evidence');
            }
            for(const change of ['attendee','payer','occurrence','day','detour']) {
              await db.exec('SAVEPOINT amended_scope');
              try {
                const nextRequest=key(9710), nextQuote=key(9711), nextVersion=key(9712);
                const attendee=change==='attendee'?ADMIN:HOST;
                const sponsor=change==='payer'?HOST:ADMIN;
                const day=change==='day'?86400:0;
                if(change==='occurrence' || day) {
                  await post(visitPath('place',second),'admin',{...terms,revision:3,command:key(9713),receipt:'amended reviewed service',
                    available_from_s:terms.available_from_s+day,available_until_s:terms.available_until_s+day,
                    booking_service:{...terms.booking_service,occurrence:day?'next-day-return':'replacement-return'}});
                }
                if(day) {
                  await db.exec('RESET ROLE');
                  await db.query("UPDATE route_stops SET planned_arrival_time=planned_arrival_time+interval '1 day' WHERE route_plan_id=$1",[plan]);
                  await db.query('UPDATE event_menu_contexts SET starts_s=starts_s+$2,ends_s=ends_s+$2 WHERE id=$1',[context,day]);
                  await db.exec('SET ROLE service_role');
                  await post(visitPath('place',place),'admin',{...visit,revision:99,command:key(9714),
                    receipt:'next-day first stop',available_from_s:visit.available_from_s+day,available_until_s:visit.available_until_s+day});
                }
                await post(base,scopedViewer,{...requestBody,id:nextRequest,replaces:movingRequest,attendees:[VIEWER,attendee],payers:change==='detour'?[VIEWER,HOST,ADMIN]:[VIEWER,sponsor]});
                await post(quotes,scopedViewer,{...quote,id:nextQuote,request:nextRequest,legs:legs.map(l=>({...l,
                  depart_from:l.depart_from+day,depart_until:l.depart_until+day,receipt:change+'-'+l.receipt}))},200,headers);
                const amended=base+'/'+nextRequest;
                await post(amended+'/allocations',scopedViewer,{id:nextVersion,quote:nextQuote,replaces:null,
                  allocations:[{[VIEWER]:150},{[sponsor]:150},{[VIEWER]:10},{[VIEWER]:10},{}]});
                for(const token of [scopedViewer,attendee===ADMIN?'admin':'host',sponsor===HOST?'host':'admin']) {
                  const reviewed=(await call('GET',amended,token)).body;
                  assert.equal(reviewed.attendance_approved,false,change);
                  assert.equal(reviewed.payment_approved,false,change);
                  assert.equal(reviewed.my_facts,null,change);
                  const endpoint=compassReviewPath(nextRequest,reviewed);
                  const fresh=await call('GET',endpoint,token);
                  assert.equal(fresh.status,200);
                  assert.equal(fresh.body.attendance_approved,false);
                  assert.equal(fresh.body.payment_approved,false);
                  assert.equal(fresh.body.personal_window_reviewed,false);
                  assert.equal(fresh.body.departure_ready,false);
                  assert.equal((await call('GET',endpoint,'wl')).status,403);
                }
                await post(amended+'/responses',scopedViewer,{action:'approve_payment',version:movingVersion,quote:movingQuote,
                  expected:mine.revision,generation:mine.generation,currency:'USD',amount:mine.my_amount},409);
                assert.deepEqual((await history()).rows,originalHistory,change);
                if(change==='detour') {
                  // A personal connection after the moving stop returns home, before
                  // the same person's overnight reservations. Publish through Route Plans.
                  const ownPlan=key(9730), pickup=key(9731), dropoff=key(9732), command=key(9733);
                  const session='fixture.'+Buffer.from(JSON.stringify({session_id:key(9734)})).toString('base64url')+'.fixture';
                  TOKENS[session]=HOST;
                  try {
                    await db.exec('RESET ROLE');
                    await db.query("INSERT INTO route_plans VALUES($1,$2,$3,'active',false,$4)",[ownPlan,HOST,TRIP,stamp]);
                    await db.query("INSERT INTO route_stops(id,route_plan_id,source_type,source_id,updated_at) VALUES($1,$2,'place',$3,$4),($5,$2,'place',$6,$4)",
                      [pickup,ownPlan,second,stamp,dropoff,origin]);
                    await db.exec('SET ROLE service_role');
                    await post('/trips/'+TRIP+'/plan/event-menu/session',session,
                      {...sessionTerms,session:key(9735),command:key(9736),origin:second,party:1,until_s:clock+2100});
                    const route='/route-plans/'+ownPlan;
                    const request=(await post(route+'/quote-requests',session,{origin_stop:pickup,visit_stop:dropoff})).request;
                    const edge={mode:'transit',provider:'fixture-transit',party:1,currency:'USD',is_approximated:false,
                      observed_s:clock-1,until_s:clock+2050,seconds:25,walking_meters:0,depart_from:clock,depart_until:clock+2000,access:{}};
                    await post(route+'/quotes',session,{command,request,receipt:'moving-private-quote',
                      outbound:{...edge,from_stop:pickup,to_stop:dropoff,fare_minor:45,receipt:'private-return-only'},
                      inbound:{...edge,from_stop:dropoff,to_stop:pickup,fare_minor:0,receipt:'unused-inbound'}},200,headers);
                  } finally { delete TOKENS[session]; }
                  const privateKey=command+':outbound';
                  const roles=[{token:scopedViewer,total:170,limit:5200},{token:'host',total:45,limit:3700},{token:'admin',total:150,limit:4200}];
                  const ride={budget_minor:145,reserve_minor:100,private_walks:[privateKey],commitments:[
                    {id:'personal-errand',place:origin,end_place:second,start:clock+1840,end:clock+1900,travel_seconds:60},
                    {id:'personal-return',place:origin,start:clock+1925,end:clock+1940}]};
                  for(const {token,limit} of roles) {
                    await post(amended+'/responses',token,{action:'share',version:nextVersion,expected:0,facts:{
                      ...personal,deadline:returnBy,currency_limits:{EUR:{budget_minor:limit,reserve_minor:50}},...(token==='host'?ride:{})}});
                  }
                  const approveRoles=async()=>{
                    for(const {token,total} of roles) {
                      const detail=(await call('GET',amended,token)).body;
                      assert.equal(detail.my_amount,total);
                      const head={version:nextVersion,quote:nextQuote,generation:detail.generation};
                      let expected=detail.revision;
                      if(detail.attending) await post(amended+'/responses',token,{...head,expected:expected++,action:'approve_attendance'});
                      await post(amended+'/responses',token,{...head,expected,action:'approve_payment',amount:total,currency:'USD'});
                    }
                  };
                  await approveRoles();
                  const current=(await call('GET',amended,scopedViewer)).body;
                  const head={version:nextVersion,quote:nextQuote,generation:current.generation};
                  const fromLog=logs.length;
                  await post(selectionPath,scopedViewer,head);
                  assert.ok(logs.slice(fromLog).some(l=>l.msg==='whole FEASIBLE'),JSON.stringify(logs.slice(fromLog)));
                  wholeCases.push({surface,label:'moving-paid-detour',job:wholeJob,now:evaluation,status:'FEASIBLE'});
                  for(const {token,total,limit} of roles) {
                    const account=await call('GET',amended+'?accounting=selection',token);
                    assert.equal(account.status,200);
                    const compass=compassReviewPath(nextRequest,account.body);
                    const view=await call('GET',compass,token);
                    assert.equal(view.status,200);
                    assert.equal(view.body.proposed_total,total);
                    assert.equal(view.body.payment_approved,true);
                    assert.equal(view.body.attendance_approved,token!=='admin');
                    assert.equal(view.body.departure_ready,false);
                    assert.deepEqual(view.body.additional_fare_budgets,[{currency:'EUR',remaining_minor:String(limit-50)}]);
                    assert.deepEqual(account.body.additional_fare_budgets,view.body.additional_fare_budgets);
                    assert.equal(view.cacheControl,'private, no-store');
                    assert.equal(account.cacheControl,'private, no-store');
                    if(token==='host') {
                      assert.equal(view.body.private_walks[0].fare,45);
                      assert.deepEqual(view.body.fare_budget,{currency:'USD',remaining_minor:'0',reserve_minor:100,
                        selected_credit_minor:'0',known_exposure_minor:'0',party_reserved_minor:'0'});
                      assert.equal(view.body.valid_until<=clock+2050,true);
                    } else {
                      assert.doesNotMatch(account.raw,/personal-errand|private-return-only|personal-return/);
                      assert.equal(account.raw.includes(privateKey),false);
                      assert.equal(view.body.private_walks,undefined);
                    }
                    assert.doesNotMatch(view.raw,/personal-errand|private-return-only|personal-return/);
                    if(token==='admin') {
                      assert.equal(view.body.stops.length,1);
                      assert.equal(view.body.legs.length,0);
                    }
                  }
                  if(!serviceKind) {
                    await db.exec('SAVEPOINT booked_day');
                    const previousOwners=app.locals.trailFareOwners;
                    try {
                      await bookedTrailDay({db,key,clock,returnBy,stamp,ids,origin,place,second,plan,layout,context,
                        previous:nextRequest,layoutPath,base,visit,headers,personal,trip:TRIP,viewer:VIEWER,companion:HOST,
                        sponsor:ADMIN,organizer:scopedViewer,privateKey,personalPlan:ownPlan,post,
                        get:(path,token)=>call('GET',path,token),compass:compassReviewPath,
                        useOwners:owners=>{app.locals.trailFareOwners=owners;},
                        compare:async(head,label,status)=>{
                          const before=logs.length;
                          await post(selectionPath,scopedViewer,head);
                          assert.ok(logs.slice(before).some(row=>row.msg==='whole '+status),label+' '+JSON.stringify(logs.slice(before)));
                          wholeCases.push({surface,label,job:wholeJob,now:evaluation,status});
                        }});
                      t.diagnostic(surface+' verified three bookings, four posted charges, a private rejoin and withdrawn access');
                    } finally {
                      app.locals.trailFareOwners=previousOwners;
                      await db.exec('ROLLBACK TO SAVEPOINT booked_day; RELEASE SAVEPOINT booked_day');
                    }
                  }
                  for(const boundary of [
                    // The v2 planner cannot rule out unknown routes for this private day.
                    {label:'moving-detour-fare-short',budget:144,deadline:returnBy,status:'NEEDS_INFORMATION'},
                    {label:'moving-detour-return-short',budget:145,deadline:returnBy-1,status:'NEEDS_INFORMATION'},
                  ]) {
                    await db.exec('SAVEPOINT private_limit');
                    try {
                      const owner=(await call('GET',amended,'host')).body;
                      await post(amended+'/responses','host',{action:'share',expected:owner.revision,version:nextVersion,
                        facts:{...owner.my_facts,budget_minor:boundary.budget,deadline:boundary.deadline}});
                      await post(selectionPath,scopedViewer,head,409);
                      await approveRoles();
                      const changed=(await call('GET',amended,scopedViewer)).body;
                      const logStart=logs.length;
                      await post(selectionPath,scopedViewer,{...head,generation:changed.generation});
                      assert.ok(logs.slice(logStart).some(l=>l.msg==='whole '+boundary.status),
                        boundary.label+' '+JSON.stringify(logs.slice(logStart)));
                      wholeCases.push({surface,label:boundary.label,job:wholeJob,now:evaluation,status:boundary.status});
                    } finally { await db.exec('ROLLBACK TO SAVEPOINT private_limit'); }
                  }
                  await db.exec('RESET ROLE');
                  await db.query("UPDATE route_plans SET updated_at=updated_at+interval '1 second' WHERE id=$1",[ownPlan]);
                  await db.exec('SET ROLE service_role');
                  await post(selectionPath,scopedViewer,head,409);
                  const staleOwner=(await call('GET',amended,'host')).body;
                  assert.equal(staleOwner.can_approve,false);
                  const stalePreview=await call('GET',compassReviewPath(nextRequest,staleOwner),'host');
                  assert.equal(stalePreview.status,200);
                  assert.equal(stalePreview.body.departure_ready,false);
                  assert.deepEqual(stalePreview.body.private_walks,[]);
                  assert.deepEqual((await history()).rows,originalHistory);
                  t.diagnostic(surface+' moving service, private fare, overnight return and four role boundaries verified');
                }
              } finally {
                await db.exec('ROLLBACK TO SAVEPOINT amended_scope');
              }
            }
            await db.exec('RESET ROLE');
            await db.query("UPDATE places SET updated_at=updated_at+interval '1 second' WHERE id=$1",[origin]);
            await db.exec('SET ROLE service_role');
            const stale=await db.query<{current:boolean|null}>('SELECT trail_request_current(r,$2) current FROM trail_itinerary_requests r WHERE r.id=$1',[movingRequest,clock]);
            assert.equal(stale.rows.length,1);
            assert.ok(stale.rows[0]!.current === false || stale.rows[0]!.current === null);
          } finally {
            await db.exec('ROLLBACK TO SAVEPOINT moving_service');
          }
          const mixed={...requestBody,id:key(742),stop_attendees:[[HOST,VIEWER],[VIEWER]],leg_passengers:[[HOST,VIEWER],[VIEWER],[VIEWER]]};
          // Stop two's current issuer priced a group of two. A one-person quote requires an actual source revision.
          await post(base,scopedViewer,mixed,409);
          await db.exec('SAVEPOINT mixed_party');
          // Two independent service issuers share one itinerary and processor,
          // but each instruction remains bound to its original payer and receipt.
          const companion = paired
            ? {kind:serviceKind === 'activity' ? 'stay' : 'activity',issuer:'first-visit-owner',occurrence:'first-stop-12'} : null;
          if (companion) await post(visitPath('place',place),'admin',{
            ...visit,command:key(9721),revision:2,booking_service:companion,receipt:'first reviewed place',
          });
          await db.exec('RESET ROLE');
          await db.query("UPDATE discovery_menu_visits SET revision=revision+1,terms=jsonb_set(terms,'{party}','1') WHERE kind='place' AND object_id=$1",[second]);
          await db.exec('SET ROLE service_role');
          await post(base,scopedViewer,{...mixed,leg_passengers:[[HOST,VIEWER],[ADMIN],[VIEWER]]},409);
          await post(base,scopedViewer,mixed);
          const mixedQueue=(await call('GET','/route-plans/trail-quote-requests/pending',scopedViewer,undefined,headers)).body.requests[0];
          assert.deepEqual(mixedQueue.leg_passengers,[[HOST,VIEWER].sort(),[VIEWER],[VIEWER]]);
          const mixedRead=(await call('GET',base+'/'+mixed.id,'host')).body;
          assert.deepEqual(mixedRead.stop_attendees,[[HOST,VIEWER].sort(),[VIEWER]]);
          const mixedLegs=ids.slice(1).map((to,j)=>({from_stop:ids[j],to_stop:to,party:j===0?2:1,currency:'USD',fare:[70,120,110][j]!,
            passengers:mixed.leg_passengers[j],capacity:j===0?2:1,mode:'transit',provider:'fixture-transit',receipt:'mixed-'+j,walking:0,
            seconds:120,access:{},observed:clock-5,until:clock+600,depart_from:clock+[90,750,1350][j]!,depart_until:clock+[451,1051,2201][j]!}));
          const mixedQuote={id:key(743),replaces:null,request:mixed.id,legs:mixedLegs};
          await post('/route-plans/'+plan+'/trail-quotes',scopedViewer,{...mixedQuote,legs:mixedLegs.map((l,j)=>j===0?{...l,capacity:1}:l)},409,headers);
          await post('/route-plans/'+plan+'/trail-quotes',scopedViewer,{...mixedQuote,legs:mixedLegs.map((l,j)=>j===1?{...l,passengers:[HOST]}:l)},409,headers);
          await post('/route-plans/'+plan+'/trail-quotes',scopedViewer,mixedQuote,200,headers);
          const mixedVersion=key(744), mixedPath=base+'/'+mixed.id;
          await post(mixedPath+'/allocations',scopedViewer,{id:mixedVersion,quote:mixedQuote.id,replaces:null,
            allocations:[{[VIEWER]:150},{[ADMIN]:150},{[VIEWER]:70},{[ADMIN]:120},{[VIEWER]:110}]});
          for (const token of [scopedViewer,'host','admin']) {
            await post(mixedPath+'/responses',token,{action:'share',version:mixedVersion,expected:0,facts:token==='host' ? {...personal,ready_at:clock+91,deadline:clock+2100,endpoint_prep:60}:personal});
          }
          for (const token of [scopedViewer,'host','admin']) {
            const mine=(await call('GET',mixedPath,token)).body;
            let expected=mine.revision;
            const binding={version:mixedVersion,generation:mine.generation,quote:mixedQuote.id};
            await post(mixedPath+'/responses',token,{action:'approve',...binding,expected,amount:mine.my_amount,currency:'USD'},409);
            if(mine.attending) await post(mixedPath+'/responses',token,{action:'approve_attendance',...binding,expected:expected++});
            if(mine.paying) await post(mixedPath+'/responses',token,{action:'approve_payment',...binding,expected,amount:mine.my_amount,currency:'USD'});
          }
          app.locals.masterRankingShadow=createDiscoveryMenuShadow(()=>{},()=>evaluation);
          const olderEvaluator=await db.query('SELECT * FROM ready_whole_trail($1,$2,$3,$4,$5)',[VIEWER,FIXTURE_SESSION,trail,mixedVersion,clock]);
          assert.equal(olderEvaluator.rows.length,0);
          const mixedPick=(await call('GET',selectionPath,scopedViewer)).body.reviews[0];
          const compassPath='/compass/trips/'+TRIP+'/trail-reviews/'+mixed.id;
          const compassFor=async(token:string)=>{
            const personal=(await call('GET',mixedPath,token)).body;
            return call('GET',compassReviewPath(mixed.id,personal),token);
          };
          const hostPreview=await compassFor('host');
          assert.equal(hostPreview.status,200,JSON.stringify(hostPreview.body));
          assert.deepEqual(hostPreview.body.stops.map((s:{place:string})=>s.place),[place]);
          assert.equal(hostPreview.body.legs.length,1);
          assert.equal(hostPreview.body.ready_at,clock+91);
          assert.equal(hostPreview.body.return_by,clock+2100);
          assert.equal(hostPreview.body.endpoint_prep,60);
          assert.equal(hostPreview.body.personal_window_reviewed,true);
          assert.equal(hostPreview.body.legs[0].from_place,origin);
          await db.exec('SAVEPOINT member_routines; RESET ROLE');
          const ruleId=key(691);
          await db.query(`INSERT INTO trip_commitment_recurrences(id,trip_id,effective_from,effective_until,timezone,duration,place_id)
            VALUES($1,$2,current_date-1,current_date+1,'UTC',interval '1 hour',$3)`,[ruleId,TRIP,place]);
          await db.exec('SET ROLE service_role');
          const rulePath=mixedPath+'/routines';
          const listed=await call('GET',rulePath,scopedViewer);
          assert.equal(listed.status,200);
          const listedRule=listed.body.rules.find((r:any)=>r.rule===ruleId);
          assert.equal(listedRule.attending,null);
          const choose={rule:ruleId,revision:listedRule.revision,version:listed.body.version,attending:true};
          await post(rulePath,scopedViewer,choose);
          assert.equal((await call('GET',rulePath,scopedViewer)).body.rules[0].attending,true);
          assert.equal((await call('GET',rulePath,'host')).body.rules[0].attending,null);
          await post(rulePath,scopedViewer,{...choose,revision:'0'.repeat(64)},409);
          await db.exec('RESET ROLE');
          await db.query("UPDATE trip_commitment_recurrences SET duration=interval '2 hours' WHERE id=$1",[ruleId]);
          await db.exec('SET ROLE service_role');
          assert.equal((await call('GET',rulePath,scopedViewer)).body.rules[0].attending,null);
          await db.exec('ROLLBACK TO SAVEPOINT member_routines');
          const payerPreview=(await compassFor('admin')).body;
          assert.equal(payerPreview.proposed_total,270);
          assert.equal(payerPreview.return_by,personal.deadline);
          assert.equal(payerPreview.stops[0].attending,false);
          assert.equal(payerPreview.legs[0].riding,false);
          assert.equal(payerPreview.departure_ready,false);
          assert.equal(payerPreview.funding,'unverified');
          assert.equal(payerPreview.my_facts,undefined);
          assert.equal(payerPreview.allocation_editor,undefined);
          assert.equal((await call('GET',compassPath+'?version='+mixedVersion+'&quote='+mixedQuote.id+'&generation=3&revision=999','admin')).status,409);
          assert.equal((await call('GET',compassPath+'?version='+mixedVersion+'&quote='+mixedQuote.id+'&generation=3&revision=2','wl')).status,403);
          if (process.env.TRIPS_SIMULATOR_FIXTURE && surface==='pulse') {
            // Only synthetic identities on this test's loopback listener. The handset uses the sponsor's existing review.
            writeFileSync(process.env.TRIPS_SIMULATOR_FIXTURE,JSON.stringify({base:'http://127.0.0.1:'+((server.address() as {port:number}).port),trip:TRIP,actor:ADMIN,request:mixed.id}));
            const deadline=Date.now()+240000;
            let actions:string[]=[];
            while (Date.now()<deadline) {
              const receipts=await db.query<{action:string}>("SELECT action FROM trail_itinerary_decisions WHERE person=$1 AND version=$2 ORDER BY revision",[ADMIN,mixedVersion]);
              actions=receipts.rows.map(r=>r.action);
              if(actions.includes('withdraw_payment') && actions.at(-1)==='approve_payment') break;
              await new Promise(resolve=>setTimeout(resolve,500));
            }
            assert.deepEqual(actions,['share','approve_payment','withdraw_payment','approve_payment']);
            t.diagnostic('Simulator sponsor receipts '+actions.join(', '));
            return;
          }
          const beforeMixed=logs.length;
          await post(selectionPath,scopedViewer,{version:mixedVersion,quote:mixedQuote.id,generation:mixedPick.generation});
          assert.ok(logs.slice(beforeMixed).some(l=>l.msg==='whole NEEDS_INFORMATION'),JSON.stringify(logs.slice(beforeMixed)));
          wholeCases.push({surface,label:'mixed-missing-return',job:wholeJob,now:evaluation,status:'NEEDS_INFORMATION'});
          let fareProcessor:ReturnType<typeof createFakePaymentProvider>;
          async function checkFarePayments(fareQuote:string,feasible:boolean,exerciseVoid=false){
            const fares=mixedPath+'/fare-payments', personalHistory=base+'/fare-instructions';
            const preview=()=>call('GET',fares,'admin');
            assert.equal((await call('GET',fares,'host')).status,403);
            const unavailable=await preview();
            assert.equal(unavailable.status,200,JSON.stringify(unavailable.body));
            assert.deepEqual(unavailable.body.offers.filter((o:{line:number})=>o.line===1).map((o:{amount:number,token:string|null})=>[o.amount,o.token]),[[120,null]]);
            const payments=createFakePaymentProvider({env:LOCAL_ENV});
            fareProcessor=payments;
            const expectedLocator={trip:TRIP,request:mixed.id,quote:fareQuote,line:1,receipt:'mixed-1'};
            const accepted={issuer:'fixture-transit',booking:'fixture-booking-'+surface+'-'+fareQuote,receipt:'carrier-receipt',
              state:'confirmed',valid_until:clock+500,locator:expectedLocator,
              billing:{amount_minor:120,currency:'USD',shares:{[ADMIN]:120}},settlement:{processor:payments.id,chargeModel:'platform',recipientRef:null,recipientCountry:null},
              terms:{leg:mixedLegs[1],passengers:[VIEWER],origin_stop:ids[0],return_stop:ids[3],origin,from_place:place,to_place:second}};
            let observed:unknown=accepted;
            const duplicateBooking={...accepted,billing:{amount_minor:110,currency:'USD',shares:{[VIEWER]:110}},locator:{...expectedLocator,line:2,receipt:'mixed-2'},
              terms:{...accepted.terms,leg:mixedLegs[2],from_place:second,to_place:origin}};
            let cancellationRecord:unknown=null;
            const cancelReceipt={locator:expectedLocator,issuer:accepted.issuer,booking:accepted.booking,native_receipt:accepted.receipt,
              void_receipt:'fixture-void-'+fareQuote,state:'canceled',billing:'void_uncaptured',retained_minor:0};
            const owners={payments,carriers:new Map([['fixture-transit',{readCancellation:async()=>cancellationRecord,lookup:async(ref:typeof expectedLocator)=>{
              if(ref.line===1) return observed;
              return ref.line===2 ? duplicateBooking : null;
            }}]])};
            app.locals.trailFareOwners=owners;
            const verifiedFare=(await preview()).body.offers[0];
            assert.ok(verifiedFare.token,JSON.stringify(verifiedFare));
            const command={action:'authorize',line:1,token:verifiedFare.token};
            for (const changed of [{billing:{amount_minor:120,currency:'USD',shares:{[HOST]:120}}},{terms:{...accepted.terms,passengers:[HOST]}},{state:'pending'},{valid_until:clock-1},
              {booking:'different-booking'},{receipt:'different-receipt'}]) {
              observed={...accepted,...changed};
              await post(fares,'admin',command,409);
            }
            observed=accepted;
            await post(fares,'host',command,409);
            await post(fares,'admin',{...command,line:0},409);
            observed={...accepted,booking:'replaced-without-a-new-quote'};
            assert.equal((await preview()).body.offers[0].token,null);
            await post(fares,'admin',command,409);
            observed=accepted;
            const grant=(await post(fares,'admin',command)).instruction;
            assert.equal((await post(fares,'admin',command)).instruction,grant);
            observed={...accepted,booking:'replaced-without-a-new-quote'};
            const changedNative=(await preview()).body.offers[0];
            assert.equal(changedNative.token,null);
            assert.equal(changedNative.recorded,true);
            await post(fares,'admin',command,409);
            observed=accepted;
            const otherFare=(await call('GET',fares,scopedViewer)).body.offers.find((o:{line:number})=>o.line===2);
            assert.equal(otherFare.token,null);
            await post(fares,scopedViewer,{action:'authorize',line:2,token:command.token},409);
            assert.deepEqual((await call('GET',personalHistory,scopedViewer)).body.instructions,[]);
            assert.equal((await call('GET',personalHistory,'host')).body.instructions.length,0);
            const scope={actor:ADMIN,target:TRIP,request_id:mixed.id};
            const {idempotencyKey,reference,payerProfileId,capture,...price}=await buildCharge({key:'fare',recipientRef:null,
              serviceMinor:109,chargeModel:'platform'});
            assert.equal(price.amount.amountMinor,120);
            if(surface==='pulse' && feasible && !exerciseVoid) {
              const readCoPayerBalance=async()=>{
                const review=(await call('GET',mixedPath,scopedViewer)).body;
                const params=new URLSearchParams({version:review.version,quote:review.quote,generation:String(review.generation),revision:String(review.revision)});
                const projection=await call('GET',compassPath+'?'+params,scopedViewer);
                assert.equal(projection.status,200);
                return projection.body.fare_budget.remaining_minor;
              };
              const coPayerRemaining=Number(await readCoPayerBalance());
              assert.ok(Number.isSafeInteger(coPayerRemaining) && coPayerRemaining>21);
              await db.exec('SAVEPOINT page_history; RESET ROLE');
              await db.query(`WITH older AS (
                INSERT INTO trail_fare_bookings(issuer,booking,binding,quote_id,line_index,trip_id,invoice)
                  SELECT 'page-fixture','local-'||i,'{}',md5('historical-fare-'||i)::uuid,1,(SELECT trip_id FROM trail_fare_instructions WHERE id=$1),'{}'::jsonb FROM generate_series(1,21) i
                  RETURNING *)
                INSERT INTO trail_fare_instructions(request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,
                  native_receipt,material,valid_until,created_at)
                  SELECT g.request_id,g.trip_id,g.version_id,b.quote_id,1,g.payer,b.issuer,b.booking,'synthetic',
                    g.material||jsonb_build_object('issuer',b.issuer,'booking',b.booking,'native_receipt','synthetic'),
                    g.valid_until,'2020-01-01T00:00:00Z'::timestamptz FROM older b,trail_fare_instructions g WHERE g.id=$1`,[grant]);
              await db.exec('SET ROLE service_role');
              const first=(await call('GET',personalHistory,'admin')).body;
              assert.equal(first.instructions.length,20);
              assert.equal(first.instructions[0].id,grant);
              assert.ok(first.next);
              const older=personalHistory+'?'+new URLSearchParams(first.next);
              const last=(await call('GET',older,'admin')).body;
              assert.equal(last.next,null);
              assert.equal(last.instructions.length,2);
              assert.equal(new Set([...first.instructions,...last.instructions].map(x=>x.id)).size,22);
              assert.deepEqual((await call('GET',older,'host')).body.instructions,[]);
              assert.equal((await call('GET',personalHistory+'?before=bad','admin')).status,400);
              let attempted=false;
              const blockedProvider={...payments,createPaymentIntent:async(req:Parameters<typeof payments.createPaymentIntent>[0])=>{
                attempted=true; return payments.createPaymentIntent(req);
              }};
              assert.equal(await openTrailFareIntent(scope,1,command.token,grant,price,{...owners,payments:blockedProvider}),'refused');
              assert.equal(attempted,false);
              assert.equal((await call('GET',personalHistory,'admin')).body.instructions[0].claimed,false);
              await db.exec('RESET ROLE');
              // Give the same distinct historical invoices to the other named payer.
              await db.query(`UPDATE trail_fare_instructions SET payer=$1::uuid,
                material=material||jsonb_build_object('payer',($1::uuid)::text) WHERE issuer='page-fixture'`,[VIEWER]);
              await db.exec('SET ROLE service_role');
              assert.equal((await call('GET',personalHistory,'admin')).body.instructions.length,1);
              assert.equal(await openTrailFareIntent(scope,1,command.token,grant,price,{...owners,payments:blockedProvider}),'refused');
              assert.equal(attempted,false);
              assert.equal((await call('GET',personalHistory,'admin')).body.instructions[0].claimed,false);
              // Divide the co-payer's actual remaining budget among the 21 historical fixtures.
              const setPriorTotal=async (total:number)=>{
                await db.exec('RESET ROLE');
                await db.query(`WITH shares AS (SELECT id,CASE WHEN row_number() OVER (ORDER BY id)=1
                  THEN $1::int - 20 ELSE 1 END AS amount FROM trail_fare_instructions WHERE issuer='page-fixture')
                  UPDATE trail_fare_instructions g SET material=g.material||jsonb_build_object(
                    'amount_minor',s.amount,'native_amount_minor',s.amount) FROM shares s WHERE s.id=g.id`,[total]);
                await db.exec('SET ROLE service_role');
              };
              await setPriorTotal(coPayerRemaining+1);
              assert.equal(await readCoPayerBalance(),'-1');
              assert.equal(await openTrailFareIntent(scope,1,command.token,grant,price,{...owners,payments:blockedProvider}),'refused');
              assert.equal(attempted,false);
              await setPriorTotal(coPayerRemaining);
              assert.equal(await readCoPayerBalance(),'0');
              const stopAtProcessor={...payments,createPaymentIntent:async()=>{attempted=true;throw new Error('fixture dispatch observed');}};
              assert.equal(await openTrailFareIntent(scope,1,command.token,grant,price,{...owners,payments:stopAtProcessor}),'reconciling');
              assert.equal(attempted,true);
              await db.exec('ROLLBACK TO SAVEPOINT page_history');
            }
            const myInstructions=async()=>(await call('GET',personalHistory,'admin')).body.instructions;
            assert.equal((await myInstructions())[0].state,'authorized_by_payer');
            assert.equal(await openTrailFareIntent(scope,1,command.token,grant,{...price,amount:{...price.amount,amountMinor:121}},owners),'refused');
            if(!feasible){
              assert.equal(await openTrailFareIntent(scope,1,command.token,grant,price,owners),'refused');
              assert.equal((await myInstructions())[0].processorExposure,0);
              cancellationRecord=cancelReceipt;
              await post(fares,'admin',{action:'request_void',instruction:grant});
              assert.equal((await myInstructions())[0].state,'withdrawn');
              await post(fares,'admin',command,409);
              delete app.locals.trailFareOwners;
              return;
            }
            let originalIntent:PaymentIntentSnapshot;
            const lost={...owners,payments:{...payments,createPaymentIntent:async(req:Parameters<typeof payments.createPaymentIntent>[0])=>{
              const reply=await payments.createPaymentIntent(req);
              assert.ok(reply.status==='ok' || reply.status==='requires_action');
              originalIntent=reply.value;
              throw new Error('fixture interrupted after the processor accepted the request');
            }}};
            assert.equal(await openTrailFareIntent(scope,1,command.token,grant,price,lost),'reconciling');
            assert.equal((await myInstructions())[0].processorExposure,120);
            assert.equal((await myInstructions())[0].state,'reconciling');
            if(surface==='pulse') {
              await post(fares,'admin',{action:'withdraw',instruction:grant});
              assert.equal(await openTrailFareIntent(scope,1,command.token,grant,price,owners),'refused');
            }
            assert.equal(await recoverTrailFareIntent(payments,{...originalIntent!,reference:{kind:'trail_fare',id:key(790)}},createMemoryLedger()),false);
            const [delivery]=payments.control.webhooks.deliver();
            assert.ok(delivery);
            const hooks={provider:payments,tax:fakeTax(),store:createMemoryStore(),ledger:createMemoryLedger(),
              newId:()=>key(795),now:()=>new Date(clock*1000),paymentsOperational:()=>({operational:false,reason:'fixture'}),
              bookingParties:async()=>{throw new Error('Unexpected RAB booking access');},personVerified:async()=>('unreadable' as const)};
            assert.equal((await processPaymentWebhook(hooks,{...delivery,rawBody:delivery.rawBody+' '})).httpStatus,400);
            payments.control.script.failNextOperation('getPaymentIntent','provider_unreachable');
            assert.equal((await processPaymentWebhook(hooks,delivery)).httpStatus,503);
            assert.equal((await processPaymentWebhook(hooks,delivery)).body.outcome,'applied');
            assert.equal((await processPaymentWebhook(hooks,delivery)).body.outcome,'duplicate');
            // An empty processor-event cache still cannot make a second database link or receipt.
            assert.equal((await processPaymentWebhook({...hooks,store:createMemoryStore()},delivery)).body.outcome,'applied');
            assert.equal(hooks.ledger.postings.size,0);
            if(surface!=='pulse') assert.equal(await openTrailFareIntent(scope,1,command.token,grant,price,owners),'linked');
            const [payment]=await myInstructions();
            assert.equal(payment.state,'pending',JSON.stringify(payment));
            assert.equal(payment.intent,undefined);
            await post(fares,'host',{action:'withdraw',instruction:grant},409);
            // A withdrawal releases what it can at once. Here the processor does not answer, so the payment stays open.
            payments.control.script.failNextOperation('cancelPaymentIntent','provider_unreachable');
            assert.deepEqual(await post(fares,'admin',{action:'withdraw',instruction:grant}),{withdrawn:true,state:'reconciling',hold:'releasing'});
            await post(fares,'admin',command,409);
            assert.equal(await openTrailFareIntent(scope,1,command.token,grant,price,owners),'refused');
            assert.equal((await myInstructions())[0].withdrawn,true);
            assert.equal((await myInstructions())[0].state,'pending');
            const intent=intentHandle(originalIntent!);
            assert.equal((await payments.confirmPaymentIntent({intent,idempotencyKey:'fixture-confirm',paymentMethodRef:'pm',returnUrl:null})).status,'ok');
            assert.equal((await myInstructions())[0].state,'held');
            assert.equal((await myInstructions())[0].processorExposure,120);
            const exposureFor=async(token:string)=>{
              const h=(await call('GET',mixedPath,token)).body;
              const projection=await call('GET',compassPath+'?'+new URLSearchParams({version:h.version,quote:h.quote,
                generation:String(h.generation),revision:String(h.revision)}),token);
              assert.equal(projection.status,200);
              assert.equal(projection.body.departure_ready,false);
              return projection.body;
            };
            const retainFareCase=async(label:string,projection:Awaited<ReturnType<typeof exposureFor>>,currentBooking:string|null)=>{
              const read=await payments.getPaymentIntent(intent);
              assert.equal(read.status,'ok'); if(read.status!=='ok') throw new Error();
              const snapshot=read.value;
              fareCases.push({surface,label,payer:ADMIN,currency:accepted.billing.currency,booking:accepted.booking,
                original:accepted.billing.shares[ADMIN],selected:currentBooking,canceled:cancellationRecord===cancelReceipt,
                provider:{state:snapshot.state,captured:snapshot.amountCapturedMinor,refunded:snapshot.amountRefundedMinor,held:snapshot.amountCapturableMinor},
                limit:personal.budget_minor,planned:projection.proposed_total,result:projection.fare_budget});
            };
            if(exerciseVoid) {
              const voidCommand={action:'request_void',instruction:grant};
              for(const changed of [{native_receipt:'wrong'},{retained_minor:25},{booking:'different'},{state:'pending'}]){
                cancellationRecord={...cancelReceipt,...changed};
                await post(fares,'admin',voidCommand,409);
              }
              cancellationRecord=cancelReceipt;
              assert.equal((await myInstructions())[0].can_void,true);
              assert.equal((await preview()).body.offers[0].token,null);
              await post(fares,'host',voidCommand,409);
              payments.control.script.failNextOperation('cancelPaymentIntent','provider_unreachable');
              const uncertain=await post(fares,'admin',voidCommand);
              assert.equal(uncertain.state,'held');
              const [unreleased]=await myInstructions();
              assert.equal(unreleased.void_requested,true);
              assert.equal(unreleased.processorExposure,120);
              await retainFareCase('void-pending',await exposureFor('admin'),null);
              assert.equal((await post(fares,'admin',voidCommand)).state,'canceled');
              assert.equal((await post(fares,'admin',voidCommand)).state,'canceled');
              assert.equal((await myInstructions())[0].processorExposure,0);
              await retainFareCase('void-confirmed',await exposureFor('admin'),null);
              assert.equal(await openTrailFareIntent(scope,1,command.token,grant,price,owners),'refused');
              delete app.locals.trailFareOwners;
              return;
            }
            // Independent processor evidence can arrive after the app permission was withdrawn.
            assert.equal((await payments.capturePaymentIntent({intent,idempotencyKey:'fixture-capture',amountMinor:'full',partial:null})).status,'ok');
            assert.equal((await myInstructions())[0].state,'captured');
            const moneyEvent=payments.control.webhooks.deliver().at(-1);
            assert.ok(moneyEvent);
            assert.equal((await processPaymentWebhook(hooks,moneyEvent)).httpStatus,200);
            assert.equal((await processPaymentWebhook(hooks,moneyEvent)).httpStatus,200);
            assert.equal(hooks.ledger.postings.size,1);
            assert.equal((await myInstructions())[0].processorExposure,120);
            assert.equal((await payments.refundPayment({intent,idempotencyKey:'fixture-refund',amountMinor:30,reason:'service_unavailable',
              refundPlatformFee:false,reverseTransfer:false})).status,'ok');
            for(const event of payments.control.webhooks.deliver()) assert.equal((await processPaymentWebhook(hooks,event)).httpStatus,200);
            assert.equal(hooks.ledger.postings.size,2);
            if(native) {
              const {paymentLedgerAdapter}=await import('../services/payments/bookingPayments/ledgerAdapter.js');
              const ledger=paymentLedgerAdapter({rpc:async(name:string,args:{p:unknown})=>{
                assert.ok(['payment_account_ensure','payment_post_transaction'].includes(name));
                const {rows}=await db.query<{v:unknown}>(`SELECT public.${name}($1::jsonb) v`,[JSON.stringify(args.p)]);
                return {data:rows[0].v,error:null};
              }});
              for(let i=0;i<2;i++) {
                const repeat=await processPaymentWebhook({...hooks,store:createMemoryStore(),ledger},moneyEvent);
                assert.equal(repeat.httpStatus,200,JSON.stringify(repeat.body));
              }
              await db.exec('RESET ROLE');
              const money=await db.query(`SELECT t.kind,sum(e.amount_minor)::text balance,count(*)::int entries FROM payment_transactions t
                JOIN payment_ledger_entries e ON e.transaction_id=t.id WHERE t.scope='trail_fare' AND t.cause_id=$1
                GROUP BY t.kind ORDER BY t.kind`,[grant]);
              assert.deepEqual(money.rows,[{kind:'capture',balance:'0',entries:2},{kind:'refund',balance:'0',entries:2}]);
              await db.exec('SET ROLE service_role');
            }
            const refunded=(await myInstructions())[0];
            assert.deepEqual([refunded.state,refunded.captured,refunded.refunded,refunded.processorExposure],['partially_refunded',120,30,90]);
            payments.control.script.failNextOperation('getPaymentIntent','provider_unreachable');
            const disconnected=(await myInstructions())[0];
            assert.equal(disconnected.state,'reconciling');
            assert.equal(disconnected.processorExposure,120);
            assert.equal(disconnected.last_verified.captured,120);
            assert.equal(disconnected.last_verified.refunded,30);
            assert.equal(disconnected.last_verified.clientSecret,undefined);
            assert.equal((await myInstructions())[0].processorExposure,90);
            const sponsor=await exposureFor('admin');
            const selectedBudget=async()=>{
              const reply=await call('GET',mixedPath+'?accounting=selection','admin');
              assert.equal(reply.status,200);
              return reply.body.selection_budget;
            };
            assert.deepEqual(await selectedBudget(),sponsor.fare_budget);
            assert.deepEqual(sponsor.fare_processor_exposure,[{currency:'USD',amount_minor:'90'}]);
            assert.deepEqual(sponsor.fare_budget,{currency:'USD',party_reserved_minor:'0',selected_credit_minor:'120',known_exposure_minor:'120',reserve_minor:personal.reserve_minor,
              remaining_minor:String(personal.budget_minor-personal.reserve_minor-sponsor.proposed_total)});
            observed={...accepted,booking:'different-native-booking'};
            await retainFareCase('active-refunded',sponsor,accepted.booking);
            const unselected=await exposureFor('admin');
            assert.deepEqual(await selectedBudget(),unselected.fare_budget);
            assert.equal(unselected.fare_budget.selected_credit_minor,'0');
            assert.equal(Number(unselected.fare_budget.remaining_minor),Number(sponsor.fare_budget.remaining_minor)-120);
            await retainFareCase('different-selection',unselected,'different-native-booking');
            observed=accepted;
            cancellationRecord=cancelReceipt;
            const corrected=await exposureFor('admin');
            assert.equal(corrected.fare_budget.selected_credit_minor,'0');
            assert.equal(corrected.fare_budget.known_exposure_minor,'90');
            await retainFareCase('canceled-refunded',corrected,null);
            assert.deepEqual((await exposureFor('host')).fare_processor_exposure,[]);
            await db.exec('SAVEPOINT expired_review; RESET ROLE');
            await db.query('DELETE FROM trail_itinerary_requests WHERE id=$1',[mixed.id]);
            await db.exec('SET ROLE service_role');
            assert.equal((await preview()).status,403);
            const [historical]=await myInstructions();
            assert.equal(historical.id,grant);
            assert.equal(historical.processorExposure,90);
            assert.equal((await call('GET',personalHistory,'host')).body.instructions.length,0);
            await db.exec('ROLLBACK TO SAVEPOINT expired_review');
            delete app.locals.trailFareOwners;
            return grant as string;
          }
          await db.exec('SAVEPOINT incomplete_fare');
          await checkFarePayments(mixedQuote.id,false);
          await db.exec('ROLLBACK TO SAVEPOINT incomplete_fare');
          const sponsorBefore=(await call('GET',mixedPath,'admin')).body;
          const unchangedSplit={id:key(746),quote:mixedQuote.id,replaces:mixedVersion,
            allocations:[{[VIEWER]:150},{[ADMIN]:150},{[VIEWER]:70},{[ADMIN]:120},{[VIEWER]:110}]};
          assert.equal((await post(mixedPath+'/allocations',scopedViewer,unchangedSplit)).version,mixedVersion);
          assert.deepEqual((await call('GET',mixedPath,'admin')).body,sponsorBefore);
          await db.exec('SAVEPOINT unaffected_host');
          const awayFromHost={...unchangedSplit,id:key(782),allocations:[{[VIEWER]:150},{[VIEWER]:150},{[VIEWER]:70},{[ADMIN]:120},{[ADMIN]:110}]};
          await post(mixedPath+'/allocations',scopedViewer,awayFromHost);
          const getParty=async(token:string)=>(await call('GET',mixedPath,token)).body;
          const carried=await getParty('host');
          assert.equal(carried.facts_shared,true);
          assert.equal(carried.attendance_approved,true);
          assert.equal((await getParty('admin')).payment_approved,false);
          assert.equal((await getParty(scopedViewer)).attendance_approved,false);
          const lineage=async(ver:string)=>(await db.query<{carried_from:string;carry_until:number;source_revision:number}>(
            'SELECT carried_from,carry_until,source_revision FROM trail_itinerary_contributions WHERE version=$1 AND person=$2',[ver,HOST])).rows[0]!;
          assert.equal((await lineage(awayFromHost.id)).carried_from,mixedVersion);
          const again={...unchangedSplit,id:key(783),replaces:awayFromHost.id};
          await post(mixedPath+'/allocations',scopedViewer,again);
          const descendant=await getParty('host');
          assert.equal(descendant.attendance_approved,true);
          assert.equal((await lineage(again.id)).carried_from,awayFromHost.id);
          assert.equal((await lineage(again.id)).carry_until,(await lineage(awayFromHost.id)).carry_until);
          await post(mixedPath+'/responses','host',{action:'withdraw_attendance',version:again.id,quote:mixedQuote.id,
            generation:descendant.generation,expected:descendant.revision});
          await post(mixedPath+'/allocations',scopedViewer,{...awayFromHost,id:key(784),replaces:again.id});
          assert.equal((await getParty('host')).attendance_approved,false);
          await db.exec('ROLLBACK TO SAVEPOINT unaffected_host');
          const nextSplit={id:key(745),quote:mixedQuote.id,replaces:mixedVersion,
            allocations:[{[ADMIN]:150},{[VIEWER]:150},{[VIEWER]:70},{[ADMIN]:120},{[VIEWER]:110}]};
          await post(mixedPath+'/allocations',scopedViewer,nextSplit);
          await post(mixedPath+'/allocations',scopedViewer,unchangedSplit,409);
          const revised=(await call('GET',mixedPath,'admin')).body;
          assert.deepEqual(revised.previous_my_shares,[0,150,0,120,0]);
          assert.deepEqual(revised.my_shares,[150,0,0,120,0]);
          assert.equal(revised.my_amount,270);
          assert.equal(revised.payment_approved,false);
          assert.equal(revised.allocation_editor,null);
          assert.equal((await call('GET',mixedPath,'host')).body.previous_my_shares,null);
          assert.equal((await call('GET',mixedPath,'host')).body.attendance_approved,false);
          const fareEndpoint='/route-plans/'+plan+'/trail-quotes';
          const pendingRoutes=async()=> (await call('GET','/route-plans/trail-quote-requests/pending',scopedViewer,undefined,headers)).body.requests;
          assert.deepEqual(mixedQueue.additional_legs,[{from_index:1,to_index:3,from_stop:ids[1],to_stop:ids[3],passengers:[HOST]}]);
          assert.ok((await pendingRoutes()).some((q:{request:string})=>q.request===mixed.id));
          const direct={...mixedLegs[1]!,from_stop:ids[1],to_stop:ids[3],passengers:[HOST],fare:51,receipt:'host-direct-home',seconds:80};
          const expandedQuote={id:key(750),request:mixed.id,replaces:mixedQuote.id,legs:[...mixedLegs,direct]};
          for(const bad of [{to_stop:ids[2]},{from_stop:ids[2]},{passengers:[VIEWER]},{until:clock-1}]) {
            await post(fareEndpoint,scopedViewer,{...expandedQuote,legs:[...mixedLegs,{...direct,...bad}]},409,headers);
          }
          await post(fareEndpoint,scopedViewer,expandedQuote,200,headers);
          assert.ok(!(await pendingRoutes()).some((q:{request:string})=>q.request===mixed.id));
          await post(selectionPath,scopedViewer,{version:mixedVersion,quote:mixedQuote.id,generation:mixedPick.generation},409);
          const runPersonalReview=async(reqId:string,quote:string,ver:string,stopCount:number,hostDeadline:number,label:string,status:string,hostFacts:Record<string,unknown>={})=>{
            const path=base+'/'+reqId;
            for(const token of [scopedViewer,'host','admin']) {
              const mine=(await call('GET',path,token)).body;
              await post(path+'/responses',token,{action:'share',expected:mine.revision,version:ver,facts:{...personal,
                deadline:token==='host'?hostDeadline:personal.deadline,endpoint_prep:token==='host'?60:0,
                stop_coverage:Array.from({length:stopCount},()=>({food:1})),...(token==='host'?hostFacts:{})}});
            }
            for(const token of [scopedViewer,'host','admin']) {
              const mine=(await call('GET',path,token)).body;
              const head={version:ver,quote,generation:mine.generation};
              let expected=mine.revision;
              if(mine.attending) await post(path+'/responses',token,{...head,expected:expected++,action:'approve_attendance'});
              if(mine.paying) await post(path+'/responses',token,{...head,expected,action:'approve_payment',amount:mine.my_amount,currency:'USD'});
            }
            const head=(await call('GET',path,'host')).body;
            const start=logs.length;
            await post(selectionPath,scopedViewer,{version:ver,quote,generation:head.generation});
            assert.ok(logs.slice(start).some(l=>l.msg==='whole '+status),label+': '+JSON.stringify(logs.slice(start)));
            wholeCases.push({surface,label,job:wholeJob,now:evaluation,status});
            const preview=await call('GET','/compass/trips/'+TRIP+'/trail-reviews/'+reqId+'?'+new URLSearchParams({
              version:ver,quote,generation:String(head.generation),revision:String(head.revision)}),'host');
            assert.equal(preview.status,200);
            assert.equal(preview.body.return_by,hostDeadline);
            return preview.body;
          };
          await post(mixedPath+'/allocations',scopedViewer,{id:key(751),replaces:null,quote:expandedQuote.id,
            allocations:[...unchangedSplit.allocations,{[ADMIN]:51}]});
          // First stop ends at +750. The direct journey takes 80 seconds and this traveler needs 60 to prepare.
          const directPreview=await runPersonalReview(mixed.id,expandedQuote.id,key(751),2,clock+890,'early-return-exact','FEASIBLE');
          if(serviceKind) {
            const path=mixedPath+'/fare-payments';
            const locator={trip:TRIP,request:mixed.id,quote:expandedQuote.id,line:expandedQuote.legs.length+1,receipt:'second reviewed place'};
            const payments=createFakePaymentProvider({env:LOCAL_ENV});
            const accepted={locator,issuer:bookingService.issuer,booking:'native-'+serviceKind,receipt:'original-service-receipt',
              terms:{service:bookingService,stop:ids[2],place:second,start:clock+1050,end:clock+1050+visit.duration_s,
                currency:'USD',price:150,passengers:[VIEWER],source_revision:2,source_receipt:locator.receipt},
              billing:{amount_minor:150,currency:'USD',shares:{[ADMIN]:150}},state:'confirmed',valid_until:clock+500,
              settlement:{processor:payments.id,chargeModel:'platform',recipientRef:null,recipientCountry:null}};
            // Keep the owner stores separate from Trips and from each other. The
            // client can lose access without changing a confirmed native booking.
            async function serviceStore(initial:unknown) {
              const store=native && (companion || initial===accepted) ? await openRaceFixture() : null;
              let record=initial;
              if(store) {
                t.after(()=>store.close());
                await store.exec('CREATE TABLE native_service(id boolean PRIMARY KEY CHECK(id), body jsonb NOT NULL)');
                await store.query('INSERT INTO native_service VALUES(true,$1)',[initial]);
              }
              return {
                unavailable:false,
                async read() {
                  if(this.unavailable) throw Error('owner publication unavailable');
                  return store ? (await store.query('SELECT body FROM native_service')).rows[0]!.body : record;
                },
                async revise(next:unknown) {
                  if(store) await store.query('UPDATE native_service SET body=$1',[next]);
                  else record=next;
                },
              };
            }
            const secondService=await serviceStore(accepted);
            let credit:unknown=null;
            const owners={payments,carriers:new Map([[bookingService.issuer,{lookup:async(ref:typeof locator)=>{
              assert.deepEqual(ref,locator);return secondService.read();},readRefundCredit:async()=>credit}]])};
            const firstLocator={...locator,line:expandedQuote.legs.length,receipt:'first reviewed place'};
            const firstReceipt={...accepted,issuer:companion?.issuer,booking:'first-native-booking',receipt:'first-native-receipt',
              locator:firstLocator,billing:{...accepted.billing,shares:{[VIEWER]:150}},
              terms:{...accepted.terms,service:companion,stop:ids[1],place,start:clock+450,end:clock+750,
                passengers:[HOST,VIEWER].sort(),source_receipt:firstLocator.receipt}};
            const firstService=await serviceStore(firstReceipt);
            let firstCredit:unknown=null;
            if(companion) owners.carriers.set(companion.issuer,{
              lookup:async ref=>{assert.deepEqual(ref,firstLocator);return firstService.read();},
              readRefundCredit:async()=>firstCredit,
            });
            app.locals.trailFareOwners=owners;
            const currentApproval=(await call('GET',mixedPath,scopedViewer)).body;
            const headParams=new URLSearchParams({version:currentApproval.version,quote:currentApproval.quote,generation:String(currentApproval.generation),revision:String(currentApproval.revision)});
            const incomplete=async()=> (await call('GET',compassPath+'?'+headParams,scopedViewer)).body;
            if(native && companion) {
              const published=async()=>{
                await db.exec('RESET ROLE');
                try {return (await db.query('SELECT booking,receipt FROM trail_service_observations WHERE version=$1 ORDER BY booking',[currentApproval.version])).rows;}
                finally {await db.exec('SET ROLE service_role');}
              };
              const one={booking:firstReceipt.booking,receipt:firstReceipt.receipt};
              const two={booking:accepted.booking,receipt:accepted.receipt};
              secondService.unavailable=true;
              assert.equal((await incomplete()).departure_ready,false);
              assert.deepEqual(await published(),[one]);
              firstService.unavailable=true;
              secondService.unavailable=false;
              assert.equal((await incomplete()).departure_ready,false);
              assert.deepEqual(await published(),[one,two]);
              firstService.unavailable=false;
              assert.equal((await incomplete()).departure_ready,false,'publication alone is not funding');
              assert.deepEqual(await published(),[one,two]);
              t.diagnostic('Independent service publications retained both original receipts across opposite outages');
            }
            assert.equal((await incomplete()).departure_ready,false);
            await db.exec('RESET ROLE');
            const before=await db.query('SELECT booking,receipt FROM trail_service_observations WHERE version=$1 AND stop=$2',[currentApproval.version,ids[2]]);
            assert.deepEqual(before.rows,[{booking:accepted.booking,receipt:accepted.receipt}]);
            await db.exec('SET ROLE service_role');
            if(native && !companion) {
              const {prepareMixedOwners}=await import('./helpers/trailMixedRecoveryFixture.js');
              const nativePair=await openRaceFixture();
              t.after(()=>nativePair.close());
              const mixedOwners=await prepareMixedOwners(db,TRIP,VIEWER,mixed.id,currentApproval.version,nativePair,owners);
              await db.exec('RESET ROLE');
              // The owner fixtures are inside a rollback-only savepoint.
              await installMixedChecks();
              await db.exec('SET ROLE service_role');
              assert.equal(mixedOwners.pairs.length,1);
              const pair=mixedOwners.pairs[0]!;
              await post(mixedPath+'/service-recovery',scopedViewer,pair);
              await db.exec('RESET ROLE');
              secondService.unavailable=true;
              assert.equal(await mixedOwners.work(false),'waiting');
              assert.deepEqual(mixedOwners.counts(),[0,0]);
              secondService.unavailable=false;
              await mixedOwners.due(pair.id);
              await assert.rejects(mixedOwners.work(true),/lost RAB reply/);
              await mixedOwners.due(pair.id);
              secondService.unavailable=true;
              assert.equal(await mixedOwners.work(false),'reconciling');
              assert.deepEqual(mixedOwners.counts(),[1,0]);
              secondService.unavailable=false;
              await mixedOwners.due(pair.id);
              await secondService.revise({...accepted,receipt:'unreviewed-correction'});
              assert.equal(await mixedOwners.work(false),'reconciling');
              assert.deepEqual(mixedOwners.counts(),[1,0]);
              await secondService.revise(accepted);
              await mixedOwners.due(pair.id);
              assert.equal(await mixedOwners.work(false),'reconciling');
              await mixedOwners.admit(pair.roam);
              await mixedOwners.checkPublishedAdmission(pair.id,pair.roam);
              await mixedOwners.due(pair.id);
              assert.equal(await mixedOwners.work(false),'completed');
              await mixedOwners.checkCompleted(pair.roam);
              assert.deepEqual(mixedOwners.counts(),[1,1]);
              await db.exec('SET ROLE service_role');
              t.diagnostic('Roam waited for the independent '+serviceKind+' receipt before completing the paid pair');
            }
            await secondService.revise({...accepted,receipt:'unreviewed-correction'});
            assert.equal((await incomplete()).departure_ready,false);
            await secondService.revise(accepted);
            const mine=async()=> (await call('GET',path,'admin')).body.offers.find((o:{line:number})=>o.line===locator.line);
            const entry=await mine();assert.equal(entry.kind,serviceKind);assert.ok(entry.token,JSON.stringify(entry));
            const authorize={action:'authorize',line:locator.line,token:entry.token};
            await post(path,scopedViewer,authorize,409);
            const instruction=(await post(path,'admin',authorize)).instruction;
            assert.equal((await post(path,'admin',authorize)).instruction,instruction);
            await secondService.revise({...accepted,receipt:'different-receipt'});
            await post(path,'admin',{action:'place_hold',instruction},409);
            await secondService.revise(accepted);
            const {idempotencyKey,reference,payerProfileId,capture,...pricing}=await buildCharge({key:'service-fixture',recipientRef:null,serviceMinor:136,chargeModel:'platform'});
            assert.equal(pricing.amount.amountMinor,150);
            const checkout=async()=>({pricing,paymentMethodRef:'pm'});
            app.locals.trailFareOwners={...owners,checkout};
            let firstInstruction:string|undefined;
            if(companion) {
              const firstOffer=(await call('GET',path,scopedViewer)).body.offers.find((o:{line:number})=>o.line===firstLocator.line);
              assert.ok(firstOffer?.token,JSON.stringify(firstOffer));
              const consent={action:'authorize',line:firstLocator.line,token:firstOffer.token};
              await post(path,'admin',consent,409);
              firstInstruction=(await post(path,scopedViewer,consent)).instruction;
              assert.ok(firstInstruction && firstInstruction!==instruction);
              for(const [action,state] of [['place_hold','held'],['capture','captured']]) {
                assert.equal((await post(path,scopedViewer,{action,instruction:firstInstruction})).state,state);
              }
            }
            // A valid instruction does not travel to another payer, review
            // or trip. Test each dimension separately before the real hold.
            const otherReview=base+'/'+request+'/fare-payments';
            const otherTrip=path.replace('/trips/'+TRIP+'/', '/trips/'+key(983)+'/');
            assert.notEqual(otherReview,path);
            assert.notEqual(otherTrip,path);
            for(const action of ['place_hold','withdraw','capture','request_void']) {
              await post(path,scopedViewer,{action,instruction},409);
              await post(otherReview,'admin',{action,instruction},409);
              await post(otherTrip,'admin',{action,instruction},409);
            }
            await post(path,'admin',{action:'reconcile',instruction},400);
            await post(path,'admin',{action:'capture',instruction,payer:VIEWER},400);
            await db.exec('SAVEPOINT service_withdrawal');
            await post(path,'admin',{action:'withdraw',instruction});
            await post(path,'admin',{action:'place_hold',instruction},409);
            await post(path,'admin',{action:'capture',instruction},409);
            await db.exec('ROLLBACK TO SAVEPOINT service_withdrawal');
            assert.equal((await post(path,'admin',{action:'place_hold',instruction})).state,'held');
            let dispatched=0;
            app.locals.trailFareOwners={...owners,checkout,payments:{...payments,
              capturePaymentIntent:async(command:Parameters<typeof payments.capturePaymentIntent>[0])=>{
                dispatched++;
                assert.equal(command.idempotencyKey,'trail-fare-capture:'+instruction);
                const outcome=await payments.capturePaymentIntent(command);
                assert.equal(outcome.status,'ok');
                if(serviceKind==='transport') {
                  // The provider has already accepted this operation. Trip
                  // membership changes before the acknowledgment reaches Trips.
                  await db.exec('SAVEPOINT accepted_before_revocation; RESET ROLE');
                  await db.query("UPDATE trip_members SET status='left' WHERE trip_id=$1 AND user_id=$2",[TRIP,ADMIN]);
                  await db.exec('SET ROLE service_role');
                }
                throw new Error('Fixture lost acknowledgement after capture');
              }}};
            assert.equal((await post(path,'admin',{action:'capture',instruction})).state,'captured');
            assert.equal((await post(path,'admin',{action:'capture',instruction})).state,'captured');
            assert.equal(dispatched,1);
            if(serviceKind==='transport') {
              assert.equal((await call('GET',path,'admin')).status,403);
              await post(path,'admin',authorize,409);
              await post(path,scopedViewer,{action:'capture',instruction},409);
              const privateHistory=async(token:string)=>(await call('GET',base+'/fare-instructions',token)).body.instructions;
              const retained=(await privateHistory('admin')).find((r:{id:string})=>r.id===instruction);
              assert.equal(retained.processorExposure,150);
              assert.ok(!(await privateHistory(scopedViewer)).some((r:{id:string})=>r.id===instruction));
              await db.exec('RESET ROLE');
              await db.query("UPDATE trip_members SET status='accepted' WHERE trip_id=$1 AND user_id=$2",[TRIP,ADMIN]);
              await db.exec('SET ROLE service_role');
              await post(path,'admin',authorize,409);
              assert.equal((await call('GET',path,'admin')).status,403);
              assert.equal(dispatched,1);
              // Continue the separate refund scenario from the pre-revocation
              // snapshot. Its processor receipt must reconcile without dispatch.
              await db.exec('ROLLBACK TO SAVEPOINT accepted_before_revocation');
              assert.equal((await post(path,'admin',{action:'capture',instruction})).state,'captured');
              assert.equal(dispatched,1);
              t.diagnostic('Revocation before acknowledgment retained the payer receipt and refused stale authority on rejoin');
            }
            app.locals.trailFareOwners={...owners,checkout};
            const history=async()=> (await call('GET',path,'admin')).body.instructions.find((r:{id:string})=>r.id===instruction);
            assert.equal((await history()).refund_offer,null);
            const {paymentLedgerAdapter}=await import('../services/payments/bookingPayments/ledgerAdapter.js');
            const ledger=paymentLedgerAdapter({rpc:async(name:string,args:{p:unknown})=>{
              assert.ok(['payment_account_ensure','payment_post_transaction'].includes(name));
              return {data:(await db.query<{v:unknown}>(`SELECT public.${name}($1::jsonb) v`,[JSON.stringify(args.p)])).rows[0]!.v,error:null};
            }});
            const hooks={provider:payments,tax:fakeTax(),store:createMemoryStore(),ledger,newId:()=>key(895),now:()=>new Date(clock*1000),
              paymentsOperational:()=>({operational:false,reason:'fixture'}),bookingParties:async()=>{throw new Error('Unexpected booking read');},personVerified:async()=>('unreadable' as const)};
            let publicationInterrupted=false;
            const publishCharges=async()=>{
              for(const delivery of payments.control.webhooks.deliver()) {
                if(!publicationInterrupted) {
                  let attempted=false;
                  const unavailableLedger={...ledger,post:async()=>{
                    attempted=true;
                    throw new Error('Fixture interrupted journal publication');
                  }};
                  const first=await processPaymentWebhook({...hooks,ledger:unavailableLedger},delivery);
                  if(attempted) {
                    assert.equal(first.httpStatus,503);
                    publicationInterrupted=true;
                  }
                }
                assert.equal((await processPaymentWebhook(hooks,delivery)).httpStatus,200);
                assert.equal((await processPaymentWebhook(hooks,delivery)).httpStatus,200);
              }
            };
            if(native && companion) {
              // Keep both service receipts. Fund the four actual carrier legs,
              // including the companion's separate, earlier return.
              const receipts=expandedQuote.legs.map((leg,line)=>({
                ...accepted,issuer:leg.provider,booking:'ride-'+line,receipt:'ride-receipt-'+line,
                locator:{...locator,line,receipt:leg.receipt},
                billing:{currency:'USD',amount_minor:leg.fare,shares:{[line%2===0?VIEWER:ADMIN]:leg.fare}},
                terms:{leg,passengers:leg.passengers,origin_stop:ids[0],return_stop:ids[3],origin,
                  from_place:[origin,place,second,place][line],to_place:[place,second,origin,origin][line]},
              }));
              owners.carriers.set('fixture-transit',{lookup:async ref=>{
                const ride=receipts[ref.line]!;
                assert.deepEqual(ref,ride.locator);
                return ride;
              },readRefundCredit:async()=>null});
              const funding={version:currentApproval.version,quote:currentApproval.quote,generation:currentApproval.generation,currency:'USD'};
              assert.equal((await post(mixedPath+'/funding','admin',funding)).reserved,true);
              for(const [line,ride] of receipts.entries()) {
                const member=line%2===0?scopedViewer:'admin';
                const offer=(await call('GET',path,member)).body.offers.find((o:{line:number})=>o.line===line);
                assert.ok(offer?.token,JSON.stringify(offer));
                const pay=(await post(path,member,{action:'authorize',line,token:offer.token})).instruction;
                const {idempotencyKey,reference,payerProfileId,capture,...price}=await buildCharge({
                  key:'ride-'+line,recipientRef:null,serviceMinor:[64,109,100,46][line]!,chargeModel:'platform'});
                assert.equal(price.amount.amountMinor,ride.billing.amount_minor);
                app.locals.trailFareOwners={...owners,checkout:async()=>({pricing:price,paymentMethodRef:'pm'})};
                assert.equal((await post(path,member,{action:'place_hold',instruction:pay})).state,'held');
                assert.equal((await post(path,member,{action:'capture',instruction:pay})).state,'captured');
              }
              app.locals.trailFareOwners={...owners,checkout};
              assert.equal((await incomplete()).departure_ready,false,'unposted captures cannot fund departure');
              await publishCharges();
              const ready=await incomplete();
              assert.deepEqual([ready.commitment,ready.funding,ready.departure_ready],['confirmed','confirmed',true]);
              firstService.unavailable=true;
              assert.equal((await incomplete()).departure_ready,false);
              firstService.unavailable=false;
              const historyRows=async()=>{
                await db.exec('RESET ROLE');
                try {
                  return (await db.query<{decisions:unknown;receipts:unknown}>(`SELECT
                    (SELECT jsonb_agg(d ORDER BY person,revision) FROM trail_itinerary_decisions d WHERE version=$1) decisions,
                    (SELECT jsonb_agg(o ORDER BY stop) FROM trail_service_observations o WHERE version=$1) receipts`,
                    [currentApproval.version])).rows[0]!;
                } finally {await db.exec('SET ROLE service_role');}
              };
              const preservedReview=await historyRows();
              assert.ok(Array.isArray(preservedReview.receipts) && preservedReview.receipts.length===2);
              assert.ok(Array.isArray(preservedReview.decisions) && preservedReview.decisions.length>0);
              for(const conflicting of [
                {...accepted,booking:'different-booking'},
                {...accepted,terms:{...accepted.terms,start:accepted.terms.start+86400,end:accepted.terms.end+86400}},
                {...accepted,terms:{...accepted.terms,source_revision:3}},
                {...accepted,receipt:'corrected-service'},
                {...accepted,valid_until:clock},
                {...accepted,terms:{...accepted.terms,passengers:[HOST]}},
                {...accepted,billing:{...accepted.billing,shares:{[VIEWER]:150}}},
              ]) {
                await secondService.revise(conflicting);
                assert.equal((await incomplete()).departure_ready,false);
                assert.deepEqual(await historyRows(),preservedReview);
              }
              await secondService.revise(accepted);
              assert.equal((await incomplete()).departure_ready,true);
              // A change to the roster must retire the entire approval even if
              // the same identity, status and role are restored afterwards.
              for(const [person,token,action] of [[HOST,'host','approve_attendance'],[ADMIN,'admin','approve_payment']] as const) {
                const mine=(await call('GET',mixedPath,token)).body;
                const previous={action,version:mine.version,quote:mine.quote,generation:mine.generation,expected:mine.revision,
                  ...(action==='approve_payment'?{amount:mine.my_amount,currency:'USD'}:{})};
                assert.equal(action==='approve_payment'?mine.payment_approved:mine.attendance_approved,true);
                await db.exec('SAVEPOINT membership_change; RESET ROLE');
                await db.query("UPDATE trip_members SET status='left' WHERE trip_id=$1 AND user_id=$2",[TRIP,person]);
                await db.exec('SET ROLE service_role');
                assert.equal((await call('GET',compassPath+'?'+headParams,scopedViewer)).status,409);
                await db.exec('RESET ROLE');
                await db.query("UPDATE trip_members SET status='accepted' WHERE trip_id=$1 AND user_id=$2",[TRIP,person]);
                await db.exec('SET ROLE service_role');
                assert.equal((await call('GET',compassPath+'?'+headParams,scopedViewer)).status,409);
                await post(mixedPath+'/responses',token,previous,409);
                assert.deepEqual(await historyRows(),preservedReview);
                await db.exec('ROLLBACK TO SAVEPOINT membership_change; RELEASE SAVEPOINT membership_change');
                assert.equal((await incomplete()).departure_ready,true);
              }
              t.diagnostic('Departure and prior approvals stayed closed after traveler or payer rejoined: '+serviceKind);
            }
            credit={locator,issuer:accepted.issuer,booking:accepted.booking,native_receipt:accepted.receipt,payer:ADMIN,currency:'USD',
              amount_minor:30,credit:'one-adjustment',state:'refund_authorized'};
            const partial={action:'request_refund',instruction,token:(await history()).refund_offer.token};
            await post(path,scopedViewer,partial,409);
            await post(otherReview,'admin',partial,409);
            await post(otherTrip,'admin',partial,409);
            await post(path,'admin',{...partial,token:entry.token},409);
            await post(path,'admin',{...partial,amount_minor:150},400);
            t.diagnostic(serviceKind+' rejected cross-trip, review, payer, action and amount substitution');
            assert.equal((await post(path,'admin',partial)).state,'partially_refunded');
            assert.equal((await post(path,'admin',partial)).state,'partially_refunded');
            if(native && companion) {
              assert.equal((await incomplete()).departure_ready,false,'partial refund immediately withdraws readiness');
              t.diagnostic('Two paid services and four carrier legs required current receipts and posted captures for departure: '+serviceKind);
            }
            const preserved=await history();
            await db.exec('RESET ROLE');
            const original=await db.query('SELECT booking,native_receipt FROM trail_fare_instructions WHERE id=$1',[instruction]);
            assert.deepEqual(original.rows,[{booking:accepted.booking,native_receipt:accepted.receipt}]);
            await db.exec('SET ROLE service_role');
            assert.equal(preserved.processorExposure,120);
            await publishCharges();
            assert.equal(publicationInterrupted,true);
            await db.exec('RESET ROLE');
            const movements=await db.query("SELECT kind,original_amount_minor::text minor FROM payment_transactions WHERE cause_id=$1 AND scope='trail_fare' ORDER BY kind",[instruction]);
            assert.deepEqual(movements.rows,[{kind:'capture',minor:'150'},{kind:'refund',minor:'30'}]);
            await db.exec('SET ROLE service_role');
            t.diagnostic(serviceKind+' service owner retained original receipt and 120 minor units after approved partial refund');
            // PAY-05 for this owner: a definitive processor rejection closes the credit
            // without a refund, and the owner's cancellation then refunds exactly the rest.
            credit={...(credit as object),credit:'rejected-adjustment',amount_minor:50};
            const rejected={action:'request_refund',instruction,token:(await history()).refund_offer.token};
            payments.control.script.rejectNextFareRefund();
            // The decline is definitive only once its signed event arrives.
            assert.equal((await post(path,'admin',rejected)).state,'refund_pending');
            const declined=payments.control.webhooks.deliver();
            assert.ok(declined.some(d=>d.rawBody.includes('refund.failed')));
            for(const delivery of declined) for(let n=0;n<2;n++) assert.equal((await processPaymentWebhook(hooks,delivery)).httpStatus,200);
            assert.equal((await post(path,'admin',rejected)).state,'refund_rejected');
            const afterRejection=await history();
            assert.deepEqual([afterRejection.processorExposure,afterRejection.refund_pending_minor,afterRejection.refund_rejected_count],[120,0,1]);
            credit={...(credit as object),credit:'owner-cancellation',amount_minor:120};
            const cancellation={action:'request_refund',instruction,token:(await history()).refund_offer.token};
            const firstHistory=async()=> (await call('GET',path,scopedViewer)).body.instructions.find((r:{id:string})=>r.id===firstInstruction);
            if(companion) {
              firstCredit=credit;
              assert.equal((await firstHistory()).refund_offer,null,'foreign receipt cannot authorize a refund');
              // The two owners even use the same credit reference.
              firstCredit={...(credit as object),issuer:companion.issuer,booking:firstReceipt.booking,
                locator:firstLocator,native_receipt:firstReceipt.receipt,payer:VIEWER,amount_minor:150};
              const firstCancel={action:'request_refund',instruction:firstInstruction,token:(await firstHistory()).refund_offer.token};
              await post(path,scopedViewer,{...firstCancel,token:cancellation.token},409);
              await post(path,'admin',firstCancel,409);
              for(let retry=0;retry<2;retry++) assert.equal((await post(path,scopedViewer,firstCancel)).state,'refunded');
              assert.equal((await firstHistory()).processorExposure,0);
              assert.equal((await history()).processorExposure,120,'unrelated credit left the second capture intact');
            }
            assert.equal((await post(path,'admin',cancellation)).state,'refunded');
            assert.equal((await post(path,'admin',cancellation)).state,'refunded');
            for(const delivery of payments.control.webhooks.deliver()) assert.equal((await processPaymentWebhook(hooks,delivery)).httpStatus,200);
            const closed=await history();
            assert.deepEqual([closed.processorExposure,closed.refund_pending_minor,closed.refund_rejected_count,closed.refund_offer],[0,0,1,null]);
            await db.exec('RESET ROLE');
            const closing=await db.query("SELECT kind,original_amount_minor::text minor FROM payment_transactions WHERE cause_id=$1 AND scope='trail_fare' ORDER BY kind,original_amount_minor",[instruction]);
            assert.deepEqual(closing.rows,[{kind:'capture',minor:'150'},{kind:'refund',minor:'30'},{kind:'refund',minor:'120'}],'the rejected 50 posted nothing');
            if(companion) {
              const pair=await db.query("SELECT g.booking,g.native_receipt,g.payer,p.kind,p.original_amount_minor::text minor FROM trail_fare_instructions g JOIN payment_transactions p ON p.cause_id=g.id::text WHERE g.id=$1 AND p.scope='trail_fare' ORDER BY kind",[firstInstruction]);
              assert.deepEqual(pair.rows,['capture','refund'].map(kind=>({booking:firstReceipt.booking,native_receipt:firstReceipt.receipt,payer:VIEWER,kind,minor:'150'})));
              t.diagnostic('Two independent service cancellations in one review closed each original receipt once');
            }
            await db.exec('SET ROLE service_role');
            t.diagnostic(serviceKind+' service owner: rejected credit posted nothing; cancellation refunded the remaining 120');
            delete app.locals.trailFareOwners;
            return;
          }
          if(native && surface==='pulse') {
            await db.exec('SAVEPOINT complete_party');
            // Dispatch and departure read Date.now() directly. Use the same
            // pre-departure instant as the reviewed plan, even if the preceding
            // owner checks took longer than the first ride's travel window.
            const partyClock=t.mock.method(Date,'now',()=>evaluation*1000);
            // Keep an unrelated, already-reviewed flight on the companion's
            // next day throughout the replacement and all processor retries.
            const flight=key(9803);
            await db.exec('RESET ROLE');
            await db.query("INSERT INTO trip_reservations(id,trip_id,user_id,type,status,starts_at,ends_at) VALUES($1,$2,$3,'flight','confirmed',to_timestamp($4),to_timestamp($5))",
              [flight,TRIP,HOST,clock+86400,clock+90000]);
            await db.query("SELECT trip_reservation_calendar_review($1,$2,id,jsonb_build_object('version',version,'mode','timed','origin',$4::text,'destination',$5::text)) FROM trip_reservations WHERE id=$3",
              [HOST,TRIP,flight,second,place]);
            const flightFacts=async()=> {
              const rows=await db.query("SELECT to_jsonb(r) booking,to_jsonb(d) review FROM trip_reservations r JOIN trip_reservation_calendar_reviews d ON d.reservation=r.id AND d.revision=r.version WHERE r.id=$1 AND r.user_id=$2 AND d.owner_id=r.user_id",[flight,HOST]);
              assert.equal(rows.rows.length,1);
              return rows.rows[0];
            };
            const preservedFlight=await flightFacts();
            await db.exec('SET ROLE service_role');
            const quote=key(860), version=key(861);
            await post(fareEndpoint,scopedViewer,{id:quote,request:mixed.id,replaces:expandedQuote.id,legs:expandedQuote.legs.map((leg,i)=>i===1?leg:{...leg,fare:0})},200,headers);
            await post(mixedPath+'/allocations',scopedViewer,{id:version,replaces:null,quote,
              allocations:[{[VIEWER]:150},{[VIEWER]:150},{},{[ADMIN]:90,[VIEWER]:30},{},{}]});
            const nextPayer=(await call('GET',mixedPath,'admin')).body;
            assert.equal(nextPayer.version,version);
            assert.equal(nextPayer.payment_approved,false);
            assert.equal((await call('GET',mixedPath,'host')).body.attendance_approved,false);
            await post(selectionPath,scopedViewer,{version,quote,generation:nextPayer.generation},409);
            const reserveDays=[0,1].map(offset=>({day:new Date((clock+offset*86400)*1000).toISOString().slice(0,10),minor:10}));
            await runPersonalReview(mixed.id,quote,version,2,clock+890,'recovery-reviewed-route','FEASIBLE',
              {reserve_minor:20,reserve_schedule:reserveDays});
            const hostReview=(await call('GET',mixedPath,'host')).body;
            assert.deepEqual(hostReview.my_facts.reserve_schedule,reserveDays);
            replacementCases.push(wholeCases.pop());
            const head=(await call('GET',mixedPath,scopedViewer)).body;
            const terms={version,quote,generation:head.generation,currency:'USD'};
            const compass=async(token:string)=>{
              const mine=(await call('GET',mixedPath,token)).body;
              const result=await call('GET',compassPath+'?'+new URLSearchParams({version,quote,generation:String(mine.generation),revision:String(mine.revision)}),token);
              assert.equal(result.status,200,JSON.stringify(result.body));return result.body;
            };
            await post(mixedPath+'/funding','host',terms,409);
            await post(mixedPath+'/funding','admin',{...terms,generation:terms.generation+1},409);
            for(let i=0;i<2;i++)assert.equal((await post(mixedPath+'/funding','admin',terms)).reserved,true);
            const {prepareMixedOwners}=await import('./helpers/trailMixedRecoveryFixture.js');
            const independentOwner=await openRaceFixture();
            t.after(()=>independentOwner.close());
            const payments=createFakePaymentProvider({env:LOCAL_ENV});
            const accepted={issuer:'fixture-transit',booking:'accepted-group-ride',receipt:'accepted-fare-receipt',state:'confirmed',valid_until:clock+500,
              locator:{trip:TRIP,request:mixed.id,quote,line:1,receipt:'mixed-1'},billing:{amount_minor:120,currency:'USD',shares:{[ADMIN]:90,[VIEWER]:30}},
              settlement:{processor:payments.id,chargeModel:'platform',recipientRef:null,recipientCountry:null},
              terms:{leg:mixedLegs[1],passengers:[VIEWER],origin_stop:ids[0],return_stop:ids[3],origin,from_place:place,to_place:second}};
            let approvedCredit:unknown=null;
            const carrierStore=await openRaceFixture();
            t.after(()=>carrierStore.close());
            await carrierStore.exec('CREATE TABLE carrier_confirmations (locator jsonb PRIMARY KEY, booking jsonb NOT NULL)');
            await carrierStore.query('INSERT INTO carrier_confirmations VALUES ($1,$2)',[accepted.locator,accepted]);
            let publishing=true;
            const owners={payments,carriers:new Map([['fixture-transit',{lookup:async(locator:{line:number})=>{
              if(!publishing) throw Error('carrier publication unavailable');
              const saved=await carrierStore.query<{booking:typeof accepted}>('SELECT booking FROM carrier_confirmations WHERE locator=$1',[locator]);
              return saved.rows[0]?.booking ?? null;
            },readRefundCredit:async()=>approvedCredit}]])};
            app.locals.trailFareOwners=owners;
            const fare=mixedPath+'/fare-payments';
            let carrierInstruction:string|undefined;
            const mixedOwners=await prepareMixedOwners(db,TRIP,VIEWER,mixed.id,version,independentOwner,owners);
            await db.exec('RESET ROLE');
            // The owner fixtures are inside a rollback-only savepoint.
            await installMixedChecks();
            await db.exec('SET ROLE service_role');
            const recovery=mixedPath+'/service-recovery';
            assert.equal((await call('GET',recovery,'host')).status,403);
            for(const [i,pair] of mixedOwners.pairs.entries()) {
              const original=i===0?await mixedOwners.original(pair.stop,key(751)):null;
              if(original){
                await post(recovery,scopedViewer,pair,409);
                pair.previous=original.prior;
                await db.exec('RESET ROLE');
                await original.checkBinding();
                await db.exec('SET ROLE service_role');
              }
              await post(recovery,scopedViewer,{...pair,rabReview:'0'.repeat(64)},409);
              if(i===1){
                await db.exec('RESET ROLE');
                const sql="SELECT trail_enqueue_mixed($1,(SELECT link FROM roam_core_jobs WHERE operation=$2),$3,$4) result";
                const p={...pair,trip:TRIP,request:mixed.id};
                const bad=await db.query<{result:{error:string}}>(sql,[VIEWER,pair.roam,{scope:'f'.repeat(64)},{...p,rabReview:'0'.repeat(64)}]);
                assert.ok(bad.rows[0]!.result.error);
                const count=async()=>(await db.query<{n:number}>('SELECT count(*)::int n FROM fixture_enqueue_attempts')).rows[0]!.n;
                assert.equal(await count(),0);
                const good=await db.query<{result:{registered:boolean}}>(sql,[VIEWER,pair.roam,{scope:'f'.repeat(64)},p]);
                assert.equal(good.rows[0]!.result.registered,true);
                assert.equal(await count(),1);
                await db.exec('SET ROLE service_role');
              }else await post(recovery,scopedViewer,pair);
              await post(recovery,scopedViewer,pair);
              await db.exec('RESET ROLE');
              if(original){
                assert.equal(await mixedOwners.work(false),'waiting');
                await db.exec('SET ROLE service_role');
                assert.equal((await call('GET',recovery,scopedViewer)).body.items.find((r:{id:string})=>r.id===pair.id).state,'awaiting_original_release');
                await db.exec('RESET ROLE');await original.withdraw();await mixedOwners.due(pair.id);
                assert.equal(await mixedOwners.work(false),'waiting');
                await db.exec('SET ROLE service_role');
                assert.equal((await call('GET',recovery,scopedViewer)).body.items.find((r:{id:string})=>r.id===pair.id).state,'awaiting_reapproval');
                assert.deepEqual(mixedOwners.counts(),[0,0]);
                for(const member of [scopedViewer,'host','admin']){
                  const mine=(await call('GET',mixedPath,member)).body;
                  assert.equal(mine.reapprove_attendance,mine.attending);assert.equal(mine.reapprove_payment,mine.paying);
                  let expected=mine.revision;
                  if(mine.attending) await post(mixedPath+'/responses',member,{version,quote,generation:terms.generation,action:'approve_attendance',expected:expected++});
                  if(mine.paying) await post(mixedPath+'/responses',member,{...terms,action:'approve_payment',amount:mine.my_amount,expected});
                }
                const offer=(await call('GET',fare,'admin')).body.offers.find((o:{line:number})=>o.line===1);
                assert.ok(offer.token);
                carrierInstruction=(await post(fare,'admin',{action:'authorize',line:1,token:offer.token})).instruction;
                assert.ok(carrierInstruction);
                await db.exec('RESET ROLE');await mixedOwners.due(pair.id);
                await assert.rejects(mixedOwners.work('before_accept'),/before owner acceptance/);
                assert.deepEqual(mixedOwners.counts(),[0,0]);
                await mixedOwners.due(pair.id);
                await assert.rejects(mixedOwners.work(true),/lost RAB reply/);
                await mixedOwners.due(pair.id);
                assert.equal(await mixedOwners.work('delay_projection'),'reconciling');
                assert.deepEqual(mixedOwners.counts(),[1,0]);
                await mixedOwners.due(pair.id);
                assert.equal(await mixedOwners.work('mismatched_receipt'),'reconciling');
                assert.deepEqual(mixedOwners.counts(),[1,0]);
                await mixedOwners.due(pair.id);
                // There is ample budget even without the selected fare credit.
                // It cannot stand in for the carrier's original confirmation.
                publishing=false;
                assert.equal(await mixedOwners.work(false),'reconciling');
                assert.deepEqual(mixedOwners.counts(),[1,0],'carrier outage must hold Roam');
                await mixedOwners.due(pair.id);
                publishing=true;
                await carrierStore.exec("UPDATE carrier_confirmations SET booking=jsonb_set(booking,'{receipt}',to_jsonb('substituted'::text))");
                assert.equal(await mixedOwners.work(false),'reconciling');
                assert.deepEqual(mixedOwners.counts(),[1,0],'a different carrier receipt must hold Roam');
                await carrierStore.query('UPDATE carrier_confirmations SET booking=$1',[accepted]);
                await mixedOwners.due(pair.id);
                await assert.rejects(mixedOwners.work('lost_roam_reply'),/lost Roam reply/);
                await mixedOwners.due(pair.id);
                await assert.rejects(mixedOwners.work('failed_roam_projection'),/publication interrupted/);
                assert.deepEqual(mixedOwners.counts(),[1,1]);
                const unpublished=await db.query("SELECT state,receipt FROM roam_coord_operations WHERE operation=$1",[pair.roam]);
                assert.deepEqual(unpublished.rows,[{state:'reserved',receipt:null}]);
                await mixedOwners.due(pair.id);
              }
              assert.equal(await mixedOwners.work(false),'reconciling');
              await db.exec('SET ROLE service_role');
              const partial=(await call('GET',recovery,scopedViewer)).body.items.find((r:{id:string})=>r.id===pair.id);
              assert.deepEqual([partial.state,partial.rab_confirmed,partial.roam_admitted],['partial',true,false]);
              assert.equal((await compass(scopedViewer)).departure_ready,false);
              await db.exec('RESET ROLE');await mixedOwners.due(pair.id);
              assert.equal(await mixedOwners.work(false),'reconciling');
              await mixedOwners.admit(pair.roam);
              await mixedOwners.checkPublishedAdmission(pair.id,pair.roam);
              await mixedOwners.due(pair.id);
              assert.equal(await mixedOwners.work(false),'completed');
              await mixedOwners.checkCompleted(pair.roam);
              await original?.checkHistory();
              await db.exec('SET ROLE service_role');
            }
            assert.deepEqual(mixedOwners.counts(),[2,2]);
            const unfunded=await compass(scopedViewer);
            assert.deepEqual([unfunded.commitment,unfunded.funding,unfunded.departure_ready],['confirmed','unverified',false]);
            async function captureShare(member:string,actor:string,serviceMinor:number,amount:number,others?:()=>Promise<void>,known?:string){
              const token=(await call('GET',fare,member)).body.offers.find((o:{line:number})=>o.line===1).token;
              const instruction=actor===ADMIN ? carrierInstruction : known ?? (await post(fare,member,{action:'authorize',line:1,token})).instruction;
              assert.ok(instruction);
              const {idempotencyKey,reference,payerProfileId,capture,...price}=await buildCharge({key:'fare-'+actor,recipientRef:null,serviceMinor,chargeModel:'platform'});
              assert.equal(price.amount.amountMinor,amount);
              const hold={action:'place_hold',instruction};
              if(!known) await post(fare,member,hold,409);
              app.locals.trailFareOwners={...owners,checkout:async(scope:{actor:string},key:string,invoice:{native_receipt:string})=>{
                assert.deepEqual([scope.actor,key,invoice.native_receipt],[actor,instruction,accepted.receipt]);
                return {pricing:price,paymentMethodRef:'pm'};
              }};
              await post(fare,'host',hold,409);
              assert.equal((await post(fare,member,hold)).state,'held');
              assert.equal((await post(fare,member,hold)).state,'held');
              app.locals.trailFareOwners=owners;
              await db.exec('RESET ROLE');
              const link=(await db.query<{intent:string}>('SELECT intent FROM trail_fare_intent_links WHERE instruction=$1',[instruction])).rows[0]!;
              await db.exec('SET ROLE service_role');
              const intent={intentRef:link.intent,chargeModel:'platform' as const,recipientRef:null};
              const collect={action:'capture',instruction};
              await post(fare,'host',collect,409);
              for(const state of ['completed','cancelled','archived']){
                await db.exec('SAVEPOINT terminal_trip; RESET ROLE');
                await db.query('UPDATE trips SET status=$2 WHERE id=$1',[TRIP,state]);
                await db.exec('SET ROLE service_role');
                await post(fare,member,collect,409);
                const archived=(await call('GET',base+'/fare-instructions',member)).body.instructions;
                assert.ok(archived.some((r:{id:string})=>r.id===instruction));
                await db.exec('ROLLBACK TO SAVEPOINT terminal_trip');
              }
              await carrierStore.exec("UPDATE carrier_confirmations SET booking=jsonb_set(booking,'{receipt}',to_jsonb('changed'::text))");
              await post(fare,member,collect,409);
              await carrierStore.query('UPDATE carrier_confirmations SET booking=$1',[accepted]);
              publishing=false;
              await post(fare,member,collect,409);
              assert.equal((await compass(member)).departure_ready,false);
              publishing=true;
              // This withdrawal is undone below, in the database alone. It would release the hold at once, so the processor does not answer.
              await db.exec('SAVEPOINT fare_withdrawn');payments.control.script.failNextOperation('cancelPaymentIntent','provider_unreachable');
              assert.deepEqual(await post(fare,member,{action:'withdraw',instruction}),{withdrawn:true,state:'reconciling',hold:'releasing'});
              await post(fare,member,collect,409);
              await db.exec('ROLLBACK TO SAVEPOINT fare_withdrawn');
              app.locals.trailFareOwners={...owners,payments:{...payments,getPaymentIntent:async(handle:Parameters<typeof payments.getPaymentIntent>[0])=>{
                const result=await payments.getPaymentIntent(handle);
                return result.status==='ok'?{...result,value:{...result.value,amountCapturableMinor:amount-1}}:result;
              }}};
              await post(fare,member,collect,409);
              app.locals.trailFareOwners=owners;if(others) {await post(fare,member,collect,409);await others();} // 4395: nobody is charged before everybody's share is held
              assert.equal((await post(fare,member,collect)).state,'captured');
              assert.equal((await post(fare,member,collect)).state,'captured');
              return {intent,instruction,event:payments.control.webhooks.deliver().at(-1)!};
            }
            let viewerHold='';const {intent,instruction,event:captureEvent}=await captureShare('admin',ADMIN,82,90,async()=>{const token=(await call('GET',fare,scopedViewer)).body.offers.find((o:{line:number})=>o.line===1).token;viewerHold=(await post(fare,scopedViewer,{action:'authorize',line:1,token})).instruction;const {idempotencyKey,reference,payerProfileId,capture,...price}=await buildCharge({key:'fare-'+VIEWER,recipientRef:null,serviceMinor:27,chargeModel:'platform'});app.locals.trailFareOwners={...owners,checkout:async()=>({pricing:price,paymentMethodRef:'pm'})};assert.equal((await post(fare,scopedViewer,{action:'place_hold',instruction:viewerHold})).state,'held');app.locals.trailFareOwners=owners;});
            await db.exec('RESET ROLE');
            const reservations=await db.query<{payer:string;planned:string}>('SELECT payer,planned FROM trail_party_funding WHERE version=$1 ORDER BY planned',[version]);
            assert.deepEqual(reservations.rows.map(r=>[r.payer,Number(r.planned)]),[[ADMIN,90],[VIEWER,330]]);
            await db.exec('SET ROLE service_role');
            assert.equal((await compass(scopedViewer)).departure_ready,false);
            const {paymentLedgerAdapter}=await import('../services/payments/bookingPayments/ledgerAdapter.js');
            const ledger=paymentLedgerAdapter({rpc:async(name:string,args:{p:unknown})=>{
              assert.ok(['payment_account_ensure','payment_post_transaction'].includes(name));
              return {data:(await db.query<{v:unknown}>(`SELECT public.${name}($1::jsonb) v`,[JSON.stringify(args.p)])).rows[0]!.v,error:null};
            }});
            const hooks={provider:payments,tax:fakeTax(),store:createMemoryStore(),ledger,newId:()=>key(862),now:()=>new Date(clock*1000),
              paymentsOperational:()=>({operational:false,reason:'fixture'}),bookingParties:async()=>{throw new Error('Unexpected booking read');},personVerified:async()=>('unreadable' as const)};
            assert.equal((await processPaymentWebhook(hooks,captureEvent)).httpStatus,200);
            assert.equal((await compass(scopedViewer)).departure_ready,false);
            const secondPayer=await captureShare(scopedViewer,VIEWER,27,30,undefined,viewerHold);
            assert.equal((await compass(scopedViewer)).departure_ready,false);
            assert.equal((await processPaymentWebhook(hooks,secondPayer.event)).httpStatus,200);
            const ready=await compass(scopedViewer);
            assert.deepEqual([ready.commitment,ready.funding,ready.departure_ready],['confirmed','confirmed',true]);
            // Once fully funded, lose one publication at a time. Neither a
            // paid fare nor the sibling's good receipt substitutes for this one.
            const states=async()=> (await call('GET',recovery,scopedViewer)).body.items as
              {id:string;rab_confirmed:boolean;roam_admitted:boolean;state:string}[];
            const complete=await states();
            // A presentation change leaves the funded departure intact for both
            // attendees. The payer-only viewer still cannot depart on this review.
            await db.exec('SAVEPOINT funded_title; RESET ROLE');
            try {
              const records=async()=> (await db.query(`SELECT
                (SELECT jsonb_agg(d ORDER BY person,revision) FROM trail_itinerary_decisions d WHERE version=$1) decisions,
                (SELECT jsonb_agg(c ORDER BY person) FROM trail_itinerary_contributions c WHERE version=$1) contributions,
                (SELECT jsonb_agg(p ORDER BY payer) FROM trail_party_funding p WHERE version=$1) claims,
                (SELECT jsonb_agg(l ORDER BY to_jsonb(l)::text) FROM payment_ledger_entries l) entries`,[version])).rows;
              const prior=await records();
              await recordTitle(db,TRIP,VIEWER);
              assert.equal((await compass(scopedViewer)).departure_ready,true);
              assert.equal((await compass('host')).departure_ready,true);
              assert.equal((await compass('admin')).departure_ready,false);
              assert.deepEqual(await states(),complete);
              await db.exec('RESET ROLE');
              for (const pair of mixedOwners.pairs) await mixedOwners.checkCompleted(pair.roam);
              assert.deepEqual(mixedOwners.counts(),[2,2]);
              assert.deepEqual(await records(),prior);
              assert.deepEqual(await flightFacts(),preservedFlight);
              t.diagnostic('Title edit retained paid seats, decisions, ledger, calendars and both departures');
            } finally {await db.exec('ROLLBACK TO SAVEPOINT funded_title; RELEASE SAVEPOINT funded_title');}
            for(const pair of mixedOwners.pairs) {
              const original=complete.find(item=>item.id===pair.id)!;
              assert.deepEqual([original.state,original.rab_confirmed,original.roam_admitted],['completed',true,true]);
              await db.exec('SAVEPOINT lost_admission; RESET ROLE');
              try {
                await db.query("DELETE FROM roam_admission_receipts WHERE action_key=(SELECT link FROM roam_core_jobs WHERE operation=$1)",[pair.roam]);
                await db.exec('SET ROLE service_role');
                const unavailable=await compass(scopedViewer);
                assert.equal(unavailable.departure_ready,false);
                assert.equal(unavailable.commitment,'unverified');
                // The older, withdrawn assignment remains in this history too.
                const observed=await states();
                assert.equal(observed.length,complete.length);
                for (const item of complete) assert.deepEqual(observed.find(row=>row.id===item.id),
                  item.id===pair.id?{...item,roam_admitted:false,state:'partial'}:item);
              } finally { await db.exec('ROLLBACK TO SAVEPOINT lost_admission; RELEASE SAVEPOINT lost_admission'); }
              assert.equal((await compass(scopedViewer)).departure_ready,true);
            }
            assert.deepEqual(mixedOwners.counts(),[2,2]);
            t.diagnostic('Missing Roam publication withheld funded departure for each stop without redispatch');
            publishing=false;
            assert.equal((await compass(scopedViewer)).departure_ready,false,'a lost carrier read withholds departure');
            publishing=true;
            assert.equal((await compass(scopedViewer)).departure_ready,true);
            const recovered=await carrierStore.query('SELECT booking FROM carrier_confirmations');
            assert.deepEqual(recovered.rows,[{booking:accepted}]);
            assert.deepEqual((await call('GET',mixedPath,'host')).body.my_facts,hostReview.my_facts);
            assert.ok(!JSON.stringify([ready,head,nextPayer]).includes(flight));
            await db.exec('RESET ROLE');
            assert.deepEqual(await flightFacts(),preservedFlight);
            await db.exec('SET ROLE service_role');
            t.diagnostic('Paid replacement preserved its earlier quote, private contributions and native receipts');
            t.diagnostic('Carrier evidence and Roam admission recovered from independent stores without redispatch');
            assert.equal(ready.fare_budget.service_exposure_minor,'450');
            assert.equal(ready.fare_budget.service_selected_credit_minor,'300');
            assert.equal((await compass('host')).departure_ready,true);
            assert.equal((await compass('admin')).departure_ready,false);
            await db.exec('SAVEPOINT personal_booking; RESET ROLE');
            await db.query("INSERT INTO trip_reservations(id,trip_id,user_id,type,status,starts_at,ends_at) VALUES($1,$2,$3,'flight','confirmed',to_timestamp($4),to_timestamp($5))",
              [key(898),TRIP,HOST,clock+450,clock+800]);
            await db.exec('SET ROLE service_role');
            assert.equal((await compass('host')).departure_ready,false);
            await db.exec('RESET ROLE');
            const resolvedImport=await db.query<{v:{mode:string}}>(
              "SELECT trip_reservation_calendar_review($1,$2,id,jsonb_build_object('version',version,'mode','timed','origin',$4::text,'destination',$5::text)) v FROM trip_reservations WHERE id=$3",
              [HOST,TRIP,key(898),place,second]);
            assert.equal(resolvedImport.rows[0]!.v.mode,'timed');
            await db.exec('SET ROLE service_role');
            assert.equal((await compass('host')).departure_ready,false,'Reviewed flight overlaps the original commitment');
            await db.exec('ROLLBACK TO SAVEPOINT personal_booking');
            assert.equal((await compass('host')).departure_ready,true);
            await db.exec('SAVEPOINT ended_outing; RESET ROLE');
            await db.query("UPDATE roam_occurrences SET active=false WHERE id=(SELECT l.outing_id FROM roam_trip_links l JOIN roam_core_jobs j ON j.link=l.id WHERE j.operation=$1)",[mixedOwners.pairs[0]!.roam]);
            await db.exec('SET ROLE service_role');
            assert.equal((await compass(scopedViewer)).departure_ready,false);
            await db.exec('ROLLBACK TO SAVEPOINT ended_outing');
            await db.exec('SAVEPOINT unrelated_private_stop; RESET ROLE');
            await db.query("INSERT INTO trip_plan_items(id,trip_id,creator_id,source_type,source_id,privacy_scope,starts_at,ends_at,status) SELECT gen_random_uuid(),trip_id,creator_id,source_type,source_id,'private',starts_at,ends_at,status FROM trip_plan_items WHERE id=(SELECT plan_item_id FROM rab_trip_projections LIMIT 1)");
            await db.exec('SET ROLE service_role');
            assert.equal((await compass(scopedViewer)).departure_ready,false);
            await db.exec('ROLLBACK TO SAVEPOINT unrelated_private_stop');
            await db.exec('SAVEPOINT changed_routine; RESET ROLE');
            await db.query(`INSERT INTO trip_commitment_recurrences(id,trip_id,effective_from,effective_until,timezone,duration,place_id,local_time)
              VALUES($1,$2,current_date-1,current_date+1,'UTC',interval '1 hour',$3,(to_timestamp($4) AT TIME ZONE 'UTC')::time)`,[key(863),TRIP,place,clock+460]);
            await db.exec('SET ROLE service_role');
            assert.equal((await compass(scopedViewer)).departure_ready,false);
            for(const member of [scopedViewer,'admin','host']){
              const rule=(await call('GET',mixedPath+'/routines',member)).body.rules[0];
              await post(mixedPath+'/routines',member,{rule:rule.rule,revision:rule.revision,version,attending:member==='host'});
            }
            await runPersonalReview(mixed.id,quote,version,2,clock+890,'one-person-overlap','INFEASIBLE');replacementCases.push(wholeCases.pop());
            assert.equal((await compass('host')).departure_ready,false);
            await db.exec('ROLLBACK TO SAVEPOINT changed_routine');
            assert.equal((await compass('host')).departure_ready,true);
            const credit={credit:'canceled-seat-1',state:'refund_authorized',issuer:accepted.issuer,booking:accepted.booking,
              native_receipt:accepted.receipt,locator:accepted.locator,payer:ADMIN,currency:'USD',amount_minor:30};
            const offer=async()=>(await call('GET',fare,'admin')).body.instructions.find((r:{id:string})=>r.id===instruction).refund_offer;
            approvedCredit={...credit,currency:'EUR'};
            assert.equal(await offer(),null);
            approvedCredit=credit;
            const refund={action:'request_refund',instruction,token:(await offer()).token};
            await post(fare,scopedViewer,refund,409);
            approvedCredit={...credit,amount_minor:31};
            await post(fare,'admin',refund,409);
            approvedCredit=credit;
            const originalRefund=payments.refundPayment.bind(payments);
            app.locals.trailFareOwners={...owners,payments:{...payments,refundPayment:async(req:Parameters<typeof originalRefund>[0])=>{
              await originalRefund(req);throw new Error('fixture lost refund reply');
            }}};
            assert.equal((await post(fare,'admin',refund)).state,'refund_pending');
            app.locals.trailFareOwners=owners;
            approvedCredit=null;
            const historyAfterLoss=(await call('GET',fare,'admin')).body.instructions.find((r:{id:string})=>r.id===instruction);
            assert.equal(historyAfterLoss.refund_pending_minor,30);
            assert.equal(historyAfterLoss.refund_offer,null);
            approvedCredit=credit;
            assert.equal((await post(fare,'admin',refund)).state,'partially_refunded');
            assert.equal((await post(fare,'admin',refund)).state,'partially_refunded');
            const refundOnly=payments.control.webhooks.deliver().find(e=>e.rawBody.includes('refund.succeeded'))!;
            assert.ok(refundOnly);
            for(let n=0;n<2;n++)assert.equal((await processPaymentWebhook(hooks,refundOnly)).httpStatus,200);
            await db.exec('RESET ROLE');
            const corrected=await db.query<{kind:string}>("SELECT kind FROM payment_transactions WHERE scope='trail_fare' AND cause_id=$1 ORDER BY kind",[instruction]);
            assert.deepEqual(corrected.rows.map(r=>r.kind),['capture','refund']);
            const entries=await db.query<{kind:string;account_type:string;minor:number;profile_id:string|null}>(`
              SELECT t.kind,a.account_type,e.amount_minor::int minor,p.profile_id FROM payment_transactions t
              JOIN payment_ledger_entries e ON e.transaction_id=t.id JOIN payment_accounts a ON a.id=e.account_id
              LEFT JOIN payment_parties p ON p.id=a.owner_id WHERE t.scope='trail_fare' AND t.subject_id=$1 AND t.cause_id IN ($2,$3)
              ORDER BY t.kind,a.account_type,e.amount_minor`,[TRIP,instruction,secondPayer.instruction]);
            // The central ledger persists credits positive. The collection increases clearing
            // and settles only its own payer's receivable. A refund reverses those two sides.
            assert.deepEqual(entries.rows.map(r=>[r.kind,r.account_type,r.minor,r.profile_id]),[
              ['capture','processor_clearing',-90,null],['capture','processor_clearing',-30,null],
              ['capture','user_receivable',30,VIEWER],['capture','user_receivable',90,ADMIN],
              ['refund','processor_clearing',30,null],['refund','user_receivable',-30,ADMIN],
            ]);
            await db.exec('SET ROLE service_role');
            assert.equal((await compass(scopedViewer)).departure_ready,false);
            assert.equal(await offer(),null);
            approvedCredit={...credit,credit:'second-seat',amount_minor:61};
            assert.equal(await offer(),null);
            approvedCredit={...credit,credit:'reviewed-credit-refused',amount_minor:60};
            const refusedCredit={...refund,token:(await offer()).token};
            payments.control.script.rejectNextFareRefund();
            // Even the synchronous reply may disappear. The signed event identifies the original request.
            app.locals.trailFareOwners={...owners,payments:{...payments,refundPayment:async(req:Parameters<typeof originalRefund>[0])=>{
              await originalRefund(req);throw new Error('lost terminal decline');
            }}};
            assert.equal((await post(fare,'admin',refusedCredit)).state,'refund_pending');
            app.locals.trailFareOwners=owners;
            approvedCredit={...credit,credit:'second-seat',amount_minor:60};
            assert.equal(await offer(),null);
            const declinedEvent=payments.control.webhooks.deliver().at(-1)!;
            assert.ok(declinedEvent.rawBody.includes('refund.failed'));
            for(let n=0;n<2;n++) assert.equal((await processPaymentWebhook(hooks,declinedEvent)).httpStatus,200);
            approvedCredit={...credit,credit:'reviewed-credit-refused',amount_minor:60};
            assert.equal((await post(fare,'admin',refusedCredit)).state,'refund_rejected');
            approvedCredit={...credit,credit:'second-seat',amount_minor:60};
            await db.exec('RESET ROLE');
            await db.query("UPDATE trips SET status='completed' WHERE id=$1",[TRIP]);
            await db.exec('SET ROLE service_role');
            const postTripFare=async()=>(await call('GET',base+'/fare-instructions','admin')).body.instructions.find((r:{id:string})=>r.id===instruction);
            const rest={...refund,token:(await postTripFare()).refund_offer.token};
            assert.equal((await post(fare,'admin',rest)).state,'refunded');
            const lastEvent=payments.control.webhooks.deliver().at(-1)!;
            assert.equal((await processPaymentWebhook(hooks,lastEvent)).httpStatus,200);
            assert.equal((await postTripFare()).refund_offer,null);
            const finished=await postTripFare();
            assert.deepEqual([finished.captured,finished.refunded,finished.refund_pending_minor,finished.refund_rejected_count],[90,90,0,1]);
            delete app.locals.trailFareOwners;
            await db.exec('RESET ROLE');
            assert.deepEqual(await flightFacts(),preservedFlight);
            t.diagnostic('Unrelated private flight survived replacement and fare refunds with its reviewed occurrence intact');
            await db.exec('ROLLBACK TO SAVEPOINT complete_party');
            partyClock.mock.restore();
            if(process.env.TRIPS_REPLACEMENT_EXPORT) writeFileSync(process.env.TRIPS_REPLACEMENT_EXPORT,JSON.stringify(replacementCases));
            t.diagnostic('Independent Buddy acceptance survived a lost reply; Roam waited for its exact projected receipt');
            t.diagnostic('Whole-party reservation, durable partial replacement, journal-backed departure, personal recurring conflict and refund verified');
          }
          await db.exec('SAVEPOINT shared_invoice');
          const sharedAlloc=unchangedSplit.allocations.map((line,index)=>index===3?{[ADMIN]:90,[VIEWER]:30}:line);
          sharedAlloc.push({[ADMIN]:51});
          const sharedVersion=key(787);
          await post(mixedPath+'/allocations',scopedViewer,{id:sharedVersion,replaces:key(751),quote:expandedQuote.id,allocations:sharedAlloc});
          for(const token of [scopedViewer,'admin','host']){
            const mine=(await call('GET',mixedPath,token)).body;
            const head={version:sharedVersion,quote:expandedQuote.id,generation:mine.generation};
            let expected=mine.revision;
            if(mine.attending && !mine.attendance_approved)
              await post(mixedPath+'/responses',token,{...head,action:'approve_attendance',expected:expected++});
            if(mine.paying && !mine.payment_approved)
              await post(mixedPath+'/responses',token,{...head,action:'approve_payment',expected,amount:mine.my_amount,currency:'USD'});
          }
          const invoice={locator:{trip:TRIP,request:mixed.id,quote:expandedQuote.id,line:1,receipt:'mixed-1'},issuer:'fixture-transit',
            booking:'local-shared-booking',receipt:'local-shared-receipt',state:'confirmed',valid_until:clock+500,
            billing:{amount_minor:120,currency:'USD',shares:sharedAlloc[3]},settlement:{processor:'fake',chargeModel:'platform',recipientRef:null,recipientCountry:null},
            terms:{leg:mixedLegs[1],passengers:[VIEWER],origin_stop:ids[0],return_stop:ids[3],origin,from_place:place,to_place:second}};
          let sharedRelease:unknown=null;
          app.locals.trailFareOwners={carriers:new Map([['fixture-transit',{lookup:async()=>invoice,readCancellation:async()=>sharedRelease}]])};
          const sharedPayments=mixedPath+'/fare-payments';
          async function approveSharedFare(token:string){
            const view=await call('GET',sharedPayments,token);
            const offer=view.body.offers.find((o:{line:number})=>o.line===1);
            assert.ok(offer.token);
            await post(sharedPayments,token,{action:'authorize',line:1,token:offer.token});
          }
          const observedInvoice=await call('GET',sharedPayments,'admin');
          assert.ok(observedInvoice.body.offers.find((o:{line:number})=>o.line===1).token);
          assert.deepEqual((await call('GET',base+'/fare-instructions','admin')).body.instructions,[]);
          const viewerProjection=async()=>{
            const h=(await call('GET',mixedPath,scopedViewer)).body;
            return (await call('GET',compassPath+'?'+new URLSearchParams({version:h.version,quote:h.quote,
              generation:String(h.generation),revision:String(h.revision)}),scopedViewer)).body;
          };
          assert.deepEqual((await call('GET',base+'/fare-instructions',scopedViewer)).body.instructions,[]);
          const coPayer=await viewerProjection();
          assert.deepEqual(coPayer.fare_processor_exposure,[]);
          assert.equal(coPayer.fare_budget.known_exposure_minor,'30');
          assert.equal(coPayer.fare_budget.selected_credit_minor,'30');
          await db.exec('SAVEPOINT unsubmitted_release');
          sharedRelease={...invoice,state:'canceled',native_receipt:invoice.receipt,void_receipt:'shared-canceled',billing:'void_uncaptured',retained_minor:0};
          assert.equal((await viewerProjection()).fare_budget.known_exposure_minor,'0');
          sharedRelease=null;
          assert.equal((await viewerProjection()).fare_budget.known_exposure_minor,'0');
          assert.equal((await call('GET',sharedPayments,'admin')).body.offers.find((o:{line:number})=>o.line===1).token,null);
          await post(sharedPayments,'admin',{action:'authorize',line:1,token:observedInvoice.body.offers.find((o:{line:number})=>o.line===1).token},409);
          await db.exec('ROLLBACK TO SAVEPOINT unsubmitted_release');
          await approveSharedFare('admin');
          await approveSharedFare(scopedViewer);
          assert.deepEqual((await viewerProjection()).fare_budget,coPayer.fare_budget);
          delete app.locals.trailFareOwners;
          await db.exec('ROLLBACK TO SAVEPOINT shared_invoice');
          await db.exec('SAVEPOINT canceled_carrier');
          await checkFarePayments(expandedQuote.id,true,true);
          await db.exec('ROLLBACK TO SAVEPOINT canceled_carrier');
          const retainedFare=await checkFarePayments(expandedQuote.id,true);
          if(native && process.env.TRIPS_FARE_RESTART==='1'){
            assert.ok(retainedFare);
            await db.exec('COMMIT; BEGIN; SAVEPOINT whole_trail');
            const first=await native.restartedFareReader(ADMIN,TRIP,mixed.id,retainedFare);
            const second=await native.restartedFareReader(ADMIN,TRIP,mixed.id,retainedFare);
            assert.notEqual(first,second);
            t.diagnostic(first);t.diagnostic(second);
            return;
          }
          assert.deepEqual(directPreview.legs.map((l:{from_place:string;to_place:string})=>[l.from_place,l.to_place]),[[origin,place],[place,origin]]);
          assert.equal(directPreview.legs[1].share,0);
          const oldRead=await db.query('SELECT * FROM ready_whole_trail($1,$2,$3,$4,$5,true)',[VIEWER,FIXTURE_SESSION,trail,key(751),clock]);
          assert.equal(oldRead.rows.length,0);
          await runPersonalReview(mixed.id,expandedQuote.id,key(751),2,clock+889,'early-return-one-second-late','INFEASIBLE');

          // Add a third, shared anchor after the viewer's solo stop.
          const third=key(752),thirdStop=key(753);
          await db.exec('RESET ROLE');
          await db.query("INSERT INTO places(id,name,city,status,updated_at) VALUES($1,'Shared dinner','Tokyo','active',$2)",[third,stamp]);
          await db.query('UPDATE route_stops SET order_index=4 WHERE id=$1',[ids[3]]);
          await db.query("INSERT INTO route_stops(id,route_plan_id,source_type,source_id,updated_at,order_index,planned_arrival_time) VALUES($1,$2,'place',$3,$4,3,to_timestamp($5))",
            [thirdStop,plan,third,stamp,clock+1650]);
          await db.exec('SET ROLE service_role');
          await post(visitPath('place',third),'admin',{...visit,command:key(754),place:third,receipt:'shared dinner',available_until_s:clock+2100});
          await post(layoutPath,'host',{...layoutTerms,id:key(755),replaces:layout,places:[place,second,third]});
          const both=[HOST,VIEWER];
          const rejoin={...mixed,payers:[VIEWER,ADMIN,HOST],id:key(756),layout:key(755),replaces:mixed.id,stop_attendees:[both,[VIEWER],both],leg_passengers:[both,[VIEWER],[VIEWER],both]};
          await post(base,scopedViewer,rejoin);
          const queueForDinner=(await pendingRoutes()).find((q:{request:string})=>q.request===rejoin.id);
          assert.deepEqual(queueForDinner.additional_legs,[{from_index:1,to_index:3,from_stop:ids[1],to_stop:thirdStop,passengers:[HOST]}]);
          const toDinner={...mixedLegs[2]!,to_stop:thirdStop};
          const afterDinner={...mixedLegs[0]!,from_stop:thirdStop,to_stop:ids[3],depart_from:clock+1950,depart_until:clock+2201,receipt:'both-return'};
          const rejoinLeg={...direct,to_stop:thirdStop,receipt:'host-to-dinner'};
          const dinnerQuote={id:key(757),request:rejoin.id,replaces:null,legs:[mixedLegs[0],mixedLegs[1],toDinner,afterDinner,rejoinLeg]};
          await post(fareEndpoint,scopedViewer,dinnerQuote,200,headers);
          await post(base+'/'+rejoin.id+'/allocations',scopedViewer,{id:key(758),quote:dinnerQuote.id,replaces:null,
            allocations:[{[VIEWER]:150},{[ADMIN]:150},{[VIEWER]:150},{[VIEWER]:70},{[ADMIN]:120},{[VIEWER]:110},{[VIEWER]:70},{[ADMIN]:51}]});
          const dinnerPreview=await runPersonalReview(rejoin.id,dinnerQuote.id,key(758),3,clock+2130,'rejoin-shared-anchor','FEASIBLE');
          assert.deepEqual(dinnerPreview.stops.map((s:{place:string})=>s.place),[place,third]);
          assert.deepEqual(dinnerPreview.legs.map((l:{from_place:string;to_place:string})=>[l.from_place,l.to_place]),
            [[origin,place],[place,third],[third,origin]]);
          await runPersonalReview(rejoin.id,dinnerQuote.id,key(758),3,clock+2129,'rejoin-missed-return','INFEASIBLE');
          await runPersonalReview(rejoin.id,dinnerQuote.id,key(758),3,clock+2130,'private-location-unquoted','NEEDS_INFORMATION',{
            commitments:[{id:'private-transfer',place,end_place:second,start:clock+820,end:clock+980,travel_seconds:140}]});

          // One member independently selects a measured link from their own Route Plan.
          await db.exec('SAVEPOINT private_route; RESET ROLE');
          const ownPlan=key(806), privateOrigin=key(807), meeting=key(808), privateDevice=key(809);
          await db.query("INSERT INTO route_plans VALUES($1,$2,$3,'active',false,$4)",[ownPlan,HOST,TRIP,stamp]);
          await db.query("INSERT INTO route_stops(id,route_plan_id,source_type,source_id,updated_at) VALUES($1,$2,'place',$3,$4),($5,$2,'place',$6,$4)",[privateOrigin,ownPlan,second,stamp,meeting,place]);
          await db.exec('SET ROLE service_role');
          const traveler='fixture.'+Buffer.from(JSON.stringify({session_id:privateDevice})).toString('base64url')+'.fixture';
          TOKENS[traveler]=HOST;
          try {
            await post('/trips/'+TRIP+'/plan/event-menu/session',traveler,{...terms,session:key(810),command:key(811),origin:second,party:1,until_s:clock+2100});
            const request=(await post('/route-plans/'+ownPlan+'/quote-requests',traveler,{origin_stop:privateOrigin,visit_stop:meeting})).request;
            const command=key(812);
            const walk={mode:'walk',provider:'footpath-owner',party:1,currency:'USD',is_approximated:false,fare_minor:0,
              observed_s:clock-1,until_s:clock+2050,seconds:25,walking_meters:60,depart_from:clock,depart_until:clock+2000,access:{}};
            await post('/route-plans/'+ownPlan+'/quotes',traveler,{command,request,receipt:'private-pair',
              outbound:{...walk,from_stop:privateOrigin,to_stop:meeting,receipt:'walk-out'},
              inbound:{...walk,from_stop:meeting,to_stop:privateOrigin,receipt:'walk-back'}},200,headers);
            const path=base+'/'+rejoin.id;
            const keyOut=command+':outbound';
            assert.ok((await call('GET',path,'host')).body.private_walk_options.some((w:{key:string})=>w.key===keyOut));
            assert.deepEqual((await call('GET',path,scopedViewer)).body.private_walk_options,[]);
            const personalDay={commitments:[{id:'own-movement',place,end_place:second,start:clock+820,end:clock+875,travel_seconds:55},
              {id:'pickup',place,start:clock+900,end:clock+910}],modes:['transit','walk'],private_walks:[keyOut]};
            await runPersonalReview(rejoin.id,dinnerQuote.id,key(758),3,clock+2130,'authorized-private-walk','FEASIBLE',personalDay);
            await db.exec('SAVEPOINT paid_detour');
            const paidRequest=(await post('/route-plans/'+ownPlan+'/quote-requests',traveler,{origin_stop:privateOrigin,visit_stop:meeting})).request;
            const ride={...walk,observed_s:clock,mode:'transit',provider:'fixture-transit',fare_minor:45};
            await post('/route-plans/'+ownPlan+'/quotes',traveler,{command:key(821),request:paidRequest,receipt:'personal-connection',
              outbound:{...ride,from_stop:privateOrigin,to_stop:meeting,receipt:'personal-ride'},
              inbound:{...walk,observed_s:clock,from_stop:meeting,to_stop:privateOrigin,receipt:'walk-home'}},200,headers);
            const paidKey=key(821)+':outbound';
            const previewPaid=await runPersonalReview(rejoin.id,dinnerQuote.id,key(758),3,clock+2130,'paid-private-connection','FEASIBLE',
              {...personalDay,private_walks:[paidKey]});
            assert.equal(previewPaid.private_walks[0].fare,45);
            assert.equal(previewPaid.proposed_total,45);
            const ctx=(await db.query('SELECT trail_fare_context($1,$2,$3) ctx',[HOST,TRIP,rejoin.id])).rows[0] as any;
            const invoice=ctx.ctx.lines.find((l:any)=>l.locator.receipt==='personal-ride');
            assert.deepEqual(invoice.terms.passengers,[HOST]);
            assert.equal(invoice.allocation.amount_minor,45);
            assert.equal(invoice.terms.from_place,second);assert.equal(invoice.terms.to_place,place);
            assert.equal(invoice.terms.firm_return,clock+2130);
            assert.equal(invoice.allocation.payer,HOST);
            assert.equal((await call('GET',path,scopedViewer)).body.private_walk_options.length,0);
            const originalOwners=app.locals.trailFareOwners;
            const privatePayments=fareProcessor!;
            const privateTicket={locator:invoice.locator,issuer:'fixture-transit',booking:'personal-seat',receipt:'native-personal-seat',
              terms:invoice.terms,billing:{amount_minor:45,currency:'USD',shares:{[HOST]:45}},state:'confirmed',valid_until:clock+500,
              settlement:{processor:privatePayments.id,chargeModel:'platform',recipientRef:null,recipientCountry:null}};
            let observedTicket=privateTicket;
            app.locals.trailFareOwners={payments:privatePayments,carriers:new Map([['fixture-transit',{lookup:async(ref:any)=>
              ref.receipt==='personal-ride'?observedTicket:null}]])};
            try {
              const paymentsPath=path+'/fare-payments';
              const offers=(await call('GET',paymentsPath,'host')).body.offers;
              const reviewed=offers.find((x:any)=>x.line===invoice.line);
              assert.ok(reviewed?.token,JSON.stringify(offers));
              const decision={action:'authorize',line:invoice.line,token:reviewed.token};
              await post(paymentsPath,'admin',decision,409);
              observedTicket={...privateTicket,terms:{...invoice.terms,to_place:second}};
              await post(paymentsPath,'host',decision,409);
              observedTicket=privateTicket;
              const auth=(await post(paymentsPath,'host',decision)).instruction;
              assert.equal((await post(paymentsPath,'host',decision)).instruction,auth);
              const {idempotencyKey,reference,payerProfileId,capture,...pricing}=await buildCharge({key:'paid-personal-route',recipientRef:null,serviceMinor:41,chargeModel:'platform'});
              assert.equal(pricing.amount.amountMinor,45);
              app.locals.trailFareOwners.checkout=async()=>({pricing,paymentMethodRef:'pm'});
              assert.equal((await post(paymentsPath,'host',{action:'place_hold',instruction:auth})).state,'held');
              assert.equal((await post(paymentsPath,'host',{action:'capture',instruction:auth})).state,'captured');
              assert.equal((await post(paymentsPath,'host',{action:'capture',instruction:auth})).state,'captured');
            } finally {app.locals.trailFareOwners=originalOwners;}
            await db.exec('ROLLBACK TO SAVEPOINT paid_detour');
            await db.exec('SAVEPOINT stale_walk; RESET ROLE');
            await db.query("UPDATE route_plans SET updated_at=updated_at + interval '1 second' WHERE id=$1",[ownPlan]);
            await db.exec('SET ROLE service_role');
            assert.deepEqual((await call('GET',path,'host')).body.private_walk_options,[]);
            await db.exec('ROLLBACK TO SAVEPOINT stale_walk');
            await runPersonalReview(rejoin.id,dinnerQuote.id,key(758),3,clock+2130,'withdrawn-private-walk','NEEDS_INFORMATION',{...personalDay,private_walks:[]});
            await db.exec('RESET ROLE');
            const privateDinner=key(816);
            await db.query("INSERT INTO route_stops(id,route_plan_id,source_type,source_id,updated_at) VALUES($1,$2,'place',$3,$4)",[privateDinner,ownPlan,third,stamp]);
            await db.exec('SET ROLE service_role');
            const dinnerRequest=(await post('/route-plans/'+ownPlan+'/quote-requests',traveler,{origin_stop:privateOrigin,visit_stop:privateDinner})).request;
            await post('/route-plans/'+ownPlan+'/quotes',traveler,{command:key(817),request:dinnerRequest,receipt:'private-to-dinner',
              outbound:{...walk,from_stop:privateOrigin,to_stop:privateDinner,receipt:'dinner-out'},
              inbound:{...walk,from_stop:privateDinner,to_stop:privateOrigin,receipt:'dinner-back'}},200,headers);
            const directDay={...personalDay,commitments:personalDay.commitments.slice(0,1),private_walks:[key(817)+':outbound']};
            // The native schedule can walk to dinner, but an existing paid seat would be skipped.
            await runPersonalReview(rejoin.id,dinnerQuote.id,key(758),3,clock+2130,'paid-leg-still-bound','NEEDS_INFORMATION',directDay);
            wholeCases.pop(); // This is an application payment invariant beyond pure planner feasibility.
            // Replace the supplemental group quote with a reviewed, free solo walk.
            // The traveler can now walk directly from their actual appointment to dinner.
            const solo={...rejoinLeg,mode:'walk',fare:0,walking:55,receipt:'solo-free-walk'};
            const freeQuote={...dinnerQuote,id:key(814),replaces:dinnerQuote.id,legs:[...dinnerQuote.legs.slice(0,-1),solo]};
            await post(fareEndpoint,scopedViewer,freeQuote,200,headers);
            await post(path+'/allocations',scopedViewer,{id:key(815),quote:freeQuote.id,replaces:null,
              allocations:[{[VIEWER]:150},{[ADMIN]:150},{[VIEWER]:150},{[VIEWER]:70},{[ADMIN]:120},{[VIEWER]:110},{[VIEWER]:70},{}]});
            await runPersonalReview(rejoin.id,freeQuote.id,key(815),3,clock+2130,'direct-private-rejoin','FEASIBLE',directDay);
            // A separately selected starting place can connect to the original group pickup.
            await db.exec('RESET ROLE');
            const groupPickup=key(818);
            await db.query("INSERT INTO route_stops(id,route_plan_id,source_type,source_id,updated_at) VALUES($1,$2,'place',$3,$4)",[groupPickup,ownPlan,origin,stamp]);
            await db.exec('SET ROLE service_role');
            const startRequest=(await post('/route-plans/'+ownPlan+'/quote-requests',traveler,{origin_stop:privateOrigin,visit_stop:groupPickup})).request;
            await post('/route-plans/'+ownPlan+'/quotes',traveler,{command:key(819),request:startRequest,receipt:'private-first-mile',
              outbound:{...walk,from_stop:privateOrigin,to_stop:groupPickup,receipt:'start-out'},
              inbound:{...walk,from_stop:groupPickup,to_stop:privateOrigin,receipt:'start-back'}},200,headers);
            const personalStart={...personalDay,commitments:[{id:'meet-party',place:origin,start:clock+130,end:clock+140}],
              private_walks:[key(819)+':outbound'],private_origin_walk:key(819)+':outbound'};
            const startView=await runPersonalReview(rejoin.id,freeQuote.id,key(815),3,clock+2130,'independent-start','FEASIBLE',personalStart);
            assert.equal(startView.private_walks.length,1);
            assert.equal(startView.private_start,startView.private_walks[0].from_name);
            await db.exec('RESET ROLE');
            await db.query("UPDATE route_stops SET updated_at=updated_at+interval '1 second' WHERE id=$1",[groupPickup]);
            await db.exec('SET ROLE service_role');
            const staleStart=await runPersonalReview(rejoin.id,freeQuote.id,key(815),3,clock+2130,'independent-start-unavailable','NEEDS_INFORMATION',personalStart);
            assert.equal(staleStart.private_start,null);
            assert.deepEqual(staleStart.private_walks,[]);
            t.diagnostic(surface+' verified private origin, direct rejoin, withdrawal, stale quote and paid-seat preservation');
          } finally {delete TOKENS[traveler];await db.exec('ROLLBACK TO SAVEPOINT private_route');}
          // Two independent first visits, then both rejoin. Nobody travels the adjacent first-to-second leg.
          await db.exec('RESET ROLE');
          await db.query("UPDATE discovery_menu_visits SET revision=revision+1,terms=jsonb_set(terms,'{party}','1') WHERE kind='place' AND object_id=$1",[place]);
          await db.exec('SET ROLE service_role');
          const splitParty={...rejoin,id:key(759),replaces:rejoin.id,stop_attendees:[[VIEWER],[HOST],both],leg_passengers:[[VIEWER],[],[HOST],both]};
          await post(base,scopedViewer,splitParty);
          const separateQueue=(await pendingRoutes()).find((q:{request:string})=>q.request===splitParty.id);
          assert.deepEqual(separateQueue.adjacent_legs.map((l:{from_stop:string;to_stop:string})=>[l.from_stop,l.to_stop]),[[ids[0],ids[1]],[ids[2],thirdStop],[thirdStop,ids[3]]]);
          assert.deepEqual(separateQueue.additional_legs.map((l:{from_stop:string;to_stop:string;passengers:string[]})=>[l.from_stop,l.to_stop,l.passengers]),
            [[ids[0],ids[2],[HOST]],[ids[1],thirdStop,[VIEWER]]]);
          const separateLegs=[{...mixedLegs[0]!,passengers:[VIEWER],party:1},{...toDinner,passengers:[HOST]},afterDinner,
            {...direct,from_stop:ids[0],to_stop:ids[2],receipt:'host-late-join',depart_from:clock+90},
            {...rejoinLeg,passengers:[VIEWER],receipt:'viewer-rejoins'}];
          const separateQuote={id:key(760),request:splitParty.id,replaces:null,legs:separateLegs};
          await post(fareEndpoint,scopedViewer,{...separateQuote,legs:[separateLegs[0],mixedLegs[1],...separateLegs.slice(1)]},409,headers);
          await post(fareEndpoint,scopedViewer,separateQuote,200,headers);
          await post(base+'/'+splitParty.id+'/allocations',scopedViewer,{id:key(761),quote:separateQuote.id,replaces:null,
            allocations:[{[VIEWER]:150},{[ADMIN]:150},{[VIEWER]:150},{[VIEWER]:70},{[ADMIN]:110},{[VIEWER]:70},{[ADMIN]:51},{[ADMIN]:51}]});
          const joined=await runPersonalReview(splitParty.id,separateQuote.id,key(761),3,clock+2130,'separate-starts-rejoin','FEASIBLE');
          assert.deepEqual(joined.legs.map((l:{from_place:string;to_place:string})=>[l.from_place,l.to_place]),
            [[origin,second],[second,third],[third,origin]]);
          await db.exec('ROLLBACK TO SAVEPOINT mixed_party');
          await post(base,scopedViewer,requestBody);
          await post(base,scopedViewer,requestBody);
          const queue=await call('GET','/route-plans/trail-quote-requests/pending',scopedViewer,undefined,headers);
          assert.equal(queue.body.requests[0].return_stop,ids[3]);
          const farePath='/route-plans/'+plan+'/trail-quotes';
          const legs=ids.slice(1).map((to,j)=>({from_stop:ids[j],to_stop:to,party:2,currency:'USD',fare:[70,120,110][j]!,
            seconds:120,provider:'fixture-transit',mode:'transit',receipt:'measured-'+j,walking:0,access:{},
            observed:clock-5,until:clock+600,depart_from:clock+[90,750,1350][j]!,depart_until:clock+[451,1051,2201][j]!}));
          const quote={id:quoteId,replaces:null,request,legs};
          await post(farePath,scopedViewer,quote,403);
          await post(farePath,scopedViewer,{...quote,legs:[legs[1],legs[0],legs[2]]},409,headers);
          await post(farePath,scopedViewer,{...quote,legs:legs.slice(0,2)},400,headers);
          await post(farePath,scopedViewer,quote,200,headers);
          const allocations=[{[VIEWER]:150},{[ADMIN]:150},{[VIEWER]:70},{[ADMIN]:120},{[VIEWER]:110}];
          const allocation={id:version,quote:quoteId,replaces:null,allocations};
          await post(own+'/allocations',scopedViewer,{...allocation,allocations:[{},...allocations.slice(1)]},409);
          await post(own+'/allocations',scopedViewer,allocation);
          const respondWhole=async(token:string,body:Record<string,unknown>,status=200)=>{
            const me=await call('GET',own,token);
            return post(own+'/responses',token,{version,expected:me.body.revision,...body},status);
          };
          const people=[scopedViewer,'host','admin'];
          const allApprove=async()=>{
            for (const token of people) {
              const me=(await call('GET',own,token)).body;
              await respondWhole(token,{action:'approve',generation:me.generation,quote:quoteId,currency:'USD',amount:me.my_amount});
            }
          };
          for (const token of people) await respondWhole(token,{action:'share',facts:personal});
          await respondWhole('admin',{action:'approve',generation:3,quote:quoteId,currency:'USD',amount:150},409);
          const initial=(await call('GET',own,scopedViewer)).body;
          const scopeTerms={quote:quoteId,generation:initial.generation};
          if (!serviceKind) {
            await db.exec('SAVEPOINT linked_optional');
            try {
              await linkedOptionalBooking({db,key,clock,undoBooking,inspectPlan:Boolean(native),now:evaluation,stamp,viewer:VIEWER,host:HOST,device:FIXTURE_SESSION,
                trip:TRIP,session:context,trail,origin,place,second,ids,token:scopedViewer,people,base,layoutPath,ownerPath,farePath,
                headers,visit,facts:f,personal,request:requestBody,legs,allocations,post,get:(path,token)=>call('GET',path,token)});
              t.diagnostic(surface+' 4342 populated rollback preserved review, responses and invoice'+(native?' and the live query used the trip index':''));
              t.diagnostic(surface+' linked the booked visit at the exact limit, refused one unit over and retained the invoice after withdrawal');
            } finally {
              await db.exec('ROLLBACK TO SAVEPOINT linked_optional; RELEASE SAVEPOINT linked_optional');
            }
          }
          if (native) {
            // Publish this disposable fixture so two independent connections see the same revision.
            await db.exec('COMMIT; BEGIN; SAVEPOINT whole_trail');
            await native.race(VIEWER,FIXTURE_SESSION,TRIP,request,{...scopeTerms,version,expected:initial.revision,
              action:'approve_payment',amount:initial.my_amount,currency:initial.currency});
            t.diagnostic('Native PostgreSQL: two concurrent payer decisions, one receipt and one stale-revision conflict');
            return;
          }
          assert.deepEqual(initial.allocation_editor.allocations,allocations);
          assert.equal((await call('GET',own,'admin')).body.allocation_editor,null);
          await respondWhole('admin',{action:'approve_attendance',...scopeTerms},403);
          await respondWhole('host',{action:'approve_payment',...scopeTerms,amount:0,currency:'USD'},403);
          await respondWhole(scopedViewer,{action:'approve_attendance',...scopeTerms});
          const attendanceOnly=(await call('GET',own,scopedViewer)).body;
          assert.equal(attendanceOnly.attendance_approved,true);
          assert.equal(attendanceOnly.payment_approved,false);
          assert.equal(attendanceOnly.approved,false);
          await respondWhole(scopedViewer,{action:'approve_payment',...scopeTerms,amount:329,currency:'USD'},409);
          await respondWhole(scopedViewer,{action:'approve_payment',...scopeTerms,amount:330,currency:'USD'});
          await respondWhole(scopedViewer,{action:'withdraw_payment',...scopeTerms});
          await post(own+'/responses',scopedViewer,{action:'approve_payment',version,expected:attendanceOnly.revision,...scopeTerms,amount:330,currency:'USD'},409);
          const withdrawn=(await call('GET',own,scopedViewer)).body;
          assert.equal(withdrawn.attendance_approved,true);
          assert.equal(withdrawn.payment_approved,false);
          assert.equal(withdrawn.approved,false);
          await respondWhole('admin',{action:'decline_payment',...scopeTerms});
          await allApprove();
          app.locals.masterRankingShadow=createDiscoveryMenuShadow(()=>{},()=>evaluation);
          const select=async(label:string,status:string)=>{
            const listed=(await call('GET',selectionPath,scopedViewer)).body.reviews;
            assert.equal(listed.length,1);
            const pick={version,quote:quoteId,generation:listed[0].generation};
            assert.equal(listed[0].stops.length,2);
            assert.deepEqual([listed[0].party,listed[0].currency,listed[0].my_amount],[2,'USD',330]);
            assert.equal(listed[0].allocations,undefined);
            const before=logs.length;
            await post(selectionPath,scopedViewer,pick);
            assert.ok(logs.slice(before).some(l=>l.msg==='whole '+status),JSON.stringify(logs.slice(before)));
            wholeCases.push({surface,label,job:wholeJob,now:evaluation,status});
            return pick;
          };
          const original=await select('two-stop-chain','FEASIBLE');
          if (!serviceKind) {
            // The mounted review comes from SQL. Only the independent add-on
            // and its current funding snapshot are synthetic owner evidence.
            const reviewed=wholeJob as {trip:string;request:string;attendees:string[];people:{id:string}[];
              binding:{stops:{place:string;start:number;duration:number}[]}};
            const stop=reviewed.binding.stops[0]!;
            const start=stop.start+stop.duration;
            const visit={id:'private-extra',source_key:'extra-source',source_receipt:'private-visit',source_revision:1,
              quote:'private-quote',place:stop.place,starts:[start],duration:30,open_windows:[[start,start+30]],
              attendees:reviewed.attendees,capacity:2,valid_until:evaluation+120,price:{USD:60},costs:{[VIEWER]:{USD:60}}};
            const terms={scope:{trip:reviewed.trip,request:reviewed.request,surface,...original},
              complete:true,observed:evaluation,until:evaluation+120,visits:[visit],
              exposure:Object.fromEntries(reviewed.people.map(p=>[p.id,{USD:p.id===VIEWER?60:0}])),
              credits:[{id:visit.id,source_key:visit.source_key,source_receipt:visit.source_receipt,source_revision:1,
                quote:visit.quote,start,payer:VIEWER,currency:'USD',amount:60,receipt:'private-credit',line:0}]};
            const calls:unknown[]=[];
            app.locals.readTrailFundedOptions=async (args:unknown)=>{calls.push(args);return terms;};
            try {
              const before=logs.length;
              const reply=await post(selectionPath,scopedViewer,original);
              assert.deepEqual(reply,{scope:'whole_trail',proposal_only:true,...original,reviewed:true});
              const completed=()=>logs.slice(before).find(l=>l.msg.includes('"served":false'));
              for(let i=0;i<1100 && !completed();i++) await settle();
              assert.deepEqual(calls,Array(2).fill({actor:VIEWER,device:FIXTURE_SESSION,item:trail,version,now:evaluation}));
              const record=JSON.parse(completed()?.msg??'{}');
              assert.equal(record.status,'OPTIMAL',JSON.stringify(record));
              assert.deepEqual(Object.keys(record).sort(),['certificate','complete','mode','nodes','served','status']);
            } finally {delete app.locals.readTrailFundedOptions;}
            // Publish a separate group review through the mounted owner. This
            // time the server must find it without a supplied snapshot reader.
            const candidate=surface==='pulse'?EV:other;
            await db.exec('SAVEPOINT optional_event; RESET ROLE');
            try {
              await db.query('UPDATE events SET starts_at=to_timestamp($2), ends_at=to_timestamp($3) WHERE id=$1',
                [candidate,clock+760,clock+820]);
              await db.exec('SET ROLE service_role');
              const details=await call('GET',ownerPath+'/terms?context='+context+'&event='+candidate,scopedViewer);
              assert.equal(details.status,200,details.raw);
              const {replaces,currency,price_minor,fare_minor,source_revision,quote}=details.body;
              const extra=key(9000+i),path=ownerPath+'/'+extra;
              assert.equal(price_minor,candidate===EV?650:0);
              await post(ownerPath,scopedViewer,{request:extra,replaces,context,event:candidate,attendees:[VIEWER,HOST],
                shares:price_minor?{[VIEWER]:price_minor}:{},currency,price_minor,fare_minor,source_revision,quote});
              const scope={actor:VIEWER,device:FIXTURE_SESSION,item:trail,version,now:evaluation};
              const readExtras=(changes:Partial<typeof scope>={})=>readTrailFundedOptions(
                {...scope,...changes},app.locals.trailFareOwners,()=>changes.now??evaluation);
              for (const token of [scopedViewer,'host']) await post(path,token,{action:'share',expected:0,facts:f});
              assert.equal(await readExtras(),undefined);
              const ownExtra=async()=>(await call('GET',path,scopedViewer)).body;
              const mine=await ownExtra();
              await post(path,scopedViewer,{action:'approve_amount',expected:mine.revision,generation:mine.generation,
                currency,amount_minor:mine.my_amount_minor});
              const snapshot=await readExtras();
              assert.ok(snapshot,JSON.stringify(snapshot));
              assert.deepEqual(snapshot.scope,{trip:TRIP,request,surface,...original});
              assert.deepEqual(snapshot.visits.map(v=>[v.id,v.source_revision,v.quote,v.starts]),[[candidate,source_revision,quote,[clock+760]]]);
              assert.deepEqual(snapshot.visits[0]!.costs,price_minor?{[VIEWER]:{USD:price_minor}}:{});
              assert.deepEqual(snapshot.credits,[]);
              for (const changes of [{actor:HOST},{device:key(9020)},{version:key(9021)},{item:candidate}])
                assert.equal(await readExtras(changes),null);
              const before=logs.length;
              const reply=await post(selectionPath,scopedViewer,original);
              assert.deepEqual(reply,{scope:'whole_trail',proposal_only:true,...original,reviewed:true});
              const completed=()=>logs.slice(before).find(l=>l.msg.includes('"served":false'));
              for(let j=0;j<1100 && !completed();j++) await settle();
              const summary=JSON.parse(completed()?.msg??'{}');
              assert.equal(summary.status,'OPTIMAL',JSON.stringify(summary));
              assert.deepEqual(Object.keys(summary).sort(),['certificate','complete','mode','nodes','served','status']);
              await db.exec('SAVEPOINT hidden_extra');
              await db.query('UPDATE event_menu_contexts SET hidden_ids=ARRAY[$1::uuid] WHERE id=$2',[candidate,context]);
              assert.equal(await readExtras(),undefined);
              await db.exec('ROLLBACK TO SAVEPOINT hidden_extra; RELEASE SAVEPOINT hidden_extra');
              await db.exec('SAVEPOINT changed_extra; RESET ROLE');
              await db.query("UPDATE events SET updated_at=updated_at+interval '1 second' WHERE id=$1",[candidate]);
              await db.exec('SET ROLE service_role');
              assert.equal(await readExtras(),undefined);
              await db.exec('ROLLBACK TO SAVEPOINT changed_extra; RELEASE SAVEPOINT changed_extra');
              assert.deepEqual(await readExtras(),snapshot);
              await db.exec('SAVEPOINT changed_day');
              const hostExtra=(await call('GET',path,'host')).body;
              await post(path,'host',{action:'share',expected:hostExtra.revision,facts:{...f,deadline:clock+800}});
              const changed=await ownExtra();
              await post(path,scopedViewer,{action:'approve_amount',expected:changed.revision,generation:changed.generation,
                currency,amount_minor:changed.my_amount_minor});
              assert.equal((await db.query('SELECT id FROM event_trips_group_reviews WHERE owner_request=$1',[extra])).rows.length,1);
              assert.equal(await readExtras(),undefined);
              await db.exec('ROLLBACK TO SAVEPOINT changed_day; RELEASE SAVEPOINT changed_day');
              await post(path,scopedViewer,{action:'withdraw_amount',expected:(await ownExtra()).revision});
              assert.equal(await readExtras(),undefined);
              t.diagnostic(surface+' reviewed optional stop checked for source changes, private hides, deadline conflicts and withdrawal');
            } finally {
              await db.exec('ROLLBACK TO SAVEPOINT optional_event; RELEASE SAVEPOINT optional_event');
            }
          }
          termsForWhole=context; changeWholeOnRead=true;
          await post(selectionPath,scopedViewer,original,409);
          await db.query("UPDATE event_menu_contexts SET hidden_ids='{}' WHERE id=$1",[context]);
          const rights=await db.query<{ok:boolean}>(`SELECT bool_and(NOT has_table_privilege(role,'trail_itinerary_contributions','SELECT')
            AND NOT has_function_privilege(role,'ready_whole_trail(uuid,uuid,uuid,uuid,bigint)','EXECUTE')
            AND NOT has_function_privilege(role,'ready_whole_trail(uuid,uuid,uuid,uuid,bigint,boolean,boolean)','EXECUTE')
            AND NOT has_function_privilege(role,'reviewed_trail_option_bookings(uuid,uuid,uuid,uuid,bigint)','EXECUTE')
            AND NOT has_table_privilege(role,'trail_fare_bookings','SELECT')
            AND NOT has_function_privilege(role,'reviewed_trail_options(uuid,uuid,uuid,uuid,bigint)','EXECUTE')
            AND NOT has_function_privilege(role,'trail_review_detours(jsonb)','EXECUTE')
            AND NOT has_function_privilege(role,'trail_adjacent_routes(jsonb)','EXECUTE')) ok
            FROM unnest(ARRAY['anon','authenticated']) role`);
          assert.equal(rights.rows[0]!.ok,true);
          await respondWhole('host',{action:'withdraw'});
          await post(selectionPath,scopedViewer,original,409);
          await respondWhole('host',{action:'share',facts:{...personal,calendar_complete:false}});
          await allApprove(); await select('missing-calendar','NEEDS_INFORMATION');
          await respondWhole('host',{action:'share',facts:{...personal,deadline:clock+1469}});
          await allApprove(); await select('missed-return','INFEASIBLE');
          await respondWhole('host',{action:'share',facts:{...personal,deadline:clock+1470}});
          await allApprove(); const exact=await select('exact-return','FEASIBLE');
          await respondWhole('admin',{action:'share',facts:{...personal,budget_minor:369}});
          await allApprove(); await select('sponsor-budget','INFEASIBLE');
          await post(selectionPath,'admin',exact,401);
          const receipts=await db.query<{amount:string}>("SELECT amount FROM trail_itinerary_decisions WHERE version=$1 AND person=$2 AND action='approve' ORDER BY revision",[version,ADMIN]);
          assert.ok(receipts.rows.length>=4 && receipts.rows.every(row=>Number(row.amount)===270));
          await db.exec('SAVEPOINT leave_trip; RESET ROLE');
          await db.query("UPDATE trip_members SET status='left' WHERE trip_id=$1 AND user_id=$2",[TRIP,HOST]);
          await db.query("UPDATE trip_members SET status='accepted' WHERE trip_id=$1 AND user_id=$2",[TRIP,HOST]);
          await db.exec('SET ROLE service_role');
          assert.deepEqual((await call('GET',selectionPath,scopedViewer)).body.reviews,[]);
          await db.exec('ROLLBACK TO SAVEPOINT leave_trip');
          const atExpiry=await db.query('SELECT * FROM ready_whole_trail($1,$2,$3,$4,$5)',[VIEWER,FIXTURE_SESSION,trail,version,clock+600]);
          assert.equal(atExpiry.rows.length,0);
          await post(farePath,scopedViewer,{...quote,id:key(719),replaces:quoteId,legs:legs.map((leg,j)=>j===1?{...leg,fare:leg.fare+1}:leg)},200,headers);
          assert.deepEqual((await call('GET',selectionPath,scopedViewer)).body.reviews,[]);
          await post(selectionPath,scopedViewer,exact,409);
          await post(farePath,scopedViewer,quote,200,headers);
          assert.equal((await call('GET',own,scopedViewer)).body.quote,key(719));
          await db.exec('RESET ROLE');
          await db.query('UPDATE route_stops SET order_index=7 WHERE id=$1',[ids[1]]);
          await db.exec('SET ROLE service_role');
          assert.equal((await call('GET',own,scopedViewer)).status,409);
          await post(layoutPath,'host',{...layoutTerms,id:key(720),replaces:layout,places:[second,place]});
          assert.deepEqual((await call('GET',layoutPath,scopedViewer)).body.places,[second,place]);
          assert.deepEqual((await call('GET',selectionPath,scopedViewer)).body.reviews,[]);
        } finally {
          await db.exec('ROLLBACK TO SAVEPOINT whole_trail');
          app.locals.masterRankingShadow=legacyHost;
        }

        for (const [offset, [kind, item, path]] of [
          ['place',place,'/places/canonical/'+place], ['trail',trail,'/v1/discovery/trails/'+trail],
          ['roam',outing,'/roam/outings/'+outing],
        ].entries()) {
          await db.query('UPDATE event_menu_contexts SET hidden_ids=$2 WHERE id=$1',
            [context,[EV,other,place,trail,outing].filter(id=>id!==item)]);
          const target=await call('GET',ownerPath+'/terms?context='+context+'&kind='+kind+'&item='+item,scopedViewer);
          assert.equal(target.status,200,kind+' '+JSON.stringify(target.body));
          assert.equal(target.body.item,item);
          assert.equal(target.body.scope,'fixed_location_visit');
          if (kind==='trail') assert.equal((await call('GET',ownerPath+'/terms?context='+context+'&kind=trail&item='+item+'&scope=whole_trail',scopedViewer)).status,400);
          assert.equal((await call('GET',ownerPath+'/terms?context='+context+'&event='+item,scopedViewer)).status,403);
          const nr=key(800+10*i+offset), own=ownerPath+'/'+nr;
          await post(ownerPath,scopedViewer,{request:nr,replaces:null,context,kind,item,attendees:[VIEWER,ADMIN],shares:{[VIEWER]:150},
            currency,price_minor:150,fare_minor,source_revision:target.body.source_revision,quote:target.body.quote});
          await post(own,scopedViewer,{action:'share',expected:0,facts:f});
          await post(own,'admin',{action:'share',expected:0,facts:f});
          await post(own,scopedViewer,{action:'approve_amount',expected:1,generation:2,currency,amount_minor:450});
          let ranked!:()=>void;
          const ranking=new Promise<void>(resolve=>{ranked=resolve;});
          const nativeHost=createDiscoveryMenuShadow(()=>ranked(),()=>evaluation);
          let release!:()=>void;
          const hold=new Promise<void>(resolve=>{release=resolve;});
          const rememberNative=nativeHost.remember!;
          nativeHost.remember=async (...args)=>{await hold;await rememberNative(...args);};
          app.locals.masterRankingShadow=nativeHost;
          const menu=await call('GET',menuPath,scopedViewer,undefined,{'x-event-menu-evidence':'1'});
          assert.equal(menu.status,200,menu.raw);
          const selection={viewer:VIEWER,device:FIXTURE_SESSION,response:menu.body.evidenceResponse,item};
          assert.deepEqual(await checkSelectedTrip(selection,undefined,()=>evaluation),{error:'MISSING_REVIEWED_SELECTION'});
          // Opening an unrelated UI or doing an ordinary background read cannot claim the shortlist entry.
          lastClaim=undefined;
          const ordinary=await call('GET',path,scopedViewer);
          assert.equal(ordinary.status,200,path+' '+ordinary.raw);
          assert.equal(lastClaim,undefined);
          let evaluated!:(value:Awaited<ReturnType<typeof checkSelectedTrip>>)=>void;
          const outcome=new Promise<Awaited<ReturnType<typeof checkSelectedTrip>>>(resolve=>{evaluated=resolve;});
          nativeHost.reviewSelection=async value=>{
            const answer=await checkSelectedTrip(value,undefined,()=>evaluation);
            evaluated(answer); return answer;
          };
          const opened=await call('GET',path+'?planningOpen=1',scopedViewer);
          assert.equal(opened.status,200,opened.raw);
          assert.equal(opened.raw,ordinary.raw);
          assert.equal(lastClaim,undefined,'native detail should wait for the in-flight shortlist privately');
          release();
          await Promise.race([ranking,new Promise<never>((_,reject)=>AbortSignal.timeout(60_000)
            .addEventListener('abort',()=>reject(Error(kind+' shortlist was not evaluated'))))]);
          const shortlist=await db.query('SELECT item FROM trip_native_suggestions WHERE response=$1 AND item=$2',[selection.response,item]);
          assert.equal(shortlist.rows.length,1,kind+' must be protected');
          const answer=await Promise.race([outcome,new Promise<never>((_,reject)=>AbortSignal.timeout(60_000)
            .addEventListener('abort',()=>reject(Error(kind+' detail produced no evaluation; claim='+lastClaim))))]);
          assert.ok('status' in answer && answer.status==='FEASIBLE',JSON.stringify(answer));
          nativeCases.push({surface,kind,job:selectedJob,result:answer});
          const claim=(actor:string,device:string,version:string|null,checkpoint:number|null)=>
            db.query<{v:string|null}>('SELECT claim_native_trips_detail($1,$2,$3,$4,$5,$6,$7) v',[actor,device,kind,item,version,checkpoint,evaluation]);
          assert.equal((await claim(VIEWER,key(999),stamp,1)).rows[0]!.v,null);
          assert.equal((await claim(ADMIN,FIXTURE_SESSION,stamp,1)).rows[0]!.v,null);
          assert.equal((await claim(VIEWER,FIXTURE_SESSION,at(0),0)).rows[0]!.v,null);
          await db.exec('RESET ROLE');
          if (kind==='place') await db.query('UPDATE event_menu_contexts SET hidden_ids=array_append(hidden_ids,$2) WHERE id=$1',[context,item]);
          if (kind==='trail') await db.query("UPDATE trails SET review_state='rejected' WHERE id=$1",[item]);
          if (kind==='roam') await db.query('UPDATE roam_occurrences SET checkpoint=checkpoint+1 WHERE id=$1',[item]);
          await db.exec('SET ROLE service_role');
          assert.equal((await claim(VIEWER,FIXTURE_SESSION,stamp,1)).rows[0]!.v,null);
          assert.deepEqual(await checkSelectedTrip(selection,undefined,()=>evaluation),{error:'MISSING_REVIEWED_SELECTION'});
        }
      } finally {
        await db.exec('ROLLBACK');
        evaluation=discoveryClock;
        app.locals.masterRankingShadow=legacyHost;
      }
      channelLimit=1; poolLimit=1;
      const limited=await discover('bounded');
      assert.ok(limited);
      assert.equal(limited.retrieval.status,'partial');
      assert.ok(limited.retrieval.truncated_channels.includes('nearby'));
      assert.equal(limited.retrieval.pool_truncated,true);
      channelLimit=128;poolLimit=256;
      // Duplicate support through another channel is benign. Two distinct
      // native owners claiming the same canonical candidate must both lose.
      await db.exec(`RESET ROLE;
        INSERT INTO trails SELECT '${EV}',created_by,place_scope,review_state,lifecycle_status,updated_at FROM trails WHERE id='${trail}';
        INSERT INTO discovery_menu_visits SELECT kind,'${EV}',place_id,object_version,place_version,revision,terms
        FROM discovery_menu_visits WHERE object_id='${trail}'; SET ROLE service_role`);
      const conflict=await discover('owner-conflict');
      assert.equal(conflict!.retrieval.conflicts,1);
      assert.ok(!conflict!.candidates.some(row=>row.candidate_id===EV));
      await db.exec(`RESET ROLE; DELETE FROM discovery_menu_visits WHERE kind='trail' AND object_id='${EV}';
        DELETE FROM trails WHERE id='${EV}'; SET ROLE service_role`);
      await discover('roam-source-permission-race',`RESET ROLE; UPDATE posts SET visibility='private'; SET ROLE service_role`);
      assert.ok(!(await discover('private-roam-source'))!.candidates.some(row=>row.candidate_id===outing));
      await db.exec("RESET ROLE; UPDATE posts SET visibility='public'; SET ROLE service_role");
      await discover('private-source-hide-race',`RESET ROLE; INSERT INTO post_hides VALUES ('${VIEWER}','${key(305)}'); SET ROLE service_role`);
      assert.ok(!(await discover('hidden-roam-source'))!.candidates.some(row=>row.candidate_id===outing));
      await db.exec('RESET ROLE; DELETE FROM post_hides; SET ROLE service_role');
      await discover('friendship-race',`RESET ROLE; UPDATE events SET visibility='friends_only' WHERE id='${EV}'; SET ROLE service_role`);
      assert.ok(!(await discover('outside-audience'))!.candidates.some(row=>row.candidate_id===EV));
      await db.exec(`RESET ROLE; INSERT INTO user_friendships VALUES ('${VIEWER}','${HOST}'); SET ROLE service_role`);
      assert.ok((await discover('authorized-friend'))!.candidates.some(row=>row.candidate_id===EV));
      await db.exec(`RESET ROLE; UPDATE events SET visibility='public'; DELETE FROM user_friendships; SET ROLE service_role`);
      await discover('block-race',`RESET ROLE; INSERT INTO blocks VALUES ('${HOST}','${VIEWER}'); SET ROLE service_role`);
      assert.deepEqual((await discover('blocked-creator'))!.candidates.map(row=>row.candidate_id),[place]);
      await db.exec('RESET ROLE; DELETE FROM blocks; SET ROLE service_role');
      await discover('capacity-race',`RESET ROLE; INSERT INTO roam_parties(outing_id,party,state) VALUES ('${outing}',3,'approved'); SET ROLE service_role`);
      assert.ok((await discover('allocated-seats'))!.shadow.rejections.CAPACITY_UNAVAILABLE);
      await db.exec('RESET ROLE; DELETE FROM roam_parties; SET ROLE service_role');
      await discover('roam-checkpoint-race',`RESET ROLE; UPDATE roam_occurrences SET checkpoint=2; SET ROLE service_role`);
      assert.ok(!(await discover('roam-checkpoint'))!.candidates.some(row=>row.candidate_id===outing));
      await db.exec('RESET ROLE; UPDATE roam_occurrences SET checkpoint=1; SET ROLE service_role');
      await discover('place-moderation-race',`RESET ROLE; UPDATE places SET moderation_status='hidden' WHERE id='${place}'; SET ROLE service_role`);
      assert.equal((await discover('hidden-place'))!.retrieval.status,'no_verified_candidates');
      await db.exec(`RESET ROLE; UPDATE places SET moderation_status='visible' WHERE id='${place}'; SET ROLE service_role`);
      await db.exec(`RESET ROLE; INSERT INTO hidden_gems VALUES ('${place}','sensitive'); SET ROLE service_role`);
      assert.equal((await discover('sensitive-place'))!.candidates.length,0);
      await db.exec('RESET ROLE; DELETE FROM hidden_gems; SET ROLE service_role');
      // An off-page source can outrank the visible legacy page. The many
      // higher-quality unapproved rows must consume zero channel slots.
      await db.exec(`RESET ROLE;
        INSERT INTO trails SELECT md5('catalog-fixture-'||n)::uuid,'${HOST}','${place}',
          CASE WHEN n<=300 THEN 'approved' ELSE 'pending' END,'active','${stamp}' FROM generate_series(1,600) n;
        INSERT INTO discovery_menu_visits SELECT 'trail',t.id,v.place_id,v.object_version,v.place_version,1,
          v.terms||jsonb_build_object('quality_bp',CASE WHEN t.review_state='approved' THEN 8600 ELSE 10000 END)
          FROM trails t JOIN discovery_menu_visits v ON v.object_id='${trail}' WHERE t.id<>'${trail}';
        SET ROLE service_role`);
      if (process.env.TRAIL_FARE_EXPORT) writeFileSync(process.env.TRAIL_FARE_EXPORT,JSON.stringify(fareCases));
      if (process.env.TRIPS_WHOLE_EXPORT) writeFileSync(process.env.TRIPS_WHOLE_EXPORT,JSON.stringify(wholeCases));
      if (process.env.TRIPS_NATIVE_EXPORT) writeFileSync(process.env.TRIPS_NATIVE_EXPORT,JSON.stringify(nativeCases));
      if (process.env.TRIPS_HANDOFF_EXPORT) writeFileSync(process.env.TRIPS_HANDOFF_EXPORT,JSON.stringify(handoffCases));
    if (process.env.DISCOVERY_RETRIEVAL_EXPORT) {
        const native=await db.query('SELECT object_id,kind,terms FROM discovery_menu_visits ORDER BY object_id');
        const trails=await db.query('SELECT id,review_state FROM trails ORDER BY id');
        const events=await db.query('SELECT event_id,revision,creator_review_revision,reviewed_creator FROM event_menu_source_terms');
        catalogInputs[surface]={base:full.candidates,context:full.context,visits:native.rows,trails:trails.rows,events:events.rows};
      }
      const large=await discover('large');
      assert.equal(large!.retrieval.status,'partial');
      assert.ok(large!.retrieval.truncated_channels.includes('curated'));
      assert.ok(large!.candidates.length>=128);
      assert.ok(Object.keys(large!.reviewed_creators).every(id=>id===EV || id===trail));
      assert.ok(!large!.candidates.some(row=>row.candidate_id===trail));
      poolLimit=2;channelLimit=1;
      await db.exec(`RESET ROLE; UPDATE event_menu_contexts SET budget_minor=0 WHERE id='${terms.command}'; SET ROLE service_role`);
      assert.equal((await discover('large-empty'))!.retrieval.status,'incomplete');
      await db.exec(`RESET ROLE; UPDATE event_menu_contexts SET budget_minor=1000 WHERE id='${terms.command}';
        DELETE FROM discovery_menu_visits WHERE kind='trail' AND object_id<>'${trail}'; DELETE FROM trails WHERE id<>'${trail}'; SET ROLE service_role`);
      poolLimit=256;channelLimit=128;
      await discover('permission-race',`RESET ROLE; UPDATE trails SET review_state='pending'; SET ROLE service_role`);
      assert.ok(!(await discover('trail-permission'))!.candidates.some(row=>row.candidate_id===trail));
      await db.exec("RESET ROLE; UPDATE trails SET review_state='approved'; SET ROLE service_role");
      await discover('source-race',`RESET ROLE; UPDATE events SET updated_at=updated_at+interval '1 second' WHERE id='${EV}'; SET ROLE service_role`);
      await db.query('UPDATE events SET updated_at=$1 WHERE id=$2',[stamp,EV]);
      if (i) {
        await discover('trip-permission-race',`RESET ROLE; UPDATE trip_members SET permissions='{"access":"retained_record_only"}'; SET ROLE service_role`);
        await db.exec("RESET ROLE; UPDATE trip_members SET permissions='{}'; SET ROLE service_role");
      }
      const initial=await observe('published');
      assert.equal(initial.result.eligible_count,2);
      assert.deepEqual(observedSnapshot().context.routes[place], {
        origin_id:origin, out_s:120, return_s:350, cost_minor:300, observed_s:clock-5, valid_until_s:clock+400,
      });
      const event=observedSnapshot().candidates.find(row=>(row as Row).candidate_id===EV) as Row;
      assert.equal(event.cost_minor,650);
      assert.equal((event.source as {revision:number}).revision,2);
      evaluation=clock+399;
      assert.equal((await observe('before-route-expiry')).rejections.ROUTE_NOT_CURRENT,undefined);
      for (const offset of [400,401]) {
        evaluation=clock+offset;
        assert.deepEqual((await observe('route-expiry-'+offset)).rejections,{ROUTE_NOT_CURRENT:2});
      }
      evaluation=clock+600;
      assert.deepEqual((await observe('reviewed-source-expiry')).rejections,{SOURCE_NOT_CURRENT:2});
      evaluation=clock+30;
      assert.equal(observedSnapshot().context.personalization_consent,false);
      const consentPath=`/compass/settings/event-menu/${surface}/consent`;
      const grant={command:key(80+i),action:'grant',disclosure:'event-menu-attendance-v1',until_s:clock+200,replaces:null};
      await post(consentPath,scopedViewer,grant);
      // The grant is issued by the database clock. A slow fixture run must never assess it before issuance.
      const issued=await db.query<{granted_s:string}>('SELECT granted_s FROM event_menu_history_grants WHERE viewer=$1 AND surface=$2',[VIEWER,surface]);
      evaluation=Math.max(evaluation,Number(issued.rows[0]!.granted_s));
      await observe('consented-attendance');
      assert.deepEqual(observedSnapshot().context.history_interests,{nature:1});
      await post(consentPath,scopedViewer,{command:key(90+i),action:'withdraw'});
      assert.equal((await post(consentPath,scopedViewer,grant)).status,'replayed');
      await observe('withdrawn');
      assert.deepEqual(observedSnapshot().context.history_interests,{});
      assert.equal(observedSnapshot().context.personalization_consent,false);
      const regrant={...grant,command:key(120+i),replaces:key(90+i)};
      await post(consentPath,scopedViewer,regrant);
      await db.exec("UPDATE compass_settings SET use_history=false; UPDATE compass_settings SET use_history=true");
      await observe('global-history-withdrawal');
      assert.deepEqual(observedSnapshot().context.history_interests,{});
      assert.equal(observedSnapshot().context.personalization_consent,false);
      await db.exec("RESET ROLE");
      await db.query("UPDATE route_stops SET updated_at=updated_at+interval '1 second' WHERE id=$1",[key(30+i)]);
      await db.exec("SET ROLE service_role");
      assert.deepEqual((await observe('changed-stop')).rejections,{ROUTE_UNKNOWN:2});
      await sendQuote({...measured,command:key(251+i)},409);
      await post(sessionPath,scopedViewer,{...terms,command:key(110+i),replaces:terms.command});
      const replaced=await db.query<{observed_s:string}>('SELECT observed_s FROM event_menu_contexts WHERE id=$1',[key(110+i)]);
      evaluation=Math.max(evaluation,Number(replaced.rows[0]!.observed_s));
      await observe('replaced-session');
      assert.deepEqual(observedSnapshot().context.routes,{});
    }
    if (process.env.DISCOVERY_RETRIEVAL_EXPORT) writeFileSync(process.env.DISCOVERY_RETRIEVAL_EXPORT,JSON.stringify({inputs:catalogInputs,cases:retrievalCases}));
    if (process.env.EVENT_MENU_CLIENT_EXPORT) {
      await db.exec("RESET ROLE; DELETE FROM event_menu_contexts; SET ROLE service_role");
      await db.query("UPDATE route_stops SET updated_at=$1",[stamp]);
      clientPhase=true;
      const clients: {name:string;context:PublishedSnapshot['context'];candidates:unknown[];shadow:Extract<Observation[0],{status:'ranked'}>['menu'];diagnostic:NonNullable<Observation[1]>}[]=[];
      // The mobile fixture serializes its menu requests. Sample the fixture clock
      // once per request, after the preceding write. A slow owner read can span
      // a wall-clock second. Production clock drift refusal has its own test.
      let menuTime=0;
      const failures:string[]=[];
      const clientShadow=createEventMenuShadow((result,diagnostic)=>{
        // Production deliberately isolates observer errors from the HTTP response.
        // Assert refusals in the test itself so a missing receipt has a reason.
        if (result.status!=='ranked') { failures.push(result.reason); return; }
        if (!diagnostic) { failures.push('Missing HTTP diagnostic'); return; }
        const snap=observedSnapshot();
        clients.push({name:snap.context.surface+'/client-'+clients.length,context:snap.context,candidates:snap.candidates,shadow:result.menu,diagnostic});
      },undefined,()=>menuTime);
      app.locals.masterRankingShadow={
        ...clientShadow,
        read(scope) {
          menuTime=clientAsOf();
          return clientShadow.read(scope);
        },
      } satisfies MasterRankingShadow;
      const cwd=join(SRC,'../../../travel-buddy-standalone');
      const captureDir=mkdtempSync(join(tmpdir(),'event-menu-client-'));
      const bodyFile=join(captureDir,'bodies.json');
      let bodies:string[];
      try {
        const child=await promisify(execFile)(process.execPath,[
          'node_modules/jest/bin/jest.js','--watchman=false','--runInBand','--forceExit','--runTestsByPath',
          'src/features/eventMenu/__tests__/EventMenu.client.component.test.tsx'],{cwd,timeout:90000,env:{...process.env,
            // Pulse filters to the device calendar day. Keep both future fixture
            // events on that day even when this test runs just before midnight.
            TZ:new Date(clock*1000).getUTCHours()<12?'UTC':'Etc/GMT-12',
            EXPO_PUBLIC_API_BASE_URL:'https://event-menu-fixture.invalid',EVENT_MENU_CLIENT_PORT:new URL(base).port,
            EVENT_MENU_CLIENT_STOP_PAIRS:JSON.stringify([0,1].map(i=>[key(10+i),key(20+i),key(30+i)])),
            EVENT_MENU_FIXTURE_BODIES:bodyFile,EVENT_MENU_CLIENT_TOKEN:scopedViewer,EVENT_MENU_CLIENT_TRIP:TRIP,EVENT_MENU_CLIENT_CLOCK:String(clock)}});
        t.diagnostic(child.stdout+child.stderr);
        bodies=JSON.parse(readFileSync(bodyFile,'utf8'));
      } finally {
        rmSync(captureDir,{recursive:true,force:true});
      }
      assert.deepEqual(failures,[]);
      assert.equal(bodies.length,clients.length);
      const actions=await db.query<{surface:string;kind:string;count:number}>(`SELECT surface,kind,count(*)::int count
        FROM event_menu_legacy_actions a JOIN event_menu_legacy_responses r ON r.id=a.response
        GROUP BY surface,kind ORDER BY surface,kind`);
      for(const surface of ['pulse','trip_planning']) {
        assert.deepEqual(actions.rows.filter(row=>row.surface===surface).map(row=>[row.kind,row.count]),
          [['hide',1],['save',1],['trip_add',1],['visible_impression',1]]);
        const scope=surface==='pulse'?null:TRIP;
        const args=[VIEWER,FIXTURE_SESSION,surface,scope,'Tokyo',[EV,other],JSON.stringify({[EV]:stamp,[other]:stamp}),clientAsOf()];
        const snap=await db.query<{v:{context:{seen_ids:string[];hidden_ids:string[]}}}>(
          'SELECT read_event_menu_shadow($1,$2,$3,$4,$5,$6,$7,$8) v',args);
        assert.equal(snap.rows[0]!.v.context.seen_ids.length,1);
        assert.deepEqual(snap.rows[0]!.v.context.hidden_ids.sort(),[EV,other].sort());
        const hidden=snap.rows[0]!.v as unknown as PublishedSnapshot;
        const menu=rankMasterMenu(hidden.candidates,hidden.context);
        assert.deepEqual(menu.rejections,{PERSONAL_EXCLUSION:2});
        evidenceSnapshots.push({name:surface+'/private-hides',context:hidden.context,candidates:hidden.candidates,shadow:menu});
        const next=await db.query<{v:{items:string[]}}>('SELECT event_menu_legacy_list($1,$2,$3,$4,$5,$6) v',args.slice(0,6));
        assert.deepEqual(next.rows[0]!.v.items,[]);
      }
      for(const surface of ['pulse','trip_planning']) {
        const rows=clients.filter(row=>row.context.surface===surface);
        assert.deepEqual(rows.map(r=>r.context.budget_minor),[1000,950,950,950]);
        assert.deepEqual(rows.map(r=>r.context.personalization_consent),[false,false,true,false]);
        assert.deepEqual(rows.map(r=>r.shadow.result.eligible_count),[2,2,2,2]);
      }
      const clientExport=clients.map((entry,i)=>{
        assert.ok('legacy_bytes_sha256' in entry.diagnostic);
        assert.equal(entry.diagnostic.legacy_bytes_sha256,createHash('sha256').update(bodies[i]!).digest('hex'));
        return {...entry,legacy_body:bodies[i]};
      });
      writeFileSync(process.env.EVENT_MENU_CLIENT_EXPORT,JSON.stringify(clientExport)+'\n');
    }
    if (process.env.EVENT_MENU_ACTION_SNAPSHOTS && clientPhase) writeFileSync(process.env.EVENT_MENU_ACTION_SNAPSHOTS,JSON.stringify(evidenceSnapshots));
    if (process.env.EVENT_MENU_PUBLICATION_EXPORT) writeFileSync(process.env.EVENT_MENU_PUBLICATION_EXPORT,JSON.stringify(exported)+'\n');
  } finally {
    delete app.locals.masterRankingShadow;
    if (oldSecret===undefined) delete process.env.EVENT_MENU_FARE_PRODUCER_SECRET;
    else process.env.EVENT_MENU_FARE_PRODUCER_SECRET=oldSecret;
    await db.close();
  }
});
}

describe("an invitation or share link counts only if somebody who may invite made it", () => {
  // The log answers here, and only to the whole question.
  const log = (rows: Row[], inviter = OTHER) => ({ event_activity_log: (calls: Call[]) => {
    for (const want of [["eq", "event_id", EV], ["eq", "actor_id", inviter], ["eq", "action", "user_invited"], ["ilike", "metadata->>inviteeId", VIEWER]]) assert.ok(calls.some(([m, a]) => m === want[0] && a[0] === want[1] && a[1] === want[2]), want[1]);
    return { data: rows, error: null };
  } });
  const recorded = (by = OTHER) => ({ overrides: log([{ id: "x" }], by) }), unrecorded = (by = OTHER) => ({ overrides: log([], by) });
  const invited = (over: Row = {}) => { const s = world(); Object.assign(s.event_invites![0]!, { inviter_id: OTHER, ...over }); return s; };
  const accept = () => call("POST", `/events/${EV}/invites/${INV}/accept`, "viewer");

  it("an invitation without a record is neither listed nor accepted, whoever it names: the host too", async () => {
    for (const inviter of [OTHER, COHOST, HOST]) {
      const d = install(invited({ inviter_id: inviter }), unrecorded(inviter));
      const list = await call("GET", "/events/invites", "viewer");
      assert.equal(list.status, 200); assert.deepEqual(list.body.invites, []);
      const r = await accept();
      assert.equal(r.status, 404, r.raw); assert.equal(d.seed.event_invites![0]!.status, "pending"); assert.equal(writesTo(d, "event_rsvps").length, 0);
    }
  });

  it("an unreadable record is an error for the list and the acceptance, never a yes and never an empty list", async () => {
    for (const request of [() => call("GET", "/events/invites", "viewer"), accept]) {
      const d = install(invited({ inviter_id: HOST }), { faults: [{ table: "event_activity_log" }] });
      assertRefused(await request(), /event_activity_log/);
      assert.equal(d.seed.event_invites![0]!.status, "pending"); assert.equal(writesTo(d, "event_rsvps").length, 0);
    }
  });

  it("inviting writes the record, and an invitation whose record was not written says so and tells nobody", async () => {
    const invite = () => call("POST", `/events/${EV}/invite`, "host", { userId: OTHER });
    const d = install(world()); const r = await invite();
    assert.equal(r.status, 201, r.raw);
    const [row] = d.seed.event_activity_log!.filter((l) => l.id !== `log-${INV}`);
    assert.deepEqual([row!.event_id, row!.actor_id, row!.metadata], [EV, HOST, { inviteeId: OTHER }]);
    const failing = install(world(), { overrides: { event_activity_log: () => ({ data: null, error: FAIL }) } }); const refused = await invite();
    assert.equal(refused.status, 503, refused.raw);
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(writesTo(failing, "notifications").length, 0);
  });

  it("the invited person's id is stored, recorded and compared as the database writes it, whichever case the caller used", async () => {
    const invite = (userId: string) => call("POST", `/events/${EV}/invite`, "host", { userId });
    const d = install(world()); const r = await invite(OTHER.toUpperCase());
    assert.equal(r.status, 201, r.raw);
    assert.deepEqual(d.seed.event_invites!.filter((i) => i.id !== INV).map((i) => i.invitee_id), [OTHER]);
    assert.deepEqual(d.seed.event_activity_log!.filter((l) => l.id !== `log-${INV}`).map((l) => l.metadata), [{ inviteeId: OTHER }]);
    const own = install(world()); assert.equal((await invite(HOST.toUpperCase())).status, 400, "one's own id, in capitals, is still one's own");
    const blocked = world(); blocked.blocks = [{ blocker_id: OTHER, blocked_id: HOST }]; const b = install(blocked);
    assert.equal((await invite(OTHER.toUpperCase())).status, 403, "a block holds for the same person in capitals");
    for (const x of [own, b]) assert.equal(writesTo(x, "event_invites").length, 0);
  });

  it("a record that holds the id in capitals counts, and one for somebody else does not", async () => {
    // Answers the question as the database would: eq by value, ilike without regard to case.
    const answering = (inviteeId: string) => { const row: Row = { id: "x", event_id: EV, actor_id: OTHER, action: "user_invited", "metadata->>inviteeId": inviteeId };
      return { overrides: { event_activity_log: (calls: Call[]) => ({ error: null, data: calls.every(([m, a]) => m === "eq" ? row[a[0] as string] === a[1]
        : m === "ilike" ? String(row[a[0] as string]).toLowerCase() === String(a[1]).toLowerCase() : true) ? [row] : [] }) } }; };
    for (const [id, listed, accepted] of [[VIEWER.toUpperCase(), 1, 200], [VIEWER, 1, 200], [HOST, 0, 404]] as const) {
      install(invited(), answering(id));
      assert.equal((await call("GET", "/events/invites", "viewer")).body.invites.length, listed);
      assert.equal((await accept()).status, accepted);
    }
  });

  it("host, co-host, and a former co-host count when their invitation was recorded", async () => {
    for (const inviter of [HOST, COHOST, OTHER]) {
      const d = install(invited({ inviter_id: inviter }), recorded(inviter));
      assert.equal((await call("GET", "/events/invites", "viewer")).body.invites.length, 1);
      const r = await accept();
      assert.equal(r.status, 200, r.raw); assert.equal(d.seed.event_invites![0]!.status, "accepted");
    }
  });

  it("an accepted invitation without a record does not open an invite_only event, and an unread record is 503", async () => {
    const closed = (over: Row = {}) => { const s = invited({ status: "accepted", ...over }); Object.assign(ev(s), { visibility: "invite_only" }); s.event_join_requests = []; return s; };
    const rsvp = () => call("POST", `/events/${EV}/rsvp`, "viewer", { status: "going" });
    install(closed(), unrecorded()); assert.equal((await rsvp()).status, 403);
    install(closed({ inviter_id: HOST }), unrecorded(HOST)); assert.equal((await rsvp()).status, 403);
    install(closed({ inviter_id: HOST }), recorded(HOST)); assert.notEqual((await rsvp()).status, 403, "CONTROL: the host's invitation");
    install(closed(), { faults: [{ table: "event_activity_log" }] }); assertRefused(await rsvp(), /event_activity_log/);
  });

  it("a share link shows the event only while its creator may invite", async () => {
    const link = (creator: string) => { const s = world(); s.event_share_links![0]!.creator_id = creator; return install(s); };
    const open = () => call("GET", "/events/share-link/share-token-1234/preview", "viewer");
    const d = link(OTHER); const r = await open();
    assert.equal(r.status, 404); assert.doesNotMatch(r.raw, /Night market/); assert.equal(d.seed.event_share_links![0]!.use_count, 0);
    for (const c of [HOST, COHOST]) { link(c); assert.equal((await open()).status, 200); }
  });
});
