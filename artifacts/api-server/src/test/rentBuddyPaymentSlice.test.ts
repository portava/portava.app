/**
 * The Rent-a-Buddy payment vertical slice, end to end, against the
 * PaymentProvider CONTRACT — the deterministic fake provider and fake tax
 * provider, in a local run. No real provider is called: there are no Stripe or
 * Sumsub keys in this lane, and a test-mode Stripe adapter is not registered.
 *
 *   buddy onboards (recipient, hosted onboarding, signed recipient webhook)
 *   -> traveller is quoted: price, 10% commission from the price, tax, total
 *   -> checkout: direct charge on the buddy's account, commission as platform fee
 *   -> confirm -> SIGNED webhooks (late / twice / out of order) -> ledger
 *   -> booking.payment_status -> completion -> monthly payout plan / hold /
 *      release / execute -> payout webhook -> ledger
 *   -> refunds: cancelled before start, buddy cancelled, support decision
 * and the failure states: declined, failed after confirmation, ledger down,
 * bad signature, live-mode event, store down, quote changed, market without
 * direct charges, buddy not onboarded, no payout minimum configured.
 *
 * Every assertion is on resulting STATE: the store's rows, the booking's
 * payment_status, the ledger's postings and balances, the fake's balances.
 *
 * Run: node --import tsx/esm --test src/test/rentBuddyPaymentSlice.test.ts
 */
import { settledEvidence } from "../services/payments/bookingPayments/disputeEvidence.js";
import type { DuplicateDecision } from "../services/payments/bookingPayments/duplicateDecisions.js";
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createFakePaymentProvider, type FakePaymentProvider } from "../services/payments/FakePaymentProvider.js";
import { guardPaymentProvider, intentHandle } from "../services/payments/PaymentProvider.js";
import { enforcePaymentPolicy } from "../services/payments/providerRegistry.js";
import { createFakeTaxProvider, type TaxProvider } from "../services/payments/TaxProvider.js";
import { LEDGER_NOT_AVAILABLE, planPayoutPaidPosting } from "../services/payments/bookingPayments/ledgerPostings.ts";
import { stampAfter, type PaymentSliceDeps } from "../services/payments/bookingPayments/deps.js";
import { quoteBookingPayment, startBookingCheckout, confirmBookingPayment } from "../services/payments/bookingPayments/checkout.js";
import { processPaymentWebhook } from "../services/payments/bookingPayments/webhookProcessor.js";
import { REFUND_LEASE_MS, requestBookingRefund, settleReviewedSegment } from "../services/payments/bookingPayments/refunds.js";
import { planMonthlyPayouts, executePlannedPayouts, holdOrReleasePayout } from "../services/payments/bookingPayments/payouts.js";
import { reconcilePayout, type PayoutEvidence, type PayoutFinance } from "../services/payments/bookingPayments/payoutReconciliation.js";
import { startRecipientOnboarding } from "../services/payments/bookingPayments/recipients.js";
import { createMemoryStore, createMemoryLedger, partyIdFor, type MemoryStore, type MemoryLedger } from "./helpers/memoryBookingPayments.js";
import { paymentOutcome } from "../services/payments/bookingPayments/cancelledBookingPayment.js";
import type { BookingForPayment, BookingPaymentRecord, RefundRecord } from "../services/payments/bookingPayments/model.js";
import { STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV, createStripeConnectProvider, type StripeTransport } from "../services/payments/StripeConnectProvider.js";
import { createStripeSimulator } from "./helpers/stripeSimulator.js";
import { buildCharge, okValue } from "./helpers/paymentFixtures.js";

const LOCAL = { NODE_TEST_CONTEXT: "child-v8" } as unknown as NodeJS.ProcessEnv; // the test runner: a dev host no longer counts (N-2)
const TRAVELER = "traveler-1";
const BUDDY = "buddy-user-1";
const ADMIN = "admin-1";
const BOOKING = "booking-1";
/** The buddy's payment party (3821): what the ledger and the payment rows name instead of the profile. */
const BUDDY_PARTY = partyIdFor(BUDDY);

interface World {
  fake: FakePaymentProvider;
  tax: TaxProvider;
  store: MemoryStore;
  ledger: MemoryLedger;
  deps: PaymentSliceDeps;
  clock: { now: Date };
  enabledMarkets: string[];
  operational: boolean;
}

function world(): World {
  const fake = createFakePaymentProvider({ env: LOCAL });
  const tax = createFakeTaxProvider({ env: LOCAL });
  const store = createMemoryStore();
  const ledger = createMemoryLedger();
  const clock = { now: new Date("2026-08-10T12:00:00.000Z") };
  const w: World = { fake, tax, store, ledger, clock, enabledMarkets: ["US", "GB"], operational: true, deps: undefined as unknown as PaymentSliceDeps };
  // The SAME wrappers the registry hands a route: the guard (validation, nothing throws) and the market/tax policy.
  const provider = enforcePaymentPolicy(guardPaymentProvider(fake, () => null), { enabledMarkets: () => w.enabledMarkets, taxProvider: () => tax });
  let n = 0;
  w.deps = {
    provider,
    tax,
    store,
    ledger,
    paymentsOperational: () => ({ operational: w.operational, reason: w.operational ? "ok" : "PAYMENT_PROVIDER is none" }),
    bookingParties: async () => ({ allowed: true }),
    personVerified: async () => "verified",
    newId: () => `id-${++n}`,
    now: () => clock.now,
  };
  return w;
}

function seedBooking(w: World, over: Partial<BookingForPayment> = {}): BookingForPayment {
  const b: BookingForPayment = {
    bookingId: BOOKING, status: "confirmed", paymentStatus: "not_required",
    travelerId: TRAVELER, buddyProfileId: "bp-1", buddyUserId: BUDDY,
    serviceCountry: "US", serviceMinor: 4000, currency: "USD",
    startsAt: "2026-08-20T15:00:00.000Z", startBasis: "city_timezone", completedAt: null, disputeWindowExpiresAt: null, isTestBooking: false, paymentMode: "full_in_app",
    ...over,
  };
  w.store.bookings.set(b.bookingId, b);
  return b;
}

/** Deliver every pending signed webhook through the processor; returns the HTTP statuses. */
async function deliverAll(w: World, plan?: Parameters<FakePaymentProvider["control"]["webhooks"]["deliver"]>[0]): Promise<number[]> {
  const out: number[] = [];
  for (const d of w.fake.control.webhooks.deliver(plan)) out.push((await processPaymentWebhook(w.deps, d)).httpStatus);
  return out;
}

/** The call that sent a refund can no longer be waiting for its answer: asking again sends it again, under the same key. */
const pastLease = (w: World): void => { w.clock.now = new Date(w.clock.now.getTime() + REFUND_LEASE_MS + 1000); };

async function onboardBuddy(w: World, country = "US", currency = "USD"): Promise<string> {
  const r = await startRecipientOnboarding(w.deps, { userId: BUDDY, country, settlementCurrency: currency, returnUrl: "app://ok", refreshUrl: "app://again" });
  assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
  const ref = String(r.body["recipientRef"]);
  w.fake.control.setRecipientOnboarding(ref, "verified");
  await deliverAll(w);
  return ref;
}

async function paidBooking(w: World): Promise<string> {
  seedBooking(w);
  await onboardBuddy(w);
  const c = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
  assert.equal(c.httpStatus, 201, JSON.stringify(c.body));
  const f = await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm_card", returnUrl: null });
  assert.equal(f.httpStatus, 200, JSON.stringify(f.body));
  await deliverAll(w);
  return String(c.body["paymentId"]);
}

/** The quote body the routes return (checkout.ts quoteBody). */
interface QuoteBody {
  total: { amountMinor: number; currency: string };
  lines: Array<{ key: string; amount: { amountMinor: number; currency: string }; payable: boolean }>;
  commission: { rate: string; bps: number; ruleVersion: string };
  deposit: null;
}
/** A report / ineligible / results row of the payout operations. */
interface Row { result: string; reason: string | null; payoutId: string | null; amountMinor: number; paymentCount: number; paymentId: string }
const rows = (v: unknown): Row[] => v as Row[];

let w: World;
beforeEach(() => { w = world(); });

describe("buddy onboarding: identity first, then the provider's account", () => {
  it("a verified buddy gets an account and an onboarding link; the signed recipient webhook records it as payable", async () => {
    const ref = await onboardBuddy(w);
    const rec = w.store.recipients.get(BUDDY_PARTY);
    assert.ok(rec);
    assert.equal(rec?.recipientRef, ref);
    assert.equal(rec?.onboarding, "verified");
    assert.equal(rec?.chargesEnabled, true);
    assert.equal(rec?.payoutsEnabled, true);
  });

  it("an UNVERIFIED buddy cannot start onboarding (identity before payment-provider verification)", async () => {
    w.deps = { ...w.deps, personVerified: async () => "not_verified" };
    const r = await startRecipientOnboarding(w.deps, { userId: BUDDY, country: "US", settlementCurrency: "USD", returnUrl: "a", refreshUrl: "b" });
    assert.equal(r.httpStatus, 403);
    assert.equal(r.body["error"], "identity_verification_required");
    assert.equal(w.store.recipients.size, 0);
  });

  it("a market the platform has not enabled is refused as unsupported, and nothing is stored", async () => {
    const r = await startRecipientOnboarding(w.deps, { userId: BUDDY, country: "JP", settlementCurrency: "JPY", returnUrl: "a", refreshUrl: "b" });
    assert.equal(r.httpStatus, 409, JSON.stringify(r.body));
    assert.equal(r.body["error"], "market_not_supported");
    assert.equal(w.store.recipients.size, 0);
  });
});

describe("quote: the commission is shown before checkout", () => {
  it("10% of the PRE-TAX service price, taken from the price; tax on top; no deposit", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    const q = await quoteBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(q.httpStatus, 200, JSON.stringify(q.body));
    const quote = q.body["quote"] as QuoteBody;
    assert.deepEqual(quote.total, { amountMinor: 4400, currency: "USD" }, "4000 service + 400 fake US tax (10%, platform-remitted)");
    const line = (k: string) => quote.lines.find((l) => l.key === k)!;
    assert.equal(line("service").amount.amountMinor, 4000);
    assert.equal(line("commission_from_service").amount.amountMinor, 400);
    assert.equal(line("commission_from_service").payable, false, "the commission is not added to the traveller's total");
    assert.equal(line("buddy_receives").amount.amountMinor, 3600);
    assert.equal(quote.commission.rate, "10%");
    assert.equal(quote.deposit, null);
  });

  it("a tip carries NO commission and goes 100% to the buddy", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    const q = await quoteBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, tipMinor: 1000 });
    const quote = q.body["quote"] as QuoteBody;
    const line = (k: string) => quote.lines.find((l) => l.key === k)!;
    assert.equal(line("commission_from_service").amount.amountMinor, 400, "commission unchanged by the tip");
    assert.equal(line("buddy_receives").amount.amountMinor, 4600, "3600 + the whole 1000 tip");
    assert.equal(quote.total.amountMinor, 5400, "the fake taxes no tip: 4000 + 1000 + 400");
  });
});

describe("checkout -> confirm -> signed webhook -> ledger -> booking state", () => {
  it("the happy path books the money before the booking reads as paid", async () => {
    const paymentId = await paidBooking(w);
    const p = w.store.payments.get(paymentId);
    assert.equal(p?.state, "succeeded");
    assert.equal(p?.chargeModel, "direct", "the buddy is the seller: a direct charge on their account");
    assert.equal(p?.amountCapturedMinor, 4400);
    assert.equal(p?.platformFeeCollectedMinor, 800, "commission 400 + platform-remitted tax 400");
    assert.equal(p?.commissionBps, 1000);
    assert.equal(p?.commissionRuleVersion, "rab-commission/owner-2026-10-04/v1");
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "captured");
    // The books: the buddy is owed 3600 on their provider balance; the platform holds its 400 fee and owes 400 tax.
    assert.equal(w.ledger.balance("user_payable", BUDDY_PARTY, "USD"), -3600);
    assert.equal(w.ledger.balance("processor_clearing", null, "USD"), 4400, "the processor holds the whole charge (3821: only a processor party owns a clearing account)");
    assert.equal(w.ledger.balance("platform_revenue", null, "USD"), -400);
    assert.equal(w.ledger.balance("tax_withheld", null, "USD"), -400);
    // And the provider agrees: the buddy's balance holds exactly what the ledger says they are owed.
    assert.equal(w.fake.control.balances().recipients[w.store.recipients.get(BUDDY_PARTY)!.recipientRef]?.["USD"], 3600);
  });

  it("confirm alone never marks the booking paid — only the signed webhook does", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    const f = await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm", returnUrl: null });
    assert.equal(f.body["state"], "processing");
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "pending");
    assert.equal(w.ledger.postings.size, 0);
  });

  it("deliveries twice, late and out of order end in the SAME books (duplicates replay, stale is stale)", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm", returnUrl: null });
    const pending = w.fake.control.webhooks.pending();
    const reversed = pending.map((e) => e.index).reverse();
    const statuses = await deliverAll(w, { order: reversed, duplicates: 2 });
    assert.ok(statuses.every((s) => s === 200), JSON.stringify(statuses));
    const p = [...w.store.payments.values()][0];
    assert.equal(p?.state, "succeeded");
    assert.equal(w.ledger.balance("user_payable", BUDDY_PARTY, "USD"), -3600, "exactly one capture booked");
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "captured");
  });

  it("a delivery with a bad signature is refused 400 and changes nothing", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm", returnUrl: null });
    const [d] = w.fake.control.webhooks.deliver({ order: [w.fake.control.webhooks.pending().length - 1] });
    assert.ok(d);
    const tampered = { ...d!, rawBody: d!.rawBody.replace('"succeeded"', '"canceled"') };
    const r = await processPaymentWebhook(w.deps, tampered);
    assert.equal(r.httpStatus, 400);
    assert.equal(w.ledger.postings.size, 0);
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "pending");
  });

  it("a verified LIVE-mode event is refused (409) and booked nowhere — test mode only", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm", returnUrl: null });
    const statuses = await deliverAll(w, { livemode: true });
    assert.ok(statuses.every((s) => s === 409), JSON.stringify(statuses));
    assert.equal(w.ledger.postings.size, 0);
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "pending");
  });

  it("LEDGER DOWN: the webhook answers 503, books nothing, marks nothing processed; a redelivery after recovery applies it", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm", returnUrl: null });
    w.ledger.setAvailable(false);
    const pending = w.fake.control.webhooks.pending();
    const first = await deliverAll(w);
    assert.ok(first.includes(503), JSON.stringify(first));
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "pending", "never 'captured' on money the books do not hold");
    assert.equal([...w.store.payments.values()][0]?.state, "processing");
    w.ledger.setAvailable(true);
    for (const e of pending) assert.equal((await processPaymentWebhook(w.deps, w.fake.control.webhooks.redeliver(e.providerEventId))).httpStatus, 200);
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "captured");
    assert.equal(w.ledger.balance("user_payable", BUDDY_PARTY, "USD"), -3600);
  });

  it("a STORE failure while booking a webhook answers 503 and the redelivery completes it (no double booking)", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm", returnUrl: null });
    const pending = w.fake.control.webhooks.pending();
    const last = pending[pending.length - 1]!; // the capture
    await deliverAll(w, { order: pending.slice(0, -1).map((e) => e.index) });
    // The capture's payment write succeeds; its BOOKING write fails -> 503.
    w.store.failNext("setBookingPaymentStatus", 1);
    const first = await deliverAll(w);
    assert.deepEqual(first, [503]);
    assert.equal([...w.store.payments.values()][0]?.state, "succeeded", "the payment row was written");
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "pending", "the booking write failed");
    // The redelivery is STALE for the payment (already applied) and must still complete the booking.
    const again = await processPaymentWebhook(w.deps, w.fake.control.webhooks.redeliver(last.providerEventId));
    assert.equal(again.httpStatus, 200);
    assert.equal(again.body["outcome"], "stale");
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "captured");
    assert.equal(w.ledger.balance("user_payable", BUDDY_PARTY, "USD"), -3600, "the capture is booked once");
    assert.equal([...w.ledger.postings.values()].filter((p) => p.kind === "capture").length, 1);
  });

  it("the payment write FAILED: nothing is booked without it, and the redelivery books it once", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm", returnUrl: null });
    const pending = w.fake.control.webhooks.pending();
    w.store.failNext("commitPayment", 3); // the webhook's payment write, which books too (4393)
    await deliverAll(w);
    assert.equal(w.ledger.postings.size, 0, "a payment and its postings land together or not at all (4393)");
    for (const e of pending) await processPaymentWebhook(w.deps, w.fake.control.webhooks.redeliver(e.providerEventId));
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "captured");
    assert.equal(w.ledger.balance("user_payable", BUDDY_PARTY, "USD"), -3600, "booked once");
    assert.equal([...w.ledger.postings.values()].filter((p) => p.kind === "capture").length, 1);
  });
});

describe("handoff payment and payout timing", () => {
  it("opens a new intent only after the incoming booking has verified its meetup", async () => {
    await onboardBuddy(w);
    const checkout = () => startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    seedBooking(w, { status: "scheduled", settlementHold: true });
    assert.equal((await checkout()).httpStatus, 409);
    seedBooking(w, { status: "in_progress" });
    assert.equal((await checkout()).httpStatus, 409);
    assert.equal(w.store.payments.size, 0);
    seedBooking(w, { status: "in_progress", handoffVerified: true });
    assert.equal((await checkout()).httpStatus, 201);
    seedBooking(w, { status: "completed", settlementHold: true });
    const blocked = await confirmBookingPayment(w.deps, {
      bookingId: BOOKING,
      actorUserId: TRAVELER,
      paymentMethodRef: "fake_pm_card",
      returnUrl: null,
    });
    assert.equal(blocked.httpStatus, 409);
    assert.equal(blocked.body["error"], "segment_settlement_review");
  });
  it("preserves an outgoing capture and holds it out of the monthly payout", async () => {
    const id = await paidBooking(w);
    const payment = { ...w.store.payments.get(id)! };
    seedBooking(w, {
      status: "completed",
      settlementHold: true,
      completedAt: "2026-08-20T18:00:00Z",
      disputeWindowExpiresAt: "2026-08-23T18:00:00Z",
    });
    w.clock.now = new Date("2026-09-03T00:00:00Z");
    const result = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08");
    assert.equal(rows(result.body["ineligible"])[0]?.reason, "segment_settlement_review");
    assert.deepEqual(w.store.payments.get(id), payment);
  });
  it("holds money back for an internal hold too, which the booking itself does not show", async () => {
    const id = await paidBooking(w);
    seedBooking(w, { status: "completed", completedAt: "2026-08-20T18:00:00Z", disputeWindowExpiresAt: "2026-08-23T18:00:00Z" });
    w.clock.now = new Date("2026-09-03T00:00:00Z");
    const plan = async () => rows((await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08")).body["ineligible"])[0]?.reason;
    w.store.internalHolds.add(BOOKING);
    assert.equal(await plan(), "segment_settlement_review");
    w.store.failNext("internalHold");
    assert.equal(await plan(), "booking_unreadable", "an unreadable hold is not a free payment");
    assert.equal(w.store.payments.get(id)!.payoutId, null);
    w.store.internalHolds.clear();
    assert.equal(await plan(), undefined);
    assert.notEqual(w.store.payments.get(id)!.payoutId, null, "without the hold the same payment is planned");
  });
  it("does not tell an administrator why a payment of their own booking waits, whatever the reason is", async () => {
    const id = await paidBooking(w);
    const done = { status: "completed", completedAt: "2026-08-20T18:00:00Z", disputeWindowExpiresAt: "2026-08-23T18:00:00Z" };
    seedBooking(w, done);
    w.clock.now = new Date("2026-09-03T00:00:00Z");
    const plan = async (own: string[]) => rows((await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08", new Set(own))).body["ineligible"]).map((i) => i.reason);
    w.store.internalHolds.add(BOOKING);
    assert.deepEqual([await plan([BOOKING]), await plan(["another"]), await plan([])], [[], ["segment_settlement_review"], ["segment_settlement_review"]]);
    w.store.internalHolds.clear();
    seedBooking(w, { ...done, disputeWindowExpiresAt: "2026-09-04T00:00:00Z" });
    assert.deepEqual([await plan([BOOKING]), await plan([])], [[], ["dispute_window_open"]], "leaving out the hold alone would be the sign");
    seedBooking(w, done);
    // One that waits only after it was planned: what is said, now and when it is run again, and what is left of the plan.
    const planned = async (happen: () => unknown, own: string[]) => {
      await plan(own);
      const payoutId = w.store.payments.get(id)!.payoutId!;
      await happen();
      const execute = async () => rows((await executePlannedPayouts(w.deps, [payoutId], new Set(own))).body["results"])[0]!.result;
      const said = [await execute(), await execute()], { state, carryReason, bookingPaymentIds } = w.store.payouts.get(payoutId)!;
      w.store.internalHolds.clear();
      return [...said, state, carryReason, bookingPaymentIds, w.store.payments.get(id)!.payoutId];
    };
    const hold = () => w.store.internalHolds.add(BOOKING), left = ["skipped_carried_forward", "carried_forward", "charges_changed", [], null];
    assert.deepEqual([await planned(hold, [BOOKING]), await planned(hold, ["another"])], [["payments_changed", ...left], ["segment_settlement_review", ...left]]);
    // Named, it would tell by its absence that something else holds the booking as well.
    const paidTwice = () => { const p = w.store.payments.get(id)!; w.store.payments.set("late", { ...p, id: "late", idempotencyKey: "late", intentRef: "pi_late", attemptNo: 2, payoutId: null }); };
    const both = () => { paidTwice(); hold(); }, once = async (r: Promise<unknown>) => { const got = await r; w.store.payments.delete("late"); return got; };
    assert.deepEqual([await once(planned(paidTwice, [BOOKING])), await once(planned(both, [BOOKING])), await once(planned(paidTwice, ["another"]))],
      [["payments_changed", ...left], ["payments_changed", ...left], ["booking_paid_twice", ...left]]);
    const refunded = async () => { assert.equal((await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100 })).httpStatus, 202); await deliverAll(w); };
    assert.deepEqual(await planned(refunded, [BOOKING]), ["payments_changed", ...left], "a payment that did change reads the same in every way");
  });
});

describe("checkout refusals — every one creates nothing", () => {
  it("payments not operational -> 503, no row, no provider call", async () => {
    seedBooking(w);
    w.operational = false;
    const r = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(r.httpStatus, 503);
    assert.equal(w.store.payments.size, 0);
  });

  it("someone other than the traveller -> 403", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    const r = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: BUDDY });
    assert.equal(r.httpStatus, 403);
    assert.equal(w.store.payments.size, 0);
  });

  it("a booking that is not accepted yet (requested) -> 409 booking_not_payable", async () => {
    seedBooking(w, { status: "requested" });
    await onboardBuddy(w);
    const r = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(r.httpStatus, 409);
    assert.equal(r.body["error"], "booking_not_payable");
  });

  it("a buddy with no provider account -> 409 buddy_payments_not_ready", async () => {
    seedBooking(w);
    const r = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(r.httpStatus, 409);
    assert.equal(r.body["error"], "buddy_payments_not_ready");
    assert.equal(w.store.payments.size, 0);
  });

  it("a buddy whose onboarding is incomplete -> 409 buddy_payments_not_ready", async () => {
    seedBooking(w);
    const r0 = await startRecipientOnboarding(w.deps, { userId: BUDDY, country: "US", settlementCurrency: "USD", returnUrl: "a", refreshUrl: "b" });
    assert.equal(r0.httpStatus, 200);
    const r = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(r.httpStatus, 409);
    assert.equal(r.body["error"], "buddy_payments_not_ready");
  });

  it("either person failing identity eligibility -> that refusal, nothing created", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    w.deps = { ...w.deps, bookingParties: async () => ({ allowed: false, httpStatus: 403, code: "identity_verification_required", side: "traveler", message: "verify" }) };
    const r = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(r.httpStatus, 403);
    assert.equal(r.body["error"], "identity_verification_required");
    assert.equal(w.store.payments.size, 0);
  });

  it("a total different from the one shown -> 422 quote_changed with the new quote, nothing charged", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    const r = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, expectedTotalMinor: 4000 });
    assert.equal(r.httpStatus, 422);
    assert.equal(r.body["error"], "quote_changed");
    assert.equal(w.store.payments.size, 0);
  });

  it("requires the new agreed total before the first charge and recalculates tax", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    const deps: PaymentSliceDeps = { ...w.deps, agreedServiceMinor: async () => ({ ok: true, value: 3000 }) };
    const req = { bookingId: BOOKING, actorUserId: TRAVELER };
    for (const extra of [{}, { expectedTotalMinor: 4400 }]) {
      const stale = await startBookingCheckout(deps, { ...req, ...extra });
      assert.equal(stale.body["error"], "quote_changed");
      assert.equal(w.store.payments.size, 0);
    }
    const paid = await startBookingCheckout(deps, { ...req, expectedTotalMinor: 3300 });
    assert.equal(paid.httpStatus, 201);
    assert.deepEqual([...w.store.payments.values()].map(p => p.amount.amountMinor), [3300]);
  });

  for (const gate of ["wrong payment", "unavailable", "superseded", "cleared"] as const) {
    it(`first capture clearance: ${gate}, with no client-side confirmation before review`, async () => {
      seedBooking(w);
      await onboardBuddy(w);
      const request = { bookingId: BOOKING, actorUserId: TRAVELER };
      const checks: string[] = [];
      const deps: PaymentSliceDeps = { ...w.deps, clearFirstCapture: async (id, actor) => {
        assert.equal(actor, TRAVELER);
        checks.push(id);
        if (gate === "unavailable") return { ok: false, detail: "unavailable" };
        if (gate === "superseded") return { ok: true, value: { refused: "price_revision_superseded" } };
        return { ok: true, value: { cleared: gate === "cleared" ? id : "another-attempt" } };
      } };
      const opened = await startBookingCheckout(deps, request);
      assert.equal(opened.httpStatus, 201);
      assert.equal(opened.body["clientSecret"], null);
      const replay = await startBookingCheckout(deps, request);
      assert.equal(replay.body["paymentId"], opened.body["paymentId"]);
      assert.equal(replay.body["clientSecret"], null);
      assert.equal(checks.length, 0);
      const prior = w.fake.control.webhooks.pending().length;
      const result = await confirmBookingPayment(deps, { ...request, paymentMethodRef: "fake_pm_card", returnUrl: null });
      assert.deepEqual(checks, [opened.body["paymentId"]]);
      assert.equal(result.httpStatus, gate === "cleared" ? 200 : gate === "superseded" ? 409 : 503);
      if (gate === "superseded") assert.equal(result.body["error"], "price_revision_superseded");
      if (gate !== "cleared") {
        assert.equal(w.fake.control.webhooks.pending().length, prior);
        assert.equal(w.store.payments.get(String(opened.body["paymentId"]))?.state, "awaiting_payment");
      } else assert.ok(w.fake.control.webhooks.pending().length > prior);
    });
  }

  it("an unreadable agreement prevents fallback to the original price", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    const deps: PaymentSliceDeps = { ...w.deps, agreedServiceMinor: async () => ({ ok: false, detail: "unavailable" }) };
    const result = await startBookingCheckout(deps, { bookingId: BOOKING, actorUserId: TRAVELER, expectedTotalMinor: 4400 });
    assert.equal(result.httpStatus, 503);
    assert.equal(w.store.payments.size, 0);
  });

  it("a market WITHOUT direct charges is refused, never silently made a destination charge", async () => {
    w.enabledMarkets = ["US", "GB", "JP"];
    seedBooking(w, { serviceCountry: "JP", currency: "JPY", serviceMinor: 5000 });
    await onboardBuddy(w, "JP", "JPY");
    const r = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(r.httpStatus, 503, JSON.stringify(r.body));
    assert.equal(r.body["reason"], "charge_model_not_supported");
    assert.equal(w.store.payments.size, 0);
  });

  it("a store failure before the provider is asked -> 503 and no intent exists at the provider", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    w.store.failNext("insertPayment");
    const r = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(r.httpStatus, 503);
    assert.equal(w.fake.control.webhooks.pending().filter((e) => e.providerEventType.startsWith("payment_intent")).length, 0);
  });

  for (const state of ["failed", "canceled"] as const) {
    it(`blocks another charge when a ${state} attempt still records captured money`, async () => {
      const id = await paidBooking(w);
      const captured = w.store.payments.get(id)!;
      assert.ok(captured.amountCapturedMinor > 0);
      w.store.payments.set(id, { ...captured, state });
      const response = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
      assert.equal(response.httpStatus, 503);
      assert.equal(response.body["error"], "payment_reconciliation_pending");
      assert.equal(w.store.payments.size, 1);
    });
  }

  it("blocks another charge at confirmation when a prior capture arrives beside an open attempt", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    const request = { bookingId: BOOKING, actorUserId: TRAVELER };
    const open = await startBookingCheckout(w.deps, request);
    const original = w.store.payments.get(String(open.body["paymentId"]))!;
    w.store.payments.set(original.id, { ...original, attemptNo: 2 });
    w.store.payments.set("earlier", { ...original, id: "earlier", idempotencyKey: "earlier",
      intentRef: "earlier", state: "succeeded", amountCapturedMinor: original.amount.amountMinor });
    const before = w.fake.control.webhooks.pending().length;
    const response = await confirmBookingPayment(w.deps, { ...request, paymentMethodRef: "fake_pm_card", returnUrl: null });
    assert.equal(response.httpStatus, 503);
    assert.equal(response.body["error"], "payment_reconciliation_pending");
    assert.equal(w.fake.control.webhooks.pending().length, before);
    assert.equal(w.store.payments.get(original.id)?.state, "awaiting_payment");
  });

  it("a second checkout of a paid booking -> 409 already_paid", async () => {
    await paidBooking(w);
    const r = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(r.httpStatus, 409);
    assert.equal(r.body["error"], "already_paid");
  });

  it("re-asking checkout while a payment is open RESUMES it (same intent, same key), it does not create a second", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    const a = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    const b = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(a.body["paymentId"], b.body["paymentId"]);
    assert.equal(w.store.payments.size, 1);
  });
});

describe("failed and retried payments are explicit states", () => {
  it("a DECLINED confirmation: 402, payment failed, booking failed; a retry creates attempt 2 with a new key", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    w.fake.control.script.declineNextConfirm("card_declined");
    const f = await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm_bad", returnUrl: null });
    assert.equal(f.httpStatus, 402);
    await deliverAll(w);
    const first = [...w.store.payments.values()][0];
    assert.equal(first?.state, "failed", "a late payment_failed event does not reopen the attempt");
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "failed");
    const retry = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(retry.httpStatus, 201);
    const attempts = [...w.store.payments.values()].sort((a, b) => a.attemptNo - b.attemptNo);
    assert.equal(attempts.length, 2);
    assert.notEqual(attempts[0]?.idempotencyKey, attempts[1]?.idempotencyKey);
    assert.equal(w.ledger.postings.size, 0, "nothing was captured");
  });

  it("a payment that needs authentication and then FAILS it ends failed via the webhook", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    w.fake.control.script.requireActionOnNextConfirm();
    const f = await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm_3ds", returnUrl: null });
    assert.equal(f.httpStatus, 202);
    const p = [...w.store.payments.values()][0]!;
    assert.equal(p.state, "awaiting_payment", "waiting for the payer to authenticate");
    w.fake.control.completePayerAction(p.intentRef!, "failed");
    await deliverAll(w);
    assert.equal(w.store.payments.get(p.id)?.state, "failed");
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "failed");
    assert.equal(w.ledger.postings.size, 0);
  });
});

