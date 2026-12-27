/**
 * The emergency alert of the Buddy's Safety Tools names the right session.
 *
 * Until 2026-12-23 GET /rent-a-buddy/me/requests never returned a running session.
 * The app looked for one, found none, and sent nothing, or it sent the alert about
 * a meeting of next week. The app's tests did not see it: their stand-in returned
 * what the real server never did.
 *
 *   C  the app's own choice (rentABuddySafetyBooking.ts) over the answers of the real router;
 *   P  the ONE rule: the app and the server choose the same, over every status, time and pair of bookings;
 *   Z  bookings whose time zone is known or not, for phones east and west of UTC;
 *   O  an installed older app, which looks for "in_progress" and then "scheduled";
 *   F  the stand-in of the app's tests answers exactly as the router does;
 *   A  the one route for every alert of the app;
 *   R  an alert that names another booking while a session is running: a chosen one stays, a guess may give way;
 *   S  bookings in the states that the routes really leave them in;
 *   N  who is told, and who must not be;
 *   E  the emergency phrase: the same rule, an alert is never lost because of a read;
 *   W  a database without migration 4202, as production is now: the session of now is found, the list opens and the administrators are told all the same.
 *
 * The routers run over an in-memory store that applies every filter. All data is synthetic.
 *
 * Run: node --import tsx/esm --test src/test/rentBuddySafetyBookingContract.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { describeSafetyBooking, hasBegun, isOfNow, pickSafetyBooking, rankSafetyBookings, type SafetyListBooking } from "../../../../travel-buddy-standalone/src/services/rentABuddySafetyBooking.ts";
import { ALL_BOOKING_STATUSES, buddyRequestsAnswer, safetyAlertAbout, type BuddyRequestRow } from "../../../../travel-buddy-standalone/src/__fixtures__/buddyRequestsAnswer.ts";

const BUDDY = "22222222-2222-4222-8222-222222222222", TRAVELER = "11111111-1111-4111-8111-111111111111";
const PROFILE = "55555555-5555-4555-8555-555555555555", NOBODY = "33333333-3333-4333-8333-333333333333";
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

type Row = Record<string, any>;
let db: Record<string, Row[]>;
/** Tables whose reads fail, whose reads never answer, and whose writes fail. */
let unreadable: Set<string>, silent: Set<string>, refuse: Set<string>;
/** Tables answered by an empty 404, which supabase-js gives as neither data nor an error; and what a read that names a column of 4202 is refused with. */
let hollow: Set<string>, before4202: Row | null, bookingReads: string[] = [];
let serial = 0;
/** The longest list of ids in one read: an address holds about 150. */
let longest = 0;
/** What was read of the alerts: how many answers, and how many letters in all of them. */
let reads = 0, letters = 0;

function from(table: string): any {
  let op: "select" | "insert" | "update" = "select", payload: any, columns: string | null = null, max = Infinity, skip = 0, head = false;
  const filters: Array<(r: Row) => boolean> = [], orders: Array<[string, boolean]> = [];
  const keep = (f: (r: Row) => boolean) => { filters.push(f); return b; };
  const settle = (one: boolean) => {
    const rows = (db[table] ??= []), failed = op === "select" ? unreadable.has(table) : refuse.has(table);
    if (failed) return { data: null, error: { code: "57014", message: "synthetic failure" }, count: null };
    if (op === "select" && hollow.has(table)) return { data: null, error: null, count: null, status: 204 };
    if (op === "select" && table === "rent_buddy_bookings") { bookingReads.push(columns ?? ""); if (before4202 && /rab_/.test(columns ?? "")) return { data: null, error: before4202, count: null }; }
    if (op === "insert") {
      const added = (Array.isArray(payload) ? payload : [payload]).map((p: Row) => ({ id: `row-${++serial}`, created_at: new Date(Date.now()).toISOString(), ...p }));
      rows.push(...added);
      return { data: one ? added[0] : added, error: null, count: null };
    }
    let hit = rows.filter((r) => filters.every((f) => f(r)));
    if (op === "update") for (const r of hit) Object.assign(r, payload);
    for (const [c, up] of [...orders].reverse()) hit = [...hit].sort((x, y) => (x[c] < y[c] ? -1 : x[c] > y[c] ? 1 : 0) * (up ? 1 : -1));
    const all = hit.length;
    hit = hit.slice(skip, skip + max);
    // Only the columns that were asked for, as PostgREST answers.
    const value = (r: Row, path: string) => path.split("->").reduce((at: any, key) => at?.[key] ?? null, r);
    const out = hit.map((r) => (!columns || /[*(]/.test(columns) ? { ...r } : Object.fromEntries(columns.split(",").map((c) => c.trim().split(":")).map(([name, path]) => [name, value(r, path ?? name!)]))));
    if (table === "rent_buddy_safety_events" && op === "select") { reads += 1; if (!head) letters += JSON.stringify(out).length; }
    return { data: one ? out[0] ?? null : out, error: null, count: all };
  };
  const answer = (one: boolean): Promise<any> => (op === "select" && silent.has(table) ? new Promise(() => {}) : Promise.resolve(settle(one)));
  const b: any = {
    select: (c = "*", how?: { head?: boolean }) => { columns = c; head = how?.head ?? false; return b; },
    insert: (p: any) => { op = "insert"; payload = p; return b; },
    update: (p: any) => { op = "update"; payload = p; return b; }, delete: () => keep(() => false),
    eq: (c: string, v: any) => keep((r) => r[c] === v), neq: (c: string, v: any) => keep((r) => r[c] !== v),
    in: (c: string, v: any[]) => { longest = Math.max(longest, v.join(",").length); const all = new Set(v); return keep((r) => all.has(r[c])); }, is: (c: string, v: any) => keep((r) => (r[c] ?? null) === v),
    // SQL: a comparison with null is never true.
    gte: (c: string, v: any) => keep((r) => r[c] != null && r[c] >= v), lte: (c: string, v: any) => keep((r) => r[c] != null && r[c] <= v),
    gt: (c: string, v: any) => keep((r) => r[c] != null && r[c] > v), lt: (c: string, v: any) => keep((r) => r[c] != null && r[c] < v),
    not: (c: string, how: string, v: any) => {
      if (how !== "in") return b;
      longest = Math.max(longest, v.length); const all = new Set(v.slice(1, -1).split(","));
      return keep((r) => r[c] != null && !all.has(r[c]));
    },
    contains: () => b,
    // The forms this lane uses: "x.is.null,x.neq.v", "x.is.null,x.not.in.(a,b)" and the cursor.
    or: (text: string) => {
      const cursor = /^created_at\.lt\.([^,]+),and\(created_at\.eq\.[^,]+,id\.lt\.([^)]+)\)$/.exec(text);
      if (cursor) return keep((r) => r.created_at < cursor[1]! || (r.created_at === cursor[1] && r.id < cursor[2]!));
      const m = /^(\w+)\.is\.null,\1\.(?:neq\.([^,()]+)|not\.in\.\(([^()]*)\))$/.exec(text);
      if (!m) return b;
      longest = Math.max(longest, text.length);
      return keep((r) => r[m[1]!] == null || (m[2] ? r[m[1]!] !== m[2] : !m[3]!.split(",").includes(r[m[1]!])));
    },
    order: (c: string, o?: { ascending?: boolean }) => { orders.push([c, o?.ascending ?? true]); return b; },
    limit: (n: number) => { max = n; return b; }, range: (from: number, to: number) => { skip = from; max = to - from + 1; return b; },
    maybeSingle: () => answer(true), single: () => answer(true),
    then: (ok: any, no: any) => answer(false).then(ok, no),
  };
  return b;
}
const client: any = {
  from, rpc: async () => ({ data: null, error: { code: "PGRST202", message: "no such function" } }),
  auth: { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) },
};

let server: Server, origin: string;
before(async () => {
  const { default: router } = await import("../routes/rentABuddy.js"), { default: spec } = await import("../routes/rentABuddySpec.js"), { default: alerts } = await import("../routes/rentABuddySafetyAlerts.js");
  const app = express();
  app.use(express.json({ limit: "256kb" })); // as in app.ts
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use("/api", router); app.use("/api", spec); app.use("/api", alerts);
  server = createServer(app); server.keepAliveTimeout = 0; // no limit: the long cases of P ask nothing for minutes (over 5 on a busy computer), and the next request uses the same connection
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.close(); _clearTestClient(); _setTestServiceClient(null as any); });
beforeEach(() => {
  unreadable = new Set(); silent = new Set(); refuse = new Set(); hollow = new Set(); before4202 = null; bookingReads = []; longest = 0; reads = 0; letters = 0;
  db = {
    feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }],
    profiles: [[BUDDY, "Bo"], [TRAVELER, "Tess"], [NOBODY, "Nils"]].map(([id, name]) => ({ id, display_name: name, role: "user", account_status: "active" })), profile_privacy_settings: [BUDDY, TRAVELER, NOBODY].map((user_id) => ({ user_id, show_real_name: true })),
    rent_buddy_profiles: [{ id: PROFILE, user_id: BUDDY }], rent_buddy_bookings: [], rent_buddy_safety_events: [],
  };
  _setTestClient(client, true); _setTestServiceClient(client);
});
async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${origin}/api/rent-a-buddy${path}`, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json() as any };
}

const iso = (ms: number) => new Date(ms).toISOString();
/** A booking whose booked start is `from` milliseconds from now, on the clock of this machine, as the app reads it. */
function booking(id: string, status: string, startsIn: number, over: Partial<BuddyRequestRow> = {}): BuddyRequestRow {
  const at = new Date(Date.now() + startsIn), two = (n: number) => String(n).padStart(2, "0");
  return {
    id, status, bookingDate: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`, startTime: `${two(at.getHours())}:${two(at.getMinutes())}:00`,
    durationH: 3, startedAt: null, completedAt: null, updatedAt: iso(Date.now() - HOUR), travelerId: TRAVELER, travelerName: "Tess", ...over,
  };
}
const started = (ago: number) => ({ startedAt: iso(Date.now() - ago) });
const ended = (ago: number, startedAgo = ago + 2 * HOUR) => ({ startedAt: iso(Date.now() - startedAgo), completedAt: iso(Date.now() - ago) });
/** It had been accepted, and was cancelled so long ago. */
const cancelled = (ago: number) => ({ confirmedAt: iso(Date.now() - 2 * DAY), cancelledAt: iso(Date.now() - ago) });
/** `where`: what is known of the time zone. By itself it is the one of this machine, which is also the phone. */
function store(rows: BuddyRequestRow[], where: Row = { rab_zone: new Intl.DateTimeFormat().resolvedOptions().timeZone }): void {
  db.rent_buddy_bookings = rows.map((b) => ({
    id: b.id, buddy_id: PROFILE, traveler_id: b.travelerId, status: b.status, booking_date: b.bookingDate, start_time: b.startTime, duration_h: b.durationH,
    started_at: b.startedAt, completed_at: b.completedAt, updated_at: b.updatedAt, confirmed_at: b.confirmedAt ?? null, cancelled_at: b.cancelledAt ?? null, created_at: iso(Date.now() - DAY), safety_status: "normal",
    city: null, rab_starts_at: null, rab_zone: null, group_lead_id: null, ...where,
  }));
}
async function list(rows: BuddyRequestRow[], where?: Row, ask = "/me/requests?old=1"): Promise<SafetyListBooking[]> {
  store(rows, where);
  const r = await call(BUDDY, "GET", ask);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.requests;
}
/** A booking in an answer: as it is stored, with the other person. */
function said(id: string, kind: string | null, person: string | null = "Tess"): Row {
  const b = db.rent_buddy_bookings!.find((r) => r.id === id)!;
  return { bookingId: id, kind, status: b.status, date: b.booking_date, startTime: b.start_time, endedAt: b.completed_at, person };
}
const picked = async (rows: BuddyRequestRow[]) => { const p = pickSafetyBooking(await list(rows), Date.now()); return p && [p.booking.id, p.kind]; };

