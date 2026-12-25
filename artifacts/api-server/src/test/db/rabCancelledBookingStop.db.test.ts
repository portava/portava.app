/**
 * rabCancelledBookingStop.db.test.ts — cancelling a Buddy booking ends its payment, whoever cancels, over the real
 * tables, the real route and real restarts (owner decisions, 2026-12-18). When the Buddy cancels, what was paid before goes
 * back too, without a request (owner, 2026-12-19).
 *
 *   Ana pays a Buddy USD 44.00 = 40.00 service + 4.00 tax.
 *
 * The fake processor lives in the parent, so what is asserted is its own record of the payment (paidChangeWorld.ts).
 *
 *   S1 the traveller cancels in the app: ended at the processor, and only then said to be
 *   S2 cancelled in the database alone, as plans, rescues and deadlines do it: the sweep ends it, for every status. A
 *      booking that stands keeps its payment, and what is over is not asked about again
 *   S3 the processor does not answer: cancelled all the same, "pending", and the order is on record until it is confirmed
 *      So is one that we had given up before, and whose end the processor never confirmed
 *   S4 the worker is stopped before and after the processor ended the payment: another one's sweep goes on with it
 *   S5 the payer's confirmation wins, with two cancellations and two sweeps at once: refunded once, and nothing is left
 *      in the books
 *   S6 the same after the start: support decides when the traveller cancelled, and the Buddy's cancellation is refunded.
 *      Without a start it goes to support, once. A cancellation is looked at for 30 days
 *   S7 paid before the traveller cancelled: nothing is refunded until the traveller asks, also when we hear of it only later
 *   S7b every other way a booking is cancelled, each by its own route or database function: release of a quoted booking,
 *      a late booking that is given up or runs out, a plan that is discarded, runs out or ends with another booking, an
 *      assignment that is lost, and a dispute. Rent a Buddy is switched off when the sweep runs
 *   S8 more payments than one page, of which none ends: the one behind them has its turn
 *   S9 paid before the Buddy cancelled: asked for at once, before and after the start. Two servers at once and a server that
 *      stops make one refund of it. One that was paid long ago is found too, and not after 30 days
 *   S10 the same after a dispute, also one that was won, and after a refund that failed: nothing goes back, support has it
 *      once, and the traveller reads that
 *   S11 two payments were taken, one before the cancellation and one after it: whose cancellation it was decides
 *
 * Synthetic people and integer minor units. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { CANCELLED_STATUSES } from "../../services/payments/bookingPayments/cancelledBookingPayment.ts";
import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, type World } from "./paidChangeWorld.ts";
import { besideTheDrafts } from "./paymentDrafts.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
type Buddy = Awaited<ReturnType<World["buddyBooking"]>>;
type Json = Record<string, any>;
const CHARGE = 4400;

describe("cancelling a Buddy booking ends its payment", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker, other: Worker;
  const fresh = async () => { const one = await w.worker(); await one.call("stopAtOnce"); return one; };
  before(async () => {
    w = await paidChangeWorld();
    [worker, other] = [await fresh(), await fresh()];
    await w.db.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('rent_buddy_enabled',true),('payment_ledger_reads_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
  });
  after(async () => { await w?.close(); });

  /** The processor's clock, which starts in the past and only goes forward: `ms` from now. */
  const clock = (ms = 0) => w.processor.control.advanceClock(Math.max(0, Date.now() + ms - w.processor.control.nowMs()));
  const sweep = (by = worker): Promise<number> => by.call("stopCancelled");
  const cancel = (b: Buddy, by = worker, who = b.as.actorUserId): Promise<{ status: number; body: Json }> => by.call("http", who, "POST", `/rent-a-buddy/bookings/${b.booking}/cancel`, {});
  /** What the payer reads on the booking. */
  const said = async (b: Buddy, by = worker) => (await by.call("http", b.as.actorUserId, "GET", `/rent-a-buddy/bookings/${b.booking}`)).body.booking.cancelledPayment;
  const inDatabase = (b: Buddy, status: string) => w.db.query("UPDATE public.rent_buddy_bookings SET status=$2, cancelled_at=now() WHERE id=$1", [b.booking, status]);
  const attempt = async (b: Buddy) => (await w.all<Json>("SELECT intent_ref, charge_model, recipient_ref, state, provider_cancel_owed AS owed FROM public.rent_buddy_booking_payments WHERE booking_id=$1 ORDER BY attempt_no DESC LIMIT 1", [b.booking]))[0]!;
  /** The processor's own word on the newest attempt. */
  const atProcessor = async (b: Buddy) => {
    const p = await attempt(b), r = await w.processor.getPaymentIntent({ intentRef: p["intent_ref"], chargeModel: p["charge_model"], recipientRef: p["recipient_ref"] });
    assert.equal(r.status, "ok");
    return (r as unknown as { value: { state: string } }).value.state;
  };
  const asked = async (b: Buddy) => { const { intent_ref } = await attempt(b); return w.operations.filter((o) => o.method === "cancelPaymentIntent" && o.intent === intent_ref).length; };
  const refunds = (b: Buddy) => w.all<Json>("SELECT r.reason, r.requested_by_role AS by FROM public.rent_buddy_payment_refunds r JOIN public.rent_buddy_booking_payments p ON p.id=r.booking_payment_id WHERE p.booking_id=$1", [b.booking]);
  /** Seeded past the guards that stand between a booking and a state that is not under test. */
  async function seeded(text: string, values: unknown[]) {
    await w.db.query("BEGIN");
    await w.db.query("SET LOCAL session_replication_role=replica"); await w.db.query(text, values);
    await w.db.query("COMMIT");
  }
  /** One more capture entry for the booking in the books: its key, and when it was taken, from now. */
  async function moreEntries(b: Buddy, key: string, taken: string) {
    const columns = (await w.all<{ c: string }>("SELECT column_name AS c FROM information_schema.columns WHERE table_schema='public' AND table_name='payment_transactions' AND is_generated='NEVER' ORDER BY ordinal_position")).map((r) => r.c);
    const own: Record<string, string> = { id: "gen_random_uuid()", idempotency_key: key, occurred_at: `now()+interval '${taken}'` };
    await seeded(`INSERT INTO public.payment_transactions(${columns.join()}) SELECT ${columns.map((c) => own[c] ?? `t.${c}`).join()} FROM public.payment_transactions t WHERE t.cause_id::text=$1::text AND t.idempotency_key LIKE '%:captured:%'`, [b.booking]);
    assert.equal((await w.all("SELECT FROM public.payment_transactions WHERE cause_id::text=$1::text AND idempotency_key LIKE '%:captured:%'", [b.booking])).length, 2);
  }
  async function opened(name: string): Promise<Buddy> {
    const b = await w.buddyBooking(worker, name, "ana", { service: 4000 });
    assert.equal((await b.checkout(worker, CHARGE)).httpStatus, 201);
    return b;
  }

  it("S1 the traveller cancels: ended at the processor, and said so", async () => {
    const b = await opened("s1");
    const held = w.stall("cancelPaymentIntent"), answer = cancel(b);
    await held.arrived;
    await new Promise((r) => setTimeout(r, 700));
    held.release();
    assert.deepEqual(await answer, { status: 200, body: { ok: true, payment: "ended" } }, "the answer waits a moment for the processor");
    assert.deepEqual([await atProcessor(b), await said(b), (await b.stored()).booking], ["canceled", "ended", { status: "cancelled_by_traveler", payment_status: "failed" }]);
    assert.notEqual((await b.confirm(other)).httpStatus, 200);
    assert.deepEqual([await sweep(), await atProcessor(b)], [0, "canceled"]);
  });

  it("S2 cancelled in the database alone: the sweep ends it, whoever it was", async () => {
    const stands = await opened("s2stands"), over: Buddy[] = [];
    for (const status of ["cancelled", "cancelled_by_traveler", "cancelled_by_buddy"]) { const b = await opened(`s2${status.slice(-5)}`); await inDatabase(b, status); over.push(b); }
    assert.equal(await said(over[0]!), "pending");
    assert.equal(await sweep(other), 3);
    for (const b of over) assert.deepEqual([await atProcessor(b), await said(b), (await b.stored()).booking!["payment_status"], await asked(b)], ["canceled", "ended", "failed", 1]);
    assert.equal(await sweep(), 0, "what is over is not asked about again");
    assert.deepEqual([await atProcessor(stands), await asked(stands), (await attempt(stands))["owed"]], ["requires_confirmation", 0, false]);
    assert.equal((await stands.confirm(worker)).httpStatus, 200, "and it can still be paid");
    await w.deliver(worker);
  });

  it("S3 the processor does not answer: the cancellation is stored, and it is asked until it confirms", async () => {
    const b = await opened("s3");
    w.distort((method, real) => method === "cancelPaymentIntent" ? { status: "unavailable", provider: "fake", reason: "provider_unreachable", retriable: true } : real);
    // The processor did end it. Only its own answer counts, and that was lost.
    assert.deepEqual(await cancel(b), { status: 200, body: { ok: true, payment: "pending" } });
    assert.equal((await b.stored()).booking!["status"], "cancelled_by_traveler");
    assert.equal((await attempt(b))["owed"], true);
    for (const by of [worker, other]) { assert.equal(await sweep(by), 1); assert.equal(await said(b), "pending"); }
    w.distort(null);
    assert.equal(await sweep(), 1);
    assert.deepEqual([await said(b), (await attempt(b))["owed"], await sweep()], ["ended", false, 0]);
  });

  it("S3 an attempt that we had given up, and whose end the processor still owes us, is asked for too", async () => {
    const b = await opened("s3owed");
    await w.db.query("UPDATE public.rent_buddy_booking_payments SET state='canceled', intent_state='canceled', provider_cancel_owed=true WHERE booking_id=$1", [b.booking]);
    await inDatabase(b, "cancelled");
    assert.equal(await said(b), "pending");
    assert.equal(await sweep(), 1);
    assert.deepEqual([await said(b), await atProcessor(b), (await attempt(b))["owed"]], ["ended", "canceled", false]);
  });

  for (const [when, how] of [["before", "never sent"], ["after", "reply lost"]] as const) {
    it(`S4 the worker is stopped ${when} the processor ended the payment, and another one goes on`, async () => {
      const b = await opened(`s4${when}`), gone = await fresh();
      const held = w.stall("cancelPaymentIntent"), lost = cancel(b, gone).then(() => "answered", () => "gone");
      await held.arrived;
      assert.equal((await b.stored()).booking!["status"], "cancelled_by_traveler", "stored before the processor is asked");
      held.release(how);
      assert.equal(await lost, "gone");
      assert.equal(await atProcessor(b), when === "before" ? "requires_confirmation" : "canceled");
      assert.equal(await said(b), "pending", "nobody recorded the processor's answer yet");
      assert.equal(await sweep(other), 1);
      assert.deepEqual([await said(b), await atProcessor(b)], ["ended", "canceled"]);
    });
  }

  it("S7 the processor took it before it was cancelled, and we hear of it only after: the traveller asks for that too", async () => {
    const b = await opened("s7late");
    clock(-60_000);
    assert.equal((await b.confirm(worker)).httpStatus, 200);
    assert.deepEqual(await cancel(b), { status: 200, body: { ok: true, payment: "pending" } });
    await w.deliver(worker);
    // One more entry for the same capture, as when the provider reports another fee. The first one tells when it was taken.
    await moreEntries(b, "t.idempotency_key||'0'", "1 minute");
    await sweep(); await sweep(other);
    assert.deepEqual([await said(b), await refunds(b)], ["captured", []]);
    const r = await worker.call("http", b.as.actorUserId, "POST", `/rent-a-buddy/bookings/${b.booking}/refund-request`, { reason: "cancelled" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    await w.deliver(worker);
    assert.deepEqual([await said(b), await refunds(b)], ["returned", [{ reason: "cancelled_before_service", by: "traveler" }]]);
  });

  it("S5 the payer's confirmation wins: refunded once by the rules, and nothing is left in the books", async () => {
    const b = await opened("s5"), before = await w.buddyBooks();
    clock();
    assert.equal((await b.confirm(worker)).httpStatus, 200);
    const both = await Promise.all([cancel(b, worker), cancel(b, other, b.user)]);
    assert.equal(both.filter((r) => r.status === 200).length, 1, JSON.stringify(both));
    assert.equal(await said(b), "pending");
    await Promise.all([sweep(worker), sweep(other)]);
    assert.deepEqual([await said(b), (await refunds(b)).length], ["pending", 0], "the capture is not on record yet");
    await w.deliver(worker);
    assert.equal(await said(b), "captured");
    await Promise.all([sweep(worker), sweep(other)]);
    assert.equal(await said(b), "captured", "asked for is not returned");
    assert.deepEqual(await refunds(b), [{ reason: "cancelled_before_service", by: "admin" }], "the system asked, once");
    await w.deliver(other); await Promise.all([sweep(worker), sweep(other)]);
    assert.deepEqual([await said(b), (await refunds(b)).length, (await b.stored()).payments.map((p: Json) => [p["captured"], p["refunded"]])], ["returned", 1, [[CHARGE, CHARGE]]]);
    const left = await w.buddyBooks();
    for (const k of new Set([...Object.keys(before), ...Object.keys(left)])) assert.equal(left[k] ?? 0, before[k] ?? 0, k);
  });

  for (const [status, want, rows] of [["cancelled_by_traveler", "captured", []], ["cancelled_by_buddy", "returned", [{ reason: "provider_cancelled", by: "admin" }]]] as const) {
    it(`S6 cancelled after the start and taken all the same, ${status}: ${want}`, async () => {
      const b = await opened(`s6${status.slice(-5)}`);
      clock();
      assert.equal((await b.confirm(worker)).httpStatus, 200);
      await w.db.query("UPDATE public.rent_buddy_bookings SET booking_date=current_date-2 WHERE id=$1", [b.booking]);
      await inDatabase(b, status);
      await sweep(); await w.deliver(worker);
      await moreEntries(b, "'rabpay:another-payment:captured:1:fee:0/'||t.idempotency_key", "-1 hour"); // of another payment for this booking, from before
      await sweep(other); await w.deliver(worker); await sweep();
      assert.deepEqual([await said(b), await refunds(b)], [want, rows]);
    });
  }

  it("S6 without a start no rule says what is due: it goes to support, once, and the traveller reads that", async () => {
    const b = await opened("s6none"), page = async () => (await worker.call("http", b.as.actorUserId, "GET", `/rent-a-buddy/bookings/${b.booking}/refund-request`)).body as Json;
    await w.db.query("UPDATE public.rent_buddy_bookings SET start_time=NULL WHERE id=$1", [b.booking]);
    clock(); await b.confirm(worker); await inDatabase(b, "cancelled_by_buddy"); await w.deliver(worker);
    for (const by of [worker, other, worker]) await sweep(by);
    const queue = await w.all<Json>("SELECT reporter_id=$2 AS theirs, category, status, details, admin_notes AS notes FROM public.rent_buddy_support_reports WHERE booking_id=$1", [b.booking, b.as.actorUserId]);
    assert.deepEqual(queue.map((q) => [q["theirs"], q["category"], q["status"], q["details"]]), [[true, "refund_request", "open", "Added by Portava: this booking was cancelled, and money was taken for it."]]);
    assert.match(queue[0]!["notes"], /^Needs a decision: the time of the start of the booking is not known\. The Buddy cancelled it\./);
    assert.deepEqual([await said(b), await refunds(b), (await page())["request"]["progress"]], ["captured", [], "support"]);
  });

  it("S6 a payment is looked at for 30 days, also when the time of the cancellation is missing", async () => {
    const b = await opened("s6old"); clock();
    await b.confirm(worker); await inDatabase(b, "cancelled"); await w.deliver(worker);
    const written = (days: number) => seeded("UPDATE public.rent_buddy_booking_payments SET updated_at=now()-make_interval(days=>$2) WHERE booking_id=$1", [b.booking, days]);
    const reports = async () => (await w.all<Json>("SELECT count(*)::int AS n FROM public.rent_buddy_support_reports WHERE booking_id=$1", [b.booking]))[0]!["n"];
    await w.db.query("UPDATE public.rent_buddy_bookings SET cancelled_at=now()-interval '40 days' WHERE id=$1", [b.booking]);
    await written(31); await sweep();
    assert.deepEqual(await refunds(b), []);
    await w.db.query("UPDATE public.rent_buddy_bookings SET cancelled_at=NULL, booking_date=current_date-2 WHERE id=$1", [b.booking]);
    await sweep();
    assert.equal(await reports(), 0);
    await written(29); await sweep(); await sweep(other);
    assert.deepEqual([await refunds(b), await reports()], [[], 1], "support is told once");
  });

  it("S7 paid before it was cancelled: the traveller asks for the money, as ever", async () => {
    const b = await opened("s7");
    await b.confirm(worker); await w.deliver(worker);
    assert.deepEqual(await cancel(b), { status: 200, body: { ok: true, payment: "captured" } });
    await sweep(); await sweep(other);
    assert.deepEqual([await said(b), await refunds(b)], ["captured", []]);
    const r = await worker.call("http", b.as.actorUserId, "POST", `/rent-a-buddy/bookings/${b.booking}/refund-request`, { reason: "cancelled" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    await w.deliver(worker);
    assert.deepEqual([await said(b), (await refunds(b)).length], ["returned", 1]);
  });

  /** Paid, and the capture is on record. */
  async function settled(name: string): Promise<Buddy> {
    const b = await opened(name); clock();
    assert.equal((await b.confirm(worker)).httpStatus, 200); await w.deliver(worker);
    return b;
  }
  /** What the traveller reads on the booking: the payment, and what becomes of the money. */
  const reads = async (b: Buddy, who = b.as.actorUserId) => { const k = (await worker.call("http", who, "GET", `/rent-a-buddy/bookings/${b.booking}`)).body.booking; return [k.cancelledPayment, k.moneyBack]; };
  const reports = (b: Buddy) => w.all<Json>("SELECT reporter_id=$2 AS theirs, status, admin_notes AS notes FROM public.rent_buddy_support_reports WHERE booking_id=$1", [b.booking, b.as.actorUserId]);
  const until = async (what: () => Promise<boolean>) => { for (let i = 0; i < 100 && !(await what()); i++) await new Promise((r) => setTimeout(r, 50)); };
  const BY_BUDDY = "cancelled_by_buddy";

  for (const [when, started, reason] of [["before the start", false, "cancelled_before_service"], ["after the start", true, "provider_cancelled"]] as const) it(`S9 paid, and then the Buddy cancels ${when}: it goes back without a request, once`, async () => {
    const before = await w.buddyBooks(), b = await settled(`s9${started}`);
    if (started) await w.db.query("UPDATE public.rent_buddy_bookings SET booking_date=current_date-2 WHERE id=$1", [b.booking]);
    if (started) await inDatabase(b, BY_BUDDY); else assert.deepEqual(await cancel(b, worker, b.user), { status: 200, body: { ok: true } }, "the Buddy is told nothing about the payment");
    if (!started) await until(async () => (await refunds(b)).length > 0);
    else assert.deepEqual(await refunds(b), []);
    await Promise.all([sweep(worker), sweep(other)]);
    assert.deepEqual(await refunds(b), [{ reason, by: "admin" }], "the system asked");
    assert.deepEqual([await reads(b), await reads(b, b.user)], [["captured", "by_itself"], [undefined, undefined]], "asked for is not returned");
    await w.deliver(worker); await Promise.all([sweep(worker), sweep(other)]);
    assert.deepEqual([await reads(b), (await refunds(b)).length, (await b.stored()).payments.map((p: Json) => [p["captured"], p["refunded"]]), await reports(b)], [["returned", undefined], 1, [[CHARGE, CHARGE]], []]);
    const left = await w.buddyBooks();
    for (const k of new Set([...Object.keys(before), ...Object.keys(left)])) assert.equal(left[k] ?? 0, before[k] ?? 0, k);
  });

  for (const how of ["never sent", "reply lost"] as const) it(`S9 the server stops while it asks for the refund (${how}): another one goes on with the same refund`, async () => {
    const b = await settled(`s9${how.slice(0, 5).trim()}`), gone = await fresh();
    const held = w.stall("refundPayment"), lost = cancel(b, gone, b.user).then(() => "answered", () => "gone");
    await held.arrived; held.release(how); await lost;
    assert.equal((await b.stored()).booking!["status"], BY_BUDDY);
    // The Finance branch leaves a refund alone for some minutes when somebody may still be sending it.
    await seeded("UPDATE public.rent_buddy_payment_refunds SET updated_at=now()-interval '1 hour' WHERE booking_payment_id IN (SELECT id FROM public.rent_buddy_booking_payments WHERE booking_id=$1)", [b.booking]);
    await sweep(other); await w.deliver(other); await sweep();
    assert.deepEqual([await reads(b), await refunds(b), (await b.stored()).payments.map((p: Json) => p["refunded"])], [["returned", undefined], [{ reason: "cancelled_before_service", by: "admin" }], [CHARGE]]);
  });

  it("S9 paid long before: the cancellation counts for 30 days, and not the payment", async () => {
    const b = await settled("s9old");
    await seeded("UPDATE public.rent_buddy_booking_payments SET updated_at=now()-interval '90 days' WHERE booking_id=$1", [b.booking]);
    await inDatabase(b, BY_BUDDY);
    await w.db.query("UPDATE public.rent_buddy_bookings SET cancelled_at=now()-interval '31 days' WHERE id=$1", [b.booking]);
    await sweep();
    assert.deepEqual([await refunds(b), await reads(b)], [[], ["captured", undefined]], "nobody does it by itself any more, and the page does not say so");
    await w.db.query("UPDATE public.rent_buddy_bookings SET cancelled_at=now()-interval '29 days' WHERE id=$1", [b.booking]);
    assert.deepEqual(await reads(b), ["captured", "by_itself"]);
    await sweep(); await w.deliver(worker);
    assert.deepEqual([(await refunds(b)).length, await said(b)], [1, "returned"]);
  });

  const dispute = (outcome: "won" | null) => async (b: Buddy) => {
    const ref = w.processor.control.openDispute((await attempt(b))["intent_ref"]).disputeRef; await w.deliver(worker);
    if (outcome) { w.processor.control.resolveDispute(ref, outcome); await w.deliver(worker); }
    assert.equal((await attempt(b))["state"], outcome ? "succeeded" : "disputed");
  };
  const refundFails = async (b: Buddy) => {
    const admin = randomUUID();
    const r = await b.refund(worker, { actorUserId: admin, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "s10" });
    assert.ok(r.httpStatus < 300, JSON.stringify(r)); await w.deliver(worker);
    const [row] = await w.all<Json>("SELECT r.refund_ref AS ref FROM public.rent_buddy_payment_refunds r JOIN public.rent_buddy_booking_payments p ON p.id=r.booking_payment_id WHERE p.booking_id=$1", [b.booking]);
    w.processor.control.failRefund(row!["ref"]); await w.deliver(worker);
    assert.equal((await attempt(b))["state"], "succeeded");
  };
  const DISPUTED = /^Needs a decision: there is, or was, a dispute about the payment with the payer's bank\. The Buddy cancelled it/, FAILED = /^Needs a decision: the payment provider could not complete the refund\. The Buddy cancelled it/;
  for (const [n, [what, then, why, sent]] of ([["a dispute that is open", dispute(null), DISPUTED, 0], ["a dispute that was won", dispute("won"), DISPUTED, 0], ["a refund that failed", refundFails, FAILED, 1]] as const).entries()) {
    it(`S10 ${what}, and then the Buddy cancels: a person looks first, once`, async () => {
      const b = await settled(`s10n${n}`);
      await then(b); clock();
      assert.equal((await cancel(b, worker, b.user)).status, 200);
      assert.deepEqual(await reads(b), ["captured", "support"]);
      await until(async () => (await reports(b)).length > 0);
      assert.equal((await reports(b)).length, 1, "handed over at once, without waiting for the sweep");
      await Promise.all([sweep(worker), sweep(other)]); await w.deliver(worker); await sweep();
      const page = async () => (await worker.call("http", b.as.actorUserId, "GET", `/rent-a-buddy/bookings/${b.booking}/refund-request`)).body as Json;
      const [row, ...more] = await reports(b);
      assert.deepEqual([row!["theirs"], row!["status"], more.length, (await refunds(b)).length, (await page())["request"]["progress"], (await page())["moneyBack"]], [true, "open", 0, sent, "support", "support"]);
      assert.match(row!["notes"], why);
      const r = await worker.call("http", b.as.actorUserId, "POST", `/rent-a-buddy/bookings/${b.booking}/refund-request`, { reason: "cancelled" });
      assert.deepEqual([r.status, r.body.received, (await reports(b)).length, (await refunds(b)).length], [200, true, 1, sent], "asking does not go around the person");
      await w.db.query("UPDATE public.rent_buddy_support_reports SET status='closed', updated_at=now() WHERE booking_id=$1", [b.booking]);
      await sweep();
      assert.deepEqual([(await reports(b)).length, await reads(b)], [1, ["captured", undefined]]);
    });
  }

  for (const [status, back] of [["cancelled_by_traveler", [0, CHARGE]], [BY_BUDDY, [CHARGE, CHARGE]]] as const) it(`S11 two payments, one taken before and one after ${status}: ${back[0] ? "both go back" : "only the second goes back by itself"}`, async () => {
    const b = await opened(`s11${status.slice(-5)}`); clock();
    const first = (await attempt(b))["intent_ref"];
    // An older server left two attempts open side by side: the first is set aside while the second is made.
    await seeded("UPDATE public.rent_buddy_booking_payments SET state='canceled', intent_state='canceled' WHERE booking_id=$1", [b.booking]);
    assert.equal((await b.checkout(other, CHARGE)).httpStatus, 201);
    await seeded("UPDATE public.rent_buddy_booking_payments SET state='awaiting_payment', intent_state='requires_confirmation' WHERE booking_id=$1 AND attempt_no=1", [b.booking]);
    const take = async (n: number) => {
      const [p] = await w.all<Json>("SELECT intent_ref, charge_model, recipient_ref FROM public.rent_buddy_booking_payments WHERE booking_id=$1 AND attempt_no=$2", [b.booking, n]);
      const r = await w.processor.confirmPaymentIntent({ intent: { intentRef: p!["intent_ref"], chargeModel: p!["charge_model"], recipientRef: p!["recipient_ref"] }, idempotencyKey: `s11${status}${n}`, paymentMethodRef: "fake_pm_card", returnUrl: null } as any);
      assert.equal(r.status, "ok", JSON.stringify(r)); await w.deliver(worker);
    };
    await take(1);
    assert.notEqual((await attempt(b))["intent_ref"], first);
    await w.db.query("UPDATE public.rent_buddy_bookings SET status=$2, cancelled_at=now()+interval '1 minute' WHERE id=$1", [b.booking, status]);
    await w.db.query("SELECT 1"); clock(120_000);
    // Our own record of the second capture is later than the cancellation too, as it would be.
    await w.db.query("UPDATE public.rent_buddy_bookings SET cancelled_at=now()-interval '10 seconds' WHERE id=$1", [b.booking]);
    await take(2);
    await seeded("UPDATE public.payment_transactions SET occurred_at=now()-interval '1 hour', created_at=now()-interval '1 hour' WHERE cause_id::text=$1::text AND idempotency_key LIKE (SELECT '%'||id||':captured:%' FROM public.rent_buddy_booking_payments WHERE booking_id=$1::uuid AND attempt_no=1)", [b.booking]);
    for (let i = 0; i < 3; i++) { await Promise.all([sweep(worker), sweep(other)]); await w.deliver(worker); }
    const payments = (await b.stored()).payments.map((p: Json) => [p["attempt_no"], p["captured"], p["refunded"]]).sort();
    assert.deepEqual([payments, await reports(b)], [[[1, CHARGE, back[0]], [2, CHARGE, back[1]]], []]);
    if (back[0]) return;
    const r = await worker.call("http", b.as.actorUserId, "POST", `/rent-a-buddy/bookings/${b.booking}/refund-request`, { reason: "cancelled" });
    assert.equal(r.status, 201, JSON.stringify(r.body)); await w.deliver(worker); await sweep();
    assert.deepEqual([await said(b), (await refunds(b)).map((x) => x["by"]).sort()], ["returned", ["admin", "traveler"]], "and the first when the traveller asks");
  });

  describe("S7b every other way a booking is cancelled", () => {
    const http = (by: Worker, who: string, path: string, body: Json) => by.call("http", who, "POST", `/rent-a-buddy${path}`, body) as Promise<{ status: number; body: Json }>;
    const rescue = (b: Buddy, cutoff: string) => w.db.query("INSERT INTO public.rab_late_rescues(offer_id,generation,reported_at,cutoff,policy_version,hard_return_at) SELECT id,rab_generation,now(),now()+$2::interval,1,now()+interval '3 days' FROM public.rent_buddy_bookings WHERE id=$1", [b.booking, cutoff]);
    const revision = async (b: Buddy) => (await w.all<Json>("SELECT generation, revision FROM public.rab_late_rescues WHERE offer_id=$1", [b.booking]))[0]!;
    async function plan(kind: string, state: string, members: Array<[Buddy, string]>) {
      const id = randomUUID();
      await w.db.query("INSERT INTO public.rab_service_plans(id,traveler,kind,anchor,state,initial_occurrences) VALUES($1,$2,$3,$4,$5,ARRAY[]::uuid[])", [id, members[0]![0].as.actorUserId, kind, members[0]![0].booking, state]);
      for (const [b, role] of members) await w.db.query("INSERT INTO public.rab_service_members VALUES($1,$2,$3)", [id, b.booking, role]);
      return id;
    }
    const quoted = (b: Buddy) => seeded("UPDATE public.rent_buddy_bookings SET rab_quote_version=1, rab_starts_at=now()+interval '2 days', rab_terms_digest=repeat('a',64), reviewed_total_minor=4000 WHERE id=$1", [b.booking]);
    const pilot = (b: Buddy) => seeded(`UPDATE public.rent_buddy_bookings SET rab_starts_at=now()+interval '2 days', rab_zone='UTC',
      rab_pilot_rescue_terms=jsonb_build_object('version',1,'approvalReference','local','effectiveFrom',now()-interval '1 day','effectiveTo',now()+interval '1 day') WHERE id=$1`, [b.booking]);
    /** Nobody asks the processor from here: the server is down until its sweep. */
    const system = (text: string, values: unknown[] = []) => w.db.query(text, values);
    const eventually = async (b: Buddy) => { for (let i = 0; i < 100 && await said(b) !== "ended"; i++) await new Promise((r) => setTimeout(r, 50)); };

    const atOnce: Array<[string, string, (b: Buddy) => Promise<{ status: number; body: Json }>]> = [
      ["the Buddy cancels", "cancelled_by_buddy", (b) => cancel(b, worker, b.user)],
      ["the Buddy gives a quoted booking up (rab_quote_action)", "cancelled_by_buddy", async (b) => {
        await quoted(b);
        const [r] = await w.all<Json>("SELECT buddy_id, rab_generation AS generation FROM public.rent_buddy_bookings WHERE id=$1", [b.booking]);
        return http(worker, b.user, `/bookings/${b.booking}/appointment-actions`, { action: "release", buddyId: r!["buddy_id"], quoteVersion: 1, generation: r!["generation"], actionKey: randomUUID() });
      }],
      ["the Buddy withdraws from a late booking (rab_withdraw_unserved)", "cancelled", async (b) => { await rescue(b, "1 hour"); return http(worker, b.user, `/bookings/${b.booking}/late-rescue`, { action: "withdraw", ...await revision(b) }); }],
      ["the traveller closes a late booking (rab_close_late_rescue)", "cancelled", async (b) => { await rescue(b, "1 hour"); return http(worker, b.as.actorUserId, `/bookings/${b.booking}/late-rescue`, { action: "close", ...await revision(b) }); }],
      ["the traveller asks for a replacement (rab_elect_replacement)", "cancelled", async (b) => {
        await pilot(b);
        await w.db.query("INSERT INTO public.rab_pilot_delays(booking_id,generation,eta,recorded_at) SELECT id,rab_generation,now()+interval '3 days',now() FROM public.rent_buddy_bookings WHERE id=$1", [b.booking]);
        const [r] = await w.all<Json>("SELECT rab_generation AS generation FROM public.rent_buddy_bookings WHERE id=$1", [b.booking]);
        return http(worker, b.as.actorUserId, `/bookings/${b.booking}/late-rescue`, { action: "elect", generation: r!["generation"], revision: 0 });
      }],
      ["a provider reports the assignment as lost (rab_assignment_unavailable)", "cancelled", async (b) => {
        await pilot(b);
        const [r] = await w.all<Json>("UPDATE public.rent_buddy_bookings SET rab_generation=greatest(rab_generation,1) WHERE id=$1 RETURNING buddy_id, city, category::text, rab_generation AS generation", [b.booking]);
        await w.db.query("INSERT INTO public.rab_source_contracts(kind,subject,principal,market,services,authority_reference,enabled) VALUES('provider',$1,$2,$3,ARRAY[$4]::text[],'local',true)", [r!["buddy_id"], b.user, r!["city"], r!["category"]]);
        return http(worker, b.user, `/sources/bookings/${b.booking}/assignment-unavailable`, { generation: r!["generation"] });
      }],
      ["the traveller discards a service plan (rab_plan_discard)", "cancelled_by_traveler", async (b) => {
        const id = await plan("team", "reserved", [[b, "incoming"]]);
        const [r] = await w.all<Json>("SELECT public.rab_plan_view($1,$2)->>'token' AS token", [b.as.actorUserId, id]);
        return http(worker, b.as.actorUserId, `/service-plans/${id}/decisions`, { action: "discard", token: r!["token"] });
      }],
      ["support decides a dispute for the traveller", "cancelled", async (b) => {
        const admin = randomUUID();
        await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [admin, `${admin}@local.test`]);
        await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,'Support','admin')", [admin, `support_${admin.slice(0, 8)}`]);
        await seeded("UPDATE public.rent_buddy_bookings SET status='disputed' WHERE id=$1", [b.booking]);
        await w.db.query("INSERT INTO public.rent_buddy_disputes(booking_id,raised_by,reason,status) VALUES($1,$2,(enum_range(NULL::public.rent_buddy_dispute_reason))[1],'open')", [b.booking, b.as.actorUserId]);
        return http(worker, admin, `/admin/bookings/${b.booking}/resolve-dispute`, { resolution: "Decided for the traveller", favorTraveler: true });
      }],
    ];
    for (const [n, [name, status, act]] of atOnce.entries()) it(`${name}: asked at once`, async () => {
      const b = await opened(`s7at${n}`), r = await act(b);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.doesNotMatch(JSON.stringify(r.body), /"payment"/, "only the payer is told");
      assert.equal((await b.stored()).booking!["status"], status);
      await eventually(b);
      assert.deepEqual([await said(b), await atProcessor(b), await asked(b)], ["ended", "canceled", 1]);
    });

    const bySystem: Array<[string, string, (b: Buddy) => Promise<unknown>]> = [
      ["a late booking whose time has run out (rab_expire_late_rescues)", "cancelled", async (b) => { await rescue(b, "-1 minute"); return system("SELECT public.rab_expire_late_rescues()"); }],
      ["a service plan whose time has run out (rab_expire_service_plans)", "cancelled", async (b) => {
        await plan("team", "reserved", [[b, "incoming"]]);
        await seeded("UPDATE public.rent_buddy_bookings SET rab_starts_at=now()-interval '1 day' WHERE id=$1", [b.booking]);
        return system("SELECT public.rab_expire_service_plans()");
      }],
      ["a handoff that ends with another booking of its plan (rab_plan_end_segment)", "cancelled", async (b) => {
        const first = await w.buddyBooking(worker, `s7first`, "ana", { service: 4000 });
        await quoted(first); await plan("handoff", "reserved", [[first, "incoming"], [b, "incoming"]]);
        return system("UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler', cancelled_at=now() WHERE id=$1", [first.booking]);
      }],
      ["a Buddy who is suspended or fails a check (rab_pilot_buddy_loss)", "cancelled", async (b) => { await pilot(b); return system("SELECT public.rab_pilot_buddy_loss(buddy_id) FROM public.rent_buddy_bookings WHERE id=$1", [b.booking]); }],
    ];
    for (const [n, [name, status, act]] of bySystem.entries()) it(`${name}: the sweep asks, also while Rent a Buddy is switched off`, async () => {
      const b = await opened(`s7sys${n}`);
      await act(b);
      assert.deepEqual([(await b.stored()).booking!["status"], await said(b), await atProcessor(b)], [status, "pending", "requires_confirmation"]);
      await w.db.query("UPDATE public.feature_flags SET enabled=false WHERE flag='rent_buddy_enabled'");
      try { await sweep(other); } finally { await w.db.query("UPDATE public.feature_flags SET enabled=true WHERE flag='rent_buddy_enabled'"); }
      assert.deepEqual([await said(b), await atProcessor(b), await asked(b)], ["ended", "canceled", 1]);
    });

    it("every status that the database calls cancelled is one that the sweep looks for", async () => {
      const named = await w.all<{ s: string }>("SELECT e.enumlabel AS s FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='rent_buddy_booking_status' AND e.enumlabel LIKE '%cancel%' ORDER BY 1");
      assert.deepEqual(named.map((r) => r.s), [...CANCELLED_STATUSES].sort());
    });
  });

  it("S8 many that never end do not stand in front of the others", async () => {
    const stuck = await opened("s8stuck"), b = await opened("s8");
    await inDatabase(stuck, "cancelled"); await inDatabase(b, "cancelled");
    // 450 more attempts that the processor has never heard of, all of them before the real one.
    const columns = (await w.all<{ c: string }>("SELECT column_name AS c FROM information_schema.columns WHERE table_schema='public' AND table_name='rent_buddy_booking_payments' AND is_generated='NEVER' ORDER BY ordinal_position")).map((r) => r.c);
    const own: Record<string, string> = { id: "('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid", attempt_no: "n+1", idempotency_key: "'stuck-'||n", intent_ref: "'nowhere-'||n", state: "'failed'" };
    await besideTheDrafts(w.db, () => w.db.query(`INSERT INTO public.rent_buddy_booking_payments(${columns.join()}) SELECT ${columns.map((c) => own[c] ?? `p.${c}`).join()} FROM public.rent_buddy_booking_payments p, generate_series(1,450) n WHERE p.booking_id=$1`, [stuck.booking]));
    let sweeps = 0;
    while (await atProcessor(b) !== "canceled" && sweeps < 5) { sweeps++; await sweep(sweeps % 2 ? worker : other); }
    assert.deepEqual([await atProcessor(b), sweeps], ["canceled", 1]);
    assert.equal((await w.all<Json>("SELECT count(*)::int AS n FROM public.rent_buddy_booking_payments WHERE booking_id=$1 AND intent_ref LIKE 'nowhere-%' AND (provider_cancel_owed OR state<>'canceled')", [stuck.booking]))[0]!["n"], 450, "what the processor does not know is not called ended");
    await w.db.query("DELETE FROM public.rent_buddy_booking_payments WHERE booking_id=$1 AND intent_ref LIKE 'nowhere-%'", [stuck.booking]).catch(() => {});
  });

  // Two sweeps meet on the refund's own key. Every other refusal is a surprise.
  it("no other statement was refused, and none was left unmodelled", async () => {
    for (const by of [worker, other]) {
      const { unmodelled, failed } = await by.call("bridge") as { unmodelled: unknown[]; failed: string[] };
      assert.deepEqual([unmodelled, failed.filter((f) => !/23505 .*"rbprf_key_once"/.test(f))], [[], []]);
    }
  });
});
