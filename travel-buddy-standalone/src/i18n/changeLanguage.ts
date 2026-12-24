/** Picking a language: what a choice would give, and the change itself. */
import { en } from './catalogs/en/index.ts';
import { appLocale, type Catalog, type MessageKey } from './core.ts';
import { readStoredLanguage, storeLanguage } from './languageStore.ts';
import { loadCatalog } from './loadCatalog.ts';
import type { AppLocale } from './locales.ts';
import { nativeRTL, phoneTags, setNativeDirection } from './phone.ts';
import { restartInto, type NoRestart } from './restartInto.ts';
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

/**
 * 'saved': the choice changes nothing on the screen, so there is no restart. 'signsOut': nothing has changed yet, because
 * the restart would end the login of somebody who did not tick "Remember me"; `loginMayEnd` says that they know.
 * The others: restartInto.ts.
 */
export async function changeLanguage(choice: LanguageChoice, loginMayEnd = false): Promise<'saved' | NoRestart> {
  const { remember, setDirection, restart } = planFor(choice);
  if (restart) return restartInto({ remember, setDirection }, { loginMayEnd });
  if (!storeLanguage(remember)) return 'notSaved';
  if (setDirection) setNativeDirection(setDirection);
  return 'saved';
}
