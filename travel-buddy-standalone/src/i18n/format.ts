/**
 * Dates, times, numbers and money as the person writes them. Every such text on a screen goes through here.
 * Dates sent to the server or used as keys (YYYY-MM-DD) do NOT: those never change with the language.
 *
 * The phone's JavaScript engine (Hermes) has DateTimeFormat, NumberFormat and Collator and nothing else of Intl: no
 * PluralRules, RelativeTimeFormat, ListFormat, DurationFormat or Segmenter, and no formatRange. On an iPhone
 * NumberFormat.formatToParts ends the app, and these are ignored in silence: `notation: 'compact'`, `signDisplay`,
 * the digits a tag asks for ("-nu-latn"), and the 12/24-hour choice beside `timeStyle`. So the words and plurals are
 * in the catalogs `time` and `units`, and what Intl writes goes through asShown().
 */
import { appLocale, intlLocale, messageTemplate, phoneLocaleTag, tr, type MessageKey } from './core.ts';
import { LOCALES } from './locales.ts';
import { listComma } from './sentences.ts'; import { decimalSign, latinDigits } from './typedNumbers.ts';

let clock24: boolean | null = null;
/** The phone's own 12/24-hour setting; null when it does not say. For boot.ts and tests. */
export function setPhoneClock(uses24Hour: boolean | null): void { clock24 = uses24Hour; }

let weekStart: number | null = null;
/** The first day of the week in the phone's calendar setting, 0 (Sunday) to 6; null when it does not say. For boot.ts and tests. */
export function setPhoneFirstWeekday(weekday: number | null): void { weekStart = weekday; }

export { intlLocale };

/** What Intl wrote, with 0-9 digits: iPhones write "٢٤٫٥" for Egypt and Saudi Arabia, whatever the tag asks for. */
const asShown = (text: string): string =>
  (appLocale() === 'ar' || appLocale() === 'th' ? text.replace(/[\u0660-\u0669\u06f0-\u06f9\u0e50-\u0e59]/g, latinDigits).replace(/\u066b/g, '.').replace(/\u066c/g, ',') : text);

/** Not dateStyle and timeStyle: an iPhone ignores the 12/24-hour setting beside them. */
export type DateParts = Omit<Intl.DateTimeFormatOptions, 'dateStyle' | 'timeStyle'>;

/** Adds the phone's 12/24-hour choice to options that show an hour. An explicit choice in the options wins. */
export function clockOptions(options: DateParts): DateParts {
  if (options.hour === undefined || clock24 === null || options.hour12 !== undefined || options.hourCycle !== undefined) return options;
  return { ...options, hourCycle: clock24 ? 'h23' : 'h12' };
}

const asDate = (value: Date | string | number): Date => (value instanceof Date ? value : new Date(value));

const orders = new Map<string, string>();
/** The English region that puts day, month and year in the order of this phone. */
function orderOf(phone: string): string {
  let tag = orders.get(phone);
  if (tag === undefined) {
    let first: string | undefined;
    try { first = /\d+/.exec(latinDigits(new Date(Date.UTC(2026, 11, 4)).toLocaleDateString(`${phone}-u-ca-gregory`, { timeZone: 'UTC' })))?.[0]; } catch { /* a tag Intl does not know */ }
    orders.set(phone, tag = first === undefined || first === '12' ? LOCALES.en.defaultTag : first.length === 4 ? 'en-CA' : 'en-GB');
  }
  return tag;
}

type Writer = 'toLocaleDateString' | 'toLocaleTimeString' | 'toLocaleString';
/** Does this give a date in figures alone? Without any part named, Intl writes day, month and year that way. */
const inFigures = (how: Writer, { weekday, year, month, day, hour, minute }: DateParts): boolean =>
  month === 'numeric' || month === '2-digit'
  || (!month && !weekday && !year && !day && (how === 'toLocaleDateString' || (how === 'toLocaleString' && !hour && !minute)));

