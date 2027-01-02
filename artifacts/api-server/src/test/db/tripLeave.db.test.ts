/**
 * A traveler leaves a trip (D18-2): 4440, on top of 4399. This suite takes it off in a throwaway clone, where the control
 * asks the kernel from before it and must see it refuse, and installs it again. The offline case proves that the
 * rollback gives back every text the file changes.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { HAVE_DB, command, exec, jsonLiteral, kernel, scalar, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { bare, bodyOf, guardOf, md5, migration, noticesOff, orderOf, rollback, script } from "./proposalFixtures.ts";
import { paidChangeWorld } from "./paidChangeWorld.ts";
import { heldPayment } from "./withdrawalSchedules.ts";
import { persistentPaymentProcessor } from "../helpers/persistentPaymentProcessor.ts";

type Json = Record<string, any>;
const LAYER = migration(4440), UNDO = rollback(4440);
const OLDER = script("2026-12-27-4440-return-to-previous-server"), OLDER_UNDO = script("2026-12-27-4440-rows-back-after-previous-server");
/** The rollbacks that must wait for this one's. 4395 has its check among its own. */
const EARLIER = [4328, 4329, 4343];
const INSTALLED = "SELECT to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL";
const TEXTS = `SELECT jsonb_object_agg(p.oid::regprocedure::text,md5(pg_get_functiondef(p.oid))||coalesce(p.proacl::text,'')) FROM pg_proc p
  WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('trip_kernel_execute','trail_fare_over','trip_snapshot_fold')`;
const FOLDS = `SELECT public.trip_snapshot_fold('{"stages":{},"plans":{},"crew_summary":{"u1":{"role":"member"}},"attendance":{}}'::jsonb,
  '{"type":"trip.participant_left","aggregate_version":1,"payload_json":{"payload":{},"result":{"user_id":"u1"}}}'::jsonb)`;

/** The database from before 4440, so without 4441 and 4471 either. Answers the texts as 4440 left them. The rollback of 4440 keeps the event in the snapshot fold on purpose, so that text is taken out here. */
async function before4440(w: World) {
  await refusedBy(w, UNDO, /Roll back 4441 before 4440/);
  await w.root.all(noticesOff());
  const texts = await w.root.one<Json>(TEXTS);
  await w.root.all(UNDO);
  const arm = /\$f\$(WHEN t = 'trip\.participant_left' THEN[^]*?)\$f\$\|\|arm/.exec(LAYER)![1]!;
  await w.root.all(`DO $undo$ DECLARE body text:=pg_get_functiondef('public.trip_snapshot_fold(jsonb,jsonb)'::regprocedure); arm text:=$arm$${arm}$arm$;
    BEGIN IF length(body)-length(replace(body,arm,''))<>length(arm) THEN RAISE EXCEPTION 'not the 4440 fold'; END IF; EXECUTE replace(body,arm,''); END $undo$`);
  return texts;
}

async function refusedBy(w: World, sql: string, why: RegExp) { await assert.rejects(w.root.all(sql), why); await w.root.all("ROLLBACK"); }

it("the rollback asks for the reviewed body and puts back each text the file replaced", () => {
  assert.equal(guardOf(UNDO), md5(bodyOf(LAYER, "trip_apply_departure")));
  const pairs = (sql: string, a: string, b: string) => [...sql.matchAll(new RegExp(`\\(\\$${a}\\$([\\s\\S]*?)\\$${a}\\$,\\s*\\$${b}\\$([\\s\\S]*?)\\$${b}\\$\\)`, "g"))].map((m) => [m[1]!, m[2]!]);
  const forward = pairs(LAYER, "old", "new"), back = pairs(UNDO, "new", "old");
  assert.deepEqual([forward.length, back.length], [3, 3]);
  forward.forEach(([was, now], i) => {
    assert.equal(now!.split(back[i]![0]!).length, 2, "the rollback finds what was written once");
    assert.equal(now!.replace(back[i]![0]!, () => back[i]![1]!), was);
  });
  const seat = "m.role::text IN ('owner','member')";
  assert.equal(migration(4395).slice(migration(4395).indexOf("FUNCTION public.trail_fare_over(")).split("$$")[1]!.split(seat).length, 2);
});

it("each earlier rollback asks for this one before its first change", () => {
  const code = (n: number) => rollback(n).replace(/^\s*--.*$/gm, "");
  for (const n of [...EARLIER, 4395]) {
    const sql = code(n), asks = sql.indexOf("to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL"), changes = sql.search(/^\s*(DROP|ALTER|CREATE|DELETE|UPDATE|EXECUTE)\b/m);
    assert.ok(asks > 0 && asks < changes, String(n));
  }
});

it("the rollback deletes nobody's row, says which servers may run, and names the separate step for an older one", () => {
  const code = (sql: string) => sql.replace(/^\s*--.*$/gm, "");
  const receipt = "DELETE FROM public.schema_migration_ledger WHERE filename='4440_trip_leave.sql';";
  assert.equal(UNDO.split(receipt).length, 2, "its own receipt is all it deletes");
  assert.doesNotMatch(code(UNDO).replace(receipt, ""), /\b(DELETE|TRUNCATE|DROP TABLE)\b/i);
  assert.match(UNDO, /no server may run that is older[\s\S]*0baec10df[\s\S]*4440-return-to-previous-server\.sql[\s\S]*4440-rows-back-after-previous-server\.sql/);
  assert.match(code(OLDER), /DELETE FROM public\.trip_members m WHERE m\.status='left'/);
  assert.match(code(OLDER_UNDO), /INSERT INTO public\.trip_members SELECT \* FROM public\.trip_left_members/);
  // The first lock either one takes is all of them, tried again and never waited for with some in hand.
  const locks = (sql: string) => /DO \$locks\$ BEGIN\n([\s\S]*?)\$locks\$;/.exec(sql)![1]!;
  assert.match(locks(OLDER), /LOCK TABLE public\.trips,public\.profiles,public\.trip_invite_links,public\.trip_members,public\.plan_editors IN EXCLUSIVE MODE;\s+RETURN;\s+EXCEPTION WHEN lock_not_available/);
  assert.equal(locks(OLDER_UNDO), locks(OLDER));
  for (const sql of [OLDER, OLDER_UNDO]) {
    assert.equal(code(sql).split("LOCK TABLE").length, 2);
    assert.match(code(sql), /SET LOCAL lock_timeout = '100ms';/);
    assert.doesNotMatch(code(sql).split("DO $locks$")[0]!, /\b(INSERT|UPDATE|DELETE|CREATE|ALTER)\b/);
  }
});

