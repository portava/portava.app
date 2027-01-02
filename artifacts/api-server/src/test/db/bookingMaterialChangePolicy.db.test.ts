/**
 * The owner's decisions of 2026-12-22 on changed terms of a confirmed Buddy booking, at the booking's
 * side: who is answerable for a change, one deadline that never moves later, declining and expiry, the
 * stored cause of a cancellation, a lower price, a higher price, and every step sent twice or at once.
 * And the owner's decisions of the same day on prices that follow one another: the agreed price is kept
 * apart from its payment, an earlier price is superseded by a later one, an acceptance is tied to the
 * terms that were seen, and a service cannot start while an answer or a payment is open.
 *
 * The booking side stores no payment status and works out nothing that is outstanding. That is
 * Finance's answer (rab_finance_obligation). Here a STAND-IN returns what a test wrote down, so these
 * tests show how the booking side reads an answer. They do not show that Finance's real answers fit.
 *
 * Everything here depends on the PROPOSED fixtures/bookingMaterialChangeProposal.sql, loaded into a
 * throwaway clone. Synthetic rows only: no provider, no money. The tests state what the booking side
 * records for the payment owners (the refund basis). They do not test a refund: that is Finance's.
 */
import { readFileSync } from "node:fs";
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type Session, type World } from "./bookingOwnerWorld.ts";
import { buddyWorld, type Appointment, type BuddyWorld } from "./bookingOwnerBuddyWorld.ts";

