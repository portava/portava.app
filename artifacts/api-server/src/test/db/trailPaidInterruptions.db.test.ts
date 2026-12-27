/**
 * A worker stops part way through paying for a changed booking. Whatever it had
 * reached, a fresh worker finishes the same operation, and only once.
 *
 * In every case Ana has already paid USD 1000 for the original, and Ben has
 * approved USD 1200 for its replacement.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, WorkerGone, type World } from "./paidChangeWorld.ts";

type Booking = Awaited<ReturnType<Awaited<ReturnType<World["day"]>>["offer"]>>;
type Worker = Awaited<ReturnType<World["worker"]>>;

describe("an interrupted payment for a replacement", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker, original: string, replacement: Booking, instruction: string, kept: unknown;
  const ben = () => replacement.scope("ben");
  const act = (action: string, by = worker) => by.call("decide", ben(), { action, instruction });
  const row = async (by = worker) => (await by.call("history", w.id.ben, w.trip)).find((r: { id: string }) => r.id === instruction);
  const charges = (method: string) => w.operations.filter((o) => o.method === method && o.key.endsWith(instruction));

  beforeEach(async () => {
    w = await paidChangeWorld(); worker = await w.worker();
    const museum = await w.day("Museum", { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"] });
    const first = await museum.offer({ shares: { ana: 1000 } });
    await first.share(); await first.agree(); first.confirm("original");
    original = await w.buy(worker, first, "ana");
    kept = await w.receipts(original);
    replacement = await museum.offer({ shares: { ben: 1200 }, occurrence: "museum-second" }); // another occurrence: the same activity is not charged twice on a trip
    await replacement.share({ ben: 1200 }); await replacement.agree(); replacement.confirm("replacement");
    const [offer] = (await worker.call("review", ben())).offers;
    ({ instruction } = await worker.call("decide", ben(), { action: "authorize", line: offer.line, token: offer.token }));
  });
  afterEach(async () => { try { if (w && original) assert.deepEqual(await w.receipts(original), kept, "the original is untouched, row for row"); } finally { await w?.close(); } });

  for (const [method, action] of [["createPaymentIntent", "place_hold"], ["confirmPaymentIntent", "place_hold"], ["capturePaymentIntent", "capture"]] as const) {
    for (const when of ["before", "after"] as const) {
      it(`I1 the worker dies ${when === "before" ? "before" : "after"} ${method} ${when === "before" ? "is sent" : "takes effect"}: one intent, one capture, one journal entry`, async () => {
        if (action === "capture") assert.deepEqual(await act("place_hold"), { state: "held" });
        w.loseReply(method, when);
        await assert.rejects(act(action), WorkerGone);
        worker = await w.worker();
        // Until somebody asks again, Ben is told only what the processor confirms.
        const seen = await row(), truth = await w.standing(instruction);
        assert.equal(seen.state === "captured", truth?.captured === 1200, seen.state);
        assert.equal(seen.state === "held", truth?.state === "requires_capture", seen.state);
        assert.deepEqual(await act("place_hold"), { state: truth?.captured ? "captured" : "held" });
        for (let again = 0; again < 2; again++) assert.deepEqual(await act("capture"), { state: "captured" });
        for (const r of await w.deliver(worker, { duplicates: 1 })) assert.equal(r["httpStatus"], 200);
        assert.equal(new Set(charges("createPaymentIntent").map((o) => o.intent)).size, 1);
        assert.deepEqual(await w.processed(), { "ana USD": { captured: 1000, refunded: 0, captures: 1 }, "ben USD": { captured: 1200, refunded: 0, captures: 1 } });
        assert.deepEqual(await w.balances(), { "ana USD": 1000, "ben USD": 1200 });
        assert.equal((await w.receipts(instruction)).journal.length, 1);
      });
    }
  }

  it("I2 a capture the journal never heard of is booked once, wherever the worker stops", async () => {
    await act("place_hold"); await act("capture");
    const deliveries = w.processor.control.webhooks.deliver();
    let stopped = 0;
    for (const d of deliveries) {
      w.loseReply("readFareMovements", "before");
      await worker.call("webhook", d).catch(async (e) => { if (!(e instanceof WorkerGone)) throw e; stopped++; worker = await w.worker(); });
    }
    w.loseReply("none", "before");
    assert.ok(stopped > 0, "it stopped between the processor and the journal");
    assert.deepEqual(await w.balances(), { "ana USD": 1000 });
    // Redelivered. This time every event is booked, and the worker dies before it can say so.
    for (const d of deliveries) { await worker.lose("webhook", d); worker = await w.worker(); }
    assert.deepEqual(await w.balances(), { "ana USD": 1000, "ben USD": 1200 });
    const books = await w.books();
    for (let again = 0; again < 2; again++) for (const d of deliveries) assert.equal((await worker.call("webhook", d))["httpStatus"], 200);
    assert.deepEqual(await w.books(), books, "a second recovery adds nothing");
  });

  for (const when of ["before", "after"] as const) {
    it(`I3 a void is pending until the processor confirms it; the worker dies ${when} it`, async () => {
      await act("place_hold");
      assert.equal(await act("request_void"), null, "the desk has not released the booking");
      replacement.cancel("released");
      w.loseReply("cancelPaymentIntent", when);
      await assert.rejects(act("request_void"), WorkerGone);
      worker = await w.worker();
      const seen = await row();
      assert.deepEqual([seen.state, seen.processorExposure, seen.can_capture], when === "before" ? ["held", 1200, false] : ["canceled", 0, false], "asked for, and confirmed, are different things");
      assert.equal(await act("capture"), null, "a void that was asked for is never captured");
      for (let again = 0; again < 2; again++) assert.deepEqual(await act("request_void"), { state: "canceled" });
      await w.deliver(worker, { duplicates: 1 });
      assert.deepEqual(await w.standing(instruction), { state: "canceled", capturable: 0, captured: 0, refunded: 0 });
      assert.deepEqual(await w.balances(), { "ana USD": 1000 });
      assert.equal(charges("capturePaymentIntent").length, 0);
    });
  }

  for (const when of ["before", "after"] as const) {
    it(`I4 a refund is pending until it is booked; the worker dies ${when} it`, async () => {
      await act("place_hold"); await act("capture"); await w.deliver(worker);
      replacement.credit("credit", "ben", 300);
      const refund = (await row()).refund_offer, ask = () => worker.call("decide", ben(), { action: "request_refund", instruction, token: refund.token });
      w.loseReply("refundPayment", when);
      await assert.rejects(ask(), WorkerGone);
      worker = await w.worker();
      const seen = await row();
      assert.deepEqual([seen.refund_pending_minor, seen.refund_credited_minor], [300, 0]);
      assert.deepEqual(await w.balances(), { "ana USD": 1000, "ben USD": 1200 });
      await ask(); await w.deliver(worker, { duplicates: 1 }); await ask();
      const done = await row();
      assert.deepEqual([done.state, done.refund_pending_minor, done.refund_credited_minor], ["partially_refunded", 0, 300]);
      assert.deepEqual(await w.processed(), { "ana USD": { captured: 1000, refunded: 0, captures: 1 }, "ben USD": { captured: 1200, refunded: 300, captures: 1 } });
      assert.deepEqual(await w.balances(), { "ana USD": 1000, "ben USD": 900 });
    });
  }

  for (const order of ["the older worker's request lands last", "the older worker's request lands first"] as const) {
    it(`I5 two workers capture the same hold and ${order}`, async () => {
      await act("place_hold");
      // PAID_CHANGE_OLDER_WORKER may name this worker script in a checkout of an earlier revision.
      const older = await w.worker(process.env["PAID_CHANGE_OLDER_WORKER"]), newer = worker, late = w.stall("capturePaymentIntent");
      const slow = act("capture", older);
      await late.arrived;
      const quick = act("capture", newer);
      if (order.endsWith("last")) { assert.deepEqual(await quick, { state: "captured" }); late.release(); } else { late.release(); await slow; }
      assert.deepEqual([await slow, await quick], [{ state: "captured" }, { state: "captured" }]);
      for (const by of [older, newer]) await w.deliver(by, { duplicates: 1 });
      assert.deepEqual(new Set(charges("capturePaymentIntent").map((o) => o.key)), new Set([`trail-fare-capture:${instruction}`]));
      assert.deepEqual(await w.processed(), { "ana USD": { captured: 1000, refunded: 0, captures: 1 }, "ben USD": { captured: 1200, refunded: 0, captures: 1 } });
      assert.deepEqual(await w.balances(), { "ana USD": 1000, "ben USD": 1200 });
    });
  }

  it("I6 a capture already on its way cannot land on a payment the desk released", async () => {
    await act("place_hold");
    const other = await w.worker(), late = w.stall("capturePaymentIntent"), slow = act("capture");
    await late.arrived;
    replacement.cancel("released");
    assert.deepEqual(await act("request_void", other), { state: "canceled" });
    late.release();
    assert.deepEqual(await slow, { state: "canceled" });
    assert.deepEqual(await w.standing(instruction), { state: "canceled", capturable: 0, captured: 0, refunded: 0 });
    await w.deliver(other);
    assert.deepEqual(await w.balances(), { "ana USD": 1000 });
  });

  it("I7 a withdrawal before the capture is claimed stops it, however late the worker is", async () => {
    await act("place_hold");
    const other = await w.worker(), late = w.stall("getPaymentIntent"), slow = act("capture");
    await late.arrived;
    assert.deepEqual(await act("withdraw", other), { withdrawn: true, state: "canceled", hold: "released" });
    late.release();
    assert.equal(await slow, null);
    assert.equal(charges("capturePaymentIntent").length, 0);
  });

  it("I8 one service is paid for and the other falls through: the paid one keeps its reservation and receipt, and the day stays closed", async () => {
    const day = async (title: string, hour: number) => {
      const both = await (await w.day(title, { currency: "USD", hour, budget: 5000, crew: ["ana", "ben"] })).offer({ shares: { ana: 1000 }, ride: { who: "ben", shares: { ben: 300 } }, booked: true });
      await both.share(); await both.agree(); both.confirm(title); both.confirmFree(`${title}-free`);
      return { both, ride: both.confirmRide(`${title}-ride`), departure: () => worker.call("departure", both.scope("ana"), both.version) };
    };
    // The same day with both paid for is ready, so the refusals below are about the missing ride.
    const whole = await day("Whole", 6);
    await w.buy(worker, whole.both, "ana");
    assert.deepEqual(await whole.departure(), { departure_ready: false, commitment: "confirmed", funding: "unverified" });
    await w.buy(worker, whole.both, "ben", whole.ride);
    assert.deepEqual(await whole.departure(), { departure_ready: true, commitment: "confirmed", funding: "confirmed" });

    const { both, ride, departure } = await day("Kayak", 11);
    const paid = await w.buy(worker, both, "ana"), held = await w.hold(worker, both, "ben", ride), before = await w.receipts(paid);
    assert.equal((await departure()).departure_ready, false, "a hold is not a payment");
    both.cancelRide("ride-fell-through");
    const release = () => worker.call("decide", both.scope("ben"), { action: "request_void", instruction: held });
    w.loseReply("cancelPaymentIntent", "before");
    await assert.rejects(release(), WorkerGone);
    worker = await w.worker();
    assert.equal((await w.standing(held))?.state, "requires_capture", "asked for, not yet released");
    for (let again = 0; again < 2; again++) assert.deepEqual(await release(), { state: "canceled" });
    await w.deliver(worker, { duplicates: 1 });
    assert.deepEqual(await w.receipts(paid), before);
    assert.deepEqual(await w.standing(paid), { state: "succeeded", capturable: 0, captured: 1000, refunded: 0 });
    assert.equal(await worker.call("decide", both.scope("ben"), { action: "capture", instruction: held }), null);
    const closed = await departure();
    assert.equal(closed.departure_ready, false); assert.notEqual(closed.funding, "confirmed");
    assert.deepEqual(await w.balances(), { "ana USD": 3000, "ben USD": 300 });
    // For Trips: the seat that is paid for, the one that is not, and the departure that must stay closed.
    w.evidence("I8", { paid: await w.choice(both, "ana", paid), released: await w.standing(held), departure: closed, ...await w.books() });
  });

  // Owner, 27 Dec 2026: a traveler whose payment is lost in a bank dispute may still go. What was lost stays owed.
  for (const [way, minor] of [["a part", 400], ["the whole", 1000]] as const) it(`I9 a bank dispute stops no departure: not open, not won, and not when ${way} of the payment is lost`, async () => {
    const both = await (await w.day("Disputed", { currency: "USD", hour: 6, budget: 5000, crew: ["ana", "ben"] })).offer({ shares: { ana: 1000 }, ride: { who: "ben", shares: { ben: 300 } }, booked: true });
    await both.share(); await both.agree(); both.confirm("disputed"); both.confirmFree("disputed-free");
    const ride = both.confirmRide("disputed-ride"), departure = (who: "ana" | "ben" = "ana") => worker.call("departure", both.scope(who), both.version);
    const paid = await w.buy(worker, both, "ana");
    await w.buy(worker, both, "ben", ride);
    const ready = { departure_ready: true, commitment: "confirmed", funding: "confirmed" };
    assert.deepEqual(await departure(), ready);
    const intent = await w.one<string>("SELECT intent FROM public.trail_fare_intent_links WHERE instruction=$1", [paid]);
    // Every report is kept: the highest rank is what counts.
    const state = (ref: string) => w.one<string>("SELECT state FROM public.trail_fare_disputes WHERE dispute=$1 ORDER BY state_rank DESC, provider_time DESC LIMIT 1", [ref]);
    const dispute = async (outcome: "won" | "lost", amount: number) => {
      const { disputeRef } = w.processor.control.openDispute(intent, "fraudulent", amount);
      await w.deliver(worker);
      assert.equal(await state(disputeRef), "needs_response", "recorded");
      assert.deepEqual(await departure(), ready, "an open dispute does not stop it");
      w.processor.control.resolveDispute(disputeRef, outcome);
      await w.deliver(worker);
      assert.equal(await state(disputeRef), outcome);
    };
    await dispute("won", 1000);
    assert.deepEqual(await departure(), ready);
    const before = await w.balances();
    await dispute("lost", minor);
    assert.deepEqual([await departure(), await departure("ben")], [ready, ready], "for the traveler who lost it and for the other one");
    assert.deepEqual(await w.balances(), { ...before, "ana USD": before["ana USD"]! - minor }, "what was lost stays owed");
    assert.deepEqual((await w.receipts(paid)).journal.map((t) => t.kind), ["capture", "chargeback"]);
    const row = (await worker.call("history", w.id.ana, w.trip)).find((r: { id: string }) => r.id === paid);
    assert.deepEqual([row.state, row.refund_offer], ["captured", null], "and nothing of it is offered back");
    assert.deepEqual(await w.standing(paid), { state: "succeeded", capturable: 0, captured: 1000, refunded: 0 }, "the processor still reports the whole capture");
  });

  // Every other way to withdraw, and the same cases on the version before 4385: trailWithdrawalFence.db.test.ts.
  it("I7 a withdrawal is never confirmed for a payment that is then captured", async () => {
    await act("place_hold");
    const other = await w.worker(), late = w.stall("capturePaymentIntent"), slow = act("capture");
    await late.arrived;
    const answer = await act("withdraw", other);
    late.release();
    await slow;
    assert.deepEqual({ answer, captured: (await w.standing(instruction))?.captured }, { answer: { error: "capture_started" }, captured: 1200 });
  });
});
