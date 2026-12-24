/** What a person reads when a request throws: our own errors as they are, the phone's English never outside English. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { setActiveLocale } from '../../i18n/core.ts';
import { vi } from '../../i18n/catalogs/vi/index.ts';
import { failedRequestText } from '../failedRequestText.ts';

test('a lost connection is said in the language of the app, and our own message stays', () => {
  const lost = new TypeError('Network request failed');
  const noJson = new SyntaxError('Unexpected token < in JSON at position 0');
  const ours = new Error('Yêu cầu đã hết thời gian chờ. Hãy thử lại.');
  try {
    setActiveLocale('vi', vi);
    assert.deepEqual([lost, new Error('Failed to fetch'), noJson, ours, undefined].map(failedRequestText),
      ['Lỗi mạng', 'Lỗi mạng', 'Lỗi mạng', ours.message, 'Lỗi mạng']);
  } finally {
    setActiveLocale('en', {});
  }
  assert.deepEqual([lost, noJson, undefined].map(failedRequestText), [lost.message, noJson.message, 'Network error']);
});
