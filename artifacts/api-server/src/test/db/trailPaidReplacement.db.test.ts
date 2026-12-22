/**
 * A paid booking replaced by another payer. Real commands, real journal, the
 * local processor, and workers that are separate processes (paidChangeWorld.ts).
 *
 * The amounts are the hand-written expectations, in minor units:
 *   Ana  paid  USD 1000 for the original
 *   Ana  paid  EUR  700 for an unrelated booking on the same trip
 *   Ben  pays  USD 1200 for the replacement, and only after his own approval
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, WorkerGone, type World } from "./paidChangeWorld.ts";

describe("a paid booking replaced by another payer", { skip: !HAVE_DB }, () => {
  let w: World;
  beforeEach(async () => { w = await paidChangeWorld(); });
  afterEach(async () => { await w?.close(); });

  /** What both cases start from: Ana has paid for the original and for an unrelated booking. Each case has its own world. */
  async function paid() {
    const worker = await w.worker();
    const museum = await w.day("Museum", { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"] });
    const dinner = await w.day("Dinner", { currency: "EUR", hour: 6, budget: 5000, crew: ["ana", "ben"] });
    const original = await museum.offer({ shares: { ana: 1000 } });
    await original.share(); await original.agree(); original.confirm("original");
    const first = await w.buy(worker, original, "ana");
    const sibling = await dinner.offer({ shares: { ana: 700 } });
    await sibling.share(); await sibling.agree(); sibling.confirm("sibling");
    const euros = await w.buy(worker, sibling, "ana");
    assert.deepEqual(await w.balances(), { "ana USD": 1000, "ana EUR": 700 });
    return { worker, museum, original, first, euros, kept: { original: await w.receipts(first), sibling: await w.receipts(euros) } };
  }

  it("R1 charges the new payer once, across a lost capture reply and a restart, and leaves the sibling alone", async () => {
    const { museum, first, euros, kept, ...start } = await paid();
    let worker = start.worker;
    const charged = () => w.operations.length;
    const before = charged();

    // The replacement: USD 1200, payable by Ben. The desk has confirmed it; Ben has not approved it.
    const replacement = await museum.offer({ shares: { ben: 1200 }, occurrence: "museum-second" }); // another occurrence: the same activity is not charged twice on a trip
    replacement.confirm("replacement");
    const ben = replacement.scope("ben");
    const refusedAuthority = async () => {
      const review = await worker.call("review", ben);
      assert.equal(review?.offers[0]?.token ?? null, null);
      assert.equal(charged(), before);
    };
    await refusedAuthority();
    // Ana's approval, receipt and capture belong to the original. None of them reaches the replacement.
    assert.equal(await worker.call("review", replacement.scope("ana")), null);
    assert.equal(await worker.call("decide", ben, { action: "place_hold", instruction: first }), null);
    assert.equal(await worker.call("decide", ben, { action: "capture", instruction: first }), null);

    // A limit one minor unit short: the approval names 1200 but Ben may spend 1199.
    await replacement.share({ ben: 1199 });
    assert.ok((await replacement.pay("ben", 1199)).error, "an approval for another amount is refused");
    await replacement.agree();
    const short = await worker.call("review", ben);
    const token = short.offers[0].token;
    assert.ok(token);
    const { instruction } = await worker.call("decide", ben, { action: "authorize", line: short.offers[0].line, token });
    assert.equal(await worker.call("decide", ben, { action: "place_hold", instruction }), null);
    assert.equal(charged(), before);
    assert.deepEqual(await w.balances(), { "ana USD": 1000, "ana EUR": 700 });

    assert.equal(await worker.call("decide", ben, { action: "capture", instruction }), null);

    // Raising the limit is a new statement, so it retires the approval and the authorization given under the old one.
    await replacement.share({ ben: 1200 });
    await replacement.agree();
    assert.equal(await worker.call("decide", ben, { action: "place_hold", instruction }), null);
    assert.equal(charged(), before);

    // Fresh terms, a fresh approval naming Ben and USD 1200, and a fresh receipt.
    const current = await replacement.requote();
    current.confirm("replacement-2");
    await current.share({ ben: 1200 });
    await current.agree();
    const offer = (await worker.call("review", ben)).offers[0];
    assert.deepEqual([offer.amount, offer.currency, offer.booking], [1200, "USD", "replacement-2-booking"]);
    const granted = (await worker.call("decide", ben, { action: "authorize", line: offer.line, token: offer.token })).instruction;
    assert.notEqual(granted, instruction);
    // The desk still holds Ben's first, unpaid reservation, and both do not fit in USD 1200. Releasing it frees the limit.
    assert.equal(await worker.call("decide", ben, { action: "place_hold", instruction: granted }), null);
    assert.equal(charged(), before);
    replacement.cancel("replacement-released");
    assert.deepEqual(await worker.call("decide", ben, { action: "place_hold", instruction: granted }), { state: "held" });

    // The processor captures; the reply never arrives and the worker dies with it.
    w.loseReply("capturePaymentIntent", "after");
    await assert.rejects(worker.call("decide", ben, { action: "capture", instruction: granted }), WorkerGone);
    assert.deepEqual(await w.balances(), { "ana USD": 1000, "ana EUR": 700 }, "nothing is booked on a reply nobody received");
    const books = { before: await w.books() };

    worker = await w.worker();
    const found = (await worker.call("history", w.id.ben, w.trip)).find((r: { id: string }) => r.id === granted);
    assert.deepEqual([found.state, found.captured, found.refunded, found.processorExposure], ["captured", 1200, 0, 1200]);
    for (let retry = 0; retry < 2; retry++) assert.deepEqual(await worker.call("decide", ben, { action: "capture", instruction: granted }), { state: "captured" });
    for (const reply of await w.deliver(worker, { duplicates: 1 })) assert.equal(reply.httpStatus, 200, JSON.stringify(reply));

    assert.deepEqual(w.operations.filter((o) => o.method === "capturePaymentIntent").map((o) => o.key),
      [first, euros, granted].map((i) => `trail-fare-capture:${i}`), "one capture per booking, ever");
    assert.deepEqual(await w.processed(), { "ana USD": { captured: 1000, refunded: 0, captures: 1 }, "ana EUR": { captured: 700, refunded: 0, captures: 1 }, "ben USD": { captured: 1200, refunded: 0, captures: 1 } });
    assert.deepEqual(await w.balances(), { "ana USD": 1000, "ana EUR": 700, "ben USD": 1200 });
    assert.deepEqual({ original: await w.receipts(first), sibling: await w.receipts(euros) }, kept, "the original and the sibling are untouched, row for row");
    assert.deepEqual(await worker.call("bridge"), { unmodelled: [], failed: [] });
    w.evidence("R1", { ...books, after: await w.books(), operations: w.operations });
  });

  for (const [name, paidFor] of [["R2", false], ["R3", true]] as const) {
    it(`${name} keeps an authorized refund of the original charge pending until it is confirmed, then counts it once, to the original payer${paidFor ? ", after Ben has paid for the replacement" : ""}`, async () => {
      const { museum, original, first, euros, kept, ...start } = await paid();
      let worker = start.worker;
      const replacement = await museum.offer({ shares: { ben: 1200 }, occurrence: "museum-second" }); // the refund concerns a booking that is no longer the current one
      let second: string | null = null;
      if (paidFor) { await replacement.share({ ben: 1200 }); await replacement.agree(); replacement.confirm("replacement"); second = await w.buy(worker, replacement, "ben"); }
      const ben = second && await w.receipts(second);
      const others = { "ana EUR": 700, ...(paidFor ? { "ben USD": 1200 } : {}) };
      const captured = (n: number) => ({ captured: n, refunded: 0, captures: 1 });
      original.credit("original-credit", "ana", 300);
      const ana = original.scope("ana");
      const row = async () => (await worker.call("history", w.id.ana, w.trip)).find((r: { id: string }) => r.id === first);
      const refund = (await row()).refund_offer;
      assert.equal(refund.amount_minor, 300);
      const request = () => worker.call("decide", ana, { action: "request_refund", instruction: first, token: refund.token });
      const standing = async () => { const r = await row(); return { state: r.state, pending: r.refund_pending_minor, credited: r.refund_credited_minor }; };
      w.processor.control.script.failNextOperation("refundPayment", "provider_unreachable");
      assert.deepEqual(await request(), { state: "refund_pending" });
      assert.deepEqual(await standing(), { state: "captured", pending: 300, credited: 0 });
      assert.deepEqual(await w.balances(), { "ana USD": 1000, ...others });

      // The retry reaches the processor, and its reply is lost too.
      w.loseReply("refundPayment", "after");
      await assert.rejects(request(), WorkerGone);
      worker = await w.worker();
      assert.deepEqual(await standing(), { state: "partially_refunded", pending: 300, credited: 0 }, "paid back, but not yet confirmed in our books");
      const unconfirmed = await w.books();
      await request();
      for (const reply of await w.deliver(worker, { duplicates: 1 })) assert.equal(reply.httpStatus, 200, JSON.stringify(reply));
      await request();
      assert.deepEqual(await standing(), { state: "partially_refunded", pending: 0, credited: 300 });
      assert.deepEqual(await w.processed(), { "ana USD": { captured: 1000, refunded: 300, captures: 1 }, "ana EUR": captured(700), ...(paidFor ? { "ben USD": captured(1200) } : {}) });
      assert.deepEqual(await w.balances(), { "ana USD": 700, ...others });
      assert.deepEqual({ sibling: await w.receipts(euros), ben: second && await w.receipts(second) }, { sibling: kept.sibling, ben }, "Ana's euros and Ben's payment are untouched, row for row");
      w.evidence(name, { before: unconfirmed, after: await w.books(), operations: w.operations });
    });
  }
});
