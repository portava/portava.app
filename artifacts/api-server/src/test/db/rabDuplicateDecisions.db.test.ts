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

import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { settleDispute, supabaseDisputeFinance, writeOffDebt } from "../../services/payments/bookingPayments/disputeReconciliation.ts";
import { duplicateStanding } from "../../services/payments/bookingPayments/duplicateDecisions.ts";
import { supabaseDuplicateFinance } from "./fixtures/changeStore.ts";
import { resolveDuplicatePayment, type DuplicateEvidence, type DuplicateFinance } from "../../services/payments/bookingPayments/duplicateResolution.ts";
import { reconcilePayout, supabasePayoutFinance } from "../../services/payments/bookingPayments/payoutReconciliation.ts";
import { repeatRefund, requestBookingRefund } from "../../services/payments/bookingPayments/refunds.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import type { StripeSimulator } from "../helpers/stripeSimulator.ts";
import { buddyWorld } from "./bookingOwnerBuddyWorld.ts";
import { bookingOwnerWorld } from "./bookingOwnerWorld.ts";
import { NET, financeProposalWorld, raised, type Earned, type FinanceWorld } from "./financeProposalWorld.ts";
import { HAVE_DB } from "./localDb.ts";

type Json = Record<string, any>;
const PROPOSAL = readFileSync(new URL("./fixtures/rabDuplicateDecisionsProposal.sql", import.meta.url), "utf8");
const WHY = "Compared both charges at Stripe";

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
    const all = await deps.store.listPaymentsForBooking(b.booking), decisions = await deps.duplicates!.forBooking(b.booking); assert.ok(all.ok && decisions.ok);
    const out: string[] = [];
    for (const id of payments) {
      const p = all.value.find((x) => x.id === id)!;
      const here = await duplicateStanding(deps.store, (of) => deps.store.listRefundsForPayment(of), p, all.value, decisions.value), there = await w.one<string>("SELECT public.rab_duplicate_standing($1)", [id]);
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
  const givenUp = async (refundId: string, outside: number, minor = 4400) => { const r = await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,$3,$4,$5)", [fin, refundId, minor, outside, WHY]); assert.equal(r["refused"], undefined, JSON.stringify(r)); };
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
    assert.deepEqual([answer.httpStatus, answer.body], [200, { decisionId: d!["id"], outcome: "duplicate_returned", paymentId: late.id, replacesId: late.id, replayed: false }]);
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

  // Whether money that was repaid another way may count, and on what proof, is not decided yet. Until then nobody is paid twice, and nobody is paid.
  it("the refund of a payment too many bounced and it was repaid by bank transfer: no decision is possible, the text says so, and the booking stays held", async () => {
    const b = await earned("bank_transfer"), late = await again(b);
    await refunded(b, late.id);
    await givenUp(await bounced(late.id), 4400);
    const answers = [];
    for (const [paymentId, replacesId] of [[late.id, null], [b.payment, null], [late.id, b.payment], [b.payment, late.id]] as const) answers.push(await decide(paymentId, replacesId));
    assert.deepEqual(answers.map((r) => [r.httpStatus, r.body["error"]]), [[409, "money_not_back"], [409, all ? "replacement_required" : "money_not_back"], [409, "replacement_not_whole"], [409, "money_not_back"]]);
    assert.match(String(answers[0]!.body["message"]), /do not repay it again/);
    assert.deepEqual([await waits(b), (await written(b)).length, await planning(2, b.payment, late.id)], [true, 0, [TWICE, TWICE]]);
  });

  it("nobody decides about a booking of their own, also not as one of Finance", async () => {
    const b = await earned("own_booking"), late = await again(b);
    await refunded(b, late.id);
    await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [b.user]);
    try { assert.deepEqual([await said(late.id, null, { operatorUserId: b.user }), await written(b)], [[403, "own_booking"], []]); }
    finally { await w.db.query("DELETE FROM public.rab_finance_operators WHERE user_id=$1", [b.user]); }
    const own = (user: string) => w.one<boolean>("SELECT public.rab_own_booking($1,$2)", [user, b.booking]);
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
  for (const fee of ["with it", "later", "never"] as const) it(`the second payment is refunded at Stripe by hand before any payout, and Portava's fee goes back ${fee}: ${fee === "never" ? "the Buddy is short of that fee, and the report names it" : "the Buddy has lost nothing"}`, async () => {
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
    assert.deepEqual([(await ask(b, "support_decision", second.id)).slice(0, 3), await said(second.id)], [[202, undefined, [0, 4400]], [200, "duplicate_returned"]]);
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
      // Finance may say first that it was one too many, or take back first what was given up.
      const says = named || second === "refunded by hand";
      if (!named && says) assert.deepEqual([await said(late.id), await balance(b), await findings(b, b.payment, late.id)], [[200, "duplicate_returned"], 800, [["write_off_exceeds_debt", NET]]]);
      assert.deepEqual([await takenBack(b, NET), await balance(b), await f.payable(b)], [NET, 800, 800]);
      if (!says) assert.deepEqual(await said(late.id), [200, "duplicate_returned"]);
      assert.deepEqual([await standing(b, b.payment, late.id), await waits(b), await findings(b, b.payment, late.id), await balance(b)], [["undecided", "settled"], false, [], 800]);
      // And the loss that is none is not written off a second time.
      assert.equal((await writtenOff(b, 1, late.id))[0], 409);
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
    // What was given up is owed again, and the first payment pays it: 72.00 in all for the two bookings, and where Portava had
    // given back its fee for the dispute that was won, that is still theirs.
    assert.deepEqual([await balance(b), await findings(b, b.payment, late.id)], [(won ? 0 : 800) - NET, [["write_off_exceeds_debt", NET]]]);
    assert.deepEqual([await takenBack(b, NET), await balance(b)], [NET, (won ? 0 : 800) - NET]);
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

  it("both payments went back and the debt was written off, and then the traveller pays a third time: that one does not take the place either", async () => {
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
    assert.deepEqual([await said(third.id, b.payment), await waits(b), await balance(b), await planning(1, third.id)], [[409, "loss_written_off"], true, 0, [TWICE]], "and nothing is kept back from their other bookings meanwhile");
    await refunded(b, third.id);
    assert.deepEqual([await said(third.id), await waits(b), await balance(b)], [[200, "duplicate_returned"], false, 0]);
  });

  /** What the write-off covered is owed again, and Finance takes it back. The next payout, with another booking, pays that debt. Answers what it pays. */
  async function paidAtLast(b: Earned, minor: number, payment: string, ...payments: string[]): Promise<number> {
    assert.deepEqual([await balance(b), await findings(b, ...payments), await takenBack(b, minor), await findings(b, ...payments), await balance(b)], [-minor, [["write_off_exceeds_debt", minor]], minor, [], -minor]);
    const other = await f.completed(await f.another(b));
    await planning(4);
    assert.deepEqual(await planning(1, payment, other.payment), [null, null], f.trouble());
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

  if (!all) it("three payments: the third one had the place, was paid out and lost, and its debt was written off. The first two have their money again: the first one counts by itself, and the second one, that never was in the third one's place, does not take it", async () => {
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
    assert.deepEqual([await waits(b), await said(late.id, third.id), await said(third.id), await waits(b)], [true, [409, "loss_written_off"], [200, "duplicate_returned"], true]);
    await refunded(b, late.id);
    assert.deepEqual([await said(late.id), await waits(b)], [[200, "duplicate_returned"], false]);
    assert.equal(await paidAtLast(b, NET, b.payment, b.payment, late.id, third.id), NET + 800);
  });

  it("the second payment went back and its debt was written off before Finance said so, and then the traveller pays a third time: that one takes nobody's place, and Finance can still record what went back", async () => {
    const { b, late } = await bothPaidOut("third_time_early", [undefined]);
    sim.control.refundByHand(late.ref, 4400);
    await deliver();
    assert.deepEqual(await writtenOff(b, NET, late.id), [200, undefined]);
    const third = await again(b);
    assert.deepEqual([await said(third.id, late.id), await said(third.id, b.payment)], [[409, "loss_written_off"], [409, "loss_written_off"]].map((x, n) => (n === 0 ? x : [409, "already_decided"])));
    assert.deepEqual([await said(late.id), await said(third.id, b.payment), await waits(b), await balance(b)], [[200, "duplicate_returned"], [409, "loss_written_off"], true, 0]);
    await refunded(b, third.id);
    assert.deepEqual([await said(third.id), await waits(b), await balance(b)], [[200, "duplicate_returned"], false, 0]);
  });

  it("Finance wrote that loss off: the second payment is refused as a replacement, because the Buddy would be paid for the booking twice", async () => {
    const { b, settle } = await paidOutThenLost("written_off");
    await settle();
    const { closes } = await disputed(b.payment);
    await closes("lost", 1);
    assert.deepEqual(await writtenOff(b), [200, undefined]);
    const late = await again(b);
    assert.deepEqual([await said(late.id, b.payment), await written(b), await planning(1, late.id)], [[409, "loss_written_off"], [], [TWICE]]);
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
