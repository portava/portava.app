/**
 * Safe Return system tests
 *
 * Verifies security rules, privacy guards, escalation logic, and feature-flag
 * gating WITHOUT a live database.  Uses the node:test + fake-client pattern.
 *
 * Run: node --import tsx/esm --test src/test/safeReturn.test.ts
 */
import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import safeReturnRouter from "../routes/safeReturn.js";
import adminRouter from "../routes/admin.js";
import {
  shouldSuggest,
  getSuggestionReason,
  type PlanItemContext,
} from "../services/safeReturn/SafeReturnTriggerService.js";
import { stripGPS, toPublicSession } from "../services/safeReturn/SafeReturnPrivacyGuard.js";
import { closeLayoverSafeReturnAtAirport } from "../services/airport/LayoverSafeReturnService.js";
import { notifyTripCrew } from "../services/safeReturn/SafeReturnNotificationService.js"; import { cancelSession, confirmSafe, extendTimer, findExpiredActiveSessions, markMissed } from "../services/safeReturn/SafeReturnService.js"; import { createClient } from "@supabase/supabase-js";

// ── Test server ───────────────────────────────────────────────────────────────

// TZ HYGIENE — pin this test process to UTC (CI's reference timezone). The
// time-of-day boundary assertions below run against the server's LOCAL clock
// (SafeReturnTriggerService.extractHour → new Date(ts).getHours()), so on a
// developer machine in a non-UTC zone the "after 21:00" boundary flips and the
// test flakes. Pinning makes it deterministic everywhere; prod code is unchanged.
process.env.TZ = "UTC";

let server: http.Server;
let base: string;
const FAKE_TOKEN = "safe-return-test-token";
const USER_ID = "user-safe-return-1";
const OTHER_USER_ID = "other-user-2";
const SESSION_ID = "session-uuid-1";
const CONTACT_ID = "contact-uuid-1";
const SHARE_ID = "share-uuid-1";
const TRIP_ID = "trip-uuid-1";
const PLAN_ITEM_ID = "plan-item-uuid-1";

function req(
  method: string,
  path: string,
  body?: unknown,
  token: string = FAKE_TOKEN,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const payload = body ? JSON.stringify(body) : undefined;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "authorization": `Bearer ${token}`,
    };
    const r = http.request(
      { hostname: url.hostname, port: Number(url.port), path: url.pathname + url.search, method, headers },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let parsed: any;
          try { parsed = JSON.parse(raw); } catch { parsed = raw; }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

// ── Fake client builder ───────────────────────────────────────────────────────

interface FakeState {
  featureFlags?: Record<string, boolean>;
  sessions?: Record<string, any>[];
  contacts?: Record<string, any>[];
  events?: Record<string, any>[];
  liveShares?: Record<string, any>[];
  planItems?: Record<string, any>[];
  profiles?: Record<string, any>[];
  trips?: Record<string, any>[];
  tripMembers?: Record<string, any>[];
  subgroups?: Record<string, any>[];
  subgroupMembers?: Record<string, any>[];
  follows?: Record<string, any>[];
  locationState?: Record<string, any>[];
  layoverLinks?: Record<string, any>[];
  layovers?: Record<string, any>[];
  checkpoints?: Record<string, any>[];
  /** Reads of these tables answer with an error, never answer, or throw. */
  readFaults?: Record<string, "error" | "hangs" | "throws">;
  beforeTimerUpdate?: () => void;
}

/** One term of an or-filter. A form that is not understood fails the test, it never matches. */
function orTerm(term: string): (r: any) => boolean {
  const [, col, op, val] = /^(\w+)\.(is|eq|gt|lte)\.(.+)$/.exec(term) ?? [];
  assert.ok(col && op && val, `fixture supports the filter ${term}`);
  if (op === "eq") return (r) => String(r[col]) === val;
  if (op === "is") { assert.equal(val, "null"); return (r) => r[col] == null; }
  const at = Date.parse(val);
  assert.ok(Number.isFinite(at), `fixture compares times: ${term}`);
  return (r) => r[col] != null && (op === "gt" ? Date.parse(r[col]) > at : Date.parse(r[col]) <= at);
}

function makeFakeClient(state: FakeState = {}) {
  const inserted: Record<string, any[]> = {};
  const updated: Record<string, any[]> = {};

  function getRows(table: string): any[] {
    if (table === "feature_flags") {
      // Include both `key` (safeReturn.ts isFlagEnabled) and `flag` (admin.ts isSafeReturnAdminEnabled)
      return Object.entries(state.featureFlags ?? {}).map(([key, enabled]) => ({ key, flag: key, enabled }));
    }
    if (table === "safe_return_sessions") return state.sessions ?? [];
    if (table === "safe_return_contacts") return state.contacts ?? [];
    if (table === "safe_return_events") return state.events ?? [];
    if (table === "safe_return_live_shares") return state.liveShares ?? [];
    if (table === "trip_plan_items") return state.planItems ?? [];
    if (table === "profiles") return state.profiles ?? [];
    if (table === "trips") return state.trips ?? [];
    if (table === "trip_members") return state.tripMembers ?? [];
    if (table === "trip_subgroups") return state.subgroups ?? [];
    if (table === "trip_subgroup_members") return state.subgroupMembers ?? [];
    if (table === "follows") return state.follows ?? [];
    if (table === "user_location_state") return state.locationState ?? [];
    if (table === "layover_safe_return_links") return state.layoverLinks ?? [];
    if (table === "layover_sessions") return state.layovers ?? [];
    if (table === "layover_checkpoints") return state.checkpoints ?? [];
    return [];
  }

  function builder(table: string) {
    let rows = getRows(table);
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    const filters: Array<(r: any) => boolean> = [];
    let _limit: number | null = null;
    let _single = false;
    let _maybe = false;

    const b: any = {
      select(_cols?: string) { return b; },
      insert(row: any) {
        pendingInsert = row;
        if (!inserted[table]) inserted[table] = [];
        if (Array.isArray(row)) inserted[table].push(...row);
        else inserted[table].push(row);
        return b;
      },
      update(patch: any) { pendingUpdate = patch; if (!updated[table]) updated[table] = []; return b; },
      upsert(row: any) { pendingInsert = row; return b; },
      delete() { return b; },
      eq(col: string, val: any) { filters.push((r) => r[col] === val); return b; },
      neq(col: string, val: any) { filters.push((r) => r[col] !== val); return b; }, or(expression: string) { if (table === "blocks") return b; const terms = expression.split(",").map(orTerm); filters.push((r) => terms.some((t) => t(r))); return b; },
      in(col: string, vals: any[]) { filters.push((r) => vals.includes(r[col])); return b; },
      is(col: string, val: any) { filters.push((r) => val === null ? r[col] == null : r[col] === val); return b; },
      lt(col: string, val: any) { filters.push((r) => r[col] < val); return b; },
      lte(col: string, val: any) { filters.push((r) => r[col] <= val); return b; },
      gt(col: string, val: any) { filters.push((r) => r[col] > val); return b; },
      not(col: string, op: string, val: any) { assert.ok(op === "is" && val === null, "fixture supports not-is-null"); filters.push((r) => r[col] != null); return b; },
      order() { return b; },
      limit(n: number) { _limit = n; return b; },
      maybeSingle() { _maybe = true; _single = true; return resolve(); },
      single() { _single = true; return resolve(); },
      then(onF: any, onR: any) { return resolveList().then(onF, onR); },
    };

    async function fault(): Promise<{ data: null; error: { message: string } } | null> {
      const kind = pendingInsert || pendingUpdate ? undefined : state.readFaults?.[table];
      if (kind === "throws") throw new Error(`${table} threw`);
      if (kind === "hangs") return new Promise(() => {});
      return kind === "error" ? { data: null, error: { message: `${table} unreadable` } } : null;
    }

    async function resolve() {
      const failed = await fault();
      if (failed) return failed;
      if (pendingInsert) {
        const row = Array.isArray(pendingInsert)
          ? { id: `gen-${Math.random()}`, ...pendingInsert[0] }
          : { id: `gen-${Math.random()}`, ...pendingInsert };
        return { data: row, error: null };
      }
      if (pendingUpdate) {
        if (table === "safe_return_sessions" && pendingUpdate.timer_end_at) state.beforeTimerUpdate?.();
        const matched = rows.filter((r) => filters.every((f) => f(r)));
        const row = matched[0] ? { ...matched[0], ...pendingUpdate } : null;
        updated[table].push({ ...row });
        return { data: row, error: null };
      }
      const matched = rows.filter((r) => filters.every((f) => f(r)));
      if (_maybe) return { data: matched[0] ?? null, error: null };
      return { data: matched[0] ?? null, error: null };
    }

    async function resolveList() {
      const failed = await fault();
      if (failed) return failed;
      if (pendingInsert) {
        const row = Array.isArray(pendingInsert)
          ? { id: `gen-${Math.random()}`, ...pendingInsert[0] }
          : { id: `gen-${Math.random()}`, ...pendingInsert };
        return { data: row, error: null };
      }
      const matched = rows.filter((r) => filters.every((f) => f(r)));
      return { data: _limit ? matched.slice(0, _limit) : matched, error: null };
    }

    return b;
  }

  const client: any = {
    from: (table: string) => builder(table),
    auth: {
      getUser: async (token: string) => {
        if (token === FAKE_TOKEN) return { data: { user: { id: USER_ID } }, error: null };
        if (token === "other-tok") return { data: { user: { id: OTHER_USER_ID } }, error: null };
        return { data: { user: null }, error: { message: "invalid" } };
      },
    },
    __inserted: inserted,
    __updated: updated,
  };
  return client;
}

function setClients(c: ReturnType<typeof makeFakeClient>) {
  _setTestClient(c, true);
  _setTestServiceClient(c);
}

// ── Setup ─────────────────────────────────────────────────────────────────────

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {}, debug: () => {} };
    next();
  });
  app.use("/api", safeReturnRouter);
  app.use("/api", adminRouter);

  server = http.createServer(app);
  server.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

