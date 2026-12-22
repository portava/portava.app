/**
 * The owner's decisions of 2026-12-22: the decided outcomes that the installed
 * database does not have yet.
 *
 * EVERY TEST IN THIS FILE IS EXPECTED TO FAIL until the migration for its
 * decision is installed. The file lives on its own branch for that reason and
 * is not evidence that anything is deployed. Each test first asserts its own
 * setup, with ordinary messages, and then the decided outcome, whose message
 * starts with "DECISION n" (or "DECISION CO-HOST"). A run in which only those messages fail shows the
 * gap and nothing else.
 *
 * The tests call only what exists today. They age a row by moving every
 * timestamp it carries, and they run no sweeper: a rule that needs a
 * background pass to take effect needs that pass added here.
 * docs/qualification/booking-recovery/owner-decisions-20261222.md says what
 * each decision is missing.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { AFTER_CONFIRM_WRITES, buddyWorld, type Appointment, type BuddyWorld } from "./bookingOwnerBuddyWorld.ts";
import { age, attempts, coordinatorPermission } from "./bookingDecisionsWorld.ts";

type Json = Record<string, any>;
const MINUTE = 60;

describe("owner decisions of 2026-12-22, Roam: not in the database yet", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld;
  before(async () => { w = await bookingOwnerWorld("pending_roam"); r = await roamWorld(w); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const dispatch = async (s: Stop) => (await r.worker(s)).run();
  const older = (s: Stop, seconds: number) => age(w, "roam_core_jobs", "operation=$1", [s.operation], seconds);

  /** What decision 4 asks of a job that ran out: nothing was requested, it no longer waits, and approving again gives a new operation that requests once. */
  async function expired(s: Stop, result: string) {
    assert.equal(await s.request(), null, "DECISION 4: a job enqueued more than 15 minutes ago made a request");
    assert.notEqual(result, "submitted");
    let d = await s.durable();
    assert.deepEqual([d.parties, d.linkReceipt], [[], null]);
    assert.ok(d.jobs.every((j) => !["queued", "submitted"].includes(j.state)), `DECISION 4: the job that ran out is still ${d.jobs.map((j) => j.state)}`);
    assert.deepEqual([...d.consented].sort(), [...s.people].sort(), "the members' approvals are not what ran out");
    assert.equal(await dispatch(s), "idle");
    const fresh = await s.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, s.operation, "DECISION 4: approving again gave the job that ran out back");
    assert.equal(await dispatch(s), "submitted");
    assert.equal(await dispatch(s), "idle");
    d = await s.durable();
    assert.deepEqual([d.requests.filter((q) => q.action === "request").length, d.parties.length, d.linkReceipt?.outcome], [1, 1, "pending"]);
  }

  it("decision 4: a queued job older than 15 minutes requests nothing and needs fresh approval", async () => {
    const inside = await r.stop(), outside = await r.stop();
    await older(inside, 14 * MINUTE);
    await older(outside, 16 * MINUTE);
    assert.deepEqual((await outside.durable()).jobs.map((j) => [j.state, j.leased]), [["queued", false]]);
    // The boundary: a job fourteen minutes old is dispatched as usual.
    assert.equal(await dispatch(inside), "submitted");
    assert.equal((await inside.request())?.outcome.outcome, "pending");
    await expired(outside, await dispatch(outside));
  });

  it("decision 2 follow-up: a permission removed and restored exactly as it was does not revive the earlier job", async () => {
    const s = await r.stop();
    // The trip's coordinator is taken away and put back with the same holder and the same end. Nobody looked in between.
    const grant = await w.root.all<Json>("DELETE FROM public.roam_trip_coordinators WHERE trip=$1 RETURNING principal, expires_at::text AS until", [s.trip]);
    assert.deepEqual(grant.map((g) => g.principal), [s.principal]);
    await w.root.all("INSERT INTO public.roam_trip_coordinators(trip,principal,expires_at) VALUES ($1,$2,$3::timestamptz)", [s.trip, s.principal, grant[0]!.until]);
    const outcomes: string[] = [];
    for (let n = 0; n < 4; n++) { const v = await dispatch(s); if (v === "idle") break; outcomes.push(v); }
    assert.equal(await s.request(), null, "DECISION 2: a permission that was removed and restored revived the job from before it");
    assert.ok(!outcomes.includes("submitted"));
    const d = await s.durable();
    assert.deepEqual([d.parties, d.linkReceipt], [[], null]);
    // Under the restored permission the booker hands over again: a new operation, one request.
    const fresh = await s.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, s.operation, "DECISION 2: handing over again gave the earlier job back");
    assert.equal(await dispatch(s), "submitted");
    assert.equal((await s.durable()).requests.filter((q) => q.action === "request").length, 1);
  });

  /** The co-hosts of an outing change the way they do in the product: the host invites, the invited person accepts, the host revokes. */
  function cohosts(s: Stop) {
    const id = randomUUID();
    const checkpoint = () => w.root.one<number>("SELECT checkpoint FROM public.roam_occurrences WHERE id=$1", [s.outing]);
    const invite = async (who: string, body: Json) =>
      r.service.one<Json>("SELECT public.roam_host_invites($1,$2,$3) v", [who, s.outing, JSON.stringify({ id, checkpoint: await checkpoint(), ...body })]);
    const has = (who: string) => w.root.one<boolean>("SELECT $2=ANY(cohosts) FROM public.roam_occurrences WHERE id=$1", [s.outing, who]);
    return { checkpoint, has,
      async add(who: string) {
        const handle = await w.root.one<string>("SELECT handle FROM public.profiles WHERE id=$1", [who]);
        assert.equal((await invite(s.host, { action: "invite", handle })).state, "pending");
        assert.deepEqual(await invite(who, { action: "accept" }), { state: "accepted" });
        assert.equal(await has(who), true);
      },
      async remove(who: string) {
        assert.equal((await s.hostAction("revoke_cohost", { cohostId: who, checkpoint: await checkpoint() })).outcome, "cohost_removed");
        assert.equal(await has(who), false);
      } };
  }
  /** What the co-host decision asks once the hosts changed: the earlier job requests nothing, and only everybody's new approval hands the outing over. */
  async function approvedAgain(s: Stop, earlier: string, what: string) {
    const outcomes: string[] = [];
    for (let n = 0; n < 4; n++) { const v = await dispatch(s); if (v === "idle") break; outcomes.push(v); }
    assert.equal(await s.request(), null, `DECISION CO-HOST: ${what}, and the request was made on the approval from before`);
    assert.ok(!outcomes.includes("submitted"));
    assert.deepEqual(await s.enqueue(), { error: "party_review_required" }, `DECISION CO-HOST: ${what}, and the booker could hand over on the approval from before`);
    const checkpoint = await w.root.one<number>("SELECT checkpoint FROM public.roam_occurrences WHERE id=$1", [s.outing]);
    for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint })).myConsent, true);
    const fresh = await s.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, earlier);
    assert.equal(await dispatch(s), "submitted");
    assert.equal((await s.durable()).requests.filter((q) => q.action === "request").length, 1);
  }

  it("co-host decision: a co-host who joins after the party approved ends that approval", async () => {
    const s = await r.stop();
    await cohosts(s).add(s.outsider);
    await approvedAgain(s, s.operation, "a co-host joined after the party approved");
  });

  it("co-host decision: a co-host the host removes after the party approved ends that approval", async () => {
    const s = await r.stop({ enqueue: false }), hosts = cohosts(s);
    await hosts.add(s.outsider);
    // The party approves the outing as it now is, with its co-host, and the booker hands it over.
    for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint: await hosts.checkpoint() })).myConsent, true);
    const job = await s.enqueue();
    assert.equal(job.state, "queued");
    await hosts.remove(s.outsider);
    await approvedAgain(s, job.operation, "the host removed a co-host after the party approved");
  });

  const party = async (s: Stop) => (await w.root.all<Json>(`SELECT state, (extract(epoch FROM deadline)*1000)::float8 AS until
    FROM public.roam_parties WHERE outing_id=$1 AND request_id=$2`, [s.outing, s.link]))[0]!;
  /** What the owner decided for a party already admitted when the hosts change: it confirms again, within the outing's own reconfirmation time. */
  async function reconfirming(s: Stop, what: string) {
    const now = await party(s);
    assert.equal(now.state, "reconfirm", `DECISION CO-HOST: ${what}, and the admitted party was not asked to confirm again (it is ${now.state})`);
    const seconds = await w.root.one<number>("SELECT reconfirm_seconds FROM public.roam_occurrences WHERE id=$1", [s.outing]);
    assert.ok(now.until <= Date.now() + seconds * 1000 + 1000, `the party has the outing's ${seconds} seconds to answer, not longer`);
  }

  it("co-host decision: a co-host who joins after the party was admitted makes the party confirm again", async () => {
    const s = await r.stop();
    assert.equal(await dispatch(s), "submitted");
    assert.equal((await s.approve()).outcome, "approved");
    assert.equal((await party(s)).state, "approved");
    await cohosts(s).add(s.outsider);
    await reconfirming(s, "a co-host joined after the party was admitted");
  });

  it("co-host decision: a co-host the host removes after the party was admitted makes the party confirm again", async () => {
    const s = await r.stop({ enqueue: false }), hosts = cohosts(s);
    await hosts.add(s.outsider);
    // The party approves the outing with its co-host, is handed over and is admitted.
    for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint: await hosts.checkpoint() })).myConsent, true);
    assert.equal((await s.enqueue()).state, "queued");
    assert.equal(await dispatch(s), "submitted");
    const admitted = await s.hostAction("approve", { bookerId: s.booker, requestId: s.link, party: s.people.length, checkpoint: await hosts.checkpoint() });
    assert.equal(admitted.outcome, "approved", JSON.stringify(admitted));
    assert.equal((await party(s)).state, "approved");
    await hosts.remove(s.outsider);
    await reconfirming(s, "the host removed a co-host after the party was admitted");
  });

  it("decision 4: a retry does not restart the 15 minutes", async () => {
    const s = await r.stop();
    await older(s, 10 * MINUTE);
    // A worker claims the job and dies. The claim renews the lease, not the job's age.
    await r.killedAt(s, "roam_core_claim", "after");
    assert.deepEqual((await s.durable()).jobs.map((j) => [j.state, j.leased]), [["queued", true]]);
    await older(s, 6 * MINUTE);
    await expired(s, await dispatch(s));
  });
});

