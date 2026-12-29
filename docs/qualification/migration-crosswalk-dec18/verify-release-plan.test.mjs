// Use the current approved file list for both engines. The original 83 rows retain their own rollback evidence.
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evidenceFile } from './evidence-rows.mjs';
import { approvedPlan, before4485, with4485, qualificationPlan, reconciledPlan, recordedPlan, through4484, verifyReleasePlan } from './verify-release-plan.mjs';

function fixture(server = '17.0', plan = approvedPlan) {
  const pending = plan.trim().split('\n').slice(1).map(line => line.split(',')[1]);
  const name = plan === recordedPlan ? 'rollback-through-4406.csv' :
    plan === through4484 ? 'rollback-through-4484.csv' :
    plan === before4485 ? 'rollback-approved-143.csv' :
    plan === with4485 ? 'rollback-approved-144.csv' : 'rollback.csv';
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
  for (const change of [{ applied: 150 }, { pending: stage.pending.slice(1) },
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

test('the previous 144-file approval retains its original digest, order and receipts', () => {
  assert.equal(createHash('sha256').update(with4485).digest('hex'),
    '4279c72076706aeb29a6f0bdb3b5046a4b771b64bfa441a8ce1a223109fc3657');
  const rows = with4485.trimEnd().split('\n').slice(1).map(line => line.split(','));
  assert.equal(rows.length, 144);
  assert.deepEqual(rows.slice(-4).map(r => r[1].slice(0, 4)), ['4484', '4485', '4491', '4492']);
  assert.deepEqual(rows[141].slice(0, 3), ['142', '4485_rab_application_decision.sql',
    'c1e3214061461cce1fe0f4668359964de2ec81ba730176890595fe41df246483']);
  assert.equal(rows[74][1], '4395_trail_payment_cancellation.sql');
  assert.equal(rows[74][2], 'dfa4f749da37ab70317ed44824b1930185dfe0280f94943422e6b17d59ee2de0');
  assert.equal(rows[131][2], 'ca7043f5bea74c01cdbf16bbeb5050ab95a987e78d7421668298b20adc0dd76b');
  assert.equal(rows[140][2], 'bf5fdcc1b2501b5355d12c8d3a88849124deb67d85451079067fd6935d7f8fd7');
  assert.equal(rows.at(-1)[1], '4492_rab_booking_change_amounts.sql');
  assert.equal(rows.at(-1)[2], '76e548b6f8ad9caeea4ab96d951b91ddeaa275778a83455910dc1a0647e91fbb');
  assert.ok(rows.every(row => row[4] === 'not read'));
});

test('the December 29 approval covers exactly 151 files through 4496 without a live inventory', () => {
  assert.equal(createHash('sha256').update(approvedPlan).digest('hex'),
    '6a6ca3966ef599cffe68c7371832f623dd70b194c13fa4993593105ece0f244c');
  const rows = approvedPlan.trimEnd().split('\n').slice(1).map(line => line.split(','));
  assert.equal(rows.length, 151);
  assert.deepEqual(rows.slice(123, 126).map(r => r[1].slice(0, 4)), ['4463', '4464', '4465']);
  assert.equal(rows[144][1], '4485_rab_application_decision.sql');
  assert.deepEqual(rows.slice(-4).map(r => r[1].slice(0, 4)), ['4493', '4494', '4495', '4496']);
  assert.ok(rows.every((row, i) => row[0] === String(i + 1) && row[4] === 'not read'));
  for (const invalid of [recordedPlan, reconciledPlan, through4484, before4485, with4485, approvedPlan.replace('not read', '0'),
    approvedPlan.replace('4492_rab', '4493_rab'), approvedPlan + '152,unreviewed.sql\n']) {
    assert.throws(() => verifyReleasePlan(...fixture(), invalid), /Approved file list SHA-256/);
  }
});

test('both recorded 151-file runs pass approval and earlier batches stay historical', () => {
  assert.equal(createHash('sha256').update(through4484).digest('hex'),
    '6adf9ff97d7f20167c124ee5fd1be66ebc0fbab4dff5c5a42ee3b8c991bba555');
  assert.equal(createHash('sha256').update(before4485).digest('hex'),
    '06e80b26d15cf2e4e4a790a6f9f94fd61895c0c03c320b27cab2449f89a779ca');
  assert.equal(through4484.trimEnd().split('\n').length - 1, 136);
  for (const server of ['16.0', '17.0']) {
    const current = fixture(server, approvedPlan);
    assert.equal(current[0].stages[0].applied, 151);
    verifyReleasePlan(...current);
    for (const historical of [recordedPlan, through4484, before4485, with4485]) {
      assert.throws(() => verifyReleasePlan(...fixture(server, historical)), assert.AssertionError);
    }
  }
});

test('approval rejects an expanded rehearsal and a changed 4485 receipt', () => {
  for (const server of ['16.0', '17.0']) {
    const [run, rollback] = fixture(server);
    const stage = run.stages[0];
    const added = '4497_unreviewed.sql';
    stage.pending.push(added);
    stage.applied++;
    assert.throws(() => verifyReleasePlan(run, rollback), { actual: 152, expected: 151 });
    const next = approvedPlan + '152,' + added + '\n';
    assert.throws(() => verifyReleasePlan(run, rollback, next), /Approved file list SHA-256/);

    const [original, report] = fixture(server);
    report.steps.find(step => step.file.startsWith('4485_')).receiptKept = true;
    assert.throws(() => verifyReleasePlan(original, report), /4485/);
  }
});

test('approval accepts the qualified list but rejects the preceding run and renamed Discovery files', () => {
  assert.equal(approvedPlan, qualificationPlan);
  for (const version of ['16.0', '17.0']) {
    const [run, rollback] = fixture(version, qualificationPlan);
    verifyReleasePlan(run, rollback);
    assert.throws(() => verifyReleasePlan(...fixture(version, with4485)), { actual: 144, expected: 151 });
    const stage = run.stages[0];
    stage.pending[147] = stage.pending[147].replace('4493_', '4467_');
    assert.throws(() => verifyReleasePlan(run, rollback), /Release order at position 148/);
  }
});