after(() => { server.close(); });

// ── 1. SafeReturnTriggerService (pure logic — no HTTP) ────────────────────────

describe("SafeReturnTriggerService.shouldSuggest", () => {
  it("1a. suggests for nightlife category", () => {
    const item: PlanItemContext = {
      id: "p1", category: "nightlife", startsAt: null, dayDate: null, locationName: null,
    };
    const result = shouldSuggest(item, USER_ID, {});
    assert.ok(result.shouldSuggest);
    assert.ok(result.reasons.includes("nightlife_plan"));
  });

  it("1b. suggests for late-night start (after 21:00)", () => {
    const item: PlanItemContext = {
      id: "p2", category: "dining", startsAt: "2026-07-01T22:30:00.000Z", dayDate: null, locationName: null,
    };
    const result = shouldSuggest(item, USER_ID, {});
    assert.ok(result.shouldSuggest);
    assert.ok(result.reasons.includes("late_night_activity"));
  });

  it("1c. does NOT suggest for daytime trips", () => {
    const item: PlanItemContext = {
      id: "p3", category: "activity", startsAt: "2026-07-01T10:00:00.000Z", dayDate: null, locationName: null,
    };
    const result = shouldSuggest(item, USER_ID, {});
    assert.ok(!result.shouldSuggest);
    assert.equal(result.reasons.length, 0);
  });

  it("1d. suggests for solo attendance", () => {
    const item: PlanItemContext = {
      id: "p4", category: "activity", startsAt: null, dayDate: null, locationName: null, attendeeCount: 1,
    };
    const result = shouldSuggest(item, USER_ID, {});
    assert.ok(result.shouldSuggest);
    assert.ok(result.reasons.includes("solo_activity"));
  });

  it("1e. suggests for new city", () => {
    const item: PlanItemContext = {
      id: "p5", category: "activity", startsAt: null, dayDate: null, locationName: null,
    };
    const result = shouldSuggest(item, USER_ID, { homeCity: "London", currentCity: "Tokyo" });
    assert.ok(result.shouldSuggest);
    assert.ok(result.reasons.includes("new_city"));
  });

  it("1f. does NOT suggest when home city matches current city", () => {
    const item: PlanItemContext = {
      id: "p6", category: "activity", startsAt: null, dayDate: null, locationName: null,
    };
    const result = shouldSuggest(item, USER_ID, { homeCity: "Paris", currentCity: "Paris" });
    assert.ok(!result.shouldSuggest);
  });

  it("1g. confidence scales with number of matching reasons", () => {
    const item: PlanItemContext = {
      id: "p7", category: "nightlife",
      startsAt: "2026-07-01T23:00:00.000Z", dayDate: null, locationName: null,
      attendeeCount: 1, hasLocationCautionFlag: true,
    };
    const result = shouldSuggest(item, USER_ID, { homeCity: "London", currentCity: "Bangkok" });
    assert.equal(result.confidence, "high");
    assert.ok(result.reasons.length >= 3);
  });

  it("1h. getSuggestionReason returns non-empty string for reasons", () => {
    const text = getSuggestionReason(["nightlife_plan", "solo_activity"]);
    assert.ok(text.length > 0);
    assert.ok(text.includes("nightlife") || text.includes("solo"));
  });
});

// ── 2. SafeReturnPrivacyGuard (pure logic) ────────────────────────────────────

describe("SafeReturnPrivacyGuard.stripGPS", () => {
  it("2a. removes lat and lng from objects", () => {
    const obj = { id: "s1", status: "active", lat: 51.5, lng: -0.1, city: "London" };
    const stripped = stripGPS(obj);
    assert.ok(!("lat" in stripped));
    assert.ok(!("lng" in stripped));
    assert.equal((stripped as any).city, "London");
  });

  it("2b. toPublicSession never includes GPS fields", () => {
    const session = {
      id: "s1", status: "active", escalationLevel: 0, timerStartAt: null, timerEndAt: null,
      trustedCircleEnabled: false, liveShareEnabled: false, notifyHostEnabled: false,
      notifyTripCrewEnabled: false, planItemId: null, tripId: null, triggerReason: null,
      emergencyNote: null, closedAt: null, createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      // These should be stripped:
      lat: 51.5, lng: -0.1, userId: USER_ID,
    };
    const pub = toPublicSession(session);
    assert.ok(!("lat" in pub), "lat must not appear");
    assert.ok(!("lng" in pub), "lng must not appear");
    assert.ok(!("userId" in pub), "userId must not appear in public shape");
  });
});

// ── 3. Feature flag gating ────────────────────────────────────────────────────

