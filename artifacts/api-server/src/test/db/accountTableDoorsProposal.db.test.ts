/**
 * PROPOSED: the doors of the tables that refuse a change which the owner can say yes to
 * (4421_account_table_doors.sql), here in a throwaway copy of the real schema.
 *
 * Every door is tried from both sides. The one change goes through while the ruling function makes
 * it, with the steps that are proposed today. Every other one is refused with the words and the code
 * of before: from the server, from the owner of the tables, and also while the private row that opens
 * the door is there. The last test runs a whole deletion by the service.
 */
import { after, before, describe, it as test } from "node:test";
import '../helpers/withoutRulings.js'; // the deletion as it is without what the owner decided for single tables
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { stepsDigest, TABLE_PROPOSALS, type RulingStep } from "../../lib/deletion/proposals/index.js";
import { renderTableRulings } from "../../scripts/renderTableRulings.js";
import { deleteForGood, openFates } from "../helpers/tableFates.js";
import { syntheticSettings } from "../helpers/tableFatesSnapshot.js";
import { HAVE_DB } from "./localDb.js";
import { refused, tableRulingsWorld, type Json } from "./tableRulingsWorld.js";

const it = (name: string, run: () => Promise<void> | void, timeout = 60_000) => test(name, { timeout }, run);
const file = (name: string) => readFileSync(new URL(`./${name}.sql`, import.meta.url), "utf8");
const DOORS = file("../../migrations/4421_account_table_doors"), DOORS_ROLLBACK = file("../../../../../db/rollback/2026-12-24-4421-account-table-doors-rollback"), RULINGS_ROLLBACK = file("../../../../../db/rollback/2026-12-24-4420-account-table-rulings-rollback");
const EVENTS = file("../../migrations/4418_event_manager_erasure"), EVENTS_ROLLBACK = file("../../../../../db/rollback/2026-12-24-4418-event-manager-erasure-rollback");
/** For a transaction of somebody else, which ends without leaving anything. */
const bare = (sql: string) => sql.replace(/^(BEGIN|COMMIT);$/gm, "");

/** The six that wait for their door, and the three where an empty name has to open nothing. As proposed today. */
const WAITING = ["canonical_events", "message_threads", "moderation_actions", "trend_integrity_reviews", "trip_events", "trip_reservation_events"];
const LIST = TABLE_PROPOSALS.filter(({ table }) => [...WAITING, "trips", "trip_subgroups", "trip_meeting_checkpoints"].includes(table));

