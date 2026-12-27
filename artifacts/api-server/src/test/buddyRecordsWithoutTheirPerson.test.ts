/**
 * Rent a Buddy, after somebody has deleted the account: a booking without its traveller, a Buddy page without its Buddy, an
 * introduction without one of its three people. One such row must not cost the others anything, nobody who has left may
 * count as the same person as somebody else who has left, and beside each case stands the same row with its people, which
 * behaves as before.
 *
 * supabase-js sends a missing id as the text null, and no uuid column accepts that: the database refuses the whole read
 * (22P02). The small database here refuses it too, also when the text comes from our own code (`strict`).
 *
 * The refunds of such a booking are in buddyRefundRequest.test.ts, beside the other refunds.
 *
 * Run: node --import tsx/esm --test src/test/buddyRecordsWithoutTheirPerson.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { runScan } from "../compass/CompassAbuseDefenseEngine.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { buddySafetyBookings } from "../lib/rentBuddySessionNow.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import type { PaymentSliceDeps } from "../services/payments/bookingPayments/deps.js";
import type { BookingForPayment } from "../services/payments/bookingPayments/model.js";
import { handToSupport, supabaseRefundRequestStore } from "../services/payments/bookingPayments/refundRequests.js";
import { supabaseBookingPaymentStore } from "../services/payments/bookingPayments/supabaseStore.js";
import { ANA, BEN, CAM, DAN, JOINED, LEFT, world, type Row, type World } from "./helpers/circleWorld.js";
import { makeOracle } from "./helpers/postgrestOracle.js";

const REFUSED = { data: null, error: { code: "22P02", message: 'invalid input syntax for type uuid: "null"' } };
type Db = { from: (table: string) => any };
const missing = (value: unknown) => value === null || value === undefined || value === "null";

/** The same database, but a read or a write that asks for a missing id is refused whole. */
function strict<T extends Db>(sc: T): T {
  const from = (table: string) => {
    const query = sc.from(table);
    let bad = false;
    const q: any = new Proxy(query, { get: (t, k) => {
      if (bad && k === "then") return (done: any, failed: any) => Promise.resolve(REFUSED).then(done, failed);
      if (bad && (k === "maybeSingle" || k === "single")) return async () => REFUSED;
      if (typeof t[k] !== "function") return t[k];
      return (...a: unknown[]) => {
        if (k === "or" ? /\.(eq|neq)\.(null|undefined)\b/.test(String(a[0])) : ["eq", "neq", "in"].includes(String(k)) && [a[1]].flat().some(missing)) bad = true;
        const r = t[k](...a);
        return r === query ? q : r;
      };
    } });
    return q;
  };
  return Object.assign(Object.create(sc), { from });
}

const uuid = (n: number) => `${String(n).padStart(8, "0")}-4444-4444-8444-444444444444`;
/** Ana travels, Ben is the Buddy of the page, Cam recommends, and Dan is an administrator. */
const [TRAVELLER, BUDDY, SPONSOR, ADMIN] = [ANA, BEN, CAM, DAN], PAGE = uuid(1), EMPTY = uuid(2), BOOKING = uuid(3), CHAT = uuid(4), CITY = uuid(5);
const HOUR = 3_600_000, at = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();

const page = (id: string, user_id: string | null): Row => ({ id, user_id, display_name: user_id ? "Harbour walks" : null, city: user_id ? "Lisbon" : "", status: user_id ? "active" : "paused", admin_status: "active" });
const booking = (n: number, traveler_id: string | null, over: Row = {}): Row => ({
  id: uuid(100 + n), traveler_id, buddy_id: PAGE, status: "completed", city: "Lisbon", category: "food", total_usd: 40, payment_status: "captured", payment_mode: "full_in_app",
  booking_date: at(-48).slice(0, 10), start_time: "10:00", created_at: at(-72), confirmed_at: at(-60), cancelled_at: null, is_test_booking: false, ...over,
});

