/**
 * Cancelling a Buddy booking never tells the payer that its payment is cancelled while the processor
 * can still take it, and every cancelled booking says what its payment can still do, with or without
 * a Trail (owner decisions, 2026-12-18). When the Buddy cancelled, it also says whether the money goes back by itself or
 * support looks at it first (owner, 2026-12-19).
 *
 * The routes run over HTTP, the payments come through the production store's own reads, and the late
 * capture arrives while the cancellation is under way. The database and the people are made up.
 *
 * Run: node --import tsx/esm --test src/test/buddyCancelledPayment.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestStopDeps, paymentOutcome } from "../services/payments/bookingPayments/cancelledBookingPayment.js";
import { BOOKING_PAYMENT_STATES } from "../services/payments/bookingPayments/model.js";

const BUDDY = "aaaaaaaa-0000-4000-8000-000000000001", PAYER = "bbbbbbbb-0000-4000-8000-000000000002";
const PROFILE = "cccccccc-0000-4000-8000-000000000003", BOOKING = "dddddddd-0000-4000-8000-000000000004";
const TRIP = "eeeeeeee-0000-4000-8000-000000000005";
type Row = Record<string, any>;

const attempt = (over: Row = {}): Row => ({
  id: "pay-1", booking_id: BOOKING, attempt_no: 1, provider: "fake", idempotency_key: "k1", intent_ref: "pi_1", recipient_ref: "acct_1", recipient_party_id: "party-b",
  charge_model: "direct", state: "processing", intent_state: "processing", currency: "USD", amount_minor: 10000, service_minor: 10000, payer_fee_minor: 0, tip_minor: 0, tax_minor: 0,
  commission_minor: 1500, platform_payer_fee_minor: 0, platform_tax_minor: 0, commission_bps: 1500, commission_rule_version: "v1", tax_provider: "fake", tax_calculation_refs: [],
  buyer_market: "VN", seller_market: "VN", amount_captured_minor: 0, amount_refunded_minor: 0, platform_fee_collected_minor: 0, platform_fee_refunded_minor: 0, settlement: null, disputes: {},
  last_snapshot: null, failure_reason: null, provider_cancel_owed: false, payout_id: null, created_at: "2099-07-01T00:00:00Z", updated_at: "2099-07-01T00:00:00Z", ...over });
const CAPTURED = { state: "succeeded", intent_state: "succeeded", amount_captured_minor: 10000 };
const ENDED = { state: "canceled", intent_state: "canceled", provider_cancel_owed: false };

let rows: Record<string, Row[]>, broken: Record<string, object>, silent: string | null, stopped: string[], onRead: (table: string) => void, onRpc: (fn: string, args: Row) => { data: unknown; error: object | null };
const booking = () => rows["rent_buddy_bookings"]![0]!;

/** Only what these routes ask: equality, membership, order and limit over the rows above. */
function query(table: string) {
  const tests: Array<(r: Row) => boolean> = []; let patch: Row | null = null, most = Infinity;
  const run = () => {
    if (!patch) onRead(table);
    if (broken[table]) return { data: null, error: broken[table] };
    const hit = (rows[table] ??= []).filter((r) => tests.every((t) => t(r))).slice(0, most);
    if (patch) for (const r of hit) Object.assign(r, patch);
    return { data: hit.map((r) => ({ ...r })), error: null };
  };
  const answer = () => table === silent ? new Promise<never>(() => {}) : Promise.resolve();
  const one = async () => { await answer(); const r = run(); return r.error ? r : { data: r.data![0] ?? null, error: null }; };
  const q: any = new Proxy({}, { get: (_, name: string) => {
    if (name === "then") return (ok: any, no: any) => answer().then(run).then(ok, no);
    if (name === "eq") return (c: string, v: unknown) => { tests.push((r) => !(c in r) || r[c] === v); return q; };
    if (name === "in") return (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return q; };
    if (name === "update") return (p: Row) => { patch = p; return q; };
    if (name === "abortSignal") return (s: AbortSignal) => { s.addEventListener("abort", () => stopped.push(table)); return q; };
    if (name === "limit") return (n: number) => { most = n; return q; };
    if (name === "maybeSingle" || name === "single") return one;
    return () => q;
  } });
  return q;
}
const client = (user: string) => ({
  auth: { getUser: async () => ({ data: { user: { id: user } }, error: null }) },
  from: query, rpc: async (fn: string, args: Row) => onRpc(fn, args), channel: () => ({ send: async () => "ok", subscribe: () => {} }), removeChannel: async () => {},
});

