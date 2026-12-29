// Use the current approved file list for both engines. The original 83 rows retain their own rollback evidence.
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evidenceFile } from './evidence-rows.mjs';
import { approvedPlan, qualificationPlan, reconciledPlan, recordedPlan, verifyReleasePlan } from './verify-release-plan.mjs';

function fixture(server = '17.0', plan = approvedPlan) {
  const pending = plan.trim().split('\n').slice(1).map(line => line.split(',')[1]);
  const name = plan === recordedPlan ? 'rollback-through-4406.csv' :
    plan === approvedPlan ? 'rollback-through-4484.csv' : 'rollback.csv';
  const path = new URL('evidence/' + evidenceFile('rollback.csv', server).replace('rollback.csv', name), import.meta.url);
  const steps = readFileSync(path, 'utf8').trimEnd().split('\n').slice(1).map(line => {
    const [, file, rollback, outcome, left, retained, drops] = line.split(',');
    return { file, rollback, outcome, left: Number(left), receiptKept: retained === 'yes', drops };
  });
  const stage = { stage: '3-release', pending, applied: pending.length, trialFeeRule: 'off' };
  return [{ arm: 'shared-ci', server, completed: true, stages: [stage] }, { steps }];
}

for (const major of [16, 17]) {
  test('approved files match the planner and recorded rollback on PG' + major, () => {
    verifyReleasePlan(...fixture(major + '.0'));
  });
}

test('refuses a changed migration digest or transaction shape', () => {
  for (const changed of [approvedPlan.replace(/,[a-f0-9]{64},/, ',bad,'), approvedPlan.replace(',unwrapped,', ',bare,')]) {
    assert.throws(() => verifyReleasePlan(...fixture(), changed), /SHA-256|shape/);
  }
});

test('requires the complete ordered batch and the disabled trial fee rule', () => {
  const [run, report] = fixture();
  const stage = run.stages[0];
  for (const change of [{ applied: 135 }, { pending: stage.pending.slice(1) },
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

test('the owner decision covers the current 4395 through 4484 and leaves inventory unread', () => {
  assert.equal(createHash('sha256').update(approvedPlan).digest('hex'),
    '6adf9ff97d7f20167c124ee5fd1be66ebc0fbab4dff5c5a42ee3b8c991bba555');
  assert.notEqual(approvedPlan, qualificationPlan);
  const rows = approvedPlan.trimEnd().split('\n').slice(1).map(line => line.split(','));
  assert.equal(rows.length, 136);
  assert.equal(rows[74][1], '4395_trail_payment_cancellation.sql');
  assert.equal(rows[74][2], 'dfa4f749da37ab70317ed44824b1930185dfe0280f94943422e6b17d59ee2de0');
  assert.equal(rows.at(-1)[2], 'bf5fdcc1b2501b5355d12c8d3a88849124deb67d85451079067fd6935d7f8fd7');
  assert.equal(rows[131][2], 'ca7043f5bea74c01cdbf16bbeb5050ab95a987e78d7421668298b20adc0dd76b');
  assert.ok(rows.every(row => row[4] === 'not read'));
  for (const invalid of [recordedPlan, reconciledPlan, qualificationPlan, approvedPlan.replace('not read', '0')]) {
    assert.throws(() => verifyReleasePlan(...fixture(), invalid), /Approved file list SHA-256/);
  }
  for (const major of [16, 17]) {
    assert.throws(() => verifyReleasePlan(...fixture(major + '.0', recordedPlan)), assert.AssertionError);
  }
});

test('a successful 143-file rehearsal is outside the 136-file release approval', () => {
  for (const server of ['16.0', '17.0']) {
    const current = fixture(server, qualificationPlan);
    assert.equal(current[0].stages[0].applied, 143);
    assert.throws(() => verifyReleasePlan(...current), assert.AssertionError);
    assert.throws(() => verifyReleasePlan(...current, qualificationPlan), /Approved file list SHA-256/);
  }
});
