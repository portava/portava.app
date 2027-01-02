/**
 * The order of docs/qualification/rc-capture-withdrawal/DRAIN.md, carried out from its first step to its last on a clone,
 * with two API processes that serve the real routes and read the clone's own migration ledger.
 *
 * The clone has every migration, so it starts with the rollback of 4395 and 4385 and then installs them again. In between
 * a process from before 4385 serves. The SQL that sets and removes the stop, the ledger question and its answers are read
 * from the page itself, so the page cannot say something else than what ran here. The files are installed with the
 * applier's own statement, which also writes the receipt. The processor is the local one, and amounts are minor units.
 *
 * Not shown here: a process remembers a flag for up to 15 seconds. These processes read it every time.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

import { buildApplyStatement, checksumOf, classifyMigration } from "../../../../../scripts/src/apply-migrations.ts";
import { migrationContracts } from "../../lib/capability/v2MigrationContracts.ts";
import { exec, HAVE_DB, psql } from "./localDb.ts";
import { paidChangeWorld, WorkerGone, type Person, type World } from "./paidChangeWorld.ts";
import { migration, rollback } from "./proposalFixtures.ts";
import { approvedPayment, heldPayment, UNNAMED, type Payment } from "./withdrawalSchedules.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
const DOCS = new URL("../../../../../docs/qualification/rc-capture-withdrawal/", import.meta.url), MIGRATIONS = new URL("../../migrations/", import.meta.url);
const page = readFileSync(new URL("DRAIN.md", DOCS), "utf8"), PREFLIGHT = readFileSync(new URL("preflight.sql", DOCS), "utf8");
/** The one statement of the page that starts this way. */
const said = (start: string) => {
  const found = [...page.matchAll(new RegExp(`${start}[^;"]*`, "g"))].map((m) => m[0].replace(/\s+/g, " "));
  assert.equal(found.length, 1, `DRAIN.md has one ${start}`);
  return found[0]!;
};
/** What comes off before 4395, in the order in which "Rolling back 4395" says it. */
const ABOVE_4395 = (() => {
  const step = /undo (\d{4}) and then (\d{4}) .*undo it next \(([^()]*) before it, the \w+ once its notices are drained\)/.exec(page);
  assert.ok(step, "DRAIN.md names the files that come off before 4395");
  return [step[1]!, step[2]!, ...step[3]!.match(/\d{4}/g)!, "4440"].map(Number);
})();
const REAL = { PAID_CHANGE_LEDGER: "1" };
const PAUSED = [503, "degraded_unavailable", true, "payments_paused"];