describe("C the choice of the app over the answers of the real router", () => {
  const NEXT_WEEK = () => booking("next-week", "scheduled", 7 * DAY);
  /** What each status is alone, when its time is now and a session that ended did so five minutes ago. */
  const ALONE: Record<(typeof ALL_BOOKING_STATUSES)[number], string | null> = {
    pending: null, requested: null, confirmed: "now", scheduled: "now", in_progress: "running",
    completed_pending_traveler_confirmation: "ended", completed: "ended", disputed: "ended", no_show_pending: "now",
    cancelled: null, cancelled_by_traveler: null, cancelled_by_buddy: null, declined: null, expired: null,
  };
  for (const status of ALL_BOOKING_STATUSES) {
    it(`${status}: alone, and next to a booking of next week`, async () => {
      const facts = status === "in_progress" ? started(HOUR) : ALONE[status] === "ended" ? ended(5 * MIN) : {};
      const it = booking("now", status, -HOUR, facts);
      assert.deepEqual(await picked([it]), ALONE[status] && ["now", ALONE[status]]);
      assert.deepEqual(await picked([NEXT_WEEK(), it]), ALONE[status] ? ["now", ALONE[status]] : ["next-week", "next"]);
    });
  }

  it("the running session comes first, whatever else there is", async () => {
    const running = booking("running", "in_progress", 0, started(5 * MIN));
    const others = [booking("today", "scheduled", 30 * MIN), booking("over", "completed", -3 * HOUR, ended(MIN)), booking("asked", "requested", 0), NEXT_WEEK()];
    assert.deepEqual(await picked([...others, running]), ["running", "running"]);
    // Its booked day can be over (past midnight) or not here yet (another time zone, an early start).
    for (const day of [-DAY, DAY]) assert.deepEqual(await picked([...others, booking("running", "in_progress", day, started(5 * MIN))]), ["running", "running"]);
  });
  it("just before the start and after a late start it is the meeting of now, not the earlier or the later one", async () => {
    for (const startsIn of [20 * MIN, -40 * MIN]) {
      assert.deepEqual(await picked([booking("yesterday", "scheduled", -DAY), booking("tomorrow", "scheduled", DAY), booking("now", "scheduled", startsIn)]), ["now", startsIn > 0 ? "near" : "now"]);
    }
  });
  it("a session that ended a moment ago comes before the next one; hours later the meeting of now does", async () => {
    assert.deepEqual(await picked([booking("next", "scheduled", HOUR), booking("over", "completed", -2 * HOUR, ended(10 * MIN))]), ["over", "ended"]);
    assert.deepEqual(await picked([booking("next", "scheduled", HOUR), booking("over", "completed", -6 * HOUR, ended(3 * HOUR))]), ["next", "near"]);
    assert.deepEqual(await picked([NEXT_WEEK(), booking("over", "completed", -6 * HOUR, ended(3 * HOUR))]), ["over", "today"]);
  });
  it("a running session whose cash was flagged has no end of its own, and is still the running one, an hour after the flag too", async () => {
    for (const flagged of [MIN, HOUR]) assert.deepEqual(await picked([NEXT_WEEK(), booking("disputed", "disputed", -HOUR, { ...started(2 * HOUR), updatedAt: iso(Date.now() - flagged) })]), ["disputed", "running"]);
  });
  it("a session that nobody closed for three weeks comes after every meeting of now, and after one that has just ended", async () => {
    const old = booking("old", "in_progress", -21 * DAY, started(21 * DAY));
    assert.deepEqual(await picked([old]), ["old", "open"]);
    for (const [it, kind] of [
      [booking("it", "in_progress", -HOUR, started(HOUR)), "running"], [booking("it", "scheduled", -HOUR), "now"], [booking("it", "completed", -3 * HOUR, ended(5 * MIN)), "ended"],
      [booking("it", "scheduled", HOUR), "near"], [booking("it", "completed", -6 * HOUR, ended(3 * HOUR)), "today"],
    ] as const) assert.deepEqual(await picked([old, it]), ["it", kind]);
    // Added time is part of the length: the session is running as long as that and four hours more.
    for (const [hours, kind] of [[3, "open"], [6, "running"]] as const) assert.deepEqual(await picked([booking("long", "in_progress", -9 * HOUR, { ...started(9 * HOUR), durationH: hours })]), ["long", kind]);
  });
  it("in the second half of a meeting nobody started it is still that one, not the next traveller", async () => {
    assert.deepEqual(await picked([booking("next", "scheduled", 30 * MIN), booking("now", "scheduled", -2.75 * HOUR)]), ["now", "now"]);
  });
  it("while a change of the booking is pending nothing changes: the status stays, the request is another row", async () => {
    db.rent_buddy_booking_change_requests = [{ id: "cr", booking_id: "now", status: "pending" }];
    assert.deepEqual(await picked([NEXT_WEEK(), booking("now", "scheduled", 10 * MIN)]), ["now", "near"]);
    assert.deepEqual(await picked([NEXT_WEEK(), booking("now", "in_progress", 10 * MIN, started(MIN))]), ["now", "running"]);
  });
  it("a booking of an earlier day that nobody started is nothing of now", async () => {
    assert.deepEqual(await picked([booking("old", "scheduled", -20 * DAY)]), null);
    assert.deepEqual(await picked([booking("old", "scheduled", -20 * DAY), NEXT_WEEK()]), ["next-week", "next"]);
    assert.equal(hasBegun({ booking: NEXT_WEEK(), kind: "next" }), false);
  });
  it("the traveller is named once the Buddy has accepted, and a name that cannot be read hides no booking", async () => {
    const rows = [booking("asked", "requested", DAY), booking("running", "in_progress", 0, started(MIN))];
    assert.deepEqual((await list(rows)).map((b) => [b.id, b.travelerName]), [["running", "Tess"], ["asked", null]]);
    const tess = db.profiles!.find((p) => p.id === TRAVELER)!;
    Object.assign(tess, { display_name: null, handle: "tess_t" }); // a handle is no name, so it comes with its @ (291)
    assert.deepEqual((await list(rows)).map((b) => b.travelerName), ["@tess_t", null]);
    assert.equal((await call(BUDDY, "POST", "/safety/alert", BUTTON)).body.about.person, "@tess_t");
    const { buddySafetyBookings } = await import("../lib/rentBuddySessionNow.js"); // the router asks profiles for the account too
    for (const how of [unreadable, silent]) {
      how.add("profiles");
      const at = Date.now(), r = await buddySafetyBookings(client, undefined, PROFILE);
      assert.deepEqual([r.data.map((b) => b.id), r.error, r.names.size], [["running", "asked"], null, 0]);
      assert.ok(Date.now() - at < 1_300);
      how.clear();
    }
  });
  it("the two of a session are told each other's stored name only by the choice of the other one", async () => {
    const rows = [booking("running", "in_progress", 0, started(MIN))], set = db.profile_privacy_settings!;
    for (const p of db.profiles!) p.handle = `${p.display_name.toLowerCase()}_h`;
    const people = async () => {
      const [listed] = await list(rows);
      return [listed!.travelerName, (await call(BUDDY, "POST", "/safety/alert", BUTTON)).body.about.person, (await call(TRAVELER, "POST", "/safety/alert", BUTTON)).body.about.person];
    };
    assert.deepEqual(await people(), ["Tess", "Tess", "Bo"]);
    set.find((r) => r.user_id === TRAVELER)!.show_real_name = false;
    assert.deepEqual(await people(), ["@tess_h", "@tess_h", "Bo"]);
    set.length = 0; // nobody chose anything: the name stays hidden
    assert.deepEqual(await people(), ["@tess_h", "@tess_h", "@bo_h"]);
    db.profile_privacy_settings = [BUDDY, TRAVELER].map((user_id) => ({ user_id, show_real_name: true }));
    for (const how of [unreadable, silent]) { // a choice that cannot be read shows no name, and the handle still comes
      how.add("profile_privacy_settings");
      assert.deepEqual(await people(), ["@tess_h", "@tess_h", "@bo_h"]);
      how.clear();
    }
  });
  it("bookings that cannot be read are an error, never a list without them", async () => {
    unreadable.add("rent_buddy_bookings");
    assert.equal((await call(BUDDY, "GET", "/me/requests")).status, 500);
  });
});