describe("refunds follow the owner's rules; fees come back with them", () => {
  it("traveller cancels BEFORE the service starts -> full refund including the platform fee; books net to zero", async () => {
    await paidBooking(w);
    w.clock.now = new Date("2026-08-15T00:00:00.000Z");
    const r = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
    assert.equal(r.httpStatus, 202, JSON.stringify(r.body));
    assert.equal((r.body["amount"] as { amountMinor: number }).amountMinor, 4400);
    assert.equal(r.body["platformFeeRefundedMinor"], 800, "the fee is refunded too — never promised as non-refundable");
    await deliverAll(w);
    const p = [...w.store.payments.values()][0];
    assert.equal(p?.state, "refunded");
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "refunded");
    for (const [acct, party] of [["user_payable", BUDDY_PARTY], ["processor_clearing", null], ["platform_revenue", null], ["tax_withheld", null]] as const) {
      assert.equal(w.ledger.balance(acct, party, "USD"), 0, `${acct}/${party ?? "platform"} nets to zero`);
    }
    assert.equal([...w.store.refunds.values()][0]?.state, "succeeded");
  });

  it("traveller cancels AFTER the start -> 409 service_already_started (support decides), nothing refunded", async () => {
    await paidBooking(w);
    w.clock.now = new Date("2026-08-20T16:00:00.000Z");
    const r = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
    assert.equal(r.httpStatus, 409);
    assert.equal(r.body["error"], "service_already_started");
    assert.equal(w.store.refunds.size, 0);
  });

  it("the BUDDY cancels -> full refund (provider cancelled)", async () => {
    await paidBooking(w);
    const r = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: BUDDY, actorIsAdmin: false, trigger: "provider_cancelled" });
    assert.equal(r.httpStatus, 202);
    await deliverAll(w);
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "refunded");
  });

  it("retries a rescue refund claim through the worker and reconciles one full refund", async () => {
    const {reconcileRescueFinance}=await import("../lib/rentBuddyRequestSweeper.js");
    await paidBooking(w);
    let claims = 0;
    const db = {rpc: async(name:string) => {
      assert.equal(name,"rab_claim_rescue_finance");
      return {data: ++claims<=2 ? {offerId:BOOKING,traveler:TRAVELER,state:claims===1?"reconcile":"requested"} : null,error:null};
    }} as unknown as Parameters<typeof reconcileRescueFinance>[0];
    await reconcileRescueFinance(db,w.deps);
    assert.equal(w.store.refunds.size,1);
    const [refund]=w.store.refunds.values();
    assert.equal(refund!.reason,"service_unavailable");
    assert.equal(refund!.refundPlatformFee,true);
    await deliverAll(w);
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus,"refunded");
    assert.equal(w.store.refunds.size,1);
  });

  it("only support issues service_unavailable / safety_issue_upheld refunds", async () => {
    await paidBooking(w);
    const denied = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "safety_issue_upheld" });
    assert.equal(denied.httpStatus, 403);
    const ok = await requestBookingRefund(w.deps, { bookingId: ADMIN === ADMIN ? BOOKING : BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "safety_issue_upheld" });
    assert.equal(ok.httpStatus, 202);
  });

  it("a support decision refunds a PART; the books carry exactly that part; a second identical request is the same refund", async () => {
    await paidBooking(w);
    const r = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100 });
    assert.equal(r.httpStatus, 202, JSON.stringify(r.body));
    await deliverAll(w);
    const p = [...w.store.payments.values()][0];
    assert.equal(p?.state, "partially_refunded");
    assert.equal(p?.amountRefundedMinor, 1100);
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "partial");
    assert.equal(w.ledger.balance("processor_clearing", null, "USD"), 4400 - 1100);
  });

  it("an UNCAPTURED payment is cancelled, not refunded: nothing moved and the traveller is told so", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    const r = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
    assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
    assert.equal(r.body["refunded"], false);
    assert.equal([...w.store.payments.values()][0]?.state, "canceled");
    assert.equal(w.store.refunds.size, 0);
  });

  it("keeps an uncaptured obligation open until the provider confirms cancellation", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    const original = [...w.store.payments.values()][0]!;
    const provider = {
      ...w.deps.provider,
      cancelPaymentIntent: async (req: Parameters<typeof w.deps.provider.cancelPaymentIntent>[0]) =>
        w.deps.provider.getPaymentIntent(req.intent),
    };
    const result = await requestBookingRefund({ ...w.deps, provider }, {
      bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "service_unavailable",
    });
    assert.equal(result.httpStatus, 409);
    assert.equal(result.body.error, "payment_reconciling");
    assert.equal(w.store.payments.get(original.id)?.state, original.state);
    assert.equal(w.store.refunds.size, 0);
  });

  it("a stranger cannot refund someone else's booking", async () => {
    await paidBooking(w);
    const r = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: "someone-else", actorIsAdmin: false, trigger: "cancelled_before_service" });
    assert.equal(r.httpStatus, 403);
  });
});

describe("disputes: opened, won, lost (chargeback) — explicit and booked", () => {
  it("an open dispute marks the payment disputed and keeps it out of payouts; a LOST dispute is a booked chargeback (reversed)", async () => {
    await paidBooking(w);
    const p = [...w.store.payments.values()][0]!;
    const d = w.fake.control.openDispute(p.intentRef!, "fraudulent");
    await deliverAll(w);
    assert.equal(w.store.payments.get(p.id)?.state, "disputed");
    const b = w.store.bookings.get(BOOKING)!;
    w.store.bookings.set(BOOKING, { ...b, status: "completed", completedAt: "2026-08-20T18:00:00.000Z", disputeWindowExpiresAt: "2026-08-23T18:00:00.000Z" });
    w.clock.now = new Date("2026-09-03T00:00:00.000Z");
    const plan = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08");
    assert.equal(rows(plan.body["ineligible"])[0]?.reason, "not_settled", "a disputed payment is not paid out");
    w.fake.control.resolveDispute(d.disputeRef, "lost");
    await deliverAll(w);
    assert.equal(w.store.payments.get(p.id)?.state, "reversed");
    assert.equal(w.ledger.balance("user_payable", BUDDY_PARTY, "USD"), 0, "the Buddy loses the 3600 they earned; Portava bears its 800 (owner, 2026-12-18)");
    assert.equal(w.store.payments.get(p.id)?.platformFeeRefundedMinor, 800, "and gives it back at the provider, which took all 4400 from the Buddy");
    assert.equal(w.store.payments.get(p.id)?.lossAdjustmentMinor, 0);
    assert.equal([...w.ledger.postings.values()].filter((x) => x.kind === "chargeback").length, 1);
  });

  it("a WON dispute returns the payment to succeeded and books nothing", async () => {
    await paidBooking(w);
    const p = [...w.store.payments.values()][0]!;
    const d = w.fake.control.openDispute(p.intentRef!, "fraudulent");
    await deliverAll(w);
    w.fake.control.resolveDispute(d.disputeRef, "won");
    await deliverAll(w);
    assert.equal(w.store.payments.get(p.id)?.state, "succeeded");
    assert.equal([...w.ledger.postings.values()].filter((x) => x.kind === "chargeback").length, 0);
  });
});

// ── Booking dispute order (2026-12-16): each dispute's closed outcome survives any delivery order ──
//
// The delivery receipt stops a repeat of ONE processed event id. An older
// dispute event carries its own id, so it is not a repeat: before this fix the
// LAST dispute event to arrive set the payment's state, and a closure delivered
// before its opening ended `disputed`. Every dispute's accepted facts are now
// held on the payment row (4344), keyed by the provider's dispute reference and
// ordered by the payment fold's rule for that one dispute: time, then open
// before closed. Disputes are never ordered against each other. A report that
// contradicts a closed dispute is held for a person, never applied.
describe("dispute events in any order: each dispute's closed outcome stands", () => {
  type Delivery = ReturnType<FakePaymentProvider["control"]["webhooks"]["deliver"]>[number];
  const closedState = { won: "succeeded", lost: "reversed" } as const;
  const chargebacks = () => [...w.ledger.postings.values()].filter((x) => x.kind === "chargeback");
  const run = (d: Delivery) => processPaymentWebhook(w.deps, d);
  const stateOf = (paymentId: string) => w.store.payments.get(paymentId)?.state;
  async function evidenceOf(paymentId: string, ref: string) {
    const r = await w.store.readDisputeEvidence(paymentId);
    assert.ok(r.ok, "evidence readable");
    return r.value[ref];
  }
  /** A paid booking whose one dispute was opened and closed at the provider; neither event delivered yet. */
  async function closedDispute(outcome: "won" | "lost") {
    const paymentId = await paidBooking(w);
    const p = w.store.payments.get(paymentId)!;
    const d = w.fake.control.openDispute(p.intentRef!, "fraudulent");
    w.fake.control.resolveDispute(d.disputeRef, outcome);
    const [opening, closure] = w.fake.control.webhooks.deliver();
    assert.ok(opening && closure && /dispute\.created/.test(opening.rawBody) && /dispute\.closed/.test(closure.rawBody), "premise: the opening, then the closure");
    return { paymentId, ref: d.disputeRef, opening, closure };
  }
  /** `d` signed again under a NEW event id with its dispute facts changed: a resend carrying stale or conflicting facts. */
  function resent(d: Delivery, id: string, change: (x: Record<string, unknown>) => Record<string, unknown> = (x) => x): Delivery {
    const env = JSON.parse(d.rawBody) as { id: string; data: { kind: string; dispute: Record<string, unknown> } };
    return w.fake.control.webhooks.signRawBody(JSON.stringify({ ...env, id, data: { ...env.data, dispute: change(env.data.dispute) } }), d.endpoint);
  }
  const updatedAtOf = (d: Delivery) => (JSON.parse(d.rawBody) as { data: { dispute: { updatedAt: string } } }).data.dispute.updatedAt;
  const later = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

  for (const mismatch of ["account", "snapshot", "both", "endpoint", "mode"] as const) {
    it(`a dispute with a different ${mismatch} leaves the charge intact and its corrected delivery can still settle`, async () => {
      const { paymentId, ref, closure } = await closedDispute("lost");
      const event = JSON.parse(closure.rawBody);
      if (mismatch === "account" || mismatch === "both") event.account = "acct_elsewhere";
      if (mismatch === "snapshot" || mismatch === "both") event.data.dispute.recipientRef = "acct_elsewhere";
      if (mismatch === "mode") event.data.dispute.livemode = true;
      const wrong = w.fake.control.webhooks.signRawBody(JSON.stringify(event), mismatch === "endpoint" ? "platform" : closure.endpoint);
      const response = await run(wrong);
      assert.deepEqual([response.httpStatus, response.body["detail"]], [503, "dispute payment binding differs"]);
      assert.deepEqual([stateOf(paymentId), await evidenceOf(paymentId, ref), chargebacks().length], ["succeeded", undefined, 0]);
      assert.equal((await run(closure)).httpStatus, 200);
      assert.equal((await run(closure)).body["outcome"], "duplicate");
      assert.deepEqual([stateOf(paymentId), chargebacks().length], ["reversed", 1]);
    });
  }

  for (const outcome of ["won", "lost"] as const) {
    it(`${outcome}: either order, every event twice, ends ${closedState[outcome]} with ${outcome === "lost" ? "one chargeback" : "no chargeback"}`, async () => {
      for (const order of [[0, 1], [1, 0]]) {
        w = world();
        const paymentId = await paidBooking(w);
        const p = w.store.payments.get(paymentId)!;
        const d = w.fake.control.openDispute(p.intentRef!, "fraudulent");
        w.fake.control.resolveDispute(d.disputeRef, outcome);
        const statuses = await deliverAll(w, { order, duplicates: 1 });
        assert.deepEqual(statuses, [200, 200, 200, 200], `order ${order.join(",")}`);
        assert.equal(stateOf(paymentId), closedState[outcome], `order ${order.join(",")}`);
        assert.equal(chargebacks().length, outcome === "lost" ? 1 : 0, `order ${order.join(",")}`);
        if (outcome === "lost") assert.equal(chargebacks()[0]!.key, `rabpay:${paymentId}:dispute:${d.disputeRef}:lost`);
      }
    });

    it(`${outcome}: the older opening resent under a NEW event id after the closure is stale`, async () => {
      const { paymentId, opening, closure } = await closedDispute(outcome);
      assert.equal((await run(closure)).httpStatus, 200);
      const r = await run(resent(opening, "evt_resent_opening"));
      assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
      assert.equal(r.body["outcome"], "stale");
      assert.equal(stateOf(paymentId), closedState[outcome]);
      assert.equal(chargebacks().length, outcome === "lost" ? 1 : 0);
    });

    it(`${outcome}: at the same instant a closure outranks an opening, whichever arrives first`, async () => {
      for (const closureFirst of [false, true]) {
        w = world();
        const { paymentId, opening, closure } = await closedDispute(outcome);
        const sameTime = resent(closure, "evt_same_instant_closure", (x) => ({ ...x, updatedAt: updatedAtOf(opening) }));
        for (const d of closureFirst ? [sameTime, opening] : [opening, sameTime]) assert.equal((await run(d)).httpStatus, 200);
        assert.equal(stateOf(paymentId), closedState[outcome], `closure first: ${closureFirst}`);
        assert.equal(chargebacks().length, outcome === "lost" ? 1 : 0);
      }
    });

    it(`${outcome}: an opening reported AFTER the closure contradicts it, so it is held for reconciliation and changes nothing booked — in either order`, async () => {
      for (const reopenedFirst of [false, true]) {
        w = world();
        const { paymentId, ref, opening, closure } = await closedDispute(outcome);
        const reopened = resent(opening, "evt_reopened", (x) => ({ ...x, updatedAt: later(updatedAtOf(closure), 60_000) }));
        for (const d of reopenedFirst ? [reopened, closure] : [closure, reopened]) assert.equal((await run(d)).httpStatus, 200, "recorded, so the provider stops retrying");
        const e = await evidenceOf(paymentId, ref);
        assert.equal(e?.accepted?.state, outcome, `the closure is accepted (reopened first: ${reopenedFirst})`);
        assert.equal(e?.reconcile?.reason, "reopened_after_close");
        assert.equal(e?.reconcile?.state, "needs_response");
        assert.equal(stateOf(paymentId), outcome === "lost" ? "reversed" : "disputed", "a held contradiction keeps the payment out of payouts; a loss stays reversed");
        assert.equal(chargebacks().length, outcome === "lost" ? 1 : 0);
      }
    });
  }

  it("the same dispute reported with the OTHER outcome needs reconciliation: nothing flips and nothing is booked twice", async () => {
    for (const first of ["won", "lost"] as const) {
      w = world();
      const { paymentId, ref, closure } = await closedDispute(first);
      assert.equal((await run(closure)).httpStatus, 200);
      const other = first === "won" ? "lost" : "won";
      const flipped = resent(closure, "evt_flipped", (x) => ({ ...x, state: other }));
      assert.equal((await run(flipped)).httpStatus, 200);
      assert.equal((await run(resent(closure, "evt_flipped_again", (x) => ({ ...x, state: other })))).body["outcome"], "stale", "the same contradiction again is already held");
      const e = await evidenceOf(paymentId, ref);
      assert.equal(e?.accepted?.state, first);
      assert.equal(e?.reconcile?.reason, "outcome_changed");
      assert.equal(e?.reconcile?.state, other);
      assert.equal(stateOf(paymentId), first === "lost" ? "reversed" : "disputed");
      assert.equal(chargebacks().length, first === "lost" ? 1 : 0, "no chargeback is posted or withdrawn on a contradiction");
    }
  });

  it("insufficient evidence — another currency, more than the charge — is held for reconciliation and books nothing", async () => {
    for (const change of [(x: Record<string, unknown>) => ({ ...x, amount: { amountMinor: 4400, currency: "EUR" } }), (x: Record<string, unknown>) => ({ ...x, amount: { amountMinor: 4401, currency: "USD" } })]) {
      w = world();
      const { paymentId, ref, closure } = await closedDispute("lost");
      assert.equal((await run(resent(closure, "evt_odd_loss", change))).httpStatus, 200);
      const e = await evidenceOf(paymentId, ref);
      assert.equal(e?.accepted, null, "nothing was accepted");
      assert.ok(e?.reconcile?.reason === "currency_differs" || e?.reconcile?.reason === "exceeds_charge");
      assert.equal(stateOf(paymentId), "disputed");
      assert.equal(chargebacks().length, 0);
    }
  });

  it("a second dispute is ordered on its own: an older first dispute still counts after every newer event of the second", async () => {
    const paymentId = await paidBooking(w);
    const p = w.store.payments.get(paymentId)!;
    const d1 = w.fake.control.openDispute(p.intentRef!, "fraudulent");
    const d2 = w.fake.control.openDispute(p.intentRef!, "duplicate");
    w.fake.control.resolveDispute(d2.disputeRef, "won");
    const [o1, o2, c2] = w.fake.control.webhooks.deliver();
    for (const d of [c2!, o2!, o1!]) assert.equal((await run(d)).httpStatus, 200);
    assert.equal(stateOf(paymentId), "disputed", "the first dispute is still open although every event of the second is newer");
    w.fake.control.resolveDispute(d1.disputeRef, "lost");
    assert.deepEqual(await deliverAll(w), [200]);
    assert.equal(stateOf(paymentId), "reversed");
    assert.deepEqual(chargebacks().map((x) => x.key), [`rabpay:${paymentId}:dispute:${d1.disputeRef}:lost`], "only the lost dispute is booked");
  });

  it("two losses that together exceed the charge: the second is held for reconciliation, not booked", async () => {
    const paymentId = await paidBooking(w);
    const p = w.store.payments.get(paymentId)!;
    const d1 = w.fake.control.openDispute(p.intentRef!, "fraudulent");
    const d2 = w.fake.control.openDispute(p.intentRef!, "duplicate");
    w.fake.control.resolveDispute(d1.disputeRef, "lost");
    w.fake.control.resolveDispute(d2.disputeRef, "lost");
    assert.deepEqual(await deliverAll(w), [200, 200, 200, 200]);
    assert.equal(chargebacks().length, 1);
    assert.equal((await evidenceOf(paymentId, d2.disputeRef))?.reconcile?.reason, "exceeds_charge");
    assert.equal(stateOf(paymentId), "reversed");
  });

  for (const outcome of ["won", "lost"] as const) {
    it(`${outcome}: concurrent deliveries that both read before either writes end ${closedState[outcome]}, whichever write lands first`, async () => {
      for (const firstWriter of ["closure", "opening"] as const) {
        w = world();
        const { paymentId, opening, closure } = await closedDispute(outcome);
        const realRead = w.store.readDisputeEvidence;
        const realWrite = w.store.commitPayment;
        let reads = 0;
        let bothRead: () => void = () => {};
        const ready = new Promise<void>((res) => { bothRead = res; });
        let firstLanded: () => void = () => {};
        const landed = new Promise<void>((res) => { firstLanded = res; });
        w.store.readDisputeEvidence = async (id) => { const r = await realRead(id); if (++reads === 2) bothRead(); return r; };
        w.store.commitPayment = async (id, held, patch, postings) => {
          await ready;
          const isClosure = Object.values(patch.disputes ?? {}).some((e) => e.accepted?.state === "won" || e.accepted?.state === "lost");
          const mine = isClosure ? "closure" : "opening";
          if (mine !== firstWriter) await landed;
          const r = await realWrite(id, held, patch, postings);
          if (mine === firstWriter) firstLanded();
          return r;
        };
        const results = await Promise.all([run(opening), run(closure)]);
        w.store.readDisputeEvidence = realRead;
        w.store.commitPayment = realWrite;
        assert.deepEqual(results.map((r) => r.httpStatus), [200, 200], JSON.stringify(results.map((r) => r.body)));
        assert.ok(reads >= 3, "premise: the delivery whose write was refused read again");
        assert.equal(stateOf(paymentId), closedState[outcome], `first writer: ${firstWriter}`);
        assert.equal(chargebacks().length, outcome === "lost" ? 1 : 0);
      }
    });
  }

  it("a won dispute after a FULL refund leaves the payment refunded, in either order: no credit and no payout eligibility come back", async () => {
    for (const order of [[0, 1], [1, 0]]) {
      w = world();
      await paidBooking(w);
      w.clock.now = new Date("2026-08-15T00:00:00.000Z");
      const r = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
      assert.equal(r.httpStatus, 202, JSON.stringify(r.body));
      await deliverAll(w);
      const p = [...w.store.payments.values()][0]!;
      assert.equal(p.state, "refunded");
      const books = canonicalBooks();
      const d = w.fake.control.openDispute(p.intentRef!, "fraudulent");
      w.fake.control.resolveDispute(d.disputeRef, "won");
      assert.deepEqual(await deliverAll(w, { order }), [200, 200]);
      assert.equal(w.store.payments.get(p.id)?.state, "refunded", `not partially_refunded, which a payout would take again (order ${order.join(",")})`);
      assert.equal(canonicalBooks(), books, "a won dispute books nothing");
      assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "refunded");
    }
  });

  it("a won dispute after a PARTIAL refund leaves exactly the refunded part refunded, in either order", async () => {
    for (const order of [[0, 1], [1, 0]]) {
      w = world();
      await paidBooking(w);
      const r = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100 });
      assert.equal(r.httpStatus, 202, JSON.stringify(r.body));
      await deliverAll(w);
      const p = [...w.store.payments.values()][0]!;
      const books = canonicalBooks();
      const d = w.fake.control.openDispute(p.intentRef!, "fraudulent");
      w.fake.control.resolveDispute(d.disputeRef, "won");
      assert.deepEqual(await deliverAll(w, { order }), [200, 200]);
      const after = w.store.payments.get(p.id)!;
      assert.equal(after.state, "partially_refunded", `order ${order.join(",")}`);
      assert.equal(after.amountRefundedMinor, 1100);
      assert.equal(canonicalBooks(), books);
    }
  });

  it("a loss changes the state and Portava's returned fee, and nothing else: amounts, tax, commission, tip, payout link and booking history stay", async () => {
    const { paymentId, closure, opening } = await closedDispute("lost");
    const before = w.store.payments.get(paymentId)!;
    const bookingWrites = w.store.bookingStatusWrites.length;
    for (const d of [closure, opening]) assert.equal((await run(d)).httpStatus, 200);
    const after = w.store.payments.get(paymentId)!;
    const rest = (p: object) => Object.fromEntries(Object.entries(p).filter(([k]) => !["state", "updatedAt", "platformFeeRefundedMinor", "lossAdjustmentMinor", "lastSnapshot"].includes(k)));
    assert.deepEqual([after.platformFeeRefundedMinor, after.lossAdjustmentMinor], [800, 0]);
    assert.equal(after.state, "reversed");
    assert.ok(Date.parse(after.updatedAt) > Date.parse(before.updatedAt));
    assert.deepEqual(rest(after), rest(before));
    assert.equal(w.store.bookingStatusWrites.length, bookingWrites, "a dispute writes no booking status");
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "captured");
  });

  for (const outcome of ["won", "lost"] as const) it(`${outcome}, and its opening was heard before the capture: the booking says that it was paid`, async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm", returnUrl: null });
    const capture = w.fake.control.webhooks.deliver(), [p] = [...w.store.payments.values()];
    const { disputeRef } = w.fake.control.openDispute(p!.intentRef!, "fraudulent");
    for (const d of [...w.fake.control.webhooks.deliver(), ...capture]) assert.equal((await run(d)).httpStatus, 200);
    const said = () => [stateOf(p!.id), w.store.payments.get(p!.id)?.amountCapturedMinor, w.store.bookings.get(BOOKING)?.paymentStatus, w.ledger.balance("user_payable", BUDDY_PARTY, "USD")];
    assert.deepEqual(said(), ["disputed", 4400, "captured", -3600]);
    w.fake.control.resolveDispute(disputeRef, outcome);
    assert.ok((await deliverAll(w)).every((x) => x === 200));
    assert.deepEqual(said(), [closedState[outcome], 4400, "captured", outcome === "lost" ? 0 : -3600]);
  });

  it("the evidence cannot be read: nothing is written or booked, and the provider's retry applies it", async () => {
    const { paymentId, closure } = await closedDispute("lost");
    w.store.failNext("readDisputeEvidence");
    assert.equal((await run(closure)).httpStatus, 503);
    assert.equal(stateOf(paymentId), "succeeded");
    assert.equal(chargebacks().length, 0);
    assert.equal((await run(closure)).httpStatus, 200);
    assert.equal(stateOf(paymentId), "reversed");
  });

  it("the evidence write fails: nothing is booked, and the provider's retry applies it", async () => {
    const { paymentId, closure } = await closedDispute("lost");
    w.store.failNext("commitPayment");
    assert.equal((await run(closure)).httpStatus, 503);
    assert.equal(stateOf(paymentId), "succeeded");
    assert.equal(chargebacks().length, 0);
    assert.equal((await run(closure)).httpStatus, 200);
    assert.equal(stateOf(paymentId), "reversed");
    assert.equal(chargebacks().length, 1);
  });

  it("the chargeback cannot be posted: the loss is not recorded without it, the open dispute still holds the amount, and the provider's retry applies both", async () => {
    const { paymentId, opening, closure } = await closedDispute("lost");
    assert.equal((await run(opening)).httpStatus, 200);
    w.ledger.setAvailable(false);
    assert.equal((await run(closure)).httpStatus, 503, "not acknowledged while the chargeback is owed");
    assert.equal(stateOf(paymentId), "disputed", "the amount stays held");
    assert.equal(chargebacks().length, 0);
    w.ledger.setAvailable(true);
    assert.equal((await run(w.fake.control.webhooks.redeliver(JSON.parse(closure.rawBody).id))).httpStatus, 200);
    assert.equal(stateOf(paymentId), "reversed");
    assert.equal(chargebacks().length, 1);
  });

  it("a loss an older worker recorded without its chargeback: ANY later delivery of that dispute posts it, once", async () => {
    const { paymentId, opening, closure } = await closedDispute("lost");
    const { disputeRef, amount, updatedAt } = JSON.parse(closure.rawBody).data.dispute;
    w.store.disputeEvidence.set(paymentId, { [disputeRef]: { accepted: { state: "lost", ...amount, updatedAt }, reconcile: null } });
    w.store.payments.set(paymentId, { ...w.store.payments.get(paymentId)!, state: "reversed" });
    const late = await run(opening);
    assert.equal(late.httpStatus, 200);
    assert.equal(late.body["outcome"], "stale", "the older opening changes nothing…");
    assert.equal(chargebacks().length, 1, "…but it re-asserts the chargeback the loss owes");
    assert.equal((await run(closure)).httpStatus, 200);
    assert.equal(chargebacks().length, 1);
    assert.equal(w.ledger.replays(), 1, "the closure replayed the same posting");
    assert.equal(w.ledger.balance("user_payable", BUDDY_PARTY, "USD"), 0, "and the share that worker did not know of is booked too");
  });

  it("the receipt cannot be marked after the posting: the redelivery converges without a second chargeback", async () => {
    const { paymentId, closure } = await closedDispute("lost");
    w.store.failNext("markWebhookEventProcessed");
    assert.equal((await run(closure)).httpStatus, 503);
    assert.equal(chargebacks().length, 1);
    const again = await run(w.fake.control.webhooks.redeliver(JSON.parse(closure.rawBody).id));
    assert.equal(again.httpStatus, 200);
    assert.equal(stateOf(paymentId), "reversed");
    assert.equal(chargebacks().length, 1);
    assert.equal(w.ledger.replays(), 1);
  });

  it("a writer that ignores the evidence (an older worker) cannot move a lost or open dispute's payment back", async () => {
    const lost = await closedDispute("lost");
    assert.equal((await run(lost.closure)).httpStatus, 200);
    assert.equal((await w.store.updatePayment(lost.paymentId, { state: "disputed" })).ok, false, "a stale opening's blind write is refused");
    assert.equal((await w.store.updatePayment(lost.paymentId, { state: "succeeded" })).ok, false);
    assert.equal(stateOf(lost.paymentId), "reversed");
    w = world();
    const open = await closedDispute("won");
    assert.equal((await run(open.opening)).httpStatus, 200);
    assert.equal((await w.store.updatePayment(open.paymentId, { state: "succeeded" })).ok, false, "an open dispute keeps the payment disputed");
    assert.equal(stateOf(open.paymentId), "disputed");
  });

  it("a writer that ignores the evidence decides no dispute at all, and every other write still lands (4344's fence)", async () => {
    const won = await closedDispute("won");
    const blind = (state: "succeeded" | "disputed" | "reversed" | "partially_refunded") => w.store.updatePayment(won.paymentId, { state, updatedAt: w.deps.now().toISOString() });
    for (const state of ["succeeded", "disputed", "reversed", "partially_refunded"] as const) assert.equal((await blind(state)).ok, false, `before any evidence: ${state}`);
    assert.equal((await run(won.closure)).httpStatus, 200);
    for (const state of ["succeeded", "disputed", "reversed", "partially_refunded"] as const) assert.equal((await blind(state)).ok, false, `after a win: ${state}`);
    assert.equal(stateOf(won.paymentId), "succeeded");
    const held = w.store.payments.get(won.paymentId)!;
    assert.equal((await w.store.updatePayment(won.paymentId, { payoutId: null, updatedAt: w.deps.now().toISOString() })).ok, true, "a payout names no state");
    assert.equal((await w.store.updatePaymentIfUnchanged(won.paymentId, w.store.payments.get(won.paymentId)!, { state: held.state, lastSnapshot: null })).ok, true, "an intent event writes its snapshot too");
    assert.equal((await run(won.opening)).body["outcome"], "stale");
  });

  it("a payment reversed before 4344 (no evidence yet) is never un-reversed by another dispute, open or won", async () => {
    const { paymentId, opening, closure } = await closedDispute("won");
    const p = w.store.payments.get(paymentId)!;
    w.store.payments.set(paymentId, { ...p, state: "reversed" }); // a loss the old worker booked; the replay has not seeded it yet
    assert.equal((await run(opening)).httpStatus, 200);
    assert.equal(stateOf(paymentId), "reversed", "an open dispute does not turn a booked reversal back into `disputed`");
    assert.equal((await run(closure)).httpStatus, 200);
    assert.equal(stateOf(paymentId), "reversed");
  });

  /** Every posting and balance, as one comparable text. */
  function canonicalBooks(): string {
    return JSON.stringify([...w.ledger.postings.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
  }
});

