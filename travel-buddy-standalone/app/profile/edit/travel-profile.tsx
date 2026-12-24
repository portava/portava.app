/**
 * Travel Profile — meetup/travel style preferences (from the legacy monolith
 * edit screen) plus AI Trip Preferences (absorbed from app/settings/index.tsx,
 * saved via patchPreferences) and Availability tags.
 *
 * One page-level SaveBar. updateMyProfile and patchPreferences are each only
 * called when their own fields changed.
 */
import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, ActivityIndicator, StyleSheet } from 'react-native';
import {
  SettingsScreen, SettingsSection, FieldLabel, ChipGrid, ToggleRow, SaveBar,
  useUnsavedGuard, useSavedThenBack, type SaveState,
} from '../../../src/components/settings/SettingsUI';
import { SettingsLoadFailed } from '../../../src/components/settings/SettingsLoadFailed';
import { PP } from '../../../src/theme/passportTokens';
import { space } from '../../../src/theme/tokens';
import { getMyProfile, updateMyProfile } from '../../../src/services/profile';
import { resolveProfileSaveOutcome } from '../../../src/services/profileSaveFlow';
import { fetchPreferences, patchPreferences } from '../../../src/services/intelligence'; import { errorCopy } from '../../../src/lib/errorCopy';
import type { OwnProfile } from '../../../src/types/models'; import { tr } from '../../../src/i18n/index.ts'; import { interestText } from '../../../src/lib/profile/interestOptions.ts'; import { travelWord } from '../../../src/lib/profile/travelWords.ts';

// ── Option lists — copied verbatim from the legacy monolith ─────────────────

const TRAVEL_PACE_OPTIONS: { key: string; label: string }[] = [
  { key: 'slow', label: tr('profile.slowRelaxed') },
  { key: 'balanced', label: tr('profile.balanced') },
  { key: 'packed', label: tr('profile.actionPacked') },
];

const BUDGET_STYLE_OPTIONS: { key: string; label: string }[] = [
  { key: 'budget', label: tr('profile.budget') },
  { key: 'mid-range', label: tr('profile.midRange') },
  { key: 'luxury', label: tr('profile.luxury') },
  { key: 'flexible', label: tr('profile.flexible') },
];

const COMFORT_LEVEL_OPTIONS: { key: string; label: string }[] = [
  { key: 'chill', label: tr('profile.chill') },
  { key: 'social', label: tr('profile.social') },
  { key: 'adventurous', label: tr('profile.adventurous') },
  { key: 'anything_goes', label: tr('profile.anythingGoes') },
];

const PLANNING_STYLE_OPTIONS: { key: string; label: string }[] = [
  { key: 'planner', label: tr('profile.planner') },
  { key: 'flexible', label: tr('profile.flexible') },
  { key: 'spontaneous', label: tr('profile.spontaneous') },
];

const LOOKING_FOR_OPTIONS = [
  'friends', 'activities', 'nightlife', 'food', 'culture',
  'sightseeing', 'hidden_gems', 'local_help',
];

const LOOKING_FOR_LABELS: Record<string, string> = {
  friends: tr('common.friends'),
  activities: tr('profile.activities'),
  nightlife: tr('profile.nightlife'),
  food: tr('profile.foodDrink'),
  culture: tr('profile.culture'),
  sightseeing: tr('profile.sightseeing'),
  hidden_gems: tr('profile.hiddenGems'),
  local_help: tr('profile.localHelp'),
};

const TRAVEL_GROUP_OPTIONS: { key: string; label: string }[] = [
  { key: 'solo', label: tr('profile.solo') },
  { key: 'couple', label: tr('profile.couple') },
  { key: 'small_group', label: tr('profile.smallGroup') },
  { key: 'big_group', label: tr('profile.bigGroup') },
  { key: 'open_to_any', label: tr('profile.openToAny') },
];

