/**
 * PROPOSED (D14-1): dispatching the second stop of a Trail leaves the first stop's request approvable
 * (fixtures/trailTwoStopAdmissionProposal.sql, on top of 4333 and 4348), in a throwaway clone.
 * The control runs the same two stops on the installed digest and must see the host refused.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld } from "./bookingOwnerRoamWorld.ts";
import { pairWorld, pause, type PairWorld } from "./trailPairWorld.ts";
import { bodyOf, fixture, guardOf, headerOf, md5, migration } from "./proposalFixtures.ts";

const FN = "trail_dispatch_digest";
const LAYER = fixture("trailTwoStopAdmissionProposal"), UNDO = fixture("trailTwoStopAdmissionRollbackProposal");
const CATALOG = `SELECT jsonb_build_array(md5(prosrc),prosecdef,provolatile,proconfig,proacl::text,proowner) v FROM pg_proc
  WHERE oid='public.trail_dispatch_digest(public.trail_mixed_recoveries,text,jsonb,jsonb)'::regprocedure`;
const REVIEW = { error: "party_review_required" };

it("the two-stop digest differs from 4333 only by the uncovered amount, and its rollback is 4333's exact text", () => {
  const prior = bodyOf(migration(4333), FN), next = bodyOf(LAYER, FN);
  assert.equal(guardOf(LAYER), md5(prior));
  assert.equal(guardOf(UNDO), md5(next));
  assert.equal(bodyOf(UNDO, FN), prior);
  assert.equal(next, prior.replace("f.planned,f.uncovered,f.valid_until", "f.planned,f.valid_until"));
  assert.notEqual(next, prior);
  for (const file of [LAYER, UNDO]) assert.equal(headerOf(file, FN), headerOf(migration(4333), FN));
  // The only writer of a second dispatch (4305) changes nothing else on an existing share.
  assert.match(migration(4305), /ON CONFLICT\(trip,version,generation,payer\) DO UPDATE SET uncovered=excluded\.uncovered,closed_at=NULL;/);
});

describe("PROPOSED: a host can approve the first stop after the second was dispatched", { skip: !HAVE_DB }, () => {
  let w: World, x: PairWorld;
  before(async () => { w = await bookingOwnerWorld("two_stop"); x = await pairWorld(w, await roamWorld(w)); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const refused = async (sql: string, why: RegExp) => { await assert.rejects(w.root.all(sql), why); await w.root.all("ROLLBACK"); };
  const paused = async (sql: string) => { await pause(w); try { await w.root.all(sql); } finally { await pause(w, false); } };
  /** The first stop is sent and waits for its host. Then the booker dispatches the second stop and its worker funds it. */
  async function twoStops() {
    const { pairs } = await x.trail(2), [first, second] = pairs as [typeof pairs[0], typeof pairs[0]];
    assert.equal((await x.enqueue(first)).registered, true);
    await x.submit(first);
    const signed = await x.digest(first);
    assert.equal((await x.enqueue(second)).registered, true);
    await x.cover(second, 40);
    await x.reserve(second);
    assert.equal(await x.digest(first), signed);
    return { first, second };
  }

  it("CONTROL: on 4333 the second stop's funding makes the host's approval of the first impossible", async () => {
    const { first } = await twoStops();
    assert.deepEqual(await x.approve(first), REVIEW);
    assert.equal(await x.party(first), "pending");
    await x.cover(first, 0);
    assert.equal((await x.approve(first)).outcome, "approved", "the uncovered amount was the only reason");
  });

  it("installs only while Roam is paused and no paired request waits, once, and changes only the body", async () => {
    const { pairs: [p] } = await x.trail(), prior = await w.root.one<any>(CATALOG);
    assert.equal((await x.enqueue(p!)).registered, true);
    await x.submit(p!);
    const signed = await x.digest(p!);
    await refused(LAYER, /Pause the Roam owner/);
    await pause(w);
    await refused(LAYER, /still waits for its host/);
    assert.deepEqual(await w.root.one(CATALOG), prior);
    assert.equal(await x.digest(p!), signed, "nothing is signed again");
    await pause(w, false);
    assert.equal((await x.withdraw(p!)).outcome, "withdrawn");
    await paused(LAYER);
    const next = await w.root.one<any>(CATALOG);
    assert.equal(next[0], guardOf(UNDO));
    assert.deepEqual(next.slice(1), prior.slice(1));
    await pause(w);
    await refused(LAYER, /not the 4333 body/);
    await pause(w, false);
    assert.deepEqual(await w.root.one(CATALOG), next);
  });

  it("lets the host approve the first stop after the second was funded", async () => {
    const { first, second } = await twoStops();
    assert.equal((await x.approve(first)).outcome, "approved");
    assert.equal(await x.party(first), "approved");
    assert.equal(await x.party(second), undefined, "the second stop has sent nothing");
  });

  it("sends the first stop when the uncovered amount changes between the permit and the request", async () => {
    const { pairs: [p] } = await x.trail();
    assert.equal((await x.enqueue(p!)).registered, true);
    const c = await x.reserve(p!);
    assert.equal(await x.permit(p!, c), true);
    await x.cover(p!, 70);
    assert.equal((await x.act(p!, "execute", { operation: c.operation, review: c.review, claim: c.key })).state, "submitted");
    assert.equal((await x.withdraw(p!)).outcome, "withdrawn"); // nothing may wait when the rollback test starts
  });

  it("still refuses when the share, its limit, the approvals, the plan or the Buddy receipt changed", async () => {
    const { first: p } = await twoStops();
    const share = `public.trail_party_funding`, mine = `version='${p.version}'`;
    const review = "UPDATE public.test_trail_review SET", op = `UPDATE public.rab_owner_operations SET receipt=`;
    for (const [what, change, back] of [
      ["the share is closed", `UPDATE ${share} SET closed_at=clock_timestamp() WHERE ${mine}`, `UPDATE ${share} SET closed_at=NULL WHERE ${mine}`],
      ["the share is missing", `UPDATE ${share} SET generation=2 WHERE ${mine}`, `UPDATE ${share} SET generation=1 WHERE ${mine}`],
      ["the planned share changed", `UPDATE ${share} SET planned=planned+1 WHERE ${mine}`, `UPDATE ${share} SET planned=planned-1 WHERE ${mine}`],
      ["the currency changed", `UPDATE ${share} SET currency='EUR' WHERE ${mine}`, `UPDATE ${share} SET currency='USD' WHERE ${mine}`],
      ["the limit changed", `UPDATE ${share} SET valid_until=valid_until+1 WHERE ${mine}`, `UPDATE ${share} SET valid_until=valid_until-1 WHERE ${mine}`],
      ["another payer was added", `INSERT INTO ${share}(trip,request,version,generation,payer,currency,planned,uncovered,valid_until)
        SELECT trip,request,version,generation,'${p.s.guest}',currency,1,0,valid_until FROM ${share} WHERE ${mine}`, `DELETE FROM ${share} WHERE ${mine} AND payer='${p.s.guest}'`],
      ["a member decided again", `UPDATE public.trail_itinerary_contributions SET revision=2 WHERE ${mine} AND person='${p.s.guest}'`,
        `UPDATE public.trail_itinerary_contributions SET revision=1 WHERE ${mine} AND person='${p.s.guest}'`],
      ["the plan changed", `${review} reviewed=reviewed||'{"note":1}' WHERE for_${mine}`, `${review} reviewed=reviewed-'note' WHERE for_${mine}`],
      ["the review is no longer approved", `${review} approved=false WHERE for_${mine}`, `${review} approved=true WHERE for_${mine}`],
      ["the Buddy receipt changed", `${op}receipt||'{"other":true}' WHERE id='${p.rab}'`, `${op}receipt-'other' WHERE id='${p.rab}'`],
    ] as const) {
      await x.seed(change);
      assert.deepEqual(await x.approve(p), REVIEW, what);
      assert.equal(await x.party(p), "pending", what);
      await x.seed(back);
    }
    assert.equal((await x.approve(p)).outcome, "approved", "every change was taken back");
  });

  it("rolls back to the exact 4333 body only while nothing waits, refuses a second rollback, and installs again", async () => {
    const { pairs: [p] } = await x.trail(), next = await w.root.one<any>(CATALOG);
    assert.equal((await x.enqueue(p!)).registered, true);
    await x.submit(p!);
    await refused(UNDO, /Pause the Roam owner/);
    await pause(w);
    await refused(UNDO, /still waits for its host/);
    await pause(w, false);
    assert.deepEqual(await w.root.one(CATALOG), next);
    assert.equal((await x.approve(p!)).outcome, "approved", "the refused rollback left the request answerable");
    await paused(UNDO);
    assert.equal((await w.root.one<any>(CATALOG))[0], guardOf(LAYER));
    await pause(w);
    await refused(UNDO, /not the two-stop body/);
    await w.root.all(LAYER);
    await pause(w, false);
    assert.deepEqual(await w.root.one(CATALOG), next);
  });
});
