/**
 * Capture when the outcome of an earlier attempt is not known: a lost answer, a provider that confirms
 * late, a cancellation that races the capture, a retry. Synthetic attempts only: rows written as the
 * payment store writes them, no provider and no money.
 *
 * Three clones. The first has the one-capture rehearsal (fixtures/bookingCaptureRehearsal.sql) and
 * shows what it already keeps, and the one case it lets through. The second adds the PROPOSED
 * fixtures/bookingCaptureOutcomeProposal.sql and its rollback. The third has the proposal alone on the
 * release as it is, because the proposal must not depend on the rehearsal.
 */
import { readFileSync } from "node:fs";
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type Session, type World } from "./bookingOwnerWorld.ts";
import { buddyWorld, type Appointment, type BuddyWorld } from "./bookingOwnerBuddyWorld.ts";

type Json = Record<string, any>;
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.sql`, import.meta.url), "utf8");
const PAYMENTS = "public.rent_buddy_booking_payments";

function captureWorld(w: World, r: BuddyWorld) {
  async function confirmed() {
    const a = await r.appointment(), op = randomUUID();
    assert.equal(await a.attest(op), "recorded");
    assert.equal(await a.reserve(op), "held");
    assert.equal((await a.execute(op)).state, "confirmed");
    return { a, op };
  }
  /** An attempt as checkout stores it before the provider has answered: its state, its intent if one is known, nothing captured. */
  const open = (a: Appointment, key: string, no: number, how: { state?: string; intent?: string | null; intentState?: string | null } = {}, s: Session = r.service) =>
    r.call<string>(s, `INSERT INTO ${PAYMENTS}(id,booking_id,attempt_no,provider,idempotency_key,intent_ref,intent_state,recipient_ref,
        recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,
        commission_minor,platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,amount_captured_minor)
      SELECT gen_random_uuid(),$1,$2,'stripe',$3,$4,$5,'fixture',p.id,'direct',$6,'USD',$7,$7,0,0,0,$8,0,0,1000,'fixture','none','PT','PT',0
        FROM public.payment_parties p WHERE p.profile_id=$9 RETURNING 'opened'`,
      [a.booking, no, key, how.intent === undefined ? `pi_${key}` : how.intent, how.intentState === undefined ? "processing" : how.intentState,
        how.state ?? "processing", a.terms.amount, a.terms.amount / 10, a.providers[0]]);
  /** The provider's confirmation arrives for this attempt. The rows it changed. */
  const lands = (a: Appointment, no: number, s: Session = r.service) =>
    s.all<Json>(`UPDATE ${PAYMENTS} SET state='succeeded',intent_state='succeeded',amount_captured_minor=amount_minor WHERE booking_id=$1 AND attempt_no=$2 RETURNING attempt_no AS no`, [a.booking, no]);
  /** The provider confirmed that this attempt is ended and took nothing. */
  const ended = (a: Appointment, no: number) =>
    w.root.all(`UPDATE ${PAYMENTS} SET state='canceled',intent_state='canceled' WHERE booking_id=$1 AND attempt_no=$2`, [a.booking, no]);
  const rows = (a: Appointment) => w.root.all<Json>(`SELECT attempt_no AS no,state,amount_captured_minor::int AS captured FROM ${PAYMENTS} WHERE booking_id=$1 ORDER BY attempt_no`, [a.booking]);
  const reports = (a: Appointment) => w.root.all<Json>("SELECT intent_ref,amount_minor::int AS amount FROM public.rab_duplicate_capture_reports WHERE booking_id=$1 ORDER BY intent_ref", [a.booking]);
  return { confirmed, open, lands, ended, rows, reports };
}

describe("Capture with an unknown outcome, under the one-capture rehearsal as it is", { skip: !HAVE_DB }, () => {
  let w: World, r: BuddyWorld, c: ReturnType<typeof captureWorld>;
  before(async () => {
    w = await bookingOwnerWorld("capture_outcome_today");
    await w.root.all(fixture("bookingCaptureRehearsal"));
    r = await buddyWorld(w);
    c = captureWorld(w, r);
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { try { await r?.stopApi(); } finally { await w?.close(); } });

  it("a charge whose answer was lost and is sent again, under its key or as a new attempt, takes nothing more", async () => {
    const { a, op } = await c.confirmed();
    assert.equal(await a.charge(`paid-${op}`), "charged");
    assert.deepEqual(await a.charge(`paid-${op}`), { raised: "booking_already_captured" });
    assert.deepEqual(await a.charge(`paid-${op}`, r.service, 0, 2), { raised: "booking_already_captured" });
    assert.deepEqual(await c.rows(a), [{ no: 1, state: "succeeded", captured: 4000 }]);
    assert.deepEqual(await c.reports(a), []);
  });

  it("an attempt opened twice under its key is one attempt, and its late confirmation lands on it once", async () => {
    const { a, op } = await c.confirmed();
    assert.equal(await c.open(a, `open-${op}`, 1), "opened");
    assert.match(String((await c.open(a, `open-${op}`, 1) as Json).raised), /rbbp_key_once|duplicate key/);
    assert.deepEqual(await c.rows(a), [{ no: 1, state: "processing", captured: 0 }]);
    assert.deepEqual(await c.lands(a, 1), [{ no: 1 }]);
    // The same confirmation written again as a bare update is refused by the installed dispute fence (4344), and changes nothing.
    await assert.rejects(c.lands(a, 1), /rbbp_dispute_fence/);
    assert.deepEqual(await c.rows(a), [{ no: 1, state: "succeeded", captured: 4000 }]);
    assert.deepEqual(await c.reports(a), []);
  });

  it("a capture that lands after the traveller cancelled is kept on its attempt, and no new attempt can be opened", async () => {
    const { a, op } = await c.confirmed();
    assert.equal(await c.open(a, `race-${op}`, 1), "opened");
    assert.equal(await a.cancel(), 1);
    assert.deepEqual(await c.lands(a, 1), [{ no: 1 }]);
    assert.deepEqual(await c.rows(a), [{ no: 1, state: "succeeded", captured: 4000 }]);
    assert.equal(await w.root.one("SELECT status::text FROM public.rent_buddy_bookings WHERE id=$1", [a.booking]), "cancelled_by_traveler");
    assert.deepEqual(await a.charge(`after-${op}`, r.service, 0, 2), { raised: "appointment_payment_review_required" });
    // The database records the money and decides no refund: that is the cancelled-booking stop's work (cancelledBookingStop.ts).
    assert.equal(await w.root.one<number>(`SELECT public.rab_refund_owed(p)::int FROM ${PAYMENTS} p WHERE booking_id=$1`, [a.booking]), 0);
    assert.equal(await w.root.one<number>("SELECT count(*)::int FROM public.rent_buddy_payment_refunds f JOIN " + PAYMENTS + " p ON p.id=f.booking_payment_id WHERE p.booking_id=$1", [a.booking]), 0);
  });

  it("GAP: a second attempt is charged while the first is still open, and the first then lands as a reported duplicate", async () => {
    const { a, op } = await c.confirmed();
    assert.equal(await c.open(a, `slow-${op}`, 1), "opened");
    assert.equal(await a.charge(`second-${op}`, r.service, 0, 2), "charged");
    // The provider confirms the first after all. The traveller has now paid twice.
    assert.deepEqual(await c.lands(a, 1), []);
    assert.deepEqual(await c.rows(a), [{ no: 1, state: "processing", captured: 0 }, { no: 2, state: "succeeded", captured: 4000 }]);
    assert.deepEqual(await c.reports(a), [{ intent_ref: `pi_slow-${op}`, amount: 4000 }]);
  });
});

describe("PROPOSED: no new attempt while an earlier one can still be captured", { skip: !HAVE_DB }, () => {
  let w: World, r: BuddyWorld, c: ReturnType<typeof captureWorld>;
  before(async () => {
    w = await bookingOwnerWorld("capture_outcome_proposed");
    await w.root.all(fixture("bookingCaptureRehearsal"));
    await w.root.all(fixture("bookingCaptureOutcomeProposal"));
    r = await buddyWorld(w);
    c = captureWorld(w, r);
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { try { await r?.stopApi(); } finally { await w?.close(); } });
  const REFUSED = { raised: "earlier_payment_outcome_required" };

  for (const [what, how] of [
    ["is with the provider", {}],
    ["was started and has no recorded intent", { state: "creating", intent: null, intentState: null }],
    ["failed on a payment method and its intent is still open", { state: "failed", intentState: "requires_payment_method" }],
  ] as const) {
    it(`a second attempt is refused while the first ${what}, and taken once the provider has ended the first`, async () => {
      const { a, op } = await c.confirmed();
      assert.equal(await c.open(a, `first-${op}`, 1, how), "opened");
      assert.deepEqual(await c.open(a, `second-${op}`, 2), REFUSED);
      assert.equal((await c.rows(a)).length, 1);
      await c.ended(a, 1);
      assert.equal(await a.charge(`second-${op}`, r.service, 0, 2), "charged");
      assert.deepEqual((await c.rows(a)).map((p) => [p.no, p.state, p.captured]), [[1, "canceled", 0], [2, "succeeded", 4000]]);
      assert.deepEqual(await c.reports(a), []);
    });
  }

  it("the first attempt's late confirmation lands on it, and after it every other attempt is refused as already captured", async () => {
    const { a, op } = await c.confirmed();
    assert.equal(await c.open(a, `slow-${op}`, 1), "opened");
    assert.deepEqual(await c.open(a, `second-${op}`, 2), REFUSED);
    assert.deepEqual(await c.lands(a, 1), [{ no: 1 }]);
    assert.deepEqual(await c.open(a, `second-${op}`, 2), { raised: "booking_already_captured" });
    assert.deepEqual(await a.charge(`second-${op}`, r.service, 0, 2), { raised: "booking_already_captured" });
    assert.deepEqual(await c.rows(a), [{ no: 1, state: "succeeded", captured: 4000 }]);
    assert.deepEqual(await c.reports(a), []);
  });

  it("money that was taken outside while an attempt is open is recorded, not refused: the rule stops unpaid attempts only", async () => {
    const { a, op } = await c.confirmed();
    assert.equal(await c.open(a, `slow-${op}`, 1), "opened");
    // A capture that already happened at the provider, written as an attempt with its money.
    assert.equal(await a.charge(`outside-${op}`, r.service, 0, 2), "charged");
    assert.deepEqual(await c.rows(a), [{ no: 1, state: "processing", captured: 0 }, { no: 2, state: "succeeded", captured: 4000 }]);
    // A further unpaid attempt is still refused, and the first one's late confirmation is the rehearsal's reported duplicate.
    assert.deepEqual(await c.open(a, `third-${op}`, 3), REFUSED);
    assert.deepEqual(await c.lands(a, 1), []);
    assert.deepEqual(await c.reports(a), [{ intent_ref: `pi_slow-${op}`, amount: 4000 }]);
  });

  it("two first attempts arriving at once leave one", async () => {
    const { a, op } = await c.confirmed();
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const one = c.open(a, `one-${op}`, 1, {}, x);
    await w.waitingOnLock(x.pid);
    const two = c.open(a, `two-${op}`, 2, {}, y);
    await w.waitingTogether(x.pid, y.pid);
    await row.release();
    const results = [await one, await two];
    assert.equal(results.filter((v) => v === "opened").length, 1, JSON.stringify(results));
    assert.deepEqual(results.find((v) => v !== "opened"), REFUSED);
    assert.equal((await c.rows(a)).length, 1);
  });

  it("a failed attempt whose intent the provider ended, and a cancelled booking, behave as before", async () => {
    const { a, op } = await c.confirmed();
    assert.equal(await c.open(a, `failed-${op}`, 1, { state: "failed", intentState: "canceled" }), "opened");
    assert.equal(await a.charge(`retry-${op}`, r.service, 0, 2), "charged");
    const other = await c.confirmed();
    assert.equal(await other.a.cancel(), 1);
    assert.deepEqual(await other.a.charge(`late-${other.op}`), { raised: "appointment_payment_review_required" });
  });

  it("rolled back, the gap is as it was and nothing stored changed; applied again, it is closed", async () => {
    const { a, op } = await c.confirmed();
    assert.equal(await c.open(a, `kept-${op}`, 1), "opened");
    const before = await c.rows(a);
    await w.root.all(fixture("bookingCaptureOutcomeRollbackProposal"));
    assert.deepEqual(await c.rows(a), before);
    assert.equal(await w.root.one("SELECT to_regprocedure('public.rab_one_open_attempt()') IS NULL"), true);
    const gap = await c.confirmed();
    assert.equal(await c.open(gap.a, `slow-${gap.op}`, 1), "opened");
    assert.equal(await gap.a.charge(`second-${gap.op}`, r.service, 0, 2), "charged");
    await w.root.all(fixture("bookingCaptureOutcomeProposal"));
    assert.deepEqual(await c.open(a, `second-${op}`, 2), REFUSED);
    // The pair that was opened while it was rolled back is not undone by applying it again: the late one is still reported.
    assert.deepEqual(await c.lands(gap.a, 1), []);
    assert.deepEqual(await c.reports(gap.a), [{ intent_ref: `pi_slow-${gap.op}`, amount: 4000 }]);
  });
});

describe("PROPOSED, alone on the release as it is: no new attempt while an earlier one can still be captured", { skip: !HAVE_DB }, () => {
  let w: World, r: BuddyWorld, c: ReturnType<typeof captureWorld>;
  before(async () => {
    w = await bookingOwnerWorld("capture_outcome_alone");
    await w.root.all(fixture("bookingCaptureOutcomeProposal"));
    r = await buddyWorld(w);
    c = captureWorld(w, r);
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { try { await r?.stopApi(); } finally { await w?.close(); } });
  const REFUSED = { raised: "earlier_payment_outcome_required" };

  it("it installs without the one-capture rehearsal", async () => {
    assert.equal(await w.root.one("SELECT to_regclass('public.rab_duplicate_capture_reports') IS NULL"), true);
    assert.equal(await w.root.one<number>(`SELECT count(*)::int FROM pg_trigger WHERE tgrelid='${PAYMENTS}'::regclass AND tgname='zz_rab_guard_booking_capture'`), 0);
    assert.equal(await w.root.one<number>(`SELECT count(*)::int FROM pg_trigger WHERE tgrelid='${PAYMENTS}'::regclass AND tgname='rab_one_open_attempt'`), 1);
  });

  it("a second attempt is refused while the first is open, and the first's late confirmation is stored on the first", async () => {
    const { a, op } = await c.confirmed();
    assert.equal(await c.open(a, `slow-${op}`, 1), "opened");
    assert.deepEqual(await c.open(a, `second-${op}`, 2), REFUSED);
    assert.deepEqual(await c.lands(a, 1), [{ no: 1 }]);
    // One attempt, and the money the provider took is on it.
    assert.deepEqual(await c.rows(a), [{ no: 1, state: "succeeded", captured: 4000 }]);
  });

  it("a missing provider reference cannot clear an outstanding cancellation", async () => {
    const { a, op } = await c.confirmed();
    assert.equal(await c.open(a, `lost-${op}`, 1, { state: "creating", intent: null, intentState: null }), "opened");
    // No intent reference and no creating state. The outstanding cancellation
    // alone must keep another worker from opening a payment.
    await w.root.all(`UPDATE ${PAYMENTS} SET state='failed',provider_cancel_owed=true
      WHERE booking_id=$1 AND attempt_no=1`, [a.booking]);
    assert.deepEqual(await c.open(a, `next-${op}`, 2), REFUSED);
    assert.deepEqual(await c.rows(a), [{ no: 1, state: "failed", captured: 0 }]);
    await w.root.all(`UPDATE ${PAYMENTS} SET state='canceled',intent_state='canceled',provider_cancel_owed=false
      WHERE booking_id=$1 AND attempt_no=1`, [a.booking]);
    assert.equal(await c.open(a, `next-${op}`, 2), "opened");
    assert.deepEqual((await c.rows(a)).map(p => p.no), [1, 2]);
  });

  it("a second attempt is taken once the provider has ended the first", async () => {
    const { a, op } = await c.confirmed();
    assert.equal(await c.open(a, `first-${op}`, 1), "opened");
    assert.deepEqual(await c.open(a, `second-${op}`, 2), REFUSED);
    await c.ended(a, 1);
    assert.equal(await a.charge(`second-${op}`, r.service, 0, 2), "charged");
    assert.deepEqual((await c.rows(a)).map((p) => [p.no, p.state, p.captured]), [[1, "canceled", 0], [2, "succeeded", 4000]]);
  });

  it("two first attempts arriving at once leave one", async () => {
    const { a, op } = await c.confirmed();
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const one = c.open(a, `one-${op}`, 1, {}, x);
    await w.waitingOnLock(x.pid);
    const two = c.open(a, `two-${op}`, 2, {}, y);
    await w.waitingTogether(x.pid, y.pid);
    await row.release();
    const results = [await one, await two];
    assert.equal(results.filter((v) => v === "opened").length, 1, JSON.stringify(results));
    assert.deepEqual(results.find((v) => v !== "opened"), REFUSED);
    assert.equal((await c.rows(a)).length, 1);
  });

  it("a paid booking takes no further unpaid attempt, also after a full refund", async () => {
    const { a, op } = await c.confirmed();
    assert.equal(await a.charge(`paid-${op}`), "charged");
    const PAID = { raised: "booking_already_captured" };
    assert.deepEqual(await c.open(a, `again-${op}`, 2), PAID);
    // Refunded in full, as the payment store records it. Checkout refuses a new attempt here too.
    await w.root.all(`UPDATE ${PAYMENTS} SET state='refunded',amount_refunded_minor=amount_captured_minor WHERE booking_id=$1`, [a.booking]);
    assert.deepEqual(await c.open(a, `after-refund-${op}`, 2), PAID);
    assert.deepEqual((await c.rows(a)).map((p) => [p.no, p.state, p.captured]), [[1, "refunded", 4000]]);
  });

  it("money that was taken outside is recorded, on a booking with an open attempt and on a paid one: the rule stops unpaid attempts only", async () => {
    const { a, op } = await c.confirmed();
    assert.equal(await c.open(a, `slow-${op}`, 1), "opened");
    assert.equal(await a.charge(`outside-${op}`, r.service, 0, 2), "charged");
    assert.deepEqual(await c.rows(a), [{ no: 1, state: "processing", captured: 0 }, { no: 2, state: "succeeded", captured: 4000 }]);
    assert.deepEqual(await c.open(a, `third-${op}`, 3), REFUSED);
    // Without the one-capture rule a second capture stays as a second row, in plain sight.
    const paid = await c.confirmed();
    assert.equal(await paid.a.charge(`paid-${paid.op}`), "charged");
    assert.equal(await paid.a.charge(`outside-${paid.op}`, r.service, 0, 2), "charged");
    assert.deepEqual((await c.rows(paid.a)).map((p) => [p.no, p.state, p.captured]), [[1, "succeeded", 4000], [2, "succeeded", 4000]]);
    assert.deepEqual(await c.open(paid.a, `third-${paid.op}`, 3), { raised: "booking_already_captured" });
  });

  it("money the provider took on an attempt that exists is always recorded, whatever else the booking holds", async () => {
    // Two open attempts cannot arise under the rule, so the second is written with the rule's trigger off, as a duplicate from before it would be.
    const { a, op } = await c.confirmed();
    assert.equal(await c.open(a, `first-${op}`, 1), "opened");
    await w.root.all(`ALTER TABLE ${PAYMENTS} DISABLE TRIGGER rab_one_open_attempt`);
    try { assert.equal(await c.open(a, `second-${op}`, 2), "opened"); }
    finally { await w.root.all(`ALTER TABLE ${PAYMENTS} ENABLE TRIGGER rab_one_open_attempt`); }
    assert.deepEqual(await c.lands(a, 2), [{ no: 2 }]);
    assert.deepEqual(await c.lands(a, 1), [{ no: 1 }]);
    assert.deepEqual((await c.rows(a)).map((p) => [p.no, p.state, p.captured]), [[1, "succeeded", 4000], [2, "succeeded", 4000]]);
  });
});