type Json = Record<string, any>;
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.sql`, import.meta.url), "utf8");
const CHANGES = "public.rab_material_changes";
const PAYMENTS = "public.rent_buddy_booking_payments";
const OBJECTS = `SELECT (to_regclass('public.rab_material_change_cancel_notices') IS NOT NULL)::int + (to_regclass('${CHANGES}') IS NOT NULL)::int + (to_regclass('public.rab_material_change_steps') IS NOT NULL)::int
  + (to_regclass('public.rab_material_change_refund_basis') IS NOT NULL)::int + (to_regclass('public.rab_material_change_price_state') IS NOT NULL)::int
  + (to_regclass('public.rab_material_change_payment_state') IS NOT NULL)::int + (to_regclass('public.rab_material_change_no_show_notes') IS NOT NULL)::int
  + (SELECT count(*)::int FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname LIKE 'rab\\_material\\_change\\_%')
  + (SELECT count(*)::int FROM pg_trigger WHERE tgname LIKE 'zz\\_rab\\_material\\_change\\_%')`;
/** TEST STAND-IN for the capture owner's rule (bookingCaptureOutcomeProposal.sql, not on this branch): which attempt can still be captured. */
const CAPTURE_STAND_IN = `CREATE FUNCTION public.rab_attempt_may_still_be_taken(p public.rent_buddy_booking_payments) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$
   SELECT p.amount_captured_minor=0 AND (coalesce(p.provider_cancel_owed,false)
     OR (p.state<>'canceled' AND p.intent_state IS DISTINCT FROM 'canceled' AND (p.intent_ref IS NOT NULL OR p.state='creating'))) $$;`;
/** TEST STAND-IN for Finance. Not a proposal and not a calculator: a test writes down what Finance answered, and null is "no answer". */
const FINANCE_STAND_IN = `CREATE TABLE public.test_booking_finance_answers (n bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, booking_id uuid NOT NULL, answer jsonb);
  CREATE FUNCTION public.rab_finance_obligation(p_booking uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
   SELECT answer FROM public.test_booking_finance_answers WHERE booking_id=p_booking ORDER BY n DESC LIMIT 1 $$;`;

function changeWorld(w: World, r: BuddyWorld) {
  /**
   * A confirmed booking. By default the traveller confirmed it themselves, so no coordinator holds an
   * operation for it and no payer attested an amount. `coordinated` confirms it through the coordinator
   * and the central payer instead: the operation then stands at 40.00, and `op` is its id.
   */
  async function confirmed(how: { coordinated?: boolean } = {}) {
    const a = await r.appointment(), op = randomUUID();
    if (how.coordinated) {
      assert.equal(await a.attest(op), "recorded");
      assert.equal(await a.reserve(op), "held");
      assert.equal((await a.execute(op)).state, "confirmed");
    } else {
      const own = await a.quote(r.service, a.traveler, "confirm", 0);
      assert.equal(own.receipt?.action, "confirm", JSON.stringify(own));
    }
    assert.equal(await w.root.one<number>("SELECT count(*)::int FROM public.rab_owner_operations WHERE booking_id=$1 AND state<>'no_effect'", [a.booking]), how.coordinated ? 1 : 0);
    // The confirmed appointment is stored as scheduled.
    const traveller = await w.root.one<string>("SELECT traveler_id FROM public.rent_buddy_bookings WHERE id=$1", [a.booking]);
    return { a, op, traveller };
  }
  /** A change of terms is recorded. `other` says whether anything but the price changed. */
  /** A change the traveller asked for carries the Buddy's agreement unless `agreed` says otherwise. */
  // Remember the response seen by this synthetic client, never look up the
  // latest terms at answer time. A delayed reply can supply an older response.
  const viewed = new Map<string, Json>();
  const change = async (a: Appointment, initiator: string, revised: number, key: string, how: { other?: boolean; window?: number; agreed?: string | null; starts?: string } = {}, s: Session = r.service) => {
    const v = await r.call<Json>(s, "SELECT public.rab_material_change_open($1,$2,$3,$4,$5,$6,$7,$8,$9) v",
      [a.booking, initiator, revised, how.other ?? true, how.window ?? 600, `fixture change ${key}`, key,
       how.agreed === undefined ? (initiator === "traveller" ? a.providers[0] : null) : how.agreed, how.starts ?? null]) as Json;
    if (v.change && v.state === "open" && !v.replayed) viewed.set(a.booking, v);
    return v;
  };
  const answer = (a: Appointment, actor: string, what: "accept" | "decline", s: Session = r.service, seen: Json | number | null | undefined = viewed.get(a.booking), named?: string | null) =>
    r.call<Json>(s, "SELECT public.rab_material_change_answer($1,$2,$3,$4,$5) v",
      [a.booking, actor, what, named !== undefined ? named : typeof seen === "object" && seen ? seen.change : viewed.get(a.booking)?.change ?? null, typeof seen === "number" ? seen : seen?.steps ?? null]) as Promise<Json>;
  /** The count of steps in the open window: what a traveller who is up to date has seen. */
  const step = (a: Appointment) => w.root.one<number>(`SELECT count(*)::int FROM public.rab_material_change_steps s JOIN ${CHANGES} m ON m.id=s.change_id
    WHERE m.booking_id=$1 AND m.outcome='open'`, [a.booking]);
  /** Fixture only: a reported delay that still waits, as the installed delay report stores it. The installed rule then refuses every end of the booking but a dispute. */
  const delayWaits = async (a: Appointment, waits = true) => {
    await w.root.all("SET session_replication_role=replica");
    try {
      await w.root.all("DELETE FROM public.rab_late_rescues WHERE offer_id=$1", [a.booking]);
      if (waits) await w.root.all(`INSERT INTO public.rab_late_rescues(offer_id,generation,reported_at,cutoff,policy_version,hard_return_at)
        VALUES ($1,1,clock_timestamp(),clock_timestamp()+interval '1 hour',1,clock_timestamp()+interval '2 hours')`, [a.booking]);
    } finally { await w.root.all("SET session_replication_role=origin"); }
  };
  /** The record of the booking's last change, as stored. */
  const record = async (a: Appointment) => (await w.root.all<Json>(`SELECT id,outcome,initiator,refund_scope AS scope,cause,booking_status_after AS after,decided_by AS by,
      revised_minor::int AS revised,cancellation_refused AS refused,delivery FROM ${CHANGES} WHERE booking_id=$1 ORDER BY seq DESC LIMIT 1`, [a.booking]))[0]!;
  /** The step at which the booking's last window changed hands, or null. */
  const hands = (a: Appointment) => w.root.one<number | null>(`SELECT (SELECT effect_changed_at_step FROM ${CHANGES} WHERE booking_id=$1 ORDER BY seq DESC LIMIT 1)`, [a.booking]);
  /** Fixture only: the start that an open record was made with is moved to just after the moment its decline was kept. */
  const startsJustAfterDecline = async (a: Appointment) => {
    await w.root.all("SET session_replication_role=replica");
    try { await w.root.all(`UPDATE ${CHANGES} SET starts_at=decline_pending_at+interval '1 millisecond',deadline=least(deadline,decline_pending_at+interval '1 millisecond')
      WHERE booking_id=$1 AND outcome='open' AND decline_pending_at IS NOT NULL`, [a.booking]);
      await w.root.all(`UPDATE public.rab_material_change_steps s SET effective_start=m.starts_at
        FROM ${CHANGES} m WHERE s.change_id=m.id AND m.booking_id=$1 AND m.outcome='open'`, [a.booking]); }
    finally { await w.root.all("SET session_replication_role=origin"); }
    await w.root.all("SELECT pg_sleep(0.02)");
  };
  /** Stand-in: Finance answers for the booking. `null` takes the answer away. */
  const finance = (a: Appointment, answer: Json | null) => w.root.all("INSERT INTO public.test_booking_finance_answers(booking_id,answer) VALUES ($1,$2::jsonb)",
    [a.booking, answer === null ? null : JSON.stringify({ obligation: randomUUID(), currency: "USD", counted: [], ...answer })]);
  /** The decisions that changed the price, oldest first, with the payment status read from Finance's answer. */
  const prices = (a: Appointment) => w.root.all<Json>(`SELECT b.change_id AS id,b.original_minor::int AS previous,b.revised_minor::int AS revised,b.outcome,b.price_role AS role,
      b.replaced_by AS by,b.kind,b.refund_scope AS scope,b.increase_minor::int AS increase,b.decrease_minor::int AS decrease,
      p.payment_status AS status,p.finance_outstanding_minor::int AS outstanding
    FROM public.rab_material_change_refund_basis b JOIN public.rab_material_change_payment_state p ON p.change_id=b.change_id WHERE b.booking_id=$1 ORDER BY b.seq`, [a.booking]);
  /** The agreed prices of the booking at a glance. */
  const price = async (a: Appointment) => (await w.root.all<Json>(`SELECT original_agreed_minor::int AS original,latest_accepted_minor::int AS latest,price_change_id AS change,
      proposed_minor::int AS proposed,proposed_step AS step,superseded_prices AS superseded
    FROM public.rab_material_change_price_state WHERE booking_id=$1`, [a.booking]))[0]!;
  /** Why the service cannot start, or null. */
  const blocked = (a: Appointment) => w.root.one<string | null>("SELECT public.rab_material_change_start_block($1)", [a.booking]);
  /** The service is marked as begun, the way the installed route writes it. */
  const starts = (a: Appointment, status = "in_progress") => w.root.all("UPDATE public.rent_buddy_bookings SET status=$2 WHERE id=$1", [a.booking, status]);
  /** Fixture only: the service began by a route that no rule of this draft sees. */
  const beganAnyway = async (a: Appointment) => {
    await w.root.all("SET session_replication_role=replica");
    try { await w.root.all("UPDATE public.rent_buddy_bookings SET status='in_progress' WHERE id=$1", [a.booking]); }
    finally { await w.root.all("SET session_replication_role=origin"); }
  };
  /** Fixture only: a booking with a reviewed total that did not come through the quote path, which the installed rule does not fix in place. */
  const unquoted = async (a: Appointment, set = "") => {
    await w.root.all("SET session_replication_role=replica");
    try { await w.root.all(`UPDATE public.rent_buddy_bookings SET rab_quote_version=NULL,rab_accepted_version=NULL${set} WHERE id=$1`, [a.booking]); }
    finally { await w.root.all("SET session_replication_role=origin"); }
  };
  /** What the booking itself says its price is, and the agreed price in force. */
  const figures = async (a: Appointment) => (await w.root.all<Json>(`SELECT total_usd::float8 AS total,reviewed_total_minor::int AS reviewed,
      public.rab_material_change_price_in_force(id)::int AS force FROM public.rent_buddy_bookings WHERE id=$1`, [a.booking]))[0]!;
  const sweep = (s: Session = r.service) => r.call<number>(s, "SELECT public.rab_material_change_expire_due() v", []);
  /** The open window's deadline comes this many seconds closer; 0 seconds left means it is now. */
  const leaves = (a: Appointment, seconds: number) =>
    w.root.all(`UPDATE ${CHANGES} SET deadline=clock_timestamp()+make_interval(secs=>$2) WHERE booking_id=$1 AND outcome='open'`, [a.booking, seconds]);
  const deadline = (a: Appointment) => w.root.one<string>(`SELECT deadline::text FROM ${CHANGES} WHERE booking_id=$1 ORDER BY opened_at DESC LIMIT 1`, [a.booking]);
  const booking = async (a: Appointment) => (await w.root.all<Json>("SELECT status::text AS status,cancelled_at::text AS cancelled FROM public.rent_buddy_bookings WHERE id=$1", [a.booking]))[0]!;
  /** What the payment owners read. */
  const basis = (a: Appointment) => w.root.all<Json>(`SELECT outcome,initiator,cause,refund_scope AS scope,refund_reason AS reason,original_minor::int AS original,
      revised_minor::int AS revised,decrease_minor::int AS decrease,increase_minor::int AS increase,booking_status_after AS booking,kind,delivery
    FROM public.rab_material_change_refund_basis WHERE booking_id=$1 ORDER BY seq`, [a.booking]);
  const payments = (a: Appointment) => w.root.all<Json>(`SELECT attempt_no AS no,state,amount_captured_minor::int AS captured FROM ${PAYMENTS} WHERE booking_id=$1 ORDER BY attempt_no`, [a.booking]);
  const link = { install: () => w.root.all(fixture("bookingMaterialChangeFinanceLinkProposal")),
    rollback: async () => { try { await w.root.all(fixture("bookingMaterialChangeFinanceLinkRollbackProposal")); } catch (e) { await w.root.all("ROLLBACK"); throw e; } } };
  /** An attempt as checkout stores it before the provider has answered. */
  const attempt = (a: Appointment, key: string, s: Session = r.service) => r.call<string>(s, `INSERT INTO ${PAYMENTS}(id,booking_id,attempt_no,provider,idempotency_key,intent_ref,intent_state,recipient_ref,
      recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,
      commission_minor,platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,amount_captured_minor)
    SELECT gen_random_uuid(),$1,1,'stripe',$2,$3,'processing','fixture',p.id,'direct','processing','USD',$4,$4,0,0,0,$5,0,0,1000,'fixture','none','PT','PT',0
      FROM public.payment_parties p WHERE p.profile_id=$6 RETURNING 'opened'`, [a.booking, key, `pi_${key}`, a.terms.amount, a.terms.amount / 10, a.providers[0]]);
  const lands = (a: Appointment, s: Session = r.service) =>
    s.all<Json>(`UPDATE ${PAYMENTS} SET state='succeeded',intent_state='succeeded',amount_captured_minor=amount_minor WHERE booking_id=$1 AND attempt_no=1 RETURNING attempt_no AS no`, [a.booking]);
  /** Fixture only: the booking's own start instant is set or removed. The installed guard fixes an appointment's terms, so it is written with triggers off. */
  const startsAt = async (a: Appointment, sql: string) => {
    await w.root.all("SET session_replication_role=replica");
    try { await w.root.all(`UPDATE public.rent_buddy_bookings SET rab_starts_at=${sql} WHERE id=$1`, [a.booking]); }
    finally { await w.root.all("SET session_replication_role=origin"); }
  };
  /** Fixture only: the booking is ended in a way that is not the traveller's cancellation, as support or an older route would. */
  const endedOtherwise = async (a: Appointment) => {
    await w.root.all("SET session_replication_role=replica");
    try { await w.root.all("UPDATE public.rent_buddy_bookings SET status='cancelled',cancelled_at=clock_timestamp() WHERE id=$1", [a.booking]); }
    finally { await w.root.all("SET session_replication_role=origin"); }
  };
  /** The rollback is its own transaction; after a refusal the session has to leave the failed one. */
  const rollback = async () => {
    try { await w.root.all(fixture("bookingMaterialChangeRollbackProposal")); } catch (e) { await w.root.all("ROLLBACK"); throw e; }
  };
  /** A confirmed booking whose first price, 40.00, is paid. */
  const paidForty = async () => {
    const k = await confirmed();
    assert.equal(k.a.terms.amount, 4000);
    assert.equal(await k.a.charge(`paid-${k.op}`), "charged");
    return k;
  };
  /** A higher price alone, which the traveller accepts. */
  const accepts = async (a: Appointment, traveller: string, to: number, key: string) => {
    const opened = await change(a, "buddy", to, key, { other: false });
    assert.equal(opened.state, "open", JSON.stringify(opened));
    const accepted = await answer(a, traveller, "accept");
    assert.equal(accepted.state, "accepted", JSON.stringify(accepted));
    return accepted;
  };
  return { confirmed, change, answer, sweep, leaves, deadline, booking, basis, payments, attempt, lands, rollback, startsAt, endedOtherwise,
    finance, prices, price, blocked, link, step, starts, beganAnyway, paidForty, accepts, unquoted, figures, delayWaits, record, startsJustAfterDecline, hands };
}

describe("PROPOSED: changed terms of a confirmed Buddy booking, the booking's side", { skip: !HAVE_DB }, () => {
  let w: World, r: BuddyWorld, c: ReturnType<typeof changeWorld>;
  before(async () => {
    w = await bookingOwnerWorld("material_change");
    // Installed, rolled back while it holds nothing, and installed again.
    await w.root.all(fixture("bookingMaterialChangeProposal"));
    r = await buddyWorld(w);
    c = changeWorld(w, r);
    await c.rollback();
    assert.equal(await w.root.one<number>(OBJECTS), 0);
    await w.root.all(fixture("bookingMaterialChangeProposal"));
    // The link to Finance needs Finance's function. Without it nothing of the link is installed.
    const base = await w.root.one<number>(OBJECTS);
    await assert.rejects(c.link.install(), /material_change_finance_link_requires/);
    await w.root.all(FINANCE_STAND_IN);
    // And the capture owner's rule for an attempt that can still be captured.
    await assert.rejects(c.link.install(), /material_change_finance_link_requires/);
    await w.root.all(CAPTURE_STAND_IN);
    // Installed, rolled back, and installed again: the rollback leaves the agreed-price records as they were.
    await c.link.install();
    assert.equal(await w.root.one<number>(OBJECTS), base + 1);
    await c.link.rollback();
    assert.equal(await w.root.one<number>(OBJECTS), base);
    await c.link.install();
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { try { await r?.stopApi(); } finally { await w?.close(); } });

  it("declining a change the Buddy imposed cancels the booking once, with its cause, as a full-refund basis", async () => {
    const { a, op, traveller } = await c.confirmed();
    const opened = await c.change(a, "buddy", a.terms.amount + 1000, `up-${op}`);
    assert.equal(opened.state, "open", JSON.stringify(opened));
    assert.equal(opened.original_minor, a.terms.amount);
    const declined = await c.answer(a, traveller, "decline");
    assert.deepEqual([declined.state, declined.cause, declined.refund_scope, declined.refund_reason, declined.booking_status],
      ["declined", "material_change_declined", "full", "provider_cancelled", "cancelled_by_traveler"]);
    // The status is the traveller's cancellation: only the Buddy's own release may say cancelled_by_buddy (installed guard).
    const cancelled = await c.booking(a);
    assert.equal(cancelled.status, "cancelled_by_traveler");
    assert.ok(cancelled.cancelled, "the cancellation time is written with the cause");
    // Sent again, in either sense, it answers with what was decided and changes nothing.
    for (const what of ["decline", "accept"] as const) {
      const again = await c.answer(a, traveller, what);
      assert.deepEqual([again.state, again.replayed], ["declined", true]);
    }
    assert.deepEqual(await c.booking(a), cancelled);
    assert.deepEqual(await c.basis(a), [{ outcome: "declined", initiator: "buddy", cause: "material_change_declined", scope: "full", reason: "provider_cancelled",
      original: a.terms.amount, revised: a.terms.amount + 1000, decrease: 0, increase: 1000, booking: "cancelled_by_traveler", kind: "cancelled", delivery: "not_started" }]);
    assert.equal((await c.change(a, "buddy", a.terms.amount, `late-${op}`)).error, "booking_not_changeable");
  });

  it("a change that runs out is treated as declined: the sweep cancels with the cause and nobody has to ask", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "platform", a.terms.amount, `moved-${op}`)).state, "open");
    assert.equal(await c.sweep(), 0);
    assert.equal((await c.booking(a)).status, "scheduled");
    await c.leaves(a, 0);
    assert.equal(await c.sweep(), 1);
    const cancelled = await c.booking(a);
    assert.equal(cancelled.status, "cancelled_by_traveler");
    assert.ok(cancelled.cancelled);
    assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.initiator, b.cause, b.scope, b.reason, b.kind, b.delivery]),
      [["expired", "platform", "reconfirmation_expired", "full", "service_unavailable", "cancelled", "not_started"]]);
    // The cancellation is timed at the deadline, when the window ran out, not when the sweep found it.
    assert.equal(await w.root.one<boolean>(`SELECT b.cancelled_at=m.deadline AND m.decided_at>m.deadline FROM public.rent_buddy_bookings b
      JOIN ${CHANGES} m ON m.booking_id=b.id WHERE b.id=$1`, [a.booking]), true);
    // A second pass and a late answer find it decided.
    assert.equal(await c.sweep(), 0);
    assert.deepEqual([(await c.answer(a, traveller, "accept")).state, (await c.booking(a)).cancelled], ["expired", cancelled.cancelled]);
  });

  it("an acceptance that arrives at the deadline is too late and counts as expiry", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "buddy", a.terms.amount + 500, `edge-${op}`)).state, "open");
    await c.leaves(a, 0);
    const late = await c.answer(a, traveller, "accept");
    assert.deepEqual([late.state, late.cause, late.refund_scope], ["expired", "reconfirmation_expired", "full"]);
    assert.equal((await c.booking(a)).status, "cancelled_by_traveler");
  });

  it("a higher price is recorded as accepted only on the traveller's answer, and nothing is collected here", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal(await a.charge(`paid-${op}`), "charged");
    const paid = await c.payments(a);
    assert.equal((await c.change(a, "buddy", a.terms.amount + 1500, `dearer-${op}`, { other: false })).state, "open");
    assert.deepEqual(await c.basis(a), [], "nothing is owed or due while the traveller has not answered");
    const other = await w.root.one<string>("SELECT id FROM public.profiles WHERE id<>$1 LIMIT 1", [traveller]);
    assert.equal((await c.answer(a, other, "accept")).error, "not_the_traveller");
    const accepted = await c.answer(a, traveller, "accept");
    assert.deepEqual([accepted.state, accepted.refund_scope, accepted.cause], ["accepted", "none", null]);
    assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.scope, b.increase, b.decrease, b.kind, b.delivery]), [["accepted", "none", 1500, 0, "price_increased", "not_started"]]);
    assert.equal((await c.booking(a)).status, "scheduled");
    assert.deepEqual(await c.payments(a), paid, "the acceptance writes no payment");
    assert.equal(await c.sweep(), 0);
  });

  it("a lower price alone is recorded at once: the reservation and the payment stay, and the basis is the difference", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal(await a.charge(`paid-${op}`), "charged");
    const paid = await c.payments(a);
    const applied = await c.change(a, "buddy", a.terms.amount - 1000, `cheaper-${op}`, { other: false });
    assert.deepEqual([applied.state, applied.refund_scope, applied.refund_reason, applied.deadline, applied.cause], ["applied", "difference", "price_decreased", null, null]);
    assert.deepEqual(await c.booking(a), { status: "scheduled", cancelled: null });
    assert.deepEqual(await c.payments(a), paid);
    assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.scope, b.original, b.revised, b.decrease, b.increase]),
      [["applied", "difference", a.terms.amount, a.terms.amount - 1000, 1000, 0]]);
    // Sent again under its key it is the same record. Time passing releases nothing, and there is nothing to answer.
    assert.equal((await c.change(a, "buddy", a.terms.amount - 1000, `cheaper-${op}`, { other: false })).replayed, true);
    assert.equal((await c.basis(a)).length, 1);
    assert.equal(await c.sweep(), 0);
    assert.equal((await c.answer(a, traveller, "decline")).error, "change_required");
    const named = await c.answer(a, traveller, "decline", r.service, applied);
    assert.deepEqual([named.state, named.replayed], ["applied", true], "a lower price that applied is not undone by an answer");
    assert.equal((await c.booking(a)).status, "scheduled");
    // The lower price is now the price in force: naming it again changes nothing.
    assert.equal((await c.change(a, "buddy", a.terms.amount - 1000, `same-${op}`, { other: false })).error, "nothing_changed");
    // A lower price together with other changed terms is a change to answer.
    const both = await c.change(a, "buddy", a.terms.amount - 1500, `both-${op}`, { other: true });
    assert.deepEqual([both.state, both.original_minor], ["open", a.terms.amount - 1000]);
  });

  it("declining a change the traveller asked for restores the original booking, which then follows its own policy", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "traveller", a.terms.amount + 500, `asked-${op}`)).state, "open");
    const restored = await c.answer(a, traveller, "decline");
    assert.deepEqual([restored.state, restored.refund_scope, restored.cause, restored.refund_reason], ["restored", "original_policy", null, null]);
    assert.deepEqual(await c.booking(a), { status: "scheduled", cancelled: null });
    // Letting the request run out is the same.
    assert.equal((await c.change(a, "traveller", a.terms.amount + 500, `asked-again-${op}`)).state, "open");
    await c.leaves(a, 0);
    assert.equal(await c.sweep(), 1);
    assert.deepEqual(await c.booking(a), { status: "scheduled", cancelled: null });
    assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.scope, b.cause, b.kind]), [["restored", "original_policy", null, null], ["restored", "original_policy", null, null]]);
    // The traveller's ordinary cancellation afterwards is the installed route and stores no cause here.
    assert.equal(await a.cancel(), 1);
    assert.equal((await c.booking(a)).status, "cancelled_by_traveler");
    assert.equal((await c.basis(a)).filter((b) => b.cause !== null).length, 0);
  });

  it("a change imposed while the traveller's request is open makes it an imposed one, on the same deadline", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "traveller", a.terms.amount + 500, `asked-${op}`)).state, "open");
    const first = await c.deadline(a);
    const imposed = await c.change(a, "buddy", a.terms.amount + 2000, `imposed-${op}`, { window: 86400 });
    assert.deepEqual([imposed.state, imposed.initiator, imposed.steps], ["open", "buddy", 2]);
    assert.equal(await c.deadline(a), first);
    // A further request of the traveller's does not take the window back.
    assert.equal((await c.change(a, "traveller", a.terms.amount + 100, `asked-more-${op}`)).initiator, "buddy");
    // Also not where only the price was imposed, and the traveller's step repeats that price: imposed terms are taken by an answer.
    const price = await c.confirmed();
    assert.equal((await c.change(price.a, "traveller", 6000, `asked-${price.op}`, { other: false })).state, "open");
    assert.equal((await c.change(price.a, "buddy", 6500, `imposed-${price.op}`, { other: false })).initiator, "buddy");
    assert.equal((await c.change(price.a, "traveller", 6500, `repeat-${price.op}`, { other: false })).initiator, "buddy");
    // Nor does that repeat become the price the traveller asked for: the Buddy's own 65 after it is still imposed, and its 60 hands back.
    assert.equal((await c.change(price.a, "buddy", 6500, `again-${price.op}`, { other: false })).initiator, "buddy");
    assert.equal((await c.change(price.a, "buddy", 6000, `back-${price.op}`, { other: false })).initiator, "traveller");
    const declined = await c.answer(a, traveller, "decline");
    assert.deepEqual([declined.state, declined.refund_scope, declined.refund_reason], ["declined", "full", "provider_cancelled"]);
    assert.equal((await c.booking(a)).status, "cancelled_by_traveler");
  });

  it("repeated changes never move the deadline later, whoever makes them and whatever window they ask for", async () => {
    const { a, op } = await c.confirmed();
    assert.equal((await c.change(a, "buddy", a.terms.amount + 100, `one-${op}`, { window: 600 })).state, "open");
    await c.leaves(a, 300);
    const fixed = await c.deadline(a);
    let n = 1;
    for (const who of ["buddy", "platform", "traveller"]) {
      n += 1;
      const next = await c.change(a, who, a.terms.amount + 100 * n, `more-${n}-${op}`, { window: 86400 });
      assert.deepEqual([next.state, next.steps, next.revised_minor], ["open", n, a.terms.amount + 100 * n]);
      assert.equal(await c.deadline(a), fixed, `the change by the ${who} moved the deadline`);
    }
    // A step sent again is the same step.
    const again = await c.change(a, "platform", a.terms.amount + 300, `more-3-${op}`, { window: 86400 });
    assert.deepEqual([again.replayed, again.steps], [true, 4]);
    assert.equal(await c.deadline(a), fixed);
    // Not even a direct write moves it later.
    await assert.rejects(w.root.all(`UPDATE ${CHANGES} SET deadline=deadline+interval '1 second' WHERE booking_id=$1`, [a.booking]), /reconfirmation_deadline_fixed/);
    assert.deepEqual((await w.root.all<Json>(`SELECT s.step_no AS no,s.initiator,s.revised_minor::int AS revised FROM public.rab_material_change_steps s
      JOIN ${CHANGES} m ON m.id=s.change_id WHERE m.booking_id=$1 ORDER BY 1`, [a.booking])).map((s) => [s.no, s.initiator, s.revised]),
      [[1, "buddy", a.terms.amount + 100], [2, "buddy", a.terms.amount + 200], [3, "platform", a.terms.amount + 300], [4, "traveller", a.terms.amount + 400]]);
  });

  it("lower prices follow on from each other, and a price that rises again waits for the traveller", async () => {
    const { a, op, traveller } = await c.confirmed();
    const price = a.terms.amount;
    assert.equal((await c.change(a, "buddy", price - 1000, `to30-${op}`, { other: false })).state, "applied");
    assert.equal((await c.change(a, "buddy", price - 1500, `to25-${op}`, { other: false })).state, "applied");
    // 40 to 30 to 25: 10 and 5, together what the traveller is owed.
    assert.deepEqual((await c.basis(a)).map((b) => [b.original, b.revised, b.decrease, b.reason, b.kind]),
      [[price, price - 1000, 1000, "price_decreased", "price_reduced"], [price - 1000, price - 1500, 500, "price_decreased", "price_reduced"]]);
    // Up again, even to less than the first price, is a higher price: it waits for an answer.
    const up = await c.change(a, "buddy", price - 500, `to35-${op}`, { other: false });
    assert.deepEqual([up.state, up.original_minor, up.revised_minor], ["open", price - 1500, price - 500]);
    assert.equal((await c.basis(a)).length, 2, "nothing more is recorded as owed or due before the answer");
    const accepted = await c.answer(a, traveller, "accept");
    assert.deepEqual([accepted.state, accepted.refund_scope, accepted.refund_reason], ["accepted", "none", null]);
    assert.deepEqual((await c.basis(a)).map((b) => [b.decrease, b.increase]), [[1000, 0], [500, 0], [0, 1000]]);
    // Back to the first price is a change from the price in force, not "nothing".
    const back = await c.change(a, "buddy", price, `to40-${op}`, { other: false });
    assert.deepEqual([back.state, back.original_minor], ["open", price - 500]);
  });

  it("a traveller cannot change terms or lower the price alone: the Buddy's agreement is named and stored", async () => {
    const { a, op, traveller } = await c.confirmed();
    const price = a.terms.amount;
    for (const agreed of [null, traveller, a.providers[1]!]) {
      assert.equal((await c.change(a, "traveller", price - 1000, `alone-${agreed}-${op}`, { other: false, agreed })).error, "buddy_agreement_required");
      assert.equal((await c.change(a, "traveller", price, `alone-terms-${agreed}-${op}`, { other: true, agreed })).error, "buddy_agreement_required");
    }
    assert.deepEqual(await c.basis(a), []);
    const applied = await c.change(a, "traveller", price - 1000, `agreed-${op}`, { other: false });
    assert.deepEqual([applied.state, applied.refund_scope, applied.refund_reason], ["applied", "difference", "price_decreased"]);
    assert.equal(await w.root.one<string>("SELECT agreed_by FROM public.rab_material_change_refund_basis WHERE booking_id=$1", [a.booking]), a.providers[0]);
    // A lower price from the platform needs the Buddy's agreement too; other terms from the platform do not.
    assert.equal((await c.change(a, "platform", price - 1100, `platform-alone-${op}`, { other: false })).error, "buddy_agreement_required");
    assert.equal((await c.change(a, "platform", price - 1100, `platform-agreed-${op}`, { other: false, agreed: a.providers[0] })).state, "applied");
    // An imposed change stores no agreement, whatever is sent with it.
    assert.equal((await c.change(a, "buddy", price - 1200, `imposed-${op}`, { other: false, agreed: a.providers[0] })).state, "applied");
    assert.deepEqual((await w.root.all<Json>("SELECT initiator,agreed_by FROM public.rab_material_change_refund_basis WHERE booking_id=$1 ORDER BY seq", [a.booking]))
      .map((b) => [b.initiator, b.agreed_by]), [["traveller", a.providers[0]], ["platform", a.providers[0]], ["buddy", null]]);
  });

  it("an ordinary booking has no start instant of its own: the window is capped by the start the caller gives, or by the earliest it can be", async () => {
    const FOREVER = 2_000_000_000; // seconds: far past any start
    const local = (a: Appointment, zone: string) => w.root.one<string>(
      `SELECT ((booking_date+start_time::time) AT TIME ZONE '${zone}')::text FROM public.rent_buddy_bookings WHERE id=$1`, [a.booking]);
    const one = await c.confirmed();
    await c.startsAt(one.a, "NULL");
    // No start given: the earliest instant the local date and time can be anywhere.
    assert.equal((await c.change(one.a, "buddy", one.a.terms.amount + 1000, `far-${one.op}`, { window: FOREVER })).state, "open");
    assert.equal(await c.deadline(one.a), await local(one.a, "Etc/GMT-14"));
    const two = await c.confirmed();
    await c.startsAt(two.a, "NULL");
    // A start that the local date and time cannot be is refused; one that it can be is the cap.
    const impossible = await w.root.one<string>("SELECT ((booking_date+start_time::time) AT TIME ZONE 'Etc/GMT+12'+interval '1 second')::text FROM public.rent_buddy_bookings WHERE id=$1", [two.a.booking]);
    assert.equal((await c.change(two.a, "buddy", two.a.terms.amount + 1000, `bad-${two.op}`, { window: FOREVER, starts: impossible })).error, "invalid_change");
    const starts = await local(two.a, "UTC");
    assert.equal((await c.change(two.a, "buddy", two.a.terms.amount + 1000, `given-${two.op}`, { window: FOREVER, starts })).state, "open");
    assert.equal(await c.deadline(two.a), starts);
    const repeat = (when: string) => c.change(two.a, "buddy", two.a.terms.amount + 1000, `given-${two.op}`, { window: FOREVER, starts: when });
    assert.equal((await repeat(starts)).replayed, true);
    assert.equal((await repeat(impossible)).error, "change_key_conflict");
    assert.equal(await c.deadline(two.a), starts);
  });

  it("an earlier service start shortens an open window and later changes cannot extend it", async () => {
    const { a, op, traveller } = await c.confirmed();
    await c.startsAt(a, "NULL");
    const time = (offset: number) => w.root.one<string>(
      "SELECT (((booking_date+start_time::time) AT TIME ZONE 'UTC') + make_interval(hours => $2))::text FROM public.rent_buddy_bookings WHERE id=$1", [a.booking, offset]);
    const revise = (key: string, starts: string) => c.change(a, "buddy", a.terms.amount + 1000, `${key}-${op}`, { window: 2_000_000_000, starts });
    const initial = await revise("initial", await time(0));
    const earlier = await time(-2);
    const moved = await revise("earlier", earlier);
    assert.deepEqual([moved.change, moved.steps, await c.deadline(a)], [initial.change, 2, earlier]);
    assert.equal((await revise("invalid", await time(14))).error, "invalid_change");
    const later = await time(2);
    assert.equal((await revise("later", later)).steps, 3);
    const omitted = await c.change(a, "buddy", a.terms.amount + 1100, `no-start-${op}`, { window: 2_000_000_000 });
    assert.equal(omitted.steps, 4);
    const stored = await w.root.one<string>(`SELECT effective_start::text FROM public.rab_material_change_steps
      WHERE change_id=$1 AND step_no=4 AND supplied_start IS NULL`, [initial.change]);
    assert.equal(stored, later);
    assert.equal(await c.deadline(a), earlier);
    const priceOnly = (starts: string) => c.change(a, "buddy", a.terms.amount + 1200, `price-only-${op}`, { other: false, starts });
    assert.equal((await priceOnly(earlier)).error, "start_already_given", "a price-only change cannot move the service back");
    assert.equal((await priceOnly(later)).steps, 5, "a refused request leaves its key and step available");
    assert.equal(await c.deadline(a), earlier, "the original shorter deadline remains in force");
    assert.equal((await c.answer(a, traveller, "accept", r.service, moved)).error, "terms_changed");
    assert.equal((await c.answer(a, traveller, "accept")).state, "accepted");
  });

  it("no window is opened once the start is reached, and a lower price recorded then does not claim the service had not begun", async () => {
    const { a, op } = await c.confirmed();
    await c.startsAt(a, "clock_timestamp()-interval '1 minute'");
    const refused = await c.change(a, "buddy", a.terms.amount + 1000, `late-${op}`);
    assert.deepEqual([refused.error, refused.reason], ["booking_not_changeable", "start_reached"]);
    assert.equal((await c.change(a, "buddy", a.terms.amount - 1000, `cheaper-${op}`, { other: false })).delivery, "unknown");
  });

  it("a window still open when the service has started cancels nothing: the record goes to a person, not to a full refund", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "buddy", a.terms.amount + 1000, `up-${op}`)).state, "open");
    // The deadline is capped by the start and the start is refused with the window open. This one began by a route that rule does not see.
    await c.beganAnyway(a);
    assert.equal((await c.answer(a, traveller, "accept")).error, "booking_not_changeable");
    await c.leaves(a, 0);
    assert.equal(await c.sweep(), 1);
    assert.deepEqual(await c.booking(a), { status: "in_progress", cancelled: null });
    assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.cause, b.scope, b.reason, b.booking]),
      [["needs_review", "reconfirmation_expired", "review", "provider_cancelled", "in_progress"]]);
    assert.deepEqual((await c.basis(a)).map((b) => [b.kind, b.delivery]), [[null, "started"]]);
    assert.equal(await c.sweep(), 0);
    // A change imposed after the start is not recorded here at all.
    assert.equal((await c.change(a, "buddy", a.terms.amount + 2000, `later-${op}`)).error, "booking_not_changeable");
  });

  it("the traveller's ordinary cancellation while an imposed change is open counts as declining it: a full basis, at once", async () => {
    for (const [who, reason] of [["buddy", "provider_cancelled"], ["platform", "service_unavailable"]] as const) {
      const { a, op, traveller } = await c.confirmed();
      assert.equal((await c.change(a, who, a.terms.amount + 1000, `up-${who}-${op}`)).state, "open");
      // The installed route, not this draft's answer.
      assert.equal(await a.cancel(), 1);
      const cancelled = await c.booking(a);
      assert.equal(cancelled.status, "cancelled_by_traveler");
      // Nobody waits for the deadline: the record is decided in the cancellation's own transaction.
      assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.cause, b.scope, b.reason, b.kind, b.delivery, b.booking]),
        [["declined", "material_change_declined", "full", reason, "cancelled", "not_started", "cancelled_by_traveler"]]);
      assert.equal(await w.root.one<string>(`SELECT decided_by FROM ${CHANGES} WHERE booking_id=$1`, [a.booking]), traveller);
      // The sweep and a late answer find it decided, and the cancellation is as the route wrote it.
      assert.equal(await c.sweep(), 0);
      for (const what of ["accept", "decline"] as const) assert.deepEqual([(await c.answer(a, traveller, what)).state, (await c.answer(a, traveller, what)).replayed], ["declined", true]);
      assert.deepEqual(await c.booking(a), cancelled);
      assert.equal((await c.basis(a)).length, 1);
    }
  });

  it("a cancellation after the window had run out, before the sweep found it, is the expiry it already was", async () => {
    const { a, op } = await c.confirmed();
    assert.equal((await c.change(a, "buddy", a.terms.amount + 1000, `up-${op}`)).state, "open");
    await c.leaves(a, 0);
    assert.equal(await a.cancel(), 1);
    assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.cause, b.scope, b.kind]), [["expired", "reconfirmation_expired", "full", "cancelled"]]);
    assert.equal(await w.root.one(`SELECT decided_by FROM ${CHANGES} WHERE booking_id=$1`, [a.booking]), null);
    assert.equal(await c.sweep(), 0);
  });

  it("a change that runs out at the very instant of the start had not begun: a certain refund is not held", async () => {
    /** Fixture only: the window's deadline is its start, as the cap makes it for a long window, and that instant has just passed. */
    const atTheStart = async (a: Appointment) => {
      await w.root.all("SET session_replication_role=replica");
      try { await w.root.all(`UPDATE ${CHANGES} m SET starts_at=x.t,deadline=x.t FROM (SELECT clock_timestamp()-interval '1 second' AS t) x WHERE m.booking_id=$1 AND m.outcome='open'`, [a.booking]); }
      finally { await w.root.all("SET session_replication_role=origin"); }
      assert.equal(await w.root.one<boolean>(`SELECT deadline=starts_at FROM ${CHANGES} WHERE booking_id=$1 AND outcome='open'`, [a.booking]), true);
    };
    // A start that is known, and one that is the estimate of an ordinary booking; found by the sweep, and by a cancellation before the sweep.
    for (const known of [true, false]) for (const by of ["sweep", "cancellation"] as const) {
      const { a, op } = await c.confirmed();
      if (!known) await c.startsAt(a, "NULL");
      assert.equal((await c.change(a, "buddy", a.terms.amount + 1000, `up-${op}`)).state, "open");
      assert.equal(await w.root.one<boolean>(`SELECT start_given FROM ${CHANGES} WHERE booking_id=$1`, [a.booking]), known);
      await atTheStart(a);
      if (by === "sweep") assert.equal(await c.sweep(), 1); else assert.equal(await a.cancel(), 1);
      assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.cause, b.scope, b.delivery]), [["expired", "reconfirmation_expired", "full", "not_started"]], `${known} ${by}`);
    }
  });

  it("cancelling while the traveller's own request is open ends the request and leaves the original policy", async () => {
    const { a, op } = await c.confirmed();
    assert.equal((await c.change(a, "traveller", a.terms.amount + 500, `asked-${op}`)).state, "open");
    assert.equal(await a.cancel(), 1);
    assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.scope, b.cause, b.kind, b.booking]), [["restored", "original_policy", null, null, "cancelled_by_traveler"]]);
    assert.equal(await c.sweep(), 0);
  });

  it("a decline and the traveller's ordinary cancellation arriving at once give one record and one cancellation", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "buddy", a.terms.amount + 1000, `up-${op}`)).state, "open");
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const declined = c.answer(a, traveller, "decline", x);
    await w.waitingOnLock(x.pid);
    const cancelled = a.cancel(y);
    await w.waitingTogether(x.pid, y.pid);
    await row.release();
    const [answer, applied] = [await declined, await cancelled];
    assert.equal(answer.state, "declined", JSON.stringify(answer));
    // Whichever came first cancelled the booking; the other found it done.
    assert.equal((answer.replayed === true ? 1 : 0) + (applied === 0 ? 1 : 0), 1, JSON.stringify([answer, applied]));
    assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.cause, b.scope]), [["declined", "material_change_declined", "full"]]);
    assert.equal((await c.booking(a)).status, "cancelled_by_traveler");
  });

  it("a window that runs out after the booking was ended another way cancels nothing and is not a full-refund basis", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "buddy", a.terms.amount + 1000, `up-${op}`)).state, "open");
    // Not the traveller's cancellation: the booking is ended as support or an older route would.
    await c.endedOtherwise(a);
    const ended = await c.booking(a);
    // Terms cannot be accepted for it any more; the window stays until it is declined or runs out.
    assert.equal((await c.answer(a, traveller, "accept")).error, "booking_not_changeable");
    await c.leaves(a, 0);
    assert.equal(await c.sweep(), 1);
    assert.deepEqual(await c.booking(a), ended, "the earlier ending is not written over");
    assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.cause, b.scope, b.reason, b.booking, b.kind, b.delivery]),
      [["needs_review", "reconfirmation_expired", "review", "provider_cancelled", "cancelled", null, "unknown"]]);
    assert.equal((await c.answer(a, traveller, "decline")).state, "needs_review");
  });

  it("a decline after the booking was ended another way is recorded for a person, not as a full refund", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "platform", a.terms.amount, `moved-${op}`)).state, "open");
    await c.endedOtherwise(a);
    const declined = await c.answer(a, traveller, "decline");
    assert.deepEqual([declined.state, declined.cause, declined.refund_scope, declined.refund_reason],
      ["needs_review", "material_change_declined", "review", "service_unavailable"]);
    await assert.rejects(w.root.all(`UPDATE ${CHANGES} SET refund_scope='full' WHERE booking_id=$1`, [a.booking]), /material_change_record_fixed/);
  });

  it("a full-refund basis cannot be stored for a booking this record did not cancel", async () => {
    const { a, op } = await c.confirmed();
    assert.equal((await c.change(a, "buddy", a.terms.amount + 1000, `up-${op}`)).state, "open");
    for (const status of ["in_progress", "completed", "scheduled"]) {
      await assert.rejects(w.root.all(`UPDATE ${CHANGES} SET outcome='expired',decided_at=clock_timestamp(),cause='reconfirmation_expired',refund_scope='full',
        refund_reason='provider_cancelled',booking_status_after=$2 WHERE booking_id=$1 AND outcome='open'`, [a.booking, status]), /violates check constraint/);
    }
    assert.equal((await c.booking(a)).status, "scheduled");
  });

  it("neither an old acceptance nor an old decline decides revised terms", async () => {
    const { a, op, traveller } = await c.confirmed();
    const first = await c.change(a, "buddy", 4200, `first-${op}`);
    const next = await c.change(a, "platform", 4700, `next-${op}`);
    assert.deepEqual([next.change, next.steps, next.deadline], [first.change, 2, first.deadline]);
    for (const how of ["accept", "decline"] as const) {
      assert.equal((await c.answer(a, traveller, how, r.service, first)).error, "terms_changed");
    }
    assert.deepEqual(await c.basis(a), []);
    assert.equal((await c.booking(a)).status, "scheduled");
    assert.equal((await c.answer(a, traveller, "accept", r.service, next)).state, "accepted");
  });

  it("a reply for a restored window cannot decide the next window", async () => {
    const { a, op, traveller } = await c.confirmed();
    const old = await c.change(a, "traveller", 4100, `old-${op}`);
    assert.equal((await c.answer(a, traveller, "decline")).state, "restored");
    assert.equal((await c.change(a, "traveller", 4100, `old-${op}`, { agreed: null })).error, "change_key_conflict");
    const current = await c.change(a, "buddy", 4900, `current-${op}`);
    assert.notEqual(old.change, current.change);
    const late = await c.answer(a, traveller, "accept", r.service, old);
    assert.deepEqual([late.change, late.state, late.replayed], [old.change, "restored", true]);
    assert.equal((await c.answer(a, traveller, "decline")).state, "declined");
  });

  it("reusing a change key for different terms cannot silently replay an earlier price", async () => {
    const { a, op, traveller } = await c.confirmed();
    const key = `terms-${op}`;
    const first = await c.change(a, "buddy", 4100, key);
    assert.equal((await c.change(a, "buddy", 4200, key)).error, "change_key_conflict");
    assert.equal((await c.change(a, "traveller", 4100, key)).error, "change_key_conflict");
    assert.equal((await c.change(a, "buddy", 4100, key, { window: 3600 })).error, "change_key_conflict");
    const result = await c.answer(a, traveller, "accept", r.service, first);
    assert.deepEqual([result.steps, result.revised_minor, result.state], [1, 4100, "accepted"]);
  });

  it("two declines arriving at once cancel the booking once", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "buddy", a.terms.amount + 1000, `up-${op}`)).state, "open");
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const one = c.answer(a, traveller, "decline", x);
    await w.waitingOnLock(x.pid);
    const two = c.answer(a, traveller, "decline", y);
    await w.waitingTogether(x.pid, y.pid);
    await row.release();
    const results = [await one, await two];
    assert.deepEqual(results.map((v) => v.state), ["declined", "declined"], JSON.stringify(results));
    assert.equal(results.filter((v) => v.replayed === true).length, 1);
    assert.equal((await c.basis(a)).length, 1);
    assert.equal((await c.booking(a)).status, "cancelled_by_traveler");
  });

  it("an acceptance sent in time but served after the deadline ends as one expiry, and the sweep beside it does not wait for the booking", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "buddy", a.terms.amount + 1000, `up-${op}`)).state, "open");
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const accept = c.answer(a, traveller, "accept", x);
    await w.waitingOnLock(x.pid);
    await c.leaves(a, 0);
    // The sweep never waits for a booking that somebody holds. It leaves it for the next pass and comes back at once.
    // A sweep that did wait would fail here on the lock timeout, and not hang.
    await y.all("SET lock_timeout='5s'");
    assert.equal(await c.sweep(y), 0);
    assert.equal((await c.record(a)).outcome, "open");
    await row.release();
    const answered = await accept;
    assert.equal(answered.state, "expired", JSON.stringify(answered));
    assert.equal(await c.sweep(y), 0);
    assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.cause, b.scope]), [["expired", "reconfirmation_expired", "full"]]);
    assert.equal((await c.booking(a)).status, "cancelled_by_traveler");
  });

  for (const first of ["the capture", "the decline"] as const) {
    it(`a decline and a payment completing together, ${first} first: the money stays on its attempt, the cause is stored, nothing is charged again`, async () => {
      const { a, op, traveller } = await c.confirmed();
      assert.equal(await c.attempt(a, `open-${op}`), "opened");
      assert.equal((await c.change(a, "buddy", a.terms.amount + 1000, `up-${op}`)).state, "open");
      if (first === "the capture") {
        assert.deepEqual(await c.lands(a), [{ no: 1 }]);
        assert.equal((await c.answer(a, traveller, "decline")).state, "declined");
      } else {
        const x = await w.session(), y = await w.session();
        const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
        const declined = c.answer(a, traveller, "decline", x);
        await w.waitingOnLock(x.pid);
        const landed = c.lands(a, y);
        await row.release();
        assert.equal((await declined).state, "declined");
        assert.deepEqual(await landed, [{ no: 1 }]);
      }
      assert.equal((await c.booking(a)).status, "cancelled_by_traveler");
      assert.deepEqual(await c.payments(a), [{ no: 1, state: "succeeded", captured: a.terms.amount }]);
      assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.cause, b.scope, b.reason]), [["declined", "material_change_declined", "full", "provider_cancelled"]]);
      // The cancelled booking takes no new attempt (installed, 4344's appointment check).
      assert.deepEqual(await a.charge(`again-${op}`, r.service, 0, 2), { raised: "appointment_payment_review_required" });
    });
  }

  it("after a higher price that was not paid, the next price replaces it, and its payment status is Finance's answer: four cases", async () => {
    // What Finance answers is written down here by the test, for 40 paid: what is outstanding, and that something goes back.
    const cases = [
      { to: 5500, outcome: "accepted", kind: "price_increased", finance: { service_minor: 1500, refund_minor: 0 }, status: "pending", blocked: "payment_unresolved" },
      { to: 4500, outcome: "applied", kind: "price_reduced", finance: { service_minor: 500, refund_minor: 0 }, status: "pending", blocked: "payment_unresolved" },
      { to: 4000, outcome: "applied", kind: "price_reduced", finance: { service_minor: 0, refund_minor: 0 }, status: "settled", blocked: null },
      { to: 3500, outcome: "applied", kind: "price_reduced", finance: { service_minor: 0, refund_minor: 500 }, status: "refund_due", blocked: null },
    ];
    for (const k of cases) {
      const { a, op, traveller } = await c.paidForty();
      const paid = await c.payments(a);
      const fifty = await c.accepts(a, traveller, 5000, `fifty-${op}`);
      // Agreed is not paid. Until Finance has answered, the status is unknown and the service cannot start.
      assert.deepEqual(await c.price(a), { original: 4000, latest: 5000, change: fifty.change, proposed: null, step: null, superseded: 0 });
      assert.deepEqual([(await c.prices(a)).map((p) => p.status), await c.blocked(a)], [["unknown"], "finance_answer_required"]);
      await c.finance(a, { change: fifty.change, service_minor: 1000, refund_minor: 0 });
      assert.deepEqual([(await c.prices(a)).map((p) => [p.status, p.outstanding]), await c.blocked(a)], [[["pending", 1000]], "payment_unresolved"]);
      const next = await c.change(a, "buddy", k.to, `next-${op}`, { other: false });
      if (k.to > 5000) {
        // A higher price again waits for the traveller. Until then 50 is the agreed price.
        assert.equal(next.state, "open", JSON.stringify(next));
        assert.deepEqual(await c.price(a), { original: 4000, latest: 5000, change: fifty.change, proposed: 5500, step: 1, superseded: 0 });
        assert.equal(await c.blocked(a), "reconfirmation_open");
        assert.equal((await c.answer(a, traveller, "accept")).state, "accepted");
      } else assert.equal(next.state, "applied", JSON.stringify(next));
      // The decision itself supersedes the 50. Finance's last answer was about the 50 and says nothing about the new price.
      let [was, now] = await c.prices(a);
      assert.deepEqual([was.revised, was.role, was.by, was.status, was.outstanding], [5000, "superseded", now.id, "superseded", null]);
      assert.deepEqual([now.revised, now.previous, now.outcome, now.kind, now.role, now.status], [k.to, 5000, k.outcome, k.kind, "latest_price", "unknown"]);
      assert.equal(await c.blocked(a), "finance_answer_required");
      assert.deepEqual(await c.price(a), { original: 4000, latest: k.to, change: now.id, proposed: null, step: null, superseded: 1 });
      // Finance answers for the new decision. Its figure is repeated as it came; none is worked out here.
      await c.finance(a, { change: now.id, ...k.finance });
      [was, now] = await c.prices(a);
      assert.deepEqual([was.status, now.status, now.outstanding, await c.blocked(a)], ["superseded", k.status, k.finance.service_minor, k.blocked]);
      assert.deepEqual(await c.payments(a), paid, "nothing is collected or returned here");
    }
  });

  it("prices agreed one after another before any is paid: each replaces the one before, and only the last can be outstanding", async () => {
    const { a, op, traveller } = await c.paidForty();
    for (const to of [5000, 5500, 6000]) await c.accepts(a, traveller, to, `up-${to}-${op}`);
    const lower = await c.change(a, "buddy", 5800, `down-${op}`, { other: false });
    assert.equal(lower.state, "applied", JSON.stringify(lower));
    const rows = await c.prices(a);
    // The differences are of agreed prices, each from the price agreed before it. None of them says what was paid.
    assert.deepEqual(rows.map((p) => [p.revised, p.previous, p.role, p.status, p.kind, p.increase, p.decrease]), [
      [5000, 4000, "superseded", "superseded", "price_increased", 1000, 0], [5500, 5000, "superseded", "superseded", "price_increased", 500, 0],
      [6000, 5500, "superseded", "superseded", "price_increased", 500, 0], [5800, 6000, "latest_price", "unknown", "price_reduced", 0, 200]]);
    assert.deepEqual(rows.slice(0, 3).map((p) => p.by), rows.slice(1).map((p) => p.id));
    assert.deepEqual(await c.price(a), { original: 4000, latest: 5800, change: rows[3]!.id, proposed: null, step: null, superseded: 3 });
    // Finance: 40 was paid, so 18 are outstanding, although the last decision lowered the price.
    await c.finance(a, { change: rows[3]!.id, service_minor: 1800, refund_minor: 0 });
    assert.deepEqual([(await c.prices(a))[3]!.status, (await c.prices(a))[3]!.outstanding, await c.blocked(a)], ["pending", 1800, "payment_unresolved"]);
    // An answer that is about a replaced price is not taken for the last one.
    await c.finance(a, { change: rows[2]!.id, service_minor: 0, refund_minor: 0 });
    assert.deepEqual([(await c.prices(a)).map((p) => p.status), await c.blocked(a)], [["superseded", "superseded", "superseded", "unknown"], "finance_answer_required"]);
    // Decisions are never timed against their order.
    assert.equal(await w.root.one<boolean>(`SELECT bool_and(ok) FROM (SELECT decided_at>=coalesce(lag(decided_at) OVER (ORDER BY seq),decided_at) AS ok
      FROM ${CHANGES} WHERE booking_id=$1 AND outcome<>'open') t`, [a.booking]), true);
    // A price that rises again needs a new answer, although 60 was once accepted.
    assert.equal((await c.change(a, "buddy", 5900, `again-${op}`, { other: false })).state, "open");
  });

  it("an acceptance of terms that have moved since is refused, also when two changes arrived at once", async () => {
    const { a, op, traveller } = await c.paidForty();
    assert.equal((await c.change(a, "buddy", 5000, `one-${op}`, { other: false })).steps, 1);
    const due = await c.deadline(a);
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const first = c.change(a, "buddy", 5500, `two-${op}`, { other: false, window: 86400 }, x);
    await w.waitingOnLock(x.pid);
    const second = c.change(a, "platform", 6000, `three-${op}`, { window: 86400 }, y);
    await w.waitingTogether(x.pid, y.pid);
    await row.release();
    assert.deepEqual([(await first).state, (await second).state], ["open", "open"]);
    // One window, three steps, the first deadline.
    assert.equal(await w.root.one<number>(`SELECT count(*)::int FROM ${CHANGES} WHERE booking_id=$1`, [a.booking]), 1);
    assert.equal(await c.deadline(a), due);
    const last = await w.root.one<number>(`SELECT s.revised_minor::int FROM public.rab_material_change_steps s JOIN ${CHANGES} m ON m.id=s.change_id WHERE m.booking_id=$1 AND s.step_no=3`, [a.booking]);
    // The traveller answers what they saw first.
    const stale = await c.answer(a, traveller, "accept", r.service, 1);
    assert.deepEqual([stale.error, stale.state, stale.steps], ["terms_changed", "open", 3]);
    assert.equal((await c.answer(a, traveller, "accept", r.service, null)).error, "seen_step_required");
    assert.deepEqual(await c.prices(a), [], "nothing was accepted");
    const accepted = await c.answer(a, traveller, "accept", r.service, 3);
    assert.deepEqual([accepted.state, accepted.revised_minor], ["accepted", last]);
    // The first answer arriving again finds the decision and changes nothing.
    const late = await c.answer(a, traveller, "accept", r.service, 1);
    assert.deepEqual([late.state, late.error, late.revised_minor], ["accepted", "terms_changed", last]);
    assert.equal((await c.prices(a)).length, 1);
  });

  it("a price can change while a payment is under way: the decision is recorded, no payment is touched, and the status waits for Finance", async () => {
    // The payment under way is the booking's own. A further charge is the capture owner's and cannot be stored in this world.
    const { a, op, traveller } = await c.confirmed();
    assert.equal(await c.attempt(a, `pay-${op}`), "opened");
    const during = await c.payments(a);
    assert.equal((await c.change(a, "buddy", 3500, `lower-${op}`, { other: false })).state, "applied");
    assert.equal((await c.change(a, "buddy", 4500, `up-${op}`, { other: false })).state, "open");
    assert.equal((await c.answer(a, traveller, "accept")).state, "accepted");
    assert.deepEqual(await c.payments(a), during);
    const decided = await c.prices(a);
    assert.deepEqual(decided.map((p) => [p.revised, p.role, p.status]), [[3500, "superseded", "superseded"], [4500, "latest_price", "unknown"]]);
    // The payment can still be captured: that holds the start whatever Finance says, also "nothing is owed".
    assert.equal(await c.blocked(a), "payment_unresolved");
    await c.finance(a, { change: decided[1]!.id, service_minor: 0, refund_minor: 0 });
    assert.deepEqual([(await c.prices(a))[1]!.status, await c.blocked(a)], ["settled", "payment_unresolved"]);
    await assert.rejects(c.starts(a), /booking_start_blocked/);
    await c.finance(a, null);
    // The payment goes through, for the first price. Nothing here changes by it.
    assert.equal((await c.lands(a)).length, 1);
    assert.deepEqual(await c.prices(a), decided);
    assert.equal(await c.blocked(a), "finance_answer_required");
    await c.finance(a, { change: decided[1]!.id, service_minor: 500, refund_minor: 0 });
    assert.deepEqual([(await c.prices(a))[1]!.status, await c.blocked(a)], ["pending", "payment_unresolved"]);
  });

  it("declining, running out or cancelling while a payment is outstanding: the booking is cancelled and nothing more is asked for its price", async () => {
    for (const how of ["decline", "expire", "cancel", "cancel with no change open"] as const) {
      const { a, op, traveller } = await c.paidForty();
      const fifty = await c.accepts(a, traveller, 5000, `fifty-${op}`);
      await c.finance(a, { change: fifty.change, service_minor: 1000, refund_minor: 0 });
      assert.equal((await c.prices(a))[0]!.status, "pending");
      if (how !== "cancel with no change open") assert.equal((await c.change(a, "buddy", 5000, `moved-${op}`)).state, "open");
      if (how === "decline") assert.equal((await c.answer(a, traveller, "decline")).state, "declined");
      else if (how === "expire") { await c.leaves(a, 0); assert.equal(await c.sweep(), 1); }
      else assert.equal(await a.cancel(), 1);
      assert.equal((await c.booking(a)).status, "cancelled_by_traveler", how);
      // Finance's last answer still says 10 outstanding. The booking is cancelled, so the status here is that and nothing else.
      assert.deepEqual((await c.prices(a)).map((p) => [p.revised, p.role, p.status]), [[5000, "latest_price", "cancelled"]], how);
      // What goes back is Finance's, from the cause: everything, where an imposed change was refused.
      const cause = (await c.basis(a)).filter((b) => b.kind === "cancelled").map((b) => [b.scope, b.original]);
      assert.deepEqual(cause, how === "cancel with no change open" ? [] : [["full", 5000]], how);
      assert.equal((await c.change(a, "buddy", 5500, `late-${op}`, { other: false })).error, "booking_not_changeable");
    }
  });

  it("a payment that goes through after its price was replaced changes nothing here, and an answer about a replaced price activates nothing", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal(await c.attempt(a, `pay-${op}`), "opened");
    const fifty = await c.accepts(a, traveller, 5000, `fifty-${op}`);
    const more = await c.accepts(a, traveller, 5500, `more-${op}`);
    const before = [await c.prices(a), await c.price(a)];
    assert.deepEqual(before[0].map((p: Json) => [p.revised, p.role]), [[5000, "superseded"], [5500, "latest_price"]]);
    assert.equal((await c.lands(a)).length, 1);
    assert.deepEqual([await c.prices(a), await c.price(a)], before);
    // Finance's answer names the replaced 50 as settled: the 55 is not settled by it, and the 50 is not agreed again.
    await c.finance(a, { change: fifty.change, service_minor: 0, refund_minor: 0 });
    assert.deepEqual([(await c.prices(a)).map((p) => p.status), (await c.price(a)).latest, await c.blocked(a)], [["superseded", "unknown"], 5500, "finance_answer_required"]);
    await c.finance(a, { change: more.change, service_minor: 1500, refund_minor: 0 });
    assert.deepEqual([(await c.prices(a)).map((p) => p.status), await c.blocked(a)], [["superseded", "pending"], "payment_unresolved"]);
    // A decided price is a fixed record, whatever is paid afterwards.
    await assert.rejects(w.root.all(`UPDATE ${CHANGES} SET revised_minor=5000 WHERE id=$1`, [more.change]), /material_change_record_fixed/);
    await assert.rejects(w.root.all(`UPDATE ${CHANGES} SET outcome='open',decided_at=NULL WHERE id=$1`, [fifty.change]), /material_change_record_fixed/);
  });

  it("price, meeting point and co-hosts changed together are one window, one deadline and one answer", async () => {
    const { a, op, traveller } = await c.paidForty();
    assert.equal((await c.change(a, "buddy", 4500, `price-${op}`, { other: false })).state, "open");
    const due = await c.deadline(a);
    assert.equal((await c.change(a, "buddy", 4500, `meeting-point-${op}`, { other: true, window: 86400 })).steps, 2);
    assert.equal((await c.change(a, "platform", 4700, `co-host-${op}`, { other: true, window: 86400 })).steps, 3);
    assert.equal(await c.deadline(a), due);
    assert.deepEqual(await c.price(a), { original: 4000, latest: 4000, change: null, proposed: 4700, step: 3, superseded: 0 });
    assert.deepEqual(await w.root.all(`SELECT s.step_no AS no,s.initiator,s.revised_minor::int AS revised,s.other_terms AS other,s.reference
        FROM public.rab_material_change_steps s JOIN ${CHANGES} m ON m.id=s.change_id WHERE m.booking_id=$1 ORDER BY s.step_no`, [a.booking]), [
      { no: 1, initiator: "buddy", revised: 4500, other: false, reference: `fixture change price-${op}` },
      { no: 2, initiator: "buddy", revised: 4500, other: true, reference: `fixture change meeting-point-${op}` },
      { no: 3, initiator: "platform", revised: 4700, other: true, reference: `fixture change co-host-${op}` }]);
    // An answer to the price alone is not an answer to the three together.
    assert.equal((await c.answer(a, traveller, "accept", r.service, 1)).error, "terms_changed");
    const accepted = await c.answer(a, traveller, "accept");
    assert.equal(accepted.state, "accepted", JSON.stringify(accepted));
    const [row] = await w.root.all<Json>(`SELECT kind,increase_minor::int AS increase,change_reference AS reference,booking_original_minor::int AS first,decided_by,initiator,price_role AS role
      FROM public.rab_material_change_refund_basis WHERE booking_id=$1`, [a.booking]);
    assert.deepEqual(row, { kind: "price_increased", increase: 700, reference: `fixture change co-host-${op}`, first: 4000, decided_by: traveller, initiator: "buddy", role: "latest_price" });
    // Other terms changed again at the same price: accepted, and it is not a price decision. The 47 stays the one that set the price.
    assert.equal((await c.change(a, "buddy", 4700, `moved-${op}`, { other: true })).state, "open");
    assert.equal((await c.answer(a, traveller, "accept")).state, "accepted");
    assert.deepEqual([(await c.prices(a)).map((p) => [p.revised, p.role]), (await c.price(a)).change], [[[4700, "latest_price"]], accepted.change]);
    // A lower price that comes with other terms waits too, and is a price decision once it is accepted.
    assert.equal((await c.change(a, "buddy", 4200, `both-${op}`, { other: true })).state, "open");
    const lower = await c.answer(a, traveller, "accept");
    assert.deepEqual([lower.state, lower.refund_scope], ["accepted", "difference"]);
    assert.deepEqual((await c.prices(a)).map((p) => [p.revised, p.role, p.kind, p.decrease]), [[4700, "superseded", "price_increased", 0], [4200, "latest_price", "price_reduced", 500]]);
  });

  it("a window names who set its final price: a lower price the Buddy sets in a window the platform opened is the Buddy's", async () => {
    const who = (a: Appointment) => w.root.all<Json>(`SELECT initiator,price_set_by AS by,agreed_by AS agreed,revised_minor::int AS revised,kind FROM public.rab_material_change_refund_basis
      WHERE booking_id=$1 ORDER BY seq`, [a.booking]);
    const { a, op, traveller } = await c.paidForty();
    assert.equal((await c.change(a, "platform", 5000, `dearer-${op}`, { other: false })).state, "open");
    const cheaper = await c.change(a, "buddy", 3500, `cheaper-${op}`, { other: false });
    // Nothing but the price was ever proposed, and it is now lower: it applies at once, with nothing to answer.
    assert.deepEqual([cheaper.steps, cheaper.state], [2, "applied"]);
    void traveller;
    // The platform stays answerable for the window. The price is the Buddy's own, so nobody else had to agree to it.
    assert.deepEqual(await who(a), [{ initiator: "platform", by: "buddy", agreed: null, revised: 3500, kind: "price_reduced" }]);
    // The platform changes other terms at the Buddy's lower price: it needs the Buddy's agreement, and the price is still the Buddy's.
    const next = await c.paidForty();
    assert.equal((await c.change(next.a, "buddy", 3500, `cheaper-${next.op}`)).state, "open");
    assert.equal((await c.change(next.a, "platform", 3500, `moved-${next.op}`)).error, "buddy_agreement_required");
    assert.equal((await c.change(next.a, "platform", 3500, `moved-agreed-${next.op}`, { agreed: next.a.providers[0] })).steps, 2);
    assert.equal((await c.answer(next.a, next.traveller, "accept")).state, "accepted");
    assert.deepEqual(await who(next.a), [{ initiator: "buddy", by: "buddy", agreed: next.a.providers[0], revised: 3500, kind: "price_reduced" }]);
    // The platform sets a lower price with the Buddy's agreement, and the Buddy then changes other terms: the agreement to the price stays shown.
    const last = await c.paidForty();
    assert.equal((await c.change(last.a, "platform", 3600, `cut-${last.op}`, { agreed: last.a.providers[0] })).state, "open");
    assert.equal((await c.change(last.a, "buddy", 3600, `moved-${last.op}`)).steps, 2);
    assert.equal((await c.answer(last.a, last.traveller, "accept")).state, "accepted");
    assert.deepEqual(await who(last.a), [{ initiator: "platform", by: "platform", agreed: last.a.providers[0], revised: 3600, kind: "price_reduced" }]);
  });

  it("a price written onto an agreed booking in place, as the older change route does, is refused: the record is the one way", async () => {
    // What the older route writes once the other party accepted a price, and what the add-on route writes.
    const routeWrite = (a: Appointment, total: string) => w.root.all(
      `UPDATE public.rent_buddy_bookings SET total_usd=${total},updated_at=now() WHERE id=$1 AND status IN ('requested','confirmed','scheduled')`, [a.booking]);
    const { a, traveller } = await c.paidForty();
    // A booking from the quote path is fixed by the installed rule already. Nothing is added for it.
    await assert.rejects(routeWrite(a, "30"), /immutable_appointment_terms/);
    await c.unquoted(a);
    const before = await c.figures(a);
    assert.deepEqual([before.reviewed, before.force], [4000, 4000]);
    const paid = await c.payments(a);
    for (const total of ["30", "total_usd-10", "total_usd+15"]) await assert.rejects(routeWrite(a, total), /booking_price_change_unrecorded/, total);
    await assert.rejects(w.root.all("UPDATE public.rent_buddy_bookings SET reviewed_total_minor=3000 WHERE id=$1", [a.booking]), /booking_price_change_unrecorded/);
    assert.deepEqual([await c.figures(a), await c.payments(a), await c.basis(a)], [before, paid, []]);
    // Anything else the route writes is not this rule's.
    await w.root.all("UPDATE public.rent_buddy_bookings SET updated_at=now(),total_usd=total_usd WHERE id=$1", [a.booking]);
    // The recorded way works, leaves the booking's own figures as reviewed, and gives the price in force.
    const lower = await c.change(a, "buddy", 3000, `lower-${a.booking}`, { other: false });
    assert.equal(lower.state, "applied", JSON.stringify(lower));
    assert.deepEqual(await c.figures(a), { ...before, force: 3000 });
    assert.deepEqual((await c.basis(a)).map((b) => [b.kind, b.scope, b.original, b.revised]), [["price_reduced", "difference", 4000, 3000]]);
    // A higher price that waits for its answer is not in force. Accepted, it is.
    assert.equal((await c.change(a, "buddy", 3600, `up-${a.booking}`, { other: false })).state, "open");
    assert.equal((await c.figures(a)).force, 3000);
    assert.equal((await c.answer(a, traveller, "accept")).state, "accepted");
    assert.equal((await c.figures(a)).force, 3600);
    await assert.rejects(routeWrite(a, "36"), /booking_price_change_unrecorded/, "also not to the agreed price: these records do not write the booking");
    // Once the service has begun the price is as fixed.
    await c.beganAnyway(a);
    await assert.rejects(w.root.all("UPDATE public.rent_buddy_bookings SET total_usd=30 WHERE id=$1", [a.booking]), /booking_price_change_unrecorded/);
    // A booking that is not agreed yet, and one without a reviewed total, are left as they are.
    const early = await c.confirmed();
    await c.unquoted(early.a, ",status='requested'");
    await routeWrite(early.a, "30");
    const legacy = await c.confirmed();
    await c.unquoted(legacy.a, ",reviewed_total_minor=NULL");
    await routeWrite(legacy.a, "total_usd+1");
    assert.deepEqual([(await c.figures(early.a)).total, (await c.figures(legacy.a)).total, (await c.figures(legacy.a)).force], [30, before.total + 1, null]);
    // The price moved to 30 before the Buddy accepted, and only the booking's total moved with it. Once agreed, 30 is the
    // price in force, not the 40 that was reviewed: 35 is a higher price for the traveller to answer, and 25 gives 5 back.
    await c.unquoted(early.a, ",status='scheduled'");
    assert.deepEqual(await c.figures(early.a), { total: 30, reviewed: 4000, force: 3000 });
    const dearer = await c.change(early.a, "buddy", 3500, `dearer-${early.a.booking}`, { other: false });
    assert.deepEqual([dearer.state, dearer.original_minor], ["open", 3000]);
    const cheaper = await c.change(early.a, "buddy", 2500, `cheaper-${early.a.booking}`, { other: false });
    assert.equal(cheaper.state, "applied", JSON.stringify(cheaper));
    assert.deepEqual((await c.basis(early.a)).map((b) => [b.kind, b.original, b.revised, b.decrease]), [["price_reduced", 3000, 2500, 500]]);
    assert.equal((await c.figures(early.a)).force, 2500);
    assert.equal((await c.change(legacy.a, "buddy", 3000, `legacy-${legacy.a.booking}`, { other: false })).error, "reviewed_total_required");
    for (const role of ["anon", "authenticated"])
      assert.equal(await w.root.one<boolean>("SELECT has_function_privilege($1,'public.rab_material_change_price_in_force(uuid)','EXECUTE')", [role]), false);
  });

  it("an answer names its change: sent again after another window opened, it is the old answer and the new window is left alone", async () => {
    const { a, op, traveller } = await c.paidForty();
    const first = await c.change(a, "buddy", 4500, `a-${op}`, { other: false });
    assert.equal((await c.answer(a, traveller, "accept", r.service, 1, first.change)).state, "accepted");
    // The reply was lost. Before the app sends the answer again, the Buddy proposes something else. It is also at step 1.
    const second = await c.change(a, "buddy", 6000, `b-${op}`, { other: false });
    assert.deepEqual([second.state, second.steps, second.change !== first.change], ["open", 1, true]);
    const again = await c.answer(a, traveller, "accept", r.service, 1, first.change);
    assert.deepEqual([again.change, again.state, again.revised_minor, again.replayed], [first.change, "accepted", 4500, true]);
    assert.deepEqual([(await c.record(a)).outcome, (await c.price(a)).latest, (await c.price(a)).proposed], ["open", 4500, 6000], "60 was never seen and is not accepted");
    // An answer has to say what it answers, and a change of another booking is not one of this booking's.
    const other = await c.paidForty();
    const theirs = await c.change(other.a, "buddy", 5000, `c-${other.op}`, { other: false });
    for (const what of ["accept", "decline"] as const) {
      assert.equal((await c.answer(a, traveller, what, r.service, 1, null)).error, "change_required");
      assert.equal((await c.answer(a, traveller, what, r.service, 1, theirs.change)).error, "no_such_change");
      assert.equal((await c.answer(a, traveller, what, r.service, 1, randomUUID())).error, "no_such_change");
    }
    assert.deepEqual([(await c.record(a)).outcome, (await c.record(other.a)).outcome, (await c.booking(a)).status], ["open", "open", "scheduled"]);
    // The mirror: the traveller declines their own request, and the decline is sent again after the Buddy imposed a change.
    const m = await c.paidForty();
    const own = await c.change(m.a, "traveller", 4000, `own-${m.op}`);
    assert.equal(own.state, "open", JSON.stringify(own));
    assert.equal((await c.answer(m.a, m.traveller, "decline", r.service, undefined, own.change)).state, "restored");
    const imposed = await c.change(m.a, "buddy", 5000, `imposed-${m.op}`);
    assert.equal(imposed.state, "open");
    const late = await c.answer(m.a, m.traveller, "decline", r.service, undefined, own.change);
    assert.deepEqual([late.change, late.state, late.replayed], [own.change, "restored", true]);
    assert.deepEqual([(await c.record(m.a)).outcome, (await c.booking(m.a)).status], ["open", "scheduled"], "the imposed change is not declined and the booking is not cancelled");
    // Named, the imposed change is declined.
    assert.equal((await c.answer(m.a, m.traveller, "decline", r.service, undefined, imposed.change)).state, "declined");
    assert.equal((await c.booking(m.a)).status, "cancelled_by_traveler");
  });

  it("a cancellation that another rule refuses does not stop the sweep for other bookings, and the full basis still follows", async () => {
    const held = await c.confirmed(), free = await c.confirmed(), ended = await c.confirmed();
    for (const k of [free, held, ended]) { assert.equal((await c.change(k.a, "buddy", 5000, `up-${k.op}`)).state, "open"); await c.leaves(k.a, 0); }
    // A delay was reported for one of them and still waits. The installed rule refuses its cancellation.
    await c.delayWaits(held.a);
    await c.delayWaits(ended.a);
    assert.equal(await c.sweep(), 1);
    assert.deepEqual([(await c.record(free.a)).outcome, (await c.record(free.a)).scope, (await c.booking(free.a)).status], ["expired", "full", "cancelled_by_traveler"]);
    for (const k of [held, ended])
      assert.deepEqual([(await c.record(k.a)).outcome, (await c.record(k.a)).refused, (await c.booking(k.a)).status], ["open", "rescue_review_required", "scheduled"]);
    // Later passes go on working, and an answer or a further change to the held booking is told why nothing happens.
    assert.equal(await c.sweep(), 0);
    const declined = await c.answer(held.a, held.traveller, "decline");
    assert.deepEqual([declined.state, declined.error, declined.cancellation_refused], ["open", "cancellation_refused", "rescue_review_required"]);
    const more = await c.change(held.a, "buddy", 5500, `more-${held.op}`);
    assert.deepEqual([more.state, more.error, more.steps], ["open", "cancellation_refused", 1]);
    // The service cannot start either. The installed delay rule answers first; without it this draft's start rule would.
    await assert.rejects(c.starts(held.a), /rescue_review_required/);
    assert.equal(await c.blocked(held.a), "reconfirmation_open");
    // The delay case ends without ending the booking: the next pass cancels it, as run out when it was due. The decline above
    // came after the deadline and was too late, so this is an expiry.
    await c.delayWaits(held.a, false);
    assert.equal(await c.sweep(), 1);
    const done = await c.record(held.a);
    assert.deepEqual([done.outcome, done.scope, done.cause, done.after, done.by, done.refused, (await c.booking(held.a)).status],
      ["expired", "full", "reconfirmation_expired", "cancelled_by_traveler", null, "rescue_review_required", "cancelled_by_traveler"]);
    // Or the delay case ends the booking itself. The window had run out before, so the basis is full whoever ended it.
    await c.delayWaits(ended.a, false);
    await w.root.all("UPDATE public.rent_buddy_bookings SET status='cancelled',cancelled_at=now() WHERE id=$1", [ended.a.booking]);
    const closed = await c.record(ended.a);
    assert.deepEqual([closed.outcome, closed.scope, closed.cause, closed.after, closed.by], ["expired", "full", "reconfirmation_expired", "cancelled", null]);
    assert.equal(await c.sweep(), 0);
    // Before the deadline, a cancellation by somebody else is not decided by the owner: the window stays, and ends for a person to look at.
    const early = await c.confirmed();
    assert.equal((await c.change(early.a, "buddy", 5000, `up-${early.op}`)).state, "open");
    await w.root.all("UPDATE public.rent_buddy_bookings SET status='cancelled',cancelled_at=now() WHERE id=$1", [early.a.booking]);
    assert.equal((await c.record(early.a)).outcome, "open");
    await c.leaves(early.a, 0);
    assert.equal(await c.sweep(), 1);
    assert.deepEqual([(await c.record(early.a)).outcome, (await c.record(early.a)).scope], ["needs_review", "review"]);
  });

  it("a decline that another rule refuses is kept: the window ends as declined with a full basis, however the booking ends", async () => {
    // The traveller declines well before the deadline, while a reported delay waits.
    const swept = await c.confirmed(), ended = await c.confirmed(), again = await c.confirmed();
    for (const k of [swept, ended, again]) {
      assert.equal((await c.change(k.a, "buddy", 5000, `up-${k.op}`)).state, "open");
      await c.delayWaits(k.a);
      const refused = await c.answer(k.a, k.traveller, "decline");
      assert.deepEqual([refused.state, refused.error, refused.decline_pending], ["open", "cancellation_refused", true]);
      assert.equal(await w.root.one<boolean>("SELECT proposed_decline_pending FROM public.rab_material_change_price_state WHERE booking_id=$1", [k.a.booking]), true);
    }
    // The service would have begun between the decline and the cancellation. The decline counts from when it was made.
    for (const k of [swept, ended]) await c.startsJustAfterDecline(k.a);
    // Nothing more can be done to such a window: no further terms, and no acceptance after the decline.
    assert.equal((await c.change(swept.a, "buddy", 5500, `more-${swept.op}`)).error, "cancellation_refused");
    assert.deepEqual([(await c.answer(swept.a, swept.traveller, "accept")).error, (await c.record(swept.a)).outcome], ["cancellation_refused", "open"]);
    // The sweep tries a kept decline on every pass, deadline or not. While the delay waits, nothing closes.
    assert.equal(await c.sweep(), 0);
    // The delay case ends without ending the booking: the next pass cancels it, as the traveller's decline.
    await c.delayWaits(swept.a, false);
    assert.equal(await c.sweep(), 1);
    const one = await c.record(swept.a);
    assert.deepEqual([one.outcome, one.scope, one.cause, one.after, one.by, one.delivery], ["declined", "full", "material_change_declined", "cancelled_by_traveler", swept.traveller, "not_started"]);
    assert.equal(await w.root.one<boolean>(`SELECT b.cancelled_at=m.decline_pending_at FROM public.rent_buddy_bookings b JOIN ${CHANGES} m ON m.booking_id=b.id WHERE b.id=$1`, [swept.a.booking]), true);
    // Or the delay case ends the booking itself, before the deadline. It is still the traveller's decline, with a full basis.
    await c.delayWaits(ended.a, false);
    await w.root.all("UPDATE public.rent_buddy_bookings SET status='cancelled',cancelled_at=now() WHERE id=$1", [ended.a.booking]);
    const two = await c.record(ended.a);
    assert.deepEqual([two.outcome, two.scope, two.cause, two.after, two.by, two.delivery], ["declined", "full", "material_change_declined", "cancelled", ended.traveller, "not_started"]);
    // Or the traveller sends the decline again once the delay case is over.
    await c.delayWaits(again.a, false);
    const three = await c.answer(again.a, again.traveller, "decline");
    assert.deepEqual([three.state, three.refund_scope, (await c.booking(again.a)).status], ["declined", "full", "cancelled_by_traveler"]);
    assert.equal(await c.sweep(), 0);
  });

  it("a locked first booking does not consume the sweep limit or starve the next booking", async () => {
    const first = await c.confirmed(), next = await c.confirmed();
    for (const k of [first, next]) {
      assert.equal((await c.change(k.a, "buddy", 5000, `busy-${k.op}`)).state, "open");
      await c.leaves(k.a, 0);
    }
    const pass = () => r.call<number>(r.service, "SELECT public.rab_material_change_expire_due(1) v", []);
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [first.a.booking]);
    try {
      assert.equal(await pass(), 1);
      assert.equal((await c.record(first.a)).outcome, "open");
      assert.equal((await c.record(next.a)).outcome, "expired");
      assert.equal(await pass(), 0);
    } finally { await row.release(); }
    assert.equal(await pass(), 1);
    assert.equal((await c.record(first.a)).outcome, "expired");
  });

  it("the sweep closes at most as many windows as it is told to in one pass, and the rest on the next", async () => {
    const ks = [await c.confirmed(), await c.confirmed(), await c.confirmed()];
    for (const k of ks) { assert.equal((await c.change(k.a, "buddy", 5000, `up-${k.op}`)).state, "open"); await c.leaves(k.a, 0); }
    const pass = (limit: number) => r.call<number>(r.service, "SELECT public.rab_material_change_expire_due($1) v", [limit]);
    assert.deepEqual([await pass(2), await pass(2), await pass(2)], [2, 1, 0]);
    for (const k of ks) assert.equal((await c.record(k.a)).outcome, "expired");
  });

  it("a Buddy's answer to the traveller's own request, up to the price the traveller asked for, imposes nothing", async () => {
    // 40 agreed. The traveller asks for something worth 60; the Buddy makes it 55, then repeats the 60.
    const { a, op } = await c.paidForty();
    assert.equal((await c.change(a, "traveller", 6000, `ask-${op}`, { other: false })).state, "open");
    const less = await c.change(a, "buddy", 5500, `less-${op}`, { other: false });
    const same = await c.change(a, "buddy", 6000, `same-${op}`, { other: false });
    assert.deepEqual([less.state, less.initiator, same.state, same.initiator], ["open", "traveller", "open", "traveller"]);
    // Left unanswered, the request restores the booking. Nothing is cancelled.
    await c.leaves(a, 0);
    assert.equal(await c.sweep(), 1);
    assert.deepEqual([(await c.record(a)).outcome, (await c.record(a)).scope, (await c.booking(a)).status, (await c.figures(a)).force], ["restored", "original_policy", "scheduled", 4000]);
    // More than the traveller asked for is imposed, and so are other terms.
    const over = await c.paidForty();
    assert.equal((await c.change(over.a, "traveller", 6000, `ask-${over.op}`, { other: false })).state, "open");
    assert.equal((await c.change(over.a, "buddy", 6500, `over-${over.op}`, { other: false })).initiator, "buddy");
    const terms = await c.paidForty();
    assert.equal((await c.change(terms.a, "traveller", 6000, `ask-${terms.op}`, { other: false })).state, "open");
    assert.equal((await c.change(terms.a, "buddy", 5500, `terms-${terms.op}`, { other: true })).initiator, "buddy");
    // The traveller asked for less, with other terms. A price between that and the agreed one puts nothing at risk either.
    const cheaper = await c.paidForty();
    assert.equal((await c.change(cheaper.a, "traveller", 3000, `ask-${cheaper.op}`)).state, "open");
    assert.equal((await c.change(cheaper.a, "buddy", 3500, `counter-${cheaper.op}`, { other: false })).initiator, "traveller");
    // What counts is the price the traveller asked for last. They asked for 60, came down to 45, and the Buddy alone sets 60.
    const last = await c.paidForty();
    assert.equal((await c.change(last.a, "traveller", 6000, `ask-${last.op}`, { other: false })).state, "open");
    assert.equal((await c.change(last.a, "traveller", 4500, `lower-${last.op}`, { other: false })).initiator, "traveller");
    assert.equal((await c.change(last.a, "buddy", 6000, `alone-${last.op}`, { other: false })).initiator, "buddy");
  });

  it("a decline from before a window changed hands is not taken: it would cancel where the traveller meant to restore, or the reverse", async () => {
    // 40 agreed. The traveller asks for 60. The Buddy sets 65: the window is the Buddy's now.
    const { a, op, traveller } = await c.paidForty();
    const asked = await c.change(a, "traveller", 6000, `ask-${op}`, { other: false });
    const over = await c.change(a, "buddy", 6500, `over-${op}`, { other: false });
    assert.deepEqual([over.change, over.initiator], [asked.change, "buddy"]);
    // On a screen loaded before that, the traveller declines what they take for their own request. Nothing is cancelled.
    for (const seen of [1, null]) {
      const stale = await c.answer(a, traveller, "decline", r.service, seen);
      assert.deepEqual([stale.state, stale.error, (await c.booking(a)).status], ["open", "terms_changed", "scheduled"], String(seen));
    }
    assert.equal(await c.hands(a), 2);
    // Having seen the 65, the decline is a decline of imposed terms.
    const declined = await c.answer(a, traveller, "decline", r.service, 2);
    assert.deepEqual([declined.state, declined.refund_scope, (await c.booking(a)).status], ["declined", "full", "cancelled_by_traveler"]);
    // The Buddy comes back to the 60 the traveller asked for: the window is handed back, and silence restores the booking.
    const back = await c.paidForty();
    assert.equal((await c.change(back.a, "traveller", 6000, `ask-${back.op}`, { other: false })).state, "open");
    assert.equal((await c.change(back.a, "buddy", 6500, `over-${back.op}`, { other: false })).initiator, "buddy");
    const returned = await c.change(back.a, "buddy", 6000, `back-${back.op}`, { other: false });
    assert.deepEqual([returned.state, returned.initiator, await c.hands(back.a)], ["open", "traveller", 3]);
    // A decline from when it was imposed meant a cancellation with a full refund. It is not turned into a restoring one.
    const meant = await c.answer(back.a, back.traveller, "decline", r.service, 2);
    assert.deepEqual([meant.state, meant.error], ["open", "terms_changed"]);
    await c.leaves(back.a, 0);
    assert.equal(await c.sweep(), 1);
    assert.deepEqual([(await c.record(back.a)).outcome, (await c.record(back.a)).scope, (await c.booking(back.a)).status], ["restored", "original_policy", "scheduled"]);
    // Other terms that somebody else added are not taken back by a price: that window stays imposed.
    const terms = await c.paidForty();
    assert.equal((await c.change(terms.a, "traveller", 6000, `ask-${terms.op}`, { other: false })).state, "open");
    assert.equal((await c.change(terms.a, "buddy", 6000, `terms-${terms.op}`, { other: true })).initiator, "buddy");
    assert.equal((await c.change(terms.a, "buddy", 6000, `again-${terms.op}`, { other: false })).initiator, "buddy");
    // A decline still needs its step even with the same owner. A window that began imposed is never handed over.
    const plain = await c.paidForty();
    assert.equal((await c.change(plain.a, "buddy", 5000, `up-${plain.op}`)).state, "open");
    assert.equal((await c.change(plain.a, "traveller", 5000, `same-${plain.op}`, { other: false })).initiator, "buddy");
    assert.equal((await c.answer(plain.a, plain.traveller, "decline", r.service, null)).error, "seen_step_required");
    assert.equal((await c.answer(plain.a, plain.traveller, "decline")).state, "declined");
  });

  // What the cancellation route and the no-show routes meet, for the tests on a kept full refund below.
  const check = (a: Appointment, change: string | null, seen: number | null, showedReview = false) =>
    r.call<string | null>(r.service, "SELECT public.rab_material_change_cancellation_check($1,$2,$3,$4) v", [a.booking, change, seen, showedReview]);
  const previewCancel = (a: Appointment, actor: string) =>
    r.call<Json | null>(r.service, "SELECT public.rab_material_change_cancel_preview($1,$2) v", [a.booking, actor]);
  const cancelReviewed = (a: Appointment, actor: string, change: string | null, step: number | null, review = false) =>
    r.call<string>(r.service, "SELECT public.rab_material_change_cancel_booking($1,$2,$3,$4,$5,$6,true) v",
      [a.booking, actor, change, step, review, "Changed plans"]);
  const kept = async (a: Appointment, at: string | null = null) =>
    (await r.call<Json | null>(r.service, "SELECT public.rab_material_change_kept_basis($1,$2::timestamptz) v", [a.booking, at])) as Json | null;
  const records = (a: Appointment) => w.root.all<Json>(`SELECT id,outcome,initiator,refund_scope AS scope,refund_reason AS reason,cause,kept_from AS source,decided_by AS by,delivery,
    original_minor::int AS original,revised_minor::int AS revised,(SELECT count(*)::int FROM public.rab_material_change_steps s WHERE s.change_id=m.id) AS steps
    FROM ${CHANGES} m WHERE booking_id=$1 ORDER BY seq`, [a.booking]);
  /** The Buddy reports a no-show as the routes do: the report first, then the booking. What each of the two met. */
  const noShow = async (a: Appointment) => {
    const met: Array<string | null> = [];
    for (const [sql, args] of [
      [`INSERT INTO public.rent_buddy_safety_events(booking_id,actor_user_id,target_user_id,event_type,event_status,metadata)
        SELECT id,$2,traveler_id,'no_show','open','{}' FROM public.rent_buddy_bookings WHERE id=$1`, [a.booking, a.providers[0]]],
      ["UPDATE public.rent_buddy_bookings SET status='no_show_pending',updated_at=now() WHERE id=$1 AND status IN ('confirmed','scheduled')", [a.booking]],
    ] as Array<[string, unknown[]]>) {
      try { await w.root.all(sql, args); met.push(null); } catch (e) { met.push(/booking_no_show_blocked/.test(String((e as Error).message)) ? "booking_no_show_blocked" : String((e as Error).message)); }
    }
    return met;
  };
  const BLOCKED = ["booking_no_show_blocked", "booking_no_show_blocked"];
  /** Fixture only: an ordinary booking, which has a local date and time and no instant of its own. */
  const ordinary = async (a: Appointment, date: string, time: string) => {
    await w.root.all("SET session_replication_role=replica");
    try { await w.root.all(`UPDATE public.rent_buddy_bookings SET rab_starts_at=NULL,booking_date=${date},start_time=${time} WHERE id=$1`, [a.booking]); }
    finally { await w.root.all("SET session_replication_role=origin"); }
  };
  /** 40 paid; the traveller asks for 60 and the Buddy sets 65: terms are imposed on the traveller's request. */
  const imposed = async (before?: (a: Appointment) => Promise<string | undefined>) => {
    const k = await c.paidForty();
    const starts = before ? await before(k.a) : undefined;
    const asked = await c.change(k.a, "traveller", 6000, `ask-${k.op}`, { other: false, starts });
    assert.equal((await c.change(k.a, "buddy", 6500, `over-${k.op}`, { other: false, starts })).initiator, "buddy");
    return { ...k, change: asked.change as string };
  };
  const IN_THREE_DAYS = "((clock_timestamp() AT TIME ZONE 'UTC')::date+3)";

  it("a pending delay blocks reviewed cancellation and leaves the appointment scheduled", async () => {
    const {a, traveller} = await c.paidForty();
    await c.delayWaits(a);
    // BuddyWorld.call returns SQL exceptions as data. Require the exact reason
    // and verify that neither the booking nor either notification record changed.
    assert.deepEqual(await cancelReviewed(a, traveller, null, null), { raised: "rescue_review_required" });
    assert.equal(await w.root.one<number>("SELECT count(*)::int FROM public.buddy_booking_events WHERE booking_id=$1 AND event='cancelled_by_traveler'", [a.booking]), 0);
    assert.equal(await w.root.one<number>("SELECT count(*)::int FROM public.rab_material_change_cancel_notices WHERE booking_id=$1", [a.booking]), 0);
    assert.equal((await c.booking(a)).status, "scheduled");
  });

  it("records one cancellation event and recovers a lost notice lease without a second cancellation", async () => {
    const {a, traveller} = await c.paidForty();
    const stuck = () => w.root.one<number>("SELECT public.rab_material_change_stuck_cancel(2)");
    const priorStuck = await stuck();
    const claim = () => w.root.all<Json>("SELECT * FROM public.rab_material_change_claim_cancel($1)", [a.booking]);
    const finish = (row: Json) => w.root.one<boolean>("SELECT public.rab_material_change_finish_cancel($1,$2)", [row.id,row.lease]);
    assert.deepEqual(await r.call<string>(r.service, "SELECT public.rab_material_change_cancel_booking($1,$2,$3,$4,$5,$6) v",
      [a.booking, traveller, null, null, false, "Old caller"]), { raised: "cancellation_notice_required" });
    assert.equal((await c.booking(a)).status, "scheduled");
    assert.equal(await w.root.one<number>("SELECT count(*)::int FROM public.buddy_booking_events WHERE booking_id=$1 AND event='cancelled_by_traveler'", [a.booking]), 0);
    assert.equal(await w.root.one<number>("SELECT count(*)::int FROM public.rab_material_change_cancel_notices WHERE booking_id=$1", [a.booking]), 0);
    assert.equal(await cancelReviewed(a, traveller, null, null), "cancelled");
    assert.equal(await cancelReviewed(a, traveller, null, null), "invalid_transition");
    assert.equal(await w.root.one<number>("SELECT count(*)::int FROM public.buddy_booking_events WHERE booking_id=$1 AND actor_user_id=$2 AND event='cancelled_by_traveler'", [a.booking, traveller]), 1);
    const [first] = await claim();
    assert.ok(first);
    assert.deepEqual(await claim(), []);
    await w.root.all("UPDATE public.rab_material_change_cancel_notices SET available_at=now() WHERE booking_id=$1", [a.booking]);
    const [retry] = await claim();
    assert.ok(retry);
    assert.deepEqual([first.attempts, retry.attempts], [1, 2]);
    assert.equal(await stuck(), priorStuck + 1, "a leased retry still counts");
    assert.equal(retry.id, first.id);
    assert.notEqual(retry.lease, first.lease);
    assert.equal(await finish(first), false);
    assert.equal(await finish(retry), true);
    assert.equal(await stuck(), priorStuck, "acknowledging the lease removes it from the count");
    assert.deepEqual(await claim(), []);
  });

  it("D4 cancels under the booking lock only for its traveler and the reviewed terms, once", async () => {
    const {a, traveller, change} = await imposed();
    const other = randomUUID();
    assert.equal(await previewCancel(a, other), null);
    assert.deepEqual(await previewCancel(a, traveller), {basis: "full", changeId: change, step: 2});
    assert.equal(await cancelReviewed(a, other, change, 2), "forbidden");
    assert.equal(await cancelReviewed(a, traveller, change, 1), "terms_changed");
    assert.equal(await cancelReviewed(a, traveller, change, 99), "terms_changed");
    assert.equal(await cancelReviewed(a, traveller, null, null), "terms_changed");
    assert.equal((await c.booking(a)).status, "scheduled");
    assert.equal(await cancelReviewed(a, traveller, change, 2), "cancelled");
    assert.equal(await cancelReviewed(a, traveller, change, 2), "invalid_transition");
    assert.equal((await c.record(a)).scope, "full");
    assert.equal(await w.root.one<string>("SELECT cancellation_reason FROM public.rent_buddy_bookings WHERE id=$1", [a.booking]), "Changed plans");
  });

  it("a traveller who cancels after imposed terms were taken back keeps the full basis, in the window and past its deadline", async () => {
    // 40 paid. The traveller asks for 60, the Buddy sets 65: a cancellation now counts as declining, with a full basis.
    const { a, op, traveller } = await c.paidForty();
    const asked = await c.change(a, "traveller", 6000, `ask-${op}`, { other: false });
    assert.equal((await c.change(a, "buddy", 6500, `over-${op}`, { other: false })).initiator, "buddy");
    assert.equal(await check(a, asked.change as string, 2), null);
    // The Buddy sets 60 again and the window goes back to the traveller. The traveller's screen still shows step 2.
    assert.equal((await c.change(a, "buddy", 6000, `back-${op}`, { other: false })).initiator, "traveller");
    // A cancellation means the same on that screen and on the one at step 3: the full basis stays. Only a screen from before
    // anything was imposed is out of date, since it showed a cancellation on the original policy.
    assert.deepEqual([await check(a, asked.change as string, 2), await check(a, asked.change as string, 3), await check(a, asked.change as string, 1), await check(a, asked.change as string, null)],
      [null, null, "terms_changed", "terms_changed"]);
    // The cancellation declines what was imposed, with a full basis (owner, 2026-12-22), and the window was the traveller's again.
    assert.equal((await c.record(a)).initiator, "traveller");
    assert.equal(await a.cancel(), 1);
    const done = await c.record(a);
    assert.deepEqual([done.outcome, done.scope, done.cause, done.after, done.by === traveller], ["declined", "full", "material_change_declined", "cancelled_by_traveler", true]);
    assert.deepEqual((await c.basis(a)).map((b) => [b.outcome, b.scope, b.reason]), [["declined", "full", "provider_cancelled"]]);
    // The reason names the party that had imposed, not the one that took the terms back: here the platform imposed and the Buddy came back.
    const other = await c.paidForty();
    assert.equal((await c.change(other.a, "traveller", 6000, `ask-${other.op}`, { other: false })).state, "open");
    assert.equal((await c.change(other.a, "platform", 6500, `over-${other.op}`, { other: false })).initiator, "platform");
    assert.equal((await c.change(other.a, "buddy", 6000, `back-${other.op}`, { other: false })).initiator, "traveller");
    assert.equal(await other.a.cancel(), 1);
    assert.deepEqual((await c.basis(other.a)).map((b) => [b.outcome, b.scope, b.reason]), [["declined", "full", "service_unavailable"]]);
    // A handed-back window that has run out, found by the sweep or not: the full refund is kept past it, until the service starts.
    const late = await c.paidForty();
    assert.equal((await c.change(late.a, "traveller", 6000, `ask-${late.op}`, { other: false })).state, "open");
    assert.equal((await c.change(late.a, "buddy", 6500, `over-${late.op}`, { other: false })).initiator, "buddy");
    assert.equal((await c.change(late.a, "buddy", 6000, `back-${late.op}`, { other: false })).initiator, "traveller");
    const handed = await c.change(late.a, "buddy", 6000, `again-${late.op}`, { other: false });
    // The state tells a screen that terms were imposed from step 2 and whose they were, so it can say what a cancellation gives.
    assert.deepEqual([handed.initiator, handed.imposed_from_step, handed.handed_back_from], ["traveller", 2, "buddy"]);
    assert.equal(await check(late.a, handed.change as string, 4), null);
    // While it is open the Buddy cannot report a no-show: that would take the traveller's cancellation away.
    assert.deepEqual(await noShow(late.a), ["booking_no_show_blocked", "booking_no_show_blocked"]);
    await c.leaves(late.a, 0);
    // The full refund is kept until the service starts (owner, 2026-12-22), so the deadline changes nothing: between it and the
    // sweep the screens that showed the full basis are still right, and the cancellation has it.
    assert.deepEqual([await check(late.a, handed.change as string, 4), await check(late.a, handed.change as string, 2), await check(late.a, handed.change as string, 1)], [null, null, "terms_changed"]);
    assert.deepEqual(await noShow(late.a), ["booking_no_show_blocked", "booking_no_show_blocked"]);
    assert.equal(await late.a.cancel(), 1);
    assert.deepEqual([(await c.record(late.a)).outcome, (await c.record(late.a)).scope, (await c.record(late.a)).cause], ["declined", "full", "material_change_declined"]);
    // A window that was never anybody's but the traveller's ends as before: restored, on the original policy.
    const own = await c.paidForty();
    const mine = await c.change(own.a, "traveller", 6000, `ask-${own.op}`, { other: false });
    assert.equal(await check(own.a, mine.change as string, 1), null);
    assert.equal(await own.a.cancel(), 1);
    assert.deepEqual([(await c.record(own.a)).outcome, (await c.record(own.a)).scope], ["restored", "original_policy"]);
    // A window that has ended meanwhile without cancelling the booking: the screen that still shows it is out of date too.
    const ended = await c.paidForty();
    const up = await c.change(ended.a, "buddy", 5000, `up-${ended.op}`, { other: false });
    assert.equal(await check(ended.a, up.change as string, 1), null);
    assert.equal((await c.change(ended.a, "buddy", 4000, `back-${ended.op}`, { other: false })).state, "restored");
    assert.equal(await check(ended.a, up.change as string, 1), "terms_changed");
    // A screen that showed no change, and a change of another booking.
    assert.deepEqual([await check(ended.a, null, null), await check(ended.a, mine.change as string, 1)], [null, "no_such_change"]);
  });

  it("the full refund is kept after the window has ended, until the service starts or the traveller accepts terms", async () => {
    // The Buddy goes back to 40, the price in force, and the window ends at once. The Buddy alone does not end the traveller's full refund.
    const force = await imposed();
    assert.equal((await c.change(force.a, "buddy", 4000, `back-${force.op}`, { other: false })).state, "restored");
    const stands = await kept(force.a);
    assert.deepEqual([stands?.source, stands?.imposed_by, stands?.basis, stands?.imposed_from_step], [force.change, "buddy", "full", 2]);
    assert.deepEqual([await check(force.a, force.change, 2), await check(force.a, force.change, 1)], [null, "terms_changed"]);
    assert.equal(await force.a.cancel(), 1);
    // The cancellation has a record of its own: the ended window is not written over. It names that window, has no steps, and both prices are the one in force.
    assert.deepEqual((await records(force.a)).map((x) => [x.outcome, x.scope, x.reason, x.cause, x.initiator, x.source, x.by, x.original, x.revised, x.steps]), [
      ["restored", "original_policy", null, null, "traveller", null, null, 4000, 4000, 3],
      ["declined", "full", "provider_cancelled", "material_change_declined", "buddy", force.change, force.traveller, 4000, 4000, 0]]);
    assert.deepEqual((await c.basis(force.a)).map((b) => [b.outcome, b.scope, b.reason, b.kind]), [["restored", "original_policy", null, null], ["declined", "full", "provider_cancelled", "cancelled"]]);
    assert.equal(await kept(force.a), null);

    // After the hand-back the traveller presses Decline and not Cancel. The booking stands, and a cancellation later still has the full basis.
    const dropped = await imposed();
    assert.equal((await c.change(dropped.a, "buddy", 6000, `back-${dropped.op}`, { other: false })).initiator, "traveller");
    assert.equal((await c.answer(dropped.a, dropped.traveller, "decline")).state, "restored");
    assert.equal((await c.booking(dropped.a)).status, "scheduled");
    // Before the start nobody has failed to appear, and a report would take the cancellation away: refused at the report and at the booking.
    assert.deepEqual(await noShow(dropped.a), BLOCKED);
    assert.equal(await dropped.a.cancel(), 1);
    assert.deepEqual((await records(dropped.a)).map((x) => [x.outcome, x.scope, x.source]), [["restored", "original_policy", null], ["declined", "full", dropped.change]]);

    // The window ran out and the sweep ended it: the same.
    const ranOut = await imposed();
    assert.equal((await c.change(ranOut.a, "buddy", 6000, `back-${ranOut.op}`, { other: false })).initiator, "traveller");
    await c.leaves(ranOut.a, 0);
    assert.equal(await c.sweep(), 1);
    assert.equal(await check(ranOut.a, ranOut.change, 3), null);
    assert.equal(await ranOut.a.cancel(), 1);
    assert.deepEqual((await records(ranOut.a)).map((x) => [x.outcome, x.scope, x.source]), [["restored", "original_policy", null], ["declined", "full", ranOut.change]]);

    // It is kept until the service starts, and no longer: from the start on the cancellation is an ordinary one, and the old screen is out of date.
    const started = await imposed();
    assert.equal((await c.change(started.a, "buddy", 4000, `back-${started.op}`, { other: false })).state, "restored");
    await c.startsAt(started.a, "clock_timestamp()-interval '1 second'");
    assert.deepEqual([await kept(started.a), await check(started.a, started.change, 2), await check(started.a, started.change, 1)], [null, "terms_changed", "terms_changed"]);
    assert.equal(await started.a.cancel(), 1);
    assert.deepEqual((await records(started.a)).map((x) => x.outcome), ["restored"]);
    // And from the start on a no-show can be reported, as on any booking.
    const absent = await imposed();
    assert.equal((await c.change(absent.a, "buddy", 4000, `back-${absent.op}`, { other: false })).state, "restored");
    assert.deepEqual(await noShow(absent.a), BLOCKED);
    await c.startsAt(absent.a, "clock_timestamp()-interval '1 second'");
    assert.deepEqual([await noShow(absent.a), (await c.booking(absent.a)).status], [[null, null], "no_show_pending"]);

    // Terms the traveller accepts afterwards end it (owner, 2026-12-22): they are agreed, and nothing imposed is left to decline.
    const agreed = await imposed();
    assert.equal((await c.change(agreed.a, "buddy", 4000, `back-${agreed.op}`, { other: false })).state, "restored");
    await c.accepts(agreed.a, agreed.traveller, 4500, `up-${agreed.op}`);
    assert.deepEqual([await kept(agreed.a), await check(agreed.a, agreed.change, 2)], [null, "terms_changed"]);
    assert.equal(await agreed.a.cancel(), 1);
    assert.deepEqual((await records(agreed.a)).map((x) => x.outcome), ["restored", "accepted"]);

    // A request of the traveller's own that is open at the cancellation ends as theirs, and the earlier window's full refund is still used.
    const again = await imposed();
    assert.equal((await c.change(again.a, "buddy", 4000, `back-${again.op}`, { other: false })).state, "restored");
    assert.equal((await c.change(again.a, "traveller", 4200, `ask2-${again.op}`, { other: false })).state, "open");
    assert.equal(await again.a.cancel(), 1);
    assert.deepEqual((await records(again.a)).map((x) => [x.outcome, x.scope, x.source]), [["restored", "original_policy", null], ["restored", "original_policy", null], ["declined", "full", again.change]]);

    // The screen may name the traveller's later request and not the window the refund is kept from. The booking is judged: that
    // screen showed no full basis, and the cancellation would write one.
    const named = await imposed();
    assert.equal((await c.change(named.a, "buddy", 4000, `back-${named.op}`, { other: false })).state, "restored");
    const later = await c.change(named.a, "traveller", 4200, `ask2-${named.op}`, { other: false });
    assert.deepEqual([await check(named.a, later.change as string, 1), await check(named.a, named.change, 2)], ["terms_changed", null]);

    // The Buddy's own cancellation uses nothing of it: the kept refund is the traveller's to use.
    const buddys = await imposed();
    assert.equal((await c.change(buddys.a, "buddy", 4000, `back-${buddys.op}`, { other: false })).state, "restored");
    // Fixture only: the installed guard lets only the Buddy's own release write this status, so for this one write only this
    // draft's cancel rule runs.
    await w.root.all("ALTER TABLE public.rent_buddy_bookings DISABLE TRIGGER USER");
    try {
      await w.root.all("ALTER TABLE public.rent_buddy_bookings ENABLE TRIGGER zz_rab_material_change_on_cancel");
      await w.root.all("UPDATE public.rent_buddy_bookings SET status='cancelled_by_buddy',cancelled_at=clock_timestamp(),updated_at=now() WHERE id=$1", [buddys.a.booking]);
    } finally { await w.root.all("ALTER TABLE public.rent_buddy_bookings ENABLE TRIGGER USER"); }
    assert.deepEqual([(await c.booking(buddys.a)).status, (await records(buddys.a)).map((x) => x.outcome)], ["cancelled_by_buddy", ["restored"]]);

    // Taken back by the traveller, not by the other party: asked 60, the Buddy set 65, and the traveller's own step, with the
    // Buddy's agreement, goes to 40. Nothing imposed was taken back by who imposed it, and nothing is kept.
    const own = await imposed();
    assert.equal((await c.change(own.a, "traveller", 4000, `mine-${own.op}`, { other: false, agreed: own.a.providers[0] })).state, "restored");
    assert.equal(await kept(own.a), null);

    // Not kept (owner, 2026-12-22): imposed terms that were not imposed on a request of the traveller's, and were withdrawn.
    const plain = await c.paidForty();
    const up = await c.change(plain.a, "buddy", 5000, `up-${plain.op}`, { other: false });
    assert.equal((await c.change(plain.a, "buddy", 4000, `back-${plain.op}`, { other: false })).state, "restored");
    assert.deepEqual([await kept(plain.a), await check(plain.a, up.change as string, 1)], [null, "terms_changed"]);
    assert.equal(await plain.a.cancel(), 1);
    assert.deepEqual((await records(plain.a)).map((x) => x.outcome), ["restored"]);
  });

  it("on an ordinary booking the kept refund follows the date and time the booking has now, and an estimated start is not the start", async () => {
    const instants = async (a: Appointment) => (await w.root.all<Json>(`SELECT ((booking_date+start_time) AT TIME ZONE 'Etc/GMT-14')::text AS earliest,
      ((booking_date+start_time) AT TIME ZONE 'Etc/GMT+12')::text AS latest,((booking_date+start_time) AT TIME ZONE 'UTC')::text AS utc FROM public.rent_buddy_bookings WHERE id=$1`, [a.booking]))[0]!;
    const same = async (x: unknown, y: unknown) => w.root.one<boolean>("SELECT $1::timestamptz=$2::timestamptz", [x, y]);
    const plus = (at: string, seconds: number) => w.root.one<string>("SELECT ($1::timestamptz+make_interval(secs=>$2))::text", [at, seconds]);
    /** Fixture only: the date moves after the window has ended, as an older route can move it on an ordinary booking. The
     *  bookings of this suite are appointments, whose own rule fixes their terms, so the move is written past the rules here. */
    const moves = async (a: Appointment, days: number) => {
      await w.root.all("SET session_replication_role=replica");
      try { await w.root.all("UPDATE public.rent_buddy_bookings SET booking_date=booking_date+$2::int WHERE id=$1", [a.booking, days]); }
      finally { await w.root.all("SET session_replication_role=origin"); }
    };

    // No start was given with the window. The window's stored start is then the earliest instant the local date and time can be
    // anywhere: a cautious cap for a deadline, and up to 26 hours before the service. The refund does not end there on a guess.
    const guessed = await imposed(async (a) => { await ordinary(a, IN_THREE_DAYS, "'14:00'"); return undefined; });
    assert.equal((await c.change(guessed.a, "buddy", 4000, `back-${guessed.op}`, { other: false })).state, "restored");
    const g = await instants(guessed.a);
    const now = await kept(guessed.a);
    assert.deepEqual([now?.basis, now?.start, await same(now?.until, g.earliest), await same(now?.until_latest, g.latest)], ["full", "estimated", true, true]);
    // Between the earliest and the latest instant the service may or may not have begun: a person decides. From the latest on, nothing.
    assert.deepEqual([(await kept(guessed.a, await plus(g.earliest as string, -1)))?.basis, (await kept(guessed.a, g.earliest as string))?.basis,
      (await kept(guessed.a, await plus(g.latest as string, -1)))?.basis, await kept(guessed.a, g.latest as string)], ["full", "review", "review", null]);
    assert.deepEqual([await check(guessed.a, guessed.change, 2), await check(guessed.a, guessed.change, 2, true), await noShow(guessed.a)], [null, "terms_changed", BLOCKED]);
    assert.equal(await guessed.a.cancel(), 1);
    assert.deepEqual((await records(guessed.a)).map((x) => [x.outcome, x.scope, x.delivery]), [["restored", "original_policy", "not_started"], ["declined", "full", "not_started"]]);

    // Inside that span: no full basis is written and none is refused for good. The record goes to a person, the screen is out of
    // date, and the rule here does not hold a no-show report: the service may have begun, and the route has to know the real start.
    const NOW_LOCAL = ["(clock_timestamp() AT TIME ZONE 'UTC')::date", "(clock_timestamp() AT TIME ZONE 'UTC')::time(0)"] as const;
    const span = await imposed(async (a) => { await ordinary(a, IN_THREE_DAYS, "'14:00'"); return undefined; });
    assert.equal((await c.change(span.a, "buddy", 4000, `back-${span.op}`, { other: false })).state, "restored");
    await ordinary(span.a, ...NOW_LOCAL);
    // The route's check says so in its own word, whatever the screen showed, and lets the cancellation through once the screen
    // has said it: otherwise the traveller would be refused until the latest instant, and by then nothing is kept.
    assert.deepEqual([(await kept(span.a))?.basis, await check(span.a, span.change, 2), await check(span.a, span.change, 1), await check(span.a, span.change, 2, true)],
      ["review", "review_required", "review_required", null]);
    // A screen that showed no change at all is told as well, also by a route that sends the three arguments it always sent.
    assert.deepEqual([await check(span.a, null, null), await check(span.a, null, null, true),
      await r.call<string | null>(r.service, "SELECT public.rab_material_change_cancellation_check($1,NULL,NULL) v", [span.a.booking]),
      await r.call<string | null>(r.service, "SELECT public.rab_material_change_cancellation_check($1,$2,2) v", [span.a.booking, span.change])],
      ["review_required", null, "review_required", "review_required"]);
    const terms = await previewCancel(span.a, span.traveller);
    assert.ok(terms && !("raised" in terms), JSON.stringify(terms));
    assert.equal(terms.basis, "review");
    assert.equal(terms?.changeId, span.change);
    assert.equal(await cancelReviewed(span.a, span.traveller, null, null), "review_required");
    assert.equal((await c.booking(span.a)).status, "scheduled");
    assert.equal(await cancelReviewed(span.a, span.traveller, span.change, Number(terms?.step), true), "cancelled");
    assert.deepEqual((await records(span.a)).map((x) => [x.outcome, x.scope, x.reason, x.source, x.delivery]),
      [["restored", "original_policy", null, null, "not_started"], ["needs_review", "review", "provider_cancelled", span.change, "unknown"]]);
    const reported = await imposed(async (a) => { await ordinary(a, IN_THREE_DAYS, "'14:00'"); return undefined; });
    assert.equal((await c.change(reported.a, "buddy", 4000, `back-${reported.op}`, { other: false })).state, "restored");
    await ordinary(reported.a, ...NOW_LOCAL);
    assert.deepEqual(await noShow(reported.a), [null, null]);
    // What stood for the traveller at that moment is noted for the person who decides, with the booking's move, so whichever
    // route moved it. Nothing of it is on the report, which is shown to the party who filed it; only the service role reads the note.
    const NOTES = "public.rab_material_change_no_show_notes";
    const note = (await w.root.all<Json>(`SELECT kept_from AS source,kept->>'basis' AS basis,kept->>'start' AS start FROM ${NOTES} WHERE booking_id=$1`, [reported.a.booking]));
    assert.deepEqual(note, [{ source: reported.change, basis: "review", start: "estimated" }]);
    assert.equal(await w.root.one<string>("SELECT metadata::text FROM public.rent_buddy_safety_events WHERE booking_id=$1 AND event_type::text='no_show'", [reported.a.booking]), "{}");
    assert.deepEqual(await w.root.all<Json>(`SELECT r AS role,has_table_privilege(r,'${NOTES}','SELECT') AS reads,has_table_privilege(r,'${NOTES}','INSERT,UPDATE,DELETE') AS writes
      FROM unnest(ARRAY['anon','authenticated','service_role']) r ORDER BY 1`),
      [{ role: "anon", reads: false, writes: false }, { role: "authenticated", reads: false, writes: false }, { role: "service_role", reads: true, writes: false }]);
    await assert.rejects(w.root.all(`UPDATE ${NOTES} SET kept='{}' WHERE booking_id=$1`, [reported.a.booking]), /material_change_record_fixed/);
    // A no-show that was refused, or one from the start on where nothing is kept, leaves no note.
    assert.equal(await w.root.one<number>(`SELECT count(*)::int FROM ${NOTES} WHERE booking_id<>$1`, [reported.a.booking]), 0);

    // An imposed change that is open is judged first: it gives a full basis whatever an earlier window keeps, also inside the span.
    const both = await imposed(async (a) => { await ordinary(a, IN_THREE_DAYS, "'14:00'"); return undefined; });
    assert.equal((await c.change(both.a, "buddy", 4000, `back-${both.op}`, { other: false })).state, "restored");
    const second = await c.change(both.a, "buddy", 5000, `up2-${both.op}`, { other: false });
    assert.deepEqual([second.state, second.initiator], ["open", "buddy"]);
    await ordinary(both.a, ...NOW_LOCAL);
    assert.deepEqual([(await kept(both.a))?.basis, await check(both.a, second.change as string, 1)], ["review", null]);
    assert.equal(await both.a.cancel(), 1);
    assert.deepEqual((await records(both.a)).map((x) => [x.outcome, x.scope, x.source]), [["restored", "original_policy", null], ["declined", "full", null]]);

    // Without a time of day the span is the whole local day anywhere: 50 hours.
    const day = await imposed(async (a) => { await ordinary(a, IN_THREE_DAYS, "NULL"); return undefined; });
    assert.equal((await c.change(day.a, "buddy", 4000, `back-${day.op}`, { other: false })).state, "restored");
    const whole = await kept(day.a);
    assert.deepEqual([whole?.basis, whole?.start, await w.root.one<number>("SELECT (extract(epoch FROM $2::timestamptz-$1::timestamptz)/3600)::int", [whole?.until, whole?.until_latest]),
      await w.root.one<boolean>("SELECT $1::timestamptz=(booking_date::timestamp AT TIME ZONE 'Etc/GMT-14') FROM public.rent_buddy_bookings WHERE id=$2", [whole?.until, day.a.booking])],
      ["full", "estimated", 50, true]);

    // A start given later counts too. With a further step of the same window it replaces the estimate, once; another instant
    // after that is refused, and so is one the date and time cannot be. Nothing is stored for a refused step.
    const stepped = await c.paidForty();
    await ordinary(stepped.a, IN_THREE_DAYS, "'14:00'");
    const real = (await instants(stepped.a)).utc as string;
    const first = await c.change(stepped.a, "traveller", 6000, `ask-${stepped.op}`, { other: false });
    assert.equal((await c.change(stepped.a, "buddy", 6500, `over-${stepped.op}`, { other: false, starts: await plus(real, 13 * 3600) })).error, "invalid_change");
    assert.equal((await c.change(stepped.a, "buddy", 6500, `over2-${stepped.op}`, { other: false, starts: real })).initiator, "buddy");
    assert.equal((await c.change(stepped.a, "buddy", 6000, `back-${stepped.op}`, { other: false, starts: await plus(real, 60) })).error, "start_already_given");
    const back = await c.change(stepped.a, "buddy", 6000, `back2-${stepped.op}`, { other: false, starts: real });
    assert.deepEqual([back.initiator, back.steps, back.change], ["traveller", 3, first.change]);
    const inStep = await kept(stepped.a);
    assert.deepEqual([inStep?.start, await same(inStep?.until, real)], ["known", true]);
    // With a later record of the booking it counts as well: the window the refund is kept from had only the estimate.
    const newer = await imposed(async (a) => { await ordinary(a, IN_THREE_DAYS, "'14:00'"); return undefined; });
    assert.equal((await c.change(newer.a, "buddy", 4000, `back-${newer.op}`, { other: false })).state, "restored");
    assert.equal((await kept(newer.a))?.start, "estimated");
    const told = (await instants(newer.a)).utc as string;
    assert.equal((await c.change(newer.a, "traveller", 4200, `ask2-${newer.op}`, { other: false, starts: told })).state, "open");
    const fromNewer = await kept(newer.a);
    assert.deepEqual([fromNewer?.source, fromNewer?.start, await same(fromNewer?.until, told)], [newer.change, "known", true]);

    // A start given with the window is the start, to the second, while the booking still has the date and time it was given for.
    const given = async () => imposed(async (a) => { await ordinary(a, IN_THREE_DAYS, "'14:00'"); return (await instants(a)).utc as string; });
    const exact = await given();
    assert.equal((await c.change(exact.a, "buddy", 4000, `back-${exact.op}`, { other: false })).state, "restored");
    const e = await instants(exact.a);
    const known = await kept(exact.a);
    assert.deepEqual([known?.basis, known?.start, await same(known?.until, e.utc)], ["full", "known", true]);
    assert.deepEqual([(await kept(exact.a, await plus(e.utc as string, -1)))?.basis, await kept(exact.a, e.utc as string)], ["full", null]);

    // The older route moves the date six days later after the window has ended. The start given for the old date is not the
    // start any more: the refund is kept up to the new date, and is not lost four days before the service.
    const laterDate = await given();
    assert.equal((await c.change(laterDate.a, "buddy", 4000, `back-${laterDate.op}`, { other: false })).state, "restored");
    const was = await instants(laterDate.a);
    await moves(laterDate.a, 6);
    const l = await instants(laterDate.a);
    const moved = await kept(laterDate.a);
    assert.deepEqual([moved?.basis, moved?.start, await same(moved?.until, l.earliest)], ["full", "estimated", true]);
    assert.equal((await kept(laterDate.a, await plus(was.utc as string, 86400)))?.basis, "full");
    assert.deepEqual([await check(laterDate.a, laterDate.change, 2), await noShow(laterDate.a)], [null, BLOCKED]);
    assert.equal(await laterDate.a.cancel(), 1);
    assert.deepEqual((await records(laterDate.a)).map((x) => [x.outcome, x.scope]), [["restored", "original_policy"], ["declined", "full"]]);

    // A handed-back window that ran out and was not swept, a date moved later, and a cancellation after the old start: the record
    // says the service had not begun, by the start the booking has now. (Fixture only: the window's old start is put in the past.)
    const unswept = await given();
    assert.equal((await c.change(unswept.a, "buddy", 6000, `back-${unswept.op}`, { other: false })).initiator, "traveller");
    await w.root.all("SET session_replication_role=replica");
    try { await w.root.all(`UPDATE ${CHANGES} m SET starts_at=x.t,deadline=x.t FROM (SELECT clock_timestamp()-interval '1 second' AS t) x WHERE m.booking_id=$1 AND m.outcome='open'`, [unswept.a.booking]); }
    finally { await w.root.all("SET session_replication_role=origin"); }
    await moves(unswept.a, 6);
    assert.deepEqual([(await kept(unswept.a))?.basis, (await kept(unswept.a))?.start], ["full", "estimated"]);
    assert.equal(await unswept.a.cancel(), 1);
    assert.deepEqual((await records(unswept.a)).map((x) => [x.outcome, x.scope, x.delivery]), [["declined", "full", "not_started"]]);

    // Moved by one hour only (fixture only, as above). The instant given for 14:00 could still be 15:00 somewhere, but it was not
    // given for 15:00: it is no longer the start, and at that instant a person decides where the given start would have ended it.
    const hour = await given();
    assert.equal((await c.change(hour.a, "buddy", 4000, `back-${hour.op}`, { other: false })).state, "restored");
    const before = await instants(hour.a);
    await ordinary(hour.a, "booking_date", "start_time+interval '1 hour'");
    const after = await kept(hour.a);
    assert.deepEqual([after?.start, after?.basis, (await kept(hour.a, before.utc as string))?.basis], ["estimated", "full", "review"]);

    // Moved earlier, so that the service has begun by any reading of the new date: nothing is kept past the real start, the old
    // screen is out of date, and a genuine no-show report goes through.
    const earlier = await given();
    assert.equal((await c.change(earlier.a, "buddy", 4000, `back-${earlier.op}`, { other: false })).state, "restored");
    await moves(earlier.a, -6);
    assert.deepEqual([await kept(earlier.a), await check(earlier.a, earlier.change, 2)], [null, "terms_changed"]);
    assert.deepEqual([await noShow(earlier.a), (await c.booking(earlier.a)).status], [[null, null], "no_show_pending"]);
  });

  it("the price the traveller asked for is the one from while the window was theirs, also after it is handed back", async () => {
    // 40 in force. The traveller asks for 60, the Buddy sets 65, and the traveller's own step repeats the 65 in that imposed window.
    const { a, op, traveller } = await c.paidForty();
    const steps: Array<[string, number, string]> = [["traveller", 6000, "traveller"], ["buddy", 6500, "buddy"], ["traveller", 6500, "buddy"],
      // The Buddy comes back to 60 and hands the window back; its next 65 is above what the traveller asked for, so it is imposed again.
      ["buddy", 6000, "traveller"], ["buddy", 6500, "buddy"]];
    for (const [n, [who, to, whose]] of steps.entries())
      assert.equal((await c.change(a, who, to, `s${n}-${op}`, { other: false })).initiator, whose, `step ${n + 1}`);
    // Declining it cancels with a full basis. It is not the traveller's own request that is declined.
    const declined = await c.answer(a, traveller, "decline");
    assert.deepEqual([declined.state, declined.refund_scope, declined.refund_reason, (await c.booking(a)).status], ["declined", "full", "provider_cancelled", "cancelled_by_traveler"]);
    // The mirror: a traveller's 45 in the imposed window is not what they asked for either. Back at 60, a second 60 from the Buddy imposes nothing.
    const m = await c.paidForty();
    const mirror: Array<[string, number, string]> = [["traveller", 6000, "traveller"], ["buddy", 6500, "buddy"], ["traveller", 4500, "buddy"],
      ["buddy", 6000, "traveller"], ["buddy", 6000, "traveller"]];
    for (const [n, [who, to, whose]] of mirror.entries())
      assert.equal((await c.change(m.a, who, to, `m${n}-${m.op}`, { other: false })).initiator, whose, `mirror step ${n + 1}`);
    await c.leaves(m.a, 0);
    assert.equal(await c.sweep(), 1);
    assert.deepEqual([(await c.record(m.a)).outcome, (await c.record(m.a)).scope, (await c.booking(m.a)).status], ["restored", "original_policy", "scheduled"]);
    // A traveller's step in their own window does move what they asked for: after 60 and their own 70, the Buddy's 70 imposes nothing.
    const own = await c.paidForty();
    assert.equal((await c.change(own.a, "traveller", 6000, `a-${own.op}`, { other: false })).state, "open");
    assert.equal((await c.change(own.a, "traveller", 7000, `b-${own.op}`, { other: false })).initiator, "traveller");
    assert.equal((await c.change(own.a, "buddy", 7000, `c-${own.op}`, { other: false })).initiator, "traveller");
    assert.equal((await c.change(own.a, "buddy", 7100, `d-${own.op}`, { other: false })).initiator, "buddy");
  });

  it("a coordinated booking is not given a price above what its payer attested, and a Trail's stop no other price at all", async () => {
    const records = (a: Appointment) => w.root.one<number>(`SELECT count(*)::int FROM ${CHANGES} WHERE booking_id=$1`, [a.booking]);
    /** Fixture only: the booking's standing operation is a stop of a Trail, as 4283 links one. */
    const onTrail = async (a: Appointment) => {
      await w.root.all("SET session_replication_role=replica");
      try {
        await w.root.all(`INSERT INTO public.trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam)
          SELECT gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),o.id,gen_random_uuid()
          FROM public.rab_owner_operations o WHERE o.booking_id=$1 AND o.state='confirmed'`, [a.booking]);
      } finally { await w.root.all("SET session_replication_role=origin"); }
    };
    // Attested 40, paid 40. A price of 45 is refused when it is recorded, whoever brings it: nothing is stored, 40 stays in force, the start is free.
    const k = await c.confirmed({ coordinated: true });
    assert.equal(await k.a.charge(`paid-${k.op}`), "charged");
    for (const who of ["buddy", "platform", "traveller"])
      assert.deepEqual(await c.change(k.a, who, 4500, `up-${who}-${k.op}`, { other: false }), { error: "fresh_payer_approval_required" }, who);
    assert.deepEqual(await c.change(k.a, "buddy", 4500, `up-terms-${k.op}`), { error: "fresh_payer_approval_required" });
    assert.deepEqual([await records(k.a), (await c.figures(k.a)).force, await c.blocked(k.a)], [0, 4000, null]);
    // Other terms at the same price are a change like any other, and inside its window the price still cannot go above 40.
    const terms = await c.change(k.a, "buddy", 4000, `terms-${k.op}`);
    assert.deepEqual([terms.state, terms.revised_minor], ["open", 4000]);
    assert.deepEqual(await c.change(k.a, "buddy", 4500, `terms-up-${k.op}`, { other: false }), { error: "fresh_payer_approval_required" });
    assert.equal(await c.step(k.a), 1);
    assert.equal((await c.answer(k.a, k.traveller, "accept")).state, "accepted");
    // A lower price stays within what was attested.
    const lower = await c.change(k.a, "buddy", 3500, `down-${k.op}`, { other: false });
    assert.deepEqual([lower.state, (await c.figures(k.a)).force], ["applied", 3500]);
    // And from 35 the way back up ends at the attested 40, not above it.
    assert.deepEqual(await c.change(k.a, "buddy", 4100, `over-${k.op}`, { other: false }), { error: "fresh_payer_approval_required" });
    assert.equal((await c.change(k.a, "buddy", 4000, `back-${k.op}`, { other: false })).state, "open");

    // A stop of a Trail: no other price, lower or higher. Other terms at its price are taken.
    const t = await c.confirmed({ coordinated: true });
    assert.equal(await t.a.charge(`paid-${t.op}`), "charged");
    await onTrail(t.a);
    for (const to of [3500, 4500])
      assert.deepEqual(await c.change(t.a, "buddy", to, `trail-${to}-${t.op}`, { other: false }), { error: "trail_booking_price_changed" }, String(to));
    assert.deepEqual([await records(t.a), (await c.figures(t.a)).force, await c.blocked(t.a)], [0, 4000, null]);
    assert.equal((await c.change(t.a, "buddy", 4000, `trail-terms-${t.op}`)).state, "open");

    // The case that can happen: a coordinated booking is linked to a Trail while a change to a lower price is open (35, with other terms).
    // The acceptance is refused and the window stays. Once the Buddy steps back to the plan's 40, the other terms are accepted.
    const linked = await c.confirmed({ coordinated: true });
    assert.equal(await linked.a.charge(`paid-${linked.op}`), "charged");
    assert.equal((await c.change(linked.a, "buddy", 3500, `lower-${linked.op}`)).state, "open");
    await onTrail(linked.a);
    const held = await c.answer(linked.a, linked.traveller, "accept");
    assert.deepEqual([held.state, held.error, held.revised_minor, (await c.figures(linked.a)).force], ["open", "trail_booking_price_changed", 3500, 4000]);
    assert.deepEqual(await c.change(linked.a, "buddy", 3800, `other-${linked.op}`, { other: false }), { error: "trail_booking_price_changed" });
    const back = await c.change(linked.a, "buddy", 4000, `plan-${linked.op}`, { other: false });
    assert.deepEqual([back.state, back.revised_minor, back.steps], ["open", 4000, 2]);
    assert.equal((await c.answer(linked.a, linked.traveller, "accept")).state, "accepted");
    assert.equal((await c.figures(linked.a)).force, 4000);

    // Fixture only, a case the owner's functions cannot produce on a confirmed booking: one that becomes a coordinated one after a higher price was recorded: the price is not accepted, and the window stays to be declined or to run out.
    const late = await c.confirmed();
    assert.equal((await c.change(late.a, "buddy", 4500, `up-${late.op}`, { other: false })).state, "open");
    await w.root.all("SET session_replication_role=replica");
    try {
      await w.root.all(`INSERT INTO public.rab_owner_operations(id,issuer,payer,booking_id,effect,review,quote,generation,buddy,amount_minor,reservation,approval,valid_until,state)
        SELECT gen_random_uuid(),gen_random_uuid(),traveler_id,id,'fixture','fixture',1,1,buddy_id,4000,'fixture-hold','fixture-approval',now()+interval '1 day','confirmed'
        FROM public.rent_buddy_bookings WHERE id=$1`, [late.a.booking]);
    } finally { await w.root.all("SET session_replication_role=origin"); }
    const refused = await c.answer(late.a, late.traveller, "accept");
    assert.deepEqual([refused.state, refused.error, (await c.figures(late.a)).force], ["open", "fresh_payer_approval_required", 4000]);
    const declined = await c.answer(late.a, late.traveller, "decline");
    assert.deepEqual([declined.state, declined.refund_scope], ["declined", "full"]);
  });

  it("on a coordinated booking the central rules hold as on any other, at prices up to what its payer attested", async () => {
    const paid = async () => {
      const k = await c.confirmed({ coordinated: true });
      assert.equal(await k.a.charge(`paid-${k.op}`), "charged");
      return k;
    };
    // Imposed terms at the attested price hold the start, and a decline cancels with a full basis.
    const d = await paid();
    assert.equal((await c.change(d.a, "buddy", 4000, `terms-${d.op}`)).state, "open");
    assert.equal(await c.blocked(d.a), "reconfirmation_open");
    const declined = await c.answer(d.a, d.traveller, "decline");
    assert.deepEqual([declined.state, declined.refund_scope, declined.refund_reason, (await c.booking(d.a)).status], ["declined", "full", "provider_cancelled", "cancelled_by_traveler"]);
    // Left unanswered, they cancel at the deadline.
    const e = await paid();
    assert.equal((await c.change(e.a, "platform", 4000, `terms-${e.op}`)).state, "open");
    await c.leaves(e.a, 0);
    assert.equal(await c.sweep(), 1);
    const expired = await c.record(e.a);
    assert.deepEqual([expired.outcome, expired.scope, expired.cause, (await c.booking(e.a)).status], ["expired", "full", "reconfirmation_expired", "cancelled_by_traveler"]);
    assert.deepEqual((await c.basis(e.a)).map((b) => b.reason), ["service_unavailable"]);
    // The traveller's ordinary cancellation while they are open declines them.
    const x = await paid();
    assert.equal((await c.change(x.a, "buddy", 4000, `terms-${x.op}`)).state, "open");
    assert.equal(await x.a.cancel(), 1);
    assert.deepEqual([(await c.record(x.a)).outcome, (await c.record(x.a)).scope, (await c.record(x.a)).cause], ["declined", "full", "material_change_declined"]);
    // The traveller's own request at a lower price is theirs to drop: the booking stands, on its original policy.
    const own = await paid();
    assert.equal((await c.change(own.a, "traveller", 3800, `ask-${own.op}`)).initiator, "traveller");
    assert.equal(await c.blocked(own.a), "reconfirmation_open");
    const dropped = await c.answer(own.a, own.traveller, "decline");
    assert.deepEqual([dropped.state, dropped.refund_scope, (await c.booking(own.a)).status, await c.blocked(own.a)], ["restored", "original_policy", "scheduled", null]);
    // A window that is imposed and handed back, below the attested 40: the price goes to 35 first, the traveller asks for 37,
    // the Buddy sets 39 and comes back to 37. The traveller's cancellation keeps the full basis.
    const h = await paid();
    assert.equal((await c.change(h.a, "buddy", 3500, `down-${h.op}`, { other: false })).state, "applied");
    assert.equal((await c.change(h.a, "traveller", 3700, `ask-${h.op}`, { other: false })).initiator, "traveller");
    assert.equal((await c.change(h.a, "buddy", 3900, `over-${h.op}`, { other: false })).initiator, "buddy");
    assert.equal((await c.change(h.a, "buddy", 3700, `back-${h.op}`, { other: false })).initiator, "traveller");
    assert.equal(await h.a.cancel(), 1);
    const kept = await c.record(h.a);
    assert.deepEqual([kept.outcome, kept.scope, kept.initiator, kept.after], ["declined", "full", "traveller", "cancelled_by_traveler"]);
    // A higher price within the attested amount is accepted like any other: from 35 to 38.
    const up = await paid();
    assert.equal((await c.change(up.a, "buddy", 3500, `down-${up.op}`, { other: false })).state, "applied");
    assert.equal((await c.accepts(up.a, up.traveller, 3800, `up-${up.op}`)).state, "accepted");
    // The start then waits for Finance's answer on the higher price, as on any other booking.
    assert.deepEqual([(await c.figures(up.a)).force, await c.blocked(up.a)], [3800, "finance_answer_required"]);
  });

  it("the platform cannot go below a price the Buddy set or agreed to in the open window without the Buddy", async () => {
    // 40 agreed. The traveller asks for more hours at 60, and the Buddy agrees.
    const { a, op, traveller } = await c.paidForty();
    assert.equal((await c.change(a, "traveller", 6000, `ask-${op}`)).state, "open");
    // 45 is above the 40 in force, but below what the Buddy agreed to for the longer service.
    assert.equal((await c.change(a, "platform", 4500, `cut-${op}`, { other: false })).error, "buddy_agreement_required");
    assert.deepEqual([await c.step(a), (await c.record(a)).revised], [1, 6000]);
    const agreed = await c.change(a, "platform", 4500, `cut-agreed-${op}`, { other: false, agreed: a.providers[0] });
    assert.deepEqual([agreed.state, agreed.revised_minor], ["open", 4500]);
    assert.equal((await c.answer(a, traveller, "accept")).state, "accepted");
    // The same for a price the Buddy imposed itself.
    const own = await c.paidForty();
    assert.equal((await c.change(own.a, "buddy", 6000, `up-${own.op}`)).state, "open");
    assert.equal((await c.change(own.a, "platform", 5000, `cut-${own.op}`, { other: false })).error, "buddy_agreement_required");
    // A Buddy's agreement named with a step that did not need one is stored, and holds the platform to that price as well.
    const named = await c.paidForty();
    assert.equal((await c.change(named.a, "platform", 6000, `up-${named.op}`, { agreed: named.a.providers[0] })).state, "open");
    assert.equal((await c.change(named.a, "platform", 5000, `cut-${named.op}`, { other: false })).error, "buddy_agreement_required");
    assert.deepEqual([await c.step(named.a), (await c.record(named.a)).revised], [1, 6000]);
    // An agreement that is named has to be this Buddy's, also where none was needed.
    const wrong = await c.paidForty();
    assert.equal((await c.change(wrong.a, "platform", 6000, `up-${wrong.op}`, { agreed: wrong.traveller })).error, "buddy_agreement_required");
    // A price the platform raised alone, it may lower alone, down to the price in force.
    const alone = await c.paidForty();
    assert.equal((await c.change(alone.a, "platform", 6000, `up-${alone.op}`)).state, "open");
    assert.deepEqual([(await c.change(alone.a, "platform", 5000, `lower-${alone.op}`, { other: false })).state, (await c.record(alone.a)).revised], ["open", 5000]);
    assert.equal((await c.change(alone.a, "platform", 3500, `below-${alone.op}`, { other: false })).error, "buddy_agreement_required");
  });

  it("while a change is open the date, time, length and service of the booking do not move by another way", async () => {
    const move = (a: Appointment, set: string) => w.root.all(`UPDATE public.rent_buddy_bookings SET ${set},updated_at=now() WHERE id=$1`, [a.booking]);
    const { a, op, traveller } = await c.confirmed();
    await c.unquoted(a);
    for (const who of ["buddy", "traveller"] as const) {
      const k = who === "buddy" ? { a, op } : await (async () => { const n = await c.confirmed(); await c.unquoted(n.a); return n; })();
      assert.equal((await c.change(k.a, who, 5000, `up-${who}-${k.op}`)).state, "open");
      // As the older change route writes them: one field at a time.
      for (const set of ["booking_date=current_date", "start_time='00:00'", "duration_h=coalesce(duration_h,1)+1", "package_id=gen_random_uuid()", "rab_starts_at=clock_timestamp()"])
        await assert.rejects(move(k.a, set), /booking_terms_change_blocked/, set);
      // Anything else on the booking is not looked at.
      await move(k.a, "no_show_grace_expires_at=NULL");
    }
    // Once the window is answered the booking is as free as before.
    assert.equal((await c.answer(a, traveller, "accept")).state, "accepted");
    await move(a, "duration_h=coalesce(duration_h,1)+1");
    // A request of the traveller's own that has run out holds nothing, also before the sweep has come.
    const own = await c.confirmed();
    await c.unquoted(own.a);
    assert.equal((await c.change(own.a, "traveller", 5000, `own-${own.op}`)).state, "open");
    await c.leaves(own.a, 0);
    await move(own.a, "duration_h=coalesce(duration_h,1)+1");
    assert.equal(await c.sweep(), 1);
  });

  it("a no-show cannot be reported while an imposed change is open or has run out, so an expiry keeps its full basis", async () => {
    const report = (a: Appointment) => w.root.all("UPDATE public.rent_buddy_bookings SET status='no_show_pending',updated_at=now() WHERE id=$1 AND status IN ('confirmed','scheduled')", [a.booking]);
    // The routes store their report first, against the other party, and move the booking second.
    const stored = (a: Appointment, by: string, against: string) => w.root.all(`INSERT INTO public.rent_buddy_safety_events(booking_id,actor_user_id,target_user_id,event_type,event_status,metadata)
      VALUES ($1,$2,$3,'no_show','open','{}')`, [a.booking, by, against]);
    const reports = (a: Appointment) => w.root.one<number>("SELECT count(*)::int FROM public.rent_buddy_safety_events WHERE booking_id=$1 AND event_type='no_show'", [a.booking]);
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "buddy", 5000, `up-${op}`)).state, "open");
    await assert.rejects(report(a), /booking_no_show_blocked/);
    // The report itself is refused before it is stored, however often it is tried: none is left against the traveller.
    for (let i = 0; i < 3; i++) await assert.rejects(stored(a, a.providers[0]!, traveller), /booking_no_show_blocked/);
    assert.equal(await reports(a), 0);
    // The window runs out, and the report comes before the sweep does.
    await c.leaves(a, 0);
    await assert.rejects(stored(a, a.providers[0]!, traveller), /booking_no_show_blocked/);
    await assert.rejects(report(a), /booking_no_show_blocked/);
    assert.deepEqual([(await c.booking(a)).status, await reports(a)], ["scheduled", 0]);
    assert.equal(await c.sweep(), 1);
    assert.deepEqual([(await c.record(a)).outcome, (await c.record(a)).scope, (await c.booking(a)).status], ["expired", "full", "cancelled_by_traveler"]);
    // A request of the traveller's own does not stop a report, and a booking with no change is not looked at.
    const own = await c.confirmed(), plain = await c.confirmed();
    assert.equal((await c.change(own.a, "traveller", 4000, `own-${own.op}`)).state, "open");
    for (const k of [own, plain]) { await stored(k.a, k.a.providers[0]!, k.traveller); await report(k.a); }
    assert.deepEqual([(await c.booking(own.a)).status, (await c.booking(plain.a)).status, await reports(own.a), await reports(plain.a)], ["no_show_pending", "no_show_pending", 1, 1]);
    // Once the booking has been cancelled by the expiry, a report about it is no longer this draft's to refuse.
    await stored(a, a.providers[0]!, traveller);
  });

  it("a lower price, or the old price, set in a window that held nothing but a price ends the window at once", async () => {
    // 40 agreed and paid. The Buddy proposes 50, thinks again and records 35.
    const { a, op, traveller } = await c.paidForty();
    const up = await c.change(a, "buddy", 5000, `up-${op}`, { other: false });
    const lower = await c.change(a, "buddy", 3500, `lower-${op}`, { other: false });
    assert.deepEqual([lower.change, lower.state, lower.refund_scope, lower.steps], [up.change, "applied", "difference", 2]);
    assert.deepEqual((await c.basis(a)).map((b) => [b.kind, b.scope, b.original, b.revised, b.decrease]), [["price_reduced", "difference", 4000, 3500, 500]]);
    // Silence cancels nothing: there is no window any more.
    assert.deepEqual([await c.sweep(), (await c.booking(a)).status, (await c.figures(a)).force], [0, "scheduled", 3500]);
    assert.deepEqual([(await c.answer(a, traveller, "accept", r.service, 2, up.change)).state, (await c.answer(a, traveller, "decline", r.service, 2, up.change)).state], ["applied", "applied"]);
    // Back to the price in force: the proposal is taken back, the booking stands on its own terms, and nothing is given back.
    const b = await c.paidForty();
    const proposed = await c.change(b.a, "platform", 5000, `up-${b.op}`, { other: false });
    const back = await c.change(b.a, "buddy", 4000, `back-${b.op}`, { other: false });
    assert.deepEqual([back.change, back.state, back.refund_scope], [proposed.change, "restored", "original_policy"]);
    assert.deepEqual([await c.sweep(), (await c.booking(b.a)).status, (await c.figures(b.a)).force, (await c.prices(b.a)).length], [0, "scheduled", 4000, 0]);
    assert.equal((await c.change(b.a, "buddy", 5000, `again-${b.op}`, { other: false })).state, "open", "a new proposal is a new window");
    // Other terms were proposed too: a lower price does not answer those, so the window stays for the traveller.
    const k = await c.paidForty();
    assert.equal((await c.change(k.a, "buddy", 5000, `up-${k.op}`, { other: true })).state, "open");
    assert.deepEqual([(await c.change(k.a, "buddy", 3500, `lower-${k.op}`, { other: false })).state, await c.step(k.a)], ["open", 2]);
    // A lower price from the platform inside a window needs the Buddy, as outside one.
    const pl = await c.paidForty();
    assert.equal((await c.change(pl.a, "buddy", 5000, `up-${pl.op}`, { other: false })).state, "open");
    assert.equal((await c.change(pl.a, "platform", 3500, `cut-${pl.op}`, { other: false })).error, "buddy_agreement_required");
    assert.equal((await c.change(pl.a, "platform", 3500, `cut-agreed-${pl.op}`, { other: false, agreed: pl.a.providers[0] })).state, "applied");
    // A lower price alone does not take over a request of the traveller's: left unanswered, the request restores the booking and cancels nothing.
    const own = await c.paidForty();
    assert.equal((await c.change(own.a, "traveller", 4000, `own-${own.op}`)).state, "open");
    const cut = await c.change(own.a, "buddy", 3500, `cut-${own.op}`, { other: false });
    assert.deepEqual([cut.state, cut.initiator], ["open", "traveller"]);
    await c.leaves(own.a, 0);
    assert.equal(await c.sweep(), 1);
    assert.deepEqual([(await c.record(own.a)).outcome, (await c.booking(own.a)).status], ["restored", "scheduled"]);
    // A higher price, or other terms, from the Buddy does take it over.
    const taken = await c.paidForty();
    assert.equal((await c.change(taken.a, "traveller", 4000, `own-${taken.op}`)).state, "open");
    assert.equal((await c.change(taken.a, "buddy", 4500, `up-${taken.op}`, { other: false })).initiator, "buddy");
  });

  it("taking the feature out of use: with only the recording of new changes revoked, open changes can still be answered and still run out", async () => {
    const { a, op, traveller } = await c.confirmed(), other = await c.confirmed();
    assert.equal((await c.change(a, "buddy", 5000, `up-${op}`)).state, "open");
    assert.equal((await c.change(other.a, "buddy", 5000, `up-${other.op}`)).state, "open");
    await w.root.all("REVOKE EXECUTE ON FUNCTION public.rab_material_change_open(uuid,text,bigint,boolean,integer,text,text,uuid,timestamptz) FROM service_role");
    try {
      const refused = await c.change(a, "buddy", 5500, `more-${op}`) as unknown as { raised?: string };
      assert.match(String(refused.raised), /permission denied/);
      assert.equal((await c.answer(a, traveller, "accept")).state, "accepted");
      await c.leaves(other.a, 0);
      assert.equal(await c.sweep(), 1);
      assert.deepEqual([(await c.record(other.a)).outcome, await c.blocked(a)], ["expired", "finance_answer_required"]);
      // The refusals stay: a price still cannot be written onto an agreed booking in place, and now there is no way to record one.
      const agreed = await c.confirmed();
      await c.unquoted(agreed.a);
      await assert.rejects(w.root.all("UPDATE public.rent_buddy_bookings SET total_usd=total_usd+1 WHERE id=$1", [agreed.a.booking]), /booking_price_change_unrecorded/);
    } finally {
      await w.root.all("GRANT EXECUTE ON FUNCTION public.rab_material_change_open(uuid,text,bigint,boolean,integer,text,text,uuid,timestamptz) TO service_role");
    }
  });

  const attachExtras = (s: Session, booking: string, traveler: string, ids: string[]) =>
    r.call<Json>(s, "SELECT public.rab_attach_booking_addons($1,$2,$3::uuid[]) v", [booking, traveler, ids]) as Promise<Json>;
  async function extrasFixture(openPayment = false) {
    const { a, traveller } = await c.confirmed();
    if (openPayment) assert.equal(await c.attempt(a, randomUUID()), "opened");
    await c.unquoted(a, ",status='requested',payment_status='not_required',rab_settlement_terms=NULL");
    const id = await w.root.one<string>(`INSERT INTO public.rent_buddy_addons(buddy_id,title,price_usd)
      SELECT buddy_id,'fixture extra',15.25 FROM public.rent_buddy_bookings WHERE id=$1 RETURNING id`, [a.booking]);
    const snapshot = () => w.root.one(`SELECT jsonb_build_array(total_usd,addons_total_usd,
      (SELECT count(*) FROM public.rent_buddy_booking_addons WHERE booking_id=b.id))
      FROM public.rent_buddy_bookings b WHERE b.id=$1`, [a.booking]);
    return { a, traveller, id, snapshot };
  }

  it("refuses paid extras while an open attempt is missing from the booking summary", async () => {
    const { a, traveller, id, snapshot } = await extrasFixture(true);
    const result = await attachExtras(r.service, a.booking, traveller, [id]);
    assert.match(String(result.raised), /booking_addons_payment_pending/);
    assert.deepEqual(await snapshot(), [40, 0, 0]);
    assert.deepEqual(await c.payments(a), [{ no: 1, state: "processing", captured: 0 }]);
  });

  it("rejects an old checkout waiting for a paid extra to commit", async () => {
    const { a, traveller, id, snapshot } = await extrasFixture();
    const owner = await w.session("owner"), checkout = await w.session();
    await owner.all("BEGIN");
    try {
      assert.equal((await attachExtras(owner, a.booking, traveller, [id])).newTotal, 55.25);
      const opening = c.attempt(a, randomUUID(), checkout);
      try { await w.waitingOnLock(checkout.pid); } finally { await owner.all("COMMIT"); }
      const result = await opening;
      assert.match(typeof result === "object" ? result.raised : String(result), /price_revision_superseded/);
    } catch (err) {
      await owner.all("ROLLBACK");
      throw err;
    }
    assert.deepEqual(await c.payments(a), []);
    assert.deepEqual(await snapshot(), [55.25, 15.25, 1]);
  });

  it("serializes concurrent add-on retries and returns the committed price once", async () => {
    const { a, traveller, id, snapshot } = await extrasFixture();
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const first = attachExtras(x, a.booking, traveller, [id, id]);
    const retry = attachExtras(y, a.booking, traveller, [id]);
    try { await w.waitingTogether(x.pid, y.pid); } finally { await row.release(); }
    const results = await Promise.all([first, retry]);
    const applied = results.find(v => v.addonsAdded === 1);
    assert.equal(applied?.newTotal, 55.25, JSON.stringify(results));
    assert.equal(applied?.depositUsd + applied?.cashBalanceDue, 55.25);
    assert.equal(results.find(v => v.alreadyAttached)?.totalUsd, 55.25);
    assert.deepEqual(await snapshot(), [55.25, 15.25, 1]);
  });

  it("preserves saved extras across 4412 rollback, reinstall and replay", async () => {
    const { a, traveller, id, snapshot } = await extrasFixture();
    const install = readFileSync(new URL("../../migrations/4412_rab_attach_booking_addons.sql", import.meta.url), "utf8");
    const rollback = readFileSync(new URL("../../../../../db/rollback/2026-12-22-4412-rab-attach-booking-addons-rollback.sql", import.meta.url), "utf8");
    assert.equal((await attachExtras(r.service, a.booking, traveller, [id])).newTotal, 55.25);
    await w.root.all(rollback);
    try {
      assert.equal(await w.root.one("SELECT to_regprocedure('public.rab_attach_booking_addons(uuid,uuid,uuid[])') IS NULL"), true);
      assert.equal(await w.root.one("SELECT to_regprocedure('public.rab_check_addon_charge()') IS NULL"), true);
      assert.deepEqual(await snapshot(), [55.25, 15.25, 1]);
    } finally { await w.root.all(install); }
    assert.equal((await attachExtras(r.service, a.booking, traveller, [id])).alreadyAttached, true);
    assert.deepEqual(await snapshot(), [55.25, 15.25, 1]);
  });

  it("observes acceptance committed while the add-on request waits for the booking", async () => {
    const { a, traveller, id, snapshot } = await extrasFixture();
    const x = await w.session(), owner = await w.session("owner");
    await owner.all("BEGIN");
    await owner.all("UPDATE public.rent_buddy_bookings SET status='scheduled' WHERE id=$1", [a.booking]);
    const pending = attachExtras(x, a.booking, traveller, [id]);
    try { await w.waitingOnLock(x.pid); } finally { await owner.all("COMMIT"); }
    assert.match(String((await pending).raised), /booking_price_change_unrecorded/);
    assert.deepEqual(await snapshot(), [40, 0, 0]);
  });

  it("rolls back the entire add-on selection on invalid input or a suppressed total write", async () => {
    const { a, traveller, id, snapshot } = await extrasFixture();
    const other = await extrasFixture();
    assert.match(String((await attachExtras(r.service, a.booking, other.traveller, [id])).raised), /booking_addons_changed/);
    assert.match(String((await attachExtras(r.service, a.booking, traveller, [id, other.id])).raised), /booking_addons_invalid/);
    assert.deepEqual(await snapshot(), [40, 0, 0]);
    await w.root.all(`CREATE FUNCTION public.test_skip_extras() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
      CREATE TRIGGER test_skip_extras BEFORE UPDATE OF addons_total_usd ON public.rent_buddy_bookings
      FOR EACH ROW EXECUTE FUNCTION public.test_skip_extras()`);
    try {
      assert.match(String((await attachExtras(r.service, a.booking, traveller, [id])).raised), /booking_addons_changed/);
      assert.deepEqual(await snapshot(), [40, 0, 0]);
    } finally {
      await w.root.all("DROP TRIGGER test_skip_extras ON public.rent_buddy_bookings; DROP FUNCTION public.test_skip_extras()");
    }
  });

  it("a priced add-on is refused on an agreed booking before it is stored, so none stays attached that is in no total", async () => {
    const attach = (a: Appointment, price: number) => w.root.all(
      "INSERT INTO public.rent_buddy_booking_addons(booking_id,title,price_usd) VALUES ($1,'fixture add-on',$2)", [a.booking, price]);
    const attached = (a: Appointment) => w.root.one<number>("SELECT count(*)::int FROM public.rent_buddy_booking_addons WHERE booking_id=$1", [a.booking]);
    const { a } = await c.paidForty();
    await c.unquoted(a);
    // Simulate a legacy client that stores the add-on before raising the total. Sent twice, it is refused twice and nothing is left behind.
    for (let i = 0; i < 2; i++) await assert.rejects(attach(a, 15), /booking_price_change_unrecorded/);
    assert.deepEqual([await attached(a), (await c.figures(a)).total], [0, 40]);
    // An add-on without a price changes no total.
    await attach(a, 0);
    assert.equal(await attached(a), 1);
    // A booking from the quote path could never have its total raised. There the add-on used to be stored all the same.
    const quoted = await c.paidForty();
    await assert.rejects(attach(quoted.a, 15), /booking_price_change_unrecorded/);
    // Before the Buddy has accepted, an add-on is part of what will be agreed: it is stored, and its price counts.
    const early = await c.confirmed();
    await c.unquoted(early.a, ",status='requested'");
    await attach(early.a, 15);
    await w.root.all("UPDATE public.rent_buddy_bookings SET total_usd=total_usd+15 WHERE id=$1", [early.a.booking]);
    await c.unquoted(early.a, ",status='scheduled'");
    assert.deepEqual([await attached(early.a), await c.figures(early.a)], [1, { total: 55, reviewed: 4000, force: 5500 }]);
  });

  it("a traveller cannot lower a price alone, also not one that is still to be paid, and only the service reads the prices", async () => {
    const { a, op, traveller } = await c.paidForty();
    await c.accepts(a, traveller, 5000, `fifty-${op}`);
    for (const agreed of [null, traveller])
      assert.equal((await c.change(a, "traveller", 4500, `alone-${agreed}-${op}`, { other: false, agreed })).error, "buddy_agreement_required");
    assert.deepEqual([(await c.price(a)).latest, (await c.prices(a)).length], [5000, 1]);
    const lower = await c.change(a, "traveller", 4500, `agreed-${op}`, { other: false });
    assert.equal(lower.state, "applied", JSON.stringify(lower));
    // The Buddy who agreed is named. The lower price authorises no charge: that needs the traveller, and is the capture owner's.
    const [row] = await w.root.all<Json>(`SELECT agreed_by,initiator,decided_by,kind FROM public.rab_material_change_refund_basis WHERE booking_id=$1 ORDER BY seq DESC LIMIT 1`, [a.booking]);
    assert.deepEqual(row, { agreed_by: a.providers[0], initiator: "traveller", decided_by: null, kind: "price_reduced" });
    for (const role of ["anon", "authenticated"])
      assert.equal(await w.root.one<boolean>(`SELECT has_function_privilege($1,'public.rab_material_change_start_block(uuid)','EXECUTE')
        OR has_table_privilege($1,'public.rab_material_change_payment_state','SELECT') OR has_table_privilege($1,'public.rab_material_change_price_state','SELECT')`, [role]), false);
  });

  it("a request of the traveller's own that has run out does not hold the start until the sweep comes", async () => {
    const { a, op } = await c.paidForty();
    assert.equal((await c.change(a, "traveller", 6000, `ask-${op}`, { other: false })).state, "open");
    assert.equal(await c.blocked(a), "reconfirmation_open");
    await assert.rejects(c.starts(a), /booking_start_blocked/);
    // It ran out. The original booking stands, so the service starts; the sweep only writes that down afterwards.
    await c.leaves(a, 0);
    assert.equal(await c.blocked(a), null);
    await c.starts(a);
    assert.equal(await c.sweep(), 1);
    assert.deepEqual([(await c.record(a)).outcome, (await c.record(a)).scope, (await c.record(a)).after, (await c.booking(a)).status], ["restored", "original_policy", "in_progress", "in_progress"]);
    // An imposed change that has run out still holds the start: that booking is to be cancelled.
    const imposed = await c.paidForty();
    assert.equal((await c.change(imposed.a, "buddy", 5000, `up-${imposed.op}`)).state, "open");
    await c.leaves(imposed.a, 0);
    await assert.rejects(c.starts(imposed.a), /booking_start_blocked/);
    assert.equal(await c.sweep(), 1);
  });

  it("a service cannot start while a change waits for its answer, or Finance reports a payment as outstanding", async () => {
    const { a, op, traveller } = await c.paidForty();
    assert.equal((await c.change(a, "buddy", 5000, `up-${op}`)).state, "open");
    for (const status of ["in_progress", "completed", "completed_pending_traveler_confirmation"])
      await assert.rejects(c.starts(a, status), /booking_start_blocked/, status);
    assert.deepEqual([(await c.booking(a)).status, await c.blocked(a)], ["scheduled", "reconfirmation_open"]);
    const accepted = await c.answer(a, traveller, "accept");
    for (const invalid of [
      { refund_minor: 0 }, { service_minor: 0 }, { service_minor: -1, refund_minor: 0 },
      { service_minor: 0, refund_minor: -1 }, { service_minor: "0", refund_minor: 0 },
      { service_minor: 0.5, refund_minor: 0 }, { service_minor: 1e25, refund_minor: 0 },
      { change: "stale", service_minor: 0, refund_minor: 0 },
    ]) {
      await c.finance(a, { change: accepted.change, ...invalid });
      assert.equal((await c.prices(a)).at(-1)?.status, "unknown");
      assert.equal(await c.blocked(a), "finance_answer_required");
      await assert.rejects(c.starts(a), /booking_start_blocked/);
    }
    // No answer from Finance, an answer it holds, and an answer that something is outstanding all refuse the start.
    for (const [answer, why] of [[null, "finance_answer_required"], [{ change: accepted.change, held: "under review" }, "finance_answer_required"],
      [{ change: accepted.change, service_minor: 1000, refund_minor: 0 }, "payment_unresolved"]] as const) {
      await c.finance(a, answer);
      await assert.rejects(c.starts(a), /booking_start_blocked/);
      assert.deepEqual([(await c.booking(a)).status, await c.blocked(a)], ["scheduled", why]);
    }
    await c.finance(a, { change: accepted.change, service_minor: 0, refund_minor: 0 });
    await c.starts(a);
    assert.equal((await c.booking(a)).status, "in_progress");
    // An acceptance and a start arriving at once: the start waits for the answer and is refused.
    const both = await c.paidForty();
    assert.equal((await c.change(both.a, "buddy", 5000, `up-${both.op}`, { other: false })).state, "open");
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [both.a.booking]);
    const accepting = c.answer(both.a, both.traveller, "accept", x);
    await w.waitingOnLock(x.pid);
    const starting = assert.rejects(y.all("UPDATE public.rent_buddy_bookings SET status='in_progress' WHERE id=$1", [both.a.booking]), /booking_start_blocked/);
    await w.waitingTogether(x.pid, y.pid);
    await row.release();
    assert.equal((await accepting).state, "accepted");
    await starting;
    assert.deepEqual([(await c.booking(both.a)).status, await c.blocked(both.a)], ["scheduled", "finance_answer_required"]);
    // A price that was only lowered asks for no further payment: Finance is not asked, and the start is not held.
    const cheaper = await c.paidForty();
    assert.equal((await c.change(cheaper.a, "buddy", 3500, `cheaper-${cheaper.op}`, { other: false })).state, "applied");
    assert.equal(await c.blocked(cheaper.a), null);
    await c.starts(cheaper.a);
    // A booking with no record here is never refused.
    const plain = await c.confirmed();
    assert.equal(await c.blocked(plain.a), null);
    await c.starts(plain.a);
    assert.deepEqual([(await c.booking(cheaper.a)).status, (await c.booking(plain.a)).status], ["in_progress", "in_progress"]);
  });

  it("an instruction sent twice is one record, and a key cannot carry something else", async () => {
    const { a, op, traveller } = await c.paidForty();
    const other = await c.paidForty();
    const fifty = await c.accepts(a, traveller, 5000, `fifty-${op}`);
    const again = await c.change(a, "buddy", 5000, `fifty-${op}`, { other: false });
    assert.deepEqual([again.replayed, again.change, again.state], [true, fifty.change, "accepted"]);
    assert.equal((await c.change(other.a, "buddy", 5000, `fifty-${op}`, { other: false })).error, "key_used_elsewhere");
    const lower = await c.change(a, "buddy", 4500, `lower-${op}`, { other: false });
    const twice = await c.change(a, "buddy", 4500, `lower-${op}`, { other: false });
    assert.deepEqual([twice.replayed, twice.change, twice.state], [true, lower.change, "applied"]);
    // The same price under a new key is not a second reduction.
    assert.equal((await c.change(a, "buddy", 4500, `lower-again-${op}`, { other: false })).error, "nothing_changed");
    assert.deepEqual((await c.prices(a)).map((p) => [p.revised, p.role]), [[5000, "superseded"], [4500, "latest_price"]]);
    assert.equal(await w.root.one<number>(`SELECT count(*)::int FROM public.rab_material_change_steps s JOIN ${CHANGES} m ON m.id=s.change_id WHERE m.booking_id=$1`, [a.booking]), 2);
    // An answer sent twice, in either sense, is the one decision.
    for (const what of ["accept", "decline"] as const) assert.deepEqual([(await c.answer(a, traveller, what)).state, (await c.answer(a, traveller, what)).replayed], ["accepted", true]);
    assert.equal((await c.booking(a)).status, "scheduled");
    assert.deepEqual(await c.prices(other.a), []);
  });

  it("price after price in one window never moves its deadline, and the window runs out when it was first due", async () => {
    const { a, op, traveller } = await c.paidForty();
    await c.accepts(a, traveller, 5000, `fifty-${op}`);
    assert.equal((await c.change(a, "buddy", 5500, `a-${op}`, { other: false, window: 300 })).state, "open");
    const due = await c.deadline(a);
    for (const [i, to] of [5600, 5700, 5800, 5900].entries()) {
      const more = await c.change(a, i % 2 ? "platform" : "buddy", to, `b${i}-${op}`, { other: i % 2 === 1, window: 86400 * (i + 1) });
      assert.deepEqual([more.state, more.steps], ["open", i + 2]);
      assert.equal(await c.deadline(a), due);
    }
    await assert.rejects(w.root.all(`UPDATE ${CHANGES} SET deadline=deadline+interval '1 hour' WHERE booking_id=$1 AND outcome='open'`, [a.booking]), /reconfirmation_deadline_fixed/);
    await c.leaves(a, 0);
    // An acceptance now is too late, whatever step it names.
    const late = await c.answer(a, traveller, "accept");
    assert.deepEqual([late.state, late.cause, late.refund_scope], ["expired", "reconfirmation_expired", "full"]);
    assert.equal((await c.booking(a)).status, "cancelled_by_traveler");
    assert.deepEqual((await c.prices(a)).map((p) => [p.revised, p.status]), [[5000, "cancelled"]]);
  });

  it("a decided change is a fixed record, readable by the service only", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "buddy", a.terms.amount + 1000, `up-${op}`)).state, "open");
    assert.equal((await c.answer(a, traveller, "decline")).state, "declined");
    await assert.rejects(w.root.all(`UPDATE ${CHANGES} SET refund_scope='none' WHERE booking_id=$1`, [a.booking]), /material_change_record_fixed/);
    await assert.rejects(w.root.all(`DELETE FROM ${CHANGES} WHERE booking_id=$1`, [a.booking]), /material_change_record_fixed/);
    await assert.rejects(w.root.all(`UPDATE public.rab_material_change_steps SET revised_minor=0 WHERE change_id IN (SELECT id FROM ${CHANGES} WHERE booking_id=$1)`, [a.booking]), /material_change_record_fixed/);
    // Every function and relation of the draft, by what is installed and not by a list kept here.
    const relations = [CHANGES, "public.rab_material_change_cancel_notices", "public.rab_material_change_steps", "public.rab_material_change_refund_basis", "public.rab_material_change_price_state",
      "public.rab_material_change_payment_state", "public.rab_material_change_no_show_notes"];
    const usable = (role: string) => w.root.all<Json>(`SELECT p.proname AS name FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
      AND p.proname LIKE 'rab\\_material\\_change\\_%' AND has_function_privilege($1,p.oid,'EXECUTE') ORDER BY 1`, [role]);
    for (const role of ["anon", "authenticated"]) {
      assert.deepEqual(await usable(role), [], `${role} may call a function of the draft`);
      for (const what of relations) assert.equal(await w.root.one<boolean>("SELECT has_table_privilege($1,$2,'SELECT')", [role, what]), false, `${role} may read ${what}`);
    }
    assert.deepEqual((await usable("service_role")).map((f) => f.name),
      ["rab_material_change_answer", "rab_material_change_cancel_booking", "rab_material_change_cancel_preview", "rab_material_change_cancellation_check", "rab_material_change_claim_cancel", "rab_material_change_expire_due", "rab_material_change_finish_cancel", "rab_material_change_kept_basis", "rab_material_change_open", "rab_material_change_price_in_force", "rab_material_change_start_block", "rab_material_change_stuck_cancel"]);
    for (const what of relations) {
      assert.equal(await w.root.one<boolean>("SELECT has_table_privilege('service_role',$1,'SELECT')", [what]), what !== "public.rab_material_change_cancel_notices", what);
      assert.equal(await w.root.one<boolean>("SELECT has_table_privilege('service_role',$1,'INSERT,UPDATE,DELETE')", [what]), false, what);
    }
    assert.equal(await w.root.one<boolean>(`SELECT has_table_privilege('service_role','${CHANGES}','INSERT,UPDATE,DELETE')`), false);
  });

  it("the rollback refuses once a change is recorded, and leaves everything in place", async () => {
    assert.ok(await w.root.one<number>(`SELECT count(*)::int FROM ${CHANGES}`) > 0);
    // The link to Finance goes first. It holds nothing, so it rolls back with records in place, and the start rule falls back to the open change alone.
    const pending = await c.paidForty();
    const accepted = await c.accepts(pending.a, pending.traveller, 5000, `fifty-${pending.op}`);
    await c.finance(pending.a, { change: accepted.change, service_minor: 1000, refund_minor: 0 });
    assert.equal(await c.blocked(pending.a), "payment_unresolved");
    await assert.rejects(c.rollback(), /material_change_rollback_refused/);
    await c.link.rollback();
    assert.equal(await c.blocked(pending.a), null);
    const all = await w.root.one<number>(OBJECTS);
    await assert.rejects(c.rollback(), /material_change_rollback_refused/);
    assert.equal(await w.root.one<number>(OBJECTS), all);
    // Fed to plain psql, which goes on after an error, the refusal still stops everything.
    const plain = spawnSync("psql", ["-X", "-q", "-At", w.url], { input: fixture("bookingMaterialChangeRollbackProposal"), encoding: "utf8", timeout: 60_000 });
    assert.match(plain.stderr, /material_change_rollback_refused/);
    assert.equal(await w.root.one<number>(OBJECTS), all);
  });
});
