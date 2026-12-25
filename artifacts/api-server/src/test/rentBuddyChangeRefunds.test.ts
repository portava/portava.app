/**
 * The money of an agreed change, from the instruction to the refund, the journal and the Buddy's payout (changeRefunds.ts,
 * changeRecords.ts), against the simulated provider. What each change gives back is in rentBuddyChangeAccounting.test.ts.
 *
 * The charge for an increase is taken here by the ordinary checkout, as a stand-in: the payment side decides how it is taken.
 *
 * Run: node --import tsx/esm --test src/test/rentBuddyChangeRefunds.test.ts
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createFakePaymentProvider, type FakePaymentProvider } from "../services/payments/FakePaymentProvider.js";
import { guardPaymentProvider, intentHandle } from "../services/payments/PaymentProvider.js";
import { enforcePaymentPolicy } from "../services/payments/providerRegistry.js";
import { createFakeTaxProvider } from "../services/payments/TaxProvider.js";
import type { AdjustmentInstruction, DeliveryDecision } from "../services/payments/bookingPayments/changeAccounting.js";
import { bookingMoney, readChanges } from "../services/payments/bookingPayments/changeRecords.js";
import type { ObligationAnswer } from "../services/payments/bookingPayments/changeObligation.js";
import { settleBookingChanges, settleChangedBookings } from "../services/payments/bookingPayments/changeRefunds.js";
import { stopCancelledBooking } from "../services/payments/bookingPayments/cancelledBookingStop.js";
import { confirmBookingPayment, startBookingCheckout } from "../services/payments/bookingPayments/checkout.js";
import type { PaymentSliceDeps } from "../services/payments/bookingPayments/deps.js";
import { confirmedMinor, withTransfers, type ConfirmedTransfer } from "../services/payments/bookingPayments/confirmedTransfers.js";
import type { DuplicateDecision } from "../services/payments/bookingPayments/duplicateDecisions.js";
import type { BookingForPayment, BookingPaymentRecord, RefundRecord } from "../services/payments/bookingPayments/model.js";
import { executePlannedPayouts, planMonthlyPayouts } from "../services/payments/bookingPayments/payouts.js";
import { startRecipientOnboarding } from "../services/payments/bookingPayments/recipients.js";
import { REFUND_LEASE_MS, REFUND_TRIGGERS, repeatRefund, requestBookingRefund, type RefundRequest } from "../services/payments/bookingPayments/refunds.js";
import { processPaymentWebhook } from "../services/payments/bookingPayments/webhookProcessor.js";
import { createMemoryLedger, createMemoryStore, partyIdFor, type MemoryLedger, type MemoryStore } from "./helpers/memoryBookingPayments.js";
import { createMemoryChanges, type MemoryChanges } from "./helpers/memoryChanges.js";

const LOCAL = { NODE_TEST_CONTEXT: "child-v8" } as unknown as NodeJS.ProcessEnv;
const TRAVELER = "traveler-1", BUDDY = "buddy-user-1", BOOKING = "booking-1";

let fake: FakePaymentProvider, store: MemoryStore, ledger: MemoryLedger, changes: MemoryChanges, deps: PaymentSliceDeps, now: Date, revision: number;
/** Every refund that reached the provider, by key and amount. */
let sent: Array<[string, number | "full"]>;
/** The bank transfers that Finance confirmed, and what the database keeps from the Buddy for each payment because of them (rab_transfer_held). */
let transfers: ConfirmedTransfer[], kept: Map<string, number>;

function world(): void {
  fake = createFakePaymentProvider({ env: LOCAL });
  const tax = createFakeTaxProvider({ env: LOCAL });
  store = createMemoryStore(); ledger = createMemoryLedger(); changes = createMemoryChanges(store);
  now = new Date("2026-08-10T12:00:00.000Z"); revision = 0; sent = []; transfers = []; kept = new Map();
  const provider = enforcePaymentPolicy(guardPaymentProvider(fake, () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax });
  let n = 0;
  deps = {
    provider: { ...provider, refundPayment: (r) => { sent.push([r.idempotencyKey, r.amountMinor]); return provider.refundPayment(r); } },
    transfers: { forBooking: async () => ({ ok: true, value: [...transfers] }), keptMinor: async (id) => ({ ok: true, value: kept.get(id) ?? 0 }) },
    tax, store, ledger, changes, paymentsOperational: () => ({ operational: true, reason: "ok" }), bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", newId: () => `id-${++n}`, now: () => now,
  };
}
beforeEach(world);

const deliver = async () => { for (const d of fake.control.webhooks.deliver()) assert.equal((await processPaymentWebhook(deps, d)).httpStatus, 200); };
const later = (ms = REFUND_LEASE_MS + 1000) => { now = new Date(now.getTime() + ms); };
const settle = () => settleBookingChanges(deps, BOOKING);
const first = (): BookingPaymentRecord => [...store.payments.values()].find((p) => p.bookingId === BOOKING)!;
const booking = (over: Partial<BookingForPayment>) => { store.bookings.set(BOOKING, { ...store.bookings.get(BOOKING)!, ...over }); };

