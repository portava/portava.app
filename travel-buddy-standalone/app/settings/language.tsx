/**
 * The language of the app itself. Reachable without an account, from the sign-in screen.
 *
 * One run of the app has one language, so choosing another one restarts it. The question before that is asked in both
 * languages: whoever changes the language may not be able to read the present one.
 */
import React, { useState } from 'react';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import { Check, Languages } from 'lucide-react-native';
import { SettingsDivider, SettingsRow, SettingsScreen, SettingsSection } from '../../src/components/settings/SettingsUI';
import { useSession } from '../../src/context/SessionContext';
import { changeLanguage, currentChoice, preview, textIn, type LanguageChoice } from '../../src/i18n/changeLanguage.ts';
import { appLocale, isRTL, tr, titleThen } from '../../src/i18n/index.ts';
import { APP_LOCALES, LOCALES, type AppLocale } from '../../src/i18n/locales.ts';
import { PP } from '../../src/theme/passportTokens';

/** A line begins at the side where its first letter belongs. This mark lets a name in the other script begin where the list does. */
function nameInList(locale: AppLocale): string {
  const { nativeName, direction } = LOCALES[locale];
  return direction === LOCALES[appLocale()].direction ? nativeName : `${isRTL() ? '\u200f' : '\u200e'}${nativeName}`;
}

type Question = 'settings.changeLanguageBody' | 'settings.changeLanguageSignsOutBody';

export default function LanguageScreen() {
  const { isAuthed } = useSession();
  const [choice, setChoice] = useState<LanguageChoice>(currentChoice);
  const [busy, setBusy] = useState(false);

  async function change(next: LanguageChoice, locale: AppLocale, loginMayEnd = false) {
    setBusy(true);
    const result = await changeLanguage(next, loginMayEnd); // no answer when it restarts: the rows stay locked until the app is gone
    setBusy(false);
    if (result === 'signsOut') {
      ask(locale, tr('settings.changeLanguageSignsOutTitle'), 'settings.changeLanguageSignsOutBody', () => change(next, locale, true));
      return;
    }
    if (result === 'notSaved' || result === 'notNow') {
      Alert.alert(tr('settings.languageNotSavedTitle'), tr('settings.languageNotSavedBody'));
      return;
    }
    setChoice(next);
    if (result === 'restartFailed') Alert.alert(tr('settings.languageSavedTitle'), tr('settings.languageSavedBody', { language: LOCALES[locale].nativeName }));
  }

  /** The question before the restart, in the present language and in the one that was picked. */
  function ask(locale: AppLocale, title: string, body: Question, restart: () => Promise<void>) {
    const both = (key: Question | 'common.cancel' | 'settings.changeLanguageButton', between: string) => {
      const [now, then] = [tr(key), textIn(locale, key)];
      return now === then ? now : `${now}${between}${then}`;
    };
    Alert.alert(title, both(body, '\n\n'), [
      { text: both('common.cancel', ' / '), style: 'cancel' },
      { text: both('settings.changeLanguageButton', ' / '), onPress: () => { void restart(); } },
    ]);
  }

  function pick(next: LanguageChoice) {
    if (next === choice) return;
    const { locale, restarts } = preview(next);
    if (restarts) ask(locale, tr('settings.changeLanguageTitle', { language: LOCALES[locale].nativeName }), 'settings.changeLanguageBody', () => change(next, locale));
    else void change(next, locale);
  }

  const row = (option: LanguageChoice, title: string, subtitle?: string) => (
    <SettingsRow
      title={title}
      subtitle={subtitle}
      wholeSubtitle
      onPress={() => pick(option)}
      disabled={busy}
      right={option === choice ? <Check size={18} color={PP.inkLight} /> : null}
      accessibilityRole="radio"
      accessibilityLabel={subtitle ? titleThen(title, subtitle) : title}
      accessibilityState={{ checked: option === choice, disabled: busy }}
      testID={`language-${option}`}
    />
  );

  return (
    <SettingsScreen title={tr('settings.appLanguage')} subtitle={tr('settings.appLanguageHint')}>
      <SettingsSection>
        {row('phone', tr('settings.samePhone'), tr('settings.samePhoneGives', { language: LOCALES[preview('phone').locale].nativeName }))}
      </SettingsSection>
      <SettingsSection title={tr('settings.languages')}>
        {APP_LOCALES.map((locale, index) => (
          <React.Fragment key={locale}>
            {index > 0 && <SettingsDivider />}
            {row(locale, nameInList(locale), LOCALES[locale].review === 'machine' ? tr('settings.machineTranslated') : undefined)}
          </React.Fragment>
        ))}
      </SettingsSection>
      {isAuthed && (
        <SettingsSection>
          <SettingsRow
            icon={<Languages size={18} color={PP.ink} />}
            title={tr('settings.contentLanguage')}
            subtitle={tr('settings.contentLanguageHint')}
            onPress={() => router.push('/profile/edit/content-language')}
            testID="to-content-language"
          />
        </SettingsSection>
      )}
    </SettingsScreen>
  );
}