const listAs = list;
describe("P one rule, for the app and for the server", () => {
  /** Where the booked time is, and what has happened. Each with every status. */
  const WHEN = [-21 * DAY, -30 * HOUR, -6 * HOUR, -2.75 * HOUR, -HOUR, HOUR, 3 * HOUR, 7 * DAY];
  const FACTS: Array<() => Partial<BuddyRequestRow>> = [() => ({}), () => started(HOUR), () => started(8 * HOUR), () => started(21 * DAY), () => ended(5 * MIN), () => ended(3 * HOUR), () => ended(30 * HOUR),
    // Decided today without an end of its own; past its end; cancelled a moment ago and long ago.
    () => ({ ...started(26 * HOUR), updatedAt: iso(Date.now() - MIN) }), () => ({ ...started(3.5 * HOUR), confirmedAt: iso(Date.now() - 2 * DAY) }), () => cancelled(HOUR), () => cancelled(9 * HOUR),
    // End pressed a day late, and a session that ended forty minutes ago.
    () => ended(5 * MIN, 26 * HOUR), () => ended(40 * MIN)];
  const every = ALL_BOOKING_STATUSES.flatMap((status) => WHEN.flatMap((at) => FACTS.map((facts, f) => ({ status, at, facts, name: `${status} at ${at / HOUR} h, facts ${f}` }))));
  const lib = () => import("../lib/rentBuddySessionNow.js");
  /** What the app takes from the server's list, and what the server finds by itself. */
  async function both(rows: BuddyRequestRow[]) {
    const { buddySafetyBookings, placeAlert } = await lib();
    store(rows);
    const { data } = await buddySafetyBookings(client, undefined, PROFILE), at = Date.now();
    const listed = data.map((d) => rows.find((b) => b.id === d.id)!), app = pickSafetyBooking(listed, at), ranked = rankSafetyBookings(listed, at);
    assert.deepEqual(listed.slice(0, ranked.length).map((b) => b.id), ranked.map(({ booking: b }) => b.id), "the order of the list is the order of the rule");
    // The app has no booking to name when there is only a cancelled one, and never names one of a later time.
    const names = app && app.kind !== "next" ? app : null, maybe = app?.others ?? ranked.filter((b) => b.kind === "cancelled");
    const expected = { id: names?.booking.id, kind: names?.kind, certain: !!names?.certain, others: maybe.map((o) => [o.booking.id, o.kind]) };
    for (const who of [BUDDY, TRAVELER]) {
      const { first, certain, others } = await placeAlert(client, undefined, who);
      assert.deepEqual({ id: first?.row.id, kind: first?.kind, certain, others: others.map((o) => [o.row.id, o.kind]) }, expected);
    }
    // A guess gives way to the first of the rule when that is a meeting of now and the guess is none, or when it was cancelled. A chosen one never.
    const guess = rows[0]!, kind = ranked.find(({ booking: b }) => b.id === guess.id)?.kind;
    const stays = !guess.status.startsWith("cancelled") && ((!!kind && isOfNow(kind)) || !(app && isOfNow(app.kind)));
    const guessed = await placeAlert(client, undefined, BUDDY, { id: guess.id });
    assert.deepEqual([guessed.first?.row.id, guessed.moved], stays ? [guess.id, false] : [names?.booking.id, true]);
    const itself = rankSafetyBookings([guess], at)[0]?.kind; // also one that ended too long ago for the list
    const chosen = await placeAlert(client, undefined, BUDDY, { id: guess.id, chosen: true });
    assert.deepEqual([chosen.first?.row.id, chosen.first?.kind, chosen.certain, chosen.about.chosen, chosen.about.kind], [guess.id, itself, true, true, itself]);
    return app;
  }
  it("every status at every time, alone", async () => {
    for (const one of every) await both([booking("a", one.status, one.at, one.facts())]).catch((err) => { throw new Error(one.name, { cause: err }); });
  });
  it("every pair of statuses and times", { timeout: 240_000 }, async () => {
    // One for each place a booking can have, and those that have none: each of them beside every other booking.
    const beside = [["in_progress", -HOUR, 1], ["disputed", -HOUR, 1], ["scheduled", -HOUR, 0], ["completed", -HOUR, 4], ["scheduled", HOUR, 0], ["no_show_pending", -6 * HOUR, 0], ["completed", -6 * HOUR, 5], ["in_progress", -21 * DAY, 3],
      ["confirmed", 7 * DAY, 0], ["requested", HOUR, 0], ["cancelled", -HOUR, 0], ["in_progress", -3.5 * HOUR, 8], ["cancelled_by_traveler", -HOUR, 9], ["completed", -2.75 * HOUR, 12]] as const;
    let pairs = 0;
    for (const one of every) for (const [status, at, f] of beside) {
      await both([booking("a", one.status, one.at, one.facts()), booking("b", status, at, FACTS[f]!())]).catch((err) => { throw new Error(`${one.name} beside ${status} at ${at / HOUR} h`, { cause: err }); });
      pairs += 1;
    }
    assert.equal(pairs, 14 * 8 * 13 * 14);
  });
  it("a session is over at its end, or without one at its last change, but never later than its length", async () => {
    // resolve-dispute writes `completed` and `updated_at`, and no end.
    const yesterday = booking("yesterday", "completed", -26 * HOUR, { ...started(26 * HOUR), updatedAt: iso(Date.now() - 5 * MIN) }), soon = booking("soon", "scheduled", 10 * MIN);
    const app = (await both([yesterday, soon]))!;
    assert.deepEqual([app.booking.id, app.others.map((o) => [o.booking.id, o.kind])], ["soon", [["yesterday", "today"]]]);
    // One that was closed early without an end really ended a moment ago.
    assert.deepEqual((await both([booking("early", "completed", -HOUR, { ...started(HOUR), updatedAt: iso(Date.now() - 5 * MIN) })]))!.kind, "ended");
  });
  it("End pressed more than four hours after the length is no end: the session ended at its length, and nobody is told that it ended just now", async () => {
    const yesterday = booking("yesterday", "completed", -26 * HOUR, ended(5 * MIN, 26 * HOUR)), soon = booking("soon", "scheduled", 10 * MIN);
    const app = (await both([yesterday, soon]))!;
    assert.deepEqual([app.booking.id, app.others.map((o) => [o.booking.id, o.kind])], ["soon", [["yesterday", "today"]]]);
    assert.deepEqual(await both([yesterday, booking("running", "in_progress", -HOUR, started(HOUR))]).then((a) => [a!.booking.id, a!.certain]), ["running", true]);
    for (const status of ["completed_pending_traveler_confirmation", "disputed"]) assert.equal((await both([{ ...yesterday, status }]))!.kind, "today", status);
    store([yesterday]);
    assert.equal((await call(BUDDY, "POST", "/safety/alert", BUTTON)).body.about.endedAt, null);
    assert.equal(describeSafetyBooking({ booking: yesterday, kind: "today" }).endsWith("which is over"), true);
    // Up to four hours over the length it is the end.
    assert.equal((await both([booking("long", "completed", -6 * HOUR, ended(5 * MIN, 6 * HOUR))]))!.kind, "ended");
    assert.equal((await both([booking("longer", "completed", -7.5 * HOUR, ended(5 * MIN, 7.5 * HOUR))]))!.kind, "today"); // of three hours
  });
  it("what was cancelled in its booked time is never named by itself, and is offered; one that was never accepted is not", async () => {
    const gone = booking("gone", "cancelled_by_buddy", -HOUR, cancelled(10 * MIN));
    assert.equal(await both([gone]), null);
    const [other] = (await both([booking("soon", "scheduled", HOUR), gone]))!.others;
    assert.deepEqual([other!.booking.id, other!.kind], ["gone", "cancelled"]);
    for (const nothing of [booking("a", "cancelled_by_buddy", -HOUR, { ...cancelled(10 * MIN), confirmedAt: null }), booking("a", "cancelled_by_buddy", -HOUR, cancelled(5 * HOUR)), booking("a", "cancelled_by_buddy", HOUR, cancelled(MIN))]) {
      assert.deepEqual((await both([booking("soon", "scheduled", HOUR), nothing]))!.others, []);
    }
    // An app that does not know the rule does not get it.
    assert.deepEqual((await list([gone], undefined, "/me/requests")).length, 0);
  });
  it("is certain only with one meeting of now, and says which others it may be", async () => {
    const running = () => booking("running", "in_progress", -HOUR, started(HOUR)), over = () => booking("over", "completed", -3 * HOUR, ended(5 * MIN)), near = () => booking("near", "scheduled", HOUR), old = () => booking("old", "in_progress", -21 * DAY, started(21 * DAY));
    const late = () => booking("late", "in_progress", -3.5 * HOUR, started(3.5 * HOUR)), flagged = () => booking("flagged", "disputed", -HOUR, started(HOUR)), gone = () => booking("gone", "cancelled_by_traveler", -HOUR, cancelled(10 * MIN));
    const overdue = () => booking("overdue", "in_progress", -6 * HOUR, started(6 * HOUR)), since = () => booking("since", "completed", -2.5 * HOUR, ended(35 * MIN)), earlier = () => booking("earlier", "completed", -9 * HOUR, ended(4 * HOUR, 9 * HOUR));
    for (const [rows, certain, others] of [
      // Past its booked end, by its length or by the clock, or flagged: the next one may have begun.
      [[late()], true, []], [[late(), near()], false, ["near"]], [[flagged()], true, []], [[flagged(), near()], false, ["near"]],
      [[booking("slow", "in_progress", -3.25 * HOUR, started(HOUR)), near()], false, ["near"]],
      [[booking("long", "in_progress", -3.5 * HOUR, { ...started(3.5 * HOUR), durationH: 5 }), near()], true, []], // added time is part of it
      [[running(), gone()], true, []], [[over(), gone()], false, ["gone"]], [[near(), gone()], false, ["gone"]],
      [[running()], true, []], [[running(), near(), old()], true, []], [[running(), over()], false, ["over"]], [[over()], true, []], [[over(), near()], false, ["near"]],
      [[near()], false, []], [[old()], false, []], [[near(), old()], false, ["old"]],
      // A session that ended after the first one was to be over, and one that ended before that.
      [[overdue(), since()], false, ["since"]], [[{ ...overdue(), status: "disputed" }, since()], false, ["since"]], [[overdue(), earlier()], true, []], [[running(), since()], true, []],
    ] as Array<[BuddyRequestRow[], boolean, string[]]>) {
      const app = (await both(rows))!;
      assert.deepEqual([app.booking.id, app.certain, app.others.map((o) => o.booking.id)], [rows[0]!.id, certain, others]);
    }
  });
});

describe("Z time zones", () => {
  const own = process.env.TZ;
  after(() => { if (own === undefined) delete process.env.TZ; else process.env.TZ = own; });
  const PHONES: Array<[string, string]> = [["America/New_York", "New York"], ["Pacific/Honolulu", "Honolulu"], ["Asia/Tokyo", "Tokyo"], ["Europe/Paris", "Paris"]];
  const older = (rows: SafetyListBooking[]) => (rows.find((b) => b.status === "in_progress") ?? rows.find((b) => b.status === "scheduled"))?.id;
  const two = () => [booking("evening", "scheduled", 5 * HOUR), booking("now", "scheduled", -HOUR)];
  for (const [zone, city] of PHONES) {
    it(`${zone}: of two meetings on one day an older app and the server find the one of now, by the instant, the zone, the city or no zone at all`, async () => {
      process.env.TZ = zone;
      for (const where of [{ rab_zone: zone }, { city }, {}]) {
        const rows = await list(two(), where, "/me/requests");
        assert.equal(older(rows), "now", JSON.stringify(where));
        assert.equal(pickSafetyBooking(rows, Date.now())!.booking.id, "now");
        // Without any zone the server is not sure, unless the app says how its clock runs.
        const { placeAlert } = await import("../lib/rentBuddySessionNow.js"), offset = -new Date().getTimezoneOffset();
        assert.deepEqual([(await placeAlert(client, undefined, BUDDY)).first!.row.id, (await placeAlert(client, undefined, BUDDY, {}, { offset })).certain], ["now", true]);
        const known = rows.find((b) => b.id === "now")!.startsAt != null;
        assert.equal((await placeAlert(client, undefined, BUDDY)).certain, known);
        if ("rab_zone" in where || Object.keys(where).length === 0) assert.equal(known, "rab_zone" in where);
      }
      // The stored instant counts more than the date and the hour.
      store([booking("wrong-day", "scheduled", -DAY)], { rab_starts_at: iso(Date.now() - HOUR) });
      assert.deepEqual((await call(BUDDY, "POST", "/safety/alert", BUTTON)).body.about, { ...said("wrong-day", "now"), certain: true, others: [] });
    });
  }
  it("a booking without an hour is never certain", async () => {
    const p = pickSafetyBooking(await list([booking("some-time", "scheduled", 0, { startTime: null })]), Date.now())!;
    assert.deepEqual([p.booking.id, p.kind, p.certain], ["some-time", "near", false]);
  });
});

describe("O an installed older app", () => {
  const older = (rows: SafetyListBooking[]) => (rows.find((b) => b.status === "in_progress") ?? rows.find((b) => b.status === "scheduled") ?? null)?.id;
  it("finds the running session, and before it the meeting of now rather than an old one", async () => {
    const week = booking("next-week", "scheduled", 7 * DAY), old = booking("old", "scheduled", -20 * DAY);
    const list = (rows: BuddyRequestRow[], where?: Row) => listAs(rows, where, "/me/requests"); // it does not say that it knows old sessions
    assert.equal(older(await list([week, old, booking("running", "in_progress", 0, started(MIN))])), "running");
    assert.equal(older(await list([week, old, booking("now", "scheduled", 10 * MIN)])), "now");
    assert.equal(older(await list([booking("over", "completed", -3 * HOUR, ended(MIN))])), undefined);
    // It takes any session that reads as in progress. One that nobody closed is left out while there is a meeting it could take.
    const open = booking("open", "in_progress", -21 * DAY, started(21 * DAY));
    assert.equal(older(await list([open, week, booking("now", "scheduled", -HOUR)])), "now");
    assert.equal(older(await list([open, booking("running", "in_progress", 0, started(MIN))])), "running");
    assert.equal(older(await list([open, week])), "open"); // else it would find nothing, and send no alert
  });
});

describe("F the stand-in of the app's tests", () => {
  it("answers as the router does, for every status, in the same order", async () => {
    const rows = ALL_BOOKING_STATUSES.flatMap((status, i) => [
      booking(`${status}-near`, status, (i + 1) * 20 * MIN * (i % 2 ? 1 : -1), ["in_progress", "disputed"].includes(status) ? started((i + 1) * MIN) : /^completed/.test(status) ? ended((i + 1) * MIN) : /^cancelled/.test(status) ? cancelled(i * MIN) : {}),
      ...(status === "disputed" ? [booking("missed", status, 90 * MIN), booking("missed-long-ago", status, -9 * DAY)] : []),
      booking(`${status}-far`, status, (i + 3) * DAY * (i % 2 ? -1 : 1), /^completed|disputed/.test(status) ? ended(4 * DAY) : status === "in_progress" ? started(DAY) : {}),
    ]);
    const real = await list(rows), fields = Object.keys(rows[0]!) as Array<keyof BuddyRequestRow>, went = real.filter((b) => b.status.startsWith("cancelled"));
    assert.deepEqual(went.map((b) => [!!b.confirmedAt, !!b.cancelledAt]), [[true, true], [true, true], [true, true]]);
    assert.ok(real.length > 10);
    const same = (b: any) => Object.fromEntries([...fields, "confirmedAt", "cancelledAt"].map((f) => [f, b[f] ?? null]));
    assert.deepEqual(real.map(same), buddyRequestsAnswer(rows, Date.now()).requests.map(same));
    const old = await list(rows, undefined, "/me/requests");
    assert.deepEqual(old.map((b) => b.id), buddyRequestsAnswer(rows, Date.now(), false).requests.map((b) => b.id));
    assert.equal(old.length, real.length - 1 - went.length);
  });
  it("answers an alert as the router does: guessed, chosen and without a booking, alone and beside others", async () => {
    const all = [
      booking("running", "in_progress", -HOUR, started(HOUR)), booking("late", "in_progress", -3.5 * HOUR, started(3.5 * HOUR)), booking("over", "completed", -2 * HOUR, ended(5 * MIN)), booking("now", "scheduled", -HOUR),
      booking("soon", "scheduled", 20 * MIN), booking("morning", "completed", -9 * HOUR, ended(6 * HOUR)), booking("old", "in_progress", -21 * DAY, started(21 * DAY)), booking("gone", "cancelled_by_buddy", -HOUR, cancelled(MIN)),
      booking("later", "scheduled", 7 * DAY), booking("asked", "requested", HOUR), booking("missed", "disputed", -2.2 * HOUR), booking("closed-late", "completed", -26 * HOUR, ended(MIN, 26 * HOUR)), booking("since", "completed", -3 * HOUR, ended(40 * MIN)),
    ];
    for (const a of all) for (const b of [null, ...all]) {
      const rows = b && b !== a ? [a, b] : [a];
      for (const press of [{ bookingId: null, guessed: false }, { bookingId: a.id, guessed: true }, { bookingId: a.id, guessed: false }]) {
        store(rows);
        assert.deepEqual((await call(BUDDY, "POST", "/safety/alert", press)).body, { ok: true, about: safetyAlertAbout(rows, Date.now(), press) }, `${rows.map((r) => r.id)} ${JSON.stringify(press)}`);
      }
    }
  });
});

