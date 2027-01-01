// Check a completed local rehearsal against the approved file list and the independent
// qualification record. Neither check reads a live inventory or authorizes a deployment.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { classifyMigration } from '../../../scripts/src/apply-migrations.ts';
import { migrationContracts } from '../../../artifacts/api-server/src/lib/capability/v2MigrationContracts.ts';

const header = 'position,migration,sha256,shape,missing_claims,rollback_file,replay_rollback_result,receipt_retained,catalog_pg16,catalog_pg17,drops';
const here = import.meta.url;
export const serverBehavior = JSON.parse(readFileSync(new URL('server-behavior.json', here), 'utf8'));
export const recordedPlan = readFileSync(new URL('dec21-plan.csv', here), 'utf8');

// Keep the prior batches as immutable history. The December 21 record contains historical claims.
export const earlierQualification = readFileSync(new URL('dec28-qualification.csv', here), 'utf8');
export const combinedPlan = readFileSync(new URL('dec28-combined.csv', here), 'utf8');
export const reconciledPlan = readFileSync(new URL('dec28-reconciled.csv', here), 'utf8');
export const through4475 = readFileSync(new URL('dec28-through-4475.csv', here), 'utf8');
export const through4484 = readFileSync(new URL('dec28-through-4484.csv', here), 'utf8');
export const before4485 = readFileSync(new URL('dec29-through-4492.csv', here), 'utf8');
export const with4485 = readFileSync(new URL('dec29-with-4485.csv', here), 'utf8');
export const through4496 = readFileSync(new URL('dec29-through-4496.csv', here), 'utf8');
// What the last local rehearsal covered: the approved 160 files and, without an approval, 4466 and 4505.
export const qualificationPlan = readFileSync(new URL('jan01-local-4505.csv', here), 'utf8');
const pin = '7050278d60637228f2158501cb7b43ecb3477a54763f7e34f8dca4d3b8ddcd6c';

// December 31 approval covers exactly 160 files. No deployment or target permission is encoded here.
// Keep approval pinned separately so refreshing a qualification cannot approve its successor.
export const approvedPlan = readFileSync(new URL('dec29-local-4501.csv', here), 'utf8');
const approvedPin = '4734ba059a3999302042abaa3fc3d1db4cc5e30ebea7b4409ac3dffc9f8d6034';

// The local 162-file replay is separate from file-list approval. Passing this check grants no target access.
export const localCandidate = readFileSync(new URL('jan01-local-4505.csv', here), 'utf8');
export function verifyLocalCandidate(run, rollback, plan = localCandidate) {
  assert.equal(createHash('sha256').update(plan).digest('hex'), pin, 'Local candidate SHA-256');
  verifyPlan(run, rollback, plan, 162);
}

export function verifyReleasePlan(run, rollback, plan = approvedPlan) {
  assert.equal(createHash('sha256').update(plan).digest('hex'), approvedPin, 'Approved file list SHA-256');
  verifyPlan(run, rollback, plan, 160);
}

export function verifyQualificationPlan(run, rollback, plan = qualificationPlan) {
  assert.equal(createHash('sha256').update(plan).digest('hex'), pin, 'Qualification plan SHA-256');
  for (const line of plan.trimEnd().split('\n').slice(1)) assert.equal(line.split(',')[4], 'not read', 'No live inventory in disposable qualification');
  verifyPlan(run, rollback, plan, 162);
}

// All three plans start with the same two earlier replay stages. Use the pinned
// receipts, not a numeric cut-off that would admit an unlisted older file.
const prerequisite = new Map([...readFileSync(new URL('verify-target.sql', here), 'utf8')
  .matchAll(/^  \('(?:PR 827|release 4200-4317)','(\w+\.sql)','([a-f0-9]{64})'\)/gm)]
  .map(([, file, digest]) => [file, digest]));

