/** A new Safe Return is offered only beside a timer that is known not to run. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mayStartSafeReturn } from '../mayStartSafeReturn.ts';

const none = { session: null, failed: false, reading: false };

test('it is offered once the answer is that no timer runs', () => {
  assert.equal(mayStartSafeReturn(none), true);
});

test('it is not offered beside a timer, whatever its state', () => {
  for (const status of ['pending', 'active', 'missed']) assert.equal(mayStartSafeReturn({ ...none, session: { id: 'one', status } }), false);
});

test('a timer that is not known is not "no timer"', () => {
  assert.equal(mayStartSafeReturn({ ...none, reading: true }), false);
  assert.equal(mayStartSafeReturn({ ...none, failed: true }), false);
  assert.equal(mayStartSafeReturn({ session: { id: 'one' }, failed: true, reading: false }), false);
});
