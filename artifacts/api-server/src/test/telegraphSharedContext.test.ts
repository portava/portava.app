/**
 * Telegraph §3 Shared Context Rail — the projection, its ordering, its §3.2
 * refusal, and the route that serves it.
 *
 * Spec (v1 and v1_1; v1_1's shared body is byte-identical to v1):
 *   §3    "show mutually relevant events, plans, Trips and related Portava
 *          objects created or joined by both sides"
 *   §3.1  the four eligibility clauses + "Past shared objects remain available
 *          in the historical view only when still authorized"
 *   §3.2  "A place that one person merely sent in a message is shared content,
 *          not a mutual plan."
 *   §3.3  HAPPENING NOW -> STARTING SOON -> TODAY -> UPCOMING -> ACTIVE TRIP
 *          -> UNRESOLVED / WANT TO DO -> PAST
 *   §3.4  TelegraphSharedContextProjection / SharedContextItem
 *   §2.2  header: "User / Crew name · availability · safe presence"
 *   §11.2 rail behaviour: expanded NOW / compact upcoming / collapsed summary
 *
 * WHAT IS EXERCISED: the real `services/telegraph/sharedContext.ts` and the
 * real `routes/telegraphSharedContext.ts`, mounted in a real express app over
 * an in-memory PostgREST-shaped fake. Nothing here asserts against a mock of
 * the thing under test — the fake is the DATABASE, and every verdict below is
 * produced by the shipped resolver and the shipped route handler.
 *
 * SHOWN RED, twice, both observed before this file was committed:
 *   1. `mv src/services/telegraph/sharedContext.ts` aside — the whole file
 *      fails to import: `# tests 1 / # pass 0 / # fail 1`.
 *   2. Module restored, `admitCandidate`'s `non_canonical_source` branch
 *      deleted — `# pass 32 / # fail 1`, the one failure being
 *      "admitCandidate REFUSES a candidate sourced from the message table".
 *      Branch restored, 33/33.
 *
 * Run: node --import tsx/esm --test src/test/telegraphSharedContext.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import telegraphSharedContextRouter from "../routes/telegraphSharedContext.js";
import { makeFailClosedClient } from "./helpers/failClosedSupabase.js";
import {
  resolveSharedBookings,
  admitCandidate,
  classifyBand,
  compareItems,
  railModeFor,
  collapsedSummary,
  availableActionsFor,
  CANONICAL_MUTUALITY_SOURCES,
  SHARED_CONTEXT_ORDER,
  type SharedContextCandidate,
  type SharedContextItem,
  type TelegraphSharedContextProjection,
} from "../services/telegraph/sharedContext.js";

const ALICE = "aaaaaaaa-0000-4000-8000-000000000001"; // the viewer
const BOB = "bbbbbbbb-0000-4000-8000-000000000002"; // the counterpart
const CAROL = "cccccccc-0000-4000-8000-000000000003"; // an outsider

const THREAD_D = "dddddddd-0000-4000-8000-00000000000d"; // direct, Alice + Bob
const THREAD_T = "dddddddd-0000-4000-8000-00000000000e"; // trip thread, Alice + Bob
const THREAD_N = "dddddddd-0000-4000-8000-00000000000f"; // Alice is NOT a member

const TRIP_ACTIVE = "10000000-0000-4000-8000-000000000001";
const TRIP_PAST = "10000000-0000-4000-8000-000000000002";
const TRIP_SOLO = "10000000-0000-4000-8000-000000000003";
const TRIP_REMOVED = "10000000-0000-4000-8000-000000000004";

const MEETUP_NOW = "20000000-0000-4000-8000-000000000001";
const MEETUP_SOON = "20000000-0000-4000-8000-000000000002";
const MEETUP_TODAY = "20000000-0000-4000-8000-000000000003";
const MEETUP_SOLO = "20000000-0000-4000-8000-000000000004";

const EVENT_UP = "30000000-0000-4000-8000-000000000001";

const PLACE_BOTH = "40000000-0000-4000-8000-000000000001";
const PLACE_ALICE_ONLY = "40000000-0000-4000-8000-000000000002";
/** A place Bob merely POSTED in the thread. §3.2 says it is not a mutual plan. */
const PLACE_ONLY_MENTIONED = "40000000-0000-4000-8000-000000000009";

/**
 * TWO CLOCKS, on purpose.
 *
 * `PIN_MS` is a frozen instant (06:00 UTC, so "+8h" is unambiguously the same
 * UTC day) and is used ONLY where a band is asserted by name — those are pure
 * calls into `classifyBand`, which takes `nowMs` as an argument.
 *
 * The ROUTE takes no clock: it calls `new Date()` like production does. So the
 * fixture is built relative to the REAL now, and the route tests assert
 * ORDER — which is invariant under the one boundary that can move (a "+3h"
 * plan bands TODAY before 21:00 UTC and UPCOMING after, and sorts into the
 * same position either way, because within a band the sooner start wins).
 */
const PIN = "2026-05-10T06:00:00.000Z";
const PIN_MS = Date.parse(PIN);
const pMinutes = (n: number) => new Date(PIN_MS + n * 60_000).toISOString();
const pHours = (n: number) => new Date(PIN_MS + n * 3600_000).toISOString();
const pDays = (n: number) => new Date(PIN_MS + n * 86_400_000).toISOString();

const NOW_MS = Date.now();
const minutes = (n: number) => new Date(NOW_MS + n * 60_000).toISOString();
const hours = (n: number) => new Date(NOW_MS + n * 3600_000).toISOString();
const days = (n: number) => new Date(NOW_MS + n * 86_400_000).toISOString();
/** A `date` column value n days from now, in UTC. */
const dayString = (n: number) => new Date(NOW_MS + n * 86_400_000).toISOString().slice(0, 10);

// ── fixture ──────────────────────────────────────────────────────────────────

interface State {
  /** Inject a read error on this table. */
  errorTable?: string;
  /** open_to_plans_windows_enabled */
  windowsFlag?: boolean;
  /** Bob's availability window rows, verbatim. */
  bobWindows?: any[];
  /** Bob has consented to circle presence sharing. */
  bobPresenceConsent?: boolean;
  /** Rows for `trip_plan_items`, so a new case cannot perturb an old one. */
  planItems?: any[];
}

