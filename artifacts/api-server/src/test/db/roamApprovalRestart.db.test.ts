/**
 * 4430 (D13-2): at the rollout everyone on an unsent Roam request approves again, on top of 4391 and 4429, in a
 * throwaway clone. The clone is taken back to the time before 4430, and its mark is removed, so that each case is a
 * first installation.
 *
 * The time before 4343, when nothing recorded that a member lost the trip and came back, is made by disabling its
 * trigger. The approvals, handovers, workers and hosts are the installed ones. After each case the file is undone, its
 * mark is removed by hand, and the outings of the case are ended.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { pairWorld, pause, type Pair, type PairWorld } from "./trailPairWorld.ts";
import { bare, bodyOf, fixture, guardOf, md5, migration, rollback } from "./proposalFixtures.ts";

type Json = Record<string, any>;
const LAYER = migration(4430), UNDO = rollback(4430);
const PANEL = `SELECT jsonb_build_array(md5(prosrc),prosecdef,provolatile,proconfig,proacl::text,proowner) v FROM pg_proc WHERE oid='public.roam_trip_panel(uuid,uuid)'::regprocedure`;
const MARK = "SELECT to_regclass('public.roam_approval_restarts') IS NOT NULL";
const AGAIN = { error: "party_review_required" };
/** The closing repair of a migration, which looks only at people who are off the trip now. */
const closing = (n: number, from: string) => { const sql = migration(n), at = sql.lastIndexOf(from); assert.ok(at > 0); return sql.slice(at, sql.lastIndexOf("COMMIT;")); };

it("the panel edit starts from the 4343 body and the rollback puts that body back", () => {
  const swap = (text: string, from: string, to: string) => { assert.equal(text.split(from).length, 2, from); return text.replace(from, () => to); };
  let body = bodyOf(migration(4235), "roam_trip_panel");
  body = swap(body, "'{}',NULL)::public.roam_trip_links", "'{}',NULL,NULL)::public.roam_trip_links"); // 4330
  body = swap(body, "'{}',NULL,NULL)::public.roam_trip_links", "'{}',NULL,NULL,NULL)::public.roam_trip_links"); // 4343
  body = swap(body, "(owner_id=actor OR EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=t.id AND m.user_id=actor AND m.status='accepted'))", "public.trip_reservation_participant(actor,t.id)");
  assert.equal(guardOf(LAYER), md5(body));
  const texts = (sql: string) => { const m = /old_text text:=\$a\$([\s\S]*?)\$a\$;\s*new_text text:=\$b\$([\s\S]*?)\$b\$;/.exec(sql)!; return [m[1]!, m[2]!] as const; };
  const [from, to] = texts(LAYER);
  assert.deepEqual(texts(UNDO), [from, to]);
  const next = swap(body, from, to);
  assert.equal(guardOf(UNDO), md5(next));
  assert.equal(swap(next, to, from), body);
});

