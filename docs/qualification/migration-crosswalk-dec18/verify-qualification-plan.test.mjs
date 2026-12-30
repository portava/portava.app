// dec28-reconciled.csv, the local qualification of today's files. Nobody has approved it as a release plan:
// verify-release-plan.test.mjs holds the files to the one plan that the owner approved.
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { evidenceFile } from './evidence-rows.mjs';
import { proposePlan } from './propose-plan.mjs';
import { combinedPlan, earlierQualification, planThrough4472, qualificationPlan, recordedPlan, verifyQualificationPlan } from './verify-release-plan.mjs';

function fixture(server = '17.0', plan = qualificationPlan) {
  const pending = plan.trim().split('\n').slice(1).map(line => line.split(',')[1]);
  const filename = plan === recordedPlan ? 'rollback-through-4406.csv' :
    plan === earlierQualification ? 'rollback-through-4462.csv' :
    plan === planThrough4472 ? 'rollback-through-4472.csv' : 'rollback.csv';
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
    verifyQualificationPlan(...fixture(major + '.0'));
  });
}

test('refuses a changed migration digest or transaction shape', () => {
  for (const changed of [qualificationPlan.replace(/,[a-f0-9]{64},/, ',bad,'), qualificationPlan.replace(',unwrapped,', ',bare,')]) {
    assert.throws(() => verifyQualificationPlan(...fixture(), changed), /SHA-256|shape/);
  }
});

test('requires the complete ordered batch and the disabled trial fee rule', () => {
  const [run, report] = fixture();
  const stage = run.stages[0];
  for (const change of [{ applied: 83 }, { pending: stage.pending.slice(1) },
    { pending: stage.pending.toReversed() }, { trialFeeRule: 'on' }]) {
    assert.throws(() => verifyQualificationPlan({ ...run, stages: [{ ...stage, ...change }] }, report), assert.AssertionError);
  }
});

test('detects lost receipt evidence, duplicated results and a suppressed rollback refusal', () => {
  const [run, report] = fixture();
  const refusal = report.steps.find(s => s.file.startsWith('4394_'));
  for (const change of [{ receiptKept: false }, { outcome: 'ran' }, { file: report.steps[0].file }]) {
    const steps = report.steps.map(s => s === refusal ? { ...s, ...change } : s);
    assert.throws(() => verifyQualificationPlan(run, { steps }), /4394/);
  }
});

test('rejects historical batches, unsupported servers, missing runs and invented live counts', () => {
  assert.throws(() => verifyQualificationPlan(...fixture('17.0', recordedPlan)), assert.AssertionError);
  assert.throws(() => verifyQualificationPlan(...fixture(), qualificationPlan.replace('not read', '0')), /SHA-256/);
  const [run, report] = fixture();
  for (const change of [{ completed: false }, { arm: 'release' }, { server: '18.0' }]) {
    assert.throws(() => verifyQualificationPlan({ ...run, ...change }, report), assert.AssertionError);
  }
});

test('the combined batch retains all 123 earlier inputs and rejects the previous qualification', () => {
  assert.equal(createHash('sha256').update(earlierQualification).digest('hex'),
    'c1fb0a6900c21282d38d454d38db31c5cb3a31e6eea0436cf6d9c72331bbbf7b');
  const inputs = plan => plan.trimEnd().split('\n').slice(1).map(line => line.split(',').slice(0, 5));
  const current = inputs(qualificationPlan);
  assert.deepEqual(current.slice(0, 123), inputs(earlierQualification));
  assert.deepEqual(current.slice(123).map(r => r[1].slice(0, 4)), ['4467', '4468', '4469', '4470', '4471', '4472', '4473', '4474', '4475', '4476', '4477', '4478', '4479', '4480', '4481', '4482', '4483', '4484', '4485', '4486', '4487', '4488', '4490', '4492']);
  for (const major of [16, 17]) {
    const historical = fixture(major + '.0', earlierQualification);
    assert.throws(() => verifyQualificationPlan(...historical, earlierQualification), /SHA-256/);
    assert.throws(() => verifyQualificationPlan(...historical), assert.AssertionError);
    const rows = new Map(historical[1].steps.map(s => [s.file, s]));
    assert.equal(rows.size, 123);
    for (const line of earlierQualification.trimEnd().split('\n').slice(1)) {
      const [, file, , , , rollback, outcome, receipt, pg16, pg17, drops] = line.split(',');
      assert.deepEqual(rows.get(file), { file, rollback, outcome, receiptKept: receipt === 'yes',
        left: Number(major === 16 ? pg16 : pg17), drops });
    }
  }
});

const firstReconciliation = readFileSync(new URL('dec28-reconciled-first.csv', import.meta.url), 'utf8');

