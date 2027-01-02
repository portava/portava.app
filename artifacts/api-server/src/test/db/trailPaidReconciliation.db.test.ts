/**
 * What is still owed after a paid booking was replaced: disputes, refunds and
 * releases that arrive late, twice, out of order or at the same moment
 * (paidChangeWorld.ts).
 *
 * The amounts are the hand-written expectations, in minor units. Every case
 * starts with three charges, each its own payer and currency:
 *   Ana  USD 1000  the original, since replaced
 *   Ben  USD 1200  the replacement
 *   Ana  EUR  700  an unrelated booking on the same trip
 * A refund or a lost dispute returns money to the payer of THAT charge only.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, WorkerGone, type World } from "./paidChangeWorld.ts";
import { pause } from "../helpers/disputeFixture.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
const NOTHING_OWED = { found: 0, posted: 0, replayed: 0, refused: {}, held: [] };

describe("reconciling a replaced booking", { skip: !HAVE_DB }, () => {
  let w: World;
  beforeEach(async () => { w = await paidChangeWorld(); });
  afterEach(async () => { await w?.close(); });

  async function replaced() {
    const worker = await w.worker();
    const museum = await w.day("Museum", { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"] });
    const dinner = await w.day("Dinner", { currency: "EUR", hour: 6, budget: 5000, crew: ["ana", "ben"] });
    const original = await museum.offer({ shares: { ana: 1000 } });
    await original.share(); await original.agree(); original.confirm("original");
    const first = await w.buy(worker, original, "ana");
    const sibling = await dinner.offer({ shares: { ana: 700 } });
    await sibling.share(); await sibling.agree(); sibling.confirm("sibling");
    const euros = await w.buy(worker, sibling, "ana");
    const replacement = await museum.offer({ shares: { ben: 1200 }, occurrence: "museum-second" }); // another occurrence: the same activity is not charged twice on a trip
    await replacement.share(); await replacement.agree(); replacement.confirm("replacement");
    const second = await w.buy(worker, replacement, "ben");
    assert.deepEqual(await w.balances(), { "ana USD": 1000, "ana EUR": 700, "ben USD": 1200 });
    return { worker, museum, original, replacement, first, second, euros, kept: { replacement: await w.receipts(second), sibling: await w.receipts(euros) } };
  }
  const intentOf = (instruction: string) => w.one<string>("SELECT intent FROM public.trail_fare_intent_links WHERE instruction=$1", [instruction]);
  const dispute = async (instruction: string) => w.processor.control.openDispute(await intentOf(instruction)).disputeRef;
  const row = async (worker: Worker, who: "ana" | "ben", instruction: string) => (await worker.call("history", w.id[who], w.trip)).find((r: { id: string }) => r.id === instruction);
  const kinds = async (instruction: string) => (await w.journal()).filter((t) => t.instruction === instruction).map((t) => t.kind);
  const pending = () => w.processor.control.webhooks.pending();
  /** Everything that could run again after a crash, run again: the books must not move. */
  async function again(worker: Worker, events: string[]) {
    const before = await w.books();
    for (const e of events) { const r = await worker.call("webhook", w.processor.control.webhooks.redeliver(e)); assert.equal(r.httpStatus, 200, JSON.stringify(r)); }
    for (let n = 0; n < 2; n++) { const { after: _, ...run } = await worker.call("recover", true); assert.deepEqual(run, NOTHING_OWED); }
    assert.deepEqual(await w.books(), before, "a second recovery adds nothing");
  }

  for (const [outcome, net] of [["lost", 0], ["won", 1000]] as const) {
    it(`D1 a dispute on the original, ${outcome} after the replacement was paid, concerns Ana's USD 1000 alone, in whatever order it is heard`, async () => {
      const { worker, first, second, euros, kept } = await replaced();
      w.processor.control.resolveDispute(await dispute(first), outcome);
      const events = pending().map((e) => e.providerEventId);
      assert.equal(events.length, 2, "opened and closed");
      for (const reply of await w.deliver(worker, { order: [1, 0], duplicates: 1 })) assert.equal(reply.httpStatus, 200, JSON.stringify(reply));
      assert.deepEqual(await kinds(first), outcome === "lost" ? ["capture", "chargeback"] : ["capture"]);
      assert.deepEqual(await w.balances(), { "ana USD": net, "ana EUR": 700, "ben USD": 1200 });
      await again(worker, events);
      assert.deepEqual({ replacement: await w.receipts(second), sibling: await w.receipts(euros) }, kept, "Ben's payment and Ana's dinner are untouched, row for row");
      assert.deepEqual(await worker.call("bridge"), { unmodelled: [], failed: [] });
      w.evidence(`D1-${outcome}`, await w.books());
    });
  }

  it("D4 a confirmed booking nobody replaced, lost to a dispute: its charge comes back once and its confirmation stays as it was", async () => {
    const worker = await w.worker();
    const museum = await w.day("Museum", { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"] });
    const offer = await museum.offer({ shares: { ana: 1000 } });
    await offer.share(); await offer.agree(); offer.confirm("original");
    const fare = await w.buy(worker, offer, "ana");
    const { journal: _, ...confirmed } = await w.receipts(fare), seat = structuredClone([...w.desk.bookings.values()]);
    w.processor.control.resolveDispute(await dispute(fare), "lost");
    const events = pending().map((e) => e.providerEventId), [opened, lost] = w.processor.control.webhooks.deliver();
    // Two workers hear the loss at once, held until both are at the fare, and the opening comes last.
    const other = await w.worker();
    const lock = await pause(w.db, "trail_fare_instructions", fare);
    const both = Promise.all([worker.call("webhook", lost), other.call("webhook", lost)]);
    try { await lock.waiting(2); } finally { await lock.resume(); }
    const replies = await both;
    assert.ok(replies.every((r) => r.httpStatus === 200 || r.httpStatus === 503), JSON.stringify(replies));
    assert.equal((await worker.call("webhook", opened)).httpStatus, 200);
    await again(other, events);
    assert.deepEqual([await kinds(fare), await w.balances()], [["capture", "chargeback"], { "ana USD": 0 }]);
    const { journal: __, ...after } = await w.receipts(fare);
    assert.deepEqual([after, [...w.desk.bookings.values()]], [confirmed, seat], "the instruction, the booking and the carrier's record, row for row");
    w.evidence("D4-confirmed-then-lost", await w.books());
  });

  it("D2 the loss is recorded and the worker dies before saying so: the next worker books it once", async () => {
    const { first, ...start } = await replaced();
    w.processor.control.resolveDispute(await dispute(first), "lost");
    const events = pending().map((e) => e.providerEventId), deliveries = w.processor.control.webhooks.deliver();
    await start.worker.call("webhook", deliveries[0]);
    await start.worker.lose("webhook", deliveries[1]);
    const worker = await w.worker();
    const seen = await w.books();
    assert.deepEqual(seen.balances, { "ana USD": 0, "ana EUR": 700, "ben USD": 1200 });
    await again(worker, events);
  });

  it("D3 part refunded, the rest lost to a dispute: the two make up the charge and no more", async () => {
    const { worker, original, first } = await replaced();
    original.credit("original-credit", "ana", 300);
    const ana = original.scope("ana"), { refund_offer } = await row(worker, "ana", first);
    await worker.call("decide", ana, { action: "request_refund", instruction: first, token: refund_offer.token });
    await w.deliver(worker);
    assert.deepEqual(await w.balances(), { "ana USD": 700, "ana EUR": 700, "ben USD": 1200 });
    const offered = async () => (await row(worker, "ana", first)).refund_offer?.amount_minor ?? null;
    const opened = await dispute(first); // for the 700 that is left
    await w.deliver(worker);
    // The desk authorizes more while the bank is deciding. Paying it as well would return the money twice.
    original.credit("late-credit", "ana", 500);
    assert.equal(await offered(), null);
    w.processor.control.resolveDispute(opened, "won");
    await w.deliver(worker);
    const { refund_offer: late } = await row(worker, "ana", first);
    assert.equal(late.amount_minor, 500, "once the bank decides for the charge, the desk's credit stands");
    // The payer disputes it again before taking that credit, and wins.
    w.processor.control.resolveDispute(await dispute(first), "lost");
    const events = pending().map((e) => e.providerEventId);
    await w.deliver(worker, { duplicates: 1 });
    assert.equal(await offered(), null);
    assert.equal(await worker.call("decide", ana, { action: "request_refund", instruction: first, token: late.token }), null, "the token it was offered under no longer works");
    assert.deepEqual(await kinds(first), ["capture", "refund", "chargeback"]);
    assert.deepEqual(await w.balances(), { "ana USD": 0, "ana EUR": 700, "ben USD": 1200 });
    assert.equal(w.operations.filter((o) => o.method === "refundPayment").length, 1);
    await again(worker, events);
    w.evidence("D3", await w.books());
  });

  it("D4 a refund of the original races the release of a newer replacement: each settles its own payer, once", async () => {
    const { worker, museum, original, first, second } = await replaced();
    // A second replacement: Ana's USD 600, held and not captured. The desk releases it as Ana asks for her refund of the original.
    const third = await museum.offer({ shares: { ana: 600 } });
    await third.share(); await third.agree(); third.confirm("third");
    const held = await w.hold(worker, third, "ana");
    original.credit("original-credit", "ana", 300);
    third.cancel("third-released");
    const other = await w.worker();
    const { refund_offer } = await row(worker, "ana", first);
    const refund = (by: Worker) => by.call("decide", original.scope("ana"), { action: "request_refund", instruction: first, token: refund_offer.token });
    const release = (by: Worker) => by.call("decide", third.scope("ana"), { action: "request_void", instruction: held });
    await Promise.all([refund(worker), release(other), refund(other), release(worker)]);
    const events = pending().map((e) => e.providerEventId);
    await w.deliver(worker, { order: events.map((_, n) => events.length - 1 - n), duplicates: 1 });
    await Promise.all([refund(worker), release(other)]);
    assert.deepEqual(await w.standing(held), { state: "canceled", capturable: 0, captured: 0, refunded: 0 });
    assert.deepEqual(await w.standing(first), { state: "succeeded", capturable: 0, captured: 1000, refunded: 300 });
    assert.deepEqual([await kinds(first), await kinds(held), await kinds(second)], [["capture", "refund"], [], ["capture"]]);
    assert.deepEqual(await w.balances(), { "ana USD": 700, "ana EUR": 700, "ben USD": 1200 });
    await again(worker, events);
    w.evidence("D4", await w.books());
  });

  it("D5 a release asked for a charge that was already captured returns nothing, beside a refund that returns only what the desk stated", async () => {
    const { worker, original, first } = await replaced();
    original.credit("original-credit", "ana", 300);
    original.cancel("wrongly-released"); // "void_uncaptured", for a booking whose payment was taken
    const { refund_offer } = await row(worker, "ana", first), other = await w.worker(), ana = original.scope("ana");
    assert.equal(refund_offer.amount_minor, 300);
    await Promise.all([
      worker.call("decide", ana, { action: "request_refund", instruction: first, token: refund_offer.token }),
      other.call("decide", ana, { action: "request_void", instruction: first })]);
    const events = pending().map((e) => e.providerEventId);
    await w.deliver(worker, { duplicates: 1 });
    await other.call("decide", ana, { action: "request_void", instruction: first });
    assert.deepEqual(w.operations.filter((o) => /cancel|refund/.test(o.method)).map((o) => o.method), ["refundPayment"], "the release reaches no processor");
    assert.deepEqual(await w.balances(), { "ana USD": 700, "ana EUR": 700, "ben USD": 1200 });
    await again(worker, events);
  });

  it("D6 the reply to the refund is lost, then the dispute is lost: the new worker finds both and adds neither twice", async () => {
    const { original, first, ...start } = await replaced();
    original.credit("original-credit", "ana", 300);
    const ana = original.scope("ana"), { refund_offer } = await row(start.worker, "ana", first);
    w.loseReply("refundPayment", "after");
    await assert.rejects(start.worker.call("decide", ana, { action: "request_refund", instruction: first, token: refund_offer.token }), WorkerGone);
    w.processor.control.resolveDispute(await dispute(first), "lost"); // 700: the processor has already returned 300
    const worker = await w.worker();
    assert.deepEqual(await w.balances(), { "ana USD": 1000, "ana EUR": 700, "ben USD": 1200 }, "nothing is booked on a reply nobody received");
    const events = pending().map((e) => e.providerEventId);
    await w.deliver(worker, { order: events.map((_, n) => events.length - 1 - n), duplicates: 1 });
    assert.deepEqual((await kinds(first)).sort(), ["capture", "chargeback", "refund"]);
    assert.deepEqual(await w.balances(), { "ana USD": 0, "ana EUR": 700, "ben USD": 1200 });
    assert.deepEqual(await w.processed(), { "ana USD": { captured: 1000, refunded: 300, captures: 1 }, "ana EUR": { captured: 700, refunded: 0, captures: 1 }, "ben USD": { captured: 1200, refunded: 0, captures: 1 } });
    await again(worker, events);
  });
});
