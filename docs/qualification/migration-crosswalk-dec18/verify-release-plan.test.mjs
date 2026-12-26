import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evidenceFile } from './evidence-rows.mjs';
import { recordedPlan, verifyReleasePlan } from './verify-release-plan.mjs';

function fixture(server = '17.0') {
  const pending = recordedPlan.trim().split('\n').slice(1).map(line => line.split(',')[1]);
  const path = new URL('evidence/' + evidenceFile('rollback.csv', server), import.meta.url);
  const steps = readFileSync(path, 'utf8').trimEnd().split('\n').slice(1).map(line => {
    const [, file, rollback, outcome, left, retained, drops] = line.split(',');
    return { file, rollback, outcome, left: Number(left), receiptKept: retained === 'yes', drops };
  });
  const stage = { stage: '3-release', pending, applied: pending.length, trialFeeRule: 'off' };
  const restore = { receiptsSame: true, facts: 0, tables: 0, receipts: 1072, tablesCompared: 36, factsCompared: 1 };
  return [{ arm: 'shared-ci', server, completed: true, stages: [stage] }, { steps, restore }];
}

for (const major of [16, 17]) {
  test('pinned files match the planner and recorded rollback on PG' + major, () => {
    verifyReleasePlan(...fixture(major + '.0'));
  });
}

test('refuses a changed migration digest or transaction shape', () => {
  for (const changed of [recordedPlan.replace(/,[a-f0-9]{64},/, ',bad,'), recordedPlan.replace(',unwrapped,', ',bare,')]) {
    assert.throws(() => verifyReleasePlan(...fixture(), changed), /SHA-256|shape/);
  }
});

test('requires the complete ordered batch and the disabled trial fee rule', () => {
  const [run, report] = fixture();
  const stage = run.stages[0];
  for (const change of [{ applied: stage.applied - 1 }, { pending: stage.pending.slice(1) },
    { pending: stage.pending.toReversed() }, { trialFeeRule: 'on' }]) {
    assert.throws(() => verifyReleasePlan({ ...run, stages: [{ ...stage, ...change }] }, report), assert.AssertionError);
  }
});

test('detects lost receipt evidence, duplicated results and a suppressed rollback refusal', () => {
  const [run, report] = fixture();
  const refusal = report.steps.find(s => s.file.startsWith('4394_'));
  for (const change of [{ receiptKept: false }, { outcome: 'ran' }, { file: report.steps[0].file }]) {
    const steps = report.steps.map(s => s === refusal ? { ...s, ...change } : s);
    assert.throws(() => verifyReleasePlan(run, { ...report, steps }), /4394|Duplicate rollback/);
  }
});

test('requires an exact restore as well as the rollback outcomes', () => {
  const [run, report] = fixture();
  for (const edit of [{ facts: 1 }, { tables: 1 }, { receiptsSame: false }, { receipts: 0 }, { factsCompared: 0 }]) {
    assert.throws(() => verifyReleasePlan(run, { ...report, restore: { ...report.restore, ...edit } }), /Backup restore/);
  }
});
