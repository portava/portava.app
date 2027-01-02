/** Run: node --import tsx/esm --test src/components/profile/__tests__/hangLast.test.ts */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hangLast } from '../hangLast.ts';

test('the last word hangs and every other one holds still', () => {
  assert.deepEqual(hangLast('Maya Lindqvist'), { lead: 'Maya', accent: 'Lindqvist' });
  assert.deepEqual(hangLast('  Ana  de   Souza '), { lead: 'Ana de', accent: 'Souza' });
});

test('a single word hangs alone, and an empty line stays empty', () => {
  assert.deepEqual(hangLast('Maya'), { lead: '', accent: 'Maya' });
  assert.deepEqual(hangLast('   '), { lead: '', accent: '' });
});
