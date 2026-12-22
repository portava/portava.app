/**
 * A withdrawal and a capture of the same payment, in every order
 * (paidChangeWorld.ts).
 *
 * The rule: a withdrawal is confirmed only when that payment can no longer be
 * taken. Migration 4385 makes it so for every way of withdrawing
 * (withdrawalSchedules.ts, DOORS). Before it, each of them was also confirmed
 * while a claimed capture was on its way; the same cases run against that
 * version too, and must still go wrong there.
 *
 * The card processor is kept on disk, outside every worker, and captures are
 * counted from its file. Amounts are in minor units: USD 12.00 is 1200.
 */
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";

import { persistentPaymentProcessor, type PersistentPaymentProcessor } from "../helpers/persistentPaymentProcessor.ts";
import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, removeDeletionDependency, WorkerGone, type World } from "./paidChangeWorld.ts";
import { approvedPayment, BEING_TAKEN, DOORS, heldPayment, payment, scheduleRunner, type Step, schedules, UNNAMED, type Payment, type Schedule } from "./withdrawalSchedules.ts";

type Booking = Awaited<ReturnType<Awaited<ReturnType<World["day"]>>["offer"]>>;
type Worker = Awaited<ReturnType<World["worker"]>>;
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const FENCE = read("../../migrations/4385_trail_capture_withdrawal_fence.sql");
const ROLLBACK = read("../../../../../db/rollback/2026-12-18-4385-trail-capture-withdrawal-fence-rollback.sql");
/** The installation check an operator runs, without psql's own commands. */
const PREFLIGHT = read("../../../../../docs/qualification/rc-capture-withdrawal/preflight.sql").split("\n").filter((line) => !line.startsWith("\\")).join("\n");
const UNMARK = "ALTER TABLE public.trail_fare_instructions DROP COLUMN capture_claimed_at";
/** Undone completely, column and marks included: a database that has never had the fence. */
const ROLLBACK_EMPTY = ROLLBACK.replace("COMMIT;", `${UNMARK};\nCOMMIT;`);
/** 4395 extends two definitions of 4385's, so it comes off first (trailPaymentCancellation.db.test.ts). What is left is what 4385 installed. */
const LATER_ROLLBACK = read("../../../../../db/rollback/2026-12-18-4395-trail-payment-cancellation-rollback.sql");
/** The answer to a withdrawal of a payment that was taken: only a refund returns the money, so there is nothing to confirm (4395). */
const refusedAsCharged = (r: { confirmed: boolean; status: number; body: any }) => assert.deepEqual([r.confirmed, r.status, r.body?.reason], [false, 409, "already_charged"], JSON.stringify(r));
async function only4385(w: World) {
  await removeDeletionDependency(w, PREFLIGHT, LATER_ROLLBACK);
  return w.db.query(LATER_ROLLBACK);
}
const FUNCTIONS = `SELECT md5(string_agg(d, '|' ORDER BY d)) FROM (
  SELECT pg_get_functiondef(p.oid)||pg_get_userbyid(p.proowner)||coalesce(p.proacl::text,'') FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname ~ '^trail_(fare_(instruction|capture)|claim_f|review_action)'
  UNION ALL SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t WHERE t.tgrelid='public.trail_fare_instructions'::regclass AND NOT t.tgisinternal) x(d)`;

const files = mkdtempSync(join(tmpdir(), "trail-processor-"));
after(() => rmSync(files, { recursive: true, force: true }));
let opened = 0;
/** Until a session of this world is waiting for a lock somebody else holds. */
const waiting = async (w: World) => {
  for (let n = 0; !await w.one<number>("SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'"); n++) {
    assert.ok(n < 1000, "somebody has to wait here");
    await new Promise((r) => setTimeout(r, 10));
  }
};
/** Until that capture, and nobody else, is waiting for the trip's lock with its claim. */
const claimWaiting = async (w: World, trip: string) => {
  for (let n = 0; !await w.one<number>(`SELECT count(*)::int FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE l.locktype='advisory' AND NOT l.granted
    AND a.datname=current_database() AND a.query LIKE '%trail_claim_fare_capture%' AND ((l.classid::bigint<<32)|l.objid::bigint)=hashtextextended($1::text,4104)`, [trip]); n++) {
    assert.ok(n < 1000, "the claim has to wait for the withdrawal");
    await new Promise((r) => setTimeout(r, 10));
  }
};
/** What Payments answers to a withdrawal it cannot confirm. */
const STARTED = { error: "capture_started" };
/** And to one it can, of a payment that was held: the permission, the payment and the hold, each by itself (4395). */
const ENDED = { withdrawn: true, state: "canceled", hold: "released" };
const RELEASED = { state: "canceled", capturable: 0, captured: 0, refunded: 0 };
const openProcessor = () => persistentPaymentProcessor(join(files, `${++opened}.jsonl`));
/** A world whose database has never heard of 4385. */
const olderWorld = async (processor: PersistentPaymentProcessor) => {
  const w = await paidChangeWorld({ processor: processor.provider });
  // Whoever asked has no world to close if this fails, and an open one would keep the run from ending.
  await only4385(w).then(() => w.db.query(ROLLBACK_EMPTY)).catch(async (e) => { await w.close(); throw e; });
  return w;
};

