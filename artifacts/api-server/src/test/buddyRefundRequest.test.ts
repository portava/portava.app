/**
 * A traveller asks for a refund from the booking (owner decisions, 2026-12-18): every payment attempt that the
 * processor still has open is ended, the request stays pending until the processor confirms, and money that was
 * taken goes through the refund process.
 *
 * The real routes over HTTP and the real checkout, refund and webhook code, with the fake processor, the in-memory
 * payment store and an in-memory support queue. The queue's own table and SQL are in db/rabRefundRequests.db.test.ts.
 *
 * Run: node --import tsx/esm --test src/test/buddyRefundRequest.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { startBuddyRequestSweeper, stopBuddyRequestSweeper } from "../lib/rentBuddyRequestSweeper.js";
import { createRefundRequestsRouter } from "../routes/rentABuddyRefundRequests.js";
import { createFakePaymentProvider, type FakePaymentProvider } from "../services/payments/FakePaymentProvider.js";
import { guardPaymentProvider } from "../services/payments/PaymentProvider.js";
import { enforcePaymentPolicy } from "../services/payments/providerRegistry.js";
import { STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV, createStripeConnectProvider } from "../services/payments/StripeConnectProvider.js";
import { createFakeTaxProvider } from "../services/payments/TaxProvider.js";
import { _setTestStopDeps, PAYMENT_STOP_LIMIT_MS, readPaymentOutcome, stopPaymentsOf } from "../services/payments/bookingPayments/cancelledBookingPayment.js";
import { stopCancelledBooking, stopCancelledPayments, supabaseCancelledPayments, type CancelledPayments, type ForSupport } from "../services/payments/bookingPayments/cancelledBookingStop.js";
import { confirmBookingPayment, startBookingCheckout } from "../services/payments/bookingPayments/checkout.js";
import type { PaymentSliceDeps } from "../services/payments/bookingPayments/deps.js";
import type { BookingForPayment } from "../services/payments/bookingPayments/model.js";
import { startRecipientOnboarding } from "../services/payments/bookingPayments/recipients.js";
import { handToSupport, retryRefundRequests, type RefundRequestRow, type RefundRequestStore } from "../services/payments/bookingPayments/refundRequests.js";
import { requestBookingRefund } from "../services/payments/bookingPayments/refunds.js";
import { captureKeys } from "../services/payments/bookingPayments/ledgerPostings.js";
import { processPaymentWebhook } from "../services/payments/bookingPayments/webhookProcessor.js";
import { createMemoryLedger, withCaptureTimes, createMemoryStore, type MemoryStore } from "./helpers/memoryBookingPayments.js";
import { createStripeSimulator, type StripeSimulator } from "./helpers/stripeSimulator.js";

const LOCAL = { NODE_TEST_CONTEXT: "child-v8" } as unknown as NodeJS.ProcessEnv;
const TRAVELER = "traveler-1", BUDDY = "buddy-user-1", BOOKING = "dddddddd-0000-4000-8000-000000000004";
const USERS: Record<string, string> = { "t-traveler": TRAVELER, "t-buddy": BUDDY, "t-stranger": "stranger-9" };
const START = "2026-08-20T15:00:00.000Z", BEFORE = new Date("2026-08-10T12:00:00.000Z"), AFTER = new Date("2026-08-20T16:00:00.000Z");

let fake: FakePaymentProvider, store: MemoryStore, deps: PaymentSliceDeps, now: Date, flag: boolean;
let queue: RefundRequestRow[], queueDown: Partial<Record<keyof RefundRequestStore, boolean>>, server: http.Server, base: string;

/** The next `n` readers of the queue all read it before any of them goes on. */
let meet: { left: number; all: Promise<void>; go: () => void } | null = null;
const together = (n: number) => { let go!: () => void; const all = new Promise<void>((r) => { go = r; }); meet = { left: n, all, go }; };

/** The table's rules: one row per id, and a note only on an open row whose notes are as they were read. */
const requests: RefundRequestStore = {
  async list(bookingId, reporterId) {
    if (queueDown.list) return { ok: false, detail: "down" };
    const value = queue.filter((r) => r.bookingId === bookingId && r.reporterId === reporterId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (meet) { const m = meet; if (--m.left === 0) { meet = null; m.go(); } await m.all; }
    return { ok: true, value };
  },
  async insert(row) {
    if (queueDown.insert) return { ok: false, conflict: false, detail: "down" };
    if (queue.some((r) => r.id === row.id)) return { ok: false, conflict: true, detail: "stored" };
    queue.push(row);
    return { ok: true };
  },
  async note(held, patch) {
    if (queueDown.note) return { ok: false, conflict: false, detail: "down" };
    const i = queue.findIndex((r) => r.id === held.id && r.status === "open" && r.notes === held.notes);
    if (i < 0) return { ok: false, conflict: true, detail: "changed" };
    queue[i] = { ...queue[i]!, ...patch };
    return { ok: true };
  },
  async say(held, patch) {
    if (queueDown.say) return { ok: false, conflict: false, detail: "down" };
    const i = queue.findIndex((r) => r.id === held.id && ["open", "in_review"].includes(r.status) && r.updatedAt === held.updatedAt);
    if (i < 0) return { ok: false, conflict: true, detail: "changed" };
    queue[i] = { ...queue[i]!, ...patch };
    return { ok: true };
  },
  async pass(id, updatedAt) {
    const i = queue.findIndex((r) => r.id === id && r.status === "open");
    if (i < 0) return { ok: false, conflict: true, detail: "changed" };
    queue[i] = { ...queue[i]!, updatedAt };
    return { ok: true };
  },
  async waiting(newSince, limit) {
    const open = queue.filter((r) => r.status === "open").sort((a, b) => a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0);
    const fresh = open.filter((r) => r.notes === null && r.createdAt >= newSince), held = open.filter((r) => /^Automatic.*\(auto .{8}\)$/s.test(r.notes ?? ""));
    return { ok: true, value: [...fresh.slice(0, limit), ...held.slice(0, limit)] };
  },
};
/** What a note says, without the code that tells whether somebody has changed it. */
const noted = (i = 0) => queue[i]!.notes?.replace(/ \(auto [0-9a-f]{8}\)$/, "") ?? null;
const later = (ms: number) => { now = new Date(now.getTime() + ms); };
const HOUR = 3_600_000, WAITS = "Automatic: waiting for the payment provider to confirm. No decision is needed yet.";
/** The first attempt, or another, is taken late: at the processor, after the bank had refused it. */
async function takenLate(i = 0) {
  clocks();
  const first = attempts()[i]!;
  const r = await fake.confirmPaymentIntent({ intent: { intentRef: first.intentRef!, chargeModel: first.chargeModel, recipientRef: first.recipientRef }, idempotencyKey: `late${i || ""}`, paymentMethodRef: "fake_pm", returnUrl: null } as any);
  assert.equal(r.status, "ok");
}
const client = {
  auth: { getUser: async (token: string) => USERS[token] ? { data: { user: { id: USERS[token] } }, error: null } : { data: { user: null }, error: { message: "invalid token" } } },
  from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { enabled: flag }, error: null }) }; return q; },
};

const seed = (over: Partial<BookingForPayment> = {}) => store.bookings.set(BOOKING, {
  bookingId: BOOKING, status: "confirmed", paymentStatus: "not_required", travelerId: TRAVELER, buddyProfileId: "bp-1", buddyUserId: BUDDY, serviceCountry: "US",
  serviceMinor: 4000, currency: "USD", startsAt: START, startBasis: "city_timezone", completedAt: null, disputeWindowExpiresAt: null, isTestBooking: false, paymentMode: "full_in_app",
  ...store.bookings.get(BOOKING), ...over,
});
/** The processor's clock goes with ours. It never goes back. */
const clocks = () => { const behind = now.getTime() - fake.control.nowMs(); if (behind > 0) fake.control.advanceClock(behind); };
const heard = async () => { clocks(); for (const d of fake.control.webhooks.deliver()) assert.equal((await processPaymentWebhook(deps, d)).httpStatus, 200); };
const checkout = async () => { clocks(); assert.equal((await startBookingCheckout(deps, { bookingId: BOOKING, actorUserId: TRAVELER })).httpStatus, 201); };
const confirm = (pm = "fake_pm") => clocks() ?? confirmBookingPayment(deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: pm, returnUrl: null });
const attempts = () => [...store.payments.values()];
const refunds = () => [...store.refunds.values()];
const taken = () => attempts().reduce((sum, p) => sum + p.amountCapturedMinor, 0);
/** The processor's own record of an attempt, not ours. */
const atProcessor = async (i = 0) => {
  const p = attempts()[i]!, r = await fake.getPaymentIntent({ intentRef: p.intentRef!, chargeModel: p.chargeModel, recipientRef: p.recipientRef });
  assert.equal(r.status, "ok");
  return (r as { value: { state: string } }).value.state;
};
/** The bank's check fails, and the processor keeps the payment open. */
async function declined() {
  await checkout();
  fake.control.script.requireActionOnNextConfirm();
  assert.equal((await confirm("fake_pm_3ds")).httpStatus, 202);
  fake.control.completePayerAction(attempts().at(-1)!.intentRef!, "failed");
  await heard();
}
/**
 * Two attempts stand side by side, and the bank refused the first. A checkout that ends the first one before it opens
 * another (claude/finance-attempts) does not leave this behind, but an older server may have.
 */
async function twoAttempts() {
  await declined();
  const first = attempts()[0]!;
  store.payments.set(first.id, { ...first, state: "canceled", intentState: "canceled", providerCancelOwed: false });
  await checkout();
  store.payments.set(first.id, first);
}
async function paid() { await checkout(); assert.equal((await confirm()).httpStatus, 200); await heard(); assert.equal(taken(), 4400); }

const ask = async (method = "GET", body?: unknown, token: string | null = "t-traveler", booking = BOOKING) => {
  const r = await fetch(`${base}/${booking}/refund-request`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() as Record<string, any>, cache: r.headers.get("cache-control") };
};
const submit = (body: unknown = { reason: "cancelled" }, token?: string) => ask("POST", body, token);
const told = (r: { status: number; body: Record<string, any> }) => [r.status, r.body["payment"], r.body["request"]?.progress];
const sweep = () => retryRefundRequests(deps, requests);
/** Every payment, as many to a page as asked: which of them are due is decided by what it does with each (the real query is in the database suite). */
const inPages = (size: number): CancelledPayments => async (after) => {
  const all = attempts().filter((p) => after === null || p.id > after).sort((a, b) => a.id < b.id ? -1 : 1);
  return { ok: true, value: { last: all.length <= size, rows: all.slice(0, size).map((p) => ({ paymentId: p.id, bookingId: p.bookingId, due: true })) } };
};
/** The sweep over the payments of cancelled bookings. */
const toSupport = (found: ForSupport) => handToSupport(deps, requests, found);
const stops = (until?: number) => stopCancelledPayments(deps, inPages(200), toSupport, until);
const said = () => readPaymentOutcome(store, BOOKING);
/** Cancelled the way a route does it: stored first, and then the processor is asked at once. */
const cancel = async (status = "cancelled_by_traveler") => { seed({ status, cancelledAt: now.toISOString() }); await stopPaymentsOf(null, [BOOKING]); };
/** Paid in the moment after the cancellation, before the processor was asked to stop it. */
const paidAfter = async (status: string, over: Partial<BookingForPayment> = {}, at = now) => {
  await checkout(); now = at; seed({ status, cancelledAt: now.toISOString(), ...over });
  later(10_000); await takenLate(); await heard();
  assert.equal(taken(), 4400);
};
const silentProcessor = () => { deps = { ...deps, provider: { ...deps.provider, cancelPaymentIntent: async () => ({ status: "unavailable", reason: "provider_unreachable", retriable: true }) as any } }; };

