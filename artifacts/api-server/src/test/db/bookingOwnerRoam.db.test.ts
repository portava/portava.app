/**
 * Recovery of the standalone Roam coordinator: the one executable booking
 * owner a background worker drives outside the paired replacement and P5
 * release cases. Real PostgreSQL sessions, the installed SQL owners, the
 * production worker body and the production transport client.
 *
 * Every test ends on the same two facts: one admission request per link, and
 * the receipt first written is the receipt every later read returns.
 * docs/qualification/booking-recovery/ holds the interruption table these
 * tests print.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, gate, WorkerDied, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";

type Json = Record<string, any>;

describe("standalone Roam coordinator recovery", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld;
  before(async () => { w = await bookingOwnerWorld("roam"); r = await roamWorld(w); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const guestCalendarKey = "SELECT pg_advisory_xact_lock(hashtextextended($1::text,4059))";
  const coordinate = (s: Stop, op: string, args: Json = {}, actor = s.principal, link = s.link) =>
    r.service.one<Json>("SELECT public.roam_coordinate($1,$2,$3,$4) v", [actor, link, op, JSON.stringify(args)]);
  /** Run a second worker until the job is closed, as the five second drain does. */
  async function recover(s: Stop) {
    await s.leaseDue();
    const next = await r.worker(s);
    const result = await next.run();
    return { result, worker: next };
  }
  /** The facts no interruption may change. */
  async function settled(s: Stop, receipt: Json | null) {
    const d = await s.durable();
    const made = await s.request();
    if (!receipt) {
      assert.equal(made, null, "no admission request");
      assert.deepEqual(d.parties, []);
      assert.equal(d.linkReceipt, null);
    } else {
      assert.equal(made?.outcome.outcome, "pending");
      assert.deepEqual(made?.outcome, receipt, "the first receipt is the only receipt");
      assert.deepEqual(d.linkReceipt, receipt);
      assert.deepEqual(d.native.filter((n) => n.state === "submitted").map((n) => n.receipt), [receipt]);
      assert.deepEqual(d.parties.map((p) => [p.request, p.party]), [[s.link, s.people.length]]);
    }
    return d;
  }

  it("one dispatch makes one request, and every replay returns that request", async () => {
    const s = await r.stop(), a = await r.worker(s);
    assert.equal(await a.run(), "submitted");
    const first = await s.durable();
    const receipt = first.jobs[0]!.receipt as Json;
    assert.deepEqual({ action: receipt.action, outcome: receipt.outcome, party: receipt.party, actionKey: receipt.actionKey, requestId: receipt.requestId },
      { action: "request", outcome: "pending", party: 2, actionKey: s.link, requestId: s.link });
    assert.deepEqual(first.jobs.map((j) => [j.state, j.leased]), [["submitted", false]]);
    assert.equal(first.seats, 0, "a pending request holds no seat");
    assert.deepEqual(first.calendars, { booker: 0, guest: 0, outsider: 0, principal: 0 });
    const made = await s.request();

    // The same operation again, from every caller that can name it.
    assert.equal(await a.run(), "idle");
    const args = { operation: s.operation, review: first.jobs[0]!.review };
    for (const op of ["execute", "reserve", "reconcile", "execute"]) {
      const again = await coordinate(s, op, args);
      assert.equal(again.state, "submitted", op);
      assert.deepEqual(again.receipt, receipt, op);
    }
    assert.deepEqual((await s.action(s.booker, "submit")).receipt, receipt);
    assert.deepEqual(await s.enqueue(), { operation: s.operation, state: "submitted" });
    assert.deepEqual(await coordinate(s, "execute", { operation: randomUUID(), review: args.review }), { error: "operation_unavailable" });
    assert.deepEqual(await s.request(), made, "no replay rewrote the request");

    // The host's approval is the seat and the calendar entry. Replays change neither.
    const key = randomUUID();
    const approved = await s.approve(key);
    assert.equal(approved.outcome, "approved");
    assert.deepEqual(await s.approve(key), approved);
    assert.equal((await s.approve()).outcome, "unavailable");
    const d = await settled(s, receipt);
    assert.equal(d.seats, 2);
    assert.deepEqual(d.calendars, { booker: 1, guest: 1, outsider: 0, principal: 0 });
  });

  it("two workers claiming at once: one dispatches, the other finds nothing", async () => {
    const s = await r.stop(), a = await r.worker(s), b = await r.worker(s);
    assert.deepEqual((await Promise.all([a.run(), b.run()])).sort(), ["idle", "submitted"]);
    assert.equal(r.ownerCalls(s.link, "execute").length, 1);
    await settled(s, (await s.durable()).jobs[0]!.receipt);
  });

  it("a lease is exclusive until it is due, and the worker that lost it cannot close the job", async () => {
    const s = await r.stop(), a = await r.worker(s), b = await r.worker(s);
    a.dieAt("roam_core_claim", "after");
    await assert.rejects(a.run(), WorkerDied);
    assert.equal(await b.run(), "idle", "the dead worker's lease still stands");
    await s.leaseDue();
    assert.equal(await b.run(), "submitted");
    const d = await s.durable(), receipt = d.jobs[0]!.receipt;
    // The first worker comes back with the claim it was given.
    const stale = a.calls.find((c) => c.fn === "roam_core_claim")!.args.claim;
    for (const result of ["submitted", "fenced", "needs_review"])
      assert.equal(await a.core.rpc("roam_core_finish_outcome", { key: s.operation, claim: stale, result, proof: receipt }), null);
    assert.deepEqual((await s.durable()).jobs, d.jobs);
    await settled(s, receipt);
  });

  it("a stalled worker and the worker that took its lease execute together and get one receipt", async () => {
    const s = await r.stop(), a = await r.worker(s), b = await r.worker(s);
    const hold = gate(), held = r.ownerFault(s.link, "execute", { hold: hold.opened }, 2);
    const first = a.run(); first.catch(() => {});
    await held.arrived(1);
    await s.leaseDue();
    const second = b.run(); second.catch(() => {});
    await held.arrived(2);
    // Both are past reserve and both hold a review the owner still accepts.
    // The guest's calendar key keeps the first execute inside its transaction.
    const calendar = await w.hold(guestCalendarKey, [s.guest]);
    hold.open();
    const [x, y] = await r.ownerPids(s.link, "execute", 2);
    await w.waitingOnLock(x!); await w.waitingOnLock(y!);
    assert.equal(await s.request(), null, "nothing is visible while both wait");
    await calendar.release();
    await assert.rejects(first, /requires reconciliation/);
    assert.equal(await second, "submitted");
    const replies = r.ownerCalls(s.link, "execute");
    assert.deepEqual(replies.map((c) => c.status), [200, 200]);
    assert.deepEqual(replies[0]!.data!.receipt, replies[1]!.data!.receipt);
    await settled(s, replies[0]!.data!.receipt);
  });

  it("consent withdrawn while execute waits for the link: no request, and re-approval does not revive the dispatch", async () => {
    const s = await r.stop(), a = await r.worker(s);
    const hold = gate(), held = r.ownerFault(s.link, "execute", { hold: hold.opened });
    const run = a.run(); run.catch(() => {});
    await held.arrived();
    const guest = await w.session();
    await guest.all("BEGIN");
    assert.equal((await guest.one<Json>("SELECT public.roam_trip_action($1,$2,'revoke','{}') v", [s.guest, s.link])).myConsent, false);
    hold.open();
    await w.waitingOnLock((await r.ownerPids(s.link, "execute"))[0]!);
    await guest.all("COMMIT");
    assert.equal(await run, "fenced");
    assert.deepEqual(r.ownerCalls(s.link, "execute").map((c) => [c.status, c.data]), [[403, { error: "forbidden" }]]);
    let d = await settled(s, null);
    assert.deepEqual([d.jobs[0]!.state, d.native[0]!.state, d.delegations], ["fenced", "fenced", 0]);

    // The guest approves again. The delegation the booker gave earlier stays spent.
    const review = d.jobs[0]!.review;
    assert.equal((await s.action(s.guest, "consent", { checkpoint: 1 })).consentCount, 2);
    assert.equal(await (await r.worker(s)).run(), "idle");
    for (const op of ["reserve", "execute"])
      assert.deepEqual(await coordinate(s, op, { operation: s.operation, review }), { error: "forbidden" });
    await settled(s, null);

    // Only a fresh review by the booker dispatches, as a new operation.
    const fresh = await s.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, s.operation);
    assert.equal(await (await r.worker(s)).run(), "submitted");
    d = await s.durable();
    assert.deepEqual(d.jobs.map((j) => j.state).sort(), ["fenced", "submitted"]);
    await settled(s, d.jobs.find((j) => j.operation === fresh.operation)!.receipt);
  });

  it("consent withdrawn behind an execute already in its transaction: the request stands once, with no calendar entry", async () => {
    const s = await r.stop(), a = await r.worker(s);
    const calendar = await w.hold(guestCalendarKey, [s.guest]);
    const run = a.run(); run.catch(() => {});
    await w.waitingOnLock((await r.ownerPids(s.link, "execute"))[0]!);
    const guest = await w.session();
    const revoke = guest.one<Json>("SELECT public.roam_trip_action($1,$2,'revoke','{}') v", [s.guest, s.link]);
    await w.waitingOnLock(guest.pid);
    await calendar.release();
    assert.equal(await run, "submitted");
    assert.equal((await revoke).myConsent, false);
    const d = await s.durable(), receipt = d.jobs[0]!.receipt;
    await settled(s, receipt);
    assert.deepEqual(d.consented, [s.booker]);
    // The owner reports the request and that the party no longer stands behind it.
    const read = await coordinate(s, "reconcile", { operation: s.operation, review: d.jobs[0]!.review });
    assert.deepEqual([read.state, read.receipt, read.active], ["submitted", receipt, false]);
    // The host cannot seat a party one of whose members has withdrawn.
    assert.deepEqual(await s.approve(), { error: "party_review_required" });
    const refused = await s.durable();
    assert.equal(refused.seats, 0);
    assert.deepEqual(refused.parties.map((p) => p.state), ["pending"]);
    assert.deepEqual(refused.calendars, { booker: 0, guest: 0, outsider: 0, principal: 0 });
    await settled(s, receipt);
  });

  it("the reply to a committed execute is lost: the next worker reads the original receipt and does not execute", async () => {
    const s = await r.stop(), a = await r.worker(s);
    r.ownerFault(s.link, "execute", { drop: "after" });
    await assert.rejects(a.run(), /fetch failed/);
    const lost = await s.durable();
    assert.deepEqual(lost.jobs.map((j) => [j.state, j.leased, j.receipt]), [["queued", true, null]]);
    const receipt = lost.native[0]!.receipt as Json;
    assert.equal(lost.native[0]!.state, "submitted");
    const made = await s.request();
    assert.equal(await (await r.worker(s)).run(), "idle");
    const { result } = await recover(s);
    assert.equal(result, "submitted");
    assert.equal(r.ownerCalls(s.link, "execute").length, 1, "the recovery reconciled; it did not execute");
    const d = await settled(s, receipt);
    assert.deepEqual(d.jobs[0]!.receipt, receipt);
    assert.deepEqual(await s.request(), made);
  });

  it("the reply is lost and the coordinator's grant then ends: the job closes on the original receipt, with no new effect", async () => {
    const s = await r.stop(), a = await r.worker(s);
    r.ownerFault(s.link, "execute", { drop: "after" });
    await assert.rejects(a.run(), /fetch failed/);
    const receipt = (await s.durable()).native[0]!.receipt as Json;
    await w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp()-interval '1 second' WHERE trip=$1", [s.trip]);
    const { result } = await recover(s);
    assert.equal(result, "submitted");
    assert.deepEqual(r.ownerCalls(s.link).at(-1)!.data, { error: "forbidden" });
    const d = await settled(s, receipt);
    assert.deepEqual(d.jobs.map((j) => [j.state, j.receipt]), [["submitted", receipt]]);
  });

  it("the grant ends before the worker reserves: nothing is requested and the operation can never execute", async () => {
    const s = await r.stop(), a = await r.worker(s);
    await w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp()-interval '1 second' WHERE trip=$1", [s.trip]);
    assert.equal(await a.run(), "needs_review");
    let d = await settled(s, null);
    assert.deepEqual([d.jobs[0]!.state, d.native[0]!.state], ["needs_review", "fenced"]);
    // A later grant does not reopen the old operation. A fresh review is a new one.
    await w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp()+interval '20 minutes' WHERE trip=$1", [s.trip]);
    assert.deepEqual(await coordinate(s, "execute", { operation: s.operation, review: d.jobs[0]!.review }), { error: "party_review_required" });
    const fresh = await s.enqueue();
    assert.notEqual(fresh.operation, s.operation);
    assert.equal(await (await r.worker(s)).run(), "submitted");
    d = await s.durable();
    await settled(s, d.jobs.find((j) => j.operation === fresh.operation)!.receipt);
  });

  it("the trip's coordinator is replaced between reserve and execute: the earlier principal can no longer act and the new one inherits nothing", async () => {
    const s = await r.stop(), a = await r.worker(s);
    const hold = gate(), held = r.ownerFault(s.link, "execute", { hold: hold.opened });
    const run = a.run(); run.catch(() => {});
    await held.arrived();
    await w.root.all("UPDATE public.roam_trip_coordinators SET principal=$2 WHERE trip=$1", [s.trip, s.outsider]);
    hold.open();
    assert.equal(await run, "fenced");
    assert.deepEqual(r.ownerCalls(s.link, "execute").map((c) => [c.status, c.data]), [[403, { error: "forbidden" }]]);
    const d = await settled(s, null);
    assert.deepEqual([d.jobs[0]!.state, d.native[0]!.state], ["fenced", "fenced"]);
    for (const op of ["reserve", "execute"])
      assert.deepEqual(await coordinate(s, op, { operation: s.operation, review: d.jobs[0]!.review }, s.outsider), { error: "forbidden" });
    await settled(s, null);
  });

  it("the owner's session is killed inside execute, after the admission was written: nothing survives, and the retry makes the one request", async () => {
    const s = await r.stop(), a = await r.worker(s);
    const hold = gate(), held = r.ownerFault(s.link, "execute", { hold: hold.opened });
    const run = a.run(); run.catch(() => {});
    await held.arrived();
    // The reserved operation row is the last write of execute. Hold it.
    const row = await w.hold("SELECT state FROM public.roam_coord_operations WHERE operation=$1 FOR UPDATE", [s.operation]);
    assert.deepEqual(row.rows, [{ state: "reserved" }]);
    hold.open();
    const [pid] = await r.ownerPids(s.link, "execute");
    await w.waitingOnLock(pid!);
    await w.kill(pid!);
    await row.release();
    await assert.rejects(run, /Roam owner returned 500/);
    const d = await settled(s, null);
    assert.deepEqual([d.jobs[0]!.state, d.jobs[0]!.leased, d.native[0]!.state, d.native[0]!.receipt], ["queued", true, "reserved", null]);
    const { result } = await recover(s);
    assert.equal(result, "submitted");
    await settled(s, (await s.durable()).jobs[0]!.receipt);
  });

  it("every interruption leaves a durable state the next worker finishes from", async () => {
    type Point = { at: string; cut: (s: Stop, a: Awaited<ReturnType<RoamWorld["worker"]>>) => void; error: RegExp | typeof WorkerDied;
      left: [job: string, leased: boolean, native: string | null, receipt: "none" | "native" | "native+job"]; executes: number };
    const points: Point[] = [
      { at: "A1 after the claim commits", cut: (_s, a) => a.dieAt("roam_core_claim", "after"), error: WorkerDied, left: ["queued", true, null, "none"], executes: 1 },
      { at: "A2 reserve never delivered", cut: (s) => { r.ownerFault(s.link, "reserve", { drop: "before" }); }, error: /fetch failed/, left: ["queued", true, null, "none"], executes: 1 },
      { at: "A3 reply to reserve lost", cut: (s) => { r.ownerFault(s.link, "reserve", { drop: "after" }); }, error: /fetch failed/, left: ["queued", true, "reserved", "none"], executes: 1 },
      { at: "A4 execute never delivered", cut: (s) => { r.ownerFault(s.link, "execute", { drop: "before" }); }, error: /fetch failed/, left: ["queued", true, "reserved", "none"], executes: 1 },
      { at: "A5 reply to execute lost", cut: (s) => { r.ownerFault(s.link, "execute", { drop: "after" }); }, error: /fetch failed/, left: ["queued", true, "submitted", "native"], executes: 1 },
      { at: "A6 worker dies before it records the outcome", cut: (_s, a) => a.dieAt("roam_core_finish_outcome", "before"), error: WorkerDied, left: ["queued", true, "submitted", "native"], executes: 1 },
      { at: "A7 worker dies after the outcome commits", cut: (_s, a) => a.dieAt("roam_core_finish_outcome", "after"), error: WorkerDied, left: ["submitted", false, "submitted", "native+job"], executes: 1 },
    ];
    for (const p of points) {
      const s = await r.stop(), a = await r.worker(s);
      p.cut(s, a);
      await assert.rejects(a.run(), p.error, p.at);
      const d = await s.durable();
      const receipt = (d.native[0]?.receipt ?? null) as Json | null;
      const kept = d.jobs[0]!.receipt ? "native+job" : receipt ? "native" : "none";
      assert.deepEqual([d.jobs[0]!.state, d.jobs[0]!.leased, d.native[0]?.state ?? null, kept], p.left, p.at);
      await settled(s, receipt);
      const made = await s.request();
      console.log(`# roam interruption | ${p.at} | job ${d.jobs[0]!.state}${d.jobs[0]!.leased ? " (leased)" : ""} | native ${d.native[0]?.state ?? "absent"} | receipt ${kept} | request ${made ? "recorded" : "none"}`);

      const { result } = await recover(s);
      assert.equal(result, p.left[0] === "submitted" ? "idle" : "submitted", p.at);
      const end = await s.durable();
      assert.deepEqual(end.jobs.map((j) => j.state), ["submitted"], p.at);
      if (receipt) { assert.deepEqual(end.jobs[0]!.receipt, receipt, p.at); assert.deepEqual(await s.request(), made, p.at); }
      await settled(s, end.jobs[0]!.receipt);
      assert.equal(r.ownerCalls(s.link, "execute").filter((c) => c.status === 200 || c.status === "lost").length, p.executes, p.at);
      assert.equal(await (await r.worker(s)).run(), "idle", p.at);
    }
  });

  it("the booker replaces the draft while the dispatch is in transit: the old review is spent before or after reserve", async () => {
    for (const when of ["before reserve", "after reserve"] as const) {
      const s = await r.stop(), a = await r.worker(s), next = randomUUID();
      const replace = () => r.service.one<Json>("SELECT public.roam_replace_trip_draft($1,$2,$3) v",
        [s.booker, next, JSON.stringify({ ...s.proposal([s.booker]), previous: s.link })]);
      let result: string;
      if (when === "before reserve") {
        a.dieAt("roam_core_claim", "after");
        await assert.rejects(a.run(), WorkerDied);
        assert.equal((await replace()).id, next);
        result = (await recover(s)).result;
        assert.equal(result, "needs_review", when);
      } else {
        const hold = gate(), held = r.ownerFault(s.link, "execute", { hold: hold.opened });
        const run = a.run(); run.catch(() => {});
        await held.arrived();
        assert.equal((await replace()).id, next);
        hold.open();
        result = await run;
        assert.equal(result, "fenced", when);
      }
      const old = await settled(s, null);
      assert.deepEqual([old.native[0]!.state, old.delegations], ["fenced", 0], when);
      // The old operation and review name nothing on either link.
      const stale = { operation: s.operation, review: old.jobs[0]!.review };
      assert.deepEqual(await coordinate(s, "execute", stale), { error: "review_selection_again" }, when);
      assert.deepEqual(await coordinate(s, "execute", stale, s.principal, next), { error: "forbidden" }, when);
      // The replacement needs its own approval and its own review.
      assert.equal((await s.enqueue(next)).error, "party_review_required", when);
      assert.equal((await s.action(s.booker, "consent", { checkpoint: 1 }, next)).consentCount, 1);
      const fresh = await s.enqueue(next);
      assert.equal(fresh.state, "queued", when);
      assert.equal(await (await r.worker(s)).run(), "submitted", when);
      const d = await s.durable(next);
      assert.deepEqual(d.parties.map((p) => [p.request, p.party, p.state]), [[next, 1, "pending"]], when);
      assert.equal(await s.request(), null, when);
      assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_parties WHERE outing_id=$1", [s.outing]), 1, when);
    }
  });

  it("a replacement that arrives behind a running execute is refused and the original request stands", async () => {
    const s = await r.stop(), a = await r.worker(s), next = randomUUID();
    const calendar = await w.hold(guestCalendarKey, [s.guest]);
    const run = a.run(); run.catch(() => {});
    await w.waitingOnLock((await r.ownerPids(s.link, "execute"))[0]!);
    const booker = await w.session();
    const replace = booker.one<Json>("SELECT public.roam_replace_trip_draft($1,$2,$3) v", [s.booker, next, JSON.stringify({ ...s.proposal([s.booker]), previous: s.link })]);
    await w.waitingOnLock(booker.pid);
    await calendar.release();
    assert.equal(await run, "submitted");
    assert.deepEqual(await replace, { error: "review_selection_again" });
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_trip_links WHERE id=$1", [next]), 0);
    await settled(s, (await s.durable()).jobs[0]!.receipt);
  });

  it("the host moves the meeting between reserve and execute: the reviewed checkpoint no longer executes", async () => {
    const s = await r.stop(), a = await r.worker(s);
    const hold = gate(), held = r.ownerFault(s.link, "execute", { hold: hold.opened });
    const run = a.run(); run.catch(() => {});
    await held.arrived();
    const moved = await s.hostAction("move", { meeting: "North gate", meetUntil: new Date(Date.now() + 64 * 60_000).toISOString() });
    assert.deepEqual([moved.outcome, moved.checkpoint], ["moved", 2]);
    hold.open();
    assert.equal(await run, "fenced");
    assert.deepEqual(r.ownerCalls(s.link, "execute").map((c) => [c.status, c.data]), [[409, { error: "party_review_required" }]]);
    const d = await settled(s, null);
    assert.deepEqual([d.jobs[0]!.state, d.native[0]!.state], ["fenced", "fenced"]);
    // Approval of checkpoint 1 is not approval of checkpoint 2.
    assert.equal((await s.enqueue()).error, "party_review_required");
    assert.equal(await (await r.worker(s)).run(), "idle");
    await settled(s, null);
  });

  it("a withdrawn and re-given delegation leaves the earlier job unable to act; only the new operation requests", async () => {
    const s = await r.stop(), a = await r.worker(s);
    a.dieAt("roam_core_claim", "after");
    await assert.rejects(a.run(), WorkerDied);
    assert.deepEqual(await coordinate(s, "undelegate", {}, s.booker), { delegated: false });
    const fresh = await s.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, s.operation);
    await s.leaseDue();
    const results = [] as string[];
    for (let n = 0; n < 3; n++) results.push(await (await r.worker(s)).run());
    assert.deepEqual(results.sort(), ["idle", "needs_review", "submitted"]);
    const d = await s.durable();
    const byOp = Object.fromEntries(d.jobs.map((j) => [j.operation, j.state]));
    assert.deepEqual([byOp[s.operation], byOp[fresh.operation]], ["needs_review", "submitted"]);
    assert.deepEqual(Object.fromEntries(d.native.map((n) => [n.operation, n.state])), { [s.operation]: "fenced", [fresh.operation]: "submitted" });
    await settled(s, d.jobs.find((j) => j.operation === fresh.operation)!.receipt);
  });

  it("no second request, seat or calendar entry through another link, a replay or a withdrawal", async () => {
    const s = await r.stop(), a = await r.worker(s);
    assert.equal(await a.run(), "submitted");
    const receipt = (await s.durable()).jobs[0]!.receipt as Json;
    assert.equal((await s.approve()).outcome, "approved");

    // The same stop and party cannot be proposed under a second link, so no second dispatch can exist.
    const other = randomUUID();
    assert.deepEqual(await s.action(s.booker, "propose", s.proposal(), other), { error: "not_found" });
    assert.equal((await s.enqueue(other)).error, "not_found");
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_trip_links WHERE stop_id=$1", [s.item]), 1);
    let d = await settled(s, receipt);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_parties WHERE outing_id=$1", [s.outing]), 1);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_admission_receipts WHERE outing_id=$1 AND command->>'action'='request'", [s.outing]), 1);
    assert.equal(d.seats, 2);
    assert.deepEqual(d.calendars, { booker: 1, guest: 1, outsider: 0, principal: 0 });

    // The booker withdraws once. The replayed withdrawal and the replayed dispatch add nothing back.
    const key = randomUUID();
    const withdraw = () => r.service.one<Json>("SELECT public.roam_admission_command($1,$2,$3,$4) v", [s.outing, s.booker, key, JSON.stringify({ action: "withdraw", requestId: s.link })]);
    const gone = await withdraw();
    assert.equal(gone.outcome, "withdrawn");
    assert.deepEqual(await withdraw(), gone);
    const args = { operation: s.operation, review: d.jobs[0]!.review };
    const replay = await coordinate(s, "execute", args);
    assert.deepEqual(replay.error ? replay : [replay.state, replay.receipt, replay.active], replay.error ? { error: "review_selection_again" } : ["submitted", receipt, false]);
    assert.deepEqual((await s.action(s.booker, "submit")).receipt, receipt);
    assert.equal(await (await r.worker(s)).run(), "idle");
    d = await s.durable();
    assert.equal(d.seats, 0);
    assert.deepEqual(d.calendars, { booker: 0, guest: 0, outsider: 0, principal: 0 });
    assert.deepEqual(d.parties.map((p) => p.state), ["withdrawn"]);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_admission_receipts WHERE outing_id=$1 AND command->>'action'='request'", [s.outing]), 1);
  });
});
