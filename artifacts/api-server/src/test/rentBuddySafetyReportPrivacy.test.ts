/**
 * Safety reports on a Rent-a-Buddy booking are confidential.
 *
 * Owner, 2026-12-18: "Keep safety reports confidential. Only authorized
 * administrators may see the reporter's identity and report contents."
 *
 * The real routers run over an in-memory store that keeps what they write,
 * applies every filter and column list they ask for, and refuses a value the
 * database's enums refuse. Each test signs in as the person who reports, the
 * other person on the booking, a stranger and an administrator, on the canonical
 * URL and on the /api/buddy-bookings alias. All data is synthetic.
 *
 * Run: node --import tsx/esm --test src/test/rentBuddySafetyReportPrivacy.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { specAliasRewrite } from "../lib/specAliasRewrite.js";

const TRAVELER = "11111111-1111-4111-8111-111111111111";
const BUDDY = "22222222-2222-4222-8222-222222222222";
const STRANGER = "33333333-3333-4333-8333-333333333333";
const ADMIN = "44444444-4444-4444-8444-444444444444";
const PROFILE = "55555555-5555-4555-8555-555555555555";
const BOOKING = "66666666-6666-4666-8666-666666666666";
const THREAD = "77777777-7777-4777-8777-777777777777";
const LAST_WEEK = "2026-12-11T09:00:00.000Z";
const CONTENT = "he would not let me leave the bar";

// ── The store ────────────────────────────────────────────────────────────────

type Row = Record<string, any>;
let db: Record<string, Row[]>;
/** Tables whose writes fail. supabase-js RESOLVES with an error, so this does too. */
let refuse: Set<string>;
/** Tables whose reads fail, and tables whose writes never answer. */
let unreadable: Set<string>;
let hang: Set<string>;
/** A read of exactly these columns is thrown out, as a broken connection does. */
let explode: string | null = null;
const errors: string[] = [];
/** Every row and change written, in order. */
let writes: Array<[string, string, Row]>;
let serial = 0;

/** Enum columns of the release schema that these routes write. */
const ENUMS: Record<string, Record<string, readonly string[]>> = {
  rent_buddy_disputes: {
    reason: ["cash_balance_disagreement", "no_show", "harassment", "policy_violation", "route_violation", "other"],
  },
  rent_buddy_support_reports: {
    category: ["buddy_no_show", "traveler_no_show", "cash_dispute", "harassment", "adult_service_violation", "off_app_payment",
      "route_changed", "venue_scam", "refund_request", "fake_profile", "emergency", "other"],
  },
};

function project(row: Row, columns: string): Row {
  if (columns.includes("*") || /[(!]/.test(columns)) return { ...row };
  return Object.fromEntries(columns.split(",").map((c) => c.trim()).map((c) => [c, row[c] ?? null]));
}

function from(table: string): any {
  let op: "select" | "insert" | "update" | "delete" = "select";
  let payload: any;
  let columns: string | null = null;
  let window: [number, number] | null = null;
  const filters: Array<(r: Row) => boolean> = [];
  const orders: Array<[string, boolean]> = [];
  const keep = (f: (r: Row) => boolean) => { filters.push(f); return b; };

  const settle = (one: boolean) => {
    const rows = (db[table] ??= []);
    if (op !== "select" && refuse.has(table)) return { data: null, error: { code: "08006", message: "connection failure" }, count: null };
    if (op === "select" && unreadable.has(table)) return { data: null, error: { code: "57014", message: "statement timeout" }, count: null };
    // PostgreSQL keeps neither a NUL character nor half of an emoji, in text or in jsonb.
    if (op !== "select" && /\\u0000|\\ud[89a-f]/i.test(JSON.stringify(payload) ?? "")) return { data: null, error: { code: "22P05", message: "unsupported Unicode escape sequence" }, count: null };
    if (op === "insert") {
      const added = (Array.isArray(payload) ? payload : [payload]).map((p) => ({
        id: `row-${++serial}`, created_at: new Date(Date.UTC(2026, 11, 18, 0, 0, serial)).toISOString(), ...p,
      }));
      for (const r of added) {
        for (const [column, allowed] of Object.entries(ENUMS[table] ?? {})) {
          if (!allowed.includes(r[column])) return { data: null, error: { code: "22P02", message: `invalid input value: ${r[column]}` }, count: null };
        }
      }
      rows.push(...added);
      for (const r of added) writes.push([table, op, r]);
      const out = added.map((r) => project(r, columns ?? "*"));
      return { data: columns === null ? null : one ? out[0] : out, error: null, count: null };
    }
    let hit = rows.filter((r) => filters.every((f) => f(r)));
    if (op === "update") for (const r of hit) { Object.assign(r, payload); writes.push([table, op, payload]); }
    if (op === "delete") db[table] = rows.filter((r) => !hit.includes(r));
    if (op !== "select" && columns === null) return { data: null, error: null, count: null };
    const count = hit.length;
    for (const [c, up] of [...orders].reverse()) {
      hit = [...hit].sort((x, y) => (x[c] < y[c] ? -1 : x[c] > y[c] ? 1 : 0) * (up ? 1 : -1));
    }
    if (window) hit = hit.slice(window[0], window[1] + 1);
    const out = hit.map((r) => project(r, columns ?? "*"));
    return { data: one ? out[0] ?? null : out, error: null, count };
  };

  const answer = (one: boolean): Promise<any> =>
    op === "select" && explode !== null && columns === explode ? Promise.reject(new Error("connection lost")) : op !== "select" && hang.has(table) ? new Promise(() => {}) : Promise.resolve(settle(one));
  const b: any = {
    select: (c = "*") => { columns = c; return b; },
    insert: (p: any) => { op = "insert"; payload = p; return b; },
    update: (p: any) => { op = "update"; payload = p; return b; },
    upsert: (p: any) => {
      const old = (db[table] ??= []).find((r) => r.user_id === p.user_id);
      payload = p;
      if (old) { op = "update"; return keep((r) => r === old); }
      op = "insert"; return b;
    },
    delete: () => { op = "delete"; return b; },
    eq: (c: string, v: any) => keep((r) => r[c] === v),
    neq: (c: string, v: any) => keep((r) => r[c] !== v),
    in: (c: string, v: any[]) => keep((r) => v.includes(r[c])),
    is: (c: string, v: any) => keep((r) => (r[c] ?? null) === v),
    gte: (c: string, v: any) => keep((r) => r[c] >= v),
    lte: (c: string, v: any) => keep((r) => r[c] <= v),
    gt: (c: string, v: any) => keep((r) => r[c] > v),
    lt: (c: string, v: any) => keep((r) => r[c] < v),
    not: () => b, or: () => b, ilike: () => b, like: () => b, contains: () => b, overlaps: () => b, match: () => b,
    order: (c: string, o?: { ascending?: boolean }) => { orders.push([c, o?.ascending ?? true]); return b; },
    limit: (n: number) => { window = [0, n - 1]; return b; },
    range: (x: number, y: number) => { window = [x, y]; return b; },
    maybeSingle: () => answer(true),
    single: () => answer(true),
    then: (ok: any, no: any) => answer(false).then(ok, no),
  };
  return b;
}

const client: any = {
  from,
  // No database functions here: callers that have a plain-table way take it.
  rpc: async (name: string) => ({ data: null, error: { code: "PGRST202", message: `Could not find the function public.${name}` } }),
  auth: { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) },
};

