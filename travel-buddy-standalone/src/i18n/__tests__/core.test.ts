import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { isRTL, messageTemplate, setActiveLocale, tr, withoutMarks, type Catalog, type MessageKey } from '../core.ts';
import { codeLabel, codeText } from '../codes.ts';
import { countryName, placeWithCountry } from '../countries.ts';
import { vi } from '../catalogs/vi/index.ts';
import { APP_LOCALES, matchLocale } from '../locales.ts';
import { pluralForm, pluralForms } from '../plural.ts';

// Texts of the test's own, so that rewording the app cannot break or hollow out these checks.
const arabic: Catalog = {
  test: {
    greeting: 'مرحبا {name}',
    photos: { zero: 'لا صور', one: 'صورة', two: 'صورتان', few: '{count} صور', many: '{count} صورة', other: '{count} صورة' },
  },
};
const say = tr as unknown as (key: string, params?: Record<string, string | number>) => string;

afterEach(() => setActiveLocale('en', null));

describe('tr', () => {
  it('uses the active language, and English for a text that is not translated yet', () => {
    setActiveLocale('ar', { common: {} });
    assert.equal(tr('common.appName'), 'Portava');
    setActiveLocale('ar', { common: { appName: 'بورتافا' } });
    assert.equal(tr('common.appName'), 'بورتافا');
    setActiveLocale('en', null);
    assert.equal(tr('common.appName'), 'Portava');
  });

  it('keeps a value in its own direction inside right-to-left text only', () => {
    setActiveLocale('ar', arabic);
    assert.equal(say('test.greeting', { name: 'Linh' }), 'مرحبا \u2068Linh\u2069');
    setActiveLocale('vi', { test: { greeting: 'Chào {name}' } });
    assert.equal(say('test.greeting', { name: 'Linh' }), 'Chào Linh');
  });

  it('leaves a web address without marks, and takes them off a text that is stored or sent', () => {
    setActiveLocale('ar', arabic);
    assert.equal(say('test.greeting', { name: 'https://rumazi.com/u/linh' }), 'مرحبا https://rumazi.com/u/linh');
    assert.equal(withoutMarks(say('test.greeting', { name: 'Linh' })), 'مرحبا Linh');
  });

  it('does not read a value as another placeholder or as a replacement pattern', () => {
    setActiveLocale('vi', { test: { two: '{a} và {b}' } });
    assert.equal(say('test.two', { a: '{b}', b: "$& $1 $'" }), "{b} và $& $1 $'");
  });

  it('picks the plural form of the language that supplies the text', () => {
    setActiveLocale('ar', arabic);
    const shown = [0, 1, 2, 3, 11, 100, 103].map((count) => say('test.photos', { count }));
    assert.deepEqual(shown, ['لا صور', 'صورة', 'صورتان', '3 صور', '11 صورة', '100 صورة', '103 صور']);
  });

  it('shows the key when no language has the text, so a gap is visible and never crashes', () => {
    assert.equal(messageTemplate('nowhere.nothing' as MessageKey, undefined), 'nowhere.nothing');
  });

  it('knows which languages run right to left', () => {
    const directions = APP_LOCALES.map((locale) => { setActiveLocale(locale, {}); return [locale, isRTL()]; });
    assert.deepEqual(directions, [['en', false], ['vi', false], ['ar', true]]);
  });
});

describe('codes from the server', () => {
  it('are shown in the language of the app, and as their own words when nobody translated them', () => {
    assert.deepEqual([codeText('in_review'), codeLabel('in_review'), codeText('brand_new_state')], ['in review', 'In review', 'brand new state']);
    setActiveLocale('vi', { codes: { in_review: 'đang xem xét' } });
    assert.deepEqual([codeText('IN_REVIEW'), codeLabel('in-review'), codeLabel('brand_new_state')], ['đang xem xét', 'Đang xem xét', 'Brand new state']);
  });
});

describe('countries', () => {
  it('are stored in English and shown in the language of the app, also under another English name', () => {
    assert.deepEqual([countryName('Spain'), countryName('UAE'), placeWithCountry('Hanoi', 'Vietnam')], ['Spain', 'UAE', 'Hanoi, Vietnam']);
    setActiveLocale('vi', vi as Catalog);
    assert.deepEqual(['Spain', 'spain', 'UAE', 'Czechia', 'Atlantis', ''].map(countryName),
      ['Tây Ban Nha', 'Tây Ban Nha', 'Các Tiểu vương quốc Ả Rập Thống nhất', 'Cộng hòa Séc', 'Atlantis', '']);
    assert.deepEqual([placeWithCountry('Hà Nội', 'Vietnam'), placeWithCountry(null, 'Spain'), placeWithCountry('Huế', undefined)], ['Hà Nội, Việt Nam', 'Tây Ban Nha', 'Huế']);
  });
});

describe('matchLocale', () => {
  it('takes the first language on the phone that the app has, whatever the region', () => {
    assert.equal(matchLocale(['fr-FR', 'vi-VN', 'en-US']), 'vi');
    assert.equal(matchLocale(['ar_EG']), 'ar');
    assert.equal(matchLocale(['fr-FR', 'de']), 'en');
    assert.equal(matchLocale([]), 'en');
    assert.equal(matchLocale(['constructor', null, undefined]), 'en');
  });
});

describe('plural rules', () => {
  it('agree with Intl.PluralRules for every shipped language', () => {
    const counts = [...Array.from({ length: 1203 }, (_, i) => i), 0.5, 1.5, 2.5, 10.1, 1_000_000];
    for (const locale of APP_LOCALES) {
      const reference = new Intl.PluralRules(locale);
      for (const count of counts) assert.equal(pluralForm(locale, count), reference.select(count), `${locale} ${count}`);
      assert.deepEqual([...pluralForms(locale)].sort(), [...reference.resolvedOptions().pluralCategories].sort(), locale);
    }
  });
});
