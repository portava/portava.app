/**
 * A handed-over Buddy booking with a named tip, settled the way Finance reviewed it.
 *
 *   Ana pays Maya USD 46.25 = 40.00 service + 4.00 tax + 2.25 tip named for Maya. Commission is 4.00, none of it on the tip.
 *   12.00 of the service was delivered. Finance approves 28.00 + its 2.80 tax back, and the 2.80 commission with it.
 *
 *   Ana gets 30.80 back. The platform gives back 5.60 of its 8.00 fee and keeps 1.20 commission + 1.20 tax.
 *   Maya keeps 12.00 - 1.20 + 2.25 = 13.05.
 *
 * Returned in proportion to the whole charge the fee would be floor(800 x 3080 / 4625) = 532, and 0.28 of Maya's money
 * would stay with the platform. When the refund fails, only money that goes back on the charge settles the review, so
 * Finance cannot give it up before that (4393). Amounts are hand-written. Local PostgreSQL, separate worker processes, a simulated processor.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { REFUND_LEASE_MS } from "../../services/payments/bookingPayments/refunds.ts";
import { UNRESOLVED, type Finding } from "../helpers/disputeFixture.ts";
import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, type World } from "./paidChangeWorld.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
type Buddy = Awaited<ReturnType<World["buddyBooking"]>>;

const SETTLED = {
  stored: { state: "partially_refunded", captured: 4625, refunded: 3080, fee: 800, fee_refunded: 560 },
  books: { "processor_clearing fake USD": -1545, "user_payable maya USD": 1305, "platform_revenue portava USD": 120, "tax_withheld portava USD": 120 },
  processor: { platform: 240, maya: 1305 },
};

describe("a reviewed refund returns the fee Finance approved", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker, maya: Buddy, finance: string, payment: string;

  beforeEach(async () => {
    w = await paidChangeWorld();
    worker = await w.worker();
    maya = await w.buddyBooking(worker, "maya", "ana", { service: 4000 });
    assert.equal((await maya.checkout(worker, 4625, 225)).httpStatus, 201);
    await maya.confirm(worker);
    await w.deliver(worker);
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='completed', completed_at=now(), dispute_window_expires_at=now() WHERE id=$1", [maya.booking]);
    finance = await maya.handedOver(1200, 225);
    payment = await w.one("SELECT id FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [maya.booking]);
  });
  afterEach(async () => { await w?.close(); });

  /** Finance records the decision, as the route does, and asks for what it leaves owed. The same call again is a repeat. */
  const settle = (by = worker, taxCredit = 280, exactFee = true, at?: string) => by.call("settle", { p_admin: finance, p_booking: maya.booking, p_payment: payment, p_delivered: [],
    p_tax_credit: taxCredit, p_tax_reference: "credit-1", p_reference: "partial", p_due: 1200 }, exactFee, at);
  const movements = () => w.operations.filter((o) => (o.method === "refundPayment" || o.method === "returnPlatformFee") && o.outcome.startsWith("ok")).map((o) => o.method);
  async function money() {
    const { attempt_no: _a, currency: _c, ...stored } = (await maya.stored()).payments[0] as Record<string, unknown>;
    const b = w.processor.control.balances();
    return { stored, books: await w.buddyBooks(), processor: { platform: b.platform["USD"], maya: b.recipients[maya.recipient]!["USD"] } };
  }

  it("T1 the fee that comes back is the approved one, and the booking settles", async () => {
    const first = await settle();
    assert.equal(first.state, "refund_pending", "nothing is settled until the processor confirms");
    await w.deliver(worker);
    assert.equal((await settle()).state, "reconciled");
    assert.deepEqual(await money(), SETTLED);
    w.evidence("T-named-tip", { before: { paid: 4625, service: 4000, tax: 400, tip: 225, commission: 400 }, after: await money() });
  });

  for (const [call, name] of [["refundPayment", "refund"], ["returnPlatformFee", "rest of the fee"]] as const) for (const when of ["before", "after"] as const) {
    it(`T2 the worker dies ${when} the ${name} reaches the processor, and Finance asks again`, async () => {
      w.loseReply(call, when);
      await assert.rejects(settle());
      const next = await w.worker();
      await w.deliver(next);
      // Once the dead worker can no longer be waiting for its answer (REFUND_LEASE_MS).
      await settle(next, 280, true, new Date(Date.now() + REFUND_LEASE_MS + 5_000).toISOString());
      await w.deliver(next);
      assert.equal((await settle(next)).state, "reconciled");
      assert.deepEqual(await money(), SETTLED);
      // A repeated key may be sent again; only one refund and one step of the fee took effect. The fee's key is the charge's own,
      // the same for a refund and for a lost dispute (4393).
      assert.deepEqual([...new Set(w.operations.filter((o) => /^refund|^return/.test(o.method)).map((o) => `${o.method} ${o.key.split(":").slice(2).join(":")}`))],
        [`refundPayment support_decision:req:segment/${maya.booking}`, "returnPlatformFee "]);
      assert.equal(Number(await w.one("SELECT count(*) FROM public.rent_buddy_payment_refunds")), 1);
    });
  }

  it("T3 a provider that cannot state a fee: the traveler is refunded, and the difference waits for Finance", async () => {
    await settle(worker, 280, false);
    await w.deliver(worker, undefined, false);
    for (const _ of [1, 2]) assert.equal((await settle(worker, 280, false)).state, "finance_reconciliation");
    const short = await money();
    assert.deepEqual([short.stored["refunded"], short.stored["fee_refunded"], short.processor], [3080, 532, { platform: 268, maya: 1277 }]);
    assert.deepEqual(movements(), ["refundPayment"], "asking again sends nothing");
    // Held: the month closes without paying Maya the short amount, and nothing is deducted from anybody.
    const later = new Date(Date.now() + 40 * 86_400_000).toISOString();
    const plan = async () => (await worker.call("buddy", "plan", [{ minimumByCurrency: { USD: 100 } }, new Date().toISOString().slice(0, 7)], later)).body.report;
    const held = await plan();
    assert.deepEqual(held.filter((r: { result: string }) => r.result === "planned"), [], JSON.stringify(held));
    assert.deepEqual(await money(), short);
    // Once the provider can, the same decision finishes, and the month pays exactly what Maya earned.
    await settle();
    await w.deliver(worker);
    assert.equal((await settle()).state, "reconciled");
    assert.deepEqual(await money(), SETTLED);
    assert.deepEqual((await plan()).map((r: { result: string; amountMinor: number }) => [r.result, r.amountMinor]), [["planned", 1305]]);
  });

  it("T4 the fee approved is less than the provider's proportion: no more than the approved fee ever leaves the platform", async () => {
    // The tax owner credits no tax: 28.00 back, its 2.80 commission with it. In proportion it would be floor(800 x 2800 / 4625) = 484.
    const first = await settle(worker, 0);
    assert.equal(first.state, "refund_pending");
    await w.deliver(worker);
    assert.equal((await settle(worker, 0)).state, "reconciled");
    const after = await money();
    assert.deepEqual([after.stored["refunded"], after.stored["fee_refunded"]], [2800, 280]);
    assert.deepEqual(after.books, { "processor_clearing fake USD": -1825, "user_payable maya USD": 1305, "platform_revenue portava USD": 120, "tax_withheld portava USD": 400 });
    assert.deepEqual(after.processor, { platform: 520, maya: 1305 });
  });

  it("T5 two Finance workers press together, and every event arrives twice and in reverse", async () => {
    const other = await w.worker();
    const answers = await Promise.all([settle(), settle(other), settle(), settle(other)]);
    assert.ok(answers.every((a) => a.state === "refund_pending" || a.httpStatus === 409), JSON.stringify(answers));
    await settle(); // whatever the race left undone
    const n = w.processor.control.webhooks.pending().length;
    await w.deliver(worker, { order: Array.from({ length: n }, (_, i) => n - 1 - i), duplicates: 1 });
    assert.equal((await settle(other)).state, "reconciled");
    assert.deepEqual(await money(), SETTLED);
    assert.equal(Number(await w.one("SELECT count(*) FROM public.rent_buddy_payment_refunds")), 1);
  });

  it("T6 the refund is accepted and then fails: the same decision goes out once more, and the fee is not given back twice", async () => {
    await settle();
    await w.deliver(worker);
    const [first] = await w.all<{ refund_ref: string }>("SELECT refund_ref FROM public.rent_buddy_payment_refunds");
    w.processor.control.failRefund(first!.refund_ref);
    await w.deliver(worker);
    const failed = await money();
    assert.deepEqual([failed.stored["refunded"], failed.stored["fee_refunded"], failed.processor], [0, 560, { platform: 240, maya: 4385 }], "Ana's money is back with Maya's account");
    const again = await settle();
    assert.equal(again.state, "refund_pending", JSON.stringify(again));
    await w.deliver(worker);
    assert.equal((await settle()).state, "reconciled");
    assert.deepEqual(await money(), SETTLED);
    assert.deepEqual(await w.all("SELECT state, amount_minor::int AS minor FROM public.rent_buddy_payment_refunds ORDER BY created_at"), [{ state: "failed", minor: 3080 }, { state: "succeeded", minor: 3080 }]);
  });

  /** The bank turns the review's refund down. Returns it, and what Finance is answered when it gives it up. */
  async function turnedDown() {
    const [refund] = await w.all<{ id: string; refund_ref: string }>("SELECT id, refund_ref FROM public.rent_buddy_payment_refunds");
    w.processor.control.failRefund(refund!.refund_ref);
    await w.deliver(worker);
    await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [finance]);
    return { ...refund!, giveUp: (owed: number, outside: number) => w.one<Record<string, unknown>>("SELECT public.rab_close_failed_refund($1,$2,$3,$4,'Paid by bank transfer, case 7')", [finance, refund!.id, owed, outside]) };
  }
  const listed = async (record: string) => (await w.all<Finding>(UNRESOLVED)).filter((f) => f.record === record).map((f) => [f.finding, Number(f.minor)]);
  const planned = async () => ((await worker.call("buddy", "plan", [{ minimumByCurrency: { USD: 100 } }, new Date().toISOString().slice(0, 7)], new Date(Date.now() + 40 * 86_400_000).toISOString())).body.report as Array<{ result: string; amountMinor: number }>)
    .filter((r) => r.result === "planned").map((r) => r.amountMinor);

  for (const exact of [true, false]) it(`T7 the refund fails while the review is open: it cannot be given up. Made by hand${exact ? "" : ", with the 0.28 of the fee that it did not return,"} it settles the review, and then it can`, async () => {
    await settle(worker, 280, exact);
    await w.deliver(worker, undefined, exact);
    const failed = await turnedDown();
    for (const outside of [3080, 0]) assert.deepEqual(await failed.giveUp(3080, outside), { refused: "settlement_open" });
    // An older server asked for it under a key that names no review.
    const renamed = async (from: string, to: string) => { await w.db.query("SET session_replication_role=replica"); await w.db.query("UPDATE public.rent_buddy_payment_refunds SET idempotency_key=replace(idempotency_key,$1,$2)", [from, to]); await w.db.query("RESET session_replication_role"); };
    const { idempotency_key: key } = (await w.all<{ idempotency_key: string }>("SELECT idempotency_key FROM public.rent_buddy_payment_refunds"))[0]!, older = `rab-refund:${payment}:support_decision:full`;
    await renamed(key, older);
    assert.deepEqual(await failed.giveUp(3080, 0), { refused: "settlement_open" });
    await renamed(older, key);
    assert.deepEqual([await listed(failed.id), await planned(), Number(await w.one("SELECT count(*) FROM public.rab_finance_decisions"))], [[["refund_failed_not_repeated", 3080]], [], 0], "it is still owed, listed and held");
    const { intent_ref: intentRef } = (await w.all<{ intent_ref: string }>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [payment]))[0]!;
    const intent = { intentRef, chargeModel: "direct", recipientRef: maya.recipient } as const;
    const byHand = await w.processor.refundPayment({ idempotencyKey: "by-hand", intent, amountMinor: 3080, reason: "support_decision", refundPlatformFee: false, reverseTransfer: false } as never);
    assert.equal(byHand.status, "ok", JSON.stringify(byHand));
    await w.deliver(worker);
    if (!exact) {
      assert.equal((await settle()).state, "finance_reconciliation");
      assert.deepEqual(await listed(payment), [["refund_fee_not_returned", 28]]);
      assert.equal((await w.processor.returnPlatformFee({ idempotencyKey: "fee-by-hand", intent, totalReturnedMinor: 560 } as never)).status, "ok");
      await w.deliver(worker);
    }
    assert.equal((await settle()).state, "reconciled");
    assert.deepEqual([await money(), await listed(failed.id)], [SETTLED, [["refund_failed_still_counted", 3080]]]);
    const done = await failed.giveUp(0, 0);
    assert.deepEqual([done["releasedMinor"], done["replayed"], await listed(failed.id), await planned()], [0, false, [], [1305]]);
  });

  it("T8 the refund fails after the review was settled: it can be given up like any other", async () => {
    await settle();
    await w.deliver(worker);
    assert.equal((await settle()).state, "reconciled");
    const failed = await turnedDown();
    assert.deepEqual([await listed(failed.id), await planned()], [[["refund_failed_not_repeated", 3080]], []]);
    assert.equal((await failed.giveUp(3080, 3080))["releasedMinor"], 3080);
    // Where Finance confirms bank transfers (the draft rabDuplicateDecisionsProposal), one that is only entered stays on the list.
    const confirms = await w.one<string | null>("SELECT to_regprocedure('public.rab_confirm_transfer(uuid,uuid,bigint,text,text,date,text)')::text");
    assert.deepEqual([await listed(failed.id), await planned()], [confirms ? [["transfer_not_confirmed", 3080]] : [], [4385]]);
    if (!confirms) return;
    const sent = await w.one<Record<string, unknown>>("SELECT public.rab_confirm_transfer($1,$2,3080,'USD','REVIEW-CASE-7',(now() AT TIME ZONE 'UTC')::date,'Arrived at her bank')", [finance, failed.id]);
    assert.deepEqual([sent["confirmedMinor"], await listed(failed.id)], [3080, []]);
    // Maya keeps what she keeps when the refund goes through. This worker does not know of transfers, so the database lets no payout leave with the old amount.
    const kept = await w.one<number>("SELECT public.rab_kept_for_transfers($1)::int", [payment]), [plan] = await w.all<{ id: string }>("SELECT id FROM public.rent_buddy_monthly_payouts");
    const left = (await worker.call("buddy", "execute", [[plan!.id]], new Date(Date.now() + 40 * 86_400_000).toISOString())).body;
    assert.deepEqual([4385 - kept, (left.results as Array<{ result: string }>)[0]!.result, await w.all("SELECT state, payout_ref FROM public.rent_buddy_monthly_payouts")], [SETTLED.processor.maya, "transfer_not_counted", [{ state: "planned", payout_ref: null }]]);
  });
});