describe("payout eligibility is current and bound to the recorded provider", () => {
  async function finalisedPayment() {
    const paymentId = await paidBooking(w);
    seedBooking(w, { status: "completed", completedAt: "2026-08-20T16:00:00.000Z", disputeWindowExpiresAt: "2026-08-21T16:00:00.000Z" });
    w.clock.now = new Date("2026-09-01T12:00:00.000Z");
    return paymentId;
  }

  /** One more completed booking of the same people. A booking is paid once, so each further charge of a Buddy needs its own. */
  function anotherBooking(bookingId: string): string {
    w.store.bookings.set(bookingId, { ...w.store.bookings.get(BOOKING)!, bookingId });
    return bookingId;
  }

  async function plannedPayout() {
    await finalisedPayment();
    const plan = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08");
    assert.equal(rows(plan.body["report"])[0].result, "planned");
    return String(rows(plan.body["report"])[0].payoutId);
  }

  /**
   * 4394's settlement, reduced to what the server has to get right around it: it writes what the reading says, once. The
   * rules it refuses by are proved against the real function in rabSinglePayoutPath.db.test.ts.
   */
  function financeDesk() {
    const seen: PayoutEvidence[] = [];
    const finance: PayoutFinance = {
      recorded: async () => ({ ok: true, value: [...w.store.payouts.values()] }),
      settle: async ({ operatorUserId, payout, reason, evidence, snapshot }) => {
        if (operatorUserId !== ADMIN) return { ok: true, value: { refused: "not_an_administrator" } };
        seen.push(evidence);
        const held = w.store.payouts.get(payout.id)!, now = w.deps.now();
        const outcome = evidence.matches[0]?.state ?? "not_sent", reference = evidence.matches[0]?.ref ?? null, state = (outcome === "not_sent" ? "canceled" : outcome) as typeof held.state;
        if (held.state === state) return { ok: true, value: { outcome, state, replayed: true } };
        if (now.getTime() - Date.parse(held.updatedAt) < 23 * 3_600_000) return { ok: true, value: { refused: "too_early" } };
        w.store.payouts.set(held.id, { ...held, state, payoutRef: reference, failureCode: outcome === "not_sent" ? "not_sent" : null, lastSnapshot: snapshot, updatedAt: now.toISOString(),
          resolution: { outcome, reference, reason, actor: operatorUserId, at: now.toISOString(), reconciliation: "decision-1" } } as typeof held);
        return { ok: true, value: { outcome, state, reconciliationId: "decision-1", replayed: false } };
      },
    };
    return { finance, seen };
  }

  for (const outcome of ["paid", "failed", "not_sent"] as const) {
    it(`reconcile-payout ${outcome} is read from the provider, records the operator and settles once`, async () => {
      const payoutId = await plannedPayout();
      let made = "";
      if (outcome === "failed") w.fake.control.script.failNextPayout("after_instruction");
      answering(async (real) => {
        if (outcome !== "not_sent") { const r = await real(); if (r.status === "ok") made = r.value.payoutRef; }
        return noAnswer("provider_unreachable");
      });
      await runOnce(payoutId);
      if (made) { w.fake.control.advancePayout(made); w.fake.control.advancePayout(made); }
      const { finance, seen } = financeDesk();
      const resolve = (over: object = {}) => reconcilePayout(w.deps, finance, { payoutId, operatorUserId: ADMIN, reason: "Provider settlement statement", ...over });
      assert.equal((await resolve()).body["error"], "too_early");
      hoursPass(24);
      assert.equal((await resolve({ reason: "" })).httpStatus, 400);
      assert.equal((await resolve({ operatorUserId: TRAVELER })).httpStatus, 403);
      const first = await resolve();
      assert.deepEqual([first.httpStatus, first.body["outcome"], first.body["payoutRef"], first.body["replayed"]], [200, outcome, made || null, false], JSON.stringify(first));
      const p = w.store.payouts.get(payoutId)!;
      assert.deepEqual([p.resolution?.actor, p.resolution?.outcome, p.resolution?.reference], [ADMIN, outcome, made || null]);
      assert.deepEqual([seen.at(-1)!.payoutId, seen.at(-1)!.account, seen.at(-1)!.matches.length, seen.at(-1)!.complete], [payoutId, p.recipientRef, made ? 1 : 0, true]);
      hoursPass(1);
      assert.equal((await resolve()).body["replayed"], true);
      assert.deepEqual(w.store.payouts.get(payoutId), p);
      const settled = () => [[...w.store.payments.values()][0]!.payoutId, [...w.ledger.postings.values()].filter((x) => x.kind === "payout").length];
      const expected = outcome === "paid" ? [payoutId, 1] : [null, 0];
      assert.deepEqual(settled(), expected);
      await deliverAll(w); // the provider's own reports, after Finance: nothing is booked or released twice
      assert.deepEqual([settled(), w.store.payouts.get(payoutId)!.state], [expected, p.state]);
    });
  }

  it("reconcile-payout finishes a release that was interrupted, and changes no decision", async () => {
    const payoutId = await plannedPayout();
    answering(async () => noAnswer("provider_unreachable"));
    await runOnce(payoutId);
    hoursPass(24);
    const { finance } = financeDesk();
    const resolve = () => reconcilePayout(w.deps, finance, { payoutId, operatorUserId: ADMIN, reason: "Provider settlement statement" });
    w.store.failNext("releasePayoutPayments");
    const first = await resolve();
    assert.deepEqual([first.httpStatus, first.body["error"], first.body["outcome"], charge().payoutId], [503, "recorded_not_booked", "not_sent", payoutId]);
    const decided = structuredClone(w.store.payouts.get(payoutId));
    assert.deepEqual([(await resolve()).httpStatus, charge().payoutId, w.store.payouts.get(payoutId)], [200, null, decided]);
    assert.equal(w.ledger.postings.size, 1, "only the capture is booked");
  });

  it("while payouts are not enabled the worker says so, marks nothing and sends nothing", async () => {
    const payoutId = await plannedPayout(), before = structuredClone(w.store.payouts.get(payoutId));
    const { store, provider } = w.deps;
    let requests = 0;
    w.deps = { ...w.deps, provider: { ...provider, requestPayout: async (r) => { requests++; return provider.requestPayout(r); } },
      store: { ...store, transitionPayout: async () => ({ ok: false, conflict: false, detail: "payouts_not_enabled" }) } };
    assert.deepEqual([await runOnce(payoutId), requests, w.store.payouts.get(payoutId)], [{ payoutId, result: "payouts_not_enabled" }, 0, before]);
  });

  it("a held payout that may have been sent is not released: it waits for Finance", async () => {
    const payoutId = await plannedPayout();
    assert.equal((await holdOrReleasePayout(w.deps, { payoutId, action: "hold", reason: "independent review", actorUserId: ADMIN })).httpStatus, 200);
    const held = { ...w.store.payouts.get(payoutId)!, failureCode: "no_answer_recorded" }; // as 4394 marks every payout held before it
    w.store.payouts.set(payoutId, held);
    const release = await holdOrReleasePayout(w.deps, { payoutId, action: "release", reason: "review finished", actorUserId: ADMIN });
    assert.deepEqual([release.httpStatus, release.body["error"], w.store.payouts.get(payoutId)], [409, "payout_outcome_unknown", held]);
  });

  it("a dispute on one of two planned charges leaves the other payable", async () => {
    const first = await finalisedPayment();
    const p = w.store.payments.get(first)!;
    w.store.payments.set("second", { ...p, id: "second", bookingId: anotherBooking("booking-2") });
    const plan = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08");
    const id = String(rows(plan.body["report"])[0]!.payoutId);
    assert.equal(w.store.payouts.get(id)?.amountMinor, 7200);
    w.fake.control.openDispute(p.intentRef!, "fraudulent");
    await deliverAll(w);
    await executePlannedPayouts(w.deps, [id]);
    assert.deepEqual([w.store.payouts.get(id)?.state, w.store.payouts.get(id)?.amountMinor], ["requested", 3600]);
  });

  it("a partial dispute after planning holds only the disputed amount", async () => {
    const id = await plannedPayout();
    const [p] = [...w.store.payments.values()];
    w.store.payments.set(p!.id, { ...p!, state: "disputed" });
    w.store.disputeEvidence.set(p!.id, { dp: { accepted: { state: "under_review", amountMinor: 500, currency: "USD", updatedAt: w.clock.now.toISOString() }, reconcile: null } });
    await executePlannedPayouts(w.deps, [id]);
    assert.deepEqual([w.store.payouts.get(id)!.state, w.store.payouts.get(id)!.amountMinor], ["requested", 3100]);
  });

  for (const state of ["in_transit", "paid"] as const) {
    it(`loss while ${state} carries forward and offsets once across months`, async () => {
      const id = await plannedPayout();
      const p = [...w.store.payments.values()][0]!;
      w.store.payouts.set(id, { ...w.store.payouts.get(id)!, state, payoutRef: "po_original" });
      const d = w.fake.control.openDispute(p.intentRef!, "fraudulent");
      w.fake.control.resolveDispute(d.disputeRef, "lost");
      await deliverAll(w);
      const add = (key: string) => w.store.payments.set(key, { ...p, id: key, bookingId: anotherBooking(`booking-${key}`), payoutId: null });
      const plan = async (period: string) => rows((await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, period)).body["report"])[0]!;
      hoursPass(24 * 100);
      add("next");
      assert.equal((await plan("2026-09")).amountMinor, 0);
      add("another");
      const next = await plan("2026-10");
      assert.equal(next.amountMinor, 3600, "the debt is the 3600 they were paid, not the 4400 disputed");
      const key = String(next.payoutId);
      w.store.payouts.set(key, { ...w.store.payouts.get(key)!, state: "paid", payoutRef: "po_next" });
      add("last");
      assert.equal((await plan("2026-11")).amountMinor, 3600);
    });
  }

  it("planning never validates another provider's recipient or reserves its earnings", async () => {
    const paymentId = await finalisedPayment();
    const payment = w.store.payments.get(paymentId)!;
    w.store.payments.set(paymentId, { ...payment, provider: "previous-provider" });
    let validations = 0;
    w.deps = { ...w.deps, provider: { ...w.deps.provider, validateRecipient: async () => { validations++; throw new Error("wrong provider reached"); } } };
    const plan = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08");
    assert.equal(rows(plan.body["report"])[0].reason, "provider_mismatch");
    assert.equal(validations, 0);
    assert.equal(w.store.payouts.size, 0);
    assert.equal(w.store.payments.get(paymentId)?.payoutId, null);
  });

  for (const scenario of ["provider_changed", "identity_revoked", "identity_unreadable", "identity_throws", "identity_removed", "profile_unreadable", "recipient_restricted", "recipient_throws", "wrong_recipient", "onboarding_incomplete", "payouts_disabled"] as const) {
    it(`execution refuses ${scenario} after planning without changing funds or payout state`, async () => {
      const payoutId = await plannedPayout();
      const original = structuredClone(w.store.payouts.get(payoutId));
      const balances = w.fake.control.balances();
      const provider = w.deps.provider;
      let requests = 0;
      let validations = 0;
      w.deps = { ...w.deps, provider: {
        ...provider,
        id: scenario === "provider_changed" ? "replacement-provider" : provider.id,
        validateRecipient: async (recipientRef) => {
          validations++;
          if (scenario === "recipient_throws") throw new Error("recipient state unavailable");
          const result = await provider.validateRecipient(recipientRef);
          if (result.status !== "ok") return result;
          return { ...result, value: {
            ...result.value,
            recipientRef: scenario === "wrong_recipient" ? "another-account" : result.value.recipientRef,
            onboarding: scenario === "onboarding_incomplete" ? "pending_verification" : result.value.onboarding,
            payoutsEnabled: scenario === "payouts_disabled" ? false : result.value.payoutsEnabled,
          } };
        },
        requestPayout: async (request) => { requests++; return provider.requestPayout(request); },
      } };
      if (scenario === "identity_revoked") w.deps = { ...w.deps, personVerified: async () => "not_verified" };
      if (scenario === "identity_unreadable") w.deps = { ...w.deps, personVerified: async () => "unreadable" };
      if (scenario === "identity_throws") w.deps = { ...w.deps, personVerified: async () => { throw new Error("verification state unavailable"); } };
      if (scenario === "identity_removed") w.store.removeIdentity(BUDDY);
      if (scenario === "profile_unreadable") w.store.failNext("profileForParty");
      if (scenario === "recipient_restricted") w.fake.control.setRecipientOnboarding(original!.recipientRef, "restricted");
      const result = await executePlannedPayouts(w.deps, [payoutId]);
      const expected = {
        provider_changed: "provider_mismatch", identity_revoked: "recipient_not_verified",
        identity_unreadable: "verification_unreadable", identity_removed: "identity_removed",
        identity_throws: "verification_unreadable", recipient_throws: "recipient_payouts_not_enabled",
        profile_unreadable: "verification_unreadable", recipient_restricted: "recipient_payouts_not_enabled",
        wrong_recipient: "recipient_payouts_not_enabled", onboarding_incomplete: "recipient_payouts_not_enabled",
        payouts_disabled: "recipient_payouts_not_enabled",
      }[scenario];
      assert.equal(rows(result.body["results"])[0].result, expected);
      assert.equal(requests, 0);
      if (scenario === "provider_changed") assert.equal(validations, 0);
      assert.deepEqual(w.store.payouts.get(payoutId), original);
      assert.deepEqual(w.fake.control.balances(), balances);
    });
  }

  // The plan's amount was right when it was made. Anything that has since taken from one of its charges makes it too much.
  const part = (amountMinor = 1100) => requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor, requestKey: "one" });
  const charge = () => [...w.store.payments.values()][0]!;
  it("Independent A: new payout planned after the refund reads an unassigned payment", async () => {
    await finalisedPayment();
    const provider = w.deps.provider, sent: string[] = [];
    const store = w.deps.store;
    const withCalls: PaymentSliceDeps = { ...w.deps, provider: { ...provider,
      requestPayout: async (req) => { sent.push("payout"); return provider.requestPayout(req); },
      refundPayment: async (req) => { sent.push("refund"); return provider.refundPayment(req); },
    }};
    w.deps = { ...withCalls, store: { ...store, insertRefund: async record => {
      const plan = await planMonthlyPayouts(withCalls, { minimumByCurrency: { USD: 100 } }, "2026-08");
      const payoutId = String(rows(plan.body["report"])[0]!.payoutId);
      const out = await executePlannedPayouts(withCalls, [payoutId]);
      assert.equal(rows(out.body["results"])[0]!.result, "requested");
      return store.insertRefund(record);
    }}};
    const result = await part();
    console.log("A", {sent, refundStatus:result.httpStatus, refundState: result.body["state"], payoutState:[...w.store.payouts.values()][0]!.state});
    assert.deepEqual(sent, ["payout"]);
  });

  it("Independent B: a payout accepted with a lost answer cannot be reported held", async () => {
    const payoutId = await plannedPayout();
    const provider = w.deps.provider;
    const fired: string[] = [];
    const lost: PaymentSliceDeps = { ...w.deps, provider: { ...provider, requestPayout: async req => {
      const res = await provider.requestPayout(req);
      assert.equal(res.status, "ok");
      fired.push(res.status);
      return { status: "unavailable", provider: provider.id, reason: "provider_unreachable", retriable: true, detail: "fixture" };
    }}};
    await executePlannedPayouts(lost, [payoutId]);
    const hold = await holdOrReleasePayout(w.deps, {payoutId, action:"hold", reason:"independent review", actorUserId:ADMIN});
    console.log("B", {fired, holdStatus:hold.httpStatus, reported:hold.body["state"], saved: w.store.payouts.get(payoutId)?.state, marker:w.store.payouts.get(payoutId)?.failureCode});
    assert.notEqual(hold.httpStatus, 200);
    assert.notEqual(w.store.payouts.get(payoutId)?.state, "held");
  });

  it("Independent C: a changed amount cannot reuse the first unsent refund", async () => {
    await finalisedPayment();
    const deps = w.deps;
    w.deps = { ...deps, provider:{...deps.provider, refundPayment:async ()=>({status:"unavailable", provider: deps.provider.id, reason:"provider_unreachable",retriable:true,detail:"not sent"})}};
    const first = await part(1100);
    assert.equal(first.httpStatus,503);
    const before = [...w.store.refunds.values()][0]!.amountMinor;
    w.deps = deps;
    const second = await part(2200);
    console.log("C", {first:first.httpStatus, before, second:second.httpStatus, after:[...w.store.refunds.values()][0]!.amountMinor, returned:second.body["amount"]});
    assert.ok(second.httpStatus >= 400);
    assert.equal([...w.store.refunds.values()][0]!.amountMinor, 1100);
  });

  it("Independent D: same partial refund after posting more than half the charge still gets its own receipt", async () => {
    await finalisedPayment();
    const first = await part(3080);
    assert.equal(first.httpStatus,202);
    await deliverAll(w);
    const again = await part(3080);
    console.log("D", {first:first.httpStatus, again:again.httpStatus, reason:again.body["error"], count:w.store.refunds.size, booked:charge().amountRefundedMinor});
    assert.ok(again.httpStatus >= 200 && again.httpStatus < 300);
    assert.equal(again.body["refundId"],first.body["refundId"]);
    assert.equal(charge().amountRefundedMinor, 3080);
    assert.equal(w.store.refunds.size, 1);
  });

  // ── Review follow-up, 2026-12-16: the four Independent cases above, in every order, retry, release and death ──
  const ADMIN_REFUND = (amountMinor: number, requestKey = "one") => ({ bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision" as const, amountMinor, requestKey });
  /** Everything that reaches the processor and can move money: "payout", or "refund <key> <amount>". */
  function watch(): string[] {
    const provider = w.deps.provider, sent: string[] = [];
    w.deps = { ...w.deps, provider: { ...provider,
      requestPayout: async (request) => { sent.push("payout"); return provider.requestPayout(request); },
      refundPayment: async (request) => { sent.push(`refund ${request.idempotencyKey} ${request.amountMinor}`); return provider.refundPayment(request); },
    } };
    return sent;
  }
  const kinds = (sent: readonly string[]) => [...new Set(sent.map((s) => s.split(" ")[0]))];
  const settled = async (done: () => boolean) => { for (let n = 0; n < 500 && !done(); n++) await new Promise((r) => setImmediate(r)); assert.ok(done(), "the step was reached"); };
  const refundRows = () => [...w.store.refunds.values()].map((r) => ({ state: r.state, amountMinor: r.amountMinor, refundRef: r.refundRef !== null }));

  it("Follow-up A: a payout that runs while a refund is being recorded waits for it, whether it was planned before or inside that moment", async () => {
    for (const planFirst of [false, true]) {
      w = world();
      await finalisedPayment();
      const policy = { minimumByCurrency: { USD: 100 } };
      const planned = planFirst ? String(rows((await planMonthlyPayouts(w.deps, policy, "2026-08")).body["report"])[0]!.payoutId) : null;
      const sent = watch();
      const deps = w.deps, store = deps.store;
      let during: unknown = null;
      w.deps = { ...deps, store: { ...store, insertRefund: async (record) => {
        const r = await store.insertRefund(record);
        // Recorded, not yet looked at again: the whole payout runs here.
        const plan = planFirst ? null : await planMonthlyPayouts(deps, policy, "2026-08");
        const id = planned ?? rows(plan!.body["report"])[0]?.payoutId ?? null;
        during = { planned: plan ? rows(plan.body["report"]).length : null, ineligible: plan ? rows(plan.body["ineligible"]).map((x) => x.reason) : null,
          executed: id ? rows((await executePlannedPayouts(deps, [id])).body["results"])[0]!.result : null };
        return r;
      } } };
      const refund = await part();
      assert.equal(refund.httpStatus, 202, JSON.stringify(refund.body));
      assert.deepEqual(during, planFirst ? { planned: null, ineligible: null, executed: "refund_pending" } : { planned: 0, ineligible: ["refund_pending"], executed: null });
      assert.deepEqual(kinds(sent), ["refund"]);
      if (planned) assert.deepEqual([w.store.payouts.get(planned)!.state, w.store.payouts.get(planned)!.failureCode], ["planned", null], "the payout stays unsent, for Finance");
    }
  });

  it("Follow-up A: a refund asked for while a payout is leaving is refused before it is recorded, and again when retried", async () => {
    const payoutId = await plannedPayout();
    const sent = watch();
    const deps = w.deps, store = deps.store;
    let refund: Awaited<ReturnType<typeof requestBookingRefund>> | undefined;
    w.deps = { ...deps, store: { ...store, transitionPayout: async (id, from, patch, expect) => {
      const r = await store.transitionPayout(id, from, patch, expect);
      if (patch.failureCode === "no_answer_recorded" && !refund) refund = await requestBookingRefund(deps, ADMIN_REFUND(1100));
      return r;
    } } };
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0]!.result, "requested");
    assert.deepEqual([refund!.httpStatus, refund!.body["error"], w.store.refunds.size], [409, "prior_payout_review", 0]);
    const again = await part();
    assert.deepEqual([again.httpStatus, again.body["error"], w.store.refunds.size], [409, "prior_payout_review", 0]);
    assert.deepEqual(kinds(sent), ["payout"]);
  });

  it("Follow-up A: two presses of one refund and a payout, started at every offset, never both leave; what is left can be finished", async () => {
    const seen = new Set<string>();
    const after = async <T>(ticks: number, run: () => Promise<T>) => { for (let n = 0; n < ticks; n++) await Promise.resolve(); return run(); };
    // The payout is planned before the presses, or planned and sent inside them. A slow insert lets a whole payout
    // run after a press has read the charge and before it has recorded its refund: Independent A's window.
    for (const slow of [false, true]) for (const planInside of [false, true]) for (let a = 0; a <= 36; a += 4) for (let b = 0; b <= 36; b += 4) for (const c of [0, 12, 24, 36]) {
      w = world();
      let payoutId: string | null = planInside ? null : await plannedPayout();
      if (planInside) await finalisedPayment();
      if (slow) {
        const store = w.deps.store;
        w.deps = { ...w.deps, store: { ...store, insertRefund: async (record) => { await new Promise((r) => setImmediate(r)); return store.insertRefund(record); } } };
      }
      const sent = watch();
      const payout = async () => {
        if (!payoutId) {
          const line = rows((await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08")).body["report"])[0];
          if (line?.result !== "planned") return null;
          payoutId = String(line.payoutId);
        }
        return executePlannedPayouts(w.deps, [payoutId]);
      };
      const at = `refund presses at ${a} and ${b}${slow ? ", each slow to record" : ""}, payout ${planInside ? "planned and sent" : "sent"} at ${c}`;
      const answers = await Promise.all([after(a, () => part()), after(b, () => part()), after(c, payout)]);
      assert.ok(kinds(sent).length <= 1, `both left: ${at}`);
      assert.ok(new Set(sent.filter((s) => s.startsWith("refund")).map((s) => s.split(" ")[1])).size <= 1, `two refunds: ${at}`);
      const ids = [answers[0], answers[1]].filter((x) => x.httpStatus === 202).map((x) => x.body["refundId"]);
      assert.ok(new Set(ids).size <= 1, `two presses named two refunds: ${at}`);
      // The loser is unsent and visible: a refund that did not leave is closed, a payout that did not leave is still planned.
      if (!kinds(sent).includes("refund")) assert.ok([...w.store.refunds.values()].every((r) => r.state === "refused" && r.refundRef === null), `${at}: ${JSON.stringify(refundRows())}`);
      if (!kinds(sent).includes("payout") && payoutId) assert.equal(w.store.payouts.get(payoutId)!.state, "planned", at);
      seen.add(`${slow ? "slow " : ""}${planInside ? "inside" : "before"}:${kinds(sent).join() || "neither"}`);
      // Asking again moves exactly one of them, whichever it was.
      await payout();
      await part();
      assert.equal(kinds(sent).length, 1, `${at}, then again: ${sent.join()}`);
    }
    // Either may win, or both may back off for the other (then asking again moves one); never both. A slow refund
    // is always overtaken: the payout leaves and the refund, recorded meanwhile, looks again and stops.
    for (const won of ["before:payout", "before:refund", "inside:payout", "inside:refund", "slow before:payout", "slow inside:payout"]) assert.ok(seen.has(won), `${won}: ${[...seen].join()}`);
  });

  it("Follow-up A: a refund worker that dies after recording its refund holds the payout back, and the next worker sends the refund once", async () => {
    const payoutId = await plannedPayout();
    const sent = watch();
    const store = w.deps.store;
    void requestBookingRefund({ ...w.deps, store: { ...store, insertRefund: async (record) => { await store.insertRefund(record); return new Promise<never>(() => {}); } } }, ADMIN_REFUND(1100));
    await settled(() => w.store.refunds.size === 1);
    assert.deepEqual(refundRows(), [{ state: "requested", amountMinor: 1100, refundRef: false }]);
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0]!.result, "refund_pending");
    const refund = await part();
    assert.deepEqual([refund.httpStatus, refundRows()], [202, [{ state: "succeeded", amountMinor: 1100, refundRef: true }]]);
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0]!.result, "refund_pending");
    await deliverAll(w);
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0]!.result, "payments_changed");
    assert.deepEqual([kinds(sent), w.store.payouts.get(payoutId)!.state, charge().payoutId], [["refund"], "carried_forward", null], "the plan is taken back, and the next one pays what is left");
  });

  it("Follow-up A: a payout worker that dies after saying it is leaving holds back every refund and hold, and the next worker cannot resend", async () => {
    const payoutId = await plannedPayout();
    const provider = w.deps.provider;
    void executePlannedPayouts({ ...w.deps, provider: { ...provider, requestPayout: () => new Promise<never>(() => {}) } }, [payoutId]);
    await settled(() => w.store.payouts.get(payoutId)!.failureCode === "no_answer_recorded");
    const sent = watch();
    const refund = await part();
    const hold = await holdOrReleasePayout(w.deps, { payoutId, action: "hold", reason: "independent review", actorUserId: ADMIN });
    assert.deepEqual([refund.httpStatus, refund.body["error"], w.store.refunds.size, hold.httpStatus, hold.body["error"]], [409, "prior_payout_review", 0, 409, "payout_outcome_unknown"]);
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0]!.result, "outcome_unknown");
    assert.deepEqual(kinds(sent), []);


  });

  it("Follow-up A: a held payout is not leaving, so a refund goes; released, the payout waits for the refund and is never sent at its old amount", async () => {
    const payoutId = await plannedPayout();
    assert.equal((await holdOrReleasePayout(w.deps, { payoutId, action: "hold", reason: "independent review", actorUserId: ADMIN })).httpStatus, 200);
    const sent = watch();
    assert.equal((await part()).httpStatus, 202);
    assert.equal((await holdOrReleasePayout(w.deps, { payoutId, action: "release", reason: "review finished", actorUserId: ADMIN })).httpStatus, 200);
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0]!.result, "refund_pending");
    await deliverAll(w);
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0]!.result, "payments_changed");
    assert.deepEqual([kinds(sent), w.store.payouts.get(payoutId)!.state, charge().payoutId, w.fake.control.balances().paidOut], [["refund"], "carried_forward", null, {}]);
  });

  it("Follow-up A: a payout the provider declines releases its charge, and the refund then goes", async () => {
    const payoutId = await plannedPayout();
    w.fake.control.script.failNextPayout("at_request");
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0]!.result, "failed:payout_rejected");
    assert.equal(charge().payoutId, null);
    const sent = watch();
    assert.equal((await part()).httpStatus, 202);
    assert.deepEqual([kinds(sent), w.fake.control.balances().paidOut], [["refund"], {}]);
  });

  for (const delay of [23 * 3_600_000, -1]) {
    it(`refuses dispatch when the clock moves ${delay}ms while the payout marker is being written`, async () => {
      const payoutId = await plannedPayout();
      const { store, provider } = w.deps;
      let clock = w.deps.now().getTime();
      let calls = 0;
      const result = await executePlannedPayouts({
        ...w.deps,
        now: () => new Date(clock),
        store: { ...store, transitionPayout: async (id, from, patch, expect) => {
          const write = await store.transitionPayout(id, from, patch, expect);
          if (patch.failureCode === "no_answer_recorded") clock += delay;
          return write;
        } },
        provider: { ...provider, requestPayout: async request => {
          calls++;
          return provider.requestPayout(request);
        } },
      }, [payoutId]);
      assert.equal(calls, 0);
      // It stops before the request, on the first asking, so it knows that nothing was sent: its own mark comes off.
      // (It used to stay, and Finance had to clear a payout that nobody had asked for.)
      assert.deepEqual(result.body["results"], [{ payoutId, result: "retry_later:clock_moved" }]);
      const stored = w.store.payouts.get(payoutId)!;
      assert.deepEqual([stored.state, stored.failureCode], ["planned", null]);
    });
  }

  it("Follow-up B: an uncertain payout is reconciled by signed events; the provider's own receipt is kept and the month is paid once", async () => {
    const payoutId = await plannedPayout();
    const provider = w.deps.provider, answered = w.deps;
    let accepted = "";
    w.deps = { ...w.deps, provider: { ...provider, requestPayout: async (request) => {
      const res = await provider.requestPayout(request);
      if (res.status === "ok") accepted = res.value.payoutRef;
      return { status: "unavailable", provider: provider.id, reason: "provider_unreachable", retriable: true, detail: "lost" };
    } } };
    await executePlannedPayouts(w.deps, [payoutId]);
    w.deps = answered;
    const before = structuredClone(w.store.payouts.get(payoutId));
    const hold = await holdOrReleasePayout(w.deps, { payoutId, action: "hold", reason: "independent review", actorUserId: ADMIN });
    assert.deepEqual([hold.httpStatus, hold.body["error"], w.store.payouts.get(payoutId)], [409, "payout_outcome_unknown", before]);
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0]!.result, "outcome_unknown");
    await deliverAll(w);
    assert.deepEqual([w.store.payouts.get(payoutId)!.payoutRef, w.store.payouts.get(payoutId)!.failureCode], [accepted, null]);
    const late = await holdOrReleasePayout(w.deps, { payoutId, action: "hold", reason: "independent review", actorUserId: ADMIN });
    assert.deepEqual([late.httpStatus, late.body["error"]], [409, "payout_not_in_state"]);
    for (let n = 0; n < 5 && w.store.payouts.get(payoutId)!.state !== "paid"; n++) { w.fake.control.advancePayout(accepted); await deliverAll(w); }
    assert.deepEqual(w.fake.control.balances().paidOut, { USD: 3600 });
  });

  it("Follow-up B: a payout that was never sent can still be held, skipped, released and then paid", async () => {
    const payoutId = await plannedPayout();
    const sent = watch();
    const hold = await holdOrReleasePayout(w.deps, { payoutId, action: "hold", reason: "independent review", actorUserId: ADMIN });
    assert.deepEqual([hold.httpStatus, hold.body["state"], w.store.payouts.get(payoutId)!.heldBy], [200, "held", ADMIN]);
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0]!.result, "skipped_held");
    assert.equal((await holdOrReleasePayout(w.deps, { payoutId, action: "release", reason: "review finished", actorUserId: ADMIN })).httpStatus, 200);
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0]!.result, "requested");
    assert.deepEqual(sent, ["payout"]);
  });

  it("Follow-up B: a hold and a dispatch that race cannot both win, in either order", async () => {
    for (const holdFirst of [true, false]) {
      w = world();
      const payoutId = await plannedPayout();
      const sent = watch();
      const deps = w.deps;
      let held: Awaited<ReturnType<typeof holdOrReleasePayout>> | undefined;
      const hold = () => holdOrReleasePayout(deps, { payoutId, action: "hold", reason: "independent review", actorUserId: ADMIN });
      w.deps = holdFirst
        // The hold lands between the dispatch's read and its claim.
        ? { ...deps, store: { ...deps.store, transitionPayout: async (id, from, patch, expect) => { if (patch.failureCode === "no_answer_recorded" && !held) held = await hold(); return deps.store.transitionPayout(id, from, patch, expect); } } }
        // The hold lands while the dispatch is with the provider.
        : { ...deps, provider: { ...deps.provider, requestPayout: async (request) => { held ??= await hold(); return deps.provider.requestPayout(request); } } };
      const result = rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0]!.result;
      const p = w.store.payouts.get(payoutId)!;
      assert.deepEqual(holdFirst ? [held!.httpStatus, result, p.state, p.failureCode, sent] : [held!.httpStatus, held!.body["error"], result, p.state, sent],
        holdFirst ? [200, "changed_concurrently", "held", null, []] : [409, "payout_outcome_unknown", "requested", "requested", ["payout"]]);
    }
  });

  it("Follow-up C: a changed amount that meets the first request's record on insert is refused, and the first goes out as recorded", async () => {
    await finalisedPayment();
    const sent = watch();
    const deps = w.deps;
    let first: Awaited<ReturnType<typeof requestBookingRefund>> | undefined;
    w.deps = { ...deps, store: { ...deps.store, insertRefund: async (record) => { first ??= await requestBookingRefund(deps, ADMIN_REFUND(1100)); return deps.store.insertRefund(record); } } };
    const second = await part(2200);
    assert.deepEqual([first!.httpStatus, second.httpStatus, second.body["error"], second.body["changed"]], [202, 409, "refund_terms_changed", ["amount"]]);
    assert.deepEqual([sent.map((s) => s.split(" ")[2]), refundRows()], [["1100"], [{ state: "succeeded", amountMinor: 1100, refundRef: true }]]);
  });

  it("Follow-up C: a new decision under a new key is authorized and checked as any other; the first request is finished under its own terms", async () => {
    await finalisedPayment();
    const deps = w.deps;
    w.deps = { ...deps, provider: { ...deps.provider, refundPayment: async () => ({ status: "unavailable", provider: deps.provider.id, reason: "provider_unreachable", retriable: true, detail: "not sent" }) } };
    assert.equal((await part(1100)).httpStatus, 503);
    w.deps = deps;
    const sent = watch();
    const traveller = await requestBookingRefund(w.deps, { ...ADMIN_REFUND(2200, "two"), actorUserId: TRAVELER, actorIsAdmin: false });
    const second = await requestBookingRefund(w.deps, ADMIN_REFUND(2200, "two"));
    assert.deepEqual([traveller.httpStatus, second.httpStatus, second.body["error"], sent], [403, 409, "refund_in_progress", []]);
    pastLease(w);
    assert.equal((await part(1100)).httpStatus, 202);
    await deliverAll(w);
    assert.equal((await requestBookingRefund(w.deps, ADMIN_REFUND(2200, "two"))).httpStatus, 202);
    await deliverAll(w);
    assert.deepEqual([sent.map((s) => s.split(" ")[2]), charge().amountRefundedMinor], [["1100", "2200"], 3300]);
  });

  it("Follow-up C: the party, the trigger's review and the key are bound too", async () => {
    await paidBooking(w);
    const sent = watch();
    assert.equal((await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" })).httpStatus, 202);
    const support = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "cancelled_before_service" });
    const review = await requestBookingRefund(w.deps, ADMIN_REFUND(1100, `segment/${BOOKING}`));
    const misuse = await requestBookingRefund(w.deps, { ...ADMIN_REFUND(1100), reviewed: true });
    assert.deepEqual([support.httpStatus, support.body["changed"], review.httpStatus, review.body["changed"], misuse.httpStatus], [409, ["party"], 409, ["review"], 400]);
    assert.equal(kinds(sent).length && sent.length, 1);
  });

  it("Follow-up D: an exact retry after the provider has forgotten the key gets the receipt and sends nothing", async () => {
    await finalisedPayment();
    const first = await part(3080);
    await deliverAll(w);
    const provider = w.deps.provider;
    let asked = 0;
    w.deps = { ...w.deps, provider: { ...provider, refundPayment: async (request) => { asked++; return provider.refundPayment({ ...request, idempotencyKey: `${request.idempotencyKey}:after-retention` }); } } };
    const balances = w.fake.control.balances();
    const again = await part(3080);
    const twice = await part(3080);
    assert.deepEqual([again.httpStatus, again.body["refundId"], again.body["replayed"], twice.body["refundId"], asked], [202, first.body["refundId"], true, first.body["refundId"], 0]);
    assert.deepEqual([w.fake.control.balances(), charge().amountRefundedMinor, w.store.refunds.size], [balances, 3080, 1]);
  });

  for (const [what, ask] of [
    ["a Buddy's full refund", () => requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: BUDDY, actorIsAdmin: false, trigger: "provider_cancelled" })],
    ["support's full refund", () => requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "service_unavailable" })],
  ] as const) {
    it(`Follow-up D: ${what}, retried after it is booked, gets its receipt and sends nothing`, async () => {
      await paidBooking(w);
      const first = await ask();
      await deliverAll(w);
      assert.equal(charge().state, "refunded");
      const sent = watch();
      const again = await ask();
      assert.deepEqual([first.httpStatus, again.httpStatus, again.body["refundId"], again.body["state"], sent], [202, 200, first.body["refundId"], "succeeded", []]);
    });
  }

  it("Follow-up D: a refund retried after its charge was reversed by a lost dispute gets its receipt and sends nothing", async () => {
    await finalisedPayment();
    const first = await part(1100);
    await deliverAll(w);
    const d = w.fake.control.openDispute(charge().intentRef!, "fraudulent");
    w.fake.control.resolveDispute(d.disputeRef, "lost");
    await deliverAll(w, { order: w.fake.control.webhooks.pending().map((e) => e.index).reverse(), duplicates: 1 });
    assert.equal(charge().state, "reversed");
    const sent = watch();
    const again = await part(1100);
    assert.deepEqual([again.httpStatus, again.body["refundId"], sent], [202, first.body["refundId"], []]);
  });

  it("Follow-up D: a refund whose reply was lost is linked by the provider's event in any order; the retry then gets the receipt", async () => {
    await finalisedPayment();
    const deps = w.deps;
    w.deps = { ...deps, provider: { ...deps.provider, refundPayment: async (request) => { await deps.provider.refundPayment(request); return { status: "unavailable", provider: deps.provider.id, reason: "provider_unreachable", retriable: true, detail: "lost" }; } } };
    assert.equal((await part(3080)).httpStatus, 503);
    w.deps = deps;
    assert.deepEqual(refundRows(), [{ state: "pending", amountMinor: 3080, refundRef: false }]);
    await deliverAll(w, { order: w.fake.control.webhooks.pending().map((e) => e.index).reverse(), duplicates: 1 });
    const sent = watch();
    const again = await part(3080);
    assert.deepEqual([again.httpStatus, again.body["state"], sent, charge().amountRefundedMinor, refundRows()], [202, "succeeded", [], 3080, [{ state: "succeeded", amountMinor: 3080, refundRef: true }]]);
  });

  it("Follow-up D: the caller is authorized before any receipt is read", async () => {
    await finalisedPayment();
    await part(3080);
    await deliverAll(w);
    const traveller = await requestBookingRefund(w.deps, { ...ADMIN_REFUND(3080), actorUserId: TRAVELER, actorIsAdmin: false });
    const stranger = await requestBookingRefund(w.deps, { ...ADMIN_REFUND(3080), actorUserId: "someone-else", actorIsAdmin: false });
    assert.deepEqual([traveller.httpStatus, traveller.body["refundId"], stranger.httpStatus, stranger.body["refundId"]], [403, undefined, 403, undefined]);
  });
  for (const [change, expected, happen] of [
    ["a refund that has landed", "payments_changed", async () => { assert.equal((await part()).httpStatus, 202); await deliverAll(w); }],
    ["a refund the books have not heard of", "refund_pending", async () => { assert.equal((await part()).httpStatus, 202); }],
    ["a refund whose reply was lost", "refund_pending", async () => { w.fake.control.script.failNextOperation("refundPayment", "provider_unreachable"); assert.equal((await part()).httpStatus, 503); }],
    ["an open dispute", "carried_forward", async () => { w.fake.control.openDispute(charge().intentRef!, "fraudulent"); await deliverAll(w); }],
    ["a lost dispute", "carried_forward", async () => { const d = w.fake.control.openDispute(charge().intentRef!, "fraudulent"); w.fake.control.resolveDispute(d.disputeRef, "lost"); await deliverAll(w); }],
    ["a Finance review", "segment_settlement_review", async () => { w.store.bookings.set(BOOKING, { ...w.store.bookings.get(BOOKING)!, settlementHold: true }); }],
    ["an internal hold", "segment_settlement_review", async () => { w.store.internalHolds.add(BOOKING); }],
    ["an internal hold that cannot be read", "payments_unreadable", async () => { w.store.failNext("internalHold"); }],
    ["another payment of its booking", "booking_paid_twice", async () => { paidAgain(); }],
    ["the other payments of its booking cannot be read", "payments_unreadable", async () => { w.store.failNext("listPaymentsForBooking"); }],
    ["a charge that belongs to another payout", "payments_changed", async () => { w.store.payments.set(charge().id, { ...charge(), payoutId: "another" }); }],
    ["payments that cannot be read", "payments_unreadable", async () => { w.store.failNext("listPaymentsForPayout"); }],
    ["refunds that cannot be read", "payments_unreadable", async () => { w.store.failNext("listRefundsForPayment"); }],
    ["a booking that cannot be read", "payments_unreadable", async () => { w.store.failNext("loadBooking"); }],
  ] as const) {
    it(`a payout planned before ${change} is not sent at its old amount`, async () => {
      const payoutId = await plannedPayout();
      await happen();
      const planned = structuredClone(w.store.payouts.get(payoutId));
      const { paidOut } = w.fake.control.balances();
      const provider = w.deps.provider;
      let requests = 0;
      w.deps = { ...w.deps, provider: { ...provider, requestPayout: async (request) => { requests++; return provider.requestPayout(request); } } };
      const result = await executePlannedPayouts(w.deps, [payoutId]);
      assert.equal(rows(result.body["results"])[0].result, expected);
      assert.equal(requests, 0);
      if (expected === "carried_forward") {
        assert.equal(w.store.payouts.get(payoutId)?.state, "canceled");
        assert.equal(charge().payoutId, null);
      } else if (change === "a refund that has landed" || expected === "segment_settlement_review" || expected === "booking_paid_twice") {
        // What is left is planned again, so the plan made on the old amount lets its charge go. A hold can last, and so can a
        // booking that was paid twice: whatever else was in the payout does not wait for it.
        assert.deepEqual([w.store.payouts.get(payoutId)?.state, charge().payoutId], ["carried_forward", null]);
      } else assert.deepEqual(w.store.payouts.get(payoutId), planned);
      assert.deepEqual(w.fake.control.balances().paidOut, paidOut);
    });
  }

  /** Another payment of the same booking that the provider took as well, usually an earlier attempt that went through late. */
  function paidAgain(over: Partial<BookingPaymentRecord> = {}): void {
    w.store.payments.set("late", { ...charge(), id: "late", idempotencyKey: "late", intentRef: "pi_late", attemptNo: 2, payoutId: null, ...over });
  }
  const allBack = () => ({ state: "refunded" as const, amountRefundedMinor: charge().amountCapturedMinor, platformFeeRefundedMinor: charge().platformFeeCollectedMinor });
  function itsRefund(over: Partial<RefundRecord> = {}): void {
    const at = w.deps.now().toISOString();
    w.store.refunds.set("back", { id: "back", bookingPaymentId: "late", provider: "fake", idempotencyKey: "rab-refund:late:full", refundRef: "re_late", state: "succeeded", reason: "support_decision", amountMinor: null, currency: "USD",
      refundPlatformFee: true, requestedByRole: "admin", requestedByPartyId: null, lastSnapshot: null, createdAt: at, updatedAt: at, ...over });
  }
  /** A dispute of the other payment was lost, about this much, and Portava gave its fee back. `later`: what a later report says that does not fit. */
  function lostAgain(amountMinor: number, later: "won" | null = null): void {
    const facts = { amountMinor, currency: "USD", updatedAt: w.clock.now.toISOString() };
    paidAgain({ state: "reversed", platformFeeRefundedMinor: charge().platformFeeCollectedMinor });
    w.store.disputeEvidence.set("late", { dp_late: { accepted: { state: "lost", ...facts }, reconcile: later && { state: later, ...facts, reason: "outcome_changed" } } });
  }
  const BOTH = (first: string) => [{ paymentId: first, reason: "booking_paid_twice" }, { paymentId: "late", reason: "booking_paid_twice" }];
  const planAugust = async () => { const { body } = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08"); return { planned: rows(body["report"]).map((l) => [l.result, l.amountMinor, l.paymentCount]), waits: body["ineligible"] as unknown }; };

  for (const [what, happen, waits] of [
    ["holds money too", () => paidAgain(), BOTH],
    ["went back in part", () => { paidAgain({ state: "partially_refunded", amountRefundedMinor: 1100 }); itsRefund({ amountMinor: 1100 }); }, BOTH],
    ["is to go back, and the provider has not confirmed it", () => { paidAgain(); itsRefund({ state: "pending" }); }, (first: string) => [{ paymentId: first, reason: "booking_paid_twice" }, { paymentId: "late", reason: "refund_pending" }]],
    ["was refunded, and the refund failed at the bank", () => { paidAgain(); itsRefund({ state: "failed" }); }, (first: string) => [{ paymentId: first, reason: "booking_paid_twice" }, { paymentId: "late", reason: "refund_failed" }]],
    ["went back, and no refund recorded here says who decided it", () => paidAgain(allBack()), (first: string) => [{ paymentId: first, reason: "booking_paid_twice" }]],
    ["was refunded, and that is not booked yet", () => { paidAgain(); itsRefund(); }, (first: string) => [{ paymentId: first, reason: "booking_paid_twice" }, { paymentId: "late", reason: "refund_pending" }]],
    ["went back by hand, after a refund here was refused", () => { paidAgain(allBack()); itsRefund({ state: "refused", refundRef: null }); }, (first: string) => [{ paymentId: first, reason: "booking_paid_twice" }]],
    ["went back, and only a part of it by a refund recorded here", () => { paidAgain(allBack()); itsRefund({ amountMinor: 1100 }); }, (first: string) => [{ paymentId: first, reason: "booking_paid_twice" }]],
    ["was taken back by a lost dispute", () => paidAgain({ state: "reversed" }), (first: string) => [{ paymentId: first, reason: "booking_paid_twice" }, { paymentId: "late", reason: "not_settled" }]],
  ] as const) {
    it(`a booking is paid once: another payment of it ${what}, so nobody is paid for it yet`, async () => {
      const first = await finalisedPayment();
      happen();
      assert.deepEqual(await planAugust(), { planned: [], waits: waits(first) });
      assert.deepEqual([charge().payoutId, w.store.payments.get("late")!.payoutId], [null, null]);
    });
  }

  /** What Finance decided about the second payments of the booking, each time with the lost disputes as they stand now. */
  const decided = (...list: Array<[paymentId: string, outcome: "returned" | "replacement", replacesId?: string]>) => {
    const value = list.map(([paymentId, outcome, replacesId], n): DuplicateDecision => ({
      id: `d${n}`, paymentId, outcome, replacesId: replacesId ?? null, stays: replacesId ? [paymentId] : [...w.store.payments.values()].filter((o) => o.bookingId === BOOKING && o.id !== paymentId).map((o) => o.id),
      lost: Object.entries(w.store.disputeEvidence.get(replacesId ?? paymentId) ?? {}).flatMap(([disputeRef, { accepted }]) => (accepted?.state === "lost" ? [{ disputeRef, amountMinor: accepted.amountMinor, updatedAt: accepted.updatedAt }] : [])),
    }));
    w.deps = { ...w.deps, duplicates: { forBooking: async (id) => ({ ok: true, value: id !== BOOKING ? [] : value }) } };
  };

  for (const [how, happen] of [
    ["by a refund recorded here", () => { paidAgain(allBack()); itsRefund(); }], ["by hand", () => paidAgain(allBack())], ["by a lost dispute", () => lostAgain(4400)],
    ["by a refund of a part and a lost dispute about the rest", () => { lostAgain(3300); w.store.payments.set("late", { ...w.store.payments.get("late")!, amountRefundedMinor: 1100 }); itsRefund({ amountMinor: 1100 }); }],
  ] as const) {
    it(`a booking is paid once: the other payment went back in full ${how}. That settles nothing, and Finance's decision does`, async () => {
      const first = await finalisedPayment(), waits = async () => ((await planAugust()).waits as Array<{ paymentId: string; reason: string }>).filter((x) => x.paymentId === first).map((x) => x.reason);
      happen();
      assert.deepEqual(await waits(), ["booking_paid_twice"]);
      for (const about of [[first, "returned"], ["late", "replacement", first], ["another", "returned"]] as const) {
        decided([...about] as [string, "returned" | "replacement", string?]);
        assert.deepEqual(await waits(), ["booking_paid_twice"], `a decision about something else: ${about.join()}`);
      }
      decided(["late", "returned"]);
      assert.deepEqual((await planAugust()).planned, [["planned", 3600, 1]]);
      assert.deepEqual([w.store.payments.get(first)!.payoutId !== null, w.store.payments.get("late")!.payoutId], [true, null]);
    });
  }

  it("a booking is paid once: Finance decided that the second payment takes the place of the first, and the Buddy is paid by the second", async () => {
    const first = await finalisedPayment();
    paidAgain();
    w.store.payments.set(first, { ...w.store.payments.get(first)!, ...allBack() }); itsRefund({ bookingPaymentId: first, idempotencyKey: `rab-refund:${first}:full` });
    for (const about of [null, "another"]) {
      if (about) decided(["late", "replacement", about]);
      assert.deepEqual(await planAugust(), { planned: [], waits: [{ paymentId: "late", reason: "booking_paid_twice" }] }, about ? "approved in the place of another payment" : "nothing was decided");
    }
    decided(["late", "replacement", first]);
    assert.deepEqual(await planAugust(), { planned: [["planned", 3600, 1]], waits: [] });
    assert.deepEqual([w.store.payments.get(first)!.payoutId, w.store.payments.get("late")!.payoutId !== null], [null, true]);
  });

  it("a decision holds only while the money is gone: not before all of it is back, and not after a refund failed at the bank", async () => {
    const first = await finalisedPayment(), wait = [{ paymentId: first, reason: "booking_paid_twice" }];
    for (const [what, happen] of [
      ["nothing went back", () => paidAgain()], ["a part went back", () => { paidAgain({ state: "partially_refunded", amountRefundedMinor: 4399 }); itsRefund({ amountMinor: 4399 }); }],
      ["the refund failed, and the provider's total says so", () => { paidAgain(); itsRefund({ state: "failed" }); }], ["the refund failed, and the provider still counts it", () => { paidAgain(allBack()); itsRefund({ state: "failed" }); }],
      ["a dispute was lost, about a part of it", () => lostAgain(4399)], ["a later report contradicts the lost dispute", () => lostAgain(4400, "won")], ["it is reversed, and nothing says how much was lost", () => paidAgain({ state: "reversed" })],
      ["another refund of it is on its way", () => { paidAgain(allBack()); itsRefund({ state: "pending" }); }],
    ] as const) {
      happen(); decided(["late", "returned"]);
      const got = await planAugust();
      assert.deepEqual([got.planned, (got.waits as typeof wait).filter((x) => x.paymentId === first)], [[], wait], what);
      w.store.payments.delete("late"); w.store.refunds.delete("back"); w.store.disputeEvidence.delete("late");
    }
  });

  /** The first payment was lost in a dispute, and the second one is there. Returns the first one's id. */
  async function firstLost(amountMinor = 4400): Promise<string> {
    const first = await finalisedPayment(), of = w.store.payments.get(first)!;
    paidAgain();
    w.store.payments.set(first, { ...of, state: "reversed", platformFeeRefundedMinor: of.platformFeeCollectedMinor });
    w.store.disputeEvidence.set(first, { dp_first: { accepted: { state: "lost", amountMinor, currency: "USD", updatedAt: w.clock.now.toISOString() }, reconcile: null } });
    return first;
  }
  const secondWaits = async () => ((await planAugust()).waits as Array<{ paymentId: string; reason: string }>).find((x) => x.paymentId === "late")?.reason ?? null;

  it("the first payment was lost in a dispute: the second one waits until Finance approves it as the replacement of that payment, and both stay on record", async () => {
    const first = await firstLost(), before = structuredClone([w.store.payments.get(first), w.store.disputeEvidence.get(first)]);
    for (const [what, ...list] of [
      ["nothing was decided"], ["it takes the place of another payment", ["late", "replacement", "another"]], ["another payment takes the place of the first", ["another", "replacement", first]],
      ["the first takes the place of itself", [first, "replacement", first]], ["the first takes the place of the second", [first, "replacement", "late"]],
    ] as ReadonlyArray<[string, ...Parameters<typeof decided>]>) {
      decided(...list);
      assert.deepEqual([(await planAugust()).planned, await secondWaits()], [[], "booking_paid_twice"], what);
    }
    decided(["late", "replacement", first]);
    assert.deepEqual((await planAugust()).planned, [["planned", 3600, 1]], "the Buddy is paid once");
    assert.ok(w.store.payments.get("late")!.payoutId, "by the second payment");
    assert.deepEqual([[w.store.payments.get(first), w.store.disputeEvidence.get(first)], w.store.payments.get("late")!.amountCapturedMinor, w.store.refunds.size], [before, 4400, 0], "nothing was changed or refunded");
  });

  for (const [what, turn] of [
    ["a later report says that it was won", (first: string) => { const e = w.store.disputeEvidence.get(first)!["dp_first"]!; w.store.disputeEvidence.set(first, { dp_first: { ...e, reconcile: { ...e.accepted!, state: "won", reason: "outcome_changed" } } }); }],
    ["Finance recorded that it was won", (first: string) => { won(first); }],
    ["it was won, and then the money was refunded", (first: string) => { won(first); w.store.payments.set(first, { ...w.store.payments.get(first)!, ...allBack() }); }],
    ["it was won, and lost again later", (first: string) => { const e = w.store.disputeEvidence.get(first)!["dp_first"]!.accepted!; w.store.disputeEvidence.set(first, { dp_first: { accepted: { ...e, updatedAt: new Date(Date.parse(e.updatedAt) + 60_000).toISOString() }, reconcile: null } }); }],
    ["the bank changed the amount", (first: string) => { const e = w.store.disputeEvidence.get(first)!["dp_first"]!.accepted!; w.store.disputeEvidence.set(first, { dp_first: { accepted: { ...e, amountMinor: 4399 }, reconcile: null } }); }],
    ["another dispute of the payment is unclear", (first: string) => { const e = w.store.disputeEvidence.get(first)!; w.store.disputeEvidence.set(first, { ...e, dp_other: { accepted: null, reconcile: { ...e["dp_first"]!.accepted!, reason: "exceeds_charge" } } }); }],
  ] as const) {
    it(`Finance approved a replacement for a payment lost in a dispute, and then ${what}: the case is Finance's again, also when the payout was planned`, async () => {
      const first = await firstLost();
      decided(["late", "replacement", first]);
      await planAugust();
      const payoutId = w.store.payments.get("late")!.payoutId!, paidOut = w.fake.control.balances().paidOut;
      assert.ok(payoutId);
      turn(first);
      assert.deepEqual([await runOnce(payoutId), w.fake.control.balances().paidOut], [{ payoutId, result: "booking_paid_twice" }, paidOut]);
      const got = await planAugust();
      assert.deepEqual([got.planned, await secondWaits(), w.store.payments.get(first)!.payoutId], [[], "booking_paid_twice", null], "neither payment is paid out");
    });
  }
  function won(first: string): void {
    const e = w.store.disputeEvidence.get(first)!["dp_first"]!.accepted!;
    w.store.disputeEvidence.set(first, { dp_first: { accepted: { ...e, state: "won" }, reconcile: null } });
    w.store.payments.set(first, { ...w.store.payments.get(first)!, state: "succeeded", platformFeeRefundedMinor: 0 });
  }

  it("the case that came back to Finance is settled by a new decision about what is so now, and by nothing else", async () => {
    const first = await firstLost();
    decided(["late", "replacement", first]);
    won(first); w.store.payments.set(first, { ...w.store.payments.get(first)!, ...allBack() });
    assert.equal(await secondWaits(), "booking_paid_twice", "the money is gone again, and the old decision was about the dispute");
    decided(["late", "replacement", first]);
    assert.deepEqual((await planAugust()).planned, [["planned", 3600, 1]]);
  });

  it("a report contradicted the loss, and Finance confirmed with Stripe that it was lost all the same: nothing was reversed, so the approval counts again", async () => {
    const first = await firstLost(), was = w.store.disputeEvidence.get(first)!, { accepted } = was["dp_first"]!, at = new Date(Date.parse(accepted!.updatedAt) + 60_000).toISOString();
    decided(["late", "replacement", first]);
    w.store.disputeEvidence.set(first, { dp_first: { accepted, reconcile: { ...accepted!, state: "won", updatedAt: at, reason: "outcome_changed" } } });
    assert.equal(await secondWaits(), "booking_paid_twice");
    w.store.disputeEvidence.set(first, settledEvidence(w.store.disputeEvidence.get(first)!, "dp_first", { ...accepted!, updatedAt: at }));
    assert.deepEqual((await planAugust()).planned, [["planned", 3600, 1]]);
  });

  it("a decision about a refund says nothing about a dispute that was lost later, and one dispute does not count twice", async () => {
    const first = await firstLost(2200), of = w.store.payments.get(first)!, lost = { disputeRef: "dp_first", amountMinor: 2200, updatedAt: w.clock.now.toISOString() };
    const by = (list: DuplicateDecision["lost"]) => { w.deps = { ...w.deps, duplicates: { forBooking: async () => ({ ok: true, value: [{ id: "d", paymentId: "late", outcome: "replacement", replacesId: first, lost: list, stays: ["late"] }] }) } }; };
    by([lost, lost]);
    assert.equal(await secondWaits(), "booking_paid_twice", "half of the money, named twice");
    w.store.payments.set(first, { ...of, amountRefundedMinor: 2200 });
    by([]);
    assert.equal(await secondWaits(), "booking_paid_twice", "the decision does not name the dispute");
    by([lost]);
    assert.deepEqual((await planAugust()).planned, [["planned", 3600, 1]]);
  });

  it("the second payment was paid out before the dispute turned: the first one is not paid out beside it", async () => {
    const first = await firstLost();
    decided(["late", "replacement", first]);
    await planAugust();
    const payoutId = w.store.payments.get("late")!.payoutId!;
    assert.equal(((await runOnce(payoutId)) as { result: string }).result, "requested");
    won(first);
    const got = await planAugust();
    assert.deepEqual([got.planned, (got.waits as Array<{ paymentId: string }>).filter((x) => x.paymentId === first)], [[], [{ paymentId: first, reason: "booking_paid_twice" }]]);
  });

  it("three payments: each of the two that went back needs its own decision", async () => {
    const first = await finalisedPayment();
    paidAgain(allBack()); w.store.payments.set("later", { ...w.store.payments.get("late")!, id: "later", idempotencyKey: "later", intentRef: "pi_later", attemptNo: 3 });
    decided(["late", "returned"]);
    assert.deepEqual(await planAugust(), { planned: [], waits: [{ paymentId: first, reason: "booking_paid_twice" }] });
    decided(["late", "returned"], ["later", "returned"]);
    assert.deepEqual((await planAugust()).planned, [["planned", 3600, 1]]);
  });

  it("an attempt that took no money does not keep its booking waiting, and other bookings do not wait for one that was paid twice", async () => {
    const first = await finalisedPayment();
    paidAgain({ state: "canceled", amountCapturedMinor: 0, platformFeeCollectedMinor: 0 });
    secondCharge();
    assert.deepEqual(await planAugust(), { planned: [["planned", 7200, 2]], waits: [] });
    const payoutId = w.store.payments.get(first)!.payoutId!;
    paidAgain();
    assert.deepEqual([await runOnce(payoutId), await planAugust()], [{ payoutId, result: "booking_paid_twice" }, { planned: [["planned", 3600, 1]], waits: BOTH(first) }]);
    assert.notEqual(w.store.payments.get("second")!.payoutId, payoutId, "in a new payout");
  });

  it("a booking whose other payments cannot be read is not planned", async () => {
    const first = await finalisedPayment(), before = w.deps;
    paidAgain(allBack()); itsRefund();
    w.deps = { ...before, duplicates: { forBooking: async () => ({ ok: false, detail: "scripted" }) } };
    assert.deepEqual(await planAugust(), { planned: [], waits: [{ paymentId: first, reason: "booking_unreadable" }] }, "Finance's decisions");
    w.deps = before; decided(["late", "returned"]);
    for (const read of ["listPaymentsForBooking", "listRefundsForPayment", "readDisputeEvidence"] as const) {
      if (read === "readDisputeEvidence") { w.store.refunds.delete("back"); lostAgain(4400); decided(["late", "returned"]); }
      const { store } = w.deps, deps = w.deps;
      // The refunds of the payment itself can be read, and those of the other one cannot.
      w.deps = { ...deps, store: { ...store, [read]: async (id: string) => (read === "listPaymentsForBooking" || id === "late" ? { ok: false, detail: "scripted" } : store[read](id)) } };
      const got = await planAugust();
      assert.deepEqual([got.planned, (got.waits as Array<{ paymentId: string }>).filter((x) => x.paymentId === first)], [[], [{ paymentId: first, reason: "booking_unreadable" }]], read);
      w.deps = deps;
    }
  });

  it("a payment that goes through late while the worker writes its mark: nothing is sent, and the next run gives the plan up", async () => {
    const payoutId = await plannedPayout(), { store } = w.deps, seen = answering((real) => real());
    w.deps = { ...w.deps, store: { ...store, transitionPayout: async (id, from, patch, expect) => {
      const r = await store.transitionPayout(id, from, patch, expect);
      if (patch.failureCode === "no_answer_recorded") paidAgain();
      return r;
    } } };
    const is = () => [w.store.payouts.get(payoutId)!.state, w.store.payouts.get(payoutId)!.failureCode, charge().payoutId];
    assert.deepEqual([await runOnce(payoutId), is()], [{ payoutId, result: "booking_paid_twice" }, ["planned", null, payoutId]]);
    assert.deepEqual([await runOnce(payoutId), is(), seen.requests], [{ payoutId, result: "booking_paid_twice" }, ["carried_forward", null, null], 0]);
  });

  it("a hold that comes while the worker writes its mark: nothing is sent, and the next run gives the plan up", async () => {
    const payoutId = await plannedPayout(), { store } = w.deps, seen = answering((real) => real());
    w.deps = { ...w.deps, store: { ...store, transitionPayout: async (id, from, patch, expect) => {
      const r = await store.transitionPayout(id, from, patch, expect);
      if (patch.failureCode === "no_answer_recorded") w.store.internalHolds.add(BOOKING);
      return r;
    } } };
    const is = () => [w.store.payouts.get(payoutId)!.state, w.store.payouts.get(payoutId)!.failureCode, charge().payoutId];
    assert.deepEqual([await runOnce(payoutId), is()], [{ payoutId, result: "segment_settlement_review" }, ["planned", null, payoutId]]);
    assert.deepEqual([await runOnce(payoutId), is(), seen.requests], [{ payoutId, result: "segment_settlement_review" }, ["carried_forward", null, null], 0]);
  });

  it("a refund the books have not heard of keeps its charge out of the plan", async () => {
    const paymentId = await finalisedPayment();
    assert.equal((await part()).httpStatus, 202);
    const plan = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08");
    assert.deepEqual([rows(plan.body["report"]).length, rows(plan.body["ineligible"])[0]!.paymentId, rows(plan.body["ineligible"])[0]!.reason], [0, paymentId, "refund_pending"]);
  });

  for (const state of ["refused", "requested"] as const) {
    it(`a refund left ${state} before the Buddy was paid is not sent after it`, async () => {
      const payoutId = await plannedPayout();
      const provider = w.deps.provider;
      w.deps = { ...w.deps, provider: { ...provider, refundPayment: async () => state === "refused"
        ? { status: "failed", provider: provider.id, reason: "invalid_request", retriable: false, detail: "scripted" }
        : { status: "unavailable", provider: provider.id, reason: "provider_unreachable", retriable: true, detail: "scripted" } } as typeof provider };
      await part();
      // A refund whose answer never came was claimed for sending first, so it reads `pending`: asked, no answer.
      assert.deepEqual([...w.store.refunds.values()].map((r) => r.state), [state === "requested" ? "pending" : state]);
      let asked = 0;
      w.deps = { ...w.deps, provider: { ...provider, refundPayment: async (request) => { asked++; return provider.refundPayment(request); } } };
      if (state === "refused") await executePlannedPayouts(w.deps, [payoutId]);
      // An earlier version could send a payout beside a refund it had not heard back about.
      else w.store.payouts.set(payoutId, { ...w.store.payouts.get(payoutId)!, state: "paid", payoutRef: "po_earlier" });
      assert.ok(["requested", "paid"].includes(w.store.payouts.get(payoutId)!.state));
      // All but the refund's `updatedAt`: one left `refused` is opened, looked at and closed again.
      const left = () => structuredClone([w.store.payouts.get(payoutId)!, charge(), [...w.store.refunds.values()].map((r) => ({ ...r, updatedAt: null })), w.fake.control.balances()]);
      const before = left();
      pastLease(w);
      const again = await part();
      // Asked for before the payout, nobody knows how it ended. The answer says so, and support's screen keeps it open.
      assert.deepEqual([again.httpStatus, again.body["error"], again.body["unresolved"]], [409, "prior_payout_review", state === "requested" ? "refund_outcome_unknown" : undefined]);
      assert.equal(asked, 0);
      assert.deepEqual(left(), before);
    });
  }

  it("a payout whose answer was lost counts as sent: a refund waits until it is known", async () => {
    const payoutId = await plannedPayout();
    const provider = w.deps.provider, answered = w.deps;
    w.deps = { ...w.deps, provider: { ...provider, requestPayout: async (request) => { await provider.requestPayout(request); return { status: "unavailable", provider: provider.id, reason: "provider_unreachable", retriable: true, detail: "scripted" }; } } };
    const sent = await executePlannedPayouts(w.deps, [payoutId]);
    assert.equal(rows(sent.body["results"])[0].result, "outcome_unknown");
    w.deps = answered;
    const before = structuredClone([w.store.payouts.get(payoutId)!, charge(), w.fake.control.balances()]);
    const refused = await part();
    assert.deepEqual([refused.httpStatus, refused.body["error"], w.store.refunds.size], [409, "prior_payout_review", 0]);
    assert.deepEqual([w.store.payouts.get(payoutId)!, charge(), w.fake.control.balances()], before);
    // The signed provider event binds the reference without another request.
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0].result, "outcome_unknown");
    await deliverAll(w);
    const { payoutRef } = w.store.payouts.get(payoutId)!;
    for (let n = 0; n < 5 && w.store.payouts.get(payoutId)!.state !== "paid"; n++) { w.fake.control.advancePayout(payoutRef!); await deliverAll(w); }
    assert.deepEqual([w.store.payouts.get(payoutId)!.state, w.store.payouts.get(payoutId)!.failureCode, w.fake.control.balances().paidOut], ["paid", null, { USD: 3600 }]);
  });

  for (const again of [false, true]) {
    it(`a ${again ? "refund asked for again" : "new refund"} and a payout that start together never both leave`, async () => {
      const outcomes = new Set<string>();
      for (let late = -40; late <= 40; late++) {
        w = world();
        const payoutId = await plannedPayout();
        const provider = w.deps.provider, sent: string[] = [];
        if (again) {
          w.deps = { ...w.deps, provider: { ...provider, refundPayment: async () => ({ status: "failed", provider: provider.id, reason: "invalid_request", retriable: false, detail: "scripted" }) } as typeof provider };
          await part();
        }
        w.deps = { ...w.deps, provider: { ...provider,
          requestPayout: async (request) => { sent.push("payout"); return provider.requestPayout(request); },
          refundPayment: async (request) => { sent.push("refund"); return provider.refundPayment(request); } } };
        const after = async (ticks: number, run: () => Promise<unknown>) => { for (let n = 0; n < ticks; n++) await Promise.resolve(); return run(); };
        await Promise.all([after(Math.max(0, late), () => part()), after(Math.max(0, -late), () => executePlannedPayouts(w.deps, [payoutId]))]);
        assert.ok(sent.length <= 1, `both left, refund ${late} steps after the payout`);
        outcomes.add(sent.join() || "neither");
        // Whatever the race left undone can be finished: asking again moves exactly one of them.
        if (sent.length === 0) { await executePlannedPayouts(w.deps, [payoutId]); await part(); assert.equal(sent.length, 1, `stuck at ${late}`); }
      }
      assert.ok(outcomes.has("payout") && outcomes.has("refund"), [...outcomes].join());
    });
  }

  it("planning that stopped part-way is finished by running it again, and the booking is paid once", async () => {
    await finalisedPayment();
    const policy = { minimumByCurrency: { USD: 100 } };
    w.store.failNext("movePaymentToPayout");
    assert.equal((await planMonthlyPayouts(w.deps, policy, "2026-08")).httpStatus, 503);
    const [payout] = [...w.store.payouts.values()];
    assert.deepEqual([payout!.state, charge().payoutId], ["planned", null]);
    assert.equal((await planMonthlyPayouts(w.deps, policy, "2026-08")).httpStatus, 200);
    assert.equal(charge().payoutId, payout!.id);
    assert.equal(rows((await executePlannedPayouts(w.deps, [payout!.id])).body["results"])[0].result, "requested");
    w.clock.now = new Date("2026-10-03T00:00:00.000Z");
    assert.deepEqual(rows((await planMonthlyPayouts(w.deps, policy, "2026-09")).body["report"]), [], "nothing is left for another month");
    const ref = w.store.payouts.get(payout!.id)!.payoutRef!;
    for (let n = 0; n < 5 && w.store.payouts.get(payout!.id)!.state !== "paid"; n++) { w.fake.control.advancePayout(ref); await deliverAll(w); }
    assert.deepEqual(w.fake.control.balances().paidOut, { USD: 3600 });
  });

  /** The provider takes the next payout, and writing its answer down fails. */
  function loseTheRecord() {
    const deps = w.deps, { provider } = deps;
    w.deps = { ...deps, provider: { ...provider, requestPayout: async (request) => { const answer = await provider.requestPayout(request); w.store.failNext("transitionPayout"); w.deps = deps; return answer; } } };
  }

  it("a lost persistence response keeps the same payout key and never pays twice", async () => {
    const payoutId = await plannedPayout();
    const key = w.store.payouts.get(payoutId)!.idempotencyKey;
    loseTheRecord();
    const first = await executePlannedPayouts(w.deps, [payoutId]);
    assert.equal(rows(first.body["results"])[0].result, "write_failed");
    const balances = w.fake.control.balances();
    const retry = await executePlannedPayouts(w.deps, [payoutId]);
    assert.equal(rows(retry.body["results"])[0].result, "outcome_unknown");
    assert.equal(w.store.payouts.get(payoutId)!.idempotencyKey, key);
    assert.deepEqual(w.fake.control.balances(), balances);
    const again = await executePlannedPayouts(w.deps, [payoutId]);
    assert.equal(rows(again.body["results"])[0].result, "outcome_unknown");
    assert.deepEqual(w.fake.control.balances(), balances);
  });

  type Requested = ReturnType<PaymentSliceDeps["provider"]["requestPayout"]>;
  /** Every request for a payout is answered by `answer`, which is told how many there were; `real` asks the provider. */
  function answering(answer: (real: () => Requested, n: number) => Requested) {
    const { provider } = w.deps, seen = { requests: 0 };
    w.deps = { ...w.deps, provider: { ...provider, requestPayout: (request) => answer(() => provider.requestPayout(request), ++seen.requests) } };
    return seen;
  }
  const noAnswer = (reason: "provider_unreachable" | "rate_limited") => ({ status: "unavailable" as const, provider: w.deps.provider.id, reason, retriable: true, detail: "scripted" });
  const runOnce = async (payoutId: string) => rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0] as unknown;
  const hoursPass = (n: number) => { w.clock.now = new Date(w.clock.now.getTime() + n * 3_600_000); };

  it("a payout that may have left says so with its result: the answer lost, and the answer not written down", async () => {
    let payoutId = await plannedPayout();
    answering(async (real) => { await real(); return noAnswer("provider_unreachable"); });
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "outcome_unknown", unresolved: "payout_outcome_unknown" });
    w = world();
    payoutId = await plannedPayout();
    loseTheRecord();
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "write_failed", unresolved: "payout_outcome_unknown" });
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "outcome_unknown", unresolved: "payout_outcome_unknown" });
  });

  it("an unanswered dispatch is never retried inside or outside the provider key lifetime", async () => {
    const payoutId = await plannedPayout();
    const seen = answering(async (real) => { await real(); return noAnswer("provider_unreachable"); });
    const lost = { payoutId, result: "outcome_unknown", unresolved: "payout_outcome_unknown" };
    assert.deepEqual(await runOnce(payoutId), lost);
    hoursPass(20);
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "outcome_unknown", unresolved: "payout_outcome_unknown" });
    hoursPass(10);
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "outcome_unknown", unresolved: "payout_outcome_unknown" });
    assert.equal(seen.requests, 1);
  });

  it("the write before the request failed: nothing was sent, and the result says what the row says", async () => {
    for (const landed of [false, true]) {
      w = world();
      const payoutId = await plannedPayout(), deps = w.deps, seen = answering((real) => real());
      const transition = deps.store.transitionPayout;
      let lost = true;
      w.deps = { ...w.deps, store: { ...deps.store, transitionPayout: async (id, from, patch, expect) => {
        if (patch.failureCode !== "no_answer_recorded" || !lost) return transition(id, from, patch, expect);
        lost = false;
        if (landed) await transition(id, from, patch, expect);
        return { ok: false, conflict: false, detail: "scripted" };
      } } };
      assert.deepEqual([await runOnce(payoutId), seen.requests], [{ payoutId, result: "write_failed", ...(landed && { unresolved: "payout_outcome_unknown" }) }, 0]);
      hoursPass(landed ? 22 : 72);
      assert.deepEqual([await runOnce(payoutId), seen.requests], landed ? [{ payoutId, result: "outcome_unknown", unresolved: "payout_outcome_unknown" }, 0] : [{ payoutId, result: "requested" }, 1]);
    }
  });

  it("two runs at once: the one that comes second says what the first one recorded, not what it read before", async () => {
    const payoutId = await plannedPayout(), { store } = w.deps;
    const seen = answering((real) => real());
    let first: unknown;
    w.deps = { ...w.deps, store: { ...store, transitionPayout: async (id, from, patch, expect) => {
      if (patch.failureCode === "no_answer_recorded" && first === undefined) { first = null; first = await runOnce(payoutId); }
      return store.transitionPayout(id, from, patch, expect);
    } } };
    assert.deepEqual([await runOnce(payoutId), first, seen.requests], [{ payoutId, result: "changed_concurrently" }, { payoutId, result: "requested" }, 1]);
  });

  it("a worker that stopped after marking the payout leaves it open: neither worker resends", async () => {
    for (const [hours, result, requests] of [[22, "outcome_unknown", 0], [24, "outcome_unknown", 0]] as const) {
      w = world();
      const payoutId = await plannedPayout(), deps = w.deps;
      w.deps = { ...deps, provider: { ...deps.provider, requestPayout: () => Promise.reject(new Error("worker gone")) } };
      await assert.rejects(runOnce(payoutId), /worker gone/);
      w.deps = deps;
      const seen = answering((real) => real());
      hoursPass(hours);
      assert.deepEqual([await runOnce(payoutId), seen.requests], [{ payoutId, result, ...(requests ? {} : { unresolved: "payout_outcome_unknown" }) }, requests]);
    }
  });

  it("a payout the platform's own rules refuse was never sent: it can be sent, held or refunded later", async () => {
    const payoutId = await plannedPayout();
    answering(async (real, n) => n === 1 ? { status: "unavailable", provider: w.deps.provider.id, reason: "market_not_enabled", retriable: false, detail: "scripted" } : real());
    assert.deepEqual([await runOnce(payoutId), w.store.payouts.get(payoutId)!.failureCode], [{ payoutId, result: "retry_later:market_not_enabled" }, null]);
    hoursPass(72);
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "requested" });
  });

  it("only the dispatching worker can release a refused request", async () => {
    const payoutId = await plannedPayout(), refused = () => ({ status: "failed" as const, provider: w.deps.provider.id, reason: "provider_error" as const, retriable: false, detail: "scripted" });
    const tied = () => [...w.store.payments.values()].filter((p) => p.payoutId === payoutId).length;
    let other: unknown;
    answering(async (real, n) => {
      if (n > 1) { await real(); return noAnswer("provider_unreachable"); }
      other = await runOnce(payoutId);
      return refused();
    });
    const open = { unresolved: "payout_outcome_unknown" };
    assert.deepEqual([await runOnce(payoutId), other], [{ payoutId, result: "failed:provider_error" }, { payoutId, result: "outcome_unknown", ...open }]);
    assert.deepEqual([w.store.payouts.get(payoutId)!.state, tied()], ["failed", 0]);

    w = world();
    const alone = await plannedPayout();
    answering(async () => refused());
    assert.deepEqual([await runOnce(alone), w.store.payouts.get(alone)!.state], [{ payoutId: alone, result: "failed:provider_error" }, "failed"], "asked once, it is the answer");
  });

  it("a refusal that could not be written down leaves the payout open, and charges that could not be let go are named", async () => {
    const declined = () => answering(async () => ({ status: "declined", provider: w.deps.provider.id, reason: "insufficient_balance", detail: "scripted", value: null }));
    let payoutId = await plannedPayout();
    const { store } = w.deps;
    declined();
    w.deps = { ...w.deps, store: { ...store, transitionPayout: async (id, from, patch, expect) => patch.state === "failed" ? { ok: false, conflict: false, detail: "scripted" } : store.transitionPayout(id, from, patch, expect) } };
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "write_failed", unresolved: "payout_outcome_unknown" });
    w = world();
    payoutId = await plannedPayout();
    declined();
    w.deps = { ...w.deps, store: { ...w.deps.store, releasePayoutPayments: async () => ({ ok: false, conflict: false, detail: "scripted" }) } };
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "failed:insufficient_balance:payments_not_released", unresolved: "payout_not_settled" });
  });

  it("failed is settled while another worker books paid: it looks again and reverses that booking", async () => {
    const payoutId = await plannedPayout(), { ledger } = w.deps;
    w.store.payouts.set(payoutId, { ...w.store.payouts.get(payoutId)!, state: "failed", failureCode: "account_closed" });
    const payout = w.store.payouts.get(payoutId)!;
    let reads = 0;
    w.deps = { ...w.deps, ledger: { ...ledger, booked: async (key) => {
      if (++reads === 3) await ledger.post(planPayoutPaidPosting(payout, payout.updatedAt));
      return ledger.booked!(key);
    } } };
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "skipped_failed" });
    assert.deepEqual([await ledger.booked!(`rabpayout:${payoutId}:paid`), await ledger.booked!(`rabpayout:${payoutId}:returned`)], [{ ok: true, value: true }, { ok: true, value: true }]);
  });

  it("a paid payout the journal cannot be asked about is not called unbooked", async () => {
    const payoutId = await plannedPayout(), ready = w.deps;
    w.store.payouts.set(payoutId, { ...w.store.payouts.get(payoutId)!, state: "paid" });
    w.deps = { ...ready, ledger: LEDGER_NOT_AVAILABLE };
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "skipped_paid", unresolved: "payout_not_settled" });
    w.deps = { ...ready, ledger: { ...ready.ledger, booked: async () => ({ ok: false }) } };
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "skipped_paid", unresolved: "payout_not_settled" });
    w.deps = { ...ready, ledger: { ...ready.ledger, post: async () => ({ ok: false, reason: "rejected", detail: "scripted" }) } };
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "skipped_paid", unresolved: "payout_paid_not_booked" });
    w.deps = ready;
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "skipped_paid" });
  });

  it("a rate-limited request was never taken: the payout is unsent again, and a concurrent worker cannot send it", async () => {
    let payoutId = await plannedPayout();
    answering(async (real, n) => n === 1 ? noAnswer("rate_limited") : real());
    assert.deepEqual([await runOnce(payoutId), w.store.payouts.get(payoutId)!.failureCode], [{ payoutId, result: "retry_later:rate_limited" }, null]);
    hoursPass(72);
    assert.deepEqual(await runOnce(payoutId), { payoutId, result: "requested" });
    w = world();
    payoutId = await plannedPayout();
    let other: unknown;
    answering(async (real, n) => {
      if (n === 1) { other = await runOnce(payoutId); return noAnswer("rate_limited"); }
      await real();
      return noAnswer("provider_unreachable");
    });
    const first = await runOnce(payoutId);
    assert.deepEqual([other, first, w.store.payouts.get(payoutId)!.failureCode], [{ payoutId, result: "outcome_unknown", unresolved: "payout_outcome_unknown" },
      { payoutId, result: "retry_later:rate_limited" }, null]);

  });

  /** The Stripe adapter over a stubbed transport, with one paid charge that a refund request of this slice is sent to. */
  async function stripeCharge() {
    const env = { STRIPE_SECRET_KEY: "sk_test_slice", [STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV]: "express_platform_liable" } as unknown as NodeJS.ProcessEnv;
    const sim = createStripeSimulator({ env, nowMs: () => w.clock.now.getTime() });
    let transport: StripeTransport = sim.transport;
    const stripe = createStripeConnectProvider({ env, transport: (request) => transport(request), nowMs: () => w.clock.now.getTime() });
    const made = await stripe.createRecipient({ idempotencyKey: "r", profileId: "party", country: "US", entityType: "individual", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
    const recipientRef = made.status === "requires_action" ? made.value.recipientRef : assert.fail(made.status);
    sim.control.verifyAccount(recipientRef);
    const pi = okValue(await stripe.createPaymentIntent(await buildCharge({ key: "c", recipientRef })), "create"), intent = intentHandle(pi);
    okValue(await stripe.confirmPaymentIntent({ idempotencyKey: "c:confirm", intent, paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
    const { provider } = w.deps;
    w.deps = { ...w.deps, provider: { ...provider, refundPayment: (request) => stripe.refundPayment({ ...request, intent }) } };
    return { stripe, sim, refunds: () => sim.requests.filter((r) => r.method === "POST" && r.path === "/v1/refunds").length,
      /** What the processor is heard to say, when that is not what it did. */
      hear: (f: (request: Parameters<StripeTransport>[0], real: () => ReturnType<StripeTransport>) => ReturnType<StripeTransport>) => { transport = (request) => f(request, () => sim.transport(request)); } };
  }
  const KEY_REFUSED = { status: 403, body: { error: { type: "invalid_request_error", message: "(stub)" } } };
  const planned08 = async () => (await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08")).body;
  /** No payout can be planned while nobody knows whether this charge was refunded. */
  async function blocked() {
    assert.deepEqual([...w.store.refunds.values()].map((r) => [r.state, r.refundRef]), [["pending", null]]);
    const plan = await planned08();
    assert.deepEqual([rows(plan["report"]), rows(plan["ineligible"]).map((x) => x.reason), w.store.payouts.size], [[], ["refund_pending"], 0]);
  }

  for (const [answer, status, body] of [["a 200 with no body", 200, null], ["a 200 that is not an object", 200, "ok"], ["a redirect", 302, null], ["a 408", 408, null],
    ["a 408 in Stripe's own form", 408, { error: { type: "invalid_request_error" } }]] as const) {
    it(`${answer} to the first asking is no answer: the payout may have been made, and keeps its charges`, async () => {
      const payoutId = await plannedPayout();
      const stripe = createStripeConnectProvider({ env: { STRIPE_SECRET_KEY: "sk_test_slice" } as unknown as NodeJS.ProcessEnv, transport: async () => ({ status, body: body as never }) });
      const { provider } = w.deps;
      w.deps = { ...w.deps, provider: { ...provider, requestPayout: (request) => stripe.requestPayout(request) } };
      assert.deepEqual(await runOnce(payoutId), { payoutId, result: "outcome_unknown", unresolved: "payout_outcome_unknown" });
      assert.deepEqual([w.store.payouts.get(payoutId)!.state, w.store.payouts.get(payoutId)!.failureCode, charge().payoutId], ["planned", "no_answer_recorded", payoutId]);
    });
  }

  for (const delay of [23, 72, -1]) {
    it(`an uncertain refund after ${delay} hours cannot issue a second POST, even when the charge shows no refund`, async () => {
      await finalisedPayment();
      const s = await stripeCharge();
      let posts = 0;
      s.hear((request, real) => {
        if (request.method === "POST" && request.path === "/v1/refunds") {
          posts++;
          return Promise.resolve({ status: 503, body: null });
        }
        return real();
      });
      assert.equal((await part()).body["unresolved"], "refund_outcome_unknown");
      hoursPass(delay);
      const again = await part();
      assert.deepEqual([again.httpStatus, again.body["unresolved"], posts], [503, "refund_outcome_unknown", 1]);
      await blocked();
    });
  }

  it("at the retry cutoff the original refund is still discoverable without a second POST", async () => {
    await finalisedPayment();
    const s = await stripeCharge();
    s.sim.control.loseReplyTo("/v1/refunds");
    assert.equal((await part()).body["unresolved"], "refund_outcome_unknown");
    hoursPass(72);
    assert.equal((await part()).body["state"], "succeeded");
    assert.equal(s.refunds(), 1);
  });

  it("trying again inside the window cannot move the original refund cutoff", async () => {
    await finalisedPayment();
    const s = await stripeCharge();
    let posts = 0;
    s.hear((request, real) => {
      if (request.method !== "POST" || request.path !== "/v1/refunds") return real();
      posts++;
      return Promise.resolve({ status: 503, body: null });
    });
    await part();
    hoursPass(22);
    await part();
    assert.equal(posts, 2);
    hoursPass(1);
    await part();
    assert.equal(posts, 2);
    await blocked();
  });

  it("a refund whose answer was lost and whose retry is refused for the API key may have been made: no payout until that is known", async () => {
    await finalisedPayment();
    const s = await stripeCharge();
    s.sim.control.loseReplyTo("/v1/refunds");
    assert.deepEqual([(await part()).httpStatus, s.refunds()], [503, 1]);
    s.hear(async () => KEY_REFUSED);
    pastLease(w);
    const again = await part();
    assert.deepEqual([again.httpStatus, again.body["error"], again.body["unresolved"]], [503, "refund_failed", "refund_outcome_unknown"]);
    await blocked();
    s.hear((_request, real) => real());
    pastLease(w);
    const settled = await part();
    assert.deepEqual([settled.httpStatus, settled.body["state"], s.sim.violations], [202, "succeeded", []], "asked again, the processor names the refund the first request made");
  });

  it("a refund that was made, and then a charge that cannot be read again: no payout until that is known", async () => {
    await finalisedPayment();
    const s = await stripeCharge();
    s.hear((request, real) => s.refunds() > 0 && request.method === "GET" ? Promise.resolve(KEY_REFUSED) : real());
    const made = await part();
    assert.deepEqual([made.httpStatus, made.body["error"], made.body["unresolved"], s.refunds()], [503, "refund_failed", "refund_outcome_unknown", 1]);
    await blocked();
  });

  it("a refund refused at its one asking was not made: it is closed, the payout can be planned, and it can be asked for again", async () => {
    await finalisedPayment();
    const s = await stripeCharge();
    s.hear(async () => KEY_REFUSED);
    const refused = await part();
    assert.deepEqual([refused.httpStatus, refused.body["unresolved"], [...w.store.refunds.values()].map((r) => r.state)], [422, undefined, ["refused"]]);
    assert.equal(rows((await planned08())["report"])[0]!.result, "planned");
    s.hear((_request, real) => real());
    assert.deepEqual([(await part()).httpStatus, (await part()).httpStatus, s.refunds()], [202, 202, 1]);
  });

  // ── One refund, several callers ───────────────────────────────────────────
  // The clock of this file stands still, so every caller below writes in the same millisecond.
  type RefundAnswer = Awaited<ReturnType<FakePaymentProvider["refundPayment"]>>;
  const refusedAnswer = (): RefundAnswer => ({ status: "failed", provider: w.deps.provider.id, reason: "provider_error", retriable: false, detail: "scripted" });
  const refundNoAnswer = (): RefundAnswer => ({ status: "unavailable", provider: w.deps.provider.id, reason: "provider_unreachable", retriable: true, detail: "scripted" });
  /** The nth asking is answered by the nth script; `real` is the processor carrying it out. */
  function askings(...scripts: Array<(real: () => Promise<RefundAnswer>) => Promise<RefundAnswer>>) {
    const { provider } = w.deps, seen = { asked: 0 };
    w.deps = { ...w.deps, provider: { ...provider, refundPayment: (request) => scripts[seen.asked++]!(() => provider.refundPayment(request)) } };
    return seen;
  }
  const recorded = () => [...w.store.refunds.values()].map((r) => [r.state, r.refundRef !== null]);

  it("a second press while the first waits for its answer sends nothing, so the first one's refusal closes the refund", async () => {
    await finalisedPayment();
    let second: Awaited<ReturnType<typeof part>> | undefined;
    const seen = askings(async () => { second = await part(); return refusedAnswer(); }, async (real) => real());
    const first = await part();
    // Before the lease the second press was sent too, its stamp took the row from the first, and neither refusal could close it.
    assert.deepEqual([seen.asked, second!.httpStatus, second!.body["error"], first.httpStatus, recorded()], [1, 409, "refund_in_progress", 422, [["refused", false]]]);
    assert.equal((await part()).httpStatus, 202, "closed unsent, so asking again opens it at once");
  });

  it("the lease ends exactly when it says, whichever way the clocks differ", async () => {
    await finalisedPayment();
    const seen = askings(async () => refundNoAnswer(), async (real) => real());
    assert.equal((await part()).httpStatus, 503);
    const sentAt = Date.parse([...w.store.refunds.values()][0]!.updatedAt);
    for (const off of [1 - REFUND_LEASE_MS, REFUND_LEASE_MS - 1]) {
      w.clock.now = new Date(sentAt + off);
      const early = await part();
      assert.deepEqual([early.httpStatus, early.body["error"], seen.asked, recorded()], [409, "refund_in_progress", 1, [["pending", false]]]);
    }
    w.clock.now = new Date(sentAt + REFUND_LEASE_MS);
    assert.deepEqual([(await part()).httpStatus, seen.asked, recorded()], [202, 2, [["succeeded", true]]]);
  });

  it("refused for a first caller slower than its lease while a second one's request was taken: it stays open", async () => {
    await finalisedPayment();
    let second: number | undefined;
    const seen = askings(async () => { pastLease(w); second = (await part()).httpStatus; return refusedAnswer(); }, async (real) => { await real(); return refundNoAnswer(); });
    const first = await part();
    assert.deepEqual([seen.asked, second, first.httpStatus, first.body["unresolved"]], [2, 503, 503, "refund_outcome_unknown"]);
    await blocked();
  });

  for (const reason of ["rate_limited", "key_absent", "payments_disabled"]) it(`turned away once before it was sent (${reason}): a refusal of the next asking still closes it`, async () => {
    await finalisedPayment();
    askings(async () => ({ ...refundNoAnswer(), reason }) as RefundAnswer, async () => refusedAnswer());
    const busy = await part();
    assert.deepEqual([busy.httpStatus, busy.body["unresolved"], recorded()], [503, undefined, [["requested", false]]]);
    assert.deepEqual([rows((await planned08())["ineligible"]).map((x) => x.reason), w.store.payouts.size], [["refund_pending"], 0], "it is still asked for");
    assert.deepEqual([(await part()).httpStatus, recorded()], [422, [["refused", false]]]);
  });

  it("refused for a second caller while the first one's request, slower than its lease, is on its way: it stays open, and the first answer is recorded", async () => {
    await finalisedPayment();
    let second: Awaited<ReturnType<typeof part>> | undefined, between: unknown;
    askings(async (real) => { pastLease(w); second = await part(); between = recorded(); return real(); }, async () => refusedAnswer());
    const first = await part();
    assert.deepEqual([second!.httpStatus, second!.body["unresolved"], between], [503, "refund_outcome_unknown", [["pending", false]]]);
    assert.deepEqual([first.httpStatus, first.body["state"], recorded()], [202, "succeeded", [["succeeded", true]]], "whoever has asked since");
  });

  it("refused for a first caller slower than its lease once a second one's success is recorded: the success stands, and both are told of it", async () => {
    await finalisedPayment();
    let second: number | undefined;
    askings(async () => { pastLease(w); second = (await part()).httpStatus; return refusedAnswer(); }, (real) => real());
    const first = await part();
    assert.deepEqual([second, first.httpStatus, first.body["state"], first.body["replayed"], recorded()], [202, 202, "succeeded", true, [["succeeded", true]]]);
  });

  it("a late answer does not write over the provider's final event", async () => {
    await finalisedPayment();
    askings(async (real) => {
      const made = await real();
      await deliverAll(w);
      assert.deepEqual(recorded(), [["succeeded", true]], "premise: the event was recorded first");
      return made.status === "ok" ? { ...made, value: { ...made.value, state: "pending" } } : made;
    });
    const asked = await part();
    assert.deepEqual([asked.httpStatus, asked.body["state"], recorded()], [202, "succeeded", [["succeeded", true]]]);
  });

  it("a refund the provider has reported failed is not answered as one that is on its way", async () => {
    await finalisedPayment();
    askings(async (real) => {
      const made = await real();
      const [row] = [...w.store.refunds.values()];
      w.store.refunds.set(row!.id, { ...row!, state: "failed", refundRef: made.status === "ok" ? made.value.refundRef : "re_x" }); // what its event writes
      return refundNoAnswer();
    });
    const asked = await part();
    assert.deepEqual([asked.httpStatus, asked.body["error"], asked.body["state"], asked.body["unresolved"]], [422, "refund_failed", "failed", undefined]);
  });

  it("a refund that is found to have failed when it is asked for again says so, and the next asking is a new one", async () => {
    await finalisedPayment();
    const seen = askings(async () => refundNoAnswer(), async (real) => { const made = await real(); return made.status === "ok" ? { ...made, value: { ...made.value, state: "failed" } } : made; }, async (real) => real());
    assert.equal((await part()).httpStatus, 503);
    pastLease(w);
    const found = await part();
    assert.deepEqual([found.httpStatus, found.body["error"], found.body["state"], recorded()], [422, "refund_failed", "failed", [["failed", true]]]);
    assert.deepEqual([(await part()).httpStatus, seen.asked, w.store.refunds.size], [202, 3, 2]);
  });

  it("a caller that looked before the payout left sends nothing after it, even when the refund is `requested` again", async () => {
    await finalisedPayment();
    const seen = askings(async () => refusedAnswer());
    const { store } = w.deps, live = w.deps;
    let payoutId = "", stalled = false;
    const slow = { ...live, store: { ...store, updateRefund: async (...args: Parameters<typeof store.updateRefund>) => {
      if (args[1].state === "pending" && !stalled) {
        stalled = true;
        // Meanwhile: refused for another caller, which frees the charge; the payout goes; and a third caller reopens it.
        assert.equal((await part()).httpStatus, 422);
        payoutId = String(rows((await planned08())["report"])[0]!.payoutId);
        assert.equal((await runOnce(payoutId) as Row).result, "requested");
        const [row] = [...w.store.refunds.values()];
        assert.deepEqual(await store.updateRefund(row!.id, { state: "requested", updatedAt: stampAfter(row!.updatedAt, live.now()) }, { states: ["refused"] }), { ok: true });
      }
      return store.updateRefund(...args);
    } } };
    const late = await requestBookingRefund(slow, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "one" });
    assert.deepEqual([late.httpStatus, late.body["error"], seen.asked, charge().payoutId], [409, "prior_payout_review", 1, payoutId]);
  });

  const whole = (deps = w.deps) => requestBookingRefund(deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "service_unavailable" });
  const busyAnswer = () => ({ ...refundNoAnswer(), reason: "rate_limited" }) as RefundAnswer;

  it("a refund that was turned away, and whose charge is lost in a dispute since, is closed by the next asking", async () => {
    await finalisedPayment();
    const seen = askings(async () => busyAnswer());
    await part();
    w.store.payments.set(charge().id, { ...charge(), state: "reversed" });
    const again = await part();
    assert.deepEqual([again.httpStatus, again.body["error"], seen.asked, recorded()], [409, "payments_changed", 1, [["refused", false]]], "left open, it would hold the rest of the payout");
  });

  it("two refunds that nobody has sent do not wait for each other for good", async () => {
    await finalisedPayment();
    askings(async () => busyAnswer(), async (real) => real());
    // Both are asked for at once. One is turned away for now. The other sees it and stops, and its closing write is lost.
    const live = w.deps, { store } = live;
    w.deps = { ...live, store: { ...store, insertRefund: async (row) => { assert.equal((await whole(live)).httpStatus, 503); return store.insertRefund(row); },
      updateRefund: async (...args) => args[1].state === "refused" ? { ok: false, conflict: false, detail: "scripted" } : store.updateRefund(...args) } };
    const stopped = await part();
    w.deps = live;
    assert.deepEqual([stopped.body["error"], recorded()], ["refund_in_progress", [["requested", false], ["requested", false]]], "premise");
    assert.deepEqual([(await part()).body["error"], (await whole()).httpStatus, recorded()], ["refund_in_progress", 202, [["succeeded", true], ["refused", false]]]);
  });

  for (const [how, readable, expected] of [["reads", true, [200, undefined, undefined, true]], ["cannot read", false, [503, "refund_failed", "refund_outcome_unknown", undefined]]] as const) {
    it(`a call that recorded a refund, and ${how} its payment after a repeat has made it, does not say that nothing was refunded`, async () => {
      await finalisedPayment();
      const seen = askings(async (real) => real());
      const live = w.deps, { store } = live;
      let reads = 0;
      const late = await whole({ ...live, store: { ...store, listPaymentsForBooking: async (id) => {
        if (++reads !== 2) return store.listPaymentsForBooking(id);
        assert.equal((await whole(live)).httpStatus, 202);
        await deliverAll(w);
        return readable ? store.listPaymentsForBooking(id) : { ok: false, detail: "scripted" };
      } } });
      assert.deepEqual([late.httpStatus, late.body["error"], late.body["unresolved"], late.body["replayed"]], expected);
      assert.deepEqual([seen.asked, recorded()], [1, [["succeeded", true]]]);
    });
  }

  it("a refund whose outcome is unknown, asked for again while its payout cannot be read, is still unknown", async () => {
    await plannedPayout();
    const seen = askings(async (real) => { await real(); return refundNoAnswer(); });
    assert.equal((await part()).httpStatus, 503);
    pastLease(w);
    w.store.failNext("getPayout");
    const again = await part();
    assert.deepEqual([again.httpStatus, again.body["error"], again.body["unresolved"], seen.asked, recorded()], [503, "refund_failed", "refund_outcome_unknown", 1, [["pending", false]]]);
  });

  it("asked again, no refusal says what became of the first request: the payout stays open and keeps its charges", async () => {
    const payoutId = await plannedPayout(), provider = w.deps.provider.id;
    const failed = (reason: "provider_error" | "idempotency_conflict" | "payout_rejected") => ({ status: "failed" as const, provider, reason, retriable: false, detail: "scripted" });
    const answers = [noAnswer("provider_unreachable"), failed("provider_error"), failed("idempotency_conflict"), failed("payout_rejected"), { status: "declined" as const, provider, reason: "insufficient_balance" as const, detail: "scripted", value: null }];
    answering(async (_real, n) => answers[n - 1]!);
    for (let attempt = 0; attempt < answers.length; attempt++) {
      assert.deepEqual([await runOnce(payoutId), w.store.payouts.get(payoutId)!.state], [{ payoutId, result: "outcome_unknown", unresolved: "payout_outcome_unknown" }, "planned"]);
    }
    assert.equal([...w.store.payments.values()].filter((p) => p.payoutId === payoutId).length, 1);
  });

  // The test above never gets to its third answer, because a worker asks once. In these the conflict is the first answer.
  it("the provider had this payout's key for another request: it may have left, so it stays open, keeps its charges and is not asked for again", async () => {
    const payoutId = await plannedPayout(), plan = structuredClone(w.store.payouts.get(payoutId)!);
    const older = { idempotencyKey: plan.idempotencyKey, kind: "payout" as const, recipientRef: plan.recipientRef, amount: { amountMinor: plan.amountMinor - 1, currency: plan.currency }, reference: { kind: "rab_monthly_payout" as const, id: payoutId } };
    assert.equal((await w.deps.provider.requestPayout(older)).status, "ok", "an older server had another amount");
    const balances = w.fake.control.balances(), seen = answering((real) => real());
    for (let run = 0; run < 2; run++) {
      assert.deepEqual(await runOnce(payoutId), { payoutId, result: "outcome_unknown", unresolved: "payout_outcome_unknown" });
      assert.deepEqual([w.store.payouts.get(payoutId)!.state, w.store.payouts.get(payoutId)!.failureCode, [...w.store.payments.values()].filter((p) => p.payoutId === payoutId).length], ["planned", "no_answer_recorded", 1]);
      hoursPass(30);
    }
    assert.deepEqual([seen.requests, w.fake.control.balances()], [1, balances]);
  });

  it("the provider had this refund's key for another request: it may have been made, so it stays open and no other refund is recorded", async () => {
    await finalisedPayment();
    const { provider } = w.deps;
    let asked = 0;
    w.deps = { ...w.deps, provider: { ...provider, refundPayment: async (request) => {
      if (++asked === 1) assert.equal((await provider.refundPayment({ ...request, amountMinor: 1099 })).status, "ok", "an older server had another amount");
      return provider.refundPayment(request);
    } } };
    const first = await part();
    assert.deepEqual([first.httpStatus, first.body["reason"], first.body["unresolved"], recorded()], [422, "idempotency_conflict", "refund_outcome_unknown", [["pending", false]]]);
    pastLease(w);
    const again = await part();
    assert.deepEqual([again.httpStatus, again.body["unresolved"], recorded()], [422, "refund_outcome_unknown", [["pending", false]]]);
  });

  it("another total of the fee was asked for a moment ago: the provider's event about the refund is sent again until the fee is back", async () => {
    seedBooking(w);
    const paymentId = await paidBooking(w);
    w.store.payments.set(paymentId, { ...w.store.payments.get(paymentId)!, refundAllocation: { taxCreditMinor: 280, commissionCreditMinor: 280 } });
    const { provider } = w.deps;
    let conflicts = 2;
    w.deps = { ...w.deps, provider: { ...provider, returnPlatformFee: async (request) => conflicts-- > 0
      ? { status: "failed" as const, provider: provider.id, reason: "idempotency_conflict" as const, retriable: false, detail: "scripted" } : provider.returnPlatformFee(request) } };
    const r = await settleReviewedSegment(w.deps, { bookingId: BOOKING, adminUserId: ADMIN }, { state: "refund_due", refundDueMinor: 3080 });
    assert.deepEqual([r?.httpStatus, r?.body["platformFeeReturn"]], [202, "pending"]);
    const [event, ...more] = w.fake.control.webhooks.deliver().filter((d) => /refund/.test(String(d.rawBody)));
    assert.ok(event);
    assert.equal((await processPaymentWebhook(w.deps, event)).httpStatus, 503, "not done: the provider sends it again");
    for (const d of [event, ...more]) assert.equal((await processPaymentWebhook(w.deps, d)).httpStatus, 200);
    assert.equal(w.store.payments.get(paymentId)!.platformFeeRefundedMinor, 560);
  });

  // ── Two plans at once ─────────────────────────────────────────────────────
  const POLICY = { minimumByCurrency: { USD: 100 } };
  /** A charge of the same Buddy for another booking, paid like the first. */
  function secondCharge(): string {
    w.store.payments.set("second", { ...charge(), id: "second", bookingId: anotherBooking("booking-2"), idempotencyKey: "second", intentRef: "pi_second" });
    return "second";
  }
  const tied = () => Object.fromEntries([...w.store.payments.values()].map((p) => [p.id, p.payoutId]));
  const byMonth = (period: string) => [...w.store.payouts.values()].find((p) => p.period === period)!;
  /** Plan September, and let `meanwhile` happen once it has listed the unpaid charges, just before its first `write`. */
  function planSeptember(write: "insertPayout" | "transitionPayout" | "tie", meanwhile: (deps: PaymentSliceDeps) => Promise<unknown>, nth = 1) {
    const deps = w.deps, { store } = deps;
    let n = 0;
    const first = <A extends unknown[], R>(op: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => { if (++n === nth) await meanwhile(deps); return op(...args); };
    const patched = write === "tie" ? { updatePayment: first(store.updatePayment), movePaymentToPayout: first(store.movePaymentToPayout) } : { [write]: first(store[write] as never) };
    return planMonthlyPayouts({ ...deps, store: { ...store, ...patched } }, POLICY, "2026-09");
  }
  const october = () => { w.clock.now = new Date("2026-10-03T12:00:00.000Z"); };

  /** The database keeps these charges out of every payout, as it does when a review was opened after the planner had looked. */
  function keepsOut(...ids: string[]): void { refusesBy("write refused", ...ids); }
  /** And says why. */
  function refusesBy(detail: string, ...ids: string[]): void {
    const { store } = w.deps;
    w.deps = { ...w.deps, store: { ...store, movePaymentToPayout: async (held, payoutId, updatedAt) => (payoutId !== null && ids.includes(held.id) ? { ok: false, conflict: false, detail } : store.movePaymentToPayout(held, payoutId, updatedAt)) } };
  }
  /** Another Buddy with a paid booking. Their charge comes after those of the first one. */
  async function otherBuddy(): Promise<string> {
    const onboarded = await startRecipientOnboarding(w.deps, { userId: "other-buddy", country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
    const recipientRef = String(onboarded.body["recipientRef"]);
    w.fake.control.setRecipientOnboarding(recipientRef, "verified"); await deliverAll(w);
    w.store.payments.set("theirs", { ...charge(), id: "theirs", bookingId: anotherBooking("booking-3"), idempotencyKey: "theirs", intentRef: "pi_theirs", recipientRef, recipientPartyId: partyIdFor("other-buddy") });
    return "theirs";
  }

  it("the database keeps one charge out of the payout: the Buddy's other charge and every other Buddy are planned, and no plan is left half-way", async () => {
    for (const interrupted of [false, true]) for (const nth of [0, 1]) {
      w = world();
      const both = [await finalisedPayment(), secondCharge()], kept = both[nth]!, second = both[1 - nth]!, theirs = await otherBuddy();
      october();
      if (interrupted) { w.store.failNext("movePaymentToPayout"); assert.equal((await planMonthlyPayouts(w.deps, POLICY, "2026-09")).httpStatus, 503); }
      const without = w.deps;
      keepsOut(kept);
      for (let run = 0; run < 3; run++) {
        const plan = await planMonthlyPayouts(w.deps, POLICY, "2026-09");
        assert.deepEqual([plan.httpStatus, plan.body["ineligible"]], [200, run === 0 ? [{ paymentId: kept, reason: "held_by_the_database" }] : []], `run ${run}`);
        assert.deepEqual(rows(plan.body["report"]).map((l) => [l.result, l.reason, l.amountMinor]), run === 0 ? [["planned", null, 3600], ["planned", null, 3600]] : [["skipped", "already_planned", 3600]], `run ${run}: the month is planned, and a charge that was kept out waits for the next one`);
        const live = [...w.store.payouts.values()].filter((p) => p.state === "planned");
        assert.deepEqual(live.map((p) => p.bookingPaymentIds).sort(), [[second], [theirs]].sort());
        assert.deepEqual([tied()[kept], live.map((p) => p.id).sort()], [null, [tied()[second], tied()[theirs]].sort()]);
      }
      const mine = tied()[second]!;
      assert.deepEqual(await runOnce(mine), { payoutId: mine, result: "requested" });
      w.deps = without; w.clock.now = new Date("2026-11-03T12:00:00.000Z");
      assert.deepEqual(rows((await planMonthlyPayouts(w.deps, POLICY, "2026-10")).body["report"]).map((l) => [l.result, l.amountMinor]), [["planned", 3600]], "nothing holds it any more");
    }
  });

  it("the database does not let a planned payout leave because of one booking: the plan is taken back, and the Buddy's other charge is paid by the next one", async () => {
    for (const name of ["second_payment_undecided", "duplicate_capture_reconciliation_required"]) for (const lost of [false, true]) {
      w = world();
      const kept = await finalisedPayment(), second = await secondCharge();
      october();
      await planMonthlyPayouts(w.deps, POLICY, "2026-08");
      const first = tied()[kept]!, without = w.deps, { store } = w.deps, seen = answering((real) => real());
      assert.deepEqual(tied(), { [kept]: first, [second]: first });
      // The database looks at the charges of the payout, as its rule does. This server knows nothing of it.
      let refused = 0;
      w.deps = { ...w.deps, store: { ...store, transitionPayout: async (id, from, patch, expect) => (patch.failureCode === "no_answer_recorded" && tied()[kept] === id ? (refused++, { ok: false, conflict: false, detail: name }) : store.transitionPayout(id, from, patch, expect)) } };
      const word = name === "second_payment_undecided" ? "write refused" : name;
      refusesBy(word, kept);
      const told = async (own: string[]) => rows((await executePlannedPayouts(w.deps, [first], new Set(own))).body["results"])[0] as unknown;
      if (lost) {
        // The plan is taken back, and its charges cannot be let go yet: that is said, and running it again finishes it.
        w.store.failNext("movePaymentToPayout");
        assert.deepEqual([await told([]), w.store.payouts.get(first)!.state], [{ payoutId: first, result: name, unresolved: "payout_not_settled" }, "carried_forward"]);
      } else assert.deepEqual(await told([]), { payoutId: first, result: name });
      assert.deepEqual([await told([]), refused, seen.requests, tied()], [{ payoutId: first, result: "skipped_carried_forward" }, 1, 0, { [kept]: null, [second]: null }]);
      const next = await planMonthlyPayouts(w.deps, POLICY, "2026-09");
      assert.deepEqual([next.httpStatus, next.body["ineligible"]], [200, [{ paymentId: kept, reason: word === "write refused" ? "held_by_the_database" : word }]]);
      const mine = tied()[second]!;
      assert.deepEqual([await runOnce(mine), w.store.payouts.get(mine)!.amountMinor, tied()[kept]], [{ payoutId: mine, result: "requested" }, 3600, null]);
      w.deps = without; w.clock.now = new Date("2026-11-03T12:00:00.000Z");
      assert.deepEqual(rows((await planMonthlyPayouts(w.deps, POLICY, "2026-10")).body["report"]).map((l) => [l.result, l.amountMinor]), [["planned", 3600]], "decided, it is paid as well");
    }
  });

  it("an administrator is not told that the database holds their own booking", async () => {
    for (const name of ["second_payment_undecided", "duplicate_capture_reconciliation_required"]) for (const [own, said] of [[BOOKING, "payments_changed"], ["another", name]] as const) {
      w = world();
      const paymentId = await finalisedPayment();
      october();
      await planMonthlyPayouts(w.deps, POLICY, "2026-08");
      const payoutId = tied()[paymentId]!, { store } = w.deps;
      w.deps = { ...w.deps, store: { ...store, transitionPayout: async (id, from, patch, expect) => (patch.failureCode === "no_answer_recorded" ? { ok: false, conflict: false, detail: name } : store.transitionPayout(id, from, patch, expect)) } };
      assert.deepEqual(rows((await executePlannedPayouts(w.deps, [payoutId], new Set([own]))).body["results"]), [{ payoutId, result: said }]);
    }
  });

  it("nor when another run takes that plan back in between, so that nobody can see any more whose charges were in it", async () => {
    w = world();
    const paymentId = await finalisedPayment();
    october();
    await planMonthlyPayouts(w.deps, POLICY, "2026-08");
    const payoutId = tied()[paymentId]!, { store } = w.deps, name = "second_payment_undecided";
    let others: unknown = null;
    w.deps = { ...w.deps, store: { ...store, transitionPayout: async (id, from, patch, expect) => {
      if (patch.failureCode !== "no_answer_recorded") return store.transitionPayout(id, from, patch, expect);
      if (others === null) { others = "running"; others = rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"]); }
      return { ok: false, conflict: false, detail: name };
    } } };
    const told = rows((await executePlannedPayouts(w.deps, [payoutId], new Set([BOOKING]))).body["results"]);
    assert.deepEqual([others, tied()[paymentId], told], [[{ payoutId, result: name }], null, [{ payoutId, result: "payments_changed" }]]);
  });

  it("a charge planned and sent in another month in between stays in that payout, and the new one cannot be sent", async () => {
    const paymentId = await finalisedPayment();
    october();
    let august = "";
    const plan = await planSeptember("insertPayout", async (deps) => {
      august = String(rows((await planMonthlyPayouts(deps, POLICY, "2026-08")).body["report"])[0].payoutId);
      assert.equal(rows((await executePlannedPayouts(deps, [august])).body["results"])[0].result, "requested");
    });
    const line = rows(plan.body["report"])[0]!;
    assert.deepEqual([line.result, line.reason, tied()], ["skipped", "charges_changed", { [paymentId]: august }]);
    const september = byMonth("2026-09");
    assert.deepEqual([september.state, september.bookingPaymentIds, september.carryReason], ["carried_forward", [], "charges_changed"]);
    const asked = answering((real) => real());
    assert.deepEqual([await runOnce(september.id), asked.requests], [{ payoutId: september.id, result: "skipped_carried_forward" }, 0]);
    await deliverAll(w);
    for (let n = 0; n < 5 && w.store.payouts.get(august)!.state !== "paid"; n++) { w.fake.control.advancePayout(w.store.payouts.get(august)!.payoutRef!); await deliverAll(w); }
    assert.deepEqual([w.store.payouts.get(august)!.state, w.fake.control.balances().paidOut], ["paid", { USD: 3600 }]);
  });

  it("a plan that lost one of its charges lets the others go, and the next plan takes them", async () => {
    const first = await finalisedPayment(), second = secondCharge();
    october();
    const plan = await planSeptember("tie", async () => { w.store.payments.set(second, { ...w.store.payments.get(second)!, payoutId: "august" }); }, 2);
    assert.deepEqual([rows(plan.body["report"])[0]!.reason, tied()], ["charges_changed", { [first]: null, [second]: "august" }]);
    const again = rows((await planMonthlyPayouts(w.deps, POLICY, "2026-09")).body["report"])[0]!;
    assert.deepEqual([again.result, again.paymentCount, again.amountMinor, tied()[first], again.payoutId === byMonth("2026-09").id], ["planned", 1, 3600, again.payoutId, false], "in a new payout");
  });

  it("a charge that changed after it was read is not planned at its old amount", async () => {
    const paymentId = await finalisedPayment();
    october();
    const plan = await planSeptember("tie", async () => { w.store.payments.set(paymentId, { ...charge(), amountRefundedMinor: 1100, state: "partially_refunded", updatedAt: "2026-10-03T12:00:01.000Z" }); });
    assert.deepEqual([rows(plan.body["report"])[0]!.reason, byMonth("2026-09").state, tied()], ["charges_changed", "carried_forward", { [paymentId]: null }]);
    const again = rows((await planMonthlyPayouts(w.deps, POLICY, "2026-09")).body["report"])[0]!;
    assert.deepEqual([again.result, again.amountMinor < 3600], ["planned", true]);
  });

  it("planning finished by a second run: a charge another month has taken since is not moved, and the old plan is taken back", async () => {
    const first = await finalisedPayment(), second = secondCharge();
    october();
    await assert.rejects(planSeptember("tie", async () => { throw new Error("the worker stops"); }, 2));
    assert.deepEqual(Object.values(tied()).filter(Boolean).length, 1, "premise: one of two was tied");
    const left = tied()[first] ? second : first, kept = left === first ? second : first;
    // The second run reads the unpaid charge, and August takes it before it is tied.
    const plan = await planSeptember("tie", async () => { w.store.payments.set(left, { ...w.store.payments.get(left)!, payoutId: "august" }); });
    assert.deepEqual([rows(plan.body["report"])[0]!.reason, tied(), byMonth("2026-09").state], ["charges_changed", { [left]: "august", [kept]: null }, "carried_forward"]);
  });

  it("planning finished by a second run while the first goes on: the charges are tied once, and the payout is sent once", async () => {
    await finalisedPayment(); secondCharge();
    october();
    const plan = await planSeptember("tie", (deps) => planMonthlyPayouts(deps, POLICY, "2026-09"), 2);
    const september = byMonth("2026-09");
    assert.deepEqual([rows(plan.body["report"])[0]!.result, september.state, Object.values(tied())], ["planned", "planned", [september.id, september.id]]);
    const asked = answering(async () => noAnswer("provider_unreachable"));
    await runOnce(september.id); await runOnce(september.id);
    assert.equal(asked.requests, 1);
  });

  it("the same month planned by another run between the look and the write: it is that run's plan, and planning goes on", async () => {
    await finalisedPayment();
    october();
    const plan = await planSeptember("insertPayout", (deps) => planMonthlyPayouts(deps, POLICY, "2026-09"));
    const september = byMonth("2026-09");
    assert.deepEqual([plan.httpStatus, rows(plan.body["report"])[0]!.reason, september.state, Object.values(tied())], [200, "planned_by_another_run", "planned", [september.id]]);
  });

  it("a planner that stopped, and a charge that was partly refunded before the second run: the old plan does not stand", async () => {
    await finalisedPayment(); secondCharge();
    october();
    await assert.rejects(planSeptember("tie", async () => { throw new Error("the worker stops"); }, 2));
    const left = Object.entries(tied()).find(([, t]) => t === null)![0];
    w.store.payments.set(left, { ...w.store.payments.get(left)!, amountRefundedMinor: 1100, state: "partially_refunded", updatedAt: "2026-10-03T12:00:01.000Z" });
    assert.equal(rows((await planMonthlyPayouts(w.deps, POLICY, "2026-09")).body["report"])[0]!.reason, "charges_changed");
    const again = rows((await planMonthlyPayouts(w.deps, POLICY, "2026-09")).body["report"])[0]!;
    assert.deepEqual([again.result, again.paymentCount, again.amountMinor < 7200, new Set(Object.values(tied()))], ["planned", 2, true, new Set([again.payoutId])]);
  });

  it("a worker that is slow to let a charge go, while another plans and runs the month: no charge is free of a payout that left", async () => {
    const first = await finalisedPayment(), second = secondCharge();
    october();
    const live = w.deps, { store } = live;
    // The other run listed `first` as unpaid before this one tied it, and goes on once this one's plan is taken back.
    let listed!: () => void, goOn!: () => void;
    const hasListed = new Promise<void>((r) => { listed = r; }), mayGoOn = new Promise<void>((r) => { goOn = r; });
    const other = { ...live, store: { ...store, findPayoutByKey: async (key: string) => { listed(); await mayGoOn; return store.findPayoutByKey(key); } } };
    let running: Promise<unknown> | undefined;
    const slow = { ...live, store: { ...store, movePaymentToPayout: async (...args: Parameters<typeof store.movePaymentToPayout>) => {
      if (args[1] !== null && !running) {
        w.store.payments.set(second, { ...w.store.payments.get(second)!, payoutId: "august" });
        running = planMonthlyPayouts(other, POLICY, "2026-09");
        await hasListed;
      }
      if (args[1] === null) { goOn(); await running; for (const id of [...w.store.payouts.keys()]) await executePlannedPayouts(live, [id]); }
      return store.movePaymentToPayout(...args);
    } } };
    const asked = answering((real) => real());
    await planMonthlyPayouts(slow, POLICY, "2026-09");
    const left = [...w.store.payouts.values()].filter((p) => p.state !== "carried_forward" && p.state !== "canceled");
    assert.deepEqual([left.map((p) => p.bookingPaymentIds), asked.requests, tied()[first]], [[], 0, null], "nothing was sent, and the charge is free for the next plan");
    assert.equal(rows((await planMonthlyPayouts(live, POLICY, "2026-09")).body["report"])[0]!.result, "planned");
  });

  it("a plan that was held and released, then taken back, keeps who did it and why", async () => {
    const first = await finalisedPayment(); secondCharge();
    october();
    await assert.rejects(planSeptember("tie", async () => { throw new Error("the worker stops"); }, 2));
    const old = byMonth("2026-09");
    for (const action of ["hold", "release"] as const) assert.equal((await holdOrReleasePayout(w.deps, { payoutId: old.id, action, reason: "a second look", actorUserId: ADMIN })).httpStatus, 200);
    const free = Object.entries(tied()).find(([, t]) => t === null)![0];
    w.store.payments.set(free, { ...w.store.payments.get(free)!, payoutId: "august" });
    assert.equal((await runOnce(old.id) as Row).result, "payments_changed");
    const again = rows((await planMonthlyPayouts(w.deps, POLICY, "2026-09")).body["report"])[0]!;
    const kept = w.store.payouts.get(old.id)!;
    assert.deepEqual([again.result, again.payoutId === old.id, kept.state, kept.releaseReason, kept.heldBy !== null, first in tied()], ["planned", false, "carried_forward", "a second look", true, true]);
  });

  it("a worker that stops while it takes a plan back leaves nothing stuck: running the payout again lets the charges go", async () => {
    const first = await finalisedPayment(), second = secondCharge();
    october();
    const { store } = w.deps, live = w.deps;
    w.deps = { ...live, store: { ...store, transitionPayout: async (...args) => { const r = await store.transitionPayout(...args); if (args[2].state === "carried_forward") throw new Error("the worker stops"); return r; } } };
    await assert.rejects(planSeptember("tie", async () => { w.store.payments.set(second, { ...w.store.payments.get(second)!, payoutId: "august" }); }, 2));
    w.deps = live;
    const september = byMonth("2026-09");
    assert.deepEqual([september.state, tied()[first]], ["carried_forward", september.id], "premise: taken back, and its charge still in it");
    assert.deepEqual(await runOnce(september.id), { payoutId: september.id, result: "skipped_carried_forward" });
    assert.equal(tied()[first], null);
    assert.equal(rows((await planMonthlyPayouts(live, POLICY, "2026-09")).body["report"])[0]!.result, "planned");
  });

  it("a planner that stopped, and another month that took its other charge since: running the old payout takes it back", async () => {
    const first = await finalisedPayment(), second = secondCharge();
    october();
    await assert.rejects(planSeptember("tie", async () => { throw new Error("the worker stops"); }, 2));
    const september = byMonth("2026-09"), left = tied()[first] ? second : first, kept = left === first ? second : first;
    w.store.payments.set(left, { ...w.store.payments.get(left)!, payoutId: "august" });
    assert.deepEqual([rows((await planMonthlyPayouts(w.deps, POLICY, "2026-09")).body["report"]), tied()[kept]], [[], september.id], "premise: nothing unpaid is left, so planning does not look at it");
    const asked = answering((real) => real());
    assert.deepEqual([await runOnce(september.id), asked.requests], [{ payoutId: september.id, result: "payments_changed" }, 0]);
    assert.deepEqual([w.store.payouts.get(september.id)!.state, tied()], ["carried_forward", { [kept]: null, [left]: "august" }]);
    assert.equal(rows((await planMonthlyPayouts(w.deps, POLICY, "2026-09")).body["report"])[0]!.result, "planned");
  });

  it("an ended payout whose journal cannot be read says so, and the next run settles it", async () => {
    const payoutId = await plannedPayout(), ready = w.deps;
    w.store.payouts.set(payoutId, { ...w.store.payouts.get(payoutId)!, state: "failed", failureCode: "account_closed" });
    const tied = () => [...w.store.payments.values()].filter((p) => p.payoutId === payoutId).length;
    w.deps = { ...ready, ledger: LEDGER_NOT_AVAILABLE };
    assert.deepEqual([await runOnce(payoutId), tied()], [{ payoutId, result: "skipped_failed", unresolved: "payout_not_settled" }, 1]);
    w.deps = ready;
    assert.deepEqual([await runOnce(payoutId), tied()], [{ payoutId, result: "skipped_failed" }, 0]);
  });

  async function lostPayoutResponse() {
    const payoutId = await plannedPayout();
    loseTheRecord();
    const first = await executePlannedPayouts(w.deps, [payoutId]);
    assert.equal(rows(first.body["results"])[0].result, "write_failed");
    const delivery = w.fake.control.webhooks.deliver().find((entry) => JSON.parse(entry.rawBody).data.kind === "payout")!;
    assert.ok(delivery);
    const payoutRef = String(JSON.parse(delivery.rawBody).data.payout.payoutRef);
    return { payoutId, delivery, payoutRef };
  }

  for (const revoked of ["identity_removed", "identity_revoked", "recipient_restricted"] as const) {
    it(`payout recovery reconciles signed paid events after ${revoked} without requesting funds again`, async () => {
      const { payoutId, delivery, payoutRef } = await lostPayoutResponse();
      if (revoked === "identity_removed") w.store.removeIdentity(BUDDY);
      if (revoked === "identity_revoked") w.deps = { ...w.deps, personVerified: async () => "not_verified" };
      if (revoked === "recipient_restricted") w.fake.control.setRecipientOnboarding(w.store.payouts.get(payoutId)!.recipientRef, "restricted");
      let requests = 0;
      const provider = w.deps.provider;
      w.deps = { ...w.deps, provider: { ...provider, requestPayout: async (request) => { requests++; return provider.requestPayout(request); } } };
      const retry = await executePlannedPayouts(w.deps, [payoutId]);
      assert.equal(rows(retry.body["results"])[0].result, "outcome_unknown");

      w.fake.control.advancePayout(payoutRef);
      w.fake.control.advancePayout(payoutRef);
      const paid = w.fake.control.webhooks.deliver().find((entry) => JSON.parse(entry.rawBody).data.payout?.state === "paid")!;
      const result = await processPaymentWebhook(w.deps, paid);
      assert.equal(result.body["outcome"], "applied");
      assert.equal(w.store.payouts.get(payoutId)!.payoutRef, payoutRef);
      assert.equal(w.store.payouts.get(payoutId)!.state, "paid");
      assert.equal(w.ledger.balance("user_payable", BUDDY_PARTY, "USD"), 0);
      const posting = w.ledger.postings.get(`rabpayout:${payoutId}:paid`)!;
      assert.equal(posting.externalRef, payoutRef);
      const postingCount = w.ledger.postings.size;
      assert.equal((await processPaymentWebhook(w.deps, paid)).body["outcome"], "duplicate");
      assert.equal((await processPaymentWebhook(w.deps, delivery)).body["outcome"], "stale");
      assert.equal(w.ledger.postings.size, postingCount);
      assert.equal(requests, 0);
      assert.equal(w.fake.control.balances().paidOut["USD"], 3600);
    });
  }

  for (const mismatch of ["provider", "event_provider", "account", "recipient", "amount", "currency", "kind", "livemode", "reference_kind", "reference_id", "reference_missing", "reference_malformed", "endpoint", "existing_ref", "carried_forward"] as const) {
    it(`payout recovery refuses signed events with ${mismatch} mismatch`, async () => {
      const { payoutId, delivery } = await lostPayoutResponse();
      const event = JSON.parse(delivery.rawBody);
      const snap = event.data.payout;
      snap.state = "paid";
      if (mismatch === "provider") w.store.payouts.set(payoutId, { ...w.store.payouts.get(payoutId)!, provider: "another-provider" });
      if (mismatch === "event_provider") w.deps = { ...w.deps, provider: { ...w.deps.provider, id: "another-provider" } };
      if (mismatch === "account") event.account = "another-account";
      if (mismatch === "recipient") snap.recipientRef = "another-account";
      if (mismatch === "amount") snap.amount.amountMinor++;
      if (mismatch === "currency") snap.amount.currency = "GBP";
      if (mismatch === "kind") snap.kind = "transfer";
      if (mismatch === "livemode") snap.livemode = true;
      if (mismatch === "reference_kind") snap.reference.kind = "another_kind";
      if (mismatch === "reference_id") snap.reference.id = "unknown-payout";
      if (mismatch === "reference_missing") snap.reference = null;
      if (mismatch === "reference_malformed") snap.reference = { kind: "rab_monthly_payout" };
      if (mismatch === "existing_ref") w.store.payouts.set(payoutId, { ...w.store.payouts.get(payoutId)!, payoutRef: "another-payout" });
      if (mismatch === "carried_forward") w.store.payouts.set(payoutId, { ...w.store.payouts.get(payoutId)!, state: "carried_forward" });
      const original = structuredClone(w.store.payouts.get(payoutId));
      const postingCount = w.ledger.postings.size;
      const signed = w.fake.control.webhooks.signRawBody(JSON.stringify(event), mismatch === "endpoint" ? "platform" : "connect");
      const verified = await w.deps.provider.verifyAndParseWebhook(signed);
      assert.equal(verified.status, "ok");
      const result = await processPaymentWebhook(w.deps, signed);
      assert.notEqual(result.body["outcome"], "applied");
      assert.deepEqual(w.store.payouts.get(payoutId), original);
      assert.equal(w.ledger.postings.size, postingCount);
    });
  }

  it("payout recovery retries a failed reference write before posting money", async () => {
    const { payoutId, payoutRef } = await lostPayoutResponse();
    w.fake.control.advancePayout(payoutRef);
    w.fake.control.advancePayout(payoutRef);
    const paid = w.fake.control.webhooks.deliver().find((entry) => JSON.parse(entry.rawBody).data.payout?.state === "paid")!;
    const postingCount = w.ledger.postings.size;
    w.store.failNext("transitionPayout");
    assert.equal((await processPaymentWebhook(w.deps, paid)).httpStatus, 503);
    assert.equal(w.store.payouts.get(payoutId)!.payoutRef, null);
    assert.equal(w.ledger.postings.size, postingCount);
    assert.equal((await processPaymentWebhook(w.deps, paid)).body["outcome"], "applied");
    assert.equal(w.store.payouts.get(payoutId)!.state, "paid");
    assert.equal(w.ledger.postings.size, postingCount + 1);
  });

  it("payout recovery rejects an invalid signature before binding the reference", async () => {
    const { payoutId, delivery } = await lostPayoutResponse();
    const original = structuredClone(w.store.payouts.get(payoutId));
    const postingCount = w.ledger.postings.size;
    const result = await processPaymentWebhook(w.deps, { ...delivery, rawBody: delivery.rawBody.replace('"pending"', '"paid"') });
    assert.equal(result.httpStatus, 400);
    assert.deepEqual(w.store.payouts.get(payoutId), original);
    assert.equal(w.ledger.postings.size, postingCount);
  });

  it("payout recovery does not overwrite a competing reference binding", async () => {
    const { payoutId, delivery } = await lostPayoutResponse();
    const transition = w.store.transitionPayout.bind(w.store);
    const postingCount = w.ledger.postings.size;
    w.store.transitionPayout = async (id, from, patch) => {
      w.store.payouts.set(payoutId, { ...w.store.payouts.get(payoutId)!, state: "requested", payoutRef: "competing-payout" });
      w.store.transitionPayout = transition;
      return transition(id, from, patch);
    };
    assert.equal((await processPaymentWebhook(w.deps, delivery)).httpStatus, 503);
    assert.equal((await processPaymentWebhook(w.deps, delivery)).httpStatus, 503);
    assert.equal(w.store.payouts.get(payoutId)!.payoutRef, "competing-payout");
    assert.equal(w.ledger.postings.size, postingCount);
  });

  it("payout recovery recognises an accepted transfer even if an admin held the local row afterward", async () => {
    const { payoutId, delivery, payoutRef } = await lostPayoutResponse();
    // A hold is now refused for a payout that may have left (Independent B), so the row is held the way an earlier
    // version could hold it. The provider's receipt must still be recognised for such a row.
    const before = structuredClone(w.store.payouts.get(payoutId));
    const refused = await holdOrReleasePayout(w.deps, { payoutId, action: "hold", reason: "review pending", actorUserId: ADMIN });
    assert.deepEqual([refused.httpStatus, refused.body["error"], w.store.payouts.get(payoutId)], [409, "payout_outcome_unknown", before]);
    w.store.payouts.set(payoutId, { ...before!, state: "held", holdReason: "review pending", heldBy: ADMIN, heldAt: w.clock.now.toISOString() });
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0].result, "skipped_held");
    assert.equal((await processPaymentWebhook(w.deps, delivery)).body["outcome"], "applied");
    assert.equal(w.store.payouts.get(payoutId)!.payoutRef, payoutRef);
    assert.equal(w.store.payouts.get(payoutId)!.state, "pending");
  });
});

describe("monthly payouts: finalised, completed, verified; small balances carried forward", () => {
  async function completedAndFinalised(): Promise<void> {
    await paidBooking(w);
    const b = w.store.bookings.get(BOOKING)!;
    w.store.bookings.set(BOOKING, { ...b, status: "completed", completedAt: "2026-08-20T18:00:00.000Z", disputeWindowExpiresAt: "2026-08-23T18:00:00.000Z" });
    w.clock.now = new Date("2026-09-03T00:00:00.000Z");
  }

  it("NO minimum configured for the currency -> nothing is paid, the balance is carried forward with that reason", async () => {
    await completedAndFinalised();
    const r = await planMonthlyPayouts(w.deps, { minimumByCurrency: {} }, "2026-08");
    assert.equal(r.httpStatus, 200);
    const line = rows(r.body["report"])[0];
    assert.equal(line.result, "carried_forward");
    assert.equal(line.reason, "payout_minimum_not_configured");
    assert.equal([...w.store.payments.values()][0]?.payoutId, null, "the payment rolls into the next plan");
  });

  it("below the configured minimum -> carried forward; at or above -> planned", async () => {
    await completedAndFinalised();
    const low = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 5000 } }, "2026-08");
    assert.equal(rows(low.body["report"])[0].reason, "below_minimum");
    const ok = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 2000 } }, "2026-08");
    const line = rows(ok.body["report"])[0];
    assert.equal(line.result, "planned");
    assert.equal(line.amountMinor, 3600, "the buddy's net: captured 4400 - platform fee 800");
  });

  it("an open dispute window, an uncompleted booking or an unverified buddy is not paid", async () => {
    await completedAndFinalised();
    const b = w.store.bookings.get(BOOKING)!;
    w.store.bookings.set(BOOKING, { ...b, disputeWindowExpiresAt: "2026-09-10T00:00:00.000Z" });
    const open = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08");
    assert.equal(rows(open.body["ineligible"])[0].reason, "dispute_window_open");
    w.store.bookings.set(BOOKING, { ...b, completedAt: null });
    const notDone = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08");
    assert.equal(rows(notDone.body["ineligible"])[0].reason, "not_completed");
    w.store.bookings.set(BOOKING, b);
    w.deps = { ...w.deps, personVerified: async () => "not_verified" };
    const unverified = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08");
    assert.equal(rows(unverified.body["report"])[0].reason, "recipient_not_verified");
    assert.equal(w.store.payouts.size, 0);
  });

  it("F5 an UNREADABLE buddy verification is never paid: skipped as verification_unreadable, no payout row", async () => {
    await completedAndFinalised();
    w.deps = { ...w.deps, personVerified: async () => "unreadable" };
    const plan = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08");
    assert.equal(rows(plan.body["report"])[0].reason, "verification_unreadable");
    assert.equal(rows(plan.body["report"])[0].result, "skipped");
    assert.equal(w.store.payouts.size, 0);
  });

  it("plan -> hold (skipped by execute) -> release -> execute -> signed paid webhook -> booked; the buddy's books clear", async () => {
    await completedAndFinalised();
    const plan = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 1000 } }, "2026-08");
    const payoutId = String(rows(plan.body["report"])[0].payoutId);
    const held = await holdOrReleasePayout(w.deps, { payoutId, action: "hold", reason: "fraud review", actorUserId: ADMIN });
    assert.equal(held.httpStatus, 200);
    const skipped = await executePlannedPayouts(w.deps, [payoutId]);
    assert.equal(rows(skipped.body["results"])[0].result, "skipped_held");
    assert.equal((await holdOrReleasePayout(w.deps, { payoutId, action: "release", reason: "review cleared", actorUserId: ADMIN })).httpStatus, 200);
    const ex = await executePlannedPayouts(w.deps, [payoutId]);
    assert.equal(rows(ex.body["results"])[0].result, "requested");
    const ref = w.store.payouts.get(payoutId)!.payoutRef!;
    while (w.store.payouts.get(payoutId)!.state !== "paid") {
      w.fake.control.advancePayout(ref);
      await deliverAll(w);
      if (w.fake.control.webhooks.pending().length === 0 && w.store.payouts.get(payoutId)!.lastSnapshot?.state === "paid") break;
    }
    assert.equal(w.store.payouts.get(payoutId)?.state, "paid");
    assert.equal(w.ledger.balance("user_payable", BUDDY_PARTY, "USD"), 0, "the buddy is owed nothing after the payout");
    assert.equal(w.ledger.balance("processor_clearing", null, "USD"), 800, "only the platform's fee and tax remain with the processor");
    assert.equal(w.fake.control.balances().paidOut["USD"], 3600);
  });

  it("a payout the provider REJECTS is failed and its payments are released to the next plan", async () => {
    await completedAndFinalised();
    const plan = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 1000 } }, "2026-08");
    const payoutId = String(rows(plan.body["report"])[0].payoutId);
    w.fake.control.script.failNextPayout("at_request", "account_closed");
    const ex = await executePlannedPayouts(w.deps, [payoutId]);
    assert.match(String(rows(ex.body["results"])[0].result), /^failed:/);
    assert.equal(w.store.payouts.get(payoutId)?.state, "failed");
    assert.equal([...w.store.payments.values()][0]?.payoutId, null);
    assert.equal(w.ledger.balance("user_payable", BUDDY_PARTY, "USD"), -3600, "nothing was booked as paid");
  });

  it("a hold needs a reason; only a planned payout can be held", async () => {
    await completedAndFinalised();
    const plan = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 1000 } }, "2026-08");
    const payoutId = String(rows(plan.body["report"])[0].payoutId);
    assert.equal((await holdOrReleasePayout(w.deps, { payoutId, action: "hold", reason: "", actorUserId: ADMIN })).httpStatus, 400);
    assert.equal((await holdOrReleasePayout(w.deps, { payoutId, action: "release", reason: "review cleared", actorUserId: ADMIN })).httpStatus, 409);
  });

  it("a month is paid out only after it ends", async () => {
    await completedAndFinalised();
    w.clock.now = new Date("2026-08-25T00:00:00.000Z");
    assert.equal((await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 1 } }, "2026-08")).httpStatus, 409);
  });
});

