/**
 * The owner's decisions of 2026-12-22 on the booking owners outside P5 and
 * the paired replacement: the parts the installed database already keeps.
 *
 * Each decision names something to change and something to preserve. The
 * changes need a migration and are listed, with the tests that wait for it,
 * in docs/qualification/booking-recovery/owner-decisions-20261222.md. These
 * tests hold what must stay true before that migration and after it:
 * requests already made and their receipts, a confirmation and its replays,
 * failed payment attempts and the retry that follows them, and the length of
 * the late-withdrawal hold.
 *
 * Real PostgreSQL sessions and the installed owners, on synthetic rows in a
 * throwaway database. Time passes by moving a row's timestamps back.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { before4434, roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { buddyWorld, type BuddyWorld } from "./bookingOwnerBuddyWorld.ts";
import { age, attempt, attempts, coordinatorPermission } from "./bookingDecisionsWorld.ts";

type Json = Record<string, any>;
const MINUTE = 60;

/**
 * Decision 1, as a cutover step would run it: every grant that has sent no
 * request is ended with the statement 4363 already uses, so that the booker
 * has to hand over again. A link whose request was sent is not named.
 */
const FRESH_APPROVAL = `SELECT l.id, public.roam_coordinate(l.booker,l.id,'undelegate','{}') AS answer
  FROM public.roam_trip_links l
  WHERE l.receipt IS NULL AND EXISTS (SELECT FROM public.roam_delegations d WHERE d.link=l.id)
  ORDER BY l.id`;

