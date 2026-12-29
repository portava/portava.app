/**
 * A stop with a Buddy and a Roam outing is given up and replaced once, and the API, PostgREST and PostgreSQL are
 * really stopped and started on the way (roamRestartWorld.ts). Both orders of giving it up are run: Roam first, and
 * Buddy first with every reply that can be lost, lost. The payment processor outlives them all.
 *
 * Every snapshot reads one moment: the first pair's two receipts, the seats of every outing, the admissions, the
 * payments, and the calendars of the three participants, an outsider and a stranger's unrelated booking.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { CHARGE, roamRestartWorld, type Outing, type RestartWorld } from "./roamRestartWorld.ts";

type Json = Record<string, any>;
type Pair = Awaited<ReturnType<RestartWorld["register"]>>;
type Version = RestartWorld["original"];
/** Whose place is held at this moment: the first outing's, nobody's, or the replacement's. */
type Active = "first" | "none" | "last";

/** The day up to the same point in both orders: the first pair admitted and paid, a replacement registered and waiting. */
async function openDay(r: RestartWorld) {
  await r.onboard("buddy");
  const appointment = await r.appointment("buddy"), first = await r.register(await r.outing(), appointment, r.original, null);
  await r.round();
  assert.equal((await r.admit(first.outing, "organizer", 3)).outcome, "approved");
  await r.round();
  await r.pay(appointment);
  assert.ok((await r.deliver()).every((d) => d.status === 200));
  await r.round();

  const receipts = (p: Pair) => r.one<[Json, Json] | undefined>(`SELECT jsonb_build_array(a.receipt,j.receipt) FROM public.trail_mixed_recoveries m JOIN public.rab_owner_operations a ON a.id=m.rab
    JOIN public.roam_core_jobs j ON j.operation=m.roam WHERE m.id=$1`, [p.id]);
  const original = await receipts(first);
  assert.ok(original?.every(Boolean), "both owners answered for the first pair");

  const version = await r.reviseDay();
  await r.onboard("secondBuddy");
  const draft = await r.register(await r.outing(), await r.appointment("secondBuddy"), version, first);
  await r.round();

  const seats = (o: Outing) => r.one<number>("SELECT public.roam_seats_used($1,now())::int", [o.id]);
  const parties = (o: Outing) => r.one<number>("SELECT count(*)::int FROM public.roam_parties WHERE outing_id=$1", [o.id]);
  const jobs = (o: Outing) => r.one<number>("SELECT count(*)::int FROM public.roam_core_jobs WHERE link=$1 AND receipt IS NOT NULL", [o.link]);
  /** Those the processor has. One that was refused before it was sent is a row too, and no refund. */
  const refunds = () => r.all<{ id: string; minor: number }>("SELECT id,amount_minor::int minor FROM public.rent_buddy_payment_refunds WHERE refund_ref IS NOT NULL");
  const snapshots: Array<{ step: string; people: number }> = [];
  let last: Pair | null = null;
  async function snapshot(step: string, active: Active) {
    const known = [first.outing, draft.outing, ...(last ? [last.outing] : [])];
    const admissions = (action: string, outcome: string, of: Outing[]) => r.one<number>("SELECT count(*)::int FROM public.roam_admission_receipts WHERE outing_id=ANY($1::uuid[]) AND command->>'action'=$2 AND outcome->>'outcome'=$3", [of.map((o) => o.id), action, outcome]);
    const got = { receipts: await receipts(first), jobs: await jobs(first.outing), replacement: last ? await receipts(last) : undefined,
      seats: { first: await seats(first.outing), draft: await seats(draft.outing), last: last ? await seats(last.outing) : 0, unrelated: await seats(r.control) },
      draftParties: await parties(draft.outing), lastParties: last ? await parties(last.outing) : 0, lastJobs: last ? await jobs(last.outing) : 0,
      approvals: await admissions("approve", "approved", known), withdrawals: await admissions("withdraw", "withdrawn", [first.outing]),
      anchors: await r.one<number>("SELECT count(*)::int FROM public.trip_commitments WHERE trip_id=$1 AND source_ref LIKE 'anchor-%'", [r.trip]),
      charges: await r.one<number>("SELECT count(*)::int FROM public.rent_buddy_booking_payments WHERE amount_captured_minor>0"), refunds: (await refunds()).length, returned: await r.one<number>("SELECT coalesce(sum(amount_refunded_minor),0)::int FROM public.rent_buddy_booking_payments"),
      calendars: { organizer: await r.calendar("organizer"), guest: await r.calendar("guest"), friend: await r.calendar("friend"), stranger: await r.calendar("stranger"), control: await r.calendar("control") } };
    const held = active === "first" ? [first.outing.link] : active === "last" ? [last!.outing.link] : [];
    assert.deepEqual(got.receipts, original, `${step}: the first pair's receipts`);
    assert.deepEqual(got.seats, { first: active === "first" ? 3 : 0, draft: 0, last: active === "last" ? 3 : 0, unrelated: 1 }, `${step}: seats`);
    assert.deepEqual(got.calendars, { organizer: held, guest: held, friend: held, stranger: [], control: [r.control.link] }, `${step}: calendars`);
    assert.deepEqual({ jobs: got.jobs, draft: got.draftParties, approvals: got.approvals, withdrawals: got.withdrawals, anchors: got.anchors },
      { jobs: 1, draft: 0, approvals: active === "last" ? 2 : 1, withdrawals: active === "first" ? 0 : 1, anchors: 2 }, step);
    if (active === "last") {
      assert.deepEqual([got.lastParties, got.lastJobs], [1, 1], step);
      assert.ok(got.replacement?.every(Boolean), `${step}: both owners answered for the replacement`);
      assert.notDeepEqual(got.replacement, original);
    }
    snapshots.push({ step, people: Object.keys(got.calendars).length });
    return got;
  }

  const withdrawal = randomUUID(), refundKey = `refund-${first.id}`;
  const withdraw = () => r.act("organizer", first.outing.id, { action: "withdraw", requestId: first.outing.link }, withdrawal);
  const refund = (p: "organizer" | "buddy", trigger: string) => r.call(p, "POST", `/rent-a-buddy/bookings/${appointment.booking}/payment/refund`, { trigger }, { "Idempotency-Key": refundKey });
  const operation = (p: Pair) => r.one<string>("SELECT state FROM public.rab_owner_operations WHERE id=$1", [p.appointment.operation]);
  const pairStatus = (p: Pair) => r.one<string | undefined>("SELECT status FROM public.trail_mixed_recoveries WHERE id=$1", [p.id]);
  const bookingPayment = (p: Pair) => r.one<string>("SELECT payment_status FROM public.rent_buddy_bookings WHERE id=$1", [p.appointment.booking]);

  /** The unanswered replacement is put away whole: nothing asked, nothing charged, and not to be executed again. */
  async function draftIsRetired() {
    assert.equal(await operation(draft), "no_effect");
    assert.equal(await pairStatus(draft), undefined);
    assert.deepEqual(await r.all("SELECT t.id,j.state,l.retired_by_request FROM public.trail_retired_replacements t JOIN public.roam_core_jobs j ON j.operation=t.roam JOIN public.roam_trip_links l ON l.id=j.link"),
      [{ id: draft.id, state: "fenced", retired_by_request: first.outing.link }]);
    assert.equal(await r.one("SELECT count(*)::int FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [draft.appointment.booking]), 0);
    assert.equal((await r.one<Json>("SELECT public.rab_owner_action($1,$2,$3,'execute','{}')", [r.who.coordinator, draft.appointment.booking, draft.appointment.operation])).state, "no_effect");
  }
  async function registerLast() {
    last = await r.register(await r.outing(), await r.appointment("buddy"), version, first);
    await r.round();
    assert.deepEqual([await operation(last), await pairStatus(last)], ["held", "awaiting_reapproval"]);
    await snapshot("before consent", "none");
    await (version as Version).approve();
    return last;
  }
  async function admitLast() {
    assert.equal(await operation(last!), "confirmed");
    await snapshot("awaiting the host", "none");
    assert.equal((await r.admit(last!.outing, "organizer", 3)).outcome, "approved");
    await r.round();
    assert.equal(await pairStatus(last!), "completed");
    return snapshot("admitted", "last");
  }
  /** All three servers restarted. The processor is this process, and what it knows of the two Buddies is unchanged. */
  async function restart() {
    const accounts = () => r.all<{ ref: string }>("SELECT recipient_ref ref FROM public.rent_buddy_payment_recipients ORDER BY 1");
    const known = await accounts(), reviewed = await Promise.all(known.map((k) => r.processor.validateRecipient(k.ref)));
    assert.equal(known.length, 2);
    assert.ok(reviewed.every((a) => a.status === "ok"));
    const { was, now } = await r.restart();
    assert.deepEqual(await accounts(), known);
    assert.deepEqual(await Promise.all(known.map((k) => r.processor.validateRecipient(k.ref))), reviewed);
    return { was: was.api, now: now.api, cut: r.asked.length };
  }
  const asks = (method: string, from = 0) => r.asked.slice(from).filter((a) => a.method === method).length;
  /** Two accounts, two charges and one refund in all, whatever was sent again, and all of it at the one processor. */
  async function processorAgrees() {
    assert.deepEqual(["createRecipient", "createPaymentIntent", "confirmPaymentIntent", "refundPayment"].map((m) => asks(m)), [2, 2, 2, 1]);
    assert.equal(r.asked.filter((a) => a.status === "error").length, 0);
    assert.equal(await r.ownProcessor(), 0);
  }

  await snapshot("original", "first");
  return { first, draft, appointment, version, snapshot, snapshots, withdraw, refund, refunds, operation, pairStatus, bookingPayment, draftIsRetired, registerLast, admitLast, restart, asks, processorAgrees };
}

describe("Roam and Buddy: one replacement across restarts of the API, PostgREST and PostgreSQL", { skip: !HAVE_DB }, () => {
  describe("the Roam place is given up first", () => {
    let r: RestartWorld;
    before(async () => { r = await roamRestartWorld("roam_restart_a"); });
    after(async () => { await r?.close(); });

    it("after the restart the retired draft stays retired, the refund is not paid twice, and the replacement is admitted and paid once", async () => {
      const day = await openDay(r);
      assert.deepEqual(await day.withdraw(), await day.withdraw());
      await day.snapshot("Roam released", "none");
      await r.round();
      assert.deepEqual([await day.operation(day.draft), await day.pairStatus(day.draft)], ["held", "awaiting_original_release"]);

      const cancel = () => r.call("organizer", "POST", `/rent-a-buddy/bookings/${day.appointment.booking}/cancel`, { cancellation_reason: "plans changed" });
      assert.equal((await cancel()).status, 200);
      await cancel();
      const refunded = await day.refund("organizer", "cancelled_before_service");
      assert.ok(refunded.status < 300, JSON.stringify(refunded.data));
      assert.ok((await r.deliver()).every((d) => d.status === 200));
      await r.round();
      await day.draftIsRetired();
      const retired = await day.snapshot("retired", "none");
      const { was, now, cut } = await day.restart();
      assert.deepEqual(await day.snapshot("restarted", "none"), retired);
      await day.draftIsRetired();

      await cancel();
      const again = await day.refund("organizer", "cancelled_before_service");
      assert.deepEqual([again.status, again.data.replayed, again.data.refundId], [200, true, refunded.data.refundId]);
      await day.withdraw();
      assert.deepEqual(await r.deliver(), []);
      await r.round();
      assert.equal((await day.snapshot("refund sent again", "none")).refunds, 1);

      const last = await day.registerLast();
      await r.round();
      const admitted = await day.admitLast();
      assert.equal(admitted.charges, 1);
      await r.pay(last.appointment);
      assert.ok((await r.deliver()).every((d) => d.status === 200));
      await r.round();
      const settled = await day.snapshot("settled", "last");
      assert.equal(await day.bookingPayment(last), "captured");
      assert.deepEqual([settled.charges, settled.refunds, settled.returned, settled.replacement], [2, 1, CHARGE, admitted.replacement]);
      await day.draftIsRetired();

      await day.processorAgrees();
      assert.ok(r.asked.slice(0, cut).every((a) => a.api === was) && r.asked.slice(cut).every((a) => a.api === now));
      assert.deepEqual([day.asks("createRecipient", cut), day.asks("createPaymentIntent", cut), day.asks("refundPayment", cut)], [0, 1, 0]);
      assert.deepEqual([day.snapshots.length, day.snapshots.reduce((n, s) => n + s.people, 0)], [9, 45]);
    });
  });

  describe("the Buddy is given up first, and replies are lost", () => {
    let r: RestartWorld;
    before(async () => { r = await roamRestartWorld("roam_restart_b"); });
    after(async () => { await r?.close(); });

    it("a lost refund message, a lost owner reply and a lost payment reply each settle once, the last one after the restart", async () => {
      const day = await openDay(r);
      const terms = await day.appointment.terms();
      const command = { action: "release", actionKey: randomUUID(), buddyId: r.who.buddy, quoteVersion: terms.q, generation: terms.g };
      const release = () => r.post("buddy", `/rent-a-buddy/bookings/${day.appointment.booking}/appointment-actions`, command);
      await release();
      // A Buddy's cancellation is refunded without a request. The Buddy asking as well is told so, and moves nothing.
      for (let n = 0; (await day.refunds()).length === 0; n++) { assert.ok(n < 600, "the release was never refunded"); await new Promise((done) => setTimeout(done, 50)); }
      const refunded = await day.refunds(), asked = await day.refund("buddy", "provider_cancelled");
      assert.deepEqual([refunded.length, refunded[0]!.minor, asked.status], [1, CHARGE, 409], JSON.stringify(asked.data));
      const sent = await r.deliver({}, true);
      assert.ok(sent.length > 0, "the refund message was sent and did not arrive");
      await day.snapshot("Buddy released", "first");
      await r.round();
      assert.deepEqual([await day.operation(day.draft), await day.pairStatus(day.draft)], ["held", "awaiting_original_release"]);

      assert.deepEqual(await day.withdraw(), await day.withdraw());
      await r.round();
      await day.draftIsRetired();
      for (const { id } of sent) assert.equal((await r.deliverOne(r.processor.control.webhooks.redeliver(id))).status, 200);
      await day.snapshot("retired", "none");
      await release();
      const again = await day.refund("buddy", "provider_cancelled");
      assert.deepEqual([again.status, again.data.error, await day.refunds()], [409, "nothing_to_refund", refunded]);
      await day.withdraw();
      assert.deepEqual(await r.deliver(), []);
      await r.round();
      assert.equal((await day.snapshot("refund sent again", "none")).refunds, 1);

      const last = await day.registerLast();
      assert.equal((await r.round("roam execute")).mixed, "killed");
      const unread = await day.snapshot("the request is made, its reply lost", "none");
      assert.deepEqual([unread.lastParties, unread.lastJobs], [1, 0]);
      await r.round();
      const admitted = await day.admitLast();

      const money = async () => (await r.all(`SELECT p.state,p.amount_minor::int amount,p.currency,p.amount_captured_minor::int captured,p.amount_refunded_minor::int refunded,b.payment_status booking,
        (public.trail_departure_facts($2,$3,$4,$5)->>'funded')::boolean IS TRUE funded FROM public.rent_buddy_booking_payments p JOIN public.rent_buddy_bookings b ON b.id=p.booking_id WHERE b.id=$1`,
      [last.appointment.booking, r.who.organizer, r.trip, r.request, day.version.id])) as Json[];
      const lost = r.loseReply("confirmPaymentIntent");
      await assert.rejects(r.pay(last.appointment), TypeError);
      assert.deepEqual(await lost(), { api: (await r.processes()).api, status: "ok", state: "succeeded", captured: CHARGE });
      const open = await money();
      assert.deepEqual(open.map(({ booking: _, ...p }) => p), [{ state: "awaiting_payment", amount: CHARGE, currency: "USD", captured: 0, refunded: 0, funded: false }]);
      assert.notEqual(open[0]!.booking, "captured");

      const { cut } = await day.restart();
      assert.deepEqual(await day.snapshot("restarted after the payment", "last"), admitted);
      assert.deepEqual(await money(), open);
      const events = r.processor.control.webhooks.pending();
      assert.deepEqual(events.map((e) => e.providerEventType), ["payment_intent.created", "payment_intent.succeeded"]);
      assert.deepEqual(await r.deliver({ order: [1, 1, 0] }), [
        { id: events[1]!.providerEventId, status: 200, outcome: "applied" }, { id: events[1]!.providerEventId, status: 200, outcome: "duplicate" }, { id: events[0]!.providerEventId, status: 200, outcome: "stale" }]);
      assert.deepEqual((await money()).map((p) => [p.state, p.captured, p.refunded, p.booking]), [["succeeded", CHARGE, 0, "captured"]]);
      await r.round();
      const settled = await day.snapshot("settled", "last");
      assert.deepEqual([settled.charges, settled.refunds, settled.returned, settled.replacement], [2, 1, CHARGE, admitted.replacement]);

      await day.processorAgrees();
      // After the restart nobody asked for the money again: the processor's own three messages settled it.
      assert.deepEqual(r.asked.slice(cut).map((a) => a.method), ["verifyAndParseWebhook", "verifyAndParseWebhook", "verifyAndParseWebhook"]);
      assert.deepEqual([day.snapshots.length, day.snapshots.reduce((n, s) => n + s.people, 0)], [10, 50]);
    });
  });
});