const events = () => db.rent_buddy_safety_events!;
const BUTTON = { details: "Emergency button pressed from Safety Tools." };

describe("A the one route for every alert of the app", () => {
  const NONE = { bookingId: null, certain: false, others: [] };
  it("is stored with the person, and without a booking when there is none", async () => {
    const r = await call(NOBODY, "POST", "/safety/alert", BUTTON);
    assert.deepEqual([r.status, r.body], [200, { ok: true, about: NONE }]);
    assert.equal(events().length, 1);
    assert.deepEqual([events()[0]!.booking_id, events()[0]!.actor_user_id, events()[0]!.event_type, events()[0]!.metadata], [null, NOBODY, "feel_unsafe", { ...BUTTON, about: { session: "none" } }]);
  });
  it("names the running session of the Buddy and of the traveller, when the app did not find it, and marks it", async () => {
    store([booking("next-week", "scheduled", 7 * DAY), booking("running", "in_progress", 0, started(MIN))]);
    for (const [who, person] of [[BUDDY, "Tess"], [TRAVELER, "Bo"]] as const) {
      assert.deepEqual((await call(who, "POST", "/safety/alert", BUTTON)).body, { ok: true, about: { ...said("running", "running", person), certain: true, others: [] } });
    }
    assert.deepEqual(events().map((e) => [e.booking_id, e.metadata.about]), [["running", { kind: "running" }], ["running", { kind: "running" }]]);
    assert.deepEqual(db.rent_buddy_bookings!.map((b) => b.safety_status), ["normal", "uncomfortable"]);
    assert.deepEqual((await call(NOBODY, "POST", "/safety/alert", BUTTON)).body.about, NONE);
  });
  it("names a session that ended a moment ago, and never one of a later time; what else is plausible is in the answer, with the person and the date", async () => {
    store([booking("next", "scheduled", HOUR), booking("over", "completed", -2 * HOUR, ended(10 * MIN))]);
    assert.deepEqual((await call(BUDDY, "POST", "/safety/alert", BUTTON)).body.about, { ...said("over", "ended"), certain: false, others: [said("next", "near")] });
    assert.deepEqual(events()[0]!.metadata.about, { kind: "ended", certain: false, others: [{ booking_id: "next", kind: "near" }] });
    assert.ok(db.rent_buddy_bookings!.every((b) => b.safety_status === "normal"), "nobody is marked when it is not certain");
    store([booking("next", "scheduled", 6 * HOUR)]);
    assert.deepEqual((await call(BUDDY, "POST", "/safety/alert", BUTTON)).body.about, NONE);
  });
  it("an overdue or a flagged session does not push the next traveller aside: not certain, the other is named, nobody is marked", async () => {
    for (const first of [booking("a", "in_progress", -3.5 * HOUR, started(3.5 * HOUR)), booking("a", "disputed", -HOUR, started(HOUR))]) {
      store([first, booking("b", "scheduled", 20 * MIN)]);
      assert.deepEqual((await call(BUDDY, "POST", "/safety/alert", { ...BUTTON, bookingId: "a", guessed: true })).body.about, { ...said("a", "running"), certain: false, others: [said("b", "near")] });
      assert.deepEqual([events().at(-1)!.booking_id, events().at(-1)!.metadata.about], ["a", { kind: "running", certain: false, named_status: first.status, others: [{ booking_id: "b", kind: "near" }] }]);
      assert.ok(db.rent_buddy_bookings!.every((b) => b.safety_status === "normal"));
    }
  });
  it("one that was cancelled in its booked time is not named by itself, but is in the answer and noted for the administrators, also when the app guessed it", async () => {
    store([booking("gone", "cancelled_by_buddy", -HOUR, cancelled(10 * MIN))]);
    for (const more of [{}, { bookingId: "gone", guessed: true }]) {
      assert.deepEqual((await call(TRAVELER, "POST", "/safety/alert", { ...BUTTON, ...more })).body.about, { ...NONE, others: [said("gone", "cancelled", "Bo")] });
      const { booking_id, metadata } = events().at(-1)!;
      assert.deepEqual([booking_id, metadata.about.session, metadata.about.others], [null, "none", [{ booking_id: "gone", kind: "cancelled" }]]);
    }
  });
  it("is stored when the bookings cannot be read, and waits only a moment for them", async () => {
    for (const how of [unreadable, silent]) for (const more of [{}, { bookingId: "running", guessed: false }]) {
      how.add("rent_buddy_bookings");
      const at = Date.now(), r = await call(BUDDY, "POST", "/safety/alert", { ...BUTTON, ...more });
      assert.deepEqual([r.status, r.body], [200, { ok: true, about: { ...NONE, unread: true } }]);
      assert.ok(Date.now() - at < 2_500, `answered after ${Date.now() - at} ms`);
      assert.deepEqual([events().at(-1)!.booking_id, events().at(-1)!.metadata.about], [null, { session: "unreadable", ...("bookingId" in more ? { unverified_booking_id: "running", chosen: true } : {}) }]);
      how.clear();
    }
  });
  it("a booking that the person chose is kept whatever its status, with the product switched off too, and the meeting of now is only noted", async () => {
    for (const enabled of [true, false]) for (const status of ALL_BOOKING_STATUSES) {
      db.feature_flags = [{ flag: "rent_buddy_enabled", enabled }];
      store([booking("chosen", status, -5 * DAY), booking("running", "in_progress", -HOUR, started(HOUR))]);
      const { body } = await call(BUDDY, "POST", "/safety/alert", { bookingId: "chosen", guessed: false });
      assert.deepEqual([body.about.bookingId, body.about.certain, body.about.others.map((o: Row) => o.bookingId)], ["chosen", true, ["running"]], status);
      const { booking_id, metadata } = events().at(-1)!;
      assert.deepEqual([booking_id, metadata.about.chosen, metadata.about.named_status, metadata.about.others], ["chosen", true, status, [{ booking_id: "running", kind: "running" }]], status);
      assert.deepEqual(db.rent_buddy_bookings!.map((b) => b.safety_status), ["uncomfortable", "normal"]);
      // The Buddy does not learn who asks before they have accepted.
      assert.equal(body.about.person, /^(pending|requested|declined|expired|cancelled.*)$/.test(status) ? null : "Tess", status);
    }
  });
  it("a chosen booking is kept when only the search for the others fails, and the alert says that it has to be looked at again", async () => {
    const { placeAlert } = await import("../lib/rentBuddySessionNow.js");
    store([booking("chosen", "completed", -9 * HOUR, ended(6 * HOUR)), booking("running", "in_progress", -HOUR, started(HOUR))]);
    // Only the search asks for a status; the read of the chosen booking asks for its id.
    const half = { ...client, from: (table: string) => { const b = from(table), list = b.in; b.in = (c: string, v: any[]) => { list(c, v); if (c === "status") b.then = (_: any, no: any) => no(new Error("synthetic")); return b; }; return b; } };
    const { first, certain, about, unread } = await placeAlert(half, undefined, TRAVELER, { id: "chosen", chosen: true });
    assert.deepEqual([first!.row.id, certain, unread, about], ["chosen", true, true, { session: "unreadable", kind: "today", chosen: true, named_status: "completed" }]);
    // One that the app only guessed stays too, but nobody calls it certain: another one could not be seen.
    const guess = await placeAlert(half, undefined, TRAVELER, { id: "running" });
    assert.deepEqual([guess.first!.row.id, guess.certain, guess.unread, guess.about], ["running", false, true, { session: "unreadable", kind: "running", certain: false, named_status: "in_progress" }]);
  });
  it("what a person writes is cut with a mark when it is very long, and the alert is never refused for it", async () => {
    const MARK = " [cut here: this was longer]", deep = JSON.parse(`${"[".repeat(60_000)}${"]".repeat(60_000)}`);
    const exact = "a".repeat(4_000), long = `${"b".repeat(3_999)}\u{1F6A8}${"c".repeat(80_000)}`;
    for (const path of ["/safety/alert", "/bookings/running/safety/feel-unsafe"]) {
      store([booking("running", "in_progress", -HOUR, started(HOUR))]);
      assert.equal((await call(BUDDY, "POST", path, { details: long, reason: exact, list: ["x".repeat(9_000)], deep: 1 })).status, 200);
      const { about: _, ...said } = events().at(-1)!.metadata;
      assert.deepEqual([said.reason, said.details], [exact, `${"b".repeat(3_999)}\uFFFD${MARK}`]);
      assert.ok(said.list.startsWith('["xxx') && said.list.endsWith(MARK) && said.list.length < 4_100);
      assert.equal((await call(BUDDY, "POST", path, Object.fromEntries(Array.from({ length: 9_000 }, (_v, i) => [`k${i}`, "x"])))).status, 200);
      assert.ok(Object.keys(events().at(-1)!.metadata).length < 20 && events().at(-1)!.metadata.cut === MARK.trim());
    }
    // So is a check-in that means distress.
    assert.equal((await call(TRAVELER, "POST", "/bookings/running/safety/checkin", { checkinType: "uncomfortable", response: long })).status, 200);
    assert.deepEqual([events().at(-1)!.event_type, events().at(-1)!.metadata], ["comfort_check_distress", { checkin_type: "uncomfortable", response: `${"b".repeat(3_999)}\uFFFD${MARK}` }]);
    const { saidBy } = await import("../lib/rentBuddySessionNow.js");
    assert.ok(JSON.stringify(saidBy({ details: "help", deep })).length < 4_200);
    // Added to a report of an early end it stays as short, however often somebody presses.
    const over = booking("over", "completed", -3 * HOUR, ended(5 * MIN)); store([over]);
    for (let i = 0; i < 4; i += 1) await call(BUDDY, "POST", "/bookings/over/safety/end-early", Object.fromEntries(Array.from({ length: 10 }, (_v, n) => [`f${i}-${n}`, "y".repeat(5_000)])));
    assert.ok(JSON.stringify(events().at(-1)!.metadata).length < 17 * 4_200);
  });
  it("a booking that is not theirs or does not exist is left out, and nobody is told that one was chosen", async () => {
    store([booking("running", "in_progress", -HOUR, started(HOUR))]);
    db.rent_buddy_bookings!.push({ ...db.rent_buddy_bookings![0], id: "foreign", buddy_id: "another", traveler_id: "somebody" });
    for (const bookingId of ["foreign", "not-there", "", 7, { id: "running" }]) {
      const { status, body } = await call(BUDDY, "POST", "/safety/alert", { bookingId, guessed: false });
      assert.deepEqual([status, body.about.bookingId, body.about.others], [200, "running", []]);
      assert.deepEqual(events().at(-1)!.metadata, { about: { kind: "running" } });
      assert.doesNotMatch(JSON.stringify([body, events().at(-1)]), /foreign|not-there|chosen/);
    }
    assert.equal(db.rent_buddy_bookings![1]!.safety_status, "normal");
  });
  it("does not depend on the switch of Rent a Buddy", async () => {
    db.feature_flags = [{ flag: "rent_buddy_enabled", enabled: false }];
    assert.equal((await call(BUDDY, "POST", "/safety/alert", BUTTON)).status, 200);
    assert.equal(events().length, 1);
  });
  it("is never called stored when it is not, and nobody can send one without being signed in", async () => {
    refuse.add("rent_buddy_safety_events");
    assert.equal((await call(BUDDY, "POST", "/safety/alert", BUTTON)).status, 500);
    refuse.clear();
    const r = await fetch(`${origin}/api/rent-a-buddy/safety/alert`, { method: "POST" });
    assert.equal(r.status, 401);
  });
  it("the words of the person cannot pretend to be a note of the server", async () => {
    await call(NOBODY, "POST", "/safety/alert", { ...BUTTON, about: { session: "running" } });
    assert.deepEqual(events()[0]!.metadata.about, { session: "none" });
    // Nor in a report of an early end: when it is stored, when it is stored after the end, and when words are added to it.
    const about = { session: "unreadable", others: Array.from({ length: 3 }, () => ({ booking_id: PROFILE })) };
    store([booking("running", "in_progress", -HOUR, started(HOUR)), booking("over", "completed", -3 * HOUR, ended(5 * MIN))]);
    for (const [who, id, stored] of [[TRAVELER, "running", { reason: "a" }], [BUDDY, "over", {}], [BUDDY, "over", { reason: "b" }]] as const) {
      db.rent_buddy_safety_events = events().filter((e) => e.event_type === "end_early" && e.booking_id === "over");
      await call(who, "POST", `/bookings/${id}/safety/end-early`, { ...stored, about });
      assert.deepEqual(events().at(-1)!.metadata, stored);
    }
  });
});

