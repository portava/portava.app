import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evidenceFile } from './evidence-rows.mjs';
import { combinedPlan, earlierQualification, qualificationPlan, recordedPlan, verifyReleasePlan } from './verify-release-plan.mjs';

function fixture(server = '17.0', plan = qualificationPlan) {
  const pending = plan.trim().split('\n').slice(1).map(line => line.split(',')[1]);
  const filename = plan === recordedPlan ? 'rollback-through-4406.csv' :
    plan === earlierQualification ? 'rollback-through-4462.csv' : 'rollback.csv';
  const path = new URL('evidence/' + evidenceFile('rollback.csv', server).replace('rollback.csv', filename), import.meta.url);
  const steps = readFileSync(path, 'utf8').trimEnd().split('\n').slice(1).map(line => {
    const [, file, rollback, outcome, left, retained, drops] = line.split(',');
    return { file, rollback, outcome, left: Number(left), receiptKept: retained === 'yes', drops };
  });
  const stage = { stage: '3-release', pending, applied: pending.length, trialFeeRule: 'off' };
  return [{ arm: 'shared-ci', server, completed: true, stages: [stage] }, { steps }];
}

for (const major of [16, 17]) {
  test('qualification files match the planner and recorded rollback on PG' + major, () => {
    verifyReleasePlan(...fixture(major + '.0'));
  });
}

test('refuses a changed migration digest or transaction shape', () => {
  for (const changed of [qualificationPlan.replace(/,[a-f0-9]{64},/, ',bad,'), qualificationPlan.replace(',unwrapped,', ',bare,')]) {
    assert.throws(() => verifyReleasePlan(...fixture(), changed), /SHA-256|shape/);
  }
});

test('requires the complete ordered batch and the disabled trial fee rule', () => {
  const [run, report] = fixture();
  const stage = run.stages[0];
  for (const change of [{ applied: 83 }, { pending: stage.pending.slice(1) },
    { pending: stage.pending.toReversed() }, { trialFeeRule: 'on' }]) {
    assert.throws(() => verifyReleasePlan({ ...run, stages: [{ ...stage, ...change }] }, report), assert.AssertionError);
  }
});

test('detects lost receipt evidence, duplicated results and a suppressed rollback refusal', () => {
  const [run, report] = fixture();
  const refusal = report.steps.find(s => s.file.startsWith('4394_'));
  for (const change of [{ receiptKept: false }, { outcome: 'ran' }, { file: report.steps[0].file }]) {
    const steps = report.steps.map(s => s === refusal ? { ...s, ...change } : s);
    assert.throws(() => verifyReleasePlan(run, { steps }), /4394/);
  }
});

test('preserves the December 21 order, historical digests and both original rollback records', () => {
  assert.equal(createHash('sha256').update(recordedPlan).digest('hex'),
    'eca2f6cc26b1e82815284cef67dbaf1001d658775632b5c4c7174352d5c2df87');
  const rows = text => text.trimEnd().split('\n').slice(1).map(line => line.split(','));
  const original = rows(recordedPlan);
  const current = rows(qualificationPlan);
  assert.equal(original.length, 83);
  assert.deepEqual(original.map(r => r[1]), current.slice(0, 83).map(r => r[1]));
  assert.deepEqual(original.filter((r, i) => r[2] !== current[i][2]).map(r => r[1]),
    ['4395_trail_payment_cancellation.sql']);
  for (const major of [16, 17]) {
    const [, report] = fixture(major + '.0', recordedPlan);
    const byFile = new Map(report.steps.map(s => [s.file, s]));
    assert.equal(byFile.size, original.length);
    for (const [, file, , , , rollback, outcome, receipt, pg16, pg17, drops] of original) {
      assert.deepEqual(byFile.get(file), { file, rollback, outcome, receiptKept: receipt === 'yes',
        left: Number(major === 16 ? pg16 : pg17), drops });
    }
  }
});

test('rejects historical batches, unsupported servers, missing runs and invented live counts', () => {
  assert.throws(() => verifyReleasePlan(...fixture('17.0', recordedPlan)), assert.AssertionError);
  assert.throws(() => verifyReleasePlan(...fixture(), qualificationPlan.replace('not read', '0')), /SHA-256/);
  const [run, report] = fixture();
  for (const change of [{ completed: false }, { arm: 'release' }, { server: '18.0' }]) {
    assert.throws(() => verifyReleasePlan({ ...run, ...change }, report), assert.AssertionError);
  }
});

test('the combined batch retains all 123 earlier inputs and rejects the previous qualification', () => {
  assert.equal(createHash('sha256').update(earlierQualification).digest('hex'),
    'c1fb0a6900c21282d38d454d38db31c5cb3a31e6eea0436cf6d9c72331bbbf7b');
  const inputs = plan => plan.trimEnd().split('\n').slice(1).map(line => line.split(',').slice(0, 5));
  const current = inputs(qualificationPlan);
  assert.deepEqual(current.slice(0, 123), inputs(earlierQualification));
  assert.deepEqual(current.slice(123).map(r => r[1].slice(0, 4)), ['4467', '4468', '4469', '4470', '4471', '4472']);
  for (const major of [16, 17]) {
    const historical = fixture(major + '.0', earlierQualification);
    assert.throws(() => verifyReleasePlan(...historical, earlierQualification), /SHA-256/);
    assert.throws(() => verifyReleasePlan(...historical), assert.AssertionError);
    const rows = new Map(historical[1].steps.map(s => [s.file, s]));
    assert.equal(rows.size, 123);
    for (const line of earlierQualification.trimEnd().split('\n').slice(1)) {
      const [, file, , , , rollback, outcome, receipt, pg16, pg17, drops] = line.split(',');
      assert.deepEqual(rows.get(file), { file, rollback, outcome, receiptKept: receipt === 'yes',
        left: Number(major === 16 ? pg16 : pg17), drops });
    }
  }
});

test('the reconciled batch changes only the three reviewed digests and rejects the old plan', () => {
  assert.equal(createHash('sha256').update(combinedPlan).digest('hex'),
    '8f90cc676c11b913941bf79881dc826ff8f64db75d0b8d5a299c941cd0f38e5a');
  const before = combinedPlan.trimEnd().split('\n');
  const after = qualificationPlan.trimEnd().split('\n');
  assert.equal(before.length, after.length);
  const changed = [];
  for (let i = 0; i < after.length; i++) {
    if (before[i] === after[i]) continue;
    const oldRow = before[i].split(',');
    const row = after[i].split(',');
    changed.push(row[1].slice(0, 4));
    row[2] = oldRow[2];
    assert.deepEqual(row, oldRow);
  }
  assert.deepEqual(changed, ['4468', '4469', '4470']);
  for (const major of [16, 17]) {
    assert.throws(() => verifyReleasePlan(...fixture(major + '.0'), combinedPlan), /SHA-256/);
  }
});
