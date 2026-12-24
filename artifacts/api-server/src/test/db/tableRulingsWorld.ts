/** For the tests of proposals/account_table_*.sql: a throwaway copy of the real schema, somebody whose deletion is claimed
 * right now, and ways to see over a connection of its own what a call left behind. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

import { stepsDigest, type RulingStep, type TableProposal } from "../../lib/deletion/proposals/index.js";
import { readSchema, rowMaker } from "../helpers/syntheticRows.js";
import { HINTS } from "../helpers/tableFates.js";
import { command, exec, LOCAL_DB_URL, useDatabase } from "./localDb.js";
import { takeBackRulingChanges } from "../helpers/withoutRulingChanges.js";

export type Json = Record<string, any>;
export interface Claim { user: string; request: string; token: string; generation: string }
export const proposal = (table: string, ...steps: RulingStep[]): TableProposal => ({ table, group: "synthetic", fate: steps.some(({ act }) => act === "delete") ? "remove" : "unname", steps, holds: "synthetic", why: "synthetic", evidence: "synthetic" });
/** It is refused with these words. */
export async function refused(run: () => Promise<unknown>, why: RegExp, code?: string): Promise<Json> {
  let error: any; await run().then(() => {}, (caught) => { error = caught; });
  assert.ok(error, `not refused: ${why}`); assert.match(error.message, why); if (code) assert.equal(error.code, code); return error;
}

