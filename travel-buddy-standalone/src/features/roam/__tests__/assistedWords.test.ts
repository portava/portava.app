/** A host reads what one press does to every party, and afterwards what became of them. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseLabel, releaseResult } from '../assistedWords.ts';

test('the button says how many are declined, not only how many are approved', () => {
  assert.equal(releaseLabel(0, 3), 'Decline all 3 parties');
  assert.equal(releaseLabel(2, 3), 'Approve 2, decline 1');
  assert.equal(releaseLabel(3, 3), 'Approve all 3 parties');
  assert.equal(releaseLabel(0, 1), 'Decline this party');
  assert.equal(releaseLabel(1, 1), 'Approve this party');
});

test('the answer counts the parties and hides none of them', () => {
  assert.equal(releaseResult(['approved', 'declined', 'approved', 'unavailable']), '2 approved, 1 declined, 1 no longer possible.');
  assert.equal(releaseResult(['on_hold']), '1 on hold.');
  assert.equal(releaseResult([]), '');
});
