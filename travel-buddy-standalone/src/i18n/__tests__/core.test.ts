import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { intlLocale, isRTL, messageTemplate, setActiveLocale, tr, withoutMarks, type Catalog, type MessageKey } from '../core.ts';
import { codeLabel, codeText } from '../codes.ts';
import { countryName, placeWithCountry } from '../countries.ts';
import { ko } from '../catalogs/ko/index.ts'; import { vi } from '../catalogs/vi/index.ts'; import { zh } from '../catalogs/zh/index.ts'; import { es } from '../catalogs/es/index.ts'; import { pt } from '../catalogs/pt/index.ts'; import { fr } from '../catalogs/fr/index.ts'; import { ja } from '../catalogs/ja/index.ts'; import { th } from '../catalogs/th/index.ts';
import { APP_LOCALES, matchLocale, type AppLocale } from '../locales.ts';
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
    setActiveLocale('ar', { stamps: {} });
    assert.equal(tr('stamps.portava'), 'PORTAVA');
    setActiveLocale('ar', { stamps: { portava: 'بورتافا' } });
    assert.equal(tr('stamps.portava'), 'بورتافا');
    setActiveLocale('en', null);
    assert.equal(tr('stamps.portava'), 'PORTAVA');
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

  it('has a space in Chinese beside Latin letters and digits only', () => {
    setActiveLocale('zh', { test: { near: '在 {name} 附近 · {place}' } });
    const near = (name: string | number) => say('test.near', { name, place: '会安' });
    assert.deepEqual([near('Hội An'), near('会安'), near('旧城 5'), near(3)], ['在 Hội An 附近 · 会安', '在会安附近 · 会安', '在旧城 5 附近 · 会安', '在 3 附近 · 会安']);
    setActiveLocale('ko', { test: { near: '{name} 근처' } });
    assert.equal(say('test.near', { name: '호이안' }), '호이안 근처');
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
    assert.deepEqual(directions, [['en', false], ['vi', false], ['ar', true], ['ko', false], ['zh', false], ['es', false], ['pt', false], ['fr', false], ['ja', false], ['th', false]]);
  });
});

