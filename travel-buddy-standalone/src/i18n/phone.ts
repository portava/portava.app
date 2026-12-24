/**
 * What the language code asks of the phone. Only restartApp() can fail: no start may stop over a language, so
 * every read falls back, in the end to English.
 */
import { I18nManager, Platform } from 'react-native';

const localization = () => require('expo-localization') as typeof import('expo-localization');

/** The languages in the phone's settings, the preferred one first. In a browser, those of the browser. */
export function phoneTags(): string[] {
  try {
    const tags = localization().getLocales().map((locale) => locale.languageTag).filter((tag) => typeof tag === 'string' && tag !== '');
    if (tags.length > 0) return tags;
  } catch { /* a build without the module: the JavaScript engine knows the first one */ }
  try { return [Intl.DateTimeFormat().resolvedOptions().locale]; } catch { return []; }
}

/** The phone's 12/24-hour setting; null when it does not say. */
export function phoneUses24Hour(): boolean | null {
  try { return localization().getCalendars()[0]?.uses24hourClock ?? null; } catch { return null; }
}

/** "." or ",": what the phone's own settings put before the decimals, and so what its number keys have; null when it does not say. */
export function phoneDecimalSign(): string | null {
  try { return localization().getLocales()[0]?.decimalSeparator ?? null; } catch { return null; }
}

/**
 * The first day of the week in the phone's calendar, 0 (Sunday) to 6; null when it does not say. The phones count from
 * Sunday = 1, browsers from Monday = 1 to Sunday = 7.
 */
export function phoneFirstWeekday(): number | null {
  try {
    const day = localization().getCalendars()[0]?.firstWeekday;
    return typeof day !== 'number' ? null : Platform.OS === 'web' ? day % 7 : day - 1;
  } catch { return null; }
}

/** Whether this run is laid out from right to left. null in a browser, where boot.ts sets the direction itself. */
export function nativeRTL(): boolean | null {
  if (Platform.OS === 'web') return null;
  try { return Boolean(I18nManager.getConstants().isRTL); } catch { return null; }
}

/**
 * Tells the phone the direction of the next start. Both switches, always: with the phone in Arabic and the app in
 * English, "not forced" alone would still give the phone's own direction.
 */
export function setNativeDirection(direction: 'ltr' | 'rtl'): void {
  try {
    I18nManager.allowRTL(direction === 'rtl');
    I18nManager.forceRTL(direction === 'rtl');
  } catch { /* the app carries on in the direction it has */ }
}

/** Starts the app again from the beginning. Rejects when the phone refuses, such as without a screen on Android. */
export async function restartApp(): Promise<void> {
  if (Platform.OS === 'web') { window.location.reload(); return; }
  const { reloadAppAsync } = require('expo') as typeof import('expo');
  await reloadAppAsync('language');
}
