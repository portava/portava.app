/**
 * Migrations 4470 (one confirmed time for a meetup, no way in by an ended invite link, every use of a share link counted, no place for a guest who has left) and 4471 (a trip proposal ends
 * at expires_at) on a copy of the database this suite is given, with rows in every state, also those that break the new
 * rules. First the faults on the earlier structure, then the change, a second run, unknown texts, what the earlier
 * server still writes, sessions that wait for each other, and the way back. Synthetic people; the copy is dropped.
 * The same rules over HTTP: lateAnswers.http.db.test.ts.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { HAVE_DB, LOCAL_DB_URL, command, exec, kernel, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const M4470 = file("../../migrations/4470_meetup_confirm_and_invite_link.sql"), M4471 = file("../../migrations/4471_trip_proposal_expiry.sql");
const BACK4470 = file("../../../../../db/rollback/2026-12-28-4470-meetup-confirm-and-invite-link-rollback.sql"), BACK4471 = file("../../../../../db/rollback/2026-12-28-4471-trip-proposal-expiry-rollback.sql");
const COPY = "late_answers_migrations";
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); useDatabase(urlOf(COPY)); };
type Row = Record<string, any>;

const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); return r.stderr; };
const refused = (sql: string, words: RegExp) => { const r = psql(sql); assert.notEqual(r.status, 0, "it was expected to refuse"); assert.match(r.stderr, words); };
const has = (name: string) => scalar(`SELECT to_regprocedure('${name}') IS NOT NULL`) === "t";
const CONFIRM = "public.confirm_meetup_time(uuid,uuid,timestamptz,timestamptz)", CLAIM = "public.claim_invite_link_slot_for_user(uuid,uuid)", COUNT = "public.count_event_share_link_use(uuid)", KERNEL = "public.trip_kernel_execute(jsonb)", SEAT = "public.seat_approved_guest(uuid,uuid,timestamptz,uuid)", QUEUE = "public.queue_approved_guest(uuid,uuid,timestamptz,uuid)", LEAVE = "public.leave_event(uuid,uuid,boolean)", ENDED = "public.approved_place_ended(uuid,uuid,timestamptz)";
const text = (name: string) => rows<Row>(`SELECT pg_get_functiondef('${name}'::regprocedure) AS body`)[0]!.body as string;
/** Everything of the catalog that the two migrations touch. */
const structure = () => JSON.stringify(rows(`SELECT 'f' AS kind,p.oid::regprocedure::text AS name,md5(pg_get_functiondef(p.oid)) AS body,coalesce(p.proacl::text,'') AS acl FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('trip_kernel_execute','claim_invite_link_slot_for_user','confirm_meetup_time','trip_members_link_still_open','count_event_share_link_use','seat_approved_guest','queue_approved_guest','leave_event','approved_place_ended')
  UNION ALL SELECT 'i',indexname,indexdef,'' FROM pg_indexes WHERE tablename IN ('meetup_time_options','trip_members','trip_invite_links') UNION ALL SELECT 't',tgname::text,pg_get_triggerdef(oid),'' FROM pg_trigger WHERE tgrelid='public.trip_members'::regclass AND NOT tgisinternal ORDER BY 1,2`));

