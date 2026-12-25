/**
 * For tests of a text that is put together while something is pressed and then leaves the app: behind a share button,
 * or in a reminder. The screen can be found by its English labels, and only what `run` does speaks another language:
 *
 *   await speaking('vi', () => fireEvent.press(shareButton));
 *
 * A real run has one language from its start, so a text in a module-level table needs inLanguage() instead.
 * Not part of the app: no app file may import it.
 */
import { ar } from '../catalogs/ar/index.ts'; import { ko } from '../catalogs/ko/index.ts'; import { zh } from '../catalogs/zh/index.ts';
import { vi } from '../catalogs/vi/index.ts';
import { setActiveLocale, type Catalog } from '../core.ts';
import type { AppLocale } from '../locales.ts';

const CATALOGS = { en: null, vi, ar, ko, zh } as Record<AppLocale, Catalog | null>;

export async function speaking<T>(locale: AppLocale, run: () => T | Promise<T>): Promise<T> {
  setActiveLocale(locale, CATALOGS[locale]);
  try { return await run(); } finally { setActiveLocale('en', null); }
}
