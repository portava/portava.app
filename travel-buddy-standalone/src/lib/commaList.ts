import { appLocale, isolate } from '../i18n/index.ts';

/** "Da Nang, Hue": values side by side, with the comma of the language. A list inside a sentence is formatList(). */
export const commaList = (values: readonly string[]): string => values.map(isolate).join(appLocale() === 'ar' ? '، ' : appLocale() === 'zh' ? '、' : ', ');
