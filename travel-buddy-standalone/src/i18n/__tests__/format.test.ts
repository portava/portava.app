import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { ar } from '../catalogs/ar/index.ts';
import { vi } from '../catalogs/vi/index.ts'; import { ko } from '../catalogs/ko/index.ts'; import { zh } from '../catalogs/zh/index.ts'; import { es } from '../catalogs/es/index.ts'; import { pt } from '../catalogs/pt/index.ts'; import { fr } from '../catalogs/fr/index.ts'; import { ja } from '../catalogs/ja/index.ts'; import { th } from '../catalogs/th/index.ts';
import { setActiveLocale, type Catalog } from '../core.ts'; import { APP_LOCALES, type AppLocale } from '../locales.ts';
import * as f from '../format.ts';
import { formatDate, formatList, formatMoney, formatNumber, formatTime, intlLocale, monthName, setPhoneClock, setPhoneFirstWeekday, weekdayName } from '../format.ts';

const plain = (text: string) => text.replace(/[\u202f\u00a0]/g, ' ').replace(/[\u200e\u200f\u2068\u2069]/g, '');
const day = new Date(2026, 11, 24, 18, 5);
const full: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' };
/** The app in this language, on a phone with this region. */
const inLanguage = (locale: AppLocale, phone: string | null = null) =>
  setActiveLocale(locale, ({ en: null, vi, ar, ko, zh, es, pt, fr, ja, th } as Record<AppLocale, Catalog | null>)[locale], phone);

const zone = process.env.TZ;
afterEach(() => {
  setActiveLocale('en', null); setPhoneClock(null); setPhoneFirstWeekday(null);
  mock.restoreAll();
  if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
});

