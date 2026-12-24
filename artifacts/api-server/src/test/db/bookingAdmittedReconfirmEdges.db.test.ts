/**
 * A change of co-hosts on an outing that already has parties: the edges around the rule that
 * fixtures/bookingRoamExpiryRehearsal.sql rehearses (an admitted party confirms again, on a deadline
 * that later changes never extend). That fixture is loaded unchanged into a throwaway clone.
 * bookingRoamExpiryRehearsal.db.test.ts holds the rule's own three tests; these do not repeat them.
 *
 * Nothing here is installed behaviour: every test depends on the rehearsal. The guarantees the
 * installed owner already gives after a moved meeting are in bookingReconfirmRegression.db.test.ts.
 */
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { reconfirmWorld, type ReconfirmWorld } from "./bookingReconfirmWorld.ts";

type Json = Record<string, any>;
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.sql`, import.meta.url), "utf8");

describe("Rehearsed co-host change with admitted parties: repeats, deadlines, races and recovery", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld, x: ReconfirmWorld;
  before(async () => {
    w = await bookingOwnerWorld("admitted_reconfirm");
    r = await roamWorld(w);
    await w.root.all(fixture("bookingRoamExpiryRehearsal"));
    x = reconfirmWorld(w, r);
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  /** The party is confirming again: places kept, a deadline no later than the outing's own reconfirmation length. */
  async function confirming(s: Stop, checkpoint: number, what: string, partyCheckpoint = 1) {
    const f = await x.facts(s);
    assert.deepEqual([f.state, f.shown, f.outingCheckpoint, f.partyCheckpoint, f.seats], ["reconfirm", "reconfirm", checkpoint, partyCheckpoint, 2], what);
    assert.ok(f.left > 0 && f.left <= f.reconfirmSeconds, `${what}: ${f.left} s left of ${f.reconfirmSeconds}`);
    return f;
  }

  for (const [how, change] of [
    ["joins", async (s: Stop) => { await x.cohosts(s).add(s.outsider); }],
    ["is removed by the host", async (s: Stop) => { await x.withCohost(s, s.outsider); await x.cohosts(s).remove(s.outsider); }],
  ] as const) {
    it(`a co-host who ${how} after the party was admitted: the party keeps its places and confirms again`, async () => {
      const s = await r.stop();
      if (how === "joins") await x.admit(s);
      await change(s);
      const checkpoint = await x.cohosts(s).checkpoint();
      await confirming(s, checkpoint, `a co-host ${how}`, checkpoint - 1);
      // An approval for the outing as it was is refused, from a member and from the booker.
      assert.deepEqual(await s.action(s.guest, "consent", { checkpoint: checkpoint - 1 }), { error: "review_selection_again" });
      assert.deepEqual(await x.accept(s, checkpoint - 1), { error: "party_review_required" });
      // The booker cannot confirm for the party while a member has not approved the new co-hosts.
      assert.deepEqual(await x.accept(s, checkpoint), { error: "party_review_required" });
      assert.equal((await s.action(s.booker, "consent", { checkpoint })).myConsent, true);
      assert.deepEqual(await x.accept(s, checkpoint), { error: "party_review_required" });
      assert.equal((await x.facts(s)).state, "reconfirm");
      assert.equal((await s.action(s.guest, "consent", { checkpoint })).myConsent, true);
      assert.equal((await x.accept(s, checkpoint)).outcome, "approved");
      const f = await x.facts(s);
      assert.deepEqual([f.state, f.partyCheckpoint, f.seats], ["approved", checkpoint, 2]);
      await x.once(s);
    });
  }

  it("a co-host who joins and leaves again restores the line-up, not the approval, and does not restart the time", async () => {
    const s = await r.stop(), h = x.cohosts(s);
    await x.admit(s);
    await h.add(s.outsider);
    const first = await confirming(s, 2, "a co-host joined");
    await h.remove(s.outsider);
    const second = await confirming(s, 3, "the co-host left again");
    assert.equal(second.deadline, first.deadline, "restoring the earlier co-hosts moved the deadline");
    assert.deepEqual(await s.action(s.guest, "consent", { checkpoint: 2 }), { error: "review_selection_again" });
    await x.confirmAll(s, 3);
    assert.equal((await x.facts(s)).state, "approved");
    await x.once(s);
  });

  it("further changes while the party confirms again end the approvals given so far and never extend the deadline", async () => {
    const s = await r.stop(), h = x.cohosts(s), another = await r.person("cohost");
    await x.admit(s);
    await h.add(s.outsider);
    const first = await confirming(s, 2, "a co-host joined");
    // One member approves the new co-hosts; then the hosts change again.
    assert.equal((await s.action(s.guest, "consent", { checkpoint: 2 })).myConsent, true);
    await x.older(s, 20);
    const aged = (await x.facts(s)).deadline;
    await h.add(another);
    await h.remove(s.outsider);
    const later = await confirming(s, 4, "two further changes");
    assert.equal(later.deadline, aged, "a further change moved the deadline");
    assert.ok(later.left <= first.reconfirmSeconds - 20);
    // The member's approval was for the second line-up. It does not count for the fourth.
    assert.equal((await s.action(s.booker, "consent", { checkpoint: 4 })).myConsent, true);
    assert.deepEqual((await s.durable()).consented, [s.booker]);
    assert.deepEqual(await x.accept(s, 4), { error: "party_review_required" });
    assert.equal((await s.action(s.guest, "consent", { checkpoint: 4 })).myConsent, true);
    assert.equal((await x.accept(s, 4)).outcome, "approved");
    await x.once(s);
  });

  it("two changes of co-hosts at once leave one deadline and no approval from before", async () => {
    const s = await r.stop(), h = x.cohosts(s), another = await r.person("cohost");
    await x.admit(s);
    await h.add(s.outsider);
    const first = await confirming(s, 2, "a co-host joined");
    await x.invited(s, another);
    const [removed, joined] = await Promise.all([
      x.keyed(s, s.host, randomUUID(), { action: "revoke_cohost", cohostId: s.outsider, checkpoint: 2 }),
      x.answer(s, another, 2),
    ]);
    // Both take the outing's row. Whichever comes second read a checkpoint that has moved and is told to look again.
    const done = [removed.outcome === "cohost_removed", joined.state === "accepted"].filter(Boolean).length;
    assert.ok(done >= 1, JSON.stringify([removed, joined]));
    const f = await confirming(s, 2 + done, "two changes at once");
    assert.equal(f.deadline, first.deadline);
    assert.deepEqual([await h.has(s.outsider), await h.has(another)], [removed.outcome !== "cohost_removed", joined.state === "accepted"]);
  });

  it("the deadline passes before everyone answers: the places are released and a late approval restores nothing", async () => {
    const s = await r.stop(), h = x.cohosts(s);
    await x.admit(s);
    await h.add(s.outsider);
    await confirming(s, 2, "a co-host joined");
    assert.equal((await s.action(s.booker, "consent", { checkpoint: 2 })).myConsent, true);
    await x.older(s, 61);
    let f = await x.facts(s);
    assert.deepEqual([f.state, f.shown, f.seats], ["reconfirm", "expired", 0]);
    assert.deepEqual(await s.action(s.guest, "consent", { checkpoint: 2 }), { error: "review_selection_again" });
    assert.deepEqual(await x.accept(s, 2), { error: "party_review_required" });
    // The link that ran out cannot ask again either: a new booking starts from a new review.
    assert.deepEqual(await s.command(s.booker, { action: "request", checkpoint: 2, party: 2 }), { error: "review_selection_again" });
    f = await x.facts(s);
    assert.deepEqual([f.shown, f.seats], ["expired", 0]);
    // Nothing a worker still holds brings the party back either.
    assert.equal(await x.dispatch(s), "idle");
    await x.once(s);
  });

  it("an acceptance at the deadline is too late; one inside it is in time", async () => {
    const late = await r.stop(), inside = await r.stop();
    for (const s of [late, inside]) {
      await x.admit(s);
      await x.cohosts(s).add(s.outsider);
      for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint: 2 })).myConsent, true);
    }
    // Forty of the sixty seconds have passed for one party. The other's deadline is this instant.
    await x.older(inside, 40);
    await w.root.all("UPDATE public.roam_parties SET deadline=clock_timestamp() WHERE outing_id=$1", [late.outing]);
    assert.equal((await x.accept(late, 2)).outcome, "no_active_change");
    assert.equal((await x.accept(inside, 2)).outcome, "approved");
    assert.deepEqual([(await x.facts(late)).seats, (await x.facts(inside)).seats], [0, 2]);
  });

  it("an acceptance whose answer is lost, sent again and sent twice at once confirms one party once", async () => {
    const s = await r.stop();
    await x.admit(s);
    await x.cohosts(s).add(s.outsider);
    for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint: 2 })).myConsent, true);
    const key = randomUUID(), body = { action: "accept_move", checkpoint: 2, requestId: s.link };
    const [a, b] = await Promise.all([x.keyed(s, s.booker, key, body), x.keyed(s, s.booker, randomUUID(), body)]);
    assert.deepEqual([a.outcome, b.outcome].sort(), ["approved", "no_active_change"]);
    // The same key again is the same answer, as a caller who never saw it would ask.
    assert.deepEqual(await x.keyed(s, s.booker, key, body), a);
    assert.equal((await x.accept(s, 2)).outcome, "no_active_change");
    assert.deepEqual([(await x.facts(s)).state, (await x.facts(s)).seats], ["approved", 2]);
    for (let n = 0; n < 3; n++) assert.equal(await x.dispatch(s), "idle");
    await x.once(s);
  });

  it("an acceptance and the booker's withdrawal at once end in one of the two, with the places counted to match", async () => {
    const s = await r.stop();
    await x.admit(s);
    await x.cohosts(s).add(s.outsider);
    for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint: 2 })).myConsent, true);
    const [accepted, withdrawn] = await Promise.all([
      x.keyed(s, s.booker, randomUUID(), { action: "accept_move", checkpoint: 2, requestId: s.link }),
      x.keyed(s, s.booker, randomUUID(), { action: "withdraw", requestId: s.link }),
    ]);
    assert.equal(withdrawn.outcome, "withdrawn", JSON.stringify(withdrawn));
    assert.ok(["approved", "no_active_change"].includes(accepted.outcome), JSON.stringify(accepted));
    const f = await x.facts(s);
    assert.deepEqual([f.state, f.seats], ["withdrawn", 0]);
    // A declined party is not brought back by an approval that was already on its way.
    assert.equal((await x.accept(s, 2)).outcome, "no_active_change");
    await x.once(s);
  });

  it("a member who withdraws while the party confirms again gets no extra 600 seconds; the booker's decline releases at once", async () => {
    const s = await r.stop();
    await x.admit(s);
    await x.cohosts(s).add(s.outsider);
    const first = await confirming(s, 2, "a co-host joined");
    assert.equal((await s.action(s.guest, "revoke")).myConsent, false);
    const held = await x.facts(s);
    assert.deepEqual([held.state, held.deadline, held.seats], ["reconfirm", first.deadline, 2], "a withdrawal moved the deadline of a party already confirming again");
    assert.equal((await s.command(s.booker, { action: "withdraw", requestId: s.link })).outcome, "withdrawn");
    assert.deepEqual([(await x.facts(s)).state, (await x.facts(s)).seats], ["withdrawn", 0]);
  });

  it("a party not yet approved cannot be approved on its request from before the change", async () => {
    const s = await r.stop(), h = x.cohosts(s);
    assert.equal(await x.dispatch(s), "submitted");
    await h.add(s.outsider);
    let f = await x.facts(s);
    assert.deepEqual([f.state, f.partyCheckpoint, f.outingCheckpoint, f.seats], ["pending", 1, 2, 0]);
    const approve = (checkpoint: number) => s.hostAction("approve", { bookerId: s.booker, requestId: s.link, party: 2, checkpoint });
    assert.deepEqual(await approve(1), { error: "party_review_required" });
    assert.deepEqual(await approve(2), { error: "party_review_required" });
    for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint: 2 })).myConsent, true);
    // Everybody approved the new co-hosts, and the booker has not yet accepted for the party.
    assert.equal((await approve(2)).outcome, "traveler_must_confirm_change");
    assert.equal((await x.accept(s, 2)).outcome, "pending");
    assert.equal((await approve(2)).outcome, "approved");
    f = await x.facts(s);
    assert.deepEqual([f.state, f.partyCheckpoint, f.seats], ["approved", 2, 2]);
    await x.once(s);
  });

  it("control: the same co-hosts, another outing and the earlier receipts are left alone", async () => {
    const s = await r.stop(), other = await r.stop();
    await x.admit(s);
    await x.admit(other);
    const receipts = () => w.root.all<Json>(`SELECT action_key, command, outcome, recorded_at::text FROM public.roam_admission_receipts
      WHERE outing_id=ANY($1) AND command->>'action' IN ('request','approve') ORDER BY outing_id, recorded_at, action_key`, [[s.outing, other.outing]]);
    const before = await receipts(), link = (await s.durable()).linkReceipt;
    // Removing somebody who is no co-host, and writing the same list back, change nothing.
    assert.equal((await s.hostAction("revoke_cohost", { cohostId: s.outsider, checkpoint: 1 })).outcome, "cohost_removed");
    await w.root.all("UPDATE public.roam_occurrences SET cohosts=cohosts WHERE id=$1", [s.outing]);
    let f = await x.facts(s);
    assert.deepEqual([f.state, f.outingCheckpoint, f.seats], ["approved", 1, 2]);
    await x.cohosts(s).add(s.outsider);
    f = await x.facts(s);
    assert.deepEqual([f.state, f.outingCheckpoint], ["reconfirm", 2]);
    const untouched = await x.facts(other);
    assert.deepEqual([untouched.state, untouched.outingCheckpoint, untouched.partyCheckpoint, untouched.seats], ["approved", 1, 1, 2]);
    assert.deepEqual(await receipts(), before);
    assert.deepEqual((await s.durable()).linkReceipt, link);
  });
});
