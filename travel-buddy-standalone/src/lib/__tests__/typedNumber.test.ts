/**
 * What a person types as an amount, with the one key for decimals that the keypad of the phone has.
 *
 * Run with:
 *   node --import tsx/esm --test src/lib/__tests__/typedNumber.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { typedNumber } from '../typedNumber.ts';

test('a point and a comma both stand before the decimals', () => {
  for (const [typed, is] of [['12.50', 12.5], ['12,50', 12.5], ['12.5', 12.5], ['0,99', 0.99], [' 35 ', 35], ['0', 0]] as const) assert.equal(typedNumber(typed), is, typed);
});
test('half typed it is the whole number so far', () => {
  assert.equal(typedNumber('12.'), 12);
  assert.equal(typedNumber('12,'), 12);
});
test('what is no amount is null, never a part of it', () => {
  for (const typed of ['', ' ', '.', ',5', '12.5.0', '1,250.00', '1 250', '-5', '+5', '1e3', '12abc', 'abc', 'Infinity']) assert.equal(typedNumber(typed), null, typed);
});
test('more decimals than there can be are null: 1,250 may be meant as 1250', () => {
  assert.equal(typedNumber('1,250'), null);
  assert.equal(typedNumber('2.25', 1), null);
  assert.equal(typedNumber('1,125', 3), 1.125);
});
