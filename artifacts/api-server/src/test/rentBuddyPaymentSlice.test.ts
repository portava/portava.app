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
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createFakePaymentProvider, type FakePaymentProvider } from "../services/payments/FakePaymentProvider.js";
import { guardPaymentProvider } from "../services/payments/PaymentProvider.js";
import { enforcePaymentPolicy } from "../services/payments/providerRegistry.js";
import { createFakeTaxProvider, type TaxProvider } from "../services/payments/TaxProvider.js";
import type { PaymentSliceDeps } from "../services/payments/bookingPayments/deps.js";
import { quoteBookingPayment, startBookingCheckout, confirmBookingPayment } from "../services/payments/bookingPayments/checkout.js";
import { attributeCompletedTravelPartnerBookings } from "../services/creators/CreatorAttributionProducers.js";
import { paymentRow } from "../services/payments/bookingPayments/supabaseStore.js";
import { client as creatorClient, database as creatorDatabase } from "./helpers/creatorAttributionProducerDb.js";
import { processPaymentWebhook } from "../services/payments/bookingPayments/webhookProcessor.js";
import { requestBookingRefund } from "../services/payments/bookingPayments/refunds.js";
import { planMonthlyPayouts, executePlannedPayouts, holdOrReleasePayout } from "../services/payments/bookingPayments/payouts.js";
import { startRecipientOnboarding } from "../services/payments/bookingPayments/recipients.js";
import { createMemoryStore, createMemoryLedger, partyIdFor, type MemoryStore, type MemoryLedger } from "./helpers/memoryBookingPayments.js";
import type { BookingForPayment } from "../services/payments/bookingPayments/model.js";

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
interface Row { result: string; reason: string | null; payoutId: string | null; amountMinor: number; paymentId: string }
const rows = (v: unknown): Row[] => v as Row[];

let w: World;
beforeEach(() => { w = world(); });

