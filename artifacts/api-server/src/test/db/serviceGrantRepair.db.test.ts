import { pr827Root } from "./replayHistory.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { it } from "node:test";
import { exec, HAVE_DB } from "./localDb.js";

const expected = [
  "SELECT ON public.discovery_shadow_serves",
  "INSERT ON public.creator_rule_versions",
  "SELECT ON public.recommendations",
  "SELECT ON public.discovery_admin_audit_events",
];
/** PR 827's 4053, 4059, 4075 and 4076 take the four privileges away, and owner decision D1 of
 * 2026-12-18 keeps it that way: ORDER_OVERRIDES.json leaves 4383 out. The crosswalk names those
 * files in a variable. Once they are in this tree, the first of them says the same. */
const mixedHistory = Boolean(pr827Root)
  || existsSync(new URL("../../migrations/4053_trail_audit_minimization.sql", import.meta.url));

it("the server role holds all four privileges on the release history, and none beside PR 827's limits", { skip: !HAVE_DB }, () => {
  const held = exec(expected.map((grant) => {
    const [privilege, table] = grant.split(" ON ");
    // Any column counts: a column grant would open what the table grant closes.
    return `SELECT has_any_column_privilege('service_role', '${table}', '${privilege}');`;
  }).join("\n"));
  assert.deepEqual(held, expected.map(() => (mixedHistory ? "f" : "t")));
});

it("4383 repairs the CI grant gaps and leaves the existing ACLs intact on replay", { skip: !HAVE_DB }, () => {
  const repair = readFileSync(new URL("../../migrations/4383_restore_service_grants.sql", import.meta.url), "utf8");
  // Compare ACLs as sets. Revoking and regranting can reorder their entries.
  const grants = `SELECT c.relname, c.relrowsecurity, a.grantor, a.grantee, a.privilege_type, a.is_grantable
    FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
    WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN
      ('discovery_shadow_serves','creator_rule_versions','recommendations','discovery_admin_audit_events')`;
  const snapshot = `SELECT jsonb_agg(to_jsonb(g) ORDER BY to_jsonb(g)) FROM (${grants}) g;`;
  // Some targets already have part of the repair. Exercise every subset and
  // compare both rollback points, including unrelated ACLs and RLS state.
  // Start each from all four grants. The release history has them already.
  for (let mask = 0; mask < 1 << expected.length; mask++) {
    const gaps = expected.filter((_, i) => mask & (1 << i));
    const [original, before, missing, repaired, repeated, reverted, restored] = exec(`
      ${snapshot}
      BEGIN;
      ${expected.map(grant => `GRANT ${grant} TO service_role;`).join("\n")}
      ${snapshot}
      ${gaps.map(grant => `REVOKE ${grant} FROM service_role;`).join("\n")}
      ${snapshot}
      SAVEPOINT before_repair;
      ${repair}
      ${snapshot}
      ${repair}
      ${snapshot}
      ROLLBACK TO SAVEPOINT before_repair;
      ${snapshot}
      ROLLBACK;
      ${snapshot}
    `);
    const scenario = `missing grants mask ${mask}`;
    assert.ok(original && before && missing && repaired && repeated && reverted && restored, scenario);
    assert.equal(JSON.parse(before).length - JSON.parse(original).length, mixedHistory ? expected.length : 0, scenario);
    assert.equal(JSON.parse(before).length - JSON.parse(missing).length, gaps.length, scenario);
    assert.equal(repaired, before, scenario);
    assert.equal(repeated, before, scenario);
    assert.equal(reverted, missing, scenario);
    assert.equal(restored, original, scenario);
  }
});
