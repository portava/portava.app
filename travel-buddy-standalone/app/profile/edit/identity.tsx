/**
 * Identity — Display name, username, bio, date of birth, home/current location,
 * spoken languages. Logic copied verbatim from the legacy edit-profile monolith:
 * username sanitization + debounced checkUsername, diff-against-original patch,
 * GPS + ManualCityPicker location flows, DOB validation, and the save-error
 * errorKind mapping (rate_limited → cooldown, conflict/invalid_payload+username
 * → taken, DOB errors → inline dobError).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, ActivityIndicator, Pressable, Alert, Linking, Platform, StyleSheet } from 'react-native';
import { Check, X } from 'lucide-react-native';
import {
  getMyProfile, updateMyProfile, checkUsername,
} from '../../../src/services/profile'; import { ltrBox, ltrInput } from '../../../src/i18n/direction';
import { classifyIdentitySaveFailure } from '../../../src/services/profileSaveFlow';
import { getCurrentGps, reverseGeocodeToPlace } from '../../../src/services/location';
import { runIdentityGpsFill } from '../../../src/services/identityGpsFill';
import { ManualCityPicker } from '../../../src/components/ManualCityPicker';
import { DatePickerField } from '../../../src/components/DatePickerField';
import type { OwnProfile } from '../../../src/types/models';
import { markProfileStale } from '../../../src/hooks/usePassport';
import { PP } from '../../../src/theme/passportTokens';
import { space } from '../../../src/theme/tokens';
import {
  sanitizeUsername,
  usernameSyntaxError,
  interpretAvailability,
  USERNAME_MAX_LENGTH,
} from '../../../src/platform/input-assistance/social/usernameValidation';
import {
  SettingsScreen, SettingsSection, SaveButton, useUnsavedGuard, useSavedThenBack,
  FieldLabel, FieldHint, TextField, ChipGrid, type SaveState,
} from '../../../src/components/settings/SettingsUI';
import { SettingsLoadFailed } from '../../../src/components/settings/SettingsLoadFailed'; import { isRTL, codeText, countryName, tr } from '../../../src/i18n/index.ts';

const BIO_MAX = 300;

const SPOKEN_LANGUAGE_OPTIONS = [
  'English', 'Spanish', 'French', 'German', 'Portuguese', 'Italian', // i18n-ignore: stored names, shown through codeText()
  'Dutch', 'Swedish', 'Polish', 'Russian', 'Turkish', 'Arabic', // i18n-ignore: stored
  'Hindi', 'Japanese', 'Korean', 'Mandarin', 'Thai', 'Vietnamese', // i18n-ignore: stored
  'Indonesian', 'Filipino', // i18n-ignore: stored
];

const SPOKEN_LANGUAGE_CHIP_OPTIONS = SPOKEN_LANGUAGE_OPTIONS.map((l) => ({ key: l, label: codeText(l) }));

type UsernameStatus = 'idle' | 'checking' | 'available' | 'taken' | 'invalid' | 'cooldown';

interface FormState {
  displayName: string;
  username: string;
  bio: string;
  dateOfBirth: string | null;
  homeCity: string;
  homeCountry: string;
  currentCity: string;
  spokenLanguages: string[];
}

export default function IdentityScreen() {
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<OwnProfile | null>(null);

  const [form, setForm] = useState<FormState>({
    displayName: '',
    username: '',
    bio: '',
    dateOfBirth: null,
    homeCity: '',
    homeCountry: '',
    currentCity: '',
    spokenLanguages: [],
  });
  const [originalForm, setOriginalForm] = useState<FormState | null>(null);
  const [attempt, setAttempt] = useState(0);

  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dobError, setDobError] = useState<string | null>(null);

  const [showHomePicker, setShowHomePicker] = useState(false);
  const [showCurrentPicker, setShowCurrentPicker] = useState(false);
  const [gpsLoadingHome, setGpsLoadingHome] = useState(false);
  const [gpsLoadingCurrent, setGpsLoadingCurrent] = useState(false);

  const [usernameStatus, setUsernameStatus] = useState<UsernameStatus>('idle');
  const [usernameMessage, setUsernameMessage] = useState<string | null>(null);
  // §23: free handles offered when the typed one is not available.
  const [usernameAlternatives, setUsernameAlternatives] = useState<string[]>([]);
  const usernameTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveLockRef = useRef(false);
  const savedThenBack = useSavedThenBack(setSaveState);

  const isDirty = originalForm !== null && (
    form.displayName !== originalForm.displayName ||
    form.username !== originalForm.username ||
    form.bio !== originalForm.bio ||
    form.dateOfBirth !== originalForm.dateOfBirth ||
    form.homeCity !== originalForm.homeCity ||
    form.homeCountry !== originalForm.homeCountry ||
    form.currentCity !== originalForm.currentCity ||
    form.spokenLanguages.join(',') !== originalForm.spokenLanguages.join(',')
  );

  useUnsavedGuard(isDirty);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    getMyProfile().then((res) => {
      if (!alive) return;
      if (res.ok && res.data) {
        const p = res.data;
        setProfile(p);
        const initial: FormState = {
          displayName: p.displayName ?? p.name ?? '',
          username: p.username ?? '',
          bio: p.bio ?? '',
          dateOfBirth: p.dateOfBirth ?? null,
          homeCity: p.homeCity ?? '',
          homeCountry: p.homeCountry ?? '',
          currentCity: p.currentCity ?? '',
          spokenLanguages: p.spokenLanguages ?? [],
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

  const handleUsernameChange = useCallback((text: string) => {
    // Shared canonical rules (§23) — the SAME sanitize + min-length +
    // availability interpretation the onboarding username field now reuses, so
    // the two entry points can never diverge.
    const cleaned = sanitizeUsername(text);
    setForm((f) => ({ ...f, username: cleaned }));
    setUsernameStatus('idle');
    setUsernameMessage(null);
    setUsernameAlternatives([]);

    if (usernameTimer.current) clearTimeout(usernameTimer.current);
    if (!cleaned || cleaned === (profile?.username ?? '')) return;

    const syntaxError = usernameSyntaxError(cleaned);
    if (syntaxError) {
      setUsernameStatus('invalid');
      setUsernameMessage(syntaxError);
      return;
    }

    setUsernameStatus('checking');
    usernameTimer.current = setTimeout(async () => {
      const res = await checkUsername(cleaned);
      const interpreted = interpretAvailability(res);
      setUsernameStatus(interpreted.status);
      setUsernameMessage(interpreted.message);
      // §23's second half: the field says what is wrong AND where to go next.
      setUsernameAlternatives(interpreted.alternatives);
    }, 500);
  }, [profile?.username]);

  const fillHomeFromGps = useCallback(async () => {
    await runIdentityGpsFill({
      getCurrentGps,
      reverseGeocode: reverseGeocodeToPlace,
      onPermissionDenied: () =>
        Alert.alert(
          tr('profile.locationPermissionIsOff'),
          tr('profile.enableSettingsChooseCityPlaceFromSearch'),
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
          tr('profile.enableSettingsChooseCityPlaceFromSearch'),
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

  const canSave = usernameStatus !== 'taken' && usernameStatus !== 'invalid'
    && usernameStatus !== 'checking' && usernameStatus !== 'cooldown';

  const handleSave = useCallback(async () => {
    if (!canSave || saveLockRef.current) return;
    saveLockRef.current = true;
    setSaveState('saving');
    setSaveError(null);
    setDobError(null);
    try {
      const patch: Parameters<typeof updateMyProfile>[0] = {};

      if (form.displayName !== (originalForm?.displayName ?? '')) {
        patch.displayName = form.displayName.trim();
      }
      if (form.username !== (originalForm?.username ?? '') && form.username) {
        patch.username = form.username;
      }
      if (form.bio !== (originalForm?.bio ?? '')) {
        patch.bio = form.bio;
      }
      if (form.homeCity !== (originalForm?.homeCity ?? '')) {
        patch.homeCity = form.homeCity.trim() || undefined;
      }
      if (form.homeCountry !== (originalForm?.homeCountry ?? '')) {
        patch.homeCountry = form.homeCountry.trim() || undefined;
      }
      if (form.currentCity !== (originalForm?.currentCity ?? '')) {
        patch.currentCity = form.currentCity.trim() || undefined;
      }
      if (form.spokenLanguages.join(',') !== (originalForm?.spokenLanguages ?? []).join(',')) {
        patch.spokenLanguages = form.spokenLanguages;
      }

      if (form.dateOfBirth !== (originalForm?.dateOfBirth ?? null)) {
        const dob = form.dateOfBirth;
        if (dob !== null) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
            setSaveError(tr('profile.dateBirthMustYyyyMmDdFormat'));
            setSaveState('error');
            saveLockRef.current = false;
            return;
          }
          const d = new Date(dob);
          if (isNaN(d.getTime()) || d >= new Date()) {
            setSaveError(tr('profile.dateBirthMustValidPastDate'));
            setSaveState('error');
            saveLockRef.current = false;
            return;
          }
        }
        patch.dateOfBirth = dob;
      }

      if (Object.keys(patch).length === 0) {
        setSaveState('idle');
        saveLockRef.current = false;
        return;
      }

      const res = await updateMyProfile(patch);
      if (!res.ok) {
        const failure = classifyIdentitySaveFailure(res);
        if (failure.field === 'username') {
          setUsernameStatus(failure.status);
          setUsernameMessage(failure.message);
        } else if (failure.field === 'dob') {
          setDobError(failure.message);
        } else {
          setSaveError(failure.message);
        }
        setSaveState('error');
        saveLockRef.current = false;
        return;
      }

      setProfile(res.data);
      setOriginalForm(form);
      // QA round 2, bug 8: setProfile above is this screen's OWN useState — it
      // does not touch usePassport(). Tell the passport screen to bypass its
      // 5-minute focus TTL so the header shows the bio we just saved.
      markProfileStale();
      savedThenBack();
    } finally {
      saveLockRef.current = false;
    }
  }, [form, originalForm, canSave]);

  if (loading) {
    return (
      <SettingsScreen title={tr('profile.identity')}>
        <View style={st.loadingWrap}>
          <ActivityIndicator color={PP.ink} size="large" />
        </View>
      </SettingsScreen>
    );
  }

  if (!originalForm) return <SettingsLoadFailed title={tr('profile.identity')} onRetry={() => setAttempt((n) => n + 1)} />;

  return (
    <SettingsScreen
      title={tr('profile.identity')}
      right={<SaveButton state={saveState} onPress={handleSave} disabled={!canSave || !isDirty} />}
    >
      {saveError ? <FieldHint tone="error">{saveError}</FieldHint> : null}

      <SettingsSection title={tr('profile.basics')}>
        <View style={st.field}>
          <FieldLabel right={<Text style={st.charCount}>{form.displayName.length}/30</Text>}>{tr('profile.displayName')}</FieldLabel>
          <TextField
            value={form.displayName}
            onChangeText={(text) => setForm((f) => ({ ...f, displayName: text.slice(0, 30) }))}
            placeholder={tr('profile.yourName')}
            maxLength={30}
            autoCapitalize="words"
            returnKeyType="next"
          />
          <FieldHint>{tr('profile.maximum30Characters')}</FieldHint>
        </View>

        <View style={st.field}>
          <FieldLabel>{tr('profile.username')}</FieldLabel>
          <View style={[st.usernameRow, ltrBox()]}>
            <Text style={st.atSign}>@</Text>
            <TextField
              style={[st.usernameInput, ltrInput(), isRTL() && { textAlign: 'left' }]} // next to its @
              value={form.username}
              onChangeText={handleUsernameChange}
              placeholder={tr('profile.username2')} keyboardType="ascii-capable" // as in app/(auth)/onboarding.tsx
              maxLength={USERNAME_MAX_LENGTH}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="next"
            />
            {usernameStatus === 'checking' && <ActivityIndicator size="small" color={PP.inkMuted} />}
            {usernameStatus === 'available' && <Check size={16} color="#2E7D5B" />}
            {(usernameStatus === 'taken' || usernameStatus === 'invalid' || usernameStatus === 'cooldown') && (
              <X size={16} color={PP.seal} />
            )}
          </View>
          {usernameMessage ? (
            <FieldHint tone={usernameStatus === 'available' ? 'success' : 'error'}>{usernameMessage}</FieldHint>
          ) : null}
          {usernameAlternatives.length > 0 ? (
            <View style={st.usernameAltRow} accessibilityRole="list">
              <Text style={st.usernameAltLead}>{tr('profile.try')}</Text>
              {usernameAlternatives.map((alt) => (
                <Pressable
                  key={alt}
                  onPress={() => handleUsernameChange(alt)}
                  style={st.usernameAltChip}
                  accessibilityRole="button"
                  accessibilityLabel={tr('profile.useTheUsername', { alt })}
                >
                  <Text style={st.usernameAltChipText}>@{alt}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <FieldHint>{tr('profile.n324CharsLettersNumbersUnderscoresPeriods')}</FieldHint>
        </View>

        <View style={st.field}>
          <FieldLabel right={<Text style={st.charCount}>{form.bio.length}/{BIO_MAX}</Text>}>{tr('profile.bio')}</FieldLabel>
          <TextField
            style={st.bioInput}
            value={form.bio}
            onChangeText={(text) => setForm((f) => ({ ...f, bio: text.slice(0, BIO_MAX) }))}
            placeholder={tr('profile.tellTravelersAboutYourself')}
            multiline
            numberOfLines={4}
            textAlignVertical="top"
            maxLength={BIO_MAX}
          />
        </View>

        <View style={st.field}>
          <FieldLabel>{tr('profile.dateOfBirth')}</FieldLabel>
          <DatePickerField
            value={form.dateOfBirth ?? ''}
            onChange={(dateStr) => {
              setDobError(null);
              setForm((f) => ({ ...f, dateOfBirth: dateStr || null }));
            }}
            placeholder={tr('profile.selectDateBirth')}
          />
          {dobError ? <FieldHint tone="error">{dobError}</FieldHint> : null}
          <FieldHint>{tr('profile.usedEnforceAgeLimitsMeetupsCirclesNot')}</FieldHint>
        </View>
      </SettingsSection>

      <SettingsSection title={tr('profile.location')}>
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
          <FieldHint>{tr('profile.yourPreciseLocationNeverShownPublicly')}</FieldHint>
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
            returnKeyType="next"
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

      <SettingsSection title={tr('profile.languages')} subtitle={tr('profile.languagesISpeak')}>
        <View style={st.field}>
          <ChipGrid
            options={SPOKEN_LANGUAGE_CHIP_OPTIONS}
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

      <ManualCityPicker
        visible={showHomePicker}
        onClose={() => setShowHomePicker(false)}
        onSelect={(place) => {
          setForm((f) => ({ ...f, homeCity: place.city ?? place.name, homeCountry: place.country ?? f.homeCountry }));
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
  charCount: { fontSize: 11, color: PP.inkMuted, fontWeight: '600' },
  usernameRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.xs,
  },
  atSign: { fontSize: 16, color: PP.inkMuted, fontWeight: '600' },
  usernameAltRow: {
    flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.xs,
  },
  usernameAltLead: { fontSize: 12, color: PP.inkMuted, fontWeight: '600' },
  usernameAltChip: {
    borderWidth: 1, borderColor: PP.border, borderRadius: 999,
    paddingHorizontal: space.sm, paddingVertical: 4, backgroundColor: '#FFFDF7',
  },
  usernameAltChipText: { fontSize: 13, color: PP.ink, fontWeight: '600' },
  usernameInput: { flex: 1, minWidth: 0 },
  bioInput: { minHeight: 96, paddingTop: space.md },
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