// ── Step 5(b): a DECLINED confirmation cancels the provider's intent ──────────
// A declined confirm leaves the provider's intent open (requires_payment_method):
// the payer's card form could still complete it later against a booking this
// tree has marked failed. The slice now cancels it through the contract
// (cancelPaymentIntent, reason "abandoned", key `<attempt key>:cancel`). A
// cancel that fails is RECORDED (provider_cancel_owed) and retried on the next
// checkout for the booking, under the same key.
describe("Step 5(b): a declined confirmation cancels the intent through the contract", () => {
  const intentOf = async (p: { intentRef: string | null; chargeModel: any; recipientRef: string }) => {
    const r = await w.deps.provider.getPaymentIntent({ intentRef: p.intentRef as string, chargeModel: p.chargeModel, recipientRef: p.recipientRef });
    assert.equal(r.status, "ok", JSON.stringify(r));
    return r.status === "ok" ? r.value.state : null;
  };
  const declined = async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    w.fake.control.script.declineNextConfirm("card_declined");
    return confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm_bad", returnUrl: null });
  };

  it("B1 the declined attempt's intent is CANCELED at the provider, and nothing is owed", async () => {
    const f = await declined();
    assert.equal(f.httpStatus, 402);
    const p = [...w.store.payments.values()][0]!;
    assert.equal(await intentOf(p), "canceled");
    assert.equal(p.providerCancelOwed, false);
    assert.equal(p.state, "failed");
  });

  it("B2 a cancel that FAILS is recorded (provider_cancel_owed) and the traveller still gets the decline", async () => {
    w.fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    const f = await declined();
    assert.equal(f.httpStatus, 402, JSON.stringify(f.body));
    assert.equal(f.body["error"], "payment_declined");
    const p = [...w.store.payments.values()][0]!;
    assert.equal(p.providerCancelOwed, true, "the owed cancellation is recorded");
    assert.notEqual(await intentOf(p), "canceled");
  });

  it("B3 the owed cancel is RETRIED on the next checkout (same key), then cleared; the new attempt proceeds", async () => {
    w.fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    await declined();
    const first = [...w.store.payments.values()][0]!;
    const retry = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(retry.httpStatus, 201, JSON.stringify(retry.body));
    const after = w.store.payments.get(first.id)!;
    assert.equal(await intentOf(after), "canceled");
    assert.equal(after.providerCancelOwed, false);
    assert.equal(w.store.payments.size, 2);
  });

  it("keeps a second checkout closed when the earlier intent captured before its webhook arrived", async () => {
    w.fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    await declined();
    const first = [...w.store.payments.values()][0]!;
    const intent = { intentRef: first.intentRef!, chargeModel: first.chargeModel, recipientRef: first.recipientRef };
    const captured = await w.deps.provider.confirmPaymentIntent({
      intent, idempotencyKey: "fixture-late-confirm", paymentMethodRef: "fake_pm_good", returnUrl: null,
    });
    assert.equal(captured.status, "ok");
    assert.equal(await intentOf(first), "succeeded");
    const retry = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(retry.httpStatus, 503);
    assert.equal(retry.body["reason"], "provider_cancel_owed");
    assert.doesNotMatch(String(retry.body["message"]), /no charge/i);
    assert.equal(w.store.payments.get(first.id)?.providerCancelOwed, true);
    await deliverAll(w);
    assert.equal(w.store.payments.get(first.id)?.providerCancelOwed, false);
    const final = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(final.body["error"], "already_paid");
    assert.equal(w.store.payments.size, 1);
  });

  it("can replace an intent independently confirmed canceled without capture", async () => {
    w.fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    await declined();
    const first = [...w.store.payments.values()][0]!;
    const intent = { intentRef: first.intentRef!, chargeModel: first.chargeModel, recipientRef: first.recipientRef };
    const result = await w.deps.provider.cancelPaymentIntent({ intent, idempotencyKey: "fixture-external-cancel", reason: "abandoned" });
    assert.equal(result.status, "ok");
    const retry = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(retry.httpStatus, 201);
    assert.equal(w.store.payments.get(first.id)?.providerCancelOwed, false);
    assert.equal(w.store.payments.size, 2);
  });

  it("B4 while the provider still refuses the cancel, the next checkout does NOT open a second intent (one open intent per booking at most)", async () => {
    w.fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    await declined();
    w.fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    const retry = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(retry.httpStatus, 503, JSON.stringify(retry.body));
    assert.equal(w.store.payments.size, 1, "no second attempt while the first intent is still open");
    assert.equal([...w.store.payments.values()][0]!.providerCancelOwed, true);
  });
});