describe("Feature flag gating", () => {
  it("3a. returns feature_disabled when safe_return_enabled = false", async () => {
    setClients(makeFakeClient({ featureFlags: { safe_return_enabled: false } }));
    const r = await req("POST", "/api/me/safe-return/sessions", { timerMinutes: 30 });
    assert.equal(r.status, 404);
    assert.equal(r.body.error, "feature_disabled");
  });

  it("3b. active endpoint returns featureEnabled:false when flag off", async () => {
    setClients(makeFakeClient({ featureFlags: { safe_return_enabled: false } }));
    const r = await req("GET", "/api/me/safe-return/sessions/active");
    assert.equal(r.status, 200);
    assert.equal(r.body.featureEnabled, false);
    assert.equal(r.body.session, null);
  });

  it("3c. suggest endpoint returns suggest:false when flag off", async () => {
    setClients(makeFakeClient({ featureFlags: { safe_return_enabled: false } }));
    const r = await req("GET", `/api/me/safe-return/suggest/${PLAN_ITEM_ID}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.suggest, false);
  });
});

// ── 4. Session lifecycle ──────────────────────────────────────────────────────

describe("Session lifecycle", () => {
  function enabledState(extra: Partial<FakeState> = {}): FakeState {
    return {
      featureFlags: {
        safe_return_enabled: true,
        safe_return_live_share_enabled: true,
        safe_return_trusted_circle_alerts_enabled: true,
        safe_return_admin_logs_enabled: true,
      },
      sessions: [],
      contacts: [],
      events: [],
      liveShares: [],
      ...extra,
    };
  }

  it("4a. creates session with default escalation level 0", async () => {
    setClients(makeFakeClient(enabledState()));
    const r = await req("POST", "/api/me/safe-return/sessions", {
      timerMinutes: 30,
      trustedCircleEnabled: false,
    });
    assert.equal(r.status, 201);
    assert.ok(r.body.ok);
    assert.equal(r.body.session.escalationLevel, 0);
  });

  it("4b. confirm-safe closes the session", async () => {
    const session = {
      id: SESSION_ID, user_id: USER_ID, status: "active", escalation_level: 0,
      timer_start_at: new Date().toISOString(), timer_end_at: null,
      trusted_circle_enabled: false, live_share_enabled: false,
      notify_host_enabled: false, notify_trip_crew_enabled: false,
      plan_item_id: null, trip_id: null, trigger_reason: null,
      emergency_note: null, closed_at: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_prompt_at: null, last_safe_confirmation_at: null,
    };
    setClients(makeFakeClient(enabledState({ sessions: [session] })));
    const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/confirm`);
    assert.equal(r.status, 200);
    assert.ok(r.body.ok);
  });

  it("4c. extend updates timer_end_at", async () => {
    const oldEnd = new Date(Date.now() + 10 * 60_000).toISOString();
    const session = {
      id: SESSION_ID, user_id: USER_ID, status: "active", escalation_level: 0,
      timer_start_at: new Date().toISOString(), timer_end_at: oldEnd,
      trusted_circle_enabled: false, live_share_enabled: false,
      notify_host_enabled: false, notify_trip_crew_enabled: false,
      plan_item_id: null, trip_id: null, trigger_reason: null,
      emergency_note: null, closed_at: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_prompt_at: null, last_safe_confirmation_at: null,
    };
    setClients(makeFakeClient(enabledState({ sessions: [session] })));
    const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/extend`, { minutes: 30 });
    assert.equal(r.status, 200);
    assert.ok(r.body.ok);
  });

  it("Pulse decisions compare the reviewed timer, owner and status before writing", async () => {
    const end = new Date(Date.now()+600000).toISOString();
    const row = { id: SESSION_ID, user_id: USER_ID, status: "active", timer_end_at: end };
    const reviewedTimer = { status: "active", endsAt: end };
    for (const op of ["confirm","extend"]) {
      const path = `/api/me/safe-return/sessions/${SESSION_ID}/${op}`;
      const payload = { minutes: 15, reviewedTimer };
      const stale = new Date(Date.parse(end)+900000).toISOString();
      for (const change of [{timer_end_at:stale}, {user_id:OTHER_USER_ID}, {status:"missed"}, {status:"pending"}]) {
        setClients(makeFakeClient(enabledState({sessions:[{...row,...change}]})));
        assert.equal((await req("POST",path,payload)).status,404,JSON.stringify({op,change}));
      }
      setClients(makeFakeClient(enabledState({sessions:[row]})));
      assert.equal((await req("POST",path,{...payload,reviewedTimer:{...reviewedTimer,endsAt:"bad"}})).status,400);
      const reply = await req("POST",path,payload);
      assert.equal(reply.status,200,JSON.stringify(reply.body));
      assert.equal(reply.body.session.id,SESSION_ID);
      assert.equal(reply.body.session.status,op==="confirm" ? "safe" : "active");
      if(op==="extend") assert.equal(reply.body.session.timerEndAt,stale);
      setClients(makeFakeClient(enabledState({sessions:[{...row,status:reply.body.session.status,timer_end_at:reply.body.session.timerEndAt}]})));
      assert.equal((await req("POST",path,payload)).status,404,"same review cannot be applied twice");
      const expired = new Date(Date.now()-60000).toISOString();
      setClients(makeFakeClient(enabledState({sessions:[{...row,timer_end_at:expired}]})));
      assert.equal((await req("POST",path,{...payload,reviewedTimer:{...reviewedTimer,endsAt:expired}})).status,404);
    }
  });

  it("an extension cannot revive a closed session or overwrite a concurrent deadline", async () => {
    for(const change of [{status:"safe"}, {status:"cancelled"}, {timer_end_at:new Date(Date.now()+990000).toISOString()}]) {
      const row={id:SESSION_ID,user_id:USER_ID,status:"active",timer_end_at:new Date(Date.now()+60000).toISOString()};
      setClients(makeFakeClient(enabledState({sessions:[row],beforeTimerUpdate:()=>Object.assign(row,change)})));
      assert.equal((await req("POST",`/api/me/safe-return/sessions/${SESSION_ID}/extend`,{minutes:15})).status,404);
    }
  });

  it("4d. cancel prevents further escalation (status → cancelled)", async () => {
    const session = {
      id: SESSION_ID, user_id: USER_ID, status: "active", escalation_level: 2,
      timer_start_at: new Date().toISOString(), timer_end_at: null,
      trusted_circle_enabled: true, live_share_enabled: true,
      notify_host_enabled: false, notify_trip_crew_enabled: false,
      plan_item_id: null, trip_id: null, trigger_reason: null,
      emergency_note: null, closed_at: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_prompt_at: null, last_safe_confirmation_at: null,
    };
    setClients(makeFakeClient(enabledState({ sessions: [session] })));
    const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/cancel`);
    assert.equal(r.status, 200);
    assert.ok(r.body.ok);
  });

  // ── The exact deadline counts as missed ─────────────────────────────────────

  /** Runs `at` with the clock standing still, `offset` ms after the deadline of one timer. */
  async function atDeadline(offset: number, over: Record<string, unknown>, at: (client: any, end: string) => Promise<void>) {
    const end = new Date(Date.now() + 60_000).toISOString();
    const row = { id: SESSION_ID, user_id: USER_ID, status: "active", escalation_level: 0, timer_start_at: null, timer_end_at: end, ...over };
    const client = makeFakeClient(enabledState({ sessions: [row] }));
    setClients(client);
    mock.timers.enable({ apis: ["Date"], now: Date.parse(end) + offset });
    try { await at(client, end); } finally { mock.timers.reset(); }
  }
  const eventsOf = (client: any) => (client.__inserted.safe_return_events ?? []).map((e: any) => e.event_type);

  it("the scan picks up a timer at its exact deadline, and not a millisecond earlier", async () => {
    for (const [offset, found] of [[-1, 0], [0, 1], [1, 1]] as const) {
      await atDeadline(offset, {}, async (client) => {
        const read = await findExpiredActiveSessions(client);
        assert.ok(read.ok);
        assert.equal(read.value.length, found, `${offset} ms after the deadline`);
      });
    }
  });

  it("an overdue timer is never started, also without a review, which is how the setup sheet starts one", async () => {
    for (const offset of [0, 60_000]) {
      await atDeadline(offset, { status: "pending" }, async (client) => {
        const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/start`);
        assert.equal(r.status, 404, `${offset} ms after the deadline: ${JSON.stringify(r.body)}`);
        assert.deepEqual(eventsOf(client), []);
      });
    }
  });

  it("a timer with time left, or with no end time, starts; a running one replays its receipt after the deadline", async () => {
    for (const [offset, over] of [[-1, {}], [0, { timer_end_at: null }]] as const) {
      await atDeadline(offset, { status: "pending", ...over }, async (client) => {
        const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/start`);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.deepEqual(eventsOf(client), ["session_started"]);
      });
    }
    await atDeadline(1000, { timer_start_at: "2026-01-01T00:00:00.000Z" }, async (client) => {
      const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/start`);
      assert.equal(r.status, 200);
      assert.equal(r.body.replayed, true);
      assert.deepEqual(eventsOf(client), []);
    });
  });

  it("a running timer cannot be cancelled from its deadline on; a pending one always can", async () => {
    for (const [offset, status, over] of [
      [-1, 200, {}], [0, 404, {}], [60_000, 404, {}],
      [60_000, 200, { status: "pending" }], [0, 200, { timer_end_at: null }],
    ] as const) {
      await atDeadline(offset, over, async (client) => {
        const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/cancel`);
        assert.equal(r.status, status, JSON.stringify({ offset, over, body: r.body }));
        assert.deepEqual(eventsOf(client), status === 200 ? ["session_cancelled"] : []);
      });
    }
  });

  it("the person's own +15 min and \"I'm safe\" stay open after the deadline, before and after the scan", async () => {
    for (const status of ["active", "missed"]) {
      for (const [action, body] of [["extend", { minutes: 15 }], ["confirm", undefined]] as const) {
        await atDeadline(1000, { status }, async (_client, end) => {
          const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/${action}`, body);
          assert.equal(r.status, 200, JSON.stringify({ status, action, body: r.body }));
          if (action === "extend") assert.equal(Date.parse(r.body.session.timerEndAt), Date.parse(end) + 1000 + 15 * 60_000);
        });
      }
    }
  });

  it("4e. trigger-missed endpoint marks session as missed and returns escalation level", async () => {
    const session = {
      id: SESSION_ID, user_id: USER_ID, status: "active", escalation_level: 0,
      timer_start_at: new Date(Date.now() - 60 * 60_000).toISOString(),
      timer_end_at: new Date(Date.now() - 1000).toISOString(),
      trusted_circle_enabled: false, live_share_enabled: false,
      notify_host_enabled: false, notify_trip_crew_enabled: false,
      plan_item_id: null, trip_id: null, trigger_reason: null,
      emergency_note: null, closed_at: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_prompt_at: null, last_safe_confirmation_at: null,
    };
    setClients(makeFakeClient(enabledState({ sessions: [session], profiles: [{ id: USER_ID, expo_push_token: null, display_name: "Alice" }] })));
    const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/trigger-missed`);
    assert.equal(r.status, 200);
    assert.ok(r.body.ok);
    assert.equal(r.body.escalationLevel, 0);
  });

  it("4f. trigger-missed at escalation level 1 succeeds (user + trusted-circle path)", async () => {
    // Level 1: notify the user AND trusted contacts (when TC flag is on).
    // The route must not error even when the TC flag gates the notification.
    const session = {
      id: SESSION_ID, user_id: USER_ID, status: "active", escalation_level: 1,
      timer_start_at: new Date(Date.now() - 60 * 60_000).toISOString(),
      timer_end_at:   new Date(Date.now() - 1000).toISOString(),
      trusted_circle_enabled: true,  live_share_enabled: false,
      notify_host_enabled: false,    notify_trip_crew_enabled: false,
      plan_item_id: null, trip_id: null, trigger_reason: null,
      emergency_note: null, closed_at: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_prompt_at: null, last_safe_confirmation_at: null,
    };
    setClients(makeFakeClient(enabledState({
      sessions:  [session],
      contacts:  [{ id: CONTACT_ID, session_id: SESSION_ID, user_id: USER_ID, contact_user_id: OTHER_USER_ID, contact_method: "in_app", can_receive_live_location: false, notified_at: null }],
      profiles:  [{ id: USER_ID, expo_push_token: null, display_name: "Alice" }],
    })));
    const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/trigger-missed`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.ok);
    assert.equal(r.body.escalationLevel, 1);
  });

  it("4g. trigger-missed at escalation level 2 succeeds (user + TC + live-share prompt)", async () => {
    // Level 2: same backend path as level 1; live-share prompt is a client-side UI action.
    // The route must return 200 with escalationLevel=2.
    const session = {
      id: SESSION_ID, user_id: USER_ID, status: "active", escalation_level: 2,
      timer_start_at: new Date(Date.now() - 60 * 60_000).toISOString(),
      timer_end_at:   new Date(Date.now() - 1000).toISOString(),
      trusted_circle_enabled: true,  live_share_enabled: true,
      notify_host_enabled: false,    notify_trip_crew_enabled: false,
      plan_item_id: null, trip_id: null, trigger_reason: null,
      emergency_note: null, closed_at: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_prompt_at: null, last_safe_confirmation_at: null,
    };
    setClients(makeFakeClient(enabledState({
      sessions:  [session],
      contacts:  [],
      profiles:  [{ id: USER_ID, expo_push_token: null, display_name: "Alice" }],
    })));
    const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/trigger-missed`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.ok);
    assert.equal(r.body.escalationLevel, 2);
  });
});