/** The files whose text changed since the earlier list, and those that joined after its last row. No row may go or move. */
function changedDigests(previous, current) {
  const before = previous.trimEnd().split('\n');
  const after = current.trimEnd().split('\n');
  assert.ok(before.length <= after.length);
  const changed = [];
  for (let i = 0; i < after.length; i++) {
    if (before[i] === after[i]) continue;
    if (i >= before.length) { changed.push(after[i].split(',')[1].slice(0, 4)); continue; }
    const oldRow = before[i].split(',');
    const row = after[i].split(',');
    changed.push(row[1].slice(0, 4));
    row[2] = oldRow[2];
    assert.deepEqual(row, oldRow);
  }
  return changed;
}

test('retain the first reconciliation and refuse its receipts for the subsequent repairs', () => {
  assert.equal(createHash('sha256').update(combinedPlan).digest('hex'),
    '8f90cc676c11b913941bf79881dc826ff8f64db75d0b8d5a299c941cd0f38e5a');
  assert.equal(createHash('sha256').update(firstReconciliation).digest('hex'),
    '65845e64d40af3ed8cc68c46665998be4c0f9ee5f06f20ab0ed4a37965093db2');
  assert.deepEqual(changedDigests(combinedPlan, firstReconciliation), ['4468', '4469', '4470']);
  assert.deepEqual(changedDigests(firstReconciliation, planThrough4472), ['4467', '4468', '4469', '4470', '4472']);
  assert.deepEqual(changedDigests(firstReconciliation, qualificationPlan), ['4467', '4468', '4469', '4470', '4471', '4472', '4473', '4474', '4475', '4476', '4477', '4478', '4479', '4480', '4481', '4482', '4483', '4484', '4485', '4486', '4487', '4488', '4490', '4492']);
  for (const major of [16, 17]) {
    assert.throws(() => verifyQualificationPlan(...fixture(major + '.0'), firstReconciliation), /SHA-256/);
    assert.throws(() => verifyQualificationPlan(...fixture(major + '.0'), combinedPlan), /SHA-256/);
  }
});

// The record of 129 files keeps its own rows, rehearsal and rollback pins.
test('the record through 4472 stays as it was recorded, and today\'s files are not held to it', () => {
  const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
  const digest = (text) => createHash('sha256').update(text).digest('hex');
  assert.equal(digest(planThrough4472), '1309019268921ca907a99987d322b2f462bab2e8062fd4400d32196d9c5ff18f');
  assert.equal(digest(read('dec28-reconciled-through-4472-rehearsal.jsonl')), '824641306f1d6dc7cddf115620966b811fc6a81e9240ba433d299039ff14d52c');
  assert.equal(digest(read('../reliability-dec28/rollback-through-4472.sha256')), '40352f92b04a6b3fd2c498e36be0cdfc51943bb2e55949501a3998fd0d9b858f');
  const rows = planThrough4472.trimEnd().split('\n').slice(1).map(line => line.split(','));
  assert.equal(rows.length, 129);
  // Of these files only 4467 and 4471 have a newer text. Order, shape, script and result of the other rows are the same.
  assert.deepEqual(changedDigests(planThrough4472, qualificationPlan).filter((n) => n <= '4472'), ['4467', '4471']);
  for (const major of [16, 17]) {
    const [run, report] = fixture(major + '.0', planThrough4472);
    const steps = new Map(report.steps.map(s => [s.file, s]));
    assert.equal(steps.size, 129);
    for (const [, file, , , , rollback, outcome, receipt, pg16, pg17, drops] of rows) {
      assert.deepEqual(steps.get(file), { file, rollback, outcome, receiptKept: receipt === 'yes', left: Number(major === 16 ? pg16 : pg17), drops });
    }
    assert.throws(() => verifyQualificationPlan(run, report, planThrough4472), /SHA-256/);
    assert.throws(() => verifyQualificationPlan(run, report), assert.AssertionError);
  }
});

test('the qualification covers every release file from 4407 on, after the files of both earlier lists', () => {
  const later = readdirSync(new URL('../../../artifacts/api-server/src/migrations/', import.meta.url)).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f >= '4407').sort();
  const current = qualificationPlan.trimEnd().split('\n').slice(1).map(line => line.split(',')[1]);
  assert.deepEqual(current.filter((f) => f >= '4407'), later);
  const proposed = readFileSync(new URL('dec27-plan-proposal.csv', import.meta.url), 'utf8').trimEnd().split('\n').slice(1).map(line => line.split(',')[2]);
  assert.deepEqual(current.slice(0, proposed.length), proposed);
  assert.deepEqual(proposePlan(current).trimEnd().split('\n').map(row => row.slice(row.indexOf(',') + 1)),
    qualificationPlan.trimEnd().split('\n'));
});