// ── Found in Step 6 (reconciliation with #603): only a FULL IN-APP booking is charged ──
// rent_buddy_bookings.payment_mode is 'full_in_app' or 'deposit_plus_cash'
// (baseline enum). A deposit_plus_cash booking's agreed terms put part (on main:
// 70 %) or — with #603's deposit switch off — ALL of the price in cash with the
// buddy (cash_balance_usd). The checkout charged `total_usd` in-app regardless:
// the traveller would pay in the app AND owe the buddy cash. OD-PAY-3 rules out
// a deposit in the first release, so the slice takes full in-app payment only
// and refuses anything else before a provider is asked.
describe("only a full-in-app booking is charged in the app", () => {
  it("PM1 a deposit_plus_cash booking: quote and checkout answer 409 payment_not_in_app; nothing is created", async () => {
    seedBooking(w, { paymentMode: "deposit_plus_cash" });
    await onboardBuddy(w);
    const q = await quoteBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(q.httpStatus, 409, JSON.stringify(q.body));
    assert.equal(q.body["error"], "payment_not_in_app");
    const c = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(c.httpStatus, 409, JSON.stringify(c.body));
    assert.equal(c.body["error"], "payment_not_in_app");
    assert.equal(w.store.payments.size, 0, "no payment row");
  });

  it("PM2 the production store reads payment_mode off the booking", async () => {
    const { supabaseBookingPaymentStore } = await import("../services/payments/bookingPayments/supabaseStore.js");
    const row = {
      id: "b-1", status: "confirmed", payment_status: "not_required", traveler_id: "t-1", buddy_id: "bp-1",
      country_code: "US", total_usd: "40.00", booking_date: "2026-08-20", start_time: "15:00:00", city: "Miami",
      completed_at: null, dispute_window_expires_at: null, is_test_booking: false, payment_mode: "deposit_plus_cash",
    };
    const client = { from: (t: string) => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: t === "rent_buddy_bookings" ? row : { user_id: "u-b" }, error: null }) }; return q; } };
    const r = await supabaseBookingPaymentStore(client).loadBooking("b-1");
    assert.ok(r.ok && r.value);
    if (r.ok && r.value) assert.equal(r.value.paymentMode, "deposit_plus_cash");
  });
});

