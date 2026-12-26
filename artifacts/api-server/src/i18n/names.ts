import { SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from "./index.js"; import { withTodaysName } from "./formerName.js";

/**
 * A name or word of ours that is stored as data (a stamp, a category, a status), in the reader's language.
 * It is found by its stable key, never by its English text. `own` is what the row or constant says: English
 * readers get exactly that, and so does everyone for a key the language files do not have. Only a former
 * name of the app in it becomes the one of today for English readers too.
 */
export function trName(locale: ServerLocale, namespace: string, key: string | null | undefined, own: string): string {
  if (locale === SOURCE_LOCALE) return withTodaysName(own);
  if (!key) return own;
  const full = `${namespace}.${key}`;
  const text = tr(locale, full as MessageKey);
  return text === full ? own : text;
}
