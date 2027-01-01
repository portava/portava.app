/**
 * rabDuplicateDecisions.db.test.ts: a booking was paid twice, and Finance decides which payment counts
 * (fixtures/rabDuplicateDecisionsProposal.sql, duplicateDecisions.ts, duplicateResolution.ts, changeStore.ts).
 *
 *   Ana pays a Buddy USD 44.00 = 40.00 service + 4.00 tax, twice. Commission is 4.00, so 36.00 is the Buddy's, once.
 *
 * The proposal has no migration number. It is loaded here into a database of this suite's own, over the installed migrations.
 * The real Stripe adapter, production store and payout worker run on it; Stripe is the local simulator, which is not Stripe.
 * The rule exists twice, in SQL and in TypeScript: `standing` reads both at every step and they have to say the same.
 *
 * Synthetic people and integer minor units. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { workOutObligation } from "../../services/payments/bookingPayments/changeObligation.ts";
import { settleBookingChanges } from "../../services/payments/bookingPayments/changeRefunds.ts";
import { readRefunds } from "../../services/payments/bookingPayments/confirmedTransfers.ts";
import type { PaymentSliceDeps, SliceOutcome } from "../../services/payments/bookingPayments/deps.ts";
import { settleDispute, supabaseDisputeFinance, writeOffDebt } from "../../services/payments/bookingPayments/disputeReconciliation.ts";
import { duplicateStanding } from "../../services/payments/bookingPayments/duplicateDecisions.ts";
import { supabaseDuplicateFinance } from "./fixtures/changeStore.ts";
import { resolveDuplicatePayment, type DuplicateEvidence, type DuplicateFinance } from "../../services/payments/bookingPayments/duplicateResolution.ts";
import { reconcilePayout, supabasePayoutFinance } from "../../services/payments/bookingPayments/payoutReconciliation.ts";
import { giveUpFailedRefund, supabaseFailedRefundFinance } from "../../services/payments/bookingPayments/failedRefunds.ts";
import { refundPosition } from "../../services/payments/bookingPayments/refundAttempts.ts";
import { repeatRefund, requestBookingRefund } from "../../services/payments/bookingPayments/refunds.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import { UNRESOLVED } from "../helpers/disputeFixture.ts";
import type { StripeSimulator } from "../helpers/stripeSimulator.ts";
import { buddyWorld } from "./bookingOwnerBuddyWorld.ts";
import { bookingOwnerWorld } from "./bookingOwnerWorld.ts";
import { NET, financeProposalWorld, raised, type Earned, type FinanceWorld } from "./financeProposalWorld.ts";
import { HAVE_DB } from "./localDb.ts";

type Json = Record<string, any>;
const PROPOSAL = readFileSync(new URL("./fixtures/rabDuplicateDecisionsProposal.sql", import.meta.url), "utf8");
const WHY = "Compared both charges at Stripe";

// Stripe events use whole seconds. A failed refund wins a tie, so an early timer
// callback cannot be taken as evidence that the next success is newer.
async function nextProviderSecond(
  now = Date.now,
  sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
) {
  const boundary = (Math.floor(now() / 1000) + 1) * 1000;
  for (let wake = 0; wake < 5; wake++) {
    const remaining = boundary - now();
    if (remaining <= 0) return;
    await sleep(remaining);
  }
  assert.ok(now() >= boundary, "Stripe simulator clock did not reach the next second");
}

it("the refund clock checks the provider second after an early wake-up", { skip: !HAVE_DB }, async () => {
  let time = 1499;
  const waits: number[] = [];
  await nextProviderSecond(() => time, async (ms) => {
    waits.push(ms);
    time += waits.length === 1 ? ms - 1 : ms;
  });
  assert.deepEqual(waits, [501, 1]);
  assert.equal(time, 2000);
  await assert.rejects(nextProviderSecond(() => time, async () => {}), /clock did not reach/);
});

// Once on its own, and once with the five proposals of the capture and the price rules that are to be installed with it. Four of
// those belong to other work and are not on this branch: without them the second round skips, and says so.
const ALL = ["bookingMaterialChangeProposal", "bookingCaptureOutcomeProposal", "rabDuplicateDecisionsProposal", "rabChangeFinanceProposal", "bookingSupplementaryCaptureProposal", "bookingMaterialChangeFinanceLinkProposal"];
const at = (name: string) => new URL(`./fixtures/${name}.sql`, import.meta.url), missing = ALL.filter((name) => !existsSync(at(name)));

for (const all of [false, true]) describe(`Finance decides about a booking that was paid twice${all ? ", with the capture and the price rules installed" : ""}`, { skip: !HAVE_DB || (all && missing.length > 0 && `not on this branch: ${missing.join(", ")}`) }, () => {
  let f: FinanceWorld, w: FinanceWorld["w"], sim: StripeSimulator, deps: PaymentSliceDeps, finance: DuplicateFinance, fin: string, fin2: string;
  before(async () => {
    f = await financeProposalWorld(all ? ALL.map((name) => readFileSync(at(name), "utf8")) : [PROPOSAL]);
    ({ w, sim, deps, fin, fin2 } = f);
    finance = supabaseDuplicateFinance(f.bridge.client);
  });
  after(async () => { await f?.close(); });
  afterEach(() => f.checked());

  /** A Buddy with one paid booking, completed two months ago. */
  const earned = async (name: string) => f.completed(await f.paid(name));
  const again = (b: Earned, more: { tipMinor?: number } = {}) => f.again(b, more), refund = (b: Earned, id: string) => f.refund(b, id), refunded = (b: Earned, id: string, minor?: number) => f.refunded(b, id, minor);
  const deliver = () => f.deliver(), disputed = (id: string, minor?: number) => f.disputed(id, minor), planning = (back: number, ...payments: string[]) => f.planning(back, payments), payoutOf = (id: string) => f.payoutOf(id);
  const send = (id: string, by = deps) => f.send(id, by), payoutRow = (id: string) => f.payoutRow(id);

  const decide = (paymentId: string, replacesId: string | null = null, over: Json = {}) => resolveDuplicatePayment(deps, finance, { paymentId, replacesId, operatorUserId: fin, reason: WHY, ...over });
  const said = async (paymentId: string, replacesId: string | null = null, over: Json = {}) => { const r = await decide(paymentId, replacesId, over); return [r.httpStatus, r.body["error"] ?? r.body["outcome"]]; };
  const written = (b: Earned) => w.all<Json>(`SELECT d.id, d.kind, d.payment_id, d.replaces_id, d.operator_id, d.reason, d.currency, d.amount_minor::int AS minor, d.evidence, d.previous FROM public.rab_finance_decisions d
    JOIN public.rent_buddy_booking_payments p ON p.id=d.payment_id WHERE p.booking_id=$1 AND d.kind LIKE 'duplicate_%' ORDER BY d.recorded_at, d.id`, [b.booking]);
  const waits = (b: Earned) => w.one<boolean>("SELECT public.rab_second_payment_waits($1)", [b.booking]);
  /** Every payment row and refund of the booking, whole but for when the provider was last read: the command reads it again. */
  const money = (b: Earned) => w.all<Json>("SELECT to_jsonb(p)-'updated_at' #- '{last_snapshot,updatedAt}' AS payment, (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id) FROM public.rent_buddy_payment_refunds f WHERE f.booking_payment_id=p.id) AS refunds FROM public.rent_buddy_booking_payments p WHERE p.booking_id=$1 ORDER BY p.attempt_no", [b.booking]);
  /** Whether each payment counts for nothing, by the database's rule and by the program's. They have to agree. */
  async function standing(b: Earned, ...payments: string[]): Promise<string[]> {
    const all = await deps.store.listPaymentsForBooking(b.booking), decisions = await deps.duplicates!.forBooking(b.booking), transfers = await deps.transfers!.forBooking(b.booking); assert.ok(all.ok && decisions.ok && transfers.ok);
    const out: string[] = [];
    for (const id of payments) {
      const p = all.value.find((x) => x.id === id)!;
      const here = await duplicateStanding(deps.store, (of) => deps.store.listRefundsForPayment(of), p, all.value, decisions.value, transfers.value), there = await w.one<string>("SELECT public.rab_duplicate_standing($1)", [id]);
      assert.equal(there, here, "the database and the program say the same");
      out.push(here);
    }
    return out;
  }
  /** Stripe took this payment's last refund, and the bank turned it down after that. */
  const bounced = async (payment: string) => {
    const [r] = await w.all<Json>("SELECT id, refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 AND state='succeeded' ORDER BY created_at DESC LIMIT 1", [payment]);
    sim.control.settleRefund(r!["refund_ref"], "failed");
    await deliver();
    return r!["id"] as string;
  };
  /** Finance decides that this refund is not repeated, and how much of it the traveller was paid outside Stripe. */
  const givenUp = async (refundId: string, outside: number, minor = 4400, after: unknown = null) => { const r = await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,$3,$4,$5,$6)", [fin, refundId, minor, outside, WHY, after]); assert.equal(r["refused"], undefined, JSON.stringify(r)); };
  /** Stripe reports in a later second that this refund was made after all, and the charge counts it again. */
  const madeAfterAll = async (refundId: string) => {
    const ref = await w.one<string>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE id=$1", [refundId]);
    await nextProviderSecond();
    sim.control.settleRefund(ref, "succeeded");
    await deliver();
  };
  /** What Stripe was asked to pay this Buddy. */
  const asked = (b: Earned) => sim.requests.filter((r) => r.method === "POST" && r.path === "/v1/payouts" && r.headers["Stripe-Account"] === b.recipient).length;
  const TWICE = "booking_paid_twice";

  // ── one too many ───────────────────────────────────────────────────────────

  // The capture rules know that the later payment is a second one, so it can only stay in the place of the first (rabChangeFinance.db.test.ts).
  if (!all) it("a payment too many was refunded: the booking waits for Finance, and the Buddy is paid for it once after the decision", async () => {
    const b = await earned("one_too_many"), late = await again(b);
    assert.deepEqual([await waits(b), await planning(2, b.payment, late.id), await said(late.id), await said(b.payment)], [true, [TWICE, TWICE], [409, "money_not_back"], [409, "money_not_back"]]);
    await refunded(b, late.id);
    assert.deepEqual([await waits(b), await standing(b, b.payment, late.id), await planning(2, b.payment)], [true, ["undecided", "undecided"], [TWICE]], "the refund alone settles nothing");
    assert.deepEqual(await said(b.payment), [409, "money_not_back"], "the one that stays has its money");
    const before = await money(b), answer = await decide(late.id), [d, ...more] = await written(b);
    assert.deepEqual([answer.httpStatus, answer.body], [200, { decisionId: d!["id"], outcome: "duplicate_returned", paymentId: late.id, replacesId: late.id, writeOffTakenBackMinor: 0, replayed: false }]);
    assert.deepEqual([more, d!["kind"], d!["payment_id"], d!["replaces_id"], d!["operator_id"], d!["reason"], d!["currency"], d!["minor"]], [[], "duplicate_returned", late.id, null, fin, WHY, "USD", 0]);
    const { charge, lost, stays, refunds } = d!["evidence"];
    assert.deepEqual([charge.provider, charge.account, charge.intentRef, charge.currency, charge.livemode, charge.capturedMinor, charge.refundedMinor, lost, stays], ["stripe", b.recipient, late.ref, "USD", false, 4400, 4400, [], [b.payment]]);
    assert.ok(charge.requestIds.length > 0 && charge.requestIds.every((x: string) => x.startsWith("req_")), "Stripe's own request ids are kept");
    assert.deepEqual(refunds.map((r: Json) => [r["refundId"], r["amountMinor"]]), before[1]!["refunds"].map((r: Json) => [r["id"], 4400]));
    assert.deepEqual(d!["previous"].payments.map((p: Json) => [p["paymentId"], p["state"], p["capturedMinor"], p["refundedMinor"]]), [[b.payment, "succeeded", 4400, 0], [late.id, "refunded", 4400, 4400]]);
    assert.deepEqual([await money(b), await waits(b), await standing(b, b.payment, late.id)], [before, false, ["undecided", "settled"]], "both payments are as they were");
    const pressed = await decide(late.id);
    assert.deepEqual([pressed.body["decisionId"], pressed.body["replayed"], (await written(b)).length], [d!["id"], true, 1], "pressed twice, it is one decision");
    assert.deepEqual(await planning(2, b.payment), [null]);
    const payout = (await payoutOf(b.payment))!;
    assert.deepEqual([(await payoutRow(payout))["amount"], await send(payout), await send(payout), asked(b)], [NET, "requested", "skipped_requested", 1]);
  });

  it("a payment too many was refunded by hand at Stripe, and its event never came: the command books it, and Finance can decide", async () => {
    const b = await earned("by_hand"), late = await again(b);
    sim.control.refundByHand(late.ref, 4400);
    sim.control.deliveries();
    assert.deepEqual([await said(late.id), await standing(b, late.id), (await written(b)).map((d) => [d["evidence"].refunds, d["evidence"].charge.refundedMinor])], [[200, "duplicate_returned"], ["settled"], [[[], 4400]]], "the record says that no refund of ours did it");
  });

  // ── in the place of another ────────────────────────────────────────────────

  it("the first payment was lost in a dispute: the second one takes its place by Finance's decision only, and the case is Finance's again when the dispute turns", async () => {
    const b = await earned("lost_first"), { dispute, closes } = await disputed(b.payment);
    const late = await again(b);
    assert.deepEqual([await planning(2, late.id), await said(late.id, b.payment)], [[TWICE], [409, "dispute_open"]]);
    await closes("lost", 1);
    assert.deepEqual([await waits(b), await planning(2, late.id), await standing(b, b.payment)], [true, [TWICE], ["undecided"]], "the lost dispute alone settles nothing");
    const before = await money(b), first = await decide(late.id, b.payment), [d] = await written(b);
    assert.deepEqual([first.httpStatus, first.body["outcome"], first.body["decisionId"], d!["payment_id"], d!["replaces_id"], d!["evidence"].stays], [200, "duplicate_replacement", d!["id"], late.id, b.payment, [late.id]]);
    assert.deepEqual(d!["evidence"].lost, [{ disputeRef: dispute, amountMinor: 4400, updatedAt: before[0]!["payment"].disputes[dispute].accepted.updatedAt }]);
    assert.deepEqual([await money(b), await waits(b), await standing(b, b.payment, late.id)], [before, false, ["settled", "undecided"]]);
    assert.deepEqual(await w.all("SELECT public.rab_finance_duplicate_decision($1) AS a, public.rab_finance_duplicate_decision($2) AS b", [late.id, b.payment]), [{ a: { decision: d!["id"], outcome: "replacement", replaces: b.payment }, b: null }], "what the capture side is told");
    assert.deepEqual(await planning(2, late.id), [null]);
    const payout = (await payoutOf(late.id))!;
    assert.equal((await payoutRow(payout))["amount"], NET);

    // Stripe says something else now. Nothing is written about the decision, and it does not count any more.
    await closes("won", 2);
    assert.deepEqual([await standing(b, b.payment), await waits(b), await send(payout), asked(b), await planning(1, late.id)], [["reopened"], true, TWICE, 0, [TWICE]]);
    assert.equal(await w.one("SELECT public.rab_finance_duplicate_decision($1)", [late.id]), null);
    const settled = await settleDispute(deps, supabaseDisputeFinance(f.bridge.client), { paymentId: b.payment, disputeRef: dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor: 800 });
    assert.equal(settled.httpStatus, 200, JSON.stringify(settled.body));
    assert.deepEqual([await standing(b, b.payment), await planning(1, b.payment, late.id), await said(late.id, b.payment)], [["reopened"], [TWICE, TWICE], [409, "money_not_back"]], "both have money now");
    // Finance gives the second one back and decides anew. The old decision is still there, and still does not count.
    await refunded(b, late.id);
    assert.deepEqual([await waits(b), await said(late.id), await standing(b, b.payment, late.id), await waits(b)], [true, [200, "duplicate_returned"], ["undecided", "settled"], false], "the payment that had taken the place counts for nothing, so the first one counts again");
    assert.deepEqual((await written(b)).map((x) => [x["kind"], x["payment_id"]]), [["duplicate_replacement", late.id], ["duplicate_returned", late.id]]);
    assert.deepEqual([await planning(1, b.payment, late.id), (await payoutRow((await payoutOf(b.payment))!))["amount"]], [[null, null], NET + 800], "the first payment is paid out, with the 8.00 of its fee that Finance gave up when it settled the dispute");
  });

  it("a decision counts for the very loss it names: another amount, another report, a report that contradicts it or another outcome each ends it, in the database as in the program", async () => {
    const b = await earned("that_loss"), { dispute, closes } = await disputed(b.payment);
    await closes("lost", 1);
    const late = await again(b);
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    const was = (await money(b))[0]!["payment"].disputes, entry = was[dispute], { accepted } = entry;
    // Written past the program, one thing at a time: reports of Stripe change several of them at once.
    const put = async (disputes: Json) => { await w.db.query("SET session_replication_role=replica"); try { await w.db.query("UPDATE public.rent_buddy_booking_payments SET disputes=$2 WHERE id=$1", [b.payment, JSON.stringify(disputes)]); } finally { await w.db.query("RESET session_replication_role"); } };
    const later = new Date(Date.parse(accepted.updatedAt) + 1_000).toISOString();
    const others: Json[] = [{ accepted: { ...accepted, amountMinor: accepted.amountMinor - 1 } }, { accepted: { ...accepted, updatedAt: later } }, { accepted: { ...accepted, state: "won" } }, { reconcile: { ...accepted, state: "won", updatedAt: later, reason: "outcome_changed" } }];
    for (const change of others) {
      await put({ ...was, [dispute]: { ...entry, ...change } });
      assert.deepEqual([await standing(b, b.payment), await waits(b)], [["reopened"], true], JSON.stringify(change));
    }
    await put(was);
    assert.deepEqual([await standing(b, b.payment), await waits(b)], [["settled"], false]);
  });

  it("the first payment was refunded in part and the rest was lost: together they are all of it, and the decision names the loss", async () => {
    const b = await earned("part_and_loss");
    await refunded(b, b.payment, 1100);
    const { dispute, closes } = await disputed(b.payment);
    await closes("lost", 1);
    const late = await again(b), lost = await w.one<number>("SELECT (disputes->$2->'accepted'->>'amountMinor')::int FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment, dispute]);
    const answer = await said(late.id, b.payment);
    assert.deepEqual([answer, (await written(b))[0]?.["evidence"].lost.map((l: Json) => l["amountMinor"]), await standing(b, b.payment)], [[200, "duplicate_replacement"], [lost], ["settled"]]);
    assert.ok(lost + 1100 >= 4400);
  });

  it("three payments: each one that went back needs its own decision", async () => {
    const b = await earned("three"), second = await again(b), third = await again(b);
    await refunded(b, second.id);
    assert.deepEqual([await said(second.id), await waits(b)], [[200, "duplicate_returned"], true]);
    await refunded(b, b.payment);
    assert.deepEqual([await planning(2, third.id), await said(third.id, b.payment), await waits(b), await standing(b, b.payment, second.id, third.id)], [[TWICE], [200, "duplicate_replacement"], false, ["settled", "settled", "undecided"]]);
    assert.deepEqual([await said(second.id, b.payment), await said(third.id, second.id), await said(b.payment)], [[409, "already_decided"], [409, "already_decided"], [409, "already_decided"]], "one payment counts for nothing once, and one takes the place of one other");
    assert.deepEqual([await planning(2, third.id), (await written(b)).length], [[null], 2]);
  });

  if (!all) it("of three payments two are too many: what Finance says about one of them ends no older decision about the other, also not where two would stay", async () => {
    const b = await earned("three_again"), second = await again(b), stays = await again(b), all = [b.payment, second.id, stays.id];
    await refunded(b, b.payment);
    assert.deepEqual(await said(b.payment), [200, "duplicate_returned"]);
    await givenUp(await bounced(b.payment), 0);
    await refunded(b, second.id);
    assert.deepEqual([await said(second.id), (await written(b))[1]?.["evidence"].stays, await standing(b, ...all)], [[200, "duplicate_returned"], [b.payment, stays.id], ["reopened", "settled", "undecided"]], "two would stay, so it does not say that this one does");
    const { closes } = await disputed(b.payment);
    await closes("lost", 1);
    assert.deepEqual([await said(b.payment), (await written(b))[2]?.["evidence"].stays, await standing(b, ...all)], [[200, "duplicate_returned"], [stays.id], ["settled", "settled", "undecided"]]);
    await bounced(second.id);
    assert.deepEqual([await standing(b, ...all), await waits(b), await planning(1, stays.id)], [["settled", "reopened", "undecided"], true, [TWICE]], "another one stays, and not this one");
  });

  // ── what it refuses ────────────────────────────────────────────────────────

  /** What a careful reading of this payment is, to be altered. */
  async function reading(payment: string): Promise<{ seen: string; evidence: DuplicateEvidence }> {
    const [p] = await w.all<Json>("SELECT recipient_ref, intent_ref, amount_captured_minor::int AS took, amount_refunded_minor::int AS back, to_jsonb(updated_at)#>>'{}' AS seen FROM public.rent_buddy_booking_payments WHERE id=$1", [payment]);
    return { seen: p!["seen"], evidence: { provider: "stripe", account: p!["recipient_ref"], intentRef: p!["intent_ref"], currency: "USD", livemode: false, capturedMinor: p!["took"], refundedMinor: p!["back"], requestIds: ["req_1"], checkedAt: new Date().toISOString() } };
  }

  it("the database refuses what is not proven, and writes nothing", async () => {
    const b = await earned("refusals"), late = await again(b), single = await earned("single");
    await refunded(b, late.id);
    const { seen, evidence } = await reading(late.id);
    const ask = async (over: Json = {}, changed: Json = {}) => { const r = await finance.resolve({ operatorUserId: fin, paymentId: late.id, replacesId: null, reason: WHY, seen, ...over, evidence: { ...evidence, ...changed } as DuplicateEvidence }); assert.ok(r.ok, JSON.stringify(r)); return [r.value["refused"], r.value["why"]].filter(Boolean).join(":"); };
    const cases: [string, Json, Json?][] = [
      ["not_a_finance_operator", { operatorUserId: fin2 }], ["not_a_finance_operator", { operatorUserId: w.id.ana }], ["invalid_request", { reason: "  no  " }], ["invalid_request", { reason: "x".repeat(2001) }], ["invalid_request", { replacesId: late.id }],
      ["not_found", { paymentId: randomUUID() }], ["not_found", { replacesId: single.payment }], ["changed_since", { seen: new Date(Date.parse(seen) - 1).toISOString() }],
      ["evidence_differs", {}, { provider: "fake" }], ["evidence_differs", {}, { account: single.recipient }], ["evidence_differs", {}, { intentRef: "pi_other" }], ["evidence_differs", {}, { currency: "EUR" }], ["evidence_differs", {}, { livemode: true }], ["evidence_differs", {}, { requestIds: [] }],
      ["evidence_differs", {}, { capturedMinor: "all" }], ["evidence_differs", {}, { refundedMinor: null }], ["evidence_differs", {}, { checkedAt: "just now" }],
      ["not_conclusive:old_reading", {}, { checkedAt: new Date(Date.now() - 11 * 60_000).toISOString() }], ["not_conclusive:old_reading", {}, { checkedAt: new Date(Date.now() + 11 * 60_000).toISOString() }],
      ["not_booked_yet", {}, { refundedMinor: 4399 }], ["not_booked_yet", {}, { capturedMinor: 4401 }],
    ];
    for (const [why, over, changed] of cases) assert.equal(await ask(over, changed), why, JSON.stringify([over, changed]).slice(0, 200));
    assert.deepEqual([await written(b), await waits(b)], [[], true]);
    assert.equal(await ask(), "", "and the very same reading unaltered is taken");
    // The command says the same to a person, and tells nobody else anything about the money.
    assert.deepEqual([await said(late.id, null, { operatorUserId: fin2 }), await said(late.id, null, { reason: 7 }), await said(randomUUID()), await said(single.payment), await said(late.id, late.id)],
      [[403, "not_a_finance_operator"], [400, "invalid_request"], [404, "not_found"], [409, "not_a_duplicate"], [400, "invalid_request"]]);
    assert.equal((await written(b)).length, 1);
  });

  it("what stays has to be whole, at the same price, and no refund of what went may be open", async () => {
    const b = await earned("not_whole"), late = await again(b);
    await refunded(b, b.payment);
    await refunded(b, late.id, 100);
    assert.deepEqual(await said(late.id, b.payment), [409, "replacement_not_whole"]);
    const t = await earned("other_price"), tipped = await again(t, { tipMinor: 500 });
    await refunded(t, t.payment);
    assert.deepEqual(await said(tipped.id, t.payment), [409, "not_the_same_terms"]);
    const o = await earned("refund_open"), second = await again(o);
    sim.control.nextRefundIs("pending");
    await refund(o, second.id);
    await deliver();
    assert.deepEqual([await said(second.id), await standing(o, second.id)], [[409, "refund_open"], ["undecided"]]);
    assert.deepEqual([await written(b), await written(t), await written(o)], [[], [], []]);
  });

  for (const lowersCharge of [true, false]) it(`a refund fails at the bank after the decision, and Stripe's total ${lowersCharge ? "is lowered" : "still counts it"}: the hold is back by itself, and it cannot be decided again meanwhile`, async () => {
    const b = await earned(lowersCharge ? "bounced" : "bounced_counted"), late = await again(b);
    await refunded(b, late.id);
    assert.deepEqual([await said(late.id), await waits(b)], [[200, "duplicate_returned"], false]);
    assert.deepEqual(await planning(2, b.payment), [null]);
    const payout = (await payoutOf(b.payment))!, ref = await w.one<string>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [late.id]);
    sim.control.settleRefund(ref, "failed", { lowersCharge });
    await deliver();
    assert.deepEqual([await standing(b, late.id), await waits(b), await send(payout), asked(b)], [["reopened"], true, TWICE, 0]);
    assert.deepEqual([await planning(1, b.payment), (await said(late.id))[0], (await written(b)).length], [[TWICE], 409, 1], "and it cannot be decided again while the money is here");
  });


  /** What Portava had returned of its fee with a refund that failed stays with the Buddy, as after every failed refund that Finance gives up. */
  const FEE = 800;

  it("the payment that was one too many has its money again, because the refund failed, and now it is the one that stays: what was decided before that is over", async () => {
    const b = await earned("stays_after_all"), late = await again(b);
    await refunded(b, late.id);
    assert.deepEqual([await said(late.id), await standing(b, b.payment, late.id)], [[200, "duplicate_returned"], ["undecided", "settled"]]);
    const failed = await bounced(late.id);
    assert.deepEqual([await standing(b, b.payment, late.id), await waits(b)], [["undecided", "reopened"], true]);
    await refunded(b, b.payment);
    assert.deepEqual(await said(late.id, b.payment), [409, "replacement_not_whole"], "that refund is still owed");
    await givenUp(failed, 0);
    assert.deepEqual([await said(late.id, b.payment), await standing(b, b.payment, late.id), await waits(b)], [[200, "duplicate_replacement"], ["settled", "undecided"], false]);
    // It is over only as long as the new decision holds.
    const second = await bounced(b.payment);
    assert.deepEqual([await standing(b, b.payment, late.id), await waits(b), await planning(1, b.payment, late.id)], [["reopened", "reopened"], true, ["refund_failed", TWICE]]);
    const payment = await deps.store.listPaymentsForBooking(b.booking), rows = await deps.store.listRefundsForPayment(b.payment); assert.ok(payment.ok && rows.ok);
    assert.equal((await repeatRefund(deps, payment.value.find((p) => p.id === b.payment)!, rows.value.find((r) => r.id === second)!)).httpStatus, 202);
    await deliver();
    assert.deepEqual([await standing(b, b.payment, late.id), await planning(1, late.id), (await payoutRow((await payoutOf(late.id))!))["amount"]], [["settled", "undecided"], [null], NET + FEE]);
    assert.equal((await written(b)).length, 2, "both decisions stay on record");
  });

  it("the payment that took the place was returned, and that refund fails: Finance decides again, although no other payment is left to decide about", async () => {
    const b = await earned("place_again"), { closes } = await disputed(b.payment);
    await closes("lost", 1);
    const late = await again(b);
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    await refunded(b, late.id);
    assert.deepEqual([await said(late.id), await standing(b, b.payment, late.id)], [[200, "duplicate_returned"], ["undecided", "settled"]], "the one it stood for counts again");
    await givenUp(await bounced(late.id), 0);
    assert.deepEqual([await standing(b, b.payment, late.id), await waits(b), await planning(1, late.id)], [["settled", "reopened"], true, [TWICE]], "it was to be gone, and is not");
    assert.deepEqual([await said(late.id, b.payment), (await written(b)).length], [[200, "duplicate_replacement"], 3], "decided again, and not answered with the old decision");
    assert.deepEqual([await standing(b, b.payment, late.id), await waits(b), await planning(1, late.id), await f.payable(b)], [["settled", "undecided"], false, [null], NET + FEE]);
  });

  it("Finance had already paid the second payment back outside Stripe: it cannot stay as a whole one", async () => {
    const b = await earned("paid_back_outside"), late = await again(b);
    await refunded(b, late.id);
    await givenUp(await bounced(late.id), 4400);
    await refunded(b, b.payment);
    assert.deepEqual([await said(late.id, b.payment), await waits(b), (await written(b)).length], [[409, "replacement_not_whole"], true, 0]);
    const o = await earned("on_its_way"), going = await again(o);
    await refunded(o, o.payment);
    sim.control.nextRefundIs("pending");
    await refund(o, going.id);
    assert.deepEqual(await said(going.id, o.payment), [409, "replacement_not_whole"], "Stripe has not finished that refund");
  });

  // ── paid back by bank transfer ─────────────────────────────────────────────

  /** A payment too many whose refund bounced, and Finance entered that Ana got this much of it by bank transfer. */
  async function paidByTransfer(name: string, outside = 4400): Promise<{ b: Earned; late: { id: string; ref: string }; refund: string }> {
    const b = await earned(name), late = await again(b);
    await refunded(b, late.id);
    const refund = await bounced(late.id);
    await givenUp(refund, outside);
    return { b, late, refund };
  }
  const transfersOf = (b: Earned) => w.all<Json>(`SELECT d.id, d.kind, d.payment_id, d.refund_id, d.operator_id, d.reason, d.currency, d.amount_minor::int AS minor, d.evidence, d.previous FROM public.rab_finance_decisions d
    JOIN public.rent_buddy_booking_payments p ON p.id=d.payment_id WHERE p.booking_id=$1 AND (d.kind LIKE 'transfer_%' OR d.kind LIKE 'refund_%' AND d.kind<>'refund_not_repeated') ORDER BY d.recorded_at, d.id`, [b.booking]);
  const confirmed = (id: string) => w.one<number>("SELECT public.rab_confirmed_outside($1)::int", [id]);

  it("the refund of a payment too many bounced and it was repaid by bank transfer: that counts once Finance has confirmed the transfer, and the Buddy is paid for the booking once", async () => {
    const { b, late, refund } = await paidByTransfer("bank_transfer");
    const answers = [];
    for (const [paymentId, replacesId] of [[late.id, null], [b.payment, null], [late.id, b.payment], [b.payment, late.id]] as const) answers.push(await decide(paymentId, replacesId));
    assert.deepEqual(answers.map((r) => [r.httpStatus, r.body["error"]]), [[409, "transfer_not_confirmed"], [409, all ? "replacement_required" : "money_not_back"], [409, "replacement_not_whole"], [409, "transfer_not_confirmed"]]);
    assert.deepEqual([await waits(b), (await written(b)).length, await planning(2, b.payment, late.id), await confirmed(late.id)], [true, 0, [TWICE, "transfer_not_confirmed"], 0], "what somebody entered settles nothing");
    const before = await money(b), day = new Date().toISOString().slice(0, 10), r = await f.transfer(refund, 4400, { reference: " tr 2026-0815 " }), [d, ...more] = await transfersOf(b);
    assert.deepEqual([r.httpStatus, r.body], [200, { decisionId: d!["id"], refundId: refund, paymentId: late.id, confirmedMinor: 4400, leftToConfirmMinor: 0, currency: "USD", replayed: false }]);
    assert.deepEqual([more, d!["kind"], d!["payment_id"], d!["refund_id"], d!["operator_id"], d!["reason"], d!["currency"], d!["minor"]], [[], "transfer_confirmed", late.id, refund, fin, "Seen on the bank statement", "USD", 0]);
    assert.deepEqual([{ ...d!["evidence"], closedBy: null }, d!["previous"]], [{ amountMinor: 4400, reference: "TR2026-0815", paidOn: day, closedBy: null }, { paidOutsideMinor: 4400, confirmedMinor: 0, capturedMinor: 4400, refundedMinor: 0, payoutId: null }]);
    assert.ok(d!["evidence"].closedBy, "and which decision had closed the refund");
    assert.deepEqual([await money(b), await waits(b), await standing(b, late.id), await planning(2, late.id)], [before, true, ["undecided"], ["not_settled"]], "no payment is changed, the transfer alone settles nothing, and nothing of it is the Buddy's any more");
    assert.deepEqual([await said(late.id), await standing(b, b.payment, late.id), await waits(b)], [[200, "duplicate_returned"], ["undecided", "settled"], false]);
    assert.deepEqual((await written(b))[0]!["evidence"].transfers, [{ decisionId: d!["id"], refundId: refund, reference: "TR2026-0815", amountMinor: 4400 }], "the decision names the transfer it relies on");
    assert.deepEqual(await planning(2, b.payment, late.id), [null, "not_settled"]);
    const payout = (await payoutOf(b.payment))!;
    assert.deepEqual([(await payoutRow(payout))["amount"], await send(payout), await balance(b), asked(b)], [NET, "requested", 0, 1]);
  });

  it("the first payment was repaid by bank transfer: once that is confirmed, the second one takes its place", async () => {
    const b = await earned("transfer_replaced"), late = await again(b);
    await refunded(b, b.payment);
    const refund = await bounced(b.payment);
    await givenUp(refund, 4400);
    assert.deepEqual(await said(late.id, b.payment), [409, "transfer_not_confirmed"]);
    assert.equal((await f.transfer(refund, 4400)).httpStatus, 200);
    assert.deepEqual([await said(late.id, b.payment), await standing(b, b.payment, late.id), await waits(b), await planning(2, late.id, b.payment)], [[200, "duplicate_replacement"], ["settled", "undecided"], false, [null, "not_settled"]]);
    assert.equal((await payoutRow((await payoutOf(late.id))!))["amount"], NET);
  });

  it("the bank sent the transfer back after Finance had decided: the booking waits again, nothing of it is released, and another transfer ends that", async () => {
    const { b, late, refund } = await paidByTransfer("came_back"), sent = await f.transfer(refund, 4400);
    assert.deepEqual([await said(late.id), await planning(2, b.payment)], [[200, "duplicate_returned"], [null]]);
    const payout = (await payoutOf(b.payment))!, id = String(sent.body["decisionId"]);
    const back = await f.transferBack(id);
    assert.deepEqual([back.httpStatus, back.body["takenBackMinor"], back.body["replayed"], back.body["paymentId"]], [200, 4400, false, late.id]);
    assert.deepEqual([(await f.transferBack(id)).body["decisionId"], (await f.transferBack(id)).body["replayed"], (await transfersOf(b)).map((d) => d["kind"])], [back.body["decisionId"], true, ["transfer_confirmed", "transfer_taken_back"]], "pressed again, it is one record");
    assert.deepEqual([await confirmed(late.id), await standing(b, late.id), await waits(b), await send(payout), asked(b)], [0, ["reopened"], true, TWICE, 0]);
    assert.deepEqual([await planning(1, late.id), await said(late.id)], [["not_settled"], [409, "transfer_not_confirmed"]], "Ana is still owed that money, so it stays kept back");
    assert.equal((await f.transfer(refund, 4400)).httpStatus, 200, "sent once more");
    assert.deepEqual([await said(late.id), await standing(b, late.id), await waits(b), (await written(b)).length, await balance(b)], [[200, "duplicate_returned"], ["settled"], false, 1, 0], "the decision on record holds again");
  });

  it("who may confirm a transfer, and what for: no more than was entered, one reference once, and a day that can be", async () => {
    const { b, refund } = await paidByTransfer("confirm_rules", 4000), o = await paidByTransfer("confirm_other");
    const open = await earned("confirm_open"), twice = await again(open);
    await refunded(open, twice.id);
    const live = await w.one<string>("SELECT id FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [twice.id]);
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10), refusedBy = async (id: string, minor: number, over: Json = {}) => { const r = await f.transfer(id, minor, over); return [r.httpStatus, r.body["error"]]; };
    assert.deepEqual(await Promise.all([
      refusedBy(refund, 4000, { operatorUserId: fin2 }), refusedBy(refund, 4000, { reason: "no" }), refusedBy(refund, 0), refusedBy(refund, 10.5), refusedBy(refund, 4000, { reference: "A 1" }), refusedBy(refund, 4000, { paidOn: "2026-02-30" }), refusedBy(refund, 4000, { paidOn: null }),
      refusedBy(refund, 4000, { currency: "" }), refusedBy(refund, 4000, { currency: null }), refusedBy(refund, 4000, { currency: "EUR" }),
      refusedBy(randomUUID(), 4000), refusedBy(live, 100), refusedBy(refund, 4001), refusedBy(refund, 4000, { paidOn: day(-3) }), refusedBy(refund, 4000, { paidOn: day(3) }),
    ]), [[403, "not_a_finance_operator"], [400, "invalid_request"], [400, "invalid_request"], [400, "invalid_request"], [400, "invalid_request"], [400, "invalid_request"], [400, "invalid_request"],
      [400, "invalid_request"], [400, "invalid_request"], [409, "currency_differs"],
      [404, "not_found"], [409, "refund_not_failed"], [409, "more_than_recorded"], [409, "day_does_not_fit"], [409, "day_does_not_fit"]]);
    await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [b.user]);
    try { assert.deepEqual(await refusedBy(refund, 4000, { operatorUserId: b.user }), [403, "own_booking"]); } finally { await w.db.query("DELETE FROM public.rab_finance_operators WHERE user_id=$1", [b.user]); }
    assert.deepEqual(await transfersOf(b), [], "nothing was written");
    // In two parts, pressed twice, and typed another way.
    const first = await f.transfer(refund, 1500, { reference: "PART-ONE" }), again_ = await f.transfer(refund, 1500, { reference: "part- one" });
    assert.deepEqual([first.body["leftToConfirmMinor"], again_.body["replayed"], again_.body["decisionId"]], [2500, true, first.body["decisionId"]]);
    // One transfer for two refunds: only one of them counts it, and nothing changes for the other.
    const everything = async () => JSON.stringify([await money(b), await transfersOf(b), await listed(refund), await money(o.b), await transfersOf(o.b), await listed(o.refund), await balance(o.b)]), untouched = await everything();
    assert.deepEqual([await refusedBy(refund, 1000, { reference: "PART-ONE" }), await refusedBy(o.refund, 1500, { reference: "PART-ONE" }), await refusedBy(refund, 2501)], [[409, "transfer_already_used"], [409, "transfer_already_used"], [409, "more_than_recorded"]]);
    assert.equal(await everything(), untouched);
    assert.match(String((await f.transfer(o.refund, 1500, { reference: "PART-ONE" })).body["message"]), /pay each refund with a transfer of its own/);
    assert.deepEqual([(await f.transfer(refund, 2500)).httpStatus, (await transfersOf(b)).length], [200, 2]);
    // 4.00 of the 44.00 never went back, so it is not a payment that is gone.
    const r = await decide(o.late.id), part = await decide((await w.one<string>("SELECT booking_payment_id FROM public.rent_buddy_payment_refunds WHERE id=$1", [refund])));
    assert.deepEqual([r.body["error"], part.body["error"], part.body["leftMinor"]], ["transfer_not_confirmed", "money_not_back", 400]);
    const own = String(first.body["decisionId"]);
    assert.deepEqual([(await f.transferBack(own, { operatorUserId: fin2 })).httpStatus, (await f.transferBack(own, { reason: "no" })).httpStatus, (await f.transferBack(randomUUID())).httpStatus], [403, 400, 404]);
    const inside = ["rab_transfer_claims(text)", "rab_transfers_moved(uuid,jsonb)", "rab_full_refunds(uuid)"];
    for (const role of ["anon", "authenticated"]) for (const fn of ["rab_confirm_transfer(uuid,uuid,bigint,text,text,date,text,uuid)", "rab_settle_made_refund(uuid,uuid,uuid,bigint,text,text)", "rab_take_back_transfer(uuid,uuid,text)", "rab_reopen_refund(uuid,uuid,uuid,text)", "rab_confirmed_outside(uuid)", "rab_transfers(uuid)", "rab_booking_transfers(uuid)", "rab_unconfirmed_transfers()", "rab_kept_for_transfers(uuid)", ...inside, "rab_twice_standing(uuid)", "rab_refund_short(rent_buddy_booking_payments)"])
      assert.equal(await w.one(`SELECT has_function_privilege('${role}','public.${fn}','EXECUTE')`), false, `${role} ${fn}`);
    for (const fn of ["rab_confirmed_outside(uuid)", "rab_transfers(uuid)", ...inside]) assert.equal(await w.one(`SELECT has_function_privilege('service_role','public.${fn}','EXECUTE')`), false, `the server does not call ${fn}`);
    assert.equal(await w.one("SELECT public.rab_confirmed_outside($1)::int", [randomUUID()]), 0, "no such payment");
  });

  it("two people confirm at the same moment: one transfer counts for one refund, and never for more than was entered", async () => {
    const x = await paidByTransfer("race_one"), y = await paidByTransfer("race_two"), reference = `SAME-${randomUUID().slice(0, 8)}`;
    const both = await Promise.all([x, y].map(({ refund }) => f.transfer(refund, 4400, { reference })));
    assert.deepEqual([both.map((r) => r.httpStatus).sort(), (await confirmed(x.late.id)) + (await confirmed(y.late.id))], [[200, 409], 4400]);
    const z = await paidByTransfer("race_three"), parts = await Promise.all([1, 2, 3, 4].map(() => f.transfer(z.refund, 1500)));
    assert.deepEqual([parts.map((r) => r.httpStatus).sort(), await confirmed(z.late.id)], [[200, 200, 409, 409], 3000]);
    const id = String(parts.find((r) => r.httpStatus === 200)!.body["decisionId"]), backs = await Promise.all([1, 2, 3].map(() => f.transferBack(id)));
    assert.deepEqual([new Set(backs.map((r) => r.body["decisionId"])).size, backs.filter((r) => r.body["replayed"] === false).length, await confirmed(z.late.id)], [1, 1, 1500]);
  });

  /** What the report says about a refund that was closed as paid outside Stripe, and what the server counts for the booking. */
  const listed = async (refund: string) => (await w.all<Json>("SELECT finding, minor::int AS minor FROM public.rab_loss_findings() WHERE record=$1", [refund])).map((x) => [x["finding"], x["minor"]]);
  const counted = async (b: Earned) => { const r = await deps.transfers!.forBooking(b.booking); assert.ok(r.ok); return r.value.map((t) => [t.refundId, t.amountMinor]); };
  const closedAs = async (id: string) => Object.values((await w.all<Json>("SELECT not_repeated_by, given_up_minor::int, paid_outside_minor::int, given_up_by_hand_minor::int FROM public.rent_buddy_payment_refunds WHERE id=$1", [id]))[0]!);

  it("a transfer that nobody has confirmed is on Finance's report for what is open, and again when it came back", async () => {
    const { b, late, refund } = await paidByTransfer("listed"), open = () => w.all<Json>("SELECT payment_id, booking_id, currency, entered_minor::int AS entered, confirmed_minor::int AS confirmed, open_minor::int AS open, closed_by FROM public.rab_unconfirmed_transfers() WHERE refund_id=$1", [refund]);
    const [by] = await closedAs(refund), row = (confirmed: number) => [{ payment_id: late.id, booking_id: b.booking, currency: "USD", entered: 4400, confirmed, open: 4400 - confirmed, closed_by: by }];
    assert.deepEqual([await listed(refund), await open(), await counted(b)], [[["transfer_not_confirmed", 4400]], row(0), []]);
    const part = await f.transfer(refund, 1500);
    assert.deepEqual([await listed(refund), await open(), await counted(b)], [[["transfer_not_confirmed", 2900]], row(1500), [[refund, 1500]]]);
    assert.equal((await f.transfer(refund, 2900)).httpStatus, 200);
    assert.deepEqual([await listed(refund), await open(), (await counted(b)).length], [[], [], 2]);
    assert.equal((await f.transferBack(String(part.body["decisionId"]))).httpStatus, 200);
    assert.deepEqual([await listed(refund), await counted(b)], [[["transfer_not_confirmed", 1500]], [[refund, 2900]]]);
    assert.deepEqual((await w.all<Json>("SELECT finding FROM public.rab_payout_findings() WHERE record IN ($1,$2)", [refund, late.id])), [], "it does not keep the payouts from being switched on");
  });

  it("nobody had paid the traveller outside Stripe: Finance opens the refund again, its money is held, and it is sent once more", async () => {
    const { b, late, refund } = await paidByTransfer("never_sent"), [by] = await closedAs(refund) as [string], back = () => w.one<number>("SELECT amount_refunded_minor::int FROM public.rent_buddy_booking_payments WHERE id=$1", [late.id]);
    const again_ = async () => { const p = await deps.store.listPaymentsForBooking(b.booking), r = await deps.store.listRefundsForPayment(late.id); assert.ok(p.ok && r.ok); return repeatRefund(deps, p.value.find((x) => x.id === late.id)!, r.value.find((x) => x.id === refund)!); };
    assert.notEqual((await again_()).httpStatus, 202, "closed, it is not asked for again");
    const no = async (over: Json) => { const r = await f.reopened(refund, over); return [r.httpStatus, r.body["error"]]; };
    assert.deepEqual([await no({ operatorUserId: fin2 }), await no({ reason: "no" }), await no({ closedBy: randomUUID() }), await no({ refundId: randomUUID() })], [[403, "not_a_finance_operator"], [400, "invalid_request"], [409, "not_the_last_decision"], [404, "not_found"]]);
    const sent = await f.transfer(refund, 1500);
    assert.deepEqual(await no({}), [409, "transfer_confirmed"], "a part of it is confirmed");
    assert.equal((await f.transferBack(String(sent.body["decisionId"]))).httpStatus, 200);
    const kept = () => w.one<number>("SELECT public.rab_kept_for_transfers($1)::int", [late.id]);
    assert.ok((await kept())! > 0, "it came back, and its part stays kept from the Buddy until this is settled");
    const paid = async () => (await money(b)).map((x) => x["payment"]), before = await paid(), presses = await Promise.all([1, 2, 3].map(() => f.reopened(refund, { closedBy: by })));
    assert.deepEqual([presses.map((r) => r.httpStatus), new Set(presses.map((r) => r.body["decisionId"])).size, presses.filter((r) => r.body["replayed"] === false).length], [[200, 200, 200], 1, 1], JSON.stringify(presses));
    const d = (await transfersOf(b)).at(-1)!;
    assert.deepEqual([d["kind"], d["payment_id"], d["refund_id"], d["operator_id"], d["reason"], d["minor"], d["evidence"], d["previous"]], ["refund_open_again", late.id, refund, fin, "Entered by mistake", 0, { closedBy: by, paidOutsideMinor: 4400 },
      { givenUpMinor: 4400, paidOutsideMinor: 4400, coveredByHandMinor: 0, state: "failed", refundedMinor: 0, payoutId: null }]);
    assert.deepEqual([await closedAs(refund), await paid(), await listed(refund), await w.one("SELECT public.rab_refund_owed(p)::int FROM public.rent_buddy_booking_payments p WHERE p.id=$1", [late.id])], [[null, null, null, null], before, [], 4400], "owed as before it was closed");
    assert.equal(await kept(), 0, "held for the refund that is owed again, and not a second time for the transfer");
    assert.deepEqual([(await f.transfer(refund, 4400)).body["error"], await decide(late.id).then((r) => r.body["error"]), await waits(b)], ["nothing_paid_outside", "refund_open", true]);
    const presses_ = await Promise.all([again_(), again_()]);
    await deliver();
    assert.deepEqual([presses_.some((r) => r.httpStatus === 202), await back(), sim.requests.filter((r) => r.method === "POST" && r.path === "/v1/refunds" && Object.values(r.formMap).includes(late.ref)).length], [true, 4400, 2], "the one that failed, and one more");
    assert.deepEqual([(await f.reopened(refund, { closedBy: by })).body["replayed"], await said(late.id), await waits(b), await planning(2, b.payment)], [true, [200, "duplicate_returned"], false, [null]], "the same command again changes nothing");
    assert.equal((await payoutRow((await payoutOf(b.payment))!))["amount"], NET);
  });

  it("only that decision opens a refund again: no writer clears what Finance wrote, and one opened by mistake is closed again", async () => {
    const { b, late, refund } = await paidByTransfer("cleared"), clear = "UPDATE public.rent_buddy_payment_refunds SET not_repeated_by=NULL,given_up_minor=NULL,paid_outside_minor=NULL,given_up_by_hand_minor=NULL WHERE id=$1";
    await assert.rejects(w.db.query(clear, [refund]), { code: "RB409" });
    const opened = await f.reopened(refund);
    assert.equal(opened.httpStatus, 200);
    await givenUp(refund, 4400, 4400, opened.body["decisionId"]);
    await assert.rejects(w.db.query(clear, [refund]), { code: "RB409" }, "that was the decision about the one before");
    assert.equal((await f.transfer(refund, 4400)).httpStatus, 200);
    assert.deepEqual([await confirmed(late.id), await said(late.id), await waits(b)], [4400, [200, "duplicate_returned"], false]);
    const none = await earned("closed_for_nothing"), extra = await again(none);
    await refunded(none, extra.id);
    const given = await bounced(extra.id);
    await givenUp(given, 0);
    assert.deepEqual((await f.reopened(given)).body["error"], "nothing_paid_outside", "Finance gave that one up, and nobody said that anything was paid");
  });

  it("refunds, lost disputes and transfers never bring back more than the payment took", async () => {
    const b = await earned("too_much"), refund = (await refunded(b, b.payment, 4000), await bounced(b.payment));
    await givenUp(refund, 4000, 4000);
    await (await disputed(b.payment, 1000)).closes("lost", 1);
    const r = await f.transfer(refund, 4000);
    assert.deepEqual([r.httpStatus, r.body["error"], r.body["leftMinor"], await confirmed(b.payment)], [409, "more_than_the_payment", 3400, 0]);
    assert.deepEqual([(await f.transfer(refund, 3400)).httpStatus, await confirmed(b.payment), await listed(refund)], [200, 3400, [["transfer_not_confirmed", 600]]]);
  });

  /** 11.00 of the payment, or this much, was to go back. The bank turned it down, and Finance enters that Ana got it by bank transfer. */
  async function entered(name: string, minor = 1100): Promise<{ b: Earned; refund: string }> {
    const b = await earned(name);
    await refunded(b, b.payment, minor);
    const refund = await bounced(b.payment);
    await givenUp(refund, minor, minor);
    return { b, refund };
  }
  const WAITS = "transfer_not_confirmed";
  /** A server from before the records of transfers: it plans such a payment as 4393 had it, and the database has to stop it. */
  const older = (): PaymentSliceDeps => { const { transfers: _, ...rest } = deps; return rest; };
  const plannedByOlder = async (...payments: string[]): Promise<string> => { assert.deepEqual(await f.planning(2, payments, older()), payments.map(() => null)); return (await payoutOf(payments[0]!))!; };
  /** The payment's payout, planned and sent now: its amount, what the Buddy's balance has beside it, and how often Stripe was asked in all. */
  const paidNow = async (b: Earned, payment = b.payment, back = 2) => {
    assert.deepEqual(await planning(back, payment), [null], f.trouble());
    const payout = (await payoutOf(payment))!, result = await send(payout);
    return [result, (await payoutRow(payout))["amount"], await balance(b), asked(b)];
  };

  for (const how of ["Finance confirms it", "Finance opens the refund again"] as const) it(`a bank transfer was entered and nobody has confirmed it: the Buddy is not paid for that booking, and for their others as always, until ${how}`, async () => {
    const { b, refund } = await entered(`waits_${how.slice(8, 13).trim()}`), other = await f.completed(await f.another(b));
    assert.deepEqual([await planning(2, b.payment, other.payment), await payoutOf(b.payment), await listed(refund)], [[WAITS, null], null, [[WAITS, 1100]]]);
    const first = (await payoutOf(other.payment))!;
    assert.deepEqual([await send(first), (await payoutRow(first))["amount"], await balance(b), asked(b)], ["requested", NET, 0, 1], f.trouble());
    if (how === "Finance confirms it") {
      const part = await f.transfer(refund, 400);
      assert.deepEqual([part.httpStatus, await planning(2, b.payment), await listed(refund)], [200, [WAITS], [[WAITS, 700]]], "a part of it is not enough");
      assert.equal((await f.transfer(refund, 700)).httpStatus, 200);
      assert.deepEqual([await listed(refund), await paidNow(b, b.payment, 1)], [[], ["requested", NET - 900, 0, 2]], f.trouble()); // with the next month's: this one has left
      // The bank sends a part back after the payout has left: Ana is owed it again, and the Buddy was paid without it already.
      assert.equal((await f.transferBack(String(part.body["decisionId"]))).httpStatus, 200);
      assert.deepEqual([await balance(b), await listed(refund)], [0, [[WAITS, 400]]]);
    } else {
      assert.equal((await f.reopened(refund)).httpStatus, 200);
      assert.deepEqual([await planning(2, b.payment), await listed(refund)], [["refund_failed"], []], "from here it is a refund that is owed, as any other");
      const p = await deps.store.listPaymentsForBooking(b.booking), r = await deps.store.listRefundsForPayment(b.payment); assert.ok(p.ok && r.ok);
      assert.equal((await repeatRefund(deps, p.value[0]!, r.value.find((x) => x.id === refund)!)).httpStatus, 202);
      await deliver();
      assert.deepEqual(await paidNow(b, b.payment, 1), ["requested", NET - 900, 0, 2], f.trouble());
    }
    assert.deepEqual([await send((await payoutOf(b.payment))!), asked(b)], ["skipped_requested", 2], "once");
  });

  it("an older server planned the payment together with another booking: the database refuses the payout, nothing leaves, and the other booking is paid without it", async () => {
    for (const by of ["the older server", "this one"] as const) {
      const { b, refund } = await entered(`older_${by.slice(4, 9).trim()}`), other = await f.completed(await f.another(b)), payout = await plannedByOlder(b.payment, other.payment);
      assert.equal((await payoutRow(payout))["amount"], NET + 200 + NET);
      assert.equal(await raised(w.db.query("UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded', updated_at=now() WHERE id=$1", [payout])), WAITS);
      assert.deepEqual([await send(payout, by === "this one" ? deps : older()), asked(b), (await payoutRow(payout))["state"], await payoutOf(b.payment), await payoutOf(other.payment)], [WAITS, 0, "carried_forward", null, null], f.trouble());
      // That server plans both together again, as often as it runs, and is refused each time: the other booking waits as well until a server that knows of transfers plans it.
      if (by === "the older server") assert.deepEqual([await send(await plannedByOlder(b.payment, other.payment), older()), asked(b), await payoutOf(other.payment)], [WAITS, 0, null], f.trouble());
      assert.deepEqual([await planning(2, b.payment, other.payment), await listed(refund)], [[WAITS, null], [[WAITS, 1100]]]);
      const next = (await payoutOf(other.payment))!;
      assert.deepEqual([await send(next), (await payoutRow(next))["amount"], await balance(b), asked(b)], ["requested", NET, 0, 1], f.trouble());
    }
  });

  it("a transfer is confirmed at the same moment as a payout leaves that an older server had planned: it leaves with less, or not at all and the next one does", async () => {
    for (const [i, by] of [deps, older(), deps, older()].entries()) {
      const { b, refund } = await entered(`race_${i}`), payout = await plannedByOlder(b.payment), confirm = () => f.transfer(refund, 1100);
      const [sent, result] = i < 2 ? await Promise.all([confirm(), send(payout, by)]) : (await Promise.all([send(payout, by), confirm()])).reverse() as [SliceOutcome, unknown];
      assert.equal(sent.httpStatus, 200);
      if (result === "requested") { assert.deepEqual([(await payoutRow(payout))["amount"], await balance(b), asked(b)], [NET - 900, 0, 1], f.trouble()); continue; }
      assert.ok([WAITS, "transfer_not_counted"].includes(String(result)) && asked(b) === 0, JSON.stringify([i, result]));
      if (await payoutOf(b.payment)) assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"], await balance(b), asked(b)], ["requested", NET - 900, 0, 1], f.trouble());
      else assert.deepEqual(await paidNow(b), ["requested", NET - 900, 0, 1], f.trouble());
    }
  });

  it("the entry is made at the same moment as the payout leaves: it does not leave", async () => {
    for (const [i, by] of [deps, older(), deps, older()].entries()) {
      const { b, refund } = await entered(`entry_race_${i}`), payout = await plannedByOlder(b.payment);
      const opened = await f.reopened(refund), enters = () => givenUp(refund, 1100, 1100, opened.body["decisionId"]);
      assert.equal(opened.httpStatus, 200);
      const [result] = i < 2 ? await Promise.all([send(payout, by), enters()]) : (await Promise.all([enters(), send(payout, by)])).reverse();
      assert.ok(["refund_failed", WAITS].includes(String(result)), JSON.stringify([i, result]));
      assert.deepEqual([asked(b), await payoutOf(b.payment), await planning(2, b.payment), await listed(refund)], [0, null, [WAITS], [[WAITS, 1100]]], f.trouble());
    }
  });

  for (const when of ["after the payout was marked and before the last look at it", "while Stripe is being asked for the payout"] as const) it(`the refund bounces and the transfer is entered ${when}`, async () => {
    const b = await earned(`entry_${when.slice(0, 5)}`), early = when.startsWith("after");
    await refunded(b, b.payment, 1100);
    assert.deepEqual(await planning(2, b.payment), [null]);
    const payout = (await payoutOf(b.payment))!;
    let refund = "";
    const enters = async () => { if (!refund) { refund = "now"; refund = await bounced(b.payment); await givenUp(refund, 1100, 1100); } };
    if (early) {
      const { transitionPayout } = deps.store, store: PaymentSliceDeps["store"] = { ...deps.store, async transitionPayout(...a) { const r = await transitionPayout.apply(deps.store, a); assert.ok(r.ok); await enters(); return r; } };
      assert.deepEqual([await send(payout, { ...deps, store }), asked(b), (await payoutRow(payout))["state"]], [WAITS, 0, "planned"]);
      // The next run lets the payment go, and after that it waits as any other.
      assert.deepEqual([await send(payout), asked(b), await planning(2, b.payment)], [WAITS, 0, [WAITS]], f.trouble());
      assert.equal((await f.transfer(refund, 1100)).httpStatus, 200);
      assert.deepEqual(await paidNow(b), ["requested", NET - 900, 0, 1], f.trouble());
      return;
    }
    f.through(async (r) => { if (r.method === "POST" && r.path === "/v1/payouts") await enters(); return sim.transport(r); });
    try { assert.equal(await send(payout), "requested"); } finally { f.through(null); }
    assert.deepEqual([(await payoutRow(payout))["amount"], await balance(b), await listed(refund)], [NET - 900, 0, [[WAITS, 1100]]], "it had left without the 11.00, and they wait");
    assert.deepEqual([(await f.transfer(refund, 1100)).httpStatus, await balance(b), asked(b)], [200, 0, 1]);
  });

  it("a refund is opened again while its transfer is confirmed: one of the two stands, and the other changes nothing", async () => {
    for (const [i, first] of (["the opening", "the transfer", "the opening", "the transfer"] as const).entries()) {
      const { b, late, refund } = await paidByTransfer(`open_or_sent_${i}`), [by] = await closedAs(refund) as [string];
      const open = () => f.reopened(refund, { closedBy: by }), confirm = () => f.transfer(refund, 4400);
      const [opened, sent] = first === "the opening" ? await Promise.all([open(), confirm()]) : (await Promise.all([confirm(), open()])).reverse() as [SliceOutcome, SliceOutcome];
      const won = opened.httpStatus === 200, stands = async () => [(await transfersOf(b)).map((d) => d["kind"]), await confirmed(late.id), (await closedAs(refund))[0], await listed(refund)];
      assert.deepEqual([opened.body["error"], sent.httpStatus, sent.body["error"]], won ? [undefined, 409, "nothing_paid_outside"] : ["transfer_confirmed", 200, undefined], JSON.stringify([first, opened, sent]));
      assert.deepEqual(await stands(), won ? [["refund_open_again"], 0, null, []] : [["transfer_confirmed"], 4400, by, []]);
      assert.deepEqual(await said(late.id), won ? [409, "refund_open"] : [200, "duplicate_returned"]);
      assert.equal(await waits(b), won);
    }
  });

  it("a refund is opened again at the same moment as a payout leaves that an older server had planned: Ana gets it once, and the Buddy keeps nothing of it", async () => {
    for (const [i, by] of [deps, older(), deps, older()].entries()) {
      const { b, refund } = await entered(`open_race_${i}`), payout = await plannedByOlder(b.payment), read = async () => { const p = await deps.store.listPaymentsForBooking(b.booking), r = await deps.store.listRefundsForPayment(b.payment); assert.ok(p.ok && r.ok); return [p.value[0]!, r.value.find((x) => x.id === refund)!] as const; };
      const ref = (await read())[0].intentRef!, refunds = () => sim.requests.filter((r) => r.method === "POST" && r.path === "/v1/refunds" && Object.values(r.formMap).includes(ref)).length, before = refunds();
      const [result, opened] = i < 2 ? await Promise.all([send(payout, by), f.reopened(refund)]) : (await Promise.all([f.reopened(refund), send(payout, by)])).reverse() as [unknown, SliceOutcome];
      assert.ok(opened.httpStatus === 200 && [WAITS, "refund_failed"].includes(String(result)), JSON.stringify([i, result, opened.body]));
      // Opened just before the older server marks the payout: its last look stops it, and its next run takes the plan back (see below).
      if (i % 2 && result === "refund_failed" && await payoutOf(b.payment)) assert.equal(await send(payout, by), "refund_failed");
      assert.deepEqual([asked(b), await payoutOf(b.payment), await balance(b)], [0, null, 0], f.trouble());
      const once = await repeatRefund(deps, ...(await read()));
      await deliver();
      assert.deepEqual([once.httpStatus, refunds() - before, await paidNow(b)], [202, 1, ["requested", NET - 900, 0, 1]], f.trouble());
    }
  });

  it("the same, exactly between the older server's first look and its mark: its last look stops the payout, nothing is sent, and its next run takes the plan back", async () => {
    const { b, refund } = await entered("open_before_mark"), payout = await plannedByOlder(b.payment), old = older();
    let opened: SliceOutcome | null = null;
    const by: PaymentSliceDeps = { ...old, store: { ...old.store, async transitionPayout(...x: Parameters<typeof old.store.transitionPayout>) { opened ??= await f.reopened(refund); return old.store.transitionPayout(...x); } } };
    assert.deepEqual([await send(payout, by), (opened as SliceOutcome | null)?.httpStatus, asked(b), (await payoutRow(payout))["state"], (await payoutRow(payout))["failure_code"]], ["refund_failed", 200, 0, "planned", null], f.trouble());
    assert.deepEqual([await send(payout, old), await payoutOf(b.payment), asked(b)], ["refund_failed", null, 0], f.trouble());
    assert.equal((await askAgain(b, b.payment, refund)).httpStatus, 202);
    await deliver();
    assert.deepEqual(await paidNow(b), ["requested", NET - 900, 0, 1], f.trouble());
  });

  /** 11.00 of the payment went back, the Buddy was paid what was left of it, and then that refund bounced. Finance enters that Ana got it by transfer. */
  async function bouncedAfterPayout(name: string): Promise<{ b: Earned; refund: string }> {
    const b = await earned(name);
    await refunded(b, b.payment, 1100);
    await w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-interval '1 month', dispute_window_expires_at=dispute_window_expires_at-interval '1 month' WHERE id=$1", [b.booking]);
    assert.deepEqual(await planning(3, b.payment), [null]);
    const payout = (await payoutOf(b.payment))!;
    assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"]], ["requested", NET - 900], f.trouble());
    await arrives(payout);
    const refund = await bounced(b.payment);
    await givenUp(refund, 1100, 1100);
    return { b, refund };
  }

  const alreadyPaid = (refund: string) => w.all<Json>("SELECT open_minor::int AS open, already_paid_out AS paid FROM public.rab_unconfirmed_transfers() WHERE refund_id=$1", [refund]);

  for (const kind of ["", ", in a payout that does not say what it paid for each payment"]) it(`the refund bounced after the Buddy had been paid the rest: the 11.00 on their balance wait for the confirmation, and are not theirs once it is there, nor when that came back${kind}`, async () => {
    const { b, refund } = await bouncedAfterPayout(`after_payout${kind && "_old"}`), other = await f.completed(await f.another(b)), first = (await payoutOf(b.payment))!;
    if (kind) await w.db.query("SET session_replication_role=replica").then(() => w.db.query("UPDATE public.rent_buddy_monthly_payouts SET refunds_counted=NULL WHERE id=$1", [first])).finally(() => w.db.query("RESET session_replication_role"));
    assert.deepEqual([await balance(b), await alreadyPaid(refund), (await payoutRow(first))["state"]], [0, [{ open: 1100, paid: true }], "paid"], "nothing is asked back, and Finance sees that the Buddy was paid before");
    assert.deepEqual(await paidNow(b, other.payment), ["requested", NET, 0, 2], f.trouble());
    const sent = await f.transfer(refund, 1100);
    assert.deepEqual([sent.httpStatus, await balance(b), await alreadyPaid(refund)], [200, 0, []]);
    await f.transferBack(String(sent.body["decisionId"]));
    assert.deepEqual([await balance(b), await alreadyPaid(refund)], [0, [{ open: 1100, paid: true }]], "Ana is owed it again");
    // Nobody has paid her: the refund is sent once more, from what came back.
    assert.equal((await f.reopened(refund)).httpStatus, 200);
    const p = await deps.store.listPaymentsForBooking(b.booking), r = await deps.store.listRefundsForPayment(b.payment); assert.ok(p.ok && r.ok);
    assert.equal((await repeatRefund(deps, p.value[0]!, r.value.find((x) => x.id === refund)!)).httpStatus, 202);
    await deliver();
    assert.deepEqual([await balance(b), await alreadyPaid(refund)], [0, []], f.trouble());
  });

  for (const gone of [false, true]) it(`only what came back to that payment waits${gone ? ", and nothing once it has gone back by hand" : ""}: what the Buddy owes or gets for other bookings counts meanwhile as it does after the confirmation`, async () => {
    const { b, refund } = await bouncedAfterPayout(gone ? "gone_by_hand" : "others_count"), intent = (payment: string) => w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [payment]);
    if (gone) { sim.control.refundByHand(await intent(b.payment), 1100); await deliver(); }
    const owes = await f.completed(await f.another(b)), gets = await f.completed(await f.another(b)), { closes } = await disputed(gets.payment, 1000);
    assert.deepEqual(await planning(2, owes.payment, gets.payment), [null, null]);
    const payout = (await payoutOf(owes.payment))!, was = (await payoutRow(payout))["amount"] as number;
    assert.ok(was < 2 * NET, "10.00 are in dispute");
    assert.equal(await send(payout), "requested", f.trouble());
    await arrives(payout);
    assert.equal(await balance(b), 0);
    await closes("won", 1);
    assert.equal(await balance(b), 2 * NET - was, "the dispute was won, and that is the Buddy's");
    // And more than that is taken back by hand.
    sim.control.refundByHand(await intent(owes.payment), 2200);
    await deliver();
    const left = await balance(b);
    assert.ok(left < 0, `${left}`);
    if (!gone) assert.deepEqual([(await f.transfer(refund, 1100)).httpStatus, await balance(b)], [200, left]);
  });

  /** The booking was completed that much earlier, so that it is paid out in a month of its own. */
  const earlier = (b: Earned, months: number) => w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-make_interval(months=>$2), dispute_window_expires_at=dispute_window_expires_at-make_interval(months=>$2) WHERE id=$1", [b.booking, months]);
  /** What a payout noted for each payment when it left (4394), and that this is all it paid. */
  const noted = async (payout: string) => {
    const [o] = await w.all<Json>("SELECT amount_minor::int AS amount, settled FROM public.rent_buddy_monthly_payouts WHERE id=$1", [payout]), of = o!["settled"] as Record<string, number>;
    assert.equal(Object.values(of).reduce((n, x) => n + x, 0), o!["amount"], JSON.stringify(of));
    return of;
  };
  const short = async (b: Earned) => (await w.all<Json>("SELECT payment_id, short_minor::int AS minor FROM public.rab_charge_shortfalls($1,'USD')", [await party(b)])).map((x) => [x["payment_id"], x["minor"]]);
  /** The Buddy's payouts as they were before 4394: they do not say what they settled. */
  const beforeSettled = async (b: Earned) => { await w.db.query("SET session_replication_role=replica"); try { await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET refunds_counted=NULL, settled=NULL WHERE recipient_party_id=$1", [await party(b)]); } finally { await w.db.query("RESET session_replication_role"); } };
  const credited = async (b: Earned) => JSON.stringify(await w.one("SELECT public.rab_payout_credits()")).includes(await party(b));

  for (const old of [false, true]) it(`the payment was paid out, then lost in a dispute, and that came off the next payout. Only then its refund bounces, and is entered as paid by transfer: what came back waits${old ? ", also where the payouts do not say what they settled" : ""}`, async () => {
    const b = await earned(`lost_first_${old}`), next = await f.completed(await f.another(b)), last = await f.completed(await f.another(b));
    await earlier(b, 2);
    await earlier(next, 1);
    await refunded(b, b.payment, 1100);
    assert.deepEqual(await paidNow(b, b.payment, 4), ["requested", NET - 900, 0, 1], f.trouble());
    await arrives((await payoutOf(b.payment))!);
    await (await disputed(b.payment, 3300)).closes("lost", 1);
    assert.deepEqual([await balance(b), await paidNow(b, next.payment, 3)], [900 - NET, ["requested", 900, 0, 2]], f.trouble());
    const payout = (await payoutOf(next.payment))!;
    await arrives(payout);
    assert.deepEqual(await noted(payout), { [b.payment]: 900 - NET, [next.payment]: NET });
    if (old) await beforeSettled(b);
    const refund = await bounced(b.payment);
    await givenUp(refund, 1100, 1100);
    assert.deepEqual([await balance(b), await credited(b), await alreadyPaid(refund)], [0, false, [{ open: 1100, paid: true }]], "nobody has confirmed the transfer");
    assert.deepEqual(await paidNow(b, last.payment), ["requested", NET, 0, 3], f.trouble());
    assert.deepEqual([(await f.transfer(refund, 1100)).httpStatus, await balance(b), await credited(b)], [200, 0, false], "and it is not the Buddy's after that");
  });

  it("the same, and the refund bounces before that next payout: what came back counts against what the payment owes, is never paid out as money, and comes off as well once the transfer is confirmed", async () => {
    const b = await earned("lost_and_bounced"), next = await f.completed(await f.another(b)), last = await f.completed(await f.another(b));
    await earlier(b, 2);
    await earlier(next, 1);
    await refunded(b, b.payment, 1100);
    assert.deepEqual(await paidNow(b, b.payment, 4), ["requested", NET - 900, 0, 1], f.trouble());
    await arrives((await payoutOf(b.payment))!);
    await (await disputed(b.payment, 3300)).closes("lost", 1);
    const refund = await bounced(b.payment);
    await givenUp(refund, 1100, 1100);
    assert.deepEqual([await balance(b), await credited(b), await short(b)], [900 - NET + 1100, false, [[b.payment, NET - 900 - 1100]]]);
    assert.deepEqual(await paidNow(b, next.payment, 3), ["requested", NET - 1600, 0, 2], f.trouble());
    await noted((await payoutOf(next.payment))!);
    assert.deepEqual([(await f.transfer(refund, 1100)).httpStatus, await balance(b)], [200, -1100]);
    assert.deepEqual(await paidNow(b, last.payment), ["requested", NET - 1100, 0, 3], f.trouble());
  });

  it("payouts that do not say what they settled, and Finance had written off what the Buddy owed for another booking: that is no debt any more, so what came back waits in full", async () => {
    const b = await earned("given_up_before");
    await earlier(b, 3);
    assert.deepEqual(await paidNow(b, b.payment, 5), ["requested", NET, 0, 1], f.trouble());
    await arrives((await payoutOf(b.payment))!);
    await (await disputed(b.payment)).closes("lost", 1);
    assert.deepEqual([await writtenOff(b), await balance(b)], [[200, undefined], 0]);
    const later = await f.completed(await f.another(b));
    await earlier(later, 1);
    await refunded(later, later.payment, 1100);
    assert.deepEqual((await paidNow(later, later.payment, 3)).slice(0, 3), ["requested", NET - 900, 0], f.trouble());
    await arrives((await payoutOf(later.payment))!);
    await beforeSettled(b);
    const refund = await bounced(later.payment);
    await givenUp(refund, 1100, 1100);
    assert.deepEqual([await balance(b), await credited(b), await alreadyPaid(refund)], [0, false, [{ open: 1100, paid: true }]], "nobody has confirmed the transfer");
  });

  // A named limit: only where a payout is from before 4394, and only up to what the Buddy owes for another booking.
  for (const says of [true, false]) it(`the Buddy owes for another booking, and the payouts ${says ? "say what they settled: nothing that was entered leaves" : "do not say what they settled: what was entered can leave as far as that debt goes, and comes off again"} once the transfer is confirmed`, async () => {
    const b = await earned(`beside_a_debt_${says}`);
    await earlier(b, 3);
    await refunded(b, b.payment, 1100);
    assert.deepEqual((await paidNow(b, b.payment, 5)).slice(0, 3), ["requested", NET - 900, 0], f.trouble());
    await arrives((await payoutOf(b.payment))!);
    const lost = await f.completed(await f.another(b));
    await earlier(lost, 1);
    assert.deepEqual((await paidNow(lost, lost.payment, 3)).slice(0, 3), ["requested", NET, 0], f.trouble());
    await arrives((await payoutOf(lost.payment))!);
    if (!says) await beforeSettled(b);
    await (await disputed(lost.payment)).closes("lost", 1);
    const refund = await bounced(b.payment);
    await givenUp(refund, 1100, 1100);
    const next = await f.completed(await f.another(b)), early = says ? 0 : 1100;
    assert.equal(await balance(b), early - NET);
    const planned = await planning(2, next.payment), payout = await payoutOf(next.payment);
    assert.deepEqual([planned, payout && (await payoutRow(payout))["amount"]], says ? [[null], null] : [[null], early], f.trouble());
    if (payout) assert.equal(await send(payout), "requested", f.trouble());
    assert.equal((await f.transfer(refund, 1100)).httpStatus, 200);
    // 36.00 are owed for the lost booking, and the next one brought 36.00.
    assert.equal((await balance(b)) + (says ? NET : 0) + early, 0);
  });

  it("what waits is no other booking's: the next payout notes only what it paid, and what the Buddy owes for that booking later is listed and written off for that one, before the confirmation and after it", async () => {
    const { b, refund } = await bouncedAfterPayout("noted"), other = await f.completed(await f.another(b));
    assert.deepEqual(await paidNow(b, other.payment), ["requested", NET, 0, 2], f.trouble());
    const payout = (await payoutOf(other.payment))!;
    assert.deepEqual(await noted(payout), { [other.payment]: NET }, "the 11.00 of the first payment were not paid with it");
    await arrives(payout);
    // Later 22.00 of the other booking are refunded by hand.
    sim.control.refundByHand(await w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [other.payment]), 2200);
    await deliver();
    const owes = -(await balance(b));
    assert.ok(owes > 0, `${owes}`);
    assert.deepEqual([await short(b), await writtenOff(b, 100, b.payment, owes)], [[[other.payment, owes]], [409, "not_this_charge"]], "while the transfer waits");
    assert.deepEqual([(await f.transfer(refund, 1100)).httpStatus, await balance(b), await short(b), await writtenOff(b, 100, b.payment, owes)], [200, -owes, [[other.payment, owes]], [409, "not_this_charge"]], "and once it is confirmed");
    // The journal does not know of the transfer (a confirmation books nothing), so for now no more is written off than it has as a debt.
    assert.deepEqual([await writtenOff(b, owes, other.payment, owes), await writtenOff(b, owes - 1100, other.payment, owes), await balance(b), await short(b)], [[409, "journal_differs"], [200, undefined], -1100, [[other.payment, 1100]]]);
  });

  // ── Stripe reports a closed refund as made after all ───────────────────────

  const net = (id: string) => w.one<number>("SELECT (amount_captured_minor-platform_fee_collected_minor-amount_refunded_minor+platform_fee_refunded_minor)::int FROM public.rent_buddy_booking_payments WHERE id=$1", [id]);
  /** What a charge still owes the traveller, in the database's figures and in the program's. */
  async function position(b: Earned, payment: string): Promise<Record<string, number>> {
    const p = await deps.store.listPaymentsForBooking(b.booking), r = await readRefunds(deps, { id: payment, bookingId: b.booking }); assert.ok(p.ok && r.ok);
    const here = refundPosition(p.value.find((x) => x.id === payment)!, r.value), [there] = await w.all<Json>("SELECT owed_minor::int, open_minor::int, again_minor::int, unexplained_minor::int, unclear_minor::int FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_refund_position(p) WHERE p.id=$1", [payment]);
    assert.deepEqual(Object.values(there!), [here.owedMinor, here.openMinor, here.againMinor, here.unexplainedMinor, here.unclearMinor], "the database and the program say the same");
    return { owed: here.owedMinor, unclear: here.unclearMinor };
  }

  for (const arrived of [false, true]) it(`the refund was made after all, and Ana ${arrived ? "had got the transfer as well: that is on record for Finance, and" : "had never got a transfer:"} it counts once, and the Buddy is paid for the booking once`, async () => {
    const { b, late, refund } = await paidByTransfer(`made_${arrived}`), [by] = await closedAs(refund) as [string], reference = `ARRIVED-${b.booking}`.toUpperCase();
    if (arrived) assert.equal((await f.transfer(refund, 4400, { reference })).httpStatus, 200);
    assert.deepEqual([(await f.settledMade(refund, 0)).body["error"]], ["refund_not_made"]);
    await madeAfterAll(refund);
    assert.deepEqual([await listed(refund), await position(b, late.id), await confirmed(late.id), await counted(b), await w.one("SELECT public.rab_kept_for_transfers($1)::int", [late.id])], [[["closed_refund_made", 4400]], { owed: 0, unclear: 0 }, 0, [], 0], "the refund counts, and no transfer beside it");
    assert.deepEqual((await w.all<Json>("SELECT finding FROM public.rab_payout_findings() WHERE record IN ($1,$2)", [refund, late.id])), [], "it does not keep the payouts from being switched on");
    // The other ways out are for a refund that failed.
    assert.deepEqual([(await f.transfer(refund, 4400)).body["error"], (await f.reopened(refund)).body["error"], (await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,4400,4400,$3,$4)", [fin, refund, WHY, by]))["refused"]], ["refund_not_failed", "refund_not_failed", "refund_not_failed"]);
    // The Buddy waits for nothing of it.
    assert.deepEqual([await said(late.id), await waits(b), await planning(2, b.payment)], [[200, "duplicate_returned"], false, [null]]);
    const no = async (twice: unknown, over: Json = {}) => { const r = await f.settledMade(refund, twice as number, over); return [r.httpStatus, r.body["error"]]; }, right = arrived ? 4400 : 0;
    assert.deepEqual([await no(right, { operatorUserId: fin2 }), await no(right, { reason: "no" }), await no(-1), await no(1.5), await no(null), await no(4401), await no(right, { closedBy: randomUUID() }), await no(right, { refundId: randomUUID(), closedBy: by })],
      [[403, "not_a_finance_operator"], [400, "invalid_request"], [400, "invalid_request"], [400, "invalid_request"], [400, "invalid_request"], [409, "more_than_entered"], [409, "not_the_last_decision"], [404, "not_found"]]);
    if (arrived) assert.deepEqual(await no(4399), [409, "transfer_confirmed"], "Finance has seen it arrive");
    assert.deepEqual(await listed(refund), [["closed_refund_made", 4400]], "nothing was written");
    const before = await balance(b), presses = await Promise.all([1, 2, 3].map(() => f.settledMade(refund, right, { closedBy: by }))), d = (await transfersOf(b)).at(-1)!;
    assert.deepEqual([presses.map((r) => r.httpStatus), new Set(presses.map((r) => r.body["decisionId"])).size, presses.filter((r) => r.body["replayed"] === false).length], [[200, 200, 200], 1, 1], JSON.stringify(presses));
    assert.deepEqual([d["kind"], d["payment_id"], d["refund_id"], d["operator_id"], d["reason"], d["minor"], { ...d["evidence"], refundRef: null }, d["previous"].confirmedMinor], ["refund_made_after_all", late.id, refund, fin, "Looked at the bank statement", 0, { closedBy: by, paidOutsideMinor: 4400, twiceMinor: right, transfers: arrived ? { [reference]: 4400 } : {}, movedMinor: 0, refundRef: null }, right]);
    assert.deepEqual([await no(right === 0 ? 1 : 0, { closedBy: by }), await listed(refund), await closedAs(refund), await position(b, late.id), await balance(b), await standing(b, late.id), await waits(b)], [[409, "already_settled"], [], [null, null, null, null], { owed: 0, unclear: 0 }, before, ["settled"], false]);
    const payout = (await payoutOf(b.payment))!;
    assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"], await balance(b)], ["requested", NET, 0], f.trouble());
  });

  it("nobody settles that for a booking of their own", async () => {
    const { b, refund } = await paidByTransfer("made_own");
    await madeAfterAll(refund);
    await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [b.user]);
    try { assert.equal((await f.settledMade(refund, 0, { operatorUserId: b.user })).body["error"], "own_booking"); } finally { await w.db.query("DELETE FROM public.rab_finance_operators WHERE user_id=$1", [b.user]); }
    assert.deepEqual(await listed(refund), [["closed_refund_made", 4400]]);
  });

  it("one refund was made after all, and another one of the same payment failed: Ana is owed that one, nothing more is sent beside the entry than is left, and the Buddy is not paid it", async () => {
    const { b, refund } = await entered("made_beside"), support = (minor: number, requestKey: string) => requestBookingRefund(deps, { bookingId: b.booking, paymentId: b.payment, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor: minor, requestKey });
    await madeAfterAll(refund);
    assert.equal((await support(1100, "something-else")).httpStatus, 202);
    await deliver();
    const other = await w.one<string>("SELECT id FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 AND id<>$2", [b.payment, refund]);
    sim.control.settleRefund(await w.one<string>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE id=$1", [other]), "failed");
    await deliver();
    assert.deepEqual([await position(b, b.payment), await planning(2, b.payment), await listed(refund)], [{ owed: 1100, unclear: 0 }, ["refund_failed"], [["closed_refund_made", 1100]]]);
    // 33.00 are left of the payment, and Ana may have 11.00 of them already.
    const most = await support(2300, "too-much");
    assert.deepEqual([most.httpStatus, most.body["leftMinor"]], [409, 2200], JSON.stringify(most.body));
    assert.equal((await f.settledMade(refund, 0)).httpStatus, 200);
    assert.deepEqual([await position(b, b.payment), await planning(2, b.payment)], [{ owed: 1100, unclear: 0 }, ["refund_failed"]], "that one is still owed");
    // Finance closes that one, and support asks for it anew.
    await givenUp(other, 0, 1100);
    assert.equal((await support(1100, "in-its-place")).httpStatus, 202);
    await deliver();
    assert.deepEqual([await position(b, b.payment), await net(b.payment), await paidNow(b)], [{ owed: 0, unclear: 0 }, 1800, ["requested", 1800, 0, 1]], f.trouble());
  });

  it("the refund was made after all and then failed again: its entry counts as before while Finance has not settled it, and is over once it has", async () => {
    for (const settledBefore of [false, true]) {
      const { b, late, refund } = await paidByTransfer(`made_and_failed_${settledBefore}`), sent = await f.transfer(refund, 4400, { reference: `LAST-${settledBefore}` });
      await madeAfterAll(refund);
      const settled = settledBefore ? await f.settledMade(refund, 4400) : null;
      sim.control.settleRefund(await w.one<string>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE id=$1", [refund]), "failed");
      await deliver();
      if (!settled) { assert.deepEqual([await position(b, late.id), await confirmed(late.id), await listed(refund), await said(late.id)], [{ owed: 0, unclear: 0 }, 4400, [], [200, "duplicate_returned"]]); continue; }
      assert.deepEqual([await position(b, late.id), await confirmed(late.id), await said(late.id)], [{ owed: 4400, unclear: 0 }, 0, [409, "refund_open"]]);
      // Finance closes it once more, for the transfer that did arrive, and names what it has seen.
      const again_ = await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,4400,4400,$3)", [fin, refund, WHY]);
      assert.deepEqual(again_, { refused: "opened_again", decisionId: settled.body["decisionId"] });
      await givenUp(refund, 4400, 4400, settled.body["decisionId"]);
      const same = { reference: `LAST-${settledBefore}` }, once = await f.transfer(refund, 4400, same);
      assert.deepEqual([once.httpStatus, once.body["error"], once.body["decisionId"]], [409, "taken_back_since", settled.body["decisionId"]]);
      const r = await f.transfer(refund, 4400, { ...same, afterDecisionId: settled.body["decisionId"] });
      assert.deepEqual([r.httpStatus, r.body["decisionId"] === sent.body["decisionId"], await confirmed(late.id), await said(late.id)], [200, false, 4400, [200, "duplicate_returned"]]);
    }
  });

  /** The first request of a refund, that many days ago. */
  const askedBefore = (refund: string, days: number) => w.db.query("UPDATE public.rent_buddy_payment_refunds SET created_at=created_at-make_interval(days=>$2) WHERE id=$1", [refund, days]), day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  /** Support asks once more for this refund that failed. */
  const askAgain = async (b: Earned, payment: string, refund: string) => {
    const p = await deps.store.listPaymentsForBooking(b.booking), r = await deps.store.listRefundsForPayment(payment); assert.ok(p.ok && r.ok);
    return repeatRefund(deps, p.value.find((x) => x.id === payment)!, r.value.find((x) => x.id === refund)!);
  };
  const sentRefunds = () => sim.requests.filter((r) => r.method === "POST" && r.path === "/v1/refunds").length;
  const settleRef = async (refund: string, as: "failed" | "succeeded") => { sim.control.settleRefund(await w.one<string>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE id=$1", [refund]), as); await deliver(); };

  it("Finance paid by transfer, and only then the refund was asked for once more and failed again: the day of the transfer counts from the first request, also for another refund that the transfer is confirmed for later", async () => {
    const b = await earned("asked_again_after");
    await refunded(b, b.payment, 1100);
    const first = await bounced(b.payment);
    await askedBefore(first, 10);
    assert.equal((await askAgain(b, b.payment, first)).httpStatus, 202);
    await deliver();
    const second = await bounced(b.payment);
    assert.notEqual(second, first);
    await givenUp(second, 1100, 1100);
    const on = async (ago: number, refund = second, reference = "TR-BETWEEN", over: Json = {}) => { const r = await f.transfer(refund, 1100, { paidOn: day(ago), reference, ...over }); return [r.httpStatus, r.body["error"] ?? r.body["leftToConfirmMinor"]]; };
    assert.deepEqual([await on(12), await planning(2, b.payment), await on(6)], [[409, "day_does_not_fit"], [WAITS], [200, 0]]);
    // It had been entered for the wrong refund: the same transfer counts for one that was asked for only today.
    const [d] = await transfersOf(b);
    assert.equal((await f.transferBack(d!["id"])).httpStatus, 200);
    assert.equal((await f.reopened(second)).httpStatus, 200);
    assert.equal((await requestBookingRefund(deps, { bookingId: b.booking, paymentId: b.payment, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "of-today" })).httpStatus, 202);
    await deliver();
    const today = await bounced(b.payment);
    await givenUp(today, 1100, 1100);
    assert.deepEqual([await on(6, today, "TR-ANOTHER"), await on(12, today), await on(6, today)], [[409, "day_does_not_fit"], [409, "day_does_not_fit"], [200, 0]]);
  });

  for (const minor of [4400, 1100]) it(`Ana has ${minor / 100}.00 twice, by the refund that was made after all and by the transfer, and then the bank turns that refund down as well: nothing is sent again until Finance has said what became of the transfer`, async () => {
    const { b, late, refund } = minor === 4400 ? await paidByTransfer(`twice_${minor}`) : await (async () => { const x = await entered(`twice_${minor}`); return { ...x, late: { id: x.b.payment } }; })();
    assert.equal((await f.transfer(refund, minor)).httpStatus, 200);
    await madeAfterAll(refund);
    const settled = String((await f.settledMade(refund, minor)).body["decisionId"]);
    await settleRef(refund, "failed");
    const before = sentRefunds(), anew = (key: string, amountMinor: number) => requestBookingRefund(deps, { bookingId: b.booking, paymentId: late.id, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor, requestKey: key });
    const same = await askAgain(b, late.id, refund), other = await anew("all-that-is-left", 4400), repeated = await anew(`back-${late.id}-${minor}`, minor);
    assert.deepEqual([sentRefunds() - before, same.httpStatus, same.body["error"], same.body["hadMinor"], other.body["error"], repeated.body["error"]], [0, 409, "refund_had_twice", minor, "amount_exceeds_refundable", "refund_had_twice"], JSON.stringify([same.body, other.body, repeated.body]));
    assert.deepEqual([await listed(refund), await position(b, late.id)], [[["failed_refund_had_twice", minor]], { owed: minor, unclear: 0 }], "the report names the amount, and the refund is Finance's");
    assert.deepEqual(await backWith(late.id), { refunded: 0, outside: 0, left: 4400 }, "nothing of it counts as back until Finance has closed it with the transfer");
    // A server that does not know of it is stopped by the database.
    const older = { ...deps }; delete (older as { transfers?: unknown }).transfers;
    const [p, r] = [await deps.store.listPaymentsForBooking(b.booking), await deps.store.listRefundsForPayment(late.id)]; assert.ok(p.ok && r.ok);
    const old = await repeatRefund(older, p.value.find((x) => x.id === late.id)!, r.value.find((x) => x.id === refund)!);
    assert.deepEqual([sentRefunds() - before, old.httpStatus >= 400], [0, true], JSON.stringify(old.body));
    // The transfer did arrive: closed as before, with that amount. Then it came back, so the refund is opened and sent.
    await givenUp(refund, minor, minor, settled);
    assert.deepEqual([(await askAgain(b, late.id, refund)).body["error"], await listed(refund)], ["refund_given_up", [[WAITS, minor]]]);
    assert.equal((await f.reopened(refund)).httpStatus, 200);
    assert.deepEqual([(await askAgain(b, late.id, refund)).httpStatus, sentRefunds() - before], [202, 1]);
  });

  // Owner, 2026-12-23: "Only the missing $22.00".
  const supports = (b: Earned, payment: string, amountMinor: number, key: string, by = deps) => requestBookingRefund(by, { bookingId: b.booking, paymentId: payment, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor, requestKey: key });
  const backWith = (payment: string) => w.one<Json>("SELECT jsonb_build_object('refunded',p.amount_refunded_minor,'outside',public.rab_all_outside(p.id),'left',public.rab_money_left(p)) FROM public.rent_buddy_booking_payments p WHERE id=$1", [payment]);
  it("Ana has 11.00 twice, and later all of the payment is to go back: 22.00 are sent and not 33.00, whichever server asks. What Ana returned meanwhile is sent as well", async () => {
    for (const returned of [0, 400, 1100]) {
      const { b, refund } = await entered(`twice_then_all_${returned}`), { transfers: _, ...older } = deps;
      assert.equal((await f.transfer(refund, 1100)).httpStatus, 200);
      await madeAfterAll(refund);
      const before = await supports(b, b.payment, 3300, "not-settled"), settled = await f.settledMade(refund, 1100), id = String(settled.body["decisionId"]);
      assert.deepEqual([before.body["leftMinor"], settled.httpStatus, await listed(refund)], [2200, 200, []], "the same before Finance has looked and after");
      const twice = await deps.transfers!.forBooking(b.booking); assert.ok(twice.ok);
      assert.deepEqual([twice.value, await confirmed(b.payment), await backWith(b.payment)], [[{ paymentId: b.payment, refundId: refund, amountMinor: 1100, twice: true }], 0, { refunded: 1100, outside: 1100, left: 2200 }]);
      if (returned) {
        const again_ = (twiceMinor: number, over: Json = {}) => f.settledMade(refund, twiceMinor, { closedBy: id, ...over });
        const more = await again_(1200), r = await again_(1100 - returned), once = await again_(1100 - returned), other = await again_(1100);
        assert.deepEqual([more.body["error"], r.httpStatus, r.body["replayed"], once.body["replayed"], other.body["error"]], ["more_than_entered", 200, false, true, "already_settled"], JSON.stringify([more.body, r.body]));
        assert.deepEqual([(await f.settledMade(refund, 0, { closedBy: randomUUID() })).body["error"], await listed(refund)], ["not_the_last_decision", []]);
      }
      const left = 2200 + returned, sent = sentRefunds();
      if (returned < 1100) {
        const much = await supports(b, b.payment, left + 1, "too-much"), old = await supports(b, b.payment, left + 1, "older-server", older);
        assert.deepEqual([much.httpStatus, much.body["leftMinor"], old.httpStatus >= 400, sentRefunds() - sent], [409, left, true, 0], JSON.stringify(old.body));
      }
      const r = await supports(b, b.payment, left, "all-that-is-missing");
      await deliver();
      assert.deepEqual([r.httpStatus, sentRefunds() - sent, await backWith(b.payment)], [202, 1, { refunded: 1100 + left, outside: 1100 - returned, left: 0 }], f.trouble());
      // Everything is back with Ana, so nothing more goes out, and nothing is open.
      assert.deepEqual([(await supports(b, b.payment, 1, "one-cent")).httpStatus, await position(b, b.payment), sentRefunds() - sent], [409, { owed: 0, unclear: 0 }, 1]);
    }
  });

  /** 11.00 of this payment were to go back. Ana has them twice: Stripe made the refund after all, and the transfer had arrived. */
  async function hadTwice(name: string): Promise<{ b: Earned; refund: string; id: string; same: { reference: string } }> {
    const { b, refund } = await entered(name), same = { reference: `TWICE-${name}` };
    assert.equal((await f.transfer(refund, 1100, same)).httpStatus, 200);
    await madeAfterAll(refund);
    const settled = await f.settledMade(refund, 1100);
    assert.equal(settled.httpStatus, 200, JSON.stringify(settled.body));
    return { b, refund, id: String(settled.body["decisionId"]), same };
  }
  /** All of the booking is to go back by a rule, and no amount is named. */
  const everything = (b: Earned, by = deps, trigger: "safety_issue_upheld" | "provider_cancelled" = "safety_issue_upheld") => requestBookingRefund(by, { bookingId: b.booking, paymentId: b.payment, actorUserId: fin, actorIsAdmin: true, trigger });
  const refundsOf = (payment: string) => w.all<Json>("SELECT id, state, amount_minor::int AS minor, idempotency_key AS key FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 ORDER BY created_at, id", [payment]);
  const reported = async (...records: string[]) => (await w.all<Json>(`SELECT finding, minor::int AS minor FROM (${UNRESOLVED}) x WHERE record=ANY($1) ORDER BY 1`, [records])).map((x) => [x["finding"], x["minor"]]);

  for (const how of ["the bank turns the first refund down as well", "Ana returns what she had twice"] as const) it(`all of the booking is refunded, 22.00 beside the 11.00 that Ana has twice, and then ${how}: the 11.00 are owed to her, and nothing is paid to the Buddy before they are sent`, async () => {
    const down = how.startsWith("the bank"), { b, refund, id, same } = await hadTwice(`then_missing_${down}`), sent = sentRefunds();
    assert.equal((await everything(b)).httpStatus, 202);
    await deliver();
    const all_ = (await refundsOf(b.payment)).at(-1)!;
    assert.deepEqual([sentRefunds() - sent, all_["minor"], await backWith(b.payment), await position(b, b.payment), await reported(b.payment, refund, all_["id"])], [1, 2200, { refunded: 3300, outside: 1100, left: 0 }, { owed: 0, unclear: 0 }, []], f.trouble());
    if (down) {
      await nextProviderSecond(); // in a later second than the refund, as the provider counts
      await settleRef(refund, "failed");
      await givenUp(refund, 1100, 1100, id);
      assert.equal((await f.transfer(refund, 1100, { ...same, afterDecisionId: id })).httpStatus, 200);
    } else assert.equal((await f.settledMade(refund, 0, { closedBy: id })).httpStatus, 200);
    const back = down ? { refunded: 2200, outside: 1100 } : { refunded: 3300, outside: 0 };
    assert.deepEqual([await backWith(b.payment), await position(b, b.payment), await listed(all_["id"]), await planning(2, b.payment)], [{ ...back, left: 1100 }, { owed: 1100, unclear: 0 }, [["full_refund_incomplete", 1100]], ["refund_incomplete"]]);
    // Asked for once more it is the same request, and it was made. The rest goes out by its amount, and no more than that.
    const again_ = await everything(b), more = await supports(b, b.payment, 1101, "one-cent-more");
    assert.deepEqual([again_.httpStatus, again_.body["replayed"], more.body["error"], sentRefunds() - sent], [202, true, "amount_exceeds_refundable", 1]);
    assert.equal((await supports(b, b.payment, 1100, "the-rest")).httpStatus, 202);
    assert.deepEqual([await position(b, b.payment), await listed(all_["id"])], [{ owed: 1100, unclear: 0 }, []], "on its way");
    await deliver();
    assert.deepEqual([sentRefunds() - sent, await backWith(b.payment), await position(b, b.payment), await listed(all_["id"]), await balance(b)], [2, { refunded: back.refunded + 1100, outside: back.outside, left: 0 }, { owed: 0, unclear: 0 }, [], 0], f.trouble());
    await planning(2, b.payment);
    assert.deepEqual([await payoutOf(b.payment), asked(b)], [null, 0], "nothing of it is the Buddy's");
  });

  it("the rest of such a refund is owed only as far as nobody refunded or gave it up: a refund of a part leaves the other part, one that fails is named itself, and none is owed where support decided the amount", async () => {
    const { b, refund, id } = await hadTwice("missing_in_parts");
    assert.equal((await everything(b)).httpStatus, 202);
    await deliver();
    const all_ = (await refundsOf(b.payment)).at(-1)!["id"] as string;
    assert.equal((await f.settledMade(refund, 300, { closedBy: id })).httpStatus, 200);
    assert.deepEqual([await listed(all_), await position(b, b.payment)], [[["full_refund_incomplete", 800]], { owed: 800, unclear: 0 }]);
    assert.equal((await supports(b, b.payment, 500, "a-part")).httpStatus, 202);
    await deliver();
    assert.deepEqual([await listed(all_), await planning(2, b.payment)], [[["full_refund_incomplete", 300]], ["refund_incomplete"]]);
    const part = await bounced(b.payment);
    assert.deepEqual([await listed(all_), await position(b, b.payment), await planning(2, b.payment)], [[["full_refund_incomplete", 300]], { owed: 800, unclear: 0 }, ["refund_failed"]]);
    await givenUp(part, 0, 500);
    assert.deepEqual([await listed(all_), await position(b, b.payment)], [[["full_refund_incomplete", 300]], { owed: 300, unclear: 0 }], "Finance gave that part up");
    // The same amounts, and support had named them: then it is for support to say what else goes back.
    const other = await hadTwice("missing_by_support");
    assert.equal((await requestBookingRefund(deps, { bookingId: other.b.booking, paymentId: other.b.payment, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor: 2200 })).httpStatus, 202);
    await deliver();
    await w.db.query(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.rent_buddy_payment_refunds SET idempotency_key='rab-refund:${other.b.payment}:support_decision:full' WHERE id='${(await refundsOf(other.b.payment)).at(-1)!["id"]}'; COMMIT`); // as an older server recorded it
    assert.equal((await f.settledMade(other.refund, 0, { closedBy: other.id })).httpStatus, 200);
    assert.deepEqual([await position(other.b, other.b.payment), await planning(2, other.b.payment)], [{ owed: 0, unclear: 0 }, [null]]);
  });

  for (const how of ["Finance gave the rest up", "a lost dispute brought it", "somebody refunds by hand, and support the next part"] as const) it(`the rest of such a refund is not owed where it was settled another way: ${how}`, async () => {
    const { b, refund, id } = await hadTwice(`missing_but_${how.length}`), missing = async () => { const all_ = (await refundsOf(b.payment)).find((r) => r["key"].endsWith(":full"))!["id"]; return [await position(b, b.payment), await listed(all_)]; };
    assert.equal((await everything(b)).httpStatus, 202);
    await deliver();
    if (how.startsWith("Finance")) await givenUp(await bounced(b.payment), 0, 2200);
    if (how.startsWith("a lost")) await (await disputed(b.payment, 1100)).closes("lost", 1);
    assert.equal((await f.settledMade(refund, 0, { closedBy: id })).httpStatus, 200);
    if (!how.startsWith("somebody")) return assert.deepEqual(await missing(), [{ owed: 0, unclear: 0 }, []]);
    assert.deepEqual(await missing(), [{ owed: 1100, unclear: 0 }, [["full_refund_incomplete", 1100]]]);
    await nextProviderSecond();
    sim.control.refundByHand(await w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]), 300);
    await deliver();
    assert.deepEqual(await missing(), [{ owed: 800, unclear: 0 }, [["full_refund_incomplete", 800]]]);
    await nextProviderSecond();
    sim.control.nextRefundIs("pending");
    assert.equal((await supports(b, b.payment, 500, "next-part")).httpStatus, 202);
    await deliver();
    assert.deepEqual((await missing())[1], [["full_refund_incomplete", 300]], "that part is on its way");
    await settleRef((await refundsOf(b.payment)).at(-1)!["id"], "succeeded");
    assert.deepEqual(await missing(), [{ owed: 300, unclear: 0 }, [["full_refund_incomplete", 300]]]);
  });

  for (const anew of [false, true]) it(`Ana has the 11.00 of a refund that failed by a transfer: ${anew ? "support is told before it sends 11.00 more, and sends them once it says that it knows. Then Finance" : "Finance"} cannot close the refund with less than that, and nothing of it is sent a second time`, async () => {
    const { b, refund, id, same } = await hadTwice(`closed_with_less_${anew}`);
    await settleRef(refund, "failed");
    const sent = sentRefunds(), rows = (await refundsOf(b.payment)).length, close = (outside: number) => w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,1100,$3,$4,$5)", [fin, refund, outside, WHY, id]);
    if (anew) {
      const ask = (alreadyHasMinor?: number) => requestBookingRefund(deps, { bookingId: b.booking, paymentId: b.payment, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "in-its-place", alreadyHasMinor });
      for (const said_ of [undefined, 1000, 1101]) { const r = await ask(said_); assert.deepEqual([r.httpStatus, r.body["error"], r.body["refundIds"], r.body["hadMinor"], r.body["leftMinor"], r.body["currency"]], [409, "already_has_money", [refund], 1100, 3300, "USD"], JSON.stringify(r.body)); }
      assert.deepEqual([sentRefunds() - sent, (await refundsOf(b.payment)).length], [0, rows], "nothing was recorded, and nothing was sent");
      const r = await ask(1100);
      await deliver();
      assert.deepEqual([r.httpStatus, (await ask()).body["replayed"], sentRefunds() - sent], [202, true, 1], "the same request is not asked again");
    }
    for (const less of [0, 1099]) assert.deepEqual(await close(less), { refused: "had_twice", hadMinor: 1100, currency: "USD" });
    const told = await giveUpFailedRefund(supabaseFailedRefundFinance(f.bridge.client), { refundId: refund, operatorUserId: fin, amountMinor: 1100, paidOutsideMinor: 0, reason: WHY, afterDecisionId: id });
    assert.deepEqual([told.httpStatus, told.body["error"], told.body["hadMinor"], await listed(refund)], [409, "had_twice", 1100, [["failed_refund_had_twice", 1100]]]);
    assert.equal((await close(1100))["refused"], undefined);
    assert.equal((await f.transfer(refund, 1100, { ...same, afterDecisionId: id })).httpStatus, 200);
    const back = anew ? 1100 : 0;
    assert.deepEqual([await backWith(b.payment), await position(b, b.payment)], [{ refunded: back, outside: 1100, left: 3300 - back }, { owed: 0, unclear: 0 }]);
    if (anew) assert.deepEqual((await paidNow(b)).slice(0, 3), ["requested", 1800, 0], f.trouble());
    else {
      assert.equal((await everything(b)).httpStatus, 202);
      await deliver();
      assert.deepEqual([sentRefunds() - sent, await backWith(b.payment)], [1, { refunded: 3300, outside: 1100, left: 0 }], f.trouble());
    }
  });

  it("all of the payment is to go back by a rule while Ana has 11.00 of a refund that failed by a transfer: nobody has to say an amount, 33.00 are sent, and Finance closes the failed one after that", async () => {
    const { b, refund, id, same } = await hadTwice("rule_beside_failed");
    await settleRef(refund, "failed");
    const sent = sentRefunds(), r = await everything(b);
    await deliver();
    assert.deepEqual([r.httpStatus, sentRefunds() - sent, (await refundsOf(b.payment)).at(-1)!["minor"], await listed(refund)], [202, 1, 3300, [["failed_refund_had_twice", 1100]]], JSON.stringify(r.body));
    await givenUp(refund, 1100, 1100, id);
    assert.equal((await f.transfer(refund, 1100, { ...same, afterDecisionId: id })).httpStatus, 200);
    assert.deepEqual([await backWith(b.payment), await position(b, b.payment), await reported(b.payment, refund)], [{ refunded: 3300, outside: 1100, left: 0 }, { owed: 0, unclear: 0 }, []], f.trouble());
  });

  it("support is told of 11.00 that Ana already has, and all of the payment goes back once those are settled: 22.00 beside the 11.00 that support sent", async () => {
    const { b, refund, id, same } = await hadTwice("less_then_all");
    await settleRef(refund, "failed");
    assert.equal((await requestBookingRefund(deps, { bookingId: b.booking, paymentId: b.payment, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "in-its-place", alreadyHasMinor: 1100 })).httpStatus, 202);
    await deliver();
    await givenUp(refund, 1100, 1100, id);
    assert.equal((await f.transfer(refund, 1100, { ...same, afterDecisionId: id })).httpStatus, 200);
    const sent = sentRefunds();
    assert.equal((await everything(b)).httpStatus, 202);
    await deliver();
    assert.deepEqual([sentRefunds() - sent, (await refundsOf(b.payment)).at(-1)!["minor"], await backWith(b.payment)], [1, 2200, { refunded: 3300, outside: 1100, left: 0 }], f.trouble());
  });

  it("the first payment was paid out, and then all of it went back, 11.00 of it twice. Another payment takes its place: the Buddy gets 36.00 in all, and not 9.00 more until later. When that one goes back too, the 9.00 are theirs", async () => {
    const { b } = await hadTwice("held_before");
    assert.deepEqual(await paidNow(b), ["requested", 2700, 0, 1], f.trouble());
    const byHand = async (ref: string, minor: number) => { sim.control.refundByHand(ref, minor); await deliver(); };
    await byHand(await w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]), 2200);
    assert.deepEqual(await backWith(b.payment), { refunded: 3300, outside: 1100, left: 0 }, f.trouble());
    await arrives((await payoutOf(b.payment))!);
    const late = await again(b);
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    assert.deepEqual(await paidNow(b, late.id, 1), ["requested", 900, 0, 2], f.trouble());
    await arrives((await payoutOf(late.id))!);
    await byHand(late.ref, 4400);
    assert.equal(await balance(b), 900 - 3600, "already before Finance says so");
    assert.deepEqual([await said(late.id), await balance(b)], [[200, "duplicate_returned"], 900 - 3600], "36.00 were sent, and 9.00 of the first payment are the Buddy's: what Ana had twice is Rumazi's loss");
  });

  // With the capture side's rules installed, those decide what becomes of the first payment's 9.00 (rab_payment_payout_refusal).
  for (const goesBack of all ? [false] : [false, true]) it(`all of the first payment went back before any payout, 11.00 of it twice, and another payment took its place${goesBack ? ", which went back as well: only the 9.00 of the first one are paid out" : ": the Buddy is paid for that one only, also where a payout of the first one was planned already"}`, async () => {
    const { b } = await hadTwice(`never_paid_${goesBack}`);
    assert.equal((await supports(b, b.payment, 2200, "the-rest")).httpStatus, 202);
    await deliver();
    const late = await again(b);
    assert.deepEqual([await planning(2, b.payment, late.id), await said(late.id, b.payment)], [[TWICE, TWICE], [200, "duplicate_replacement"]], f.trouble());
    if (goesBack) {
      await refunded(b, late.id);
      assert.deepEqual([await said(late.id), await standing(b, b.payment, late.id), await planning(2, b.payment)], [[200, "duplicate_returned"], ["undecided", "settled"], [null]]);
      const payout = (await payoutOf(b.payment))!;
      assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"], await balance(b)], ["requested", 900, 0], f.trouble());
      return;
    }
    assert.deepEqual([await planning(2, b.payment, late.id), (await paidNow(b, late.id)).slice(0, 3)], [["not_settled", null], ["requested", 3600, 0]], f.trouble());
    // The payout of the first one was planned before the other one came. Whichever server is about to send it, it cannot.
    const o = await hadTwice("never_paid_planned");
    assert.equal((await supports(o.b, o.b.payment, 2200, "the-rest")).httpStatus, 202);
    await deliver();
    assert.deepEqual(await planning(2, o.b.payment), [null]);
    const planned = (await payoutOf(o.b.payment))!, second = await again(o.b);
    assert.deepEqual([(await payoutRow(planned))["amount"], await said(second.id, o.b.payment)], [900, [200, "duplicate_replacement"]]);
    assert.equal(await raised(w.db.query("UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded', updated_at=now() WHERE id=$1", [planned])), all ? "duplicate_capture_reconciliation_required" : "transfer_not_counted");
    assert.notEqual(await send(planned), "requested");
    assert.deepEqual([asked(o.b), (await paidNow(o.b, second.id, 1)).slice(0, 3)], [0, ["requested", 3600, 0]], f.trouble());
  });

  it("one transfer was named for a refund that was made after all, then it was confirmed for another one, and that one was made after all too: it counts once, for the later one. When Finance closes a refund again without it, it is free", async () => {
    const { b, refund } = await entered("goes_on"), same = { reference: "GOES-ON" };
    await askedBefore(refund, 10);
    await madeAfterAll(refund);
    assert.equal((await f.settledMade(refund, 1100, same)).httpStatus, 200);
    assert.equal((await supports(b, b.payment, 1100, "one-more")).httpStatus, 202);
    await deliver();
    const more = await bounced(b.payment), on = async (ago: number) => { const r = await f.transfer(more, 1100, { ...same, paidOn: day(ago) }); return [r.httpStatus, r.body["error"]]; };
    await givenUp(more, 1100, 1100);
    assert.deepEqual([await on(12), await on(6)], [[409, "day_does_not_fit"], [200, undefined]], "it may have been made for the first one, days ago");
    await madeAfterAll(more);
    const settled = await f.settledMade(more, 1100), twice = async () => (await w.all<Json>("SELECT refund_id, amount_minor::int AS minor FROM public.rab_had_twice($1)", [b.payment])).map((x) => [x["refund_id"], x["minor"]]);
    assert.deepEqual([settled.httpStatus, await twice(), await backWith(b.payment)], [200, [[more, 1100]], { refunded: 2200, outside: 1100, left: 1100 }], JSON.stringify(settled.body));
    // Another booking: that refund fails again, and Finance finds that the transfer had been for something else. It may close the refund
    // first, or say first where the transfer belongs: then nothing was paid outside Stripe for this one.
    for (const closedFirst of [true, false]) {
      const wrong = await entered(`not_for_it_${closedFirst}`), other = await entered(`not_for_it_other_${closedFirst}`), free = { reference: `NOT-FOR-IT-${closedFirst}` };
      await madeAfterAll(wrong.refund);
      const first = await f.settledMade(wrong.refund, 1100, free), close = (outside: number) => givenUp(wrong.refund, outside, 1100, String(first.body["decisionId"]));
      await settleRef(wrong.refund, "failed");
      if (closedFirst) await close(1100);
      const there = await f.transfer(other.refund, 1100, free);
      if (!closedFirst) await close(0);
      assert.deepEqual([there.httpStatus, await backWith(wrong.b.payment), await backWith(other.b.payment)], [200, { refunded: 0, outside: 0, left: 4400 }, { refunded: 0, outside: 1100, left: 3300 }], JSON.stringify(there.body));
    }
  });

  it("a transfer was entered for the wrong refund first, and put right: what Ana has twice is held back all the same, and what counts for another refund since is not", async () => {
    const { b, refund } = await entered("wrong_first"), other = await entered("wrong_first_other"), one = { reference: "WRONG-1" }, two = { reference: "RIGHT-2" };
    const wrong = await f.transfer(refund, 1100, one);
    assert.equal((await f.transferBack(String(wrong.body["decisionId"]))).httpStatus, 200);
    assert.deepEqual([(await f.transfer(refund, 1100, two)).httpStatus, (await f.transfer(other.refund, 1100, one)).httpStatus], [200, 200]);
    await madeAfterAll(refund);
    assert.equal((await f.settledMade(refund, 1100)).httpStatus, 200);
    const much = await supports(b, b.payment, 2201, "too-much");
    assert.deepEqual([much.body["leftMinor"], await backWith(b.payment)], [2200, { refunded: 1100, outside: 1100, left: 2200 }]);
    await settleRef(refund, "failed");
    assert.deepEqual([(await askAgain(b, b.payment, refund)).body["error"], await listed(refund)], ["refund_had_twice", [["failed_refund_had_twice", 1100]]]);
  });

  it("two transfers brought what Ana has twice, and one of them counts for another refund since: only the other one is held back, and Finance can say that she returned a part of it", async () => {
    const b = await earned("two_transfers");
    await refunded(b, b.payment, 2200);
    const refund = await bounced(b.payment);
    await givenUp(refund, 2200, 2200);
    for (const reference of ["FIRST-OF-2", "SECOND-OF-2"]) assert.equal((await f.transfer(refund, 1100, { reference })).httpStatus, 200);
    await madeAfterAll(refund);
    const id = String((await f.settledMade(refund, 2200)).body["decisionId"]);
    assert.equal((await supports(b, b.payment, 1, "a-cent")).httpStatus, 409, "44.00 are with Ana");
    // The first transfer had been for another booking's refund.
    const other = await entered("two_transfers_other"), moved = await f.transfer(other.refund, 1100, { reference: "FIRST-OF-2" });
    assert.equal(moved.httpStatus, 200, JSON.stringify(moved.body));
    assert.deepEqual(await backWith(b.payment), { refunded: 2200, outside: 1100, left: 1100 });
    const more = await f.settledMade(refund, 1101, { closedBy: id }), less = await f.settledMade(refund, 500, { closedBy: id });
    assert.deepEqual([more.body["error"], more.body["missingMinor"], less.httpStatus, await backWith(b.payment)], ["reference_needed", 1, 200, { refunded: 2200, outside: 500, left: 1700 }]);
    // That was wrong as well: it is taken back there, and counts here again.
    for (const replayed of [false, true]) {
      const back = await f.transferBack(String(moved.body["decisionId"]));
      assert.deepEqual([back.httpStatus, back.body["replayed"], back.body["countsFor"]], [200, replayed, [{ refundId: refund, amountMinor: 1100, settledBy: less.body["decisionId"], failed: false }]], "Finance reads for which refund it counts again");
    }
    assert.deepEqual(await backWith(b.payment), { refunded: 2200, outside: 1600, left: 600 });
  });

  it("the transfer that Finance settled a refund with had been for another booking, and the right one is found after that: it takes the place of the first, which counts for nothing here any more", async () => {
    const { b, refund } = await entered("right_one_later"), other = await entered("right_one_other"), wrong = { reference: "NOT-HERS" }, right = { reference: "HERS-AFTER-ALL" };
    await madeAfterAll(refund);
    const first = String((await f.settledMade(refund, 1100, wrong)).body["decisionId"]), there = await f.transfer(other.refund, 1100, wrong);
    assert.deepEqual([there.httpStatus, await backWith(b.payment)], [200, { refunded: 1100, outside: 0, left: 3300 }], JSON.stringify(there.body));
    const settle = async (minor: number, over: Json = {}) => { const r = await f.settledMade(refund, minor, { closedBy: first, ...over }); return [r.httpStatus, r.body["error"], r.body["missingMinor"] ?? r.body["paidOutsideMinor"]]; };
    assert.deepEqual([await settle(1101, right), await settle(1100), await settle(1100, wrong)], [[409, "more_than_entered", 1100], [409, "reference_needed", 1100], [409, "transfer_already_used", undefined]]);
    const second = await f.settledMade(refund, 1100, { closedBy: first, ...right }), { transfers, movedMinor, paidOutsideMinor } = (await transfersOf(b)).at(-1)!["evidence"];
    assert.deepEqual([second.httpStatus, await backWith(b.payment), transfers, movedMinor, paidOutsideMinor], [200, { refunded: 1100, outside: 1100, left: 2200 }, { "HERS-AFTER-ALL": 1100 }, 0, 1100], JSON.stringify(second.body));
    // Ana returns 6.00 of it. And the first one was wrong for the other booking as well.
    assert.equal((await f.settledMade(refund, 500, { closedBy: String(second.body["decisionId"]) })).httpStatus, 200);
    const back = await f.transferBack(String(there.body["decisionId"]));
    assert.deepEqual([back.httpStatus, back.body["countsFor"], await backWith(b.payment)], [200, [], { refunded: 1100, outside: 500, left: 2800 }]);
    const rest = await everything(b);
    assert.deepEqual([rest.httpStatus, (await refundsOf(b.payment)).at(-1)!["minor"]], [202, 2800], "everything that is not back yet, and not one cent more");
  });

  it("a part of a transfer counts for another booking's refund, and Ana got that part by a second one: she never has more twice than was entered, also when the first one counts here in full again", async () => {
    const { b, refund } = await entered("a_part_moved"), other = await entered("a_part_moved_other"), one = { reference: "FOR-BOTH" };
    await madeAfterAll(refund);
    const first = String((await f.settledMade(refund, 1100, one)).body["decisionId"]), there = await f.transfer(other.refund, 500, one);
    assert.deepEqual([there.httpStatus, await backWith(b.payment)], [200, { refunded: 1100, outside: 600, left: 2700 }], JSON.stringify(there.body));
    const no = await f.settledMade(refund, 1100, { closedBy: first }), yes = await f.settledMade(refund, 1100, { closedBy: first, reference: "THE-REST" });
    assert.deepEqual([no.body["error"], no.body["missingMinor"], yes.httpStatus, await backWith(b.payment)], ["reference_needed", 500, 200, { refunded: 1100, outside: 1100, left: 2200 }], JSON.stringify(yes.body));
    assert.equal((await f.transferBack(String(there.body["decisionId"]))).httpStatus, 200);
    assert.deepEqual(await backWith(b.payment), { refunded: 1100, outside: 1100, left: 2200 });
  });

  it("one transfer counts for three refunds, one after the other, and a part of it was returned before the third: nothing of it counts for the first one again", async () => {
    const first = await earned("in_a_row_1"), same = { reference: "IN-A-ROW" };
    await refunded(first, first.payment, 2200);
    const one = { b: first, refund: await bounced(first.payment) }, two = await entered("in_a_row_2"), three = await entered("in_a_row_3");
    await givenUp(one.refund, 2200, 2200);
    for (const by of [same, { reference: "ONLY-THE-FIRST" }]) assert.equal((await f.transfer(one.refund, 1100, by)).httpStatus, 200);
    await madeAfterAll(one.refund);
    assert.equal((await f.settledMade(one.refund, 2200)).httpStatus, 200);
    assert.equal((await f.transfer(two.refund, 1100, same)).httpStatus, 200);
    await madeAfterAll(two.refund);
    const settled = await f.settledMade(two.refund, 1100), part = await f.settledMade(two.refund, 500, { closedBy: String(settled.body["decisionId"]) });
    const third = await f.transfer(three.refund, 500, same), outside = async () => Promise.all([one, two, three].map(async ({ b }) => (await backWith(b.payment))["outside"]));
    assert.deepEqual([settled.httpStatus, part.httpStatus, third.httpStatus, await outside()], [200, 200, 200, [1100, 0, 500]], JSON.stringify(third.body));
    const back = await f.transferBack(String(third.body["decisionId"]));
    assert.deepEqual([back.body["countsFor"], await outside()], [[{ refundId: two.refund, amountMinor: 500, settledBy: part.body["decisionId"], failed: false }], [1100, 500, 0]], "it counts again for the second one, with what Ana kept of it, and not for the first");
  });

  for (const [first, kept] of [[1100, 0], [400, 0], [1100, 500]] as const) it(`Ana had ${first} twice and kept ${kept} of it, and another transfer turns out to have arrived too: it is on record with all that it brought, and counts once`, async () => {
    const { b, refund } = await entered(`came_too_${first}_${kept}`), other = await entered(`came_too_other_${first}_${kept}`), one = `CAME-FIRST-${first}-${kept}`, two = `CAME-TOO-${first}-${kept}`, too = { reference: two }, brought = 1100 - kept;
    await madeAfterAll(refund);
    let by = "";
    const settle = async (minor: number, over: Json = {}) => { const r = await f.settledMade(refund, minor, { ...(by === "" ? {} : { closedBy: by }), ...over }); if (r.httpStatus === 200) by = String(r.body["decisionId"]); return r.body["error"] ?? r.httpStatus; };
    assert.deepEqual([await settle(first, { reference: one }), await settle(kept), await settle(kept, too), await settle(1100, too)], [200, 200, "reference_not_needed", 200]);
    assert.deepEqual([(await transfersOf(b)).at(-1)!["evidence"].transfers, await backWith(b.payment)], [{ [one]: first, [two]: brought }, { refunded: 1100, outside: 1100, left: 2200 }]);
    // It had been for another booking's refund: all of it leaves this one, and what Ana kept of the first stays.
    const there = await f.transfer(other.refund, brought, too);
    assert.deepEqual([there.httpStatus, await backWith(b.payment)], [200, { refunded: 1100, outside: kept, left: 3300 - kept }], JSON.stringify(there.body));
    const back = await f.transferBack(String(there.body["decisionId"]));
    assert.deepEqual([back.body["countsFor"], await backWith(b.payment)], [[{ refundId: refund, amountMinor: brought, settledBy: by, failed: false }], { refunded: 1100, outside: 1100, left: 2200 }]);
  });

  /** Settles this refund again and again, each time after the last decision, and answers why it was refused, with how much is missing, or 200. */
  function settling(refund: string) {
    let by: string | null = null;
    return { by: () => by, settle: async (minor: number, reference: string | null = null): Promise<unknown> => {
      const r = await f.settledMade(refund, minor, { reference, ...(by === null ? {} : { closedBy: by }) });
      if (r.httpStatus === 200) by = String(r.body["decisionId"]);
      return r.httpStatus === 200 ? 200 : [r.body["error"], r.body["missingMinor"]];
    } };
  }
  const onRecord = async (b: Earned) => (await transfersOf(b)).filter((d) => d["kind"] === "refund_made_after_all").at(-1)!["evidence"].transfers;

  for (const [first, kept, noted, brought] of [[1100, 0, 500, 800], [1100, 300, 500, 800], [600, 0, 500, 2000]] as const) it(`Ana kept ${kept} of the ${first} that she had twice. Then a second transfer was noted with ${noted}, and had brought ${brought}: named again it is on record with all of that, and leaves with all of it`, async () => {
    const id = `${first}_${kept}_${brought}`, { b, refund } = await entered(`more_${id}`, 2200), other = await entered(`more_other_${id}`, 2200), one = `RETURNED-${id}`, two = `BROUGHT-MORE-${id}`, { settle, by } = settling(refund);
    await madeAfterAll(refund);
    assert.deepEqual([await settle(first, one), await settle(kept), await settle(kept + noted, two), await settle(kept + brought, two)], [200, 200, 200, 200]);
    assert.deepEqual([await onRecord(b), (await backWith(b.payment))["outside"]], [{ [one]: first, [two]: brought }, kept + brought]);
    // It had been for another booking's refund: all of it leaves this one, so that a later refund here sends all that is missing.
    const there = await f.transfer(other.refund, brought, { reference: two });
    assert.deepEqual([there.httpStatus, await backWith(b.payment)], [200, { refunded: 2200, outside: kept, left: 2200 - kept }], JSON.stringify(there.body));
    const back = await f.transferBack(String(there.body["decisionId"]));
    assert.deepEqual([back.body["countsFor"], (await backWith(b.payment))["outside"]], [[{ refundId: refund, amountMinor: brought, settledBy: by(), failed: false }], kept + brought]);
  });

  for (const [wrong, right] of [[0, 1100], [700, 1100], [0, 400]] as const) it(`Finance entered that Ana still has ${wrong} of a transfer of 1100, and it was ${right}: put right with the same reference, it is on record with what it brought and no more, and a second transfer has to be named`, async () => {
    const id = `${wrong}_${right}`, { b, refund } = await entered(`not_returned_${id}`, 2200), other = await entered(`not_returned_other_${id}`), one = `STAYED-${id}`, two = `SECOND-${id}`, { settle } = settling(refund);
    await madeAfterAll(refund);
    assert.deepEqual([await settle(1100, one), await settle(wrong), await settle(right, one), await onRecord(b)], [200, 200, 200, { [one]: 1100 }]);
    assert.deepEqual([await settle(right + 1100), await settle(right + 1100, two), await onRecord(b)], [["reference_needed", right], 200, { [one]: 1100, [two]: 1100 }]);
    const there = await f.transfer(other.refund, right, { reference: one });
    assert.deepEqual([there.httpStatus, await backWith(b.payment)], [200, { refunded: 2200, outside: 1100, left: 1100 }], JSON.stringify(there.body));
  });

  it("a part of a transfer counts for a second refund that was made after all too, and Finance wrongly enters there that Ana returned it: that is put right without the reference, and the first refund keeps its part", async () => {
    const one = await entered("part_stays_1"), two = await entered("part_stays_2"), same = "FOR-TWO", first = settling(one.refund), second = settling(two.refund), outside = async () => Promise.all([one, two].map(async ({ b }) => (await backWith(b.payment))["outside"]));
    await madeAfterAll(one.refund);
    assert.deepEqual([await first.settle(1100, same), (await f.transfer(two.refund, 500, { reference: same })).httpStatus], [200, 200]);
    await madeAfterAll(two.refund);
    assert.deepEqual([await second.settle(500), await outside(), await second.settle(0), await outside()], [200, [600, 500], 200, [600, 0]]);
    assert.deepEqual([await second.settle(500, same), await second.settle(500), await onRecord(two.b), await outside()], [["transfer_already_used", undefined], 200, { [same]: 500 }, [600, 500]]);
  });

  it("Ana returned a part of a transfer that had been noted with too little: named again, only what she still has of it can leave, and all of that does", async () => {
    const { b, refund } = await entered("part_returned", 2200), other = await entered("part_returned_other", 2200), two = "NOTED-WITH-LESS", { settle } = settling(refund);
    await madeAfterAll(refund);
    // 5.00 were noted, and she returned 2.00. It had brought 8.00, so she still has 6.00.
    assert.deepEqual([await settle(500, two), await settle(300), await settle(600, two), (await backWith(b.payment))["outside"]], [200, 200, 200, 600]);
    const all = await f.transfer(other.refund, 800, { reference: two }), there = await f.transfer(other.refund, 600, { reference: two });
    assert.deepEqual([all.body["error"], all.body["leftMinor"], there.httpStatus, await backWith(b.payment)], ["returned_since", 600, 200, { refunded: 2200, outside: 0, left: 2200 }], JSON.stringify(there.body));
    const back = await f.transferBack(String(there.body["decisionId"]));
    assert.deepEqual([back.httpStatus, (await backWith(b.payment))["outside"]], [200, 600], JSON.stringify(back.body));
  });

  it("a part of the first transfer counts for another refund, Ana returned a part of the rest, and the second transfer had brought more than was noted: it is on record with all of that, and leaves with all of it", async () => {
    const { b, refund } = await entered("part_elsewhere", 2200), other = await entered("part_elsewhere_other"), third = await entered("part_elsewhere_third"), one = "PART-ELSEWHERE", two = "SECOND-BROUGHT-MORE", { settle } = settling(refund);
    await madeAfterAll(refund);
    assert.deepEqual([await settle(1100, one), (await f.transfer(other.refund, 400, { reference: one })).httpStatus, (await backWith(b.payment))["outside"]], [200, 200, 700]);
    assert.deepEqual([await settle(1100, two), await settle(600), await settle(1100, two), await onRecord(b), (await backWith(b.payment))["outside"]], [200, 200, 200, { [one]: 1100, [two]: 900 }, 1100]);
    const there = await f.transfer(third.refund, 900, { reference: two });
    assert.deepEqual([there.httpStatus, (await backWith(b.payment))["outside"]], [200, 200], JSON.stringify(there.body));
  });

  it("a transfer was confirmed with 7.00 before the refund was made after all, and had brought 11.00: Finance names it when it settles the refund, and it is on record once, with all of that", async () => {
    const { b, refund } = await entered("confirmed_with_less"), other = await entered("confirmed_with_less_other"), one = "CONFIRMED-WITH-LESS", { settle } = settling(refund);
    assert.equal((await f.transfer(refund, 700, { reference: one })).httpStatus, 200);
    await madeAfterAll(refund);
    assert.deepEqual([await settle(1100), await settle(1100, one), await onRecord(b), (await backWith(b.payment))["outside"]], [["reference_needed", 400], 200, { [one]: 1100 }, 1100]);
    const there = await f.transfer(other.refund, 1100, { reference: one });
    assert.deepEqual([there.httpStatus, (await backWith(b.payment))["outside"]], [200, 0], JSON.stringify(there.body));
  });

  it("one transfer was confirmed before the refund was made after all, and Finance names a second one: that one is noted with the rest only, and leaves with that when it counts elsewhere", async () => {
    const { b, refund } = await entered("rest_by_another"), other = await entered("rest_by_another_other"), rest = { reference: "BROUGHT-THE-REST" };
    assert.equal((await f.transfer(refund, 400, { reference: "CONFIRMED-BEFORE" })).httpStatus, 200);
    await madeAfterAll(refund);
    const settled = await f.settledMade(refund, 1100, rest);
    assert.deepEqual([settled.httpStatus, (await transfersOf(b)).at(-1)!["evidence"].transfers], [200, { "CONFIRMED-BEFORE": 400, "BROUGHT-THE-REST": 700 }], JSON.stringify(settled.body));
    const there = await f.transfer(other.refund, 700, rest);
    assert.deepEqual([there.httpStatus, await backWith(b.payment)], [200, { refunded: 1100, outside: 400, left: 2900 }], JSON.stringify(there.body));
  });

  it("two refunds of one payment were made after all, and Ana has the money of the second twice: a transfer that arrived too for the first is noted there with all that it brought", async () => {
    const { b, refund } = await entered("two_on_one"), transfers = async () => (await transfersOf(b)).at(-1)!["evidence"].transfers;
    await madeAfterAll(refund);
    const first = await f.settledMade(refund, 1100, { reference: "ONE-RETURNED" }), none = await f.settledMade(refund, 0, { closedBy: String(first.body["decisionId"]) });
    assert.equal((await supports(b, b.payment, 1100, "the-second")).httpStatus, 202);
    await deliver();
    const second = await bounced(b.payment);
    assert.notEqual(second, refund);
    await givenUp(second, 1100, 1100);
    await madeAfterAll(second);
    const there = await f.settledMade(second, 1100, { reference: "TWO-STAYS" });
    assert.deepEqual([first.httpStatus, none.httpStatus, there.httpStatus, await backWith(b.payment)], [200, 200, 200, { refunded: 2200, outside: 1100, left: 1100 }], JSON.stringify(there.body));
    const too = await f.settledMade(refund, 1100, { closedBy: String(none.body["decisionId"]), reference: "ONE-CAME-TOO" });
    assert.deepEqual([too.httpStatus, await backWith(b.payment)], [200, { refunded: 2200, outside: 2200, left: 0 }], JSON.stringify(too.body));
    assert.deepEqual(await transfers(), { "ONE-RETURNED": 1100, "ONE-CAME-TOO": 1100 });
  });

  it("the bank returns a transfer that counted for another refund since, and the first refund has failed again: the answer says so, and Finance gives that refund up and opens it again", async () => {
    const { b, refund } = await entered("failed_since"), other = await entered("failed_since_other"), same = { reference: "RETURNED-BY-BANK" };
    await madeAfterAll(refund);
    const id = String((await f.settledMade(refund, 1100, same)).body["decisionId"]), there = await f.transfer(other.refund, 1100, same);
    assert.equal(there.httpStatus, 200, JSON.stringify(there.body));
    await settleRef(refund, "failed");
    const back = await f.transferBack(String(there.body["decisionId"]));
    assert.deepEqual([back.body["countsFor"], await listed(refund)], [[{ refundId: refund, amountMinor: 1100, settledBy: id, failed: true }], [["failed_refund_had_twice", 1100]]]);
    assert.equal((await f.settledMade(refund, 0, { closedBy: id })).body["error"], "refund_not_made", "what the runbook says for the others does not work here");
    await givenUp(refund, 1100, 1100, id);
    const opened = await f.reopened(refund), sent = sentRefunds();
    assert.deepEqual([opened.httpStatus, await w.all("SELECT * FROM public.rab_had_twice($1)", [b.payment])], [200, []], JSON.stringify(opened.body));
    const again = await askAgain(b, b.payment, refund);
    assert.deepEqual([again.httpStatus, sentRefunds() - sent], [202, 1], JSON.stringify(again.body));
  });

  it("the same, and Ana still has the other half by a second transfer: that one is confirmed again, and only the rest is paid once more", async () => {
    const b = await earned("half_still_there"), other = await entered("half_other"), gone = { reference: "HALF-GONE" }, stays = { reference: "HALF-STAYS" };
    await refunded(b, b.payment, 2200);
    const refund = await bounced(b.payment);
    await givenUp(refund, 2200, 2200);
    for (const by of [gone, stays]) assert.equal((await f.transfer(refund, 1100, by)).httpStatus, 200);
    await madeAfterAll(refund);
    const id = String((await f.settledMade(refund, 2200)).body["decisionId"]), there = await f.transfer(other.refund, 1100, gone);
    await settleRef(refund, "failed");
    const back = await f.transferBack(String(there.body["decisionId"]));
    assert.deepEqual([back.body["countsFor"], await listed(refund)], [[{ refundId: refund, amountMinor: 1100, settledBy: id, failed: true }], [["failed_refund_had_twice", 2200]]], "the report lists both halves");
    await givenUp(refund, 2200, 2200, id);
    const kept = await f.transfer(refund, 1100, { ...stays, afterDecisionId: id }), opened = await f.reopened(refund), anew = await f.transfer(refund, 1100, { reference: "PAID-ONCE-MORE" });
    assert.deepEqual([kept.httpStatus, kept.body["leftToConfirmMinor"], opened.body["error"], anew.httpStatus, await backWith(b.payment)], [200, 1100, "transfer_confirmed", 200, { refunded: 0, outside: 2200, left: 2200 }], JSON.stringify([kept.body, anew.body]));
  });

  it("Finance settled it with the wrong figure, or the transfer arrived only later: it is settled once more, up to what had been entered, and one transfer counts once", async () => {
    const { b, refund } = await entered("figure_put_right");
    await madeAfterAll(refund);
    const by = (await closedAs(refund))[0] as string, settle = async (minor: number, over: Json = {}) => { const r = await f.settledMade(refund, minor, over); return [r.httpStatus, r.body["error"] ?? r.body["replayed"], r.body["missingMinor"] ?? r.body["decisionId"]] as const; };
    assert.deepEqual((await settle(1100)).slice(0, 2).concat((await settle(0, { reference: "NOT-NEEDED" })).slice(0, 2)), [409, "reference_needed", 409, "reference_not_needed"]);
    const [, , none] = await settle(0), named = { closedBy: none, reference: "ARRIVED-LATE" };
    assert.deepEqual(await backWith(b.payment), { refunded: 1100, outside: 0, left: 3300 });
    assert.deepEqual([await settle(1100, { closedBy: none }), (await settle(1200, named)).slice(0, 2), (await settle(1100, { ...named, reference: "TR" })).slice(0, 2)], [[409, "reference_needed", 1100], [409, "more_than_entered"], [400, "invalid_request"]]);
    const elsewhere = await entered("figure_elsewhere");
    assert.equal((await f.transfer(elsewhere.refund, 1100, { reference: "ELSEWHERE" })).httpStatus, 200);
    assert.deepEqual((await settle(1100, { closedBy: none, reference: "elsewhere" })).slice(0, 2), [409, "transfer_already_used"]);
    const [status, , part] = await settle(110, named), [s2, replayed] = await settle(110, named);
    assert.deepEqual([status, s2, replayed, (await settle(110, { closedBy: none, reference: "ANOTHER-ONE" }))[1], (await settle(200, named))[1], (await settle(1100, { closedBy: by, reference: "ARRIVED-LATE" }))[1]], [200, 200, true, "already_settled", "already_settled", "already_settled"]);
    assert.deepEqual([(await settle(1100, { closedBy: part, reference: "arrived-late" }))[0], await backWith(b.payment)], [200, { refunded: 1100, outside: 1100, left: 2200 }]);
    const d = (await transfersOf(b)).at(-1)!;
    assert.deepEqual([d["evidence"].paidOutsideMinor, d["evidence"].twiceMinor, d["evidence"].transfers, d["evidence"].movedMinor], [1100, 1100, { "ARRIVED-LATE": 1100 }, 0]);
    // Another refund cannot use it beside this one, only in its place.
    const sent = sentRefunds();
    assert.equal((await everything(b)).httpStatus, 202);
    await deliver();
    assert.deepEqual([sentRefunds() - sent, await backWith(b.payment)], [1, { refunded: 3300, outside: 1100, left: 0 }], f.trouble());
  });

  for (const returned of [0, 400, 1100]) it(`nobody had confirmed the transfer that Ana has twice, and then it is confirmed for another refund (${returned / 100}.00 returned): it counts there, for no more than Ana still had`, async () => {
    const { b, refund } = await entered(`used_elsewhere_${returned}`), same = { reference: `UNCONFIRMED-${returned}` };
    await madeAfterAll(refund);
    const settled = await f.settledMade(refund, 1100, same);
    assert.equal(settled.httpStatus, 200, JSON.stringify(settled.body));
    if (returned) assert.equal((await f.settledMade(refund, 1100 - returned, { closedBy: settled.body["decisionId"] })).httpStatus, 200);
    assert.equal((await supports(b, b.payment, 1100, "one-more")).httpStatus, 202);
    await deliver();
    const more = await bounced(b.payment);
    assert.notEqual(more, refund);
    await givenUp(more, 1100, 1100);
    const all_ = await f.transfer(more, 1100, same);
    if (returned) assert.deepEqual([all_.body["error"], all_.body["leftMinor"]], ["returned_since", 1100 - returned]);
    const had = 1100 - returned, part = returned && had ? await f.transfer(more, had, same) : all_;
    if (had) assert.deepEqual([part.httpStatus, await backWith(b.payment)], [200, { refunded: 1100, outside: had, left: 3300 - had }], JSON.stringify(part.body));
    if (returned) return;
    const sent = sentRefunds();
    assert.equal((await everything(b)).httpStatus, 202);
    await deliver();
    assert.deepEqual([sentRefunds() - sent, (await refundsOf(b.payment)).at(-1)!["minor"], await backWith(b.payment)], [1, 2200, { refunded: 3300, outside: 1100, left: 0 }], f.trouble());
  });

  it("a refund of 33.00 fails after Finance found that Ana has 11.00 twice: the report and the closing name the 22.00 that are missing. When she returned the 11.00, they are owed again", async () => {
    const { b, refund } = await entered("only_what_is_missing"), same = { reference: "HAD-TWICE" };
    assert.equal((await f.transfer(refund, 1100, same)).httpStatus, 200);
    assert.equal((await supports(b, b.payment, 3300, "all-the-rest")).httpStatus, 202);
    await deliver();
    await madeAfterAll(refund);
    const id = String((await f.settledMade(refund, 1100)).body["decisionId"]), big = (await refundsOf(b.payment)).at(-1)!["id"] as string;
    await settleRef(big, "failed");
    assert.deepEqual([await position(b, b.payment), await reported(big), await backWith(b.payment)], [{ owed: 2200, unclear: 0 }, [["refund_failed_not_repeated", 2200]], { refunded: 1100, outside: 1100, left: 2200 }]);
    const close = (minor: number, outside: number) => w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,$3,$4,$5)", [fin, big, minor, outside, WHY]);
    assert.deepEqual([await close(3300, 3300), (await close(2200, 3300))["refused"]], [{ refused: "amount_differs", owedMinor: 2200, currency: "USD" }, "invalid_request"]);
    assert.equal((await close(2200, 2200))["refused"], undefined);
    assert.equal((await f.transfer(big, 2200)).httpStatus, 200);
    assert.deepEqual([await position(b, b.payment), await listed(big), await reported(big, b.payment, refund), await closedAs(big).then((x) => x.slice(1)), await backWith(b.payment)], [{ owed: 0, unclear: 0 }, [], [], [2200, 2200, 1100], { refunded: 1100, outside: 3300, left: 0 }]);
    assert.equal((await f.settledMade(refund, 0, { closedBy: id })).httpStatus, 200);
    assert.deepEqual([await position(b, b.payment), await planning(2, b.payment)], [{ owed: 1100, unclear: 0 }, ["refund_failed"]]);
    await givenUp(big, 1100, 1100, (await closedAs(big))[0]);
    assert.equal((await f.transfer(big, 1100)).httpStatus, 200);
    assert.deepEqual([await position(b, b.payment), await backWith(b.payment), await listed(big)], [{ owed: 0, unclear: 0 }, { refunded: 1100, outside: 3300, left: 0 }, []]);
  });

  it("Finance settles it in the moment between two readings of the server that refunds everything: the 11.00 are held back once, and 22.00 are sent", async () => {
    const { b, refund } = await entered("between_two_reads");
    assert.equal((await f.transfer(refund, 1100)).httpStatus, 200);
    await madeAfterAll(refund);
    let settled = 0;
    const reads: PaymentSliceDeps = { ...deps, transfers: { ...deps.transfers!, async forBooking(id) { if (id === b.booking && settled++ === 0) assert.equal((await f.settledMade(refund, 1100)).httpStatus, 200); return deps.transfers!.forBooking(id); } } };
    assert.equal((await everything(b, reads)).httpStatus, 202);
    await deliver();
    assert.deepEqual([settled > 0, (await refundsOf(b.payment)).at(-1)!["minor"], await backWith(b.payment)], [true, 2200, { refunded: 3300, outside: 1100, left: 0 }], f.trouble());
  });

  it("the second payment went back like that: by 33.00 of refunds and the 11.00 that Ana has twice. Finance can say that it was one too many, and the first one is paid out. When Ana returned them, it waits again", async () => {
    const b = await earned("too_many_twice"), late = await again(b);
    await refunded(b, late.id, 1100);
    const refund = await bounced(late.id);
    await givenUp(refund, 1100, 1100);
    assert.equal((await f.transfer(refund, 1100)).httpStatus, 200);
    await madeAfterAll(refund);
    const id = String((await f.settledMade(refund, 1100)).body["decisionId"]);
    assert.deepEqual([await said(late.id), (await supports(b, late.id, 2200, "the-rest")).httpStatus], [[409, "money_not_back"], 202]);
    await deliver();
    assert.deepEqual([await said(late.id), await standing(b, b.payment, late.id), await waits(b)], [[200, "duplicate_returned"], ["undecided", "settled"], false], f.trouble());
    assert.equal((await f.settledMade(refund, 0, { closedBy: id })).httpStatus, 200);
    assert.deepEqual([await standing(b, b.payment, late.id), await waits(b)], [["undecided", "reopened"], true]);
    assert.equal((await supports(b, late.id, 1100, "returned-by-ana")).httpStatus, 202);
    await deliver();
    assert.deepEqual([await standing(b, b.payment, late.id), await planning(2, b.payment)], [["undecided", "settled"], [null]], f.trouble());
  });

  it("a named limit: 33.00 went back by refunds and 11.00 more by the transfer, and the Buddy keeps their part of these 11.00. Rumazi bears what Ana had twice", async () => {
    const { b, refund } = await entered("twice_is_portavas");
    assert.equal((await f.transfer(refund, 1100)).httpStatus, 200);
    await madeAfterAll(refund);
    assert.equal((await f.settledMade(refund, 1100)).httpStatus, 200);
    assert.equal((await supports(b, b.payment, 2200, "all")).httpStatus, 202);
    await deliver();
    assert.deepEqual((await paidNow(b)).slice(0, 3), ["requested", 900, 0], f.trouble());
  });

  it("the transfer counts for another refund since: then it holds nothing back for the first one any more", async () => {
    const { b, refund } = await entered("twice_elsewhere"), same = { reference: "TR-MOVED" };
    assert.equal((await f.transfer(refund, 1100, same)).httpStatus, 200);
    await madeAfterAll(refund);
    assert.equal((await f.settledMade(refund, 1100)).httpStatus, 200);
    assert.equal((await requestBookingRefund(deps, { bookingId: b.booking, paymentId: b.payment, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "one-more" })).httpStatus, 202);
    await deliver();
    const more = await w.one<string>("SELECT id FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 AND id<>$2", [b.payment, refund]);
    await settleRef(more, "failed");
    await givenUp(more, 1100, 1100);
    assert.equal((await f.transfer(more, 1100, same)).httpStatus, 200);
    await settleRef(refund, "failed");
    assert.deepEqual([await listed(refund), (await askAgain(b, b.payment, refund)).httpStatus], [[], 202]);
  });

  it("a command that is only repeated does not undo what a colleague did since: they name the decision they have seen", async () => {
    const { b, late, refund } = await paidByTransfer("only_repeated"), same = { reference: "TR-ONCE" }, sent = await f.transfer(refund, 4400, same), id = String(sent.body["decisionId"]);
    const [by] = await closedAs(refund) as [string], close = (after: string | null) => w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,4400,4400,$3,$4)", [fin, refund, WHY, after]);
    const back = String((await f.transferBack(id)).body["decisionId"]), kinds = async () => (await transfersOf(b)).map((d) => d["kind"]);
    const late_ = await f.transfer(refund, 4400, same);
    assert.deepEqual([late_.httpStatus, late_.body["error"], late_.body["decisionId"], await confirmed(late.id), await kinds()], [409, "taken_back_since", back, 0, ["transfer_confirmed", "transfer_taken_back"]]);
    assert.deepEqual([(await f.transfer(refund, 4400, { ...same, afterDecisionId: id })).body["error"], (await f.transfer(refund, 4400, { ...same, afterDecisionId: "x" })).httpStatus, (await f.transfer(refund, 100, { reference: "TR-NEVER", afterDecisionId: back })).body["error"]], ["taken_back_since", 400, "not_confirmed_before"]);
    const twice = await f.transfer(refund, 4400, { ...same, afterDecisionId: back });
    assert.deepEqual([twice.httpStatus, await confirmed(late.id), (await f.transfer(refund, 4400, same)).body["replayed"]], [200, 4400, true], "the bank had made a mistake: it did arrive");
    const gone = String((await f.transferBack(String(twice.body["decisionId"]))).body["decisionId"]);
    assert.deepEqual([(await f.transfer(refund, 4400, { ...same, afterDecisionId: back })).body["decisionId"], await confirmed(late.id)], [gone, 0], "that was the taking back before the last one");
    // The same for the entry itself.
    const opened = String((await f.reopened(refund)).body["decisionId"]);
    assert.deepEqual([await close(null), await close(by), (await closedAs(refund))[0]], [{ refused: "opened_again", decisionId: opened }, { refused: "opened_again", decisionId: opened }, null]);
    const closed = await close(opened);
    assert.deepEqual([closed["refused"], (await closedAs(refund))[0], await listed(refund)], [undefined, closed["decisionId"], [["transfer_not_confirmed", 4400]]]);
    // That transfer belongs to the entry before, so it is confirmed for this one by naming the end of that one.
    assert.deepEqual([(await f.transfer(refund, 4400, { ...same, afterDecisionId: opened })).httpStatus, await said(late.id)], [200, [200, "duplicate_returned"]]);
  });

  it("part of the payment is refunded by hand after the Buddy was paid out, and a transfer counts for another part: Rumazi's part of the fee goes back for both, whichever comes first", async () => {
    for (const handFirst of [false, true]) {
      const { b, refund } = await bouncedAfterPayout(`fee_for_both_${handFirst}`), byHand = async () => { sim.control.refundByHand(await w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]), 1100); await deliver(); };
      if (handFirst) await byHand();
      assert.equal((await f.transfer(refund, 1100)).httpStatus, 200);
      if (!handFirst) { assert.equal(await balance(b), 0, "9.00 of the 11.00 had been kept from that payout"); await byHand(); }
      assert.equal(await balance(b), -900, `${handFirst}: 11.00 went back once more, and 2.00 of them were Rumazi's`);
    }
  });

  it("a closed refund was made after all, and a transfer counts for another one: Rumazi's part of the fee goes back for both", async () => {
    const { b, refund } = await entered("fee_for_made");
    await madeAfterAll(refund);
    assert.equal((await requestBookingRefund(deps, { bookingId: b.booking, paymentId: b.payment, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "the-other" })).httpStatus, 202);
    await deliver();
    const other = await w.one<string>("SELECT id FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 AND id<>$2", [b.payment, refund]);
    sim.control.settleRefund(await w.one<string>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE id=$1", [other]), "failed");
    await deliver();
    await givenUp(other, 1100, 1100);
    assert.equal((await f.transfer(other, 1100)).httpStatus, 200);
    for (const step of ["listed", "settled"]) {
      if (step === "settled") assert.equal((await f.settledMade(refund, 0)).httpStatus, 200);
      assert.equal((await net(b.payment)) - (await w.one<number>("SELECT public.rab_kept_for_transfers($1)::int", [b.payment])), 1800, `${step}: as after two refunds of 11.00`);
      assert.equal(await w.one("SELECT public.rab_transfer_held(jsonb_populate_record(p,'{\"platform_fee_refunded_minor\":200}'))::int FROM public.rent_buddy_booking_payments p WHERE p.id=$1", [b.payment]), 900, `${step}: also where Rumazi's part had not gone back with the one that failed`);
    }
    assert.deepEqual(await paidNow(b), ["requested", 1800, 0, 1], f.trouble());
  });

  it("more came back to a payment that had been paid out than was entered: the part that Finance has confirmed does not wait as well, and the rest is the Buddy's", async () => {
    const b = await earned("came_back_twice"), { closes } = (await refunded(b, b.payment, 1100), await disputed(b.payment, 1000));
    assert.deepEqual(await planning(2, b.payment), [null], f.trouble());
    const payout = (await payoutOf(b.payment))!;
    assert.equal(await send(payout), "requested", f.trouble());
    await arrives(payout);
    const refund = await bounced(b.payment);
    await givenUp(refund, 1100, 1100);
    await closes("won", 1);
    const theirs = 2700 - ((await payoutRow(payout))["amount"] as number);
    assert.ok(theirs > 0, "10.00 were in dispute");
    const seen = [await balance(b)];
    for (const minor of [500, 600]) { assert.equal((await f.transfer(refund, minor)).httpStatus, 200); seen.push(await balance(b)); }
    assert.deepEqual(seen, [theirs, theirs, theirs], "what the dispute had held is theirs, whatever is confirmed of the other");
  });

  it("the transfer is confirmed after an older server had planned the payout: the payout is less by that much when it leaves", async () => {
    const { b, refund } = await entered("planned_before"), payout = await plannedByOlder(b.payment);
    assert.equal((await payoutRow(payout))["amount"], NET + 200, "Rumazi had given back 2.00 of its fee with that refund");
    assert.equal((await f.transfer(refund, 1100)).httpStatus, 200);
    assert.deepEqual([await send(payout, older()), asked(b), (await payoutRow(payout))["state"]], ["transfer_not_counted", 0, "planned"], "a server that does not know of transfers cannot send the old amount");
    assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"], await balance(b)], ["requested", NET - 900, 0], f.trouble());
  });

  it("the fee: what is kept from the Buddy for a confirmed transfer is what a refund would have taken, whether Rumazi's part had gone back with the failed one or not", async () => {
    const b = await earned("transfer_fee");
    await refunded(b, b.payment, 1100);
    await givenUp(await bounced(b.payment), 1100, 1100);
    const [r] = await w.all<Json>("SELECT f.id, to_jsonb(p) AS p FROM public.rent_buddy_payment_refunds f JOIN public.rent_buddy_booking_payments p ON p.id=f.booking_payment_id WHERE p.id=$1", [b.payment]);
    const kept = (over: Json) => w.one<number>("SELECT public.rab_transfer_held(jsonb_populate_record(NULL::public.rent_buddy_booking_payments,$1))::int", [JSON.stringify({ ...r!["p"], ...over })]);
    assert.deepEqual([await kept({}), await w.one("SELECT public.rab_kept_for_transfers($1)::int", [b.payment])], [0, 0], "nothing is confirmed");
    assert.equal((await f.transfer(r!["id"], 1100)).httpStatus, 200);
    const net = (over: Json) => { const p = { ...r!["p"], ...over }; return p.amount_captured_minor - p.platform_fee_collected_minor - p.amount_refunded_minor + p.platform_fee_refunded_minor; };
    // [refunded before, fee returned before] and what is then left for the Buddy.
    const left = []; for (const [amount_refunded_minor, platform_fee_refunded_minor] of [[0, 200], [0, 0], [1100, 200], [1100, 0], [1100, 400]] as const) { const over = { amount_refunded_minor, platform_fee_refunded_minor }; left.push(net(over) - (await kept(over))); }
    assert.deepEqual(left, [2700, 2700, 1600, 1600, 1800], "nothing here refunded the 11.00 that went back before: Rumazi returns no part of its fee for those");
    // Support refunds 11.00 for something else. That is a refund of ours, and it has its part of the fee beside the transfer's.
    const more = await requestBookingRefund(deps, { bookingId: b.booking, paymentId: b.payment, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "something-else" });
    assert.equal(more.httpStatus, 202, JSON.stringify(more.body));
    await deliver();
    const [now] = await w.all<Json>("SELECT amount_refunded_minor::int AS amount_refunded_minor, platform_fee_refunded_minor::int AS platform_fee_refunded_minor FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]);
    const then = []; for (const over of [now!, { amount_refunded_minor: 1100, platform_fee_refunded_minor: 0 }, { amount_refunded_minor: 1100, platform_fee_refunded_minor: 400 }]) then.push(net(over) - (await kept(over)));
    assert.deepEqual([now, then], [{ amount_refunded_minor: 1100, platform_fee_refunded_minor: 200 }, [1800, 1600, 1800]]);
  });

  if (all) it("the same booking with a lower price: its refund is due, it is settled once the transfer is confirmed, and the refund is due again when that came back or was never sent", async () => {
    const b = await f.paid("due_and_settled", f.withChanges), by = f.withChanges;
    await w.db.query("UPDATE public.rent_buddy_bookings SET reviewed_total_minor=4000 WHERE id=$1", [b.booking]);
    const change = await w.one<Json>("SELECT public.rab_material_change_open($1,'buddy',3000,false,600,'synthetic change',$2,$3)", [b.booking, randomUUID(), b.user]);
    assert.ok(change["change"], JSON.stringify(change));
    /** What the booking side shows after Finance has worked it out again: its word, and what is still to go back. */
    const shown = async () => { await settleBookingChanges(by, b.booking); await f.deliver(by); await settleBookingChanges(by, b.booking); await workOutObligation(by, b.booking);
      return Object.values((await w.all<Json>("SELECT payment_status, finance_refund_minor::int FROM public.rab_material_change_payment_state WHERE booking_id=$1", [b.booking]))[0]!); };
    assert.deepEqual(await shown(), ["settled", 0], "11.00 went back at Stripe");
    const refund = await bounced(b.payment);
    assert.deepEqual(await shown(), ["refund_due", 1100]);
    await givenUp(refund, 1100, 1100);
    assert.deepEqual([await shown(), await listed(refund)], [["refund_due", 1100], [["transfer_not_confirmed", 1100]]], "entered, and not confirmed");
    const part = await f.transfer(refund, 400);
    assert.deepEqual([part.httpStatus, await shown()], [200, ["refund_due", 700]]);
    const rest = await f.transfer(refund, 700);
    assert.deepEqual([rest.httpStatus, await shown(), await listed(refund)], [200, ["settled", 0], []]);
    for (const sent of [part, rest]) assert.equal((await f.transferBack(String(sent.body["decisionId"]))).httpStatus, 200);
    assert.deepEqual(await shown(), ["refund_due", 1100], "the bank sent both back");
    assert.equal((await f.reopened(refund)).httpStatus, 200);
    assert.deepEqual([await shown(), await listed(refund)], [["refund_due", 1100], []]);
    const p = await by.store.listPaymentsForBooking(b.booking), r = await by.store.listRefundsForPayment(b.payment); assert.ok(p.ok && r.ok);
    assert.equal((await repeatRefund(by, p.value.find((x) => x.id === b.payment)!, r.value.find((x) => x.id === refund)!)).httpStatus, 202);
    assert.deepEqual([await shown(), await w.one("SELECT amount_refunded_minor::int FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment])], [["settled", 0], 1100], "sent once more at Stripe, and once only");
  });

  it("a booking that was cancelled and paid back by transfer: its rescue is refunded once the transfer is confirmed, and is Finance's again when that came back", async () => {
    const b = await f.paid("rescue_transfer"), state = () => w.one<string>("SELECT public.rab_rescue_finance_state(b) FROM public.rent_buddy_bookings b WHERE b.id=$1", [b.booking]);
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled_by_buddy' WHERE id=$1", [b.booking]);
    await refunded(b, b.payment);
    assert.equal(await state(), "refunded");
    const refund = await bounced(b.payment);
    await givenUp(refund, 4400);
    assert.notEqual(await state(), "refunded");
    // The sweep has looked, and left it to a person. Each command of Finance hands it back to the sweep, and one that is refused does not.
    await w.db.query("INSERT INTO public.rab_late_rescues(offer_id,generation,reported_at,cutoff,policy_version,hard_return_at,close_reason,outcome,closed_at,finance_state) VALUES($1,1,now(),now(),1,now(),'traveler_closed','closed',now(),'payment_review')", [b.booking]);
    const handedBack = async (press: () => Promise<SliceOutcome>): Promise<[number, string]> => {
      await w.db.query("UPDATE public.rab_late_rescues SET finance_state='payment_review' WHERE offer_id=$1", [b.booking]);
      const r = await press();
      if (r.httpStatus === 200) last = String(r.body["decisionId"]);
      return [r.httpStatus, await w.one<string>("SELECT finance_state FROM public.rab_late_rescues WHERE offer_id=$1", [b.booking])];
    };
    let last = "";
    const back = () => f.transferBack(last);
    assert.deepEqual([await handedBack(() => f.transfer(refund, 4401)), await handedBack(() => f.transfer(refund, 4400)), await state()], [[409, "payment_review"], [200, "reconcile"], "refunded"]);
    assert.deepEqual([await handedBack(back), await state() === "refunded"], [[200, "reconcile"], false]);
    assert.deepEqual([await handedBack(() => f.reopened(refund, { closedBy: randomUUID() })), await handedBack(() => f.reopened(refund)), await state() === "refunded"], [[409, "payment_review"], [200, "reconcile"], false]);
    await givenUp(refund, 4400, 4400, last);
    // Stripe says that the refund was made after all.
    await w.db.query("ALTER TABLE public.rent_buddy_booking_payments DISABLE TRIGGER rab_rescue_payment_changed");
    try {
      await madeAfterAll(refund);
      assert.deepEqual([await handedBack(() => f.settledMade(refund, 4401)), await handedBack(() => f.settledMade(refund, 0)), await state()], [[409, "payment_review"], [200, "reconcile"], "refunded"]);
    } finally { await w.db.query("ALTER TABLE public.rent_buddy_booking_payments ENABLE TRIGGER rab_rescue_payment_changed"); }
  });

  it("a booking is cancelled after Ana had 11.00 of it twice: the full refund sends the missing 22.00, and then it counts as refunded. When Ana returned them, it is Finance's again", async () => {
    const b = await f.paid("cancelled_after_twice"), state = () => w.one<string>("SELECT public.rab_rescue_finance_state(b) FROM public.rent_buddy_bookings b WHERE b.id=$1", [b.booking]);
    await refunded(b, b.payment, 1100);
    const refund = await bounced(b.payment);
    await givenUp(refund, 1100, 1100);
    assert.equal((await f.transfer(refund, 1100)).httpStatus, 200);
    await madeAfterAll(refund);
    const id = String((await f.settledMade(refund, 1100)).body["decisionId"]), sent = sentRefunds();
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled_by_buddy' WHERE id=$1", [b.booking]);
    const cancel = () => requestBookingRefund(deps, { bookingId: b.booking, actorUserId: fin, actorIsAdmin: true, trigger: "provider_cancelled" });
    assert.notEqual(await state(), "refunded");
    assert.equal((await cancel()).httpStatus, 202);
    await deliver();
    await cancel();
    await deliver();
    const all_ = (await refundsOf(b.payment)).at(-1)!["id"] as string;
    assert.deepEqual([sentRefunds() - sent, await backWith(b.payment), await state(), await reported(b.payment, refund, all_)], [1, { refunded: 3300, outside: 1100, left: 0 }, "refunded", []], f.trouble());
    assert.equal((await f.settledMade(refund, 0, { closedBy: id })).httpStatus, 200);
    assert.deepEqual([await backWith(b.payment), await state(), await reported(b.payment, refund, all_)], [{ refunded: 3300, outside: 0, left: 1100 }, "payment_review", [["full_refund_incomplete", 1100]]], "nothing sends it by itself");
  });

  it("a cancelled booking was closed, and the transfer that Ana had twice counts for another booking's refund since: the closed one is looked at again, and once more when that is taken back", async () => {
    const b = await f.paid("rescue_moved"), one = { reference: "RESCUE-MOVED" }, now_ = () => w.one<string>("SELECT finance_state FROM public.rab_late_rescues WHERE offer_id=$1", [b.booking]);
    await refunded(b, b.payment, 1100);
    const refund = await bounced(b.payment);
    await givenUp(refund, 1100, 1100);
    assert.equal((await f.transfer(refund, 1100, one)).httpStatus, 200);
    await madeAfterAll(refund);
    assert.equal((await f.settledMade(refund, 1100)).httpStatus, 200);
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled_by_buddy' WHERE id=$1", [b.booking]);
    assert.equal((await everything(b, deps, "provider_cancelled")).httpStatus, 202);
    await deliver();
    await w.db.query("INSERT INTO public.rab_late_rescues(offer_id,generation,reported_at,cutoff,policy_version,hard_return_at,close_reason,outcome,closed_at,finance_state) VALUES($1,1,now(),now(),1,now(),'traveler_closed','closed',now(),'reconcile')", [b.booking]);
    /** What the sweep finds. */
    const swept = async () => { await w.db.query("UPDATE public.rab_late_rescues r SET finance_state=public.rab_rescue_finance_state(x) FROM public.rent_buddy_bookings x WHERE x.id=r.offer_id AND x.id=$1", [b.booking]); return now_(); };
    const other = await entered("rescue_moved_other"), first = await swept(), moved = await f.transfer(other.refund, 1100, one);
    assert.deepEqual([first, moved.httpStatus, await now_(), await swept()], ["refunded", 200, "reconcile", "payment_review"], JSON.stringify(moved.body));
    assert.deepEqual([(await f.transferBack(String(moved.body["decisionId"]))).httpStatus, await now_(), await swept()], [200, "reconcile", "refunded"]);
  });

  it("nobody decides about a booking of their own, also not as one of Finance", async () => {
    const b = await earned("own_booking"), late = await again(b);
    await refunded(b, late.id);
    await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [b.user]);
    try { assert.deepEqual([await said(late.id, null, { operatorUserId: b.user }), await written(b)], [[403, "own_booking"], []]); }
    finally { await w.db.query("DELETE FROM public.rab_finance_operators WHERE user_id=$1", [b.user]); }
    const own = (user: string) => w.one<boolean>("SELECT public.rab_own_booking($1,$2)", [user, b.booking]);
    const leads = (user: string | null) => w.db.query("UPDATE public.rent_buddy_bookings SET group_lead_id=$2 WHERE id=$1", [b.booking, user]);
    await leads(fin);
    assert.deepEqual([await own(fin), await said(late.id), await written(b)], [true, [403, "own_booking"], []], "the one who leads the group");
    await leads(null);
    assert.deepEqual([await own(b.user), await own(w.id.ana), await own(fin), await said(late.id)], [true, true, false, [200, "duplicate_returned"]]);
  });

  it("the rescue of the booking was closed and waited for a person: the decision hands it back to the sweep, and a refused one does not", async () => {
    const b = await earned("rescued"), late = await again(b);
    await w.db.query("INSERT INTO public.rab_late_rescues(offer_id,generation,reported_at,cutoff,policy_version,hard_return_at,close_reason,outcome,closed_at,finance_state) VALUES($1,1,now(),now(),1,now(),'traveler_closed','closed',now(),'payment_review')", [b.booking]);
    const rescue = () => w.one<string>("SELECT finance_state FROM public.rab_late_rescues WHERE offer_id=$1", [b.booking]);
    // The sweep looks, and leaves it to a person.
    const swept = async () => { await w.db.query("UPDATE public.rab_late_rescues r SET finance_state=public.rab_rescue_finance_state(x) FROM public.rent_buddy_bookings x WHERE x.id=r.offer_id AND x.id=$1", [b.booking]); return rescue(); };
    // Any new report about a payment hands the rescue back to the sweep as well (4207), and the command may book one. Not here, where only the decision counts.
    const reports = (on: boolean) => w.db.query(`ALTER TABLE public.rent_buddy_booking_payments ${on ? "ENABLE" : "DISABLE"} TRIGGER rab_rescue_payment_changed`);
    await reports(false);
    try {
      assert.deepEqual([(await said(late.id))[0], await rescue()], [409, "payment_review"]);
      await refunded(b, late.id);
      assert.deepEqual([await swept(), await said(late.id), await rescue()], ["payment_review", [200, "duplicate_returned"], "reconcile"]);
    } finally { await reports(true); }
    assert.notEqual(await swept(), "payment_review", "nothing waits for a person any more");
  });

  it("two people decide at once: one decision, and never both payments", async () => {
    const b = await earned("at_once"), late = await again(b);
    await refunded(b, late.id);
    await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner') ON CONFLICT DO NOTHING", [fin2]);
    try {
      const all = await Promise.all([decide(late.id), decide(late.id, null, { operatorUserId: fin2 }), decide(b.payment), decide(late.id), decide(b.payment, late.id), decide(late.id, b.payment)]);
      const won = (await written(b))[0]!;
      assert.equal((await written(b)).length, 1);
      assert.equal(all.filter((r) => r.httpStatus === 200 && r.body["replayed"] === false).length, 1);
      assert.ok(all.every((r) => r.httpStatus === 409 || r.body["decisionId"] === won["id"]), JSON.stringify(all.map((r) => r.body)));
      assert.deepEqual([await waits(b), won["payment_id"] === late.id ? won["kind"] : won["replaces_id"]], [false, won["payment_id"] === late.id ? "duplicate_returned" : late.id]);
    } finally { await w.db.query("DELETE FROM public.rab_finance_operators WHERE user_id=$1", [fin2]); }
  });

  // ── how a second payment is given back ─────────────────────────────────────

  const atStripe = async (method: "GET" | "POST", path: string, account: string | null, fields: Array<[string, string]>) => {
    const r = await sim.transport({ method, path, query: method === "GET" ? fields : [], form: method === "POST" ? fields : [],
      headers: { Authorization: "Bearer sk_test_by_hand", ...(method === "POST" && { "Idempotency-Key": randomUUID() }), ...(account && { "Stripe-Account": account }) } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as Json;
  };
  for (const fee of ["with it", "later", "never"] as const) it(`the second payment is refunded at Stripe by hand before any payout, and Rumazi's fee goes back ${fee}: ${fee === "never" ? "the Buddy is short of that fee, and the report names it" : "the Buddy has lost nothing"}`, async () => {
    const b = await earned(`fee_back_${fee.replace(" ", "_")}`), late = await again(b), account = b.recipient;
    if (fee === "with it") await atStripe("POST", "/v1/refunds", account, [["payment_intent", late.ref], ["amount", "4400"], ["refund_application_fee", "true"]]);
    else sim.control.refundByHand(late.ref, 4400);
    await deliver();
    const short = fee === "with it" ? [0, []] : [-800, [["refund_fee_not_returned", 800]]];
    assert.deepEqual([await balance(b), await findings(b, late.id)], short);
    assert.deepEqual([await said(late.id), await waits(b), await balance(b)], [[200, "duplicate_returned"], false, short[0]], "the decision is no matter of the fee");
    if (fee !== "later") return;
    const charge = (await atStripe("GET", `/v1/payment_intents/${late.ref}`, account, [["expand[]", "latest_charge"]]))["latest_charge"] as Json;
    await atStripe("POST", `/v1/application_fees/${charge["application_fee"]}/refunds`, null, [["amount", "800"]]);
    await deliver();
    assert.deepEqual([await balance(b), await findings(b, late.id)], [0, []]);
  });

  it("support says which payment goes back, also once the first one was paid out; without a choice nothing does, and every other reason gives back both", async () => {
    const ask = async (b: Earned, trigger: "support_decision" | "service_unavailable", paymentId?: string) => {
      const r = await requestBookingRefund(deps, { bookingId: b.booking, actorUserId: fin, actorIsAdmin: true, trigger, ...(trigger === "support_decision" && { amountMinor: 4400 }), ...(paymentId && { paymentId }), requestKey: "from-the-app" });
      await deliver();
      return [r.httpStatus, r.body["error"], (await w.all<Json>("SELECT amount_refunded_minor::int AS back FROM public.rent_buddy_booking_payments WHERE booking_id=$1 ORDER BY attempt_no", [b.booking])).map((x) => x["back"]), await balance(b)];
    };
    const one = await earned("app_support"), late = await again(one);
    assert.deepEqual(await ask(one, "support_decision"), [409, "payment_choice_required", [0, 0], 0]);
    assert.deepEqual([await ask(one, "support_decision", late.id), await said(late.id)], [[202, undefined, [0, 4400], 0], [200, "duplicate_returned"]]);
    const both = await earned("app_all");
    await again(both);
    assert.deepEqual(await ask(both, "service_unavailable"), [202, undefined, [4400, 4400], 0]);
    const { b, settle } = await paidOutThenLost("app_paid_out");
    await settle();
    const second = await again(b);
    assert.deepEqual([await ask(b, "support_decision"), await ask(b, "support_decision", b.payment)], [[409, "payment_choice_required", [0, 0], 0], [409, "prior_payout_review", [0, 0], 0]]);
    assert.deepEqual([await ask(b, "support_decision", second.id), await said(second.id)], [[202, undefined, [0, 4400], 0], [200, "duplicate_returned"]]);
  });

  // ── what the Buddy was already paid ────────────────────────────────────────

  /** The first payment was paid out, and lost after that. Then the traveller paid again. */
  async function paidOutThenLost(name: string) {
    const b = await earned(name);
    await planning(2, b.payment);
    const payout = (await payoutOf(b.payment))!;
    assert.equal(await send(payout), "requested");
    const settle = async () => { sim.control.payPayout((await payoutRow(payout))["payout_ref"]); await deliver(); };
    return { b, payout, settle };
  }

  const party = (b: Earned) => w.one<string>("SELECT recipient_party_id FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]);
  /** Beside the charges of the next payout: more to pay, or what it keeps back. */
  const balance = async (b: Earned) => w.one<number>("SELECT public.rab_payout_balance($1,'USD',NULL)::int", [await party(b)]);
  const arrives = async (payout: string) => { sim.control.payPayout((await payoutRow(payout))["payout_ref"]); await deliver(); };
  /** Finance writes off what the Buddy owes for the first payment, or for this one. */
  const writtenOff = async (b: Earned, amountMinor = NET, paymentId = b.payment, seenMinor = NET): Promise<[number, unknown]> => {
    const off = await writeOffDebt(supabaseDisputeFinance(f.bridge.client), { partyId: await party(b), currency: "USD", operatorUserId: fin, reason: WHY, paymentId, amountMinor, seenMinor });
    return [off.httpStatus, off.body["error"]];
  };

  it("it was paid out before it was lost: Finance waits for the payout, and the loss comes off what the second payment earned", async () => {
    const { b, settle } = await paidOutThenLost("paid_then_lost"), { closes } = await disputed(b.payment);
    await closes("lost", 1);
    const late = await again(b);
    assert.deepEqual(await said(late.id, b.payment), [409, "payout_not_settled"], "the payout may not have arrived");
    await settle();
    assert.deepEqual([await said(late.id, b.payment), await planning(1, late.id)], [[200, "duplicate_replacement"], [null]]);
    assert.deepEqual([await f.payable(b), asked(b)], [0, 1], "36.00 for the booking in all");
  });

  it("and that debt is not written off after the decision: the Buddy would be paid for the booking twice. When the second payment went back as well, it can be", async () => {
    const { b, settle } = await paidOutThenLost("then_written_off");
    await settle();
    const { closes } = await disputed(b.payment);
    await closes("lost", 1);
    const late = await again(b), off = () => writtenOff(b);
    assert.deepEqual(await off(), [409, "payment_replaced"], "nothing is replaced yet, but what she paid now may take its place");
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    assert.deepEqual([await off(), await f.payable(b)], [[409, "payment_replaced"], 0]);
    // The report about that loss is contradicted, so the decision does not stand for now. It can stand again.
    await closes("won", 2);
    assert.equal((await off())[1], "payment_replaced");
    await closes("lost", 3);
    await refunded(b, late.id);
    // That refund can still fail at the bank. Finance says first that the second payment is gone for good.
    assert.deepEqual([await off(), await said(late.id), await standing(b, b.payment, late.id)], [[409, "payment_replaced"], [200, "duplicate_returned"], ["undecided", "settled"]]);
    assert.deepEqual([await off(), await f.payable(b)], [[200, undefined], 0], f.trouble());
  });

  it("nor when the old payout turns up only after the second payment has left: the Buddy has both, and pays one back from later earnings", async () => {
    const b = await earned("found_later");
    await planning(2, b.payment);
    const old = (await payoutOf(b.payment))!, { closes } = await disputed(b.payment);
    await closes("lost", 1);
    const late = await again(b);
    // An older server had sent that plan and written nothing. This worker takes it back, as one that was never sent.
    assert.deepEqual([await send(old), (await payoutRow(old))["state"], await said(late.id, b.payment), await planning(1, late.id)], [TWICE, "carried_forward", [200, "duplicate_replacement"], [null]]);
    const next = (await payoutOf(late.id))!;
    assert.deepEqual([await send(next), (await payoutRow(next))["amount"]], ["requested", NET]);
    await arrives(next);
    sim.control.payPayout(sim.control.payoutByHand(b.recipient, NET, { metadata: { portava_ref_kind: "rab_monthly_payout", portava_ref_id: old } }));
    for (const d of sim.control.deliveries()) assert.equal((await processPaymentWebhook(deps, d)).httpStatus, 503);
    const found = await reconcilePayout(deps, supabasePayoutFinance(f.bridge.client), { payoutId: old, operatorUserId: fin, reason: WHY });
    assert.deepEqual([found.body["outcome"], await payoutOf(b.payment), await balance(b), await f.payable(b)], ["paid", old, -NET, -NET]);
    assert.deepEqual([await writtenOff(b), await writtenOff(b, 1), await balance(b)], [[409, "payment_replaced"], [409, "payment_replaced"], -NET]);
    const other = await f.completed(await f.another(b));
    await planning(1, other.payment);
    assert.deepEqual([await payoutOf(other.payment), asked(b)], [null, 1], "all of the next booking goes to the debt");
  });

  it("part of the second payment went back: that debt comes off what the Buddy earns, and no part of it is written off while that payment counts", async () => {
    const { b, settle } = await paidOutThenLost("part_went_back");
    await settle();
    const { closes } = await disputed(b.payment);
    await closes("lost", 1);
    const late = await again(b);
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    await refunded(b, late.id, 1100); // 9.00 of it was the Buddy's
    // The refund may fail, and a lost dispute may be won. Then it earns more again than it does now.
    assert.deepEqual([await writtenOff(b, 900), await balance(b)], [[409, "payment_replaced"], -3600], f.trouble());
    assert.deepEqual([await planning(1, late.id), asked(b), await f.payable(b)], [[null], 1, -900], "what was paid out at first, and nothing more");
  });

  it("the second payment has been paid out less that debt, and then the dispute is won after all: nothing more goes to the Buddy until Finance has decided again", async () => {
    const { b, settle } = await paidOutThenLost("won_after_all");
    await settle();
    const { dispute, closes } = await disputed(b.payment);
    await closes("lost", 1);
    const late = await again(b), other = await f.completed(await f.another(b));
    assert.deepEqual([await said(late.id, b.payment), await planning(1, late.id, other.payment)], [[200, "duplicate_replacement"], [null, null]]);
    const payout = (await payoutOf(late.id))!;
    assert.deepEqual([await payoutOf(other.payment), (await payoutRow(payout))["amount"], await send(payout)], [payout, NET, "requested"], "36.00 for two bookings, because 36.00 had been paid before");
    await arrives(payout);
    await closes("won", 2);
    const settled = await settleDispute(deps, supabaseDisputeFinance(f.bridge.client), { paymentId: b.payment, disputeRef: dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor: 800 });
    assert.equal(settled.httpStatus, 200, JSON.stringify(settled.body));
    // The traveller has paid for the booking twice now, and the Buddy has been paid for it once.
    const plans = () => w.one<number>("SELECT count(*)::int FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1", [b.recipient]), before = await plans();
    assert.deepEqual([await standing(b, b.payment, late.id), await waits(b), await balance(b)], [["reopened", "undecided"], true, 0]);
    await planning(1); await planning(2);
    assert.deepEqual([await plans(), asked(b)], [before, 2], "and no payout is planned for what came back");
    assert.deepEqual(await w.all("SELECT finding FROM public.rab_loss_findings() WHERE record IN ($1,$2,$3)", [b.payment, late.id, await party(b)]), [], "the books agree with both payments");
    // Their other bookings are paid as always, and the payout says for each charge what it paid for it.
    const third = await f.completed(await f.another(b));
    await w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-interval '1 month', dispute_window_expires_at=dispute_window_expires_at-interval '1 month' WHERE id=$1", [third.booking]);
    assert.deepEqual(await planning(3, third.payment), [null]);
    const alone = (await payoutOf(third.payment))!;
    assert.deepEqual([await send(alone), (await payoutRow(alone))["amount"], await w.one("SELECT settled FROM public.rent_buddy_monthly_payouts WHERE id=$1", [alone])], ["requested", NET, { [third.payment]: NET }], f.trouble());
    await arrives(alone);
    // Finance gives the second payment back, at Stripe: it was paid out. The first one counts again, and pays what that one had brought.
    sim.control.refundByHand(late.ref, 4400);
    await deliver();
    const settledUp = [800, 800]; // but for the fee that Portava had given back for the loss
    assert.deepEqual([await balance(b), await f.payable(b)], settledUp);
    assert.deepEqual([await said(late.id), await waits(b), await balance(b), await f.payable(b)], [[200, "duplicate_returned"], false, ...settledUp], f.trouble());
  });

  it("the dispute is won before the second payment has been paid out: that one waits, and the Buddy keeps what the first one had paid", async () => {
    const { b, settle } = await paidOutThenLost("won_in_time");
    await settle();
    const { dispute, closes } = await disputed(b.payment);
    await closes("lost", 1);
    const late = await again(b);
    assert.deepEqual([await said(late.id, b.payment), await balance(b)], [[200, "duplicate_replacement"], -NET]);
    await closes("won", 2);
    assert.equal((await settleDispute(deps, supabaseDisputeFinance(f.bridge.client), { paymentId: b.payment, disputeRef: dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor: 800 })).httpStatus, 200);
    assert.deepEqual([await standing(b, b.payment), await planning(1, late.id), await balance(b)], [["reopened"], [TWICE], 800], "nothing is kept back from their other bookings");
  });

  for (const order of ["both are sent at the same moment", "the second payment goes first", "the second payment left without an answer from Stripe"]) it(`the dispute is won while the second payment is planned and not sent, and what came back is planned as well; ${order}: only one of the two leaves`, async () => {
    const { b, settle } = await paidOutThenLost("both_open");
    await settle();
    const { dispute, closes } = await disputed(b.payment);
    await closes("lost", 1);
    const late = await again(b), others: Earned[] = [];
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    // Two other bookings pay the debt first: 36.00 leave for them, and nothing is owed any more.
    for (let i = 0; i < 2; i++) others.push(await f.completed(await f.another(b)));
    await w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-interval '1 month', dispute_window_expires_at=dispute_window_expires_at-interval '1 month' WHERE id=ANY($1)", [others.map((o) => o.booking)]);
    assert.deepEqual(await planning(3, ...others.map((o) => o.payment)), [null, null]);
    const early = (await payoutOf(others[0]!.payment))!;
    assert.deepEqual([await send(early), (await payoutRow(early))["amount"]], ["requested", NET]);
    await arrives(early);
    assert.deepEqual([await planning(1, late.id), await balance(b)], [[null], 0]);
    const second = (await payoutOf(late.id))!, came = 800; // the fee that Portava had given back for the loss, and gives up
    if (order.includes("without an answer")) {
      f.through(async (r) => { if (r.method === "POST" && r.path === "/v1/payouts") throw new Error("socket hang up (stub)"); return sim.transport(r); });
      await send(second);
      f.through(null);
      assert.equal((await payoutRow(second))["failure_code"], "no_answer_recorded");
    }
    await closes("won", 2);
    assert.equal((await settleDispute(deps, supabaseDisputeFinance(f.bridge.client), { paymentId: b.payment, disputeRef: dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor: 800 })).httpStatus, 200);
    await planning(4); // a month without a payout of this Buddy
    const credit = await w.all<Json>("SELECT id, amount_minor::int AS amount FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state='planned' AND booking_payment_ids='{}'", [b.recipient]);
    if (order.includes("without an answer")) return assert.deepEqual([credit, await waits(b)], [[], true], "it may have arrived, so nothing else leaves");
    assert.deepEqual([credit.map((c) => c["amount"]), await waits(b)], [[NET + came], true]);
    const ids = [second, credit[0]!["id"] as string];
    const sent = order.includes("same moment") ? await Promise.all(ids.map((id) => send(id))) : [await send(ids[0]!), await send(ids[1]!)];
    assert.deepEqual([sent[1], (await payoutRow(second))["payout_ref"], await payoutOf(late.id), asked(b)], ["requested", null, null, 3], `36.00 for each of the three bookings, and ${came} of the fee: ${JSON.stringify(sent)} ${f.trouble()}`);
    assert.deepEqual([await planning(1, late.id), await balance(b)], [[TWICE], 0]);
  });

  const ref = (id: string) => w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [id]);
  /** Finance takes back what write-offs cover nothing any more, all of it. */
  const takenBack = async (b: Earned, seenMinor: number) => { const r = await w.one<Json>("SELECT public.rab_write_off_debt($1,$2,'USD',NULL,NULL,$3,$4)", [fin, await party(b), seenMinor, WHY]); return r["refused"] ?? r["takenBackMinor"]; };
  const findings = async (b: Earned, ...payments: string[]) => (await w.all<Json>("SELECT finding, minor::int AS minor FROM public.rab_loss_findings() WHERE record=ANY($1) ORDER BY 1", [[...payments, await party(b)]])).map((x) => [x["finding"], x["minor"]]);

  // 36.00 for each booking. The first payment is paid out and goes back. The second one takes its place and is paid out with
  // another booking, less that debt. Then the second one goes back as well, and Finance gives up the 36.00 that it took.
  for (const second of ["refunded by hand", "lost in a dispute"] as const) for (const first of ["the dispute about the first one is won", "the refund by hand of the first one fails"] as const) for (const named of [false, true])
    it(`both payments of a booking went back, the second one ${second}, and its debt was written off${named ? " after Finance had said that it was one too many" : ""}. Then ${first}: that pays for what was given up, and the Buddy gets nothing twice`, async () => {
      const { b, settle } = await paidOutThenLost(`given_up_${second.slice(0, 4)}_${first.endsWith("won") ? "won" : "failed"}_${named}`), won = first.endsWith("won");
      await settle();
      const { dispute, closes } = won ? await disputed(b.payment) : { dispute: "", closes: async () => {} };
      const back = won ? "" : sim.control.refundByHand(await ref(b.payment), 4400);
      if (won) await closes("lost", 1); else await deliver();
      const late = await again(b), other = await f.completed(await f.another(b));
      assert.deepEqual([await said(late.id, b.payment), await planning(1, late.id, other.payment)], [[200, "duplicate_replacement"], [null, null]]);
      const payout = (await payoutOf(late.id))!;
      assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"]], ["requested", NET]);
      await arrives(payout);
      if (second === "refunded by hand") { sim.control.refundByHand(late.ref, 4400); await deliver(); } else await (await disputed(late.id)).closes("lost", 1);
      if (named) assert.deepEqual(await said(late.id), [200, "duplicate_returned"]);
      assert.deepEqual([await balance(b), await writtenOff(b, NET, late.id), await balance(b), await f.payable(b)], [-NET, [200, undefined], 0, 0], f.trouble());
      assert.deepEqual([await waits(b), await findings(b, b.payment, late.id)], [false, []]);
      if (won) {
        await closes("won", 2);
        assert.equal((await settleDispute(deps, supabaseDisputeFinance(f.bridge.client), { paymentId: b.payment, disputeRef: dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor: 800 })).httpStatus, 200);
      } else { sim.control.settleRefund(back, "failed"); await deliver(); }
      // 72.00 left for two bookings. Only the fee that Portava had given back is still theirs.
      assert.deepEqual([await balance(b), await findings(b, b.payment, late.id)], [800, [["write_off_exceeds_debt", NET]]], f.trouble());
      if (!named) assert.deepEqual(await standing(b, b.payment, late.id), ["reopened", "undecided"]);
      // Finance may say first that it was one too many, and that takes back what was given up. Or it takes that back first.
      const says = named || second === "refunded by hand", byItself = !named && says;
      if (byItself) assert.deepEqual([await said(late.id), await balance(b), await findings(b, b.payment, late.id)], [[200, "duplicate_returned"], 800, []]);
      assert.deepEqual([await takenBack(b, byItself ? 0 : NET), await balance(b), await f.payable(b)], [byItself ? 0 : NET, 800, 800]);
      if (!says) assert.deepEqual(await said(late.id), [200, "duplicate_returned"]);
      assert.deepEqual([await standing(b, b.payment, late.id), await waits(b), await findings(b, b.payment, late.id), await balance(b)], [["undecided", "settled"], false, [], 800]);
      // And the loss that is none is not written off a second time.
      assert.equal((await writtenOff(b, 1, late.id))[0], 409);
    });

  // Owner, 2026-12-23: "Yes, it stays waived". 36.00 of 44.00 are the Buddy's.
  const loses = async (b: Earned, minor: number) => { const d = await disputed(b.payment, minor); await d.closes("lost", 1); return d; };
  /** The Buddy's balance, what Finance could take back of the write-offs, and the report. */
  const debt = async (b: Earned, ...more: string[]) => [await balance(b), await w.one<number>("SELECT (public.rab_buddy_debt($1,'USD')->>'unusedWriteOffMinor')::int", [await party(b)]), await findings(b, b.payment, ...more)];
  /** This much was refunded and the Buddy was paid for the rest. These parts were lost in disputes after that, and Finance wrote off what that made the Buddy owe, or this much of it. */
  async function waived(name: string, minor: number, lost: readonly number[], part?: number) {
    const b = await earned(name);
    await earlier(b, 4);
    await refunded(b, b.payment, minor);
    const paid = (await paidNow(b, b.payment, 6))[1] as number;
    await arrives((await payoutOf(b.payment))!);
    const disputes = [];
    for (const x of lost) disputes.push(await loses(b, x));
    const owes = -(await balance(b));
    assert.deepEqual([paid, await writtenOff(b, part ?? owes, b.payment, owes), await debt(b)], [NET - minor * 9 / 11, [200, undefined], [(part ?? owes) - owes, 0, []]], f.trouble());
    return { b, owes, disputes };
  }
  const openedBy = (refund: string) => w.one<string>("SELECT public.rab_refund_opened_by($1)", [refund]), EXCEEDS = "write_off_exceeds_debt";

  for (const [minor, lost, owed, held] of [[1100, 3300, 2700, 1100], [2200, 2200, 1800, 1800]] as const) it(`${minor / 100}.00 were refunded, ${lost / 100}.00 lost, and Finance waived the ${owed / 100}.00 that the Buddy owed. The refund fails, and Ana is paid by bank transfer instead: it stays waived, and nothing asks Finance to take it back meanwhile`, async () => {
    const { b, owes } = await waived(`stays_waived_${minor}`, minor, [lost]), refund = await bounced(b.payment), at = () => debt(b, refund);
    assert.equal(owes, owed);
    // Ana is owed it, so it is held as for any refund that failed. Nothing of the write-off can be taken back.
    assert.deepEqual([await at(), await takenBack(b, 0), await at()], [[-held, 0, []], 0, [-held, 0, []]]);
    await givenUp(refund, minor, minor);
    assert.deepEqual([await at(), await takenBack(b, 0)], [[0, 0, [[WAITS, minor]]], 0]);
    const one = await f.transfer(refund, 400), first = await at(), rest = await f.transfer(refund, minor - 400);
    assert.deepEqual([one.httpStatus, first, rest.httpStatus, await at()], [200, [0, 0, [[WAITS, minor - 400]]], 200, [0, 0, []]], f.trouble());
    // The bank sends them back, one after the other: Ana has not got the money, and what was waived is waived.
    assert.equal((await f.transferBack(String(one.body["decisionId"]))).httpStatus, 200);
    assert.deepEqual(await at(), [0, 0, [[WAITS, 400]]]);
    assert.equal((await f.transferBack(String(rest.body["decisionId"]))).httpStatus, 200);
    assert.deepEqual([await at(), await takenBack(b, 0)], [[0, 0, [[WAITS, minor]]], 0]);
    assert.equal((await f.reopened(refund)).httpStatus, 200);
    assert.deepEqual([await at(), await takenBack(b, 0)], [[-held, 0, []], 0]);
    // It is paid by transfer after all. The next booking is paid out in full, and that settles nothing of this one.
    await givenUp(refund, minor, minor, await openedBy(refund));
    assert.equal((await f.transfer(refund, minor)).httpStatus, 200);
    const other = await f.completed(await f.another(b));
    assert.deepEqual([await at(), (await paidNow(b, other.payment)).slice(0, 3), await at()], [[0, 0, []], ["requested", NET, 0], [0, 0, []]], f.trouble());
    assert.deepEqual((await offs(b)).map((d) => [d["kind"], d["minor"]]), [["debt_written_off", owed]], "one record, as it was written");
  });

  it("Finance had waived only a part: no more than that stays waived when a transfer takes the refund's place", async () => {
    const { b } = await waived("partly_waived", 2200, [2200], 1000), refund = await bounced(b.payment);
    await givenUp(refund, 2200, 2200);
    assert.deepEqual([await debt(b, refund), (await f.transfer(refund, 2200)).httpStatus, await debt(b, refund)], [[0, 0, [[WAITS, 2200]]], 200, [-800, 0, []]]);
  });

  for (const outside of [0, 400]) it(`the refund fails and Finance pays Ana ${outside ? "only 4.00 of it" : "nothing of it"} by transfer: what nobody paid is no longer waived, and Finance takes back that much and no more`, async () => {
    const { b } = await waived(`closed_for_${outside}`, 1100, [3300]), refund = await bounced(b.payment), waiting = outside ? [[WAITS, outside]] : [];
    await givenUp(refund, outside, 1100);
    assert.deepEqual([await debt(b, refund), await takenBack(b, 1100 - outside), await debt(b, refund)], [[0, 1100 - outside, [...waiting, [EXCEEDS, 1100 - outside]]], 1100 - outside, [0, 0, waiting]]);
    if (outside) assert.deepEqual([(await f.transfer(refund, outside)).httpStatus, await debt(b, refund)], [200, [0, 0, []]]);
  });

  it("the refund had failed already when Finance waived the debt: what is waived does not cover the transfer that is confirmed later", async () => {
    const b = await earned("failed_before");
    await earlier(b, 4);
    await refunded(b, b.payment, 1100);
    assert.equal((await paidNow(b, b.payment, 6))[1], 2700);
    await arrives((await payoutOf(b.payment))!);
    const refund = await bounced(b.payment);
    await givenUp(refund, 1100, 1100);
    await loses(b, 3300);
    assert.deepEqual([await debt(b, refund), await writtenOff(b, 1800, b.payment, 1800), await debt(b, refund)], [[-1800, 0, [[WAITS, 1100]]], [200, undefined], [0, 0, [[WAITS, 1100]]]]);
    assert.deepEqual([(await f.transfer(refund, 1100)).httpStatus, await debt(b, refund)], [200, [-900, 0, []]]);
  });

  it("what takes the place of the refunds that a write-off knew is never more than what has gone missing of them since", async () => {
    const { b, refund } = await entered("no_more_than_missing");
    const replaced = (stands: number, open: boolean) => w.one<number>(`SELECT public.rab_refunds_replaced(p,jsonb_build_object('refundedMinor',1100,'refunds',jsonb_build_object(regexp_replace(r.idempotency_key,':again:[0-9]{1,6}$',''),1100)),$2,$3)::int
      FROM public.rent_buddy_booking_payments p JOIN public.rent_buddy_payment_refunds r ON r.booking_payment_id=p.id WHERE r.id=$1`, [refund, stands, open]);
    const at = async (open: boolean) => [await replaced(0, open), await replaced(400, open), await replaced(1100, open), await replaced(1200, open)];
    assert.deepEqual([await at(true), await at(false)], [[1100, 700, 0, 0], [0, 0, 0, 0]]);
    assert.equal((await f.transfer(refund, 1100)).httpStatus, 200);
    assert.deepEqual([await at(true), await at(false), await balance(b)], [[1100, 700, 0, 0], [1100, 700, 0, 0], 0]);
  });

  it("one refund stood when Finance waived the debt, and another one had failed before: a transfer for that other one is not covered", async () => {
    const b = await earned("two_refunds");
    await earlier(b, 4);
    for (const key of ["the-first", "the-second"]) { assert.equal((await supports(b, b.payment, 1100, key)).httpStatus, 202); await deliver(); }
    assert.equal((await paidNow(b, b.payment, 6))[1], 1800);
    await arrives((await payoutOf(b.payment))!);
    const [other, second] = (await w.all<Json>("SELECT id FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 ORDER BY created_at", [b.payment])).map((x) => String(x["id"])) as [string, string];
    await settleRef(other, "failed");
    await givenUp(other, 1100, 1100);
    await loses(b, 2200);
    assert.deepEqual([await balance(b), await writtenOff(b, 900, b.payment, 900), await debt(b, other)], [-900, [200, undefined], [0, 0, [[WAITS, 1100]]]]);
    // The one that stood fails as well, and nobody pays Ana for it: what was waived for it is not needed any more.
    await settleRef(second, "failed");
    await givenUp(second, 0, 1100);
    assert.deepEqual(await debt(b, other, second), [0, 900, [[WAITS, 1100], [EXCEEDS, 900]]]);
    assert.deepEqual([(await f.transfer(other, 1100)).httpStatus, await debt(b, other, second)], [200, [-900, 900, [[EXCEEDS, 900]]]]);
  });

  for (const [hand, open, owes] of [[1100, 0, 1600], [600, 500, 1690]] as const) it(`${hand / 100}.00 had been refunded by hand before the 11.00 that fail after the waiver: ${open ? "only the 5.00 that a transfer can still pay are awaited" : "that money stands for them, so no transfer is awaited"}, and Finance can take back the rest once it has closed the refund`, async () => {
    const b = await earned(`by_hand_before_${hand}`);
    await earlier(b, 4);
    sim.control.refundByHand(await ref(b.payment), hand);
    // In the same second the server could not tell which of the two came first, and would not send ours.
    await new Promise((done) => setTimeout(done, 1100));
    await deliver();
    assert.equal((await supports(b, b.payment, 1100, "ours")).httpStatus, 202);
    await deliver();
    await paidNow(b, b.payment, 6);
    await arrives((await payoutOf(b.payment))!);
    await loses(b, 2200);
    assert.deepEqual([await balance(b), await writtenOff(b, owes, b.payment, owes)], [-owes, [200, undefined]], f.trouble());
    const refund = await bounced(b.payment), rest = 1100 - open, spare = [EXCEEDS, rest];
    // Nobody has decided about it, so it can still be made, and then all of it is needed.
    assert.deepEqual([await debt(b, refund), await takenBack(b, 0), await position(b, b.payment)], [[0 - open, 0, []], 0, { owed: open, unclear: hand }]);
    await givenUp(refund, open, open);
    assert.deepEqual(await debt(b, refund), [0, rest, open ? [[WAITS, open], spare] : [spare]]);
    if (open) assert.equal((await f.transfer(refund, open)).httpStatus, 200);
    assert.deepEqual([await debt(b, refund), await takenBack(b, rest), await debt(b, refund)], [[0, rest, [spare]], rest, [0, 0, []]]);
  });

  // Owner, 2026-12-24, asked whether a waived debt also stays waived when Stripe completes the failed refund on a second try: yes.
  // After a lost dispute this server never sends a refund again. Stripe can make it after all, or somebody makes it there by hand.
  /** The refund that failed is made by hand in Stripe, and Finance closes ours: nothing is owed for it any more. */
  const madeByHand = async (b: Earned, refund: string, minor: number, close = true) => { const id = sim.control.refundByHand(await ref(b.payment), minor); await deliver(); if (close) await givenUp(refund, 0, 0); return id; };

  for (const [minor, lost, held] of [[1100, 3300, 1100], [2200, 2200, 1800]] as const) for (const how of ["Stripe makes it after all", "it is made by hand in Stripe"] as const) it(`${minor / 100}.00 were refunded, ${lost / 100}.00 lost, and the debt was waived. The refund fails, another booking is paid out, and then ${how}: it stays waived, and the Buddy gets the ${held / 100}.00 that this payout kept back`, async () => {
    const { b, owes } = await waived(`second_try_${minor}_${how.length}`, minor, [lost]), refund = await bounced(b.payment), at = () => debt(b, refund);
    const other = await f.completed(await f.another(b));
    assert.deepEqual([await at(), await paidNow(b, other.payment), await takenBack(b, 0)], [[-held, 0, []], ["requested", NET - held, 0, 2], 0], f.trouble());
    await arrives((await payoutOf(other.payment))!);
    if (how === "Stripe makes it after all") await madeAfterAll(refund); else await madeByHand(b, refund, minor);
    assert.deepEqual([await at(), await takenBack(b, 0), await waits(b)], [[held, 0, []], 0, false], f.trouble());
    await planning(4); // a month without a booking of this Buddy
    const [credit, ...more] = await w.all<Json>("SELECT id, amount_minor::int AS amount FROM public.rent_buddy_monthly_payouts WHERE recipient_party_id=$1 AND booking_payment_ids='{}'", [await party(b)]);
    assert.deepEqual([credit?.["amount"], more, await send(credit!["id"]), await at()], [held, [], "requested", [0, 0, []]], f.trouble());
    await arrives(credit!["id"]);
    assert.deepEqual([await at(), await f.payable(b), (await offs(b)).map((d) => [d["kind"], d["minor"]])], [[0, 0, []], 0, [["debt_written_off", owes]]], "one record, as it was written, and nothing is left to pay or to ask back");
  });

  it("without a payout in between nothing has to be taken back or written anew, however often the refund fails and is made again, by Stripe or by hand", async () => {
    const { b } = await waived("again_and_again", 1100, [3300]), refund = await bounced(b.payment), at = () => debt(b, refund);
    for (let i = 0; i < 2; i++) {
      await madeAfterAll(refund);
      assert.deepEqual([await at(), await takenBack(b, 0)], [[0, 0, []], 0]);
      assert.equal(await bounced(b.payment), refund);
      assert.deepEqual([await at(), await takenBack(b, 0)], [[-1100, 0, []], 0]);
    }
    const hand = await madeByHand(b, refund, 1100, false);
    assert.deepEqual([(await at())[1], await takenBack(b, 0)], [0, 0], "Finance has not closed ours yet");
    await givenUp(refund, 0, 0);
    assert.deepEqual([await at(), await takenBack(b, 0)], [[0, 0, []], 0]);
    // The money given by hand comes back as well: Ana is owed it again, and what was waived is waived.
    sim.control.settleRefund(hand, "failed");
    await deliver();
    assert.deepEqual([(await at()).slice(0, 2), await takenBack(b, 0)], [[-1100, 0], 0]);
    await givenUp(refund, 1100, 1100, await w.one<string>("SELECT not_repeated_by FROM public.rent_buddy_payment_refunds WHERE id=$1", [refund]));
    assert.deepEqual([(await f.transfer(refund, 1100)).httpStatus, await at(), await takenBack(b, 0), (await offs(b)).length], [200, [0, 0, []], 0, 1]);
  });

  it("only a part of the debt had been waived: no more than that stays waived", async () => {
    const { b } = await waived("second_try_partly", 2200, [2200], 1000), refund = await bounced(b.payment);
    await madeAfterAll(refund);
    assert.deepEqual([await debt(b, refund), await takenBack(b, 0)], [[-800, 0, []], 0]);
  });

  /** Two refunds of 11.00 stood when Finance waived the 18.00 that the Buddy owed for the other 22.00. */
  async function twoKnown(name: string): Promise<{ b: Earned; one: string; two: string }> {
    const b = await earned(name);
    await earlier(b, 4);
    for (const key of ["the-first", "the-second"]) { assert.equal((await supports(b, b.payment, 1100, key)).httpStatus, 202); await deliver(); }
    assert.equal((await paidNow(b, b.payment, 6))[1], 1800);
    await arrives((await payoutOf(b.payment))!);
    await loses(b, 2200);
    assert.deepEqual([await balance(b), await writtenOff(b, 1800, b.payment, 1800), await debt(b)], [-1800, [200, undefined], [0, 0, []]]);
    const [one, two] = (await w.all<Json>("SELECT id FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 ORDER BY created_at", [b.payment])).map((x) => String(x["id"])) as [string, string];
    return { b, one, two };
  }

  for (const order of ["one after the other", "at the same time"] as const) it(`both refunds that stood fail, ${order}. One is made after all, and nobody pays Ana for the other: only the part of the first one stays waived`, async () => {
    const { b, one, two } = await twoKnown(`two_known_${order.slice(0, 3)}`), at = () => debt(b, one, two);
    await settleRef(one, "failed");
    if (order === "at the same time") await settleRef(two, "failed");
    await madeAfterAll(one);
    if (order === "one after the other") { assert.deepEqual([await at(), await takenBack(b, 0)], [[0, 0, []], 0]); await settleRef(two, "failed"); }
    assert.deepEqual([(await at()).slice(1), await takenBack(b, 0)], [[0, []], 0], "the other one can still be made");
    await givenUp(two, 0, 1100);
    // 9.00 of it were the Buddy's, and the 2.00 of Portava's fee that came back with it stay with them (4393).
    assert.deepEqual([await at(), await takenBack(b, 1100), await at()], [[0, 1100, [[EXCEEDS, 1100]]], 1100, [0, 0, []]]);
    // And the one that was made fails once more, and is made once more. What stands of the write-off was said anew in between.
    await settleRef(one, "failed");
    const before = await at();
    await madeAfterAll(one);
    assert.deepEqual([before, await at(), await takenBack(b, 0)], [[-700, 0, []], [0, 0, []], 0]);
    // 11.00 more by hand is another refund, and nothing of it is waived: all that Finance took back stays taken back.
    sim.control.refundByHand(await ref(b.payment), 1100);
    await deliver();
    assert.deepEqual(await at(), [-1100, 0, []], f.trouble());
  });

  it("one refund is made after all, and for the other one a transfer is confirmed: all of it stays waived", async () => {
    const { b, one, two } = await twoKnown("two_known_mixed"), at = () => debt(b, one, two);
    for (const x of [one, two]) await settleRef(x, "failed");
    await givenUp(two, 1100, 1100);
    assert.deepEqual([(await at()).slice(1), await takenBack(b, 0)], [[0, [[WAITS, 1100]]], 0]);
    assert.equal((await f.transfer(two, 1100)).httpStatus, 200);
    await madeAfterAll(one);
    assert.deepEqual([await at(), await takenBack(b, 0)], [[0, 0, []], 0]);
  });

  it("6.00 had been refunded by hand before the 11.00 that fail and are made after all: all of it stays waived. When the 6.00 come back as well, that part can be taken back, and stays taken back", async () => {
    const b = await earned("second_try_by_hand_before"), at = () => debt(b);
    await earlier(b, 4);
    const byHand = async () => { const id = sim.control.refundByHand(await ref(b.payment), 600); await new Promise((done) => setTimeout(done, 1100)); await deliver(); return id; }, hand = await byHand();
    assert.equal((await supports(b, b.payment, 1100, "ours")).httpStatus, 202);
    await deliver();
    await paidNow(b, b.payment, 6);
    await arrives((await payoutOf(b.payment))!);
    await loses(b, 2200);
    const owes = -(await balance(b));
    assert.deepEqual([await writtenOff(b, owes, b.payment, owes), await at()], [[200, undefined], [0, 0, []]], f.trouble());
    const refund = await bounced(b.payment);
    assert.deepEqual([(await at()).slice(1), await takenBack(b, 0)], [[0, []], 0], "nobody has decided about it, so it can still be made");
    await madeAfterAll(refund);
    assert.deepEqual([await at(), await takenBack(b, 0)], [[0, 0, []], 0]);
    sim.control.settleRefund(hand, "failed");
    await deliver();
    assert.deepEqual([await at(), await takenBack(b, 600), await at()], [[0, 600, [[EXCEEDS, 600]]], 600, [0, 0, []]]);
    await byHand();
    assert.deepEqual([await at(), await writtenOff(b, 600, b.payment, 600), await at()], [[-600, 0, []], [200, undefined], [0, 0, []]], f.trouble());
  });

  for (const closed of [false, true]) it(`Stripe reports that the refund was made after all${closed ? ", after Finance had closed it with a transfer" : ""}: it stays waived, also when Finance has settled that`, async () => {
    const { b } = await waived(`made_after_all_${closed}`, 2200, [2200]), refund = await bounced(b.payment), at = () => debt(b, refund);
    if (closed) { await givenUp(refund, 2200, 2200); assert.equal((await f.transfer(refund, 2200)).httpStatus, 200); }
    await madeAfterAll(refund);
    assert.deepEqual([await at(), await takenBack(b, 0)], [[0, 0, closed ? [["closed_refund_made", 2200]] : []], 0]);
    if (closed) assert.deepEqual([(await f.settledMade(refund, 2200)).httpStatus, await at(), await takenBack(b, 0)], [200, [0, 0, []], 0]);
  });

  it("one of the two lost disputes is won while the refund has failed: that part is taken back, and the part of the refund stays waived when it is made after all", async () => {
    const { b, disputes } = await waived("won_meanwhile", 1100, [1100, 1100]), refund = await bounced(b.payment), at = () => debt(b, refund);
    await wins(b, b.payment, disputes[1]!, 200);
    assert.deepEqual([(await at()).slice(1), await takenBack(b, 0)], [[0, []], 0], "that decision has taken back its part");
    for (let i = 0; i < 2; i++) {
      if (i) await bounced(b.payment);
      await madeAfterAll(refund);
      assert.deepEqual([await at(), await takenBack(b, 0)], [[0, 0, []], 0]);
    }
  });

  it("the refund fails and is made by hand, and after that one of the two lost disputes is won: that decision takes back its own part only. When the money given by hand comes back, what was waived for the refund is still waived", async () => {
    const { b, disputes } = await waived("won_after_by_hand", 1100, [1100, 1100]), refund = await bounced(b.payment), at = () => debt(b, refund);
    const hand = await madeByHand(b, refund, 1100);
    await wins(b, b.payment, disputes[1]!, 200);
    assert.deepEqual([await at(), await takenBack(b, 0)], [[0, 0, []], 0]);
    sim.control.settleRefund(hand, "failed");
    await deliver();
    assert.deepEqual([(await at())[1], await takenBack(b, 0)], [0, 0], "Ana is owed it again");
    await givenUp(refund, 1100, 1100, await w.one<string>("SELECT not_repeated_by FROM public.rent_buddy_payment_refunds WHERE id=$1", [refund]));
    assert.deepEqual([(await f.transfer(refund, 1100)).httpStatus, await at(), await takenBack(b, 0)], [200, [0, 0, []], 0]);
  });

  it("the refund fails and is made by hand, and one of the two lost disputes is won before Finance has closed the refund: what stays waived is no more than before, so 11.00 more by hand are not waived", async () => {
    const { b, disputes } = await waived("won_before_closed", 1100, [1100, 1100]), refund = await bounced(b.payment), at = () => debt(b, refund);
    await madeByHand(b, refund, 1100, false);
    await wins(b, b.payment, disputes[1]!, 200);
    assert.deepEqual([(await at()).slice(0, 2), await takenBack(b, 0)], [[0, 0], 0], f.trouble());
    sim.control.refundByHand(await ref(b.payment), 1100);
    await deliver();
    // As much as without a write-off: after the settlement of the won dispute all 11.00 are the Buddy's part. Closing the refund changes nothing.
    assert.deepEqual([(await at()).slice(0, 2), await takenBack(b, 0)], [[-1100, 0], 0]);
    await givenUp(refund, 0, 0);
    assert.deepEqual([(await at()).slice(0, 2), await takenBack(b, 0)], [[-1100, 0], 0]);
  });

  for (const lost of [true, false]) it(`a debt was waived, ${lost ? "of a refund and a lost dispute" : "of a refund by hand after the payout"}: this server sends no refund for that payment any more, so a later one can only be made by hand`, async () => {
    const b = lost ? (await waived("no_later_refund", 1100, [1100])).b : await earned("no_later_refund_by_hand");
    if (!lost) {
      await earlier(b, 4);
      await paidNow(b, b.payment, 6);
      await arrives((await payoutOf(b.payment))!);
      sim.control.refundByHand(await ref(b.payment), 1100);
      await deliver();
      assert.deepEqual([await writtenOff(b, 900, b.payment, 900), await debt(b)], [[200, undefined], [0, 0, []]], f.trouble());
    }
    const before_ = sim.requests.length, r = await supports(b, b.payment, 1100, "later");
    assert.deepEqual([r.httpStatus, r.body["error"], sim.requests.slice(before_).filter((x) => x.method === "POST").length, await debt(b)], [409, lost ? "payment_not_refundable" : "prior_payout_review", 0, [0, 0, []]]);
  });

  for (const stands of [true, false]) it(`11.00 are given back by hand later ${stands ? "beside the refund that stood" : "when the refund that stood has failed and Finance has closed it for nothing"}: that is another refund, and it is not waived`, async () => {
    const { b } = await waived(`later_by_hand_${stands}`, 1100, [1100]), at = () => debt(b);
    if (!stands) await givenUp(await bounced(b.payment), 0, 1100);
    // Closed for nothing, the Buddy keeps the 2.00 of Portava's fee that came back with it (4393).
    assert.deepEqual((await at()).slice(0, 2), stands ? [0, 0] : [200, 900]);
    sim.control.refundByHand(await ref(b.payment), 1100);
    await deliver();
    assert.deepEqual((await at()).slice(0, 2), [-900, stands ? 0 : 900], f.trouble());
    if (stands) return void assert.deepEqual([await writtenOff(b, 900, b.payment, 900), await at()], [[200, undefined], [0, 0, []]]);
    assert.deepEqual([await takenBack(b, 900), await writtenOff(b, 900, b.payment, 900), await at()], [900, [200, undefined], [0, 0, []]]);
  });

  it("Finance waived two losses, one after the other. The refund that both knew fails, 4.00 of it are given back by hand and 7.00 by transfer: all of it stays waived. Of the 4.00 that come back, and that nobody pays, nothing is waived any more", async () => {
    const { b } = await waived("two_waivers", 1100, [1100]), at = () => debt(b);
    await loses(b, 1100);
    assert.deepEqual([await writtenOff(b, 900, b.payment, 900), await at()], [[200, undefined], [0, 0, []]]);
    const refund = await bounced(b.payment), closedBy = () => w.one<string>("SELECT not_repeated_by FROM public.rent_buddy_payment_refunds WHERE id=$1", [refund]);
    const hand = await madeByHand(b, refund, 400, false);
    assert.deepEqual([(await at())[1], await takenBack(b, 0)], [0, 0]);
    await givenUp(refund, 700, 700);
    assert.equal((await f.transfer(refund, 700)).httpStatus, 200);
    assert.deepEqual([await at(), await takenBack(b, 0)], [[0, 0, []], 0]);
    sim.control.settleRefund(hand, "failed");
    await deliver();
    assert.deepEqual([(await at())[1], await takenBack(b, 0)], [0, 0], "Ana is owed the 4.00 again");
    await givenUp(refund, 0, 400, await closedBy());
    assert.deepEqual([await at(), await takenBack(b, 400), await at(), (await offs(b)).map((d) => d["minor"])], [[0, 400, [[EXCEEDS, 400]]], 400, [0, 0, []], [900, 900, -400]]);
  });

  it("what stands of the refunds that a write-off knew: all that the charge has given back now, also by a second request of this server, but not a refund that it did not know, and nothing for one that was closed for nothing", async () => {
    const b = await earned("known_again");
    await earlier(b, 4);
    await refunded(b, b.payment, 1100);
    const request = await w.one<string>("SELECT idempotency_key FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment]);
    /** Now, after a moment with nothing or only this much refunded, for a write-off that knew this much and these refunds: what stands, and what can still come. */
    const now = async (total: number, refunds: Json, charge: Json = {}, low = 0) => (await w.all<Json>(`SELECT k.refunded_minor::int AS stands, public.rab_refunds_replaced(q,x.knew,k.refunded_minor,true)::int AS open FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL jsonb_populate_record(p,$3) q
      CROSS JOIN LATERAL (SELECT $2::jsonb AS knew) x CROSS JOIN LATERAL public.rab_refunded_known(q,clock_timestamp(),$4,x.knew) k WHERE p.id=$1`, [b.payment, JSON.stringify({ refundedMinor: total, refunds }), JSON.stringify(charge), low])).map((x) => [x["stands"], x["open"]])[0];
    const known = { [request]: 1100 };
    assert.deepEqual([await now(1100, known), await now(700, known), await now(2200, known), await now(1100, { another: 1100 })], [[1100, 0], [700, 0], [1100, 0], [0, 0]]);
    assert.deepEqual([await now(2200, { another: 2200 }, {}, 400), await now(2200, known, {}, 1100)], [[400, 0], [1100, 0]], "at least what has been refunded all the time since (4393)");
    assert.deepEqual(await now(1100, known, { amount_refunded_minor: 0 }), [0, 1100], "made, and the charge's own total does not show it yet");
    const first = await bounced(b.payment);
    assert.deepEqual([await now(1100, known), await now(1100, known, { amount_captured_minor: 700 })], [[0, 1100], [0, 700]], "no more than the charge can still give back");
    sim.control.nextRefundIs("pending");
    assert.equal((await askAgain(b, b.payment, first)).httpStatus, 202);
    await deliver();
    assert.deepEqual([await now(1100, known), await now(1100, { another: 1100 }), await now(1100, known, { amount_refunded_minor: 0 })], [[1100, 0], [0, 0], [0, 1100]], "on its way once more: Stripe's total counts it already, or not yet");
    const second = await w.one<string>("SELECT id FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 AND state='pending'", [b.payment]);
    await settleRef(second, "succeeded");
    assert.deepEqual([second === first, await now(1100, known), await now(1100, { another: 1100 })], [false, [1100, 0], [0, 0]]);
    // Another refund of 4.00 is on its way, and the total has it already, or not yet: then nothing of the first one can be taken back either.
    sim.control.nextRefundIs("pending");
    assert.equal((await supports(b, b.payment, 400, "one-more")).httpStatus, 202);
    await deliver();
    assert.deepEqual([await now(1100, known), await now(1100, known, { amount_refunded_minor: 1100 })], [[1100, 0], [700, 400]]);
    await settleRef(await w.one<string>("SELECT id FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 AND state='pending'", [b.payment]), "succeeded");
    await settleRef(second, "failed");
    await givenUp(second, 0, 1100);
    sim.control.refundByHand(await ref(b.payment), 1100);
    await deliver();
    assert.deepEqual([await now(1100, known), await now(1700, known)], [[0, 0], [600, 0]], "what was given by hand later is not that refund");
  });

  for (const when of ["entered", "confirmed"] as const) it(`one of the two lost disputes is won after the transfer was ${when}: that part is taken back, and the part of the refund stays waived`, async () => {
    const { b, disputes } = await waived(`won_after_${when}`, 1100, [1100, 1100]), refund = await bounced(b.payment);
    await givenUp(refund, 1100, 1100);
    if (when === "entered") await wins(b, b.payment, disputes[1]!, 200);
    const sent = await f.transfer(refund, 1100);
    if (when === "confirmed") await wins(b, b.payment, disputes[1]!, 200);
    assert.deepEqual([sent.httpStatus, await debt(b, refund)], [200, [0, 0, []]]);
    // Nobody paid it in the end: then nothing is waived any more, and the Buddy has Portava's part of two fees beside the 27.00.
    assert.deepEqual([(await f.transferBack(String(sent.body["decisionId"]))).httpStatus, (await f.reopened(refund)).httpStatus], [200, 200]);
    await givenUp(refund, 0, 1100, await openedBy(refund));
    assert.deepEqual([await debt(b, refund), await takenBack(b, 700), await debt(b, refund)], [[400, 700, [[EXCEEDS, 700]]], 700, [400, 0, []]]);
  });

  for (const [when, why] of [["entered", "journal_differs"], ["confirmed", "not_this_charge"]] as const) it(`a named limit: more of the payment is lost once the transfer is ${when}. The Buddy owes that, and Finance cannot waive it as long as a transfer stands in the refund's place`, async () => {
    const { b } = await waived(`lost_more_${when}`, 1100, [1100]), refund = await bounced(b.payment);
    await givenUp(refund, 1100, 1100);
    if (when === "entered") await loses(b, 1100);
    const refused = when === "entered" ? await writtenOff(b, 900, b.payment, 900) : null, sent = await f.transfer(refund, 1100);
    if (when === "confirmed") await loses(b, 1100);
    assert.deepEqual([refused ?? await writtenOff(b, 900, b.payment, 900), await debt(b, refund)], [[409, why], [-900, 0, []]]);
    // Without the transfer it can.
    assert.deepEqual([(await f.transferBack(String(sent.body["decisionId"]))).httpStatus, (await f.reopened(refund)).httpStatus], [200, 200]);
    await givenUp(refund, 0, 1100, await openedBy(refund));
    assert.deepEqual([await debt(b, refund), await takenBack(b, 900), await writtenOff(b, 900, b.payment, 900), await debt(b, refund)], [[-900, 900, [[EXCEEDS, 900]]], 900, [200, undefined], [0, 0, []]]);
  });

  /** Both payments were paid out, 72.00 with another booking, and went back: the first one by these disputes, the second one by a dispute or by hand. */
  async function bothPaidOut(name: string, amounts: readonly (number | undefined)[]) {
    const { b, settle } = await paidOutThenLost(name);
    await settle();
    const first = [];
    for (const minor of amounts) first.push(await disputed(b.payment, minor));
    for (const d of first) await d.closes("lost", 1);
    const late = await again(b), other = await f.completed(await f.another(b));
    assert.deepEqual([await said(late.id, b.payment), await planning(1, late.id, other.payment)], [[200, "duplicate_replacement"], [null, null]]);
    const payout = (await payoutOf(late.id))!;
    assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"]], ["requested", NET]);
    await arrives(payout);
    return { b, late, first };
  }
  const wins = async (b: Earned, payment: string, d: Awaited<ReturnType<typeof disputed>>, acceptFeeLossMinor: number) => {
    await d.closes("won", 2);
    const r = await settleDispute(deps, supabaseDisputeFinance(f.bridge.client), { paymentId: payment, disputeRef: d.dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor });
    assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
  };

  it("half of the first payment comes back after the write-off: half of what was given up is taken back, once, and the other half stays given up", async () => {
    const { b, late, first } = await bothPaidOut("half_comes_back", [2200, 2200]);
    sim.control.refundByHand(late.ref, 4400);
    await deliver();
    assert.deepEqual([await said(late.id), await writtenOff(b, NET, late.id), await balance(b)], [[200, "duplicate_returned"], [200, undefined], 0]);
    await wins(b, b.payment, first[0]!, 400);
    const kept = await balance(b), [found] = await findings(b, b.payment, late.id), has = await w.one<number>("SELECT net_minor::int FROM public.rab_charge_position((SELECT p FROM public.rent_buddy_booking_payments p WHERE id=$1))", [b.payment]);
    assert.deepEqual([kept, found], [0, ["write_off_exceeds_debt", has]], "what it has again pays for as much of what was given up");
    assert.ok(has > 0 && has < NET, String(has));
    assert.deepEqual([await takenBack(b, has), await balance(b), await findings(b, b.payment, late.id), await takenBack(b, 0)], [has, 0, [], 0]);
    await wins(b, b.payment, first[1]!, 400);
    assert.deepEqual([(await findings(b, b.payment, late.id)), await balance(b)], [[["write_off_exceeds_debt", NET - has]], 800]);
    assert.deepEqual([await takenBack(b, NET - has), await balance(b), await f.payable(b), await findings(b, b.payment, late.id)], [NET - has, 800, 800, []]);
  });

  it("the first payment is won back after the write-off and then disputed again: while that is open its money is held, and what was given up stands for so long", async () => {
    const { b, late, first } = await bothPaidOut("disputed_again", [undefined]);
    sim.control.refundByHand(late.ref, 4400);
    await deliver();
    assert.deepEqual([await said(late.id), await writtenOff(b, NET, late.id)], [[200, "duplicate_returned"], [200, undefined]]);
    await wins(b, b.payment, first[0]!, 800);
    const anew = await disputed(b.payment);
    assert.deepEqual([await balance(b), await findings(b, b.payment, late.id), await takenBack(b, NET)], [0, [], "debt_changed"], "nothing is kept back from other bookings for it");
    await anew.closes("lost", 1);
    assert.deepEqual([await balance(b), await findings(b, b.payment, late.id)], [0, []]);
  });

  it("the first payout comes back from the bank after the write-off, and then the first payment is won back: it is paid out once, less what was given up", async () => {
    const { b, late, first } = await bothPaidOut("comes_back_late", [undefined]), old = (await payoutOf(b.payment))!;
    sim.control.refundByHand(late.ref, 4400);
    await deliver();
    assert.deepEqual([await said(late.id), await writtenOff(b, NET, late.id), await balance(b)], [[200, "duplicate_returned"], [200, undefined], 0]);
    sim.control.settlePayout((await payoutRow(old))["payout_ref"], "failed");
    await deliver();
    // 36.00 have arrived for two bookings, and Portava had given up the other 36.00.
    assert.deepEqual([(await payoutRow(old))["state"], await balance(b)], ["failed", NET]);
    await wins(b, b.payment, first[0]!, 800);
    assert.deepEqual([await balance(b), await findings(b, b.payment, late.id)], [0, [["write_off_exceeds_debt", NET]]], "the payment itself pays them now");
    // In a month in which nothing else is paid out.
    await w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-interval '1 month', dispute_window_expires_at=dispute_window_expires_at-interval '1 month' WHERE id=$1", [b.booking]);
    assert.deepEqual([await planning(3, b.payment), (await payoutRow((await payoutOf(b.payment))!))["amount"]], [[null], NET + 800], f.trouble());
  });

  it("a part of the second payment went back and was written off, and then the rest went back: Finance can still record that it was one too many, and write off the rest", async () => {
    const { b, late } = await bothPaidOut("in_two_parts", [undefined]);
    sim.control.refundByHand(late.ref, 1100);
    await deliver();
    const part = -(await balance(b));
    assert.ok(part > 0 && part < NET, String(part));
    assert.deepEqual([await writtenOff(b, part, late.id, part), await balance(b)], [[200, undefined], 0]);
    sim.control.refundByHand(late.ref, 3300);
    await deliver();
    assert.deepEqual([await balance(b), await said(late.id), await writtenOff(b, NET - part, late.id, NET - part), await balance(b)], [part - NET, [200, "duplicate_returned"], [200, undefined], 0], f.trouble());
  });

  // The first payment never reached the Buddy: it was gone before its payout, or that payout came back. So what it has again is
  // still to be paid out, and Finance has to be able to say that it counts.
  for (const how of ["its dispute is won", "its refund by hand fails", "its dispute is won, and its payout had come back"] as const) for (const parts of [[4400], [1100, 3300]]) it(`the second payment was paid out in place of the first one, went back${parts.length > 1 ? " in two parts" : ""}, and its debt was written off before Finance said that it went back. Then the first one counts again (${how}): Finance can say so, and the booking is paid for once`, async () => {
    const won = how !== "its refund by hand fails", came = how.endsWith("come back");
    const { b, settle } = came ? await paidOutThenLost(`counts_again_back_${parts.length}`) : { b: await earned(`counts_again_${won}_${parts.length}`), settle: async () => {} };
    const old = came ? (await payoutOf(b.payment))! : "";
    if (came) await settle();
    const d = won ? await disputed(b.payment) : null, back = won ? "" : sim.control.refundByHand(await ref(b.payment), 4400);
    if (d) await d.closes("lost", 1); else await deliver();
    if (came) { sim.control.settlePayout((await payoutRow(old))["payout_ref"], "failed"); await deliver(); }
    const late = await again(b), other = await f.completed(await f.another(b));
    assert.deepEqual([await said(late.id, b.payment), await planning(1, late.id, other.payment)], [[200, "duplicate_replacement"], [null, null]]);
    const payout = (await payoutOf(late.id))!, sent = 2 * NET - (won ? 0 : 800); // a refund by hand leaves the fee with Portava
    assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"]], ["requested", sent]);
    await arrives(payout);
    for (const minor of parts) {
      sim.control.refundByHand(late.ref, minor);
      await deliver();
      const owed = -(await balance(b));
      assert.deepEqual([await writtenOff(b, owed, late.id, owed), await balance(b)], [[200, undefined], 0]);
    }
    if (d) await wins(b, b.payment, d, 800); else { sim.control.settleRefund(back, "failed"); await deliver(); }
    assert.deepEqual([await waits(b), await planning(1, b.payment)], [true, [TWICE]]);
    assert.deepEqual([await said(late.id), await waits(b)], [[200, "duplicate_returned"], false]);
    // What was given up is owed again, taken back with that decision, and the first payment pays it: 72.00 in all for the two
    // bookings, and where Portava had given back its fee for the dispute that was won, that is still theirs.
    assert.deepEqual([await balance(b), await findings(b, b.payment, late.id), await takenBack(b, 0), (await offs(b)).filter((d) => d["kind"] === "write_off_taken_back").reduce((n, d) => n - d["minor"], 0)], [(won ? 0 : 800) - NET, [], 0, NET]);
    await w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-interval '1 month', dispute_window_expires_at=dispute_window_expires_at-interval '1 month' WHERE id=$1", [b.booking]);
    assert.deepEqual(await planning(3, b.payment), [null]);
    const last = (await payoutOf(b.payment))!;
    assert.deepEqual([await send(last), sent + (await payoutRow(last))["amount"]], ["requested", 2 * NET + (won ? 800 : 0)], f.trouble());
  });

  it("both disputes are won after Finance had said that the second payment was one too many: one of them is held, and nothing is kept back from other bookings", async () => {
    const { b, late, first } = await bothPaidOut("both_won", [undefined]), second = await disputed(late.id);
    await second.closes("lost", 1);
    assert.deepEqual([await said(late.id), await balance(b)], [[200, "duplicate_returned"], -NET]);
    await wins(b, b.payment, first[0]!, 800);
    assert.deepEqual([await balance(b), await waits(b)], [800, false], "the first one pays what the second one took");
    await wins(b, late.id, second, 800);
    assert.deepEqual([await standing(b, b.payment, late.id), await waits(b), await balance(b)], [["reopened", "reopened"], true, 800]);
  });

  it("both payments went back and the debt was written off, and then the traveller pays a third time: that one takes the place, and what was written off is taken back", async () => {
    const { b, settle } = await paidOutThenLost("third_time");
    await settle();
    await (await disputed(b.payment)).closes("lost", 1);
    const late = await again(b), other = await f.completed(await f.another(b));
    assert.deepEqual([await said(late.id, b.payment), await planning(1, late.id, other.payment)], [[200, "duplicate_replacement"], [null, null]]);
    const payout = (await payoutOf(late.id))!;
    await send(payout);
    await arrives(payout);
    sim.control.refundByHand(late.ref, 4400);
    await deliver();
    assert.deepEqual([await said(late.id), await writtenOff(b, NET, late.id)], [[200, "duplicate_returned"], [200, undefined]]);
    const third = await again(b);
    assert.deepEqual([await waits(b), await balance(b), await planning(1, third.id), (await offs(b)).length], [true, 0, [TWICE], 1], "nothing is kept back from their other bookings while it waits");
    if (all) {
      // The capture side keeps one replacement for each payment, for good. The third payment can go back.
      assert.deepEqual(await said(third.id, b.payment), [409, "replacement_already_recorded"]);
      await refunded(b, third.id);
      assert.deepEqual([await said(third.id), await waits(b), await balance(b), (await offs(b)).length], [[200, "duplicate_returned"], false, 0, 1], "nothing was taken back for a payment that is gone as well");
      return;
    }
    assert.deepEqual([await said(third.id, b.payment), await waits(b)], [[200, "duplicate_replacement"], false]);
    // 72.00 are theirs for the two bookings, and 72.00 were paid: the third payment pays back what Portava had borne.
    assert.equal(await paidAtLast(b, NET, third.id, b.payment, late.id, third.id), NET);
  });

  /** Every write-off of this booking and what was taken back of one, in order. */
  const offs = async (b: Earned) => (await w.all<Json>(`SELECT d.kind, d.payment_id, d.amount_minor::int AS minor, d.operator_id, d.evidence FROM public.rab_finance_decisions d JOIN public.rent_buddy_booking_payments p ON p.id=d.payment_id
    WHERE p.booking_id=$1 AND d.kind IN ('debt_written_off','write_off_taken_back') ORDER BY d.recorded_at, d.id`, [b.booking]));
  /** The last decision took back this much of what had been written off, by records of its own. The write-offs stay as they were written. */
  async function givenUpNoMore(b: Earned, minor: number, ...payments: string[]): Promise<void> {
    const all = await offs(b), back = all.filter((d) => d["kind"] === "write_off_taken_back"), last = (await written(b)).at(-1)!;
    assert.deepEqual([back.reduce((n, d) => n - d["minor"], 0), [...new Set(back.map((d) => `${d["operator_id"]} ${d["evidence"].decision}`))]], [minor, [`${fin} ${last["id"]}`]]);
    assert.ok(all.filter((d) => d["kind"] === "debt_written_off").reduce((n, d) => n + d["minor"], 0) >= minor, "what was written off is on record still");
    assert.deepEqual([await balance(b), await findings(b, ...payments), await takenBack(b, 0), await balance(b)], [-minor, [], 0, -minor], "nothing is left to take back by hand");
  }

  /** The decision took back what the write-off covered. The next payout, with another booking, pays that debt. Answers what it pays. */
  async function paidAtLast(b: Earned, minor: number, payment: string, ...payments: string[]): Promise<number> {
    await givenUpNoMore(b, minor, ...payments);
    const other = await f.completed(await f.another(b));
    await planning(4); // a month without a payout of this Buddy: the debt gives them none
    // In a month in which nothing else is paid out.
    await w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-interval '1 month', dispute_window_expires_at=dispute_window_expires_at-interval '1 month' WHERE id=ANY($1::uuid[])", [[b.booking, other.booking]]);
    assert.deepEqual(await planning(3, payment, other.payment), [null, null], f.trouble());
    const payout = (await payoutOf(payment))!;
    assert.deepEqual([await send(payout), await payoutOf(other.payment)], ["requested", payout], f.trouble());
    return (await payoutRow(payout))["amount"] as number;
  }

  for (const how of ["its dispute is won", "its refund by hand fails"] as const) for (const parts of [[NET], [1600, 2000]]) it(`the first payment was paid out and lost, and the one in its place went back before its own payout. The loss is written off${parts.length > 1 ? " in two parts" : ""}, and then the second one has its money again (${how}): Finance can say once more that it takes that place, and the Buddy is paid for the booking once`, async () => {
    const won = how.endsWith("won"), { b, settle } = await paidOutThenLost(`place_again_${won}_${parts.length}`);
    await settle();
    await (await disputed(b.payment)).closes("lost", 1);
    const late = await again(b);
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    const d = won ? await disputed(late.id) : null, back = won ? "" : sim.control.refundByHand(late.ref, 4400);
    if (d) await d.closes("lost", 1); else await deliver();
    assert.deepEqual([await said(late.id), await waits(b)], [[200, "duplicate_returned"], false]);
    for (const minor of parts) { const owed = -(await balance(b)); assert.deepEqual([await writtenOff(b, minor, b.payment, owed), await balance(b)], [[200, undefined], minor - owed], f.trouble()); }
    if (d) await wins(b, late.id, d, 800); else { sim.control.settleRefund(back, "failed"); await deliver(); }
    assert.deepEqual([await waits(b), await said(late.id), await said(b.payment), await planning(1, late.id)], [true, [409, "money_not_back"], [409, "already_decided"], [TWICE]]);
    assert.deepEqual([await said(late.id, b.payment), await waits(b), await standing(b, b.payment, late.id)], [[200, "duplicate_replacement"], false, ["settled", "undecided"]]);
    // 36.00 were paid for the first payment. The second one pays them back, so 36.00 are left for the other booking, and 8.00
    // where Portava had given back its fee.
    assert.equal(await paidAtLast(b, NET, late.id, b.payment, late.id), NET + (won ? 800 : 0));
  });

  it("the other way round: the first payment came back, was paid out and refunded, and its debt was written off. Then the second one, that had been in its place before, has its money again: Finance can put it there once more, and the Buddy is paid once", async () => {
    const b = await earned("place_again_round"), first = await disputed(b.payment);
    await first.closes("lost", 1);
    const late = await again(b);
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    const second = await disputed(late.id);
    await second.closes("lost", 1);
    assert.deepEqual(await said(late.id), [200, "duplicate_returned"]);
    await wins(b, b.payment, first, 800);
    assert.deepEqual([await waits(b), await planning(2, b.payment)], [false, [null]]);
    const payout = (await payoutOf(b.payment))!;
    assert.equal(await send(payout), "requested");
    await arrives(payout);
    const got = (await payoutRow(payout))["amount"] as number;
    sim.control.refundByHand(await ref(b.payment), 4400);
    await deliver();
    const owed = -(await balance(b));
    assert.deepEqual([await writtenOff(b, owed, b.payment, owed), await balance(b)], [[200, undefined], 0], f.trouble());
    await wins(b, late.id, second, 800);
    assert.deepEqual([await waits(b), await said(late.id), await said(late.id, b.payment), await waits(b)], [true, [409, "money_not_back"], [200, "duplicate_replacement"], false]);
    // 44.00 were paid, with the fee that Portava had given back. The second payment has as much, and pays them back.
    assert.deepEqual([got, owed], [NET + 800, NET + 800]);
    assert.equal(await paidAtLast(b, NET + 800, late.id, b.payment, late.id), NET, "80.00 in all for two bookings: 72.00 and the fee");
  });

  it("three payments: the one that had been in the first one's place has its money again after a third one took that place and was lost too, and after the write-off", async () => {
    const { b, settle } = await paidOutThenLost("place_of_three");
    await settle();
    await (await disputed(b.payment)).closes("lost", 1);
    const late = await again(b);
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    const back = await disputed(late.id);
    await back.closes("lost", 1);
    assert.deepEqual(await said(late.id), [200, "duplicate_returned"]);
    const third = await again(b);
    if (all) {
      // The capture side keeps one replacement for each payment, for good. The third payment can go back.
      assert.deepEqual([await said(third.id, b.payment), await waits(b)], [[409, "replacement_already_recorded"], true]);
      await refunded(b, third.id);
      assert.deepEqual([await said(third.id), await waits(b)], [[200, "duplicate_returned"], false]);
      return;
    }
    assert.deepEqual(await said(third.id, b.payment), [200, "duplicate_replacement"]);
    await (await disputed(third.id)).closes("lost", 1);
    assert.deepEqual([await writtenOff(b), await said(third.id), await writtenOff(b), await balance(b)], [[409, "payment_replaced"], [200, "duplicate_returned"], [200, undefined], 0]);
    await wins(b, late.id, back, 800);
    assert.deepEqual([await waits(b), await said(late.id, third.id), await said(late.id, b.payment), await waits(b)], [true, [409, "already_decided"], [200, "duplicate_replacement"], false]);
    assert.equal(await paidAtLast(b, NET, late.id, b.payment, late.id, third.id), NET + 800);
  });

  if (!all) it("three payments: the third one had the place, was paid out and lost, and its debt was written off. The first two have their money again: also where Finance puts the second one in the third one's place, one of the two has to go back, and the write-off is taken back once", async () => {
    const b = await earned("place_of_another"), first = await disputed(b.payment);
    await first.closes("lost", 1);
    const late = await again(b);
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    const second = await disputed(late.id);
    await second.closes("lost", 1);
    const third = await again(b);
    assert.deepEqual([await said(late.id), await said(third.id, b.payment), await waits(b), await planning(2, third.id)], [[200, "duplicate_returned"], [200, "duplicate_replacement"], false, [null]]);
    const payout = (await payoutOf(third.id))!;
    assert.equal(await send(payout), "requested");
    await arrives(payout);
    await (await disputed(third.id)).closes("lost", 1);
    assert.deepEqual([await writtenOff(b, NET, third.id), await balance(b)], [[200, undefined], 0]);
    await wins(b, b.payment, first, 800);
    await wins(b, late.id, second, 800);
    assert.deepEqual([await waits(b), await said(late.id, third.id), await waits(b), (await offs(b)).length], [true, [200, "duplicate_replacement"], true, 1], "the first one has its money as well, so one of them still has to go back, and nothing is taken back before that");
    await refunded(b, late.id);
    assert.deepEqual([await said(late.id), await said(third.id), await waits(b)], [[200, "duplicate_returned"], [200, "duplicate_returned"], false]);
    assert.equal(await paidAtLast(b, NET, b.payment, b.payment, late.id, third.id), NET + 800);
  });

  /** A server from before this rule paid out so many payments of a booking. All went back, and Finance wrote the first two off. */
  async function twoWrittenOff(name: string, payments: 2 | 3, which: readonly ("first" | "second")[] = ["first", "second"]) {
    const { b, settle } = await paidOutThenLost(name);
    await settle();
    // Neither that server nor its database looked at the other payments.
    const later: Awaited<ReturnType<typeof again>>[] = [], rule = await w.one<string>("SELECT pg_get_functiondef('public.rab_second_payment_waits(uuid)'::regprocedure)"), none = rule.replace(/\$function\$[\s\S]*\$function\$/, () => "$function$ SELECT false $function$");
    const before = (only: string): PaymentSliceDeps => ({ ...deps, store: { ...deps.store, async listPaymentsForBooking(id) { const r = await deps.store.listPaymentsForBooking(id); return r.ok ? { ...r, value: r.value.filter((p) => id !== b.booking || p.id === only) } : r; } } });
    assert.notEqual(none, rule);
    await w.db.query(none);
    try {
      for (const month of [1, 3].slice(0, payments - 1)) {
        const p = await again(b); later.push(p);
        // One payout a month: the third one is in the month before the first.
        if (month === 3) await w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-interval '1 month', dispute_window_expires_at=dispute_window_expires_at-interval '1 month' WHERE id=$1", [b.booking]);
        assert.deepEqual(await f.planning(month, [p.id], before(p.id)), [null], f.trouble());
        const payout = (await payoutOf(p.id))!;
        assert.deepEqual([await send(payout, before(p.id)), (await payoutRow(payout))["amount"]], ["requested", NET], f.trouble());
        await arrives(payout);
      }
    } finally { await w.db.query(rule); }
    const late = later[0]!, backs = [await ref(b.payment), ...later.map((p) => p.ref)].map((ref_) => sim.control.refundByHand(ref_, 4400));
    await deliver();
    for (const p of later) assert.deepEqual(await said(p.id), [200, "duplicate_returned"]);
    assert.equal(await balance(b), -payments * NET, f.trouble());
    for (const [i, x] of which.entries()) assert.deepEqual(await writtenOff(b, NET, x === "first" ? b.payment : late.id, (payments - i) * NET), [200, undefined]);
    assert.equal(await balance(b), (which.length - payments) * NET);
    return { b, late, last: later.at(-1)!, firstBack: backs[0]!, lastBack: backs.at(-1)! };
  }
  if (!all) it("a server from before this rule had paid out both payments of a booking, and both were written off. Then the traveller pays once more: what that brings pays for one of them, once, and the other one stays written off", async () => {
    const { b, late } = await twoWrittenOff("two_written_off", 2), third = await again(b), r = await decide(third.id, b.payment);
    assert.deepEqual([r.httpStatus, r.body["outcome"], r.body["writeOffTakenBackMinor"], await waits(b)], [200, "duplicate_replacement", NET, false], JSON.stringify(r.body));
    await givenUpNoMore(b, NET, b.payment, late.id, third.id);
  });

  if (!all) for (const how of ["all of it is refunded", "a part of it is refunded", "it is lost in a dispute", "it is refunded and written off anew"] as const) it(`the same, and then the money of the new payment goes and comes back (${how}): it still pays for one write-off, not for both`, async () => {
    const { b, late } = await twoWrittenOff(`goes_and_comes_${how.length}`, 2), third = await again(b), minor = how === "a part of it is refunded" ? 1100 : 4400;
    assert.equal((await decide(third.id, b.payment)).body["writeOffTakenBackMinor"], NET);
    const seen = async () => [await balance(b), await findings(b, b.payment, late.id, third.id)], as = await seen();
    if (how === "it is lost in a dispute") { const { closes } = await disputed(third.id); await closes("lost", 1); await closes("won", 2); }
    else {
      const back = sim.control.refundByHand(third.ref, minor);
      await deliver();
      if (how === "it is refunded and written off anew") {
        assert.deepEqual(await said(third.id), [200, "duplicate_returned"]);
        assert.deepEqual([await writtenOff(b, NET, b.payment, -(await balance(b))), await balance(b)], [[200, undefined], -800], "Rumazi's part of the fee does not come back with a refund by hand, and is no part of this");
      }
      sim.control.settleRefund(back, "failed");
      await deliver();
    }
    if (how !== "it is refunded and written off anew") assert.deepEqual([as, await seen()], [[-NET, []], as], f.trouble());
    else {
      // It waits for Finance again, and pays for nothing before that.
      assert.deepEqual([await waits(b), await findings(b, b.payment, late.id, third.id)], [true, []]);
      assert.deepEqual([(await decide(third.id, b.payment)).body["writeOffTakenBackMinor"], await seen()], [NET, as], f.trouble());
    }
  });

  if (!all) for (const anew of [false, true]) it(`the money of that new payment goes for good, and the traveller pays a fourth time${anew ? ", after the first debt was written off anew: what that one brings pays for it" : ": what that one brings has been taken back already, and the second write-off stays"}`, async () => {
    const { b, late } = await twoWrittenOff(`fourth_${anew}`, 2), third = await again(b);
    assert.equal((await decide(third.id, b.payment)).body["writeOffTakenBackMinor"], NET);
    await refunded(b, third.id);
    assert.deepEqual([await said(third.id), await balance(b)], [[200, "duplicate_returned"], -NET], f.trouble());
    if (anew) assert.deepEqual([await writtenOff(b, NET, b.payment, NET), await balance(b)], [[200, undefined], 0]);
    const fourth = await again(b), r = await decide(fourth.id, b.payment);
    assert.deepEqual([r.httpStatus, r.body["writeOffTakenBackMinor"], await balance(b), await findings(b, b.payment, late.id, third.id, fourth.id)], [200, anew ? NET : 0, -NET, []], JSON.stringify(r.body));
    // 36.00 came in for the booking, and that is what the Buddy has of it beside the 36.00 that stay waived.
    const other = await f.completed(await f.another(b));
    await planning(4);
    await w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-interval '1 month', dispute_window_expires_at=dispute_window_expires_at-interval '1 month' WHERE id=ANY($1::uuid[])", [[b.booking, other.booking]]);
    assert.deepEqual(await planning(3, fourth.id, other.payment), [null, null], f.trouble());
    assert.equal((await payoutRow((await payoutOf(fourth.id))!))["amount"], NET);
  });

  if (!all) it("only the second write-off had been taken back, that money went, and Finance wrote off both debts. What the traveller pays after that pays for one of them", async () => {
    const { b, late } = await twoWrittenOff("anew_for_both", 2, ["second"]), third = await again(b);
    assert.deepEqual([await balance(b), (await decide(third.id, b.payment)).body["writeOffTakenBackMinor"], await balance(b)], [-NET, NET, -2 * NET]);
    await refunded(b, third.id);
    assert.deepEqual(await said(third.id), [200, "duplicate_returned"]);
    assert.deepEqual([await writtenOff(b, NET, b.payment, 2 * NET), await writtenOff(b, NET, late.id, NET), await balance(b)], [[200, undefined], [200, undefined], 0], f.trouble());
    const fourth = await again(b), r = await decide(fourth.id, b.payment);
    assert.deepEqual([r.httpStatus, r.body["writeOffTakenBackMinor"], await balance(b), await findings(b, b.payment, late.id, third.id, fourth.id)], [200, NET, -NET, []], JSON.stringify(r.body));
  });

  if (!all) it("the third payment paid for the first write-off, was paid out itself, lost and written off as well. What a fourth payment brings pays for one of the two that are left", async () => {
    for (const [i, anew] of [false, true].entries()) {
      const { b, late } = await twoWrittenOff(`third_waived_${i}`, 2), third = await again(b), all_ = [b.payment, late.id, third.id];
      assert.equal((await decide(third.id, b.payment)).body["writeOffTakenBackMinor"], NET);
      const other = await f.completed(await f.another(b));
      sim.control.payoutByHand(b.recipient, -10_000); // the account is overdrawn by what went back, and Stripe takes that from the Buddy's bank
      await planning(4);
      await w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-interval '1 month', dispute_window_expires_at=dispute_window_expires_at-interval '1 month' WHERE id=ANY($1::uuid[])", [[b.booking, other.booking]]);
      assert.deepEqual(await planning(3, third.id, other.payment), [null, null], f.trouble());
      const payout = (await payoutOf(third.id))!;
      assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"], await payoutOf(other.payment)], ["requested", NET, payout], f.trouble());
      await arrives(payout);
      await (await disputed(third.id)).closes("lost", 1);
      assert.deepEqual([await balance(b), await short(b)], [-NET, [[third.id, NET]]]);
      assert.deepEqual([await writtenOff(b, NET, third.id), await balance(b), await findings(b, ...all_)], [[200, undefined], 0, []]);
      const fourth = await again(b), r = await decide(fourth.id, third.id);
      assert.deepEqual([r.httpStatus, r.body["writeOffTakenBackMinor"], await balance(b), await findings(b, ...all_, fourth.id), await takenBack(b, 0)], [200, NET, -NET, [], 0], JSON.stringify(r.body));
      if (!anew) continue;
      // The same after that money went as well and was waived: one of them at a time.
      await refunded(b, fourth.id);
      assert.deepEqual([await said(fourth.id), await balance(b)], [[200, "duplicate_returned"], -NET], f.trouble());
      const open = (await short(b))[0]!;
      assert.deepEqual([await writtenOff(b, NET, open[0]), await balance(b)], [[200, undefined], 0], JSON.stringify(open));
      const fifth = await again(b), last = await decide(fifth.id, third.id);
      assert.deepEqual([last.httpStatus, last.body["writeOffTakenBackMinor"], await balance(b), await findings(b, ...all_, fourth.id, fifth.id)], [200, NET, -NET, []], JSON.stringify(last.body));
    }
  });

  if (!all) it("what a third payment brought paid for a part of the second write-off, and that money went. A fourth one pays for the parts that were still waived, all of them", async () => {
    const { b, late } = await twoWrittenOff("paid_in_parts", 2, ["second"]);
    assert.deepEqual([await writtenOff(b, 1000, b.payment, NET), await balance(b)], [[200, undefined], 1000 - NET]);
    const third = await again(b), r = await decide(third.id, b.payment);
    assert.deepEqual([r.httpStatus, r.body["writeOffTakenBackMinor"], await balance(b)], [200, NET, 1000 - 2 * NET], "all 10.00 of the first one, and 26.00 of the 36.00 of the second one");
    await refunded(b, third.id);
    assert.deepEqual([await said(third.id), await writtenOff(b, 600, b.payment, 2 * NET - 1000), await balance(b)], [[200, "duplicate_returned"], [200, undefined], 1600 - 2 * NET], f.trouble());
    const fourth = await again(b), last = await decide(fourth.id, b.payment);
    assert.deepEqual([last.httpStatus, last.body["writeOffTakenBackMinor"], await balance(b), await findings(b, b.payment, late.id, third.id, fourth.id)], [200, 1600, -2 * NET, []], JSON.stringify(last.body));
  });

  if (!all) it("the second payment's own money comes back: it pays for its own write-off, only the rest pays for the first one, and the record says so", async () => {
    const { b, late, lastBack } = await twoWrittenOff("own_first", 2);
    sim.control.settleRefund(lastBack, "failed");
    await deliver();
    assert.equal(await takenBack(b, NET + 800), NET + 800, "44.00 less nothing: Rumazi's part of the fee had not gone back");
    const back = (await offs(b)).filter((d) => d["kind"] === "write_off_taken_back").map((d) => [d["payment_id"], d["minor"], d["evidence"]["byAnotherMinor"] ?? 0]);
    assert.deepEqual(new Map(back.map(([id, ...x]) => [id, x])), new Map([[b.payment, [-800, 800]], [late.id, [-NET, 0]]]), f.trouble());
  });

  if (!all) it("the first payment's own money comes back: it pays for its own write-off, and what is more than that pays for the second one only, not for its own once again", async () => {
    const { b, late, firstBack } = await twoWrittenOff("own_of_the_first", 2);
    sim.control.settleRefund(firstBack, "failed");
    await deliver();
    const byAnother = async (id: string) => w.one<number>("SELECT public.rab_paid_by_another(p)::int FROM public.rent_buddy_booking_payments p WHERE p.id=$1", [id]);
    assert.deepEqual([await byAnother(b.payment), await byAnother(late.id)], [0, 800], f.trouble());
    assert.equal(await takenBack(b, NET + 800), NET + 800, "44.00 less nothing: Rumazi's part of the fee had not gone back");
    const back = (await offs(b)).filter((d) => d["kind"] === "write_off_taken_back").map((d) => [d["payment_id"], d["minor"], d["evidence"]["byAnotherMinor"] ?? 0]);
    assert.deepEqual(new Map(back.map(([id, ...x]) => [id, x])), new Map([[b.payment, [-NET, 0]], [late.id, [-800, 800]]]), f.trouble());
    assert.equal(await balance(b), 0, f.trouble());
  });

  if (!all) for (const when of ["before the third payment", "between the third payment and the decision"] as const) it(`both were written off, and the bank returns the first payout ${when}: that write-off is taken back because the Buddy gave the money back, and the third payment pays for the other one`, async () => {
    const { b, late } = await twoWrittenOff(`payout_back_${when.length}`, 2), payout = (await payoutOf(b.payment))!, comesBack = async () => { sim.control.settlePayout((await payoutRow(payout))["payout_ref"], "failed"); await deliver(); };
    if (when.startsWith("before")) await comesBack();
    const third = await again(b);
    if (when.startsWith("between")) await comesBack();
    const r = await decide(third.id, b.payment), rest = await w.one<number>("SELECT (public.rab_buddy_debt($1,'USD')->>'unusedWriteOffMinor')::int", [await party(b)]);
    assert.deepEqual([r.httpStatus, rest > 0 ? await takenBack(b, rest) : 0], [200, rest], JSON.stringify(r.body));
    // The Buddy had 72.00 and gave 36.00 back. The 36.00 of the third payment are not theirs beside the 36.00 they still have.
    const back = (await offs(b)).filter((d) => d["kind"] === "write_off_taken_back").reduce((n, d) => n - d["minor"], 0);
    assert.deepEqual([back, await balance(b), await findings(b, b.payment, late.id, third.id)], [2 * NET, -NET, []], f.trouble());
  });

  if (!all) it("a debt was only smaller than Finance had thought, and that part was taken back: no money had come in for it, so the next payment pays for a write-off in full", async () => {
    const { b, late } = await twoWrittenOff("smaller_debt", 2), third = await again(b), byHand = (minor: number) => sim.control.refundByHand(third.ref, minor);
    byHand(4000);
    const small = byHand(400);
    await deliver();
    assert.deepEqual([await said(third.id), await balance(b), await writtenOff(b, 800, third.id, 800), await balance(b)], [[200, "duplicate_returned"], -800, [200, undefined], 0], "Rumazi's part of the fee does not come back with a refund by hand before the payout");
    sim.control.settleRefund(small, "failed");
    await deliver();
    assert.deepEqual([await findings(b, third.id), await takenBack(b, 400), await balance(b)], [[["refund_fee_not_returned", 727], ["write_off_exceeds_debt", 400]], 400, 0], f.trouble());
    byHand(400);
    await deliver();
    const fourth = await again(b), r = await decide(fourth.id, b.payment);
    assert.deepEqual([r.httpStatus, r.body["writeOffTakenBackMinor"], await balance(b), await findings(b, b.payment, late.id, third.id, fourth.id)], [200, NET, -NET - 400, [["refund_fee_not_returned", 800]]], JSON.stringify(r.body));
  });

  if (!all) it("that server had paid out three payments, the first two were written off, and then the refund of the third one fails: its money pays for the two write-offs one after the other, not for each of them", async () => {
    const { b, late, last, lastBack } = await twoWrittenOff("three_paid_out", 3), three = [b.payment, late.id, last.id];
    sim.control.settleRefund(lastBack, "failed");
    await deliver();
    // 44.00 for one booking, and Portava's 8.00 are in it. The Buddy had 108.00, and 72.00 of those were written off.
    const covered = NET + 800, seen = async () => [await findings(b, ...three), await balance(b)];
    assert.deepEqual([await net(last.id), await seen()], [covered, [[["write_off_exceeds_debt", covered]], -NET]], f.trouble());
    assert.deepEqual([await takenBack(b, covered), await seen()], [covered, [[], -NET]]);
  });

  it("the second payment went back and its debt was written off before Finance said so, and then the traveller pays a third time: that one takes the second one's place, and what was written off is taken back", async () => {
    const { b, late } = await bothPaidOut("third_time_early", [undefined]);
    sim.control.refundByHand(late.ref, 4400);
    await deliver();
    assert.deepEqual(await writtenOff(b, NET, late.id), [200, undefined]);
    const third = await again(b);
    assert.deepEqual([await said(third.id, b.payment), await waits(b), await balance(b)], [[409, "already_decided"], true, 0]);
    assert.deepEqual([await said(third.id, late.id), await waits(b)], [[200, "duplicate_replacement"], false]);
    assert.equal(await paidAtLast(b, NET, third.id, b.payment, late.id, third.id), NET);
  });

  it("Finance wrote that loss off, and then a second payment comes: once Finance has put it in the first one's place, the write-off is taken back in the same step, and the Buddy is paid for the booking once", async () => {
    const { b, settle } = await paidOutThenLost("written_off");
    await settle();
    const { closes } = await disputed(b.payment);
    await closes("lost", 1);
    assert.deepEqual(await writtenOff(b), [200, undefined]);
    const late = await again(b);
    const old = (await offs(b))[0]!;
    assert.deepEqual([await waits(b), await balance(b), await f.payable(b), await planning(1, late.id)], [true, 0, NET, [TWICE]], "until Finance has decided nothing is taken back, and nothing is paid");
    const r = await decide(late.id, b.payment);
    assert.deepEqual([r.httpStatus, r.body["outcome"], r.body["writeOffTakenBackMinor"], (await offs(b))[0]], [200, "duplicate_replacement", NET, old]);
    assert.deepEqual([(await decide(late.id, b.payment)).body["replayed"], (await offs(b)).length, await f.payable(b)], [true, 2, 0], "pressed twice, it is taken back once, also in the journal");
    assert.equal(await paidAtLast(b, NET, late.id, b.payment, late.id), NET, "72.00 in all for the two bookings");
  });

  for (const how of ["lost in a dispute", "refunded by hand"] as const) for (const paidOut of [false, true]) it(`the write-off was taken back for the second payment, and then that one is ${how}${paidOut ? ", after it had paid for the loss" : ""}: the Buddy owes the first payout again, nothing more, and Finance can give it up again`, async () => {
    const { b, settle } = await paidOutThenLost(`gone_again_${how.slice(0, 4)}_${paidOut}`);
    await settle();
    await (await disputed(b.payment)).closes("lost", 1);
    assert.deepEqual([await writtenOff(b), await balance(b)], [[200, undefined], 0]);
    const late = await again(b);
    assert.deepEqual([await said(late.id, b.payment), await balance(b), (await offs(b)).map((d) => d["minor"])], [[200, "duplicate_replacement"], -NET, [NET, -NET]]);
    if (paidOut) {
      assert.equal(await paidAtLast(b, NET, late.id, b.payment, late.id), NET, "for the other booking: the second payment pays for the loss");
      await arrives((await payoutOf(late.id))!);
    }
    // By hand and before its payout, Portava's 8.00 of the fee did not go back with it. The report says so, and until then they count as the Buddy's.
    const fee = how === "refunded by hand" && !paidOut ? 800 : 0;
    if (how === "refunded by hand") { sim.control.refundByHand(late.ref, 4400); await deliver(); } else await (await disputed(late.id)).closes("lost", 1);
    assert.deepEqual([await said(late.id), await waits(b), await balance(b), await findings(b, b.payment, late.id)], [[200, "duplicate_returned"], false, -NET - fee, fee ? [["refund_fee_not_returned", fee]] : []], f.trouble());
    assert.deepEqual((await offs(b)).map((d) => d["minor"]), [NET, -NET], "that write-off is over for good");
    assert.deepEqual([await writtenOff(b, NET, paidOut ? late.id : b.payment, NET + fee), await balance(b), (await offs(b)).map((d) => d["minor"])], [[200, undefined], 0 - fee, [NET, -NET, NET]], f.trouble());
  });

  it("only a part of the loss had been written off: no more than that is taken back", async () => {
    const { b, settle } = await paidOutThenLost("written_off_part");
    await settle();
    await (await disputed(b.payment)).closes("lost", 1);
    assert.deepEqual([await writtenOff(b, 1000), await balance(b)], [[200, undefined], 1000 - NET]);
    const late = await again(b), r = await decide(late.id, b.payment);
    assert.deepEqual([r.httpStatus, r.body["writeOffTakenBackMinor"], await balance(b), (await offs(b)).map((d) => d["minor"])], [200, 1000, -NET, [1000, -1000]]);
  });

  // ── who waits for it in the database ───────────────────────────────────────

  it("a server that does not know the rule cannot send such a payout: the database refuses its mark", async () => {
    const b = await earned("older_server");
    await planning(2, b.payment);
    const payout = (await payoutOf(b.payment))!, late = await again(b);
    // As an older server sees it: one payment.
    const blind = { ...deps, store: { ...deps.store, listPaymentsForBooking: async (id: string) => { const r = await deps.store.listPaymentsForBooking(id); return r.ok ? { ...r, value: r.value.filter((p) => p.id !== late.id) } : r; } } };
    const mark = () => raised(w.db.query("UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded', updated_at=now() WHERE id=$1", [payout]));
    assert.equal(await mark(), "second_payment_undecided");
    await refunded(b, late.id);
    assert.equal(await mark(), "second_payment_undecided", "the refund alone settles nothing");
    // The worker takes the plan back, so that nothing else in it waits, and the payment is free for a later one.
    assert.deepEqual([await send(payout, blind), asked(b), await payoutRow(payout), await payoutOf(b.payment)], ["second_payment_undecided", 0, { state: "carried_forward", amount: NET, payout_ref: null, failure_code: null }, null], f.trouble());
    assert.deepEqual([await planning(2, b.payment), await said(late.id), await planning(2, b.payment)], [[TWICE], [200, "duplicate_returned"], [null]]);
    assert.deepEqual([await send((await payoutOf(b.payment))!, blind), await send(payout, blind), asked(b)], ["requested", "skipped_carried_forward", 1]);
  });

  it("only the server's role reads the decision or decides, nobody changes one, and the record's shape is checked", async () => {
    const may = async (x: string, role: string) => w.one<boolean>("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE')", [role, `public.${x}`]);
    const open = ["rab_credit_waits(rent_buddy_booking_payments)", "rab_paid_by_another(rent_buddy_booking_payments)", "rab_finance_duplicate_decision(uuid)", "rab_second_payment_waits(uuid)", "rab_resolve_duplicate(uuid,uuid,uuid,text,timestamptz,jsonb)"];
    const own = ["rab_own_booking(uuid,uuid)", "rab_money_left(rent_buddy_booking_payments)", "rab_payment_made_for(rent_buddy_booking_payments)", "rab_payment_was_for(rent_buddy_booking_payments)", "rab_paid_for_the_same(rent_buddy_booking_payments)", "rab_debt_is_repaid(uuid)", "rab_refund_waits(rent_buddy_booking_payments)", "rab_duplicate_decision_stands(rab_finance_decisions)", "rab_duplicate_returned(uuid)", "rab_replacement_refused(uuid)", "rab_duplicate_standing(uuid)", "rab_payment_slot(rent_buddy_booking_payments)", "rab_second_payment_payout_guard()", "rab_second_payment_replacement_guard()"];
    for (const x of [...open, ...own]) assert.deepEqual([await may(x, "anon"), await may(x, "authenticated"), await may(x, "service_role")], [false, false, open.includes(x)], x);
    const b = await earned("shape"), late = await again(b);
    await refunded(b, late.id);
    assert.deepEqual(await said(late.id), [200, "duplicate_returned"]);
    const id = (await written(b))[0]!["id"];
    for (const sql of ["UPDATE public.rab_finance_decisions SET reason='another reason' WHERE id=$1", "DELETE FROM public.rab_finance_decisions WHERE id=$1"]) assert.notEqual(await raised(w.db.query(sql, [id])), "allowed", sql);
    const row = (over: Json) => { const r = { kind: "duplicate_returned", payment_id: late.id, replaces_id: null, currency: "USD", amount_minor: 0, operator_id: fin, reason: WHY, evidence: { lost: [] }, previous: {}, ...over };
      return raised(w.db.query(`INSERT INTO public.rab_finance_decisions(${Object.keys(r).join(",")}) VALUES(${Object.keys(r).map((_k, i) => `$${i + 1}`).join(",")})`, Object.values(r))); };
    for (const [over, name] of [[{ replaces_id: b.payment }, /rfd_replaces/], [{ kind: "duplicate_replacement" }, /rfd_replaces/], [{ kind: "duplicate_replacement", replaces_id: late.id }, /rfd_replaces/], [{ evidence: {} }, /rfd_subject/], [{ amount_minor: 1 }, /rfd_subject/], [{ kind: "duplicate_other" }, /kind_check|rfd_subject/]] as [Json, RegExp][])
      assert.match(await row(over), name, JSON.stringify(over));
  });
});

describe("another Buddy in place of a booking that was paid twice", { skip: !HAVE_DB }, () => {
  it("is refused until Finance has decided, although all of the money went back; the rescue of such a booking waits for a person", async () => {
    const w = await bookingOwnerWorld("twice");
    try {
      await w.root.all(PROPOSAL);
      const r = await buddyWorld(w), a = await r.appointment(), op = randomUUID(), fin = randomUUID();
      try {
        await w.root.all("INSERT INTO auth.users(id,email) VALUES($1,'fin@example.invalid')", [fin]);
        await w.root.all("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,'fin_twice','Finance','admin') ON CONFLICT(id) DO UPDATE SET role='admin'", [fin]);
        await w.root.all("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [fin]);
        assert.equal(await a.attest(op), "recorded");
        assert.equal(await a.reserve(op), "held");
        assert.equal(((await a.execute(op)) as Json).state, "confirmed");
        assert.deepEqual([await a.charge(`one-${op}`), await a.charge(`two-${op}`, r.service, 0, 2)], ["charged", "charged"]);
        const finds = () => w.root.one<string>("SELECT public.rab_rescue_finance_state(b) FROM public.rent_buddy_bookings b WHERE b.id=$1", [a.booking]);
        assert.equal((await a.quote(r.service, a.providers[0]!, "release", 1)).receipt?.action, "release");
        assert.equal(await finds(), "payment_review");
        await w.root.all("UPDATE public.rent_buddy_booking_payments SET state='refunded', amount_refunded_minor=amount_captured_minor, intent_ref='pi_'||attempt_no, updated_at=now() WHERE booking_id=$1", [a.booking]);
        const offer = (id: string) => a.offer(id, 1, { booking: a.booking, quote: 1, generation: 2 }).then(() => "taken", (e: Error) => e.message);
        assert.deepEqual([await finds(), await offer(randomUUID())], ["payment_review", "prior_payment_reconciliation_required"]);
        const [p] = await w.root.all<Json>("SELECT id, recipient_ref, intent_ref, to_jsonb(updated_at)#>>'{}' AS seen FROM public.rent_buddy_booking_payments WHERE booking_id=$1 AND attempt_no=2", [a.booking]);
        const d = await w.root.one<Json>("SELECT public.rab_resolve_duplicate($1,$2,NULL,$3,$4,$5)", [fin, p!["id"], WHY, p!["seen"], JSON.stringify({ provider: "stripe", account: p!["recipient_ref"], intentRef: p!["intent_ref"], currency: "USD", livemode: false,
          capturedMinor: 4000, refundedMinor: 4000, requestIds: ["req_1"], checkedAt: new Date().toISOString() })]);
        assert.equal(d["outcome"], "duplicate_returned", JSON.stringify(d));
        assert.deepEqual([await finds(), await offer(randomUUID())], ["refunded", "taken"]);
      } finally { await r.stopApi(); }
    } finally { await w.close(); }
  });
});
