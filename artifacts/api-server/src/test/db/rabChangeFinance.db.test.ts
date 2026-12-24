/**
 * rabChangeFinance.db.test.ts: the agreed changes of a paid booking, from the traveller's answer to the refund, the further
 * charge and the payout (fixtures/rabChangeFinanceProposal.sql, changeStore.ts, changeObligation.ts, changeRefunds.ts).
 *
 *   Ana pays a Buddy USD 44.00 = 40.00 service + 4.00 tax. Commission is 4.00, so 36.00 is the Buddy's.
 *
 * None of it has a migration number. Six proposals are loaded into a database of this suite's own, in the order they are to be
 * installed. Four of them belong to other work and are not part of this branch: the agreed prices
 * (bookingMaterialChangeProposal, …FinanceLinkProposal) and the capture rules (bookingCaptureOutcomeProposal,
 * bookingSupplementaryCaptureProposal). Without them this suite skips, and says so. Nothing here stands in for them: a change
 * is opened and answered by their functions, and a further charge is authorized and classified by theirs.
 *
 * The real Stripe adapter, store and webhook code run on it; Stripe is the local simulator, which is not Stripe. Every case
 * reads the refunds, records and journal from the database, and what was asked for from the simulator.
 * Synthetic people and integer minor units. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import pg from "pg";

import { workOutObligation } from "../../services/payments/bookingPayments/changeObligation.ts";
import { settleBookingChanges, settleChangedBookings } from "../../services/payments/bookingPayments/changeRefunds.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { settleDispute, supabaseDisputeFinance, writeOffDebt } from "../../services/payments/bookingPayments/disputeReconciliation.ts";
import { supabaseDuplicateFinance } from "./fixtures/changeStore.ts";
import { resolveDuplicatePayment } from "../../services/payments/bookingPayments/duplicateResolution.ts";
import { repeatRefund, requestBookingRefund } from "../../services/payments/bookingPayments/refunds.ts";
import type { StripeSimulator } from "../helpers/stripeSimulator.ts";
import { NET, financeProposalWorld, raised, type Earned, type FinanceWorld } from "./financeProposalWorld.ts";
import { HAVE_DB, currentDatabaseUrl } from "./localDb.ts";

type Json = Record<string, any>;
const ORDER = ["bookingMaterialChangeProposal", "bookingCaptureOutcomeProposal", "rabDuplicateDecisionsProposal", "rabChangeFinanceProposal", "bookingSupplementaryCaptureProposal", "bookingMaterialChangeFinanceLinkProposal"];
const at = (name: string) => new URL(`./fixtures/${name}.sql`, import.meta.url), missing = ORDER.filter((name) => !existsSync(at(name)));
const WHY = "Compared with the booking's messages";

describe("the agreed changes of a paid booking", { skip: !HAVE_DB || (missing.length > 0 && `not on this branch: ${missing.join(", ")}`) }, () => {
  let f: FinanceWorld, w: FinanceWorld["w"], sim: StripeSimulator, deps: PaymentSliceDeps, fin: string;
  before(async () => {
    f = await financeProposalWorld(ORDER.map((name) => readFileSync(at(name), "utf8")));
    ({ w, sim, fin } = f);
    deps = f.withChanges;
  });
  after(async () => { await f?.close(); });
  afterEach(() => f.checked());

  /** A Buddy with one paid booking over 40.00, not given yet. */
  async function paid(name: string): Promise<Earned> {
    const b = await f.paid(name, deps);
    await w.db.query("UPDATE public.rent_buddy_bookings SET reviewed_total_minor=4000 WHERE id=$1", [b.booking]);
    return b;
  }
  /** Someone changes the price or the terms. Lower prices apply at once, with the Buddy's word where one is needed. */
  async function opened(b: Earned, minor: number, { by = "buddy", otherTerms = false, seconds = 600 } = {}): Promise<string> {
    const r = await w.one<Json>("SELECT public.rab_material_change_open($1,$2,$3,$4,$5,'synthetic change',$6,$7)", [b.booking, by, minor, otherTerms, seconds, randomUUID(), b.user]);
    assert.ok(r["change"] && !r["error"], JSON.stringify(r));
    return r["change"];
  }
  const answered = (b: Earned, change: string, what: "accept" | "decline") => w.one<Json>("SELECT public.rab_material_change_answer($1,$2,$3,$4,(SELECT count(*)::int FROM public.rab_material_change_steps WHERE change_id=$4))", [b.booking, w.id.ana, what, change]);
  const accepted = async (b: Earned, minor: number) => { const c = await opened(b, minor); assert.equal((await answered(b, c, "accept"))["state"], "accepted"); return c; };

  const settle = async (b: Earned, by = deps) => { const s = await settleBookingChanges(by, b.booking); return s.state === "settled" ? s.state : `${s.state}:${s.reason}`; };
  const workOut = async (b: Earned, by = deps) => { const s = await workOutObligation(by, b.booking); return s.reason ? `${s.state}:${s.reason}` : s.state; };
  /** Settled, everything Stripe said was heard, and the answer was worked out again. */
  async function done(b: Earned): Promise<void> {
    await settle(b);
    await f.deliver(deps);
    assert.deepEqual([await settle(b), await workOut(b)], ["settled", "answered"], f.trouble());
  }
  const obligation = (b: Earned) => w.one<Json>("SELECT public.rab_finance_obligation($1)", [b.booking]);
  /** What the other two read of it: the amounts, or why there are none. */
  const owes = async (b: Earned) => { const o = await obligation(b); return o === null ? null : o["held"] ?? [o["service_minor"], o["refund_minor"]]; };
  const records = (b: Earned) => w.all<Json>(`SELECT c.seq, a.change_id, a.payment_id, a.request, a.reason, a.initiator, a.original_minor::int AS original, a.previous_minor::int AS was, a.revised_minor::int AS becomes, a.service_minor::int AS service, a.tax_minor::int AS tax, a.tip_minor::int AS tip,
    a.refund_minor::int AS refund, a.commission_minor::int AS commission, a.platform_tax_minor::int AS platform_tax, a.consent_party AS consent, a.delivery, a.covered_by AS covered FROM public.rab_change_adjustments a JOIN public.rab_material_changes c ON c.id=a.change_id WHERE a.booking_id=$1 ORDER BY c.seq, a.payment_id`, [b.booking]);
  const refunds = (b: Earned) => w.all<Json>("SELECT f.reason, f.state, f.amount_minor::int AS amount, f.idempotency_key AS key FROM public.rent_buddy_payment_refunds f JOIN public.rent_buddy_booking_payments p ON p.id=f.booking_payment_id WHERE p.booking_id=$1 ORDER BY f.created_at, f.id", [b.booking]);
  const charges = (b: Earned) => w.all<Json>("SELECT capture_class AS class, amount_captured_minor::int AS took, amount_refunded_minor::int AS back FROM public.rent_buddy_booking_payments WHERE booking_id=$1 AND amount_captured_minor>0 ORDER BY attempt_no", [b.booking]);
  /** How often Stripe was asked to refund this Buddy's charges. */
  const asked = (b: Earned) => sim.requests.filter((r) => r.method === "POST" && r.path === "/v1/refunds" && r.headers["Stripe-Account"] === b.recipient).length;
  const block = (b: Earned) => w.one<string | null>("SELECT public.rab_material_change_start_block($1)", [b.booking]);
  const state = async (change: string) => w.one<string>("SELECT payment_status FROM public.rab_material_change_payment_state WHERE change_id=$1", [change]);

  /** Ana agrees to pay what Finance says is outstanding for this change. Answers the authorization, or why there is none. */
  async function authorized(b: Earned, change: string): Promise<{ id: string; serviceMinor: number } | string> {
    const o = (await obligation(b)) ?? {}, service = o["service_minor"] ?? 0;
    const r = await w.one<Json>("SELECT public.rab_authorize_supplement($1,$2,$3,$4,$5,$6,'USD')", [b.booking, w.id.ana, change, o["obligation"] ?? randomUUID(), service, service * 11 / 10]);
    return r["refused"] ?? { id: r["charge"], serviceMinor: service };
  }
  /** The attempt for it, not paid yet. */
  async function attempted(b: Earned, change: string) {
    const s = await authorized(b, change);
    assert.ok(typeof s === "object", String(s));
    return f.attempt(b, { serviceMinor: s.serviceMinor, columns: { supplementary_charge_id: s.id } }, deps);
  }
  const cleared = (attempt: string) => w.one<Json>("SELECT public.rab_clear_supplement_capture($1,$2)", [attempt, w.id.ana]);
  /** She pays it, after the last check. */
  async function paysMore(b: Earned, change: string): Promise<string> {
    const { id, pays } = await attempted(b, change), c = await cleared(id);
    assert.equal(c["refused"], undefined, JSON.stringify(c));
    await pays();
    return id;
  }
  const given = async (b: Earned) => { await w.db.query("UPDATE public.rent_buddy_bookings SET status='scheduled' WHERE id=$1 AND status='confirmed'", [b.booking]); await f.completed(b); };
  /** The Buddy's payout for this booking, planned and sent. */
  async function payout(b: Earned): Promise<number> {
    assert.deepEqual(await f.planning(2, [b.payment], deps), [null]);
    const id = (await f.payoutOf(b.payment))!;
    assert.equal(await f.send(id, deps), "requested");
    return (await f.payoutRow(id))["amount"];
  }

  // ── a lower price ──────────────────────────────────────────────────────────

  it("40 → 30 → 25: each step gives back its own difference with its tax, 15.00 of the service in all, and the Buddy is paid for 25", async () => {
    const b = await paid("reduced_twice"), first = await opened(b, 3000);
    assert.deepEqual([await owes(b), await state(first)], ["out_of_date", "unknown"], "nobody has worked it out yet");
    await done(b);
    const o = await obligation(b);
    assert.deepEqual([o, await state(first)], [{ obligation: o["obligation"], change: first, service_minor: 0, refund_minor: 0, currency: "USD", counted: [b.payment] }, "settled"]);
    const second = await opened(b, 2500);
    assert.deepEqual([await owes(b), await state(second)], ["out_of_date", "unknown"], "an answer for the old price is none for the new one");
    await done(b);
    const step = (change: string, seq: number, was: number, becomes: number, service: number) => ({ seq, change_id: change, payment_id: b.payment, request: `rab-refund:${b.payment}:price_reduced:req:change/${change}`, reason: "price_reduced", initiator: "buddy", original: 4000, was, becomes,
      service, tax: service / 10, tip: 0, refund: service * 11 / 10, commission: service / 10, platform_tax: service / 10, consent: "buddy", delivery: "not_started", covered: null });
    const kept = await records(b);
    assert.deepEqual(kept, [step(first, kept[0]!["seq"], 4000, 3000, 1000), step(second, kept[1]!["seq"], 3000, 2500, 500)]);
    assert.deepEqual([(await refunds(b)).map((r) => [r["reason"], r["state"], r["amount"], r["key"]]), await charges(b), asked(b)],
      [[["price_reduced", "succeeded", 1100, kept[0]!["request"]], ["price_reduced", "succeeded", 550, kept[1]!["request"]]], [{ class: "original", took: 4400, back: 1650 }], 2]);
    await done(b);
    assert.deepEqual([(await records(b)).length, asked(b), await f.payable(b)], [2, 2, 2250], "asked again, nothing happens twice");
    await given(b);
    assert.equal(await payout(b), 2250);
  });

  it("four servers settle one lower price at the same moment: one record, one refund", async () => {
    const b = await paid("four_servers");
    await opened(b, 3000);
    const all = await Promise.all([1, 2, 3, 4].map(() => settle(b)));
    assert.ok(all.every((s) => s === "settled" || s.startsWith("waiting:")), JSON.stringify(all));
    await done(b);
    assert.deepEqual([(await records(b)).length, (await refunds(b)).map((r) => r["amount"]), await charges(b)], [1, [1100], [{ class: "original", took: 4400, back: 1100 }]]);
  });

  it("the answer to the refund never comes: what is owed stays on record, nothing may be charged, and the sweep ends it without a second refund", async () => {
    const b = await paid("unheard"), quiet = await paid("quiet"), other = await paid("already_done");
    await opened(other, 3500);
    await done(other);
    const change = await opened(b, 3000);
    sim.control.loseReplyTo("/v1/refunds");
    assert.match(await settle(b), /^waiting:/);
    assert.deepEqual([(await records(b)).map((r) => r["refund"]), await workOut(b), await owes(b), await state(change)], [[1100], "answered", [0, 1100], "refund_due"]);
    const listed = (await w.all<Json>("SELECT public.rab_changed_bookings(NULL,500) AS id")).map((r) => r["id"]);
    assert.deepEqual([b, quiet, other].map((x) => listed.includes(x.booking)), [true, false, false], "the sweep looks at what is not settled, and at nothing else");
    await f.deliver(deps);
    const told: string[] = [];
    await settleChangedBookings(deps, async (id) => { told.push(id); });
    assert.deepEqual([await owes(b), await state(change), (await refunds(b)).map((r) => [r["amount"], r["state"]]), await charges(b), told.includes(b.booking)], [[0, 0], "settled", [[1100, "succeeded"]], [{ class: "original", took: 4400, back: 1100 }], false]);
  });

  it("a server dies after the record and before the refund: another one makes that refund, once", async () => {
    const b = await paid("died_between");
    await opened(b, 3000);
    f.through(async (r) => { if (r.method === "POST" && r.path === "/v1/refunds") throw new Error("socket hang up (stub)"); return sim.transport(r); });
    assert.match(await settle(b), /^waiting:/);
    f.through(null);
    assert.deepEqual([(await records(b)).length, (await charges(b))[0]!["back"]], [1, 0]);
    // The provider may have it, so it is asked for again under its own key once the first try is old enough.
    const later = { ...deps, now: () => new Date(Date.now() + 15 * 60_000) };
    await settle(b, later);
    await f.deliver(deps);
    await done(b);
    assert.deepEqual([(await refunds(b)).map((r) => [r["amount"], r["state"]]), (await charges(b))[0]!["back"], (await records(b)).length], [[[1100, "succeeded"]], 1100, 1]);
  });

  it("the refund fails at the bank afterwards: it stays on record, the money is owed again and the Buddy waits. Nothing goes out by itself; support asks for it again, under its next key", async () => {
    const b = await paid("bounced"), change = await opened(b, 3000);
    await done(b);
    sim.control.settleRefund(await w.one<string>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment]), "failed");
    await f.deliver(deps);
    assert.deepEqual([await owes(b), await state(change)], ["out_of_date", "unknown"]);
    await workOut(b);
    assert.deepEqual([await owes(b), await state(change), (await charges(b))[0]!["back"]], [[0, 1100], "refund_due", 0]);
    await given(b);
    assert.deepEqual(await f.planning(2, [b.payment], deps), ["refund_failed"]);
    const sent = asked(b);
    assert.deepEqual([await settle(b), asked(b)], ["held:refund_failed_before", sent]);
    const payment = await deps.store.listPaymentsForBooking(b.booking), failed = await deps.store.listRefundsForPayment(b.payment);
    assert.ok(payment.ok && failed.ok);
    assert.equal((await repeatRefund(deps, payment.value[0]!, failed.value[0]!)).httpStatus, 202);
    await f.deliver(deps);
    await done(b);
    assert.deepEqual([(await refunds(b)).map((r) => [r["state"], r["amount"], String(r["key"]).split(change)[1]]), (await records(b)).length, await charges(b)], [[["failed", 1100, ""], ["succeeded", 1100, ":again:2"]], 1, [{ class: "original", took: 4400, back: 1100 }]]);
    assert.equal(await payout(b), 2700);
  });

  it("a review settles the booking after a lower price: the server reads the fee of both, and each refund's own part", async () => {
    const b = await paid("reviewed"), change = await opened(b, 3000);
    await done(b);
    await w.db.query("SET session_replication_role=replica");
    try {
      await w.db.query("INSERT INTO public.rab_segment_decisions(booking_id,decided_by,reference,due_minor,currency) VALUES($1,$2,'review',2000,'USD')", [b.booking, fin]);
      await w.db.query("INSERT INTO public.rab_segment_correction_terms(booking_id,payment_id,actor,reference,delivered_ids,tax_credit_minor,commission_credit_minor) VALUES($1,$2,$3,'review','{}',200,150)", [b.booking, b.payment, fin]);
    } finally { await w.db.query("SET session_replication_role=origin"); }
    const read = await deps.store.findPaymentByIntent("stripe", await w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]));
    assert.deepEqual(read.ok && read.value?.refundAllocation, { taxCreditMinor: 200, commissionCreditMinor: 150, refundMinor: 2200, parts: [
      { request: `rab-refund:${b.payment}:price_reduced:req:change/${change}`, refundMinor: 1100, taxCreditMinor: 100, commissionCreditMinor: 100 },
      { request: `rab-refund:${b.payment}:support_decision:req:segment/${b.booking}`, refundMinor: 1100, taxCreditMinor: 100, commissionCreditMinor: 50 }] });
  });

  it("other terms at the same price are no price decision: nothing is owed, and what was worked out stays as it is", async () => {
    const b = await paid("other_terms"), terms = async (minor: number) => assert.equal((await answered(b, await opened(b, minor, { otherTerms: true }), "accept"))["state"], "accepted");
    await terms(4000);
    assert.deepEqual([await owes(b), await settle(b), await workOut(b), await owes(b), await block(b)], [null, "settled", "answered", null, null]);
    await opened(b, 3000);
    await done(b);
    const o = await obligation(b);
    await terms(3000);
    assert.deepEqual([await obligation(b), await settle(b), (await records(b)).length], [o, "settled", 1]);
  });

  // ── a higher price ─────────────────────────────────────────────────────────

  it("40 → 50, accepted: Ana pays the 10.00 and its tax once, the service may start after it, and the Buddy is paid for both charges", async () => {
    const b = await paid("raised"), change = await opened(b, 5000);
    assert.deepEqual([await owes(b), await block(b)], [null, "reconfirmation_open"], "a price that nobody agreed to is none");
    assert.equal((await answered(b, change, "accept"))["state"], "accepted");
    assert.deepEqual([await block(b), await authorized(b, change)], ["finance_answer_required", "finance_obligation_required"]);
    assert.equal(await settle(b), "settled");
    assert.equal(await workOut(b), "answered", f.trouble());
    const o = await obligation(b);
    assert.deepEqual([await owes(b), await state(change), await block(b)], [[1000, 0], "pending", "payment_unresolved"]);
    await workOut(b);
    assert.equal((await obligation(b))["obligation"], o["obligation"], "worked out again, it is the same obligation");
    const more = await paysMore(b, change);
    assert.deepEqual([await charges(b), await owes(b), await block(b)], [[{ class: "original", took: 4400, back: 0 }, { class: "supplementary", took: 1100, back: 0 }], "out_of_date", "finance_answer_required"], "until Finance has counted it");
    assert.equal(await workOut(b), "answered");
    assert.deepEqual([await owes(b), await state(change), await block(b), await authorized(b, change), (await obligation(b))["counted"].sort()], [[0, 0], "settled", null, "supplementary_charge_paid", [b.payment, more].sort()]);
    assert.equal(await w.one("SELECT public.rab_second_payment_waits($1)", [b.booking]), false, "a charge that was agreed is not a second payment");
    await given(b);
    assert.deepEqual([await payout(b), await f.payoutOf(more)], [NET + 900, await f.payoutOf(b.payment)]);
  });

  it("40 → 30 → 35: the 5.00 may be charged only after the 10.00 have arrived", async () => {
    const b = await paid("down_then_up");
    await opened(b, 3000);
    sim.control.nextRefundIs("pending");
    await settle(b);
    await f.deliver(deps);
    const up = await accepted(b, 3500);
    assert.deepEqual([await workOut(b), await owes(b), await authorized(b, up)], ["answered", [500, 1100], "refund_not_settled"]);
    sim.control.settleRefund(await w.one<string>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment]), "succeeded");
    await f.deliver(deps);
    assert.deepEqual([await owes(b), await authorized(b, up)], ["out_of_date", "finance_obligation_required"], "the money is there, and Finance has not said so yet");
    await done(b);
    assert.deepEqual(await owes(b), [500, 0]);
    await paysMore(b, up);
    await done(b);
    assert.deepEqual([await charges(b), await owes(b), await f.payable(b)], [[{ class: "original", took: 4400, back: 1100 }, { class: "supplementary", took: 550, back: 0 }], [0, 0], 3150]);
  });

  it("40 → 30 → 35, and the refund of the 10.00 fails at the bank while the 5.00 are being paid: Finance's new answer ends that attempt at once", async () => {
    const b = await paid("bounced_meanwhile");
    await opened(b, 3000);
    await done(b);
    const up = await accepted(b, 3500);
    await done(b);
    const { id } = await attempted(b, up), ended = () => w.one<boolean>("SELECT provider_cancel_owed FROM public.rent_buddy_booking_payments WHERE id=$1", [id]);
    await workOut(b);
    assert.deepEqual([await owes(b), await ended()], [[500, 0], false], "the same answer again leaves it alone");
    sim.control.settleRefund(await w.one<string>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment]), "failed");
    await f.deliver(deps);
    await workOut(b);
    assert.deepEqual([await owes(b), await ended(), typeof (await cleared(id))["refused"]], [[500, 1100], true, "string"]);
  });

  it("40 → 50, paid, → 45: the 5.00 go back on the charge that was paid last, and to the cent with its tax", async () => {
    const b = await paid("up_then_down"), up = await accepted(b, 5000);
    await done(b);
    await paysMore(b, up);
    await done(b);
    await opened(b, 4500);
    await done(b);
    assert.deepEqual([(await charges(b)).reduce((n, c) => n + c["took"] - c["back"], 0), (await records(b)).map((r) => [r["was"], r["becomes"], r["service"], r["tax"]]), await f.payable(b)], [4950, [[5000, 4500, 500, 50]], 4050]);
  });

  it("the first payment is disputed while the 10.00 are outstanding: the answer ends at once, and nothing more is charged until the dispute is over", async () => {
    const b = await paid("disputed_before_more"), change = await accepted(b, 5000);
    await done(b);
    const o = await obligation(b), { closes } = await f.disputed(b.payment);
    assert.deepEqual([o["service_minor"], await owes(b), await authorized(b, change), await block(b)], [1000, "out_of_date", "original_payment_not_settled", "finance_answer_required"]);
    assert.deepEqual([await workOut(b), await owes(b), await authorized(b, change)], ["held:charge_disputed", "charge_disputed", "original_payment_not_settled"]);
    await closes("won", 1);
    assert.deepEqual([await owes(b), await workOut(b), (await obligation(b))["obligation"], (await charges(b)).length], ["out_of_date", "answered", o["obligation"], 1]);
  });

  it("the money is taken without the last check: it waits for Finance like any second payment, and pays for nothing", async () => {
    const b = await paid("unauthorized"), change = await accepted(b, 5000);
    await done(b);
    // Another price while the payer is at the bank: the attempt is to be ended, and goes through all the same.
    const { id: extra, pays } = await attempted(b, change);
    await opened(b, 4500);
    await pays();
    assert.deepEqual([(await charges(b)).map((c) => c["class"]), await w.one("SELECT public.rab_second_payment_waits($1)", [b.booking])], [["original", "unauthorized"], true]);
    assert.match(await workOut(b), /^held:/);
    assert.deepEqual([typeof (await owes(b)), await block(b)], ["string", "finance_answer_required"]);
    await f.refunded(b, extra, 1100, deps);
    const decided = await resolveDuplicatePayment(deps, supabaseDuplicateFinance(f.bridge.client), { paymentId: extra, replacesId: null, operatorUserId: fin, reason: WHY });
    assert.equal(decided.body["outcome"], "duplicate_returned", JSON.stringify(decided.body));
    await done(b);
    assert.deepEqual(await owes(b), [500, 0], "45.00 were agreed, and 40.00 are paid");
  });

  // ── two payments, and the capture side's own record ────────────────────────

  it("the first payment is refunded and a second one takes its place: Finance's decision and the capture record are written together, and a later price is worked out on it", async () => {
    const b = await paid("replaced"), finance = supabaseDuplicateFinance(f.bridge.client), late = await f.again(b, {}, deps);
    assert.deepEqual((await charges(b)).map((c) => c["class"]), ["original", "duplicate"]);
    await f.refunded(b, b.payment, 4400, deps);
    const relation = () => w.all<Json>("SELECT payment_id, replaces_id, decision_id FROM public.rab_payment_replacements WHERE payment_id=$1", [late.id]);
    assert.deepEqual(await relation(), []);
    const decided = await resolveDuplicatePayment(deps, finance, { paymentId: late.id, replacesId: b.payment, operatorUserId: fin, reason: WHY });
    assert.deepEqual([decided.httpStatus, await relation()], [200, [{ payment_id: late.id, replaces_id: b.payment, decision_id: decided.body["decisionId"] }]], JSON.stringify(decided.body));
    await opened(b, 3000);
    await done(b);
    assert.deepEqual([(await records(b)).map((r) => [r["payment_id"], r["refund"]]), (await charges(b)).map((c) => c["back"]), await owes(b)], [[[late.id, 1100]], [4400, 1100], [0, 0]]);
    await given(b);
    assert.deepEqual([await f.planning(2, [late.id], deps), (await f.payoutRow((await f.payoutOf(late.id))!))["amount"]], [[null], 2700]);
  });

  it("the capture side refuses the replacement: Finance's decision is not written either", async () => {
    const b = await paid("no_relation"), late = await f.again(b, {}, deps);
    await f.refunded(b, b.payment, 4400, deps);
    await w.db.query("ALTER FUNCTION public.rab_record_replacement(uuid) RENAME TO rab_record_replacement_kept");
    await w.db.query(`CREATE FUNCTION public.rab_record_replacement(p_payment uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"refused":"replacement_does_not_match"}'::jsonb $$`);
    try {
      const no = await resolveDuplicatePayment(deps, supabaseDuplicateFinance(f.bridge.client), { paymentId: late.id, replacesId: b.payment, operatorUserId: fin, reason: WHY });
      assert.deepEqual([no.httpStatus, no.body["error"], await w.one("SELECT count(*)::int FROM public.rab_finance_decisions WHERE payment_id=$1", [late.id])], [409, "replacement_does_not_match", 0]);
    } finally {
      await w.db.query("DROP FUNCTION public.rab_record_replacement(uuid)");
      await w.db.query("ALTER FUNCTION public.rab_record_replacement_kept(uuid) RENAME TO rab_record_replacement");
    }
  });

  const decide = (paymentId: string, replacesId: string | null = null) => resolveDuplicatePayment(deps, supabaseDuplicateFinance(f.bridge.client), { paymentId, replacesId, operatorUserId: fin, reason: WHY });
  const said = async (paymentId: string, replacesId: string | null = null) => { const r = await decide(paymentId, replacesId); return [r.httpStatus, r.body["error"] ?? r.body["outcome"]]; };
  const refusal = (payment: string) => w.one<string | null>("SELECT public.rab_payment_payout_refusal($1)", [payment]);

  it("the payment that the booking was paid with went back, and beside it is a mere second one: that one takes its place, or nothing would be left that pays for the booking", async () => {
    const b = await paid("nothing_left"), late = await f.again(b, {}, deps);
    await f.refunded(b, b.payment, 4400, deps);
    const no = await decide(b.payment);
    assert.deepEqual([no.httpStatus, no.body["error"], await refusal(late.id)], [409, "replacement_required", "duplicate_capture_unresolved"], JSON.stringify(no.body));
    assert.deepEqual([await said(late.id, b.payment), await said(b.payment), await refusal(late.id)], [[200, "duplicate_replacement"], [409, "already_decided"], null]);
    await given(b);
    assert.deepEqual([await f.planning(2, [late.id], deps), (await f.payoutRow((await f.payoutOf(late.id))!))["amount"]], [[null], NET]);
  });

  it("the same, and the second one is for another amount: it cannot take the place, and is refunded as the refusal says", async () => {
    const b = await paid("other_amount"), late = await f.again(b, { tipMinor: 500 }, deps);
    await f.refunded(b, b.payment, 4400, deps);
    assert.deepEqual([await said(b.payment), await said(late.id, b.payment), await said(late.id)], [[409, "replacement_required"], [409, "not_the_same_terms"], [409, "money_not_back"]]);
    await f.refunded(b, late.id, 4900, deps);
    assert.deepEqual([await said(late.id), await w.one("SELECT public.rab_second_payment_waits($1)", [b.booking])], [[200, "duplicate_returned"], false]);
    await given(b);
    assert.deepEqual([await f.payable(b), await f.payoutOf(b.payment), await f.payoutOf(late.id)], [0, null, null], "nothing pays for the booking, and nothing is paid out");
  });

  it("a further charge that Ana agreed to is no second payment: it is not one too many, and it takes nobody's place", async () => {
    const b = await paid("agreed_extra"), change = await accepted(b, 5000);
    await done(b);
    const extra = await paysMore(b, change);
    await f.refunded(b, extra, 1100, deps);
    assert.deepEqual([await said(extra), await said(extra, b.payment), await said(b.payment, extra), await w.one("SELECT public.rab_second_payment_waits($1)", [b.booking])], [[409, "not_a_duplicate"], [409, "not_a_duplicate"], [409, "not_a_duplicate"], false]);
  });

  it("an earlier version accepted that the payment of the booking was one too many: the replacement puts it right, and both decisions stay", async () => {
    const b = await paid("put_right"), late = await f.again(b, {}, deps);
    await f.refunded(b, b.payment, 4400, deps);
    await w.db.query("INSERT INTO public.rab_finance_decisions(kind,payment_id,currency,amount_minor,operator_id,reason,evidence,previous) VALUES('duplicate_returned',$1,'USD',0,$2,$3,'{\"lost\":[]}','{}')", [b.payment, fin, WHY]);
    await given(b);
    assert.deepEqual([await f.planning(2, [late.id], deps), await refusal(late.id)], [["duplicate_capture_reconciliation_required"], "duplicate_capture_unresolved"], "nobody can be paid for this booking, and everybody else is");
    assert.deepEqual([await said(late.id, b.payment), await said(late.id, b.payment), await refusal(late.id)], [[200, "duplicate_replacement"], [200, "duplicate_replacement"], null]);
    assert.equal(await w.one("SELECT count(*)::int FROM public.rab_finance_decisions WHERE payment_id=ANY($1)", [[b.payment, late.id]]), 2);
    assert.deepEqual([await f.planning(1, [late.id], deps), (await f.payoutRow((await f.payoutOf(late.id))!))["amount"]], [[null], NET]);
  });

  it("the replacement was decided before the capture side was there to record it: pressed again, it records it", async () => {
    const b = await paid("recorded_later"), late = await f.again(b, {}, deps);
    await f.refunded(b, b.payment, 4400, deps);
    const relations = () => w.one<number>("SELECT count(*)::int FROM public.rab_payment_replacements WHERE payment_id=$1", [late.id]);
    await w.db.query("ALTER FUNCTION public.rab_record_replacement(uuid) RENAME TO rab_record_replacement_kept");
    let first: Json;
    try { first = (await decide(late.id, b.payment)).body; } finally { await w.db.query("ALTER FUNCTION public.rab_record_replacement_kept(uuid) RENAME TO rab_record_replacement"); }
    assert.deepEqual([first["outcome"], await relations(), await refusal(late.id)], ["duplicate_replacement", 0, "duplicate_capture_unresolved"]);
    const again = (await decide(late.id, b.payment)).body;
    assert.deepEqual([again["replayed"], again["decisionId"], await relations(), await refusal(late.id)], [true, first["decisionId"], 1, null]);
  });

  it("the payment that had taken the place is returned itself: the first one counts again, for a lower price and for the payout", async () => {
    const b = await paid("place_given_back"), { dispute, closes } = await f.disputed(b.payment);
    await closes("lost", 1);
    const late = await f.again(b, {}, deps);
    assert.deepEqual(await said(late.id, b.payment), [200, "duplicate_replacement"]);
    await closes("won", 2);
    const won = await settleDispute(deps, supabaseDisputeFinance(f.bridge.client), { paymentId: b.payment, disputeRef: dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor: 800 });
    assert.equal(won.httpStatus, 200, JSON.stringify(won.body));
    await opened(b, 3000);
    assert.equal(await settle(b), "held:duplicate_reopened");
    await f.refunded(b, late.id, 4400, deps);
    assert.deepEqual(await said(late.id), [200, "duplicate_returned"]);
    await done(b);
    assert.deepEqual([(await records(b)).map((x) => [x["payment_id"], x["refund"]]), await owes(b), await refusal(b.payment)], [[[b.payment, 1100]], [0, 0], null]);
    await given(b);
    assert.deepEqual(await f.planning(2, [b.payment], deps), [null]);
  });

  // ── a loss that is written off beside an agreed further charge ─────────────

  const party = (b: Earned) => w.one<string>("SELECT recipient_party_id FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]);
  /** What a payout pays or keeps back beside its own charges. */
  const balance = async (b: Earned) => w.one<number>("SELECT public.rab_payout_balance($1,'USD',NULL)::int", [await party(b)]);
  const writtenOff = async (b: Earned, paymentId: string, amountMinor: number) => { const r = await writeOffDebt(supabaseDisputeFinance(f.bridge.client), { partyId: await party(b), currency: "USD", operatorUserId: fin, reason: WHY, paymentId, amountMinor, seenMinor: amountMinor }); return [r.httpStatus, r.body["error"]]; };
  const arrives = async (payout: string) => { sim.control.payPayout((await f.payoutRow(payout))["payout_ref"]); await f.deliver(deps); };

  // Ana pays 10.00 more for a higher price. The first payment and that one are paid out. The first one is lost, a second one
  // takes its place, is paid out with another booking, and goes back by hand.
  for (const named of [true, false]) it(`both payments of a booking went back, and beside them is a further charge that Ana agreed to: the loss is written off ${named ? "after" : "before"} Finance has recorded that the second one went back, and that charge has nothing to do with it`, async () => {
    const b = await paid(`beside_${named}`), change = await accepted(b, 5000);
    await done(b);
    await paysMore(b, change);
    await done(b);
    await given(b);
    assert.equal(await payout(b), NET + 900);
    await arrives((await f.payoutOf(b.payment))!);
    const { dispute, closes } = await f.disputed(b.payment);
    await closes("lost", 1);
    const late = await f.again(b, {}, deps), other = await f.completed(await f.another(b, deps));
    assert.deepEqual([await said(late.id, b.payment), await f.planning(1, [late.id, other.payment], deps)], [[200, "duplicate_replacement"], [null, null]], f.trouble());
    const second = (await f.payoutOf(late.id))!;
    assert.deepEqual([await f.send(second, deps), (await f.payoutRow(second))["amount"]], ["requested", NET]);
    await arrives(second);
    sim.control.refundByHand(late.ref, 4400);
    await f.deliver(deps);
    assert.equal(await balance(b), -NET);
    if (named) assert.deepEqual(await said(late.id), [200, "duplicate_returned"]);
    assert.deepEqual([await writtenOff(b, late.id, NET), await balance(b)], [[200, undefined], 0]);
    if (!named) assert.deepEqual([await said(late.id), await balance(b)], [[200, "duplicate_returned"], 0], "the 9.00 of the further charge stay out of it");
    await closes("won", 2);
    assert.equal((await settleDispute(deps, supabaseDisputeFinance(f.bridge.client), { paymentId: b.payment, disputeRef: dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor: 800 })).httpStatus, 200);
    assert.equal(await balance(b), 800, "81.00 left for two bookings at 40.00 and 10.00 more, and the fee that Portava had given back is still theirs");
  });

  it("a further charge is lost, and beside it is a second payment: its loss is written off once Finance has said what that payment was and its money has left", async () => {
    const b = await paid("further_lost"), change = await accepted(b, 5000);
    await done(b);
    const more = await paysMore(b, change);
    await done(b);
    await given(b);
    assert.equal(await payout(b), NET + 900);
    await arrives((await f.payoutOf(b.payment))!);
    const late = await f.again(b, {}, deps);
    await (await f.disputed(more)).closes("lost", 1);
    assert.deepEqual([await balance(b), await writtenOff(b, more, 900)], [-900, [409, "payment_replaced"]], "it may have been for the same");
    await f.refunded(b, late.id, 4400, deps);
    assert.deepEqual(await said(late.id), [200, "duplicate_returned"]);
    const [r] = await w.all<Json>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [late.id]);
    sim.control.settleRefund(r!["refund_ref"], "failed");
    await f.deliver(deps);
    assert.deepEqual([await w.one("SELECT public.rab_second_payment_waits($1)", [b.booking]), await w.one("SELECT public.rab_debt_is_repaid($1)", [more])], [true, false], "it has its money again, and was one too many for the booking, not for this charge");
    assert.deepEqual(await writtenOff(b, more, 900), [409, "journal_differs"], "as long as the journal still has that money for the Buddy (4393)");
    sim.control.refundByHand(late.ref, 4400);
    await f.deliver(deps);
    assert.deepEqual([await writtenOff(b, more, 900), await balance(b)], [[200, undefined], 0]);
  });

  it("a second payment for a further charge is for that charge, also when its refund fails later: the loss of that charge is not written off beside it", async () => {
    const b = await paid("further_twice"), change = await accepted(b, 5000);
    await done(b);
    // Her first try is reported as cancelled, she tries again and pays, and then the first one goes through after all.
    const early = await attempted(b, change);
    await w.db.query("UPDATE public.rent_buddy_booking_payments SET state='canceled' WHERE id=$1", [early.id]);
    // The tax was another one for a moment, so what she agrees to now is another charge for the same change.
    const o = (await obligation(b))!;
    assert.equal((await w.one<Json>("SELECT public.rab_authorize_supplement($1,$2,$3,$4,1000,1150,'USD')", [b.booking, w.id.ana, change, o["obligation"]]))["refused"], undefined);
    const more = await paysMore(b, change);
    await done(b);
    await given(b);
    assert.equal(await payout(b), NET + 900);
    await arrives((await f.payoutOf(b.payment))!);
    await early.pays();
    assert.deepEqual([(await charges(b)).map((c) => c["class"]).sort(), await w.one("SELECT count(DISTINCT supplementary_charge_id)::int FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [b.booking])], [["duplicate", "original", "supplementary"], 2], "asked for anew: another charge of the same change");
    await f.refunded(b, early.id, 1100, deps);
    assert.deepEqual(await said(early.id), [200, "duplicate_returned"]);
    // Both payments that count are lost, so the journal has a debt that is larger than what the second payment brings.
    for (const id of [more, b.payment]) await (await f.disputed(id)).closes("lost", 1);
    const [r] = await w.all<Json>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [early.id]);
    sim.control.settleRefund(r!["refund_ref"], "failed");
    await f.deliver(deps);
    assert.deepEqual([await balance(b), await w.one("SELECT public.rab_debt_is_repaid($1)", [more]), await w.one("SELECT public.rab_debt_is_repaid($1)", [b.payment])], [-NET - 900, true, false]);
    const off = await writeOffDebt(supabaseDisputeFinance(f.bridge.client), { partyId: await party(b), currency: "USD", operatorUserId: fin, reason: WHY, paymentId: more, amountMinor: 900, seenMinor: NET + 900 });
    assert.deepEqual([off.httpStatus, off.body["error"]], [409, "payment_replaced"]);
  });

  it("a loss of the further charge that was written off is no loss of the booking's own price: a second payment for that one does not take its place, although both are 40.00, and the write-off stays", async () => {
    const b = await paid("other_thing"), change = await accepted(b, 8000);
    await done(b);
    const more = await paysMore(b, change);
    await done(b);
    await given(b);
    assert.equal(await payout(b), 2 * NET);
    await arrives((await f.payoutOf(b.payment))!);
    const late = await f.again(b, {}, deps), { closes, dispute } = await f.disputed(late.id);
    await closes("lost", 1);
    assert.deepEqual(await said(late.id), [200, "duplicate_returned"]);
    await (await f.disputed(more)).closes("lost", 1);
    assert.deepEqual([await writtenOff(b, more, NET), await balance(b)], [[200, undefined], 0]);
    await closes("won", 2);
    assert.equal((await settleDispute(deps, supabaseDisputeFinance(f.bridge.client), { paymentId: late.id, disputeRef: dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor: 800 })).httpStatus, 200);
    assert.deepEqual([await said(late.id, more), await w.one("SELECT public.rab_second_payment_waits($1)", [b.booking])], [[409, "replacement_does_not_match"], true]);
    assert.deepEqual([await balance(b), await w.one("SELECT count(*)::int FROM public.rab_finance_decisions WHERE payment_id=$1 AND kind='write_off_taken_back'", [more])], [0, 0]);
  });

  // ── money that went back for something else, and refunds that Finance closed ─

  const covers = (operator: string, change: string, payment: string, yes: boolean, reason = WHY) => w.one<Json>("SELECT public.rab_decide_other_refund($1,$2,$3,$4,$5)", [operator, change, payment, yes, reason]);

  for (const yes of [true, false]) it(`support refunded 11.00 right after the price was lowered: nothing moves until Finance says that it was ${yes ? "" : "not "}for that`, async () => {
    const b = await paid(`other_refund_${yes}`), change = await opened(b, 3000);
    await f.refunded(b, b.payment, 1100, deps);
    await given(b);
    assert.deepEqual([await settle(b), await workOut(b), await owes(b), await f.planning(2, [b.payment], deps), await records(b)], ["held:other_refund_on_charge", "held:other_refund_on_charge", "other_refund_on_charge", ["change_not_settled"], []]);
    assert.deepEqual(await Promise.all(([[f.fin2, change, b.payment], [fin, change, b.payment, "no"], [fin, randomUUID(), b.payment], [fin, change, randomUUID()]] as [string, string, string, string?][]).map(async ([who, c, p, why]) => (await covers(who, c, p, yes, why))["refused"])), ["not_a_finance_operator", "invalid_request", "not_found", "not_found"]);
    await covers(fin, change, b.payment, !yes);
    const word = await covers(fin, change, b.payment, yes);
    assert.deepEqual([word["replayed"], await covers(fin, change, b.payment, yes), await owes(b)], [false, { decisionId: word["decisionId"], replayed: true }, "out_of_date"], "the last word counts");
    await done(b);
    assert.deepEqual([(await records(b)).map((x) => [x["refund"], x["covered"]]), (await charges(b)).map((c) => c["back"]), asked(b), await owes(b)], [[[1100, yes ? word["decisionId"] : null]], [yes ? 1100 : 2200], yes ? 1 : 2, [0, 0]]);
    assert.deepEqual([await covers(fin, change, b.payment, !yes), await payout(b)], [{ refused: "carried_out_already" }, yes ? 2700 : 1800]);
  });

  it("a part of the payment was lost in a dispute: nothing moves until Finance says that it was for the lower price, and then the Buddy is paid for that price", async () => {
    const b = await paid("partly_lost"), change = await opened(b, 3000);
    const { dispute, closes } = await f.disputed(b.payment, 1100);
    assert.equal(await settle(b), "held:charge_disputed");
    await closes("lost", 1);
    await given(b);
    assert.deepEqual([await settle(b), await workOut(b), await owes(b), await f.planning(2, [b.payment], deps), asked(b)], ["held:other_refund_on_charge", "held:other_refund_on_charge", "other_refund_on_charge", ["change_not_settled"], 0]);
    const word = await covers(fin, change, b.payment, true);
    await done(b);
    assert.deepEqual([(await records(b)).map((x) => [x["refund"], x["covered"]]), await owes(b), asked(b), await payout(b)], [[[1100, word["decisionId"]]], [0, 0], 0, 2700]);
    // Another word on that dispute ends the answer at once.
    await w.db.query("UPDATE public.rent_buddy_booking_payments SET disputes=jsonb_set(disputes,ARRAY[$2,'reconcile'],(disputes->$2->'accepted')||'{\"state\":\"won\",\"reason\":\"outcome_changed\"}') WHERE id=$1", [b.payment, dispute]);
    assert.deepEqual([await owes(b), await workOut(b)], ["out_of_date", "held:charge_disputed"]);
  });

  it("nobody decides about a booking of their own, neither what was delivered nor what other money was for", async () => {
    const b = await paid("own_change"), change = await opened(b, 3000);
    await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [b.user]);
    try {
      const delivery = await w.one<Json>("SELECT public.rab_decide_delivery($1,$2,1000,'verified_time','case-7',false,$3)", [b.user, change, WHY]);
      assert.deepEqual([await covers(b.user, change, b.payment, true), delivery], [{ refused: "own_booking" }, { refused: "own_booking" }]);
    } finally { await w.db.query("DELETE FROM public.rab_finance_operators WHERE user_id=$1", [b.user]); }
  });

  it("only what Finance said last is recorded, a covered change has no refund of its own, and there is nothing to say about a higher price", async () => {
    const b = await paid("cover_guards"), change = await opened(b, 3000), key = `rab-refund:${b.payment}:price_reduced:req:change/${change}`;
    const row = (coveredBy: string | null) => raised(w.db.query("SELECT public.rab_record_change_adjustments($1,$2,NULL)", [b.booking, JSON.stringify([{ changeId: change, paymentId: b.payment, request: key, reason: "price_reduced", initiator: "buddy", originalServiceMinor: 4000, previousServiceMinor: 4000,
      revisedServiceMinor: 3000, currency: "USD", serviceMinor: 1000, taxMinor: 100, tipMinor: 0, refundMinor: 1100, commissionMinor: 100, platformTaxMinor: 100, consent: { party: "buddy", revision: 1 }, delivery: "not_started", coveredBy }])]));
    const first = (await covers(fin, change, b.payment, true))["decisionId"];
    assert.equal(await row(null), "adjustment_differs_from_decision");
    const no = (await covers(fin, change, b.payment, false))["decisionId"];
    assert.deepEqual([await row(first), await row(no)], ["adjustment_differs_from_decision", "adjustment_differs_from_decision"]);
    const last = (await covers(fin, change, b.payment, true))["decisionId"];
    assert.deepEqual([await row(randomUUID()), await row(last)], ["adjustment_differs_from_decision", "allowed"]);
    assert.equal(await raised(w.db.query("INSERT INTO public.rent_buddy_payment_refunds(id,booking_payment_id,idempotency_key,reason,amount_minor,currency,state,requested_by_role) VALUES(gen_random_uuid(),$1,$2,'price_reduced',1100,'USD','requested','system')", [b.payment, key])), "change_not_recorded");
    const up = await paid("cover_up"), higher = await accepted(up, 5000);
    assert.deepEqual([await covers(fin, higher, up.payment, true), await covers(fin, change, up.payment, true)], [{ refused: "nothing_to_decide" }, { refused: "not_found" }]);
    assert.notEqual(await raised(w.db.query("DELETE FROM public.rab_refund_covers WHERE id=$1", [last])), "allowed");
  });

  it("the refund of a lower price failed and Finance paid Ana by bank transfer: once she has it by a confirmed transfer, 5.00 more can be charged and the Buddy is paid for the lower price. Until then both wait", async () => {
    const b = await paid("closed_outside");
    await opened(b, 3000);
    await done(b);
    const [r] = await w.all<Json>("SELECT id, refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment]);
    sim.control.settleRefund(r!["refund_ref"], "failed");
    await f.deliver(deps);
    const change = await accepted(b, 3500);
    assert.deepEqual([await settle(b), await workOut(b), await owes(b)], ["held:refund_failed_before", "answered", [500, 1100]]);
    const closed = await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,1100,1100,$3)", [fin, r!["id"], WHY]);
    assert.equal(closed["refused"], undefined, JSON.stringify(closed));
    assert.deepEqual([await settle(b), await workOut(b), await owes(b), (await charges(b))[0]!["back"]], ["settled", "answered", [500, 1100], 0], "entered, and not confirmed: it is on its way");
    const sent = await f.transfer(r!["id"], 1100);
    assert.deepEqual([sent.httpStatus, await owes(b)], [200, "out_of_date"]);
    assert.deepEqual([await settle(b), await workOut(b), await owes(b), (await charges(b))[0]!["back"], (await refunds(b)).length], ["settled", "answered", [500, 0], 0, 1], "nothing is sent for it again");
    const more = await paysMore(b, change);
    await done(b);
    await given(b);
    // The bank sends it back: Ana is owed it again, and that payment waits. The further charge has nothing to do with it.
    await f.transferBack(String(sent.body["decisionId"]));
    assert.deepEqual([await f.planning(1, [b.payment, more], deps), await owes(b)], [["transfer_not_confirmed", null], [0, 1100]]);
    assert.equal((await f.transfer(r!["id"], 1100)).httpStatus, 200);
    await done(b);
    // 30.00 and 5.00 less 10% commission. The 11.00 on the Buddy's balance are not in it.
    assert.deepEqual([await payout(b), (await f.payoutRow((await f.payoutOf(more))!))["amount"]], [2700, 450]);
  });

  it("the refund of a lower price failed, Finance closed it as paid by transfer, and Stripe made it after all: it counts once. 5.00 more can be charged, no other refund can be named for that price, and the Buddy is paid for both", async () => {
    const b = await paid("closed_and_made"), lower = await opened(b, 3000);
    await done(b);
    const [r] = await w.all<Json>("SELECT id, refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment]);
    sim.control.settleRefund(r!["refund_ref"], "failed");
    await f.deliver(deps);
    const change = await accepted(b, 3500);
    assert.equal((await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,1100,1100,$3)", [fin, r!["id"], WHY]))["refused"], undefined);
    assert.deepEqual([await settle(b), await workOut(b), await owes(b)], ["settled", "answered", [500, 1100]], "nobody has confirmed the transfer");
    await new Promise((later) => setTimeout(later, 1001 - (Date.now() % 1000)));
    sim.control.settleRefund(r!["refund_ref"], "succeeded");
    await f.deliver(deps);
    assert.deepEqual([await settle(b), await workOut(b), await owes(b), (await charges(b))[0]!["back"], asked(b)], ["settled", "answered", [500, 0], 1100, 1]);
    assert.deepEqual(await covers(fin, lower, b.payment, true), { refused: "carried_out_already" }, "its own refund was made");
    const more = await paysMore(b, change);
    await done(b);
    assert.equal((await f.settledMade(r!["id"], 0)).httpStatus, 200);
    await done(b);
    assert.deepEqual([await owes(b), asked(b)], [[0, 0], 1], "Finance has looked, and no amount changes by that");
    await given(b);
    assert.deepEqual([await payout(b), await f.payoutOf(more)], [2700 + 450, await f.payoutOf(b.payment)], "in one payout");
  });

  const byStripe = async (refundRef: string, as: "failed" | "succeeded") => { await new Promise((later) => setTimeout(later, 1001 - (Date.now() % 1000))); sim.control.settleRefund(refundRef, as); await f.deliver(deps); };
  /** This refund of 11.00 fails, is paid by transfer, and is made after all: Ana has the 11.00 twice. Answers Finance's decision about it. */
  async function hadTwice(refund: Json, over: Json = {}): Promise<string> {
    await byStripe(refund["refund_ref"], "failed");
    assert.equal((await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,1100,1100,$3)", [fin, refund["id"], WHY]))["refused"], undefined);
    assert.equal((await f.transfer(refund["id"], 1100, over)).httpStatus, 200);
    await byStripe(refund["refund_ref"], "succeeded");
    const settled = await f.settledMade(refund["id"], 1100);
    assert.equal(settled.httpStatus, 200, JSON.stringify(settled.body));
    return String(settled.body["decisionId"]);
  }
  const lastRefund = async (b: Earned) => (await w.all<Json>("SELECT id, refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 ORDER BY created_at DESC, id LIMIT 1", [b.payment]))[0]!;

  it("Ana has the refund of a lower price twice, and then the bank turns it down as well: it is Finance's, and the sweep says so", async () => {
    const b = await paid("price_had_twice");
    await opened(b, 3000);
    await done(b);
    const refund = await lastRefund(b);
    await hadTwice(refund);
    assert.equal(await settle(b), "settled");
    await byStripe(refund["refund_ref"], "failed");
    const seen: unknown[] = [], before = asked(b);
    assert.equal(await settle(b), "held:refund_had_twice");
    await settleChangedBookings(deps, async (id, found) => { if (id === b.booking) seen.push(found.reason); });
    assert.deepEqual([[...new Set(seen)], asked(b)], [["refund_had_twice"], before]);
  });

  for (const how of ["the change is declined", "the price came down since"] as const) it(`all of the booking went back beside 11.00 that Ana had twice, and ${how}. When she returns the 11.00 it is Finance's, until support has sent the rest`, async () => {
    const declined = how.endsWith("declined"), b = await paid(`rest_missing_${declined}`), support = (amountMinor: number) => requestBookingRefund(deps, { bookingId: b.booking, paymentId: b.payment, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor, requestKey: `sent-${amountMinor}` });
    await f.refunded(b, b.payment, 1100, deps);
    const refund = await lastRefund(b), id = await hadTwice(refund);
    if (declined) assert.equal((await answered(b, await opened(b, 5000), "decline"))["state"], "declined");
    else {
      assert.equal((await requestBookingRefund(deps, { bookingId: b.booking, paymentId: b.payment, actorUserId: fin, actorIsAdmin: true, trigger: "safety_issue_upheld" })).httpStatus, 202);
      await f.deliver(deps);
      await opened(b, 3000);
    }
    await settle(b);
    await f.deliver(deps);
    assert.deepEqual([await settle(b), (await charges(b)).map((c) => c["back"]), asked(b)], ["settled", [3300], 2], f.trouble());
    assert.equal((await f.settledMade(refund["id"], 0, { closedBy: id })).httpStatus, 200);
    assert.deepEqual([await settle(b), await settle(b), asked(b)], ["held:refund_incomplete", "held:refund_incomplete", 2]);
    assert.equal((await support(1100)).httpStatus, 202);
    assert.match(await settle(b), /^waiting:|^settled$/);
    await f.deliver(deps);
    assert.deepEqual([await settle(b), (await charges(b)).map((c) => c["back"]), asked(b)], ["settled", [4400], 3], f.trouble());
  });

  for (const how of ["Ana returns them", "that transfer counts for another booking's refund"] as const) it(`everything went back beside 11.00 that Ana had twice, and Finance's answer said so. Then ${how}: the answer is out of date, the sweep finds the booking, and 11.00 are to go back`, async () => {
    const name = how.startsWith("Ana"), b = await paid(`basis_${name}`), listed = async () => (await w.all<Json>("SELECT public.rab_changed_bookings(NULL,500) AS id")).some((r) => r["id"] === b.booking);
    const toGoBack = () => w.one<number>("SELECT refund_minor::int FROM public.rab_finance_answers WHERE booking_id=$1", [b.booking]);
    await f.refunded(b, b.payment, 1100, deps);
    const refund = await lastRefund(b), id = await hadTwice(refund, { reference: `BASIS-${name}` });
    assert.equal((await answered(b, await opened(b, 5000), "decline"))["state"], "declined");
    await done(b);
    assert.deepEqual([await toGoBack(), (await charges(b)).map((c) => c["back"]), await listed()], [0, [3300], false], f.trouble());
    if (name) assert.equal((await f.settledMade(refund["id"], 0, { closedBy: id })).httpStatus, 200);
    else {
      const other = await paid("basis_other");
      await f.refunded(other, other.payment, 1100, deps);
      const theirs = await lastRefund(other);
      await byStripe(theirs["refund_ref"], "failed");
      assert.equal((await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,1100,1100,$3)", [fin, theirs["id"], WHY]))["refused"], undefined);
      const r = await f.transfer(theirs["id"], 1100, { reference: `BASIS-${name}` });
      assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
    }
    assert.deepEqual([await listed(), await workOut(b), await toGoBack(), await listed()], [true, "answered", 1100, true], f.trouble());
  });

  /** What the change gives back is on record, and then the database is down before the refund's own row is written. */
  async function recordedOnly(b: Earned): Promise<void> {
    await w.db.query("CREATE FUNCTION public.aa_down() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'down'; END $$");
    await w.db.query("CREATE TRIGGER aa_down BEFORE INSERT ON public.rent_buddy_payment_refunds FOR EACH ROW EXECUTE FUNCTION public.aa_down()");
    try { assert.match(await settle(b), /^waiting:/); } finally { await w.db.query("DROP FUNCTION public.aa_down() CASCADE"); }
    assert.deepEqual([(await records(b)).map((x) => x["covered"]), await refunds(b)], [[null], []]);
  }

  it("the refund of a lower price failed and Finance closed it without a payment. A confirmed transfer for another failed refund of that payment does not count for the lower price", async () => {
    const b = await paid("other_transfer");
    await opened(b, 3000);
    await done(b);
    const failed = async (key: string) => {
      const [r] = await w.all<Json>(`SELECT id, refund_ref, amount_minor::int AS minor FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 AND reason ${key} 'price_reduced'`, [b.payment]);
      sim.control.settleRefund(r!["refund_ref"], "failed");
      await f.deliver(deps);
      return r!;
    };
    const lower = await failed("="), closed = async (r: Json, outside: number) => assert.equal((await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,$3,$4,$5)", [fin, r["id"], r["minor"], outside, WHY]))["refused"], undefined);
    await closed(lower, 0);
    await f.refunded(b, b.payment, 1100, deps);
    const other = await failed("<>");
    await closed(other, 1100);
    assert.equal((await f.transfer(other["id"], 1100)).httpStatus, 200);
    await done(b);
    await given(b);
    assert.deepEqual([await f.planning(2, [b.payment], deps), await f.payoutOf(b.payment)], [["change_money_kept"], null], "Ana still has nothing for the lower price");
  });

  it("the refund of a lower price failed, Finance closed it, and support made another one in its place: the Buddy waits until Finance names it, and is then paid for the lower price", async () => {
    const b = await paid("made_instead"), change = await opened(b, 3000);
    await done(b);
    const [r] = await w.all<Json>("SELECT id, refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment]);
    assert.deepEqual(await covers(fin, change, b.payment, true), { refused: "carried_out_already" }, "its own refund stands");
    sim.control.settleRefund(r!["refund_ref"], "failed");
    await f.deliver(deps);
    assert.deepEqual(await covers(fin, change, b.payment, true), { refused: "carried_out_already" }, "that one is to be settled first");
    assert.equal((await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,1100,0,$3)", [fin, r!["id"], WHY]))["refused"], undefined);
    await f.refunded(b, b.payment, 1100, deps);
    await done(b);
    await given(b);
    assert.deepEqual(await f.planning(2, [b.payment], deps), ["change_money_kept"]);
    const word = await covers(fin, change, b.payment, true);
    assert.deepEqual([word["replayed"], await owes(b)], [false, "out_of_date"]);
    await done(b);
    assert.deepEqual([(await records(b)).map((x) => [x["refund"], x["covered"]]), (await charges(b))[0]!["back"], asked(b), await payout(b)], [[[1100, null]], 1100, 2, 2700], "the record stays as it was written");
  });

  for (const when of ["before its refund was asked for", "after Finance had closed its refund"] as const) it(`a part was lost in a dispute after the lower price had been recorded, ${when}: Finance says that it was for that, and nothing more is refunded`, async () => {
    const closed = when.startsWith("after"), b = await paid(`lost_later_${closed}`), change = await opened(b, 3000);
    if (closed) {
      await done(b);
      const [r] = await w.all<Json>("SELECT id, refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment]);
      sim.control.settleRefund(r!["refund_ref"], "failed");
      await f.deliver(deps);
      assert.equal((await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,1100,0,$3)", [fin, r!["id"], WHY]))["refused"], undefined);
    } else {
      await recordedOnly(b);
    }
    const tried = asked(b), { closes } = await f.disputed(b.payment, 1100);
    await closes("lost", 1);
    await given(b);
    assert.deepEqual([await settle(b), await f.planning(2, [b.payment], deps)], closed ? ["settled", ["change_money_kept"]] : ["held:other_refund_on_charge", ["change_not_settled"]]);
    assert.equal((await covers(fin, change, b.payment, true))["replayed"], false);
    // The database lets no refund for it out any more, also not one of a server that has not heard of it.
    const [own] = await records(b);
    assert.match(await raised(w.db.query("INSERT INTO public.rent_buddy_payment_refunds(id,booking_payment_id,idempotency_key,reason,amount_minor,currency,state,requested_by_role) VALUES(gen_random_uuid(),$1,$2,'price_reduced',1100,'USD','requested','system')", [b.payment, own!["request"]])), /change_not_recorded/);
    await done(b);
    assert.deepEqual([(await records(b)).map((x) => [x["refund"], x["covered"]]), asked(b), await owes(b)], [[[1100, null]], tried, [0, 0]]);
    assert.equal(await payout(b), 2700);
  });

  /** A refund of this change that was refused before it was sent. */
  const refusedOne = async (b: Earned) => w.one<string>(`INSERT INTO public.rent_buddy_payment_refunds(id,booking_payment_id,provider,idempotency_key,reason,amount_minor,currency,state,requested_by_role,refund_platform_fee)
    VALUES(gen_random_uuid(),$1,'stripe',$2,'price_reduced',1100,'USD','refused','admin',true) RETURNING id`, [b.payment, (await records(b))[0]!["request"]]);

  it("the change's own refund was refused, and Finance says that other money paid it: that one is not opened again, and whatever Stripe says about it is still recorded", async () => {
    const b = await paid("not_opened_again"), change = await opened(b, 3000);
    await recordedOnly(b);
    const id = await refusedOne(b);
    await f.refunded(b, b.payment, 1100, deps);
    assert.equal((await covers(fin, change, b.payment, true))["replayed"], false);
    const open = () => deps.store.updateRefund(id, { state: "requested", updatedAt: new Date().toISOString() }, { states: ["refused"], refundRef: null });
    assert.equal((await open()).ok, false);
    assert.match(f.trouble(), /change_not_recorded/);
    await done(b);
    assert.deepEqual([asked(b), (await charges(b))[0]!["back"], await owes(b)], [1, 1100, [0, 0]]);
    // It had been sent after all, and Stripe says so only now. The money moved, whatever Finance had said.
    const heard = await deps.store.updateRefund(id, { refundRef: "re_heard_late", state: "succeeded", amountMinor: 1000, lastSnapshot: { refundRef: "re_heard_late", state: "succeeded" } as never }, { states: ["pending", "refused", "requested"] });
    assert.deepEqual([heard, (await refunds(b)).find((r) => r["reason"] === "price_reduced")], [{ ok: true }, { reason: "price_reduced", state: "succeeded", amount: 1000, key: (await records(b))[0]!["request"] }], "also where the amount is not the one that was asked for");
    // Its terms are nobody's to change, before and after that.
    assert.match(await raised(w.db.query("UPDATE public.rent_buddy_payment_refunds SET idempotency_key=idempotency_key||'x' WHERE id=$1", [id])), /change_not_recorded/);
  });

  it("the change's own refund was refused and is opened again: Finance cannot say any more that other money paid it", async () => {
    const b = await paid("opened_again"), change = await opened(b, 3000);
    await recordedOnly(b);
    const id = await refusedOne(b);
    assert.deepEqual(await deps.store.updateRefund(id, { state: "requested", updatedAt: new Date().toISOString() }, { states: ["refused"], refundRef: null }), { ok: true }, f.trouble());
    assert.deepEqual(await covers(fin, change, b.payment, true), { refused: "carried_out_already" });
  });

  for (const how of ["asked for", "opened again after it was refused"] as const) it(`Finance says that other money paid the change while its own refund is being ${how}: one of the two counts, never both`, async () => {
    for (const first of ["the word", "the refund"] as const) {
      const again = how !== "asked for", b = await paid(`word_and_refund_${first.length}_${again}`), change = await opened(b, 3000);
      await recordedOnly(b);
      if (again) await refusedOne(b);
      const [own] = await records(b), one = new pg.Client({ connectionString: currentDatabaseUrl() }), two = new pg.Client({ connectionString: currentDatabaseUrl() });
      await one.connect(); await two.connect();
      const pid = (await two.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      const word = (c: typeof one) => c.query("SELECT public.rab_decide_other_refund($1,$2,$3,true,$4) AS said", [fin, change, b.payment, WHY]);
      const refund = (c: typeof one) => again ? c.query("UPDATE public.rent_buddy_payment_refunds SET state='requested' WHERE booking_payment_id=$1 AND state='refused'", [b.payment]) : c.query("INSERT INTO public.rent_buddy_payment_refunds(id,booking_payment_id,provider,idempotency_key,reason,amount_minor,currency,state,requested_by_role,refund_platform_fee) VALUES(gen_random_uuid(),$1,'stripe',$2,'price_reduced',1100,'USD','requested','admin',true)", [b.payment, own!["request"]]);
      try {
        await one.query("BEGIN");
        await (first === "the word" ? word : refund)(one);
        const second = raised((first === "the word" ? refund : word)(two).then((x) => { if (first !== "the word") assert.deepEqual(x.rows[0].said, { refused: "carried_out_already" }); return x; }));
        for (let n = 0; n < 200 && !(await w.one("SELECT wait_event_type='Lock' FROM pg_stat_activity WHERE pid=$1", [pid])); n++) await new Promise((next) => setTimeout(next, 20));
        assert.equal(await w.one("SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1", [pid]), "Lock", `${first} goes first, and the other one waits for it: ${await Promise.race([second, "still running"])}`);
        await one.query("COMMIT");
        assert.match(await second, first === "the word" ? /change_not_recorded/ : /allowed/, first);
      } finally { await one.end(); await two.end(); }
      assert.deepEqual([(await refunds(b)).map((r) => r["state"]), await w.one("SELECT count(*)::int FROM public.rab_refund_covers WHERE change_id=$1", [change])], first === "the word" ? [again ? ["refused"] : [], 1] : [["requested"], 0]);
    }
  });

  it("a refund of support that fails at the bank is owed: an attempt for the higher price is ended, and nothing more is charged before it has arrived", async () => {
    const b = await paid("goodwill_failed");
    await f.refunded(b, b.payment, 500, deps);
    const change = await accepted(b, 5000);
    await workOut(b);
    assert.deepEqual(await owes(b), [1000, 0]);
    const { id: extra } = await attempted(b, change);
    sim.control.settleRefund(await w.one<string>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment]), "failed");
    await f.deliver(deps);
    assert.deepEqual([await workOut(b), await owes(b)], ["answered", [1000, 500]]);
    assert.notEqual((await cleared(extra))["refused"], undefined);
    assert.equal(typeof (await authorized(b, change)), "string");
  });

  it("the booking is cancelled the ordinary way after a higher price was agreed: the old answer ends, and nothing is outstanding any more", async () => {
    const b = await paid("cancelled_after"), change = await accepted(b, 5000);
    await done(b);
    assert.deepEqual(await owes(b), [1000, 0]);
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled_by_buddy', cancelled_at=now() WHERE id=$1", [b.booking]);
    assert.deepEqual([await owes(b), await workOut(b), await owes(b)], ["out_of_date", "answered", [0, 0]]);
    assert.equal(typeof (await authorized(b, change)), "string");
  });

  // ── the payout ─────────────────────────────────────────────────────────────

  const mark = (id: string) => raised(w.db.query("UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded', updated_at=now() WHERE id=$1", [id]));

  it("a server that knows nothing of the changes cannot pay for the old price: the database refuses its mark, and the plan is taken back", async () => {
    const b = await paid("older_server");
    await opened(b, 3000);
    await given(b);
    assert.deepEqual(await f.planning(2, [b.payment], f.deps), [null]);
    const first = (await f.payoutOf(b.payment))!, requests = sim.requests.length;
    assert.deepEqual([await mark(first), await f.send(first, f.deps), (await f.payoutRow(first))["state"], await f.payoutOf(b.payment)], ["finance_answer_required", "finance_answer_required", "carried_forward", null], f.trouble());
    assert.deepEqual(await f.planning(2, [b.payment], f.deps), [null]);
    const planned = (await f.payoutOf(b.payment))!;
    assert.equal(sim.requests.slice(requests).filter((r) => r.path === "/v1/payouts").length, 0);
    // An answer that is up to date and does not name the charge is no leave either.
    assert.deepEqual([await workOut(b), await owes(b), await mark(planned)], ["answered", [0, 1100], "finance_answer_required"]);
    // This one sees what is owed, takes the plan back, and pays for the new price once Ana has her money.
    assert.deepEqual([await f.send(planned, deps), await f.payoutOf(b.payment)], ["change_not_settled", null]);
    await done(b);
    assert.deepEqual(await f.planning(1, [b.payment], f.deps), [null]);
    const next = (await f.payoutOf(b.payment))!;
    assert.equal((await f.payoutRow(next))["amount"], 2700);
    // Something moved since the answer, so there is none, also for a server that has just read everything.
    await w.db.query("UPDATE public.rent_buddy_bookings SET payment_mode='deposit_plus_cash' WHERE id=$1", [b.booking]);
    assert.deepEqual([await owes(b), await mark(next)], ["out_of_date", "finance_answer_required"]);
    await w.db.query("UPDATE public.rent_buddy_bookings SET payment_mode='full_in_app' WHERE id=$1", [b.booking]);
    await opened(await paid("another_booking"), 3000);
    assert.equal(await mark(next), "allowed", "another booking's change is not in the way");
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET failure_code=NULL WHERE id=$1", [next]);
    // This server works it out anew before it sends the payout.
    await w.db.query("DELETE FROM public.rab_finance_answers WHERE booking_id=$1", [b.booking]);
    assert.deepEqual([await mark(next), await f.send(next, deps), await owes(b)], ["finance_answer_required", "requested", [0, 0]], f.trouble());
  });

  it("the taxes cannot be asked for, so nobody knows what a changed booking owes: that booking waits, and the Buddy is paid for the other one", async () => {
    const b = await paid("one_waits");
    await opened(b, 3000);
    await done(b);
    await given(b);
    const other = await f.another(b, deps);
    await given(other);
    const down: PaymentSliceDeps = { ...deps, tax: { ...deps.tax, computeTax: async () => ({ status: "unavailable", reason: "tax_provider_down", retriable: true }) as never } };
    assert.deepEqual(await f.planning(2, [b.payment, other.payment], down), ["change_not_settled", null]);
    const planned = (await f.payoutOf(other.payment))!;
    assert.deepEqual([await f.payoutOf(b.payment), await f.send(planned, down), (await f.payoutRow(planned))["amount"]], [null, "requested", NET]);
    assert.deepEqual([await f.planning(1, [b.payment], deps), (await f.payoutRow((await f.payoutOf(b.payment))!))["amount"]], [[null], 2700]);
  });

  it("a booking that never changed, and one whose request changed nothing, are paid out without an answer of Finance, whichever server sends it", async () => {
    const never = await paid("never_changed"), asks = await paid("only_asked"), change = await opened(asks, 6000, { by: "traveller" });
    assert.equal((await answered(asks, change, "decline"))["state"], "restored");
    for (const [b, by] of [[never, f.deps], [asks, deps]] as const) {
      await given(b);
      assert.deepEqual(await f.planning(2, [b.payment], by), [null]);
      assert.equal(await f.send((await f.payoutOf(b.payment))!, by), "requested", f.trouble());
      assert.equal(await w.one("SELECT count(*)::int FROM public.rab_finance_answers WHERE booking_id=$1", [b.booking]), 0);
    }
  });

  it("the first charge is lost in a dispute, and only that one: the Buddy is paid for the other one, whatever the dispute does to the answer", async () => {
    const b = await paid("one_of_two"), change = await accepted(b, 5000);
    await done(b);
    const extra = await paysMore(b, change);
    await done(b);
    await given(b);
    const { closes } = await f.disputed(b.payment);
    await closes("lost", 1);
    const [, reason] = await f.planning(2, [b.payment, extra], deps), id = (await f.payoutOf(extra))!;
    assert.equal(reason, null);
    assert.deepEqual([await workOut(b), await f.send(id, deps), (await f.payoutRow(id))["state"]], ["held:charge_disputed", "requested", "requested"], f.trouble());
  });

  // ── a change that ends the booking ─────────────────────────────────────────

  for (const [how, by, reason] of [["declined", "buddy", "provider_cancelled"], ["expired", "platform", "service_unavailable"]] as const) it(`an imposed change is ${how}: everything goes back once, with its reason and its parts`, async () => {
    const b = await paid(`ended_${how}`), change = await opened(b, 5000, { by, seconds: how === "expired" ? 1 : 600 });
    if (how === "declined") assert.equal((await answered(b, change, "decline"))["state"], "declined");
    else { await new Promise((r) => setTimeout(r, 1_100)); await w.one("SELECT public.rab_material_change_expire_due()"); }
    await Promise.all([settle(b), settle(b)]);
    await done(b);
    assert.deepEqual((await records(b)).map(({ seq: _s, request, ...r }) => [request, r]), [[`rab-refund:${b.payment}:${reason}:full`, { change_id: change, payment_id: b.payment, reason: how === "declined" ? "material_change_declined" : "reconfirmation_expired", initiator: by,
      original: 4000, was: 4000, becomes: 4000, service: 4000, tax: 400, tip: 0, refund: 4400, commission: 400, platform_tax: 400, consent: null, delivery: "not_started", covered: null }]]);
    assert.deepEqual([(await refunds(b)).map((r) => [r["reason"], r["state"]]), await charges(b), await owes(b), await f.payable(b)], [[[reason, "succeeded"]], [{ class: "original", took: 4400, back: 4400 }], null, 0]);
    assert.equal(await w.one("SELECT count(*)::int FROM public.rab_changed_bookings(NULL,500) x WHERE x=$1", [b.booking]), 0, "and the sweep is done with it");
  });

  for (const [by, reason] of [["buddy", "provider_cancelled"], ["platform", "service_unavailable"]] as const) it(`Ana asked for a change herself, the ${by} imposed another one and took it back, and she cancels: she keeps the full refund, for the party that had imposed`, async () => {
    const b = await paid(`handed_back_${by}`), change = await opened(b, 6000, { by: "traveller" });
    assert.deepEqual([await opened(b, 6500, { by }), await opened(b, 6000, { by })], [change, change], "more is asked of her, and then what she had asked for");
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler', cancelled_at=now() WHERE id=$1", [b.booking]);
    assert.deepEqual(await w.all("SELECT outcome, initiator, refund_scope AS scope, refund_reason AS reason FROM public.rab_material_changes WHERE id=$1", [change]), [{ outcome: "declined", initiator: "traveller", scope: "full", reason }]);
    await done(b);
    assert.deepEqual([(await records(b)).map((x) => [x["request"], x["initiator"], x["refund"]]), (await charges(b)).map((c) => c["back"]), asked(b), await f.payable(b)], [[[`rab-refund:${b.payment}:${reason}:full`, "traveller", 4400]], [4400], 1, 0]);
  });

  it("the Buddy imposed another change on her request and went back to the price in force, which ended that window: she cancels before the service and keeps the full refund", async () => {
    const b = await paid("kept_after_the_window"), change = await opened(b, 6000, { by: "traveller" });
    assert.deepEqual([await opened(b, 6500), await opened(b, 4000)], [change, change]);
    assert.deepEqual([await w.one("SELECT outcome FROM public.rab_material_changes WHERE id=$1", [change]), await settle(b), await owes(b)], ["restored", "settled", null], "the booking stands as it was paid");
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler', cancelled_at=now() WHERE id=$1", [b.booking]);
    await done(b);
    const [own] = await w.all<Json>("SELECT id, outcome, initiator, kept_from FROM public.rab_material_changes WHERE booking_id=$1 ORDER BY seq DESC LIMIT 1", [b.booking]);
    assert.deepEqual([own!["outcome"], own!["initiator"], own!["kept_from"]], ["declined", "buddy", change]);
    assert.deepEqual([(await records(b)).map((x) => [x["change_id"], x["request"], x["refund"]]), (await charges(b)).map((c) => c["back"]), asked(b), await f.payable(b)], [[[own!["id"], `rab-refund:${b.payment}:provider_cancelled:full`, 4400]], [4400], 1, 0]);
  });

  it("the same, and the start is only known to within a day: she cancels inside that time, it waits for Finance, and can be settled after that", async () => {
    const b = await paid("kept_without_a_start"), change = await opened(b, 6000, { by: "traveller", seconds: 1 });
    assert.deepEqual([await opened(b, 6500, { seconds: 1 }), await opened(b, 6000, { seconds: 1 })], [change, change]);
    await new Promise((r) => setTimeout(r, 1_100));
    // A booking has a date and no zone: it is today somewhere from 14 hours before to 12 hours after this day in UTC.
    await w.db.query("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.rent_buddy_bookings SET rab_starts_at=NULL, booking_date=(now() AT TIME ZONE 'UTC')::date, start_time=NULL WHERE id='" + b.booking + "'; COMMIT");
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler', cancelled_at=now() WHERE id=$1", [b.booking]);
    assert.deepEqual(await w.all("SELECT outcome, initiator, refund_scope AS scope, refund_reason AS reason, delivery FROM public.rab_material_changes WHERE id=$1", [change]), [{ outcome: "needs_review", initiator: "traveller", scope: "review", reason: "provider_cancelled", delivery: "unknown" }]);
    assert.deepEqual([await settle(b), asked(b)], ["held:delivery_unknown", 0]);
    assert.equal((await deliveredBy(fin, change, 0))["replayed"], false);
    await done(b);
    assert.deepEqual([(await records(b)).map((x) => [x["request"], x["initiator"], x["refund"]]), await f.payable(b)], [[[`rab-refund:${b.payment}:provider_cancelled:full`, "traveller", 4400]], 0]);
  });

  /** The service began although a change was open: a server from before the rule let it. Then the window ran out. */
  async function begun(name: string): Promise<{ b: Earned; change: string }> {
    const b = await paid(name), change = await opened(b, 5000, { seconds: 1 });
    assert.notEqual(await raised(w.db.query("UPDATE public.rent_buddy_bookings SET status='in_progress' WHERE id=$1", [b.booking])), "allowed", "the rule itself");
    await w.db.query("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.rent_buddy_bookings SET status='in_progress' WHERE id='" + b.booking + "'; COMMIT");
    await new Promise((r) => setTimeout(r, 1_100));
    await w.one("SELECT public.rab_material_change_expire_due()");
    assert.deepEqual(await w.all("SELECT outcome, delivery FROM public.rab_material_changes WHERE id=$1", [change]), [{ outcome: "needs_review", delivery: "started" }]);
    return { b, change };
  }
  const deliveredBy = (operator: string, change: string, minor: number, over: Json = {}) => {
    const a = { basis: "verified_time", reference: "case 7", conduct: false, reason: WHY, ...over };
    return w.one<Json>("SELECT public.rab_decide_delivery($1,$2,$3,$4,$5,$6,$7)", [operator, change, minor, a["basis"], a["reference"], a["conduct"], a["reason"]]);
  };

  it("the service had begun: nothing happens until Finance says how much was given, then Ana gets everything back and Portava owes the Buddy the delivered part", async () => {
    const { b, change } = await begun("part_given");
    assert.match(await settle(b), /^held:/);
    assert.deepEqual([await records(b), asked(b)], [[], 0], "never taken for wholly undelivered");
    const refusals = [[f.fin2, change, 1500], [fin, change, -1], [fin, change, 1500, { basis: "guess" }], [fin, change, 1500, { reference: " " }], [fin, change, 1500, { reason: "no" }], [fin, randomUUID(), 1500], [fin, change, 4001]] as [string, string, number, Json?][];
    assert.deepEqual(await Promise.all(refusals.map(async (r) => (await deliveredBy(...r))["refused"])), ["not_a_finance_operator", "invalid_request", "invalid_request", "invalid_request", "invalid_request", "not_found", "more_than_the_price"]);
    await deliveredBy(fin, change, 1000);
    const decision = await deliveredBy(fin, change, 1500), same = await deliveredBy(fin, change, 1500);
    assert.deepEqual([decision["replayed"], same], [false, { decisionId: decision["decisionId"], replayed: true }], "the last one counts");
    await done(b);
    assert.deepEqual([(await records(b)).map((r) => [r["refund"], r["delivery"]]), await charges(b), await f.payable(b)], [[[4400, "started"]], [{ class: "original", took: 4400, back: 4400 }], 0]);
    assert.deepEqual(await w.all("SELECT change_id, decision_id, delivered_minor::int AS given, undelivered_minor::int AS rest, commission_minor::int AS commission, pay_minor::int AS pay, currency FROM public.rab_delivered_pay WHERE booking_id=$1", [b.booking]),
      [{ change_id: change, decision_id: decision["decisionId"], given: 1500, rest: 2500, commission: 150, pay: 1350, currency: "USD" }]);
    assert.deepEqual([(await deliveredBy(fin, change, 2000))["refused"], await settle(b)], ["carried_out_already", "settled"], "what was carried out is not decided again");
  });

  it("Ana declined, and nobody knows whether the service had begun: Finance says that nothing was given, and everything goes back", async () => {
    const b = await paid("declined_without_a_start"), change = await opened(b, 5000);
    // Model a legacy change without a known start. The decision reads the
    // latest step, while the original change retains its own snapshot.
    await w.db.query("BEGIN; SET LOCAL session_replication_role=replica");
    try {
      await w.db.query("UPDATE public.rab_material_changes SET starts_at=NULL WHERE id=$1", [change]);
      const steps = await w.db.query("UPDATE public.rab_material_change_steps SET effective_start=NULL WHERE change_id=$1 RETURNING step_no", [change]);
      assert.equal(steps.rowCount, 1);
      await w.db.query("COMMIT");
    } catch (error) {
      await w.db.query("ROLLBACK");
      throw error;
    }
    assert.equal((await answered(b, change, "decline"))["state"], "declined");
    assert.deepEqual(await w.all("SELECT outcome, delivery FROM public.rab_material_changes WHERE id=$1", [change]), [{ outcome: "declined", delivery: "unknown" }]);
    assert.deepEqual([await settle(b), asked(b)], ["held:delivery_unknown", 0]);
    await deliveredBy(fin, change, 0);
    await done(b);
    assert.deepEqual([(await records(b)).map((x) => [x["refund"], x["delivery"]]), await f.payable(b)], [[[4400, "unknown"]], 0]);
  });

  it("the time to answer ended at the moment the service was to begin: it had not begun, and everything goes back by itself", async () => {
    const b = await paid("ended_at_the_start"), change = await opened(b, 5000, { seconds: 1 });
    await w.db.query("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.rab_material_changes SET starts_at=deadline WHERE id='" + change + "'; UPDATE public.rab_material_change_steps SET effective_start=(SELECT c.deadline FROM public.rab_material_changes c WHERE c.id=change_id) WHERE change_id='" + change + "'; COMMIT");
    await new Promise((r) => setTimeout(r, 1_100));
    await w.one("SELECT public.rab_material_change_expire_due()");
    await done(b);
    assert.deepEqual([(await records(b)).map((x) => [x["refund"], x["delivery"]]), asked(b), await f.payable(b)], [[[4400, "not_started"]], 1, 0]);
  });

  it("a delivery decision is asked for only where something was given, and one that waits for a conduct review pays nothing", async () => {
    const b = await paid("not_begun"), change = await opened(b, 5000);
    await answered(b, change, "decline");
    assert.equal((await deliveredBy(fin, change, 1500))["refused"], "nothing_to_decide");
    const { b: c, change: under } = await begun("conduct");
    await deliveredBy(fin, under, 1500, { conduct: true });
    await settle(c);
    assert.equal(await w.one("SELECT count(*)::int FROM public.rab_delivered_pay WHERE booking_id=$1", [c.booking]), 0);
    const owed = (delivered: number) => raised(w.db.query("INSERT INTO public.rab_delivered_pay(booking_id,change_id,decision_id,delivered_minor,undelivered_minor,commission_minor,pay_minor,currency) SELECT $1,$2,id,$3::bigint,4000-$3::bigint,0,$3::bigint,'USD' FROM public.rab_delivery_decisions WHERE change_id=$2 ORDER BY seq DESC LIMIT 1", [c.booking, under, delivered]));
    assert.equal(await owed(1500), "delivered_pay_without_decision", "nor does the database keep any for it");
  });

  // ── the answer, and what it rests on ───────────────────────────────────────

  it("something changes while the answer is worked out: it is worked out again, and an old one is never written", async () => {
    const b = await paid("moved"), records0 = deps.obligations!;
    await opened(b, 3000);
    await done(b);
    const before = await obligation(b);
    let moved = 0;
    const racing: PaymentSliceDeps = { ...deps, obligations: { ...records0, record: async (...args) => { if (moved++ === 0) await opened(b, 2500); return records0.record(...args); } } };
    assert.equal(await workOut(b, racing), "answered");
    assert.deepEqual([moved, await owes(b), (await obligation(b))["obligation"] === before["obligation"]], [2, [0, 550], false], "the second look saw the new price");
    const restless: PaymentSliceDeps = { ...deps, obligations: { ...records0, record: async (...args) => { await opened(b, 2500 - 100 * ++moved); return records0.record(...args); } } };
    assert.deepEqual([await workOut(b, restless), await owes(b)], ["waiting:changed_since", "out_of_date"], "it gives up, and nothing can be charged meanwhile");
    await done(b);
  });

  it("a refund for a lower price exists only for a record of it, for that amount and under its key; a record has to fit the change and the charge", async () => {
    const b = await paid("guards"), other = await paid("guards_other"), change = await opened(b, 3000), key = `rab-refund:${b.payment}:price_reduced:req:change/${change}`;
    const row = (over: Json = {}) => ({ changeId: change, paymentId: b.payment, request: key, reason: "price_reduced", initiator: "buddy", originalServiceMinor: 4000, previousServiceMinor: 4000, revisedServiceMinor: 3000, currency: "USD",
      serviceMinor: 1000, taxMinor: 100, tipMinor: 0, refundMinor: 1100, commissionMinor: 100, platformTaxMinor: 100, consent: { party: "buddy", revision: 1 }, delivery: "not_started", ...over });
    const record = (over: Json = {}, booking = b.booking, more: Json[] = []) => raised(w.db.query("SELECT public.rab_record_change_adjustments($1,$2,NULL)", [booking, JSON.stringify([row(over), ...more])]));
    const cases: [RegExp, Json, string?][] = [
      [/adjustment_of_another_booking/, {}, other.booking], [/adjustment_of_another_booking|rca_request/, { paymentId: other.payment }], [/adjustment_of_another_booking/, { currency: "EUR" }],
      [/adjustment_differs_from_change/, { previousServiceMinor: 3900 }], [/adjustment_differs_from_change/, { revisedServiceMinor: 2900 }], [/adjustment_differs_from_change/, { initiator: "platform" }],
      [/adjustment_differs_from_change/, { reason: "material_change_declined", request: `rab-refund:${b.payment}:provider_cancelled:full`, revisedServiceMinor: 4000 }],
      [/adjustment_exceeds_charge/, { serviceMinor: 4001, refundMinor: 4101 }], [/adjustment_exceeds_charge/, { taxMinor: 401, refundMinor: 1401 }], [/adjustment_exceeds_charge/, { commissionMinor: 401 }],
      [/rca_refund/, { refundMinor: 1000 }], [/rca_request/, { request: `${key}x` }], [/adjustment_exceeds_charge/, { tipMinor: 1, refundMinor: 1101 }], [/adjustment_exceeds_charge|rca_fee/, { commissionMinor: 1001 }], [/adjustment_differs_from_change/, { initiator: "somebody" }],
    ];
    for (const [why, over, booking] of cases) assert.match(await record(over, booking), why, JSON.stringify(over));
    // As the store writes one, before there is a record.
    const refund = (amount: number, k = key) => raised(w.db.query("INSERT INTO public.rent_buddy_payment_refunds(id,booking_payment_id,idempotency_key,reason,amount_minor,currency,state,requested_by_role) VALUES(gen_random_uuid(),$1,$2,'price_reduced',$3,'USD','requested','system')", [b.payment, k, amount]));
    assert.equal(await refund(1100), "change_not_recorded");
    assert.match(await record({}, b.booking, [row()]), /rab_change_adjustments/, "all of one call or nothing");
    assert.deepEqual(await records(b), []);
    assert.equal(await record(), "allowed");
    assert.match(await record(), /rab_change_adjustments/, "and once");
    assert.deepEqual([await refund(1099), await refund(1100, `${key}:other`), await refund(1100, key.replace(change, randomUUID()))], ["change_not_recorded", "change_not_recorded", "change_not_recorded"]);
    for (const t of ["rab_change_adjustments", "rab_delivery_decisions", "rab_delivered_pay", "rab_finance_obligations"]) assert.notEqual(await raised(w.db.query(`TRUNCATE public.${t} CASCADE`)), "allowed", t);
    for (const sql of ["UPDATE public.rab_change_adjustments SET refund_minor=refund_minor WHERE change_id=$1", "DELETE FROM public.rab_change_adjustments WHERE change_id=$1"]) assert.notEqual(await raised(w.db.query(sql, [change])), "allowed", sql);
    await done(b);
    assert.deepEqual([(await charges(b))[0]!["back"], asked(b)], [1100, 1], "and the program goes on from that record");
  });

  it("nobody but the server's role reads any of it, and nobody writes the tables directly", async () => {
    const tables = ["rab_change_adjustments", "rab_delivery_decisions", "rab_delivered_pay", "rab_finance_obligations", "rab_finance_answers", "rab_refund_covers"];
    for (const t of tables) for (const role of ["anon", "authenticated", "service_role"]) {
      const may = await w.all<Json>("SELECT has_table_privilege($1,$2,'SELECT') AS read, has_table_privilege($1,$2,'INSERT,UPDATE,DELETE,TRUNCATE') AS write", [role, `public.${t}`]);
      assert.deepEqual(may, [{ read: role === "service_role", write: false }], `${role} ${t}`);
      assert.equal(await w.one("SELECT relrowsecurity FROM pg_class WHERE oid=$1::regclass", [`public.${t}`]), true);
    }
    const functions = await w.all<Json>(`SELECT p.oid::regprocedure::text AS f, has_function_privilege('anon',p.oid,'EXECUTE') AS anon, has_function_privilege('authenticated',p.oid,'EXECUTE') AS signed_in, has_function_privilege('service_role',p.oid,'EXECUTE') AS server
      FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY($1) ORDER BY 1`, [["rab_change_adjustment_check", "rab_delivered_pay_check", "rab_record_change_adjustments", "rab_decide_delivery", "rab_last_price_change", "rab_finance_basis", "rab_record_finance_answer", "rab_finance_obligation", "rab_changed_bookings", "rab_price_refund_guard", "rab_decide_other_refund", "rab_booking_changed", "rab_change_payout_guard"]]);
    assert.equal(functions.length, 13);
    assert.deepEqual(functions.filter((x) => x["anon"] || x["signed_in"]), []);
    assert.deepEqual(functions.filter((x) => !x["server"]).map((x) => String(x["f"]).split("(")[0]).sort(), ["rab_booking_changed", "rab_change_adjustment_check", "rab_change_payout_guard", "rab_delivered_pay_check", "rab_last_price_change", "rab_price_refund_guard"]);
  });
});
