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
import { createFakeTaxProvider } from "../services/payments/TaxProvider.js";
import { confirmBookingPayment, startBookingCheckout } from "../services/payments/bookingPayments/checkout.js";
import type { PaymentSliceDeps } from "../services/payments/bookingPayments/deps.js";
import type { BookingForPayment } from "../services/payments/bookingPayments/model.js";
import { startRecipientOnboarding } from "../services/payments/bookingPayments/recipients.js";
import { retryRefundRequests, type RefundRequestRow, type RefundRequestStore } from "../services/payments/bookingPayments/refundRequests.js";
import { processPaymentWebhook } from "../services/payments/bookingPayments/webhookProcessor.js";
import { createMemoryLedger, createMemoryStore, type MemoryStore } from "./helpers/memoryBookingPayments.js";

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
/** The first attempt is taken late, at the processor, after the bank had refused it. */
async function takenLate() {
  const first = attempts()[0]!;
  const r = await fake.confirmPaymentIntent({ intent: { intentRef: first.intentRef!, chargeModel: first.chargeModel, recipientRef: first.recipientRef }, idempotencyKey: "late", paymentMethodRef: "fake_pm", returnUrl: null } as any);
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
const heard = async () => { for (const d of fake.control.webhooks.deliver()) assert.equal((await processPaymentWebhook(deps, d)).httpStatus, 200); };
const checkout = async () => assert.equal((await startBookingCheckout(deps, { bookingId: BOOKING, actorUserId: TRAVELER })).httpStatus, 201);
const confirm = (pm = "fake_pm") => confirmBookingPayment(deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: pm, returnUrl: null });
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

before(async () => {
  const app = express().use(express.json()).use("/api", createRefundRequestsRouter(() => deps, () => requests));
  await new Promise<void>((r) => { server = app.listen(0, "127.0.0.1", () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/rent-a-buddy/bookings`;
});
after(async () => { await new Promise((r) => setTimeout(r, 250)); await new Promise((r) => server.close(r)); _setTestClient(null as any, true); _setTestServiceClient(null as any); });
beforeEach(async () => {
  fake = createFakePaymentProvider({ env: LOCAL }); store = createMemoryStore(); now = BEFORE; flag = true; queue = []; queueDown = {}; meet = null;
  const tax = createFakeTaxProvider({ env: LOCAL });
  let n = 0;
  deps = {
    provider: enforcePaymentPolicy(guardPaymentProvider(fake, () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }), tax, store, ledger: createMemoryLedger(),
    paymentsOperational: () => ({ operational: true, reason: "ok" }), bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", newId: () => `id-${++n}`, now: () => now,
  };
  _setTestClient(client as any, true); _setTestServiceClient(client as any);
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
    seed({ status: "cancelled_by_traveler" }); now = AFTER;
    assert.deepEqual(told(await ask()), [200, "captured_and_pending", undefined]);
    assert.deepEqual(told(await submit()), [201, "captured", "support"]);
    assert.deepEqual([await atProcessor(1), refunds().length], ["canceled", 0]);
    assert.match(queue[0]!.notes!, /^Needs a decision: the booking had already started when the refund was asked for\.$/);
  });

  it("the same while the processor does not answer: a person decides, and the open attempt is still being ended", async () => {
    await twoAttempts(); await takenLate(); await heard();
    seed({ status: "cancelled_by_buddy" }); now = AFTER;
    const answering = deps;
    deps = { ...deps, provider: { ...deps.provider, cancelPaymentIntent: async () => ({ status: "unavailable", reason: "provider_unreachable" }) as any } };
    assert.deepEqual(told(await submit()), [201, "captured_and_pending", "support"]);
    deps = answering;
    assert.match(noted()!, /^Automatic, and needs a decision: .*The Buddy cancelled it, which is a full refund by the rules\. Another payment attempt is still being ended\.$/);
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
      for (let i = 0; i < 100 && !asked.includes("rent_buddy_support_reports.like(admin_notes,Automatic%(auto ________))"); i++) await new Promise((r) => real(r, 10));
    } finally { stopBuddyRequestSweeper(); globalThis.setTimeout = real; }
    const mine = asked.filter((a) => a.startsWith("rent_buddy_support_reports."));
    for (const part of ["eq(category,refund_request)", "eq(status,open)", "is(admin_notes,)", "like(admin_notes,Automatic%(auto ________))"]) assert.ok(mine.some((a) => a.endsWith(part)), `${part} in ${mine.join(" ")}`);
  });
});
