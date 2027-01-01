// Local qualification is checked independently from approval. Preserve each earlier set of inputs.
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { evidenceFile } from './evidence-rows.mjs';
import { followupControls } from './verifier-evidence.mjs';
import { proposePlan, recordedRollback } from './propose-plan.mjs';
import { through4496, approvedPlan, localCandidate, verifyLocalCandidate, with4485, before4485, combinedPlan, verifyReleasePlan, earlierQualification, qualificationPlan, reconciledPlan, through4475, through4484, recordedPlan, verifyQualificationPlan } from './verify-release-plan.mjs';

const additions4501 = ['4486', '4487', '4488', '4490', '4497', '4498', '4499', '4500', '4501'];
const additions4505 = ['4466', '4505'];
function fixture(server = '17.0', plan = qualificationPlan) {
  const pending = plan.trim().split('\n').slice(1).map(line => line.split(',')[1]);
  const filename = plan === approvedPlan ? 'rollback-local-160.csv' : plan === localCandidate ? 'rollback-local-162.csv' : plan === recordedPlan ? 'rollback-through-4406.csv' :
    plan === earlierQualification ? 'rollback-through-4462.csv' :
    plan === reconciledPlan ? 'rollback-through-4472.csv' :
    plan === through4475 ? 'rollback-through-4475.csv' :
    plan === through4484 ? 'rollback-through-4484.csv' :
    plan === before4485 ? 'rollback-approved-143.csv' :
    plan === with4485 ? 'rollback-approved-144.csv' :
    plan === through4496 ? 'rollback-through-4496.csv' : 'rollback.csv';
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
  const current = inputs(through4484);
  assert.deepEqual(current.slice(0, 123), inputs(earlierQualification));
  assert.deepEqual(current.slice(123).map(r => r[1].slice(0, 4)), ['4467', '4468', '4469', '4470', '4471', '4472', '4473', '4474', '4475', '4478', '4479', '4481', '4484']);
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

function changedDigests(previous, current) {
  const before = previous.trimEnd().split('\n');
  const after = current.trimEnd().split('\n');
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
  return changed;
}

test('retain the first reconciliation and refuse its receipts for the subsequent repairs', () => {
  assert.equal(createHash('sha256').update(combinedPlan).digest('hex'),
    '8f90cc676c11b913941bf79881dc826ff8f64db75d0b8d5a299c941cd0f38e5a');
  assert.equal(createHash('sha256').update(firstReconciliation).digest('hex'),
    '65845e64d40af3ed8cc68c46665998be4c0f9ee5f06f20ab0ed4a37965093db2');
  assert.deepEqual(changedDigests(combinedPlan, firstReconciliation), ['4468', '4469', '4470']);
  assert.deepEqual(changedDigests(firstReconciliation, reconciledPlan), ['4467', '4468', '4469', '4470', '4472']);
  for (const major of [16, 17]) {
    assert.throws(() => verifyQualificationPlan(...fixture(major + '.0'), firstReconciliation), /SHA-256/);
    assert.throws(() => verifyQualificationPlan(...fixture(major + '.0'), combinedPlan), /SHA-256/);
  }
});

test('the qualification covers every release file from 4407 on, after the files of both earlier lists', () => {
  const later = readdirSync(new URL('../../../artifacts/api-server/src/migrations/', import.meta.url)).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f >= '4407').sort();
  const current = through4496.trimEnd().split('\n').slice(1).map(line => line.split(',')[1]);
  const candidate = localCandidate.trimEnd().split('\n').slice(1).map(line => line.split(',')[1]);
  assert.deepEqual(candidate.filter((f) => f >= '4407'), later);
  assert.deepEqual(candidate.filter(f => current.includes(f)), current);
  assert.deepEqual(candidate.filter(f => !current.includes(f)).map(f => f.slice(0, 4)), [...additions4505, ...additions4501].sort());
  assert.equal(new Set(candidate).size, 162);
  // Without the two later files it is the approved list: the same rows in the same order, apart from the position.
  const inputs = plan => plan.trimEnd().split('\n').slice(1).map(line => line.split(',').slice(1));
  assert.deepEqual(inputs(localCandidate).filter(([f]) => !additions4505.includes(f.slice(0, 4))), inputs(approvedPlan));
  assert.deepEqual(candidate, [...candidate].sort());
  const proposed = readFileSync(new URL('dec27-plan-proposal.csv', import.meta.url), 'utf8').trimEnd().split('\n').slice(1).map(line => line.split(',')[2]);
  assert.deepEqual(current.slice(0, proposed.length), proposed);
  const reversals = [recordedRollback('rollback-through-4496.csv'), recordedRollback('pg17/rollback-through-4496.csv')];
  assert.deepEqual(proposePlan(current, ...reversals).trimEnd().split('\n').map(row => row.slice(row.indexOf(',') + 1)),
    through4496.trimEnd().split('\n'));
});