before(async () => {
  const app = express().use(express.json()).use("/api", createRefundRequestsRouter(() => deps, () => requests));
  await new Promise<void>((r) => { server = app.listen(0, "127.0.0.1", () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/rent-a-buddy/bookings`;
});
after(async () => { _setTestStopDeps(null); await new Promise((r) => setTimeout(r, 250)); await new Promise((r) => server.close(r)); _setTestClient(null as any, true); _setTestServiceClient(null as any); });
beforeEach(async () => {
  fake = createFakePaymentProvider({ env: LOCAL }); store = createMemoryStore(); now = BEFORE; flag = true; queue = []; queueDown = {}; meet = null;
  const tax = createFakeTaxProvider({ env: LOCAL });
  let n = 0;
  deps = {
    provider: enforcePaymentPolicy(guardPaymentProvider(fake, () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }), tax, store, ledger: withCaptureTimes(createMemoryLedger(), () => now),
    paymentsOperational: () => ({ operational: true, reason: "ok" }), bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", newId: () => `id-${++n}`, now: () => now,
  };
  _setTestClient(client as any, true); _setTestServiceClient(client as any); _setTestStopDeps(() => deps);
  seed();
  const r = await startRecipientOnboarding(deps, { userId: BUDDY, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
  fake.control.setRecipientOnboarding(String(r.body["recipientRef"]), "verified");
  await heard();
});

describe("nothing was taken yet", () => {
  it("a payment that waits for the payer is ended at the processor, and only then called ended", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    assert.deepEqual(told(await ask()), [200, "pending", undefined]);
    assert.deepEqual(told(await submit()), [201, "ended", "finished"]);
    assert.equal(await atProcessor(), "canceled");
    assert.equal(store.bookings.get(BOOKING)!.paymentStatus, "failed");
    assert.deepEqual([queue.length, queue[0]!.status], [1, "resolved"]);
    assert.notEqual((await confirm()).httpStatus, 200, "a late confirmation takes nothing");
    await heard();
    assert.equal(taken(), 0);
  });

  it("an attempt that failed at the bank is ended too, and one next to it", async () => {
    await twoAttempts(); seed({ status: "cancelled_by_traveler" });
    assert.deepEqual([attempts().map((p) => p.state), await atProcessor(0)], [["failed", "awaiting_payment"], "requires_payment_method"]);
    assert.deepEqual(told(await submit()), [201, "ended", "finished"]);
    assert.deepEqual([await atProcessor(0), await atProcessor(1)], ["canceled", "canceled"]);
  });

  it("one attempt alone that failed at the bank: our records said that nothing was taken, the processor still had it open", async () => {
    await declined(); seed({ status: "cancelled_by_traveler" });
    assert.deepEqual(told(await submit()), [201, "ended", "finished"]);
    assert.equal(await atProcessor(), "canceled");
  });

  it("the processor does not answer: it stays pending, and the sweep ends it once it answers", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    assert.deepEqual(told(await submit()), [201, "pending", "waiting"]);
    assert.equal(await atProcessor(), "requires_confirmation");
    assert.deepEqual(told(await ask()), [200, "pending", "waiting"]);
    assert.equal(await sweep(), 1);
    assert.deepEqual(told(await ask()), [200, "ended", "finished"]);
    assert.deepEqual([await atProcessor(), await sweep()], ["canceled", 0]);
  });

  it("the processor ended it and the answer could not be recorded: not called ended, and the next try records it", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    store.failNext("updatePayment");
    assert.deepEqual(told(await submit()), [201, "pending", "waiting"]);
    await sweep();
    assert.deepEqual(told(await ask()), [200, "ended", "finished"]);
  });

  it("the payer's confirmation arrives first: pending until the capture is on record, then refunded once", async () => {
    await checkout();
    const confirmed = await confirm();
    assert.equal(confirmed.httpStatus, 200);
    seed({ status: "cancelled_by_traveler" });
    assert.deepEqual(told(await submit()), [201, "pending", "waiting"], "the processor refused to end it, and no webhook was heard");
    assert.equal(refunds().length, 0);
    await heard();
    assert.deepEqual(told(await ask()), [200, "captured", "waiting"]);
    await sweep(); await sweep();
    assert.deepEqual([refunds().length, refunds()[0]!.reason], [1, "cancelled_before_service"]);
    assert.deepEqual(told(await ask()), [200, "captured", "waiting"], "asked for is not returned");
    await heard(); await sweep();
    assert.deepEqual(told(await ask()), [200, "returned", "finished"]);
    assert.equal(refunds().length, 1);
  });

  it("no payment in the app at all: a person looks at it, and nothing is said to be cancelled", async () => {
    seed({ status: "cancelled_by_traveler" });
    assert.deepEqual(told(await submit({ reason: "wrong_charge", details: "My bank shows a charge." })), [201, "none", "support"]);
    assert.match(queue[0]!.notes!, /^Needs a decision: our records show no payment in the app/);
    assert.equal(queue[0]!.details, "Reason: The amount or the number of payments is wrong\nMy bank shows a charge.");
    assert.equal(await sweep(), 0);
  });
});

describe("money was taken", () => {
  it("a booking that was cancelled before its start is refunded in full, once, however often it is asked", async () => {
    await paid(); seed({ status: "cancelled_by_traveler" });
    together(3);
    const all = await Promise.all([submit(), submit(), submit()]);
    assert.deepEqual(all.map((r) => r.status).sort(), [200, 200, 201]);
    assert.deepEqual([queue.length, refunds().length], [1, 1]);
    await heard(); await sweep();
    assert.deepEqual(told(await ask()), [200, "returned", "finished"]);
    assert.deepEqual([attempts()[0]!.amountRefundedMinor, refunds().length], [4400, 1]);
  });

  it("another attempt is still open: it is ended although the money of the first waits for a person", async () => {
    await twoAttempts(); await takenLate(); await heard();
    now = AFTER; seed({ status: "cancelled_by_traveler", cancelledAt: now.toISOString() });
    assert.deepEqual(told(await ask()), [200, "captured_and_pending", undefined]);
    assert.deepEqual(told(await submit()), [201, "captured", "support"]);
    assert.deepEqual([await atProcessor(1), refunds().length], ["canceled", 0]);
    assert.match(queue[0]!.notes!, /^Needs a decision: the booking had already started when the refund was asked for\.$/);
  });

  it("the same while the processor does not answer: a person decides, and the open attempt is still being ended", async () => {
    await twoAttempts(); await takenLate(); await heard();
    now = AFTER; seed({ status: "cancelled_by_traveler", cancelledAt: now.toISOString() });
    const answering = deps;
    deps = { ...deps, provider: { ...deps.provider, cancelPaymentIntent: async () => ({ status: "unavailable", reason: "provider_unreachable" }) as any } };
    assert.deepEqual(told(await submit()), [201, "captured_and_pending", "support"]);
    deps = answering;
    assert.match(noted()!, /^Automatic, and needs a decision: the booking had already started when the refund was asked for\. Another payment attempt is still being ended\.$/);
    assert.equal(await sweep(), 1);
    assert.deepEqual([await atProcessor(1), await sweep()], ["canceled", 0]);
    assert.match(queue[0]!.notes!, /^Needs a decision: /);
    assert.deepEqual(told(await ask()), [200, "captured", "support"]);
  });

  it("a booking that is not cancelled is not refunded by itself", async () => {
    await paid();
    for (const status of ["completed", "in_progress", "disputed", "confirmed"]) {
      queue = []; seed({ status, completedAt: status === "completed" ? BEFORE.toISOString() : null });
      assert.deepEqual(told(await submit({ reason: "not_as_agreed", details: "We stopped after an hour." })), [201, "captured", "support"], status);
      const why = `eeds a decision: the booking is not cancelled (${status}). It was asked for before the start.`;
      assert.equal(noted(), status === "confirmed" ? `Automatic, and n${why} If it is cancelled before its start, the refund goes on by itself.` : `N${why}`);
    }
    assert.equal(refunds().length, 0);
  });

  it("a refund that the provider gave up on is not sent again by itself", async () => {
    await paid(); seed({ status: "cancelled_by_traveler" });
    assert.deepEqual(told(await submit()), [201, "captured", "waiting"]);
    const sent = refunds()[0]!;
    store.refunds.set(sent.id, { ...sent, state: "failed" });
    for (let i = 0; i < 3; i++) await sweep();
    assert.equal(refunds().length, 1);
    assert.match(queue[0]!.notes!, /^Needs a decision: the payment provider could not complete the refund\./);
    assert.deepEqual(told(await ask()), [200, "captured", "support"]);
  });
});

describe("money that the first refund did not cover", () => {
  it("two attempts were both taken: each is being refunded, or a person is told. Never that no decision is needed", async () => {
    await twoAttempts(); await takenLate(); assert.equal((await confirm()).httpStatus, 200); await heard();
    assert.deepEqual(attempts().map((p) => p.amountCapturedMinor), [4400, 4400]);
    seed({ status: "cancelled_by_traveler", cancelledAt: now.toISOString() });
    assert.equal((await submit()).status, 201);
    for (let i = 0; i < 3; i++) { await heard(); later(HOUR); await sweep(); }
    const held = attempts().filter((p) => p.amountCapturedMinor > p.amountRefundedMinor);
    const seen = told(await ask());
    if (held.length === 0) assert.deepEqual(seen, [200, "returned", "finished"], "the refund process covers every payment of the booking (claude/finance-attempts)");
    else {
      assert.deepEqual(seen, [200, "captured", "support"], "the refund process covers the first payment only");
      assert.match(noted()!, /^Needs a decision: money for this booking is held that no refund is on its way for, such as a second payment\./);
    }
  });

  for (const returned of [false, true]) it(`11.00 went back twice, by a refund of support and by a bank transfer, so 22.00 are sent for all of it. ${returned ? "When the traveller has returned the 11.00, a person is told" : "Nothing is held any more, and the request is finished"}`, async () => {
    await paid();
    const p = attempts()[0]!, asks = { bookingId: BOOKING, paymentId: p.id, actorUserId: "support", actorIsAdmin: true, trigger: "support_decision" as const };
    assert.equal((await requestBookingRefund(deps, { ...asks, amountMinor: 1100, requestKey: "one" })).httpStatus, 202); await heard();
    const twice = { paymentId: p.id, refundId: refunds()[0]!.id, amountMinor: 1100, twice: true }, transfers = [twice];
    deps = { ...deps, transfers: { forBooking: async () => ({ ok: true, value: transfers }), keptMinor: async () => ({ ok: true, value: 0 }) } };
    seed({ status: "cancelled_by_traveler", cancelledAt: now.toISOString() });
    assert.deepEqual(told(await submit()), [201, "captured", "waiting"]);
    await heard();
    assert.deepEqual([refunds().map((r) => r.amountMinor), attempts()[0]!.amountRefundedMinor], [[1100, 2200], 3300]);
    if (returned) transfers.pop();
    later(HOUR); await sweep();
    if (returned) assert.match(noted()!, /^Needs a decision: money for this booking is held that no refund is on its way for/);
    else assert.deepEqual([noted(), queue[0]!.status], ["Automatic: the money was returned.", "resolved"]);
    assert.equal(refunds().length, 2);
  });

  it("a refund that support made and the provider never answered: Finance settles it first, and then the rest goes back by itself", async () => {
    await paid(); seed({ status: "cancelled_by_traveler", cancelledAt: now.toISOString() });
    const p = attempts()[0]!;
    store.refunds.set("by-support", { id: "by-support", bookingPaymentId: p.id, provider: p.provider, idempotencyKey: `rab-refund:${p.id}:support_decision:req:1`, refundRef: null, state: "pending", reason: "support_decision", amountMinor: 400,
      currency: "USD", refundPlatformFee: true, requestedByRole: "admin", requestedByPartyId: null, lastSnapshot: null, createdAt: now.toISOString(), updatedAt: now.toISOString() });
    later(HOUR);
    assert.deepEqual(told(await submit()), [201, "captured", "support"]);
    assert.match(noted()!, /^Automatic, and needs a person: another refund .* never answered .*before Finance has settled it: refund_outcome_unknown .*reconcile-refund/);
    assert.equal(refunds().length, 1);
    store.refunds.set("by-support", { ...store.refunds.get("by-support")!, state: "failed" });
    await sweep();
    assert.deepEqual([refunds().length, noted()], [2, WAITS]);
    await heard(); await sweep();
    assert.deepEqual(told(await ask()), [200, "returned", "finished"]);
  });
});

describe("asked before the start", () => {
  for (const withSupport of [false, true]) it(`and cancelled afterwards, still before the start: ${withSupport ? "support has it, so nothing happens by itself" : "the request goes on by itself"}`, async () => {
    await paid();
    assert.deepEqual(told(await submit({ reason: "wrong_charge" })), [201, "captured", "support"]);
    later(HOUR);
    if (withSupport) queue[0] = { ...queue[0]!, status: "in_review" };
    seed({ status: "cancelled_by_traveler", cancelledAt: now.toISOString() });
    later(HOUR); await sweep();
    await heard(); await sweep();
    assert.deepEqual([refunds().length, ...told(await ask())], withSupport ? [0, 200, "captured", "support"] : [1, 200, "returned", "finished"]);
  });

  it("the capture is known only after the start: a booking that was cancelled before it is refunded in full", async () => {
    await checkout(); assert.equal((await confirm()).httpStatus, 200);
    seed({ status: "cancelled_by_traveler", cancelledAt: now.toISOString() });
    assert.deepEqual(told(await submit()), [201, "pending", "waiting"]);
    now = AFTER; await heard(); await sweep();
    assert.deepEqual(refunds().map((r) => r.reason), ["cancelled_before_service"]);
    await heard(); await sweep();
    assert.deepEqual(told(await ask()), [200, "returned", "finished"]);
  });

  it("the start passed and it was not cancelled, or was cancelled after it: a person decides for good", async () => {
    await paid();
    await submit({ reason: "no_show" });
    now = AFTER; await sweep();
    assert.equal(noted(), "Needs a decision: the booking is not cancelled (confirmed). It was asked for before the start.");
    queue = []; seed({ status: "cancelled", cancelledAt: new Date(Date.parse(START)).toISOString() });
    assert.deepEqual(told(await submit({ reason: "no_show" })), [201, "captured", "support"]);
    assert.deepEqual([queue[0]!.notes, refunds().length], ["Needs a decision: the booking had already started when the refund was asked for.", 0], "at the start is not before it");
  });
});

describe("nothing waits for ever", () => {
  it("the provider does not end a payment: after a day a person is asked to look, with its last answer, and it is still asked again", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler", cancelledAt: now.toISOString() });
    const real = deps.provider.cancelPaymentIntent;
    deps = { ...deps, provider: { ...deps.provider, cancelPaymentIntent: async () => ({ status: "unavailable", reason: "provider_unreachable" }) as any } };
    await submit();
    later(24 * HOUR); await sweep();
    assert.deepEqual([noted(), told(await ask())], [WAITS, [200, "pending", "waiting"]]);
    later(1); await sweep();
    assert.equal(noted(), "Automatic, and needs a person: the payment provider has not ended a payment attempt for more than a day (provider_unreachable).");
    assert.deepEqual(told(await ask()), [200, "pending", "support"]);
    deps = { ...deps, provider: { ...deps.provider, cancelPaymentIntent: real } };
    await sweep();
    assert.deepEqual(told(await ask()), [200, "ended", "finished"]);
  });

  it("the refund is not confirmed: the same, and the day counts from the cancellation", async () => {
    await paid(); await submit({ reason: "wrong_charge" });
    later(48 * HOUR); seed({ status: "cancelled_by_traveler", cancelledAt: now.toISOString() }); await sweep();
    assert.equal(noted(), WAITS);
    later(24 * HOUR + 1); await sweep();
    assert.equal(noted(), "Automatic, and needs a person: the payment provider has not confirmed the refund for more than a day.");
    assert.equal(refunds().length, 1);
  });

  it("an attempt without a reference: a person looks at once when the provider cannot say, and it ends when the provider can", async () => {
    // The same amounts have the same tax answer. Otherwise this test provider takes the second request for another one.
    const tax = deps.tax!, answers = new Map<string, ReturnType<typeof tax.computeTax>>();
    deps = { ...deps, tax: { ...tax, computeTax: (q) => { const k = JSON.stringify(q); if (!answers.has(k)) answers.set(k, tax.computeTax(q)); return answers.get(k)!; } } };
    await checkout(); seed({ status: "cancelled_by_traveler", cancelledAt: now.toISOString() });
    const p = attempts()[0]!, real = deps.provider.createPaymentIntent;
    store.payments.set(p.id, { ...p, state: "creating", intentRef: null, intentState: null });
    deps = { ...deps, provider: { ...deps.provider, createPaymentIntent: async () => ({ status: "unavailable", reason: "provider_unreachable" }) as any } };
    assert.deepEqual(told(await submit()), [201, "pending", "waiting"], "its checkout may still be at work");
    later(61_000); await sweep();
    assert.equal(noted(), "Automatic, and needs a person: a payment attempt has no reference from the payment provider, so it cannot be ended from here. It has to be looked up there.");
    assert.deepEqual(told(await ask()), [200, "pending", "support"]);
    deps = { ...deps, provider: { ...deps.provider, createPaymentIntent: real } };
    later(61_000); await sweep();
    assert.deepEqual(told(await ask()), [200, "ended", "finished"]);
    assert.equal(p.intentRef && (await fake.getPaymentIntent({ intentRef: p.intentRef, chargeModel: p.chargeModel, recipientRef: p.recipientRef }) as any).value.state, "canceled");
  });

  it("our own records cannot be read, or nothing was done for a day: a person too", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler", cancelledAt: now.toISOString() });
    queueDown.note = true; await submit(); queueDown = {};
    later(24 * HOUR + 1);
    assert.deepEqual([queue[0]!.notes, told(await ask())], [null, [200, "pending", "support"]]);
    store.failNext("listPaymentsForBooking", 1);
    await submit();
    assert.equal(noted(), "Automatic, and needs a person: our records of this payment cannot be read.");
  });
});

describe("a booking that still stands", () => {
  it("only the payments from before the request are ended: one that was started later is the traveller's new choice", async () => {
    await declined();
    fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    assert.deepEqual(told(await submit({ reason: "wrong_charge" })), [201, "pending", "waiting"]);
    now = new Date(now.getTime() + 60_000);
    await checkout();
    assert.equal(attempts().length, 2);
    await sweep();
    assert.deepEqual([await atProcessor(0), await atProcessor(1)], ["canceled", "requires_confirmation"]);
    assert.deepEqual([queue[0]!.status, (await ask()).body["payment"]], ["resolved", "pending"]);
    assert.equal(store.bookings.get(BOOKING)!.paymentStatus, "pending", "the new payment is open, so the booking's payment did not fail");
  });

  it("a payment status that says something else than pending is left as it is", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler", paymentStatus: "refunded" });
    assert.deepEqual(told(await submit()), [201, "ended", "finished"]);
    assert.equal(store.bookings.get(BOOKING)!.paymentStatus, "refunded");
  });
});

describe("the request itself", () => {
  it("is stored before the processor is asked, so an interruption loses neither", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    const real = deps.provider.cancelPaymentIntent;
    deps = { ...deps, provider: { ...deps.provider, cancelPaymentIntent: async () => { assert.equal(queue.length, 1); throw new Error("the process stopped"); } } };
    assert.deepEqual(told(await submit()), [201, "pending", "waiting"]);
    deps = { ...deps, provider: { ...deps.provider, cancelPaymentIntent: real } };
    await sweep();
    assert.deepEqual(told(await ask()), [200, "ended", "finished"]);
  });

  it("stored and then nothing: the sweep does it. One that is a day old is left to a person", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    queueDown.note = true;
    assert.deepEqual(told(await submit()), [201, "pending", "waiting"]);
    assert.equal(await atProcessor(), "requires_confirmation", "nothing is asked before the request says so");
    queueDown = {}; now = new Date(now.getTime() + 25 * 3_600_000);
    assert.equal(await sweep(), 0);
    now = new Date(now.getTime() - 2 * 3_600_000);
    assert.equal(await sweep(), 1);
    assert.equal(await atProcessor(), "canceled");
  });

  it("could not be stored: it is said, and the processor was not asked", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    queueDown.insert = true;
    const r = await submit();
    assert.deepEqual([r.status, r.body["error"], await atProcessor()], [503, "degraded_unavailable", "requires_confirmation"]);
    queueDown = { list: true };
    assert.deepEqual([(await submit()).status, (await ask()).status, queue.length], [503, 503, 0]);
  });

  it("the payment cannot be read, or reading it breaks: unknown, and nothing is asked or closed", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    store.failNext("listPaymentsForBooking", 2);
    assert.deepEqual(told(await submit()), [201, "unknown", "waiting"]);
    const working = deps;
    deps = { ...deps, store: { ...store, listPaymentsForBooking: async () => { throw new Error("broken"); } } };
    assert.deepEqual([told(await submit()), told(await ask())], [[200, "unknown", "waiting"], [200, "unknown", "waiting"]]);
    deps = working;
    await sweep();
    assert.deepEqual(told(await ask()), [200, "ended", "finished"]);
  });

  it("support takes it over: nothing happens by itself any more, and its notes are never shown", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    await submit();
    const automatic = queue[0]!.notes!;
    for (const mine of [{ status: "in_review" as const }, { status: "open" as const, notes: "Called the traveller." }, { status: "open" as const, notes: `${automatic} I called them.` },
      { status: "open" as const, notes: `${automatic}\nCalled.\n(auto 00000000)` }, { status: "open" as const, notes: automatic.replace("No decision", "I look at it. No decision") }]) {
      queue[0] = { ...queue[0]!, ...mine }; later(60_000);
      assert.equal(await sweep(), 0);
      const seen = await submit();
      assert.deepEqual(told(seen), [200, "pending", "support"]);
      assert.doesNotMatch(JSON.stringify(seen.body), /notes|[Cc]alled|Automatic/);
      assert.equal(queue[0]!.notes, "notes" in mine ? mine.notes : automatic, "what support wrote stays");
    }
    assert.equal(await atProcessor(), "requires_confirmation");
  });

  it("after it is finished another one can be made, and it is a new one", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    const first = await submit();
    assert.deepEqual([first.body["mayAsk"], first.body["bookingCancelled"]], [true, true]);
    const invented = await submit({ reason: "cancelled", after: "dddddddd-0000-4000-8000-00000000dead" });
    assert.deepEqual([told(invented), queue.length], [[200, "ended", "finished"], 1], "a request that was never on this booking follows nothing");
    now = new Date(now.getTime() + 1000);
    const repeated = await submit();
    assert.deepEqual([told(repeated), repeated.body["request"].id, queue.length], [[200, "ended", "finished"], first.body["request"].id, 1], "a late second press is the same request");
    const second = await submit({ reason: "other", details: "My bank still shows it.", after: first.body["request"].id });
    assert.deepEqual([told(second), second.body["mayAsk"]], [[201, "ended", "support"], false]);
    assert.notEqual(second.body["request"].id, first.body["request"].id);
    assert.equal(queue.length, 2);
  });

  it("72 hours after the booking was completed no new one is taken, and one that is under way stays visible", async () => {
    await paid();
    seed({ status: "completed", completedAt: new Date(now.getTime() - 72 * 3_600_000).toISOString() });
    assert.equal((await ask()).body["mayAsk"], true);
    assert.equal((await submit({ reason: "no_show" })).status, 201);
    now = new Date(now.getTime() + 1);
    assert.deepEqual(told(await ask()), [200, "captured", "support"]);
    queue = [];
    assert.equal((await ask()).body["mayAsk"], false);
    const late = await submit({ reason: "no_show" });
    assert.deepEqual([late.status, late.body["error"], queue.length], [409, "report_window_expired", 0]);
  });

  it("is the traveller's own: the Buddy is refused and anybody else learns nothing", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    for (const method of ["GET", "POST"]) {
      const body = method === "POST" ? { reason: "cancelled" } : undefined;
      const [buddy, stranger, nobody, unknown, odd] = [await ask(method, body, "t-buddy"), await ask(method, body, "t-stranger"), await ask(method, body, null),
        await ask(method, body, "t-traveler", "dddddddd-0000-4000-8000-00000000dead"), await ask(method, body, "t-traveler", "not-an-id")];
      assert.deepEqual([buddy.status, stranger.status, nobody.status, unknown.status, odd.status], [403, 404, 401, 404, 404], method);
      assert.deepEqual(stranger.body, unknown.body);
    }
    assert.deepEqual([queue.length, await atProcessor()], [0, "requires_confirmation"]);
    assert.equal((await ask()).cache, "private, no-store");
    flag = false;
    assert.ok((await submit()).status >= 400);
    assert.equal(queue.length, 0);
  });

  it("a Buddy's own report in the same category moves nothing", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    queue.push({ id: "buddy-report", bookingId: BOOKING, reporterId: BUDDY, details: null, status: "open", notes: null, createdAt: now.toISOString(), updatedAt: now.toISOString() });
    assert.equal(await sweep(), 0);
    assert.deepEqual([await atProcessor(), queue[0]!.notes, await sweep()], ["requires_confirmation", "Needs a decision: this was not asked by the traveller of the booking.", 0]);
  });

  for (const [what, booking] of [["this booking", BOOKING], ["another booking", "dddddddd-0000-4000-8000-00000000beef"]]) it(`somebody stored a report of their own about ${what} under the id that this request would get: it is stored all the same, once`, async () => {
    seed({ status: "cancelled_by_traveler" });
    await submit();
    const own = { ...queue[0]!, bookingId: booking!, reporterId: "stranger-9", status: "open" as const, notes: null };
    queue = [own]; seed({ status: "confirmed" }); await checkout(); seed({ status: "cancelled_by_traveler" });
    assert.deepEqual(told(await submit()), [201, "ended", "finished"]);
    assert.deepEqual([queue.length, queue[0], queue[1]!.reporterId], [2, own, TRAVELER]);
    assert.deepEqual([(await submit()).status, queue.length], [200, 2], "pressed again it is the same one");
  });

  it("new words go into the request that is under way, once each, also from two devices. A finished one takes none, and says so", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    const first = await submit({ reason: "cancelled", details: "Plans changed." });
    assert.equal(first.body["received"], true);
    together(2);
    const both = await Promise.all([submit({ reason: "wrong_charge", details: "I was charged 60." }), submit({ reason: "cancelled", details: "Plans changed." })]);
    assert.deepEqual(both.map((x) => x.body["received"]), [true, true]);
    const again = await submit({ reason: "wrong_charge", details: "I was charged 60." });
    const want = "Reason: The booking was cancelled\nPlans changed.\n\nAdded 2026-08-10 12:00 UTC: Reason: The amount or the number of payments is wrong\nI was charged 60.";
    assert.deepEqual([again.status, again.body["received"], again.body["request"].details, queue.length], [200, true, want, 1]);
    // Somebody else writes to the request between the reading and the writing: the words of both are kept.
    const say = requests.say;
    let met = 0;
    requests.say = async (held, patch) => { if (met++ === 0) queue[0] = { ...queue[0]!, details: `${queue[0]!.details}\n\nAdded by another press`, updatedAt: "2026-08-10T12:00:30.000Z" }; return say(held, patch); };
    try { assert.equal((await submit({ reason: "no_show", details: "Nobody came." })).body["received"], true); } finally { requests.say = say; }
    assert.match(queue[0]!.details!, /Added by another press\n\nAdded .*Nobody came\.$/s);
    queue[0] = { ...queue[0]!, details: want };
    assert.equal((await submit({ reason: "wrong_charge", details: "I was charged" })).body["received"], true, "a part of what was said is not what was said");
    assert.match(queue[0]!.details!, /I was charged$/);
    // Support reads it: what is added while they do stays readable for them.
    queue[0] = { ...queue[0]!, status: "in_review" };
    assert.equal((await submit({ reason: "other", details: "One more thing." })).body["received"], true);
    assert.match(queue[0]!.details!, /Reason: Something else\nOne more thing\.$/);
    queueDown.say = true;
    assert.equal((await submit({ reason: "other", details: "Lost." })).body["received"], false);
    queueDown = {};
    queue[0] = { ...queue[0]!, details: "x".repeat(9_990) };
    assert.equal((await submit({ reason: "other", details: "Too much." })).body["received"], false);
    queue[0] = { ...queue[0]!, details: want, status: "resolved" };
    const late = await submit({ reason: "other", details: "And this?" });
    assert.deepEqual([late.status, late.body["received"], late.body["request"].progress, late.body["mayAsk"], queue.length], [200, false, "finished", true, 1]);
    assert.equal((await submit({ reason: "cancelled", details: "Plans changed." })).body["received"], true, "a late second press of what is in there");
    queue = [];
    assert.deepEqual([(await submit({ reason: "cancelled", after: "dddddddd-0000-4000-8000-00000000dead" })).body["received"], queue.length], [false, 0], "it follows a request that never was");
  });

  it("pressed again at once, the provider is not asked again. A little later it is", async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    let asked = 0;
    const real = deps.provider.cancelPaymentIntent;
    deps = { ...deps, provider: { ...deps.provider, cancelPaymentIntent: async () => { asked++; return { status: "unavailable", reason: "provider_unreachable" } as any; } } };
    for (let i = 0; i < 5; i++) { assert.deepEqual(told(await submit()).slice(1), ["pending", "waiting"]); later(1000); }
    assert.equal(asked, 1);
    later(10_000);
    await submit();
    assert.equal(asked, 2);
    deps = { ...deps, provider: { ...deps.provider, cancelPaymentIntent: real } };
    later(10_000);
    assert.deepEqual(told(await submit()), [200, "ended", "finished"]);
  });

  it("needs a reason that is known, and words for any other", async () => {
    for (const body of [{}, { reason: "toString" }, { reason: "other" }, { reason: "other", details: "  " }, { reason: "cancelled", details: 5 }, { reason: "cancelled", details: "x".repeat(2001) }, { reason: "cancelled", after: "1" }]) {
      const r = await submit(body);
      assert.deepEqual([r.status, r.body["error"]], [400, "invalid_payload"], JSON.stringify(body).slice(0, 60));
    }
    assert.equal(queue.length, 0);
  });
});

describe("cancelling the booking ends its payment, without a refund request", () => {
  /** A refund that the processor took and that then failed at the bank. */
  const refundFailed = async (reason: string) => {
    const r = await requestBookingRefund(deps, reason === "support_decision"
      ? { bookingId: BOOKING, actorUserId: "admin-1", actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "k" }
      : { bookingId: BOOKING, actorUserId: "admin-1", actorIsAdmin: true, trigger: "service_unavailable" });
    assert.ok(r.httpStatus < 300, JSON.stringify(r)); await heard();
    later(HOUR); clocks();
    fake.control.failRefund(refunds()[0]!.refundRef!); await heard();
    assert.deepEqual([refunds()[0]!.state, attempts()[0]!.state, attempts()[0]!.amountRefundedMinor], ["failed", "succeeded", 0]);
  };
  const wonDispute = async () => {
    clocks();
    const ref = fake.control.openDispute(attempts()[0]!.intentRef!).disputeRef; await heard();
    assert.equal(attempts()[0]!.state, "disputed");
    later(HOUR); clocks();
    fake.control.resolveDispute(ref, "won"); await heard();
    assert.equal(attempts()[0]!.state, "succeeded");
  };

  for (const [status, reason] of [["cancelled_by_traveler", "requested_by_payer"], ["cancelled_by_buddy", "requested_by_recipient"], ["cancelled", "service_unavailable"]] as const) {
    it(`${status}: every attempt that is still open is ended at the processor, also one that failed at the bank`, async () => {
      await twoAttempts();
      const real = deps.provider.cancelPaymentIntent, reasons: string[] = [];
      deps = { ...deps, provider: { ...deps.provider, cancelPaymentIntent: (r) => { reasons.push(r.reason); return real(r); } } };
      await cancel(status);
      assert.deepEqual([await atProcessor(0), await atProcessor(1), reasons], ["canceled", "canceled", [reason, reason]]);
      assert.deepEqual([await said(), store.bookings.get(BOOKING)!.paymentStatus, queue.length], ["ended", "failed", 0]);
      assert.notEqual((await confirm()).httpStatus, 200, "a late confirmation takes nothing");
      await stops(); await heard();
      assert.deepEqual([taken(), reasons.length], [0, 2], "and it is not asked again");
    });
  }

  it("the processor is down: the cancellation stands, the payment reads pending, and it is asked again until it is confirmed", async () => {
    await checkout();
    const answering = deps;
    silentProcessor();
    await cancel();
    for (let i = 0; i < 3; i++) {
      assert.deepEqual([store.bookings.get(BOOKING)!.status, await said(), await atProcessor()], ["cancelled_by_traveler", "pending", "requires_confirmation"]);
      assert.equal(attempts()[0]!.providerCancelOwed, true, "the order is on record, and the owner's report names it");
      later(HOUR); assert.equal(await stops(), 1);
    }
    deps = answering;
    later(HOUR); await stops();
    assert.deepEqual([await said(), await atProcessor(), store.bookings.get(BOOKING)!.paymentStatus], ["ended", "canceled", "failed"]);
  });

  it("the processor does not answer at all: the cancellation does not wait for it, and it is ended when the answer comes", async () => {
    await checkout();
    const real = deps.provider.cancelPaymentIntent;
    let answer!: () => void; const slow = new Promise<void>((r) => { answer = r; });
    deps = { ...deps, provider: { ...deps.provider, cancelPaymentIntent: async (r) => { await slow; return real(r); } } };
    const began = Date.now();
    await cancel();
    const waited = Date.now() - began;
    assert.ok(waited >= PAYMENT_STOP_LIMIT_MS - 50 && waited < PAYMENT_STOP_LIMIT_MS + 5000, `${waited} ms`);
    assert.equal(await said(), "pending");
    answer();
    for (let i = 0; i < 100 && await said() !== "ended"; i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual([await said(), await atProcessor()], ["ended", "canceled"]);
  });

  it("stopped between the cancellation and the question to the processor: the sweep asks, with nothing else on record", async () => {
    await checkout(); seed({ status: "cancelled", cancelledAt: now.toISOString() });
    assert.equal(await stops(), 1);
    assert.deepEqual([await said(), await atProcessor()], ["ended", "canceled"]);
  });

  it("the payer's confirmation arrives first: pending until the capture is on record, then refunded in full once", async () => {
    await checkout(); assert.equal((await confirm()).httpStatus, 200);
    await cancel();
    assert.deepEqual([await said(), await atProcessor(), refunds().length], ["pending", "succeeded", 0]);
    await stops();
    assert.deepEqual([await said(), refunds().length], ["pending", 0], "the processor's word alone is not the capture on our books");
    later(HOUR); await heard();
    assert.deepEqual([await said(), taken(), refunds().length], ["captured", 4400, 0]);
    await stops(); await stops();
    assert.deepEqual(refunds().map((r) => [r.reason, r.requestedByRole]), [["cancelled_before_service", "admin"]], "nobody asked: the system did, which acts for Rumazi");
    assert.equal(refunds()[0]!.requestedByPartyId, null);
    assert.equal(await said(), "captured", "asked for is not returned");
    await heard(); await stops();
    assert.deepEqual([await said(), refunds().length], ["returned", 1]);
  });

  it("the capture is recorded only after the start: the time of the cancellation decides", async () => {
    await checkout(); await confirm(); await cancel();
    now = AFTER; await heard(); await stops(); await heard();
    assert.deepEqual([await said(), refunds().length], ["returned", 1]);
  });

  for (const [status, want, why] of [["cancelled_by_traveler", "captured", "the rules leave it to support"], ["cancelled_by_buddy", "returned", "the Buddy cancelled, which is a full refund"], ["cancelled", "captured", "the rules leave it to support"]] as const) {
    it(`cancelled after the start and taken all the same, ${status}: ${why}`, async () => {
      await paidAfter(status, {}, AFTER); await stops(); await stops(); await heard();
      assert.deepEqual([await said(), refunds().length], [want, want === "returned" ? 1 : 0]);
      if (want === "returned") assert.deepEqual([refunds()[0]!.reason, refunds()[0]!.requestedByRole], ["provider_cancelled", "admin"], "the Buddy only cancelled");
    });
  }

  it("taken and recorded before the processor was asked for the first time: the time it was taken tells", async () => {
    await checkout(); seed({ status: "cancelled", cancelledAt: now.toISOString() });
    later(30_000); await takenLate(); later(60_000); await heard();
    await stops(); await heard();
    assert.deepEqual([await said(), refunds().length], ["returned", 1]);
  });

  it("the two clocks differ by seconds: what the processor timed just before the cancellation, and we recorded after it, was taken after it", async () => {
    await checkout(); await takenLate();
    now = new Date(fake.control.nowMs() + 4000);
    await cancel(); await heard(); await stops(); await heard();
    assert.deepEqual([await said(), refunds().length], ["returned", 1]);
  });

  it("the capture is recorded while the processor is being asked: it is refunded in the same turn", async () => {
    await checkout(); seed({ status: "cancelled", cancelledAt: now.toISOString() });
    const real = deps.provider.cancelPaymentIntent;
    deps = { ...deps, provider: { ...deps.provider, cancelPaymentIntent: async (r) => { later(1000); await takenLate(); await heard(); return real(r); } } };
    await stopPaymentsOf(null, [BOOKING]);
    assert.deepEqual([await said(), refunds().length], ["captured", 1]);
    await heard();
    assert.equal(await said(), "returned");
  });

  describe("paid before the traveller cancelled: nothing goes back by itself, whatever is reported later, and all of it when the traveller asks", () => {
    /** The processor reports the same charge once more, with the same amounts. */
    const reportedAgain = async () => {
      later(HOUR); clocks();
      const p = attempts()[0]!, snap = { ...p.lastSnapshot!, updatedAt: new Date(fake.control.nowMs()).toISOString() };
      store.payments.set(p.id, { ...p, lastSnapshot: snap, updatedAt: now.toISOString() });
      const books = deps.ledger as ReturnType<typeof createMemoryLedger>, first = [...books.postings.values()].find((x) => x.key.startsWith(captureKeys(p.id)))!;
      assert.ok((await books.post({ ...first, key: `${first.key}0`, occurredAt: snap.updatedAt })).ok, "and the books take it as one more entry, such as with another fee");
    };
    const cases: Array<[string, number, () => Promise<void>]> = [
      ["nothing more", HOUR, async () => {}],
      ["one more report with the same amounts", HOUR, reportedAgain],
      ["a refund by support that failed at the bank", HOUR, () => refundFailed("support_decision")],
      ["a refund of a late booking that failed at the bank", HOUR, () => refundFailed("service_unavailable")],
      ["a dispute that Rumazi won", HOUR, wonDispute],
      ["a dispute that Rumazi won, cancelled 30 seconds after it was paid", 30_000, wonDispute],
      ["nothing more, cancelled 30 seconds after it was paid", 30_000, async () => {}],
      ["one more report, cancelled 3 seconds after it was paid and recorded", 3_000, reportedAgain],
    ];
    for (const [what, gap, then] of cases) it(what, async () => {
      await paid(); now = new Date(Math.max(now.getTime(), fake.control.nowMs()) + gap);
      await cancel(); later(1000); await then();
      const sent = refunds().length;
      for (let i = 0; i < 3; i++) { later(HOUR); await stops(); await heard(); }
      assert.deepEqual([await said(), refunds().length], ["captured", sent]);
      assert.equal((await submit()).status, 201);
      assert.deepEqual([refunds().length, refunds().at(-1)!.requestedByRole], [sent + 1, "traveler"], "the traveller asks for it");
      // Without the Finance branch the books take no second full refund of a payment whose first one failed.
      if (what === "a refund of a late booking that failed at the bank" && !("prepare" in deps.ledger)) return;
      await heard();
      assert.equal(await said(), "returned");
    });

    it("the processor took it before, and we hear of it only after the cancellation", async () => {
      await checkout(); await confirm(); now = new Date(fake.control.nowMs() + 30_000);
      await cancel();
      assert.deepEqual([await said(), attempts()[0]!.providerCancelOwed], ["pending", true], "the processor was asked, and it was too late");
      for (let i = 0; i < 2; i++) { await heard(); await stops(); later(HOUR); }
      assert.deepEqual([await said(), refunds().length], ["captured", 0]);
      await submit(); await heard();
      assert.deepEqual([await said(), refunds()[0]!.requestedByRole], ["returned", "traveler"]);
    });
  });

  describe("with the real Stripe adapter: the time Stripe took it decides, whichever of its events we hear first", () => {
    const ENV = { STRIPE_SECRET_KEY: "sk_test_local_only", STRIPE_WEBHOOK_SECRET: "whsec_platform_stub", STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_connect_stub",
      [STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV]: "express_platform_liable" } as unknown as NodeJS.ProcessEnv;
    type Delivery = ReturnType<StripeSimulator["control"]["deliveries"]>[number];
    const typeOf = (d: Delivery) => JSON.parse(String(d.rawBody))["type"] as string;
    let sim: StripeSimulator;
    /** Stripe signs an event again whenever it sends it, also one it could not deliver before. */
    const hear = async (...events: Delivery[]) => { for (const d of events) assert.equal((await processPaymentWebhook(deps, sim.control.sign(String(d.rawBody), d.endpoint))).httpStatus, 200, typeOf(d)); };
    const hearAll = async () => hear(...sim.control.deliveries());
    /** One Stripe sends about the charge itself, such as when its receipt or its balance entry changed. */
    const chargeUpdated = async (): Promise<Delivery> => {
      const p = attempts()[0]!, headers = { Authorization: "Bearer sk_test_x", "Stripe-Account": p.recipientRef! };
      const pi = (await sim.transport({ method: "GET", path: `/v1/payment_intents/${p.intentRef}`, query: [["expand[]", "latest_charge"]], form: [], headers } as any)).body as Record<string, any>;
      return sim.control.sign(JSON.stringify({ id: "evt_charge_updated", object: "event", type: "charge.updated", created: Math.floor(now.getTime() / 1000), livemode: false, account: p.recipientRef, data: { object: { ...pi["latest_charge"], payment_intent: p.intentRef } } }), "connect");
    };
    beforeEach(async () => {
      sim = createStripeSimulator({ env: ENV, nowMs: () => now.getTime() });
      deps = { ...deps, provider: enforcePaymentPolicy(guardPaymentProvider(createStripeConnectProvider({ env: ENV, transport: sim.transport, nowMs: () => now.getTime() }), () => null), { enabledMarkets: () => ["US"], taxProvider: () => deps.tax }) };
      store = createMemoryStore(); deps = { ...deps, store }; seed();
      const r = await startRecipientOnboarding(deps, { userId: BUDDY, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
      sim.control.verifyAccount(String(r.body["recipientRef"]));
      await hearAll();
      assert.equal((await startBookingCheckout(deps, { bookingId: BOOKING, actorUserId: TRAVELER })).httpStatus, 201);
    });
    const pay = () => confirmBookingPayment(deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "pm_card_visa", returnUrl: null });

    for (const first of ["payment_intent.succeeded", "charge.updated"]) it(`paid ten minutes before the traveller cancelled, and ${first} is the first we hear: it stays until the traveller asks`, async () => {
      assert.equal((await pay()).httpStatus, 200);
      const events = sim.control.deliveries();
      later(600_000); await cancel(); later(60_000);
      if (first === "charge.updated") await hear(await chargeUpdated());
      await hear(...events);
      for (let i = 0; i < 3; i++) { await stops(); await hearAll(); later(HOUR); }
      assert.deepEqual([taken(), await said(), refunds().length], [4400, "captured", 0]);
    });

    for (const first of ["payment_intent.succeeded", "payment_intent.created"]) it(`taken after the traveller cancelled, and ${first} is the first we hear: it goes back without a request`, async () => {
      const created = sim.control.deliveries();
      assert.deepEqual(created.map(typeOf), ["payment_intent.created"]);
      later(60_000); seed({ status: "cancelled_by_traveler", cancelledAt: now.toISOString() });
      later(30_000);
      const p = attempts()[0]!;
      const r = await deps.provider.confirmPaymentIntent({ intent: { intentRef: p.intentRef!, chargeModel: p.chargeModel, recipientRef: p.recipientRef }, idempotencyKey: "late", paymentMethodRef: "pm_card_visa", returnUrl: null } as any);
      assert.equal(r.status, "ok", JSON.stringify(r));
      const taking = sim.control.deliveries();
      await hear(...(first === "payment_intent.created" ? [...created, ...taking] : [...taking, ...created]));
      for (let i = 0; i < 3; i++) { await stops(); await hearAll(); later(HOUR); }
      assert.deepEqual([await said(), refunds().length], ["returned", 1]);
    });
  });

  it("when it was taken cannot be read: nothing is refunded on a guess, and the next sweep goes on", async () => {
    await checkout(); await confirm(); await cancel(); await heard();
    const ledger = deps.ledger, { firstCapture: _, ...older } = ledger;
    for (const broken of [{ ...ledger, firstCapture: async () => ({ ok: false as const }) }, older]) {
      deps = { ...deps, ledger: broken }; await stops();
      await assert.rejects(stopCancelledBooking(deps, BOOKING), /could not be read/, "it is logged, and not taken for done");
      assert.equal(refunds().length, 0);
    }
    deps = { ...deps, ledger }; await stops();
    assert.equal(refunds().length, 1);
  });

  it("taken after it, and a refund of it failed: the system does not ask again. A person decides, once", async () => {
    await checkout(); await confirm(); await cancel(); await heard(); await refundFailed("support_decision");
    for (let i = 0; i < 3; i++) { later(HOUR); await stops(); await sweep(); }
    assert.deepEqual([refunds().length, queue.length, noted()], [1, 1, "Needs a decision: the payment provider could not complete the refund. It was cancelled before the start, which is a full refund by the rules."]);
    const r = await submit({ reason: "other", details: "Where is my money?" });
    assert.deepEqual([...told(r), r.body["received"], refunds().length, queue.length], [200, "captured", "support", true, 1, 1], "what the traveller says goes to the same person");
  });

  it("taken after it, and Rumazi won a dispute about it: a person decides, once", async () => {
    await checkout(); await confirm(); await cancel(); await heard(); await wonDispute();
    for (let i = 0; i < 3; i++) { later(HOUR); await stops(); await sweep(); }
    assert.deepEqual([refunds().length, queue.length, noted()], [0, 1, "Needs a decision: there is, or was, a dispute about the payment with the payer's bank. It was cancelled before the start, which is a full refund by the rules."]);
  });

  describe("the Buddy cancels: what was paid before goes back too, without a request (owner, 2026-12-19)", () => {
    const BUDDY_CANCELS = "cancelled_by_buddy", DISPUTED = /^Needs a decision: there is, or was, a dispute about the payment with the payer's bank\. The Buddy cancelled it, which is a full refund by the rules\./;
    const FAILED = /^Needs a decision: the payment provider could not complete the refund\. The Buddy cancelled it, which is a full refund by the rules\./;
    /** What both the traveller's page and the sweep make of it, over some hours. */
    const hours = async (n = 3) => { for (let i = 0; i < n; i++) { later(HOUR); await stops(); await heard(); await sweep(); } };
    const page = async () => { const r = await ask(); return [r.body["payment"], r.body["moneyBack"], r.body["request"]?.progress]; };
    const rows = () => refunds().map((r) => [r.reason, r.requestedByRole, r.requestedByPartyId]);

    for (const [when, at, reason] of [["before the start", BEFORE, "cancelled_before_service"], ["after the start", AFTER, "provider_cancelled"]] as const) it(`${when}: asked for at once, in the system's name, and returned once`, async () => {
      await paid(); now = new Date(Math.max(at.getTime(), now.getTime()) + HOUR);
      await cancel(BUDDY_CANCELS);
      assert.deepEqual([rows(), queue.length], [[[reason, "admin", null]], 0]);
      assert.deepEqual(await page(), ["captured", "by_itself", undefined], "asked for is not returned, and the traveller need not ask");
      await hours();
      assert.deepEqual([await page(), refunds().length, queue.length, attempts()[0]!.amountRefundedMinor], [["returned", undefined, undefined], 1, 0, 4400]);
    });

    for (const status of ["cancelled_by_traveler", "cancelled"]) it(`${status}: the page does not say that the money goes back by itself, nor that somebody checks it`, async () => {
      await paid(); later(HOUR); await cancel(status);
      assert.deepEqual([await page(), refunds().length], [["captured", undefined, undefined], 0]);
      await wonDispute(); assert.deepEqual(await page(), ["captured", undefined, undefined]);
    });

    it("paid months before, and the server stopped right after the cancellation: the sweep asks", async () => {
      await paid(); now = new Date(START); later(-60_000); seed({ status: BUDDY_CANCELS, cancelledAt: now.toISOString(), startsAt: START });
      store.payments.set(attempts()[0]!.id, { ...attempts()[0]!, updatedAt: "2026-01-01T00:00:00.000Z" });
      await hours(2);
      assert.deepEqual([await said(), rows()], ["returned", [["cancelled_before_service", "admin", null]]]);
    });

    it("the traveller asks first: the same refund, in the traveller's name", async () => {
      await paid(); now = AFTER; seed({ status: BUDDY_CANCELS, cancelledAt: now.toISOString() }); // the server stopped before it asked
      assert.deepEqual(await page(), ["captured", "by_itself", undefined]);
      assert.deepEqual(told(await submit()), [201, "captured", "waiting"]);
      assert.deepEqual(await page(), ["captured", "by_itself", "waiting"], "a request that waits for the provider is not a person's");
      await sweep(); await stops();
      assert.deepEqual(refunds().map((r) => [r.reason, r.requestedByRole]), [["provider_cancelled", "traveler"]]);
      await heard(); await sweep();
      assert.deepEqual(told(await ask()), [200, "returned", "finished"]);
    });

    it("the provider does not answer: it is the same refund that is asked for again", async () => {
      await paid(); fake.control.script.failNextOperation("refundPayment", "provider_unreachable");
      await cancel(BUDDY_CANCELS);
      assert.deepEqual(refunds().map((r) => r.refundRef), [null]);
      await hours();
      assert.deepEqual([await said(), refunds().length, queue.length], ["returned", 1, 0]);
    });

    it("support had refunded a part: the rest goes back", async () => {
      await paid();
      assert.ok((await requestBookingRefund(deps, { bookingId: BOOKING, actorUserId: "admin-1", actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "k" })).httpStatus < 300);
      await heard(); assert.equal(attempts()[0]!.state, "partially_refunded");
      later(HOUR); await cancel(BUDDY_CANCELS); await hours();
      assert.deepEqual([await said(), attempts()[0]!.amountRefundedMinor, refunds().length, queue.length], ["returned", 4400, 2, 0]);
    });

    const openDispute = async () => { clocks(); fake.control.openDispute(attempts()[0]!.intentRef!); await heard(); assert.equal(attempts()[0]!.state, "disputed"); };
    /** The bank took `amountMinor` of it back for good. */
    const lostDispute = (amountMinor: number) => async () => {
      const p = attempts()[0]!;
      store.disputeEvidence.set(p.id, { dp_1: { accepted: { state: "lost", amountMinor, currency: "USD", updatedAt: now.toISOString() }, reconcile: null } } as any);
      store.payments.set(p.id, { ...p, state: "reversed" });
    };
    const inTheWay: Array<[string, () => Promise<void>, RegExp, number]> = [
      ["a dispute that is open", openDispute, DISPUTED, 0],
      ["a dispute that Rumazi won", wonDispute, DISPUTED, 0],
      ["a dispute that Rumazi lost over a part", lostDispute(1000), DISPUTED, 0],
      ["a refund by support that failed at the bank", () => refundFailed("support_decision"), FAILED, 1],
      ["a full refund that failed at the bank", () => refundFailed("service_unavailable"), FAILED, 1],
    ];
    for (const [what, then, why, sent] of inTheWay) for (const order of ["before the cancellation", "and the traveller asks first"] as const) {
      it(`${what}, ${order}: a person looks first, once, and the traveller reads that`, async () => {
        await paid(); await then(); later(HOUR); seed({ status: BUDDY_CANCELS, cancelledAt: now.toISOString() });
        assert.deepEqual(await page(), ["captured", "support", undefined], "before anybody has put it into the queue too");
        if (order === "and the traveller asks first") assert.deepEqual(told(await submit()), [201, "captured", "support"]);
        await hours();
        assert.deepEqual([refunds().length, queue.length, await page()], [sent, 1, ["captured", "support", "support"]]);
        assert.match(noted()!, why);
        if (order === "before the cancellation") assert.doesNotMatch(noted()!, /asked for before/, "nobody asked");
        // Support closes it without a refund: that is the last word, also for what the traveller reads.
        queue[0] = { ...queue[0]!, status: "closed", updatedAt: now.toISOString() };
        assert.deepEqual(await page(), ["captured", undefined, "finished"]);
        if (order === "before the cancellation") { await hours(); assert.deepEqual([queue.length, refunds().length], [1, sent], "and it is not put there again"); }
      });
    }

    it("the dispute that Rumazi won is known from its record: the state of the payment is as if there had been none", async () => {
      await paid(); const untouched = attempts()[0]!; await wonDispute();
      assert.deepEqual([attempts()[0]!.state, attempts()[0]!.amountCapturedMinor, attempts()[0]!.amountRefundedMinor], [untouched.state, 4400, 0]);
      store.disputeEvidence.clear(); await cancel(BUDDY_CANCELS);
      assert.equal(refunds().length, 1, "without the record it would have gone back");
    });

    it("a dispute that Rumazi lost over all of it: nothing is left to return, and support has nothing to do", async () => {
      await paid(); await lostDispute(4400)(); await cancel(BUDDY_CANCELS); await hours();
      assert.deepEqual([refunds().length, queue.length, await page()], [0, 0, ["returned", undefined, undefined]]);
    });

    it("the refund that the system asked for fails at the bank: support, once, and it is not sent again", async () => {
      await paid(); await cancel(BUDDY_CANCELS); await heard(); assert.equal(await said(), "returned");
      later(HOUR); clocks(); fake.control.failRefund(refunds()[0]!.refundRef!); await heard();
      assert.deepEqual(await page(), ["captured", "support", undefined]);
      await hours();
      assert.deepEqual([refunds().length, queue.length, await page()], [1, 1, ["captured", "support", "support"]]);
      assert.match(noted()!, FAILED);
    });

    it("the entry for support cannot be stored: that is not taken for done, and the next sweep stores it", async () => {
      await paid(); await wonDispute(); later(HOUR); seed({ status: BUDDY_CANCELS, cancelledAt: now.toISOString() });
      queueDown.insert = true;
      const found = await stopCancelledBooking(deps, BOOKING);
      await assert.rejects(toSupport(found!), /down/);
      await hours(1); assert.equal(queue.length, 0);
      queueDown = {}; await hours();
      assert.deepEqual([queue.length, await page()], [1, ["captured", "support", "support"]]);
    });

    it("a request that had closed by itself, because all was returned, does not silence the page when more is taken later", async () => {
      await twoAttempts(); await takenLate(); await heard(); later(HOUR); seed({ status: BUDDY_CANCELS, cancelledAt: now.toISOString() });
      const open = attempts()[1]!; store.payments.set(open.id, { ...open, state: "canceled", intentState: "canceled" }); // an older server had taken it for ended
      await submit(); await heard(); await sweep(); later(HOUR);
      assert.deepEqual(await page(), ["returned", undefined, "finished"]);
      store.payments.set(open.id, open); await takenLate(1); await heard();
      assert.deepEqual(await page(), ["captured", "by_itself", "finished"]);
      await hours(); assert.equal(await said(), "returned");
    });

    it("a person asked again after one had failed: that refund is on its way, so nobody is called a second time", async () => {
      await paid(); await refundFailed("support_decision"); later(HOUR); seed({ status: BUDDY_CANCELS, cancelledAt: now.toISOString() });
      assert.ok((await requestBookingRefund(deps, { bookingId: BOOKING, actorUserId: "admin-1", actorIsAdmin: true, trigger: "support_decision", amountMinor: 4400, requestKey: "k2" })).httpStatus < 300);
      const sent = refunds().length;
      for (let i = 0; i < 3; i++) { later(HOUR); await stops(); }
      assert.deepEqual([refunds().length, queue.length], [sent, 0], "also while the provider's own report of it is still to come");
      await heard(); await hours();
      assert.deepEqual([await said(), refunds().length, queue.length], ["returned", sent, 0]);
    });

    it("the refund is refused for another reason, such as a Buddy who was paid already: support, once, with that reason", async () => {
      await paid();
      const p = attempts()[0]!; store.payments.set(p.id, { ...p, payoutId: "po-1" });
      store.payouts.set("po-1", { id: "po-1", state: "paid", payoutRef: "tr_1", failureCode: null } as any);
      later(HOUR); await cancel(BUDDY_CANCELS); await hours();
      assert.deepEqual([refunds().length, queue.length, await page()], [0, 1, ["captured", "support", "support"]]);
      assert.match(noted()!, /^Needs a decision: the Buddy was already paid, so Finance decides who covers it\./);
    });

    for (const [what, over] of [["the start", { startsAt: null }], ["the cancellation", { cancelledAt: null }]] as const) it(`the time of ${what} is missing: support, also while the start is still to come`, async () => {
      await paid(); later(HOUR); seed({ status: BUDDY_CANCELS, cancelledAt: now.toISOString(), ...over });
      assert.deepEqual(await page(), ["captured", "support", undefined]);
      await hours();
      assert.deepEqual([refunds().length, queue.length, await page()], [0, 1, ["captured", "support", "support"]]);
      assert.match(noted()!, new RegExp(`^Needs a decision: the time of ${what}${what === "the start" ? " of the booking" : ""} is not known\\. The Buddy cancelled it`));
    });

    it("the refunds, the dispute record or the payments cannot be read: nothing is refunded on a guess, the page promises nothing, and the next sweep goes on", async () => {
      await paid(); later(HOUR); seed({ status: BUDDY_CANCELS, cancelledAt: now.toISOString() });
      for (const op of ["listRefundsForPayment", "readDisputeEvidence"] as const) {
        store.failNext(op); assert.deepEqual(await page(), ["captured", undefined, undefined], op);
        store.failNext(op); await assert.rejects(stopCancelledBooking(deps, BOOKING), /failed \(injected\)/, "it is logged, and not taken for done");
        assert.equal(refunds().length, 0);
      }
      await hours(2);
      assert.equal(await said(), "returned");
    });

    it("more than 30 days after the cancellation nobody looks at it by itself, so the page does not say so", async () => {
      await paid(); seed({ status: BUDDY_CANCELS, cancelledAt: now.toISOString() });
      later(30 * 24 * HOUR); assert.deepEqual(await page(), ["captured", "by_itself", undefined]);
      later(HOUR); assert.deepEqual(await page(), ["captured", undefined, undefined]);
    });
  });

  describe("two payments were taken, one before the cancellation and one after it", () => {
    async function both(status: string) {
      await twoAttempts(); await takenLate(); await heard();
      assert.deepEqual(attempts().map((p) => p.amountCapturedMinor), [4400, 0]);
      later(HOUR); clocks(); seed({ status, cancelledAt: now.toISOString() });
      later(60_000); await takenLate(1); await heard();
      assert.deepEqual(attempts().map((p) => p.amountCapturedMinor), [4400, 4400]);
    }
    const back = () => attempts().map((p) => p.amountRefundedMinor);
    const hours = async () => { for (let i = 0; i < 4; i++) { later(HOUR); await stops(); await heard(); } };

    for (const status of ["cancelled_by_traveler", "cancelled"]) it(`${status}: only the second goes back by itself, and the first when the traveller asks`, async () => {
      await both(status); await hours();
      assert.deepEqual([back(), refunds().map((r) => [r.bookingPaymentId, r.requestedByRole]), queue.length, await said()], [[0, 4400], [[attempts()[1]!.id, "admin"]], 0, "captured"]);
      assert.equal((await submit()).status, 201); await heard(); await sweep();
      assert.deepEqual([back(), refunds().length, await said()], [[4400, 4400], 2, "returned"]);
    });

    it("the traveller cancelled, and support had returned a part of the second: the rest of it is not sent by itself", async () => {
      await both("cancelled_by_traveler");
      const asked = await requestBookingRefund(deps, { bookingId: BOOKING, actorUserId: "admin-1", actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "k", paymentId: attempts()[1]!.id });
      assert.ok(asked.httpStatus < 300); await heard(); assert.equal(attempts()[1]!.state, "partially_refunded");
      await hours();
      assert.deepEqual([back(), refunds().length, queue.length], [[0, 1100], 1, 0]);
    });

    it("the Buddy cancelled: both go back, each once", async () => {
      await both("cancelled_by_buddy"); await hours();
      assert.deepEqual([back(), refunds().map((r) => r.bookingPaymentId).sort(), queue.length, await said()], [[4400, 4400], attempts().map((p) => p.id).sort(), 0, "returned"]);
    });

    it("the same when the traveller asks first: one request returns both", async () => {
      await both("cancelled_by_buddy");
      assert.deepEqual(told(await submit()), [201, "captured", "waiting"]);
      await heard(); later(HOUR); await sweep();
      assert.deepEqual([back(), refunds().map((r) => r.requestedByRole), told(await ask())], [[4400, 4400], ["traveler", "traveler"], [200, "returned", "finished"]]);
    });

    for (const bad of [0, 1]) it(`the Buddy cancelled, and the ${bad ? "second" : "first"} was disputed: that one waits for a person, and the other goes back`, async () => {
      await both("cancelled_by_buddy"); clocks();
      fake.control.openDispute(attempts()[bad]!.intentRef!); await heard(); await hours();
      assert.deepEqual([back(), queue.length, await said()], [bad ? [4400, 0] : [0, 4400], 1, "captured"]);
      assert.match(noted()!, /a dispute about the payment/);
    });

    for (const bad of [0, 1]) it(`the Buddy cancelled, and the ${bad ? "second" : "first"} cannot be read: the other goes back, and this one when it can`, async () => {
      await both("cancelled_by_buddy");
      const reads = store.readDisputeEvidence.bind(store), answering = deps;
      deps = { ...deps, store: { ...store, readDisputeEvidence: async (id) => id === attempts()[bad]!.id ? { ok: false, detail: "down" } : reads(id) } };
      await hours();
      assert.deepEqual(back(), bad ? [4400, 0] : [0, 4400]);
      deps = answering; await hours();
      assert.deepEqual([back(), queue.length], [[4400, 4400], 0]);
    });
  });

  describe("who asked stays on record, and whoever asks later, or at the same moment, means the same refund", () => {
    /** The processor takes the order and its answer is lost. */
    const unanswered = () => { fake.control.script.failNextOperation("refundPayment", "provider_unreachable"); };
    for (const [first, role] of [["the system", "admin"], ["the traveller", "traveler"], ["the Buddy", "buddy"]] as const) it(`first ${first}`, async () => {
      await paidAfter("cancelled_by_buddy", {}, AFTER); unanswered();
      if (role === "admin") await stops(); else if (role === "traveler") await submit();
      else await requestBookingRefund(deps, { bookingId: BOOKING, actorUserId: BUDDY, actorIsAdmin: false, trigger: "provider_cancelled" });
      assert.deepEqual(refunds().map((r) => [r.requestedByRole, r.refundRef]), [[role, null]]);
      later(HOUR);
      assert.equal((await submit()).body["request"].progress, "waiting", "no work for support");
      await stops(); await sweep(); await heard(); await sweep();
      assert.deepEqual([await said(), refunds().map((r) => r.requestedByRole)], ["returned", [role]]);
    });

    it("at the same moment", async () => {
      await paidAfter("cancelled_by_buddy", {}, AFTER);
      const lists = store.listRefundsForPayment.bind(store); let left = 2, go!: () => void; const both = new Promise<void>((r) => { go = r; });
      // Both have looked, and found none, before either of them stores one.
      deps = { ...deps, store: { ...store, listRefundsForPayment: async (id) => { const r = await lists(id); if (left > 0) { if (--left === 0) go(); await Promise.race([both, new Promise((_, no) => setTimeout(no, 5000, new Error("the other one never looked")))]); } return r; } } };
      const [asked] = await Promise.all([submit(), stops()]);
      assert.notEqual(asked.body["request"].progress, "support");
      await heard(); await sweep(); await stops();
      assert.deepEqual([await said(), refunds().length, (await ask()).body["request"].progress], ["returned", 1, "finished"]);
    });
  });

  it("a late booking was closed, and its own worker has asked for the money: the sweep asks for nothing more", async () => {
    await paidAfter("cancelled", {}, AFTER);
    fake.control.script.failNextOperation("refundPayment", "provider_unreachable");
    const rescue = () => requestBookingRefund(deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: true, trigger: "service_unavailable", requestKey: `rab-rescue/${BOOKING}` });
    await rescue(); later(HOUR); await stops();
    assert.equal(refunds().length, 1);
    await rescue(); await heard(); later(HOUR); await stops(); await heard();
    assert.deepEqual([await said(), refunds().map((r) => r.reason)], ["returned", ["service_unavailable"]]);
  });

  describe("a time is missing, so no rule can say what is due", () => {
    it("taken although the Buddy cancelled, and the start is not known: it goes to support once, and the traveller reads that", async () => {
      await paidAfter("cancelled_by_buddy", { startsAt: null });
      for (let i = 0; i < 3; i++) { await stops(); later(HOUR); await sweep(); }
      assert.deepEqual([refunds().length, queue.length, queue[0]!.details], [0, 1, "Added by Rumazi: this booking was cancelled, and money was taken for it."]);
      assert.equal(noted(), "Needs a decision: the time of the start of the booking is not known. The Buddy cancelled it.");
      const page = await ask();
      assert.deepEqual([told(page), page.body["mayAsk"]], [[200, "captured", "support"], false]);
      queue[0] = { ...queue[0]!, status: "closed" };
      for (let i = 0; i < 2; i++) { later(HOUR); await stops(); }
      assert.equal(queue.length, 1, "support has closed it, and it is not put there again");
    });

    it("the time of the cancellation is not known: support too, also for what was paid before, but not while the start is still to come", async () => {
      await paid(); seed({ status: "cancelled", cancelledAt: null });
      await stops();
      assert.deepEqual([queue.length, refunds().length], [0, 0], "all of it is due when the traveller asks");
      now = AFTER; await stops(); await stops();
      assert.deepEqual([queue.length, refunds().length, noted()], [1, 0, "Needs a decision: the time of the cancellation is not known."]);
      assert.equal((await ask()).body["request"].progress, "support");
    });

    it("the traveller asked already: it is not put there a second time", async () => {
      await paidAfter("cancelled_by_buddy", { startsAt: null });
      assert.deepEqual(told(await submit()), [201, "captured", "support"]);
      later(HOUR); await stops();
      assert.deepEqual([queue.length, refunds().length], [1, 0]);
    });

    it("it is stored with its reason in one write, so an interruption leaves nothing that looks like a request of the traveller", async () => {
      await paidAfter("cancelled_by_buddy", { startsAt: null });
      queueDown = { insert: true, note: true }; await stops();
      assert.equal(queue.length, 0);
      queueDown = { note: true }; later(HOUR); await stops(); await sweep();
      assert.deepEqual([queue.length, queue[0]!.status], [1, "open"]);
      assert.match(noted()!, /^Needs a decision: the time of the start/);
    });

    it("the traveller added to it, and support closed it: it is not put there again", async () => {
      await paidAfter("cancelled_by_buddy", { startsAt: null }); await stops(); later(HOUR);
      assert.equal((await submit({ reason: "other", details: "Where is my money?" })).body["received"], true);
      assert.match(queue[0]!.details!, /^Added by Rumazi: .*Where is my money\?$/s);
      queue[0] = { ...queue[0]!, status: "closed" };
      for (let i = 0; i < 2; i++) { later(HOUR); await stops(); }
      assert.equal(queue.length, 1);
    });

    it("it was put there before the app was called Rumazi, and support closed it: it is not put there again, and the traveller reads today's name", async () => {
      await paidAfter("cancelled_by_buddy", { startsAt: null }); await stops();
      const today = queue[0]!.details!;
      queue[0] = { ...queue[0]!, details: today.replace("Rumazi", "Portava") }; assert.notEqual(queue[0]!.details, today);
      assert.equal((await ask()).body["request"].details, today);
      queue[0] = { ...queue[0]!, status: "closed" };
      for (let i = 0; i < 2; i++) { later(HOUR); await stops(); }
      assert.equal(queue.length, 1);
    });

    it("somebody stored a report of their own under the id that it would get: it is in the queue all the same, once", async () => {
      await paidAfter("cancelled_by_buddy", { startsAt: null }); await stops();
      const own = { ...queue[0]!, reporterId: "stranger-9", notes: null };
      queue = [own];
      for (let i = 0; i < 3; i++) { later(HOUR); await stops(); }
      assert.deepEqual([queue.length, queue[0], queue[1]!.reporterId], [2, own, TRAVELER]);
      assert.match(noted(1)!, /^Needs a decision: the time of the start/);
    });

    it("two sweeps at the same moment: once", async () => {
      await paidAfter("cancelled_by_buddy", { startsAt: null }); together(2);
      await Promise.all([toSupport((await stopCancelledBooking(deps, BOOKING))!), toSupport((await stopCancelledBooking(deps, BOOKING))!)]);
      assert.equal(queue.length, 1);
    });

    for (const [status, startsAt, cancelledAt, at, want] of [
      ["cancelled_by_buddy", null, "known", AFTER, "the start of the booking"], ["cancelled_by_buddy", START, null, AFTER, "the cancellation"],
      ["cancelled_by_traveler", START, null, AFTER, "the cancellation"], ["cancelled_by_buddy", START, null, BEFORE, null],
    ] as const) it(`${status}, start ${startsAt ?? "unknown"}, cancelled ${cancelledAt ?? "at an unknown time"}, asked ${at.toISOString()}: ${want ? `support, because the time of ${want} is not known` : "it has not started yet, so it was in time"}`, async () => {
      await paid(); now = at; seed({ status, startsAt, cancelledAt: cancelledAt ? now.toISOString() : null });
      await submit(); await heard(); await sweep();
      if (want) { assert.match(noted()!, new RegExp(`^Needs a decision: the time of ${want} is not known\\.`)); assert.doesNotMatch(noted()!, /full refund by the rules/); }
      assert.deepEqual([await said(), refunds().length], want ? ["captured", 0] : ["returned", 1]);
    });
  });

  it("two attempts that are both taken after it: all of it is returned, each once", async () => {
    await twoAttempts();
    await Promise.all([cancel(), takenLate()]); // the processor takes the first before it is asked to end it
    await heard();
    for (let i = 0; i < 4; i++) { later(HOUR); await stops(); await heard(); }
    const all = attempts();
    assert.ok(taken() > 0);
    assert.deepEqual(all.map((p) => p.amountCapturedMinor - p.amountRefundedMinor), all.map(() => 0));
    assert.equal(refunds().length, all.filter((p) => p.amountCapturedMinor > 0).length);
    assert.match(await said(), /^returned$/);
  });

  it("a refund that the provider gave up on is not sent again by every sweep", async () => {
    await checkout(); await confirm(); await cancel(); await heard(); await stops();
    const r = refunds()[0]!;
    store.refunds.set(r.id, { ...r, state: "failed" });
    for (let i = 0; i < 3; i++) { later(HOUR); await stops(); }
    assert.deepEqual([refunds().length, queue.length], [1, 1]);
    assert.match(noted()!, /^Needs a decision: the payment provider could not complete the refund\./);
  });

  it("a booking that stands is left alone, and one whose payment cannot be read waits for the next sweep", async () => {
    await checkout();
    await stopPaymentsOf(null, [BOOKING]); await stops();
    assert.deepEqual([await atProcessor(), attempts()[0]!.providerCancelOwed], ["requires_confirmation", false]);
    seed({ status: "cancelled", cancelledAt: now.toISOString() });
    store.failNext("listPaymentsForBooking"); await stops();
    assert.equal(await atProcessor(), "requires_confirmation");
    store.failNext("loadBooking"); await stopPaymentsOf(null, [BOOKING]);
    assert.equal(await atProcessor(), "requires_confirmation", "and asking at once does not throw");
    await stops();
    assert.equal(await atProcessor(), "canceled");
  });

  it("a checkout was still at work: its payment is found under its key and ended, and is never handed to the payer", async () => {
    const tax = deps.tax!, answers = new Map<string, ReturnType<typeof tax.computeTax>>();
    deps = { ...deps, tax: { ...tax, computeTax: (q) => { const k = JSON.stringify(q); if (!answers.has(k)) answers.set(k, tax.computeTax(q)); return answers.get(k)!; } } };
    const real = deps.provider.createPaymentIntent;
    let made!: { intentRef: string; chargeModel: any; recipientRef: string | null };
    const working = { ...deps, provider: { ...deps.provider, createPaymentIntent: async (r: Parameters<typeof real>[0]) => {
      const answer = await real(r); made = (answer as any).value;
      await cancel(); // while the processor's answer is on its way
      return answer;
    } } };
    const r = await startBookingCheckout(working, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.ok(r.httpStatus >= 400 && !JSON.stringify(r.body).includes("clientSecret"), JSON.stringify(r));
    const answered = async () => [await said(), (await fake.getPaymentIntent(made) as any).value.state];
    // The Finance branch's checkout ends it by itself. This one leaves it to the sweep.
    if (await said() !== "ended") assert.deepEqual(await answered(), ["pending", "requires_confirmation"]);
    later(61_000); await stops();
    assert.deepEqual(await answered(), ["ended", "canceled"]);
  });

  it("with a refund request under way at the same time: one answer for the traveller, and no work for support", async () => {
    await checkout();
    const real = deps.provider.cancelPaymentIntent; let first = true;
    // The request is stored, and before it is worked on the cancellation has ended the payment.
    const lists = store.listPaymentsForBooking.bind(store);
    seed({ status: "cancelled_by_traveler", cancelledAt: now.toISOString() });
    deps = { ...deps, store: { ...store, listPaymentsForBooking: async (id) => { if (first && queue.length) { first = false; later(1000); await stopPaymentsOf(null, [BOOKING]); } return lists(id); } }, provider: { ...deps.provider, cancelPaymentIntent: real } };
    assert.deepEqual(told(await submit()), [201, "ended", "finished"]);
    assert.deepEqual([queue[0]!.status, noted()], ["resolved", "Automatic: the payment provider ended the payment. Nothing was taken."]);
  });

  describe("the sweep over many", () => {
    it("the two lists it reads are put together page by page: nothing is left out, and nothing comes twice", async () => {
      const day = 24 * HOUR, at = (days: number) => new Date(now.getTime() - days * day).toISOString();
      const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
      const row = (n: number, over: object = {}, booking: object = {}) => ({ id: id(n), booking_id: `b-${n}`, state: "succeeded", intent_ref: `pi-${n}`, intent_state: "succeeded", provider_cancel_owed: false, amount_captured_minor: 4400, amount_refunded_minor: 0,
        updated_at: at(1), rent_buddy_bookings: { status: "cancelled_by_traveler", cancelled_at: at(2), ...booking }, ...over });
      // Paid long ago and then cancelled by the Buddy: only the second list has it. First every third is one, so that list ends
      // far behind the first. From 900 on two of three are, and it is the other way round.
      const all = Array.from({ length: 1800 }, (_, n) => (n % 3 === 0) === (n < 900) ? row(n, { updated_at: at(90) }, { status: "cancelled_by_buddy" }) : row(n));
      const left = [
        row(2000, {}, { cancelled_at: at(0.5) }), row(2001, { state: "partially_refunded", amount_refunded_minor: 4400 }, { status: "cancelled_by_buddy" }), // paid before the traveller cancelled; nothing of it here
        row(2002, { updated_at: at(90) }, { status: "cancelled_by_buddy", cancelled_at: at(31) }), row(2003, { state: "refunded" }, { status: "cancelled_by_buddy" }), row(2004, { updated_at: at(90) }, { status: "confirmed" }),
      ];
      const found = [row(2100, {}, { cancelled_at: null }), row(2101, { state: "reversed" }, { status: "cancelled_by_buddy" }), row(2102, { state: "disputed" }), row(2103, { state: "awaiting_payment", intent_state: "requires_confirmation", amount_captured_minor: 0, updated_at: at(90) })];
      const table = [...all, ...left, ...found], reads: number[] = [];
      const value = (r: any, c: string) => c.split(".").reduce((x, k) => x?.[k], r);
      const sc = { from: () => {
        const tests: Array<(r: any) => boolean> = []; let most = Infinity;
        const q: any = { select: () => q, order: () => q, limit: (n: number) => { most = n; return q; },
          eq: (c: string, v: unknown) => { tests.push((r) => value(r, c) === v); return q; }, in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(value(r, c))); return q; },
          gt: (c: string, v: string) => { tests.push((r) => value(r, c) > v); return q; }, gte: (c: string, v: string) => { tests.push((r) => value(r, c) >= v); return q; },
          // What the database suites run as SQL: still open, or written within the time that the text names.
          or: (text: string) => { const since = /updated_at\.gte\."([^"]+)"/.exec(text)![1]!; tests.push((r) => r.amount_captured_minor === 0 || (["succeeded", "partially_refunded", "disputed", "reversed"].includes(r.state) && r.updated_at >= since)); return q; },
          then: (ok: (v: unknown) => void) => { const data = table.filter((r) => tests.every((t) => t(r))).slice(0, most); reads.push(data.length); ok({ data, error: null }); } };
        return q;
      } };
      const pages = supabaseCancelledPayments(sc, () => now), seen: string[] = [], due: string[] = [];
      for (let after: string | null = null, last = false; !last;) {
        const page = await pages(after); assert.ok(page.ok && page.value.rows.length > 0);
        for (const r of page.value.rows) { seen.push(r.paymentId); if (r.due) due.push(r.paymentId); }
        after = seen.at(-1)!; last = page.value.last;
      }
      assert.ok(reads.every((n) => n <= 200));
      assert.deepEqual([seen, [...new Set(seen)].sort()], [[...seen].sort(), seen], "in order, and each once");
      assert.deepEqual(due, [...all, ...found].map((r) => r.id));
      const down = supabaseCancelledPayments({ from: () => { let buddy = false; const q: any = new Proxy({}, { get: (_, k) => k === "then" ? (ok: (v: unknown) => void) => ok(buddy ? { data: null, error: { code: "57014" } } : { data: [], error: null }) : () => { if (k === "gte") buddy = true; return q; } }); return q; } }, () => now);
      assert.equal((await down(null)).ok, false, "one list alone is not all of them");
    });

    /** `n` more cancelled bookings with an open attempt, whose ids come before the real one's. */
    async function crowd(n: number) {
      await checkout(); seed({ status: "cancelled", cancelledAt: now.toISOString() });
      const p = attempts()[0]!, b = store.bookings.get(BOOKING)!;
      store.payments.delete(p.id);
      for (let i = 0; i < n; i++) {
        const id = `0-${String(i).padStart(4, "0")}`;
        store.bookings.set(`b-${id}`, { ...b, bookingId: `b-${id}` }); store.payments.set(id, { ...p, id, bookingId: `b-${id}`, intentRef: `nowhere-${i}`, idempotencyKey: id });
      }
      store.payments.set("9-real", { ...p, id: "9-real" });
      return async () => (await fake.getPaymentIntent({ intentRef: p.intentRef!, chargeModel: p.chargeModel, recipientRef: p.recipientRef }) as any).value.state;
    }

    it("a server that has just started begins at any place, and still has all of them in one round", async () => {
      const ids = Array.from({ length: 16 }, (_, i) => `${i.toString(16)}0000000-0000-4000-8000-000000000000`), starts = new Set<string | null>();
      for (let server = 0; server < 4; server++) {
        const started = await import(`../services/payments/bookingPayments/cancelledBookingStop.ts?server=${server}`) as typeof import("../services/payments/bookingPayments/cancelledBookingStop.js");
        const seen: string[] = [], reads: Array<string | null> = [];
        await started.stopCancelledPayments({ ...deps, store: { ...store, listPaymentsForBooking: async (id) => { seen.push(id); return { ok: true, value: [] }; } } }, async (after) => {
          reads.push(after);
          const rest = ids.filter((id) => after === null || id > after);
          return { ok: true, value: { last: rest.length <= 5, rows: rest.slice(0, 5).map((id) => ({ paymentId: id, bookingId: id, due: true })) } };
        }, toSupport);
        assert.deepEqual([...seen].sort(), ids, "each once");
        starts.add(reads[0]!);
      }
      assert.deepEqual([starts.size, starts.has(null)], [4, false]);
    });

    it("payments that never end do not stand in front of the others, and each has its turn before any has a second", async () => {
      const state = await crowd(230), real = deps.provider.cancelPaymentIntent, turns: string[] = [];
      deps = { ...deps, provider: { ...deps.provider, cancelPaymentIntent: async (r) => { turns.push(r.intent.intentRef); return real(r); } } };
      let sweeps = 0;
      while (await state() !== "canceled" && sweeps < 9) { sweeps++; assert.ok(await stopCancelledPayments(deps, inPages(60), toSupport) <= 50); later(HOUR); }
      assert.deepEqual([await state(), sweeps, new Set(turns.slice(0, 231)).size], ["canceled", 5, 231]);
    });

    it("a slow processor does not hold the other work up: a sweep ends in time and the next goes on from there", async () => {
      const state = await crowd(3);
      assert.equal(await stops(Date.now() - 1), 0);
      assert.equal(await stops(), 4);
      assert.equal(await state(), "canceled");
    });
  });
});