function buddies(tables: Record<string, Row[]> = {}, over: Parameters<typeof world>[0] = {}): World {
  const w = world(over);
  Object.assign(w.tables, { feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }], rent_buddy_profiles: [page(PAGE, BUDDY), page(EMPTY, null)] }, tables);
  w.tables.profiles!.find((p) => p.id === ADMIN)!.role = "admin";
  return w;
}

let server: http.Server, base = "";
before(async () => {
  const app = express(), log = { error() {}, warn() {}, info() {}, debug() {} };
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = log; next(); });
  app.use("/products", (await import("../routes/rentBuddyProducts.js")).default);
  for (const name of ["rentABuddy", "rentABuddyRollout"]) app.use((await import(`../routes/${name}.js`)).default);
  app.use((err: any, _req: any, res: any, _next: any) => { res.status(err.status ?? 500).json({ error: err.code ?? "internal", message: err.message }); });
  await new Promise<void>((done) => { server = app.listen(0, "127.0.0.1", () => done()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); _clearTestClient(); _setTestServiceClient(null); });

async function call(w: World, who: string, method: string, path: string, body?: Row): Promise<{ status: number; body: any }> {
  const sc = strict(w.sc as Db);
  w.as(who); _setTestClient(sc as never, true); _setTestServiceClient(sc as never); invalidateFlagsCache();
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}

describe("the list of introductions", () => {
  const intro = (n: number, over: Row = {}): Row => ({
    id: uuid(n), traveler: TRAVELLER, sponsor: SPONSOR, recipient: PAGE, state: "introduced", market: "lisbon", service: "food", kind: "sponsor", shared: { note: "Likes markets" }, thread_id: CHAT, updated_at: JOINED, ...over,
  });
  const seen = async (rows: Row[], who: string) => {
    const r = await call(buddies({ rab_introductions: rows }), who, "GET", "/products/introductions");
    return [r.status, (r.body.data ?? []).map((i: Row) => [i.id, i.role, i.buddyName, i.buddyId])];
  };

  it("one whose Buddy has left is not shown, and takes no other one away from the traveller or from whoever recommended", async () => {
    const rows = [intro(12, { recipient: null }), intro(11)];
    assert.deepEqual(await seen(rows, TRAVELLER), [200, [[uuid(11), "traveler", "Harbour walks", PAGE]]]);
    assert.deepEqual(await seen(rows, SPONSOR), [200, [[uuid(11), "sponsor", "Harbour walks", null]]]);
    assert.deepEqual(await seen(rows.slice(0, 1), TRAVELLER), [200, []]);
  });

  it("one without its traveller or its sponsor stays for the others, and one with all its people is as before", async () => {
    const people = [[TRAVELLER, "traveler", PAGE], [SPONSOR, "sponsor", null], [BUDDY, "recipient", null]] as const;
    for (const [who, role, buddyId] of people) {
      const others = [intro(11), ...(role === "traveler" ? [] : [intro(12, { traveler: null })]), ...(role === "sponsor" ? [] : [intro(13, { sponsor: null })])];
      assert.deepEqual(await seen(others, who), [200, others.map((i) => [i.id, role, "Harbour walks", buddyId])], role);
    }
  });
});

