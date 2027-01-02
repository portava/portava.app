import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countedAs, keepsRecap, recapGone } from '../recapKept.ts';

const answered = (status: number) => Object.assign(new Error('refused'), { status });

test('keeps what was read while only an answer is missing', () => {
  for (const error of [new TypeError('Failed to fetch'), new Error(''), undefined, null, answered(400), answered(409), answered(429)])
    assert.equal(keepsRecap(error, true), true);
});

test('takes the recap away when the server says that it is not open to them', () => {
  for (const status of [401, 403, 404]) assert.equal(keepsRecap(answered(status), true), false);
});

test('says to sign in only when that is what is missing', () => {
  assert.equal(recapGone(answered(401)), 'Sign in again to see this recap.');
  for (const error of [answered(403), answered(404), new Error(''), undefined, null]) assert.match(recapGone(error), /^This recap is not open to you right now\./);
});

test('keeps nothing once another account may be here', () => {
  assert.equal(keepsRecap(new TypeError('Failed to fetch'), false), false);
});

test('counts a photo among the photos and not among the videos', () => {
  assert.deepEqual(['image', 'video', 'image'].map((_, i, all) => countedAs(all, i)), [' 1 of 2', '', ' 2 of 2']);
  assert.equal(countedAs(['image'], 0), '');
});
