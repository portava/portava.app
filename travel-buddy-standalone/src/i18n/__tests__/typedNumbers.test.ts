import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { setActiveLocale } from '../core.ts';
import { asTyped, latinDigits, lowerLimit, numberProblem, parseTypedCoordinate, parseTypedInteger, parseTypedNumber, plainNumber, setPhoneDecimalSign } from '../typedNumbers.ts';
import { formatMoney } from '../format.ts';
import { vi } from '../catalogs/vi/index.ts';
import { ar } from '../catalogs/ar/index.ts';

/** The app in English on a phone with this region: the keypad follows the phone, not the app. */
const phone = (tag: string | null) => { setActiveLocale('en', null, tag); setPhoneDecimalSign(null); };
afterEach(() => phone(null));

const PHONES = ['en-US', 'en-GB', 'en-IN', 'en-VN', 'vi-VN', 'fr-FR', 'de-DE', 'de-CH', 'ar-EG', 'ar-SA', 'fa-IR'];

describe('a number that a person types', () => {
  it('reads the wide signs of a Chinese keyboard', () => {
    assert.deepEqual([parseTypedNumber('１２．５', 2), parseTypedNumber('１，２３４', 0), parseTypedNumber('12。5', 2), parseTypedInteger('２０')], [12.5, 1234, 12.5, 20]);
    assert.deepEqual(['１９：００', '２０２６－１２－２４　０９：３０', '＋８４（９０）', 'ＡＢ１２'].map(latinDigits), ['19:00', '2026-12-24 09:30', '+84(90)', 'AB12']);
  });

  it('reads what the keypad of a Vietnamese and an Arabic phone gives', () => {
    for (const tag of ['en-US', 'vi-VN', 'ar-EG']) {
      phone(tag);
      const read = { '12,5': 12.5, '12.5': 12.5, '١٢٫٥': 12.5, '١٢': 12, '۱۲٫۵': 12.5, '12,50': 12.5, '0,125': 0.125, '1.234.567': 1234567, '1,234,567': 1234567, '1.234,50': 1234.5, '1,234.50': 1234.5, '١٬٢٣٤٫٥٠': 1234.5, '1 234,5': 1234.5, "1'234.5": 1234.5, ' 7 ': 7, '7,': 7, ',5': 0.5, '-3': -3, '−3': -3, '007': 7, '12,34,567': 1234567 };
      for (const [typed, value] of Object.entries(read)) assert.equal(parseTypedNumber(typed, 3), value, `${tag} ${typed}`);
    }
  });

  it('reads one sign with three digits behind it by what the field can hold, on every phone', () => {
    for (const tag of PHONES) {
      phone(tag);
      for (const typed of ['2.500', '2,500', '٢٬٥٠٠', '2 500', "2'500"]) {
        assert.equal(parseTypedInteger(typed), 2500, `${typed} people on ${tag}`);
        assert.equal(parseTypedNumber(typed, 2), 2500, `${typed} dollars on ${tag}`);
      }
      // What such a field cannot hold is refused, not rounded and not multiplied.
      assert.deepEqual(['2.5', '0.125', '1234.567', '12,3456', '١٫٢٣٤'].map(parseTypedInteger), [null, null, null, null, null], tag);
      assert.deepEqual(['2.5', '0.125', '1234.567', '12,3456', '١٫٢٣٤'].map((typed) => parseTypedNumber(typed, 2)), [2.5, null, null, null, null], tag);
      assert.deepEqual(['12.0', '12.', '0.500', '12.5000'].map((typed) => [parseTypedInteger(typed), parseTypedNumber(typed, 2)]), [[12, 12], [12, 12], [null, 0.5], [null, 12.5]], tag);
    }
  });

  it('asks again where three decimals are possible and the app and the phone use different signs', () => {
    const dinars = (tag: string) => { phone(tag); return ['1.250', '1,250', '1.25', '1250', '1.250,500'].map((typed) => parseTypedNumber(typed, 3)); };
    assert.deepEqual(dinars('en-US'), [1.25, 1250, 1.25, 1250, 1250.5]);
    assert.deepEqual(dinars('de-DE'), [null, null, 1.25, 1250, 1250.5]); // the English app writes 1.250 for what the keypad writes 1,250
    setActiveLocale('vi', vi, 'vi-VN');
    assert.deepEqual(['1.250', '1,250'].map((typed) => parseTypedNumber(typed, 3)), [1250, 1.25]);
  });

  it('is nothing, and never NaN, when it is unclear or no number', () => {
    for (const typed of ['', ' ', '.', '-', 'abc', '12 people', '1,2,3', '1.2.3', '1,234,5', '1.234.56', '1,23,4', '12.34.56', '1.234,567,8', '$5', '1e3', '--5', '5-', '٫', null, undefined]) {
      for (const decimals of [0, 2, 3, Infinity]) assert.equal(parseTypedNumber(typed, decimals), null, String(typed));
      if (typed) assert.equal(plainNumber(typed, 2), typed.trim() && 'NaN', typed); // so that the pattern of the screen refuses it
    }
    assert.deepEqual(['20', '1.000,0', '45,9', '99999999999999999999', 'ten', ''].map(parseTypedInteger), [20, 1000, null, null, null, null]);
  });

  it('reads back every number that the app puts into a field, and every amount that it shows', () => {
    for (const tag of PHONES) {
      for (const [locale, catalog] of [['en', null], ['vi', vi], ['ar', ar]] as const) {
        setActiveLocale(locale, catalog, tag); setPhoneDecimalSign(null);
        for (const value of [0, 0.5, 5, 12.5, 12.345, 0.125, 999.99, 1.25, 150000]) {
          assert.equal(parseTypedNumber(asTyped(value), 3), value, `${locale} ${tag} ${asTyped(value)}`);
          assert.equal(parseTypedNumber(asTyped(value), Infinity), value, `${locale} ${tag} ${asTyped(value)}`);
        }
        for (const [value, currency, decimals] of [[1500, 'USD', 2], [2500.5, 'USD', 2], [150000, 'VND', 0], [1250500, 'VND', 0]] as const) {
          const shown = formatMoney(value, currency, { minimumFractionDigits: 0, maximumFractionDigits: decimals }).replace(/[^\d.,\s]/g, '');
          assert.equal(parseTypedNumber(shown, decimals), value, `${locale} ${tag} ${shown}`);
        }
      }
    }
    phone('vi-VN');
    assert.deepEqual([asTyped(12.5), asTyped('12.50'), asTyped(150000), asTyped(33.3333, 2)], ['12,5', '12,50', '150000', '33,33']);
  });

  it("takes the decimal sign from the phone's own settings when they name one", () => {
    phone('en-VN');
    setPhoneDecimalSign(',');
    assert.equal(asTyped(12.5), '12,5');
    setPhoneDecimalSign('\u066b'); // Egypt's sign is not on every keypad
    assert.equal(asTyped(12.5), '12.5');
  });

  it('gives a pattern check the number as code writes it', () => {
    phone('vi-VN');
    assert.deepEqual(['12,50', '1.234,5', '٣', '007', '+5', '−2,5', ' '].map((typed) => plainNumber(typed, 2)), ['12.50', '1234.5', '3', '7', '5', '-2.5', '']);
  });

  it('tells which field holds no number, and gives an example that it reads itself', () => {
    phone('de-DE');
    assert.equal(numberProblem(['Min age', ''], ['Max age', ' '], ['Price', '12,50', 2]), null);
    assert.equal(numberProblem(['Min age', '18'], ['Max age', '35 y']), 'Max age: enter a number such as 20.');
    assert.equal(numberProblem(['Price', '12,,50', 2]), 'Price: enter a number such as 12,50.');
    assert.equal(numberProblem(['Price', '-5', 2]), 'Price: enter a number such as 12,50.');
    for (const tag of PHONES) for (const decimals of [0, 1, 2, 3]) {
      phone(tag);
      const example = /such as (.*)\.$/.exec(numberProblem(['x', '?', decimals])!)![1];
      assert.notEqual(parseTypedNumber(example, decimals), null, `${tag} ${example}`);
    }
  });

  it('reads "18+" in a field that is a lower limit', () => {
    assert.deepEqual(['18+', '18 +', '١٨+', '18', '+', '18-35', ''].map((typed) => parseTypedInteger(lowerLimit(typed))), [18, 18, 18, 18, null, null, null]);
    assert.equal(parseTypedInteger('35+'), null); // as an upper limit it says the opposite
  });
});

