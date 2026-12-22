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

import { workOutObligation } from "../../services/payments/bookingPayments/changeObligation.ts";
import { settleBookingChanges, settleChangedBookings } from "../../services/payments/bookingPayments/changeRefunds.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { resolveDuplicatePayment, supabaseDuplicateFinance } from "../../services/payments/bookingPayments/duplicateResolution.ts";
import { repeatRefund } from "../../services/payments/bookingPayments/refunds.ts";
import type { StripeSimulator } from "../helpers/stripeSimulator.ts";
import { NET, financeProposalWorld, raised, type Earned, type FinanceWorld } from "./financeProposalWorld.ts";
import { HAVE_DB } from "./localDb.ts";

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
    a.refund_minor::int AS refund, a.commission_minor::int AS commission, a.platform_tax_minor::int AS platform_tax, a.consent_party AS consent, a.delivery FROM public.rab_change_adjustments a JOIN public.rab_material_changes c ON c.id=a.change_id WHERE a.booking_id=$1 ORDER BY c.seq, a.payment_id`, [b.booking]);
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
      service, tax: service / 10, tip: 0, refund: service * 11 / 10, commission: service / 10, platform_tax: service / 10, consent: "buddy", delivery: "not_started" });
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

  // ── a change that ends the booking ─────────────────────────────────────────

  for (const [how, by, reason] of [["declined", "buddy", "provider_cancelled"], ["expired", "platform", "service_unavailable"]] as const) it(`an imposed change is ${how}: everything goes back once, with its reason and its parts`, async () => {
    const b = await paid(`ended_${how}`), change = await opened(b, 5000, { by, seconds: how === "expired" ? 1 : 600 });
    if (how === "declined") assert.equal((await answered(b, change, "decline"))["state"], "declined");
    else { await new Promise((r) => setTimeout(r, 1_100)); await w.one("SELECT public.rab_material_change_expire_due()"); }
    await Promise.all([settle(b), settle(b)]);
    await done(b);
    assert.deepEqual((await records(b)).map(({ seq: _s, request, ...r }) => [request, r]), [[`rab-refund:${b.payment}:${reason}:full`, { change_id: change, payment_id: b.payment, reason: how === "declined" ? "material_change_declined" : "reconfirmation_expired", initiator: by,
      original: 4000, was: 4000, becomes: 4000, service: 4000, tax: 400, tip: 0, refund: 4400, commission: 400, platform_tax: 400, consent: null, delivery: "not_started" }]]);
    assert.deepEqual([(await refunds(b)).map((r) => [r["reason"], r["state"]]), await charges(b), await owes(b), await f.payable(b)], [[[reason, "succeeded"]], [{ class: "original", took: 4400, back: 4400 }], null, 0]);
    assert.equal(await w.one("SELECT count(*)::int FROM public.rab_changed_bookings(NULL,500) x WHERE x=$1", [b.booking]), 0, "and the sweep is done with it");
  });

  it("Ana cancels after the Buddy handed the open question back: nobody knows which refund their screen promised, so nothing goes back by itself and a person decides", async () => {
    const b = await paid("handed_back"), change = await opened(b, 6000, { by: "traveller" });
    assert.deepEqual([await opened(b, 6500), await opened(b, 6000)], [change, change], "the Buddy asks for more, and goes back to what Ana had asked for");
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler', cancelled_at=now() WHERE id=$1", [b.booking]);
    assert.deepEqual(await w.all("SELECT outcome, initiator, booking_status_after AS status, delivery FROM public.rab_material_changes WHERE id=$1", [change]), [{ outcome: "needs_review", initiator: "traveller", status: "cancelled_by_traveler", delivery: "not_started" }]);
    assert.deepEqual([await settle(b), await workOut(b), await deliveredBy(fin, change, 0), await records(b), asked(b)], ["held:refund_basis_undecided", "held:refund_basis_undecided", { refused: "nothing_to_decide" }, [], 0]);
    assert.deepEqual([await owes(b), await f.payable(b)], [null, NET], "no price was decided, so there is none to charge");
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
    const tables = ["rab_change_adjustments", "rab_delivery_decisions", "rab_delivered_pay", "rab_finance_obligations", "rab_finance_answers"];
    for (const t of tables) for (const role of ["anon", "authenticated", "service_role"]) {
      const may = await w.all<Json>("SELECT has_table_privilege($1,$2,'SELECT') AS read, has_table_privilege($1,$2,'INSERT,UPDATE,DELETE,TRUNCATE') AS write", [role, `public.${t}`]);
      assert.deepEqual(may, [{ read: role === "service_role", write: false }], `${role} ${t}`);
      assert.equal(await w.one("SELECT relrowsecurity FROM pg_class WHERE oid=$1::regclass", [`public.${t}`]), true);
    }
    const functions = await w.all<Json>(`SELECT p.oid::regprocedure::text AS f, has_function_privilege('anon',p.oid,'EXECUTE') AS anon, has_function_privilege('authenticated',p.oid,'EXECUTE') AS signed_in, has_function_privilege('service_role',p.oid,'EXECUTE') AS server
      FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY($1) ORDER BY 1`, [["rab_change_adjustment_check", "rab_delivered_pay_check", "rab_record_change_adjustments", "rab_decide_delivery", "rab_last_price_change", "rab_finance_basis", "rab_record_finance_answer", "rab_finance_obligation", "rab_changed_bookings", "rab_price_refund_guard"]]);
    assert.equal(functions.length, 10);
    assert.deepEqual(functions.filter((x) => x["anon"] || x["signed_in"]), []);
    assert.deepEqual(functions.filter((x) => !x["server"]).map((x) => String(x["f"]).split("(")[0]).sort(), ["rab_change_adjustment_check", "rab_delivered_pay_check", "rab_last_price_change", "rab_price_refund_guard"]);
  });
});
