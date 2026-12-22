import { test } from "node:test";
import assert from "node:assert/strict";
import { backupSummary } from "./ci-backup-summary.mjs";

test("only the latest completed recovery point is reported, without identifiers", () => {
  const item = (day, status, physical) => ({ id: "private", inserted_at: "2026-12-" + day + "T08:00:00Z", status, is_physical_backup: physical });
  const report = backupSummary({pitr_enabled:true, backups:[
    item(20,"COMPLETED",true), item(21,"FAILED",false), item(18,"COMPLETED",false),
  ]});
  assert.match(report,/Completed backups: 2/);
  assert.match(report,/2026-12-20T08:00:00.000Z \(physical\)/);
  assert.match(report,/recovery: enabled/);
  assert.doesNotMatch(report,/private|2026-12-21/);
  assert.match(report,/Restore unverified/);
});

test("empty or malformed inventories cannot establish recovery", () => {
  assert.match(backupSummary({backups:[]}), /none listed/);
  assert.throws(() => backupSummary({}), /Missing/);
  assert.throws(() => backupSummary({backups:[{status:"COMPLETED",inserted_at:"bad"}]}),/timestamp/);
});