describe("owner decisions of 2026-12-22, Roam: what the database already keeps", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld;
  before(async () => { w = await bookingOwnerWorld("decisions_roam"); r = await roamWorld(w); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const dispatch = async (s: Stop) => (await r.worker(s)).run();
  /** Workers for this stop's coordinator run until nothing is due. Their outcomes, in order. */
  async function drain(s: Stop) {
    const outcomes: string[] = [];
    for (let n = 0; n < 6; n++) { const v = await dispatch(s); if (v === "idle") return outcomes; outcomes.push(v); }
    return assert.fail(`still dispatching after ${outcomes}`);
  }
  /** The booker's grant is ended with the statement 4363 uses: fresh approval is required. */
  const endGrant = async (s: Stop) =>
    assert.deepEqual(await r.service.one<Json>("SELECT public.roam_coordinate($1,$2,'undelegate','{}') v", [s.booker, s.link]), { delegated: false });
  const requestsMade = async (s: Stop) => (await s.durable()).requests.filter((q) => q.action === "request").length;
  const consentAgain = (s: Stop, who: string) => s.action(who, "consent", { checkpoint: 1 });
  /** A member withdraws from an approved party: the places are held for 600 seconds from that moment. */
  async function withdrawnLate(s: Stop) {
    const from = Date.now();
    assert.equal((await s.action(s.guest, "revoke")).myConsent, false);
    const to = Date.now();
    const party = (await w.root.all<Json>(`SELECT state, (extract(epoch FROM deadline)*1000)::float8 AS until
      FROM public.roam_parties WHERE outing_id=$1 AND request_id=$2`, [s.outing, s.link]))[0]!;
    assert.equal(party.state, "reconfirm");
    assert.ok(party.until >= from + 600_000 - 1000 && party.until <= to + 600_000 + 1000, `held until ${party.until}, withdrawn between ${from} and ${to}`);
    assert.equal((await s.durable()).seats, 2, "the places are still the party's");
  }

  it("decision 1: fresh approval for every grant not yet used leaves sent requests, receipts and approvals as they were", async () => {
    // A request sent and waiting for the host, one the host admitted, a grant still queued,
    // a grant whose worker died holding the lease, and a review nobody handed over.
    const sent = await r.stop(), admitted = await r.stop(), queued = await r.stop(), leased = await r.stop(), proposal = await r.stop({ enqueue: false });
    assert.equal(await dispatch(sent), "submitted");
    assert.equal(await dispatch(admitted), "submitted");
    assert.equal((await admitted.approve()).outcome, "approved");
    await r.killedAt(leased, "roam_core_claim", "after");
    assert.deepEqual((await leased.durable()).jobs.map((j) => [j.state, j.leased]), [["queued", true]]);
    const kept = { sent: await sent.durable(), admitted: await admitted.durable(), proposal: await proposal.durable() };
    assert.equal(kept.sent.linkReceipt?.outcome, "pending");
    assert.deepEqual([kept.admitted.parties.map((p) => p.state), kept.admitted.seats], [["approved"], 2]);

    const ended = await w.root.all<Json>(FRESH_APPROVAL);
    assert.deepEqual(ended.map((e) => e.id).sort(), [queued.link, leased.link].sort(), "only the grants that sent nothing are named");
    for (const e of ended) assert.deepEqual(e.answer, { delegated: false });

    // What was sent or admitted is untouched, and so is the review nobody handed over.
    assert.deepEqual(await sent.durable(), kept.sent);
    assert.deepEqual(await admitted.durable(), kept.admitted);
    assert.deepEqual(await proposal.durable(), kept.proposal);
    assert.equal(await dispatch(sent), "idle");

    // The ended grants request nothing, also the one a dead worker had claimed. Every member's approval stands.
    await leased.leaseDue();
    for (const s of [queued, leased]) {
      assert.equal(await dispatch(s), "needs_review");
      const d = await s.durable();
      // Closing the job also closes its operation with the owner, so that it can never execute later.
      assert.deepEqual([d.delegations, d.requests, d.parties, d.linkReceipt, d.native.map((n) => [n.state, n.receipt]), d.jobs.map((j) => j.state)],
        [0, [], [], null, [["fenced", null]], ["needs_review"]]);
      assert.deepEqual([...d.consented].sort(), [...s.people].sort());
      assert.equal(await dispatch(s), "idle");
    }

    // Run again, the step finds nothing and changes nothing.
    const before = await queued.durable();
    assert.deepEqual(await w.root.all(FRESH_APPROVAL), []);
    assert.deepEqual(await queued.durable(), before);

    // The booker hands over again: a new operation, one request, and the earlier job stays closed.
    const fresh = await queued.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, queued.operation);
    assert.equal(await dispatch(queued), "submitted");
    assert.equal(await dispatch(queued), "idle");
    const d = await queued.durable();
    assert.deepEqual(Object.fromEntries(d.jobs.map((j) => [j.operation, j.state])), { [queued.operation]: "needs_review", [fresh.operation]: "submitted" });
    assert.deepEqual([d.requests.filter((q) => q.action === "request").length, d.parties.length, d.linkReceipt?.outcome], [1, 1, "pending"]);
    assert.deepEqual(await sent.durable(), kept.sent);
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

  it("decision 1, fresh approval: the booker hands over again on the members' approvals only while what they approved still stands", async () => {
    // Nothing changed: every member's approval is kept, and the booker's new handover is enough.
    const same = await r.stop();
    await endGrant(same);
    assert.equal((await same.enqueue()).state, "queued");

    // A member withdrew in the meantime: that member approves again first.
    const withdrew = await r.stop();
    await endGrant(withdrew);
    assert.equal((await withdrew.action(withdrew.guest, "revoke")).myConsent, false);
    assert.deepEqual(await withdrew.enqueue(), { error: "party_review_required" });
    assert.equal((await consentAgain(withdrew, withdrew.guest)).consentCount, 2);
    assert.equal((await withdrew.enqueue()).state, "queued");

    // The participants changed: a member left the trip and came back. Rejoining is not approval.
    const left = await r.stop();
    await endGrant(left);
    for (const status of ["removed", "accepted"])
      await w.root.all("UPDATE public.trip_members SET status=$3 WHERE trip_id=$1 AND user_id=$2", [left.trip, left.guest, status]);
    assert.deepEqual((await left.durable()).consented, [left.booker]);
    assert.deepEqual(await left.enqueue(), { error: "party_review_required" });
    assert.equal((await consentAgain(left, left.guest)).consentCount, 2);
    assert.equal((await left.enqueue()).state, "queued");

    // The terms changed: the host moved the meeting. Approval of the earlier terms hands nothing over.
    const moved = await r.stop();
    await endGrant(moved);
    const move = await moved.hostAction("move", { meeting: "North gate", meetUntil: new Date(Date.now() + 64 * 60_000).toISOString() });
    assert.deepEqual([move.outcome, move.checkpoint], ["moved", 2]);
    assert.deepEqual(await moved.enqueue(), { error: "party_review_required" });

    // The blocking rule stands: a block between two members ends their approvals for good, also once it is lifted.
    const blocked = await r.stop();
    await endGrant(blocked);
    await w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [blocked.guest, blocked.booker]);
    assert.ok((await blocked.enqueue()).error, "nothing is handed over while the block stands");
    await w.root.all("DELETE FROM public.blocks WHERE blocker_id=$1 AND blocked_id=$2", [blocked.guest, blocked.booker]);
    assert.equal((await blocked.action(blocked.booker, "read")).consentCount, 0);
    assert.deepEqual(await blocked.enqueue(), { error: "party_review_required" });
    for (const who of blocked.people) assert.equal((await consentAgain(blocked, who)).myConsent, true);
    assert.equal((await blocked.enqueue()).state, "queued");

    // Each handover makes one request. The job from before the grant ended is closed and makes none.
    for (const s of [same, withdrew, left, blocked]) {
      assert.deepEqual((await drain(s)).sort(), ["needs_review", "submitted"]);
      assert.equal(await requestsMade(s), 1);
    }
    assert.deepEqual(await drain(moved), ["needs_review"]);
    assert.equal(await moved.request(), null);
  });

  it("decision 2 follow-up: when the coordinator's permission ends, an approved booking stays and a late withdrawal still has its 600 seconds", async () => {
    const s = await r.stop();
    assert.equal(await dispatch(s), "submitted");
    assert.equal((await s.approve()).outcome, "approved");
    const approved = await s.durable();
    await w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp()-interval '1 second' WHERE trip=$1", [s.trip]);
    assert.deepEqual(await s.durable(), approved, "the end of the permission changes nothing that was approved");
    assert.equal(await dispatch(s), "idle");
    await withdrawnLate(s);
  });

  /** The permission runs out and is given again before any worker has looked at the job. */
  async function permissionLapsedAndBack() {
    const s = await r.stop();
    for (const seconds of [-1, 1200])
      await w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp()+make_interval(secs=>$2::double precision) WHERE trip=$1", [s.trip, seconds]);
    return s;
  }
  async function closedUnsent(s: Stop) {
    assert.equal(await s.request(), null);
    const d = await s.durable();
    assert.deepEqual([d.jobs.map((j) => j.state), d.parties, d.linkReceipt], [["needs_review"], [], null]);
  }
  /** Under the new permission the booker reviews and hands over again: a new operation, one request. */
  async function handedOverAgain(s: Stop) {
    const fresh = await s.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, s.operation);
    assert.deepEqual(await drain(s), ["submitted"]);
    const d = await s.durable();
    assert.deepEqual(Object.fromEntries(d.jobs.map((j) => [j.operation, j.state])), { [s.operation]: "needs_review", [fresh.operation]: "submitted" });
    assert.equal(await requestsMade(s), 1);
  }
  it("decision 2 follow-up: a permission that was ended and is given again does not revive the earlier job, and everyone approves again", async () => {
    const s = await permissionLapsedAndBack();
    // 4434 closed the job when the permission ended. No worker has to find it.
    await closedUnsent(s);
    assert.deepEqual(await drain(s), []);
    assert.deepEqual((await s.durable()).consented, []);
    assert.deepEqual(await s.enqueue(), { error: "party_review_required" });
    for (const who of s.people) assert.equal((await consentAgain(s, who)).myConsent, true);
    await handedOverAgain(s);
  });

  it("CONTROL: before 4434 the job of an ended permission waits for a worker to close it, and the approvals stay", () => before4434(w, async () => {
    const s = await permissionLapsedAndBack();
    assert.deepEqual(await drain(s), ["needs_review"]);
    await closedUnsent(s);
    await handedOverAgain(s);
  }));

  it("decision 4, jobs queued at installation: the grant has to end with the job, or approving again returns the closed job", async () => {
    const close = (s: Stop) => w.root.all("UPDATE public.roam_core_jobs SET state='needs_review',lease=NULL WHERE operation=$1 AND state='queued' RETURNING 1", [s.operation]);
    // Only the job row is closed. It requests nothing, and it is never sent again on its own.
    const closedOnly = await r.stop();
    assert.equal((await close(closedOnly)).length, 1);
    assert.deepEqual(await drain(closedOnly), []);
    // The stored grant still names that review, so the booker who approves again is handed the closed job.
    const again = await closedOnly.enqueue();
    assert.deepEqual([again.operation, again.state], [closedOnly.operation, "needs_review"]);
    assert.deepEqual(await drain(closedOnly), []);
    assert.equal(await closedOnly.request(), null);

    // The job is closed and its grant ended: approving again gives a new operation, and one request.
    const ended = await r.stop();
    assert.equal((await close(ended)).length, 1);
    await endGrant(ended);
    const fresh = await ended.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, ended.operation);
    assert.deepEqual(await drain(ended), ["submitted"]);
    assert.equal(await requestsMade(ended), 1);
    assert.deepEqual([...(await ended.durable()).consented].sort(), [...ended.people].sort());
  });

  it("price decision: a Roam outing stores no price or currency, so nothing payable can change under an approval", async () => {
    // What a member approves is the checkpoint. If a payable amount is ever stored for an outing, a change to it has to
    // end the approvals too (the owner's decision), and this test is the reminder.
    const money = await w.root.all<Json>(`SELECT table_name||'.'||column_name AS c FROM information_schema.columns
      WHERE table_schema='public' AND table_name IN ('roam_occurrences','roam_trip_links','roam_parties','roam_delegations','roam_core_jobs')
        AND column_name ~* '(price|currency|amount|fee|cost|minor|usd)' ORDER BY 1`);
    assert.deepEqual(money.map((m) => m.c), []);
    const stored = await w.root.one<number>(`SELECT count(*)::int FROM information_schema.columns
      WHERE table_schema='public' AND table_name IN ('roam_occurrences','roam_trip_links','roam_parties','roam_delegations','roam_core_jobs')`);
    assert.ok(stored > 20, `the five tables were read: ${stored} columns`);
  });

  it("decision 6: after a late withdrawal the party's places are held for 600 seconds", async () => {
    assert.equal(await w.root.one<number>("SELECT public.roam_withdrawal_hold_seconds()"), 600);
    const s = await r.stop();
    assert.equal(await dispatch(s), "submitted");
    assert.equal((await s.approve()).outcome, "approved");
    await withdrawnLate(s);
  });
});

