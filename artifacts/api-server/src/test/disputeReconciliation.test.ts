/**
 * disputeReconciliation.test.ts: what Finance's commands about disputes and debts refuse, what they hand over, and what
 * they answer (services/payments/bookingPayments/disputeReconciliation.ts and its four routes in routes/rentABuddyPayments.ts).
 *
 * No database: the payment store, the journal and Finance's records are held in memory, and the provider is the local
 * FakePaymentProvider. What the database itself refuses is in db/rabDisputeReconciliation.db.test.ts. Every refusal here
 * also asserts that nothing was handed to the database to be written.
 *
 * Run: node --import tsx/esm --test src/test/disputeReconciliation.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { createRentABuddyPaymentsRouter } from "../routes/rentABuddyPayments.js";
import { confirmBookingPayment, startBookingCheckout } from "../services/payments/bookingPayments/checkout.js";
import type { PaymentSliceDeps } from "../services/payments/bookingPayments/deps.js";
import { readDebt, settleDispute, writeOffDebt, writeOffFareLoss, type DisputeFinance } from "../services/payments/bookingPayments/disputeReconciliation.js";
import { startRecipientOnboarding } from "../services/payments/bookingPayments/recipients.js";
import { processPaymentWebhook } from "../services/payments/bookingPayments/webhookProcessor.js";
import { createFakePaymentProvider, type FakePaymentProvider } from "../services/payments/FakePaymentProvider.js";
import { guardPaymentProvider, type DisputeReading, type WebhookDelivery } from "../services/payments/PaymentProvider.js";
import { enforcePaymentPolicy } from "../services/payments/providerRegistry.js";
import { createFakeTaxProvider } from "../services/payments/TaxProvider.js";
import { createMemoryLedger, createMemoryStore, partyIdFor, type MemoryLedger, type MemoryStore } from "./helpers/memoryBookingPayments.js";

type Json = Record<string, any>;
const LOCAL = { NODE_TEST_CONTEXT: "child-v8" } as unknown as NodeJS.ProcessEnv;
const OPERATOR = "operator-1", ADMIN = "admin-1", WHY = "Provider record checked", NOW = "2026-08-10T12:00:00.000Z";
const PARTY = partyIdFor("buddy-user-1"), FARE = "0ea7f5d4-62bc-4a51-948a-52237592fbd6", PAYMENT = "5b0e6c52-8f0f-4a53-9c5a-3f4f3b1f8f11";
const ok = <T>(value: T) => ({ ok: true as const, value }), fail = (detail: string) => ({ ok: false as const, detail });

let fake: FakePaymentProvider, store: MemoryStore, ledger: MemoryLedger, deps: PaymentSliceDeps;
/** What was handed over to be written, and what is answered instead of writing it. */
let asked: { settle: Json[]; debt: Json[]; writeOff: Json[]; fare: Json[] }, says: Partial<DisputeFinance>, finance: DisputeFinance;
let asks = 0, reading: ((r: DisputeReading) => unknown) | null = null;