describe("the payment of a booking", () => {
  /** Money is involved, so this is the real client. Only its server is made up, and refuses the text null as an id. */
  const db = (traveler_id: string | null, reports: Row[] = []) => makeOracle({
    tables: { rent_buddy_bookings: [{ ...booking(0, traveler_id, { status: "cancelled_by_buddy", cancelled_at: at(-50) }), id: BOOKING }], rent_buddy_profiles: [page(PAGE, BUDDY)], rent_buddy_support_reports: reports },
    unique: { rent_buddy_support_reports: ["id"] },
    around: (inMemory) => async (input, init) => [...new URL(String(input)).searchParams.values()].some((v) => /^n?eq\.null$|^in\.\((.*,)?null[,)]/.test(v))
      ? new Response(JSON.stringify(REFUSED.error), { status: 400, headers: { "content-type": "application/json" } }) : inMemory(input, init),
  });
  const read = async (sc: unknown): Promise<BookingForPayment> => {
    const r = await supabaseBookingPaymentStore(sc as never).loadBooking(BOOKING);
    assert.ok(r.ok && r.value, JSON.stringify(r));
    return r.value;
  };
  let n = 0;
  const deps = { now: () => new Date(), newId: () => uuid(900 + ++n) } as unknown as PaymentSliceDeps;
  /** What two sweeps do with money that only a person can decide about. Answers what is in the queue for support then. */
  const handed = async (traveler_id: string | null, reports: Row[] = []): Promise<Row[]> => {
    const { client, rows } = db(traveler_id, reports);
    for (let i = 0; i < 2; i++) await handToSupport(deps, supabaseRefundRequestStore(client), { booking: await read(client), why: "failed_before" });
    return rows("rent_buddy_support_reports");
  };

  const request = (reporter_id: string | null): Row => ({ id: uuid(20), booking_id: BOOKING, reporter_id, category: "refund_request", details: "Reason: Something else", status: "open", admin_notes: null, created_at: at(-1), updated_at: at(-1) });
  const inQueue = (traveler_id: string | null, r: Row | undefined) => {
    assert.deepEqual([r?.booking_id, r?.reporter_id, r?.category, r?.status], [BOOKING, traveler_id, "refund_request", "open"]);
    assert.match(r!.admin_notes, /^Needs a decision: the payment provider could not complete the refund\./);
  };

  it("once the traveller has left it names nobody, and money that only a person can decide about gets to support all the same, once", async () => {
    assert.equal((await read(db(null).client)).travelerId, null, "never a text that looks like an id");
    const reports = await handed(null);
    inQueue(null, reports[0]);
    assert.equal(reports.length, 1);
    assert.equal((await handed(null, [{ ...reports[0], status: "closed" }])).length, 1, "support has closed it, and it is not put there again");
  });
  it("nor is a request without a name taken for theirs: it can be anybody's, so support gets the money beside it", async () => {
    const reports = await handed(null, [request(null)]);
    inQueue(null, reports[1]);
    assert.equal(reports.length, 2);
  });
  it("with its traveller it is as before: their own request under way is enough, and one of somebody else, with or without a name, is not", async () => {
    assert.equal((await read(db(TRAVELLER).client)).travelerId, TRAVELLER);
    const reports = await handed(TRAVELLER);
    inQueue(TRAVELLER, reports[0]);
    assert.deepEqual([reports.length, (await handed(TRAVELLER, [{ ...reports[0], status: "closed" }])).length], [1, 1]);
    assert.equal((await handed(TRAVELLER, [request(TRAVELLER)])).length, 1);
    for (const other of [null, BUDDY]) assert.equal((await handed(TRAVELLER, [request(other)])).length, 2);
  });
});

describe("the Buddy's list of bookings with the safety buttons", () => {
  const now = (n: number, traveler_id: string | null): Row => booking(n, traveler_id, { status: "in_progress", started_at: at(-n), booking_date: at(0).slice(0, 10) });
  const names = async (rows: Row[]) => {
    const w = buddies({ rent_buddy_bookings: rows });
    w.tables.profiles = [ANA, CAM].map((id) => ({ id, name: id === ANA ? "First" : "Second" })); w.tables.profile_privacy_settings = [ANA, CAM].map((user_id) => ({ user_id, show_real_name: true }));
    const said: unknown[] = [], r = await buddySafetyBookings(strict(w.sc as Db), { error: (e: unknown) => { said.push(e); }, warn() {}, info() {} } as never, PAGE);
    assert.equal(r.error, null);
    return { rows: r.data.length, names: rows.map((b) => r.names.get(b.id) ?? null), failed: said.length };
  };

  it("one booking without its traveller takes nobody's name away", async () => {
    assert.deepEqual(await names([now(1, ANA), now(2, null), now(3, CAM)]), { rows: 3, names: ["First", null, "Second"], failed: 0 });
    assert.deepEqual(await names([now(2, null)]), { rows: 1, names: [null], failed: 0 });
  });
  it("with all travellers it is as before, and one who never got a yes is not named", async () => {
    const asked = { ...now(3, CAM), status: "requested", started_at: null, confirmed_at: null };
    assert.deepEqual(await names([now(1, ANA), now(2, CAM), asked]), { rows: 3, names: ["First", "Second", null], failed: 0 });
  });
});

