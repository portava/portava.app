/**
 * run-tests.sh: before any suite that rebuilds the database
 * Check the chain end on a disposable local PostgreSQL 16 or 17. The separate
 * hosted check:authorization-contract remains mandatory, with its own target.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";
import { z } from "zod";
import { evaluateContract, loadContract } from "../../security/authorizationContract.js";
import { HAVE_DB, LOCAL_DB_URL } from "./localDb.js";
import { pressedPostgresServer } from "./pressedPostgres.js";

const contract = loadContract();
const tables = Object.keys(contract.tables).sort();
const name = z.string().regex(/\S/);
const table_name = name.refine(t => Object.hasOwn(contract.tables, t), "unknown protected table");
const grantee = z.enum(["anon", "authenticated"]);
const policyRole = grantee.or(z.enum(["service_role", "public"]));
const tableRights = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "MAINTAIN"] as const;
const expression = name.nullable();
const catalogSchema = z.object({
  relations: z.array(z.object({ table_name, rls: z.boolean() }).strict()),
  grants: z.array(z.object({ table_name, grantee, privilege_type: z.enum(tableRights) }).strict()),
  columns: z.array(z.object({ table_name, grantee, column_name: name, privilege_type: z.enum(["INSERT", "UPDATE"]) }).strict()),
  policies: z.array(z.object({
    table_name, name, cmd: z.enum(["SELECT", "INSERT", "UPDATE", "DELETE", "ALL"]), permissive: z.boolean(),
    roles: z.array(policyRole).min(1).refine(r => new Set(r).size === r.length), using: expression, check: expression,
  }).strict()),
}).strict();
type Catalog = z.infer<typeof catalogSchema>;

// Both independent PG16/17 migration-crosswalk replays agreed on these required
// [USING, WITH CHECK] pairs under search_path = pg_catalog. Keep them separate
// from the database being tested. Optional predicates are already in the contract.
const predicates = z.record(z.tuple([expression, expression])).parse(JSON.parse(
  readFileSync(new URL("./authorizationPredicates.json", import.meta.url), "utf8"),
));

function checkCatalog(input: unknown): void {
  const { relations, grants, columns, policies } = catalogSchema.parse(input);
  const present = relations.map(r => r.table_name).sort();
  const missing = tables.filter(t => !present.includes(t));
  assert.deepEqual(present, tables, "protected relation inventory differs, missing " + (missing.join(", ") || "none"));
  for (const row of relations) assert.ok(row.rls, row.table_name + ": row security disabled");
  for (const rows of [grants, columns, policies]) {
    const keys = rows.map(row => JSON.stringify("name" in row ? [row.table_name, row.name] : row));
    assert.equal(new Set(keys).size, keys.length, "duplicate catalog record");
  }
  const violations = evaluateContract(contract, grants, columns, policies);
  assert.deepEqual(violations, [], violations.join("\n"));

  const required = policies.filter(p => contract.tables[p.table_name].policies.some(q => q.name === p.name));
  const keys = required.map(p => p.table_name + "." + p.name);
  assert.deepEqual(keys.sort(), Object.keys(predicates).sort(), "required predicate inventory differs");
  for (const p of required) {
    const key = p.table_name + "." + p.name;
    assert.deepEqual([p.using, p.check], predicates[key], key + ": USING or WITH CHECK changed");
  }
}

// One snapshot. Effective privileges include PUBLIC and inherited grants.
// Never serialize a role array or SQL expression through a delimiter.
async function readCatalog(db: Client, major: number, temporary = false): Promise<Catalog> {
  const rights = tableRights.filter(r => major === 17 || r !== "MAINTAIN");
  const result = await db.query(`
    WITH protected AS (
      SELECT c.oid, c.relname AS table_name, c.relrowsecurity AS rls FROM pg_class c
      WHERE c.relnamespace = CASE WHEN $1 THEN pg_my_temp_schema() ELSE 'public'::regnamespace END
        AND c.relkind IN ('r','p') AND c.relname = ANY($2::text[])
    ), clients(grantee) AS (VALUES ('anon'::name), ('authenticated'::name)),
    grants AS (
      SELECT table_name, grantee, privilege_type FROM protected CROSS JOIN clients
        CROSS JOIN unnest($3::text[]) AS priv(privilege_type)
      WHERE has_table_privilege(grantee, oid, privilege_type)
    ), cols AS (
      SELECT t.table_name, grantee, a.attname AS column_name, privilege_type
      FROM protected t JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
        CROSS JOIN clients CROSS JOIN (VALUES ('INSERT'), ('UPDATE')) AS priv(privilege_type)
      WHERE has_column_privilege(grantee, t.oid, a.attnum, privilege_type)
    ), pols AS (
      SELECT t.table_name, p.polname AS name, p.polpermissive AS permissive,
        CASE p.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE'
          WHEN 'd' THEN 'DELETE' WHEN '*' THEN 'ALL' END AS cmd,
        ARRAY(SELECT CASE WHEN role_id = 0 THEN 'public' ELSE pg_get_userbyid(role_id) END
              FROM unnest(p.polroles) AS u(role_id)) AS roles,
        pg_get_expr(p.polqual, p.polrelid) AS "using", pg_get_expr(p.polwithcheck, p.polrelid) AS "check"
      FROM protected t JOIN pg_policy p ON p.polrelid = t.oid
    )
    SELECT ARRAY(SELECT json_build_object('table_name', table_name, 'rls', rls) FROM protected) AS relations,
           ARRAY(SELECT row_to_json(g) FROM grants g) AS grants,
           ARRAY(SELECT row_to_json(c) FROM cols c) AS columns,
           ARRAY(SELECT row_to_json(p) FROM pols p) AS policies
  `, [temporary, tables, rights]);
  return catalogSchema.parse(result.rows[0]);
}

describe("local client authorization contract", { skip: !HAVE_DB }, () => {
  let db: Client;
  let major: number;
  let catalog: Catalog;
  before(async () => {
    pressedPostgresServer(LOCAL_DB_URL);
    db = new Client({ connectionString: LOCAL_DB_URL });
    await db.connect();
    await db.query("BEGIN READ ONLY; SET LOCAL search_path = pg_catalog");
    major = Math.floor(Number((await db.query("SHOW server_version_num")).rows[0].server_version_num) / 10000);
    assert.ok(major === 16 || major === 17, "expected PostgreSQL 16 or 17");
    catalog = await readCatalog(db, major);
    await db.query("ROLLBACK");
  });
  after(async () => { await db?.end(); });

  it("checks every protected relation, client grant, writable column and policy", t => {
    checkCatalog(catalog);
    t.diagnostic(`PG${major}: ${catalog.relations.length} relations, ${catalog.policies.length} policies`);
  });

  it("detects effective PUBLIC and column grants on a synthetic temporary table", async () => {
    await db.query("BEGIN; SET LOCAL search_path = pg_catalog");
    try {
      await db.query(`CREATE TEMP TABLE posts (author_id uuid);
        GRANT INSERT ON pg_temp.posts TO PUBLIC;
        GRANT UPDATE (author_id) ON pg_temp.posts TO authenticated`);
      const temp = await readCatalog(db, major, true);
      assert.deepEqual(temp.grants.map(r => r.grantee).sort(), ["anon", "authenticated"]);
      assert.throws(() => checkCatalog({ ...catalog, grants: temp.grants }), /posts.*BROADENED.*INSERT/);
      assert.throws(() => checkCatalog({ ...catalog, columns: temp.columns }), /posts.*UPDATE.*author_id/);
    } finally {
      await db.query("ROLLBACK");
    }
  });

  it("rejects loss of a table with no policy or grant rows and disabled RLS", () => {
    const relations = catalog.relations.filter(r => r.table_name !== "trip_invite_links");
    assert.throws(() => checkCatalog({ ...catalog, relations }), /missing trip_invite_links/);
    const disabled = structuredClone(catalog);
    disabled.relations[0].rls = false;
    assert.throws(() => checkCatalog(disabled), /row security disabled/);
  });

  for (const field of ["using", "check"] as const) {
    it("rejects a change to posts_update " + field + " with its metadata intact", () => {
      const changed = structuredClone(catalog);
      const policy = changed.policies.find(p => p.table_name === "posts" && p.name === "posts_update");
      assert.ok(policy);
      policy[field] = "true";
      assert.throws(() => checkCatalog(changed), /posts\.posts_update: USING or WITH CHECK changed/);
    });
  }

  it("allows only the exact optional restrictive predicate", () => {
    const table_name = "rent_buddy_reviews";
    const rule = contract.tables[table_name].optionalPolicies![0];
    const policies = catalog.policies.filter(p => p.table_name !== table_name || p.name !== rule.name);
    checkCatalog({ ...catalog, policies });
    checkCatalog({ ...catalog, policies: [...policies, { table_name, ...rule }] });
    assert.throws(() => checkCatalog({ ...catalog, policies: [...policies, { table_name, ...rule, using: "true" }] }),
      /UNAPPROVED RLS policy/);
  });

  it("refuses malformed and duplicate rows before any set comparison", () => {
    const policy = catalog.policies[0];
    for (const invalid of [
      { grants: [{ bad: 1 }] }, { columns: [null] }, { relations: [{}] },
      { policies: [{ ...policy, permissive: "false" }] }, { policies: [{ ...policy, roles: "public" }] },
      { policies: [{ ...policy, roles: ["anon+authenticated"] }] },
      { policies: [{ ...policy, check: undefined }] }, { policies: [{ ...policy, using: "" }] },
    ]) assert.throws(() => checkCatalog({ ...catalog, ...invalid }), z.ZodError);
    assert.throws(() => checkCatalog({ ...catalog, policies: [...catalog.policies, policy] }), /duplicate catalog record/);
  });
});