it("the forward file writes approvals, revisions, its own table and notices only; the rollback deletes nothing", () => {
  const code = (sql: string) => sql.replace(/--.*$/gm, "").replace(/'(?:[^']|'')*'/g, "''");
  const writes = [...code(LAYER).matchAll(/\b(UPDATE|INSERT INTO|DELETE FROM|TRUNCATE|DROP \w+)\s+(public\.\w+)(?:\s+SET\s+([\w,='{}().]+))?/g)].map((m) => `${m[1]} ${m[2]}${m[3] ? ` ${m[3]}` : ""}`);
  assert.deepEqual(writes, ["UPDATE public.roam_trip_links consented='',roster_revision=gen_random_uuid()", "INSERT INTO public.roam_approval_restarts", "INSERT INTO public.notifications"]);
  assert.deepEqual(code(UNDO).match(/\b(DROP|DELETE|TRUNCATE|UPDATE|INSERT)\b.*/g), ["DELETE FROM public.schema_migration_ledger WHERE filename='';"], "only its own receipt");
});

describe("4430: approvals start again at the rollout", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld, x: PairWorld;
  const said: string[] = [];
  before(async () => {
    w = await bookingOwnerWorld("roam_restart"); r = await roamWorld(w); x = await pairWorld(w, r);
    await paused(() => w.root.all(rollback(4434))); // the last file of the rollout comes off first
    await w.root.all(UNDO + "DROP TABLE public.roam_approval_restarts;" + rollback(4429));
    w.root.client.on("notice", (n) => { said.push(String(n.message)); });
  });
  afterEach(async () => {
    await w?.sweep();
    await w.root.all("ROLLBACK");
    // An aborted install also aborts the test's finally-block flag reset.
    await w.root.all("UPDATE public.feature_flags SET enabled=true WHERE flag='roam_public_live_plans_enabled'");
    if (await w.root.one<boolean>(MARK)) {
      if ((await w.root.one<Json>(PANEL))[0] === guardOf(UNDO)) await w.root.all(UNDO);
      await w.root.all("DROP TABLE public.roam_approval_restarts");
    }
    await x.seed("UPDATE public.roam_occurrences SET active=false");
    await pause(w, false);
  });
  after(async () => { await w?.close(); });

  const run = async (s: { principal: string }) => (await r.worker(s)).run();
  const refused = async (why: RegExp, sql = LAYER) => { await assert.rejects(w.root.all(sql), why); await w.root.all("ROLLBACK"); };
  const paused = async <T>(work: () => Promise<T>) => { await pause(w); try { return await work(); } finally { await pause(w, false); } };
  /** The operator's run, and what it reports: reviews, approvals, handovers, notices, paired stops. */
  async function restart() {
    said.length = 0;
    await paused(() => w.root.all(LAYER));
    const found = /unsent reviews: (\d+), approvals ended: (\d+), handovers ended: (\d+), notices: (\d+), paired stops to review: (\d+)/.exec(said.join("\n"));
    return found ? found.slice(1).map(Number) : null;
  }
  const link = (id: string) => w.root.one<Json>("SELECT to_jsonb(l) FROM public.roam_trip_links l WHERE id=$1", [id]);
  const whole = async (s: Stop, id = s.link) => [await link(id), await s.durable(id)];
  const record = (id: string) => w.root.one<Json | undefined>("SELECT to_jsonb(a)-'restarted_at'-'link' FROM public.roam_approval_restarts a WHERE link=$1", [id]);
  const notices = (who: string) => w.root.all<Json>("SELECT title,body,action_url,category,metadata FROM public.notifications WHERE user_id=$1 AND event_type='roam.approval_ended'", [who]);
  const consent = async (s: Stop, who: string, id = s.link) => assert.equal((await s.action(who, "consent", { checkpoint: 1 }, id)).myConsent, true);
  const panel = (s: Stop, who: string) => r.service.one<Json>("SELECT public.roam_trip_panel($1,$2) v", [who, s.trip]);
  /** The guest lost the trip and came back while nothing watched. */
  async function lostAndBack(s: Stop) {
    await w.root.all("ALTER TABLE public.trip_members DISABLE TRIGGER roam_revoke_member");
    try { for (const status of ["removed", "accepted"]) await w.root.all("UPDATE public.trip_members SET status=$3 WHERE trip_id=$1 AND user_id=$2", [s.trip, s.guest, status]); }
    finally { await w.root.all("ALTER TABLE public.trip_members ENABLE TRIGGER roam_revoke_member"); }
  }
  /** Nothing goes on by itself; after new approvals and a new handover exactly one request is made, under a new operation. */
  async function startsAgain(s: Stop, worker = "needs_review") {
    assert.deepEqual((await link(s.link)).consented, []);
    assert.equal((await s.durable()).delegations, 0);
    assert.equal(await run(s), worker);
    assert.deepEqual(await s.action(s.booker, "submit"), AGAIN);
    for (const who of s.people) { assert.deepEqual(await s.enqueue(), AGAIN); await consent(s, who); }
    assert.equal(await s.request(), null);
    const fresh = await s.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, s.operation);
    assert.equal(await run(s), "submitted");
    assert.equal((await s.request())?.outcome.outcome, "pending");
  }

  it("CONTROL: the installed repairs skip a member who is back, and the old approvals send the request", async () => {
    const s = await r.stop();
    await lostAndBack(s);
    const before = await whole(s);
    await w.root.all(closing(4343, "SELECT public.roam_forget_member_consent("));
    await w.root.all(closing(4363, "SELECT public.roam_coordinate(l.booker,l.id,'undelegate'"));
    assert.deepEqual(await whole(s), before);
    assert.equal(await run(s), "submitted");
    assert.ok(await s.request());
  });

  it("CONTROL: 4432 alone leaves the booker able to send on the old approvals", async () => {
    const s = await r.stop();
    await lostAndBack(s);
    // 4432 refuses without the mark of 4430. An empty one shows what 4432 does by itself.
    await pause(w);
    try {
      await assert.rejects(w.root.all(migration(4432)), /Install 4430/);
      await w.root.all("ROLLBACK; CREATE TABLE public.roam_approval_restarts(link uuid)");
      await w.root.all(migration(4432));
      await w.root.all("DROP TABLE public.roam_approval_restarts");
    } finally { await pause(w, false); }
    assert.equal((await s.action(s.booker, "submit")).receipt?.outcome, "pending");
    assert.ok(await s.request());
  });

  it("the fault: after the restart nothing is sent until everyone, the returned member too, approves again", async () => {
    const s = await r.stop();
    await lostAndBack(s);
    assert.deepEqual(await restart(), [1, 2, 1, 2, 0]);
    await startsAgain(s);
  });

  it("clears every kind of unsent review, once each, with the right counts", async () => {
    const queued = await r.stop(), dead = await r.stop(), jobless = await r.stop(), reserved = await r.stop();
    const never = await r.stop({ enqueue: false }), partly = await r.stop({ enqueue: false });
    await r.killedAt(dead, "roam_core_claim", "after");
    await dead.leaseDue();
    await w.root.all("DELETE FROM public.roam_core_jobs WHERE link=$1", [jobless.link]);
    const job = (await reserved.durable()).jobs[0]!;
    assert.equal((await r.service.one<Json>("SELECT public.roam_coordinate($1,$2,'reserve',$3) v", [reserved.principal, reserved.link, JSON.stringify({ operation: job.operation, review: job.review })])).state, "reserved");
    assert.equal((await partly.action(partly.guest, "revoke")).myConsent, false);
    assert.deepEqual(await restart(), [6, 11, 4, 11, 0]);
    for (const [s, approvals, handed] of [[queued, 2, true], [dead, 2, true], [jobless, 2, true], [reserved, 2, true], [never, 2, false], [partly, 1, false]] as const) {
      assert.deepEqual(await record(s.link), { approvals, handed_over: handed });
      assert.deepEqual((await s.durable()).native.map((n) => n.state).filter((n) => n === "reserved"), []);
      await startsAgain(s, !handed || s === jobless ? "idle" : s === reserved ? "fenced" : "needs_review");
    }
  });

  it("leaves sent, admitted, withdrawn, retired and ended reviews, and reviews without an approval, byte for byte", async () => {
    const pending = await r.stop(), admitted = await r.stop(), withdrawn = await r.stop(), ended = await r.stop(), retired = await r.stop(), empty = await r.stop({ enqueue: false });
    for (const s of [pending, admitted, withdrawn]) assert.equal(await run(s), "submitted");
    assert.equal((await admitted.approve()).outcome, "approved");
    assert.equal((await withdrawn.command(withdrawn.booker, { action: "withdraw", requestId: withdrawn.link })).outcome, "withdrawn");
    await x.seed(`UPDATE public.roam_occurrences SET active=false WHERE id='${ended.outing}'; UPDATE public.roam_trip_links SET retired_by_request=gen_random_uuid() WHERE id='${retired.link}'`);
    for (const who of empty.people) await empty.action(who, "revoke");
    const all = async () => { const out = []; for (const s of [pending, admitted, withdrawn, ended, retired, empty]) out.push(await whole(s)); return out; };
    const before = await all();
    assert.deepEqual(await restart(), [0, 0, 0, 0, 0]);
    assert.deepEqual(await all(), before);
  });

  it("a request that was sent and whose reply was lost counts as sent", async () => {
    const s = await r.stop();
    await r.killedAt(s, "roam_core_finish_outcome", "before");
    await s.leaseDue();
    const before = await link(s.link);
    assert.ok(before.receipt);
    assert.deepEqual(await restart(), [0, 0, 0, 0, 0]);
    assert.deepEqual(await link(s.link), before);
    assert.equal(await run(s), "submitted");
    assert.ok(await s.request());
  });

  it("refuses while Roam runs, while a worker holds a request, and on contradictory evidence, and changes nothing", async () => {
    const s = await r.stop();
    await refused(/Pause the Roam owner/);
    await r.killedAt(s, "roam_core_claim", "after");
    const before = await whole(s);
    await pause(w);
    await refused(/A worker still holds an unsent request/);
    assert.deepEqual(await whole(s), before);
    await s.leaseDue();
    await x.seed(`INSERT INTO public.roam_coord_operations VALUES('${s.principal}',gen_random_uuid(),'${s.link}',repeat('a',64),'submitted','{}')`);
    await refused(/without a receipt has a submitted operation/);
    assert.deepEqual([(await link(s.link)).consented, await w.root.one(MARK)], [before[0]!.consented, false]);
    await x.seed(`DELETE FROM public.roam_coord_operations WHERE link='${s.link}'`);
    assert.deepEqual((await restart())?.slice(0, 3), [1, 2, 1]);
  });

  it("a request being sent wins: the file gives up, and afterwards leaves it alone", async () => {
    const s = await r.stop({ enqueue: false }), booker = await w.session();
    await booker.all("BEGIN");
    assert.equal((await booker.one<Json>("SELECT public.roam_trip_action($1,$2,'submit','{}') v", [s.booker, s.link])).receipt.outcome, "pending");
    await pause(w);
    await refused(/lock timeout/);
    await booker.all("COMMIT");
    const before = await whole(s);
    assert.deepEqual(await restart(), [0, 0, 0, 0, 0]);
    assert.deepEqual(await whole(s), before);
  });

  it("the restart wins: a request that waited for it is refused and nothing is sent", async () => {
    const s = await r.stop({ enqueue: false }), [admin, booker] = [await w.session("owner"), await w.session()];
    await pause(w);
    await admin.all("BEGIN");
    await admin.client.query(bare(LAYER));
    const sending = booker.one<Json>("SELECT public.roam_trip_action($1,$2,'submit','{}') v", [s.booker, s.link]);
    await w.waitingOnLock(booker.pid);
    await admin.all("COMMIT");
    assert.deepEqual(await sending, AGAIN);
    assert.equal(await s.request(), null);
  });

  it("refuses while Roam runs also when there is nothing to end, and never ends anything later", async () => {
    const prior = await w.root.one<Json>(PANEL);
    await refused(/Pause the Roam owner/);
    assert.deepEqual([await w.root.one(MARK), await w.root.one(PANEL)], [false, prior]);
    await paused(() => w.root.all(LAYER));
    const next = await w.root.one<Json>(PANEL);
    assert.deepEqual([next[0], ...next.slice(1)], [guardOf(UNDO), ...prior.slice(1)]);
    await refused(/not the 4343 body/);
    const s = await r.stop(), before = await whole(s);
    await w.root.all(UNDO);
    said.length = 0;
    await w.root.all(LAYER);
    assert.match(said.join("\n"), /approvals started again before: nothing ended now/);
    assert.deepEqual(await whole(s), before);
    assert.equal(await run(s), "submitted");
  });

  it("lets only a database without the switch and without a review install it unpaused", async () => {
    await r.stop();
    await w.root.all("BEGIN");
    try {
      await w.root.all("DELETE FROM public.feature_flags WHERE flag='shared_moments_enabled'");
      await w.root.all("SAVEPOINT s");
      await assert.rejects(w.root.all(bare(LAYER)), /Pause the Roam owner/);
      await w.root.all("ROLLBACK TO SAVEPOINT s");
      await w.root.all("TRUNCATE public.roam_trip_links CASCADE");
      await w.root.all(bare(LAYER));
      assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_approval_restarts"), 0);
    } finally { await w.root.all("ROLLBACK"); }
  });

  it("needs the installed trigger that watches members", async () => {
    await w.root.all("ALTER TABLE public.trip_members DISABLE TRIGGER roam_revoke_member");
    try { await refused(/Install 4343, 4363 and 4391/); } finally { await w.root.all("ALTER TABLE public.trip_members ENABLE TRIGGER roam_revoke_member"); }
    assert.equal(await w.root.one(MARK), false);
  });

  // Restart invalidates the old review but leaves its job queued. The worker
  // claims one job per call, oldest due first, even after a new handover.
  async function dispatchBoth(s: Stop, fresh: string) {
    const states = async () => {
      const { jobs } = await s.durable();
      return [s.operation, fresh].map(id => jobs.find(j => j.operation === id)?.state);
    };
    assert.deepEqual(await states(), ["queued", "queued"]);
    assert.equal(await run(s), "needs_review");
    assert.deepEqual(await states(), ["needs_review", "queued"]);
    assert.equal(await s.request(), null);
    assert.equal(await run(s), "submitted");
    assert.deepEqual(await states(), ["needs_review", "submitted"]);
    assert.equal((await s.request())?.outcome.outcome, "pending");
    assert.equal(await run(s), "idle");
  }

  it("rollback and reinstallation keep the approvals given since, and the ended ones stay ended", async () => {
    const s = await r.stop(), waiting = await r.stop();
    assert.deepEqual((await restart())?.slice(0, 3), [2, 4, 2]);
    const installed = await w.root.one(PANEL);
    for (const who of s.people) await consent(s, who);
    const fresh = await s.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, s.operation);
    const all = async () => [await whole(s), await whole(waiting), await record(s.link), await record(waiting.link)];
    const before = await all();
    await w.root.all(UNDO);
    assert.equal((await w.root.one<Json>(PANEL))[0], guardOf(LAYER));
    assert.equal("approveAgain" in await panel(waiting, waiting.guest), false);
    await refused(/not the approval restart body/, UNDO);
    assert.deepEqual(await all(), before);
    assert.equal(await restart(), null, "it reports that it was done before");
    assert.deepEqual(await w.root.one(PANEL), installed);
    assert.deepEqual(await all(), before);
    await dispatchBoth(s, fresh.operation);
  });

  it("the trip names the review to each person until they confirm, and to nobody else", async () => {
    const s = await r.stop(), other = await r.stop({ enqueue: false });
    assert.equal("approveAgain" in await panel(s, s.guest), false, "CONTROL: an older database has no such field");
    await restart();
    const named = async (who: string, at = s) => (await panel(at, who)).approveAgain;
    for (const who of s.people) assert.deepEqual(await named(who), [s.link]);
    assert.equal((await panel(s, s.outsider)).error, "not_found");
    await consent(s, s.guest);
    assert.deepEqual([await named(s.guest), await named(s.booker)], [[], [s.link]]);
    await consent(s, s.booker);
    const fresh = await s.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, s.operation);
    await dispatchBoth(s, fresh.operation);
    assert.deepEqual(await named(s.booker), []);
    // Somebody who has left the trip is not asked to confirm a place, and neither is the rest of that group.
    await w.root.all("UPDATE public.trip_members SET status='left' WHERE trip_id=$1 AND user_id=$2", [other.trip, other.guest]);
    assert.equal((await panel(other, other.guest)).error, "not_found");
    assert.deepEqual(await named(other.booker, other), []);
  });

  it("writes one notice per person whose approval ended, says the extra step to the booker, and respects their settings", async () => {
    const s = await r.stop(), quiet = await r.stop(), muted = await r.stop({ enqueue: false }), partly = await r.stop({ enqueue: false });
    await w.root.all("INSERT INTO public.notification_preferences(user_id,in_app_enabled) VALUES ($1,false) ON CONFLICT(user_id) DO UPDATE SET in_app_enabled=false", [quiet.guest]);
    await w.root.all("INSERT INTO public.notification_category_preferences(user_id,category,in_app_enabled) VALUES ($1,'plans',false) ON CONFLICT(user_id,category) DO UPDATE SET in_app_enabled=false", [muted.guest]);
    await partly.action(partly.guest, "revoke");
    assert.deepEqual(await restart(), [4, 7, 2, 5, 0]);
    const text = `Earlier approvals for "Park" no longer count. Open the trip and confirm your place again if you still want to join.`;
    const notice = (body: string) => [{ title: "Please confirm your place again", body, action_url: `/trip/${s.trip}`, category: "plans", metadata: { tripId: s.trip, reviewId: s.link } }];
    assert.deepEqual(await notices(s.guest), notice(text));
    assert.deepEqual(await notices(s.booker), notice(`${text} When everyone has confirmed, you need to ask for the places again.`));
    assert.equal((await notices(muted.booker))[0]!.body, text);
    for (const who of [quiet.guest, muted.guest, partly.guest]) assert.deepEqual(await notices(who), []);
  });

  it("writes no notice for a trip that cannot show the review now", async () => {
    const s = await r.stop({ enqueue: false });
    await w.root.all("UPDATE public.feature_flags SET enabled=false WHERE flag='roam_public_live_plans_enabled'");
    try { assert.deepEqual(await restart(), [1, 2, 0, 0, 0]); } finally { await w.root.all("UPDATE public.feature_flags SET enabled=true WHERE flag='roam_public_live_plans_enabled'"); }
    assert.deepEqual((await panel(s, s.guest)).approveAgain, [s.link]);
  });

  it("the record is closed to every client role, names no person, and goes with its review", async () => {
    const s = await r.stop();
    await restart();
    for (const role of ["anon", "authenticated", "service_role"]) for (const right of ["SELECT", "INSERT", "UPDATE", "DELETE"])
      assert.equal(await w.root.one("SELECT has_table_privilege($1::name,'public.roam_approval_restarts',$2)", [role, right]), false, `${role} ${right}`);
    assert.equal(await w.root.one("SELECT relrowsecurity FROM pg_class WHERE oid='public.roam_approval_restarts'::regclass"), true);
    assert.equal(JSON.stringify(await w.root.all("SELECT * FROM public.roam_approval_restarts")).includes(s.booker), false);
    assert.equal(await w.root.one("SELECT confdeltype::text FROM pg_constraint WHERE conrelid='public.roam_approval_restarts'::regclass AND contype='f'"), "c", "deleted with its review");
  });

  it("paired stops: refuses without the reapproval step, keeps the booking and the money, and counts them for the operator", async () => {
    const question = /^--\s+(SELECT m\.id,m\.trip[^\n]*;)$/m.exec(LAYER)![1]!;
    const { pairs: [p] } = await x.trail() as { pairs: Pair[] };
    assert.equal((await x.enqueue(p!)).registered, true);
    const old = await x.operation(p!);
    const paid = () => w.root.one<Json>(`SELECT jsonb_build_array((SELECT to_jsonb(b) FROM public.rent_buddy_bookings b WHERE id=$1),(SELECT to_jsonb(a) FROM public.rab_owner_operations a WHERE id=$2),
      (SELECT jsonb_agg(to_jsonb(f)) FROM public.trail_party_funding f WHERE version=$3),(SELECT to_jsonb(m) FROM public.trail_mixed_recoveries m WHERE version=$3))`, [p!.booking, p!.rab, p!.version]);
    const before = [await whole(p!.s), await paid()];
    await pause(w);
    await refused(/Install 4429 first/);
    assert.deepEqual([await whole(p!.s), await paid()], before);
    await w.root.all(migration(4429));
    try {
      assert.deepEqual(await restart(), [1, 2, 1, 2, 1]);
      assert.deepEqual(await paid(), before[1]);
      assert.deepEqual((await w.root.all<Json>(question)).map((q) => [q.link, q.rab]), [[p!.link, p!.rab]]);
      assert.equal(await p!.s.request(), null);
      for (const who of p!.s.people) await consent(p!.s, who);
      const again = await x.enqueue(p!, randomUUID());
      assert.equal(again.registered, true, JSON.stringify(again));
      assert.notEqual(again.operation, old.operation);
      await x.submit(p!);
      assert.equal((await x.approve(p!)).outcome, "approved");
      assert.ok(await p!.s.request());
    } finally { await w.root.all(rollback(4429)); }
  });
});