describe("the search for abuse", () => {
  const flags = async (travellers: Array<string | null>, status: string) => {
    const bookings = travellers.map((who, n) => booking(n, who, { status, created_at: at(-24 * (n + 1)) }));
    const reviews = bookings.map((b) => ({ id: b.id, booking_id: b.id, reviewer_id: b.traveler_id, reviewee_id: BUDDY, rating: 5, is_public: true, moderation_status: "approved", blind_until: at(-1), created_at: b.created_at }));
    const w = buddies({ rent_buddy_bookings: bookings, rent_buddy_reviews: status === "completed" ? reviews : [] });
    const r = await runScan(strict(w.sc as Db) as never, null, { watermarks: null });
    assert.deepEqual([r.status, r.failedDetectors], ["ok", []]);
    return (w.tables.compass_abuse_flags ?? []).map((f) => [f.pattern_type, f.involved_users]);
  };
  const times = <T>(n: number, who: T): T[] => Array.from({ length: n }, () => who);

  it("travellers who have left are not one person who books the same Buddy again and again, or who cancels again and again", async () => {
    for (const [status, enough] of [["completed", 6], ["cancelled_by_traveler", 4]] as const) {
      assert.deepEqual(await flags(times(12, null), status), []);
      assert.deepEqual(await flags([...times(enough - 1, ANA), ...times(3, null)], status), [], "nor are theirs added to those of somebody else");
      assert.equal((await flags([...times(enough, ANA), ...times(3, null)], status)).length, 1);
    }
  });
  it("with all travellers it is as before", async () => {
    assert.deepEqual(await flags([...times(6, ANA), ...times(5, CAM)], "completed"), [["booking_loop", [ANA, BUDDY]]]);
    assert.deepEqual(await flags([...times(4, ANA), ...times(3, CAM)], "cancelled_by_traveler"), [["refund_abuse", [ANA]]]);
    assert.deepEqual(await flags([ANA, BEN, CAM, DAN], "completed"), []);
  });
});

describe("switching a page on again", () => {
  const press = async (w: World, id: string) => { const r = await call(w, ADMIN, "POST", `/rent-a-buddy/admin/buddies/${id}/reactivate`, {}); return [r.status, r.body.error ?? r.body.ok, (w.tables.rent_buddy_admin_actions ?? []).map((a) => a.action)]; };
  const now = (w: World, id: string) => { const p = w.tables.rent_buddy_profiles!.find((x) => x.id === id)!; return [p.status, p.admin_status]; };

  it("a page without its Buddy stays off, and the answer says why", async () => {
    const w = buddies(), before = structuredClone(w.tables.rent_buddy_profiles);
    assert.deepEqual(await press(w, EMPTY), [409, "conflict", []]);
    assert.deepEqual(w.tables.rent_buddy_profiles, before);
    assert.match((await call(w, ADMIN, "POST", `/rent-a-buddy/admin/buddies/${EMPTY}/reactivate`, {})).body.message, /deleted their account.*Nothing was changed/);
  });
  it("nor is it switched on when the Buddy leaves at that moment", async () => {
    const w: World = buddies({}, { fail: (op) => { if (op.table === "rent_buddy_profiles" && op.kind === "update") Object.assign(w.tables.rent_buddy_profiles![0]!, page(PAGE, null)); return false; } });
    await press(w, PAGE);
    assert.deepEqual(now(w, PAGE), ["paused", "active"]);
  });
  it("a page with its Buddy is on again, as before, and one that does not exist is not found", async () => {
    const w = buddies();
    Object.assign(w.tables.rent_buddy_profiles![0]!, { status: "suspended", admin_status: "disabled" });
    assert.deepEqual(await press(w, PAGE), [200, true, ["reactivated"]]);
    assert.deepEqual(now(w, PAGE), ["active", "active"]);
    assert.deepEqual(await press(w, uuid(77)), [404, "not_found", ["reactivated"]]);
  });
});