beforeEach(() => {
  fake = createFakePaymentProvider({ env: LOCAL });
  store = createMemoryStore();
  ledger = createMemoryLedger();
  asked = { settle: [], debt: [], writeOff: [], fare: [] };
  says = {}; asks = 0; reading = null;
  const tax = createFakeTaxProvider({ env: LOCAL });
  const provider = { ...fake, findDispute: async (q: never) => {
    asks++;
    const r = await fake.findDispute!(q);
    return r.status === "ok" && reading ? { ...r, value: reading(r.value) } : r;
  } };
  deps = {
    provider: enforcePaymentPolicy(guardPaymentProvider(provider as never, () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }),
    tax, store, ledger, paymentsOperational: () => ({ operational: true, reason: "ok" }), bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified",
    newId: randomUUID, now: () => new Date(NOW),
  } as unknown as PaymentSliceDeps;
  store.bookings.set("booking-1", {
    bookingId: "booking-1", status: "confirmed", paymentStatus: "not_required", travelerId: "traveler-1", buddyProfileId: "bp-1", buddyUserId: "buddy-user-1", serviceCountry: "US", serviceMinor: 4000, currency: "USD",
    startsAt: "2026-08-20T01:00:00.000Z", startBasis: "earliest_possible", completedAt: null, disputeWindowExpiresAt: null, isTestBooking: false, paymentMode: "full_in_app",
  });
  finance = {
    isOperator: async (id) => (says.isOperator ? says.isOperator(id) : ok(id === OPERATOR)),
    load: async (id) => {
      if (says.load) return says.load(id);
      const payment = store.payments.get(id);
      return ok(payment ? structuredClone({ payment, disputes: store.disputeEvidence.get(id) ?? {} }) : null);
    },
    settleDispute: async (d) => {
      asked.settle.push(d);
      if (says.settleDispute) return says.settleDispute(d);
      const { state, disputes, loss_adjustment_minor, updated_at } = d.row as Json;
      store.payments.set(d.payment.id, { ...store.payments.get(d.payment.id)!, state, lossAdjustmentMinor: loss_adjustment_minor, updatedAt: updated_at });
      store.disputeEvidence.set(d.payment.id, disputes);
      return ok({ outcome: d.evidence["state"], state, decisionId: "decision-1", feeGivenUpMinor: d.feeGivenUpMinor, writeOffTakenBackMinor: 25 });
    },
    debt: async (partyId, currency) => { asked.debt.push({ partyId, currency }); return says.debt ? says.debt(partyId, currency) : ok({ debtMinor: 3600, journalDebtMinor: 3600, writtenOffMinor: 0, unusedWriteOffMinor: 0 }); },
    decision: async (paymentId, disputeRef) => {
      if (says.decision) return says.decision(paymentId, disputeRef);
      const made = [...asked.settle].reverse().find((d) => d["payment"].id === paymentId && d["disputeRef"] === disputeRef);
      return ok(made ? { id: "decision-1", feeGivenUpMinor: made["feeGivenUpMinor"] } : null);
    },
    writeOffDebt: async (d) => { asked.writeOff.push(d); return says.writeOffDebt ? says.writeOffDebt(d) : ok({ decisionId: "decision-2", writtenOffNowMinor: d.amountMinor }); },
    writeOffFareLoss: async (d) => { asked.fare.push(d); return says.writeOffFareLoss ? says.writeOffFareLoss(d) : ok({ decisionId: "decision-3", writtenOffNowMinor: d.amountMinor, currency: "USD", replayed: false }); },
  };
});

