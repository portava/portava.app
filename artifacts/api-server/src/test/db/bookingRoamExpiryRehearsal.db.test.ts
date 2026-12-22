import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, gate, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { age } from "./bookingDecisionsWorld.ts";

type Json = Record<string, any>;
const MINUTE = 60;

describe("Proposed standalone Roam expiry in an isolated clone", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld;
  let queued: Stop;
  before(async () => {
    w = await bookingOwnerWorld("expiry_roam");
    r = await roamWorld(w);
    queued = await r.stop();
    await w.root.all(readFileSync(new URL("./fixtures/bookingRoamExpiryRehearsal.sql", import.meta.url), "utf8"));
  });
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

  it("decision 4: a retry does not restart the 15 minutes", async () => {
    const s = await r.stop();
    await older(s, 10 * MINUTE);
    // A worker claims the job and dies. The claim renews the lease, not the job's age.
    await r.killedAt(s, "roam_core_claim", "after");
    assert.deepEqual((await s.durable()).jobs.map((j) => [j.state, j.leased]), [["queued", true]]);
    await older(s, 6 * MINUTE);
    await expired(s, await dispatch(s));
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
});
