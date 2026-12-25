import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gemCategoryWords, gemLayoverWords, gemPriceWords, gemSharingWords } from '../gemWords.ts';

test('a gem says its stored codes in words', () => {
  assert.equal(gemCategoryWords('local_secret'), 'Local secret');
  assert.equal(gemCategoryWords(null), '');
  assert.equal(gemPriceWords('free'), 'Free');
  assert.equal(gemPriceWords('$$'), '$$');
  assert.equal(gemSharingWords('reveal_after_acceptance'), 'Trip Members Only');
  assert.equal(gemLayoverWords(300), '5 h');
  assert.equal(gemLayoverWords(90), '1 h 30 min');
});
