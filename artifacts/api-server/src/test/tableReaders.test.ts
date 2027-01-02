/**
 * the search behind the lists of who reads circle_memberships and message_thread_members (helpers/tableReaders.ts).
 *
 * Each sample is a door that the earlier search, a pattern for `from("table")` and two totals for each file, did not see.
 *
 * Run: node --import tsx/esm --test src/test/tableReaders.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { constantsFor, databaseReaders, databaseReadersUsed, namesOf, readers, readersIn, readsOf } from "./helpers/tableReaders.js";

const TABLE = "message_thread_members", GATE = "withoutBlockedSeats";
const seen = (code: string) => { const f = readersIn(code, TABLE, GATE, constantsFor(TABLE, [code])); return [f.reads, f.gates, f.open, f.others]; };
const inRoute = (body: string) => `router.get("/x", asyncHandler(async (req, res) => { ${body} }));`;
const READ = `sc.from("${TABLE}").select("user_id").eq("thread_id", id)`;

describe("the search for the readers of a table", () => {
  it("a gated read, over several lines, and one that is not gated", () => {
    assert.deepEqual(seen(inRoute(`const { data } = await ${GATE}<any>(sc, { threadId }, sc\n  .from("${TABLE}")\n  .select("user_id").maybeSingle());`)), [1, 1, [], []]);
    assert.deepEqual(seen(inRoute(`const { data } = await ${READ};`)), [1, 0, ["GET /x"], []]);
  });
  it("the names of functions, methods and routes", () => {
    for (const [code, name] of [
      [`async function gate() { return ${READ}; }`, "gate"], [`const gate = async () => ${READ};`, "gate"], [`const a = { async gate() { return ${READ}; } };`, "gate"],
      [`async function gate() { return Promise.all([1].map(async () => ${READ})); }`, "gate"], [`router.post(PATHS.a, async () => { await ${READ}; });`, "POST PATHS.a"], [`await ${READ};`, "the file"],
    ] as const) assert.deepEqual(seen(code), [1, 0, [name], []], code);
  });
  it("embedded in another table's select, first or second, renamed, with a hint, in a template", () => {
    for (const select of [`"id, ${TABLE}(user_id)"`, `"id, messages(id, body), ${TABLE}(user_id)"`, `"id, seats:${TABLE}!inner(user_id)"`, `"id, ${TABLE}!thread_fkey!inner (user_id)"`, `\`id, \${more}, ${TABLE}(user_id)\``, `"id, " + "${TABLE}(user_id)"`,
      `"id, ${TABLE}_thread_id_fkey(user_id)"`, `"id, seats:${TABLE}_thread_id_fkey!inner(user_id)"`]) {
      assert.deepEqual(seen(inRoute(`await sc.from("message_threads").select(${select});`)), [0, 0, [], ["GET /x"]], select);
    }
  });
  it("a cast, a bracket, another quote, and a line break", () => {
    for (const name of [`"${TABLE}" as any`, `("${TABLE}")`, `\`${TABLE}\``, `\n  '${TABLE}',\n`, `"${TABLE}" as const as never`, `"${TABLE}"!`]) {
      assert.deepEqual(seen(inRoute(`await sc.from(${name}).select("user_id");`)), [1, 0, ["GET /x"], []], name);
      assert.deepEqual(seen(inRoute(`await (sc as any).from(${name}).select("user_id");`)), [1, 0, ["GET /x"], []], name);
    }
  });
  it("a constant, also from another file, in an object, and given to a helper", () => {
    const code = new Map([["a.ts", `export const SEATS: string = "${TABLE}";`], ["b.ts", `import { SEATS } from "./a.js";\n${inRoute(`await sc.from(SEATS).select("user_id");`)}`]]);
    const found = readers(code, TABLE, GATE);
    assert.deepEqual([readsOf(found), namesOf(found)], [{ "b.ts": [1, 0, "GET /x"] }, { "a.ts": ["the file"] }]);
    const renamed = new Map([["a.ts", code.get("a.ts")!], ["b.ts", `import { SEATS as S } from "./a.js";\n${inRoute(`await sc.from(S).select("user_id");`)}`], ["c.ts", `const S = "trips"; sc.from(S);`]]);
    assert.deepEqual(readsOf(readers(renamed, TABLE, GATE)), { "b.ts": [1, 0, "GET /x"] });
    assert.deepEqual(seen(`const TABLES = { seats: "${TABLE}" };`), [0, 0, [], ["the file"]]);
    assert.deepEqual(seen(inRoute(`await readAll(sc, "${TABLE}", id);`)), [0, 0, [], ["GET /x"]]);
    assert.deepEqual(seen(inRoute(`await db.query("select user_id from public.${TABLE} where thread_id = $1", [id]);`)), [0, 0, [], ["GET /x"]]);
  });
  it("the gate moved from one read to another, between two routes and inside one", () => {
    const two = (a: boolean, b: boolean) => { const read = (gated: boolean) => gated ? `await ${GATE}(sc, {}, ${READ});` : `await ${READ};`; return [read(a), read(b)] as const; };
    const routes = (a: boolean, b: boolean) => { const [x, y] = two(a, b); return `router.get("/a", async () => { ${x} }); router.get("/b", async () => { ${y} });`; };
    assert.deepEqual(seen(routes(true, false)), [2, 1, ["GET /b"], []]);
    assert.deepEqual(seen(routes(false, true)), [2, 1, ["GET /a"], []]);
    const [x, y] = two(true, false), [p, q] = two(false, true);
    assert.deepEqual(seen(inRoute(x + y)), [2, 1, ["GET /x (2)"], []]);
    assert.deepEqual(seen(inRoute(p + q)), [2, 1, ["GET /x"], []]);
  });
  it("beside the gate is not in it: the gate's own thread argument, and another function's", () => {
    assert.deepEqual(seen(inRoute(`await other(${READ}); await ${GATE}(sc, {}, query);`)), [1, 1, ["GET /x"], []]);
    assert.deepEqual(seen(inRoute(`const q = ${READ}; await ${GATE}(sc, {}, q);`)), [1, 1, ["GET /x"], []]);
  });
  it("comments, longer names and the name of a table that could not be read are not reported", () => {
    assert.deepEqual(seen(inRoute(`// from("${TABLE}")\n/* ${READ} */ await sc.from("${TABLE}_archive").select("profiles!${TABLE}_user_id_fkey(id)");`)), [0, 0, [], []]);
    assert.deepEqual(seen(inRoute(`refuseUnreadable(req, res, "${TABLE}", {}); throw new Error(\`read from ${TABLE} failed: \${why}\`);`)), [0, 0, [], []]);
  });
  it("a database function or view that reads it, or calls one that does, and who calls that", () => {
    const sql = [
      `CREATE OR REPLACE FUNCTION public.seats_of(p uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT 1 FROM public.${TABLE} $$;`,
      `create function authz.may_read(p uuid) returns boolean language plpgsql as $fn$ begin return public.seats_of(p) is not null; end $fn$;`,
      `CREATE VIEW public.open_seats AS SELECT * FROM ${TABLE} WHERE left_at IS NULL;`,
      `CREATE FUNCTION public.harmless() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$; -- ${TABLE}`,
    ];
    const names = databaseReaders(sql, TABLE, ["older_one"]);
    assert.deepEqual([...names].sort(), ["may_read", "older_one", "open_seats", "seats_of"]);
    const code = new Map([["a.ts", inRoute(`await sc.rpc("may_read", { p }); await sc.from("open_seats").select("*"); await sc.rpc("harmless");`)], ["b.ts", "// seats_of"]]);
    assert.deepEqual(databaseReadersUsed(code, names), { "a.ts": ["may_read in GET /x", "open_seats in GET /x"] });
    const twice = new Map([["a.ts", inRoute(`await sc.rpc("may_read", { p }); await sc.rpc("may_read", { q });`) + `\nrouter.post("/y", async () => { await sc.rpc("may_read"); });`]]);
    assert.deepEqual(databaseReadersUsed(twice, names), { "a.ts": ["may_read in GET /x", "may_read in GET /x (2)", "may_read in POST /y"] }, "a second call in the same file is seen");
  });
});
