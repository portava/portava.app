import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { ar } from '../../../../i18n/catalogs/ar/index.ts';
import { vi } from '../../../../i18n/catalogs/vi/index.ts';
import { setActiveLocale, withoutMarks, type Catalog } from '../../../../i18n/core.ts';
import { listed, noAnswerText } from '../tripWords.ts';

afterEach(() => setActiveLocale('en', null));

describe('what a request that got no answer says', () => {
  const offline = new TypeError('Network request failed'); // from the phone, in English in every language
  it('is in the language of the app, and says what our own code said', () => {
    assert.equal(noAnswerText(offline), 'Network request failed');
    setActiveLocale('vi', vi as Catalog);
    assert.equal(noAnswerText(offline), 'lỗi mạng');
    assert.equal(noAnswerText(new Error('Hãy đăng nhập lại để tiếp tục.')), 'Hãy đăng nhập lại để tiếp tục.');
    assert.equal(noAnswerText(undefined), 'lỗi mạng');
  });
});

describe('a list of names', () => {
  it('has the comma of the language, and keeps each name whole in a line that runs right to left', () => {
    assert.equal(listed(['Linh', 'Mai', 'An']), 'Linh, Mai, An');
    setActiveLocale('ar', ar as Catalog);
    assert.equal(withoutMarks(listed(['Linh', 'Mai', 'An'])), 'Linh، Mai، An');
    assert.equal(listed(['Linh', 'Mai']), '\u2068Linh\u2069، \u2068Mai\u2069');
  });
});