it("the verified-booking producer consumes a signed capture once after service confirmation", async () => {
  const creator = creatorDatabase(1);
  const bookingId = creator.bookings[0]!.id;
  seedBooking(w, { bookingId });
  await onboardBuddy(w);
  const args = { bookingId, actorUserId: TRAVELER };
  const checkout = await startBookingCheckout(w.deps, args);
  assert.equal(checkout.httpStatus, 201);
  const confirmed = await confirmBookingPayment(w.deps, { ...args, paymentMethodRef: "fake_pm_card", returnUrl: null });
  assert.equal(confirmed.httpStatus, 200);
  const paymentId = String(checkout.body["paymentId"]);
  const scan = async () => {
    // Use the physical column mapping used by the Supabase booking payment store.
    creator.paymentAttempts.set(bookingId, [paymentRow(w.store.payments.get(paymentId)!)]);
    const result = await attributeCompletedTravelPartnerBookings(creatorClient(creator));
    assert.equal(result.ok, true);
    return creator.attributions.size;
  };
  assert.equal(await scan(), 0, "confirmation of checkout cannot substitute for a signed capture");
  const events = w.fake.control.webhooks.deliver();
  assert.ok(events.length > 0);
  const tampered = { ...events[0]!, rawBody: events[0]!.rawBody + " " };
  assert.equal((await processPaymentWebhook(w.deps, tampered)).httpStatus, 400);
  assert.equal(await scan(), 0);
  for (const event of events) assert.equal((await processPaymentWebhook(w.deps, event)).httpStatus, 200);
  assert.equal(await scan(), 1);
  for (const event of events) assert.equal((await processPaymentWebhook(w.deps, event)).httpStatus, 200);
  assert.equal(await scan(), 1);
});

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
  it("retains the signed edition from booking through quote and payment attempt", async () => {
    const version = "rab-booking/f3a6f8e2-8056-4e5d-9428-151eb5b10fac";
    seedBooking(w, { bookedCommission: { bps: 1000, version } });
    await onboardBuddy(w);
    const request = { bookingId: BOOKING, actorUserId: TRAVELER, tipMinor: 1000 };
    const quoted = await quoteBookingPayment(w.deps, request);
    const quote = quoted.body["quote"] as QuoteBody;
    assert.equal(quote.commission.ruleVersion, version);
    assert.equal(quote.lines.find(line => line.key === "commission_from_service")?.amount.amountMinor, 400);
    const started = await startBookingCheckout(w.deps, request);
    assert.equal(started.httpStatus, 201);
    const payments = await w.deps.store.listPaymentsForBooking(BOOKING);
    assert.ok(payments.ok);
    assert.equal(payments.value[0]?.commissionRuleVersion, version);
  });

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

  it("recovers a previously ignored signed capture and posts it once", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm", returnUrl: null });
    const event = w.fake.control.webhooks.pending().find(e => e.providerEventType === "payment_intent.succeeded");
    assert.ok(event);
    const id = event.providerEventId;
    await w.store.recordWebhookEvent(w.deps.provider.id, id, { endpoint: event.endpoint, type: event.providerEventType, occurredAt: w.clock.now.toISOString() });
    await w.store.markWebhookEventProcessed(w.deps.provider.id, id, "ignored");
    const delivery = w.fake.control.webhooks.redeliver(id);
    w.ledger.setAvailable(false);
    assert.equal((await processPaymentWebhook(w.deps, delivery)).httpStatus, 503);
    assert.equal(w.ledger.postings.size, 0);
    w.ledger.setAvailable(true);
    assert.equal((await processPaymentWebhook(w.deps, delivery)).body.outcome, "applied");
    const counted = w.ledger.postings.size;
    assert.ok(counted > 0);
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "captured");
    assert.equal((await processPaymentWebhook(w.deps, delivery)).body.outcome, "duplicate");
    assert.equal(w.ledger.postings.size, counted);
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

  it("the ledger booked but the payment write FAILED: the redelivery re-plans the SAME posting and the ledger replays it", async () => {
    seedBooking(w);
    await onboardBuddy(w);
    await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
    await confirmBookingPayment(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm", returnUrl: null });
    const pending = w.fake.control.webhooks.pending();
    w.store.failNext("updatePaymentIfUnchanged", 3); // the webhook's payment write is the compare-and-set one (F1)
    await deliverAll(w);
    for (const e of pending) await processPaymentWebhook(w.deps, w.fake.control.webhooks.redeliver(e.providerEventId));
    assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "captured");
    assert.equal(w.ledger.balance("user_payable", BUDDY_PARTY, "USD"), -3600, "booked once");
    assert.ok(w.ledger.replays() >= 1, "the re-run replayed the posting rather than booking it twice");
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
    assert.equal(w.ledger.balance("user_payable", BUDDY_PARTY, "USD"), -3600 + 4400, "the chargeback debits what the buddy was owed");
    assert.equal([...w.ledger.postings.values()].filter((x) => x.kind === "chargeback").length, 1);
  });

  for (const fault of ["currency", "oversized", "zero", "missing"] as const) {
    it(`retains a dispute hold and records no chargeback for a signed loss with ${fault} amount`, async () => {
      const id = await paidBooking(w);
      const p = w.store.payments.get(id)!;
      const dispute = w.fake.control.openDispute(p.intentRef!, "fraudulent");
      w.fake.control.webhooks.deliver(); // The loss may arrive before the open notice.
      w.fake.control.resolveDispute(dispute.disputeRef, "lost");
      const [delivery] = w.fake.control.webhooks.deliver();
      const event = JSON.parse(delivery!.rawBody);
      event.data.dispute.amount = fault === "missing" ? null : fault === "currency" ? { currency: "EUR", amountMinor: p.amountCapturedMinor }
        : { currency: p.amount.currency, amountMinor: fault === "zero" ? 0 : p.amountCapturedMinor + 1 };
      const signedLoss = w.fake.control.webhooks.signRawBody(JSON.stringify(event), "connect");
      for (let attempt = 0; attempt < 2; attempt++) {
        assert.equal((await processPaymentWebhook(w.deps, signedLoss)).httpStatus, 503);
        assert.equal(w.store.payments.get(id)?.state, "disputed");
        assert.equal(w.store.payments.get(id)?.failureReason, "dispute_amount_unverified");
        assert.equal([...w.ledger.postings.values()].filter(x => x.kind === "chargeback").length, 0);
      }
      const other = w.fake.control.openDispute(p.intentRef!, "other");
      w.fake.control.resolveDispute(other.disputeRef, "won");
      await deliverAll(w);
      assert.equal(w.store.payments.get(id)?.state, "disputed", "a different dispute cannot clear an unverified loss");
    });
  }

  for (const [amountMinor, expectedPayment, expectedBooking] of [[4400, "refunded", "refunded"], [1100, "partially_refunded", "partial"]] as const) {
    it(`a won dispute restores the ${expectedPayment} state from actual refund counters`, async () => {
      const id = await paidBooking(w);
      const dispute = w.fake.control.openDispute(w.store.payments.get(id)!.intentRef!, "fraudulent");
      const [opening] = w.fake.control.webhooks.deliver();
      const refund = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor });
      assert.equal(refund.httpStatus, 202);
      assert.equal((await processPaymentWebhook(w.deps, opening!)).httpStatus, 200);
      await deliverAll(w);
      assert.equal(w.store.payments.get(id)?.amountRefundedMinor, amountMinor);
      assert.equal(w.store.payments.get(id)?.state, "disputed");
      if (expectedPayment === "refunded") assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, "refunded");
      w.fake.control.resolveDispute(dispute.disputeRef, "won");
      assert.deepEqual(await deliverAll(w, { duplicates: 1 }), [200, 200]);
      assert.equal(w.store.payments.get(id)?.state, expectedPayment);
      assert.equal(w.store.bookings.get(BOOKING)?.paymentStatus, expectedBooking);
      assert.equal([...w.ledger.postings.values()].filter(x => x.kind === "chargeback").length, 0);
    });
  }

  it("one signed win cannot clear another open dispute; a delayed opening for a confirmed win cannot reopen it", async () => {
    const id = await paidBooking(w);
    const intent = w.store.payments.get(id)!.intentRef!;
    const first = w.fake.control.openDispute(intent, "fraudulent");
    assert.deepEqual(await deliverAll(w), [200]);
    const second = w.fake.control.openDispute(intent, "other");
    const [lateOpening] = w.fake.control.webhooks.deliver();
    w.fake.control.resolveDispute(first.disputeRef, "won");
    const [firstWin] = w.fake.control.webhooks.deliver();
    assert.equal((await processPaymentWebhook(w.deps, firstWin!)).httpStatus, 503);
    assert.equal(w.store.payments.get(id)?.state, "disputed");
    w.fake.control.resolveDispute(second.disputeRef, "won");
    assert.deepEqual(await deliverAll(w), [200]);
    assert.equal(w.store.payments.get(id)?.state, "succeeded");
    assert.equal((await processPaymentWebhook(w.deps, lateOpening!)).httpStatus, 200);
    assert.equal((await processPaymentWebhook(w.deps, firstWin!)).httpStatus, 200);
    assert.equal(w.store.payments.get(id)?.state, "succeeded");
    assert.equal([...w.ledger.postings.values()].filter(p => p.kind === "chargeback").length, 0);
  });

  it("a separate current loss holds a signed win but only its individual signed delivery books the chargeback", async () => {
    const id = await paidBooking(w);
    const intent = w.store.payments.get(id)!.intentRef!;
    const first = w.fake.control.openDispute(intent, "fraudulent");
    const second = w.fake.control.openDispute(intent, "other");
    w.fake.control.webhooks.deliver();
    w.fake.control.resolveDispute(second.disputeRef, "lost");
    const [loss] = w.fake.control.webhooks.deliver();
    w.fake.control.resolveDispute(first.disputeRef, "won");
    const [win] = w.fake.control.webhooks.deliver();
    assert.equal((await processPaymentWebhook(w.deps, win!)).httpStatus, 503);
    assert.equal(w.store.payments.get(id)?.state, "disputed");
    assert.equal([...w.ledger.postings.values()].filter(p => p.kind === "chargeback").length, 0);
    assert.equal((await processPaymentWebhook(w.deps, loss!)).httpStatus, 200);
    assert.equal((await processPaymentWebhook(w.deps, loss!)).httpStatus, 200);
    assert.equal((await processPaymentWebhook(w.deps, win!)).httpStatus, 200);
    assert.equal(w.store.payments.get(id)?.state, "reversed");
    assert.equal([...w.ledger.postings.values()].filter(p => p.kind === "chargeback").length, 1);
  });

  it("requires a current named win; a failed read persists a hold before retry, and an opening alone cannot release it", async () => {
    const id = await paidBooking(w);
    const intent = w.store.payments.get(id)!.intentRef!;
    const dispute = w.fake.control.openDispute(intent, "other");
    const [open] = w.fake.control.webhooks.deliver();
    w.fake.control.resolveDispute(dispute.disputeRef, "won");
    const [win] = w.fake.control.webhooks.deliver();
    const wrong = JSON.parse(win!.rawBody);
    wrong.id += "_absent";
    wrong.data.dispute.disputeRef += "_absent";
    const absent = w.fake.control.webhooks.signRawBody(JSON.stringify(wrong), "connect");
    assert.equal((await processPaymentWebhook(w.deps, absent)).httpStatus, 503);
    assert.equal(w.store.payments.get(id)?.state, "disputed");
    assert.equal((await processPaymentWebhook(w.deps, open!)).httpStatus, 200);
    assert.equal(w.store.payments.get(id)?.state, "disputed");
    w.fake.control.script.failNextOperation("getIntentDisputeClearance", "provider_unreachable");
    assert.equal((await processPaymentWebhook(w.deps, win!)).httpStatus, 503);
    assert.equal(w.store.payments.get(id)?.state, "disputed");
    assert.equal((await processPaymentWebhook(w.deps, win!)).httpStatus, 200);
    assert.equal(w.store.payments.get(id)?.state, "succeeded");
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

describe("payout eligibility is current and bound to the recorded provider", () => {
  async function finalisedPayment() {
    const paymentId = await paidBooking(w);
    seedBooking(w, { status: "completed", completedAt: "2026-08-20T16:00:00.000Z", disputeWindowExpiresAt: "2026-08-21T16:00:00.000Z" });
    w.clock.now = new Date("2026-09-01T12:00:00.000Z");
    return paymentId;
  }

  async function plannedPayout() {
    await finalisedPayment();
    const plan = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08");
    assert.equal(rows(plan.body["report"])[0].result, "planned");
    return String(rows(plan.body["report"])[0].payoutId);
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

  for (const [change, refusal] of [
    ["provider_dispute", "not_settled"], ["booking_dispute", "not_completed"], ["partial_refund", "payout_amount_changed"],
    ["fully_refunded", "not_settled"], ["refund_ahead_of_intent", "refund_pending"], ["refund_pending", "refund_pending"],
    ["commission_hold", "commission_rehearsal"], ["missing_reservation", "payout_reservation_changed"],
    ["duplicate_member", "payout_reservation_changed"], ["reservation_unreadable", "payout_payments_unreadable"],
    ["recipient_changed", "payout_reservation_changed"], ["settlement_currency", "settled_in_other_currency"],
    ["reopened_window", "dispute_window_open"], ["unknown_window", "finalisation_unknown"],
  ] as const) {
    it(`withholds a planned payout when ${change} and retains the original plan`, async () => {
      const payoutId = await plannedPayout();
      const payout = w.store.payouts.get(payoutId)!;
      const p = w.store.payments.get(payout.bookingPaymentIds[0])!;
      const booking = w.store.bookings.get(BOOKING)!;
      if (change === "provider_dispute") {
        w.fake.control.openDispute(p.intentRef!, "fraudulent");
        assert.ok((await deliverAll(w)).every(s => s === 200));
      }
      if (change === "booking_dispute") w.store.bookings.set(BOOKING, { ...booking, status: "disputed" });
      if (change === "partial_refund") w.store.payments.set(p.id, { ...p, state: "partially_refunded", amountRefundedMinor: 500 });
      if (change === "fully_refunded") w.store.payments.set(p.id, { ...p, state: "refunded", amountRefundedMinor: p.amountCapturedMinor });
      if (change === "refund_pending" || change === "refund_ahead_of_intent") {
        w.store.refunds.set("reserved-refund", {
          id: "reserved-refund", bookingPaymentId: p.id, provider: p.provider, idempotencyKey: "reserved-refund", refundRef: null,
          state: change === "refund_pending" ? "pending" : "succeeded", reason: "support_decision", amountMinor: 100,
          currency: "USD", refundPlatformFee: false, requestedByRole: "admin", requestedByPartyId: null, lastSnapshot: null, createdAt: p.updatedAt,
        });
      }
      if (change === "commission_hold") w.store.holdsBookingCommission = async () => ({ok:true, value:true});
      if (change === "missing_reservation") w.store.payments.set(p.id, { ...p, payoutId: null });
      if (change === "duplicate_member") w.store.payouts.set(payoutId, { ...payout, bookingPaymentIds: [p.id, p.id] });
      if (change === "reservation_unreadable") w.store.failNext("listReservedPayoutPayments");
      if (change === "recipient_changed") w.store.payments.set(p.id, { ...p, recipientRef: "other-account" });
      if (change === "settlement_currency") w.store.payments.set(p.id, { ...p, settlement: { ...p.settlement!, settled: { amountMinor: 100, currency: "GBP" } } });
      if (change === "reopened_window" || change === "unknown_window")
        w.store.bookings.set(BOOKING, { ...booking, disputeWindowExpiresAt: change === "unknown_window" ? null : "2026-10-01T00:00:00Z" });
      const originalPlan = structuredClone(w.store.payouts.get(payoutId));
      const originalReservation = w.store.payments.get(p.id)?.payoutId;
      const ledgerCount = w.ledger.postings.size;
      let requests = 0;
      const provider = w.deps.provider;
      w.deps = { ...w.deps, provider: { ...provider, requestPayout: async (req) => { requests++; return provider.requestPayout(req); } } };
      const result = await executePlannedPayouts(w.deps, [payoutId]);
      assert.equal(rows(result.body["results"])[0].result, refusal);
      assert.equal(requests, 0);
      assert.deepEqual(w.store.payouts.get(payoutId), originalPlan);
      assert.equal(w.store.payments.get(p.id)?.payoutId, originalReservation);
      assert.equal(w.ledger.postings.size, ledgerCount);
    });
  }

  it("withholds an already planned payout when a signed provider dispute has not reached the webhooks", async () => {
    const payoutId = await plannedPayout();
    const payout = w.store.payouts.get(payoutId)!;
    const payment = w.store.payments.get(payout.bookingPaymentIds[0])!;
    w.fake.control.openDispute(payment.intentRef!, "fraudulent");
    assert.equal(payment.state, "succeeded");
    const provider = w.deps.provider;
    let requests = 0;
    w.deps = { ...w.deps, provider: { ...provider, requestPayout: async (req) => { requests++; return provider.requestPayout(req); } } };
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0].result, "provider_dispute");
    w.deps = { ...w.deps, provider: { ...w.deps.provider, getIntentDisputeClearance: async () => { throw new Error("unavailable"); } } };
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0].result, "dispute_clearance_unavailable");
    assert.equal(requests, 0);
    assert.equal(w.store.payments.get(payment.id)?.payoutId, payoutId);
    assert.deepEqual(w.store.payouts.get(payoutId), payout);
  });

  it("re-reads the refundable balance when a refund lands during the provider dispute check", async () => {
    const id = await plannedPayout();
    const payment = w.store.payments.get(w.store.payouts.get(id)!.bookingPaymentIds[0])!;
    const provider = w.deps.provider;
    let sends = 0;
    w.deps = { ...w.deps, provider: { ...provider,
      getIntentDisputeClearance: async (req) => {
        const result = await provider.getIntentDisputeClearance(req);
        w.store.payments.set(payment.id, { ...payment, amountRefundedMinor: 300, state: "partially_refunded" });
        return result;
      },
      requestPayout: async (req) => { sends++; return provider.requestPayout(req); },
    } };
    assert.equal(rows((await executePlannedPayouts(w.deps, [id])).body["results"])[0].result, "payout_amount_changed");
    assert.equal(sends, 0);
    assert.equal(w.store.payments.get(payment.id)?.payoutId, id);
  });

  it("one won dispute cannot release a payout while the provider knows of a second open dispute", async () => {
    const id = await plannedPayout();
    const payment = w.store.payments.get(w.store.payouts.get(id)!.bookingPaymentIds[0])!;
    const closed = w.fake.control.openDispute(payment.intentRef!, "fraudulent");
    w.fake.control.openDispute(payment.intentRef!, "fraudulent");
    w.fake.control.resolveDispute(closed.disputeRef, "won");
    assert.equal(w.store.payments.get(payment.id)?.state, "succeeded");
    assert.equal(rows((await executePlannedPayouts(w.deps, [id])).body["results"])[0].result, "provider_dispute");
    assert.equal(w.store.payments.get(payment.id)?.payoutId, id);
  });

  it("does not resend or release an ambiguous payout after the first-attempt retry window", async () => {
    const { payoutId, delivery, payoutRef } = await lostPayoutResponse();
    const original = w.store.payouts.get(payoutId)!;
    w.clock.now = new Date(w.clock.now.getTime() + 23 * 60 * 60 * 1000);
    let sends = 0;
    const provider = w.deps.provider;
    w.deps = { ...w.deps, provider: { ...provider, requestPayout: async (req) => { sends++; return provider.requestPayout(req); } } };
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0].result, "dispatch_window_expired");
    assert.equal(sends, 0);
    assert.equal(w.store.payments.get(original.bookingPaymentIds[0])?.payoutId, payoutId);
    assert.equal((await processPaymentWebhook(w.deps, delivery)).body["outcome"], "applied");
    assert.equal(w.store.payouts.get(payoutId)?.payoutRef, payoutRef);
  });

  it("requires a positive claim and a matching acknowledgment before binding a request", async () => {
    const id = await plannedPayout();
    const original = w.store.payouts.get(id)!;
    const provider = w.deps.provider;
    let sends = 0;
    w.deps = { ...w.deps, provider: { ...provider, requestPayout: async (req) => {
      sends++;
      const r = await provider.requestPayout(req);
      if (r.status !== "ok") return r;
      return { ...r, value: { ...r.value, reference: {kind:"rab_monthly_payout", id:"different-plan"} } };
    } } };
    w.store.failNext("claimPayoutDispatch");
    assert.equal(rows((await executePlannedPayouts(w.deps, [id])).body["results"])[0].result, "dispatch_unavailable");
    assert.equal(sends, 0);
    w.clock.now = new Date(w.clock.now.getTime() + 72 * 60 * 60 * 1000);
    assert.equal(rows((await executePlannedPayouts(w.deps, [id])).body["results"])[0].result, "payout_acknowledgment_unverified");
    assert.equal(sends, 1);
    assert.equal(w.store.payouts.get(id)?.payoutRef, null);
    assert.equal(w.store.payments.get(original.bookingPaymentIds[0])?.payoutId, id);
    const [delivery] = w.fake.control.webhooks.deliver();
    assert.equal((await processPaymentWebhook(w.deps, delivery!)).body["outcome"], "applied");
    assert.ok(w.store.payouts.get(id)?.payoutRef);
  });

  it("honors an operator hold completed while the component payments are being checked", async () => {
    const payoutId = await plannedPayout();
    const lookup = w.store.listReservedPayoutPayments.bind(w.store);
    w.store.listReservedPayoutPayments = async (id) => {
      const data = await lookup(id);
      await holdOrReleasePayout(w.deps, { payoutId, action: "hold", reason: "under review", actorUserId: ADMIN });
      return data;
    };
    const provider = w.deps.provider;
    let requests = 0;
    w.deps = { ...w.deps, provider: { ...provider, requestPayout: async (req) => { requests++; return provider.requestPayout(req); } } };
    const result = await executePlannedPayouts(w.deps, [payoutId]);
    assert.equal(rows(result.body["results"])[0].result, "skipped_held");
    assert.equal(requests, 0);
  });

  it("a payment dispute after an uncertain payout response permits signed recovery only", async () => {
    const { payoutId, delivery, payoutRef } = await lostPayoutResponse();
    const payout = w.store.payouts.get(payoutId)!;
    const payment = w.store.payments.get(payout.bookingPaymentIds[0])!;
    w.fake.control.openDispute(payment.intentRef!, "fraudulent");
    await deliverAll(w);
    const provider = w.deps.provider;
    let requests = 0;
    w.deps = { ...w.deps, provider: { ...provider, requestPayout: async (req) => { requests++; return provider.requestPayout(req); } } };
    const result = await executePlannedPayouts(w.deps, [payoutId]);
    assert.equal(rows(result.body["results"])[0].result, "not_settled");
    assert.equal(w.store.payments.get(payment.id)?.payoutId, payoutId);
    assert.equal(requests, 0);
    assert.equal((await processPaymentWebhook(w.deps, delivery)).body["outcome"], "applied");
    assert.equal(w.store.payouts.get(payoutId)?.payoutRef, payoutRef);
    assert.equal((await processPaymentWebhook(w.deps, delivery)).body["outcome"], "duplicate");
  });

  it("a lost persistence response retries with the same payout key and never pays twice", async () => {
    const payoutId = await plannedPayout();
    const key = w.store.payouts.get(payoutId)!.idempotencyKey;
    w.store.failNext("transitionPayout");
    const first = await executePlannedPayouts(w.deps, [payoutId]);
    assert.equal(rows(first.body["results"])[0].result, "write_failed");
    const balances = w.fake.control.balances();
    const retry = await executePlannedPayouts(w.deps, [payoutId]);
    assert.equal(rows(retry.body["results"])[0].result, "requested");
    assert.equal(w.store.payouts.get(payoutId)!.idempotencyKey, key);
    assert.deepEqual(w.fake.control.balances(), balances);
    const again = await executePlannedPayouts(w.deps, [payoutId]);
    assert.equal(rows(again.body["results"])[0].result, "skipped_requested");
    assert.deepEqual(w.fake.control.balances(), balances);
  });

  async function lostPayoutResponse() {
    const payoutId = await plannedPayout();
    w.store.failNext("transitionPayout");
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
      assert.equal(rows(retry.body["results"])[0].result, revoked === "identity_removed" ? "identity_removed"
        : revoked === "identity_revoked" ? "recipient_not_verified" : "recipient_payouts_not_enabled");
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
    await holdOrReleasePayout(w.deps, { payoutId, action: "hold", reason: "review pending", actorUserId: ADMIN });
    assert.equal(rows((await executePlannedPayouts(w.deps, [payoutId])).body["results"])[0].result, "skipped_held");
    assert.equal((await processPaymentWebhook(w.deps, delivery)).body["outcome"], "applied");
    assert.equal(w.store.payouts.get(payoutId)!.payoutRef, payoutRef);
    assert.equal(w.store.payouts.get(payoutId)!.state, "pending");
  });
});

