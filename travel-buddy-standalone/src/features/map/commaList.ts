import { isolate, tr } from '../../i18n/index.ts';

/** "Places, Events": names side by side, with the comma of the language. For "a, b and c" there is formatList(). */
export const commaList = (items: readonly string[]): string => items.map(isolate).join(tr('map.comma'));