describe("owner decisions of 2026-12-22, Buddy: what the database already keeps", { skip: !HAVE_DB }, () => {
  let w: World, r: BuddyWorld;
  before(async () => { w = await bookingOwnerWorld("decisions_buddy"); r = await buddyWorld(w); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { try { await r?.stopApi(); } finally { await w?.close(); } });

  /** An appointment the coordinator has confirmed for the traveler. */
  async function confirmed() {
    const a = await r.appointment(), op = randomUUID();
    assert.equal(await a.attest(op), "recorded");
    assert.equal(await a.reserve(op), "held");
    const done = await a.execute(op);
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    return { a, op, done };
  }

  it("decision 3: a confirmation made before the coordinator's permission was interrupted keeps its receipt on every replay", async () => {
    const { a, op, done } = await confirmed();
    await coordinatorPermission(w, a, false);
    assert.deepEqual(await a.execute(op), { raised: "source_not_authorized" });
    assert.deepEqual((await a.durable()).confirmations, [done.receipt], "the interruption does not undo what was confirmed");
    await coordinatorPermission(w, a, true);
    assert.deepEqual(await a.execute(op), done);
    assert.deepEqual(await a.action(op, "fence"), done);
    const read = await a.reconcile(op);
    assert.deepEqual([read.state, read.receipt], ["confirmed", done.receipt]);
    // The traveler's own confirmation of the same terms is still a replay of that receipt.
    const own = await a.quote(r.service, a.traveler, "confirm", 0);
    assert.deepEqual([own.replayed, own.receipt], [true, done.receipt]);
    const d = await a.durable();
    assert.deepEqual([d.status, d.confirmations, d.charges, d.notices, d.events, d.operations.map((o) => [o.state, o.receipt])],
      ["scheduled", [done.receipt], 0, 1, 1, [["confirmed", done.receipt]]]);
  });

  it("price decision: the price and terms of a reviewed Buddy offer cannot change in place, and an approval for another amount or currency reserves nothing", async () => {
    const a = await r.appointment(), op = randomUUID();
    assert.equal(await a.attest(op), "recorded");
    assert.equal(await a.reserve(op), "held");
    // The payable price, the place, the time, the length and the party of a quoted offer are fixed. New terms are a new offer with its own review.
    for (const change of ["reviewed_total_minor=reviewed_total_minor+100", "total_usd=total_usd+1", "rab_meeting_label='Elsewhere'",
      "rab_starts_at=rab_starts_at+interval '1 hour'", "duration_h=duration_h+1", "group_size=group_size+1"])
      await assert.rejects(w.root.all(`UPDATE public.rent_buddy_bookings SET ${change} WHERE id=$1`, [a.booking]), /immutable_appointment_terms/, change);
    assert.equal((await a.review()).review, a.reviewed, "the review still names the terms that were approved");
    const done = await a.execute(op);
    assert.equal(done.state, "confirmed", JSON.stringify(done));

    // An approval that names another amount, or another currency, is not an approval of this offer.
    const b = await r.appointment();
    const dearer = randomUUID(), foreign = randomUUID();
    await b.attest(dearer, r.service, { amount: b.terms.amount + 100 });
    const more = (await b.reserve(dearer, r.service, { amount: b.terms.amount + 100 })) as unknown as Json;
    assert.match(String(more.raised), /fresh_payer_approval_required|payer_evidence_required/, JSON.stringify(more));
    assert.equal(await b.attest(foreign), "recorded");
    const [sql, args] = b.statement.reserve(foreign);
    assert.ok(sql.includes("'USD'"));
    const other = await r.service.one<Json>(sql.replace("'USD'", "'EUR'"), args).then((v) => ({ raised: undefined, v }), (err: Error) => ({ raised: err.message, v: null }));
    assert.match(String(other.raised), /fresh_payer_approval_required|payer_evidence_required/, JSON.stringify(other));
    const d = await b.durable();
    assert.deepEqual([d.status, d.operations, d.confirmations, d.charges], ["requested", [], [], 0]);
  });

  it("decision 5: failed attempts stay on record, and the retry that follows them is the one capture", async () => {
    const { a, op, done } = await confirmed();
    assert.equal(await attempt(r, a, `declined-${op}`, 1, "failed"), "stored");
    assert.equal(await attempt(r, a, `abandoned-${op}`, 2, "canceled"), "stored");
    assert.equal(await a.charge(`paid-${op}`, r.service, 0, 3), "charged");
    const stored = [{ no: 1, state: "failed", captured: 0 }, { no: 2, state: "canceled", captured: 0 }, { no: 3, state: "succeeded", captured: 4000 }];
    assert.deepEqual(await attempts(w, a), stored);
    // The same request again is refused by its key and its attempt number, and changes nothing.
    assert.match(String(((await a.charge(`paid-${op}`, r.service, 0, 3)) as Json).raised), /rbbp_(key|attempt)_once/);
    assert.match(String(((await attempt(r, a, `declined-${op}`, 1, "failed")) as Json).raised), /rbbp_(key|attempt)_once/);
    assert.deepEqual(await attempts(w, a), stored);
    // Reconciliation reads every attempt, and the confirmation is the one made.
    const read = await a.reconcile(op);
    assert.deepEqual([read.receipt, read.attempts.map((x: Json) => [x.state, x.capturedMinor])], [done.receipt, [["failed", 0], ["canceled", 0], ["succeeded", 4000]]]);
    assert.deepEqual((await a.durable()).confirmations, [done.receipt]);
  });
});
