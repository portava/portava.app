/**
 * Languages — view and edit spokenLanguages.
 * A focused screen for the Languages entry in the Travel Identity menu,
 * reusing the chip pattern from identity.tsx.
 */
import React, { useEffect, useRef, useState } from 'react';
import { View, ActivityIndicator, StyleSheet } from 'react-native';
import { getMyProfile, updateMyProfile } from '../../../src/services/profile';
import { resolveProfileSaveOutcome } from '../../../src/services/profileSaveFlow';
import type { OwnProfile } from '../../../src/types/models';
import { PP } from '../../../src/theme/passportTokens';
import { space } from '../../../src/theme/tokens';
import {
  SettingsScreen, SettingsSection, SaveBar, useUnsavedGuard, useSavedThenBack,
  ChipGrid, type SaveState,
} from '../../../src/components/settings/SettingsUI';
import { SettingsLoadFailed } from '../../../src/components/settings/SettingsLoadFailed';
import { SmartInput } from '../../../src/platform/input-assistance/components/SmartInput.tsx';
import { SOCIAL_FIELD_IDS, registerSocialFields } from '../../../src/platform/input-assistance/social/socialFields.ts';
import type { InputSuggestion } from '../../../src/platform/input-assistance/types/inputSuggestion.ts'; import { codeText, tr } from '../../../src/i18n/index.ts'; import { LANGUAGE_DICTIONARY } from '../../../src/platform/input-assistance/data/languages.ts';

// The "add a language" field (census G224/G212, lead rulings PR-D2-5/PR-D2-9):
// a `language` field answers a dictionary hit from the shipped list with no
// request, and asks the server otherwise.
registerSocialFields();

/** The profile accepts at most 20 languages (routes/profile.ts). */
const MAX_LANGUAGES = 20;

/** Add a picked language once (case-insensitively), within the profile's cap. */
export function withLanguage(current: string[], label: string): string[] {
  const l = label.trim();
  if (!l) return current;
  if (current.some((c) => c.toLowerCase() === l.toLowerCase())) return current;
  if (current.length >= MAX_LANGUAGES) return current;
  return [...current, l];
}

const SPOKEN_LANGUAGE_OPTIONS = [
  'English', 'Spanish', 'French', 'German', 'Portuguese', 'Italian', // i18n-ignore: stored names, shown through codeText()
  'Dutch', 'Swedish', 'Polish', 'Russian', 'Turkish', 'Arabic', // i18n-ignore: stored
  'Hindi', 'Japanese', 'Korean', 'Mandarin', 'Thai', 'Vietnamese', // i18n-ignore: stored
  'Indonesian', 'Filipino', // i18n-ignore: stored
];

const LANGUAGE_CHIP_OPTIONS = SPOKEN_LANGUAGE_OPTIONS.map((l) => ({ key: l, label: codeText(l) }));

interface FormState {
  spokenLanguages: string[];
}

export default function LanguagesScreen() {
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<FormState>({ spokenLanguages: [] });
  const [langQuery, setLangQuery] = useState('');
  const [originalForm, setOriginalForm] = useState<FormState | null>(null);
  const [attempt, setAttempt] = useState(0);

  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveLockRef = useRef(false);
  const savedThenBack = useSavedThenBack(setSaveState);

  const isDirty = originalForm !== null &&
    form.spokenLanguages.join(',') !== originalForm.spokenLanguages.join(',');
  useUnsavedGuard(isDirty);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    getMyProfile().then((res) => {
      if (!alive) return;
      if (res.ok && res.data) {
        const p: OwnProfile = res.data;
        const initial: FormState = { spokenLanguages: p.spokenLanguages ?? [] };
        setForm(initial);
        setOriginalForm(initial);
      }
      setLoading(false);
    }).catch(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [attempt]);

  const handleSave = async () => {
    if (saveLockRef.current || !isDirty) return;
    saveLockRef.current = true;
    setSaveState('saving');
    setSaveError(null);
    try {
      const res = await updateMyProfile({ spokenLanguages: form.spokenLanguages });
      const outcome = resolveProfileSaveOutcome(res);
      if (outcome.kind === 'error') {
        setSaveError(outcome.message);
        setSaveState('error');
        saveLockRef.current = false;
        return;
      }
      setOriginalForm(form);
      savedThenBack();
    } finally {
      saveLockRef.current = false;
    }
  };

  if (loading) {
    return (
      <SettingsScreen title={tr('profile.languages')}>
        <View style={st.loadingWrap}>
          <ActivityIndicator color={PP.ink} size="large" />
        </View>
      </SettingsScreen>
    );
  }

  if (!originalForm) return <SettingsLoadFailed title={tr('profile.languages')} onRetry={() => setAttempt((n) => n + 1)} />;

  return (
    <SettingsScreen title={tr('profile.languages')}>
      <SettingsSection title={tr('profile.languagesISpeak2')} subtitle={tr('profile.selectAllThatApply')}>
        <View style={st.field}>
          <SmartInput
            fieldId={SOCIAL_FIELD_IDS.profileLanguages}
            context="language"
            value={langQuery}
            onChangeText={setLangQuery}
            onSelectSuggestion={(s: InputSuggestion) => {
              setForm((f) => ({ ...f, spokenLanguages: withLanguage(f.spokenLanguages, storedLanguage(s.label)) }));
              setLangQuery('');
              return false; // handled: the pick becomes a chip, not text in the field
            }}
            label={tr('profile.addALanguage')}
            placeholder={tr('profile.addAnotherLanguage')}
            testID="language-add-input"
          />
        </View>
        <View style={st.field}>
          <ChipGrid
            options={[
              ...LANGUAGE_CHIP_OPTIONS,
              // A language added above that is not one of the preset chips still
              // shows (selected) so it can be seen and removed.
              ...form.spokenLanguages
                .filter((l) => !SPOKEN_LANGUAGE_OPTIONS.includes(l))
                .map((l) => ({ key: l, label: codeText(l) })),
            ]}
            selected={form.spokenLanguages}
            onToggle={(key) => setForm((f) => ({
              ...f,
              spokenLanguages: f.spokenLanguages.includes(key)
                ? f.spokenLanguages.filter((l) => l !== key)
                : [...f.spokenLanguages, key],
            }))}
          />
        </View>
      </SettingsSection>

      <SaveBar state={saveState} onPress={handleSave} disabled={!isDirty} error={saveError} />
    </SettingsScreen>
  );
}

const st = StyleSheet.create({
  loadingWrap: { paddingVertical: space.xxxl, alignItems: 'center' },
  field: { padding: space.md },
});

/** The profile stores a language by its English name, also when a suggestion says it in the reader's words. */
function storedLanguage(suggested: string): string {
  const names = [...SPOKEN_LANGUAGE_OPTIONS, ...LANGUAGE_DICTIONARY.map((entry) => entry.label)];
  return names.find((name) => codeText(name) === suggested.trim()) ?? suggested;
}
