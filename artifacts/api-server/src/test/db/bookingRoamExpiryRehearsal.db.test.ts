import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, gate, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { age } from "./bookingDecisionsWorld.ts";
import { migration, rollback } from "./proposalFixtures.ts";
import { pairWorld, pause } from "./trailPairWorld.ts";

type Json = Record<string, any>;
const MINUTE = 60;

describe("4434: unsent Roam requests run out, in an isolated clone", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld;
  let queued: Stop;
  before(async () => {
    w = await bookingOwnerWorld("expiry_roam");
    r = await roamWorld(w);
    // One job from before 4434: the clone is taken back, and 4434 is installed over it.
    await pause(w);
    await w.root.all(rollback(4434));
    await pause(w, false);
    queued = await r.stop();
    await refusedInstall(/Pause the Roam owner/);
    await pause(w);
    const lease = "UPDATE public.roam_core_jobs SET lease=$2,due=clock_timestamp()+$3::interval WHERE operation=$1";
    await w.root.all(lease, [queued.operation, randomUUID(), "30 seconds"]);
    await refusedInstall(/A worker still holds an unsent request/);
    await w.root.all(lease, [queued.operation, null, "0 seconds"]);
    await w.root.all(migration(4434));
    await refusedInstall(/roam_core_claim is not the 4283 body/);
    await pause(w, false);
  });
  const refusedInstall = async (why: RegExp) => { await assert.rejects(w.root.all(migration(4434)), why); await w.root.all("ROLLBACK"); };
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
    // The restored permission is a new one: every member approves again, then the booker hands over once.
    await membersApproveAgain(s, s.principal, "the permission was removed and restored");
  });

  /** After the coordinator changed, the booker alone cannot hand over. Everybody's new approval gives one new operation and one request. */
  async function membersApproveAgain(s: Stop, coordinator: string, what: string) {
    assert.deepEqual((await s.durable()).consented, [], `DECISION 1: ${what}, and the members' earlier approvals still stand`);
    for (const who of s.people) {
      assert.deepEqual(await s.enqueue(), { error: "party_review_required" }, `DECISION 1: ${what}, and the booker could hand over without every member`);
      assert.equal((await s.action(who, "consent", { checkpoint: 1 })).myConsent, true);
    }
    const fresh = await s.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, s.operation, "DECISION 2: handing over again gave the earlier job back");
    assert.equal(await (await r.worker({ principal: coordinator })).run(), "submitted");
    assert.equal((await s.durable()).requests.filter((q) => q.action === "request").length, 1);
  }
  const replaceCoordinator = (s: Stop, principal: string) =>
    w.root.all("UPDATE public.roam_trip_coordinators SET principal=$2 WHERE trip=$1", [s.trip, principal]);

  it("decision 1: a replaced coordinator ends every member's approval, and the new one inherits nothing", async () => {
    const s = await r.stop(), other = await r.stop();
    const untouched = await other.durable();
    await replaceCoordinator(s, s.outsider);
    assert.deepEqual((await s.durable()).jobs.map((j) => j.state), ["needs_review"]);
    assert.equal(await dispatch(s), "idle");
    assert.equal(await (await r.worker({ principal: s.outsider })).run(), "idle");
    assert.equal(await s.request(), null);
    assert.deepEqual(await other.durable(), untouched, "another trip keeps its approvals and its job");
    await membersApproveAgain(s, s.outsider, "the coordinator was replaced");
  });

  it("decision 1: approvals the booker had not handed over yet end with the coordinator too", async () => {
    const s = await r.stop({ enqueue: false });
    assert.deepEqual([...(await s.durable()).consented].sort(), [...s.people].sort());
    await replaceCoordinator(s, s.outsider);
    await membersApproveAgain(s, s.outsider, "the coordinator was replaced before the handover");
  });

  it("decision 1: a permission ended early and given back in full still needs every member", async () => {
    const s = await r.stop();
    const [{ until }] = await w.root.all<Json>("SELECT expires_at::text AS until FROM public.roam_trip_coordinators WHERE trip=$1", [s.trip]) as [Json];
    await w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp() WHERE trip=$1", [s.trip]);
    await w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=$2::timestamptz WHERE trip=$1", [s.trip, until]);
    await membersApproveAgain(s, s.principal, "the permission was ended early and given back");
  });

  it("decision 1: the same coordinator renewed, before or after the permission ran out, keeps the members' approvals", async () => {
    for (const lapsed of [false, true]) {
      const s = await r.stop({ grantSeconds: lapsed ? 1 : 1200 });
      if (lapsed) await w.root.all("SELECT pg_sleep(1.1)");
      await w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp()+interval '30 minutes' WHERE trip=$1", [s.trip]);
      assert.deepEqual([...(await s.durable()).consented].sort(), [...s.people].sort());
      // The review names the end of the permission, so the earlier job is spent. The booker alone hands over again.
      assert.equal(await dispatch(s), lapsed ? "idle" : "needs_review");
      const fresh = await s.enqueue();
      assert.equal(fresh.state, "queued");
      assert.notEqual(fresh.operation, s.operation);
      assert.equal(await dispatch(s), "submitted");
    }
  });

  it("decision 1: a request already sent and an admitted party keep their approvals when the coordinator changes", async () => {
    const sent = await r.stop(), admitted = await r.stop();
    for (const s of [sent, admitted]) assert.equal(await dispatch(s), "submitted");
    assert.equal((await admitted.approve()).outcome, "approved");
    for (const s of [sent, admitted]) {
      const before = await s.durable();
      await replaceCoordinator(s, s.outsider);
      assert.deepEqual(await s.durable(), before);
    }
  });

  it("decision 1: a handover that commits while the coordinator is being replaced does not survive it", async () => {
    const s = await r.stop({ enqueue: false }), booker = await w.session();
    await booker.all("BEGIN");
    const scope = await booker.one<Json>("SELECT public.roam_coordinate($1,$2,'proposal','{}') v", [s.booker, s.link]);
    const job = await booker.one<Json>("SELECT public.roam_core_enqueue($1,$2,$3) v", [s.booker, s.link, JSON.stringify({ checkpoint: scope.checkpoint, scope: scope.scope })]);
    assert.equal(job.state, "queued");
    const replaced = replaceCoordinator(s, s.outsider);
    await w.waitingOnLock(w.root.pid);
    await booker.all("COMMIT");
    await replaced;
    assert.deepEqual((await s.durable()).jobs.map((j) => [j.operation, j.state]), [[job.operation, "needs_review"]]);
    assert.equal(await dispatch(s), "idle");
    await membersApproveAgain(s, s.outsider, "the coordinator was replaced during the handover");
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

  const states = async (s: Stop) => w.root.all<Json>("SELECT operation,state,unsent_reason reason FROM public.roam_core_jobs WHERE link=$1 ORDER BY enqueued_at DESC,operation", [s.link]);
  it("decision 4: handing over again after the 15 minutes is a new handover, also before any worker closed the old one", async () => {
    const s = await r.stop(), young = await r.stop();
    await older(s, 16 * MINUTE);
    await older(young, 14 * MINUTE);
    const again = await s.enqueue();
    assert.equal(again.state, "queued");
    assert.notEqual(again.operation, s.operation, "DECISION 4: the booker handed over again and got the handover back that had run out");
    const d = await s.durable();
    assert.deepEqual([[...d.consented].sort(), d.delegations], [[...s.people].sort(), 1], "the members' approvals are not what ran out");
    const jobs = await states(s);
    assert.deepEqual(jobs.find((j) => j.operation === s.operation), { operation: s.operation, state: "needs_review", reason: "expired" });
    assert.equal((await s.enqueue()).operation, again.operation, "asking twice gives the one new handover");
    assert.equal(await dispatch(s), "submitted");
    assert.equal(await dispatch(s), "idle");
    assert.equal((await s.durable()).requests.filter((q) => q.action === "request").length, 1);
    // Inside the 15 minutes it is still the same handover, on its original time.
    assert.equal((await young.enqueue()).operation, young.operation);
    assert.deepEqual(await states(young), [{ operation: young.operation, state: "queued", reason: null }]);
  });

  it("decision 4: nobody but the booker, and only on the current review, replaces a handover that ran out", async () => {
    const s = await r.stop();
    await older(s, 16 * MINUTE);
    const before = await s.durable();
    const scope = await r.service.one<Json>("SELECT public.roam_coordinate($1,$2,'proposal','{}') v", [s.booker, s.link]);
    const ask = (who: string, over: Json = {}) => r.service.one<Json>("SELECT public.roam_core_enqueue($1,$2,$3) v",
      [who, s.link, JSON.stringify({ checkpoint: scope.checkpoint, scope: scope.scope, ...over })]);
    assert.deepEqual(await ask(s.guest), { error: "forbidden" });
    assert.deepEqual(await ask(s.booker, { scope: "0".repeat(64) }), { error: "party_review_required" });
    assert.deepEqual(await s.durable(), before);
    // A member who takes the approval back stops it as before.
    assert.equal((await s.action(s.guest, "revoke")).myConsent, false);
    assert.deepEqual(await s.enqueue(), { error: "party_review_required" });
  });

  it("decision 4: a fresh handover does not wait behind the ones that ran out while the worker was away", async () => {
    const fresh = await r.stop(), gone: Stop[] = [];
    for (let n = 0; n < 3; n++) {
      const s = await r.stop({ enqueue: false });
      // The same coordinator as the fresh one, since before anybody approved.
      await w.script(`SET session_replication_role=replica; UPDATE public.roam_trip_coordinators SET principal='${fresh.principal}' WHERE trip='${s.trip}'; RESET session_replication_role`);
      const { operation } = await s.enqueue();
      await age(w, "roam_core_jobs", "operation=$1", [operation], 16 * MINUTE);
      gone.push(s);
    }
    // The worker's drain (server/trips/roamCoordinator.ts) stops at the first "idle" and rests five seconds.
    assert.equal(await dispatch(fresh), "submitted", "the claim closed one that ran out and told the worker that there is nothing to do");
    for (const s of gone) {
      const d = await s.durable();
      assert.deepEqual([(await states(s)).map((j) => [j.state, j.reason]), d.delegations, d.consented.length, d.requests], [[["needs_review", "expired"]], 0, 2, []]);
    }
    assert.equal(await dispatch(fresh), "idle");
  });

  it("decision 4: also hundreds that ran out hold nobody back, and each claim closes a limited number of them", async () => {
    const old = await r.stop({ enqueue: false }), fresh = await r.stop();
    await w.root.all(`INSERT INTO public.roam_core_jobs(link,principal,review,enqueued_at,due)
      SELECT $1,$2,'synthetic-'||n,clock_timestamp()-interval '16 minutes',clock_timestamp()-interval '16 minutes' FROM generate_series(1,250) n`, [old.link, fresh.principal]);
    const left = () => w.root.one<number>("SELECT count(*)::int FROM public.roam_core_jobs WHERE link=$1 AND state='queued'", [old.link]);
    assert.equal(await dispatch(fresh), "submitted");
    assert.equal(await left(), 150);
    for (const rest of [50, 0, 0]) { assert.equal(await dispatch(fresh), "idle"); assert.equal(await left(), rest); }
  });

  it("the install expires an existing queued job without guessing its age", async () => {
    assert.deepEqual((await queued.durable()).jobs.map(j => j.state), ["needs_review"]);
    await expired(queued, await dispatch(queued));
  });

  it("decision 4: a dispatched job is closed on its receipt, however old, and never asks twice", async () => {
    const s = await r.stop(), first = await r.worker(s);
    // The owner commits the request and the reply is lost: the job still reads queued.
    r.ownerFault(s.link, "execute", { drop: "after" });
    await assert.rejects(first.run(), /fetch failed/);
    const lost = await s.durable();
    assert.deepEqual(lost.jobs.map((j) => [j.state, j.leased, j.receipt]), [["queued", true, null]]);
    assert.equal(lost.native[0]!.state, "submitted");
    const receipt = lost.native[0]!.receipt as Json, made = await s.request();
    assert.equal(made?.outcome.outcome, "pending");

    // Sixteen minutes later the next worker reconciles. It reads the original receipt and executes nothing.
    await age(w, "roam_core_jobs", "operation=$1", [s.operation], 16 * MINUTE);
    assert.equal(await dispatch(s), "submitted");
    assert.equal(r.ownerCalls(s.link, "execute").length, 1, "the recovery reconciled; it did not execute");
    let d = await s.durable();
    assert.deepEqual([d.jobs.map((j) => [j.state, j.receipt]), d.linkReceipt, d.parties.length], [[["submitted", receipt]], receipt, 1]);
    assert.deepEqual(await s.request(), made);

    // A closed job is never reopened by its age.
    await age(w, "roam_core_jobs", "operation=$1", [s.operation], 16 * MINUTE);
    assert.equal(await dispatch(s), "idle");
    d = await s.durable();
    assert.deepEqual([d.jobs.map((j) => [j.state, j.receipt]), d.requests.filter((q) => q.action === "request").length], [[["submitted", receipt]], 1]);
  });
  it("a valid claim cannot submit after its original deadline passes during execution", async () => {
    const s = await r.stop(), worker = await r.worker(s);
    const hold = gate(), held = r.ownerFault(s.link, "execute", { hold: hold.opened });
    const run = worker.run();
    run.catch(() => {});
    try {
      await held.arrived();
      await older(s, 16 * MINUTE);
    } finally { hold.open(); }
    const result = await run;
    assert.notEqual(result, "submitted");
    assert.equal(await s.request(), null);
    await s.leaseDue();
    await expired(s, await dispatch(s));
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
    assert.ok(checkpoint > 1);
    for (const [index, who] of s.people.entries()) {
      assert.deepEqual(await s.action(who, "consent", { checkpoint: checkpoint - 1 }), { error: "review_selection_again" });
      assert.equal((await s.action(who, "consent", { checkpoint })).myConsent, true);
      if (index + 1 < s.people.length) assert.deepEqual(await s.enqueue(), { error: "party_review_required" });
    }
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

  it("co-host decision: an acceptance whose answer was lost is answered the same when it is sent again", async () => {
    const s = await r.stop(), id = randomUUID(), handle = await w.root.one<string>("SELECT handle FROM public.profiles WHERE id=$1", [s.outsider]);
    const send = (who: string, body: Json) => r.service.one<Json>("SELECT public.roam_host_invites($1,$2,$3) v", [who, s.outing, JSON.stringify({ id, checkpoint: 1, ...body })]);
    assert.equal((await send(s.host, { action: "invite", handle })).state, "pending");
    assert.deepEqual(await send(s.outsider, { action: "accept" }), { state: "accepted" });
    const now = async () => [await w.root.all("SELECT cohosts,checkpoint FROM public.roam_occurrences WHERE id=$1", [s.outing]),
      await w.root.all("SELECT * FROM public.roam_cohost_invites WHERE outing=$1", [s.outing]), await s.durable()];
    const after = await now();
    assert.deepEqual(await send(s.outsider, { action: "accept" }), { state: "accepted" }, "the person is a co-host and is told that nothing was changed");
    assert.deepEqual(await now(), after, "the repeat changes nothing");
    // Only that person's own accepted invitation is answered so. Everything else is compared with the outing as it is.
    const again = { error: "review_selection_again" };
    assert.deepEqual(await send(s.host, { action: "accept" }), again);
    assert.deepEqual(await send(s.outsider, { action: "accept", id: randomUUID() }), again);
    assert.deepEqual(await send(s.host, { action: "close" }), again);
    await cohosts(s).remove(s.outsider);
    assert.deepEqual(await send(s.outsider, { action: "accept" }), again, "the host removed them since");
  });

  it("co-host decision: a change that meets somebody reading a review stores nothing and works when it is asked for again", async () => {
    const s = await r.stop(), id = randomUUID(), key = randomUUID(), handle = await w.root.one<string>("SELECT handle FROM public.profiles WHERE id=$1", [s.outsider]);
    const invite = (who: string, body: Json) => r.service.one<Json>("SELECT public.roam_host_invites($1,$2,$3) v", [who, s.outing, JSON.stringify({ id, checkpoint: 1, ...body })]);
    assert.equal((await invite(s.host, { action: "invite", handle })).state, "pending");
    const now = async () => [await w.root.all("SELECT cohosts,checkpoint FROM public.roam_occurrences WHERE id=$1", [s.outing]),
      await w.root.one<number>("SELECT count(*)::int FROM public.roam_admission_receipts WHERE action_key=$1", [key]), await s.durable()];
    const reader = await w.session("service_role"), host = await w.session("owner");
    /** The code the route looks for (routes/roamOutings.ts), and proof that the same call goes through afterwards.
     *  The change has the outing. The reader has the review, which it locks first, and waits for the outing. */
    const meets = async (text: string, values: unknown[]) => {
      const before = await now();
      await host.all("BEGIN; SELECT FROM public.roam_occurrences WHERE id='" + s.outing + "' FOR UPDATE");
      const reading = reader.one<Json>("SELECT public.roam_trip_action($1,$2,'read','{}') v", [s.guest, s.link]);
      await w.waitingOnLock(reader.pid);
      await assert.rejects(host.one(text, values), { code: "55P03" });
      await host.all("ROLLBACK");
      assert.equal((await reading).error, undefined);
      assert.deepEqual(await now(), before);
      assert.equal((await r.service.one<Json>(text, values)).error, undefined);
    };
    await meets("SELECT public.roam_host_invites($1,$2,$3) v", [s.outsider, s.outing, JSON.stringify({ id, checkpoint: 1, action: "accept" })]);
    await meets("SELECT public.roam_admission_command($1,$2,$3,$4) v", [s.outing, s.host, key, JSON.stringify({ action: "revoke_cohost", checkpoint: 2, cohostId: s.outsider })]);
    assert.deepEqual((await w.root.all("SELECT cohosts,checkpoint FROM public.roam_occurrences WHERE id=$1", [s.outing])), [{ cohosts: [], checkpoint: 3 }]);
  });

  const party = async (s: Stop) => (await w.root.all<Json>(`SELECT state, (extract(epoch FROM deadline)*1000)::float8 AS until
    FROM public.roam_parties WHERE outing_id=$1 AND request_id=$2`, [s.outing, s.link]))[0]!;
  /** What the owner decided for a party already admitted when the hosts change: it confirms again, within the outing's own reconfirmation time. */
  async function reconfirming(s: Stop, what: string) {
    const now = await party(s);
    assert.equal(now.state, "reconfirm", `DECISION CO-HOST: ${what}, and the admitted party was not asked to confirm again (it is ${now.state})`);
    const seconds = await w.root.one<number>("SELECT reconfirm_seconds FROM public.roam_occurrences WHERE id=$1", [s.outing]);
    assert.ok(now.until > Date.now(), "the party has time left to confirm");
    assert.ok(now.until <= Date.now() + seconds * 1000 + 1000, `the party has the outing's ${seconds} seconds to answer, not longer`);
    const checkpoint = await cohosts(s).checkpoint();
    const accept = () => s.command(s.booker, { action: "accept_move", checkpoint, requestId: s.link });
    for (const who of s.people) {
      assert.notEqual((await accept()).outcome, "approved", "every member must approve the new hosts first");
      assert.equal((await s.action(who, "consent", { checkpoint })).myConsent, true);
    }
    assert.equal((await party(s)).state, "reconfirm");
    assert.equal((await accept()).outcome, "approved");
    assert.equal((await party(s)).state, "approved");
  }

  it("a second co-host change keeps the original reconfirmation deadline and invalidates partial consent", async () => {
    const s = await r.stop(), hosts = cohosts(s);
    assert.equal(await dispatch(s), "submitted");
    assert.equal((await s.approve()).outcome, "approved");
    await hosts.add(s.outsider);
    const first = await party(s);
    assert.equal(first.state, "reconfirm");
    const checkpoint = await hosts.checkpoint();
    assert.equal((await s.action(s.booker, "consent", { checkpoint })).myConsent, true);
    await hosts.remove(s.outsider);
    assert.deepEqual(await party(s), first);
    const current = await hosts.checkpoint();
    assert.ok(current > checkpoint);
    for (const who of s.people.filter(who => who !== s.booker)) {
      assert.equal((await s.action(who, "consent", { checkpoint: current })).myConsent, true);
    }
    const accept = () => s.command(s.booker, { action: "accept_move", checkpoint: current, requestId: s.link });
    assert.notEqual((await accept()).outcome, "approved");
    assert.equal((await s.action(s.booker, "consent", { checkpoint: current })).myConsent, true);
    assert.equal((await accept()).outcome, "approved");
  });

  it("co-host decision: an unsent paired stop goes on once everyone approved the new hosts, with its Buddy booking kept", async () => {
    const x = await pairWorld(w, r), { pairs: [p] } = await x.trail(), hosts = cohosts(p!.s);
    assert.equal((await x.enqueue(p!)).registered, true);
    const old = await x.operation(p!), [before] = await x.row(p!);
    await hosts.add(p!.s.outsider);
    const d = await p!.s.durable();
    assert.deepEqual([d.consented, d.delegations, await p!.s.request()], [[], 0, null]);
    assert.ok((await x.enqueue(p!, randomUUID())).error, "nobody has approved the new hosts");
    const checkpoint = await hosts.checkpoint();
    for (const who of p!.s.people) assert.equal((await p!.s.action(who, "consent", { checkpoint })).myConsent, true);
    const id = randomUUID();
    assert.equal((await x.enqueue(p!, id)).registered, true);
    const [after] = await x.row(p!);
    assert.deepEqual([after!.id, after!.rab, after!.stop], [id, before!.rab, before!.stop]);
    assert.notEqual(after!.roam, old.operation);
  });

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
});
