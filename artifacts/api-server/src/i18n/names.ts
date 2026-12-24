import { SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from "./index.js";

/**
 * A name or word of ours that is stored as data (a stamp, a category, a status), in the reader's language.
 * It is found by its stable key, never by its English text. `own` is what the row or constant says: English
 * readers get exactly that, and so does everyone for a key the language files do not have.
 */
export function trName(locale: ServerLocale, namespace: string, key: string | null | undefined, own: string): string {
  if (locale === SOURCE_LOCALE || !key) return own;
  const full = `${namespace}.${key}`;
  const text = tr(locale, full as MessageKey);
  return text === full ? own : text;
}