describe("R an alert that names another booking while a session is running", () => {
  const press = (who: string, id: string, body: object = BUTTON) => call(who, "POST", `/bookings/${id}/safety/feel-unsafe`, body);
  it("is stored about the running session, and keeps which booking the app named", async () => {
    store([booking("next-week", "scheduled", 7 * DAY), booking("running", "in_progress", 0, started(MIN))]);
    for (const who of [BUDDY, TRAVELER]) {
      assert.deepEqual((await press(who, "next-week")).body, { ok: true, about: { ...said("running", "running", who === BUDDY ? "Tess" : "Bo"), certain: true, others: [] } });
      assert.deepEqual([events().at(-1)!.booking_id, events().at(-1)!.metadata.about], ["running", { kind: "running", named_status: "scheduled", named_booking_id: "next-week" }]);
    }
    assert.deepEqual(db.rent_buddy_bookings!.map((b) => b.safety_status), ["normal", "uncomfortable"]);
  });
  it("a session that ended a moment ago replaces a guess that is no meeting of now", async () => {
    store([booking("next", "scheduled", HOUR), booking("over", "completed", -2 * HOUR, ended(10 * MIN)), booking("before", "completed", -9 * HOUR, ended(6 * HOUR))]);
    for (const guess of ["next", "before"]) assert.deepEqual((await press(BUDDY, guess)).body.about, { ...said("over", "ended"), certain: false, others: [said("next", "near")] });
    assert.deepEqual(events().map((e) => e.booking_id), ["over", "over"]);
    assert.ok(db.rent_buddy_bookings!.every((b) => b.safety_status === "normal"), "nobody is marked because of a guess that is not certain");
  });
  it("a guess of any of the 14 statuses gives way to the running session; a chosen booking never does", async () => {
    for (const status of ALL_BOOKING_STATUSES) {
      const facts = status === "in_progress" ? started(21 * DAY) : /^completed|disputed/.test(status) ? ended(30 * HOUR) : {};
      const rows = () => store([booking("named", status, -21 * DAY, facts), booking("running", "in_progress", -HOUR, started(HOUR))]);
      for (const guess of [BUTTON, { guessed: true }]) for (const who of [BUDDY, TRAVELER]) {
        rows();
        assert.deepEqual((await press(who, "named", guess)).body, { ok: true, about: { ...said("running", "running", who === BUDDY ? "Tess" : "Bo"), certain: true, others: [] } }, status);
        assert.deepEqual([events().at(-1)!.booking_id, events().at(-1)!.metadata.about], ["running", { kind: "running", named_status: status, named_booking_id: "named" }]);
        assert.deepEqual(db.rent_buddy_bookings!.map((b) => b.safety_status), ["normal", "uncomfortable"]);
      }
      for (const chosen of [{}, { details: "he followed me" }, { ...BUTTON, guessed: false }]) for (const who of [BUDDY, TRAVELER]) {
        rows();
        assert.deepEqual((await press(who, "named", chosen)).body, { ok: true }, status);
        assert.deepEqual([events().at(-1)!.booking_id, events().at(-1)!.metadata.about], ["named", { ...(status === "in_progress" ? { kind: "open" } : {}), chosen: true, named_status: status, others: [{ booking_id: "running", kind: "running" }] }]);
        assert.deepEqual(db.rent_buddy_bookings!.map((b) => b.safety_status), ["uncomfortable", "normal"]);
      }
    }
  });
  it("a guess that is a meeting of now stays, although another one is more plausible, and the other is noted", async () => {
    store([booking("now", "scheduled", -HOUR), booking("running", "in_progress", -HOUR, started(HOUR))]);
    assert.deepEqual((await press(BUDDY, "now")).body, { ok: true });
    assert.deepEqual([events()[0]!.booking_id, events()[0]!.metadata.about], ["now", { named_status: "scheduled", certain: false, kind: "now", others: [{ booking_id: "running", kind: "running" }] }]);
    assert.ok(db.rent_buddy_bookings!.every((b) => b.safety_status === "normal"));
  });
  it("a booking that cannot be read is never \"not found\": the alert is stored with it as not verified, or the answer is an error of the server", async () => {
    store([booking("named", "in_progress", -HOUR, started(HOUR))]);
    for (const how of [unreadable, silent]) for (const [body, more] of [[BUTTON, {}], [{ details: "he followed me" }, { chosen: true }]] as const) for (const table of ["rent_buddy_bookings", "rent_buddy_profiles"]) {
      how.add(table);
      const r = await press(BUDDY, "named", body);
      assert.deepEqual([r.status, r.body.about], [200, { bookingId: null, certain: false, unread: true, others: [] }]);
      assert.deepEqual([events().at(-1)!.booking_id, events().at(-1)!.metadata], [null, { ...body, about: { session: "unreadable", unverified_booking_id: "named", ...more } }]);
      how.clear();
    }
    assert.equal(db.rent_buddy_bookings![0]!.safety_status, "normal");
    unreadable.add("rent_buddy_bookings"); refuse.add("rent_buddy_safety_events");
    assert.equal((await press(BUDDY, "named")).status, 500);
  });
  it("only a switch that was really read as off refuses it; one that cannot be read, or does not answer, stores the alert", async () => {
    store([booking("running", "in_progress", -HOUR, started(HOUR))]);
    for (const how of [unreadable, silent]) {
      how.add("feature_flags");
      const at = Date.now(), r = await press(BUDDY, "running", { details: "help" });
      assert.deepEqual([r.status, events().at(-1)?.booking_id], [200, "running"]);
      assert.ok(Date.now() - at < 2_500);
      if (how === unreadable) assert.equal((await call(BUDDY, "GET", "/me/requests")).status, 403, "every other route still refuses");
      how.clear(); db.rent_buddy_safety_events = [];
    }
    db.feature_flags = [{ flag: "rent_buddy_enabled", enabled: false }];
    assert.deepEqual([(await press(BUDDY, "running")).status, events().length], [403, 0]);
  });
  it("one that does not exist is refused as before", async () => {
    assert.equal((await press(BUDDY, "not-there")).status, 404);
    assert.equal(events().length, 0);
  });
  it("the running session itself, and a booking alone, are answered as before", async () => {
    store([booking("running", "in_progress", 0, started(MIN))]);
    assert.deepEqual((await press(BUDDY, "running")).body, { ok: true });
    assert.deepEqual(events()[0]!.metadata, { ...BUTTON, about: { kind: "running", named_status: "in_progress" } });
    store([booking("next-week", "scheduled", 7 * DAY)]);
    assert.deepEqual((await press(BUDDY, "next-week")).body, { ok: true });
    assert.deepEqual([events()[1]!.booking_id, events()[1]!.metadata.about], ["next-week", { kind: "next", named_status: "scheduled", certain: false }]);
  });
  it("somebody who is not on the booking learns nothing and stores nothing", async () => {
    store([booking("running", "in_progress", 0, started(MIN))]);
    assert.equal((await press(NOBODY, "running")).status, 403);
    assert.equal(events().length, 0);
  });
});

describe("S bookings in the states that the routes really leave them in", () => {
  const ADMIN = "44444444-4444-4444-8444-444444444444", BOOKING = "bbbbbbbb-0000-4000-8000-bbbbbbbbbbbb"; // an administrator can only decide about a real id
  type Step = [who: string, path: string, body?: object] | ((b: Row) => void | Promise<unknown>);
  const START: Step = [BUDDY, "start"], DISPUTE: Step = [TRAVELER, "dispute", { reason: "other" }];
  /** The session was yesterday: the routes write the time of the press, so it is moved back by hand. */
  const YESTERDAY: Step = (b) => {
    const { bookingDate, startTime } = booking(BOOKING, "", -26 * HOUR);
    Object.assign(b, { booking_date: bookingDate, start_time: startTime, started_at: iso(Date.now() - 26 * HOUR) });
  };
  /** Nobody answered the report of a no-show within its two hours. */
  const SWEEP: Step = async (b) => { b.no_show_grace_expires_at = iso(Date.now() - MIN); await (await import("../lib/rentBuddyRequestSweeper.js")).runBuddyRequestSweep(client); };
  const resolve = (favorTraveler: boolean): Step => [ADMIN, "resolve-dispute", { favorTraveler, resolution: "decided", resolutionNote: "decided" }];
  const states: Array<[name: string, steps: Step[], status: string, kind: string | null, beside: string]> = [
    // `beside`: what it is next to a booking that begins in 20 minutes: certain, first of two, noted beside the other, or left out.
    ["accepted", [], "scheduled", "now", "first"], ["started", [START], "in_progress", "running", "certain"],
    ["ended by the Buddy", [START, [BUDDY, "complete"]], "completed_pending_traveler_confirmation", "ended", "first"],
    ["ended by the traveller", [START, [TRAVELER, "complete"]], "completed", "ended", "first"],
    ["ended early", [START, [TRAVELER, "safety/end-early", {}]], "completed", "ended", "first"],
    ["disputed while it runs", [START, DISPUTE], "disputed", "running", "first"],
    ["disputed after its end", [START, [BUDDY, "complete"], DISPUTE], "disputed", "ended", "first"],
    ["reported as a no-show, never started", [[TRAVELER, "no-show"]], "no_show_pending", "now", "first"],
    ["reported as a no-show, never started, and nobody answered", [[TRAVELER, "no-show"], SWEEP], "disputed", "now", "first"],
    ["reported as a no-show after the start", [START, [TRAVELER, "no-show"]], "no_show_pending", "running", "first"],
    ["cancelled in its booked time", [[TRAVELER, "cancel"]], "cancelled_by_traveler", "cancelled", "noted"],
    ["yesterday's, ended a moment ago by the Buddy", [START, YESTERDAY, [BUDDY, "complete"]], "completed_pending_traveler_confirmation", "today", "noted"],
    ["yesterday's, ended early a moment ago", [START, YESTERDAY, [TRAVELER, "safety/end-early", {}]], "completed", "today", "noted"],
    ["yesterday's, decided a moment ago for the Buddy", [START, YESTERDAY, DISPUTE, resolve(false)], "completed", "today", "noted"],
    ["yesterday's, decided a moment ago for the traveller", [START, YESTERDAY, DISPUTE, resolve(true)], "cancelled", null, "out"],
  ];
  for (const [name, steps, status, kind, beside] of states) {
    it(`${name}: ${status}`, async () => {
      db.profiles!.push({ id: ADMIN, role: "admin", account_status: "active" });
      store([booking(BOOKING, "scheduled", -HOUR, { confirmedAt: iso(Date.now() - 2 * DAY) })]);
      const row = db.rent_buddy_bookings![0]!;
      for (const step of steps) {
        if (typeof step === "function") { await step(row); continue; }
        const r = await call(step[0], "POST", `/${step[0] === ADMIN ? "admin/" : ""}bookings/${BOOKING}/${step[1]}`, step[2] ?? {});
        assert.ok(r.status < 300, `${step[1]}: ${r.status} ${JSON.stringify(r.body)}`);
      }
      assert.equal(row.status, status);
      const read = async () => {
        const app = pickSafetyBooking((await call(BUDDY, "GET", "/me/requests?old=1")).body.requests as SafetyListBooking[], Date.now());
        const { about } = (await call(BUDDY, "POST", "/safety/alert", BUTTON)).body;
        if (app) assert.deepEqual([about.bookingId, about.kind, about.certain, about.others.map((o: Row) => o.bookingId)], [app.booking.id, app.kind, app.certain, app.others.map((o) => o.booking.id)]);
        return about as Row;
      };
      const alone = await read();
      assert.deepEqual(kind === "cancelled" ? [alone.bookingId, alone.others.map((o: Row) => o.kind)] : [alone.bookingId, alone.kind ?? null, alone.others], kind === "cancelled" ? [null, ["cancelled"]] : [kind && BOOKING, kind, []]);
      const soon = booking("soon", "scheduled", 20 * MIN);
      db.rent_buddy_bookings!.push({ ...row, id: "soon", status: "scheduled", booking_date: soon.bookingDate, start_time: soon.startTime, started_at: null, completed_at: null, cancelled_at: null });
      const two = await read(), ids = [two.bookingId, ...two.others.map((o: Row) => o.bookingId)];
      assert.deepEqual([two.certain, ids], beside === "certain" ? [true, [BOOKING]] : [false, beside === "first" ? [BOOKING, "soon"] : beside === "noted" ? ["soon", BOOKING] : ["soon"]]);
    });
  }
});