describe("owner decisions of 2026-12-22, Buddy: not in the database yet", { skip: !HAVE_DB }, () => {
  let w: World, r: BuddyWorld;
  before(async () => { w = await bookingOwnerWorld("pending_buddy"); r = await buddyWorld(w); });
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
    // The coordinator's late calls find it released.
    assert.equal((await a.execute(op)).state, "no_effect");
    assert.equal(await a.reserve(op), "no_effect");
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

  it("decision 5: a second captured attempt for one checkout is refused by the database", async () => {
    const { a, op, done } = await confirmed();
    assert.equal(await a.charge(`first-${op}`), "charged");
    const second = await a.charge(`second-${op}`, r.service, 0, 2);
    assert.notEqual(second, "charged", "DECISION 5: a second captured attempt was stored for one checkout");
    assert.deepEqual(await attempts(w, a), [{ no: 1, state: "succeeded", captured: 4000 }]);
    assert.deepEqual((await a.durable()).confirmations, [done.receipt]);
  });

  it("decision 5: two captures arriving at once for one checkout leave one", async () => {
    const { a, op, done } = await confirmed();
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const one = a.charge(`one-${op}`, x, 0, 1);
    await w.waitingOnLock(x.pid);
    const two = a.charge(`two-${op}`, y, 0, 2);
    await w.waitingTogether(x.pid, y.pid);
    assert.deepEqual(await attempts(w, a), [], "nothing is stored while both wait");
    await row.release();
    const results = [await one, await two];
    assert.equal(results.filter((v) => v === "charged").length, 1, `DECISION 5: two captures at once were both stored (${JSON.stringify(results)})`);
    assert.deepEqual((await attempts(w, a)).map((t) => [t.state, t.captured]), [["succeeded", 4000]]);
    assert.deepEqual((await a.durable()).confirmations, [done.receipt]);
  });
});
