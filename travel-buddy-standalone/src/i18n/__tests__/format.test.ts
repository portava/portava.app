import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { setActiveLocale } from '../core.ts';
import { formatDate, formatList, formatMoney, formatNumber, formatTime, intlLocale, monthName, setPhoneClock, weekdayName } from '../format.ts';

const plain = (text: string) => text.replace(/[\u202f\u00a0]/g, ' ').replace(/[\u200e\u200f]/g, '');
const day = new Date(2026, 11, 24, 18, 5);
const full: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' };

afterEach(() => { setActiveLocale('en', null); setPhoneClock(null); });

describe('regional format', () => {
  it('follows the region of the phone when the phone is in the app language, and not otherwise', () => {
    setActiveLocale('en', null, 'en-GB');
    assert.equal(formatDate(day, full), '24 Dec 2026');
    setActiveLocale('en', null, 'fr-FR');
    assert.equal(formatDate(day, full), 'Dec 24, 2026');
  });

  it('shows the Gregorian year and 0-9 digits for a phone set to Saudi Arabia or Egypt', () => {
    for (const phone of ['ar-SA', 'ar-EG', 'ar-SA-u-ca-islamic']) {
      setActiveLocale('ar', {}, phone);
      assert.match(plain(formatDate(day, full)), /2026/, phone);
      assert.equal(formatNumber(1234.5).replace(/\D/g, ''), '12345', phone);
    }
    assert.equal(intlLocale(), 'ar-SA-u-ca-gregory-nu-latn');
  });
});

describe('time of day', () => {
  it("uses the phone's 12/24-hour setting in every language, and the region when the phone does not say", () => {
    assert.equal(plain(formatTime(day)), '6:05 PM');
    setPhoneClock(true);
    assert.equal(plain(formatTime(day)), '18:05');
    assert.equal(formatTime(new Date(2026, 0, 1, 0, 5), { hour: '2-digit', minute: '2-digit' }), '00:05');
    setActiveLocale('vi', {}, 'vi-VN');
    assert.equal(formatTime(day), '18:05');
    setPhoneClock(false);
    assert.match(formatTime(day), /6:05/);
  });

  it('does not add an hour to a date without one', () => {
    setPhoneClock(true);
    assert.equal(formatDate(day, full), 'Dec 24, 2026');
  });
});

describe('names, lists and money', () => {
  it('gives month and weekday names in the language of the app', () => {
    assert.deepEqual([monthName(11), weekdayName(0), weekdayName(6)], ['December', 'Sun', 'Sat']);
    setActiveLocale('vi', {});
    assert.match(monthName(11).toLowerCase(), /tháng 12/);
  });

  it('joins a list', () => {
    assert.deepEqual([[], ['A'], ['A', 'B'], ['A', 'B', 'C']].map(formatList), ['', 'A', 'A and B', 'A, B and C']);
  });

  it('writes money with its currency and survives an unknown code', () => {
    assert.equal(formatMoney(12, 'USD'), '$12.00');
    setActiveLocale('vi', {});
    assert.match(plain(formatMoney(50000, 'VND')), /^50\.000 ₫$/);
    assert.match(formatMoney(5, 'not-a-code'), /not-a-code/);
  });
});
