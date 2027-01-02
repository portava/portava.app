/**
 * What the INSTALLED owner already guarantees while an admitted party confirms again after a moved
 * meeting. No proposal is loaded: these pass on the release as it is, and a change to reconfirmation
 * (the co-host proposal, a deadline rule, a release rule) has to keep them passing.
 *
 * The approved deadline, release and stale-approval rules of 2026-12-22 are the expectations here.
 * Late individual withdrawal and its 600 seconds are covered by roamWithdrawalHold.db.test.ts.
 */
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { reconfirmWorld, type ReconfirmWorld } from "./bookingReconfirmWorld.ts";

describe("Installed: an admitted party confirming again after a moved meeting", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld, x: ReconfirmWorld;
  before(async () => {
    w = await bookingOwnerWorld("reconfirm_regression");
    r = await roamWorld(w);
    x = reconfirmWorld(w, r);
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  /** The host moves the meeting: a material change at the outing's current checkpoint. */
  async function move(s: Stop, minutes = 64) {
    const checkpoint = await x.cohosts(s).checkpoint();
    assert.equal((await s.hostAction("move", { meeting: `Gate ${checkpoint + 1}`, meetUntil: at(minutes), checkpoint })).outcome, "moved");
    return checkpoint + 1;
  }

  it("a second and a third move while the party confirms again never extend its deadline, and end the approvals given so far", async () => {
    const s = await r.stop();
    await x.admit(s);
    await move(s);
    const first = await x.facts(s);
    assert.deepEqual([first.state, first.outingCheckpoint, first.partyCheckpoint, first.seats], ["reconfirm", 2, 1, 2]);
    assert.ok(first.left > 0 && first.left <= first.reconfirmSeconds);
    assert.equal((await s.action(s.guest, "consent", { checkpoint: 2 })).myConsent, true);
    await x.older(s, 20);
    const aged = (await x.facts(s)).deadline;
    await move(s, 63);
    await move(s, 62);
    const later = await x.facts(s);
    assert.deepEqual([later.state, later.outingCheckpoint, later.deadline, later.seats], ["reconfirm", 4, aged, 2]);
    // An approval of an earlier meeting place is refused, and the one given for it does not count now.
    assert.deepEqual(await s.action(s.guest, "consent", { checkpoint: 3 }), { error: "review_selection_again" });
    assert.equal((await s.action(s.booker, "consent", { checkpoint: 4 })).myConsent, true);
    assert.deepEqual((await s.durable()).consented, [s.booker]);
    assert.deepEqual(await x.accept(s, 4), { error: "party_review_required" });
    assert.equal((await s.action(s.guest, "consent", { checkpoint: 4 })).myConsent, true);
    assert.equal((await x.accept(s, 4)).outcome, "approved");
    await x.once(s);
  });

  it("an acceptance at the deadline is too late, the places are released and the link that ran out cannot ask again", async () => {
    const late = await r.stop(), inside = await r.stop();
    for (const s of [late, inside]) {
      await x.admit(s);
      await move(s);
      for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint: 2 })).myConsent, true);
    }
    await x.older(inside, 40);
    await w.root.all("UPDATE public.roam_parties SET deadline=clock_timestamp() WHERE outing_id=$1", [late.outing]);
    assert.equal((await x.accept(late, 2)).outcome, "no_active_change");
    assert.equal((await x.accept(inside, 2)).outcome, "approved");
    const f = await x.facts(late);
    assert.deepEqual([f.state, f.shown, f.seats, (await x.facts(inside)).seats], ["reconfirm", "expired", 0, 2]);
    assert.deepEqual(await late.command(late.booker, { action: "request", checkpoint: 2, party: 2 }), { error: "review_selection_again" });
    assert.equal(await x.dispatch(late), "idle");
    await x.once(late);
  });

  it("a party that only partly confirmed before the deadline is released, and the rest of its approvals arrive too late", async () => {
    const s = await r.stop();
    await x.admit(s);
    await move(s);
    assert.equal((await s.action(s.booker, "consent", { checkpoint: 2 })).myConsent, true);
    await x.older(s, 61);
    assert.deepEqual([(await x.facts(s)).shown, (await x.facts(s)).seats], ["expired", 0]);
    assert.deepEqual(await s.action(s.guest, "consent", { checkpoint: 2 }), { error: "review_selection_again" });
    assert.deepEqual(await x.accept(s, 2), { error: "party_review_required" });
    assert.deepEqual([(await x.facts(s)).shown, (await x.facts(s)).seats], ["expired", 0]);
  });

  it("an acceptance sent twice at once, and again under its first key, confirms one party once", async () => {
    const s = await r.stop();
    await x.admit(s);
    await move(s);
    for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint: 2 })).myConsent, true);
    const key = randomUUID(), body = { action: "accept_move", checkpoint: 2, requestId: s.link };
    const [a, b] = await Promise.all([x.keyed(s, s.booker, key, body), x.keyed(s, s.booker, randomUUID(), body)]);
    assert.deepEqual([a.outcome, b.outcome].sort(), ["approved", "no_active_change"]);
    assert.deepEqual(await x.keyed(s, s.booker, key, body), a);
    assert.deepEqual([(await x.facts(s)).state, (await x.facts(s)).seats], ["approved", 2]);
    for (let n = 0; n < 3; n++) assert.equal(await x.dispatch(s), "idle");
    await x.once(s);
  });

  it("the booker's decline releases the places at once, whichever of it and an acceptance arrives first", async () => {
    const s = await r.stop();
    await x.admit(s);
    await move(s);
    for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint: 2 })).myConsent, true);
    const [accepted, withdrawn] = await Promise.all([
      x.keyed(s, s.booker, randomUUID(), { action: "accept_move", checkpoint: 2, requestId: s.link }),
      x.keyed(s, s.booker, randomUUID(), { action: "withdraw", requestId: s.link }),
    ]);
    assert.equal(withdrawn.outcome, "withdrawn", JSON.stringify(withdrawn));
    assert.ok(["approved", "no_active_change"].includes(accepted.outcome), JSON.stringify(accepted));
    assert.deepEqual([(await x.facts(s)).state, (await x.facts(s)).seats], ["withdrawn", 0]);
    assert.equal((await x.accept(s, 2)).outcome, "no_active_change");
    await x.once(s);
  });

  it("places released at the deadline go to another party, and the earlier party's late approval takes none back", async () => {
    const s = await r.stop();
    await x.admit(s);
    await move(s);
    for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint: 2 })).myConsent, true);
    // The whole outing has four places. While the first party's two are kept, a party of four does not fit.
    const four = await x.walkIn(s, 4);
    assert.ok(["full", "waitlist"].includes(four.asked.outcome ?? four.asked.error), JSON.stringify(four.asked));
    await x.older(s, 61);
    assert.equal((await x.facts(s)).seats, 0);
    const taken = await x.walkIn(s, 4);
    assert.equal(taken.asked.outcome, "pending", JSON.stringify(taken.asked));
    assert.equal((await taken.approve()).outcome, "approved");
    assert.equal(await w.root.one<number>("SELECT public.roam_seats_used($1,clock_timestamp())::int", [s.outing]), 4);
    assert.equal((await x.accept(s, 2)).outcome, "no_active_change");
    assert.equal(await w.root.one<number>("SELECT public.roam_seats_used($1,clock_timestamp())::int", [s.outing]), 4);
    assert.equal((await x.facts(s)).shown, "expired");
  });

  it("control: a move leaves another outing's party and every earlier receipt as they were", async () => {
    const s = await r.stop(), other = await r.stop();
    await x.admit(s);
    await x.admit(other);
    const receipts = () => w.root.all(`SELECT action_key, command, outcome, recorded_at::text FROM public.roam_admission_receipts
      WHERE outing_id=ANY($1) AND command->>'action' IN ('request','approve') ORDER BY outing_id, recorded_at, action_key`, [[s.outing, other.outing]]);
    const before = await receipts(), link = (await s.durable()).linkReceipt;
    await move(s);
    const untouched = await x.facts(other);
    assert.deepEqual([untouched.state, untouched.outingCheckpoint, untouched.partyCheckpoint, untouched.seats], ["approved", 1, 1, 2]);
    assert.deepEqual(await receipts(), before);
    assert.deepEqual((await s.durable()).linkReceipt, link);
  });
});
