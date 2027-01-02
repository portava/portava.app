import assert from 'node:assert/strict';
import test from 'node:test';
import { getPlaceCategoryFallback } from '../placeCategoryFallback.ts';

test('a place that was only picked for the reader is named by its kind, never by the pick', () => {
  assert.equal(getPlaceCategoryFallback('for_you', 'cafe').label, 'Food & Dining');
  assert.equal(getPlaceCategoryFallback('for_you', 'fast_food').label, 'Food & Dining');
  assert.equal(getPlaceCategoryFallback('for_you', 'Museum').label, 'Museum');
  assert.equal(getPlaceCategoryFallback('for_you', 'nightlife').label, 'Nightlife');
  for (const type of ['something new', '', null, undefined]) assert.equal(getPlaceCategoryFallback('for_you', type).label, 'Place');
});
test('a category that is a kind of place decides before the type', () => {
  assert.equal(getPlaceCategoryFallback('beaches', 'bar').label, 'Beach');
  assert.equal(getPlaceCategoryFallback('FOOD').label, 'Food & Dining');
});
