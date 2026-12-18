/**
 * rabPayoutReceipts.db.test.ts — what a Buddy payout's provider reports leave behind when they arrive twice, out of
 * order, around a worker that stops half-way, or around a dispute that is lost while the payout is on its way.
 *
 *   Ana pays a Buddy USD 44.00 = 40.00 service + 4.00 tax. Commission is 4.00, so 36.00 is the Buddy's to be paid out.
 *   A lost dispute takes back the whole 44.00.
 *
 * Every step is taken by a separate worker process (paidChangeWorld.ts) against the migrated schema; the processor lives
 * in the parent. A worker is stopped INSIDE a step by holding the row it is about to write and killing it there, so what
 * survives is exactly what it had committed. Amounts are asserted from the journal and from the processor's own books,
 * never from the worker's answer.
 *
 *   P1 paid, heard twice and before the report that came first: one posting
 *   P2 the worker stops before "paid" is recorded, while it is being booked, or before its event is marked done: the next
 *      delivery finishes it, with one posting
 *   P3 the same stops, and the bank sends the money back before anyone hears "paid" again
 *   P4 a paid payout the provider later reports failed (Stripe never says "returned"): reversed once, owed again, paid once
 *   P5 the worker stops after a payout is recorded failed and before its charges are let go: the next delivery lets them go
 *   P6 a late report about a failed payout does not touch charges that are already in another payout
 *   P7 a dispute lost while the payout is on its way, in both orders: the loss is booked once, the provider's "paid" is
 *      recorded and booked once, and both orders leave the same debt
 *   P8 the same, and the bank sends the payout back: the two orders end in the same books
 *   P9 a dispute lost after the payout was paid: one chargeback, the payout and the booking untouched
 *      and the same when the worker stops after the loss is booked, before or after the provider's event is marked done
 *   P10 the answer to a payout was lost and then its charge was: the payout is named as unknown, never sent again, and the
 *      provider's own event settles it
 *   P11 the same, found again after the provider may have forgotten the request: not asked again, nothing released
 *   P12 four workers deliver a loss and a paid payout at once, twice each, beside two that run the payout again
 *   P13 "paid" reported after the payout was recorded failed and its charge was planned again: refused and kept, never
 *      merged into either payout
 *   P14 one worker is booking "paid" while another hears "failed" and finds nothing booked: the first one sees it and
 *      reverses its own posting
 *   P15 what the worker before this change could leave, with its events already marked done: a booking the row does not say,
 *      a failed payout still booked and still holding its charge. The next delivery, or running the payout again, settles it
 *   P16 a payout booking that Finance has already reversed by hand is not reversed a second time, and a correction that
 *      leaves the journal wrong is named and left alone
 *   P17 a request the provider rate-limits was never taken: the payout reads as unsent again and is sent once later, also
 *      when a second worker came by while the first one's request was open
 *   P18 two plans at once, of two months and of one: a charge stays in the payout that tied it first, the other plan is
 *      taken back, and the month is paid once. What a planner that died while taking its plan back left is named and let go
 *
 * Synthetic people and integer minor units. No provider, target or shared database is touched. Skips without
 * LOCAL_DB_URL exactly as the other db tests do. PAID_CHANGE_EVIDENCE names a folder for the before/after records.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { WebhookDelivery } from "../../services/payments/PaymentProvider.ts";
import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, WorkerGone, type World } from "./paidChangeWorld.ts";
import { UNRESOLVED, pause, reversalSql } from "../helpers/disputeFixture.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
type Buddy = Awaited<ReturnType<World["buddyBooking"]>>;
type Json = Record<string, any>;

const POLICY = { minimumByCurrency: { USD: 100 } };
const NET = 3600, CHARGE = 4400;

describe("a Buddy payout's reports and a lost dispute, over real restarts", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker;
  const month = (n: number) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 15)).toISOString(); };
  const period = (n = 0) => month(n).slice(0, 7);

  before(async () => {
    w = await paidChangeWorld();
    worker = await w.worker();
    await w.db.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('rent_buddy_enabled',true),('payment_ledger_reads_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
  });
  after(async () => { await w?.close(); });

  /** A Buddy whose one booking is paid, completed and past its dispute window: what a payout needs. */
  async function earned(name: string): Promise<Buddy & { name: string }> {
    const b = await w.buddyBooking(worker, name, "ana", { service: 4000 });
    assert.equal((await b.checkout(worker, CHARGE)).httpStatus, 201);
    await b.confirm(worker);
    await w.deliver(worker);
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='completed', completed_at=now(), dispute_window_expires_at=now() WHERE id=$1", [b.booking]);
    return Object.assign(b, { name });
  }
  /** Plan month `n` (0 = this one) from the month after it, and name this Buddy's planned payout, or null. */
  async function plan(b: Buddy, n = 0, by = worker): Promise<string | null> {
    assert.equal((await by.call("buddy", "plan", [POLICY, period(n)], month(n + 1))).httpStatus, 200);
    return (await w.all<{ id: string }>("SELECT id FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND period=$2 AND state='planned'", [b.recipient, period(n)]))[0]?.id ?? null;
  }
  const run = async (id: string, by = worker, n = 0): Promise<Json> => (await by.call("buddy", "execute", [[id]], month(n + 1))).body.results[0];
  async function sent(b: Buddy, n = 0): Promise<string> {
    const id = await plan(b, n);
    assert.ok(id, "a payout is planned");
    assert.equal((await run(id, worker, n)).result, "requested");
    await w.deliver(worker);
    return id;
  }
  const payout = async (id: string) => (await w.all("SELECT state, failure_code, payout_ref, last_snapshot->>'state' AS reported FROM public.rent_buddy_monthly_payouts WHERE id=$1", [id]))[0]! as Json;
  const charge = async (b: Buddy) => (await w.all("SELECT id, state, payout_id, intent_ref FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [b.booking]))[0]! as Json;
  /** The booking as the two people agreed it, complete: a dispute and a payout may not change it. */
  const agreed = (b: Buddy) => w.one<Json>("SELECT to_jsonb(x) FROM public.rent_buddy_bookings x WHERE id=$1", [b.booking]);

  /** What the journal holds for this Buddy: what is payable, and every transaction that moved it. */
  async function booked(b: Buddy) {
    const rows = await w.all<{ key: string; minor: number; sum: number }>(`
      SELECT regexp_replace(t.idempotency_key, '[0-9a-f]{8}-[0-9a-f-]{27}|[a-z_]*dp_[A-Za-z0-9_]+', '*', 'g') AS key, e.amount_minor::int AS minor,
        (SELECT sum(x.amount_minor)::int FROM public.payment_ledger_entries x WHERE x.transaction_id=t.id) AS sum
      FROM public.payment_ledger_entries e JOIN public.payment_transactions t ON t.id=e.transaction_id JOIN public.payment_accounts a ON a.id=e.account_id
        JOIN public.payment_parties p ON p.id=a.owner_id
      WHERE a.account_type='user_payable' AND p.profile_id=$1 ORDER BY t.created_at, t.id`, [b.user]);
    for (const r of rows) assert.equal(r.sum, 0, `${r.key} balances`);
    return { payable: rows.reduce((n, r) => n + r.minor, 0), moves: rows.map((r) => [r.key, r.minor]) };
  }
  const payableAccount = (b: Buddy) => w.one<string>("SELECT a.id FROM public.payment_accounts a JOIN public.payment_parties p ON p.id=a.owner_id WHERE a.account_type='user_payable' AND a.currency='USD' AND p.profile_id=$1", [b.user]);
  const atProcessor = (b: Buddy) => w.processor.control.balances().recipients[b.recipient]?.["USD"] ?? 0;
  /** Move the payout on at the processor, and take the events that makes instead of delivering them. */
  function take(): WebhookDelivery[] { return w.processor.control.webhooks.deliver() as WebhookDelivery[]; }
  async function advance(id: string): Promise<WebhookDelivery> {
    w.processor.control.advancePayout(String((await payout(id)).payout_ref));
    const events = take();
    assert.equal(events.length, 1);
    return events[0]!;
  }
  /** The same report under the state Stripe would use for it, or a new event id. */
  function restated(d: WebhookDelivery, patch: Json = {}): WebhookDelivery {
    const e = JSON.parse(d.rawBody);
    e.id = `evt_${randomUUID().replaceAll("-", "")}`;
    Object.assign(e.data.payout, patch);
    return w.processor.control.webhooks.signRawBody(JSON.stringify(e), "connect") as WebhookDelivery;
  }
  const hear = async (d: WebhookDelivery, by = worker): Promise<[number, string | null]> => { const r = await by.call("webhook", d); return [r.httpStatus, r.body.outcome ?? null]; };
  const lose = (c: Json): WebhookDelivery => {
    const d = w.processor.control.openDispute(c["intent_ref"], "fraudulent");
    w.processor.control.resolveDispute(d.disputeRef, "lost");
    return take().at(-1)!;
  };
  const processed = async (d: WebhookDelivery) => (await w.all("SELECT processed_at IS NOT NULL AS done, outcome FROM public.payment_webhook_events WHERE provider_event_id=$1", [JSON.parse(d.rawBody).id]))[0]! as Json;

  /** Deliver `d` to a worker of its own, and kill that worker while it waits to write row `id` of `table`. */
  async function dieWriting(table: string, id: string, d: WebhookDelivery, column = "id"): Promise<void> {
    const doomed = await w.worker();
    await w.db.query("BEGIN");
    try {
      await w.db.query(`SELECT 1 FROM public.${table} WHERE ${column}=$1 FOR UPDATE`, [id]);
      const call = doomed.call("webhook", d);
      const died = assert.rejects(call, WorkerGone);
      for (let i = 0; ; i++) {
        await w.db.query("SELECT pg_stat_clear_snapshot()");
        if (Number(await w.one("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>pg_backend_pid()")) > 0) break;
        assert.ok(i < 400, `the worker reaches ${table}`);
        await new Promise((r) => setTimeout(r, 25));
      }
      await doomed.stop();
      await died;
    } finally { await w.db.query("COMMIT"); }
    // Its connections close with it: wait for the server to notice, so nothing it left half-way can still commit.
    await new Promise((r) => setTimeout(r, 150));
  }

  const PAID = ["rabpayout:*:paid", -NET], BACK = ["rabpayout:*:returned", NET], LOST = ["rabpay:*:dispute:*:lost", -CHARGE];
  const payoutMoves = async (b: Buddy) => (await booked(b)).moves.filter(([k]) => /^rabpayout:|:lost$/.test(String(k)));

  it("a partial hold releases after a win without another booking", async () => {
    const b = await earned("partialHold");
    const id = (await plan(b))!;
    const report = async (state: string) => {
      const evidence = { dp: { accepted: { state, amountMinor: 500, currency: "USD", updatedAt: month(0) }, reconcile: null } };
      await w.db.query("UPDATE public.rent_buddy_booking_payments SET disputes=$1, state=$2 WHERE booking_id=$3",
        [evidence, state === "won" ? "succeeded" : "disputed", b.booking]);
    };
    await report("under_review");
    assert.equal((await run(id)).result, "requested");
    await w.deliver(worker);
    await hear(await advance(id)); await hear(await advance(id));
    assert.equal((await booked(b)).payable, 500);
    assert.equal(await plan(b, 1), null);
    await report("won");
    const release = await sent(b, 2);
    await hear(await advance(release)); await hear(await advance(release));
    assert.equal((await booked(b)).payable, 0);
    assert.equal(await plan(b, 3), null);
  });

  for (const outcome of ["paid", "failed", "not_sent"] as const) {
    it(`reconcile-payout ${outcome} survives restart without dispatch or duplicate settlement`, async () => {
      const b = await earned("resolve" + outcome), id = (await plan(b))!;
      const doomed = await w.worker();
      if (outcome === "failed") w.processor.control.script.failNextPayout("after_instruction");
      w.loseReply("requestPayout", outcome === "not_sent" ? "before" : "after");
      await assert.rejects(run(id, doomed), WorkerGone);
      const [created] = take();
      const reference = created ? JSON.parse(created.rawBody).data.payout.payoutRef as string : null;
      // The provider finished it, and nobody here heard.
      if (reference) { w.processor.control.advancePayout(reference); w.processor.control.advancePayout(reference); take(); }
      await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET updated_at=now()-interval '25 hours' WHERE id=$1", [id]);
      const request = { payoutId: id, operatorUserId: w.id.admin, reason: "Checked provider statement" };
      const now = new Date().toISOString();
      assert.equal((await worker.call("buddy", "reconcile", [request], now)).httpStatus, 403, "an administrator is not a Finance operator");
      await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner') ON CONFLICT DO NOTHING", [w.id.admin]);
      for (const by of [worker, await w.worker()]) {
        const r = await by.call("buddy", "reconcile", [request], now);
        assert.deepEqual([r.httpStatus, r.body.outcome, r.body.payoutRef, r.body.replayed], [200, outcome, reference, by !== worker], JSON.stringify(r));
      }
      await w.db.query("DELETE FROM public.rab_finance_operators WHERE user_id=$1", [w.id.admin]);
      assert.equal(await w.one("SELECT resolution->>'actor' FROM rent_buddy_monthly_payouts WHERE id=$1", [id]), w.id.admin);
      assert.deepEqual(await payoutMoves(b), outcome === "paid" ? [PAID] : []);
      assert.equal((await charge(b)).payout_id, outcome === "paid" ? id : null);
      assert.equal(atProcessor(b), outcome === "paid" ? 0 : NET, "the money is where the provider says it is");
    });
  }

  it("P1 paid, heard twice and before the report that came first: one posting", async () => {
    const b = await earned("p1"), id = await sent(b);
    const moving = await advance(id), paid = await advance(id);
    assert.deepEqual([await hear(paid), await hear(paid), await hear(restated(paid)), await hear(moving)], [[200, "applied"], [200, "duplicate"], [200, "stale"], [200, "stale"]]);
    assert.deepEqual([(await payout(id)).state, await payoutMoves(b), (await booked(b)).payable, atProcessor(b)], ["paid", [PAID], 0, 0]);
  });

  /** What the owner's report says about this payout. */
  const named = async (id: string) => (await w.all<{ finding: string }>(`SELECT finding FROM (${UNRESOLVED}) r WHERE record=$1 ORDER BY 1`, [id])).map((x) => x.finding);
  const eventId = (d: WebhookDelivery) => JSON.parse(d.rawBody).id as string;
  /** The event as an earlier delivery of it left it: known, and not finished. */
  const arrivedOnce = (d: WebhookDelivery) => w.db.query("INSERT INTO public.payment_webhook_events(provider,provider_event_id,endpoint,event_type,occurred_at) VALUES('fake',$1,'connect','payout',now())", [eventId(d)]);

  it("P2 the worker stops before the report is recorded: the next delivery records it and books it once", async () => {
    const b = await earned("p2"), id = await sent(b);
    await hear(await advance(id));
    const paid = await advance(id);
    await dieWriting("rent_buddy_monthly_payouts", id, paid);
    assert.deepEqual([(await processed(paid)).done, (await payout(id)).state, await payoutMoves(b)], [false, "in_transit", []], "nothing is recorded or booked, and the provider still owes the delivery");
    const next = await w.worker();
    assert.deepEqual(await hear(paid, next), [200, "applied"]);
    assert.deepEqual([(await payout(id)).state, await payoutMoves(b), (await booked(b)).payable], ["paid", [PAID], 0]);
  });

  it("P2 the worker stops while the payout is being booked: the next delivery books it once", async () => {
    const b = await earned("p2b"), id = await sent(b);
    await hear(await advance(id));
    const paid = await advance(id);
    await dieWriting("payment_accounts", await payableAccount(b), paid);
    assert.deepEqual([(await processed(paid)).done, await payoutMoves(b)], [false, []], "nothing is booked, and the provider still owes the delivery");
    assert.equal((await hear(paid, await w.worker()))[0], 200);
    assert.deepEqual([(await payout(id)).state, await payoutMoves(b), (await booked(b)).payable], ["paid", [PAID], 0]);
  });

  it("P2 the worker stops after the payout is booked and before its event is marked done: the next delivery books nothing again", async () => {
    const b = await earned("p2c"), id = await sent(b);
    await hear(await advance(id));
    const paid = await advance(id);
    await arrivedOnce(paid);
    await dieWriting("payment_webhook_events", eventId(paid), paid, "provider_event_id");
    assert.deepEqual([(await processed(paid)).done, (await payout(id)).state, await payoutMoves(b)], [false, "paid", [PAID]], "recorded and booked, and the provider was never answered");
    assert.deepEqual(await hear(paid, await w.worker()), [200, "stale"]);
    assert.deepEqual([(await processed(paid)).done, await payoutMoves(b), (await booked(b)).payable], [true, [PAID], 0]);
  });

  it("P3 a stop while the payout is being booked, then the bank sends the money back: what is owed agrees with the processor", async () => {
    const b = await earned("p3b");
    w.processor.control.script.returnNextPayout();
    const id = await sent(b);
    await hear(await advance(id));
    const paid = await advance(id), failed = restated(await advance(id), { state: "failed" });
    await dieWriting("payment_accounts", await payableAccount(b), paid);
    const next = await w.worker();
    assert.deepEqual([await hear(failed, next), await hear(paid, next)], [[200, "applied"], [200, "stale"]]);
    assert.deepEqual([(await payout(id)).state, (await booked(b)).payable, atProcessor(b), (await charge(b)).payout_id], ["failed", NET, NET, null]);
  });

  it("P3 a stop before the report is recorded, then the bank sends the money back: what is owed agrees with the processor", async () => {
    const b = await earned("p3");
    w.processor.control.script.returnNextPayout();
    const id = await sent(b);
    await hear(await advance(id));
    const paid = await advance(id), failed = restated(await advance(id), { state: "failed" });
    await dieWriting("rent_buddy_monthly_payouts", id, paid);
    const next = await w.worker();
    assert.deepEqual(await hear(failed, next), [200, "applied"]);
    assert.deepEqual(await hear(paid, next), [200, "stale"]);
    assert.equal(atProcessor(b), NET, "the processor holds the Buddy's 36.00 again");
    assert.deepEqual([(await payout(id)).state, (await booked(b)).payable, (await charge(b)).payout_id], ["failed", NET, null]);
  });

  it("P4 a paid payout later reported failed is reversed once, owed again, and paid once", async () => {
    const b = await earned("p4");
    w.processor.control.script.returnNextPayout();
    const id = await sent(b);
    await hear(await advance(id)); await hear(await advance(id));
    assert.equal((await booked(b)).payable, 0);
    const failed = restated(await advance(id), { state: "failed" });
    assert.deepEqual([await hear(failed), await hear(failed), await hear(restated(failed))], [[200, "applied"], [200, "duplicate"], [200, "stale"]]);
    assert.equal(atProcessor(b), NET);
    assert.deepEqual([(await payout(id)).state, await payoutMoves(b), (await booked(b)).payable, (await charge(b)).payout_id], ["failed", [PAID, BACK], NET, null]);
    const again = await sent(b, 1);
    assert.notEqual(again, id);
    await hear(await advance(again));
    assert.deepEqual(await hear(await advance(again)), [200, "applied"]);
    assert.deepEqual([(await payout(again)).state, (await booked(b)).payable, atProcessor(b)], ["paid", 0, 0]);
  });

  it("P5 the worker stops after a payout is recorded failed and before its charges are let go: the next delivery lets them go", async () => {
    const b = await earned("p5");
    w.processor.control.script.failNextPayout("after_instruction");
    const id = await sent(b), c = await charge(b);
    await hear(await advance(id));
    const failed = await advance(id);
    await dieWriting("rent_buddy_booking_payments", c.id, failed);
    assert.deepEqual([(await payout(id)).state, (await charge(b)).payout_id], ["failed", id], "recorded, and the charge still in it");
    const next = await w.worker();
    assert.deepEqual(await hear(failed, next), [200, "stale"]);
    assert.equal((await charge(b)).payout_id, null, "the charge can be planned again");
    assert.ok(await plan(b, 1), "and is");
  });

  it("P6 a late report about a failed payout does not touch charges that are already in another payout", async () => {
    const b = await earned("p6");
    w.processor.control.script.failNextPayout("after_instruction");
    const id = await sent(b);
    await hear(await advance(id));
    const failed = await advance(id);
    await hear(failed);
    const second = await plan(b, 1);
    assert.ok(second);
    // The provider reports the failed payout once more, later, with one more detail. It is a new event and a newer report.
    const e = JSON.parse(failed.rawBody).data.payout;
    assert.deepEqual(await hear(restated(failed, { updatedAt: new Date(Date.parse(e.updatedAt) + 60_000).toISOString() })), [200, "applied"]);
    assert.equal((await charge(b)).payout_id, second, "still in the second payout");
    assert.equal((await run(second, worker, 1)).result, "requested");
    assert.equal(await plan(b, 2), null, "and in no third one");
  });

  for (const first of ["paid", "lost"] as const) {
    it(`P7 a dispute lost while the payout is on its way, ${first} heard first`, async () => {
      const b = await earned(`p7${first}`), id = await sent(b), before_ = await agreed(b);
      await hear(await advance(id));
      const paid = await advance(id), lost = lose(await charge(b));
      const answers = first === "paid" ? { paid: await hear(paid), lost: await hear(lost) } : { lost: await hear(lost), paid: await hear(paid) };
      assert.deepEqual(answers.lost, [200, "applied"]);
      const moves = await payoutMoves(b), row = await payout(id);
      w.evidence(`P7-${first}-first`, { answers, payout: row, journal: await booked(b) });
      assert.deepEqual([row.state, row.reported, (await charge(b)).state, await agreed(b)], ["paid", "paid", "reversed", before_], "the provider's word is recorded and the booking is as agreed");
      if (first === "paid") {
        assert.deepEqual([answers.paid, moves, (await booked(b)).payable], [[200, "applied"], [PAID, LOST], -CHARGE]);
      } else {
        assert.deepEqual([answers.paid, moves, (await booked(b)).payable], [[200, "applied"], [LOST, PAID], -CHARGE]);
        assert.deepEqual(await run(id, await w.worker()), { payoutId: id, result: "skipped_paid" });
        assert.deepEqual(await named(id), []);
      }
    });

    it(`P8 a dispute lost while the payout is on its way and the payout then sent back, ${first} heard first`, async () => {
      const b = await earned(`p8${first}`);
      w.processor.control.script.returnNextPayout();
      const id = await sent(b);
      await hear(await advance(id));
      const paid = await advance(id), back = await advance(id), lost = lose(await charge(b));
      for (const d of first === "paid" ? [paid, lost, back] : [lost, paid, back, paid]) await hear(d);
      assert.deepEqual([(await payout(id)).state, (await booked(b)).payable, (await payoutMoves(b)).filter(([k]) => k === LOST[0])], ["returned", NET - CHARGE, [LOST]]);
      assert.equal((await processed(back)).done, true);
      assert.equal((await charge(b)).payout_id, null);
      assert.equal(await plan(b, 1), null, "a lost charge is not paid out");
    });
  }

  it("future earnings clear the Buddy debt once across payout periods", async () => {
    const b = await earned("offset"), original = await sent(b);
    await hear(await advance(original)); await hear(await advance(original));
    assert.deepEqual(await hear(lose(await charge(b))), [200, "applied"]);
    const earnAgain = async () => {
      const bookingId = await w.one<string>(`INSERT INTO public.rent_buddy_bookings
        (buddy_id,traveler_id,trip_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,status,payment_mode)
        SELECT buddy_id,traveler_id,trip_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,'confirmed',payment_mode
        FROM public.rent_buddy_bookings WHERE id=$1 RETURNING id`, [b.booking]);
      const who = { ...b.as, bookingId };
      const checkout = await worker.call("buddy", "checkout", [{ ...who, expectedTotalMinor: CHARGE }]);
      assert.equal(checkout.httpStatus, 201, JSON.stringify(checkout));
      await worker.call("buddy", "confirm", [{ ...who, paymentMethodRef: "fake_pm_card", returnUrl: null }]);
      await w.deliver(worker);
      await w.db.query("UPDATE rent_buddy_bookings SET status='completed',completed_at=now(),dispute_window_expires_at=now() WHERE id=$1", [bookingId]);
    };
    await earnAgain();
    assert.equal(await plan(b, 1), null);
    await earnAgain();
    const adjusted = await sent(b, 2);
    assert.deepEqual(await w.all("SELECT amount_minor::int AS cash, adjustment_minor::int AS adjustment FROM rent_buddy_monthly_payouts WHERE id=$1", [adjusted]),
      [{ cash: 2 * NET - CHARGE, adjustment: -CHARGE }]);
    await hear(await advance(adjusted)); await hear(await advance(adjusted));
    await earnAgain();
    const next = await plan(b, 3);
    assert.equal(await w.one("SELECT amount_minor::int FROM rent_buddy_monthly_payouts WHERE id=$1", [next]), NET);
  });

  it("P9 a dispute lost after the payout was paid: one chargeback, the payout and the booking untouched", async () => {
    const b = await earned("p9"), id = await sent(b);
    await hear(await advance(id)); await hear(await advance(id));
    const paidRow = await w.one<Json>("SELECT to_jsonb(x) FROM public.rent_buddy_monthly_payouts x WHERE id=$1", [id]), before_ = await agreed(b);
    const lost = lose(await charge(b));
    assert.deepEqual([await hear(lost), await hear(lost), await hear(restated2(lost))], [[200, "applied"], [200, "duplicate"], [200, "stale"]]);
    assert.deepEqual([await payoutMoves(b), (await booked(b)).payable, (await charge(b)).state, (await charge(b)).payout_id], [[PAID, LOST], -CHARGE, "reversed", id]);
    assert.deepEqual([await w.one<Json>("SELECT to_jsonb(x) FROM public.rent_buddy_monthly_payouts x WHERE id=$1", [id]), await agreed(b)], [paidRow, before_]);
  });
  it("P9 the worker stops after the loss is booked, before and after its event is marked done: one chargeback", async () => {
    const b = await earned("p9b"), id = await sent(b);
    await hear(await advance(id)); await hear(await advance(id));
    const lost = lose(await charge(b));
    // It arrived once before, and nothing more is known of that delivery.
    await arrivedOnce(lost);
    await dieWriting("payment_webhook_events", eventId(lost), lost, "provider_event_id");
    assert.deepEqual([await payoutMoves(b), (await processed(lost)).done], [[PAID, LOST], false], "booked, and the provider was never answered");
    const again = await w.worker();
    await again.lose("webhook", lost);
    assert.equal((await processed(lost)).done, true, "finished, and the answer was lost");
    assert.deepEqual(await hear(lost, await w.worker()), [200, "duplicate"]);
    assert.deepEqual([await payoutMoves(b), (await booked(b)).payable, (await charge(b)).state], [[PAID, LOST], -CHARGE, "reversed"]);
  });

  /** The same dispute report under a new event id. */
  function restated2(d: WebhookDelivery): WebhookDelivery {
    const e = JSON.parse(d.rawBody);
    e.id = `evt_${randomUUID().replaceAll("-", "")}`;
    return w.processor.control.webhooks.signRawBody(JSON.stringify(e), "connect") as WebhookDelivery;
  }

  it("P10 the answer to a payout was lost and then its charge was: named as unknown, never sent again, settled by the provider's event", async () => {
    const b = await earned("p10"), id = (await plan(b))!;
    const doomed = await w.worker();
    w.loseReply("requestPayout", "after");
    await assert.rejects(run(id, doomed), WorkerGone);
    const created = take();
    assert.equal(created.length, 1, "the provider made one payout");
    assert.deepEqual(await hear(lose(await charge(b))), [200, "applied"]);
    for (let n = 0; n < 2; n++) {
      assert.deepEqual(await run(id, await w.worker()), { payoutId: id, result: "outcome_unknown", unresolved: "payout_outcome_unknown" });
    }
    assert.deepEqual([(await payout(id)).state, (await payout(id)).failure_code, await payoutMoves(b), await named(id)], ["planned", "no_answer_recorded", [LOST], ["payout_outcome_unknown", "unsent_payout_changed"]]);
    assert.deepEqual(await hear(created[0]!), [200, "applied"]);
    assert.equal((await payout(id)).payout_ref, JSON.parse(created[0]!.rawBody).data.payout.payoutRef, "the provider's own payout");
    assert.equal(atProcessor(b), 0, "one payout left, once");
  });

  it("P11 a payout whose answer was lost, found again after the provider may have forgotten the request: not asked again, nothing released", async () => {
    const b = await earned("p11"), id = (await plan(b))!;
    const doomed = await w.worker();
    w.loseReply("requestPayout", "after");
    await assert.rejects(run(id, doomed), WorkerGone);
    const created = take();
    // A provider keeps a request's key for a day. After that the same request is a new one: it pays again when the balance
    // covers it, and is refused when the payout that did leave has emptied it. Neither says what happened to the first.
    let asked = 0;
    w.distort((method, real) => { if (method !== "requestPayout") return real; asked++; return { status: "declined", provider: "fake", reason: "insufficient_balance", detail: "the available balance does not cover this payout", value: null }; });
    try {
      const twoDaysOn = new Date(Date.parse(month(1)) + 2 * 86_400_000).toISOString();
      for (let n = 0; n < 2; n++) {
        const r = (await worker.call("buddy", "execute", [[id]], twoDaysOn)).body.results[0];
        assert.deepEqual([r, asked], [{ payoutId: id, result: "outcome_unknown", unresolved: "payout_outcome_unknown" }, 0]);
      }
    } finally { w.distort(null); }
    assert.deepEqual([(await payout(id)).state, (await payout(id)).failure_code, (await charge(b)).payout_id, await named(id)], ["planned", "no_answer_recorded", id, ["payout_outcome_unknown"]]);
    assert.equal(await plan(b, 1), null, "next month does not pay it again");
    assert.deepEqual(await hear(created[0]!), [200, "applied"]);
    await hear(await advance(id)); await hear(await advance(id));
    assert.deepEqual([(await payout(id)).state, await payoutMoves(b), (await booked(b)).payable, atProcessor(b)], ["paid", [PAID], 0, 0]);
  });

  it("P11 the answer was lost, and asking again is refused for the API key: the first request may have paid, and it did", async () => {
    const b = await earned("p11c"), id = (await plan(b))!;
    const doomed = await w.worker();
    w.loseReply("requestPayout", "after");
    await assert.rejects(run(id, doomed), WorkerGone);
    const created = take();
    w.distort((method, real) => method === "requestPayout" ? { status: "failed", provider: "fake", reason: "provider_error", retriable: false, detail: "the key was refused" } : real);
    try { assert.deepEqual(await run(id), { payoutId: id, result: "outcome_unknown", unresolved: "payout_outcome_unknown" }); } finally { w.distort(null); }
    assert.deepEqual([(await payout(id)).state, (await charge(b)).payout_id, await plan(b, 1)], ["planned", id, null], "its charge is not let go for another payout");
    assert.deepEqual(await hear(created[0]!), [200, "applied"]);
    assert.deepEqual([(await payout(id)).payout_ref, atProcessor(b)], [JSON.parse(created[0]!.rawBody).data.payout.payoutRef, 0], "the payout the first request made");
  });

  it("P11 the request never arrived, and asking again is declined: the decline does not say so, so the payout stays open and keeps its charge", async () => {
    const b = await earned("p11b"), id = (await plan(b))!;
    const doomed = await w.worker();
    w.loseReply("requestPayout", "before");
    await assert.rejects(run(id, doomed), WorkerGone);

    const r = await run(id);
    assert.ok(r["result"] === "outcome_unknown" && r["unresolved"] === "payout_outcome_unknown", JSON.stringify(r));
    assert.deepEqual([(await payout(id)).state, (await charge(b)).payout_id, await plan(b, 1), atProcessor(b), await named(id)], ["planned", id, null, NET, ["payout_outcome_unknown"]]);
  });

  it("P12 four workers deliver a loss and a paid payout at once, twice each, beside two that run the payout again", async () => {
    const b = await earned("p12"), id = await sent(b);
    await hear(await advance(id));
    const paid = await advance(id), lost = lose(await charge(b));
    const workers = await Promise.all(Array.from({ length: 4 }, () => w.worker()));
    // Both reports book on the Buddy's account. Nobody gets past it until workers holding both of them have arrived.
    const lock = await pause(w.db, "payment_accounts", await payableAccount(b));
    const all = Promise.all([...workers.map((x, n) => hear(n % 2 ? paid : lost, x)), ...workers.map((x, n) => hear(n % 2 ? restated(paid) : restated2(lost), x)), run(id, workers[0]), run(id, workers[1])]);
    try { await lock.waiting(3); } finally { await lock.resume(); }
    const answers = await all;
    // Whatever was asked again is asked again, as the provider does for every event it was not thanked for.
    for (const d of [lost, paid]) await hear(d);
    const moves = await payoutMoves(b), row = await payout(id), booked_ = await booked(b);
    w.evidence("P12-race", { answers, payout: row, journal: booked_ });
    assert.equal(moves.filter(([k]) => k === LOST[0]).length, 1, "one chargeback");
    assert.ok(moves.filter(([k]) => k === PAID[0]).length <= 1, "never two payouts");
    assert.deepEqual([row.state, (await charge(b)).state], ["paid", "reversed"]);
    assert.deepEqual(await run(id), { payoutId: id, result: "skipped_paid" });
    assert.equal(moves.length, 2);
    assert.equal(booked_.payable, -CHARGE);
  });

  it("P13 paid reported after the payout was recorded failed and its charge was planned again: refused and kept", async () => {
    const b = await earned("p13");
    w.processor.control.script.failNextPayout("after_instruction");
    const id = await sent(b);
    await hear(await advance(id));
    const failed = await advance(id);
    assert.deepEqual(await hear(failed), [200, "applied"]);
    const second = await plan(b, 1);
    assert.ok(second);
    const e = JSON.parse(failed.rawBody).data.payout;
    const paid = restated(failed, { state: "paid", failureCode: null, updatedAt: new Date(Date.parse(e.updatedAt) + 60_000).toISOString() });
    for (let n = 0; n < 2; n++) assert.equal((await hear(paid))[0], 503);
    assert.deepEqual([(await payout(id)).state, await payoutMoves(b), (await charge(b)).payout_id, (await processed(paid)).done], ["failed", [], second, false]);
  });

  it("P14 one worker is booking paid while another hears failed and finds nothing booked: the booking is reversed, not left", async () => {
    const b = await earned("p14");
    w.processor.control.script.returnNextPayout();
    const id = await sent(b);
    await hear(await advance(id));
    const paid = await advance(id), failed = restated(await advance(id), { state: "failed" });
    const booking = await w.worker(), other = await w.worker();
    const lock = await pause(w.db, "payment_accounts", await payableAccount(b));
    const first = hear(paid, booking);
    try {
      await lock.waiting(1);
      assert.deepEqual([await hear(failed, other), (await payout(id)).state, await payoutMoves(b), (await charge(b)).payout_id], [[200, "applied"], "failed", [], null], "the second finds nothing to reverse");
    } finally { await lock.resume(); }
    assert.deepEqual(await first, [200, "applied"]);
    assert.deepEqual([(await payout(id)).state, await payoutMoves(b), (await booked(b)).payable, atProcessor(b), (await charge(b)).payout_id], ["failed", [PAID, BACK], NET, NET, null]);
  });

  /** Put a payout's row back to what it was, and leave everything else as it is. */
  async function rowAs(id: string, set: Json): Promise<void> {
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET state=$2, last_snapshot=$3, failure_code=$4 WHERE id=$1", [id, set["state"], JSON.stringify(set["last_snapshot"]), set["failure_code"] ?? null]);
  }
  const whole = (id: string) => w.one<Json>("SELECT to_jsonb(x) FROM public.rent_buddy_monthly_payouts x WHERE id=$1", [id]);

  for (const next of ["paid", "failed"] as const) {
    it(`P15 booked by the worker before this change, and its row still in transit: ${next} is heard next`, async () => {
      const b = await earned(`p15${next}`);
      w.processor.control.script.returnNextPayout();
      const id = await sent(b);
      await hear(await advance(id));
      const moving = await whole(id), paid = await advance(id), failed = restated(await advance(id), { state: "failed" });
      await hear(paid);
      await rowAs(id, moving);
      await w.db.query("UPDATE public.payment_webhook_events SET processed_at=NULL, outcome=NULL WHERE provider_event_id=$1", [eventId(paid)]);
      assert.deepEqual([(await payout(id)).state, await payoutMoves(b), await named(id)], ["in_transit", [PAID], ["payout_booked_not_paid"]]);
      assert.deepEqual(await hear(next === "paid" ? paid : failed, await w.worker()), [200, "applied"]);
      assert.deepEqual([(await payout(id)).state, await payoutMoves(b), (await booked(b)).payable, await named(id)], next === "paid" ? ["paid", [PAID], 0, []] : ["failed", [PAID, BACK], NET, []]);
    });
  }

  /** A payout that was paid and booked, and then recorded failed by the worker before this change: nothing reversed, its charge not let go, and both events done. */
  async function leftFailed(name: string) {
    const b = await earned(name);
    w.processor.control.script.returnNextPayout();
    const id = await sent(b);
    await hear(await advance(id)); await hear(await advance(id));
    const failed = restated(await advance(id), { state: "failed" });
    await rowAs(id, { state: "failed", last_snapshot: JSON.parse(failed.rawBody).data.payout, failure_code: "account_closed" });
    await w.db.query("INSERT INTO public.payment_webhook_events(provider,provider_event_id,endpoint,event_type,occurred_at,processed_at,outcome) VALUES('fake',$1,'connect','payout',now(),now(),'applied')", [eventId(failed)]);
    return { b, id, failed };
  }

  it("P15 a failed payout left booked and holding its charge, with its events done: running it again settles it, once", async () => {
    const { b, id, failed } = await leftFailed("p15c");
    const tied = (await charge(b)).id;
    assert.deepEqual([await hear(failed), await payoutMoves(b), await named(id), await named(tied)], [[200, "duplicate"], [PAID], ["payout_ended_not_reversed"], ["charge_in_ended_payout"]], "no delivery will come to settle it");
    for (let n = 0; n < 2; n++) {
      assert.deepEqual(await run(id, await w.worker()), { payoutId: id, result: "skipped_failed" });
      assert.deepEqual([await payoutMoves(b), (await booked(b)).payable, (await charge(b)).payout_id, await named(id), await named(tied)], [[PAID, BACK], NET, null, [], []]);
    }
    const second = await plan(b, 1);
    assert.ok(second);
    assert.equal((await run(second, worker, 1)).result, "requested");
    await w.deliver(worker);
    await hear(await advance(second)); await hear(await advance(second));
    assert.deepEqual([await payoutMoves(b), (await booked(b)).payable, atProcessor(b)], [[PAID, BACK, PAID], 0, 0], "and the Buddy is paid once");
  });

  it("P16 a payout booking Finance has already reversed by hand is not reversed again, and a paid one is said to be unbooked", async () => {
    const { b, id, failed } = await leftFailed("p16");
    await w.db.query(reversalSql("'rabpayout:'||$1::text||':paid'"), [id]);
    assert.deepEqual([(await booked(b)).payable, await named(id)], [NET, []], "corrected, so the report does not ask for it again");
    assert.deepEqual(await run(id), { payoutId: id, result: "skipped_failed" });
    assert.deepEqual(await hear(restated(failed)), [200, "stale"]);
    assert.deepEqual([(await booked(b)).payable, (await charge(b)).payout_id], [NET, null], "the 36.00 came back once");
    const c = await earned("p16b"), other = await sent(c);
    await hear(await advance(other)); await hear(await advance(other));
    await w.db.query(reversalSql("'rabpayout:'||$1::text||':paid'"), [other]);
    assert.deepEqual([await run(other), await named(other)], [{ payoutId: other, result: "skipped_paid", unresolved: "payout_paid_not_booked" }, ["payout_paid_not_booked"]]);
    // Finance takes its own reversal back: the booking stands again, and the bank's return is booked against it.
    await w.db.query(reversalSql("'fixture:'||(SELECT id FROM public.payment_transactions WHERE idempotency_key='rabpayout:'||$1::text||':paid')"), [other]);
    assert.deepEqual([(await booked(c)).payable, await run(other), await named(other)], [0, { payoutId: other, result: "skipped_paid" }, []]);
  });

  it("P16 an ended payout whose return was also reversed by hand, or booked twice, is named and left to a person", async () => {
    const undo = (id: string, which: "paid" | "returned") => w.db.query(reversalSql(`'rabpayout:'||$1::text||':${which}'`), [id]);
    for (const [name, which, payable, finding] of [["p16c", "returned", 0, "payout_ended_not_reversed"], ["p16d", "paid", 2 * NET, "payout_return_not_owed"]] as const) {
      const { b, id } = await leftFailed(name);
      assert.deepEqual([await run(id), (await booked(b)).payable], [{ payoutId: id, result: "skipped_failed" }, NET]);
      await undo(id, which);
      for (let n = 0; n < 2; n++) assert.deepEqual([await run(id), (await booked(b)).payable, await named(id)], [{ payoutId: id, result: "skipped_failed", unresolved: "payout_not_settled" }, payable, [finding]]);
    }
  });

  it("P17 a rate-limited first request was never taken: the payout reads as unsent, can be held, and is sent once later", async () => {
    const b = await earned("p17"), id = (await plan(b))!;
    const before = await payout(id);
    w.processor.control.script.failNextOperation("requestPayout", "rate_limited");
    assert.deepEqual(await run(id), { payoutId: id, result: "retry_later:rate_limited" });
    assert.deepEqual([await payout(id), await named(id), atProcessor(b)], [before, [], NET], "the row as it was planned, and nothing left");
    for (const action of ["hold", "release"]) {
      assert.equal((await worker.call("buddy", "hold", [{ payoutId: id, action, reason: "a second look", actorUserId: w.id.admin }], month(1))).httpStatus, 200);
    }
    assert.deepEqual(await run(id, await w.worker()), { payoutId: id, result: "requested" });
    assert.equal(atProcessor(b), 0);
  });

  it("P17 a second worker while the first one's request is being rate-limited sends nothing, and the first takes its own mark back", async () => {
    const b = await earned("p17b"), id = (await plan(b))!;
    const first = await w.worker(), second = await w.worker();
    const held = w.stall("requestPayout");
    const limited = run(id, first);
    await held.arrived;
    assert.deepEqual(await run(id, second), { payoutId: id, result: "outcome_unknown", unresolved: "payout_outcome_unknown" });
    w.processor.control.script.failNextOperation("requestPayout", "rate_limited");
    held.release();
    assert.deepEqual([await limited, (await payout(id)).failure_code, atProcessor(b)], [{ payoutId: id, result: "retry_later:rate_limited" }, null, NET]);
    assert.deepEqual([await run(id, second), atProcessor(b)], [{ payoutId: id, result: "requested" }, 0], "sent once");
  });

  /** Worker `by` lists the unpaid charges for month `n`, and everything in `meanwhile` happens before it writes a plan. */
  async function planAround(by: Worker, b: Buddy, n: number, meanwhile: () => Promise<unknown>): Promise<Json | undefined> {
    const held = w.stall("validateRecipient");
    const planning = by.call("buddy", "plan", [POLICY, period(n)], month(n + 1));
    await held.arrived;
    try { await meanwhile(); } finally { held.release(); }
    const r = await planning;
    assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
    const party = await w.one("SELECT recipient_party_id FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [b.booking]);
    return r.body.report.find((l: Json) => l.recipientPartyId === party);
  }

  it("P18 two months planned at once: a charge the other month has sent stays there, and the later plan cannot be sent", async () => {
    const b = await earned("p18"), other = await w.worker();
    let sentId = "";
    const line = await planAround(other, b, 1, async () => {
      sentId = (await plan(b, 0))!;
      assert.deepEqual(await run(sentId), { payoutId: sentId, result: "requested" });
    });
    assert.deepEqual([line?.result, line?.reason, (await charge(b)).payout_id], ["skipped", "charges_changed", sentId]);
    const later = await w.one<string>("SELECT id FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND period=$2", [b.recipient, period(1)]);
    assert.deepEqual([(await payout(later)).state, await run(later, other, 1)], ["carried_forward", { payoutId: later, result: "skipped_carried_forward" }]);
    await w.deliver(worker);
    while ((await payout(sentId)).state !== "paid") await hear(await advance(sentId));
    assert.deepEqual([await payoutMoves(b), (await booked(b)).payable, atProcessor(b), await named(sentId), await named(later)], [[PAID], 0, 0, [], []]);
  });

  it("P18 one month planned twice at once: one payout, its charge tied to it, sent once", async () => {
    const b = await earned("p18b"), other = await w.worker();
    let id = "";
    const line = await planAround(other, b, 0, async () => { id = (await plan(b, 0))!; });
    assert.deepEqual([line?.result, line?.reason, line?.payoutId, (await charge(b)).payout_id], ["skipped", "already_planned", id, id]);
    assert.deepEqual(await run(id), { payoutId: id, result: "requested" });
  });

  it("P18 a planner that stops while it takes a plan back: the charge it leaves behind is named, and let go by running that payout", async () => {
    const b = await earned("p18c"), id = (await plan(b))!;
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET state='carried_forward', idempotency_key='taken-back:'||id, booking_payment_ids='{}', carry_reason='charges_changed' WHERE id=$1", [id]);
    const c = await charge(b);
    assert.deepEqual([c.payout_id, await named(c.id)], [id, ["charge_in_ended_payout"]], "premise");
    assert.equal(await plan(b, 1), null, "no plan picks it up");
    assert.deepEqual(await run(id), { payoutId: id, result: "skipped_carried_forward" });
    const again = (await plan(b))!;
    assert.deepEqual([again === id, (await charge(b)).payout_id, await named(c.id)], [false, again, []], "in a new payout");
    assert.deepEqual([await run(again), await run(id), atProcessor(b)], [{ payoutId: again, result: "requested" }, { payoutId: id, result: "skipped_carried_forward" }, 0]);
  });

  it("P18 a charge tied to a planned payout that does not list it: both are named, and running the payout lets them go", async () => {
    const b = await earned("p18d"), id = (await plan(b))!, c = await charge(b);
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET booking_payment_ids=ARRAY[gen_random_uuid()] WHERE id=$1", [id]);
    assert.deepEqual(await named(c.id), ["charge_not_listed"]);
    assert.deepEqual([await run(id), (await payout(id)).state, (await charge(b)).payout_id, await named(c.id)], [{ payoutId: id, result: "payments_changed" }, "carried_forward", null, []]);
    const again = (await plan(b))!;
    assert.deepEqual([await run(again), atProcessor(b)], [{ payoutId: again, result: "requested" }, 0]);
  });
});
