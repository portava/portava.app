/**
 * Cancelling a Buddy booking on a trip with a Trail never tells the payer that its payment is
 * cancelled while the processor can still take it (owner decision, 2026-12-18).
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
import { paymentOutcome } from "../services/payments/bookingPayments/cancelledBookingPayment.js";
import { BOOKING_PAYMENT_STATES } from "../services/payments/bookingPayments/model.js";

const BUDDY = "aaaaaaaa-0000-4000-8000-000000000001", PAYER = "bbbbbbbb-0000-4000-8000-000000000002";
const PROFILE = "cccccccc-0000-4000-8000-000000000003", BOOKING = "dddddddd-0000-4000-8000-000000000004";
const TRIP = "eeeeeeee-0000-4000-8000-000000000005";
type Row = Record<string, any>;

const attempt = (over: Row = {}): Row => ({
  id: "pay-1", booking_id: BOOKING, attempt_no: 1, provider: "fake", idempotency_key: "k1", intent_ref: "pi_1", recipient_ref: "acct_1", recipient_party_id: "party-b",
  charge_model: "direct", state: "processing", intent_state: "processing", currency: "USD", amount_minor: 10000, service_minor: 10000, payer_fee_minor: 0, tip_minor: 0, tax_minor: 0,
  commission_minor: 1500, platform_payer_fee_minor: 0, platform_tax_minor: 0, commission_bps: 1500, commission_rule_version: "v1", tax_provider: "fake", tax_calculation_refs: [],
  buyer_market: "VN", seller_market: "VN", amount_captured_minor: 0, amount_refunded_minor: 0, platform_fee_collected_minor: 0, platform_fee_refunded_minor: 0, settlement: null,
  last_snapshot: null, failure_reason: null, provider_cancel_owed: false, payout_id: null, created_at: "2099-07-01T00:00:00Z", updated_at: "2099-07-01T00:00:00Z", ...over });
const CAPTURED = { state: "succeeded", intent_state: "succeeded", amount_captured_minor: 10000 };
const ENDED = { state: "canceled", intent_state: "canceled" };

let rows: Record<string, Row[]>, broken: Record<string, object>, onRead: (table: string) => void;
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
  const one = async () => { const r = run(); return r.error ? r : { data: r.data![0] ?? null, error: null }; };
  const q: any = new Proxy({}, { get: (_, name: string) => {
    if (name === "then") return (ok: any, no: any) => Promise.resolve().then(run).then(ok, no);
    if (name === "eq") return (c: string, v: unknown) => { tests.push((r) => !(c in r) || r[c] === v); return q; };
    if (name === "in") return (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return q; };
    if (name === "update") return (p: Row) => { patch = p; return q; };
    if (name === "limit") return (n: number) => { most = n; return q; };
    if (name === "maybeSingle" || name === "single") return one;
    return () => q;
  } });
  return q;
}
const client = (user: string) => ({
  auth: { getUser: async () => ({ data: { user: { id: user } }, error: null }) },
  from: query, rpc: async () => ({ data: null, error: null }), channel: () => ({ send: async () => "ok", subscribe: () => {} }), removeChannel: async () => {},
});

describe("what is said about a payment", () => {
  const of = (over: Row) => ({ state: "processing", intentRef: "pi_1", intentState: "processing", amountCapturedMinor: 0, amountRefundedMinor: 0, ...over }) as any;

  it("an attempt without money is over only when the processor says canceled, or never had it", () => {
    for (const state of BOOKING_PAYMENT_STATES) {
      assert.equal(paymentOutcome([of({ state, intentState: "requires_confirmation" })]), state === "canceled" ? null : "pending", state);
      assert.equal(paymentOutcome([of({ state, intentState: "canceled" })]), null, `${state}, read back as canceled`);
    }
    assert.equal(paymentOutcome([of({ state: "creating", intentRef: null, intentState: null })]), "pending", "asked for, and no answer yet");
    assert.equal(paymentOutcome([of({ state: "failed", intentRef: null, intentState: null })]), null, "refused before it existed");
    assert.equal(paymentOutcome([of({ state: "failed", intentState: "requires_payment_method" })]), "pending", "a declined one can be confirmed again");
    assert.equal(paymentOutcome([]), null);
  });

  it("money that was taken is said until all of it came back", () => {
    const taken = { state: "succeeded", intentState: "succeeded", amountCapturedMinor: 500 };
    assert.equal(paymentOutcome([of(taken)]), "captured");
    assert.equal(paymentOutcome([of({ ...taken, state: "partially_refunded", amountRefundedMinor: 499 })]), "captured");
    assert.equal(paymentOutcome([of({ ...taken, state: "refunded", amountRefundedMinor: 500 })]), null);
    assert.equal(paymentOutcome([of({ ...taken, state: "reversed" })]), null, "a lost dispute took it back");
    assert.equal(paymentOutcome([of({ ...taken, state: "refunded", amountRefundedMinor: 500 }), of({})]), "pending", "a second attempt is still open");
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
    broken = {}; onRead = () => {};
    rows = {
      feature_flags: [{ enabled: true }],
      rent_buddy_profiles: [{ id: PROFILE, user_id: BUDDY, status: "active", admin_status: "active", cancel_count: 0 }],
      rent_buddy_bookings: [{ id: BOOKING, buddy_id: PROFILE, traveler_id: PAYER, trip_id: TRIP, status: "scheduled", booking_date: "2099-08-01", start_time: "10:00", duration_h: 2,
        total_usd: 100, city: "Da Nang", category: "city", payment_mode: "full_in_app", payment_status: "pending", rab_quote_version: null }],
      trail_itinerary_requests: [{ id: "review-1", trip: TRIP }],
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

  it("goes ahead, and the payer hears that the payment is pending until the processor has answered", async () => {
    assert.equal(await shown(), undefined, "nothing is cancelled yet");
    assert.deepEqual(await cancel(), { status: 200, body: { ok: true, payment: "pending" } });
    assert.equal(booking().status, "cancelled_by_traveler");
    assert.equal(await shown(), "pending");
    Object.assign(rows["rent_buddy_booking_payments"]![0]!, CAPTURED);
    assert.equal(await shown(), "captured", "it went through after all");
    Object.assign(rows["rent_buddy_booking_payments"]![0]!, { state: "refunded", amount_refunded_minor: 10000 });
    assert.equal(await shown(), undefined);
  });

  it("is silent about a payment only when the processor ended it", async () => {
    rows["rent_buddy_booking_payments"] = [attempt(ENDED)];
    assert.deepEqual(await cancel(), { status: 200, body: { ok: true } });
    assert.equal(await shown(), undefined);
  });

  it("the payment is read after the booking was cancelled, so a capture that lands meanwhile is not missed", async () => {
    rows["rent_buddy_booking_payments"] = [attempt(ENDED)];
    onRead = (table) => { if (table === "rent_buddy_booking_payments") assert.equal(booking().status, "cancelled_by_traveler"); };
    // A second worker's attempt: opened before the cancellation, recorded while it is being written.
    const write = booking(); let status = write.status;
    Object.defineProperty(write, "status", { enumerable: true, get: () => status, set: (v) => { status = v; rows["rent_buddy_booking_payments"]!.push(attempt({ id: "pay-2", attempt_no: 2, intent_ref: "pi_2", ...CAPTURED })); } });
    assert.deepEqual(await cancel(), { status: 200, body: { ok: true, payment: "captured" } });
  });

  it("says unknown, not nothing, when the payments or the Trail cannot be read", async () => {
    for (const table of ["rent_buddy_booking_payments", "trail_itinerary_requests"]) {
      booking().status = "scheduled"; broken = { [table]: { code: "57014", message: "canceling statement due to statement timeout" } };
      assert.deepEqual(await cancel(), { status: 200, body: { ok: true, payment: "unknown" } }, table);
      assert.equal(await shown(), "unknown", table);
    }
  });

  it("the Buddy who cancels hears nothing about the payment, and the payer finds it on the booking", async () => {
    assert.deepEqual(await cancel(BUDDY), { status: 200, body: { ok: true } });
    assert.equal(await shown(BUDDY), undefined);
    assert.equal(await shown(PAYER), "pending");
  });

  it("cancelling twice is refused the second time, and the booking still shows the payment", async () => {
    const both = await Promise.all([cancel(), cancel()]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.equal(await shown(), "pending");
  });

  it("other bookings answer as before: no trip, a trip without a Trail, and a database without Trails", async () => {
    for (const change of [() => { booking().trip_id = null; }, () => { rows["trail_itinerary_requests"] = []; }, () => { broken = { trail_itinerary_requests: { code: "PGRST205", message: "no table" } }; }]) {
      booking().status = "scheduled"; booking().trip_id = TRIP; change();
      assert.deepEqual(await cancel(), { status: 200, body: { ok: true } });
      assert.equal(await shown(), undefined);
    }
  });
});
