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
});