function fixture(state: State): Record<string, any[]> {
  return {
    feature_flags: [
      { flag: "open_to_plans_windows_enabled", enabled: state.windowsFlag === true },
    ],
    message_threads: [
      { id: THREAD_D, thread_type: "direct", trip_id: null, circle_owner_id: null },
      { id: THREAD_T, thread_type: "trip", trip_id: TRIP_ACTIVE, circle_owner_id: null },
      { id: THREAD_N, thread_type: "direct", trip_id: null, circle_owner_id: null },
    ],
    message_thread_members: [
      { thread_id: THREAD_D, user_id: ALICE, left_at: null },
      { thread_id: THREAD_D, user_id: BOB, left_at: null },
      { thread_id: THREAD_T, user_id: ALICE, left_at: null },
      { thread_id: THREAD_T, user_id: BOB, left_at: null },
      { thread_id: THREAD_N, user_id: BOB, left_at: null },
      { thread_id: THREAD_N, user_id: CAROL, left_at: null },
    ],
    // §3.2's trap: a place Bob posted into the direct thread as a card. No
    // resolver may promote it, and nothing in the rail may name it.
    messages: [
      {
        id: "90000000-0000-4000-8000-000000000001",
        thread_id: THREAD_D,
        sender_id: BOB,
        msg_type: "system",
        subtype: "discovery_card",
        body: JSON.stringify({ sourceType: "place", sourceId: PLACE_ONLY_MENTIONED, title: "Bar Bob mentioned" }),
        created_at: hours(-2),
        deleted_at: null,
      },
    ],
    trip_plan_items: state.planItems ?? [],
    trip_members: [
      { trip_id: TRIP_ACTIVE, user_id: ALICE, status: "accepted", role: "owner" },
      { trip_id: TRIP_ACTIVE, user_id: BOB, status: "accepted", role: "member" },
      { trip_id: TRIP_PAST, user_id: ALICE, status: "accepted", role: "member" },
      { trip_id: TRIP_PAST, user_id: BOB, status: "accepted", role: "owner" },
      { trip_id: TRIP_SOLO, user_id: ALICE, status: "accepted", role: "owner" },
      // §3.1 last bullet: Alice was REMOVED. The trip must not appear at all,
      // not even in PAST.
      { trip_id: TRIP_REMOVED, user_id: ALICE, status: "removed", role: "member" },
      { trip_id: TRIP_REMOVED, user_id: BOB, status: "accepted", role: "owner" },
    ],
    trips: [
      { id: TRIP_ACTIVE, owner_id: ALICE, title: "Da Nang", start_date: dayString(-2), end_date: dayString(10), status: "active", updated_at: days(-1) },
      { id: TRIP_PAST, owner_id: BOB, title: "Hanoi last winter", start_date: dayString(-120), end_date: dayString(-113), status: "completed", updated_at: days(-112) },
      { id: TRIP_SOLO, owner_id: ALICE, title: "Solo trip", start_date: dayString(30), end_date: dayString(40), status: "planning", updated_at: days(-2) },
      { id: TRIP_REMOVED, owner_id: BOB, title: "Trip Alice was removed from", start_date: dayString(-60), end_date: dayString(-56), status: "completed", updated_at: days(-55) },
    ],
    meetup_invites: [
      { meetup_id: MEETUP_NOW, user_id: ALICE, status: "going" },
      { meetup_id: MEETUP_NOW, user_id: BOB, status: "going" },
      { meetup_id: MEETUP_SOON, user_id: ALICE, status: "going" },
      { meetup_id: MEETUP_SOON, user_id: BOB, status: "maybe" },
      { meetup_id: MEETUP_TODAY, user_id: ALICE, status: "pending" },
      { meetup_id: MEETUP_TODAY, user_id: BOB, status: "going" },
      { meetup_id: MEETUP_SOLO, user_id: ALICE, status: "going" },
    ],
    meetups: [
      { id: MEETUP_NOW, creator_id: BOB, title: "Dinner with Bob", starts_at: minutes(-30), ends_at: minutes(60), status: "confirmed", updated_at: hours(-3) },
      { id: MEETUP_SOON, creator_id: ALICE, title: "Coffee", starts_at: minutes(45), ends_at: minutes(105), status: "active", updated_at: hours(-4) },
      // "+3h": TODAY before 21:00 UTC, UPCOMING after. Either way it sorts
      // after the 45-minute coffee and before the event three days out, which
      // is what the route test asserts.
      { id: MEETUP_TODAY, creator_id: BOB, title: "Night market", starts_at: hours(3), ends_at: hours(5), status: "active", updated_at: hours(-5) },
      { id: MEETUP_SOLO, creator_id: ALICE, title: "Alone time", starts_at: hours(20), ends_at: hours(21), status: "draft", updated_at: hours(-6) },
    ],
    event_attendees: [
      { event_id: EVENT_UP, user_id: ALICE },
      { event_id: EVENT_UP, user_id: BOB },
    ],
    events: [
      { id: EVENT_UP, host_id: CAROL, title: "Rooftop set", starts_at: days(3), ends_at: days(3), state: "open", visibility: "public", updated_at: days(-1) },
    ],
    rent_buddy_bookings: [],
    collections: [
      { id: "c-alice", owner_id: ALICE },
      { id: "c-bob", owner_id: BOB },
    ],
    collection_items: [
      { collection_id: "c-alice", entity_type: "place", entity_id: PLACE_BOTH, saved_at: days(-5) },
      { collection_id: "c-bob", entity_type: "place", entity_id: PLACE_BOTH, saved_at: days(-4) },
      { collection_id: "c-alice", entity_type: "place", entity_id: PLACE_ALICE_ONLY, saved_at: days(-3) },
    ],
    availability_windows: state.bobWindows ?? [],
    circle_visibility_settings: state.bobPresenceConsent
      ? [{ user_id: BOB, global_enabled: true, visibility_mode: "status_only", trip_sharing_default: null, event_sharing_default: null, is_paused: false, consent_version: "v1", consented_at: days(-30) }]
      : [],
    circle_context_settings: [],
    blocks: [],
    user_account_states: [],
    circle_presence: [
      {
        user_id: BOB,
        id: "p1",
        context_type: "trip",
        context_id: TRIP_ACTIVE,
        status: "arrived",
        status_label: "At the bar",
        approximate_label: "An Thuong",
        venue_label: "Bar Bien",
        checked_in: true,
        last_seen_at: minutes(-5),
        expires_at: null,
        stale_after_secs: 1800,
        is_stale: false,
        needs_help: true, // must NEVER leave the server
        updated_at: minutes(-5),
      },
    ],
  };
}