describe("PROPOSED: doors for single changes, installed in a copy", { skip: !HAVE_DB }, () => {
  const { name, urlFor, operator, owner, witness, open, close, person, send, leaving, apply, digestOf, unchanged, naming, rowsOf, add, ready, trip, kernel, maker, catalog } = tableRulingsWorld(LIST);
  let pristine: string[], rulings: string[], doors: string[];
  before(async () => { pristine = await open(); await owner.query(renderTableRulings(LIST)); rulings = await catalog(); await owner.query(DOORS); doors = await catalog(); }); after(close);

  /** Runs in a transaction of the owner that leaves nothing behind. */
  async function passing<Value>(run: (query: (sql: string, values?: unknown[]) => Promise<Json[]>) => Promise<Value>): Promise<Value> {
    const client = await owner.connect();
    try { await client.query("BEGIN"); return await run(async (sql, values) => { const answer: any = await client.query(sql, values); return (Array.isArray(answer) ? answer.at(-1) : answer).rows; }); }
    finally { await client.query("ROLLBACK"); client.release(); }
  }
  /** What the ruling function writes around its one statement, by hand and for another one. */
  const opened = (user: string, table: string, sql: string, values: unknown[] = [], number: string | null = null) => passing(async (query) => {
    await query("INSERT INTO public.account_table_ruling_now(user_id,table_name,number) VALUES($1,$2,$3)", [user, table, number]); return (await query(`WITH done AS (${sql} RETURNING 1) SELECT count(*)::int AS n FROM done`, values))[0]!.n as number;
  });
  /** The server, the owner of the tables, and the owner with a setting that anybody could make: each of them is refused. The
   * server may not even write to some of these tables. */
  async function closed(sql: string, values: unknown[], why: RegExp, code: string): Promise<void> {
    await refused(() => send(sql, values), new RegExp(`^permission denied for table (?!account_table_ruling)|${why.source}`)); await refused(() => passing((query) => query(sql, values)), why, code);
    await refused(() => passing(async (query) => { await query("SET LOCAL portava.erasure_in_progress='on'"); await query("SET LOCAL portava.table_ruling='on'"); return query(sql, values); }), why, code);
  }
  /** The columns of a row as they were, with these changes. */
  const but = (row: Json, changes: Json): Json => ({ ...row, ...changes });

  // ── Installing and taking back ──────────────────────────────────────────────
  it("applies twice, is taken back to exactly what was there, and only then the rulings can be", async () => {
    assert.equal(LIST.length, 9, "every table of this test is still in the list");
    await owner.query(DOORS); assert.deepEqual(await catalog(), doors, "the second time changes nothing");
    const client = await owner.connect(); try { await refused(() => client.query(RULINGS_ROLLBACK), /^ROLLBACK REFUSED \(account_table_rulings\): take back account_table_doors\.sql first$/); await client.query("ROLLBACK"); } finally { client.release(); }
    for (const again of [1, 2]) { await owner.query(DOORS_ROLLBACK); assert.deepEqual(await catalog(), rulings, `taken back, ${again}`); }
    await owner.query(RULINGS_ROLLBACK); assert.deepEqual(await catalog(), pristine);
    await owner.query(renderTableRulings(LIST)); await owner.query(DOORS); assert.deepEqual(await catalog(), doors);
    const changed = doors.filter((line) => !rulings.includes(line)).map((line) => /^(\w+ [\w.()]+)/.exec(line)![1]!);
    assert.deepEqual(changed.filter((line) => /^function/.test(line)).sort(), ["account_table_doors_ready()", "account_table_ruling_doors()", "account_table_ruling_person_left()", "canonical_events_append_only()", "circle_chat_lost_owner()", "discovery_admin_audit_append_only()",
      "trip_events_refuse_update()", "trip_kernel_execute(jsonb)", "trip_lost_organizer()", "trip_reservation_events_append_only()", "trip_reservation_events_no_direct_delete()"].map((line) => `function ${line}`).sort());
    assert.deepEqual(changed.filter((line) => /^column/.test(line)).sort(), ["column message_threads.person_left", "column moderation_actions.person_left"]); assert.equal(doors.length - rulings.length, 5 + 4 + 2, "five functions, four triggers and two columns are new, everything else is only changed");
  });

  it("stops at a text that is not the one it was written for", async () => {
    for (const [change, why] of [["CREATE OR REPLACE FUNCTION public.trip_events_refuse_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$", /trip_events_refuse_update is not the text/],
      ["ALTER TABLE public.message_threads DROP CONSTRAINT chk_thread_context, ADD CONSTRAINT chk_thread_context CHECK (thread_type IS NOT NULL)", /chk_thread_context is CHECK \(\(thread_type IS NOT NULL\)\)$/],
      ["ALTER TABLE public.moderation_actions DROP CONSTRAINT moderation_actions_terminal_target", /moderation_actions_terminal_target is missing$/],
      ["DO $$ BEGIN EXECUTE replace(replace(pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure),'v_uid IS DISTINCT FROM v_actor','v_uid != v_actor'),'v_uid <> v_actor','v_uid != v_actor'); END $$", /trip_kernel_execute is not the text this was written for: IF v_uid/]] as const)
      await refused(() => passing(async (query) => { await query(bare(DOORS_ROLLBACK)); await query(change); await query(bare(DOORS)); }), why);
    await refused(() => passing(async (query) => { await query(bare(DOORS_ROLLBACK)); await query(bare(RULINGS_ROLLBACK)); await query(bare(DOORS)); }), /^PRECONDITION FAILED \(account_table_doors\): account_table_rulings\.sql is not applied$/);
    assert.deepEqual(await catalog(), doors);
  });

  it("the question before the claim says yes with the doors, no without them, and no to any other change", async () => {
    const all = LIST.map((each) => [each.table, stepsDigest(each)] as const);
    for (const [table, digest] of all) assert.equal(await ready({ [table]: digest }), true, table);
    await passing(async (query) => { await query(bare(DOORS_ROLLBACK)); for (const [table, digest] of all) assert.equal((await query("SELECT public.account_table_rulings_ready($1::jsonb) AS ok", [JSON.stringify({ [table]: digest })]))[0]!.ok, !WAITING.includes(table), table); });
    const possible = async (table: string, step: RulingStep) => (await owner.query("SELECT public.account_table_ruling_sql($1,$2) IS NOT NULL AS ok", [table, JSON.stringify(step)])).rows[0].ok;
    for (const [table, step] of [["canonical_events", { act: "clear", column: "actor_id" }], ["canonical_events", { act: "clear", column: "actor_id", empty: ["payload"] }], ["canonical_events", { act: "replace", column: "subject_id" }], ["canonical_events", { act: "delete", column: "verb" }],
      ["trend_integrity_reviews", { act: "delete", column: "reviewed_by" }], ["trend_integrity_reviews", { act: "replace", column: "reviewed_by" }], ["trend_integrity_reviews", { act: "clear", column: "reviewed_by", empty: ["evidence"] }],
      ["trip_reservation_events", { act: "replace", column: "actor_user_id" }], ["trip_reservation_events", { act: "replace", column: "payload_json", inside: true }], ["trip_events", { act: "replace", column: "actor_user_id" }], ["trip_events", { act: "clear", column: "payload_json", inside: true }]] as Array<[string, RulingStep]>)
      assert.equal(await possible(table, step), false, `${table}: ${JSON.stringify(step)}`);
    // The list alone opens nothing. A guard that a later migration brought back without its line is closed.
    await passing(async (query) => { await query("DO $$ BEGIN EXECUTE replace(pg_get_functiondef('public.trip_events_refuse_update()'::regprocedure),'public.account_table_ruling_now','public.somewhere_else'); END $$"); assert.equal((await query("SELECT public.account_table_rulings_ready($1::jsonb) AS ok", [JSON.stringify({ trip_events: digestOf("trip_events") })]))[0]!.ok, false); });
  });

  // ── Four guards that refuse every change ────────────────────────────────────
  it("canonical_events: a row that names the person goes, or is emptied where somebody else's report leads to it", async () => {
    const c = await leaving(), [ana, other] = [await person("ana"), await leaving("other")], { make } = await maker(), why = /^canonical_events is an append-only ingestion spine: (DELETE|UPDATE|TRUNCATE) is not permitted$/;
    const event = (actor_id: string | null, subject_id: string, payload: Json) => add("canonical_events", { verb: "save", actor_id, subject_kind: "profile", subject_id, payload, occurred_at: "2026-12-24T10:00:00Z", source_count: 3 });
    const events = [await event(c.user, "x", { a: 1 }), await event(c.user, "x", { by: c.user }), await event(ana, c.user.toUpperCase(), {}), await event(ana, "x", { seen: [{ by: c.user }] }), await event(ana, "x", { a: 1 }), await event(other.user, "x", { a: 1 })];
    await make("public.intel_attributions", { outcome_event_id: events[1], actor_id: ana }); const was = await rowsOf("canonical_events", events);
    assert.deepEqual(await apply(c, "canonical_events"), { touched: 4, done: true });
    assert.deepEqual(await rowsOf("canonical_events", events), [but(was[1]!, { actor_id: null, subject_kind: null, subject_id: null, payload: {} }), was[4], was[5]], "a report of somebody else still leads to the emptied one"); assert.equal((await naming(c.user)).canonical_events, undefined);

    const mine = events[5]!, all = "actor_id=NULL,subject_kind=NULL,subject_id=NULL";
    for (const sql of ["DELETE FROM public.canonical_events WHERE id=$1", "UPDATE public.canonical_events SET source_count=4 WHERE id=$1", `UPDATE public.canonical_events SET ${all},payload='{}' WHERE id=$1`]) await closed(sql, [mine], why, "P0001");
    await refused(() => passing((query) => query("TRUNCATE public.canonical_events CASCADE")), why, "P0001");
    // The door is open for this person and this table. It is not for anything else, not for another row, and not for a part.
    const now = (sql: string, id = mine, table = "canonical_events") => opened(other.user, table, sql, [id]);
    assert.deepEqual([await now("DELETE FROM public.canonical_events WHERE id=$1"), await now(`UPDATE public.canonical_events SET ${all},payload='{}' WHERE id=$1`)], [1, 1]);
    for (const [sql, id] of [["DELETE FROM public.canonical_events WHERE id=$1", events[4]!], [`UPDATE public.canonical_events SET ${all},payload='{}' WHERE id=$1`, events[4]!], ["UPDATE public.canonical_events SET source_count=4 WHERE id=$1", mine], ["UPDATE public.canonical_events SET actor_id=NULL WHERE id=$1", mine],
      [`UPDATE public.canonical_events SET ${all} WHERE id=$1`, mine], [`UPDATE public.canonical_events SET ${all},payload='{"a":2}' WHERE id=$1`, mine], [`UPDATE public.canonical_events SET ${all},payload='{}',source_count=4 WHERE id=$1`, mine]] as const) await refused(() => now(sql, id), why, "P0001");
    await refused(() => now("DELETE FROM public.canonical_events WHERE id=$1", mine, "trips"), why, "P0001");
    await refused(() => passing(async (query) => { await query("INSERT INTO public.account_table_ruling_now(user_id,table_name) VALUES($1,'canonical_events')", [other.user]); await query("TRUNCATE public.canonical_events CASCADE"); }), why, "P0001");
    assert.deepEqual((await rowsOf("canonical_events", events)).slice(1), [was[4], was[5]]);
  });

  it("three logs lose the name and nothing else, and the payload of a trip event has the number in its place", async () => {
    const c = await leaving(), other = await leaving("other"), ana = await person("ana"), { make } = await maker(), said = (who: string) => ({ by: who, list: [ana, who], note: `/p/${who.toUpperCase()}?x=1`, n: 1.50 });
    for (const [table, column, why, code, extra] of [["trend_integrity_reviews", "reviewed_by", /^discovery_admin_audit_events is append-only \((UPDATE|DELETE)\)$/, "23514", "reason='x'"],
      ["trip_reservation_events", "actor_user_id", /^trip_reservation_events is append-only \(Trips spec §15\.4\): UPDATE refused$/, "42501", "version=9"],
      ["trip_events", "actor_user_id", /^trip_events is append-only: UPDATE refused \(event_id=[0-9a-f-]{36}\)$/, "23001", "schema_version=9"]] as const) {
      const key = table === "trip_events" ? "event_id" : "id", row = async (who: string): Promise<string> => String((await make(`public.${table}`, { [column]: who, ...(table === "trip_events" && { payload_json: said(who) }) })).row[key]);
      const ids = [await row(c.user), await row(ana), await row(other.user)], was = await rowsOf(table, ids, key), payloads = table === "trip_events";
      assert.deepEqual(await apply(c, table), { touched: payloads ? 2 : 1, done: true }); const [first, ...rest] = await rowsOf(table, ids, key), number = first!.payload_json?.by;
      if (payloads) { assert.match(number, /^[0-9a-f]{8}-[0-9a-f]{4}-4/); assert.notEqual(number, c.user); }
      assert.deepEqual([first, ...rest], [but(was[0]!, { [column]: null, ...(payloads && { payload_json: { by: number, list: [ana, number], note: `/p/${number}?x=1`, n: 1.5 } }) }), was[1], was[2]], table);

      const change = (set: string, id = ids[2]!): [string, unknown[]] => [`UPDATE public.${table} SET ${set} WHERE ${key}::text=$1`, [id]];
      for (const set of [`${column}=NULL`, `${column}='${ana}'`, extra]) await closed(...change(set), why, code);
      assert.equal(await opened(other.user, table, ...change(`${column}=NULL`)), 1);
      for (const [set, id] of [[`${column}='${ana}'`], [extra], [`${column}=NULL,${extra}`], [`${column}=NULL`, ids[1]!]] as Array<[string, string?]>) await refused(() => opened(other.user, table, ...change(set, id)), why, code);
      await refused(() => opened(other.user, "trips", ...change(`${column}=NULL`)), why, code);
      if (table === "trend_integrity_reviews") { await closed(`DELETE FROM public.${table} WHERE id=$1`, [ids[2]], why, code); await refused(() => opened(other.user, table, `DELETE FROM public.${table} WHERE id=$1`, [ids[2]]), why, code); }
      if (payloads) {
        const stand_in = randomUUID(), put = (by: string) => `payload_json=regexp_replace(payload_json::text,'${other.user}','${by}','gi')::jsonb`;
        assert.equal(await opened(other.user, table, ...change(put(stand_in)), stand_in), 1);
        for (const [set, number] of [[put(randomUUID()), stand_in], [put(stand_in), null], [`${put(stand_in)},${extra}`, stand_in], ["payload_json='{}'", stand_in], [`${put(stand_in)},${column}=NULL`, stand_in]] as const) await refused(() => opened(other.user, table, ...change(set), number), why, code);
        // What 3976 lets through, it still does, also for the server.
        await send(...change("payload_json=public.trip_event_minimised(type,payload_json,true)")); await unchanged(() => closed(...change("payload_json='{\"x\":1}'"), why, code));
      }
    }
  });

  // ── The history of a reservation ────────────────────────────────────────────
  it("the history of a reservation goes with its trip, whichever key was made first, and never by itself", async () => {
    const ana = await person("ana"), id = await trip(ana), stay = await add("trip_reservations", { trip_id: id, user_id: ana, type: "stay", title: "Hotel" }), direct = "DELETE FROM public.trip_reservation_events WHERE trip_id=$1", why = /DELETE refused while the reservation exists$/;
    const history = async (query: (sql: string, values?: unknown[]) => Promise<Json[]>) => (await query("SELECT count(*)::int AS n FROM public.trip_reservation_events WHERE trip_id=$1", [id]))[0]!.n; assert.ok(await passing(history) > 0);
    // In a database that was loaded from a dump the keys were made in another order: first the one of the history.
    const later = ["trip_reservation_events", "trip_reservations"].map((table) => `ALTER TABLE public.${table} DROP CONSTRAINT ${table}_trip_id_fkey, ADD CONSTRAINT ${table}_trip_id_fkey FOREIGN KEY(trip_id) REFERENCES public.trips(id) ON DELETE CASCADE`).join("; ");
    for (const order of ["SELECT 1", later]) assert.equal(await passing(async (query) => { await query(order); await query("DELETE FROM public.trips WHERE id=$1", [id]); return history(query); }), 0);
    await refused(() => passing(async (query) => { await query(bare(DOORS_ROLLBACK)); await query(later); await query("DELETE FROM public.trips WHERE id=$1", [id]); }), why, "42501");
    await closed(direct, [id], why, "42501"); await refused(() => passing(async (query) => { await query(later); await query(direct, [id]); }), why, "42501"); await refused(() => opened(ana, "trip_reservation_events", direct, [id]), why, "42501");
    assert.equal((await rowsOf("trip_reservations", [stay])).length, 1);
  });

  // ── Two row rules that need the person ──────────────────────────────────────
  it("moderation_actions: a measure stays without the person it was about, and no other row can be without one", async () => {
    const c = await leaving(), ana = await person("ana"), rule = /violates check constraint "moderation_actions_terminal_target"/, measure = (target_user_id: string, metadata: Json) => add("moderation_actions", { target_user_id, action_type: "warn", reason: "What happened", performed_by: operator, metadata });
    const measures = [await measure(c.user, { said: "x" }), await measure(ana, { with: c.user }), await measure(ana, { said: "x" })], was = await rowsOf("moderation_actions", measures);
    assert.deepEqual(await apply(c, "moderation_actions"), { touched: 2, done: true }); const left = await rowsOf("moderation_actions", measures), number = left[1]!.metadata.with; assert.notEqual(number, c.user);
    assert.deepEqual(left, [but(was[0]!, { target_user_id: null, metadata: null, person_left: true }), but(was[1]!, { metadata: { with: number } }), was[2]]);
    for (const row of ["(action_type) VALUES('warn')", "(action_type,person_left) VALUES('warn',true)"]) await closed(`INSERT INTO public.moderation_actions${row}`, [], rule, "23514");
    for (const set of ["target_user_id=NULL", "target_user_id=NULL,person_left=true"]) await closed(`UPDATE public.moderation_actions SET ${set} WHERE id=$1`, [measures[2]], rule, "23514");
    await refused(() => opened(ana, "message_threads", "UPDATE public.moderation_actions SET target_user_id=NULL WHERE id=$1", [measures[2]]), rule, "23514"); await refused(() => opened(c.user, "moderation_actions", "UPDATE public.moderation_actions SET target_user_id=NULL WHERE id=$1", [measures[2]]), rule, "23514");
    // Nobody can write the mark. It goes when a name comes back.
    const mark = async (sql: string, id: string) => passing(async (query) => (await query(`${sql} RETURNING person_left`, [id]))[0]!.person_left);
    assert.deepEqual([await mark("UPDATE public.moderation_actions SET person_left=true WHERE id=$1", measures[2]!), await mark("UPDATE public.moderation_actions SET person_left=false WHERE id=$1", measures[0]!), await mark(`UPDATE public.moderation_actions SET target_user_id='${ana}' WHERE id=$1`, measures[0]!)], [false, true, false]);
    assert.equal(await send("SELECT public.account_deletion_terminal_ready()"), true, "4043 still finds its rule"); await add("moderation_actions", { action_type: "account_permanent_deletion_reconciled" });
    // The key would take the measure along. There is nothing left to take.
    await owner.query("DELETE FROM auth.users WHERE id=ANY($1)", [[c.user, ana]]); assert.deepEqual((await rowsOf("moderation_actions", measures)).map(({ id }) => id), [measures[0]]);
    const client = await owner.connect(); try { await unchanged(async () => { await refused(() => client.query(DOORS_ROLLBACK), /^ROLLBACK REFUSED \(account_table_doors\): there are rows without their person in moderation_actions\.target_user_id$/); await client.query("ROLLBACK"); }); } finally { client.release(); }
  });

  it("message_threads: a circle's chat stays without its owner, and whom only the owner's block kept out stays out", async () => {
    const c = await leaving(), [ana, ben, cam, dan, eve] = [await person("ana"), await person("ben"), await person("cam"), await person("dan"), await person("eve")], rule = /violates check constraint "chk_thread_context"/;
    const circle = async (circle_owner_id: string) => { const id = await add("message_threads", { thread_type: "circle", circle_owner_id, created_by: circle_owner_id, title: "Their name" }); for (const user_id of [circle_owner_id, ana, ben, cam, dan]) if (user_id !== circle_owner_id || user_id === c.user) await add("message_thread_members", { thread_id: id, user_id }, "thread_id"); return id; };
    const threads = [await circle(c.user), await circle(eve)], left = "2026-12-01T00:00:00Z"; await owner.query("UPDATE public.message_thread_members SET left_at=$2 WHERE thread_id=$1 AND user_id=$3", [threads[0], left, dan]);
    // Two blocks that never closed the seat, one in each direction, and one that has nothing to do with the owner.
    for (const [blocker_id, blocked_id] of [[c.user, ben], [cam, c.user], [ana, ben], [c.user, dan]]) await add("blocks", { blocker_id, blocked_id });
    const seats = async (thread: string) => Object.fromEntries((await witness.query("SELECT user_id,CASE WHEN left_at=$2 THEN 'before' WHEN left_at IS NOT NULL THEN 'now' END AS gone FROM public.message_thread_members WHERE thread_id=$1", [thread, left])).rows.map((row: Json) => [row.user_id, row.gone]));
    const was = await rowsOf("message_threads", threads); assert.equal((await apply(c, "message_threads")).done, true);
    assert.deepEqual((await rowsOf("message_threads", threads)).map((row) => ({ ...row, updated_at: 0 })), [but(was[0]!, { circle_owner_id: null, created_by: null, title: null, person_left: true, updated_at: 0 }), but(was[1]!, { updated_at: 0 })]);
    assert.deepEqual([await seats(threads[0]!), await seats(threads[1]!)], [{ [c.user]: null, [ana]: null, [ben]: "now", [cam]: "now", [dan]: "before" }, { [ana]: null, [ben]: null, [cam]: null, [dan]: null }]);

    for (const row of ["(thread_type) VALUES('circle')", "(thread_type,person_left) VALUES('circle',true)"]) await closed(`INSERT INTO public.message_threads${row}`, [], rule, "23514");
    for (const set of ["circle_owner_id=NULL", "circle_owner_id=NULL,person_left=true"]) await closed(`UPDATE public.message_threads SET ${set} WHERE id=$1`, [threads[1]], rule, "23514");
    await refused(() => opened(c.user, "message_threads", "UPDATE public.message_threads SET circle_owner_id=NULL WHERE id=$1", [threads[1]]), rule, "23514");
    await refused(() => owner.query("DELETE FROM auth.users WHERE id=$1", [eve]), rule, "23514"); // without a yes, as before
    await owner.query("DELETE FROM auth.users WHERE id=$1", [c.user]); assert.deepEqual([(await rowsOf("message_threads", threads)).length, await naming(c.user)], [2, {}]);
    const client = await owner.connect(); try { await refused(() => client.query(DOORS_ROLLBACK), /there are rows without their person in moderation_actions\.target_user_id, message_threads\.circle_owner_id$/); await client.query("ROLLBACK"); } finally { client.release(); }
  });

  // ── Without their organizer ─────────────────────────────────────────────────
  it("a public trip that loses its organizer becomes private in the same moment, and only then", async () => {
    const [c, quiet, ana] = [await leaving(), await person("quiet"), await person("ana")], shared = async (owner_id: string, visibility: string) => { const id = await add("trips", { title: "SYNTHETIC", destination_city: "Porto", owner_id, visibility, home_timezone: "Europe/Lisbon" }); await add("trip_members", { trip_id: id, user_id: ana, role: "member" }, "trip_id"); return id; };
    const trips = [await shared(c.user, "public"), await shared(c.user, "invite"), await shared(quiet, "public"), await shared(operator, "public")], seen = async () => (await rowsOf("trips", trips)).map(({ owner_id, visibility, home_timezone }) => [owner_id, visibility, home_timezone]);
    assert.deepEqual(await apply(c, "trips"), { touched: 2, done: true }); await owner.query("DELETE FROM auth.users WHERE id=$1", [quiet]);
    assert.deepEqual(await seen(), [[null, "private", null], [null, "invite", null], [null, "public", "Europe/Lisbon"], [operator, "public", "Europe/Lisbon"]], "the third one lost its organizer through the key, without a yes, as before");
    await send("UPDATE public.trips SET owner_id=NULL WHERE id=$1", [trips[3]]); assert.deepEqual((await seen())[3], [null, "public", "Europe/Lisbon"]);
  });

  it("a group and a meeting point without their founder can be ended by the organizer and a co-host, and by nobody else", async () => {
    const c = await leaving(), [host, ana, helper] = [await person("host"), await person("ana"), await person("helper")], id = randomUUID(), parts: string[][] = [[], []];
    await kernel(id, host, "CREATE_TRIP", { title: "SYNTHETIC", destination_city: "Porto", visibility: "private" }); for (const [user_id, role] of [[c.user, "member"], [ana, "member"], [helper, "co_host"]]) await add("trip_members", { trip_id: id, user_id, role }, "trip_id");
    const run = async (actor: string, type: string, payload: Json, query?: (sql: string, values?: unknown[]) => Promise<Json[]>) => { const one = JSON.stringify({ command_id: randomUUID(), idempotency_key: randomUUID(), correlation_id: randomUUID(), actor_role: "user", client_observed_at: new Date().toISOString(), trip_id: id, actor_user_id: actor, type, payload });
      return query ? (await query("SELECT public.trip_kernel_execute($1::jsonb) AS a", [one]))[0]!.a : send("SELECT public.trip_kernel_execute($1::jsonb)", [one]); };
    for (let n = 0; n < 2; n++) { const group = await run(c.user, "CREATE_SUBGROUP", { name: `Group ${n}`, member_ids: [ana] }), point = await run(c.user, "CREATE_MEETING_CHECKPOINT", { label: `Point ${n}`, lat: 41.1, lng: -8.6 }); assert.ok(group.ok && point.ok, JSON.stringify([group, point])); parts[0]!.push(group.result.id); parts[1]!.push(point.result.id); }
    const ends: Array<(at: number) => [type: string, payload: Json]> = [(at) => ["DISSOLVE_SUBGROUP", { subgroup_id: parts[0]![at] }], (at) => ["CLOSE_MEETING_CHECKPOINT", { checkpoint_id: parts[1]![at] }]];
    for (const end of ends) assert.equal((await run(ana, ...end(0))).reason, "TRIP_AUTH_NOT_HOST", "with its founder a plain member could not");
    for (const table of ["trip_subgroups", "trip_meeting_checkpoints"]) assert.equal((await apply(c, table)).done, true, table); assert.deepEqual((await rowsOf("trip_subgroups", parts[0]!)).concat(await rowsOf("trip_meeting_checkpoints", parts[1]!)).map(({ created_by }) => created_by), [null, null, null, null]);
    for (const end of ends) {
      assert.equal((await run(ana, ...end(0))).reason, "TRIP_AUTH_NOT_HOST"); assert.equal((await run(helper, ...end(0))).ok, true); assert.equal((await run(host, ...end(1))).ok, true);
      assert.equal(await passing(async (query) => { await query("UPDATE public.trip_subgroups SET state='active',dissolved_at=NULL,dissolved_reason=NULL; UPDATE public.trip_meeting_checkpoints SET status='open',closed_at=NULL"); await query("DO $$ BEGIN EXECUTE replace(pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure),' IS DISTINCT FROM v_actor AND NOT (v_is_owner',' <> v_actor AND NOT (v_is_owner'); END $$"); return (await run(ana, ...end(0), query)).ok; }), true, "with the text of before anybody on the trip could");
    }
  });

  // ── The question of the server, and a whole deletion ────────────────────────
  const DECIDED = "an answered request, a confirmed guest and a no-show";
  it("the server gets a yes only while every door is there, with the one that is opened somewhere else", async () => {
    for (const role of ["anon", "authenticated"]) await refused(() => send("SELECT public.account_table_doors_ready()", [], role), /permission denied for function account_table_doors_ready/, "42501");
    for (const inner of ["account_table_ruling_doors()", "account_table_ruling_person_left()"]) await refused(() => send(`SELECT public.${inner}`), /permission denied for function/, "42501");
    const asked = () => send<boolean>("SELECT public.account_table_doors_ready()"); assert.equal(await asked(), false, "whoever decided about a guest could not be deleted yet"); await owner.query(EVENTS); assert.equal(await asked(), true);
    const old = (name: string) => `${new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\(\\)[\\s\\S]*?\\$fn\\$[\\s\\S]*?\\$fn\\$;`).exec(DOORS_ROLLBACK)![0]}`;
    for (const change of [...["canonical_events_append_only", "discovery_admin_audit_append_only", "trip_reservation_events_append_only", "trip_reservation_events_no_direct_delete", "trip_events_refuse_update"].map(old), bare(EVENTS_ROLLBACK),
      ...["v_uid", "v_cp.created_by"].map((by) => `DO $$ BEGIN EXECUTE replace(pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure),'${by} IS DISTINCT FROM v_actor AND NOT (','${by} <> v_actor AND NOT ('); END $$`),
      "ALTER TABLE public.moderation_actions DISABLE TRIGGER account_table_ruling_person_left", "DROP TRIGGER account_table_ruling_person_left ON public.message_threads", "ALTER TABLE public.message_threads DISABLE TRIGGER circle_chat_lost_owner", "DROP TRIGGER trip_lost_organizer ON public.trips",
      "ALTER TABLE public.message_threads DROP CONSTRAINT chk_thread_context", "ALTER TABLE public.moderation_actions DROP CONSTRAINT moderation_actions_terminal_target, ADD CONSTRAINT moderation_actions_terminal_target CHECK (target_user_id IS NOT NULL OR person_left) NOT VALID"])
      assert.equal(await passing(async (query) => { await query(change); return (await query("SELECT public.account_table_doors_ready() AS ok"))[0]!.ok; }), false, change.slice(0, 160));
    await owner.query(EVENTS_ROLLBACK); assert.equal(await asked(), false);
  });

  it(`a whole deletion by the service of somebody with ${DECIDED}: without that door it stops when everything else is gone`, async () => {
    const settings = { ...process.env }; syntheticSettings(); const world = await openFates(urlFor(name));
    try {
      const decided = async (label: string, hosts: boolean) => {
        const who = await person(label), host = hosts ? who : await person("host"), guests = [await person("one"), await person("two")], event = await add("events", { host_id: host, title: "SYNTHETIC", state: "open", max_attendees: 9 }); if (!hosts) await add("event_roles", { event_id: event, user_id: who, role: "moderator" }, "event_id");
        for (const guest of guests) { await add("event_join_requests", { event_id: event, user_id: guest, status: "pending" }); await send("SELECT public.event_manage_rsvp($1,$2,$3,'status','going')", [event, who, guest]); } await owner.query("UPDATE public.events SET state='started' WHERE id=$1", [event]);
        await send("UPDATE public.event_join_requests SET status='approved',reviewed_by=$2,reviewed_at=now() WHERE event_id=$1 AND user_id=$3", [event, who, guests[0]]); await send("INSERT INTO public.event_attendee_states(event_id,user_id,confirmed_by,confirmed_at) VALUES($1,$2,$3,clock_timestamp())", [event, guests[0], who]);
        await send("INSERT INTO public.event_attendee_states(event_id,user_id,no_show_by,no_show_at) VALUES($1,$2,$3,clock_timestamp())", [event, guests[1], who]); const post = await add("posts", { author_id: who, content: "SYNTHETIC", visibility: "private", status: "active" });
        return { who, event, post };
      };
      const state = async ({ who, event, post }: { who: string; event: string; post: string }) => ({ identity: (await witness.query("SELECT 1 FROM auth.users WHERE id=$1", [who])).rowCount, post: (await rowsOf("posts", [post])).length,
        requests: (await rowsOf("event_join_requests", [event], "event_id")).map(({ status, reviewed_by, reviewed_at }) => [status, reviewed_by, !!reviewed_at]).sort(), guests: (await rowsOf("event_attendee_states", [event], "event_id")).map(({ confirmed_by, confirmed_at, no_show_by, no_show_at }) => [confirmed_by, !!confirmed_at, no_show_by, !!no_show_at]).sort() });
      const decisions = (who: string | null) => ({ requests: [["approved", who, true], ["pending", null, false]], guests: [[null, false, who, true], [who, true, null, false]].sort() });
      const moderator = await decided("moderator", false); assert.deepEqual(await state(moderator), { identity: 1, post: 1, ...decisions(moderator.who) });
      const stopped = await deleteForGood(world, moderator.who); assert.match(String(stopped), /^auth_delete_user: Attendance authority changed/); assert.deepEqual(await state(moderator), { identity: 1, post: 0, ...decisions(moderator.who) }, "the content is gone, and the identity cannot go");
      await owner.query(EVENTS);
      const [second, host] = [await decided("moderator", false), await decided("host", true)]; assert.equal(await deleteForGood(world, second.who), null); assert.deepEqual(await state(second), { identity: 0, post: 0, ...decisions(null) }, "the decisions stay, without the name");
      assert.equal(await deleteForGood(world, host.who), null); assert.equal((await state(host)).identity, 0); assert.deepEqual([await naming(second.who), await naming(host.who)], [{}, {}]);
    } finally { await world.close(); for (const key of Object.keys(process.env)) if (!(key in settings)) delete process.env[key]; Object.assign(process.env, settings); }
  }, 120_000);
});