test('the 130th file adds the memory guard without rewriting any earlier row', () => {
  assert.equal(createHash('sha256').update(reconciledPlan).digest('hex'),
    '1309019268921ca907a99987d322b2f462bab2e8062fd4400d32196d9c5ff18f');
  assert.ok(through4475.startsWith(reconciledPlan));
  assert.match(through4475.slice(reconciledPlan.length), /^130,4475_memory_highlight_story_decisions\.sql,/);
  for (const major of [16, 17]) {
    const old = fixture(major + '.0', reconciledPlan);
    const current = fixture(major + '.0', through4475);
    assert.deepEqual(current[1].steps.slice(1), old[1].steps);
    assert.throws(() => verifyQualificationPlan(...old, reconciledPlan), /SHA-256/);
    assert.throws(() => verifyQualificationPlan(...old), assert.AssertionError);
    assert.deepEqual(current[1].steps[0], {
      file: '4475_memory_highlight_story_decisions.sql',
      rollback: '2026-12-28-4475-memory-highlight-story-decisions-rollback.sql',
      outcome: 'ran', left: 0, receiptKept: false, drops: '',
    });
  }
});

test('six additions leave the previous 130 inputs and rollback outcomes intact on both engines', () => {
  assert.equal(createHash('sha256').update(through4475).digest('hex'),
    'c8cd6ea77dfdc5548b45c56749bd19bd08fbfb40c3389b93e55ea72dc359c762');
  const added = ['4473', '4474', '4478', '4479', '4481', '4484'];
  const original = through4484.trimEnd().split('\n').slice(1)
    .map(line => line.split(',').slice(1)).filter(row => !added.includes(row[0].slice(0, 4)));
  assert.deepEqual(original, through4475.trimEnd().split('\n').slice(1).map(line => line.split(',').slice(1)));
  for (const server of ['16.0', '17.0']) {
    const prior = fixture(server, through4475);
    const current = fixture(server, through4484);
    const isNew = s => added.includes(s.file.slice(0, 4));
    assert.deepEqual(current[1].steps.filter(s => !isNew(s)), prior[1].steps);
    const latest = current[1].steps.filter(isNew);
    assert.deepEqual(latest.map(s => s.file.slice(0, 4)), [...added].reverse());
    assert.ok(latest.every(s => s.outcome === 'ran' && !s.receiptKept && s.left === 0));
    assert.throws(() => verifyQualificationPlan(...prior, through4475), /SHA-256/);
    assert.throws(() => verifyQualificationPlan(...prior), assert.AssertionError);
    assert.throws(() => verifyQualificationPlan(...current), assert.AssertionError);
  }
});

const additions = ['4476', '4477', '4480', '4482', '4483', '4491', '4492'];

test('the seven new migrations preserve historical inputs and reverse in dependency order', () => {
  const rows = text => text.trimEnd().split('\n').slice(1).map(line => line.split(',').slice(1));
  const current = rows(before4485);
  const isNew = file => additions.includes(file.slice(0, 4));
  assert.equal(current.length, 143);
  assert.deepEqual(current.filter(([file]) => isNew(file)).map(([file]) => file.slice(0, 4)), additions);
  assert.deepEqual(current.filter(([file]) => !isNew(file)), rows(through4484));
  for (const server of ['16.0', '17.0']) {
    const prior = fixture(server, through4484);
    const run = fixture(server, before4485);
    const steps = run[1].steps;
    assert.deepEqual(steps.filter(s => !isNew(s.file)), prior[1].steps);
    const latest = steps.filter(s => isNew(s.file));
    assert.deepEqual(latest.map(s => s.file.slice(0, 4)), additions.toReversed());
    assert.ok(latest.every(s => s.outcome === 'ran' && s.left === 0 && !s.receiptKept));
    assert.deepEqual(latest.filter(s => s.drops).map(s => [s.file.slice(0, 4), s.drops]), [
      ['4483', 'column applied_operations'], ['4476', 'column formation_request_id'],
    ]);
    assert.ok(steps.findIndex(s => s.file.startsWith('4492_')) < steps.findIndex(s => s.file.startsWith('4467_')));
    assert.throws(() => verifyQualificationPlan(...prior, through4484), /Qualification plan SHA-256/);
    assert.throws(() => verifyReleasePlan(...run), { actual: 143, expected: 160 });
  }
});

