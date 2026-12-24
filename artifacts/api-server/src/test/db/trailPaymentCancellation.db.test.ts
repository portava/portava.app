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
import { after, beforeEach, describe, it } from "node:test";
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
  // Each scenario owns all of its trips. Bound the number of unrelated, intentionally
  // unresolved cases that later operator-list reads and background sweeps must scan.
  let batch = 0;
  let active = false;
  const closeBatch = async () => {
    if (!active) return;
    active = false;
    try { await w.close(); } finally { processor.close(); }
  };
  beforeEach(async () => {
    if (active && batch < 8) { batch++; return; }
    await closeBatch();
    processor = openProcessor();
    try { w = await paidChangeWorld({ processor: processor.provider }); }
    catch (error) { processor.close(); throw error; }
    active = true;
    batch = 1;
    [worker, other] = [await w.worker(), await w.worker()];
  });
  after(closeBatch);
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
    assert.equal((await other.call("byHand", w.id.admin, p.instruction, { entry: randomUUID(), case: "CASE-NOTHING", amount_minor: 0, credit: p.booking.credited(who)!.credit })).error, undefined, "nothing is offered, and no credit is held either");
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
  /** The next run of the sweep takes no other refund: one that an earlier case left without an answer is due again after half a minute, and could be the one that is held up. */
  const alone = (id: string) => w.all("UPDATE public.trail_fare_credit_requests SET tried_at=statement_timestamp() WHERE instruction<>$1 AND operation IS NULL AND no_effect_event IS NULL", [id]);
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
  it("K47 after worker loss, look up the request and send only if the processor never received it", async () => {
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
      const sent = await refundsSent(id);
      assert.equal(sent.length, 1, when + " worker loss must result in exactly one processor send");
      await triesAgain(id); await other.call("tick");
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
        await alone(id); held = w.stall("refundPayment"); late = worker.call("tick"); await held.arrived;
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
      const key = await w.one<string>("SELECT command_key FROM public.trail_fare_credit_requests WHERE instruction=$1", [id]);
      assert.ok(key);
      if (how === "on its way") {
        w.processor.control.script.rejectNextFareRefund();
        await alone(id);
        held = w.stall("refundPayment", key);
        late = worker.call("tick");
      }
      try {
        if (held) { await held.arrived; await stopped(id); }
        assert.deepEqual([how, await other.call("closeCase", w.id.admin, id, "CASE-56"), await refusal(id), await stands(f, "ana"), await f.why("ben")], [how, { closed: true }, "closed:CASE-56", { open: false, owed: 600 }, "share_unsettled"]);
      } finally {
        held?.release();
        if (late) await late;
      }
      // The sweep may return on its own deadline before the released operation
      // reaches the journal. Never drain webhooks until this command was recorded.
      const recorded = () => w.operations.some(o => o.method === "refundPayment" && o.key === key);
      for (let i = 0; !recorded() && i < 200; i++) await new Promise(done => setTimeout(done, 25));
      assert.ok(recorded(), "the processor recorded the failed refund before delivery");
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
  /** The same, for one refund or credit, or, with null, for something else. `left`: the money had left already. */
  const sends = (f: Fare, who: Two, minor: number, ref: string, credit: string | null, left = false, entry: string = randomUUID()) => other.call("byHand", w.id.admin, f.ids[who], { entry, case: ref, amount_minor: minor, credit, already_sent: left });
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
    assert.deepEqual([await byHand(f, "ana", 600, "CASE-60", entry), await sends(f, "ana", 600, "CASE-60", (await named(f, "ana"))[0]!, false, entry)], [{ error: "which_credit" }, { entry, owed: 0 }]);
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
    assert.deepEqual([await g.back("ben", 700), await stands(g, "ben"), (await sends(g, "ben", 500, "CASE-90", (await named(g, "ben"))[0]!)).owed, await stands(g, "ben")], ["partially_refunded", { open: true, owed: 500 }, 0, null]);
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
    assert.deepEqual([await byHand(f, "ben", 400, "CASE-64"), (await sends(f, "ben", 400, "CASE-64", null)).owed], [{ error: "which_credit" }, 0], "not for the refund that went through");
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
    assert.deepEqual([(await w.standing(k.id))!.refunded, await refundsBooked(k.id), await sends(k.f, "ana", 300, "CASE-92", (await named(k.f, "ana"))[0]!), (await sends(k.f, "ana", 300, "CASE-92", (await named(k.f, "ana"))[1]!)).owed], [300, 0, { error: "unclear" }, 0], "the first one shows at the processor and is not booked yet, and the second was released after that");
    await w.deliver(other); assert.deepEqual([(await w.standing(k.id))!.refunded, await refundsBooked(k.id), await stands(k.f, "ana")], [300, 1, null]);
    // Nor when the entry for it was wrong, and other money was sent by hand later.
    const m = await lostAndClosed("CASE-93", "after", 300), wrong = await byHand(m.f, "ana", 100, "CASE-93");
    await other.call("correct", w.id.admin, wrong.entry, "CASE-94"); await w.deliver(other);
    assert.deepEqual([(await sends(m.f, "ana", 100, "CASE-95", null)).owed, (await w.standing(m.id))!.refunded, await stands(m.f, "ana")], [0, 300, null]);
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
    assert.deepEqual([(await sends(f, "ana", 600, "CASE-100", "late-100")).owed, await f.listed("ana"), (await f.row("ana")).refund_offer, await asksFor(f, "ana")], [0, null, null, null]);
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
    assert.deepEqual([(await sends(f, "ana", 200, "CASE-103", "late-103")).owed, await heldNow(f, "ana"), await asksFor(f, "ana"), await byHand(f, "ana", 0, "CASE-103")], [400, [false, true, true, 400], null, { error: "conflict" }]);
    assert.deepEqual([(await byHand(f, "ana", 400, "CASE-104")).owed, await f.listed("ana"), await asksFor(f, "ana")], [0, null, null]);
    // The credit is for exactly what went back by hand: it is that money.
    const g = await paidAndClosed("CASE-105"); g.f.booking.credit("late-105", "ana", 300); await g.f.row("ana");
    assert.deepEqual([(await sends(g.f, "ana", 300, "CASE-105", "late-105")).owed, await g.f.listed("ana"), (await g.f.row("ana")).refund_offer, await asksFor(g.f, "ana")], [0, null, null, null]);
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
    assert.deepEqual([(await sends(l.f, "ana", 600, "CASE-119", "late-119")).owed, (await l.f.row("ana")).refund_offer, await asksFor(l.f, "ana"), await l.f.listed("ana")], [0, null, null, null]);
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
    assert.deepEqual([(await w.standing(d.id))!.refunded, (await sends(d.f, "ana", 100, "CASE-121", null)).owed, await d.f.listed("ana")], [300, 0, null]);
    // The carrier states one credit in place of another. Both are on record, and no more is owed than what is left of the charge.
    const r = await paidAndClosed("CASE-117"); for (const [ref, minor] of [["first-117", 600], ["instead-117", 500]] as const) { r.f.booking.credit(ref, "ana", minor); await r.f.row("ana"); }
    assert.deepEqual([await heldNow(r.f, "ana"), (await byHand(r.f, "ana", 601, "CASE-117")).error, (await sends(r.f, "ana", 500, "CASE-117", "instead-117")).owed], [[true, false, true, 600], "too_much", 100]);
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
    const row = await f.listed("ben"); assert.deepEqual([row.return_owed, row.refund_refused, row.refunds], [500, true, [{ credit: a, amount: 500, state: "refused", sent: 0, owes: 500, same_as: null, asks: null, guess: false }, { credit: b, amount: 500, state: "done", sent: 0, owes: 0, same_as: null, asks: null, guess: false }]]);
    for (const [one, two] of [[a, a], [a, "nothing"], ["nothing", b]]) assert.deepEqual(await instead(one!, two!, "CASE-150"), { error: "conflict" }, `${one} ${two}`);
    assert.deepEqual([await instead(a, b, "no"), await instead(a, b, "CASE-150", randomUUID(), randomUUID())], [{ error: "invalid" }, { error: "not_found" }]);
    const entry = randomUUID(); for (const same of [entry, entry, randomUUID()]) assert.deepEqual(await instead(a, b, "CASE-150", same), { entry, owed: 0 });
    assert.deepEqual([await stands(f, "ben"), (await found(id))[0].refunds[0].state, (await found(id))[0].returned_outside, (await found(id))[0].left], [null, "replaced", 0, 700], "nothing was sent by hand");
    assert.deepEqual((await other.call("returns", null)).returns.filter((x: any) => x.instruction === id).map((x: any) => [x.entry, x.amount, x.answer, x.credit, x.same_as]), [[entry, 0, "same", a, b]]);
    // One later refund stands for one refused one, and a smaller one only when somebody says so.
    await refusedRefund(f, "ben", 500); const c = (await credits())[2]!.credit; assert.deepEqual([await instead(c, b, "CASE-151"), await stands(f, "ben")], [{ error: "smaller" }, { open: true, owed: 500 }]);
    assert.equal(await f.back("ben", 200), "partially_refunded"); const d = (await credits())[3]!.credit; assert.deepEqual(await instead(c, d, "CASE-151"), { error: "smaller" });
    // It was wrong.
    assert.deepEqual(await other.call("correct", w.id.admin, entry, "CASE-152"), { corrected: true, owed: 500, leaving: false }); assert.deepEqual((await f.listed("ben")).refunds.map((x: any) => x.state), ["refused", "done", "refused", "done"]);
    // It answers no held credit, and the replaced refund that goes through after all is money that went back twice.
    const g = await lostAndClosed("CASE-153", "after", 300); g.f.booking.credit("anew-153", "ana", 300); await g.f.row("ana"); await nought(g.f, "ana", "anew-153", "CASE-153"); assert.ok(await asksFor(g.f, "ana"));
    const [e, h] = (await w.all<any>("SELECT credit FROM public.trail_fare_credit_requests WHERE instruction=$1 ORDER BY asked_at", [g.id])).map((x) => x.credit);
    assert.ok((await instead(e, h, "CASE-153", randomUUID(), g.id)).entry); g.f.booking.credit("third-153", "ana", 100); await g.f.row("ana"); assert.deepEqual((await found(g.id))[0].refunds.map((x: any) => x.state), ["replaced", "accepted", "held"]);
    await w.deliver(other); assert.deepEqual([(await w.standing(g.id))!.refunded, (await g.f.listed("ana")).returned_twice], [600, true]);
  });
  it("K63 what the payer's bank returned is not owed any more, once an operator said that it was this money", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 1200); await bankSays(id, "dispute-160", "lost", 300);
    assert.deepEqual([await stands(f, "ben"), (await f.listed("ben")).left, (await f.listed("ben")).bank_returned], [{ open: true, owed: 900 }, 900, 300]);
    assert.deepEqual([await byHand(f, "ben", 901, "CASE-160"), await byHand(f, "ben", 900, "CASE-160"), (await sameMoney(id, (await named(f, "ben"))[0]!, null, "CASE-160")).owed], [{ error: "too_much" }, { error: "unclear" }, 900]);
    assert.deepEqual([(await byHand(f, "ben", 900, "CASE-160")).owed, await stands(f, "ben")], [0, null]);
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
    await reports(500, -4); assert.equal(await f.listed("ana"), null); await reports(0, -3); assert.equal((await f.listed("ana"))?.refund_undone, true, "once more, so that is another case");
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
      assert.equal((await sends(f, "ben", 500, "CASE-200", (await named(f, "ben"))[0]!)).owed, 500);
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
    const [, late, held] = await named(f, "ben"), row = await f.listed("ben");
    assert.deepEqual([row.refund_after_close, row.with_processor, row.by_hand, await nought(f, "ben", held!, "CASE-205"), await byHand(f, "ben", 500, "CASE-205")], [true, 500, 1, { error: "refund_waiting" }, { error: "refund_waiting" }], "what is with the processor is not to be sent as well, although somebody had promised it");
    await closes(id, "CASE-205", 0, row.seen); const closed = await f.listed("ben"); assert.deepEqual([closed?.case_open, closed?.with_processor, (await f.row("ben")).refund_offer], [false, 500, null], "closing it does not make it go away");
    // The money had left already.
    assert.ok((await sends(f, "ben", 500, "CASE-205", late!, true)).entry); assert.equal((await found(id))[0].returned_outside, 500);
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
  it("K66i a credit cannot be taken when money was sent by hand for it, or for one that is the same money, whichever way round that is said", async () => {
    for (const first of [true, false]) { // 500 were sent for the refused refund, and the credit is the same money.
      const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); const [a] = await named(f, "ben"); await sends(f, "ben", 500, "CASE-223", a!);
      f.booking.credit(`same-${first}`, "ben", 500); await f.row("ben"); const [, b] = await named(f, "ben");
      assert.deepEqual([(await (first ? sameMoney(id, a!, b!, "CASE-223") : sameMoney(id, b!, a!, "CASE-223"))).owed, (await f.row("ben")).refund_offer, await asksFor(f, "ben"), await f.listed("ben")], [0, null, null, null]);
    }
    // Only a part of it was sent.
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 500); await byHand(g.f, "ben", 1, "CASE-224"); g.f.booking.credit("same-224", "ben", 500); await g.f.row("ben"); const [c, d] = await named(g.f, "ben");
    assert.deepEqual([(await sameMoney(g.id, c!, d!, "CASE-224")).owed, (await found(g.id))[0].by_hand, (await g.f.row("ben")).refund_offer, await asksFor(g.f, "ben")], [499, 499, null, null], "the rest goes back by hand as well");
    // The carrier changed a credit for which money had been sent.
    const h = await paidBy("ben"); await byHand(h.f, "ben", 1, "CASE-225"); h.f.booking.credit("raised-225", "ben", 500); await h.f.row("ben"); const [e] = await named(h.f, "ben");
    await other.call("byHand", w.id.admin, h.id, { entry: randomUUID(), case: "CASE-226", amount_minor: 400, credit: e });
    await w.all("UPDATE public.trail_fare_instructions SET held_credits=jsonb_set(held_credits,ARRAY[$2,'amount_minor'],'400') WHERE id=$1", [h.id, e]); await h.f.row("ben");
    assert.deepEqual([(await money(h.f, "ben")).states, await nought(h.f, "ben", e!, "CASE-227"), (await h.f.row("ben")).refund_offer], ["short", { error: "conflict" }, null], "all of it would go back on top");
    assert.deepEqual([await sends(h.f, "ben", 101, "CASE-227", e!), (await sends(h.f, "ben", 100, "CASE-227", e!)).owed], [{ error: "not_owed" }, 0]);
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
    const { f, id } = await paidBy("ben"), maybe = async (g = f) => (await g.listed("ben")).maybe_replaced; await refusedRefund(f, "ben", 500); assert.deepEqual(await maybe(), []); await refusedRefund(f, "ben", 200); assert.deepEqual(await maybe(), [(await named(f, "ben"))[0]], "also one that was refused");
    assert.equal(await f.back("ben", 600), "partially_refunded"); const [a, c, b] = await named(f, "ben"); assert.deepEqual([await maybe(), (await f.listed("ben")).by_hand], [[a, c], 600]);
    await sameMoney(id, a!, b!, "CASE-218"); assert.deepEqual([await maybe(), (await f.listed("ben")).by_hand], [[c], 200], "it can be the same money as both: the carrier may have stated one amount for all"); await nought(f, "ben", c!, "CASE-218"); assert.deepEqual([await maybe(), (await f.listed("ben")).by_hand], [[], 200]);
    // Not one that came before. A smaller one as well: the carrier may have stated a wrong amount first.
    const g = await paidBy("ben"); await g.f.back("ben", 300); await refusedRefund(g.f, "ben", 200); assert.deepEqual(await maybe(g.f), []); await g.f.back("ben", 100); assert.deepEqual(await maybe(g.f), [(await named(g.f, "ben"))[1]]);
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
    assert.deepEqual([await money(f, "ben"), (await f.listed("ben")).case_open, (await f.row("ben")).refund_offer, await asksFor(f, "ben")], [{ owed: 300, by_hand: 0, payer: 0, way: 0, states: "held" }, true, null, null], "an operator is asked whether that was this money");
    assert.deepEqual([(await nought(f, "ben", credit!, "CASE-231")).owed, await money(f, "ben"), await asksFor(f, "ben")], [300, { owed: 300, by_hand: 300, payer: 0, way: 0, states: "short" }, null], "it was not, and only 300 are left");
    const g = await paidBy("ben"); w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(g.f, "ben", 500, await w.worker()), WorkerGone); await triesAgain(g.id); await stopped(g.id); await closes(g.id, "CASE-232");
    g.f.booking.credit("other-232", "ben", 100); await g.f.row("ben"); const [, more] = await named(g.f, "ben"); await nought(g.f, "ben", more!, "CASE-232"); assert.equal((await g.f.row("ben")).refund_offer?.amount_minor, 100);
    await w.all("UPDATE public.trail_fare_credit_requests SET operation='late-232' WHERE instruction=$1", [g.id]);
    assert.deepEqual([await money(g.f, "ben"), (await g.f.row("ben")).refund_offer, await asksFor(g.f, "ben")], [{ owed: 600, by_hand: 100, payer: 0, way: 500, states: "accepted_after_close short" }, null, null], "it may be the same money");
  });
  it("K66o money that was sent for a refund is found again through every refund and credit that stands for it", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); await refusedRefund(f, "ben", 500); const [a, b] = await named(f, "ben");
    await other.call("byHand", w.id.admin, id, { entry: randomUUID(), case: "CASE-233", amount_minor: 500, credit: a }); assert.equal((await sameMoney(id, a!, b!, "CASE-233")).owed, 0);
    f.booking.credit("third-233", "ben", 500); await f.row("ben"); const [, , c] = await named(f, "ben");
    assert.deepEqual([(await sameMoney(id, b!, c!, "CASE-233")).owed, (await f.row("ben")).refund_offer, await asksFor(f, "ben"), await f.listed("ben")], [0, null, null, null]);
  });
  it("K66p the carrier states the same money a third time: it is the same as the one before it, and that never leads back to itself", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); assert.equal((await byHand(f, "ben", 500, "CASE-238")).owed, 0);
    const again = async (ref: string) => { f.booking.credit(ref, "ben", 500); await f.row("ben"); return (await named(f, "ben")).at(-1)!; };
    const [a] = await named(f, "ben"), b = await again("second-238"); assert.equal((await sameMoney(id, b, a!, "CASE-238")).owed, 0); const c = await again("third-238");
    assert.deepEqual([await sameMoney(id, c, a!, "CASE-238"), await sameMoney(id, c, null, "CASE-238"), await sameMoney(id, a!, b, "CASE-238")], [{ error: "smaller" }, { error: "conflict" }, { error: "conflict" }], "500 stand for one of them, and the first stands for the second already");
    assert.deepEqual([(await sameMoney(id, c, b, "CASE-238")).owed, (await money(f, "ben")).states, await f.listed("ben"), (await f.row("ben")).refund_offer, await asksFor(f, "ben")], [0, "refused replaced replaced", null, null, null]);
    // The second was new money after all. What was the same as it still is, and is not given by itself.
    const wrong = (await w.one<string>("SELECT id FROM public.trail_fare_outside_returns WHERE instruction=$1 AND credit=$2", [id, b]))!; await other.call("correct", w.id.admin, wrong, "CASE-239"); await nought(f, "ben", b, "CASE-239");
    assert.deepEqual([await money(f, "ben"), await sameMoney(id, b, c, "CASE-239")], [{ owed: 500, by_hand: 500, payer: 0, way: 0, states: "refused short replaced" }, { error: "conflict" }], "the carrier states the third one now, so the second goes back by hand");
    // Money was sent for one of them, and the last one stands for all: what is missing goes back by hand.
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 400); await refusedRefund(g.f, "ben", 400); const [x, y] = await named(g.f, "ben"); await sameMoney(g.id, x!, y!, "CASE-240"); await sends(g.f, "ben", 1, "CASE-240", x!);
    g.f.booking.credit("last-240", "ben", 400); await g.f.row("ben"); const [, , z] = await named(g.f, "ben"); assert.deepEqual([(await sameMoney(g.id, y!, z!, "CASE-240")).owed, await money(g.f, "ben"), await asksFor(g.f, "ben")], [399, { owed: 399, by_hand: 399, payer: 0, way: 0, states: "replaced replaced short" }, null]);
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
    // What is promised is for the credit that waits for an answer. The refund that went back by hand is no case again.
    const k = await paidBy("ben"); await refusedRefund(k.f, "ben", 500); await byHand(k.f, "ben", 500, "CASE-242"); k.f.booking.credit("more-242", "ben", 300); await k.f.row("ben");
    assert.deepEqual([(await k.f.listed("ben")).refund_refused, await closes(k.id, "CASE-242", 300), (await k.f.listed("ben")).refund_refused, (await k.f.listed("ben")).by_hand, (await k.f.listed("ben")).case_open], [false, { closed: true }, false, 300, false]);
  });
  it("K66r what is booked counts although the report does not show it: nobody can send or take it once more", async () => {
    const booked = async (id: string, operation: string, minor: number) => assert.equal(await w.one("SELECT public.trail_fare_posted($1,'fake',jsonb_build_object('intentRef',$2::text,'chargeModel','platform','recipientRef',NULL),$3)",
      [id, (await intentOf(id)).intentRef, { operation, kind: "refund", minor, currency: "USD", journal_key: "0".repeat(64) }]), true);
    const { f, id } = await paidBy("ben"); await booked(id, "seen-236", 800); assert.deepEqual([(await w.standing(id))!.refunded, (await found(id))[0].left, await byHand(f, "ben", 401, "CASE-236"), (await byHand(f, "ben", 400, "CASE-236")).entry !== undefined], [0, 400, { error: "too_much" }, true]);
    // The processor took a refund back, and it is still in the books. 600 went back by hand, so another 600 would be more than was taken.
    const g = await paidBy("ben"); await reports(g.id, 300, 1); await booked(g.id, "back-237", 300); await reports(g.id, 0, 2); await byHand(g.f, "ben", 600, "CASE-237"); g.f.booking.credit("more-237", "ben", 600); await g.f.row("ben");
    const [credit] = await named(g.f, "ben"); await nought(g.f, "ben", credit!, "CASE-237"); assert.deepEqual([await money(g.f, "ben"), (await g.f.row("ben")).refund_offer, await asksFor(g.f, "ben")], [{ owed: 600, by_hand: 600, payer: 0, way: 0, states: "short" }, null, null], "the payer cannot take it, so an operator has to send it");
    assert.deepEqual(await other.call("byHand", w.id.admin, g.id, { entry: randomUUID(), case: "CASE-243", amount_minor: 100, credit: "unknown" }), { error: "conflict" }, "money is for a refund that there is");
  });
  it("K66s what an operator says about a refund is refused while it is on its way, for another one under the same entry, and without the money that it speaks of", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); await refusedRefund(f, "ben", 500); const [a, b] = await named(f, "ben");
    const about = (credit: string, ref: string) => other.call("byHand", w.id.admin, id, { entry: randomUUID(), case: ref, amount_minor: 500, credit });
    assert.ok((await about(a!, "CASE-244")).entry); assert.deepEqual([(await about(b!, "CASE-244")).owed, (await entries(id)).length], [0, 2], "one transfer can be for both");
    assert.deepEqual([(await about(b!, "CASE-245")).error, (await about(b!, "CASE-244")).entry, (await entries(id)).length], ["too_much", (await entries(id))[1].id, 2], "and each of them counts once");
    const k = await paidBy("ben"); await refusedRefund(k.f, "ben", 100); assert.equal((await sends(k.f, "ben", 200, "CASE-250", null)).owed, 100);
    assert.deepEqual(await sameMoney(k.id, (await named(k.f, "ben"))[0]!, null, "CASE-250"), { error: "conflict" }, "only a credit that waits can be called that, however much was sent");
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 500); w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(g.f, "ben", 500, await w.worker()), WorkerGone);
    const all = (await found(g.id))[0].refunds as { credit: string; state: string }[], asked = all.find((x) => x.state === "asked")!, refused = all.find((x) => x.state === "refused")!;
    assert.deepEqual(await sameMoney(g.id, asked.credit, refused.credit, "CASE-246"), { error: "refund_waiting" });
    // The processor sent 501 back that nobody asked for here. That can be this money as well.
    const h = await paidBy("ben"); await refusedRefund(h.f, "ben", 1); await closes(h.id, "CASE-247"); await reports(h.id, 501, 1); h.f.booking.credit("held-247", "ben", 500); await h.f.row("ben");
    assert.deepEqual([(await money(h.f, "ben")).states, (await sameMoney(h.id, (await named(h.f, "ben"))[1]!, null, "CASE-247")).owed, (await sameMoney(h.id, (await named(h.f, "ben"))[0]!, null, "CASE-247")).owed, await h.f.listed("ben")], ["refused held", 1, 0, null]);
  });
  it("K66t whatever an operator does waits for a charge on the same trip that is just being decided", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); await refusedRefund(f, "ben", 500); const [a, b] = await named(f, "ben"), wrong = await sends(f, "ben", 1, "CASE-248", a!);
    for (const [what, act] of [["record", () => sends(f, "ben", 100, "CASE-249", a!)], ["correct", () => other.call("correct", w.id.admin, wrong.entry, "CASE-249")], ["replace", () => sameMoney(id, a!, b!, "CASE-249")], ["close", () => closes(id, "CASE-249")]] as const) {
      const charge = await w.session(); let done = false;
      try {
        await charge.query("BEGIN"); await charge.query("SELECT pg_advisory_xact_lock(hashtextextended($1,4104))", [f.trip]);
        const acting = act().then((r: any) => { done = true; return r; });
        while (!done && !(await w.one<number>("SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'"))) await new Promise((next) => setTimeout(next, 20));
        assert.deepEqual([what, done], [what, false]); await charge.query("COMMIT"); assert.equal((await acting).error, undefined, what);
      } finally { await charge.end(); }
    }
  });

  // ── and what the review of 00fb2fd29 found ─────────────────────────────────
  /** The carrier states a credit, and the payer looks at it. Its name. */
  const credits = async (f: Fare, ref: string, minor: number) => { f.booking.credit(ref, "ben", minor); await f.row("ben"); return ref; };
  /** Ben asked for a refund whose answer was lost, and the case was closed. The processor never heard of it (`before`), took it up (`after`), or will refuse it (`refused`). */
  const givenUp = async (minor: number, ref: string, byHandToo: number, how: "before" | "after" | "refused" = "after") => {
    const { f, id } = await paidBy("ben"); if (how === "refused") w.processor.control.script.rejectNextFareRefund();
    w.loseReply("refundPayment", how === "before" ? "before" : "after"); await assert.rejects(asksBack(f, "ben", minor, await w.worker()), WorkerGone); await triesAgain(id); await stopped(id);
    assert.deepEqual(await closes(id, ref, byHandToo), { closed: true }); return { f, id, first: (await named(f, "ben"))[0]! };
  };
  const row = async (f: Fare) => (await found(f.ids.ben!))[0];
  /** What the payer is offered, and what comes of asking for it all the same. */
  const takes = async (f: Fare) => [(await f.row("ben")).refund_offer?.amount_minor ?? null, await asksFor(f, "ben")];
  it("K66u what is clear can be promised while something else waits for an answer, and a case that grew since it was read is not closed", async () => {
    /** Two credits were the same money, and then the carrier changed the second one. */
    const changed = async (f: Fare, id: string, ref: string) => {
      const one = await credits(f, `one-${ref}`, 200), two = await credits(f, `two-${ref}`, 200); await nought(f, "ben", one, ref); assert.equal((await sameMoney(id, two, one, ref)).error, undefined);
      await credits(f, `two-${ref}`, 250); assert.equal((await row(f)).refunds.find((r: any) => r.credit === two).asks, "changed");
    };
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 100); await closes(id, "CASE-540"); await changed(f, id, "CASE-540");
    assert.deepEqual([await closes(id, "CASE-540", 101), await closes(id, "CASE-540", 100), (await row(f)).case_by_hand], [{ error: "unclear" }, { closed: true }, 100], "100 were refused, and that is clear");
    // One without an answer ends with the case, so what it was for can be sent by hand from then on.
    const g = await paidBy("ben"); w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(g.f, "ben", 300, await w.worker()), WorkerGone);
    assert.equal((await sends(g.f, "ben", 100, "CASE-541", null, true)).error, undefined); await changed(g.f, g.id, "CASE-541"); await triesAgain(g.id); await stopped(g.id);
    assert.deepEqual([await closes(g.id, "CASE-541", 301), await closes(g.id, "CASE-541", 300), (await row(g.f)).case_by_hand], [{ error: "unclear" }, { closed: true }, 300]);
    // An hour after the processor accepted one without finishing it, that has to be settled as well. The amounts are what they were.
    const h = await paidBy("ben"); await refusedRefund(h.f, "ben", 100); assert.ok(await asksBack(h.f, "ben", 200)); const { seen } = await h.f.listed("ben"); await triesAgain(h.id);
    assert.deepEqual([(await h.f.listed("ben")).refund_accepted, await closes(h.id, "CASE-542", 0, seen), await closes(h.id, "CASE-542", 0)], [true, { error: "changed" }, { closed: true }]);
  });
  it("K66v what an operator cannot say: about nothing, about one of several without naming it, against another case, or twice", async () => {
    const p = await paidBy("ben"); await refusedRefund(p.f, "ben", 300); await closes(p.id, "CASE-550"); await refusedRefund(p.f, "ben", 500); const [one, two] = await named(p.f, "ben");
    assert.deepEqual([await sends(p.f, "ben", 0, "CASE-551", null), await byHand(p.f, "ben", 200, "CASE-551")], [{ error: "invalid" }, { error: "which_credit" }], "200 can be for either of them");
    const three = await credits(p.f, "three-550", 500); assert.equal((await sameMoney(p.id, two!, three, "CASE-551")).error, undefined);
    assert.deepEqual([await sameMoney(p.id, two!, one!, "CASE-551"), (await row(p.f)).return_owed], [{ error: "conflict" }, 800], "it stands for one other, not for two");
    // One case said that it sends 500, and the carrier stated them anew.
    const q = await paidBy("ben"); await refusedRefund(q.f, "ben", 500); await closes(q.id, "CASE-552", 500); const [sent] = await named(q.f, "ben"), anew = await credits(q.f, "anew-552", 500); await sameMoney(q.id, sent!, anew, "CASE-552");
    assert.deepEqual([await nought(q.f, "ben", anew, "CASE-553"), (await q.f.row("ben")).refund_offer], [{ error: "other_case", case: "CASE-552" }, null], "that case may have sent them");
    // What a case promised went back in another way. Before anybody else sends anything, that case has to be closed.
    const g = await givenUp(500, "CASE-554", 500); await w.deliver(other); assert.equal((await row(g.f)).promise_void, 500); const more = await credits(g.f, "more-554", 200);
    assert.deepEqual(await sends(g.f, "ben", 200, "CASE-555", more), { error: "other_case", case: "CASE-554" });
    // A closed case with nothing to send is not taken over by another one that says that it sends something.
    const k = await paidAndClosed("CASE-557"); assert.deepEqual([(await found(k.id))[0].by_hand, await closes(k.id, "CASE-558", 100)], [0, { error: "already_closed", case: "CASE-557" }]);
    // 200 came back without a name and were for the 500. 200 more are a question again, and 300 are still owed.
    const m = await paidBy("ben"); await refusedRefund(m.f, "ben", 500); await reports(m.id, 200, 1); const [asked] = await named(m.f, "ben"); assert.equal((await sameMoney(m.id, asked!, null, "CASE-559")).owed, 300);
    await reports(m.id, 400, 2); const then = await row(m.f); assert.deepEqual([then.return_owed, then.refunds[0].asks, then.refunds[0].owes], [300, "back", 300]);
  });
  it("K66w money that the processor returned by itself is asked about before the carrier's first credit can be taken: no case and no entry is needed for that", async () => {
    // It was the same money. Later the processor takes it back, so the payer has nothing.
    const a = await paidBy("ben"); await reports(a.id, 500, 1); const one = await credits(a.f, "first-560", 500);
    assert.deepEqual([await takes(a.f), await asksFor(a.f, "ben", worker), await refundsSent(a.id), await heldNow(a.f, "ben")], [[null, null], null, [], [true, false, true, 500]], "500 for the payer, and not 1000");
    assert.deepEqual((await row(a.f)).refunds.map((r: any) => [r.state, r.asks, r.owes]), [["held", "back", 500]]);
    assert.equal((await sameMoney(a.id, one, null, "CASE-560")).owed, 0); assert.deepEqual([await takes(a.f), await a.f.listed("ben")], [[null, null], null]);
    await reports(a.id, 0, 2); assert.equal((await row(a.f)).return_owed, 500, "it stands only as long as that refund does"); assert.deepEqual(await takes(a.f), [null, null]);
    // It was for something else.
    const b = await paidBy("ben"); await reports(b.id, 300, 1); const two = await credits(b.f, "first-561", 500); assert.deepEqual(await takes(b.f), [null, null]);
    assert.equal((await nought(b.f, "ben", two, "CASE-561")).owed, 500); assert.equal((await takes(b.f))[0], 500); assert.equal((await refundsSent(b.id)).length, 1);
    // It was a part of it.
    const c = await paidBy("ben"); await reports(c.id, 200, 1); const three = await credits(c.f, "first-562", 500); assert.equal((await sameMoney(c.id, three, null, "CASE-562")).owed, 300);
    assert.deepEqual([(await row(c.f)).by_hand, await takes(c.f)], [300, [null, null]]);
    // The page offers it already when the processor returns the money.
    const d = await paidBy("ben"); await credits(d.f, "first-563", 500); assert.equal((await d.f.row("ben")).refund_offer?.amount_minor, 500); await reports(d.id, 500, 1);
    assert.deepEqual([await asksFor(d.f, "ben"), await refundsSent(d.id), await heldNow(d.f, "ben")], [null, [], [true, false, true, 500]]);
    // A refund that was asked for here is no such money, whether the report or its own message comes first.
    const e = await paidBy("ben"); assert.ok(await asksBack(e.f, "ben", 200)); await credits(e.f, "first-564", 700); assert.equal((await e.f.row("ben")).refund_offer?.amount_minor, 700); await w.deliver(other); assert.equal((await takes(e.f))[0], 700);
  });
  it("K67 what was promised is not sent any more once the money went back in another way", async () => {
    // The refund that was given up went through after all.
    const { f, id } = await givenUp(500, "CASE-300", 500); assert.deepEqual([(await row(f)).by_hand, (await row(f)).case_by_hand], [500, 500]); await w.deliver(other);
    const late = await f.listed("ben"); assert.deepEqual([late?.by_hand, late?.return_owed, late?.case_by_hand, late?.promise_void, late?.case_open], [0, 0, 0, 500, true], "whoever promised it has to hear that it is not needed");
    assert.deepEqual([await byHand(f, "ben", 500, "CASE-300"), (await sends(f, "ben", 500, "CASE-300", (await named(f, "ben"))[0]!)).error, await closes(id, "CASE-301"), await closes(id, "CASE-300"), await f.listed("ben")], [{ error: "which_credit" }, "not_owed", { error: "other_case", case: "CASE-300" }, { closed: true }, null]);
    // The payer's bank took it.
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 500); await closes(g.id, "CASE-302", 500); await bankSays(g.id, "lost-302", "lost", 500);
    const [taken] = await named(g.f, "ben"), asked = await g.f.listed("ben"); assert.deepEqual([asked.by_hand, asked.return_owed, asked.credit_held, asked.refunds[0].asks, asked.case_open], [0, 500, true, "back", true], "nobody knows yet whether that was this money");
    assert.deepEqual([await closes(g.id, "CASE-302", 500), await sends(g.f, "ben", 500, "CASE-302", taken!)], [{ error: "unclear" }, { error: "unclear" }]);
    assert.equal((await sameMoney(g.id, taken!, null, "CASE-302")).owed, 0); const settled = await row(g.f); assert.deepEqual([settled.by_hand, settled.promise_void, settled.case_open], [0, 500, true]);
    const other500 = await paidBy("ben"); await refusedRefund(other500.f, "ben", 500); await closes(other500.id, "CASE-303", 500); await bankSays(other500.id, "lost-303", "lost", 500);
    assert.equal((await nought(other500.f, "ben", (await named(other500.f, "ben"))[0]!, "CASE-303")).owed, 500); const still = await row(other500.f); assert.deepEqual([still.by_hand, still.promise_void, still.credit_held], [500, 0, false], "it was other money, so the promise stands");
    // The carrier stated it anew, and the payer can take that one.
    const h = await paidBy("ben"); await refusedRefund(h.f, "ben", 500); await closes(h.id, "CASE-304", 500); const [one] = await named(h.f, "ben"), two = await credits(h.f, "anew-304", 500);
    assert.deepEqual([(await sameMoney(h.id, one!, two, "CASE-304")).owed, (await nought(h.f, "ben", two, "CASE-304")).owed], [500, 500]);
    const now = await row(h.f); assert.deepEqual([now.by_hand, now.payer_can_take, now.promise_void, now.case_open], [0, 500, 500, true], "500 once, and not once from each");
    assert.ok(await asksFor(h.f, "ben")); await w.deliver(other); assert.deepEqual([(await w.standing(h.id))!.refunded, (await row(h.f)).return_owed], [500, 0]);
    // And if the refund failed, the promise is what it was.
    const k = await givenUp(500, "CASE-305", 500, "refused"); await w.deliver(other); const failed = await k.f.listed("ben");
    assert.deepEqual([failed?.refund_refused, failed?.by_hand, failed?.case_by_hand, failed?.promise_void], [true, 500, 500, 0]);
  });
  it("K67b a released credit whose refund fails has to go back by hand, whatever went back before for something else", async () => {
    for (const how of ["refused", "failed later", "never answered"] as const) {
      const { f, id } = await paidBy("ben"); await byHand(f, "ben", 600, "CASE-310"); const credit = await credits(f, `new-${how}`, 600); await nought(f, "ben", credit, "CASE-310"); assert.equal((await f.row("ben")).refund_offer?.amount_minor, 600);
      if (how === "refused") { answers("illegal_state"); try { assert.deepEqual(await asksFor(f, "ben"), { state: "refund_rejected" }); } finally { w.refuse(null); } }
      if (how === "failed later") { w.processor.control.script.rejectNextFareRefund(); await asksFor(f, "ben"); await w.deliver(other); }
      if (how === "never answered") { w.loseReply("refundPayment", "before"); await assert.rejects(asksFor(f, "ben", await w.worker()), WorkerGone); await triesAgain(id); await stopped(id); assert.deepEqual(await closes(id, "CASE-310"), { closed: true }); }
      const now = await f.listed("ben"); assert.deepEqual([how, now?.return_owed, now?.by_hand, now?.refund_refused], [how, 600, 600, how !== "never answered"]);
      assert.deepEqual([how, (await sends(f, "ben", 600, "CASE-311", credit)).owed, await f.listed("ben")], [how, 0, null]);
    }
  });
  it("K67c money without a name is never counted for a credit: whoever records it says what it was for, or that it was for something else", async () => {
    // One was refused and is promised, and another one can be taken by the payer.
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 300); await closes(id, "CASE-320", 300); const [first] = await named(f, "ben"), more = await credits(f, "more-320", 200); await nought(f, "ben", more, "CASE-320");
    assert.deepEqual([await byHand(f, "ben", 300, "CASE-320"), await entries(id).then((all) => all.filter((x) => x.amount).length)], [{ error: "which_credit" }, 0]);
    assert.equal((await sends(f, "ben", 300, "CASE-320", first!)).owed, 200); const now = await f.listed("ben"); assert.deepEqual([now?.payer_can_take, now?.by_hand, (await f.row("ben")).refund_offer?.amount_minor], [200, 0, 200]);
    // Only one, and it can be taken, or waits for an answer.
    for (const released of [true, false]) {
      const g = await paidBy("ben"); await byHand(g.f, "ben", 100, "CASE-321"); const only = await credits(g.f, `only-${released}`, 500); if (released) await nought(g.f, "ben", only, "CASE-321");
      assert.deepEqual([released, await byHand(g.f, "ben", 300, "CASE-322"), await already(g.f, "ben", 300, "CASE-322")], [released, { error: "which_credit" }, { error: "which_credit" }]);
      assert.equal((await sends(g.f, "ben", 300, "CASE-322", null)).owed, 500, "for something else"); assert.deepEqual([(await row(g.f)).refunds[0].state, (await row(g.f)).refunds[0].sent], [released ? "offered" : "held", 0]);
    }
  });
  it("K67d a refund that was given up and comes through settles the credit that is the same money", async () => {
    for (const how of ["accepted", "went through"] as const) {
      const { f, id, first } = await givenUp(600, "CASE-330", 0, how === "accepted" ? "before" : "after"), second = await credits(f, `anew-${how}`, 600);
      assert.deepEqual([(await sameMoney(id, first, second, "CASE-330")).owed, (await nought(f, "ben", second, "CASE-330")).owed, (await f.row("ben")).refund_offer?.amount_minor], [600, 600, 600]);
      if (how === "accepted") await w.all("UPDATE public.trail_fare_credit_requests SET operation='late-330' WHERE instruction=$1", [id]); else await w.deliver(other);
      const sent = await refundsSent(id); assert.deepEqual([how, await takes(f), await refundsSent(id), await money(f, "ben")], [how, [null, null], sent, how === "accepted"
        ? { owed: 600, by_hand: 0, payer: 0, way: 600, states: "accepted_after_close covered" } : { owed: 0, by_hand: 0, payer: 0, way: 0, states: "done covered" }]);
    }
  });
  it("K67e two amounts can be the same money: the right one counts, and the smaller one only when that is said", async () => {
    // 600 were refused, and then 500 went through for the same matter.
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 600); await f.back("ben", 500); const [large, small] = await named(f, "ben"), sameButSmaller = (said: boolean) => other.call("replaced", w.id.admin, id, { entry: randomUUID(), case: "CASE-340", credit: large!, same_as: small!, smaller: said });
    assert.deepEqual([(await row(f)).maybe_replaced, (await row(f)).by_hand, await sameMoney(id, large!, small!, "CASE-340"), await sameButSmaller(false)], [[large], 600, { error: "smaller" }, { error: "smaller" }], "asked about, whatever the size");
    assert.deepEqual([(await sameButSmaller(true)).owed, await f.listed("ben")], [0, null], "500 was the right amount");
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 600); await g.f.back("ben", 500); const [a, b] = await named(g.f, "ben");
    assert.equal((await sameMoney(g.id, b!, a!, "CASE-341")).owed, 100, "600 was"); const left = await g.f.listed("ben"); assert.deepEqual([left.by_hand, left.refund_refused, left.refunds.map((r: any) => [r.state, r.owes])], [100, true, [["refused", 100], ["done", 0]]]);
    assert.deepEqual([await sends(g.f, "ben", 101, "CASE-341", a!), (await sends(g.f, "ben", 100, "CASE-341", a!)).owed, await g.f.listed("ben")], [{ error: "not_owed" }, 0, null]);
  });
  it("K67f the carrier raises an amount: what went back for it counts, and only the rest goes back", async () => {
    for (const before of ["sent by hand", "went through"] as const) for (const same of ["a new credit", "the same one, raised"] as const) {
      const start = async () => { if (before === "went through") { const late = await givenUp(500, "CASE-350", 0); await w.deliver(other); return late; }
        const p = await paidBy("ben"); await refusedRefund(p.f, "ben", 500); const first = (await named(p.f, "ben"))[0]!; await sends(p.f, "ben", 500, "CASE-350", first); return { ...p, first }; };
      const { f, id, first } = await start(), what = `${before}, ${same}`; let second = await credits(f, "anew-350", same === "a new credit" ? 600 : 500);
      if (same !== "a new credit") { assert.equal((await sameMoney(id, second, first, "CASE-350")).owed, 0); second = await credits(f, "anew-350", 600); const asks = (await row(f)).refunds.find((r: any) => r.credit === second); assert.deepEqual([what, asks.state, asks.asks, asks.owes], [what, "held", "changed", 600]);
        assert.deepEqual([what, await nought(f, "ben", second, "CASE-350")], [what, { error: "sent_for_it" }], "nor is all of it released"); }
      assert.deepEqual([what, (await sameMoney(id, first, second, "CASE-350")).owed, await takes(f)], [what, 100, [null, null]], "one answer is enough");
      const now = await f.listed("ben"); assert.deepEqual([what, now.by_hand, now.credit_short, now.payer_can_take], [what, 100, true, 0]);
      assert.deepEqual([what, await sends(f, "ben", 101, "CASE-351", second), (await sends(f, "ben", 100, "CASE-351", second)).owed, await takes(f)], [what, { error: "not_owed" }, 0, [null, null]]);
      assert.equal((await row(f)).by_hand, 0);
    }
  });
  it("K67g a part that was sent for a released credit leaves the rest to an operator, whatever else went back", async () => {
    const { f } = await paidBy("ben"); await byHand(f, "ben", 500, "CASE-360"); const credit = await credits(f, "further-360", 500); await nought(f, "ben", credit, "CASE-360");
    assert.equal((await sends(f, "ben", 100, "CASE-361", credit)).owed, 400); const now = await f.listed("ben"); assert.deepEqual([now?.by_hand, now?.credit_short, now?.refunds[0].state, now?.refunds[0].owes, await takes(f)], [400, true, "short", 400, [null, null]]);
    assert.deepEqual([(await sends(f, "ben", 400, "CASE-362", credit)).owed, await f.listed("ben")], [0, null]);
  });
  it("K67h money that the payer's bank took or the processor returned by itself can be the answer about a refund, and nobody guesses it", async () => {
    for (const by of ["the bank", "the processor"] as const) {
      const back = (id: string, minor: number, turn: number) => by === "the bank" ? bankSays(id, `took-${turn}`, "lost", minor, turn) : reports(id, minor, turn);
      const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); const [a] = await named(f, "ben"); await back(id, 400, 1);
      const now = await f.listed("ben"); assert.deepEqual([by, now.credit_held, now.by_hand, now.return_owed, now.refund_refused], [by, true, 0, 500, false]);
      assert.deepEqual([by, (await sameMoney(id, a!, null, "CASE-370")).owed, (await row(f)).by_hand], [by, 100, 100], "400 of the 500");
      // It was other money, and that stays so until more comes back.
      const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 500); const [b] = await named(g.f, "ben"); await back(g.id, 300, 2); assert.equal((await nought(g.f, "ben", b!, "CASE-371")).owed, 500); assert.equal((await row(g.f)).by_hand, 500);
      if (by === "the processor") { await reports(g.id, 400, 3); assert.deepEqual([(await row(g.f)).by_hand, (await row(g.f)).refunds[0].asks], [0, "back"]); }
      // A credit that the payer could take. After a lost dispute nothing is refunded by the processor.
      const h = await paidBy("ben"); await byHand(h.f, "ben", 1, "CASE-372"); const c = await credits(h.f, `open-${by}`, 500); await nought(h.f, "ben", c, "CASE-372"); await back(h.id, 300, 4);
      assert.deepEqual([by, (await row(h.f)).refunds[0].state, await takes(h.f)], [by, "held", [null, null]]);
      assert.deepEqual([(await row(h.f)).bank_after_return, (await row(h.f)).refund_after_return], [by === "the bank", by === "the processor"], "after an operator had recorded some"); await nought(h.f, "ben", c, "CASE-372");
      assert.deepEqual([by, (await row(h.f)).refunds[0].state, (await row(h.f)).by_hand], by === "the bank" ? [by, "short", 500] : [by, "offered", 0]);
    }
  });
  it("K67i a later credit may be the same money as any refund that an operator has to send, until somebody said that it is not", async () => {
    const { f, id, first } = await givenUp(500, "CASE-380", 0, "before"), later = await credits(f, "smaller-380", 200); await nought(f, "ben", later, "CASE-380");
    assert.deepEqual((await row(f)).maybe_replaced, [first], "given up, and the other one is smaller"); assert.equal((await nought(f, "ben", first, "CASE-380")).owed, 700); assert.deepEqual([(await row(f)).maybe_replaced, (await row(f)).by_hand, (await row(f)).payer_can_take], [[], 500, 200]);
    assert.deepEqual([await nought(f, "ben", first, "CASE-381"), id === f.ids.ben], [{ error: "conflict" }, true], "nobody asks any more");
  });
  it("K67j what went back twice for one refund is reported, also when the refund came first", async () => {
    const { f, id, first } = await givenUp(500, "CASE-390", 0); await w.deliver(other); assert.equal(await f.listed("ben"), null);
    assert.deepEqual([await sends(f, "ben", 200, "CASE-390", first), (await sends(f, "ben", 200, "CASE-390", first, true)).owed], [{ error: "not_owed" }, 0], "it had left already");
    const twice = await f.listed("ben"); assert.deepEqual([twice?.returned_twice, twice?.case_open, await w.one("SELECT public.trail_fare_to_settle($1)->'returned_twice'", [id])], [true, true, [{ credit: first, over: 200 }]]);
    assert.deepEqual([await closes(id, "CASE-390"), await f.listed("ben")], [{ closed: true }, null]);
  });
  it("K67k when nobody promised to send what is owed, any case can take that over, and then only that one", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); await closes(id, "CASE-400", 0); const { seen } = await f.listed("ben");
    assert.deepEqual([await closes(id, "CASE-401", 0), await closes(id, "CASE-401", 500, "0".repeat(64)), await closes(id, "CASE-401", 500, seen)], [{ error: "already_closed", case: "CASE-400" }, { error: "changed" }, { closed: true }]);
    const now = await row(f); assert.deepEqual([now.case_closed_ref, now.case_by_hand, now.by_hand, await closes(id, "CASE-402", 500), await byHand(f, "ben", 500, "CASE-402"), (await byHand(f, "ben", 500, "CASE-401")).owed, await f.listed("ben")],
      ["CASE-401", 500, 500, { error: "already_closed", case: "CASE-401" }, { error: "other_case", case: "CASE-401" }, 0, null]);
  });
  it("K67l money that has left ends the refund it was sent for, so that nothing sends that one as well", async () => {
    const { f, id } = await paidBy("ben"); w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(f, "ben", 500, await w.worker()), WorkerGone); const [first] = await named(f, "ben");
    assert.deepEqual(await sends(f, "ben", 500, "CASE-410", first!, true), { error: "refund_waiting" }, "it was asked for just now"); await triesAgain(id); await bankSays(id, "open-410", "needs_response", 500);
    assert.deepEqual([(await sends(f, "ben", 500, "CASE-410", first!)).error, (await sends(f, "ben", 500, "CASE-410", first!, true)).owed, await refusal(id)], ["refund_waiting", 0, "closed:CASE-410"], "also while the bank has not decided");
    await bankSays(id, "open-410", "won", 500, 1); const sent = await refundsSent(id); await triesAgain(id); await other.call("tick"); await w.deliver(other);
    assert.deepEqual([await refundsSent(id), (await w.standing(id))!.refunded, await f.listed("ben")], [sent, 0, null]);
  });
  it("K67m a dispute or a closed case that comes after the server looked stops the refund, whether its payer or the sweep sends it", async () => {
    const { f, id } = await paidBy("ben"); f.booking.credit("race-420", "ben", 500); assert.equal((await f.row("ben")).refund_offer?.amount_minor, 500);
    const looks = w.stall("getPaymentIntent"), asked = asksFor(f, "ben"); await looks.arrived; await bankSays(id, "race-420", "needs_response", 500); looks.release();
    assert.deepEqual([await asked, await w.one("SELECT count(*)::int FROM public.trail_fare_credit_requests WHERE instruction=$1", [id]), await refundsSent(id)], [null, 0, []]);
    assert.deepEqual((await row(f)).refunds.map((r: any) => [r.credit, r.state, r.amount]), [["race-420", "held", 500]], "the credit is on record, so nobody forgets it while the bank decides");
    // The same for a credit that an operator released before the dispute.
    const r = await paidBy("ben"); await sends(r.f, "ben", 100, "CASE-422", null, true); const released = await credits(r.f, "race-422", 500); await nought(r.f, "ben", released, "CASE-422"); assert.equal((await r.f.row("ben")).refund_offer?.amount_minor, 500);
    const again = w.stall("getPaymentIntent"), late = asksFor(r.f, "ben"); await again.arrived; await bankSays(r.id, "race-422", "needs_response", 500); again.release(); assert.deepEqual([await late, await refundsSent(r.id)], [null, []]);
    // It was asked for before that, and the sweep is about to send it again. Meanwhile the bank disputes the charge, or an operator closes the case, because this worker has stood still for so long.
    for (const what of ["disputed", "closed"] as const) {
      const g = await paidBy("ben"); w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(g.f, "ben", 500, await w.worker()), WorkerGone); await triesAgain(g.id); const holds = await w.session(), before = await refundsSent(g.id); let looked = 0;
      try {
        w.distort((method, real) => { if (method === "findRefund") looked++; return real; }); await alone(g.id); await holds.query("BEGIN"); await holds.query("SELECT FROM public.trail_fare_instructions WHERE id=$1 FOR UPDATE", [g.id]); const sweep = other.call("tick");
        while (!(await w.one<number>("SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%trail_%'"))) await new Promise((next) => setTimeout(next, 20));
        if (what === "disputed") await holds.query("SELECT public.trail_record_fare_dispute('fake',$1)", [{ disputeRef: "race-421", intentRef: (await intentOf(g.id)).intentRef, recipientRef: null, state: "needs_response", amount: { amountMinor: 500, currency: "USD" }, updatedAt: new Date(Date.UTC(2026, 11, 19, 3)).toISOString(), postsLoss: true }]);
        else await holds.query("UPDATE public.trail_fare_credit_requests SET no_effect_event='closed:CASE-421',closed_ref='CASE-421' WHERE instruction=$1", [g.id]);
        await holds.query("COMMIT"); await sweep;
      } finally { w.distort(null); await holds.end(); }
      assert.deepEqual([what, await refundsSent(g.id), (await row(g.f)).dispute_open, looked], [what, before, what === "disputed", 0], "it is not sent, and nobody looks for it either");
    }
  });
  it("K67n every time that the processor takes a refund back is a case of its own", async () => {
    const { f, id } = await paidBy("ben"); await reports(id, 1200, 1); await reports(id, 0, 2); assert.equal((await f.listed("ben"))?.refund_undone, true); assert.deepEqual([await closes(id, "CASE-430"), await f.listed("ben")], [{ closed: true }, null]);
    await reports(id, 600, 3); assert.equal(await f.listed("ben"), null); await reports(id, 0, 4); const again = await f.listed("ben"); assert.deepEqual([again?.refund_undone, again?.case_open], [true, true]);
    // One that was asked for here, and that is in the books: it is owed again.
    const g = await paidBy("ben"); await g.f.back("ben", 500); await reports(g.id, 0, 5); const undone = await g.f.listed("ben");
    assert.deepEqual([undone?.refunds.map((r: any) => [r.state, r.owes]), undone?.by_hand, undone?.refund_refused, undone?.left], [[["undone", 500]], 500, true, 1200]);
    assert.deepEqual([(await sends(g.f, "ben", 500, "CASE-431", (await named(g.f, "ben"))[0]!)).owed, await g.f.listed("ben")], [0, null]);
  });
  it("K67o what an operator says last about a changed amount counts, whether it is the same money or not", async () => {
    for (const answer of ["still the same", "other money"] as const) {
      const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); await closes(id, "CASE-440"); const [first] = await named(f, "ben"), second = await credits(f, `again-440-${answer}`, 500);
      assert.equal((await sameMoney(id, second, first!, "CASE-440")).owed, 500); await credits(f, second, 600);
      const asked = await row(f); assert.deepEqual([answer, asked.credit_held, asked.return_owed, asked.refunds.map((r: any) => r.asks)], [answer, true, 1100, ["changed", "changed"]]);
      if (answer === "still the same") {
        assert.equal((await other.call("replaced", w.id.admin, id, { entry: randomUUID(), case: "CASE-441", credit: second, same_as: first, smaller: true })).owed, 500);
        const now = await row(f); assert.deepEqual([now.credit_held, now.by_hand, now.refunds.map((r: any) => [r.state, r.asks])], [false, 500, [["refused", null], ["replaced", null]]]);
      } else {
        assert.equal((await nought(f, "ben", second, "CASE-441")).owed, 1100);
        const now = await row(f); assert.deepEqual([now.credit_held, now.by_hand, now.payer_can_take, now.refunds.map((r: any) => [r.state, r.asks])], [false, 500, 600, [["refused", null], ["offered", null]]]);
      }
    }
  });
  it("K67p the processor takes back a part of what it refunded: the refund that is as much is the one that failed", async () => {
    const { f, id } = await paidBy("ben"); await f.back("ben", 300); await f.back("ben", 500);
    const since = (await w.all("SELECT credit FROM public.trail_fare_credit_requests WHERE instruction=$1 ORDER BY asked_at", [id])).map((r: any) => r.credit);
    const now = async () => { const r = await row(f); return [since.map((credit: string) => { const x = r.refunds.find((y: any) => y.credit === credit); return [x.state, x.owes]; }), r.by_hand]; };
    await reports(id, 500, 1); assert.deepEqual(await now(), [[["undone", 300], ["done", 0]], 300]);
    await reports(id, 200, 2); assert.deepEqual(await now(), [[["undone", 300], ["undone", 300]], 600], "none that is left is as much, so it is a part of the last one");
  });
  it("K67q money without a name settles no more than there is of it, also when the processor takes a part of it back", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); const [first] = await named(f, "ben"); await refusedRefund(f, "ben", 300);
    const second = (await named(f, "ben")).find((credit) => credit !== first)!; await reports(id, 800, 1);
    assert.deepEqual([(await sameMoney(id, first!, null, "CASE-450")).owed, (await sameMoney(id, second, null, "CASE-450")).owed, await sameMoney(id, second, null, "CASE-451")], [300, 0, { error: "conflict" }]);
    await reports(id, 500, 2); const now = await row(f); assert.deepEqual([now.by_hand, now.return_owed, now.refunds.map((r: any) => r.owes).sort()], [300, 300, [0, 300]], "500 is left of the 800");
  });
  it("K67r a refund that was given up and shows in the report before its own message is no money without a name afterwards", async () => {
    const { f, id } = await givenUp(500, "CASE-460", 0, "after"); await f.row("ben"); assert.equal((await w.standing(id))!.refunded, 500);
    const later = await credits(f, "later-460", 400); assert.equal((await nought(f, "ben", later, "CASE-460")).owed, 700, "nobody knows yet that the 500 are the refund that was given up");
    await w.deliver(other); await nought(f, "ben", later, "CASE-460"); assert.deepEqual([(await row(f)).return_owed, (await row(f)).payer_can_take, (await row(f)).refunds.map((r: any) => r.state).sort()], [400, 400, ["done", "offered"]]);
    await reports(id, 600, 5); const now = await row(f);
    assert.deepEqual([now.credit_held, now.payer_can_take, now.refunds.find((r: any) => r.credit === later).asks], [true, 0, "back"], "these 100 are money that nobody spoke about");
  });
  it("K67s what the processor has accepted leaves less for the payer to take, and the rest goes back by hand", async () => {
    const { f, id } = await paidBy("ben"); await byHand(f, "ben", 1, "CASE-470"); const first = await credits(f, "large-470", 800); await nought(f, "ben", first, "CASE-470");
    w.loseReply("refundPayment", "before"); await assert.rejects(asksFor(f, "ben", await w.worker()), WorkerGone);
    await w.all("UPDATE public.trail_fare_credit_requests SET operation='late-470' WHERE instruction=$1", [id]);
    const second = await credits(f, "rest-470", 500); await nought(f, "ben", second, "CASE-470"); const now = await row(f);
    assert.deepEqual([now.payer_can_take, now.by_hand, now.refunds.find((r: any) => r.credit === second).state, (await f.row("ben")).refund_offer], [0, 399, "short", null], "1200 were charged");
  });
  it("K67t a credit of which a part was sent by hand is not sent in full before somebody says that a later one is other money", async () => {
    const { f } = await paidBy("ben"); await byHand(f, "ben", 1, "CASE-480"); const first = await credits(f, "part-480", 500); await nought(f, "ben", first, "CASE-480"); assert.equal((await sends(f, "ben", 200, "CASE-481", first)).owed, 300);
    assert.deepEqual((await row(f)).maybe_replaced, []); const later = await credits(f, "later-480", 300); assert.deepEqual((await row(f)).maybe_replaced, [first]);
    await nought(f, "ben", later, "CASE-480"); assert.equal((await nought(f, "ben", first, "CASE-480")).owed, 600); assert.deepEqual((await row(f)).maybe_replaced, []);
  });
  it("K67u what was promised goes down only by what was sent for the same thing", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); const [first] = await named(f, "ben"); assert.deepEqual(await closes(id, "CASE-490", 500), { closed: true });
    const later = await credits(f, "later-490", 300); assert.deepEqual([(await sends(f, "ben", 300, "CASE-490", later)).owed, (await row(f)).case_by_hand, (await row(f)).by_hand], [500, 500, 500], "the 300 were for the later credit");
    assert.deepEqual([(await sends(f, "ben", 200, "CASE-490", later)).error, (await sends(f, "ben", 500, "CASE-491", first!)).error, (await row(f)).case_by_hand], ["other_entry", "other_case", 500], "one amount for each refund under a case number"); assert.deepEqual([(await sends(f, "ben", 500, "CASE-490", first!)).owed, (await row(f)).case_by_hand], [0, 0]);
    // 700 are promised: 500 for the refund that was refused, and 200 that nobody credited.
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 500); const [refused] = await named(g.f, "ben"); assert.deepEqual(await closes(g.id, "CASE-492", 700), { closed: true }); assert.deepEqual([(await row(g.f)).case_by_hand, (await row(g.f)).by_hand], [700, 700]);
    assert.deepEqual([(await sends(g.f, "ben", 500, "CASE-492", refused!)).owed, (await row(g.f)).case_by_hand, (await row(g.f)).by_hand], [200, 200, 200], "the other 200 are still to be sent");
  });
  it("K67v a promise for something that nobody credited holds until money went back without a name after it", async () => {
    for (const by of ["the bank", "the processor"] as const) {
      const back = (id: string, minor: number, turn: number) => by === "the bank" ? bankSays(id, `promise-${turn}`, "lost", minor, turn) : reports(id, minor * turn, turn);
      const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 300); await back(id, 100, 1); const [first] = await named(f, "ben"); await nought(f, "ben", first!, "CASE-500");
      assert.deepEqual([by, await closes(id, "CASE-500", 500)], [by, { closed: true }]); const now = async () => { const r = await row(f); return [by, r.case_by_hand, r.by_hand, r.return_owed, r.promise_void]; };
      assert.deepEqual(await now(), [by, 500, 500, 500, 0], "what went back before it does not end it");
      await back(id, 100, 2); assert.deepEqual(await now(), [by, 0, 0, 500, 500], "it can be the same money: nobody sends it, and it stays on the list until somebody looked again");
      await nought(f, "ben", first!, "CASE-500"); assert.deepEqual([await closes(id, "CASE-500", 300), await now()], [{ closed: true }, [by, 300, 300, 300, 0]]);
    }
  });
  it("K67w a refund that shows in the report before its case is closed is not sent by hand as well", async () => {
    for (const ends of ["its message comes", "an operator says that it was this money", "it was other money"] as const) {
      const { f, id } = await paidBy("ben"), turn = made; w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(f, "ben", 500, await w.worker()), WorkerGone); await triesAgain(id); await stopped(id);
      const [asked] = await named(f, "ben"); await reports(id, 500, 1); const now = async () => { const r = await row(f); return [r.by_hand, r.return_owed, r.case_by_hand, r.promise_void, r.refunds[0].state, r.refunds[0].asks ?? null]; };
      assert.deepEqual([ends, await closes(id, `CASE-52${turn}`, 500)], [ends, { closed: true }]);
      assert.deepEqual([ends, await now()], [ends, [0, 500, 0, 500, "ended", "back"]], "it can be this refund, so nobody sends it before somebody has looked");
      if (ends === "its message comes") {
        await w.all("UPDATE public.trail_fare_credit_requests SET operation=$2 WHERE instruction=$1", [id, `late-${turn}`]);
        await w.all("INSERT INTO public.trail_posted_fare_movements(instruction,processor,operation,kind,minor,currency,journal_key) SELECT $1,'fake',$2::text,'refund',500,'USD',encode(sha256(convert_to($2::text,'UTF8')),'hex')", [id, `late-${turn}`]);
        assert.deepEqual([ends, await now()], [ends, [0, 0, 0, 500, "done", null]], "it went back, and whoever promised it hears that they must not send it");
      } else if (ends === "an operator says that it was this money") { assert.equal((await sameMoney(id, asked!, null, `CASE-52${turn}`)).owed, 0); assert.deepEqual([ends, (await now()).slice(0, 4)], [ends, [0, 0, 0, 500]]); }
      else { assert.equal((await nought(f, "ben", asked!, `CASE-52${turn}`)).owed, 500); assert.deepEqual([ends, await now()], [ends, [500, 500, 500, 0, "ended", null]]); }
    }
  });
  it("K67x a promise is about what the operator sends: not about what the payer can take, and what was sent before it was said again counts", async () => {
    const now = async (f: Fare) => { const r = await row(f); return [r.case_by_hand, r.by_hand, r.payer_can_take, r.promise_void]; };
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); await closes(id, "CASE-530"); const later = await credits(f, "later-530", 300); await nought(f, "ben", later, "CASE-530");
    // 500 for the refund that was refused, and 100 that nobody credited. The payer takes the 300.
    assert.deepEqual([await closes(id, "CASE-530", 600), await now(f)], [{ closed: true }, [600, 600, 300, 0]]);
    await sends(f, "ben", 100, "CASE-530", later); assert.deepEqual(await now(f), [600, 800, 0, 0], "a part of the credit was sent, so its rest goes by hand too, and the 600 are still promised");
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 500); await refusedRefund(g.f, "ben", 300); const [first] = await named(g.f, "ben"); assert.deepEqual([await closes(g.id, "CASE-531", 800), await now(g.f)], [{ closed: true }, [800, 800, 0, 0]]);
    await sends(g.f, "ben", 500, "CASE-531", first!); assert.deepEqual(await now(g.f), [300, 300, 0, 0]);
    assert.deepEqual([await closes(g.id, "CASE-531", 200), await now(g.f)], [{ closed: true }, [200, 300, 0, 0]], "200 more, and nothing of what was said before is in the way");
    // The amount of a credit was changed, and an operator said that it is other money. A case that is closed later can say that this money is sent by hand.
    const h = await paidBy("ben"), asks = async () => (await row(h.f)).refunds.map((r: any) => [r.credit, r.owes, r.asks ?? null]).filter((r: any) => r[0].endsWith("-535")); await refusedRefund(h.f, "ben", 100);
    await closes(h.id, "CASE-535"); const one = await credits(h.f, "one-535", 300), two = await credits(h.f, "two-535", 300); await nought(h.f, "ben", one, "CASE-535"); assert.equal((await sameMoney(h.id, two, one, "CASE-535")).owed, 400);
    await credits(h.f, "two-535", 400); assert.deepEqual((await asks()).at(-1), [two, 400, "changed"]); await nought(h.f, "ben", two, "CASE-535"); assert.deepEqual((await asks()).at(-1), [two, 400, null]);
    await refusedRefund(h.f, "ben", 50); assert.deepEqual([await closes(h.id, "CASE-536", 850), await asks()], [{ closed: true }, [[one, 300, "new"], [two, 400, "new"]]]);
    assert.deepEqual([(await row(h.f)).case_by_hand, (await row(h.f)).promise_void], [850, 0], "100 and 50 that were refused, and both credits");
  });
  it("K67y what cannot go back any more is no case: the bank took all of it, and somebody said that it was not for the refund", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 800); await bankSays(id, "all", "lost", 1200); const [refused] = await named(f, "ben"); assert.equal((await row(f)).refunds[0].asks, "back");
    await nought(f, "ben", refused!, "CASE-532"); const now = await row(f); assert.deepEqual([now.return_owed, now.by_hand, now.refunds[0].state, now.refund_refused, now.case_open, await f.listed("ben")], [0, 0, "refused", false, false, null]);
  });
  it("K67z money without a name that an operator named stays for that credit, also when the carrier changes the amount of one that was the same", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 300); await reports(id, 300, 1); const [first] = await named(f, "ben"); assert.equal((await sameMoney(id, first!, null, "CASE-533")).owed, 0);
    const later = await credits(f, "later-533", 300); assert.equal((await sameMoney(id, later, first!, "CASE-533")).owed, 0); await credits(f, "later-533", 400); assert.equal((await row(f)).refunds.find((r: any) => r.credit === later).asks, "changed");
    assert.deepEqual([(await nought(f, "ben", later, "CASE-533")).error, await takes(f)], ["sent_for_it", [null, null]], "300 of it went back at the processor already");
    // For the others who share the fare: all of it may be back, or on its way back, so no new share is taken.
    const back = (payment: string) => w.one<any>("SELECT jsonb_build_array(public.trail_fare_returned($1),public.trail_fare_returned($1,true)) AS x", [payment]);
    const g = await paidBy("ben"); assert.deepEqual(await back(g.id), [false, false]); assert.ok(await asksBack(g.f, "ben", 1200)); await w.deliver(other); assert.deepEqual(await back(g.id), [true, true]);
    await reports(g.id, 0, 5); assert.deepEqual([(await row(g.f)).refunds[0].state, await back(g.id)], ["undone", [false, true]], "the processor took it back, and an operator will send it");
    const h = await paidBy("ben"); await refusedRefund(h.f, "ben", 200); assert.deepEqual([await closes(h.id, "CASE-534", 1200), await back(h.id)], [{ closed: true }, [false, true]]);
    await bankSays(h.id, "since", "lost", 200); assert.deepEqual([(await row(h.f)).case_by_hand, (await row(h.f)).promise_void, await back(h.id)], [0, 1200, [false, true]], "nobody should send it now, and it may have been sent");
  });
  it("K68 for every state of a credit, every way in which money goes back and every other credit that is the same money: never more than was credited, and never off the list while it is owed", async () => {
    const { f, id } = await paidBy("ben"), c = await w.session(); let tried = 0; // 1200 were charged
    const run = (sql: string, ...values: unknown[]) => c.query(sql, values), ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const request = (credit: string, minor: number, state: string, at: string) => run("INSERT INTO public.trail_fare_credit_requests(instruction,credit,amount_minor,command_key,asked_at,operation,no_effect_event,closed_ref) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", id, credit, minor, `trail-fare-credit:${credit}`, at,
      ["done", "undone", "failed", "accepted", "accepted_after_close"].includes(state) ? `op-${credit}` : null, state === "failed" ? "evt-1" : state === "refused" ? "answer:illegal_state" : ["ended", "accepted_after_close"].includes(state) ? "closed:CASE-1" : null, ["ended", "accepted_after_close"].includes(state) ? "CASE-1" : null);
    const says = (answer: string, minor: number, credit: string | null, at: string, on: { same?: string; covers?: number; bank?: number; direct?: number } = {}) => run("INSERT INTO public.trail_fare_outside_returns(id,instruction,amount_minor,answer,credit,same_as,covers_minor,case_ref,credits,back_minor,bank_minor,direct_minor,recorded_by,recorded_at) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,'{}',0,$8,$9,$10,$11)",
      id, minor, answer, credit, on.same ?? null, on.covers ?? 0, `CASE-${randomUUID().slice(0, 8)}`, on.bank ?? 0, on.direct ?? 0, w.id.admin, at);
    const STATES = ["done", "undone", "failed", "asked", "accepted", "accepted_after_close", "refused", "ended", "held", "offered"], WAYS = ["nothing", "200 for it", "500 for it", "700 for it", "500 for something else", "300 through the bank", "300 through the bank, for it",
      "300 by the processor", "300 by the processor, for it", "300 by the processor, and in the books", "500 by the processor", "500 by the processor, and in the books", "500 promised"];
    const OTHERS = [null, ...["refused", "done", "accepted", "held", "offered"].flatMap((state) => [400, 600].flatMap((minor) => (["the first is the same as it", "it is the same as the first"] as const).map((how) => ({ state, minor, how }))))];
    const sum = (all: number[]) => all.reduce((n, x) => n + x, 0), waits = (x: { state: string }) => ["held", "offered"].includes(x.state), BOOKED = ["done", "undone", "failed"], PENDING = ["asked", "accepted", "accepted_after_close"];
    try {
      for (const state of STATES) for (const way of WAYS) for (const also of OTHERS) for (const changed of also && (waits({ state }) || waits(also)) ? [false, true] : [false]) {
        await run("BEGIN");
        const all = [{ credit: "first", minor: 500, state }, ...(also ? [{ credit: "second", minor: also.minor, state: also.state }] : [])], minutes = { first: 300, second: 200 } as Record<string, number>, waiting = all.filter(waits);
        const much = Number(/^\d+/.exec(way)?.[0] ?? 0), bank = way.includes("the bank") ? much : 0, direct = way.includes("the processor") ? much : 0, hand = /^\d+ for it$/.test(way) ? much : 0, forIt = way.endsWith(", for it") ? much : 0, inBooks = way.endsWith("in the books");
        // The carrier stated another amount after somebody had said that they are the same.
        if (changed) minutes[waiting[0]!.credit] = 100;
        if (waiting.length) await run("UPDATE public.trail_fare_instructions SET held_credits=$2 WHERE id=$1", id, Object.fromEntries(waiting.map((x) => [x.credit, { amount_minor: x.minor, at: ago(minutes[x.credit]!) }])));
        for (const x of all) {
          if (!waits(x)) await request(x.credit, x.minor, x.state, ago(minutes[x.credit]!));
          if (BOOKED.includes(x.state)) await run("INSERT INTO public.trail_posted_fare_movements VALUES($1,'fake',$2,'refund',$3,'USD',repeat('0',64))", id, `op-${x.credit}`, x.minor);
        }
        if (inBooks) await run("INSERT INTO public.trail_posted_fare_movements VALUES($1,'fake','op-site','refund',$2,'USD',repeat('0',64))", id, direct);
        const booked = sum(all.filter((x) => BOOKED.includes(x.state)).map((x) => x.minor)), lost = ["undone", "failed"].includes(state) ? 500 : 0, report = booked + direct - lost;
        if (booked + direct) for (const [refunded, minute] of [[booked + direct, 1], ...(lost ? [[report, 2]] : [])] as const) await run("INSERT INTO public.trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) SELECT $1,now()+$3*interval '1 minute',$2,1200,max(state_rank),0,'succeeded' FROM public.trail_fare_observations WHERE instruction=$1", id, refunded, minute);
        if (bank) await run("SELECT public.trail_record_fare_dispute('fake',$1)", { disputeRef: "table", intentRef: (await intentOf(id)).intentRef, recipientRef: null, state: "lost", amount: { amountMinor: 300, currency: "USD" }, updatedAt: ago(1), postsLoss: true });
        // Whoever released one knew what had gone back by then.
        for (const x of waiting) if (x.state === "offered") await says("nothing", 0, x.credit, ago(150), { bank, direct });
        if (also) await (also.how === "it is the same as the first" ? says("same", 0, "second", ago(140), { same: "first" }) : says("same", 0, "first", ago(140), { same: "second" }));
        const root = also?.how === "the first is the same as it" ? "second" : "first";
        if (hand) await says("sent", hand, "first", ago(130)); if (way === "500 for something else") await says("sent", 500, null, ago(130)); if (forIt) await says("same", 0, root, ago(130), { covers: forIt, bank, direct });
        if (way === "500 promised") await run("UPDATE public.trail_fare_instructions SET case_closed_at=$2,case_closed_ref='CASE-1',case_sends=$3 WHERE id=$1", id, ago(120), { for: ["first"], minor: 500, other: 0, loose: 0 });
        const m = (await run("SELECT * FROM public.trail_fare_money($1)", id)).rows[0], seen = (await run("SELECT credit,state,owes::int,over::int,asks,guess FROM public.trail_fare_refunds($1)", id)).rows as { credit: string; state: string; owes: number; over: number; asks: string | null; guess: boolean }[];
        const [owed, byHandNow, payer, held, onWay] = [m.owed, m.by_hand, m.offered, m.held, m.way].map(Number) as [number, number, number, number, number];
        const what = JSON.stringify({ state, way, also, changed, owed, byHandNow, payer, held, onWay, seen });
        // Worked out here by itself. A refund goes through as a whole and is taken back as a whole. The report fell by 500, and only the first one is as much, or money that nobody asked for here: then nobody knows, and the refund is owed again.
        const standing = booked - lost, stands: Record<string, number> = {}; for (const x of all) if (BOOKED.includes(x.state)) stands[x.credit] = x.minor - (x.credit === "first" ? lost : 0);
        // What the report shows beyond that is money that nobody asked for here, as far as that is known: it is in the books, and is no refund without an answer, or somebody spoke about it and the report did not fall since.
        // Otherwise it is first of all the refunds that are on their way, if whole ones fit into it.
        const beyond = report - standing, pending = all.filter((x) => PENDING.includes(x.state)).map((x) => x.minor), going = sum(pending), spoken = !lost && (forIt > 0 || waiting.some((x) => x.state === "offered"));
        const sure = Math.min(beyond, Math.max(inBooks && !all.some((x) => x.state === "asked" && x.minor === direct) ? direct : 0, spoken ? direct : 0));
        const theirs = Math.max(...pending.reduce((all, x) => [...all, ...all.map((n) => n + x)], [0]).filter((n) => n <= beyond - sure)), nobodys = beyond - theirs;
        const groups = (changed ? all.map((x) => ({ root: x.credit, of: [x] })) : [{ root, of: all }]).map((g) => {
          const has = (credit: string) => g.of.some((x) => x.credit === credit), back = sum(g.of.map((x) => stands[x.credit] ?? 0)) + (has("first") ? hand : 0) + (has(root) ? Math.min(forIt, bank + nobodys) : 0);
          const size = all.find((x) => x.credit === g.root)!.minor; return { root: g.root, due: Math.max(size - back - sum(g.of.filter((x) => PENDING.includes(x.state)).map((x) => x.minor)), 0), over: Math.max(back - size, 0) };
        });
        const due = sum(groups.map((g) => g.due)), gone = report + hand + (way === "500 for something else" ? 500 : 0) + bank, room = Math.max(1200 - gone - (going - theirs), 0), asked = seen.filter((x) => x.asks).map((x) => x.asks);
        assert.deepEqual([groups.map((g) => { const x = seen.find((y) => y.credit === g.root)!; return [x.owes, x.over]; }), sum(seen.map((x) => x.owes))], [groups.map((g) => [g.due, g.over]), due], what);
        if (changed) assert.deepEqual(groups.map((g) => seen.find((x) => x.credit === g.root)!.asks), groups.map((g) => g.due ? "changed" : null), `the amount changed, so both have to be spoken about: ${what}`);
        // Never more than was credited, in whatever ways together. What was promised is no more either.
        assert.ok(byHandNow + payer <= due && byHandNow + payer <= Math.max(1200 - gone, 0), `too much: ${what}`);
        // Never off the list while it is owed, and always somebody's: an operator's, the payer's, the processor's, or a question.
        assert.equal(owed, byHandNow + payer + (asked.length ? held : 0) + onWay - (way === "500 promised" && asked.includes("new") ? byHandNow : 0), `whose is it? ${what}`);
        assert.equal(owed - onWay, Math.min(due, room), what); assert.equal(Number((await run("SELECT public.trail_fare_return_owed($1) AS n", id)).rows[0].n), owed, what);
        if (asked.length && way !== "500 promised") assert.deepEqual([byHandNow, payer], [0, 0], `a question comes first: ${what}`);
        const is = (await run("SELECT public.trail_fare_open_case($1) AS listed,public.trail_fare_to_settle($1)<>'{}' OR public.trail_fare_blocks_new($1) AS due", id)).rows[0]; assert.equal(is.listed, is.due, `the list left something out, or invented it: ${what}`);
        // One that was taken back is owed again and on the list, whatever the processor returned by itself beside it. Only where that is as much, nobody knows which of the two it was, unless its message named it.
        if (lost && !also && !hand && !forIt && way !== "500 promised") assert.deepEqual([is.listed, seen[0]!.owes, seen[0]!.guess], [true, 500, state === "undone" && direct === 500], `it was taken back: ${what}`);
        await run("ROLLBACK"); tried++;
      }
    } finally { await run("ROLLBACK").catch(() => null); await c.end(); }
    assert.deepEqual([tried, await f.listed("ben")], [STATES.length * WAYS.length * OTHERS.length + (STATES.length * 8 + 2 * 12) * WAYS.length, null]);
  });
  it("K68b whatever an operator says when they close a case, and whatever happens after it: nobody is asked for or offered more than was credited and promised without what went back", async () => {
    const { f: _, id } = await paidBy("ben"), c = await w.session(), counts = { closed: 0, refused: 0 }; // 1200 were charged
    const run = (sql: string, ...values: unknown[]) => c.query(sql, values), at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    const report = (refunded: number, minute: number) => run("INSERT INTO public.trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) SELECT $1,now()+$3*interval '1 minute',$2,1200,max(state_rank),0,'succeeded' FROM public.trail_fare_observations WHERE instruction=$1", id, refunded, minute);
    const says = (answer: string, minor: number, credit: string | null, when: string, direct = 0) => run("INSERT INTO public.trail_fare_outside_returns(id,instruction,amount_minor,answer,credit,case_ref,credits,back_minor,bank_minor,direct_minor,recorded_by,recorded_at) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,'{}',0,0,$6,$7,$8)", id, minor, answer, credit, `CASE-${randomUUID().slice(0, 8)}`, direct, w.id.admin, when);
    const STATES = ["refused", "no answer", "no answer, and the report shows it", "no answer, and the report shows a part", "held", "offered", "offered, and money went back without a name", "undone"], OTHERS = [null, "refused", "held", "offered"], PROMISED = [0, 200, 500, 700, 900];
    const EVENTS = ["nothing", "it goes through", "it is sent by hand", "200 of it are sent by hand", "200 for something else", "the bank takes 300", "the processor returns 500"];
    try {
      for (const state of STATES) for (const also of OTHERS) for (const promised of PROMISED) for (const event of EVENTS) {
        await run("BEGIN"); const held: Record<string, object> = {};
        const add = async (credit: string, minor: number, how: string, when: string) => {
          if (how === "held" || how === "offered") held[credit] = { amount_minor: minor, at: when };
          else await run("INSERT INTO public.trail_fare_credit_requests(instruction,credit,amount_minor,command_key,asked_at,tried_at,operation,no_effect_event) VALUES($1,$2,$3,$4,$5,$5,$6,$7)", id, credit, minor, `trail-fare-credit:${credit}`, when, how === "undone" ? `op-${credit}` : null, how === "refused" ? "answer:illegal_state" : null);
        };
        const nameless = state === "offered, and money went back without a name" ? 100 : 0, before = state === "no answer, and the report shows it" ? 500 : state === "no answer, and the report shows a part" ? 300 : nameless;
        await add("first", 500, state.split(",")[0]!, at(-300)); if (also) await add("second", 400, also, at(-200));
        await run("UPDATE public.trail_fare_instructions SET held_credits=$2 WHERE id=$1", id, held);
        if (state === "undone") { await run("INSERT INTO public.trail_posted_fare_movements VALUES($1,'fake','op-first','refund',500,'USD',repeat('0',64))", id); await report(500, 1); await report(0, 2); }
        if (before) await report(before, 2);
        // Whoever released one knew what had gone back by then.
        if (state.startsWith("offered")) await says("nothing", 0, "first", at(-100), nameless); if (also === "offered") await says("nothing", 0, "second", at(-100), nameless);
        const now = async () => (await run("SELECT m.*,public.trail_fare_open_case($1) AS open FROM public.trail_fare_money($1) m", id)).rows[0];
        const said = (await run("SELECT public.trail_fare_operator_close($1,$2,'CASE-1',public.trail_fare_case_seen($2),$3) AS x", w.id.admin, id, promised)).rows[0].x, closed = said.closed === true; counts[closed ? "closed" : "refused"]++;
        const went = { "it goes through": 500, "it is sent by hand": 500, "200 of it are sent by hand": 200, "200 for something else": 200, "the bank takes 300": 300, "the processor returns 500": 500 }[event] ?? 0;
        const late = event === "it goes through"; if (late && !state.startsWith("no answer")) { await run("ROLLBACK"); continue; }
        if (late) { await run("UPDATE public.trail_fare_credit_requests SET operation='op-first' WHERE instruction=$1 AND credit='first'", id); await run("INSERT INTO public.trail_posted_fare_movements VALUES($1,'fake','op-first','refund',500,'USD',repeat('0',64))", id); await report(500, 5); }
        if (event.includes("sent by hand")) await says("sent", went, "first", at(1), 0); if (event === "200 for something else") await says("sent", 200, null, at(1), 0);
        if (event === "the bank takes 300") await run("SELECT public.trail_record_fare_dispute('fake',$1)", { disputeRef: "table-b", intentRef: (await intentOf(id)).intentRef, recipientRef: null, state: "lost", amount: { amountMinor: 300, currency: "USD" }, updatedAt: at(0), postsLoss: true });
        if (event === "the processor returns 500") await report(before + 500, 5);
        const m = await now(), [owed, byHandNow, payer, onWay] = [m.owed, m.by_hand, m.offered, m.way].map(Number) as [number, number, number, number], what = JSON.stringify({ state, also, promised, event, said, owed, byHandNow, payer, onWay, promises: [m.promised, m.void], open: m.open });
        const credited = 500 + (also ? 400 : 0);
        // Worked out here by itself. What an operator said was for something else is not for these. All other money may be, with or without a name.
        const elsewhere = event === "200 for something else" ? 200 : 0, back = (late ? 500 : before - nameless + went - elsewhere), pending = !closed && state.startsWith("no answer") && !late ? 500 - Math.min(before, 500) : 0;
        const promisedOther = closed ? Math.max(promised - (state.startsWith("offered") ? 0 : 500) - (also && also !== "offered" ? 400 : 0) - elsewhere, 0) : 0;
        // What was promised for something else is still to be sent, unless money came back without a name since: that can be it.
        const since = event.startsWith("the ") ? went : 0, most = Math.max(Math.max(500 - (back - since) - pending, 0) + (also ? 400 : 0) + promisedOther - since, 0);
        assert.ok(byHandNow + payer <= most, `too much: ${what}`); assert.ok(byHandNow + payer + back + nameless + elsewhere <= 1200, `more than was charged: ${what}`);
        // Never off the list while something that was credited has not gone back under its own name. One that was taken back stands again when the report shows it again.
        const forThese = (late || (state === "undone" && since) ? 500 : 0) + (event.includes("sent by hand") ? went : 0), left = 1200 - back - nameless - elsewhere; if (!pending && !(late && !also) && Math.min(credited - forThese, left) > 0) assert.ok(owed > 0 || m.open, `off the list: ${what}`);
        await run("ROLLBACK");
      }
    } finally { await run("ROLLBACK").catch(() => null); await c.end(); }
    assert.ok(counts.closed > 800 && counts.refused > 0, JSON.stringify(counts));
  });
  it("K68c whatever happened before the carrier states a credit: its payer can take it only when no money went back that nobody can account for", async () => {
    // K68 and K68b begin with credits that are held or released already. This is about what gets there.
    const BEFORE: [string, boolean, (f: Fare, id: string, ref: string) => Promise<unknown>][] = [["nothing", true, async () => null], ["a refund that went through", true, (f) => f.back("ben", 100)], ["a refund that was refused", true, (f) => refusedRefund(f, "ben", 100)],
      ["a refund that has not ended yet", true, (f) => asksBack(f, "ben", 100)], ["an entry", false, (f, _, ref) => byHand(f, "ben", 1, ref)], ["a wrong entry", false, async (f, _, ref) => other.call("correct", w.id.admin, (await byHand(f, "ben", 1, ref)).entry, ref)],
      ["a closed case", false, async (f, id, ref) => { await refusedRefund(f, "ben", 100); await closes(id, ref); }]];
    for (const [n, [before, clear, happens]] of BEFORE.entries()) for (const extra of [0, 1]) {
      const { f, id } = await paidBy("ben"), what = `${before}, and ${extra} by the processor itself`; await happens(f, id, `CASE-57${n}`);
      if (extra) await reports(id, ((await w.standing(id))?.refunded ?? 0) + extra, 5);
      const sent = (await refundsSent(id)).length; await credits(f, `door-${n}-${extra}`, 200); const [offer] = await takes(f), now = await row(f);
      if (clear && !extra) { assert.deepEqual([what, offer, (await refundsSent(id)).length], [what, 200, sent + 1]); continue; }
      const it = now.refunds.find((r: any) => r.credit !== undefined && r.amount === 200); assert.deepEqual([what, offer, await asksFor(f, "ben", worker), (await refundsSent(id)).length, it?.state, it?.owes, now.credit_held], [what, null, null, sent, "held", 200, true]);
      assert.equal((await nought(f, "ben", it.credit, `CASE-58${n}`)).error, undefined, what); assert.deepEqual([what, (await takes(f))[0], (await refundsSent(id)).length], [what, 200, sent + 1], "and once somebody said that it is other money, it can be taken");
    }
  });

  // ── and what the review of 8b5fd3409 found ─────────────────────────────────
  /** Somebody refunds money of this charge on the processor's own website. Nobody asked for that here. */
  const onItsSite = async (id: string, minor: number) => { const r = await w.processor.refundPayment({ intent: await intentOf(id), idempotencyKey: `site-${randomUUID()}`, amountMinor: minor, reason: "service_unavailable", refundPlatformFee: false, reverseTransfer: false } as any); assert.equal(r.status, "ok"); };
  const refundOf = async (f: Fare, credit: string) => { const r = (await row(f)).refunds.find((x: any) => x.credit === credit); return r && [r.state, r.owes, r.asks]; };
  /** The processor says about a refund that is in the books that it failed after all, and its report shows less. */
  const failsLate = async (id: string, credit: string, refunded: number, minutes: number) => {
    await reports(id, refunded, minutes); const r = (await w.all<any>("SELECT command_key,operation,amount_minor FROM public.trail_fare_credit_requests WHERE instruction=$1 AND credit=$2", [id, credit]))[0];
    const said = [id, await intentOf(id), { command_key: r.command_key, operation: r.operation, event: `evt-failed-${credit}`, state: "failed", currency: "USD", amount_minor: Number(r.amount_minor) }];
    // As the server does it (reconcileFareCredit).
    return (await w.one("SELECT public.trail_reconcile_fare_credit($1,'fake',$2,$3)", said)) === true || w.one("SELECT public.trail_fare_late_credit($1,'fake',$2,$3)", said);
  };
  it("K70 a refund made on the processor's own site stays what it is while another one is asked for, accepted and done", async () => {
    for (const heard of ["its message came", "only the report shows it"] as const) {
      const message = async () => { if (heard === "its message came") await w.deliver(other); };
      const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 300); const [first] = await named(f, "ben"); await onItsSite(id, 300); await message(); await f.row("ben");
      assert.equal((await sameMoney(id, first!, null, "CASE-600")).owed, 0, heard); const next = await credits(f, `next-600-${heard.length}`, 500); assert.equal((await nought(f, "ben", next, "CASE-600")).owed, 500);
      const stands = async (step: string, state: string) => { const now = await row(f); assert.deepEqual([heard, step, now.by_hand, now.refunded_directly, await refundOf(f, first!), (await refundOf(f, next))![0]], [heard, step, 0, 300, ["refused", 0, null], state]); };
      await stands("released", "offered"); w.loseReply("refundPayment", "before"); await assert.rejects(asksFor(f, "ben", await w.worker()), WorkerGone); await stands("asked for", "asked");
      await triesAgain(id); await stands("asked for two hours ago", "asked"); await other.call("tick"); await stands("accepted", "accepted"); await w.deliver(other); await stands("done", "done"); assert.equal((await row(f)).return_owed, 0);
      // Nobody has said yet what it was, and another refund is already on its way.
      for (const how of ["accepted", "asked"] as const) {
        const g = await paidBy("ben"); if (how === "asked") { w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(g.f, "ben", 400, await w.worker()), WorkerGone); } else await asksBack(g.f, "ben", 400);
        await refusedRefund(g.f, "ben", 300); await onItsSite(g.id, 300); if (heard === "its message came" && how === "asked") await w.deliver(other); await g.f.row("ben"); await triesAgain(g.id);
        const lost = (await row(g.f)).refunds.find((r: any) => r.amount === 300), now = await row(g.f);
        assert.deepEqual([heard, how, now.by_hand, now.refunded_directly, lost.state, lost.asks], [heard, how, 0, 300, "refused", "back"]);
      }
    }
    // The same amount and no answer yet: that can be the refund itself, so it is not called anything else.
    const h = await paidBy("ben"); w.loseReply("refundPayment", "after"); await assert.rejects(asksBack(h.f, "ben", 300, await w.worker()), WorkerGone); await h.f.row("ben"); assert.equal((await w.one("SELECT public.trail_fare_direct($1)", [h.id])), "0");
    // An operator named it before the other one was asked for, so it stays that, also with the same amount.
    const k = await paidBy("ben"); await refusedRefund(k.f, "ben", 300); const [was] = await named(k.f, "ben"); await onItsSite(k.id, 300); await w.deliver(other); await k.f.row("ben"); await sameMoney(k.id, was!, null, "CASE-601"); const twin = await credits(k.f, "twin-601", 300);
    await nought(k.f, "ben", twin, "CASE-601"); w.loseReply("refundPayment", "before"); await assert.rejects(asksFor(k.f, "ben", await w.worker()), WorkerGone); assert.deepEqual([await refundOf(k.f, was!), (await row(k.f)).by_hand], [["refused", 0, null], 0]);
    // Until the processor takes it back.
    await reports(k.id, 0, 5); assert.deepEqual([await refundOf(k.f, was!), (await row(k.f)).by_hand], [["refused", 300, null], 300]);
  });
  it("K70b the question what money was that the processor returned by itself ends with the answer, also after a refund was refused late and its case was closed", async () => {
    const { f, id } = await paidBy("ben"); w.processor.control.script.rejectNextFareRefund(); await asksBack(f, "ben", 300); await w.deliver(other); assert.deepEqual((await row(f)).refunds.map((r: any) => r.state), ["refused"]); assert.deepEqual(await closes(id, "CASE-602"), { closed: true });
    await onItsSite(id, 300); await w.deliver(other); const [first] = await named(f, "ben"), next = await credits(f, "next-602", 500); assert.deepEqual([await refundOf(f, first!), await refundOf(f, next)], [["refused", 300, "back"], ["held", 500, "back"]]);
    assert.equal((await sameMoney(id, first!, null, "CASE-602")).owed, 500); assert.equal((await nought(f, "ben", next, "CASE-602")).owed, 500);
    assert.deepEqual([await refundOf(f, first!), await refundOf(f, next), (await takes(f))[0]], [["refused", 0, null], ["offered", 500, null], 500]);
    // A refund that had gone through by then is no part of that money.
    const g = await paidBy("ben"); await g.f.back("ben", 100); await refusedRefund(g.f, "ben", 500); await onItsSite(g.id, 300); await w.deliver(other); const [, lost] = await named(g.f, "ben"); assert.deepEqual(await refundOf(g.f, lost!), ["refused", 500, "back"]);
    assert.equal((await sameMoney(g.id, lost!, null, "CASE-603")).owed, 200); assert.deepEqual([await refundOf(g.f, lost!), (await row(g.f)).by_hand], [["refused", 200, null], 200]);
  });
  it("K71 an amount that the carrier changes after a part was sent asks about both sides: nothing is sent or taken until somebody said what it means", async () => {
    for (const last of [700, 590]) {
      const { f, id, first } = await givenUp(500, "CASE-610", 0); await w.deliver(other); assert.equal((await refundOf(f, first))![0], "done"); const second = await credits(f, `anew-610-${last}`, 600);
      assert.equal((await sameMoney(id, first, second, "CASE-610")).owed, 100); assert.equal((await sends(f, "ben", 100, "CASE-610", second)).owed, 0);
      await credits(f, second, last); let now = await row(f); assert.deepEqual([last, now.by_hand, now.payer_can_take, now.credit_held, (await refundOf(f, second))![2]], [last, 0, 0, true, "changed"]);
      assert.deepEqual([last, await sends(f, "ben", 10, "CASE-611", second), await nought(f, "ben", second, "CASE-610"), await takes(f)], [last, { error: "unclear" }, { error: "sent_for_it" }, [null, null]]);
      assert.equal((await other.call("replaced", w.id.admin, id, { entry: randomUUID(), case: "CASE-610", credit: first, same_as: second, smaller: true })).owed, Math.max(last - 600, 0)); now = await row(f); assert.deepEqual([last, now.by_hand, now.credit_held], [last, Math.max(last - 600, 0), false]);
    }
    // The money is on record under the other name.
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); const [first] = await named(f, "ben"); await closes(id, "CASE-612"); const second = await credits(f, "anew-612", 500);
    assert.equal((await sends(f, "ben", 500, "CASE-612", second)).owed, 500); assert.equal((await sameMoney(id, second, first!, "CASE-612")).owed, 0); await credits(f, second, 600);
    assert.deepEqual([await refundOf(f, first!), await refundOf(f, second), (await row(f)).by_hand], [["refused", 500, "changed"], ["held", 100, "changed"], 0]);
    assert.deepEqual([await nought(f, "ben", first!, "CASE-612"), await nought(f, "ben", second, "CASE-612"), await sends(f, "ben", 100, "CASE-613", first!)], [{ error: "sent_for_it" }, { error: "sent_for_it" }, { error: "unclear" }]);
    assert.equal((await sameMoney(id, first!, second, "CASE-612")).owed, 100); assert.deepEqual([(await row(f)).by_hand, await refundOf(f, second)], [100, ["short", 100, null]]);
    // They were never the same: then the entry was wrong, and saying so is an answer as well.
    await credits(f, second, 700); const link = await w.one("SELECT id FROM public.trail_fare_outside_returns WHERE instruction=$1 AND same_as=$2", [id, second]), older = await w.one("SELECT id FROM public.trail_fare_outside_returns WHERE instruction=$1 AND same_as=$2", [id, first]);
    for (const entry of [link, older]) await other.call("correct", w.id.admin, entry, "CASE-614"); assert.deepEqual([await refundOf(f, first!), await refundOf(f, second)], [["refused", 500, null], ["short", 200, null]]);
    // What was the same as the changed one is asked about too, also after that one was called the same as a third.
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 300); const [a] = await named(g.f, "ben"); await closes(g.id, "CASE-615"); const b = await credits(g.f, "b-615", 300); await sends(g.f, "ben", 300, "CASE-615", b); await sameMoney(g.id, b, a!, "CASE-615"); await credits(g.f, b, 400);
    const third = await credits(g.f, "c-615", 400); await sameMoney(g.id, b, third, "CASE-615"); assert.deepEqual([(await refundOf(g.f, a!)), (await row(g.f)).by_hand], [["refused", 300, "changed"], 0]);
    assert.equal((await other.call("replaced", w.id.admin, g.id, { entry: randomUUID(), case: "CASE-615", credit: a, same_as: third, smaller: true })).owed, 100); assert.deepEqual([(await row(g.f)).by_hand, (await row(g.f)).credit_held], [100, false]);
  });
  it("K72 a credit that does not fit into what is left is put before an operator, and is owed as far as something is left", async () => {
    for (const [how, happens, minor, owed] of [["money that the processor returned by itself", (f: Fare, id: string) => onItsSite(id, 300).then(() => w.deliver(other)).then(() => f.row("ben")), 1200, 900], ["a refund that went through", (f: Fare) => f.back("ben", 500), 800, 700]] as const) {
      const { f, id } = await paidBy("ben"); await happens(f, id); const credit = await credits(f, `large-620-${minor}`, minor), now = await f.listed("ben");
      assert.deepEqual([how, now?.credit_held, now?.case_open, now?.return_owed, now?.by_hand, await takes(f)], [how, true, true, owed, 0, [null, null]]);
      assert.equal((await nought(f, "ben", credit, "CASE-620")).owed, owed); const after = await f.listed("ben"); assert.deepEqual([how, after?.by_hand, after?.payer_can_take, after?.credit_short, await takes(f)], [how, owed, 0, true, [null, null]]);
      assert.deepEqual([await sends(f, "ben", owed + 1, "CASE-620", credit), (await sends(f, "ben", owed, "CASE-620", credit)).owed, await f.listed("ben")], [{ error: "too_much" }, 0, null]);
    }
    // One that fits is still the payer's, without anybody.
    const g = await paidBy("ben"); await g.f.back("ben", 500); await credits(g.f, "fits-621", 700); assert.equal((await takes(g.f))[0], 700);
  });
  it("K73 a case that promised money before the carrier credited any: a credit that comes later can be that money, and never both are asked for", async () => {
    // Nobody had asked for a refund when the case was closed, so what it promised was for no refund in particular.
    const promised = async (ref: string) => {
      const f = await fareOf({ shares: { ana: 600, ben: 600 } }), id = f.ids.ana!; await f.hold("ana", "ben"); await f.act("ana", "capture"); await f.act("ben", "withdraw"); await other.call("operator", w.id.admin, f.ids.ben, ref);
      assert.deepEqual(await closes(id, ref, 300), { closed: true }); f.booking.credit(`later-${ref}`, "ana", 300); await f.row("ana"); return { f, id, credit: `later-${ref}` };
    };
    const now = async (id: string) => { const r = (await found(id))[0]; return { owed: r.return_owed, by_hand: r.by_hand, promised: r.case_by_hand, void: r.promise_void, payer: r.payer_can_take, asks: r.refunds[0].asks }; };
    const a = await promised("CASE-630"); assert.deepEqual(await now(a.id), { owed: 300, by_hand: 0, promised: 0, void: 300, payer: 0, asks: "new" }, "a question, and 300 once");
    assert.deepEqual(await nought(a.f, "ana", a.credit, "CASE-631"), { error: "other_case", case: "CASE-630" }, "whoever promised it has to say whether it is that money");
    // They sent it, and record it for the credit.
    assert.equal((await sends(a.f, "ana", 300, "CASE-630", a.credit)).owed, 0); assert.equal(await a.f.listed("ana"), null); assert.deepEqual(await now(a.id), { owed: 0, by_hand: 0, promised: 0, void: 0, payer: 0, asks: null });
    // It is what they promised, and they have not sent it yet: they say it again, for the credit now.
    const b = await promised("CASE-632"); assert.deepEqual(await closes(b.id, "CASE-632", 300), { closed: true }); assert.deepEqual(await now(b.id), { owed: 300, by_hand: 300, promised: 300, void: 0, payer: 0, asks: "new" });
    assert.equal((await sends(b.f, "ana", 300, "CASE-632", b.credit)).owed, 0); assert.equal(await b.f.listed("ana"), null);
    // It is other money: both go back.
    const c = await promised("CASE-633"); assert.equal((await nought(c.f, "ana", c.credit, "CASE-633")).owed, 600); assert.deepEqual(await now(c.id), { owed: 600, by_hand: 300, promised: 300, void: 0, payer: 300, asks: null });
    // Only a part of the promise was for it.
    const d = await promised("CASE-634"); assert.equal((await sends(d.f, "ana", 200, "CASE-634", d.credit)).owed, 200); assert.deepEqual([(await now(d.id)).by_hand, (await now(d.id)).promised], [200, 100], "100 of the credit, and 100 of the promise");
    // Another case had sent it already. What this one promised may be the same money, so nobody is asked to send it until this one says so.
    const e = await promised("CASE-635"); assert.equal((await sends(e.f, "ana", 300, "CASE-636", e.credit, true)).owed, 300); assert.deepEqual(await now(e.id), { owed: 300, by_hand: 0, promised: 0, void: 300, payer: 0, asks: null });
    assert.deepEqual([await closes(e.id, "CASE-635"), await e.f.listed("ana")], [{ closed: true }, null], "it was that money");
    const g = await promised("CASE-637"); await sends(g.f, "ana", 300, "CASE-638", g.credit, true); assert.deepEqual(await closes(g.id, "CASE-637", 300), { closed: true }); assert.deepEqual(await now(g.id), { owed: 300, by_hand: 300, promised: 300, void: 0, payer: 0, asks: null }, "it is other money");
  });
  it("K74 a refund that the processor made by itself and took back is a case each time, also when an earlier and larger one was made good by hand", async () => {
    const { f, id } = await paidBy("ben"); await reports(id, 500, -30); await reports(id, 0, -25); assert.equal((await f.listed("ben")).refund_undone, true); await byHand(f, "ben", 500, "CASE-640"); assert.equal(await f.listed("ben"), null);
    await reports(id, 200, 5); assert.equal((await f.listed("ben"))?.refund_undone ?? false, false); await reports(id, 0, 10); const again = await f.listed("ben"); assert.deepEqual([again?.refund_undone, again?.case_open], [true, true], "these 200 are missing, and nobody sent them");
  });
  it("K75 a released credit that the carrier states no more goes back by hand, because the payer is offered only the one that it states now", async () => {
    const { f, id } = await givenUp(100, "CASE-650", 0, "refused"); await w.deliver(other); const one = await credits(f, "one-650", 300); await nought(f, "ben", one, "CASE-650"); assert.equal((await f.row("ben")).refund_offer?.amount_minor, 300);
    const two = await credits(f, "two-650", 200); assert.deepEqual([await refundOf(f, one), await refundOf(f, two)], [["short", 300, null], ["held", 200, "new"]]); assert.ok((await row(f)).maybe_replaced.includes(one), "it may be the same money, stated anew");
    await nought(f, "ben", two, "CASE-650"); assert.equal((await takes(f))[0], 200); await w.deliver(other); const now = await row(f); assert.deepEqual([(await f.row("ben")).refund_offer, now.payer_can_take, await refundOf(f, one), await refundOf(f, two)], [null, 0, ["short", 300, null], ["done", 0, null]]);
    // The second one was the first one, stated anew. Then the payer takes that one, and nothing goes back by hand.
    const h = await givenUp(100, "CASE-653", 0, "refused"); await w.deliver(other); await credits(h.f, "one-653", 300); await nought(h.f, "ben", "one-653", "CASE-653"); await credits(h.f, "two-653", 300); assert.equal((await sameMoney(h.id, "one-653", "two-653", "CASE-653")).owed, 400);
    assert.equal((await nought(h.f, "ben", "two-653", "CASE-653")).owed, 400); assert.deepEqual([(await row(h.f)).payer_can_take, (await takes(h.f))[0]], [300, 300]); await w.deliver(other); assert.deepEqual([(await row(h.f)).return_owed, (await row(h.f)).by_hand], [100, 100], "only what was refused at first");
    // The carrier states the first one again: then the payer can take it after all. Not once it was sent by hand.
    const g = await givenUp(100, "CASE-651", 0, "refused"); await w.deliver(other); await credits(g.f, "one-651", 300); await nought(g.f, "ben", "one-651", "CASE-651"); await credits(g.f, "two-651", 200); await credits(g.f, "one-651", 300);
    assert.deepEqual([await refundOf(g.f, "one-651"), (await g.f.row("ben")).refund_offer?.amount_minor], [["offered", 300, null], 300]); await credits(g.f, "two-651", 200); await sends(g.f, "ben", 300, "CASE-652", "one-651"); await credits(g.f, "one-651", 300);
    assert.deepEqual([await refundOf(g.f, "one-651"), await takes(g.f), await w.one("SELECT NOT held_credits->'one-651'?'past' AND held_credits->'two-651'?'past' FROM public.trail_fare_instructions WHERE id=$1", [g.id])], [["by_hand", 0, null], [null, null], true]);
  });
  it("K76 the processor says which refund it took back: that one is owed again, and not the last one", async () => {
    const start = async () => { const p = await paidBy("ben"); await p.f.back("ben", 300); await p.f.back("ben", 500); const [one, two] = (await w.all("SELECT credit FROM public.trail_fare_credit_requests WHERE instruction=$1 ORDER BY asked_at", [p.id])).map((r: any) => r.credit) as string[]; return { ...p, one: one!, two: two! }; };
    const guess = async (f: Fare, credit: string) => (await row(f)).refunds.find((r: any) => r.credit === credit).guess;
    const a = await start(); assert.equal(await failsLate(a.id, a.one, 500, 1), true); assert.deepEqual([await refundOf(a.f, a.one), await refundOf(a.f, a.two), (await row(a.f)).by_hand, await guess(a.f, a.one)], [["undone", 300, null], ["done", 0, null], 300, false]);
    // The same message again, or an older one after it, changes nothing.
    assert.equal(await failsLate(a.id, a.one, 500, 1), true); const r = (await w.all<any>("SELECT command_key,operation FROM public.trail_fare_credit_requests WHERE instruction=$1 AND credit=$2", [a.id, a.one]))[0];
    const late = async (more: object) => w.one("SELECT public.trail_fare_late_credit($1,'fake',$2,$3)", [a.id, await intentOf(a.id), { command_key: r.command_key, operation: r.operation, event: "evt-old", state: "succeeded", currency: "USD", amount_minor: 300, ...more }]);
    assert.deepEqual([await late({}), await late({ operation: "another", state: "failed" }), await late({ amount_minor: 299, state: "failed" }), await late({ currency: "EUR", state: "failed" }), await late({ state: "pending" }), await refundOf(a.f, a.one)], [true, false, false, false, false, ["undone", 300, null]]);
    assert.equal((await sends(a.f, "ben", 300, "CASE-660", a.one)).owed, 0); const after = await row(a.f); assert.deepEqual([after.by_hand, after.returned_twice, await a.f.listed("ben")], [0, false, null]);
    // Its message does not come: then the amount says which one it was.
    const b = await start(); await reports(b.id, 500, 1); assert.deepEqual([await refundOf(b.f, b.one), await refundOf(b.f, b.two), await guess(b.f, b.one)], [["undone", 300, null], ["done", 0, null], false]);
    // Two are as much: then nobody knows, and the list says so.
    const e = await paidBy("ben"); await e.f.back("ben", 300); await e.f.back("ben", 300); await reports(e.id, 300, 1); assert.deepEqual((await row(e.f)).refunds.map((x: any) => [x.state, x.owes, x.guess]), [["done", 0, false], ["undone", 300, true]]);
    // Only one can have been taken back, or all were.
    const c = await paidBy("ben"); await c.f.back("ben", 300); await reports(c.id, 0, 1); assert.deepEqual((await row(c.f)).refunds.map((x: any) => [x.state, x.guess]), [["undone", false]]); await reports(b.id, 0, 2); assert.deepEqual([await guess(b.f, b.one), await guess(b.f, b.two)], [false, false]);
    // What the processor returned by itself stands, and is no part of the one that failed.
    const d = await paidBy("ben"); await d.f.back("ben", 500); await onItsSite(d.id, 300); await w.deliver(other); await d.f.row("ben"); const [only] = await named(d.f, "ben"); assert.equal(await failsLate(d.id, only!, 300, 1), true);
    assert.deepEqual([await refundOf(d.f, only!), (await row(d.f)).refunded_directly, (await row(d.f)).by_hand], [["undone", 500, "back"], 300, 0]); assert.equal((await sameMoney(d.id, only!, null, "CASE-661")).owed, 200);
  });
  it("K77 one transfer for two refunds is recorded for each of them under the same case", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 300); await refusedRefund(f, "ben", 200); const all = (await row(f)).refunds, [big, small] = [300, 200].map((n) => all.find((r: any) => r.amount === n).credit);
    assert.deepEqual(await closes(id, "CASE-670", 500), { closed: true });
    assert.deepEqual([await sends(f, "ben", 500, "CASE-670", big), await sends(f, "ben", 500, "CASE-670", null), await sends(f, "ben", 301, "CASE-671", big)], [{ error: "split" }, { error: "split" }, { error: "other_case", case: "CASE-670" }], "neither is what happened");
    const entry = randomUUID(), first = await sends(f, "ben", 300, "CASE-670", big, false, entry); assert.equal(first.owed, 200); const second = await sends(f, "ben", 200, "CASE-670", small); assert.equal(second.owed, 0); assert.notEqual(first.entry, second.entry);
    assert.deepEqual([(await sends(f, "ben", 300, "CASE-670", big)).entry, (await sends(f, "ben", 200, "CASE-670", small)).entry, await sends(f, "ben", 100, "CASE-670", small)], [entry, second.entry, { error: "other_entry" }], "each counts once");
    assert.deepEqual([await sends(f, "ben", 300, "CASE-670", small, false, entry), await sends(f, "ben", 300, "CASE-670", null, false, entry)], [{ error: "other_entry" }, { error: "other_entry" }], "the same entry is about the same refund");
    const now = await row(f); assert.deepEqual([now.by_hand, now.case_by_hand, now.returned_twice, now.returned_outside, await f.listed("ben")], [0, 0, false, 500, null]);
    // A part of it was for something that nobody credited.
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 300); await closes(g.id, "CASE-672", 400); const [only] = await named(g.f, "ben"); assert.deepEqual([await sends(g.f, "ben", 400, "CASE-672", only!), await sends(g.f, "ben", 101, "CASE-672", null)], [{ error: "split" }, { error: "split" }]);
    assert.deepEqual([(await sends(g.f, "ben", 300, "CASE-672", only!)).owed, (await sends(g.f, "ben", 100, "CASE-672", null)).owed, await g.f.listed("ben")], [100, 0, null]);
    // It went for one of them after all, or for neither: that can be said as well.
    const h = await paidBy("ben"); await refusedRefund(h.f, "ben", 300); await refusedRefund(h.f, "ben", 200); await closes(h.id, "CASE-673", 500); assert.deepEqual([await sends(h.f, "ben", 500, "CASE-673", null, true), (await other.call("byHand", w.id.admin, h.f.ids.ben, { entry: randomUUID(), case: "CASE-673", amount_minor: 500, credit: null, whole: true })).owed], [{ error: "split" }, 500]);
  });
  it("K78 a refund that an entry ended, but not all of it: it is a case, so that somebody can say that they send the rest", async () => {
    const lost = async (sent: number, ref: string) => { const p = await paidBy("ben"); w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(p.f, "ben", 500, await w.worker()), WorkerGone); await triesAgain(p.id); const [credit] = await named(p.f, "ben"), said = await sends(p.f, "ben", sent, ref, credit!, true); assert.equal(said.owed, 500 - sent); return { ...p, credit: credit!, said }; };
    const a = await lost(200, "CASE-680"), now = await a.f.listed("ben"); assert.deepEqual([now.case_open, now.case_closed_ref, now.by_hand, now.refund_ended], [true, null, 300, true]);
    assert.deepEqual([await closes(a.id, "CASE-681", 300), await closes(a.id, "CASE-682", 300)], [{ closed: true }, { error: "already_closed", case: "CASE-681" }], "and nobody else sends it as well"); assert.equal((await sends(a.f, "ben", 300, "CASE-681", a.credit)).owed, 0); assert.equal(await a.f.listed("ben"), null);
    // The entry was for another payment.
    const b = await lost(500, "CASE-683"); assert.equal(await b.f.listed("ben"), null); await other.call("correct", w.id.admin, b.said.entry, "CASE-684"); const back = await b.f.listed("ben"); assert.deepEqual([back.case_open, back.by_hand, back.refund_ended], [true, 500, true]); assert.deepEqual(await closes(b.id, "CASE-684", 500), { closed: true });
    // Whoever takes over one that was given up hears that it may have gone through, as the first one does.
    const c = await givenUp(500, "CASE-685", 0, "before"), taken = await c.f.listed("ben"); assert.deepEqual([taken.case_open, taken.refund_unanswered, taken.refund_ended, taken.by_hand], [false, false, true, 500]);
    assert.deepEqual(await closes(c.id, "CASE-686", 500), { closed: true }); await sends(c.f, "ben", 500, "CASE-686", c.first); assert.equal((await row(c.f)).refund_ended, false);
    // A case was closed before that, for something else. Then it is no new case, and anybody can say that they send the rest.
    const d = await paidBy("ben"); await refusedRefund(d.f, "ben", 300); const [old] = await named(d.f, "ben"); await closes(d.id, "CASE-687", 300); assert.equal((await sends(d.f, "ben", 300, "CASE-687", old!)).owed, 0);
    const later = await credits(d.f, "later-687", 500); await nought(d.f, "ben", later, "CASE-687"); w.loseReply("refundPayment", "before"); await assert.rejects(asksFor(d.f, "ben", await w.worker()), WorkerGone); await triesAgain(d.id);
    assert.equal((await sends(d.f, "ben", 200, "CASE-688", later, true)).owed, 300); const rest = await d.f.listed("ben"); assert.deepEqual([rest.case_open, rest.by_hand, rest.refund_ended], [false, 300, true]);
    assert.deepEqual([await closes(d.id, "CASE-688", 300), (await sends(d.f, "ben", 300, "CASE-689", later)).error, (await sends(d.f, "ben", 300, "CASE-688", later)).error], [{ closed: true }, "other_case", "other_entry"], "a second transfer for the same refund needs a reference of its own");
    assert.equal((await sends(d.f, "ben", 300, "CASE-688-2", later, true)).owed, 0); assert.equal(await d.f.listed("ben"), null);
  });
  it("K79 what another case promised to send for a refund is not settled by calling that refund the same as another one", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 300); const [first] = await named(f, "ben"); assert.deepEqual(await closes(id, "CASE-690", 300), { closed: true }); const later = await credits(f, "later-690", 300);
    assert.deepEqual([await sameMoney(id, first!, later, "CASE-691"), await sameMoney(id, later, first!, "CASE-691")], [{ error: "other_case", case: "CASE-690" }, { error: "other_case", case: "CASE-690" }]); assert.equal((await entries(id)).length, 0);
    assert.equal((await sameMoney(id, later, first!, "CASE-690")).owed, 300); assert.equal((await row(f)).by_hand, 300);
  });
  it("K80 the carrier changes a credit that was asked for already: it may not, so an operator hears of it", async () => {
    const { f, id } = await paidBy("ben"); await f.back("ben", 500); assert.equal(await f.listed("ben"), null); const [credit] = await named(f, "ben"); await credits(f, credit!, 700);
    const now = await f.listed("ben"); assert.deepEqual([now?.credit_changed, now?.case_open, now?.return_owed, now?.refunds.map((r: any) => [r.amount, r.state])], [true, true, 0, [[500, "done"]]], "what is on record stands"); assert.deepEqual(await takes(f), [null, null]);
    assert.deepEqual([await closes(id, "CASE-700"), await f.listed("ben")], [{ closed: true }, null]); await credits(f, credit!, 700); assert.equal(await f.listed("ben"), null); await credits(f, credit!, 800); assert.equal((await f.listed("ben"))?.credit_changed, true, "another amount is another case");
    await credits(f, credit!, 500); assert.deepEqual([await f.listed("ben"), await w.one("SELECT held_credits->$2->'amount_minor' FROM public.trail_fare_instructions WHERE id=$1", [id, credit])], [null, 500], "it says the first amount again");
    assert.equal(await w.one("SELECT held_credits->$2 ?| ARRAY['now','past'] FROM public.trail_fare_instructions WHERE id=$1", [id, credit]), false);
  });
  it("K81 what is recorded while a case is being closed counts as recorded after it, although it was sent before", async () => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } }), id = f.ids.ana!; await f.hold("ana", "ben"); await f.act("ana", "capture"); await f.act("ben", "withdraw"); await other.call("operator", w.id.admin, f.ids.ben, "CASE-710");
    const closing = await w.session();
    try {
      await closing.query("BEGIN"); await closing.query("SELECT pg_advisory_xact_lock(hashtextextended($1,4104))", [f.trip]); let done = false;
      const sending = sends(f, "ana", 300, "CASE-710", null, true).then((r: any) => { done = true; return r; });
      while (!done && !(await w.one<number>("SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'"))) await new Promise((next) => setTimeout(next, 20));
      assert.equal(done, false); assert.equal((await closing.query("SELECT public.trail_fare_operator_close($1,$2,'CASE-710',public.trail_fare_case_seen($2),300) AS x", [w.id.admin, id])).rows[0].x.closed, true); await closing.query("COMMIT");
      assert.equal((await sending).owed, 0); assert.equal(await f.listed("ana"), null);
    } finally { await closing.end(); }
  });
  it("K82 the list asks what has to be settled only where something can be: one sign of it is enough", async () => {
    const signs = (id: string) => w.one<string[]>(`SELECT array_remove(ARRAY[CASE WHEN g.held_credits<>'{}' THEN 'held' END,CASE WHEN EXISTS(SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction=g.id) THEN 'asked' END,
      CASE WHEN EXISTS(SELECT FROM public.trail_fare_outside_returns e WHERE e.instruction=g.id) THEN 'by hand' END,CASE WHEN EXISTS(SELECT FROM public.trail_fare_observations o WHERE o.instruction=g.id AND o.refunded>0) THEN 'reported' END],NULL) FROM public.trail_fare_instructions g WHERE g.id=$1`, [id]);
    const none = await paidBy("ben"); assert.deepEqual([await signs(none.id), await none.f.listed("ben")], [[], null]);
    // What was credited is on record as well when somebody asks for it. Without that it is found by the request.
    const asked = await paidBy("ben"); await refusedRefund(asked.f, "ben", 300); await w.all("UPDATE public.trail_fare_instructions SET held_credits='{}' WHERE id=$1", [asked.id]); assert.deepEqual([await signs(asked.id), (await asked.f.listed("ben"))?.case_open], [["asked"], true]);
    const hand = await paidBy("ben"); assert.equal((await sends(hand.f, "ben", 500, "CASE-720", null, true)).owed, 0); assert.equal(await hand.f.listed("ben"), null); await bankSays(hand.id, "K82", "lost", 300, 1);
    const both = await hand.f.listed("ben"); assert.deepEqual([await signs(hand.id), both?.case_open, both?.bank_after_return], [["by hand"], true, true]);
    const site = await paidBy("ben"); await onItsSite(site.id, 300); await w.deliver(other); assert.equal(await site.f.listed("ben"), null); await reports(site.id, 0, 1); const undone = await site.f.listed("ben"); assert.deepEqual([await signs(site.id), undone?.case_open, undone?.refund_undone], [["reported"], true, true]);
    const f = await fareOf({ shares: { ana: 600, ben: 600 } }), id = f.ids.ana!; await f.hold("ana", "ben"); await f.act("ana", "capture"); await f.act("ben", "withdraw"); await other.call("operator", w.id.admin, f.ids.ben, "CASE-721"); assert.deepEqual([await signs(id), (await f.listed("ana"))?.case_open], [[], true], "somebody else does not pay");
    assert.deepEqual(await closes(id, "CASE-721"), { closed: true }); assert.equal(await f.listed("ana"), null); f.booking.credit("held-721", "ana", 500); await f.row("ana"); const waits = await f.listed("ana"); assert.deepEqual([await signs(id), waits?.case_open, waits?.refunds.map((r: any) => r.state)], [["held"], true, ["held"]]);
  });


  it("K83 once a credit had to wait for an operator, the next one waits as well, also when it would fit by itself", async () => {
    const { f, id } = await paidBy("ben"); await f.back("ben", 500); await credits(f, "large-730", 800); assert.equal((await f.listed("ben"))?.credit_held, true); await credits(f, "small-730", 100);
    const now = await f.listed("ben"); assert.deepEqual([await takes(f), now?.credit_held, now?.maybe_replaced, now?.refunds.filter((r: any) => r.state === "held").map((r: any) => [r.credit, r.asks]).sort()], [[null, null], true, [], [["large-730", "new"], ["small-730", "new"]]], "it can be the same money, corrected, and that is the question already");
  });

  it("K84 what an operator said about money that the processor returned by itself ends when the processor takes it back: the next refund of ours is seen as ours", async () => {
    const { f, id } = await paidBy("ben"); await onItsSite(id, 300); await f.row("ben"); assert.equal((await sends(f, "ben", 100, "CASE-740", null, true)).owed, 0); assert.equal((await row(f)).refunded_directly, 300, "nothing of it is in the books yet");
    await reports(id, 0, 1); const credit = await credits(f, "after-740", 300); await nought(f, "ben", credit, "CASE-740"); w.loseReply("refundPayment", "after"); await assert.rejects(asksFor(f, "ben", await w.worker()), WorkerGone);
    await reports(id, 300, 2); const now = await row(f); assert.deepEqual([now.refunded_directly, now.by_hand, await refundOf(f, credit)], [0, 0, ["asked", 0, null]], "it went through, only its answer is lost");
  });

  it("K85 a refund that nobody knew of is ours once its message comes, also where an operator had spoken about that money: the next one is seen as ours as well", async () => {
    const { f, id, first } = await givenUp(300, "CASE-750", 0, "after"); await f.row("ben"); assert.equal((await row(f)).refunded_directly, 300, "nobody knows yet that it was this one"); await sends(f, "ben", 100, "CASE-750", null, true);
    await w.deliver(other); assert.deepEqual([(await row(f)).refunded_directly, await refundOf(f, first)], [0, ["done", 0, null]]);
    const credit = await credits(f, "next-750", 200); await nought(f, "ben", credit, "CASE-750"); w.loseReply("refundPayment", "after"); await assert.rejects(asksFor(f, "ben", await w.worker()), WorkerGone); await f.row("ben");
    const now = await row(f); assert.deepEqual([now.refunded_directly, now.by_hand, await refundOf(f, credit)], [0, 0, ["asked", 0, null]], "it went through, only its answer is lost");
  });

  it("K86 a refund that went through, but whose answer is lost, leaves the rest of the charge for the payer: it is not counted twice", async () => {
    const { f, id } = await paidBy("ben"); await sends(f, "ben", 100, "CASE-760", null, true); const first = await credits(f, "first-760", 500); await nought(f, "ben", first, "CASE-760");
    w.loseReply("refundPayment", "after"); await assert.rejects(asksFor(f, "ben", await w.worker()), WorkerGone); await f.row("ben"); const second = await credits(f, "second-760", 600); await nought(f, "ben", second, "CASE-760");
    assert.deepEqual([await refundOf(f, first), await refundOf(f, second), (await row(f)).by_hand], [["asked", 0, null], ["offered", 600, null], 0], "500, 100 by hand and 600 are the whole charge");
    assert.equal((await takes(f))[0], 600); await w.deliver(other); assert.deepEqual([await refundOf(f, first), await refundOf(f, second), (await row(f)).left, await f.listed("ben")], [["done", 0, null], ["done", 0, null], 0, null]); assert.ok(id);
  });

  // ── a credit that the payer could take, and refunds one by one (23 December) ───
  const waitsNow = async (f: Fare) => { const r = await f.listed("ben"); return r && [r.case_open, r.return_owed, r.by_hand, r.payer_can_take]; };
  const said = (f: Fare, minor: number, ref: string, credit: string | null, more: { already_sent?: boolean; whole?: boolean } = {}) => other.call("byHand", w.id.admin, f.ids.ben, { entry: randomUUID(), case: ref, amount_minor: minor, credit, ...more });
  /** Takes a credit for which an operator said that nothing was sent, and the processor says that it went through. */
  const goesThrough = async (f: Fare, ref: string, minor: number, as: string) => { await credits(f, ref, minor); await nought(f, "ben", ref, as); assert.equal((await takes(f))[0], minor); await w.deliver(other); assert.equal((await refundOf(f, ref))![0], "done"); return ref; };
  /** A refund that was asked for and went through at that minute, written into the books by itself. The processor of these tests lives in another year than the reports above. */
  const wentThrough = async (id: string, ref: string, minor: number, minute: number, refunded: number) => {
    const key = rankingDigest([ref, id]);
    await w.all("INSERT INTO public.trail_fare_credit_requests(instruction,credit,amount_minor,command_key,asked_at,operation) VALUES($1,$2,$3,$4,now()+$5*interval '1 minute',$6)", [id, ref, minor, `trail-fare-credit:${key}`, minute, `op-${key.slice(0, 12)}`]);
    // Only its time matters here, so it has no accounts.
    const c = await w.session(); try { await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role='replica'"); await c.query("INSERT INTO public.payment_transactions SELECT (jsonb_populate_record(t,jsonb_build_object('id',gen_random_uuid(),'idempotency_key',$2::text,'occurred_at',now()+$3*interval '1 minute'))).* FROM public.payment_transactions t JOIN public.trail_posted_fare_movements m ON t.scope='trail_fare' AND t.idempotency_key=m.journal_key WHERE m.instruction=$1 LIMIT 1", [id, key, minute]); await c.query("COMMIT"); } finally { await c.end(); }
    await w.all("INSERT INTO public.trail_posted_fare_movements VALUES($1,'fake',$2,'refund',$3,'USD',$4)", [id, `op-${key.slice(0, 12)}`, minor, key]); await reports(id, refunded, minute);
  };

  it("K58b opening the page is enough to hold a credit that needs an operator: nobody has to ask for it", async () => {
    for (const [what, before, minor, owed] of [["money that the processor returned by itself", (_f: Fare, id: string) => reports(id, 500, 1), 500, 500],
      ["a credit that does not fit", (f: Fare, id: string) => onItsSite(id, 300).then(() => w.deliver(other)).then(() => f.row("ben")), 1200, 900]] as const) {
      const { f, id } = await paidBy("ben"); await before(f, id); f.booking.credit(`read-only-${minor}`, "ben", minor); const pages = [await f.row("ben"), await f.row("ben")].map((r: any) => r.refund_offer), listed = await f.listed("ben");
      assert.deepEqual([what, pages, await w.one("SELECT count(*)::int FROM public.trail_fare_credit_requests WHERE instruction=$1", [id]), await w.one("SELECT (SELECT jsonb_agg(k) FROM jsonb_object_keys(held_credits) k) FROM public.trail_fare_instructions WHERE id=$1", [id]),
        await w.one("SELECT public.trail_fare_return_owed($1)>0", [id]), listed && [listed.credit_held, listed.case_open, listed.return_owed]], [what, [null, null], 0, [`read-only-${minor}`], true, [true, true, owed]]);
    }
  });
  it("K87 a credit that the payer could take does not disappear when the carrier states another one before they took it", async () => {
    const { f, id } = await paidBy("ben"), owes = () => w.one<string>("SELECT public.trail_fare_return_owed($1)", [id]);
    await credits(f, "one-800", 300); assert.deepEqual([(await f.row("ben")).refund_offer?.amount_minor, await f.listed("ben"), await owes()], [300, null, "300"], "one that fits is the payer's, and nobody has to do anything");
    await credits(f, "two-800", 200); assert.deepEqual([await waitsNow(f), await owes(), await takes(f), (await row(f)).credit_held], [[true, 500, 0, 0], "500", [null, null], true], "it may be the same money, stated anew, or other money");
    // It is other money: the payer takes the one that the carrier states now, and the other one goes back by hand.
    await nought(f, "ben", "one-800", "CASE-800"); assert.equal((await nought(f, "ben", "two-800", "CASE-800")).owed, 500); assert.deepEqual([await waitsNow(f), (await takes(f))[0]], [[true, 500, 300, 200], 200]); await w.deliver(other);
    assert.deepEqual([await waitsNow(f), await owes(), await refundOf(f, "one-800")], [[true, 300, 300, 0], "300", ["short", 300, null]]); assert.equal((await sends(f, "ben", 300, "CASE-800", "one-800")).owed, 0); assert.equal(await f.listed("ben"), null);
    // It is the same money.
    const g = await paidBy("ben"); await credits(g.f, "one-801", 300); await credits(g.f, "two-801", 300); assert.equal((await sameMoney(g.id, "one-801", "two-801", "CASE-801")).owed, 300); await nought(g.f, "ben", "two-801", "CASE-801");
    assert.equal((await takes(g.f))[0], 300); await w.deliver(other); assert.deepEqual([await g.f.listed("ben"), (await w.standing(g.id))!.refunded], [null, 300]);
    // One that was taken is on record, so the next one is a further one and nobody has to say so. Nor does the first one wait when the carrier states it again.
    const h = await paidBy("ben"); await credits(h.f, "one-802", 300); assert.equal((await takes(h.f))[0], 300); await w.deliver(other); await credits(h.f, "two-802", 200); assert.deepEqual([await h.f.listed("ben"), (await takes(h.f))[0]], [null, 200]);
    // But one that was not taken waits when the carrier states an earlier one again.
    await w.deliver(other); await credits(h.f, "three-802", 100); await credits(h.f, "one-802", 300); assert.deepEqual([(await h.f.row("ben")).refund_offer, await waitsNow(h.f), await refundOf(h.f, "three-802")], [null, [true, 100, 0, 0], ["held", 100, "new"]]);
    // Another amount for the same credit is a question as well.
    const k = await paidBy("ben"); await credits(k.f, "one-803", 300); await credits(k.f, "one-803", 200); assert.deepEqual([await takes(k.f), await refundOf(k.f, "one-803")], [[null, null], ["held", 200, "new"]]);
    // So is the next credit once the carrier states another amount for one that went back, and once the processor took one back.
    const m = await paidBy("ben"); await credits(m.f, "one-804", 300); assert.equal((await takes(m.f))[0], 300); await w.deliver(other); await credits(m.f, "one-804", 250); await credits(m.f, "two-804", 50); assert.deepEqual(await refundOf(m.f, "two-804"), ["held", 50, "new"]);
    const n = await paidBy("ben"); await credits(n.f, "one-805", 300); assert.equal((await takes(n.f))[0], 300); await w.deliver(other); await reports(n.id, 0, 1); await credits(n.f, "two-805", 300); assert.deepEqual([(await n.f.row("ben")).refund_offer, await refundOf(n.f, "two-805")], [null, ["held", 300, "new"]]);
  });
  /** Nobody had asked for a refund when the case was closed, so what it promised was for something that nobody had credited. A credit came after that. */
  const promisedFirst = async (ref: string) => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } }), id = f.ids.ben!; await f.hold("ana", "ben"); await f.act("ben", "capture"); await f.act("ana", "withdraw"); await other.call("operator", w.id.admin, f.ids.ana, ref);
    assert.deepEqual(await closes(id, ref, 300), { closed: true }); await credits(f, `later-${ref}`, 300); return { f, id, credit: `later-${ref}` };
  };
  const promise = async (f: Fare) => { const r = await row(f); return { owed: r.return_owed, by_hand: r.by_hand, promised: r.case_by_hand, void: r.promise_void }; };
  it("K88 once somebody said that a later credit is money of its own, what is sent for it is not what the case had promised", async () => {
    const refusedLater = async (ref: string) => {
      const p = await promisedFirst(ref); assert.equal((await nought(p.f, "ben", p.credit, ref)).owed, 600); w.processor.control.script.rejectNextFareRefund(); assert.equal((await takes(p.f))[0], 300); await w.deliver(other);
      assert.deepEqual([await refundOf(p.f, p.credit), await promise(p.f)], [["refused", 300, null], { owed: 600, by_hand: 600, promised: 300, void: 0 }]); return p;
    };
    const a = await refusedLater("CASE-810"); assert.equal((await sends(a.f, "ben", 300, "CASE-810", a.credit)).owed, 300); assert.deepEqual([await promise(a.f), (await a.f.listed("ben"))?.return_owed], [{ owed: 300, by_hand: 300, promised: 300, void: 0 }, 300], "the 300 that the case promised are still to be sent");
    assert.equal((await sends(a.f, "ben", 300, "CASE-810", null)).owed, 0); assert.equal(await a.f.listed("ben"), null);
    const b = await refusedLater("CASE-811"); assert.equal((await sends(b.f, "ben", 300, "CASE-811", null)).owed, 300); assert.deepEqual(await promise(b.f), { owed: 300, by_hand: 300, promised: 0, void: 0 }); assert.equal((await sends(b.f, "ben", 300, "CASE-811", b.credit)).owed, 0); assert.equal(await b.f.listed("ben"), null);
    // The payer could take the credit, and then the operator says something else about what they send. Asked about it again, they say the same again.
    const c = await promisedFirst("CASE-812"); await nought(c.f, "ben", c.credit, "CASE-812"); assert.equal((await row(c.f)).payer_can_take, 300); assert.deepEqual(await closes(c.id, "CASE-812", 200), { closed: true }); assert.deepEqual(await promise(c.f), { owed: 500, by_hand: 200, promised: 200, void: 0 });
    assert.equal((await takes(c.f))[0], 300); await w.deliver(other); assert.deepEqual([await promise(c.f), (await c.f.listed("ben"))?.return_owed], [{ owed: 200, by_hand: 200, promised: 200, void: 0 }, 200]);
    // The same when the processor refuses that credit, and it goes back by hand: the carrier had stated it before the promise, although the payer asked for it after that.
    const d = await promisedFirst("CASE-813"); await nought(d.f, "ben", d.credit, "CASE-813"); assert.deepEqual(await closes(d.id, "CASE-813", 200), { closed: true }); w.processor.control.script.rejectNextFareRefund(); assert.equal((await takes(d.f))[0], 300); await w.deliver(other);
    assert.deepEqual(await refundOf(d.f, d.credit), ["refused", 300, null]); assert.equal((await sends(d.f, "ben", 300, "CASE-813", d.credit)).owed, 200); assert.deepEqual(await promise(d.f), { owed: 200, by_hand: 200, promised: 200, void: 0 });
    // The answer holds for the amount that the carrier stated then, and until it is corrected. After that the credit can be the money of the promise again.
    const e = await promisedFirst("CASE-814"); await nought(e.f, "ben", e.credit, "CASE-814"); assert.deepEqual(await closes(e.id, "CASE-814", 200), { closed: true }); await credits(e.f, e.credit, 400); assert.equal((await sends(e.f, "ben", 400, "CASE-814", e.credit)).owed, 0);
    const g = await promisedFirst("CASE-816"), answer = randomUUID(); assert.equal((await sends(g.f, "ben", 0, "CASE-816", g.credit, false, answer)).owed, 600); assert.equal((await other.call("correct", w.id.admin, answer, "CASE-816")).corrected, true); assert.equal((await sends(g.f, "ben", 300, "CASE-816", g.credit)).owed, 0);
  });
  it("K88b a case that is closed again does not promise what the payer could take until then", async () => {
    const { f, id, credit } = await promisedFirst("CASE-815"); await nought(f, "ben", credit, "CASE-815"); assert.equal((await row(f)).payer_can_take, 300);
    // Something else has to be settled: the money that the processor returned by itself, and took back.
    await reports(id, 100, 1); await reports(id, 0, 2); assert.equal((await f.listed("ben"))?.case_open, true); assert.deepEqual(await closes(id, "CASE-815", 300), { closed: true });
    assert.deepEqual(await promise(f), { owed: 300, by_hand: 0, promised: 0, void: 300 }, "closing makes the credit a question again, and until it is answered nobody is asked for both");
    assert.equal((await nought(f, "ben", credit, "CASE-815")).owed, 600); assert.deepEqual([await promise(f), (await row(f)).payer_can_take], [{ owed: 600, by_hand: 300, promised: 300, void: 0 }, 300]);
    assert.equal((await takes(f))[0], 300); await w.deliver(other); assert.equal(await w.one("SELECT public.trail_fare_return_owed($1)", [id]), "300", "no account is deleted before that was sent");
  });
  it("K89 what somebody said about money that the processor returned by itself ends when it takes that back: as much money after that is another question", async () => {
    const back = async (id: string, minor: number) => { await reports(id, 0, 1); await reports(id, minor, 2); };
    const a = await paidBy("ben"); await refusedRefund(a.f, "ben", 300); const [first] = await named(a.f, "ben"); await onItsSite(a.id, 300); await w.deliver(other); await a.f.row("ben"); assert.deepEqual(await refundOf(a.f, first!), ["refused", 300, "back"]);
    await nought(a.f, "ben", first!, "CASE-820"); assert.deepEqual(await refundOf(a.f, first!), ["refused", 300, null]); await back(a.id, 300); assert.deepEqual([await refundOf(a.f, first!), (await row(a.f)).by_hand], [["refused", 300, "back"], 0], "this may be the refund");
    // A credit that was released is not the payer's any more.
    const b = await paidBy("ben"); await onItsSite(b.id, 300); await w.deliver(other); const credit = await credits(b.f, "free-821", 300); await nought(b.f, "ben", credit, "CASE-821"); assert.equal((await b.f.row("ben")).refund_offer?.amount_minor, 300);
    await back(b.id, 300); assert.deepEqual([await takes(b.f), await refundOf(b.f, credit)], [[null, null], ["held", 300, "back"]]);
    // It was that money. After that it is owed again, until somebody says that the new money is it as well.
    const c = await paidBy("ben"); await refusedRefund(c.f, "ben", 300); const [lost] = await named(c.f, "ben"); await onItsSite(c.id, 300); await w.deliver(other); await c.f.row("ben"); assert.equal((await sameMoney(c.id, lost!, null, "CASE-822")).owed, 0);
    await reports(c.id, 0, 1); assert.deepEqual([await refundOf(c.f, lost!), (await row(c.f)).by_hand], [["refused", 300, null], 300]); await reports(c.id, 300, 2); assert.deepEqual([await refundOf(c.f, lost!), (await row(c.f)).return_owed, (await row(c.f)).by_hand], [["refused", 300, "back"], 300, 0]);
    assert.equal((await sameMoney(c.id, lost!, null, "CASE-822")).owed, 0); assert.equal(await c.f.listed("ben"), null);
    // A promise as well: what had gone back by then says nothing about it, but as much after that was taken back can be that money.
    const p = await paidBy("ben"); await reports(p.id, 500, 1); await reports(p.id, 200, 2); assert.deepEqual(await closes(p.id, "CASE-828", 300), { closed: true }); assert.deepEqual(await promise(p.f), { owed: 300, by_hand: 300, promised: 300, void: 0 });
    await reports(p.id, 0, 3); assert.deepEqual(await promise(p.f), { owed: 300, by_hand: 300, promised: 300, void: 0 }); await reports(p.id, 200, 4); assert.deepEqual(await promise(p.f), { owed: 300, by_hand: 0, promised: 0, void: 300 });
  });
  it("K90 money that the processor returned by itself and took back stays a case, whatever was refunded or sent for something else since", async () => {
    const undone = async (f: Fare) => { const r = await f.listed("ben"); return r && [r.refund_undone, r.case_open]; };
    const a = await paidBy("ben"); await onItsSite(a.id, 200); await w.deliver(other); await a.f.row("ben"); await reports(a.id, 0, 1); assert.deepEqual(await undone(a.f), [true, true]);
    await wentThrough(a.id, "more-830", 500, 2, 500); assert.deepEqual([await undone(a.f), await refundOf(a.f, "more-830")], [[true, true], ["done", 0, null]], "the 500 are another refund");
    assert.equal((await sends(a.f, "ben", 200, "CASE-830", null)).owed, 0); assert.equal(await a.f.listed("ben"), null);
    // 500 for the refund that was refused are not for the 200.
    const b = await paidBy("ben"); await refusedRefund(b.f, "ben", 500); const [lost] = await named(b.f, "ben"); await onItsSite(b.id, 200); await w.deliver(other); await b.f.row("ben"); await nought(b.f, "ben", lost!, "CASE-831"); await reports(b.id, 0, 1);
    assert.equal((await sends(b.f, "ben", 500, "CASE-831", lost!)).owed, 0); assert.deepEqual(await undone(b.f), [true, true]); assert.deepEqual([await closes(b.id, "CASE-831"), await b.f.listed("ben")], [{ closed: true }, null]);
    // Each of them, also when an earlier and larger one was made good in the meantime, or only the larger one is after both.
    const c = await paidBy("ben"); for (const [minor, minute] of [[500, 1], [0, 2], [200, 3], [0, 4]] as const) await reports(c.id, minor, minute); assert.equal((await sends(c.f, "ben", 500, "CASE-832", null)).owed, 0); assert.deepEqual(await undone(c.f), [true, true], "200 are missing"); await sends(c.f, "ben", 200, "CASE-833", null); assert.equal(await c.f.listed("ben"), null);
    // It came back in the same way.
    const d = await paidBy("ben"); for (const [minor, minute] of [[500, 1], [0, 2], [300, 3]] as const) await reports(d.id, minor, minute); assert.deepEqual(await undone(d.f), [true, true]); await reports(d.id, 500, 4); assert.equal(await d.f.listed("ben"), null);
    // What was sent by hand counts for what was missing then, and not for what is taken back later. Nor does the later one bring the first one back.
    const e = await paidBy("ben"); await reports(e.id, 500, 1); await reports(e.id, 0, 2); assert.equal((await sends(e.f, "ben", 500, "CASE-834", null)).owed, 0); assert.equal(await e.f.listed("ben"), null);
    await reports(e.id, 200, 3); await reports(e.id, 0, 4); assert.deepEqual(await undone(e.f), [true, true]); assert.equal((await sends(e.f, "ben", 200, "CASE-835", null)).owed, 0); assert.equal(await e.f.listed("ben"), null);
    const g = await paidBy("ben"); assert.equal((await sends(g.f, "ben", 300, "CASE-836", null, true)).owed, 0); await reports(g.id, 200, 1); await reports(g.id, 0, 2); assert.deepEqual(await undone(g.f), [true, true], "the 300 went back before that");
    assert.equal((await sends(g.f, "ben", 200, "CASE-837", null)).owed, 0); assert.equal(await g.f.listed("ben"), null);
    // A part was taken back. What stood all the time does not make that good.
    const h = await paidBy("ben"); await reports(h.id, 500, 1); await reports(h.id, 300, 2); assert.deepEqual(await undone(h.f), [true, true]); assert.equal((await sends(h.f, "ben", 200, "CASE-838", null)).owed, 0); assert.equal(await h.f.listed("ben"), null);
    // As much came back, and somebody said that it is for a refund that had been refused. Then it does not make good what was taken back.
    const k = await paidBy("ben"); await refusedRefund(k.f, "ben", 200); const [other200] = await named(k.f, "ben"); await reports(k.id, 200, 1); await reports(k.id, 0, 2); await reports(k.id, 200, 3); assert.equal((await sameMoney(k.id, other200!, null, "CASE-839")).owed, 0); assert.deepEqual(await undone(k.f), [true, true]);
  });
  it("K91 the processor takes one refund back and leaves another one: which one it was goes by the amounts, and where several fit an operator is asked", async () => {
    const a = await paidBy("ben"); await a.f.back("ben", 500); await onItsSite(a.id, 300); await w.deliver(other); await a.f.row("ben"); const [ours] = await named(a.f, "ben"); assert.equal((await row(a.f)).refunded_directly, 300); await reports(a.id, 300, 1);
    const now = await row(a.f); assert.deepEqual([now.refunded_directly, now.return_owed, now.refund_undone, await refundOf(a.f, ours!), now.refunds[0].guess], [300, 500, false, ["undone", 500, "back"], false], "500 are missing, so it was the refund of 500");
    await credits(a.f, "next-840", 300); assert.deepEqual([await takes(a.f), await refundOf(a.f, "next-840")], [[null, null], ["held", 300, "back"]]); assert.equal((await sameMoney(a.id, ours!, null, "CASE-840")).owed, 500, "200 of it, and the 300 of the credit");
    // Somebody had said which refund the money was. It still is.
    const b = await paidBy("ben"); await b.f.back("ben", 500); await refusedRefund(b.f, "ben", 300); const lost = (await row(b.f)).refunds.find((r: any) => r.amount === 300).credit; await onItsSite(b.id, 300); await w.deliver(other); await b.f.row("ben"); assert.equal((await sameMoney(b.id, lost, null, "CASE-841")).owed, 0);
    await reports(b.id, 300, 1); assert.deepEqual([await refundOf(b.f, lost), (await row(b.f)).return_owed], [["refused", 0, null], 500]);
    // Both are as much. It may have been either, so nothing of it is lost: the refund of ours is asked about, and the money that stands may be it.
    const c = await paidBy("ben"); await c.f.back("ben", 300); await onItsSite(c.id, 300); await w.deliver(other); await c.f.row("ben"); await reports(c.id, 300, 1); const [either] = await named(c.f, "ben");
    assert.deepEqual([await refundOf(c.f, either!), (await row(c.f)).refunds[0].guess, (await row(c.f)).refunded_directly, (await row(c.f)).by_hand], [["undone", 300, "back"], true, 300, 0]); assert.equal((await sameMoney(c.id, either!, null, "CASE-842")).owed, 0); assert.equal(await c.f.listed("ben"), null);
    // The processor says that a refund failed, and its report still shows it. That is not money that nobody asked for here.
    const o = await paidBy("ben"); await o.f.back("ben", 500); const [failed] = await named(o.f, "ben"); assert.equal(await failsLate(o.id, failed!, 500, 1), true); const still = await row(o.f);
    assert.deepEqual([await refundOf(o.f, failed!), still.refunded_directly, still.by_hand], [["undone", 500, null], 0, 500]);
    // Nothing is as much as what is missing: then it is taken off the last one, and nobody is sure.
    const d = await paidBy("ben"); await d.f.back("ben", 500); await reports(d.id, 400, 1); assert.deepEqual([(await row(d.f)).refunds.map((r: any) => [r.state, r.owes, r.guess]), (await row(d.f)).by_hand], [[["undone", 100, true]], 100]);
    // Also when the last one of all was made after that report: it was not there to be taken back.
    await wentThrough(d.id, "late-842", 300, 2, 700); assert.deepEqual((await row(d.f)).refunds.map((r: any) => [r.amount, r.state, r.owes, r.guess]).sort(), [[300, "done", 0, false], [500, "undone", 100, true]]);
    // No report ever fell, because another refund went through before the next one. More is in the books than went back, so one of the two was taken back.
    const k = await paidBy("ben"); await k.f.back("ben", 300); await wentThrough(k.id, "second-846", 300, 1, 300); const either2 = await row(k.f); assert.deepEqual([either2.refunds.map((r: any) => [r.state, r.owes, r.guess]).sort(), either2.return_owed, either2.case_open], [[["done", 0, false], ["undone", 300, true]], 300, true]);
    // Money that nobody asked for came back first, and only a report showed it. It is gone, so the next time it can only be the refund.
    const l = await paidBy("ben"); await w.deliver(other); await reports(l.id, 300, 1); await reports(l.id, 0, 2); await wentThrough(l.id, "ours-847", 300, 3, 300); await reports(l.id, 0, 4);
    assert.deepEqual((await row(l.f)).refunds.map((r: any) => [r.state, r.owes, r.asks, r.guess]), [["undone", 300, null, false]]);
    // One that is as much comes before two that are together, and it is a guess.
    const h = await paidBy("ben"); await h.f.back("ben", 500); await wentThrough(h.id, "small-845", 200, 1, 700); await wentThrough(h.id, "next-845", 300, 2, 1000); await reports(h.id, 500, 3);
    assert.deepEqual((await row(h.f)).refunds.map((r: any) => [r.amount, r.state, r.owes, r.guess]).sort(), [[200, "done", 0, false], [300, "done", 0, false], [500, "undone", 500, true]]);
    // One that was made after the report cannot be the one that it shows as taken back, also when it is as much.
    const e = await paidBy("ben"); await e.f.back("ben", 300); const [early] = await named(e.f, "ben"); await reports(e.id, 0, 1); await wentThrough(e.id, "late-843", 300, 2, 300); const both = await row(e.f);
    assert.deepEqual([await refundOf(e.f, early!), await refundOf(e.f, "late-843"), both.refunds.map((r: any) => r.guess), both.by_hand], [["undone", 300, null], ["done", 0, null], [false, false], 300]);
    // The other way round, with a report that falls after both.
    const g = await paidBy("ben"); await g.f.back("ben", 300); const [older] = await named(g.f, "ben"); await wentThrough(g.id, "late-844", 300, 1, 600); await reports(g.id, 300, 2); assert.deepEqual([await refundOf(g.f, older!), await refundOf(g.f, "late-844")], [["done", 0, null], ["undone", 300, null]]);
  });
  it("a second worker reads a linked refund before and after the event without another send", async () => {
    const { f, id } = await paidBy("ben");
    assert.deepEqual(await asksBack(f, "ben", 500), { state: "partially_refunded" });
    const sent = await refundsSent(id);
    assert.equal(sent.length, 1);
    assert.ok(await w.one("SELECT operation FROM public.trail_fare_credit_requests WHERE instruction=$1", [id]));
    assert.deepEqual(await asksFor(f, "ben", worker), { state: "partially_refunded" });
    assert.deepEqual(await refundsSent(id), sent);
    // The rest went back while it was looked for: the answer is how the payment stands after that.
    const lookup = w.stall("findRefund"), asks = asksFor(f, "ben", worker);
    try { await Promise.race([lookup.arrived, asks.then(() => assert.fail("nobody looked for it"))]); await onItsSite(id, 700); } finally { lookup.release(); lookup.cancel(); }
    assert.deepEqual(await asks, { state: "refunded" });
    await w.deliver(other);
    assert.deepEqual(await asksFor(f, "ben", worker), { state: "refunded" });
    assert.deepEqual(await refundsSent(id), sent);
    assert.equal((await w.standing(id))!.refunded, 1200);
    // The same once the message of the refund came: here the rest goes back right after the payment was first read.
    const g = await paidBy("ben"); assert.deepEqual(await asksBack(g.f, "ben", 500), { state: "partially_refunded" }); await w.deliver(other); let reads = 0;
    w.distort((method, real) => method === "getPaymentIntent" && !reads++ ? onItsSite(g.id, 700).then(() => real) : real);
    try { assert.deepEqual([await asksFor(g.f, "ben", worker), reads > 1], [{ state: "refunded" }, true]); } finally { w.distort(null); }
  });
  it("K92 a refund whose answer was lost is looked for at the processor before it is sent again, when money went back that nobody asked for here", async () => {
    const lost = async (minor: number, when: "before" | "after") => { const p = await paidBy("ben"); w.loseReply("refundPayment", when); await assert.rejects(asksBack(p.f, "ben", minor, await w.worker()), WorkerGone); return { ...p, credit: (await named(p.f, "ben"))[0]! }; };
    const again = async (id: string) => { await triesAgain(id); await alone(id); await other.call("tick"); await w.deliver(other); };
    for (const site of [500, 300]) for (const heard of [true, false]) {
      // The request never arrived. Somebody at the processor returned the money by themselves, or some other money.
      const { f, id, credit } = await lost(500, "before"); await onItsSite(id, site); if (heard) await w.deliver(other); const sent = (await refundsSent(id)).length; await again(id);
      assert.deepEqual([site, heard, (await refundsSent(id)).length - sent, (await w.standing(id))!.refunded, await refundOf(f, credit), await waitsNow(f)], [site, heard, 0, site, ["ended", 500, "back"], [true, 500, 0, 0]], "nothing is sent twice, and somebody has to say what that money was");
      await again(id); assert.equal((await refundsSent(id)).length, sent, "nor later"); assert.equal((await sameMoney(id, credit, null, "CASE-850")).owed, 500 - site); const now = await f.listed("ben"); assert.deepEqual(now && [now.by_hand, now.case_open], site === 500 ? null : [200, true]);
    }
    // It did arrive, and only its answer was lost: then it is found, and it is the same refund.
    const b = await lost(500, "after"); await b.f.row("ben"); const sent = (await refundsSent(b.id)).length; await triesAgain(b.id); await alone(b.id); await other.call("tick");
    assert.equal(await w.one("SELECT operation IS NOT NULL FROM public.trail_fare_credit_requests WHERE instruction=$1", [b.id]), true, "it is put on record at once, and not only when its message comes"); await w.deliver(other); assert.deepEqual([(await refundsSent(b.id)).length - sent, (await w.standing(b.id))!.refunded, await refundOf(b.f, b.credit), await b.f.listed("ben")], [0, 500, ["done", 0, null], null]);
    // The same when the payer asks again.
    const c = await lost(500, "before"); await onItsSite(c.id, 500); await w.deliver(other); assert.deepEqual([await asksFor(c.f, "ben"), await refundOf(c.f, c.credit), (await w.standing(c.id))!.refunded], [{ state: "refund_rejected" }, ["ended", 500, "back"], 500]);
    // An operator had said what the money without a name was. Then it is not this refund, and it is sent.
    const d = await paidBy("ben"); await refusedRefund(d.f, "ben", 300); const [old] = await named(d.f, "ben"); await onItsSite(d.id, 300); await w.deliver(other); await d.f.row("ben"); await sameMoney(d.id, old!, null, "CASE-851"); const next = await credits(d.f, "next-851", 400); await nought(d.f, "ben", next, "CASE-851");
    w.loseReply("refundPayment", "before"); await assert.rejects(asksFor(d.f, "ben", await w.worker()), WorkerGone); await again(d.id); assert.deepEqual([await refundOf(d.f, next), (await w.standing(d.id))!.refunded, await d.f.listed("ben")], [["done", 0, null], 700, null]);
    // A search can start before a parallel worker attaches the operation.
    // The negative search result must not cause even one more refund call.
    const race = await lost(500, "before");
    await onItsSite(race.id, 300); await w.deliver(other);
    const sentBefore = await refundsSent(race.id);
    await triesAgain(race.id); await alone(race.id);
    const lookup = w.stall("findRefund"), sweep = other.call("tick");
    try {
      await Promise.race([lookup.arrived, sweep.then(() => assert.fail("worker skipped refund lookup"))]);
      await w.all("UPDATE public.trail_fare_credit_requests SET operation='parallel-92' WHERE instruction=$1", [race.id]);
    } finally { lookup.release(); lookup.cancel(); }
    await sweep;
    assert.deepEqual(await refundsSent(race.id), sentBefore);
    assert.equal(await w.one("SELECT operation FROM public.trail_fare_credit_requests WHERE instruction=$1", [race.id]), "parallel-92");
    await assert.rejects(w.one("SELECT public.trail_fare_credit_refused($1,'missing-command','not_made','[]')", [race.id]), /trail_fare_refund_search_stale/);
    // Even a complete answer is inconclusive if it is for another charge.
    const wrong = await lost(500, "before");
    await onItsSite(wrong.id, 300); await w.deliver(other);
    const prior = await refundsSent(wrong.id);
    let changed = false;
    w.distort((method, real) => {
      if (method !== "findRefund" || real.status !== "ok") return real;
      changed = true;
      return { ...real, value: { ...real.value, intent: { ...real.value.intent, intentRef: "different-92" } } };
    });
    try { await again(wrong.id); } finally { w.distort(null); }
    assert.ok(changed);
    assert.deepEqual(await refundsSent(wrong.id), prior);
    assert.equal((await refundOf(wrong.f, wrong.credit))![0], "asked");
    // Nor does an answer count that another processor gave.
    changed = false;
    w.distort((method, real) => {
      if (method !== "findRefund" || real.status !== "ok") return real;
      changed = true;
      return { ...real, provider: "other-92" };
    });
    try { await again(wrong.id); } finally { w.distort(null); }
    assert.ok(changed);
    assert.deepEqual([await refundsSent(wrong.id), (await refundOf(wrong.f, wrong.credit))![0]], [prior, "asked"]);
    // The processor cannot look: nothing is sent.
    const e = await lost(500, "before"); await onItsSite(e.id, 300); await w.deliver(other); const before = (await refundsSent(e.id)).length; await triesAgain(e.id); await alone(e.id); w.refuse({ method: "findRefund", answer: { status: "unavailable", provider: "fake", reason: "timeout", detail: "slow", retriable: true } });
    try { await other.call("tick"); } finally { w.refuse(null); } assert.deepEqual([(await refundsSent(e.id)).length - before, (await refundOf(e.f, e.credit))![0]], [0, "asked"]);
    // Nor while it does not say how the payment stands, although it could look.
    await triesAgain(e.id); await alone(e.id); w.refuse({ method: "getPaymentIntent", answer: { status: "unavailable", provider: "fake", reason: "timeout", detail: "slow", retriable: true } });
    try { await other.call("tick"); } finally { w.refuse(null); } assert.deepEqual([(await refundsSent(e.id)).length - before, (await refundOf(e.f, e.credit))![0]], [0, "asked"]);
    // Between looking and saying so, another worker sent it and the processor took it up, or an operator closed the case. Then that is how it stands.
    const says = async (id: string, seen: string | null = "[]") => w.one("SELECT public.trail_fare_credit_refused($1,(SELECT c.command_key FROM public.trail_fare_credit_requests c WHERE c.instruction=$1),'not_made',$2)", [id, seen]), ends = (id: string) => w.all("SELECT operation IS NOT NULL AS taken_up,no_effect_event FROM public.trail_fare_credit_requests WHERE instruction=$1", [id]);
    const g = await paidBy("ben"); await asksBack(g.f, "ben", 500); await onItsSite(g.id, 500); await assert.rejects(says(g.id), /trail_fare_refund_search_stale/); assert.deepEqual(await ends(g.id), [{ taken_up: true, no_effect_event: null }]);
    const h = await givenUp(500, "CASE-852", 0, "before"); assert.deepEqual([await says(h.id), await ends(h.id)], [true, [{ taken_up: false, no_effect_event: "closed:CASE-852" }]]);
    // It was given up, and then the processor had taken it up after all: it did not end, so nobody is told that it did.
    await w.all("UPDATE public.trail_fare_credit_requests SET operation='late-852' WHERE instruction=$1", [h.id]); await assert.rejects(says(h.id), /trail_fare_refund_search_stale/); assert.deepEqual(await ends(h.id), [{ taken_up: true, no_effect_event: "closed:CASE-852" }]);
  });
  it("K94 a transfer that is more than one refund needs is recorded for each of them, also when the money has left, and unless all of it was for this one", async () => {
    // Three refunds: 300 and 200 were refused, and the processor has not said how 100 ended.
    const three = async (ref: string | null) => {
      const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 300); await refusedRefund(f, "ben", 200); const all = (await row(f)).refunds, [c1, c2] = [300, 200].map((n) => all.find((r: any) => r.amount === n).credit); if (ref) assert.deepEqual(await closes(id, ref, 500), { closed: true });
      await credits(f, `small-${id.slice(0, 8)}`, 100); if (ref) await nought(f, "ben", `small-${id.slice(0, 8)}`, ref); assert.equal((await takes(f))[0], 100); await triesAgain(id); return { f, id, c1, c2 };
    };
    for (const ref of ["CASE-860", null]) for (const already_sent of [false, true]) {
      const { f, c1, c2 } = await three(ref), as = ref ?? "CASE-861", what = JSON.stringify({ ref, already_sent }); assert.deepEqual([what, await said(f, 500, as, c1, { already_sent })], [what, { error: "split" }]);
      assert.deepEqual([what, (await said(f, 300, as, c1, { already_sent: true })).owed, (await said(f, 200, as, c2, { already_sent: true })).owed, (await row(f)).returned_twice], [what, 200, 0, false], "the 100 show at the processor already");
    }
    // All of it was for the first one. Then it is more than that was, and the second one still has to go back.
    const a = await three("CASE-862"); assert.equal((await said(a.f, 500, "CASE-862", a.c1, { already_sent: true, whole: true })).owed, 200); assert.deepEqual([await refundOf(a.f, a.c2), (await row(a.f)).returned_twice], [["refused", 200, null], true]);
    // The payer's bank has not decided, and money that has left is still for both.
    const b = await paidBy("ben"); await refusedRefund(b.f, "ben", 300); await refusedRefund(b.f, "ben", 200); await bankSays(b.id, "K94", "under_review", 300); const one = (await row(b.f)).refunds.find((r: any) => r.amount === 300).credit; assert.deepEqual(await said(b.f, 500, "CASE-863", one, { already_sent: true }), { error: "split" });
    // More than the credit is, and the case had promised it.
    const p = await paidBy("ben"); await refusedRefund(p.f, "ben", 300); const [only] = await named(p.f, "ben"); assert.deepEqual(await closes(p.id, "CASE-864", 500), { closed: true }); for (const already_sent of [false, true]) assert.deepEqual(await said(p.f, 500, "CASE-864", only!, { already_sent }), { error: "split" });
    assert.deepEqual([(await said(p.f, 300, "CASE-864", only!)).owed, (await said(p.f, 200, "CASE-864", null)).owed, await p.f.listed("ben"), (await row(p.f)).returned_twice], [200, 0, null, false]);
    // The same where the credit came after the promise, and nobody has said yet whether it is that money.
    const q = await promisedFirst("CASE-865"); assert.deepEqual(await closes(q.id, "CASE-865", 500), { closed: true }); const extra = await credits(q.f, "extra-865", 100); assert.deepEqual(await said(q.f, 500, "CASE-865", extra), { error: "split" });
    // Said for nothing in particular, it is more than that part of the promise. All of it was for nothing in particular: that can be said as well.
    const r = await paidBy("ben"); await refusedRefund(r.f, "ben", 300); await closes(r.id, "CASE-866", 400); for (const already_sent of [false, true]) assert.deepEqual(await said(r.f, 400, "CASE-866", null, { already_sent }), { error: "split" });
    assert.equal((await said(r.f, 400, "CASE-866", null, { already_sent: true, whole: true })).owed, 300);
    // Another case promised it. That comes first, and after it the same question.
    assert.deepEqual([(await said(p.f, 1, "CASE-867", only!)).error, await said(r.f, 301, "CASE-867", null)], ["not_owed", { error: "other_case", case: "CASE-866" }]);
    // Less is owed by now than the case promised, because the processor made one of the two refunds after all, or returned other money. The transfer was still for more than this one.
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 300); const [left] = await named(g.f, "ben"); w.loseReply("refundPayment", "after"); await assert.rejects(asksBack(g.f, "ben", 200, await w.worker()), WorkerGone); await triesAgain(g.id); await stopped(g.id);
    assert.deepEqual(await closes(g.id, "CASE-867", 500), { closed: true }); await w.deliver(other); assert.equal((await row(g.f)).return_owed, 300); for (const already_sent of [false, true]) assert.deepEqual(await said(g.f, 500, "CASE-867", left!, { already_sent }), { error: "split" });
    const h = await paidBy("ben"); await refusedRefund(h.f, "ben", 300); const [mine] = await named(h.f, "ben"); assert.deepEqual(await closes(h.id, "CASE-868", 500), { closed: true }); await reports(h.id, 900, 1); assert.equal((await row(h.f)).return_owed, 300);
    for (const already_sent of [false, true]) assert.deepEqual(await said(h.f, 500, "CASE-868", mine!, { already_sent }), { error: "split" });
  });
  it("K95 what is worked out for one payment is expected to be one row, nothing of it is compiled, and its plans are kept for the session", async () => {
    const about = (names: string[], what: string) => w.all<any>(`SELECT proname,${what} AS is FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=ANY($1) ORDER BY proname`, [names]);
    assert.deepEqual((await about(["trail_fare_bank", "trail_fare_shown", "trail_fare_money"], "prorows::int")).map((r) => [r.proname, r.is]), [["trail_fare_bank", 1], ["trail_fare_money", 1], ["trail_fare_shown", 1]]);
    assert.deepEqual((await about(["trail_fare_refunds", "trail_fare_money", "trail_fare_to_settle", "trail_fare_operator_row", "trail_fare_payment_window"], "'jit=off'=ANY(proconfig)")).map((r) => r.is), [true, true, true, true, true]);
    // One written in SQL that has settings of its own is planned anew for each call. The list asks these for 50 payments, and they ask each other.
    const asked = "trail_fare_bank trail_fare_blocks_new trail_fare_case_seen trail_fare_direct trail_fare_earlier trail_fare_fell trail_fare_gone trail_fare_known trail_fare_left trail_fare_money trail_fare_open_case trail_fare_operator_row trail_fare_others_unpaid trail_fare_others_withdrawing trail_fare_over trail_fare_refund_underway trail_fare_refunds trail_fare_report trail_fare_return_owed trail_fare_returned trail_fare_returned_outside trail_fare_share trail_fare_share_ended trail_fare_share_waiting trail_fare_shown trail_fare_terms_changed trail_fare_to_settle trail_fare_unclaimed".split(" "); assert.deepEqual((await about(asked, "(SELECT l.lanname FROM pg_language l WHERE l.oid=prolang)")).filter((r) => r.is !== "plpgsql").map((r) => r.proname), []); assert.equal((await about(asked, "1")).length, asked.length);
  });
  it("K96 the list says how much of what a case promised was for something that nobody had credited", async () => {
    const { f, id, first } = await givenUp(300, "CASE-870", 300); assert.deepEqual([(await row(f)).promise_other, (await row(f)).case_by_hand], [0, 300]); await w.deliver(other); assert.equal((await refundOf(f, first))![0], "done");
    await credits(f, "b-870", 200); const now = await row(f); assert.deepEqual([now.promise_other, now.promise_void, await refundOf(f, "b-870")], [0, 300, ["held", 200, "new"]], "all of the promise was for the first one, so it is not for this credit");
    const p = await promisedFirst("CASE-871"); assert.deepEqual([(await row(p.f)).promise_other, (await row(p.f)).promise_void], [300, 300], "this one can be that money"); await nought(p.f, "ben", p.credit, "CASE-871");
    assert.deepEqual([(await row(p.f)).promise_other, (await row(p.f)).promise_void, (await row(p.f)).case_by_hand], [0, 0, 300], "it is not, so what was promised is sent as well"); assert.ok(id);
  });
  it("K97 what somebody said about money that the processor returned by itself is compared with its report, not with a clock", async () => {
    const { f, id } = await paidBy("ben"); await onItsSite(id, 500); await w.deliver(other); await f.row("ben"); assert.equal((await sends(f, "ben", 100, "CASE-880", null, true)).owed, 0); await reports(id, 0, 1); const credit = await credits(f, "after-880", 300); await nought(f, "ben", credit, "CASE-880");
    w.loseReply("refundPayment", "after"); await assert.rejects(asksFor(f, "ben", await w.worker()), WorkerGone); await reports(id, 300, 2); const now = await row(f); assert.deepEqual([now.refunded_directly, now.by_hand, await refundOf(f, credit)], [0, 0, ["asked", 0, null]], "it went through, only its answer is lost");
    // Another refund of ours fails late. The one that somebody called the money without a name stays that, also while one of the same amount is on its way.
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 300); const [was] = await named(g.f, "ben"); await onItsSite(g.id, 300); await w.deliver(other); await g.f.row("ben"); await sameMoney(g.id, was!, null, "CASE-881"); await goesThrough(g.f, "third-881", 200, "CASE-881");
    const twin = await credits(g.f, "twin-881", 300); await nought(g.f, "ben", twin, "CASE-881"); assert.equal(await failsLate(g.id, "third-881", 300, 1), true); w.loseReply("refundPayment", "before"); await assert.rejects(asksFor(g.f, "ben", await w.worker()), WorkerGone);
    assert.deepEqual([await refundOf(g.f, was!), (await refundOf(g.f, "third-881"))!.slice(0, 2)], [["refused", 0, null], ["undone", 200]]);
  });
  it("K98 the payer is offered only what the carrier states now, also when that is a refund that was asked for before", async () => {
    const { f, id } = await givenUp(100, "CASE-890", 0, "refused"); await w.deliver(other); const [old] = await named(f, "ben"); await refusedRefund(f, "ben", 1).catch(() => null);
    const c1 = await credits(f, "c1-890", 500); await nought(f, "ben", c1, "CASE-890"); answers("illegal_state"); try { await asksFor(f, "ben"); } finally { w.refuse(null); } assert.equal((await refundOf(f, c1))![0], "refused"); assert.deepEqual(await closes(id, "CASE-890", (await row(f)).by_hand), { closed: true });
    const c2 = await credits(f, "c2-890", 300); await nought(f, "ben", c2, "CASE-890"); assert.equal((await f.row("ben")).refund_offer?.amount_minor, 300); const hand = (await row(f)).by_hand;
    await credits(f, c1, 500); const now = await row(f); assert.deepEqual([(await f.row("ben")).refund_offer, await refundOf(f, c2), now.payer_can_take, now.by_hand - hand], [null, ["short", 300, null], 0, 300], "nobody can take it now, so it goes back by hand");
    await credits(f, c2, 300); assert.deepEqual([(await f.row("ben")).refund_offer?.amount_minor, (await row(f)).payer_can_take], [300, 300]); assert.ok(old);
  });

  // ── and what the review of the joined version found (23 December) ──────────
  /** As promisedFirst, but the payer had seen the credit before the case was closed, and had not taken it. */
  const seenFirst = async (ref: string) => {
    const f = await fareOf({ shares: { ana: 600, ben: 600 } }), id = f.ids.ben!; await f.hold("ana", "ben"); await f.act("ben", "capture"); await f.act("ana", "withdraw"); await other.call("operator", w.id.admin, f.ids.ana, ref);
    const credit = await credits(f, `seen-${ref}`, 300); assert.equal((await f.row("ben")).refund_offer?.amount_minor, 300); assert.deepEqual([(await row(f)).refunds, await closes(id, ref, 300)], [[], { closed: true }], "nobody could see it"); await f.row("ben"); return { f, id, credit };
  };
  it("K99 a credit that its payer had seen and not taken when a case promised money can be that money, as one that came later", async () => {
    const a = await seenFirst("CASE-900"); assert.deepEqual([await promise(a.f), await refundOf(a.f, a.credit)], [{ owed: 300, by_hand: 0, promised: 0, void: 300 }, ["held", 300, "new"]]);
    assert.equal((await said(a.f, 300, "CASE-900", a.credit)).owed, 0); assert.deepEqual([await promise(a.f), await a.f.listed("ben")], [{ owed: 0, by_hand: 0, promised: 0, void: 0 }, null]);
    // Another case sent it. What the first one promised may be the same money.
    const b = await seenFirst("CASE-901"); assert.equal((await said(b.f, 300, "CASE-902", b.credit, { already_sent: true })).owed, 300); assert.deepEqual(await promise(b.f), { owed: 300, by_hand: 0, promised: 0, void: 300 });
    // It is money of its own: then both go back.
    const c = await seenFirst("CASE-903"); assert.equal((await nought(c.f, "ben", c.credit, "CASE-903")).owed, 600); assert.equal((await said(c.f, 300, "CASE-903", c.credit)).owed, 300); assert.deepEqual(await promise(c.f), { owed: 300, by_hand: 300, promised: 300, void: 0 });
    // The same when the carrier states another one before the payer looks again, and when that one is asked for.
    const d = await fareOf({ shares: { ana: 600, ben: 600 } }); await d.hold("ana", "ben"); await d.act("ben", "capture"); await d.act("ana", "withdraw"); await other.call("operator", w.id.admin, d.ids.ana, "CASE-904"); const one = await credits(d, "one-904", 300);
    assert.deepEqual(await closes(d.ids.ben!, "CASE-904", 300), { closed: true }); await credits(d, "two-904", 200); const at = () => w.one("SELECT (held_credits->'one-904'->>'at')::timestamptz > case_closed_at AND held_credits->'one-904'?'past' AND NOT held_credits->'one-904'?'open' FROM public.trail_fare_instructions WHERE id=$1", [d.ids.ben]);
    assert.deepEqual([await at(), (await refundOf(d, one))![2], await promise(d)], [true, "new", { owed: 500, by_hand: 0, promised: 0, void: 300 }]);
    // The same when the carrier goes back to one that was asked for already, and nobody took the newer one: that is no credit from before the promise either, so its rest is not asked for as well.
    const e = await fareOf({ shares: { ana: 600, ben: 600 } }); await e.hold("ana", "ben"); await e.act("ben", "capture"); await credits(e, "x-905", 100); assert.equal((await takes(e))[0], 100); await w.deliver(other); await e.act("ana", "withdraw"); await other.call("operator", w.id.admin, e.ids.ana, "CASE-905");
    const newer = await credits(e, "y-905", 200); assert.equal((await e.row("ben")).refund_offer?.amount_minor, 200); assert.deepEqual(await closes(e.ids.ben!, "CASE-905", 200), { closed: true }); await credits(e, "x-905", 100);
    assert.deepEqual([(await refundOf(e, newer))![2], (await said(e, 200, "CASE-906", newer, { already_sent: true })).owed, await promise(e)], ["new", 200, { owed: 200, by_hand: 0, promised: 0, void: 200 }]);
    // What an operator answered about a credit counts for good, whichever one the carrier states after that.
    const said1 = await w.one("SELECT held_credits->'one-904'->>'at' FROM public.trail_fare_instructions WHERE id=$1", [d.ids.ben]); await credits(d, "one-904", 300); await credits(d, "two-904", 200); assert.equal(await w.one("SELECT held_credits->'one-904'->>'at' FROM public.trail_fare_instructions WHERE id=$1", [d.ids.ben]), said1);
  });
  it("K100 once another case sent a part of a later credit, nobody is asked for the rest of it before the case that had promised money says what it sends", async () => {
    const part = async (ref: string) => { const p = await promisedFirst(ref); assert.equal((await said(p.f, 100, `${ref}-B`, p.credit, { already_sent: true })).owed, 500); assert.deepEqual(await promise(p.f), { owed: 500, by_hand: 200, promised: 0, void: 300 }); return p; };
    const a = await part("CASE-910"); assert.deepEqual([await closes(a.id, "CASE-910", 0), await promise(a.f)], [{ closed: true }, { owed: 200, by_hand: 200, promised: 0, void: 0 }]);
    const b = await part("CASE-911"); assert.deepEqual([await closes(b.id, "CASE-911", 500), await promise(b.f)], [{ closed: true }, { owed: 500, by_hand: 500, promised: 500, void: 0 }]);
  });
  it("K101 a credit that the payer could take is a question once their bank took money, because they cannot take it any more", async () => {
    const offered300 = async (ref: string) => { const { f, id } = await paidBy("ben"), credit = await credits(f, ref, 300); assert.deepEqual([(await f.row("ben")).refund_offer?.amount_minor, (await row(f)).return_owed, await f.listed("ben")], [300, 0, null]); return { f, id, credit }; };
    const open = (id: string, credit: string) => w.one<boolean>("SELECT held_credits->$2::text ? 'open' FROM public.trail_fare_instructions WHERE id=$1", [id, credit]);
    const a = await offered300("c-920"); await bankSays(a.id, "K101", "under_review", 200); assert.deepEqual([(await row(a.f)).return_owed, (await row(a.f)).refunds], [0, []], "nothing is decided");
    await bankSays(a.id, "K101", "lost", 200, 1); assert.equal((await a.f.row("ben")).refund_offer, null);
    assert.deepEqual([await waitsNow(a.f), await refundOf(a.f, a.credit), await w.one("SELECT public.trail_fare_open_case($1) AND public.trail_fare_return_owed($1)=300", [a.id])], [[true, 300, 0, 0], ["held", 300, "back"], true]);
    assert.equal((await nought(a.f, "ben", a.credit, "CASE-920")).owed, 300); assert.deepEqual([(await row(a.f)).by_hand, await refundOf(a.f, a.credit)], [300, ["short", 300, null]]);
    // It was that money, or a part of it.
    const b = await offered300("c-921"); await bankSays(b.id, "K101", "lost", 200, 1); assert.equal((await sameMoney(b.id, b.credit, null, "CASE-921")).owed, 100); assert.equal(await open(b.id, b.credit), false, "nor does the record say any more that they can take it"); assert.equal((await said(b.f, 100, "CASE-921", b.credit)).owed, 0); assert.equal(await b.f.listed("ben"), null);
    // It was sent by hand, or a case takes it over.
    const c = await offered300("c-922"); await bankSays(c.id, "K101", "lost", 200, 1); assert.equal((await said(c.f, 300, "CASE-922", c.credit, { already_sent: true })).owed, 0); assert.equal(await c.f.listed("ben"), null); assert.equal(await open(c.id, c.credit), false);
    const e = await offered300("c-923"); await bankSays(e.id, "K101", "lost", 200, 1); await nought(e.f, "ben", e.credit, "CASE-923"); assert.deepEqual([await closes(e.id, "CASE-923", 300), await promise(e.f)], [{ closed: true }, { owed: 300, by_hand: 300, promised: 300, void: 0 }]); assert.equal((await said(e.f, 300, "CASE-923", e.credit)).owed, 0); assert.equal(await e.f.listed("ben"), null);
    // A case that had promised money knew nothing of it, whether or not anybody read the payment since.
    const g = await fareOf({ shares: { ana: 600, ben: 600 } }), id = g.ids.ben!; await g.hold("ana", "ben"); await g.act("ben", "capture"); await g.act("ana", "withdraw"); await other.call("operator", w.id.admin, g.ids.ana, "CASE-924"); const later = await credits(g, "c-924", 100); assert.deepEqual(await closes(id, "CASE-924", 300), { closed: true });
    await bankSays(id, "K101", "lost", 200, 1); assert.deepEqual([await refundOf(g, later), (await promise(g)).void], [["held", 100, "back"], 300]); assert.equal((await said(g, 100, "CASE-924-B", later, { already_sent: true })).owed, 300); assert.deepEqual(await promise(g), { owed: 300, by_hand: 0, promised: 0, void: 300 }, "what the bank took can be what that case meant, so it has to say it once more"); assert.deepEqual([await closes(id, "CASE-924", 300), await promise(g)], [{ closed: true }, { owed: 300, by_hand: 300, promised: 300, void: 0 }]);
    // The bank decided for us: the offer stands.
    const h = await offered300("c-925"); await bankSays(h.id, "K101", "won", 200, 1); assert.deepEqual([(await h.f.row("ben")).refund_offer?.amount_minor, (await row(h.f)).return_owed, await h.f.listed("ben")], [300, 0, null]);
  });
  /** Ben asks for a refund, and the worker is gone before the processor hears of it. */
  const neverArrived = async (f: Fare, minor: number) => { const had = new Set(await named(f, "ben")); w.loseReply("refundPayment", "before"); await assert.rejects(asksBack(f, "ben", minor, await w.worker()), WorkerGone); return (await named(f, "ben")).find((c) => !had.has(c))!; };
  const sweeps = async (id: string) => { await triesAgain(id); await alone(id); await other.call("tick"); };
  it("K102 a refund that the processor has and nobody here asked for is never taken for another one, whatever its report leaves out", async () => {
    for (const minor of [300, 500]) {
      // One refund is pending there, and its report leaves it out. The next one never arrived, and somebody refunded that on the website.
      const { f, id } = await paidBy("ben"); const less = (intent: any) => ({ ...intent, amountRefundedMinor: Math.max(intent.amountRefundedMinor - minor, 0) });
      const known = new Set<string>();
      w.distort((method, real) => method === "readFareMovements" ? real.filter((m: any) => !known.has(m.operation)) : real?.status !== "ok" ? real : method === "getPaymentIntent" ? { ...real, value: less(real.value) } : method !== "findRefund" ? real
        : { ...real, value: { ...real.value, intent: less(real.value.intent), seen: real.value.seen.map((x: any) => known.has(x.refundRef) ? { ...x, state: "pending" } : x) } });
      try {
        await asksBack(f, "ben", minor); const [first] = await named(f, "ben"); known.add((await w.one<string>("SELECT operation FROM public.trail_fare_credit_requests WHERE instruction=$1", [id]))!);
        const lost = await neverArrived(f, minor); await onItsSite(id, minor); await f.row("ben"); const sent = (await refundsSent(id)).length; await sweeps(id);
        assert.deepEqual([minor, (await refundsSent(id)).length - sent, (await refundOf(f, lost))![0], (await refundOf(f, first!))![0]], [minor, 0, "asked", "accepted"], "its message has not come, so it waits");
        await triesAgain(id); assert.deepEqual([await asksFor(f, "ben"), (await refundsSent(id)).length - sent], [{ state: "refund_pending" }, 0], "also when its payer asks once more");
        await w.deliver(other); await sweeps(id); assert.deepEqual([minor, (await refundsSent(id)).length - sent, await refundOf(f, lost), (await refundOf(f, first!))![0], (await row(f)).by_hand], [minor, 0, ["ended", minor, "back"], "accepted", 0], "now somebody can say what it was");
      } finally { w.distort(null); }
      assert.equal((await w.standing(id))!.refunded, 2 * minor);
    }
    // Somebody refunded it on the website, that is still on its way there, and no report counts it yet. Only the list of refunds shows it.
    const c = await paidBy("ben"), waits = await neverArrived(c.f, 300), hides = (intent: any) => ({ ...intent, amountRefundedMinor: 0 }); await onItsSite(c.id, 300); const before = (await refundsSent(c.id)).length;
    w.distort((method, real) => method === "readFareMovements" ? [] : real?.status !== "ok" ? real : method === "getPaymentIntent" ? { ...real, value: hides(real.value) } : method !== "findRefund" ? real
      : { ...real, value: { ...real.value, intent: hides(real.value.intent), seen: real.value.seen.map((x: any) => ({ ...x, state: "pending" })) } });
    try { await sweeps(c.id); assert.deepEqual([(await refundsSent(c.id)).length - before, (await refundOf(c.f, waits))![0]], [0, "asked"], "it may be this one"); } finally { w.distort(null); }
    await w.deliver(other); await sweeps(c.id); assert.deepEqual([(await refundsSent(c.id)).length - before, await refundOf(c.f, waits)], [0, ["ended", 300, "back"]]);
    // The first one is in the report, and nobody refunded anything by themselves: then the second one is sent.
    const { f, id } = await paidBy("ben"); await asksBack(f, "ben", 300); const lost = await neverArrived(f, 300); await sweeps(id); await w.deliver(other); assert.deepEqual([await refundOf(f, lost), (await w.standing(id))!.refunded, await f.listed("ben")], [["done", 0, null], 600, null]);
    // One that failed or was cancelled there is no money.
    const b = await paidBy("ben"), again = await neverArrived(b.f, 300);
    w.distort((method, real) => method !== "findRefund" || real.status !== "ok" ? real : { ...real, value: { ...real.value, seen: [...real.value.seen, ...["failed", "canceled"].map((state) => ({ refundRef: `site-${state}`, state, amount: { amountMinor: 300, currency: "USD" }, requestKey: null, createdAt: new Date().toISOString() }))] } });
    try { await sweeps(b.id); } finally { w.distort(null); } await w.deliver(other); assert.deepEqual([await refundOf(b.f, again), (await w.standing(b.id))!.refunded], [["done", 0, null], 300]);
  });
  it("K103 two refunds that never arrived do not explain money for each other: none is sent while somebody has to say what that money was", async () => {
    for (const heard of [true, false]) for (const together of ["one sweep", "the sweep and the payer"]) {
      const { f, id } = await paidBy("ben"), one = await neverArrived(f, 300), two = await neverArrived(f, 300), what = `${heard} ${together}`; await onItsSite(id, 300); if (heard) await w.deliver(other);
      const sent = (await refundsSent(id)).length; await triesAgain(id); await alone(id); if (together !== "one sweep") await w.all("UPDATE public.trail_fare_credit_requests SET tried_at=statement_timestamp() WHERE instruction=$1 AND credit=$2", [id, two]);
      const lookup = w.stall("findRefund"), sweep = other.call("tick"); let payer: Promise<unknown> = Promise.resolve();
      try { await Promise.race([lookup.arrived, sweep.then(() => assert.fail("nobody looked for it"))]); if (together !== "one sweep") { payer = asksFor(f, "ben", worker); await payer; } } finally { lookup.release(); lookup.cancel(); }
      await sweep; await payer; await w.deliver(other); await sweeps(id);
      assert.deepEqual([what, (await refundsSent(id)).length - sent, (await w.standing(id))!.refunded, (await refundOf(f, one))![0], (await refundOf(f, two))![0], (await row(f)).return_owed, (await row(f)).by_hand], [what, 0, 300, "ended", "ended", 600, 0]);
      // It was the first one. Then the second one has to go back, and nothing else.
      assert.equal((await sameMoney(id, one, null, "CASE-930")).owed, 300); await nought(f, "ben", two, "CASE-930"); assert.deepEqual([(await row(f)).by_hand, (await said(f, 300, "CASE-930", two)).owed, await f.listed("ben")], [300, 0, null], what);
    }
    // Without other money both are sent, one after the other.
    const { f, id } = await paidBy("ben"); await neverArrived(f, 300); await neverArrived(f, 200); await sweeps(id); await w.deliver(other); assert.deepEqual([(await w.standing(id))!.refunded, await f.listed("ben")], [500, null]);
  });
  it("K104 a refund that was taken back without a report of it keeps its time, so that what somebody said about it stands", async () => {
    /** Somebody refunded it on the website, and it is in the books. */
    const onSite = async (id: string, ref: string, minor: number, minute: number, refunded: number) => { await wentThrough(id, ref, minor, minute, refunded); await w.all("DELETE FROM public.trail_fare_credit_requests WHERE instruction=$1 AND credit=$2", [id, ref]); };
    const { f, id } = await paidBy("ben"); await w.deliver(other); await refusedRefund(f, "ben", 300); const [first] = await named(f, "ben"); await onSite(id, "one-935", 300, 1, 300);
    // The first one was taken back and another one was made, and the server heard only of the end of that.
    await onSite(id, "two-935", 300, 3, 300); const fell = () => w.all("SELECT minor::int AS minor,at=(SELECT o.provider_time FROM public.trail_fare_observations o WHERE o.instruction=$1 AND o.provider_time>now()+interval '2 minutes' ORDER BY o.provider_time LIMIT 1) AS first FROM public.trail_fare_fallen($1)", [id]);
    assert.deepEqual([await fell(), await refundOf(f, first!)], [[{ minor: 300, first: true }], ["refused", 300, "back"]]); assert.equal((await sameMoney(id, first!, null, "CASE-935")).owed, 0); await closes(id, "CASE-935"); assert.equal(await f.listed("ben"), null);
    await wentThrough(id, "more-935", 200, 5, 500);
    assert.deepEqual([await fell(), await refundOf(f, first!), await w.one("SELECT public.trail_fare_open_case($1)", [id]), await f.listed("ben")], [[{ minor: 300, first: true }], ["refused", 0, null], false, null], "nothing happened to that money");
    // One that is taken back later has its own time.
    await reports(id, 300, 6); assert.deepEqual([await refundOf(f, "more-935"), await refundOf(f, first!)], [["undone", 200, "back"], ["refused", 0, null]]);
    // A report that comes too early for the second refund is made good by the next one. Of the three, only the one that is missing at the end was taken back, and that is its time.
    const g = await paidBy("ben"); await w.deliver(other); const gone = () => w.all("SELECT minor::int AS minor,at=(SELECT max(o.provider_time) FROM public.trail_fare_observations o WHERE o.instruction=$1) AS last FROM public.trail_fare_fallen($1)", [g.id]);
    await onSite(g.id, "a-936", 300, 1, 300); await onSite(g.id, "b-936", 300, 3, 300); assert.deepEqual(await gone(), [{ minor: 300, last: true }], "until then it is missing");
    await reports(g.id, 600, 5); assert.deepEqual(await gone(), []); await onSite(g.id, "c-936", 300, 7, 600); assert.deepEqual(await gone(), [{ minor: 300, last: true }], "once, and not twice");
  });
  it("K105 money that came back while a refund is looked for is on record before anything is decided", async () => {
    for (const [how, who] of [["on the website", "the sweep"], ["on the website", "the payer"], ["through the bank", "the sweep"], ["through the bank", "the payer"], ["through the bank, with other money before", "the sweep"]] as const) {
      const { f, id } = await paidBy("ben"), before = how.endsWith("before"); let lost: string;
      if (before) {
        await refusedRefund(f, "ben", 100); const [old] = await named(f, "ben"); await onItsSite(id, 100); await w.deliver(other); await f.row("ben"); await sameMoney(id, old!, null, "CASE-940");
        lost = await credits(f, "c-940", 300); await nought(f, "ben", lost, "CASE-940"); w.loseReply("refundPayment", "before"); await assert.rejects(asksFor(f, "ben", await w.worker()), WorkerGone);
      } else lost = await neverArrived(f, 300);
      const sent = (await refundsSent(id)).length; await triesAgain(id); await alone(id); const lookup = w.stall("findRefund"), asks = who === "the sweep" ? other.call("tick") : asksFor(f, "ben");
      try { await Promise.race([lookup.arrived, asks.then(() => assert.fail("nobody looked for it"))]); if (how === "on the website") await onItsSite(id, 300); else await bankSays(id, "K105", "under_review", 300); } finally { lookup.release(); lookup.cancel(); }
      await asks; assert.deepEqual([how, who, (await refundsSent(id)).length - sent, (await refundOf(f, lost))![0]], [how, who, 0, how === "on the website" ? "ended" : "asked"]);
    }
  });
  it("K106 a server that does not look for a refund before it sends it again gets no answer while money is unexplained", async () => {
    const { f, id } = await paidBy("ben"), credit = await neverArrived(f, 500), b = f.booking; assert.ok(b);
    const asks = async (more: object) => w.one<any>(`SELECT public.trail_fare_credit(g.payer,g.trip_id,g.request_id,jsonb_build_object('instruction',g.id,'command_key',c.command_key,'credit',c.credit,'amount_minor',c.amount_minor,'currency',g.material->'currency','payer',g.payer)||
      (SELECT jsonb_build_object('issuer',h.x->'issuer','booking',h.x->'booking','native_receipt',h.x->'native_receipt','locator',h.x->'locator') FROM (SELECT $2::jsonb AS x) h)||$3) FROM public.trail_fare_instructions g JOIN public.trail_fare_credit_requests c ON c.instruction=g.id WHERE g.id=$1`, [id, JSON.stringify(f.booking.credited("ben")), more]);
    assert.deepEqual([(await asks({}))?.reserved, (await asks({ looks: true }))?.unsure], [true, false], "nothing went back, so it can be sent"); await onItsSite(id, 500); await w.deliver(other);
    assert.deepEqual([await asks({}), (await asks({ looks: true }))?.unsure], [null, true]); await assert.rejects(w.one("SELECT public.trail_fare_credit_refused($1,(SELECT c.command_key FROM public.trail_fare_credit_requests c WHERE c.instruction=$1),'not_made')", [id]), /trail_fare_refund_search_stale/);
    // A list with this refund in it cannot say that the processor does not have it.
    await assert.rejects(w.one("SELECT public.trail_fare_credit_refused($1,c.command_key,'not_made',jsonb_build_array(jsonb_build_object('refund','re_there','request',c.command_key,'minor',500))) FROM public.trail_fare_credit_requests c WHERE c.instruction=$1", [id]), /trail_fare_refund_search_stale/);
    assert.equal((await refundOf(f, credit))![0], "asked"); await sweeps(id); assert.deepEqual([await refundOf(f, credit), (await w.standing(id))!.refunded], [["ended", 500, "back"], 500]);
    // That it ended is what everybody hears from then on, and nothing is sent.
    assert.equal(await w.one("SELECT public.trail_fare_credit_refused($1,c.command_key,'not_made','[]') FROM public.trail_fare_credit_requests c WHERE c.instruction=$1", [id]), true);
  });
  /** An answer that two are the same money, written past the function that refuses it while one of them is still being asked for (K112). */
  const onRecord = (id: string, credit: string, as: string) => w.all("INSERT INTO public.trail_fare_outside_returns(id,instruction,amount_minor,answer,credit,same_as,covers_minor,case_ref,credits,back_minor,bank_minor,direct_minor,recorded_by,recorded_at) VALUES(gen_random_uuid(),$1,0,'same',$2,$3,0,'CASE-PAST','{}',0,0,0,$4,clock_timestamp())", [id, credit, as, w.id.admin]);
  it("K111 a refund that the processor does not have ends or is sent for reasons of its own, whatever happens to another one of the same payment", async () => {
    const says = (id: string, credit: string) => w.one<boolean>("SELECT public.trail_fare_credit_refused($1,c.command_key,'not_made','[]') FROM public.trail_fare_credit_requests c WHERE c.instruction=$1 AND c.credit=$2", [id, credit]), ends = (id: string, credit: string) => w.one("SELECT no_effect_event FROM public.trail_fare_credit_requests WHERE instruction=$1 AND credit=$2", [id, credit]);
    // Money from the website may be the first one. An operator said that it is not the second one.
    const a = await paidBy("ben"), one = await neverArrived(a.f, 300); await onItsSite(a.id, 250); await w.deliver(other); const two = await credits(a.f, "two-950", 200); await nought(a.f, "ben", two, "CASE-950");
    w.loseReply("refundPayment", "before"); await assert.rejects(asksFor(a.f, "ben", await w.worker()), WorkerGone); assert.deepEqual([await says(a.id, one), await ends(a.id, one), await ends(a.id, two), await says(a.id, two), await ends(a.id, two)], [true, "closed:not_made", null, false, null]);
    // The payer's bank came in between.
    const b = await paidBy("ben"), lost = await neverArrived(b.f, 300); assert.equal(await says(b.id, lost), false); await bankSays(b.id, "K111", "under_review", 300); await assert.rejects(says(b.id, lost), /trail_fare_refund_search_stale/); assert.equal(await ends(b.id, lost), null);
    // An operator sent the money by hand for the one before it, and it is on record that both are the same. Nobody can say so at this moment (K112), and the database would know what to do all the same.
    const c = await paidBy("ben"); await refusedRefund(c.f, "ben", 300); const [old] = await named(c.f, "ben"); assert.equal((await said(c.f, 300, "CASE-951", old!)).owed, 0); const next = await credits(c.f, "next-951", 300); await nought(c.f, "ben", next, "CASE-951");
    w.loseReply("refundPayment", "before"); await assert.rejects(asksFor(c.f, "ben", await w.worker()), WorkerGone); await onRecord(c.id, old!, next); assert.deepEqual([await says(c.id, next), await ends(c.id, next)], [true, "closed:not_made"]);
    // The processor made one that had been given up here, and only its report shows that, after somebody spoke about the next one. All that it has is ours, and still an operator has to look first.
    const hides = (intent: any) => ({ ...intent, amountRefundedMinor: 0 }); w.distort((method, real) => method === "readFareMovements" ? [] : real?.status === "ok" && method === "getPaymentIntent" ? { ...real, value: hides(real.value) } : real);
    let d: Awaited<ReturnType<typeof givenUp>>, later: string;
    try {
      d = await givenUp(300, "CASE-952", 0); later = await credits(d.f, "later-952", 200); await nought(d.f, "ben", later, "CASE-952"); w.loseReply("refundPayment", "before"); await assert.rejects(asksFor(d.f, "ben", await w.worker()), WorkerGone);
    } finally { w.distort(null); }
    const sent = (await refundsSent(d.id)).length; await sweeps(d.id); assert.deepEqual([(await refundsSent(d.id)).length - sent, await refundOf(d.f, later), (await refundOf(d.f, d.first))![0]], [0, ["ended", 200, "back"], "ended"]);
    await w.deliver(other); assert.deepEqual([await refundOf(d.f, later), (await refundOf(d.f, d.first))![0], (await row(d.f)).by_hand], [["ended", 200, null], "done", 200], "then it is known what that money was, and the next one goes back by hand");
  });
  it("K112 nobody can say that a refund is the same money as one that is still being asked for, so it does not go back by hand and through the processor", async () => {
    // The processor refused 300, and an operator sent them by hand. The carrier credits 300, and the operator says that this is money of its own.
    const paid = async (ref: string) => { const p = await paidBy("ben"); await refusedRefund(p.f, "ben", 300); const [old] = await named(p.f, "ben"); assert.equal((await said(p.f, 300, ref, old!)).owed, 0); return { ...p, old: old! }; };
    const lost = async (f: Fare) => { w.loseReply("refundPayment", "before"); await assert.rejects(asksFor(f, "ben", await w.worker()), WorkerGone); }, times = async (id: string) => (await refundsSent(id)).length;
    // Its payer asks for it, and the worker stops before the processor hears of that. Until this has an outcome nobody can say that both are the same after all. It is sent once.
    const a = await paid("CASE-980"), next = await credits(a.f, "next-980", 300); await nought(a.f, "ben", next, "CASE-980"); await lost(a.f); const had = await entries(a.id), before = await times(a.id);
    for (const when of ["at once", "later"]) { assert.deepEqual([when, await sameMoney(a.id, a.old, next, "CASE-980"), (await entries(a.id)).length], [when, { error: "refund_waiting" }, had.length]); await triesAgain(a.id); }
    await sweeps(a.id); await sweeps(a.id); await w.deliver(other); assert.deepEqual([await times(a.id) - before, await refundOf(a.f, next), (await w.standing(a.id))!.refunded, (await row(a.f)).returned_twice], [1, ["done", 0, null], 300, false]);
    // The same when the one that is named is itself said to be the same as the one that is being asked for.
    const b = await paid("CASE-981"), one = await credits(b.f, "one-981", 300), two = await credits(b.f, "two-981", 300); assert.ok((await sameMoney(b.id, one, two, "CASE-981")).entry); await nought(b.f, "ben", two, "CASE-981"); await lost(b.f);
    const said981 = (await entries(b.id)).length; assert.deepEqual([await sameMoney(b.id, b.old, one, "CASE-981"), (await entries(b.id)).length, await refundOf(b.f, two)], [{ error: "refund_waiting" }, said981, ["asked", 0, null]]);
    // An hour later the case can be closed. That ends the request, and then it can be said. Nothing is owed any more, and nothing is sent.
    await triesAgain(b.id); await stopped(b.id); assert.deepEqual([await closes(b.id, "CASE-981"), await refundOf(b.f, two)], [{ closed: true }, ["ended", 300, null]]); const sent = await times(b.id);
    assert.equal((await sameMoney(b.id, b.old, one, "CASE-981")).owed, 0); await sweeps(b.id); await w.deliver(other); assert.deepEqual([await times(b.id) - sent, (await w.standing(b.id))!.refunded, (await row(b.f)).return_owed, (await row(b.f)).returned_twice], [0, 0, 0, false]);
    // What the processor accepted has gone. Then it has to be possible to put on record that the money went back twice.
    const d = await paid("CASE-982"), gone = await credits(d.f, "gone-982", 300); await nought(d.f, "ben", gone, "CASE-982"); await asksFor(d.f, "ben"); assert.deepEqual(await refundOf(d.f, gone), ["accepted", 0, null]);
    assert.equal((await sameMoney(d.id, d.old, gone, "CASE-982")).owed, 0); await w.deliver(other); assert.deepEqual([await refundOf(d.f, gone), (await row(d.f)).returned_twice], [["done", 0, null], true]);
    // Should such an answer be on record in some other way, the server asks the database before it sends anything a second time.
    const e = await paid("CASE-983"), last = await credits(e.f, "last-983", 300); await nought(e.f, "ben", last, "CASE-983"); await lost(e.f); await onRecord(e.id, e.old, last); const until = await times(e.id);
    await sweeps(e.id); await w.deliver(other); assert.deepEqual([await times(e.id) - until, await refundOf(e.f, last), (await w.standing(e.id))!.refunded], [0, ["ended", 0, null], 0]);
    // Nor when the carrier changed the amount of one that was said to be the same money: that has to be said once more first, and an operator is asked about both.
    const g = await paid("CASE-984"), x = await credits(g.f, "x-984", 300), y = await credits(g.f, "y-984", 300); assert.ok((await sameMoney(g.id, x, y, "CASE-984")).entry); await nought(g.f, "ben", y, "CASE-984"); await lost(g.f); const then = await times(g.id);
    await credits(g.f, x, 400); assert.deepEqual([await refundOf(g.f, x), await refundOf(g.f, y)], [["held", 400, "changed"], ["asked", 0, null]]);
    await sweeps(g.id); await w.deliver(other); assert.deepEqual([await times(g.id) - then, await refundOf(g.f, x), await refundOf(g.f, y), (await w.standing(g.id))!.refunded], [0, ["held", 400, "changed"], ["ended", 300, "changed"], 0]);
  });
  it("K107 what a case promised for a refund that went through stays a question of its own, also when a credit comes that can be the rest of it", async () => {
    // 500 for a refund of 300 without an answer, and for something that nobody had credited. The refund goes through after all, and the carrier credits 200.
    const p = await givenUp(300, "CASE-950", 500); await w.deliver(other); const credit = await credits(p.f, "c-950", 200), r = await row(p.f); assert.deepEqual([r.promise_void, r.promise_other, r.case_by_hand, await refundOf(p.f, credit)], [500, 200, 0, ["held", 200, "new"]], "more than this credit can be, so nobody is offered to say so with one tap");
    assert.equal((await said(p.f, 300, "CASE-950", p.first, { already_sent: true, whole: true })).owed, 200); const now = await row(p.f); assert.deepEqual([now.promise_void, now.promise_other, now.returned_twice], [200, 200, true], "those 300 went back twice, and that stays on record");
    assert.deepEqual([await closes(p.id, "CASE-950", 200), await promise(p.f)], [{ closed: true }, { owed: 200, by_hand: 200, promised: 200, void: 0 }]);
  });
  it("K108 a credit is not kept from its payer because of a promise for another refund, and what was said about money that went back does not grow", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 300); assert.deepEqual(await closes(id, "CASE-960", 300), { closed: true }); const credit = await credits(f, "c-960", 200); assert.equal((await nought(f, "ben", credit, "CASE-961")).owed, 500); assert.equal((await f.row("ben")).refund_offer?.amount_minor, 200);
    const g = await paidBy("ben"); await refusedRefund(g.f, "ben", 500); const [was] = await named(g.f, "ben"); await onItsSite(g.id, 300); await w.deliver(other); await g.f.row("ben"); assert.equal((await sameMoney(g.id, was!, null, "CASE-962")).owed, 200);
    assert.equal((await said(g.f, 200, "CASE-962", null, { already_sent: true })).owed, 200, "that was for nothing in particular"); assert.deepEqual(await refundOf(g.f, was!), ["refused", 200, null]);
  });

  // The owner decided on 23 December 2026 that a credit goes back although its payer never asks for it, and that no administrator settles a payment of their own.
  it("K109 a credit that its payer never asked for is owed until it went back, and nobody has to do anything about it", async () => {
    const owes = (id: string) => w.one<number>("SELECT public.trail_fare_return_owed($1)::int", [id]), stands = async (f: Fare) => { const r = await row(f); return { owes: await owes(f.ids.ben!), unclaimed: r.unclaimed, for_operators: r.return_owed, refunds: r.refunds.length, open: r.case_open, listed: Boolean(await f.listed("ben")) }; };
    const quiet = { for_operators: 0, refunds: 0, open: false, listed: false }, { f, id } = await paidBy("ben"), seen = (await row(f)).seen; assert.deepEqual(await stands(f), { ...quiet, owes: 0, unclaimed: 0 });
    await credits(f, "c-970", 300); assert.deepEqual([await stands(f), (await row(f)).seen, (await f.row("ben")).refund_offer?.amount_minor], [{ ...quiet, owes: 300, unclaimed: 300 }, seen, 300], "it is no question, and still theirs to take");
    // While the bank decides they cannot take it, and it is owed all the same.
    await bankSays(id, "K109", "under_review", 200); assert.deepEqual(await stands(f), { ...quiet, owes: 300, unclaimed: 300 }); await bankSays(id, "K109", "won", 200, 1);
    assert.equal((await takes(f))[0], 300); assert.equal((await row(f)).unclaimed, 0, "they asked"); await w.deliver(other); assert.deepEqual([await stands(f), (await w.standing(id))!.refunded], [{ ...quiet, owes: 0, unclaimed: 0, refunds: 1 }, 300]);
    // Never more than what is left. Once somebody reads the payment, it is a question whether what the processor returned was that money.
    const g = await paidBy("ben"); await credits(g.f, "c-971", 300); await onItsSite(g.id, 1000); await w.deliver(other); assert.deepEqual([await owes(g.id), (await row(g.f)).unclaimed], [200, 200]);
    await g.f.row("ben"); assert.deepEqual([await owes(g.id), (await row(g.f)).unclaimed, await refundOf(g.f, "c-971")], [200, 0, ["held", 300, "back"]]);
    // Beside a refund that the processor refused, which an operator sends. What that operator reads afterwards is what is left for them, and the payment leaves their list.
    const h = await paidBy("ben"); await refusedRefund(h.f, "ben", 1000); const [was] = await named(h.f, "ben"); await credits(h.f, "c-972", 300); assert.deepEqual([await owes(h.id), await waitsNow(h.f), (await row(h.f)).unclaimed], [1200, [true, 1000, 1000, 0], 200]);
    for (const when of ["once", "the same once more"]) assert.equal((await said(h.f, 1000, "CASE-972", was!)).owed, 0, when); assert.deepEqual([await owes(h.id), await h.f.listed("ben"), (await row(h.f)).unclaimed], [200, null, 200]);
    // The same when they say that the refused one is what the processor returned, say it once more, and take it back.
    const n = await paidBy("ben"); await refusedRefund(n.f, "ben", 500); const [old] = await named(n.f, "ben"); await credits(n.f, "c-975", 300); await onItsSite(n.id, 500); await w.deliver(other); const same = await sameMoney(n.id, old!, null, "CASE-975");
    assert.deepEqual([same.owed, (await sameMoney(n.id, old!, null, "CASE-975", same.entry)).owed, await owes(n.id), (await row(n.f)).unclaimed], [0, 0, 300, 300]); assert.deepEqual([(await other.call("correct", w.id.admin, same.entry, "CASE-976")).owed, await owes(n.id), (await row(n.f)).unclaimed], [500, 700, 200]);
    // Beside one that is on its way.
    const k = await paidBy("ben"); await credits(k.f, "c-973", 700); assert.equal((await takes(k.f))[0], 700); await credits(k.f, "c-974", 500); assert.deepEqual([await owes(k.id), (await row(k.f)).unclaimed], [500, 500]);
    // The report shows that one, so nothing of it is left to take off. If it does not, and the processor has not said for an hour how that ended, it is owed again, and the other one besides it, as far as there is room.
    const both = async () => { const r = await row(k.f); return [await owes(k.id), r.with_processor, r.unclaimed]; }; await triesAgain(k.id); assert.deepEqual(await both(), [500, 0, 500]); await reports(k.id, 0, 1); assert.deepEqual(await both(), [1200, 700, 500]);
    await reports(k.id, 600, 2); assert.deepEqual(await both(), [700, 700, 0], "600 went back that nobody asked for here, and 700 are on their way"); await reports(k.id, 700, 3); assert.deepEqual(await both(), [500, 0, 500]);
    assert.ok((await said(k.f, 300, "CASE-973", null, { already_sent: true })).entry); assert.equal((await row(k.f)).unclaimed, 200);
  });

  it("K110 no administrator settles a payment of their own: another one has to, and they can still ask to cancel it", async () => {
    const { f, id } = await paidBy("ben"); await refusedRefund(f, "ben", 500); const [was] = await named(f, "ben"), own = { error: "own_payment" };
    const all = async () => JSON.stringify([await w.all("SELECT * FROM public.trail_fare_instructions WHERE id=$1", [id]), await w.all("SELECT * FROM public.trail_fare_outside_returns WHERE instruction=$1 ORDER BY id", [id]), await w.all("SELECT * FROM public.trail_fare_credit_requests WHERE instruction=$1 ORDER BY credit", [id])]);
    const enter = (by: string, minor: number, more: Record<string, unknown> = {}) => other.call("byHand", by, id, { entry: randomUUID(), case: "CASE-980", amount_minor: minor, credit: was, ...more });
    const first = await enter(w.id.admin, 100); assert.equal(first.owed, 400); const before = await all();
    for (const [what, answer] of [["close", await other.call("closeCase", w.id.ben, id, "CASE-981", undefined, 0)], ["close and send", await other.call("closeCase", w.id.ben, id, "CASE-981", undefined, 400)], ["record", await enter(w.id.ben, 400)], ["it has left already", await enter(w.id.ben, 400, { already_sent: true })],
      ["nothing was sent", await enter(w.id.ben, 0)], ["the entry of somebody else once more", await enter(w.id.ben, 100, { entry: first.entry })], ["the same money", await other.call("replaced", w.id.ben, id, { entry: randomUUID(), case: "CASE-981", credit: was, same_as: null })], ["correct", await other.call("correct", w.id.ben, first.entry, "CASE-981")]] as const) assert.deepEqual(answer, own, what);
    assert.equal(await all(), before, "nothing was changed");
    // Somebody else can do all of it, also one who has a payment of their own.
    const g = await fareOf({ shares: { ana: 600, ben: 600 } }); await g.hold("ana", "ben"); await g.act("ben", "capture"); await g.act("ana", "withdraw");
    assert.equal((await other.call("correct", w.id.ana, first.entry, "CASE-982")).corrected, true); assert.equal((await enter(w.id.ana, 200, { case: "CASE-983" })).owed, 300); assert.deepEqual(await other.call("closeCase", w.id.ana, id, "CASE-980", undefined, 300), { closed: true }); assert.equal((await enter(w.id.admin, 300)).owed, 0);
    await credits(f, "c-980", 100); assert.equal((await other.call("replaced", w.id.ana, id, { entry: randomUUID(), case: "CASE-980", credit: "c-980", same_as: was })).owed, 0); assert.equal(await f.listed("ben"), null);
    // That one, which has no outcome, they can ask to cancel all the same.
    assert.equal((await other.call("operator", w.id.ana, g.ids.ana, "CASE-984")).error, undefined);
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

  it("K69 several payments are locked in the order of their ids, as an account deletion locks them, so that the two never wait for each other", async () => {
    const two = await twoFares(), trip = await w.one<string>("SELECT trip_id FROM public.trail_fare_instructions WHERE id=$1", [two.first.instruction]), shared = await fareOf({ shares: { ana: 1200, ben: 1200 } });
    await two.first.act("place_hold", worker); await two.second.act("place_hold", worker); await shared.hold("ana"); await shared.hold("ben");
    const [deletion, act, look] = [await w.session(), await w.session(), await w.session()], pid = (await act.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    try {
      for (const way of ["indexscan", "indexonlyscan", "bitmapscan", "hashjoin", "mergejoin"]) await act.query(`SET enable_${way}=off`);
      const inOrder = async (told: string, ids: string[], sql: string, values: unknown[]) => {
        const [low, high] = [...ids].sort();
        // The later id comes first on disk: whatever does not ask for an order begins there, because this connection reads the rows as they are stored.
        await look.query("SET session_replication_role='replica'");
        const stored = async () => (await look.query("SELECT (SELECT ctid FROM public.trail_fare_instructions WHERE id=$1)<(SELECT ctid FROM public.trail_fare_instructions WHERE id=$2) AS so", [high, low])).rows[0].so as boolean;
        for (let tries = 0; !await stored(); tries++) { assert.ok(tries < 100, "could not be stored in that order"); await look.query("UPDATE public.trail_fare_instructions SET created_at=created_at WHERE id=$1", [tries % 2 ? high : low]); }
        await deletion.query("BEGIN"); await deletion.query("SELECT FROM public.trail_fare_instructions WHERE id=$1 FOR SHARE", [low]); await act.query("BEGIN"); let done = false;
        const acting = act.query(sql, values).finally(() => { done = true; });
        try {
          const waits = async () => (await look.query("SELECT cardinality(pg_blocking_pids($1))>0 AS waits", [pid])).rows[0].waits as boolean;
          for (let tries = 0; !done && tries < 200 && !await waits(); tries++) await new Promise((r) => setTimeout(r, 25));
          assert.deepEqual([told, done, (await look.query("SELECT id FROM public.trail_fare_instructions WHERE id=ANY($1) FOR UPDATE SKIP LOCKED", [ids])).rows.map((r) => r.id)], [told, false, [high]], "it waits for the first one and holds no other");
        } finally { await deletion.query("ROLLBACK"); await acting; await act.query("ROLLBACK"); }
      };
      const mine = [two.first.instruction, two.second.instruction], review = [w.id.ben, trip, two.booking.request];
      await inOrder("ends the permission", mine, "SELECT public.trail_fare_end_permission($1,$2,$3)", review);
      await inOrder("pauses a withdrawal", mine, "SELECT public.trail_fare_pause_withdrawal($1,$2,$3,NULL)", review);
      await inOrder("notes what the carrier says", [shared.ids.ana!, shared.ids.ben!], "SELECT public.trail_fare_carrier_said($1,jsonb_build_object('quote',$2::text,'line',$3::integer,'other_terms',true))", [w.id.ben, shared.booking.quote, shared.booking.locator.line]);
      await look.query("UPDATE public.trail_fare_instructions SET capture_claimed_at=now(),payer_told_at=NULL WHERE id=ANY($1)", [mine]);
      await inOrder("notes that the payer was told", mine, "SELECT public.trail_fare_payer_told($1,$2)", [trip, w.id.ben]);
      await look.query("UPDATE public.trail_fare_instructions SET capture_claimed_at=NULL WHERE id=ANY($1)", [mine]);
    } finally { for (const s of [deletion, act, look]) await s.end(); }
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
        await tryAs(role, "SELECT public.trail_fare_payment_window(NULL)", []),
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
        await tryAs(role, "SELECT public.trail_fare_gone($1)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_direct($1)", [p.instruction]),
        await tryAs(role, "SELECT public.trail_fare_fell($1)", [p.instruction]), await tryAs(role, "SELECT * FROM public.trail_fare_fallen($1)", [p.instruction]), await tryAs(role, "SELECT * FROM public.trail_fare_known($1)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_sends($1,1,NULL)", [p.instruction]), await tryAs(role, "SELECT public.trail_fare_money($1)", [p.instruction]),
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
        await tryAs(role, "UPDATE public.trail_fare_instructions SET case_sends='{}',held_credits='{}' WHERE id=$1", [p.instruction]),
        await tryAs(role, "SELECT id FROM public.trail_fare_outside_returns", []), await tryAs(role, "DELETE FROM public.trail_fare_outside_returns", []),
      ];
    } finally { await s.end(); }
    const none = Array(25 + 43).fill("42501");
    assert.deepEqual(seen, { anon: none, authenticated: none, service_role: [...Array(25).fill("allowed"), ...Array(43).fill("42501")] });
    assert.equal(await w.one("SELECT public.trail_fare_end_permission($1,$2,$3)", [w.id.ben, p.trip, p.booking.request]).then(() => p.pending()), true, "ending permissions leaves a started capture alone");
  });

  it("T84 keeps one-row fare reads bounded and avoids per-payment JIT in the operator list", async () => {
    // Check the installed procedures by signature. A missing function must fail too.
    const estimate: Record<string, number> = { bank: 1, fallen: 2, known: 8, shown: 1, money: 1 };
    const noJit = ["refunds", "money", "to_settle", "operator_row", "payment_window"];
    const names = [...new Set([...Object.keys(estimate), ...noJit])];
    const result = await w.db.query(
      `SELECT f.name, p.prorows::integer AS estimate, p.proconfig AS settings
       FROM unnest($1::text[]) AS f(name)
       JOIN pg_catalog.pg_proc p ON p.oid =
         ('public.trail_fare_' || f.name || '(uuid)')::regprocedure`, [names]);
    assert.equal(result.rows.length, names.length);
    for (const row of result.rows) {
      if (Object.hasOwn(estimate, row.name)) assert.equal(row.estimate, estimate[row.name], row.name);
      if (noJit.includes(row.name)) assert.ok(row.settings?.includes("jit=off"), row.name);
    }
  });

  it("T72-T74 reaches open payments after 1,000 settled fares with bounded work per page", async (t) => {
    const key = (i: number) => "ffffffff-ffff-4fff-bfff-" + String(i).padStart(12, "0");
    const db = await w.session();
    try {
      await db.query("BEGIN");
      await db.query(`
        CREATE TEMP TABLE window_seed ON COMMIT DROP AS
          SELECT n, ('ffffffff-ffff-4fff-bfff-'||lpad(n::text,12,'0'))::uuid AS id,
                 gen_random_uuid() AS trip,gen_random_uuid() AS payer,gen_random_uuid() AS quote
          FROM generate_series(1,1050) n;
        INSERT INTO public.trail_fare_bookings(issuer,booking,binding,quote_id,line_index,trip_id,invoice)
          SELECT 'window',id::text,'[]',quote,0,trip,jsonb_build_object('shares',jsonb_build_object(payer::text,100)) FROM window_seed;
        INSERT INTO public.trail_fare_instructions
          (id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,
           valid_until,claimed_at,capture_claimed_at,case_closed_at,case_closed_for)
          SELECT id,gen_random_uuid(),trip,gen_random_uuid(),quote,0,payer,'window',id::text,id::text,
            '{"amount_minor":100,"currency":"EUR"}',0,now(),now(),
            CASE WHEN n<=1000 THEN now() END,CASE WHEN n<=1000 THEN '{}'::jsonb END FROM window_seed;
        INSERT INTO public.trail_fare_intent_links(instruction,processor,intent,charge_model)
          SELECT id,'window',id::text,'platform' FROM window_seed;
        INSERT INTO public.trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state)
          SELECT id,now(),CASE WHEN n%2=0 THEN 30 ELSE 0 END,100,1,0,'succeeded' FROM window_seed WHERE n<=1000;
        -- Half of the settled ones had a refund that went through, so that the refunds are worked out on every page and not only where something is listed.
        INSERT INTO public.trail_fare_credit_requests(instruction,credit,amount_minor,command_key,asked_at,operation)
          SELECT id,'part',30,'window-'||n,now(),'op-'||n FROM window_seed WHERE n<=1000 AND n%2=0;
        INSERT INTO public.trail_posted_fare_movements SELECT id,'window','op-'||n,'refund',30,'EUR',repeat('0',64) FROM window_seed WHERE n<=1000 AND n%2=0;
        SET LOCAL statement_timeout='5s';
        SET LOCAL ROLE service_role;
      `);
      const access = await db.query("SELECT has_function_privilege('authenticated','public.trail_fare_payment_window(uuid)','execute') AS member, has_function_privilege('anon','public.trail_fare_payment_window(uuid)','execute') AS guest");
      assert.deepEqual(access.rows, [{ member: false, guest: false }]);
      for (const jit of ["on", "off"]) {
        await db.query("SET LOCAL jit = " + jit);
        let cursor: string | null = key(0);
        const times: number[] = [];
        for (let i = 0; i < 21; i++) {
          const start = Date.now();
          const result = await db.query<{page:{payments:{instruction:string}[];next:string|null}}>(
            "SELECT public.trail_fare_payment_window($1) AS page", [cursor]);
          times.push(Date.now() - start);
          const page: { payments: { instruction: string }[]; next: string | null } = result.rows[0]!.page;
          assert.deepEqual(page.payments.map(row => row.instruction),
            i < 20 ? [] : Array.from({ length: 50 }, (_, j) => key(1001 + j)));
          cursor = page.next;
          assert.equal(cursor, i < 20 ? key((i + 1) * 50) : null);
        }
        t.diagnostic(`jit=${jit} settled-page max=${Math.max(...times.slice(0,20))}ms, 50 listed=${times[20]}ms`);
      }
    } finally {
      try { await db.query("ROLLBACK"); } finally { await db.end(); }
    }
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
      // The processor accepted one a moment ago. If it fails without 4395, nobody would see that the money still has to go back.
      const q = await heldPayment(w, worker, "Accepted"); assert.deepEqual(await q.act("capture", worker), { state: "captured" }); q.booking.credit("accepted", "ben", 500);
      assert.ok(await worker.call("decide", q.booking.scope("ben"), { action: "request_refund", instruction: q.instruction, token: (await q.row(worker)).refund_offer.token }));
      await refused(/4395 rollback: Unfinished Trail fare refunds: the processor accepted 1 refund/, "Not ready: the processor accepted 1 refund(s) and has not said how they ended");
      await w.deliver(worker); assert.deepEqual([(await w.standing(q.instruction))!.refunded, await check()], [500, "ready"]);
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
      // The processor returned money by itself, before 4395 came off or after that, and nobody had anything to say about it.
      const site = await paid("Site"), later = await paid("Later"), onItsSite = async (one: P, minor: number) => {
        const [intent] = await w.all<any>("SELECT intent FROM public.trail_fare_intent_links WHERE instruction=$1", [one.instruction]);
        const r = await processor.provider.refundPayment({ intent: { intentRef: intent.intent, chargeModel: "platform", recipientRef: null }, idempotencyKey: `site-${randomUUID()}`, amountMinor: minor, reason: "service_unavailable", refundPlatformFee: false, reverseTransfer: false } as any); assert.equal(r.status, "ok");
      };
      // Of one only the processor's report shows it: its message has not come. One credit was seen by its payer and not taken.
      const shown = await paid("Shown"), untaken = await paid("Untaken"); assert.equal(await credited(untaken, "untaken-1", 300), 300);
      await onItsSite(site, 500); await w.deliver(worker); await site.row(worker); assert.equal((await w.standing(site.instruction))!.refunded, 500);
      await enter(part, 400, "CASE-86"); await worker.call("correct", w.id.admin, (await enter(mistaken, 400, "CASE-87")).entry, "CASE-87"); assert.match(await check(), /1 payment\(s\) were taken and wait to be settled/);
      for (const one of [mistaken, closed]) await w.all("UPDATE public.trail_fare_instructions SET case_closed_at=now(),case_closed_by=$2,case_closed_ref='CASE-88',case_closed_for=public.trail_fare_to_settle(id) WHERE id=$1", [one.instruction, w.id.admin]);
      // What its payer never asked for has to go back as well, so both refuse and name it. No operator has it on their list, so the payer has to take it.
      const [installed, had] = [await functions(), await kept()]; w.db.on("notice", (n: any) => said.push(n.message)); const names = () => said.splice(0).filter((x) => /has not asked for the credit/.test(x)), named = `the payer of payment ${untaken.instruction} has not asked for the credit untaken-1 of 300 yet`;
      assert.deepEqual([await check(), names()], ["Not ready: money of 1 payment(s) still has to go back", [named]]);
      try { await assert.rejects(w.db.query(ROLLBACK), /4395 rollback: Trail fares still to be returned: money of 1 payment/); } finally { await w.db.query("ROLLBACK"); } assert.deepEqual([names(), await functions()], [[`4395 rollback: ${named}`], installed]);
      // Had their bank taken some, they could not take it any more. Then the operators' list has it, and it is not named as theirs to take.
      await w.db.query("BEGIN"); await w.db.query("INSERT INTO public.trail_fare_disputes(instruction,processor,dispute,provider_time,state_rank,state,amount_minor,currency) VALUES($1,'fake','dp-untaken',now(),2,'lost',100,'USD')", [untaken.instruction]);
      assert.match(await check(), /^Not ready: /); assert.deepEqual([names(), (await check()), names()], [[], "Not ready: money of 1 payment(s) still has to go back", [named]]);
      assert.ok(await takes(untaken)); await w.deliver(worker); assert.deepEqual([had.length, await check(), names(), await triggers()], [6, "ready", [], 0]);
      await w.db.query(ROLLBACK);
      assert.deepEqual([said.filter((x) => /settled by an operator/.test(x)).map((x) => x.match(/: (\d+) payment/)![1]), await kept(), await triggers()], [["4"], had, 1]);
      // One that is on record all the same, as a repair by hand could leave it.
      await w.all("UPDATE public.trail_fare_instructions SET held_credits=held_credits||jsonb_build_object('untaken-0',jsonb_build_object('amount_minor',100,'at',clock_timestamp(),'open',true)) WHERE id=$1", [untaken.instruction]);
      for (const [one, ref] of [[part, "part"], [mistaken, "mistaken"], [closed, "closed"]] as const) {
        one.booking.credit(ref, "ben", 500); await assert.rejects(takes(one), /Trips storage unavailable/, ref);
      }
      await onItsSite(later, 300); await w.deliver(worker);
      for (const [one, ref] of [[site, "site"], [later, "later"]] as const) {
        one.booking.credit(ref, "ben", 500); await one.row(worker); await assert.rejects(takes(one), /Trips storage unavailable/, ref); assert.equal(await w.one("SELECT count(*)::int FROM public.trail_fare_credit_requests WHERE instruction=$1", [one.instruction]), 0);
      }
      await onItsSite(shown, 500); await shown.row(worker); assert.equal(await w.one("SELECT count(*)::int FROM public.trail_posted_fare_movements WHERE instruction=$1 AND kind='refund'", [shown.instruction]), 0);
      shown.booking.credit("shown", "ben", 500); await assert.rejects(takes(shown), /Trips storage unavailable/, "only the report shows it");
      plain.booking.credit("plain", "ben", 300); assert.ok(await takes(plain)); await plain.row(worker);
      // The report shows the first one, whose message has not come. That is no money that nobody asked for.
      assert.equal(await w.one("SELECT count(*)::int FROM public.trail_posted_fare_movements WHERE instruction=$1 AND kind='refund'", [plain.instruction]), 0); plain.booking.credit("plain-2", "ben", 200); assert.ok(await takes(plain));
      untaken.booking.credit("untaken-2", "ben", 200); assert.ok(await takes(untaken)); await w.deliver(worker);
      assert.deepEqual(await Promise.all([part, mistaken, closed, plain].map(async (one) => (await w.standing(one.instruction))!.refunded)), [0, 0, 0, 500], "whoever paid without an operator still gets a refund");
      await w.db.query(MIGRATION);
      assert.deepEqual([(await w.standing(untaken.instruction))!.refunded, await w.one("SELECT public.trail_fare_return_owed($1)::int", [untaken.instruction]), await w.one("SELECT public.trail_fare_open_case($1)", [untaken.instruction]), await w.one("SELECT public.trail_fare_open_case($1)", [plain.instruction])], [500, 100, true, false], "they took another one, and nobody offers them that one any more");
      assert.deepEqual([await functions(), await kept(), await triggers(), (await part.row(worker)).refund_offer, (await worker.call("find", part.instruction)).payments[0].refunds.map((r: any) => r.state)], [installed, had, 0, null, ["held"]], "and an operator is asked about the credit");
      assert.equal((await enter(untaken, 0, "CASE-89", "untaken-0")).owed, 100); assert.deepEqual([(await worker.call("find", untaken.instruction)).payments[0].refunds.find((r: any) => r.credit === "untaken-0").state, (await untaken.row(worker)).refund_offer], ["short", null], "also when an operator said that it is money of its own: it goes back by hand");
      for (const [one, back] of [[site, 500], [later, 300]] as const) assert.deepEqual([(await one.row(worker)).refund_offer, (await worker.call("find", one.instruction)).payments[0].refunds.map((r: any) => [r.state, r.asks]), (await w.standing(one.instruction))!.refunded], [null, [["held", "back"]], back], "it may be that money");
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
