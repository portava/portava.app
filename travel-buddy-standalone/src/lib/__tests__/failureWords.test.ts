/**
 * What the phone itself says about a failed request is English. In English it stays, elsewhere our own words replace it;
 * what the server or the app said is shown in every language.
 */
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';

import { failureDetail, failureWords } from '../failureWords.ts';
import { setActiveLocale } from '../../i18n/core.ts';
import { ar } from '../../i18n/catalogs/ar/index.ts';
import { vi } from '../../i18n/catalogs/vi/index.ts';

const NO_CONNECTION = ['Network request failed', 'Network request timed out', 'Failed to fetch', 'Load failed', 'TypeError: Failed to fetch'];
const NOT_READABLE = ['JSON Parse error: Unexpected character: <', `Unexpected token '<', "<html>" is not valid JSON`, 'Unexpected end of JSON input'];
const OURS = ['Gem không còn hoạt động', 'Reply lost', 'HTTP 502'];

afterEach(() => setActiveLocale('en', null));

it('English keeps every word', () => {
  for (const said of [...NO_CONNECTION, ...NOT_READABLE, ...OURS]) assert.equal(failureWords(said), said);
});

it('another language replaces the words of the machine and nothing else', () => {
  for (const [locale, catalog, noConnection, notReadable] of [
    ['vi', vi, 'Lỗi mạng. Vui lòng thử lại.', 'Đã xảy ra lỗi. Vui lòng thử lại.'],
    ['ar', ar, 'خطأ في الشبكة. يُرجى إعادة المحاولة.', 'حدث خطأ ما. يُرجى إعادة المحاولة.'],
  ] as const) {
    setActiveLocale(locale, catalog);
    for (const said of NO_CONNECTION) assert.equal(failureWords(said), noConnection, said);
    for (const said of NOT_READABLE) assert.equal(failureWords(said), notReadable, said);
    for (const said of OURS) assert.equal(failureWords(said), said);
  }
});

it('as a part of a sentence it leaves the full stop to that sentence', () => {
  assert.equal(failureDetail('Connection interrupted. Please try again.'), 'Connection interrupted. Please try again');
  assert.equal(failureDetail('HTTP 502'), 'HTTP 502');
});