const hear = async (events = fake.control.webhooks.deliver() as WebhookDelivery[]) => { for (const d of events) assert.equal((await processPaymentWebhook(deps, d)).httpStatus, 200); return events; };
function restated(d: WebhookDelivery, state: string): WebhookDelivery {
  const e = JSON.parse(d.rawBody);
  e.id = `evt_${randomUUID().replaceAll("-", "")}`;
  Object.assign(e.data.dispute, { state, updatedAt: new Date(Date.parse(e.data.dispute.updatedAt) + 400).toISOString() });
  return fake.control.webhooks.signRawBody(JSON.stringify(e), "connect") as WebhookDelivery;
}
/** A charge of 44.00 with a fee of 8.00, and a dispute of all of it reported `first` and then the opposite. The provider holds `truth`, or still has it open. */
async function contradicted(first: "won" | "lost", truth: "won" | "lost" | null) {
  const onboarded = await startRecipientOnboarding(deps, { userId: "buddy-user-1", country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
  const recipient = String(onboarded.body["recipientRef"]);
  fake.control.setRecipientOnboarding(recipient, "verified");
  await hear();
  const as = { bookingId: "booking-1", actorUserId: "traveler-1" };
  assert.equal((await startBookingCheckout(deps, { ...as, expectedTotalMinor: 4400 })).httpStatus, 201);
  await confirmBookingPayment(deps, { ...as, paymentMethodRef: "fake_pm_card", returnUrl: null, requestKey: "pay" } as never);
  await hear();
  const payment = [...store.payments.values()][0]!, intent = payment.intentRef!, dispute = fake.control.openDispute(intent, "fraudulent").disputeRef;
  const [opening] = await hear();
  await hear([restated(opening!, first)]);
  await hear([restated(opening!, first === "won" ? "lost" : "won")]);
  if (truth) { fake.control.resolveDispute(dispute, truth); await hear(); }
  const held = store.disputeEvidence.get(payment.id)![dispute]!;
  assert.deepEqual([held.accepted?.state, held.reconcile?.reason], [first, "outcome_changed"], "premise: the reports contradict each other");
  return { id: payment.id, intent, recipient, dispute, opening: opening! };
}
type Case = Awaited<ReturnType<typeof contradicted>>;
const settle = (c: Pick<Case, "id" | "dispute">, over: Json = {}) => settleDispute(deps, finance, { paymentId: c.id, disputeRef: c.dispute, operatorUserId: OPERATOR, reason: WHY, ...over });
const said = (r: { httpStatus: number; body: Json }) => [r.httpStatus, r.body["error"]];
const held = (c: Case) => structuredClone({ payment: store.payments.get(c.id), disputes: store.disputeEvidence.get(c.id), postings: [...ledger.postings.keys()] });
const BAD_REASONS = [undefined, null, "", "  ok  ", "x".repeat(2001), 12345, { text: WHY }];
const BAD_AMOUNTS = [-1, 1.5, "800", NaN, Infinity, 2 ** 53, {}, true];

describe("settleDispute", () => {
  it("hands over the provider's reading, the payment as it was read and as the rule leaves it, and answers what was decided", async () => {
    const c = await contradicted("won", "lost");
    const answer = await settle(c, { reason: `  ${WHY}  ` });
    assert.deepEqual(answer, { httpStatus: 200, body: { paymentId: c.id, disputeRef: c.dispute, outcome: "lost", state: "reversed", decisionId: "decision-1", feeGivenUpMinor: 0, writeOffTakenBackMinor: 25 } });
    assert.equal(asked.settle.length, 1);
    const [d] = asked.settle as [Json], { requestIds, ...evidence } = d["evidence"];
    assert.deepEqual([d["operatorUserId"], d["disputeRef"], d["reason"], d["feeGivenUpMinor"], d["payment"].id], [OPERATOR, c.dispute, WHY, 0, c.id]);
    assert.deepEqual(evidence, { provider: "fake", account: c.recipient, intentRef: c.intent, disputeRef: c.dispute, currency: "USD", livemode: false, state: "lost", amountMinor: 4400, checkedAt: NOW });
    assert.ok(requestIds.length === 1 && typeof requestIds[0] === "string");
    const { updated_at, ...row } = d["row"];
    // All 44.00 are lost: the Buddy bears 36.00, and Portava its fee of 8.00, which is not back at the provider yet.
    assert.deepEqual(row, { state: "reversed", loss_adjustment_minor: 800, disputes: { [c.dispute]: { accepted: { state: "lost", amountMinor: 4400, currency: "USD", updatedAt: NOW }, reconcile: null } } });
    assert.ok(Date.parse(updated_at) > Date.parse(d["payment"].updatedAt), "later than what it replaces");
    assert.deepEqual(d["postings"].map((p: Json) => [p["planned"].kind, p["planned"].entries.map((e: Json) => e["amountMinor"]).sort((a: number, b: number) => a - b)]), [["chargeback", [-4400, 4400]], ["fee", [-800, 800]]]);
  });

  it("no operator, no reason, or a fee that is no amount: refused before the provider is asked", async () => {
    const c = await contradicted("won", "lost"), was = held(c);
    assert.deepEqual(said(await settle(c, { operatorUserId: ADMIN })), [403, "not_a_finance_operator"]);
    assert.deepEqual(said(await settle(c, { operatorUserId: ADMIN, reason: "" })), [403, "not_a_finance_operator"], "who is asking comes first");
    for (const reason of BAD_REASONS) assert.deepEqual(said(await settle(c, { reason })), [400, "invalid_request"], String(reason));
    for (const acceptFeeLossMinor of BAD_AMOUNTS) assert.deepEqual(said(await settle(c, { acceptFeeLossMinor })), [400, "invalid_request"], String(acceptFeeLossMinor));
    says = { isOperator: async () => fail("no answer") };
    assert.deepEqual(said(await settle(c)), [503, "degraded_unavailable"], "unknown is not a yes");
    assert.deepEqual([asks, asked.settle, held(c)], [0, [], was]);
  });

  it("a payment that cannot be read, is unknown, was never sent to the provider or belongs to another one is refused before the provider is asked", async () => {
    const c = await contradicted("won", "lost"), payment = store.payments.get(c.id)!, disputes = store.disputeEvidence.get(c.id)!;
    for (const [answer, expected] of [[fail("no answer"), [503, "degraded_unavailable"]], [ok(null), [404, "not_found"]], [ok({ payment: { ...payment, intentRef: null }, disputes }), [404, "not_found"]],
      [ok({ payment: { ...payment, provider: "stripe" }, disputes }), [409, "other_provider"]]] as const) {
      says = { load: async () => answer };
      assert.deepEqual(said(await settle(c)), expected);
    }
    says = {};
    const { findDispute: _none, ...without } = deps.provider;
    deps = { ...deps, provider: without as PaymentSliceDeps["provider"] };
    assert.deepEqual(said(await settle(c)), [503, "capability_not_supported"]);
    assert.deepEqual([asks, asked.settle], [0, []]);
  });

  it("the provider cannot be read, does not know the dispute, or answers about another one: nothing is settled", async () => {
    const c = await contradicted("won", "lost"), was = held(c);
    for (const reason of ["provider_unreachable", "rate_limited"] as const) {
      fake.control.script.failNextOperation("getPaymentIntent", reason);
      const r = await settle(c);
      assert.deepEqual([...said(r), r.body["reason"]], [503, "provider_unavailable", reason]);
    }
    assert.deepEqual(said(await settle({ ...c, dispute: "fake_dp_unknown" })), [404, "not_found"]);
    for (const other of [{ disputeRef: "fake_dp_2" }, { intentRef: "fake_pi_2" }, { recipientRef: "fake_acct_2" }, { recipientRef: null }]) {
      reading = (r) => ({ ...r, dispute: { ...r.dispute, ...other } });
      assert.deepEqual(said(await settle(c)), [409, "evidence_does_not_match"], JSON.stringify(other));
    }
    assert.deepEqual([asked.settle, held(c)], [[], was]);
  });

  it("the fee that was given back for a loss that is none is named exactly, or nothing is handed over", async () => {
    const c = await contradicted("lost", "won"), was = held(c);
    assert.equal(was.payment!.platformFeeRefundedMinor, 800, "premise: Portava gave its fee back for the loss");
    for (const acceptFeeLossMinor of [undefined, null, 0, 799, 801, 4400]) {
      const r = await settle(c, { acceptFeeLossMinor });
      assert.deepEqual([...said(r), r.body["feeGivenUpMinor"], r.body["currency"]], [409, "fee_given_up", 800, "USD"], String(acceptFeeLossMinor));
    }
    assert.deepEqual([asked.settle, held(c).postings, held(c).disputes], [[], was.postings, was.disputes]);
    const done = await settle(c, { acceptFeeLossMinor: 800 });
    assert.deepEqual([done.httpStatus, done.body["outcome"], done.body["state"], done.body["feeGivenUpMinor"], asked.settle[0]!["feeGivenUpMinor"]], [200, "won", "succeeded", 800, 800]);
  });

  it("a dispute that nothing contradicts is taken in as its event would be, and no decision is asked for", async () => {
    const c = await contradicted("won", "won");
    await settle(c);
    assert.equal(asked.settle.length, 1);
    const again = await settle(c);
    assert.deepEqual([again.httpStatus, again.body["outcome"], again.body["state"], asked.settle.length], [200, "won", "succeeded", 1]);
    const other = fake.control.openDispute(c.intent, "fraudulent", 1000).disputeRef;
    const unheard = await settle({ ...c, dispute: other });
    assert.deepEqual([unheard.httpStatus, unheard.body["outcome"], unheard.body["state"], unheard.body["decisionId"], asked.settle.length], [200, "needs_response", "disputed", null, 1], "its event never came");
    assert.equal(store.disputeEvidence.get(c.id)![other]!.accepted!.amountMinor, 1000);
  });

  it("each refusal of the database has its own status and says that nothing was changed", async () => {
    const c = await contradicted("won", "lost");
    for (const [why, status] of [["not_a_finance_operator", 403], ["invalid_request", 400], ["not_found", 404], ["payment_changed", 409], ["evidence_does_not_match", 409], ["amount_differs", 409], ["exceeds_charge", 409], ["share_differs", 409],
      ["fee_given_up", 409], ["something_new", 503], ["unreadable_answer", 503]] as const) {
      says = { settleDispute: async () => ok({ refused: why, feeGivenUpMinor: 7 }) };
      const r = await settle(c);
      assert.deepEqual([...said(r), r.body["feeGivenUpMinor"], "refused" in r.body, typeof r.body["message"]], [status, why, 7, false, "string"], why);
    }
    for (const why of ["still_open", "old_reading"]) {
      says = { settleDispute: async () => ok({ refused: "not_conclusive", why }) };
      const r = await settle(c);
      assert.deepEqual([...said(r), r.body["why"]], [409, "not_conclusive", why]);
    }
    says = { settleDispute: async () => fail("RB409") };
    assert.deepEqual(said(await settle(c)), [409, "journal_differs"], "taken back whole by the database");
  });

  it("an answer that is lost is said to be unknown, never failed or done", async () => {
    const c = await contradicted("won", "lost");
    for (const detail of ["finance read threw", "57014", "40001"]) {
      says = { settleDispute: async () => fail(detail) };
      assert.deepEqual(said(await settle(c)), [503, "outcome_unknown"], detail);
    }
  });

  it("the payment changed once meanwhile: the provider is read again and it is settled, and run again it says so", async () => {
    const c = await contradicted("won", "lost");
    says = { settleDispute: async () => { says = {}; return ok({ refused: "payment_changed" }); } };
    assert.deepEqual([(await settle(c)).body["decisionId"], asks, asked.settle.length], ["decision-1", 2, 2]);
    const again = await settle(c);
    assert.deepEqual([again.httpStatus, again.body["outcome"], again.body["state"], asks, asked.settle.length], [200, "lost", "reversed", 3, 2], "settled already");
  });

  it("the payment changes every time: it gives up. Another operator settled it meanwhile: it says how it ended", async () => {
    const c = await contradicted("won", "lost");
    says = { settleDispute: async () => ok({ refused: "payment_changed" }) };
    assert.deepEqual([said(await settle(c)), asks], [[409, "payment_changed"], 2]);
    says = { settleDispute: async (d) => {
      store.disputeEvidence.set(c.id, (d.row as Json)["disputes"]);
      store.payments.set(c.id, { ...store.payments.get(c.id)!, state: "reversed" });
      return ok({ refused: "nothing_to_settle" });
    } };
    const r = await settle(c);
    assert.deepEqual([r.httpStatus, r.body["outcome"], r.body["state"]], [200, "lost", "reversed"]);
  });

  it("the journal or the payment store is out of reach: refused, and nothing is handed over", async () => {
    const c = await contradicted("won", "lost");
    ledger.setAvailable(false);
    assert.deepEqual(said(await settle(c)), [503, "degraded_unavailable"]);
    ledger.setAvailable(true);
    store.failNext("findPaymentByIntent");
    assert.deepEqual(said(await settle(c)), [503, "degraded_unavailable"]);
    assert.deepEqual(asked.settle, []);
  });

  it("what is left to do after the decision does not turn the answer into a failure", async () => {
    const c = await contradicted("won", "lost"), real = finance.settleDispute;
    finance = { ...finance, settleDispute: async (d) => { const r = await real(d); store.failNext("findPaymentByIntent", 5); return r; } };
    const r = await settle(c);
    assert.deepEqual([r.httpStatus, r.body["decisionId"]], [200, "decision-1"]);
  });
});

describe("debts and lost fares", () => {
  const debt = (over: Json = {}) => readDebt(finance, { partyId: PARTY, currency: "USD", operatorUserId: OPERATOR, ...over });
  const off = (over: Json = {}) => writeOffDebt(finance, { partyId: PARTY, currency: "USD", operatorUserId: OPERATOR, reason: WHY, paymentId: PAYMENT, amountMinor: 1000, seenMinor: 3600, ...over });
  const fare = (over: Json = {}) => writeOffFareLoss(finance, { fareId: FARE, disputeRef: "dp_1", operatorUserId: OPERATOR, reason: WHY, amountMinor: 60, ...over });

  it("readDebt: the figures, for an operator only", async () => {
    assert.deepEqual(await debt(), { httpStatus: 200, body: { partyId: PARTY, currency: "USD", debtMinor: 3600, journalDebtMinor: 3600, writtenOffMinor: 0, unusedWriteOffMinor: 0 } });
    assert.deepEqual([said(await debt({ operatorUserId: ADMIN })), asked.debt.length], [[403, "not_a_finance_operator"], 1]);
    for (const answer of [fail("no answer"), ok(null)]) {
      says = { debt: async () => answer };
      assert.deepEqual(said(await debt()), [503, "degraded_unavailable"], "a debt that cannot be read is not a debt of nothing");
    }
  });

  it("writeOffDebt: the amount and the debt that was seen go over exactly as they were named", async () => {
    const done = await off({ reason: ` ${WHY} ` });
    assert.deepEqual(done, { httpStatus: 200, body: { partyId: PARTY, currency: "USD", decisionId: "decision-2", writtenOffNowMinor: 1000 } });
    says = { writeOffDebt: async () => ok({ takenBackMinor: 3600 }) };
    assert.equal((await off({ paymentId: undefined, amountMinor: undefined, takeBack: true })).body["takenBackMinor"], 3600);
    const as = { operatorUserId: OPERATOR, partyId: PARTY, currency: "USD", seenMinor: 3600, reason: WHY };
    assert.deepEqual(asked.writeOff, [{ ...as, paymentId: PAYMENT, amountMinor: 1000 }, { ...as, paymentId: null, amountMinor: null }]);
  });

  it("writeOffDebt: anything unclear is refused, and taking back has to be said in so many words", async () => {
    assert.deepEqual(said(await off({ operatorUserId: ADMIN })), [403, "not_a_finance_operator"]);
    for (const reason of BAD_REASONS) assert.deepEqual(said(await off({ reason })), [400, "invalid_request"], String(reason));
    for (const amountMinor of [undefined, null, 0, ...BAD_AMOUNTS]) assert.deepEqual(said(await off({ amountMinor })), [400, "invalid_request"], `amount ${String(amountMinor)}`);
    for (const seenMinor of [undefined, null, ...BAD_AMOUNTS]) {
      assert.deepEqual(said(await off({ seenMinor })), [400, "invalid_request"], `seen ${String(seenMinor)}`);
      assert.deepEqual(said(await off({ seenMinor, paymentId: undefined, amountMinor: undefined, takeBack: true })), [400, "invalid_request"], `taking back, seen ${String(seenMinor)}`);
    }
    for (const takeBack of ["true", 1, {}, false]) assert.deepEqual(said(await off({ amountMinor: undefined, takeBack })), [400, "invalid_request"], `takeBack ${String(takeBack)}`);
    assert.deepEqual(said(await off({ takeBack: true })), [400, "invalid_request"], "an amount and taking back together");
    assert.deepEqual(asked.writeOff, []);
  });

  it("writeOffFareLoss: goes over as named, and anything unclear is refused", async () => {
    assert.deepEqual(await fare(), { httpStatus: 200, body: { fareId: FARE, disputeRef: "dp_1", decisionId: "decision-3", writtenOffNowMinor: 60, currency: "USD", replayed: false } });
    assert.deepEqual(asked.fare, [{ operatorUserId: OPERATOR, fareId: FARE, disputeRef: "dp_1", amountMinor: 60, reason: WHY }]);
    assert.deepEqual(said(await fare({ operatorUserId: ADMIN })), [403, "not_a_finance_operator"]);
    for (const reason of BAD_REASONS) assert.deepEqual(said(await fare({ reason })), [400, "invalid_request"], String(reason));
    for (const amountMinor of [undefined, null, 0, ...BAD_AMOUNTS]) assert.deepEqual(said(await fare({ amountMinor })), [400, "invalid_request"], String(amountMinor));
    assert.equal(asked.fare.length, 1);
  });

  it("each refusal of the database has its own status and carries its figures; a lost answer is unknown", async () => {
    for (const [why, status] of [["not_a_finance_operator", 403], ["invalid_request", 400], ["not_found", 404], ["debt_changed", 409], ["more_than_owed", 409], ["journal_differs", 409], ["not_owed", 409], ["payer_still_has_an_account", 409], ["amount_differs", 409], ["something_new", 503]] as const) {
      const no = async () => ok({ refused: why, debtMinor: 2600, status: "posted", amountMinor: 60 });
      says = { writeOffDebt: no, writeOffFareLoss: no };
      for (const r of [await off(), await fare()]) assert.deepEqual([...said(r), r.body["debtMinor"], r.body["status"], r.body["amountMinor"], "refused" in r.body], [status, why, 2600, "posted", 60, false], why);
    }
    says = { writeOffDebt: async () => fail("no answer"), writeOffFareLoss: async () => fail("no answer") };
    assert.deepEqual([said(await off()), said(await fare())], [[503, "outcome_unknown"], [503, "outcome_unknown"]]);
  });
});

describe("the four routes", () => {
  const ROLES: Record<string, string> = { [OPERATOR]: "admin", [ADMIN]: "admin", "traveler-1": "user" };
  let server: http.Server, base: string;
  /** Sign-in, profiles, and lists that are empty: nobody here is on a booking (adminOwnBookingDecisions.test.ts). A token is the person's id. */
  const client = {
    auth: { getUser: async (token: string) => (ROLES[token] ? { data: { user: { id: token } }, error: null } : { data: { user: null }, error: { message: "invalid token" } }) },
    from: () => {
      let id = "";
      const q: Json = { select: () => q, in: () => q, order: () => q, limit: async () => ({ data: [], error: null }), eq: (c: string, v: string) => { if (c === "id") id = v; return q; }, maybeSingle: async () => ({ data: { id, role: ROLES[id] ?? "user", account_status: null }, error: null }) };
      return q;
    },
  };
  before(async () => {
    _setTestClient(client as never, true);
    _setTestServiceClient(client as never);
    const app = express();
    app.use(express.json());
    app.use("/api", createRentABuddyPaymentsRouter(() => deps, undefined, () => finance));
    await new Promise<void>((up) => { server = app.listen(0, "127.0.0.1", () => up()); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin`;
  });
  after(() => { server?.close(); _setTestClient(null as never, false); _setTestServiceClient(null as never); });
  const call = async (as: string | null, path: string, body?: unknown) => {
    const get = path.endsWith("/USD") || path.endsWith("/usd");
    const r = await fetch(`${base}/${path}`, { method: get ? "GET" : "POST", headers: { "content-type": "application/json", ...(as ? { authorization: `Bearer ${as}` } : {}) }, ...(body !== undefined && !get && { body: JSON.stringify(body) }) });
    return { httpStatus: r.status, body: await r.json().catch(() => ({})) as Json };
  };
  const SETTLE = `rent-a-buddy/payments/${PAYMENT}/disputes/dp_1/settle`, DEBT = `rent-a-buddy/debts/${PARTY}/USD`, OFF = `${DEBT}/write-off`, FARE_OFF = `trail-fares/${FARE}/disputes/dp_1/write-off`;
  const none = () => assert.deepEqual([asks, asked], [0, { settle: [], debt: [], writeOff: [], fare: [] }], "nothing was read or written");

  it("without a sign-in 401, without the administrator role 403, and without being an operator 403", async () => {
    for (const path of [SETTLE, DEBT, OFF, FARE_OFF]) {
      const body = { reason: WHY, amountMinor: 60, seenMinor: 60, operatorUserId: OPERATOR };
      assert.deepEqual([(await call(null, path, body)).httpStatus, (await call("somebody", path, body)).httpStatus], [401, 401], path);
      assert.deepEqual(said(await call("traveler-1", path, body)), [403, "forbidden"], path);
      assert.deepEqual(said(await call(ADMIN, path, body)), [403, "not_a_finance_operator"], `${path}: an operator named in the body is nobody`);
    }
    none();
  });

  it("a path that names nothing valid is 400, and so is a body without what is needed", async () => {
    for (const path of [SETTLE.replace(PAYMENT, "1"), SETTLE.replace("dp_1", "dp%201"), SETTLE.replace("dp_1", "x".repeat(256)), DEBT.replace(PARTY, "me"), DEBT.replace("USD", "usd"), OFF.replace("USD", "USDT"), OFF.replace(PARTY, "me"), FARE_OFF.replace(FARE, "1"), FARE_OFF.replace("dp_1", "dp%2F1")]) {
      assert.deepEqual(said(await call(OPERATOR, path, { reason: WHY, amountMinor: 60, seenMinor: 60 })), [400, "invalid_payload"], path);
    }
    for (const path of [SETTLE, OFF, FARE_OFF]) for (const body of [undefined, {}, [], { reason: WHY.slice(0, 4) }]) assert.deepEqual(said(await call(OPERATOR, path, body)), [400, "invalid_request"], path);
    none();
  });

  it("the operator is the one who signed in, and only the named fields are read", async () => {
    const claims = { operatorUserId: ADMIN, partyId: "x", currency: "EUR", outcome: "won", state: "won", evidence: {}, decisionId: "mine" };
    const off = await call(OPERATOR, OFF, { reason: WHY, paymentId: PAYMENT, amountMinor: 1000, seenMinor: 3600, ...claims }), lost = await call(OPERATOR, FARE_OFF, { reason: WHY, amountMinor: 60, ...claims }), debt = await call(OPERATOR, DEBT);
    assert.deepEqual([off.httpStatus, off.body["decisionId"], lost.httpStatus, lost.body["decisionId"], debt.httpStatus, debt.body["debtMinor"]], [200, "decision-2", 200, "decision-3", 200, 3600]);
    assert.deepEqual(asked.writeOff, [{ operatorUserId: OPERATOR, partyId: PARTY, currency: "USD", paymentId: PAYMENT, amountMinor: 1000, seenMinor: 3600, reason: WHY }]);
    assert.deepEqual(asked.fare, [{ operatorUserId: OPERATOR, fareId: FARE, disputeRef: "dp_1", amountMinor: 60, reason: WHY }]);
    assert.deepEqual(asked.debt, [{ partyId: PARTY, currency: "USD" }]);
    await call(OPERATOR, OFF, { reason: WHY, seenMinor: 3600, takeBack: true });
    assert.equal(asked.writeOff[1]!["amountMinor"], null);
  });

  it("a dispute is settled through its route by the provider's answer, whatever the body claims", async () => {
    const c = await contradicted("lost", "won"), path = SETTLE.replace(PAYMENT, c.id).replace("dp_1", c.dispute);
    const claims = { outcome: "lost", state: "lost", amountMinor: 1, evidence: { state: "lost" }, operatorUserId: ADMIN, feeGivenUpMinor: 0 };
    const first = await call(OPERATOR, path, { reason: WHY, ...claims });
    assert.deepEqual([...said(first), first.body["feeGivenUpMinor"]], [409, "fee_given_up", 800]);
    const done = await call(OPERATOR, path, { reason: WHY, acceptFeeLossMinor: 800, ...claims });
    assert.deepEqual([done.httpStatus, done.body["outcome"], done.body["state"], done.body["decisionId"]], [200, "won", "succeeded", "decision-1"]);
    assert.deepEqual([asked.settle.length, asked.settle[0]!["operatorUserId"], asked.settle[0]!["evidence"].state, asked.settle[0]!["evidence"].amountMinor], [1, OPERATOR, "won", 4400]);
  });
});