async function takePayment(tipMinor: number, bookingId = BOOKING, meanwhile = () => {}): Promise<BookingPaymentRecord> {
  const started = await startBookingCheckout(deps, { bookingId, actorUserId: TRAVELER, ...(tipMinor > 0 && { tipMinor }) });
  assert.equal(started.httpStatus, 201, JSON.stringify(started.body));
  meanwhile();
  const confirmed = await confirmBookingPayment(deps, { bookingId, actorUserId: TRAVELER, paymentMethodRef: "fake_pm_card", returnUrl: null });
  assert.equal(confirmed.httpStatus, 200, JSON.stringify(confirmed.body));
  await deliver();
  return store.payments.get(String(started.body["paymentId"]))!;
}
async function paid(serviceMinor = 4000, tipMinor = 500): Promise<BookingPaymentRecord> {
  store.bookings.set(BOOKING, {
    bookingId: BOOKING, status: "confirmed", paymentStatus: "not_required", travelerId: TRAVELER, buddyProfileId: "bp-1", buddyUserId: BUDDY, serviceCountry: "US", serviceMinor, currency: "USD",
    startsAt: "2026-08-20T15:00:00.000Z", startBasis: "city_timezone", completedAt: null, disputeWindowExpiresAt: null, isTestBooking: false, paymentMode: "full_in_app",
  });
  const r = await startRecipientOnboarding(deps, { userId: BUDDY, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
  fake.control.setRecipientOnboarding(String(r.body["recipientRef"]), "verified");
  await deliver();
  return takePayment(tipMinor);
}
/** The booking side hands over a change that was agreed properly. */
function agree(from: number, to: number, over: Partial<AdjustmentInstruction> = {}): AdjustmentInstruction {
  later(60_000);
  const n = ++revision, up = to > from, i: AdjustmentInstruction = {
    changeId: `c${n}`, bookingId: BOOKING, revision: n, kind: up ? "price_increased" : "price_reduced", cause: null, initiator: "buddy", previousServiceMinor: from, revisedServiceMinor: to, currency: "USD",
    consent: up ? { party: "traveller", revision: n } : null, delivery: "not_started", decidedAt: now.toISOString(), ...over,
  };
  changes.instructions.push(i);
  return i;
}
const decline = (price: number, over: Partial<AdjustmentInstruction> = {}) => agree(price, price, { kind: "cancelled", cause: "material_change_declined", ...over });
/** The traveller agreed to a higher price, and one more charge pays for the difference. */
async function increase(from: number, to: number, linked = true): Promise<BookingPaymentRecord> {
  return further(agree(from, to).changeId, to - from, { linked });
}
/** `meanwhile` happens after the charge was made and before it went through. */
async function further(changeId: string, serviceMinor: number, over: { linked?: boolean; meanwhile?: () => void } = {}): Promise<BookingPaymentRecord> {
  const attemptNo = 1 + store.payments.size, other = `further-${attemptNo}`;
  store.bookings.set(other, { ...store.bookings.get(BOOKING)!, bookingId: other, serviceMinor, paymentStatus: "not_required" });
  const extra = { ...(await takePayment(0, other, over.meanwhile)), bookingId: BOOKING, attemptNo };
  store.payments.set(extra.id, extra); store.bookings.delete(other);
  if (over.linked !== false) changes.links.push({ paymentId: extra.id, changeId });
  return extra;
}
const completed = () => { later(60_000); booking({ status: "completed", completedAt: "2026-08-20T18:00:00.000Z", disputeWindowExpiresAt: "2026-08-27T18:00:00.000Z" }); now = new Date("2026-09-01T09:00:00.000Z"); };
/** What the journal says each account has: what Portava earned, the tax it owes, and what it owes the Buddy. */
function books(): { revenue: number; tax: number; buddy: number; clearing: number } {
  const of = (account: string, sign: 1 | -1) => [...ledger.postings.values()].flatMap((p) => p.entries).filter((e) => e.account === account).reduce((n, e) => n + sign * e.amountMinor, 0);
  return { revenue: of("platform_revenue", -1), tax: of("tax_withheld", -1), buddy: of("user_payable", -1), clearing: of("processor_clearing", 1) };
}
const moved = () => [...store.payments.values()].map((p) => [p.amountRefundedMinor, p.platformFeeRefundedMinor]);
const key = (p: BookingPaymentRecord, change: string) => `rab-refund:${p.id}:price_reduced:req:change/${change}`;
interface Line { result: string; amountMinor: number }
const plan = async () => { const { body } = await planMonthlyPayouts(deps, { minimumByCurrency: { USD: 100 } }, "2026-08"); return { planned: (body["report"] as Line[]).map((l) => l.amountMinor), waits: (body["ineligible"] as Array<{ reason: string }>).map((x) => x.reason) }; };
async function money() {
  const view = await readChanges(deps, BOOKING);
  assert.ok(view && view !== "unreadable");
  const m = await bookingMoney(deps, view);
  assert.ok(m.ok, JSON.stringify(m));
  const { capturedMinor, refundedMinor, refundOnItsWayMinor, refundOwedMinor, outstanding } = m.value;
  return [capturedMinor, refundedMinor, refundOnItsWayMinor, refundOwedMinor, outstanding?.serviceMinor ?? 0];
}
/** Why what is outstanding must not be charged yet, or why nobody can say what is. */
async function chargeWaits() {
  const view = await readChanges(deps, BOOKING);
  assert.ok(view && view !== "unreadable");
  const m = await bookingMoney(deps, view);
  return m.ok ? m.value.chargeWaits : m.reason;
}
const NOTHING_WAITS = { state: "settled", compensation: null };
const why = async () => { const got = await settle(); return got.state === "settled" ? got.state : got.reason; };
/** Support refunds part of a charge. */
async function goodwill(p: BookingPaymentRecord, amountMinor: number, requestKey = `goodwill-${amountMinor}`): Promise<RefundRecord> {
  const { httpStatus, body } = await requestBookingRefund(deps, { bookingId: BOOKING, paymentId: p.id, trigger: "support_decision", amountMinor, requestKey, actorIsAdmin: true, actorUserId: "admin-1" });
  assert.equal(httpStatus, 202, JSON.stringify(body));
  await deliver();
  return [...store.refunds.values()].at(-1)!;
}
const bounce = async (r: RefundRecord) => { fake.control.failRefund(store.refunds.get(r.id)!.refundRef!); await deliver(); };
/** Finance closes a failed refund: it is not sent again, and this much of it was paid to the traveller in another way (rab_close_failed_refund, 4393). */
/** Finance confirms the transfer that paid what this refund did not. `keptMinor`: what of the payment is not the Buddy's any more. */
const confirm = (r: RefundRecord, amountMinor: number, keptMinor: number) => { transfers.push({ paymentId: r.bookingPaymentId, refundId: r.id, amountMinor }); kept.set(r.bookingPaymentId, keptMinor); };
const close = (r: RefundRecord, paidOutsideMinor: number) => store.refunds.set(r.id, { ...store.refunds.get(r.id)!, notRepeatedBy: "decision-1", givenUpMinor: r.amountMinor, paidOutsideMinor, givenUpByHandMinor: 0 });

/** The provider reports after all that this refund was made, and its charge counts it. */
const madeAfterAll = (r: RefundRecord) => {
  const p = [...store.payments.values()].find((x) => x.id === r.bookingPaymentId)!;
  store.refunds.set(r.id, { ...store.refunds.get(r.id)!, state: "succeeded" });
  store.payments.set(p.id, { ...p, amountRefundedMinor: p.amountRefundedMinor + r.amountMinor!, state: p.amountRefundedMinor + r.amountMinor! === p.amountCapturedMinor ? "refunded" : "partially_refunded" });
};
/** Somebody refunds the first payment at the provider by hand, and returns the fee with it. */
const byHand = async (amountMinor: number, idempotencyKey = `by-hand-${amountMinor}`): Promise<string> => {
  const r = await fake.refundPayment({ idempotencyKey, intent: intentHandle(first() as never), amountMinor, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false });
  assert.ok(r.status === "ok", JSON.stringify(r)); await deliver();
  return r.value.refundRef;
};

describe("a lower price goes back by itself", () => {
  it("40 to 30 to 25: 15 in all with its tax. The tip stays, and the books are those of a booking at 25", async () => {
    const p = await paid();
    agree(4000, 3000);
    assert.equal((await settle()).state, "settled"); await deliver();
    agree(3000, 2500);
    assert.equal((await settle()).state, "settled"); await deliver();
    assert.deepEqual(sent, [[key(p, "c1"), 1100], [key(p, "c2"), 550]]);
    assert.deepEqual([moved(), first().state], [[[1650, 300]], "partially_refunded"]);
    // 25.00 service, 2.50 tax and the tip of 5.00; Portava has 10% of the service, and the tip is all the Buddy's.
    assert.deepEqual(books(), { revenue: 250, tax: 250, buddy: 2250 + 500, clearing: 2500 + 250 + 500 });
    const calls = sent.length;
    assert.deepEqual([await settle(), sent.length], [NOTHING_WAITS, calls], "asked again, nothing more is sent");
  });

  it("the record says why, who changed it, from which price to which, and what it is made of", async () => {
    const p = await paid();
    agree(4000, 3000); await settle();
    agree(3000, 2500, { initiator: "traveller", consent: { party: "buddy", revision: 2 } }); await settle();
    const { recordedAt, decidedAt, ...said } = changes.adjustments[1]!;
    assert.deepEqual(said, {
      changeId: "c2", paymentId: p.id, bookingId: BOOKING, request: key(p, "c2"), reason: "price_reduced", initiator: "traveller", originalServiceMinor: 4000, previousServiceMinor: 3000, revisedServiceMinor: 2500,
      currency: "USD", consent: { party: "buddy", revision: 2 }, delivery: "not_started", serviceMinor: 500, taxMinor: 50, tipMinor: 0, refundMinor: 550, commissionMinor: 50, platformTaxMinor: 50, coveredBy: null,
    });
    assert.ok(Date.parse(recordedAt) >= Date.parse(decidedAt));
    assert.deepEqual([...store.refunds.values()].map((r) => [r.reason, r.amountMinor, r.requestedByRole, r.requestedByPartyId]), [["price_reduced", 1100, "admin", null], ["price_reduced", 550, "admin", null]]);
  });

  it("two changes before anything was sent, or before the first refund is booked, give the same", async () => {
    for (const between of [async () => undefined, async () => { await settle(); }]) {
      world();
      const p = await paid();
      agree(4000, 3000); await between(); agree(3000, 2500);
      for (let n = 0; n < 3; n++) { await settle(); later(); }
      await deliver(); assert.deepEqual(await settle(), NOTHING_WAITS);
      assert.deepEqual([new Set(sent.map(([k]) => k)), moved()], [new Set([key(p, "c1"), key(p, "c2")]), [[1650, 300]]]);
      assert.deepEqual(books(), { revenue: 250, tax: 250, buddy: 2750, clearing: 3250 });
    }
  });

  it("a change of a few cents: each keeps its own split between tax and commission in the books, whatever comes after it", async () => {
    await paid(4009);
    agree(4009, 4004); await settle(); await deliver();
    assert.deepEqual([moved(), books()], [[[6, 1]], { revenue: 400, tax: 400, buddy: 3604 + 500, clearing: 4904 }], "a cent of tax, and no commission");
    agree(4004, 3000); await settle(); await deliver();
    assert.deepEqual([await settle(), books()], [NOTHING_WAITS, { revenue: 300, tax: 300, buddy: 2700 + 500, clearing: 3800 }]);
  });

  it("a refund that the provider has not finished is on its way, not made: nobody is told it is settled, and the Buddy waits", async () => {
    await paid();
    agree(4000, 3000); completed();
    const { provider } = deps;
    deps = { ...deps, provider: { ...provider, refundPayment: async (r) => { const got = await provider.refundPayment(r); return got.status === "ok" ? { ...got, value: { ...got.value, state: "pending" as const } } : got; } } };
    assert.deepEqual([await settle(), (await plan()).planned, await settle()], [{ state: "waiting", reason: "refund_on_its_way" }, [], { state: "waiting", reason: "refund_on_its_way" }]);
    await deliver();
    assert.deepEqual([await settle(), sent.length, await plan()], [NOTHING_WAITS, 1, { planned: [3200], waits: [] }]);
  });

  it("the same change handed over twice, or an event delivered twice, is one refund", async () => {
    await paid();
    const i = agree(4000, 3000);
    changes.instructions.push({ ...i });
    await settle();
    for (const d of fake.control.webhooks.deliver({ duplicates: 2 })) await processPaymentWebhook(deps, d);
    assert.deepEqual([await settle(), sent.length, moved()], [NOTHING_WAITS, 1, [[1100, 200]]]);
  });

  it("two servers at once, started at every distance: one record and one refund for each change", async () => {
    for (let gap = 0; gap < 60; gap += 3) {
      world();
      const p = await paid();
      agree(4000, 3000); agree(3000, 2500);
      const wait = async () => { for (let n = 0; n < gap; n++) await Promise.resolve(); return settle(); };
      await Promise.all([settle(), wait()]);
      for (let n = 0; n < 4; n++) { later(); await deliver(); await settle(); }
      assert.deepEqual([changes.adjustments.length, moved()], [2, [[1650, 300]]], `gap ${gap}`);
      assert.deepEqual([...store.refunds.values()].map((r) => [r.idempotencyKey, r.state]).sort(), [[key(p, "c1"), "succeeded"], [key(p, "c2"), "succeeded"]], `gap ${gap}`);
      assert.deepEqual(await settle(), NOTHING_WAITS, `gap ${gap}`);
    }
  });

  it("nobody can ask for one: not a person, and not Portava without a record of it", async () => {
    const p = await paid(), req: RefundRequest = { bookingId: BOOKING, paymentId: p.id, trigger: "price_reduced", amountMinor: 1100, requestKey: "change/c1", actorIsAdmin: true, actorUserId: "system", worker: true };
    assert.ok(!REFUND_TRIGGERS.includes("price_reduced"), "the route takes only these");
    const { worker: _, ...person } = req;
    const answers = [await requestBookingRefund(deps, person), await requestBookingRefund(deps, req)];
    agree(4000, 3000); await settle();
    answers.push(await requestBookingRefund(deps, { ...req, amountMinor: 1101 }), await requestBookingRefund(deps, { ...req, requestKey: "change/c2" }), await requestBookingRefund(deps, { ...req, actorIsAdmin: false, actorUserId: TRAVELER }));
    assert.deepEqual([answers.map((a) => a.body["error"]), sent.length], [["invalid_payload", "change_not_recorded", "change_not_recorded", "change_not_recorded", "forbidden"], 1]);
  });
});

describe("what was interrupted is finished, once", () => {
  it("stopped before the record, after it, or without the provider's answer: the next run carries on under the same key", async () => {
    for (const [what, stop] of [
      ["the changes cannot be read", () => changes.failNext("listInstructions")], ["the record fails", () => changes.failNext("record")], ["the refund's own row fails", () => store.failNext("insertRefund")],
      ["the provider is down", () => fake.control.script.failNextOperation("refundPayment", "provider_unreachable")], ["the answer cannot be written", () => store.failNext("updateRefund", 2)],
    ] as const) {
      world();
      const p = await paid();
      agree(4000, 3000); stop();
      assert.equal((await settle()).state, "waiting", what);
      for (let n = 0; n < 3; n++) { later(); await settle(); await deliver(); }
      assert.deepEqual([await settle(), moved(), new Set(sent.map(([k]) => k))], [NOTHING_WAITS, [[1100, 200]], new Set([key(p, "c1")])], what);
    }
  });

  it("a refund that failed at the bank stays owed. Nothing more is sent by itself, support asks for it again, and then the next change goes on", async () => {
    const p = await paid();
    agree(4000, 3000); await settle(); await deliver();
    const row = [...store.refunds.values()][0]!;
    fake.control.failRefund(row.refundRef!); await deliver();
    agree(3000, 2500);
    const got = await settle();
    assert.deepEqual([got.state, got.state === "held" && got.reason, sent.length], ["held", "refund_failed_before", 1]);
    assert.deepEqual(changes.adjustments.map((a) => a.refundMinor), [1100, 550], "both are owed");
    completed();
    assert.deepEqual(await plan(), { planned: [], waits: ["refund_failed"] });
    assert.equal((await repeatRefund(deps, first(), [...store.refunds.values()][0]!)).httpStatus, 202); await deliver();
    await settle(); await deliver();
    assert.deepEqual([await settle(), first().amountRefundedMinor, sent.map(([k]) => k)], [NOTHING_WAITS, 1650, [key(p, "c1"), `${key(p, "c1")}:again:2`, key(p, "c2")]]);
    assert.deepEqual(books().buddy, 2750);
  });

  it("two refunds of one charge go in the order they were agreed: the second one does not overtake one that was stopped", async () => {
    const p = await paid();
    agree(4000, 3000); agree(3000, 2500); store.failNext("insertRefund");
    assert.deepEqual([(await settle()).state, sent], ["waiting", []]);
    for (let n = 0; n < 3; n++) { later(); await settle(); await deliver(); }
    assert.deepEqual([await settle(), sent], [NOTHING_WAITS, [[key(p, "c1"), 1100], [key(p, "c2"), 550]]]);
  });

  /** Two charges, 40 and 10 more. The price came down to 45, and the refund of that on the second charge failed at the bank. */
  async function secondFailed(): Promise<{ readonly one: BookingPaymentRecord; readonly two: BookingPaymentRecord }> {
    const one = await paid(4000, 0), two = await increase(4000, 5000);
    agree(5000, 4500); await settle(); await deliver();
    const row = [...store.refunds.values()].find((r) => r.bookingPaymentId === two.id)!;
    fake.control.failRefund(row.refundRef!); await deliver(); sent = [];
    return { one, two };
  }
  const backOn = (id: string) => store.payments.get(id)!.amountRefundedMinor;

  it("two charges give money back, and the refund of one failed: the other one's goes back all the same, and once", async () => {
    const { one, two } = await secondFailed();
    agree(4500, 3500);
    const got = await settle(); await deliver();
    assert.deepEqual([got.state === "held" && got.reason, sent, backOn(one.id), backOn(two.id)], ["refund_failed_before", [[key(one, "c3"), 550]], 550, 0], "and no second refund of the charge whose first one failed");
    for (let n = 0; n < 3; n++) { later(); await settle(); await deliver(); }
    assert.deepEqual([sent.length, backOn(one.id), [one, two].map((c) => changes.adjustments.filter((a) => a.paymentId === c.id).map((a) => [a.changeId, a.refundMinor]))], [1, 550, [[["c3", 550]], [["c2", 550], ["c3", 550]]]], "what the failed one still owes stays on record");
  });

  it("the same when the booking is cancelled, whichever of the two is stopped. What a person has to look at is said first", async () => {
    const { one, two } = await secondFailed();
    decline(4500); fake.control.script.failNextOperation("refundPayment", "provider_unreachable");
    const got = await settle();
    assert.equal(got.state === "held" && got.reason, "refund_failed_before", "the first one is asked again by itself, and the second one waits for a person");
    later(); await settle(); await deliver();
    assert.deepEqual([backOn(one.id), backOn(two.id), new Set(sent.map(([k]) => k))], [4400, 0, new Set([`rab-refund:${one.id}:provider_cancelled:full`])]);
    world();
    const p = await paid(4000, 0), extra = await increase(4000, 5000); sent = [];
    decline(5000); fake.control.script.failNextOperation("refundPayment", "provider_unreachable");
    assert.equal((await settle()).state, "waiting"); await deliver();
    assert.deepEqual([backOn(p.id), backOn(extra.id)], [0, 1100], "the provider did not answer for the first one, and the second one went back");
    for (let n = 0; n < 3; n++) { later(); await settle(); await deliver(); }
    assert.deepEqual([await settle(), backOn(p.id), backOn(extra.id)], [NOTHING_WAITS, 4400, 1100]);
  });

  it("the sweep finishes what nobody asked for again. One booking that cannot be read, or that waits for a person, keeps no other one waiting", async () => {
    const p = await paid();
    agree(4000, 3000); fake.control.script.failNextOperation("refundPayment", "provider_unreachable");
    assert.equal((await settle()).state, "waiting");
    // Four others around it: two unreadable, and two whose lower price the Buddy never agreed to.
    for (const [n, id] of ["a-1", "a-2", "z-1", "z-2"].entries()) { store.bookings.set(id, { ...store.bookings.get(BOOKING)!, bookingId: id }); changes.instructions.push({ ...changes.instructions[0]!, changeId: `x${n}`, bookingId: id, ...(n % 2 === 0 ? {} : { initiator: "traveller" as const }) }); }
    const { listInstructions } = changes, seen: string[] = [];
    changes.listInstructions = async (id) => { if (id === "a-1" || id === "z-1") throw new Error("down (injected)"); return listInstructions(id); };
    const sweep = () => settleChangedBookings(deps, async (id, found) => { seen.push(`${id} ${found.reason}`); });
    later();
    assert.equal(await sweep(), 5); await deliver();
    assert.deepEqual([moved(), seen.sort()], [[[1100, 200]], ["a-2 consent_missing", "z-2 consent_missing"]]);
    later(); assert.deepEqual([await sweep(), new Set(sent.map(([k]) => k))], [5, new Set([key(p, "c1")])], "a second sweep sends nothing new");
    changes.failNext("listChangedBookings"); assert.equal(await sweep(), 0);
    const { changes: _, ...without } = deps; deps = without; assert.equal(await sweep(), 0);
  });

  it("the Buddy was already paid for the booking: nothing is sent, and it stays on record for Finance", async () => {
    await paid(); completed();
    await plan();
    const [payout] = [...store.payouts.values()];
    await executePlannedPayouts(deps, [payout!.id]); await deliver();
    agree(4000, 3000, { delivery: "started" });
    const got = await settle();
    assert.deepEqual([got.state === "held" && got.reason, sent, changes.adjustments.map((a) => a.refundMinor)], ["prior_payout_review", [], [1100]]);
  });
});

describe("a change that the traveller declined, or that expired", () => {
  it("gives everything back by itself, the tip too, once, and the reason is on record", async () => {
    for (const cause of ["material_change_declined", "reconfirmation_expired"] as const) {
      world();
      const p = await paid();
      const i = decline(4000, { cause }); changes.instructions.push({ ...i });
      await Promise.all([settle(), settle()]); await deliver();
      assert.deepEqual(await settle(), NOTHING_WAITS);
      assert.deepEqual([new Set(sent.map(([k]) => k)), moved(), first().state, books()], [new Set([`rab-refund:${p.id}:provider_cancelled:full`]), [[4900, 800]], "refunded", { revenue: 0, tax: 0, buddy: 0, clearing: 0 }]);
      assert.deepEqual(changes.adjustments.map((a) => [a.reason, a.request, a.serviceMinor, a.taxMinor, a.tipMinor]), [[cause, `rab-refund:${p.id}:provider_cancelled:full`, 4000, 400, 500]]);
    }
  });

  it("after a lower price the rest goes back, and nothing twice", async () => {
    await paid();
    agree(4000, 3000); await settle(); await deliver();
    decline(3000, { initiator: "platform" }); await settle(); await deliver();
    assert.deepEqual([await settle(), moved(), books()], [NOTHING_WAITS, [[4900, 800]], { revenue: 0, tax: 0, buddy: 0, clearing: 0 }]);
    assert.deepEqual([changes.adjustments.reduce((n, a) => n + a.refundMinor, 0), changes.adjustments[1]!.reason, sent.length], [4900, "material_change_declined", 2]);
  });

  it("the refund of a lower price was made after all, and Ana had the bank transfer as well. Then the change is declined: only what Ana has not got yet goes back, and after that nothing is open", async () => {
    for (const twiceMinor of [1100, 400, 0]) {
      world(); await paid(4000, 0);
      agree(4000, 3000); await settle(); await deliver();
      const back = [...store.refunds.values()][0]!;
      // It had failed, was made after all, and Finance has settled that: the entry is over, and this much is on record as had twice.
      if (twiceMinor) transfers.push({ paymentId: back.bookingPaymentId, refundId: back.id, amountMinor: twiceMinor, twice: true });
      decline(3000);
      assert.deepEqual(await money(), [4400, 1100, 0, 3300 - twiceMinor, 0], "and that much is owed, before it is sent");
      await settle(); await deliver();
      const rest = [...store.refunds.values()].at(-1)!;
      assert.deepEqual([await settle(), rest.id === back.id, rest.amountMinor, await money()], [NOTHING_WAITS, false, 3300 - twiceMinor, [4400, 4400 - twiceMinor, 0, 0, 0]], `${twiceMinor}`);
    }
  });

  it("the sweep of cancelled bookings, or the traveller, asks at the same moment: one refund, whoever is said to have cancelled", async () => {
    for (const status of ["cancelled_by_buddy", "cancelled", "cancelled_by_traveler"] as const) for (let gap = 0; gap < 40; gap += 4) {
      world();
      const at = (await paid()).createdAt;
      deps = { ...deps, ledger: { ...ledger, firstCapture: async () => ({ ok: true, value: { bookedAt: at, takenAt: at } }) } }; // paid before it was cancelled
      decline(4000); booking({ status, cancelledAt: now.toISOString() });
      // The sweep gives back by itself what the Buddy's cancellation owes. After any other one the traveller asks.
      const other = async () => {
        if (status !== "cancelled_by_traveler") await stopCancelledBooking(deps, BOOKING);
        if (status !== "cancelled_by_buddy") await requestBookingRefund(deps, { bookingId: BOOKING, trigger: "cancelled_before_service", actorIsAdmin: false, actorUserId: TRAVELER });
      };
      const wait = async () => { for (let n = 0; n < gap; n++) await Promise.resolve(); await other(); };
      await Promise.all([settle(), wait()]);
      for (let n = 0; n < 3; n++) { later(); await deliver(); await settle(); await other(); }
      assert.deepEqual([moved(), await settle(), new Set(sent.map(([k]) => k)).size, books()], [[[4900, 800]], NOTHING_WAITS, 1, { revenue: 0, tax: 0, buddy: 0, clearing: 0 }], `${status}, gap ${gap}`);
    }
  });

  it("a change that Finance holds never stops the refund that is owed anyway because the Buddy cancelled", async () => {
    await paid();
    decline(4000, { delivery: "unknown" }); booking({ status: "cancelled_by_buddy", cancelledAt: now.toISOString() });
    const got = await settle();
    assert.deepEqual([got.state === "held" && got.reason, sent], ["delivery_unknown", []]);
    await stopCancelledBooking(deps, BOOKING); await deliver();
    assert.deepEqual([moved(), books().buddy], [[[4900, 800]], 0]);
  });

  it("the service had begun: nothing goes back by itself until Finance decided what was delivered. Then the traveller gets everything, and Portava owes the Buddy that part", async () => {
    await paid();
    const i = decline(4000, { delivery: "started" }), waits = await settle();
    assert.deepEqual([waits.state === "held" && waits.reason, sent, changes.adjustments], ["delivery_review_required", [], []]);
    const decision: DeliveryDecision = { changeId: i.changeId, deliveredServiceMinor: 1000, basis: "verified_time", reference: "case-7", conductReview: false };
    changes.deliveries.push(decision);
    await Promise.all([settle(), settle()]); await deliver();
    const done = await settle();
    assert.ok(done.state === "settled" && done.compensation);
    assert.deepEqual([done.compensation.payMinor, done.compensation.undeliveredServiceMinor, changes.compensations.length, moved()], [900, 3000, 1, [[4900, 800]]]);
    // It is owed and not paid: Portava's own money for it has not reached the Buddy's balance, so no payout has it either.
    completed();
    assert.deepEqual([await plan(), books().buddy], [{ planned: [], waits: [] }, 0]);
    changes.deliveries[0] = { ...decision, deliveredServiceMinor: 2000 };
    const other = await settle();
    assert.equal(other.state === "held" && other.reason, "recorded_differs", "a decision that was carried out is not changed by a second one");
  });
});

describe("a further charge that the traveller agreed to", () => {
  it("is paid out with the booking. Without its link it is a second payment like any other, and nobody is paid", async () => {
    await paid(4000, 0);
    await increase(4000, 4500);
    completed();
    const link = changes.links.pop()!;
    assert.deepEqual(await plan(), { planned: [], waits: ["booking_paid_twice", "booking_paid_twice"] });
    changes.links.push(link);
    assert.deepEqual(await money(), [4950, 0, 0, 0, 0], "the increase is paid, nothing is left to charge");
    assert.deepEqual([await plan(), books()], [{ planned: [4050], waits: [] }, { revenue: 450, tax: 450, buddy: 4050, clearing: 4950 }]);
  });

  it("a later reduction takes from it first, a cancellation gives both back", async () => {
    const p = await paid(4000, 0), extra = await increase(4000, 4500);
    agree(4500, 3800); await settle(); await deliver();
    assert.deepEqual([await settle(), sent, books()], [NOTHING_WAITS, [[key(p, "c2"), 220], [key(extra, "c2"), 550]], { revenue: 380, tax: 380, buddy: 3420, clearing: 4180 }]);
    decline(3800); await settle(); await deliver();
    assert.deepEqual([await settle(), moved(), books().buddy], [NOTHING_WAITS, [[4400, 800], [550, 100]], 0]);
  });

  it("a second charge for the same increase stays one too many", async () => {
    await paid(4000, 0);
    const extra = await increase(4000, 4500);
    store.payments.set("again", { ...extra, id: "again", idempotencyKey: "again", intentRef: "pi_again", attemptNo: 9 });
    changes.links.push({ paymentId: "again", changeId: "c1" });
    completed();
    assert.deepEqual((await plan()).planned, []);
  });
});

describe("a charge that a later change made pointless", () => {
  const support = (paymentId: string) => {
    const p = store.payments.get(paymentId)!;
    return requestBookingRefund(deps, { bookingId: BOOKING, paymentId, trigger: "support_decision", amountMinor: p.amountCapturedMinor - p.amountRefundedMinor, requestKey: "one-too-many", actorIsAdmin: true, actorUserId: "admin-1" });
  };

  it("it goes through while the price is lowered: what is too much goes back once, whoever asks and however often, and the Buddy is paid for the last price", async () => {
    await paid(4000, 0);
    const up = agree(4000, 5000), extra = await further(up.changeId, 1000, { meanwhile: () => agree(5000, 4500) });
    assert.deepEqual(await money(), [5500, 0, 0, 550, 0]);
    completed();
    assert.deepEqual(await plan(), { planned: [3600], waits: ["change_not_settled"] }, "the first charge has nothing to give back, and this one waits");
    await Promise.all([settle(), settle(), settle()]); await deliver(); await settle();
    assert.deepEqual([await settle(), new Set(sent.map(([k]) => k)), await money()], [NOTHING_WAITS, new Set([key(extra, "c2")]), [5500, 550, 0, 0, 0]]);
    assert.deepEqual([await plan(), books()], [{ planned: [450], waits: [] }, { revenue: 450, tax: 450, buddy: 4050, clearing: 4950 }]);
  });

  it("it goes through while the price is raised again: only the rest is still outstanding", async () => {
    await paid(4000, 0);
    const up = agree(4000, 5000);
    await further(up.changeId, 1000, { meanwhile: () => agree(5000, 5500) });
    assert.deepEqual([await money(), await settle(), sent], [[5500, 0, 0, 0, 500], NOTHING_WAITS, []]);
    await further("c2", 500);
    completed();
    assert.deepEqual([await money(), (await plan()).planned], [[6050, 0, 0, 0, 0], [4950]]);
  });

  it("another one was made instead of it, and both went through: nothing moves by itself. Once either is back and Finance decided it, the booking adds up", async () => {
    for (const which of ["old", "new"] as const) {
      world();
      await paid(4000, 0);
      const up = agree(4000, 5000), old = await further(up.changeId, 1000, { meanwhile: () => agree(5000, 4500) });
      if (which === "old") { await settle(); await deliver(); } // its too much is back already when the other one arrives
      const fresh = await further("c2", 500);
      completed();
      const got = await settle(), calls = sent.length;
      assert.deepEqual([got.state === "held" && got.reason, (await plan()).planned, calls], ["unexplained_charge", [], which === "old" ? 1 : 0]);
      const one = (which === "old" ? old : fresh).id, before = deps;
      const decided = (paymentId: string) => { deps = { ...before, duplicates: { forBooking: async (id) => ({ ok: true, value: id === BOOKING ? [{ id: "decision-1", paymentId, outcome: "returned", replacesId: null, lost: [], stays: [...store.payments.keys()].filter((o) => o !== paymentId) }] : [] }) } }; };
      decided(one);
      assert.deepEqual([(await settle()).state, (await plan()).planned], ["held", []], "decided too early: its money is still here");
      deps = before;
      assert.equal((await support(one)).httpStatus, 202); await deliver();
      assert.deepEqual([(await settle()).state, (await plan()).planned], ["held", []], "its money is back, and nobody decided that it counts for nothing");
      decided(one);
      await settle(); await deliver();
      assert.deepEqual([await settle(), await money()], [NOTHING_WAITS, which === "old" ? [4950, 0, 0, 0, 0] : [5500, 550, 0, 0, 0]], `${which}: the one that counts for nothing is in no amount`);
      deps = { ...before, duplicates: { forBooking: async () => ({ ok: false, detail: "scripted" }) } };
      assert.deepEqual([await readChanges(deps, BOOKING), (await plan()).planned], ["unreadable", []], "Finance's decisions cannot be read");
      decided(one);
      assert.deepEqual([await plan(), books()], [{ planned: [4050], waits: [] }, { revenue: 450, tax: 450, buddy: 4050, clearing: 4950 }], which);
    }
  });
});

describe("a change is declined after Finance settled a second payment of the booking", () => {
  const lose = (id: string, amountMinor: number) => {
    store.payments.set(id, { ...store.payments.get(id)!, state: "reversed" });
    store.disputeEvidence.set(id, { dp_late: { accepted: { state: "lost", amountMinor, currency: "USD", updatedAt: now.toISOString() }, reconcile: null } });
  };
  /** `by`: the payment that takes its place. Without one it was one too many. The decision names the lost disputes as they stand now. */
  const settledByFinance = (paymentId: string, by?: string) => {
    const lost = Object.entries(store.disputeEvidence.get(paymentId) ?? {}).flatMap(([disputeRef, { accepted }]) => (accepted?.state === "lost" ? [{ disputeRef, amountMinor: accepted.amountMinor, updatedAt: accepted.updatedAt }] : []));
    const decision = by ? { id: "decision-1", paymentId: by, outcome: "replacement" as const, replacesId: paymentId, lost, stays: [by] } : { id: "decision-1", paymentId, outcome: "returned" as const, replacesId: null, lost, stays: [...store.payments.keys()].filter((o) => o !== paymentId) };
    decisions.push(decision);
    deps = { ...deps, duplicates: { forBooking: async (id) => ({ ok: true, value: id === BOOKING ? decisions : [] }) } };
  };
  let decisions: DuplicateDecision[] = [];
  beforeEach(() => { decisions = []; });

  it("a dispute about a part of it was lost: the rest of its money is still here, so the decision does not settle it", async () => {
    await paid(4000, 0);
    const again = await further("none", 4000, { linked: false });
    lose(again.id, 1100); settledByFinance(again.id);
    decline(4000);
    const got = await settle();
    assert.deepEqual([got.state === "held" && got.reason, changes.adjustments], ["duplicate_reopened", []]);
    store.failNext("readDisputeEvidence");
    assert.equal(await readChanges(deps, BOOKING), "unreadable");
  });

  it("the refund of the second payment fails after that decision, and Finance pays it back another way: then nothing more goes back on it, and the first one does not wait", async () => {
    const p = await paid(4000, 0), again = await further("none", 4000, { linked: false }), back = await goodwill(again, 4400, "one-too-many");
    settledByFinance(again.id);
    await bounce(back);
    decline(4000); sent = [];
    assert.deepEqual([await why(), await chargeWaits(), sent], ["duplicate_reopened", "duplicate_reopened", []], "its money is here again");
    store.refunds.set(back.id, { ...store.refunds.get(back.id)!, notRepeatedBy: "decision-2", givenUpMinor: 4400, paidOutsideMinor: 4400, givenUpByHandMinor: 0 });
    await settle(); await deliver();
    assert.deepEqual([await settle(), sent, changes.adjustments.map((a) => a.paymentId)], [NOTHING_WAITS, [[`rab-refund:${p.id}:provider_cancelled:full`, "full"]], [p.id]]);
    // Where the booking goes on at another price, Finance has to say which payment counts.
    changes.instructions.splice(0); changes.adjustments.splice(0);
    agree(4000, 3000);
    assert.equal(await why(), "duplicate_reopened");
  });

  for (const [how, gone] of [
    ["a refund by support", async (id: string) => { assert.equal((await requestBookingRefund(deps, { bookingId: BOOKING, paymentId: id, trigger: "support_decision", amountMinor: 4400, requestKey: "one-too-many", actorIsAdmin: true, actorUserId: "admin-1" })).httpStatus, 202); await deliver(); }],
    ["a lost dispute", async (id: string) => { lose(id, 4400); }],
  ] as const) {
    it(`its money went back by ${how}: only the payment that counts goes back now, and only that is on record`, async () => {
      const p = await paid(4000, 0), again = await further("none", 4000, { linked: false });
      await gone(again.id);
      settledByFinance(again.id);
      decline(4000); sent = [];
      await settle(); await deliver();
      assert.deepEqual([await settle(), sent, changes.adjustments.map((a) => [a.paymentId, a.refundMinor])], [NOTHING_WAITS, [[`rab-refund:${p.id}:provider_cancelled:full`, "full"]], [[p.id, 4400]]]);
    });
  }

  /** The booking's payment was lost in a dispute, the traveller paid again, and Finance approved the second payment in its place. */
  async function replaced(): Promise<{ readonly lost: string; readonly second: BookingPaymentRecord }> {
    const p = await paid(4000, 0), second = await further("none", 4000, { linked: false });
    lose(p.id, 4400); settledByFinance(p.id, second.id);
    return { lost: p.id, second };
  }
  /** Finance recorded that the dispute was won in the end: the money of the first payment is here again. */
  const won = (id: string) => {
    store.disputeEvidence.set(id, { dp_late: { accepted: { state: "won", amountMinor: 4400, currency: "USD", updatedAt: now.toISOString() }, reconcile: null } });
    store.payments.set(id, { ...store.payments.get(id)!, state: "succeeded" });
  };

  it("a payment lost in a dispute was replaced: the booking has the money of one payment, a lower price goes back from the second one, and the rest of it once", async () => {
    const { lost, second } = await replaced(); sent = [];
    agree(4000, 3000);
    assert.deepEqual(await money(), [4400, 0, 0, 1100, 0], "the lost payment is not counted as money that is here");
    const view = await readChanges(deps, BOOKING), told = view && view !== "unreadable" ? await bookingMoney(deps, view) : null;
    assert.deepEqual(told?.ok && [...told.value.counted].sort(), [lost, second.id].sort(), "and it is named among the payments that were looked at");
    await settle(); await deliver(); await settle();
    decline(3000);
    assert.deepEqual(await money(), [4400, 1100, 0, 3300, 0]);
    await settle(); await deliver();
    assert.deepEqual([await settle(), await settle(), await money()], [NOTHING_WAITS, NOTHING_WAITS, [4400, 4400, 0, 0, 0]]);
    assert.deepEqual([sent.map(([k]) => k), [...store.refunds.values()].filter((r) => r.bookingPaymentId === lost)], [[key(second, "c1"), `rab-refund:${second.id}:provider_cancelled:full`], []]);
  });

  for (const [what, change] of [["the change is declined", () => decline(4000)], ["a lower price is agreed", () => agree(4000, 3000)], ["a higher price is agreed", () => agree(4000, 5000)]] as const) {
    it(`the dispute turned after Finance approved the replacement, and ${what}: nothing is sent, recorded or asked for before Finance decided again`, async () => {
      const { lost } = await replaced();
      won(lost); change(); sent = [];
      const got = await settle(), view = await readChanges(deps, BOOKING);
      assert.ok(view && view !== "unreadable");
      const m = await bookingMoney(deps, view);
      assert.deepEqual([got.state === "held" && got.reason, !m.ok && m.reason, sent, changes.adjustments, store.refunds.size], ["duplicate_reopened", "duplicate_reopened", [], [], 0]);
    });
  }

  it("the dispute turned after the second payment had gone back: the first one is not refunded by itself, and nothing is sent twice", async () => {
    const { lost, second } = await replaced(); sent = [];
    decline(4000);
    await settle(); await deliver();
    assert.deepEqual(await settle(), NOTHING_WAITS);
    won(lost);
    const got = await settle();
    assert.deepEqual([got.state === "held" && got.reason, sent.map(([k]) => k), changes.adjustments.map((a) => a.paymentId)], ["duplicate_reopened", [`rab-refund:${second.id}:provider_cancelled:full`], [second.id]]);
  });

  it("the dispute turned, the second payment was given back, and Finance decided that it was one too many: the first one counts again, for a lower price and for the Buddy", async () => {
    const { lost, second } = await replaced();
    won(lost);
    await goodwill(second, 4400);
    agree(4000, 3000); sent = [];
    assert.equal(await why(), "duplicate_reopened", "Finance has not decided about it yet");
    settledByFinance(second.id);
    await settle(); await deliver();
    assert.deepEqual([await settle(), sent, await money()], [NOTHING_WAITS, [[key(store.payments.get(lost)!, "c1"), 1100]], [4400, 1100, 0, 0, 0]]);
    completed();
    assert.deepEqual(await plan(), { planned: [2700], waits: [] }, "nothing is left of the second one");
    // Its refund fails at the bank after all: that decision does not stand any more, and nobody knows which of the two counts.
    await bounce([...store.refunds.values()].find((x) => x.bookingPaymentId === second.id)!);
    assert.deepEqual([await why(), (await plan()).planned], ["duplicate_reopened", []]);
  });
});

describe("where the money stands: taken, given back, on its way back, still to go back, and still to be charged", () => {
  it("40 to 30 to 35: 11 goes back, and only once it has is 5 charged. Neither is set off against the other", async () => {
    await paid();
    agree(4000, 3000);
    assert.deepEqual([await money(), await chargeWaits()], [[4900, 0, 0, 1100, 0], null], "agreed: nothing is to be charged");
    agree(3000, 3500);
    assert.deepEqual([await money(), await chargeWaits()], [[4900, 0, 0, 1100, 500], "refund_not_settled"], "the higher price agreed, and nothing sent yet");
    await settle();
    assert.deepEqual([await money(), await chargeWaits()], [[4900, 0, 1100, 0, 500], "refund_not_settled"], "sent");
    await deliver();
    assert.deepEqual([await money(), await chargeWaits(), sent.length], [[4900, 1100, 0, 0, 500], null, 1]);
    fake.control.failRefund([...store.refunds.values()][0]!.refundRef!); await deliver();
    assert.deepEqual([await money(), await chargeWaits()], [[4900, 0, 0, 1100, 500], "refund_not_settled"], "it failed at the bank after all");
  });

  it("Stripe counts a refund as refunded from the moment it is made: until it has succeeded, the money is on its way and nothing is charged", async () => {
    await paid();
    agree(4000, 3000); agree(3000, 3500);
    const { provider } = deps;
    deps = { ...deps, provider: { ...provider, refundPayment: async (r) => { const got = await provider.refundPayment(r); return got.status === "ok" ? { ...got, value: { ...got.value, state: "pending" as const } } : got; } } };
    await settle();
    const [p] = [...store.payments.values()];
    store.payments.set(p!.id, { ...p!, amountRefundedMinor: 1100 });
    assert.deepEqual([await money(), await chargeWaits()], [[4900, 0, 1100, 0, 500], "refund_not_settled"]);
    const [r] = [...store.refunds.values()];
    store.refunds.set(r!.id, { ...r!, state: "succeeded" });
    assert.deepEqual([await money(), await chargeWaits()], [[4900, 1100, 0, 0, 500], null]);
  });

  it("a price that was agreed before the booking was paid is what it was paid at: nothing goes back, nothing is outstanding, and the next change counts from it", async () => {
    for (const to of [3000, 5000]) {
      world();
      const p = await paid(to, 0);
      agree(4000, to, { decidedAt: new Date(Date.parse(p.createdAt) - 60_000).toISOString() });
      assert.deepEqual([await money(), await chargeWaits(), await settle(), sent], [[to + to / 10, 0, 0, 0, 0], null, NOTHING_WAITS, []], `agreed at ${to}`);
      agree(to, 2500); await settle(); await deliver();
      assert.deepEqual([await money(), sent.length], [[to + to / 10, (to - 2500) + (to - 2500) / 10, 0, 0, 0], 1]);
    }
  });

  it("an attempt that may still go through is told with what is outstanding, so that nobody asks for it twice", async () => {
    const p = await paid(), told = async () => { const v = await readChanges(deps, BOOKING); assert.ok(v && v !== "unreadable"); const m = await bookingMoney(deps, v); return m.ok && [m.value.outstanding, m.value.paymentOpen, m.value.chargeWaits]; };
    agree(4000, 5000);
    const outstanding = { changeId: "c1", paidServiceMinor: 4000, agreedServiceMinor: 5000, serviceMinor: 1000 };
    assert.deepEqual(await told(), [outstanding, false, null]);
    store.payments.set("attempt", { ...p, id: "attempt", attemptNo: 2, idempotencyKey: "attempt", intentRef: "pi_attempt", state: "processing", amountCapturedMinor: 0 });
    assert.deepEqual(await told(), [outstanding, true, "payment_open"]);
    store.payments.set("attempt", { ...store.payments.get("attempt")!, state: "canceled" });
    assert.deepEqual(await told(), [outstanding, false, null]);
  });

  it("a refund that failed at the bank is still to go back. After a cancellation all of the rest is, and nothing is charged any more", async () => {
    await paid();
    agree(4000, 3000); await settle(); await deliver();
    fake.control.failRefund([...store.refunds.values()][0]!.refundRef!); await deliver();
    assert.deepEqual(await money(), [4900, 0, 0, 1100, 0]);
    agree(3000, 3500); decline(3000);
    assert.deepEqual(await money(), [4900, 0, 0, 4900, 0]);
    await requestBookingRefund(deps, { bookingId: BOOKING, trigger: "provider_cancelled", actorIsAdmin: true, actorUserId: "admin-1" });
    assert.deepEqual(await money(), [4900, 0, 4900, 0, 0]);
    await deliver();
    assert.deepEqual(await money(), [4900, 4900, 0, 0, 0]);
  });
});

describe("money that went back for something else", () => {
  it("a refund of support that failed at the bank is owed like any other: nothing more is charged before it has arrived", async () => {
    const p = await paid(4000, 0), five = await goodwill(p, 500);
    agree(4000, 5000);
    assert.deepEqual([await money(), await chargeWaits()], [[4400, 500, 0, 0, 1000], null]);
    await bounce(five);
    assert.deepEqual([await money(), await chargeWaits()], [[4400, 0, 0, 500, 1000], "refund_not_settled"]);
    // The provider still counts it, so nobody can tell whether the traveller has it.
    store.payments.set(p.id, { ...store.payments.get(p.id)!, amountRefundedMinor: 500 });
    assert.deepEqual([await money(), await chargeWaits()], [[4400, 0, 500, 0, 1000], "refund_not_settled"]);
    store.payments.set(p.id, { ...store.payments.get(p.id)!, amountRefundedMinor: 0 });
    close(five, 500);
    assert.deepEqual([await money(), await chargeWaits()], [[4400, 0, 500, 0, 1000], "refund_not_settled"], "Finance closed it, and entered a bank transfer");
    confirm(five, 300, 300);
    assert.deepEqual([await money(), await chargeWaits()], [[4400, 300, 200, 0, 1000], "refund_not_settled"], "a part of it is confirmed");
    confirm(five, 200, 500);
    assert.deepEqual([await money(), await chargeWaits()], [[4400, 500, 0, 0, 1000], null], "and all of it");
  });

  it("the refund of a lower price failed, and Finance closed it: nothing is sent for it again. A higher price can be charged, and the Buddy paid, once the transfer that Ana got instead is confirmed. Where she got nothing the Buddy waits", async () => {
    for (const outside of [1100, 0]) {
      world(); await paid(4000, 0);
      agree(4000, 3000); await settle(); await deliver();
      const back = [...store.refunds.values()][0]!;
      await bounce(back);
      agree(3000, 3500);
      assert.deepEqual([await why(), await chargeWaits()], ["refund_failed_before", "refund_not_settled"]);
      close(back, outside); sent = [];
      assert.deepEqual([await settle(), await money(), await chargeWaits(), sent], [NOTHING_WAITS, [4400, 0, outside, 0, 500], outside ? "refund_not_settled" : null, []], `${outside} paid outside`);
      completed();
      assert.deepEqual(await plan(), { planned: [], waits: [outside ? "transfer_not_confirmed" : "change_money_kept"] });
      if (!outside) continue;
      confirm(back, 1000, 1000);
      assert.deepEqual([await money(), await chargeWaits(), await plan()], [[4400, 1000, 100, 0, 500], "refund_not_settled", { planned: [], waits: ["transfer_not_confirmed"] }], "1.00 of it is not confirmed");
      confirm(back, 100, 1100);
      assert.deepEqual([await settle(), await money(), await chargeWaits(), sent, await plan()], [NOTHING_WAITS, [4400, 1100, 0, 0, 500], null, [], { planned: [2700], waits: [] }]);
    }
  });

  it("Finance closed the refund of a lower price as paid by transfer, and the provider made it after all: it counts once. A higher price can be charged, the Buddy is paid, and what else failed is still owed", async () => {
    for (const outside of [1100, 400, 0]) for (const another of [false, true]) {
      world(); await paid(4000, 0);
      agree(4000, 3000); await settle(); await deliver();
      const back = [...store.refunds.values()][0]!;
      await bounce(back); close(back, outside);
      if (another) await bounce(await goodwill(first(), 1100));
      agree(3000, 3500);
      madeAfterAll(back); sent = [];
      completed();
      if (another) { assert.deepEqual([(await money()).slice(0, 4), await chargeWaits(), await plan()], [[4400, 1100, 0, 1100], "refund_not_settled", { planned: [], waits: ["refund_failed"] }], "the entry of the one that was made says nothing about this one"); continue; }
      assert.deepEqual([await settle(), await money(), await chargeWaits(), sent], [NOTHING_WAITS, [4400, 1100, 0, 0, 500], null, []], `${outside} paid outside`);
      assert.deepEqual(await plan(), { planned: [2700], waits: [] }, `${outside}`);
    }
  });

  it("Finance closed the refund of a lower price, and support refunded the same amount for something else: the Buddy waits all the same. What is returned by hand after that makes up for it", async () => {
    for (const outside of [1100, 0]) {
      world(); await paid(4000, 0);
      agree(4000, 3000); await settle(); await deliver();
      const back = [...store.refunds.values()][0]!;
      await bounce(back); close(back, outside);
      await goodwill(first(), 1100);
      completed();
      assert.deepEqual(await plan(), { planned: [], waits: [outside ? "transfer_not_confirmed" : "change_money_kept"] }, `${outside} paid outside`);
      if (!outside) continue;
      confirm([...store.refunds.values()].at(-1)!, 1100, 1100);
      assert.deepEqual(await plan(), { planned: [], waits: ["transfer_not_confirmed"] }, "a transfer for the other refund is not one for the lower price");
      transfers = []; confirm(back, 1100, 900); // Portava's 2.00 went back with the failed one, and the other refund had them
      assert.deepEqual(await plan(), { planned: [1800], waits: [] }, "both are gone");
    }
    assert.equal((await fake.refundPayment({ idempotencyKey: "by-hand", intent: intentHandle(first() as never), amountMinor: 1100, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false })).status, "ok");
    await deliver();
    assert.deepEqual(await plan(), { planned: [1800], waits: [] });
  });

  it("Finance closed the refund of a lower price, and support made another one in its place: the Buddy is paid for that price once Finance has said so, and only while that money is gone and enough", async () => {
    await paid(4000, 0);
    const said = (changeId: string, covers: boolean) => changes.covers.push({ id: `said-${changes.covers.length + 1}`, changeId, paymentId: first().id, covers }), KEPT = { planned: [], waits: ["change_money_kept"] };
    for (const [from, to] of [[4000, 3000], [3000, 2500]] as const) {
      agree(from, to); await settle(); await deliver();
      const back = [...store.refunds.values()].at(-1)!;
      await bounce(back); close(back, 0);
    }
    const instead = await goodwill(first(), 1100);
    completed();
    assert.deepEqual(await plan(), KEPT, "nobody has said what it was for");
    said("c1", true);
    assert.deepEqual(await plan(), KEPT, "the second change is not paid yet");
    said("c2", true);
    assert.deepEqual([await plan(), await settle()], [KEPT, NOTHING_WAITS], "11.00 do not pay for 16.50");
    said("c2", false);
    const second = await goodwill(first(), 550);
    assert.deepEqual(await plan(), KEPT, "that one was for something else");
    said("c2", true); sent = [];
    const { planned, waits } = await plan();
    assert.deepEqual([planned.length, waits, await money(), sent], [1, [], [4400, 1650, 0, 0, 0], []]);
    assert.ok(planned[0]! >= 2250 && planned[0]! <= 2250 + 300, `22.50 and at most the fee that went back with the two refunds that failed: ${planned[0]}`);
    store.payouts.clear();
    for (const p of store.payments.values()) store.payments.set(p.id, { ...p, payoutId: null });
    said("c1", false);
    assert.deepEqual(await plan(), KEPT, "the last word counts");
    said("c1", true);
    await bounce(second);
    assert.equal((await plan()).planned.length, 0);
    assert.equal(instead.amountMinor, 1100);
  });

  it("a part was lost in a dispute after the lower price had been recorded, before its refund was asked for or after Finance had closed it: Finance can still say that it was for that", async () => {
    for (const refund of ["not asked for", "closed"] as const) {
      world(); const p = await paid(4000, 0);
      agree(4000, 3000);
      if (refund === "closed") { await settle(); await deliver(); const back = [...store.refunds.values()][0]!; await bounce(back); close(back, 0); }
      else { store.failNext("insertRefund"); assert.equal((await settle()).state, "waiting"); }
      assert.deepEqual([changes.adjustments.map((a) => a.coveredBy), store.refunds.size], [[null], refund === "closed" ? 1 : 0]);
      const d = fake.control.openDispute(p.intentRef!, "fraudulent", 1100); await deliver();
      fake.control.resolveDispute(d.disputeRef, "lost"); await deliver();
      completed(); sent = [];
      const held = refund === "closed" ? ["settled", ["change_money_kept"]] : ["other_refund_on_charge", ["change_not_settled"]];
      assert.deepEqual([await why(), (await plan()).waits, sent], [...held, []], refund);
      changes.covers.push({ id: "said-1", changeId: "c1", paymentId: p.id, covers: false });
      assert.deepEqual([await why(), (await plan()).waits, sent], [refund === "closed" ? "settled" : "charge_disputed", held[1], []], `${refund}: it was for something else`);
      changes.covers.push({ id: "said-2", changeId: "c1", paymentId: p.id, covers: true });
      assert.deepEqual([await settle(), await money(), sent, changes.adjustments.length], [NOTHING_WAITS, [4400, 1100, 0, 0, 0], [], 1], refund);
      assert.deepEqual(await plan(), { planned: [2700], waits: [] }, refund);
    }
  });

  it("one loss is said to be for two lower prices that were both on record: it has to be enough for both", async () => {
    const p = await paid(4000, 0);
    for (const [from, to] of [[4000, 3000], [3000, 2500]] as const) { agree(from, to); store.failNext("insertRefund"); await settle(); }
    assert.deepEqual([changes.adjustments.map((a) => [a.refundMinor, a.coveredBy]), store.refunds.size], [[[1100, null], [550, null]], 0]);
    const d = fake.control.openDispute(p.intentRef!, "fraudulent", 1100); await deliver();
    fake.control.resolveDispute(d.disputeRef, "lost"); await deliver();
    completed(); sent = [];
    for (const changeId of ["c1", "c2"]) changes.covers.push({ id: `said-${changeId}`, changeId, paymentId: p.id, covers: true });
    assert.deepEqual([await why(), (await plan()).waits, sent], ["other_refund_on_charge", ["change_not_settled"], []]);
    changes.covers.push({ id: "said-again", changeId: "c2", paymentId: p.id, covers: false });
    assert.deepEqual([await why(), await money(), sent], ["charge_disputed", [4400, 1100, 0, 550, 0], []], "the second one is owed");
  });

  it("two refunds of lower prices failed and were closed, and one of them was returned by hand: that money makes up for the one that Finance names, and the other one keeps the Buddy's money back", async () => {
    for (const older of [true, false]) {
      world(); const p = await paid(4000, 0);
      if (older) { await goodwill(p, 550); later(10 * 60_000); }
      agree(4000, 3000); agree(3000, 2500); await settle(); await deliver();
      const own = [...store.refunds.values()].filter((r) => r.reason === "price_reduced");
      assert.deepEqual(own.map((r) => r.amountMinor), [1100, 550]);
      for (const r of own) { await bounce(r); close(r, 0); }
      assert.equal((await fake.refundPayment({ idempotencyKey: "by-hand", intent: intentHandle(first() as never), amountMinor: 1100, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false })).status, "ok");
      await deliver(); completed();
      changes.covers.push({ id: "said-1", changeId: "c1", paymentId: p.id, covers: true });
      assert.deepEqual(await plan(), { planned: [], waits: ["change_money_kept"] }, older ? "what support returned before that was for something else" : "5.50 are missing");
      // The older refund was for something else, whatever Finance says about the second price. Its 5.50 have to go back as well.
      changes.covers.push({ id: "said-2", changeId: "c2", paymentId: p.id, covers: true });
      assert.deepEqual(await plan(), { planned: [], waits: ["change_money_kept"] });
      await byHand(550);
      assert.equal((await plan()).planned.length, 1);
    }
  });

  it("two lower prices agreed an hour apart, and both named by Finance: each of them needs money that went back since it was agreed, and no more than that", async () => {
    for (const [early, late] of [[1100, 550], [1650, 0]] as const) {
      world(); const p = await paid(4000, 0);
      agree(4000, 3000); await goodwill(p, early);
      changes.covers.push({ id: "said-1", changeId: "c1", paymentId: p.id, covers: true });
      assert.equal((await settle()).state, "settled");
      later(60 * 60_000); agree(3000, 2500);
      if (late) await goodwill(first(), late);
      changes.covers.push({ id: "said-2", changeId: "c2", paymentId: p.id, covers: true });
      await settle(); completed();
      if (!late) {
        assert.deepEqual([await why(), await plan()], ["other_refund_on_charge", { planned: [], waits: ["change_not_settled"] }], "the 5.50 too many were returned before the second price was agreed");
        await byHand(550);
        assert.equal(await why(), "settled");
      }
      assert.equal((await plan()).planned.length, 1);
    }
  });

  it("the clocks of two servers can differ by some minutes: a refund from one minute before the change can be for it, one from ten minutes before cannot", async () => {
    for (const minutes of [1, 10]) {
      world(); const p = await paid(4000, 0);
      await goodwill(p, 1100); later((minutes - 1) * 60_000); agree(4000, 3000); // a minute passes there
      changes.covers.push({ id: "said-1", changeId: "c1", paymentId: p.id, covers: true });
      await settle(); completed();
      assert.deepEqual([(await plan()).planned.length, (await plan()).waits], minutes === 1 ? [1, []] : [0, ["change_not_settled"]]);
    }
  });

  it("the refund that Finance had named fails at the bank as well: an older refund of support does not stand in for it, with and without a refund of the change's own", async () => {
    for (const ownFailed of [true, false]) {
      world(); const p = await paid(4000, 0);
      await goodwill(p, 1100); later(10 * 60_000);
      agree(4000, 3000);
      if (ownFailed) { await settle(); await deliver(); const own = [...store.refunds.values()].find((r) => r.reason === "price_reduced")!; await bounce(own); close(own, 0); }
      const hand = await byHand(1100);
      changes.covers.push({ id: "said-1", changeId: "c1", paymentId: p.id, covers: true });
      await settle(); completed();
      assert.equal(first().amountRefundedMinor, 2200);
      fake.control.failRefund(hand); await deliver();
      assert.equal(first().amountRefundedMinor, 1100);
      assert.deepEqual(await plan(), { planned: [], waits: [ownFailed ? "change_money_kept" : "change_not_settled"] }, "11.00 are missing, and the older 11.00 were for something else");
      await byHand(1100, "by-hand-again");
      assert.equal((await plan()).planned.length, 1);
    }
  });

  it("the change's own refund was recorded as refused, and Finance named support's 11.00 for it. Then Stripe reports that the own refund went out after all, and support's fails: the change is paid by its own refund, and the Buddy by the lower price", async () => {
    for (const ownFails of [false, true]) {
      world(); const p = await paid(4000, 0);
      agree(4000, 3000); await settle(); await deliver();
      const own = [...store.refunds.values()][0]!, recorded = (state: RefundRecord["state"]) => store.refunds.set(own.id, { ...store.refunds.get(own.id)!, state });
      recorded("failed");
      const support = await goodwill(first(), 1100);
      changes.covers.push({ id: "said-1", changeId: "c1", paymentId: p.id, covers: true });
      recorded("succeeded");
      await bounce(support); close(support, 0);
      completed(); sent = [];
      if (ownFails) {
        await bounce(own); close(own, 0);
        assert.deepEqual(await plan(), { planned: [], waits: ["change_money_kept"] }, "nothing has paid the change now");
        continue;
      }
      assert.deepEqual([await why(), await money()], ["settled", [4400, 1100, 0, 0, 0]], "11.00 went back, once");
      assert.deepEqual([await plan(), sent], [{ planned: [2700 + 200], waits: [] }, []], "27.00, and the 2.00 of Portava's fee that had gone back with support's refund and stayed when that failed");
    }
  });

  it("money that had made up for a refund that Finance closed does not pay the next lower price as well", async () => {
    const p = await paid(4000, 0);
    agree(4000, 3000); await settle(); await deliver();
    const back = [...store.refunds.values()][0]!;
    await bounce(back);
    assert.equal((await fake.refundPayment({ idempotencyKey: "by-hand", intent: intentHandle(first() as never), amountMinor: 1100, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false })).status, "ok");
    await deliver(); close(back, 0);
    store.refunds.set(back.id, { ...store.refunds.get(back.id)!, givenUpMinor: 0, givenUpByHandMinor: 1100 });
    agree(3000, 2500); sent = [];
    changes.covers.push({ id: "said-1", changeId: "c2", paymentId: p.id, covers: true });
    assert.deepEqual([await why(), sent], ["other_refund_on_charge", []]);
    changes.covers.push({ id: "said-2", changeId: "c2", paymentId: p.id, covers: false });
    await settle(); await deliver();
    assert.deepEqual([await settle(), sent.map(([, amount]) => amount), (await money())[1]], [NOTHING_WAITS, [550], 1650]);
  });

  it("the refunds of a lower price and of support failed, both were paid back by hand, and Finance closed them. Both refunds by hand fail, and the provider makes the one for the lower price after all: the change is settled, and only support's is owed", async () => {
    await paid(4000, 0);
    const hands: string[] = [], byHandInstead = async (r: RefundRecord) => {
      await bounce(r); hands.push(await byHand(r.amountMinor!)); close(r, 0);
      store.refunds.set(r.id, { ...store.refunds.get(r.id)!, givenUpMinor: 0, givenUpByHandMinor: r.amountMinor });
    };
    agree(4000, 3000); await settle(); await deliver();
    const own = [...store.refunds.values()][0]!;
    await byHandInstead(own); await byHandInstead(await goodwill(first(), 550));
    assert.equal(first().amountRefundedMinor, 1650);
    for (const hand of hands) fake.control.failRefund(hand);
    await deliver();
    assert.equal(first().amountRefundedMinor, 0);
    madeAfterAll(own); sent = [];
    completed();
    assert.deepEqual([await why(), await money(), sent, await plan()], ["settled", [4400, 1100, 0, 550, 0], [], { planned: [], waits: ["refund_failed"] }]);
  });

  it("the refund of one lower price is no other money that pays the next one", async () => {
    const p = await paid(4000, 0);
    agree(4000, 3000); await settle(); await deliver();
    agree(3000, 2500); sent = [];
    changes.covers.push({ id: "said-1", changeId: "c2", paymentId: p.id, covers: true });
    assert.deepEqual([await why(), sent, changes.adjustments.length], ["other_refund_on_charge", [], 1]);
  });

  it("a lower price is on record and its refund was not asked for yet, and then support refunds something: both go back", async () => {
    await paid(4000, 0);
    agree(4000, 3000); store.failNext("insertRefund"); await settle();
    assert.deepEqual([changes.adjustments.length, store.refunds.size], [1, 0]);
    await goodwill(first(), 300);
    await settle(); await deliver();
    assert.deepEqual([await settle(), await money()], [NOTHING_WAITS, [4400, 1400, 0, 0, 0]]);
  });

  it("support's refund failed and was paid outside, and Finance says that it was for the lower price: nothing more goes back, and the Buddy waits until that transfer is confirmed", async () => {
    const p = await paid(4000, 0);
    agree(4000, 3000);
    const instead = await goodwill(p, 1100);
    await bounce(instead); close(instead, 1100); sent = [];
    changes.covers.push({ id: "said-1", changeId: "c1", paymentId: p.id, covers: true });
    assert.deepEqual([await settle(), sent, changes.adjustments.map((a) => a.coveredBy)], [NOTHING_WAITS, [], ["said-1"]]);
    completed();
    assert.deepEqual(await plan(), { planned: [], waits: ["transfer_not_confirmed"] });
    confirm(instead, 1100, 1100);
    assert.deepEqual([await settle(), sent, await money(), await plan()], [NOTHING_WAITS, [], [4400, 1100, 0, 0, 0], { planned: [2700], waits: [] }]);
  });

  it("Finance closed it because the money had gone back by hand: the Buddy is paid for the lower price. Where support refunded all of it since, nothing is kept", async () => {
    for (const how of ["by hand", "all"]) {
      world(); await paid(4000, 0);
      agree(4000, 3000); await settle(); await deliver();
      const back = [...store.refunds.values()][0]!;
      await bounce(back);
      if (how === "by hand") {
        assert.equal((await fake.refundPayment({ idempotencyKey: "by-hand", intent: intentHandle(first() as never), amountMinor: 1100, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false })).status, "ok");
        await deliver();
      }
      close(back, 0);
      if (how === "by hand") store.refunds.set(back.id, { ...store.refunds.get(back.id)!, givenUpMinor: 0, givenUpByHandMinor: 1100 });
      else await goodwill(first(), 4400);
      completed();
      assert.deepEqual(await plan(), { planned: how === "by hand" ? [2900] : [], waits: [] }, `${how}: 27.00, and the 2.00 of the fee that went back with the refund that failed`);
    }
  });

  it("everything was to go back, that refund failed and Finance closed it: the cancelled booking is settled", async () => {
    const p = await paid(4000, 0);
    decline(4000); await settle(); await deliver();
    await bounce([...store.refunds.values()][0]!);
    assert.equal(await why(), "refund_failed_before");
    const first_ = [...store.refunds.values()][0]!;
    close(first_, 4400); sent = [];
    assert.deepEqual([await settle(), await money(), sent, first().id], [NOTHING_WAITS, [4400, 0, 4400, 0, 0], [], p.id], "it was paid by bank transfer, and nobody has confirmed that");
    confirm(first_, 4400, 4400);
    assert.deepEqual([await settle(), await money(), sent], [NOTHING_WAITS, [4400, 4400, 0, 0, 0], []]);
    completed();
    assert.deepEqual((await plan()).planned, [], "and nobody pays the Buddy for it");
  });

  it("support refunded something before the price was lowered: that was for something else, and both go back", async () => {
    const p = await paid(4000, 0);
    await goodwill(p, 500); later(10 * 60_000);
    agree(4000, 3000); await settle(); await deliver();
    assert.deepEqual([await settle(), await money(), await chargeWaits()], [NOTHING_WAITS, [4400, 1600, 0, 0, 0], null]);
    // And once a lower price is on record, a later refund of support changes nothing about it.
    await goodwill(store.payments.get(p.id)!, 300);
    assert.deepEqual([await settle(), await money(), changes.adjustments.map((a) => [a.refundMinor, a.coveredBy])], [NOTHING_WAITS, [4400, 1900, 0, 0, 0], [[1100, null]]]);
    completed();
    assert.deepEqual((await plan()).planned.length, 1);
  });

  for (const [how, back] of [["support refunded it", async (p: BookingPaymentRecord) => { await goodwill(p, 1100); }], ["somebody refunded it at the provider by hand", async (p: BookingPaymentRecord) => { assert.equal((await fake.refundPayment({ idempotencyKey: "by-hand", intent: intentHandle(p as never), amountMinor: 1100, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false })).status, "ok"); await deliver(); }]] as const) {
    it(`the price was lowered and before anything was recorded ${how}: Finance says whether that was for the change, and then the rest follows by itself`, async () => {
      for (const covers of [true, false]) {
        world(); const p = await paid(4000, 0);
        agree(4000, 3000); await back(first()); sent = [];
        completed();
        assert.deepEqual([await why(), await chargeWaits(), (await plan()).waits, sent, changes.adjustments], ["other_refund_on_charge", "other_refund_on_charge", ["change_not_settled"], [], []]);
        changes.covers.push({ id: "said-1", changeId: "c1", paymentId: p.id, covers });
        assert.deepEqual(await settle(), NOTHING_WAITS);
        await deliver();
        assert.deepEqual([await settle(), sent.length, changes.adjustments.map((a) => a.coveredBy), (await money())[1]], [NOTHING_WAITS, covers ? 0 : 1, [covers ? "said-1" : null], covers ? 1100 : 2200], String(covers));
        assert.deepEqual((await plan()).planned, [covers ? 2700 : 1800]);
      }
    });
  }

  it("Finance said that other money covered the lower price: it has to be enough, and it has to stay gone", async () => {
    const p = await paid(4000, 0);
    agree(4000, 3000); agree(3000, 2500);
    const r = await goodwill(p, 1100);
    for (const changeId of ["c1", "c2"]) changes.covers.push({ id: `said-${changeId}`, changeId, paymentId: p.id, covers: true });
    assert.deepEqual([await why(), changes.adjustments.map((a) => a.changeId), sent.length], ["other_refund_on_charge", ["c1"], 1], "11.00 are enough for the first change, and nothing is left of them for the second");
    const told = await settle();
    assert.match(told.state === "held" ? told.detail : "", /^1100 of other money .* and 1650 are said to be for c2 .*: 550 are missing$/, "and Finance is told how much");
    changes.covers.push({ id: "said-again", changeId: "c2", paymentId: p.id, covers: false });
    await settle(); await deliver();
    assert.deepEqual([await settle(), (await money())[1]], [NOTHING_WAITS, 1650]);
    await bounce(r);
    assert.deepEqual([await why(), await chargeWaits()], ["other_refund_on_charge", "other_refund_on_charge"], "it failed at the bank after all");
    await goodwill(store.payments.get(p.id)!, 1100, "sent-again");
    assert.deepEqual([await settle(), (await money())[1], await chargeWaits()], [NOTHING_WAITS, 1650, null]);
  });

  it("the booking was cancelled the ordinary way and all of it went back: a lower price from before gives nothing back beside it, recorded or not", async () => {
    for (const recorded of [false, true]) {
      world(); await paid(4000, 0);
      agree(4000, 3000);
      if (recorded) { store.failNext("insertRefund"); await settle(); assert.equal(changes.adjustments.length, 1); }
      sent = [];
      booking({ status: "cancelled_by_buddy", cancelledAt: now.toISOString() });
      await stopCancelledBooking(deps, BOOKING);
      assert.deepEqual([await settle(), changes.adjustments.length], [{ state: "waiting", reason: "refund_on_its_way" }, recorded ? 1 : 0], "nothing more is recorded while all of it is on its way");
      await deliver();
      assert.deepEqual([await settle(), sent.map(([, amount]) => amount), await money(), await chargeWaits()], [NOTHING_WAITS, ["full"], [4400, 4400, 0, 0, 0], null], String(recorded));
    }
  });

  it("all of the first payment went back and the booking stands: nobody is asked for the difference to a higher price", async () => {
    const p = await paid(4000, 0);
    agree(4000, 5000); await goodwill(p, 4400);
    assert.equal(await chargeWaits(), "payment_gone_back");
    booking({ status: "cancelled_by_traveler" });
    assert.deepEqual([await chargeWaits(), await money()], [null, [4400, 4400, 0, 0, 0]], "a cancelled booking has nothing more to pay");
  });

  it("a booking that nobody has paid yet is not settled, unless it is paid in cash or was cancelled", async () => {
    const p = await paid(4000, 0);
    store.payments.set(p.id, { ...p, state: "canceled", amountCapturedMinor: 0 });
    agree(4000, 5000);
    assert.equal(await chargeWaits(), "not_paid");
    booking({ paymentMode: "deposit_plus_cash" });
    assert.deepEqual([await chargeWaits(), await money()], [null, [0, 0, 0, 0, 0]]);
    booking({ paymentMode: "full_in_app", status: "cancelled_by_traveler" });
    assert.equal(await chargeWaits(), null);
  });
});

describe("a dispute on a booking whose price was lowered", () => {
  it("lost: the Buddy bears what the lower price earned and Portava its own share, as for a booking at that price", async () => {
    // A booking at 30.00 from the start, and one that came down to it.
    const after = async () => {
      const d = fake.control.openDispute(first().intentRef!, "fraudulent"); await deliver();
      fake.control.resolveDispute(d.disputeRef, "lost"); await deliver();
      const { buddy, revenue, tax } = books(), p = first();
      return { buddy, revenue, tax, loss: p.lossAdjustmentMinor, state: p.state };
    };
    await paid(3000); const plain = await after();
    world(); await paid(4000); agree(4000, 3000); await settle(); await deliver();
    assert.deepEqual(await after(), plain);
    assert.equal(plain.buddy, 0);
  });

  it("open, and then a lower price is agreed or the change is declined: nothing is sent, the dispute decides", async () => {
    for (const change of [() => agree(4000, 3000), () => decline(4000)]) {
      world(); await paid(); fake.control.openDispute(first().intentRef!, "fraudulent"); await deliver();
      change();
      const got = await settle();
      assert.deepEqual([got.state === "held" && got.reason, sent], ["charge_disputed", []]);
    }
  });

  it("a part was lost for good: Finance says whether that was for the lower price. Then the booking goes on, until the dispute turns", async () => {
    for (const covers of [true, false]) {
      world(); const p = await paid(4000, 0), d = fake.control.openDispute(p.intentRef!, "fraudulent", 1100); await deliver();
      agree(4000, 3000); sent = [];
      assert.equal(await why(), "charge_disputed", "it is still open");
      fake.control.resolveDispute(d.disputeRef, "lost"); await deliver();
      completed();
      assert.deepEqual([await why(), await chargeWaits(), (await plan()).waits, changes.adjustments], ["other_refund_on_charge", "other_refund_on_charge", ["change_not_settled"], []]);
      changes.covers.push({ id: "said-1", changeId: "c1", paymentId: p.id, covers });
      if (!covers) {
        assert.deepEqual([await why(), await money(), (await plan()).planned, sent], ["charge_disputed", [4400, 1100, 0, 1100, 0], [], []], "it is owed, and nothing is sent on such a charge by itself");
        assert.equal((await fake.refundPayment({ idempotencyKey: "by-hand", intent: intentHandle(first() as never), amountMinor: 1100, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false })).status, "ok");
        await deliver();
        changes.covers.push({ id: "said-2", changeId: "c1", paymentId: p.id, covers: true });
      }
      assert.deepEqual([await settle(), changes.adjustments.map((a) => a.coveredBy), sent, await money()], [NOTHING_WAITS, [covers ? "said-1" : "said-2"], [], [4400, covers ? 1100 : 2200, 0, 0, 0]]);
      assert.deepEqual(await plan(), { planned: [covers ? 2700 : 1800], waits: [] });
      // Nobody decides here what is still to be paid after such a loss.
      agree(3000, 3500);
      assert.equal(await chargeWaits(), "charge_disputed");
      if (!covers) continue;
      changes.instructions.pop();
      const lost = store.disputeEvidence.get(p.id)!;
      store.disputeEvidence.set(p.id, { [d.disputeRef]: { ...lost[d.disputeRef]!, reconcile: { ...lost[d.disputeRef]!.accepted!, state: "won", reason: "outcome_changed" } } });
      assert.deepEqual([await why(), await chargeWaits()], ["charge_disputed", "charge_disputed"], "it says something else now");
      store.failNext("readDisputeEvidence");
      assert.equal(await readChanges(deps, BOOKING), "unreadable");
    }
  });

  it("more was lost than the lower price leaves, and that was for something else: no more is owed than is left", async () => {
    const p = await paid(4000, 0), d = fake.control.openDispute(p.intentRef!, "fraudulent", 3850); await deliver();
    fake.control.resolveDispute(d.disputeRef, "lost"); await deliver();
    agree(4000, 3000);
    changes.covers.push({ id: "said-1", changeId: "c1", paymentId: p.id, covers: false });
    assert.deepEqual(await money(), [4400, 3850, 0, 550, 0]);
  });

  it("the change is declined after a part was lost for good: the rest is for a person to return, and after that nothing is open. The same when all of it was lost", async () => {
    for (const lost of [1100, 4400]) {
      world(); const p = await paid(4000, 0), d = fake.control.openDispute(p.intentRef!, "fraudulent", lost); await deliver();
      fake.control.resolveDispute(d.disputeRef, "lost"); await deliver();
      decline(4000); sent = [];
      if (lost === 1100) {
        assert.deepEqual([await why(), sent], ["charge_disputed", []]);
        assert.equal((await fake.refundPayment({ idempotencyKey: "by-hand", intent: intentHandle(first() as never), amountMinor: 3300, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false })).status, "ok");
        await deliver();
      }
      assert.deepEqual([await settle(), sent, await money()], [NOTHING_WAITS, [], [4400, 4400, 0, 0, 0]], String(lost));
    }
  });

  it("holds its own charge and nothing else: what a lower price takes from the other one goes back, and the Buddy is paid for that one", async () => {
    for (const outcome of ["open", "lost"] as const) {
      world(); const p = await paid(4000, 0), extra = await increase(4000, 5000);
      const d = fake.control.openDispute(store.payments.get(p.id)!.intentRef!, "fraudulent"); await deliver();
      if (outcome === "lost") { fake.control.resolveDispute(d.disputeRef, "lost"); await deliver(); }
      agree(5000, 4500); await settle(); await deliver();
      assert.deepEqual([await settle(), sent, await chargeWaits()], [NOTHING_WAITS, [[key(extra, "c2"), 550]], "charge_disputed"], outcome);
      completed();
      const { planned, waits } = await plan();
      assert.deepEqual([planned, waits], [[450], outcome === "open" ? ["not_settled"] : ["not_settled"]], outcome);
      // A lower price that reaches down to the disputed charge waits for the dispute there. The other one gives back its share.
      agree(4500, 3500); await settle(); await deliver();
      // Where it was lost, all of that charge is with the traveller already, and nothing more goes back on it.
      assert.deepEqual([await why(), sent.slice(1), changes.adjustments.map((a) => [a.changeId, a.paymentId])], [outcome === "open" ? "charge_disputed" : "settled", [[key(extra, "c3"), 550]], [["c2", extra.id], ["c3", extra.id]]]);
    }
  });
});

describe("the Buddy's payout", () => {
  it("does not leave while a lower price is not given back, whether it was planned before or not, and then is for the lower price", async () => {
    await paid(); completed();
    assert.deepEqual(await plan(), { planned: [4100], waits: [] });
    const [payout] = [...store.payouts.values()];
    agree(4000, 3000, { delivery: "started" });
    const { body } = await executePlannedPayouts(deps, [payout!.id]);
    assert.deepEqual([(body["results"] as Array<{ result: string }>).map((r) => r.result), await plan()], [["change_not_settled"], { planned: [], waits: ["change_not_settled"] }]);
    await settle(); await deliver();
    assert.deepEqual([await plan(), books().buddy], [{ planned: [3200], waits: [] }, 3200]);
  });

  it("waits as well when the changes cannot be read, do not add up, or cancelled the booking", async () => {
    await paid(); completed();
    changes.failNext("listInstructions");
    assert.deepEqual(await plan(), { planned: [], waits: ["booking_unreadable"] });
    const i = agree(5000, 3000);
    assert.deepEqual(await plan(), { planned: [], waits: ["change_not_settled"] });
    changes.instructions.splice(changes.instructions.indexOf(i), 1); decline(4000, { delivery: "started" });
    assert.deepEqual(await plan(), { planned: [], waits: ["change_not_settled"] });
  });

  it("a booking that never changed is paid as before, with this installed or not", async () => {
    await paid(); completed();
    assert.deepEqual([await settle(), sent, await plan()], [NOTHING_WAITS, [], { planned: [4100], waits: [] }]);
    const { changes: _, ...without } = deps; deps = without;
    assert.deepEqual([await settle(), (await plan()).waits], [NOTHING_WAITS, []]);
  });
});

it("a reviewed settlement after a lower price: its refund returns what the review decided of the fee, and not that of the price a second time", async () => {
  const p = await paid(4000, 0);
  agree(4000, 3000); await settle(); await deliver();
  // 20.00 of the service are due. The review works from the 40.00 that were charged: 20.00 and 2.00 tax go back in all, and 1.50 of the commission.
  store.payments.set(p.id, { ...first(), refundAllocation: { taxCreditMinor: 200, commissionCreditMinor: 150, refundMinor: 2200 } });
  const { httpStatus, body } = await requestBookingRefund(deps, { bookingId: BOOKING, trigger: "support_decision", amountMinor: 1100, requestKey: `segment/${BOOKING}`, reviewed: true, actorIsAdmin: true, actorUserId: "admin-1" });
  assert.equal(httpStatus, 202, JSON.stringify(body));
  await deliver();
  assert.deepEqual([moved(), books()], [[[2200, 350]], { revenue: 250, tax: 200, buddy: 1750, clearing: 2200 }]);
});

it("a reviewed settlement while Ana already has the money of a refund that failed: nothing is sent for it until Finance has closed that refund, and then what was reviewed goes out", async () => {
  const p = await paid(4000, 0);
  assert.equal((await requestBookingRefund(deps, { bookingId: BOOKING, trigger: "support_decision", amountMinor: 1100, requestKey: "one", actorIsAdmin: true, actorUserId: "admin-1" })).httpStatus, 202);
  const [r] = [...store.refunds.values()], calls = sent.length;
  store.refunds.set(r!.id, { ...r!, state: "failed" });
  store.payments.set(p.id, { ...first(), refundAllocation: { taxCreditMinor: 200, commissionCreditMinor: 200, refundMinor: 2200 } });
  transfers.push({ paymentId: p.id, refundId: r!.id, amountMinor: 1100, twice: true });
  const review = () => requestBookingRefund(deps, { bookingId: BOOKING, trigger: "support_decision", amountMinor: 2200, requestKey: `segment/${BOOKING}`, reviewed: true, actorIsAdmin: true, actorUserId: "admin-1" });
  const no = await review();
  assert.deepEqual([no.httpStatus, no.body["error"], no.body["refundIds"], store.refunds.size, sent.length], [409, "already_has_money", [r!.id], 1, calls], JSON.stringify(no.body));
  transfers.pop();
  store.refunds.set(r!.id, { ...r!, state: "failed", notRepeatedBy: "decision", givenUpMinor: 1100, paidOutsideMinor: 1100, givenUpByHandMinor: 0 });
  assert.equal((await review()).httpStatus, 202);
});

it("of the rows that the database names for a booking, only confirmed transfers are money that Finance confirmed: not what the traveller has twice, and not what a refund lacks", () => {
  const of = { paymentId: "p", refundId: "r" }, rows: ConfirmedTransfer[] = [{ ...of, amountMinor: 300 }, { ...of, amountMinor: 1100, twice: true }, { ...of, amountMinor: 700, short: true }, { paymentId: "p", refundId: "other", amountMinor: 50 }];
  assert.deepEqual([confirmedMinor(rows, { refundId: "r" }), confirmedMinor(rows, { paymentId: "p" })], [300, 350]);
});

it("each refund carries what these rows say of it, and saying it to the same refunds once more changes nothing", () => {
  const of = { paymentId: "p", refundId: "r" }, rows: ConfirmedTransfer[] = [{ ...of, amountMinor: 300 }, { ...of, amountMinor: 1100, twice: true }, { ...of, amountMinor: 200, short: true }, { ...of, amountMinor: 400 }, { paymentId: "p", refundId: "other", amountMinor: 50 }];
  const once = withTransfers([{ id: "r" }, { id: "none" }] as RefundRecord[], rows);
  assert.deepEqual(once, [{ id: "r", confirmedOutsideMinor: 700, hadTwiceMinor: 1100, shortMinor: 200 }, { id: "none" }]);
  assert.deepEqual(withTransfers(once, rows), once);
});

it("what a changed booking owes cannot be worked out right before its payout is sent: that passes, so the plan is kept and leaves with the next run", async () => {
  await paid(4000, 0);
  agree(4000, 3000); await settle(); await deliver(); await settle();
  completed();
  let down = false;
  deps = { ...deps, obligations: { basis: async () => (down ? { ok: false, detail: "down (injected)" } : { ok: true, value: {} }), record: async () => ({ ok: true }) } };
  assert.deepEqual(await plan(), { planned: [2700], waits: [] });
  const [payout] = [...store.payouts.values()], send = async () => ((await executePlannedPayouts(deps, [payout!.id])).body["results"] as Line[])[0]!.result;
  down = true;
  assert.deepEqual([await send(), store.payouts.get(payout!.id)!.state, first().payoutId], ["change_not_worked_out", "planned", payout!.id]);
  down = false;
  assert.equal(await send(), "requested");
});

it("the tax provider will never answer for a changed booking: its charge is settled and is paid, and the plan does not wait for that answer", async () => {
  await paid(4000, 0);
  agree(4000, 3000); await settle(); await deliver(); await settle();
  completed();
  const answers: ObligationAnswer[] = [], tax = deps.tax;
  deps = { ...deps, obligations: { basis: async () => ({ ok: true, value: {} }), record: async (_id, _basis, answer) => { answers.push(answer); return { ok: true }; } } };
  assert.deepEqual(await plan(), { planned: [2700], waits: [] });
  const [payout] = [...store.payouts.values()], send = async () => ((await executePlannedPayouts(deps, [payout!.id])).body["results"] as Line[])[0]!.result;
  const without = (retriable: boolean) => ({ ...tax, computeTax: async () => ({ status: "unavailable", provider: "fake", reason: "tax_not_configured", detail: "no answer (injected)", retriable }) as never });
  deps = { ...deps, tax: without(true) };
  assert.deepEqual([await send(), store.payouts.get(payout!.id)!.state], ["change_not_worked_out", "planned"], "this one passes");
  deps = { ...deps, tax: without(false) };
  assert.equal(await send(), "requested");
  assert.deepEqual(answers.at(-1), { payable: [first().id], held: "tax_not_answered" }, "nothing more is charged, and Finance sees why");
});

it("nobody can work out what a changed booking owes: that booking waits, and the Buddy is paid for the others", async () => {
  await paid(4000, 0);
  agree(4000, 3000); await settle(); await deliver(); await settle();
  completed();
  store.bookings.set("unchanged", { ...store.bookings.get(BOOKING)!, bookingId: "unchanged", status: "confirmed", completedAt: null, disputeWindowExpiresAt: null, paymentStatus: "not_required" });
  await takePayment(0, "unchanged");
  store.bookings.set("unchanged", { ...store.bookings.get(BOOKING)!, bookingId: "unchanged", serviceMinor: 4000 });
  let down = true; const written: string[] = [];
  deps = { ...deps, obligations: { basis: async () => ({ ok: true, value: {} }), record: async (id) => { if (down) return { ok: false, conflict: false, detail: "down (injected)" }; written.push(id); return { ok: true }; } } };
  assert.deepEqual([await plan(), written], [{ planned: [3600], waits: ["change_not_settled"] }, []]);
  const payout = [...store.payouts.values()].find((x) => x.state === "planned")!;
  assert.equal(((await executePlannedPayouts(deps, [payout.id])).body["results"] as Line[])[0]!.result, "requested");
  down = false; now = new Date("2026-10-01T09:00:00.000Z");
  const next = await planMonthlyPayouts(deps, { minimumByCurrency: { USD: 100 } }, "2026-09");
  assert.deepEqual([(next.body["report"] as Line[]).map((l) => l.amountMinor), written], [[2700], [BOOKING]]);
});