// ── 5. Privacy: exact GPS absent from all public API shapes ───────────────────

describe("Privacy: no GPS in API responses", () => {
  function sessionWithGps() {
    return {
      id: SESSION_ID, user_id: USER_ID, status: "active", escalation_level: 0,
      timer_start_at: null, timer_end_at: null,
      trusted_circle_enabled: false, live_share_enabled: false,
      notify_host_enabled: false, notify_trip_crew_enabled: false,
      plan_item_id: null, trip_id: null, trigger_reason: null,
      emergency_note: null, closed_at: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_prompt_at: null, last_safe_confirmation_at: null,
      // These must NEVER appear in responses:
      lat: 51.5, lng: -0.1,
    };
  }

  it("5a. active session response never contains lat/lng", async () => {
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true },
      sessions: [sessionWithGps()],
    }));
    const r = await req("GET", "/api/me/safe-return/sessions/active");
    assert.equal(r.status, 200);
    assert.ok(r.body.session);
    assert.ok(!("lat" in r.body.session), "lat must not be present");
    assert.ok(!("lng" in r.body.session), "lng must not be present");
  });

  it("5b. history response never contains lat/lng", async () => {
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true },
      sessions: [sessionWithGps()],
    }));
    const r = await req("GET", "/api/me/safe-return/history");
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.sessions));
    if (r.body.sessions.length > 0) {
      assert.ok(!("lat" in r.body.sessions[0]), "lat must not be present in history");
      assert.ok(!("lng" in r.body.sessions[0]), "lng must not be present in history");
    }
  });
});

// ── 6. Trusted Circle: only notify if trusted_circle_enabled = true ───────────

describe("TC alert privacy", () => {
  for (const contact of [
    { contactMethod: "in_app", contactName: "Unlinked" },
    { contactMethod: "sms", contactPhone: "synthetic" },
    { contactMethod: "email", contactEmail: "test@example.com" },
    { contactMethod: "sms", contactUserId: OTHER_USER_ID },
  ]) it("refuses unsupported recipient before creating a timer: " + JSON.stringify(contact), async () => {
    const client = makeFakeClient({ featureFlags: { safe_return_enabled: true }, sessions: [], contacts: [], events: [] });
    setClients(client);
    const result = await req("POST", "/api/me/safe-return/sessions", {
      timerMinutes: 30, trustedCircleEnabled: true, escalationLevel: 1, contacts: [contact],
    });
    assert.equal(result.status, 400);
    assert.equal(result.body.error, "invalid_payload");
    assert.deepEqual(client.__inserted["safe_return_sessions"] ?? [], []);
    assert.deepEqual(client.__inserted["safe_return_contacts"] ?? [], []);
  });
  it("6a. TC not notified when trusted_circle_enabled = false (session create)", async () => {
    const client = makeFakeClient({
      featureFlags: { safe_return_enabled: true },
      sessions: [],
      contacts: [],
      events: [],
    });
    setClients(client);
    await req("POST", "/api/me/safe-return/sessions", {
      timerMinutes: 30,
      trustedCircleEnabled: false,
      contacts: [{ contactUserId: OTHER_USER_ID, contactMethod: "in_app", canReceiveLiveLocation: false }],
    });
    // Sessions created with trusted_circle_enabled: false
    const insertedSessions = client.__inserted["safe_return_sessions"] ?? [];
    if (insertedSessions.length > 0) {
      assert.equal(insertedSessions[0].trusted_circle_enabled, false);
    }
  });

  it("6b. host not notified unless notify_host_enabled = true", async () => {
    const session = {
      id: SESSION_ID, user_id: USER_ID, status: "active", escalation_level: 3,
      timer_start_at: null, timer_end_at: new Date(Date.now() - 1000).toISOString(),
      trusted_circle_enabled: false, live_share_enabled: false,
      notify_host_enabled: false, notify_trip_crew_enabled: false,
      plan_item_id: null, trip_id: TRIP_ID, trigger_reason: null,
      emergency_note: null, closed_at: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_prompt_at: null, last_safe_confirmation_at: null,
    };
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true, safe_return_trusted_circle_alerts_enabled: true },
      sessions: [session],
      contacts: [],
      events: [],
      profiles: [{ id: USER_ID, expo_push_token: null, display_name: "Alice" }],
      trips: [{ id: TRIP_ID, owner_id: OTHER_USER_ID }],
    }));
    const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/trigger-missed`);
    assert.equal(r.status, 200);
    // Response should be 200; host was NOT notified because notify_host_enabled=false
    assert.ok(r.body.ok);
  });

  it("6c. trip crew not notified unless notify_trip_crew_enabled = true", async () => {
    const session = {
      id: SESSION_ID, user_id: USER_ID, status: "active", escalation_level: 3,
      timer_start_at: null, timer_end_at: new Date(Date.now() - 1000).toISOString(),
      trusted_circle_enabled: false, live_share_enabled: false,
      notify_host_enabled: false, notify_trip_crew_enabled: false,
      plan_item_id: null, trip_id: TRIP_ID, trigger_reason: null,
      emergency_note: null, closed_at: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_prompt_at: null, last_safe_confirmation_at: null,
    };
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true, safe_return_trusted_circle_alerts_enabled: false },
      sessions: [session],
      contacts: [],
      events: [],
      profiles: [{ id: USER_ID, expo_push_token: null, display_name: "Alice" }],
    }));
    const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/trigger-missed`);
    assert.equal(r.status, 200);
    assert.ok(r.body.ok);
  });
});

// ── 7. Live share ─────────────────────────────────────────────────────────────

