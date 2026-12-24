/**
 * Dates, times, numbers and money as the person writes them. Every such text on a screen goes through here.
 * Dates sent to the server or used as keys (YYYY-MM-DD) do NOT: those never change with the language.
 */
import { appLocale, phoneLocaleTag } from './core.ts';
import { LOCALES } from './locales.ts';

let clock24: boolean | null = null;
/** The phone's own 12/24-hour setting; null when it does not say. For boot.ts and tests. */
export function setPhoneClock(uses24Hour: boolean | null): void { clock24 = uses24Hour; }

/** The locale for Intl. The phone's region counts (en-GB writes 24/12/2026) when it is set to the app's language. */
export function intlLocale(): string {
  const locale = appLocale();
  const phone = phoneLocaleTag();
  const base = phone && phone.toLowerCase().split(/[-_]/)[0] === locale ? phone.replace(/_/g, '-') : LOCALES[locale].defaultTag;
  // Trips, tickets and prices use the Gregorian calendar and 0-9 digits in every Arabic-speaking country we show.
  return locale === 'ar' ? `${base.split('-u-')[0]}-u-ca-gregory-nu-latn` : base;
}

/** Adds the phone's 12/24-hour choice to options that show an hour. An explicit choice in the options wins. */
export function clockOptions(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions {
  const showsTime = options.hour !== undefined || options.timeStyle !== undefined;
  if (!showsTime || clock24 === null || options.hour12 !== undefined || options.hourCycle !== undefined) return options;
  return { ...options, hourCycle: clock24 ? 'h23' : 'h12' };
}

const asDate = (value: Date | string | number): Date => (value instanceof Date ? value : new Date(value));

/** A date, or a date with a time, in the parts the options name. */
export function formatDate(value: Date | string | number, options: Intl.DateTimeFormatOptions = {}): string {
  return asDate(value).toLocaleDateString(intlLocale(), clockOptions(options));
}

export function formatDateTime(value: Date | string | number, options: Intl.DateTimeFormatOptions = {}): string {
  const date = asDate(value);
  if (Object.keys(options).length > 0) return date.toLocaleString(intlLocale(), clockOptions(options));
  return date.toLocaleString(intlLocale(), clock24 === null ? undefined : { hourCycle: clock24 ? 'h23' : 'h12' });
}

/** A time of day. The phone's 12/24-hour setting decides, whatever the language. */
export function formatTime(value: Date | string | number, options: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }): string {
  return asDate(value).toLocaleTimeString(intlLocale(), clockOptions(options));
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return value.toLocaleString(intlLocale(), options);
}

/** An amount with its currency. `currency` is the ISO code; an unknown one is written after the number. */
export function formatMoney(amount: number, currency: string, options?: Intl.NumberFormatOptions): string {
  try {
    return amount.toLocaleString(intlLocale(), { style: 'currency', currency, ...options });
  } catch {
    return `${formatNumber(amount, options)} ${currency}`;
  }
}

/** Month and weekday names, for calendars. `month` is 0-11, `weekday` is 0 (Sunday) to 6. */
export function monthName(month: number, style: 'long' | 'short' = 'long'): string {
  return new Date(2026, month, 1).toLocaleDateString(intlLocale(), { month: style });
}
export function weekdayName(weekday: number, style: 'long' | 'short' | 'narrow' = 'short'): string {
  return new Date(2026, 1, 1 + weekday).toLocaleDateString(intlLocale(), { weekday: style });
}

/** "a, b and c" in the person's language. Hermes has no Intl.ListFormat. */
export function formatList(items: readonly string[]): string {
  const joiner = { en: ', ', vi: ', ', ar: '، ' }[appLocale()];
  const last = { en: ' and ', vi: ' và ', ar: ' و' }[appLocale()];
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(joiner)}${last}${items[items.length - 1]}`;
}
