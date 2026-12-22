/**
 * Asking to cancel a Trail payment, and what the processor still holds after a
 * withdrawal (migration 4395, paidChangeWorld.ts).
 *
 * The rule of trailWithdrawalFence.db.test.ts stands: nobody is told that a
 * payment is cancelled while it can still be taken. What is new is that the
 * payer or an operator can bring the end about without the carrier, and that a
 * hold ends with the permission. The processor's own 'canceled' is the proof in
 * every case: what is told is compared with the processor's file, not with what
 * a worker says about it.
 *
 * The permission, the payment and the hold are three things here, and each is
 * checked by itself. Amounts are in minor units: USD 12.00 is 1200.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import fc from "fast-check";

import { persistentPaymentProcessor, type PersistentPaymentProcessor } from "../helpers/persistentPaymentProcessor.ts";
import { rankingDigest } from "../../lib/masterRanking/rank.ts";
import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, tripTimeOrigin, removeDeletionDependency, WorkerGone, type World } from "./paidChangeWorld.ts";
import { approvedPayment, BEING_TAKEN, cancellations, DOORS, heldPayment, payment, scheduleRunner, UNNAMED, type Payment, type Schedule } from "./withdrawalSchedules.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = read("../../migrations/4395_trail_payment_cancellation.sql");
const ROLLBACK = read("../../../../../db/rollback/2026-12-18-4395-trail-payment-cancellation-rollback.sql");
const FENCE_ROLLBACK = read("../../../../../db/rollback/2026-12-18-4385-trail-capture-withdrawal-fence-rollback.sql");
const PREFLIGHT = read("../../../../../docs/qualification/rc-capture-withdrawal/preflight.sql").split("\n").filter((line) => !line.startsWith("\\")).join("\n");
const FUNCTIONS = `SELECT string_agg(pg_get_functiondef(p.oid)||coalesce(p.proacl::text,''),E'\\n' ORDER BY p.oid::regprocedure::text) FROM pg_proc p
  WHERE p.pronamespace='public'::regnamespace AND (p.proname LIKE 'trail_fare%' OR p.proname LIKE 'trail_review_action%' OR p.proname LIKE 'trail_claim%')`;
const RELEASED = { state: "canceled", capturable: 0, captured: 0, refunded: 0 }, HELD = { state: "requires_capture", capturable: 1200, captured: 0, refunded: 0 };
const TAKEN = { state: "succeeded", capturable: 0, captured: 1200, refunded: 0 };

const files = mkdtempSync(join(tmpdir(), "rumazi-processor-"));
let opened = 0;
after(() => rmSync(files, { recursive: true, force: true }));
const openProcessor = () => persistentPaymentProcessor(join(files, `${++opened}.jsonl`));

it("keeps a trip's original schedule when a later trip starts after the first departure", () => {
  let now = 1_800_000_000;
  const origin = tripTimeOrigin(() => now);
  const departure = (trip: string, hour: number) => origin(trip) + hour * 3600 + 1800 - 600;
  const first = departure("first", 1);
  now += 7200;
  assert.ok(first < now);
  assert.equal(departure("later", 1), now + 4800);
  assert.equal(departure("first", 30) - first, 29 * 3600);
  now += 60;
  assert.equal(departure("later", 1), now + 4740);
});

describe("cancelling a Trail payment, and releasing its hold", { skip: !HAVE_DB }, () => {
  let w: World, processor: PersistentPaymentProcessor, worker: Worker, other: Worker, made = 0;
  before(async () => { processor = openProcessor(); w = await paidChangeWorld({ processor: processor.provider }); [worker, other] = [await w.worker(), await w.worker()]; });
  after(async () => { await w?.close(); processor?.close(); });
  const held = (by = worker, on = {}) => heldPayment(w, by, `Day ${++made}`, on);
  const taken = (p: Payment) => processor.attempts(p.instruction).filter((a) => a.effect).length;
  const standing = (p: Payment) => w.standing(p.instruction);
  const cancels = (p: Payment) => w.operations.filter((o) => o.method === "cancelPaymentIntent" && o.key.endsWith(p.instruction)).map((o) => o.outcome);
  const unreachable = (call: "cancelPaymentIntent" | "capturePaymentIntent" | "refundPayment") => processor.provider.control.script.failNextOperation(call, "provider_unreachable");
  /** A capture claimed by a worker and not yet at the processor. */
  const claimed = async (p: Payment, by = worker) => {
    const late = w.stall("capturePaymentIntent"), slow = p.act("capture", by);
    const early = slow.then((r) => { throw new Error(`the capture ended before it reached the processor: ${JSON.stringify(r)}`); });
    early.catch(() => {});
    // Only after the race: cancelling the stall settles `arrived` as well, and would hide the reason.
    try { await Promise.race([late.arrived, early]); } catch (why) { late.cancel(); throw why; }
    return { slow, release: late.release };
  };
  /** The same, and its worker is gone before the processor heard of it. Nothing will ever send it again by itself. */
  const neverSent = async (on = {}) => {
    const gone = await w.worker(), p = await held(worker, on), capture = await claimed(p, gone);
    capture.release("never sent");
    await assert.rejects(capture.slow, WorkerGone);
    assert.deepEqual([await p.pending(), await standing(p)], [true, HELD]);
    return p;
  };
  const shown = async (p: Payment, by = other) => { const r = await p.row(by); return { state: r.state, pending: r.capture_pending, withdrawn: r.withdrawn, asked: r.cancel_requested, may_ask: r.can_request_cancel, hold: r.hold }; };
  const CANCELED = { state: "canceled", pending: false, withdrawn: true, asked: true, may_ask: false, hold: "released" };
  const respond = async (p: Payment, who: "ana" | "ben", action: string) => {
    const mine = await p.booking.read(who), { private_walks: _, ...facts } = mine.my_facts;
    return other.call("http", w.id[who], "POST", `/trips/${p.trip}/plan/whole-trails/${p.booking.request}/responses`, { action, version: p.booking.version, expected: mine.revision,
      ...(action === "share" ? { facts } : action === "withdraw" ? {} : { quote: p.booking.quote, generation: mine.generation }) });
  };
  /** The payment as operators see it, or null when it is not on their list. */
  const listedOpen = async (p: Payment) => {
    let after: string | null = null;
    do { const page = await other.call("open", after); const hit = page.payments.find((o: { instruction: string }) => o.instruction === p.instruction); if (hit) return hit; after = page.next; } while (after);
    return null;
  };
  const dueAgain = () => w.all("UPDATE public.trail_fare_instructions SET release_tried_at=release_tried_at-interval '1 day' WHERE release_tried_at IS NOT NULL RETURNING 1");
  /** Everything another test left behind is settled first, so that a sweep's counts are about this test alone. */
  const sweptClean = async () => { await dueAgain(); await other.call("sweep", 100); await w.all("UPDATE public.trail_fare_instructions SET release_tried_at='infinity' WHERE withdrawn_at IS NOT NULL"); };

  // ── the payer, without the carrier ─────────────────────────────────────────
  for (const late of ["never arrives", "arrives after the cancellation"] as const) {
    it(`K1 a claimed capture that ${late}: the payer's request ends it at the processor, and only then is it called cancelled`, async () => {
      const p = await held(), gone = await w.worker(), capture = await claimed(p, gone);
      if (late === "never arrives") { capture.release("never sent"); await assert.rejects(capture.slow, WorkerGone); }
      assert.deepEqual(await shown(p), { state: "held", pending: true, withdrawn: false, asked: false, may_ask: true, hold: "held" });
      for (const door of DOORS.filter((d) => d !== "withdraw")) assert.equal((await p.ask(door, other)).confirmed, false, door);
      assert.deepEqual(await p.act("request_cancel", other), { state: "canceled" });
      assert.deepEqual([await standing(p), await shown(p)], [RELEASED, CANCELED]);
      if (late !== "never arrives") { capture.release(); assert.deepEqual(await capture.slow, { state: "canceled" }, "the late worker is told what happened"); }
      for (const by of [worker, other]) assert.equal(await p.act("capture", by), null);
      assert.deepEqual([taken(p), (await standing(p))!.captured, await p.pending(), (await p.ask("fare withdraw", other)).confirmed], [0, 0, false, true]);
      await w.deliver(other, { duplicates: 1 });
      assert.deepEqual([await p.journal(), await shown(p)], [[], CANCELED]);
      await gone.stop().catch(() => {});
    });
  }

  for (const when of ["before", "after"] as const) {
    it(`K2 the cancellation's reply is lost ${when} the processor heard of it: it stays a request until the processor's answer is read`, async () => {
      const p = await neverSent(), gone = await w.worker();
      w.loseReply("cancelPaymentIntent", when);
      await assert.rejects(p.act("request_cancel", gone), WorkerGone);
      if (when === "before") {
        assert.deepEqual([await standing(p), await shown(p)], [HELD, { state: "held", pending: true, withdrawn: false, asked: true, may_ask: false, hold: "releasing" }]);
        const told = await p.ask("fare withdraw", other);
        assert.deepEqual([told.confirmed, told.status, BEING_TAKEN.test(told.body.message)], [false, 409, true]);
        assert.deepEqual(await p.act("request_cancel", other), { state: "canceled" }, "asking again sends it again");
      } else assert.deepEqual(await p.recorded(), { captured: false, canceled: false }, "nothing here knows it yet");
      assert.deepEqual([await shown(p), taken(p), await p.recorded()], [CANCELED, 0, { captured: false, canceled: true }]);
    });
  }

  it("K3 the processor does not answer the cancellation: pending, and a capture that then lands is reported as taken", async () => {
    const p = await held(), capture = await claimed(p);
    unreachable("cancelPaymentIntent");
    assert.deepEqual(await p.act("request_cancel", other), { state: "reconciling" });
    assert.deepEqual([await standing(p), (await shown(p)).pending, (await shown(p)).withdrawn], [HELD, true, false]);
    capture.release();
    assert.deepEqual(await capture.slow, { state: "captured" });
    assert.deepEqual(await shown(p), { state: "captured", pending: false, withdrawn: true, asked: true, may_ask: false, hold: "none" });
    assert.deepEqual([taken(p), await standing(p)], [1, TAKEN]);
    await w.deliver(other, { duplicates: 1 });
    assert.deepEqual((await p.journal()).map((t) => t.kind), ["capture"]);
  });

  it("K3b the capture times out: whether it took effect or not, the request to cancel answers with what really happened", async () => {
    const without = await held();
    unreachable("capturePaymentIntent");
    assert.deepEqual(await without.act("capture", worker), { state: "reconciling" });
    assert.deepEqual([await without.pending(), taken(without)], [true, 0]);
    assert.deepEqual(await without.act("request_cancel", other), { state: "canceled" });
    assert.deepEqual([await standing(without), await shown(without)], [RELEASED, CANCELED]);

    const gone = await w.worker(), did = await held(), capture = await claimed(did, gone);
    capture.release("reply lost");
    await assert.rejects(capture.slow, WorkerGone);
    assert.deepEqual([await did.recorded(), taken(did)], [{ captured: false, canceled: false }, 1], "taken, and nothing here knows it");
    assert.deepEqual(await did.act("request_cancel", other), { state: "captured" });
    assert.deepEqual([await standing(did), (await shown(did)).state, (await shown(did)).hold, cancels(did)], [TAKEN, "captured", "none", []]);
  });

  it("K3c the capture overtakes the cancellation on its way: one outcome, and both are told that one", async () => {
    const p = await held(), capture = await claimed(p), late = w.stall("cancelPaymentIntent"), asked = p.act("request_cancel", other);
    await late.arrived;
    capture.release();
    assert.deepEqual(await capture.slow, { state: "captured" });
    late.release();
    assert.deepEqual(await asked, { state: "captured" });
    assert.deepEqual([taken(p), cancels(p), await standing(p)], [1, ["failed:illegal_state"], TAKEN]);
  });

  it("K4 the same request twice, from two workers at once and again later: one cancellation, and every answer the same", async () => {
    const p = await neverSent();
    assert.deepEqual(await Promise.all([p.act("request_cancel", worker), p.act("request_cancel", other), p.act("request_cancel", worker)]), Array(3).fill({ state: "canceled" }));
    const [first] = await w.all("SELECT cancel_requested_at, withdrawn_at FROM public.trail_fare_instructions WHERE id=$1", [p.instruction]);
    assert.deepEqual(await p.act("request_cancel", other), { state: "canceled" });
    assert.deepEqual(await w.all("SELECT cancel_requested_at, withdrawn_at FROM public.trail_fare_instructions WHERE id=$1", [p.instruction]), [first], "the first request is the one on record");
    // The processor takes one of them. Who comes second is refused there, reads the payment, and answers the same.
    assert.deepEqual([cancels(p).filter((o) => o === "ok:canceled").length, cancels(p).filter((o) => !/^(ok:canceled|failed:illegal_state)$/.test(o))], [1, []]);
    assert.deepEqual([await standing(p), taken(p)], [RELEASED, 0]);
  });

  it("K5 asked for a payment that is not being taken, or is somebody else's, or was taken", async () => {
    const unsent = await approvedPayment(w, worker, `Day ${++made}`);
    assert.deepEqual(await unsent.act("request_cancel", other), { state: "withdrawn" });
    assert.equal(await unsent.act("place_hold", worker), null, "and nothing can be sent for it afterwards");
    const only = await held();
    assert.deepEqual(await only.act("request_cancel", other), { state: "canceled" });
    assert.deepEqual([await standing(only), await shown(only)], [RELEASED, CANCELED]);
    const his = await held();
    assert.equal(await other.call("decide", his.booking.scope("ana"), { action: "request_cancel", instruction: his.instruction }), null);
    assert.deepEqual([await standing(his), (await shown(his)).asked], [HELD, false]);
    assert.deepEqual(await his.act("capture", worker), { state: "captured" });
    assert.deepEqual(await his.act("request_cancel", other), { state: "captured" });
    assert.deepEqual([(await shown(his)).asked, await standing(his), cancels(his)], [false, TAKEN, []], "nothing was left to ask for");
  });

  // ── the operator, without the carrier ──────────────────────────────────────
  it("K6 an operator finds a capture that was never sent and cancels it at the processor; the first case stays on record", async () => {
    const p = await neverSent(), admin = w.id.admin, second = randomUUID(), find = () => listedOpen(p);
    const listed = await find();
    assert.deepEqual([listed.trip, listed.request, listed.payer, listed.amount, listed.currency, listed.linked, listed.over, listed.permission_ended_at, listed.operator_case], [p.trip, p.booking.request, w.id.ben, 1200, "USD", true, false, null, null]);
    assert.ok(listed.capture_started_at && listed.last_verified.state === "requires_capture", JSON.stringify(listed));
    for (const bad of ["", "abc", "a case with spaces", "x".repeat(129)]) assert.deepEqual(await other.call("operator", admin, p.instruction, bad), { error: "invalid" }, bad);
    assert.deepEqual(await other.call("operator", admin, randomUUID(), "CASE-1"), { error: "not_found" });
    assert.deepEqual([await standing(p), (await shown(p)).asked], [HELD, false]);

    unreachable("cancelPaymentIntent");
    assert.deepEqual(await other.call("operator", admin, p.instruction, "CASE-1"), { state: "reconciling" });
    const waiting = await find();
    assert.deepEqual([waiting.operator_case, !!waiting.operator_canceled_at, !!waiting.permission_ended_at, (await shown(p)).pending, (await p.ask("fare withdraw", other)).confirmed], ["CASE-1", true, true, true, false], "asked for, and said to nobody as done");
    assert.deepEqual(await other.call("operator", second, p.instruction, "CASE-2"), { state: "canceled" });
    assert.deepEqual(await w.all("SELECT operator_case, operator_canceled_by FROM public.trail_fare_instructions WHERE id=$1", [p.instruction]), [{ operator_case: "CASE-1", operator_canceled_by: admin }]);
    assert.deepEqual([await standing(p), await shown(p), await find()], [RELEASED, CANCELED, null]);
  });

  it("K6b an operator cannot end a payment that nobody withdrew or started, and is told when one was taken", async () => {
    const p = await held();
    assert.deepEqual(await other.call("operator", w.id.admin, p.instruction, "CASE-3"), { error: "conflict" });
    assert.deepEqual([await standing(p), await shown(p)], [HELD, { state: "held", pending: false, withdrawn: false, asked: false, may_ask: false, hold: "held" }]);
    const gone = await w.worker(), capture = await claimed(p, gone);
    capture.release("reply lost");
    await assert.rejects(capture.slow, WorkerGone);
    assert.deepEqual(await other.call("operator", w.id.admin, p.instruction, "CASE-3"), { state: "captured" });
    assert.deepEqual([await standing(p), cancels(p)], [TAKEN, []]);
  });

  for (const lost of ["before", "after"] as const) {
    it(`K6c the processor's answer to a payment's creation is lost ${lost} it was made: after the withdrawal it is asked for again under the same key, and ended`, async () => {
      await sweptClean();
      const gone = await w.worker(), p = await approvedPayment(w, worker, `Day ${++made}`), refuseCreation = () => processor.provider.control.script.failNextOperation("createPaymentIntent", "provider_unreachable");
      w.loseReply("createPaymentIntent", lost);
      await assert.rejects(p.act("place_hold", gone), WorkerGone);
      refuseCreation();
      assert.deepEqual(await p.act("withdraw", other), { withdrawn: true, state: "reconciling", hold: "releasing" }, "the permission ended; the rest is not known");
      const open = await listedOpen(p);
      assert.deepEqual([open.linked, open.last_verified], [false, null]);
      refuseCreation();
      assert.deepEqual(await other.call("operator", w.id.admin, p.instruction, "CASE-4"), { state: "reconciling" }, "not found is not cancelled");
      assert.deepEqual([(await shown(p)).state, (await shown(p)).hold], ["reconciling", "releasing"]);
      assert.deepEqual(await other.call("sweep"), { tried: 1, released: 1, taken: 0, waiting: 0 });
      const created = w.operations.filter((o) => o.method === "createPaymentIntent" && o.key === `trail-fare:${p.instruction}` && o.intent);
      assert.deepEqual([new Set(created.map((o) => o.intent)).size, cancels(p), taken(p), (await standing(p))!.state], [1, ["ok:canceled"], 0, "canceled"], "one payment, never two");
      assert.deepEqual([await p.recorded(), (await shown(p)).state, (await shown(p)).hold, await listedOpen(p)], [{ captured: false, canceled: true }, "canceled", "released", null]);
    });
  }

  it("K6d a payment whose reference never came back: the webhook that brings it ends it too, and so does the withdrawal itself", async () => {
    for (const by of ["the webhook", "the withdrawal"] as const) {
      const gone = await w.worker(), p = await approvedPayment(w, worker, `Day ${++made}`);
      w.loseReply("createPaymentIntent", "after");
      await assert.rejects(p.act("place_hold", gone), WorkerGone);
      if (by === "the webhook") processor.provider.control.script.failNextOperation("createPaymentIntent", "provider_unreachable");
      assert.deepEqual(await p.act("withdraw", other), { withdrawn: true, ...(by === "the webhook" ? { state: "reconciling", hold: "releasing" } : { state: "canceled", hold: "released" }) });
      if (by === "the webhook") await w.deliver(other, {});
      assert.deepEqual([await p.recorded(), (await standing(p))!.state, (await shown(p)).hold], [{ captured: false, canceled: true }, "canceled", "released"], by);
    }
  });

  for (const how of ["the trip was cancelled", "the review was closed", "the payer is no longer on the trip", "its time passed", "the carrier cancelled the booking"] as const) {
    it(`K19 a hold nobody withdrew, and ${how}: an operator finds it and can have it released`, async () => {
      const p = await held(), end = {
        "the trip was cancelled": "UPDATE public.trips SET status='cancelled' WHERE id=$1",
        "the review was closed": "UPDATE public.trail_itinerary_requests SET active=false WHERE id=$1",
        "the payer is no longer on the trip": "DELETE FROM public.trip_members WHERE trip_id=$1 AND user_id=$2",
        "its time passed": "UPDATE public.trail_fare_instructions SET valid_until=1 WHERE id=$1",
        "the carrier cancelled the booking": "UPDATE public.trail_fare_bookings b SET cancellation_receipt='R' FROM public.trail_fare_instructions g WHERE g.id=$1 AND b.issuer=g.issuer AND b.booking=g.booking",
      }[how], ids = { "the trip was cancelled": [p.trip], "the review was closed": [p.booking.request], "the payer is no longer on the trip": [p.trip, w.id.ben], "its time passed": [p.instruction], "the carrier cancelled the booking": [p.instruction] }[how];
      assert.equal(await listedOpen(p), null);
      const s = await w.session();
      try { await s.query("SET session_replication_role='replica'"); await s.query(end, ids); } finally { await s.end(); }
      const open = await listedOpen(p);
      assert.deepEqual([open?.over, open?.permission_ended_at, open?.capture_started_at], [true, null, null]);
      assert.equal(await p.act("capture", worker), null, "it cannot be taken any more");
      assert.deepEqual([await standing(p), await other.call("operator", w.id.admin, p.instruction, "CASE-6")], [HELD, { state: "canceled" }]);
      assert.deepEqual([await standing(p), await listedOpen(p), taken(p)], [RELEASED, null, 0]);
    });
  }

  for (const who of ["the payer", "somebody else"] as const) {
    it(`K19b a hold nobody withdrew, and ${who} stated their limits again: it can never be taken, so an operator finds it and can have it released`, async () => {
      const p = await held();
      assert.deepEqual([await listedOpen(p), await other.call("operator", w.id.admin, p.instruction, "CASE-7")], [null, { error: "conflict" }], "while it can still be taken, only its payer can end it");
      assert.equal((await respond(p, who === "the payer" ? "ben" : "ana", "share")).status, 200);
      assert.deepEqual([(await listedOpen(p))?.over, await standing(p), await p.act("capture", worker)], [true, HELD, null]);
      // Everybody approves the new terms. The payment for the old ones stays out of reach.
      await p.booking.agree();
      assert.deepEqual([(await listedOpen(p))?.over, await p.act("capture", worker), (await p.row(other)).capture_blocked], [true, null, "terms_changed"]);
      assert.deepEqual([await other.call("operator", w.id.admin, p.instruction, "CASE-7"), await standing(p), await listedOpen(p), taken(p)], [{ state: "canceled" }, RELEASED, null, 0]);
    });
  }

  // ── the hold ───────────────────────────────────────────────────────────────
  for (const door of DOORS) {
    it(`K7 ${door} is confirmed while a worker is about to place the hold: the hold is refused`, async () => {
      const p = await approvedPayment(w, worker, `Day ${++made}`), late = w.stall("confirmPaymentIntent"), slow = p.act("place_hold", worker);
      await late.arrived;
      const told = await p.ask(door, other);
      assert.deepEqual([told.confirmed, told.body.hold], [true, "released"], JSON.stringify(told));
      late.release();
      assert.deepEqual(await slow, { state: "canceled" });
      assert.deepEqual([await standing(p), await p.act("place_hold", other), await p.act("capture", other)], [RELEASED, null, null]);
    });

    it(`K7b ${door} is confirmed, the processor cannot be asked, and the hold lands after it: said as not released, and released by the worker that placed it`, async () => {
      const p = await approvedPayment(w, worker, `Day ${++made}`), late = w.stall("confirmPaymentIntent"), slow = p.act("place_hold", worker);
      await late.arrived;
      unreachable("cancelPaymentIntent");
      const told = await p.ask(door, other);
      assert.deepEqual([told.confirmed, told.body.hold], [true, "releasing"], JSON.stringify(told));
      late.release();
      assert.deepEqual(await slow, { state: "canceled" }, "not called held");
      assert.deepEqual([await standing(p), (await shown(p)).hold, taken(p)], [RELEASED, "released", 0]);
    });
  }

  for (const then of ["the sweep", "the processor's webhook", "the payer's next look and another try"] as const) {
    it(`K8 a hold lands after the withdrawal and its worker dies: ${then} releases it`, async () => {
      await sweptClean();
      const gone = await w.worker(), p = await approvedPayment(w, worker, `Day ${++made}`), late = w.stall("confirmPaymentIntent"), slow = p.act("place_hold", gone);
      slow.catch(() => {});
      await late.arrived;
      unreachable("cancelPaymentIntent");
      assert.deepEqual(await p.act("withdraw", other), { withdrawn: true, state: "reconciling", hold: "releasing" });
      late.release("reply lost");
      await assert.rejects(slow, WorkerGone);
      assert.deepEqual([await standing(p), (await shown(p)).withdrawn, (await shown(p)).hold, (await shown(p)).pending], [HELD, true, "releasing", false], "withdrawn and held at the same time, and each said as it is");
      if (then === "the sweep") assert.deepEqual(await other.call("sweep"), { tried: 1, released: 1, taken: 0, waiting: 0 });
      else if (then === "the processor's webhook") await w.deliver(other, { duplicates: 1 });
      else assert.deepEqual(await p.act("withdraw", other), { withdrawn: true, state: "canceled", hold: "released" });
      assert.deepEqual([await standing(p), (await shown(p)).hold], [RELEASED, "released"]);
      assert.deepEqual(await other.call("sweep"), { tried: 0, released: 0, taken: 0, waiting: 0 });
    });
  }

  it("K9 several workers sweep the same list at once: each payment is taken by one of them, and a failed try waits longer each time", async () => {
    await sweptClean();
    const all: Payment[] = [];
    for (let n = 0; n < 5; n++) {
      const p = await held();
      unreachable("cancelPaymentIntent");
      assert.deepEqual(await p.act("withdraw", other), { withdrawn: true, state: "reconciling", hold: "releasing" });
      all.push(p);
    }
    const third = await w.worker(), runs = await Promise.all([worker, other, third].map((by) => by.call("sweep", 100)));
    const sum = (key: string) => runs.reduce((n: number, r: any) => n + r[key], 0);
    assert.deepEqual([sum("tried"), sum("released"), await other.call("sweep", 100)], [5, 5, { tried: 0, released: 0, taken: 0, waiting: 0 }], JSON.stringify(runs));
    for (const p of all) assert.deepEqual([await standing(p), cancels(p).filter((o) => o === "ok:canceled").length], [RELEASED, 1]);

    const q = await held(), tries = () => w.one<number>("SELECT release_tries FROM public.trail_fare_instructions WHERE id=$1", [q.instruction]);
    unreachable("cancelPaymentIntent");
    await q.act("withdraw", other);
    for (const [wait, n] of [[30, 1], [60, 2], [120, 3]] as const) {
      unreachable("cancelPaymentIntent");
      assert.deepEqual(await other.call("sweep"), { tried: 1, released: 0, taken: 0, waiting: 1 });
      const past = (seconds: number) => w.all("UPDATE public.trail_fare_instructions SET release_tried_at=statement_timestamp()-make_interval(secs=>$2) WHERE id=$1", [q.instruction, seconds]);
      assert.equal(await tries(), n);
      await past(wait * 2 - 5);
      assert.deepEqual(await other.call("sweep"), { tried: 0, released: 0, taken: 0, waiting: 1 }, `not before ${wait * 2} s, and still counted`);
      await past(wait * 2 + 5);
    }
    assert.deepEqual([await standing(q), (await shown(q)).hold], [HELD, "releasing"]);
    assert.deepEqual(await other.call("sweep"), { tried: 1, released: 1, taken: 0, waiting: 0 }, "the fourth try is answered");
    assert.deepEqual([await standing(q), (await shown(q)).hold], [RELEASED, "released"]);
    // A processor that keeps its answer to a key would repeat the first failure for ever.
    const keys = w.operations.filter((o) => o.method === "cancelPaymentIntent" && o.key.endsWith(q.instruction)).map((o) => o.key);
    assert.deepEqual([keys.length, new Set(keys).size], [5, 5], "each try has its own key");
    await third.stop();
  });

  it("K9b a sweep that meets a capture already on its way: what the processor did first stands, and is what everybody reads", async () => {
    await sweptClean();
    for (const first of ["the capture", "the sweep"] as const) {
      const p = await held(), capture = await claimed(p);
      unreachable("cancelPaymentIntent");
      assert.deepEqual(await p.act("request_cancel", other), { state: "reconciling" });
      if (first === "the capture") { capture.release(); assert.deepEqual(await capture.slow, { state: "captured" }); }
      const run = await other.call("sweep");
      assert.deepEqual(run, first === "the capture" ? { tried: 0, released: 0, taken: 0, waiting: 0 } : { tried: 1, released: 1, taken: 0, waiting: 0 }, first);
      if (first === "the sweep") { capture.release(); assert.deepEqual(await capture.slow, { state: "canceled" }); }
      assert.deepEqual([await standing(p), taken(p), (await shown(p)).state], first === "the capture" ? [TAKEN, 1, "captured"] : [RELEASED, 0, "canceled"], first);
    }
  });

  it("K9c a processor that never answers about one payment: the sweep goes on with the others and ends", async () => {
    await sweptClean();
    const all: Payment[] = [];
    for (let n = 0; n < 3; n++) { const p = await held(); unreachable("cancelPaymentIntent"); await p.act("withdraw", other); all.push(p); }
    const third = await w.worker(), never = w.stall("cancelPaymentIntent"), run = await third.call("sweep", 100, 1500);
    assert.deepEqual(run, { tried: 3, released: 2, taken: 0, waiting: 1 });
    never.release();
    await dueAgain(); await other.call("sweep");
    for (const p of all) assert.deepEqual([await standing(p), taken(p)], [RELEASED, 0]);
    await third.stop();
  });

  it("K10 a worker that does not release holds: its withdrawal stands, and the next sweep lets the hold go", async () => {
    await sweptClean();
    const older = await w.worker(process.env["PAID_CHANGE_OLDER_WORKER"], UNNAMED), p = await held(older);
    const told = await p.act("withdraw", older);
    assert.equal(told.withdrawn, true);
    assert.deepEqual([await standing(p), await p.act("capture", older)], [HELD, null]);
    assert.deepEqual(await other.call("sweep"), { tried: 1, released: 1, taken: 0, waiting: 0 });
    assert.deepEqual([await standing(p), taken(p)], [RELEASED, 0]);
    await older.stop();
  });

  // ── other quotes, other reviews, other people ──────────────────────────────
  for (const sent of [false, true]) {
    it(`K11 an earlier quote's capture has no outcome: it blocks the review's two payment answers, and the new quote's own permission${sent ? ", already held," : ""} can be withdrawn`, async () => {
      const p = await held(worker, { limit: 5000 }), capture = await claimed(p), requoted = await p.booking.requote();
      await requoted.share({ ben: 5000 }); await requoted.agree(); requoted.confirm(`another-${made}`);
      const own = payment(w, requoted, await w.authorize(other, requoted, "ben"), p.trip);
      assert.notEqual(own.instruction, p.instruction);
      if (sent) assert.deepEqual(await own.act("place_hold", other), { state: "held" });
      for (const door of ["withdraw_payment", "decline_payment"] as const) {
        const told = await own.ask(door, other);
        assert.deepEqual([told.confirmed, told.status, told.body.reason], [false, 409, "capture_started"], door);
      }
      assert.deepEqual(await own.act("withdraw", other), sent ? { withdrawn: true, state: "canceled", hold: "released" } : { withdrawn: true });
      assert.equal(await own.act(sent ? "capture" : "place_hold", other), null, "the new permission has ended");
      assert.deepEqual([await shown(p), await standing(p)], [{ state: "held", pending: true, withdrawn: false, asked: false, may_ask: true, hold: "held" }, HELD], "and the old payment is as it was");
      assert.equal((await p.ask("fare withdraw", other)).confirmed, false);
      capture.release();
      assert.deepEqual(await capture.slow, { state: "captured" });
      assert.deepEqual([taken(p), taken(own), (await shown(p)).state], [1, 0, "captured"]);
      assert.equal((await own.ask("withdraw_payment", other)).confirmed, true, "nothing is in the way any more");
    });
  }

  /** A payment that was taken goes back through the carrier's credit, all of it or a part. */
  /** The token of the refund that `who` is offered. If the credit is held, an operator says first that nothing went back by hand for it. */
  const offered = async (p: { booking: Payment["booking"]; instruction: string }, who: "ana" | "ben"): Promise<string> => {
    const offer = async () => (await other.call("history", w.id[who], p.booking.locator.trip)).find((x: any) => x.id === p.instruction).refund_offer;
    const first = await offer(); if (first) return first.token;
    assert.equal((await other.call("byHand", w.id.admin, p.instruction, { entry: randomUUID(), case: "CASE-NOTHING", amount_minor: 0 })).error, undefined, "nothing is offered, and no credit is held either");
    return (await offer()).token;
  };
  const goesBack = async (p: { booking: Payment["booking"]; instruction: string }, who: "ana" | "ben", minor: number) => {
    p.booking.credit(`back-${randomUUID().slice(0, 8)}`, who, minor);
    const { state } = await other.call("decide", p.booking.scope(who), { action: "request_refund", instruction: p.instruction, token: await offered(p, who) });
    await w.deliver(other); // a further credit is only taken once this one is in the books
    return state;
  };
  /** What the payer reads about paying: may they, and if not, why. */
  const paying = async (p: Payment, who: "ana" | "ben" = "ben") => { const r = (await other.call("history", w.id[who], p.trip)).find((x: any) => x.id === p.instruction); return r.can_capture ? "may pay" : r.capture_blocked ?? null; };
  // Until 2026-12-19 both were charged, because the booking references differ. The owner decided that the new charge for
  // the same activity waits until the old payment is settled, and if that one was taken, until it is refunded in full.
  it("K12 a replaced review: the new one is approved and held, and it is only charged once the old payment has come back in full", async () => {
    const p = await held(worker, { limit: 9000 }), capture = await claimed(p);
    const next = await p.day.offer({ shares: { ben: 1200 } });
    await next.share({ ben: 9000 }); await next.agree(); next.confirm(`replacement-${made}`);
    const own = payment(w, next, await w.authorize(other, next, "ben"), p.trip);
    const asks = async () => { const r = await next.read("ben"); return [r.payment_approved, r.earlier_pending_fares, r.earlier_taken_fares]; }, line = next.locator.line;
    assert.deepEqual([await own.act("place_hold", other), await own.act("capture", other), await paying(own), await asks()], [{ state: "held" }, null, "earlier_pending", [true, [line], []]], "an old capture does not stop a new review, and it does stop its charge");
    assert.deepEqual([await shown(p), (await shown(own)).state], [{ state: "held", pending: true, withdrawn: false, asked: false, may_ask: true, hold: "held" }, "held"]);
    assert.deepEqual([(await listedOpen(p)).blocks_new_fare, await listedOpen(own)], [true, null], "the operator has the old one, and the new one only waits");
    assert.ok((await other.call("pendingPayers", p.trip)).includes(w.id.ben));
    assert.equal(await p.act("capture", other), null, "nobody can start the old one again");
    capture.release();
    assert.deepEqual(await capture.slow, { state: "captured" });
    for (const each of [p, own]) { await each.act("capture", worker); await each.act("capture", other); }
    await w.deliver(other, { duplicates: 2 });
    assert.deepEqual([[p, own].map(taken), (await p.journal()).length, await other.call("pendingPayers", p.trip)], [[1, 0], 1, []]);
    const open = async () => { const o = await listedOpen(p); return o && [o.taken, o.blocks_new_fare, o.others_unpaid]; };
    assert.deepEqual([await paying(own), await asks(), await open()], ["earlier_taken", [true, [], [line]], [true, true, false]]);
    assert.deepEqual([await goesBack(p, "ben", 500), await own.act("capture", other), await paying(own), (await open())?.[1]], ["partially_refunded", null, "earlier_taken", true], "a part is not all of it");
    assert.deepEqual([await goesBack(p, "ben", 700), await paying(own), await asks(), await open()], ["refunded", "may pay", [true, [], []], null]);
    assert.deepEqual([await own.act("capture", other), [p, own].map(taken)], [{ state: "captured" }, [1, 1]], "each booking was charged once, the second after the first had come back");
  });

  it("K12b the replacement is for the very same booking: while the old payment has no outcome, and after it, there is no second payment to make", async () => {
    const p = await held(worker, { limit: 9000 }), capture = await claimed(p), ref = `day-${made}`;
    const next = await p.day.offer({ shares: { ben: 1200 } });
    await next.share({ ben: 9000 }); await next.agree(); next.confirm(ref);
    const again = async () => {
      const scope = next.scope("ben"), offer = (await other.call("review", scope)).offers.find((o: { line: number }) => o.line === next.locator.line);
      const made = offer?.token ? await other.call("decide", scope, { action: "authorize", line: offer.line, token: offer.token }).catch(() => null) : null;
      if (made) assert.equal(await other.call("decide", scope, { action: "place_hold", instruction: made.instruction }).then((r) => r?.state === "held"), false);
      return w.one<number>("SELECT count(*)::int FROM public.trail_fare_instructions WHERE trip_id=$1 AND claimed_at IS NOT NULL", [p.trip]);
    };
    assert.equal(await again(), 1);
    assert.deepEqual(await p.act("request_cancel", other), { state: "canceled" });
    capture.release();
    assert.deepEqual([await capture.slow, await again(), taken(p), await standing(p)], [{ state: "canceled" }, 1, 0, RELEASED]);
  });

  for (const door of ["withdraw_payment", "decline_payment", "withdraw"] as const) {
    it(`K20 after ${door} of a payment that was sent, the same fares cannot be approved again: the review says so before and after, and new fares can be`, async () => {
      const p = await approvedPayment(w, worker, `Day ${++made}`), seen = async (b = p.booking) => { const r = await b.read("ben"); return [r.payment_sent, r.payment_ended]; };
      assert.deepEqual([await seen(), await p.act("place_hold", worker), await seen(), await p.booking.read("ana").then((r: any) => [r.payment_sent, r.payment_ended])], [[false, false], { state: "held" }, [true, false], [false, false]], "his own only");
      const told = await p.ask(door, other);
      assert.equal(told.confirmed, true, JSON.stringify(told));
      assert.deepEqual([await seen(), await standing(p)], [[false, true], RELEASED]);
      if (door === "withdraw") await p.booking.share({ ben: 5000 });
      const r = await p.booking.read("ben"), again = await other.call("http", w.id.ben, "POST", `/trips/${p.trip}/plan/whole-trails/${p.booking.request}/responses`,
        { action: "approve_payment", version: p.booking.version, quote: p.booking.quote, generation: r.generation, expected: r.revision, amount: r.my_amount, currency: "USD" });
      assert.deepEqual([again.status, again.body.reason, (await p.booking.read("ben")).payment_approved], [409, "payment_ended", false]);
      const requoted = await p.booking.requote();
      await requoted.share({ ben: 5000 }); await requoted.agree(); requoted.confirm(`again-${made}`);
      assert.deepEqual(await seen(requoted), [false, false]);
      const next = payment(w, requoted, await w.authorize(other, requoted, "ben"), p.trip);
      assert.deepEqual([await next.act("place_hold", other), await next.act("capture", other), taken(next), taken(p)], [{ state: "held" }, { state: "captured" }, 1, 0]);
    });
  }

  /** Ben pays for two things in one review, each with a payment of its own: the activity, and his own ride home. */
  const twoFares = async () => {
    const trip = await w.newTrip(), day = await w.day(`Day ${++made}`, { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"], trip });
    const booking = await day.offer({ shares: { ben: 1200 }, ride: { who: "ben", shares: { ben: 300 } } });
    await booking.share({ ben: 5000 }); await booking.agree(); booking.confirm(`two-${made}`);
    const ride = booking.confirmRide(`ride-${made}`), first = payment(w, booking, await w.authorize(worker, booking, "ben"), trip), second = payment(w, booking, await w.authorize(worker, booking, "ben", ride), trip);
    const approve = async () => { const r = await booking.read("ben"); return other.call("http", w.id.ben, "POST", `/trips/${trip}/plan/whole-trails/${booking.request}/responses`,
      { action: "approve_payment", version: booking.version, quote: booking.quote, generation: r.generation, expected: r.revision, amount: r.my_amount, currency: "USD" }); };
    return { booking, ride, first, second, approve, seen: async () => { const r = await booking.read("ben"); return [r.payment_approved, r.payment_ended, r.ended_fares]; } };
  };
  it("K22 one of two fares ended: the review names that one, and the other can be approved and paid", async () => {
    const { booking, first, second, approve, seen } = await twoFares(), line = booking.locator.line;
    assert.deepEqual([await first.act("place_hold", worker), await seen()], [{ state: "held" }, [true, false, []]]);
    // The approval is taken back: the payment that was sent ends, and the permission that was not stays as it is.
    assert.equal((await first.ask("withdraw_payment", other)).confirmed, true);
    assert.deepEqual([await standing(first), await seen(), (await booking.read("ana")).ended_fares], [RELEASED, [false, false, [line]], null], "his own only");
    assert.equal((await approve()).status, 200);
    assert.deepEqual([await seen(), await first.act("place_hold", other)], [[true, false, [line]], null], "approving does not bring the ended one back");
    assert.deepEqual([await second.act("place_hold", other), await second.act("capture", other)], [{ state: "held" }, { state: "captured" }]);
    assert.deepEqual([taken(second), taken(first), await seen()], [1, 0, [true, false, [line]]], "one that was paid has not ended");
  });
  it("K22b both fares ended: nothing is left to approve, and the review says so", async () => {
    const { booking, ride, first, second, approve, seen } = await twoFares(), line = booking.locator.line;
    assert.deepEqual([await first.act("place_hold", worker), await second.act("place_hold", worker)], [{ state: "held" }, { state: "held" }]);
    assert.equal((await second.ask("fare withdraw", other)).confirmed, true);
    assert.deepEqual([await seen(), await standing(first)], [[true, false, [ride]], HELD], "each ends by itself");
    assert.equal((await first.ask("withdraw_payment", other)).confirmed, true);
    const again = await approve();
    assert.deepEqual([await seen(), again.status, again.body.reason], [[false, true, [ride, line].sort()], 409, "payment_ended"]);
  });

  it("K22c the fare of a payer's own private way home counts as another fare, for that payer only", async () => {
    const p = await held(), line = p.booking.locator.line, own = 99;
    assert.equal((await p.ask("withdraw_payment", other)).confirmed, true);
    const ended = (who: "ana" | "ben") => w.one("SELECT public.trail_fare_ended($1,$2)", [w.id[who], p.booking.version]);
    const none = { shared: [], waiting: [], earlier_pending: [], earlier_taken: [] };
    assert.deepEqual(await ended("ben"), { lines: [line], all: true, none_left: true, ...none });
    // Seeded: how such a way home is chosen is not under test.
    const s = await w.session();
    try {
      await s.query("SET session_replication_role='replica'");
      await s.query(`UPDATE public.trail_itinerary_contributions SET calendar=calendar||jsonb_build_object('private_walks',jsonb_build_array(jsonb_build_object('key','home','fare',700,'payer',$2::text,'line',$3::int))),
        facts=facts||'{"private_walks":["home"]}' WHERE version=$1 AND person=$2::uuid`, [p.booking.version, w.id.ben, own]);
    } finally { await s.end(); }
    assert.deepEqual([await ended("ben"), await ended("ana")], [{ lines: [line], all: false, none_left: false, ...none }, { lines: [], all: false, none_left: false, ...none }]);
  });

  const approveAgain = async (p: Payment, b = p.booking) => { const r = await b.read("ben"); return other.call("http", w.id.ben, "POST", `/trips/${p.trip}/plan/whole-trails/${b.request}/responses`,
    { action: "approve_payment", version: b.version, quote: b.quote, generation: r.generation, expected: r.revision, amount: r.my_amount, currency: "USD" }); };
  for (const lands of [true, false]) {
    it(`K25 the payer asked to cancel during a capture, the processor does not answer, and the capture ${lands ? "then goes through" : "never does"}: the review says that it may still go through, and nothing of new fares before it has ended`, async () => {
      const p = await held(worker, { limit: 5000 }), capture = await claimed(p), says = async (b = p.booking, who: "ana" | "ben" = "ben") => { const r = await b.read(who); return { pending: r.payment_pending, ended: r.payment_ended, fares: r.ended_fares }; };
      const OPEN = { pending: true, ended: false, fares: [] };
      unreachable("cancelPaymentIntent");
      assert.deepEqual([await p.act("request_cancel", other), await says(), await says(p.booking, "ana")], [{ state: "reconciling" }, OPEN, { pending: false, ended: false, fares: null }], "his own only");
      const again = await approveAgain(p);
      assert.notEqual(again.body?.reason, "payment_ended", "he is not told to pay for new fares");
      // Somebody quotes the fares again all the same. The new ones are his to pay, and he reads that the first payment may still go through.
      const requoted = await p.booking.requote();
      await requoted.share({ ben: 5000 });
      assert.deepEqual(await says(requoted), OPEN);
      capture.release(lands ? "answer" : "never sent");
      if (lands) {
        assert.deepEqual([await capture.slow, taken(p), await standing(p)], [{ state: "captured" }, 1, TAKEN]);
        assert.deepEqual([await says(), await says(requoted)], [{ pending: false, ended: false, fares: [] }, { pending: false, ended: false, fares: [] }], "paid, which is not ended");
        return;
      }
      await assert.rejects(capture.slow, WorkerGone);
      worker = await w.worker();
      assert.deepEqual([await says(), await p.act("request_cancel", other), await standing(p)], [OPEN, { state: "canceled" }, RELEASED]);
      assert.deepEqual([(await w.one<any>("SELECT public.trail_fare_ended($1,$2)", [w.id.ben, p.booking.version])).all, await says(requoted)], [true, { pending: false, ended: false, fares: [] }], "now it has ended, and new fares are the way");
      await requoted.agree(); requoted.confirm(`second-${made}`);
      const next = payment(w, requoted, await w.authorize(other, requoted, "ben"), p.trip);
      assert.deepEqual([await next.act("place_hold", other), await next.act("capture", other), taken(next), taken(p)], [{ state: "held" }, { state: "captured" }, 1, 0]);
    });
  }

  const intentOf = (instruction: string) => w.one<any>("SELECT jsonb_build_object('processor',processor,'intentRef',intent,'recipientRef',recipient,'chargeModel',charge_model) FROM public.trail_fare_intent_links WHERE instruction=$1", [instruction]);
  /** The processor lets go of what it holds, and nobody here hears of it. */
  const runsOut = async (instruction: string) => assert.equal((await processor.provider.cancelPaymentIntent({ intent: await intentOf(instruction), idempotencyKey: randomUUID(), reason: "abandoned" })).status, "ok");
  /** Ana and Ben each pay USD 6.00 of one fare. Both gave permission, and nothing is held yet. */
  const HELD_HALF = { state: "requires_capture", capturable: 600, captured: 0, refunded: 0 };
  const sharedFare = async () => {
    const trip = await w.newTrip(), day = await w.day(`Day ${++made}`, { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"], trip });
    const booking = await day.offer({ shares: { ana: 600, ben: 600 } });
    await booking.share({ ana: 5000, ben: 5000 }); await booking.agree(); booking.confirm(`shared-${made}`);
    const his = payment(w, booking, await w.authorize(worker, booking, "ben"), trip), hers = await w.authorize(worker, booking, "ana");
    const ana = (action: string) => other.call("decide", booking.scope("ana"), { action, instruction: hers });
    const seen = async () => { const r = (await other.call("history", w.id.ana, trip)).find((x: any) => x.id === hers); return { hold: r.can_place_hold, pay: r.can_capture, why: r.hold_blocked ?? r.capture_blocked ?? null, tells: "share_ended" in r }; };
    return { booking, his, hers, ana, seen, ana_standing: () => w.standing(hers), ana_taken: () => processor.attempts(hers).filter((a) => a.effect).length,
      /** Her hold on the operators' list: is it called over, or not listed at all? And what an operator is told who cancels it. */
      ana_listed: async () => (await listedOpen({ instruction: hers } as Payment))?.over ?? null, operator: () => other.call("operator", w.id.admin, hers, "CASE-SHARE"),
      /** What the review offers one of them for this fare, after asking the carrier. */
      review: async (who: "ana" | "ben" = "ana") => { const all = await other.call("review", booking.scope(who)), o = all.offers.find((x: any) => x.line === booking.locator.line), mine = all.instructions.find((x: any) => x.line === booking.locator.line && x.quote === booking.quote);
        return { offer: o, hold: mine?.can_place_hold, pay: mine?.can_capture, why: mine?.hold_blocked ?? mine?.capture_blocked ?? null }; } };
  };
  for (const door of ["fare withdraw", "the processor ended it"] as const) {
    it(`K26 two people share a fare and one payment ended (${door}): the other is not held or charged for it, and reads why`, async () => {
      const a = await sharedFare(), b = await sharedFare();
      const end = async (p: Payment) => {
        if (door === "fare withdraw") return assert.equal((await p.ask("fare withdraw", other)).confirmed, true);
        await runsOut(p.instruction);
        assert.equal((await p.row(other)).state, "canceled");
      };
      assert.deepEqual([await a.his.act("place_hold", worker), await a.seen()], [{ state: "held" }, { hold: true, pay: false, why: null, tells: false }]);
      await end(a.his);
      assert.deepEqual([await a.seen(), await a.ana("place_hold"), await a.ana_standing()], [{ hold: false, pay: false, why: "share_ended", tells: false }, null, null], "before her hold");
      assert.deepEqual([await b.his.act("place_hold", worker), await b.ana("place_hold"), await b.seen()], [{ state: "held" }, { state: "held" }, { hold: false, pay: true, why: null, tells: false }]);
      await end(b.his);
      assert.deepEqual([await b.seen(), await b.ana("capture"), b.ana_taken(), await b.ana_standing()], [{ hold: false, pay: false, why: "share_ended", tells: false }, null, 0, HELD_HALF], "after her hold");
      assert.deepEqual([await a.ana_listed(), await b.ana_listed()], [null, true], "what is left of it is for an operator, and nothing was sent for the other");
      assert.deepEqual([await b.ana("withdraw"), await b.ana_standing()], [{ withdrawn: true, state: "canceled", hold: "released" }, RELEASED]);
    });
  }
  it("K26b the other share only waits, was paid, or was never sent: nothing is in her way. Once it has ended she is not offered to give permission either", async () => {
    const a = await sharedFare();
    assert.deepEqual([await a.his.act("place_hold", worker), await a.his.act("capture", worker), await paying(a.his), await a.ana("place_hold")], [{ state: "held" }, null, "share_waiting", { state: "held" }], "nobody is charged before both are held");
    const capture = await claimed(a.his);
    assert.deepEqual([await a.ana("capture"), a.ana_taken()], [{ state: "captured" }, 1], "his is being taken");
    capture.release();
    assert.deepEqual(await capture.slow, { state: "captured" });
    const b = await sharedFare();
    assert.equal((await b.his.ask("fare withdraw", other)).confirmed, true);
    assert.deepEqual([await b.ana("place_hold"), await b.ana("withdraw")], [{ state: "held" }, { withdrawn: true, state: "canceled", hold: "released" }], "never sent, so he can give it again");
    const trip = await w.newTrip(), day = await w.day(`Day ${++made}`, { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"], trip }), booking = await day.offer({ shares: { ana: 600, ben: 600 } });
    await booking.share({ ana: 5000, ben: 5000 }); await booking.agree(); booking.confirm(`late-${made}`);
    const his = payment(w, booking, await w.authorize(worker, booking, "ben"), trip), offer = async () => { const o = (await other.call("review", booking.scope("ana"))).offers.find((x: any) => x.line === booking.locator.line); return [!!o.token, !!o.share_ended, o.token] as const; };
    await his.act("place_hold", worker);
    const [offered, , token] = await offer();
    assert.equal((await his.ask("fare withdraw", other)).confirmed, true);
    assert.deepEqual([offered, (await offer()).slice(0, 2), await other.call("decide", booking.scope("ana"), { action: "authorize", line: booking.locator.line, token })], [true, [false, true], null]);
  });

  for (const then of ["is captured after all", "is cancelled"] as const) {
    it(`K27 somebody else's payment for the fare is being cancelled, and then ${then}: until that is known she is not charged, and her hold stays good`, async () => {
      const before = await sharedFare(), a = await sharedFare(), gone = await w.worker();
      const unknown = async (f: typeof a, by: Worker) => {
        const capture = await claimed(f.his, by);
        unreachable("cancelPaymentIntent");
        assert.deepEqual([await f.his.act("request_cancel", other), await f.his.pending()], [{ state: "reconciling" }, true]);
        return capture;
      };
      // Nothing is held for her yet: no hold, and the permission she takes back is not asked for again.
      const permit = (token: string) => other.call("decide", before.booking.scope("ana"), { action: "authorize", line: before.booking.locator.line, token }), recorded = async () => (await before.review()).offer.recorded;
      assert.deepEqual([await before.his.act("place_hold", worker), (await before.ana("withdraw")).withdrawn], [{ state: "held" }, true]);
      const { token } = (await before.review()).offer;
      await permit(token);
      assert.equal(await recorded(), true, "given again while his only waits");
      const asked = await sharedFare();
      assert.deepEqual(await asked.his.act("place_hold", worker), { state: "held" });
      await w.all("UPDATE public.trail_fare_instructions SET capture_claimed_at=statement_timestamp() WHERE id=$1", [asked.his.instruction]);
      assert.deepEqual([(await asked.ana("withdraw")).error, (await asked.seen()).why, await asked.ana("place_hold")], ["withdrawal_paused", "withdrawal_paused", null], "his is being taken: her withdrawal waits for the outcome, and she holds nothing new");
      assert.deepEqual([await asked.his.act("request_cancel", other), (await other.call("sweep", 100)).taken, await w.one("SELECT withdrawn_at IS NOT NULL FROM public.trail_fare_instructions WHERE id=$1", [asked.hers])], [{ state: "canceled" }, 0, true], "his was cancelled, so hers goes through");
      assert.equal((await before.ana("withdraw")).withdrawn, true);
      // His capture was started before 4395, which asks for her hold first.
      await w.all("UPDATE public.trail_fare_instructions SET capture_claimed_at=statement_timestamp() WHERE id=$1", [before.his.instruction]);
      unreachable("cancelPaymentIntent");
      assert.deepEqual([await before.his.act("request_cancel", other), await before.his.pending()], [{ state: "reconciling" }, true]);
      const { offer } = await before.review();
      assert.deepEqual([offer.recorded, offer.token, offer.share_unsettled, offer.share_ended], [false, null, true, undefined]);
      assert.deepEqual([await permit(token), await recorded()], [null, false], "nor with what she was offered before");
      assert.equal((await processor.provider.capturePaymentIntent({ intent: await intentOf(before.his.instruction), idempotencyKey: randomUUID(), amountMinor: "full", partial: null })).status, "ok");
      assert.equal((await before.his.row(other)).state, "captured");
      const open = (await before.review()).offer;
      assert.deepEqual([open.token, open.share_unsettled], [token, undefined], "his was taken, so the same offer stands again");
      await permit(token);
      assert.equal(await recorded(), true);

      assert.deepEqual([await a.his.act("place_hold", worker), await a.ana("place_hold"), (await a.seen()).pay], [{ state: "held" }, { state: "held" }, true]);
      const capture = await unknown(a, gone);
      assert.deepEqual([await a.seen(), await a.ana("capture"), a.ana_taken(), (await a.review()).why], [{ hold: false, pay: false, why: "share_unsettled", tells: false }, null, 0, "share_unsettled"], "after her hold");
      // It is a good hold: not on the list, and nobody but her can end it.
      assert.deepEqual([await a.ana_listed(), await a.operator(), await a.ana_standing()], [null, { error: "conflict" }, HELD_HALF]);
      if (then === "is captured after all") {
        capture.release();
        assert.deepEqual(await capture.slow, { state: "captured" });
        assert.deepEqual([await a.seen(), await a.ana("capture"), a.ana_taken(), taken(a.his)], [{ hold: false, pay: true, why: null, tells: false }, { state: "captured" }, 1, 1], "both have paid");
      } else {
        capture.release("never sent"); await assert.rejects(capture.slow, WorkerGone);
        assert.deepEqual(await a.his.act("request_cancel", other), { state: "canceled" });
        assert.deepEqual([await a.seen(), await a.ana("capture"), await a.ana_listed()], [{ hold: false, pay: false, why: "share_ended", tells: false }, null, true], "now it has ended for good");
        assert.deepEqual([await a.operator(), await a.ana_standing(), a.ana_taken(), await a.ana_listed()], [{ state: "canceled" }, RELEASED, 0, null]);
      }
      await gone.stop().catch(() => {});
    });
  }

  for (const way of ["refunded", "refunded in part", "lost in a dispute", "refunded in part, and the rest lost"] as const) {
    it(`K28 somebody else's payment for the fare was taken and then ${way}: she is ${way === "refunded in part" ? "still offered hers" : "not charged for hers"}`, async () => {
      const a = await sharedFare(), gone = way !== "refunded in part";
      assert.deepEqual([await a.his.act("place_hold", worker), await a.ana("place_hold"), await a.his.act("capture", worker), (await a.seen()).pay], [{ state: "held" }, { state: "held" }, { state: "captured" }, true]);
      const back = way === "refunded" ? 600 : 300;
      if (way !== "lost in a dispute") {
        a.booking.credit(`credit-${made}`, "ben", back);
        const token = (await a.his.row(other)).refund_offer.token;
        assert.deepEqual(await other.call("decide", a.booking.scope("ben"), { action: "request_refund", instruction: a.his.instruction, token }), { state: back === 600 ? "refunded" : "partially_refunded" });
      }
      if (way.includes("lost")) {
        const lost = way === "lost in a dispute" ? 600 : 300, intent = await w.one<string>("SELECT intent FROM public.trail_fare_intent_links WHERE instruction=$1", [a.his.instruction]);
        const report = (ref: string, state: string, minute: number) => w.one<any>("SELECT public.trail_record_fare_dispute('fake',$1)", [{ disputeRef: `${ref}-${made}`, intentRef: intent, recipientRef: null, state, amount: { amountMinor: lost, currency: "USD" }, updatedAt: new Date(Date.UTC(2026, 11, 19, 1, minute)).toISOString(), postsLoss: true }]);
        for (const state of ["needs_response", "won"]) { assert.equal((await report("first", state, state === "won" ? 2 : 1)).state, state); assert.equal((await a.seen()).pay, true, state); }
        assert.equal((await report("second", "lost", 3)).state, "lost");
        // A report from before the loss that comes late changes nothing.
        assert.equal((await report("second", "under_review", 4)).state, "lost");
      }
      assert.deepEqual([await a.seen(), await a.ana_listed()], gone ? [{ hold: false, pay: false, why: "share_ended", tells: false }, true] : [{ hold: false, pay: true, why: null, tells: false }, null]);
      assert.deepEqual([await a.ana("capture"), a.ana_taken()], gone ? [null, 0] : [{ state: "captured" }, 1]);
      if (gone) assert.deepEqual([await a.operator(), await a.ana_standing()], [{ state: "canceled" }, RELEASED]);
    });
  }

  for (const then of ["goes through", "is refused by the processor"] as const) {
    it(`K37 somebody asked for the whole of their share back, and that ${then}: until the answer is on record the other one waits, with a good hold`, async () => {
      const a = await sharedFare(), WAITS = { hold: false, pay: false, why: "share_unsettled", tells: false };
      assert.deepEqual([await a.his.act("place_hold", worker), await a.ana("place_hold"), await a.his.act("capture", worker), (await a.seen()).pay], [{ state: "held" }, { state: "held" }, { state: "captured" }, true]);
      const ask = async (by: Worker, minor: number) => {
        const credit = `k37-${randomUUID().slice(0, 8)}`; a.booking.credit(credit, "ben", minor);
        const { token } = (await a.his.row(by)).refund_offer;
        return () => by.call("decide", a.booking.scope("ben"), { action: "request_refund", instruction: a.his.instruction, token });
      };
      // A part that went back leaves her share wanted. Then the rest is asked for, and the processor does not answer.
      assert.deepEqual([await (await ask(other, 300))(), (await a.seen()).pay], [{ state: "partially_refunded" }, true]);
      await w.deliver(other);
      assert.equal((await a.seen()).pay, true, "in the books as well");
      const rest = await ask(other, 300);
      if (then === "goes through") unreachable("refundPayment"); else processor.provider.control.script.rejectNextFareRefund();
      assert.deepEqual(await rest(), { state: "refund_pending" });
      assert.deepEqual([await a.seen(), await a.ana("capture"), a.ana_taken(), (await a.review()).why], [WAITS, null, 0, "share_unsettled"]);
      assert.deepEqual([await a.ana_listed(), await a.operator(), await a.ana_standing(), (await a.his.row(other)).others_unpaid], [null, { error: "conflict" }, HELD_HALF, false], "nothing is let go for a refund that can still fail");
      if (then === "goes through") {
        assert.deepEqual([await rest(), (await a.seen()).why, await a.ana("capture"), await a.ana_listed()], [{ state: "refunded" }, "share_ended", null, true]);
        await w.deliver(other);
        assert.deepEqual([await a.seen(), await a.operator(), await a.ana_standing(), a.ana_taken()], [{ hold: false, pay: false, why: "share_ended", tells: false }, { state: "canceled" }, RELEASED, 0]);
      } else {
        assert.deepEqual([...new Set((await w.deliver(other, { duplicates: 1 })).map((a) => a.httpStatus))], [200], "the processor need not send it again");
        assert.deepEqual([await a.seen(), await a.ana("capture"), a.ana_taken()], [{ hold: false, pay: true, why: null, tells: false }, { state: "captured" }, 1], "his share stands, so hers is charged");
      }
    });
  }

  it("K29 the review names the fares that somebody else let go, and takes no approval when none is left", async () => {
    const asks = async (booking: Awaited<ReturnType<typeof sharedFare>>["booking"], who: "ana" | "ben") => { const r = await booking.read(who); return { approved: r.payment_approved, ended: r.payment_ended, mine: r.ended_fares, dead: r.share_ended, shared: r.share_ended_fares }; };
    const approve = async (booking: Awaited<ReturnType<typeof sharedFare>>["booking"], trip: string, who: "ana" | "ben") => { const r = await booking.read(who); const a = await other.call("http", w.id[who], "POST", `/trips/${trip}/plan/whole-trails/${booking.request}/responses`,
      { action: "approve_payment", version: booking.version, quote: booking.quote, generation: r.generation, expected: r.revision, amount: r.my_amount, currency: "USD" }); return [a.status, a.body.reason ?? null]; };
    const a = await sharedFare(), line = a.booking.locator.line, NOTHING = { approved: true, ended: false, mine: [], dead: false, shared: [] };
    assert.deepEqual([await a.his.act("place_hold", worker), await asks(a.booking, "ana")], [{ state: "held" }, NOTHING]);
    // While nobody knows whether his is taken, the fare is not called dead.
    assert.deepEqual(await a.ana("place_hold"), { state: "held" });
    const capture = await claimed(a.his);
    unreachable("cancelPaymentIntent");
    assert.deepEqual([await a.his.act("request_cancel", other), await asks(a.booking, "ana")], [{ state: "reconciling" }, NOTHING]);
    capture.release(); await capture.slow;
    const b = await sharedFare();
    assert.deepEqual([await b.his.act("place_hold", worker), (await b.his.ask("fare withdraw", other)).confirmed], [{ state: "held" }, true]);
    assert.deepEqual([await asks(b.booking, "ana"), await asks(b.booking, "ben")], [{ approved: true, ended: false, mine: [], dead: true, shared: [line] }, { approved: true, ended: true, mine: [line], dead: false, shared: [] }], "each reads whose it was");
    await b.booking.unpay("ana");
    assert.deepEqual([await approve(b.booking, b.his.trip, "ana"), (await asks(b.booking, "ana")).approved], [[409, "share_ended"], false]);
    assert.equal((await b.booking.requote()).quote === b.booking.quote, false, "new fares are the way");

    // With a fare of her own besides, she can still approve, and pay for that one.
    const trip = await w.newTrip(), day = await w.day(`Day ${++made}`, { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"], trip });
    const booking = await day.offer({ shares: { ana: 600, ben: 600 }, ride: { who: "ben", shares: { ana: 300 } } });
    await booking.share({ ana: 5000, ben: 5000 }); await booking.agree(); booking.confirm(`mixed-${made}`);
    const ride = booking.confirmRide(`mixed-ride-${made}`), his = payment(w, booking, await w.authorize(worker, booking, "ben"), trip), hers = await w.authorize(worker, booking, "ana", ride);
    assert.deepEqual([await his.act("place_hold", worker), (await his.ask("fare withdraw", other)).confirmed], [{ state: "held" }, true]);
    assert.deepEqual(await asks(booking, "ana"), { approved: true, ended: false, mine: [], dead: false, shared: [booking.locator.line] });
    await booking.unpay("ana");
    assert.deepEqual(await approve(booking, trip, "ana"), [200, null]);
    const act = (action: string) => other.call("decide", booking.scope("ana"), { action, instruction: hers });
    assert.deepEqual([(await asks(booking, "ana")).dead, (await asks(booking, "ben")).shared], [false, []]);
    // Her own payment ends as well: together nothing is left, and it is not all hers.
    await act("place_hold"); assert.equal((await act("withdraw")).withdrawn, true);
    await booking.unpay("ana");
    assert.deepEqual([await asks(booking, "ana"), await approve(booking, trip, "ana")], [{ approved: false, ended: false, mine: [ride], dead: true, shared: [booking.locator.line] }, [409, "share_ended"]]);
  });
  it("K29b a fare she has paid is not called dead when the other payment ends afterwards", async () => {
    const a = await sharedFare();
    assert.deepEqual([await a.his.act("place_hold", worker), await a.ana("place_hold"), await a.ana("capture"), (await a.his.ask("fare withdraw", other)).confirmed], [{ state: "held" }, { state: "held" }, { state: "captured" }, false]);
    assert.deepEqual(await other.call("operator", w.id.admin, a.his.instruction, "CASE-29"), { state: "canceled" }, "his withdrawal waited, and an operator let it go through");
    const r = await a.booking.read("ana");
    assert.deepEqual([r.share_ended, r.share_ended_fares, r.payment_ended, (await a.seen()).pay, await a.ana_listed(), (await listedOpen({ instruction: a.hers } as Payment)).others_unpaid], [false, [], false, false, true, true], "and an operator has it, because his share cannot follow");
  });

  const DESK_SAYS: Record<string, (refs: { booking: string; receipt: string }) => Record<string, unknown>> = {
    "another end time": (r) => ({ ...r, valid_until: Math.floor(Date.now() / 1000) + 600 }), "an end time that has passed": (r) => ({ ...r, valid_until: Math.floor(Date.now() / 1000) - 5 }),
    "another receipt": (r) => ({ ...r, receipt: `${r.receipt}-2` }), "another booking": (r) => ({ ...r, booking: `${r.booking}-2` }),
    "another settlement": (r) => ({ ...r, settlement: { processor: "fake", chargeModel: "destination", recipientRef: "acct_other", recipientCountry: "US" } }),
    "another price": (r) => ({ ...r, billing: { currency: "USD", amount_minor: 1300, shares: {} } }),
  };
  for (const [what, says] of Object.entries(DESK_SAYS)) {
    it(`K30 the carrier confirms ${what}: no button that would be refused, an operator can end the hold, and all is well again when the carrier goes back`, async () => {
      const p = await approvedPayment(w, worker, `Day ${++made}`), refs = { booking: `day-${made}-booking`, receipt: `day-${made}-receipt` };
      const mine = async () => { const r = (await other.call("review", p.booking.scope("ben"))).instructions.find((x: any) => x.id === p.instruction); return [r.can_place_hold, r.can_capture, r.hold_blocked ?? r.capture_blocked ?? null]; };
      const CHANGED = [false, false, "terms_changed"];
      assert.deepEqual(await mine(), [true, false, null]);
      p.booking.confirm("x", says(refs));
      assert.deepEqual([await mine(), await p.act("place_hold", worker), await listedOpen(p)], [CHANGED, null, null], "before the hold, and nothing was sent");
      p.booking.confirm("x", refs);
      assert.deepEqual([await mine(), await p.act("place_hold", worker), await mine(), await listedOpen(p)], [[true, false, null], { state: "held" }, [false, true, null], null]);
      p.booking.confirm("x", says(refs));
      assert.deepEqual([await mine(), await p.act("capture", worker), taken(p)], [CHANGED, null, 0]);
      const row = await p.row(other);
      assert.deepEqual([row.can_capture, row.capture_blocked, "terms_changed" in row, (await listedOpen(p))?.over], [false, "terms_changed", false, true], "in the history as well, and for operators");
      p.booking.confirm("x", refs);
      assert.deepEqual([await mine(), await listedOpen(p), await other.call("operator", w.id.admin, p.instruction, "CASE-30")], [[false, true, null], null, { error: "conflict" }], "the hold is good again");
      p.booking.confirm("x", says(refs)); await mine();
      assert.deepEqual([await other.call("operator", w.id.admin, p.instruction, "CASE-30"), await standing(p)], [{ state: "canceled" }, RELEASED]);
    });
  }
  it("K30b the carrier released the booking, or does not answer: neither the hold nor the payment is offered, and the review says which", async () => {
    const p = await held(), refs = { booking: `day-${made}-booking`, receipt: `day-${made}-receipt` };
    const mine = async () => { const r = (await other.call("review", p.booking.scope("ben"))).instructions.find((x: any) => x.id === p.instruction); return [r.can_place_hold, r.can_capture, r.capture_blocked ?? null, r.can_void]; };
    assert.deepEqual(await mine(), [false, true, null, false]);
    p.booking.confirm("x", { ...refs, issuer: "somebody-else" });
    assert.deepEqual([await mine(), await p.act("capture", worker), await listedOpen(p)], [[false, false, "not_now", false], null, null], "no answer says nothing about the terms");
    p.booking.confirm("x", refs);
    assert.deepEqual(await mine(), [false, true, null, false]);
    p.booking.cancel("let-go");
    assert.deepEqual([await mine(), (await p.row(other)).capture_blocked, await p.act("capture", worker), taken(p)], [[false, false, "released", true], "released", null, 0]);
    assert.deepEqual([await p.act("request_void", other), await standing(p)], [{ state: "canceled" }, RELEASED]);
    const early = await approvedPayment(w, worker, `Day ${++made}`);
    early.booking.cancel("let-go-early");
    const row = (await other.call("review", early.booking.scope("ben"))).instructions.find((x: any) => x.id === early.instruction);
    assert.deepEqual([row.can_place_hold, row.hold_blocked, await early.act("place_hold", worker)], [false, "released", null]);
  });
  it("K30c one payer's review notes the carrier's answer for the other as well, and never an end time that is only the first one's own", async () => {
    const a = await sharedFare(), refs = { booking: `shared-${made}-booking`, receipt: `shared-${made}-receipt` };
    assert.deepEqual([await a.his.act("place_hold", worker), await a.ana("place_hold")], [{ state: "held" }, { state: "held" }]);
    a.booking.confirm("x", { ...refs, valid_until: Math.floor(Date.now() / 1000) + 600 });
    assert.deepEqual([(await a.review("ben")).why, (await listedOpen(a.his))?.over, await a.ana_listed(), await a.operator()], ["terms_changed", true, null, { error: "conflict" }], "hers is not called over by his");
    assert.deepEqual([(await a.review("ana")).why, await a.ana_listed()], ["terms_changed", true], "until she asks herself");
    a.booking.confirm("x", refs);
    assert.deepEqual([(await a.review("ana")).why, (await a.review("ben")).pay, (await a.review("ana")).pay, await a.ana_listed()], ["share_waiting", true, true, null], "his end time is only known to be good once he asks, and until then his share is not ready");
    a.booking.confirm("x", { ...refs, receipt: "another" });
    assert.deepEqual([(await a.review("ben")).why, await a.ana_listed(), (await a.seen()).why], ["terms_changed", true, "terms_changed"], "a new receipt is the same for everybody");
  });

  it("K38 the operators' list says how old the carrier's last answer is, and only a new answer makes it younger", async () => {
    const p = await held(), refs = { booking: `day-${made}-booking`, receipt: `day-${made}-receipt` }, review = () => other.call("review", p.booking.scope("ben"));
    const age = async () => Math.round((Date.now() - Date.parse((await listedOpen(p)).carrier_answered_at)) / 3_600_000);
    p.booking.confirm("x", { ...refs, receipt: "another" }); await review();
    assert.equal(await age(), 0);
    await w.all("UPDATE public.trail_fare_instructions SET carrier_said_at=carrier_said_at-interval '3 hours' WHERE id=$1", [p.instruction]);
    assert.deepEqual([await age(), await age()], [3, 3], "reading the list asks nobody");
    p.booking.confirm("x", { ...refs, issuer: "somebody-else" }); await review();
    assert.equal(await age(), 3, "no answer is not a new one");
    p.booking.confirm("x", { ...refs, receipt: "another" }); await review();
    assert.equal(await age(), 0, "the same answer again is");
    await w.all("UPDATE public.trail_fare_instructions SET carrier_said_at=NULL,created_at=created_at-interval '5 hours' WHERE id=$1", [p.instruction]);
    assert.equal(await age(), 5, "not asked since: as old as the permission");
  });

  // ── a shared fare is charged only once everybody's share is on hold (the owner's decision of 2026-12-19) ─────────
  type Payer = "ana" | "ben" | "cam";
  const CREW = ["ana", "ben", "cam"] as const;
  /** Three people share a fare, USD 4.00 each. All gave permission. `validFor`: the carrier's offer runs out after so many seconds. */
  const threeFares = async (on: { validFor?: number; day?: { offer: (p: any) => Promise<Payment["booking"]> }; trip?: string } = {}) => {
    const trip = on.trip ?? await w.newTrip(), day = on.day ?? await w.day(`Day ${++made}`, { currency: "USD", hour: 1, budget: 5000, crew: CREW, trip });
    const booking = await day.offer({ shares: { ana: 400, ben: 400, cam: 400 } });
    await booking.share({ ana: 5000, ben: 5000, cam: 5000 }); await booking.agree();
    const ends = on.validFor ? Math.floor(Date.now() / 1000) + on.validFor : null;
    booking.confirm(`three-${++made}`, ends ? { valid_until: ends } : {});
    const ids = {} as Record<Payer, string>;
    for (const who of CREW) ids[who] = await w.authorize(worker, booking, who);
    const act = (who: Payer, action: string, by = other) => by.call("decide", booking.scope(who), { action, instruction: ids[who] });
    const row = async (who: Payer) => (await other.call("history", w.id[who], trip)).find((x: any) => x.id === ids[who]);
    return { booking, day, trip, ids, ends, act, row, line: booking.locator.line,
      hold: async (...who: Payer[]) => { for (const each of who) assert.deepEqual(await act(each, "place_hold"), { state: "held" }); },
      why: async (who: Payer) => { const r = await row(who); return r.can_capture ? "may pay" : r.capture_blocked ?? r.state; },
      taken: () => CREW.map((who) => processor.attempts(ids[who]).filter((a) => a.effect).length),
      listed: (who: Payer) => listedOpen({ instruction: ids[who] } as Payment),
      /** What the database says to a worker that asks it directly, without reading anything first. */
      claim: (who: Payer) => w.one<any>("SELECT public.trail_fare_instruction_internal($1,$2,$3,'claim',$4)", [w.id[who], trip, booking.request, { purpose: "capture", instruction: ids[who], quote: booking.quote, line: booking.locator.line }]),
      review: async (who: Payer) => (await booking.read(who)).share_waiting_fares,
      /** The notices that the sweep stored, as [who, title]. */
      news: () => w.all<{ who: string; title: string }>("SELECT user_id AS who,title FROM public.notifications WHERE event_type='trip.shared_payment' AND source_id LIKE ANY($1) ORDER BY 2,1", [CREW.map((who) => `${ids[who]}:%`)])
        .then((rows) => rows.map((n) => [w.person(n.who), n.title]).sort((a, b) => a.join().localeCompare(b.join()))) };
  };
  /** A run of the sweep that reads only this trip's waiting payments again: the others' turn is not now. */
  const tickFor = async (trip: string) => { await w.all("UPDATE public.trail_fare_instructions SET hold_read_at=CASE WHEN trip_id=$1 THEN NULL ELSE 'infinity'::timestamptz END", [trip]); await other.call("tick"); };
  const [UNPAID, ENDED, GONE, LATE] = ["A shared Trail fare was not fully paid", "Your Trail hold has ended", "A shared Trail fare can't go ahead", "The time to pay a shared Trail fare is over"];

  /** Asks the database inside a change that is taken back afterwards. */
  const supposing = async (changes: Array<[string, unknown[]]>, ask: string, values: unknown[]) => {
    const s = await w.session();
    try { await s.query("BEGIN"); for (const [sql, v] of changes) await s.query(sql, v); return Object.values((await s.query(ask, values)).rows[0]!)[0]; } finally { await s.query("ROLLBACK"); await s.end(); }
  };
  it("K31 a share counts as held only while its last report says that all of it is, and its permission stands", async () => {
    const f = await threeFares();
    await f.hold(...CREW);
    const share = (...changes: Array<[string, unknown[]]>) => supposing(changes, "SELECT public.trail_fare_share($1)", [f.ids.cam]);
    const reports = (state: string, capturable: number): [string, unknown[]] => [`INSERT INTO public.trail_fare_observations SELECT (jsonb_populate_record(o,jsonb_build_object('provider_time',o.provider_time+interval '1 second','state',$2::text,'capturable',$3::bigint))).*
      FROM public.trail_fare_observations o WHERE o.instruction=$1 ORDER BY o.provider_time DESC,o.state_rank DESC LIMIT 1`, [f.ids.cam, state, capturable]];
    assert.deepEqual([await share(), await share(reports("requires_capture", 400)), await share(reports("requires_capture", 399)), await share(reports("processing", 0))], ["held", "held", null, null]);
    assert.equal(await share(["UPDATE public.trail_fare_instructions SET withdrawn_at=now() WHERE id=$1", [f.ids.cam]]), null);
  });

  it("K31b three people share a fare: nobody is charged before all three are held, and then each is charged once", async () => {
    const f = await threeFares();
    await f.hold("ben");
    assert.deepEqual([await f.act("ben", "capture"), await f.claim("ben"), await f.why("ben")], [null, { error: "share_waiting" }, "share_waiting"], "one of three");
    await f.hold("ana");
    for (const who of ["ana", "ben"] as const) assert.deepEqual([await f.act(who, "capture"), await f.claim(who), await f.why(who), await f.review(who), await f.listed(who)], [null, { error: "share_waiting" }, "share_waiting", [f.line], null], "two of three");
    assert.deepEqual([await f.review("cam"), (await f.row("cam")).can_place_hold, f.taken()], [[], true, [0, 0, 0]], "she holds nothing, so nothing of hers waits");
    await f.hold("cam");
    assert.deepEqual([await Promise.all(CREW.map(f.why)), await Promise.all(CREW.map(f.review))], [["may pay", "may pay", "may pay"], [[], [], []]]);
    await Promise.all(CREW.map((who, i) => f.act(who, "capture", i ? other : worker)));
    assert.ok(f.taken().includes(1), "at once, one gets through at least. A claim that met another one is refused and can be made again");
    for (const who of CREW) assert.deepEqual(await f.act(who, "capture"), { state: "captured" });
    await tickFor(f.trip);
    assert.deepEqual([f.taken(), await Promise.all(CREW.map(f.listed)), await f.news()], [[1, 1, 1], [null, null, null], []], "nothing is left to settle or to tell");
  });

  for (const how of ["withdraws", "is taken off the trip"] as const) {
    it(`K32 one of three ${how} while the others wait, or after all are held: nobody is charged, and each hears it once`, async () => {
      for (const all of [false, true]) {
        const f = await threeFares();
        await f.hold("cam", "ana"); if (all) await f.hold("ben");
        if (how === "withdraws") assert.equal((await f.act("cam", "withdraw")).withdrawn, true);
        else {
          await w.all("DELETE FROM public.trip_members WHERE trip_id=$1 AND user_id=$2", [f.trip, w.id.cam]);
          // Her money is still on hold, and she can come back. The others wait, and an operator has hers.
          assert.deepEqual([await f.claim("ana"), await f.act("ana", "capture"), await f.why("ana"), (await f.listed("cam")).over], [{ error: "share_waiting" }, null, "not_now", true]);
          assert.deepEqual(await other.call("operator", w.id.admin, f.ids.cam, "CASE-LEFT"), { state: "canceled" });
        }
        assert.deepEqual([await f.act("ana", "capture"), await f.claim("ana"), await f.why("ana"), f.taken()], [null, { error: "share_ended" }, "share_ended", [0, 0, 0]]);
        await tickFor(f.trip); await tickFor(f.trip);
        assert.deepEqual(await f.news(), [["ana", GONE], ...(all ? [["ben", GONE]] : []), ...(how === "withdraws" ? [] : [["cam", "Your Trail payment was cancelled"]])], "only those with money on hold and whoever an operator cancelled for, once");
        assert.deepEqual([(await f.listed("ana")).over, (await f.act("ana", "withdraw")).hold], [true, "released"]);
      }
    });
  }

  it("K33 a hold runs out at the processor while it waits, and no report of it arrives: the sweep notices, nobody is charged, and each payer hears what it means for them", async () => {
    const f = await threeFares();
    await f.hold("cam", "ana");
    await runsOut(f.ids.cam);
    assert.deepEqual([await w.one("SELECT public.trail_fare_settled($1)", [f.ids.cam]), await f.claim("ana")], [false, { error: "share_waiting" }], "nobody here knows yet");
    await other.call("sweep", 100);
    assert.deepEqual(await f.news(), []);
    await tickFor(f.trip); await Promise.all([other.call("tick"), worker.call("tick")]);
    assert.deepEqual(await f.news(), [["ana", GONE], ["cam", ENDED]]);
    assert.equal(await w.one("SELECT count(*)::int FROM public.trail_fare_untold_news() n WHERE n->>'instruction'=ANY($1)", [Object.values(f.ids)]), 0, "and the payments keep that they were told");
    assert.deepEqual([(await f.row("cam")).state, await f.why("ana"), await f.act("cam", "place_hold"), f.taken()], ["canceled", "share_ended", { state: "canceled" }, [0, 0, 0]]);
    // The last one asks with everybody's last report still saying held. The reading before the charge finds out.
    const late = await threeFares();
    await late.hold("cam", "ana", "ben");
    await runsOut(late.ids.cam);
    assert.deepEqual([await late.act("ana", "capture"), late.taken(), await late.why("ana")], [null, [0, 0, 0], "share_ended"]);
    // And one that cannot be read is not called ready.
    const dark = await threeFares();
    await dark.hold("cam", "ana", "ben");
    const cams = (await intentOf(dark.ids.cam)).intentRef;
    w.distort((method, real) => method === "getPaymentIntent" && real.value?.intentRef === cams ? { status: "unavailable", provider: "fake", reason: "provider_unreachable", message: "no answer", retryable: true } : real);
    try { assert.deepEqual([await dark.act("ana", "capture"), dark.taken()], [null, [0, 0, 0]]); } finally { w.distort(null); }
    assert.deepEqual(await dark.act("ana", "capture"), { state: "captured" });
  });

  it("K33b the time to pay passes while two wait for the third: both holds go to the operator, and both hear it", async () => {
    const f = await threeFares({ validFor: 25 });
    await f.hold("cam", "ana");
    await new Promise((done) => setTimeout(done, f.ends! * 1000 + 1100 - Date.now()));
    assert.deepEqual([await f.act("ana", "capture"), await f.why("ana"), (await f.listed("ana")).over, (await f.listed("cam")).over, await f.listed("ben")], [null, "expired", true, true, null]);
    await tickFor(f.trip); await tickFor(f.trip);
    assert.deepEqual([await f.news(), f.taken()], [[["ana", LATE], ["cam", LATE]], [0, 0, 0]]);
  });

  it("K34 one is charged and then another's charge fails: the case is on the operators' list until the money went back, and everybody hears their part", async () => {
    const f = await threeFares(), gone = await w.worker(), open = async (who: Payer) => { const o = await f.listed(who); return o && [o.taken, o.others_unpaid, o.blocks_new_fare]; };
    await f.hold(...CREW);
    assert.deepEqual([await f.act("ben", "capture"), await open("ben"), (await f.row("ben")).others_unpaid], [{ state: "captured" }, null, false], "the others can still follow");
    const late = w.stall("capturePaymentIntent"), slow = f.act("cam", "capture", gone);
    await late.arrived;
    assert.deepEqual([await open("ben"), await open("cam")], [null, [false, false, false]], "hers may still be taken");
    const unpaid = (...changes: Array<[string, unknown[]]>) => supposing(changes, "SELECT public.trail_fare_others_unpaid($1)", [f.ids.ben]);
    assert.deepEqual([await unpaid(), await unpaid(["UPDATE public.trail_fare_instructions SET carrier_terms='[]' WHERE id=$1", [f.ids.cam]])], [false, false], "also when the carrier confirms other terms to her meanwhile");
    assert.equal(await unpaid(["DELETE FROM public.trip_members WHERE trip_id=$1 AND user_id=$2", [f.trip, w.id.cam]]), true, "a place that ends closes the whole review, and then Ana's can't follow either");
    late.release("never sent"); await assert.rejects(slow, WorkerGone);
    await runsOut(f.ids.cam);
    await tickFor(f.trip); await tickFor(f.trip);
    assert.deepEqual([await open("ben"), (await f.row("ben")).others_unpaid, (await f.listed("ana")).over, await f.why("ana")], [[true, true, false], true, true, "share_ended"]);
    assert.deepEqual([await f.act("ana", "capture"), f.taken()], [null, [0, 1, 0]]);
    assert.deepEqual(await f.news(), [["ana", GONE], ["ben", UNPAID], ["cam", ENDED]]);
    assert.deepEqual(await other.call("operator", w.id.admin, f.ids.ben, "CASE-PAID"), { state: "captured" }, "asking to cancel does not undo a charge");
    assert.deepEqual([await goesBack({ booking: f.booking, instruction: f.ids.ben }, "ben", 150), await open("ben")], ["partially_refunded", [true, true, false]]);
    assert.deepEqual([await goesBack({ booking: f.booking, instruction: f.ids.ben }, "ben", 250), await open("ben"), (await f.row("ben")).others_unpaid], ["refunded", null, false]);
  });

  // ── the same activity is not charged twice to one payer (the owner's decision of 2026-12-19) ────────────────────
  it("K35 the old payment for the activity is cancelled: the new fare can be charged. Another activity never waits", async () => {
    const p = await held(worker, { limit: 9000 }), capture = await claimed(p);
    const elsewhere = await p.day.offer({ shares: { ben: 1200 }, occurrence: `another-${made}` });
    await elsewhere.share({ ben: 9000 }); await elsewhere.agree(); elsewhere.confirm(`elsewhere-${made}`);
    const free = payment(w, elsewhere, await w.authorize(other, elsewhere, "ben"), p.trip);
    assert.deepEqual([await free.act("place_hold", other), await free.act("capture", other)], [{ state: "held" }, { state: "captured" }], "another occurrence");
    const next = await p.day.offer({ shares: { ben: 1200 } });
    await next.share({ ben: 9000 }); await next.agree(); next.confirm(`again-${made}`);
    const offer = async () => (await other.call("review", next.scope("ben"))).offers.find((o: any) => o.line === next.locator.line);
    const before = await offer();
    assert.deepEqual([!!before.token, before.earlier_payment], [true, "pending"], "told before the permission, which can be given");
    const own = payment(w, next, await w.authorize(other, next, "ben"), p.trip), reserve = async () => { const r = await own.row(other); return [r.can_place_hold, r.hold_blocked ?? null, r.earlier_payment]; };
    assert.deepEqual([await reserve(), await own.act("place_hold", other), await own.act("capture", other), await paying(own)], [[true, null, "pending"], { state: "held" }, null, "earlier_pending"]);
    assert.deepEqual([await p.act("request_cancel", other), await paying(own), (await own.row(other)).earlier_payment], [{ state: "canceled" }, "may pay", null]);
    capture.release(); await capture.slow;
    assert.deepEqual([await own.act("capture", other), taken(p), taken(own)], [{ state: "captured" }, 0, 1]);
  });

  it("K35b the same activity on another trip, with the first trip deleted: the new charge still waits, and of two at once one is taken", async () => {
    const p = await neverSent({ limit: 9000 }), occurrence = p.booking.service.occurrence;
    await w.all("DELETE FROM public.trips WHERE id=$1", [p.trip]);
    assert.equal(await w.one("SELECT count(*)::int FROM public.trail_itinerary_requests WHERE id=$1", [p.booking.request]), 0, "the review is gone with the trip");
    const elsewhere = async () => {
      const trip = await w.newTrip(), day = await w.day(`Day ${++made}`, { currency: "USD", hour: 1, budget: 9000, crew: ["ana", "ben"], trip }), booking = await day.offer({ shares: { ben: 1200 }, occurrence });
      await booking.share({ ben: 9000 }); await booking.agree(); booking.confirm(`trip-${made}`);
      const own = payment(w, booking, await w.authorize(other, booking, "ben"), trip);
      assert.deepEqual(await own.act("place_hold", other), { state: "held" });
      return own;
    };
    const [a, b] = [await elsewhere(), await elsewhere()];
    assert.deepEqual([await a.act("capture", other), await paying(a)], [null, "earlier_pending"]);
    assert.deepEqual(await other.call("operator", w.id.admin, p.instruction, "CASE-GONE"), { state: "canceled" });
    // Two trips have two locks. Whoever claims holds one more, for this payer and this activity.
    const s = await w.session(), waits = () => w.one<number>("SELECT count(*)::int FROM pg_locks WHERE locktype='advisory' AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())");
    let first: Promise<unknown>;
    try {
      await s.query("BEGIN");
      await s.query("SELECT pg_advisory_xact_lock(hashtextextended($1||(activity->>'is'),4395)) FROM public.trail_fare_instructions WHERE id=$2", [w.id.ben, a.instruction]);
      first = a.act("capture", worker);
      for (let n = 0; !(await waits()) && n < 400; n++) await new Promise((done) => setTimeout(done, 25));
      assert.ok(await waits(), "the claim waits for the other trip's");
    } finally { await s.query("ROLLBACK"); await s.end(); }
    await Promise.all([first, b.act("capture", other)]);
    assert.equal(taken(a) + taken(b), 1);
    assert.deepEqual([[a, b].map(taken), (await Promise.all([a, b].map((x) => paying(x)))).filter((why) => why === "earlier_taken").length].flat().sort(), [0, 1, 1]);
  });

  it("K35c a ride that its rider paid for is not charged again to somebody else, and the other way round", async () => {
    for (const [first, then] of [["ben", "ana"], ["ana", "ben"]] as const) {
      const trip = await w.newTrip(), day = await w.day(`Day ${++made}`, { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"], trip });
      const homeFor = async (who: "ana" | "ben") => {
        const booking = await day.offer({ shares: { ana: 600, ben: 600 }, ride: { who: "ben", shares: { [who]: 300 } } });
        await booking.share({ ana: 5000, ben: 5000 }); await booking.agree(); booking.confirm(`home-${made}-${who}`);
        const ride = booking.confirmRide(`home-ride-${made}-${who}`), instruction = await w.authorize(worker, booking, who, ride);
        const act = (action: string, by = worker) => by.call("decide", booking.scope(who), { action, instruction });
        assert.deepEqual(await act("place_hold"), { state: "held" });
        return { ride, act, booking, took: () => processor.attempts(instruction).filter((a) => a.effect).length };
      };
      const paid = await homeFor(first); assert.deepEqual(await paid.act("capture"), { state: "captured" });
      const again = await homeFor(then);
      assert.deepEqual([await again.act("capture"), await again.act("capture", other), again.took(), (await again.booking.read(then)).earlier_taken_fares], [null, null, 0, [again.ride]], `${first} paid for Ben's ride, so ${then} is not charged for it`);
    }
  });
  it("K35d a ride is the same one while the times to leave overlap, and two fares of one review are never each other's", async () => {
    const f = await twoFares();
    assert.deepEqual([await f.first.act("place_hold", worker), await f.second.act("place_hold", worker), await f.first.act("capture", worker), await f.second.act("capture", worker)], [{ state: "held" }, { state: "held" }, { state: "captured" }, { state: "captured" }]);
    const now = (await w.all("SELECT activity,quote_id FROM public.trail_fare_instructions WHERE id=$1", [f.second.instruction]))[0] as any, [from, until] = now.activity.departs;
    const earlier = (activity: unknown, quote = randomUUID(), who = w.id.ben) => w.one("SELECT public.trail_fare_earlier($1,$2,$3)", [who, quote, activity]);
    const at = (departs: unknown, is = now.activity.is) => ({ is, departs });
    assert.deepEqual([await earlier(now.activity), await earlier(at([until, until + 60])), await earlier(at([from - 60, from])), await earlier(at([from + 1, from + 2]))], ["taken", "taken", "taken", "taken"], "any minute in common");
    assert.deepEqual([await earlier(at([until + 1, until + 60])), await earlier(at([from - 60, from - 1])), await earlier(at([from, until], "0".repeat(64))), await earlier(now.activity, now.quote_id), await earlier(null)], [null, null, null, null, null],
      "another time, another ride, the same review, and one that could not be worked out");
    const theirs = (change: object) => earlier({ ...now.activity, ...change }, undefined, w.id.ana), later = { departs: [until + 7200, until + 7260] };
    assert.deepEqual([await theirs({}), await theirs(later), await earlier({ ...now.activity, ...later })], ["taken", "taken", "taken"], "somebody else pays for the same people's ride, and a ride moved within its plan");
    assert.deepEqual([await theirs({ riders: [w.id.ana] }), await theirs({ trip: randomUUID() }), await theirs({ ...later, plan: randomUUID() }), await earlier({ ...now.activity, ...later, plan: randomUUID() })], [null, null, null, null],
      "other people ride, another trip of somebody else, and another plan at another time");
    const service = await w.one<any>("SELECT activity FROM public.trail_fare_instructions WHERE id=$1", [f.first.instruction]);
    assert.deepEqual([service.departs, await earlier(service)], [null, "taken"]);
    assert.deepEqual([await earlier(service, now.quote_id), await earlier({ ...service, line: service.line + 1 }, now.quote_id)], [null, "taken"], "one occurrence at two stops of one review is paid once");
    assert.equal(await w.one("SELECT public.trail_fare_activity(gen_random_uuid(),0,$1)", [w.id.ben]), null);
  });

  it("K36 both rules: one of three has an old payment for the activity, so nobody is charged for the new fare until that one came back in full", async () => {
    const p = await (async () => {
      const trip = await w.newTrip(), day = await w.day(`Day ${++made}`, { currency: "USD", hour: 1, budget: 5000, crew: CREW, trip }), booking = await day.offer({ shares: { ben: 1200 } });
      await booking.share({ ben: 5000 }); await booking.agree(); booking.confirm(`first-${made}`);
      const own = { ...payment(w, booking, await w.authorize(worker, booking, "ben"), trip), day };
      assert.deepEqual([await own.act("place_hold", worker), await own.act("capture", worker)], [{ state: "held" }, { state: "captured" }]);
      return own;
    })();
    const f = await threeFares({ day: p.day, trip: p.trip }), reads = async (who: Payer) => { const r = await f.booking.read(who); return [await f.why(who), r.share_waiting_fares, r.earlier_taken_fares]; };
    await f.hold(...CREW);
    assert.deepEqual([await Promise.all(CREW.map(reads)), await Promise.all(CREW.map(f.claim))], [
      CREW.map(() => ["earlier_taken", [], [f.line]]), CREW.map(() => ({ error: "earlier_payment", earlier: "taken" }))], "his old payment is for all of them");
    for (const who of CREW) assert.equal(await f.act(who, "capture"), null);
    const old = await listedOpen(p);
    assert.deepEqual([[old.taken, old.blocks_new_fare, old.others_unpaid], await f.listed("ben"), f.taken()], [[true, true, false], null, [0, 0, 0]]);
    await tickFor(f.trip);
    assert.deepEqual(await f.news(), [], "waiting is no news");
    assert.deepEqual([await goesBack(p, "ben", 1200), await Promise.all(CREW.map(f.why)), await listedOpen(p)], ["refunded", ["may pay", "may pay", "may pay"], null]);
    for (const who of CREW) assert.deepEqual(await f.act(who, "capture"), { state: "captured" });
    assert.deepEqual(f.taken(), [1, 1, 1]);
  });

  // ── the owner's three rules of 2026-12-22 ──────────────────────────────────
  type Two = "ana" | "ben";
  /** One fare on a day of its own, approved and permitted by everybody who pays for it. `day`: replaces what is on it. */
  const fareOf = async (on: { shares: Partial<Record<Two, number>>; trip?: string; day?: Awaited<ReturnType<World["day"]>>; occurrence?: string; start?: number; hour?: number; ride?: { who: Two; shares: Partial<Record<Two, number>> }; validFor?: number; limit?: number }) => {
    const trip = on.trip ?? await w.newTrip(), day = on.day ?? await w.day(`Day ${++made}`, { currency: "USD", hour: 1, budget: on.limit ?? 9000, crew: ["ana", "ben"], trip });
    const booking = await day.offer({ shares: on.shares, ...(on.occurrence ? { occurrence: on.occurrence } : {}), ...(on.start ? { start: on.start } : {}), ...(on.hour ? { hour: on.hour } : {}), ...(on.ride ? { ride: on.ride } : {}) });
    await booking.share({ ana: on.limit ?? 9000, ben: on.limit ?? 9000 }); await booking.agree();
    booking.confirm(`rule-${++made}`, on.validFor ? { valid_until: Math.floor(Date.now() / 1000) + on.validFor } : {});
    const ids: Partial<Record<Two, string>> = {};
    for (const who of Object.keys(on.shares) as Two[]) if (on.shares[who]) ids[who] = await w.authorize(worker, booking, who);
    const act = (who: Two, action: string, by = other, instruction = ids[who]) => by.call("decide", booking.scope(who), { action, instruction });
    const row = async (who: Two, instruction = ids[who]) => (await other.call("history", w.id[who], trip)).find((x: any) => x.id === instruction);
    return { trip, day, booking, ids, act, row, line: booking.locator.line,
      hold: async (...who: Two[]) => { for (const each of who) assert.deepEqual(await act(each, "place_hold"), { state: "held" }); },
      why: async (who: Two) => { const r = await row(who); return r.can_capture ? "may pay" : r.capture_blocked ?? r.state; },
      took: (who: Two) => processor.attempts(ids[who]!).filter((a) => a.effect).length,
      listed: (who: Two) => listedOpen({ instruction: ids[who] } as Payment),
      back: (who: Two, minor: number) => goesBack({ booking, instruction: ids[who]! }, who, minor),
      ask: async (who: Two, door: (typeof DOORS)[number], by = other) => {
        const base = `/trips/${trip}/plan/whole-trails/${booking.request}`, mine = await booking.read(who);
        const r = door === "fare withdraw" ? await by.call("http", w.id[who], "POST", `${base}/fare-payments`, { action: "withdraw", instruction: ids[who] })
          : await by.call("http", w.id[who], "POST", `${base}/responses`, { action: door, version: booking.version, expected: mine.revision, ...(door === "withdraw" ? {} : { quote: booking.quote, generation: mine.generation }) });
        return { status: r.status as number, body: r.body as any };
      } };
  };
  type Fare = Awaited<ReturnType<typeof fareOf>>;
  /** A capture of `who` that left its worker and is held before the processor. */
  const leaving = async (f: Fare, who: Two, by: Worker) => {
    const late = w.stall("capturePaymentIntent"), slow = f.act(who, "capture", by);
    slow.catch(() => {});
    await Promise.race([late.arrived, slow.then((r) => { late.cancel(); throw new Error(`the capture ended early: ${JSON.stringify(r)}`); })]);
    return { slow, release: late.release };
  };

  it("K39 the review is replaced and another person pays: the activity is not charged a second time until the first payment came back in full", async () => {
    const first = await fareOf({ shares: { ana: 1200 } });
    await first.hold("ana");
    assert.deepEqual(await first.act("ana", "capture"), { state: "captured" });
    const next = await fareOf({ shares: { ben: 1200 }, trip: first.trip, day: first.day });
    await next.hold("ben");
    assert.deepEqual([await next.act("ben", "capture"), next.took("ben")], [null, 0], "Ben is not charged for what Ana paid");
    assert.deepEqual([await next.why("ben"), (await next.booking.read("ben")).earlier_taken_fares, (await first.listed("ana")).blocks_new_fare], ["earlier_taken", [next.line], true]);
    for (const by of [worker, other]) assert.equal(await next.act("ben", "capture", by), null, "nor when it is tried again");
    assert.deepEqual([await first.back("ana", 500), await next.act("ben", "capture"), next.took("ben")], ["partially_refunded", null, 0], "a part is not all of it");
    assert.deepEqual([await first.back("ana", 700), await next.why("ben"), await next.act("ben", "capture"), next.took("ben")], ["refunded", "may pay", { state: "captured" }, 1]);
  });

  it("K39b two payers at once, each with a fare of their own for the same activity: one of them is charged", async () => {
    const trip = await w.newTrip(), occurrence = `same-${randomUUID().slice(0, 8)}`;
    const a = await fareOf({ shares: { ana: 1200 }, trip, occurrence }), b = await fareOf({ shares: { ben: 1200 }, trip, occurrence });
    // Both holds at once: every payer ends up with one hold and the processor with one payment for each.
    const holds = await Promise.all([a.act("ana", "place_hold", worker), b.act("ben", "place_hold", other)]);
    assert.deepEqual(holds, [{ state: "held" }, { state: "held" }], "a hold is no charge, and neither payer has to try again");
    await w.race([() => a.act("ana", "capture", worker), () => b.act("ben", "capture", other)], trip);
    assert.equal(a.took("ana") + b.took("ben"), 1, "one charge");
    for (const by of [worker, other]) { await a.act("ana", "capture", by); await b.act("ben", "capture", by); }
    assert.equal(a.took("ana") + b.took("ben"), 1, "also after both tried again");
  });

  it("K39c everybody of a split places their hold at once: each has one hold, and nobody is charged before all agreed and hold", async () => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } });
    await f.hold("ana");
    assert.deepEqual([await f.act("ana", "capture"), await f.why("ana"), f.took("ana")], [null, "share_waiting", 0], "Ben gave his permission, and holds nothing yet");
    const g = await fareOf({ shares: { ana: 600, ben: 600 } });
    assert.deepEqual(await Promise.all([g.act("ana", "place_hold", worker), g.act("ben", "place_hold", other), g.act("ben", "place_hold", worker)]).then((r) => r.map((x) => x?.state)), ["held", "held", "held"]);
    assert.equal(w.operations.filter((o) => o.method === "confirmPaymentIntent" && o.key.endsWith(g.ids.ben!) && o.outcome === "ok:requires_capture").length >= 1, true);
    assert.deepEqual([await w.standing(g.ids.ana!), await w.standing(g.ids.ben!)], [HELD_HALF, HELD_HALF]);
    assert.deepEqual([await g.act("ana", "capture"), await g.act("ben", "capture"), g.took("ana"), g.took("ben")], [{ state: "captured" }, { state: "captured" }, 1, 1]);
  });

  it("K39d an old claim of one payer that nobody can account for: the other payer's new fare waits for its outcome, whichever it is", async () => {
    for (const lands of [false, true]) {
      const old = await fareOf({ shares: { ana: 1200 } }), gone = await w.worker();
      await old.hold("ana");
      const capture = await leaving(old, "ana", gone);
      const next = await fareOf({ shares: { ben: 1200 }, trip: old.trip, day: old.day });
      await next.hold("ben");
      assert.deepEqual([await next.act("ben", "capture"), next.took("ben"), await next.why("ben")], [null, 0, "earlier_pending"]);
      capture.release(lands ? "reply lost" : "never sent"); await assert.rejects(capture.slow, WorkerGone);
      assert.deepEqual([await next.act("ben", "capture"), next.took("ben")], [null, 0], "its worker is gone, and the claim is still open");
      if (lands) { await w.deliver(other, { duplicates: 1 }); assert.equal(await next.why("ben"), "earlier_taken"); }
      else { assert.deepEqual(await old.act("ana", "request_cancel"), { state: "canceled" }); assert.deepEqual(await next.act("ben", "capture"), { state: "captured" }); }
      assert.equal(old.took("ana") + next.took("ben"), 1);
    }
  });

  it("K40 the same occurrence written with other capitals and spaces, for the same payer and for another one: one charge", async () => {
    const tag = randomUUID().slice(0, 8);
    for (const who of ["ben", "ana"] as const) {
      const trip = await w.newTrip(), first = await fareOf({ shares: { ben: 1200 }, trip, occurrence: `Harbor Tour ${tag}${who} 10 May` });
      await first.hold("ben"); assert.deepEqual(await first.act("ben", "capture"), { state: "captured" });
      const again = await fareOf({ shares: { [who]: 1200 }, trip, occurrence: `harbor   TOUR ${tag}${who}\u00a010 may` });
      await again.hold(who);
      assert.deepEqual([await again.act(who, "capture"), again.took(who), await again.why(who)], [null, 0, "earlier_taken"], who);
    }
  });

  it("K40b publishing tells a name that differs from the published one only in capitals and spaces from the same name and from another one", async () => {
    const f = await fareOf({ shares: { ben: 1200 }, occurrence: `Dawn Tour ${randomUUID().slice(0, 8)}` });
    const [stored] = await w.all<any>("SELECT v.kind,v.object_id,v.terms->'booking_service' AS service FROM public.discovery_menu_visits v JOIN public.trail_itinerary_requests r ON r.id=$1 CROSS JOIN LATERAL jsonb_array_elements(r.binding->'stops') s WHERE v.terms#>>'{booking_service,occurrence}'=s#>>'{booking_service,occurrence}'", [f.booking.request]);
    assert.ok(stored, "the occurrence is published");
    const ambiguous = (change: object, object = stored.object_id) => w.one("SELECT public.trail_fare_occurrence_ambiguous($1,$2,$3)", [stored.kind, object, { ...stored.service, ...change }]), { issuer, occurrence } = stored.service;
    assert.deepEqual([await ambiguous({}), await ambiguous({ occurrence: `${occurrence} B` }), await ambiguous({ issuer: `${issuer}-2` }), await ambiguous({ occurrence: occurrence.toUpperCase() }, randomUUID())], [false, false, false, false]);
    assert.deepEqual([await ambiguous({ occurrence: occurrence.toUpperCase() }), await ambiguous({ occurrence: occurrence.replace(" ", " \u00a0 ") }), await ambiguous({ issuer: issuer.toUpperCase() })], [true, true, true]);
  });

  it("K40c a moved activity keeps its payment, two occurrences with names of their own are two, and another trip of other people is no concern", async () => {
    const tag = randomUUID().slice(0, 8), first = await fareOf({ shares: { ben: 1200 }, occurrence: `Tour ${tag} A` });
    await first.hold("ben"); assert.deepEqual(await first.act("ben", "capture"), { state: "captured" });
    const moved = await fareOf({ shares: { ana: 1200 }, trip: first.trip, day: first.day, hour: 30, occurrence: `Tour ${tag} A` });
    await moved.hold("ana");
    assert.deepEqual([moved.booking.start - first.booking.start, await moved.act("ana", "capture"), moved.took("ana"), await moved.why("ana")], [29 * 3600, null, 0, "earlier_taken"], "another day, the same occurrence");
    const second = await fareOf({ shares: { ana: 1200 }, trip: first.trip, occurrence: `Tour ${tag} B` });
    await second.hold("ana");
    assert.deepEqual([await second.act("ana", "capture"), second.took("ana")], [{ state: "captured" }, 1], "reviewed as another occurrence");
    const elsewhere = await fareOf({ shares: { ana: 1200 }, occurrence: `Tour ${tag} A` });
    await elsewhere.hold("ana");
    assert.deepEqual([await elsewhere.act("ana", "capture"), elsewhere.took("ana")], [{ state: "captured" }, 1], "Ben's payment on another trip is not Ana's");
  });

  for (const door of DOORS) for (const how of ["underway", "completed"] as const) {
    it(`K41 ${door} while the other payer's charge is ${how}: paused, nothing is released or taken, and operators have both payments`, async () => {
      const f = await fareOf({ shares: { ana: 600, ben: 600 } }), gone = await w.worker();
      await f.hold("ana", "ben");
      const capture = how === "underway" ? await leaving(f, "ana", gone) : null;
      if (!capture) assert.deepEqual(await f.act("ana", "capture"), { state: "captured" });
      const told = await f.ask("ben", door);
      if (door === "withdraw") assert.deepEqual([told.status, told.body.withdrawn, told.body.constraints_withdrawn, told.body.payment], [200, false, true, "withdrawal_paused"], "what he shared is taken back at once, and the payment is not");
      else assert.deepEqual([told.status, told.body.reason], [409, "withdrawal_paused"]);
      assert.deepEqual([await w.standing(f.ids.ben!), (await f.row("ben")).withdrawn, (await f.row("ben")).withdrawal_paused, (await f.row("ben")).can_capture], [HELD_HALF, false, true, false]);
      for (const by of [worker, other]) assert.equal(await f.act("ben", "capture", by), null, "nobody takes his money after he asked to withdraw");
      const [first] = await w.all("SELECT withdrawal_requested_at FROM public.trail_fare_instructions WHERE id=$1", [f.ids.ben]);
      if (door !== "withdraw") assert.deepEqual([(await f.ask("ben", door, worker)).body.reason, await w.all("SELECT withdrawal_requested_at FROM public.trail_fare_instructions WHERE id=$1", [f.ids.ben])], ["withdrawal_paused", [first]], "asked again: the same answer and the same case");
      assert.deepEqual([(await f.listed("ben")).withdrawal_paused, !!(await f.listed("ana"))], [true, true]);
      if (capture) { capture.release(); assert.deepEqual(await capture.slow, { state: "captured" }); }
      await other.call("sweep", 100); await tickFor(f.trip);
      assert.deepEqual([await w.standing(f.ids.ben!), f.took("ana"), f.took("ben"), (await f.listed("ana")).others_withdrawing], [HELD_HALF, 1, 0, true], "the sweep decides nothing here");
      // The operator settles it: his hold goes, and her payment stays listed until it came back.
      assert.deepEqual(await other.call("operator", w.id.admin, f.ids.ben, "CASE-41"), { state: "canceled" });
      assert.deepEqual([await w.standing(f.ids.ben!), await f.listed("ben"), (await f.listed("ana")).others_unpaid, f.took("ben")], [RELEASED, null, true, 0]);
      assert.deepEqual([await f.back("ana", 600), await f.listed("ana")], ["refunded", null]);
      await gone.stop().catch(() => {});
    });
  }

  for (const first of ["the claim", "the withdrawal"] as const) for (const door of ["fare withdraw", "withdraw"] as const) {
    it(`K41b a claim and ${door} at once, ${first} first: never one share taken and the other let go`, async () => {
      const f = await fareOf({ shares: { ana: 600, ben: 600 } });
      await f.hold("ana", "ben");
      const calls = [() => f.act("ana", "capture", worker) as Promise<any>, () => f.ask("ben", door, other) as Promise<any>];
      // The review's own withdrawal reads the review before it waits for the trip.
      const answers = await w.race<any>(first === "the claim" ? calls : [...calls].reverse(), f.trip);
      const [charge, told] = first === "the claim" ? answers : [...answers].reverse();
      if (first === "the claim") assert.deepEqual([charge, door === "withdraw" ? told.body.payment : told.body.reason, await w.standing(f.ids.ben!)], [{ state: "captured" }, "withdrawal_paused", HELD_HALF]);
      else assert.deepEqual([charge, told.body.withdrawn, f.took("ana"), await w.standing(f.ids.ben!)], [null, true, 0, RELEASED]);
    });
  }

  it("K41c the charge that a withdrawal waited for never happened, and its worker is gone: once that is on record the withdrawal goes through", async () => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } }), gone = await w.worker();
    await f.hold("ana", "ben");
    const capture = await leaving(f, "ana", gone);
    capture.release("never sent"); await assert.rejects(capture.slow, WorkerGone);
    assert.equal((await f.ask("ben", "fare withdraw")).body.reason, "withdrawal_paused");
    await other.call("sweep", 100);
    assert.deepEqual(await w.standing(f.ids.ben!), HELD_HALF, "nobody knows yet");
    assert.deepEqual([await f.act("ana", "request_cancel"), await w.standing(f.ids.ana!)], [{ state: "canceled" }, RELEASED]);
    await other.call("sweep", 100);
    assert.deepEqual([await w.standing(f.ids.ben!), (await f.row("ben")).withdrawn, await f.listed("ben"), await f.listed("ana"), f.took("ana") + f.took("ben")], [RELEASED, true, null, null, 0]);
  });

  it("K41d the payer takes the withdrawal back: nothing is charged by that, and then they can pay their share", async () => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } });
    await f.hold("ana", "ben");
    assert.deepEqual([await f.act("ana", "capture"), (await f.ask("ben", "withdraw_payment")).body.reason], [{ state: "captured" }, "withdrawal_paused"]);
    assert.deepEqual([await f.act("ana", "keep"), await f.act("ana", "keep", other, f.ids.ben), (await f.row("ben")).withdrawal_paused], [null, null, true], "it is not hers to take back");
    assert.deepEqual([await f.act("ben", "keep"), f.took("ben"), await f.why("ben"), await f.listed("ben"), await f.listed("ana")], [{ state: "held" }, 0, "may pay", null, null]);
    assert.deepEqual([await f.act("ben", "capture"), f.took("ben")], [{ state: "captured" }, 1]);
    const g = await fareOf({ shares: { ana: 600, ben: 600 } });
    await g.hold("ana", "ben"); await g.act("ana", "capture");
    assert.equal((await g.ask("ben", "withdraw")).body.payment, "withdrawal_paused");
    assert.deepEqual([await g.act("ben", "keep"), (await g.row("ben")).withdrawal_paused], [null, true], "what he agreed to is gone with the whole review, so only an operator can end it");
  });

  it("K44 one of three has paid and another asks to withdraw: the third is not charged until that is settled", async () => {
    for (const settled of ["taken back", "cancelled"] as const) {
      const f = await threeFares();
      await f.hold("ana", "ben", "cam");
      assert.deepEqual([await f.act("ana", "capture"), await f.act("ben", "withdraw")], [{ state: "captured" }, { error: "withdrawal_paused" }]);
      for (const by of [worker, other]) assert.equal(await f.act("cam", "capture", by), null);
      assert.deepEqual([await f.claim("cam"), await f.why("cam"), f.taken()[2]], [{ error: "share_unsettled" }, "share_unsettled", 0]);
      if (settled === "taken back") {
        assert.deepEqual([await f.act("ben", "keep"), await f.act("cam", "capture"), await f.act("ben", "capture"), f.taken()], [{ state: "held" }, { state: "captured" }, { state: "captured" }, [1, 1, 1]]);
      } else {
        assert.deepEqual(await other.call("operator", w.id.admin, f.ids.ben, "CASE-THIRD"), { state: "canceled" });
        assert.deepEqual([await f.act("cam", "capture"), await f.why("cam"), f.taken()[2], (await f.listed("ana")).others_unpaid], [null, "share_ended", 0, true]);
      }
    }
  });

  it("K44b a paused share that was never sent to the processor: it cannot be sent, operators have it, and ending it is final", async () => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } });
    await f.hold("ana");
    // Ana's capture was started before 4395, which asks for Ben's hold first.
    await w.all("UPDATE public.trail_fare_instructions SET capture_claimed_at=statement_timestamp() WHERE id=$1", [f.ids.ana]);
    assert.equal((await f.ask("ben", "fare withdraw")).body.reason, "withdrawal_paused");
    const before = processor.attempts(f.ids.ben!).length;
    for (const by of [worker, other]) assert.equal(await f.act("ben", "place_hold", by), null);
    assert.deepEqual([processor.attempts(f.ids.ben!).length, (await f.listed("ben"))?.withdrawal_paused, (await f.row("ben")).hold_blocked ?? null], [before, true, "withdrawal_paused"]);
    assert.deepEqual([await other.call("operator", w.id.admin, f.ids.ben, "CASE-44"), await f.listed("ben"), (await f.row("ben")).withdrawn], [{ state: "withdrawn" }, null, true], "nothing was sent, so nothing is left to release");
  });

  it("K42 the new fare ran out unpaid: the payment that stood in its way stays with the operators until it came back or they close it", async () => {
    const old = await fareOf({ shares: { ana: 1200 } });
    await old.hold("ana"); assert.deepEqual(await old.act("ana", "capture"), { state: "captured" });
    const next = await fareOf({ shares: { ben: 1200 }, trip: old.trip, day: old.day, validFor: 20 }), ends = Date.now() + 21_000;
    await next.hold("ben");
    assert.equal((await old.listed("ana"))?.blocks_new_fare, true);
    await new Promise((done) => setTimeout(done, ends - Date.now()));
    assert.deepEqual([(await old.listed("ana"))?.blocks_new_fare, (await next.listed("ben"))?.over], [true, true], "expired");
    assert.deepEqual([await other.call("operator", w.id.admin, next.ids.ben, "CASE-42"), await next.listed("ben"), (await old.listed("ana"))?.blocks_new_fare], [{ state: "canceled" }, null, true], "and the expired hold let go");
    const [before] = await w.all("SELECT * FROM public.trail_fare_observations WHERE instruction=$1 ORDER BY provider_time DESC LIMIT 1", [old.ids.ana]);
    assert.deepEqual([await other.call("closeCase", w.id.admin, old.ids.ana, "CASE-42"), await old.listed("ana")], [{ closed: true }, null]);
    assert.deepEqual([(await w.all("SELECT * FROM public.trail_fare_observations WHERE instruction=$1 ORDER BY provider_time DESC LIMIT 1", [old.ids.ana]))[0], old.took("ana")], [before, 1], "closing moves no money");
    const third = await fareOf({ shares: { ben: 1200 }, trip: old.trip, day: old.day });
    await third.hold("ben");
    assert.deepEqual([await third.act("ben", "capture"), third.took("ben"), (await old.listed("ana"))?.blocks_new_fare], [null, 0, true], "it still stands in the way of a further fare, and that is a case again");
  });

  it("K42b a paid share whose other half is blocked by a payment on another trip is on the operators' list", async () => {
    const occurrence = `stranded-${randomUUID().slice(0, 8)}`, shared = await fareOf({ shares: { ana: 600, ben: 600 }, occurrence }), elsewhere = await fareOf({ shares: { ben: 1200 }, occurrence });
    await shared.hold("ana", "ben"); await elsewhere.hold("ben");
    assert.deepEqual([await shared.act("ana", "capture"), await elsewhere.act("ben", "capture")], [{ state: "captured" }, { state: "captured" }]);
    assert.deepEqual([await shared.act("ben", "capture"), await shared.why("ben"), (await shared.listed("ana"))?.others_unpaid, (await elsewhere.listed("ben"))?.blocks_new_fare], [null, "earlier_taken", true, true]);
    assert.equal((await other.call("closeCase", w.id.admin, shared.ids.ben, "CASE-X")).error, "conflict", "his share is not paid, so there is nothing to close");
  });

  // ── a payment that was taken, and refunds without an answer (22 December) ───
  /** Asks the whole or a part of `who`'s money back, without waiting for the processor's event. */
  const asksBack = async (f: Fare, who: Two, minor: number, by = other) => {
    f.booking.credit(`back-${randomUUID().slice(0, 8)}`, who, minor);
    return by.call("decide", f.booking.scope(who), { action: "request_refund", instruction: f.ids[who], token: await offered({ booking: f.booking, instruction: f.ids[who]! }, who) });
  };
  /** Asks for the credit that the carrier states now, whether or not it is offered: the page may be an old one. */
  const asksFor = (f: Fare, who: Two, by = other) => by.call("decide", f.booking.scope(who), { action: "request_refund", instruction: f.ids[who], token: rankingDigest(f.booking.credited(who)) });
  /** The time until the sweep tries this payment's refunds again has passed. */
  const triesAgain = (id: string) => w.all("UPDATE public.trail_fare_credit_requests SET asked_at=asked_at-interval '2 hours',tried_at=NULL WHERE instruction=$1", [id]);
  /** The sweep, or the payer, sent it again more than ten minutes ago. */
  const stopped = (id: string) => w.all("UPDATE public.trail_fare_credit_requests SET tried_at=tried_at-interval '11 minutes' WHERE instruction=$1", [id]);
  const refusal = (id: string) => w.one<string | null>("SELECT no_effect_event FROM public.trail_fare_credit_requests WHERE instruction=$1", [id]);
  const answers = (reason: string, retriable = false) => w.refuse({ method: "refundPayment", answer: { status: "failed", provider: "fake", reason, detail: "refused", retriable } });
  const refundsSent = async (id: string) => { const { intentRef } = await intentOf(id); return w.operations.filter((o) => o.method === "refundPayment" && o.intent === intentRef).map((o) => o.key); };
  /** How operators have it on their list: is its case open, and what still has to go back? Null: it is not on it. */
  const stands = async (f: Fare, who: Two) => { const row = await f.listed(who); return row && { open: row.case_open, owed: row.return_owed }; };
  const heard = async (id: string) => (await w.all<{ title: string }>("SELECT title FROM public.notifications WHERE event_type='trip.shared_payment' AND source_id LIKE $1 ORDER BY created_at,id", [`${id}:%`])).map((n) => n.title);

  it("K46 a payer withdraws a payment that was taken: it is not confirmed, the reason says so, and no money moves", async () => {
    const f = await fareOf({ shares: { ben: 1200 } });
    await f.hold("ben"); assert.deepEqual(await f.act("ben", "capture"), { state: "captured" });
    for (const by of [other, worker]) {
      const r = await f.ask("ben", "fare withdraw", by);
      assert.deepEqual([r.status, r.body.reason, r.body.withdrawn ?? null], [409, "already_charged", null]);
      assert.match(r.body.message, /already charged/);
    }
    assert.deepEqual([(await f.row("ben")).withdrawn, await w.standing(f.ids.ben!)], [false, TAKEN]);
    assert.equal((await f.act("ben", "request_cancel")).state, "captured", "asking to cancel says what became of it");
    assert.equal(await f.back("ben", 1200), "refunded");
    assert.deepEqual([(await f.ask("ben", "fare withdraw")).body.reason, (await f.row("ben")).state], ["already_charged", "refunded"]);
    // Somebody else learns nothing by asking about it.
    assert.equal(await other.call("decide", f.booking.scope("ana"), { action: "withdraw", instruction: f.ids.ben }), null);
  });
  it("K47 a refund whose worker is gone before or after the processor heard of it is sent again under its key, and stays one refund", async () => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } });
    await f.hold("ana", "ben"); assert.deepEqual([await f.act("ana", "capture"), await f.act("ben", "capture")], [{ state: "captured" }, { state: "captured" }]);
    for (const [who, when] of [["ben", "before"], ["ana", "after"]] as const) {
      const id = f.ids[who]!; w.loseReply("refundPayment", when);
      await assert.rejects(asksBack(f, who, 600, await w.worker()), WorkerGone);
      assert.equal((await w.standing(id))!.refunded, when === "before" ? 0 : 600);
      await other.call("tick");
      assert.equal(await w.one("SELECT tries FROM public.trail_fare_credit_requests WHERE instruction=$1", [id]), 0, "not at once: its own worker may still be at it");
      assert.notEqual((await f.listed(who))?.refund_unanswered, true);
      await triesAgain(id);
      assert.equal((await f.listed(who)).refund_unanswered, true, "operators have it after an hour");
      const sweep = await w.session();
      try {
        await sweep.query("BEGIN"); await sweep.query("SELECT FROM public.trail_fare_credit_requests WHERE instruction=$1 FOR UPDATE", [id]);
        await w.all("SET lock_timeout='2s'");
        assert.deepEqual(await w.all("SELECT public.trail_fare_due_credits(100)"), [], "what one sweep has, another one leaves and does not wait for");
      } finally { await w.all("RESET lock_timeout"); await sweep.query("ROLLBACK"); await sweep.end(); }
      await Promise.all([other.call("tick"), worker.call("tick")]); await w.deliver(other);
      assert.equal((await w.standing(id))!.refunded, 600);
      assert.equal(await w.one("SELECT operation IS NOT NULL AND no_effect_event IS NULL FROM public.trail_fare_credit_requests WHERE instruction=$1", [id]), true);
      const sent = await refundsSent(id); await triesAgain(id); await other.call("tick");
      assert.deepEqual([(await refundsSent(id)).length, new Set(sent).size, await f.listed(who)], [sent.length, 1, null], "one with an answer is not sent again");
    }
  });
  it("K47b every try without an answer waits longer than the one before, up to an hour", async () => {
    const f = await fareOf({ shares: { ben: 1200 } }), id = f.ids.ben!;
    await f.hold("ben"); assert.deepEqual(await f.act("ben", "capture"), { state: "captured" });
    w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(f, "ben", 1200, await w.worker()), WorkerGone);
    // Nothing is sent here: the database only says which ones are due, and counts.
    const due = async (seconds: number) => {
      await w.all("UPDATE public.trail_fare_credit_requests SET asked_at=statement_timestamp()-interval '3 hours',tried_at=statement_timestamp()-make_interval(secs=>$2) WHERE instruction=$1", [id, seconds]);
      return (await w.all<any>("SELECT public.trail_fare_due_credits(100) AS d")).filter((r) => r.d.instruction === id).length;
    };
    assert.deepEqual([await due(25), await due(35), await due(55), await due(65), await due(115), await due(125)], [0, 1, 0, 1, 0, 1], "30, 60 and 120 seconds");
    await w.all("UPDATE public.trail_fare_credit_requests SET tries=40 WHERE instruction=$1", [id]);
    assert.deepEqual([await due(3500), await due(3700), await w.one("SELECT tries FROM public.trail_fare_credit_requests WHERE instruction=$1", [id])], [0, 1, 41]);
  });
  it("K48 the processor refuses a refund for good: that is on record, the others can go on, and operators have it until they close it", async () => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } });
    await f.hold("ana", "ben"); assert.deepEqual(await f.act("ana", "capture"), { state: "captured" });
    try {
      answers("provider_error", true); assert.equal((await asksBack(f, "ana", 600)).state, "refund_pending");
      assert.equal(await f.why("ben"), "share_unsettled", "nobody knows yet whether the money goes back");
      // Neither of these says that the refund has no effect.
      for (const reason of ["provider_error", "idempotency_conflict"]) { answers(reason); await triesAgain(f.ids.ana!); await other.call("tick"); assert.equal(await refusal(f.ids.ana!), null, reason); }
      answers("illegal_state"); await triesAgain(f.ids.ana!); await other.call("tick");
    } finally { w.refuse(null); }
    assert.deepEqual([await refusal(f.ids.ana!), (await w.standing(f.ids.ana!))!.refunded], ["answer:illegal_state", 0]);
    const refused = { command_key: await w.one("SELECT command_key FROM public.trail_fare_credit_requests WHERE instruction=$1", [f.ids.ana]), operation: "late-48", event: "evt-48", state: "succeeded", currency: "USD", amount_minor: 600 };
    assert.deepEqual([await w.one("SELECT public.trail_fare_late_credit($1,'fake',jsonb_build_object('intentRef',$2::text,'chargeModel','platform','recipientRef',NULL),$3)", [f.ids.ana, (await intentOf(f.ids.ana!)).intentRef, refused]), await refusal(f.ids.ana!)], [false, "answer:illegal_state"], "what the processor refused is not taken back");
    const listed = await f.listed("ana");
    assert.deepEqual([listed.refund_refused, listed.refund_unanswered, listed.others_unpaid, listed.taken], [true, false, false, true]);
    assert.deepEqual([await f.why("ben"), await f.act("ben", "capture")], ["may pay", { state: "captured" }]);
    const before = await refundsSent(f.ids.ana!); await triesAgain(f.ids.ana!); await other.call("tick");
    assert.deepEqual(await refundsSent(f.ids.ana!), before, "a refused one is not sent again");
    assert.deepEqual([await other.call("closeCase", w.id.admin, f.ids.ana, "CASE-47"), await stands(f, "ana")], [{ closed: true }, { open: false, owed: 600 }], "closed, and the money still has to go back");
    assert.equal(await f.back("ben", 600), "refunded");
    const command = await w.one("SELECT command_key FROM public.trail_fare_credit_requests WHERE instruction=$1", [f.ids.ben]);
    assert.deepEqual([await w.one("SELECT public.trail_fare_credit_refused($1,$2,'not_found')", [f.ids.ben, command]), await refusal(f.ids.ben!)], [false, null], "a late refusal does not undo a refund that went through");
    const again = await f.listed("ana");
    assert.deepEqual([again?.others_unpaid, again?.case_closed_ref], [true, "CASE-47"], "closing one matter does not hide the next one");
  });
  it("K48b the payer reads at once that the processor refused the refund", async () => {
    const f = await fareOf({ shares: { ben: 1200 } });
    await f.hold("ben"); assert.deepEqual(await f.act("ben", "capture"), { state: "captured" });
    answers("amount_exceeds_refundable");
    try { assert.deepEqual(await asksBack(f, "ben", 1200), { state: "refund_rejected" }); } finally { w.refuse(null); }
    assert.deepEqual([await refusal(f.ids.ben!), (await f.listed("ben")).refund_refused], ["answer:amount_exceeds_refundable", true]);
    assert.deepEqual([await f.back("ben", 1200), await f.listed("ben")], ["refunded", null], "nothing is left to settle once all of it came back by another refund");
  });
  it("K48c a refund without an answer is not sent again while the bank disputes the charge, and is once the dispute was won", async () => {
    const f = await fareOf({ shares: { ben: 1200 } });
    await f.hold("ben"); assert.deepEqual(await f.act("ben", "capture"), { state: "captured" });
    w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(f, "ben", 1200, await w.worker()), WorkerGone);
    const { intentRef } = await intentOf(f.ids.ben!), disputeRef = `dispute-47-${made}`;
    for (const [state, minute, refunded] of [["needs_response", 1, 0], ["won", 2, 1200]] as const) {
      const said = await w.one<any>("SELECT public.trail_record_fare_dispute('fake',$1)", [{ disputeRef, intentRef, recipientRef: null, state, amount: { amountMinor: 1200, currency: "USD" }, updatedAt: new Date(Date.UTC(2026, 11, 19, 1, minute)).toISOString(), postsLoss: true }]);
      assert.equal(said.state, state);
      await triesAgain(f.ids.ben!);
      assert.equal((await f.listed("ben"))?.dispute_open, state !== "won", "the operator sees the latest dispute before the retry");
      await other.call("tick"); await w.deliver(other);
      assert.deepEqual([state, (await w.standing(f.ids.ben!))!.refunded, (await f.listed("ben"))?.refund_unanswered ?? false], [state, refunded, !refunded]);
    }
  });
  it("K52 once an operator closed the case of a refund without an answer, nothing sends it any more, and the others go on waiting", async () => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } }), id = f.ids.ana!;
    await f.hold("ana", "ben"); assert.deepEqual(await f.act("ana", "capture"), { state: "captured" });
    f.booking.credit("lost-52", "ana", 600);
    const token = (await f.row("ana")).refund_offer.token, again = (by: Worker) => by.call("decide", f.booking.scope("ana"), { action: "request_refund", instruction: id, token });
    w.loseReply("refundPayment", "before"); await assert.rejects(again(await w.worker()), WorkerGone);
    await triesAgain(id); assert.equal((await f.listed("ana")).refund_unanswered, true);
    assert.deepEqual(await other.call("closeCase", w.id.admin, id, "CASE-52"), { closed: true });
    assert.deepEqual([await refusal(id), await stands(f, "ana")], ["closed:CASE-52", { open: false, owed: 600 }]);
    const sent = await refundsSent(id);
    await triesAgain(id); await Promise.all([other.call("tick"), worker.call("tick")]);
    assert.deepEqual(await again(other), { state: "refund_rejected" }, "nor when its payer asks again");
    await w.deliver(other);
    assert.deepEqual([await refundsSent(id), (await w.standing(id))!.refunded, await stands(f, "ana")], [sent, 0, { open: false, owed: 600 }]);
    assert.deepEqual([await f.why("ben"), await f.act("ben", "capture"), f.took("ben")], ["share_unsettled", null, 0], "nobody knows yet what the operator did about it");
    // The operator sends the money back at the processor: Ben's share is of no use any more.
    assert.equal(await f.back("ana", 600), "refunded");
    assert.deepEqual([await f.why("ben"), await f.listed("ana")], ["share_ended", null]);
  });
  it("K52b a refund that reached the processor before the case was closed is booked when it says so, and only then", async () => {
    // Its answer was lost, or it comes while the case is being closed.
    for (const how of ["lost", "on its way"] as const) {
      const f = await fareOf({ shares: { ben: 1200 } }), id = f.ids.ben!;
      await f.hold("ben"); assert.deepEqual(await f.act("ben", "capture"), { state: "captured" });
      let late: Promise<unknown> | null = null, held: { arrived: Promise<void>; release: () => void } | null = null;
      w.loseReply("refundPayment", how === "lost" ? "after" : "before"); await assert.rejects(asksBack(f, "ben", 1200, await w.worker()), WorkerGone);
      await triesAgain(id);
      if (how === "on its way") {
        held = w.stall("refundPayment"); late = worker.call("tick"); await held.arrived;
        assert.deepEqual([(await f.listed("ben")).refund_waiting, await other.call("closeCase", w.id.admin, id, "CASE-53"), await refusal(id)], [true, { error: "refund_waiting" }, null], "the sweep is sending it just now");
        await stopped(id);
      }
      assert.deepEqual([how, await other.call("closeCase", w.id.admin, id, "CASE-53"), await refusal(id)], [how, { closed: true }, "closed:CASE-53"]);
      if (held) {
        held.release(); await late;
        const after = await f.listed("ben"); assert.deepEqual([after.refund_after_close, after.refund_unanswered, after.case_open, (await w.standing(id))!.refunded, after.return_owed], [true, false, true, 1200, 0], "the processor took it up after all, and the operator has to know before its event comes");
      }
      const { intentRef } = await intentOf(id), command = await w.one<string>("SELECT command_key FROM public.trail_fare_credit_requests WHERE instruction=$1", [id]);
      const said = (state: string, amount: number) => w.one<boolean>("SELECT public.trail_fare_late_credit($1,'fake',jsonb_build_object('intentRef',$2::text,'chargeModel','platform','recipientRef',NULL),$3)",
        [id, intentRef, { command_key: command, operation: "somebody-elses", event: "evt-52", state, currency: "USD", amount_minor: amount }]);
      for (const [state, amount] of [["failed", 1199], ["pending", 1200], ["succeeded", 1199]] as const) assert.deepEqual([state, await said(state, amount), await refusal(id)], [state, false, "closed:CASE-53"], "this proves nothing");
      await w.deliver(other, { duplicates: 1 });
      assert.deepEqual([how, (await w.standing(id))!.refunded, await refusal(id), await f.listed("ben"), (await f.row("ben")).state], [how, 1200, null, null, "refunded"], "it is in the books, once");
      assert.equal(await w.one("SELECT count(*)::int FROM public.trail_posted_fare_movements WHERE instruction=$1 AND kind='refund'", [id]), 1);
    }
  });
  it("K52c a refund that the processor has accepted stays open when the case is closed, and its event books it", async () => {
    const f = await fareOf({ shares: { ben: 1200 } }), id = f.ids.ben!;
    await f.hold("ben"); assert.deepEqual(await f.act("ben", "capture"), { state: "captured" });
    await asksBack(f, "ben", 1200);
    assert.equal(await w.one("SELECT operation IS NOT NULL AND no_effect_event IS NULL FROM public.trail_fare_credit_requests WHERE instruction=$1", [id]), true, "accepted, and its event has not come");
    assert.equal(await f.listed("ben"), null, "that is no case for an hour");
    await triesAgain(id);
    const had = await f.listed("ben"); assert.deepEqual([had.refund_accepted, had.refund_unanswered, had.refund_waiting], [true, false, false], "it is not sent again, so nobody is told that it is");
    assert.deepEqual([await other.call("closeCase", w.id.admin, id, "CASE-55"), await refusal(id), await f.listed("ben")], [{ closed: true }, null, null]);
    await w.deliver(other);
    assert.deepEqual([(await w.standing(id))!.refunded, await refusal(id), await f.listed("ben")], [1200, null, null]);
  });
  it("K52d no case is closed within an hour after a refund was asked for that has no outcome, and the operator hears why", async () => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } }), id = f.ids.ana!, close = () => other.call("closeCase", w.id.admin, id, "CASE-54");
    await f.hold("ana", "ben"); assert.deepEqual([await f.act("ana", "capture"), await f.act("ben", "withdraw"), await other.call("operator", w.id.admin, f.ids.ben, "CASE-54")], [{ state: "captured" }, { error: "withdrawal_paused" }, { state: "canceled" }]);
    // The processor accepted one, and its event has not come. Once it has, the rest can be closed at once.
    await asksBack(f, "ana", 200);
    assert.deepEqual([(await f.listed("ana")).others_unpaid, await close(), (await f.listed("ana"))?.case_closed_at], [true, { error: "refund_waiting" }, null], "an operator who sent the money back by hand now would send it twice");
    await w.deliver(other);
    assert.deepEqual([(await w.standing(id))!.refunded, await close(), await f.listed("ana")], [200, { closed: true }, null]);
    // The next one is lost on its way. The case that is closed already is not said to be closed again.
    w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(f, "ana", 400, await w.worker()), WorkerGone);
    const waits = () => w.one("SELECT count(*)::int FROM public.trail_fare_credit_requests WHERE instruction=$1 AND operation IS NULL AND no_effect_event IS NULL", [id]);
    assert.deepEqual([await close(), await waits()], [{ error: "refund_waiting" }, 1]);
    const sent = await refundsSent(id);
    await triesAgain(id);
    assert.deepEqual([(await f.listed("ana")).refund_unanswered, await close(), await waits(), await stands(f, "ana")], [true, { closed: true }, 0, { open: false, owed: 400 }], "after an hour closing ends it");
    await triesAgain(id); await other.call("tick"); await w.deliver(other);
    assert.deepEqual([(await w.standing(id))!.refunded, await refundsSent(id)], [200, sent], "and nothing sends it any more");
  });
  it("K52e a refund that fails after its case was closed is a case again", async () => {
    for (const how of ["lost", "on its way"] as const) {
      const f = await fareOf({ shares: { ana: 600, ben: 600 } }), id = f.ids.ana!;
      await f.hold("ana", "ben"); assert.deepEqual(await f.act("ana", "capture"), { state: "captured" });
      let late: Promise<unknown> | null = null, held: { arrived: Promise<void>; release: () => void } | null = null;
      if (how === "lost") w.processor.control.script.rejectNextFareRefund();
      w.loseReply("refundPayment", how === "lost" ? "after" : "before"); await assert.rejects(asksBack(f, "ana", 600, await w.worker()), WorkerGone);
      await triesAgain(id);
      if (how === "on its way") { w.processor.control.script.rejectNextFareRefund(); held = w.stall("refundPayment"); late = worker.call("tick"); await held.arrived; await stopped(id); }
      assert.deepEqual([how, await other.call("closeCase", w.id.admin, id, "CASE-56"), await refusal(id), await stands(f, "ana"), await f.why("ben")], [how, { closed: true }, "closed:CASE-56", { open: false, owed: 600 }, "share_unsettled"]);
      if (held) { held.release(); await late; }
      await w.deliver(other, { duplicates: 1 });
      const again = await f.listed("ana");
      assert.deepEqual([how, again?.refund_refused, again?.refund_unanswered, again?.case_closed_ref], [how, true, false, "CASE-56"], "the operator looked while it was on its way, and has to hear that it did not arrive");
      assert.doesNotMatch((await refusal(id))!, /^closed:/, "what the processor said is on record");
      assert.deepEqual([(await w.standing(id))!.refunded, await f.why("ben"), await f.act("ben", "capture"), f.took("ben")], [0, "share_unsettled", null, 0], "nobody knows yet whether the operator sent the money by hand");
      assert.deepEqual([await other.call("closeCase", w.id.admin, id, "CASE-57"), await stands(f, "ana"), await f.why("ben")], [{ closed: true }, { open: false, owed: 600 }, "share_unsettled"]);
      await w.deliver(other); assert.deepEqual(await stands(f, "ana"), { open: false, owed: 600 }, "once");
      assert.deepEqual([(await byHand(f, "ana", 600, "CASE-58")).owed, await stands(f, "ana"), await f.why("ben")], [0, null, "share_ended"], "the record settles it");
    }
  });
  // ── money that an operator sent back outside the processor ─────────────────
  /** An operator records that they sent `minor` back to `who` by hand, under `ref`. */
  const byHand = (f: Fare, who: Two, minor: number, ref: string, entry: string = randomUUID(), by = other) => by.call("byHand", w.id.admin, f.ids[who], { entry, case: ref, amount_minor: minor });
  const entries = (id: string) => w.all<any>("SELECT id,amount_minor::int AS amount,case_ref,credits,corrected_ref FROM public.trail_fare_outside_returns WHERE instruction=$1 ORDER BY recorded_at,id", [id]);
  const refundsBooked = (id: string) => w.one<number>("SELECT count(*)::int FROM public.trail_posted_fare_movements WHERE instruction=$1 AND kind='refund'", [id]);
  const refusedRefund = async (f: Fare, who: Two, minor: number) => {
    answers("illegal_state");
    try { assert.deepEqual(await asksBack(f, who, minor), { state: "refund_rejected" }); } finally { w.refuse(null); }
  };
  /** Ana's share was taken, her refund got no answer, and an operator closed the case for that. */
  const lostAndClosed = async (ref: string, heardOf: "before" | "after" = "before", minor = 600) => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } }), id = f.ids.ana!;
    await f.hold("ana", "ben"); assert.deepEqual(await f.act("ana", "capture"), { state: "captured" });
    w.loseReply("refundPayment", heardOf); await assert.rejects(asksBack(f, "ana", minor, await w.worker()), WorkerGone);
    await triesAgain(id);
    assert.deepEqual([await byHand(f, "ana", minor, ref), await entries(id)], [{ error: "refund_waiting" }, []], "until the case is closed it is still sent");
    assert.deepEqual([await other.call("closeCase", w.id.admin, id, ref), await stands(f, "ana"), await f.why("ben")], [{ closed: true }, { open: false, owed: minor }, minor === 600 ? "share_unsettled" : "may pay"], "closing alone changes nothing about the money");
    return { f, id };
  };
  it("K53 money that went back by hand is recorded: nothing refunds it once more, and who shares the fare is done waiting", async () => {
    const { f, id } = await lostAndClosed("CASE-60");
    f.booking.credit("second-60", "ana", 600);
    const ask = (by = other) => asksFor(f, "ana", by);
    assert.deepEqual([(await f.row("ana")).refund_offer, await ask()], [null, null], "a new credit of the carrier waits for what the operator did");
    const sent = await refundsSent(id), entry = randomUUID();
    assert.deepEqual(await byHand(f, "ana", 600, "CASE-60", entry), { entry, owed: 0 });
    assert.deepEqual([await stands(f, "ana"), (await f.row("ana")).refund_offer, await ask(), await ask(worker)], [null, null, null, null], "neither offered nor sent");
    assert.deepEqual([await f.why("ben"), await f.act("ben", "capture"), f.took("ben")], ["share_ended", null, 0], "as if the refund had come through");
    // The same entry again, from two workers, and the same amount once more under the same case.
    assert.deepEqual(await Promise.all([byHand(f, "ana", 600, "CASE-60", entry, worker), byHand(f, "ana", 600, "CASE-60", entry), byHand(f, "ana", 600, "CASE-60")]), Array(3).fill({ entry, owed: 0 }));
    await triesAgain(id); await Promise.all([other.call("tick"), worker.call("tick")]); await w.deliver(other);
    assert.deepEqual([(await entries(id)).map((x) => [x.id, x.amount, x.case_ref]), await refundsSent(id), await refundsBooked(id), (await w.standing(id))!.refunded], [[[entry, 600, "CASE-60"]], sent, 0, 0], "and it is no refund of the processor");
    assert.equal(await w.one("SELECT has_table_privilege('service_role','public.trail_fare_outside_returns','INSERT')"), false);
  });
  it("K53b a part that went back by hand leaves the rest to be refunded, and no more than the rest", async () => {
    const f = await fareOf({ shares: { ben: 1200 } }), id = f.ids.ben!;
    await f.hold("ben"); assert.deepEqual(await f.act("ben", "capture"), { state: "captured" });
    await refusedRefund(f, "ben", 500);
    assert.deepEqual([await stands(f, "ben"), (await byHand(f, "ben", 200, "CASE-61")).owed, (await f.listed("ben")).refund_refused, await stands(f, "ben")], [{ open: true, owed: 500 }, 300, true, { open: true, owed: 300 }]);
    assert.deepEqual([(await byHand(f, "ben", 300, "CASE-62")).owed, await stands(f, "ben")], [0, null], "nothing is left to settle");
    f.booking.credit("more-61", "ben", 701);
    assert.equal((await f.row("ben")).refund_offer, null, "it waits for the operator");
    assert.ok((await byHand(f, "ben", 0, "CASE-62")).entry);
    assert.deepEqual([(await f.row("ben")).refund_offer, await asksFor(f, "ben")], [null, null], "more than is left");
    assert.deepEqual([await f.back("ben", 700), await stands(f, "ben"), (await w.standing(id))!.refunded], ["partially_refunded", null, 700], "nobody was paid back twice");
    assert.deepEqual([await byHand(f, "ben", 1, "CASE-63"), (await entries(id)).filter((x) => x.amount).length], [{ error: "too_much" }, 2]);
    // Another refund that went through is not the one that was refused.
    const g = await fareOf({ shares: { ben: 1200 } }); await g.hold("ben"); assert.deepEqual(await g.act("ben", "capture"), { state: "captured" });
    await refusedRefund(g, "ben", 500);
    assert.deepEqual([await g.back("ben", 700), await stands(g, "ben"), (await byHand(g, "ben", 500, "CASE-90")).owed, await stands(g, "ben")], ["partially_refunded", { open: true, owed: 500 }, 0, null]);
    // Half of a share came back: the other half is still paid, so nobody waits for it.
    const h = await lostAndClosed("CASE-91", "before", 300);
    assert.deepEqual([(await byHand(h.f, "ana", 300, "CASE-91")).owed, await h.f.why("ben"), await h.f.act("ben", "capture")], [0, "may pay", { state: "captured" }]);
  });
  it("K53c what cannot be recorded: more than was taken and did not go back, anything while a refund has no outcome, or another amount under the same case", async () => {
    const f = await fareOf({ shares: { ben: 1200 } }), id = f.ids.ben!, none = async (says: string, minor: number, ref: string) => assert.deepEqual([await byHand(f, "ben", minor, ref), await entries(id)], [{ error: says }, []], `${says} ${minor} ${ref}`);
    await f.hold("ben"); await none("too_much", 1200, "CASE-64"); // only held
    assert.deepEqual(await f.act("ben", "capture"), { state: "captured" });
    await none("too_much", 1201, "CASE-64"); await none("conflict", 0, "CASE-64"); await none("invalid", -1, "CASE-64"); await none("invalid", 100, "no");
    assert.deepEqual(await other.call("byHand", w.id.admin, randomUUID(), { entry: randomUUID(), case: "CASE-64", amount_minor: 1 }), { error: "not_found" });
    assert.deepEqual(await other.call("correct", w.id.admin, randomUUID(), "CASE-64"), { error: "not_found" });
    // The processor accepted a refund, and its event has not come.
    await asksBack(f, "ben", 200); await none("refund_waiting", 100, "CASE-64"); await triesAgain(id); await none("refund_waiting", 100, "CASE-64");
    await w.deliver(other); await none("too_much", 1001, "CASE-64");
    // The payer's bank took a part back.
    const { intentRef } = await intentOf(id);
    assert.equal((await w.one<any>("SELECT public.trail_record_fare_dispute('fake',$1)", [{ disputeRef: `dispute-64-${made}`, intentRef, recipientRef: null, state: "lost", amount: { amountMinor: 300, currency: "USD" }, updatedAt: new Date(Date.UTC(2026, 11, 19, 1, 1)).toISOString(), postsLoss: true }])).state, "lost");
    await none("too_much", 701, "CASE-64");
    assert.equal((await byHand(f, "ben", 400, "CASE-64")).owed, 0);
    assert.deepEqual([await byHand(f, "ben", 300, "CASE-64"), await byHand(f, "ben", 301, "CASE-65"), (await entries(id)).length], [{ error: "other_entry" }, { error: "too_much" }, 1]);
    assert.equal(await stands(f, "ben"), null, "two hundred by the processor, three to the bank, four by hand: nothing went back twice");
  });
  it("K53d a refund and an entry at the same time, or two entries: the money goes back once", async () => {
    for (let round = 0; round < 6; round++) {
      const f = await fareOf({ shares: { ben: 1200 } }), id = f.ids.ben!;
      await f.hold("ben"); assert.deepEqual(await f.act("ben", "capture"), { state: "captured" });
      f.booking.credit(`race-${round}`, "ben", 1200); const { token } = (await f.row("ben")).refund_offer;
      const calls = [() => worker.call("decide", f.booking.scope("ben"), { action: "request_refund", instruction: id, token }), () => byHand(f, "ben", 1200, "CASE-66")];
      const [asked, hand] = round % 2 ? await Promise.all(calls.map((c) => c())) : (await Promise.all([...calls].reverse().map((c) => c()))).reverse();
      await w.deliver(other);
      assert.deepEqual([(await w.standing(id))!.refunded, (await entries(id)).length], "entry" in hand ? [0, 1] : [1200, 0], JSON.stringify([round, asked, hand]));
      if (!("entry" in hand)) continue;
      const g = await fareOf({ shares: { ben: 1200 } }); await g.hold("ben"); assert.deepEqual(await g.act("ben", "capture"), { state: "captured" });
      const two = await Promise.all([byHand(g, "ben", 700, "CASE-67", randomUUID(), worker), byHand(g, "ben", 700, "CASE-68")]);
      assert.deepEqual([two.filter((x) => x.error === "too_much").length, (await entries(g.ids.ben!)).length], [1, 1]);
    }
  });
  it("K54 a wrong entry is corrected: it stays on record, and the refund and the others wait again", async () => {
    const { f, id } = await lostAndClosed("CASE-70"), wrong = randomUUID(), mine = async () => (await other.call("returns", null)).returns.filter((x: any) => x.instruction === id);
    assert.deepEqual([await byHand(f, "ana", 600, "CASE-70", wrong), await f.why("ben")], [{ entry: wrong, owed: 0 }, "share_ended"]);
    for (const by of [other, worker]) assert.deepEqual(await by.call("correct", w.id.admin, wrong, by === other ? "CASE-71" : "CASE-72"), { corrected: true, owed: 600, leaving: false });
    assert.deepEqual([await stands(f, "ana"), await f.why("ben"), await byHand(f, "ana", 600, "CASE-70", wrong)], [{ open: false, owed: 600 }, "share_unsettled", { error: "other_entry" }], "an old request that arrives late does not bring it back");
    // The right amount under the same case, and then the rest from the processor.
    const right = randomUUID(); assert.deepEqual([await byHand(f, "ana", 100, "CASE-70", right), await f.why("ben")], [{ entry: right, owed: 500 }, "share_unsettled"]);
    assert.deepEqual((await mine()).map((x: any) => [x.entry, x.amount, x.case, x.corrected_case, !!x.corrected_at, x.payer, x.currency]), [[right, 100, "CASE-70", null, false, w.id.ana, "USD"], [wrong, 600, "CASE-70", "CASE-71", true, w.id.ana, "USD"]], "both can be read, the first correction counts");
    assert.deepEqual([await f.back("ana", 500), await stands(f, "ana"), await f.why("ben")], ["partially_refunded", { open: false, owed: 500 }, "share_ended"].map((x, i) => i === 1 ? null : x), "a hundred by hand and five hundred by the processor are all of it");
    assert.deepEqual((await other.call("returns", right)).returns[0]?.entry, wrong, "the next page goes on after the last one");
  });
  it("K55 the processor returns money that an operator had returned by hand: it is booked, and operators see that it went back twice", async () => {
    const { f, id } = await lostAndClosed("CASE-73", "after"), entry = randomUUID();
    assert.deepEqual([await byHand(f, "ana", 600, "CASE-73", entry), await stands(f, "ana")], [{ entry, owed: 0 }, null]);
    await w.deliver(other, { duplicates: 1 });
    const twice = await f.listed("ana");
    assert.deepEqual([(await w.standing(id))!.refunded, await refundsBooked(id), twice?.returned_twice, twice?.case_open, twice?.returned_outside, twice?.return_owed], [600, 1, true, true, 600, 0]);
    // It was not sent by hand after all, or an operator settled it.
    assert.deepEqual([await other.call("correct", w.id.admin, entry, "CASE-74"), await stands(f, "ana")], [{ corrected: true, owed: 0, leaving: false }, null]);
    assert.equal((await byHand(f, "ana", 600, "CASE-75")).error, "too_much", "all of it came back already");
    const g = await lostAndClosed("CASE-76", "after"); await byHand(g.f, "ana", 600, "CASE-76"); await w.deliver(other);
    assert.deepEqual([await other.call("closeCase", w.id.admin, g.id, "CASE-77"), await stands(g.f, "ana")], [{ closed: true }, null]);
    // Two refunds were granted, one came by hand and one through the processor: that is not twice.
    const h = await fareOf({ shares: { ben: 1200 } }); await h.hold("ben"); assert.deepEqual(await h.act("ben", "capture"), { state: "captured" });
    await refusedRefund(h, "ben", 500); await byHand(h, "ben", 500, "CASE-78");
    assert.deepEqual([await h.back("ben", 700), await stands(h, "ben")], ["partially_refunded", null]);
    // The same when the entry was made while neither had gone through.
    const k = await lostAndClosed("CASE-92", "after", 300); await refusedRefund(k.f, "ana", 300);
    assert.deepEqual([(await w.standing(k.id))!.refunded, await refundsBooked(k.id), (await byHand(k.f, "ana", 300, "CASE-92")).owed], [300, 0, 0], "the first one shows at the processor and is not booked yet");
    await w.deliver(other); assert.deepEqual([(await w.standing(k.id))!.refunded, await refundsBooked(k.id), await stands(k.f, "ana")], [300, 1, null]);
    // Nor when the entry for it was wrong, and other money was sent by hand later.
    const m = await lostAndClosed("CASE-93", "after", 300), wrong = await byHand(m.f, "ana", 100, "CASE-93");
    await other.call("correct", w.id.admin, wrong.entry, "CASE-94"); await w.deliver(other);
    assert.deepEqual([(await byHand(m.f, "ana", 100, "CASE-95")).owed, (await w.standing(m.id))!.refunded, await stands(m.f, "ana")], [0, 300, null]);
  });
  it("K56 a payment that was returned by hand in full stands in nobody's way: not a new fare for the activity, not the operators' list", async () => {
    const first = await fareOf({ shares: { ana: 1200 } }); await first.hold("ana"); assert.deepEqual(await first.act("ana", "capture"), { state: "captured" });
    const next = await fareOf({ shares: { ben: 1200 }, trip: first.trip, day: first.day }); await next.hold("ben");
    assert.deepEqual([await next.why("ben"), (await first.listed("ana")).blocks_new_fare], ["earlier_taken", true]);
    await byHand(first, "ana", 1199, "CASE-79"); assert.deepEqual([await next.act("ben", "capture"), next.took("ben")], [null, 0], "a part is not all of it");
    const last = await byHand(first, "ana", 1, "CASE-80");
    assert.deepEqual([last.owed, await first.listed("ana"), await next.why("ben"), await next.act("ben", "capture")], [0, null, "may pay", { state: "captured" }]);
    // Corrected after the new fare was charged: that charge stands, and the first payment is a case again.
    await other.call("correct", w.id.admin, last.entry, "CASE-81");
    assert.deepEqual([next.took("ben"), (await next.row("ben")).state], [1, "captured"]);
  });

  // ── what the review of 22 December found ───────────────────────────────────
  /** Ana's half was taken, Ben's was cancelled, and an operator closed the case for that. No refund was asked for. */
  const paidAndClosed = async (ref: string) => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } }), id = f.ids.ana!;
    await f.hold("ana", "ben");
    assert.deepEqual([await f.act("ana", "capture"), await f.act("ben", "withdraw"), await other.call("operator", w.id.admin, f.ids.ben, ref)], [{ state: "captured" }, { error: "withdrawal_paused" }, { state: "canceled" }]);
    assert.deepEqual([(await f.listed("ana")).others_unpaid, await other.call("closeCase", w.id.admin, id, ref), await f.listed("ana")], [true, { closed: true }, null]);
    return { f, id };
  };
  const heldNow = async (f: Fare, who: Two) => { const row = await f.listed(who); return row && [row.credit_held, row.credit_short, row.case_open, row.return_owed]; };
  it("K57 a credit that comes after the case was closed is not refunded before the operator said what went back by hand", async () => {
    // 600 went back by hand after the case was closed. Before anybody recorded it, the carrier issues a credit.
    const { f, id } = await paidAndClosed("CASE-100"), sent = await refundsSent(id);
    f.booking.credit("late-100", "ana", 600);
    assert.deepEqual([(await f.row("ana")).refund_offer, await asksFor(f, "ana"), await asksFor(f, "ana", worker), await heldNow(f, "ana")], [null, null, null, [true, false, true, 600]], "no race is needed for this to pay twice");
    assert.deepEqual([await other.call("closeCase", w.id.admin, id, "CASE-101"), await heldNow(f, "ana"), await asksFor(f, "ana")], [{ closed: true }, [true, false, false, 600], null], "closing again answers nothing");
    assert.deepEqual([(await byHand(f, "ana", 600, "CASE-100")).owed, await f.listed("ana"), (await f.row("ana")).refund_offer, await asksFor(f, "ana")], [0, null, null, null]);
    await triesAgain(id); await other.call("tick"); await w.deliver(other);
    assert.deepEqual([await refundsSent(id), (await w.standing(id))!.refunded], [sent, 0]);
    // The same, and the money was not sent: the payer can take the credit, once.
    const g = await paidAndClosed("CASE-102"); g.f.booking.credit("late-102", "ana", 600);
    assert.deepEqual([(await g.f.row("ana")).refund_offer, await heldNow(g.f, "ana")], [null, [true, false, true, 600]]);
    const no = randomUUID(); for (const by of [other, worker]) assert.deepEqual(await byHand(g.f, "ana", 0, "CASE-102", no, by), { entry: no, owed: 600 });
    const offered = await g.f.listed("ana"); assert.deepEqual([offered.credit_held, offered.case_open, offered.payer_can_take, offered.by_hand, offered.return_owed], [false, false, 600, 0, 600], "still to go back, and nobody has to send it by hand");
    assert.deepEqual([(await g.f.row("ana")).refund_offer?.amount_minor, await byHand(g.f, "ana", 0, "CASE-102")], [600, { error: "conflict" }], "it is asked once");
    assert.deepEqual((await Promise.all([asksFor(g.f, "ana"), asksFor(g.f, "ana", worker)])).filter((x) => x === null), []); await w.deliver(other);
    assert.deepEqual([(await w.standing(g.id))!.refunded, await refundsBooked(g.id), await g.f.listed("ana")], [600, 1, null]);
  });
  it("K57b an answer holds for the credits that were there, until the case is closed again, and counts what went back", async () => {
    // A part went back by hand. The rest has to as well, because the carrier's credit is one sum.
    const { f } = await paidAndClosed("CASE-103"); f.booking.credit("late-103", "ana", 600); await f.row("ana");
    assert.deepEqual([(await byHand(f, "ana", 200, "CASE-103")).owed, await heldNow(f, "ana"), await asksFor(f, "ana"), await byHand(f, "ana", 0, "CASE-103")], [400, [false, true, true, 400], null, { error: "conflict" }]);
    assert.deepEqual([(await byHand(f, "ana", 400, "CASE-104")).owed, await f.listed("ana"), await asksFor(f, "ana")], [0, null, null]);
    // The credit is for exactly what went back by hand: it is that money.
    const g = await paidAndClosed("CASE-105"); g.f.booking.credit("late-105", "ana", 300); await g.f.row("ana");
    assert.deepEqual([(await byHand(g.f, "ana", 300, "CASE-105")).owed, await g.f.listed("ana"), (await g.f.row("ana")).refund_offer, await asksFor(g.f, "ana")], [0, null, null, null]);
    // An answer from before says nothing about the next credit, and none from before the case was closed again.
    g.f.booking.credit("next-105", "ana", 100);
    assert.deepEqual([(await g.f.row("ana")).refund_offer, await heldNow(g.f, "ana")], [null, [true, false, true, 100]]);
    await byHand(g.f, "ana", 0, "CASE-106"); assert.equal((await g.f.row("ana")).refund_offer?.amount_minor, 100);
    await w.all("UPDATE public.trail_fare_instructions SET case_closed_at=clock_timestamp() WHERE id=$1", [g.id]);
    assert.deepEqual([await asksFor(g.f, "ana"), await heldNow(g.f, "ana")], [null, [true, false, true, 100]]);
    // The answer was wrong.
    const yes = await byHand(g.f, "ana", 0, "CASE-107"); assert.equal((await g.f.row("ana")).refund_offer?.amount_minor, 100);
    await other.call("correct", w.id.admin, yes.entry, "CASE-108"); assert.deepEqual([await asksFor(g.f, "ana"), (await heldNow(g.f, "ana"))![0]], [null, true]);
    // Nothing had gone back, and then an operator sends it by hand under the same case, before the payer asked.
    const l = await paidAndClosed("CASE-119"); l.f.booking.credit("late-119", "ana", 600); await l.f.row("ana");
    await byHand(l.f, "ana", 0, "CASE-119"); assert.equal((await l.f.row("ana")).refund_offer?.amount_minor, 600);
    assert.deepEqual([(await byHand(l.f, "ana", 600, "CASE-119")).owed, (await l.f.row("ana")).refund_offer, await asksFor(l.f, "ana"), await l.f.listed("ana")], [0, null, null, null]);
    // A refund without an answer, one that went back by hand and a further credit are more than the charge together.
    const o = await fareOf({ shares: { ben: 1200 } }), both = o.ids.ben!; await o.hold("ben"); assert.deepEqual(await o.act("ben", "capture"), { state: "captured" });
    await refusedRefund(o, "ben", 200); await byHand(o, "ben", 200, "CASE-122"); o.booking.credit("large-122", "ben", 600); await o.row("ben"); await byHand(o, "ben", 0, "CASE-123");
    w.loseReply("refundPayment", "before"); await assert.rejects(asksFor(o, "ben", await w.worker()), WorkerGone);
    for (const [minor, offered] of [[401, null], [400, 400]] as const) {
      o.booking.credit(`rest-${minor}`, "ben", minor); await o.row("ben"); await byHand(o, "ben", 0, `CASE-${minor}`);
      assert.deepEqual([minor, (await o.row("ben")).refund_offer?.amount_minor ?? null], [minor, offered], "1200 was charged");
    }
    // The refund was refused, and then the bank gave everything back in a dispute.
    const q = await fareOf({ shares: { ben: 1200 } }), lost = q.ids.ben!; await q.hold("ben"); assert.deepEqual(await q.act("ben", "capture"), { state: "captured" });
    await refusedRefund(q, "ben", 1200); assert.equal((await stands(q, "ben"))?.owed, 1200);
    assert.equal((await w.one<any>("SELECT public.trail_record_fare_dispute('fake',$1)", [{ disputeRef: `dispute-124-${made}`, intentRef: (await intentOf(lost)).intentRef, recipientRef: null, state: "lost", amount: { amountMinor: 1200, currency: "USD" }, updatedAt: new Date(Date.UTC(2026, 11, 19, 1, 1)).toISOString(), postsLoss: true }])).state, "lost");
    assert.equal(await stands(q, "ben"), null, "nothing has to go back any more");
    // A held credit that was refunded after the answer is not held any more, also when an operator sends something on top.
    const d = await paidAndClosed("CASE-120"); d.f.booking.credit("late-120", "ana", 300); await d.f.row("ana");
    await byHand(d.f, "ana", 0, "CASE-120"); assert.ok(await asksFor(d.f, "ana")); await w.deliver(other);
    assert.deepEqual([(await w.standing(d.id))!.refunded, (await byHand(d.f, "ana", 100, "CASE-121")).owed, await d.f.listed("ana")], [300, 0, null]);
    // The carrier states one credit in place of another. Both are on record, and no more is owed than what is left of the charge.
    const r = await paidAndClosed("CASE-117"); for (const [ref, minor] of [["first-117", 600], ["instead-117", 500]] as const) { r.f.booking.credit(ref, "ana", minor); await r.f.row("ana"); }
    assert.deepEqual([await heldNow(r.f, "ana"), (await byHand(r.f, "ana", 601, "CASE-117")).error, (await byHand(r.f, "ana", 500, "CASE-117")).owed], [[true, false, true, 600], "too_much", 100]);
    // Without any closed case: the refund was refused, went back by hand, and the carrier issues it anew.
    const h = await fareOf({ shares: { ben: 1200 } }); await h.hold("ben"); assert.deepEqual(await h.act("ben", "capture"), { state: "captured" });
    await refusedRefund(h, "ben", 500); await byHand(h, "ben", 500, "CASE-109"); h.booking.credit("anew-109", "ben", 500);
    assert.deepEqual([(await h.row("ben")).refund_offer, await asksFor(h, "ben"), await heldNow(h, "ben")], [null, null, [true, false, true, 500]]);
  });
  it("K58 no case is closed while a refund is being sent, by the sweep or by its payer, and one that arrives after all is a case again", async () => {
    for (const who of ["the sweep", "the payer"] as const) {
      const f = await fareOf({ shares: { ben: 1200 } }), id = f.ids.ben!; await f.hold("ben"); assert.deepEqual(await f.act("ben", "capture"), { state: "captured" });
      w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(f, "ben", 1200, await w.worker()), WorkerGone); await triesAgain(id);
      // A long run makes unrelated refunds due again. Hold only this payment's command.
      const key = await w.one<string>("SELECT command_key FROM public.trail_fare_credit_requests WHERE instruction=$1", [id]);
      assert.ok(key);
      const held = w.stall("refundPayment", key);
      const late = who === "the sweep" ? worker.call("tick") : asksFor(f, "ben", worker);
      try {
        await held.arrived;
        const now = await f.listed("ben");
        assert.deepEqual([who, now.refund_waiting, now.refund_unanswered, await other.call("closeCase", w.id.admin, id, "CASE-110"), await refusal(id)], [who, true, true, { error: "refund_waiting" }, null]);
        await stopped(id);
        assert.deepEqual([(await f.listed("ben")).refund_waiting, await other.call("closeCase", w.id.admin, id, "CASE-110"), (await byHand(f, "ben", 1200, "CASE-110")).owed, await f.listed("ben")], [false, { closed: true }, 0, null]);
      } finally {
        held.cancel();
        held.release();
        await late;
      }
      const after = await f.listed("ben");
      assert.deepEqual([who, after?.refund_after_close, after?.refund_accepted, after?.case_open, await refusal(id)], [who, true, false, true, "closed:CASE-110"], "it is on its way although the money went back by hand");
      await w.deliver(other); assert.deepEqual([(await w.standing(id))!.refunded, (await f.listed("ben"))?.returned_twice], [1200, true]);
    }
  });
  it("K58b closing waits for a sweep that is just taking the refund, and is refused then", async () => {
    const f = await fareOf({ shares: { ben: 1200 } }), id = f.ids.ben!; await f.hold("ben"); assert.deepEqual(await f.act("ben", "capture"), { state: "captured" });
    w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(f, "ben", 1200, await w.worker()), WorkerGone); await triesAgain(id);
    const { seen } = await f.listed("ben"), sweep = await w.session(); let closing: Promise<any>;
    try {
      await sweep.query("BEGIN");
      assert.equal((await sweep.query("SELECT public.trail_fare_due_credits(100) AS d")).rows.filter((r: any) => r.d.instruction === id).length, 1);
      closing = other.call("closeCase", w.id.admin, id, "CASE-118", seen);
      while (!(await w.one<number>("SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'"))) await new Promise((done) => setTimeout(done, 20));
      await sweep.query("COMMIT");
    } finally { await sweep.end(); }
    assert.deepEqual([await closing, await refusal(id)], [{ error: "refund_waiting" }, null], "the sweep is sending it now");
  });
  it("K58c the processor refuses a refund for good after its case was closed: that is on record, and the operator hears it", async () => {
    const { f, id } = await lostAndClosed("CASE-111"), command = await w.one("SELECT command_key FROM public.trail_fare_credit_requests WHERE instruction=$1", [id]);
    assert.deepEqual([await w.one("SELECT public.trail_fare_credit_refused($1,$2,'illegal_state')", [id, command]), await refusal(id)], [true, "answer:illegal_state"]);
    const row = await f.listed("ana"); assert.deepEqual([row.refund_refused, row.case_open, row.return_owed, await f.why("ben")], [true, true, 600, "share_unsettled"]);
  });
  it("K59 a second operator hears under which case somebody closed it, and nobody closes what they have not seen", async () => {
    const { id } = await paidAndClosed("CASE-112");
    assert.deepEqual([await other.call("closeCase", w.id.admin, id, "CASE-112"), await other.call("closeCase", w.id.admin, id, "CASE-113")], [{ closed: true }, { error: "already_closed", case: "CASE-112" }], "both would send the money");
    assert.equal(await w.one("SELECT case_closed_ref FROM public.trail_fare_instructions WHERE id=$1", [id]), "CASE-112");
    for (let round = 0; round < 4; round++) {
      const g = await fareOf({ shares: { ben: 1200 } }), mine = g.ids.ben!; await g.hold("ben"); assert.deepEqual(await g.act("ben", "capture"), { state: "captured" });
      await refusedRefund(g, "ben", 100); const { seen } = await g.listed("ben");
      const two = await Promise.all([worker.call("closeCase", w.id.admin, mine, "CASE-114", seen), other.call("closeCase", w.id.admin, mine, "CASE-115", seen)]);
      const won = await w.one("SELECT case_closed_ref FROM public.trail_fare_instructions WHERE id=$1", [mine]);
      assert.deepEqual(two.filter((x) => x.closed).length, 1); assert.deepEqual(two.find((x) => !x.closed), { error: "already_closed", case: won });
    }
    // Read before another refund was refused.
    const h = await fareOf({ shares: { ben: 1200 } }); await h.hold("ben"); assert.deepEqual(await h.act("ben", "capture"), { state: "captured" });
    await refusedRefund(h, "ben", 100); const { seen } = await h.listed("ben"); await refusedRefund(h, "ben", 200);
    assert.deepEqual([await other.call("closeCase", w.id.admin, h.ids.ben, "CASE-116", seen), (await h.listed("ben")).case_open], [{ error: "changed" }, true]);
    assert.deepEqual([await other.call("closeCase", w.id.admin, h.ids.ben, "CASE-116"), await stands(h, "ben")], [{ closed: true }, { open: false, owed: 300 }]);
  });

  // ── what the review of f18c32ceb found (22 December) ───────────────────────
  const paidBy = async (who: Two, on: Partial<Parameters<typeof fareOf>[0]> = {}) => {
    const f = await fareOf({ shares: { [who]: 1200 }, ...on }); await f.hold(who); assert.deepEqual(await f.act(who, "capture"), { state: "captured" }); return { f, id: f.ids[who]! };
  };
  const found = async (word: string) => (await other.call("find", word)).payments as any[];
  /** What the payer's bank says about the charge. */
  const bankSays = async (id: string, ref: string, state: string, minor = 1200, minute = 0) => assert.ok((await w.one<any>("SELECT public.trail_record_fare_dispute('fake',$1)", [{ disputeRef: `${ref}-${made}`, intentRef: (await intentOf(id)).intentRef, recipientRef: null,
    state, amount: { amountMinor: minor, currency: "USD" }, updatedAt: new Date(Date.UTC(2026, 11, 19, 2, minute)).toISOString(), postsLoss: true }]))?.state, `${ref} ${state}`);
  /** An operator says that `credit` is no further money, because `as` stands for it, or, without that, what is on record as sent by hand. */
  const sameMoney = (payment: string, credit: string, as: string | null, ref: string, entry: string = randomUUID()) => other.call("replaced", w.id.admin, payment, { entry, case: ref, credit, same_as: as });
  const already = (f: Fare, who: Two, minor: number, ref: string, entry: string = randomUUID()) => other.call("byHand", w.id.admin, f.ids[who], { entry, case: ref, amount_minor: minor, already_sent: true });
  it("K60 a payment that left the list is found by its number or its case, and what was sent by hand is recorded there", async () => {
    // Nobody asked for a refund. Closing takes the payment off the list, and the money is sent after that.
    const { f, id } = await paidAndClosed("CASE-130"); await other.call("closeCase", w.id.admin, id, "CASE-130");
    for (const word of [id, id.toUpperCase(), ` ${id} `, "CASE-130"]) assert.deepEqual((await found(word)).filter((x) => x.instruction !== f.ids.ben).map((x) => [x.instruction, x.taken, x.case_open, x.case_closed_ref, x.left]), [[id, true, false, "CASE-130", 600]], word);
    for (const word of ["CASE-13", "case-130", randomUUID(), "", "%"]) assert.deepEqual(await found(word), [], word);
    assert.deepEqual([(await byHand(f, "ana", 600, "CASE-131")).owed, (await found("CASE-131")).map((x) => [x.instruction, x.left, x.returned_outside])], [0, [[id, 0, 600]]], "also by the case of an entry");
    f.booking.credit("late-130", "ana", 600); assert.deepEqual([(await f.row("ana")).refund_offer, await asksFor(f, "ana")], [null, null], "and it is not refunded as well");
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 100); await closes(g.id, "CASE-135"); await refusedRefund(g.f, "ben", 100).catch(() => null); g.f.booking.credit("next-135", "ben", 200); await g.f.row("ben"); await closes(g.id, "CASE-136");
    assert.deepEqual([await w.one("SELECT case_closed_ref FROM public.trail_fare_instructions WHERE id=$1", [g.id]), (await found("CASE-135")).map((x) => x.instruction)], ["CASE-136", [g.id]], "by the case that ended a refund, when another one closed it later");
    assert.equal((await found(f.ids.ben!)).length, 1, "a payment that was not taken as well"); assert.deepEqual((await other.call("open")).payments.filter((x: any) => x.instruction === id), []);
    const [sent] = await entries(id); await other.call("correct", w.id.admin, sent!.id, "CASE-134"); assert.deepEqual((await found("CASE-134")).map((x) => x.instruction), [id], "by the case of a correction");
  });
  it("K60b money that was really sent is recorded although the processor returned it first, and shows as returned twice", async () => {
    const { f, id } = await paidBy("ben"); assert.equal(await f.back("ben", 1200), "refunded");
    assert.deepEqual([await f.listed("ben"), await byHand(f, "ben", 1200, "CASE-132"), await already(f, "ben", 1201, "CASE-132"), await entries(id)], [null, { error: "too_much" }, { error: "too_much" }, []]);
    assert.ok((await already(f, "ben", 1200, "CASE-132")).entry);
    assert.deepEqual([(await f.listed("ben")).returned_twice, (await f.listed("ben")).case_open, (await f.listed("ben")).return_owed], [true, true, 0]);
    assert.deepEqual([await other.call("closeCase", w.id.admin, id, "CASE-133"), await f.listed("ben")], [{ closed: true }, null]);
    // Once more by hand, by a second operator: a case again.
    await already(f, "ben", 100, "CASE-134"); assert.equal((await f.listed("ben")).returned_twice, true);
  });
  it("K61 while the payer's bank has not decided a dispute no case is closed, and only money that is gone already is recorded", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 1200);
    assert.deepEqual([(await f.listed("ben")).dispute_open, (await f.listed("ben")).bank_returned], [false, 0]);
    for (const [minute, state] of ["needs_response", "under_review"].entries()) {
      await bankSays(id, "dispute-140", state, 1200, minute);
      assert.deepEqual([state, (await f.listed("ben")).dispute_open, await other.call("closeCase", w.id.admin, id, "CASE-140"), await byHand(f, "ben", 1200, "CASE-140"), await entries(id)], [state, true, { error: "dispute_open" }, { error: "dispute_open" }, []], "the bank and the operator would both return it");
    }
    assert.ok((await already(f, "ben", 1200, "CASE-140")).entry); assert.equal(await f.listed("ben"), null);
    await bankSays(id, "dispute-140", "lost", 1200, 5);
    const row = await f.listed("ben"); assert.deepEqual([row?.returned_twice, row?.bank_after_return, row?.dispute_open, row?.bank_returned], [true, true, false, 1200]);
    assert.deepEqual([await other.call("closeCase", w.id.admin, id, "CASE-141"), await f.listed("ben")], [{ closed: true }, null]);
    // A part by hand and a part by the bank may be the same money. One that was lost before the entry was known then.
    const g = await paidBy("ben"); await already(g.f, "ben", 300, "CASE-142"); await bankSays(g.id, "dispute-142", "lost", 300);
    assert.deepEqual([(await g.f.listed("ben"))?.bank_after_return, (await g.f.listed("ben"))?.returned_twice], [true, false]);
    const h = await paidBy("ben"); await bankSays(h.id, "dispute-143", "lost", 300); await byHand(h.f, "ben", 300, "CASE-143"); assert.equal(await h.f.listed("ben"), null);
    // Won: nothing went back.
    const k = await paidBy("ben"); await refusedRefund(k.f, "ben", 1200); await bankSays(k.id, "dispute-144", "needs_response"); await bankSays(k.id, "dispute-144", "won", 1200, 3);
    assert.deepEqual([(await k.f.listed("ben")).dispute_open, (await byHand(k.f, "ben", 1200, "CASE-144")).owed], [false, 0]);
  });
  it("K62 an operator says that a refused refund was replaced by a later one: it is owed no longer, and it is no returned money", async () => {
    const { f, id } = await paidBy("ben"), credits = () => w.all<any>("SELECT credit,amount_minor::int AS minor FROM public.trail_fare_credit_requests WHERE instruction=$1 ORDER BY asked_at", [id]);
    const instead = (refused: string, by: string, ref: string, entry: string = randomUUID(), payment = id) => sameMoney(payment, refused, by, ref, entry);
    await refusedRefund(f, "ben", 500); assert.equal(await f.back("ben", 500), "partially_refunded"); const [a, b] = (await credits()).map((x) => x.credit);
    const row = await f.listed("ben"); assert.deepEqual([row.return_owed, row.refund_refused, row.refunds], [500, true, [{ credit: a, amount: 500, state: "refused" }, { credit: b, amount: 500, state: "done" }]]);
    for (const [one, two] of [[a, a], [a, "nothing"], ["nothing", b]]) assert.deepEqual(await instead(one!, two!, "CASE-150"), { error: "conflict" }, `${one} ${two}`);
    assert.deepEqual([await instead(a, b, "no"), await instead(a, b, "CASE-150", randomUUID(), randomUUID())], [{ error: "invalid" }, { error: "not_found" }]);
    const entry = randomUUID(); for (const same of [entry, entry, randomUUID()]) assert.deepEqual(await instead(a, b, "CASE-150", same), { entry, owed: 0 });
    assert.deepEqual([await stands(f, "ben"), (await found(id))[0].refunds[0].state, (await found(id))[0].returned_outside, (await found(id))[0].left], [null, "replaced", 0, 700], "nothing was sent by hand");
    assert.deepEqual((await other.call("returns", null)).returns.filter((x: any) => x.instruction === id).map((x: any) => [x.entry, x.amount, x.answer, x.credit, x.same_as]), [[entry, 0, "same", a, b]]);
    // One later refund stands for one refused one, and a smaller one does not.
    await refusedRefund(f, "ben", 500); const c = (await credits())[2]!.credit; assert.deepEqual([await instead(c, b, "CASE-151"), await stands(f, "ben")], [{ error: "conflict" }, { open: true, owed: 500 }]);
    assert.equal(await f.back("ben", 200), "partially_refunded"); const d = (await credits())[3]!.credit; assert.deepEqual(await instead(c, d, "CASE-151"), { error: "conflict" });
    // It was wrong.
    assert.deepEqual(await other.call("correct", w.id.admin, entry, "CASE-152"), { corrected: true, owed: 500, leaving: false }); assert.deepEqual((await f.listed("ben")).refunds.map((x: any) => x.state), ["refused", "done", "refused", "done"]);
    // It answers no held credit, and the replaced refund that goes through after all is money that went back twice.
    const g = await lostAndClosed("CASE-153", "after", 300); g.f.booking.credit("anew-153", "ana", 300); await g.f.row("ana"); await byHand(g.f, "ana", 0, "CASE-153"); assert.ok(await asksFor(g.f, "ana"));
    const [e, h] = (await w.all<any>("SELECT credit FROM public.trail_fare_credit_requests WHERE instruction=$1 ORDER BY asked_at", [g.id])).map((x) => x.credit);
    assert.ok((await instead(e, h, "CASE-153", randomUUID(), g.id)).entry); g.f.booking.credit("third-153", "ana", 100); await g.f.row("ana"); assert.deepEqual((await found(g.id))[0].refunds.map((x: any) => x.state), ["replaced", "accepted", "held"]);
    await w.deliver(other); assert.deepEqual([(await w.standing(g.id))!.refunded, (await g.f.listed("ana")).returned_twice], [600, true]);
  });
  it("K63 what the payer's bank returned is not owed any more", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 1200); await bankSays(id, "dispute-160", "lost", 300);
    assert.deepEqual([await stands(f, "ben"), (await f.listed("ben")).left, (await f.listed("ben")).bank_returned], [{ open: true, owed: 900 }, 900, 300]);
    assert.deepEqual([await byHand(f, "ben", 901, "CASE-160"), (await byHand(f, "ben", 900, "CASE-160")).owed, await stands(f, "ben")], [{ error: "too_much" }, 0, null]);
  });
  it("K64 money that went back by hand is not spent any more: the same payer can pay a new fare", async () => {
    const { f } = await paidBy("ana", { limit: 2000 }), next = await fareOf({ shares: { ana: 1200 }, trip: f.trip, day: f.day, limit: 2000 });
    const offered = async () => (await next.row("ana")).can_place_hold;
    assert.deepEqual([await next.act("ana", "place_hold"), next.took("ana")], [null, 0], "two thousand do not pay for both");
    const part = await byHand(f, "ana", 300, "CASE-170"); assert.equal(await next.act("ana", "place_hold"), null, "a part is not enough");
    const rest = await byHand(f, "ana", 900, "CASE-171"); assert.ok(part.entry && rest.entry);
    assert.deepEqual([await offered(), await next.act("ana", "place_hold"), await next.act("ana", "capture"), next.took("ana")], [true, { state: "held" }, { state: "captured" }, 1]);
    // The entry was wrong: both are spent again.
    await other.call("correct", w.id.admin, rest.entry, "CASE-172"); const third = await fareOf({ shares: { ana: 100 }, trip: f.trip, day: f.day, limit: 2000 }); assert.equal(await third.act("ana", "place_hold"), null);
  });
  it("K64b a fare whose money went back by hand, also a part of it, lets no trip depart and pays for nothing else", async () => {
    const both = await (await w.day("Whole", { currency: "USD", hour: 6, budget: 5000, crew: ["ana", "ben"], trip: await w.newTrip() })).offer({ shares: { ana: 1000 }, ride: { who: "ben", shares: { ben: 300 } }, booked: true });
    await both.share(); await both.agree(); both.confirm("whole-64"); both.confirmFree("free-64"); const ride = both.confirmRide("ride-64"), paid = await w.buy(other, both, "ana"); await w.buy(other, both, "ben", ride);
    const departure = () => other.call("departure", both.scope("ana"), both.version); assert.deepEqual(await departure(), { departure_ready: true, commitment: "confirmed", funding: "confirmed" });
    const said = await other.call("byHand", w.id.admin, paid, { entry: randomUUID(), case: "CASE-173", amount_minor: 1 }); assert.ok(said.entry, JSON.stringify(said));
    assert.deepEqual(await departure(), { departure_ready: false, commitment: "confirmed", funding: "unverified" });
    await other.call("correct", w.id.admin, said.entry, "CASE-173"); assert.equal((await departure()).departure_ready, true, "the entry was wrong");
    // An alternative that Ben paid for counts towards another plan, as long as nothing of it went back.
    const trip = await w.newTrip(), old = await (await w.day("Tower", { currency: "USD", hour: 16, budget: 5000, crew: ["ana", "ben"], trip })).offer({ shares: { ben: 1200 } }); await old.share({ ben: 1200 }); await old.agree(); old.confirm("tower-64");
    const bought = await w.buy(other, old, "ben"), plan = await (await w.day("Museum", { currency: "USD", hour: 11, budget: 5000, crew: ["ana", "ben"], trip })).offer({ shares: { ben: 1200 } }); await plan.share({ ben: 2400 }); await plan.agree();
    const terms = await plan.terms("ben"), scope = { actor: w.id.ben, trip, request: plan.request, version: terms.version, quote: terms.quote, generation: terms.generation, surface: "trip_planning" };
    const snapshot = async () => { const x = await other.call("snapshot", scope, [old.visit("tower", "tower-64", "ben", 1200)]); return [x.credits.map((c: any) => c.amount), x.withheld.map((c: any) => c.reason)]; };
    assert.deepEqual(await snapshot(), [[1200], []]); await other.call("byHand", w.id.admin, bought, { entry: randomUUID(), case: "CASE-174", amount_minor: 1 }); assert.deepEqual(await snapshot(), [[], ["refunded"]]);
  });
  /** The steps after which an operator thought that a payment nobody asked to refund was settled. */
  const WRONG = [["recorded", ["all"]], ["closed, then recorded", ["close", "all"]], ["a part recorded, then closed", ["part", "close"]]] as const;
  it("K65 a wrong entry is a case of its own until the money is accounted for, also when nobody ever asked for a refund", async () => {
    for (const [told, steps] of WRONG) for (const meanwhile of ["the other share cannot follow", "the newer fare is paid"] as const) {
      const shared = meanwhile === "the other share cannot follow", f = shared ? await fareOf({ shares: { ana: 600, ben: 600 } }) : (await paidBy("ana")).f, id = f.ids.ana!, all = shared ? 600 : 1200, why = `${told}, ${meanwhile}`;
      const next = shared ? null : await fareOf({ shares: { ben: 1200 }, trip: f.trip, day: f.day });
      if (shared) { await f.hold("ana", "ben"); assert.deepEqual([await f.act("ana", "capture"), await f.act("ben", "withdraw"), await other.call("operator", w.id.admin, f.ids.ben, "CASE-180")], [{ state: "captured" }, { error: "withdrawal_paused" }, { state: "canceled" }]); } else await next!.hold("ben");
      assert.equal((await f.listed("ana"))?.case_open, true, why); let entry = "";
      for (const step of steps) if (step === "close") assert.deepEqual(await other.call("closeCase", w.id.admin, id, "CASE-180"), { closed: true }); else entry = (await byHand(f, "ana", step === "all" ? all : 400, "CASE-181")).entry;
      assert.equal(await f.listed("ana"), null, why); if (next && steps.at(-1) === "all") assert.deepEqual(await next.act("ben", "capture"), { state: "captured" });
      assert.deepEqual(await other.call("correct", w.id.admin, entry, "CASE-182"), { corrected: true, owed: 0, leaving: false });
      const row = await f.listed("ana"); assert.deepEqual([row?.return_corrected, row?.case_open], [true, true], why);
      // Nothing was sent: the operator closes it for that entry. Or the right one covers it.
      if (told === "recorded") assert.deepEqual([await other.call("closeCase", w.id.admin, id, "CASE-183"), await f.listed("ana")], [{ closed: true }, null], why);
      const less = await byHand(f, "ana", 100, "CASE-184"); if (told !== "recorded") assert.equal((await f.listed("ana"))?.return_corrected, true, `${why}: a part of it`);
      assert.equal((await byHand(f, "ana", all - 100, "CASE-185")).owed, 0); assert.equal(await f.listed("ana"), null, why);
      await other.call("correct", w.id.admin, less.entry, "CASE-186"); assert.equal((await f.listed("ana"))?.return_corrected, true, `${why}: another entry was wrong`);
    }
  });
  it("K65b a refund at the processor that nobody asked for here, and that is taken back, is a case until the money is accounted for", async () => {
    const { f, id } = await paidBy("ana"), next = await fareOf({ shares: { ben: 1200 }, trip: f.trip, day: f.day }); await next.hold("ben");
    const reports = (refunded: number, minutes: number) => w.all("INSERT INTO public.trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) SELECT $1,now()+$3*interval '1 minute',$2,1200,max(state_rank),0,'succeeded' FROM public.trail_fare_observations WHERE instruction=$1", [id, refunded, minutes]);
    await reports(1200, -9); assert.deepEqual([await f.listed("ana"), await next.act("ben", "capture")], [null, { state: "captured" }]);
    await reports(0, -8); const row = await f.listed("ana"); assert.deepEqual([row?.refund_undone, row?.case_open, row?.left], [true, true, 1200], "both are paid now");
    await reports(700, -7); assert.equal((await f.listed("ana"))?.refund_undone, true, "a part came back"); await reports(1200, -6); assert.equal(await f.listed("ana"), null);
    await reports(0, -5); assert.deepEqual([await other.call("closeCase", w.id.admin, id, "CASE-190"), await f.listed("ana")], [{ closed: true }, null]);
    await reports(500, -4); await reports(0, -3); assert.equal(await f.listed("ana"), null, "the case was closed for more than that");
    const g = await paidBy("ana"), says = (refunded: number, minutes: number) => w.all("INSERT INTO public.trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) SELECT $1,now()+$3*interval '1 minute',$2,1200,max(state_rank),0,'succeeded' FROM public.trail_fare_observations WHERE instruction=$1", [g.id, refunded, minutes]);
    await says(500, -9); await says(0, -8); assert.equal((await g.f.listed("ana"))?.refund_undone, true); assert.equal((await byHand(g.f, "ana", 500, "CASE-191")).owed, 0); assert.equal(await g.f.listed("ana"), null, "it went back by hand");
  });
  it("K65c whoever corrects an entry hears that the payer's account is being deleted already", async () => {
    const { f } = await paidBy("ben"), entry = (await byHand(f, "ben", 100, "CASE-195")).entry, person = w.id.ben;
    await w.all("SET session_replication_role=replica"); try { await w.all("INSERT INTO public.user_deletion_requests(user_id,status,failure_code,execution_subject_id,execution_token,execution_started_at,execution_lease_expires_at) VALUES($1,'executing','auth_delete_dispatched',$1,gen_random_uuid(),now(),now()+interval '1 hour')", [person]);
      assert.equal((await other.call("correct", w.id.admin, entry, "CASE-196")).leaving, true); } finally { await w.all("DELETE FROM public.user_deletion_requests WHERE user_id=$1", [person]); await w.all("SET session_replication_role=origin"); }
  });

  // ── and what the review of dc2e2c468 found ─────────────────────────────────
  const nought = (f: Fare, who: Two, credit: string, ref: string) => other.call("byHand", w.id.admin, f.ids[who], { entry: randomUUID(), case: ref, amount_minor: 0, credit });
  const closes = (id: string, ref: string, byHandToo = 0, seen?: string) => other.call("closeCase", w.id.admin, id, ref, seen, byHandToo);
  /** The refunds and credits of a payment, by the name that the test gave them, and what still has to go back in which way. */
  const money = async (f: Fare, who: Two) => { const x = (await found(f.ids[who]!))[0]; return { owed: x.return_owed, by_hand: x.by_hand, payer: x.payer_can_take, way: x.with_processor, states: x.refunds.map((r: any) => r.state).join(" ") }; };
  const named = async (f: Fare, who: Two) => (await found(f.ids[who]!))[0].refunds.map((r: any) => r.credit) as string[];
  it("K66 an entry never releases a credit: the operator says for each one whether it is the same money", async () => {
    for (const answer of ["the same money", "new money"] as const) {
      // 500 was refused, the case was closed, and the operator sent it by hand. Before they record it, the carrier states a credit of the same amount.
      const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); assert.deepEqual(await closes(id, "CASE-200", 500), { closed: true });
      f.booking.credit(`again-${answer}`, "ben", 500); assert.equal((await f.row("ben")).refund_offer, null);
      assert.deepEqual(await money(f, "ben"), { owed: 1000, by_hand: 500, payer: 0, way: 0, states: "refused held" });
      assert.equal((await byHand(f, "ben", 500, "CASE-200")).owed, 500);
      assert.deepEqual([(await f.row("ben")).refund_offer, await asksFor(f, "ben"), await money(f, "ben"), (await f.listed("ben")).credit_held], [null, null, { owed: 500, by_hand: 0, payer: 0, way: 0, states: "refused held" }, true], "nobody has to send anything, and somebody has to answer");
      const [first, later] = await named(f, "ben"), sent = await refundsSent(id);
      if (answer === "the same money") {
        assert.deepEqual([(await sameMoney(id, later!, first!, "CASE-200")).owed, await f.listed("ben"), (await f.row("ben")).refund_offer, await asksFor(f, "ben"), await refundsSent(id)], [0, null, null, null, sent]);
      } else {
        assert.equal((await nought(f, "ben", later!, "CASE-200")).owed, 500);
        assert.deepEqual([(await f.row("ben")).refund_offer?.amount_minor, await money(f, "ben")], [500, { owed: 500, by_hand: 0, payer: 500, way: 0, states: "refused offered" }]);
        assert.ok(await asksFor(f, "ben")); await w.deliver(other); assert.deepEqual([(await w.standing(id))!.refunded, await f.listed("ben")], [500, null], "500 by hand and 500 by the processor, for two credits");
      }
    }
    // It was recorded before the carrier stated it again: there is a true answer for that as well.
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); assert.equal((await byHand(f, "ben", 500, "CASE-201")).owed, 0); f.booking.credit("later-201", "ben", 500); await f.row("ben");
    const [first, later] = await named(f, "ben"); assert.deepEqual([(await money(f, "ben")).states, (await sameMoney(id, later!, first!, "CASE-201")).owed, await f.listed("ben")], ["refused held", 0, null]);
  });
  it("K66b what the payer can take is still owed, and the payment stays on the list, until they took it", async () => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } }), id = f.ids.ana!; await f.hold("ana", "ben"); assert.deepEqual(await f.act("ana", "capture"), { state: "captured" });
    await refusedRefund(f, "ana", 600); assert.equal(await f.why("ben"), "may pay", "refused, so the first share stands"); await closes(id, "CASE-202", 600);
    assert.equal(await f.why("ben"), "share_unsettled", "whoever closed it may be sending all of it back");
    f.booking.credit("instead-202", "ana", 600); await f.row("ana"); const [, later] = await named(f, "ana"); await closes(id, "CASE-202", 0, (await found(id))[0].seen);
    assert.equal((await nought(f, "ana", later!, "CASE-202")).owed, 600); const row = await f.listed("ana");
    assert.deepEqual([row.return_owed, row.payer_can_take, row.by_hand, row.case_open, await w.one("SELECT public.trail_fare_return_owed($1)::int", [id])], [600, 600, 0, false, 600], "an account is not deleted over it");
    assert.ok(await asksFor(f, "ana")); await w.deliver(other); assert.equal(await f.listed("ana"), null);
  });
  it("K66c a credit that waits goes on waiting when the entry was wrong, also without any closed case, and a changed amount is a new question", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); const wrong = await byHand(f, "ben", 50, "CASE-203"); f.booking.credit("held-203", "ben", 500); await f.row("ben");
    await other.call("correct", w.id.admin, wrong.entry, "CASE-203"); assert.deepEqual([(await f.row("ben")).refund_offer, await asksFor(f, "ben"), (await money(f, "ben")).states], [null, null, "refused held"], "500 went back by hand, and nobody has recorded it yet");
    f.booking.credit("other-203", "ben", 100); assert.equal((await f.row("ben")).refund_offer, null, "nor one that comes only now");
    const [, , last] = await named(f, "ben"); await nought(f, "ben", last!, "CASE-203"); assert.equal((await f.row("ben")).refund_offer?.amount_minor, 100);
    await w.all("UPDATE public.trail_fare_instructions SET held_credits=jsonb_set(held_credits,ARRAY[$2,'amount_minor'],'90') WHERE id=$1", [id, last]); // as the carrier had stated it before
    assert.deepEqual([(await f.row("ben")).refund_offer, await asksFor(f, "ben"), (await money(f, "ben")).states], [null, null, "refused held held"]);
    await nought(f, "ben", last!, "CASE-204"); assert.equal((await f.row("ben")).refund_offer?.amount_minor, 100, "and it has an answer again");
  });
  it("K66d nothing is released while the processor has a refund whose case was closed, and it stays on the list until it ended", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 1);
    w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(f, "ben", 500, await w.worker()), WorkerGone); await triesAgain(id); await stopped(id);
    assert.deepEqual(await closes(id, "CASE-205", 500), { closed: true }); f.booking.credit("same-205", "ben", 500); await f.row("ben");
    // The processor took it up after all, and has not said yet how it ended.
    await w.all("UPDATE public.trail_fare_credit_requests SET operation='late-205' WHERE instruction=$1 AND no_effect_event LIKE 'closed:%'", [id]);
    const [, , held] = await named(f, "ben"), row = await f.listed("ben");
    assert.deepEqual([row.refund_after_close, row.with_processor, row.by_hand, await nought(f, "ben", held!, "CASE-205"), await byHand(f, "ben", 500, "CASE-205")], [true, 500, 500, { error: "refund_waiting" }, { error: "refund_waiting" }], "what is with the processor is not to be sent as well");
    await closes(id, "CASE-205", 0, row.seen); const closed = await f.listed("ben"); assert.deepEqual([closed?.case_open, closed?.with_processor, (await f.row("ben")).refund_offer], [false, 500, null], "closing it does not make it go away");
    // The money had left already.
    assert.ok((await already(f, "ben", 500, "CASE-205")).entry); assert.equal((await found(id))[0].returned_outside, 500);
  });
  it("K66e what a refund that was given up owes is not asked for while it is on its way, and what was accepted counts as owed until it ended", async () => {
    const { f, id } = await paidBy("ben"); w.loseReply("refundPayment", "after"); await assert.rejects(asksBack(f, "ben", 500, await w.worker()), WorkerGone); await triesAgain(id); await stopped(id); await closes(id, "CASE-206");
    assert.deepEqual(await money(f, "ben"), { owed: 500, by_hand: 500, payer: 0, way: 0, states: "ended" });
    await w.all("UPDATE public.trail_fare_credit_requests SET operation='late-206' WHERE instruction=$1", [id]);
    assert.deepEqual(await money(f, "ben"), { owed: 500, by_hand: 0, payer: 0, way: 500, states: "accepted_after_close" });
    assert.deepEqual([await closes(id, "CASE-206"), (await f.listed("ben"))?.case_open], [{ closed: true }, false], "listed, although it was closed for that");
  });
  it("K66f whoever closes a case says what they send: it is owed until it is on record, and nobody else sends it as well", async () => {
    // Nobody asked for a refund, so without that nothing would say that money has to go back.
    const f = await fareOf({ shares: { ana: 600, ben: 600 } }), id = f.ids.ana!; await f.hold("ana", "ben");
    assert.deepEqual([await f.act("ana", "capture"), await f.act("ben", "withdraw"), await other.call("operator", w.id.admin, f.ids.ben, "CASE-210")], [{ state: "captured" }, { error: "withdrawal_paused" }, { state: "canceled" }]);
    assert.deepEqual([await closes(id, "CASE-210", 601), await other.call("closeCase", w.id.admin, id, "CASE-210", undefined, 600)], [{ error: "too_much" }, { closed: true }]);
    const row = await f.listed("ana"); assert.deepEqual([row.case_open, row.return_owed, row.by_hand, row.case_by_hand, row.case_closed_ref], [false, 600, 600, 600, "CASE-210"]);
    assert.deepEqual([await other.call("closeCase", w.id.admin, id, "CASE-211"), await byHand(f, "ana", 600, "CASE-211"), await entries(id)], [{ error: "already_closed", case: "CASE-210" }, { error: "other_case", case: "CASE-210" }, []]);
    assert.deepEqual([(await byHand(f, "ana", 200, "CASE-210")).owed, (await f.listed("ana")).case_by_hand], [400, 400]);
    // They send no more after all. Only from the list as it is now.
    assert.deepEqual([await closes(id, "CASE-210", 0, row.seen), await closes(id, "CASE-210", 0, (await f.listed("ana")).seen), await f.listed("ana"), await closes(id, "CASE-210", 0, row.seen)], [{ error: "changed" }, { closed: true }, null, { closed: true }]);
    const wrong = (await entries(id))[0]!.id; assert.equal((await other.call("correct", w.id.admin, wrong, "CASE-212")).owed, 200, "the entry was wrong, so that part is owed again"); assert.equal((await f.listed("ana")).case_by_hand, 200);
  });
  it("K66g what one case promised to send is not wiped out by another one, and counts together with what the payer can take", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 300); assert.deepEqual(await closes(id, "CASE-219", 300), { closed: true });
    await refusedRefund(f, "ben", 100).catch(() => null); f.booking.credit("more-219", "ben", 200); await f.row("ben"); // a case again
    const again = await f.listed("ben"); assert.deepEqual([again.case_open, again.case_by_hand], [true, 300]);
    assert.deepEqual([await closes(id, "CASE-220", 0), await closes(id, "CASE-219", 300)], [{ error: "other_case", case: "CASE-219" }, { closed: true }], "that one may have sent it");
    const held = (await found(id))[0].refunds.filter((r: any) => r.state === "held").map((r: any) => r.credit); for (const credit of held) await nought(f, "ben", credit, "CASE-219");
    const row = (await found(id))[0]; assert.deepEqual([row.by_hand, row.payer_can_take, row.return_owed], [400, 200, 600]);
    // Nobody had asked for a refund, so only the promise says that some of it goes back.
    const g = await fareOf({ shares: { ana: 600, ben: 600 } }), kept = g.ids.ana!; await g.hold("ana", "ben");
    assert.deepEqual([await g.act("ana", "capture"), await g.act("ben", "withdraw"), await other.call("operator", w.id.admin, g.ids.ben, "CASE-228"), await closes(kept, "CASE-228", 300)], [{ state: "captured" }, { error: "withdrawal_paused" }, { state: "canceled" }, { closed: true }]);
    g.booking.credit("more-228", "ana", 200); await g.row("ana"); const [credit] = await named(g, "ana"); assert.equal((await nought(g, "ana", credit!, "CASE-228")).owed, 500);
    assert.deepEqual(await money(g, "ana"), { owed: 500, by_hand: 300, payer: 200, way: 0, states: "offered" });
  });
  it("K66h nobody promises money that the processor has accepted, and no credit is released while a dispute is open", async () => {
    const { f, id } = await paidBy("ben"); w.loseReply("refundPayment", "after"); await assert.rejects(asksBack(f, "ben", 500, await w.worker()), WorkerGone); await triesAgain(id); await stopped(id);
    await w.all("UPDATE public.trail_fare_credit_requests SET operation='late-221' WHERE instruction=$1", [id]); // accepted, and nothing was heard since
    assert.deepEqual([(await f.listed("ben")).with_processor, await closes(id, "CASE-221", 701), await closes(id, "CASE-221", 700)], [500, { error: "too_much" }, { closed: true }]);
    const g = await paidBy("ben"); await byHand(g.f, "ben", 100, "CASE-222"); g.f.booking.credit("open-222", "ben", 300); await g.f.row("ben"); await bankSays(g.id, "dispute-222", "needs_response");
    const [credit] = await named(g.f, "ben"); assert.deepEqual([await nought(g.f, "ben", credit!, "CASE-222"), (await g.f.row("ben")).refund_offer], [{ error: "dispute_open" }, null]);
    await bankSays(g.id, "dispute-222", "won", 1200, 3); assert.equal((await nought(g.f, "ben", credit!, "CASE-222")).owed, 300); assert.equal((await g.f.row("ben")).refund_offer?.amount_minor, 300);
  });
  it("K66i a credit is not released when money was sent by hand for it, or for one that it stands for", async () => {
    // 500 were sent for the refused refund. The credit is the same money, said the wrong way round.
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); const [a] = await named(f, "ben"); await other.call("byHand", w.id.admin, id, { entry: randomUUID(), case: "CASE-223", amount_minor: 500, credit: a });
    f.booking.credit("same-223", "ben", 500); await f.row("ben"); const [, b] = await named(f, "ben");
    assert.deepEqual([await sameMoney(id, a!, b!, "CASE-223"), (await sameMoney(id, b!, a!, "CASE-223")).owed, (await f.row("ben")).refund_offer], [{ error: "sent_for_it" }, 0, null]);
    // The order the other way: the credit stands for the refused one, and then money is sent for the credit.
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 500); await byHand(g.f, "ben", 1, "CASE-224"); g.f.booking.credit("same-224", "ben", 500); await g.f.row("ben"); const [c, d] = await named(g.f, "ben");
    assert.deepEqual(await sameMoney(g.id, c!, d!, "CASE-224"), { error: "sent_for_it" }, "also when only a part of it was sent");
    // The carrier raised a credit for which money had been sent.
    const h = await paidBy("ben"); await byHand(h.f, "ben", 1, "CASE-225"); h.f.booking.credit("raised-225", "ben", 500); await h.f.row("ben"); const [e] = await named(h.f, "ben");
    await other.call("byHand", w.id.admin, h.id, { entry: randomUUID(), case: "CASE-226", amount_minor: 400, credit: e });
    await w.all("UPDATE public.trail_fare_instructions SET held_credits=jsonb_set(held_credits,ARRAY[$2,'amount_minor'],'400') WHERE id=$1", [h.id, e]); await h.f.row("ben");
    assert.deepEqual([(await money(h.f, "ben")).states, await nought(h.f, "ben", e!, "CASE-227"), (await h.f.row("ben")).refund_offer], ["held", { error: "sent_for_it" }, null], "all of it would go back on top");
    assert.equal((await other.call("byHand", w.id.admin, h.id, { entry: randomUUID(), case: "CASE-227", amount_minor: 99, credit: e })).owed, 0);
  });
  it("K66j two operators send the same money: the second hears of the first, and what has left already is recorded all the same", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); const { seen } = await f.listed("ben");
    assert.equal((await byHand(f, "ben", 400, "CASE-213")).owed, 100); assert.deepEqual(await closes(id, "CASE-214", 500, seen), { error: "changed" }, "somebody recorded a part since the list was read");
    assert.equal((await byHand(f, "ben", 100, "CASE-214")).owed, 0);
    assert.deepEqual([await byHand(f, "ben", 400, "CASE-215"), (await entries(id)).length], [{ error: "other_case", case: "CASE-213" }, 2]);
    assert.ok((await already(f, "ben", 400, "CASE-215")).entry); assert.equal((await found(id))[0].returned_outside, 900);
  });
  it("K66k a credit that comes after money was recorded without one is asked about, whatever the sum says", async () => {
    for (const answer of ["that money", "new money"] as const) {
      const { f, id } = await paidBy("ben"); assert.equal((await byHand(f, "ben", 600, "CASE-216")).owed, 0); f.booking.credit(`first-${answer}`, "ben", 600); await f.row("ben"); const [credit] = await named(f, "ben");
      assert.deepEqual([(await f.listed("ben"))?.credit_held, (await f.listed("ben"))?.by_hand, (await f.row("ben")).refund_offer], [true, 0, null]);
      if (answer === "that money") { assert.deepEqual([(await sameMoney(id, credit!, null, "CASE-216")).owed, await f.listed("ben"), (await f.row("ben")).refund_offer], [0, null, null]);
        f.booking.credit("second-216", "ben", 100); await f.row("ben"); const [, more] = await named(f, "ben"); assert.deepEqual(await sameMoney(id, more!, null, "CASE-216"), { error: "conflict" }, "600 were sent, not 700");
        await nought(f, "ben", more!, "CASE-216"); assert.equal((await f.row("ben")).refund_offer?.amount_minor, 100);
      } else { await nought(f, "ben", credit!, "CASE-216"); assert.deepEqual([(await f.row("ben")).refund_offer?.amount_minor, (await money(f, "ben")).owed], [600, 600]); }
    }
    // Two of them wait: an answer names one.
    const { f } = await paidBy("ben"); await byHand(f, "ben", 100, "CASE-217"); for (const ref of ["one", "two"]) { f.booking.credit(`${ref}-217`, "ben", 100); await f.row("ben"); }
    assert.deepEqual(await byHand(f, "ben", 0, "CASE-217"), { error: "which_credit" }); assert.deepEqual(await nought(f, "ben", "unknown", "CASE-217"), { error: "conflict" });
  });
  it("K66l the list says when another refund may stand for the one that has to go back", async () => {
    const { f, id } = await paidBy("ben"), maybe = async (g = f) => (await g.listed("ben")).maybe_replaced; await refusedRefund(f, "ben", 500); await refusedRefund(f, "ben", 200); assert.deepEqual(await maybe(), []);
    assert.equal(await f.back("ben", 600), "partially_refunded"); const [a, c, b] = await named(f, "ben"); assert.deepEqual([await maybe(), (await f.listed("ben")).by_hand], [[a, c], 600]);
    await sameMoney(id, a!, b!, "CASE-218"); assert.deepEqual([await maybe(), (await f.listed("ben")).by_hand], [[], 200], "that one is spoken for");
    // Not one that came before, and not a smaller one.
    const g = await paidBy("ben"); await g.f.back("ben", 300); await refusedRefund(g.f, "ben", 200); assert.deepEqual(await maybe(g.f), []); await g.f.back("ben", 100); assert.deepEqual(await maybe(g.f), []);
  });
  /** What the processor's report says was refunded, whoever asked for it. */
  const reports = (id: string, refunded: number, minutes: number) => w.all("INSERT INTO public.trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) SELECT $1,now()+$3*interval '1 minute',$2,1200,max(state_rank),0,'succeeded' FROM public.trail_fare_observations WHERE instruction=$1", [id, refunded, minutes]);
  it("K66m a refund on its way counts once: what the report shows of it already is not taken for other money, and the rest is not asked for by hand", async () => {
    const { f, id } = await paidBy("ben"); await asksBack(f, "ben", 400); await triesAgain(id); assert.equal((await w.standing(id))!.refunded, 400, "in the report, before its event came");
    assert.deepEqual(await money(f, "ben"), { owed: 0, by_hand: 0, payer: 0, way: 0, states: "accepted" });
    await refusedRefund(f, "ben", 300); assert.deepEqual(await money(f, "ben"), { owed: 300, by_hand: 300, payer: 0, way: 0, states: "accepted refused" });
    // Its answer was lost, so the report does not show it. Only what is left without it can be sent by hand.
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 500); w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(g.f, "ben", 800, await w.worker()), WorkerGone);
    await w.all("UPDATE public.trail_fare_credit_requests SET operation='late-230' WHERE instruction=$1 AND no_effect_event IS NULL", [g.id]); await triesAgain(g.id);
    assert.deepEqual(await money(g.f, "ben"), { owed: 1200, by_hand: 400, payer: 0, way: 800, states: "refused accepted" });
  });
  it("K66n a credit that the payer can take no more is sent by hand: too little is left for it, or a refund that was given up is on its way after all", async () => {
    const { f, id } = await paidBy("ben"); await byHand(f, "ben", 600, "CASE-231"); f.booking.credit("short-231", "ben", 600); await f.row("ben"); const [credit] = await named(f, "ben"); await nought(f, "ben", credit!, "CASE-231");
    assert.deepEqual([(await money(f, "ben")).states, await f.why("ben"), (await f.listed("ben")).case_open], ["offered", (await f.row("ben")).state, false]);
    await reports(id, 300, 1); // by somebody at the processor
    assert.deepEqual([await money(f, "ben"), (await f.listed("ben")).case_open, (await f.row("ben")).refund_offer, await asksFor(f, "ben")], [{ owed: 300, by_hand: 300, payer: 0, way: 0, states: "short" }, true, null, null], "an operator hears of it");
    const g = await paidBy("ben"); w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(g.f, "ben", 500, await w.worker()), WorkerGone); await triesAgain(g.id); await stopped(g.id); await closes(g.id, "CASE-232");
    g.f.booking.credit("other-232", "ben", 100); await g.f.row("ben"); const [, more] = await named(g.f, "ben"); await nought(g.f, "ben", more!, "CASE-232"); assert.equal((await g.f.row("ben")).refund_offer?.amount_minor, 100);
    await w.all("UPDATE public.trail_fare_credit_requests SET operation='late-232' WHERE instruction=$1", [g.id]);
    assert.deepEqual([await money(g.f, "ben"), (await g.f.row("ben")).refund_offer, await asksFor(g.f, "ben")], [{ owed: 600, by_hand: 100, payer: 0, way: 500, states: "accepted_after_close short" }, null, null], "it may be the same money");
  });
  it("K66o money that was sent for a refund is found again through every refund and credit that stands for it", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); await refusedRefund(f, "ben", 500); const [a, b] = await named(f, "ben");
    await other.call("byHand", w.id.admin, id, { entry: randomUUID(), case: "CASE-233", amount_minor: 500, credit: a }); assert.equal((await sameMoney(id, a!, b!, "CASE-233")).owed, 0);
    f.booking.credit("third-233", "ben", 500); await f.row("ben"); const [, , c] = await named(f, "ben");
    assert.deepEqual([await sameMoney(id, b!, c!, "CASE-233"), (await f.row("ben")).refund_offer], [{ error: "sent_for_it" }, null]);
  });
  it("K66p the carrier states the same money a third time: it is the same as the one before it, and that never leads back to itself", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); assert.equal((await byHand(f, "ben", 500, "CASE-238")).owed, 0);
    const again = async (ref: string) => { f.booking.credit(ref, "ben", 500); await f.row("ben"); return (await named(f, "ben")).at(-1)!; };
    const [a] = await named(f, "ben"), b = await again("second-238"); assert.equal((await sameMoney(id, b, a!, "CASE-238")).owed, 0); const c = await again("third-238");
    assert.deepEqual([await sameMoney(id, c, a!, "CASE-238"), await sameMoney(id, c, null, "CASE-238"), await sameMoney(id, a!, b, "CASE-238")], Array(3).fill({ error: "conflict" }), "500 stand for one of them, and the first stands for the second already");
    assert.deepEqual([(await sameMoney(id, c, b, "CASE-238")).owed, (await money(f, "ben")).states, await f.listed("ben"), (await f.row("ben")).refund_offer, await asksFor(f, "ben")], [0, "refused replaced replaced", null, null, null]);
    // The second was new money after all. What was the same as it still is, and is not given by itself.
    const wrong = (await w.one<string>("SELECT id FROM public.trail_fare_outside_returns WHERE instruction=$1 AND credit=$2", [id, b]))!; await other.call("correct", w.id.admin, wrong, "CASE-239"); await nought(f, "ben", b, "CASE-239");
    assert.deepEqual([await money(f, "ben"), await sameMoney(id, b, c, "CASE-239")], [{ owed: 500, by_hand: 0, payer: 500, way: 0, states: "refused offered replaced" }, { error: "conflict" }]);
    // Money was sent for one of them, and the last that counts can still be taken: then that one is the same money.
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 400); await refusedRefund(g.f, "ben", 400); const [x, y] = await named(g.f, "ben"); await sameMoney(g.id, x!, y!, "CASE-240"); await byHand(g.f, "ben", 1, "CASE-240");
    g.f.booking.credit("last-240", "ben", 400); await g.f.row("ben"); const [, , z] = await named(g.f, "ben"); assert.deepEqual(await sameMoney(g.id, y!, z!, "CASE-240"), { error: "sent_for_it" });
  });
  it("K66q a promise counts what was recorded since, no more than what is left, and for the others without any refund", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); await byHand(f, "ben", 200, "CASE-234"); await closes(id, "CASE-234", 300); assert.equal((await f.listed("ben")).case_by_hand, 300, "besides the 200 from before");
    assert.deepEqual([await w.one("SELECT public.trail_fare_operator_close($1,$2,'CASE-234',public.trail_fare_case_seen($2))", [w.id.admin, id]), (await f.listed("ben")).case_by_hand], [{ closed: true }, 300], "closed once more, without a word about it");
    await bankSays(id, "all-234", "lost", 1000); assert.deepEqual([(await money(f, "ben")).by_hand, (await money(f, "ben")).owed], [0, 0], "the payer's bank took the rest");
    // Nobody asked for a refund here. The entry was wrong, and now the money is on its way.
    const g = await fareOf({ shares: { ana: 600, ben: 600 } }), mine = g.ids.ana!; await g.hold("ana", "ben"); assert.deepEqual(await g.act("ana", "capture"), { state: "captured" });
    const wrong = await byHand(g, "ana", 600, "CASE-235"); await other.call("correct", w.id.admin, wrong.entry, "CASE-235"); assert.equal(await g.why("ben"), "may pay");
    assert.deepEqual([await closes(mine, "CASE-235", 600), await g.why("ben")], [{ closed: true }, "share_unsettled"]);
    // A refund that had been refused, and a case that says that nothing is sent. Whoever closed it may have sent it before.
    const h = await fareOf({ shares: { ana: 600, ben: 600 } }); await h.hold("ana", "ben"); assert.deepEqual(await h.act("ana", "capture"), { state: "captured" }); await refusedRefund(h, "ana", 600);
    assert.deepEqual([await h.why("ben"), await closes(h.ids.ana!, "CASE-241", 0), await h.why("ben")], ["may pay", { closed: true }, "share_unsettled"]);
    // The promise is what makes the refused refund one to send by hand. That is no new case.
    const k = await paidBy("ben"); await refusedRefund(k.f, "ben", 500); await byHand(k.f, "ben", 500, "CASE-242"); k.f.booking.credit("more-242", "ben", 300); await k.f.row("ben");
    assert.deepEqual([(await k.f.listed("ben")).refund_refused, await closes(k.id, "CASE-242", 300), (await k.f.listed("ben")).refund_refused, (await k.f.listed("ben")).case_open], [false, { closed: true }, true, false]);
  });
  it("K66r what is booked counts although the report does not show it: nobody can send or take it once more", async () => {
    const booked = async (id: string, operation: string, minor: number) => assert.equal(await w.one("SELECT public.trail_fare_posted($1,'fake',jsonb_build_object('intentRef',$2::text,'chargeModel','platform','recipientRef',NULL),$3)",
      [id, (await intentOf(id)).intentRef, { operation, kind: "refund", minor, currency: "USD", journal_key: "0".repeat(64) }]), true);
    const { f, id } = await paidBy("ben"); await booked(id, "seen-236", 800); assert.deepEqual([(await w.standing(id))!.refunded, (await found(id))[0].left, await byHand(f, "ben", 401, "CASE-236"), (await byHand(f, "ben", 400, "CASE-236")).entry !== undefined], [0, 400, { error: "too_much" }, true]);
    // The processor took a refund back, and it is still in the books. 600 went back by hand, so another 600 would be more than was taken.
    const g = await paidBy("ben"); await reports(g.id, 300, 1); await booked(g.id, "back-237", 300); await reports(g.id, 0, 2); await byHand(g.f, "ben", 600, "CASE-237"); g.f.booking.credit("more-237", "ben", 600); await g.f.row("ben");
    const [credit] = await named(g.f, "ben"); await nought(g.f, "ben", credit!, "CASE-237"); assert.deepEqual([(await money(g.f, "ben")).states, (await g.f.row("ben")).refund_offer, await asksFor(g.f, "ben")], ["offered", null, null]);
    assert.deepEqual(await other.call("byHand", w.id.admin, g.id, { entry: randomUUID(), case: "CASE-243", amount_minor: 100, credit: "unknown" }), { error: "conflict" }, "money is for a refund that there is");
  });
  it("K66s what an operator says about a refund is refused while it is on its way, for another one under the same entry, and without the money that it speaks of", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); await refusedRefund(f, "ben", 500); const [a, b] = await named(f, "ben");
    const about = (credit: string, ref: string) => other.call("byHand", w.id.admin, id, { entry: randomUUID(), case: ref, amount_minor: 500, credit });
    assert.ok((await about(a!, "CASE-244")).entry); assert.deepEqual([await about(b!, "CASE-244"), (await entries(id)).length], [{ error: "other_entry" }, 1], "the same amount and case, but another refund: which one is meant?");
    assert.ok((await about(b!, "CASE-245")).entry);
    const k = await paidBy("ben"); await refusedRefund(k.f, "ben", 100); assert.equal((await byHand(k.f, "ben", 200, "CASE-250")).owed, 0);
    assert.deepEqual(await sameMoney(k.id, (await named(k.f, "ben"))[0]!, null, "CASE-250"), { error: "conflict" }, "only a credit that waits can be called that, however much was sent");
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 500); w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(g.f, "ben", 500, await w.worker()), WorkerGone);
    const all = (await found(g.id))[0].refunds as { credit: string; state: string }[], asked = all.find((x) => x.state === "asked")!, refused = all.find((x) => x.state === "refused")!;
    assert.deepEqual(await sameMoney(g.id, asked.credit, refused.credit, "CASE-246"), { error: "refund_waiting" });
    // The processor sent 500 back that nobody asked for here, so nothing is on record as sent by hand.
    const h = await paidBy("ben"); await refusedRefund(h.f, "ben", 1); await closes(h.id, "CASE-247"); await reports(h.id, 501, 1); h.f.booking.credit("held-247", "ben", 500); await h.f.row("ben");
    assert.deepEqual([(await money(h.f, "ben")).states, await sameMoney(h.id, (await named(h.f, "ben"))[1]!, null, "CASE-247")], ["refused held", { error: "conflict" }]);
  });
  it("K66t whatever an operator does waits for a charge on the same trip that is just being decided", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); await refusedRefund(f, "ben", 500); const [a, b] = await named(f, "ben"), wrong = await byHand(f, "ben", 1, "CASE-248");
    for (const [what, act] of [["record", () => byHand(f, "ben", 100, "CASE-249")], ["correct", () => other.call("correct", w.id.admin, wrong.entry, "CASE-249")], ["replace", () => sameMoney(id, a!, b!, "CASE-249")], ["close", () => closes(id, "CASE-249")]] as const) {
      const charge = await w.session(); let done = false;
      try {
        await charge.query("BEGIN"); await charge.query("SELECT pg_advisory_xact_lock(hashtextextended($1,4104))", [f.trip]);
        const acting = act().then((r: any) => { done = true; return r; });
        while (!done && !(await w.one<number>("SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'"))) await new Promise((next) => setTimeout(next, 20));
        assert.deepEqual([what, done], [what, false]); await charge.query("COMMIT"); assert.equal((await acting).error, undefined, what);
      } finally { await charge.end(); }
    }
  });

  it("K49 whoever had to wait hears once when they can pay, and nobody else does", async () => {
    const READY = "You can pay your Trail fare now", f = await fareOf({ shares: { ana: 600, ben: 600 } });
    await f.hold("ana"); await tickFor(f.trip); assert.deepEqual(await heard(f.ids.ana!), []);
    await f.hold("ben"); await tickFor(f.trip); await Promise.all([other.call("tick"), worker.call("tick")]);
    assert.deepEqual([await heard(f.ids.ana!), await heard(f.ids.ben!)], [[READY], []]);
    // An earlier payment for the activity is what the second fare waits for.
    const trip = await w.newTrip(), old = await fareOf({ shares: { ben: 1200 }, trip }); await old.hold("ben"); assert.deepEqual(await old.act("ben", "capture"), { state: "captured" });
    const next = await fareOf({ shares: { ben: 1200 }, trip, day: old.day }); await next.hold("ben"); await tickFor(trip); assert.deepEqual(await heard(next.ids.ben!), []);
    assert.equal(await old.back("ben", 1200), "refunded"); await tickFor(trip);
    assert.deepEqual([await heard(next.ids.ben!), await next.why("ben")], [[READY], "may pay"]);
    // Not while the carrier says something else, nor to somebody who asked to withdraw.
    const g = await fareOf({ shares: { ana: 600, ben: 600 } }); await g.hold("ana"); await g.hold("ben");
    await w.all("UPDATE public.trail_fare_instructions SET carrier_terms='[]' WHERE id=$1", [g.ids.ben]); await tickFor(g.trip);
    assert.deepEqual(await heard(g.ids.ana!), []);
    assert.equal((await g.ask("ana", "fare withdraw")).body.withdrawn, true); await tickFor(g.trip);
    assert.ok(!(await heard(g.ids.ana!)).includes(READY));
    // Nor while somebody else asked for all of their share back and nobody knows whether it goes.
    const h = await fareOf({ shares: { ana: 600, ben: 600 } }); await h.hold("ana"); await h.hold("ben"); assert.deepEqual(await h.act("ben", "capture"), { state: "captured" });
    try {
      answers("provider_error", true); assert.equal((await asksBack(h, "ben", 600)).state, "refund_pending");
      await tickFor(h.trip); assert.deepEqual([await h.why("ana"), await heard(h.ids.ana!)], ["share_unsettled", []]);
      answers("illegal_state"); await triesAgain(h.ids.ben!); await other.call("tick");
    } finally { w.refuse(null); }
    await tickFor(h.trip); assert.deepEqual([await h.why("ana"), await heard(h.ids.ana!)], ["may pay", [READY]]);
  });
  it("K50 the carrier's answer to a hold and to a charge is dated, as its answer to a look is", async () => {
    const f = await fareOf({ shares: { ben: 1200 } });
    const ages = () => w.all("UPDATE public.trail_fare_instructions SET carrier_said_at=now()-interval '3 hours',created_at=created_at-interval '3 hours' WHERE id=$1", [f.ids.ben]);
    const recent = () => w.one("SELECT carrier_said_at>now()-interval '5 minutes' FROM public.trail_fare_instructions WHERE id=$1", [f.ids.ben]);
    for (const [action, state] of [["place_hold", "held"], ["capture", "captured"]]) {
      await ages(); assert.equal(await recent(), false);
      assert.deepEqual([await f.act("ben", action!), await recent()], [{ state }, true]);
    }
  });

  it("K23 a permission that was never sent and was withdrawn can be given again, and is then held and paid once", async () => {
    const p = await approvedPayment(w, worker, `Day ${++made}`), offered = async () => { const o = (await other.call("review", p.booking.scope("ben"))).offers.find((x: any) => x.line === p.booking.locator.line); return [o.recorded, !!o.token]; };
    const withdrawn = () => w.one<boolean>("SELECT withdrawn_at IS NOT NULL FROM public.trail_fare_instructions WHERE id=$1", [p.instruction]);
    assert.deepEqual([await offered(), (await p.ask("fare withdraw", other)).body], [[true, false], { withdrawn: true }]);
    assert.deepEqual([await p.act("place_hold", worker), (await p.booking.read("ben")).ended_fares], [null, []], "withdrawn, and no payment ended");
    // Withdrawn in the review as well, and approved again: before, this led nowhere.
    assert.equal((await p.ask("withdraw_payment", other)).confirmed, true);
    assert.deepEqual(await offered(), [false, false], "no permission without the approval");
    await p.booking.agree();
    assert.deepEqual(await offered(), [false, true]);
    // The desk confirms the same booking for another time: that is not what was permitted, so nothing is, and it stays withdrawn.
    const refs = { booking: `day-${made}-booking`, receipt: `day-${made}-receipt` }, until = Math.floor(Date.now() / 1000) + 600;
    p.booking.confirm("x", { ...refs, valid_until: until });
    assert.deepEqual([await offered(), (await other.call("review", p.booking.scope("ben"))).offers.find((x: any) => x.line === p.booking.locator.line).terms_changed], [[false, false], true], "so it is not offered");
    await assert.rejects(w.authorize(other, p.booking, "ben"), /token/);
    assert.deepEqual([await withdrawn(), await p.act("place_hold", worker)], [true, null]);
    p.booking.confirm("x", refs);
    assert.deepEqual([await w.authorize(other, p.booking, "ben"), await withdrawn(), await offered()], [p.instruction, false, [true, false]], "the same payment, permitted again");
    assert.deepEqual([await p.act("place_hold", worker), await p.act("capture", other), taken(p)], [{ state: "held" }, { state: "captured" }, 1]);
  });
  it("K23b the carrier confirms another end time after the permission: neither the hold nor the payment is offered while it would be refused", async () => {
    const p = await approvedPayment(w, worker, `Day ${++made}`), refs = { booking: `day-${made}-booking`, receipt: `day-${made}-receipt` };
    const other_time = { ...refs, valid_until: Math.floor(Date.now() / 1000) + 600 };
    const mine = async () => { const r = (await other.call("review", p.booking.scope("ben"))).instructions.find((x: any) => x.id === p.instruction); return [r.can_place_hold, r.can_capture, r.hold_blocked ?? r.capture_blocked ?? null]; };
    assert.deepEqual(await mine(), [true, false, null]);
    p.booking.confirm("x", other_time);
    assert.deepEqual([await mine(), await p.act("place_hold", worker)], [[false, false, "terms_changed"], null]);
    p.booking.confirm("x", refs);
    assert.deepEqual([await mine(), await p.act("place_hold", worker), await mine()], [[true, false, null], { state: "held" }, [false, true, null]]);
    p.booking.confirm("x", other_time);
    assert.deepEqual([await mine(), await p.act("capture", worker), taken(p)], [[false, false, "terms_changed"], null, 0]);
    assert.equal((await p.ask("fare withdraw", other)).confirmed, true);
    assert.deepEqual(await standing(p), RELEASED);
  });
  it("K23c a payment that was sent is not brought back that way", async () => {
    const p = await held();
    assert.equal((await p.ask("fare withdraw", other)).confirmed, true);
    const o = (await other.call("review", p.booking.scope("ben"))).offers.find((x: any) => x.line === p.booking.locator.line);
    assert.deepEqual([o.recorded, o.token], [true, null]);
    // Not even when the database is asked directly with the terms it was given before.
    const g = (await w.all("SELECT material,version_id,quote_id,issuer,booking,native_receipt FROM public.trail_fare_instructions WHERE id=$1", [p.instruction]))[0] as any, mine = await p.booking.read("ben"), m = g.material;
    const asked = { version: g.version_id, quote: g.quote_id, generation: mine.generation, revision: mine.revision, line: m.line, issuer: g.issuer, booking: g.booking, receipt: g.native_receipt, until: m.valid_until, settlement: m.settlement,
      allocation: Object.fromEntries(["trip_id", "payer", "amount_minor", "currency", "quote_digest", "revision_digest"].map((k) => [k, m[k]])) };
    assert.deepEqual([await w.command("trail_fare_instruction($1,$2,$3,'authorize',$4)", [w.id.ben, p.trip, p.booking.request, asked]), await standing(p), await p.act("place_hold", other)], [{ error: "conflict" }, RELEASED, null]);
  });

  // ── who is told that a started payment goes on ─────────────────────────────
  const notices = (p: Payment) => w.all<{ who: string }>("SELECT user_id AS who FROM public.notifications WHERE event_type='trip.payment_pending' AND source_id=$1 ORDER BY user_id", [p.trip]).then((rows) => rows.map((n) => w.person(n.who)));
  const told = (p: Payment) => w.one<boolean>("SELECT payer_told_at IS NOT NULL FROM public.trail_fare_instructions WHERE id=$1", [p.instruction]);
  const longAgo = (p: Payment) => w.all("UPDATE public.notifications SET created_at=created_at-interval '2 hours' WHERE source_id=$1", [p.trip]).then(() => w.all("UPDATE public.trail_fare_instructions SET capture_claimed_at=capture_claimed_at-interval '3 hours' WHERE id=$1", [p.instruction]));
  const END = { "the trip was cancelled": "UPDATE public.trips SET status='cancelled' WHERE id=$1", "the payer was taken off the trip": "DELETE FROM public.trip_members WHERE trip_id=$1 AND user_id=(SELECT id FROM public.profiles WHERE name='ben')" };
  for (const how of Object.keys(END) as Array<keyof typeof END>) {
    it(`K24 ${how} during a capture and the process stopped before it told anybody: the sweep tells the payer, once, whoever runs it`, async () => {
      const p = await neverSent();
      await other.call("tick");
      assert.deepEqual([await notices(p), await told(p)], [[], false], "nothing to say while the trip goes on");
      await w.all(END[how], [p.trip]);
      await Promise.all([worker.call("tick"), other.call("tick")]);
      assert.deepEqual([await notices(p), await told(p), await standing(p)], [["ben"], true, HELD]);
      await longAgo(p); // the general rule against repeats looks back half an hour
      await other.call("tick");
      assert.equal(await other.call("tripEnded", p.trip, w.id.ben, true), "pending", "asked again, the person acting still hears it");
      assert.deepEqual(await notices(p), ["ben"]);
      assert.deepEqual(await p.act("request_cancel", other), { state: "canceled" });
    });
  }
  it("K24b a second payment on the same trip is started within half an hour of the first notice: its payer is told again", async () => {
    const p = await neverSent({ limit: 5000 }), end = "UPDATE public.trips SET status='cancelled' WHERE id=$1";
    await w.all(end, [p.trip]); await other.call("tick");
    assert.deepEqual([await notices(p), await p.act("request_cancel", other)], [["ben"], { state: "canceled" }]);
    await w.all("UPDATE public.trips SET status='upcoming' WHERE id=$1", [p.trip]);
    const gone = await w.worker(), q = await held(gone, { trip: p.trip, hour: 4, limit: 5000 }), capture = await claimed(q, gone);
    capture.release("never sent"); await assert.rejects(capture.slow, WorkerGone);
    await w.all(end, [p.trip]); await other.call("tick");
    assert.deepEqual([await notices(p), await told(q), await q.act("request_cancel", other)], [["ben", "ben"], true, { state: "canceled" }]);
  });
  it("K24c an invitation that was not accepted is no place on the trip: only an accepted one keeps the sweep quiet", async () => {
    const p = await neverSent(), as = (status: string) => w.all("UPDATE public.trip_members SET status=$3 WHERE trip_id=$1 AND user_id=$2", [p.trip, w.id.ben, status]);
    const open = () => w.all<{ v: any }>("SELECT public.trail_fare_pending_payers(NULL) AS v").then((all) => all.filter(({ v }) => v.trip === p.trip).map(({ v }) => w.person(v.payer)));
    const seen: Record<string, unknown> = { accepted: await open() };
    for (const status of ["invited", "declined", "removed", "left"]) { await as(status); seen[status] = await open(); }
    await as("accepted");
    assert.deepEqual(seen, { accepted: [], invited: ["ben"], declined: ["ben"], removed: ["ben"], left: ["ben"] });
    assert.deepEqual(await p.act("request_cancel", other), { state: "canceled" });
  });
  it("K24d the request told the payer: the sweep does not, also when the process stopped before that was marked", async () => {
    const p = await neverSent();
    await w.all(END["the trip was cancelled"], [p.trip]);
    assert.deepEqual([await other.call("tripEnded", p.trip, w.id.ana), await notices(p), await told(p)], [null, ["ben"], true], "the owner hears of nobody else's payment");
    await longAgo(p); await w.all("UPDATE public.trail_fare_instructions SET payer_told_at=NULL WHERE id=$1", [p.instruction]);
    await other.call("tick");
    assert.deepEqual([await notices(p), await told(p)], [["ben"], true]);
    assert.deepEqual(await p.act("request_cancel", other), { state: "canceled" });
  });
  it("K24e storing the notice failed: a repeated request or the sweep stores it, and a payment that ended meanwhile is not called pending", async () => {
    const [p, q] = [await neverSent(), await neverSent()];
    for (const one of [p, q]) await w.all(END["the trip was cancelled"], [one.trip]);
    await w.all("ALTER TABLE public.notifications ADD CONSTRAINT synthetic_outage CHECK (false) NOT VALID");
    try { for (const one of [p, q]) await other.call("tripEnded", one.trip, w.id.ana); await other.call("tick"); } finally { await w.all("ALTER TABLE public.notifications DROP CONSTRAINT synthetic_outage"); }
    assert.deepEqual([await notices(p), await told(p)], [[], false]);
    await other.call("tripEnded", p.trip, w.id.ana, true);
    assert.deepEqual([await notices(p), await told(p)], [["ben"], true]);
    assert.deepEqual(await q.act("request_cancel", worker), { state: "canceled" });
    await other.call("tick");
    assert.deepEqual([await notices(q), await p.act("request_cancel", other)], [[], { state: "canceled" }]);
  });

  it("K13 leaving the review during a capture goes ahead, and only the payer is told that the payment stays", async () => {
    const p = await held(), capture = await claimed(p);
    const his = await respond(p, "ben", "withdraw_attendance"), hers = await respond(p, "ana", "withdraw_attendance");
    assert.deepEqual([his.status, his.body.payment, hers.status, hers.body.payment], [200, "pending", 200, undefined]);
    assert.deepEqual(await other.call("pendingPayers", p.trip), [w.id.ben]);
    const whole = await respond(p, "ben", "withdraw"), after = await p.booking.read("ben");
    assert.deepEqual([whole.status, whole.body.withdrawn, whole.body.constraints_withdrawn, whole.body.payment, after.facts_shared], [200, false, true, "capture_started", false], "the limits go at once; the payment is said as unresolved");
    assert.deepEqual([await shown(p), await standing(p)], [{ state: "held", pending: true, withdrawn: false, asked: false, may_ask: true, hold: "held" }, HELD]);
    assert.deepEqual(await p.act("request_cancel", other), { state: "canceled" });
    capture.release();
    assert.deepEqual([await capture.slow, taken(p), await other.call("pendingPayers", p.trip)], [{ state: "canceled" }, 0, []]);
  });

  it("K14 a whole-review withdrawal with one payment being taken and another only held: the second is released, the first stays pending", async () => {
    const p = await held(worker, { limit: 5000 }), capture = await claimed(p), requoted = await p.booking.requote();
    await requoted.share({ ben: 5000 }); await requoted.agree(); requoted.confirm(`beside-${made}`);
    const own = payment(w, requoted, await w.authorize(other, requoted, "ben"), p.trip);
    assert.deepEqual(await own.act("place_hold", other), { state: "held" });
    const told = await own.ask("withdraw", other);
    assert.deepEqual([told.status, told.body.withdrawn, told.body.payment, told.body.hold], [200, false, "capture_started", "released"]);
    assert.deepEqual([await standing(own), await standing(p), (await shown(own)).withdrawn, (await shown(p)).withdrawn], [RELEASED, HELD, true, false]);
    capture.release();
    assert.deepEqual([await capture.slow, taken(p), taken(own)], [{ state: "captured" }, 1, 0]);
  });

  it("K18 the processor cannot be read: no new hold is offered or refused for money that is already held, taken, released or being taken", async () => {
    const unread = (method: string, real: any) => method === "getPaymentIntent" ? { status: "unavailable", provider: real.provider, reason: "provider_unreachable", message: "no reply", retryable: true } : real;
    const hold = async (p: Payment) => {
      w.distort(unread);
      try { const r = await p.row(other); return [r.state, r.can_place_hold, r.hold_blocked ?? null]; } finally { w.distort(null); }
    };
    const onHold = await held(), collected = await held(), released = await held(), ended = await held(), started = await neverSent();
    assert.deepEqual(await collected.act("capture", worker), { state: "captured" });
    assert.equal((await released.act("withdraw", other))?.withdrawn, true);
    const [link] = await w.all<{ intent: string }>("SELECT intent FROM public.trail_fare_intent_links WHERE instruction=$1", [ended.instruction]);
    assert.equal((await processor.provider.cancelPaymentIntent({ intent: { intentRef: link!.intent, recipientRef: null, chargeModel: "platform" }, idempotencyKey: `ended-by-the-processor:${ended.instruction}`, reason: "service_unavailable" })).status, "ok");
    await w.deliver(other, {});
    // The answer to the hold was lost, so nothing is known about this one: asking again is how it is found out.
    const lost = await approvedPayment(w, worker, `Day ${++made}`);
    w.distort((method, real) => method === "getPaymentIntent" ? unread(method, real) : /PaymentIntent$/.test(method) ? { status: "unavailable", provider: real.provider, reason: "provider_unreachable", message: "no reply", retryable: true } : real);
    try { assert.deepEqual(await lost.act("place_hold", worker), { state: "reconciling" }); } finally { w.distort(null); }
    const all = { onHold, collected, released, ended, started, lost }, none = ["reconciling", false, null];
    const told = async () => { const r: Record<string, unknown[]> = {}; for (const [what, p] of Object.entries(all)) r[what] = await hold(p); return r; };
    assert.deepEqual(await told(), { onHold: none, collected: none, released: none, ended: none, started: none, lost: ["reconciling", true, null] }, "the same terms");
    for (const p of Object.values(all)) assert.equal((await respond(p, "ana", "share")).status, 200);
    assert.deepEqual(await told(), { onHold: none, collected: none, released: none, ended: none, started: none, lost: ["reconciling", false, "terms_changed"] }, "other terms");
  });

  it("K21 a message to a worker that was killed a moment ago says that the worker is gone, and any other failure to send is not called that", async () => {
    const dying = await w.worker(), pause = new Int32Array(new SharedArrayBuffer(4));
    process.kill(dying.child.pid!, "SIGKILL");
    Atomics.wait(pause, 0, 0, 500); // this process hears of nothing meanwhile
    assert.equal(dying.child.connected, true, "the death is not known here yet");
    await assert.rejects(dying.call("sweep"), WorkerGone);
    await dying.exited;
    await assert.rejects(dying.call("sweep"), WorkerGone, "nor once it is known");
    await assert.rejects(worker.call("sweep", 1n), (e: unknown) => !(e instanceof WorkerGone) && /BigInt/.test(String(e)));
    // One that is reported later is raised as the test's own failure, with its own code.
    const { child } = worker, { send } = child, raised = new Promise((r) => child.once("error", r));
    child.send = ((_: unknown, sent: (e: Error) => void) => { sent(Object.assign(new Error("synthetic"), { code: "EAGAIN" })); return false; }) as unknown as typeof child.send;
    try { assert.equal((await Promise.race([raised, worker.call("sweep").catch((e: unknown) => e)]) as { code?: string }).code, "EAGAIN"); } finally { child.send = send; }
    assert.equal((await worker.call("sweep")).waiting, 0, "and that worker still answers");
  });

  it("K15 only the service role reaches the new functions, and nobody writes the marks by hand", async () => {
    const p = await neverSent(), s = await w.session();
    const tryAs = async (role: string, sql: string, values: unknown[]) => {
      await s.query(`BEGIN; SET LOCAL ROLE ${role}`);
      try { await s.query(sql, values); return "allowed"; } catch (e) { return (e as { code: string }).code; } finally { await s.query("ROLLBACK"); }
    };
    const seen: Record<string, string[]> = {};
    try {
      for (const role of ["anon", "authenticated", "service_role"]) seen[role] = [
        await tryAs(role, "SELECT public.trail_fare_settled($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_end_permission($1,$2,$3)", [w.id.ben, p.trip, p.booking.request]),
        await tryAs(role, "SELECT public.trail_fare_due_releases(1,$1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_open_payments(NULL)", []),
        await tryAs(role, "SELECT public.trail_fare_operator_cancel($1,$2,'CASE-5')", [w.id.admin, p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_pending_payers($1)", [p.trip]),
        await tryAs(role, "SELECT public.trail_fare_sent($1,$2,$3)", [w.id.ben, p.trip, p.booking.request]),
        await tryAs(role, "SELECT public.trail_fare_ended($1,$2)", [w.id.ben, p.booking.version]),
        await tryAs(role, "SELECT public.trail_fare_unreleased()", []),
        await tryAs(role, "SELECT public.trail_fare_payer_told($1,$2)", [p.trip, w.id.ben]),
        await tryAs(role, "SELECT public.trail_fare_due_reads(0)", []), await tryAs(role, "SELECT public.trail_fare_untold_news()", []), await tryAs(role, "SELECT public.trail_fare_news_told($1,'none')", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_operator_close($1,$2,'CASE-5','none',0)", [w.id.admin, p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_operator_return($1,$2,$1,'CASE-5',1,false,NULL)", [w.id.admin, p.instruction]), await tryAs(role, "SELECT public.trail_fare_operator_replaced($1,$2,$1,'CASE-5','a','b')", [w.id.admin, p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_operator_correct($1,$1,'CASE-5')", [w.id.admin]), await tryAs(role, "SELECT public.trail_fare_operator_returns(NULL)", []), await tryAs(role, "SELECT public.trail_fare_operator_find('CASE-5')", []), await tryAs(role, "SELECT public.trail_fare_return_owed($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_due_credits(0)", []), await tryAs(role, "SELECT public.trail_fare_credit_refused($1,'none','none')", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_occurrence_ambiguous('place',$1,'{}')", [w.id.ben]),
        await tryAs(role, "SELECT public.trail_fare_withdrawal_paused($1,$2,$3)", [w.id.ben, p.trip, p.booking.request]),
        await tryAs(role, "SELECT public.trail_fare_pause_withdrawal($1,$2,$3,NULL)", [w.id.ben, p.trip, p.booking.request]),
        await tryAs(role, "SELECT public.trail_fare_over($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_report($1)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_bank($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_gone($1)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_promised($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_credits($1)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_money($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_refunds($1)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_left($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_operator_row($1)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_returned_outside($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_refund_underway($1)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_case_seen($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_paused($1)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_open_case($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_others_charged($1)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_others_withdrawing($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_plain('a')", []), await tryAs(role, "SELECT public.trail_fare_same_activity('{}','{}',true)", []),
        await tryAs(role, "SELECT public.trail_fare_share($1)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_others_unpaid($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_blocks_new($1)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_news($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_earlier($1,$2,'{}')", [w.id.ben, p.booking.quote]), await tryAs(role, "SELECT public.trail_fare_activity($1,0,$2)", [p.booking.version, w.id.ben]),
        await tryAs(role, "SELECT public.trail_fare_share_waiting($1,$2,$3)", [w.id.ben, p.booking.quote, p.booking.locator.line]),
        await tryAs(role, "SELECT public.trail_fare_payment_ended($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_share_ended($1,$2,$3)", [w.id.ben, p.booking.quote, p.booking.locator.line]),
        await tryAs(role, "SELECT public.trail_fare_share_unsettled($1,$2,$3)", [w.id.ben, p.booking.quote, p.booking.locator.line]),
        await tryAs(role, "SELECT public.trail_fare_returned($1)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_terms_changed($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_end_withdrawn()", []), await tryAs(role, "SELECT public.trail_fare_to_settle($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_carrier_said($1,'{}')", [w.id.ben]), await tryAs(role, "UPDATE public.trail_fare_credit_requests SET tries=0,no_effect_event='x'", []),
        await tryAs(role, "UPDATE public.trail_fare_instructions SET cancel_requested_at=now(),operator_case='x' WHERE id=$1", [p.instruction]),
        await tryAs(role, "UPDATE public.trail_fare_instructions SET withdrawal_requested_at=NULL,case_closed_at=now() WHERE id=$1", [p.instruction]),
        await tryAs(role, "UPDATE public.trail_fare_instructions SET case_by_hand=1,held_credits='{}' WHERE id=$1", [p.instruction]),
        await tryAs(role, "SELECT id FROM public.trail_fare_outside_returns", []), await tryAs(role, "DELETE FROM public.trail_fare_outside_returns", []),
      ];
    } finally { await s.end(); }
    const none = Array(25 + 40).fill("42501");
    assert.deepEqual(seen, { anon: none, authenticated: none, service_role: [...Array(25).fill("allowed"), ...Array(40).fill("42501")] });
    assert.equal(await w.one("SELECT public.trail_fare_end_permission($1,$2,$3)", [w.id.ben, p.trip, p.booking.request]).then(() => p.pending()), true, "ending permissions leaves a started capture alone");
  });
});

describe("installing and removing 4395", { skip: !HAVE_DB }, () => {
  it("K16 4395 comes off before 4385, not while a hold is unreleased, and changes no payment either way", async () => {
    const processor = openProcessor(), w = await paidChangeWorld({ processor: processor.provider });
    try {
      await removeDeletionDependency(w, PREFLIGHT, ROLLBACK);
      const worker = await w.worker(), functions = () => w.one<string>(FUNCTIONS), installed = await functions();
      const rows = () => w.all("SELECT * FROM public.trail_fare_instructions ORDER BY id");
      const refused = async (sql: string, why: RegExp) => {
        const was = [await functions(), await rows()];
        try { await assert.rejects(w.db.query(sql), why); } finally { await w.db.query("ROLLBACK"); }
        assert.deepEqual([await functions(), await rows()], was);
      };
      const check = () => w.db.query(PREFLIGHT).then(() => "ready", async (e: Error) => { await w.db.query("ROLLBACK"); return e.message; });
      const p = await heldPayment(w, worker, "Rolled back");
      assert.equal(await check(), "ready", "a hold whose permission stands is no obstacle");
      await refused(MIGRATION, /PRECONDITION FAILED \(4395\): payment cancellation is already installed/);
      await refused(FENCE_ROLLBACK, /4385 rollback: unexpected installed definition/);
      processor.provider.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
      assert.deepEqual(await p.act("withdraw", worker), { withdrawn: true, state: "reconciling", hold: "releasing" });
      await refused(ROLLBACK, /Unreleased Trail fare holds: 1 payment/);
      assert.equal(await check(), "Not ready: 1 payment(s) whose permission ended have no outcome");
      assert.deepEqual(await worker.call("sweep"), { tried: 1, released: 1, taken: 0, waiting: 0 });
      assert.equal(await check(), "ready");
      const q = await heldPayment(w, worker, "Still held"), kept = await rows();
      await w.db.query(ROLLBACK);
      assert.notEqual(await functions(), installed);
      assert.deepEqual(await rows(), kept, "a hold whose permission stands is no obstacle, and no row changes");
      assert.equal((await q.act("withdraw", worker)).withdrawn, true, "the fare's own withdrawal works without it");
      // Withdrawn while 4395 was away: confirmed, and the permission left standing as it was before this file.
      const old = await heldPayment(w, worker, "Withdrawn before"), state = async (p: Payment) => (await w.all("SELECT withdrawn_at IS NOT NULL AS ended, capture_claimed_at IS NOT NULL AS started FROM public.trail_fare_instructions WHERE id=$1", [p.instruction]))[0];
      const mine = await old.booking.read("ben"), answer = await w.one<any>("SELECT public.trail_review_action_4097($1,NULL,$2,$3,'withdraw_payment',$4)", [w.id.ben, old.trip, old.booking.request,
        JSON.stringify({ version: old.booking.version, expected: mine.revision, quote: old.booking.quote, generation: mine.generation })]);
      assert.ok(answer && !answer.error, JSON.stringify(answer));
      assert.deepEqual([await state(old), (await w.standing(old.instruction))!.state], [{ ended: false, started: false }, "requires_capture"]);
      const other = await heldPayment(w, worker, "Not withdrawn");
      await w.db.query(MIGRATION);
      assert.equal(await functions(), installed);
      assert.deepEqual([await state(old), await state(other)], [{ ended: true, started: false }, { ended: false, started: false }], "installing it ends what was withdrawn, and nothing else");
      await refused(ROLLBACK, /Unreleased Trail fare holds: 1 payment/);
      assert.deepEqual(await worker.call("sweep"), { tried: 1, released: 1, taken: 0, waiting: 0 });
      // A process from before 4395 can still be confirming one while it is installed: the permission stands, and nobody is asking for a release.
      const during = await heldPayment(w, worker, "Withdrawn during");
      processor.provider.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
      assert.equal((await during.ask("withdraw_payment", worker)).confirmed, true);
      await w.all("UPDATE public.trail_fare_instructions SET withdrawn_at=NULL WHERE id=$1", [during.instruction]);
      assert.equal(await check(), "Not ready: 1 payment(s) were withdrawn and their permission still stands");
      await refused(ROLLBACK, /Unreleased Trail fare holds: 1 payment/);
      assert.deepEqual([await worker.call("sweep"), await state(during)], [{ tried: 1, released: 1, taken: 0, waiting: 0 }, { ended: true, started: false }], "the sweep ends those too");
      // A capture on its way stops the rollback, as it stops the preflight.
      const gone = await w.worker(), late = w.stall("capturePaymentIntent"), slow = other.act("capture", gone);
      slow.catch(() => {});
      await late.arrived; late.release("never sent");
      await assert.rejects(slow, WorkerGone);
      assert.match(await check(), /Not ready: 1 /);
      await refused(ROLLBACK, /4395 rollback: Unresolved Trail fare captures: 1/);
      assert.deepEqual([await other.act("request_cancel", worker), await check()], [{ state: "canceled" }, "ready"]);
      await w.db.query(ROLLBACK); await w.db.query(FENCE_ROLLBACK);
      await refused(MIGRATION, /PRECONDITION FAILED \(4395\).*is not the definition 4385 or 4285 left/);
    } finally { await w.close(); processor.close(); }
  });

  it("K43 4395 does not come off while a withdrawal is paused or a payment waits to be settled; afterwards it does, and what it kept is read again", async () => {
    const processor = openProcessor(), w = await paidChangeWorld({ processor: processor.provider });
    try {
      const hadOperatorHold = await w.one<boolean>("SELECT to_regprocedure('public.account_trail_payment_needs_operator(uuid)') IS NOT NULL");
      const hadDeletion = await removeDeletionDependency(w, PREFLIGHT, ROLLBACK);
      const worker = await w.worker(), rows = () => w.all("SELECT * FROM public.trail_fare_instructions ORDER BY id"), functions = () => w.one<string>(FUNCTIONS), installed = await functions();
      const check = () => w.db.query(PREFLIGHT).then(() => "ready", async (e: Error) => { await w.db.query("ROLLBACK"); return e.message; });
      const refused = async (why: RegExp) => {
        const was = [await functions(), await rows()];
        try { await assert.rejects(w.db.query(ROLLBACK), why); } finally { await w.db.query("ROLLBACK"); }
        assert.deepEqual([await functions(), await rows()], was);
      };
      const trip = await w.newTrip(), day = await w.day("Unsettled", { currency: "USD", hour: 1, budget: 9000, crew: ["ana", "ben"], trip }), booking = await day.offer({ shares: { ana: 600, ben: 600 } });
      await booking.share({ ana: 9000, ben: 9000 }); await booking.agree(); booking.confirm("unsettled");
      const ids = { ana: await w.authorize(worker, booking, "ana"), ben: await w.authorize(worker, booking, "ben") };
      const act = (who: "ana" | "ben", action: string) => worker.call("decide", booking.scope(who), { action, instruction: ids[who] });
      assert.deepEqual([await act("ana", "place_hold"), await act("ben", "place_hold"), await act("ana", "capture"), await act("ben", "withdraw")], [{ state: "held" }, { state: "held" }, { state: "captured" }, { error: "withdrawal_paused" }]);
      await refused(/4395 rollback: Unresolved Trail fare withdrawals: 1/);
      assert.match(await check(), /^Not ready: 1 /);
      assert.equal((await worker.call("closeCase", w.id.admin, ids.ana, "CASE-43")).error, "conflict", "not while he waits for it");
      assert.deepEqual(await worker.call("operator", w.id.admin, ids.ben, "CASE-43"), { state: "canceled" });
      await refused(/4395 rollback: Unresolved Trail fare cases: 1/);
      assert.equal(await check(), "Not ready: 1 payment(s) were taken and wait to be settled");
      assert.deepEqual([await worker.call("closeCase", w.id.admin, ids.ana, "CASE-43"), await worker.call("closeCase", w.id.admin, ids.ana, "CASE-44"), await check()], [{ closed: true }, { error: "already_closed", case: "CASE-43" }, "ready"]);
      const kept = await rows();
      assert.equal((kept as any[]).find((r) => r.id === ids.ana).case_closed_ref, "CASE-43", "the first case stays on record");
      await w.db.query(ROLLBACK);
      assert.notEqual(await functions(), installed);
      assert.deepEqual(await rows(), kept, "no row changes");
      // As an installation from before the owner's rules of 2026-12-22 left it.
      await w.all("UPDATE public.trail_fare_instructions SET activity='{\"is\":\"older\",\"departs\":null}' WHERE id=$1", [ids.ben]);
      await w.db.query(MIGRATION);
      assert.deepEqual([await functions(), await rows(), (await worker.call("open")).payments, await check()], [installed, kept, [], "ready"], "and it reads them again");
      if (hadDeletion) {
        await w.db.query(read("../../migrations/4403_account_deletion_open_ends.sql"));
        if (hadOperatorHold) {
          await w.db.query(read("../../migrations/4411_trail_payment_operator_hold.sql"));
          assert.equal(await w.one<boolean>("SELECT public.account_trail_payment_needs_operator('00000000-0000-4000-8000-000000000001')"), false);
        }
        assert.equal(await w.one<boolean>("SELECT public.account_trail_payment_open('00000000-0000-4000-8000-000000000001')"), false);
      }
    } finally { await w.close(); processor.close(); }
  });

  it("K51 4395 does not come off while a refund may never have been sent: the sweep or an operator ends that, and coming back it goes on where it was", async () => {
    const processor = openProcessor(), w = await paidChangeWorld({ processor: processor.provider });
    try {
      await removeDeletionDependency(w, PREFLIGHT, ROLLBACK);
      const worker = await w.worker(), functions = () => w.one<string>(FUNCTIONS), asked = () => w.all<any>("SELECT * FROM public.trail_fare_credit_requests ORDER BY instruction");
      const check = () => w.db.query(PREFLIGHT).then(() => "ready", async (e: Error) => { await w.db.query("ROLLBACK"); return e.message; });
      const refused = async (why: RegExp, says: string) => {
        const was = [await functions(), await asked()];
        try { await assert.rejects(w.db.query(ROLLBACK), why); } finally { await w.db.query("ROLLBACK"); }
        assert.deepEqual([await functions(), await asked(), await check()], [...was, says]);
      };
      const older = () => w.all("UPDATE public.trail_fare_credit_requests SET asked_at=asked_at-interval '2 hours',tried_at=NULL");
      const p = await heldPayment(w, worker, "Lost"); assert.deepEqual([await p.act("capture", worker), await check()], [{ state: "captured" }, "ready"]);
      p.booking.credit("lost", "ben", 1200); w.loseReply("refundPayment", "before");
      await assert.rejects((await w.worker()).call("decide", p.booking.scope("ben"), { action: "request_refund", instruction: p.instruction, token: (await p.row(worker)).refund_offer.token }), WorkerGone);
      await refused(/4395 rollback: Unanswered Trail fare refunds: 1 refund/, "Not ready: 1 refund(s) were asked for and may never have been sent");
      assert.equal((await worker.call("closeCase", w.id.admin, p.instruction, "CASE-50")).error, "refund_waiting", "the sweep has an hour first");
      await older();
      await refused(/4395 rollback: Unresolved Trail fare cases: 1/, "Not ready: 1 payment(s) were taken and wait to be settled");
      assert.deepEqual(await worker.call("closeCase", w.id.admin, p.instruction, "CASE-50"), { closed: true });
      // Closing sends no money, and without 4395 nobody would find out that it still has to go back.
      await refused(/4395 rollback: Trail fares still to be returned: money of 1 payment/, "Not ready: money of 1 payment(s) still has to go back");
      const paidBack = await worker.call("byHand", w.id.admin, p.instruction, { entry: randomUUID(), case: "CASE-50", amount_minor: 1200 }); assert.deepEqual([paidBack.owed, await check()], [0, "ready"]);
      // 4411 asks these functions as well, and it could be forgotten once 4403 is off.
      await w.db.query("CREATE FUNCTION public.account_trail_payment_needs_operator(p_user uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false'");
      await refused(/4395 rollback: 4411 is installed/, "Not ready: 4411 is installed and still needs trail_fare_open_case(uuid)");
      await w.db.query("DROP FUNCTION public.account_trail_payment_needs_operator(uuid)");
      const [installed, kept] = [await functions(), await asked()];
      assert.deepEqual([kept[0].no_effect_event, kept[0].closed_ref, kept[0].operation], ["closed:CASE-50", "CASE-50", null], "closing says that this one is not sent any more");
      await w.db.query(ROLLBACK); assert.notEqual(await functions(), installed); assert.deepEqual(await asked(), kept, "no refund changes");
      assert.equal(await w.one("SELECT to_regprocedure('public.trail_fare_late_credit(uuid,text,jsonb,jsonb)') IS NOT NULL"), true, "somebody has to hear how it ended");
      await w.db.query(MIGRATION); assert.deepEqual([await functions(), await asked(), (await worker.call("open")).payments, (await worker.call("find", "CASE-50")).payments.map((x: any) => [x.case_open, x.return_owed, x.returned_outside]), await check()], [installed, kept, [], [[false, 0, 1200]], "ready"], "a closed case stays closed, and what was recorded counts again");
      await older(); await worker.call("tick"); await w.deliver(worker);
      assert.deepEqual([(await w.standing(p.instruction))!.refunded, processor.provider.id, await check()], [0, "fake", "ready"], "and what was closed is not sent after all");
    } finally { await w.close(); processor.close(); }
  });
  it("K53e 4395 comes off when nothing has to go back any more: it keeps what operators recorded, and nothing is refunded on those payments until it is back", async () => {
    const processor = openProcessor(), w = await paidChangeWorld({ processor: processor.provider }), said: string[] = [];
    try {
      await removeDeletionDependency(w, PREFLIGHT, ROLLBACK);
      const worker = await w.worker(), functions = () => w.one<string>(FUNCTIONS), kept = () => w.all<any>("SELECT * FROM public.trail_fare_outside_returns ORDER BY id");
      const check = () => w.db.query(PREFLIGHT).then(() => "ready", async (e: Error) => { await w.db.query("ROLLBACK"); return e.message; });
      type P = Awaited<ReturnType<typeof heldPayment>>;
      const paid = async (name: string) => { const p = await heldPayment(w, worker, name); assert.deepEqual(await p.act("capture", worker), { state: "captured" }); return p; };
      const enter = (p: P, minor: number, ref: string, credit?: string) => worker.call("byHand", w.id.admin, p.instruction, { entry: randomUUID(), case: ref, amount_minor: minor, credit });
      const credited = (p: P, ref: string, minor: number) => { p.booking.credit(ref, "ben", minor); return p.row(worker).then((r: any) => r.refund_offer?.amount_minor ?? null); };
      const takes = async (p: P) => worker.call("decide", p.booking.scope("ben"), { action: "request_refund", instruction: p.instruction, token: rankingDigest(p.booking.credited("ben")) });
      const triggers = () => w.one<number>("SELECT count(*)::int FROM pg_trigger WHERE tgname='refuse_refund_after_operator'");
      const p = await paid("By hand"), wrong = await enter(p, 1000, "CASE-82"); await worker.call("correct", w.id.admin, wrong.entry, "CASE-83"); await enter(p, 400, "CASE-84");
      assert.deepEqual([await credited(p, "left-801", 801), await credited(p, "left-800", 800)], [null, null], "both wait until the operator said that nothing went back for them");
      const [more, exact] = (await worker.call("find", p.instruction)).payments[0].refunds.map((r: any) => r.credit);
      assert.deepEqual([(await enter(p, 0, "CASE-85", exact)).owed, (await enter(p, 0, "CASE-85", more)).owed, await p.row(worker).then((r: any) => r.refund_offer?.amount_minor)], [800, 800, 800]);
      // Offered to the payer and not taken yet. Without 4395 nobody could tell that from money that was sent by hand.
      const was = await functions();
      try { await assert.rejects(w.db.query(ROLLBACK), /4395 rollback: Trail fares still to be returned: money of 1 payment/); } finally { await w.db.query("ROLLBACK"); }
      assert.deepEqual([await functions(), await check()], [was, "Not ready: money of 1 payment(s) still has to go back"]);
      assert.ok(await takes(p)); await w.deliver(worker); assert.deepEqual([(await w.standing(p.instruction))!.refunded, await check()], [800, "ready"]);
      // One of which a part was sent by hand, one whose only entry was wrong, one whose case was closed, and one that no operator ever touched.
      const part = await paid("Part"), mistaken = await paid("Mistaken"), closed = await paid("Closed"), plain = await paid("Plain");
      await enter(part, 400, "CASE-86"); await worker.call("correct", w.id.admin, (await enter(mistaken, 400, "CASE-87")).entry, "CASE-87"); assert.match(await check(), /1 payment\(s\) were taken and wait to be settled/);
      for (const one of [mistaken, closed]) await w.all("UPDATE public.trail_fare_instructions SET case_closed_at=now(),case_closed_by=$2,case_closed_ref='CASE-88',case_closed_for=public.trail_fare_to_settle(id),case_by_hand=0 WHERE id=$1", [one.instruction, w.id.admin]);
      const [installed, had] = [await functions(), await kept()]; assert.deepEqual([had.length, await check(), await triggers()], [6, "ready", 0]);
      w.db.on("notice", (n: any) => said.push(n.message));
      await w.db.query(ROLLBACK);
      assert.deepEqual([said.filter((x) => /settled by an operator/.test(x)).map((x) => x.match(/: (\d+) payment/)![1]), await kept(), await triggers()], [["4"], had, 1]);
      for (const [one, ref] of [[part, "part"], [mistaken, "mistaken"], [closed, "closed"]] as const) {
        one.booking.credit(ref, "ben", 500); await assert.rejects(takes(one), /Trips storage unavailable/, ref);
      }
      plain.booking.credit("plain", "ben", 500); assert.ok(await takes(plain)); await w.deliver(worker);
      assert.deepEqual(await Promise.all([part, mistaken, closed, plain].map(async (one) => (await w.standing(one.instruction))!.refunded)), [0, 0, 0, 500], "whoever paid without an operator still gets a refund");
      await w.db.query(MIGRATION);
      assert.deepEqual([await functions(), await kept(), await triggers(), (await part.row(worker)).refund_offer, (await worker.call("find", part.instruction)).payments[0].refunds.map((r: any) => r.state)], [installed, had, 0, null, ["held"]], "and an operator is asked about the credit");
    } finally { await w.close(); processor.close(); }
  });
});

/** Orders nobody thought of, with cancellations, operators, sweeps and lost replies among them. The seed is fixed; the two variables look elsewhere. */
const SEED = Number(process.env["TRAIL_SCHEDULE_SEED"] ?? 4395), RUNS = Number(process.env["TRAIL_SCHEDULE_RUNS"] ?? 25);
describe("generated cancellations", { skip: !HAVE_DB }, () => {
  it("K17 nothing is called cancelled or released and then taken or held, and the payer alone can settle every one", async () => {
    const processor = openProcessor(), w = await paidChangeWorld({ processor: processor.provider });
    try {
      const run = scheduleRunner(w, processor, { fenced: true, settledBy: "the payer" }), seen: Array<{ schedule: Schedule; log: string[] }> = [];
      const result = await fc.check(fc.asyncProperty(cancellations, async (s) => { seen.push({ schedule: s, log: await run(s) }); }), { seed: SEED, numRuns: RUNS });
      w.evidence("K17-schedules", { seed: SEED, runs: result.numRuns, failed: result.failed, path: result.counterexamplePath, counterexample: result.counterexample, seen });
      assert.ok(!result.failed, `${fc.defaultReportMessage(result) ?? ""}\n${String(result.errorInstance)}`);
      assert.equal(result.numRuns, RUNS);
      // A generator that stops reaching these would pass without testing anything.
      for (const [what, line] of [["asks while a capture is unresolved", /asks to cancel, unresolved/], ["confirms a cancellation", /asks to cancel.*"state":"canceled"/], ["loses a cancellation", /cancellation's worker is gone/], ["sweeps something", /sweep: .*"released":1/]] as const) {
        const met = seen.filter(({ log }) => log.some((l) => line.test(l))).length;
        assert.ok(met * 10 >= RUNS, `only ${met} of ${RUNS} schedules ${what}`);
      }
    } finally { await w.close(); processor.close(); }
  });
});