/**
 * A day without a time is a Date at midnight on the phone, and that has to be written as the day it is. Hermes finds the
 * midnight of an old date with the hours the zone has TODAY, while Intl knows its history: somebody born in Singapore on
 * 12 May 1975 read "11 May", and in Vancouver, which changed its hours in 2026, January was "December". So what the
 * engine takes for midnight is written from its own calendar. And a stored day, "2026-12-24", is that day in every zone.
 */
function dayAsItIs(value: Date | string | number, options: DateParts, how: Writer): [Date, DateParts] {
  const date = asDate(value);
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && options.timeZone === undefined) return [date, { ...options, timeZone: 'UTC' }];
  // With an hour beside it, it is a moment, and Intl is right about those.
  if (how !== 'toLocaleDateString' || options.hour !== undefined || options.timeZone !== undefined || options.timeZoneName || date.getHours() || date.getMinutes() || date.getSeconds() || date.getMilliseconds()) return [date, options];
  return [new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())), { ...options, timeZone: 'UTC' }];
}

/** '' for a date that cannot be read: "Invalid Date" is a text for nobody, in any language. */
function written(value: Date | string | number, how: Writer, wanted: DateParts): string {
  const [date, options] = dayAsItIs(value, wanted, how), phone = phoneLocaleTag()?.replace(/_/g, '-').split('-u-')[0];
  if (Number.isNaN(date.getTime())) return '';
  // On a phone in a language the app does not have, the app is in English, and "12/4/2026" there means 12 April to
  // nearly everybody. A month in letters is clear in any order.
  if (appLocale() === 'en' && phone && !/^en\b/i.test(phone) && inFigures(how, options))
    return date[how](orderOf(phone), clock24 === null && options.hour12 === undefined ? { hourCycle: 'h12', ...options } : options);
  return firstOfMonth(gregorian(asShown(date[how](intlLocale(), options))));
}

/** A date, or a date with a time, in the parts the options name. */
export function formatDate(value: Date | string | number, options: DateParts = {}): string {
  return written(value, 'toLocaleDateString', clockOptions(options));
}

export function formatDateTime(value: Date | string | number, options: DateParts = {}): string {
  const all = Object.keys(options).every((key) => key === 'timeZone'); // then toLocaleString adds the day and the hour itself
  return written(value, 'toLocaleString', all && clock24 !== null ? { ...options, hourCycle: clock24 ? 'h23' : 'h12' } : clockOptions(options));
}

/** A time of day. The phone's 12/24-hour setting decides, whatever the language. */
export function formatTime(value: Date | string | number, options: DateParts = { hour: 'numeric', minute: '2-digit' }): string {
  return written(value, 'toLocaleTimeString', clockOptions(options));
}

/** A full hour of any day, for formatHour(). In UTC, where no engine is wrong about the clock. */
export const atHour = (hour: number): [number, { timeZone: 'UTC' }] => [Date.UTC(2026, 0, 1, hour), { timeZone: 'UTC' }];