describe('codes, phone numbers and places', () => {
  it('get the digits 0-9 and lose the invisible marks that come with copied text, and nothing else', () => {
    assert.equal(latinDigits('٠٩٠١ ٢٣٤ ٥٦٧'), '0901 234 567');
    assert.equal(latinDigits('\u2068+۸۴ 90-12\u2069\u200f'), '+84 90-12');
    assert.equal(latinDigits('VN-١٢٣ Hội An ½'), 'VN-123 Hội An ½');
    assert.equal(latinDigits('๐๑๒๓๔ ๕๖๗๘๙ ฿'), '01234 56789 ฿');
    assert.equal(latinDigits('０９０－１２３４'), '090-1234');
  });

  it('are never read as thousands', () => {
    for (const tag of ['en-US', 'vi-VN', 'ar-EG']) {
      phone(tag);
      assert.deepEqual(['16.054', '16,054', '١٦٫٠٥٤', '-73.9857', '−73,9857', '16.0544° N', '1000', 'north', '', 16.1].map(parseTypedCoordinate), [16.054, 16.054, 16.054, -73.9857, -73.9857, 16.0544, 1000, null, null, 16.1], tag);
    }
  });

  it('south and west are below zero, and half a coordinate is none', () => {
    assert.deepEqual(['33.9649 S', '33,9649°S', '118.24 w', '18.6017 E'].map(parseTypedCoordinate), [-33.9649, -33.9649, -118.24, 18.6017]);
    assert.deepEqual(['33°57\'53"S', '-33.96 S', '16.05, 108.2', '16.05x'].map(parseTypedCoordinate), [null, null, null, null]);
    // West is "oeste" and "ouest". Elsewhere "O" may be the German east, so it is not guessed.
    assert.equal(parseTypedCoordinate('118,24° O'), null);
    for (const locale of ['es', 'pt', 'fr'] as const) { setActiveLocale(locale, {}); assert.deepEqual(['118,24° O', '118.24 o', '18,6° E'].map(parseTypedCoordinate), [-118.24, -118.24, 18.6], locale); }
    setActiveLocale('pt', {}); assert.equal(parseTypedCoordinate('18,6° L'), 18.6, 'east is "leste"'); setActiveLocale('es', {}); assert.equal(parseTypedCoordinate('18,6° L'), null);
  });
});

describe('a date that a person types', () => {
  it('has one hint in a language: the same letters in the empty field and in every sentence that asks for a date', async () => {
    const { en } = await import('../catalogs/en/index.ts');
    const asking = Object.entries(en).flatMap(([area, texts]) => Object.entries(texts).filter(([, text]) => String(text).includes('YYYY-MM-DD')).map(([key]) => [area, key] as const));
    assert.ok(asking.length >= 7, `only ${asking.length}`);
    const HINT: Record<string, string> = { es: 'AAAA-MM-DD', pt: 'AAAA-MM-DD', fr: 'AAAA-MM-JJ' };
    for (const locale of ['vi', 'ar', 'ko', 'zh', 'es', 'pt', 'fr', 'ja', 'th']) {
      const texts = (await import(`../catalogs/${locale}/index.ts`))[locale] as Record<string, Record<string, unknown>>;
      assert.equal(texts.time!.dateHint, HINT[locale] ?? 'YYYY-MM-DD', locale);
      assert.deepEqual(asking.filter(([area, key]) => !String(texts[area]?.[key]).includes(String(texts.time!.dateHint))).map((at) => at.join('.')), [], locale);
    }
  });
});