// Availability tags — from PassportSettingsSheet (availabilityTags field).
const AVAILABILITY_OPTIONS = [
  { key: 'Morning', label: tr('profile.morning') },
  { key: 'Afternoon', label: tr('profile.afternoon') },
  { key: 'Evening', label: tr('profile.evening') },
  { key: 'Late night', label: tr('profile.lateNight') },
];

// AI Trip Preferences — copied verbatim from app/settings/index.tsx.
const INTERESTS_OPTIONS = ['beach', 'food', 'nightlife', 'adventure', 'culture', 'wellness', 'photography', 'shopping', 'luxury', 'backpacking'];
const FOOD_OPTIONS = ['street food', 'seafood', 'vegetarian', 'vegan', 'local cuisine', 'fine dining', 'coffee'];
const NIGHTLIFE_OPTIONS = ['bars', 'clubs', 'live music', 'rooftop', 'night markets'];
const AI_PACE_OPTIONS: Array<{ value: 'relaxed' | 'balanced' | 'packed'; label: string }> = [
  { value: 'relaxed', label: tr('profile.relaxed') },
  { value: 'balanced', label: tr('profile.balanced') },
  { value: 'packed', label: tr('profile.packed') },
];
const AI_GROUP_OPTIONS: Array<{ value: 'solo' | 'small' | 'group' | 'mixed'; label: string }> = [
  { value: 'solo', label: tr('profile.solo') },
  { value: 'small', label: tr('profile.smallGroup24') },
  { value: 'group', label: tr('profile.largeGroup5') },
  { value: 'mixed', label: tr('profile.mixedFlexible') },
];
const TIME_OPTIONS = ['morning', 'afternoon', 'evening', 'late_night'];
const TIME_LABELS: Record<string, string> = { morning: tr('profile.morning'), afternoon: tr('profile.afternoon'), evening: tr('profile.evening'), late_night: tr('profile.lateNight') };

// ── Profile (updateMyProfile) form ──────────────────────────────────────────

interface ProfileForm {
  travelPace: string | null;
  budgetStyle: string | null;
  comfortLevel: string | null;
  planningStyle: string | null;
  lookingFor: string[];
  openToMeet: boolean;
  travelGroupStyle: string[];
  availabilityTags: string[];
}

// ── AI preferences (patchPreferences) form ──────────────────────────────────

interface AIForm {
  pace: 'relaxed' | 'balanced' | 'packed';
  groupStyle: 'solo' | 'small' | 'group' | 'mixed';
  interests: string[];
  foodPreferences: string[];
  nightlifePreferences: string[];
  preferredActivityTimes: string[];
}

