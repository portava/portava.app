import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { AFTER_CONFIRM_WRITES, buddyWorld, type Appointment, type BuddyWorld } from "./bookingOwnerBuddyWorld.ts";
import { age, coordinatorPermission } from "./bookingDecisionsWorld.ts";
import { migration, rollback } from "./proposalFixtures.ts";

type Json = Record<string, any>;

describe("4433: the release of Buddy reservations in an isolated clone", { skip: !HAVE_DB }, () => {
  let w: World, r: BuddyWorld;
  before(async () => {
    w = await bookingOwnerWorld("release_buddy");
    r = await buddyWorld(w);
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { try { await r?.stopApi(); } finally { await w?.close(); } });

  /** An appointment with an attested reservation the coordinator holds. */
  async function held(validSeconds?: number) {
    const a = await r.appointment(), op = randomUUID();
    if (validSeconds) a.shorten(validSeconds);
    assert.equal(await a.attest(op), "recorded");
    assert.equal(await a.reserve(op), "held");
    return { a, op };
  }
  async function confirmed() {
    const { a, op } = await held();
    const done = await a.execute(op);
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    return { a, op, done };
  }
  /** Nothing was confirmed for this appointment. */
  async function unconfirmed(a: Appointment) {
    const d = await a.durable();
    assert.deepEqual([d.confirmations, d.notices, d.events, d.charges, d.calendar], [[], 0, 0, 0, 0]);
    assert.notEqual(d.status, "scheduled");
    return d;
  }

  /**
   * What decision 2 asks once consent is withdrawn: the unused reservation is released at once. No coordinator call
   * is made and no time passes; the traveler's own confirmation goes through and is the only one.
   */
  async function releasedAtOnce(a: Appointment, what: string) {
    const own = await a.quote(r.service, a.traveler, "confirm", 0);
    assert.equal(own.raised, undefined, `DECISION 2: ${what}, and the unused reservation still excludes the traveler (${own.raised})`);
    const d = await a.durable();
    assert.deepEqual([d.status, d.confirmations, d.operations.map((o) => [o.state, o.receipt]), d.charges, d.notices, d.events],
      ["scheduled", [own.receipt], [["no_effect", null]], 0, 1, 1], `DECISION 2: ${what}, and the reservation was not released`);
    return own;
  }
  /** The switch on a session of its own, so that a rule which makes it wait is reported, not waited for. */
  async function permission(a: Appointment, enabled: boolean) {
    const admin = await w.session("owner");
    await admin.all("SET lock_timeout='5s'");
    await admin.all("UPDATE public.rab_source_contracts SET enabled=$2 WHERE kind='coordinator' AND subject=$1", [a.traveler, enabled]);
  }

  it("decision 2 follow-up: switching the coordinator's permission off releases the unused reservation at once, and switching it on revives nothing", async () => {
    const { a, op } = await held();
    await coordinatorPermission(w, a, false);
    assert.deepEqual(await a.execute(op), { raised: "source_not_authorized" });
    const own = await releasedAtOnce(a, "the permission is off");
    await coordinatorPermission(w, a, true);
    assert.equal((await a.execute(op)).state, "no_effect");
    assert.equal(await a.reserve(op), "no_effect");
    assert.deepEqual((await a.durable()).confirmations, [own.receipt]);
  });

  it("decision 2 follow-up: the caller dies inside execute and the permission then goes off: nothing survives and the reservation is released", async () => {
    const { a, op } = await held();
    const x = await w.session(), seam = await w.hold(AFTER_CONFIRM_WRITES);
    const execute = a.execute(op, x);
    await w.waitingOnLock(x.pid);
    await w.kill(x.pid);
    await seam.release();
    assert.match(String(((await execute) as Json).raised), /terminat|Connection/i);
    assert.deepEqual((await unconfirmed(a)).operations.map((o) => o.state), ["held"], "nothing the dead caller wrote survives");
    await coordinatorPermission(w, a, false);
    assert.deepEqual(await a.execute(op), { raised: "source_not_authorized" });
    await releasedAtOnce(a, "the caller died and the permission went off");
  });

  it("decision 2 follow-up: the permission goes off while execute waits: nothing is confirmed and the reservation is released", async () => {
    const { a, op } = await held();
    const x = await w.session(), proof = await a.proof(r.service);
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const execute = a.action(op, "execute", x, proof);
    await w.waitingOnLock(x.pid);
    await permission(a, false);
    await row.release();
    assert.deepEqual(await execute, { raised: "source_not_authorized" });
    assert.deepEqual((await unconfirmed(a)).operations.map((o) => o.state).filter((state) => state === "confirmed"), []);
    await releasedAtOnce(a, "the permission went off while execute waited");
  });

  it("decision 2: a reservation whose attestation lapsed stops excluding the traveler after ten minutes", async () => {
    const { a, op } = await held(30);
    // The reservation and the payer's attestation of it are the same age.
    const older = async (seconds: number) => {
      await age(w, "rab_owner_operations", "id=$1", [op], seconds);
      await age(w, "rab_payer_reservations", "operation=$1", [op], seconds);
    };
    // The attestation lapsed 9 minutes 50 seconds ago. The reservation cannot execute, and it still stands.
    await older(30 + 590);
    assert.deepEqual(await a.execute(op), { raised: "fresh_payer_approval_required" });
    assert.deepEqual(await a.quote(r.service, a.traveler, "confirm", 0), { raised: "coordinator_reservation_active" }, "inside ten minutes the reservation still stands");
    assert.deepEqual((await unconfirmed(a)).operations.map((o) => o.state), ["held"]);

    // Twenty seconds on, the ten minutes are over. No coordinator call is made.
    await older(20);
    const own = await a.quote(r.service, a.traveler, "confirm", 0);
    assert.equal(own.raised, undefined, `DECISION 2: ten minutes after the reservation became unexecutable it still excludes the traveler (${own.raised})`);
    assert.deepEqual([own.replayed, own.receipt?.action, own.receipt?.offerId], [false, "confirm", a.booking]);
    const d = await a.durable();
    assert.deepEqual([d.status, d.confirmations, d.operations.map((o) => [o.state, o.receipt]), d.charges, d.notices, d.events],
      ["scheduled", [own.receipt], [["no_effect", null]], 0, 1, 1], "DECISION 2: the released reservation reads no_effect and the traveler's confirmation is the only one");
    // The fixture moved both stored deadlines. An exact replay must send the
    // same shifted deadline. A different deadline still conflicts with this key.
    assert.equal((await a.execute(op)).state, "no_effect");
    const until = await w.root.one<string>("SELECT valid_until::text FROM public.rab_owner_operations WHERE id=$1", [op]);
    assert.equal(await a.reserve(op, r.service, { until }), "no_effect");
    assert.deepEqual(await a.reserve(op), { raised: "operation_key_conflict" });
    assert.deepEqual((await a.durable()).confirmations, [own.receipt]);
  });

  it("decision 3: an operation held across an interruption of the coordinator's permission never executes", async () => {
    const { a, op } = await held();
    await coordinatorPermission(w, a, false);
    assert.deepEqual(await a.execute(op), { raised: "source_not_authorized" });
    await coordinatorPermission(w, a, true);
    for (let replay = 0; replay < 2; replay++) {
      const late = await a.execute(op);
      assert.notEqual(late.state, "confirmed", "DECISION 3: an operation held across an interruption executed with no fresh review");
    }
    await unconfirmed(a);
  });

  it("decision 3: an execute already waiting when the permission goes off and comes back does not confirm", async () => {
    const { a, op } = await held();
    const x = await w.session(), proof = await a.proof(r.service);
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    // The route's first read has passed. The locked execute waits for the appointment.
    const execute = a.action(op, "execute", x, proof);
    await w.waitingOnLock(x.pid);
    for (const enabled of [false, true]) await permission(a, enabled);
    await row.release();
    const late = await execute;
    assert.notEqual(late.state, "confirmed", "DECISION 3: an execute that waited through an interruption confirmed with no fresh review");
    await unconfirmed(a);
  });

  it("decision 3: after the interruption a fresh review confirms once, and the earlier operation stays without effect", async () => {
    const { a, op } = await held();
    await coordinatorPermission(w, a, false);
    await coordinatorPermission(w, a, true);
    const fresh = randomUUID(), again = { effect: `fresh-${a.booking}`, reservation: `fresh-hold-${a.booking}`, approval: `fresh-approval-${a.booking}` };
    assert.equal(await a.attest(fresh, r.service, again), "recorded");
    const reserved = await a.reserve(fresh, r.service, again);
    assert.equal(reserved, "held", `DECISION 3: after the interruption the fresh review could not be reserved (${JSON.stringify(reserved)})`);
    const proof = await a.proof(r.service);
    const done = await a.action(fresh, "execute", r.service, proof);
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    assert.deepEqual(await a.action(fresh, "execute", r.service, proof), done);
    assert.notEqual((await a.execute(op)).state, "confirmed");
    const d = await a.durable();
    assert.deepEqual([d.status, d.confirmations, d.charges, d.notices, d.events, Object.fromEntries(d.operations.map((o) => [o.id, o.state]))],
      ["scheduled", [done.receipt], 0, 1, 1, { [op]: "no_effect", [fresh]: "confirmed" }]);
  });
  it("CONTROL: before 4433 an interruption is forgotten, and the installation ends only what has no permission then", async () => {
    await w.root.all(rollback(4433));
    const revived = await held(), off = await held(), live = await held();
    for (const x of [revived, off]) await coordinatorPermission(w, x.a, false);
    await coordinatorPermission(w, revived.a, true);
    assert.equal((await revived.a.execute(revived.op)).state, "confirmed", "the operation held across the interruption executes");
    const states = async () => [await w.root.one("SELECT state FROM public.rab_owner_operations WHERE id=$1", [off.op]), await w.root.one("SELECT state FROM public.rab_owner_operations WHERE id=$1", [live.op])];
    assert.deepEqual(await states(), ["held", "held"]);
    await w.root.all(migration(4433));
    assert.deepEqual(await states(), ["no_effect", "held"]);
    await coordinatorPermission(w, off.a, true);
    assert.notEqual((await off.a.execute(off.op)).state, "confirmed");
    assert.equal((await live.a.execute(live.op)).state, "confirmed");
    await assert.rejects(w.root.all(migration(4433)), /4433 is installed here/);
    await w.root.all("ROLLBACK");
  });

  it("a Buddy withdrawal ends the unused hold without another coordinator call", async () => {
    const { a, op } = await held();
    const withdrawn = await a.quote(r.service, a.providers[0]!, "withdraw", 0);
    assert.equal(withdrawn.receipt?.action, "withdraw");
    assert.deepEqual((await unconfirmed(a)).operations.map(o => o.state), ["no_effect"]);
    assert.equal((await a.execute(op)).state, "no_effect");
  });
});