describe('codes from the server', () => {
  it('are shown in the language of the app, and as their own words when nobody translated them', () => {
    assert.deepEqual([codeText('in_review'), codeLabel('in_review'), codeText('brand_new_state')], ['in review', 'In review', 'brand new state']);
    setActiveLocale('vi', { codes: { in_review: 'đang xem xét' } });
    assert.deepEqual([codeText('IN_REVIEW'), codeLabel('in-review'), codeLabel('brand_new_state')], ['đang xem xét', 'Đang xem xét', 'Brand new state']);
  });

  it('are the same with a sign between the words: an event category, and what hiding it stores', () => {
    assert.deepEqual([codeText('food_&_drinks'), codeText('beach_&_water')], ['food & drinks', 'beach & water']);
    setActiveLocale('es', es as Catalog);
    assert.deepEqual([codeText('food_&_drinks'), codeText('Food & Drinks'), codeLabel('beach_&_water')], ['comida y bebida', 'comida y bebida', 'Playa y agua']);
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

  it('have the short names in Korean and Chinese, those of Taiwan, Hong Kong and Macau without anything added', () => {
    const names = ['Vietnam', 'South Korea', 'China', 'Taiwan', 'Hong Kong', 'Macau', 'Palestine'];
    setActiveLocale('ko', ko as Catalog);
    assert.deepEqual([...names.map(countryName), placeWithCountry('Da Nang', 'Vietnam')], ['베트남', '한국', '중국', '대만', '홍콩', '마카오', '팔레스타인', 'Da Nang, 베트남']);
    setActiveLocale('zh', zh as Catalog);
    assert.deepEqual([...names.map(countryName), placeWithCountry('Da Nang', 'Vietnam')], ['越南', '韩国', '中国', '台湾', '香港', '澳门', '巴勒斯坦', 'Da Nang，越南']);
  });

  it('are written out in a list where the short name is only letters, and stand without a remark in brackets', () => {
    const names = ['Vietnam', 'United States', 'United Kingdom', 'Taiwan', 'Hong Kong', 'Palestine', 'Myanmar', "Côte d'Ivoire"];
    const shown = (locale: AppLocale, catalog: unknown) => { setActiveLocale(locale, catalog as Catalog); return [...names.map(countryName), placeWithCountry('Hue', 'Vietnam')]; };
    assert.deepEqual(shown('es', es), ['Vietnam', 'Estados Unidos', 'Reino Unido', 'Taiwán', 'Hong Kong', 'Palestina', 'Myanmar', 'Côte d’Ivoire', 'Hue, Vietnam']);
    assert.deepEqual(shown('pt', pt), ['Vietnã', 'Estados Unidos', 'Reino Unido', 'Taiwan', 'Hong Kong', 'Palestina', 'Mianmar', 'Costa do Marfim', 'Hue, Vietnã']);
    assert.deepEqual(shown('fr', fr), ['Vietnam', 'États-Unis', 'Royaume-Uni', 'Taïwan', 'Hong Kong', 'Palestine', 'Myanmar', 'Côte d’Ivoire', 'Hue, Vietnam']);
    assert.deepEqual(shown('ja', ja), ['ベトナム', 'アメリカ', 'イギリス', '台湾', '香港', 'パレスチナ', 'ミャンマー', 'コートジボワール', 'Hue、ベトナム']);
    assert.deepEqual(shown('th', th), ['เวียดนาม', 'สหรัฐอเมริกา', 'สหราชอาณาจักร', 'ไต้หวัน', 'ฮ่องกง', 'ปาเลสไตน์', 'เมียนมา', 'โกตดิวัวร์', 'Hue, เวียดนาม']);
    for (const catalog of [es, pt, fr, ja, th]) assert.deepEqual(Object.entries(catalog.countries).filter(([code, name]) => /[（(]/.test(name) && code !== 'SX'), []);
  });
});

describe('matchLocale', () => {
  it('takes the first language on the phone that the app has, whatever the region', () => {
    assert.equal(matchLocale(['de-DE', 'vi-VN', 'en-US']), 'vi');
    assert.equal(matchLocale(['ar_EG']), 'ar');
    assert.equal(matchLocale(['it-IT', 'de']), 'en');
    assert.equal(matchLocale([]), 'en');
    assert.equal(matchLocale(['constructor', null, undefined]), 'en');
    assert.equal(matchLocale(['ko-KR', 'en-US']), 'ko');
    for (const [tag, own] of [['es-419', 'es'], ['es_MX', 'es'], ['pt-BR', 'pt'], ['pt-PT', 'pt'], ['fr-CA', 'fr'], ['ja-JP', 'ja'], ['th-TH', 'th']] as const) assert.equal(matchLocale([tag, 'en-US']), own, tag);
  });

  it('keeps the regional format of a Spanish, Portuguese or French phone', () => {
    for (const [locale, phone] of [['es', 'es-MX'], ['pt', 'pt-PT'], ['fr', 'fr-CA']] as const) {
      setActiveLocale(locale, {}, phone);
      assert.equal(intlLocale(), phone);
    }
    setActiveLocale('pt', {}, 'en-US');
    assert.equal(intlLocale(), 'pt-BR');
  });

  it('reads zh as Simplified Chinese, and gives a reader of Traditional Chinese the next language of the list', () => {
    for (const tag of ['zh', 'zh-CN', 'zh_CN', 'zh-SG', 'zh-Hans', 'zh-Hans-CN', 'zh-Hans-HK', 'zh-Hans-TW']) assert.equal(matchLocale([tag, 'vi-VN']), 'zh', tag);
    for (const tag of ['zh-Hant', 'zh-Hant-TW', 'zh-Hant-CN', 'zh-TW', 'zh-HK', 'zh_MO', 'ZH-tw']) {
      assert.equal(matchLocale([tag, 'vi-VN']), 'vi', tag);
      assert.equal(matchLocale([tag]), 'en', tag);
    }
    // What a browser sends for "zh-TW": the bare "zh" stands for the same person. Somebody who also reads Simplified says so.
    assert.equal(matchLocale(['zh-TW', 'zh', 'en-US', 'en']), 'en');
    assert.equal(matchLocale(['zh-HK', 'zh-CN', 'en']), 'zh');
    assert.equal(matchLocale(['zh-CN', 'zh', 'zh-TW']), 'zh');
  });

  it('writes the dates of somebody who chose 简体中文 on a phone in Traditional Chinese with the signs of the app', () => {
    setActiveLocale('zh', {}, 'zh-Hant-TW');
    assert.equal(intlLocale(), 'zh-CN');
    setActiveLocale('zh', {}, 'zh-Hans-SG');
    assert.equal(intlLocale(), 'zh-Hans-SG');
  });
});

describe('plural rules', () => {
  it('agree with Intl.PluralRules for every shipped language', () => {
    // "1 millón de fotos": Spanish, Portuguese and French have a form of its own for whole millions. No text of ours counts that far, so it is left out on purpose.
    const millions = (locale: AppLocale) => /^(es|pt|fr)$/.test(locale);
    const counts = [...Array.from({ length: 1203 }, (_, i) => i), 0.5, 1.5, 2.5, 10.1, 1_000_000];
    for (const locale of APP_LOCALES) {
      const reference = new Intl.PluralRules(locale);
      for (const count of counts) assert.equal(pluralForm(locale, count), millions(locale) && count === 1_000_000 ? 'other' : reference.select(count), `${locale} ${count}`);
      assert.deepEqual([...pluralForms(locale)].sort(), reference.resolvedOptions().pluralCategories.filter((form) => !(millions(locale) && form === 'many')).sort(), locale);
    }
  });
});
