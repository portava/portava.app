/**
 * Everything a party can owe at once, in minor units.
 *
 *              Ana                       Ben
 *   USD        700 museum                600 museum + 300 his own ride home
 *                                        250 a tower visit he has already paid for
 *              keeps 50                  keeps 100
 *              needs 750                 needs 1250
 *   EUR        300 dinner                350 dinner
 *                                        400 held for a boat nobody is changing
 *              keeps 0                   keeps 50
 *              needs 300                 needs 800
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, type Limit, type World } from "./paidChangeWorld.ts";

type Booking = Awaited<ReturnType<Awaited<ReturnType<World["day"]>>["offer"]>>;
type Worker = Awaited<ReturnType<World["worker"]>>;
type Who = "ana" | "ben";
const CREW = ["ana", "ben"] as const;
const EXACT = { USD: { ana: { budget: 750, reserve: 50 }, ben: { budget: 1250, reserve: 100 } }, EUR: { ana: { budget: 300, reserve: 0 }, ben: { budget: 800, reserve: 50 } } };

describe("a party that owes several things at once", { skip: !HAVE_DB }, () => {
  let w: World, one: Worker, two: Worker;
  beforeEach(async () => { w = await paidChangeWorld(); [one, two] = await Promise.all([w.worker(), w.worker()]); });
  afterEach(async () => { await w?.close(); });

  async function mix() {
    const boat = await (await w.day("Boat", { currency: "EUR", hour: 16, budget: 300, crew: CREW })).offer({ shares: { ben: 400 } });
    await boat.share({ ben: { budget: 450, reserve: 50 } }); await boat.agree(); boat.confirm("boat");
    const held = await w.hold(one, boat, "ben");
    const tower = await (await w.day("Tower", { currency: "USD", hour: 11, budget: 700, crew: CREW })).offer({ shares: { ben: 250 } });
    await tower.share({ ben: { budget: 350, reserve: 100 } }); await tower.agree(); tower.confirm("tower");
    const paid = await w.buy(one, tower, "ben");
    const museum = await (await w.day("Museum", { currency: "USD", hour: 1, budget: 700, crew: CREW })).offer({ shares: { ana: 700, ben: 600 }, ride: { who: "ben", shares: { ben: 300 } } });
    const dinner = await (await w.day("Dinner", { currency: "EUR", hour: 6, budget: 300, crew: CREW })).offer({ shares: { ana: 300, ben: 350 } });
    const kept = async () => ({ boat: await w.receipts(held), tower: await w.receipts(paid), atProcessor: [await w.standing(held), await w.standing(paid)] });
    return { boat, tower, museum, dinner, held, paid, kept };
  }
  const state = async (b: Booking, limits: Record<Who, Limit>) => { await b.share(limits); await b.agree(); };
  const claim = async (worker: Worker, b: Booking, who: Who) => { const terms = await b.terms(who); return () => worker.call("reserve", b.scope(who), terms); };
  const open = async (b: Booking) => (await w.reservations()).filter((r) => r.request === b.request).map((r) => [r.payer, r.currency, r.planned, r.uncovered]).sort();

  it("P1 is covered exactly, in both currencies at once, by two workers, and pays each person's own lines once", async () => {
    const { museum, dinner, kept } = await mix(), before = await kept();
    await state(museum, EXACT.USD); await state(dinner, EXACT.EUR);
    const claims = await w.race([await claim(one, museum, "ana"), await claim(two, dinner, "ben"), await claim(two, museum, "ben"), await claim(one, dinner, "ana")]);
    assert.deepEqual(claims.map((c) => c?.reserved), [true, true, true, true]);
    assert.deepEqual(await open(museum), [["ana", "USD", 700, 700], ["ben", "USD", 900, 900]]);
    assert.deepEqual(await open(dinner), [["ana", "EUR", 300, 300], ["ben", "EUR", 350, 350]]);
    museum.confirm("museum"); dinner.confirm("dinner"); const ride = museum.confirmRide("ride");
    for (const who of CREW) { await w.buy(one, museum, who); await w.buy(two, dinner, who); }
    await w.buy(two, museum, "ben", ride);
    assert.deepEqual(await w.balances(), { "ben USD": 250 + 600 + 300, "ana USD": 700, "ana EUR": 300, "ben EUR": 350 });
    assert.deepEqual(await w.processed(), { "ana USD": { captured: 700, refunded: 0, captures: 1 }, "ben USD": { captured: 1150, refunded: 0, captures: 3 }, "ana EUR": { captured: 300, refunded: 0, captures: 1 }, "ben EUR": { captured: 350, refunded: 0, captures: 1 } });
    assert.deepEqual(await kept(), before);
    w.evidence("P1", { open: await w.reservations(), ...await w.books() });
  });

  it("P2 one minor unit short stops the whole party in that currency and nothing in the other", async () => {
    const { museum, dinner, kept } = await mix(), before = await kept(), operations = w.operations.length;
    await state(museum, { ...EXACT.USD, ben: { budget: 1249, reserve: 100 } }); await state(dinner, EXACT.EUR);
    for (const who of CREW) assert.equal(await (await claim(one, museum, who))(), null, `${who}, USD`);
    assert.deepEqual(await open(museum), [], "Ana alone is not a party");
    for (const who of CREW) assert.equal((await (await claim(two, dinner, who))())?.reserved, true, `${who}, EUR`);
    // The other way round: EUR is short, USD is not. Plenty of one currency is not a minor unit of the other.
    await state(dinner, { ...EXACT.EUR, ben: { budget: 799, reserve: 50 } }); await state(museum, { ...EXACT.USD, ben: { budget: 900_000, reserve: 100 } });
    for (const who of CREW) assert.equal(await (await claim(two, dinner, who))(), null, `${who}, EUR`);
    assert.deepEqual(await open(dinner), []);
    assert.equal((await (await claim(one, museum, "ben"))())?.reserved, true);
    // One payer's surplus is not another's. Ben has 899,000 to spare; Ana still needs her own 700.
    assert.deepEqual((await open(museum)).map((r) => [r[0], r[3]]), [["ana", 700], ["ben", 900]]);
    assert.equal(w.operations.length, operations);
    assert.deepEqual(await kept(), before);
  });

  it("P3 the paid tower cannot also pay for its alternative, and the alternative competes for what is left", async () => {
    const { museum, kept } = await mix(), before = await kept();
    const kayak = await (await w.day("Kayak", { currency: "USD", hour: 30, budget: 700, crew: CREW })).offer({ shares: { ben: 250 } });
    const limits = (ben: number) => ({ ana: EXACT.USD.ana, ben: { budget: ben, reserve: 100 } });
    for (const b of [museum, kayak]) await state(b, limits(1250));
    const [a, b] = await w.race([await claim(one, museum, "ben"), await claim(two, kayak, "ben")]);
    assert.deepEqual([a?.reserved, b], [true, null]);
    for (const [ben, fits] of [[1499, false], [1500, true]] as const) {
      for (const x of [museum, kayak]) await state(x, limits(ben));
      assert.equal((await (await claim(one, museum, "ben"))())?.reserved, true);
      assert.equal((await (await claim(two, kayak, "ben"))())?.reserved ?? false, fits, `limit ${ben}`);
    }
    assert.deepEqual(await kept(), before);
  });

  it("P4 a refund frees money only while the processor's account of it can be read and adds up", async () => {
    const { tower, museum, held, paid } = await mix();
    // The tower is called off and its USD 250 comes back, so Ben now needs 900 and the 100 he keeps.
    tower.credit("tower-credit", "ben", 250);
    const refund = (await one.call("history", w.id.ben, w.trip)).find((r: { id: string }) => r.id === paid).refund_offer;
    await one.call("decide", tower.scope("ben"), { action: "request_refund", instruction: paid, token: refund.token });
    await w.deliver(one);
    assert.deepEqual(await w.balances(), { "ben USD": 0 });
    await state(museum, { ...EXACT.USD, ben: { budget: 1000, reserve: 100 } });
    const ok = (change: (v: any) => void) => (method: string, r: any) => { if (method !== "getPaymentIntent" || r.status !== "ok") return r; const copy = structuredClone(r); change(copy.value); return copy; };
    const wrong: Record<string, (method: string, r: any) => any> = {
      "unreachable": (method, r) => method === "getPaymentIntent" ? { status: "unavailable", provider: "fake", reason: "provider_unreachable", retryable: true } : r,
      "refunded more than it captured": ok((v) => { v.amountRefundedMinor = v.amountCapturedMinor + 1; }),
      "another amount": ok((v) => { v.amount.amountMinor += 1; }),
      "another currency": ok((v) => { v.amount.currency = "GBP"; }),
      "another payment": ok((v) => { v.reference.id = held; }),
      "settled and still capturable": ok((v) => { v.state = "succeeded"; v.amountCapturableMinor = 1; }),
    };
    const before = { paid: await w.receipts(paid), operations: w.operations.length }, terms = await museum.terms("ben");
    const request = { actor: w.id.ben, trip: w.trip, request: museum.request, version: terms.version, quote: terms.quote, generation: terms.generation, surface: "trip_planning" };
    for (const [what, f] of Object.entries(wrong)) {
      w.distort(f);
      assert.equal(await (await claim(one, museum, "ben"))(), null, `${what}: the tower still counts in full`);
      const snapshot = await one.call("snapshot", request, []);
      assert.deepEqual([snapshot.complete, snapshot.commitments[w.id.ben].USD], [false, 250], what);
      w.distort(null);
    }
    assert.deepEqual({ paid: await w.receipts(paid), operations: w.operations.length }, before, "nothing wrong was written down");
    const snapshot = await one.call("snapshot", request, []);
    assert.deepEqual([snapshot.complete, snapshot.commitments[w.id.ben].USD], [true, 0]);
    assert.equal((await (await claim(one, museum, "ben"))())?.reserved, true);

    // The processor takes a new hold but cannot be read back. It is not reported as held, and asking again does not make another.
    museum.confirm("museum");
    const ben = museum.scope("ben"), offer = (await one.call("review", ben)).offers.find((o: { line: number }) => o.line === museum.locator.line);
    const { instruction } = await one.call("decide", ben, { action: "authorize", line: offer.line, token: offer.token });
    w.distort(wrong["unreachable"]!);
    assert.equal(await one.call("decide", ben, { action: "place_hold", instruction }), null);
    assert.equal(w.operations.length, before.operations, "the tower counts in full again, so nothing starts");
    let sent = false;
    w.distort((method, r) => { sent ||= method === "confirmPaymentIntent"; return sent ? wrong["unreachable"]!(method, r) : r; });
    assert.deepEqual(await one.call("decide", ben, { action: "place_hold", instruction }), { state: "reconciling" });
    assert.equal(await one.call("decide", ben, { action: "capture", instruction }).then((r) => r?.state === "captured"), false);
    w.distort(null);
    assert.deepEqual(await two.call("decide", ben, { action: "place_hold", instruction }), { state: "held" });
    assert.equal(new Set(w.operations.filter((o) => o.key === `trail-fare:${instruction}`).map((o) => o.intent)).size, 1);
    assert.deepEqual(await w.standing(instruction), { state: "requires_capture", capturable: 600, captured: 0, refunded: 0 });
  });
});
