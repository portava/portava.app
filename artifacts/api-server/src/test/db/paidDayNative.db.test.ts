/**
 * D1 of paidDayRecovery.db.test.ts and I8 of trailPaidInterruptions.db.test.ts, with the owners that those two leave out.
 *
 * One trip, one database and two travelers, Ana and Ben. The Buddy appointment is confirmed by Ana's own command
 * to its owner, the seats of an outing are asked for by the production Roam worker and given by its host, and both calendars
 * are read where the app reads them: trip_plan_items for the appointment, roam_compass_outings for an outing. Beside them
 * stand the Trail kayak of a desk and Ben's ride home. All of it is paid through paidChangeWorld.ts.
 *
 *   Buddy     Ana    USD 4400  = 4000 service + 400 tax; the Buddy keeps 3600
 *   Kayak     Ana    USD 1000  a Trail service at a desk
 *   Ride      Ben    USD  300
 *   Outings   Ana and Ben, two places each, free
 *
 * The desk and the processor are local stand-ins, and the outings and the appointment are on days of their own: what one
 * calendar refuses because of the other is not asked here. The departure of the Trail stays with the two suites above.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { buddyWorld, type Appointment } from "./bookingOwnerBuddyWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { bookingOwnerWorld, type Session, type World as Owners } from "./bookingOwnerWorld.ts";
import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, WorkerGone, type World } from "./paidChangeWorld.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
const NOBODY = { booker: 0, guest: 0, outsider: 0, principal: 0 }, BOTH = { ...NOBODY, booker: 1, guest: 1 };

describe("a paid day on the real Buddy and Roam owners", { skip: !HAVE_DB }, () => {
  let w: World, n: Owners, r: RoamWorld, first: Worker, a: Appointment, walk: Stop, dinner: Stop, buddy: string, key: string;
  const pays = () => ({ bookingId: a.booking, actorUserId: w.id.ana });
  const checkout = async () => { const r = await first.call("buddy", "checkout", [{ ...pays(), expectedTotalMinor: 4400 }]); assert.equal(r.httpStatus, 201, JSON.stringify(r)); };
  const pay = (by: Worker) => by.call("buddy", "confirm", [{ ...pays(), paymentMethodRef: "fake_pm_card", returnUrl: null }]);

  beforeEach(async () => {
    w = await paidChangeWorld(); n = await bookingOwnerWorld("paid_day", w.db.database!); r = await roamWorld(n);
    const b = await buddyWorld(n);
    await n.root.all("UPDATE public.profiles SET is_private=false WHERE id=ANY($1::uuid[])", [[w.id.ana, w.id.ben]]);
    // Tomorrow at 10:00 or the day after, and the outings today.
    a = await b.appointment({ traveler: w.id.ana, trip: w.trip, start: Math.ceil(Date.now() / 86_400_000) * 86_400 + 36_000, inApp: true });
    const on = { trip: w.trip, booker: w.id.ana, guest: w.id.ben, principal: await r.person("coordinator") };
    walk = await r.stop({ on: { ...on, from: 60 } });
    dinner = await r.stop({ on: { ...on, from: 240 }, enqueue: false });
    first = await w.worker();
    const account = await first.call("buddy", "onboard", [{ userId: a.providers[0], country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" }]);
    buddy = String(account.body.recipientRef);
    w.processor.control.setRecipientOnboarding(buddy, "verified");
    await w.deliver(first);
    key = randomUUID();
  });
  afterEach(async () => { await n?.close(); await w?.close(); });

  /** Ana confirms what the Buddy accepted, always under the same key, as the app sends it again. */
  const confirm = (s?: Session) => a.quote(s ?? r.service, w.id.ana, "confirm", 0, { key });
  /** Everything the two owners and the payments have on record about this day. */
  async function day() {
    const [booking, one, two] = [await a.durable(), await walk.durable(), await dinner.durable()];
    const seats = (s: typeof one) => ({ seats: s.seats, parties: s.parties.map((p) => p.state), calendars: s.calendars });
    return { appointment: { status: booking.status, payment: booking.payment, confirmations: booking.confirmations.length, events: booking.events, charges: booking.charges, calendar: booking.entries.map((e) => [e.title, e.status]) },
      walk: seats(one), dinner: seats(two), money: { ...w.processor.control.balances(), fares: await w.balances() } };
  }
  const MONEY = { platform: {}, recipients: {}, paidOut: {}, providerFees: {}, fares: {} };
  const EMPTY = { seats: 0, parties: [] as string[], calendars: NOBODY }, SEATED = { seats: 2, parties: ["approved"], calendars: BOTH };
  const KEPT = { status: "scheduled", payment: "captured", confirmations: 1, events: 1, charges: 1, calendar: [["Buddy appointment", "confirmed"]] };
  /** The Buddy, paid, and the outing that goes on, with both seats. */
  async function booked() {
    assert.equal((await confirm()).receipt.action, "confirm");
    assert.equal(await a.project(), "applied");
    await checkout();
    assert.equal((await pay(first)).httpStatus, 200);
    await w.deliver(first);
    assert.equal(await (await r.worker(walk)).run(), "submitted");
    assert.equal((await walk.approve()).outcome, "approved");
  }

  for (const crowd of [1, 2]) it(`D1 every worker dies in the middle, the kayak and the dinner fall through, and ${crowd === 1 ? "one worker of each kind finishes" : "two of each finish at once"}: seats, appointment and calendars stand once`, async () => {
    const kayak = await (await w.day("Kayak", { currency: "USD", hour: 6, budget: 5000, crew: ["ana", "ben"] })).offer({ shares: { ana: 1000 }, ride: { who: "ben", shares: { ben: 300 } }, booked: true });
    await kayak.share(); await kayak.agree(); kayak.confirm("kayak"); kayak.confirmFree("viewpoint");
    const ride = kayak.confirmRide("ride"), held = await w.hold(first, kayak, "ana"), rideHeld = await w.hold(first, kayak, "ben", ride);
    const decide = (by: Worker, who: "ana" | "ben", action: string, instruction: string) => by.call("decide", kayak.scope(who), { action, instruction });
    assert.deepEqual((await a.durable()).status, "requested");

    // Ana never hears that the appointment is confirmed, and her payment's worker is gone once the money is taken.
    await n.replyLost(await n.session(), ...a.statement.confirm(key));
    await checkout();
    w.loseReply("confirmPaymentIntent", "after");
    await assert.rejects(pay(first), WorkerGone);
    const second = await w.worker();
    w.loseReply("capturePaymentIntent", "after");
    await assert.rejects(decide(second, "ben", "capture", rideHeld), WorkerGone);
    // The walk's worker is gone while the owner writes the request. The dinner's has it and is gone before it asks.
    await r.killedDuring(walk, "execute");
    const asked = await dinner.enqueue();
    assert.equal(asked.state, "queued");
    await r.killedAt(dinner, "roam_core_claim", "after");
    assert.deepEqual(await day(), { appointment: { ...KEPT, payment: "pending", calendar: [] }, walk: { ...EMPTY, parties: ["pending"] }, dinner: EMPTY,
      money: { ...MONEY, platform: { USD: 800 + 300 }, recipients: { [buddy]: { USD: 3600 } } } }, "confirmed, paid and asked for, and nobody has a seat or an entry in a calendar yet");

    // The desk lets the kayak go, and the host the dinner.
    kayak.cancel("kayak-fell-through");
    const third = await w.worker();
    w.loseReply("cancelPaymentIntent", "after");
    await assert.rejects(decide(third, "ana", "request_void", held), WorkerGone);
    assert.equal((await dinner.hostAction("end")).outcome, "ended");
    await n.root.all("UPDATE public.roam_core_jobs SET due=clock_timestamp()-interval '1 second' WHERE state='queued'");

    const workers = await Promise.all(Array.from({ length: crowd }, () => w.worker())), approval = randomUUID();
    const finish = async () => {
      const seen = await Promise.all(Array.from({ length: crowd }, async () => confirm(await n.session())));
      for (const x of seen) assert.equal(x.replayed, true, JSON.stringify(x));
      const roam = await Promise.all(Array.from({ length: crowd }, () => r.worker(walk)));
      for (let more = true; more;) more = (await Promise.all(roam.map((x) => x.run()))).some((x) => x !== "idle");
      assert.equal((await walk.approve(approval)).outcome, "approved");
      await Promise.all(workers.flatMap((by) => [pay(by), decide(by, "ben", "capture", rideHeld), decide(by, "ana", "request_void", held)]));
      await w.deliver(workers[0]!, { duplicates: 1 });
      await a.project();
    };
    const done = { appointment: KEPT, walk: SEATED, dinner: EMPTY, money: { ...MONEY, platform: { USD: 1100 }, recipients: { [buddy]: { USD: 3600 } }, fares: { "ben USD": 300 } } };
    await finish();
    assert.deepEqual(await day(), done);
    assert.equal((await walk.durable()).requests.filter((x) => x.action === "request").length, 1, "one request for the seats");
    assert.deepEqual([(await w.standing(held))!.state, (await w.standing(rideHeld))!.captured], ["canceled", 300]);
    await finish();
    assert.deepEqual(await day(), done, "a second recovery adds nothing");
    for (const by of workers) assert.deepEqual((await by.call("bridge")).unmodelled, []);
  });

  it("I8 the Buddy is paid and the outing falls through: its seats and entries go, and the appointment, its receipt and its entry stay", async () => {
    await booked();
    const before = await day(), money = { ...MONEY, platform: { USD: 800 }, recipients: { [buddy]: { USD: 3600 } } };
    assert.deepEqual(before, { appointment: KEPT, walk: SEATED, dinner: EMPTY, money });
    const receipt = (await a.durable()).confirmations;
    // The host's session is gone once the end is written. Asked again under the same key it is the same end.
    const host = await n.session(), ending = randomUUID(), end = JSON.stringify({ action: "end", checkpoint: 1 });
    await n.replyLost(host, "SELECT public.roam_admission_command($1,$2,$3,$4)", [walk.outing, walk.host, ending, end]);
    for (let again = 0; again < 2; again++) assert.equal((await walk.hostAction("end", {}, ending)).outcome, "ended");
    await a.project();
    const after = await day();
    assert.deepEqual([after.walk.seats, after.walk.calendars], [0, NOBODY]);
    assert.deepEqual([after.appointment, after.money, (await a.durable()).confirmations], [KEPT, money, receipt]);
    assert.equal((await confirm()).replayed, true, "a late answer is the same confirmation");
  });

  it("I8 the outing is booked and the Buddy falls through after the payment: the money goes back once, and the seats and their entries stay", async () => {
    await booked();
    assert.equal(await a.cancel(), 1);
    const refund = (by: Worker) => by.call("buddy", "refund", [{ ...pays(), actorIsAdmin: false, trigger: "cancelled_before_service" }], new Date(Date.now() + 3_600_000).toISOString());
    w.loseReply("refundPayment", "after");
    await assert.rejects(refund(first), WorkerGone);
    const fresh = await w.worker();
    for (let again = 0; again < 2; again++) await refund(fresh);
    await w.deliver(fresh, { duplicates: 1 });
    for (let again = 0; again < 2; again++) await a.project();
    const after = await day();
    assert.deepEqual(after.walk, SEATED);
    assert.deepEqual(after.appointment, { ...KEPT, status: "cancelled_by_traveler", payment: "refunded", calendar: [["Buddy appointment cancelled", "cancelled"]] });
    assert.deepEqual(after.money, { ...MONEY, platform: { USD: 0 }, recipients: { [buddy]: { USD: 0 } } });
    assert.deepEqual([w.operations.filter((o) => o.method === "refundPayment").map((o) => o.key).filter((k, i, all) => all.indexOf(k) === i).length, await a.cancel()], [1, 0]);
  });
});