// ── Verifier F1 (2026-10-06): two deliveries for ONE intent processed CONCURRENTLY ──
// The provider delivers at least once, late, out of order AND concurrently. The
// older snapshot's write must never land over the newer one, and the booking's
// payment_status must end on the newest row, whichever write lands last.
describe("F1: concurrent deliveries for the same intent end in the newest state", () => {
  async function confirmedWithEvents(): Promise<{ paymentId: string; older: ReturnType<FakePaymentProvider["control"]["webhooks"]["deliver"]>[number]; newest: ReturnType<FakePaymentProvider["control"]["webhooks"]["deliver"]>[number] }> {
    seedBooking(w);
    await onboardBuddy(w);
    const c = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(c.httpStatus, 201, JSON.stringify(c.body));
    const f = await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm_card", returnUrl: null });
    assert.equal(f.httpStatus, 200, JSON.stringify(f.body));
    const intents = w.fake.control.webhooks.deliver().filter((d) => /payment_intent/.test(d.rawBody));
    const newest = intents.filter((d) => /"state":"succeeded"/.test(d.rawBody)).pop()!;
    const older = intents[0]!;
    assert.ok(newest && older && newest !== older, "premise: an older intent event and the succeeded one");
    return { paymentId: String(c.body["paymentId"]), older, newest };
  }

  it("F1a the OLDER payment write lands last: it is refused by the compare-and-set, re-decided as stale, and the row stays succeeded", async () => {
    const { paymentId, older, newest } = await confirmedWithEvents();
    let newerWritten: () => void = () => {};
    const newerDone = new Promise<void>((res) => { newerWritten = res; });
    let gated = 0;
    // Every payment writer is wrapped, so the interleaving is forced whichever one the processor uses.
    const realCas = w.store.updatePaymentIfUnchanged, realCommit = w.store.commitPayment;
    const realPlain = w.store.updatePayment;
    const gate = async <T>(patch: { lastSnapshot?: { state?: string } | null }, write: () => Promise<T>): Promise<T> => {
      const isNewer = patch.lastSnapshot?.state === "succeeded";
      gated++;
      if (!isNewer && patch.lastSnapshot) await newerDone; // the stale write waits until the newer one has landed
      const r = await write();
      if (isNewer) newerWritten();
      return r;
    };
    w.store.updatePaymentIfUnchanged = (id, held, patch) => gate(patch, () => realCas(id, held, patch));
    w.store.commitPayment = (id, held, patch, postings) => gate(patch, () => realCommit(id, held, patch, postings));
    w.store.updatePayment = (id, patch) => gate(patch, () => realPlain(id, patch));
    const [rOld, rNew] = await Promise.all([processPaymentWebhook(w.deps, older), processPaymentWebhook(w.deps, newest)]);
    w.store.updatePaymentIfUnchanged = realCas;
    w.store.commitPayment = realCommit;
    w.store.updatePayment = realPlain;
    assert.ok(gated >= 2, "premise: both deliveries wrote through a wrapped writer");
    assert.equal(rOld.httpStatus, 200, JSON.stringify(rOld.body));
    assert.equal(rNew.httpStatus, 200, JSON.stringify(rNew.body));
    const p = w.store.payments.get(paymentId)!;
    assert.equal(p.state, "succeeded", "the newer state survives");
    assert.equal(p.amountCapturedMinor, 4400);
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "captured", "the booking reads as paid");
    assert.equal([...w.ledger.postings.values()].filter((x) => x.kind === "capture").length, 1, "the capture is booked once");
  });

  it("F1b the older delivery wins the row but its BOOKING write lands last: the booking is re-projected from the newest row", async () => {
    const { paymentId, older, newest } = await confirmedWithEvents();
    let newerFinished: () => void = () => {};
    const newerDone = new Promise<void>((res) => { newerFinished = res; });
    const realSet = w.store.setBookingPaymentStatus;
    let held = true;
    w.store.setBookingPaymentStatus = async (id, status) => {
      if (status === "pending" && held) { held = false; await newerDone; } // the older delivery's projection waits until the newer delivery is done
      return realSet(id, status);
    };
    const oldRun = processPaymentWebhook(w.deps, older);
    await new Promise((r) => setImmediate(r));
    const rNew = await processPaymentWebhook(w.deps, newest);
    newerFinished();
    const rOld = await oldRun;
    w.store.setBookingPaymentStatus = realSet;
    assert.equal(rNew.httpStatus, 200, JSON.stringify(rNew.body));
    assert.equal(rOld.httpStatus, 200, JSON.stringify(rOld.body));
    assert.equal(w.store.payments.get(paymentId)!.state, "succeeded");
    assert.equal(held, false, "premise: the older delivery's `pending` projection was the write that was delayed");
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "captured", "the late `pending` projection was re-asserted from the newest row");
  });
});

