/**
 * The booking-recovery change as a whole, in one throwaway clone: the release as it is, the forward
 * change (4433 and 4434) installed over existing bookings and interrupted operations, its rollbacks, and
 * the forward change installed again. The clone is first taken back to the time before 4433.
 *
 * The steps share one database and run in order. A step that fails leaves the later ones meaningless.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { bodyOf, guardOf, md5, migration, rollback } from "./proposalFixtures.ts";
import { pause } from "./trailPairWorld.ts";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { buddyWorld, type Appointment, type BuddyWorld } from "./bookingOwnerBuddyWorld.ts";
import { reconfirmWorld, type ReconfirmWorld } from "./bookingReconfirmWorld.ts";
import { age } from "./bookingDecisionsWorld.ts";

type Json = Record<string, any>;
it("the rollback of 4434 requires the exact installed co-host review body, and brings 4283's claim back", () => {
  const body = bodyOf(migration(4434), "roam_review_changed_hosts");
  const expected = guardOf(rollback(4434));
  assert.equal(guardOf(migration(4434)), md5(bodyOf(rollback(4434), "roam_core_claim")));
  assert.equal(md5(body), expected);
  assert.notEqual(md5(body + " "), expected);
  // The co-host invitations go back to the text that 4434 asked for.
  const invites = /roam_host_invites\(uuid,uuid,jsonb\)'\)?(?:::regprocedure)?(?: AND prosecdef)? AND md5\(prosrc\)='([0-9a-f]{32})'/;
  assert.equal(invites.exec(migration(4434))![1], invites.exec(rollback(4434))![1]);
  // The handover: each file asks for the body the other one leaves.
  for (const [asks, leaves] of [[migration(4434), rollback(4434)], [rollback(4434), migration(4434)]] as const)
    assert.ok(asks.includes(`md5(prosrc)='${md5(bodyOf(leaves, "roam_core_enqueue"))}'`));
  assert.equal(bodyOf(rollback(4434), "roam_core_enqueue"), bodyOf(migration(4244), "roam_core_enqueue"));
});

const LEASED = /A worker still holds an unsent request/, UNRECORDED = /A sent request is not recorded on its job yet/;

describe("4433 and 4434: booking recovery installed, rolled back and installed again", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld, b: BuddyWorld, x: ReconfirmWorld;
  // What the steps hand to one another.
  let claimBefore: Json, admitted: Stop, staleJob: Stop, lapsed: { a: Appointment; op: string };
  before(async () => {
    w = await bookingOwnerWorld("recovery_rollback");
    await rollBack();
    r = await roamWorld(w);
    b = await buddyWorld(w);
    x = reconfirmWorld(w, r);
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { try { await b?.stopApi(); } finally { await w?.close(); } });

  const paused = async (steps: string[]) => {
    await pause(w);
    try { for (const sql of steps) await w.root.all(sql); } catch (e) { await w.root.all("ROLLBACK"); throw e; } finally { await pause(w, false); }
  };
  const forward = () => paused([migration(4433), migration(4434)]);
  const reinstallHostFunction = async () => {
    const sql = migration(4434).replace("CREATE FUNCTION public.roam_review_changed_hosts", "CREATE OR REPLACE FUNCTION public.roam_review_changed_hosts");
    const start = sql.indexOf("CREATE OR REPLACE FUNCTION public.roam_review_changed_hosts");
    const end = sql.indexOf("CREATE TRIGGER roam_review_changed_hosts", start);
    assert.ok(start >= 0 && end > start);
    await w.root.all(sql.slice(start, end));
  };
  /** Each script is its own transaction; after a refusal the session has to leave the failed one. */
  const rollBack = () => paused([rollback(4434), rollback(4433)]);
  /** Which of the forward change's objects exist, and the claim function's text and grants. */
  const installed = () => w.root.one<Json>(`SELECT jsonb_build_object(
    'functions', (SELECT count(*)::int FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('roam_review_changed_hosts','roam_close_expired_review',
      'roam_refuse_late_submission','roam_end_removed_permission','roam_end_unsubmitted','rab_expire_standalone_hold','rab_retire_cancelled_holds','rab_retire_coordinator_holds')),
    'triggers', (SELECT count(*)::int FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('roam_review_changed_hosts','roam_close_expired_review',
      'roam_refuse_late_submission','roam_end_removed_permission','rab_expire_standalone_hold','rab_retire_cancelled_holds','rab_retire_coordinator_holds')),
    'reason', EXISTS(SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='roam_core_jobs' AND column_name='unsent_reason'),
    'column', EXISTS(SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='roam_core_jobs' AND column_name='enqueued_at'))`);
  /** The functions 4434 replaces, with their grants. */
  const claim = () => w.root.one<Json>(`SELECT jsonb_object_agg(proname,jsonb_build_object('text',prosrc,'grants',proacl::text,'definer',prosecdef,'settings',proconfig::text))
    FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('roam_core_claim','roam_core_enqueue','roam_host_invites')`);
  /** A Buddy reservation the coordinator holds, whose attestation lapsed this many seconds ago. */
  async function heldAndLapsed(seconds: number) {
    const a = await b.appointment(), op = randomUUID();
    a.shorten(30);
    assert.equal(await a.attest(op), "recorded");
    assert.equal(await a.reserve(op), "held");
    await age(w, "rab_owner_operations", "id=$1", [op], 30 + seconds);
    await age(w, "rab_payer_reservations", "operation=$1", [op], 30 + seconds);
    return { a, op };
  }
  const operation = (op: string) => w.root.one<string>("SELECT state FROM public.rab_owner_operations WHERE id=$1", [op]);
  const jobs = async (s: Stop) => (await s.durable()).jobs.map((j) => j.state);

  it("1. before: the release as it is lets a co-host change, an old job and a lapsed hold pass", async () => {
    assert.deepEqual(await installed(), { functions: 0, triggers: 0, reason: false, column: false });
    claimBefore = await claim();
    // A co-host joins after the party was admitted: nothing asks the party again.
    const s = await r.stop();
    await x.admit(s);
    await x.cohosts(s).add(s.outsider);
    const f = await x.facts(s);
    assert.deepEqual([f.state, f.outingCheckpoint], ["approved", 1]);
    // A job queued sixteen minutes ago is dispatched.
    const old = await r.stop();
    await age(w, "roam_core_jobs", "operation=$1", [old.operation], 16 * 60);
    assert.equal(await x.dispatch(old), "submitted");
    // A hold that could not execute for eleven minutes still excludes the traveler.
    const hold = await heldAndLapsed(660);
    assert.deepEqual(await hold.a.quote(b.service, hold.a.traveler, "confirm", 0), { raised: "coordinator_reservation_active" });
    assert.equal(await operation(hold.op), "held");
  });

  it("2. install over existing records: an admitted party and its receipts stay, a queued job is closed for review", async () => {
    admitted = await r.stop();
    await x.admit(admitted);
    staleJob = await r.stop();
    lapsed = await heldAndLapsed(660);
    const before = await admitted.durable();
    await forward();
    assert.deepEqual(await installed(), { functions: 8, triggers: 7, reason: true, column: true });
    // Installing a second time is refused and changes nothing.
    await assert.rejects(paused([migration(4433)]), /4433 is installed here/);
    await assert.rejects(paused([migration(4434)]), /roam_core_claim is not the 4283 body/);
    const f = await x.facts(admitted), now = await admitted.durable();
    assert.deepEqual([f.state, f.outingCheckpoint, f.seats], ["approved", 1, 2]);
    assert.deepEqual([now.linkReceipt, now.requests, now.jobs], [before.linkReceipt, before.requests, before.jobs]);
    // The job that was queued has no enqueue time. It is closed, and requests nothing.
    assert.deepEqual(await jobs(staleJob), ["needs_review"]);
    assert.equal(await x.dispatch(staleJob), "idle");
    assert.equal(await staleJob.request(), null);
    // The lapsed hold is released the moment the traveler confirms for themselves.
    assert.equal((await lapsed.a.quote(b.service, lapsed.a.traveler, "confirm", 0)).raised, undefined);
    assert.equal(await operation(lapsed.op), "no_effect");
  });

  it("3. after: a co-host change makes the admitted party confirm again", async () => {
    await x.cohosts(admitted).add(admitted.outsider);
    const f = await x.facts(admitted);
    assert.deepEqual([f.state, f.outingCheckpoint, f.partyCheckpoint, f.seats], ["reconfirm", 2, 1, 2]);
    assert.equal((await admitted.action(admitted.booker, "consent", { checkpoint: 2 })).myConsent, true);
  });

  it("4. the rollback refuses while a worker holds a job, and while a dispatched job is not reconciled", async () => {
    const leased = await r.stop();
    await r.killedAt(leased, "roam_core_claim", "after");
    assert.deepEqual((await leased.durable()).jobs.map((j) => [j.state, j.leased]), [["queued", true]]);
    await assert.rejects(rollBack(), LEASED);
    assert.deepEqual(await installed(), { functions: 8, triggers: 7, reason: true, column: true });
    // Fed to plain psql, which goes on after an error, the refusal still stops everything: the script is its own transaction.
    const plain = spawnSync("psql", ["-X", "-q", "-At", w.url], { input: rollback(4434), encoding: "utf8", timeout: 60_000 });
    assert.match(plain.stderr, /Pause the Roam owner before rollback/);
    assert.deepEqual(await installed(), { functions: 8, triggers: 7, reason: true, column: true });
    // The worker is gone for good and its lease runs out. The job it held is still queued.
    await leased.leaseDue();
    // Another worker died while its request was with the admission owner: the request was made, the job does not know.
    const sent = await r.stop();
    await r.killedDuring(sent, "execute");
    assert.equal((await sent.request())?.outcome.outcome, "pending");
    await sent.leaseDue();
    assert.deepEqual(await jobs(sent), ["queued"]);
    await assert.rejects(rollBack(), UNRECORDED);
    assert.deepEqual(await installed(), { functions: 8, triggers: 7, reason: true, column: true });
    assert.deepEqual([await jobs(leased), await jobs(sent)], [["queued"], ["queued"]]);
    // One worker pass reconciles it on its receipt. Nothing is requested twice.
    assert.equal(await x.dispatch(sent), "submitted");
    assert.deepEqual(await jobs(sent), ["submitted"]);
    await x.once(sent);
    staleJob = leased;
  });

  it("5. the rollback refuses when the co-host function is not the installed one", async () => {
    await w.root.all(`CREATE OR REPLACE FUNCTION public.roam_review_changed_hosts() RETURNS trigger LANGUAGE plpgsql AS $$ /* admitted_party_reconfirmation */ BEGIN RETURN NEW; END $$`);
    await assert.rejects(rollBack(), /is not the 4434 body/);
    assert.deepEqual(await installed(), { functions: 8, triggers: 7, reason: true, column: true });
    await reinstallHostFunction();
  });

  it("6. rollback: the objects go, the claim is as it was, and nothing that ended or ran out comes back", async () => {
    const overdue = await heldAndLapsed(660), inside = await heldAndLapsed(300);
    const party = await x.facts(admitted), consented = (await admitted.durable()).consented;
    await rollBack();
    assert.deepEqual(await installed(), { functions: 0, triggers: 0, reason: false, column: false });
    assert.deepEqual(await claim(), claimBefore);
    // The job a dead worker left queued is closed for review, not handed back to the old rules.
    assert.deepEqual(await jobs(staleJob), ["needs_review"]);
    assert.equal(await x.dispatch(staleJob), "idle");
    assert.equal(await staleJob.request(), null);
    // The hold whose ten minutes had passed is released. The one inside its ten minutes still stands, as before the change.
    assert.deepEqual([await operation(overdue.op), await operation(inside.op), await operation(lapsed.op)], ["no_effect", "held", "no_effect"]);
    assert.deepEqual(await inside.a.quote(b.service, inside.a.traveler, "confirm", 0), { raised: "coordinator_reservation_active" });
    // The party that was confirming again is still confirming again, on the same deadline, with the approvals it had.
    const still = await x.facts(admitted);
    assert.deepEqual([still.state, still.outingCheckpoint, still.partyCheckpoint, still.deadline], ["reconfirm", 2, 1, party.deadline]);
    assert.deepEqual((await admitted.durable()).consented, consented);
    // The installed owner finishes it: the rollback strands nobody.
    assert.equal((await admitted.action(admitted.guest, "consent", { checkpoint: 2 })).myConsent, true);
    assert.equal((await x.accept(admitted, 2)).outcome, "approved");
    await x.once(admitted);
  });

  it("7. after the rollback the owners behave as before the change, and a closed job needs a new approval", async () => {
    const s = await r.stop();
    await x.admit(s);
    await x.cohosts(s).add(s.outsider);
    assert.deepEqual([(await x.facts(s)).state, (await x.facts(s)).outingCheckpoint], ["approved", 1]);
    const fresh = await staleJob.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, staleJob.operation);
    assert.equal(await x.dispatch(staleJob), "submitted");
    await x.once(staleJob);
  });

  it("8. install again: the same two files apply, a job queued meanwhile is closed, and the new rules hold", async () => {
    const meanwhile = await r.stop(), party = await r.stop();
    await x.admit(party);
    await forward();
    assert.deepEqual(await installed(), { functions: 8, triggers: 7, reason: true, column: true });
    assert.deepEqual(await jobs(meanwhile), ["needs_review"]);
    assert.equal(await meanwhile.request(), null);
    await x.cohosts(party).add(party.outsider);
    assert.deepEqual([(await x.facts(party)).state, (await x.facts(party)).outingCheckpoint], ["reconfirm", 2]);
    const again = await meanwhile.enqueue();
    assert.equal(again.state, "queued");
    assert.equal(await x.dispatch(meanwhile), "submitted");
    await x.once(meanwhile);
    // And it rolls back a second time.
    await rollBack();
    assert.deepEqual(await installed(), { functions: 0, triggers: 0, reason: false, column: false });
    assert.deepEqual(await claim(), claimBefore);
  });
});
