/**
 * audit:schema expects what owner decision D1 of 2026-12-18 decided, and nothing less.
 *
 * It used to read the grants of 2092, 2093, 2920, 3376, 3486 and 4383 as promises for good: a later
 * REVOKE and a file that ORDER_OVERRIDES.json skips meant nothing to it. The first part reads the
 * rule by itself and on the real chain. The second runs the program with a database made up here.
 * auditSchemaDecisionOne.db.test.ts runs it against a replayed one.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { listMigrationFiles, orderMigrations, readOrderOverrides } from "../../../../scripts/src/apply-migrations.ts";
import { auditExitCode, SERVER_PRIVILEGE_LIMITS } from "../scripts/lib/serverPrivilegeLimits.js";
import { grantEvents, withdrawnTableGrants } from "../scripts/lib/withdrawnTableGrants.js";
import { runSchemaAudit } from "./helpers/runSchemaAudit.js";

const DIR = fileURLToPath(new URL("../migrations/", import.meta.url));
const ORDER = orderMigrations(listMigrationFiles(DIR), readOrderOverrides(DIR));
const CHAIN = ORDER.map((name) => ({ name, sql: readFileSync(DIR + name, "utf8") }));
const LIMIT_KEYS = SERVER_PRIVILEGE_LIMITS.map(([file, privilege, table]) => [`grant:${table}.service_role.${privilege.toLowerCase()}`, file] as const);

const KEY = "grant:t.service_role.select";
/** Is SELECT on t withdrawn after a file that grants it and one with `sql`? */
const after = (sql: string, recorded = ["1.sql", "2.sql"]) =>
  withdrawnTableGrants([{ name: "1.sql", sql: "GRANT SELECT, INSERT ON public.t TO service_role;" }, { name: "2.sql", sql }], new Set(recorded)).has(KEY);

describe("audit:schema — a later REVOKE ends the promise of a table grant", () => {
  it("in every plain form", () => {
    for (const sql of [
      "REVOKE SELECT ON public.t FROM service_role;",
      "revoke all on table t from public, anon, service_role;",
      "REVOKE ALL PRIVILEGES ON TABLE public.a, public.t FROM service_role CASCADE;",
      'BEGIN; -- why\nREVOKE INSERT, SELECT ON "public"."t" FROM service_role; COMMIT;',
    ]) assert.equal(after(sql), true, sql);
  });

  it("only for the privilege, the table and the role it names", () => {
    assert.deepEqual([...withdrawnTableGrants([{ name: "1.sql", sql: "REVOKE SELECT ON public.t FROM service_role;" }], new Set(["1.sql"])).keys()], [KEY]);
    for (const sql of [
      "REVOKE INSERT ON public.t FROM service_role;",
      "REVOKE SELECT ON public.t FROM PUBLIC, anon, authenticated;",
      "REVOKE SELECT ON public.t_visible FROM service_role;",
      "REVOKE SELECT ON vault.t FROM service_role;",
    ]) assert.equal(after(sql), false, sql);
  });

  it("CONTROL: not where it may not have run, or does not take the table grant", () => {
    for (const sql of [
      "-- REVOKE SELECT ON public.t FROM service_role;",
      "/* down: REVOKE SELECT ON public.t FROM service_role; */",
      "COMMENT ON TABLE public.t IS 'REVOKE SELECT ON public.t FROM service_role;';",
      "DO $$ BEGIN IF false THEN REVOKE SELECT ON public.t FROM service_role; END IF; END $$;",
      "CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $f$ REVOKE SELECT ON public.t FROM service_role; $f$;",
      "REVOKE GRANT OPTION FOR SELECT ON public.t FROM service_role;",
      "REVOKE SELECT (id, name) ON public.t FROM service_role;",
      "REVOKE SELECT ON ALL TABLES IN SCHEMA public FROM service_role;",
      "REVOKE ALL ON FUNCTION public.t() FROM service_role;",
    ]) assert.equal(after(sql), false, sql);
  });

  it("CONTROL: not when the ledger does not record the file", () => {
    assert.equal(after("REVOKE SELECT ON public.t FROM service_role;", ["1.sql"]), false);
    assert.equal(after("REVOKE SELECT ON public.t FROM service_role;", []), false);
  });

  it("CONTROL: a grant after it is a promise again, however it is written", () => {
    for (const grant of [
      "GRANT SELECT ON public.t TO service_role;",
      "GRANT INSERT, SELECT ON TABLE public.a, public.t TO anon, service_role WITH GRANT OPTION;",
      "DO $$ BEGIN GRANT SELECT ON public.t TO service_role; END $$;",
      "DO $$ BEGIN EXECUTE 'GRANT ALL ON public.t TO service_role'; END $$;",
      "DO $$ DECLARE n text; BEGIN FOREACH n IN ARRAY ARRAY['a','t'] LOOP EXECUTE format('GRANT SELECT ON public.%I TO service_role', n); END LOOP; END $$;",
    ]) assert.equal(after(`REVOKE ALL ON public.t FROM service_role;\n${grant}`), false, grant);
    // 2093 takes everything back and grants two again. Its order in the file decides.
    assert.equal(after("GRANT SELECT ON public.t TO service_role;\nREVOKE ALL ON public.t FROM service_role;"), true);
  });
});

