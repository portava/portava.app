import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockTime, dayTime } from './dayTime.ts';

const at = new Date(2026, 11, 24, 17, 43, 12);

test('a moment is told with its day and without the seconds', () => {
  for (const given of [at, at.getTime(), at.toISOString()]) {
    const text = dayTime(given);
    assert.match(text, /24/);
    assert.match(text, /2026/);
    assert.match(text, /43/);
    assert.doesNotMatch(text, /43.12/);
  }
});

test('the clock alone has no seconds either', () => {
  assert.match(clockTime(at), /43/);
  assert.doesNotMatch(clockTime(at), /12|2026/);
});

test('an unreadable moment does not throw, and "Invalid Date" is a text for nobody', () => {
  assert.equal(dayTime('never'), '');
});
