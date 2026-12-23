/**
 * The two Roam activity notices the owner added on 2026-12-22 (a request that stopped; hosts that changed), as an
 * UNNUMBERED DRAFT on top of Codex's rehearsal fixture: docs/qualification/rc-notification-cutover/roam-notices-draft.sql.
 * Audience (owner, 2026-12-23): the person who sent the request is told why; the other members are told that it stopped.
 *
 * Not covered here: the trigger on a PAIRED request (trail_mixed_recoveries.stopped_for). This world has no pair; the
 * three reasons are checked through the one writer that trigger calls. A member's own withdrawal that puts the group
 * on hold (4391) is not driven here either; the rule that keeps the hosts notice away then is the same as for a moved meeting.
 */
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { age } from "./bookingDecisionsWorld.ts";

type Json = Record<string, any>;
const MINUTE = 60;
const NEW_TOPICS = ["hosts_changed", "request_expired", "request_revoked", "request_unfinished", "request_review", "group_request_stopped"];

describe("Roam notices for a stopped request and for changed hosts (unnumbered draft) in an isolated clone", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld;
  const reader = () => w.root.one<string>("SELECT pg_get_functiondef('public.roam_activity_rows(uuid,text,integer,uuid[])'::regprocedure)");
  let originalReader: string;
  before(async () => {
    w = await bookingOwnerWorld("roam_notices");
    r = await roamWorld(w);
    await w.root.all(readFileSync(new URL("./fixtures/bookingRoamExpiryRehearsal.sql", import.meta.url), "utf8"));
    originalReader = await reader();
    await w.root.all(readFileSync(new URL("../../../../../docs/qualification/rc-notification-cutover/roam-notices-draft.sql", import.meta.url), "utf8"));
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const flag = (on: boolean) => w.root.all("INSERT INTO public.feature_flags(flag,enabled) VALUES ('roam_activity_enabled',$1) ON CONFLICT(flag) DO UPDATE SET enabled=EXCLUDED.enabled", [on]);
  const dispatch = async (s: Stop) => (await r.worker(s)).run();
  const who = (s: Stop, id: string) => id === s.booker ? "booker" : id === s.guest ? "guest" : id === s.host ? "host" : id === s.outsider ? "outsider" : id;
  /** What was stored, as "person:topic", new topics only. */
  const written = async (s: Stop) => (await w.root.all<Json>("SELECT recipient, topic FROM public.roam_activity_deliveries WHERE outing=$1 AND topic=ANY($2::text[])", [s.outing, NEW_TOPICS]))
    .map((d) => `${who(s, d.recipient)}:${d.topic}`).sort();
  /** What the activity list would show this person for this outing (the reader the route calls), new topics only. */
  const sees = async (s: Stop, person: string) => (await w.root.all<Json>("SELECT topic FROM public.roam_activity_rows($1,'US',30,NULL) WHERE object=$2", [person, s.outing]))
    .map((d) => d.topic as string).filter((t) => NEW_TOPICS.includes(t)).sort();
  const seenBy = async (s: Stop) => ({ booker: await sees(s, s.booker), guest: await sees(s, s.guest), outsider: await sees(s, s.outsider) });

  /** The co-hosts change the way they do in the product (as in bookingRoamExpiryRehearsal.db.test.ts). */
  function cohosts(s: Stop) {
    const id = randomUUID();
    const checkpoint = () => w.root.one<number>("SELECT checkpoint FROM public.roam_occurrences WHERE id=$1", [s.outing]);
    const invite = async (person: string, body: Json) =>
      r.service.one<Json>("SELECT public.roam_host_invites($1,$2,$3) v", [person, s.outing, JSON.stringify({ id, checkpoint: await checkpoint(), ...body })]);
    return { checkpoint,
      async add(person: string) {
        const handle = await w.root.one<string>("SELECT handle FROM public.profiles WHERE id=$1", [person]);
        assert.equal((await invite(s.host, { action: "invite", handle })).state, "pending");
        assert.deepEqual(await invite(person, { action: "accept" }), { state: "accepted" });
      },
      async remove(person: string) {
        assert.equal((await s.hostAction("revoke_cohost", { cohostId: person, checkpoint: await checkpoint() })).outcome, "cohost_removed");
      } };
  }
  const admitted = async (s: Stop) => {
    assert.equal(await dispatch(s), "submitted");
    assert.equal((await s.approve()).outcome, "approved");
  };

  it("undoes only the draft and preserves the pre-install reader and earlier notices", async () => {
    await flag(true);
    const s = await r.stop();
    await age(w, "roam_core_jobs", "operation=$1", [s.operation], 16 * MINUTE);
    assert.notEqual(await dispatch(s), "submitted");
    assert.deepEqual(await written(s), ["booker:request_expired", "guest:group_request_stopped"]);
    const installed = await reader();
    assert.notEqual(installed, originalReader);
    await w.root.all("BEGIN");
    try {
      const kept = randomUUID();
      await w.root.all(`INSERT INTO public.roam_activity_deliveries
        (id,recipient,outing,topic,sender,source,source_kind,revision,sent)
        VALUES ($1,$2,$3,'meeting_point',$4,$3,'outing',1,now())`, [kept, s.booker, s.outing, s.host]);
      await w.root.all(readFileSync(new URL("../../../../../docs/qualification/rc-notification-cutover/roam-notices-rollback-fixture.sql", import.meta.url), "utf8"));
      assert.equal(await reader(), originalReader);
      assert.deepEqual(await written(s), []);
      assert.equal(await w.root.one("SELECT topic FROM public.roam_activity_deliveries WHERE id=$1", [kept]), "meeting_point");
      assert.equal(await w.root.one("SELECT to_regprocedure('public.roam_notify_stopped(uuid,text)') IS NULL"), true);
    } finally {
      await w.root.all("ROLLBACK");
    }
    assert.equal(await reader(), installed);
  });

  it("a request not sent within its 15 minutes: the sender is told it ran out, the other member that it stopped; sending again takes both notices away", async () => {
    await flag(true);
    const s = await r.stop();
    await age(w, "roam_core_jobs", "operation=$1", [s.operation], 16 * MINUTE);
    assert.notEqual(await dispatch(s), "submitted");
    assert.deepEqual(await written(s), ["booker:request_expired", "guest:group_request_stopped"]);
    assert.deepEqual(await seenBy(s), { booker: ["request_expired"], guest: ["group_request_stopped"], outsider: [] });
    // The sender sends it again: the notice is about something repaired, and nobody is shown it any more.
    assert.equal((await s.enqueue()).state, "queued");
    assert.deepEqual(await seenBy(s), { booker: [], guest: [], outsider: [] });
    // Review N69: sent and approved, the old notice does not come back through the membership of the admitted group.
    await admitted(s);
    assert.deepEqual(await seenBy(s), { booker: [], guest: [], outsider: [] });
  });

  it("the trip's coordinator is taken away before the request was sent: no stored reason, so the sender gets the neutral notice and the other member 'stopped'", async () => {
    await flag(true);
    const s = await r.stop();
    await w.root.all("DELETE FROM public.roam_trip_coordinators WHERE trip=$1", [s.trip]);
    assert.deepEqual(await written(s), ["booker:request_unfinished", "guest:group_request_stopped"]);
    assert.deepEqual(await seenBy(s), { booker: ["request_unfinished"], guest: ["group_request_stopped"], outsider: [] });
  });

  it("review N71: the same coordinator is renewed and the worker is refused; every approval stands, and nobody is told that hosts or coordinator changed", async () => {
    await flag(true);
    const s = await r.stop({ grantSeconds: 1200 });
    await w.root.all("UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp()+interval '30 minutes' WHERE trip=$1", [s.trip]);
    assert.equal(await dispatch(s), "needs_review");
    assert.deepEqual([...(await s.durable()).consented].sort(), [...s.people].sort());
    assert.deepEqual(await written(s), ["booker:request_unfinished", "guest:group_request_stopped"]);
  });

  it("review N73: a stop notice ends with the outing, and with a link that was retired", async () => {
    await flag(true);
    const over = await r.stop(), retired = await r.stop();
    for (const s of [over, retired]) {
      await w.root.all("DELETE FROM public.roam_trip_coordinators WHERE trip=$1", [s.trip]);
      assert.deepEqual(await seenBy(s), { booker: ["request_unfinished"], guest: ["group_request_stopped"], outsider: [] });
    }
    await age(w, "roam_occurrences", "id=$1", [over.outing], 400 * 24 * 60 * MINUTE);
    assert.equal(await w.root.one<boolean>("SELECT ends_at<=clock_timestamp() FROM public.roam_occurrences WHERE id=$1", [over.outing]), true);
    assert.deepEqual(await seenBy(over), { booker: [], guest: [], outsider: [] });
    await w.root.all("UPDATE public.roam_trip_links SET retired_by_request=$2 WHERE id=$1", [retired.link, randomUUID()]);
    assert.deepEqual(await seenBy(retired), { booker: [], guest: [], outsider: [] });
  });

  it("the hosts change before the group was admitted: the unsent request gets the neutral notice, and nobody is asked to confirm a place they do not have", async () => {
    await flag(true);
    const s = await r.stop();
    await cohosts(s).add(s.outsider);
    assert.deepEqual(await written(s), ["booker:request_unfinished", "guest:group_request_stopped"]);
  });

  it("the hosts change after the group was admitted: every member is told to confirm again, also after only one has approved; once confirmed the notice goes and a later meeting move does not bring it back", async () => {
    await flag(true);
    const s = await r.stop(), hosts = cohosts(s);
    await admitted(s);
    await hosts.add(s.outsider);
    assert.deepEqual(await written(s), ["booker:hosts_changed", "guest:hosts_changed"]);
    // Review N70: an admitted group's approvals of the earlier hosts stay until the first member approves again.
    const consented = async () => [...await w.root.one<string[]>("SELECT consented FROM public.roam_trip_links WHERE id=$1", [s.link])].sort();
    assert.deepEqual(await consented(), [...s.people].sort());
    assert.deepEqual(await seenBy(s), { booker: ["hosts_changed"], guest: ["hosts_changed"], outsider: [] });
    const checkpoint = await hosts.checkpoint();
    assert.equal((await s.action(s.booker, "consent", { checkpoint })).myConsent, true);
    // Now only one approval stands (roam_activity_party lists nobody); the notice is shown all the same.
    assert.deepEqual(await consented(), [s.booker]);
    assert.deepEqual(await sees(s, s.guest), ["hosts_changed"], "the second member lost the notice once the first approved again");
    assert.equal((await s.action(s.guest, "consent", { checkpoint })).myConsent, true);
    assert.equal((await s.command(s.booker, { action: "accept_move", checkpoint, requestId: s.link })).outcome, "approved");
    // Confirmed: nothing is left to do, and the notice goes (review N69).
    assert.deepEqual(await seenBy(s), { booker: [], guest: [], outsider: [] });
    // Review N72: the host moves the meeting. The group must confirm again, for the meeting; the notice about the hosts stays away.
    const move = await s.hostAction("move", { meeting: "North gate", meetUntil: new Date(Date.now() + 64 * 60_000).toISOString(), checkpoint: await hosts.checkpoint() }); // review N78: the outing is past checkpoint 1 by now
    assert.equal(move.outcome, "moved", JSON.stringify(move));
    assert.equal(await w.root.one<string>("SELECT state FROM public.roam_parties WHERE outing_id=$1 AND request_id=$2", [s.outing, s.link]), "reconfirm");
    assert.deepEqual(await seenBy(s), { booker: [], guest: [], outsider: [] });
  });

  it("a second host change before the group confirmed renews the one notice, and it goes when the time to confirm has run out", async () => {
    await flag(true);
    const s = await r.stop(), hosts = cohosts(s);
    await admitted(s);
    await hosts.add(s.outsider);
    await hosts.remove(s.outsider);
    assert.deepEqual(await written(s), ["booker:hosts_changed", "guest:hosts_changed"]);
    const revisions = await w.root.all<Json>("SELECT DISTINCT revision FROM public.roam_activity_deliveries WHERE outing=$1 AND topic='hosts_changed'", [s.outing]);
    assert.deepEqual(revisions.map((x) => x.revision), [await hosts.checkpoint()]);
    assert.deepEqual(await seenBy(s), { booker: ["hosts_changed"], guest: ["hosts_changed"], outsider: [] });
    // The outing's own time to confirm (60 seconds in this world) passes.
    await age(w, "roam_parties", "outing_id=$1", [s.outing], 2 * MINUTE);
    assert.deepEqual(await seenBy(s), { booker: [], guest: [], outsider: [] });
  });

  it("the reasons of a stopped request give different notices to the sender and one and the same to the other member", async () => {
    await flag(true);
    for (const [reason, topic] of [["expired", "request_expired"], ["revoked", "request_revoked"], ["reconciliation", "request_review"], ["unknown", "request_unfinished"]] as const) {
      const s = await r.stop();
      assert.equal(await w.root.one<number>("SELECT public.roam_notify_stopped($1,$2)", [s.operation, reason]), 2);
      assert.deepEqual(await written(s), [`booker:${topic}`, "guest:group_request_stopped"]);
      assert.deepEqual(await seenBy(s), { booker: [topic], guest: ["group_request_stopped"], outsider: [] });
    }
    const s = await r.stop();
    await assert.rejects(w.root.one("SELECT public.roam_notify_stopped($1,'timeout')", [s.operation]), /unknown_stop_reason/);
    assert.equal(await w.root.one<number>("SELECT public.roam_notify_stopped($1,'expired')", [randomUUID()]), 0);
  });

  it("with Roam activity switched off nothing is stored, for a stopped request and for changed hosts", async () => {
    await flag(false);
    try {
      const stopped = await r.stop();
      await w.root.all("DELETE FROM public.roam_trip_coordinators WHERE trip=$1", [stopped.trip]);
      const changed = await r.stop();
      await admitted(changed);
      await cohosts(changed).add(changed.outsider);
      assert.deepEqual([await written(stopped), await written(changed)], [[], []]);
    } finally { await flag(true); }
  });
});