function checkRehearsals(file, total, count, numbers) {
  const records = JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
  assert.deepEqual(records.map(r => r.pg.split('.')[0]), ['16', '17']);
  for (const r of records) {
    assert.deepEqual(r.stages.map(s => [s.stage, s.applied]), [['1-release', 118], ['2-pr827', 53], ['3-release', total]]);
    assert.ok(r.stages.slice(1).every(s => s.trialFeeRule === 'off'));
    assert.equal(r.withheld, '4383_restore_service_grants.sql');
    assert.deepEqual(r.fixtureRefused, []);
    assert.equal(r.followupCount, count);
    assert.deepEqual(r.problems, []);
    assert.deepEqual(Object.keys(r.controls), numbers);
    for (const file of numbers) {
      const [expected] = followupControls.get(file);
      assert.ok(r.controls[file].some(line => line.startsWith('STOP | ' + expected)), file);
    }
    assert.equal(r.baseline, 'RESULT | REVIEW | 0 stop, 2 review');
    assert.equal(r.restored, r.baseline);
  }
}

test('the 143-file rehearsals retain all seven original controls', () => {
  checkRehearsals('dec29-controls-4492.json', 143, 60, additions);
});

test('both 144-file rehearsals detected the missing Buddy decision function and restored the verdict', () => {
  checkRehearsals('dec29-controls-with-4485.json', 144, 61, ['4485']);
});

test('the earlier 144-file list with 4485 at position 142 preserves the 143 earlier inputs and outcomes', () => {
  const file = '4485_rab_application_decision.sql';
  const inputs = text => text.trimEnd().split('\n').slice(1).map(line => line.split(',').slice(1));
  const current = inputs(with4485);
  assert.equal(current.length, 144);
  assert.deepEqual(current.slice(-4).map(([name]) => name.slice(0, 4)), ['4484', '4485', '4491', '4492']);
  assert.deepEqual(current.filter(([name]) => name !== file), inputs(before4485));
  for (const server of ['16.0', '17.0']) {
    const previous = fixture(server, before4485);
    const run = fixture(server, with4485);
    const { steps } = run[1];
    assert.deepEqual(steps.filter(step => step.file !== file), previous[1].steps);
    assert.deepEqual(steps.slice(0, 4).map(s => s.file.slice(0, 4)), ['4492', '4491', '4485', '4484']);
    assert.deepEqual(steps[2], { file, rollback: '2026-12-29-4485-rab-application-decision-rollback.sql',
      outcome: 'ran', left: 0, receiptKept: false, drops: '' });
    assert.throws(() => verifyReleasePlan(...run), { actual: 144, expected: 160 });
    assert.throws(() => verifyQualificationPlan(...run), { actual: 144, expected: 162 });
    assert.throws(() => verifyQualificationPlan(...previous, before4485), /Qualification plan SHA-256/);
    assert.throws(() => verifyReleasePlan(...run, with4485), /Approved file list SHA-256/);
  }
});

const stylesAndDiscovery = ['4463', '4464', '4465', '4493', '4494', '4495', '4496'];

test('the stamp and Discovery controls catch each change and return to the original verdict', () => {
  assert.equal(followupControls.size, 79);
  checkRehearsals('dec29-controls-4496.json', 151, 68, stylesAndDiscovery);
});

