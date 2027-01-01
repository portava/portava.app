/** A row of the Safe Return history never contradicts its own heading. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { nothingRecorded } from '../nothingRecorded.ts';

test('a missed check-in whose event is not written yet is not denied', () => {
  assert.equal(nothingRecorded('missed'), 'No alert or live share recorded');
});

test('for every other timer it is said that none was missed either', () => {
  for (const status of ['safe', 'active', 'cancelled', 'pending']) assert.equal(nothingRecorded(status), 'No alert, missed check-in or live share recorded');
});
