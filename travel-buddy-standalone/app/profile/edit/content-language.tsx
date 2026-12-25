/**
 * Content Language — lets users choose which language they prefer to see
 * content in. When set, the feed translation pipeline shows "See translation"
 * toggles on posts whose detected language differs from this preference.
 *
 * Uses the existing LanguagePreferenceContext (preferred_language on the
 * profile row) — the same field that message translation also reads.
 */
import React, { useCallback, useState } from 'react';
import {
  View, Text, Pressable, FlatList, ActivityIndicator, Alert, StyleSheet,
} from 'react-native';
import { Check, Globe } from 'lucide-react-native';
import {
  SettingsScreen, SettingsSection, SettingsDivider,
} from '../../../src/components/settings/SettingsUI';
import { PP } from '../../../src/theme/passportTokens';
import { space, type as t } from '../../../src/theme/tokens';
import { useLanguagePreference } from '../../../src/context/LanguagePreferenceContext'; import { errorCopy } from '../../../src/lib/errorCopy'; import { AppLanguageRow } from '../../../src/components/settings/AppLanguageLinks'; import { tr } from '../../../src/i18n/index.ts'; import { trx } from '../../../src/i18n/rich.ts';

/** All ISO 639-1 codes from SUPPORTED_LANGUAGE_CODES in api-server/src/routes/profile.ts */
const LANGUAGE_OPTIONS: { code: string; label: string }[] = [
  { code: 'en', label: tr('profile.english') },
  { code: 'es', label: tr('profile.spanish') },
  { code: 'fr', label: tr('profile.french') },
  { code: 'de', label: tr('profile.german') },
  { code: 'it', label: tr('profile.italian') },
  { code: 'pt', label: tr('profile.portuguese') },
  { code: 'nl', label: tr('profile.dutch') },
  { code: 'sv', label: tr('profile.swedish') },
  { code: 'pl', label: tr('profile.polish') },
  { code: 'ru', label: tr('profile.russian') },
  { code: 'tr', label: tr('profile.turkish') },
  { code: 'ar', label: tr('profile.arabic') },
  { code: 'hi', label: tr('profile.hindi') },
  { code: 'ja', label: tr('profile.japanese') },
  { code: 'ko', label: tr('profile.korean') },
  { code: 'zh', label: tr('profile.chineseSimplified') },
  { code: 'zh-TW', label: tr('profile.chineseTraditional') },
  { code: 'th', label: tr('profile.thai') },
  { code: 'vi', label: tr('profile.vietnamese') },
  { code: 'id', label: tr('profile.indonesian') },
  { code: 'tl', label: tr('profile.filipino') },
];

function languageLabel(code: string | null): string {
  if (!code) return tr('common.notSet');
  return LANGUAGE_OPTIONS.find((l) => l.code === code)?.label ?? code;
}

type RowItem = { code: string | null; label: string };

const LIST_DATA: RowItem[] = [
  { code: null, label: tr('profile.noPreferredLanguage') },
  ...LANGUAGE_OPTIONS,
];

export default function ContentLanguageScreen() {
  const { preferredLanguage, loading, unread, reload, updateLanguage } = useLanguagePreference();
  const [busy, setBusy] = useState(false);

  const handleSelect = useCallback(async (code: string | null) => {
    if (!unread && code === (preferredLanguage ?? null)) return;
    setBusy(true);
    const res = await updateLanguage(code);
    setBusy(false);
    if (!res.ok) {
      Alert.alert(tr('common.error'), errorCopy(res.message, tr('profile.couldNotUpdateLanguagePreferenceTry')));
    }
  }, [preferredLanguage, unread, updateLanguage]);

  const currentLabel = loading ? tr('common.loading') : unread ? tr('profile.couldNotBeLoaded') : languageLabel(preferredLanguage ?? null);

  return (
    <SettingsScreen
      title={tr('profile.contentLanguage')}
      subtitle={tr('profile.choosePreferredTranslationLanguage')}
    >
      {/* First, so that the list below cannot look like the choices for it. */}
      <SettingsSection><AppLanguageRow /></SettingsSection>
      <SettingsSection
        title={tr('settings.contentLanguageSection')}
        subtitle={
          tr('profile.usedSupportedContentTranslationsTelegraph'
)
        }
      >
        <View style={styles.currentRow}>
          <Globe size={16} color={PP.inkMuted} />
          <Text style={styles.currentLabel}>
            {trx('profile.current', { currentLabel: <Text style={styles.currentValue}>{currentLabel}</Text> })
}
          </Text>
          {(loading || busy) && <ActivityIndicator size="small" color={PP.inkMuted} />}
          {unread && !busy && (
            <Pressable onPress={reload} hitSlop={12} accessibilityRole="button" accessibilityLabel={tr('common.tryAgain')} testID="lang-retry">
              <Text style={styles.retry}>{tr('common.tryAgain')}</Text>
            </Pressable>
          )}
        </View>
      </SettingsSection>
      <SettingsSection title={tr('profile.selectLanguage')}>
        <FlatList
          data={LIST_DATA}
          keyExtractor={(item) => item.code ?? '__none__'}
          scrollEnabled={false}
          renderItem={({ item, index }) => {
            const selected = !loading && !unread && (preferredLanguage ?? null) === item.code;
            return (
              <View>
                {index > 0 && <SettingsDivider />}
                <Pressable
                  style={({ pressed }) => [styles.langRow, pressed && { opacity: 0.7 }]}
                  onPress={() => handleSelect(item.code)}
                  disabled={busy || loading}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={item.label}
                  testID={`lang-option-${item.code ?? 'none'}`}
                >
                  <Text style={[styles.langLabel, selected && styles.langLabelSelected]}>
                    {item.label}
                  </Text>
                  {selected ? (
                    <Check size={18} color={PP.inkLight} />
                  ) : null}
                </Pressable>
              </View>
            );
          }}
        />
      </SettingsSection>
    </SettingsScreen>
  );
}

const styles = StyleSheet.create({
  currentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    minHeight: 48,
  },
  currentLabel: { ...t.small, color: PP.inkMuted, flex: 1 },
  currentValue: { ...t.small, color: PP.ink, fontWeight: '700' },
  retry: { ...t.small, color: PP.inkLight, fontWeight: '700' },

  langRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    minHeight: 52,
  },
  langLabel: { ...t.body, color: PP.ink, flexShrink: 1 },
  langLabelSelected: { fontWeight: '700', color: PP.inkLight },
});
