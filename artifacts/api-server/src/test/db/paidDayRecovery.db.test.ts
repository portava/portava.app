/**
 * One day, three products, three payments (paidChangeWorld.ts), and the workers
 * stop in the middle of it.
 *
 *   Buddy     Ana    USD 4400  = 4000 service + 400 tax; the Buddy keeps 3600
 *   Kayak     Ana    USD 1000  a Trail service at a desk
 *   Ride      Ben    USD  300  his own way home, booked and paid for on its own
 *
 * Amounts are hand-written, in minor units. The desk and the processor are
 * local stand-ins: a receipt here is not a real provider's execution.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, WorkerGone, type World } from "./paidChangeWorld.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
/** The journal's side of the Buddy payment: what the processor holds for it, and whose it is. */
const BUDDY_PAID = { "processor_clearing fake USD": -4400, "user_payable maya USD": 3600, "platform_revenue portava USD": 400, "tax_withheld portava USD": 400 };
const PAID = { attempt_no: 1, state: "succeeded", currency: "USD", captured: 4400, refunded: 0, fee: 800, fee_refunded: 0 };

describe("a day with a Buddy, a Trail service and a personal ride", { skip: !HAVE_DB }, () => {
  let w: World;
  beforeEach(async () => { w = await paidChangeWorld(); });
  afterEach(async () => { await w?.close(); });

  async function planned() {
    const worker = await w.worker();
    const buddy = await w.buddyBooking(worker, "maya", "ana", { service: 4000 });
    const kayak = await (await w.day("Kayak", { currency: "USD", hour: 6, budget: 5000, crew: ["ana", "ben"] }))
      .offer({ shares: { ana: 1000 }, ride: { who: "ben", shares: { ben: 300 } }, booked: true });
    await kayak.share(); await kayak.agree(); kayak.confirm("kayak"); kayak.confirmFree("viewpoint");
    const ride = kayak.confirmRide("ride");
    return { worker, buddy, kayak, ride, decide: (by: Worker, who: "ana" | "ben", action: string, instruction: string) => by.call("decide", kayak.scope(who), { action, instruction }),
      departure: (by: Worker) => by.call("departure", kayak.scope("ana"), kayak.version) };
  }

  /** Every queued event, newest first and twice, to every worker at the same time. */
  async function confirmations(...workers: Worker[]) {
    const events = w.processor.control.webhooks.pending().map((e) => e.providerEventId);
    const deliveries = w.processor.control.webhooks.deliver({ order: events.map((_, n) => events.length - 1 - n), duplicates: 1 });
    const replies = (await Promise.all(workers.map(async (by) => { const out = []; for (const d of deliveries) out.push(await by.call("webhook", d)); return out; }))).flat();
    // Two workers may meet on one event; the one that loses asks for it again, and the processor sends it again.
    for (const r of replies) assert.ok(r.httpStatus === 200 || workers.length > 1 && r.httpStatus === 503, JSON.stringify(r));
    for (const e of events) { const r = await workers[0]!.call("webhook", w.processor.control.webhooks.redeliver(e)); assert.equal(r.httpStatus, 200, JSON.stringify(r)); }
  }
  const money = async () => ({ buddy: await w.buddyBooks(), fares: await w.balances(), processor: w.processor.control.balances() });
  /** One moment of the day, complete enough to check by hand: every approval, booking, time, passenger, charge and journal entry. */
  async function record({ buddy, kayak, ride }: Pick<Awaited<ReturnType<typeof planned>>, "buddy" | "kayak" | "ride">, held?: string, rideHeld?: string) {
    const [appointment] = await w.all("SELECT (booking_date+start_time) AS starts, (booking_date+start_time)+duration_h*interval '1 hour' AS ends FROM public.rent_buddy_bookings WHERE id=$1", [buddy.booking]);
    const own = [...w.desk.bookings.values()].find((b) => b.locator.request === kayak.request && b.locator.line === ride)!;
    return { buddy: { id: buddy.booking, payer: "ana", appointment, ...(await buddy.stored()) }, kayak: await w.choice(kayak, "ana", held),
      ride: { payer: "ben", line: ride, booking: own.booking, receipt: own.receipt, passengers: own.terms.passengers.map(w.person), departs: [own.terms.leg.depart_from, own.terms.leg.depart_until], seconds: own.terms.leg.seconds, fare: own.billing.amount_minor, currency: own.billing.currency, processor: rideHeld ? await w.standing(rideHeld) : null },
      journal: { fares: await w.journal(), buddy: await w.buddyBooks() }, processor: w.processor.control.balances() };
  }
  const OTHERS = "Stated for Trips/Plan and Core, which own these results. Here the appointment, the route and the seats are stand-ins; paidDayNative.db.test.ts asks the real Buddy and Roam owners.";

  for (const crowd of [1, 2]) {
    it(`D1 the Buddy and the ride are paid, the kayak falls through, and the workers die before saying so; ${crowd === 1 ? "one worker finishes" : "two workers finish at once"}`, async () => {
      const { worker, buddy, kayak, ride, decide, departure } = await planned();
      assert.equal((await buddy.checkout(worker, 4400)).httpStatus, 201);
      const held = await w.hold(worker, kayak, "ana"), rideHeld = await w.hold(worker, kayak, "ben", ride);
      const start = await record({ buddy, kayak, ride }, held, rideHeld);

      w.loseReply("confirmPaymentIntent", "after");
      await assert.rejects(buddy.confirm(worker), WorkerGone);
      const second = await w.worker();
      w.loseReply("capturePaymentIntent", "after");
      await assert.rejects(decide(second, "ben", "capture", rideHeld), WorkerGone);
      assert.deepEqual(await money(), { buddy: {}, fares: {}, processor: { platform: { USD: 800 + 300 }, recipients: { [buddy.recipient]: { USD: 3600 } }, paidOut: {}, providerFees: {} } },
        "both are taken; nothing here says so yet");
      const before = await buddy.stored();
      assert.deepEqual([before.booking.payment_status, before.payments[0].state, before.payments[0].captured], ["pending", "awaiting_payment", 0]);

      // The kayak's desk lets the booking go, and the worker that releases the hold dies as well.
      kayak.cancel("kayak-fell-through");
      const third = await w.worker();
      w.loseReply("cancelPaymentIntent", "after");
      await assert.rejects(decide(third, "ana", "request_void", held), WorkerGone);

      const workers = await Promise.all(Array.from({ length: crowd }, () => w.worker()));
      const finish = () => Promise.all(workers.flatMap((by) => [buddy.confirm(by), decide(by, "ben", "capture", rideHeld), decide(by, "ana", "request_void", held)]));
      await finish();
      await confirmations(...workers);
      const expected = { buddy: BUDDY_PAID, fares: { "ben USD": 300 }, processor: { platform: { USD: 1100 }, recipients: { [buddy.recipient]: { USD: 3600 } }, paidOut: {}, providerFees: {} } };
      assert.deepEqual(await money(), expected);
      assert.deepEqual(await buddy.stored(), { booking: { status: "confirmed", payment_status: "captured" }, payments: [PAID] });
      assert.deepEqual([await w.standing(held), await w.standing(rideHeld)], [{ state: "canceled", capturable: 0, captured: 0, refunded: 0 }, { state: "succeeded", capturable: 0, captured: 300, refunded: 0 }]);
      const closed = await departure(workers[0]!);
      assert.equal(closed.departure_ready, false, "the kayak is neither booked nor paid for");

      await finish(); await confirmations(...workers);
      assert.deepEqual(await money(), expected, "a second recovery adds nothing");
      for (const by of workers) assert.deepEqual((await by.call("bridge")).unmodelled, []);
      w.evidence(`D1-${crowd}-worker${crowd > 1 ? "s" : ""}`, { before: start, after: await record({ buddy, kayak, ride }, held, rideHeld), departure: closed, expectedFromOthers: { note: OTHERS, seats: { kayak: "released", ride: "kept for Ben", buddy: "appointment kept" }, calendar: "the Buddy appointment and Ben's ride stay; the kayak does not", departure: "closed" } });
    });
  }

  it("D2 permission is taken back before anything is sent: only the Buddy that was already paid stays paid, however late the old workers are", async () => {
    const { worker, buddy, kayak, ride, decide, departure } = await planned();
    await buddy.checkout(worker, 4400); await buddy.confirm(worker); await w.deliver(worker);
    const kept = await money(), start = await record({ buddy, kayak, ride });
    assert.deepEqual(kept.buddy, BUDDY_PAID);

    // Ben opens a checkout for another Buddy, the confirmation leaves the worker, and he cancels before it arrives.
    const other = await w.buddyBooking(worker, "noa", "ben", { service: 2000 });
    assert.equal((await other.checkout(worker, 2200)).httpStatus, 201);
    const confirming = w.stall("confirmPaymentIntent"), slowConfirm = other.confirm(worker);
    await confirming.arrived;
    const fresh = await w.worker();
    const canceled = await other.refund(fresh, { trigger: "cancelled_before_service" });
    assert.deepEqual([canceled.httpStatus, canceled.body.canceled, canceled.body.refunded], [200, true, false], JSON.stringify(canceled));
    confirming.release();
    assert.ok((await slowConfirm).httpStatus >= 400);

    // Ana withdraws the kayak before its hold is asked for, Ben withdraws the ride before its capture is claimed.
    const [offer] = (await worker.call("review", kayak.scope("ana"))).offers.filter((o: { line: number }) => o.line === kayak.locator.line);
    const { instruction } = await worker.call("decide", kayak.scope("ana"), { action: "authorize", line: offer.line, token: offer.token });
    const rideHeld = await w.hold(worker, kayak, "ben", ride);
    const reading = w.stall("getPaymentIntent"), slowCapture = decide(worker, "ben", "capture", rideHeld);
    await reading.arrived;
    assert.deepEqual(await decide(fresh, "ana", "withdraw", instruction), { withdrawn: true });
    assert.deepEqual(await decide(fresh, "ben", "withdraw", rideHeld), { withdrawn: true, state: "canceled", hold: "released" });
    reading.release();
    assert.equal(await slowCapture, null);
    for (const by of [worker, fresh]) { assert.equal(await decide(by, "ana", "place_hold", instruction), null); assert.equal(await decide(by, "ben", "capture", rideHeld), null); }

    await confirmations(worker, fresh);
    assert.deepEqual(await money(), { ...kept, processor: { ...kept.processor, recipients: { ...kept.processor.recipients, ...(w.processor.control.balances().recipients[other.recipient] ? { [other.recipient]: {} } : {}) } } });
    assert.equal(w.operations.filter((o) => o.method === "capturePaymentIntent").length, 0);
    const stored = await other.stored();
    assert.deepEqual([stored.payments.map((p) => [p.state, p.captured])], [[["canceled", 0]]]);
    assert.deepEqual(await w.standing(rideHeld), { state: "canceled", capturable: 0, captured: 0, refunded: 0 }, "the withdrawal let the hold go; the desk was not asked");
    const closed = await departure(fresh);
    assert.equal(closed.departure_ready, false);
    w.evidence("D2", { before: start, after: await record({ buddy, kayak, ride }, undefined, rideHeld), canceled: { id: other.booking, ...stored }, departure: closed,
      expectedFromOthers: { note: OTHERS, seats: { kayak: "released", ride: "released", otherBuddy: "never confirmed", buddy: "appointment kept" }, calendar: "only the paid Buddy appointment stays", departure: "closed" } });
  });
});