test('the 151-file qualification preserves every earlier input, reversal and position relative to its peers', () => {
  const inputs = plan => plan.trimEnd().split('\n').slice(1).map(line => line.split(',').slice(1));
  const current = inputs(through4496);
  const added = file => stylesAndDiscovery.includes(file.slice(0, 4));
  assert.equal(current.length, 151);
  assert.deepEqual(current.filter(([file]) => !added(file)), inputs(with4485));
  assert.deepEqual(current.filter(([file]) => added(file)).map(([file]) => file.slice(0, 4)), stylesAndDiscovery);
  for (const version of ['16.0', '17.0']) {
    const [run, report] = fixture(version);
    verifyQualificationPlan(run, report);
    const [approvedRun, approvedReport] = fixture(version, approvedPlan);
    verifyReleasePlan(approvedRun, approvedReport);
    const historic = fixture(version, through4496);
    assert.throws(() => verifyReleasePlan(...historic), { actual: 151, expected: 160 });
    assert.throws(() => verifyQualificationPlan(...historic), { actual: 151, expected: 162 });
    assert.deepEqual(approvedReport.steps.filter(s => !additions4501.includes(s.file.slice(0, 4))), historic[1].steps);
    assert.deepEqual(report.steps.filter(s => !additions4505.includes(s.file.slice(0, 4))), approvedReport.steps);
    const prior = fixture(version, with4485);
    assert.deepEqual(historic[1].steps.filter(s => !added(s.file)), prior[1].steps);
    const changes = report.steps.filter(s => added(s.file));
    assert.deepEqual(changes.map(s => s.file.slice(0, 4)), stylesAndDiscovery.toReversed());
    assert.ok(changes.every(s => s.outcome === 'ran' && s.left === 0 && !s.receiptKept));
    for (const step of changes) {
      const withReceipt = results => {
        const altered = structuredClone(results);
        altered.steps.find(s => s.file === step.file).receiptKept = true;
        return altered;
      };
      const prefix = new RegExp(step.file.slice(0, 4));
      assert.throws(() => verifyQualificationPlan(run, withReceipt(report)), prefix);
      assert.throws(() => verifyReleasePlan(approvedRun, withReceipt(approvedReport)), prefix);
    }
  }
});

test('all nine additional files are checked on both engines and included in the December 31 approval', () => {
  checkRehearsals('dec29-controls-4501.json', 160, 77, additions4501);
  const proposal = readFileSync(new URL('dec29-proposal-4501.csv', import.meta.url), 'utf8');
  assert.equal(proposal.trimEnd().split('\n').map(l => l.slice(l.indexOf(',') + 1)).join('\n') + '\n', approvedPlan);
  for (const major of ['16.0', '17.0']) {
    const [run, rollback] = fixture(major, approvedPlan);
    verifyReleasePlan(run, rollback);
    for (const number of additions4501) {
      const step = rollback.steps.find(s => s.file.startsWith(number + '_'));
      assert.deepEqual([step.outcome, step.left, step.receiptKept], ['ran', 0, false]);
      step.receiptKept = true;
      assert.throws(() => verifyReleasePlan(run, rollback), new RegExp(number));
      step.receiptKept = false;
    }
  }
});

test('4466 and 4505 are checked on both engines and are on no approved list', () => {
  checkRehearsals('jan01-controls-4505.json', 162, followupControls.size, additions4505);
  const proposal = readFileSync(new URL('jan01-proposal-4505.csv', import.meta.url), 'utf8');
  assert.equal(proposal.trimEnd().split('\n').map(l => l.slice(l.indexOf(',') + 1)).join('\n') + '\n', localCandidate);
  assert.equal(qualificationPlan, localCandidate);
  for (const major of ['16.0', '17.0']) {
    const [run, rollback] = fixture(major, localCandidate);
    verifyLocalCandidate(run, rollback);
    verifyQualificationPlan(run, rollback);
    assert.throws(() => verifyReleasePlan(run, rollback), { actual: 162, expected: 160 });
    assert.throws(() => verifyLocalCandidate(...fixture(major, approvedPlan)), { actual: 160, expected: 162 });
    assert.throws(() => verifyLocalCandidate(run, rollback, approvedPlan), /Local candidate SHA-256/);
    for (const number of [...additions4501, ...additions4505]) {
      const step = rollback.steps.find(s => s.file.startsWith(number + '_'));
      assert.deepEqual([step.outcome, step.left, step.receiptKept], ['ran', 0, false]);
      step.receiptKept = true;
      assert.throws(() => verifyLocalCandidate(run, rollback), new RegExp(number));
      assert.throws(() => verifyQualificationPlan(run, rollback), new RegExp(number));
      step.receiptKept = false;
    }
  }
});

// The replay compares with rollback.csv. It once stayed at 151 files after the list had moved to 160, and only a full replay showed it.
test('the current reversal records are those of the rehearsed list on both engines', () => {
  for (const folder of ['', 'pg17/']) {
    const read = name => readFileSync(new URL('evidence/' + folder + name, import.meta.url), 'utf8');
    assert.equal(read('rollback.csv'), read('rollback-local-162.csv'), folder + 'rollback.csv');
  }
});
