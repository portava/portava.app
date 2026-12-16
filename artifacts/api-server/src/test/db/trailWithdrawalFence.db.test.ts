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
/** Undone completely, column and marks included: a database that has never had the fence. */
const ROLLBACK_EMPTY = ROLLBACK.replace("COMMIT;", "ALTER TABLE public.trail_fare_instructions DROP COLUMN capture_claimed_at;\nCOMMIT;");
const FUNCTIONS = `SELECT md5(string_agg(d, '|' ORDER BY d)) FROM (
  SELECT pg_get_functiondef(p.oid)||coalesce(p.proacl::text,'') FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname ~ '^trail_(fare_instruction|claim_f|capture)'
  UNION ALL SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t WHERE t.tgrelid='public.trail_fare_instructions'::regclass AND NOT t.tgisinternal) x(d)`;

describe("a withdrawal against a claimed capture (proposal)", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker, other: Worker, booking: Booking, instruction: string;
  const act = (action: string, by = worker) => by.call("decide", booking.scope("ben"), { action, instruction });
  const row = async (by = worker) => (await by.call("history", w.id.ben, w.trip)).find((r: { id: string }) => r.id === instruction);
  const captures = () => w.operations.filter((o) => o.method === "capturePaymentIntent" && o.key.endsWith(instruction)).map((o) => o.outcome);
  const UNTOUCHED = { state: "requires_capture", capturable: 1200, captured: 0, refunded: 0 };
  const TAKEN = { state: "succeeded", capturable: 0, captured: 1200, refunded: 0 };
  /** Nothing that is delivered or asked again may move the books. */
  const settled = async (net: Record<string, number | undefined>, by = worker) => {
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

  /**
   * Somebody who has just entered `name` for `op` and has not touched a table yet: the moment a lock cannot see.
   * A function that is already running finishes with the body it started with, whatever is installed meanwhile.
   */
  const entered = async (name: string, op: string, start: () => Promise<unknown>) => {
    const body = await w.one<string>("SELECT pg_get_functiondef(('public.'||$1||'(uuid,uuid,uuid,text,jsonb)')::regprocedure)", [name]);
    await w.db.query(body.replace(/\nBEGIN\n/, `\nBEGIN\n IF op='${op}' THEN PERFORM pg_advisory_xact_lock(4349999); END IF;\n`));
    await w.db.query("SELECT pg_advisory_lock(4349999)");
    const running = start().catch((e: Error) => e);
    while (!await w.one<number>("SELECT count(*)::int FROM pg_locks WHERE locktype='advisory' AND NOT granted")) await new Promise((r) => setTimeout(r, 10));
    return async () => { await w.db.query("SELECT pg_advisory_unlock(4349999)"); return running; };
  };
  const rows = () => w.all("SELECT * FROM public.trail_fare_instructions ORDER BY id");
  /** Refused as a whole: the definitions, the marks and every row are what they were. */
  const refused = async (change: string) => {
    const before = [await w.one(FUNCTIONS), await rows()];
    try { await assert.rejects(w.db.query(change), /Unresolved Trail fare claims/); } finally { await w.db.query("ROLLBACK"); }
    assert.deepEqual([await w.one(FUNCTIONS), await rows()], before);
  };
  /** Another day of the same trip, approved by Ben for USD 300 and not yet held. */
  const boat = async () => {
    const day = await w.day("Boat", { currency: "USD", hour: 3, budget: 5000, crew: ["ana", "ben"] });
    const b = await day.offer({ shares: { ben: 300 } });
    await b.share({ ben: 300 }); await b.agree(); b.confirm("boat");
    const scope = b.scope("ben"), offer = (await worker.call("review", scope)).offers.find((o: { line: number }) => o.line === b.locator.line);
    return [scope, (await worker.call("decide", scope, { action: "authorize", line: offer.line, token: offer.token })).instruction as string] as const;
  };
  const released = async (by = worker) => { booking.cancel("released"); assert.deepEqual(await act("request_void", by), { state: "canceled" }); };

  it("F7 the rollback restores every definition exactly and keeps every row; the next installation starts from them", async () => {
    const fenced = await w.one<string>(FUNCTIONS);
    assert.deepEqual(await act("capture"), { state: "captured" });
    const kept = await rows();
    assert.ok(kept.find((r) => r.id === instruction)!.capture_claimed_at, "the claim is on record");
    await w.db.query(ROLLBACK);
    const plain = await paidChangeWorld();
    try { assert.equal(await w.one(FUNCTIONS), await plain.one(FUNCTIONS)); } finally { await plain.close(); }
    assert.deepEqual(await rows(), kept);
    await w.db.query(FENCE);
    assert.deepEqual([await w.one(FUNCTIONS), await rows()], [fenced, kept]);
    await settled({ "ben USD": 1200 });
  });

  /** A capture that is claimed and unresolved, and then comes to one of its possible ends. `change` is refused until it has. */
  const ENDINGS = ["captured", "its worker and reply lost", "released by the desk"] as const;
  const refusedUntil = async (ending: typeof ENDINGS[number], change: string) => {
    if (ending === "its worker and reply lost") {
      w.loseReply("capturePaymentIntent", "after");
      await assert.rejects(act("capture"), WorkerGone);
      await refused(change); // taken at the processor, and nothing here knows it
      assert.equal((await row(other)).state, "captured");
      return;
    }
    const late = w.stall("capturePaymentIntent"), slow = act("capture");
    await late.arrived;
    await refused(change);
    if (ending === "released by the desk") await released(other);
    late.release();
    assert.deepEqual(await slow, { state: ending === "captured" ? "captured" : "canceled" });
  };

  for (const ending of ENDINGS) {
    const net = ending === "released by the desk" ? {} : { "ben USD": 1200 };
    it(`F9 a capture claimed before the installation is never overlooked (${ending})`, async () => {
      await w.db.query(ROLLBACK_EMPTY); // the version before: nothing here has ever marked a claim
      await refusedUntil(ending, FENCE);
      const unmarked = async () => (await rows()).map(({ capture_claimed_at: _, ...r }) => r), kept = await unmarked();
      await w.db.query(FENCE);
      assert.deepEqual(await unmarked(), kept);
      await settled(net, other);
    });

    it(`F12 the rollback is refused while a claimed capture is unresolved (${ending})`, async () => {
      await refusedUntil(ending, ROLLBACK);
      const kept = await rows();
      await w.db.query(ROLLBACK);
      assert.deepEqual(await rows(), kept);
      await settled(net, other);
    });
  }

  it("F10 a withdrawal that had entered the old version when the new one was installed is not confirmed over a later claim", async () => {
    await w.db.query(ROLLBACK_EMPTY);
    await released();
    const [scope, approved] = await boat();
    const resume = await entered("trail_fare_instruction", "withdraw", () => other.call("decide", scope, { action: "withdraw", instruction: approved }));
    await w.db.query(FENCE);
    assert.deepEqual(await worker.call("decide", scope, { action: "place_hold", instruction: approved }), { state: "held" });
    const late = w.stall("capturePaymentIntent"), slow = worker.call("decide", scope, { action: "capture", instruction: approved });
    await late.arrived;
    assert.equal(await resume(), null);
    late.release();
    assert.deepEqual(await slow, { state: "captured" });
    assert.equal((await rows()).find((r) => r.id === approved)!.withdrawn_at, null);
  });

  it("F11 a withdrawal that had entered the new version when it was rolled back does nothing and can be asked again", async () => {
    const before = await rows(), resume = await entered("trail_fare_instruction_internal", "withdraw", () => act("withdraw"));
    await w.db.query(ROLLBACK);
    const result = await resume();
    assert.ok(result === null || result instanceof Error, JSON.stringify(result));
    assert.deepEqual(await rows(), before);
    assert.deepEqual(await act("withdraw", other), { withdrawn: true });
    await settled({}, other);
  });

  for (const change of ["installation", "rollback"] as const) {
    it(`F11 the ${change} does not go around a capture that is claiming at that moment`, async () => {
      if (change === "installation") await w.db.query(ROLLBACK_EMPTY);
      const resume = await entered("trail_fare_instruction_internal", "claim", () => act("capture"));
      const sql = change === "installation" ? FENCE : ROLLBACK;
      try { await assert.rejects(w.db.query(sql), /could not obtain lock/); } finally { await w.db.query("ROLLBACK"); }
      assert.deepEqual(await resume(), { state: "captured" });
      await settled({ "ben USD": 1200 });
    });
  }

  it("F13 a hold nobody has tried to take does not stop a rollback, and one that never reached the processor stops neither change", async () => {
    await w.db.query(ROLLBACK);
    assert.deepEqual(await act("withdraw"), { withdrawn: true });
    await released();
    const gone = await w.worker(), [scope, approved] = await boat();
    const opened = w.stall("createPaymentIntent"), slow = gone.call("decide", scope, { action: "place_hold", instruction: approved });
    await opened.arrived;
    const stopped = assert.rejects(slow);
    await gone.stop(); await stopped;
    assert.equal(await w.one("SELECT count(*)::int FROM public.trail_fare_instructions g WHERE claimed_at IS NOT NULL AND NOT EXISTS(SELECT FROM public.trail_fare_intent_links l WHERE l.instruction=g.id)"), 1);
    await w.db.query(FENCE);
    await w.db.query(ROLLBACK);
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
