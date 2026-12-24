import { appLocale, formatList, isolate } from '../../../i18n/index.ts';

/** Names one after the other, the way the person's language lists them. English has always had commas only in these places. */
export const nameList = (names: readonly string[]): string =>
  (appLocale() === 'en' ? names.join(', ') : formatList(names.map(isolate)));