it("a capture webhook arriving before confirm returns stays captured and refundable", async () => {
  seedBooking(w);
  await onboardBuddy(w);
  const checkout = await startBookingCheckout(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER });
  assert.equal(checkout.httpStatus, 201);
  const provider = w.deps.provider;
  const deps = { ...w.deps, provider: { ...provider, confirmPaymentIntent: async (req: Parameters<typeof provider.confirmPaymentIntent>[0]) => {
    const response = await provider.confirmPaymentIntent(req);
    await deliverAll(w);
    return response;
  } } };
  const result = await confirmBookingPayment(deps, { bookingId: BOOKING, actorUserId: TRAVELER, paymentMethodRef: "fake_pm_card", returnUrl: null });
  assert.equal(result.httpStatus, 200);
  assert.equal(result.body.state, "succeeded");
  assert.equal(w.store.payments.get(String(checkout.body.paymentId))?.state, "succeeded");
  const refund = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
  assert.equal(refund.httpStatus, 202);
});

describe("monthly payouts: finalised, completed, verified; small balances carried forward", () => {
  async function completedAndFinalised(): Promise<void> {
    await paidBooking(w);
    const b = w.store.bookings.get(BOOKING)!;
    w.store.bookings.set(BOOKING, { ...b, status: "completed", completedAt: "2026-08-20T18:00:00.000Z", disputeWindowExpiresAt: "2026-08-23T18:00:00.000Z" });
    w.clock.now = new Date("2026-09-03T00:00:00.000Z");
  }

  it("keeps a captured payment out of payouts until the provider reports its settlement", async () => {
    await completedAndFinalised();
    const payment = [...w.store.payments.values()][0]!;
    await w.store.updatePayment(payment.id, { settlement: null });
    const plan = await planMonthlyPayouts(w.deps, { minimumByCurrency: { USD: 100 } }, "2026-08");
    assert.equal(rows(plan.body["ineligible"])[0].reason, "not_settled");
    assert.equal(w.store.payouts.size, 0);
  });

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
      booking_rate_terms: null,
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
    // Both payment writers are wrapped, so the interleaving is forced whichever one the processor uses.
    const realCas = w.store.updatePaymentIfUnchanged;
    const realPlain = w.store.updatePayment;
    const gate = async <T>(patch: { lastSnapshot?: { state?: string } | null }, write: () => Promise<T>): Promise<T> => {
      const isNewer = patch.lastSnapshot?.state === "succeeded";
      if (!isNewer && patch.lastSnapshot) await newerDone; // the stale write waits until the newer one has landed
      const r = await write();
      if (isNewer) newerWritten();
      return r;
    };
    w.store.updatePaymentIfUnchanged = (id, held, patch) => gate(patch, () => realCas(id, held, patch));
    w.store.updatePayment = (id, patch) => gate(patch, () => realPlain(id, patch));
    const [rOld, rNew] = await Promise.all([processPaymentWebhook(w.deps, older), processPaymentWebhook(w.deps, newest)]);
    w.store.updatePaymentIfUnchanged = realCas;
    w.store.updatePayment = realPlain;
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
    assert.equal(r2.body["reconciliationPending"], true);
    assert.deepEqual(r2.body["providerRefunded"], { amountMinor: 4400, currency: "USD" });
    assert.deepEqual(r2.body["ledgerRefunded"], { amountMinor: 0, currency: "USD" });
    assert.equal(refundCalls, 1, "the second refund never reached the provider");
    assert.equal([...w.store.refunds.values()].filter((x) => x.bookingPaymentId === paymentId).length, 1);
  });

  it("a support refund still REQUESTED (the provider was unreachable) blocks a second, smaller decision: 409, never sent", async () => {
    await paidBooking(w);
    w.fake.control.script.failNextOperation("refundPayment", "provider_unreachable");
    const r1 = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1000, requestKey: "k-first" });
    assert.equal(r1.httpStatus, 503, JSON.stringify(r1.body));
    assert.equal([...w.store.refunds.values()][0]?.state, "requested", "premise: the first refund is in flight");
    let refundCalls = 0;
    const real = w.deps.provider;
    w.deps = { ...w.deps, provider: { ...real, refundPayment: ((r: Parameters<typeof real.refundPayment>[0]) => { refundCalls++; return real.refundPayment(r); }) as typeof real.refundPayment } };
    const r2 = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor: 500, requestKey: "k-second" });
    assert.equal(r2.httpStatus, 409, JSON.stringify(r2.body));
    assert.equal(r2.body["error"], "refund_in_progress");
    assert.equal(r2.body["reconciliationPending"], undefined);
    assert.equal(r2.body["providerRefunded"], undefined);
    assert.equal(refundCalls, 0, "the second refund never reached the provider");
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
    assert.equal(r2.body["message"], "Everything paid for this booking has already been refunded.");
  });

  it("reports two named successful refunds separately from a partially reconciled booking", async () => {
    await paidBooking(w);
    const support = (amountMinor: number, requestKey: string) => requestBookingRefund(w.deps, {
      bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "support_decision", amountMinor, requestKey,
    });
    assert.equal((await support(2201, "first")).httpStatus, 202);
    await deliverAll(w);
    assert.equal((await support(2199, "remaining")).httpStatus, 202);
    const status = () => requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: ADMIN, actorIsAdmin: true, trigger: "service_unavailable" });
    const result = await status();
    assert.equal(result.httpStatus, 409);
    assert.equal(result.body["reconciliationPending"], true);
    assert.deepEqual(result.body["providerRefunded"], { amountMinor: 4400, currency: "USD" });
    assert.deepEqual(result.body["ledgerRefunded"], { amountMinor: 2201, currency: "USD" });

    const [first, second] = [...w.store.refunds.values()];
    assert.ok(first?.refundRef && second?.refundRef);
    for (const patch of [{ refundRef: null }, { refundRef: first.refundRef }, { currency: "EUR" }, { provider: "other" }]) {
      w.store.refunds.set(second.id, { ...second, ...patch });
      const ambiguous = await status();
      assert.equal(ambiguous.httpStatus, 409);
      assert.equal(ambiguous.body["providerRefunded"], undefined);
    }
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
    const realCas = store.updatePaymentIfUnchanged;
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
        requestedByRole: "admin", requestedByPartyId: null, lastSnapshot: null, createdAt: "2026-08-10T12:00:00.000Z",
      });
      const r = await requestBookingRefund(w.deps, { bookingId: BOOKING, actorUserId: TRAVELER, actorIsAdmin: false, trigger: "cancelled_before_service" });
      assert.equal(r.httpStatus, 202, `a ${state} refund moved no money and holds nothing: ${JSON.stringify(r.body)}`);
    });
  }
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

