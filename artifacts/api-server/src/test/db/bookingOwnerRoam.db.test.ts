/**
 * Recovery of the standalone Roam coordinator: the one executable booking
 * owner a background worker drives outside the paired replacement and P5
 * release cases. Real PostgreSQL sessions, the installed SQL owners, the
 * production worker body and the production transport client. A worker that
 * dies is a separate process ended with SIGKILL; a session that dies is ended
 * by the server.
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
import { bookingOwnerWorld, gate, type World } from "./bookingOwnerWorld.ts";
import { AFTER_APPROVAL_WRITTEN, before4434, roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";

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
    // The host's first approval commits and its reply is lost to a dead connection. The same key reads it back.
    const key = randomUUID();
    await w.replyLost(await w.session(), "SELECT public.roam_admission_command($1,$2,$3,$4)",
      [s.outing, s.host, key, { action: "approve", checkpoint: 1, bookerId: s.booker, requestId: s.link, party: 2 }]);
    assert.equal((await s.durable()).seats, 2, "the approval is durable although nobody heard it");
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

  it("a claim made inside another worker's open claim finds nothing and does not wait", async () => {
    const s = await r.stop();
    const commit = gate(), reached = gate();
    const a = await r.worker(s, { claimOpen: { reached: reached.open, until: commit.opened } }), b = await r.worker(s);
    const first = a.run(); first.catch(() => {});
    await reached.opened;
    // A holds the job row in a transaction it has not committed: nobody else can see its lease yet.
    assert.equal(await w.root.one("SELECT lease IS NULL FROM public.roam_core_jobs WHERE operation=$1", [s.operation]), true);
    // If the claim ever waited for A's row instead of skipping it, B fails here in two seconds instead of holding the shard.
    await b.core.all("SET lock_timeout='2s'");
    assert.equal(await b.run(), "idle", "B's whole pass ran while A's claim was still open");
    assert.deepEqual(b.calls.map((c) => [c.fn, c.data]), [["roam_core_claim", {}]]);
    assert.equal(r.ownerCalls(s.link, "reserve").length, 0);
    commit.open();
    assert.equal(await first, "submitted");
    assert.equal(r.ownerCalls(s.link, "execute").length, 1);
    await settled(s, (await s.durable()).jobs[0]!.receipt);
  });

  it("a lease is exclusive until it is due, and the worker that lost it cannot close the job", async () => {
    const s = await r.stop(), b = await r.worker(s);
    const dead = await r.killedAt(s, "roam_core_claim", "after");
    assert.equal(await b.run(), "idle", "the dead worker's lease still stands");
    await s.leaseDue();
    assert.equal(await b.run(), "submitted");
    const d = await s.durable(), receipt = d.jobs[0]!.receipt;
    // The claim the dead worker was given closes nothing, whoever presents it.
    const stale = dead.find((c) => c.fn === "roam_core_claim")!.args.claim;
    for (const result of ["submitted", "fenced", "needs_review"])
      assert.equal(await b.core.rpc("roam_core_finish_outcome", { key: s.operation, claim: stale, result, proof: receipt }), null);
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
    await w.waitingTogether(x!, y!);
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
    const [executing] = await r.ownerPids(s.link, "execute");
    await w.waitingOnLock(executing!);
    const guest = await w.session();
    const revoke = guest.one<Json>("SELECT public.roam_trip_action($1,$2,'revoke','{}') v", [s.guest, s.link]);
    await w.waitingTogether(executing!, guest.pid);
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

  const permission = (s: Stop, change: string) => w.root.all(`UPDATE public.roam_trip_coordinators SET ${change} WHERE trip=$1`, [s.trip]);
  const ENDED = "expires_at=clock_timestamp()-interval '1 second'", BACK = "expires_at=clock_timestamp()+interval '20 minutes'";
  /** A later grant does not reopen the old operation. A fresh review is a new one. */
  async function onlyFreshReview(s: Stop, refusal: string, approve: () => Promise<void>) {
    await permission(s, BACK);
    assert.deepEqual(await coordinate(s, "execute", { operation: s.operation, review: (await s.durable()).jobs[0]!.review }), { error: refusal });
    await approve();
    const fresh = await s.enqueue();
    assert.notEqual(fresh.operation, s.operation);
    assert.equal(await (await r.worker(s)).run(), "submitted");
    const d = await s.durable();
    await settled(s, d.jobs.find((j) => j.operation === fresh.operation)!.receipt);
  }
  it("the grant ends before the worker reserves: nothing is requested and the operation can never execute", async () => {
    const s = await r.stop(), a = await r.worker(s);
    await permission(s, ENDED);
    // 4434 closed the job with the grant, so the worker finds nothing.
    assert.equal(await a.run(), "idle");
    const d = await settled(s, null);
    assert.deepEqual([d.jobs[0]!.state, d.consented, r.ownerCalls(s.link).length], ["needs_review", [], 0]);
    // Without the approvals and the handover the coordinator has no access to this review at all.
    await onlyFreshReview(s, "forbidden", async () => {
      assert.deepEqual(await s.enqueue(), { error: "party_review_required" });
      for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint: 1 })).myConsent, true);
    });
  });

  it("CONTROL: before 4434 the worker closes the job of a grant that ended before it reserves, and the approvals stay", () => before4434(w, async () => {
    const s = await r.stop(), a = await r.worker(s);
    await permission(s, ENDED);
    assert.equal(await a.run(), "needs_review");
    const d = await settled(s, null);
    assert.deepEqual([d.jobs[0]!.state, d.native[0]!.state], ["needs_review", "fenced"]);
    await onlyFreshReview(s, "party_review_required", async () => {});
  }));

  /** The trip gets another coordinator while the first one's execute is on its way. */
  async function replacedBeforeExecute() {
    const s = await r.stop(), a = await r.worker(s);
    const hold = gate(), held = r.ownerFault(s.link, "execute", { hold: hold.opened });
    const run = a.run(); run.catch(() => {});
    await held.arrived();
    await w.root.all("UPDATE public.roam_trip_coordinators SET principal=$2 WHERE trip=$1", [s.trip, s.outsider]);
    hold.open();
    return { s, run };
  }
  async function nobodyCanAct(s: Stop, job: string) {
    assert.deepEqual(r.ownerCalls(s.link, "execute").map((c) => [c.status, c.data]), [[403, { error: "forbidden" }]]);
    const d = await settled(s, null);
    assert.deepEqual([d.jobs[0]!.state, d.native[0]!.state], [job, "fenced"]);
    for (const op of ["reserve", "execute"])
      assert.deepEqual(await coordinate(s, op, { operation: s.operation, review: d.jobs[0]!.review }, s.outsider), { error: "forbidden" });
    await settled(s, null);
  }
  it("the trip's coordinator is replaced between reserve and execute: the earlier principal can no longer act and the new one inherits nothing", async () => {
    const { s, run } = await replacedBeforeExecute();
    // 4434 closed the job at the change, so the worker has no lease left to finish it with. It says so and changes nothing.
    await assert.rejects(run, /lease or outcome requires reconciliation/);
    await nobodyCanAct(s, "needs_review");
    assert.equal(await (await r.worker(s)).run(), "idle");
  });

  it("CONTROL: before 4434 the worker itself records that the replaced coordinator's operation is fenced", () => before4434(w, async () => {
    const { s, run } = await replacedBeforeExecute();
    assert.equal(await run, "fenced");
    await nobodyCanAct(s, "fenced");
  }));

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
    type Left = [job: string, leased: boolean, native: string | null, receipt: "none" | "native" | "native+job"];
    /** A fault on the wire: the worker lives, hears a failed request and stops. */
    const wire = (action: string, drop: "before" | "after") => async (s: Stop) => {
      r.ownerFault(s.link, action, { drop });
      await assert.rejects((await r.worker(s)).run(), /fetch failed/);
    };
    const points: Array<{ at: string; cut: (s: Stop) => Promise<unknown>; left: Left }> = [
      { at: "A1 worker process killed after its claim commits", cut: (s) => r.killedAt(s, "roam_core_claim", "after"), left: ["queued", true, null, "none"] },
      { at: "A2 reserve never delivered", cut: wire("reserve", "before"), left: ["queued", true, null, "none"] },
      { at: "A3 reply to reserve lost on the wire", cut: wire("reserve", "after"), left: ["queued", true, "reserved", "none"] },
      { at: "A3k worker process killed while reserve is in flight", cut: (s) => r.killedDuring(s, "reserve"), left: ["queued", true, "reserved", "none"] },
      { at: "A4 execute never delivered", cut: wire("execute", "before"), left: ["queued", true, "reserved", "none"] },
      { at: "A5 reply to execute lost on the wire", cut: wire("execute", "after"), left: ["queued", true, "submitted", "native"] },
      { at: "A5k worker process killed while execute is in flight", cut: (s) => r.killedDuring(s, "execute"), left: ["queued", true, "submitted", "native"] },
      { at: "A6 worker process killed before it records the outcome", cut: (s) => r.killedAt(s, "roam_core_finish_outcome", "before"), left: ["queued", true, "submitted", "native"] },
      { at: "A7 worker process killed after the outcome commits", cut: (s) => r.killedAt(s, "roam_core_finish_outcome", "after"), left: ["submitted", false, "submitted", "native+job"] },
    ];
    for (const p of points) {
      const s = await r.stop();
      await p.cut(s);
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
      assert.equal(r.ownerCalls(s.link, "execute").filter((c) => c.status === 200 || c.status === "lost").length, 1, `${p.at}: execute took effect once`);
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
        await r.killedAt(s, "roam_core_claim", "after");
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
    const [executing] = await r.ownerPids(s.link, "execute");
    await w.waitingOnLock(executing!);
    const booker = await w.session();
    const replace = booker.one<Json>("SELECT public.roam_replace_trip_draft($1,$2,$3) v", [s.booker, next, JSON.stringify({ ...s.proposal([s.booker]), previous: s.link })]);
    await w.waitingTogether(executing!, booker.pid);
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

  it("what the party approved ends while the reviewed dispatch is in transit: a late execute requests nothing, and undoing the change does not revive it", async () => {
    type Change = { what: string; refusal?: [number, string]; apply: (s: Stop) => Promise<unknown>; undo?: (s: Stop) => Promise<unknown> };
    const stale: [number, string] = [409, "review_selection_again"], spent: [number, string] = [403, "forbidden"];
    const changes: Change[] = [
      { what: "a member is removed from the trip",
        apply: (s) => w.root.all("UPDATE public.trip_members SET status='removed' WHERE trip_id=$1 AND user_id=$2", [s.trip, s.guest]),
        undo: (s) => w.root.all("UPDATE public.trip_members SET status='accepted' WHERE trip_id=$1 AND user_id=$2", [s.trip, s.guest]) },
      { what: "a member leaves the trip",
        apply: (s) => w.root.all("DELETE FROM public.trip_members WHERE trip_id=$1 AND user_id=$2", [s.trip, s.guest]),
        undo: (s) => w.root.all("INSERT INTO public.trip_members(trip_id,user_id,status) VALUES ($1,$2,'accepted')", [s.trip, s.guest]) },
      { what: "the stop is edited",
        apply: (s) => w.root.all("UPDATE public.trip_plan_items SET title='Park, east side', version=version+1 WHERE id=$1", [s.item]) },
      { what: "the stop is removed from the plan",
        apply: (s) => w.root.all("UPDATE public.trip_plan_items SET removed_at=clock_timestamp() WHERE id=$1", [s.item]),
        undo: (s) => w.root.all("UPDATE public.trip_plan_items SET removed_at=NULL WHERE id=$1", [s.item]) },
      { what: "one member blocks another",
        apply: (s) => w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [s.guest, s.booker]),
        undo: (s) => w.root.all("DELETE FROM public.blocks WHERE blocker_id=$1 AND blocked_id=$2", [s.guest, s.booker]) },
      { what: "the host blocks a member",
        apply: (s) => w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [s.host, s.guest]),
        undo: (s) => w.root.all("DELETE FROM public.blocks WHERE blocker_id=$1 AND blocked_id=$2", [s.host, s.guest]) },
      { what: "the booker withdraws their own approval", refusal: spent,
        apply: (s) => s.action(s.booker, "revoke"),
        undo: (s) => s.action(s.booker, "consent", { checkpoint: 1 }) },
      { what: "the booker withdraws the delegation", refusal: spent,
        apply: (s) => coordinate(s, "undelegate", {}, s.booker) },
    ];
    for (const c of changes) {
      const s = await r.stop(), a = await r.worker(s);
      const hold = gate(), held = r.ownerFault(s.link, "execute", { hold: hold.opened });
      const run = a.run(); run.catch(() => {});
      await held.arrived();
      await c.apply(s);
      hold.open();
      const result = await run;
      const reply = r.ownerCalls(s.link, "execute").at(-1)!;
      console.log(`# roam late execute | ${c.what} | owner -> ${reply.status} ${JSON.stringify(reply.data)} | job ${result}`);
      assert.equal(result, "fenced", c.what);
      assert.deepEqual([reply.status, reply.data], [(c.refusal ?? stale)[0], { error: (c.refusal ?? stale)[1] }], c.what);
      let d = await settled(s, null);
      assert.equal(d.native[0]!.state, "fenced", c.what);
      assert.equal(d.seats, 0, c.what);

      // The change is taken back. The reviewed operation stays spent and no worker picks it up.
      await c.undo?.(s);
      const review = d.jobs[0]!.review;
      for (const op of ["reserve", "execute"]) {
        const again = await coordinate(s, op, { operation: s.operation, review });
        assert.ok(again.error || (again.state === "fenced" && again.receipt === null), `${c.what}: ${op} -> ${JSON.stringify(again)}`);
      }
      assert.equal(await (await r.worker(s)).run(), "idle", c.what);
      d = await settled(s, null);
      assert.deepEqual(d.calendars, { booker: 0, guest: 0, outsider: 0, principal: 0 }, c.what);
    }
  });

  it("the outing ends while the dispatch is in transit: the owner's refusal is the receipt, it is recorded once, and nobody is seated", async () => {
    const s = await r.stop(), a = await r.worker(s);
    const hold = gate(), held = r.ownerFault(s.link, "execute", { hold: hold.opened });
    const run = a.run(); run.catch(() => {});
    await held.arrived();
    assert.equal((await s.hostAction("end")).outcome, "ended");
    hold.open();
    // The job closes: the owner answered. What it answered is a refusal, kept like any other receipt.
    assert.equal(await run, "submitted");
    const d = await s.durable(), refusal = d.jobs[0]!.receipt as Json;
    assert.deepEqual([refusal.action, refusal.outcome, refusal.requestId, refusal.party], ["request", "ended", null, null]);
    assert.deepEqual([d.linkReceipt, d.native.map((n) => [n.state, n.receipt]), d.parties, d.seats], [refusal, [["submitted", refusal]], [], 0]);
    assert.deepEqual(d.calendars, { booker: 0, guest: 0, outsider: 0, principal: 0 });
    for (const op of ["execute", "reconcile"]) {
      const again = await coordinate(s, op, { operation: s.operation, review: d.jobs[0]!.review });
      assert.deepEqual([again.state, again.receipt, again.active], ["submitted", refusal, false], op);
    }
    assert.equal(await (await r.worker(s)).run(), "idle");
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_parties WHERE outing_id=$1", [s.outing]), 0);
  });

  it("a member's removal from the trip holds the link while execute waits: execute then finds no approval, and no request is made", async () => {
    const s = await r.stop(), a = await r.worker(s);
    const hold = gate(), held = r.ownerFault(s.link, "execute", { hold: hold.opened });
    const run = a.run(); run.catch(() => {});
    await held.arrived();
    const organiser = await w.session("owner");
    await organiser.all("BEGIN");
    await organiser.all("UPDATE public.trip_members SET status='removed' WHERE trip_id=$1 AND user_id=$2", [s.trip, s.guest]);
    hold.open();
    await w.waitingOnLock((await r.ownerPids(s.link, "execute"))[0]!);
    assert.equal(await s.request(), null, "nothing is visible while execute waits");
    await organiser.all("COMMIT");
    assert.equal(await run, "fenced");
    const d = await settled(s, null);
    assert.deepEqual([d.jobs[0]!.state, d.native[0]!.state, d.delegations, d.consented], ["fenced", "fenced", 0, [s.booker]]);
    // Rejoining is not approval. The member must approve and the booker must review again.
    await w.root.all("UPDATE public.trip_members SET status='accepted' WHERE trip_id=$1 AND user_id=$2", [s.trip, s.guest]);
    assert.equal((await s.enqueue()).error, "party_review_required");
    assert.equal((await s.action(s.guest, "consent", { checkpoint: 1 })).consentCount, 2);
    const fresh = await s.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, s.operation);
    assert.equal(await (await r.worker(s)).run(), "submitted");
    await settled(s, (await s.durable()).jobs.find((j) => j.operation === fresh.operation)!.receipt);
  });

  it("a withdrawn and re-given delegation leaves the earlier job unable to act; only the new operation requests", async () => {
    const s = await r.stop();
    await r.killedAt(s, "roam_core_claim", "after");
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
    assert.deepEqual([replay.state, replay.receipt, replay.active], ["submitted", receipt, false], "the replay reads the request it made and that it no longer stands");
    assert.deepEqual((await s.action(s.booker, "submit")).receipt, receipt);
    assert.equal(await (await r.worker(s)).run(), "idle");
    d = await s.durable();
    assert.equal(d.seats, 0);
    assert.deepEqual(d.calendars, { booker: 0, guest: 0, outsider: 0, principal: 0 });
    assert.deepEqual(d.parties.map((p) => p.state), ["withdrawn"]);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_admission_receipts WHERE outing_id=$1 AND command->>'action'='request'", [s.outing]), 1);
  });


  it("withdrawn and restored while the dispatch is in transit: lost approval stays lost, and a change that left no record lets the dispatch run", async () => {
    const member = (status: string) => (s: Stop) => w.root.all("UPDATE public.trip_members SET status=$3 WHERE trip_id=$1 AND user_id=$2", [s.trip, s.guest, status]);
    const block = (from: "guest" | "host", to: "booker" | "guest") => ({
      apply: (s: Stop) => w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [s[from], s[to]]),
      restore: (s: Stop) => w.root.all("DELETE FROM public.blocks WHERE blocker_id=$1 AND blocked_id=$2", [s[from], s[to]]) });
    type Round = { what: string; apply: (s: Stop) => Promise<unknown>; restore: (s: Stop) => Promise<unknown>; runs: boolean; refusal?: [number, string] };
    const rounds: Round[] = [
      // Each of these removes a member's approval, and with it the delegation. Putting the member back does not put either back.
      { what: "a member is removed from the trip and added back", apply: member("removed"), restore: member("accepted"), runs: false },
      { what: "a member leaves the trip and rejoins",
        apply: (s) => w.root.all("DELETE FROM public.trip_members WHERE trip_id=$1 AND user_id=$2", [s.trip, s.guest]),
        restore: (s) => w.root.all("INSERT INTO public.trip_members(trip_id,user_id,status) VALUES ($1,$2,'accepted')", [s.trip, s.guest]), runs: false },
      { what: "a member is removed, added back and approves again", apply: member("removed"),
        restore: async (s) => { await member("accepted")(s); assert.equal((await s.action(s.guest, "consent", { checkpoint: 1 })).consentCount, 2); }, runs: false },
      { what: "a guest withdraws approval and approves again", apply: (s) => s.action(s.guest, "revoke"),
        restore: async (s) => assert.equal((await s.action(s.guest, "consent", { checkpoint: 1 })).consentCount, 2), runs: false },
      { what: "the booker withdraws approval and approves again", apply: (s) => s.action(s.booker, "revoke"),
        restore: async (s) => assert.equal((await s.action(s.booker, "consent", { checkpoint: 1 })).consentCount, 2), runs: false },
      // The delegation is withdrawn and a new one given. The dispatch in transit belongs to the old one.
      { what: "the booker withdraws the delegation and delegates again", apply: (s) => coordinate(s, "undelegate", {}, s.booker),
        restore: async (s) => assert.equal((await s.enqueue()).state, "queued"), runs: false, refusal: [409, "party_review_required"] },
      // A block ends an unsent permission for good. Unblocking does not bring it back.
      { what: "one member blocks another and unblocks", ...block("guest", "booker"), runs: false },
      { what: "the host blocks a member and unblocks", ...block("host", "guest"), runs: false },
      // CURRENT BEHAVIOUR, pinned. This touches neither an approval nor the delegation, so once it is undone nothing
      // shows that it happened, and the dispatch in transit makes its request. No product path restores a removed stop.
      { what: "the stop is removed from the plan and restored",
        apply: (s) => w.root.all("UPDATE public.trip_plan_items SET removed_at=clock_timestamp() WHERE id=$1", [s.item]),
        restore: (s) => w.root.all("UPDATE public.trip_plan_items SET removed_at=NULL WHERE id=$1", [s.item]), runs: true },
    ];
    for (const c of rounds) {
      const s = await r.stop(), a = await r.worker(s);
      const hold = gate(), held = r.ownerFault(s.link, "execute", { hold: hold.opened });
      const run = a.run(); run.catch(() => {});
      await held.arrived();
      await c.apply(s);
      // While the change stands the owner refuses the reviewed scope. That refusal is not recorded anywhere.
      if (c.runs) assert.deepEqual(await coordinate(s, "reconcile", { operation: s.operation, review: (await s.durable()).jobs[0]!.review }), { error: "review_selection_again" }, c.what);
      await c.restore(s);
      hold.open();
      const result = await run;
      const reply = r.ownerCalls(s.link, "execute").at(-1)! as { status: number; data: Json };
      console.log(`# roam restored in transit | ${c.what} | owner -> ${reply.status} ${JSON.stringify(reply.data.error ?? reply.data.state)} | job ${result}`);
      const d = await s.durable(), old = d.jobs.find((j) => j.operation === s.operation)!;
      if (c.runs) {
        assert.deepEqual([result, reply.status, reply.data.state, reply.data.receipt.outcome], ["submitted", 200, "submitted", "pending"], c.what);
        await settled(s, old.receipt);
        assert.deepEqual([d.delegations, d.consented.length, d.seats], [1, 2, 0], c.what);
      } else {
        assert.deepEqual([result, reply.status, reply.data], ["fenced", ...(c.refusal ?? [403, "forbidden"]).slice(0, 1), { error: (c.refusal ?? [403, "forbidden"])[1] }], c.what);
        assert.deepEqual([old.state, old.receipt, d.native.find((n) => n.state !== "fenced") ?? null], ["fenced", null, null], c.what);
        await settled(s, null);
        assert.equal(d.seats, 0, c.what);
      }
    }
  });

  it("a host's approval and a withdrawal that cross: the one that commits first decides, in both orders", async () => {
    const command = (x: { one: (sql: string, args: unknown[]) => Promise<unknown> }, s: Stop, actor: string, body: Json) =>
      x.one("SELECT public.roam_admission_command($1,$2,$3,$4) v", [s.outing, actor, randomUUID(), JSON.stringify(body)]) as Promise<Json>;
    const approval = (s: Stop) => ({ action: "approve", checkpoint: 1, bookerId: s.booker, requestId: s.link, party: 2 });
    const kinds = [
      { what: "a guest withdraws consent", act: (x: any, s: Stop) => x.one("SELECT public.roam_trip_action($1,$2,'revoke','{}') v", [s.guest, s.link]) as Promise<Json>,
        took: (v: Json) => v.myConsent === false },
      { what: "the booker withdraws the request", act: (x: any, s: Stop) => command(x, s, s.booker, { action: "withdraw", requestId: s.link }),
        took: (v: Json) => v.outcome === "withdrawn" },
    ];
    const pending = async () => { const s = await r.stop(); assert.equal(await (await r.worker(s)).run(), "submitted"); return s; };
    const none = { booker: 0, guest: 0, outsider: 0, principal: 0 };
    for (const [n, k] of kinds.entries()) {
      // The withdrawal is in its transaction when the approval arrives. The approval waits, then seats nobody.
      let s = await pending();
      let other = await w.session(), host = await w.session();
      await other.all("BEGIN");
      assert.ok(k.took(await k.act(other, s)), k.what);
      let approve = command(host, s, s.host, approval(s));
      await w.waitingOnLock(host.pid);
      await other.all("COMMIT");
      assert.deepEqual(n === 0 ? await approve : (await approve).outcome, n === 0 ? { error: "party_review_required" } : "unavailable", k.what);
      let d = await s.durable();
      assert.deepEqual([d.parties.map((p) => p.state), d.seats, d.calendars], [[n === 0 ? "pending" : "withdrawn"], 0, none], k.what);

      // The approval has made its last write when the withdrawal arrives. The withdrawal waits behind it.
      s = await pending();
      other = await w.session(); host = await w.session();
      const stop = await w.hold(AFTER_APPROVAL_WRITTEN);
      approve = command(host, s, s.host, approval(s));
      await w.waitingOnLock(host.pid);
      const late = k.act(other, s);
      await w.waitingTogether(host.pid, other.pid);
      await stop.release();
      assert.equal((await approve).outcome, "approved", k.what);
      assert.ok(k.took(await late), k.what);
      d = await s.durable();
      if (n === 1) assert.deepEqual([d.parties.map((p) => p.state), d.seats, d.calendars], [["withdrawn"], 0, none], k.what);
      else {
        // A member's consent withdrawn after the host approved takes the outing off every member's calendar and
        // holds the party's places for a short time, then releases them. The booker can release them sooner.
        assert.deepEqual([d.parties.map((p) => p.state), d.seats, d.calendars, d.consented], [["reconfirm"], 2, none, [s.booker]], k.what);
        assert.equal((await command(r.service, s, s.booker, { action: "withdraw", requestId: s.link })).outcome, "withdrawn");
        assert.equal((await s.durable()).seats, 0);
      }
      assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_admission_receipts WHERE outing_id=$1 AND command->>'action'='request'", [s.outing]), 1, k.what);
    }
  });

  // Decision 7 in the README. How the hold ends on its own is in roamWithdrawalHold.db.test.ts.
  it("after the host approved, a guest who withdraws consent is freed at once, and the places are held until the party confirms again or the booker withdraws", async () => {
    const none = { booker: 0, guest: 0, outsider: 0, principal: 0 };
    const s = await r.stop();
    const told = (who: string) => w.root.all<Json>("SELECT event_type, actor_id, title||' '||body||' '||metadata::text AS words FROM public.notifications WHERE user_id=$1", [who]);
    assert.equal(await (await r.worker(s)).run(), "submitted");
    assert.equal((await s.approve()).outcome, "approved");
    const rival = await s.rival(), before = (await told(s.booker)).length;
    // Before the withdrawal the booker's check-in is only early, and the guest is held to this outing.
    assert.equal((await s.command(s.booker, { action: "checkin", checkpoint: 1, requestId: s.link, party: 2 })).outcome, "unavailable");
    assert.deepEqual(await rival.request(s.guest), { error: "other_commitment" });
    assert.equal((await s.action(s.guest, "revoke")).myConsent, false);
    let d = await s.durable();
    assert.deepEqual([d.parties.map((p) => p.state), d.seats, d.calendars, d.consented], [["reconfirm"], 2, none, [s.booker]]);
    // The host and the booker are each told once. The notice does not say who withdrew, and the guest gets none.
    const held = async (who: string) => (await told(who)).filter((n) => n.event_type === "roam.party_places_held");
    assert.equal((await told(s.host)).length, 1);
    assert.equal((await told(s.booker)).length, before + 1);
    for (const who of [s.host, s.booker]) {
      const [notice, ...more] = await held(who);
      assert.deepEqual([notice!.actor_id, notice!.words.includes(s.guest), more], [null, false, []]);
    }
    assert.deepEqual(await held(s.guest), []);

    // The guest is free: another outing in the same hours gets past the commitment check, as it does for someone
    // with no commitment, and stops at the next one (no reviewed card in this fixture).
    assert.deepEqual(await rival.request(s.guest), { error: "review_selection_again" });
    assert.deepEqual(await rival.request(s.outsider), { error: "review_selection_again" });
    // The request is still the booker's: the guest finds none of their own, and cannot act for the booker.
    assert.equal((await s.command(s.guest, { action: "withdraw", requestId: s.link })).outcome, "request_changed");
    assert.deepEqual(await s.command(s.guest, { action: "withdraw", requestId: s.link, bookerId: s.booker }), { error: "forbidden" });
    // The party cannot check in during the hold.
    assert.deepEqual(await s.command(s.booker, { action: "checkin", checkpoint: 1, requestId: s.link, party: 2 }), { error: "party_review_required" });

    // While the host blocks the booker nobody can approve again.
    await w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [s.host, s.booker]);
    assert.deepEqual(await s.action(s.guest, "consent", { checkpoint: 1 }), { error: "not_found" });
    d = await s.durable();
    assert.deepEqual([d.parties.map((p) => p.state), d.seats], [["reconfirm"], 2]);
    await w.root.all("DELETE FROM public.blocks WHERE blocker_id=$1 AND blocked_id=$2", [s.host, s.booker]);

    // The guest approves again inside the hold: the outing is back on both calendars and the guest is attending.
    assert.equal((await s.action(s.guest, "consent", { checkpoint: 1 })).consentCount, 2);
    d = await s.durable();
    assert.deepEqual([d.parties.map((p) => p.state), d.seats, d.calendars], [["approved"], 2, { ...none, booker: 1, guest: 1 }]);
    assert.deepEqual(await rival.request(s.guest), { error: "other_commitment" });
    // Or the booker withdraws, even while the host blocks them: the places are returned at once.
    assert.equal((await s.action(s.guest, "revoke")).myConsent, false);
    await w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [s.host, s.booker]);
    assert.equal((await s.command(s.booker, { action: "withdraw", requestId: s.link })).outcome, "withdrawn");
    assert.equal((await s.durable()).seats, 0);
    await w.root.all("DELETE FROM public.blocks WHERE blocker_id=$1 AND blocked_id=$2", [s.host, s.booker]);
    assert.deepEqual(await rival.request(s.guest), { error: "review_selection_again" });
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_admission_receipts WHERE outing_id=$1 AND command->>'action'='request'", [s.outing]), 1);
  });

  // Decision 6 in the README.
  it("a block ends the delegation, a member can withdraw approval while it stands, and after the unblock the dispatch in transit requests nothing", async () => {
    const s = await r.stop(), a = await r.worker(s);
    const hold = gate(), held = r.ownerFault(s.link, "execute", { hold: hold.opened });
    const run = a.run(); run.catch(() => {});
    await held.arrived();
    await w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [s.guest, s.booker]);
    let d = await s.durable();
    // The block only records that the review's approvals and permission have ended. The next call for the review applies it.
    assert.deepEqual(await w.root.all("SELECT approvals FROM public.roam_block_endings WHERE link=$1", [s.link]), [{ approvals: true }]);
    assert.deepEqual([d.consented.length, d.delegations], [2, 1], "nothing is stored on the review itself yet");
    // The link is out of scope while the block stands. A withdrawal is taken all the same, and answers with nothing else.
    for (const who of [s.guest, s.booker]) assert.deepEqual(await s.action(who, "revoke"), { id: s.link, myConsent: false, revoked: true });
    assert.deepEqual(await s.action(s.guest, "consent", { checkpoint: 1 }), { error: "not_found" });
    assert.deepEqual(await s.action(s.outsider, "revoke"), { error: "not_found" });
    assert.deepEqual((await s.durable()).consented, []);
    await w.root.all("DELETE FROM public.blocks WHERE blocker_id=$1 AND blocked_id=$2", [s.guest, s.booker]);
    hold.open();
    assert.equal(await run, "fenced");
    const reply = r.ownerCalls(s.link, "execute").at(-1)! as { status: number; data: Json };
    assert.deepEqual([reply.status, reply.data], [403, { error: "forbidden" }]);
    d = await s.durable();
    await settled(s, null);
    assert.deepEqual([d.consented.length, d.delegations, d.seats], [0, 0, 0]);

    // The booker's withdrawal of the delegation is not scope-checked: it answers under the same block too.
    const t = await r.stop(), b = await r.worker(t);
    const hold2 = gate(), held2 = r.ownerFault(t.link, "execute", { hold: hold2.opened });
    const run2 = b.run(); run2.catch(() => {});
    await held2.arrived();
    await w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [t.guest, t.booker]);
    assert.deepEqual(await coordinate(t, "undelegate", {}, t.booker), { delegated: false });
    await w.root.all("DELETE FROM public.blocks WHERE blocker_id=$1 AND blocked_id=$2", [t.guest, t.booker]);
    hold2.open();
    assert.equal(await run2, "fenced");
    await settled(t, null);
  });

  it("the trip changes organizer: both approvals stand while both stay members, and end when the former organizer leaves (13.B3)", async () => {
    const s = await r.stop(), before = await s.durable();
    assert.equal(before.delegations, 1);
    await w.root.all(`INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ($1,$2,'owner','accepted')
      ON CONFLICT(trip_id,user_id) DO UPDATE SET role='owner',status='accepted'`, [s.trip, s.booker]);
    // The two writes of an accepted handover (4291), in its order.
    const organiser = await w.session("owner");
    await organiser.all("BEGIN");
    await organiser.all(`UPDATE public.trip_members SET role=CASE WHEN user_id=$2 THEN 'owner'::public.member_role ELSE 'member'::public.member_role END,
      permissions_version=coalesce(permissions_version,0)+1,updated_at=statement_timestamp() WHERE trip_id=$1 AND user_id IN ($2,$3)`, [s.trip, s.guest, s.booker]);
    await organiser.all("UPDATE public.trips SET owner_id=$2 WHERE id=$1", [s.trip, s.guest]);
    await organiser.all("COMMIT");
    const handed = await s.durable();
    assert.deepEqual([handed.delegations, handed.consented], [before.delegations, before.consented]);

    await w.root.all("UPDATE public.trip_members SET status='left' WHERE trip_id=$1 AND user_id=$2", [s.trip, s.booker]);
    const left = await s.durable();
    assert.deepEqual([left.delegations, left.consented], [0, [s.guest]]);
    assert.notEqual(await (await r.worker(s)).run(), "submitted");
    await settled(s, null);
  });
});
