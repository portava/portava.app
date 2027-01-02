import test from 'node:test';
import assert from 'node:assert/strict';
import { answerPlace } from '../answerPlace.ts';

test('an answer stands on the card that was pressed, and on no other', () => {
  assert.equal(answerPlace({ outing: 'a', action: 'request' }, 'a'), 'foot');
  assert.equal(answerPlace({ outing: 'a', action: 'request' }, 'b'), null);
});

test('an answer about a party stands where the parties are', () => {
  for (const action of ['approve', 'offer']) assert.equal(answerPlace({ outing: 'a', action }, 'a'), 'parties');
  for (const action of ['move', 'end', 'checkin', 'withdraw', 'take_offer']) assert.equal(answerPlace({ outing: 'a', action }, 'a'), 'foot');
});

test('what belongs to no outing stands on no card', () => {
  assert.equal(answerPlace(null, 'a'), null);
  assert.equal(answerPlace({ outing: null, action: 'schedule' }, 'a'), null);
});