import { recheckBookingRecipient } from "../services/payments/bookingPayments/bookingRecipientReadiness.js";
import { readBuddyPaymentReadiness } from "../services/payments/bookingPayments/recipientReadiness.js";

describe("processor confirmation between search and booking", () => {
  it("a host can be booked while verified, then loses search and booking eligibility without waiting for a webhook", async () => {
    const w = world();
    const ref = await onboardBuddy(w);
    assert.deepEqual(await readBuddyPaymentReadiness(w.store, BUDDY), { state: "ready" });
    assert.deepEqual(await recheckBookingRecipient(w.store, w.deps.provider, BUDDY), { state: "ready" });
    w.fake.control.setRecipientOnboarding(ref, "restricted");
    assert.deepEqual(await readBuddyPaymentReadiness(w.store, BUDDY), { state: "ready" });
    assert.equal((await recheckBookingRecipient(w.store, w.deps.provider, BUDDY)).state, "not_ready");
    assert.equal((await readBuddyPaymentReadiness(w.store, BUDDY)).state, "not_ready");
    assert.equal(w.store.payments.size, 0);
  });
  it("a legacy row, an unavailable provider, a different account response or a failed save cannot allow a booking", async () => {
    const w = world();
    await onboardBuddy(w);
    const account = w.store.recipients.get(BUDDY_PARTY)!;
    const validate = w.deps.provider.validateRecipient;
    const stub = (method: typeof validate) => ({ id: w.deps.provider.id, validateRecipient: method });
    for (const field of ["transfersActive", "cardPaymentsActive"] as const) {
      const legacy = { ...account };
      Reflect.deleteProperty(legacy, field);
      w.store.recipients.set(BUDDY_PARTY, legacy);
      let called = false;
      assert.equal((await recheckBookingRecipient(w.store, stub(async (ref) => { called = true; return validate(ref); }), BUDDY)).state, "not_ready");
      assert.equal(called, false);
    }
    w.store.recipients.set(BUDDY_PARTY, account);
    assert.equal((await recheckBookingRecipient(w.store, stub(async () => { throw new Error("offline"); }), BUDDY)).state, "unreadable");
    const wrong = stub(async (ref) => {
      const r = await validate(ref);
      if (r.status !== "ok") throw new Error("expected verified fixture");
      return { ...r, value: { ...r.value, recipientRef: "different-account" } };
    });
    assert.equal((await recheckBookingRecipient(w.store, wrong, BUDDY)).state, "unreadable");
    w.store.failNext("updateExistingRecipient");
    assert.equal((await recheckBookingRecipient(w.store, w.deps.provider, BUDDY)).state, "unreadable");
  });
});