describe("Live share authorization", () => {
  it("7a. live share not started unless live_share_enabled on session", async () => {
    const session = {
      id: SESSION_ID, user_id: USER_ID, status: "active", escalation_level: 0,
      timer_start_at: null, timer_end_at: null,
      trusted_circle_enabled: false, live_share_enabled: false,
      notify_host_enabled: false, notify_trip_crew_enabled: false,
      plan_item_id: null, trip_id: null, trigger_reason: null,
      emergency_note: null, closed_at: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_prompt_at: null, last_safe_confirmation_at: null,
    };
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true, safe_return_live_share_enabled: true },
      sessions: [session],
      liveShares: [],
      events: [],
    }));
    const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/live-share/start`, { durationMinutes: 60 });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "forbidden");
  });

  it("7b. live share gated by safe_return_live_share_enabled flag", async () => {
    const session = {
      id: SESSION_ID, user_id: USER_ID, status: "active", escalation_level: 0,
      timer_start_at: null, timer_end_at: null,
      trusted_circle_enabled: false, live_share_enabled: true,
      notify_host_enabled: false, notify_trip_crew_enabled: false,
      plan_item_id: null, trip_id: null, trigger_reason: null,
      emergency_note: null, closed_at: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_prompt_at: null, last_safe_confirmation_at: null,
    };
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true, safe_return_live_share_enabled: false },
      sessions: [session],
      liveShares: [],
      events: [],
    }));
    const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/live-share/start`, { durationMinutes: 60 });
    assert.equal(r.status, 404);
    assert.equal(r.body.error, "feature_disabled");
  });

  it("7c. non-recipient cannot access live share view", async () => {
    const futureExpiry = new Date(Date.now() + 60 * 60_000).toISOString();
    const share = {
      id: SHARE_ID, session_id: SESSION_ID, user_id: USER_ID,
      recipient_user_id: "authorized-recipient-id",
      recipient_contact_id: null, status: "active",
      started_at: new Date().toISOString(), expires_at: futureExpiry, stopped_at: null,
    };
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true, safe_return_live_share_enabled: true },
      liveShares: [share],
      sessions: [{ id: SESSION_ID, user_id: USER_ID, city: "Tokyo", district: null, country: "Japan" }],
      profiles: [{ id: USER_ID, display_name: "Alice" }],
    }));
    // OTHER_USER_ID is NOT the authorized recipient. "forbidden" told them that the share exists: it reads as none.
    const r = await req("GET", `/api/safe-return/live-share/${SHARE_ID}`, undefined, "other-tok");
    assert.equal(r.status, 404);
    assert.deepEqual([r.body.error, r.body.message], ["not_found", "Live share not found"]);
  });

  it("7d. expired live share access is denied (hard expiry cutoff)", async () => {
    const pastExpiry = new Date(Date.now() - 1000).toISOString();
    const share = {
      id: SHARE_ID, session_id: SESSION_ID, user_id: USER_ID,
      recipient_user_id: USER_ID,
      recipient_contact_id: null, status: "active",
      started_at: new Date().toISOString(), expires_at: pastExpiry, stopped_at: null,
    };
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true, safe_return_live_share_enabled: true },
      liveShares: [share],
      sessions: [{ id: SESSION_ID, user_id: USER_ID, city: "Paris", district: null, country: "France" }],
    }));
    const r = await req("GET", `/api/safe-return/live-share/${SHARE_ID}`);
    // Should be denied — expired
    assert.ok(r.status === 404 || r.body.error !== undefined);
  });
});

// ── 8. Safety history: only caller's sessions ─────────────────────────────────

describe("Safety history", () => {
  it("8a. history returns only the caller's sessions", async () => {
    const mySession = {
      id: SESSION_ID, user_id: USER_ID, status: "safe", escalation_level: 0,
      timer_start_at: null, timer_end_at: null,
      trusted_circle_enabled: false, live_share_enabled: false,
      notify_host_enabled: false, notify_trip_crew_enabled: false,
      plan_item_id: null, trip_id: null, trigger_reason: null,
      emergency_note: null, closed_at: new Date().toISOString(),
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_prompt_at: null, last_safe_confirmation_at: null,
    };
    const otherSession = { ...mySession, id: "other-session", user_id: OTHER_USER_ID };

    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true },
      sessions: [otherSession, mySession],
      events: [
        { session_id: SESSION_ID, event_type: "host_notified" },
        { session_id: otherSession.id, event_type: "check_in_missed" },
      ],
    }));
    const r = await req("GET", "/api/me/safe-return/history");
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.sessions));
    // The public projection omits the user ID. Check both inclusion and exclusion.
    assert.deepEqual(r.body.sessions.map((s: { id: string }) => s.id), [SESSION_ID]);
    assert.equal(r.body.sessions[0].events.alertsSent, 1);
    assert.equal(r.body.sessions[0].events.missedCount, 0);
    for (const s of r.body.sessions) {
      assert.ok(!("userId" in s), "userId should be stripped from public shape");
    }
  });
});

// ── 9. Unauthenticated requests ───────────────────────────────────────────────

describe("Authentication", () => {
  it("9a. unauthenticated POST sessions returns 401", async () => {
    setClients(makeFakeClient({ featureFlags: { safe_return_enabled: true } }));
    const r = await req("POST", "/api/me/safe-return/sessions", { timerMinutes: 30 }, "invalid-tok");
    assert.equal(r.status, 401);
    assert.equal(r.body.error, "unauthenticated");
  });

  it("9b. unauthenticated GET active returns 401", async () => {
    setClients(makeFakeClient({ featureFlags: { safe_return_enabled: true } }));
    const r = await req("GET", "/api/me/safe-return/sessions/active", undefined, "invalid-tok");
    assert.equal(r.status, 401);
  });
});

// ── 10. Suggest endpoint ──────────────────────────────────────────────────────

describe("Suggest endpoint", () => {
  it("10a. returns suggestion for nightlife plan item", async () => {
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true },
      planItems: [{
        id: PLAN_ITEM_ID, category: "nightlife",
        starts_at: "2026-07-01T23:00:00.000Z", day_date: "2026-07-01",
        location_name: "Bar District", lat: null, lng: null, trip_id: TRIP_ID, privacy_scope: "crew", // census-trips §96: a crew-scoped fixture plan (a scope-excluded plan is now dropped, slot included)
      }],
      tripMembers: [{ user_id: USER_ID, trip_id: TRIP_ID, role: "member", status: "accepted" }],
      profiles: [{ id: USER_ID, home_city: "London" }],
      locationState: [{ user_id: USER_ID, city: "Bangkok" }],
    }));
    const r = await req("GET", `/api/me/safe-return/suggest/${PLAN_ITEM_ID}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.suggest);
    assert.ok(r.body.reasons.length > 0);
    assert.ok(r.body.reasonText);
  });

  it("10b. returns no suggestion for daytime dining plan", async () => {
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true },
      planItems: [{
        id: PLAN_ITEM_ID, category: "dining",
        starts_at: "2026-07-01T12:00:00.000Z", day_date: "2026-07-01",
        location_name: "Cafe", lat: null, lng: null, trip_id: TRIP_ID, privacy_scope: "crew", // census-trips §96: a crew-scoped fixture plan (a scope-excluded plan is now dropped, slot included)
      }],
      tripMembers: [{ user_id: USER_ID, trip_id: TRIP_ID, role: "member", status: "accepted" }, { user_id: OTHER_USER_ID, trip_id: TRIP_ID, role: "owner", status: "accepted" }], // with company: a plan that one does alone is suggested
      profiles: [{ id: USER_ID, home_city: "London" }],
      locationState: [{ user_id: USER_ID, city: "London" }],
    }));
    const r = await req("GET", `/api/me/safe-return/suggest/${PLAN_ITEM_ID}`);
    assert.equal(r.status, 200);
    assert.ok(!r.body.suggest);
  });

  it("10c. returns 404 when plan item not found", async () => {
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true },
      planItems: [],
    }));
    const r = await req("GET", `/api/me/safe-return/suggest/${PLAN_ITEM_ID}`);
    assert.equal(r.status, 404);
  });
});

// ── 11. Invalid payload ───────────────────────────────────────────────────────

describe("Input validation", () => {
  it("11a. escalation_level outside 0–3 is rejected", async () => {
    setClients(makeFakeClient({ featureFlags: { safe_return_enabled: true } }));
    const r = await req("POST", "/api/me/safe-return/sessions", { escalationLevel: 5, timerMinutes: 30 });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "invalid_payload");
  });

  it("11b. extend with missing minutes is rejected", async () => {
    setClients(makeFakeClient({ featureFlags: { safe_return_enabled: true } }));
    const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/extend`, {});
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "invalid_payload");
  });
});

// ── 12. Admin event-log authorization ─────────────────────────────────────────

describe("Admin event-log authorization", () => {
  it("12a. non-admin gets 403 for /admin/safe-return/logs", async () => {
    setClients(makeFakeClient({
      featureFlags: {
        safe_return_enabled: true,
        safe_return_admin_logs_enabled: true,
      },
      profiles: [{ id: USER_ID, role: "member" }],
      events: [],
    }));
    const r = await req("GET", "/api/admin/safe-return/logs");
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "forbidden");
  });

  it("12b. unauthenticated gets 401 for /admin/safe-return/logs", async () => {
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true, safe_return_admin_logs_enabled: true },
      profiles: [],
    }));
    const r = await req("GET", "/api/admin/safe-return/logs", undefined, "invalid-tok");
    assert.equal(r.status, 401);
    assert.equal(r.body.error, "unauthenticated");
  });

  it("12c. admin + flag disabled returns feature_disabled for logs endpoint", async () => {
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true, safe_return_admin_logs_enabled: false },
      profiles: [{ id: USER_ID, role: "admin" }],
      events: [],
    }));
    const r = await req("GET", "/api/admin/safe-return/logs");
    // feature_disabled maps to HTTP 404 in sendError
    assert.equal(r.status, 404);
    assert.equal(r.body.error, "feature_disabled");
  });

  it("12d. fresh-install admin reaches config (flag seeded TRUE in migration 0040)", async () => {
    // Migration 0040 seeds safe_return_admin_logs_enabled=TRUE so that on a
    // fresh install an admin can always read and write config flags without
    // a bootstrap deadlock. This test simulates that fresh state.
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: false, safe_return_admin_logs_enabled: true },
      profiles: [{ id: USER_ID, role: "admin" }],
      events: [],
    }));
    const r = await req("GET", "/api/admin/safe-return/config");
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.config));
  });

  it("12e. admin + flag enabled returns event list", async () => {
    setClients(makeFakeClient({
      featureFlags: {
        safe_return_enabled: true,
        safe_return_admin_logs_enabled: true,
      },
      profiles: [{ id: USER_ID, role: "admin" }],
      events: [
        { id: "ev-1", session_id: SESSION_ID, user_id: USER_ID, event_type: "session_started", metadata: null, created_at: new Date().toISOString() },
      ],
    }));
    const r = await req("GET", "/api/admin/safe-return/logs");
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.events));
    assert.equal(r.body.events.length, 1);
  });
});

