/**
 * The languages the app's own words come in. Pure data: node tests and scripts read it too.
 *
 * To add one: add it here, add src/i18n/catalogs/<code>/, add its loader in loadCatalog.ts, its plural rule in plural.ts,
 * its words in UploadWords.kt (Android's upload notice), and its permission texts in /locales. `pnpm check:translations` names what is missing.
 */
export type AppLocale = 'en' | 'vi' | 'ar';

export interface LocaleInfo {
  code: AppLocale;
  /** The language's own name for itself. Never translated: people look for it in their own script. */
  nativeName: string;
  direction: 'ltr' | 'rtl';
  /** The regional format used when the phone itself is set to another language. */
  defaultTag: string;
  /**
   * 'source': written by us. 'machine': machine-made, not yet checked by a native speaker.
   * 'checked': a native speaker has read it. Settings shows a note for 'machine'.
   */
  review: 'source' | 'machine' | 'checked';
}

export const SOURCE_LOCALE: AppLocale = 'en';

export const LOCALES: Record<AppLocale, LocaleInfo> = {
  en: { code: 'en', nativeName: 'English', direction: 'ltr', defaultTag: 'en-US', review: 'source' },
  vi: { code: 'vi', nativeName: 'Tiếng Việt', direction: 'ltr', defaultTag: 'vi-VN', review: 'machine' },
  ar: { code: 'ar', nativeName: 'العربية', direction: 'rtl', defaultTag: 'ar', review: 'machine' },
};

export const APP_LOCALES = Object.keys(LOCALES) as AppLocale[];

export function isAppLocale(value: unknown): value is AppLocale {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LOCALES, value);
}

/** The first language on the phone's own list that the app comes in: "vi-VN" matches "vi". English when none does. */
export function matchLocale(tags: readonly (string | null | undefined)[]): AppLocale {
  for (const tag of tags) {
    const language = tag?.toLowerCase().split(/[-_]/)[0];
    if (isAppLocale(language)) return language;
  }
  return SOURCE_LOCALE;
}
