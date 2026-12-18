/**
 * Recovery of the standalone Buddy coordinator owner: a coordinator principal
 * confirms an accepted appointment for a traveler against a reservation the
 * central payer attested. Real PostgreSQL sessions and the installed owners.
 *
 * Every test ends on the same facts: at most one confirmation per appointment,
 * the receipt first written is the one every later read returns, the owner
 * writes no charge, and the traveler's trip holds at most one entry.
 * docs/qualification/booking-recovery/ holds the interruption table these
 * tests print.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { AFTER_CONFIRM_WRITES, buddyWorld, type Appointment, type BuddyWorld } from "./bookingOwnerBuddyWorld.ts";

type Json = Record<string, any>;

describe("standalone Buddy coordinator recovery", { skip: !HAVE_DB }, () => {
  let w: World, r: BuddyWorld;
  before(async () => { w = await bookingOwnerWorld("buddy"); r = await buddyWorld(w); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const buddyKey = "SELECT pg_advisory_xact_lock(hashtextextended($1::text,4023))";
  /** An appointment with an attested reservation the coordinator holds. */
  async function held() {
    const a = await r.appointment(), op = randomUUID();
    assert.equal(await a.attest(op), "recorded");
    assert.equal(await a.reserve(op), "held");
    return { a, op };
  }
  /** The facts no interruption may change. */
  async function settled(a: Appointment, receipt: Json | null) {
    const d = await a.durable();
    assert.equal(d.charges, 0, "the coordinator owner never writes a charge");
    assert.ok(d.operations.filter((o) => ["held", "executing"].includes(o.state)).length <= 1, "one live reservation");
    assert.equal(d.operations.filter((o) => o.state === "executing").length, 0, "no operation rests in executing");
    if (!receipt) {
      assert.deepEqual([d.confirmations, d.notices, d.events, d.projections, d.calendar], [[], 0, 0, 0, 0]);
      assert.notEqual(d.status, "scheduled");
    } else {
      assert.deepEqual(d.confirmations, [receipt], "the first confirmation is the only confirmation");
      assert.deepEqual(d.operations.filter((o) => o.state === "confirmed").map((o) => o.receipt), [receipt]);
      assert.deepEqual([d.notices, d.events, d.projections], [1, 1, 1]);
      assert.ok(d.calendar <= 1);
    }
    return d;
  }

  it("one execute confirms once, and every replay returns that confirmation", async () => {
    const { a, op } = await held();
    const done = await a.execute(op);
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    const receipt = done.receipt as Json;
    assert.deepEqual([receipt.offerId, receipt.action, receipt.generation, receipt.totalMinor], [a.booking, "confirm", 1, 4000]);
    assert.equal(done.currentlyActive, true);

    // The same operation again, from every call that can name it.
    assert.deepEqual(await a.execute(op), done);
    assert.deepEqual(await a.action(op, "execute"), done);
    assert.deepEqual(await a.action(op, "fence"), done);
    assert.equal(await a.reserve(op), "confirmed");
    const read = await a.reconcile(op);
    assert.deepEqual([read.state, read.receipt, read.attempts], ["confirmed", receipt, []]);
    // The traveler's own confirmation of the same terms is a replay of that receipt.
    const own = await a.quote(r.service, a.traveler, "confirm", 0);
    assert.deepEqual([own.replayed, own.receipt], [true, receipt]);
    // A second operation cannot be reserved or attested for a confirmed appointment.
    const second = randomUUID();
    assert.notEqual(await a.attest(second, r.service, { effect: "another", reservation: "another", approval: "another" }), "recorded");
    assert.deepEqual(await a.reserve(second, r.service, { effect: "another", reservation: "another", approval: "another" }), { raised: "fresh_payer_approval_required" });

    // The trip entry is written by the projection sweep, once.
    assert.equal((await a.durable()).calendar, 0);
    assert.equal(await a.project(), "applied");
    assert.equal(await a.project(), "idle");
    const d = await settled(a, receipt);
    assert.deepEqual([d.status, d.generation, d.calendar, d.attestations], ["scheduled", 1, 1, 1]);
  });

  it("two executes of one operation at once: one confirmation, the same receipt to both", async () => {
    const { a, op } = await held();
    const x = await w.session(), y = await w.session();
    const key = await w.hold(buddyKey, [a.buddies[0]]);
    const first = a.execute(op, x);
    await w.waitingOnLock(x.pid);
    const second = a.execute(op, y);
    await w.waitingOnLock(y.pid);
    assert.deepEqual((await a.durable()).operations.map((o) => o.state), ["held"], "nothing is visible while both wait");
    await key.release();
    const [one, two] = await Promise.all([first, second]);
    assert.equal(one.state, "confirmed", JSON.stringify(one));
    assert.deepEqual(two, one);
    await settled(a, one.receipt);
  });

  it("two operations for one appointment: only one can be reserved, whichever arrives first", async () => {
    const a = await r.appointment(), first = randomUUID(), second = randomUUID();
    const other = { effect: `other-${a.booking}`, reservation: `other-hold-${a.booking}`, approval: `other-approval-${a.booking}` };
    assert.equal(await a.attest(first), "recorded");
    const rival = await a.attest(second, r.service, other);
    console.log(`# buddy second attestation for one appointment -> ${JSON.stringify(rival)}`);
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const one = a.reserve(first, x), two = a.reserve(second, y, other);
    await w.waitingOnLock(x.pid); await w.waitingOnLock(y.pid);
    await row.release();
    const results = [await one, await two];
    assert.equal(results.filter((v) => v === "held").length, 1, JSON.stringify(results));
    const d = await settled(a, null);
    assert.deepEqual(d.operations.map((o) => o.state), ["held"]);
    // The loser cannot execute, now or after the winner confirms.
    const winner = results[0] === "held" ? first : second, loser = winner === first ? second : first;
    assert.equal((await a.execute(loser)).state, "unknown");
    const done = await a.execute(winner);
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    assert.equal((await a.execute(loser)).state, "unknown");
    await settled(a, done.receipt);
  });

  it("a fence that arrives first ends the operation; a late execute and a late reserve have no effect", async () => {
    const { a, op } = await held();
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const fence = a.action(op, "fence", x);
    await w.waitingOnLock(x.pid);
    await row.release();
    assert.equal((await fence).state, "no_effect");
    for (const late of [await a.execute(op, y), await a.action(op, "execute", y, { version: 1, validUntil: a.start, provider: 1 })])
      assert.deepEqual([late.state, late.receipt], ["no_effect", null]);
    assert.equal(await a.reserve(op), "no_effect");
    const d = await settled(a, null);
    assert.deepEqual([d.status, d.operations.map((o) => o.state)], ["requested", ["no_effect"]]);
  });

  it("a fence that arrives behind a running execute does not undo it and returns its receipt", async () => {
    const { a, op } = await held();
    const x = await w.session(), y = await w.session();
    const seam = await w.hold(AFTER_CONFIRM_WRITES);
    const execute = a.execute(op, x);
    await w.waitingOnLock(x.pid);
    const fence = a.action(op, "fence", y);
    await w.waitingOnLock(y.pid);
    await seam.release();
    const done = await execute;
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    assert.deepEqual(await fence, done);
    await settled(a, done.receipt);
  });

  it("the buddy withdraws acceptance while execute waits: no confirmation, and the reservation can only be fenced", async () => {
    const { a, op } = await held();
    const buddy = await w.session(), x = await w.session();
    await buddy.all("BEGIN");
    const withdrawn = await a.quote(buddy, a.providers[0]!, "withdraw", 0);
    assert.equal(withdrawn.receipt?.action, "withdraw", JSON.stringify(withdrawn));
    const execute = a.execute(op, x);
    await w.waitingOnLock(x.pid);
    await buddy.all("COMMIT");
    assert.deepEqual(await execute, { raised: "fresh_payer_approval_required" });
    let d = await settled(a, null);
    assert.deepEqual([d.status, d.operations.map((o) => o.state)], ["declined", ["held"]]);
    assert.deepEqual(await a.execute(op), { raised: "fresh_payer_approval_required" });
    assert.equal((await a.action(op, "fence")).state, "no_effect");
    d = await settled(a, null);
    assert.deepEqual(d.operations.map((o) => o.state), ["no_effect"]);
  });

  it("the buddy's withdrawal arrives behind a running execute: the confirmation stands and the withdrawal is refused", async () => {
    const { a, op } = await held();
    const buddy = await w.session(), x = await w.session();
    const seam = await w.hold(AFTER_CONFIRM_WRITES);
    const execute = a.execute(op, x);
    await w.waitingOnLock(x.pid);
    const withdraw = a.quote(buddy, a.providers[0]!, "withdraw", 0);
    await w.waitingOnLock(buddy.pid);
    await seam.release();
    const done = await execute;
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    assert.deepEqual(await withdraw, { raised: "stale_appointment_quote" });
    const d = await settled(a, done.receipt);
    assert.equal(d.status, "scheduled");
  });

  it("the traveler's coordinator grant is switched off while execute waits: every coordinator call is refused and nothing is confirmed", async () => {
    const { a, op } = await held();
    const x = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    // The route's first read passes; the grant ends before the locked execute.
    const execute = a.action(op, "execute", x, { version: 1, validUntil: a.start, provider: 1, party: null });
    await w.waitingOnLock(x.pid);
    await w.root.all("UPDATE public.rab_source_contracts SET enabled=false WHERE kind='coordinator' AND subject=$1", [a.traveler]);
    await row.release();
    assert.deepEqual(await execute, { raised: "source_not_authorized" });
    for (const refused of [await a.execute(op), await a.action(op, "read"), await a.action(op, "fence"), await a.reconcile(op)])
      assert.deepEqual(refused, { raised: "source_not_authorized" });
    assert.deepEqual(await a.reserve(op), { raised: "source_not_authorized" });
    const d = await settled(a, null);
    assert.deepEqual([d.status, d.operations.map((o) => o.state)], ["requested", ["held"]]);
    // Recorded, not asserted: what the held reservation still does with its coordinator's grant off, and after
    // the grant is switched back on. Both are open decisions in docs/qualification/booking-recovery/README.md.
    const own = await a.quote(r.service, a.traveler, "confirm", 0);
    await w.root.all("UPDATE public.rab_source_contracts SET enabled=true WHERE kind='coordinator' AND subject=$1", [a.traveler]);
    const restored = await a.execute(op);
    console.log(`# buddy held reservation, coordinator grant off | traveler's own confirmation -> ${JSON.stringify(own.raised ?? own.receipt?.action)} | coordinator fence -> "source_not_authorized" | grant on again, same operation executes -> ${JSON.stringify(restored.raised ?? restored.state)}`);
    await settled(a, restored.receipt ?? null);
  });

  it("the payer's reservation lapses before execute: refused, with nothing written", async () => {
    const a = await r.appointment(), op = randomUUID();
    a.shorten(1.5);
    assert.equal(await a.attest(op), "recorded");
    assert.equal(await a.reserve(op), "held");
    await new Promise((done) => setTimeout(done, 1700));
    assert.deepEqual(await a.execute(op), { raised: "fresh_payer_approval_required" });
    const d = await settled(a, null);
    assert.deepEqual([d.status, d.operations.map((o) => o.state)], ["requested", ["held"]]);
    // Recorded, not asserted: the lapsed reservation stays held until its coordinator fences it.
    const own = await a.quote(r.service, a.traveler, "confirm", 0);
    const fenced = await a.action(op, "fence");
    const after = await a.quote(r.service, a.traveler, "confirm", 0);
    console.log(`# buddy held reservation, payer attestation lapsed | traveler's own confirmation -> ${JSON.stringify(own.raised ?? own.receipt?.action)} | coordinator fence -> ${JSON.stringify(fenced.raised ?? fenced.state)} | traveler's own confirmation after the fence -> ${JSON.stringify(after.raised ?? after.receipt?.action)}`);
    assert.equal((await a.durable()).charges, 0);
  });

  it("the payer withdraws an unsubmitted approval: a late reserve, execute or direct confirmation has no effect", async () => {
    const a = await r.appointment(), op = randomUUID();
    assert.equal(await a.attest(op), "recorded");
    const released = await a.withdrawUnsubmitted(op);
    assert.equal(released.state, "no_effect", JSON.stringify(released));
    assert.deepEqual(await a.withdrawUnsubmitted(op), released);
    assert.equal(await a.reserve(op), "no_effect");
    assert.equal((await a.execute(op)).state, "no_effect");
    assert.deepEqual(await a.quote(r.service, a.traveler, "confirm", 0), { raised: "original_effect_abandoned" });
    const d = await settled(a, null);
    assert.deepEqual([d.status, d.operations, d.releases, d.absences], ["requested", [], 1, 1]);
    // Once the coordinator holds the reservation, the payer can no longer declare it unsubmitted.
    const { a: b, op: live } = await held();
    assert.deepEqual(await b.withdrawUnsubmitted(live), { raised: "unsubmitted_absence_not_proved" });
    const done = await b.execute(live);
    assert.equal(done.state, "confirmed");
    await settled(b, done.receipt);
  });

  it("the session is killed inside execute, after every write of the confirmation: nothing survives, and the retry confirms once", async () => {
    const { a, op } = await held();
    const x = await w.session();
    const seam = await w.hold(AFTER_CONFIRM_WRITES);
    const execute = a.execute(op, x);
    await w.waitingOnLock(x.pid);
    await w.kill(x.pid);
    await seam.release();
    assert.match(String(((await execute) as Json).raised), /terminat|Connection/i);
    const d = await settled(a, null);
    assert.deepEqual([d.status, d.generation, d.operations.map((o) => [o.state, o.receipt])], ["requested", 0, [["held", null]]]);
    const done = await a.execute(op);
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    await settled(a, done.receipt);
  });

  it("every interruption leaves a durable state the caller's retry finishes from", async () => {
    type Step = "attest" | "reserve" | "execute" | "project";
    const steps: Step[] = ["attest", "reserve", "execute", "project"];
    const points: Array<{ at: string; done: Step[]; left: [status: string, operation: string | null, receipt: boolean, calendar: number] }> = [
      { at: "B0 before the payer attests", done: [], left: ["requested", null, false, 0] },
      { at: "B1 reply to the attestation lost", done: ["attest"], left: ["requested", null, false, 0] },
      { at: "B2 reply to reserve lost", done: ["attest", "reserve"], left: ["requested", "held", false, 0] },
      { at: "B4 reply to execute lost", done: ["attest", "reserve", "execute"], left: ["scheduled", "confirmed", true, 0] },
      { at: "B5 projection applied, reply lost", done: ["attest", "reserve", "execute", "project"], left: ["scheduled", "confirmed", true, 1] },
    ];
    for (const p of points) {
      const a = await r.appointment(), op = randomUUID();
      const run = async (step: Step) => step === "attest" ? a.attest(op) : step === "reserve" ? a.reserve(op) : step === "execute" ? a.execute(op) : a.project();
      // The caller made these calls and heard none of the answers.
      for (const step of p.done) await run(step);
      const d = await a.durable();
      const receipt = (d.operations[0]?.receipt ?? null) as Json | null;
      assert.deepEqual([d.status, d.operations[0]?.state ?? null, receipt !== null, d.calendar], p.left, p.at);
      await settled(a, receipt);
      console.log(`# buddy interruption | ${p.at} | appointment ${d.status} | payer attestation ${d.attestations ? "recorded" : "none"} | operation ${d.operations[0]?.state ?? "absent"} | receipt ${receipt ? "operation + confirmation" : "none"} | trip entry ${d.calendar}`);

      // It reads first, then repeats every call from the top with the same operation.
      const read = await a.reconcile(op);
      assert.equal(read.state, p.left[1] ?? "unknown", p.at);
      if (receipt) assert.deepEqual(read.receipt, receipt, p.at);
      const answers = {} as Record<Step, any>;
      for (const step of steps) answers[step] = await run(step);
      assert.equal(answers.execute.state, "confirmed", `${p.at} ${JSON.stringify(answers)}`);
      if (receipt) assert.deepEqual(answers.execute.receipt, receipt, p.at);
      const end = await settled(a, answers.execute.receipt);
      assert.deepEqual([end.status, end.generation, end.calendar, end.attestations], ["scheduled", 1, 1, 1], p.at);
      assert.equal(await a.project(), "idle", p.at);
    }
  });

  it("after the buddy releases and a replacement is offered, the earlier approval confirms nothing", async () => {
    const { a, op } = await held();
    const done = await a.execute(op);
    assert.equal(done.state, "confirmed");
    assert.equal(await a.project(), "applied");
    const released = await a.quote(r.service, a.providers[0]!, "release", 1);
    assert.equal(released.receipt?.action, "release", JSON.stringify(released));

    // The original operation still reads as the confirmation it was, and as no longer current.
    for (const replay of [await a.execute(op), await a.action(op, "execute"), await a.action(op, "fence"), await a.reconcile(op)])
      assert.deepEqual([replay.state, replay.receipt, replay.currentlyActive, replay.currentStatus], ["confirmed", done.receipt, false, "cancelled_by_buddy"]);
    assert.equal((await a.durable()).status, "cancelled_by_buddy");

    // The replacement is its own appointment with its own review.
    const next = randomUUID();
    await a.offer(next, 1, { booking: a.booking, quote: 1, generation: 2 });
    const fresh = await a.review(r.service, next);
    assert.equal(fresh.accepted, true, JSON.stringify(fresh));
    assert.notEqual(fresh.review, a.reviewed);
    const stale = [
      await a.action(op, "execute", r.service, null, next),
      await a.reserve(op, r.service, { booking: next }),
      await a.reserve(randomUUID(), r.service, { booking: next }),
      await a.reserve(randomUUID(), r.service, { booking: next, review: fresh.review }),
      await a.attest(op, r.service, { booking: next, review: fresh.review }),
    ];
    assert.deepEqual(stale.map((v) => (v as Json).raised ?? (v as Json).state),
      ["unknown", "operation_key_conflict", "fresh_payer_approval_required", "payer_evidence_required", "operation_key_conflict"]);
    const replacement = await a.durable(next);
    assert.deepEqual([replacement.status, replacement.operations, replacement.confirmations, replacement.charges], ["requested", [], [], 0]);
    const original = await a.durable();
    assert.deepEqual([original.confirmations, original.operations.map((o) => o.state), original.charges], [[done.receipt], ["confirmed"], 0]);
  });
});