describe("how many travellers of a city come back", () => {
  const rate = async (travellers: Array<string | null>) => {
    const w = buddies({ rent_buddy_city_rollouts: [{ id: CITY, city: "Lisbon", status: "live" }], rent_buddy_bookings: travellers.map((who, n) => booking(n, who)) });
    const r = await call(w, ADMIN, "GET", `/admin/rent-buddy/rollout/cities/${CITY}/metrics`);
    assert.equal(r.status, 200);
    return [r.body.bookings.completed, r.body.qualityMetrics.repeatRate];
  };

  it("those who have left are not one traveller who came back, and are not counted with the others", async () => {
    assert.deepEqual(await rate([ANA, CAM, null, null, null]), [5, 0]);
    assert.deepEqual(await rate([ANA, ANA, CAM, null]), [4, 0.5]);
    assert.deepEqual(await rate([null, null]), [2, 0], "a number, also when nobody is left");
  });
  it("with all travellers it is as before", async () => {
    assert.deepEqual(await rate([ANA, ANA, CAM]), [3, 0.5]);
    assert.deepEqual(await rate([ANA, CAM]), [2, 0]);
    assert.deepEqual(await rate([]), [0, 0]);
  });
});

describe("the old chat of a booking, after 'Delete for me'", () => {
  /** `who` had deleted the chat for themselves and opens it from the booking. */
  const open = async (who: string, { traveler_id = TRAVELLER, buddy_id = PAGE, left_at = LEFT, blocks = [], fail }: { traveler_id?: string | null; buddy_id?: string; left_at?: string | null; blocks?: Row[]; fail?: string } = {}) => {
    const w = buddies({
      rent_buddy_bookings: [{ ...booking(0, traveler_id), id: BOOKING, buddy_id, telegraph_thread_id: CHAT }], blocks,
      message_thread_members: [TRAVELLER, BUDDY].map((user_id) => ({ thread_id: CHAT, user_id, left_at: user_id === who ? left_at : null })),
    }, { rpc: () => ({ data: { outcome: "ok", threadId: CHAT, created: false }, error: null }), fail: (op) => op.table === fail });
    const r = await call(w, who, "POST", `/rent-a-buddy/bookings/${BOOKING}/thread`, {});
    return [r.status, r.body.threadId ?? r.body.error, w.rpcs];
  };
  const OPENED = [200, CHAT, ["rab_open_booking_chat"]];

  it("opens again when the other person has left, for the traveller and for the Buddy", async () => {
    for (const left_at of [LEFT, null]) {
      assert.deepEqual(await open(TRAVELLER, { buddy_id: EMPTY, left_at }), OPENED);
      assert.deepEqual(await open(BUDDY, { traveler_id: null, left_at }), OPENED);
    }
  });
  it("with both people it is as before: it opens, not across a block, and not while blocks or the page cannot be read", async () => {
    for (const who of [TRAVELLER, BUDDY]) {
      assert.deepEqual(await open(who), OPENED);
      for (const [by, whom] of [[TRAVELLER, BUDDY], [BUDDY, TRAVELLER]]) assert.deepEqual(await open(who, { blocks: [{ blocker_id: by, blocked_id: whom }] }), [403, "forbidden", []]);
      assert.deepEqual(await open(who, { fail: "blocks" }), [503, "degraded_unavailable", []]);
    }
    assert.deepEqual(await open(TRAVELLER, { buddy_id: uuid(78) }), [503, "degraded_unavailable", []], "a page that is not found says nothing about its Buddy");
  });
});
