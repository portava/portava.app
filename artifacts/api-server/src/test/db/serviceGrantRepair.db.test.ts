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
  const [before, missing, repaired, repeated] = exec(`
    BEGIN;
    ${snapshot}
    REVOKE SELECT ON public.discovery_shadow_serves FROM service_role;
    REVOKE INSERT ON public.creator_rule_versions FROM service_role;
    REVOKE SELECT ON public.recommendations FROM service_role;
    REVOKE SELECT ON public.discovery_admin_audit_events FROM service_role;
    ${snapshot}
    ${repair}
    ${snapshot}
    ${repair}
    ${snapshot}
    ROLLBACK;
  `);
  assert.ok(before && missing && repaired && repeated);
  assert.equal(JSON.parse(before).length - JSON.parse(missing).length, 4);
  assert.equal(repaired, before);
  assert.equal(repeated, before);
});
