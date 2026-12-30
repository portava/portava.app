// Compare a plan with a completed disposable shared-ci run.
//   verifyReleasePlan        dec21-plan.csv, the only plan that the owner approved. It fails while a file differs from
//                            it, and that stays visible until the owner decides.
//   verifyQualificationPlan  dec28-reconciled.csv, the local record of today's files. Passing it approves nothing.
// The separate live inventory owns missing_claims. Never infer it from fixtures.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { classifyMigration } from '../../../scripts/src/apply-migrations.ts';

const header = 'position,migration,sha256,shape,missing_claims,rollback_file,replay_rollback_result,receipt_retained,catalog_pg16,catalog_pg17,drops';
const here = import.meta.url;
export const recordedPlan = readFileSync(new URL('dec21-plan.csv', here), 'utf8');

// These describe disposable local runs only. A live run still requires its own inventory and approval.
export const earlierQualification = readFileSync(new URL('dec28-qualification.csv', here), 'utf8');
export const combinedPlan = readFileSync(new URL('dec28-combined.csv', here), 'utf8');
export const qualificationPlan = readFileSync(new URL('dec28-reconciled.csv', here), 'utf8');
/** The same record as it was through 4472, with 129 files. History: today's files are not held to it. */
export const planThrough4472 = readFileSync(new URL('dec28-reconciled-through-4472.csv', here), 'utf8');
const pin = 'e1e5e81ee102ceaf4ee2111c09fe8142376054144ca3a106119ad533c45d6a92';

export function verifyReleasePlan(run, rollback, plan = recordedPlan) {
  verifyPlan(run, rollback, plan, 83);
}

export function verifyQualificationPlan(run, rollback, plan = qualificationPlan) {
  assert.equal(createHash('sha256').update(plan).digest('hex'), pin, 'Qualification plan SHA-256');
  for (const line of plan.trimEnd().split('\n').slice(1)) assert.equal(line.split(',')[4], 'not read', 'No live inventory in disposable qualification');
  verifyPlan(run, rollback, plan, 147);
}

function verifyPlan(run, rollback, plan, files) {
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
  assert.equal(stage.applied, rows.length);
  assert.equal(stage.pending.length, rows.length);
  assert.equal(new Set(stage.pending).size, rows.length);
  assert.equal(rollback.steps.length, rows.length);
  // 4387 is paired with 4362. Reverse position is not a reliable join key.
  const steps = new Map(rollback.steps.map(s => [s.file, s]));
  for (const [i, line] of rows.entries()) {
    // This frozen CSV contains no quoted fields. Reject any new format.
    const fields = line.split(',');
    assert.equal(fields.length, 11);
    const [pos, file, digest, shape, , script, outcome, kept, pg16, pg17, drops] = fields;
    assert.equal(pos, String(i + 1));
    assert.equal(file, stage.pending[i], 'Release order at position ' + pos);
    assert.match(file, /^\d{4}_[a-zA-Z0-9_]+\.sql$/);
    assert.ok(!file.startsWith('4383_'), '4383 withheld by D1');
    const sql = readFileSync(new URL('../../../artifacts/api-server/src/migrations/' + file, here));
    assert.equal(createHash('sha256').update(sql).digest('hex'), digest, file + ' SHA-256');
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
