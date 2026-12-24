import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { ar } from '../../i18n/catalogs/ar/index.ts';
import { vi } from '../../i18n/catalogs/vi/index.ts';
import { setActiveLocale, type Catalog } from '../../i18n/core.ts';
import { thrownMessage } from '../thrownMessage.ts';

afterEach(() => setActiveLocale('en', null));

// What fetch, an aborted request, response.json() and a native module throw. All of it is English on every phone.
const NO_ANSWER = [new TypeError('Network request failed'), new TypeError('Failed to fetch')];
const SOMETHING_ELSE = [
  Object.assign(new Error('Aborted'), { name: 'AbortError' }),
  new SyntaxError('JSON Parse error: Unexpected token: <'),
  Object.assign(new Error('Unable to upload the file'), { code: 'ERR_UPLOAD' }),
];

describe('what a person reads when a request threw', () => {
  for (const [locale, catalog] of [['vi', vi], ['ar', ar]] as const) {
    it(`never shows the phone's own English in ${locale}, and keeps a sentence of ours`, () => {
      setActiveLocale(locale, catalog as Catalog);
      const { somethingWentWrongPleaseTryAgain, networkError } = catalog.common, { networkRequestFailed } = catalog.ui;
      for (const error of NO_ANSWER) assert.equal(thrownMessage(error), networkRequestFailed);
      for (const error of SOMETHING_ELSE) assert.equal(thrownMessage(error), somethingWentWrongPleaseTryAgain);
      assert.equal(thrownMessage(new Error('Đã hủy yêu cầu.')), 'Đã hủy yêu cầu.');
      assert.equal(thrownMessage(undefined), networkError);
    });
  }

  it('changes nothing in English', () => {
    for (const error of [...NO_ANSWER, ...SOMETHING_ELSE]) assert.equal(thrownMessage(error), error.message);
    assert.equal(thrownMessage('no error object'), 'Network error');
  });
});