let organizer = "", trip = "";
function meetup(status = "active", starts: string | null = null, options: { id?: string; date?: string; block?: string; time?: string; confirmed?: boolean; made?: string }[] = []) {
  const m = randomUUID();
  exec(`INSERT INTO meetups(id,creator_id,title,status,starts_at) VALUES('${m}','${organizer}','Coffee','${status}',${starts ? `'${starts}'` : "NULL"});` + options.map((o) =>
    `INSERT INTO meetup_time_options(id,meetup_id,proposed_date,time_block,proposed_time,confirmed,created_at) VALUES('${o.id ?? randomUUID()}','${m}','${o.date ?? "2027-03-01"}',${o.block ? `'${o.block}'` : "NULL"},${o.time ? `'${o.time}'` : "NULL"},${o.confirmed ?? false},'${o.made ?? "2026-12-01"}');`).join("\n"));
  return m;
}
const confirmed = (m: string) => rows<Row>(`SELECT id FROM meetup_time_options WHERE meetup_id='${m}' AND confirmed ORDER BY id`).map((r) => r.id);
function link(more = "") {
  const id = randomUUID();
  exec(`INSERT INTO trip_invite_links(id,trip_id,token,created_by,expires_at) VALUES('${id}','${trip}','${id}','${organizer}',now()+interval '1 day'); ${more.replace(/\$/g, `WHERE id='${id}'`)}`);
  return id;
}
const REVOKED = "UPDATE trip_invite_links SET revoked_at=now() $", OVER = "UPDATE trip_invite_links SET expires_at=now()-interval '1 second' $";
const claim = (id: string, who: string) => scalar(`SELECT claim_invite_link_slot_for_user('${id}','${who}')`);
const joins = (id: string, who: string) => `INSERT INTO trip_members(trip_id,user_id,role,status,joined_at,invite_link_id) VALUES('${trip}','${who}','member','accepted',now(),'${id}')`;
function proposal(ends: string) {
  const id = randomUUID();
  exec(`INSERT INTO trip_proposals(id,trip_id,proposal_type,payload_json,status,expires_at,decision_rule,proposed_by) VALUES('${id}','${trip}','add_plan','{"plan":{"title":"Dinner","category":"food","day_date":"2027-03-01"}}','pending',${ends},'host','${organizer}')`);
  return id;
}
const say = (type: string, id: string, more: Row = {}) => command({ trip_id: trip, actor_user_id: organizer, type, payload: { proposal_id: id, ...more } });