function makeClient(state: State) {
  const db = fixture(state);
  const observed: Array<{ table: string; sel: string }> = [];

  function from(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let _limit: number | null = null;

    const rowsNow = () => {
      const rows = (db[table] ?? []).filter((r) => filters.every((f) => f(r)));
      return _limit !== null ? rows.slice(0, _limit) : rows;
    };
    const err = () =>
      state.errorTable === table ? { message: `injected failure on ${table}`, code: "XX000" } : null;

    const target: any = {
      select(sel?: string) {
        observed.push({ table, sel: sel ?? "" });
        return proxy;
      },
      eq(col: string, val: any) { filters.push((r) => r[col] === val); return proxy; },
      neq(col: string, val: any) { filters.push((r) => r[col] !== val); return proxy; },
      in(col: string, vals: any[]) { filters.push((r) => vals.map(String).includes(String(r[col]))); return proxy; },
      is(col: string, val: any) { filters.push((r) => (val === null ? r[col] == null : r[col] === val)); return proxy; },
      limit(n: number) { _limit = n; return proxy; },
      maybeSingle() {
        const e = err();
        return Promise.resolve(e ? { data: null, error: e } : { data: rowsNow()[0] ?? null, error: null });
      },
      single() {
        const e = err();
        return Promise.resolve(e ? { data: null, error: e } : { data: rowsNow()[0] ?? null, error: null });
      },
      then(resolve: (v: any) => void, reject?: (e: any) => void) {
        const e = err();
        return Promise.resolve(
          e ? { data: null, error: e, count: null } : { data: rowsNow(), error: null, count: rowsNow().length },
        ).then(resolve, reject);
      },
    };
    const proxy: any = new Proxy(target, {
      get(t, prop) {
        if (prop in t) return t[prop as string];
        if (prop === "catch" || prop === "finally") return undefined;
        return () => proxy;
      },
    });
    return proxy;
  }

  return {
    _db: db,
    _observed: observed,
    from,
    rpc: async () => ({ data: null, error: { message: "rpc not modelled" } }),
    auth: { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) },
  };
}

// ── HTTP harness ─────────────────────────────────────────────────────────────

let server: ReturnType<typeof createServer>;
let base = "";

function useState(state: State) {
  const c = makeClient(state);
  _setTestClient(c, true);
  return c;
}

