/**
 * The country of a gem travels by its English name, and people type it and read it in their own language.
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { storedCountry } from '../../typedNames.ts';
import { countryName } from '../../../i18n/index.ts';
import { setActiveLocale } from '../../../i18n/core.ts';
import { ar } from '../../../i18n/catalogs/ar/index.ts';
import { vi } from '../../../i18n/catalogs/vi/index.ts';
import { COUNTRY_DICTIONARY } from '../../../platform/input-assistance/data/countries.ts';

afterEach(() => setActiveLocale('en', null));

describe('storedCountry', () => {
  for (const [locale, catalog, japan] of [['vi', vi, 'nhật bản'], ['ar', ar, 'اليابان']] as const) {
    it(`${locale}: every country that the form shows goes back to the name the server knows`, () => {
      setActiveLocale(locale, catalog);
      assert.equal(storedCountry(` ${japan} `), 'Japan');
      const changed = COUNTRY_DICTIONARY.filter(({ label }) => storedCountry(countryName(label)) !== label);
      assert.deepEqual(changed.map(({ label }) => label), []);
    });
  }

  it('leaves what is no country of the list, and everything in English, as it was typed', () => {
    assert.equal(storedCountry(' Viet Nam '), 'Viet Nam');
    setActiveLocale('vi', vi);
    assert.equal(storedCountry('Middle-earth'), 'Middle-earth');
    assert.equal(storedCountry('Japan'), 'Japan');
    assert.equal(storedCountry('  '), '');
  });
});