describe("N who is told of an alert without a booking", () => {
  it("a second press within five minutes makes no second notice, and another person's alert is not held back by it", async () => {
    const { tellAdministrators } = await import("../services/notifications/buddySafetyAlertNotifier.js");
    const ADMIN = "44444444-4444-4444-8444-444444444444", now = iso(Date.now());
    const alert = (id: string, who: string, booking_id: string | null = null) => ({ id, booking_id, actor_user_id: who, target_user_id: null, event_type: "feel_unsafe", event_status: "open", created_at: now, metadata: {} });
    db.profiles!.push({ id: ADMIN, role: "admin", account_status: "active", user_account_states: [] });
    db.rent_buddy_safety_events = [alert("first", BUDDY), alert("second", BUDDY), alert("other-person", NOBODY), alert("with-booking", BUDDY, "running")];
    store([booking("running", "in_progress", 0, started(MIN))]);
    db.notifications = [{ id: "n1", user_id: ADMIN, event_type: "rent_buddy.safety_alert_open", source_id: "first", created_at: now }];
    const quiet = { error() {} };
    assert.deepEqual((await tellAdministrators(client, "second", quiet)).behind, ["first"]);
    for (const id of ["other-person", "with-booking"]) {
      const r = await tellAdministrators(client, id, quiet);
      assert.deepEqual([r.behind, r.reached], [[], [ADMIN]], id);
    }
  });

  describe("an alert may be about a booking that it does not name", () => {
    const uuid = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-${String(n).repeat(12)}`;
    const ADA = uuid(4), CARL = uuid(6), ADA_IS_ON = uuid(7), OTHER = uuid(8), ALERT = uuid(9), quiet = { error() {} };
    /** Ada is an administrator and the traveller of a recent booking with the Buddy who presses. Carl is another administrator. */
    beforeEach(() => {
      db.profiles!.push(...[[ADA, "Ada"], [CARL, "Carl"]].map(([id, name]) => ({ id, display_name: name, role: "admin", account_status: "active", user_account_states: [] })));
      store([booking(ADA_IS_ON, "in_progress", -HOUR, { ...started(HOUR), travelerId: ADA }), booking(OTHER, "completed", -3 * HOUR, ended(5 * MIN))]);
      db.notifications = [];
    });
    const alert = (over: Row) => { db.rent_buddy_safety_events = [{ id: ALERT, booking_id: null, actor_user_id: BUDDY, target_user_id: null, event_type: "feel_unsafe", event_status: "open", created_at: iso(Date.now()), metadata: {}, ...over }]; };
    const tell = async () => (await import("../services/notifications/buddySafetyAlertNotifier.js")).tellAdministrators(client, ALERT, quiet);
    const told = () => db.notifications!.map((n) => n.user_id);

    it("the person of a booking it only notes is not told, and does not find it in the list", async () => {
      for (const metadata of [{ about: { certain: false, others: [{ booking_id: ADA_IS_ON, kind: "running" }] } }, { about: { named_booking_id: ADA_IS_ON } }]) {
        alert({ booking_id: OTHER, metadata }); db.notifications = [];
        await tell();
        assert.deepEqual(told(), [CARL]);
        const { readOwnCases } = await import("../lib/adminOwnCases.js");
        assert.deepEqual((await readOwnCases(client, ADA, "rent_buddy_safety_events")).rows, [ALERT]);
        assert.deepEqual((await readOwnCases(client, CARL, "rent_buddy_safety_events")).rows, []);
      }
    });
    it("the other administrators read the person and the date of what it notes", async () => {
      alert({ booking_id: OTHER, metadata: { about: { certain: false, others: [{ booking_id: ADA_IS_ON, kind: "running" }, { booking_id: "not an id" }] } } });
      const { listSafetyAlerts } = await import("../lib/rentBuddySafetyAlerts.js");
      const [event] = (await listSafetyAlerts(client, { status: "open", adminId: CARL, after: null })).events;
      assert.deepEqual([event!.other_person.name, event!.noted.map((n: Row) => [n.booking_id, n.person.name, n.booking_date])], ["Tess", [[ADA_IS_ON, "Ada", db.rent_buddy_bookings![0]!.booking_date]]]);
    });
    it("stored while the bookings could not be read, it is looked at again before anybody is told, and names what is found", async () => {
      alert({ metadata: { details: "help", about: { session: "unreadable" } } });
      assert.equal((await tell()).complete, true);
      assert.deepEqual(told(), [CARL]);
      assert.equal(events()[0]!.booking_id, ADA_IS_ON);
      assert.deepEqual(events()[0]!.metadata, { details: "help", about: { kind: "running", certain: false, others: [{ booking_id: OTHER, kind: "ended" }] } });
    });
    it("one the app had guessed stays, and the session found later is noted beside it", async () => {
      alert({ booking_id: OTHER, metadata: { about: { named_status: "completed", session: "unreadable", certain: false } } });
      await tell();
      assert.deepEqual([told(), events()[0]!.booking_id], [[CARL], OTHER]);
      assert.deepEqual(events()[0]!.metadata.about, { kind: "ended", named_status: "completed", certain: false, others: [{ booking_id: ADA_IS_ON, kind: "running" }] });
    });
    it("until that is written, who shares a recent booking with the person is left out, the others are told at once, and it is tried again", async () => {
      alert({ metadata: { about: { session: "unreadable" } } }); refuse.add("rent_buddy_safety_events");
      assert.equal((await tell()).complete, false);
      assert.deepEqual(told(), [CARL]);
      refuse.clear();
      assert.equal((await tell()).complete, true);
      assert.deepEqual([told(), events()[0]!.booking_id], [[CARL], ADA_IS_ON]);
    });
    it("when only the search for the meeting fails, the others are told at once, and it is searched for again", async () => {
      const { tellAdministrators } = await import("../services/notifications/buddySafetyAlertNotifier.js"), fails = { data: null, error: { code: "57014", message: "canceling statement" } };
      const half = { ...client, from: (table: string) => { const q = from(table), select = q.select; q.select = (c: string, how: any) => { if (table === "rent_buddy_bookings" && /confirmed_at/.test(c)) q.then = (ok: any, no: any) => Promise.resolve(fails).then(ok, no); return select(c, how); }; return q; } };
      alert({ metadata: { about: { session: "unreadable" } } });
      assert.equal((await tellAdministrators(half, ALERT, quiet)).complete, false);
      assert.deepEqual([told(), events()[0]!.booking_id], [[CARL], null]);
      assert.equal((await tell()).complete, true);
      assert.deepEqual([told(), events()[0]!.booking_id], [[CARL], ADA_IS_ON]);
    });
    it("while no booking of the person can be read, nobody is told that it may be about them", async () => {
      alert({ metadata: { about: { session: "unreadable" } } }); unreadable.add("rent_buddy_bookings");
      assert.equal((await tell()).complete, false);
      assert.deepEqual(told(), []);
      unreadable.clear();
      await tell();
      assert.deepEqual(told(), [CARL]);
    });

    /** An open alert of the Buddy that is stored about OTHER and may be about the booking of Ada too. */
    const many = (n: number, over: Row = {}): Row[] => Array.from({ length: n }, (_, i) => ({
      id: `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`, booking_id: OTHER, actor_user_id: BUDDY, target_user_id: null, event_type: "feel_unsafe", event_status: "open",
      created_at: iso(Date.now() - (n - i) * 1000), metadata: { about: { certain: false, others: [{ booking_id: ADA_IS_ON, kind: "running" }] } }, ...over,
    }));
    it("however many alerts of one person may be about an administrator, the list, the count, taking and closing work, and theirs are left out", async () => {
      const NILS_IS = uuid(5), nils = { id: NILS_IS, booking_id: null, actor_user_id: NOBODY, target_user_id: null, event_type: "feel_unsafe", event_status: "open", created_at: iso(Date.now() - DAY), metadata: {} };
      for (const n of [149, 151, 640]) {
        db.rent_buddy_safety_events = [...many(n), ...many(2, { event_status: "reviewing" }).map((e, i) => ({ ...e, id: uuid(i + 1) })), nils]; db.rent_buddy_admin_actions = [];
        const list = await call(ADA, "GET", "/admin/safety/events");
        assert.deepEqual([list.status, list.body.total, list.body.events?.map((e: Row) => e.id), list.body.next], [200, 1, [NILS_IS], null], `${n}`);
        const count = await call(ADA, "GET", "/admin/safety/events/count");
        assert.deepEqual([count.status, count.body], [200, { open: 1, urgent: 1, reviewing: 0, held_long: 0 }], `${n}`);
        assert.equal((await call(ADA, "PATCH", `/admin/safety/events/${events()[0]!.id}`, { action: "take" })).status, 404);
        for (const [action, note] of [["take", null], ["resolve", "Called them."]]) {
          assert.deepEqual((await call(ADA, "PATCH", `/admin/safety/events/${NILS_IS}`, { action, note })).status, 200, `${action} beside ${n}`);
        }
        nils.event_status = "open";
        const all = await call(CARL, "GET", "/admin/safety/events");
        assert.deepEqual([all.status, all.body.total, all.body.events.length, !!all.body.next], [200, n + 1, 25, true]);
      }
      assert.ok(longest < 8_000, `an address of ${longest} letters`);
    });
    it("the size and the number of one person's alerts do not matter for the list and the count: only the note of the server is read, and only of the status asked for", async () => {
      const words = "w".repeat(20_000), wordy = (n: number, over: Row = {}) => many(n, over).map((e) => ({ ...e, metadata: { ...e.metadata, details: words } }));
      db.rent_buddy_safety_events = wordy(400);
      for (const path of ["", "/count"]) {
        letters = 0;
        assert.equal((await call(ADA, "GET", `/admin/safety/events${path}`)).status, 200);
        assert.ok(letters < 1_000_000, `${path}: ${letters} letters were read`); // the words alone are 8 million
      }
      // Whole are read only the alerts that are shown.
      db.rent_buddy_safety_events.push({ id: uuid(5), booking_id: null, actor_user_id: NOBODY, target_user_id: null, event_type: "feel_unsafe", event_status: "open", created_at: iso(Date.now() - DAY), metadata: { details: "help" } });
      assert.deepEqual((await call(ADA, "GET", "/admin/safety/events")).body.events.map((e: Row) => e.metadata.details), ["help"]);
      // Closed ones are not read for the open list, and are left out of the closed one.
      db.rent_buddy_safety_events = many(3_000, { event_status: "resolved" });
      reads = 0; letters = 0;
      await call(ADA, "GET", "/admin/safety/events"); await call(ADA, "GET", "/admin/safety/events/count");
      assert.ok(reads < 20 && letters < 1_000, `${reads} reads, ${letters} letters`);
      const closed = await call(ADA, "GET", "/admin/safety/events?status=resolved");
      assert.deepEqual([closed.body.total, closed.body.events], [0, []]);
      assert.equal((await call(ADA, "PATCH", `/admin/safety/events/${events()[0]!.id}`, { action: "take" })).status, 404); // whatever its status
      // However many are open, the count needs few reads.
      db.rent_buddy_safety_events = many(3_000);
      reads = 0;
      assert.equal((await call(ADA, "GET", "/admin/safety/events/count")).body.open, 0);
      assert.ok(reads < 35, `${reads} reads`);
    });
    it("a chosen booking whose neighbours could not be read is looked at again, and until then it may be about any recent booking of the person", async () => {
      alert({ booking_id: OTHER, metadata: { about: { session: "unreadable", kind: "ended", chosen: true, named_status: "completed" } } }); refuse.add("rent_buddy_safety_events");
      const { readOwnCases } = await import("../lib/adminOwnCases.js");
      assert.deepEqual((await readOwnCases(client, ADA, "rent_buddy_safety_events")).rows, [ALERT]);
      assert.equal((await tell()).complete, false);
      assert.deepEqual(told(), [CARL]);
      refuse.clear();
      assert.equal((await tell()).complete, true);
      assert.deepEqual([told(), events()[0]!.booking_id, events()[0]!.metadata.about], [[CARL], OTHER, { kind: "ended", chosen: true, named_status: "completed", others: [{ booking_id: ADA_IS_ON, kind: "running" }] }]);
    });
    it("a note that a person wrote themselves hides nothing and makes nothing unreadable", async () => {
      const about = { session: "unreadable", named_booking_id: ADA_IS_ON, others: Array.from({ length: 1100 }, (_, i) => ({ booking_id: `${String(i).padStart(8, "0")}-2222-4222-8222-222222222222` })) };
      const { bookingsNoted, MOST_NOTED } = await import("../lib/adminOwnCases.js");
      for (const event_type of ["end_early", "comfort_check_distress"]) {
        alert({ booking_id: OTHER, event_type, metadata: { about } });
        for (const admin of [ADA, CARL]) {
          const { status, body } = await call(admin, "GET", "/admin/safety/events");
          assert.deepEqual([status, body.events?.map((e: Row) => [e.id, e.noted])], [200, [[ALERT, []]]], event_type);
        }
        db.notifications = [];
        assert.equal((await tell()).complete, true);
        assert.deepEqual(told().sort(), [ADA, CARL].sort(), event_type);
      }
      // And of the two kinds that the server notes on, only so many as it writes are read back.
      for (const event_type of ["feel_unsafe", "emergency_phrase_triggered"]) assert.equal(bookingsNoted({ event_type, metadata: { about } }).length, MOST_NOTED + 1);
      assert.ok(longest < 8_000, `an address of ${longest} letters`);
    });
    it("after hundreds of presses an administrator who knows of one is not told again, and a chosen booking is told at once", async () => {
      const [first, ...rest] = many(620); store([booking(OTHER, "completed", -3 * HOUR, ended(5 * MIN)), booking(ADA_IS_ON, "completed", -9 * HOUR, ended(6 * HOUR))]);
      db.rent_buddy_safety_events = [first!, ...rest].map((e) => ({ ...e, created_at: iso(Date.now() - 4 * MIN), metadata: {} }));
      db.notifications = [ADA, CARL].map((user_id, i) => ({ id: `n${i}`, user_id, event_type: "rent_buddy.safety_alert_open", source_type: "rent_buddy_safety_event", source_id: first!.id, created_at: iso(Date.now() - 3 * MIN) }));
      const { tellAdministrators } = await import("../services/notifications/buddySafetyAlertNotifier.js");
      const again = await tellAdministrators(client, rest.at(-1)!.id, quiet);
      assert.deepEqual([again.told, again.behind, db.notifications.length], [[], [first!.id], 2]);
      db.rent_buddy_safety_events.push({ ...first!, id: ALERT, booking_id: ADA_IS_ON, created_at: iso(Date.now()), metadata: { about: { kind: "today", chosen: true } } });
      assert.deepEqual((await tell()).told.sort(), [ADA, CARL].sort());
    });
    it("after a minute in which nobody could be named, every administrator is told once that an alert arrived, and nothing about whom", async () => {
      const NOTICE = "An emergency alert arrived. We could not check yet who it concerns. Open the list.";
      const about = { about: { session: "unreadable" } };
      for (const table of ["rent_buddy_bookings", "rent_buddy_profiles"]) {
        db.notifications = []; unreadable.add(table);
        alert({ created_at: iso(Date.now() - 59_000), metadata: about });
        assert.equal((await tell()).complete, false);
        assert.deepEqual(told(), [], "not before a minute");
        alert({ created_at: iso(Date.now() - 61_000), metadata: about });
        for (let press = 0; press < 3; press += 1) assert.equal((await tell()).complete, false);
        assert.deepEqual(told().sort(), [ADA, CARL].sort(), table);
        for (const n of db.notifications!) {
          assert.equal(n.body, NOTICE);
          assert.doesNotMatch(JSON.stringify([n.title, n.body, n.data ?? null, n.metadata ?? null]), new RegExp(`Bo\\b|Tess|Ada|${OTHER}|${ADA_IS_ON}|${BUDDY}`));
        }
        // The list still leaves it out for her, or is refused while her own bookings cannot be read either.
        const hers = await call(ADA, "GET", "/admin/safety/events");
        assert.ok(hers.status === 500 || !hers.body.events.some((e: Row) => e.id === ALERT));
        // Known again: who may have it is told about the alert itself, and the first notice does not hold that back.
        unreadable.clear();
        assert.equal((await tell()).complete, true);
        assert.deepEqual(told().sort(), [ADA, CARL, CARL].sort());
        assert.equal(events()[0]!.booking_id, ADA_IS_ON);
      }
    });
    it("an administrator who pressed the button is not sent that notice about their own alert", async () => {
      unreadable.add("rent_buddy_bookings");
      alert({ actor_user_id: ADA, created_at: iso(Date.now() - 61_000), metadata: { about: { session: "unreadable" } } });
      assert.equal((await tell()).complete, false);
      assert.deepEqual(told(), [CARL]);
    });
    it("the notice that named nobody does not hold back the first one about an alert of the same person", async () => {
      const [first, second] = many(2, { booking_id: OTHER, metadata: {} });
      db.rent_buddy_safety_events = [first!, second!];
      db.notifications = [{ id: "n", user_id: CARL, event_type: "rent_buddy.safety_alert_open", source_type: "rent_buddy_safety_unchecked", source_id: first!.id, created_at: iso(Date.now()) }];
      const { tellAdministrators } = await import("../services/notifications/buddySafetyAlertNotifier.js");
      assert.deepEqual((await tellAdministrators(client, second!.id, quiet)).told.sort(), [ADA, CARL].sort());
    });
    it("a database that does not answer holds that notice back no longer than one that refuses", async () => {
      const { _setAlertLimits } = await import("../services/notifications/buddySafetyAlertNotifier.js");
      _setAlertLimits({ attemptMs: 400 }); silent.add("rent_buddy_bookings");
      try {
        alert({ created_at: iso(Date.now() - 61_000), metadata: { about: { session: "unreadable" } } });
        const at = Date.now();
        assert.equal((await tell()).complete, false);
        assert.ok(Date.now() - at < 2_000);
        assert.deepEqual(told().sort(), [ADA, CARL].sort());
      } finally { _setAlertLimits(); }
    });
    it("a chosen booking that could not be read is checked before anybody is told: theirs is named, somebody else's leaves no trace", async () => {
      alert({ metadata: { about: { session: "unreadable", unverified_booking_id: OTHER, chosen: true } } });
      const { readOwnCases } = await import("../lib/adminOwnCases.js");
      assert.deepEqual((await readOwnCases(client, ADA, "rent_buddy_safety_events")).rows, [ALERT]);
      await tell();
      assert.deepEqual([told(), events()[0]!.booking_id, events()[0]!.metadata.about], [[CARL], OTHER, { kind: "ended", chosen: true, named_status: "completed", others: [{ booking_id: ADA_IS_ON, kind: "running" }] }]);
      db.rent_buddy_bookings!.push({ ...db.rent_buddy_bookings![0], id: uuid(3), buddy_id: "another", traveler_id: NOBODY });
      for (const id of [uuid(3), uuid(2)]) {
        db.notifications = [];
        alert({ metadata: { about: { session: "unreadable", unverified_booking_id: id, chosen: true } } });
        await tell();
        assert.deepEqual([told(), events()[0]!.booking_id], [[CARL], ADA_IS_ON]);
        assert.doesNotMatch(JSON.stringify(events()[0]!.metadata), new RegExp(`${id}|chosen`));
      }
    });
    it("the emergency phrase is no different: until its booking is known nobody is told whom it may be about, and then it names that one", async () => {
      alert({ event_type: "emergency_phrase_triggered", metadata: { phrase: "x", about: { session: "unreadable", unverified_booking_id: OTHER, chosen: true } } }); refuse.add("rent_buddy_safety_events");
      const { readOwnCases } = await import("../lib/adminOwnCases.js");
      assert.deepEqual((await readOwnCases(client, ADA, "rent_buddy_safety_events")).rows, [ALERT]);
      assert.equal((await tell()).complete, false);
      assert.deepEqual([told(), events()[0]!.booking_id], [[CARL], null]);
      refuse.clear();
      assert.equal((await tell()).complete, true);
      assert.deepEqual([told(), events()[0]!.booking_id, events()[0]!.metadata.phrase, events()[0]!.metadata.about.others], [[CARL], OTHER, "x", [{ booking_id: ADA_IS_ON, kind: "running" }]]);
    });
  });
});

describe("E the emergency phrase is never lost because of a read", () => {
  const phrase = (who = TRAVELER, id = "running") => call(who, "POST", `/bookings/${id}/safety/emergency-phrase`, {});
  const last = () => { const { booking_id, actor_user_id, target_user_id, event_type, metadata } = events().at(-1)!; return { booking_id, actor_user_id, target_user_id, event_type, metadata }; };
  const NAMED = { booking_id: "running", actor_user_id: TRAVELER, target_user_id: BUDDY, event_type: "emergency_phrase_triggered" };
  beforeEach(() => store([booking("running", "in_progress", -HOUR, started(HOUR))]));

  it("names its booking and the Buddy, marks the booking, and answers with the private question", async () => {
    const r = await phrase();
    assert.deepEqual([r.status, r.body.travelerOnly, r.body.options.length], [200, true, 6]);
    assert.deepEqual(last(), { ...NAMED, metadata: { phrase: "I need to check my passport", about: { kind: "running", chosen: true, named_status: "in_progress" } } });
    assert.equal(db.rent_buddy_bookings![0]!.safety_status, "check_requested");
  });
  it("a booking that cannot be read, or does not answer, or answers with nothing: stored as not verified", async () => {
    for (const how of [unreadable, silent, hollow]) {
      how.add("rent_buddy_bookings");
      const at = Date.now(), r = await phrase();
      assert.deepEqual([r.status, r.body.travelerOnly], [200, true]);
      assert.ok(Date.now() - at < 2_500, `${Date.now() - at} ms`);
      assert.deepEqual(last(), { ...NAMED, booking_id: null, target_user_id: null, metadata: { phrase: "I need to check my passport", about: { session: "unreadable", unverified_booking_id: "running", chosen: true } } });
      how.clear();
    }
    assert.deepEqual([events().length, db.rent_buddy_bookings![0]!.safety_status], [3, "normal"]);
  });
  it("a Buddy who cannot be read: stored with the booking and without the Buddy", async () => {
    for (const how of [unreadable, silent, hollow]) {
      how.add("rent_buddy_profiles");
      assert.equal((await phrase()).status, 200);
      const { booking_id, target_user_id } = last();
      assert.deepEqual([booking_id, target_user_id], ["running", null]);
      how.clear();
    }
  });
  it("a switch that cannot be read, or everything silent at once: stored, long before the app stops waiting", async () => {
    for (const how of [unreadable, silent, hollow]) {
      how.add("feature_flags");
      assert.deepEqual([(await phrase()).status, last().booking_id], [200, "running"]);
      how.clear();
    }
    for (const table of ["feature_flags", "rent_buddy_bookings", "rent_buddy_profiles"]) silent.add(table);
    const at = Date.now();
    assert.equal((await phrase()).status, 200);
    assert.ok(Date.now() - at < 5_000, `${Date.now() - at} ms`);
    assert.equal(events().length, 4);
  });
  it("what was really read as wrong is refused as before, and nothing is stored", async () => {
    assert.deepEqual([(await phrase(TRAVELER, "not-there")).status, (await phrase(NOBODY)).status, (await phrase(BUDDY)).status], [404, 403, 403]);
    db.feature_flags = [{ flag: "rent_buddy_enabled", enabled: false }];
    assert.deepEqual([(await phrase()).status, events().length], [403, 0]);
  });
  it("a refused write is not called stored, and is tried again until it is", async () => {
    const { repeatUntoldAlerts, _forgetAlertProgress } = await import("../services/notifications/buddySafetyAlertNotifier.js");
    _forgetAlertProgress(); // what the tests before left
    refuse.add("rent_buddy_safety_events");
    const r = await phrase();
    assert.deepEqual([r.status, r.body.travelerOnly, events().length], [500, undefined, 0]);
    refuse.clear();
    for (const later of [11_000, 40_000]) await repeatUntoldAlerts(client, Date.now() + later, { error() {} });
    assert.equal(events().length, 1);
    assert.deepEqual([last().booking_id, last().target_user_id, last().event_type], ["running", BUDDY, "emergency_phrase_triggered"]);
    _forgetAlertProgress();
  });
});

describe("W without migration 4202, which adds rab_starts_at and rab_zone", () => {
  const GONE: Row[] = [
    { code: "42703", message: "column rent_buddy_bookings.rab_starts_at does not exist" }, { message: "column rent_buddy_bookings.rab_zone does not exist" },
    { code: "PGRST204", message: "Could not find the 'rab_starts_at' column of 'rent_buddy_bookings' in the schema cache" },
    // Our own client, which asks the migration ledger first: 4202 is not there, or the ledger cannot be read.
    { code: "SCHEMA_MISSING", message: "This feature is awaiting its database upgrade." }, { code: "SCHEMA_UNKNOWN", message: "Database readiness unavailable." },
  ];
  /** As such a database has them. */
  const old = (rows: BuddyRequestRow[], where: Row = {}) => { store(rows, where); for (const b of db.rent_buddy_bookings!) { delete b.rab_starts_at; delete b.rab_zone; } };
  /** A booking that began an hour ago on the clocks of Tokyo. */
  const inTokyo = (): BuddyRequestRow => {
    const [date, time] = new Date(Date.now() - HOUR).toLocaleString("sv-SE", { timeZone: "Asia/Tokyo" }).split(" ");
    return { ...booking("tokyo", "scheduled", 0), bookingDate: date!, startTime: time! };
  };

  it("the running session is found and named, and a chosen booking is read, whoever refuses the two columns", async () => {
    for (const how of GONE) {
      before4202 = how;
      old([booking("next-week", "scheduled", 7 * DAY), booking("running", "in_progress", -HOUR, started(HOUR))]);
      for (const [who, person] of [[BUDDY, "Tess"], [TRAVELER, "Bo"]] as const) {
        assert.deepEqual((await call(who, "POST", "/safety/alert", BUTTON)).body, { ok: true, about: { ...said("running", "running", person), certain: true, others: [] } }, how.code);
      }
      const chosen = (await call(TRAVELER, "POST", "/safety/alert", { bookingId: "next-week", guessed: false })).body.about;
      assert.deepEqual([chosen.bookingId, chosen.certain, chosen.others.length, chosen.unread], ["next-week", true, 1, undefined], how.code);
      assert.equal((await call(TRAVELER, "POST", "/bookings/running/safety/emergency-phrase", {})).status, 200);
      assert.equal(events().at(-1)!.booking_id, "running");
    }
  });
  it("a booking that nobody started is placed by its date and time in the zone of its city, or on the clock of the phone", async () => {
    const { placeAlert } = await import("../lib/rentBuddySessionNow.js");
    before4202 = GONE[0]!;
    old([inTokyo()], { city: "Tokyo" });
    for (const offset of [undefined, -600]) assert.deepEqual((await placeAlert(client, undefined, BUDDY, {}, { offset })).about, { kind: "now" });
    old([inTokyo()], { city: null });
    assert.deepEqual((await placeAlert(client, undefined, BUDDY, {}, { offset: 540 })).about, { kind: "now" });
  });
  it("with 4202 nothing is read twice; without it the answer is not remembered; any other refusal is not read again", async () => {
    const { placeAlert } = await import("../lib/rentBuddySessionNow.js"), look = async () => { bookingReads = []; const p = await placeAlert(client, undefined, TRAVELER); return { p, all: bookingReads.filter((c) => /rab_starts_at.*rab_zone/.test(c)).length, less: bookingReads.filter((c) => !/rab_/.test(c)).length }; };
    old([booking("running", "in_progress", -HOUR, started(HOUR))]);
    const now = await look();
    assert.deepEqual([now.all, now.less, now.p.first?.row.id], [5, 0, "running"]);
    before4202 = GONE[0]!;
    for (let press = 0; press < 2; press += 1) { const { all, less, p } = await look(); assert.deepEqual([all, less, p.first?.row.id], [1, 5, "running"]); }
    before4202 = { code: "42501", message: "permission denied" };
    const refused = await look();
    assert.deepEqual([refused.all, refused.less, refused.p.unread], [1, 0, true]);
    before4202 = null; hollow.add("rent_buddy_bookings"); // an empty answer is not "no session"
    assert.deepEqual((await look()).p.about, { session: "unreadable" });
  });
  describe("the administrators", () => {
    const CARL = "44444444-4444-4444-8444-444444444444", quiet = { error() {} };
    /** The Buddy of the booking is an administrator too, and must not be told. */
    beforeEach(() => {
      db.profiles!.push({ id: CARL, display_name: "Carl", role: "admin", account_status: "active", user_account_states: [] });
      Object.assign(db.profiles!.find((p) => p.id === BUDDY)!, { role: "admin", user_account_states: [] });
    });
    const place = { city: "Tokyo", category: "food", rab_zone: "Asia/Tokyo", rab_starts_at: "2026-12-23T09:00:00+00:00" };
    /** An alert of the traveller about the running session, told to the end. */
    const press = async (rows: typeof store) => {
      const { _forgetAlertProgress, tellAdministrators } = await import("../services/notifications/buddySafetyAlertNotifier.js");
      _forgetAlertProgress(); db.rent_buddy_safety_events = []; db.notifications = []; db.rent_buddy_admin_actions = [];
      rows([booking("running", "in_progress", -HOUR, started(HOUR))], place);
      const event = { id: "99999999-0000-4000-8000-999999999999", booking_id: "running", actor_user_id: TRAVELER, target_user_id: null, event_type: "feel_unsafe", event_status: "open", created_at: iso(Date.now()), metadata: {} };
      db.rent_buddy_safety_events.push(event); bookingReads = [];
      return { id: event.id, told: await tellAdministrators(client, event.id, quiet) };
    };

    it("are told, and their list, its count and closing work, whoever refuses the two columns; no instant and no zone is claimed", async () => {
      for (const how of GONE) {
        before4202 = how;
        const { id, told } = await press(old);
        assert.deepEqual([told.complete, told.concerned.includes(BUDDY), told.concerned.includes(TRAVELER)], [true, true, true], how.code);
        assert.deepEqual(db.notifications!.map((n) => [n.user_id, n.source_type, n.body]), [[CARL, "rent_buddy_safety_event", "A Buddy safety alert is open."]], how.code);
        const { status, body } = await call(CARL, "GET", "/admin/safety/events"), b = db.rent_buddy_bookings!.find((r) => r.id === "running")!;
        assert.equal(status, 200, how.code);
        assert.deepEqual(body.events.map((e: Row) => [e.id, e.reporter.name, e.other_person.name, e.booking]), [[id, "Tess", "Bo", {
          id: "running", city: "Tokyo", category: "food", status: "in_progress", booking_date: b.booking_date, start_time: b.start_time, duration_h: 3, starts_at: null, zone: null,
        }]], how.code);
        assert.deepEqual((await call(CARL, "GET", "/admin/safety/events/count")).body, { open: 1, urgent: 1, reviewing: 0, held_long: 0 });
        for (const [action, note] of [["take", null], ["resolve", "Called them."]]) assert.equal((await call(CARL, "PATCH", `/admin/safety/events/${id}`, { action, note })).status, 200, `${how.code} ${action}`);
        assert.deepEqual((await call(BUDDY, "GET", "/admin/safety/events?status=resolved")).body.events, [], "the Buddy of the booking");
      }
    });
    it("with 4202 the list names the instant and the zone, and nothing is read twice", async () => {
      await press(store);
      assert.equal(bookingReads.length, 1);
      const [event] = (await call(CARL, "GET", "/admin/safety/events")).body.events;
      assert.deepEqual([event.booking.starts_at, event.booking.zone], [place.rab_starts_at, place.rab_zone]);
    });
    it("any other refusal, or an answer with nothing, is still an error: nobody is told, the list is refused, and it is not read again", async () => {
      const { SafetyAlertReadError, readBookingPeople } = await import("../lib/rentBuddySafetyAlerts.js");
      for (const how of ["denied", "down", "nothing"]) {
        before4202 = how === "denied" ? { code: "42501", message: "permission denied" } : null;
        if (how === "down") unreadable.add("rent_buddy_bookings"); if (how === "nothing") hollow.add("rent_buddy_bookings");
        const { told } = await press(store);
        assert.deepEqual([told.complete, db.notifications], [false, []], how);
        if (how === "denied") assert.equal(bookingReads.length, 1);
        await assert.rejects(readBookingPeople(client, ["running"]), SafetyAlertReadError, how);
        const list = await call(CARL, "GET", "/admin/safety/events");
        assert.deepEqual([list.status, list.body.events], [500, undefined], how);
        unreadable.clear(); hollow.clear();
      }
    });
  });
  it("through the real client and its check of the migration ledger", async () => {
    const { makeOracle } = await import("./helpers/postgrestOracle.js"), { withV2SchemaCapability } = await import("../lib/capability/v2SchemaCapability.js"), { migrationContracts } = await import("../lib/capability/v2MigrationContracts.js");
    const { placeAlert } = await import("../lib/rentBuddySessionNow.js");
    const applied = migrationContracts.map(([filename, checksum]) => ({ filename, checksum }));
    /** `ledger` null: it cannot be read. */
    const through = (ledger: Row[] | null) => makeOracle({ tables: db, around: (inMemory) => withV2SchemaCapability("http://oracle.invalid", async (input, init) =>
      !String(input).includes("/schema_migration_ledger?") ? inMemory(input, init) : ledger ? Response.json(ledger) : Response.json({ message: "no" }, { status: 500 })) });
    old([booking("running", "in_progress", -HOUR, started(HOUR))]);
    for (const ledger of [applied.filter((m) => !m.filename.startsWith("4202_")), null, applied]) {
      const real = through(ledger), place = await placeAlert(real.client, undefined, TRAVELER, { id: "running", chosen: true }, { waitMs: 5_000 });
      assert.deepEqual([place.first?.row.id, place.first?.kind, place.unread], ["running", "running", false]);
      const { readBookingPeople } = await import("../lib/rentBuddySafetyAlerts.js"); // whom the administrators' list and their notices are about
      assert.deepEqual((await readBookingPeople(real.client, ["running"])).get("running")?.everyone, [TRAVELER, BUDDY]);
      const asked = real.log.map((r) => new URL(r.url)).filter((u) => u.pathname.endsWith("/rent_buddy_bookings")).map((u) => u.searchParams.get("select")!); // what reached the database
      assert.ok(asked.length > 1 && asked.every((c) => /rab_/.test(c) === (ledger === applied)), asked.join("; "));
    }
  });
});