describe("somebody has deleted the account since, and the booking stays without them", () => {
  /** What the deletion leaves: no name on the booking, on what they sent to support, or behind their payment party. The database refuses to look for a missing id. */
  const leaves = (who: string) => {
    seed(who === BUDDY ? { buddyUserId: null } : { travelerId: null }); store.removeIdentity(who);
    queue = queue.map((r) => (r.reporterId === who ? { ...r, reporterId: null } : r));
    const party = store.partyForProfile.bind(store);
    deps = { ...deps, store: { ...store, partyForProfile: async (id) => (id && id !== "null" ? party(id) : { ok: false, detail: "22P02" }) } };
  };
  const hours = async (n = 3) => { for (let i = 0; i < n; i++) { later(HOUR); await stops(); await heard(); await sweep(); } };
  const buddyCancels = async () => { await paid(); now = AFTER; seed({ status: "cancelled_by_buddy", cancelledAt: now.toISOString() }); };

  for (const [asker, role, name] of [[TRAVELER, "traveler", "traveller"], [BUDDY, "buddy", "Buddy"]] as const) for (const gone of [false, true]) {
    it(`the ${name} asked for a refund and the processor turned it down: ${gone ? "after they have left" : "while they are here"} the sweep asks for the same one again, in the same name, and it is made once`, async () => {
      await buddyCancels(); await store.ensureUserParty(asker, "USD");
      const real = deps.provider.refundPayment, keys: string[] = [];
      deps = { ...deps, provider: { ...deps.provider, refundPayment: async (r) => { keys.push(r.idempotencyKey); return keys.length === 1 ? { status: "failed", provider: fake.id, reason: "invalid_request", retriable: false, detail: "scripted" } : real(r); } } };
      if (asker === TRAVELER) { assert.deepEqual(told(await submit()), [201, "captured", "support"]); queue[0] = { ...queue[0]!, status: "closed" }; }
      else assert.equal((await requestBookingRefund(deps, { bookingId: BOOKING, actorUserId: BUDDY, actorIsAdmin: false, trigger: "provider_cancelled" })).httpStatus, 422);
      const asked = refunds()[0]!, reports = queue.length;
      assert.deepEqual([asked.requestedByRole, asked.state, !!asked.requestedByPartyId], [role, "refused", true]);
      if (gone) leaves(asker);
      await hours();
      assert.deepEqual([await said(), attempts()[0]!.amountRefundedMinor, keys], ["returned", 4400, [asked.idempotencyKey, asked.idempotencyKey]]);
      assert.deepEqual(refunds().map((r) => [r.id, r.requestedByRole, r.requestedByPartyId]), [[asked.id, role, asked.requestedByPartyId]]);
      assert.equal(queue.length, reports, "nobody has to be called");
    });
  }

  it("nobody had asked yet: the system asks in its own name, as for any other booking", async () => {
    await buddyCancels(); leaves(TRAVELER); await hours();
    assert.deepEqual([await said(), refunds().map((r) => [r.requestedByRole, r.requestedByPartyId]), queue.length], ["returned", [["admin", null]], 0]);
  });

  it("only a person can decide: support gets it, once, without a name", async () => {
    await paidAfter("cancelled_by_buddy", { startsAt: null }); leaves(TRAVELER); await hours();
    assert.deepEqual([queue.map((r) => [r.reporterId, r.status]), refunds().length], [[[null, "open"]], 0]);
    assert.match(noted()!, /^Needs a decision: the time of the start of the booking is not known\./);
    queue[0] = { ...queue[0]!, status: "closed" }; await hours();
    assert.equal(queue.length, 1);
  });

  for (const gone of [false, true]) it(`a request without a name is not the traveller's, ${gone ? "also when they have left as well" : "as before"}: it moves nothing, and a person looks at it`, async () => {
    await paid(); later(HOUR); await cancel(); if (gone) leaves(TRAVELER);
    queue.push({ id: "nameless", bookingId: BOOKING, reporterId: null, details: null, status: "open", notes: null, createdAt: now.toISOString(), updatedAt: now.toISOString() });
    assert.equal(await sweep(), 0); await hours();
    assert.deepEqual([refunds().length, await said(), queue.map((r) => r.notes)], [0, "captured", ["Needs a decision: this was not asked by the traveller of the booking."]]);
  });

  for (const gone of [false, true]) it(`a checkout that never recorded its payment: ${gone ? "the processor is not asked to make one for nobody" : "the processor is asked for it in the traveller's name, as before"}`, async () => {
    const payers: string[] = [], real = deps.provider.createPaymentIntent;
    deps = { ...deps, provider: { ...deps.provider, createPaymentIntent: async (r) => { payers.push(r.payerProfileId); return payers.length === 1 ? real(r) : { status: "unavailable", provider: fake.id, reason: "provider_unreachable", retriable: true, detail: "scripted" }; } } };
    await checkout(); const p = attempts()[0]!;
    store.payments.set(p.id, { ...p, state: "creating", intentRef: null, intentState: null });
    seed({ status: "cancelled", cancelledAt: now.toISOString() }); if (gone) leaves(TRAVELER);
    later(HOUR); await stops();
    assert.deepEqual([payers, await said()], [gone ? [TRAVELER] : [TRAVELER, TRAVELER], "pending"], "and it is not called ended");
  });
});

