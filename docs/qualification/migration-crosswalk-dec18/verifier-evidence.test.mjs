import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlProblems, unexpectedStops } from './verifier-evidence.mjs';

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
  assert.equal(controlProblems(results).length, 7);
  results['a receipt whose checksum differs'].noticed.push('STOP | receipt drifted | 4046_rent_buddy_host_trip_sharing.sql');
  results['after undoing every change'] = before;
  assert.equal(controlProblems(results).length, 5);
});
