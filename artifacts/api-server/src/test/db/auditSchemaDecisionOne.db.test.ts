/**
 * audit:schema against a replayed database, before and after what owner decision D1 of 2026-12-18
 * decided is broken on purpose. The program is the real one and only its connection is a stand-in
 * (helpers/managementApiStub.mjs). The database is a copy, because the program reads through its own
 * connection and sees committed changes only. Synthetic receipts, no real project.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { listMigrationFiles, orderMigrations, readOrderOverrides } from "../../../../../scripts/src/apply-migrations.ts";
import { runSchemaAudit } from "../helpers/runSchemaAudit.ts";
import { HAVE_DB, exec } from "./localDb.ts";
import { onOwnCopy } from "./tripInviteCopy.ts";

const DIR = fileURLToPath(new URL("../../migrations/", import.meta.url));
const ORDER = orderMigrations(listMigrationFiles(DIR), readOrderOverrides(DIR));
const LIMITS = ["4053_trail_audit_minimization.sql", "4059_discovery_request_event_retention.sql", "4075_discovery_shadow_event_retention.sql", "4076_creator_booking_rate_publication.sql"];
/** Which PostgreSQL extensions the server has decides whether 3982 is there. That is not the question here. */
const grants = (missing: string[]) => missing.filter((m) => / grant (?!execute)/.test(m));

describe("audit:schema on a replayed database", { skip: !HAVE_DB }, () => {
  it("expects what D1 decided: no more, and no less", () => onOwnCopy("audit_d1", async (url) => {
    const audit = () => runSchemaAudit({ STUB_PSQL_URL: url });
    const record = () => exec(`INSERT INTO public.schema_migration_ledger(filename, checksum, applied_by) VALUES
      ${ORDER.map((name) => `('${name}', repeat('0', 64), 'ci')`).join(",")} ON CONFLICT (filename) DO NOTHING;`);
    record();

    const kept = audit();
    assert.deepEqual([grants(kept.missing), kept.open], [[], []], kept.text.slice(-3000));
    // Nothing that a REVOKE took back is there all the same: no later grant was overlooked.
    assert.doesNotMatch(kept.text, /AND STILL THERE/);
    assert.match(kept.text, /table grant\(s\) of older migrations are no longer promised/);

    // CONTROL: a grant that the chain still promises.
    exec("REVOKE INSERT ON public.recommendations FROM service_role; REVOKE SELECT ON public.creator_rule_versions FROM service_role;");
    const gone = audit();
    assert.deepEqual(grants(gone.missing), ["2920 grant select on creator_rule_versions to service_role", "3376 grant insert on recommendations to service_role"]);
    assert.equal(gone.status, 1);
    exec("GRANT INSERT ON public.recommendations TO service_role; GRANT SELECT ON public.creator_rule_versions TO service_role;");

    // What 4383 does where it runs beside the four files. A grant on one column counts too.
    exec(`GRANT SELECT ON public.discovery_shadow_serves, public.recommendations TO service_role;
      GRANT INSERT ON public.creator_rule_versions TO service_role; GRANT SELECT (id) ON public.discovery_admin_audit_events TO service_role;`);
    const open = audit();
    assert.deepEqual(open.open, ["SELECT on public.discovery_admin_audit_events", "SELECT on public.recommendations", "SELECT on public.discovery_shadow_serves", "INSERT on public.creator_rule_versions"]);
    assert.equal(open.status, 1);
    exec(`REVOKE SELECT ON public.discovery_shadow_serves, public.recommendations, public.discovery_admin_audit_events FROM service_role;
      REVOKE SELECT (id) ON public.discovery_admin_audit_events FROM service_role; REVOKE INSERT ON public.creator_rule_versions FROM service_role;`);

    // CONTROL: without the receipts of the four files the older promises stand.
    exec(`DELETE FROM public.schema_migration_ledger WHERE filename IN (${LIMITS.map((f) => `'${f}'`).join(",")});`);
    const release = audit();
    assert.deepEqual(grants(release.missing), [
      "2092 grant select on discovery_shadow_serves to service_role",
      "2093 grant select on discovery_shadow_serves to service_role",
      "2920 grant insert on creator_rule_versions to service_role",
      "3376 grant select on recommendations to service_role",
      "3486 grant select on discovery_admin_audit_events to service_role",
    ]);
    assert.deepEqual(release.open, []);

    record();
    const again = audit();
    assert.deepEqual([grants(again.missing), again.open], [[], []], "everything is as it was");
  }));
});