describe("the sweep", () => {
  const OTHER = "dddddddd-0000-4000-8000-000000000005";
  const row = (id: string, over: Partial<RefundRequestRow> = {}): RefundRequestRow => ({ id, bookingId: BOOKING, reporterId: TRAVELER, details: null, status: "open", notes: null, createdAt: now.toISOString(), updatedAt: now.toISOString(), ...over });
  /** The traveller's request waits, and the provider would end the payment now. */
  const waiting = async () => {
    await checkout(); seed({ status: "cancelled_by_traveler" });
    fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    assert.deepEqual(told(await submit()), [201, "pending", "waiting"]);
    later(60_000);
  };

  it("a pile of reports that somebody stored with old dates does not stand in front of it", async () => {
    await waiting();
    const old = "2020-01-01T00:00:00.000Z", auto = queue[0]!.notes;
    queue.push(...Array.from({ length: 900 }, (_, i) => row(`pile-${i}`, { reporterId: "stranger-9", updatedAt: i % 2 ? "-infinity" : old, notes: i % 3 ? null : auto })));
    queue.push(...Array.from({ length: 60 }, (_, i) => row(`mine-${i}`, { bookingId: OTHER, updatedAt: old })));
    store.bookings.set(OTHER, { ...store.bookings.get(BOOKING)!, bookingId: OTHER, status: "confirmed" });
    const loads = store.loadBooking.bind(store), turns: string[] = [];
    deps = { ...deps, store: { ...store, loadBooking: async (id) => { turns.push(id); return loads(id); } } };
    assert.equal(await sweep(), 2, "one turn for each booking");
    assert.equal(turns.filter((id) => id === OTHER).length, 1);
    assert.ok(queue.filter((r) => r.id.startsWith("mine-")).every((r) => !/not asked by the traveller/.test(r.notes ?? "")), "their traveller asked, 60 times");
    assert.equal(await atProcessor(), "canceled");
    assert.ok(queue.filter((r) => r.id.startsWith("pile-")).every((r) => r.notes === "Needs a decision: this was not asked by the traveller of the booking."));
  });

  it("one whose booking or payment cannot be read, or that fails, goes behind the others", async () => {
    await waiting();
    const loads = store.loadBooking.bind(store), lists = store.listPaymentsForBooking.bind(store), turns: string[] = [];
    queue.push(...Array.from({ length: 240 }, (_, i) => row(`stuck-${i}`, { bookingId: `stuck-${i}`, updatedAt: "2020-01-01T00:00:00.000Z", notes: queue[0]!.notes })));
    deps = { ...deps, store: { ...store,
      loadBooking: async (id) => { turns.push(id); if (!id.startsWith("stuck")) return loads(id); if (id.endsWith("1")) return { ok: false, detail: "down" }; if (id.endsWith("2")) throw new Error("broken"); return { ok: true, value: { ...store.bookings.get(BOOKING)!, bookingId: id } }; },
      listPaymentsForBooking: async (id) => { if (!id.startsWith("stuck")) return lists(id); if (id.endsWith("3")) throw new Error("broken"); return { ok: false, detail: "down" }; } } };
    for (let i = 0; i < 8 && await atProcessor() !== "canceled"; i++) { await sweep(); later(60_000); }
    assert.equal(await atProcessor(), "canceled");
    const before = turns.slice(0, turns.indexOf(BOOKING));
    assert.equal(new Set(before).size, before.length, "before any of the others has a second turn");
  });
});

