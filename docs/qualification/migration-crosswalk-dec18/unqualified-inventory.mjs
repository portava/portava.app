// Files of this tree that no approval and no crosswalk rehearsal covers. This is a source inventory
// only. Never pass it to the planner as an approved or qualified plan, or infer a rollback result from it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checksumOf, classifyMigration, MIGRATIONS_DIR } from '../../../scripts/src/apply-migrations.ts';

const text = readFileSync(new URL('jan02-retention-unqualified.json', import.meta.url), 'utf8');
assert.equal(checksumOf(text), 'ff32ccaad1d29380a74231a9f32a1688b84b70c01d4101ab83f14b948ef2f050', 'Unqualified migration inventory SHA-256');
export const unqualified = JSON.parse(text).files;
export const heldNames = unqualified.map((row) => row.migration);
assert.deepEqual(heldNames, ['4508_notification_shared_allowance.sql', '4509_retention_task_report.sql']);

// The plan job has a sparse checkout without the rollback scripts. Both forward files are checked in
// every job, and their reversals in the inventory test of crosswalk.test.mjs.
for (const { migration, sha256 } of unqualified) {
  const sql = readFileSync(join(MIGRATIONS_DIR, migration), 'utf8');
  assert.equal(checksumOf(sql), sha256, migration);
  assert.equal(classifyMigration(sql, migration).kind, 'unwrapped', migration);
}