it("a signed account disconnection revokes payment proof for search, and retries are idempotent", async () => {
  const w = world();
  const ref = await onboardBuddy(w);
  w.fake.control.setRecipientOnboarding(ref, "verified");
  const [delivery] = w.fake.control.webhooks.deliver();
  assert.ok(delivery);
  const event = JSON.parse(delivery.rawBody);
  const verified = await w.fake.verifyAndParseWebhook(delivery);
  assert.equal(verified.status, "ok");
  if (verified.status !== "ok" || verified.value.body.kind !== "recipient") throw new Error("expected account event");
  event.data = { kind: "recipient_disconnected", recipientRef: ref, observedAt: verified.value.body.recipient.updatedAt };
  const signed = w.fake.control.webhooks.signRawBody(JSON.stringify(event), "connect");
  assert.equal((await processPaymentWebhook(w.deps, signed)).body["outcome"], "applied");
  assert.equal((await processPaymentWebhook(w.deps, signed)).body["outcome"], "duplicate");
  assert.equal((await readBuddyPaymentReadiness(w.store, BUDDY)).state, "not_ready");
});

it("held bookings record only account-bound signed facts and keep their capture outside platform revenue", async () => {
  w.store.holdsBookingCommission = async () => ({ok:true,value:true});
  w.store.bookingAllocationVersion = async () => ({ok:true,value:2});
  const received = new Map<string, string>();
  w.store.recordCommissionProof = async proof => {
    received.set(proof.event, proof.kind);
    return {ok:true};
  };
  seedBooking(w);
  await onboardBuddy(w);
  const checkout = await startBookingCheckout(w.deps, {bookingId:BOOKING,actorUserId:TRAVELER});
  assert.equal(checkout.httpStatus,201);
  const confirm = await confirmBookingPayment(w.deps, {bookingId:BOOKING,actorUserId:TRAVELER,paymentMethodRef:"fake_pm_card",returnUrl:null});
  assert.equal(confirm.httpStatus,200);
  assert.equal(received.size,0);
  const deliveries = w.fake.control.webhooks.deliver();
  const succeeded = deliveries.find(e => JSON.parse(e.rawBody).data?.intent?.state === "succeeded")!;
  const alternate = JSON.parse(succeeded.rawBody);
  alternate.account = "fake_acct_unrelated";
  alternate.id += "_wrong";
  const wrong = w.fake.control.webhooks.signRawBody(JSON.stringify(alternate),"connect");
  assert.equal((await processPaymentWebhook(w.deps,wrong)).httpStatus,503);
  assert.equal(received.size,0);
  assert.equal(w.ledger.postings.size,0);
  for (const e of deliveries) assert.equal((await processPaymentWebhook(w.deps,e)).httpStatus,200);
  assert.equal((await processPaymentWebhook(w.deps,succeeded)).httpStatus,200);
  assert.deepEqual([...received.values()],["capture"]);
  const legs=[...w.ledger.postings.values()].filter(p=>p.kind==="capture").flatMap(p=>p.entries);
  assert.ok(legs.some(e=>e.account==="hold_reserve" && e.amountMinor<0));
  assert.ok(legs.every(e=>e.account!=="platform_revenue"));
});
