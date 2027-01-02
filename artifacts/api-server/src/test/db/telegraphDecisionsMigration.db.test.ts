/**
 * 4476 as a database update, on a copy of the database this suite is given: it can be applied twice, taken back and
 * applied again, earlier rows stay as they are, a group without a host gets one, only the server may run its functions,
 * and neither the update nor its rollback replaces a text it does not know. What the functions do for people is in
 * telegraphDecisions.db.test.ts.
 */
import { reverseDecisionFollowup } from "./reverseDecisionFollowup.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const UP = file("../../migrations/4476_telegraph_repeats_and_group_host.sql");
const DOWN = file("../../../../../db/rollback/2026-12-28-4476-telegraph-repeats-and-group-host-rollback.sql");
const installed = () => scalar("SELECT to_regprocedure('public.telegraph_keep_group_host(uuid)') IS NOT NULL") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };
const refused = (sql: string, why: RegExp) => { const r = psql(sql); assert.notEqual(r.status, 0, "it was applied"); assert.match(r.stderr, why); };
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const copy = `telegraph_decisions_update_${process.pid}`;
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

/** Every function, column, index, constraint and trigger that belongs to chats. */
const shape = () => JSON.stringify([
  rows("SELECT p.oid::regprocedure::text AS name,md5(p.prosrc) AS body,p.proacl::text AS acl,p.prosecdef,p.proconfig::text AS config FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname LIKE 'telegraph%' ORDER BY 1"),
  rows("SELECT table_name,column_name,data_type,is_nullable,column_default FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('messages','message_threads','message_thread_members') ORDER BY 1,2"),
  rows("SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND tablename IN ('messages','message_threads','message_thread_members') ORDER BY 1"),
  rows("SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN ('public.messages'::regclass,'public.message_threads'::regclass,'public.message_thread_members'::regclass) ORDER BY 1"),
]);
const hosts = (t: string) => rows<{ user_id: string }>(`SELECT user_id FROM message_thread_members WHERE thread_id='${t}' AND role='admin' AND left_at IS NULL`).map((r) => r.user_id);
const chat = (type: string, people: Array<[string, string, boolean]>) => {
  const t = randomUUID();
  exec(`INSERT INTO message_threads(id,thread_type,created_by) VALUES('${t}','${type}','${people[0]![0]}');
    INSERT INTO message_thread_members(thread_id,user_id,role,joined_at,left_at) VALUES ${people.map(([who, role, gone], i) => `('${t}','${who}','${role}',now()-interval '${20 - i} days',${gone ? "now()" : "NULL"})`).join(",")}`);
  return t;
};

describe("4476 as an update", { skip: !HAVE_DB && "requires a disposable schema from scripts/local-db", concurrency: false }, () => {
  let earlier = "", a = "", b = "", c = "", lost = "", kept = "", empty = "", two = "", m = "";
  before(() => {
    onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
    onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
    useDatabase(urlOf(copy));
    if (installed()) {
      reverseDecisionFollowup(copy, 4499);
      run(DOWN);
    }
    earlier = shape();
    [a, b, c] = [seedUser("host"), seedUser("host"), seedUser("host")];
    lost = chat("group", [[a, "admin", true], [b, "member", false], [c, "member", false]]);
    kept = chat("group", [[a, "member", false], [b, "admin", false]]);
    empty = chat("group", [[a, "admin", true], [b, "member", true]]);
    two = chat("direct", [[a, "member", false], [b, "member", false]]);
    m = randomUUID();
    exec(`INSERT INTO messages(id,thread_id,sender_id,body) VALUES('${m}','${two}','${a}','hello')`);
  });
  after(() => { try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); } });

  it("names a host where a group has none, and changes no other row", () => {
    const rest = () => JSON.stringify([rows(`SELECT * FROM message_thread_members WHERE thread_id<>'${lost}' ORDER BY thread_id,user_id`), rows(`SELECT * FROM messages WHERE id='${m}'`)]);
    const before4476 = rest();
    run(UP);
    assert.deepEqual([hosts(lost), hosts(kept), hosts(empty), hosts(two)], [[b], [b], [], []]);
    assert.equal(rest(), before4476);
    assert.equal(scalar("SELECT count(*) FROM message_threads WHERE formation_request_id IS NOT NULL"), "0");
  });
  it("can be applied twice, taken back and applied again", () => {
    const now = shape();
    run(UP);
    assert.equal(shape(), now);
    run(DOWN);
    assert.equal(shape(), earlier);
    assert.deepEqual(hosts(lost), [b], "a named host stays host");
    refused(DOWN, /4476 is not installed/);
    run(UP);
    assert.equal(shape(), now);
  });
  it("lets only the server run its functions", () => {
    for (const role of ["anon", "authenticated"]) {
      assert.equal(scalar(`SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('telegraph_forward_once','telegraph_keep_group_host','telegraph_group_host_left','telegraph_group_hosts_erased','telegraph_form_group','telegraph_add_coordination_step') AND has_function_privilege('${role}',oid,'EXECUTE')`), "0");
    }
    assert.equal(scalar("SELECT has_function_privilege('service_role','public.telegraph_form_group(uuid,uuid,text,uuid[],timestamptz,jsonb)','EXECUTE')"), "t");
  });
  it("does not replace a text it does not know, forwards or backwards", () => {
    const change = (sql: string) => `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.telegraph_media_forward_facts(uuid,uuid,uuid)'::regprocedure),'BEGIN','${sql}'); END $x$`;
    exec(change("BEGIN -- later"));
    refused(UP, /PRECONDITION FAILED \(4476\): public\.telegraph_media_forward_facts/);
    refused(DOWN, /telegraph_media_forward_facts\(uuid,uuid,uuid\) is not the text of 4476/);
    assert.equal(installed(), true);
  });
});