describe("what is said about a payment", () => {
  const of = (over: Row) => ({ state: "processing", intentRef: "pi_1", intentState: "processing", amountCapturedMinor: 0, amountRefundedMinor: 0, providerCancelOwed: false, ...over }) as any;

  it("an attempt without money is over only when the processor says canceled, or never had it", () => {
    for (const state of BOOKING_PAYMENT_STATES) {
      assert.equal(paymentOutcome([of({ state, intentState: "requires_confirmation" })]), state === "canceled" ? "ended" : "pending", state);
      assert.equal(paymentOutcome([of({ state, intentState: "canceled" })]), "ended", `${state}, read back as canceled`);
    }
    assert.equal(paymentOutcome([of({ state: "creating", intentRef: null, intentState: null })]), "pending", "asked for, and no answer yet");
    assert.equal(paymentOutcome([of({ state: "failed", intentRef: null, intentState: null })]), "none", "refused before it existed");
    assert.equal(paymentOutcome([of({ state: "canceled", providerCancelOwed: true })]), "pending", "its cancellation is still owed to the processor");
    assert.equal(paymentOutcome([of({ state: "failed", intentState: "requires_payment_method" })]), "pending", "a declined one can be confirmed again");
    assert.equal(paymentOutcome([]), "none");
  });

  it("money that was taken is said until all of it came back", () => {
    const taken = { state: "succeeded", intentState: "succeeded", amountCapturedMinor: 500 };
    assert.equal(paymentOutcome([of(taken)]), "captured");
    assert.equal(paymentOutcome([of({ ...taken, state: "partially_refunded", amountRefundedMinor: 499 })]), "captured");
    assert.equal(paymentOutcome([of({ ...taken, state: "refunded", amountRefundedMinor: 500 })]), "returned");
    const lost = { ...taken, state: "reversed" };
    assert.equal(paymentOutcome([of({ ...lost, lostMinor: 500 })]), "returned", "a lost dispute took it back");
    assert.equal(paymentOutcome([of({ ...lost, lostMinor: 499 })]), "captured", "a lost dispute over a part leaves the rest");
    assert.equal(paymentOutcome([of({ ...lost, lostMinor: 100, amountRefundedMinor: 400 })]), "returned", "the rest was refunded");
  });

  it("with several attempts, what was taken and what is still open are both said", () => {
    const open = of({}), over = of({ state: "canceled", intentState: "canceled" });
    const kept = of({ state: "succeeded", intentState: "succeeded", amountCapturedMinor: 500 });
    const back = of({ state: "refunded", intentState: "succeeded", amountCapturedMinor: 500, amountRefundedMinor: 500 });
    for (const [want, ...attempts] of [["captured_and_pending", kept, open], ["returned_and_pending", back, open], ["captured_and_pending", back, kept, open],
      ["captured", kept, over], ["captured", kept, back], ["pending", open, over], ["returned", back, over], ["ended", over, over]] as const) {
      assert.equal(paymentOutcome(attempts), want);
      assert.equal(paymentOutcome([...attempts].reverse()), want, "in any order");
    }
  });
});