// ── Verifier F10 (2026-10-06): a create that does not open an attempt never marks the booking `pending` ──
describe("F10: the booking reads pending only while a payment attempt is open", () => {
  function withCreate(result: (id: string) => unknown): void {
    const real = w.deps.provider; // a frozen object of own operations: copy it with one operation replaced
    const provider = { ...real, createPaymentIntent: (async () => result(real.id)) as unknown as typeof real.createPaymentIntent };
    w.deps = { ...w.deps, provider };
  }
  async function ready(): Promise<void> { seedBooking(w); await onboardBuddy(w); }

  it("F10a a DECLINED create: 402, the payment failed, and the booking reads failed, not pending", async () => {
    await ready();
    withCreate((id) => paymentDeclined(id, "card_declined", "declined at create"));
    const c = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(c.httpStatus, 402, JSON.stringify(c.body));
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "failed");
    assert.ok(!w.store.bookingStatusWrites.some((x) => x.status === "pending"), "never written pending");
  });

  it("F10b a definitive (non-retriable) failure: the booking reads failed", async () => {
    await ready();
    withCreate((id) => paymentFailed(id, "invalid_request", "refused at create", false));
    const c = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(c.httpStatus, 422, JSON.stringify(c.body));
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "failed");
  });

  it("F10c a RETRIABLE unavailability: 503 and the booking's payment_status is untouched", async () => {
    await ready();
    w.fake.control.script.failNextOperation("createPaymentIntent", "provider_unreachable");
    const c = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(c.httpStatus, 503, JSON.stringify(c.body));
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "not_required");
    assert.equal(w.store.bookingStatusWrites.length, 0);
  });

  it("refuses a new charge when the total exceeds the payer's reviewed terms", async () => {
    await ready();
    const deps = {...w.deps, store: {...w.store, insertPayment: async () =>
      ({ok: false as const, conflict: false, detail: "fresh_payer_approval_required"})}};
    const result = await startBookingCheckout(deps, {bookingId: BOOKING, actorUserId: TRAVELER});
    assert.equal(result.httpStatus, 409);
    assert.equal(result.body.error, "fresh_payer_approval_required");
    assert.equal(w.store.payments.size, 0);
    assert.equal(w.fake.control.webhooks.pending().filter((e) => e.providerEventType.startsWith("payment_intent")).length, 0);
  });

  it("an uncertain confirmation is readable and cannot close or replace its payment attempt", async () => {
    await ready();
    await startBookingCheckout(w.deps,{bookingId:BOOKING,actorUserId:TRAVELER});
    w.fake.control.script.failNextOperation("confirmPaymentIntent","provider_unreachable");
    const result=await confirmBookingPayment(w.deps,{bookingId:BOOKING,actorUserId:TRAVELER,paymentMethodRef:"fake_pm",returnUrl:null});
    assert.equal(result.body.error,"payment_reconciliation_pending");
    assert.ok(!String(result.body.message).includes("No charge"));
    const retry=await startBookingCheckout(w.deps,{bookingId:BOOKING,actorUserId:TRAVELER});
    assert.equal(retry.body.paymentId,result.body.paymentId);
    assert.equal(w.store.payments.size,1);
  });

  it("a webhook that settles during confirmation retains the capture and its ledger entry", async () => {
    await ready();
    await startBookingCheckout(w.deps,{bookingId:BOOKING,actorUserId:TRAVELER});
    const base=w.deps.provider;
    const deps={...w.deps,provider:{...base,async confirmPaymentIntent(req:Parameters<typeof base.confirmPaymentIntent>[0]){
      const receipt=await base.confirmPaymentIntent(req);
      await deliverAll(w);
      return receipt;
    }}};
    await confirmBookingPayment(deps,{bookingId:BOOKING,actorUserId:TRAVELER,paymentMethodRef:"fake_pm",returnUrl:null});
    const [payment]=w.store.payments.values();
    assert.equal(payment?.state,"succeeded");
    assert.ok((payment?.amountCapturedMinor??0)>0);
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus,"captured");
  });

  it("control: an opened intent reads pending", async () => {
    await ready();
    const c = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(c.httpStatus, 201, JSON.stringify(c.body));
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "pending");
  });
});
import { paymentDeclined, paymentFailed } from "../services/payments/PaymentProvider.js";

// ── Verifier F11 (2026-10-06): no second refund while one is requested or pending ──
describe("F11: a second refund is refused before it reaches the provider while another is in flight", () => {
  it("traveller cancels before start (202), then the buddy records provider_cancelled before any webhook: 409 refund_in_progress, one refund row, one provider call", async () => {
    const paymentId = await paidBooking(w);
    let refundCalls = 0;
    const real = w.deps.provider;
    w.deps = { ...w.deps, provider: { ...real, refundPayment: ((r: Parameters<typeof real.refundPayment>[0]) => { refundCalls++; return real.refundPayment(r); }) as typeof real.refundPayment } };
    const r1 = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
    assert.equal(r1.httpStatus, 202, JSON.stringify(r1.body));
    const r2 = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: BUDDY, actorIsAdmin: false, trigger: "provider_cancelled" });
    assert.equal(r2.httpStatus, 409, JSON.stringify(r2.body));
    assert.equal(r2.body["error"], "refund_in_progress");
    assert.equal(refundCalls, 1, "the second refund never reached the provider");
    assert.equal([...w.store.refunds.values()].filter((x) => x.bookingPaymentId === paymentId).length, 1);
  });

  it("a support refund still REQUESTED (the provider was unreachable) blocks a second, smaller decision: 409, never sent", async () => {
    await paidBooking(w);
    w.fake.control.script.failNextOperation("refundPayment", "provider_unreachable");
    const r1 = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1000, requestKey: "k-first" });
    assert.equal(r1.httpStatus, 503, JSON.stringify(r1.body));
    // Claimed and asked: a refund is sent only from `pending`, and with no answer it stays there, in flight.
    assert.equal([...w.store.refunds.values()][0]?.state, "pending", "premise: the first refund is in flight");
    let refundCalls = 0;
    const real = w.deps.provider;
    w.deps = { ...w.deps, provider: { ...real, refundPayment: ((r: Parameters<typeof real.refundPayment>[0]) => { refundCalls++; return real.refundPayment(r); }) as typeof real.refundPayment } };
    const r2 = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 500, requestKey: "k-second" });
    assert.equal(r2.httpStatus, 409, JSON.stringify(r2.body));
    assert.equal(r2.body["error"], "refund_in_progress");
    assert.equal(refundCalls, 0, "the second refund never reached the provider");
    pastLease(w);
    const retry = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1000, requestKey: "k-first" });
    assert.equal(retry.httpStatus, 202, `the FIRST request, retried under its own key, goes through: ${JSON.stringify(retry.body)}`);
  });

  it("a RETRY of the same request (same trigger, same key) is the same refund, not refused as a second one", async () => {
    await paidBooking(w);
    const r1 = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
    const again = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
    assert.equal(r1.httpStatus, 202, JSON.stringify(r1.body));
    assert.equal(again.httpStatus, 202, JSON.stringify(again.body));
    assert.equal(w.store.refunds.size, 1);
  });

  it("once the first refund settles (webhook), the booking is fully refunded and a further request is nothing_to_refund", async () => {
    await paidBooking(w);
    await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
    await deliverAll(w);
    const r2 = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: BUDDY, actorIsAdmin: false, trigger: "provider_cancelled" });
    assert.equal(r2.httpStatus, 409, JSON.stringify(r2.body));
    assert.equal(r2.body["error"], "nothing_to_refund");
  });
});

// ── PAY-P5 O5 (2026-12-17): a refund retried after its webhook settled is that refund, never "no payment was taken" ──
describe("O5: a full refund retried after the provider settled it answers with that refund", () => {
  /** Count provider refund calls from here on. */
  function countRefundCalls(): () => number {
    let calls = 0;
    const real = w.deps.provider;
    w.deps = { ...w.deps, provider: { ...real, refundPayment: ((r: Parameters<typeof real.refundPayment>[0]) => { calls++; return real.refundPayment(r); }) as typeof real.refundPayment } };
    return () => calls;
  }

  it("the Buddy's provider_cancelled refund, retried after the webhook: 200, the same refund, nothing sent or booked again", async () => {
    const paymentId = await paidBooking(w);
    const calls = countRefundCalls();
    const first = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: BUDDY, actorIsAdmin: false, trigger: "provider_cancelled", requestKey: "k-release" });
    assert.equal(first.httpStatus, 202, JSON.stringify(first.body));
    await deliverAll(w);
    assert.equal(w.store.payments.get(paymentId)?.state, "refunded", "premise: the provider confirmed the full refund");
    const postings = w.ledger.postings.size;
    const retry = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: BUDDY, actorIsAdmin: false, trigger: "provider_cancelled", requestKey: "k-release" });
    assert.equal(retry.httpStatus, 200, JSON.stringify(retry.body));
    assert.equal(retry.body["refundId"], first.body["refundId"]);
    assert.equal(retry.body["replayed"], true);
    assert.equal(retry.body["state"], "succeeded");
    assert.deepEqual(retry.body["amount"], first.body["amount"]);
    assert.equal(retry.body["platformFeeRefundedMinor"], first.body["platformFeeRefundedMinor"]);
    assert.doesNotMatch(String(retry.body["message"]), /No payment was taken/);
    assert.equal(calls(), 1, "the retry never reached the provider");
    assert.equal(w.store.refunds.size, 1);
    assert.equal(w.ledger.postings.size, postings, "nothing new was booked");
    assert.deepEqual(await deliverAll(w), [], "no new provider event");
  });

  it("the traveller's cancelled_before_service refund, retried AFTER the start time: still that refund, not service_already_started", async () => {
    await paidBooking(w);
    const first = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
    assert.equal(first.httpStatus, 202, JSON.stringify(first.body));
    await deliverAll(w);
    w.clock.now = new Date("2026-08-20T16:00:00.000Z");
    const retry = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
    assert.equal(retry.httpStatus, 200, JSON.stringify(retry.body));
    assert.equal(retry.body["refundId"], first.body["refundId"]);
    assert.equal(w.store.refunds.size, 1);
  });

  it("a DIFFERENT refund after the full refund settled: 409 nothing_to_refund that says it was refunded, not that nothing was paid", async () => {
    await paidBooking(w);
    await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: BUDDY, actorIsAdmin: false, trigger: "provider_cancelled" });
    await deliverAll(w);
    const other = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
    assert.equal(other.httpStatus, 409, JSON.stringify(other.body));
    assert.equal(other.body["error"], "nothing_to_refund");
    assert.match(String(other.body["message"]), /already been refunded/);
    assert.equal(w.store.refunds.size, 1);
  });

  it("the replay obeys who may make that refund: the traveller retrying the Buddy's provider_cancelled gets 403, as before it settled", async () => {
    await paidBooking(w);
    await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: BUDDY, actorIsAdmin: false, trigger: "provider_cancelled" });
    await deliverAll(w);
    const r = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "provider_cancelled" });
    assert.equal(r.httpStatus, 403, JSON.stringify(r.body));
    assert.equal(r.body["refundId"], undefined);
  });

  it("a support decision for the whole amount replays for the same amount only; another amount is not that refund", async () => {
    await paidBooking(w);
    const first = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 4400, requestKey: "support-full/" + BOOKING });
    assert.equal(first.httpStatus, 202, JSON.stringify(first.body));
    await deliverAll(w);
    const same = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 4400, requestKey: "support-full/" + BOOKING });
    assert.equal(same.httpStatus, 200, JSON.stringify(same.body));
    assert.equal(same.body["refundId"], first.body["refundId"]);
    const other = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1000, requestKey: "support-full/" + BOOKING });
    assert.equal(other.httpStatus, 409, JSON.stringify(other.body));
    assert.equal(other.body["error"], "refund_terms_changed");
    assert.equal(w.store.refunds.size, 1);
  });

  it("a booking that was never paid still says so", async () => {
    seedBooking(w);
    const r = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
    assert.equal(r.httpStatus, 409, JSON.stringify(r.body));
    assert.equal(r.body["error"], "nothing_to_refund");
    assert.equal(r.body["message"], "No payment was taken for this booking.");
  });
});

