/**
 * About Me — Interests + Travel Style chips.
 * Option lists (SOCIAL_INTEREST_OPTIONS, TRAVEL_STYLE_OPTIONS) and the
 * diff-against-original updateMyProfile patch are copied verbatim from the
 * legacy edit-profile monolith.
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
  ChipGrid, FieldLabel, FieldHint, type SaveState,
} from '../../../src/components/settings/SettingsUI';
import { SettingsLoadFailed } from '../../../src/components/settings/SettingsLoadFailed'; import { tr } from '../../../src/i18n/index.ts'; import { interestLabel } from '../../../src/lib/profile/interestOptions.ts'; import { travelWord } from '../../../src/lib/profile/travelWords.ts';

const TRAVEL_STYLE_OPTIONS = [
  'Adventure', 'Culture', 'Luxury', 'Backpacking', 'Slow travel', // i18n-ignore: stored words, shown through travelWord()
  'Road trips', 'City breaks', 'Beach & sun', 'Photography', // i18n-ignore: stored
  'Food & drink', 'Wildlife', 'Hiking', // i18n-ignore: stored
];

const SOCIAL_INTEREST_OPTIONS = [
  'Food', 'Photography', 'Nightlife', 'Wellness', 'Shopping', // i18n-ignore: stored words, shown through interestLabel()
  'Nature', 'History', 'Architecture', 'Music', 'Art', 'Sport', 'Reading', // i18n-ignore: stored
];

const INTEREST_CHIP_OPTIONS = SOCIAL_INTEREST_OPTIONS.map((i) => ({ key: i, label: interestLabel(i) }));
const TRAVEL_STYLE_CHIP_OPTIONS = TRAVEL_STYLE_OPTIONS.map((s) => ({ key: s, label: travelWord(s) }));

interface FormState {
  interests: string[];
  travelStyles: string[];
  /** Legacy singular travel style; null once cleared. */
  legacyStyle: string | null;
}

export default function AboutScreen() {
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<FormState>({ interests: [], travelStyles: [], legacyStyle: null });
  const [originalForm, setOriginalForm] = useState<FormState | null>(null);
  const [attempt, setAttempt] = useState(0);

  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveLockRef = useRef(false);
  const savedThenBack = useSavedThenBack(setSaveState);

  const isDirty = originalForm !== null && (
    form.interests.join(',') !== originalForm.interests.join(',') ||
    form.travelStyles.join(',') !== originalForm.travelStyles.join(',') ||
    form.legacyStyle !== originalForm.legacyStyle
  );
  useUnsavedGuard(isDirty);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    getMyProfile().then((res) => {
      if (!alive) return;
      if (res.ok && res.data) {
        const p: OwnProfile = res.data;
        const initial: FormState = {
          interests: p.interests ?? [],
          travelStyles: p.travelStyles ?? [],
          legacyStyle: p.travelStyle ?? null,
        };
        setForm(initial);
        setOriginalForm(initial);
      }
      setLoading(false);
    }).catch(() => { if (alive) setLoading(false); });
    return () => {
      alive = false;
    };
  }, [attempt]);

  const handleSave = async () => {
    if (saveLockRef.current || !isDirty) return;
    saveLockRef.current = true;
    setSaveState('saving');
    setSaveError(null);
    try {
      const patch: Parameters<typeof updateMyProfile>[0] = {};
      if (form.travelStyles.join(',') !== (originalForm?.travelStyles ?? []).join(',')) {
        patch.travelStyles = form.travelStyles;
      }
      if (form.interests.join(',') !== (originalForm?.interests ?? []).join(',')) {
        patch.interests = form.interests;
      }
      if (form.legacyStyle !== (originalForm?.legacyStyle ?? null)) {
        // Explicit null clears the legacy singular travel style on the server.
        patch.travelStyle = form.legacyStyle;
      }

      if (Object.keys(patch).length === 0) {
        setSaveState('idle');
        saveLockRef.current = false;
        return;
      }

      const res = await updateMyProfile(patch);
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
      <SettingsScreen title={tr('profile.aboutMe')}>
        <View style={st.loadingWrap}>
          <ActivityIndicator color={PP.ink} size="large" />
        </View>
      </SettingsScreen>
    );
  }

  if (!originalForm) return <SettingsLoadFailed title={tr('profile.aboutMe')} onRetry={() => setAttempt((n) => n + 1)} />;

  return (
    <SettingsScreen title={tr('profile.aboutMe')}>
      <SettingsSection title={tr('profile.interests')} subtitle={tr('profile.whatLoveDoWhileTraveling')}>
        <View style={st.field}>
          <ChipGrid
            options={INTEREST_CHIP_OPTIONS}
            selected={form.interests}
            onToggle={(key) => setForm((f) => ({
              ...f,
              interests: f.interests.includes(key)
                ? f.interests.filter((i) => i !== key)
                : [...f.interests, key],
            }))}
          />
        </View>
      </SettingsSection>

      <SettingsSection title={tr('profile.travelStyle')} subtitle={tr('profile.howLikeTravel')}>
        <View style={st.field}>
          <ChipGrid
            options={TRAVEL_STYLE_CHIP_OPTIONS}
            selected={form.travelStyles}
            onToggle={(key) => setForm((f) => ({
              ...f,
              travelStyles: f.travelStyles.includes(key)
                ? f.travelStyles.filter((s) => s !== key)
                : [...f.travelStyles, key],
            }))}
          />
        </View>
        {originalForm?.legacyStyle ? (
          <View style={st.field}>
            <FieldLabel>{tr('profile.legacyTravelStyle')}</FieldLabel>
            <ChipGrid
              options={[{ key: originalForm.legacyStyle, label: travelWord(originalForm.legacyStyle) }]}
              selected={form.legacyStyle ? [form.legacyStyle] : []}
              onToggle={() => setForm((f) => ({
                ...f,
                legacyStyle: f.legacyStyle ? null : (originalForm?.legacyStyle ?? null),
              }))}
            />
            <FieldHint>{tr('profile.tapDeselectSaveRemoveTravelStyle')}</FieldHint>
          </View>
        ) : null}
      </SettingsSection>

      <SaveBar state={saveState} onPress={handleSave} disabled={!isDirty} error={saveError} />
    </SettingsScreen>
  );
}

const st = StyleSheet.create({
  loadingWrap: { paddingVertical: space.xxxl, alignItems: 'center' },
  field: { padding: space.md },
});
