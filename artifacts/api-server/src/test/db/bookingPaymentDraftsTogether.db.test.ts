/**
 * bookingPaymentDraftsTogether.db.test.ts: all six drafts of the booking payments in one database, and money that comes back or
 * bounces while two or three payments of one booking wait for Finance.
 *
 *   Ana pays a Buddy USD 44.00 = 40.00 service + 4.00 tax. Commission is 4.00, so 36.00 is the Buddy's, once per booking.
 *
 * It needs Finance's part (duplicateResolution.ts, financeProposalWorld.ts and its two proposals) and the three proposals of the
 * booking changes. Where one of them is missing it fails: a skipped database test would verify nothing.
 * The helpers are those of Finance's rabDuplicateDecisions.db.test.ts. Stripe is the local simulator, which is not Stripe.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { workOutObligation } from "../../services/payments/bookingPayments/changeObligation.ts";
import { settleBookingChanges } from "../../services/payments/bookingPayments/changeRefunds.ts";
import { settleDispute, supabaseDisputeFinance, writeOffDebt } from "../../services/payments/bookingPayments/disputeReconciliation.ts";
import { duplicateStanding } from "../../services/payments/bookingPayments/duplicateDecisions.ts";
import { supabaseDuplicateFinance } from "./fixtures/changeStore.ts";
import { resolveDuplicatePayment, type DuplicateFinance } from "../../services/payments/bookingPayments/duplicateResolution.ts";
import { listRefundChoices } from "../../services/payments/bookingPayments/refundChoice.ts";
import { repeatRefund, requestBookingRefund } from "../../services/payments/bookingPayments/refunds.ts";
import type { StripeSimulator } from "../helpers/stripeSimulator.ts";
import { NET, financeProposalWorld, raised, type Earned, type FinanceWorld } from "./financeProposalWorld.ts";
import { HAVE_DB } from "./localDb.ts";

type Json = Record<string, any>;
const WHY = "Compared both charges at Stripe";

describe("the drafts of the booking payments together", { skip: !HAVE_DB }, () => {
  let f: FinanceWorld, w: FinanceWorld["w"], sim: StripeSimulator, deps: PaymentSliceDeps, finance: DuplicateFinance, fin: string;
  before(async () => {
    f = await financeProposalWorld(["bookingMaterialChangeProposal", "bookingCaptureOutcomeProposal", "rabDuplicateDecisionsProposal", "rabChangeFinanceProposal", "bookingSupplementaryCaptureProposal", "bookingMaterialChangeFinanceLinkProposal"]
      .map((n) => readFileSync(new URL(`./fixtures/${n}.sql`, import.meta.url), "utf8")));
    ({ w, sim, deps, fin } = f);
    finance = supabaseDuplicateFinance(f.bridge.client);
  });
  after(async () => { await f?.close(); });
  afterEach(() => f.checked());

  /** A Buddy with one paid booking, completed two months ago. */
  const earned = async (name: string) => f.completed(await f.paid(name));
  const again = (b: Earned, more: { tipMinor?: number } = {}) => f.again(b, more), refunded = (b: Earned, id: string, minor?: number) => f.refunded(b, id, minor);
  const deliver = () => f.deliver(), disputed = (id: string) => f.disputed(id), planning = (back: number, ...payments: string[]) => f.planning(back, payments), payoutOf = (id: string) => f.payoutOf(id);
  const send = (id: string, by = deps) => f.send(id, by), payoutRow = (id: string) => f.payoutRow(id);
  const decide = (paymentId: string, replacesId: string | null = null, over: Json = {}) => resolveDuplicatePayment(deps, finance, { paymentId, replacesId, operatorUserId: fin, reason: WHY, ...over });
  const said = async (paymentId: string, replacesId: string | null = null, over: Json = {}) => { const r = await decide(paymentId, replacesId, over); return [r.httpStatus, r.body["error"] ?? r.body["outcome"]]; };
  const waits = (b: Earned) => w.one<boolean>("SELECT public.rab_second_payment_waits($1)", [b.booking]);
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
  /** What Stripe was asked to pay this Buddy. */
  const asked = (b: Earned) => sim.requests.filter((r) => r.method === "POST" && r.path === "/v1/payouts" && r.headers["Stripe-Account"] === b.recipient).length;
  const TWICE = "booking_paid_twice";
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

  it("both plans are open: the second payment's payout is planned and has not left, the dispute is won, and what comes back is planned beside it", async () => {
    for (const first of ["second", "credit"] as const) {
      const { b, settle } = await paidOutThenLost(`both_open_${first}`);
      await settle();
      const { dispute, closes } = await disputed(b.payment);
      await closes("lost", 1);
      const late = await again(b), other = await f.completed(await f.another(b));
      assert.deepEqual([await said(late.id, b.payment), await planning(1, late.id, other.payment)], [[200, "duplicate_replacement"], [null, null]]);
      const second = (await payoutOf(late.id))!;
      await closes("won", 2);
      assert.equal((await settleDispute(deps, supabaseDisputeFinance(f.bridge.client), { paymentId: b.payment, disputeRef: dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor: 800 })).httpStatus, 200);
      const third = await f.completed(await f.another(b));
      await w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-interval '1 month', dispute_window_expires_at=dispute_window_expires_at-interval '1 month' WHERE id=$1", [third.booking]);
      assert.deepEqual(await planning(3, third.payment), [null]);
      const credit = (await payoutOf(third.payment))!, amounts = async (id: string) => { const r = await payoutRow(id); return [r["amount"], r["state"]]; };
      // 36.00 for the second payment and another booking, less the old debt; and 44.00: a third booking with 8.00 of the fee, for which nothing is kept back any more.
      assert.deepEqual([await amounts(second), await amounts(credit), asked(b)], [[3600, "planned"], [4400, "planned"], 1]);
      // An older server sends the first plan as it is, and then with the balance of now.
      const mark = (set: string) => raised(w.db.query(`UPDATE public.rent_buddy_monthly_payouts SET ${set}failure_code='no_answer_recorded', updated_at=now() WHERE id=$1`, [second]));
      assert.deepEqual([await mark(""), await mark("adjustment_minor=800, amount_minor=8000, ")], ["payout balance changed", "duplicate_capture_reconciliation_required"]);
      const sends = { second: async () => assert.equal(await send(second), TWICE), credit: async () => { assert.equal(await send(credit), "requested"); await arrives(credit); } };
      for (const which of first === "second" ? ["second", "credit"] as const : ["credit", "second"] as const) await sends[which]();
      assert.deepEqual([await planning(1, late.id, other.payment), await balance(b)], [[TWICE, null], 0]);
      const last = (await payoutOf(other.payment))!;
      assert.equal(await send(last), "requested");
      await arrives(last);
      // 36.00 for each of the three bookings and the 8.00. The second payment is still held.
      assert.deepEqual([await amounts(second), await amounts(credit), await amounts(last), asked(b), await payoutOf(late.id), await f.payable(b)], [[3600, "carried_forward"], [4400, "paid"], [3600, "paid"], 3, null, NET]);
    }
  });

  for (const when of ["not planned", "planned, and sent first", "planned, and sent last", "on its way", "paid out"] as const) it(`the first payment's 36.00 were kept back from other bookings, and then the dispute is won: a payout that lists no payment. The second payment is ${when}`, async () => {
    const { b, settle } = await paidOutThenLost(`credit_${when.replace(/\W+/g, "_")}`);
    await settle();
    const { dispute, closes } = await disputed(b.payment);
    await closes("lost", 1);
    const o1 = await f.completed(await f.another(b)), o2 = await f.completed(await f.another(b));
    await planning(1, o1.payment, o2.payment);
    const others = (await payoutOf(o1.payment))!;
    assert.equal(await send(others), "requested");
    await arrives(others);
    assert.equal((await payoutRow(others))["amount"], 3600, "72.00 less the 36.00 that were lost");
    const late = await again(b), left = when === "on its way" || when === "paid out";
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    let second: string | null = null;
    if (when !== "not planned") {
      await w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-interval '1 month', dispute_window_expires_at=dispute_window_expires_at-interval '1 month' WHERE id=$1", [b.booking]);
      assert.deepEqual(await planning(3, late.id), [null]);
      second = (await payoutOf(late.id))!;
      assert.equal((await payoutRow(second))["amount"], NET);
      if (left) assert.equal(await send(second), "requested");
      if (when === "paid out") await arrives(second);
    }
    await closes("won", 2);
    assert.equal((await settleDispute(deps, supabaseDisputeFinance(f.bridge.client), { paymentId: b.payment, disputeRef: dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor: 800 })).httpStatus, 200);
    // 36.00 and the 8.00 of the fee. They wait once the second payment has left.
    assert.equal(await balance(b), left ? 0 : NET + 800);
    await planning(when === "not planned" ? 3 : 4);
    const empty = await w.all<Json>("SELECT id, amount_minor::int AS amount FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state='planned' AND coalesce(array_length(booking_payment_ids,1),0)=0", [b.recipient]);
    assert.deepEqual(empty.map((r) => r["amount"]), left ? [] : [NET + 800]);
    const mark = (id: string, set = "") => raised(w.db.query(`UPDATE public.rent_buddy_monthly_payouts SET ${set}failure_code='no_answer_recorded', updated_at=now() WHERE id=$1`, [id]));
    if (left) {
      if (when === "on its way") await arrives(second!);
      // An older server planned the credit all the same.
      const old = randomUUID(), made = await raised(w.db.query(`INSERT INTO public.rent_buddy_monthly_payouts SELECT (jsonb_populate_record(p, jsonb_build_object('id',$2::uuid,'period','2026-01','idempotency_key','older:'||$2::text,'state','planned','payout_ref',null,
        'amount_minor',4400,'gross_minor',0,'adjustment_minor',4400,'booking_payment_ids','{}'::uuid[],'settled',null,'failure_code',null,'resolution',null))).* FROM public.rent_buddy_monthly_payouts p WHERE p.id=$1`, [others, old]));
      assert.deepEqual([made, await mark(old)], ["allowed", "payout balance changed"]);
      const n = asked(b);
      await send(old);
      assert.equal(asked(b), n, "nor does today's worker send it");
    } else {
      const credit = async () => { assert.equal(await send(empty[0]!["id"]), "requested"); await arrives(empty[0]!["id"]); };
      const later = async () => { if (!second) return; assert.notEqual(await mark(second, `adjustment_minor=${await balance(b)}, amount_minor=${NET + await balance(b)}, `), "allowed"); assert.equal(await send(second), TWICE); };
      if (when === "planned, and sent first") { await later(); await credit(); } else { await credit(); await later(); }
    }
    for (const n of [1, 2, 3, 4]) await planning(n);
    const gone = await w.one<number>("SELECT sum(amount_minor)::int FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state='paid'", [b.recipient]);
    const waiting = await w.all("SELECT id FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state IN ('planned','requested','pending','in_transit')", [b.recipient]);
    // Three bookings at 36.00. With the credit, the 8.00 of the fee as well.
    assert.deepEqual([gone, waiting.length, await waits(b), await standing(b, b.payment, late.id)], [3 * NET + (left ? 0 : 800), 0, true, ["reopened", "undecided"]]);
  });

  it("of three payments two are too many: the one that stays takes the place of the first, every refund bounces once, and it is paid out once", async () => {
    const b = await earned("three_all"), second = await again(b), stays = await again(b), all = [b.payment, second.id, stays.id];
    const now = async () => [await standing(b, ...all), await waits(b), (await planning(1, stays.id))[0]];
    await refunded(b, b.payment);
    assert.deepEqual([await said(b.payment), await said(stays.id, b.payment)], [[409, "replacement_required"], [200, "duplicate_replacement"]]);
    assert.deepEqual(await now(), [["settled", "undecided", "undecided"], true, TWICE]);
    const failed = await bounced(b.payment);
    assert.deepEqual(await now(), [["reopened", "undecided", "undecided"], true, TWICE]);
    await givenUp(failed, 0);
    await refunded(b, second.id);
    assert.deepEqual([await said(second.id), await now()], [[200, "duplicate_returned"], [["reopened", "settled", "undecided"], true, TWICE]]);
    const { closes } = await disputed(b.payment);
    await closes("lost", 1);
    assert.deepEqual([await now(), await said(stays.id, b.payment)], [[["reopened", "settled", "undecided"], true, TWICE], [200, "duplicate_replacement"]]);
    assert.deepEqual([await standing(b, ...all), await waits(b)], [["settled", "settled", "undecided"], false]);
    const failed2 = await bounced(second.id);
    assert.deepEqual([await standing(b, ...all), await waits(b)], [["settled", "reopened", "undecided"], true]);
    sim.control.refundByHand(second.ref, 4400);
    await deliver();
    // The failed refund is still open. Finance closes it with nothing owed, and can decide then.
    assert.deepEqual(await said(second.id), [409, "refund_open"]);
    await givenUp(failed2, 0, 0);
    assert.deepEqual([await said(second.id), await standing(b, ...all), await waits(b)], [[200, "duplicate_returned"], ["settled", "settled", "undecided"], false]);
    await planning(1, ...all);
    const payout = (await payoutOf(stays.id))!;
    assert.deepEqual([await payoutOf(b.payment), await payoutOf(second.id), asked(b), await send(payout), (await payoutRow(payout))["amount"]], [null, null, 0, "requested", NET]);
    await arrives(payout);
    for (const n of [1, 2, 3]) await planning(n, ...all);
    assert.deepEqual([asked(b), await f.payable(b), await balance(b), await w.all("SELECT payment_id, replaces_id FROM public.rab_payment_replacements WHERE payment_id=ANY($1)", [all]),
      await w.one<number>("SELECT count(*)::int FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state IN ('planned','requested','pending','in_transit')", [b.recipient])], [1, 0, 0, [{ payment_id: stays.id, replaces_id: b.payment }], 0]);
  });

  for (const recorded of [false, true]) it(`the second payment was paid out and went back, Finance wrote that debt off, and then the first payment's dispute is won: the booking is paid out once. That the second one went back is ${recorded ? "recorded" : "not recorded"}`, async () => {
    const { b, settle } = await paidOutThenLost(`written_off_${recorded}`);
    await settle();
    const { dispute, closes } = await disputed(b.payment);
    await closes("lost", 1);
    const late = await again(b), other = await f.completed(await f.another(b));
    assert.deepEqual([await said(late.id, b.payment), await planning(1, late.id, other.payment)], [[200, "duplicate_replacement"], [null, null]]);
    const both = (await payoutOf(late.id))!;
    assert.deepEqual([await payoutOf(other.payment), await send(both), (await payoutRow(both))["amount"]], [both, "requested", NET], "72.00 less the 36.00 that were lost");
    await arrives(both);
    sim.control.refundByHand(late.ref, 4400);
    await deliver();
    if (recorded) assert.deepEqual(await said(late.id), [200, "duplicate_returned"]);
    assert.equal(await balance(b), -NET);
    const off = await writeOffDebt(supabaseDisputeFinance(f.bridge.client), { partyId: await party(b), currency: "USD", operatorUserId: fin, reason: WHY, paymentId: late.id, amountMinor: NET, seenMinor: NET });
    assert.deepEqual([off.httpStatus, await balance(b)], [200, 0], JSON.stringify(off.body));
    await closes("won", 2);
    assert.equal((await settleDispute(deps, supabaseDisputeFinance(f.bridge.client), { paymentId: b.payment, disputeRef: dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor: 800 })).httpStatus, 200);
    // The Buddy keeps the 36.00 that were written off, so of the 44.00 that came back only the 8.00 of the fee are left to pay.
    assert.equal(await balance(b), 800);
    for (let round = 0; round < 2; round++) {
      for (const n of [1, 2, 3, 4]) await planning(n, b.payment, late.id, other.payment);
      for (const { id } of await w.all<Json>("SELECT id FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state='planned' ORDER BY created_at, id", [b.recipient])) if (await send(id) === "requested") await arrives(id);
    }
    // Two bookings at 36.00, and the 8.00.
    assert.deepEqual([await w.one<number>("SELECT sum(amount_minor)::int FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state='paid'", [b.recipient]), asked(b), await balance(b)], [2 * NET + 800, 3, 0]);
  });

  for (const when of ["before it was paid out", "after it was paid out", "after it was paid out, and the loss is written off before that is recorded"] as const) it(`a booking with an agreed extra charge: the original was paid out and lost, the payment in its place went back too, ${when}. Finance writes the loss off, and the extra charge stays the Buddy's`, async () => {
    const by = f.withChanges, b = await f.paid(`extra_charge_${when.length}`, by);
    // 40.00 → 60.00, and Ana pays the 20.00 and their tax: 18.00 more for the Buddy.
    await w.db.query("UPDATE public.rent_buddy_bookings SET reviewed_total_minor=4000 WHERE id=$1", [b.booking]);
    const change = (await w.one<Json>("SELECT public.rab_material_change_open($1,'buddy',6000,false,600,'synthetic change',$2,$3)", [b.booking, randomUUID(), b.user]))["change"] as string;
    assert.equal((await w.one<Json>("SELECT public.rab_material_change_answer($1,$2,'accept',$3,(SELECT count(*)::int FROM public.rab_material_change_steps WHERE change_id=$3))", [b.booking, w.id.ana, change]))["state"], "accepted");
    const workedOut = async () => assert.deepEqual([(await settleBookingChanges(by, b.booking)).state, (await workOutObligation(by, b.booking)).state], ["settled", "answered"], f.trouble());
    await workedOut();
    const due = await w.one<Json>("SELECT public.rab_finance_obligation($1)", [b.booking]);
    const agreed = await w.one<Json>("SELECT public.rab_authorize_supplement($1,$2,$3,$4,$5,2200,'USD')", [b.booking, w.id.ana, change, due["obligation"], due["service_minor"]]);
    assert.equal(agreed["refused"], undefined, JSON.stringify(agreed));
    const extra = await f.attempt(b, { serviceMinor: 2000, columns: { supplementary_charge_id: agreed["charge"] } }, by);
    assert.equal((await w.one<Json>("SELECT public.rab_clear_supplement_capture($1,$2)", [extra.id, w.id.ana]))["refused"], undefined);
    await extra.pays();
    await workedOut();
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='scheduled' WHERE id=$1", [b.booking]);
    await f.completed(b);

    assert.deepEqual(await f.planning(2, [b.payment, extra.id], by), [null, null]);
    const both = (await payoutOf(b.payment))!;
    assert.deepEqual([await payoutOf(extra.id), await f.send(both, by), (await payoutRow(both))["amount"]], [both, "requested", NET + 1800]);
    await arrives(both);
    const { closes } = await disputed(b.payment);
    await closes("lost", 1);
    const late = await f.again(b, {}, by);
    const classes = () => w.all<Json>("SELECT p.capture_class AS class, c.net_minor::int AS net FROM public.rent_buddy_booking_payments p, LATERAL public.rab_charge_position(p) c WHERE p.booking_id=$1 ORDER BY p.attempt_no", [b.booking]);
    const EXTRA = { class: "supplementary", net: 1800 }, LOST = { class: "original", net: 0 };
    assert.deepEqual([await classes(), await balance(b)], [[LOST, EXTRA, { class: "duplicate", net: NET }], -NET]);

    const decides = async (replacesId: string | null) => { const r = await resolveDuplicatePayment(by, finance, { paymentId: late.id, replacesId, operatorUserId: fin, reason: WHY }); return [r.httpStatus, r.body["error"] ?? r.body["outcome"]]; };
    const off = async (paymentId: string) => { const r = await writeOffDebt(supabaseDisputeFinance(f.bridge.client), { partyId: await party(b), currency: "USD", operatorUserId: fin, reason: WHY, paymentId, amountMinor: NET, seenMinor: NET }); return [r.httpStatus, r.body["error"] ?? r.body["writtenOffNowMinor"]]; };
    assert.deepEqual([await decides(b.payment), await off(b.payment)], [[200, "duplicate_replacement"], [409, "payment_replaced"]], "the second payment pays that debt");
    const out = when !== "before it was paid out";
    if (out) {
      const beside = await f.completed(await f.another(b, by));
      await f.planning(1, [late.id, beside.payment], by);
      const paid = (await payoutOf(late.id))!;
      assert.deepEqual([await payoutOf(beside.payment), await f.send(paid, by), (await payoutRow(paid))["amount"], await balance(b)], [paid, "requested", NET, 0], "72.00 less the 36.00 that were lost");
      await arrives(paid);
    }
    if (out) { // the app refuses to refund a booking that was paid out, so this is done at Stripe
      sim.control.refundByHand(late.ref, 4400);
      await f.deliver(by);
    } else await f.refunded(b, late.id, 4400, by);
    assert.equal(await balance(b), -NET);
    // The debt is on the original while the second payment had not left, and on the second one after that.
    const owes = out ? late.id : b.payment;
    if (!out) assert.deepEqual(await off(owes), [409, "payment_replaced"], "it went back, and Finance has not said so yet");
    assert.deepEqual(await off(extra.id), [409, "not_this_charge"]);
    const steps = [async () => assert.deepEqual(await decides(null), [200, "duplicate_returned"]), async () => assert.deepEqual(await off(owes), [200, NET])];
    for (const step of when.endsWith("recorded") ? steps.reverse() : steps) await step();
    assert.deepEqual([await balance(b), await classes()], [0, [LOST, EXTRA, { class: "duplicate", net: 0 }]]);

    // The next booking is paid out whole: nothing is kept back from it, and nothing of this one is paid again.
    const other = await f.completed(await f.another(b, by));
    await w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-interval '1 month', dispute_window_expires_at=dispute_window_expires_at-interval '1 month' WHERE id=$1", [other.booking]);
    assert.deepEqual(await f.planning(3, [other.payment], by), [null]);
    const next = (await payoutOf(other.payment))!;
    assert.deepEqual([await f.send(next, by), (await payoutRow(next))["amount"]], ["requested", NET]);
    await arrives(next);
    for (const n of [1, 2, 3]) await f.planning(n, [], by);
    assert.deepEqual([asked(b), await balance(b), await f.payable(b)], [out ? 3 : 2, 0, 0]);
  });

  for (const recorded of [false, true]) it(`the payment in the first one's place went back as well, and a third one arrives: it takes the place of the second, and is paid out once. That the second went back was ${recorded ? "recorded before that, so the first one needs a decision too" : "not recorded"}`, async () => {
    const b = await earned(`third_${recorded}`);
    await refunded(b, b.payment);
    const second = await again(b);
    assert.deepEqual(await said(second.id, b.payment), [200, "duplicate_replacement"]);
    await refunded(b, second.id);
    if (recorded) assert.deepEqual(await said(second.id), [200, "duplicate_returned"]);
    const third = await again(b), all = [b.payment, second.id, third.id];
    // One replacement of a payment is kept for good, so the first one's place is not given a second time.
    assert.deepEqual(await said(third.id, b.payment), [409, recorded ? "replacement_already_recorded" : "already_decided"]);
    assert.deepEqual([await said(third.id, second.id), await waits(b)], [[200, "duplicate_replacement"], recorded]);
    if (recorded) assert.deepEqual([await planning(1, third.id), await said(b.payment)], [[TWICE], [200, "duplicate_returned"]]);
    assert.deepEqual([await standing(b, ...all), await waits(b), await planning(1, third.id)], [["settled", "settled", "undecided"], false, [null]]);
    const payout = (await payoutOf(third.id))!;
    assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"]], ["requested", NET]);
    await arrives(payout);
    for (const n of [1, 2, 3]) await planning(n, ...all);
    assert.deepEqual([asked(b), await balance(b), await f.payable(b), await w.all("SELECT payment_id, replaces_id FROM public.rab_payment_replacements WHERE payment_id=ANY($1) ORDER BY recorded_at", [all])],
      [1, 0, 0, [{ payment_id: second.id, replaces_id: b.payment }, { payment_id: third.id, replaces_id: second.id }]]);
  });


  const atStripe = async (method: "GET" | "POST", path: string, account: string | null, fields: Array<[string, string]>) => {
    const r = await sim.transport({ method, path, query: method === "GET" ? fields : [], form: method === "POST" ? fields : [],
      headers: { Authorization: "Bearer sk_test_by_hand", ...(method === "POST" && { "Idempotency-Key": randomUUID() }), ...(account && { "Stripe-Account": account }) } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as Json;
  };
  for (const fee of ["with it", "by itself"] as const) it(`a second payment that was paid out is refunded at Stripe, and Portava's fee goes back ${fee}: once, and the Buddy owes what they were paid`, async () => {
    const b = await earned(`fee_${fee.length}`);
    await refunded(b, b.payment);
    const late = await again(b);
    assert.deepEqual([await said(late.id, b.payment), await planning(1, late.id)], [[200, "duplicate_replacement"], [null]]);
    const payout = (await payoutOf(late.id))!;
    assert.equal(await send(payout), "requested");
    await arrives(payout);
    if (fee === "with it") await atStripe("POST", "/v1/refunds", b.recipient, [["payment_intent", late.ref], ["amount", "4400"], ["refund_application_fee", "true"]]);
    else sim.control.refundByHand(late.ref, 4400);
    await deliver();
    await deliver();
    const charge = (await atStripe("GET", `/v1/payment_intents/${late.ref}`, b.recipient, [["expand[]", "latest_charge"]]))["latest_charge"] as Json;
    const books = await w.all("SELECT platform_fee_collected_minor::int AS fee, platform_fee_refunded_minor::int AS back FROM public.rent_buddy_booking_payments WHERE id=$1", [late.id]);
    assert.deepEqual([books, charge["amount_refunded"], sim.requests.filter((r) => r.path === `/v1/application_fees/${charge["application_fee"]}/refunds`).length, await balance(b)], [[{ fee: 800, back: 800 }], 4400, fee === "with it" ? 0 : 1, -NET]);
  });

  it("the payment in the first one's place went back, the loss was written off, and then that payment has its money again: it takes the same place once more, on the same record, and only what was not written off is paid", async () => {
    const { b, settle } = await paidOutThenLost("place_again");
    await settle();
    await (await disputed(b.payment)).closes("lost", 1);
    const late = await again(b), all = [b.payment, late.id];
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    const record = () => w.all<Json>("SELECT payment_id, replaces_id, decision_id, recorded_at FROM public.rab_payment_replacements WHERE payment_id=ANY($1)", [all]), first = await record();
    assert.deepEqual(first.map((r) => [r["payment_id"], r["replaces_id"]]), [[late.id, b.payment]]);
    const { dispute, closes } = await disputed(late.id);
    await closes("lost", 1);
    assert.deepEqual([await said(late.id), await balance(b)], [[200, "duplicate_returned"], -NET]);
    const disputes = supabaseDisputeFinance(f.bridge.client);
    const off = await writeOffDebt(disputes, { partyId: await party(b), currency: "USD", operatorUserId: fin, reason: WHY, paymentId: b.payment, amountMinor: NET, seenMinor: NET });
    assert.deepEqual([off.httpStatus, await balance(b)], [200, 0], JSON.stringify(off.body));
    await closes("won", 2);
    assert.equal((await settleDispute(deps, disputes, { paymentId: late.id, disputeRef: dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor: 800 })).httpStatus, 200);
    assert.deepEqual([await waits(b), await planning(1, late.id)], [true, [TWICE]], "held until Finance has decided again");
    assert.deepEqual([await said(late.id, b.payment), await waits(b), await standing(b, ...all), await record()], [[200, "duplicate_replacement"], false, ["settled", "undecided"], first]);
    await planning(1, late.id);
    const payout = (await payoutOf(late.id))!;
    assert.deepEqual([(await payoutRow(payout))["amount"], await send(payout)], [800, "requested"], "36.00 were paid for the first payment and given up, so the 8.00 of the fee are left");
    await arrives(payout);
    for (const n of [1, 2, 3]) await planning(n, ...all);
    assert.deepEqual([asked(b), await balance(b)], [2, 0]);
  });

  it("a second capture under another authorization of the same change: it does not take the place of the first, also when that one is lost, and can only go back", async () => {
    const by = f.withChanges, b = await f.paid("two_authorizations", by);
    await w.db.query("UPDATE public.rent_buddy_bookings SET reviewed_total_minor=4000 WHERE id=$1", [b.booking]);
    const change = (await w.one<Json>("SELECT public.rab_material_change_open($1,'buddy',6000,false,600,'synthetic change',$2,$3)", [b.booking, randomUUID(), b.user]))["change"] as string;
    assert.equal((await w.one<Json>("SELECT public.rab_material_change_answer($1,$2,'accept',$3,(SELECT count(*)::int FROM public.rab_material_change_steps WHERE change_id=$3))", [b.booking, w.id.ana, change]))["state"], "accepted");
    assert.deepEqual([(await settleBookingChanges(by, b.booking)).state, (await workOutObligation(by, b.booking)).state], ["settled", "answered"], f.trouble());
    const due = await w.one<Json>("SELECT public.rab_finance_obligation($1)", [b.booking]);
    const agrees = async (total: number) => { const r = await w.one<Json>("SELECT public.rab_authorize_supplement($1,$2,$3,$4,2000,$5,'USD')", [b.booking, w.id.ana, change, due["obligation"], total]); assert.equal(r["refused"], undefined, JSON.stringify(r)); return r["charge"] as string; };
    const attempt = async () => f.attempt(b, { serviceMinor: 2000, columns: { supplementary_charge_id: await agrees(2200) } }, by);
    // The first try is reported as cancelled. She agrees anew, because the tax was another one for a moment, and pays that.
    const early = await attempt();
    await w.db.query("UPDATE public.rent_buddy_booking_payments SET state='canceled' WHERE id=$1", [early.id]);
    await agrees(2300);
    const more = await attempt();
    assert.equal((await w.one<Json>("SELECT public.rab_clear_supplement_capture($1,$2)", [more.id, w.id.ana]))["refused"], undefined);
    await more.pays();
    await early.pays();
    const rows = await w.all<Json>("SELECT capture_class AS class, supplementary_charge_id AS charge FROM public.rent_buddy_booking_payments WHERE id=ANY($1) ORDER BY attempt_no", [[early.id, more.id]]);
    assert.deepEqual([rows.map((r) => r["class"]), rows[0]!["charge"] !== rows[1]!["charge"]], [["duplicate", "supplementary"], true]);
    await (await disputed(more.id)).closes("lost", 1);
    const decides = async (replacesId: string | null) => { const r = await resolveDuplicatePayment(by, finance, { paymentId: early.id, replacesId, operatorUserId: fin, reason: WHY }); return [r.httpStatus, r.body["error"] ?? r.body["outcome"]]; };
    assert.deepEqual([await decides(more.id), await decides(b.payment)], [[409, "replacement_does_not_match"], [409, "not_the_same_terms"]]);
    await f.refunded(b, early.id, 2200, by);
    assert.deepEqual([await decides(null), await waits(b)], [[200, "duplicate_returned"], false]);
    assert.equal(await w.one<number>("SELECT count(*)::int FROM public.rab_payment_replacements WHERE payment_id=ANY($1)", [[early.id, more.id]]), 0);
  });

  // ── money that came back by bank transfer ──────────────────────────────────
  // Finance's draft says what is confirmed. The capture side reads it for whether a payment went back, a replacement holds and a payment may be paid out.

  /** This payment's refund bounced, and Finance entered that Ana has all of it by bank transfer. */
  const bouncedAndEntered = async (b: Earned, id: string) => { await refunded(b, id); const r = await bounced(id); await givenUp(r, 4400); return r; };
  const confirms = async (refund: string, minor: number, over: Json = {}) => { const r = await f.transfer(refund, minor, over); assert.equal(r.httpStatus, 200, JSON.stringify(r.body)); return String(r.body["decisionId"]); };
  /** What the capture side says about a payment: whether it went back, and why it cannot be paid out. */
  const captureSide = async (...ids: string[]) => { const out: unknown[] = []; for (const id of ids) out.push(Object.values((await w.all<Json>("SELECT public.rab_payment_returned($1) AS back, public.rab_payment_payout_refusal($1) AS why", [id]))[0]!)); return out; };
  /** Asked as the server asks, not as the owner of the database. */
  const counted = async (b: Earned) => { const r = await f.bridge.client.rpc("rab_counted_payment", { p_booking: b.booking }); assert.equal(r.error, null, JSON.stringify(r.error)); return r.data as unknown as string; };
  const UNRESOLVED = "duplicate_capture_unresolved", REPLACED = "payment_replaced";
  const writtenOff = async (b: Earned, minor: number, payment: string) => { const r = await writeOffDebt(supabaseDisputeFinance(f.bridge.client), { partyId: await party(b), currency: "USD", paymentId: payment, amountMinor: minor, seenMinor: -(await balance(b)), operatorUserId: fin, reason: WHY }); assert.equal(r.httpStatus, 200, JSON.stringify(r.body)); };

  it("the first payment came back by bank transfer: both sides count it from its confirmation on, in full only, and no longer once it is taken back", async () => {
    const b = await earned("both_sides"), late = await again(b), refund = await bouncedAndEntered(b, b.payment);
    assert.deepEqual([await captureSide(b.payment, late.id), await said(late.id, b.payment), await counted(b)], [[[false, null], [false, UNRESOLVED]], [409, "transfer_not_confirmed"], b.payment], "entered only");
    await confirms(refund, 2000);
    assert.deepEqual([(await captureSide(b.payment))[0], (await said(late.id, b.payment))[0], await counted(b)], [[false, null], 409, b.payment], "20.00 of 44.00");
    const rest = await confirms(refund, 2400);
    assert.deepEqual([(await captureSide(b.payment, late.id)), await counted(b), await waits(b)], [[[true, null], [false, UNRESOLVED]], b.payment, true], "back, and not decided");
    assert.deepEqual([await said(late.id, b.payment), await captureSide(b.payment, late.id), await counted(b), await waits(b), await planning(2, b.payment, late.id)],
      [[200, "duplicate_replacement"], [[true, REPLACED], [false, null]], late.id, false, ["not_settled", null]]);
    const payout = (await payoutOf(late.id))!;
    assert.equal((await f.transferBack(rest)).httpStatus, 200);
    assert.deepEqual([await captureSide(b.payment, late.id), await waits(b), await send(payout), asked(b)], [[[false, REPLACED], [false, UNRESOLVED]], true, TWICE, 0], "taken back: nobody is paid");
    await confirms(refund, 2400);
    assert.deepEqual([await said(late.id, b.payment), await captureSide(b.payment, late.id), await waits(b), await planning(1, late.id)], [[200, "duplicate_replacement"], [[true, REPLACED], [false, null]], false, [null]]);
    const again_ = (await payoutOf(late.id))!;
    assert.deepEqual([await send(again_), (await payoutRow(again_))["amount"]], ["requested", NET]);
    await arrives(again_);
    // Portava paid Ana. The 44.00 of the bounced refund are still on the Buddy's account in the books, and nothing of them can be paid out.
    assert.deepEqual([asked(b), await balance(b), await f.payable(b), await w.one("SELECT count(*)::int FROM public.rab_payment_replacements WHERE payment_id=$1", [late.id])], [1, 0, 4400, 1]);
  });

  it("two of three payments came back by bank transfer: the third one pays for the booking, and a transfer taken back anywhere before it stops that", async () => {
    const b = await earned("three_by_transfer"), one = await bouncedAndEntered(b, b.payment);
    const first = await confirms(one, 4400), second = await again(b);
    assert.deepEqual(await said(second.id, b.payment), [200, "duplicate_replacement"]);
    const two = await bouncedAndEntered(b, second.id), third = await again(b);
    assert.deepEqual(await said(third.id, second.id), [409, "transfer_not_confirmed"]);
    await confirms(two, 4400);
    const all = [b.payment, second.id, third.id], held = [[true, REPLACED], [true, REPLACED], [false, null]];
    assert.deepEqual([await said(third.id, second.id), await captureSide(...all), await counted(b), await waits(b)], [[200, "duplicate_replacement"], held, third.id, false]);
    assert.equal((await f.transferBack(first)).httpStatus, 200);
    assert.deepEqual([(await captureSide(third.id))[0], await waits(b), await planning(2, third.id)], [[false, UNRESOLVED], true, [TWICE]]);
    await confirms(one, 4400);
    await said(second.id, b.payment);
    assert.deepEqual([await captureSide(...all), await waits(b), await planning(2, ...all)], [held, false, ["not_settled", "not_settled", null]]);
    const payout = (await payoutOf(third.id))!;
    assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"]], ["requested", NET]);
    await arrives(payout);
    assert.deepEqual([asked(b), await balance(b), await f.payable(b)], [1, 0, 8800], "44.00 for each bounced refund, as above");
  });

  it("two approvals at once, and one while the transfer is taken back: one record, and nobody is paid for money that did not come back", async () => {
    const b = await earned("at_once"), late = await again(b), refund = await bouncedAndEntered(b, b.payment);
    await confirms(refund, 4400);
    assert.deepEqual(await Promise.all([said(late.id, b.payment), said(late.id, b.payment)]), [[200, "duplicate_replacement"], [200, "duplicate_replacement"]]);
    assert.equal(await w.one("SELECT count(*)::int FROM public.rab_payment_replacements WHERE payment_id=$1", [late.id]), 1);
    for (const n of [1, 2, 3, 4]) {
      const o = await earned(`race_${n}`), other = await again(o), sent = await confirms(await bouncedAndEntered(o, o.payment), 4400);
      const [decision, back] = await Promise.all([decide(other.id, o.payment), n % 2 ? f.transferBack(sent) : new Promise((r) => setTimeout(r, 15)).then(() => f.transferBack(sent))]);
      assert.ok([200, 409].includes(decision.httpStatus), JSON.stringify(decision.body)); assert.equal((back as Json)["httpStatus"], 200);
      assert.deepEqual([(await captureSide(other.id))[0], await waits(o), await planning(1, other.id), await payoutOf(other.id)], [[false, UNRESOLVED], true, [TWICE], null], `${n}: ${decision.httpStatus}`);
    }
  });

  it("the Buddy was paid, the payment was lost and that loss written off: a second payment ends the write-off once, and it does not come back when that payment goes back by transfer", async () => {
    const { b, settle } = await paidOutThenLost("write_off_transfer");
    await settle();
    await (await disputed(b.payment)).closes("lost", 1);
    assert.equal(await balance(b), -NET);
    await writtenOff(b, NET, b.payment);
    assert.equal(await balance(b), 0);
    const late = await again(b);
    assert.deepEqual([await said(late.id, b.payment), await captureSide(b.payment, late.id), await counted(b)], [[200, "duplicate_replacement"], [[true, REPLACED], [false, null]], late.id]);
    // The second payment pays for the payout that the Buddy has already. Nothing is written off any more, and nothing is paid twice.
    const undone = async () => w.one<number>("SELECT (public.rab_buddy_debt($1,'USD')->>'writtenOffMinor')::int", [await party(b)]);
    assert.deepEqual([await undone(), await balance(b)], [0, -NET]);
    await planning(1, late.id);
    for (const n of [2, 3]) await planning(n, b.payment, late.id);
    assert.deepEqual([asked(b), await undone()], [1, 0], "one payout for one booking");
    const history = () => w.all<Json>("SELECT kind, amount_minor::int AS minor FROM public.rab_finance_decisions WHERE payment_id=ANY($1) ORDER BY recorded_at, id", [[b.payment, late.id]]);
    const ended = [["debt_written_off", NET], ["duplicate_replacement", 0], ["write_off_taken_back", -NET]], kinds = async () => (await history()).map((d) => [d["kind"], d["minor"]]);
    assert.deepEqual(await kinds(), ended, "the write-off stays on record, and what ended it is a record of its own");
    const refund = await bouncedAndEntered(b, late.id);
    assert.deepEqual([await captureSide(late.id), await balance(b)], [[[false, null]], -NET], "entered only");
    await confirms(refund, 4400);
    // Ana has both payments back and the Buddy has kept the first payout: they owe it, and nobody gave that up again.
    assert.deepEqual([await captureSide(b.payment, late.id), await balance(b), await undone(), asked(b), await kinds()],
      [[[true, REPLACED], [true, null]], -NET, 0, 1, [...ended, ["refund_not_repeated", 0], ["transfer_confirmed", 0]]]);
  });

  // ── a refund that Stripe made after Finance had closed it as paid by transfer ──

  /** Stripe reports the bounced refund as made. Its report has to be from a later second than the one before. */
  const madeAfterAll = async (refund: string) => { await new Promise((r) => setTimeout(r, 1001 - (Date.now() % 1000))); sim.control.settleRefund(await w.one<string>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE id=$1", [refund]), "succeeded"); await deliver(); };
  /** What Finance's report says about this refund. */
  const findings = async (refund: string) => (await w.all<Json>("SELECT finding, minor::int AS minor FROM public.rab_loss_findings() WHERE record=$1", [refund])).map((x) => [x["finding"], x["minor"]]);
  /** What came back of this payment: by Stripe, and by a transfer that counts. */
  const cameBack = async (id: string) => [await w.one("SELECT amount_refunded_minor::int FROM public.rent_buddy_booking_payments WHERE id=$1", [id]), await w.one("SELECT public.rab_confirmed_outside($1)::int", [id])];

  for (const first of ["decided", "made"] as const) it(`the first payment came back by a confirmed transfer, and then Stripe made its refund as well, ${first === "decided" ? "after" : "before"} Finance let the second one take its place: it counts once on both sides, Finance is told, and the Buddy is paid once`, async () => {
    const b = await earned(`late_refund_${first}`), late = await again(b), refund = await bouncedAndEntered(b, b.payment);
    await confirms(refund, 4400);
    assert.deepEqual([await cameBack(b.payment), await findings(refund)], [[0, 4400], []]);
    if (first === "decided") assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    await madeAfterAll(refund);
    assert.deepEqual([await cameBack(b.payment), await findings(refund)], [[4400, 0], [["closed_refund_made", 4400]]], "the refund counts, and no transfer beside it");
    if (first === "made") assert.deepEqual([await captureSide(b.payment, late.id), await said(late.id, b.payment)], [[[true, null], [false, UNRESOLVED]], [200, "duplicate_replacement"]]);
    const held = [[true, REPLACED], [false, null]];
    assert.deepEqual([await captureSide(b.payment, late.id), await counted(b), await waits(b), await standing(b, b.payment, late.id)], [held, late.id, false, ["settled", "undecided"]]);
    const settled = await f.settledMade(refund, 4400);
    assert.equal(settled.httpStatus, 200, JSON.stringify(settled.body));
    assert.deepEqual([await cameBack(b.payment), await findings(refund), await captureSide(b.payment, late.id), await waits(b), await balance(b)], [[4400, 0], [], held, false, 0], "Finance has seen both, and nothing else moves");
    assert.deepEqual([await planning(2, late.id), await payoutOf(b.payment)], [[null], null], "only the second one is planned");
    const payout = (await payoutOf(late.id))!;
    assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"]], ["requested", NET], f.trouble());
    await arrives(payout);
    for (const n of [1, 2, 3]) await planning(n, b.payment, late.id);
    assert.deepEqual([asked(b), await balance(b), await f.payable(b), await payoutOf(b.payment)], [1, 0, 0, null]);
  });

  /** A price lowered by 11.00 whose refund bounced, and Finance entered that Ana has the 11.00 by bank transfer. */
  async function lowered(name: string) {
    const by = f.withChanges, b = await f.paid(name, by);
    await w.db.query("UPDATE public.rent_buddy_bookings SET reviewed_total_minor=4000 WHERE id=$1", [b.booking]);
    const change = (await w.one<Json>("SELECT public.rab_material_change_open($1,'buddy',3000,false,600,'synthetic change',$2,$3)", [b.booking, randomUUID(), b.user]))["change"];
    assert.ok(change);
    /** What the booking side shows once Finance has worked it out again: its word, what is still to go back, and what keeps the booking from starting. */
    const shown = async () => { await settleBookingChanges(by, b.booking); await f.deliver(by); await settleBookingChanges(by, b.booking); await workOutObligation(by, b.booking);
      return [...Object.values((await w.all<Json>("SELECT payment_status, finance_refund_minor::int FROM public.rab_material_change_payment_state WHERE booking_id=$1", [b.booking]))[0]!), await w.one("SELECT public.rab_material_change_start_block($1)", [b.booking])]; };
    assert.deepEqual((await shown()).slice(0, 2), ["settled", 0]);
    const open = await shown(), refund = await bounced(b.payment);
    await givenUp(refund, 1100, 1100);
    return { b, shown, open, refund };
  }

  it("the price was lowered and the 11.00 came back by a confirmed transfer, and then Stripe made that refund as well: the booking stays settled and can be finished", async () => {
    const { b, shown, open, refund } = await lowered("late_refund_price");
    assert.deepEqual((await shown()).slice(0, 2), ["refund_due", 1100], "entered only");
    await confirms(refund, 1100);
    assert.deepEqual([await shown(), await cameBack(b.payment)], [open, [0, 1100]]);
    await madeAfterAll(refund);
    assert.deepEqual([await shown(), await cameBack(b.payment), await findings(refund)], [open, [1100, 0], [["closed_refund_made", 1100]]], "11.00 once");
    assert.equal((await f.settledMade(refund, 1100)).httpStatus, 200);
    assert.deepEqual([await shown(), await cameBack(b.payment), await findings(refund)], [open, [1100, 0], []]);
    assert.equal(open[2], null, "nothing keeps it from starting");
    for (const status of ["in_progress", "completed"]) assert.equal(await raised(w.db.query("UPDATE public.rent_buddy_bookings SET status=$2 WHERE id=$1", [b.booking, status])), "allowed", status);
    assert.equal(await w.one("SELECT count(*)::int FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 AND state='succeeded'", [b.payment]), 1, "and Stripe is asked for nothing more");
  });

  // ── the traveller has it twice: by that refund and by the transfer ─────────

  const sentRefunds = () => sim.requests.filter((r) => r.method === "POST" && r.path === "/v1/refunds").length;
  /** Finance asks for a refund of this much, anew or as another attempt at the one that failed. */
  const supports = (b: Earned, payment: string, amountMinor: number, key: string, by = deps) => requestBookingRefund(by, { bookingId: b.booking, paymentId: payment, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor, requestKey: key });
  const askAgain = async (b: Earned, payment: string, refund: string, by = deps) => {
    const p = await by.store.listPaymentsForBooking(b.booking), rows = await by.store.listRefundsForPayment(payment); assert.ok(p.ok && rows.ok);
    return repeatRefund(by, p.value.find((x) => x.id === payment)!, rows.value.find((x) => x.id === refund)!);
  };
  /** The bank turns the refund down again, after Stripe had reported it as made. */
  const failsAgain = async (refund: string) => { sim.control.settleRefund(await w.one<string>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE id=$1", [refund]), "failed"); await deliver(); };
  /** The refund that failed is not sent once more, and a new one can only be for what the traveller does not have. */
  const nothingLeaves = async (b: Earned, refund: string, minor: number, by = deps) => {
    const before = sentRefunds(), same = await askAgain(b, b.payment, refund, by), left = 4400 - minor, anew = await supports(b, b.payment, left + 1, "more-than-is-left", by);
    assert.deepEqual([same.httpStatus, same.body["error"], same.body["hadMinor"], anew.httpStatus, anew.body["error"], anew.body["leftMinor"], sentRefunds() - before], [409, "refund_had_twice", minor, 409, "amount_exceeds_refundable", left, 0], JSON.stringify([same.body, anew.body]));
    assert.deepEqual(await findings(refund), [["failed_refund_had_twice", minor]]);
  };

  it("Ana has the first payment twice, by the refund and by the transfer, and then the bank turns that refund down again: nothing is sent, and the second payment waits until Finance has closed it with the transfer", async () => {
    const b = await earned("twice_then_fails"), late = await again(b), refund = await bouncedAndEntered(b, b.payment);
    await confirms(refund, 4400);
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    await madeAfterAll(refund);
    const settled = String((await f.settledMade(refund, 4400)).body["decisionId"]);
    const held = [[true, REPLACED], [false, null]], open = [[false, REPLACED], [false, UNRESOLVED]];
    assert.deepEqual([await captureSide(b.payment, late.id), await waits(b)], [held, false]);
    await failsAgain(refund);
    await nothingLeaves(b, refund, 4400);
    assert.deepEqual([await captureSide(b.payment, late.id), await waits(b), await planning(1, late.id), await payoutOf(late.id)], [open, true, [TWICE], null], "nobody is paid meanwhile");
    await givenUp(refund, 4400, 4400, settled);
    assert.deepEqual([await captureSide(b.payment, late.id), await waits(b)], [open, true], "entered only");
    await confirms(refund, 4400);
    assert.deepEqual([await said(late.id, b.payment), await captureSide(b.payment, late.id), await counted(b), await waits(b)], [[200, "duplicate_replacement"], held, late.id, false]);
    await planning(1, late.id);
    const payout = (await payoutOf(late.id))!;
    assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"]], ["requested", NET], f.trouble());
    await arrives(payout);
    for (const n of [2, 3]) await planning(n, b.payment, late.id);
    assert.deepEqual([asked(b), await balance(b), await payoutOf(b.payment)], [1, 0, null]);
  });

  it("the price was lowered, Ana has the 11.00 twice, and then the bank turns that refund down again: nothing is sent, and the booking shows the 11.00 as due until Finance has closed it with the transfer", async () => {
    const by = f.withChanges, { b, shown, open, refund } = await lowered("twice_fails_price");
    await confirms(refund, 1100);
    await madeAfterAll(refund);
    const settled = String((await f.settledMade(refund, 1100)).body["decisionId"]);
    assert.deepEqual(await shown(), open);
    await failsAgain(refund);
    await nothingLeaves(b, refund, 1100, by);
    const before = sentRefunds();
    assert.deepEqual([await shown(), sentRefunds() - before], [["refund_due", 1100, null], 0], "due, not sent by itself, and no reason to keep the booking from starting");
    await nothingLeaves(b, refund, 1100, by);
    await givenUp(refund, 1100, 1100, settled);
    await confirms(refund, 1100);
    assert.deepEqual([await shown(), await cameBack(b.payment), await findings(refund), sentRefunds() - before], [open, [0, 1100], [], 0]);
  });

  it("Ana has 11.00 of the first payment twice, and the other 22.00 are sent: all of it is back, and both sides let the second payment take its place. When Ana returns the 11.00, both hold it", async () => {
    const b = await earned("twice_in_part"), late = await again(b);
    await refunded(b, b.payment, 1100);
    const refund = await bounced(b.payment);
    await givenUp(refund, 1100, 1100);
    await confirms(refund, 1100);
    await madeAfterAll(refund);
    const settled = String((await f.settledMade(refund, 1100)).body["decisionId"]);
    assert.deepEqual([await captureSide(b.payment, late.id), (await said(late.id, b.payment))[0]], [[[false, null], [false, UNRESOLVED]], 409], "22.00 are missing");
    const before = sentRefunds(), much = await supports(b, b.payment, 3300, "too-much");
    assert.deepEqual([much.httpStatus, much.body["leftMinor"], (await supports(b, b.payment, 2200, "the-rest")).httpStatus], [409, 2200, 202]);
    await deliver();
    assert.deepEqual([sentRefunds() - before, await cameBack(b.payment)], [1, [3300, 0]]);
    assert.deepEqual([await said(late.id, b.payment), await captureSide(b.payment, late.id), await waits(b), await counted(b), await standing(b, b.payment, late.id)],
      [[200, "duplicate_replacement"], [[true, REPLACED], [false, null]], false, late.id, ["settled", "undecided"]]);
    // Ana returned the 11.00: 33.00 of 44.00 are back, so nothing is paid out before the rest was sent.
    assert.equal((await f.settledMade(refund, 0, { closedBy: settled })).httpStatus, 200);
    assert.deepEqual([await captureSide(b.payment, late.id), await waits(b), await planning(1, late.id)], [[[false, REPLACED], [false, UNRESOLVED]], true, [TWICE]]);
    assert.equal((await supports(b, b.payment, 1100, "returned-by-ana")).httpStatus, 202);
    await deliver();
    const once = await said(late.id, b.payment);
    assert.deepEqual([once, await captureSide(b.payment, late.id), await waits(b)], [[200, "duplicate_replacement"], [[true, REPLACED], [false, null]], false]);
    await planning(1, late.id);
    const payout = (await payoutOf(late.id))!;
    assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"]], ["requested", NET], f.trouble());
    await arrives(payout);
    for (const n of [2, 3]) await planning(n, b.payment, late.id);
    assert.deepEqual([asked(b), await balance(b), await payoutOf(b.payment)], [1, 0, null]);
  });

  // ── the first payment is all back, and so is everything that had taken its place ──

  /** Ana has 11.00 of this payment twice, and the other 22.00 were sent. The Buddy keeps their 9.00 of the 11.00 (Finance's named limit). */
  const backWithTwice = async (b: Earned, id: string) => {
    await refunded(b, id, 1100);
    const refund = await bounced(id);
    await givenUp(refund, 1100, 1100);
    await confirms(refund, 1100);
    await madeAfterAll(refund);
    const settled = String((await f.settledMade(refund, 1100)).body["decisionId"]);
    assert.equal((await supports(b, id, 2200, "the-rest")).httpStatus, 202);
    await deliver();
    return { refund, settled };
  };
  const refusal = async (id: string) => ((await captureSide(id))[0] as unknown[])[1];

  it("the first payment is all back with 11.00 twice, and the second one goes back too: the 9.00 are the Buddy's as for a single payment, and nothing leaves when that return ends first", async () => {
    const b = await earned("both_back"), late = await again(b);
    await backWithTwice(b, b.payment);
    assert.deepEqual([await said(late.id, b.payment), await refusal(b.payment)], [[200, "duplicate_replacement"], REPLACED]);
    await refunded(b, late.id);
    assert.deepEqual([await refusal(b.payment), await captureSide(late.id)], [REPLACED, [[true, null]]], "back, and Finance has not decided it");
    assert.deepEqual([await said(late.id), await captureSide(b.payment, late.id), await waits(b)], [[200, "duplicate_returned"], [[true, null], [true, UNRESOLVED]], false]);
    assert.deepEqual(await planning(1, b.payment), [null]);
    const early = (await payoutOf(b.payment))!;
    assert.equal((await payoutRow(early))["amount"], 900);
    // The second payment's refund fails after the plan: the booking has that money again.
    const refund = await bounced(late.id);
    assert.deepEqual([await refusal(b.payment), await send(early) === "requested", asked(b)], [REPLACED, false, 0]);
    await givenUp(refund, 4400);
    assert.equal(await refusal(b.payment), REPLACED, "entered only");
    const transfer = await confirms(refund, 4400);
    assert.deepEqual([await said(late.id), await refusal(b.payment)], [[200, "duplicate_returned"], null]);
    await planning(2, b.payment);
    const second = (await payoutOf(b.payment))!;
    assert.equal((await f.transferBack(transfer)).httpStatus, 200);
    assert.deepEqual([await refusal(b.payment), await send(second) === "requested", asked(b)], [REPLACED, false, 0], "the transfer was taken back");
    await confirms(refund, 4400);
    await said(late.id);
    await planning(2, b.payment);
    const payout = (await payoutOf(b.payment))!;
    assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"]], ["requested", 900], f.trouble());
    await arrives(payout);
    for (const n of [1, 2]) await planning(n, b.payment, late.id);
    assert.deepEqual([asked(b), await balance(b), await payoutOf(late.id)], [1, 0, null]);
    // The 9.00 have left, and only then that transfer comes back: the second payment has its money again and pays for the booking.
    const [last] = await w.all<Json>("SELECT id FROM public.rab_transfers($1) WHERE stands", [late.id]);
    assert.equal((await f.transferBack(last!["id"])).httpStatus, 200);
    assert.deepEqual([await refusal(b.payment), await waits(b), (await planning(1, late.id))[0], await payoutOf(late.id)], [REPLACED, true, "not_settled", null]);
    const opened = await f.reopened(refund);
    assert.equal(opened.httpStatus, 200);
    await givenUp(refund, 0, 4400, opened.body["decisionId"]);
    assert.deepEqual([await said(late.id, b.payment), await captureSide(b.payment, late.id), await waits(b)], [[200, "duplicate_replacement"], [[true, REPLACED], [false, null]], false], "it pays for the booking once more, and the first one is refused again");
    // The 9.00 that have left count for it: the Buddy gets the rest of the 36.00, and Portava's 8.00 that went back with the refund
    // that failed, which stay with the Buddy after every failed refund that Finance gives up.
    await planning(1, late.id);
    const rest = (await payoutOf(late.id))!;
    assert.deepEqual([await send(rest), (await payoutRow(rest))["amount"]], ["requested", NET - 900 + 800], f.trouble());
    await arrives(rest);
    for (const n of [1, 2]) await planning(n, b.payment, late.id);
    assert.deepEqual([asked(b), await balance(b)], [2, 0]);
  });

  for (const how of ["refunds", "a transfer", "a lost dispute"] as const) it(`the first payment went back by ${how}, and the second one too: nothing is planned for either`, async () => {
    const b = await earned(`both_back_${how}`), late = await again(b);
    if (how === "refunds") await refunded(b, b.payment);
    else if (how === "a transfer") await confirms(await bouncedAndEntered(b, b.payment), 4400);
    else await (await disputed(b.payment)).closes("lost", 1);
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    await refunded(b, late.id);
    assert.deepEqual([await said(late.id), await refusal(b.payment)], [[200, "duplicate_returned"], how === "a lost dispute" ? REPLACED : null]);
    for (const n of [1, 2, 3]) await planning(n, b.payment, late.id);
    assert.deepEqual([await payoutOf(b.payment), await payoutOf(late.id), asked(b), await balance(b)], [null, null, 0, 0]);
    if (how !== "refunds") return;
    await disputed(b.payment);
    assert.equal(await refusal(b.payment), REPLACED, "a dispute of the first one is open");
  });

  it("three payments, and all of them are back: the first one is refused until Finance has decided so for both that had taken its place", async () => {
    const b = await earned("three_back"), second = await again(b);
    await backWithTwice(b, b.payment);
    assert.deepEqual(await said(second.id, b.payment), [200, "duplicate_replacement"]);
    await refunded(b, second.id);
    const third = await again(b);
    assert.deepEqual([await said(third.id, second.id), await refusal(b.payment)], [[200, "duplicate_replacement"], REPLACED]);
    await refunded(b, third.id);
    assert.deepEqual([await said(third.id), await refusal(b.payment)], [[200, "duplicate_returned"], REPLACED], "the second one is not decided");
    assert.deepEqual([await said(second.id), await refusal(b.payment)], [[200, "duplicate_returned"], null]);
    await planning(1, b.payment);
    const payout = (await payoutOf(b.payment))!;
    // The dispute of a payment that is back already: it is open, so nothing leaves.
    await disputed(third.id);
    assert.deepEqual([await refusal(b.payment), await send(payout) === "requested", asked(b)], [REPLACED, false, 0]);
  });

  // ── a new request for the same amount, the same bank reference, and a dispute on a payment that is back ──

  it("the price was lowered, Ana has the 11.00 twice, and the bank turns that refund down again: a new request for exactly these 11.00 is refused, and nothing is sent", async () => {
    const by = f.withChanges, { b, shown, refund } = await lowered("same_amount");
    await confirms(refund, 1100);
    await madeAfterAll(refund);
    assert.equal((await f.settledMade(refund, 1100)).httpStatus, 200);
    await failsAgain(refund);
    const before = sentRefunds(), anew = await supports(b, b.payment, 1100, "the-same-amount", by);
    await deliver();
    assert.deepEqual([anew.httpStatus, anew.body["error"], anew.body["hadMinor"], anew.body["refundIds"], sentRefunds() - before], [409, "already_has_money", 1100, [refund], 0], JSON.stringify(anew.body));
    assert.deepEqual([await shown(), await findings(refund)], [["refund_due", 1100, null], [["failed_refund_had_twice", 1100]]]);
  });

  for (const has of [1100, 800]) it(`support's list follows a refund of 11.00 that bounced: ${has / 100}.00 of it are confirmed by two transfers, may be there twice, are there twice, and are there by the transfers alone. Then the list names the figure that a further refund has to state`, async () => {
    const b = await earned(`list_follows_${has}`);
    /** What went back, what was repaid outside, what of that is confirmed and what may be there twice, what a refund has to state, and what is left. Then the refunds that failed. */
    const list = async () => {
      const r = await listRefundChoices(deps, b.booking), [p, ...more] = r.body["payments"] as Json[];
      assert.deepEqual([r.httpStatus, more], [200, []], JSON.stringify(r.body));
      return [["refundedMinor", "paidOutsideMinor", "confirmedOutsideMinor", "perhapsTwiceMinor", "alreadyHasMinor", "remainingMinor"].map((k) => p![k]), (p!["failedRefunds"] as Json[]).map((x) => [x["refundId"], x["amountMinor"], x["alreadyHasMinor"]])];
    };
    await refunded(b, b.payment, 1100);
    assert.deepEqual(await list(), [[1100, 0, 0, 0, 0, 3300], []]);
    const refund = await bounced(b.payment);
    assert.deepEqual(await list(), [[0, 0, 0, 0, 0, 4400], [[refund, 1100, 0]]]);
    await givenUp(refund, 1100, 1100);
    assert.deepEqual(await list(), [[0, 1100, 0, 0, 0, 3300], []], "entered only");
    await confirms(refund, 300);
    assert.deepEqual(await list(), [[0, 1100, 300, 0, 0, 3300], []]);
    await confirms(refund, has - 300);
    assert.deepEqual(await list(), [[0, 1100, has, 0, 0, 3300], []]);
    await madeAfterAll(refund);
    assert.deepEqual(await list(), [[1100, 1100, 0, 1100, 0, 2200], []], "Finance has not looked yet");
    assert.equal((await f.settledMade(refund, has)).httpStatus, 200);
    assert.deepEqual(await list(), [[1100, has, has, 0, 0, 3300 - has], []]);
    await failsAgain(refund);
    assert.deepEqual(await list(), [[0, has, has, 0, has, 4400 - has], [[refund, 1100, has]]]);
    const before = sentRefunds(), ask = (alreadyHasMinor?: number) => requestBookingRefund(deps, { bookingId: b.booking, paymentId: b.payment, seenRemainingMinor: 4400 - has, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor: 500, alreadyHasMinor, requestKey: "five-more", byPerson: { seenFailedRefundIds: [refund] } });
    for (const said_ of [undefined, 0, has - 1]) { const r = await ask(said_); assert.deepEqual([r.httpStatus, r.body["error"], r.body["hadMinor"], sentRefunds() - before], [409, "already_has_money", has, 0], JSON.stringify(r.body)); }
    const named = ((await list())[0] as number[])[4]!, yes = await ask(named);
    assert.deepEqual([yes.httpStatus, sentRefunds() - before], [202, 1], JSON.stringify(yes.body));
    await deliver();
    assert.deepEqual(await list(), [[500, has, has, 0, has, 3900 - has], [[refund, 1100, has]]]);
  });

  for (const minor of [4400, 1100] as const) it(`Ana has ${minor / 100}.00 twice, and the bank turns that refund down again: the transfer she has is confirmed again by its own reference, and only with the decision that settled it`, async () => {
    const low = minor === 1100 ? await lowered("same_reference") : null, b = low?.b ?? await earned("same_reference_all"), late = low ? null : await again(b);
    const refund = low?.refund ?? await bouncedAndEntered(b, b.payment), same = { reference: `TR-${minor}` }, first = await f.transfer(refund, minor, same);
    assert.equal(first.httpStatus, 200);
    if (late) assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    await madeAfterAll(refund);
    const settled = String((await f.settledMade(refund, minor)).body["decisionId"]);
    await failsAgain(refund);
    await givenUp(refund, minor, minor, settled);
    const without = await f.transfer(refund, minor, same), other = await f.transfer(refund, minor, { ...same, afterDecisionId: first.body["decisionId"] });
    assert.deepEqual([without.httpStatus, without.body["error"], Object.values(without.body).includes(settled), other.httpStatus], [409, "taken_back_since", true, 409], JSON.stringify([without.body, other.body]));
    assert.deepEqual(await cameBack(b.payment), [0, 0]);
    assert.equal((await f.transfer(refund, minor, { ...same, afterDecisionId: settled })).httpStatus, 200);
    assert.deepEqual([await cameBack(b.payment), await findings(refund)], [[0, minor], []]);
    if (low) return assert.deepEqual(await low.shown(), low.open);
    assert.deepEqual([await said(late!.id, b.payment), await captureSide(b.payment, late!.id), await waits(b)], [[200, "duplicate_replacement"], [[true, REPLACED], [false, null]], false]);
    await planning(1, late!.id);
    const payout = (await payoutOf(late!.id))!;
    assert.deepEqual([await send(payout), (await payoutRow(payout))["amount"], asked(b)], ["requested", NET, 1], f.trouble());
  });

  for (const minor of [100, 1100, 4400]) it(`both payments are back, 9.00 of the first are planned, and then a dispute of ${minor / 100}.00 opens on it: it is refused again, the second one still counts, and nothing leaves`, async () => {
    const b = await earned(`back_then_disputed_${minor}`), late = await again(b);
    await backWithTwice(b, b.payment);
    await said(late.id, b.payment);
    await refunded(b, late.id);
    assert.deepEqual([await said(late.id), await planning(1, b.payment), await refusal(b.payment), await counted(b)], [[200, "duplicate_returned"], [null], null, late.id]);
    const payout = (await payoutOf(b.payment))!, { closes } = await f.disputed(b.payment, minor);
    assert.deepEqual([await refusal(b.payment), await counted(b)], [REPLACED, late.id]);
    assert.equal(await raised(w.db.query("UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded', updated_at=now() WHERE id=$1", [payout])), minor < 900 ? "duplicate_capture_reconciliation_required" : "payout balance changed", "where 8.00 of the 9.00 would be left, the refusal is what stops it");
    assert.deepEqual([await send(payout) === "requested", asked(b)], [false, 0]);
    await closes("won", 1);
    assert.equal(await refusal(b.payment), null);
  });

  it("both payments are back, 9.00 of the first are planned, and then the bank turns its refund of 22.00 down: it is refused again, the second one still counts, and that ends when Finance has closed the refund", async () => {
    const b = await earned("back_then_bounced"), late = await again(b);
    await backWithTwice(b, b.payment);
    await said(late.id, b.payment);
    await refunded(b, late.id);
    assert.deepEqual([await said(late.id), await planning(1, b.payment), await refusal(b.payment), await counted(b)], [[200, "duplicate_returned"], [null], null, late.id]);
    const payout = (await payoutOf(b.payment))!, leaves = () => raised(w.db.query("UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded', updated_at=now() WHERE id=$1", [payout]));
    const held = async (when: string) => assert.deepEqual([await refusal(b.payment), await counted(b), await leaves()], [REPLACED, late.id, "duplicate_capture_reconciliation_required"], when);
    // Stripe's message says that there is a dispute, and its details are not here yet.
    const state = (to: string) => w.db.query(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.rent_buddy_booking_payments SET state='${to}' WHERE id='${b.payment}'; COMMIT`);
    const was = await w.one<string>("SELECT state FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]);
    await state("disputed");
    await held("a dispute without details");
    await state(was);
    assert.deepEqual([await refusal(b.payment), await counted(b)], [null, late.id]);
    const refund = await bounced(b.payment);
    assert.equal(await w.one<number>("SELECT amount_minor::int FROM public.rent_buddy_payment_refunds WHERE id=$1", [refund]), 2200);
    await held("turned down");
    assert.deepEqual([await send(payout) === "requested", asked(b)], [false, 0]);
    await givenUp(refund, 0, 2200);
    assert.deepEqual([await refusal(b.payment), await counted(b)], [null, b.payment], "closed, and nothing was paid outside: that money is with us, and the first payment pays for the booking again");
    // Ana is owed it all the same, and it is asked for as a new refund.
    assert.equal((await supports(b, b.payment, 2200, "the-rest-anew")).httpStatus, 202);
    assert.deepEqual([await refusal(b.payment), await counted(b)], [REPLACED, late.id], "on its way");
    await deliver();
    assert.deepEqual([await captureSide(b.payment, late.id), await counted(b)], [[[true, null], [true, UNRESOLVED]], late.id], "it is back again");
    await planning(1, b.payment);
    const next = (await payoutOf(b.payment))!;
    assert.deepEqual([await send(next), (await payoutRow(next))["amount"], asked(b)], ["requested", 900, 1], f.trouble());
    await arrives(next);
    await planning(1, b.payment, late.id);
    assert.deepEqual([asked(b), await balance(b)], [1, 0]);
  });

  it("both payments went back by one refund each, and the bank turns the first one's down: it is refused and the second one counts, also while the same refund is asked for once more, until it is made", async () => {
    const b = await earned("back_then_repeated"), late = await again(b);
    await refunded(b, b.payment);
    await said(late.id, b.payment);
    await refunded(b, late.id);
    assert.deepEqual([await said(late.id), await refusal(b.payment), await counted(b)], [[200, "duplicate_returned"], null, late.id]);
    const refund = await bounced(b.payment), before = sentRefunds(), nothing = async (when: string, why: string | null) => assert.deepEqual([await refusal(b.payment), await counted(b), await planning(1, b.payment, late.id), await payoutOf(b.payment), asked(b)].filter((_, i) => i !== 2), [why, late.id, null, 0], when);
    await nothing("turned down", REPLACED);
    assert.deepEqual([(await askAgain(b, b.payment, refund)).httpStatus, sentRefunds() - before], [202, 1]);
    await nothing("on its way once more", REPLACED);
    await deliver();
    await nothing("made", null);
    assert.equal(await balance(b), 0);
  });
});
