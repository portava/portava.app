/**
 * Sets the language of this run. The entry of the app (index.ts) imports it before any other module, so that a text
 * in a module-level table is already in it. Everything here is synchronous and guarded: a start never waits for a
 * language and never fails over one.
 */
import React from 'react';
import { AppRegistry, AppState, I18nManager, Platform, StyleSheet, View } from 'react-native';
import { installApiLanguage } from './apiLanguage.ts';
import { appLocale, isRTL, setActiveLocale } from './core.ts';
import { setPhoneClock, setPhoneFirstWeekday } from './format.ts';
import { readStoredLanguage, storeLanguage } from './languageStore.ts';
import { loadCatalog } from './loadCatalog.ts';
import { beginAfter, somethingWouldBeCutOff } from './ownRestart.ts';
import { nativeRTL, phoneDecimalSign, phoneFirstWeekday, phoneTags, phoneUses24Hour, restartApp, setNativeDirection } from './phone.ts';
import { restartInto } from './restartInto.ts';
import { planRun, type LanguagePlan, type StoredLanguage } from './startPlan.ts';
import { setPhoneDecimalSign } from './typedNumbers.ts';
import { installReadableStyles } from './typography.ts';

function carryOut({ remember, setDirection, restart }: LanguagePlan): void {
  const remembered = remember === null || storeLanguage(remember);
  if (setDirection) setNativeDirection(setDirection);
  // When the phone refuses, the app carries on as it is, and the next start is right.
  if (restart && remembered) restartApp().catch(() => {});
}

/** What the phone does by itself. react-native-web knows nothing of the html element's direction. */
function setPageDirection(): void {
  document.documentElement.lang = { zh: 'zh-Hans', pt: 'pt-BR' }[appLocale() as string] ?? appLocale(); // Chinese and Japanese share signs that each of them draws in its own way
  document.documentElement.dir = isRTL() ? 'rtl' : 'ltr'; if (appLocale() === 'ko') document.documentElement.style.wordBreak = 'keep-all'; // Korean has spaces, but a browser also ends a line in the middle of a word
  if (!isRTL()) return;
  // Asked by the headers of the navigation; in a browser the answer is always "left to right".
  Object.assign(I18nManager, { isRTL: true, getConstants: () => ({ isRTL: true, doLeftAndRightSwapInRTL: false }) });
  // Start and end in styles come from a context that only a view with `dir` sets. This hook puts one around the whole
  // app; setWrapperComponentProvider would be the obvious way, but Expo's web build leaves such a wrapper out.
  AppRegistry.setComponentProviderInstrumentationHook((provider) => {
    const App = provider();
    return (props) => React.createElement(View, { dir: 'rtl', style: { flex: 1 } } as object, React.createElement(App, props));
  });
}

const stored = readStoredLanguage();
beginAfter(stored?.note);
const plan = planRun({
  stored, phoneTags: phoneTags(), nativeRTL: nativeRTL(), running: null,
  inBackground: AppState.currentState === 'background',
});
setActiveLocale(plan.locale, loadCatalog(plan.locale), plan.phoneTag);
installReadableStyles(StyleSheet);
setPhoneClock(phoneUses24Hour());
setPhoneFirstWeekday(phoneFirstWeekday());
setPhoneDecimalSign(phoneDecimalSign());
installApiLanguage();

carryOut(plan);
if (Platform.OS === 'web') {
  if (typeof document !== 'undefined') setPageDirection();
} else {
  // Android calls every run a background one until its screen is there.
  let seen = AppState.currentState === 'active';
  let settled = false;
  /**
   * Again whenever the app comes to the front. A run that began in the background gets its restart here, when it no
   * longer cuts anything off. And Android keeps the app running while its language is changed in the phone's settings.
   *
   * Nobody is asked, so nobody may lose anything: when something could not go along (ownRestart.ts), this run stays as
   * it is and the next start is right. Text on the screen is not in danger here, because Android itself draws the
   * screens anew when its language changes. Later it would be, so there is one try for each run.
   */
  AppState.addEventListener('change', (state) => {
    if (state !== 'active' || settled) return;
    const next = planRun({
      stored: readStoredLanguage(), phoneTags: phoneTags(), nativeRTL: nativeRTL(), running: appLocale(), inBackground: false,
    });
    const { remember, restart, setDirection } = next;
    if (restart && remember) {
      settled = true;
      void restartUnasked({ remember, setDirection }, seen).then((outcome) => { settled = outcome !== 'notNow'; });
    } else carryOut(next);
    seen = true;
  });
}

async function restartUnasked(next: { remember: StoredLanguage; setDirection: LanguagePlan['setDirection'] }, seen: boolean) {
  const outcome = await somethingWouldBeCutOff() ? 'cutsOff' : await restartInto(next, { seen, now: () => AppState.currentState === 'active' });
  if (next.setDirection) setNativeDirection(next.setDirection); // for the next start
  return outcome;
}
