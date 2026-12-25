/**
 * The languages the app's own words come in. Pure data: node tests and scripts read it too.
 *
 * To add one: add it here, add src/i18n/catalogs/<code>/, add its loader in loadCatalog.ts, its plural rule in plural.ts,
 * its words in UploadWords.kt (Android's upload notice), and its permission texts in /locales. `pnpm check:translations` names what is missing.
 */
export type AppLocale = 'en' | 'vi' | 'ar' | 'ko' | 'zh' | 'es' | 'pt' | 'fr' | 'ja' | 'th';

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
  ko: { code: 'ko', nativeName: '한국어', direction: 'ltr', defaultTag: 'ko-KR', review: 'machine' }, zh: { code: 'zh', nativeName: '简体中文', direction: 'ltr', defaultTag: 'zh-CN', review: 'machine' }, es: { code: 'es', nativeName: 'Español', direction: 'ltr', defaultTag: 'es-ES', review: 'machine' }, pt: { code: 'pt', nativeName: 'Português (Brasil)', direction: 'ltr', defaultTag: 'pt-BR', review: 'machine' }, fr: { code: 'fr', nativeName: 'Français', direction: 'ltr', defaultTag: 'fr-FR', review: 'machine' }, ja: { code: 'ja', nativeName: '日本語', direction: 'ltr', defaultTag: 'ja-JP', review: 'machine' }, th: { code: 'th', nativeName: 'ไทย', direction: 'ltr', defaultTag: 'th-TH', review: 'machine' }, // zh is Simplified Chinese, pt the Portuguese of Brazil
};

export const APP_LOCALES = Object.keys(LOCALES) as AppLocale[];

export function isAppLocale(value: unknown): value is AppLocale {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LOCALES, value);
}

/** The first language on the phone's own list that the app comes in: "vi-VN" matches "vi", but see localeOf(). English when none does. */
export function matchLocale(tags: readonly (string | null | undefined)[]): AppLocale {
  for (const [i, tag] of tags.entries()) {
    const language = localeOf(tag);
    if (language && !(tag === 'zh' && tags.slice(0, i).some((one) => /^zh[-_]/i.test(one ?? '') && !localeOf(one)))) return language; // browsers add a bare "zh" behind "zh-TW" by themselves
  }
  return SOURCE_LOCALE;
}

/**
 * The language of the app that a tag of a phone or a browser stands for: "vi-VN" is vi. Chinese is the one that is written
 * in two ways: zh is Simplified Chinese, and whoever has Traditional Chinese ("zh-Hant-TW", "zh-HK") reads another script.
 * They get the next language of their list, and can choose 简体中文 in Settings. The same rule stands in server/words.js,
 * in UploadWords.kt and in the API server.
 */
export function localeOf(tag: string | null | undefined): AppLocale | null {
  const [language, ...parts] = (tag ?? '').toLowerCase().split(/[-_]/);
  if (language === 'zh' && !parts.includes('hans') && parts.some((part) => /^(hant|tw|hk|mo)$/.test(part))) return null;
  return isAppLocale(language) ? language : null;
}
