/**
 * buddyPaymentAttempts.test.ts: a booking with one or several payment attempts, cancelled or refunded.
 *
 * The provider keeps a failed attempt's intent open and captures a confirmed one by itself. So nobody may be told that a
 * payment was cancelled while any attempt can still be captured (owner decision, 2026-12-18), and what is captured after
 * all is refunded by asking again. Each case ends with a late confirmation, or the events, and checks the money.
 * A checkout that runs while its booking is cancelled gives the payer nothing to pay with, and leaves no open intent.
 * A refund that failed at the bank is sent again by a person, or given up by Finance: by nobody else.
 *
 * Fake provider, in memory. Run: node --import tsx/esm --test src/test/buddyPaymentAttempts.test.ts
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { reconcileRescueFinance } from "../lib/rentBuddyRequestSweeper.js";
import { createFakePaymentProvider, type FakePaymentProvider } from "../services/payments/FakePaymentProvider.js";
import { guardPaymentProvider, intentHandle, paymentFailed, paymentUnavailable, type PaymentProvider, type WebhookDelivery } from "../services/payments/PaymentProvider.js";
import { createFakeTaxProvider } from "../services/payments/TaxProvider.js";
import { enforcePaymentPolicy } from "../services/payments/providerRegistry.js";
import { confirmBookingPayment, startBookingCheckout } from "../services/payments/bookingPayments/checkout.js";
import type { PaymentSliceDeps, SliceOutcome } from "../services/payments/bookingPayments/deps.js";
import type { BookingForPayment, BookingPaymentRecord, MonthlyPayoutRecord, RefundRecord } from "../services/payments/bookingPayments/model.js";
import { endBookingAttempts } from "../services/payments/bookingPayments/openAttempts.js";
import { startRecipientOnboarding } from "../services/payments/bookingPayments/recipients.js";
import { repeatRefund, requestBookingRefund, type RefundTrigger } from "../services/payments/bookingPayments/refunds.js";
import { processPaymentWebhook } from "../services/payments/bookingPayments/webhookProcessor.js";
import { createMemoryLedger, createMemoryStore, partyIdFor, type MemoryLedger, type MemoryStore } from "./helpers/memoryBookingPayments.js";

const LOCAL = { NODE_TEST_CONTEXT: "child-v8" } as unknown as NodeJS.ProcessEnv;
const TRAVELER = "traveler-1", BUDDY = "buddy-user-1", ADMIN = "admin-1", BOOKING = "booking-1";

let fake: FakePaymentProvider, store: MemoryStore, ledger: MemoryLedger, deps: PaymentSliceDeps, clock: Date;

/** Signed events that were handed out and kept back by `deliver(only)`. */
let late: WebhookDelivery[] = [];
/** Deliver the signed events that are waiting; with `only`, those about that attempt first, and the others at the next call. */
const deliver = async (only?: BookingPaymentRecord): Promise<void> => {
  const all = [...late, ...fake.control.webhooks.deliver()], now = only ? all.filter((d) => d.rawBody.includes(only.intentRef!)) : all;
  late = all.filter((d) => !now.includes(d));
  for (const d of now) { const r = await processPaymentWebhook(deps, d); assert.equal(r.httpStatus, 200, JSON.stringify(r.body)); }
};
const row = (p: BookingPaymentRecord) => store.payments.get(p.id)!;
const attempts = () => [...store.payments.values()].sort((a, b) => a.attemptNo - b.attemptNo);
const handle = (p: BookingPaymentRecord) => intentHandle({ intentRef: p.intentRef!, chargeModel: p.chargeModel, recipientRef: p.recipientRef });
const atProvider = async (p: BookingPaymentRecord) => { const r = await deps.provider.getPaymentIntent(handle(p)); return r.status === "ok" ? r.value.state : r.status; };
const bookingStatus = () => store.bookings.get(BOOKING)!.paymentStatus;
const checkout = () => startBookingCheckout(deps, { bookingId: BOOKING, actorUserId: TRAVELER });
const confirm = (requestKey?: string) => confirmBookingPayment(deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm", returnUrl: null, requestKey });
const ask = (trigger: RefundTrigger = "cancelled_before_service", amountMinor?: number): Promise<SliceOutcome> =>
  requestBookingRefund(deps, { bookingId: BOOKING, actorUserId: trigger === "cancelled_before_service" ? TRAVELER : ADMIN, actorIsAdmin: trigger !== "cancelled_before_service", trigger, amountMinor, requestKey: "one-request" });
/** The payer's card form, still open on an old attempt. It talks to the provider, not to this server. */
const lateConfirm = async (p: BookingPaymentRecord) => (await deps.provider.confirmPaymentIntent({ idempotencyKey: `late:${p.id}:${fake.control.webhooks.pending().length}`, intent: handle(p), paymentMethodRef: "fake_pm_late", returnUrl: null })).status;
const refundsAtProvider = () => [...store.refunds.values()].filter((r) => r.refundRef).map((r) => ({ payment: r.bookingPaymentId, amount: r.amountMinor }));
/** Every call of one kind that reached the provider, by the intent it was about. */
const asked = (operation: "cancelPaymentIntent" | "refundPayment") => {
  const real = deps.provider, calls: string[] = [];
  deps = { ...deps, provider: { ...real, [operation]: async (req: { intent: { intentRef: string } }) => { calls.push(req.intent.intentRef); return (real[operation] as (r: unknown) => unknown)(req); } } as PaymentProvider };
  return calls;
};
/** The provider makes the refund of this attempt, and its answer is lost on the way. */
const loseRefundAnswer = (of: BookingPaymentRecord) => {
  const real = deps.provider;
  let lost = false;
  deps = { ...deps, provider: { ...real, refundPayment: async (req) => {
    const r = await real.refundPayment(req);
    if (lost || req.intent.intentRef !== of.intentRef) return r;
    lost = true;
    return { status: "unavailable", provider: "fake", reason: "provider_unreachable", detail: "the answer was lost (stub)" } as unknown as typeof r;
  } } };
};
/** What each attempt's refunds and journal entries say: nothing of one may be counted for the other. */
const settled = (p: BookingPaymentRecord) => {
  const refunds = [...store.refunds.values()].filter((x) => x.bookingPaymentId === p.id), entries = [...ledger.postings.keys()].filter((k) => k.includes(p.id));
  return { state: row(p).state, refunded: row(p).amountRefundedMinor, refunds: refunds.map((x) => [x.state, x.refundRef !== null]), entries: entries.length };
};
/** The next time the server makes this call, `meanwhile` happens just before it, or just after it. */
const during = (part: "store" | "provider", call: string, when: "before" | "after", meanwhile: () => unknown) => {
  const real = deps[part] as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  let met = false;
  deps = { ...deps, [part]: { ...real, [call]: async (...args: unknown[]) => {
    const now = !met;
    met = true;
    if (now && when === "before") await meanwhile();
    const answer = await real[call]!(...args);
    if (now && when === "after") await meanwhile();
    return answer;
  } } };
};
/** Every intent the provider makes from now on, whoever has it on record. */
const intentsMade = () => {
  const real = deps.provider, made = new Set<string>();
  deps = { ...deps, provider: { ...real, createPaymentIntent: async (req) => { const r = await real.createPaymentIntent(req); if ("value" in r && r.value) made.add(r.value.intentRef); return r; } } };
  return made;
};
const down = (n = 1) => { for (let i = 0; i < n; i++) fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable"); };
/** Nobody here was told that a payment is over. */
const saysNothingIsCancelled = (r: SliceOutcome) => {
  assert.notEqual(r.body["canceled"], true, JSON.stringify(r.body));
  assert.doesNotMatch(String(r.body["message"]), /was cancelled|not charged|no payment was taken/i);
  assert.match(String(r.body["message"]), /may still go through/);
};

/** What the Buddy is owed in the books. */
const payable = () => 0 - ledger.balance("user_payable", partyIdFor(BUDDY), "USD");
const booking = (over: Partial<BookingForPayment>) => store.bookings.set(BOOKING, { ...store.bookings.get(BOOKING)!, ...over });

/** One attempt, paid. */
async function paidOnce(): Promise<BookingPaymentRecord> {
  assert.equal((await checkout()).httpStatus, 201);
  assert.equal((await confirm()).httpStatus, 200);
  await deliver();
  const [p] = attempts();
  assert.deepEqual([row(p!).state, row(p!).amountCapturedMinor, payable()], ["succeeded", 4400, 3600]);
  return row(p!);
}
/** One attempt whose bank check failed: recorded as failed, and its intent is open at the provider. */
async function failedAtTheBank(): Promise<BookingPaymentRecord> {
  assert.equal((await checkout()).httpStatus, 201);
  fake.control.script.requireActionOnNextConfirm();
  assert.equal((await confirm()).httpStatus, 202);
  const p = attempts().at(-1)!;
  fake.control.completePayerAction(p.intentRef!, "failed");
  await deliver();
  assert.equal(row(p).state, "failed");
  assert.equal(await atProvider(p), "requires_payment_method");
  return p;
}
/** Two open intents on one booking, as a server without this change left them: attempt 1 failed, attempt 2 opened. */
async function twoAttempts(): Promise<[BookingPaymentRecord, BookingPaymentRecord]> {
  const first = await failedAtTheBank();
  const kept = { ...row(first), providerCancelOwed: false };
  store.payments.set(first.id, { ...kept, state: "canceled", intentState: "canceled", providerCancelOwed: false });
  assert.equal((await checkout()).httpStatus, 201);
  store.payments.set(first.id, kept);
  await deliver();
  const [a, b] = attempts();
  assert.deepEqual([await atProvider(a!), await atProvider(b!)].map((s) => s !== "canceled" && s !== "succeeded"), [true, true]);
  return [a!, b!];
}
/** Attempt 1 was paid after all, and attempt 2 is still open. */
async function paidAndOpen(): Promise<[BookingPaymentRecord, BookingPaymentRecord]> {
  const [first, second] = await twoAttempts();
  assert.equal(await lateConfirm(first), "ok");
  await deliver();
  assert.equal(row(first).state, "succeeded");
  return [first, second];
}

beforeEach(async () => {
  late = [];
  fake = createFakePaymentProvider({ env: LOCAL }); store = createMemoryStore(); ledger = createMemoryLedger(); clock = new Date("2026-08-10T12:00:00.000Z");
  const tax = createFakeTaxProvider({ env: LOCAL });
  let n = 0;
  deps = {
    provider: enforcePaymentPolicy(guardPaymentProvider(fake, () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }), tax, store, ledger,
    paymentsOperational: () => ({ operational: true, reason: "ok" }), bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified",
    newId: () => `id-${++n}`, now: () => clock,
  };
  store.bookings.set(BOOKING, {
    bookingId: BOOKING, status: "confirmed", paymentStatus: "not_required", travelerId: TRAVELER, buddyProfileId: "bp-1", buddyUserId: BUDDY, serviceCountry: "US", serviceMinor: 4000,
    currency: "USD", startsAt: "2026-08-20T15:00:00.000Z", startBasis: "city_timezone", completedAt: null, disputeWindowExpiresAt: null, isTestBooking: false, paymentMode: "full_in_app",
  });
  const r = await startRecipientOnboarding(deps, { userId: BUDDY, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
  fake.control.setRecipientOnboarding(String(r.body["recipientRef"]), "verified");
  await deliver();
});

describe("one attempt", () => {
  for (const changes of [{ serviceMinor: 3000 }, { serviceMinor: 4500 }, { currency: "EUR" }]) {
    it(`refuses an old payment after the agreed terms change to ${JSON.stringify(changes)}`, async () => {
      assert.equal((await checkout()).httpStatus, 201);
      const p = attempts()[0]!;
      booking(changes);
      const result = await confirm();
      assert.deepEqual([result.httpStatus, result.body["error"]], [409, "price_revision_superseded"]);
      assert.deepEqual([await atProvider(p), row(p).amountCapturedMinor], ["canceled", 0]);
    });
  }

  for (const revised of [false, true]) {
    it(`gives the payer nothing for the old price when a new one is accepted while the checkout runs, ${revised ? "as a revision" : "on the booking"}`, async () => {
      let agreed: number | null = null;
      if (revised) deps = { ...deps, agreedServiceMinor: async () => ({ ok: true, value: agreed }) };
      during("store", "insertPayment", "before", () => (revised ? (agreed = 3000) : booking({ serviceMinor: 3000 })));
      const late = await checkout();
      assert.deepEqual([late.httpStatus, late.body["error"], late.body["clientSecret"]], [409, "price_revision_superseded", undefined], JSON.stringify(late.body));
      const [old] = attempts();
      assert.deepEqual([old!.components.serviceMinor, old!.state, await atProvider(old!), bookingStatus()], [4000, "canceled", "canceled", "not_required"]);
      assert.notEqual(await lateConfirm(old!), "ok");
      const again = await startBookingCheckout(deps, { bookingId: BOOKING, actorUserId: TRAVELER, expectedTotalMinor: 3300 });
      assert.equal(again.httpStatus, 201, JSON.stringify(again.body));
      assert.deepEqual(attempts().map((p) => p.components.serviceMinor), [4000, 3000]);
    });
  }

  it("an attempt left open at a price that is no longer agreed is ended by the next checkout", async () => {
    assert.equal((await checkout()).httpStatus, 201);
    booking({ serviceMinor: 3000 });
    const next = await checkout(), [old] = attempts();
    assert.deepEqual([next.httpStatus, next.body["error"]], [409, "price_revision_superseded"], JSON.stringify(next.body));
    assert.deepEqual([await atProvider(old!), (await checkout()).httpStatus, attempts().at(-1)!.components.serviceMinor], ["canceled", 201, 3000]);
  });

  // The attempt that a second press opens at the new price, just before the slow request goes on with the old one.
  for (const [slow, part, call, revised] of [
    ["checkout", "provider", "validateRecipient", false], ["checkout", "provider", "validateRecipient", true],
    ["confirm", "store", "listPaymentsForBooking", false],
  ] as const) {
    it(`a ${slow} that still holds the old price leaves the attempt at the new one alone, ${revised ? "as a revision" : "on the booking"}`, async () => {
      let agreed: number | null = null, second: SliceOutcome | undefined;
      if (revised) deps = { ...deps, agreedServiceMinor: async () => ({ ok: true, value: agreed }) };
      const plain = deps;
      during(part, call, "before", async () => {
        if (revised) agreed = 3000; else booking({ serviceMinor: 3000 });
        second = await startBookingCheckout(plain, { bookingId: BOOKING, actorUserId: TRAVELER, expectedTotalMinor: 3300 });
      });
      const late = await (slow === "checkout" ? checkout() : confirm());
      assert.equal(second!.httpStatus, 201, JSON.stringify(second!.body));
      const [only, ...more] = attempts();
      assert.deepEqual([only!.components.serviceMinor, only!.state, await atProvider(only!), more.length], [3000, "awaiting_payment", "requires_confirmation", 0], JSON.stringify(late.body));
      assert.deepEqual([late.httpStatus, late.body["error"], late.body["clientSecret"]], [409, "price_revision_superseded", undefined], JSON.stringify(late.body));
      assert.equal((await confirm()).httpStatus, 200, "it can still be paid");
    });
  }

  it("uses the accepted revision when the original booking still shows the old price", async () => {
    deps = { ...deps, agreedServiceMinor: async () => ({ ok: true, value: 3500 }) };
    const review = await checkout();
    assert.equal(review.body["error"], "quote_changed");
    const expectedTotalMinor = (review.body["quote"] as { total: { amountMinor: number } }).total.amountMinor;
    assert.equal((await startBookingCheckout(deps, { bookingId: BOOKING, actorUserId: TRAVELER, expectedTotalMinor })).httpStatus, 201);
    assert.equal(attempts()[0]!.components.serviceMinor, 3500);
    assert.equal((await confirm()).httpStatus, 200);
  });

  for (const mode of ["deposit_plus_cash", "unknown"]) {
    it(`refuses confirmation and cancels the old intent after switching to ${mode}`, async () => {
      assert.equal((await checkout()).httpStatus, 201);
      const p = attempts()[0]!;
      booking({ paymentMode: mode });
      const result = await confirm();
      assert.deepEqual([result.httpStatus, result.body["error"]], [409, "payment_not_in_app"]);
      assert.deepEqual([row(p).state, await atProvider(p), row(p).amountCapturedMinor], ["canceled", "canceled", 0]);
    });
  }

  it("does not promise a cash booking is clear while cancellation is unconfirmed", async () => {
    assert.equal((await checkout()).httpStatus, 201);
    const p = attempts()[0]!;
    booking({ paymentMode: "deposit_plus_cash" });
    down();
    const result = await confirm();
    assert.deepEqual([result.httpStatus, result.body["reason"], row(p).providerCancelOwed], [503, "provider_cancel_owed", true]);
    assert.equal((await confirm()).httpStatus, 409);
    assert.equal(await atProvider(p), "canceled");
  });

  it("failed at the bank: its intent is ended before the answer, and a late confirmation takes nothing", async () => {
    const p = await failedAtTheBank();
    const r = await ask();
    assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
    assert.equal(r.body["message"], "The pending payment was cancelled. You were not charged.");
    assert.equal(await atProvider(p), "canceled");
    assert.notEqual(await lateConfirm(p), "ok");
    await deliver();
    assert.equal(row(p).amountCapturedMinor, 0);
    assert.equal(ledger.postings.size, 0);
    assert.equal(bookingStatus(), "failed");
    assert.equal((await ask()).body["error"], "nothing_to_refund", "nothing is left to end");
  });

  it("failed at the bank: ending it is owed, and the next checkout ends it before it opens another", async () => {
    const p = await failedAtTheBank();
    assert.equal(row(p).providerCancelOwed, true);
    down();
    const held = await checkout();
    assert.equal(held.httpStatus, 503);
    assert.equal(held.body["reason"], "provider_cancel_owed");
    assert.equal(attempts().length, 1, "no second intent beside an open one");
    assert.equal((await checkout()).httpStatus, 201);
    assert.equal(await atProvider(p), "canceled");
    assert.equal(row(p).providerCancelOwed, false);
    assert.equal(attempts().length, 2);
  });

  it("a failed attempt recorded before that was owed is ended by the next checkout too", async () => {
    const p = await failedAtTheBank();
    store.payments.set(p.id, { ...row(p), providerCancelOwed: false });
    assert.equal((await checkout()).httpStatus, 201);
    assert.equal(await atProvider(p), "canceled");
  });

  for (const check of [false, true]) it(`the payer corrects the card in the sheet that is still open${check ? ", and the bank checks once more" : ""}: the same attempt is paid, and nothing here ends it first`, async () => {
    const p = await failedAtTheBank();
    assert.equal(row(p).providerCancelOwed, true);
    const ended = asked("cancelPaymentIntent");
    // Events of the failure can come again, and so can the look at what is owed. None of it ends the attempt.
    const again = late; late = []; for (const d of again) await processPaymentWebhook(deps, d);
    if (check) {
      fake.control.script.requireActionOnNextConfirm();
      assert.equal(await lateConfirm(p), "requires_action");
      await deliver();
      assert.deepEqual([row(p).state, ended], ["failed", []], "not paid yet, and left alone");
      fake.control.completePayerAction(p.intentRef!, "authenticated");
    } else assert.equal(await lateConfirm(p), "ok");
    await deliver();
    const { state, amountCapturedMinor, providerCancelOwed } = row(p);
    assert.deepEqual([{ state, amountCapturedMinor, providerCancelOwed }, bookingStatus(), ended], [{ state: "succeeded", amountCapturedMinor: 4400, providerCancelOwed: false }, "captured", []]);
    assert.equal(ledger.balance("user_payable", partyIdFor(BUDDY), "USD"), -3600);
    const next = await checkout();
    assert.ok(next.httpStatus >= 300, JSON.stringify(next));
    assert.deepEqual([attempts().length, ended], [1, []], "paid: no other attempt, and none ended");
  });

  it("refused while the bank was checking: the provider repeats that refusal, and the attempt is ended all the same", async () => {
    const p = await failedAtTheBank();
    // A request met a payment being processed. Its refusal is what its key answers from then on, so no key is used twice.
    const real = deps.provider, keys: string[] = [];
    const busy: PaymentProvider = { ...real, cancelPaymentIntent: async (req) => {
      keys.push(req.idempotencyKey);
      return keys.length < 4 || keys.indexOf(req.idempotencyKey) < 3
        ? { status: "failed", provider: "fake", reason: "illegal_state", retriable: false, detail: "replayed" } as Awaited<ReturnType<PaymentProvider["cancelPaymentIntent"]>>
        : real.cancelPaymentIntent(req);
    } };
    deps = { ...deps, provider: busy };
    for (const r of [await ask(), await ask(), await ask()]) { assert.notEqual(r.body["canceled"], true); saysNothingIsCancelled(r); }
    const r = await ask();
    assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
    assert.equal(await atProvider(p), "canceled");
    assert.equal(new Set(keys).size, keys.length);
    assert.ok(!keys.includes(`${p.idempotencyKey}:cancel`), "nor the one that an older server may have used");
  });

  for (const [press, ended] of [[() => ask(), 200], [() => checkout(), 201]] as const) it(`the provider failed once on ending it, and repeats that to the same key all day: the next ${ended === 200 ? "cancellation" : "checkout"} ends it`, async () => {
    const p = await failedAtTheBank(), real = deps.provider, answers = new Map<string, Awaited<ReturnType<PaymentProvider["cancelPaymentIntent"]>>>();
    deps = { ...deps, provider: { ...real, cancelPaymentIntent: async (req) => {
      if (!answers.has(req.idempotencyKey)) answers.set(req.idempotencyKey, answers.size === 0 ? paymentUnavailable("fake", "provider_unreachable", "HTTP 500", true) : await real.cancelPaymentIntent(req));
      return answers.get(req.idempotencyKey)!;
    } } };
    assert.equal((await press()).httpStatus, 503);
    assert.equal((await press()).httpStatus, ended);
    assert.equal(await atProvider(p), "canceled");
    assert.deepEqual([row(p).providerCancelOwed, row(p).amountCapturedMinor], [false, 0]);
  });

  it("the provider was not reached to end it: that is on record as owed, and asking again ends it", async () => {
    assert.equal((await checkout()).httpStatus, 201);
    const [p] = attempts();
    down();
    const r = await ask();
    assert.deepEqual([r.httpStatus, r.body["error"]], [503, "cancel_failed"]);
    assert.deepEqual([row(p!).state, row(p!).providerCancelOwed], ["awaiting_payment", true]);
    assert.equal((await ask()).body["canceled"], true);
    assert.deepEqual([await atProvider(p!), row(p!).providerCancelOwed], ["canceled", false]);
    assert.notEqual(await lateConfirm(p!), "ok");
    await deliver();
    assert.deepEqual([row(p!).amountCapturedMinor, ledger.postings.size], [0, 0]);
  });

  it("the provider was not reached to end it, and the payment was booked meanwhile: nothing is owed, and it is refunded once", async () => {
    assert.equal((await checkout()).httpStatus, 201);
    const [p] = attempts(), real = deps.provider;
    deps = { ...deps, provider: { ...real, cancelPaymentIntent: async () => { assert.equal(await lateConfirm(p!), "ok"); await deliver(); return paymentUnavailable("fake", "provider_unreachable", "lost", true); } } };
    assert.equal((await ask()).body["error"], "cancel_failed");
    deps = { ...deps, provider: real };
    assert.deepEqual([row(p!).state, row(p!).providerCancelOwed, payable()], ["succeeded", false, 3600]);
    assert.equal((await ask()).httpStatus, 202);
    await deliver();
    assert.deepEqual([refundsAtProvider(), payable()], [[{ payment: p!.id, amount: 4400 }], 0]);
  });

  for (const owed of [true, false]) it(`its booking was cancelled${owed ? "" : ", and nobody recorded that ending it is owed"}: opening checkout once more is refused, and ends it`, async () => {
    const p = await failedAtTheBank();
    store.payments.set(p.id, { ...row(p), providerCancelOwed: owed });
    booking({ status: "cancelled" });
    down();
    assert.equal((await checkout()).body["error"], "booking_not_payable");
    assert.deepEqual([await atProvider(p), row(p).providerCancelOwed], ["requires_payment_method", owed]);
    assert.equal((await checkout()).body["error"], "booking_not_payable");
    assert.deepEqual([await atProvider(p), row(p).providerCancelOwed, attempts().length], ["canceled", false, 1]);
    assert.notEqual(await lateConfirm(p), "ok");
    await deliver();
    assert.deepEqual([row(p).amountCapturedMinor, payable()], [0, 0]);
  });

  it("confirmed, and the answer was lost: another press does not say that nothing was charged", async () => {
    assert.equal((await checkout()).httpStatus, 201);
    const [p] = attempts(), real = deps.provider;
    deps = { ...deps, provider: { ...real, confirmPaymentIntent: async (req) => { await real.confirmPaymentIntent(req); return paymentUnavailable("fake", "provider_unreachable", "lost", true); } } };
    const first = await confirm("press-1");
    deps = { ...deps, provider: real };
    for (const r of [first, await confirm("press-2"), await confirm("press-3")]) {
      assert.deepEqual([r.httpStatus, r.body["error"]], [503, "payment_reconciliation_pending"]);
      assert.doesNotMatch(String(r.body["message"]), /no charge/i);
    }
    await deliver();
    assert.deepEqual([row(p!).state, attempts().length, bookingStatus(), payable()], ["succeeded", 1, "captured", 3600]);
  });

  for (const [says, now, pending] of [
    ["is being charged", "processing", true], ["cannot be read", null, true], ["waits for a card", "requires_payment_method", false], ["waits for the payer", "requires_action", false],
  ] as const) it(`its confirmation is refused, and the intent ${says}: the answer ${pending ? "does not say" : "says"} that nothing was charged`, async () => {
    assert.equal((await checkout()).httpStatus, 201);
    const real = deps.provider;
    deps = { ...deps, provider: { ...real, confirmPaymentIntent: async () => paymentFailed("fake", "illegal_state", "refused"), getPaymentIntent: async (h) => {
      const r = await real.getPaymentIntent(h);
      return now === null || r.status !== "ok" ? paymentFailed("fake", "provider_error", "HTTP 401") : { ...r, value: { ...r.value, state: now } };
    } } };
    const r = await confirm();
    assert.deepEqual([r.httpStatus, r.body["error"], /No charge was made/.test(String(r.body["message"]))], pending ? [503, "payment_reconciliation_pending", false] : [422, "payment_failed", true]);
  });

  it("paid in the card form, and reading it is refused: checkout does not say that nothing was charged, and does not call it failed", async () => {
    assert.equal((await checkout()).httpStatus, 201);
    const [p] = attempts(), real = deps.provider;
    assert.equal(await lateConfirm(p!), "ok");
    deps = { ...deps, provider: { ...real, getPaymentIntent: async () => paymentFailed("fake", "provider_error", "HTTP 401") } };
    const r = await checkout();
    deps = { ...deps, provider: real };
    assert.deepEqual([r.httpStatus, r.body["error"]], [503, "payment_reconciliation_pending"]);
    assert.doesNotMatch(String(r.body["message"]), /no charge/i);
    assert.deepEqual([row(p!).state, row(p!).failureReason], ["awaiting_payment", null]);
    await deliver();
    assert.deepEqual([row(p!).state, attempts().length, payable()], ["succeeded", 1, 3600]);
  });

  it("being set up, with no answer recorded: it is not called cancelled, and not called untaken", async () => {
    assert.equal((await checkout()).httpStatus, 201);
    const p = attempts()[0]!;
    store.payments.set(p.id, { ...p, state: "creating", intentRef: null, intentState: null });
    const r = await ask();
    assert.equal(r.httpStatus, 409);
    assert.equal(r.body["error"], "payment_reconciling");
    saysNothingIsCancelled(r);
    // A minute later no checkout can be running any more. The provider is asked for the intent under the same key, and it is ended.
    clock = new Date(clock.getTime() + 61_000);
    const made = intentsMade(), again = await ask();
    assert.deepEqual([again.httpStatus, again.body["canceled"]], [200, true], JSON.stringify(again.body));
    assert.deepEqual([[...made], row(p).intentRef, row(p).state, row(p).providerCancelOwed, await atProvider(p)], [[p.intentRef], p.intentRef, "canceled", false, "canceled"]);
    assert.notEqual(await lateConfirm(p), "ok");
  });

  for (const [what, wrong] of [["with money taken", { amountCapturedMinor: 4400 }], ["about another payment", { intentRef: "fake_pi_of_somebody_else" }]] as const)
    it(`the provider answers "canceled" ${what}: the attempt is not over, and ending it stays owed`, async () => {
      const p = await failedAtTheBank(), real = deps.provider;
      deps = { ...deps, provider: { ...real, cancelPaymentIntent: async (req) => {
        const r = await real.getPaymentIntent(req.intent);
        return r.status === "ok" ? { ...r, value: { ...r.value, state: "canceled", ...wrong } } : r;
      } } };
      const r = await ask();
      saysNothingIsCancelled(r);
      assert.deepEqual([row(p).state, row(p).providerCancelOwed, await atProvider(p)], ["failed", true, "requires_payment_method"]);
      deps = { ...deps, provider: real };
      assert.equal((await ask()).httpStatus, 200);
      assert.equal(await atProvider(p), "canceled");
    });
});

describe("two attempts, nothing captured", () => {
  it("both are ended before anyone is told so, and neither can be captured later", async () => {
    const [first, second] = await twoAttempts();
    const r = await ask();
    assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
    assert.equal(r.body["canceled"], true);
    assert.deepEqual(r.body["paymentIds"], [first.id, second.id]);
    for (const p of [first, second]) {
      assert.equal(await atProvider(p), "canceled");
      assert.notEqual(await lateConfirm(p), "ok");
    }
    await deliver();
    assert.equal(ledger.postings.size, 0);
    assert.equal(bookingStatus(), "failed");
  });

  it("one cannot be ended: the answer says it may still go through, and what it then takes is refunded by asking again", async () => {
    const [first, second] = await twoAttempts();
    down();
    const r = await ask();
    assert.equal(r.httpStatus, 503, JSON.stringify(r.body));
    assert.equal(r.body["error"], "cancel_failed");
    assert.equal(r.body["openPayments"], 1);
    saysNothingIsCancelled(r);
    assert.equal(await atProvider(second), "canceled", "the other one is ended all the same");
    assert.notEqual(bookingStatus(), "failed");

    assert.equal(await lateConfirm(first), "ok");
    // Captured, and its event has not come yet.
    const between = await ask();
    assert.equal(between.httpStatus, 409, JSON.stringify(between.body));
    assert.equal(between.body["error"], "payment_reconciling");
    saysNothingIsCancelled(between);
    await deliver();
    const back = await ask();
    assert.equal(back.httpStatus, 202, JSON.stringify(back.body));
    await deliver();
    assert.deepEqual(refundsAtProvider(), [{ payment: first.id, amount: 4400 }]);
    assert.equal(bookingStatus(), "refunded");
    assert.equal(ledger.balance("processor_clearing", null, "USD"), 0);
    assert.equal(ledger.balance("user_payable", partyIdFor(BUDDY), "USD"), 0);
  });

  it("another attempt appears while they are being ended: not called cancelled", async () => {
    const p = await failedAtTheBank();
    const real = deps.provider;
    deps = { ...deps, provider: { ...real, cancelPaymentIntent: async (req) => {
      const r = await real.cancelPaymentIntent(req);
      store.payments.set("new", { ...row(p), id: "new", attemptNo: 2, idempotencyKey: "another", intentRef: "fake_pi_other", intentState: "requires_confirmation", state: "awaiting_payment", providerCancelOwed: false });
      return r;
    } } };
    const r = await ask();
    assert.equal(r.httpStatus, 409, JSON.stringify(r.body));
    saysNothingIsCancelled(r);
  });

  for (const heard of [true, false]) it(`one is captured while the other is being ended${heard ? "" : ", and its event is late"}: not called cancelled, and asking again refunds it once`, async () => {
    const [first, second] = await twoAttempts(), real = deps.provider;
    deps = { ...deps, provider: { ...real, cancelPaymentIntent: async (req) => {
      const r = await real.cancelPaymentIntent(req);
      if (req.intent.intentRef === first.intentRef) { assert.equal(await lateConfirm(second), "ok"); if (heard) await deliver(); }
      return r;
    } } };
    const r = await ask();
    assert.equal(r.httpStatus, 409, JSON.stringify(r.body));
    saysNothingIsCancelled(r);
    deps = { ...deps, provider: real };
    await deliver();
    assert.equal(bookingStatus(), "captured");
    assert.equal((await ask()).httpStatus, 202);
    await deliver();
    assert.deepEqual([refundsAtProvider(), bookingStatus()], [[{ payment: second.id, amount: 4400 }], "refunded"]);
  });

  it("another attempt is captured after the last one was ended, before the answer: not called cancelled", async () => {
    const p = await failedAtTheBank(), list = store.listPaymentsForBooking.bind(store);
    let lists = 0;
    deps = { ...deps, store: { ...store, listPaymentsForBooking: async (id) => {
      if (++lists === 2) store.payments.set("new", { ...row(p), id: "new", attemptNo: 2, idempotencyKey: "another", intentRef: "fake_pi_other", intentState: "succeeded", state: "succeeded", amountCapturedMinor: 4400, providerCancelOwed: false });
      return list(id);
    } } };
    const r = await ask();
    assert.deepEqual([lists, r.httpStatus, r.body["error"]], [2, 409, "payment_reconciling"], JSON.stringify(r.body));
    saysNothingIsCancelled(r);
  });

  it("asked twice at once: one answer, every intent ended, nothing booked", async () => {
    const [first, second] = await twoAttempts();
    const both = await Promise.all([ask(), ask()]);
    assert.deepEqual(both.map((r) => r.httpStatus), [200, 200], JSON.stringify(both.map((r) => r.body)));
    assert.deepEqual([await atProvider(first), await atProvider(second)], ["canceled", "canceled"]);
    await deliver();
    assert.equal(ledger.postings.size, 0);
  });
});

describe("two attempts, one or both captured", () => {
  it("the refund of one ends the other, and the booking stays refunded whatever event comes last", async () => {
    const [first, second] = await paidAndOpen();
    const r = await ask();
    assert.equal(r.httpStatus, 202, JSON.stringify(r.body));
    assert.equal(r.body["openPayments"], undefined);
    assert.equal(await atProvider(second), "canceled");
    assert.notEqual(await lateConfirm(second), "ok");
    await deliver(first);
    assert.equal(bookingStatus(), "refunded");
    await deliver();
    assert.equal(row(second).state, "canceled");
    assert.equal(bookingStatus(), "refunded", "the end of an attempt that took nothing says nothing about the booking");
    assert.equal(refundsAtProvider().length, 1);
  });

  it("the other cannot be ended and is captured late: the same request refunds that one too, once", async () => {
    const [first, second] = await paidAndOpen();
    down();
    const r = await ask();
    assert.equal(r.httpStatus, 202, JSON.stringify(r.body));
    assert.equal(r.body["openPayments"], 1);
    assert.match(String(r.body["message"]), /Refund issued.*Another payment attempt.*may still go through/s);
    await deliver();
    assert.equal(bookingStatus(), "refunded");

    assert.equal(await lateConfirm(second), "ok");
    await deliver();
    assert.equal(bookingStatus(), "captured", "money was taken again");
    const again = await ask();
    assert.equal(again.httpStatus, 202, JSON.stringify(again.body));
    assert.equal(again.body["message"], "Refund issued. It is final when the payment provider confirms it.");
    await deliver();
    assert.deepEqual(refundsAtProvider(), [{ payment: first.id, amount: 4400 }, { payment: second.id, amount: 4400 }]);
    assert.equal(bookingStatus(), "refunded");
    assert.equal(ledger.balance("processor_clearing", null, "USD"), 0);
    assert.equal(ledger.balance("user_payable", partyIdFor(BUDDY), "USD"), 0);

    const last = await ask();
    assert.equal(last.httpStatus, 200);
    assert.equal(last.body["message"], "This refund was already issued.");
    assert.equal(refundsAtProvider().length, 2);
  });

  it("both captured: one request refunds both, and the booking is not refunded while one still holds money", async () => {
    const [first, second] = await paidAndOpen();
    assert.equal(await lateConfirm(second), "ok");
    await deliver();
    const r = await ask("service_unavailable");
    assert.equal(r.httpStatus, 202, JSON.stringify(r.body));
    assert.equal((r.body["refunds"] as unknown[]).length, 2);
    await deliver(first);
    assert.equal(row(first).state, "refunded");
    assert.equal(bookingStatus(), "partial");
    await deliver();
    assert.equal(bookingStatus(), "refunded");
    assert.equal(ledger.balance("processor_clearing", null, "USD"), 0);
    assert.equal(refundsAtProvider().length, 2);
  });

  for (const lostOne of ["first", "second", "both"] as const) it(`both captured, and the provider's answer is lost for ${lostOne}: each refund is settled by its own report, and asking again sends nothing twice`, async () => {
    const [first, second] = await paidAndOpen();
    assert.equal(await lateConfirm(second), "ok");
    await deliver();
    if (lostOne !== "second") loseRefundAnswer(first);
    if (lostOne !== "first") loseRefundAnswer(second);
    const r = await ask();
    assert.ok(r.httpStatus >= 300, JSON.stringify(r.body));
    assert.doesNotMatch(String(r.body["message"]), /nothing was refunded|not charged/i);
    const keys = [...store.refunds.values()].map((x) => x.idempotencyKey);
    assert.deepEqual([keys.length, new Set(keys).size], [2, 2], "a refund of its own for each charge");
    // Only the first one's events: the other is still as unanswered as it was.
    const before = settled(second);
    await deliver(first);
    assert.deepEqual([settled(first).state, settled(first).refunds, settled(second)], ["refunded", [["succeeded", true]], before]);
    assert.notEqual(bookingStatus(), "refunded");
    await ask();
    await deliver();
    await ask();
    await deliver();
    const own = { state: "refunded", refunded: 4400, refunds: [["succeeded", true]] };
    assert.deepEqual([first, second].map((p) => { const { entries, ...rest } = settled(p); assert.equal(entries, 2, "its capture and its refund"); return rest; }), [own, own]);
    assert.deepEqual([bookingStatus(), ledger.balance("processor_clearing", null, "USD"), ledger.balance("user_payable", partyIdFor(BUDDY), "USD")], ["refunded", 0, 0]);
  });

  it("captured late and asked for twice at once: each charge is refunded once", async () => {
    const [first, second] = await paidAndOpen();
    assert.equal(await lateConfirm(second), "ok");
    await deliver();
    const sent = asked("refundPayment");
    const both = await Promise.all([ask(), ask()]);
    for (const r of both) assert.doesNotMatch(String(r.body["message"]), /nothing was refunded|not charged/i, JSON.stringify(r.body));
    await deliver();
    await ask();
    await deliver();
    assert.deepEqual([[...sent].sort(), [settled(first), settled(second)].map((x) => [x.state, x.refunded, x.entries])], [[first.intentRef, second.intentRef].sort(), [["refunded", 4400, 2], ["refunded", 4400, 2]]]);
    assert.deepEqual([bookingStatus(), ledger.balance("processor_clearing", null, "USD")], ["refunded", 0]);
  });

  it("both captured and one refund refused: the answer does not say that nothing was refunded", async () => {
    const [, second] = await paidAndOpen();
    assert.equal(await lateConfirm(second), "ok");
    await deliver();
    const real = deps.provider;
    deps = { ...deps, provider: { ...real, refundPayment: async (req) => req.intent.intentRef === second.intentRef
      ? { status: "failed", provider: "fake", reason: "refund_rejected", retriable: false, detail: "scripted" } as unknown as Awaited<ReturnType<PaymentProvider["refundPayment"]>>
      : real.refundPayment(req) } };
    const r = await ask();
    assert.equal(r.httpStatus, 422, JSON.stringify(r.body));
    assert.match(String(r.body["message"]), /One payment is being refunded\. Another could not be refunded yet/);
    assert.equal(refundsAtProvider().length, 1);
  });

  it("support decides a part: one charge, and the other attempt is left alone", async () => {
    const [first, second] = await paidAndOpen();
    const r = await ask("support_decision", 1100);
    assert.equal(r.httpStatus, 202, JSON.stringify(r.body));
    assert.deepEqual(refundsAtProvider(), [{ payment: first.id, amount: 1100 }]);
    assert.notEqual(await atProvider(second), "canceled");
  });

  // The charge is right to refund and cannot be refunded now.
  const KEPT: ReadonlyArray<readonly [string, string, (first: BookingPaymentRecord) => unknown]> = [
    ["its payout has left", "prior_payout_review", (p) => {
      const at = clock.toISOString();
      store.payouts.set("po-1", { id: "po-1", recipientPartyId: p.recipientPartyId, recipientRef: p.recipientRef, provider: "fake", period: "2026-07", idempotencyKey: "po-1", amountMinor: 3600, currency: "USD", state: "paid",
        payoutRef: "po_1", failureCode: null, bookingPaymentIds: [p.id], lastSnapshot: null, createdAt: at, updatedAt: at } as unknown as MonthlyPayoutRecord);
      store.payments.set(p.id, { ...row(p), payoutId: "po-1" });
    }],
    ["another refund of it is unanswered", "refund_in_progress", async (p) => { const real = deps.provider; loseRefundAnswer(p); await ask("support_decision", 1100); deps = { ...deps, provider: real }; }],
  ];
  for (const [why, error, keep] of KEPT) for (const reached of [true, false]) it(`the paid one cannot be refunded now, because ${why}: the open one ${reached ? "is ended" : "could not be ended, and the answer says so"}`, async () => {
    const [first, second] = await paidAndOpen();
    await keep(first);
    const sent = asked("refundPayment");
    if (!reached) down();
    const r = await ask("service_unavailable");
    assert.deepEqual([r.httpStatus, r.body["error"], r.body["openPayments"], sent], [409, error, reached ? undefined : 1, []], JSON.stringify(r.body));
    assert.equal(/Another payment attempt.*may still go through/s.test(String(r.body["message"])), !reached);
    assert.equal(row(second).providerCancelOwed, !reached);
    if (!reached) assert.equal((await ask("service_unavailable")).body["openPayments"], undefined, "asked again, it is ended");
    assert.equal(await atProvider(second), "canceled");
    assert.notEqual(await lateConfirm(second), "ok");
    await deliver(second);
    assert.deepEqual([row(second).amountCapturedMinor, row(first).amountCapturedMinor], [0, 4400]);
  });

  // Nobody wants to pay this booking once more, whatever becomes of the money that was paid (owner, 2026-12-18).
  const REFUSED: ReadonlyArray<readonly [string, string, () => unknown, (() => Promise<SliceOutcome>)?]> = [
    ["after the start", "service_already_started", () => { clock = new Date("2026-08-20T16:00:00.000Z"); }],
    ["and nobody knows when the booking starts", "contact_support", () => booking({ startsAt: null })],
    ["and support had asked under the same reason before", "refund_terms_changed", async () => {
      const real = deps.provider;
      deps = { ...deps, provider: { ...real, refundPayment: async () => paymentUnavailable("fake", "provider_unreachable", "nothing arrived (stub)", true) } };
      down();
      const first = await requestBookingRefund(deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "cancelled_before_service" });
      assert.deepEqual([first.httpStatus, first.body["openPayments"]], [503, 1], "premise: nothing went back, and the other attempt is open");
      deps = { ...deps, provider: real };
    }],
  ];
  for (const [when, error, make] of REFUSED) for (const reached of [true, false]) it(`the traveller asks ${when}: the refund is refused, and the open attempt ${reached ? "is ended" : "could not be ended, which the answer says, and the next press ends it"}`, async () => {
    const [first, second] = await paidAndOpen();
    await make();
    const before = payable(), sent = asked("refundPayment");
    if (!reached) down();
    const r = await ask();
    assert.deepEqual([r.httpStatus, r.body["error"], r.body["openPayments"]], [409, error, reached ? undefined : 1], JSON.stringify(r.body));
    assert.equal(/Another payment attempt.*may still go through/s.test(String(r.body["message"])), !reached);
    assert.doesNotMatch(String(r.body["message"]), /refund issued|being refunded/i);
    if (!reached) {
      assert.deepEqual([row(second).providerCancelOwed, await atProvider(second) === "canceled"], [true, false]);
      const again = await ask();
      assert.deepEqual([again.body["error"], again.body["openPayments"]], [error, undefined]);
    }
    assert.deepEqual([await atProvider(second), row(second).state, row(second).providerCancelOwed], ["canceled", "canceled", false]);
    assert.notEqual(await lateConfirm(second), "ok");
    await deliver();
    assert.deepEqual([sent, row(first).amountCapturedMinor, row(first).amountRefundedMinor, payable(), bookingStatus()], [[], 4400, 0, before, "captured"], "what was paid is as it was");
  });

  it("the traveller asks after the start, and the open attempt was paid a moment ago: it is counted, its money is booked, and support gives it back", async () => {
    const [first, second] = await paidAndOpen();
    clock = new Date("2026-08-20T16:00:00.000Z");
    assert.equal(await lateConfirm(second), "ok");
    const r = await ask();
    assert.deepEqual([r.httpStatus, r.body["error"], r.body["openPayments"]], [409, "service_already_started", 1], JSON.stringify(r.body));
    await deliver();
    assert.deepEqual([row(first).amountCapturedMinor, row(second).amountCapturedMinor, row(second).state, payable(), bookingStatus()], [4400, 4400, "succeeded", 7200, "captured"]);
    const which = await ask("support_decision", 4400);
    assert.deepEqual([which.httpStatus, which.body["error"], which.body["paymentIds"], refundsAtProvider()], [409, "payment_choice_required", [first.id, second.id], []]);
    const back = await requestBookingRefund(deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 4400, paymentId: second.id });
    assert.equal(back.httpStatus, 202, JSON.stringify(back.body));
    assert.deepEqual([...store.refunds.values()].map((x) => x.bookingPaymentId), [second.id]);
    await deliver();
    assert.deepEqual([refundsAtProvider().map((x) => x.amount), payable(), bookingStatus()], [[4400], 3600, "partial"]);
  });

  const MAY_NOT: ReadonlyArray<readonly [string, number, string, boolean, RefundTrigger, number?]> = [
    ["a stranger", 403, "stranger-1", false, "cancelled_before_service"], ["the Buddy, for the traveller's reason,", 403, BUDDY, false, "cancelled_before_service"],
    ["the Buddy, for support's reason,", 403, BUDDY, false, "service_unavailable"], ["support, without an amount,", 400, ADMIN, true, "support_decision"],
  ];
  for (const [who, httpStatus, actorUserId, actorIsAdmin, trigger] of MAY_NOT) it(`${who} asks: nothing is ended`, async () => {
    const [, second] = await paidAndOpen(), ends = asked("cancelPaymentIntent");
    const r = await requestBookingRefund(deps, { bookingId: BOOKING, actorUserId, actorIsAdmin, trigger });
    assert.deepEqual([r.httpStatus, ends, row(second).providerCancelOwed, await atProvider(second) === "canceled"], [httpStatus, [], false, false], JSON.stringify(r.body));
  });

  it("attempt 1 ended, attempt 2 paid: the late event of the first leaves the booking paid", async () => {
    const first = await failedAtTheBank();
    assert.equal((await checkout()).httpStatus, 201);
    assert.equal((await confirm()).httpStatus, 200);
    const second = attempts()[1]!;
    await deliver(second);
    assert.equal(bookingStatus(), "captured");
    await deliver();
    assert.equal(row(first).intentState, "canceled");
    assert.equal(bookingStatus(), "captured");
  });

  for (const [what, second] of [
    ["waits for a card", async () => "awaiting_payment"], ["is being paid", async () => { await confirm(); return "processing"; }],
    ["is still being set up", async () => { store.payments.set(attempts()[1]!.id, { ...attempts()[1]!, state: "creating", intentRef: null, intentState: null }); return "creating"; }],
  ] as const) it(`attempt 1 ended, attempt 2 ${what}: the late event of the first does not call the booking failed`, async () => {
    const first = await failedAtTheBank();
    assert.equal((await checkout()).httpStatus, 201);
    const state = await second();
    await deliver(first);
    assert.deepEqual([row(first).intentState, attempts()[1]!.state, bookingStatus()], ["canceled", state, "pending"]);
  });

  it("a failed attempt is paid after all: the booking says so", async () => {
    const p = await failedAtTheBank();
    booking({ paymentStatus: "failed" }); // the answer to its cancellation, or an older server, wrote this
    assert.equal(await lateConfirm(p), "ok");
    await deliver();
    assert.deepEqual([row(p).state, row(p).amountCapturedMinor, bookingStatus()], ["succeeded", 4400, "captured"]);
  });

  it("both captured, one lost to a dispute and the other refunded: no payment holds money, and the booking is refunded", async () => {
    const [first, second] = await paidAndOpen();
    assert.equal(await lateConfirm(second), "ok");
    await deliver();
    store.payments.set(second.id, { ...row(second), state: "reversed" }); // the payer's bank took it back: nothing of it was refunded
    assert.equal((await ask()).httpStatus, 202);
    await deliver();
    assert.deepEqual([row(first).state, row(second).state, bookingStatus()], ["refunded", "reversed", "refunded"]);
  });

  it("two servers hear the refund of one and the capture of the other at once, and the refund is written last: the booking is not called refunded", async () => {
    const [first, second] = await paidAndOpen();
    down();
    assert.equal((await ask()).body["openPayments"], 1);
    assert.equal(await lateConfirm(second), "ok");
    const set = store.setBookingPaymentStatus.bind(store);
    let held = false;
    deps = { ...deps, store: { ...store, setBookingPaymentStatus: async (id, status, expected) => {
      if (status === "refunded" && !held) { held = true; await deliver(second); assert.equal(bookingStatus(), "captured"); }
      return set(id, status, expected);
    } } };
    await deliver(first);
    assert.deepEqual([held, row(first).amountRefundedMinor, row(second).amountCapturedMinor, row(second).amountRefundedMinor, payable()], [true, 4400, 4400, 0, 3600]);
    assert.equal(bookingStatus(), "partial", "44.00 of the second is still held");
  });
});

describe("a refund that the bank turned down", () => {
  /** Paid, and the refund was taken by the provider and came back days later. */
  async function failedRefund(trigger: RefundTrigger, amountMinor?: number): Promise<[BookingPaymentRecord, RefundRecord]> {
    const p = await paidOnce();
    assert.equal((await ask(trigger, amountMinor)).httpStatus, 202);
    await deliver();
    const [r] = [...store.refunds.values()];
    fake.control.failRefund(r!.refundRef!);
    await deliver();
    assert.deepEqual([store.refunds.get(r!.id)!.state, row(p).amountRefundedMinor], ["failed", 0]);
    return [p, r!];
  }
  /** Finance decided that it is not sent again, usually because the traveller was paid by bank transfer (rab_close_failed_refund, 4393). */
  const giveUp = (r: RefundRecord, paidOutsideMinor = r.amountMinor) => store.refunds.set(r.id, { ...store.refunds.get(r.id)!, notRepeatedBy: "decision-1", givenUpMinor: r.amountMinor, paidOutsideMinor, givenUpByHandMinor: 0 });
  /** The rescue sweep takes this booking so many times. */
  const worker = (runs = 1) => reconcileRescueFinance({ rpc: async () => ({ data: runs-- > 0 ? { state: "reconcile", offerId: BOOKING, traveler: TRAVELER } : null, error: null }) } as never, deps);
  const buddyCancels = () => requestBookingRefund(deps, { bookingId: BOOKING, actorUserId: BUDDY, actorIsAdmin: false, trigger: "provider_cancelled", requestKey: "the-buddy" });
  const made = () => [...store.refunds.values()].filter((r) => r.state === "succeeded").map((r) => r.amountMinor);

  for (const outside of [4400, 0]) it(`Finance gave all of it up, and ${outside / 100}.00 was paid outside: no other request for everything sends it, whoever asks`, async () => {
    const [p, refund] = await failedRefund("safety_issue_upheld");
    giveUp(store.refunds.get(refund.id)!, outside);
    const sent = asked("refundPayment"), before = payable();
    for (const again of [() => ask(), buddyCancels, () => ask("service_unavailable"), () => ask("safety_issue_upheld")]) {
      const r = await again();
      assert.deepEqual([r.httpStatus, r.body["error"]], [409, "refund_given_up"], JSON.stringify(r.body));
    }
    await worker(2);
    await deliver();
    assert.deepEqual([sent, made(), row(p).amountRefundedMinor, payable()], [[], [], 0, before]);
  });

  it("Finance gave all of it up as paid outside, and the provider made it after all: whoever asks again is shown that refund, and nothing more is sent", async () => {
    const [p, refund] = await failedRefund("safety_issue_upheld");
    giveUp(store.refunds.get(refund.id)!);
    store.refunds.set(refund.id, { ...store.refunds.get(refund.id)!, state: "succeeded" });
    store.payments.set(p.id, { ...row(p), amountRefundedMinor: p.amountCapturedMinor, state: "refunded" });
    const sent = asked("refundPayment").length;
    for (const again of [() => ask("safety_issue_upheld"), () => repeatRefund(deps, row(p), store.refunds.get(refund.id)!)]) assert.notEqual((await again()).body["error"], "refund_given_up");
    await worker(2);
    assert.deepEqual([asked("refundPayment").length, made()], [sent, [4400]]);
  });

  it("a refund of everything was given up with nothing paid outside: support can still decide an amount, and that is all that goes back", async () => {
    const [p, refund] = await failedRefund("provider_cancelled");
    giveUp(store.refunds.get(refund.id)!, 0);
    assert.equal((await ask("support_decision", 1100)).httpStatus, 202);
    await deliver();
    await worker(2);
    for (const no of [await ask(), await repeatRefund(deps, row(p), store.refunds.get(refund.id)!)]) assert.equal(no.body["error"], "refund_given_up");
    await deliver();
    assert.deepEqual([made(), row(p).amountRefundedMinor], [[1100], 1100]);
  });

  it("two refunds of everything failed and one was given up: the other is not sent either, by itself or as a repeat", async () => {
    const [p, first] = await failedRefund("provider_cancelled");
    assert.equal((await ask("service_unavailable")).httpStatus, 202);
    await deliver();
    const second = [...store.refunds.values()][1]!, sent = asked("refundPayment");
    fake.control.failRefund(second.refundRef!);
    await deliver();
    giveUp(store.refunds.get(second.id)!, 0);
    for (const no of [await ask("provider_cancelled"), await repeatRefund(deps, row(p), store.refunds.get(first.id)!)]) assert.equal(no.body["error"], "refund_given_up", JSON.stringify(no.body));
    assert.deepEqual([sent, made()], [[], []]);
  });

  for (const [who, again] of [["the traveller", () => ask()], ["the Buddy", buddyCancels], ["the rescue worker", () => worker()]] as const) it(`Finance gave 11.00 up, which were paid outside: ${who} sends the other 33.00 back, once, and never the 11.00`, async () => {
    const [p, refund] = await failedRefund("support_decision", 1100);
    giveUp(store.refunds.get(refund.id)!);
    await again();
    assert.deepEqual(made(), [3300]);
    await deliver();
    const [same, traveller, buddy] = [await again() as SliceOutcome | undefined, await ask(), await buddyCancels()];
    await worker(2);
    const answer = (x: SliceOutcome | undefined) => x && [x.httpStatus, x.body["error"] ?? [x.body["state"], x.body["replayed"], (x.body["amount"] as { amountMinor: number }).amountMinor]];
    // Whoever asked has the receipt of the 33.00. To the others there is nothing left to send.
    const receipt = [202, ["succeeded", true, 3300]], none = [409, "refund_given_up"];
    assert.deepEqual([answer(same), answer(traveller), answer(buddy)], who === "the rescue worker" ? [undefined, none, none] : who === "the Buddy" ? [receipt, none, receipt] : [receipt, receipt, none]);
    await deliver();
    assert.deepEqual([made(), row(p).state, row(p).amountRefundedMinor, bookingStatus()], [[3300], "partially_refunded", 3300, "partial"]);
    assert.deepEqual([row(p).platformFeeRefundedMinor, payable()], [600, 900], "6.00 of the fee for the 33.00, and the Buddy keeps their part of the 11.00");
  });

  for (const [who, again] of [["the traveller asks", () => ask()], ["Finance repeats it", (p, failed) => repeatRefund(deps, row(p), store.refunds.get(failed.id)!)]] as ReadonlyArray<readonly [string, (p: BookingPaymentRecord, failed: RefundRecord) => Promise<unknown>]>) it(`a refund of everything and then one of 11.00 failed, and Finance gave the 11.00 up: ${who}, and 33.00 goes back`, async () => {
    const [p, whole] = await failedRefund("cancelled_before_service");
    assert.equal((await ask("support_decision", 1100)).httpStatus, 202);
    await deliver();
    const part = [...store.refunds.values()][1]!;
    fake.control.failRefund(part.refundRef!);
    await deliver();
    giveUp(store.refunds.get(part.id)!);
    await again(p, whole);
    await deliver();
    assert.deepEqual([made(), row(p).amountRefundedMinor], [[3300], 3300]);
    assert.deepEqual([row(p).platformFeeRefundedMinor, payable()], [800, 1100], "the refund of 44.00 had returned all of the fee, and its failure did not take that back");
  });

  for (const trigger of ["service_unavailable", "provider_cancelled"] as const) it(`nobody has decided yet (${trigger}): the rescue worker sends nothing, however often it runs, and support sends it once`, async () => {
    const [p] = await failedRefund(trigger);
    const sent = asked("refundPayment");
    await worker(3);
    assert.deepEqual([sent, store.refunds.size], [[], 1]);
    assert.equal((await ask(trigger)).httpStatus, 202);
    await deliver();
    await worker(2);
    assert.deepEqual([sent, made(), row(p).state, row(p).amountRefundedMinor], [[p.intentRef], [4400], "refunded", 4400]);
  });
});
