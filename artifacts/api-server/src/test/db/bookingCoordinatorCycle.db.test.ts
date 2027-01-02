/**
 * PROPOSED: a member's approval belongs to the coordinator arrangement the member was shown
 * (fixtures/bookingCoordinatorCycleProposal.sql, on top of the Roam and paired expiry rehearsals).
 * Real owners and real sessions in throwaway clones. Every schedule waits on the lock it names.
 */
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, gate, type Session, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { migration, rollback } from "./proposalFixtures.ts";
import { pause as roamPause } from "./trailPairWorld.ts";
import { LIST_FILE } from "../../scripts/renderTableRulings.js";
import { executeAccountDeletion } from "../../services/accountDeletion/AccountDeletionService.js";
import { interruptionHarness } from "../helpers/accountDeletionInterruption.js";
import { enableSyntheticDeletion } from "../helpers/permanentDeletionRollout.js";
import { openPressedLayoverDb, type PressedDb } from "./pressedLayoverDb.js";

type Json = Record<string, any>;
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.sql`, import.meta.url), "utf8");
const LAYER = "bookingCoordinatorCycleProposal", UNDO = "bookingCoordinatorCycleRollbackProposal";
const CONSENT = "SELECT public.roam_trip_action($1,$2,'consent',$3) v";
const PATCHED = `SELECT jsonb_object_agg(oid::regprocedure::text,jsonb_build_array(md5(pg_get_functiondef(oid)),proacl::text)) FROM pg_proc
  WHERE pronamespace='public'::regnamespace AND proname IN ('roam_trip_action','roam_end_removed_permission','trail_pair_revoke','roam_coordinate')`;

describe("PROPOSED: approvals belong to one coordinator cycle", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld;
  before(async () => {
    w = await bookingOwnerWorld("coordinator_cycle");
    r = await roamWorld(w);
    for (const name of ["bookingPairedExpiryRehearsal", LAYER]) await w.root.all(fixture(name));
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const read = (s: Stop, who: string) => s.action(who, "read");
  const consented = async (s: Stop) => [...(await s.durable()).consented].sort();
  const terms = (cycle?: string | null) => JSON.stringify({ checkpoint: 1, ...(cycle ? { cycle } : {}) });
  const approve = async (s: Stop, who: string) => s.action(who, "consent", { checkpoint: 1, cycle: (await read(s, who)).approvalCycle ?? undefined });
  const notices = (who: string) => w.root.all<Json>("SELECT * FROM public.notifications WHERE user_id=$1 AND event_type='roam.approval_ended' ORDER BY created_at", [who]);
  const replace = (s: Stop, principal: string, by: Pick<Session, "all"> = w.root) =>
    by.all("UPDATE public.roam_trip_coordinators SET principal=$2 WHERE trip=$1", [s.trip, principal]);
  const remove = (s: Stop, by: Pick<Session, "all"> = w.root) => by.all("DELETE FROM public.roam_trip_coordinators WHERE trip=$1", [s.trip]);
  const appoint = (s: Stop, principal: string, by: Pick<Session, "all"> = w.root) =>
    by.all("INSERT INTO public.roam_trip_coordinators(trip,principal,expires_at) VALUES ($1,$2,clock_timestamp()+interval '20 minutes')", [s.trip, principal]);
  const shorten = async (s: Stop) => {
    await w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp() WHERE trip=$1", [s.trip]);
    await w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp()+interval '20 minutes' WHERE trip=$1", [s.trip]);
  };
  /** Everybody approves the arrangement as it now is, the booker hands over, and exactly one request is made. */
  async function completes(s: Stop, coordinator: string) {
    for (const who of s.people) {
      assert.deepEqual(await s.enqueue(), { error: "party_review_required" }, "the booker could hand over without every member's new approval");
      assert.equal((await approve(s, who)).myConsent, true);
    }
    assert.equal((await s.enqueue()).state, "queued");
    assert.equal(await (await r.worker({ principal: coordinator })).run(), "submitted");
    assert.equal((await s.durable()).requests.filter((q) => q.action === "request").length, 1);
  }

  it("tells every member whose approval ended, and shows who the coordinator is now", async () => {
    const s = await r.stop(), other = await r.stop();
    const first = await read(s, s.guest);
    assert.equal(first.coordinator.id, s.principal);
    assert.ok(first.approvalCycle);
    assert.equal(first.approvalEndedAt, null);
    await replace(s, s.outsider);
    const handle = await w.root.one<string>("SELECT handle FROM public.profiles WHERE id=$1", [s.outsider]);
    for (const who of s.people) {
      const now = await read(s, who);
      assert.deepEqual([now.coordinator.id, now.coordinator.handle, now.myConsent, now.consentCount], [s.outsider, handle, false, 0]);
      assert.ok(now.approvalCycle && now.approvalEndedAt);
      const [notice, ...more] = await notices(who);
      assert.equal(more.length, 0);
      assert.deepEqual([notice!.category, notice!.title, notice!.action_url], ["plans", "Please confirm your place again", `/trip/${s.trip}`]);
      assert.match(notice!.body, /"Park" changed, so your approval ended\. Open the trip to see who the coordinator is now, then confirm again\./);
      assert.doesNotMatch(notice!.body + JSON.stringify(notice!.metadata), new RegExp(`${handle}|${s.outsider}|${s.principal}`), "the list names nobody");
    }
    for (const who of [s.principal, s.outsider, s.host, ...other.people]) assert.deepEqual(await notices(who), []);
    // A new approval settles that member's explanation and notice, and nobody else's.
    assert.equal((await approve(s, s.guest)).approvalEndedAt, null);
    assert.ok((await notices(s.guest))[0]!.dismissed_at);
    assert.ok((await read(s, s.booker)).approvalEndedAt);
    assert.equal((await notices(s.booker))[0]!.dismissed_at, null);
  });

  it("a second change tells only those who had approved again, and keeps the reason for the rest", async () => {
    const s = await r.stop();
    await remove(s);
    assert.equal((await read(s, s.guest)).coordinator, null);
    assert.equal((await approve(s, s.guest)).myConsent, true);
    await appoint(s, s.outsider);
    assert.deepEqual([(await notices(s.guest)).length, (await notices(s.booker)).length], [2, 1]);
    for (const who of s.people) assert.ok((await read(s, who)).approvalEndedAt);
    await completes(s, s.outsider);
  });

  it("a notice respects the member's settings, a trip that is deleted sends none, and a blocked coordinator is not shown", async () => {
    const s = await r.stop(), gone = await r.stop(), blocked = await r.stop();
    await w.root.all("INSERT INTO public.notification_category_preferences(user_id,category,in_app_enabled) VALUES ($1,'plans',false)", [s.guest]);
    await replace(s, s.outsider);
    assert.deepEqual([(await notices(s.guest)).length, (await notices(s.booker)).length], [0, 1]);
    assert.ok((await read(s, s.guest)).approvalEndedAt, "the trip still explains it");
    await w.root.all("DELETE FROM public.trips WHERE id=$1", [gone.trip]);
    for (const who of gone.people) assert.deepEqual(await notices(who), []);
    await w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [blocked.guest, blocked.principal]);
    assert.equal((await read(blocked, blocked.booker)).coordinator, null);
  });

  const changes: Array<[string, (s: Stop) => Promise<unknown>, (s: Stop) => string]> = [
    ["replaced", (s) => replace(s, s.outsider), (s) => s.outsider],
    ["removed and put back", async (s) => { await remove(s); await appoint(s, s.principal); }, (s) => s.principal],
    ["ended early and given back", shorten, (s) => s.principal],
  ];
  for (const [what, change, now] of changes) it(`in flight: an approval sent before the coordinator was ${what} never counts, whenever it arrives`, async () => {
    const s = await r.stop();
    const before = (await read(s, s.guest)).approvalCycle;
    await change(s);
    // As an app that knows no cycles sends it, as an app shown the first arrangement does, and one with an invented cycle.
    for (const cycle of [undefined, before, randomUUID()])
      assert.deepEqual(await s.action(s.guest, "consent", { checkpoint: 1, cycle: cycle ?? undefined }), { error: "coordinator_changed" });
    assert.deepEqual(await consented(s), []);
    // The cycle in between is as stale as the first one.
    const between = (await read(s, s.guest)).approvalCycle;
    await shorten(s);
    assert.deepEqual(await s.action(s.guest, "consent", { checkpoint: 1, cycle: between }), { error: "coordinator_changed" });
    assert.deepEqual(await consented(s), []);
    await completes(s, now(s));
  });

  it("in flight: an approval waiting behind the change is refused when it gets the review, also the very first one", async () => {
    for (const nobodyYet of [false, true]) {
      const s = await r.stop({ enqueue: false });
      if (nobodyYet) for (const who of s.people) await s.action(who, "revoke");
      const operator = await w.session("owner"), member = await w.session();
      await operator.all("BEGIN");
      await replace(s, s.outsider, operator);
      const late = member.one<Json>(CONSENT, [s.guest, s.link, terms()]);
      await w.waitingOnLock(member.pid);
      await operator.all("COMMIT");
      assert.deepEqual(await late, { error: "coordinator_changed" });
      assert.deepEqual(await consented(s), []);
      await completes(s, s.outsider);
    }
  });

  it("in flight: an approval that commits first is ended by the change that waited for it", async () => {
    const s = await r.stop({ enqueue: false }), member = await w.session();
    await s.action(s.guest, "revoke");
    await member.all("BEGIN");
    assert.equal((await member.one<Json>(CONSENT, [s.guest, s.link, terms()])).myConsent, true);
    const changed = replace(s, s.outsider);
    await w.waitingOnLock(w.root.pid);
    await member.all("COMMIT");
    await changed;
    assert.deepEqual(await consented(s), []);
    assert.equal((await notices(s.guest)).length, 1);
    await completes(s, s.outsider);
  });

  it("an approval given while the trip had no coordinator does not count for the one appointed later", async () => {
    const s = await r.stop({ enqueue: false });
    await remove(s);
    for (const who of s.people) assert.equal((await approve(s, who)).myConsent, true);
    await appoint(s, s.outsider);
    assert.deepEqual(await consented(s), []);
    await completes(s, s.outsider);
  });

  const lapse = (s: Stop) => w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp()-interval '1 second' WHERE trip=$1", [s.trip]);
  const extend = (s: Stop) => w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp()+interval '20 minutes' WHERE trip=$1", [s.trip]);
  /** The coordinator's time has run out, and a new review is proposed: nobody has been shown a coordinator on it. */
  async function proposedWithout(s: Stop) {
    const key = randomUUID();
    await w.root.all("UPDATE public.roam_trip_links SET retired_by_request=gen_random_uuid() WHERE id=$1", [s.link]);
    assert.equal((await s.action(s.booker, "propose", s.proposal(s.people, key), key)).coordinator, null);
    const approve = async (who: string) => s.action(who, "consent", { checkpoint: 1, cycle: (await s.action(who, "read", {}, key)).approvalCycle ?? undefined }, key);
    return { key, approve };
  }

  it("approvals given while the screen showed no coordinator do not count when the expired permission is extended", async () => {
    const s = await r.stop({ enqueue: false });
    await lapse(s);
    const { key, approve: say } = await proposedWithout(s);
    const shownNobody = (await s.action(s.guest, "read", {}, key)).approvalCycle;
    for (const who of s.people) assert.equal((await say(who)).myConsent, true);
    await extend(s);
    assert.deepEqual(await s.enqueue(key), { error: "party_review_required" });
    for (const who of s.people) {
      const now = await s.action(who, "read", {}, key);
      assert.deepEqual([now.coordinator.id, now.myConsent], [s.principal, false]);
      assert.ok(now.approvalEndedAt);
      assert.equal((await notices(who)).filter((n) => n.metadata.reviewId === key).length, 1);
    }
    // The same approval still on its way is refused too.
    assert.deepEqual(await s.action(s.guest, "consent", { checkpoint: 1, cycle: shownNobody }, key), { error: "coordinator_changed" });
    for (const who of s.people) assert.equal((await say(who)).myConsent, true);
    assert.equal((await s.enqueue(key)).state, "queued");
  });

  it("an extension asks only those who were shown nobody, and keeps the approvals given for that coordinator", async () => {
    const s = await r.stop({ enqueue: false, grantSeconds: 2 });
    await s.action(s.guest, "revoke");
    // It runs out by itself. Ending it early would end every approval.
    await w.root.all("SELECT pg_sleep(2.1)");
    assert.deepEqual([(await read(s, s.guest)).coordinator, await consented(s)], [null, [s.booker]]);
    assert.equal((await approve(s, s.guest)).myConsent, true);
    await extend(s);
    assert.deepEqual(await consented(s), [s.booker]);
    assert.deepEqual([(await notices(s.booker)).length, (await notices(s.guest)).length], [0, 1]);
    assert.equal((await approve(s, s.guest)).myConsent, true);
    assert.equal((await s.enqueue()).state, "queued");
  });

  it("approvals given while a block hid the coordinator do not count once the block is gone", async () => {
    const s = await r.stop({ enqueue: false });
    await w.root.all("UPDATE public.roam_trip_links SET consented='{}' WHERE id=$1", [s.link]);
    await w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [s.guest, s.principal]);
    for (const who of s.people) assert.equal((await approve(s, who)).myConsent, true);
    await w.root.all("DELETE FROM public.blocks WHERE blocker_id=$1", [s.guest]);
    assert.deepEqual(await s.enqueue(), { error: "party_review_required" });
    assert.deepEqual(await consented(s), []);
    await completes(s, s.principal);
  });

  it("a block that is removed in the middle of a handover does not let it through", async () => {
    const s = await r.stop({ enqueue: false }), booker = await w.session();
    await w.root.all("UPDATE public.roam_trip_links SET consented='{}' WHERE id=$1", [s.link]);
    await w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [s.guest, s.principal]);
    for (const who of s.people) assert.equal((await approve(s, who)).myConsent, true);
    // The current review, worked out in a transaction that is undone: a stale one would be refused for that alone.
    await w.root.all("BEGIN");
    await w.root.all("DELETE FROM public.blocks WHERE blocker_id=$1", [s.guest]);
    await w.root.all("UPDATE public.roam_approvals_shown SET coordinator=$2 WHERE link=$1", [s.link, s.principal]);
    const scope = await w.root.one<Json>("SELECT public.roam_coordinate($1,$2,'proposal','{}') v", [s.booker, s.link]);
    await w.root.all("ROLLBACK");
    assert.match(scope.scope, /^[0-9a-f]{64}$/);
    // The handover has looked at the approvals and waits. Then the block goes.
    const stop = await w.hold("SELECT 1 FROM public.trip_plan_items WHERE id=$1 FOR UPDATE", [s.item]);
    const handover = booker.one<Json>("SELECT public.roam_core_enqueue($1,$2,$3) v", [s.booker, s.link, JSON.stringify({ checkpoint: scope.checkpoint, scope: scope.scope })]);
    await w.waitingOnLock(booker.pid);
    await w.root.all("DELETE FROM public.blocks WHERE blocker_id=$1", [s.guest]);
    await stop.release();
    assert.deepEqual(await handover, { error: "party_review_required" });
    assert.deepEqual((await s.durable()).jobs, []);
  });

  it("a request that was already sent can be handed to the new coordinator without new approvals", async () => {
    const s = await r.stop();
    assert.equal(await (await r.worker(s)).run(), "submitted");
    // Approved again on the sent request, too: nothing records a coordinator for it any more.
    assert.equal((await s.action(s.guest, "consent", { checkpoint: 1 })).myConsent, true);
    await replace(s, s.outsider);
    const handed = await s.enqueue();
    assert.equal(handed.state, "queued", JSON.stringify(handed));
    assert.equal((await s.durable()).requests.filter((q) => q.action === "request").length, 1);
  });

  it("an approval that arrives after the permission ran out is refused rather than stored as shown nobody", async () => {
    const s = await r.stop({ enqueue: false, grantSeconds: 2 });
    await s.action(s.guest, "revoke");
    const shown = (await read(s, s.guest)).approvalCycle;
    assert.ok(shown, "an unsent review always names what was shown");
    await w.root.all("SELECT pg_sleep(2.1)");
    assert.deepEqual(await s.action(s.guest, "consent", { checkpoint: 1, cycle: shown }), { error: "coordinator_changed" });
    assert.deepEqual(await consented(s), [s.booker]);
  });

  it("an older app cannot approve a coordinator it did not show, once an expired permission is extended", async () => {
    const s = await r.stop({ enqueue: false, grantSeconds: 2 });
    await s.action(s.guest, "revoke");
    await w.root.all("SELECT pg_sleep(2.1)");
    await extend(s);
    assert.deepEqual(await s.action(s.guest, "consent", { checkpoint: 1 }), { error: "coordinator_changed" });
    assert.deepEqual([await consented(s), (await read(s, s.booker)).approvalEndedAt], [[s.booker], null]);
    assert.equal((await approve(s, s.guest)).myConsent, true);
    assert.equal((await s.enqueue()).state, "queued");
  });

  const endings: Array<[string, string]> = [
    ["the stop is removed", "UPDATE public.trip_plan_items SET removed_at=clock_timestamp() WHERE id=$1"],
    ["the stop is edited", "UPDATE public.trip_plan_items SET version=version+1 WHERE id=$1"],
    ["another party's ending is only recorded", "INSERT INTO public.roam_review_endings(review,ended_by) SELECT id,gen_random_uuid() FROM public.roam_trip_links WHERE stop_id=$1"],
  ];
  for (const [what, sql] of endings) it(`a notice goes away when ${what}`, async () => {
    const s = await r.stop({ enqueue: false }), other = await r.stop({ enqueue: false });
    for (const x of [s, other]) await replace(x, x.outsider);
    await w.root.all("UPDATE public.trip_plan_items SET title='Gardens' WHERE id=$1", [s.item]);
    assert.equal((await notices(s.guest))[0]!.dismissed_at, null, "a new title changes nothing");
    await w.root.all(sql, [s.item]);
    for (const who of s.people) assert.ok((await notices(who))[0]!.dismissed_at);
    for (const who of other.people) assert.equal((await notices(who))[0]!.dismissed_at, null);
  });

  /** The proposed treatment of a deleted account, in its order: the approval first, then the record of it. Not a ruling. */
  async function erase(who: string) {
    await w.root.all("BEGIN");
    await w.root.all("UPDATE public.roam_trip_links SET consented=array_remove(consented,$1::uuid) WHERE $1::uuid=ANY(consented)", [who]);
    await w.root.all("DELETE FROM public.roam_approvals_shown WHERE person=$1", [who]);
    await w.root.all("UPDATE public.roam_approvals_shown SET coordinator=NULL WHERE coordinator=$1", [who]);
    await w.root.all("UPDATE public.roam_approval_cycles SET ended_members=array_remove(ended_members,$1::uuid) WHERE $1::uuid=ANY(ended_members)", [who]);
    await w.root.all("COMMIT");
  }
  const traces = (who: string) => w.root.one<number>(`SELECT (SELECT count(*) FROM public.roam_approvals_shown a WHERE to_jsonb(a)::text LIKE '%'||$1||'%')::int
    +(SELECT count(*) FROM public.roam_approval_cycles c WHERE to_jsonb(c)::text LIKE '%'||$1||'%')::int
    +(SELECT count(*) FROM public.roam_trip_links WHERE $1::uuid=ANY(consented))::int`, [who]);

  it("deleted accounts leave no id behind, revive no approval, and cost nobody else theirs", async () => {
    // One member's approval has ended, and the other has approved the new coordinator.
    const changed = await r.stop({ enqueue: false }), old = (await read(changed, changed.guest)).approvalCycle;
    await replace(changed, changed.outsider);
    assert.equal((await approve(changed, changed.booker)).myConsent, true);
    const cycle = (await read(changed, changed.booker)).approvalCycle;
    assert.equal(await traces(changed.guest), 2, "ended_members, and the row of the approval that ended");
    await erase(changed.guest);
    assert.equal(await traces(changed.guest), 0);
    for (const late of [old, undefined])
      assert.deepEqual(await changed.action(changed.guest, "consent", { checkpoint: 1, cycle: late }), { error: "coordinator_changed" });
    assert.deepEqual([await consented(changed), (await read(changed, changed.booker)).approvalCycle], [[changed.booker], cycle]);

    // A member whose approval stands.
    const standing = await r.stop({ enqueue: false, grantSeconds: 2 });
    assert.equal(await traces(standing.guest), 2);
    await erase(standing.guest);
    assert.deepEqual([await traces(standing.guest), await consented(standing)], [0, [standing.booker]]);
    assert.equal((await read(standing, standing.booker)).myConsent, true);

    // The coordinator, after the permission ran out by itself: what was approved for them counts for nobody who appears later.
    await w.root.all("SELECT pg_sleep(2.1)");
    assert.equal(await traces(standing.principal), 1);
    await erase(standing.principal);
    assert.deepEqual([await traces(standing.principal), await consented(standing)], [0, [standing.booker]]);
    await extend(standing);
    assert.deepEqual(await consented(standing), []);
    assert.deepEqual(await standing.enqueue(), { error: "party_review_required" });
  });

  it("a notice goes away with the review it is about", async () => {
    const s = await r.stop({ enqueue: false, extra: 1 });
    await replace(s, s.outsider);
    const key = randomUUID(), party = [s.booker, s.others[0] as typeof s.booker].sort();
    const next = await r.service.one<Json>("SELECT public.roam_replace_trip_draft($1,$2,$3) v", [s.booker, key, JSON.stringify({ ...s.proposal(party, key), previous: s.link })]);
    assert.equal(next.id, key, JSON.stringify(next));
    for (const who of s.people) assert.ok((await notices(who))[0]!.dismissed_at, "it asks for an approval nobody can give");
  });

  it("a review proposed during a change cannot miss it", async () => {
    const s = await r.stop({ enqueue: false, extra: 1 }), key = randomUUID(), party = [s.booker, s.others[0] as typeof s.booker].sort();
    await w.root.all("UPDATE public.roam_trip_links SET retired_by_request=gen_random_uuid() WHERE id=$1", [s.link]);
    // The change is open: a proposal is refused rather than created unseen.
    const operator = await w.session("owner");
    await operator.all("BEGIN");
    await replace(s, s.outsider, operator);
    assert.deepEqual(await s.action(s.booker, "propose", s.proposal(party, key), key), { error: "review_selection_again" });
    await operator.all("ROLLBACK");
    // The proposal is open: the change waits, and then ends what was approved on it.
    const booker = await w.session();
    await booker.all("BEGIN");
    assert.equal((await booker.one<Json>("SELECT public.roam_trip_action($1,$2,'propose',$3) v", [s.booker, key, JSON.stringify(s.proposal(party, key))])).id, key);
    assert.equal((await booker.one<Json>(CONSENT, [s.booker, key, terms()])).myConsent, true);
    const changed = replace(s, s.outsider);
    await w.waitingOnLock(w.root.pid);
    await booker.all("COMMIT");
    await changed;
    assert.deepEqual((await s.durable(key)).consented, []);
    assert.deepEqual(await s.action(s.booker, "consent", { checkpoint: 1 }, key), { error: "coordinator_changed" });
  });

  it("nothing else moves the cycle: a member's revocation, the booker's withdrawal, a renewal, and a request that was sent", async () => {
    const s = await r.stop();
    await replace(s, s.outsider);
    const cycle = (await read(s, s.guest)).approvalCycle;
    assert.equal((await approve(s, s.booker)).myConsent, true);
    await s.action(s.booker, "revoke");
    await r.service.one("SELECT public.roam_coordinate($1,$2,'undelegate','{}')", [s.booker, s.link]);
    await w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=expires_at+interval '5 minutes' WHERE trip=$1", [s.trip]);
    // Sent twice, because the first reply was lost.
    for (let n = 0; n < 2; n++) assert.equal((await s.action(s.guest, "consent", { checkpoint: 1, cycle })).myConsent, true);
    await approve(s, s.booker);
    assert.equal((await s.enqueue()).state, "queued");
    assert.equal(await (await r.worker({ principal: s.outsider })).run(), "submitted");
    const sent = await s.durable(), told = (await notices(s.guest)).length;
    await replace(s, s.principal);
    assert.deepEqual(await s.durable(), sent);
    assert.equal((await notices(s.guest)).length, told);
    assert.equal((await read(s, s.guest)).approvalCycle, null, "a request that was sent has no approval left to compare");
  });

  it("a paired review follows the same rule, also when its approval was in flight", async () => {
    const s = await r.stop();
    // Only the registration matters here. Its other owners are covered by trailRetiredReplacement.db.test.ts.
    await w.script(`BEGIN; SET LOCAL session_replication_role=replica;
      INSERT INTO public.trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam,status)
      VALUES (gen_random_uuid(),'${s.trip}',gen_random_uuid(),gen_random_uuid(),1,'${s.item}','${s.booker}','${s.principal}',gen_random_uuid(),'${s.operation}','pending'); COMMIT;`);
    await replace(s, s.outsider);
    assert.deepEqual(await consented(s), []);
    for (const who of s.people) {
      assert.equal((await notices(who)).length, 1);
      assert.deepEqual(await s.action(who, "consent", { checkpoint: 1 }), { error: "coordinator_changed" });
      assert.equal((await approve(s, who)).myConsent, true);
    }
  });

  // ── The change locks the permission and then the reviews. A handover locks them the other way round. ──
  const HANDOVER = "SELECT public.roam_core_enqueue($1,$2,$3) v";
  /** Both hold what the other needs. The session with the short timeout notices first, and PostgreSQL cancels it. */
  async function deadlocked(s: Stop, victim: "handover" | "change") {
    const operator = await w.session("owner"), booker = await w.session("owner");
    await operator.all(`SET deadlock_timeout='${victim === "change" ? "1500ms" : "600s"}'`);
    await booker.all(`SET deadlock_timeout='${victim === "handover" ? "50ms" : "600s"}'`);
    await booker.all("SET ROLE service_role");
    const scope = await booker.one<Json>("SELECT public.roam_coordinate($1,$2,'proposal','{}') v", [s.booker, s.link]);
    const args = [s.booker, s.link, JSON.stringify({ checkpoint: scope.checkpoint, scope: scope.scope })];
    const stop = await w.hold("SELECT 1 FROM public.trip_plan_items WHERE id=$1 FOR UPDATE", [s.item]);
    const settled = (p: Promise<any>) => p.then((value) => ({ value, code: null }), (e) => ({ value: null, code: e.code as string }));
    const handover = settled(booker.one<Json>(HANDOVER, args));
    await w.waitingOnLock(booker.pid);
    const change = settled(replace(s, s.outsider, operator));
    await w.waitingOnLock(operator.pid);
    await stop.release();
    return { handover: await handover, change: await change, again: { handover: () => booker.one<Json>(HANDOVER, args), change: () => replace(s, s.outsider, operator) } };
  }

  it("deadlock: the cancelled handover left nothing, and asked again it is refused on the new coordinator", async () => {
    const s = await r.stop({ enqueue: false });
    const run = await deadlocked(s, "handover");
    assert.deepEqual([run.handover.code, run.change.code], ["40P01", null]);
    let d = await s.durable();
    assert.deepEqual([d.jobs, d.delegations, d.consented], [[], 0, []]);
    assert.deepEqual(await run.again.handover(), { error: "party_review_required" });
    d = await s.durable();
    assert.deepEqual([d.jobs, d.delegations], [[], 0]);
    for (const who of s.people) assert.equal((await notices(who)).length, 1);
    await completes(s, s.outsider);
  });

  it("deadlock: the cancelled coordinator change left nothing and told nobody, and asked again it ends the handover", async () => {
    const s = await r.stop({ enqueue: false });
    const run = await deadlocked(s, "change");
    assert.deepEqual([run.handover.code, run.change.code], [null, "40P01"]);
    // The former coordinator is still in place: the operator has to repeat the change.
    const kept = await read(s, s.guest);
    assert.deepEqual([kept.coordinator.id, kept.myConsent, kept.approvalEndedAt], [s.principal, true, null]);
    for (const who of s.people) assert.deepEqual(await notices(who), []);
    await run.again.change();
    const d = await s.durable();
    assert.deepEqual([d.jobs.map((j) => [j.operation, j.state]), d.delegations, d.consented], [[[run.handover.value.operation, "needs_review"]], 0, []]);
    assert.equal(await (await r.worker(s)).run(), "idle");
    for (const who of s.people) assert.equal((await notices(who)).length, 1);
    await completes(s, s.outsider);
  });

  it("deadlock: a dispatch cancelled while the coordinator changes requests nothing, then or later", async () => {
    const s = await r.stop(), worker = await r.worker(s), hold = gate();
    const fault = r.ownerFault(s.link, "execute", { hold: hold.opened });
    const run = worker.run().then((v) => v, (e) => String(e));
    await fault.arrived();
    const stop = await w.hold("SELECT 1 FROM public.trip_plan_items WHERE id=$1 FOR UPDATE", [s.item]);
    hold.open();
    await w.waitingOnLock((await r.ownerPids(s.link, "execute"))[0]!);
    const operator = await w.session("owner");
    await operator.all("SET deadlock_timeout='600s'");
    const change = replace(s, s.outsider, operator);
    await w.waitingOnLock(operator.pid);
    await stop.release();
    assert.match(await run, /Roam owner returned 500/);
    await change;
    await s.leaseDue();
    assert.notEqual(await (await r.worker(s)).run(), "submitted");
    assert.equal(await s.request(), null);
    assert.deepEqual((await s.durable()).jobs.map((j) => j.state), ["needs_review"]);
    await completes(s, s.outsider);
  });

  it("under contention every standing approval and every job belongs to the coordinator in place", async (t) => {
    const s = await r.stop({ enqueue: false, extra: 0 }), holders = [s.principal, s.outsider];
    const until = Date.now() + 8000, seen = { approved: 0, stale: 0, handedOver: 0, changed: 0, deadlocks: 0 };
    const given = new Map<string, string | null>();
    /** Repeat a call PostgreSQL cancelled, as the API and an operator must. */
    async function retried<T>(call: () => Promise<T>): Promise<T> {
      for (;;) try { return await call(); } catch (e) { if ((e as { code?: string }).code !== "40P01") throw e; seen.deadlocks++; }
    }
    const loop = async (body: (c: Session) => Promise<void>, role: "owner" | "service_role" = "service_role") => {
      const c = await w.session("owner");
      await c.all("SET deadlock_timeout='20ms'");
      if (role === "service_role") await c.all("SET ROLE service_role");
      while (Date.now() < until) await body(c);
    };
    const pause = (ms: number) => new Promise((done) => setTimeout(done, Math.random() * ms));
    await Promise.all([
      ...s.people.map((who) => loop(async (c) => {
        const cycle = (await retried(() => c.one<Json>("SELECT public.roam_trip_action($1,$2,'read','{}') v", [who, s.link]))).approvalCycle;
        await pause(6);
        const answer = await retried(() => c.one<Json>(CONSENT, [who, s.link, terms(cycle)]));
        if (answer.error) { assert.equal(answer.error, "coordinator_changed"); seen.stale++; } else { given.set(who, answer.approvalCycle); assert.equal(answer.approvalCycle, cycle); seen.approved++; }
      })),
      ...[0, 1].map(() => loop(async (c) => {
        const scope = await retried(() => c.one<Json>("SELECT public.roam_coordinate($1,$2,'proposal','{}') v", [s.booker, s.link]));
        if (!scope.error) {
          const job = await retried(() => c.one<Json>(HANDOVER, [s.booker, s.link, JSON.stringify({ checkpoint: 1, scope: scope.scope })]));
          if (!job.error) seen.handedOver++;
        }
        await pause(3);
      })),
      loop(async (c) => { await pause(40); await retried(() => replace(s, holders[++seen.changed % 2]!, c)); }, "owner"),
    ]);
    t.diagnostic(JSON.stringify(seen));
    for (const [what, n] of Object.entries(seen)) if (what !== "deadlocks") assert.ok(n > 0, `the run exercised ${what}`);
    const now = await read(s, s.booker), d = await s.durable();
    for (const who of d.consented) assert.equal(given.get(who), now.approvalCycle, "a standing approval was given in an earlier cycle");
    // Only the current coordinator can have a live job, and only on everybody's current approval.
    const live = await w.root.all<Json>("SELECT principal FROM public.roam_core_jobs WHERE link=$1 AND state='queued'", [s.link]);
    for (const j of live) assert.equal(j.principal, now.coordinator.id);
    if (d.delegations) assert.deepEqual(await consented(s), [...s.people].sort());
    // After one more change nothing from the run is left standing.
    await replace(s, holders[(seen.changed + 1) % 2]!);
    const end = await s.durable();
    assert.deepEqual([end.consented, end.delegations, end.jobs.filter((j) => j.state === "queued")], [[], 0, []]);
    assert.equal(await s.request(), null);
  });
});

describe("PROPOSED: the coordinator cycle layer is installed and rolled back on its own", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld;
  before(async () => { w = await bookingOwnerWorld("coordinator_cycle_undo"); r = await roamWorld(w); });
  after(async () => { await w?.close(); });
  const refused = async (name: string, why: RegExp) => {
    try { await assert.rejects(w.root.all(fixture(name)), why); } finally { await w.root.all("ROLLBACK"); }
  };

  it("fits both layers below, restores them exactly, and leaves the recovery rollback to run unchanged", async () => {
    const parts = () => w.root.one<Json>(PATCHED);
    const left = () => w.root.one<number>(`SELECT (SELECT count(*) FROM pg_proc WHERE proname IN ('roam_end_approvals','roam_approval_given','roam_review_coordinator','roam_coordinator_cycle','roam_coordinator_turn',
        'roam_approval_token','roam_accept_approval','roam_settle_shown','roam_dismiss_ended_notice'))::int
      +(SELECT count(*) FROM pg_trigger WHERE tgname IN ('aa_roam_coordinator_turn','zz_roam_coordinator_cycle','roam_dismiss_retired_notice','roam_dismiss_deleted_notice',
        'roam_dismiss_stop_notice','roam_dismiss_recorded_notice'))::int
      +(to_regclass('public.roam_approval_cycles') IS NOT NULL)::int+(to_regclass('public.roam_approvals_shown') IS NOT NULL)::int`);
    const below = await parts(), s = await r.stop();
    // Without the paired layer, which is optional, and a second time with it.
    await w.root.all(fixture(LAYER));
    assert.equal(await left(), 17);
    await refused(LAYER, /"roam_approval_cycles" already exists/);
    assert.equal(await left(), 17);
    await w.root.all("UPDATE public.roam_trip_coordinators SET principal=$2 WHERE trip=$1", [s.trip, s.outsider]);
    assert.deepEqual((await s.durable()).consented, []);
    await w.root.all(fixture(UNDO));
    assert.deepEqual([await parts(), await left()], [below, 0]);
    assert.deepEqual((await s.durable()).consented, [], "the rollback gives no approval back");
    assert.equal((await s.action(s.guest, "consent", { checkpoint: 1 })).myConsent, true);

    await roamPause(w);
    for (const n of [4434, 4433]) await w.root.all(rollback(n));
    await roamPause(w, false);
    // The layer needs the one below it.
    await refused(LAYER, /roam_end_removed_permission\(\)" does not exist/);
    assert.equal(await left(), 0);
    await roamPause(w);
    for (const n of [4433, 4434]) await w.root.all(migration(n));
    await roamPause(w, false);
    await w.root.all(fixture("bookingPairedExpiryRehearsal"));
    const both = await parts();
    await w.root.all(fixture(LAYER));
    assert.notDeepEqual(await parts(), both);
    await w.root.all(fixture(UNDO));
    assert.deepEqual([await parts(), await left()], [both, 0]);

    // Approvals that stand when the layer is installed belong to the coordinator visible then, or to none.
    const visible = await r.stop({ enqueue: false }), hidden = await r.stop({ enqueue: false }), sent = await r.stop();
    assert.equal(await (await r.worker(sent)).run(), "submitted");
    const until = (x: Stop, how: string) => w.root.all(`UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp()+interval '${how}' WHERE trip=$1`, [x.trip]);
    await until(hidden, "-1 second");
    await w.root.all("UPDATE public.roam_trip_links SET consented=people WHERE id=$1", [hidden.link]);
    await w.root.all(fixture(LAYER));
    assert.deepEqual([(await visible.durable()).consented.length, (await hidden.durable()).consented.length], [2, 2]);
    for (const x of [visible, hidden]) await until(x, "20 minutes");
    assert.deepEqual([(await visible.durable()).consented.length, (await hidden.durable()).consented.length], [2, 0]);
    assert.equal((await visible.enqueue()).state, "queued");
    assert.deepEqual(await hidden.enqueue(), { error: "party_review_required" });
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_approvals_shown WHERE link=$1", [sent.link]), 0);
  });
});

/** The test above clears by hand, in the owner's order. Here the account goes through the deletion service, with every ruling the owner approved. */
describe("PROPOSED: a real account deletion clears the record of approvals", { skip: !HAVE_DB }, () => {
  enableSyntheticDeletion();
  let db: PressedDb, w: World, r: RoamWorld, h: ReturnType<typeof interruptionHarness>, operator: string;
  before(async () => {
    db = await openPressedLayoverDb();
    await db.exec(readFileSync(LIST_FILE, "utf8")); // the deletion starts only where the database has what the owner approved
    operator = (await db.seedUser("cycle-operator")).id;
    await db.exec(`UPDATE public.profiles SET role='admin' WHERE id='${operator}'`);
    h = interruptionHarness(db, operator);
    w = await bookingOwnerWorld("coordinator_deletion", new URL(db.databaseUrl!).pathname.slice(1));
    r = await roamWorld(w);
    for (const name of ["bookingPairedExpiryRehearsal", LAYER]) await w.root.all(fixture(name));
  });
  after(async () => { await w?.close(); await db?.close(); });

  it("a member and coordinator goes: no id stays, their approval with them, and everybody else keeps theirs", async () => {
    const { user } = await h.account();
    await w.root.all("UPDATE public.profiles SET is_private=false WHERE id=$1", [user]);
    /** Two people on a trip, a stop both approved, and its coordinator. */
    const stop = async (guest: string, principal: string) => {
      const trip = randomUUID(), booker = await r.person("booker");
      await w.root.all("INSERT INTO public.trips(id,owner_id,title,destination_city) VALUES ($1,$2,'Walk','Lisbon')", [trip, booker]);
      await w.root.all("INSERT INTO public.trip_members(trip_id,user_id,status) VALUES ($1,$2,'accepted')", [trip, guest]);
      return r.stop({ enqueue: false, on: { trip, booker, guest, principal, from: 60 } });
    };
    const standing = await stop(user, await r.person("coordinator")), changed = await stop(user, await r.person("coordinator"));
    const coordinated = await stop(await r.person("guest"), user);
    await w.root.all("UPDATE public.roam_trip_coordinators SET principal=$2 WHERE trip=$1", [changed.trip, changed.outsider]);
    const token = async (s: Stop) => (await s.action(s.booker, "read")).approvalCycle, cycle = await token(changed);
    assert.equal((await changed.action(changed.booker, "consent", { checkpoint: 1, cycle })).myConsent, true);
    const named = () => w.root.one<Json>(`SELECT jsonb_build_object(
      'person',(SELECT count(*) FROM public.roam_approvals_shown WHERE person=$1),'coordinator',(SELECT count(*) FROM public.roam_approvals_shown WHERE coordinator=$1),
      'ended',(SELECT count(*) FROM public.roam_approval_cycles WHERE $1::uuid=ANY(ended_members)),
      'consented',(SELECT count(*) FROM public.roam_trip_links WHERE $1::uuid=ANY(consented)),'people',(SELECT count(*) FROM public.roam_trip_links WHERE $1::uuid=ANY(people)))`, [user]);
    assert.deepEqual(await named(), { person: 2, coordinator: 2, ended: 1, consented: 1, people: 2 });

    const asked = await db.client.rpc("request_recoverable_account_deletion", { p_user: user });
    assert.equal(asked.data?.ok, true, JSON.stringify(asked.error ?? asked.data));
    await db.exec(`UPDATE public.user_deletion_requests SET requested_at=requested_at-interval '1 hour' WHERE user_id='${user}'`);
    const outcome = await executeAccountDeletion(h.worker(user).client, user, { actorId: operator, generation: String(asked.data.generation), reason: "Synthetic deletion" });
    assert.deepEqual([outcome.ok, outcome.steps.filter((s) => !s.ok)], [true, []]);

    assert.deepEqual(await named(), { person: 0, coordinator: 0, ended: 0, consented: 0, people: 0 });
    const approvals = async (s: Stop) => (await s.durable()).consented;
    assert.deepEqual([await approvals(standing), await approvals(changed), await token(changed)], [[standing.booker], [changed.booker], cycle]);
    // Their coordinator is gone. What was approved for them counts for nobody who comes after.
    await w.root.all(`INSERT INTO public.roam_trip_coordinators(trip,principal,expires_at) VALUES ($1,$2,clock_timestamp()+interval '20 minutes')
      ON CONFLICT(trip) DO UPDATE SET principal=excluded.principal`, [coordinated.trip, coordinated.outsider]);
    assert.deepEqual([await approvals(coordinated), await coordinated.enqueue()], [[], { error: "party_review_required" }]);
  });
});
