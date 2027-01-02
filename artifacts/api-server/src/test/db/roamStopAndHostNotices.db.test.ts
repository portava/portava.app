/**
 * The two Roam activity notices the owner added on 2026-12-22 (a request that stopped; hosts that changed), as an
 * UNNUMBERED DRAFT on top of Codex's rehearsal fixture: docs/qualification/rc-notification-cutover/roam-notices-draft.sql.
 * Audience (owner, 2026-12-23): the person who sent the request is told why; the other members are told that it stopped.
 *
 * The last three cases were asked for by the review after hosted run 51223212671: a member's withdrawal that puts the
 * group on hold (4391), a host change during such a hold, and the trigger on a PAIRED request
 * (trail_mixed_recoveries.stopped_for). The pair has no world of its own: it is seeded the way
 * trailRetiredReplacement.db.test.ts seeds one, in a transaction on the same disposable clone that is rolled back.
 */
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { exec, HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { pause } from "./trailPairWorld.ts";
import { bare, rollback } from "./proposalFixtures.ts";
import { age } from "./bookingDecisionsWorld.ts";

type Json = Record<string, any>;
const MINUTE = 60;
const NEW_TOPICS = ["hosts_changed", "request_expired", "request_revoked", "request_unfinished", "request_review", "group_request_stopped"];
const NOW = Date.now(), day = (n: number) => new Date(NOW + n * 86_400_000).toISOString().slice(0, 10); // days from today: the coordinator and the outing lie ahead
describe("Roam notices for a stopped request and for changed hosts (unnumbered draft) in an isolated clone", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld;
  const reader = () => w.root.one<string>("SELECT pg_get_functiondef('public.roam_activity_rows(uuid,text,integer,uuid[])'::regprocedure)");
  let originalReader: string;
  const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.sql`, import.meta.url), "utf8");
  const draft = readFileSync(new URL("../../../../../docs/qualification/rc-notification-cutover/roam-notices-draft.sql", import.meta.url), "utf8");
  before(async () => {
    w = await bookingOwnerWorld("roam_notices");
    r = await roamWorld(w);
    originalReader = await reader();
    await w.root.all("BEGIN");
    try {
      await assert.rejects(w.root.all(draft), /roam_notices_require_paired_expiry/);
    } finally {
      await w.root.all("ROLLBACK");
    }
    assert.equal(await reader(), originalReader);
    await w.root.all(fixture("bookingPairedExpiryRehearsal"));
    await w.root.all(draft);
  });
  it("requires notice removal before recovery rollback and lets a refused worker finish afterwards", async () => {
    const recovery = rollback(4434);
    await pause(w);
    const installed = await reader();
    try {
      await assert.rejects(w.root.all(recovery), /Remove the Roam notice layer before rolling back 4434/);
    } finally {
      await w.root.all("ROLLBACK");
      await pause(w, false);
    }
    assert.equal(await reader(), installed);
    const s = await r.stop({ enqueue: false });
    // Keep every DDL change and worker call on the transaction's own connection.
    await w.root.all("BEGIN");
    try {
      await w.root.all(readFileSync(new URL("../../../../../docs/qualification/rc-notification-cutover/roam-notices-rollback-fixture.sql", import.meta.url), "utf8"));
      await pause(w);
      await w.root.all(bare(recovery));
      await pause(w, false);
      assert.equal(await reader(), originalReader);
      const scope = await w.root.one<Json>("SELECT public.roam_coordinate($1,$2,'proposal','{}')", [s.booker, s.link]);
      const queued = await w.root.one<Json>("SELECT public.roam_core_enqueue($1,$2,$3)", [s.booker, s.link, JSON.stringify({ checkpoint: scope.checkpoint, scope: scope.scope })]);
      assert.equal(queued.state, "queued");
      const lease = randomUUID();
      const job = await w.root.one<Json>("SELECT public.roam_core_claim($1,$2)", [s.principal, lease]);
      assert.equal(job.operation, queued.operation);
      assert.equal(await w.root.one("SELECT public.roam_core_finish_outcome($1,$2,'needs_review',NULL)", [job.operation, lease]), "needs_review");
    } finally {
      await w.root.all("ROLLBACK");
    }
    assert.equal(await reader(), installed);
  });

  it("N79 refuses a disabled paired trigger and restores it on rollback", async () => {
    const verify = /DO \$verify_notices\$[\s\S]*?\$verify_notices\$;/.exec(draft)?.[0];
    assert.ok(verify);
    await w.root.all("BEGIN");
    try {
      await w.root.all("ALTER TABLE public.trail_mixed_recoveries DISABLE TRIGGER roam_notice_stopped_pair");
      await assert.rejects(w.root.all(verify), /roam_notice_trigger_missing_or_disabled/);
    } finally {
      await w.root.all("ROLLBACK");
    }
    await w.root.all(verify);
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

  it("the trip's coordinator is taken away before the request was sent: the sender gets the reason and the other member 'stopped'", async () => {
    await flag(true);
    const s = await r.stop();
    await w.root.all("DELETE FROM public.roam_trip_coordinators WHERE trip=$1", [s.trip]);
    assert.deepEqual(await written(s), ["booker:request_revoked", "guest:group_request_stopped"]);
    assert.deepEqual(await seenBy(s), { booker: ["request_revoked"], guest: ["group_request_stopped"], outsider: [] });
  });

  for (const change of ["coordinator", "hosts", "meeting", "guest", "booker"]) {
    it("rechecks approvals after expiry followed by changed " + change, async () => {
      await flag(true);
      const s = await r.stop();
      await age(w, "roam_core_jobs", "operation=$1", [s.operation], 16 * MINUTE);
      assert.notEqual(await dispatch(s), "submitted");
      assert.deepEqual((await seenBy(s)).booker, ["request_expired"]);
      if (change === "coordinator") await w.root.all("DELETE FROM public.roam_trip_coordinators WHERE trip=$1", [s.trip]);
      else if (change === "hosts") await cohosts(s).add(s.outsider);
      else if (change === "meeting") {
        const move = await s.hostAction("move", { meeting: "North gate",
          meetUntil: new Date(Date.now() + 64 * 60_000).toISOString(), checkpoint: await cohosts(s).checkpoint() });
        assert.equal(move.outcome, "moved", JSON.stringify(move));
      } else await withdraws(s, change === "guest" ? s.guest : s.booker);
      if (change === "coordinator" || change === "hosts") assert.deepEqual((await s.durable()).consented, []);
      assert.deepEqual(await written(s), ["booker:request_expired", "guest:group_request_stopped"]);
      assert.deepEqual(await seenBy(s), { booker: ["request_unfinished"], guest: ["group_request_stopped"], outsider: [] });
    });
  }

  it("N71 coordinator removal after the deadline but before claim requires new approvals, not a simple retry", async () => {
    await flag(true);
    const s = await r.stop();
    await age(w, "roam_core_jobs", "operation=$1", [s.operation], 16 * MINUTE);
    await w.root.all("DELETE FROM public.roam_trip_coordinators WHERE trip=$1", [s.trip]);
    assert.deepEqual((await s.durable()).consented, []);
    assert.deepEqual(await written(s), ["booker:request_revoked", "guest:group_request_stopped"]);
    assert.deepEqual(await seenBy(s), { booker: ["request_revoked"], guest: ["group_request_stopped"], outsider: [] });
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
      assert.deepEqual(await seenBy(s), { booker: ["request_revoked"], guest: ["group_request_stopped"], outsider: [] });
    }
    await age(w, "roam_occurrences", "id=$1", [over.outing], 400 * 24 * 60 * MINUTE);
    assert.equal(await w.root.one<boolean>("SELECT ends_at<=clock_timestamp() FROM public.roam_occurrences WHERE id=$1", [over.outing]), true);
    assert.deepEqual(await seenBy(over), { booker: [], guest: [], outsider: [] });
    await w.root.all("UPDATE public.roam_trip_links SET retired_by_request=$2 WHERE id=$1", [retired.link, randomUUID()]);
    assert.deepEqual(await seenBy(retired), { booker: [], guest: [], outsider: [] });
  });

  it("the hosts change before the group was admitted: the sender is told to renew approvals without a separate hosts notice a place they do not have", async () => {
    await flag(true);
    const s = await r.stop();
    await cohosts(s).add(s.outsider);
    assert.deepEqual(await written(s), ["booker:request_revoked", "guest:group_request_stopped"]);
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

  /** A member takes their approval back the way the API does (4387 looks at the path of the request before a notification is written). */
  async function withdraws(s: Stop, person: string) {
    const api = await w.session();
    await api.all("SELECT set_config('request.path','/rpc/roam_trip_action',false)");
    assert.equal((await api.one<Json>("SELECT public.roam_trip_action($1,$2,$3,$4) v", [person, s.link, "revoke", "{}"])).myConsent, false);
  }
  const party = async (s: Stop) => (await w.root.all<Json>(`SELECT p.state, p.checkpoint, o.checkpoint current, p.deadline>clock_timestamp() open
    FROM public.roam_parties p JOIN public.roam_occurrences o ON o.id=p.outing_id WHERE p.outing_id=$1 AND p.request_id=$2`, [s.outing, s.link]))[0]!;

  it("a member's withdrawal puts the group on hold: the hold has its own notice (4391) that names nobody, and this draft adds none; an earlier hosts notice does not come back", async () => {
    await flag(true);
    assert.equal(await w.root.one("SELECT to_regprocedure('public.roam_my_withdrawals(uuid)') IS NOT NULL"), true, "this world has no withdrawal hold (4391)");
    const s = await r.stop(), hosts = cohosts(s);
    await admitted(s);
    // The hosts change and the whole group confirms again, as in the case above: the hosts notice is stored and no longer shown.
    await hosts.add(s.outsider);
    const checkpoint = await hosts.checkpoint();
    for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint })).myConsent, true);
    assert.equal((await s.command(s.booker, { action: "accept_move", checkpoint, requestId: s.link })).outcome, "approved");
    assert.deepEqual(await written(s), ["booker:hosts_changed", "guest:hosts_changed"]);
    assert.deepEqual(await seenBy(s), { booker: [], guest: [], outsider: [] });

    await w.root.all("UPDATE public.profiles SET name='Zelda Quill' WHERE id=$1", [s.guest]);
    const handle = await w.root.one<string>("SELECT handle FROM public.profiles WHERE id=$1", [s.guest]);
    await withdraws(s, s.guest);
    // The hold: asked to confirm again, already on the outing's current checkpoint, with time left.
    assert.deepEqual(await party(s), { state: "reconfirm", checkpoint, current: checkpoint, open: true });
    // Who is told about the hold: the booker and the host, by 4391's own notification, and nothing in it says who withdrew.
    const told = await w.root.all<Json>("SELECT user_id, title, body, metadata, action_url, source_id, actor_id FROM public.notifications WHERE metadata->>'requestId'=$1", [s.link]);
    assert.deepEqual(told.map((n) => n.user_id).sort(), [s.booker, s.host].sort());
    for (const n of told) for (const mark of [s.guest, handle, "Zelda", "Quill"]) assert.ok(!JSON.stringify(n).includes(mark), `${mark} in ${JSON.stringify(n)}`);
    // This draft stores nothing for a hold, and the stored hosts notice stays away: the hosts did not change again.
    assert.deepEqual(await written(s), ["booker:hosts_changed", "guest:hosts_changed"]);
    assert.deepEqual(await seenBy(s), { booker: [], guest: [], outsider: [] });
    // The hold ends by the clock, and nothing of this draft appears then either.
    await age(w, "roam_parties", "outing_id=$1 AND request_id=$2", [s.outing, s.link], 20 * MINUTE);
    assert.equal((await party(s)).open, false);
    assert.deepEqual(await seenBy(s), { booker: [], guest: [], outsider: [] });
  });

  it("the hosts change during a withdrawal hold: every member is told to confirm again, the member who withdrew too and by the same words; the notice goes when the hold ends", async () => {
    await flag(true);
    const s = await r.stop(), hosts = cohosts(s);
    await admitted(s);
    await withdraws(s, s.guest);
    assert.equal((await party(s)).state, "reconfirm");
    assert.deepEqual(await written(s), []);
    await hosts.add(s.outsider);
    assert.deepEqual(await written(s), ["booker:hosts_changed", "guest:hosts_changed"]);
    // One and the same row for each member: sent by the host, about the outing. Nothing in it tells the two apart or names who withdrew.
    const rows = await w.root.all<Json>("SELECT sender, source, source_kind, request_id, revision FROM public.roam_activity_deliveries WHERE outing=$1 AND topic='hosts_changed' ORDER BY recipient", [s.outing]);
    assert.equal(rows.length, 2);
    for (const d of rows) assert.deepEqual(d, { sender: s.host, source: s.outing, source_kind: "roam_occurrences", request_id: s.link, revision: await hosts.checkpoint() });
    const held = await party(s);
    assert.deepEqual([held.state, held.open], ["reconfirm", true], JSON.stringify(held));
    assert.deepEqual(await seenBy(s), { booker: ["hosts_changed"], guest: ["hosts_changed"], outsider: [] });
    await age(w, "roam_parties", "outing_id=$1 AND request_id=$2", [s.outing, s.link], 20 * MINUTE);
    assert.deepEqual(await seenBy(s), { booker: [], guest: [], outsider: [] });
  });

  it("a paired request that stops: the sender is told the stored reason, the other member that it stopped, each once, and nothing is stored for the other pair", () => {
    const trip = randomUUID(), booker = randomUUID(), guest = randomUUID(), stranger = randomUUID(), principal = randomUUID(), item = randomUUID();
    const pair = () => ({ id: randomUUID(), rab: randomUUID(), roam: randomUUID(), booking: randomUUID(), buddy: randomUUID(), outing: randomUUID(), link: randomUUID() });
    const first = pair(), next = pair();
    // The rows of trailRetiredReplacement.db.test.ts, with a second member in the group of the pair that stops.
    const seed = (p: ReturnType<typeof pair>) => {
      const original = p === first;
      return `
      INSERT INTO trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam,previous,status)
        VALUES ('${p.id}','${trip}',gen_random_uuid(),gen_random_uuid(),1,'${item}','${booker}','${principal}','${p.rab}','${p.roam}',NULL,'${original ? "completed" : "pending"}');
      INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,trip_id,rab_starts_at,
        rab_request_id,rab_generation,rab_quote_version,group_size,status,payment_status,reviewed_total_minor,rab_quote_retired,rab_meeting_label)
        VALUES ('${p.booking}','${p.buddy}','${booker}','${day(400)}',1,'Fixture City','walk','${trip}','${day(400)} 10:00+00',
          '${p.booking}',0,1,1,'${original ? "cancelled_by_buddy" : "requested"}','not_required',4,false,'Museum entrance');
      INSERT INTO rab_owner_operations(id,issuer,payer,booking_id,effect,review,quote,generation,buddy,amount_minor,reservation,approval,valid_until,state,receipt)
        VALUES ('${p.rab}','${principal}','${booker}','${p.booking}','${p.rab}',repeat('a',64),1,0,'${p.buddy}',4,
          '${p.rab}','approval','${day(401)} 00:00+00','${original ? "confirmed" : "held"}',${original ? `'{"original":true}'` : "NULL"});
      INSERT INTO roam_occurrences(id,moment_id,host_id,cohosts,creation_terms,hold_seconds,reconfirm_seconds,meeting,
        capacity,starts_at,ends_at,request_until,decision_until,meet_until,allow_late,waitlist_enabled)
        VALUES ('${p.outing}',gen_random_uuid(),gen_random_uuid(),'{}','{}',60,60,'Museum entrance',3,
          '${day(400)} 10:00+00','${day(400)} 11:00+00','${day(400)} 08:00+00','${day(400)} 09:00+00','${day(400)} 10:15+00',false,true);
      INSERT INTO roam_trip_links(id,stop_id,stop_version,outing_id,checkpoint,booker,people,retired_by_request)
        VALUES ('${p.link}','${item}',0,'${p.outing}',1,'${booker}',ARRAY['${booker}','${guest}']::uuid[],NULL);
      INSERT INTO roam_core_jobs(operation,link,principal,review) VALUES ('${p.roam}','${p.link}','${principal}',repeat('b',64));`;
    };
    const told = (p: ReturnType<typeof pair>) => `(SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'to',CASE d.recipient WHEN '${booker}' THEN 'booker' WHEN '${guest}' THEN 'guest' ELSE 'other' END,'topic',d.topic,
        'from',CASE d.sender WHEN '${booker}' THEN 'booker' ELSE 'other' END,'job',d.source='${p.roam}','request',d.request_id='${p.link}',
        'shown',public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,d.recipient),
        'toStranger',public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,'${stranger}')) ORDER BY d.topic),'[]')
      FROM public.roam_activity_deliveries d WHERE d.outing='${p.outing}')`;
    /** The pair stops for `why`; the claim runs twice, as a second worker's would. */
    const stopped = (age: string, change = "", revoke = "", afterStop = "") => JSON.parse(exec(`BEGIN;
      INSERT INTO public.feature_flags(flag,enabled) VALUES ('roam_activity_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true;
      SET LOCAL session_replication_role=replica;
      INSERT INTO trip_plan_items(id,trip_id,title) VALUES ('${item}','${trip}','Museum');
      ${seed(first)}
      ${seed(next)}
      INSERT INTO profiles(id,handle,name) VALUES ('${principal}','pair_${principal.slice(0, 8)}','Coordinator'),
        ('${booker}','actor_${booker.slice(0, 8)}','Booker'),('${guest}','guest_${guest.slice(0, 8)}','Guest');
      INSERT INTO trips(id,owner_id,title,destination_city) VALUES ('${trip}','${booker}','Pair','Fixture City');
      INSERT INTO roam_trip_coordinators(trip,principal,expires_at) VALUES ('${trip}','${principal}','${day(365)}');
      INSERT INTO rab_source_contracts(kind,subject,principal,market,services,authority_reference)
        VALUES ('coordinator','${booker}','${principal}','Fixture City',ARRAY['walk'],'fixture');
      INSERT INTO rab_source_contracts(kind,subject,principal,market,services,authority_reference)
        VALUES ('central_payer','${booker}','${next.buddy}','Fixture City',ARRAY['walk'],'test payer');
      INSERT INTO rab_payer_reservations(operation,booking_id,issuer,coordinator,payer,effect,review,reservation,approval,amount_minor,currency,valid_until)
        SELECT id,booking_id,'${next.buddy}',issuer,payer,effect,review,reservation,approval,amount_minor,'USD',valid_until
        FROM rab_owner_operations WHERE id='${next.rab}';
      INSERT INTO roam_delegations(link,principal,review,generation) VALUES ('${next.link}','${principal}',repeat('b',64),gen_random_uuid());
      ${change}
      SET LOCAL session_replication_role=origin;
      ALTER TABLE trail_mixed_recoveries DISABLE TRIGGER trail_pair_clock;
      UPDATE trail_mixed_recoveries SET enqueued_at=clock_timestamp()-interval '${age}' WHERE id='${next.id}';
      ALTER TABLE trail_mixed_recoveries ENABLE TRIGGER trail_pair_clock;
      ${revoke}
      SET LOCAL ROLE service_role;
      SELECT trail_mixed_claim('${principal}',gen_random_uuid());
      SELECT trail_mixed_claim('${principal}',gen_random_uuid());
      RESET ROLE;
      ${afterStop}
      SELECT jsonb_build_object('advice', (SELECT public.roam_notice_current_topic(d.topic,d.request_id)
        FROM public.roam_activity_deliveries d WHERE d.request_id='${next.link}' AND d.source='${next.roam}' AND d.recipient='${booker}'), 'reason',(SELECT stopped_for FROM trail_mixed_recoveries WHERE id='${next.id}'),'stopped',${told(next)},'other',${told(first)});
      ROLLBACK;`).at(-1)!) as Json;
    const row = (to: string, topic: string) => ({ to, topic, from: "booker", job: true, request: true, shown: true, toStranger: false });
    const cases: [string, string, string, string, string][] = [
      ["expired", "request_expired", "16 minutes", "", ""],
      ["revoked", "request_revoked", "1 minute", "", `UPDATE roam_trip_coordinators SET expires_at=now() WHERE trip='${trip}';
        UPDATE roam_trip_coordinators SET expires_at='${day(365)}' WHERE trip='${trip}';`],
      ["revoked", "request_unfinished", "1 minute", "",
        `UPDATE rab_source_contracts SET enabled=false WHERE subject='${booker}' AND kind='coordinator';`],
      ["revoked", "request_unfinished", "1 minute",
        `UPDATE roam_trip_coordinators SET expires_at=now()-interval '1 minute' WHERE trip='${trip}';`,
        `UPDATE roam_trip_coordinators SET expires_at='${day(365)}' WHERE trip='${trip}';`],
      ["reconciliation", "request_review", "16 minutes", `UPDATE trail_mixed_recoveries SET roam_dispatch_claim=gen_random_uuid() WHERE id='${next.id}';`, ""],
    ];
    for (const [reason, topic, age_, change, revoke] of cases) {
      const got = stopped(age_, change, revoke);
      assert.equal(got.reason, reason);
      // "group_request_stopped" sorts before every "request_…" topic.
      assert.deepEqual(got.stopped, [row("guest", "group_request_stopped"), row("booker", topic)], `${reason}: ${JSON.stringify(got.stopped)}`);
      assert.deepEqual(got.other, [], `${reason}: the completed pair of the same trip was told something`);
    }
    const approvals = `UPDATE roam_trip_links SET consented=people WHERE id='${next.link}';`;
    const expired = stopped("16 minutes", approvals);
    assert.equal(expired.reason, "expired");
    assert.equal(expired.advice, "request_expired");
    const removed = stopped("16 minutes", approvals, "", `DELETE FROM roam_trip_coordinators WHERE trip='${trip}';`);
    assert.equal(removed.reason, "expired");
    // Later loss of approval changes retry advice, never the recorded stop or its audience.
    assert.equal(removed.advice, "request_unfinished");
    assert.deepEqual(removed.stopped, [row("guest", "group_request_stopped"), row("booker", "request_expired")]);
    assert.deepEqual(removed.other, []);
    // A pair inside its 15 minutes with nothing wrong is not stopped, and nobody is told anything.
    const waiting = stopped("1 minute");
    assert.deepEqual([waiting.reason, waiting.stopped, waiting.other], [null, [], []]);
  });
});