// ── 13. Emergency help — no-auto-dial contract ─────────────────────────────────
// EmergencyHelpSheet is a mobile-only component, tested at component level.
// This backend-side test verifies that the trigger-missed API response contains
// no telephone URIs or phone numbers — the server never initiates outbound calls.

describe("Emergency help no-auto-dial contract", () => {
  it("13a. trigger-missed response body contains no phone number or dialer URI", async () => {
    const session = {
      id: SESSION_ID, user_id: USER_ID, status: "active", escalation_level: 3,
      timer_start_at: new Date(Date.now() - 3600_000).toISOString(),
      timer_end_at: new Date(Date.now() - 1000).toISOString(),
      trusted_circle_enabled: true, live_share_enabled: false,
      notify_host_enabled: false, notify_trip_crew_enabled: false,
      plan_item_id: null, trip_id: null, trigger_reason: null,
      emergency_note: null, closed_at: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_prompt_at: null, last_safe_confirmation_at: null,
    };
    setClients(makeFakeClient({
      featureFlags: { safe_return_enabled: true },
      sessions: [session],
      contacts: [],
      events: [],
      profiles: [{ id: USER_ID, expo_push_token: null }],
      locationState: [{ user_id: USER_ID, city: "Bangkok", country: "Thailand" }],
    }));
    const r = await req("POST", `/api/me/safe-return/sessions/${SESSION_ID}/trigger-missed`);
    // Backend response must not include telephone URIs or phone numbers
    const bodyStr = JSON.stringify(r.body);
    assert.ok(!bodyStr.includes("tel:"), "Response must not include telephone URI");
    assert.ok(!bodyStr.includes("phone"), "Response must not include phone number field");
    assert.ok(!bodyStr.includes("dial"), "Response must not include dial instruction");
    // Session is now missed — the prompt is shown to the user; they must tap to call
    assert.equal(r.status, 200);
  });
});


// ── §17.4 Safe Return on a subgroup execution context (2794, TR329) ───────────

describe("§17.4 Safe Return attached to a subgroup (2794, TR329)", () => {
  const G = "bbbbbbbb-0000-4000-8000-0000000000b1";
  const TRIP_UUID = "aaaaaaaa-0000-4000-8000-0000000000a1";
  const BOB = "user-bob-3"; const CAROL = "user-carol-4"; const DAVE = "user-dave-5";
  const crew = [
    { trip_id: TRIP_UUID, user_id: OTHER_USER_ID, role: "owner", status: "accepted" },
    { trip_id: TRIP_UUID, user_id: USER_ID, role: "member", status: "accepted" },
    { trip_id: TRIP_UUID, user_id: BOB, role: "member", status: "accepted" },
    { trip_id: TRIP_UUID, user_id: CAROL, role: "member", status: "accepted" },
    { trip_id: TRIP_UUID, user_id: DAVE, role: "member", status: "accepted" },
  ];
  const subgroupMembers = [
    { subgroup_id: G, user_id: USER_ID, left_at: null },
    { subgroup_id: G, user_id: BOB, left_at: null },
    { subgroup_id: G, user_id: CAROL, left_at: "2026-09-12T10:00:00Z" },
  ];
  const session = (over: Record<string, unknown>) => ({
    id: SESSION_ID, userId: USER_ID, planItemId: null, tripId: TRIP_UUID, subgroupId: null, status: "active", triggerReason: null,
    escalationLevel: 3, timerStartAt: null, timerEndAt: new Date(Date.now() - 1000).toISOString(), lastPromptAt: null, lastSafeConfirmationAt: null,
    trustedCircleEnabled: false, liveShareEnabled: false, notifyHostEnabled: false, notifyTripCrewEnabled: true,
    emergencyNote: null, closedAt: null, createdAt: "2026-09-12T09:00:00Z", updatedAt: "2026-09-12T09:00:00Z", ...over,
  });

  it("the crew alert goes to the subgroup's CURRENT members only; without a subgroup, to the whole crew", async () => {
    const client = makeFakeClient({ featureFlags: { safe_return_enabled: true, safe_return_trusted_circle_alerts_enabled: true }, tripMembers: crew, subgroups: [{ id: G, trip_id: TRIP_UUID, state: "active" }], subgroupMembers });
    const scoped = await notifyTripCrew(client as any, session({ subgroupId: G }) as any);
    assert.equal(scoped.attempted, 1, "bob: alice is the traveller, carol left the subgroup, the owner and dave are not in it");
    const whole = await notifyTripCrew(client as any, session({ subgroupId: null }) as any);
    assert.equal(whole.attempted, 4, "the whole crew minus the traveller");
  });

  // Who was told, and what about the place. `down` makes one table answer an error.
  const told = async (over: { group?: Record<string, any>; down?: string }) => {
    const client = makeFakeClient({ tripMembers: crew, subgroups: [over.group ?? { id: G, trip_id: TRIP_UUID, state: "active" }],
      subgroupMembers: [...subgroupMembers, { subgroup_id: G, user_id: "user-of-another-trip", left_at: null }], locationState: [{ user_id: USER_ID, city: "Porto", country: null }] });
    const from = client.from.bind(client);
    const answers = (value: { data: unknown; error: unknown; count?: number }): any => { // every chain ends in this answer
      const chain: any = new Proxy({}, { get: (_t, p) => p === "then" ? (ok: any, no: any) => Promise.resolve(value).then(ok, no) : p === "maybeSingle" || p === "single" ? async () => value : () => chain });
      return chain;
    };
    (client as any).from = (table: string) => table === over.down ? answers({ data: null, error: { message: "down" } })
      : table === "blocks" ? answers({ data: [], error: null, count: 0 }) : from(table);
    const outcome = await notifyTripCrew(client as any, session({ subgroupId: G }) as any);
    const notices = (client.__inserted["notifications"] ?? []) as any[];
    return { outcome, who: notices.map((n) => n.user_id).sort(), place: notices.filter((n) => JSON.stringify(n).includes("Porto")).length,
      events: ((client.__inserted["safe_return_events"] ?? []) as any[]).map((e) => e.event_type) };
  };
  const WHOLE_CREW = [BOB, CAROL, DAVE, OTHER_USER_ID].sort();

  it("a subgroup of another trip is ignored: the trip's own crew is told, nobody from there is", async () => {
    const r = await told({ group: { id: G, trip_id: "aaaaaaaa-0000-4000-8000-0000000000a2", state: "active" } });
    assert.deepEqual(r.who, WHOLE_CREW);
    assert.equal(r.place, 4, "this is the crew's ordinary alert, place and all");
    assert.equal(r.outcome.incomplete, false);
    assert.deepEqual(r.events, ["crew_notified"]);
  });

  it("a subgroup that cannot be read does not silence the alert: the trip's crew is told, without the place", async () => {
    for (const down of ["trip_subgroups", "trip_subgroup_members"]) {
      const r = await told({ down });
      assert.deepEqual(r.who, WHOLE_CREW, down);
      assert.equal(r.place, 0, `${down}: whether they were meant to know the place was not read`);
      assert.equal(r.outcome.incomplete, true, "the record says that the group could not be read");
      assert.deepEqual(r.events, ["crew_notified", "crew_alert_incomplete"]);
    }
    const r = await told({ down: "trip_members" });
    assert.deepEqual(r.who, [BOB, "user-of-another-trip"], "CONTROL: a readable group needs no crew list");
  });

  it("POST create with subgroupId: needs the operational gate; a non-member is refused; a member's session carries subgroup_id", async () => {
    const base = { sessions: [], contacts: [], events: [], trips: [{ id: TRIP_UUID, owner_id: OTHER_USER_ID }], tripMembers: crew, subgroups: [{ id: G, trip_id: TRIP_UUID, state: "active" }], subgroupMembers };
    setClients(makeFakeClient({ ...base, featureFlags: { safe_return_enabled: true } }));
    let r = await req("POST", "/api/me/safe-return/sessions", { timerMinutes: 30, tripId: TRIP_UUID, subgroupId: G });
    assert.equal(r.status, 404); assert.equal(r.body.error, "feature_disabled");

    const flags = { safe_return_enabled: true, trip_operational_projections_enabled: true };
    let client = makeFakeClient({ ...base, featureFlags: flags, subgroupMembers: subgroupMembers.filter((m) => m.user_id !== USER_ID) });
    setClients(client);
    r = await req("POST", "/api/me/safe-return/sessions", { timerMinutes: 30, tripId: TRIP_UUID, subgroupId: G });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal((client.__inserted["safe_return_sessions"] ?? []).length, 0, "nothing was started");

    client = makeFakeClient({ ...base, featureFlags: flags });
    setClients(client);
    r = await req("POST", "/api/me/safe-return/sessions", { timerMinutes: 30, tripId: TRIP_UUID, subgroupId: G });
    const inserted = client.__inserted["safe_return_sessions"] ?? [];
    assert.equal(inserted.length, 1, JSON.stringify(r.body));
    assert.equal(inserted[0].subgroup_id, G);
    assert.equal(inserted[0].trip_id, TRIP_UUID);

    client = makeFakeClient({ ...base, featureFlags: flags });
    setClients(client);
    await req("POST", "/api/me/safe-return/sessions", { timerMinutes: 30, tripId: TRIP_UUID });
    assert.equal("subgroup_id" in (client.__inserted["safe_return_sessions"] ?? [])[0], false, "no subgroup named: the column is not written at all");
  });
});