describe("the drain of DRAIN.md, with two API processes", { skip: !HAVE_DB }, () => {
  let w: World, a: Worker, b: Worker, waiting: Payment, opened: Payment, kept: Payment, allowed: Payment, made = 0;
  const title = () => `Drain ${++made}`;
  before(async () => {
    w = await paidChangeWorld();
    // The harness clones a schema, not the receipts of every file. The applier writes one with each file.
    for (const [file, checksum] of migrationContracts) await w.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by,notes) VALUES($1,$2,'ci','synthetic') ON CONFLICT(filename) DO UPDATE SET checksum=EXCLUDED.checksum", [file, checksum]);
    [a, b] = [await w.worker(undefined, REAL), await w.worker(undefined, REAL)];
  });
  after(async () => { await w?.close(); });

  /** One decision by the real route. */
  const post = async (by: Worker, who: Person, p: Pick<Payment, "booking">, body: Record<string, unknown>) => {
    const r = await by.call("http", w.id[who], "POST", `/trips/${p.booking.locator.trip}/plan/whole-trails/${p.booking.request}/fare-payments`, body);
    return r as { status: number; body: any };
  };
  const act = (by: Worker, p: Payment, action: string) => post(by, "ben", p, { action, instruction: p.instruction });
  const refusal = (r: { status: number; body: any }) => [r.status, r.body.error, r.body.retryable, r.body.reason];
  const token = async (by: Worker, p: Pick<Payment, "booking">) => {
    const r = await by.call("http", w.id.ben, "GET", `/trips/${p.booking.locator.trip}/plan/whole-trails/${p.booking.request}/fare-payments`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.offers[0] as { line: number; token: string };
  };
  /** Ben approved this one, and gave no permission yet. */
  const approved = async () => {
    const day = await w.day(title(), { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"], trip: await w.newTrip() });
    const booking = await day.offer({ shares: { ben: 1200 } });
    await booking.share({ ben: 1200 }); await booking.agree(); booking.confirm(`drain-${made}`);
    return { booking };
  };
  /** One fare that two people share, 600 each, on hold for `held`. */
  const shared = async (held: Person[]) => {
    const day = await w.day(title(), { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"], trip: await w.newTrip() });
    const booking = await day.offer({ shares: { ana: 600, ben: 600 } });
    await booking.share(); await booking.agree(); booking.confirm(`drain-${made}`);
    const ids: Partial<Record<Person, string>> = {};
    for (const who of held) ids[who] = await w.hold(a, booking, who);
    return { booking, ids };
  };
  const preflight = () => { const r = psql(PREFLIGHT); return { status: r.status, said: r.stdout + r.stderr }; };
  const ready = () => { const r = preflight(); assert.equal(r.status, 0, r.said); };
  const notReady = (why: RegExp) => { const r = preflight(); assert.equal(r.status, 3, r.said); assert.match(r.said, why); };
  const undo = (n: number) => exec(rollback(n));
  /** What the notice worker does before 4441 comes off. Other suites leave departures behind, and here nobody waits for them. */
  const drained = () => exec("DELETE FROM public.trip_departure_notices;");
  /** As `db:apply-migrations` does it: the file and its receipt in one transaction. */
  const install = (n: number) => {
    const filename = readdirSync(MIGRATIONS).find((f) => f.startsWith(`${n}_`))!, sql = migration(n);
    const c = classifyMigration(sql, filename) as { kind: string; body: string; postconditions?: string };
    assert.notEqual(c.kind, "refuse", filename);
    exec(buildApplyStatement({ filename, body: c.body, checksum: checksumOf(sql), appliedBy: "ci", notes: "synthetic" }));
    if (c.postconditions) exec(c.postconditions);
  };
  const stopAll = async () => { for (const by of [a, b]) await by.stop(); };
  const captured = (p: Payment) => w.one<number>("SELECT coalesce(max(captured),0)::int FROM public.trail_fare_observations WHERE instruction=$1", [p.instruction]);
  let fresh: Awaited<ReturnType<typeof approved>>;

  it("step 1: with the page's row both processes open nothing new, and a hold that had left still lands", async () => {
    [waiting, opened, kept, fresh] = [await heldPayment(w, a, title()), await approvedPayment(w, a, title()), await heldPayment(w, a, title()), await approved()];
    const late = await approvedPayment(w, a, title()), offer = await token(b, fresh);
    const call = w.stall("confirmPaymentIntent"), running = act(a, late, "place_hold");
    await call.arrived;
    await w.all(said("INSERT INTO public.feature_flags"));
    const sent = w.operations.length, stored = await w.one<string>("SELECT count(*) FROM public.trail_fare_instructions");
    for (const by of [a, b]) {
      assert.deepEqual(refusal(await post(by, "ben", fresh, { action: "authorize", line: offer.line, token: offer.token })), PAUSED);
      assert.deepEqual(refusal(await act(by, opened, "place_hold")), PAUSED);
    }
    assert.deepEqual([w.operations.length, await w.one<string>("SELECT count(*) FROM public.trail_fare_instructions")], [sent, stored], "neither the processor nor the database heard of it");
    call.release();
    assert.deepEqual(await running, { status: 200, body: { state: "held" } });
    assert.deepEqual((await act(b, late, "capture")).body, { state: "captured" });
  });

  it("step 2: everything that is open settles through the same two processes", async () => {
    await w.all("UPDATE public.feature_flags SET enabled=false WHERE flag='disable_new_trail_payments'");
    const both = await shared(["ana", "ben"]), half = await shared(["ana"]), paid = await heldPayment(w, a, title()), gone = await heldPayment(w, a, title());
    assert.deepEqual((await act(a, paid, "capture")).body, { state: "captured" });
    await w.all("UPDATE public.feature_flags SET enabled=true WHERE flag='disable_new_trail_payments'");
    assert.deepEqual((await act(b, waiting, "capture")).body, { state: "captured" });
    for (const [by, who] of [[a, "ana"], [b, "ben"]] as const) assert.deepEqual((await post(by, who, both, { action: "capture", instruction: both.ids[who] })).body, { state: "captured" });
    // A share is charged only when every share is on hold, and the other one cannot be placed now. Such a hold can only end.
    assert.equal((await post(b, "ana", half, { action: "capture", instruction: half.ids.ana })).status, 409);
    // The app offers no request to cancel before a capture was started. What it offers is to withdraw, and that releases the hold.
    const mine = (await b.call("history", w.id.ana, half.booking.locator.trip) as { id: string; can_request_cancel?: boolean }[]).find((r) => r.id === half.ids.ana);
    assert.equal(mine?.can_request_cancel, false);
    assert.equal((await post(b, "ana", half, { action: "withdraw", instruction: half.ids.ana })).body.withdrawn, true);
    assert.equal((await w.standing(half.ids.ana!))!.state, "canceled");
    assert.deepEqual((await act(a, opened, "withdraw")).body.withdrawn, true);
    paid.booking.credit("drain-back", "ben", 500);
    const row = await paid.row(b);
    assert.deepEqual((await post(b, "ben", paid, { action: "request_refund", instruction: paid.instruction, token: row.refund_offer.token })).status, 200);
    gone.booking.cancel("drain-gone");
    assert.deepEqual((await act(a, gone, "request_void")).body, { state: "canceled" });
    for (const answer of await w.deliver(a, { duplicates: 1 })) assert.equal(answer["httpStatus"], 200);
    await b.call("tick");
    assert.deepEqual([(await w.standing(paid.instruction))!.refunded, (await w.balances())["ben USD"]], [500, 1200 + 1200 + 600 + 1200 - 500], "waiting, late, half of the shared one, and what is left of the refunded one");
  });

  it("rolling back 4395: refused above 4411, 4403 and 4440, then ready, and a hold that nobody took is not in the way", async () => {
    await b.stop();
    const tooEarly = (n: number, why: RegExp) => assert.throws(() => undo(n), why);
    for (const n of ABOVE_4395) {
      notReady(new RegExp(`${n === 4411 || n === 4403 ? n : 4440} is installed`));
      // A file that is not at its turn says so and changes nothing.
      if (n === 4474) tooEarly(4471, /is not the text of 4471 .*undo what changed it later first/);
      if (n === 4441) { tooEarly(4440, /Roll back 4441 before 4440/); drained(); }
      undo(n);
    }
    ready();
    await a.stop();
    ready();
    undo(4395);
    assert.equal((await w.standing(kept.instruction))!.state, "requires_capture");
  });

  it("rolling back 4385: a new process then holds and captures nothing, whatever the stop says", async () => {
    await w.all("UPDATE public.feature_flags SET enabled=false WHERE flag='disable_new_trail_payments'");
    allowed = await approvedPayment(w, a = await w.worker(undefined, REAL), title());
    const sent = w.operations.length;
    /** A permission reserves nothing, and is still recorded. What would reach the processor is refused before it is asked. */
    const refused = async (by: Worker) => {
      for (const [p, action, status] of [[allowed, "place_hold", 503], [kept, "capture", 503], [kept, "request_cancel", 409]] as const) assert.equal((await act(by, p, action)).status, status, action);
      assert.deepEqual([(await w.standing(kept.instruction))!.state, await captured(kept), w.operations.length], ["requires_capture", 0, sent]);
      assert.equal((await kept.row(by)).state, "held", "the history still answers");
    };
    await refused(a); await a.stop();
    ready();
    undo(4385);
    a = await w.worker(undefined, REAL); await refused(a);
  });

  it("steps 2 to 4: 4385 does not go on over the hold that the rollback let stand, nor over a capture of an old process, and goes on once both ended", async () => {
    const old = await w.worker(undefined, UNNAMED), taking = await heldPayment(w, old, title());
    w.loseReply("capturePaymentIntent", "after");
    await assert.rejects(taking.act("capture", old), WorkerGone);
    notReady(/2 payment\(s\) may have a capture on its way/);
    assert.throws(() => install(4385), /2 payment\(s\) may have a capture on its way/);
    // The page: what was taken, its webhook or the payer's history records. A hold ends with the carrier's word.
    await w.deliver(a);
    notReady(/1 payment\(s\) may have a capture on its way/);
    assert.equal((await act(a, kept, "request_cancel")).status, 409, "asking to cancel comes with 4395");
    kept.booking.cancel("drain-kept");
    assert.deepEqual((await act(a, kept, "request_void")).body, { state: "canceled" });
    ready();
    await a.stop();
    ready();
    install(4385);
    assert.throws(() => install(4385), /the withdrawal fence is already installed/);
  });

  it("steps 5 to 7: with both receipts of the page two new processes settle while the stop stands, and take new payments once it is gone", async () => {
    a = await w.worker(undefined, REAL);
    assert.deepEqual([(await act(a, allowed, "place_hold")).status, await w.standing(allowed.instruction)], [503, null], "4385 alone is not enough");
    await a.stop();
    // The applier goes by the number of the file.
    for (const n of [4395, ...ABOVE_4395].sort((one, two) => one - two)) install(n);
    const receipts = await w.all<{ filename: string; checksum: string }>(said("SELECT filename, checksum FROM public.schema_migration_ledger"));
    assert.deepEqual(receipts.map((r) => r.filename), ["4385_trail_capture_withdrawal_fence.sql", "4395_trail_payment_cancellation.sql"]);
    for (const r of receipts) assert.ok(page.includes(r.checksum), `${r.filename} has the checksum of the page`);
    await w.all(said("INSERT INTO public.feature_flags"));
    [a, b] = [await w.worker(undefined, REAL), await w.worker(undefined, REAL)];
    const offer = await token(a, fresh), authorize = { action: "authorize", line: offer.line, token: offer.token };
    for (const by of [a, b]) assert.deepEqual(refusal(await post(by, "ben", fresh, authorize)), PAUSED);
    await w.all(said("DELETE FROM public.feature_flags"));
    const { instruction } = (await post(a, "ben", fresh, authorize)).body;
    assert.deepEqual((await post(b, "ben", fresh, { action: "place_hold", instruction })).body, { state: "held" });
    assert.deepEqual((await post(a, "ben", fresh, { action: "capture", instruction })).body, { state: "captured" });
    await w.deliver(b);
    assert.deepEqual((await act(b, allowed, "place_hold")).body, { state: "held" }, "the permission that was given meanwhile");
    for (const by of [a, b]) assert.deepEqual(await by.call("bridge"), { unmodelled: [], failed: [] });
    await stopAll();
  });
});
