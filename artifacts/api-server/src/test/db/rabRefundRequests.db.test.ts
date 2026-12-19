/**
 * rabRefundRequests.db.test.ts — a traveller asks for a refund from the booking, over the real tables, the real
 * routes and real restarts (owner decisions, 2026-12-18).
 *
 *   Ana pays a Buddy USD 44.00 = 40.00 service + 4.00 tax.
 *
 * Every request goes over HTTP to a worker process of its own (paidChangeWorld.ts). The fake processor lives in the
 * parent, so what is asserted is its own record of the payment, not what a worker says about it.
 *
 *   Q1 a payment that waits for the payer is ended at the processor, and only then said to be ended
 *   Q2 two workers, three presses each, at once: one request in the queue
 *   Q3 the worker is stopped after the request was stored, before and after the processor ended the payment: another
 *      worker's sweep goes on with it
 *   Q4 the payer's confirmation wins the race: the money is refunded once, and the books come back to nothing
 *   Q5 a refund asked after the start waits for a person in the support queue, with the reason; what support writes
 *      stops the sweep and is never sent to the traveller
 *   Q6 support takes it over while the processor is being asked: what support wrote stays
 *   Q7 the sweep takes neither a Buddy's report in the same category nor one that is finished or a day old
 *   Q8 cancelled before the start, and the capture is known only after it: refunded in full, by the time that the
 *      server wrote when it cancelled the booking
 *   Q9 anybody can store reports with ids, notes and dates of their own choosing: such a one neither takes the id of the
 *      traveller's request nor stands in front of it in the sweep
 *   Q10 words that the traveller adds, from two workers at once, are all in the request that support reads
 *
 * Synthetic people and integer minor units. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, type World } from "./paidChangeWorld.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
type Buddy = Awaited<ReturnType<World["buddyBooking"]>>;
type Json = Record<string, any>;
const CHARGE = 4400;

describe("a refund request from the booking", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker, other: Worker;
  before(async () => {
    w = await paidChangeWorld();
    [worker, other] = [await w.worker(), await w.worker()];
    await w.db.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('rent_buddy_enabled',true),('payment_ledger_reads_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
  });
  after(async () => { await w?.close(); });

  const http = (by: Worker, who: string, method: string, path: string, body?: Json): Promise<{ status: number; body: Json }> => by.call("http", who, method, path, body);
  const ask = (b: Buddy, by = worker, body?: Json) => http(by, b.as.actorUserId, body ? "POST" : "GET", `/rent-a-buddy/bookings/${b.booking}/refund-request`, body);
  const told = (r: { status: number; body: Json }) => [r.status, r.body["payment"], r.body["request"]?.progress];
  const sweep = (by = worker): Promise<number> => by.call("refundRequests");
  const queue = (b: Buddy) => w.all<Json>("SELECT id, reporter_id, category::text, details, status::text, admin_notes, resolved_at IS NOT NULL AS resolved FROM public.rent_buddy_support_reports WHERE booking_id=$1 ORDER BY created_at", [b.booking]);
  /** The processor's own word on the newest attempt. */
  const atProcessor = async (b: Buddy) => {
    const [p] = await w.all<Json>("SELECT intent_ref, charge_model, recipient_ref FROM public.rent_buddy_booking_payments WHERE booking_id=$1 ORDER BY attempt_no DESC LIMIT 1", [b.booking]);
    const r = await w.processor.getPaymentIntent({ intentRef: p!["intent_ref"], chargeModel: p!["charge_model"], recipientRef: p!["recipient_ref"] });
    assert.equal(r.status, "ok");
    return (r as unknown as { value: { state: string } }).value.state;
  };
  async function opened(name: string): Promise<Buddy> {
    const b = await w.buddyBooking(worker, name, "ana", { service: 4000 });
    assert.equal((await b.checkout(worker, CHARGE)).httpStatus, 201);
    return b;
  }
  /** Through the route the app calls. */
  async function cancelled(b: Buddy, payment: string) {
    assert.deepEqual(await http(worker, b.as.actorUserId, "POST", `/rent-a-buddy/bookings/${b.booking}/cancel`, {}), { status: 200, body: { ok: true, payment } });
  }

  it("Q1 ends the payment at the processor and closes the request", async () => {
    const b = await opened("q1");
    await cancelled(b, "pending");
    assert.deepEqual(told(await ask(b)), [200, "pending", undefined]);
    assert.deepEqual(told(await ask(b, worker, { reason: "cancelled", details: "Plans changed; it's off." })), [201, "ended", "finished"]);
    assert.equal(await atProcessor(b), "canceled");
    const [row, ...more] = await queue(b);
    assert.deepEqual([more.length, row!["category"], row!["status"], row!["resolved"], row!["reporter_id"], row!["details"]],
      [0, "refund_request", "resolved", true, b.as.actorUserId, "Reason: The booking was cancelled\nPlans changed; it's off."]);
    assert.deepEqual((await b.stored()).booking, { status: "cancelled_by_traveler", payment_status: "failed" });
    assert.equal(await sweep(), 0);
  });

  it("Q2 is one request, however often and wherever it is pressed", async () => {
    const b = await opened("q2");
    await cancelled(b, "pending");
    const all = await Promise.all([worker, other, worker, other, worker, other].map((by) => ask(b, by, { reason: "cancelled" })));
    assert.deepEqual(all.map((r) => r.status).filter((s) => s !== 200), [201], JSON.stringify(all.map((r) => r.body)));
    assert.equal((await queue(b)).length, 1);
    await sweep();
    assert.deepEqual(told(await ask(b)), [200, "ended", "finished"]);
    const second = await ask(b, other, { reason: "other", details: "My bank still shows it.", after: (await queue(b))[0]!["id"] });
    assert.deepEqual([told(second), (await queue(b)).length], [[201, "ended", "support"], 2]);
  });

  for (const [when, how] of [["before", "never sent"], ["after", "reply lost"]] as const) {
    it(`Q3 the worker is stopped ${when} the processor ended the payment, and another one goes on`, async () => {
      const b = await opened(`q3${when}`), gone = await w.worker();
      await cancelled(b, "pending");
      const held = w.stall("cancelPaymentIntent");
      const lost = ask(b, gone, { reason: "cancelled" }).then(() => "answered", () => "gone");
      await held.arrived;
      const [row] = await queue(b);
      assert.equal(row!["status"], "open", "stored before the processor is asked");
      assert.match(row!["admin_notes"], /^Automatic: waiting for the payment provider to confirm\. No decision is needed yet\. \(auto [0-9a-f]{8}\)$/);
      held.release(how);
      assert.equal(await lost, "gone");
      assert.equal(await atProcessor(b), when === "before" ? "requires_confirmation" : "canceled");
      assert.deepEqual(told(await ask(b)), [200, "pending", "waiting"], "nobody recorded the processor's answer yet");
      assert.equal(await sweep(other), 1);
      assert.deepEqual(told(await ask(b)), [200, "ended", "finished"]);
      assert.equal(await atProcessor(b), "canceled");
    });
  }

  it("Q4 the payer's confirmation wins: refunded once, and nothing is left in the books", async () => {
    const b = await opened("q4"), before = await w.buddyBooks();
    assert.equal((await b.confirm(worker)).httpStatus, 200);
    await cancelled(b, "pending");
    assert.deepEqual(told(await ask(b, worker, { reason: "cancelled" })), [201, "pending", "waiting"]);
    await w.deliver(worker);
    assert.deepEqual(told(await ask(b)), [200, "captured", "waiting"]);
    await Promise.all([sweep(worker), sweep(other)]);
    assert.deepEqual(told(await ask(b)), [200, "captured", "waiting"], "asked for is not returned");
    await w.deliver(worker);
    await Promise.all([sweep(worker), sweep(other)]);
    assert.deepEqual(told(await ask(b)), [200, "returned", "finished"]);
    const refunds = await w.all<Json>("SELECT r.reason, r.requested_by_role FROM public.rent_buddy_payment_refunds r JOIN public.rent_buddy_booking_payments p ON p.id=r.booking_payment_id WHERE p.booking_id=$1", [b.booking]);
    assert.deepEqual(refunds, [{ reason: "cancelled_before_service", requested_by_role: "traveler" }]);
    assert.deepEqual((await b.stored()).payments.map((p: Json) => [p["captured"], p["refunded"]]), [[CHARGE, CHARGE]]);
    const left = await w.buddyBooks();
    for (const k of new Set([...Object.keys(before), ...Object.keys(left)])) assert.equal(left[k] ?? 0, before[k] ?? 0, k);
  });

  it("Q5 after the start a person decides, and takes the request over", async () => {
    const b = await opened("q5"), admin = randomUUID();
    await b.confirm(worker); await w.deliver(worker);
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled_by_buddy', booking_date=current_date-2 WHERE id=$1", [b.booking]);
    assert.deepEqual(told(await ask(b, worker, { reason: "no_show", details: "Nobody came." })), [201, "captured", "support"]);
    await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,'support-q5@local.test')", [admin]);
    await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,'support_q5','Support','admin')", [admin]);
    const listed = await http(worker, admin, "GET", "/rent-a-buddy/admin/support/reports?status=open");
    const mine = (listed.body["reports"] as Json[]).find((r) => r["booking_id"] === b.booking)!;
    assert.equal(mine["admin_notes"], "Needs a decision: the booking had already started when the refund was asked for. The Buddy cancelled it, which is a full refund by the rules.");
    assert.equal(mine["details"], "Reason: The Buddy did not come\nNobody came.");
    assert.equal((await http(worker, admin, "PATCH", `/rent-a-buddy/admin/support/reports/${mine["id"]}`, { status: "in_review", adminNotes: "Automatic? No: I look at it." })).status, 200);
    assert.equal(await sweep(), 0);
    const seen = await ask(b);
    assert.deepEqual(told(seen), [200, "captured", "support"]);
    assert.doesNotMatch(JSON.stringify(seen.body), /notes|I look at it/);
    assert.deepEqual((await b.stored()).payments.map((p: Json) => p["refunded"]), [0]);
  });

  it("Q6 support's words stay when it takes over in the middle", async () => {
    const b = await opened("q6"), admin = randomUUID();
    await cancelled(b, "pending");
    await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,'support-q6@local.test')", [admin]);
    await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,'support_q6','Support','admin')", [admin]);
    for (const [n, taken] of [{ adminNotes: "I called the provider." }, { status: "in_review" }].entries()) {
      const one = n ? await opened("q6b") : b;
      if (n) await cancelled(one, "pending");
      const held = w.stall("cancelPaymentIntent"), answer = ask(one, worker, { reason: "cancelled" });
      await held.arrived;
      const id = (await queue(one))[0]!["id"];
      assert.equal((await http(other, admin, "PATCH", `/rent-a-buddy/admin/support/reports/${id}`, { status: "open", ...taken })).status, 200);
      const wrote = (await queue(one))[0]!;
      held.release();
      assert.deepEqual(told(await answer), [201, "ended", "support"], "the processor ended it all the same, and a person closes the request");
      assert.deepEqual((await queue(one))[0], wrote);
    }
  });

  it("Q7 the sweep leaves what is not its own", async () => {
    const b = await opened("q7");
    await cancelled(b, "pending");
    assert.equal((await http(worker, b.user, "GET", `/rent-a-buddy/bookings/${b.booking}/refund-request`)).status, 403);
    assert.equal((await http(worker, b.user, "POST", `/rent-a-buddy/bookings/${b.booking}/support/report`, { category: "refund_request" })).status, 201);
    assert.equal(await sweep(), 0);
    assert.deepEqual((await queue(b)).map((r) => [r["status"], r["admin_notes"]]), [["open", "Needs a decision: this was not asked by the traveller of the booking."]]);
    await w.db.query("INSERT INTO public.rent_buddy_support_reports(booking_id,reporter_id,category,status,created_at) VALUES($1,$2,'refund_request','open',now()-interval '25 hours'),($1,$2,'refund_request','closed',now())", [b.booking, b.as.actorUserId]);
    assert.equal(await sweep(), 0);
    assert.equal(await atProcessor(b), "requires_confirmation");
    // The traveller asks again in the app: the old one is gone on with.
    assert.deepEqual(told(await ask(b, worker, { reason: "cancelled" })), [200, "ended", "finished"]);
    assert.equal((await queue(b)).length, 3);
  });

  it("Q8 cancelled in time, captured later: refunded in full after the start. Cancelled after the start: a person decides", async () => {
    for (const inTime of [true, false]) {
      const b = await opened(`q8${inTime}`);
      assert.equal((await b.confirm(worker)).httpStatus, 200);
      await cancelled(b, "pending");
      const [at] = await w.all<Json>("SELECT cancelled_at > now()-interval '1 minute' AS now FROM public.rent_buddy_bookings WHERE id=$1", [b.booking]);
      assert.equal(at!["now"], true, "the cancellation wrote its time");
      assert.deepEqual(told(await ask(b, worker, { reason: "cancelled" })), [201, "pending", "waiting"]);
      // Two days later. The booking began yesterday.
      await w.db.query("UPDATE public.rent_buddy_bookings SET booking_date=current_date-1, cancelled_at=now()-make_interval(days => $2) WHERE id=$1", [b.booking, inTime ? 4 : 0]);
      await w.deliver(worker);
      await sweep(other); await w.deliver(worker); await sweep(other);
      assert.deepEqual(told(await ask(b)), inTime ? [200, "returned", "finished"] : [200, "captured", "support"]);
      assert.deepEqual((await b.stored()).payments.map((p: Json) => p["refunded"]), [inTime ? CHARGE : 0]);
    }
  });

  it("Q9 reports that somebody else stored, with any id, note and date", async () => {
    const b = await opened("q9"), spy = await opened("q9spy");
    await cancelled(b, "pending");
    // The id is made from what others can know, so the stranger is there first.
    const first = await ask(b, worker, { reason: "cancelled" });
    const id = (await queue(b))[0]!["id"];
    assert.deepEqual(told(first), [201, "ended", "finished"]);
    await w.db.query("DELETE FROM public.rent_buddy_support_reports WHERE id=$1", [id]);
    await w.db.query("INSERT INTO public.rent_buddy_support_reports(id,booking_id,reporter_id,category,status) VALUES($1,$2,$3,'refund_request','open')", [id, spy.booking, spy.user]);
    const again = await ask(b, other, { reason: "cancelled" });
    assert.deepEqual([told(again), (await queue(b)).length], [[201, "ended", "support"], 1], "it is stored. The payment had ended before, so a person reads what is asked");
    assert.deepEqual([(await ask(b, worker, { reason: "cancelled" })).status, (await queue(b)).length], [200, 1], "pressed again it is the same one");

    const c = await opened("q9c"), gone = await w.worker();
    await cancelled(c, "pending");
    const held = w.stall("cancelPaymentIntent"), lost = ask(c, gone, { reason: "cancelled" }).then(() => "answered", () => "gone");
    await held.arrived; held.release("never sent"); assert.equal(await lost, "gone");
    const note = (await queue(c))[0]!["admin_notes"];
    await w.db.query("INSERT INTO public.rent_buddy_support_reports(booking_id,reporter_id,category,status,admin_notes,updated_at) SELECT $1,$2,'refund_request','open',CASE WHEN n%2=0 THEN $3::text END,CASE WHEN n%3=0 THEN '-infinity'::timestamptz ELSE '2001-01-01'::timestamptz END FROM generate_series(1,700) n",
      [c.booking, spy.user, note]);
    assert.equal(await sweep(other), 1);
    assert.equal(await atProcessor(c), "canceled");
    assert.deepEqual(told(await ask(c)), [200, "ended", "finished"]);
    assert.deepEqual(await w.all<Json>("SELECT DISTINCT admin_notes FROM public.rent_buddy_support_reports WHERE booking_id=$1 AND reporter_id=$2", [c.booking, spy.user]),
      [{ admin_notes: "Needs a decision: this was not asked by the traveller of the booking." }], "each is looked at once and then left to a person");
  });

  it("Q10 what is added from two places at once is all there", async () => {
    const b = await opened("q10");
    await b.confirm(worker); await w.deliver(worker);
    assert.deepEqual(told(await ask(b, worker, { reason: "wrong_charge", details: "First." })), [201, "captured", "support"]);
    const both = await Promise.all([ask(b, worker, { reason: "other", details: "Second, 100% \"sure\"; it's, (off)." }), ask(b, other, { reason: "other", details: "Third." })]);
    assert.deepEqual(both.map((r) => [r.status, r.body["received"]]), [[200, true], [200, true]]);
    const [row, ...more] = await queue(b);
    assert.equal(more.length, 0);
    for (const words of ["First.", "Second, 100% \"sure\"; it's, (off).", "Third."]) assert.equal(String(row!["details"]).split(words).length, 2, words);
    assert.equal(String(row!["details"]).split("\n\nAdded ").length, 3);
  });

  // Two presses meet on the request's own id, and two sweeps on the refund's own key. Every other refusal is a surprise.
  it("no other statement was refused, and none was left unmodelled", async () => {
    for (const by of [worker, other]) {
      const { unmodelled, failed } = await by.call("bridge") as { unmodelled: unknown[]; failed: string[] };
      assert.deepEqual([unmodelled, failed.filter((f) => !/23505 .*"(rent_buddy_support_reports_pkey|rbprf_key_once)"/.test(f))], [[], []]);
    }
  });
});