function seed(status = "in_progress"): void {
  serial = 0;
  refuse = new Set(); unreadable = new Set(); hang = new Set(); explode = null; errors.length = 0;
  writes = [];
  db = {
    feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }],
    profiles: [TRAVELER, BUDDY, STRANGER].map((id): Row => ({ id, role: "user", account_status: "active" }))
      .concat({ id: ADMIN, role: "admin", account_status: "active" }),
    rent_buddy_profiles: [{
      id: PROFILE, user_id: BUDDY, display_name: "Synthetic Buddy", bio: "A synthetic profile for a test, with enough words in it.",
      city: "Testville", country: "TT", categories: ["city"], languages: ["English"], hourly_rate_usd: 20,
      gallery_urls: ["synthetic.jpg"], preferred_meetup_zones: ["centre"], availability_blocks: [{ day: "monday" }],
      policy_accepted: true, safety_acknowledged_at: LAST_WEEK, boundaries_acknowledged_at: LAST_WEEK,
      verification_status: "verified", status: "active", admin_status: "active",
      risk_hold: false, risk_review_status: "watch", risk_review_note: "Auto-elevated: repeated_distress_checkins (3 events in 30d)",
      risk_reviewed_at: LAST_WEEK, trust_score_override: 12, created_at: LAST_WEEK, updated_at: LAST_WEEK,
    }],
    buddy_services: [{ id: "service-1", buddy_id: PROFILE, is_active: true }],
    rent_buddy_bookings: [{
      id: BOOKING, buddy_id: PROFILE, traveler_id: TRAVELER, status, safety_status: "normal", booking_date: "2026-12-18",
      start_time: "10:00", duration_h: 3, group_size: 1, city: "Testville", category: "city", notes: "hello", route_plan: [],
      package_id: null, trip_id: null, confirmed_at: LAST_WEEK, cancelled_at: null, total_usd: 60, telegraph_thread_id: THREAD, rab_open_digest: "private-digest", rab_party_fence: { private: true },
      created_at: LAST_WEEK, updated_at: LAST_WEEK, completed_at: null,
    }],
  };
}

// ── The server ───────────────────────────────────────────────────────────────

let server: Server;
let origin: string;
let PARTY_BOOKING_EVENTS: Readonly<Record<string, readonly string[]>> | undefined;

before(async () => {
  const canonical = await import("../routes/rentABuddy.js");
  PARTY_BOOKING_EVENTS = (canonical as any).PARTY_BOOKING_EVENTS;
  const { default: spec } = await import("../routes/rentABuddySpec.js");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error(_why: object, said: string) { errors.push(said); }, debug() {} }; next(); });
  app.use(specAliasRewrite);
  app.use("/api", canonical.default);
  app.use("/api", spec);
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => { server.close(); _clearTestClient(); _setTestServiceClient(null as any); });

beforeEach(() => { seed(); _setTestClient(client, true); _setTestServiceClient(client); });

