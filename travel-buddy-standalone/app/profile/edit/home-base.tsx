/**
 * Home Base — view and edit homeCity / homeCountry / currentCity.
 * Uses the same patterns as identity.tsx (GPS fill, ManualCityPicker, save flow).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, ActivityIndicator, Alert, Linking, Platform, StyleSheet } from 'react-native';
import { getMyProfile, updateMyProfile } from '../../../src/services/profile';
import { resolveProfileSaveOutcome } from '../../../src/services/profileSaveFlow';
import { getCurrentGps, reverseGeocodeToPlace } from '../../../src/services/location';
import { runIdentityGpsFill } from '../../../src/services/identityGpsFill';
import { ManualCityPicker } from '../../../src/components/ManualCityPicker';
import type { OwnProfile } from '../../../src/types/models';
import { brand } from '../../../src/theme/brand.ts';
import { space } from '../../../src/theme/tokens';
import {
  SettingsScreen, SettingsSection, SaveBar, useUnsavedGuard, useSavedThenBack,
  FieldLabel, FieldHint, TextField, type SaveState,
} from '../../../src/components/settings/SettingsUI';
import { SettingsLoadFailed } from '../../../src/components/settings/SettingsLoadFailed';
import { PlaceActions, PlaceBox } from '../../../src/components/settings/PlaceField.tsx';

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
          'Location permission is off',
          'Enable it in settings or choose a city from the list.',
          [
            ...(Platform.OS === 'web' ? [] : [{ text: 'Open Settings', onPress: () => Linking.openSettings() }]), // a browser cannot open them
            { text: 'Choose from list', onPress: () => setShowHomePicker(true) },
            { text: 'Cancel', style: 'cancel' },
          ],
        ),
      onGpsOrGeocodeFailed: () =>
        Alert.alert(
          'Could not detect your location',
          'There was a problem getting your location. You can choose a city from the list instead.',
          [
            { text: 'Choose from list', onPress: () => setShowHomePicker(true) },
            { text: 'Cancel', style: 'cancel' },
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
          'Location permission is off',
          'Enable it in settings or choose a city from the list.',
          [
            ...(Platform.OS === 'web' ? [] : [{ text: 'Open Settings', onPress: () => Linking.openSettings() }]), // a browser cannot open them
            { text: 'Choose from list', onPress: () => setShowCurrentPicker(true) },
            { text: 'Cancel', style: 'cancel' },
          ],
        ),
      onGpsOrGeocodeFailed: () =>
        Alert.alert(
          'Could not detect your location',
          'There was a problem getting your location. You can choose a city from the list instead.',
          [
            { text: 'Choose from list', onPress: () => setShowCurrentPicker(true) },
            { text: 'Cancel', style: 'cancel' },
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
      <SettingsScreen title="Home Base">
        <View style={st.loadingWrap}>
          <ActivityIndicator accessible color={brand.ink} size="large" accessibilityLabel="Loading" />
        </View>
      </SettingsScreen>
    );
  }

  if (!originalForm) return <SettingsLoadFailed title="Home Base" onRetry={() => setAttempt((n) => n + 1)} />;

  return (
    <SettingsScreen title="Home Base">
      <SettingsSection title="Location" subtitle="Where you're from and where you are now">
        <View style={st.field}>
          <FieldLabel>Home City</FieldLabel>
          <PlaceBox value={form.homeCity} placeholder="Tap to select, or use GPS below" onPress={() => setShowHomePicker(true)} />
          <PlaceActions locating={Boolean(gpsLoadingHome)} onLocate={fillHomeFromGps} onList={() => setShowHomePicker(true)} />
          <FieldHint>Shown on your public passport as your home.</FieldHint>
        </View>

        <View style={st.field}>
          <FieldLabel>Home Country</FieldLabel>
          <PlaceBox value={form.homeCountry} placeholder="Auto-filled from city selection above" />
          <FieldHint>Set automatically when you pick a home city.</FieldHint>
        </View>

        <View style={st.field}>
          <FieldLabel>Current City</FieldLabel>
          <TextField
            value={form.currentCity}
            onChangeText={(text) => setForm((f) => ({ ...f, currentCity: text }))}
            placeholder="Where are you right now?" accessibilityLabel="Current City"
            maxLength={100}
            autoCapitalize="words"
            returnKeyType="done"
          />
          <PlaceActions locating={Boolean(gpsLoadingCurrent)} onLocate={fillCurrentFromGps} onList={() => setShowCurrentPicker(true)} />
          <FieldHint>Shown on your profile when enabled in privacy settings.</FieldHint>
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
  loadingWrap: { paddingVertical: 80, alignItems: 'center' },
  field: { padding: space.lg, gap: space.sm },
});
