import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { exec, HAVE_DB } from "./localDb.js";

it("4383 repairs the CI grant gaps and leaves the existing ACLs intact on replay", { skip: !HAVE_DB }, () => {
  const repair = readFileSync(new URL("../../migrations/4383_restore_service_grants.sql", import.meta.url), "utf8");
  // Compare ACLs as sets. Revoking and regranting can reorder their entries.
  const grants = `SELECT c.relname, c.relrowsecurity, a.grantor, a.grantee, a.privilege_type, a.is_grantable
    FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
    WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN
      ('discovery_shadow_serves','creator_rule_versions','recommendations','discovery_admin_audit_events')`;
  const snapshot = `SELECT jsonb_agg(to_jsonb(g) ORDER BY to_jsonb(g)) FROM (${grants}) g;`;
  const expected = [
    "SELECT ON public.discovery_shadow_serves",
    "INSERT ON public.creator_rule_versions",
    "SELECT ON public.recommendations",
    "SELECT ON public.discovery_admin_audit_events",
  ];
  // Some targets already have part of the repair. Exercise every subset and
  // compare both rollback points, including unrelated ACLs and RLS state.
  for (let mask = 0; mask < 1 << expected.length; mask++) {
    const gaps = expected.filter((_, i) => mask & (1 << i));
    const [before, missing, repaired, repeated, reverted, restored] = exec(`
      BEGIN;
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
    assert.ok(before && missing && repaired && repeated && reverted && restored, scenario);
    assert.equal(JSON.parse(before).length - JSON.parse(missing).length, gaps.length, scenario);
    assert.equal(repaired, before, scenario);
    assert.equal(repeated, before, scenario);
    assert.equal(reverted, missing, scenario);
    assert.equal(restored, before, scenario);
  }
});