describe("4440: a traveler leaves a trip", { skip: !HAVE_DB }, () => {
  let w: World, chain: Json;
  before(async () => { w = await bookingOwnerWorld("trip_leave"); chain = await before4440(w); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const issue = (trip: string, type: string, actor: string, payload: object, over: object = {}) => kernel(command({ trip_id: trip, actor_user_id: actor, type, payload, ...over }));
  const ok = (answer: Json) => { assert.equal(answer.ok, true, JSON.stringify(answer)); return answer; };
  const refused = (sql: string, why: RegExp) => refusedBy(w, sql, why);
  /** A private trip with an organizer, the traveler this is about and one more, all through the ordinary commands. */
  function crew(role = "member") {
    const host = seedUser("leave_host"), ben = seedUser("leave_ben"), cam = seedUser("leave_cam"), trip = randomUUID();
    ok(issue(trip, "CREATE_TRIP", host, { title: "Leave", destination_city: "Porto", visibility: "private" }));
    for (const guest of [ben, cam]) {
      ok(issue(trip, "INVITE_PARTICIPANT", host, { user_id: guest }));
      ok(issue(trip, "ACCEPT_INVITE", guest, { invitation: JSON.parse(scalar(`SELECT json_build_object('host','${host}','created_at',created_at,'status',status) FROM public.trip_members WHERE trip_id='${trip}' AND user_id='${guest}'`)!) }));
    }
    exec(`UPDATE public.trip_members SET role='${role}',permissions='{"notes":true}' WHERE trip_id='${trip}' AND user_id='${ben}';
      INSERT INTO public.plan_editors(trip_id,user_id) VALUES ('${trip}','${ben}') ON CONFLICT DO NOTHING`);
    const at = `trip_id='${trip}' AND user_id='${ben}'`;
    return { host, ben, cam, trip, at };
  }
  type Trip = ReturnType<typeof crew>;
  const row = (t: Trip, who = t.ben): Json => JSON.parse(scalar(`SELECT to_jsonb(m)::text FROM public.trip_members m WHERE trip_id='${t.trip}' AND user_id='${who}'`)!);
  const joined = (t: Trip): string => JSON.parse(scalar(`SELECT to_json(created_at)::text FROM public.trip_members WHERE ${t.at}`)!);
  const leave = (t: Trip, over: object = {}, who = t.ben, created_at = joined(t)) => issue(t.trip, "LEAVE_TRIP", who, { created_at }, over);
  const direct = (t: Trip, created_at = joined(t), who = t.ben): Json =>
    JSON.parse(scalar(`SET ROLE service_role; SELECT public.trip_apply_departure('${t.trip}','${who}','${created_at}')`)!);
  /** Everything a refusal must leave alone. */
  const ledger = (t: Trip) => scalar(`SELECT jsonb_build_array((SELECT version FROM public.trips WHERE id='${t.trip}'),
    (SELECT count(*) FROM public.trip_events WHERE trip_id='${t.trip}'),(SELECT count(*) FROM public.trip_outbox WHERE trip_id='${t.trip}'),
    (SELECT count(*) FROM public.trip_command_receipts WHERE trip_id='${t.trip}'),
    (SELECT jsonb_agg(to_jsonb(m) ORDER BY user_id) FROM public.trip_members m WHERE trip_id='${t.trip}'))::text`);

  it("CONTROL: without it the kernel does not know the command and nothing changes", async () => {
    const t = crew(), before = ledger(t);
    assert.equal(leave(t).reason, "TRIP_COMMAND_UNKNOWN_TYPE");
    assert.equal(ledger(t), before);
    assert.equal(await w.root.one(INSTALLED), false);
    assert.equal("u1" in (await w.root.one<Json>(FOLDS)).crew_summary, true, "and a replay would keep somebody who left on the crew");
  });

  it("asks for what it needs, by name, before it changes anything", async () => {
    const before = await w.root.one(TEXTS);
    for (const [change, why] of [
      ["ALTER TABLE public.trip_organizer_offers RENAME COLUMN successor TO successor_other", /Install these first: trip_organizer_offers\.successor \(4291\)/],
      ["ALTER TABLE public.trip_crew_location_sessions RENAME COLUMN allowed_member_ids TO allowed_other", /trip_crew_location_sessions\.allowed_member_ids \(baseline\)/],
      ["ALTER TABLE public.meetups RENAME COLUMN approximate_date TO approximate_other", /meetups\.approximate_date \(baseline\)/],
      ["ALTER TABLE public.meetup_time_votes RENAME TO meetup_time_votes_other", /meetup_time_votes\.option_id \(baseline\), meetup_time_votes\.user_id \(baseline\)/],
      ["ALTER TABLE public.trip_presence RENAME TO trip_presence_other", /trip_presence\.user_id \(2763\)/],
      ["ALTER TABLE public.trip_members DISABLE TRIGGER roam_revoke_member", /needs these triggers on trip_members: roam_revoke_member \(4343\)/],
      ["DROP POLICY trips_client_scope ON public.trips", /Install 4399 first/],
    ] as const) {
      await w.root.all(`BEGIN; ${change}`);
      await refused(bare(LAYER), why);
    }
    assert.deepEqual(await w.root.one(TEXTS), before);
  });

  it("installs once and is closed to clients", async () => {
    await w.root.all(LAYER);
    assert.equal(await w.root.one(INSTALLED), true);
    assert.deepEqual(await w.root.one(TEXTS), chain, "the same texts as in the installed chain");
    assert.equal("u1" in (await w.root.one<Json>(FOLDS)).crew_summary, false);
    await refused(LAYER, /already installed/);
    for (const role of ["anon", "authenticated"])
      assert.throws(() => exec(`SET ROLE ${role}; SELECT public.trip_apply_departure('${randomUUID()}','${randomUUID()}',now())`), /permission denied/);
    assert.deepEqual(JSON.parse(scalar(`SET ROLE service_role; SELECT public.trip_apply_departure('00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000','1970-01-01')`)!),
      { ok: false, reason: "TRIP_NOT_FOUND" }, "what the server asks to learn whether leaving is possible");
  });

  for (const role of ["member", "co_host", "viewer"]) for (const mode of ["kernel", "direct"] as const)
    it(`${mode}: a ${role} leaves, and the row keeps what a return needs`, () => {
      const t = crew(role), was = row(t);
      assert.equal((mode === "kernel" ? leave(t) : direct(t)).ok, true);
      const now = row(t);
      assert.deepEqual([now.status, now.role, now.permissions, now.created_at, now.permissions_version], ["left", role, was.permissions, was.created_at, was.permissions_version + 1]);
      assert.equal(now.joined_at, was.joined_at ?? was.created_at, "a departure always says when the person joined");
      assert.equal(scalar(`SELECT count(*) FROM public.plan_editors WHERE ${t.at}`), "1");
      assert.equal(row(t, t.cam).status, "accepted");
    });

  it("the kernel records one step, one event, one message for the outbox and one receipt, and a repeat adds nothing", () => {
    const t = crew(), before = JSON.parse(ledger(t)!), key = randomUUID(), at = joined(t);
    const first = ok(leave(t, { idempotency_key: key }));
    const after = JSON.parse(ledger(t)!);
    assert.deepEqual([0, 1, 2, 3].map((i) => after[i] - before[i]), [1, 1, 1, 1]);
    assert.deepEqual(JSON.parse(scalar(`SELECT jsonb_build_array(type,payload_json#>>'{result,user_id}',payload_json#>>'{result,status}') FROM public.trip_events WHERE trip_id='${t.trip}' ORDER BY sequence DESC LIMIT 1`)!),
      ["trip.participant_left", t.ben, "left"]);
    const again = ok(leave(t, { idempotency_key: key }, t.ben, at));
    assert.deepEqual([again.duplicate, again.version], [true, first.version]);
    assert.equal(leave(t, {}, t.ben, at).reason, "TRIP_AUTH_NOT_CREW", "a new key from somebody who already left");
    assert.deepEqual(JSON.parse(ledger(t)!), after);
    assert.deepEqual(direct(t, at), { ok: true, duplicate: true, role: "member", status: "left" });
  });

  it("gives no role to somebody who left: neither a crew role nor an invitation in place of a real one", () => {
    const t = crew(), was = scalar(`SELECT role FROM public.trip_members WHERE ${t.at}`);
    ok(leave(t));
    const before = ledger(t);
    for (const role of ["member", "viewer", "invited"])
      assert.equal(issue(t.trip, "SET_PARTICIPANT_ROLE", t.host, { user_id: t.ben, role }).reason, "TRIP_PARTICIPANT_NOT_FOUND", role);
    assert.equal(ledger(t), before);
    assert.equal(row(t).role, was);
    ok(issue(t.trip, "SET_PARTICIPANT_ROLE", t.host, { user_id: t.cam, role: "viewer" }));
  });

  it("the key of another command answers as a duplicate and ends nothing: the server never sends one", () => {
    const t = crew(), key = randomUUID();
    ok(issue(t.trip, "ADD_PLAN", t.ben, { title: "Lunch" }, { idempotency_key: key }));
    assert.equal(leave(t, { idempotency_key: key }).duplicate, true);
    assert.equal(row(t).status, "accepted");
  });

  for (const [what, reason, change, who, at] of [
    ["the organizer", "TRIP_PARTICIPANT_IS_OWNER", null, "host", null],
    ["an earlier membership", "TRIP_PARTICIPANT_CHANGED", null, "ben", "2020-01-01T00:00:00Z"],
    ["a place kept only as a record", "TRIP_PARTICIPANT_CHANGED", `UPDATE public.trip_members SET permissions='{"access":"retained_record_only"}' WHERE $AT`, "ben", null],
    ["a removed traveler", "TRIP_PARTICIPANT_NOT_FOUND", "UPDATE public.trip_members SET status='removed' WHERE $AT", "ben", null],
    ["somebody invited", "TRIP_PARTICIPANT_NOT_FOUND", "UPDATE public.trip_members SET role='invited' WHERE $AT", "ben", null],
    ["a cancelled trip", "TRIP_LIFECYCLE_ENDED", "UPDATE public.trips SET status='cancelled' WHERE id='$TRIP'", "ben", null],
    ["a trip whose last day passed", "TRIP_LIFECYCLE_ENDED", "UPDATE public.trips SET start_date='2020-01-01',end_date='2020-01-02',timezone='Asia/Tokyo' WHERE id='$TRIP'", "ben", null],
    ["a trip whose last day passed, in a zone nobody knows", "TRIP_LIFECYCLE_ENDED", "UPDATE public.trips SET start_date='2020-01-01',end_date='2020-01-02',timezone='Nowhere/Else' WHERE id='$TRIP'", "ben", null],
  ] as const) it(`refuses ${what} and changes nothing`, () => {
    const t = crew();
    // The row is put in this state directly, past the rules that guard an ordinary client.
    if (change) exec(`SET session_replication_role='replica'; ${change.replace("$AT", t.at).replace("$TRIP", t.trip)}`);
    const before = ledger(t), answer = direct(t, at ?? (who === "host" ? row(t, t.host).created_at : joined(t)), t[who]);
    assert.deepEqual([answer.ok, answer.reason], [false, reason]);
    assert.equal(ledger(t), before);
  });

  it("a command without exactly the membership time is malformed", () => {
    const t = crew(), before = ledger(t);
    for (const payload of [{}, { created_at: 5 }, { created_at: joined(t), user_id: t.cam }])
      assert.equal(issue(t.trip, "LEAVE_TRIP", t.ben, payload).reason, "TRIP_COMMAND_MALFORMED");
    assert.equal(ledger(t), before);
  });

  it("ends what the crew sees of the person, and nothing of anybody else or of another trip", () => {
    const t = crew(), u = crew(), group = randomUUID(), [open, met] = [randomUUID(), randomUUID()];
    const plans = Object.fromEntries(["interested", "going", "maybe", "cant_go", "done"].map((k) => [k, randomUUID()]));
    exec(`SET session_replication_role='replica';
      INSERT INTO public.trip_plan_items(id,trip_id,creator_id,title,status) VALUES ${Object.entries(plans).map(([k, id]) => `('${id}','${t.trip}','${t.host}','${k}','${k === "done" ? "done" : "confirmed"}')`).join()};
      INSERT INTO public.trip_plan_participants(plan_id,user_id,attendance_state) VALUES ${Object.entries(plans).flatMap(([k, id]) => [t.ben, t.cam].map((p) => `('${id}','${p}','${k === "done" ? "going" : k}')`)).join()};
      INSERT INTO public.trip_subgroups(id,trip_id,name,created_by) VALUES ('${group}','${t.trip}','Walkers','${t.ben}');
      INSERT INTO public.trip_subgroup_members(subgroup_id,user_id) VALUES ('${group}','${t.ben}'),('${group}','${t.cam}');
      INSERT INTO public.trip_meeting_checkpoints(id,trip_id,created_by,label,lat,lng,status,closed_at) VALUES ('${open}','${t.trip}','${t.host}','Gate',1,1,'open',NULL),('${met}','${t.trip}','${t.host}','Bar',1,1,'met',now());
      INSERT INTO public.trip_meeting_checkpoint_participants(checkpoint_id,user_id) VALUES ('${open}','${t.ben}'),('${open}','${t.cam}'),('${met}','${t.ben}');
      INSERT INTO public.trip_organizer_offers(trip,offer,organizer,successor,version,membership) VALUES ('${t.trip}',gen_random_uuid(),'${t.host}','${t.ben}',1,'{}')`);
    // The same person is on the other trip too.
    exec(`SET session_replication_role='replica'; INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ('${u.trip}','${t.ben}','member','accepted');
      ${[t, u].flatMap((x) => [t.ben, x.cam].map((p) => `INSERT INTO public.trip_crew_location_sessions(trip_id,user_id,expires_at) VALUES ('${x.trip}','${p}',now()+interval '1 hour');
        INSERT INTO public.trip_presence(trip_id,user_id,presence_state,observed_at,expires_at) VALUES ('${x.trip}','${p}','at_plan',now(),now()+interval '1 hour');`)).join("\n")}`);
    ok(leave(t));
    const shares = (trip: string, who: string) => scalar(`SELECT status||'/'||(stopped_at IS NOT NULL)||'/'||(SELECT count(*) FROM public.trip_presence p WHERE p.trip_id=s.trip_id AND p.user_id=s.user_id) FROM public.trip_crew_location_sessions s WHERE trip_id='${trip}' AND user_id='${who}'`);
    assert.deepEqual([shares(t.trip, t.ben), shares(t.trip, t.cam), shares(u.trip, t.ben), shares(u.trip, u.cam)], ["stopped/true/0", "active/false/1", "active/false/1", "active/false/1"]);
    const states = (who: string) => JSON.parse(scalar(`SELECT coalesce(jsonb_object_agg(i.title,a.attendance_state),'{}') FROM public.trip_plan_participants a JOIN public.trip_plan_items i ON i.id=a.plan_id WHERE i.trip_id='${t.trip}' AND a.user_id='${who}'`)!);
    assert.deepEqual(states(t.ben), { going: "left", maybe: "left", cant_go: "cant_go", done: "going" });
    assert.deepEqual(states(t.cam), { interested: "interested", going: "going", maybe: "maybe", cant_go: "cant_go", done: "going" });
    assert.equal(scalar(`SELECT string_agg((left_at IS NULL)::text,',' ORDER BY user_id='${t.cam}') FROM public.trip_subgroup_members WHERE subgroup_id='${group}'`), "false,true");
    assert.deepEqual(JSON.parse(scalar(`SELECT jsonb_agg(jsonb_build_array(checkpoint_id,user_id) ORDER BY checkpoint_id='${met}') FROM public.trip_meeting_checkpoint_participants WHERE checkpoint_id IN ('${open}','${met}')`)!),
      [[open, t.cam], [met, t.ben]]);
    assert.equal(scalar(`SELECT count(*) FROM public.trip_organizer_offers WHERE trip='${t.trip}'`), "0");
  });

  it("takes the person off the trip's open meetups, and off no other", () => {
    const t = crew(), u = crew(), local = "(clock_timestamp() AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'UTC'";
    const day = "(clock_timestamp() AT TIME ZONE 'America/Los_Angeles')::date";
    exec(`UPDATE public.trips SET timezone='America/Los_Angeles' WHERE id='${t.trip}'`);
    // name: trip, creator, status, starts, ends, and the day of one without an hour
    const meetups: Record<string, [string | null, string, string, string, string, string?]> = {
      "today, no hour": [t.trip, t.host, "active", "NULL", "NULL", day], "in two days, no hour": [t.trip, t.host, "active", "NULL", "NULL", `${day}+2`],
      "yesterday, no hour": [t.trip, t.host, "active", "NULL", "NULL", `${day}-1`], "moved from a past day to tomorrow": [t.trip, t.host, "confirmed", "now()+interval '1 day'", "NULL", `${day}-3`],
      "no time yet": [t.trip, t.host, "active", "NULL", "NULL"], tomorrow: [t.trip, t.host, "confirmed", "now()+interval '1 day'", "NULL"],
      underway: [t.trip, t.host, "confirmed", "now()-interval '20 hours'", "now()+interval '1 hour'"],
      "tonight, stored as the local hour": [t.trip, t.host, "confirmed", `${local}+interval '2 hours'`, "NULL"], "their own": [t.trip, t.ben, "active", "NULL", "NULL"],
      over: [t.trip, t.host, "confirmed", "now()-interval '2 days'", "NULL"], cancelled: [t.trip, t.host, "cancelled", "NULL", "NULL"],
      "another trip": [u.trip, u.host, "active", "NULL", "NULL"], "no trip": [null, t.host, "active", "NULL", "NULL"],
    }, ids: string[] = [];
    for (const [title, [trip, creator, status, starts, ends, date = "NULL"]] of Object.entries(meetups)) {
      const id = randomUUID(), option = randomUUID(); ids.push(id);
      exec(`SET session_replication_role='replica';
        INSERT INTO public.meetups(id,trip_id,creator_id,title,status,starts_at,ends_at,approximate_date) VALUES ('${id}',${trip ? `'${trip}'` : "NULL"},'${creator}','${title}','${status}',${starts},${ends},${date});
        INSERT INTO public.meetup_time_options(id,meetup_id,proposed_date) VALUES ('${option}','${id}','2030-01-01');
        ${[t.ben, t.cam].map((p) => `INSERT INTO public.meetup_invites(meetup_id,user_id,status) VALUES ('${id}','${p}','going'); INSERT INTO public.meetup_time_votes(option_id,user_id,vote) VALUES ('${option}','${p}','yes');`).join("")}`);
    }
    const all = `('${ids.join("','")}')`, KEPT = ["another trip", "cancelled", "no trip", "over", "yesterday, no hour"];
    const on = (who: string) => JSON.parse(scalar(`SELECT jsonb_build_array(
      (SELECT jsonb_agg(m.title ORDER BY m.title COLLATE "C") FROM public.meetup_invites i JOIN public.meetups m ON m.id=i.meetup_id WHERE i.user_id='${who}' AND m.id IN ${all}),
      (SELECT jsonb_agg(m.title ORDER BY m.title COLLATE "C") FROM public.meetup_time_votes v JOIN public.meetup_time_options o ON o.id=v.option_id JOIN public.meetups m ON m.id=o.meetup_id WHERE v.user_id='${who}' AND m.id IN ${all}))`)!);
    ok(leave(t));
    assert.deepEqual(on(t.ben), [KEPT, KEPT]);
    assert.deepEqual(on(t.cam), [Object.keys(meetups).sort(), Object.keys(meetups).sort()]);
    assert.equal(scalar(`SELECT count(*) FROM public.meetups WHERE id IN ${all}`), String(ids.length), "also the one they created");
  });

  it("on a trip without a known time zone, a meetup counts as past only once it is past everywhere on earth", () => {
    for (const zone of ["NULL", "'Nowhere/Unknown'"]) {
      const t = crew(), last = "((clock_timestamp() AT TIME ZONE 'UTC')-interval '12 hours')";
      exec(`UPDATE public.trips SET timezone=${zone} WHERE id='${t.trip}'`);
      const rows = { "its day has begun or is still to come somewhere": ["NULL", `${last}::date`], "its day is over everywhere": ["NULL", `${last}::date-1`],
        "an hour that is still to come somewhere": [`${last} AT TIME ZONE 'UTC'+interval '2 hours'`, "NULL"], "an hour that is past everywhere": [`${last} AT TIME ZONE 'UTC'-interval '2 hours'`, "NULL"] };
      const ids = Object.entries(rows).map(([title, [starts, date]]) => {
        const id = randomUUID(), option = randomUUID();
        exec(`SET session_replication_role='replica';
          INSERT INTO public.meetups(id,trip_id,creator_id,title,status,starts_at,approximate_date) VALUES ('${id}','${t.trip}','${t.host}','${title}','confirmed',${starts},${date});
          INSERT INTO public.meetup_time_options(id,meetup_id,proposed_date) VALUES ('${option}','${id}','2030-01-01');
          INSERT INTO public.meetup_invites(meetup_id,user_id,status) VALUES ('${id}','${t.ben}','going'); INSERT INTO public.meetup_time_votes(option_id,user_id,vote) VALUES ('${option}','${t.ben}','yes');`);
        return id;
      });
      ok(leave(t));
      const kept = (from: string) => JSON.parse(scalar(`SELECT coalesce(jsonb_agg(m.title ORDER BY m.title COLLATE "C"),'[]') FROM ${from} AND x.user_id='${t.ben}' AND m.id IN ('${ids.join("','")}')`)!);
      const past = ["an hour that is past everywhere", "its day is over everywhere"];
      assert.deepEqual(kept("public.meetup_invites x JOIN public.meetups m ON m.id=x.meetup_id WHERE true"), past, zone);
      assert.deepEqual(kept("public.meetup_time_votes x JOIN public.meetup_time_options o ON o.id=x.option_id JOIN public.meetups m ON m.id=o.meetup_id WHERE true"), past, zone);
    }
  });

  it("no live position is shared with the person any more, also after a return", () => {
    protect(true);
    const t = crew(), u = crew(), share = (trip: string, who: string, allowed: string, status = "active") => { const id = randomUUID();
      exec(`SET session_replication_role='replica'; INSERT INTO public.trip_crew_location_sessions(id,trip_id,user_id,status,expires_at,allowed_member_ids) VALUES ('${id}','${trip}','${who}','${status}',now()+interval '1 hour',${allowed})`); return id; };
    const both = share(t.trip, t.cam, `'{${t.host},${t.ben}}'`), only = share(t.trip, t.host, `'{${t.ben}}'`), over = share(t.trip, t.cam, `'{${t.ben}}'`, "stopped"), other = share(u.trip, u.cam, `'{${t.ben}}'`);
    const allowed = (id: string) => JSON.parse(scalar(`SELECT to_jsonb(allowed_member_ids) FROM public.trip_crew_location_sessions WHERE id='${id}'`)!);
    ok(leave(t));
    const after = [[t.host], [], [t.ben], [t.ben]];
    assert.deepEqual([both, only, over, other].map(allowed), after, "a share with nobody left is shown to nobody, not to everybody");
    comeBack(t);
    assert.deepEqual([both, only, over, other].map(allowed), after);
  });

  it("a declined return invitation is not a departure: the row says that nobody joined", () => {
    const t = crew();
    ok(leave(t));
    assert.notEqual(row(t).joined_at, null);
    invite(t);
    respond(t, "DECLINE_INVITE");
    assert.deepEqual([row(t).status, row(t).joined_at], ["left", null], "the server tells no organizer about it");
  });

  it("a replay of the trip shows the departed person on no open plan, as the tables do", () => {
    const t = crew(), plan = (title: string) => ok(issue(t.trip, "ADD_PLAN", t.host, { title })).result.id as string;
    const plans = { going: plan("Lunch"), interested: plan("Museum"), cant_go: plan("Hike") };
    for (const [attendance_state, plan_id] of Object.entries(plans)) for (const who of [t.ben, t.cam]) ok(issue(t.trip, "JOIN_PLAN", who, { plan_id, attendance_state }));
    const version = Number(scalar(`SELECT version FROM public.trips WHERE id='${t.trip}'`));
    exec(`SET ROLE service_role; SELECT public.trip_snapshot_write('${t.trip}',${version})`);
    ok(leave(t));
    const state = JSON.parse(scalar(`SELECT public.trip_snapshot_replay('${t.trip}',public.trip_snapshot_seed('${t.trip}'),0,(SELECT version FROM public.trips WHERE id='${t.trip}'))`)!);
    const table = JSON.parse(scalar(`SELECT coalesce(jsonb_object_agg(a.plan_id||'/'||a.user_id,a.attendance_state),'{}') FROM public.trip_plan_participants a JOIN public.trip_plan_items i ON i.id=a.plan_id WHERE i.trip_id='${t.trip}'`)!);
    const his = (all: Json) => Object.fromEntries(Object.entries(all).filter(([k]) => k.endsWith(t.ben)).map(([k, v]) => [Object.entries(plans).find(([, id]) => k.startsWith(id))![0], v]));
    assert.deepEqual(his(state.attendance), { going: "left", cant_go: "cant_go" });
    assert.deepEqual(state.attendance, table);
    assert.deepEqual([t.ben in state.crew_summary, t.cam in state.crew_summary, state.unfolded ?? null], [false, true, null]);
    assert.equal(JSON.parse(scalar(`SET ROLE service_role; SELECT public.trip_snapshot_verify_replay('${t.trip}',${version})`)!).equal, true, "also from a snapshot taken before the departure");
  });

  /** The trip's chat with Ben in it, `own` when Ben had left the chat before. */
  function chat(t: Trip, own = false) {
    const thread = randomUUID();
    exec(`INSERT INTO public.message_threads(id,thread_type,trip_id,title,status) VALUES ('${thread}','trip','${t.trip}','Leave','active');
      INSERT INTO public.message_thread_members(thread_id,user_id,role,left_at) VALUES ('${thread}','${t.ben}','member',${own ? "'2026-01-01T00:00:00Z'" : "NULL"})`);
    return () => scalar(`SELECT concat_ws('/',(left_at IS NULL)::text,(trip_access_ended_at IS NOT NULL)::text,(trip_return_from_at IS NOT NULL)::text) FROM public.message_thread_members WHERE thread_id='${thread}' AND user_id='${t.ben}'`);
  }
  const protect = (on: boolean) => exec(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('telegraph_history_bound_enabled',${on}) ON CONFLICT(flag) DO UPDATE SET enabled=excluded.enabled`);
  function invite(t: Trip) {
    const was = row(t), at = joined(t);
    ok(issue(t.trip, "INVITE_PARTICIPANT", t.host, { user_id: t.ben, departure: { role: was.role, created_at: at, permissions_version: was.permissions_version } }));
  }
  const invitation = (t: Trip): Json => JSON.parse(scalar(`SELECT json_build_object('host','${t.host}','created_at',created_at,'status',status) FROM public.trip_members WHERE ${t.at}`)!);
  /** Ben's answer to an invitation he was shown, the way the server sends it. */
  const respond = (t: Trip, type: "ACCEPT_INVITE" | "DECLINE_INVITE") =>
    ok(JSON.parse(scalar(`SET ROLE service_role; SELECT public.trip_invitation_response_once(${jsonLiteral(command({ trip_id: t.trip, actor_user_id: t.ben, type, payload: { invitation: { ...invitation(t), reviewed: true, revision: "c".repeat(64) } } }))},true)`)!));
  function comeBack(t: Trip) { invite(t); respond(t, "ACCEPT_INVITE"); }

  it("closes the trip chat with the place, and a reviewed return opens both again", () => {
    protect(true);
    const t = crew(), seat = chat(t), first = joined(t), key = randomUUID();
    ok(leave(t, { idempotency_key: key }));
    assert.equal(seat(), "false/true/false");
    comeBack(t);
    assert.deepEqual([row(t).status, seat()], ["accepted", "true/false/true"]);
    // The old request, delivered late, is about a membership that is over.
    assert.equal(leave(t, { idempotency_key: key }, t.ben, first).duplicate, true);
    assert.equal(leave(t, {}, t.ben, first).reason, "TRIP_PARTICIPANT_CHANGED");
    assert.equal(row(t).status, "accepted");
    ok(leave(t));
    assert.deepEqual([row(t).status, seat()], ["left", "false/true/true"]);
  });

  it("a chat the person had left themself stays closed after a return", () => {
    protect(true);
    const t = crew(), seat = chat(t, true);
    ok(leave(t)); comeBack(t);
    assert.equal(seat()!.split("/")[0], "false");
  });

  it("two departures at once: one ends the place, the other finds it ended", async () => {
    const t = crew(), at = joined(t), [a, b] = [await w.session(), await w.session()];
    const send = (s: typeof a) => s.one<Json>("SELECT public.trip_kernel_execute($1::jsonb)", [JSON.stringify(command({ trip_id: t.trip, actor_user_id: t.ben, type: "LEAVE_TRIP", payload: { created_at: at } }))]);
    await a.all("BEGIN");
    assert.equal((await send(a)).ok, true);
    const second = send(b);
    await w.waitingOnLock(b.pid);
    await a.all("COMMIT");
    assert.equal((await second).reason, "TRIP_AUTH_NOT_CREW");
    assert.equal(scalar(`SELECT count(*) FROM public.trip_events WHERE trip_id='${t.trip}' AND type='trip.participant_left'`), "1");
  });

  it("a removal, or a new organizer, that is being saved wins over a departure", async () => {
    for (const [change, reason] of [
      ["DELETE FROM public.trip_members WHERE trip_id=$1 AND user_id=$2", "TRIP_PARTICIPANT_NOT_FOUND"],
      ["WITH o AS (UPDATE public.trip_members SET role=CASE WHEN user_id=$2 THEN 'owner' ELSE 'member' END::public.member_role WHERE trip_id=$1 AND (user_id=$2 OR role='owner')) UPDATE public.trips SET owner_id=$2 WHERE id=$1", "TRIP_PARTICIPANT_IS_OWNER"],
    ] as const) {
      const t = crew(), at = joined(t), [host, ben] = [await w.session("owner"), await w.session()];
      await host.all("BEGIN");
      await host.all("SET LOCAL session_replication_role='replica'");
      await host.all("SELECT 1 FROM public.trips WHERE id=$1 FOR UPDATE", [t.trip]);
      await host.all(change, [t.trip, t.ben]);
      const late = ben.one<Json>("SELECT public.trip_apply_departure($1,$2,$3)", [t.trip, t.ben, at]);
      await w.waitingOnLock(ben.pid);
      await host.all("COMMIT");
      assert.equal((await late).reason, reason);
      assert.equal(scalar(`SELECT count(*) FROM public.trip_members WHERE trip_id='${t.trip}' AND status='left'`), "0");
    }
  });

  it("recovers a committed departure after restart without replaying a return or a declined invitation", async () => {
    const apply = migration(4441), undo = rollback(4441);
    // CONTROL: without it a departure leaves no trace that a restarted server could find.
    assert.equal(scalar("SELECT to_regclass('public.trip_departure_notices') IS NULL"), "t");
    await w.root.all(UNDO);
    await refused(apply, /Install 4440 before the departure notices/);
    await w.root.all(LAYER);
    await w.root.all(apply);
    await refused(apply, /already installed/);
    const t = crew(), old = joined(t);
    const claim = "SELECT public.claim_trip_departure_notice(NULL,NULL,NULL)";
    const pending = () => scalar("SELECT count(*) FROM public.trip_departure_notices");
    const retry = () => exec("UPDATE public.trip_departure_notices SET due=now()-interval '1 second'");
    const take = () => JSON.parse(scalar(`SET ROLE service_role; ${claim}`)!);
    const finish = (lease: string) => scalar(`SET ROLE service_role; SELECT public.finish_trip_departure_notice('${t.trip}','${t.ben}','${old}','${lease}')`);
    for (const role of ["anon", "authenticated"]) {
      assert.throws(() => exec(`SET ROLE ${role}; ${claim}`), /permission denied/);
      assert.throws(() => exec(`SET ROLE ${role}; SELECT public.finish_trip_departure_notice(NULL,NULL,NULL,NULL)`), /permission denied/);
    }
    assert.throws(() => exec("SET ROLE service_role; SELECT * FROM public.trip_departure_notices"), /permission denied/);
    assert.equal(pending(), "0");
    exec(`BEGIN; SELECT public.trip_apply_departure('${t.trip}','${t.ben}','${old}'); ROLLBACK;`);
    assert.equal(pending(), "0");
    ok(leave(t));
    assert.equal(direct(t).duplicate, true);
    assert.equal(pending(), "1");
    await refused(UNDO, /Roll back 4441 before 4440/);
    await refused(undo, /Drain departure notices/);
    const first = JSON.parse(scalar(`SET ROLE service_role; SELECT public.claim_trip_departure_notice('${t.trip}','${t.ben}','${old}')`)!);
    assert.equal(first.person, t.ben);
    assert.deepEqual(take(), {});
    retry();
    const next = take();
    assert.notEqual(next.lease, first.lease);
    assert.equal(finish(first.lease), "f");
    assert.equal(finish(next.lease), "t");
    assert.equal(pending(), "0");
    comeBack(t);
    ok(direct(t));
    assert.equal(pending(), "1");
    comeBack(t);
    assert.deepEqual(take(), { discarded: true });
    ok(leave(t));
    exec("UPDATE public.trip_departure_notices SET until_at=now()-interval '1 second'");
    assert.deepEqual(take(), { discarded: true });
    invite(t);
    respond(t, "DECLINE_INVITE");
    assert.equal(pending(), "0");
    await w.root.all(undo);
    assert.equal(scalar("SELECT to_regclass('public.trip_departure_notices') IS NULL"), "t");
    // The departure works without the file, and is not taken in when the file comes back.
    const away = crew(), soon = crew();
    ok(leave(away));
    await w.root.all(apply);
    assert.equal(pending(), "0");
    ok(leave(soon));
    assert.equal(take().person, soon.ben);
    exec("DELETE FROM public.trip_departure_notices");
    await w.root.all(undo);
  });

  it("the older rollbacks refuse while it is installed, and it is undone and installed again without losing a departure", async () => {
    const t = crew(), kept = crew();
    ok(leave(t));
    // 4427 also goes before 4328, and says so first.
    for (const n of EARLIER) await refused(orderOf(n).replace(/^.*Roll back 4427 before 4328.*\n/m, ""), new RegExp(`Roll back 4440 before ${n}`));
    const on = await w.root.one<Json>(TEXTS);
    await w.root.all(UNDO);
    assert.equal(await w.root.one(INSTALLED), false);
    await refused(orderOf(4329), /Roll back 4442 before 4329/);
    await w.root.all(orderOf(4343));
    await refused(UNDO, /not installed/);
    assert.equal(leave(kept).reason, "TRIP_COMMAND_UNKNOWN_TYPE");
    assert.equal(row(t).status, "left");
    comeBack(t);
    await w.root.all(LAYER);
    assert.deepEqual(await w.root.one(TEXTS), on);
    ok(leave(t)); ok(leave(kept));
  });

  it("for an older server, and only then, the rows are kept elsewhere, and they come back as they were", async () => {
    protect(true);
    const t = crew(), later = crew(), seat = chat(t);
    ok(leave(t)); ok(leave(later));
    const place = (x: Trip) => scalar(`SELECT to_jsonb(m)::text FROM public.trip_members m WHERE ${x.at}`), was = place(t), saved = place(later), left = "SELECT count(*)::int FROM public.trip_members WHERE status='left'";
    await refused(OLDER, /Roll back 4440 first/);
    await w.root.all(UNDO);
    assert.deepEqual([place(t), place(later)], [was, saved], "the ordinary rollback leaves them");
    await w.root.all(OLDER); await w.root.all(OLDER);
    assert.deepEqual([await w.root.one(left), place(t), seat()], [0, null, "false/true/false"]);
    for (const role of ["anon", "authenticated", "service_role"]) assert.throws(() => exec(`SET ROLE ${role}; SELECT 1 FROM public.trip_left_members`), /permission denied/);
    // While the older server runs, one of them is invited anew and joins.
    ok(issue(later.trip, "INVITE_PARTICIPANT", later.host, { user_id: later.ben }));
    const invited = place(later);
    await w.root.all(OLDER_UNDO);
    assert.deepEqual([place(t), place(later)], [was, invited], "a newer place wins");
    assert.equal(await w.root.one("SELECT to_regclass('public.trip_left_members') IS NULL"), true);
    await w.root.all(LAYER);
    comeBack(t);
    assert.deepEqual([row(t).status, seat()], ["accepted", "true/false/true"], "the reviewed return still works");
  });

  it("the right to edit the plan does not come back with an ordinary invitation, and the undo returns it with the old place only", async () => {
    protect(true);
    const editor = (t: Trip) => scalar(`SELECT count(*) FROM public.plan_editors WHERE ${t.at}`);
    const joins = (t: Trip) => { ok(issue(t.trip, "INVITE_PARTICIPANT", t.host, { user_id: t.ben })); ok(issue(t.trip, "ACCEPT_INVITE", t.ben, { invitation: invitation(t) })); };
    const returned = crew(), [away, back, given, never] = [crew(), crew(), crew(), crew()];
    exec(`DELETE FROM public.plan_editors WHERE ${never.at}`);
    // The measure: somebody who left and came back in the ordinary way has no such right until the organizer gives it.
    ok(leave(returned)); comeBack(returned);
    assert.equal(editor(returned), "0");
    for (const t of [away, back, given, never]) ok(leave(t));
    assert.deepEqual([away, back, given, never].map(editor), ["1", "1", "1", "0"]);
    await w.root.all(UNDO); await w.root.all(OLDER);
    assert.deepEqual([away, back, given, never].map(editor), ["0", "0", "0", "0"]);
    assert.equal(scalar(`SELECT count(*) FROM public.plan_editors WHERE trip_id='${returned.trip}'`), "0");
    joins(back); joins(given);
    assert.deepEqual([row(back).status, editor(back)], ["accepted", "0"], "the same as after a return");
    // The organizer gives it anew. A second run is about other rows and leaves it.
    exec(`INSERT INTO public.plan_editors(trip_id,user_id) VALUES ('${given.trip}','${given.ben}')`);
    await w.root.all(OLDER);
    assert.deepEqual([away, back, given, never].map(editor), ["0", "0", "1", "0"]);
    await w.root.all(OLDER_UNDO);
    assert.deepEqual([away, back, given, never].map(editor), ["1", "0", "1", "0"]);
    assert.equal(row(away).status, "left");
    await w.root.all(LAYER);
    comeBack(away);
    assert.equal(scalar(`SELECT departure->>'plan_editor' FROM public.trip_return_invitations WHERE trip_id='${away.trip}'`), "true", "a return invitation still records what the person had");
    assert.equal(editor(away), "0");
  });

  it("neither step waits with a lock another writer needs: whoever holds one finishes, and the step follows", async () => {
    const t = crew();
    ok(leave(t));
    await w.root.all(UNDO);
    for (const script of [OLDER, OLDER, OLDER_UNDO]) for (const [first, then] of [
      // The kernel's order, and that of a member inserted directly.
      ["SELECT 1 FROM public.trips WHERE id=$1 FOR UPDATE", "UPDATE public.trip_members SET updated_at=now() WHERE trip_id=$1 AND role='owner'"],
      ["UPDATE public.trip_members SET updated_at=now() WHERE trip_id=$1 AND role='owner'", "SELECT 1 FROM public.trips WHERE id=$1 FOR UPDATE"],
    ] as const) {
      if (script === OLDER_UNDO && await w.root.one("SELECT to_regclass('public.trip_left_members') IS NULL")) await w.root.all(OLDER);
      const [writer, step] = [await w.session("owner"), await w.session("owner")];
      await writer.all("BEGIN"); await writer.all(first, [t.trip]);
      const done = step.all(script); done.catch(() => {}); // awaited below
      await new Promise((r) => setTimeout(r, 1500)); // longer than deadlock_timeout: it asked, gave up and asked again
      await writer.all(then, [t.trip]);
      await writer.all("COMMIT");
      await done;
    }
    assert.equal(row(t).status, "left");
    await w.root.all(LAYER);
  });

  it("a rollback puts back the exact kernel and fare texts", async () => {
    const world = await bookingOwnerWorld("trip_leave_texts");
    try {
      const pick = async () => { const { "trip_snapshot_fold(jsonb,jsonb)": _fold, ...rest } = await world.root.one<Json>(TEXTS); return rest; };
      await world.root.all(noticesOff());
      const installed = await pick();
      assert.equal(Object.keys(installed).length, 2);
      await world.root.all(UNDO);
      const before = await pick();
      for (const [name, text] of Object.entries(before)) assert.notEqual(text, installed[name], name);
      await world.root.all(LAYER);
      assert.deepEqual(await pick(), installed);
      await world.root.all(UNDO);
      assert.deepEqual(await pick(), before);
    } finally { await world.close(); }
  });
});

describe("4440: a Trail payment of somebody who left", { skip: !HAVE_DB }, () => {
  it("stands as one of somebody who was removed: it cannot be taken any more, and the rollback waits for it", async () => {
    const files = mkdtempSync(join(tmpdir(), "rumazi-leave-")), processor = persistentPaymentProcessor(join(files, "one.jsonl"));
    const w = await paidChangeWorld({ processor: processor.provider });
    try {
      const worker = await w.worker(), over = (id: string) => w.one<boolean>("SELECT public.trail_fare_over($1)", [id]);
      const old = await heldPayment(w, worker, "Before");
      /** The payer's row alone says `left`. Without the triggers, which close the whole review and hide what the fare rule itself says. */
      const rowOnly = async () => {
        await w.db.query("BEGIN; SET LOCAL session_replication_role='replica'");
        try {
          await w.db.query("UPDATE public.trip_members SET status='left' WHERE trip_id=$1 AND user_id=$2", [old.trip, w.id.ben]);
          return (await w.db.query("SELECT public.trail_fare_over($1) v", [old.instruction])).rows[0].v;
        } finally { await w.db.query("ROLLBACK"); }
      };
      await w.db.query(noticesOff());
      await w.db.query(UNDO);
      assert.equal(await rowOnly(), false, "CONTROL: the rule of 4395 alone still counts the payer as a traveler");
      await w.db.query(LAYER);
      assert.equal(await rowOnly(), true, "the new rule does not");
      assert.equal(await over(old.instruction), false, "nobody left yet");
      const left = (await w.db.query("SELECT public.trip_apply_departure($1,$2,(SELECT created_at FROM public.trip_members WHERE trip_id=$1 AND user_id=$2)) v", [old.trip, w.id.ben])).rows[0].v;
      assert.equal(left.ok, true, JSON.stringify(left));
      assert.equal(await over(old.instruction), true);
      assert.equal(await old.act("capture", worker), null);
      await assert.rejects(w.db.query(UNDO), /unfinished Trail payment/);
      await w.db.query("ROLLBACK");
      await worker.call("operator", w.id.admin, old.instruction, "CASE-1");
      await w.db.query(UNDO);
    } finally { await w.close(); processor.close(); rmSync(files, { recursive: true, force: true }); }
  });
});
