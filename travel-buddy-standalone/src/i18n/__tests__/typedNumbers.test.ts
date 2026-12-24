import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { setActiveLocale } from '../core.ts';
import { asTyped, latinDigits, parseTypedCoordinate, parseTypedInteger, parseTypedNumber, plainNumber, typedNumberText } from '../typedNumbers.ts';

/** The app in English on a phone with this region: the keypad follows the phone, not the app. */
const phone = (tag: string | null) => setActiveLocale('en', null, tag);
afterEach(() => phone(null));

const PHONES = ['en-US', 'en-GB', 'en-IN', 'en-VN', 'vi-VN', 'fr-FR', 'de-DE', 'de-CH', 'ar-EG', 'ar-SA', 'fa-IR'];

describe('a number that a person types', () => {
  it('reads what the keypad of a Vietnamese and an Arabic phone gives', () => {
    for (const tag of ['en-US', 'vi-VN', 'ar-EG']) {
      phone(tag);
      const read = { '12,5': 12.5, '12.5': 12.5, '١٢٫٥': 12.5, '١٢': 12, '۱۲٫۵': 12.5, '12,50': 12.5, '0,125': 0.125, '1.234.567': 1234567, '1,234,567': 1234567, '1.234,50': 1234.5, '1,234.50': 1234.5, '١٬٢٣٤٫٥٠': 1234.5, '1 234,5': 1234.5, "1'234.5": 1234.5, ' 7 ': 7, '7,': 7, ',5': 0.5, '-3': -3, '−3': -3, '007': 7, '12,34,567': 1234567 };
      for (const [typed, value] of Object.entries(read)) assert.equal(parseTypedNumber(typed), value, `${tag} ${typed}`);
    }
  });

  it("reads one sign with three digits behind it the way the phone writes numbers: 150.000 dong are not 150", () => {
    const both = (tag: string) => { phone(tag); return ['150.000', '150,000', '1.234', '1,234'].map(parseTypedNumber); };
    assert.deepEqual(both('vi-VN'), [150000, 150, 1234, 1.234]);
    assert.deepEqual(both('en-US'), [150, 150000, 1.234, 1234]);
    assert.deepEqual(both('en-VN'), [150, 150000, 1.234, 1234]); // English words, English signs, also in Vietnam
  });

  it('is nothing, and never NaN, when it is unclear or no number', () => {
    for (const typed of ['', ' ', '.', '-', 'abc', '12 people', '1,2,3', '1.2.3', '1,234,5', '1.234.56', '1,23,4', '12.34.56', '1.234,567,8', '$5', '1e3', '--5', '5-', '٫', null, undefined]) {
      assert.equal(parseTypedNumber(typed), null, String(typed));
      if (typed) assert.equal(plainNumber(typed), typed.trim(), typed); // so that the pattern of the screen refuses it
    }
    assert.deepEqual(['20', '1.000,0', '45,9', '99999999999999999999', 'ten', ''].map(parseTypedInteger), [20, 1000, 45, null, null, null]);
  });

  it('reads back every number that the app puts into a field, and every one that the phone itself writes', () => {
    for (const tag of PHONES) {
      phone(tag);
      for (const value of [0, 0.5, 5, 12.5, 12.345, 0.125, 999.99, 1234, 1234.5, 150000, 1234567.89]) {
        assert.equal(parseTypedNumber(asTyped(value)), value, `${tag} ${asTyped(value)}`);
        assert.equal(parseTypedNumber(value.toLocaleString(tag)), value, `${tag} ${value.toLocaleString(tag)}`);
      }
    }
    phone('vi-VN');
    assert.deepEqual([asTyped(12.5), asTyped('12.50'), asTyped(150000)], ['12,5', '12,50', '150000']);
  });

  it('gives a pattern check the number as code writes it', () => {
    phone('vi-VN');
    assert.deepEqual(['12,50', '1.234,5', '٣', '007', '+5', '−2,5'].map(plainNumber), ['12.50', '1234.5', '3', '7', '5', '-2.5']);
    assert.equal(typedNumberText('12,50'), '12.50');
  });
});

describe('codes, phone numbers and places', () => {
  it('get the digits 0-9 and lose the invisible marks that come with copied text, and nothing else', () => {
    assert.equal(latinDigits('٠٩٠١ ٢٣٤ ٥٦٧'), '0901 234 567');
    assert.equal(latinDigits('\u2068+۸۴ 90-12\u2069\u200f'), '+84 90-12');
    assert.equal(latinDigits('VN-١٢٣ Hội An ½'), 'VN-123 Hội An ½');
  });

  it('are never read as thousands', () => {
    for (const tag of ['en-US', 'vi-VN', 'ar-EG']) {
      phone(tag);
      assert.deepEqual(['16.054', '16,054', '١٦٫٠٥٤', '-73.9857', '−73,9857', '16.0544° N', '1000', 'north', ''].map(parseTypedCoordinate), [16.054, 16.054, 16.054, -73.9857, -73.9857, 16.0544, 1000, null, null], tag);
    }
  });
});