export function verifyServerRequirements(plan, contracts = migrationContracts) {
  const name = plan === through4496 ? 'dec29-through-4496.csv' : plan === approvedPlan ? 'dec29-local-4501.csv' : plan === localCandidate ? 'jan01-local-4505.csv' : null;
  assert.ok(name, 'Unknown database version. Select the historical 151, the approved 160 or the local 162 file list.');
  const rows = plan.trimEnd().split('\n').slice(1).map(line => line.split(','));
  const version = name + ' (' + rows.length + ' files)';
  assert.equal(prerequisite.size, 53 + 118, version + ' requires both prerequisite receipt sets in verify-target.sql');
  const receipts = new Map(prerequisite);
  for (const [, file, digest] of rows) receipts.set(file, digest);
  const decision = '4485_rab_application_decision.sql';
  const companion = 'buddy-decision-notices/forward.sql';
  assert.deepEqual(Object.keys(serverBehavior).filter(k => serverBehavior[k].plans.includes(name)), ['original'],
    version + ' must test ' + decision + ' alone. Keep ' + companion + ' in a separate fixture.');
  assert.ok(receipts.has(decision) && serverBehavior.original.extraSql.length === 0 && serverBehavior.original.changeNote === 503,
    version + ' requires the guarded API on original ' + decision + '. Refuse unsafe edits before writing. Do not install ' + companion + '.');
  for (const [file, digest, operations] of contracts) {
    if (!receipts.has(file) || receipts.get(file) !== digest) {
      const reason = receipts.has(file) ? 'checksum differs' : 'outside the ordered plan';
      throw new Error(`${version}: ${file} (${reason}) required by ${operations.join(', ')}. ` +
        'Keep the operation disabled or restore a compatible API. Qualify a new ordered plan before requesting approval.');
    }
  }
}

function verifyPlan(run, rollback, plan, files) {
  verifyServerRequirements(plan);
  const [columns, ...rows] = plan.trimEnd().split(/\r?\n/);
  assert.equal(columns, header);
  assert.equal(rows.length, files);
  assert.equal(run.arm, 'shared-ci');
  assert.equal(run.completed, true);
  const major = Number(run.server.split('.')[0]);
  assert.ok([16, 17].includes(major), 'Missing catalog baseline for this PostgreSQL version');
  const stage = run.stages.at(-1);
  assert.equal(stage.stage, '3-release');
  assert.equal(stage.trialFeeRule, 'off');
  const ordered = rows.map(row => row.split(',')[1]);
  const missing = ordered.filter(file => !stage.pending.includes(file));
  const extra = stage.pending.filter(file => !ordered.includes(file));
  const mismatch = `${files} files on PG${major} expected. Missing [${missing}], outside the list [${extra}]. Restore the ordered files and rehearse optional SQL separately.`;
  assert.equal(stage.applied, rows.length, mismatch);
  assert.equal(stage.pending.length, rows.length, mismatch);
  assert.equal(new Set(stage.pending).size, rows.length, mismatch);
  assert.equal(rollback.steps.length, rows.length);
  // 4387 is paired with 4362. Reverse position is not a reliable join key.
  const steps = new Map(rollback.steps.map(s => [s.file, s]));
  for (const [i, line] of rows.entries()) {
    // This frozen CSV contains no quoted fields. Reject any new format.
    const fields = line.split(',');
    assert.equal(fields.length, 11);
    const [pos, file, digest, shape, , script, outcome, kept, pg16, pg17, drops] = fields;
    assert.equal(pos, String(i + 1));
    assert.equal(file, stage.pending[i], `Release order at position ${pos}. Expected ${file}, got ${stage.pending[i]}. ${mismatch}`);
    assert.match(file, /^\d{4}_[a-zA-Z0-9_]+\.sql$/);
    assert.ok(!file.startsWith('4383_'), '4383 withheld by D1');
    const sql = readFileSync(new URL('../../../artifacts/api-server/src/migrations/' + file, here));
    assert.equal(createHash('sha256').update(sql).digest('hex'), digest,
      `${file} SHA-256 for ${files} files on PG${major}. Restore the pinned SQL and rerun the rehearsal.`);
    const cls = classifyMigration(sql.toString('utf8'), file);
    assert.notEqual(cls.kind, 'refuse', file);
    assert.equal(cls.kind + (cls.postconditions.trim() ? ' +postconditions' : ''), shape, file + ' shape');
    const step = steps.get(file);
    assert.ok(step, 'No rollback result for ' + file);
    assert.equal(typeof step.receiptKept, 'boolean', file);
    assert.deepEqual(
      [step.rollback, step.outcome.replace(/\s+/g, ' '), step.receiptKept ? 'yes' : 'no', String(step.left), step.drops],
      [script, outcome, kept, major === 16 ? pg16 : pg17, drops],
      file + ' rollback evidence'
    );
  }
}
