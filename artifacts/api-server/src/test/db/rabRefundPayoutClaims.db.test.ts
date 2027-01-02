/**
 * rabRefundPayoutClaims.db.test.ts — the review follow-up of 2026-12-16 (Independent A to D, rentBuddyPaymentSlice),
 * on the real migrated schema, with every step taken by an independent worker process (paidChangeWorld.ts).
 *
 *   Ana pays Maya USD 44.00 = 40.00 service + 4.00 tax. Commission is 4.00, so 36.00 is Maya's to be paid out.
 *
 * A worker holds nothing: it reaches the database through the real supabase-js client and the production store, and
 * the processor lives in the parent. A worker is paused INSIDE a step by a table lock held from the test's own
 * connection: its write waits on the lock while every read goes on, which is "paused just before it writes".
 *
 *   A1 the review's case: a refund reads the charge with no payout and waits at its insert; a payout is planned and
 *      sent meanwhile. Recorded, the refund looks again, sees the payout and stops: closed as refused, unsent.
 *   A2 the other order: a payout waits at its claim while a refund is recorded and goes; the payout looks again and stays.
 *   A3 a refund worker dies once its refund is claimed and before the processor hears of it: the payout waits, and the
 *      next worker sends the refund once.
 *   A4 a payout worker dies once its payout is claimed: refunds and holds wait, and the next worker keeps the funds reserved.
 *   A5 the processor rejects the payout: its charge is released and the refund goes.
 *   A8 a refund was made and its answer lost, and the retry is refused for the API key: it stays open and the payout waits.
 *   A9 the same for two workers at once: the first is refused while the second's request is taken and its answer lost.
 *   A10 the second worker's success is recorded before the first is refused: it stands.
 *   A11 two workers press at once, and while the first still waits for its answer: one request reaches the processor.
 *      When that one is refused the refund is closed, not left open by the second press.
 *   B1 the processor took the payout and the answer was lost: a hold is refused and the row unchanged; the next worker
 *      records the processor's own payout, and the month is paid once.
 *   B2 a payout never sent is held, skipped, released and paid.
 *   B3 a hold and a dispatch queued on the same row, in both orders: exactly one of them wins.
 *   C1 a refund claimed and never sent, asked again for another amount: refused, its record and the processor untouched.
 *      Asked exactly again, it goes once for the recorded amount; a new decision under a new key goes as any other.
 *   C2 two presses with one key and two amounts reach the insert together: one is recorded and sent, the other refused.
 *   D1 an exact retry after the refund is booked (events reordered and duplicated), after a full refund, and after a
 *      lost dispute reversed the charge: the recorded refund is answered and nothing is sent.
 *
 * Synthetic people and integer minor units. No provider, target or shared database is touched. Skips without
 * LOCAL_DB_URL exactly as the other db tests do. PAID_CHANGE_EVIDENCE names a folder for the before/after records.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { REFUND_LEASE_MS } from "../../services/payments/bookingPayments/refunds.ts";
import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, WorkerGone, type World } from "./paidChangeWorld.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
type Buddy = Awaited<ReturnType<World["buddyBooking"]>>;
type Json = Record<string, any>;

const POLICY = { minimumByCurrency: { USD: 100 } };

describe("a Buddy refund and payout claim the same charge (review follow-up A–D)", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker, maya: Buddy, start: Json | null = null;
  const period = () => new Date().toISOString().slice(0, 7);
  const later = () => new Date(Date.now() + 40 * 86_400_000).toISOString();

  beforeEach(async () => {
    w = await paidChangeWorld();
    worker = await w.worker();
    await w.db.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('rent_buddy_enabled',true),('payment_ledger_reads_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
    maya = await w.buddyBooking(worker, "maya", "ana", { service: 4000 });
    assert.equal((await maya.checkout(worker, 4400)).httpStatus, 201);
    await maya.confirm(worker);
    await w.deliver(worker);
    // Completed, and its dispute window closed: what a payout needs.
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='completed', completed_at=now(), dispute_window_expires_at=now() WHERE id=$1", [maya.booking]);
    start = await records();
  });
  // Every case's records at its start and as it ended, written even when the case fails: run against code without the
  // fix, this is what that code did. The processor's refunds are listed as it saw them; payouts are in its balances.
  afterEach(async (t) => {
    try {
      if (w && start) {
        const end = await records().catch(() => null);
        w.evidence(`records-${t.name.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 72)}`, { case: t.name, start, end, refundCalls: w.operations.filter((o) => o.method === "refundPayment") });
      }
    } finally { start = null; await w?.close(); }
  });

  /** Support decides a refund of `amountMinor` under `requestKey`. */
  const back = (by: Worker, amountMinor: number, requestKey = "refund", b = maya, at?: string) =>
    b.refund(by, { trigger: "support_decision", amountMinor, requestKey, actorUserId: w.id.admin, actorIsAdmin: true }, at);
  /** The same decision asked again once whoever sent it can no longer be waiting (REFUND_LEASE_MS in refunds.ts). */
  const backLater = (by: Worker, amountMinor: number, requestKey = "refund", leases = 1) =>
    back(by, amountMinor, requestKey, maya, new Date(Date.now() + leases * (REFUND_LEASE_MS + 5_000)).toISOString());
  const plan = (by: Worker) => by.call("buddy", "plan", [POLICY, period()], later());
  const send = async (by: Worker, id: string) => (await by.call("buddy", "execute", [[id]], later())).body.results[0].result as string;
  const hold = (by: Worker, id: string, action: "hold" | "release" = "hold") =>
    by.call("buddy", "hold", [{ payoutId: id, action, reason: action === "hold" ? "independent review" : "review finished", actorUserId: w.id.admin }], later());
  async function planned(by = worker): Promise<string> {
    const [line] = (await plan(by)).body.report;
    assert.deepEqual([line.result, line.amountMinor], ["planned", 3600]);
    return String(line.payoutId);
  }
  const refundsSent = () => w.operations.filter((o) => o.method === "refundPayment");

  /**
   * The test's own connection takes `table` in SHARE mode, or only its row `id` FOR UPDATE: writes to it wait, reads
   * go on. Writers queued on one row are let through in the order they arrived; writers queued on a table all at once.
   */
  async function pause(table: string, id?: string) {
    await w.db.query("BEGIN");
    if (id) await w.db.query(`SELECT 1 FROM public.${table} WHERE id=$1 FOR UPDATE`, [id]);
    else await w.db.query(`LOCK TABLE public.${table} IN SHARE MODE`);
    return {
      /** Until `n` writes are waiting on it. */
      async waiting(n: number) {
        for (let i = 0; ; i++) {
          await w.db.query("SELECT pg_stat_clear_snapshot()"); // the view is otherwise read once per transaction
          const waiting = Number(await w.one("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>pg_backend_pid()"));
          if (waiting >= n) return;
          assert.ok(i < 400, `${n} write(s) reach the paused ${table}`);
          await new Promise((r) => setTimeout(r, 25));
        }
      },
      resume: () => w.db.query("COMMIT"),
    };
  }

  /** This booking's payment, refund and payout rows, its journal, and what the processor holds and was asked. */
  async function records() {
    return {
      payments: await w.all(`SELECT state, amount_captured_minor::int AS captured, amount_refunded_minor::int AS refunded, platform_fee_collected_minor::int AS fee,
        platform_fee_refunded_minor::int AS fee_refunded, payout_id IS NOT NULL AS in_payout FROM public.rent_buddy_booking_payments WHERE booking_id=$1 ORDER BY attempt_no`, [maya.booking]),
      refunds: await w.all(`SELECT r.state, r.amount_minor::int AS amount, r.refund_ref IS NOT NULL AS with_processor, r.requested_by_role AS role, r.refund_platform_fee AS fee_back
        FROM public.rent_buddy_payment_refunds r JOIN public.rent_buddy_booking_payments p ON p.id=r.booking_payment_id WHERE p.booking_id=$1 ORDER BY r.created_at, r.id`, [maya.booking]),
      payouts: await w.all(`SELECT state, amount_minor::int AS amount, payout_ref IS NOT NULL AS with_processor, failure_code, held_by IS NOT NULL AS held
        FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 ORDER BY created_at, id`, [maya.recipient]),
      journal: await w.buddyBooks(),
      processor: { balances: w.processor.control.balances(), refundsAsked: refundsSent().length },
    };
  }
  const payoutRow = async (id: string) => (await w.all("SELECT to_jsonb(p) AS r FROM public.rent_buddy_monthly_payouts p WHERE id=$1", [id]))[0]!["r"] as Json;
  const refundRow = async () => (await w.all(`SELECT to_jsonb(r) AS r FROM public.rent_buddy_payment_refunds r JOIN public.rent_buddy_booking_payments p ON p.id=r.booking_payment_id WHERE p.booking_id=$1`, [maya.booking])).map((x) => x["r"] as Json);
  /** Every queued processor event, handed out now and kept: [the payout refs they name, a function that delivers them]. */
  function queued() {
    const events = w.processor.control.webhooks.deliver();
    const refs = [...new Set(events.map((d) => JSON.parse(d.rawBody).data).filter((d) => d.kind === "payout").map((d) => d.payout.payoutRef as string))];
    return { refs, deliver: async (by: Worker) => { for (const d of events) await by.call("webhook", d); } };
  }
  async function paidOut(by: Worker, id: string) {
    for (let n = 0; n < 6 && (await payoutRow(id)).state !== "paid"; n++) { w.processor.control.advancePayout(String((await payoutRow(id)).payout_ref)); await w.deliver(by); }
    return (await payoutRow(id)).state;
  }

  it("A1 a refund paused before its insert while a payout is planned and sent: it looks again, stops, and stays visible and unsent", async () => {
    const refunder = await w.worker(), payer = await w.worker();
    const before = await records();
    const lock = await pause("rent_buddy_payment_refunds");
    const refund = back(refunder, 1100);
    await lock.waiting(1);
    // The refund has read the charge, with no payout, and waits at its insert. The month is planned and sent meanwhile.
    const id = await planned(payer);
    assert.equal(await send(payer, id), "requested");
    await lock.resume();
    const answer = await refund;
    assert.deepEqual([answer.httpStatus, answer.body.error], [409, "prior_payout_review"]);
    const again = await back(await w.worker(), 1100);
    assert.deepEqual([again.httpStatus, again.body.error], [409, "prior_payout_review"]);
    const after = await records();
    assert.deepEqual([after.refunds, after.payouts.map((p: Json) => [p.state, p.with_processor]), after.processor.refundsAsked],
      [[{ state: "refused", amount: 1100, with_processor: false, role: "admin", fee_back: true }], [["requested", true]], 0]);
    assert.equal(await paidOut(payer, id), "paid");
    const paid = await records();
    assert.deepEqual([paid.processor.balances.paidOut, paid.journal], [{ USD: 3600 },
      { "processor_clearing fake USD": -4400, "user_payable maya USD": 3600, "platform_revenue portava USD": 400, "tax_withheld portava USD": 400 }]);
    w.evidence("A1-refund-paused-before-insert", { before, refundAnswer: answer, retryAnswer: again, afterPayoutSent: after, afterPayoutPaid: paid });
  });

  it("A2 a payout paused at its claim while a refund is recorded and sent: the payout looks again and is not sent", async () => {
    const id = await planned();
    const refunder = await w.worker(), payer = await w.worker();
    const before = await records();
    const lock = await pause("rent_buddy_monthly_payouts");
    const sending = send(payer, id);
    await lock.waiting(1);
    const answer = await back(refunder, 1100);
    assert.equal(answer.httpStatus, 202, JSON.stringify(answer.body));
    await lock.resume();
    assert.equal(await sending, "refund_pending");
    // The worker knows it stopped before dispatch, so it clears its own marker.
    const stopped = await records();
    assert.deepEqual([stopped.payouts, stopped.processor.refundsAsked], [[{ state: "planned", amount: 3600, with_processor: false, failure_code: null, held: false }], 1]);
    await w.deliver(refunder);
    assert.equal(await send(await w.worker(), id), "payments_changed");
    const after = await records();
    assert.deepEqual([after.processor.balances.paidOut, after.payments[0].refunded, after.refunds.map((r: Json) => r.state)], [{}, 1100, ["succeeded"]]);
    w.evidence("A2-payout-paused-at-claim", { before, refundAnswer: answer, payoutStopped: stopped, after });
  });

  it("A3 a refund worker dies after claiming its refund and before the processor hears of it: the payout waits, the next worker sends it once", async () => {
    const id = await planned();
    w.loseReply("refundPayment", "before");
    await assert.rejects(back(worker, 1100), WorkerGone);
    const next = await w.worker();
    const dead = await records();
    assert.deepEqual([dead.refunds, dead.processor.refundsAsked], [[{ state: "pending", amount: 1100, with_processor: false, role: "admin", fee_back: true }], 0]);
    assert.equal(await send(next, id), "refund_pending");
    const early = await back(next, 1100);
    assert.deepEqual([early.httpStatus, early.body.error, refundsSent().length], [409, "refund_in_progress", 0], "its sender may still be at it");
    const answer = await backLater(next, 1100);
    assert.deepEqual([answer.httpStatus, refundsSent().length], [202, 1]);
    await w.deliver(next);
    assert.equal(await send(next, id), "payments_changed");
    const after = await records();
    assert.deepEqual([after.processor.balances.paidOut, after.payments[0].refunded, after.payouts[0].state], [{}, 1100, "carried_forward"]);
    w.evidence("A3-refund-worker-died", { afterDeath: dead, refundAnswer: answer, after });
  });

  it("A4 a payout worker dies after claiming its payout: refunds and holds wait, the next worker keeps the month reserved", async () => {
    const id = await planned();
    w.loseReply("requestPayout", "before");
    await assert.rejects(send(worker, id), WorkerGone);
    const next = await w.worker();
    const dead = await records();
    assert.deepEqual(dead.payouts, [{ state: "planned", amount: 3600, with_processor: false, failure_code: "no_answer_recorded", held: false }]);
    const refund = await back(next, 1100), held = await hold(next, id);
    assert.deepEqual([refund.httpStatus, refund.body.error, held.httpStatus, held.body.error], [409, "prior_payout_review", 409, "payout_outcome_unknown"]);
    assert.deepEqual(await records(), dead, "nothing changed");
    assert.equal(await send(next, id), "outcome_unknown");
    const after = await records();
    assert.deepEqual(after, dead);
    w.evidence("A4-payout-worker-died", { afterDeath: dead, refundAnswer: refund, holdAnswer: held, after });
  });

  it("A5 a payout the processor rejects releases its charge, and the refund then goes", async () => {
    const id = await planned();
    w.processor.control.script.failNextPayout("at_request");
    assert.equal(await send(worker, id), "failed:payout_rejected");
    const answer = await back(worker, 1100);
    const after = await records();
    assert.deepEqual([answer.httpStatus, after.payouts[0].state, after.payments[0].in_payout, after.processor.refundsAsked, after.processor.balances.paidOut], [202, "failed", false, 1, {}]);
    w.evidence("A5-payout-rejected", { refundAnswer: answer, after });
  });

  it("A6 a payout accepted and then failed in transit, its events reordered and twice: the charge is released and the refund goes", async () => {
    const id = await planned();
    w.processor.control.script.failNextPayout("after_instruction");
    assert.equal(await send(worker, id), "requested");
    const ref = String((await payoutRow(id)).payout_ref);
    const early = await back(worker, 1100);
    assert.deepEqual([early.httpStatus, early.body.error, refundsSent().length], [409, "prior_payout_review", 0]);
    w.processor.control.advancePayout(ref);
    w.processor.control.advancePayout(ref);
    await w.deliver(worker, { order: w.processor.control.webhooks.pending().map((e) => e.index).reverse(), duplicates: 1 });
    const failed = await records();
    assert.deepEqual([failed.payouts.map((p: Json) => p.state), failed.payments[0].in_payout, failed.processor.balances.paidOut], [["failed"], false, {}]);
    // The early refusal recorded the request as refused; asked again, the same decision goes, once.
    const answer = await back(worker, 1100);
    assert.deepEqual([answer.httpStatus, refundsSent().length], [202, 1]);
    await w.deliver(worker, { duplicates: 1 });
    const after = await records();
    assert.deepEqual([after.payments[0].refunded, after.refunds.map((r: Json) => r.state)], [1100, ["succeeded"]]);
    w.evidence("A6-payout-failed-in-transit", { earlyRefusal: early, failed, refundAnswer: answer, after });
  });

  it("A7 a refund whose processor call fails is kept as maybe-sent: the payout waits, and the exact retry sends it once", async () => {
    const id = await planned();
    w.processor.control.script.failNextOperation("refundPayment", "provider_unreachable");
    const unanswered = await back(worker, 1100);
    assert.equal(unanswered.httpStatus, 503, JSON.stringify(unanswered.body));
    const kept = await records();
    assert.deepEqual(kept.refunds.map((r: Json) => [r.state, r.with_processor]), [["pending", false]]);
    assert.equal(await send(worker, id), "refund_pending");
    const again = await backLater(await w.worker(), 1100);
    assert.equal(again.httpStatus, 202, JSON.stringify(again.body));
    await w.deliver(worker);
    const after = await records();
    assert.deepEqual([w.operations.filter((o) => o.method === "refundPayment").map((o) => o.outcome), after.payments[0].refunded, after.processor.balances.paidOut],
      [["unavailable:provider_unreachable", "ok:succeeded"], 1100, {}]);
    w.evidence("A7-refund-unanswered", { unanswered, kept, retry: again, after });
  });

  const keyRefused = { status: "failed", provider: "fake", reason: "provider_error", retriable: false, detail: "the key was refused" };

  it("A8 a refund that was made and whose answer was lost, asked again and refused for the API key: the payout waits until it is known", async () => {
    const id = await planned();
    const doomed = await w.worker();
    w.loseReply("refundPayment", "after");
    await assert.rejects(back(doomed, 1100), WorkerGone);
    w.distort((method, real) => method === "refundPayment" ? keyRefused : real);
    let refused: Json;
    try { refused = await backLater(worker, 1100); } finally { w.distort(null); }
    assert.deepEqual([refused.httpStatus, refused.body.error, refused.body.unresolved], [503, "refund_failed", "refund_outcome_unknown"]);
    const open = await records();
    assert.deepEqual([open.refunds.map((r: Json) => [r.state, r.with_processor]), await send(worker, id)], [[["pending", false]], "refund_pending"]);
    const again = await backLater(await w.worker(), 1100, "refund", 2);
    assert.equal(again.httpStatus, 202, JSON.stringify(again.body));
    await w.deliver(worker);
    const after = await records();
    assert.deepEqual([after.payments[0].refunded, after.refunds.map((r: Json) => [r.state, r.with_processor]), after.processor.balances.paidOut], [1100, [["succeeded", true]], {}]);
    w.evidence("A8-refund-lost-then-refused", { refused, open, retry: again, after });
  });

  it("A9 a refund refused for a worker slower than its lease while another worker's request for it is taken: it stays open, and the payout waits", async () => {
    const id = await planned();
    const first = await w.worker(), second = await w.worker();
    const held = w.stall("refundPayment");
    const refusing = back(first, 1100);
    await held.arrived;
    w.loseReply("refundPayment", "after");
    await assert.rejects(backLater(second, 1100), WorkerGone);
    w.distort((method, real) => method === "refundPayment" ? keyRefused : real);
    held.release();
    let refused: Json;
    try { refused = await refusing; } finally { w.distort(null); }
    assert.deepEqual([refused.httpStatus, refused.body.unresolved], [503, "refund_outcome_unknown"]);
    const open = await records();
    assert.deepEqual([open.refunds.map((r: Json) => [r.state, r.with_processor]), await send(worker, id)], [[["pending", false]], "refund_pending"]);
    await w.deliver(worker);
    const after = await records();
    assert.deepEqual([after.payments[0].refunded, after.refunds.map((r: Json) => [r.state, r.with_processor])], [1100, [["succeeded", true]]], "the provider's event says it was made");
    w.evidence("A9-refund-refused-beside-taken", { refused, open, after });
  });

  it("A10 a refund refused for a worker slower than its lease after another worker's success was recorded: the success stands", async () => {
    await planned();
    const first = await w.worker(), second = await w.worker();
    const held = w.stall("refundPayment");
    const refusing = back(first, 1100);
    await held.arrived;
    const taken = await backLater(second, 1100);
    const recorded = await records();
    assert.deepEqual([taken.httpStatus, recorded.refunds.map((r: Json) => [r.state, r.with_processor])], [202, [["succeeded", true]]]);
    w.distort((method, real) => method === "refundPayment" ? keyRefused : real);
    held.release();
    let refused: Json;
    try { refused = await refusing; } finally { w.distort(null); }
    assert.deepEqual([refused.httpStatus, refused.body.state, refused.body.replayed], [202, "succeeded", true], "answered from the row as it is");
    const after = await records();
    assert.deepEqual(after.refunds, recorded.refunds);
    w.evidence("A10-refund-refused-after-recorded", { taken, refused, after });
  });

  it("A11 pressed twice at the same moment by two workers: the processor is asked once, and a refusal closes the refund", async () => {
    const first = await w.worker(), second = await w.worker();
    const held = w.stall("refundPayment");
    const waiting = back(first, 1100);
    await held.arrived;
    const open = await refundRow();
    const presses = await Promise.all([back(second, 1100), back(worker, 1100), back(second, 1100)]);
    assert.deepEqual(presses.map((p) => [p.httpStatus, p.body.error]), Array(3).fill([409, "refund_in_progress"]));
    assert.deepEqual([await refundRow(), refundsSent().length], [open, 0], "they wrote nothing and sent nothing");
    w.distort((method, real) => method === "refundPayment" ? keyRefused : real);
    held.release();
    let refused: Json;
    try { refused = await waiting; } finally { w.distort(null); }
    const after = await records();
    assert.deepEqual([refused.httpStatus, after.refunds.map((r: Json) => r.state), refundsSent().length], [422, ["refused"], 1]);
    w.evidence("A11-second-press", { presses, refused, after });
  });

  it("A12 two refunds of one payment at the same moment, by two workers and from the same screen: both are recorded, and at most one goes out", async () => {
    const paymentId = await w.one<string>("SELECT id FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [maya.booking]), other = await w.worker();
    const press = (by: Worker, requestKey: string) => by.call("buddy", "refund", [{ bookingId: maya.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey, paymentId, seenRemainingMinor: 4400, byPerson: { seenFailedRefundIds: [] } }]);
    const held = await pause("rent_buddy_payment_refunds");
    const both = [press(worker, "screen-one"), press(other, "screen-two")];
    await held.waiting(2);
    await held.resume();
    const answers = await Promise.all(both), sent = refundsSent().length;
    await w.deliver(worker);
    const after = await records(), went = answers.filter((a) => a.httpStatus < 300).length;
    assert.equal(after.refunds.length, 2, "premise: neither saw the other before it was recorded");
    assert.deepEqual([went <= 1, sent, after.payments[0]!["refunded"], answers.filter((a) => a.httpStatus >= 300).every((a) => a.httpStatus === 409)], [true, went, 1100 * went, true], JSON.stringify(answers.map((a) => a.body)));
    w.evidence("A12-two-refunds-at-once", { answers, after });
  });

  it("B1 the processor took the payout and its answer was lost: a hold is refused, then the next worker records the processor's own payout", async () => {
    const id = await planned();
    w.loseReply("requestPayout", "after");
    await assert.rejects(send(worker, id), WorkerGone);
    const next = await w.worker();
    const { refs, deliver } = queued();
    assert.equal(refs.length, 1, "the processor made one payout");
    const lost = await payoutRow(id);
    const held = await hold(next, id);
    assert.deepEqual([held.httpStatus, held.body.error, held.body.state, held.body.failureCode], [409, "payout_outcome_unknown", "planned", "no_answer_recorded"]);
    assert.deepEqual(await payoutRow(id), lost, "the row is unchanged");
    assert.equal(await send(next, id), "outcome_unknown");
    await deliver(next);
    assert.equal((await payoutRow(id)).payout_ref, refs[0], "the processor's own payout is kept");
    const late = await hold(next, id);
    assert.deepEqual([late.httpStatus, late.body.error], [409, "payout_not_in_state"]);
    assert.equal(await paidOut(next, id), "paid");
    const after = await records();
    assert.deepEqual(after.processor.balances.paidOut, { USD: 3600 });
    w.evidence("B1-payout-answer-lost", { lost, holdAnswer: held, lateHoldAnswer: late, after });
  });

  it("B2 a payout never sent is held, skipped, released and paid", async () => {
    const id = await planned();
    const held = await hold(worker, id);
    assert.deepEqual([held.httpStatus, held.body.state], [200, "held"]);
    assert.equal(await send(worker, id), "skipped_held");
    assert.equal((await hold(worker, id, "release")).httpStatus, 200);
    assert.equal(await send(worker, id), "requested");
    assert.equal(await paidOut(worker, id), "paid");
    const row = await payoutRow(id);
    assert.deepEqual([row.held_by, row.released_by, w.processor.control.balances().paidOut], [w.id.admin, w.id.admin, { USD: 3600 }]);
  });

  for (const first of ["dispatch", "hold"] as const) {
    it(`B3 a hold and a dispatch queued on the same payout, the ${first} first: exactly one wins`, async () => {
      const id = await planned();
      const payer = await w.worker(), holder = await w.worker();
      const lock = await pause("rent_buddy_monthly_payouts", id);
      const dispatching = first === "dispatch" ? send(payer, id) : null;
      const holding = first === "hold" ? hold(holder, id) : null;
      await lock.waiting(1);
      const second = first === "dispatch" ? hold(holder, id) : send(payer, id);
      await lock.waiting(2);
      await lock.resume();
      const [result, held] = first === "dispatch" ? [await dispatching!, await second as Json] : [await second as string, await holding!];
      const row = await payoutRow(id);
      if (first === "dispatch") {
        assert.deepEqual([result, held.httpStatus, row.state], ["requested", 409, "requested"]);
        assert.ok(["payout_outcome_unknown", "payout_not_in_state"].includes(held.body.error), JSON.stringify(held.body));
      } else {
        assert.deepEqual([result, held.httpStatus, row.state, row.failure_code, queued().refs], ["changed_concurrently", 200, "held", null, []]);
      }
      w.evidence(`B3-${first}-first`, { dispatch: result, hold: held, payout: await records() });
    });
  }

  it("C1 a refund claimed and never sent, asked again for another amount, is refused and left as it was; asked exactly, it goes once", async () => {
    w.loseReply("refundPayment", "before");
    await assert.rejects(back(worker, 1100, "one"), WorkerGone);
    const next = await w.worker();
    const recorded = await refundRow();
    const changed = await back(next, 2200, "one");
    assert.deepEqual([changed.httpStatus, changed.body.error, changed.body.changed], [409, "refund_terms_changed", ["amount"]]);
    assert.deepEqual([await refundRow(), refundsSent().length], [recorded, 0], "the record and the processor are untouched");
    const exact = await backLater(next, 1100, "one");
    assert.deepEqual([exact.httpStatus, exact.body.amount, refundsSent().length], [202, { amountMinor: 1100, currency: "USD" }, 1]);
    await w.deliver(next);
    const fresh = await back(next, 2200, "two");
    assert.equal(fresh.httpStatus, 202, JSON.stringify(fresh.body));
    await w.deliver(next);
    const after = await records();
    assert.deepEqual([after.payments[0].refunded, after.refunds.map((r: Json) => [r.state, r.amount]), after.processor.refundsAsked], [3300, [["succeeded", 1100], ["succeeded", 2200]], 2]);
    w.evidence("C1-changed-amount", { recorded, changedAnswer: changed, exactAnswer: exact, newDecision: fresh, after });
  });

  it("C2 two presses with one key and two amounts reach the insert together: one is recorded and sent, the other refused", async () => {
    const one = await w.worker(), two = await w.worker();
    const lock = await pause("rent_buddy_payment_refunds");
    const presses = [back(one, 1100, "same"), back(two, 2200, "same")];
    await lock.waiting(2);
    await lock.resume();
    const answers = await Promise.all(presses);
    const won = answers.find((a) => a.httpStatus === 202), lost = answers.find((a) => a.httpStatus !== 202);
    assert.ok(won && lost, JSON.stringify(answers));
    assert.deepEqual([lost.httpStatus, lost.body.error, lost.body.changed], [409, "refund_terms_changed", ["amount"]]);
    await w.deliver(one);
    const after = await records();
    assert.deepEqual([after.refunds.map((r: Json) => r.amount), after.payments[0].refunded, after.processor.refundsAsked], [[won.body.amount.amountMinor], won.body.amount.amountMinor, 1]);
    w.evidence("C2-insert-conflict", { answers, after });
  });

  it("D1 an exact retry after the refund is booked, after a full refund, and after a lost dispute: the recorded refund, and nothing sent", async () => {
    const first = await back(worker, 3080, "d");
    assert.equal(first.httpStatus, 202);
    await w.deliver(worker, { order: w.processor.control.webhooks.pending().map((e) => e.index).reverse(), duplicates: 1 });
    const next = await w.worker();
    const again = await back(next, 3080, "d");
    assert.deepEqual([again.httpStatus, again.body.refundId, again.body.replayed, refundsSent().length], [202, first.body.refundId, true, 1]);

    const rest = () => maya.refund(next, { trigger: "service_unavailable", actorUserId: w.id.admin, actorIsAdmin: true });
    const full = await rest();
    assert.equal(full.httpStatus, 202, JSON.stringify(full.body));
    await w.deliver(next);
    const fullAgain = await rest();
    assert.deepEqual([fullAgain.httpStatus, fullAgain.body.refundId, fullAgain.body.state, fullAgain.body.replayed, refundsSent().length], [200, full.body.refundId, "succeeded", true, 2]); // settled in full: a final receipt

    const noa = await w.buddyBooking(worker, "noa", "ana", { service: 2000 });
    assert.equal((await noa.checkout(worker, 2200)).httpStatus, 201);
    await noa.confirm(worker);
    await w.deliver(worker);
    const part = await back(next, 1100, "n", noa);
    await w.deliver(next);
    const [{ intent_ref }] = await w.all<{ intent_ref: string }>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [noa.booking]);
    const d = w.processor.control.openDispute(intent_ref, "fraudulent");
    w.processor.control.resolveDispute(d.disputeRef, "lost");
    await w.deliver(next, { order: w.processor.control.webhooks.pending().map((e) => e.index).reverse(), duplicates: 1 });
    assert.equal(await w.one("SELECT state FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [noa.booking]), "reversed");
    const reversedAgain = await back(await w.worker(), 1100, "n", noa);
    assert.deepEqual([reversedAgain.httpStatus, reversedAgain.body.refundId, refundsSent().length], [202, part.body.refundId, 3]);
    w.evidence("D1-exact-retries", { partial: { first, again }, full: { full, fullAgain }, reversed: { part, reversedAgain }, maya: await records() });
  });
});