describe("audit:schema — the real chain", () => {
  const all = withdrawnTableGrants(CHAIN, new Set(ORDER));

  it("the four privileges of D1 are withdrawn by the files that the limits name", () => {
    for (const [key, file] of LIMIT_KEYS) assert.equal(all.get(key), file, key);
  });

  it("CONTROL: each of them is promised again as soon as its file is not recorded", () => {
    for (const [key, file] of LIMIT_KEYS) {
      const without = withdrawnTableGrants(CHAIN, new Set(ORDER.filter((name) => name !== file)));
      assert.equal(without.has(key), false, `${key} without ${file}`);
      for (const [other] of LIMIT_KEYS) if (other !== key) assert.equal(without.has(other), true, `${other} without ${file}`);
    }
  });

  it("CONTROL: what D1 leaves with the server role is still promised", () => {
    for (const key of ["discovery_shadow_serves.service_role.insert", "recommendations.service_role.insert", "discovery_admin_audit_events.service_role.insert", "creator_rule_versions.service_role.select"]) {
      assert.equal(all.has(`grant:${key}`), false, key);
      assert.ok(CHAIN.some((f) => grantEvents(f.sql).some((e) => e.kind === "grant" && e.key === `grant:${key}`)), `${key} is granted somewhere`);
    }
  });
});

describe("audit:schema — the program", () => {
  const TABLES = SERVER_PRIVILEGE_LIMITS.map(([, , t]) => t);
  const HELD = [["discovery_shadow_serves", "INSERT"], ["recommendations", "INSERT"], ["discovery_admin_audit_events", "INSERT"], ["creator_rule_versions", "SELECT"]];
  /** A database with the four tables and nothing else. Only the grants on them are looked at. */
  const run = (grants: string[][], ledger: readonly string[] | null, open: object[] = []) => {
    const r = runSchemaAudit({
      STUB_ANSWERS: JSON.stringify([
        ["relkind in ('r','p','v','m')", TABLES.map((name) => ({ name, s: "public" }))],
        ["role_table_grants", grants.map(([t, p]) => ({ t, g: "service_role", p, s: "public" }))],
        ["to_regclass('public.schema_migration_ledger')", ledger ? [{ present: 1 }] : []],
        ["select filename, checksum from public.schema_migration_ledger", (ledger ?? []).map((filename) => ({ filename, checksum: null }))],
        // No Buddy successors are proven by this four-table fixture.
        ["AS commission,", [{ commission: false, dispatch: false, response: false }]],
        ["has_any_column_privilege", open],
      ]),
    });
    return { ...r, grants: r.missing.filter((m) => m.includes(" grant ") && TABLES.some((t) => m.includes(` ${t} `))) };
  };

  it("where the four files are recorded, it asks for none of the four and says who took them back", () => {
    const r = run(HELD, ORDER);
    assert.deepEqual(r.grants, []);
    for (const [key, file] of LIMIT_KEYS) {
      const [table, , privilege] = key.slice("grant:".length).split(".");
      assert.ok(r.text.includes(`grant ${privilege} on ${table} to service_role: taken back by ${file}\n`), `${key}\n${r.text.slice(-1500)}`);
    }
    assert.match(r.text, /4383_restore_service_grants\.sql \(skipped by ORDER_OVERRIDES\.json: never applied; superseded by 2093_/);
    assert.deepEqual(r.open, []);
  });

  it("CONTROL: a grant that is still promised there and missing is reported, in each file that makes it", () => {
    const r = run(HELD.filter(([t]) => t !== "recommendations"), ORDER);
    assert.deepEqual(r.grants, ["3376 grant insert on recommendations to service_role"]);
    assert.equal(r.status, 1);
  });

  it("CONTROL: where the four files are not recorded, all four are still asked for, and not by 4383", () => {
    const wanted = [
      "2092 grant select on discovery_shadow_serves to service_role",
      "2093 grant select on discovery_shadow_serves to service_role",
      "2920 grant insert on creator_rule_versions to service_role",
      "3376 grant select on recommendations to service_role",
      "3486 grant select on discovery_admin_audit_events to service_role",
    ];
    const limits = new Set<string>(LIMIT_KEYS.map(([, file]) => file));
    assert.deepEqual(run(HELD, ORDER.filter((name) => !limits.has(name))).grants, wanted, "a release-only ledger");
    assert.deepEqual(run(HELD, null).grants, wanted, "no ledger at all");
  });

  // In every database that these tests can make, something else is missing too, so the status of the
  // program alone would not show that an open limit fails it.
  it("an open limit fails the audit where nothing is missing, and only then does nothing missing fail", () => {
    assert.deepEqual([auditExitCode(0, true), auditExitCode(0, false), auditExitCode(1, true), auditExitCode(1, false)], [0, 1, 1, 1]);
  });

  it("an open limit is named", () => {
    const r = run([...HELD, ["recommendations", "SELECT"]], ORDER, [{ filename: "4059_discovery_request_event_retention.sql", privilege: "SELECT", tbl: "recommendations" }]);
    assert.deepEqual(r.open, ["SELECT on public.recommendations"]);
    assert.match(r.text, /grant select on recommendations to service_role: taken back by 4059_\S+, AND STILL THERE/);
    assert.equal(r.status, 1);
  });
});
