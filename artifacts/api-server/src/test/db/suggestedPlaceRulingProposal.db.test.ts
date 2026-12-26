/** PROPOSED: a suggested meeting place goes when the traveller of the booking or the person who suggested it deletes
 * the account (proposals/account_table_rulings_suggested_place.sql), in a copy of the migrated database.
 *
 * The file only brings another list of steps. Here it is put in and taken back, and the database is asked, as the
 * server asks it, whether it has the steps with a yes. What a deletion then does to the rows is in
 * bookingRecordsWithoutPersonProposal.db.test.ts. */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import pg from "pg";
import { APPROVALS } from "../../lib/deletion/approvals.js";
import { stepsDigest, TABLE_PROPOSALS } from "../../lib/deletion/proposals/index.js";
import { LIST_FILE } from "../../scripts/renderTableRulings.js";
import { approvedRulingsReady, approvedWork } from "../../services/accountDeletion/approvedRulings.js";
import { databaseCopy } from "../helpers/tableFatesSnapshot.js";
import { HAVE_DB, LOCAL_DB_URL } from "./localDb.js";

const FILE = readFileSync(LIST_FILE, "utf8"), ROLLBACK = readFileSync(new URL("./proposals/account_table_rulings_suggested_place.rollback.sql", import.meta.url), "utf8");
const TABLE = "buddy_booking_change_requests";
/** What the owner said yes to, named here because the helpers for deletions switch it off (withoutRulings.ts). */
const TODAY = { proposals: TABLE_PROPOSALS, approvals: APPROVALS };

describe("PROPOSED: the steps for a suggested meeting place", { skip: !HAVE_DB && "LOCAL_DB_URL is not set" }, () => {
  let copy: Awaited<ReturnType<typeof databaseCopy>>, owner: pg.Client, server: pg.Client;
  before(async () => {
    copy = await databaseCopy(LOCAL_DB_URL, "suggested_place_ruling");
    [owner, server] = [new pg.Client({ connectionString: copy.url }), new pg.Client({ connectionString: copy.url })];
    await owner.connect(); await server.connect(); await server.query("SET ROLE service_role");
  });
  after(async () => { await owner?.end(); await server?.end(); await copy?.drop(); });

  /** Every function with its rights, every trigger, and whether each column has to be filled. */
  const schema = async () => (await owner.query(`SELECT 'function '||p.oid::regprocedure||' '||md5(pg_get_functiondef(p.oid))||coalesce(p.proacl::text,'') AS line FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind='f'
    UNION ALL SELECT 'trigger '||tgrelid::regclass||' '||pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL SELECT 'column '||a.attrelid::regclass||' '||a.attname||' '||a.attnotnull FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' AND a.attnum>0 ORDER BY 1`)).rows.map(({ line }) => line as string);
  const list = async () => Object.fromEntries((await owner.query("SELECT table_name, steps FROM public.account_table_rulings()")).rows.map(({ table_name, steps }) => [table_name, steps]));
  /** The question of the server before a deletion, with what the owner said yes to today. */
  const starts = () => approvedRulingsReady({ rpc: async (name: string, args: Record<string, unknown> = {}) => {
    const keys = Object.keys(args), { rows } = await server.query(`SELECT public.${name}(${keys.map((key, at) => `${key} => $${at + 1}`).join(", ")}) AS data`, keys.map((key) => JSON.stringify(args[key])));
    return { data: rows[0].data, error: null };
  } }, TODAY);

  it("a deletion starts with it and not without it, and it is taken back to exactly what was there", async () => {
    const { work, problems } = approvedWork(TODAY); assert.deepEqual(problems, [], "the yes is to the list of today"); assert.ok(work.some(({ table }) => table === TABLE));
    const pristine = await schema(), earlier = await list();
    assert.equal(await starts(), false, "the yes is to other steps than the ones of 4420");
    await owner.query(FILE);
    const installed = await schema(), now = await list();
    assert.deepEqual([installed.filter((line) => !pristine.includes(line)).map((line) => line.split(" ")[1]), installed.length], [["account_table_rulings()"], pristine.length], "one function has another text, and its rights are the same");
    assert.deepEqual(Object.keys(now).filter((table) => JSON.stringify(now[table]) !== JSON.stringify(earlier[table])), [TABLE]);
    assert.deepEqual(Object.keys(now), Object.keys(earlier)); assert.deepEqual(now[TABLE].slice(-2), earlier[TABLE], "two steps come first, and the others are as they were");
    assert.equal(await starts(), true);
    assert.equal((await server.query("SELECT public.account_table_rulings_ready($1) AS yes", [{ [TABLE]: "948cb1aacc619ddfcf6f619a7d268b9c59ee7d51903e3c3bd06547e4e0c1b7ed" }])).rows[0].yes, false, "nor does one with the yes from before");
    await owner.query(FILE); assert.deepEqual(await schema(), installed, "the second time changes nothing");
    await owner.query(ROLLBACK); assert.deepEqual(await schema(), pristine); assert.equal(await starts(), false);
    await owner.query(ROLLBACK); assert.deepEqual(await schema(), pristine, "taking it back twice changes nothing");
    await owner.query(FILE); assert.deepEqual(await schema(), installed);
  });

  it("neither goes over a list that it does not know", async () => {
    const other = FILE.slice(FILE.indexOf("CREATE OR REPLACE"), FILE.indexOf("-- @@ rendered list: end")).replaceAll('"in":["meeting_place"]', '"in":["something_else"]');
    await owner.query(other); const before = await schema();
    for (const [file, why] of [[FILE, /^error: PRECONDITION FAILED/], [ROLLBACK, /^error: ROLLBACK REFUSED/]] as const) {
      await assert.rejects(owner.query(file), (error) => { assert.match(String(error), why); return true; }); await owner.query("ROLLBACK");
      assert.deepEqual(await schema(), before);
    }
  });

  it("names the steps by the digest that the yes was given to", () => {
    const proposal = TABLE_PROPOSALS.find(({ table }) => table === TABLE)!;
    assert.ok(FILE.includes(`"${TABLE}":{"digest":"${stepsDigest(proposal)}"`)); assert.equal(ROLLBACK.includes(stepsDigest(proposal)), false);
  });
});