export default function TravelProfileScreen() {
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<ProfileForm | null>(null);
  const [originalForm, setOriginalForm] = useState<ProfileForm | null>(null);
  const [ai, setAi] = useState<AIForm | null>(null);
  const [originalAi, setOriginalAi] = useState<AIForm | null>(null);

  const [saveState, setSaveState] = useState<SaveState>('idle');
  const savedThenBack = useSavedThenBack(setSaveState);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([getMyProfile(), fetchPreferences()]).then(([pRes, prefRes]) => {
      if (!alive) return;
      // Both or nothing. Defaults in place of preferences that could not be read
      // looked like the person's own, and the next save would have replaced theirs.
      if (!pRes.ok || !pRes.data || !prefRes.ok) { setLoading(false); return; }
      const p = pRes.data as OwnProfile;
      const initial: ProfileForm = {
        travelPace: p.travelPace ?? null,
        budgetStyle: p.budgetStyle ?? null,
        comfortLevel: p.comfortLevel ?? null,
        planningStyle: p.planningStyle ?? null,
        lookingFor: p.lookingFor ?? [],
        openToMeet: p.openToMeet ?? false,
        travelGroupStyle: p.travelGroupStyle ?? [],
        availabilityTags: p.availabilityTags ?? [],
      };
      setForm(initial);
      setOriginalForm(initial);
      // AI prefs load — mirrors settings/index loadPrefs()
      const e = prefRes.data?.explicit ?? null;
      const initialAi: AIForm = {
        pace: e?.pace ?? 'balanced',
        groupStyle: e?.groupStyle ?? 'mixed',
        interests: e?.interests ?? [],
        foodPreferences: e?.foodPreferences ?? [],
        nightlifePreferences: e?.nightlifePreferences ?? [],
        preferredActivityTimes: e?.preferredActivityTimes ?? [],
      };
      setAi(initialAi);
      setOriginalAi(initialAi);
      setLoading(false);
    }).catch(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [attempt]);

  const profileDirty = !!form && !!originalForm && (
    form.travelPace !== originalForm.travelPace ||
    form.budgetStyle !== originalForm.budgetStyle ||
    form.comfortLevel !== originalForm.comfortLevel ||
    form.planningStyle !== originalForm.planningStyle ||
    form.lookingFor.join(',') !== originalForm.lookingFor.join(',') ||
    form.openToMeet !== originalForm.openToMeet ||
    form.travelGroupStyle.join(',') !== originalForm.travelGroupStyle.join(',') ||
    form.availabilityTags.join(',') !== originalForm.availabilityTags.join(',')
  );

  const aiDirty = !!ai && !!originalAi && (
    ai.pace !== originalAi.pace ||
    ai.groupStyle !== originalAi.groupStyle ||
    ai.interests.join(',') !== originalAi.interests.join(',') ||
    ai.foodPreferences.join(',') !== originalAi.foodPreferences.join(',') ||
    ai.nightlifePreferences.join(',') !== originalAi.nightlifePreferences.join(',') ||
    ai.preferredActivityTimes.join(',') !== originalAi.preferredActivityTimes.join(',')
  );

  const dirty = profileDirty || aiDirty;
  useUnsavedGuard(dirty);

  const toggleMulti = (key: keyof ProfileForm) => (v: string) => {
    setForm((f) => {
      if (!f) return f;
      const arr = f[key] as string[];
      const next = arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];
      return { ...f, [key]: next };
    });
  };

  const toggleSingle = (key: keyof ProfileForm) => (v: string) => {
    setForm((f) => (f ? { ...f, [key]: f[key] === v ? null : v } : f));
  };

  const toggleAiMulti = (key: keyof AIForm) => (v: string) => {
    setAi((a) => {
      if (!a) return a;
      const arr = a[key] as string[];
      const next = arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];
      return { ...a, [key]: next };
    });
  };

  const handleSave = useCallback(async () => {
    if (!form || !ai) return;
    setSaveState('saving');
    setSaveError(null);

    try {
      const tasks: Promise<{ ok: boolean; message?: string }>[] = [];

      if (profileDirty && originalForm) {
        const patch: Parameters<typeof updateMyProfile>[0] = {};
        if (form.travelPace !== originalForm.travelPace) {
          patch.travelPace = form.travelPace as 'slow' | 'balanced' | 'packed' | null;
        }
        if (form.budgetStyle !== originalForm.budgetStyle) {
          patch.budgetStyle = form.budgetStyle as 'budget' | 'mid-range' | 'luxury' | 'flexible' | null;
        }
        if (form.comfortLevel !== originalForm.comfortLevel) {
          patch.comfortLevel = form.comfortLevel ?? undefined;
        }
        if (form.planningStyle !== originalForm.planningStyle) {
          patch.planningStyle = form.planningStyle ?? undefined;
        }
        if (form.lookingFor.join(',') !== originalForm.lookingFor.join(',')) {
          patch.lookingFor = form.lookingFor;
        }
        if (form.openToMeet !== originalForm.openToMeet) {
          patch.openToMeet = form.openToMeet;
        }
        if (form.travelGroupStyle.join(',') !== originalForm.travelGroupStyle.join(',')) {
          patch.travelGroupStyle = form.travelGroupStyle;
        }
        if (form.availabilityTags.join(',') !== originalForm.availabilityTags.join(',')) {
          patch.availabilityTags = form.availabilityTags;
        }
        tasks.push(updateMyProfile(patch).then((r) => ({ ok: r.ok, message: r.message })));
      }

      if (aiDirty && originalAi) {
        const patch: Record<string, any> = {};
        if (ai.pace !== originalAi.pace) patch.pace = ai.pace;
        if (ai.groupStyle !== originalAi.groupStyle) patch.groupStyle = ai.groupStyle;
        if (ai.interests.join(',') !== originalAi.interests.join(',')) patch.interests = ai.interests;
        if (ai.foodPreferences.join(',') !== originalAi.foodPreferences.join(',')) patch.foodPreferences = ai.foodPreferences;
        if (ai.nightlifePreferences.join(',') !== originalAi.nightlifePreferences.join(',')) patch.nightlifePreferences = ai.nightlifePreferences;
        if (ai.preferredActivityTimes.join(',') !== originalAi.preferredActivityTimes.join(',')) patch.preferredActivityTimes = ai.preferredActivityTimes;
        tasks.push(patchPreferences(patch).then((r) => ({ ok: r.ok })));
      }

      const results = await Promise.all(tasks);
      const failed = results.find((r) => !r.ok);
      if (failed) {
        const outcome = resolveProfileSaveOutcome(
          { ok: false, message: failed.message },
          tr('profile.failedSaveTryAgain'),
        );
        setSaveState('error');
        setSaveError(outcome.kind === 'error' ? outcome.message : tr('profile.failedSaveTryAgain'));
        return;
      }

      setOriginalForm(form);
      setOriginalAi(ai);
      savedThenBack();
    } catch (e) {
      setSaveState('error');
      setSaveError(errorCopy(e, tr('profile.failedSaveTryAgain')));
    }
  }, [form, ai, profileDirty, aiDirty, originalForm, originalAi]);

  if (!loading && (!form || !ai)) return <SettingsLoadFailed title={tr('profile.travelProfile')} onRetry={() => setAttempt((n) => n + 1)} />;

  if (loading || !form || !ai) {
    return (
      <SettingsScreen title={tr('profile.travelProfile')}>
        <View style={styles.loading}><ActivityIndicator color={PP.ink} size="large" /></View>
      </SettingsScreen>
    );
  }

  return (
    <SettingsScreen title={tr('profile.travelProfile')} subtitle={tr('profile.paceBudgetMeetupsAi')}>
      <SettingsSection title={tr('profile.travelStyle')}>
        <View style={styles.group}>
          <FieldLabel>{tr('profile.travelPace')}</FieldLabel>
          <ChipGrid
            options={TRAVEL_PACE_OPTIONS}
            selected={form.travelPace ? [form.travelPace] : []}
            onToggle={toggleSingle('travelPace')}
          />
        </View>
        <View style={styles.group}>
          <FieldLabel>{tr('profile.budgetStyle')}</FieldLabel>
          <ChipGrid
            options={BUDGET_STYLE_OPTIONS}
            selected={form.budgetStyle ? [form.budgetStyle] : []}
            onToggle={toggleSingle('budgetStyle')}
          />
        </View>
        <View style={styles.group}>
          <FieldLabel>{tr('profile.vibeComfortLevel')}</FieldLabel>
          <ChipGrid
            options={COMFORT_LEVEL_OPTIONS}
            selected={form.comfortLevel ? [form.comfortLevel] : []}
            onToggle={toggleSingle('comfortLevel')}
          />
        </View>
        <View style={styles.group}>
          <FieldLabel>{tr('profile.planningStyle')}</FieldLabel>
          <ChipGrid
            options={PLANNING_STYLE_OPTIONS}
            selected={form.planningStyle ? [form.planningStyle] : []}
            onToggle={toggleSingle('planningStyle')}
          />
        </View>
      </SettingsSection>

      <SettingsSection title={tr('profile.meetingPeople')}>
        <View style={styles.group}>
          <FieldLabel>{tr('profile.lookingFor')}</FieldLabel>
          <ChipGrid
            options={LOOKING_FOR_OPTIONS.map((k) => ({ key: k, label: LOOKING_FOR_LABELS[k] ?? k }))}
            selected={form.lookingFor}
            onToggle={toggleMulti('lookingFor')}
          />
        </View>
        <View style={styles.group}>
          <FieldLabel>{tr('profile.iTravelAs')}</FieldLabel>
          <ChipGrid
            options={TRAVEL_GROUP_OPTIONS}
            selected={form.travelGroupStyle}
            onToggle={toggleMulti('travelGroupStyle')}
          />
        </View>
        <View style={styles.toggleWrap}>
          <ToggleRow
            title={tr('profile.openToMeet')}
            subtitle={tr('profile.showYoureOpenMeetingOtherTravelers')}
            value={form.openToMeet}
            onValueChange={(v) => setForm((f) => (f ? { ...f, openToMeet: v } : f))}
          />
        </View>
      </SettingsSection>

      <SettingsSection title={tr('profile.availability')} subtitle={tr('profile.whenYoureTypicallyFreeMeetUp')}>
        <View style={styles.group}>
          <ChipGrid
            options={AVAILABILITY_OPTIONS}
            selected={form.availabilityTags}
            onToggle={toggleMulti('availabilityTags')}
          />
        </View>
      </SettingsSection>

      <SettingsSection
        title={tr('profile.aiTripPreferences')}
        subtitle={tr('profile.portavaUsesTheseTailorTripSuggestions')}
      >
        <View style={styles.group}>
          <FieldLabel>{tr('profile.interests')}</FieldLabel>
          <ChipGrid
            options={INTERESTS_OPTIONS.map((k) => ({ key: k, label: interestText(k) }))}
            selected={ai.interests}
            onToggle={toggleAiMulti('interests')}
          />
        </View>
        <View style={styles.group}>
          <FieldLabel>{tr('profile.foodPreferences')}</FieldLabel>
          <ChipGrid
            options={FOOD_OPTIONS.map((k) => ({ key: k, label: travelWord(k) }))}
            selected={ai.foodPreferences}
            onToggle={toggleAiMulti('foodPreferences')}
          />
        </View>
        <View style={styles.group}>
          <FieldLabel>{tr('profile.nightlifePreferences')}</FieldLabel>
          <ChipGrid
            options={NIGHTLIFE_OPTIONS.map((k) => ({ key: k, label: travelWord(k) }))}
            selected={ai.nightlifePreferences}
            onToggle={toggleAiMulti('nightlifePreferences')}
          />
        </View>
        <View style={styles.group}>
          <FieldLabel>{tr('profile.travelPace2')}</FieldLabel>
          <ChipGrid
            options={AI_PACE_OPTIONS.map((o) => ({ key: o.value, label: o.label }))}
            selected={[ai.pace]}
            onToggle={(v) => setAi((a) => (a ? { ...a, pace: v as AIForm['pace'] } : a))}
          />
        </View>
        <View style={styles.group}>
          <FieldLabel>{tr('profile.whoDoTravel')}</FieldLabel>
          <ChipGrid
            options={AI_GROUP_OPTIONS.map((o) => ({ key: o.value, label: o.label }))}
            selected={[ai.groupStyle]}
            onToggle={(v) => setAi((a) => (a ? { ...a, groupStyle: v as AIForm['groupStyle'] } : a))}
          />
        </View>
        <View style={styles.group}>
          <FieldLabel>{tr('profile.preferredActivityTimes')}</FieldLabel>
          <ChipGrid
            options={TIME_OPTIONS.map((k) => ({ key: k, label: TIME_LABELS[k] }))}
            selected={ai.preferredActivityTimes}
            onToggle={toggleAiMulti('preferredActivityTimes')}
          />
        </View>
      </SettingsSection>

      <SaveBar
        state={saveState}
        onPress={handleSave}
        disabled={!dirty}
        error={saveError}
      />
    </SettingsScreen>
  );
}

const styles = StyleSheet.create({
  loading: { paddingVertical: space.xxxl, alignItems: 'center' },
  group: { padding: space.lg, gap: space.sm },
  toggleWrap: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PP.borderLight },
});