async function get(path: string, asUser: string): Promise<{ status: number; body: any }> {
  const r = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${asUser}` } });
  const text = await r.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body };
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use("/api", telegraphSharedContextRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const idsOf = (arr: SharedContextItem[]) => arr.map((i) => i.objectId);

// ── §3.3 banding, pure ───────────────────────────────────────────────────────

describe("§3.3 banding", () => {
  it("classifies each band from the object's own dates", () => {
    assert.equal(classifyBand({ objectType: "MEETUP", startsAt: pMinutes(-30), endsAt: pMinutes(60) }, PIN_MS), "HAPPENING_NOW");
    assert.equal(classifyBand({ objectType: "MEETUP", startsAt: pMinutes(45), endsAt: pMinutes(105) }, PIN_MS), "STARTING_SOON");
    assert.equal(classifyBand({ objectType: "MEETUP", startsAt: pHours(8), endsAt: pHours(10) }, PIN_MS), "TODAY");
    assert.equal(classifyBand({ objectType: "EVENT", startsAt: pDays(3), endsAt: pDays(3) }, PIN_MS), "UPCOMING");
    assert.equal(classifyBand({ objectType: "MEETUP", startsAt: pDays(-2), endsAt: pDays(-2) }, PIN_MS), "PAST");
    assert.equal(classifyBand({ objectType: "WANT_TO_DO", startsAt: null, endsAt: null }, PIN_MS), "UNRESOLVED");
  });

  it("a TRIP spanning now is ACTIVE_TRIP, which §3.3 ranks BELOW a plan starting soon", () => {
    assert.equal(
      classifyBand({ objectType: "TRIP", startsAt: pDays(-2), endsAt: pDays(10) }, PIN_MS),
      "ACTIVE_TRIP",
      "the two-week trip must not outrank the meetup in 45 minutes",
    );
    assert.ok(
      SHARED_CONTEXT_ORDER.indexOf("ACTIVE_TRIP") > SHARED_CONTEXT_ORDER.indexOf("STARTING_SOON"),
    );
  });

  it("§3.3's order is exactly the spec's seven bands in the spec's order", () => {
    assert.deepEqual([...SHARED_CONTEXT_ORDER], [
      "HAPPENING_NOW", "STARTING_SOON", "TODAY", "UPCOMING", "ACTIVE_TRIP", "UNRESOLVED", "PAST",
    ]);
  });

  it("compareItems sorts by band, then by the sooner start", () => {
    const mk = (id: string, band: any, startsAt?: string): SharedContextItem => ({
      objectType: "MEETUP", objectId: id, title: id, relationship: "BOTH_PARTICIPANTS",
      status: "active", availableActions: [], orderBand: band, startsAt,
    });
    const sorted = [mk("c", "UPCOMING", days(1)), mk("a", "HAPPENING_NOW"), mk("b", "UPCOMING", hours(9))]
      .sort(compareItems)
      .map((i) => i.objectId);
    assert.deepEqual(sorted, ["a", "b", "c"]);
  });
});

// ── §3.2 refusal ─────────────────────────────────────────────────────────────

describe("§3.2 — mutuality may never be inferred from chat", () => {
  const base_: SharedContextCandidate = {
    objectType: "PLACE",
    objectId: PLACE_ONLY_MENTIONED,
    title: "Bar Bob mentioned",
    status: "shared",
    relationship: "BOTH_PARTICIPANTS",
    source: "trip_members",
    counterpartIds: [BOB],
    viewerStillAuthorized: true,
  };

  it("`messages` is not a canonical mutuality source", () => {
    assert.ok(!(CANONICAL_MUTUALITY_SOURCES as readonly string[]).includes("messages"));
    assert.deepEqual([...CANONICAL_MUTUALITY_SOURCES], [
      "trip_members", "meetup_invites", "event_attendees", "rent_buddy_bookings", "collection_items",
    ]);
  });

  it("admitCandidate REFUSES a candidate sourced from the message table", () => {
    const r = admitCandidate({ ...base_, source: "messages" as any }, NOW_MS);
    assert.equal(r.admitted, false);
    assert.equal(r.admitted === false && r.refusal, "non_canonical_source");
  });

  it("the projection module never reads the message table", () => {
    const src = readFileSync(new URL("../services/telegraph/sharedContext.ts", import.meta.url), "utf8");
    const fromCalls = [...src.matchAll(/\.from\(\s*"([a-z_]+)"\s*\)/g)].map((m) => m[1]);
    assert.ok(fromCalls.length > 0, "the resolvers must actually read tables");
    assert.ok(!fromCalls.includes("messages"), `§3.2: read of messages found in resolvers: ${fromCalls.join(", ")}`);
    for (const t of fromCalls) {
      assert.ok(
        ["trip_members", "trips", "meetup_invites", "meetups", "event_attendees", "events",
          "rent_buddy_bookings", "collections", "collection_items"].includes(t),
        `unexpected table in the rail resolver: ${t}`,
      );
    }
  });

  it("a booking is shared by its traveler and the person behind its Buddy page, seen from either side", async () => {
    const page = "99999999-0000-4000-8000-000000000001", row = { id: "bk", buddy_id: page, traveler_id: ALICE, city: "Hue", category: "Food", status: "scheduled" };
    const ask = (viewer: string, people: string[], over: object = {}) => resolveSharedBookings(makeFailClosedClient({
      rows: { rent_buddy_profiles: [{ id: page, user_id: BOB }], rent_buddy_bookings: [row] }, ...over }), viewer, people);
    for (const [viewer, other] of [[ALICE, BOB], [BOB, ALICE]] as const) {
      const { candidates, problems } = await ask(viewer, [ALICE, BOB]);
      assert.deepEqual(problems, []);
      assert.deepEqual(candidates.map((c) => [c.objectId, c.counterpartIds, c.viewerStillAuthorized]), [["bk", [other], true]], viewer);
      assert.equal(admitCandidate(candidates[0]!, NOW_MS).admitted, true, viewer);
    }
    assert.deepEqual(await ask(CAROL, [ALICE, BOB, CAROL]), { candidates: [], problems: [] }, "somebody else in the group is not told");
    assert.deepEqual(await ask(ALICE, [ALICE, CAROL]), { candidates: [], problems: [] }, "the Buddy is not in this chat");
    for (const table of ["rent_buddy_profiles", "rent_buddy_bookings"]) {
      const { problems } = await ask(BOB, [ALICE, BOB], { failOn: (c: { table: string }) => c.table === table ? { message: "gone", code: "57P01" } : null });
      assert.deepEqual(problems.map((p) => p.resolver), ["bookings"], table);
    }
  });

  it("refuses an object nobody else in the conversation is on (§3: BOTH sides)", () => {
    const r = admitCandidate({ ...base_, counterpartIds: [] }, NOW_MS);
    assert.equal(r.admitted === false && r.refusal, "no_counterpart");
  });

  it("refuses an object the viewer is no longer authorized on (§3.1 last bullet)", () => {
    const r = admitCandidate({ ...base_, viewerStillAuthorized: false }, NOW_MS);
    assert.equal(r.admitted === false && r.refusal, "viewer_unauthorized");
  });
});

// ── §3.4 availableActions ────────────────────────────────────────────────────

describe("§3.4 availableActions come from §8.1's fourteen", () => {
  it("a happening-now plan offers the coordination actions", () => {
    assert.deepEqual(availableActionsFor("MEETUP", "HAPPENING_NOW"), [
      "MEET_HERE", "SHARE_LOCATION", "CHECK_IN_SAFE", "RETURN_TO_GROUP",
    ]);
  });
  it("a PAST object offers none", () => {
    assert.deepEqual(availableActionsFor("MEETUP", "PAST"), []);
    assert.deepEqual(availableActionsFor("TRIP", "PAST"), []);
  });
});

// ── the route ────────────────────────────────────────────────────────────────

describe("GET /threads/:threadId/shared-context", () => {
  it("a non-member is refused, and told so — not handed an empty rail", async () => {
    useState({});
    const r = await get(`/threads/${THREAD_N}/shared-context`, ALICE);
    assert.equal(r.status, 403);
    assert.equal(r.body.sharedContext, undefined);
  });

  it("an invalid thread id is a 400", async () => {
    useState({});
    const r = await get(`/threads/not-a-uuid/shared-context`, ALICE);
    assert.equal(r.status, 400);
  });

  it("builds §3.4's four arrays from canonical mutual state", async () => {
    useState({});
    const r = await get(`/threads/${THREAD_D}/shared-context`, ALICE);
    assert.equal(r.status, 200);
    const p = r.body.sharedContext as TelegraphSharedContextProjection;

    assert.equal(p.conversationId, THREAD_D);
    assert.ok(typeof p.generatedAt === "string" && !Number.isNaN(Date.parse(p.generatedAt)));

    assert.deepEqual(idsOf(p.now), [MEETUP_NOW], "the dinner that is happening right now");
    assert.deepEqual(
      idsOf(p.upcoming),
      [MEETUP_SOON, MEETUP_TODAY, EVENT_UP, TRIP_ACTIVE],
      "§3.3 order: STARTING SOON, TODAY, UPCOMING, then ACTIVE TRIP",
    );
    assert.deepEqual(idsOf(p.unresolved), [PLACE_BOTH], "both saved it — §3.1 clause 4");
    assert.deepEqual(idsOf(p.past), [TRIP_PAST]);
  });

  it("§3.2: a place merely POSTED in the thread never enters the rail", async () => {
    useState({});
    const r = await get(`/threads/${THREAD_D}/shared-context`, ALICE);
    const p = r.body.sharedContext as TelegraphSharedContextProjection;
    const all = [...p.now, ...p.upcoming, ...p.unresolved, ...p.past];
    assert.ok(
      !all.some((i) => i.objectId === PLACE_ONLY_MENTIONED),
      "the discovery card Bob posted is shared CONTENT, not a mutual plan",
    );
    assert.ok(!all.some((i) => i.title.includes("mentioned")));
  });

  it("§3: an object only the viewer is on is absent (no counterpart)", async () => {
    useState({});
    const r = await get(`/threads/${THREAD_D}/shared-context`, ALICE);
    const p = r.body.sharedContext as TelegraphSharedContextProjection;
    const all = [...p.now, ...p.upcoming, ...p.unresolved, ...p.past].map((i) => i.objectId);
    assert.ok(!all.includes(TRIP_SOLO));
    assert.ok(!all.includes(MEETUP_SOLO));
    assert.ok(!all.includes(PLACE_ALICE_ONLY));
  });

  it("§3.1: a past trip the viewer was REMOVED from is absent even from PAST", async () => {
    useState({});
    const r = await get(`/threads/${THREAD_D}/shared-context`, ALICE);
    const p = r.body.sharedContext as TelegraphSharedContextProjection;
    assert.ok(!idsOf(p.past).includes(TRIP_REMOVED));
    assert.ok(!p.past.some((i) => i.title.includes("removed")));
  });

  it("§3.1: relationship names which side created it", async () => {
    useState({});
    const r = await get(`/threads/${THREAD_D}/shared-context`, ALICE);
    const p = r.body.sharedContext as TelegraphSharedContextProjection;
    const byId = new Map(
      [...p.now, ...p.upcoming, ...p.unresolved, ...p.past].map((i) => [i.objectId, i]),
    );
    assert.equal(byId.get(TRIP_ACTIVE)!.relationship, "CREATED_BY_ME_JOINED_BY_THEM");
    assert.equal(byId.get(MEETUP_NOW)!.relationship, "CREATED_BY_THEM_JOINED_BY_ME");
    assert.equal(byId.get(EVENT_UP)!.relationship, "BOTH_PARTICIPANTS", "host Carol is in neither seat");
    assert.equal(byId.get(PLACE_BOTH)!.relationship, "BOTH_PROMOTED");
  });

  it("carries §3.4's currentVersion from the source object", async () => {
    useState({});
    const r = await get(`/threads/${THREAD_D}/shared-context`, ALICE);
    const p = r.body.sharedContext as TelegraphSharedContextProjection;
    const trip = p.upcoming.find((i) => i.objectId === TRIP_ACTIVE)!;
    assert.equal(trip.currentVersion, days(-1));
  });

  it("§11.2: an active plan puts the rail in EXPANDED_NOW", async () => {
    useState({});
    const r = await get(`/threads/${THREAD_D}/shared-context`, ALICE);
    assert.equal(r.body.railMode, "EXPANDED_NOW");
  });

  it("a failed read reports INCOMPLETE rather than presenting an empty rail as truth", async () => {
    useState({ errorTable: "trip_members" });
    const r = await get(`/threads/${THREAD_D}/shared-context`, ALICE);
    assert.equal(r.status, 200);
    assert.equal(r.body.incomplete, true, "the caller must be able to tell 'unknown' from 'nothing shared'");
    const p = r.body.sharedContext as TelegraphSharedContextProjection;
    assert.ok(!idsOf(p.upcoming).includes(TRIP_ACTIVE), "the trip could not be read");
    assert.ok(idsOf(p.now).includes(MEETUP_NOW), "the resolvers that DID succeed still contribute");
  });

  it("a failed MEMBERSHIP read is a 500, never a silent 403", async () => {
    useState({ errorTable: "message_thread_members" });
    const r = await get(`/threads/${THREAD_D}/shared-context`, ALICE);
    assert.equal(r.status, 500);
  });
});

// ── §11.2 rail modes, pure ───────────────────────────────────────────────────

describe("§11.2 rail behaviour", () => {
  const empty: TelegraphSharedContextProjection = {
    conversationId: THREAD_D, generatedAt: PIN, now: [], upcoming: [], unresolved: [], past: [],
  };
  const item = (id: string, band: any, type: any = "MEETUP"): SharedContextItem => ({
    objectType: type, objectId: id, title: id, relationship: "BOTH_PARTICIPANTS",
    status: "active", availableActions: [], orderBand: band,
  });

  it("no shared context at all → EMPTY", () => {
    assert.equal(railModeFor(empty), "EMPTY");
  });
  it("upcoming only → COMPACT_UPCOMING", () => {
    assert.equal(railModeFor({ ...empty, upcoming: [item("u", "UPCOMING")] }), "COMPACT_UPCOMING");
  });
  it("neither active nor upcoming → COLLAPSED_SUMMARY", () => {
    assert.equal(railModeFor({ ...empty, past: [item("p", "PAST", "TRIP")] }), "COLLAPSED_SUMMARY");
  });
  it("renders §11.2's summary string", () => {
    const p = {
      ...empty,
      unresolved: [item("a", "UNRESOLVED"), item("b", "UNRESOLVED"), item("c", "UNRESOLVED")],
      past: [item("t", "PAST", "TRIP")],
    };
    assert.equal(collapsedSummary(p), "3 shared plans · 1 past trip");
  });
});

// ── §2.2 conversation header ─────────────────────────────────────────────────

describe("GET /threads/:threadId/conversation-header", () => {
  const explicitWindow = {
    id: "w1", user_id: BOB, type: "one_time",
    start_at: hours(-1), end_at: hours(5), trip_id: null,
    open_to_plans: true, intents: ["Food", "Drinks"], group_preference: "small_group",
    max_travel_minutes: 20, visibility: "crew", source: "explicit",
    social_availability: "open", expires_at: hours(5),
    created_at: hours(-1), updated_at: hours(-1),
  };

  it("with the windows flag OFF, availability is reported as not enabled and carries no state", async () => {
    useState({ windowsFlag: false, bobWindows: [explicitWindow] });
    const r = await get(`/threads/${THREAD_T}/conversation-header`, ALICE);
    assert.equal(r.status, 200);
    assert.equal(r.body.availabilityEnabled, false);
    assert.equal(r.body.participants[0].availability.enabled, false);
    assert.equal(r.body.participants[0].availability.state, null);
  });

  it("with the flag ON, Telegraph reads the counterpart's explicit window", async () => {
    useState({ windowsFlag: true, bobWindows: [explicitWindow] });
    const r = await get(`/threads/${THREAD_T}/conversation-header`, ALICE);
    assert.equal(r.status, 200);
    const p = r.body.participants[0];
    assert.equal(p.userId, BOB);
    assert.equal(p.availability.state, "open");
    assert.deepEqual(p.availability.intents, ["Food", "Drinks"]);
    assert.equal(p.availability.expiresAt, hours(5));
  });

  it("§4.3 revocation-on-read: an EXPIRED window never renders as current", async () => {
    useState({
      windowsFlag: true,
      bobWindows: [{ ...explicitWindow, end_at: hours(-2), expires_at: hours(-2) }],
    });
    const r = await get(`/threads/${THREAD_T}/conversation-header`, ALICE);
    assert.equal(r.body.participants[0].availability.state, null);
  });

  it("§7 of Passport, honoured here: an INFERRED window is never shown to a counterpart", async () => {
    useState({
      windowsFlag: true,
      bobWindows: [{ ...explicitWindow, source: "plan_derived", visibility: "public" }],
    });
    const r = await get(`/threads/${THREAD_T}/conversation-header`, ALICE);
    assert.equal(r.body.participants[0].availability.state, null);
  });

  const sharing = (mode: string) => {
    const db = useState({ windowsFlag: false, bobPresenceConsent: true })._db;
    (db.circle_visibility_settings![0] as any).visibility_mode = mode;
    return db.circle_presence![0]! as any;
  };

  it("safe presence appears only with consent, and NEVER carries needs_help", async () => {
    sharing("venue_checkin");
    const r = await get(`/threads/${THREAD_T}/conversation-header`, ALICE);
    assert.equal(r.status, 200);
    const p = r.body.participants[0];
    assert.equal(p.safePresence.label, "At the bar");
    assert.equal(p.safePresence.venue, "Bar Bien");
    assert.equal(p.safePresence.checkedIn, true);
    assert.equal(p.safePresence.expiresAt, new Date(Date.parse(minutes(-5)) + 86_400_000).toISOString());
    assert.equal(JSON.stringify(r.body).includes("needs_help"), false);
    assert.equal(JSON.stringify(r.body).includes("needsHelp"), false);
  });

  // What the settings screen says: "Status only … no location", "Approximate area … label you set", "Venue check-in … when you actively check in".
  for (const [mode, over, shown, hidden] of [
    ["status_only", {}, { label: "At the bar", venue: null, checkedIn: false }, /Bar Bien|An Thuong/],
    ["status_only", { status_label: null }, { label: null, venue: null, checkedIn: false }, /Bar Bien|An Thuong/],
    ["approximate_area", { status_label: null }, { label: "An Thuong", venue: null, checkedIn: false }, /Bar Bien/],
    ["venue_checkin", { checked_in: false }, { label: "At the bar", venue: null, checkedIn: false }, /Bar Bien|An Thuong/],
  ] as const) it(`the header shows what the person chose to share, as the circle's own list does: ${mode} ${JSON.stringify(over)}`, async () => {
    Object.assign(sharing(mode), over);
    const r = await get(`/threads/${THREAD_T}/conversation-header`, ALICE);
    assert.equal(r.status, 200);
    const { label, venue, checkedIn } = r.body.participants[0].safePresence;
    assert.deepEqual({ label, venue, checkedIn }, shown);
    assert.doesNotMatch(JSON.stringify(r.body), hidden);
  });

  it("an old place is old here too, also beside a call for help", async () => {
    Object.assign(sharing("venue_checkin"), { status: "needs_help", is_stale: false, stale_after_secs: 1800, expires_at: null, last_seen_at: minutes(-20 * 60), updated_at: minutes(-1) });
    const old = await get(`/threads/${THREAD_T}/conversation-header`, ALICE);
    assert.deepEqual([old.status, old.body.participants[0].safePresence.stale], [200, true]);
    Object.assign(sharing("venue_checkin"), { status: "needs_help", is_stale: false, stale_after_secs: 1800, expires_at: null, last_seen_at: minutes(-5), updated_at: minutes(-1) });
    const fresh = await get(`/threads/${THREAD_T}/conversation-header`, ALICE);
    assert.deepEqual([fresh.status, fresh.body.participants[0].safePresence.stale], [200, false]);
  });

  it("the place beside a call for help leaves the header a day after it was shared", async () => {
    const row = Object.assign(sharing("venue_checkin"), { status: "needs_help", expires_at: null, last_seen_at: minutes(-60), updated_at: minutes(-1) });
    const place = async () => { const r = await get(`/threads/${THREAD_T}/conversation-header`, ALICE); assert.equal(r.status, 200); return JSON.stringify(r.body).match(/Bar Bien|At the bar|An Thuong/g); };
    assert.deepEqual(await place(), ["At the bar", "Bar Bien"]);
    row.last_seen_at = days(-2);
    assert.equal(await place(), null);
  });

  it("a legacy status older than a day leaves no place in a header even after an unrelated update", async () => {
    const row = sharing("venue_checkin");
    row.last_seen_at = days(-2);
    row.updated_at = minutes(-1);
    const r = await get(`/threads/${THREAD_T}/conversation-header`, ALICE);
    assert.equal(r.status, 200);
    assert.equal(r.body.participants[0].safePresence, null);
    assert.equal(JSON.stringify(r.body).includes("Bar Bien"), false);
  });

  it("somebody who is paused has stopped sharing: no presence, no place", async () => {
    sharing("venue_checkin").status = "paused";
    const r = await get(`/threads/${THREAD_T}/conversation-header`, ALICE);
    assert.equal(r.status, 200);
    assert.equal(r.body.participants[0].safePresence, null);
    assert.equal(JSON.stringify(r.body).includes("Bar Bien"), false);
  });

  it("without consent there is no presence, and availability is still answered", async () => {
    useState({ windowsFlag: false, bobPresenceConsent: false });
    const r = await get(`/threads/${THREAD_T}/conversation-header`, ALICE);
    assert.equal(r.body.participants[0].safePresence, null);
  });

  it("a direct thread has no canonical context, so it exposes no presence at all", async () => {
    useState({ windowsFlag: false, bobPresenceConsent: true });
    const r = await get(`/threads/${THREAD_D}/conversation-header`, ALICE);
    assert.equal(r.body.participants[0].safePresence, null);
  });
});

