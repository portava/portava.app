/**
 * The ways to the language screen. Both show a globe and the language's own name, because the person who needs them
 * most cannot read the words around them.
 */
import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Globe } from 'lucide-react-native';
import { appLocale, tr } from '../../i18n/index.ts';
import { LOCALES } from '../../i18n/locales.ts';
import { PP } from '../../theme/passportTokens.ts';
import { radius, space, type as t } from '../../theme/tokens.ts';
import { SettingsRow } from './SettingsUI.tsx';

const ownName = () => LOCALES[appLocale()].nativeName;
const openLanguages = () => router.push('/settings/language');

/** A row for the settings pages. */
export function AppLanguageRow() {
  return (
    <SettingsRow
      icon={<Globe size={18} color={PP.ink} />}
      title={tr('settings.appLanguage')}
      subtitle={ownName()}
      onPress={openLanguages}
      accessibilityLabel={tr('settings.appLanguageIs', { language: ownName() })}
      testID="app-language"
    />
  );
}

/** For the sign-in screen: over the dark picture, before the form for a screen reader, and above it on the screen. */
export function AppLanguageButton() {
  const insets = useSafeAreaInsets();
  return (
    <Pressable
      style={({ pressed }) => [st.button, { top: insets.top + space.sm }, pressed && { opacity: 0.7 }]}
      onPress={openLanguages}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={tr('settings.appLanguageIs', { language: ownName() })}
      testID="app-language"
    >
      <Globe size={16} color="#FFFFFF" />
      <Text style={st.name} numberOfLines={1}>{ownName()}</Text>
    </Pressable>
  );
}

const st = StyleSheet.create({
  button: {
    position: 'absolute', end: space.lg, zIndex: 1,
    flexDirection: 'row', alignItems: 'center', gap: 6,
    minHeight: 36, paddingHorizontal: space.md,
    borderRadius: radius.pill, borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)',
    backgroundColor: 'rgba(10,10,20,0.55)',
  },
  name: { ...t.small, color: '#FFFFFF', fontWeight: '600' },
});