// ── Verifier F12a (2026-10-06): a provider snapshot with a different ORIGINAL amount is never booked ──
describe("F12a: an intent event whose amount differs from the payment row is refused, not booked", () => {
  it("503 retry_later, no capture posted, the payment not marked succeeded", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    const c = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm_card", returnUrl: null });
    const id = String(c.body["paymentId"]);
    const p = w.store.payments.get(id)!;
    w.store.payments.set(id, { ...p, amount: { ...p.amount, amountMinor: p.amount.amountMinor + 1 } }); // the row says one minor unit more than the provider charged
    const statuses = await deliverAll(w);
    assert.ok(statuses.includes(503), JSON.stringify(statuses));
    assert.equal([...w.ledger.postings.values()].filter((x) => x.kind === "capture").length, 0, "nothing booked on a mismatched amount");
    assert.notEqual(w.store.payments.get(id)!.state, "succeeded");
  });
});

// ── Verifier NEW-1 (2026-10-07): the store answers timestamps the way PostgREST does ──
// The memory store writes and reads the same JS form ("….000Z"), so it could not
// show that the post-write re-check compared two TEXT forms of one instant. Here
// every read answers updated_at as PostgREST does ("…+00:00", trailing zeros of
// the fraction trimmed) and the compare-and-set compares INSTANTS, as Postgres
// does. An applied intent event must still answer `applied`.
describe("NEW-1: with PostgREST-form timestamps an applied intent event is reported as applied", () => {
  function pgForm(iso: string): string {
    const d = new Date(iso);
    const frac = String(d.getUTCMilliseconds()).padStart(3, "0").replace(/0+$/, "");
    return d.toISOString().replace(/\.\d{3}Z$/, `${frac ? `.${frac}` : ""}+00:00`);
  }
  function asPostgrest(store: MemoryStore): void {
    const realFind = store.findPaymentByIntent;
    const realList = store.listPaymentsForBooking;
    const realCas = store.updatePaymentIfUnchanged, realCommit = store.commitPayment;
    store.findPaymentByIntent = async (p, ref) => {
      const r = await realFind(p, ref);
      return r.ok && r.value ? { ok: true, value: { ...r.value, updatedAt: pgForm(r.value.updatedAt) } } : r;
    };
    store.listPaymentsForBooking = async (id) => {
      const r = await realList(id);
      return r.ok ? { ok: true, value: r.value.map((x) => ({ ...x, updatedAt: pgForm(x.updatedAt) })) } : r;
    };
    // Postgres compares timestamptz as instants: hand the memory CAS the stored text form of the same instant.
    store.updatePaymentIfUnchanged = (id, held, patch) => realCas(id, { ...held, updatedAt: new Date(held.updatedAt).toISOString() }, patch);
    store.commitPayment = (id, held, patch, postings) => realCommit(id, { ...held, updatedAt: new Date(held.updatedAt).toISOString() }, patch, postings);
  }

  it("premise: the two forms differ as text and agree as instants", () => {
    assert.equal(pgForm("2026-08-10T12:00:00.000Z"), "2026-08-10T12:00:00+00:00");
    assert.equal(pgForm("2026-08-10T12:00:00.120Z"), "2026-08-10T12:00:00.12+00:00");
    assert.equal(Date.parse(pgForm("2026-08-10T12:00:00.120Z")), Date.parse("2026-08-10T12:00:00.120Z"));
  });

  it("every intent event of a paid booking answers `applied` (not `stale`), the row is succeeded and the booking captured", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    asPostgrest(w.store);
    const c = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    assert.equal(c.httpStatus, 201, JSON.stringify(c.body));
    await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm_card", returnUrl: null });
    const outcomes: unknown[] = [];
    for (const d of w.fake.control.webhooks.deliver()) {
      const r = await processPaymentWebhook(w.deps, d);
      if (/payment_intent/.test(d.rawBody)) outcomes.push(r.body["outcome"]);
    }
    assert.ok(outcomes.length >= 1, "premise: intent events were delivered");
    assert.ok(outcomes.every((o) => o === "applied"), `every in-order intent event answers applied: ${JSON.stringify(outcomes)}`);
    const succeeded = w.fake.control.webhooks.pending().length === 0;
    assert.ok(succeeded);
    assert.equal(w.store.payments.get(String(c.body["paymentId"]))?.state, "succeeded");
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "captured");
    const marked = [...w.store.events.values()].map((e) => e.processed);
    assert.ok(!marked.every((m) => m === "stale"), `processed outcomes recorded: ${JSON.stringify(marked)}`);
  });
});

// ── Verifier NEW-5 (2026-10-07): F11's two remaining edges, pinned ──
describe("NEW-5: the refund in-flight rules, edge by edge", () => {
  function countingRefunds(): () => number {
    let calls = 0;
    const real = w.deps.provider;
    w.deps = { ...w.deps, provider: { ...real, refundPayment: ((r: Parameters<typeof real.refundPayment>[0]) => { calls++; return real.refundPayment(r); }) as typeof real.refundPayment } };
    return () => calls;
  }
  const support = (amountMinor: number, requestKey: string) =>
    requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor, requestKey });

  it("m3: a partial refund above what is left (answered refunds counted before their webhook) is 409 amount_exceeds_refundable, never sent", async () => {
    await paidBooking(w); // 4400 captured
    assert.equal((await support(1000, "k1")).httpStatus, 202);
    assert.equal((await support(3000, "k2")).httpStatus, 202); // 400 left, no webhook delivered yet
    const calls = countingRefunds();
    const over = await support(500, "k3");
    assert.equal(over.httpStatus, 409, JSON.stringify(over.body));
    assert.equal(over.body["error"], "amount_exceeds_refundable");
    assert.equal(calls(), 0, "the over-the-remainder refund never reached the provider");
    assert.equal((await support(400, "k4")).httpStatus, 202, "exactly what is left still goes through");
  });

  for (const state of ["refused", "failed", "canceled"] as const) {
    it(`m4: a ${state} refund row never blocks a later refund`, async () => {
      const paymentId = await paidBooking(w);
      w.store.refunds.set(`old-${state}`, {
        id: `old-${state}`, bookingPaymentId: paymentId, provider: w.deps.provider.id, idempotencyKey: `rab-refund:${paymentId}:service_unavailable:full`,
        refundRef: null, state, reason: "service_unavailable", amountMinor: null, currency: "USD", refundPlatformFee: true,
        requestedByRole: "admin", requestedByPartyId: null, lastSnapshot: null, createdAt: "2026-08-10T12:00:00.000Z", updatedAt: "2026-08-10T12:00:00.000Z",
      });
      const r = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
      assert.equal(r.httpStatus, 202, `a ${state} refund moved no money and holds nothing: ${JSON.stringify(r.body)}`);
    });
  }

  it("two presses of one decision at the same moment are one refund, and neither is told that nothing was refunded", async () => {
    await paidBooking(w); // 4400 captured
    const calls = countingRefunds();
    const inserted: boolean[] = [];
    const insert = w.deps.store.insertRefund;
    w.deps = { ...w.deps, store: { ...w.deps.store, insertRefund: async (rec: Parameters<typeof insert>[0]) => { const r = await insert(rec); inserted.push(r.ok); return r; } } };
    const both = await Promise.all([support(1000, "same"), support(1000, "same")]);
    assert.deepEqual(inserted, [true, false], "premise: both read before either wrote, so the second met the first one's key");
    // The second finds the first one's refund on its way and sends nothing (REFUND_LEASE_MS). Pressed again, it is told of it.
    assert.deepEqual(both.map((r) => [r.httpStatus, r.body["error"]]), [[202, undefined], [409, "refund_in_progress"]], JSON.stringify(both.map((r) => r.body)));
    const again = await support(1000, "same");
    assert.deepEqual([again.httpStatus, again.body["refundId"]], [202, both[0]!.body["refundId"]], "both answers name the one stored refund");
    const rows = [...w.store.refunds.values()];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.state, "succeeded");
    assert.equal(calls(), 1, "the provider is asked once");
  });
});

// ── Verifier M5 (2026-10-07): sameInstant never matches an unparsable stamp ──
// The F1 re-check treats "the row moved" as CAS_MISS. A stamp that cannot be
// parsed must therefore never read as "unchanged".
import { sameInstant } from "../services/payments/bookingPayments/webhookProcessor.js";

describe("M5: sameInstant compares instants and fails closed on an unparsable stamp", () => {
  it("the PostgREST form and the JS form of one instant match", () => {
    assert.equal(sameInstant("2026-10-07T12:00:00+00:00", "2026-10-07T12:00:00.000Z"), true);
  });
  it("an unparsable stamp never matches, on either side or both", () => {
    assert.equal(sameInstant("garbage", "2026-10-07T12:00:00.000Z"), false);
    assert.equal(sameInstant("2026-10-07T12:00:00.000Z", "garbage"), false);
    assert.equal(sameInstant("garbage", "garbage"), false);
  });
});

it("requires review of the gross price and keeps the tip with the accepted Buddy", async () => {
  const w=world();
  seedBooking(w,{reviewedTipMinor:225});
  await onboardBuddy(w);
  const request={bookingId:BOOKING,actorUserId:TRAVELER};
  const quote=await quoteBookingPayment(w.deps,request);
  assert.equal(quote.httpStatus,200);
  for(const extra of [{tipMinor:224,expectedTotalMinor:4624},{expectedTotalMinor:4400},{}]){
    const refused=await startBookingCheckout(w.deps,{...request,...extra});
    assert.ok(refused.httpStatus>=400);
    assert.equal(w.store.payments.size,0);
  }
  const charge=await startBookingCheckout(w.deps,{...request,expectedTotalMinor:4625});
  assert.equal(charge.httpStatus,201);
  const saved=w.store.payments.get(String(charge.body["paymentId"]));
  assert.equal(saved?.recipientPartyId,BUDDY_PARTY);
  assert.equal(saved?.components.tipMinor,225);
  assert.equal(saved?.platformFee.commissionMinor,400);
});

it("reconciles signed local refund and capture events against the two Buddies' separate balances",async()=>{
  const w=world();
  const original=await paidBooking(w);
  const first=w.store.payments.get(original)!;
  w.store.payments.set(original,{...first,refundAllocation:{taxCreditMinor:280,commissionCreditMinor:280}});
  const successor=seedBooking(w,{bookingId:"replacement-occurrence",buddyUserId:"replacement-buddy",
    buddyProfileId:"replacement-profile",serviceMinor:2000,reviewedTipMinor:225});
  const onboarding=await startRecipientOnboarding(w.deps,{userId:"replacement-buddy",country:"US",settlementCurrency:"USD",returnUrl:"app://ok",refreshUrl:"app://again"});
  assert.equal(onboarding.httpStatus,200);
  w.fake.control.setRecipientOnboarding(String(onboarding.body["recipientRef"]),"verified");
  await deliverAll(w);
  const request={bookingId:successor.bookingId,actorUserId:TRAVELER};
  const opened=await startBookingCheckout(w.deps,{...request,expectedTotalMinor:2425});
  assert.equal(opened.httpStatus,201,JSON.stringify(opened.body));
  assert.equal((await confirmBookingPayment(w.deps,{...request,paymentMethodRef:"fake_pm_card",returnUrl:null})).httpStatus,200);
  await deliverAll(w);
  const decision={bookingId:BOOKING,actorUserId:ADMIN,actorIsAdmin:true,trigger:"support_decision" as const,amountMinor:3080};
  assert.equal((await requestBookingRefund(w.deps,decision)).httpStatus,202);
  await requestBookingRefund(w.deps,decision);
  const events=w.fake.control.webhooks.pending();
  await deliverAll(w);
  for(const event of events) assert.equal((await processPaymentWebhook(w.deps,w.fake.control.webhooks.redeliver(event.providerEventId))).httpStatus,200);
  assert.equal(w.store.refunds.size,1);
  assert.equal(w.store.payments.get(original)?.platformFeeRefundedMinor,560);
  assert.equal(w.ledger.balance("user_payable",BUDDY_PARTY,"USD"),-1080);
  assert.equal(w.ledger.balance("user_payable",partyIdFor("replacement-buddy"),"USD"),-2025);
  assert.equal(w.ledger.balance("platform_revenue",null,"USD"),-320);
  assert.equal(w.ledger.balance("tax_withheld",null,"USD"),-320);
  assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus,"partial");
  assert.equal(w.store.bookings.get(successor.bookingId)?.paymentStatus,"captured");
});

describe("after a handoff, each Buddy's money is their own", () => {
  const policy = { minimumByCurrency: { USD: 100 } };
  const of = (party: string) => w.ledger.balance("user_payable", party, "USD");
  const SECOND = "second-buddy", SECOND_PARTY = partyIdFor(SECOND);
  async function pay(bookingId: string, expectedTotalMinor: number, actorUserId = TRAVELER): Promise<string> {
    const c = await startBookingCheckout(w.deps, { bookingId, actorUserId, expectedTotalMinor });
    assert.equal(c.httpStatus, 201, JSON.stringify(c.body));
    assert.equal((await confirmBookingPayment(w.deps, { bookingId, actorUserId, paymentMethodRef: "fake_pm_card", returnUrl: null })).httpStatus, 200);
    await deliverAll(w, { duplicates: 1 });
    return String(c.body["paymentId"]);
  }
  const done = (bookingId: string, month: string) => w.store.bookings.set(bookingId, { ...w.store.bookings.get(bookingId)!, status: "completed", completedAt: `${month}-20T18:00:00.000Z`, disputeWindowExpiresAt: `${month}-23T18:00:00.000Z` });
  async function payOut(period: string, now: string): Promise<Row[]> {
    w.clock.now = new Date(now);
    const plan = rows((await planMonthlyPayouts(w.deps, policy, period)).body["report"]);
    for (const id of plan.filter((r) => r.result === "planned").map((r) => r.payoutId!)) {
      await executePlannedPayouts(w.deps, [id]);
      const ref = w.store.payouts.get(id)!.payoutRef;
      if (!ref) continue; // refused by the provider; the caller checks why
      for (let n = 0; n < 5 && w.store.payouts.get(id)!.state !== "paid"; n++) { w.fake.control.advancePayout(ref); await deliverAll(w); }
      assert.equal(w.store.payouts.get(id)!.state, "paid");
    }
    return plan;
  }

  it("reconciles each charge to its own payer, Buddy, commission, tax and named tip, whatever order the events arrive in", async () => {
    // First booking, paid by one traveler: 4000 service + 400 tax = 4400.
    seedBooking(w);
    await onboardBuddy(w);
    const first = await pay(BOOKING, 4400);
    // 1200 of the service was delivered before the handoff. Back goes 2800 + its 280 tax; its 280 commission is returned with it.
    w.store.payments.set(first, { ...w.store.payments.get(first)!, refundAllocation: { taxCreditMinor: 280, commissionCreditMinor: 280 } });
    // The second Buddy's own booking, paid by ANOTHER traveler: 2000 + 200 tax + 150 tip named for them = 2350.
    seedBooking(w, { bookingId: "handed-over", travelerId: "second-payer", buddyUserId: SECOND, buddyProfileId: "bp-2", serviceMinor: 2000, reviewedTipMinor: 150 });
    const second = await startRecipientOnboarding(w.deps, { userId: SECOND, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
    w.fake.control.setRecipientOnboarding(String(second.body["recipientRef"]), "verified");
    await deliverAll(w);
    assert.equal((await startBookingCheckout(w.deps, { bookingId: "handed-over", actorUserId: TRAVELER, expectedTotalMinor: 2350 })).httpStatus, 403, "the first payer cannot pay for it, nor be charged for it");
    const next = await pay("handed-over", 2350, "second-payer");

    const refund = { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision" as const, amountMinor: 3080 };
    assert.equal((await requestBookingRefund(w.deps, refund)).httpStatus, 202);
    // Both charges are disputed, and both disputes are won. Every event arrives twice and in reverse.
    for (const id of [first, next]) w.fake.control.resolveDispute(w.fake.control.openDispute(w.store.payments.get(id)!.intentRef!, "fraudulent").disputeRef, "won");
    const events = w.fake.control.webhooks.pending().map((e) => e.providerEventId);
    await deliverAll(w, { order: events.map((_, n) => events.length - 1 - n), duplicates: 1 });
    const books = () => ({ first: of(BUDDY_PARTY), second: of(SECOND_PARTY), revenue: w.ledger.balance("platform_revenue", null, "USD"), tax: w.ledger.balance("tax_withheld", null, "USD"), processor: w.ledger.balance("processor_clearing", null, "USD") });
    const expected = { first: -(1200 - 120), second: -(2000 - 200 + 150), revenue: -(120 + 200), tax: -(120 + 200), processor: 4400 - 3080 + 2350 };
    assert.deepEqual(books(), expected);
    assert.equal(Object.values(expected).reduce((n, v) => n + v, 0), 0);
    assert.deepEqual([first, next].map((id) => [w.store.payments.get(id)!.state, w.store.payments.get(id)!.components.tipMinor]), [["partially_refunded", 0], ["succeeded", 150]]);

    // A second recovery: the same decision and every event again.
    const postings = w.ledger.postings.size;
    await requestBookingRefund(w.deps, refund);
    for (const id of events) await processPaymentWebhook(w.deps, w.fake.control.webhooks.redeliver(id));
    assert.deepEqual([books(), w.ledger.postings.size, w.store.refunds.size], [expected, postings, 1]);

    done(BOOKING, "2026-08"); done("handed-over", "2026-08");
    const paid = await payOut("2026-08", "2026-09-03T00:00:00.000Z");
    assert.deepEqual(paid.map((r) => r.amountMinor).sort(), [1080, 1950]);
    assert.deepEqual(books(), { ...expected, first: 0, second: 0, processor: 640 });
  });

  // A provider returns its fee in proportion to the WHOLE charge, tip included: floor(800 x 3080 / 4625) = 532, not the
  // 560 the review approved. The rest is stated in a second call (test/db/buddyReviewedRefund.db.test.ts loses its reply).
  it("a named tip does not change the fee the review approved to return", async () => {
    seedBooking(w, { reviewedTipMinor: 225 });
    await onboardBuddy(w);
    const first = await pay(BOOKING, 4625);
    w.store.payments.set(first, { ...w.store.payments.get(first)!, refundAllocation: { taxCreditMinor: 280, commissionCreditMinor: 280 } });
    const r = await settleReviewedSegment(w.deps, { bookingId: BOOKING, adminUserId: ADMIN }, { state: "refund_due", refundDueMinor: 3080 });
    assert.deepEqual([r?.httpStatus, r?.body["platformFeeRefundedMinor"], r?.body["platformFeeReturn"]], [202, 560, "returned"]);
    await deliverAll(w);
    assert.deepEqual([w.store.payments.get(first)!.platformFeeRefundedMinor, of(BUDDY_PARTY)], [560, -(1200 - 120 + 225)]);
  });

  it("a reviewed refund that is on record is answered from it, also when the fee to return cannot be read", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    const first = await pay(BOOKING, 4400);
    w.store.payments.set(first, { ...w.store.payments.get(first)!, refundAllocation: { taxCreditMinor: 280, commissionCreditMinor: 280 } });
    const settle = () => settleReviewedSegment(w.deps, { bookingId: BOOKING, adminUserId: ADMIN }, { state: "refund_due", refundDueMinor: 3080 });
    assert.equal((await settle())?.httpStatus, 202);
    w.store.failNext("findPaymentByIntent");
    const again = await settle();
    assert.deepEqual([again?.httpStatus, again?.body["state"], again?.body["platformFeeReturn"], w.store.refunds.size], [202, "succeeded", "pending", 1]);
  });

  it("a refund nobody reviewed keeps its proportional fee, tip or no tip", async () => {
    seedBooking(w, { reviewedTipMinor: 225 });
    await onboardBuddy(w);
    const first = await pay(BOOKING, 4625);
    assert.equal((await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 3080 })).body["platformFeeRefundedMinor"], 532);
    await deliverAll(w);
    assert.equal(w.store.payments.get(first)!.platformFeeRefundedMinor, 532);
  });

  it("a double-submitted partial refund is one refund, and stays recorded as the success it was", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    const first = await pay(BOOKING, 4400);
    const ask = () => requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 3080, requestKey: "once" });
    assert.deepEqual([(await ask()).httpStatus, (await ask()).httpStatus], [202, 202], "more than half is gone, and the repeat is still the same refund");
    assert.deepEqual([...w.store.refunds.values()].map((r) => [r.state, r.amountMinor]), [["succeeded", 3080]]);
    await deliverAll(w);
    assert.equal(w.store.payments.get(first)!.amountRefundedMinor, 3080);
  });

  // Who covers a refund made after the Buddy was paid is an open Finance decision (rab/decision-pack.md, "Separate
  // prior-payout decision"), and until it is made the journal refuses the entry (3822). So the refund is not sent.
  for (const [state, steps] of [["requested", 0], ["in_transit", 1], ["paid", 5]] as const) {
    it(`a refund asked for once the payout is ${state} is refused before anything moves`, async () => {
      seedBooking(w, { reviewedTipMinor: 225 });
      await onboardBuddy(w);
      const first = await pay(BOOKING, 4625);
      done(BOOKING, "2026-08");
      w.clock.now = new Date("2026-09-03T00:00:00.000Z");
      const id = String(rows((await planMonthlyPayouts(w.deps, policy, "2026-08")).body["report"])[0]!.payoutId);
      await executePlannedPayouts(w.deps, [id]);
      for (let n = 0; n < steps && w.store.payouts.get(id)!.state !== "paid"; n++) { w.fake.control.advancePayout(w.store.payouts.get(id)!.payoutRef!); await deliverAll(w); }
      const before = structuredClone([w.store.payouts.get(id)!, w.store.payments.get(first)!, w.fake.control.balances()]);
      assert.equal((before[0] as { state: string }).state, state);
      const refund = () => requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "one" });
      for (const r of [await refund(), await refund()]) assert.deepEqual([r.httpStatus, r.body["error"]], [409, "prior_payout_review"]);
      assert.deepEqual([w.store.payouts.get(id)!, w.store.payments.get(first)!, w.fake.control.balances()], before);
      assert.equal(w.store.refunds.size, 0, "no refund is recorded as requested");
    });
  }

  it("a payout that is only planned does not stop a refund, and a later month is paid in full", async () => {
    seedBooking(w, { reviewedTipMinor: 225 });
    await onboardBuddy(w);
    await pay(BOOKING, 4625);
    done(BOOKING, "2026-08");
    w.clock.now = new Date("2026-09-03T00:00:00.000Z");
    await planMonthlyPayouts(w.deps, policy, "2026-08");
    assert.equal((await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100 })).httpStatus, 202);
    seedBooking(w, { bookingId: "later", serviceMinor: 3000, startsAt: "2026-09-10T15:00:00.000Z" });
    await pay("later", 3300);
    done("later", "2026-09");
    const [september] = await payOut("2026-09", "2026-10-03T00:00:00.000Z");
    assert.deepEqual([september!.amountMinor, september!.paymentCount], [2700, 1], "3000 less its own 300 commission, and nothing else");
  });
});

// Owner decision, 2026-12-18. The routes are in buddyCancelledPayment.test.ts; here the attempts are the checkout's own.
describe("a booking is cancelled while its payment is on its way", () => {
  const told = () => paymentOutcome([...w.store.payments.values()]);
  const endPayment = () => requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
  const taken = () => [...w.store.payments.values()].reduce((sum, p) => sum + p.amountCapturedMinor, 0);
  /** The payer's confirmation has left a worker and is not yet at the provider. The booking is cancelled now. */
  async function cancelledDuringConfirm() {
    seedBooking(w);
    await onboardBuddy(w);
    assert.equal((await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER })).httpStatus, 201);
    let arrived!: () => void, release!: () => void;
    const there = new Promise<void>((r) => { arrived = r; }), go = new Promise<void>((r) => { release = r; }), real = w.deps.provider;
    const slowDeps = { ...w.deps, provider: { ...real, confirmPaymentIntent: async (r: Parameters<typeof real.confirmPaymentIntent>[0]) => { arrived(); await go; return real.confirmPaymentIntent(r); } } };
    const slow = confirmBookingPayment(slowDeps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm", returnUrl: null });
    await Promise.race([there, slow.then((r) => assert.fail(JSON.stringify(r.body)))]);
    seedBooking(w, { status: "cancelled_by_traveler", paymentStatus: "pending" });
    return { slow, release };
  }

  it("the payer is told that it is pending until the late capture is on record, and then that it was taken", async () => {
    const { slow, release } = await cancelledDuringConfirm();
    assert.equal(told(), "pending");
    release();
    assert.equal((await slow).httpStatus, 200);
    assert.equal(told(), "pending", "the provider's answer alone is not money");
    await deliverAll(w, { duplicates: 2 });
    assert.deepEqual([told(), taken() > 0], ["captured", true]);
  });

  it("the first attempt fails the bank's check, a second is opened and the first is then taken: both are told, also after its refund", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    w.fake.control.script.requireActionOnNextConfirm();
    assert.equal((await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm_3ds", returnUrl: null })).httpStatus, 202);
    const first = [...w.store.payments.values()][0]!;
    w.fake.control.completePayerAction(first.intentRef!, "failed");
    await deliverAll(w);
    assert.deepEqual([w.store.payments.get(first.id)!.state, told()], ["failed", "pending"], "the provider still has it open");
    // An older server left the first attempt open beside the second. A checkout that ends it first (claude/finance-attempts) does not.
    const refused = w.store.payments.get(first.id)!;
    w.store.payments.set(first.id, { ...refused, state: "canceled", intentState: "canceled", providerCancelOwed: false });
    assert.equal((await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER })).httpStatus, 201);
    w.store.payments.set(first.id, refused);
    assert.deepEqual([w.store.payments.size, told()], [2, "pending"]);
    const late = await w.deps.provider.confirmPaymentIntent({ intent: { intentRef: first.intentRef!, chargeModel: first.chargeModel, recipientRef: first.recipientRef }, idempotencyKey: "late-confirm", paymentMethodRef: "fake_pm", returnUrl: null });
    assert.equal(late.status, "ok", JSON.stringify(late));
    await deliverAll(w);
    seedBooking(w, { status: "cancelled_by_traveler", paymentStatus: "paid" });
    assert.deepEqual([told(), taken()], ["captured_and_pending", 4400]);
    w.clock.now = new Date("2026-08-15T00:00:00.000Z");
    assert.equal((await endPayment()).httpStatus, 202);
    // The refund of that branch also ends the second attempt.
    const also = [...w.store.payments.values()][1]!.state === "canceled" ? "" : "_and_pending";
    assert.equal(told(), `captured${also}`, "asked for is not refunded");
    await deliverAll(w);
    assert.equal(told(), `returned${also}`);
  });

  it("once the provider has ended it, a confirmation that was still under way takes nothing", async () => {
    const { slow, release } = await cancelledDuringConfirm();
    w.fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    const lost = await endPayment();
    assert.deepEqual([lost.httpStatus, lost.body["canceled"], told()], [503, undefined, "pending"], "no answer proves nothing");
    const ended = await endPayment();
    assert.deepEqual([ended.httpStatus, ended.body["canceled"], told()], [200, true, "ended"]);
    release();
    assert.notEqual((await slow).httpStatus, 200);
    await deliverAll(w);
    assert.deepEqual([told(), taken()], ["ended", 0]);
  });
});

describe("supplementary payment receipts", () => {
  it("resuming a supplementary intent keeps the provider secret private until clearance", async () => {
    const { startSupplementaryCheckout } = await import("../services/payments/bookingPayments/supplementaryCheckout.js");
    const w = world();
    seedBooking(w);
    await onboardBuddy(w);
    const req = { bookingId: BOOKING, actorUserId: TRAVELER, changeId: "revision", obligationId: "quote", expectedTotalMinor: 4400 };
    const initial = await startBookingCheckout(w.deps, req);
    assert.ok(initial.body["clientSecret"], "the fake provider must actually supply a secret");
    const [payment] = w.store.payments.values();
    assert.ok(payment);
    const due = { obligation: req.obligationId, serviceMinor: 4000, currency: "USD", charge: "authorized", totalMinor: 4400, openPayment: payment.id };
    const unused = async (): Promise<never> => { throw new Error("resume must neither insert nor clear"); };
    const resumed = await startSupplementaryCheckout(w.deps, {
      due: async () => ({ ok: true, value: due }), authorize: async () => ({ ok: true, value: due }),
      insert: unused, clear: unused, toEnd: unused,
    }, req);
    assert.equal(resumed.httpStatus, 201);
    assert.equal(resumed.body["paymentId"], payment.id);
    assert.equal(resumed.body["clientSecret"], null);
    assert.equal(resumed.body["nextAction"], "confirm_payment");
    assert.equal(w.store.payments.size, 1);
  });

  it("refuses clearance for a different payment before confirming with the provider", async () => {
    const { confirmSupplementaryPayment } = await import("../services/payments/bookingPayments/supplementaryCheckout.js");
    const w = world();
    seedBooking(w);
    await onboardBuddy(w);
    const req = { bookingId: BOOKING, actorUserId: TRAVELER, changeId: "revision", paymentMethodRef: "fake_pm_card", returnUrl: null };
    assert.equal((await startBookingCheckout(w.deps, req)).httpStatus, 201);
    await deliverAll(w); // Drain the intent creation event before checking for a confirmation.
    const [payment] = w.store.payments.values();
    assert.ok(payment);
    const before = structuredClone(payment);
    const due = { obligation: "quote", serviceMinor: payment.components.serviceMinor, currency: payment.amount.currency, charge: "authorized", totalMinor: payment.amount.amountMinor, openPayment: payment.id };
    const unused = async (): Promise<never> => { throw new Error("unexpected payment write"); };
    let calls = 0;
    const base = w.deps.provider;
    const deps = { ...w.deps, provider: { ...base, async confirmPaymentIntent(input: Parameters<typeof base.confirmPaymentIntent>[0]) {
      calls++;
      return base.confirmPaymentIntent(input);
    } } };
    const confirm = (cleared: string, over: Partial<typeof due> = {}) => confirmSupplementaryPayment(deps, {
      due: async () => ({ ok: true, value: { ...due, ...over } }), authorize: unused, insert: unused, toEnd: unused,
      clear: async id => {
        assert.equal(id, payment.id);
        return { ok: true, value: { cleared } };
      },
    }, req);
    assert.equal((await confirm("different-payment")).httpStatus, 503);
    for (const over of [{ currency: "EUR" }, { totalMinor: due.totalMinor + 1 }, { serviceMinor: due.serviceMinor + 1 }]) {
      assert.equal((await confirm(payment.id, over)).httpStatus, 503);
    }
    assert.equal(calls, 0);
    assert.deepEqual(w.store.payments.get(payment.id), before);
    assert.deepEqual(await deliverAll(w), []);
    assert.equal((await confirm(payment.id)).httpStatus, 200);
    assert.equal(calls, 1);
  });

  it("rejects ambiguous or inconsistent supplementary amounts and identities", async () => {
    const { supabaseSupplements } = await import("./db/fixtures/supplementStore.js");
    const valid = { obligation: "revision", currency: "USD", service_minor: 1000, total_minor: 1100, charge: "charge", open_payment: "attempt" };
    const port = (data: unknown) => supabaseSupplements({ rpc: async () => ({ data, error: null }) });
    const read = (over: Record<string, unknown>) => port({ ...valid, ...over }).due(BOOKING, TRAVELER, "change");
    assert.equal((await read({})).ok, true);
    assert.equal((await read({ charge: null, total_minor: null, open_payment: null })).ok, true);
    for (const over of [{ service_minor: true }, { service_minor: [1000] }, { total_minor: 999 }, { total_minor: -1 },
      { total_minor: null }, { open_payment: false }, { charge: null }, { charge: " " }, { obligation: " " }, { currency: " " }]) {
      assert.equal((await read(over)).ok, false, JSON.stringify(over));
    }
    assert.equal((await port({ cleared: "other" }).clear("requested", TRAVELER)).ok, false);
    assert.equal((await port({ cleared: "requested" }).clear("requested", TRAVELER)).ok, true);
  });
});
