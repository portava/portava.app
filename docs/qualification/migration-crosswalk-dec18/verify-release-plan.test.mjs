// Use the current approved file list for both engines. The original 83 rows retain their own rollback evidence.
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evidenceFile } from './evidence-rows.mjs';
import { through4496, approvedPlan, before4485, with4485, qualificationPlan, reconciledPlan, recordedPlan, through4484, verifyReleasePlan,
  localCandidate, serverBehavior, verifyServerRequirements } from './verify-release-plan.mjs';

test('the supported plans run without optional SQL and require compatible API receipts', () => {
  assert.deepEqual(Object.keys(serverBehavior).sort(), ['companion', 'legacy', 'original']);
  assert.deepEqual(serverBehavior.legacy, { plans: [], decisionBody: null, changeNote: 200, extraSql: [] });
  assert.deepEqual(serverBehavior.companion.extraSql, ['buddy-decision-notices/forward.sql']);
  assert.deepEqual(serverBehavior.companion.plans, []);
  assert.equal(serverBehavior.companion.changeNote, 200);
  assert.equal(serverBehavior.original.decisionBody, '5489548ec7d41522c84aa07d578a4321');
  assert.equal(serverBehavior.companion.decisionBody, '1162a71dde8e05d0392ba27d0f5fb910');
  for (const [plan, count] of [[through4496, 151], [approvedPlan, 160], [localCandidate, 162]]) {
    verifyServerRequirements(plan);
    assert.match(plan, /,4491_rab_confirmed_tax\.sql,/);
    for (const file of ['4086_sync_discovery_osm_bookmark.sql', '4200_unknown.sql', '4435_trail_pair_recovery.sql', '4436_booking_checkout_recovery.sql',
      'buddy-decision-notices/forward.sql', '4485_rab_application_decision.sql']) {
      const fault = [[file, '0'.repeat(64), ['synthetic_operation()']]];
      assert.throws(() => verifyServerRequirements(plan, fault), error =>
        error.message.includes(count + ' files') && error.message.includes(file) &&
        error.message.includes('synthetic_operation()') && error.message.includes('restore a compatible API'));
    }
  }
  // The last file of a longer list is no receipt of a shorter one.
  const last = plan => { const [, file, digest] = plan.trimEnd().split('\n').at(-1).split(','); return [[file, digest, ['proposed_operation()']]]; };
  verifyServerRequirements(approvedPlan, last(approvedPlan));
  verifyServerRequirements(localCandidate, last(localCandidate));
  assert.throws(() => verifyServerRequirements(through4496, last(approvedPlan)), /151 files.*4501_location_off_time\.sql.*outside the ordered plan/);
  assert.throws(() => verifyServerRequirements(approvedPlan, last(localCandidate)), /160 files.*4505_safe_return_cancel_deadline\.sql.*outside the ordered plan/);
  assert.throws(() => verifyServerRequirements(before4485), /Unknown database version/);
});