/** Two sessions: `first` holds its lock while `second` waits for it; `held` runs in between. */
async function waiting(first: string, second: string, held: (a: pg.Client) => Promise<unknown> = async () => {}): Promise<any> {
  const [a, b] = [new pg.Client(urlOf(COPY)), new pg.Client(urlOf(COPY))];
  await Promise.all([a.connect(), b.connect()]);
  try {
    const pid = (await b.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    await a.query("BEGIN"); await a.query(first);
    let early: { got: unknown } | null = null;
    const answer = b.query(second).then((r) => Object.values(r.rows[0] ?? {})[0], (e) => e.message);
    void answer.then((got) => { early = { got }; });
    while ((await a.query("SELECT cardinality(pg_blocking_pids($1)) AS n", [pid])).rows[0].n === 0) assert.equal(early, null, "it did not wait for the other session");
    await held(a);
    await a.query("COMMIT");
    return await answer;
  } finally { await a.end(); await b.end(); }
}

describe("migrations 4470 and 4471", { skip }, () => {
  const [x, y, z] = [1, 2, 3].map((n) => `00000000-0000-4000-8000-00000000000${n}`) as [string, string, string];
  const made: Record<string, string> = {};
  let earlier = "", earlierKernel = "", keptBefore = "";
  const kept = () => JSON.stringify(rows(`SELECT 'member' AS kind,user_id::text AS a,status::text AS b,invite_link_id::text AS c FROM trip_members UNION ALL SELECT 'link',id::text,use_count::text,coalesce(revoked_at::text,'')||coalesce(expires_at::text,'') FROM trip_invite_links
    UNION ALL SELECT 'proposal',id::text,status,expires_at::text FROM trip_proposals UNION ALL SELECT 'meetup',id::text,status,coalesce(starts_at::text,'')||updated_at::text FROM meetups UNION ALL SELECT 'option',id::text,proposed_date::text,created_at::text FROM meetup_time_options ORDER BY 1,2`));

  before(() => {
    onServer(`DROP DATABASE IF EXISTS "${COPY}" WITH (FORCE)`);
    onServer(`CREATE DATABASE "${COPY}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
    if (has(CONFIRM)) for (const sql of [file("../../../../../db/rollback/2026-12-28-4474-trip-proposal-finished-plan-rollback.sql"), file("../../../../../db/rollback/2026-12-28-4473-trip-places-under-the-lock-rollback.sql"), BACK4471, BACK4470]) run(sql); // 4473 and 4474 changed the kernel after 4471
    exec("UPDATE feature_flags SET enabled=true WHERE flag='trip_kernel_enabled'");
    organizer = seedUser("migrationowner"); trip = randomUUID();
    exec(`INSERT INTO trips(id,owner_id,title,destination_city,status) VALUES('${trip}','${organizer}','Rome','Rome','planning')`);
    earlier = structure(); earlierKernel = text(KERNEL);
  });
  after(() => { try { onServer(`DROP DATABASE IF EXISTS "${COPY}" WITH (FORCE)`); } finally { useDatabase(null); } });

  it("the earlier structure lets somebody in by an ended link, takes an answer to an ended proposal and keeps two confirmed times", () => {
    for (const end of [REVOKED, OVER]) {
      const who = seedUser("migrationguest"), id = link(end);
      assert.equal(claim(id, who), "claimed");
      exec(joins(id, who));
    }
    const p = proposal("now()-interval '1 hour'");
    assert.equal(kernel(say("VOTE_ON_PROPOSAL", p, { vote: "yes" })).ok, true);
    assert.equal(kernel(say("ACCEPT_PROPOSAL", p)).ok, true);
    made.accepted = p;
    made.open = proposal("now()-interval '1 hour'"); made.endless = proposal("NULL");
    // Two confirmed times: the one the meetup starts at stays, by its part of the day or by its hour; without such a one the newest.
    made.block = meetup("confirmed", "2027-03-01T09:00Z", [{ id: x, block: "morning", confirmed: true }, { id: y, block: "evening", confirmed: true, made: "2026-12-05" }, { id: z, block: "late" }]);
    const [a, b, c, d, e] = Array.from({ length: 5 }, () => randomUUID()) as [string, string, string, string, string];
    made.hour = meetup("confirmed", "2027-03-01T10:30Z", [{ id: a, time: "10:30:40", confirmed: true }, { id: b, time: "20:00", confirmed: true, made: "2026-12-05" }]); made.hourKept = a;
    made.none = meetup("cancelled", null, [{ id: c, block: "morning", confirmed: true }, { id: d, block: "morning", confirmed: true, made: "2026-12-05" }]); made.noneKept = d;
    made.one = meetup("confirmed", "2027-04-01T09:00Z", [{ id: e, block: "morning", confirmed: true }]); made.oneKept = e;
    made.draft = meetup("draft", null, [{ block: "morning" }, { block: "evening" }]);
    keptBefore = kept();
  });

  it("4470 clears only the second confirmed times and changes no other row", () => {
    assert.match(run(M4470), /4470: 3 second confirmed time/);
    assert.deepEqual([confirmed(made.block!), confirmed(made.hour!), confirmed(made.none!), confirmed(made.one!), confirmed(made.draft!)], [[x], [made.hourKept], [made.noneKept], [made.oneKept], []]);
    assert.equal(kept(), keptBefore);
  });
  it("4471 adds two passages to the kernel and nothing else in it changes", () => {
    run(M4471);
    const lines = text(KERNEL).split("\n"), was = earlierKernel.split("\n"), added: string[] = [];
    let at = 0;
    for (const l of lines) { if (at < was.length && l === was[at]) at += 1; else added.push(l); }
    assert.equal(at, was.length, "every earlier line is there, in the same order");
    assert.equal(added.length, 10);
    assert.deepEqual(added.slice(0, 5), added.slice(5));
    assert.match(added[1]!, /expires_at <= clock_timestamp\(\)/);
    assert.equal(kept(), keptBefore);
  });
  it("a second run of each changes nothing", () => {
    const now = structure();
    run(M4470); run(M4471);
    assert.equal(structure(), now);
    assert.equal(kept(), keptBefore);
  });
  it("only the server may run the functions", () => {
    for (const f of [CONFIRM, CLAIM, COUNT, SEAT, QUEUE, LEAVE, ENDED, KERNEL, "public.trip_members_link_still_open()"]) for (const role of ["anon", "authenticated"]) {
      assert.equal(scalar(`SELECT has_function_privilege('${role}','${f}','EXECUTE')`), "f", `${role} ${f}`);
    }
    for (const f of [CONFIRM, CLAIM, COUNT, SEAT, QUEUE, LEAVE, ENDED, KERNEL]) assert.equal(scalar(`SELECT has_function_privilege('service_role','${f}','EXECUTE')`), "t", f);
  });

  it("confirm_meetup_time answers in a word for every state and writes only when it confirms", () => {
    const confirm = (m: string, o: string, seen = `(SELECT updated_at FROM meetups WHERE id='${m}')`, at = "2027-03-01T09:00Z") =>
      JSON.parse(exec(`SET LOCAL ROLE service_role; SELECT public.confirm_meetup_time('${m}','${o}','${at}',${seen})::text`, { single: true }).at(-1)!).outcome;
    for (const status of ["draft", "active", "confirmed"]) {
      const [a, b] = [randomUUID(), randomUUID()], m = meetup(status, null, [{ id: a, block: "morning" }, { id: b, block: "evening", confirmed: status === "confirmed" }]);
      assert.equal(confirm(m, a, "now()-interval '1 day'"), "changed");
      assert.equal(confirm(m, a), "confirmed", status);
      assert.deepEqual([confirmed(m), scalar(`SELECT status FROM meetups WHERE id='${m}'`)], [[a], "confirmed"]);
      assert.equal(confirm(m, a, "now()-interval '1 day'"), "already");
      assert.equal(confirm(m, randomUUID()), "option_not_found");
      assert.equal(confirm(m, confirmed(made.one!)[0]!), "option_not_found", "a time of another meetup");
    }
    const c = randomUUID(), gone = meetup("cancelled", null, [{ id: c, block: "morning" }]);
    assert.equal(confirm(gone, c), "cancelled");
    assert.deepEqual([confirmed(gone), scalar(`SELECT status FROM meetups WHERE id='${gone}'`)], [[], "cancelled"]);
    assert.equal(confirm(randomUUID(), c), "not_found");
  });
  it("a cancellation that is not finished yet is waited for, and the meetup stays cancelled", async () => {
    const a = randomUUID(), m = meetup("active", null, [{ id: a, block: "morning" }]);
    const answer = await waiting(`UPDATE meetups SET status='cancelled' WHERE id='${m}'`, `SELECT public.confirm_meetup_time('${m}','${a}','2027-03-01T09:00Z',(SELECT updated_at FROM meetups WHERE id='${m}'))`);
    assert.deepEqual([answer.outcome, scalar(`SELECT status FROM meetups WHERE id='${m}'`), confirmed(m)], ["cancelled", "cancelled", []]);
  });
  it("the earlier server still confirms with separate writes, and cannot leave two confirmed times", () => {
    const [a, b] = [randomUUID(), randomUUID()], m = meetup("active", null, [{ id: a, block: "morning" }, { id: b, block: "evening" }]);
    for (const o of [a, b]) {
      exec(`UPDATE meetup_time_options SET confirmed=false WHERE meetup_id='${m}' AND confirmed; UPDATE meetup_time_options SET confirmed=true WHERE id='${o}'; UPDATE meetups SET status='confirmed' WHERE id='${m}'`);
      assert.deepEqual(confirmed(m), [o]);
    }
    refused(`UPDATE meetup_time_options SET confirmed=true WHERE id='${a}'`, /meetup_time_options_one_confirmed/);
  });

  it("an ended link gives no place, also not to somebody who has claimed one, and an open one works as before", () => {
    for (const end of [REVOKED, OVER]) {
      const who = seedUser("migrationguest"), fresh = link(end), used = link();
      assert.equal(claim(fresh, who), "limit_reached");
      assert.deepEqual([claim(used, who), claim(used, who)], ["claimed", "already_attempted"]);
      exec(end.replace("$", `WHERE id='${used}'`));
      assert.equal(claim(used, who), "limit_reached");
      refused(joins(used, who), /invite_link_closed/);
      assert.equal(scalar(`SELECT use_count FROM trip_invite_links WHERE id='${fresh}'`), "0");
    }
    const who = seedUser("migrationguest"), other = seedUser("migrationguest"), id = link("UPDATE trip_invite_links SET max_uses=1 $");
    assert.equal(claim(id, who), "claimed");
    exec(joins(id, who));
    assert.equal(claim(id, other), "limit_reached");
    assert.equal(claim(randomUUID(), who), "limit_reached");
    exec(`UPDATE trip_invite_links SET revoked_at=now() WHERE id='${id}'; UPDATE trip_members SET role='co_host' WHERE user_id='${who}'; INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${trip}','${other}','member','accepted')`);
  });
  it("a revocation that is not finished yet is waited for by the claim and by the new member", async () => {
    const who = seedUser("migrationguest"), a = link(), b = link();
    assert.equal(await waiting(`UPDATE trip_invite_links SET revoked_at=now() WHERE id='${a}'`, `SELECT claim_invite_link_slot_for_user('${a}','${who}')`), "limit_reached");
    assert.equal(claim(b, who), "claimed");
    assert.equal(await waiting(`UPDATE trip_invite_links SET revoked_at=now() WHERE id='${b}'`, joins(b, who)), "invite_link_closed");
  });

  it("every use of a share link is counted, also when two come at once, and not one too many", async () => {
    const event = randomUUID(), shared = (max: number | null) => { const id = randomUUID(); exec(`INSERT INTO event_share_links(id,event_id,creator_id,max_uses) VALUES('${id}','${event}','${organizer}',${max})`); return id; };
    const uses = (id: string) => scalar(`SELECT use_count FROM event_share_links WHERE id='${id}'`), count = (id: string) => `SELECT public.count_event_share_link_use('${id}')`;
    exec(`INSERT INTO events(id,host_id,title,state,visibility,starts_at) VALUES('${event}','${organizer}','Walk','open','public',now()+interval '1 day')`);
    const one = shared(1), many = shared(null);
    assert.equal(exec(`SET LOCAL ROLE service_role; ${count(one)}`, { single: true }).at(-1), "counted");
    assert.deepEqual([scalar(count(one)), uses(one), scalar(count(randomUUID()))], ["used_up", "1", "not_found"]);
    assert.deepEqual([await waiting(count(many), count(many)), uses(many)], ["counted", "2"]);
    const last = shared(1);
    assert.deepEqual([await waiting(count(last), count(last)), uses(last)], ["used_up", "1"]);
  });

  const approved = () => {
    const [guest, event] = [seedUser("migrationguest"), randomUUID()], since = "2026-12-28T10:00:00.123Z";
    exec(`INSERT INTO events(id,host_id,title,state,visibility,starts_at,max_attendees) VALUES('${event}','${organizer}','Walk','open','invite_only',now()+interval '1 day',2)`);
    const log = (action: string, actor: string, metadata: Row, at: string) => exec(`INSERT INTO event_activity_log(event_id,actor_id,action,metadata,created_at) VALUES('${event}','${actor}','${action}','${JSON.stringify(metadata)}','${at}')`);
    const seat = (at = since) => `SELECT public.seat_approved_guest('${event}','${guest}','${at}','${organizer}')`;
    const asServer = (sql: string) => exec(`SET LOCAL ROLE service_role; ${sql}`, { single: true }).at(-1);
    const queue = (at = since) => `SELECT public.queue_approved_guest('${event}','${guest}','${at}','${organizer}')`, leave = (fromQueue = false) => `SELECT public.leave_event('${event}','${guest}',${fromQueue})`;
    return { guest, event, log, sql: seat, queueSql: queue, leaveSql: leave, queue: (at?: string) => asServer(queue(at)), leave: (fromQueue?: boolean) => asServer(leave(fromQueue)),
      waits: () => rows<Row>(`SELECT position FROM event_waitlist WHERE event_id='${event}' AND user_id='${guest}'`).map((r) => r.position),
      entries: () => rows<Row>(`SELECT action,metadata->>'outcome' AS outcome FROM event_activity_log WHERE event_id='${event}' ORDER BY created_at`).map((r) => r.outcome ?? r.action),
      seat: (at?: string) => exec(`SET LOCAL ROLE service_role; ${seat(at)}`, { single: true }).at(-1),
      answers: (status: string, at: string) => `INSERT INTO event_rsvps(event_id,user_id,status,updated_at) VALUES('${event}','${guest}','${status}','${at}')`,
      stored: () => [scalar(`SELECT status FROM event_rsvps WHERE event_id='${event}' AND user_id='${guest}'`) || null, rows(`SELECT metadata->>'outcome' AS outcome,actor_id FROM event_activity_log WHERE event_id='${event}' AND action='join_request_approved'`).length] };
  };
  const BEFORE = "2026-12-28T10:00:00.122Z", AFTER = "2026-12-28T10:00:00.123Z";
  it("an approval seats a guest once and records it, and says so when they have the seat", () => {
    const a = approved();
    assert.deepEqual([a.seat(), a.seat(), a.stored()], ["seated", "present", ["going", 1]]);
    exec(`DELETE FROM event_rsvps WHERE event_id='${a.event}'`); // they left, and that could not be recorded
    assert.deepEqual([a.seat(), a.stored()], ["ended", [null, 1]]);
    // A new approval must follow both the prior decision and its database receipt.
    const later = scalar(`SELECT (greatest(created_at, (metadata->>'approvedAt')::timestamptz)
      + interval '1 millisecond')::text FROM event_activity_log
      WHERE event_id='${a.event}' AND action='join_request_approved'`);
    assert.ok(later);
    assert.deepEqual([a.seat(later), a.stored()], ["seated", ["going", 2]], "a later approval");
    const maybe = approved();
    exec(maybe.answers("maybe", BEFORE));
    assert.deepEqual([maybe.seat(), maybe.stored()], ["seated", ["going", 1]]);
    const full = approved();
    exec(`UPDATE events SET max_attendees=1 WHERE id='${full.event}'; INSERT INTO event_rsvps(event_id,user_id,status) VALUES('${full.event}','${organizer}','going')`);
    refused(full.sql(), /Seat unavailable/);
    assert.deepEqual(full.stored(), [null, 0]);
  });
  it("whoever left, answered otherwise or was removed after the approval is not seated, and what was before it does not count", () => {
    for (const [action, own] of [["left", true], ["attendee_removed", false], ["user_blocked", false]] as const) {
      const a = approved(), b = approved(), other = approved();
      const enter = (t: typeof a, about: string, at: string) => t.log(action, own ? about : organizer, own ? {} : { targetUserId: about }, at);
      enter(a, a.guest, AFTER); enter(b, b.guest, BEFORE); enter(other, seedUser("migrationguest"), AFTER);
      assert.deepEqual([a.seat(), a.stored(), b.seat(), other.seat()], ["ended", [null, 0], "seated", "seated"], action);
    }
    const no = approved();
    exec(no.answers("cant_go", AFTER));
    assert.deepEqual([no.seat(), no.stored()], ["ended", ["cant_go", 0]]);
    const waiting = approved(), gone = approved(), full = approved();
    for (const t of [waiting, gone]) t.log("join_request_approved", organizer, { targetUserId: t.guest, outcome: "waitlisted", approvedAt: AFTER }, BEFORE);
    exec(`INSERT INTO event_waitlist(event_id,user_id,position) VALUES('${waiting.event}','${waiting.guest}',1)`);
    full.log("join_request_approved", organizer, { targetUserId: full.guest, outcome: "pending_capacity" }, AFTER);
    assert.deepEqual([waiting.seat(), gone.seat(), full.seat()], ["seated", "ended", "seated"]);
  });
  it("an answer that is not finished yet is waited for, and two approvals at once seat once", async () => {
    const a = approved(), b = approved(), c = approved();
    assert.deepEqual([await waiting(a.answers("cant_go", AFTER), a.sql()), a.stored()], ["ended", ["cant_go", 0]]);
    assert.deepEqual([await waiting(b.sql(), b.sql()), b.stored()], ["present", ["going", 1]]);
    c.seat();
    assert.deepEqual([await waiting(`DELETE FROM event_rsvps WHERE event_id='${c.event}'`, c.sql()), c.stored()], ["ended", [null, 1]]);
  });

  it("an approval puts a guest into the queue once and behind the others, and not when they have a seat or gave the place up", () => {
    const a = approved();
    exec(`INSERT INTO event_waitlist(event_id,user_id,position) VALUES('${a.event}','${organizer}',4)`);
    assert.deepEqual([a.queue(), a.queue(), a.waits(), a.entries()], ["queued", "waiting", [5], ["waitlisted"]]);
    assert.deepEqual([a.leave(true), a.queue(), a.seat(), a.waits(), a.entries()], ["waiting", "ended", "ended", [], ["waitlisted", "left_waitlist"]]);
    assert.deepEqual([a.queue("2100-01-01T00:00:00Z"), a.waits()], ["queued", [5]], "a later approval");
    const seated = approved(), no = approved(), alone = approved();
    seated.seat();
    exec(no.answers("cant_go", AFTER));
    exec(`INSERT INTO event_waitlist(event_id,user_id,position) VALUES('${alone.event}','${alone.guest}',1)`); // by themselves, and the approval is recorded all the same
    assert.deepEqual([seated.queue(), seated.waits(), no.queue(), no.waits(), alone.queue(), alone.entries()], ["present", [], "ended", [], "waiting", ["waitlisted"]]);
  });
  it("leaving takes the place and records it at once, and says what was given up", () => {
    const a = approved();
    assert.deepEqual([a.leave(), a.leave(true), a.entries()], ["nothing", "nothing", []]);
    exec(a.answers("maybe", BEFORE));
    assert.deepEqual([a.leave(true), a.leave(), a.leave(), a.entries(), a.stored()], ["nothing", "maybe", "nothing", ["left"], [null, 0]]);
    const b = approved();
    b.seat();
    exec(`CREATE FUNCTION public.no_entry() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''no entry''; END'; CREATE TRIGGER no_entry BEFORE INSERT ON event_activity_log FOR EACH ROW EXECUTE FUNCTION public.no_entry()`);
    try { refused(b.leaveSql(), /no entry/); } finally { exec("DROP TRIGGER no_entry ON event_activity_log; DROP FUNCTION public.no_entry()"); }
    assert.deepEqual(b.stored(), ["going", 1], "no entry, no leaving");
  });
  it("leaving and an approval at the same moment wait for each other, whichever comes first", async () => {
    const [a, b, c, d] = [approved(), approved(), approved(), approved()];
    for (const t of [a, b]) exec(t.answers("maybe", BEFORE));
    assert.deepEqual([await waiting(a.leaveSql(), a.sql()), a.stored()], ["ended", [null, 0]]);
    assert.deepEqual([await waiting(b.sql(), b.leaveSql()), b.stored(), b.seat()], ["going", [null, 1], "ended"]);
    exec(`INSERT INTO event_waitlist(event_id,user_id,position) VALUES('${c.event}','${c.guest}',1)`);
    assert.deepEqual([await waiting(c.leaveSql(true), c.queueSql()), c.waits()], ["ended", []]);
    assert.deepEqual([await waiting(d.queueSql(), d.queueSql()), d.waits(), d.entries()], ["waiting", [1], ["waitlisted"]]);
    assert.deepEqual([await waiting(d.queueSql(), d.leaveSql(true)), d.waits(), d.queue()], ["waiting", [], "ended"]);
  });

  it("an ended proposal takes no vote and no acceptance, can be put away, and one accepted earlier stays accepted", () => {
    const refusedAs = { ok: false, reason: "TRIP_PROPOSAL_NOT_PENDING", status: "expired", detail: "expired", contract_version: 2 };
    assert.deepEqual(kernel(say("VOTE_ON_PROPOSAL", made.open!, { vote: "yes" })), refusedAs);
    assert.deepEqual(kernel(say("ACCEPT_PROPOSAL", made.open!)), refusedAs);
    assert.equal(kernel(say("REJECT_PROPOSAL", made.open!)).ok, true);
    assert.equal(kernel(say("VOTE_ON_PROPOSAL", made.endless!, { vote: "yes" })).ok, true);
    assert.equal(kernel(say("ACCEPT_PROPOSAL", made.endless!)).ok, true);
    assert.equal(kernel(say("ACCEPT_PROPOSAL", proposal("now()+interval '1 hour'"))).ok, true);
    assert.equal(scalar(`SELECT status FROM trip_proposals WHERE id='${made.accepted}'`), "accepted");
  });
  it("an answer that waited for the proposal until its time was over came too late", async () => {
    const id = proposal("clock_timestamp()+interval '1 second'"), json = JSON.stringify(say("ACCEPT_PROPOSAL", id)).replace(/'/g, "''");
    const answer = await waiting(`SELECT 1 FROM trip_proposals WHERE id='${id}' FOR UPDATE`, `SELECT public.trip_kernel_execute('${json}'::jsonb)`, async (a) => {
      assert.equal((await a.query("SELECT expires_at>now() AS open FROM trip_proposals WHERE id=$1", [id])).rows[0].open, true, "it was sent in time");
      for (;;) if ((await a.query("SELECT expires_at<=clock_timestamp() AS over FROM trip_proposals WHERE id=$1", [id])).rows[0].over) break;
    });
    assert.deepEqual([answer.ok, answer.detail], [false, "expired"], JSON.stringify(answer));
  });

  it("the way back restores the earlier structure exactly, refuses a second time, and both can be applied again", () => {
    const now = structure();
    run(BACK4471); run(BACK4470);
    assert.equal(structure(), earlier);
    refused(BACK4471, /4471 is not installed/); refused(BACK4470, /4470 is not installed/);
    run(M4471); run(M4470);
    assert.equal(structure(), now);
  });
  it("a function text that they do not know is refused, forwards and back, and nothing is changed", () => {
    const [claimNow, kernelNow] = [text(CLAIM), text(KERNEL)];
    for (const [name, body, forward, back] of [[CLAIM, claimNow, M4470, BACK4470], [KERNEL, kernelNow, M4471, BACK4471]] as const) {
      exec(body.replace(/\nBEGIN\n/, "\nBEGIN\n  -- another change\n"));
      const other = structure();
      refused(forward, /PRECONDITION FAILED/); refused(back, /undo what changed it later first/);
      assert.equal(structure(), other);
      exec(body);
    }
    for (const name of [SEAT, QUEUE, LEAVE, ENDED]) {
      const own = text(name);
      exec(own.replace(/\n(BEGIN|  SELECT EXISTS)/, "\n-- another change\n$1"));
      const other = structure();
      refused(M4470, /PRECONDITION FAILED/); refused(BACK4470, /undo what changed it later first/);
      assert.equal(structure(), other, name);
      exec(own);
    }
    run(BACK4470);
    exec(`CREATE FUNCTION public.confirm_meetup_time(p_meetup_id uuid,p_option_id uuid,p_starts_at timestamptz,p_seen timestamptz) RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb'`);
    refused(M4470, /PRECONDITION FAILED/);
    assert.equal(scalar("SELECT to_regclass('public.meetup_time_options_one_confirmed') IS NULL"), "t");
  });
});
