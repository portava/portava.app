import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { setActiveLocale } from '../core.ts';
import { ar } from '../catalogs/ar/index.ts';
import { vi } from '../catalogs/vi/index.ts'; import { ko } from '../catalogs/ko/index.ts'; import { zh } from '../catalogs/zh/index.ts'; import { es } from '../catalogs/es/index.ts'; import { pt } from '../catalogs/pt/index.ts'; import { fr } from '../catalogs/fr/index.ts'; import { ja } from '../catalogs/ja/index.ts'; import { th } from '../catalogs/th/index.ts';
import { errorText, inOwnLanguage, tr } from '../index.ts';

describe('the words of an error', () => {
  afterEach(() => { setActiveLocale('en', null); });

  it('are its own in English, as they always were', () => {
    assert.equal(errorText(new SyntaxError('JSON Parse error'), 'Unknown error'), 'JSON Parse error');
    assert.equal(errorText('a text', 'Unknown error'), 'Unknown error');
  });

  for (const [locale, catalog] of [['vi', vi], ['ar', ar], ['ko', ko], ['zh', zh], ['es', es], ['pt', pt], ['fr', fr], ['ja', ja], ['th', th]] as const) {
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

describe('a sentence of ours', () => {
  afterEach(() => { setActiveLocale('en', null); });
  // The words of the phone, of a library and of the server's own English, some with names of places in them.
  const ENGLISH = ['Network request failed', 'JSON Parse error: Unexpected token <', 'The operation couldn’t be completed.', 'Unable to resolve host "api.test.com"', 'Do not close this, as no son or sin counts plus one more', 'Los Angeles is not open', 'Request timed out', ''];

  it('is told from English also in the languages that share its letters', () => {
    for (const [locale, catalog, ours] of [
      ['es', es, ['No se pudo leer', 'Vuelve a mirarlo', 'Buddy duplicado', 'Puedes verlo, pero no cambiarlo']],
      ['pt', pt, ['Buddy sem foto', 'O encontro terminou', 'Pedidos demais', 'Muitas tentativas']],
      ['fr', fr, ['Buddy introuvable', 'Impossible de lire ceci', 'L’envoi a pris fin', 'Trop volumineux']],
    ] as const) {
      setActiveLocale(locale, catalog);
      assert.deepEqual([...ours, ...ENGLISH].filter((text) => inOwnLanguage(text)), ours, locale);
    }
  });

  it('may be one word that the language files have', () => {
    setActiveLocale('fr', fr);
    assert.equal(inOwnLanguage(tr('common.cancel')), true);
    assert.equal(inOwnLanguage('OK'), false, 'the same in English');
  });
});