async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await fetch(origin + path, {
    method,
    headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
}
const get = (who: string, path: string) => call(who, "GET", path);
const post = (who: string, path: string, body?: unknown) => call(who, "POST", path, body);

const FAMILIES = [`/api/rent-a-buddy/bookings/${BOOKING}`, `/api/buddy-bookings/${BOOKING}`] as const;
const CANONICAL = FAMILIES[0];
const booking = () => db.rent_buddy_bookings![0]!;
/** Waits until nothing more is written: notices go out after the answer. */
async function settled(): Promise<void> {
  for (let before = -1; before !== writes.length;) { before = writes.length; await new Promise((ok) => setTimeout(ok, 40)); }
}

/** Everything each person can read about the booking, themselves or their list. */
const READS: Record<string, readonly string[]> = {
  [BUDDY]: [
    ...FAMILIES.flatMap((f) => [f, `${f}/events`, `${f}/dispute`, `${f}/safety-events`, `${f}/safety-checkins`, `${f}/change-requests`]),
    "/api/rent-a-buddy/me/requests", "/api/rent-a-buddy/dashboard/requests", "/api/rent-a-buddy/dashboard",
    "/api/me/buddy-requests", "/api/me/buddy-requests?status=in_progress&limit=50",
    "/api/rent-a-buddy/me/profile", "/api/rent-a-buddy/me/eligibility",
  ],
  [TRAVELER]: [
    ...FAMILIES.flatMap((f) => [f, `${f}/events`, `${f}/dispute`, `${f}/safety-events`, `${f}/safety-checkins`, `${f}/change-requests`]),
    "/api/rent-a-buddy/bookings", "/api/me/buddy-bookings", "/api/ME/buddy-bookings",
  ],
};
async function everythingReadBy(who: string): Promise<Record<string, string>> {
  const seen: Record<string, string> = {};
  for (const path of READS[who]!) {
    const r = await get(who, path);
    assert.ok(r.status === 200, `${path} answered ${r.status}: ${r.text}`);
    seen[path] = r.text;
  }
  return seen;
}

// ── What each person reads ───────────────────────────────────────────────────

describe("the reports on a booking", () => {
  for (const [reporter, other] of [[TRAVELER, BUDDY], [BUDDY, TRAVELER]] as const) {
    const name = reporter === TRAVELER ? "traveller" : "Buddy";
    it(`a safety event by the ${name} is read by its author and by administrators only`, async () => {
      assert.equal((await post(reporter, `${CANONICAL}/safety/feel-unsafe`, { details: CONTENT })).status, 200);
      for (const family of FAMILIES) {
        const mine = await get(reporter, `${family}/safety-events`);
        assert.equal(mine.status, 200);
        assert.equal(mine.body.safetyEvents.length, 1);
        assert.equal(mine.body.safetyEvents[0].metadata.details, CONTENT);

        const theirs = await get(other, `${family}/safety-events`);
        assert.equal(theirs.status, 200, "an installed app still gets a list");
        assert.deepEqual(theirs.body, { safetyEvents: [] });

        assert.equal((await get(STRANGER, `${family}/safety-events`)).status, 403);
      }
      assert.equal((await get(other, "/api/rent-a-buddy/admin/safety/events")).status, 403);
      const admin = await get(ADMIN, "/api/rent-a-buddy/admin/safety/events");
      assert.equal(admin.status, 200);
      assert.equal(admin.body.events[0].actor_user_id, reporter);
      assert.equal(admin.body.events[0].metadata.details, CONTENT);
    });

    it(`a check-in by the ${name} is read by its author only`, async () => {
      assert.equal((await post(reporter, `${CANONICAL}/safety/checkin`, { checkinType: "check_ok" })).status, 200);
      assert.equal((await post(reporter, `${FAMILIES[1]}/check-in`, { checkinType: "uncomfortable", response: CONTENT })).status, 201);
      for (const family of FAMILIES) {
        assert.equal((await get(reporter, `${family}/safety-checkins`)).body.checkins.length, 2);
        const theirs = await get(other, `${family}/safety-checkins`);
        assert.equal(theirs.status, 200);
        assert.deepEqual(theirs.body, { checkins: [] });
        assert.equal((await get(STRANGER, `${family}/safety-checkins`)).status, 403);
      }
    });
  }

  it("an event whose author deleted the account is shown to neither person", async () => {
    db.rent_buddy_safety_events = [{ id: "e1", booking_id: BOOKING, actor_user_id: null, target_user_id: BUDDY, event_type: "feel_unsafe", event_status: "open", metadata: { details: CONTENT }, created_at: LAST_WEEK }];
    for (const who of [TRAVELER, BUDDY]) {
      assert.deepEqual((await get(who, `${CANONICAL}/safety-events`)).body.safetyEvents, []);
    }
  });

  it("the count of venue complaints is for administrators only, not even for the last person to complain", async () => {
    db.rent_buddy_safety_events = [
      { id: "e1", booking_id: BOOKING, actor_user_id: TRAVELER, event_type: "venue_scam_complaint", event_status: "open", metadata: { buddyId: PROFILE, reportCount: 3 }, created_at: LAST_WEEK },
      { id: "e2", booking_id: BOOKING, actor_user_id: TRAVELER, event_type: "feel_unsafe", event_status: "open", metadata: { details: CONTENT }, created_at: LAST_WEEK },
    ];
    for (const family of FAMILIES) {
      assert.deepEqual((await get(TRAVELER, `${family}/safety-events`)).body.safetyEvents.map((e: Row) => e.id), ["e2"]);
      assert.deepEqual((await get(BUDDY, `${family}/safety-events`)).body.safetyEvents, []);
    }
    const admin = await get(ADMIN, "/api/rent-a-buddy/admin/safety/events");
    assert.equal(admin.body.events.find((e: Row) => e.id === "e1").metadata.reportCount, 3);
  });

  it("the answer to a no-show report carries no moderator column", async () => {
    const r = await post(BUDDY, `${FAMILIES[1]}/report-no-show`, { notes: "waited an hour" });
    assert.equal(r.status, 201);
    assert.equal(r.body.safetyEvent.event_type, "no_show");
    assert.ok(r.body.gracePeriodExpiresAt);
    db.rent_buddy_bookings![0]!.status = "in_progress";
    db.rent_buddy_safety_events = [];
    const insert = client.from;
    client.from = (t: string) => {
      const b = insert(t);
      if (t !== "rent_buddy_safety_events") return b;
      const real = b.insert;
      b.insert = (p: any) => real({ ...p, admin_notes: "moderator only" });
      return b;
    };
    try {
      assert.doesNotMatch((await post(BUDDY, `${FAMILIES[1]}/report-no-show`, {})).text, /admin_notes|moderator only/);
    } finally { client.from = insert; }
  });
});

// ── Silent signals ───────────────────────────────────────────────────────────

describe("a silent signal changes nothing the other person can read", () => {
  const SIGNALS: Array<[string, string, string, string, Row]> = [
    ["the emergency phrase", TRAVELER, BUDDY, "/safety/emergency-phrase", {}],
    ["feeling unsafe (traveller)", TRAVELER, BUDDY, "/safety/feel-unsafe", { details: CONTENT }],
    ["feeling unsafe (Buddy)", BUDDY, TRAVELER, "/safety/feel-unsafe", { details: CONTENT }],
    ["a distress check-in (traveller)", TRAVELER, BUDDY, "/safety/checkin", { checkinType: "comfort_30min", response: "uncomfortable" }],
    ["a distress check-in (Buddy)", BUDDY, TRAVELER, "/safety/checkin", { checkinType: "contact_support" }],
    ["a report", TRAVELER, BUDDY, "/report", { reason: "other", details: CONTENT }],
    ["a support report", TRAVELER, BUDDY, "/support/report", { category: "harassment", details: CONTENT }],
  ];
  for (const [name, reporter, other, path, body] of SIGNALS) {
    // A support report was already silent: that one is the control, and is named so.
    it(`${name}${path === "/support/report" ? " (control: already silent before 2026-12-18)" : ""}`, async () => {
      const before = await everythingReadBy(other);
      const sent = await post(reporter, `${CANONICAL}${path}`, body);
      assert.ok(sent.status === 200 || sent.status === 201, sent.text);
      assert.deepEqual(await everythingReadBy(other), before);
      assert.deepEqual([db.messages ?? [], db.notifications ?? [], db.buddy_booking_events ?? []], [[], [], []]);
      const stored = [...(db.rent_buddy_safety_events ?? []), ...(db.rent_buddy_support_reports ?? [])];
      assert.equal(stored.length, 1, "the administrators' queue has it");
    });
  }

  it("the booking flag is still set, and only the administrators' list shows it", async () => {
    await post(TRAVELER, `${CANONICAL}/safety/emergency-phrase`);
    assert.equal(booking().safety_status, "check_requested");
    for (const who of [TRAVELER, BUDDY]) {
      for (const [path, text] of Object.entries(await everythingReadBy(who))) {
        assert.doesNotMatch(text, /check_requested|safetyStatus|safety_status/, path);
      }
    }
    const admin = await get(ADMIN, "/api/rent-a-buddy/admin/bookings");
    assert.equal(admin.body.bookings[0].safetyStatus, "check_requested");
    assert.equal((await get(BUDDY, "/api/rent-a-buddy/admin/bookings")).status, 403);
  });
});

describe("ending a session early", () => {
  it("the other person sees that it ended, and neither the reason nor a safety flag", async () => {
    const ended = await post(TRAVELER, `${CANONICAL}/safety/end-early`, { reason: `unsafe_behavior: ${CONTENT}` });
    assert.deepEqual(ended.body, { ok: true, status: "completed" });
    const seen = await everythingReadBy(BUDDY);
    assert.equal(JSON.parse(seen[CANONICAL]!).booking.status, "completed");
    for (const [path, text] of Object.entries(seen)) {
      assert.doesNotMatch(text, /unsafe_behavior|would not let me|:"emergency"|safetyStatus|safety_status/, path);
    }
    const admin = await get(ADMIN, "/api/rent-a-buddy/admin/safety/events");
    assert.match(admin.body.events[0].metadata.reason, /unsafe_behavior/);
  });

  for (const [reporter, other, as] of [[TRAVELER, BUDDY, "completed"], [BUDDY, TRAVELER, "buddy_marked_complete"]] as const) {
    it(`the booking log names the safety exit to its author only; the other person reads "${as}"`, async () => {
      assert.equal((await post(reporter, `${CANONICAL}/safety/end-early`, { reason: CONTENT })).status, 200);
      for (const family of FAMILIES) {
        assert.equal((await get(reporter, `${family}/events`)).body.events[0].event, "ended_early");
        assert.equal((await get(other, `${family}/events`)).body.events[0].event, as);
      }
    });
  }

  it("a disputed booking still refuses tagging", async () => {
    booking().status = "disputed";
    const r = await post(BUDDY, `${CANONICAL}/tag-consent`, { targetUserId: TRAVELER });
    assert.deepEqual([r.status, r.body.error], [403, "consent_blocked"]);
    assert.doesNotMatch(r.text, /safety|flag/i);
  });
});

describe("a safety exit writes what an ordinary completion writes, and sends nothing at that moment", () => {
  /** What reaches somebody or is counted, in the order it was written, without ids and times. */
  const told = () => writes
    .filter(([table]) => ["messages", "notifications", "buddy_booking_events", "rent_buddy_profiles", "trust_events", "message_threads"].includes(table))
    .map(([table, op, r]) => {
      const { id, created_at, updated_at, metadata, ...rest } = r;
      if (rest.event === "ended_early") rest.event = rest.to_status === "completed" ? "completed" : "buddy_marked_complete";
      return JSON.stringify([table, op, rest, table === "buddy_booking_events" ? null : metadata ?? null]).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");
    });

  for (const [who, name] of [[TRAVELER, "traveller"], [BUDDY, "Buddy"]] as const) {
    it(`the same records, in the same order, when the ${name} ends it`, async () => {
      assert.equal((await post(who, `${CANONICAL}/complete`)).status, 200);
      await settled();
      const ordinary = told();
      for (const table of ["buddy_booking_events", "rent_buddy_profiles"]) assert.ok(ordinary.some((w) => w.startsWith(`["${table}"`)), `${table} is compared`);
      // What the other person is told comes 15 minutes later, from lib/rentBuddyEndingNotices.ts.
      assert.deepEqual([db.messages ?? [], db.notifications ?? []], [[], []]);
      seed();
      assert.equal((await post(who, `${CANONICAL}/safety/end-early`, { reason: CONTENT })).status, 200);
      await settled();
      assert.deepEqual(told(), ordinary);
      assert.ok(!told().some((w) => w.includes(CONTENT)));
      const once = told().length;

      for (const family of FAMILIES) {
        // Completing again says the same as after an ordinary completion: the session has ended.
        for (const [p, status] of [["/complete", 200], ["/safety/end-early", 409]] as const) assert.equal((await post(who, family + p)).status, status);
      }
      await settled();
      assert.equal(told().length, once, "nothing is written twice");
      assert.deepEqual([db.messages ?? [], db.notifications ?? []], [[], []]);
    });
  }

  it("the exit answers although every notice hangs", async () => {
    for (const t of ["messages", "notifications", "buddy_booking_events", "trust_events", "rent_buddy_profiles"]) hang.add(t);
    const r = await post(TRAVELER, `${CANONICAL}/safety/end-early`, { reason: CONTENT });
    assert.deepEqual([r.status, r.body], [200, { ok: true, status: "completed" }]);
    assert.equal(db.rent_buddy_safety_events!.length, 1);
  });

  it("the exit answers although every notice fails", async () => {
    for (const t of ["messages", "notifications", "buddy_booking_events", "trust_events", "rent_buddy_profiles"]) refuse.add(t);
    assert.equal((await post(BUDDY, `${CANONICAL}/safety/end-early`, {})).status, 200);
    await settled();
    assert.equal(booking().status, "completed_pending_traveler_confirmation");
  });

  it("the session is settled also when the safety event could not be stored", async () => {
    refuse.add("rent_buddy_safety_events");
    const r = await post(TRAVELER, `${CANONICAL}/safety/end-early`, {});
    assert.notEqual(r.body.ok, true, "the person is told that their report is missing");
    assert.equal(booking().status, "completed");
    await settled();
    assert.ok(told().some((w) => w.startsWith('["buddy_booking_events"')) && told().some((w) => w.startsWith('["rent_buddy_profiles"')));
  });
});

describe("tagging after a safety exit", () => {
  for (const [left, other, name] of [[TRAVELER, BUDDY, "traveller"], [BUDDY, TRAVELER, "Buddy"]] as const) {
    it(`the person the ${name} left cannot tell, on either URL, at any later moment`, async () => {
      const story = async (end: string) => {
        seed();
        assert.equal((await post(left, `${CANONICAL}${end}`)).status, 200);
        await settled();
        Object.assign(booking(), { status: "completed" });
        const said: string[] = [];
        const ask = async (who: string, target: string, family: string) => {
          const r = await post(who, `${family}/tag-consent`, { targetUserId: target });
          said.push(`${r.status} ${r.text}`);
          return r.body.consent?.id ?? r.body.consentId;
        };
        const id = await ask(other, left, FAMILIES[0]);
        assert.equal(await ask(other, left, FAMILIES[1]), id);
        await ask(left, other, FAMILIES[1]);
        for (const [path, text] of Object.entries(await everythingReadBy(other))) said.push(`${path} ${text}`);
        said.push((await post(other, `/api/rent-a-buddy/tag-consents/${id}/approve`)).text);
        return { id, said: said.map((t) => t.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>").replace(/row-\d+/g, "<row>")) };
      };
      const ordinary = await story("/complete");
      assert.match(ordinary.said[0]!, /^201 /);
      assert.equal((await post(left, `/api/rent-a-buddy/tag-consents/${ordinary.id}/approve`)).status, 200);

      const exit = await story("/safety/end-early");
      assert.equal(booking().safety_status, "emergency");
      assert.deepEqual(exit.said, ordinary.said);

      // The request never takes effect, and the person who left is not told of it.
      const refused = await post(left, `/api/rent-a-buddy/tag-consents/${exit.id}/approve`);
      assert.deepEqual([refused.status, refused.body.error], [403, "consent_blocked"]);
      const kept = db.rent_buddy_tag_consents!.find((c) => c.id === exit.id)!;
      assert.equal(kept.consent_status, "pending", "kept as it is, for administrators");
      for (const [path, text] of Object.entries(await everythingReadBy(left))) assert.ok(!text.includes(exit.id), path);
      assert.ok(!writes.some(([t, , r]) => t === "notifications" && JSON.stringify(r).includes(exit.id)));
      unreadable.add("rent_buddy_safety_events");
      assert.equal((await post(left, `/api/rent-a-buddy/tag-consents/${exit.id}/approve`)).status, 503);
      assert.equal(kept.consent_status, "pending");
    });

    it(`the other way round, a request of the ${name} who left is answered as after any session`, async () => {
      const approved = async (end: string) => {
        seed();
        assert.equal((await post(left, `${CANONICAL}${end}`)).status, 200);
        await settled();
        Object.assign(booking(), { status: "completed" });
        const asked = await post(left, `${CANONICAL}/tag-consent`, { targetUserId: other });
        assert.equal(asked.status, 201, asked.text);
        const r = await post(other, `/api/rent-a-buddy/tag-consents/${asked.body.consent.id}/approve`);
        return [r.status, r.text, db.rent_buddy_tag_consents![0]!.consent_status];
      };
      const ordinary = await approved("/complete");
      assert.deepEqual([ordinary[0], ordinary[2]], [200, "approved"]);
      assert.deepEqual(await approved("/safety/end-early"), ordinary);
    });
  }
});

// ── The report button ────────────────────────────────────────────────────────

describe("POST /report", () => {
  for (const [reporter, other, body] of [
    [TRAVELER, BUDDY, { reason: "safety_concern" }],
    [BUDDY, TRAVELER, { reason: "Made me feel unsafe", details: CONTENT }],
    [BUDDY, TRAVELER, { reason: "Unapproved extra guest", details: "Flagged from Safety Tools." }],
    [TRAVELER, BUDDY, { reason: "harassment", details: CONTENT }],
  ] as const) {
    it(`"${body.reason}" reaches the administrators with its author and words, and nobody else`, async () => {
      const sent = await post(reporter, `${FAMILIES[1]}/report`, body);
      assert.equal(sent.status, 201);
      assert.deepEqual(sent.body, { ok: true });

      const queue = await get(ADMIN, "/api/rent-a-buddy/admin/support/reports");
      assert.equal(queue.body.reports.length, 1);
      assert.equal(queue.body.reports[0].reporter_id, reporter);
      assert.ok(queue.body.reports[0].details.includes(body.reason));
      if ("details" in body) assert.ok(queue.body.reports[0].details.includes(body.details));

      for (const [path, text] of Object.entries(await everythingReadBy(other))) {
        assert.ok(!text.includes(body.reason) && !text.includes(CONTENT), path);
      }
      assert.deepEqual(db.rent_buddy_disputes ?? [], [], "a report is not a dispute");
      assert.equal((await get(other, "/api/rent-a-buddy/admin/support/reports")).status, 403);
      assert.equal((await post(STRANGER, `${FAMILIES[1]}/report`, body)).status, 403);
    });
  }

  it("a report that could not be stored is not answered with ok", async () => {
    refuse.add("rent_buddy_support_reports").add("rent_buddy_disputes");
    const sent = await post(TRAVELER, `${CANONICAL}/report`, { reason: "safety_concern" });
    assert.equal(sent.status, 500);
    assert.notEqual(sent.body.ok, true);
  });

  for (const [reporter, reason, category] of [
    [TRAVELER, "harassment", "harassment"], [BUDDY, "harassment", "harassment"],
    [TRAVELER, "cash_balance_disagreement", "cash_dispute"], [BUDDY, "route_violation", "route_changed"],
    [TRAVELER, "no_show", "buddy_no_show"], [BUDDY, "no_show", "traveler_no_show"],
    [TRAVELER, "policy_violation", "other"], [TRAVELER, "safety_concern", "other"], [TRAVELER, undefined, "other"], [TRAVELER, "   ", "other"],
    [TRAVELER, "constructor", "other"], [TRAVELER, "toString", "other"], [TRAVELER, "__proto__", "other"], [TRAVELER, { a: 1 }, "other"],
  ] as const) {
    it(`${JSON.stringify(reason)} from the ${reporter === TRAVELER ? "traveller" : "Buddy"} is filed under ${category}`, async () => {
      assert.equal((await post(reporter, `${CANONICAL}/report`, { reason, details: CONTENT })).status, 201);
      const [report] = db.rent_buddy_support_reports!;
      assert.equal(report!.category, category);
      assert.ok(report!.details.includes(CONTENT));
      if (typeof reason === "string" && reason.trim()) assert.ok(report!.details.includes(reason));
    });
  }

  it("a character the database cannot keep does not lose a report", async () => {
    const bad = `he said\0 \ud83d no ${CONTENT}`;
    for (const [path, body, table] of [
      ["/report", { reason: `safety\0`, details: bad }, "rent_buddy_support_reports"],
      ["/support/report", { category: "harassment", details: bad }, "rent_buddy_support_reports"],
      ["/safety/feel-unsafe", { details: bad, "k\0": [bad] }, "rent_buddy_safety_events"],
      ["/safety/end-early", { reason: bad }, "rent_buddy_safety_events"],
    ] as const) {
      db[table] = [];
      const r = await post(TRAVELER, `${CANONICAL}${path}`, body);
      assert.ok(r.status < 300, `${path}: ${r.text}`);
      assert.equal(db[table]!.length, 1, path);
      assert.ok(JSON.stringify(db[table]![0]).includes(`he said \ufffd no ${CONTENT}`), path);
    }
  });

  it("the same character does not keep the words of a report from being checked for a violation", async () => {
    const r = await post(TRAVELER, `${CANONICAL}/report`, { reason: "harassment", details: "he said\0 pay outside \ud83d or else" });
    assert.equal(r.status, 201, r.text);
    assert.deepEqual(db.rent_buddy_policy_flags?.map((f) => [f.source_type, f.reporter_user_id, f.flagged_user_id]), [["report", TRAVELER, BUDDY]]);
  });

  it("a report stored as a dispute by an earlier release is shown to its author only", async () => {
    db.rent_buddy_disputes = [{ id: "d1", booking_id: BOOKING, raised_by: TRAVELER, reason: "harassment", status: "open", created_at: LAST_WEEK }];
    for (const family of FAMILIES) {
      assert.deepEqual((await get(BUDDY, `${family}/dispute`)).body, { dispute: null });
      assert.equal((await get(TRAVELER, `${family}/dispute`)).body.dispute.reason, "harassment");
      assert.equal((await get(STRANGER, `${family}/dispute`)).status, 403);
    }
  });
});

// ── Formal disputes and the event log ────────────────────────────────────────

describe("a formal dispute", () => {
  for (const reason of ["harassment", "policy_violation"]) {
    it(`${reason}: the other person sees an open dispute without the allegation or its author`, async () => {
      assert.equal((await post(TRAVELER, `${CANONICAL}/dispute`, { reason })).status, 200);
      for (const family of FAMILIES) {
        const theirs = (await get(BUDDY, `${family}/dispute`)).body.dispute;
        assert.deepEqual([theirs.status, theirs.reason], ["open", "other"]);
        assert.equal("raised_by" in theirs, false);
        assert.equal((await get(TRAVELER, `${family}/dispute`)).body.dispute.reason, reason);

        const log = await get(BUDDY, `${family}/events`);
        assert.equal(log.body.events[0].event, "dispute_opened");
        assert.deepEqual(log.body.events[0].metadata, { reason: "other" });
        assert.doesNotMatch(log.text, /actor_user_id/);
      }
      const admin = await get(ADMIN, "/api/admin/buddy-reports");
      assert.deepEqual([admin.body.reports[0].raised_by, admin.body.reports[0].reason], [TRAVELER, reason]);
      assert.equal((await get(BUDDY, "/api/admin/buddy-reports")).status, 403);
    });
  }

  it("a settled dispute stays visible to both, with its note", async () => {
    booking().status = "completed";
    db.rent_buddy_disputes = [{ id: "d1", booking_id: BOOKING, raised_by: TRAVELER, reason: "harassment", status: "resolved", resolution_note: "settled by support", resolved_at: LAST_WEEK, created_at: LAST_WEEK }];
    for (const family of FAMILIES) {
      for (const [who, reason] of [[TRAVELER, "harassment"], [BUDDY, "other"]] as const) {
        const { dispute } = (await get(who, `${family}/dispute`)).body;
        assert.deepEqual([dispute.status, dispute.reason, dispute.resolution_note, dispute.resolved_at], ["resolved", reason, "settled by support", LAST_WEEK]);
      }
    }
  });

  // Until 2026-12-18 a report was a row of this table too: open, and newer or older than the real dispute.
  const REPORT = (by: string, at: string) => ({ id: "report", booking_id: BOOKING, raised_by: by, reason: "harassment", status: "open", created_at: at });
  const DISPUTE = { id: "dispute", booking_id: BOOKING, raised_by: TRAVELER, reason: "route_violation", status: "open", created_at: "2026-12-12T00:00:00Z" };
  const MOVED = { id: "m", booking_id: BOOKING, actor_user_id: TRAVELER, event: "dispute_opened", metadata: { reason: "route_violation", dispute_id: "dispute" }, created_at: "2026-12-12T00:00:00Z" };
  const BEFORE = "2026-12-11T00:00:00Z", LATER = "2026-12-13T00:00:00Z";
  for (const by of [TRAVELER, BUDDY]) {
    for (const at of [BEFORE, LATER]) {
      it(`is neither hidden nor replaced by an old report (${by === TRAVELER ? "traveller" : "Buddy"}, ${at === BEFORE ? "older" : "newer"})`, async () => {
        const seenBy = async (who: string) => (await get(who, `${CANONICAL}/dispute`)).body.dispute?.id;
        for (const [status, settled, moved] of [["disputed", "open", MOVED], ["completed", "resolved", MOVED], ["disputed", "open", { ...MOVED, metadata: { reason: "route_violation" } }], ["completed", "resolved", null]] as const) {
          booking().status = status;
          db.rent_buddy_disputes = [REPORT(by, at), { ...DISPUTE, status: settled }];
          db.buddy_booking_events = moved ? [moved] : [];
          for (const who of [TRAVELER, BUDDY]) assert.equal(await seenBy(who), "dispute", `${status} ${moved ? "with" : "without"} its event`);
        }
      });
    }
  }

  it("with no event left, each person reads their own row of the two, and never learns of the other's", async () => {
    booking().status = "disputed";
    db.rent_buddy_disputes = [{ ...DISPUTE, id: "of the traveller" }, { ...DISPUTE, id: "of the Buddy", raised_by: BUDDY, created_at: LATER }];
    for (const rows of [db.rent_buddy_disputes, [...db.rent_buddy_disputes].reverse()]) {
      db.rent_buddy_disputes = rows;
      for (const [who, id] of [[TRAVELER, "of the traveller"], [BUDDY, "of the Buddy"]] as const) assert.equal((await get(who, `${CANONICAL}/dispute`)).body.dispute.id, id);
    }
  });

  it("a booking whose dispute cannot be read does not answer that there is none", async () => {
    for (const table of ["rent_buddy_disputes", "buddy_booking_events"]) {
      unreadable = new Set([table]);
      const r = await get(BUDDY, `${CANONICAL}/dispute`);
      assert.equal(r.status, 500, table);
      assert.equal("dispute" in r.body, false);
    }
  });

  it("the answer to a change request is told to both, with its note", async () => {
    const log = { booking_id: BOOKING, actor_user_id: BUDDY, created_at: LAST_WEEK };
    db.buddy_booking_events = ["change_request_approved", "change_request_declined"].map((event, i) => ({ ...log, id: `${i}`, event, metadata: { change_request_id: "c1", response_note: "half an hour later, please" } }));
    for (const who of [TRAVELER, BUDDY]) {
      const { events } = (await get(who, `${CANONICAL}/events`)).body;
      assert.equal(events.length, 2);
      for (const e of events) assert.equal(e.metadata.response_note, "half an hour later, please");
    }
  });

  it("the reasons the other person must answer are still told, and the log drops internal references", async () => {
    db.buddy_booking_events = [
      { id: "1", event: "no_show_reported", metadata: { reported_by: "traveler", grace_expires_at: LAST_WEEK, safety_event_id: "private-ref" } },
      { id: "2", event: "no_show_escalated", metadata: { reason: "grace_period_expired", dispute_id: "private-ref", raised_by_assumed: true } },
      { id: "3", event: "dispute_opened", metadata: { reason: "cash_balance_disagreement", source: "confirm_cash" } },
      { id: "4", event: "harassment_reported", metadata: { note: CONTENT } },
      { id: "5", event: "buddy_auto_suspended", metadata: { visibility: "admin_only" } },
    ].map((e, i) => ({ booking_id: BOOKING, actor_user_id: TRAVELER, from_status: "a", to_status: "b", created_at: `2026-12-18T00:00:0${i}Z`, ...e }));
    const log = await get(BUDDY, `${FAMILIES[1]}/events`);
    assert.deepEqual(log.body.events.map((e: any) => [e.event, e.metadata]), [
      ["no_show_reported", { reported_by: "traveler", grace_expires_at: LAST_WEEK }],
      ["no_show_escalated", { reason: "grace_period_expired" }],
      ["dispute_opened", { reason: "cash_balance_disagreement", source: "confirm_cash" }],
    ]);
  });

  it("every event the server writes is either listed for the two people or marked for administrators", () => {
    assert.ok(PARTY_BOOKING_EVENTS);
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
    const written = new Set<string>();
    for (const p of ["../routes/rentABuddy.ts", "../routes/rentABuddySpec.ts", "../lib/rentBuddyRequestSweeper.ts"]) {
      for (const m of read(p).matchAll(/\bevent: (?:isBuddyCompleting \? )?"([a-z_]+)"(?: : "([a-z_]+)")?/g)) {
        written.add(m[1]!);
        if (m[2]) written.add(m[2]);
      }
    }
    for (const computed of ["cancelled_by_traveler", "cancelled_by_buddy", "change_request_approved", "change_request_declined",
      "appointment_accept", "appointment_withdraw", "appointment_confirm", "appointment_release", "verified_meetup"]) written.add(computed);
    assert.ok(written.size >= 24, [...written].join());
    assert.deepEqual([...written].filter((e) => !Object.hasOwn(PARTY_BOOKING_EVENTS!, e)), []);
  });
});

// ── What the person reported is told about themselves ────────────────────────

describe("the risk review that follows reports", () => {
  it("is in none of the profile answers", async () => {
    const PRIVATE = /risk_|Auto-elevated|distress|admin_status|trust_score_override/;
    for (const base of ["/api/rent-a-buddy/me/profile", "/api/me/buddy-profile"]) {
      seed();
      const profile = db.rent_buddy_profiles![0]!;
      for (const [from, path, to] of [["active", "/pause", "paused"], ["paused", "/resume", "active"], ["paused", "/submit", "pending"]] as const) {
        Object.assign(profile, { status: from, admin_status: "active" });
        const r = await post(BUDDY, base + path, {});
        assert.equal(r.status, 200, r.text);
        assert.deepEqual([r.body.profile.status, r.body.profile.display_name], [to, "Synthetic Buddy"]);
        assert.doesNotMatch(r.text, PRIVATE);
      }
      assert.doesNotMatch((await get(BUDDY, "/api/rent-a-buddy/me/profile")).text, PRIVATE);
      // There is no second way to make a page: it wrote a status the database does not have.
      const before = JSON.stringify(profile);
      const gone = await fetch(origin + base, { method: "POST", headers: { authorization: `Bearer ${BUDDY}`, "content-type": "application/json" }, body: JSON.stringify({ displayName: "Another Name", city: "Testville", country: "TT" }) });
      assert.deepEqual([gone.status, JSON.stringify(profile)], [404, before]);
    }
  });

  it("is named to the person only when it stops them", async () => {
    const eligibility = async (level: string) => {
      db.rent_buddy_profiles![0]!.risk_review_status = level;
      return (await get(BUDDY, "/api/rent-a-buddy/me/eligibility")).body;
    };
    assert.equal((await eligibility("watch")).riskStatus, "normal");
    assert.equal((await eligibility("limited")).riskStatus, "normal");
    const held = await eligibility("under_review");
    assert.equal(held.riskStatus, "under_review");
    assert.ok(held.reasons.includes("account_under_review"));
  });
});

describe("the booking rows behind the two lists", () => {
  it("carry what the app reads, and no internal column", async () => {
    booking().safety_status = "uncomfortable";
    const app = readFileSync(new URL("../../../../travel-buddy-standalone/src/services/rentABuddy.ts", import.meta.url), "utf8");
    const mapper = /function mapBuddyBookingRow\([\s\S]*?\n}/.exec(app)![0];
    const columns = [...new Set([...mapper.matchAll(/\br\.([a-z_]+)/g)].map((m) => m[1]!))];
    assert.ok(columns.length >= 20, columns.join());
    for (const [who, path, key] of [
      [BUDDY, "/api/me/buddy-requests", "requests"],
      [TRAVELER, "/api/ME/buddy-bookings", "bookings"],
    ] as const) {
      const r = await get(who, path);
      assert.equal(r.status, 200);
      assert.equal(r.body.total, 1);
      const row = r.body[key][0];
      for (const c of columns) {
        assert.ok(c in row, `${path} lost ${c}`);
      }
      assert.doesNotMatch(r.text, /safety_status|uncomfortable|private/);
    }
  });
});

describe("the shared distress check-in deadline", () => {
  for (const [scenario, elapsed, expected] of [
    ["early timeout", 1499, 1500],
    ["late timeout", 1640, 1360],
    ["quick answer", 75, 2925],
  ] as const) {
    it(`budgets the storage wait for ${scenario}`, async (t) => {
      const { alertOnDistress } = await import("../lib/rentBuddyDistress.js");
      let clock = 0;
      const waits: number[] = [];
      const targets: unknown[] = [];
      t.mock.method(performance, "now", () => clock);
      t.mock.method(globalThis, "setTimeout", (fire: () => void, ms: number) => {
        waits.push(ms);
        if (waits.length === 1 && scenario !== "quick answer") queueMicrotask(fire);
        return undefined;
      });
      const lookup = {
        select: () => lookup, eq: () => lookup,
        maybeSingle() {
          clock += elapsed;
          return scenario === "quick answer" ? { data: { user_id: BUDDY }, error: null } : new Promise(() => {});
        },
      };
      const fake = { from: (table: string) => table === "rent_buddy_profiles" ? lookup : {
        insert(row: { target_user_id: unknown }) {
          targets.push(row.target_user_id);
          return { error: { code: "23505" } }; // stored already, no follow-up delivery
        },
      } };
      await alertOnDistress(fake as any, { error() {} }, {
        bookingId: BOOKING, booking: { traveler_id: TRAVELER, buddy_id: PROFILE },
        actorId: TRAVELER, type: "uncomfortable", response: null,
      });
      assert.deepEqual(waits, [1500, expected]);
      assert.deepEqual(targets, [scenario === "quick answer" ? BUDDY : null]);
    });
  }
});
