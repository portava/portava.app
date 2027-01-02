import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlProblems, feeRuleProblem, followupControls, followupProblems, unexpectedStops } from './verifier-evidence.mjs';
import { listMigrationFiles } from '../../../scripts/src/apply-migrations.ts';
import { heldNames } from './unqualified-inventory.mjs';
import { FOLLOWUPS } from './trees.mjs';

test('newly applied files must be recognized even when other findings block release', () => {
  const receipts = [
    'STOP | receipt for a file in neither tree | 4385_trail_capture_withdrawal_fence.sql',
    'STOP | receipt drifted | 4046_rent_buddy_host_trip_sharing.sql',
    'STOP | receipt unproven | 4383_restore_service_grants.sql',
    'STOP | trigger missing | example',
    'STOP | function body is not the expected one | example',
  ];
  const findings = ['STOP | service_role SELECT on public.recommendations | not granted',
    'STOP | rows: unsent payouts | 1', 'RESULT | STOP | 7 stop, 0 review'];
  assert.deepEqual(unexpectedStops([...receipts, ...findings].join('\n')), receipts);
});

test('an unrelated stop cannot satisfy a control and the final verdict must match', () => {
  const before = { result: 'RESULT | STOP | 1 stop, 0 review', stops: ['STOP | rows: unsent payouts | 1'] };
  const results = {
    untouched: before,
    'a receipt whose checksum differs': { noticed: ['STOP | history | not a recognised state'] },
    'after undoing every change': { ...before, stops: ['STOP | another reason'] },
  };
  assert.equal(controlProblems(results).length, 9);
  results['a receipt whose checksum differs'].noticed.push('STOP | receipt drifted | 4046_rent_buddy_host_trip_sharing.sql');
  results['after undoing every change'] = before;
  assert.equal(controlProblems(results).length, 7);
});

test('a role that cannot even read the receipts does not pass for one that can', () => {
  const name = 'a role that reads the receipts but not the rows';
  const rows = "STOP | rows: booked chargebacks; 4344 compares each with its payment and may change that payment's state | this role cannot count them";
  const about = (noticed, result = 'RESULT | STOP') => controlProblems({ [name]: { noticed, result } }).filter(p => p.includes(name));
  assert.deepEqual(about([rows]), []);
  assert.equal(about([rows, 'STOP | ledger is fully visible to this role | 0 receipts']).length, 1);
  assert.deepEqual(about([], 'error: permission denied for schema cron'), [`verifier missed ${name}: error: permission denied for schema cron`]);
});

test('a replay may end only with the trial fee rule off, or without it where 4079 did not run', () => {
  assert.equal(feeRuleProblem([{ enabled: false }], true), null);
  assert.equal(feeRuleProblem([], false), null);
  for (const enabled of [true, null]) for (const seeded of [true, false]) assert.match(feeRuleProblem([{ enabled }], seeded), /is on\. Decision D3 keeps it off/);
  // A missing or unexplained switch would make "off" an empty statement.
  assert.match(feeRuleProblem([], true), /4079 ran, and feature_flags has 0 rows/);
  assert.match(feeRuleProblem([{ enabled: false }], false), /4079 did not run, and feature_flags has 1 rows/);
});

test('every qualified file that follows both histories has a control, and only its own stop satisfies it', () => {
  const stopped = heldNames.map((file) => `STOP | receipt for a file in neither tree | ${file}`);
  assert.deepEqual(unexpectedStops(stopped.join('\n')), stopped, 'the receipt of an unqualified file is never expected');
  assert.deepEqual([...followupControls.keys(), ...heldNames.map((f) => f.slice(0, 4))], listMigrationFiles().filter((f) => f >= FOLLOWUPS).map((f) => f.slice(0, 4)));
  const results = Object.fromEntries([...followupControls].map(([file, [expected]]) => [file, { noticed: [`STOP | ${expected} (${file})`], result: 'RESULT | STOP' }]));
  assert.deepEqual(followupProblems(results), []);
  results['4410'].noticed = ['STOP | history | not a recognised state'];
  results['4423'] = { noticed: [], result: 'error: statement timeout' };
  assert.deepEqual(followupProblems(results), ['verifier missed an object of 4410', 'verifier missed an object of 4423: error: statement timeout']);
  // A complaint about one of these objects on a genuine replay is a false alarm, like the others.
  assert.deepEqual(unexpectedStops('STOP | object missing | table public.story_publication_receipts'), ['STOP | object missing | table public.story_publication_receipts']);
});

test('a data-only repair must detect its own changed receipt even when both receipts are under review', () => {
  for (const [file, other] of [['4428', '4432'], ['4432', '4428']]) {
    const [expected, change, undo] = followupControls.get(file);
    const filename = listMigrationFiles().find(f => f.startsWith(file + '_'));
    assert.equal(expected, 'receipt drifted | ' + filename);
    assert.ok(change.endsWith("WHERE filename = '" + filename + "'"));
    assert.equal(change, undo);
    const result = { [file]: { noticed: ['STOP | ' + followupControls.get(other)[0]] } };
    assert.ok(followupProblems(result).some(problem => problem.endsWith(file)));
    result[file].noticed.push('STOP | ' + expected);
    assert.ok(!followupProblems(result).some(problem => problem.endsWith(file)));
  }
});