/** `list`: what `apply` and `digestOf` mean when no other list is named. Nothing is there before `open`. */
export function tableRulingsWorld(list: readonly TableProposal[]) {
  const name = `table_rulings_${process.pid}_${randomUUID().slice(0, 8)}`, operator = randomUUID(), made: Record<string, pg.Pool> = {};
  const urlFor = (database: string) => { const url = new URL(LOCAL_DB_URL); url.pathname = `/${database}`; return url.toString(); };
  const admin = (sql: string) => { useDatabase(urlFor("postgres")); try { exec(sql, { timeoutMs: 180_000 }); } finally { useDatabase(null); } };
  const pool = (as: string) => ({ query: ((...of: [any, any?]) => made[as]!.query(...of)) as (sql: string, values?: unknown[]) => Promise<pg.QueryResult<any>>, connect: () => made[as]!.connect() });
  /** Everything as its owner, what the server sends, and somebody who only looks. */
  const owner = pool("owner"), server = pool("server"), witness = pool("witness");

  /** Makes the copy, with an administrator, and says what its catalog was. */
  async function open(): Promise<string[]> {
    for (let tries = 0; ; tries++) {
      try { admin(`CREATE DATABASE "${name}" TEMPLATE "${new URL(LOCAL_DB_URL).pathname.slice(1)}"`); break; }
      catch (error) { if (tries === 100 || !/being accessed by other users/.test(String(error))) throw error; await new Promise((done) => setTimeout(done, 100)); }
    }
    for (const [as, max] of Object.entries({ owner: 4, server: 4, witness: 2 })) (made[as] = new pg.Pool({ connectionString: urlFor(name), max, application_name: `rulings-${as}` })).on("error", () => {});
    await takeBackRulingChanges((sql) => owner.query(sql)); // they are there once they have a number
    await person("operator", operator); await owner.query("UPDATE public.profiles SET role='admin' WHERE id=$1", [operator]); return catalog();
  }
  async function close(): Promise<void> { await Promise.all(Object.values(made).map((each) => each.end())); admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); }

  async function person(label = "someone", id: string = randomUUID()): Promise<string> {
    await owner.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [id, `${id}@example.invalid`]);
    await owner.query("INSERT INTO public.profiles(id,handle,name) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING", [id, `${label}_${id.slice(0, 8)}`, label]);
    return id;
  }
  /** What the server sends, the way it arrives: one transaction as the service role. */
  async function send<Value = any>(sql: string, values: unknown[] = [], role = "service_role"): Promise<Value> {
    const client = await server.connect();
    try { await client.query(`BEGIN; SET LOCAL ROLE ${role}`); const { rows } = await client.query(sql, values); await client.query("COMMIT"); return rows[0] && (Object.values(rows[0])[0] as Value); }
    catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
  }
  async function claim(user: string, generation: string): Promise<Claim> {
    const token = randomUUID(), answer = await send("SELECT public.claim_account_permanent_deletion($1,$2,$3,$4,'Synthetic',1)", [operator, user, generation, token]);
    assert.equal(answer.ok, true, JSON.stringify(answer)); return { user, request: answer.requestId, token, generation };
  }
  const request = async (user: string): Promise<string> => { const answer = await send("SELECT public.request_recoverable_account_deletion($1)", [user]); assert.equal(answer.ok, true); return answer.generation; };
  /** Somebody whose deletion was asked for and is claimed right now. */
  const leaving = async (label = "leaving") => { const user = await person(label); return claim(user, await request(user)); };
  const digestOf = (table: string, of: readonly TableProposal[] = list) => stepsDigest(of.find((each) => each.table === table)!);
  const apply = (c: Claim, table: string, over: Partial<Claim> & { digest?: string; limit?: number | null } = {}, role?: string): Promise<{ touched: number; done: boolean }> =>
    send("SELECT public.apply_account_table_ruling($1,$2,$3,$4,$5,$6)", [over.request ?? c.request, over.token ?? c.token, over.user ?? c.user, table, over.digest ?? digestOf(table), over.limit === undefined ? 1000 : over.limit], role);

  /** A digest of the rows of every table. */
  async function world(): Promise<Record<string, string>> {
    // Most of the 800 tables have never had a row. They are not read, and count as the digest of no row.
    const { rows } = await witness.query(`SELECT r.relname AS name,CASE WHEN pg_relation_size(r.oid)=0 THEN e.none ELSE md5(query_to_xml(format('SELECT t::text AS r FROM public.%I t ORDER BY 1',r.relname),true,false,'')::text) END AS rows
      FROM pg_class r,(SELECT md5(query_to_xml('SELECT 1 AS r WHERE false',true,false,'')::text) AS none) e WHERE r.relnamespace='public'::regnamespace AND r.relkind='r'`);
    return Object.fromEntries(rows.map((row: Json) => [row.name, row.rows]));
  }
  /** Which tables are different afterwards. */
  async function changing<Value>(run: () => Promise<Value>): Promise<{ answer: Value; changed: string[] }> {
    const was = await world(), answer = await run(), is = await world();
    return { answer, changed: Object.keys({ ...was, ...is }).filter((table) => was[table] !== is[table]).sort() };
  }
  /** Whatever happened in here, no row of any table is different afterwards. */
  const unchanged = async (run: () => Promise<unknown>) => assert.deepEqual((await changing(run)).changed, [], "nothing changed");
  /** The tables where anything says this text. */
  async function naming(text: string): Promise<Record<string, number>> {
    const { rows } = await witness.query(`SELECT * FROM (SELECT r.relname AS name,(xpath('/row/n/text()',query_to_xml(format('SELECT count(*) AS n FROM public.%I t WHERE strpos(t::text,%L)>0',r.relname,$1::text),false,true,'')))[1]::text::int AS n
      FROM pg_class r WHERE r.relnamespace='public'::regnamespace AND r.relkind='r' AND pg_relation_size(r.oid)>0) found WHERE n>0 ORDER BY name`, [text]);
    return Object.fromEntries(rows.map((row: Json) => [row.name, row.n]));
  }
  const rowsOf = async (table: string, ids: string[], by = "id"): Promise<Json[]> => (await witness.query(`SELECT to_jsonb(t) AS row FROM public.${table} t WHERE t.${by}::text=ANY($1) ORDER BY array_position($1,t.${by}::text),t::text`, [ids])).rows.map((each: Json) => each.row);
  /** Inserts as the owner, and gives the column back, usually the id. */
  const add = async (table: string, row: Json, back = "id"): Promise<string> => {
    const names = Object.keys(row);
    return (await owner.query(`INSERT INTO public.${table}(${names.join(",")}) VALUES(${names.map((_, at) => `$${at + 1}`).join(",")}) RETURNING ${back} AS back`, Object.values(row).map((value) => (value !== null && typeof value === "object" && !Array.isArray(value) ? JSON.stringify(value) : value)))).rows[0].back;
  };
  const ready = (rulings: unknown, role?: string) => send<boolean>("SELECT public.account_table_rulings_ready($1::jsonb)", [JSON.stringify(rulings)], role);
  const trip = (host: string) => add("trips", { title: "SYNTHETIC", destination_city: "Porto", owner_id: host });
  const kernel = async (trip_id: string, actor_user_id: string, type: string, payload: Json) => { const answer = await send("SELECT public.trip_kernel_execute($1::jsonb)", [JSON.stringify(command({ trip_id, actor_user_id, type, payload }))]); assert.equal(answer.ok, true, `${type}: ${JSON.stringify(answer)}`); return answer; };

  /** Makes up rows of any table, with everything they need. The schema is read once. */
  let made_up: ReturnType<typeof readMaker> | undefined;
  const readMaker = async () => { const db = owner as unknown as pg.Pool, schema = await readSchema(db); return { schema, ...rowMaker(db, schema, HINTS) }; };
  const maker = () => (made_up ??= readMaker());

  /** Everything that a migration can bring, a line for each. */
  const catalog = async () => (await witness.query(`SELECT 'function '||p.oid::regprocedure||' '||md5(pg_get_functiondef(p.oid))||' '||p.proowner::regrole||coalesce(p.proacl::text,'') AS line FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.prokind IN ('f','p')
    UNION ALL SELECT 'relation '||r.oid::regclass||r.relkind::text||r.relowner::regrole||coalesce(r.relacl::text,'')||r.relrowsecurity FROM pg_class r JOIN pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema','pg_toast') AND n.nspname NOT LIKE 'pg_temp%'
    UNION ALL SELECT 'column '||a.attrelid::regclass||'.'||a.attname||' '||format_type(a.atttypid,a.atttypmod)||CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END FROM pg_attribute a JOIN pg_class r ON r.oid=a.attrelid WHERE r.relnamespace='public'::regnamespace AND a.attnum>0 AND NOT a.attisdropped
    UNION ALL SELECT 'constraint '||conrelid::regclass||conname||pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid<>0 UNION ALL SELECT 'trigger '||tgrelid::regclass||pg_get_triggerdef(oid)||tgenabled::text FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL SELECT 'policy '||polrelid::regclass||polname FROM pg_policy ORDER BY 1`)).rows.map((row: Json) => row.line as string);

  return { name, urlFor, operator, owner, server, witness, open, close, person, send, claim, request, leaving, apply, digestOf, world, changing, unchanged, naming, rowsOf, add, ready, trip, kernel, maker, catalog };
}