describe("where it runs", () => {
  it("the routes are mounted", () => {
    const index = readFileSync(new URL("../routes/index.ts", import.meta.url), "utf8");
    const [, name] = /^[^/\n]*(?:;|^)\s*import (\w+) from "\.\/rentABuddyRefundRequests\.js";/m.exec(index.replace(/ from "(?!\.\/rentABuddyRefundRequests)[^"]*"/g, "")) ?? [];
    assert.ok(name, "imported");
    assert.ok(index.split("\n").some((line) => line.split("//")[0]!.includes(`router.use(${name});`)), "used, and not in a comment");
  });

  it("the running sweep goes on with them", async () => {
    const asked: string[] = [], real = globalThis.setTimeout;
    let tick: (() => void) | undefined;
    const q = (table: string): any => new Proxy({}, { get: (_, k) => k === "then" ? (ok: (v: unknown) => void) => ok({ data: [], error: null }) : (...a: unknown[]) => { asked.push(`${table}.${String(k)}(${a.join()})`); return q(table); } });
    _setTestServiceClient({ from: q, rpc: async () => ({ data: null, error: { code: "57014", message: "stub" } }) } as any);
    globalThis.setTimeout = ((fn: () => void, ...rest: []) => fn.name === "tick" ? (tick ??= fn, { unref() {} }) : real(fn, ...rest)) as typeof setTimeout;
    try {
      startBuddyRequestSweeper();
      assert.ok(tick, "a pass is planned");
      tick();
      for (let i = 0; i < 100 && !asked.some((a) => a.startsWith("rent_buddy_booking_payments.limit(")); i++) await new Promise((r) => real(r, 10));
    } finally { stopBuddyRequestSweeper(); globalThis.setTimeout = real; }
    const mine = asked.filter((a) => a.startsWith("rent_buddy_support_reports."));
    for (const part of ["eq(category,refund_request)", "eq(status,open)", "is(admin_notes,)", "like(admin_notes,Automatic%(auto ________))"]) assert.ok(mine.some((a) => a.endsWith(part)), `${part} in ${mine.join(" ")}`);
    assert.ok(asked.includes("rent_buddy_booking_payments.in(rent_buddy_bookings.status,cancelled,cancelled_by_traveler,cancelled_by_buddy)"), "and with the payments of cancelled bookings");
    assert.ok(asked.includes("rent_buddy_booking_payments.order(id,[object Object])"), "page by page, so in one order");
  });
});
