/**
 * Two reviewed selections that need the same money. Ben may spend USD 1200. The
 * replacement costs him USD 1200 and an optional stop costs him USD 1200 too.
 *
 * Both have been reviewed and approved, and both claims have measured the same
 * free USD 1200 before either of them claims (World.race). One may use it.
 *
 * Around them, unchanged throughout: Ana has paid EUR 700 for an unrelated
 * booking, and Ben holds EUR 400 for another. Neither is USD, so neither may
 * be counted against Ben's USD limit or used to extend it.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, type Limit, type World } from "./paidChangeWorld.ts";

type Booking = Awaited<ReturnType<Awaited<ReturnType<World["day"]>>["offer"]>>;
type Worker = Awaited<ReturnType<World["worker"]>>;

describe("two selections, one limit", { skip: !HAVE_DB }, () => {
  let w: World, one: Worker, two: Worker;
  beforeEach(async () => { w = await paidChangeWorld(); [one, two] = await Promise.all([w.worker(), w.worker()]); });
  afterEach(async () => { await w?.close(); });

  /** Ana's paid EUR 700 and Ben's held EUR 400, and a check that nothing about them moved. */
  async function surroundings() {
    const dinner = await w.day("Dinner", { currency: "EUR", hour: 1, budget: 5000, crew: ["ana", "ben"] });
    const sibling = await dinner.offer({ shares: { ana: 700 } });
    await sibling.share(); await sibling.agree(); sibling.confirm("sibling");
    const euros = await w.buy(one, sibling, "ana");
    const boat = await w.day("Boat", { currency: "EUR", hour: 6, budget: 5000, crew: ["ana", "ben"] });
    const held = await boat.offer({ shares: { ben: 400 } });
    await held.share({ ben: 400 }); await held.agree(); held.confirm("boat");
    const hold = await w.hold(one, held, "ben");
    const rows = async () => ({ sibling: await w.receipts(euros), boat: await w.receipts(hold), processor: await w.standing(hold) });
    const before = await rows();
    assert.deepEqual(before.processor, { state: "requires_capture", capturable: 400, captured: 0, refunded: 0 });
    return async () => assert.deepEqual(await rows(), before);
  }
  async function selections(limit: Limit) {
    const museum = await w.day("Museum", { currency: "USD", hour: 11, budget: 5000, crew: ["ana", "ben"] });
    const tower = await w.day("Tower", { currency: "USD", hour: 16, budget: 5000, crew: ["ana", "ben"] });
    const replacement = await museum.offer({ shares: { ben: 1200 } }), optional = await tower.offer({ shares: { ben: 1200 } });
    for (const b of [replacement, optional]) { await b.share({ ben: limit }); await b.agree(); }
    return { replacement, optional };
  }
  const reserve = async (worker: Worker, b: Booking) => { const terms = await b.terms("ben"); return () => worker.call("reserve", b.scope("ben"), terms); };
  const uses = (b: Booking, uncovered = 1200) => ({ request: b.request, payer: "ben", currency: "USD", planned: 1200, uncovered });

  for (const winner of ["replacement", "optional"] as const) {
    it(`C1 ${winner} first: one claim uses the limit, survives a lost acknowledgement, and is paid once`, async () => {
      const unchanged = await surroundings();
      const pair = await selections(1200), first = pair[winner], second = pair[winner === "replacement" ? "optional" : "replacement"];
      const eurHold = (await w.reservations()).filter((r) => r.currency === "EUR");

      const [a, b] = await w.race([await reserve(one, first), await reserve(two, second)]);
      assert.equal(a?.reserved, true);
      assert.equal(b, null);
      const claimed = [...eurHold, uses(first)].sort((x, y) => x.request < y.request ? -1 : 1);
      const open = async () => (await w.reservations()).sort((x, y) => x.request < y.request ? -1 : 1);
      assert.deepEqual(await open(), claimed);

      // The winner claims again and dies before it can say so. A fresh worker finds the one claim.
      await one.lose("reserve", first.scope("ben"), await first.terms("ben"));
      one = await w.worker();
      assert.equal((await (await reserve(one, first))())?.reserved, true);
      assert.equal(await (await reserve(one, second))(), null);
      assert.deepEqual(await open(), claimed);

      first.confirm(winner);
      const paid = await w.buy(one, first, "ben");
      assert.equal(await (await reserve(two, second))(), null, "the money is spent, not freed");
      assert.deepEqual(await w.balances(), { "ana EUR": 700, "ben USD": 1200 });
      assert.deepEqual(w.operations.filter((o) => o.method === "capturePaymentIntent").length, 2, "Ana's and the winner's");
      await unchanged();
      w.evidence(`C1-${winner}-first`, { winning: await w.choice(first, "ben", paid), losing: await w.choice(second, "ben"), reservations: (await w.reservations()).map((r) => ({ ...r, request: r.request === first.request ? winner : "other" })), after: await w.books() });
    });
  }

  it("C2 one cent less than either: neither is claimed, in any order", async () => {
    const unchanged = await surroundings();
    const { replacement, optional } = await selections(1199);
    const before = { open: await w.reservations(), operations: w.operations.length };
    for (const [x, y] of [[replacement, optional], [optional, replacement]] as const) {
      assert.equal(await (await reserve(one, x))(), null);
      assert.equal(await (await reserve(two, y))(), null);
    }
    assert.deepEqual({ open: await w.reservations(), operations: w.operations.length }, before);
    assert.deepEqual(await w.balances(), { "ana EUR": 700 });
    await unchanged();
  });

  it("C3 a protected reserve is never spent: 1300 keeping 100 allows one, 1299 keeping 100 allows none", async () => {
    const exact = await selections({ budget: 1300, reserve: 100 });
    const [a, b] = await w.race([await reserve(one, exact.optional), await reserve(two, exact.replacement)]);
    assert.deepEqual([a?.reserved, b], [true, null]);
    assert.deepEqual(await w.reservations(), [uses(exact.optional)]);
    // Restating the limit one cent lower retires both reviews, and with them the claim.
    for (const s of [exact.optional, exact.replacement]) { await s.share({ ben: { budget: 1299, reserve: 100 } }); await s.agree(); }
    for (const s of [exact.optional, exact.replacement]) assert.equal(await (await reserve(one, s))(), null);
    assert.deepEqual(w.operations, []);
  });

  it("C4 a withdrawn approval claims nothing, even when it is withdrawn between measuring and claiming", async () => {
    const { replacement, optional } = await selections(1200);
    // Since 4385 a withdrawal waits for the claim lock too. First in line, it ends the approval the claim has already measured.
    const mine = await replacement.read("ben");
    const withdraw = () => two.call("http", w.id.ben, "POST", `/trips/${w.trip}/plan/whole-trails/${replacement.request}/responses`,
      { action: "withdraw_payment", version: replacement.version, quote: replacement.quote, expected: mine.revision, generation: mine.generation });
    const [withdrawn, late] = await w.race<any>([withdraw, await reserve(one, replacement)]);
    assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn));
    assert.equal(late, null);
    assert.deepEqual(await w.reservations(), []);
    // With it gone the other may use the limit. Taking that approval back frees the limit again.
    assert.equal((await (await reserve(two, optional))())?.reserved, true);
    assert.ok(!(await replacement.pay("ben", 1200)).error);
    assert.equal(await (await reserve(one, replacement))(), null);
    await optional.unpay("ben");
    assert.deepEqual(await w.reservations(), []);
    assert.equal((await (await reserve(one, replacement))())?.reserved, true);
    assert.deepEqual(await w.reservations(), [uses(replacement)]);
    // The other order: the claim lands first, and the withdrawal then releases it.
    await replacement.unpay("ben");
    assert.ok(!(await replacement.pay("ben", 1200)).error);
    assert.deepEqual(await w.reservations(), []);
    const [early] = await w.race([await reserve(one, replacement), () => replacement.unpay("ben")]);
    assert.equal(early?.reserved, true);
    assert.deepEqual(await w.reservations(), []);
    assert.deepEqual(w.operations, []);
  });

  it("C5 an alternative Ben already paid for keeps its money: the replacement needs its own USD 1200", async () => {
    const unchanged = await surroundings();
    const tower = await w.day("Tower", { currency: "USD", hour: 16, budget: 5000, crew: ["ana", "ben"] });
    const alternative = await tower.offer({ shares: { ben: 1200 } });
    await alternative.share({ ben: 1200 }); await alternative.agree(); alternative.confirm("alternative");
    const paid = await w.buy(one, alternative, "ben"), kept = await w.receipts(paid);
    const museum = await w.day("Museum", { currency: "USD", hour: 11, budget: 5000, crew: ["ana", "ben"] });
    const replacement = await museum.offer({ shares: { ben: 1200 } });
    for (const [limit, allowed] of [[1200, false], [2399, false], [2400, true]] as const) {
      await replacement.share({ ben: limit }); await replacement.agree();
      assert.equal((await (await reserve(one, replacement))())?.reserved ?? false, allowed, `limit ${limit}`);
    }
    assert.deepEqual(await w.receipts(paid), kept);
    assert.deepEqual(await w.balances(), { "ana EUR": 700, "ben USD": 1200 });

    // The funding snapshot names the paid line as Ben's, once. It is a reading: it reserves and spends nothing.
    const open = await w.reservations(), terms = await replacement.terms("ben");
    const visit = alternative.visit("tower", "alternative", "ben", 1200);
    const request = { actor: w.id.ben, trip: w.trip, request: replacement.request, version: terms.version, quote: terms.quote, generation: terms.generation, surface: "trip_planning" };
    const snapshot = await one.call("snapshot", request, [visit]);
    assert.equal(snapshot.complete, true, JSON.stringify(snapshot.incomplete));
    assert.deepEqual(snapshot.credits.map((c: Record<string, unknown>) => [w.person(String(c.payer)), c.currency, c.amount, c.receipt]), [["ben", "USD", 1200, "alternative-receipt"]]);
    assert.equal(snapshot.commitments[w.id.ben].USD, 1200);
    assert.equal(snapshot.commitments[w.id.ana].USD, 0);
    assert.deepEqual(await w.reservations(), open);
    await unchanged();
    w.evidence("C5", { paid: await w.choice(alternative, "ben", paid), wanted: await w.choice(replacement, "ben"), after: await w.books() });
  });

  it("C6 a party is funded whole or not at all", async () => {
    const day = await w.day("Shared", { currency: "USD", hour: 11, budget: 700, crew: ["ana", "ben"] });
    const shared = await day.offer({ shares: { ana: 700, ben: 500 } });
    const terms = async (who: "ana" | "ben") => [shared.scope(who), await shared.terms(who)] as const;
    await shared.share({ ben: 499 }); await shared.agree();
    for (const who of ["ana", "ben"] as const) assert.equal(await one.call("reserve", ...await terms(who)), null, `${who} cannot claim while Ben is one cent short`);
    assert.deepEqual(await w.reservations(), []);
    await shared.share({ ben: 500 }); await shared.agree();
    const both = [await terms("ana"), await terms("ben")];
    assert.deepEqual((await w.race([() => one.call("reserve", ...both[0]!), () => two.call("reserve", ...both[1]!)])).map((r) => r?.reserved), [true, true]);
    assert.deepEqual((await w.reservations()).map((r) => [r.payer, r.uncovered]).sort(), [["ana", 700], ["ben", 500]], "one claim for the party, however many of them ask");
    await shared.unpay("ben");
    assert.deepEqual(await w.reservations(), [], "one withdrawal releases the whole party");
    assert.deepEqual(w.operations, []);
  });

  it("C7 a desk that confirms both keeps both unpayable until it releases one", async () => {
    const { replacement, optional } = await selections(1200);
    const authorized: string[] = [];
    for (const [b, ref] of [[replacement, "replacement"], [optional, "optional"]] as const) {
      b.confirm(ref);
      const [offer] = (await one.call("review", b.scope("ben"))).offers;
      authorized.push((await one.call("decide", b.scope("ben"), { action: "authorize", line: offer.line, token: offer.token })).instruction);
    }
    const hold = (worker: Worker, b: Booking, instruction: string) => worker.call("decide", b.scope("ben"), { action: "place_hold", instruction });
    assert.deepEqual(await Promise.all([hold(one, replacement, authorized[0]!), hold(two, optional, authorized[1]!)]), [null, null]);
    assert.equal(w.operations.length, 0);
    optional.cancel("optional-released");
    assert.deepEqual(await Promise.all([hold(one, replacement, authorized[0]!), hold(two, optional, authorized[1]!)]), [{ state: "held" }, null]);
    assert.deepEqual(w.operations.map((o) => o.key), [`trail-fare:${authorized[0]}`, `trail-fare-hold:${authorized[0]}`]);
  });
});
