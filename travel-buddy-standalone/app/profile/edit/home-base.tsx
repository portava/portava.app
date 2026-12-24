/**
 * Home Base — view and edit homeCity / homeCountry / currentCity.
 * Uses the same patterns as identity.tsx (GPS fill, ManualCityPicker, save flow).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, ActivityIndicator, Pressable, Alert, Linking, Platform, StyleSheet } from 'react-native';
import { getMyProfile, updateMyProfile } from '../../../src/services/profile';
import { resolveProfileSaveOutcome } from '../../../src/services/profileSaveFlow';
import { getCurrentGps, reverseGeocodeToPlace } from '../../../src/services/location';
import { runIdentityGpsFill } from '../../../src/services/identityGpsFill';
import { ManualCityPicker } from '../../../src/components/ManualCityPicker';
import type { OwnProfile } from '../../../src/types/models';
import { PP } from '../../../src/theme/passportTokens';
import { space } from '../../../src/theme/tokens';
import {
  SettingsScreen, SettingsSection, SaveBar, useUnsavedGuard, useSavedThenBack,
  FieldLabel, FieldHint, TextField, type SaveState,
} from '../../../src/components/settings/SettingsUI';
import { SettingsLoadFailed } from '../../../src/components/settings/SettingsLoadFailed'; import { countryName, tr } from '../../../src/i18n/index.ts';

interface FormState {
  homeCity: string;
  homeCountry: string;
  currentCity: string;
}

export default function HomeBaseScreen() {
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<FormState>({ homeCity: '', homeCountry: '', currentCity: '' });
  const [originalForm, setOriginalForm] = useState<FormState | null>(null);
  const [attempt, setAttempt] = useState(0);

  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveLockRef = useRef(false);
  const savedThenBack = useSavedThenBack(setSaveState);

  const [showHomePicker, setShowHomePicker] = useState(false);
  const [showCurrentPicker, setShowCurrentPicker] = useState(false);
  const [gpsLoadingHome, setGpsLoadingHome] = useState(false);
  const [gpsLoadingCurrent, setGpsLoadingCurrent] = useState(false);

  const isDirty = originalForm !== null && (
    form.homeCity !== originalForm.homeCity ||
    form.homeCountry !== originalForm.homeCountry ||
    form.currentCity !== originalForm.currentCity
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
          homeCity: p.homeCity ?? '',
          homeCountry: p.homeCountry ?? '',
          currentCity: p.currentCity ?? '',
        };
        setForm(initial);
        setOriginalForm(initial);
      }
      setLoading(false);
    }).catch(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [attempt]);

  const fillHomeFromGps = useCallback(async () => {
    await runIdentityGpsFill({
      getCurrentGps,
      reverseGeocode: reverseGeocodeToPlace,
      onPermissionDenied: () =>
        Alert.alert(
          tr('profile.locationPermissionIsOff'),
          tr('profile.enableSettingsChooseCityFromList'),
          [
            ...(Platform.OS === 'web' ? [] : [{ text: tr('common.openSettings'), onPress: () => Linking.openSettings() }]), // a browser cannot open them
            { text: tr('profile.chooseFromList'), onPress: () => setShowHomePicker(true) },
            { text: tr('common.cancel'), style: 'cancel' },
          ],
        ),
      onGpsOrGeocodeFailed: () =>
        Alert.alert(
          tr('profile.couldNotDetectLocation'),
          tr('profile.thereProblemGettingLocationCanChoose'),
          [
            { text: tr('profile.chooseFromList'), onPress: () => setShowHomePicker(true) },
            { text: tr('common.cancel'), style: 'cancel' },
          ],
        ),
      onSuccess: (city, country) =>
        setForm((f) => ({
          ...f,
          homeCity: city ?? f.homeCity,
          homeCountry: country ?? f.homeCountry,
        })),
      setLoading: setGpsLoadingHome,
    });
  }, []);

  const fillCurrentFromGps = useCallback(async () => {
    await runIdentityGpsFill({
      getCurrentGps,
      reverseGeocode: reverseGeocodeToPlace,
      onPermissionDenied: () =>
        Alert.alert(
          tr('profile.locationPermissionIsOff'),
          tr('profile.enableSettingsChooseCityFromList'),
          [
            ...(Platform.OS === 'web' ? [] : [{ text: tr('common.openSettings'), onPress: () => Linking.openSettings() }]), // a browser cannot open them
            { text: tr('profile.chooseFromList'), onPress: () => setShowCurrentPicker(true) },
            { text: tr('common.cancel'), style: 'cancel' },
          ],
        ),
      onGpsOrGeocodeFailed: () =>
        Alert.alert(
          tr('profile.couldNotDetectLocation'),
          tr('profile.thereProblemGettingLocationCanChoose'),
          [
            { text: tr('profile.chooseFromList'), onPress: () => setShowCurrentPicker(true) },
            { text: tr('common.cancel'), style: 'cancel' },
          ],
        ),
      onSuccess: (city, _country) =>
        setForm((f) => ({
          ...f,
          currentCity: city ?? f.currentCity,
        })),
      setLoading: setGpsLoadingCurrent,
    });
  }, []);

  const handleSave = async () => {
    if (saveLockRef.current || !isDirty) return;
    saveLockRef.current = true;
    setSaveState('saving');
    setSaveError(null);
    try {
      const patch: Parameters<typeof updateMyProfile>[0] = {};
      if (form.homeCity !== (originalForm?.homeCity ?? '')) {
        patch.homeCity = form.homeCity.trim() || undefined;
      }
      if (form.homeCountry !== (originalForm?.homeCountry ?? '')) {
        patch.homeCountry = form.homeCountry.trim() || undefined;
      }
      if (form.currentCity !== (originalForm?.currentCity ?? '')) {
        patch.currentCity = form.currentCity.trim() || undefined;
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
      <SettingsScreen title={tr('profile.homeBase')}>
        <View style={st.loadingWrap}>
          <ActivityIndicator color={PP.ink} size="large" />
        </View>
      </SettingsScreen>
    );
  }

  if (!originalForm) return <SettingsLoadFailed title={tr('profile.homeBase')} onRetry={() => setAttempt((n) => n + 1)} />;

  return (
    <SettingsScreen title={tr('profile.homeBase')}>
      <SettingsSection title={tr('profile.location')} subtitle={tr('profile.whereYoureFromWhereNow')}>
        <View style={st.field}>
          <FieldLabel>{tr('profile.homeCity')}</FieldLabel>
          <Pressable style={st.locationDisplay} onPress={() => setShowHomePicker(true)}>
            <Text style={form.homeCity ? st.locationText : st.locationPlaceholder}>
              {form.homeCity || tr('profile.tapSelectUseGpsBelow')}
            </Text>
          </Pressable>
          <View style={st.locationActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr('profile.useMyCurrentLocation')}
              accessibilityState={{ busy: Boolean(gpsLoadingHome) }}
              style={st.locationBtn} onPress={fillHomeFromGps} disabled={gpsLoadingHome}>
              {gpsLoadingHome
                ? <ActivityIndicator size="small" color={PP.ink} />
                : <Text style={st.locationBtnText}>{tr('profile.useMyCurrentLocation2')}</Text>}
            </Pressable>
            <Pressable style={st.locationBtn} onPress={() => setShowHomePicker(true)}>
              <Text style={st.locationBtnText}>{tr('profile.chooseFromList2')}</Text>
            </Pressable>
          </View>
          <FieldHint>{tr('profile.shownPublicPassportHome')}</FieldHint>
        </View>

        <View style={st.field}>
          <FieldLabel>{tr('profile.homeCountry')}</FieldLabel>
          <View style={st.locationDisplay}>
            <Text style={form.homeCountry ? st.locationText : st.locationPlaceholder}>
              {form.homeCountry ? countryName(form.homeCountry) : tr('profile.autoFilledFromCitySelectionAbove')}
            </Text>
          </View>
          <FieldHint>{tr('profile.setAutomaticallyWhenPickHomeCity')}</FieldHint>
        </View>

        <View style={st.field}>
          <FieldLabel>{tr('profile.currentCity')}</FieldLabel>
          <TextField
            value={form.currentCity}
            onChangeText={(text) => setForm((f) => ({ ...f, currentCity: text }))}
            placeholder={tr('profile.whereRightNow')}
            maxLength={100}
            autoCapitalize="words"
            returnKeyType="done"
          />
          <View style={st.locationActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr('profile.useMyCurrentLocation')}
              accessibilityState={{ busy: Boolean(gpsLoadingCurrent) }}
              style={st.locationBtn} onPress={fillCurrentFromGps} disabled={gpsLoadingCurrent}>
              {gpsLoadingCurrent
                ? <ActivityIndicator size="small" color={PP.ink} />
                : <Text style={st.locationBtnText}>{tr('profile.useMyCurrentLocation2')}</Text>}
            </Pressable>
            <Pressable style={st.locationBtn} onPress={() => setShowCurrentPicker(true)}>
              <Text style={st.locationBtnText}>{tr('profile.chooseFromList2')}</Text>
            </Pressable>
          </View>
          <FieldHint>{tr('profile.shownProfileWhenEnabledPrivacySettings')}</FieldHint>
        </View>
      </SettingsSection>

      <SaveBar state={saveState} onPress={handleSave} disabled={!isDirty} error={saveError} />

      <ManualCityPicker
        visible={showHomePicker}
        onClose={() => setShowHomePicker(false)}
        onSelect={(place) => {
          setForm((f) => ({
            ...f,
            homeCity: place.city ?? place.name,
            homeCountry: place.country ?? f.homeCountry,
          }));
          setShowHomePicker(false);
        }}
      />
      <ManualCityPicker
        visible={showCurrentPicker}
        onClose={() => setShowCurrentPicker(false)}
        onSelect={(place) => {
          setForm((f) => ({ ...f, currentCity: place.city ?? place.name }));
          setShowCurrentPicker(false);
        }}
      />
    </SettingsScreen>
  );
}

const st = StyleSheet.create({
  loadingWrap: { paddingVertical: space.xxxl, alignItems: 'center' },
  field: { padding: space.md, gap: space.xs },
  locationDisplay: {
    backgroundColor: '#FFFDF7',
    borderWidth: 1, borderColor: PP.border, borderRadius: 8,
    paddingHorizontal: space.md, paddingVertical: space.md, minHeight: 44, justifyContent: 'center',
  },
  locationText: { fontSize: 15, color: PP.ink },
  locationPlaceholder: { fontSize: 15, color: PP.inkMuted + '99' },
  locationActions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xs },
  locationBtn: {
    paddingHorizontal: space.md, paddingVertical: 8, borderRadius: 999,
    borderWidth: 1, borderColor: PP.border, backgroundColor: '#FFFDF7', minHeight: 36, justifyContent: 'center',
  },
  locationBtnText: { fontSize: 13, color: PP.ink, fontWeight: '600' },
});
