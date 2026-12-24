/**
 * What the app does about its language: which one it is in, what the phone is told about the layout direction, and
 * whether the app restarts for either. Pure, so every case can be tested without a phone (__tests__/startPlan.test.ts);
 * boot.ts and changeLanguage.ts read the facts and carry the plan out.
 *
 * The phone decides the direction of the layout while it starts the app, so a direction that is set now shows after
 * one restart. A run has one language, so another one needs a restart too.
 */
import { LOCALES, isAppLocale, matchLocale, type AppLocale, type LocaleInfo } from './locales.ts';
import type { RestartNote } from './ownRestart.ts';

type Direction = LocaleInfo['direction'];
/** 'phone' follows the phone: the first language on its own list that the app comes in. */
export type LanguageChoice = AppLocale | 'phone';

/** What the phone keeps between two runs (languageStore.ts). */
export interface StoredLanguage {
  choice: LanguageChoice;
  /** The language the app has restarted into, until a run finds everything right. It keeps a restart from repeating. */
  restartedInto: AppLocale | null;
  /** For the run right after a restart, which takes it out again (ownRestart.ts). */
  note?: RestartNote;
}

/** Reads what was stored. Anything else, such as a language of a newer version, counts as no choice. */
export function parseStored(text: string | null): StoredLanguage {
  let value: { choice?: unknown; restartedInto?: unknown; note?: RestartNote } | null = null;
  try { value = JSON.parse(text ?? 'null'); } catch { /* half a file: no choice */ }
  return {
    choice: isAppLocale(value?.choice) ? value.choice : 'phone',
    restartedInto: isAppLocale(value?.restartedInto) ? value.restartedInto : null,
    ...(value?.note ? { note: value.note } : null),
  };
}

export interface PhoneFacts {
  /** The phone's languages, the preferred one first: "vi-VN", "en-US". */
  phoneTags: readonly string[];
  /** Whether the layout of this run is right to left. null where the app cannot tell the phone (a browser). */
  nativeRTL: boolean | null;
  /** The language this run is in already; null while it starts. */
  running: AppLocale | null;
}

const languageFor = (choice: LanguageChoice, phoneTags: readonly string[]): AppLocale =>
  (choice === 'phone' ? matchLocale(phoneTags) : choice);

/** The direction the phone has to be told, or null when the layout already has it. */
function directionToSet(locale: AppLocale, nativeRTL: boolean | null): Direction | null {
  const { direction } = LOCALES[locale];
  return nativeRTL === null || nativeRTL === (direction === 'rtl') ? null : direction;
}

export interface LanguagePlan {
  locale: AppLocale;
  /** The phone's own setting for this language when it has one ("ar-EG" for Arabic), for dates and numbers. */
  phoneTag: string | null;
  setDirection: Direction | null;
  /** Only once `remember` is stored: a restart that is forgotten could repeat without end. */
  restart: boolean;
  /** null: what is stored is right. */
  remember: StoredLanguage | null;
}

/** At every start, and whenever the app comes back to the front. */
export function planRun(facts: PhoneFacts & {
  /** null: it could not be read, so nobody knows what was chosen. */
  stored: StoredLanguage | null;
  /** The run was started for a background task, such as a place that was left. */
  inBackground: boolean;
}): LanguagePlan {
  const { stored, phoneTags, nativeRTL, running, inBackground } = facts;
  const locale = languageFor(stored?.choice ?? 'phone', phoneTags);
  const phoneTag = phoneTags.find((tag) => tag.toLowerCase().split(/[-_]/)[0] === locale) ?? phoneTags[0] ?? null;
  const asItIs: LanguagePlan = { locale, phoneTag, setDirection: null, restart: false, remember: null };
  // Without the choice the language is a guess, and nothing is changed or restarted on a guess.
  if (!stored) return asItIs;
  const { choice, restartedInto } = stored;
  // Only by the run that begins with it: one that is just being restarted would take it away from the next.
  const takeOutNote = running === null && stored.note !== undefined;
  const setDirection = directionToSet(locale, nativeRTL);
  if (!setDirection && (running ?? locale) === locale) {
    return restartedInto || takeOutNote ? { ...asItIs, remember: { choice, restartedInto: null } } : asItIs;
  }
  // Still wrong after its restart: the direction is set once more for the next start, and this run carries on.
  // A restart in the background would cut off the task that the run was started for.
  if (inBackground || restartedInto === locale) return { ...asItIs, setDirection, remember: takeOutNote ? { choice, restartedInto } : null };
  return { ...asItIs, setDirection, restart: true, remember: { choice, restartedInto: locale } };
}

/**
 * When a language is picked in Settings. No restart when nothing changes, such as "English" on a phone in English.
 * A picked language always tells its direction, so that it also stays when the phone itself changes language later.
 */
export function planChoice(choice: LanguageChoice, facts: PhoneFacts): LanguagePlan & { remember: StoredLanguage } {
  const stored: StoredLanguage = { choice, restartedInto: null };
  const plan = planRun({ ...facts, stored, inBackground: false });
  return { ...plan, setDirection: choice === 'phone' ? plan.setDirection : LOCALES[choice].direction, remember: plan.remember ?? stored };
}