// ── §20 Trips — today / next context in the crew thread ──────────────────────
//
// census-telegraph T262: "Two of five. Crew threads are real and auto-synced …
// and membership authorizes … **No shared Trip card, no today/next context, no
// Trip Kernel commands.**" §13.1 corrected the first of those three — TRIP is
// shareable now (T37) — leaving today/next context and the Trip Kernel
// commands. This is the today/next half.
//
// Two properties are pinned beyond "it returns rows":
//   - the endpoint re-verifies ACCEPTED TRIP membership rather than trusting
//     the thread roster. T319 records that the trip-membership write and the
//     thread-membership write are not one transaction, so a removed member can
//     still be on the thread until a sync runs — and this read must not hand
//     them the trip's plan in that window;
//   - it returns NO COORDINATES, ever, whatever the item carries.

function planItem(id: string, over: Record<string, any> = {}) {
  return {
    id,
    trip_id: TRIP_ACTIVE,
    creator_id: ALICE,
    title: "Something",
    category: "activity",
    status: "confirmed",
    day_date: dayString(0),
    starts_at: null,
    ends_at: null,
    location_name: "An Thuong",
    city: "Da Nang",
    lat: 16.04,
    lng: 108.24,
    location_is_private: false,
    removed_at: null,
    sort_order: 0,
    ...over,
  };
}

