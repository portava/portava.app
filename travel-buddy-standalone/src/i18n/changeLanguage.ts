/** Picking a language: what a choice would give, and the change itself. */
import { en } from './catalogs/en/index.ts';
import { appLocale, type Catalog, type MessageKey } from './core.ts';
import { readStoredLanguage, storeLanguage } from './languageStore.ts';
import { loadCatalog } from './loadCatalog.ts';
import type { AppLocale } from './locales.ts';
import { nativeRTL, phoneTags, restartApp, setNativeDirection } from './phone.ts';
import { planChoice, type LanguageChoice } from './startPlan.ts';

export type { LanguageChoice } from './startPlan.ts';

const planFor = (choice: LanguageChoice) =>
  planChoice(choice, { phoneTags: phoneTags(), nativeRTL: nativeRTL(), running: appLocale() });

export const currentChoice = (): LanguageChoice => readStoredLanguage()?.choice ?? 'phone';

/** For the list, and for the question that comes before a restart. */
export function preview(choice: LanguageChoice): { locale: AppLocale; restarts: boolean } {
  const { locale, restart } = planFor(choice);
  return { locale, restarts: restart };
}

/** A plain text in the language that is about to be chosen. tr() only knows the language of this run. */
export function textIn(locale: AppLocale, key: MessageKey): string {
  const [namespace, name] = key.split('.');
  const text = loadCatalog(locale)?.[namespace]?.[name] ?? (en as unknown as Catalog)[namespace]?.[name];
  return typeof text === 'string' ? text : key;
}

/** Far longer than this run lives once the phone has begun to restart it. */
const RESTART_MS = 5_000;

/**
 * 'notSaved': nothing was changed. 'saved': the choice changes nothing on the screen, so there is no restart.
 * 'restartFailed': the choice is stored and shows at the next start. After a restart there is nobody left to tell.
 */
export async function changeLanguage(choice: LanguageChoice): Promise<'notSaved' | 'saved' | 'restartFailed'> {
  const { remember, setDirection, restart } = planFor(choice);
  if (!storeLanguage(remember)) return 'notSaved';
  if (setDirection) setNativeDirection(setDirection);
  if (!restart) return 'saved';
  try {
    await restartApp();
    await new Promise((resolve) => { setTimeout(resolve, RESTART_MS); });
  } catch { /* told below */ }
  return 'restartFailed';
}
