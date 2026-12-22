/**
 * The owner's decisions of 2026-12-22 on changed terms of a confirmed Buddy booking, at the booking's
 * side: who is answerable for a change, one deadline that never moves later, declining and expiry, the
 * stored cause of a cancellation, a lower price, a higher price, and every step sent twice or at once.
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
const OBJECTS = `SELECT (to_regclass('${CHANGES}') IS NOT NULL)::int + (to_regclass('public.rab_material_change_steps') IS NOT NULL)::int
  + (to_regclass('public.rab_material_change_refund_basis') IS NOT NULL)::int
  + (SELECT count(*)::int FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname LIKE 'rab\\_material\\_change\\_%')
  + (SELECT count(*)::int FROM pg_trigger WHERE tgname='zz_rab_material_change_on_cancel')`;

function changeWorld(w: World, r: BuddyWorld) {
  async function confirmed() {
    const a = await r.appointment(), op = randomUUID();
    assert.equal(await a.attest(op), "recorded");
    assert.equal(await a.reserve(op), "held");
    assert.equal((await a.execute(op)).state, "confirmed");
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
    if (v.change && !v.replayed) viewed.set(a.booking, v);
    return v;
  };
  const answer = (a: Appointment, actor: string, what: "accept" | "decline", s: Session = r.service, seen = viewed.get(a.booking)) =>
    r.call<Json>(s, "SELECT public.rab_material_change_answer($1,$2,$3,$4,$5) v",
      [a.booking, actor, what, seen?.change ?? null, seen?.steps ?? null]) as Promise<Json>;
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
  /** An attempt as checkout stores it before the provider has answered. */
  const attempt = (a: Appointment, key: string) => r.call<string>(r.service, `INSERT INTO ${PAYMENTS}(id,booking_id,attempt_no,provider,idempotency_key,intent_ref,intent_state,recipient_ref,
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
  return { confirmed, change, answer, sweep, leaves, deadline, booking, basis, payments, attempt, lands, rollback, startsAt, endedOtherwise };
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
    assert.equal((await c.answer(a, traveller, "decline")).error, "no_open_change");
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
    assert.equal((await revise("later", await time(2))).steps, 3);
    assert.equal(await c.deadline(a), earlier);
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
    // The deadline is capped by the start, but nothing stops the booking from starting with the window open.
    await w.root.all("UPDATE public.rent_buddy_bookings SET status='in_progress' WHERE id=$1", [a.booking]);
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

  it("an acceptance sent in time but served after the deadline, with the sweep running beside it, ends as one expiry", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "buddy", a.terms.amount + 1000, `up-${op}`)).state, "open");
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const accept = c.answer(a, traveller, "accept", x);
    await w.waitingOnLock(x.pid);
    await c.leaves(a, 0);
    const swept = c.sweep(y);
    await w.waitingTogether(x.pid, y.pid);
    await row.release();
    const [answered, count] = [await accept, await swept];
    assert.equal(answered.state, "expired", JSON.stringify(answered));
    assert.ok(count === 0 || count === 1, String(count));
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

  it("a decided change is a fixed record, readable by the service only", async () => {
    const { a, op, traveller } = await c.confirmed();
    assert.equal((await c.change(a, "buddy", a.terms.amount + 1000, `up-${op}`)).state, "open");
    assert.equal((await c.answer(a, traveller, "decline")).state, "declined");
    await assert.rejects(w.root.all(`UPDATE ${CHANGES} SET refund_scope='none' WHERE booking_id=$1`, [a.booking]), /material_change_record_fixed/);
    await assert.rejects(w.root.all(`DELETE FROM ${CHANGES} WHERE booking_id=$1`, [a.booking]), /material_change_record_fixed/);
    await assert.rejects(w.root.all(`UPDATE public.rab_material_change_steps SET revised_minor=0 WHERE change_id IN (SELECT id FROM ${CHANGES} WHERE booking_id=$1)`, [a.booking]), /material_change_record_fixed/);
    const may = (role: string, what: string) => w.root.one<boolean>(what.includes("(")
      ? "SELECT has_function_privilege($1,$2,'EXECUTE')" : "SELECT has_table_privilege($1,$2,'SELECT')", [role, what]);
    for (const role of ["anon", "authenticated"]) {
      for (const what of [CHANGES, "public.rab_material_change_steps", "public.rab_material_change_refund_basis",
        "public.rab_material_change_open(uuid,text,bigint,boolean,integer,text,text,uuid,timestamptz)", "public.rab_material_change_answer(uuid,uuid,text,uuid,integer)",
        "public.rab_material_change_expire_due()", "public.rab_material_change_close(uuid,text,uuid)"]) {
        assert.equal(await may(role, what), false, `${role} may use ${what}`);
      }
    }
    assert.equal(await may("service_role", "public.rab_material_change_refund_basis"), true);
    assert.equal(await may("service_role", "public.rab_material_change_close(uuid,text,uuid)"), false);
    assert.equal(await w.root.one<boolean>(`SELECT has_table_privilege('service_role','${CHANGES}','INSERT,UPDATE,DELETE')`), false);
  });

  it("the rollback refuses once a change is recorded, and leaves everything in place", async () => {
    const all = await w.root.one<number>(OBJECTS);
    assert.ok(await w.root.one<number>(`SELECT count(*)::int FROM ${CHANGES}`) > 0);
    await assert.rejects(c.rollback(), /material_change_rollback_refused/);
    assert.equal(await w.root.one<number>(OBJECTS), all);
    // Fed to plain psql, which goes on after an error, the refusal still stops everything.
    const plain = spawnSync("psql", ["-X", "-q", "-At", w.url], { input: fixture("bookingMaterialChangeRollbackProposal"), encoding: "utf8", timeout: 60_000 });
    assert.match(plain.stderr, /material_change_rollback_refused/);
    assert.equal(await w.root.one<number>(OBJECTS), all);
  });
});
