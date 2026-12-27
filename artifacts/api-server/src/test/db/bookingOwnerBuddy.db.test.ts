/**
 * Recovery of the standalone Buddy coordinator owner: a coordinator principal
 * confirms an accepted appointment for a traveler against a reservation the
 * central payer attested. Real PostgreSQL sessions and the installed owners.
 *
 * Every test ends on the same facts: at most one confirmation per appointment,
 * the receipt first written is the one every later read returns, the owner
 * writes no charge, and the traveler's trip holds at most one entry.
 * A lost reply is a connection ended after the commit; a dead caller is a
 * session the server terminated. Retries run on a new session.
 * docs/qualification/booking-recovery/ holds the interruption table these
 * tests print.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { AFTER_ANSWER_SCHEDULES, AFTER_CONFIRM_WRITES, AFTER_OPERATION_CONFIRMED, buddyWorld, type Appointment, type BuddyWorld } from "./bookingOwnerBuddyWorld.ts";
import { migration, rollback } from "./proposalFixtures.ts";

type Json = Record<string, any>;

describe("standalone Buddy coordinator recovery", { skip: !HAVE_DB }, () => {
  let w: World, r: BuddyWorld;
  before(async () => { w = await bookingOwnerWorld("buddy"); r = await buddyWorld(w); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { try { await r?.stopApi(); } finally { await w?.close(); } });

  const buddyKey = "SELECT pg_advisory_xact_lock(hashtextextended($1::text,4023))";
  /** An appointment with an attested reservation the coordinator holds. */
  async function held() {
    const a = await r.appointment(), op = randomUUID();
    assert.equal(await a.attest(op), "recorded");
    assert.equal(await a.reserve(op), "held");
    return { a, op };
  }
  /** What an interruption left behind before 4433, on this database without it. */
  async function before4433(run: () => Promise<void>) {
    await w.root.all(rollback(4433));
    try { await run(); } finally { await w.sweep(); await w.root.all(migration(4433)); }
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
    await w.waitingTogether(x.pid, y.pid);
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
    // A payer may attest more than one operation for an appointment. Only one of them can be reserved.
    assert.equal(await a.attest(second, r.service, other), "recorded");
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const one = a.reserve(first, x), two = a.reserve(second, y, other);
    await w.waitingOnLock(x.pid); await w.waitingTogether(x.pid, y.pid);
    await row.release();
    const results = [await one, await two];
    assert.equal(results.filter((v) => v === "held").length, 1, JSON.stringify(results));
    // The second reservation meets the appointment's one-reservation index. The route answers 409 plan_changed for it.
    assert.match(String((results.find((v) => v !== "held") as Json).raised), /rab_one_owner_reservation/);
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
    await w.waitingTogether(x.pid, y.pid);
    await seam.release();
    const done = await execute;
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    assert.deepEqual(await fence, done);
    await settled(a, done.receipt);
  });

  /** The buddy withdraws while the coordinator's execute waits behind them. */
  async function withdrawnBeforeExecute() {
    const { a, op } = await held();
    const buddy = await w.session(), x = await w.session();
    await buddy.all("BEGIN");
    const withdrawn = await a.quote(buddy, a.providers[0]!, "withdraw", 0);
    assert.equal(withdrawn.receipt?.action, "withdraw", JSON.stringify(withdrawn));
    const execute = a.execute(op, x);
    await w.waitingOnLock(x.pid);
    await buddy.all("COMMIT");
    return { a, op, late: await execute };
  }
  it("the buddy withdraws acceptance while execute waits: no confirmation, and the reservation has ended with it", async () => {
    const { a, op, late } = await withdrawnBeforeExecute();
    assert.deepEqual([late.state, late.receipt], ["no_effect", null], JSON.stringify(late));
    const d = await settled(a, null);
    assert.deepEqual([d.status, d.operations.map((o) => o.state)], ["declined", ["no_effect"]]);
    assert.deepEqual(await a.execute(op), late);
    assert.equal((await a.action(op, "fence")).state, "no_effect");
    assert.deepEqual((await settled(a, null)).operations.map((o) => o.state), ["no_effect"]);
  });

  it("CONTROL: before 4433 the reservation of a withdrawn appointment can only be fenced", () => before4433(async () => {
    const { a, op, late } = await withdrawnBeforeExecute();
    assert.deepEqual(late, { raised: "fresh_payer_approval_required" });
    let d = await settled(a, null);
    assert.deepEqual([d.status, d.operations.map((o) => o.state)], ["declined", ["held"]]);
    assert.deepEqual(await a.execute(op), { raised: "fresh_payer_approval_required" });
    assert.equal((await a.action(op, "fence")).state, "no_effect");
    d = await settled(a, null);
    assert.deepEqual(d.operations.map((o) => o.state), ["no_effect"]);
  }));

  it("the buddy's withdrawal arrives behind a running execute: the confirmation stands and the withdrawal is refused", async () => {
    const { a, op } = await held();
    const buddy = await w.session(), x = await w.session();
    const seam = await w.hold(AFTER_CONFIRM_WRITES);
    const execute = a.execute(op, x);
    await w.waitingOnLock(x.pid);
    const withdraw = a.quote(buddy, a.providers[0]!, "withdraw", 0);
    await w.waitingTogether(x.pid, buddy.pid);
    await seam.release();
    const done = await execute;
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    assert.deepEqual(await withdraw, { raised: "stale_appointment_quote" });
    const d = await settled(a, done.receipt);
    assert.equal(d.status, "scheduled");
  });

  const grant = (a: Appointment, enabled: boolean) =>
    w.root.all("UPDATE public.rab_source_contracts SET enabled=$2 WHERE kind='coordinator' AND subject=$1", [a.traveler, enabled]);
  /** The traveler's coordinator grant goes off while execute waits. Every coordinator call is refused. */
  async function grantOffWhileExecuteWaits() {
    const { a, op } = await held();
    const x = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    // The route's first read passes; the grant ends before the locked execute.
    const execute = a.action(op, "execute", x, { version: 1, validUntil: a.start, provider: 1, party: null });
    await w.waitingOnLock(x.pid);
    // 4433 ends the reservation under the operation's lock, which the waiting execute does not hold.
    await grant(a, false);
    await row.release();
    assert.deepEqual(await execute, { raised: "source_not_authorized" });
    for (const refused of [await a.execute(op), await a.action(op, "read"), await a.action(op, "fence"), await a.reconcile(op)])
      assert.deepEqual(refused, { raised: "source_not_authorized" });
    assert.deepEqual(await a.reserve(op), { raised: "source_not_authorized" });
    return { a, op };
  }
  it("the traveler's coordinator grant is switched off while execute waits: nothing is confirmed, and the reservation has ended for good", async () => {
    const { a, op } = await grantOffWhileExecuteWaits();
    const d = await settled(a, null);
    assert.deepEqual([d.status, d.operations.map((o) => o.state)], ["requested", ["no_effect"]]);
    // Decision 3: switched back on, the ended operation does not execute without a fresh review.
    await grant(a, true);
    const restored = await a.execute(op);
    assert.deepEqual([restored.state, restored.receipt], ["no_effect", null], JSON.stringify(restored));
    // Decision 2: the traveler can confirm for themselves.
    const own = await a.quote(r.service, a.traveler, "confirm", 0);
    assert.equal(own.raised, undefined, JSON.stringify(own));
    assert.deepEqual((await a.durable()).confirmations, [own.receipt]);
  });

  it("CONTROL: before 4433 the reservation outlives the grant, excludes the traveler, and executes when the grant returns", () => before4433(async () => {
    const { a, op } = await grantOffWhileExecuteWaits();
    const d = await settled(a, null);
    assert.deepEqual([d.status, d.operations.map((o) => o.state)], ["requested", ["held"]]);
    assert.deepEqual(await a.quote(r.service, a.traveler, "confirm", 0), { raised: "coordinator_reservation_active" });
    assert.deepEqual(await a.withdrawUnsubmitted(op), { raised: "source_not_authorized" });
    assert.deepEqual((await settled(a, null)).operations.map((o) => o.state), ["held"]);
    // Switched back on, the same held operation executes with no fresh review.
    await grant(a, true);
    const restored = await a.execute(op);
    assert.equal(restored.state, "confirmed", JSON.stringify(restored));
    await settled(a, restored.receipt);
  }));

  it("the payer's reservation lapses before execute: refused, with nothing written", async () => {
    const a = await r.appointment(), op = randomUUID();
    a.shorten(1.5);
    assert.equal(await a.attest(op), "recorded");
    assert.equal(await a.reserve(op), "held");
    await new Promise((done) => setTimeout(done, 1700));
    assert.deepEqual(await a.execute(op), { raised: "fresh_payer_approval_required" });
    const d = await settled(a, null);
    assert.deepEqual([d.status, d.operations.map((o) => o.state)], ["requested", ["held"]]);
    // Current behaviour, pinned (decision 2 in the README): the lapsed reservation stays held and
    // excludes the traveler's own confirmation until its coordinator fences it.
    assert.deepEqual(await a.quote(r.service, a.traveler, "confirm", 0), { raised: "coordinator_reservation_active" });
    assert.equal((await a.action(op, "fence")).state, "no_effect");
    const own = await a.quote(r.service, a.traveler, "confirm", 0);
    assert.deepEqual([own.replayed, own.receipt?.action, own.receipt?.offerId], [false, "confirm", a.booking], JSON.stringify(own));
    const end = await a.durable();
    assert.deepEqual([end.status, end.confirmations, end.operations.map((o) => [o.state, o.receipt]), end.charges, end.notices, end.events],
      ["scheduled", [own.receipt], [["no_effect", null]], 0, 1, 1]);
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

  /** The caller's session is ended by the server while execute waits at `seam`, with that much written and nothing committed. */
  const killedInside = (seam: string) => async (a: Appointment, op: string) => {
    const x = await w.session(), stop = await w.hold(seam);
    const execute = a.execute(op, x);
    await w.waitingOnLock(x.pid);
    await w.kill(x.pid);
    await stop.release();
    assert.match(String(((await execute) as Json).raised), /terminat|Connection/i);
  };

  it("the session is killed inside execute, before or after the operation row is marked confirmed: nothing survives, and the retry confirms once", async () => {
    for (const [where, seam] of [["confirmation written, operation not yet marked", AFTER_CONFIRM_WRITES], ["after execute's last write", AFTER_OPERATION_CONFIRMED]] as const) {
      const { a, op } = await held();
      await killedInside(seam)(a, op);
      const d = await settled(a, null);
      assert.deepEqual([d.status, d.generation, d.operations.map((o) => [o.state, o.receipt])], ["requested", 0, [["held", null]]], where);
      const done = await a.execute(op, await w.session());
      assert.equal(done.state, "confirmed", `${where} ${JSON.stringify(done)}`);
      await settled(a, done.receipt);
    }
  });

  it("every interruption leaves a durable state the caller's retry finishes from", async () => {
    type Step = "attest" | "reserve" | "execute" | "project";
    const steps: Step[] = ["attest", "reserve", "execute", "project"];
    /** The statement commits and the session that sent it is ended before it answers. */
    const lost = async (statement: [string, unknown[]]) => w.replyLost(await w.session(), ...statement);
    const points: Array<{ at: string; cut: (a: Appointment, op: string) => Promise<unknown>; left: [status: string, operation: string | null, receipt: boolean, calendar: number] }> = [
      { at: "B0 before the payer attests", cut: async () => {}, left: ["requested", null, false, 0] },
      { at: "B1 attestation committed, reply lost to a dead connection", cut: (a, op) => lost(a.statement.attest(op)), left: ["requested", null, false, 0] },
      { at: "B2 reserve committed, reply lost to a dead connection", cut: async (a, op) => { await a.attest(op); await lost(a.statement.reserve(op)); }, left: ["requested", "held", false, 0] },
      { at: "B3a session killed inside execute, confirmation written, operation not yet marked",
        cut: async (a, op) => { await a.attest(op); await a.reserve(op); await killedInside(AFTER_CONFIRM_WRITES)(a, op); }, left: ["requested", "held", false, 0] },
      { at: "B3b session killed inside execute after its last write",
        cut: async (a, op) => { await a.attest(op); await a.reserve(op); await killedInside(AFTER_OPERATION_CONFIRMED)(a, op); }, left: ["requested", "held", false, 0] },
      { at: "B4 execute committed, reply lost to a dead connection",
        cut: async (a, op) => { await a.attest(op); await a.reserve(op); await lost(a.statement.action(op, "execute", await a.proof(r.service))); }, left: ["scheduled", "confirmed", true, 0] },
      { at: "B5 trip entry applied, reply lost to a dead connection",
        cut: async (a, op) => { await a.attest(op); await a.reserve(op); await a.execute(op); await lost(a.statement.project()); }, left: ["scheduled", "confirmed", true, 1] },
    ];
    for (const p of points) {
      const a = await r.appointment(), op = randomUUID();
      await p.cut(a, op);
      const d = await a.durable();
      const receipt = (d.operations[0]?.receipt ?? null) as Json | null;
      assert.deepEqual([d.status, d.operations[0]?.state ?? null, receipt !== null, d.calendar], p.left, p.at);
      await settled(a, receipt);
      console.log(`# buddy interruption | ${p.at} | appointment ${d.status} | payer attestation ${d.attestations ? "recorded" : "none"} | operation ${d.operations[0]?.state ?? "absent"} | receipt ${receipt ? "operation + confirmation" : "none"} | trip entry ${d.calendar}`);

      // The caller comes back on a new session. It reads first, then repeats every call from the top with the same operation.
      const retry = await w.session();
      const run = async (step: Step) => step === "attest" ? a.attest(op, retry) : step === "reserve" ? a.reserve(op, retry) : step === "execute" ? a.execute(op, retry) : a.project(retry);
      const read = await a.reconcile(op, retry);
      assert.equal(read.state, p.left[1] ?? "unknown", p.at);
      if (receipt) assert.deepEqual(read.receipt, receipt, p.at);
      const answers = {} as Record<Step, any>;
      for (const step of steps) answers[step] = await run(step);
      assert.equal(answers.execute.state, "confirmed", `${p.at} ${JSON.stringify(answers)}`);
      if (receipt) assert.deepEqual(answers.execute.receipt, receipt, p.at);
      const end = await settled(a, answers.execute.receipt);
      assert.deepEqual([end.status, end.generation, end.calendar, end.attestations], ["scheduled", 1, 1, 1], p.at);
      assert.equal(await a.project(retry), "idle", p.at);
    }
  });

  it("after the buddy releases and a replacement is offered, the earlier approval confirms nothing", async () => {
    const { a, op } = await held();
    const done = await a.execute(op);
    assert.equal(done.state, "confirmed");
    assert.equal(await a.project(), "applied");
    const released = await a.quote(r.service, a.providers[0]!, "release", 1);
    assert.equal(released.receipt?.action, "release", JSON.stringify(released));
    // The traveler's one trip entry is marked as needing a replacement. It is not removed and not doubled.
    assert.equal(await a.project(), "applied");
    assert.deepEqual((await a.durable()).entries, [{ title: "Buddy replacement needed", status: "tentative" }]);
    assert.equal(await a.project(), "idle");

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
    let replacement = await a.durable(next);
    assert.deepEqual([replacement.status, replacement.operations, replacement.confirmations, replacement.charges], ["requested", [], [], 0]);
    let original = await a.durable();
    assert.deepEqual([original.confirmations, original.operations.map((o) => o.state), original.charges], [[done.receipt], ["confirmed"], 0]);

    // Only an approval given for the replacement confirms it: its own review, attestation and operation.
    const again = randomUUID(), own = { booking: next, review: fresh.review, effect: `effect-${next}`, reservation: `hold-${next}`, approval: `approval-${next}` };
    assert.equal(await a.attest(again, r.service, own), "recorded");
    assert.equal(await a.reserve(again, r.service, own), "held");
    const second = await a.execute(again, r.service, { booking: next, buddy: 1 });
    assert.equal(second.state, "confirmed", JSON.stringify(second));
    assert.deepEqual([second.receipt.offerId, second.receipt.action, second.receipt.buddyId], [next, "confirm", a.buddies[1]]);
    assert.deepEqual(await a.execute(again, r.service, { booking: next, buddy: 1 }), second);
    // The same trip entry becomes the replacement's appointment. One entry, one live confirmation per offer.
    assert.equal(await a.project(), "applied");
    assert.equal(await a.project(), "idle");
    replacement = await a.durable(next);
    original = await a.durable();
    assert.deepEqual([replacement.status, replacement.confirmations, replacement.operations.map((o) => [o.state, o.receipt]), replacement.charges, replacement.entries],
      ["scheduled", [second.receipt], [["confirmed", second.receipt]], 0, [{ title: "Buddy appointment", status: "confirmed" }]]);
    assert.deepEqual([original.status, original.confirmations, original.operations.map((o) => o.state), original.charges, original.calendar],
      ["cancelled_by_buddy", [done.receipt], ["confirmed"], 0, 1]);
  });

  it("the traveler cancels while execute waits: nothing is confirmed, and the reservation can only be fenced", async () => {
    const { a, op } = await held();
    const traveler = await w.session(), x = await w.session();
    await traveler.all("BEGIN");
    assert.equal(await a.cancel(traveler), 1);
    const execute = a.execute(op, x);
    await w.waitingOnLock(x.pid);
    await traveler.all("COMMIT");
    assert.deepEqual(await execute, { raised: "fresh_payer_approval_required" });
    assert.deepEqual(await a.execute(op), { raised: "fresh_payer_approval_required" });
    let d = await settled(a, null);
    assert.deepEqual([d.status, d.operations.map((o) => o.state)], ["cancelled_by_traveler", ["held"]]);
    const fenced = await a.action(op, "fence");
    assert.deepEqual([fenced.state, fenced.receipt, fenced.currentStatus], ["no_effect", null, "cancelled_by_traveler"]);
    d = await settled(a, null);
    assert.deepEqual(d.operations.map((o) => o.state), ["no_effect"]);
  });

  it("the traveler's cancellation arrives behind a running execute: the confirmation is recorded once, then cancelled, and no trip entry appears", async () => {
    const { a, op } = await held();
    const traveler = await w.session(), x = await w.session();
    const stop = await w.hold(AFTER_OPERATION_CONFIRMED);
    const execute = a.execute(op, x);
    await w.waitingOnLock(x.pid);
    const cancel = a.cancel(traveler);
    await w.waitingTogether(x.pid, traveler.pid);
    await stop.release();
    const done = await execute;
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    assert.equal(await cancel, 1, "the cancellation applies to the appointment as confirmed");
    // The receipt is kept as the record of what happened. Every read says it is no longer current.
    for (const replay of [await a.execute(op), await a.action(op, "read"), await a.action(op, "fence"), await a.reconcile(op)])
      assert.deepEqual([replay.state, replay.receipt, replay.currentlyActive, replay.currentStatus], ["confirmed", done.receipt, false, "cancelled_by_traveler"]);
    assert.equal(await a.project(), "released_before_projection");
    const d = await a.durable();
    assert.deepEqual([d.status, d.confirmations, d.entries, d.charges], ["cancelled_by_traveler", [done.receipt], [], 0]);
  });

  it("a charge cannot land on a held reservation; once confirmed, only the attested amount is accepted, once per key and attempt", async () => {
    const { a, op } = await held();
    assert.deepEqual(await a.charge(`early-${op}`), { raised: "appointment_payment_review_required" });
    const done = await a.execute(op);
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    assert.deepEqual(await a.charge(`more-${op}`, r.service, 500), { raised: "fresh_payer_approval_required" }, "an amount the payer did not attest");
    assert.equal(await a.charge(`exact-${op}`), "charged");
    // Each names one broken rule only: which of two broken indexes PostgreSQL reports depends on the order they were built in.
    assert.match(String(((await a.charge(`exact-${op}`, r.service, 0, 2)) as Json).raised), /rbbp_key_once/, "the same key again, as another attempt");
    assert.match(String(((await a.charge(`other-${op}`)) as Json).raised), /rbbp_attempt_once/, "the same attempt again, with another key");
    let d = await a.durable();
    assert.deepEqual([d.charges, d.confirmations], [1, [done.receipt]]);
    const read = await a.reconcile(op);
    assert.deepEqual([read.receipt, read.attempts.map((x: Json) => [x.state, x.capturedMinor])], [done.receipt, [["succeeded", 4000]]]);
    // CURRENT BEHAVIOUR at the database layer, asserted so that a change shows: the table's guards check each
    // charge's amount, key and attempt number, not how many attempts capture the amount. A second captured attempt
    // with a new key and attempt number is stored. Rent-a-Buddy checkout is what refuses it, before any row is
    // written (services/payments/bookingPayments/checkout.ts, 17bb5c3d4); the confirmation is unchanged either way.
    assert.equal(await a.charge(`attempt2-${op}`, r.service, 0, 2), "charged");
    d = await a.durable();
    assert.deepEqual([d.charges, d.confirmations], [2, [done.receipt]]);
    assert.deepEqual((await a.reconcile(op)).attempts.map((x: Json) => [x.state, x.capturedMinor]), [["succeeded", 4000], ["succeeded", 4000]]);
    // A replacement cannot be offered over an unreconciled charge.
    assert.equal((await a.quote(r.service, a.providers[0]!, "release", 1)).receipt?.action, "release");
    await assert.rejects(a.offer(randomUUID(), 1, { booking: a.booking, quote: 1, generation: 2 }), /prior_payment_reconciliation_required/);
    d = await a.durable();
    assert.deepEqual(d.confirmations, [done.receipt]);
  });

  it("a charge racing the reservation is refused in either order: an appointment that is not confirmed takes no charge", async () => {
    for (const first of ["reserve", "charge"] as const) {
      const a = await r.appointment(), op = randomUUID();
      assert.equal(await a.attest(op), "recorded");
      const x = await w.session(), y = await w.session();
      const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
      let reserve: Promise<unknown>, charge: Promise<unknown>;
      if (first === "reserve") { reserve = a.reserve(op, x); await w.waitingOnLock(x.pid); charge = a.charge(`race-${op}`, y); await w.waitingTogether(x.pid, y.pid); }
      else { charge = a.charge(`race-${op}`, y); await w.waitingOnLock(y.pid); reserve = a.reserve(op, x); await w.waitingTogether(y.pid, x.pid); }
      await row.release();
      assert.deepEqual([await reserve, await charge], ["held", { raised: "appointment_payment_review_required" }], `${first} arrives first`);
      const d = await settled(a, null);
      assert.deepEqual([d.charges, d.operations.map((o) => o.state), d.status], [0, ["held"], "requested"], first);
    }
  });

  it("a charge racing execute waits for it: accepted once after the confirmation, refused if execute dies", async () => {
    const { a, op } = await held();
    const x = await w.session(), y = await w.session();
    let stop = await w.hold(AFTER_OPERATION_CONFIRMED);
    const execute = a.execute(op, x);
    await w.waitingOnLock(x.pid);
    const charge = a.charge(`race-${op}`, y);
    await w.waitingTogether(x.pid, y.pid);
    assert.equal((await a.durable()).charges, 0, "nothing is visible while both wait");
    await stop.release();
    const done = await execute;
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    assert.equal(await charge, "charged");
    const d = await a.durable();
    assert.deepEqual([d.charges, d.confirmations, d.operations.map((o) => o.state)], [1, [done.receipt], ["confirmed"]]);

    const { a: b, op: other } = await held();
    const dying = await w.session(), z = await w.session();
    stop = await w.hold(AFTER_OPERATION_CONFIRMED);
    const doomed = b.execute(other, dying);
    await w.waitingOnLock(dying.pid);
    const refused = b.charge(`race-${other}`, z);
    await w.waitingTogether(dying.pid, z.pid);
    await w.kill(dying.pid);
    await stop.release();
    assert.match(String(((await doomed) as Json).raised), /terminat|Connection/i);
    assert.deepEqual(await refused, { raised: "appointment_payment_review_required" });
    const e = await settled(b, null);
    assert.deepEqual([e.charges, e.operations.map((o) => o.state)], [0, ["held"]]);
  });


  it("a buddy's answer to an unquoted request and the traveler's cancellation that cross: the cancellation stands, in both orders", async () => {
    // rab_answer_open_request acts on a request the traveler stored earlier. The traveler's only withdrawal of it
    // is the cancel route's compare-and-set update, which is the statement used here.
    const a = await r.appointment();
    {
      // The cancellation is first and not yet committed: the answer waits for it, then finds nothing to answer.
      const q = await a.unquoted(), traveler = await w.session(), buddy = await w.session();
      await traveler.all("BEGIN");
      assert.equal(await q.cancel(traveler), 1);
      const answer = q.answer(buddy);
      await w.waitingOnLock(buddy.pid);
      assert.equal(await q.status(), "requested", "nothing is visible while the cancellation is open");
      await traveler.all("COMMIT");
      assert.deepEqual(await answer, { outcome: "invalid_transition", status: "cancelled_by_traveler" });
      assert.deepEqual(await q.row(), { status: "cancelled_by_traveler", confirmed: false, cancelled: true });
      assert.deepEqual(await q.answer(), { outcome: "invalid_transition", status: "cancelled_by_traveler" }, "and again");
    }
    {
      // The answer is first and has scheduled the request, not yet committed: the cancellation waits behind it.
      const q = await a.unquoted(), traveler = await w.session(), buddy = await w.session();
      const key = await w.hold(AFTER_ANSWER_SCHEDULES);
      const answer = q.answer(buddy);
      await w.waitingOnLock(buddy.pid);
      const cancel = q.cancel(traveler);
      await w.waitingTogether(buddy.pid, traveler.pid);
      assert.equal(await q.status(), "requested", "nothing is visible while both wait");
      await key.release();
      assert.equal(((await answer) as Json).outcome, "ok");
      // The buddy is told the request was accepted. The cancellation then applies to the scheduled booking, as it would a minute later.
      assert.equal(await cancel, 1);
      assert.deepEqual(await q.row(), { status: "cancelled_by_traveler", confirmed: true, cancelled: true });
      assert.deepEqual(await q.answer(), { outcome: "invalid_transition", status: "cancelled_by_traveler" }, "a late answer cannot bring it back");
    }
    // Neither request touched the appointment the coordinator holds, the trip or anyone's calendar.
    const d = await a.durable();
    assert.deepEqual([d.status, d.confirmations, d.entries, d.calendar, d.charges], ["requested", [], [], 0, 0]);
  });

  it("through the mounted route and one real sweeper pass: one confirmation, one trip entry, the same receipt on replay, one push attempted and refused at the process boundary", async () => {
    const a = await r.appointment(), op = randomUUID(), api = await r.api();
    const path = `/rent-a-buddy/coordination/${a.booking}`;
    const reservation = { operation: op, effect: a.terms.effect, review: a.reviewed, reservation: a.terms.reservation, approval: a.terms.approval,
      amountMinor: a.terms.amount, currency: "USD", validUntil: a.validUntil() };
    await a.open();
    try {
      // Someone who is not this traveler's coordinator gets nothing from the route.
      assert.deepEqual(await api.post(a.providers[1]!, path, { action: "review" }), { status: 403, body: { error: "source_not_authorized" } });
      const reviewed = await api.post(a.coordinator, path, { action: "review" });
      assert.deepEqual([reviewed.status, reviewed.body?.review], [200, a.reviewed], "the route shows the coordinator the scope the fixture reviewed");
      assert.deepEqual(await api.post(a.treasury, `${path}/payer-reservation`, { ...reservation, coordinator: a.coordinator, payer: a.traveler, collectionOwner: "rab_booking_payments" }),
        { status: 200, body: "recorded" });
      assert.deepEqual(await api.post(a.coordinator, path, { action: "reserve", ...reservation }), { status: 200, body: "held" });
      // A sweeper pass over a held reservation writes nothing.
      assert.equal((await api.tick()).ran, true);
      let d = await a.durable();
      assert.deepEqual([d.status, d.operations.map((o) => o.state), d.confirmations, d.entries, d.calendar], ["requested", ["held"], [], [], 0]);

      // The buddy has one registered device and push is switched on, so the confirmation's notice does try to leave.
      await w.root.all("INSERT INTO public.feature_flags(flag,enabled) VALUES ('push_notifications_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
      await w.root.all("INSERT INTO public.notification_devices(user_id,push_token) VALUES ($1,'ExponentPushToken[fixture-not-a-device]')", [a.providers[0]]);
      const pushes = () => w.root.all<Json>("SELECT status, error_message FROM public.notification_delivery_attempts WHERE user_id=$1 AND channel='push'", [a.providers[0]]);
      assert.deepEqual([(await api.report()).outside, await pushes()], [[], []], "nothing has tried to leave before the confirmation");
      // Execute: the route reads the operation, recomputes the proof from current inventory and asks the owner.
      const done = await api.post(a.coordinator, path, { action: "execute", operation: op });
      // Exactly one push was attempted, for the buddy's confirmation notice. The process refused it at its boundary;
      // production records that as a transient failure, requests a retry and queues one.
      const PUSH = "https://exp.host/--/api/v2/push/send", queued = [{ status: "pending", error_message: "transient failure — retry requested" }];
      assert.deepEqual([(await api.report()).outside, await pushes()], [[PUSH], queued]);
      assert.equal(await w.root.one("SELECT count(*)::int FROM public.push_retry_queue WHERE user_id=$1", [a.providers[0]]), 1);
      d = await a.durable();
      assert.deepEqual([d.status, d.confirmations, d.operations.map((o) => o.state), d.entries], ["scheduled", [done.body!.receipt], ["confirmed"], []],
        "confirmed, and the trip entry is the sweeper's to write");
      const noticed = d.notices;

      // The production sweeper, started and stopped as the server does. Its pass writes the trip entry.
      const pass = await api.tick();
      assert.deepEqual([pass.ran, pass.status.consecutiveFailures], [true, 0], JSON.stringify(pass));
      d = await a.durable();
      assert.deepEqual([d.entries, d.calendar, d.projections], [[{ title: "Buddy appointment", status: "confirmed" }], 1, 1]);

      // Replays: the route again, the sweeper again, the owner called directly. One of everything.
      const again = await api.post(a.coordinator, path, { action: "execute", operation: op });
      assert.deepEqual([again.status, again.body], [200, done.body], "the replay is answered from the stored receipt");
      assert.equal((await api.tick()).ran, true);
      assert.equal((await a.execute(op)).receipt?.recordedAt, done.body!.receipt.recordedAt);
      const other = await api.post(a.coordinator, path, { action: "execute", operation: randomUUID() });
      assert.deepEqual([other.status, other.body?.state], [200, "unknown"], "an operation nobody reserved confirms nothing");
      d = await a.durable();
      assert.deepEqual([d.status, d.confirmations, d.entries, d.calendar, d.projections, d.notices, d.charges],
        ["scheduled", [done.body!.receipt], [{ title: "Buddy appointment", status: "confirmed" }], 1, 1, noticed, 0]);

      // The replays and the second pass attempted no further push. Apart from that one refused push the process reached
      // only the loopback database bridge; the one refused database call is the stranger's review above.
      assert.deepEqual(await pushes(), queued);
      assert.equal(await w.root.one("SELECT count(*)::int FROM public.push_retry_queue WHERE user_id=$1", [a.providers[0]]), 1);
      assert.deepEqual(await api.report(), { outside: [PUSH], unmodelled: [], failed: ["POST /rest/v1/rpc/rab_owner_review :: P0001 source_not_authorized"] });
    } finally {
      await a.close();
      await w.root.all("UPDATE public.feature_flags SET enabled=false WHERE flag='push_notifications_enabled'");
    }
  });
});