describe('regional format', () => {
  it('follows the region of the phone when the phone is in the app language, and not otherwise', () => {
    setActiveLocale('en', null, 'en-GB');
    assert.equal(formatDate(day, full), '24 Dec 2026');
    setActiveLocale('en', null, 'fr-FR');
    assert.equal(formatDate(day, full), 'Dec 24, 2026');
    inLanguage('vi', 'vi-VN');
    assert.equal(formatDate(day, full), '24 thg 12, 2026');
  });

  it('writes a date in figures in the order of the phone where the app is in English for lack of its language', () => {
    const moment = new Date(2026, 11, 4, 19, 0);
    const shown = (tag: string | null) => { setActiveLocale('en', null, tag); return [formatDate(moment), f.formatDateTime(moment), formatDate(moment, { month: 'short', day: 'numeric' }), formatDate(moment, { month: 'numeric', day: 'numeric' })].map(plain); };
    const american = ['12/4/2026', '12/4/2026, 7:00:00 PM', 'Dec 4', '12/4'];
    for (const tag of [null, 'en-US', 'fil-PH', 'xx']) assert.deepEqual(shown(tag), american, String(tag));
    for (const tag of ['de-DE', 'fr-FR', 'vi-VN', 'ar-SA', 'th-TH']) assert.deepEqual(shown(tag), ['04/12/2026', '04/12/2026, 7:00:00 pm', 'Dec 4', '04/12'], tag);
    assert.equal(shown('ja-JP')[0], '2026-12-04');
    setPhoneClock(true);
    assert.equal(shown('de-DE')[1], '04/12/2026, 19:00:00');
  });

  it('shows the Gregorian year and 0-9 digits for a phone set to Saudi Arabia or Egypt', () => {
    for (const phone of ['ar-SA', 'ar-EG', 'ar-SA-u-ca-islamic', 'ar-SA-u-nu-arab']) {
      inLanguage('ar', phone);
      assert.equal(plain(formatDate(day, full)), '24 ديسمبر 2026', phone);
      assert.equal(plain(formatNumber(1234.5)), '1,234.5', phone);
      assert.match(intlLocale(), /^ar\b.*-u-ca-gregory-nu-latn$/, phone);
    }
    // An iPhone does not listen to "-nu-latn".
    const own = Number.prototype.toLocaleString;
    mock.method(Number.prototype, 'toLocaleString', function (this: number, tag: string, options: Intl.NumberFormatOptions) {
      return own.call(this, tag.replace('-nu-latn', '-nu-arab'), options);
    });
    assert.match(own.call(1234.5, 'ar-EG-u-nu-arab'), /١/);
    assert.equal(plain(formatNumber(1234.5)), '1,234.5');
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

  it('leaves the minutes out of a full hour only where the hour still reads as a time', () => {
    const eight = new Date(2026, 0, 1, 20), half = new Date(2026, 0, 1, 20, 30);
    const shown = () => [f.formatHour(eight), f.formatHour(half), f.formatHours('6am–12pm', 6, 12), f.uses24HourClock()].map((x) => (typeof x === 'string' ? plain(x) : x));
    assert.deepEqual(shown(), ['8 PM', '8:30 PM', '6am–12pm', false]);
    setPhoneClock(true);
    assert.deepEqual(shown(), ['20:00', '20:30', '06:00–12:00', true]);
    setPhoneClock(null); inLanguage('vi', 'vi-VN');
    assert.deepEqual(shown(), ['20:00', '20:30', '6:00–12:00', true]);
    inLanguage('ar', 'ar-EG');
    assert.deepEqual(shown(), ['8 م', '8:30 م', '6 ص–12 م', false]);
  });

  it('keeps the 24-hour hours and stored days that English shows on every phone, and writes them out in other languages', () => {
    const late = Date.UTC(2026, 9, 23, 19, 5);
    const shown = () => [f.formatStoredClock('19:05'), f.formatClock(late, { timeZone: 'UTC' }), f.formatStoredDay('2026-10-23'), f.formatDayFirst(late, { weekday: 'short', year: 'numeric', timeZone: 'UTC' }), f.formatStoredInstant('2026-10-23T19:05:00Z'), f.formatUtc(late)].map(plain);
    for (const clock of [null, false, true]) {
      setPhoneClock(clock);
      assert.deepEqual(shown(), ['19:05', '19:05', '2026-10-23', 'Fri 23 Oct 2026', '2026-10-23T19:05:00Z', 'Fri, 23 Oct 2026 19:05:00 GMT']);
    }
    setPhoneClock(false); inLanguage('vi', 'vi-VN');
    assert.deepEqual(shown(), ['07:05 CH', '07:05 CH', '23 thg 10, 2026', 'Thứ 6, 23 thg 10, 2026', '07:05 CH UTC Thứ 6, 23 thg 10, 2026', '07:05 CH UTC Thứ 6, 23 thg 10, 2026']);
    setPhoneClock(true); inLanguage('ar', 'ar-SA');
    assert.deepEqual(shown(), ['19:05', '19:05', '23 أكتوبر 2026', 'الجمعة، 23 أكتوبر 2026', 'الجمعة، 23 أكتوبر 2026، 19:05 UTC', 'الجمعة، 23 أكتوبر 2026، 19:05 UTC']);
  });
});

describe('days in different time zones', () => {
  // A flight from Ho Chi Minh City to Los Angeles lands before it took off, and crosses the date line.
  const takeoff = '2026-07-01T01:00:00+07:00', landing = '2026-06-30T20:00:00-07:00';
  const at = (when: string, timeZone: string) => plain(f.formatDateTime(when, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone }));

  it('shows each end of a flight over the date line on the clock that is asked for', () => {
    assert.deepEqual([at(takeoff, 'Asia/Ho_Chi_Minh'), at(landing, 'America/Los_Angeles')], ['Jul 1, 1:00 AM', 'Jun 30, 8:00 PM']);
    const range = (timeZone: string) => f.formatDateRange(takeoff, landing, { ...full, timeZone });
    assert.deepEqual([range('Asia/Ho_Chi_Minh'), range('America/Los_Angeles'), range('UTC')], ['Jul 1, 2026', 'Jun 30, 2026', 'Jun 30 – Jul 1, 2026']);
  });

  it('follows the clocks that go forward and back in Los Angeles', () => {
    const hour = (when: string) => plain(formatTime(when, { hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles', timeZoneName: 'short' }));
    assert.deepEqual(['2026-03-08T09:30Z', '2026-03-08T10:30Z', '2026-11-01T08:30Z', '2026-11-01T09:30Z'].map(hour), ['1:30 AM PST', '3:30 AM PDT', '1:30 AM PDT', '1:30 AM PST']);
  });

  it('goes with the phone when that is taken to another zone, and names the same stored day, month and weekday in all of them', () => {
    const noon = Date.UTC(2026, 6, 1, 12);
    const hours = ['America/Los_Angeles', 'Asia/Ho_Chi_Minh', 'Pacific/Kiritimati'].map((name) => {
      process.env.TZ = name;
      inLanguage('vi', 'vi-VN');
      assert.deepEqual([f.formatStoredDay('2026-08-01'), monthName(0, 'short'), monthName(11, 'short'), weekdayName(0), weekdayName(6), f.formatStoredClock('09:30')],
        ['1 thg 8, 2026', 'Tháng 1', 'Tháng 12', 'CN', 'Thứ 7', '09:30'], name);
      return formatTime(noon);
    });
    assert.deepEqual(hours, ['5:00', '19:00', '2:00']);
  });

  it('writes what both ends of a range share only once, also in a language that puts the day first', () => {
    const range = (from: string, to: string) => plain(f.formatDateRange(`${from}T00:00Z`, `${to}T00:00Z`, { ...full, timeZone: 'UTC' }));
    const ranges = () => [range('2026-06-22', '2026-06-26'), range('2026-06-22', '2026-07-04'), range('2026-12-30', '2027-01-02'), range('2026-08-01', '2027-08-01'), range('2026-06-22', '2026-06-22')];
    assert.deepEqual(ranges(), ['Jun 22–26, 2026', 'Jun 22 – Jul 4, 2026', 'Dec 30, 2026 – Jan 2, 2027', 'Aug 1, 2026 – Aug 1, 2027', 'Jun 22, 2026']);
    inLanguage('vi');
    assert.deepEqual(ranges(), ['22–26 thg 6, 2026', '22 thg 6 – 4 thg 7, 2026', '30 thg 12, 2026 – 2 thg 1, 2027', '1 thg 8, 2026 – 1 thg 8, 2027', '22 thg 6, 2026']);
  });
});

/**
 * Runs something on a phone whose engine counts the local time of every date with one distance from UTC, the one the zone
 * has today. That is what Hermes does; Intl beside it knows what the zone did in other years.
 */
function onHermes<T>(zone: string, hoursToday: number, run: (Phone: DateConstructor) => T): T {
  const Real = Date, before = process.env.TZ, shift = hoursToday * 3_600_000;
  class Phone extends Real {
    constructor(...parts: number[]) {
      if (parts.length > 1) super(Real.UTC(...parts as [number, number]) - shift);
      else if (typeof parts[0] === 'string' && /T[\d:]+$/.test(parts[0])) super(Real.parse(`${parts[0]}Z`) - shift);
      else super(...parts as []);
    }
    private get here() { return new Real(this.getTime() + shift); }
    getFullYear() { return this.here.getUTCFullYear(); }
    getMonth() { return this.here.getUTCMonth(); }
    getDate() { return this.here.getUTCDate(); }
    getHours() { return this.here.getUTCHours(); }
    getMinutes() { return this.here.getUTCMinutes(); }
  }
  process.env.TZ = zone; globalThis.Date = Phone as unknown as DateConstructor;
  try { return run(globalThis.Date); } finally { globalThis.Date = Real; if (before === undefined) delete process.env.TZ; else process.env.TZ = before; }
}

describe('on the engine of the phone', () => {
  const long = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' } as const;

  it('a day without a time stays the day it is', () => {
    // Singapore was 7:30 ahead of UTC until 1982 and is 8 ahead today.
    const [birthday, stored, range] = onHermes('Asia/Singapore', 8, (Phone) => [
      formatDate(new Phone('1975-05-12T00:00:00'), long), formatDate(new Phone(1975, 4, 12), long),
      f.formatDateRange(new Phone(1975, 4, 12), new Phone(1975, 4, 14), { month: 'short', day: 'numeric' }),
    ]);
    assert.deepEqual([birthday, stored, range], ['Monday, May 12, 1975', 'Monday, May 12, 1975', 'May 12–14']);
  });

  it('months, weekdays and hours have their own names', () => {
    // Vancouver has stayed 7 behind UTC since the autumn of 2026; that January it was 8 behind.
    const names = onHermes('America/Vancouver', -7, () => [monthName(0), f.monthTitle(2026, 0), weekdayName(0, 'long'), f.formatHour(...f.atHour(22)), String(f.uses24HourClock())]);
    assert.deepEqual(names, ['January', 'January 2026', 'Sunday', '10 PM', 'false']);
  });

  it('a stored day is the same one on both sides of the date line, and a moment is not', () => {
    for (const zone of ['Pacific/Honolulu', 'UTC', 'Asia/Ho_Chi_Minh', 'Pacific/Auckland']) onHermes(zone, { 'Pacific/Honolulu': -10, UTC: 0, 'Asia/Ho_Chi_Minh': 7, 'Pacific/Auckland': 13 }[zone]!, () => {
      assert.equal(formatDate('2026-12-24', long), 'Thursday, December 24, 2026', zone);
    });
    assert.equal(onHermes('Asia/Ho_Chi_Minh', 7, () => formatDate('2026-12-24T18:30:00Z', long)), 'Friday, December 25, 2026');
  });
});

describe('what cannot be read', () => {
  it('is never "Invalid Date", in any language', () => {
    for (const locale of APP_LOCALES) {
      inLanguage(locale);
      for (const bad of ['', 'soon', '2026-13-45T99:00', NaN, new Date(NaN)]) {
        assert.deepEqual([formatDate(bad, full), formatTime(bad), f.formatDateTime(bad), f.formatHour(bad), f.formatClock(bad), f.formatDayFirst(bad, { year: 'numeric' })], ['', '', '', '', '', ''], `${locale} ${String(bad)}`);
        assert.equal(f.formatDateRange(bad, day, full), formatDate(day, full));
      }
      assert.deepEqual([f.formatStoredInstant('soon'), f.formatStoredDay('soon'), f.formatStoredClock('late'), f.formatDecimal('?'), f.formatDecimal('')], ['soon', 'soon', 'late', '?', '']);
    }
  });
});

describe('how long, how long ago', () => {
  it('is in English what the screens wrote themselves', () => {
    for (const phone of [null, 'en-GB', 'en-IN']) {
      inLanguage('en', phone);
      for (const n of [0, 1, 2, 5, 45, 90]) {
        const s = n === 1 ? '' : 's';
        assert.deepEqual([f.formatSpan(n, 'minute'), f.formatSpan(n, 'hour', 'short'), f.formatSpan(n, 'day', 'long'), f.formatAgo(n, 'minute'), f.formatAgo(n, 'hour', 'medium'), f.formatAgo(n, 'day', 'long'), f.formatAhead(n, 'minute'), f.formatMinutesAway(n), f.formatLeft(f.formatSpan(n, 'hour'))],
          [`${n}m`, `${n} h`, `${n} day${s}`, `${n}m ago`, `${n} hr ago`, `${n} day${s} ago`, `in ${n} min`, `${n} minute${s} away`, `${n}h left`]);
      }
    }
    assert.deepEqual([f.formatHoursMinutes(3, 5), f.formatHoursMinutes(1, 30, 'short'), f.formatCountdown(3, 'hour', 5), f.formatCountdown(12, 'minute', 9), f.formatSpanRange(10, 20, 'minute', 'short'), f.formatSpanRange(40, null, 'minute', 'short'), f.formatSpan('1.0', 'second', 'long')],
      ['3h 5m', '1 h 30 min', '3h 05m', '12m 09s', '10–20 min', '40+ min', '1.0 seconds']);
    assert.deepEqual([f.dayWord(-1), f.dayWord(0), f.dayWord(1), f.justNow(), f.justNow('alone'), f.justNow('tiny')], ['Yesterday', 'Today', 'Tomorrow', 'just now', 'Just now', 'now']);
  });

  it('has the plurals of Vietnamese and Arabic, as the Unicode tables have them', () => {
    for (const locale of ['vi', 'ar'] as const) {
      inLanguage(locale);
      const table = new Intl.RelativeTimeFormat(`${locale}-u-nu-latn`, { numeric: 'always' });
      for (const unit of ['second', 'minute', 'hour', 'day', 'week'] as const) {
        for (let n = 0; n <= 210; n++) assert.equal(f.formatAgo(n, unit), table.format(-n, unit).replace('ثوانِ', 'ثوانٍ'), `${locale} ${n} ${unit}`);
      }
    }
    assert.deepEqual([1, 2, 5, 11, 100].map((n) => f.formatSpan(n, 'day', 'long')), ['يوم واحد', 'يومان', '5 أيام', '11 يومًا', '100 يوم']);
    // A range never uses the forms for one and two, which have no number in them; nor does a fraction.
    assert.deepEqual([f.formatSpanRange(1, 2, 'hour', 'long'), f.formatSpan(1.5, 'hour', 'long'), f.formatSpan('2.0', 'second', 'long')], ['1–2 ساعات', '1.5 ساعة', '2.0 ثانية']);
  });

  it('keeps the sign of a time that is over, in front of the number', () => {
    assert.deepEqual([f.formatSpan('−90', 'minute'), f.formatSpan('+30', 'minute'), f.formatCountdown('−3', 'hour', 5), f.formatDecimal(-4.5)], ['−90m', '+30m', '−3h 05m', '-4.5']);
    inLanguage('vi');
    assert.deepEqual([f.formatSpan('−90', 'minute'), f.formatDecimal(-4.5)], ['−90 phút', '-4,5']);
    inLanguage('ar');
    assert.ok([f.formatSpan('−90', 'minute'), f.formatSpan('+30', 'minute'), f.formatDecimal(-4.5)].every((text) => /^\u200e[-+−]\d/.test(text)));
  });
});

describe('names, lists and numbers', () => {
  it('gives month and weekday names in the language of the app', () => {
    assert.deepEqual([monthName(11), weekdayName(0), weekdayName(6)], ['December', 'Sun', 'Sat']);
    setActiveLocale('vi', {});
    assert.match(monthName(11).toLowerCase(), /tháng 12/);
  });

  it('joins a list', () => {
    assert.deepEqual([[], ['A'], ['A', 'B'], ['A', 'B', 'C']].map(formatList), ['', 'A', 'A and B', 'A, B and C']);
  });

  it('writes ratings, distances and percentages with the digits it was given', () => {
    const shown = () => [f.formatDecimal((4).toFixed(1)), f.formatDistance('1.2', 'km'), f.formatDistance(800, 'm', 'tiny'), f.formatAway(1.5, 'km'), f.formatPercent('4.50'), f.formatCompact('12.0', 'K'), f.formatDecimal(1234567)].map(plain);
    assert.deepEqual(shown(), ['4.0', '1.2 km', '800m', '1.5 km away', '4.50%', '12.0K', '1234567']);
    inLanguage('vi');
    assert.deepEqual(shown(), ['4,0', '1,2 km', '800 m', 'cách 1,5 km', '4,50%', '12,0K', '1234567']);
    inLanguage('ar', 'ar-EG');
    assert.deepEqual(shown(), ['4.0', '1.2 كم', '800 م', 'على بُعد 1.5 كم', '4.50%', '12.0 ألف', '1234567']);
  });
});

describe('money', () => {
  it('writes money with its currency and survives an unknown code', () => {
    assert.equal(formatMoney(12, 'USD'), '$12.00');
    setActiveLocale('vi', {});
    assert.match(plain(formatMoney(50000, 'VND')), /^50\.000 ₫$/);
    assert.match(formatMoney(5, 'not-a-code'), /not-a-code/);
  });

  it('shows English the dollars it always did: as many decimals as the value has, nothing between thousands', () => {
    for (const usd of [0, 5, 12.5, 999.999, 1234.5, 1234567.891, -3]) {
      assert.equal(f.formatUsd(usd.toFixed(2)).replace('-$', '$-'), `$${usd.toFixed(2)}`);
      assert.equal(f.formatWithCode(usd.toFixed(2), 'USD'), `USD ${usd.toFixed(2)}`);
    }
    assert.deepEqual([f.formatUsd(25), f.formatUsd(12.5), f.formatUsd('4.5')], ['$25', '$12.50', '$4.5']); // nobody writes half the cents, unless the caller cut them
    inLanguage('vi');
    assert.deepEqual([f.formatUsd('1234.50'), f.formatUsd(25), f.formatWithCode('1234.50', 'USD'), f.formatWithCode(150000, 'VND')].map(plain), ['1.234,50 US$', '25 US$', '1.234,50 USD', '150.000 VND']);
  });

  it('knows which currencies have no cents', () => {
    assert.deepEqual(['USD', 'VND', 'JPY', 'KWD'].map(f.currencyDecimals), [2, 0, 0, 3]);
    assert.equal(f.currencyDecimals('XXX'), 2); // one table for app and server: lib/currencyDigits.ts
  });
});

describe('calendars', () => {
  it("begins the week where the phone's calendar does, or else where the language is used to", () => {
    const heads = () => f.weekdayOrder().map((weekday) => f.weekdayColumn(weekday));
    assert.deepEqual(heads(), ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']);
    setPhoneFirstWeekday(1);
    assert.deepEqual(heads(), ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']);
    // 1 November 2026 is a Sunday: the first column of a week that starts with it, the last one after a Monday.
    assert.deepEqual([null, 1, 6].map((first) => { setPhoneFirstWeekday(first); return f.daysBefore(new Date(2026, 10, 1).getDay()); }), [0, 6, 1]);
    setPhoneFirstWeekday(null); inLanguage('vi');
    assert.deepEqual(heads(), ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']);
    inLanguage('ar', 'ar-SA');
    assert.deepEqual(heads(), ['س', 'ح', 'ن', 'ث', 'ر', 'خ', 'ج']);
    assert.equal(f.monthTitle(2026, 11), 'ديسمبر 2026');
  });

  it('gives the native wheel of an iPhone the hours, digits and years of the app', () => {
    assert.deepEqual([f.pickerLocale('time'), f.pickerLocale('date')], ['en_US', 'en_US']);
    setPhoneClock(true); inLanguage('en', 'en-GB');
    assert.deepEqual([f.pickerLocale('time'), f.pickerLocale('date')], ['en_GB', 'en_GB']);
    inLanguage('ar', 'ar-SA');
    assert.deepEqual([f.pickerLocale('time'), f.pickerLocale('date')], ['ar_GB@calendar=gregorian;numbers=latn', 'ar@calendar=gregorian;numbers=latn']);
    inLanguage('th', 'th-TH');
    assert.deepEqual([f.pickerLocale('time'), f.pickerLocale('date')], ['th_GB@calendar=gregorian;numbers=latn', 'th_TH@calendar=gregorian;numbers=latn']);
    inLanguage('pt', 'en-US');
    assert.equal(f.pickerLocale('date'), 'pt_BR');
  });
});

describe('Korean and Chinese', () => {
  const range = (from: string, to: string, parts: Intl.DateTimeFormatOptions = full) => plain(f.formatDateRange(`${from}T00:00Z`, `${to}T00:00Z`, { ...parts, timeZone: 'UTC' }));

  it('write a range of days once, also where the day has the same number as its month', () => {
    const ranges = () => [range('2026-06-06', '2026-06-09'), range('2026-06-22', '2026-06-26'), range('2026-06-06', '2026-06-09', { month: 'short', day: 'numeric' }), range('2026-12-30', '2027-01-02'), range('2026-06-22', '2026-07-04')];
    inLanguage('ko');
    assert.deepEqual(ranges(), ['2026년 6월 6–9일', '2026년 6월 22–26일', '6월 6–9일', '2026년 12월 30일 – 2027년 1월 2일', '2026년 6월 22일 – 7월 4일']);
    inLanguage('zh');
    assert.deepEqual(ranges(), ['2026年6月6–9日', '2026年6月22–26日', '6月6–9日', '2026年12月30日 – 2027年1月2日', '2026年6月22日 – 7月4日']);
  });

  it('write hours, days and calendars their own way', () => {
    const eight = new Date(2026, 0, 1, 20), half = new Date(2026, 0, 1, 20, 30);
    const shown = () => [f.formatHour(eight), f.formatHour(half), f.uses24HourClock(), f.monthTitle(2026, 11), formatDate(day, { weekday: 'short', month: 'short', day: 'numeric' }), f.formatStoredDay('2026-08-01'), f.weekdayOrder().map((one) => f.weekdayColumn(one)).join('')].map((x) => (typeof x === 'string' ? plain(x) : x));
    inLanguage('ko', 'ko-KR');
    assert.deepEqual(shown(), ['오후 8시', '오후 8:30', false, '2026년 12월', '12월 24일 (목)', '2026년 8월 1일', '일월화수목금토']);
    inLanguage('zh', 'zh-Hans-CN');
    assert.deepEqual(shown(), ['20:00', '20:30', true, '2026年12月', '12月24日周四', '2026年8月1日', '一二三四五六日']);
    setPhoneClock(false);
    assert.deepEqual([f.formatHour(eight), f.formatHour(half)].map(plain), ['下午8时', '下午8:30']);
  });

  it('count large numbers in ten thousands and hundred millions', () => {
    const shown = () => [f.formatCompact('1.2', 'K'), f.formatCompact('9.9', 'k'), f.formatCompact('10', 'K'), f.formatCompact('12.5', 'K'), f.formatCompact('999', 'K'), f.formatCompact('1.2', 'M'), f.formatCompact('24', 'M'), f.formatCompact('150', 'M'), f.formatCompact('1.2', 'B')];
    inLanguage('ko');
    assert.deepEqual(shown(), ['1.2천', '9.9천', '1만', '1.3만', '99.9만', '120만', '2400만', '1.5억', '12억']);
    inLanguage('zh');
    assert.deepEqual(shown(), ['1.2千', '9.9千', '1万', '1.3万', '99.9万', '120万', '2400万', '1.5亿', '12亿']);
  });

  it('join a list, in Chinese with room beside Latin names only', () => {
    inLanguage('ko');
    assert.deepEqual([['민준', '서연'], ['Ana', 'Ben', 'Chi']].map(formatList), ['민준 및 서연', 'Ana, Ben 및 Chi']);
    inLanguage('zh');
    assert.deepEqual([['小明', '小红'], ['Ana', 'Ben', 'Chi'], ['小明', 'Ben'], ['Đà Nẵng', '河内']].map(formatList), ['小明和小红', 'Ana、Ben 和 Chi', '小明和 Ben', 'Đà Nẵng 和河内']);
  });

  it('have one form for every number, as the Unicode tables have it', () => {
    for (const locale of ['ko', 'zh'] as const) {
      inLanguage(locale);
      const table = new Intl.RelativeTimeFormat(locale, { numeric: 'always' }), closed = (text: string) => text.replace(/ /g, '');
      for (const unit of ['second', 'minute', 'hour', 'day', 'week'] as const) for (const n of [0, 1, 2, 21, 100]) assert.equal(closed(f.formatAgo(n, unit)), closed(table.format(-n, unit)).replace('秒钟', '秒'), `${locale} ${n} ${unit}`);
      assert.match(plain(formatMoney(12.5, 'USD')), /^US\$12\.50$/);
      assert.match(plain(formatMoney(150000, 'VND')), /^₫150,000$/);
    }
  });
});

describe('Spanish, Portuguese, French, Japanese and Thai', () => {
  const PHONES = [['es', 'es-ES'], ['pt', 'pt-BR'], ['fr', 'fr-FR'], ['ja', 'ja-JP'], ['th', 'th-TH']] as const;
  const inEach = (shown: () => unknown) => Object.fromEntries(PHONES.map(([locale, phone]) => { inLanguage(locale, phone); return [locale, shown()]; }));
  const range = (from: string, to: string) => plain(f.formatDateRange(`${from}T00:00Z`, `${to}T00:00Z`, { ...full, timeZone: 'UTC' }));

  it('write days, hours and ranges of days', () => {
    assert.deepEqual(inEach(() => [formatDate(day, full), f.formatHour(new Date(2026, 0, 1, 20)), f.monthTitle(2026, 11), range('2026-06-06', '2026-06-09'), range('2026-06-22', '2026-07-04')].map(plain)), {
      es: ['24 dic 2026', '20:00', 'Diciembre de 2026', '6–9 jun 2026', '22 jun – 4 jul 2026'],
      pt: ['24 de dez. de 2026', '20:00', 'Dezembro de 2026', '6–9 de jun. de 2026', '22 de jun. – 4 de jul. de 2026'],
      fr: ['24 déc. 2026', '20:00', 'Décembre 2026', '6–9 juin 2026', '22 juin – 4 juil. 2026'],
      ja: ['2026年12月24日', '20:00', '2026年12月', '2026年6月6–9日', '2026年6月22日 – 7月4日'],
      th: ['24 ธ.ค. 2026', '20:00', 'ธันวาคม 2026', '6–9 มิ.ย. 2026', '22 มิ.ย. – 4 ก.ค. 2026'],
    });
    setPhoneClock(false);
    assert.deepEqual(inEach(() => plain(f.formatHour(new Date(2026, 0, 1, 20)))), { es: '8 p. m.', pt: '8 PM', fr: '8 PM', ja: '午後8時', th: '8 PM' });
  });

  it('call the first of a month the first in French and Portuguese, in a range too', () => {
    const first = new Date(2026, 5, 1), long: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric' }, short: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
    const said = (locale: AppLocale) => { inLanguage(locale); return [formatDate(first, full), formatDate(first, long), f.formatDateRange(first, new Date(2026, 5, 3), full), f.formatDateRange(new Date(2026, 4, 30), first, short), formatDate(new Date(2026, 5, 11), short), formatDate(new Date(2026, 4, 31), short)].map(plain); };
    assert.deepEqual(said('fr'), ['1er juin 2026', 'lundi 1er juin', '1er–3 juin 2026', '30 mai – 1er juin', '11 juin', '31 mai']);
    assert.deepEqual(said('pt'), ['1º de jun. de 2026', 'segunda-feira, 1º de junho', '1º–3 de jun. de 2026', '30 de mai. – 1º de jun.', '11 de jun.', '31 de mai.']);
    assert.deepEqual(said('es').slice(0, 2), ['1 jun 2026', 'lunes, 1 de junio']);
  });

  it('begin the week where their calendars do', () => {
    assert.deepEqual(inEach(() => f.weekdayOrder().map((one) => f.weekdayColumn(one)).join(' ')), { es: 'L M X J V S D', pt: 'D S T Q Q S S', fr: 'L M M J V S D', ja: '日 月 火 水 木 金 土', th: 'อา จ อ พ พฤ ศ ส' });
  });

  it('count Thai years as tickets do, on an iPhone that does not listen to the calendar in the tag either', () => {
    const shown = () => [formatDate(day, full), formatDate(day), formatDate(day, { year: 'numeric' }), f.formatDateTime(day, { ...full, hour: 'numeric', minute: '2-digit' }), range('2026-12-30', '2027-01-02'), f.monthTitle(2026, 6), formatDate(day, { month: 'short', day: 'numeric' })].map(plain);
    const right = ['24 ธ.ค. 2026', '24/12/2026', '2026', '24 ธ.ค. 2026 18:05', '30 ธ.ค. 2026 – 2 ม.ค. 2027', 'กรกฎาคม 2026', '24 ธ.ค.'];
    inLanguage('th', 'th-TH-u-ca-buddhist');
    assert.deepEqual(shown(), right);
    for (const how of ['toLocaleDateString', 'toLocaleString'] as const) {
      const own = Date.prototype[how];
      mock.method(Date.prototype, how, function (this: Date, tag: string, options: Intl.DateTimeFormatOptions) { return own.call(this, tag.split('-u-')[0], options); });
    }
    assert.equal(day.toLocaleDateString('th-TH-u-ca-gregory', { year: 'numeric' }), 'พ.ศ. 2569');
    assert.deepEqual(shown(), right);
    assert.equal(formatDate(new Date(1950, 4, 12), full), '12 พ.ค. 1950');
  });

  it('write numbers and prices, and count large ones', () => {
    assert.deepEqual(inEach(() => [formatNumber(12345.6), f.formatUsd('1234.50'), f.formatWithCode('1234.50', 'USD'), f.formatDistance('1.2', 'km')].map(plain)), {
      es: ['12.345,6', '1.234,50 US$', '1.234,50 USD', '1,2 km'], pt: ['12.345,6', 'US$ 1.234,50', 'USD 1.234,50', '1,2 km'], fr: ['12 345,6', '1 234,50 $US', '1 234,50 USD', '1,2 km'],
      ja: ['12,345.6', '$1,234.50', 'USD 1,234.50', '1.2km'], th: ['12,345.6', 'US$1,234.50', '1,234.50 USD', '1.2 km'],
    });
    assert.deepEqual(inEach(() => [['1.3', 'K'], ['12.5', 'K'], ['1.2', 'M'], ['150', 'M'], ['1.2', 'B']].map(([n, unit]) => plain(f.formatCompact(n!, unit as 'K')))), {
      es: ['1,3 mil', '12,5 mil', '1,2 M', '150 M', '1,2 mil M'], pt: ['1,3 mil', '12,5 mil', '1,2 mi', '150 mi', '1,2 bi'], fr: ['1,3 k', '12,5 k', '1,2 M', '150 M', '1,2 Md'],
      ja: ['1.3千', '1.3万', '120万', '1.5億', '12億'], th: ['1.3K', '12.5K', '1.2 ล้าน', '150 ล้าน', '1.2 พันล้าน'],
    });
  });

  it('join a list, and Spanish keeps "y" away from an i sound', () => {
    assert.deepEqual(inEach(() => [formatList(['Ana', 'Ben']), formatList(['Ana', 'Ben', 'Chi'])]), {
      es: ['Ana y Ben', 'Ana, Ben y Chi'], pt: ['Ana e Ben', 'Ana, Ben e Chi'], fr: ['Ana et Ben', 'Ana, Ben et Chi'], ja: ['Ana、Ben', 'Ana、Ben、Chi'], th: ['Ana และ Ben', 'Ana, Ben และ Chi'],
    });
    inLanguage('es');
    const table = new Intl.ListFormat('es', { type: 'conjunction' });
    for (const last of ['Inés', 'India', 'historia', 'Hidalgo', 'hielo', 'Hiam', 'Hanoi', 'Hi', 'Yolanda', 'agua', 'I']) assert.equal(formatList(['Ana', last]), table.format(['Ana', last]), last);
    assert.equal(formatList(['Ana', 'Íñigo']), 'Ana e Íñigo');
  });

  it('have the plurals of the Unicode tables for a time that is over', () => {
    const squeezed = (text: string) => plain(text).replace(/ /g, '');
    for (const [locale] of PHONES) {
      inLanguage(locale);
      const table = new Intl.RelativeTimeFormat(locale, { numeric: 'always' });
      for (const [unit, n] of [['minute', 0], ['minute', 1], ['minute', 2], ['hour', 1], ['hour', 5], ['day', 0], ['day', 1], ['day', 21]] as const)
        assert.equal(squeezed(f.formatAgo(n, unit, 'long')), squeezed(table.format(-n, unit)).replace('ที่ผ่านมา', 'ที่แล้ว'), `${locale} ${n} ${unit}`);
    }
    // "1.0 seconds", but "1,0 segundo": there the value counts, and not how it is written.
    assert.deepEqual(inEach(() => [f.formatSpan('1.0', 'second', 'long'), f.formatSpan(1.5, 'hour', 'long')]), {
      es: ['1,0 segundo', '1,5 horas'], pt: ['1,0 segundo', '1,5 hora'], fr: ['1,0 seconde', '1,5 heure'], ja: ['1.0秒', '1.5時間'], th: ['1.0 วินาที', '1.5 ชั่วโมง'],
    });
  });
});