describe("cancelling a Buddy booking", () => {
  let server: ReturnType<typeof createServer>, base: string;
  before(async () => {
    const { default: router } = await import("../routes/rentABuddy.js");
    server = createServer(express().use(express.json()).use("/api", router));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/rent-a-buddy/bookings/${BOOKING}`;
  });
  after(async () => { await new Promise((r) => setTimeout(r, 250)); await new Promise((r) => server.close(r)); _setTestClient(null as any, true); });
  beforeEach(() => {
    broken = {}; silent = null; stopped = []; onRead = () => {}; onRpc = () => ({ data: null, error: null });
    rows = {
      feature_flags: [{ enabled: true }],
      rent_buddy_profiles: [{ id: PROFILE, user_id: BUDDY, status: "active", admin_status: "active", cancel_count: 0 }],
      rent_buddy_bookings: [{ id: BOOKING, buddy_id: PROFILE, traveler_id: PAYER, trip_id: TRIP, status: "scheduled", booking_date: "2099-08-01", start_time: "10:00", duration_h: 2,
        total_usd: 100, city: "Da Nang", category: "city", payment_mode: "full_in_app", payment_status: "pending", rab_quote_version: null }],
      rent_buddy_booking_payments: [attempt()],
      trust_events: [{ id: "seen" }],
    };
  });
  const ask = async (who: string, path = "", method = "GET") => {
    _setTestClient(client(who) as any, true);
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: "Bearer t" }, ...(method === "POST" ? { body: "{}" } : {}) });
    return { status: r.status, body: await r.json() as Row };
  };
  const cancel = (who = PAYER) => ask(who, "/cancel", "POST");
  const shown = async (who = PAYER) => (await ask(who)).body.booking.cancelledPayment;

  it("says what its payment can do for every cancelled booking: no trip, a trip that was deleted, and no Trail", async () => {
    onRead = (table) => assert.doesNotMatch(table, /trail|^trips$/, "whether there is a Trail, or a trip, is not asked");
    for (const trip of [null, TRIP, "eeeeeeee-0000-4000-8000-00000000dead"]) {
      for (const [want, payments] of [["pending", [attempt()]], ["captured", [attempt(CAPTURED)]], ["ended", [attempt(ENDED)]], ["none", []]] as const) {
        Object.assign(booking(), { status: "scheduled", trip_id: trip }); rows["rent_buddy_booking_payments"] = [...payments];
        assert.deepEqual(await cancel(), { status: 200, body: { ok: true, payment: want } }, `${trip}, ${want}`);
        assert.equal(await shown(), want);
      }
    }
  });

  it("goes ahead, and the payer hears that the payment is pending until the processor has answered", async () => {
    assert.equal(await shown(), undefined, "nothing is cancelled yet");
    assert.deepEqual(await cancel(), { status: 200, body: { ok: true, payment: "pending" } });
    assert.equal(booking().status, "cancelled_by_traveler");
    assert.equal(await shown(), "pending");
    Object.assign(rows["rent_buddy_booking_payments"]![0]!, CAPTURED);
    assert.equal(await shown(), "captured", "it went through after all");
    Object.assign(rows["rent_buddy_booking_payments"]![0]!, { state: "refunded", amount_refunded_minor: 10000 });
    assert.equal(await shown(), "returned");
  });

  it("calls a payment ended only when the processor ended every attempt", async () => {
    rows["rent_buddy_booking_payments"] = [attempt(ENDED), attempt({ id: "pay-2", attempt_no: 2, intent_ref: "pi_2", state: "failed", intent_state: "requires_payment_method" })];
    assert.deepEqual(await cancel(), { status: 200, body: { ok: true, payment: "pending" } });
    Object.assign(rows["rent_buddy_booking_payments"]![1]!, { intent_state: "canceled", provider_cancel_owed: true });
    assert.equal(await shown(), "pending", "its cancellation is still owed");
    Object.assign(rows["rent_buddy_booking_payments"]![1]!, { provider_cancel_owed: false });
    assert.equal(await shown(), "ended");
  });

  it("the payment is read after the booking was cancelled, so a capture that lands meanwhile is not missed", async () => {
    rows["rent_buddy_booking_payments"] = [attempt(ENDED)];
    onRead = (table) => { if (table === "rent_buddy_booking_payments") assert.equal(booking().status, "cancelled_by_traveler"); };
    // A second worker's attempt: opened before the cancellation, recorded while it is being written.
    const write = booking(); let status = write.status;
    Object.defineProperty(write, "status", { enumerable: true, get: () => status, set: (v) => { status = v; rows["rent_buddy_booking_payments"]!.push(attempt({ id: "pay-2", attempt_no: 2, intent_ref: "pi_2", ...CAPTURED })); } });
    assert.deepEqual(await cancel(), { status: 200, body: { ok: true, payment: "captured" } });
  });

  it("says unknown, not none, when the payments cannot be read", async () => {
    broken = { rent_buddy_booking_payments: { code: "57014", message: "canceling statement due to statement timeout" } };
    assert.deepEqual(await cancel(), { status: 200, body: { ok: true, payment: "unknown" } });
    assert.equal(await shown(), "unknown");
  });

  it("a payment taken late on the first attempt is said although a second attempt is open, and also once it was refunded", async () => {
    rows["rent_buddy_booking_payments"] = [attempt({ state: "failed", intent_state: "requires_payment_method" }), attempt({ id: "pay-2", attempt_no: 2, intent_ref: "pi_2", state: "awaiting_payment" })];
    assert.equal((await cancel()).body.payment, "pending");
    Object.assign(rows["rent_buddy_booking_payments"]![0]!, CAPTURED);
    assert.equal(await shown(), "captured_and_pending");
    Object.assign(rows["rent_buddy_booking_payments"]![0]!, { state: "refunded", amount_refunded_minor: 10000 });
    assert.equal(await shown(), "returned_and_pending");
    Object.assign(rows["rent_buddy_booking_payments"]![1]!, ENDED);
    assert.equal(await shown(), "returned");
  });

  it("a lost dispute over a part leaves the rest said as taken; over all of it, as returned; without its amount, unknown", async () => {
    const dispute = (amountMinor: number, state = "lost") => ({ accepted: { state, amountMinor, currency: "USD", updatedAt: "2099-07-02T00:00:00Z" }, reconcile: null });
    for (const [want, disputes] of [["captured", { d1: dispute(1000) }], ["returned", { d1: dispute(10000) }], ["returned", { d1: dispute(1000), d2: dispute(9000) }],
      ["captured", { d1: dispute(1000), d2: dispute(9000, "won") }], ["unknown", {}], ["unknown", null]] as const) {
      booking().status = "scheduled";
      rows["rent_buddy_booking_payments"] = [attempt({ ...CAPTURED, state: "reversed", disputes })];
      assert.equal((await cancel()).body.payment, want, JSON.stringify(disputes));
    }
  });

  it("a read that never answers holds back neither the cancellation nor the booking", { timeout: 20_000 }, async () => {
    silent = "rent_buddy_booking_payments";
    assert.deepEqual(await cancel(), { status: 200, body: { ok: true, payment: "unknown" } });
    assert.equal(booking().status, "cancelled_by_traveler");
    assert.equal(await shown(), "unknown");
    assert.deepEqual(stopped, ["rent_buddy_booking_payments", "rent_buddy_booking_payments"], "and it is not left running");
  });

  it("an attempt whose amounts are missing is not called untaken, and one that answers is not stopped", async () => {
    for (const over of [{ amount_captured_minor: undefined }, { amount_refunded_minor: undefined }, { amount_captured_minor: "a lot" }]) {
      booking().status = "scheduled"; rows["rent_buddy_booking_payments"] = [attempt({ ...ENDED, ...over })];
      assert.equal((await cancel()).body.payment, "unknown", JSON.stringify(over));
    }
    rows["rent_buddy_booking_payments"] = [attempt({ ...ENDED, provider_cancel_owed: undefined })];
    assert.equal(await shown(), "pending", "whether its end is still owed is not known");
    assert.deepEqual(stopped, []);
  });

  it("is said whoever cancelled the booking, and not before it is cancelled", async () => {
    for (const status of ["requested", "confirmed", "scheduled", "in_progress", "completed", "disputed", "declined", "expired"]) {
      booking().status = status;
      assert.equal(await shown(), undefined, status);
    }
    for (const status of ["cancelled", "cancelled_by_traveler", "cancelled_by_buddy"]) {
      booking().status = status;
      assert.equal(await shown(), "pending", status);
    }
  });

  it("the Buddy who cancels hears nothing about the payment, and the payer finds it on the booking", async () => {
    assert.deepEqual(await cancel(BUDDY), { status: 200, body: { ok: true } });
    assert.equal(await shown(BUDDY), undefined);
    assert.equal(await shown(PAYER), "pending");
  });

  describe("asks the processor to end the payment, whoever cancels", () => {
    const PLAN = "ffffffff-0000-4000-8000-000000000006", OTHER = "ffffffff-0000-4000-8000-000000000007";
    let asked: string[];
    beforeEach(() => { asked = []; _setTestStopDeps(() => ({ store: { listPaymentsForBooking: async (id: string) => { asked.push(`${id} ${booking().status}`); return { ok: true, value: [] }; } } }) as any); });
    after(() => _setTestStopDeps(null));
    /** The routes that answer a Buddy do not wait for it. */
    const settled = async () => { for (let i = 0; i < 50 && !asked.length; i++) await new Promise((r) => setTimeout(r, 5)); await new Promise((r) => setTimeout(r, 20)); return asked; };
    const post = async (who: string, path: string, body: Row) => {
      _setTestClient(client(who) as any, true);
      return (await fetch(base.replace(/\/bookings\/.*/, path), { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer t" }, body: JSON.stringify(body) })).status;
    };
    /** The database function that cancels, as a route calls it. */
    const cancels = (name: string, status: string) => { onRpc = (fn) => { if (fn === name) booking().status = status; return { data: fn === name ? { ok: true } : null, error: null }; }; };

    it("the traveller and the Buddy", async () => {
      assert.equal((await cancel()).status, 200);
      assert.deepEqual(await settled(), [`${BOOKING} cancelled_by_traveler`], "once, and after the cancellation was stored");
      asked = []; booking().status = "scheduled";
      assert.equal((await cancel(BUDDY)).status, 200);
      assert.deepEqual(await settled(), [`${BOOKING} cancelled_by_buddy`]);
    });

    it("a Buddy who gives a quoted booking up, and not one whose release was refused", async () => {
      booking().rab_quote_version = 1;
      const release = { action: "release", buddyId: PROFILE, quoteVersion: 1, generation: 0, actionKey: OTHER };
      cancels("rab_quote_action", "cancelled_by_buddy");
      assert.equal(await post(BUDDY, `/bookings/${BOOKING}/appointment-actions`, release), 200);
      assert.deepEqual(await settled(), [`${BOOKING} cancelled_by_buddy`]);
      asked = []; booking().status = "scheduled";
      onRpc = (fn) => fn === "rab_quote_action" ? { data: null, error: { code: "P0001", message: "quote_changed" } } : { data: null, error: null };
      assert.equal(await post(BUDDY, `/bookings/${BOOKING}/appointment-actions`, release), 409);
      assert.deepEqual(await settled(), []);
    });

    for (const [action, fn] of [["withdraw", "rab_withdraw_unserved"], ["close", "rab_close_late_rescue"]] as const) {
      it(`a late booking that is given up: ${action}`, async () => {
        cancels(fn, "cancelled");
        assert.equal(await post(PAYER, `/bookings/${BOOKING}/late-rescue`, { action, generation: 0, revision: 0 }), 200);
        assert.deepEqual(await settled(), [`${BOOKING} cancelled`]);
      });
    }

    it("a service plan that is discarded: each of its bookings, and none when it was refused", async () => {
      rows["rab_service_members"] = [{ plan_id: PLAN, booking_id: BOOKING }, { plan_id: PLAN, booking_id: OTHER }, { plan_id: OTHER, booking_id: PLAN }];
      const discard = { action: "discard", token: "a".repeat(64) };
      cancels("rab_plan_discard", "cancelled");
      assert.equal(await post(PAYER, `/service-plans/${PLAN}/decisions`, discard), 200);
      assert.deepEqual(await settled(), [`${BOOKING} cancelled`, `${OTHER} cancelled`]);
      asked = []; onRpc = () => ({ data: null, error: { code: "P0001", message: "plan_changed" } });
      assert.notEqual(await post(PAYER, `/service-plans/${PLAN}/decisions`, discard), 200);
      assert.deepEqual(await settled(), []);
    });

    it("a processor that fails, or a store that cannot be read, does not undo the cancellation", async () => {
      _setTestStopDeps(() => { throw new Error("not configured"); });
      assert.deepEqual(await cancel(), { status: 200, body: { ok: true, payment: "pending" } });
      booking().status = "scheduled";
      _setTestStopDeps(() => ({ store: { listPaymentsForBooking: async () => ({ ok: false, detail: "down" }) } }) as any);
      assert.deepEqual(await cancel(), { status: 200, body: { ok: true, payment: "pending" } });
      assert.equal(booking().status, "cancelled_by_traveler");
    });
  });

  describe("the Buddy cancelled and money is still here: the payer reads what becomes of it", () => {
    const page = async (who = PAYER) => { const { cancelledPayment, moneyBack } = (await ask(who)).body.booking; return [cancelledPayment, moneyBack]; };
    const won = { d1: { accepted: { state: "won", amountMinor: 10000, currency: "USD", updatedAt: "2099-07-02T00:00:00Z" }, reconcile: null } };
    const report = (over: Row = {}): Row => ({ id: "rep-1", booking_id: BOOKING, reporter_id: PAYER, category: "refund_request", details: "x", status: "open", admin_notes: "Needs a decision: y.", created_at: "2099-07-01T00:00:00Z", updated_at: "2099-07-01T00:00:00Z", ...over });
    beforeEach(() => {
      Object.assign(booking(), { status: "cancelled_by_buddy", cancelled_at: new Date().toISOString() });
      rows["rent_buddy_booking_payments"] = [attempt(CAPTURED)];
    });

    it("it goes back by itself, also while another payment is open, and the Buddy reads nothing about it", async () => {
      assert.deepEqual(await page(), ["captured", "by_itself"]);
      assert.deepEqual(await page(BUDDY), [undefined, undefined]);
      rows["rent_buddy_booking_payments"]!.push(attempt({ id: "pay-2", attempt_no: 2, intent_ref: "pi_2" }));
      assert.deepEqual(await page(), ["captured_and_pending", "by_itself"]);
    });

    it("support looks first: a dispute that was won, a refund that failed, a missing time, and whatever support has", async () => {
      rows["rent_buddy_booking_payments"] = [attempt({ ...CAPTURED, disputes: won })];
      assert.deepEqual(await page(), ["captured", "support"]);
      rows["rent_buddy_booking_payments"] = [attempt(CAPTURED)];
      const refund = (state: string) => ({ id: "ref-1", booking_payment_id: "pay-1", provider: "fake", idempotency_key: "k", refund_ref: "re_1", state, reason: "support_decision", amount_minor: 100, currency: "USD", refund_platform_fee: true,
        requested_by_role: "admin", requested_by_party_id: null, last_snapshot: null, created_at: "2099-07-01T00:00:00Z", updated_at: "2099-07-01T00:00:00Z" });
      for (const [state, want] of [["failed", "support"], ["canceled", "support"], ["pending", "by_itself"], ["refused", "by_itself"]]) {
        rows["rent_buddy_payment_refunds"] = [refund(state!)];
        assert.deepEqual(await page(), ["captured", want], state);
      }
      rows["rent_buddy_payment_refunds"] = [];
      for (const time of ["cancelled_at", "start_time"]) {
        const was = booking()[time]; booking()[time] = null;
        assert.deepEqual(await page(), ["captured", "support"], time);
        booking()[time] = was;
      }
      rows["rent_buddy_support_reports"] = [report()];
      assert.deepEqual(await page(), ["captured", "support"], "refused for another reason");
      rows["rent_buddy_support_reports"] = [report({ status: "closed", updated_at: "2199-01-01T00:00:00Z" })];
      assert.deepEqual(await page(), ["captured", undefined], "support has closed it, and the money is still here");
      rows["rent_buddy_support_reports"] = [report({ status: "closed", updated_at: "2001-01-01T00:00:00Z" })];
      assert.deepEqual(await page(), ["captured", "by_itself"], "closed before the Buddy cancelled, so about something else");
    });

    it("is asked only when there is such money: nobody else's cancellation, no other payment, and no booking that stands", async () => {
      onRead = (table) => assert.ok(!["rent_buddy_support_reports", "rent_buddy_payment_refunds"].includes(table), table);
      for (const status of ["cancelled", "cancelled_by_traveler", "scheduled"]) {
        booking().status = status;
        assert.deepEqual(await page(), [status === "scheduled" ? undefined : "captured", undefined], status);
      }
      booking().status = "cancelled_by_buddy";
      for (const [want, over] of [["pending", {}], ["ended", ENDED], ["returned", { ...CAPTURED, state: "refunded", amount_refunded_minor: 10000 }]] as const) {
        rows["rent_buddy_booking_payments"] = [attempt(over)];
        assert.deepEqual(await page(), [want, undefined]);
      }
    });

    it("cannot be read, or not in time: the page still says that the money was taken, and promises nothing", { timeout: 20_000 }, async () => {
      for (const table of ["rent_buddy_support_reports", "rent_buddy_payment_refunds"]) {
        broken = { [table]: { code: "57014", message: "canceling statement due to statement timeout" } };
        assert.deepEqual(await page(), ["captured", undefined], table);
        broken = {}; silent = table;
        const began = Date.now();
        assert.deepEqual(await page(), ["captured", undefined], table);
        assert.ok(Date.now() - began < 4000, "and it is not waited for");
        silent = null;
      }
    });
  });

  it("cancelling twice is one cancellation with the same answer, and the booking still shows the payment", async () => {
    const both = await Promise.all([cancel(), cancel()]);
    assert.deepEqual(both.map((r) => r.status), [200, 200]);
    assert.deepEqual(both[1]!.body, both[0]!.body);
    assert.equal(await shown(), "pending");
  });
});