function fixture(server = '17.0', plan = approvedPlan) {
  const pending = plan.trim().split('\n').slice(1).map(line => line.split(',')[1]);
  const name = plan === approvedPlan ? 'rollback-local-160.csv' : plan === localCandidate ? 'rollback-local-162.csv' : plan === recordedPlan ? 'rollback-through-4406.csv' :
    plan === through4484 ? 'rollback-through-4484.csv' :
    plan === before4485 ? 'rollback-approved-143.csv' :
    plan === with4485 ? 'rollback-approved-144.csv' :
    plan === through4496 ? 'rollback-through-4496.csv' : 'rollback.csv';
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
  const drift = stage.pending.map(file => file.startsWith('4485_') ? 'buddy-decision-notices/forward.sql' : file);
  assert.throws(() => verifyReleasePlan({ ...run, stages: [{ ...stage, pending: drift }] }, report),
    /160 files on PG17.*4485_rab_application_decision.sql.*buddy-decision-notices\/forward.sql.*Restore the ordered files/);
  for (const change of [{ applied: 159 }, { pending: stage.pending.slice(1) },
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

test('the December 29 approval remains intact as history', () => {
  assert.equal(createHash('sha256').update(through4496).digest('hex'),
    '6a6ca3966ef599cffe68c7371832f623dd70b194c13fa4993593105ece0f244c');
  const rows = through4496.trimEnd().split('\n').slice(1).map(line => line.split(','));
  assert.equal(rows.length, 151);
  assert.deepEqual(rows.slice(123, 126).map(r => r[1].slice(0, 4)), ['4463', '4464', '4465']);
  assert.equal(rows[144][1], '4485_rab_application_decision.sql');
  assert.deepEqual(rows.slice(-4).map(r => r[1].slice(0, 4)), ['4493', '4494', '4495', '4496']);
  assert.ok(rows.every((row, i) => row[0] === String(i + 1) && row[4] === 'not read'));
  assert.throws(() => verifyReleasePlan(...fixture(), through4496), /Approved file list SHA-256/);
});

test('the December 31 approval covers exactly 160 ordered files and no live inventory', () => {
  assert.equal(createHash('sha256').update(approvedPlan).digest('hex'),
    '4734ba059a3999302042abaa3fc3d1db4cc5e30ebea7b4409ac3dffc9f8d6034');
  const rows = approvedPlan.trimEnd().split('\n').slice(1).map(line => line.split(','));
  assert.equal(rows.length, 160);
  assert.equal(rows.at(-1)[1], '4501_location_off_time.sql');
  assert.ok(rows.every((row, i) => row[0] === String(i + 1) && row[4] === 'not read'));
  for (const invalid of [recordedPlan, reconciledPlan, through4484, before4485, with4485, approvedPlan.replace('not read', '0'),
    approvedPlan.replace('4492_rab', '4493_rab'), approvedPlan + '161,unreviewed.sql\n']) {
    assert.throws(() => verifyReleasePlan(...fixture(), invalid), /Approved file list SHA-256/);
  }
});

test('both recorded 160-file runs pass approval and earlier batches stay historical', () => {
  assert.equal(createHash('sha256').update(through4484).digest('hex'),
    '6adf9ff97d7f20167c124ee5fd1be66ebc0fbab4dff5c5a42ee3b8c991bba555');
  assert.equal(createHash('sha256').update(before4485).digest('hex'),
    '06e80b26d15cf2e4e4a790a6f9f94fd61895c0c03c320b27cab2449f89a779ca');
  assert.equal(through4484.trimEnd().split('\n').length - 1, 136);
  for (const server of ['16.0', '17.0']) {
    const current = fixture(server, approvedPlan);
    assert.equal(current[0].stages[0].applied, 160);
    verifyReleasePlan(...current);
    for (const historical of [recordedPlan, through4484, before4485, with4485, through4496]) {
      assert.throws(() => verifyReleasePlan(...fixture(server, historical)), assert.AssertionError);
    }
  }
});

test('approval rejects an expanded rehearsal and a changed 4485 receipt', () => {
  for (const server of ['16.0', '17.0']) {
    const [run, rollback] = fixture(server);
    const stage = run.stages[0];
    const added = '4502_unreviewed.sql';
    stage.pending.push(added);
    stage.applied++;
    assert.throws(() => verifyReleasePlan(run, rollback), { actual: 161, expected: 160 });
    const next = approvedPlan + '161,' + added + '\n';
    assert.throws(() => verifyReleasePlan(run, rollback, next), /Approved file list SHA-256/);

    const [original, report] = fixture(server);
    report.steps.find(step => step.file.startsWith('4485_')).receiptKept = true;
    assert.throws(() => verifyReleasePlan(original, report), /4485/);
  }
});

test('approval accepts its own list but rejects the preceding run, renamed Discovery files and the later local run', () => {
  assert.notEqual(approvedPlan, qualificationPlan);
  for (const version of ['16.0', '17.0']) {
    const [run, rollback] = fixture(version);
    verifyReleasePlan(run, rollback);
    assert.throws(() => verifyReleasePlan(...fixture(version, with4485)), { actual: 144, expected: 160 });
    // Rehearsed is not approved. The two files that came later stop here until their own decision.
    const later = fixture(version, qualificationPlan);
    assert.throws(() => verifyReleasePlan(...later), { actual: 162, expected: 160 });
    assert.throws(() => verifyReleasePlan(...later), /outside the list \[4466_discovery_osm_catalog\.sql,4505_safe_return_cancel_deadline\.sql\]/);
    assert.throws(() => verifyReleasePlan(...later, qualificationPlan), /Approved file list SHA-256/);
    const stage = run.stages[0];
    stage.pending[151] = stage.pending[151].replace('4493_', '4467_');
    assert.throws(() => verifyReleasePlan(run, rollback), /Release order at position 152/);
  }
});