describe("GET /threads/:id/trip-context — §20's today/next for a crew thread", () => {
  it("answers today's items and the next one after them", async () => {
    useState({
      planItems: [
        planItem("p-today-1", { title: "Beach", starts_at: hours(2) }),
        planItem("p-today-2", { title: "Dinner", starts_at: hours(6) }),
        planItem("p-next", { title: "Hoi An day trip", day_date: dayString(2), starts_at: days(2) }),
        planItem("p-past", { title: "Airport pickup", day_date: dayString(-3), starts_at: days(-3) }),
        planItem("p-removed", { title: "Cancelled tour", day_date: dayString(0), removed_at: hours(-1) }),
      ],
    });
    const r = await get(`/threads/${THREAD_T}/trip-context`, ALICE);
    assert.equal(r.status, 200);
    assert.equal(r.body.applicable, true);
    assert.equal(r.body.tripId, TRIP_ACTIVE);
    assert.deepEqual(r.body.today.map((i: any) => i.id), ["p-today-1", "p-today-2"]);
    assert.equal(r.body.next?.id, "p-next");
    assert.equal(
      r.body.today.some((i: any) => i.id === "p-removed"),
      false,
      "a removed plan item reached the conversation",
    );
  });

  it("returns NO coordinates, whatever the item carries", async () => {
    useState({ planItems: [planItem("p-today-1", { lat: 16.04, lng: 108.24, location_is_private: false })] });
    const r = await get(`/threads/${THREAD_T}/trip-context`, ALICE);
    const serialized = JSON.stringify(r.body);
    assert.equal(serialized.includes("16.04"), false, "a latitude left the API");
    assert.equal(serialized.includes("108.24"), false, "a longitude left the API");
    assert.equal("lat" in r.body.today[0], false);
    assert.equal("lng" in r.body.today[0], false);
  });

  /**
   * The test above proves nothing LEAVES the API. This one proves the stronger
   * claim the route states about itself — that coordinates are never SELECTED,
   * so there is no branch that could stop stripping them.
   *
   * It is here because the mutation that added `lat` / `lng` to
   * `TRIP_CONTEXT_COLUMNS` alone passed the whole suite: the projection is what
   * the response test pins, and a select list that pulls coordinates into
   * process memory is invisible to it. That is a real difference — a later
   * `...r` spread in `toContextItem` would then leak without any change to the
   * select — so the guarantee is asserted where it is actually made.
   */
  it("the select list itself names no coordinate column — §20 / census T423", () => {
    const src = readFileSync(new URL("../routes/telegraphSharedContext.ts", import.meta.url), "utf8");
    const m = src.match(/const TRIP_CONTEXT_COLUMNS\s*=\s*([\s\S]*?);/);
    assert.ok(m, "TRIP_CONTEXT_COLUMNS is no longer a literal — this test can no longer read it");
    const columns = m![1]
      .replace(/["'`+\n\r]/g, " ")
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);
    assert.ok(columns.includes("title"), "the select list was not parsed");
    // location_is_private is read since census-trips §85 (verifier R1 on 1867c97df): it is the owner-only
    // rule's own input (lead ruling D-65), a boolean, not a coordinate — and it is never serialised (toContextItem).
    for (const banned of ["lat", "lng", "latitude", "longitude"]) {
      assert.equal(
        columns.includes(banned),
        false,
        `trip-context selects ${banned}; the route promises it does not`,
      );
    }
  });

  it("a direct thread is NOT APPLICABLE, and says so rather than answering empty", async () => {
    useState({});
    const r = await get(`/threads/${THREAD_D}/trip-context`, ALICE);
    assert.equal(r.status, 200);
    assert.equal(r.body.applicable, false);
    assert.equal(r.body.tripId, null);
    assert.ok(String(r.body.reason).length > 0);
  });

  it("a thread member who is NOT an accepted trip member is refused — T319's window", async () => {
    // Alice is on THREAD_T's roster in the fixture. Remove her accepted
    // membership of the trip and the plan must stop being readable, without
    // waiting for a roster sync.
    const c = useState({ planItems: [planItem("p-today-1")] });
    const row = c._db.trip_members.find(
      (m: any) => m.trip_id === TRIP_ACTIVE && m.user_id === ALICE,
    );
    row.status = "removed";
    const r = await get(`/threads/${THREAD_T}/trip-context`, ALICE);
    assert.equal(r.status, 403);
  });

  it("a non-member of the thread is refused before anything is read", async () => {
    useState({});
    assert.equal((await get(`/threads/${THREAD_N}/trip-context`, ALICE)).status, 403);
  });

  it("an unreadable trip_plan_items is a 500, never an empty day", async () => {
    useState({ errorTable: "trip_plan_items" });
    assert.equal((await get(`/threads/${THREAD_T}/trip-context`, ALICE)).status, 500);
  });
});

// ── census-telegraph T320 / T411: the rail's offered actions are CURRENT capabilities ─────────
describe("T320 / T411 — a rail item offers actions only while its object is live", () => {
  const candidate = (objectType: string, status: string) => ({
    objectType, objectId: `${objectType}-1`, title: "x", status, relationship: "BOTH_PARTICIPANTS",
    source: objectType === "BOOKING" ? "rent_buddy_bookings" : "event_attendees",
    counterpartIds: ["someone"], viewerStillAuthorized: true,
    startsAt: new Date(Date.now() + 3 * 86400000).toISOString(), endsAt: null,
  });
  const admitted = async (objectType: string, status: string) => {
    const { admitCandidate } = await import("../services/telegraph/sharedContext.js");
    const a = admitCandidate(candidate(objectType, status) as any, Date.now());
    assert.equal(a.admitted, true);
    return (a as any).item.availableActions as string[];
  };
  it("an operational booking offers its actions", async () => {
    assert.ok((await admitted("BOOKING", "confirmed")).length > 0);
  });
  for (const status of ["cancelled", "refunded", "completed", "pending"]) {
    it(`a ${status} booking stays in the rail and offers nothing`, async () => {
      assert.deepEqual(await admitted("BOOKING", status), []);
    });
  }
  it("a cancelled event (its host's view) offers nothing; a live one still does", async () => {
    assert.deepEqual(await admitted("EVENT", "cancelled"), []);
    assert.ok((await admitted("EVENT", "open")).length > 0);
  });
});

// ── census-telegraph T132 / T263: a cancelled meetup is reported as cancelled, never as an RSVP ──
// The rail promotes a change card (§11.2, T132) when an item's status turns critical. The meetup
// resolver used to report the VIEWER's RSVP ("going") whenever the viewer was on the meetup, so a
// meetup called off by its creator kept saying "going": never promoted, and still offering actions.
// And the cancel route (DELETE /meetups/:id) rewrites every PENDING invite to "cancelled", which the
// resolver did not read — so for a pending invitee (either side) the meetup simply left the rail.
describe("T132 / T263 — a cancelled meetup reaches the rail as cancelled", () => {
  const meetupCandidates = async (c: any, viewer = ALICE) => {
    const { resolveSharedMeetups } = await import("../services/telegraph/sharedContext.js");
    const r = await resolveSharedMeetups(c as any, viewer, [ALICE, BOB]);
    assert.deepEqual(r.problems, []);
    return new Map(r.candidates.map((x) => [x.objectId, x]));
  };
  const setMeetup = (c: any, id: string, status: string) => {
    c._db.meetups.find((m: any) => m.id === id).status = status;
  };
  const setInvite = (c: any, id: string, user: string, status: string) => {
    const row = c._db.meetup_invites.find((r: any) => r.meetup_id === id && r.user_id === user);
    if (row) row.status = status;
    else c._db.meetup_invites.push({ meetup_id: id, user_id: user, status });
  };

  it("a live meetup still reports the viewer's own RSVP", async () => {
    const c = makeClient({});
    const byId = await meetupCandidates(c);
    assert.equal(byId.get(MEETUP_NOW)!.status, "going");
    assert.equal(byId.get(MEETUP_TODAY)!.status, "pending");
  });

  it("a meetup the viewer is GOING to, cancelled by its creator, reports cancelled and offers nothing", async () => {
    const c = makeClient({});
    setMeetup(c, MEETUP_NOW, "cancelled");
    const m = (await meetupCandidates(c)).get(MEETUP_NOW)!;
    assert.equal(m.status, "cancelled", "the meetup's cancellation outranks the viewer's RSVP");
    const a = admitCandidate(m, Date.now());
    assert.equal(a.admitted, true);
    assert.deepEqual((a as any).item.availableActions, [], "nothing cancelled offers an action (actionsWhileLive)");
  });

  it("the cancel route's rewrite of the VIEWER's pending invite keeps the meetup in the rail, as cancelled", async () => {
    const c = makeClient({});
    setMeetup(c, MEETUP_TODAY, "cancelled");
    setInvite(c, MEETUP_TODAY, ALICE, "cancelled"); // pending -> cancelled, as routes/meetups.ts does
    const m = (await meetupCandidates(c)).get(MEETUP_TODAY);
    assert.ok(m, "the invitee who saw it pending is told it was called off, not left to find it gone");
    assert.equal(m!.status, "cancelled");
    assert.equal(m!.viewerStillAuthorized, true);
    assert.deepEqual(m!.counterpartIds, [BOB]);
  });

  it("the cancel route's rewrite of the COUNTERPART's pending invite still makes them the counterpart", async () => {
    const c = makeClient({});
    setMeetup(c, MEETUP_SOLO, "cancelled");
    setInvite(c, MEETUP_SOLO, BOB, "cancelled");
    const m = (await meetupCandidates(c)).get(MEETUP_SOLO);
    assert.ok(m);
    assert.deepEqual(m!.counterpartIds, [BOB]);
    assert.equal(m!.status, "cancelled");
  });

  it("a cancelled invite puts nobody on a meetup that is not itself cancelled", async () => {
    const c = makeClient({});
    setInvite(c, MEETUP_SOLO, BOB, "cancelled"); // e.g. cancelled, then reopened by PATCH
    const solo = (await meetupCandidates(c)).get(MEETUP_SOLO);
    assert.ok(!solo || solo.counterpartIds.length === 0, "Bob is not on a live meetup through a cancelled invite");
    setInvite(c, MEETUP_TODAY, ALICE, "cancelled");
    const today = (await meetupCandidates(c)).get(MEETUP_TODAY);
    assert.ok(!today || today.viewerStillAuthorized === false, "nor is the viewer");
  });

  it("a creator's own cancelled invite row never makes their LIVE meetup read as cancelled", async () => {
    const c = makeClient({});
    setInvite(c, MEETUP_SOLO, ALICE, "cancelled"); // Alice created it; her stray invite row was rewritten
    setInvite(c, MEETUP_SOLO, BOB, "going");
    const m = (await meetupCandidates(c)).get(MEETUP_SOLO)!;
    assert.equal(m.viewerStillAuthorized, true, "the creator is on it");
    assert.equal(m.status, "draft", "the meetup's own status, not a false cancellation");
  });

  it("the route serves the cancelled meetup with status cancelled and no actions", async () => {
    const c = useState({});
    setMeetup(c, MEETUP_NOW, "cancelled");
    const r = await get(`/threads/${THREAD_D}/shared-context`, ALICE);
    assert.equal(r.status, 200);
    const p = r.body.sharedContext as TelegraphSharedContextProjection;
    const item = [...p.now, ...p.upcoming, ...p.unresolved, ...p.past].find((i) => i.objectId === MEETUP_NOW);
    assert.ok(item);
    assert.equal(item!.status, "cancelled");
    assert.deepEqual(item!.availableActions, []);
  });
});

describe("what comes next in a crew thread", () => {
  it("orders what comes next by the moments of the plan, and does not lose one whose hour is uncertain", async () => {
    const next = async (timezone: string | null, ...planItems: any[]) => {
      const c = useState({ planItems }); c._db.trips.find((t: any) => t.id === TRIP_ACTIVE).timezone = timezone;
      const r = await get(`/threads/${THREAD_T}/trip-context`, ALICE); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.next;
    };
    const on = `${dayString(2)}T`;
    const show = planItem("p-event", { source_type: "event", source_id: "e1", day_date: dayString(2), starts_at: `${on}12:00:00+00:00` }); // 19:00 in Bangkok
    const dinner = planItem("p-dinner", { source_type: "meetup", day_date: dayString(2), starts_at: `${on}18:00:00+00:00` }); // the hour that somebody wrote
    const first = await next("Asia/Bangkok", show, dinner);
    assert.deepEqual([first?.id, first?.startsAt], ["p-dinner", dinner.starts_at]);
    assert.equal("time" in first || "plan_time" in first, false, "only the plan item itself is sent");
    const today = [{ ...show, day_date: dayString(0), starts_at: `${dayString(0)}T12:00:00+00:00` }, { ...dinner, day_date: dayString(0), starts_at: `${dayString(0)}T18:00:00+00:00` }];
    await next("Asia/Bangkok", ...today); assert.deepEqual((await get(`/threads/${THREAD_T}/trip-context`, ALICE)).body.today.map((i: any) => i.id), ["p-dinner", "p-event"], "and so is today");
    const open = planItem("p-open", { source_type: "something_new", day_date: dayString(-1), starts_at: hours(-10) });
    assert.equal((await next(null, open))?.id, "p-open", "nobody knows whether it has begun");
    assert.equal((await next(null, open, show))?.id, "p-event", "one that is ahead by its shown hour comes first");
    assert.equal(await next(null, { ...open, starts_at: hours(-40), day_date: dayString(-2) }), null, "CONTROL: over on every clock");
  });
});
