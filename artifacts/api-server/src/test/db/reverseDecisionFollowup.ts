import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { currentDatabaseUrl, exec, LOCAL_DB_URL, scalar } from "./localDb.js";
import { pressedPostgresConnection } from "./pressedPostgres.js";

const followups = {
  4499: ["4499_telegraph_host_eligibility.sql", "2026-12-29-4499-telegraph-host-eligibility-rollback.sql"],
  4500: ["4500_private_gem_plan_items.sql", "2026-12-29-4500-private-gem-plan-items-rollback.sql"],
} as const;

/**
 * The local bootstrap runs SQL directly, without the runner's receipts. Only
 * in the suite's own disposable copy, replay the guarded follow-up before
 * recording its digest. Never replace an existing receipt or relax a rollback.
 */
export function reverseDecisionFollowup(copy: string, number: keyof typeof followups): void {
  const allowed = number === 4499 ? ["telegraph_decisions_off_", "telegraph_decisions_update_"]
    : ["event_decisions_old_", "event_decisions_file_"];
  assert.ok(allowed.some(prefix => copy === prefix + process.pid));
  assert.equal(currentDatabaseUrl(), pressedPostgresConnection(LOCAL_DB_URL, copy));
  assert.equal(scalar("SELECT current_database()"), copy);

  const [name, reverse] = followups[number];
  const sql = readFileSync(new URL("../../migrations/" + name, import.meta.url), "utf8");
  const digest = createHash("sha256").update(sql).digest("hex");
  const query = "SELECT checksum FROM public.schema_migration_ledger WHERE filename = '" + name + "'";
  const receipt = scalar(query);
  if (receipt === null) {
    exec(sql);
    exec("INSERT INTO public.schema_migration_ledger (filename, checksum, applied_by) VALUES ('"
      + name + "', '" + digest + "', 'ci')");
  } else {
    assert.equal(receipt, digest, "Unexpected receipt for " + name);
  }
  exec(readFileSync(new URL("../../../../../db/rollback/" + reverse, import.meta.url), "utf8"));
  assert.equal(scalar(query), null, "Rollback retained the receipt for " + name);
}