/** Does the person read "18:05" rather than "6:05 PM"? The phone's setting, or else what their region writes. */
export const uses24HourClock = (): boolean => clock24 ?? formatTime(atHour(13)[0], { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).includes('13');

/** "8 PM", and "8:30 PM" when it is not a full hour. With a 24-hour clock always with the minutes: "20:00". */
export function formatHour(value: Date | string | number, options: Pick<DateParts, 'timeZone'> = {}): string {
  const full = /^\D*0+\D*$/.test(formatTime(value, { ...options, minute: 'numeric' }));
  return formatTime(value, full && !uses24HourClock() ? { ...options, hour: 'numeric' } : { ...options, hour: 'numeric', minute: '2-digit' });
}

/** A fixed part of the day between two full hours. `english` is how the screen writes it on a 12-hour phone: "6am–12pm". */
export const formatHours = (english: string, from: number, to: number): string =>
  (appLocale() === 'en' && !uses24HourClock() ? english : [from, to].map((hour) => formatHour(...atHour(hour))).join('–'));

/**
 * "Jun 22 – Jul 4, 2026", and inside one month "Jun 22–26, 2026". `options` name the parts of ONE of the two days.
 * One day gives one date.
 */
export function formatDateRange(start: Date | string | number, end: Date | string | number, options: DateParts): string {
  const [from, to] = [formatDate(start, options), formatDate(end, options)];
  const { timeZone } = options;
  const same = (parts: DateParts) => formatDate(start, { ...parts, timeZone }) === formatDate(end, { ...parts, timeZone });
  if (!from || !to || same({ year: 'numeric', month: 'numeric', day: 'numeric' })) return from || to;
  if (!same({ year: 'numeric' })) return `${from} – ${to}`;
  const { year, weekday, ...dayAndMonth } = options;
  if (weekday || !same({ month: 'long' })) return yearFirst() ? `${from} – ${formatDate(end, { ...dayAndMonth, weekday })}` : `${year ? formatDate(start, { ...dayAndMonth, weekday }) : from} – ${to}`; // the year stands once, on the outside
  const [first, last] = [start, end].map((day) => /\d+/.exec(formatDate(day, { day: options.day, timeZone }))?.[0] ?? '');
  return from.replace(new RegExp(`(^${yearFirst() ? '.*' : ''}|\\D)${first}(er|º)?(?!\\d)`), (_day, before: string, ordinal = '') => `${before}${first}${ordinal}–${last}`); // these have the month in figures in front of the day: "6월 6–9일"
}

/** "Today", "Tomorrow" or "Yesterday", for a day that lies 0, 1 or -1 days ahead. */
export const dayWord = (ahead: -1 | 0 | 1): string => tr(ahead === 0 ? 'time.today' : ahead === 1 ? 'time.tomorrow' : 'time.yesterday');

// Some screens show a day or an hour in English the way it is stored. English keeps that, on every phone; the other
// languages write it their own way and follow the phone's clock.
const STORED = { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' } as const;
/** "2026-08-01", in other languages "1 thg 8, 2026". */
export const formatStoredDay = (day: string): string =>
  (appLocale() !== 'en' && /^\d{4}-\d{2}-\d{2}$/.test(day) && formatDate(`${day}T00:00:00Z`, STORED)) || day;
/** "15:00" or "15:00:00". */
export function formatStoredClock(clock: string): string {
  const [, hour, minute] = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(clock) ?? [];
  if (appLocale() === 'en' || hour === undefined) return clock;
  return formatTime(Date.UTC(2000, 0, 1, Number(hour), Number(minute)), { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
}
/** The same for a moment: "18:05" in English also where the phone has a 12-hour clock. */
export const formatClock = (value: Date | string | number, options: Pick<DateParts, 'timeZone'> = {}): string =>
  formatTime(value, { ...options, hour: '2-digit', minute: '2-digit', ...(appLocale() === 'en' && { hourCycle: 'h23' as const }) });
/** "22 Jun", "Fri 23 Oct 2026": the screens that put the day before the month in English do so on every phone. */
export function formatDayFirst(value: Date | string | number, { weekday, year, timeZone }: Pick<DateParts, 'weekday' | 'year' | 'timeZone'> = {}): string {
  if (appLocale() !== 'en') return formatDate(value, { weekday, day: 'numeric', month: 'short', year, timeZone });
  const parts: DateParts[] = [...(weekday ? [{ weekday }] : []), { day: 'numeric' }, { month: 'short' }, ...(year ? [{ year }] : [])];
  return parts.map((part) => formatDate(value, { ...part, timeZone })).join(' ').trim();
}
const inUtc = (value: string | number): string =>
  formatDateTime(value, { ...STORED, weekday: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
/** "Sat, 10 May 2031 12:00:00 GMT": a moment on the clock of UTC. */
export const formatUtc = (value: string | number): string => (appLocale() === 'en' ? new Date(value).toUTCString() : inUtc(value));
/** "2031-05-10T12:00:00Z": where English shows a moment the way it is stored. The other languages say it in words, with "UTC". */
export const formatStoredInstant = (iso: string): string => (appLocale() !== 'en' && inUtc(iso)) || iso;

// ── Names for calendars ──────────────────────────────────────────────────────

/** Month and weekday names, for calendars. `month` is 0-11, `weekday` is 0 (Sunday) to 6. */
export function monthName(month: number, style: 'long' | 'short' = 'long'): string {
  return formatDate(Date.UTC(2026, month, 1), { month: style, timeZone: 'UTC' });
}
export function weekdayName(weekday: number, style: 'long' | 'short' | 'narrow' = 'short'): string {
  return formatDate(Date.UTC(2026, 1, 1 + weekday), { weekday: style, timeZone: 'UTC' });
}

/** "December 2026", as a heading. */
export function monthTitle(year: number, month: number): string {
  const title = formatDate(Date.UTC(year, month, 1), { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return title.charAt(0).toUpperCase() + title.slice(1);
}

/** The first day of the week, 0 (Sunday) to 6: the phone's calendar setting, or else what the app's language is used to. */
export const firstWeekday = (): number => weekStart ?? { en: 0, vi: 1, ar: 6, ko: 0, zh: 1, es: 1, pt: 0, fr: 1, ja: 0, th: 0 }[appLocale()];
/** The columns of a calendar in their order: 0 is Sunday. The first is the start of the row, on the right in a right-to-left app. */
export const weekdayOrder = (): number[] => [0, 1, 2, 3, 4, 5, 6].map((i) => (firstWeekday() + i) % 7);
/** The days of a weekly plan in the order of the person's week. English keeps the order the list has. */
export const inWeekOrder = <T>(days: readonly T[], weekdayOf: (day: T) => number): T[] =>
  (appLocale() === 'en' ? [...days] : [...days].sort((a, b) => daysBefore(weekdayOf(a)) - daysBefore(weekdayOf(b))));
/** The empty places before the first of a month that begins on this weekday. */
export const daysBefore = (weekday: number): number => (weekday - firstWeekday() + 7) % 7;
/** The head of a narrow column: "Su" (or "Sun" with 3 letters), "CN", "ح". */
export const weekdayColumn = (weekday: number, letters: 2 | 3 = 2): string =>
  (appLocale() === 'en' ? weekdayName(weekday).slice(0, letters) : weekdayName(weekday, 'narrow'));

/**
 * The `locale` of the native iPhone wheel, in Apple's own notation, which sets the digits and the calendar too. The
 * region decides between 12 and 24 hours there, so a time gets a region that has the phone's.
 */
export function pickerLocale(mode: 'date' | 'time'): string {
  const [language] = intlLocale().split('-u-');
  const tag = mode === 'time' ? `${appLocale()}_${uses24HourClock() ? 'GB' : 'US'}` : language.replace(/-/g, '_');
  return appLocale() === 'ar' || appLocale() === 'th' ? `${tag}@calendar=gregorian;numbers=latn` : tag;
}

// ── How long, how long ago ───────────────────────────────────────────────────

/** 'tiny' is "5m", for badges and lists; 'short' is "5 min"; 'long' is "5 minutes". Only English tells them apart. */
const SPAN = {
  tiny: { second: 'time.secondTiny', minute: 'time.minuteTiny', hour: 'time.hourTiny', day: 'time.dayTiny', week: 'time.weekTiny' },
  short: { second: 'time.secondShort', minute: 'time.minuteShort', hour: 'time.hourShort' },
  medium: { hour: 'time.hourMedium' }, // "1 hr"
  long: {
    second: 'time.secondLong', minute: 'time.minuteLong', hour: 'time.hourLong', day: 'time.dayLong',
    night: 'time.nightLong', week: 'time.weekLong', month: 'time.monthLong', year: 'time.yearLong',
  },
} as const;
const AGO = {
  tiny: { second: 'time.secondAgoTiny', minute: 'time.minuteAgoTiny', hour: 'time.hourAgoTiny', day: 'time.dayAgoTiny', week: 'time.weekAgoTiny' },
  short: { minute: 'time.minuteAgoShort', hour: 'time.hourAgoShort', day: 'time.dayAgoShort' },
  medium: { hour: 'time.hourAgoMedium' }, // "5 hr ago"
  long: { minute: 'time.minuteAgoLong', hour: 'time.hourAgoLong', day: 'time.dayAgoLong' },
} as const;
const AHEAD = { minute: 'time.minuteAhead', hour: 'time.hourAhead', day: 'time.dayAhead' } as const;

type SpanStyle = keyof typeof SPAN;
type UnitOf<T, S extends keyof T> = keyof T[S];

/** A message with its count: a number ("1,5 giờ"), a decimal text ("1.0 seconds", never "1.0 second"), or digits of its own ("05"). */
const counted = (key: MessageKey, count: number | string, digits = formatDecimal(count)): string =>
  messageTemplate(key, typeof count === 'string' && count.includes('.') && !/^(es|pt|fr)$/.test(appLocale()) ? NaN : Number(count)).replace('{count}', () => digits);

/** "5m", "5 min", "5 minutes". The count is a number, or a decimal text such as x.toFixed(1). */
export function formatSpan<S extends SpanStyle = 'tiny'>(count: number | string, unit: UnitOf<typeof SPAN, S>, style?: S): string {
  return counted((SPAN[style ?? 'tiny'] as Record<PropertyKey, MessageKey>)[unit], count);
}

/** "10–20 min", or "40+ min" when `max` is null. */
export function formatSpanRange<S extends SpanStyle = 'tiny'>(min: number, max: number | null, unit: UnitOf<typeof SPAN, S>, style?: S): string {
  const digits = max === null ? `${formatDecimal(min)}+` : `${formatDecimal(min)}–${formatDecimal(max)}`;
  return counted((SPAN[style ?? 'tiny'] as Record<PropertyKey, MessageKey>)[unit], Math.max(max ?? min, 3), digits); // 3: the Arabic forms for 1 and 2 have no digits
}

/** "5m ago", "5 min ago", "5 minutes ago". The caller rounds and chooses the unit. */
export function formatAgo<S extends keyof typeof AGO = 'tiny'>(count: number, unit: UnitOf<typeof AGO, S>, style?: S): string {
  return counted((AGO[style ?? 'tiny'] as Record<PropertyKey, MessageKey>)[unit], count);
}

/** "in 5 min", "in 3 h", "in 2 d". */
export const formatAhead = (count: number, unit: keyof typeof AHEAD): string => counted(AHEAD[unit], count);

/** "5 minutes away". */
export const formatMinutesAway = (count: number): string => counted('time.minuteAwayLong', count);

/** "just now", "Just now" where it stands alone, "now" in a narrow list. */
export const justNow = (style?: 'alone' | 'tiny'): string => tr(style === 'alone' ? 'time.justNowAlone' : style === 'tiny' ? 'time.now' : 'time.justNow');

/** "May 10, 7:00 PM" from a day and a time that were written apart. */
export const joinDateTime = (date: string, time: string): string => tr('time.dateThenTime', { date, time });

/** "5m left", from a span. */
export const formatLeft = (span: string): string => tr('time.left', { span });

/** "3h 20m", "3 h 20 min", or with style 'long' "3 hours 20 minutes". */
export function formatHoursMinutes(hours: number, minutes: number, style: Exclude<SpanStyle, 'medium'> = 'tiny'): string {
  return tr('time.twoParts', { first: formatSpan(hours, 'hour', style), second: formatSpan(minutes, 'minute', style) });
}

/** A running countdown, whose width must not jump: "3h 05m" and "12m 09s". */
export function formatCountdown(first: number | string, unit: 'hour' | 'minute', rest: number): string {
  const smaller = unit === 'hour' ? SPAN.tiny.minute : SPAN.tiny.second;
  return tr('time.twoParts', { first: formatSpan(first, unit), second: counted(smaller, rest, String(rest).padStart(2, '0')) });
}

// ── Numbers and money ────────────────────────────────────────────────────────

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return asShown(value.toLocaleString(intlLocale(), options));
}

/**
 * A number the way the code has it, 4.5, x.toFixed(1) or "+30": the same digits, with the decimal sign of the language
 * and nothing between thousands. For ratings, distances and everything else that is no price and no large count.
 */
export function formatDecimal(value: number | string): string {
  const text = String(value);
  if (!/^[-+\u2212]?\d+(\.\d+)?$/.test(text)) return text;
  const local = text.replace('.', decimalSign(intlLocale()));
  return appLocale() === 'ar' && /^\D/.test(text) ? `\u200e${local}` : local; // or the sign lands on the other side
}

const decimals = (value: number | string): number => (String(value).split('.')[1] ?? '').length;

/** "45%", "4.5%": the value is already in percent. */
export const formatPercent = (percent: number | string): string => tr('units.percent', { number: formatDecimal(percent) });

/** "1.2K". The caller divides and rounds; the letter is the one English shows there. Korean, Chinese and Japanese count 10,000s from there on: "1.3만". */
export function formatCompact(scaled: number | string, unit: 'k' | 'K' | 'M' | 'B'): string {
  const number = formatDecimal(scaled); if (yearFirst() && inTenThousands(scaled, unit)) return inTenThousands(scaled, unit);
  return tr(unit === 'k' ? 'units.thousandSmall' : unit === 'K' ? 'units.thousand' : unit === 'M' ? 'units.million' : 'units.billion', { number });
}

/** "1.2 km", "800 m", or in tight places "1.2km". The caller rounds. */
export function formatDistance(value: number | string, unit: 'km' | 'm', style: 'short' | 'tiny' = 'short'): string {
  const number = formatDecimal(value);
  return style === 'tiny' ? tr(unit === 'km' ? 'units.kmTiny' : 'units.mTiny', { number }) : tr(unit === 'km' ? 'units.km' : 'units.m', { number });
}

/** "1.2 km away". */
export const formatAway = (value: number | string, unit: 'km' | 'm'): string =>
  tr(unit === 'km' ? 'units.kmAway' : 'units.mAway', { number: formatDecimal(value) });

/** An amount with its currency. `currency` is the ISO code; an unknown one is written after the number. */
export function formatMoney(amount: number, currency: string, options?: Intl.NumberFormatOptions): string {
  try {
    return asShown(amount.toLocaleString(intlLocale(), { style: 'currency', currency, ...options }));
  } catch {
    return `${formatNumber(amount, options)} ${currency}`;
  }
}

// English has never shown a sign between thousands in these ("$1234.50"), and keeps it that way.
const asGiven = (value: number | string): Intl.NumberFormatOptions =>
  ({ minimumFractionDigits: decimals(value), maximumFractionDigits: decimals(value), useGrouping: appLocale() !== 'en' });

/** US dollars with as many decimals as the value comes with: 25 is "$25", (25).toFixed(2) is "$25.00". 12.5 is "$12.50": nobody writes half the cents. */
export const formatUsd = (value: number | string): string =>
  formatMoney(Number(value), 'USD', asGiven(typeof value === 'number' && decimals(value) === 1 ? value.toFixed(2) : value));

/** An amount whose currency stands elsewhere: "1234.50", "1.234,50". */
export const formatAmount = (value: number | string): string =>
  (appLocale() === 'en' || !Number.isSafeInteger(Math.trunc(Number(value))) ? formatDecimal(value) : formatNumber(Number(value), asGiven(value)));

/** The same with the letters of the currency: "USD 25.00", "25,00 USD". */
export const formatWithCode = (value: number | string, code: string): string => tr('units.amountWithCode', { code, amount: formatAmount(value) });

/** How many decimals an amount in the smallest unit has: 2 for USD, 0 for VND and JPY. */
export { currencyDigits as currencyDecimals } from '../lib/currencyDigits.ts';
import { currencyDigits } from '../lib/currencyDigits.ts';

/** An amount in the smallest unit (cents) as a price. The formatter is told the digits: left to itself it would round some of them away. */
export function formatMinorUnits(minor: number, currency: string, options?: Intl.NumberFormatOptions): string {
  const digits = currencyDigits(currency);
  return formatMoney(minor / 10 ** digits, currency, { ...options, minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** "a, b and c" in the person's language. Hermes has no Intl.ListFormat. */
export function formatList(items: readonly string[]): string {
  const joiner = listComma();
  const last = { en: ' and ', vi: ' và ', ar: ' و', ko: ' 및 ', zh: '和', es: /^(?:[ií]|h[ií](?![ae]))/i.test(items[items.length - 1] ?? '') ? ' e ' : ' y ', pt: ' e ', fr: ' et ', ja: '、', th: ' และ ' }[appLocale()], [before, after] = [items.slice(0, -1).join(joiner), items[items.length - 1]]; // Spanish says "e" in front of an i: "Ana e Inés", but "agua y hielo"
  return items.length < 2 ? items.join('') : appLocale() === 'zh' ? besideLatin(before, last, after) : `${before}${last}${after}`;
}

/** Chinese stands without spaces, but with one between it and a Latin word or a number: "小明和小红", "Ana 和 Ben". */
const besideLatin = (before: string, word: string, after: string): string =>
  `${before}${/[\w\u00c0-\u1eff]$/.test(before) ? ' ' : ''}${word}${/^[\w\u00c0-\u1eff]/.test(after) ? ' ' : ''}${after}`;

const yearFirst = (): boolean => appLocale() === 'ko' || appLocale() === 'zh' || appLocale() === 'ja'; // "2026年6月22日"; the three also count alike
/** 12.5 and "K" are "1.3만" and "1.3万": these languages count in ten thousands and hundred millions. '' below ten thousand. */
function inTenThousands(scaled: number | string, unit: 'k' | 'K' | 'M' | 'B'): string {
  const count = Number(scaled) * { k: 1e3, K: 1e3, M: 1e6, B: 1e9 }[unit];
  if (!(count >= 1e4)) return '';
  const [size, sign] = count >= 1e8 ? [1e8, { ko: '억', zh: '亿', ja: '億' }[appLocale() as 'ko']] : [1e4, appLocale() === 'ko' ? '만' : '万'];
  const part = count / size;
  return `${formatDecimal(part < 100 ? Math.round(part * 10) / 10 : Math.round(part))}${sign}`;
}

/**
 * Thailand counts its years 543 ahead, and so does an iPhone, which does not listen to "-ca-gregory" in the tag. Trips and
 * tickets have the year the airlines write, "2026" and not "2569". Months and days are the same in both.
 */
const gregorian = (text: string): string =>
  (appLocale() === 'th' ? text.replace(/พ\.ศ\. ?/g, '').replace(/\b2[4-6]\d\d\b/g, (year) => String(Number(year) - 543)) : text);

/**
 * French and Brazilian Portuguese call the first day of a month "the first", "1er juin" and "1º de junho", all others by their
 * number. Intl writes "1 juin". The server has the same rule.
 */
const firstOfMonth = (text: string): string =>
  (appLocale() === 'fr' ? text.replace(/(^|\D)1 (?=janv|févr|mars|avr|mai|juin|juil|août|sept|oct|nov|déc)/, (_one, before: string) => `${before}1er `) : appLocale() === 'pt' ? text.replace(/(^|\D)1 (?=de )/, (_one, before: string) => `${before}1º `) : text);