describe("a withdrawal against a claimed capture", { skip: !HAVE_DB }, () => {
  // Ben has approved USD 1200, held and not yet captured, for a booking that replaced Ana's.
  let w: World, processor: PersistentPaymentProcessor, worker: Worker, other: Worker, booking: Booking, instruction: string;
  const act = (action: string, by = worker) => by.call("decide", booking.scope("ben"), { action, instruction });
  const row = async (by = worker) => (await by.call("history", w.id.ben, w.trip)).find((r: { id: string }) => r.id === instruction);
  const captures = () => processor.attempts(instruction).map((a) => a.outcome);
  const TAKEN = { state: "succeeded", capturable: 0, captured: 1200, refunded: 0 };
  /** Nothing that is delivered or asked again may move the books. */
  const settled = async (net: Record<string, number | undefined>, by = worker) => {
    await w.deliver(by, { duplicates: 1 });
    assert.deepEqual(await w.balances(), { "ana USD": 1000, ...net });
    const books = await w.books();
    for (const action of ["capture", "withdraw"]) await act(action, by);
    await w.deliver(by, { duplicates: 1 });
    assert.deepEqual({ ...(await w.books()), instructions: null }, { ...books, instructions: null });
    assert.ok(await processor.restart() > 0, "the processor's file repeats everything this case did");
  };

  beforeEach(async () => {
    processor = openProcessor(); w = await paidChangeWorld({ processor: processor.provider });
    [worker, other] = [await w.worker(), await w.worker()];
    const museum = await w.day("Museum", { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"] });
    const original = await museum.offer({ shares: { ana: 1000 } });
    await original.share(); await original.agree(); original.confirm("original");
    await w.buy(worker, original, "ana");
    booking = await museum.offer({ shares: { ben: 1200 }, occurrence: "museum-second" }); // another occurrence: the same activity is not charged twice on a trip
    await booking.share({ ben: 1200 }); await booking.agree(); booking.confirm("replacement");
    instruction = await w.hold(worker, booking, "ben");
  });
  afterEach(async () => { await w?.close(); processor?.close(); });

  it("F1 withdrawn first: the capture is refused, whether the worker read the hold before or after", async () => {
    const late = w.stall("getPaymentIntent"), slow = act("capture");
    await late.arrived;
    assert.deepEqual(await act("withdraw", other), ENDED);
    late.release();
    assert.equal(await slow, null);
    assert.equal(await act("capture", other), null);
    assert.deepEqual([captures(), await w.standing(instruction)], [[], RELEASED]);
    await settled({});
  });

  it("F2 captured first: a withdrawal while the capture is on its way is not confirmed, and the capture lands once", async () => {
    const late = w.stall("capturePaymentIntent"), slow = act("capture");
    await late.arrived;
    for (let again = 0; again < 2; again++) assert.deepEqual(await act("withdraw", other), STARTED);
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
      if (first === "withdraw") assert.deepEqual([answers, taken], [[ENDED, null], 0]);
      else {
        // Refused either way: before the charge is on record as started, and as charged when the withdrawal's turn came only after that.
        assert.deepEqual([answers[0], taken], [{ state: "captured" }, 1200]);
        assert.ok([STARTED.error, "already_charged"].includes((answers[1] as any)?.error), JSON.stringify(answers[1]));
      }
      await settled(taken ? { "ben USD": 1200 } : {});
    });
  }

  it("F4 the capture's reply is lost and the worker with it: no withdrawal is confirmed until a fresh worker has read the outcome", async () => {
    w.loseReply("capturePaymentIntent", "after");
    await assert.rejects(act("capture"), WorkerGone);
    assert.deepEqual(await act("withdraw", other), STARTED, "taken, though nothing here knows it yet");
    const fresh = await w.worker(), first = await row(fresh);
    assert.deepEqual([first.state, first.capture_pending, first.withdrawn], ["captured", false, false], "the read that learns the outcome already says so");
    assert.deepEqual(await act("capture", fresh), { state: "captured" });
    assert.deepEqual(captures(), ["ok:succeeded"]);
    // On record now. There is nothing left to withdraw, and the answer says so instead of confirming it.
    assert.deepEqual(await act("withdraw", fresh), { error: "already_charged" });
    assert.deepEqual(await w.standing(instruction), TAKEN);
    await settled({ "ben USD": 1200 }, fresh);
  });

  it("F5 the worker dies before the capture is sent: the desk's release is the way out, and a late capture finds nothing to take", async () => {
    const late = w.stall("capturePaymentIntent"), slow = act("capture");
    await late.arrived;
    const fresh = await w.worker();
    assert.deepEqual(await act("withdraw", fresh), STARTED);
    booking.cancel("released");
    assert.deepEqual(await act("request_void", fresh), { state: "canceled" });
    assert.deepEqual(await act("withdraw", fresh), ENDED, "canceled at the processor: nothing can be taken any more");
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
    assert.deepEqual([captures(), await w.standing(instruction)], [[], RELEASED]);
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
    await waiting(w);
    // The call in progress keeps the body it entered with. Put the installed one back before anything checks it.
    await w.db.query(body);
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
    await only4385(w);
    const fenced = await w.one<string>(FUNCTIONS);
    assert.deepEqual(await act("capture"), { state: "captured" });
    const kept = await rows();
    assert.ok(kept.find((r) => r.id === instruction)!.capture_claimed_at, "the claim is on record");
    await w.db.query(ROLLBACK);
    assert.notEqual(await w.one(FUNCTIONS), fenced);
    assert.deepEqual(await rows(), kept);
    // The installation checks the exact text of both definitions it extends, so it would refuse anything but the originals.
    // rc-capture-withdrawal.yml also compares the whole schema with one that never had 4385.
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
      await only4385(w); await w.db.query(ROLLBACK_EMPTY); // the version before: nothing here has ever marked a claim
      await refusedUntil(ending, FENCE);
      const unmarked = async () => (await rows()).map(({ capture_claimed_at: _, ...r }) => r), kept = await unmarked();
      await w.db.query(FENCE);
      assert.deepEqual(await unmarked(), kept);
      await settled(net, other);
    });

    it(`F12 the rollback is refused while a claimed capture is unresolved (${ending})`, async () => {
      await only4385(w);
      await refusedUntil(ending, ROLLBACK);
      const kept = await rows();
      await w.db.query(ROLLBACK);
      assert.deepEqual(await rows(), kept);
      await settled(net, other);
    });
  }

  it("F10 a withdrawal that had entered the old version when the new one was installed is not confirmed over a later claim", async () => {
    await only4385(w); await w.db.query(ROLLBACK_EMPTY);
    await released();
    const [scope, approved] = await boat();
    const resume = await entered("trail_fare_instruction", "withdraw", () => other.call("decide", scope, { action: "withdraw", instruction: approved }));
    await w.db.query(FENCE);
    assert.deepEqual(await worker.call("decide", scope, { action: "place_hold", instruction: approved }), { state: "held" });
    const late = w.stall("capturePaymentIntent"), slow = worker.call("decide", scope, { action: "capture", instruction: approved });
    await late.arrived;
    assert.deepEqual(await resume(), STARTED);
    late.release();
    assert.deepEqual(await slow, { state: "captured" });
    assert.equal((await rows()).find((r) => r.id === approved)!.withdrawn_at, null);
  });

  it("F11 a withdrawal that had entered the new version when it was rolled back does nothing and can be asked again", async () => {
    await only4385(w);
    const before = await rows(), resume = await entered("trail_fare_instruction_internal", "withdraw", () => act("withdraw"));
    await w.db.query(ROLLBACK);
    const result = await resume();
    assert.ok(result === null || result instanceof Error, JSON.stringify(result));
    assert.deepEqual(await rows(), before);
    assert.deepEqual(await act("withdraw", other), ENDED);
    await settled({}, other);
  });

  for (const change of ["installation", "rollback"] as const) {
    it(`F11 the ${change} does not go around a capture that is claiming at that moment`, async () => {
      await only4385(w);
      if (change === "installation") await w.db.query(ROLLBACK_EMPTY);
      const resume = await entered("trail_fare_instruction_internal", "claim", () => act("capture"));
      const sql = change === "installation" ? FENCE : ROLLBACK;
      try { await assert.rejects(w.db.query(sql), /could not obtain lock/); } finally { await w.db.query("ROLLBACK"); }
      assert.deepEqual(await resume(), { state: "captured" });
      await settled({ "ben USD": 1200 });
    });
  }

  it("F13 a hold nobody has tried to take does not stop a rollback, and one that never reached the processor stops neither change", async () => {
    await only4385(w); await w.db.query(ROLLBACK);
    assert.deepEqual(await act("withdraw"), ENDED);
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
});

describe("every way to take a payment back, against a capture of it", { skip: !HAVE_DB }, () => {
  let w: World, processor: PersistentPaymentProcessor, worker: Worker, other: Worker, made = 0;
  before(async () => { processor = openProcessor(); w = await paidChangeWorld({ processor: processor.provider }); [worker, other] = [await w.worker(), await w.worker()]; });
  after(async () => { await w?.close(); processor?.close(); });
  const held = (by = worker) => heldPayment(w, by, `Day ${++made}`);
  const captures = (p: Payment) => processor.attempts(p.instruction);
  const taken = (p: Payment) => captures(p).filter((a) => a.effect).length;
  /** A capture claimed by a worker and not yet at the processor. */
  const claimed = async (p: Payment, by = worker) => {
    const late = w.stall("capturePaymentIntent"), slow = p.act("capture", by);
    const early = slow.then((r) => { late.cancel(); throw new Error(`the capture ended before it reached the processor: ${JSON.stringify(r)}`); });
    early.catch(() => {});
    await Promise.race([late.arrived, early]);
    return { slow, release: late.release };
  };
  /** Refused at every door, and shown as what it is. */
  const refusedEverywhere = async (p: Payment, by: Worker) => {
    for (const door of DOORS.filter((d) => d !== "withdraw")) {
      const r = await p.ask(door, by);
      assert.deepEqual([r.confirmed, r.status], [false, 409], `${door}: ${JSON.stringify(r.body)}`);
      assert.match(r.body.message, BEING_TAKEN, door);
      assert.equal(r.body.reason, "capture_started", door);
    }
    const row = await p.row(by);
    assert.deepEqual([row.withdrawn, row.capture_pending], [false, true]);
  };

  for (const door of DOORS) {
    it(`F8 ${door}: not confirmed while that payment is being taken, and the review still says what Ben approved`, async () => {
      const p = await held(), capture = await claimed(p), before = await p.booking.read("ben");
      const first = await p.ask(door, other), after = await p.booking.read("ben");
      assert.equal(first.confirmed, false, JSON.stringify(first));
      if (door === "withdraw") {
        // His facts and his approval go at once, as they always could. Only the payment is not confirmed.
        assert.deepEqual([first.status, first.body], [200, { withdrawn: false, constraints_withdrawn: true, payment: "capture_started", revision: before.revision + 1 }]);
        assert.deepEqual([after.facts_shared, after.payment_approved], [false, false]);
      } else {
        assert.equal(first.status, 409);
        assert.match(first.body.message, BEING_TAKEN);
        assert.deepEqual(after, before);
        assert.equal((await p.ask(door, other)).status, 409);
      }
      const row = await p.row(other);
      assert.deepEqual([row.state, row.withdrawn, row.capture_pending], ["held", false, true]);
      capture.release();
      assert.deepEqual(await capture.slow, { state: "captured" });
      assert.deepEqual([captures(p).map((a) => a.outcome), (await w.standing(p.instruction))!.captured], [["ok:succeeded"], 1200]);
      // The outcome is on record. The review's own three doors answer as they always did, and return no money.
      const done = await p.row(other);
      assert.deepEqual([done.state, done.capture_pending], ["captured", false]);
      const last = await p.ask(door, other);
      if (door === "fare withdraw") refusedAsCharged(last); else assert.equal(last.confirmed, true, JSON.stringify(last));
      assert.deepEqual([taken(p), (await w.standing(p.instruction))!.refunded], [1, 0]);
    });

    it(`F14 ${door} first: it is confirmed, and the capture that comes after it takes nothing`, async () => {
      const p = await held(), late = w.stall("getPaymentIntent"), slow = p.act("capture", worker);
      await late.arrived;
      const answer = await p.ask(door, other);
      assert.equal(answer.confirmed, true, JSON.stringify(answer));
      late.release();
      assert.equal(await slow, null);
      assert.equal(await p.act("capture", other), null);
      assert.deepEqual([captures(p), await p.marked(), answer.body.hold, await w.standing(p.instruction)], [[], false, "released", RELEASED]);
    });

    for (const first of ["the withdrawal", "the capture"] as const) {
      it(`F15 ${door} and a capture at the same moment, ${first} reaching the lock first: one of them wins, never both`, async () => {
        const p = await held();
        if (first === "the withdrawal") {
          const [told, captured] = await w.race<any>([() => p.ask(door, other), () => p.act("capture", worker)], p.trip);
          assert.deepEqual([told.confirmed, captured, captures(p).length], [true, null, 0], JSON.stringify(told));
          return;
        }
        // The claim wins the lock and the capture is then held, so the withdrawal behind it is answered while nothing is on record.
        const late = w.stall("capturePaymentIntent");
        const [captured, told] = await w.race<any>([() => p.act("capture", worker),
          () => p.ask(door, other).then(async (r) => ({ ...r, asked: captures(p).length, ...(await p.recorded()) })).finally(() => late.release())], p.trip);
        assert.deepEqual([told.confirmed, told.asked, told.captured, told.canceled], [false, 0, false, false], JSON.stringify(told));
        assert.deepEqual([captured, taken(p)], [{ state: "captured" }, 1]);
      });
    }
  }

  it("F16 a claim that waits behind a withdrawal is decided by that withdrawal's commit or rollback", async () => {
    for (const end of ["COMMIT", "ROLLBACK"] as const) for (const by of ["the review", "the fare"] as const) {
      const label = `${by}, ${end}`, p = await held(), mine = await w.session(), review = await p.booking.read("ben");
      try {
        await mine.query("BEGIN; SET LOCAL ROLE service_role; SET LOCAL TIME ZONE 'UTC'"); // as PostgREST opens it
        // The trip's lock is the first thing a withdrawal takes. Taken here alone, it lets the capture read everything and stop at its claim.
        await mine.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,4104))", [p.trip]);
        const slow = p.act("capture", worker);
        slow.catch(() => {});
        await claimWaiting(w, p.trip);
        const r = by === "the fare"
          ? await mine.query("SELECT public.trail_fare_instruction($1,$2,$3,'withdraw',$4) AS v", [w.id.ben, p.trip, p.booking.request, { instruction: p.instruction }])
          : await mine.query("SELECT public.trail_review_action($1,NULL,$2,$3,'withdraw_payment',$4) AS v", [w.id.ben, p.trip, p.booking.request,
            { version: p.booking.version, quote: p.booking.quote, generation: review.generation, expected: review.revision }]);
        assert.ok(!r.rows[0].v.error, `${label}: ${JSON.stringify(r.rows[0].v)}`);
        assert.equal(captures(p).length, 0, "the claim is waiting, so the processor has not been asked for the capture");
        await mine.query(end);
        assert.deepEqual(await slow, end === "COMMIT" ? null : { state: "captured" }, label);
        assert.equal(captures(p).length, end === "COMMIT" ? 0 : 1, label);
      } finally { await mine.end(); }
    }
  });

  for (const end of ["captured on the next try", "released by the carrier"] as const) {
    it(`F17 the worker dies before the processor hears of the capture: unresolved and visible after both restart, then ${end}`, async () => {
      const gone = await w.worker(), p = await held(), capture = await claimed(p, gone);
      capture.release("never sent");
      await assert.rejects(capture.slow, WorkerGone);
      assert.ok(await processor.restart() > 0);
      const fresh = await w.worker();
      assert.deepEqual([captures(p).length, await p.pending()], [0, true]);
      await refusedEverywhere(p, fresh);
      if (end === "released by the carrier") {
        assert.deepEqual(await p.release(fresh), { state: "canceled" });
        assert.deepEqual([taken(p), (await w.standing(p.instruction))!.state], [0, "canceled"]);
      } else {
        for (let again = 0; again < 2; again++) assert.deepEqual(await p.act("capture", fresh), { state: "captured" });
        assert.equal(taken(p), 1);
      }
      assert.equal(await p.pending(), false);
      await w.deliver(fresh, { duplicates: 1 });
      assert.equal((await p.journal()).length, taken(p));
      const last = await p.ask("fare withdraw", fresh);
      if (taken(p)) refusedAsCharged(last); else assert.equal(last.confirmed, true, JSON.stringify(last));
      await fresh.stop();
    });
  }

  it("F18 the capture took effect and its reply, its worker and the processor's process are gone: the webhook alone settles it, once", async () => {
    const gone = await w.worker(), p = await held(), capture = await claimed(p, gone);
    capture.release("reply lost");
    await assert.rejects(capture.slow, WorkerGone);
    await processor.restart();
    const fresh = await w.worker();
    assert.deepEqual([taken(p), await p.recorded(), await p.pending()], [1, { captured: false, canceled: false }, true], "taken, and nothing here knows it");
    for (const door of DOORS.filter((d) => d !== "withdraw")) assert.equal((await p.ask(door, fresh)).confirmed, false, door);
    assert.equal((await p.recorded()).captured, false, "no refusal has asked the processor, so what follows is the webhook's doing");
    const waiting = processor.provider.control.webhooks.pending().map((e) => e.index);
    const answers = await w.deliver(fresh, { order: [...waiting].reverse(), duplicates: 2 });
    assert.ok(answers.length >= 3 && answers.every((a) => a["httpStatus"] === 200), JSON.stringify(answers));
    assert.deepEqual([await p.recorded(), await p.pending()], [{ captured: true, canceled: false }, false]);
    await processor.restart();
    for (const by of [fresh, worker]) assert.deepEqual(await p.act("capture", by), { state: "captured" });
    assert.deepEqual([taken(p), (await p.journal()).length, (await w.standing(p.instruction))!.captured], [1, 1, 1200]);
    await fresh.stop();
  });

  it("F19 a release that was asked for and not carried out does not make a withdrawal true", async () => {
    const gone = await w.worker(), p = await held(), capture = await claimed(p);
    p.booking.cancel("asked");
    w.loseReply("cancelPaymentIntent", "before");
    await assert.rejects(p.act("request_void", gone), WorkerGone);
    const row = await p.row(other);
    assert.deepEqual([row.state, row.withdrawn, row.capture_pending], ["held", false, true]);
    assert.equal((await p.ask("fare withdraw", other)).confirmed, false);
    if (process.env["PAID_CHANGE_OLDER_WORKER"]) {
      // Why no API process from before 4385 may serve after the installation (DRAIN.md): its history says what is not so.
      const older = await w.worker(process.env["PAID_CHANGE_OLDER_WORKER"]), misread = await p.row(older);
      assert.deepEqual([misread.state, misread.withdrawn, misread.capture_pending], ["held", true, undefined]);
      assert.equal((await p.ask("fare withdraw", older)).confirmed, false, "its withdrawal is still held to the rule");
      await older.stop();
    }
    capture.release();
    assert.deepEqual(await capture.slow, { state: "captured" });
    assert.equal(taken(p), 1);
  });

  it("F30 a release whose reply was lost: the read that learns of it already shows the payment as withdrawn", async () => {
    const gone = await w.worker(), p = await held(), capture = await claimed(p);
    p.booking.cancel("asked");
    w.loseReply("cancelPaymentIntent", "after");
    await assert.rejects(p.act("request_void", gone), WorkerGone);
    const row = await p.row(other);
    assert.deepEqual([row.state, row.withdrawn, row.capture_pending], ["canceled", true, false]);
    capture.release();
    assert.deepEqual([await capture.slow, taken(p)], [{ state: "canceled" }, 0]);
  });

  it("F20 a capture claimed under an earlier quote still stands in the way of the next one's withdrawal", async () => {
    const p = await held(), capture = await claimed(p);
    const requoted = await p.booking.requote();
    await requoted.share({ ben: 1200 }); await requoted.agree();
    const next = payment(w, requoted, p.instruction, p.trip);
    for (const door of ["withdraw_payment", "decline_payment", "fare withdraw"] as const) assert.equal((await next.ask(door, other)).confirmed, false, door);
    capture.release();
    await capture.slow;
    assert.equal(taken(p), 1);
  });

  // One payment is the scope. A review that replaces another asks for a payment of its own, and its answers are about that one.
  for (const how of ["in the same session", "in a new session"] as const) {
    it(`F24 a review replaced ${how} while the old one's payment is being taken: the old payment stays pending and is never called withdrawn`, async () => {
      const p = await held(), capture = await claimed(p);
      const next = await p.day.offer({ shares: { ben: 1500 }, ...(how === "in a new session" ? { budget: 6000 } : {}) });
      assert.notEqual(next.request, p.booking.request);
      await next.share({ ben: 5000 }); await next.agree();
      const told = async (door: "decline_payment" | "withdraw") => {
        const mine = await next.read("ben");
        return (await other.call("http", w.id.ben, "POST", `/trips/${p.trip}/plan/whole-trails/${next.request}/responses`, { action: door, version: next.version, expected: mine.revision,
          ...(door === "withdraw" ? {} : { quote: next.quote, generation: mine.generation }) }));
      };
      const answers = [await told("decline_payment"), await told("withdraw")];
      assert.deepEqual(answers.map((a) => [a.status, a.body.withdrawn ?? null, a.body.payment ?? null]), [[200, null, null], [200, true, null]], "about the new payment, which nobody has claimed");
      const fare = await p.ask("fare withdraw", other).catch((e: Error) => e);
      assert.ok(!(fare instanceof Error) && !fare.confirmed && BEING_TAKEN.test(fare.body.message), JSON.stringify(fare));
      const row = await p.row(other);
      assert.deepEqual([row.state, row.withdrawn, row.capture_pending], ["held", false, true]);
      assert.equal(await p.act("capture", other), null, "only the capture that was claimed before the replacement can still land");
      capture.release();
      assert.deepEqual(await capture.slow, { state: "captured" });
      const done = await p.row(other);
      assert.deepEqual([taken(p), done.state, done.capture_pending], [1, "captured", false]);
    });
  }

  it("F25 another payment of the same trip is not held back by this one's capture", async () => {
    for (const door of DOORS) {
      const p = await heldPayment(w, worker, `Day ${++made}`, { limit: 5000 });
      const beside = await heldPayment(w, worker, `Day ${++made}`, { trip: p.trip, hour: 12, limit: 5000 });
      const capture = await claimed(p), told = await beside.ask(door, other);
      assert.equal(told.confirmed, true, `${door}: ${JSON.stringify(told)}`);
      assert.deepEqual([await beside.pending(), await p.pending()], [false, true]);
      capture.release();
      assert.deepEqual([await capture.slow, await beside.act("capture", other), taken(p), taken(beside)], [{ state: "captured" }, null, 1, 0], door);
    }
  });

  /** One person's other answers to the review, by the real route. Sharing sends the same limits again. */
  const respond = async (p: Payment, who: "ana" | "ben", action: "share" | "withdraw_attendance" | "decline_attendance" | "withdraw") => {
    const mine = await p.booking.read(who), { private_walks: _, ...facts } = mine.my_facts;
    return other.call("http", w.id[who], "POST", `/trips/${p.trip}/plan/whole-trails/${p.booking.request}/responses`, { action, version: p.booking.version, expected: mine.revision,
      ...(action === "share" ? { facts } : action === "withdraw" ? {} : { quote: p.booking.quote, generation: mine.generation }) });
  };

  it("F26 sharing limits again and leaving are not payment withdrawals, and somebody else's withdrawal is not held back", async () => {
    for (const who of ["ben", "ana"] as const) for (const action of ["share", "withdraw_attendance", "decline_attendance"] as const) {
      const label = `${who} ${action}`, p = await held(), capture = await claimed(p);
      const during = await respond(p, who, action);
      // Saved at once. Only the payer is told, and only when leaving, that a payment is still on its way (4395).
      assert.deepEqual([during.status, Object.keys(during.body), during.body.payment ?? null], [200, who === "ben" && action !== "share" ? ["revision", "payment"] : ["revision"], who === "ben" && action !== "share" ? "pending" : null], label);
      const row = await p.row(other);
      assert.deepEqual([row.state, row.withdrawn, row.capture_pending], ["held", false, true], label);
      capture.release();
      assert.deepEqual([await capture.slow, taken(p)], [{ state: "captured" }, 1], label);
      const q = await held();
      const before = await respond(q, who, action);
      assert.deepEqual([before.status, Object.keys(before.body)], [200, ["revision"]], `${label}: nothing has been started`);
      assert.deepEqual([await q.act("capture", worker), captures(q).length, (await q.row(other)).withdrawn], [null, 0, false], `${label}, before the claim`);
    }
    const p = await held(), capture = await claimed(p), hers = await respond(p, "ana", "withdraw");
    assert.deepEqual([hers.status, hers.body.withdrawn, hers.body.payment], [200, true, undefined], "Ben's capture says nothing about Ana");
    assert.equal((await p.row(other)).capture_pending, true);
    capture.release();
    assert.deepEqual(await capture.slow, { state: "captured" });
  });

  // Capturing again needs everything the payer approved to stand unchanged. Once it does not, nobody can send that capture again.
  for (const [moved, end] of [["the payer takes the whole review back", "released by the carrier"], ["somebody shares limits again and everybody approves again", "ended by the processor"],
    ["the fares are quoted again and everybody approves again", "ended by the processor"]] as const) {
    it(`F27 the worker dies before the processor hears of the capture and ${moved}: refused and visible until it is ${end}`, async () => {
      const gone = await w.worker(), p = await held(), capture = await claimed(p, gone);
      capture.release("never sent");
      await assert.rejects(capture.slow, WorkerGone);
      if (moved.startsWith("the payer")) {
        assert.deepEqual((await respond(p, "ben", "withdraw")).body.payment, "capture_started");
      } else if (moved.startsWith("somebody")) {
        assert.equal((await respond(p, "ana", "share")).status, 200);
        await p.booking.agree();
      } else { const next = await p.booking.requote(); await next.share({ ben: 1200 }); await next.agree(); }
      assert.deepEqual([await p.act("capture", other), await p.act("request_void", other), captures(p).length], [null, null, 0], "neither of these is open to the payer alone");
      const row = await p.row(other), told = await p.ask("fare withdraw", other);
      assert.deepEqual([row.state, row.withdrawn, row.capture_pending, told.status], ["held", false, true, 409]);
      assert.deepEqual([row.can_capture, row.capture_blocked], [false, "terms_changed"], "and he is not offered what would be refused");
      assert.match(told.body.message, BEING_TAKEN);
      if (end === "released by the carrier") assert.deepEqual(await p.release(other), { state: "canceled" });
      else {
        const [link] = await w.all<{ intent: string }>("SELECT intent FROM public.trail_fare_intent_links WHERE instruction=$1", [p.instruction]);
        const ended = await processor.provider.cancelPaymentIntent({ intent: { intentRef: link!.intent, recipientRef: null, chargeModel: "platform" }, idempotencyKey: `ended-by-the-processor:${p.instruction}`, reason: "service_unavailable" });
        assert.equal(ended.status, "ok", JSON.stringify(ended));
        assert.equal((await p.ask("fare withdraw", other)).status, 409, "nothing here knows it yet");
        await w.deliver(other, {});
      }
      assert.deepEqual([await p.pending(), (await p.ask("fare withdraw", other)).confirmed, taken(p)], [false, true, 0]);
    });
  }

  /** What Ben is offered for one payment, and why not. */
  const offer = async (p: Payment) => { const r = await p.row(other); return [r.state, r.can_capture, r.capture_blocked ?? null]; };
  const OFFERED = ["held", true, null], NOT_NOW = ["held", false, "not_now"], CHANGED = ["held", false, "terms_changed"];

  it("F31 once the review carries other terms, a held payment is no longer offered, and approving those does not bring it back", async () => {
    const changes: Record<string, [string, (p: Awaited<ReturnType<typeof held>>) => Promise<{ agree: () => Promise<unknown> }>]> = {
      "limits stated again": ["terms_changed", async (p) => { assert.equal((await respond(p, "ana", "share")).status, 200); return p.booking; }],
      "fares quoted again": ["terms_changed", async (p) => { const next = await p.booking.requote(); await next.share({ ben: 1200 }); return next; }],
      // That review can no longer be read at all, which also has causes that pass.
      "review replaced": ["not_now", async (p) => { const next = await p.day.offer({ shares: { ben: 1200 } }); await next.share({ ben: 1200 }); return next; }],
    };
    for (const [change, [reason, make]] of Object.entries(changes)) {
      const p = await held();
      assert.deepEqual(await offer(p), OFFERED, change);
      const terms = await make(p);
      assert.deepEqual(await offer(p), ["held", false, reason], change);
      await terms.agree();
      assert.deepEqual([await offer(p), await p.act("capture", other), captures(p)], [["held", false, reason], null, []], `${change}, and approved`);
      assert.equal((await p.ask("fare withdraw", other)).confirmed, true, change);
      assert.deepEqual(await offer(p), ["canceled", false, null], `${change}: withdrawn and released, which says enough`);
    }
    const trip = await w.newTrip(), day = await w.day(`Day ${++made}`, { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"], trip });
    const both = await day.offer({ shares: { ana: 300, ben: 900 } });
    await both.share(); await both.agree(); both.confirm("shared");
    const part = payment(w, both, await w.authorize(worker, both, "ben"), trip);
    // His is offered once hers is held as well (4395, the owner's decision of 2026-12-19).
    assert.deepEqual(await other.call("decide", both.scope("ana"), { action: "place_hold", instruction: await w.authorize(worker, both, "ana") }), { state: "held" });
    assert.deepEqual([await part.act("place_hold", worker), await offer(part)], [{ state: "held" }, OFFERED]);
    await both.resplit({ ana: 500, ben: 700 });
    assert.deepEqual([await offer(part), await part.act("capture", other), captures(part)], [CHANGED, null, []], "the split changed");

    const p = await held();
    assert.deepEqual(await p.act("capture", other), { state: "captured" });
    assert.equal((await respond(p, "ana", "share")).status, 200);
    assert.deepEqual(await offer(p), ["captured", false, null], "nothing is held any more");
  });

  it("F31 what stands in the way for a while is never called final, and the same payment is offered again after it", async () => {
    const calendar = (p: Payment, to: string) => w.all(`UPDATE public.trail_itinerary_contributions SET calendar=${to} WHERE version=$1 AND person=$2`, [p.booking.version, w.id.ana]);
    const passing: Record<string, [(p: Payment) => Promise<unknown>, (p: Payment) => Promise<unknown>]> = {
      "an approval taken back": [(p) => respond(p, "ana", "decline_attendance"), (p) => p.booking.agree()],
      "a block between two travelers": [() => w.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES($1,$2)", [w.id.ana, w.id.ben]), () => w.all("DELETE FROM public.blocks WHERE blocker_id=$1 AND blocked_id=$2", [w.id.ana, w.id.ben])],
      "a calendar that moved": [(p) => calendar(p, "jsonb_build_object('was',calendar)"), (p) => calendar(p, "calendar->'was'")],
    };
    for (const [what, [begin, end]] of Object.entries(passing)) {
      const p = await held();
      await begin(p);
      assert.deepEqual([await offer(p), await p.act("capture", other), captures(p)], [NOT_NOW, null, []], what);
      await end(p);
      assert.deepEqual([await offer(p), await p.act("capture", other), taken(p)], [OFFERED, { state: "captured" }, 1], `${what}, and over`);
    }
    // The same while a capture is on its way: not offered again, still pending, and it can still land.
    const p = await held(), capture = await claimed(p);
    await passing["an approval taken back"]![0](p);
    assert.deepEqual([await offer(p), (await p.row(other)).capture_pending], [NOT_NOW, true]);
    capture.release();
    assert.deepEqual([await capture.slow, await offer(p)], [{ state: "captured" }, ["captured", false, null]]);
  });

  it("F31 a stale approval offers neither a new hold nor capture", async () => {
    const p = await approvedPayment(w, worker, `Day ${++made}`, { limit: 5000 });
    assert.equal((await p.row(other)).can_place_hold, true);
    assert.equal((await respond(p, "ana", "share")).status, 200);
    const row = await p.row(other);
    assert.deepEqual([row.can_place_hold, row.hold_blocked, row.can_capture, row.capture_blocked],
      [false, "terms_changed", false, undefined]);
    assert.equal(await p.act("place_hold", other), null);
    assert.deepEqual(captures(p), []);
  });

  it("F31 unread reviews keep history visible without offering capture", async () => {
    const p = await heldPayment(w, worker, `Day ${++made}`, { limit: 5000 });
    const beside = await heldPayment(w, worker, `Day ${++made}`, { trip: p.trip, hour: 12, limit: 5000 });
    assert.deepEqual([await offer(p), await offer(beside)], [OFFERED, OFFERED]);
    assert.equal((await respond(p, "ana", "share")).status, 200);
    assert.deepEqual([await offer(p), await offer(beside)], [CHANGED, OFFERED]);
    await w.all("REVOKE EXECUTE ON FUNCTION public.trail_fare_context(uuid,uuid,uuid) FROM service_role");
    try {
      assert.deepEqual([await offer(p), await offer(beside)], [NOT_NOW, NOT_NOW], "both remain listed until review can be checked");
      assert.equal(await p.act("capture", other).catch(() => null), null);
    } finally { await w.all("GRANT EXECUTE ON FUNCTION public.trail_fare_context(uuid,uuid,uuid) TO service_role"); }
    assert.deepEqual([await offer(p), captures(p)], [CHANGED, []]);
  });

  it("F31 the deadline passes while a capture has no outcome: said as such, and the carrier's release still ends it", async () => {
    const gone = await w.worker(), p = await heldPayment(w, worker, `Day ${++made}`, { validFor: 15 }), capture = await claimed(p, gone);
    capture.release("never sent");
    await assert.rejects(capture.slow, WorkerGone);
    const { until, can_capture } = await p.row(other);
    assert.equal(can_capture, true);
    await new Promise((r) => setTimeout(r, until * 1000 - Date.now() + 50));
    assert.deepEqual([await offer(p), (await p.row(other)).capture_pending], [["held", false, "expired"], true]);
    assert.deepEqual([await p.act("capture", other), captures(p)], [null, []]);
    assert.deepEqual([await p.release(other), await p.pending(), await offer(p)], [{ state: "canceled" }, false, ["canceled", false, null]]);
  });

  for (const reason of ["provider_unreachable", "rate_limited"] as const) {
    it(`F32 the processor refuses the capture (${reason}) and the worker lives on: started and visible, then taken once by the same worker`, async () => {
      const p = await held();
      processor.provider.control.script.failNextOperation("capturePaymentIntent", reason);
      assert.deepEqual(await p.act("capture", worker), { state: "reconciling" }, "not called captured, and not called off");
      assert.deepEqual([captures(p).map((a) => a.outcome), taken(p), await p.pending()], [[`unavailable:${reason}`], 0, true]);
      await refusedEverywhere(p, other);
      const row = await p.row(worker);
      assert.deepEqual([row.state, row.processorExposure, row.can_capture], ["held", 1200, true], "and he can try again");
      assert.ok(await processor.restart() > 0);
      assert.deepEqual(await p.act("capture", worker), { state: "captured" });
      assert.deepEqual([captures(p).length, new Set(captures(p).map((a) => a.key)).size, taken(p), await p.pending()], [2, 1, 1, false]);
      await w.deliver(other, { duplicates: 1 });
      assert.equal((await p.journal()).length, 1);
      refusedAsCharged(await p.ask("fare withdraw", other));
    });
  }

  it("F32 the capture takes effect, and neither its reply nor the read after it arrives: no withdrawal is confirmed until a later read has the outcome", async () => {
    const p = await held(), silent = new Set(["capturePaymentIntent"]);
    // The worker reads the payment, captures it, and reads it again. Only what comes back from the last two is lost.
    w.distort((method, real) => {
      if (!silent.delete(method)) return real;
      if (method === "capturePaymentIntent") silent.add("getPaymentIntent");
      return { status: "unavailable", provider: real.provider, reason: "provider_unreachable", message: "no reply", retryable: true };
    });
    try { assert.deepEqual(await p.act("capture", worker), { state: "reconciling" }); } finally { w.distort(null); }
    assert.deepEqual([silent.size, taken(p), await p.recorded(), await p.pending()], [0, 1, { captured: false, canceled: false }, true]);
    for (const door of DOORS.filter((d) => d !== "withdraw")) assert.equal((await p.ask(door, other)).confirmed, false, door);
    const row = await p.row(worker);
    assert.deepEqual([row.state, row.captured, row.withdrawn, row.capture_pending, row.can_capture], ["captured", 1200, false, false, false]);
    assert.deepEqual([await p.act("capture", worker), taken(p)], [{ state: "captured" }, 1]);
    refusedAsCharged(await p.ask("fare withdraw", other));
  });

  it("F33 a cancel that reaches the processor after the capture: the payer sees it was taken, and the carrier's credit returns it", async () => {
    const p = await held(), capture = await claimed(p);
    p.booking.cancel("asked");
    const cancel = w.stall("cancelPaymentIntent"), asked = p.act("request_void", other);
    await cancel.arrived;
    capture.release();
    assert.deepEqual(await capture.slow, { state: "captured" });
    cancel.release();
    assert.deepEqual(await asked, { state: "captured" }, "the one who asked is told what happened, not that it was released");
    assert.deepEqual(w.operations.filter((o) => o.key.endsWith(p.instruction)).slice(-2).map((o) => [o.method, o.outcome]), [["capturePaymentIntent", "ok:succeeded"], ["cancelPaymentIntent", "failed:illegal_state"]]);
    await w.deliver(other, { duplicates: 1 });
    for (const by of [worker, other]) {
      const row = await p.row(by);
      assert.deepEqual([row.state, row.captured, row.refunded, row.processorExposure, row.capture_pending, row.void_requested], ["captured", 1200, 0, 1200, false, true]);
      assert.deepEqual([row.can_capture, row.can_void, row.refund_offer], [false, false, null]);
    }
    assert.deepEqual([taken(p), (await p.journal()).map((t) => t.kind)], [1, ["capture"]]);
    p.booking.credit("after the release", "ben", 1200);
    const { refund_offer } = await p.row(other);
    assert.equal(refund_offer.amount_minor, 1200);
    assert.deepEqual(await other.call("decide", p.booking.scope("ben"), { action: "request_refund", instruction: p.instruction, token: refund_offer.token }), { state: "refunded" });
    const row = await p.row(worker);
    assert.deepEqual([row.state, row.processorExposure], ["refunded", 0]);
  });

  it("F28 the installation check refuses while a capture has no outcome, changes nothing, and passes once it has", async () => {
    const own = await paidChangeWorld({ processor: processor.provider }), s = await own.session();
    try {
      await only4385(own);
      const by = await own.worker(), p = await heldPayment(own, by, "Checked");
      const rows = () => own.all("SELECT to_jsonb(i) AS r FROM public.trail_fare_instructions i ORDER BY id");
      const check = async () => {
        const before = await rows();
        const answer = await s.query(PREFLIGHT).then(() => "ready", async (e: Error) => { await s.query("ROLLBACK"); return e.message; });
        assert.deepEqual(await rows(), before);
        return answer;
      };
      assert.equal(await check(), "ready", "with 4385, a hold nobody has tried to take is no obstacle");
      const late = own.stall("capturePaymentIntent"), slow = p.act("capture", by);
      await late.arrived;
      assert.equal(await check(), "Not ready: 1 payment(s) may have a capture on its way");
      late.release();
      assert.deepEqual([await slow, await check()], [{ state: "captured" }, "ready"]);
      await own.db.query(ROLLBACK_EMPTY);
      const q = await heldPayment(own, by, "Checked before");
      assert.equal(await check(), "Not ready: 1 payment(s) may have a capture on its way", "without it, a hold cannot be told from a capture");
      assert.deepEqual([await q.release(by), await check()], [{ state: "canceled" }, "ready"]);
    } finally { await s.end(); await own.close(); }
  });

  it("F21 placing a hold again is not a capture; an older worker's is counted as one, and can be captured or released", async () => {
    /** A worker opens the payment and is held up; another places the hold meanwhile; then the first one claims it again. */
    const heldTwice = async (by: Worker) => {
      const p = await approvedPayment(w, other, `Day ${++made}`), late = w.stall("createPaymentIntent"), slow = p.act("place_hold", by);
      slow.catch(() => {});
      await late.arrived;
      assert.deepEqual(await p.act("place_hold", other), { state: "held" });
      assert.equal(await p.marked(), false, "a first hold is not a capture");
      const claims = () => w.operations.filter((o) => o.method === "confirmPaymentIntent" && o.key.endsWith(p.instruction)).length, before = claims();
      late.release();
      assert.deepEqual(await slow, { state: "held" });
      assert.deepEqual([before, claims()], [1, 2], "the second claim was made, and passed");
      return p;
    };
    const p = await heldTwice(worker);
    assert.equal(await p.marked(), false);
    assert.equal((await p.ask("fare withdraw", other)).confirmed, true);
    const older = await w.worker(process.env["PAID_CHANGE_OLDER_WORKER"], UNNAMED);
    for (const end of ["captured", "released"] as const) {
      const mine = await heldTwice(older);
      assert.equal(await mine.marked(), true);
      await refusedEverywhere(mine, other);
      assert.deepEqual(end === "captured" ? await mine.act("capture", other) : await mine.release(other), { state: end === "captured" ? "captured" : "canceled" });
      const last = await mine.ask("fare withdraw", other);
      if (end === "captured") refusedAsCharged(last); else assert.equal(last.confirmed, true, JSON.stringify(last));
    }
    await older.stop();
  });

  it("F22 a worker from before 4385 is held to the same rule by the database alone", async () => {
    const older = await w.worker(process.env["PAID_CHANGE_OLDER_WORKER"], UNNAMED);
    const p = await held(older), capture = await claimed(p, older);
    assert.equal(await p.marked(), true, "every capture is of a payment that was seen held");
    await refusedEverywhere(p, other);
    // Before 4385 a server had no words for the refusal and answers nothing. Neither says that it was withdrawn.
    assert.equal((await p.act("withdraw", older))?.withdrawn, undefined);
    capture.release();
    assert.deepEqual(await capture.slow, { state: "captured" });
    const q = await held(older);
    assert.equal((await q.ask("withdraw_payment", other)).confirmed, true);
    assert.equal(await q.act("capture", older), null);
    assert.deepEqual([taken(p), captures(q).length], [1, 0]);
    await older.stop();
  });

  it("F23 only the service role reaches the fence, and nobody can write the mark", async () => {
    const p = await held(), args = [w.id.ben, p.trip, p.booking.request], s = await w.session();
    const tryAs = async (role: string, sql: string, values: unknown[]) => {
      await s.query(`BEGIN; SET LOCAL ROLE ${role}`);
      try { await s.query(sql, values); return "allowed"; } catch (e) { return (e as { code: string }).code; } finally { await s.query("ROLLBACK"); }
    };
    const seen: Record<string, string[]> = {};
    try {
      for (const role of ["anon", "authenticated", "service_role"]) seen[role] = [
        await tryAs(role, "SELECT public.trail_fare_capture_pending($1,$2,$3,NULL)", args),
        await tryAs(role, "SELECT public.trail_review_action_4097($1,NULL,$2,$3,'read','{}')", args),
        await tryAs(role, "SELECT public.trail_fare_instruction($1,$2,$3,'history','{}')", args),
        await tryAs(role, "SELECT public.trail_fare_instruction_internal($1,$2,$3,'history','{}')", args),
        await tryAs(role, "SELECT public.trail_fare_instruction_unfenced($1,$2,$3,'history','{}')", args),
        await tryAs(role, "UPDATE public.trail_fare_instructions SET capture_claimed_at=NULL WHERE id=$1", [p.instruction]),
      ];
    } finally { await s.end(); }
    const none = Array(6).fill("42501");
    assert.deepEqual(seen, { anon: none, authenticated: none, service_role: ["allowed", "allowed", "allowed", "42501", "42501", "42501"] });
  });
});

describe("the same, before 4385", { skip: !HAVE_DB }, () => {
  let w: World, processor: PersistentPaymentProcessor, worker: Worker, other: Worker, made = 0;
  before(async () => { processor = openProcessor(); w = await olderWorld(processor); [worker, other] = [await w.worker(undefined, UNNAMED), await w.worker(undefined, UNNAMED)]; });
  after(async () => { await w?.close(); processor?.close(); });
  /** The withdrawal is confirmed while the capture is on its way. How much is taken afterwards? */
  const confirmedThenTaken = async (p: Payment, between: () => Promise<{ confirmed: boolean }>) => {
    const late = w.stall("capturePaymentIntent"), slow = p.act("capture", worker);
    await late.arrived;
    const { confirmed } = await between(), then = processor.attempts(p.instruction).length;
    late.release();
    await slow;
    return { confirmed, askedBefore: then, effects: processor.attempts(p.instruction).filter((a) => a.effect).length, captured: (await w.standing(p.instruction))!.captured };
  };
  const WRONG = { confirmed: true, askedBefore: 0, effects: 1, captured: 1200 };
  const proposed = async () => { for (const name of ["trail_withdrawal_fence", "trail_review_withdrawal"]) await w.db.query(read(`./proposals/${name}.sql`)); };
  const withdrawn = async () => { for (const name of ["trail_review_withdrawal", "trail_withdrawal_fence"]) await w.db.query(read(`./proposals/${name}.rollback.sql`)); await w.db.query(UNMARK); };

  for (const door of DOORS) {
    it(`N1 ${door} is confirmed, and USD 12.00 is captured after it`, async () => {
      const p = await heldPayment(w, worker, `Old ${++made}`);
      assert.deepEqual(await confirmedThenTaken(p, () => p.ask(door, other)), WRONG);
      w.evidence(`N1-${door.replace(" ", "-")}`, { attempts: processor.attempts(p.instruction), standing: await w.standing(p.instruction) });
    });
  }

  it("F29 this revision's worker on that database opens nothing, so it leaves nothing in the way of installing 4385", async () => {
    const own = await olderWorld(processor);
    try {
      const gated = await own.worker(undefined, { PAID_CHANGE_LEDGER_WITHOUT_4385: "1" }), p = await approvedPayment(own, gated, "Waiting"), calls = processor.now();
      await assert.rejects(p.act("place_hold", gated));
      assert.deepEqual(processor.journal().filter((c) => c.n > calls && /PaymentIntent$/.test(c.call) && c.call !== "getPaymentIntent"), [], "refused before the processor was asked for anything");
      assert.deepEqual(await own.all("SELECT claimed_at FROM public.trail_fare_instructions WHERE id=$1", [p.instruction]), [{ claimed_at: null }]);
      assert.deepEqual(await p.act("withdraw", gated), { withdrawn: true }, "nothing was sent, so there is no hold to speak of");
      await own.db.query(FENCE);
    } finally { await own.close(); }
  });

  it("N2 the paired proposals leave three ways open: the whole review, an earlier quote, and a release that was only asked for", async () => {
    await proposed();
    try {
      const closed = await heldPayment(w, worker, `Old ${++made}`);
      assert.equal((await confirmedThenTaken(closed, () => closed.ask("withdraw_payment", other))).confirmed, false, "what they do close");
      const whole = await heldPayment(w, worker, `Old ${++made}`);
      assert.deepEqual(await confirmedThenTaken(whole, () => whole.ask("withdraw", other)), WRONG);
      const quoted = await heldPayment(w, worker, `Old ${++made}`);
      assert.deepEqual(await confirmedThenTaken(quoted, async () => {
        const next = await quoted.booking.requote();
        await next.share({ ben: 1200 }); await next.agree();
        return payment(w, next, quoted.instruction, quoted.trip).ask("withdraw_payment", other);
      }), WRONG);
      const asked = await heldPayment(w, worker, `Old ${++made}`), gone = await w.worker(undefined, UNNAMED);
      assert.deepEqual(await confirmedThenTaken(asked, async () => {
        asked.booking.cancel("asked");
        w.loseReply("cancelPaymentIntent", "before");
        await assert.rejects(asked.act("request_void", gone), WorkerGone);
        return asked.ask("fare withdraw", other);
      }), WRONG);
    } finally { await withdrawn(); }
  });
});

/**
 * Orders nobody thought of. The seed is fixed so a failure is the same failure everywhere; TRAIL_SCHEDULE_SEED and
 * TRAIL_SCHEDULE_RUNS look elsewhere. FOUND is what the generator finds, and shrinks to, on the version before 4385.
 */
const SEED = Number(process.env["TRAIL_SCHEDULE_SEED"] ?? 4385), RUNS = Number(process.env["TRAIL_SCHEDULE_RUNS"] ?? 25);
const FOUND: { seed: number; path: string; schedule: Schedule } = { seed: 4385, path: "4:0:0:0", schedule: { older: false, steps: [{ do: "capture", held: "before the processor" }, { do: "withdraw", door: "fare withdraw" }] } };

describe("generated schedules", { skip: !HAVE_DB }, () => {
  for (const fenced of [true, false]) {
    it(fenced ? "S1 no schedule gets a confirmed withdrawal followed by a capture, and every one can be settled" : "S2 before 4385 the generator finds one, and shrinks it to a capture on its way and a withdrawal", async () => {
      const processor = openProcessor(), w = fenced ? await paidChangeWorld({ processor: processor.provider }) : await olderWorld(processor);
      try {
        const run = scheduleRunner(w, processor, { fenced });
        if (fenced) {
          const saved = await run(FOUND.schedule);
          // What the fixed seed does not reach: the capture's worker dies, and the payment still has to be settled, in either way.
          const taking: Step = { do: "capture", held: "before the processor" }, back: Step = { do: "withdraw", door: "withdraw_payment" };
          for (const [steps, settled] of [
            [[taking, { do: "finish", how: "never sent" }, back], 'capture again: {"state":"captured"}'],
            [[taking, { do: "finish", how: "reply lost" }, back], 'capture again: {"state":"captured"}'],
            [[taking, { do: "finish", how: "never sent" }, { do: "change", what: "quote" }, back], 'released by the carrier: {"state":"canceled"}'],
          ] as Array<[Step[], string]>) {
            const log = await run({ older: false, steps });
            assert.ok(log.some((line) => line.endsWith("not confirmed")) && log.some((line) => line.endsWith(settled)), log.join("\n"));
          }
          const seen: Array<{ schedule: Schedule; log: string[] }> = [];
          const result = await fc.check(fc.asyncProperty(schedules, async (s) => { seen.push({ schedule: s, log: await run(s) }); }), { seed: SEED, numRuns: RUNS });
          w.evidence("S1-schedules", { seed: SEED, runs: result.numRuns, failed: result.failed, path: result.counterexamplePath, counterexample: result.counterexample, saved, seen });
          assert.ok(!result.failed, `${fc.defaultReportMessage(result) ?? ""}\n${String(result.errorInstance)}`);
          assert.equal(result.numRuns, RUNS);
          // A generator that stops reaching the window would pass without testing anything.
          const met = seen.filter(({ log }) => log.some((line) => line.endsWith("not confirmed"))).length;
          assert.ok(met * 5 >= RUNS, `only ${met} of ${RUNS} schedules asked for a withdrawal while a capture was unresolved`);
          return;
        }
        await assert.rejects(run(FOUND.schedule), /confirmed as withdrawn, then captured/);
        const result = await fc.check(fc.asyncProperty(schedules, async (s) => { await run(s); }), { seed: FOUND.seed, numRuns: 25 });
        w.evidence("S2-before-4385", { seed: result.seed, path: result.counterexamplePath, shrinks: result.numShrinks, counterexample: result.counterexample, error: String(result.errorInstance) });
        assert.equal(result.failed, true);
        assert.match(String(result.errorInstance), /confirmed as withdrawn, then captured/);
        assert.deepEqual({ seed: result.seed, path: result.counterexamplePath, schedule: result.counterexample![0] }, FOUND);
      } finally { await w.close(); processor.close(); }
    });
  }
});
