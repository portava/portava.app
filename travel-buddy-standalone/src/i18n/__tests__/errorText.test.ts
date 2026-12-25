import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { setActiveLocale } from '../core.ts';
import { ar } from '../catalogs/ar/index.ts';
import { vi } from '../catalogs/vi/index.ts'; import { ko } from '../catalogs/ko/index.ts'; import { zh } from '../catalogs/zh/index.ts';
import { errorText, tr } from '../index.ts';

describe('the words of an error', () => {
  afterEach(() => { setActiveLocale('en', null); });

  it('are its own in English, as they always were', () => {
    assert.equal(errorText(new SyntaxError('JSON Parse error'), 'Unknown error'), 'JSON Parse error');
    assert.equal(errorText('a text', 'Unknown error'), 'Unknown error');
  });

  for (const [locale, catalog] of [['vi', vi], ['ar', ar], ['ko', ko], ['zh', zh]] as const) {
    it(`are ours in ${locale}, never the phone's English ones`, () => {
      setActiveLocale(locale, catalog);
      const ours = tr('common.networkError'), otherwise = tr('common.somethingWentWrong');
      assert.equal(errorText(new Error(ours), otherwise), ours);
      for (const theirs of [new SyntaxError('JSON Parse error: Unexpected token <'), new Error('API 500'), new Error('')]) assert.equal(errorText(theirs, otherwise), otherwise);
      assert.equal(errorText(undefined, otherwise), otherwise);
      assert.equal(errorText(new TypeError('Network request failed'), otherwise), tr('ui.networkRequestFailed'));
    });
  }
});