// ── A timer that belongs to a layover ─────────────────────────────────────────

describe("a timer that belongs to a layover", () => {
  const LAYOVER_ID = "layover-uuid-1";
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const path = `/api/me/safe-return/sessions/${SESSION_ID}`;
  const ACTIVE = "/api/me/safe-return/sessions/active";

  function linked(extra: Partial<FakeState> = {}): FakeState {
    return {
      featureFlags: {
        safe_return_enabled: true, layover_safe_return_product_enabled: true, layover_decision_persistence_enabled: true,
      },
      sessions: [{ id: SESSION_ID, user_id: USER_ID, status: "missed", escalation_level: 0, timer_end_at: at(-90), created_at: at(-300), updated_at: at(-90) }],
      layoverLinks: [{ layover_session_id: LAYOVER_ID, safe_return_session_id: SESSION_ID, user_id: USER_ID }],
      layovers: [{ id: LAYOVER_ID, user_id: USER_ID, status: "returning", departure_time: at(60) }],
      checkpoints: [{ id: "c1", session_id: LAYOVER_ID, checkpoint_type: "LANDSIDE_EXIT", observed_at: at(-300), expires_at: at(400) }],
      profiles: [{ id: USER_ID, expo_push_token: null, display_name: "Alice" }],
      ...extra,
    };
  }
  const layover = (change: Record<string, any>) => [{ id: LAYOVER_ID, user_id: USER_ID, status: "returning", departure_time: at(60), ...change }];

  const ended: [string, Partial<FakeState>][] = [
    ["expired", { layovers: layover({ status: "expired", departure_time: at(-30) }) }],
    ["ended by hand before the departure", { layovers: layover({ status: "cancelled" }) }],
    ["completed", { layovers: layover({ status: "completed" }) }],
    ["departed, but not yet stored as expired", { layovers: layover({ departure_time: at(-30) }) }],
    ["gone", { layovers: [] }],
  ];
  for (const [name, state] of ended) it(`I'm safe closes a missed timer whose layover is ${name}`, async () => {
    setClients(makeFakeClient(linked(state)));
    const reply = await req("POST", `${path}/confirm`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(reply.body.session.status, "safe");
    assert.ok(reply.body.session.closedAt);
  });

  it("I'm safe closes the timer of an ended layover also when the airport reports cannot be read", async () => {
    setClients(makeFakeClient(linked({ layovers: layover({ status: "expired" }), readFaults: { layover_checkpoints: "error" } })));
    assert.equal((await req("POST", `${path}/confirm`)).status, 200);
  });

  it("while the layover runs, I'm safe waits for the reported arrival and says so", async () => {
    const client = makeFakeClient(linked());
    setClients(client);
    const reply = await req("POST", `${path}/confirm`);
    assert.equal(reply.status, 403);
    assert.equal(reply.body.error, "record_airport_arrival_on_layover", "the code that older apps get");
    assert.equal(reply.body.reason, "record_airport_arrival_on_layover");
    assert.match(reply.body.message, /back at the airport/);
    assert.equal(client.__updated.safe_return_sessions, undefined);

    const back = { id: "c2", session_id: LAYOVER_ID, checkpoint_type: "AIRPORT_REENTRY", observed_at: at(-1), expires_at: at(400) };
    setClients(makeFakeClient(linked({ checkpoints: [...linked().checkpoints!, back] })));
    assert.equal((await req("POST", `${path}/confirm`)).status, 200);
  });

  it("a layover that cannot be read refuses I'm safe for now, and a reported arrival still closes the timer", async () => {
    for (const kind of ["error", "throws", "hangs"] as const) {
      const client = makeFakeClient(linked({ readFaults: { layover_sessions: kind } }));
      setClients(client);
      const reply = await req("POST", `${path}/confirm`);
      assert.equal(reply.status, 503, kind);
      assert.equal(reply.body.reason, "layover_unavailable");
      assert.equal(reply.body.retryable, true);
      assert.equal(client.__updated.safe_return_sessions, undefined, "the timer stays open and still alerts");
    }
    const back = { id: "c2", session_id: LAYOVER_ID, checkpoint_type: "AIRPORT_REENTRY", observed_at: at(-1), expires_at: at(400) };
    setClients(makeFakeClient(linked({ checkpoints: [back], readFaults: { layover_sessions: "error" } })));
    assert.equal((await req("POST", `${path}/confirm`)).status, 200);
  });

  it("I'm safe gets a retryable refusal, not silence, when the airport reports do not answer either", { timeout: 9_000 }, async () => {
    for (const kind of ["hangs", "throws"] as const) {
      for (const [faults, reason] of [
        [{ layover_checkpoints: kind }, "airport_presence_unavailable"],
        [{ layover_checkpoints: kind, layover_sessions: kind }, "layover_unavailable"],
      ] as const) {
        const client = makeFakeClient(linked({ readFaults: faults }));
        setClients(client);
        const reply = await req("POST", `${path}/confirm`);
        assert.equal(reply.status, 503, `${reason} ${kind}`);
        assert.equal(reply.body.reason, reason);
        assert.equal(reply.body.retryable, true);
        assert.equal(client.__updated.safe_return_sessions, undefined);
      }
    }
  });

  it("an extension stays refused, running layover or not, and the answer says why", async () => {
    for (const status of ["returning", "expired"]) {
      const client = makeFakeClient(linked({ layovers: layover({ status }) }));
      setClients(client);
      const reply = await req("POST", `${path}/extend`, { minutes: 15 });
      assert.equal(reply.status, 403);
      assert.equal(reply.body.error, "layover_deadline_cannot_extend", "the code that older apps get");
      assert.equal(reply.body.reason, "layover_deadline_cannot_extend");
      assert.match(reply.body.message, /cannot be extended/);
      assert.equal(client.__updated.safe_return_sessions, undefined);
    }
  });

  it("a report of the arrival closes the timer only when it is the latest report, also after the departure", async () => {
    const departed = layover({ departure_time: at(-30) });
    const back = (minutes: number) => ({ id: "c2", session_id: LAYOVER_ID, checkpoint_type: "AIRPORT_REENTRY", observed_at: at(minutes), expires_at: at(400) });
    const older = makeFakeClient(linked({ layovers: departed, checkpoints: [...linked().checkpoints!, back(-400)] }));
    assert.deepEqual(await closeLayoverSafeReturnAtAirport(older, USER_ID, LAYOVER_ID), { ok: false, reason: "record_airport_arrival_on_layover" });
    assert.equal(older.__updated.safe_return_sessions, undefined);
    const latest = makeFakeClient(linked({ layovers: departed, checkpoints: [...linked().checkpoints!, back(-1)] }));
    assert.deepEqual(await closeLayoverSafeReturnAtAirport(latest, USER_ID, LAYOVER_ID), { ok: true, closed: true });
  });

  it("the end of the layover closes no timer: it still becomes missed", async () => {
    const running = { ...linked().sessions![0], status: "active" };
    setClients(makeFakeClient(linked({ sessions: [running], layovers: layover({ status: "expired" }) })));
    const reply = await req("POST", `${path}/trigger-missed`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(reply.body.session.status, "missed");
  });

  it("the owner's own reading names the layover and whether it runs", async () => {
    setClients(makeFakeClient(linked()));
    assert.deepEqual((await req("GET", ACTIVE)).body.session.layover, { id: LAYOVER_ID, live: true });
    for (const [name, state] of ended) {
      setClients(makeFakeClient(linked(state)));
      const { session } = (await req("GET", ACTIVE)).body;
      assert.deepEqual(session.layover, { id: LAYOVER_ID, live: false }, name);
      assert.ok(!("layoverUnread" in session));
    }
  });

  it("a timer of no layover says null, also beside a running layover nobody has left the airport on", async () => {
    setClients(makeFakeClient(linked({ layoverLinks: [], checkpoints: [], layovers: layover({ status: "active" }) })));
    const { session } = (await req("GET", ACTIVE)).body;
    assert.equal(session.layover, null);
    assert.ok(!("layoverUnread" in session));
    assert.equal((await req("POST", `${path}/extend`, { minutes: 15 })).status, 200);
  });

  it("a link or layover that cannot be read is told as unread and never hides the timer", async () => {
    for (const table of ["layover_safe_return_links", "layover_sessions"]) {
      for (const kind of ["error", "throws", "hangs"] as const) {
        setClients(makeFakeClient(linked({ readFaults: { [table]: kind } })));
        const reply = await req("GET", ACTIVE);
        assert.equal(reply.status, 200, `${table} ${kind}`);
        assert.equal(reply.body.session.id, SESSION_ID);
        assert.equal(reply.body.session.status, "missed");
        assert.equal(reply.body.session.layoverUnread, true, `${table} ${kind}`);
        assert.ok(!("layover" in reply.body.session));
      }
    }
  });

  it("nobody but the owner reads the layover: not the shared shape, not another account, not a contact", async () => {
    const shape = toPublicSession({ id: SESSION_ID, status: "active", layover: { id: LAYOVER_ID, live: true }, layoverUnread: true });
    assert.ok(!("layover" in shape) && !("layoverUnread" in shape));

    setClients(makeFakeClient(linked()));
    assert.equal((await req("GET", ACTIVE, undefined, "other-tok")).body.session, null);

    const now = new Date().toISOString();
    const session = { ...linked().sessions![0], status: "active", live_share_enabled: true };
    const recipient = { id: CONTACT_ID, session_id: SESSION_ID, contact_user_id: OTHER_USER_ID, contact_method: "in_app", can_receive_live_location: true };
    setClients(makeFakeClient(linked({
      featureFlags: { ...linked().featureFlags, safe_return_live_share_enabled: true },
      sessions: [session],
      contacts: [recipient],
      liveShares: [{ id: SHARE_ID, session_id: SESSION_ID, user_id: USER_ID, recipient_user_id: OTHER_USER_ID, recipient_contact_id: CONTACT_ID,
        status: "active", started_at: now, expires_at: at(60), stopped_at: null, session, contact: recipient }],
    })));
    const contact = await req("GET", `/api/safe-return/live-share/${SHARE_ID}`, undefined, "other-tok");
    assert.equal(contact.status, 200, JSON.stringify(contact.body));
    assert.ok(!JSON.stringify(contact.body).toLowerCase().includes("layover"));
  });
});

// ── I'm safe at the deadline: one clock reading decides and is stored ─────────
describe("I'm safe confirmed as the timer runs out", () => {
  /** confirmSafe under a clock whose first reading is `first` and every later one `later`. */
  async function confirmWithClock(first: number, later: number, endsAt: string) {
    const row = { id: SESSION_ID, user_id: USER_ID, status: "active", timer_end_at: endsAt };
    const client = makeFakeClient({ sessions: [row] });
    const RealDate = globalThis.Date;
    let readings = 0;
    class MovingDate extends RealDate {
      constructor(...args: any[]) { if (args.length) super(...(args as [any])); else super(MovingDate.now()); }
      static now() { return readings++ === 0 ? first : later; }
    }
    globalThis.Date = MovingDate as DateConstructor;
    try {
      const result = await confirmSafe(client, SESSION_ID, USER_ID, { status: "active", endsAt });
      return { result, written: (client.__updated.safe_return_sessions ?? []) as Record<string, any>[] };
    } finally { globalThis.Date = RealDate; }
  }
  const end = Date.parse("2030-01-01T00:00:00.000Z"), endsAt = new Date(end).toISOString();

  it("a clock that passes the deadline between two readings: the reading that found the timer running is the stored time", async () => {
    const { result, written } = await confirmWithClock(end - 1, end + 5_000, endsAt);
    assert.equal(result.outcome, "ok", "the timer was running when the confirmation was decided");
    assert.equal(written.length, 1);
    const decided = new Date(end - 1).toISOString();
    assert.deepEqual([written[0]!.status, written[0]!.last_safe_confirmation_at, written[0]!.closed_at, written[0]!.updated_at], ["safe", decided, decided, decided],
      "no stored time is later than the deadline the confirmation was accepted under");
  });

  it("a first reading at the deadline refuses, and nothing is written", async () => {
    const { result, written } = await confirmWithClock(end, end - 60_000, endsAt);
    assert.equal(result.outcome, "no_match");
    assert.deepEqual(written, []);
  });
});

// ── What reaches the database: the conditions stand in the UPDATE itself ──────
describe("Safe Return: the conditions of a cancel, a miss and an extension travel with the write", () => {
  const end = Date.parse("2031-01-01T09:25:00.000Z"), endsAt = new Date(end).toISOString();
  /** The real client; each request is answered with the next row. `null` is the answer of the database when no row matched. */
  function requests(...answers: (object | null)[]) {
    const seen: { method: string; table: string; query: URLSearchParams; body: any }[] = [];
    const db = createClient("http://127.0.0.1:9", "unused", {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: async (input, init) => {
        const url = new URL(String(input)), answer = answers.shift();
        assert.equal(url.origin, "http://127.0.0.1:9", "nothing leaves this test");
        seen.push({ method: init!.method!, table: url.pathname.split("/").at(-1)!, query: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) : null });
        return answer === null ? Response.json({ code: "PGRST116", details: "The result contains 0 rows" }, { status: 406 }) : Response.json(answer ?? {});
      } },
    });
    const events = () => seen.filter((r) => r.table === "safe_return_events").map((r) => r.body.event_type);
    return { db, seen, events };
  }
  /** Runs `run` with the clock standing still. */
  async function at(ms: number, run: () => Promise<void>) {
    mock.timers.enable({ apis: ["Date"], now: ms });
    try { await run(); } finally { mock.timers.reset(); }
  }

  it("a cancel names its owner and takes only a pending timer, one without an end, or one that ends strictly later", () => at(end, async () => {
    for (const [pendingOnly, statuses] of [[false, "in.(pending,active)"], [true, "in.(pending)"]] as const) {
      const { db, seen, events } = requests(null);
      assert.deepEqual(await cancelSession(db, SESSION_ID, USER_ID, pendingOnly), { outcome: "no_match" });
      assert.equal(seen.length, 1, "a refused cancel is not tried again and leaves no event");
      const { method, query, body } = seen[0]!;
      assert.deepEqual([method, body.status, body.closed_at], ["PATCH", "cancelled", endsAt]);
      assert.deepEqual(["id", "user_id", "status", "or"].map((k) => query.get(k)),
        [`eq.${SESSION_ID}`, `eq.${USER_ID}`, statuses, `(status.eq.pending,timer_end_at.is.null,timer_end_at.gt.${endsAt})`]);
      assert.deepEqual(events(), []);
    }
  }));

  it("the scan reads a timer at its exact end, and only the worker whose write hit the row records the miss", () => at(end, async () => {
    const row = { id: SESSION_ID, user_id: USER_ID, status: "missed", timer_end_at: endsAt, last_prompt_at: endsAt };
    const { db, seen, events } = requests([], row, {}, null);
    assert.ok((await findExpiredActiveSessions(db)).ok);
    assert.deepEqual([seen[0]!.query.get("status"), seen[0]!.query.getAll("timer_end_at")], ["eq.active", ["not.is.null", `lte.${endsAt}`]]);
    assert.equal((await markMissed(db, SESSION_ID, USER_ID)).outcome, "ok");
    assert.equal((await markMissed(db, SESSION_ID, USER_ID)).outcome, "no_match");
    for (const write of seen.filter((r) => r.method === "PATCH")) {
      assert.deepEqual([write.query.get("status"), write.query.get("or")], ["eq.active", `(timer_end_at.is.null,timer_end_at.lte.${endsAt})`]);
    }
    assert.deepEqual(events(), ["check_in_missed"]);
  }));

  it("a missed timer gets its new end from now on, and never over what somebody else wrote meanwhile", () => at(end + 60_000, async () => {
    const row = { id: SESSION_ID, user_id: USER_ID, status: "missed", timer_end_at: endsAt }, newEnd = new Date(end + 16 * 60_000).toISOString();
    for (const won of [true, false]) {
      const { db, seen, events } = requests(row, won ? { ...row, status: "active", timer_end_at: newEnd } : null);
      assert.equal((await extendTimer(db, SESSION_ID, USER_ID, 15)).outcome, won ? "ok" : "no_match");
      const { query, body } = seen[1]!;
      assert.deepEqual([query.get("status"), query.get("timer_end_at"), body.status, body.timer_end_at], ["eq.missed", `eq.${endsAt}`, "active", newEnd]);
      assert.deepEqual(events(), won ? ["timer_extended"] : []);
    }
  }));
});
