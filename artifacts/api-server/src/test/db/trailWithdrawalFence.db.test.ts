/**
 * A withdrawal and a capture of the same payment, in every order
 * (paidChangeWorld.ts).
 *
 * The rule: a withdrawal is confirmed only when that payment can no longer be
 * taken. Today it is also confirmed while a claimed capture is on its way
 * (trailPaidInterruptions.db.test.ts, I7). proposals/trail_withdrawal_fence.sql
 * closes that. It is a PROPOSAL with no number: each case applies it to its own
 * throwaway database, and nothing else in the repository has it.
 *
 * Ben has approved USD 1200, held and not yet captured, for a booking that
 * replaced Ana's. Amounts are in minor units.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, WorkerGone, type World } from "./paidChangeWorld.ts";

type Booking = Awaited<ReturnType<Awaited<ReturnType<World["day"]>>["offer"]>>;
type Worker = Awaited<ReturnType<World["worker"]>>;
const sql = (name: string) => readFileSync(new URL(`./proposals/${name}`, import.meta.url), "utf8");
const FENCE = sql("trail_withdrawal_fence.sql"), ROLLBACK = sql("trail_withdrawal_fence.rollback.sql");
const FUNCTIONS = `SELECT md5(string_agg(pg_get_functiondef(p.oid)||coalesce(p.proacl::text,''), '|' ORDER BY p.proname))
  FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('trail_fare_instruction','trail_claim_fare_capture')`;

describe("a withdrawal against a claimed capture (proposal)", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker, other: Worker, booking: Booking, instruction: string;
  const act = (action: string, by = worker) => by.call("decide", booking.scope("ben"), { action, instruction });
  const row = async (by = worker) => (await by.call("history", w.id.ben, w.trip)).find((r: { id: string }) => r.id === instruction);
  const captures = () => w.operations.filter((o) => o.method === "capturePaymentIntent" && o.key.endsWith(instruction)).map((o) => o.outcome);
  const UNTOUCHED = { state: "requires_capture", capturable: 1200, captured: 0, refunded: 0 };
  const TAKEN = { state: "succeeded", capturable: 0, captured: 1200, refunded: 0 };
  /** Nothing that is delivered or asked again may move the books. */
  const settled = async (net: Record<string, number>, by = worker) => {
    await w.deliver(by, { duplicates: 1 });
    assert.deepEqual(await w.balances(), { "ana USD": 1000, ...net });
    const books = await w.books();
    for (const action of ["capture", "withdraw"]) await act(action, by);
    await w.deliver(by, { duplicates: 1 });
    assert.deepEqual({ ...(await w.books()), instructions: null }, { ...books, instructions: null });
  };

  beforeEach(async () => {
    w = await paidChangeWorld(); await w.db.query(FENCE);
    [worker, other] = [await w.worker(), await w.worker()];
    const museum = await w.day("Museum", { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"] });
    const original = await museum.offer({ shares: { ana: 1000 } });
    await original.share(); await original.agree(); original.confirm("original");
    await w.buy(worker, original, "ana");
    booking = await museum.offer({ shares: { ben: 1200 } });
    await booking.share({ ben: 1200 }); await booking.agree(); booking.confirm("replacement");
    instruction = await w.hold(worker, booking, "ben");
  });
  afterEach(async () => { await w?.close(); });

  it("F1 withdrawn first: the capture is refused, whether the worker read the hold before or after", async () => {
    const late = w.stall("getPaymentIntent"), slow = act("capture");
    await late.arrived;
    assert.deepEqual(await act("withdraw", other), { withdrawn: true });
    late.release();
    assert.equal(await slow, null);
    assert.equal(await act("capture", other), null);
    assert.deepEqual([captures(), await w.standing(instruction)], [[], UNTOUCHED]);
    await settled({});
  });

  it("F2 captured first: a withdrawal while the capture is on its way is not confirmed, and the capture lands once", async () => {
    const late = w.stall("capturePaymentIntent"), slow = act("capture");
    await late.arrived;
    for (let again = 0; again < 2; again++) assert.equal(await act("withdraw", other), null);
    assert.equal((await row(other)).withdrawn, false);
    late.release();
    assert.deepEqual(await slow, { state: "captured" });
    assert.deepEqual([captures(), await w.standing(instruction)], [["ok:succeeded"], TAKEN]);
    await settled({ "ben USD": 1200 });
  });

  for (const first of ["withdraw", "capture"] as const) {
    it(`F3 both at the same moment, ${first} reaching the lock first: one of them wins, never both`, async () => {
      const order = first === "withdraw" ? ["withdraw", "capture"] : ["capture", "withdraw"];
      const answers = await w.race(order.map((action, n) => () => act(action, n ? other : worker)));
      const taken = (await w.standing(instruction))!.captured;
      if (first === "withdraw") assert.deepEqual([answers, taken], [[{ withdrawn: true }, null], 0]);
      else assert.deepEqual([answers, taken], [[{ state: "captured" }, null], 1200]);
      await settled(taken ? { "ben USD": 1200 } : {});
    });
  }

  it("F4 the capture's reply is lost and the worker with it: no withdrawal is confirmed until a fresh worker has read the outcome", async () => {
    w.loseReply("capturePaymentIntent", "after");
    await assert.rejects(act("capture"), WorkerGone);
    assert.equal(await act("withdraw", other), null, "taken, though nothing here knows it yet");
    const fresh = await w.worker();
    assert.equal((await row(fresh)).state, "captured");
    assert.deepEqual(await act("capture", fresh), { state: "captured" });
    assert.deepEqual(captures(), ["ok:succeeded"]);
    // On record now. Withdrawing the permission afterwards works as it does today and returns no money.
    assert.deepEqual(await act("withdraw", fresh), { withdrawn: true });
    assert.deepEqual(await w.standing(instruction), TAKEN);
    await settled({ "ben USD": 1200 }, fresh);
  });

  it("F5 the worker dies before the capture is sent: the desk's release is the way out, and a late capture finds nothing to take", async () => {
    const late = w.stall("capturePaymentIntent"), slow = act("capture");
    await late.arrived;
    const fresh = await w.worker();
    assert.equal(await act("withdraw", fresh), null);
    booking.cancel("released");
    assert.deepEqual(await act("request_void", fresh), { state: "canceled" });
    assert.deepEqual(await act("withdraw", fresh), { withdrawn: true }, "canceled at the processor: nothing can be taken any more");
    late.release();
    assert.deepEqual(await slow, { state: "canceled" });
    assert.deepEqual(await w.standing(instruction), { state: "canceled", capturable: 0, captured: 0, refunded: 0 });
    await settled({}, fresh);
  });

  it("F6 the withdrawal's reply is lost: it still stands for the next worker", async () => {
    await other.lose("decide", booking.scope("ben"), { action: "withdraw", instruction });
    const fresh = await w.worker();
    assert.equal((await row(fresh)).withdrawn, true);
    assert.equal(await act("capture", fresh), null);
    assert.deepEqual([captures(), await w.standing(instruction)], [[], UNTOUCHED]);
    await settled({}, fresh);
  });

  it("F7 the rollback restores both functions exactly and keeps every row; applying it again finds the claims that were made", async () => {
    const fenced = await w.one<string>(FUNCTIONS), late = w.stall("capturePaymentIntent"), slow = act("capture");
    await late.arrived;
    const rows = () => w.all("SELECT * FROM public.trail_fare_instructions ORDER BY id"), kept = await rows();
    await w.db.query(ROLLBACK);
    const plain = await paidChangeWorld();
    try { assert.equal(await w.one(FUNCTIONS), await plain.one(FUNCTIONS)); } finally { await plain.close(); }
    assert.deepEqual(await rows(), kept);
    await w.db.query(FENCE);
    assert.equal(await w.one(FUNCTIONS), fenced);
    assert.equal(await act("withdraw", other), null, "the claim made before the rollback is still known");
    late.release();
    assert.deepEqual(await slow, { state: "captured" });
  });

  // Trips owns the review (trail_review_action). It confirms the same thing in the same window through another door.
  it("F8 the review does not confirm a payment withdrawal while that payment is being taken", { todo: "trail_review_action belongs to Trips" }, async () => {
    const late = w.stall("capturePaymentIntent"), slow = act("capture");
    await late.arrived;
    const answer = await w.command("trail_review_action($1,NULL,$2,$3,'withdraw_payment',$4)", [w.id.ben, w.trip, booking.request, { ...(await booking.terms("ben")), expected: (await booking.read("ben")).revision }]);
    const decision = (await booking.read("ben")).payment_decision;
    late.release();
    await slow;
    assert.deepEqual({ refused: Boolean(answer.error), decision, captured: (await w.standing(instruction))!.captured }, { refused: true, decision: "approve_payment", captured: 1200 });
  });
});
