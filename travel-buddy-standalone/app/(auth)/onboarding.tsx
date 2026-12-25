import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, ActivityIndicator, Alert, Linking, Platform } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router } from 'expo-router';
import { useSession } from '../../src/context/SessionContext.tsx';
import { Stamp, Chip } from '../../src/components/ui'; import { ltrInput } from '../../src/i18n/direction';
import type { Interest, TravelStyle } from '../../src/types/models';
import { color, space, radius, type as t, dot } from '../../src/theme/tokens';
import { getMyProfile } from '../../src/services/profile';
import { runOnboardingFinish } from '../../src/services/onboardingFinish';
import { buildOnboardingPatch } from '../../src/services/profilePatchBuilder';
import { buildOnboardingSaveAlert } from '../../src/services/profileSaveFlow';
import { getCurrentGps, reverseGeocodeToPlace } from '../../src/services/location';
import { runFillHomeFromGps } from '../../src/services/fillHomeFromGps.machine';
import { ManualCityPicker } from '../../src/components/ManualCityPicker';
import { DatePickerField } from '../../src/components/DatePickerField';
import { usePlainBottomInset } from '../../src/hooks/useBottomInset';
import { bumpSocialVersion } from '../../src/hooks/useSocialVersion'; // for "Continue anyway" path
import { useUsernameAvailability } from '../../src/hooks/useUsernameAvailability';
import { postAuthDestination } from '../../src/lib/postAuthRedirect.ts';
import {
  sanitizeUsername,
  USERNAME_MAX_LENGTH,
} from '../../src/platform/input-assistance/social/usernameValidation'; import { codeText, countryName, tr } from '../../src/i18n/index.ts';

const INTERESTS: Interest[] = ['nightlife','beach','food','luxury','backpacking','culture','adventure','shopping','photography','business','dating','wellness','events'];
const STYLES: [TravelStyle, string][] = [['solo', tr('auth.styleSolo')], ['couple', tr('auth.styleCouple')], ['group', tr('auth.styleGroup')], ['business', tr('auth.styleBusiness')]];
const TOTAL_STEPS = 5;
const DISPLAY_NAME_MAX = 30;

/** Returns age in full years from a YYYY-MM-DD string, or null if invalid. */
function computeAge(dob: string): number | null {
  if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const birth = new Date(dob + 'T00:00:00');
  if (isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const m = now.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < birth.getDate())) age--;
  return age;
}

export default function Onboarding() {
  const { userId, loading } = useSession();
  useEffect(() => {
    if (!loading && !userId) router.replace('/(auth)/sign-in');
  }, [loading, userId]);
  if (loading || !userId) {
    return <View style={styles.center}><ActivityIndicator accessibilityLabel={tr('auth.checkingSignIn')} color={color.signal} /></View>;
  }
  return <SignedInOnboarding key={userId} />;
}

function SignedInOnboarding() {
  const plainInset = usePlainBottomInset();
  const [step, setStep] = useState(0);
  const [checking, setChecking] = useState(true);

  const [displayName, setDisplayName] = useState('');
  const [handle, setHandle] = useState('');
  // A username the profile already owns — never re-checked for availability.
  const [loadedUsername, setLoadedUsername] = useState('');
  const [homeCity, setHomeCity] = useState('');
  const [homeCountry, setHomeCountry] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  // The AgeGate wraps (auth) too, so a new account has already given its date
  // of birth by the time onboarding renders. GET /me/profile answers
  // ageGateRequired === false then, and the DOB step is skipped rather than
  // asked a second time (the profile never returns the date to prefill it).
  const [dobOnFile, setDobOnFile] = useState(false);
  const [dobError, setDobError] = useState<string | null>(null);
  const [style, setStyle] = useState<TravelStyle>('solo');
  const [picked, setPicked] = useState<Interest[]>([]);
  const [saving, setSaving] = useState(false);
  const [gpsLoadingHome, setGpsLoadingHome] = useState(false);
  const [showHomePicker, setShowHomePicker] = useState(false);

  const toggle = (i: Interest) => setPicked((p) => p.includes(i) ? p.filter((x) => x !== i) : [...p, i]);

  // Same non-blocking availability + min-length validation the identity screen
  // enforces (§23) — reuses the single shared rule set so a handle accepted here
  // can no longer be rejected on the identity screen. Username is REQUIRED:
  // both the tabs layout and sign-in send a profile without one back here, so
  // an "optional" username that was left empty reopened onboarding on every
  // cold start. An already-owned handle is idle, never invalid.
  const {
    status: usernameStatus,
    message: usernameMessage,
    alternatives: usernameAlternatives,
  } = useUsernameAvailability(handle, { skipValue: loadedUsername });
  const usernameBlocking =
    handle.length === 0 ||
    usernameStatus === 'invalid' || usernameStatus === 'taken' || usernameStatus === 'checking';

  const fillHomeFromGps = useCallback(async () => {
    await runFillHomeFromGps(
      {
        getCurrentGps,
        reverseGeocodeDetailed: reverseGeocodeToPlace,
        onPermissionDenied: () => {
          Alert.alert(
            tr('auth.locationPermissionIsOff'),
            tr('auth.enableSettingsChooseCityPlaceFromSearch'),
            [
              ...(Platform.OS === 'web' ? [] : [{ text: tr('common.openSettings'), onPress: () => Linking.openSettings() }]), // a browser cannot open them
              { text: tr('auth.chooseFromList'), onPress: () => setShowHomePicker(true) },
              { text: tr('common.cancel'), style: 'cancel' },
            ],
          );
        },
        onGpsOrGeocodeFailed: () => {
          Alert.alert(
            tr('auth.couldNotDetectLocation'),
            tr('auth.gpsReverseGeocodingFailedChooseCity'),
            [
              { text: tr('auth.chooseFromList'), onPress: () => setShowHomePicker(true) },
              { text: tr('common.cancel'), style: 'cancel' },
            ],
          );
        },
      },
      {
        setHomeCity,
        setHomeCountry,
        setGpsLoading: setGpsLoadingHome,
      },
    );
  }, []);

  useEffect(() => {
    let active = true;
    getMyProfile().then((res) => {
      if (!active) return;
      if (res.ok && res.data) {
        const p = res.data;
        if (p.displayName && p.username) {
          router.replace(postAuthDestination() as any);
          return;
        }
        if (p.displayName) setDisplayName(p.displayName);
        if (p.username) { setHandle(p.username); setLoadedUsername(p.username); }
        if ((p as any).homeCity) setHomeCity((p as any).homeCity);
        if ((p as any).homeCountry) setHomeCountry((p as any).homeCountry);
        if ((p as any).travelStyle) setStyle((p as any).travelStyle as TravelStyle);
        if ((p as any).interests?.length) setPicked((p as any).interests as Interest[]);
        if ((p as any).ageGateRequired === false) setDobOnFile(true);
      }
      setChecking(false);
    }).catch(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, []);

  async function handleFinish() {
    const trimmedName = displayName.trim();
    if (trimmedName.length > DISPLAY_NAME_MAX) {
      Alert.alert(tr('auth.displayNameTooLong'), tr('auth.pleaseShortenDisplayNameCharactersFewer', { displayNameMax: DISPLAY_NAME_MAX }));
      return;
    }
    setSaving(true);
    const patch = buildOnboardingPatch({ displayName: trimmedName, handle, homeCity, homeCountry, travelStyle: style, interests: picked });
    if (dateOfBirth) (patch as any).dateOfBirth = dateOfBirth;
    await runOnboardingFinish({
      patch,
      onComplete: () => {
        setSaving(false);
        router.replace(postAuthDestination() as any);
      },
      onError: (result) => {
        setSaving(false);
        const alert = buildOnboardingSaveAlert(result);
        Alert.alert(
          alert.title,
          alert.message,
          [
            // "Continue anyway" also bumps so mounted hooks pick up @Portava.
            { text: tr('auth.continueAnyway'), onPress: () => { bumpSocialVersion(); router.replace(postAuthDestination() as any); } },
            { text: tr('common.retry'), onPress: handleFinish },
          ],
        );
      },
    });
  }

  function handleNext() {
    // Block advancing past the name/handle step while the username is missing,
    // too short, taken, or still being checked — matching the identity screen.
    if (step === 0 && usernameBlocking) return;
    if (step === 0 && dobOnFile) { setStep(2); return; }
    // Validate DOB step before advancing
    if (step === 1) {
      if (!dateOfBirth) {
        setDobError(tr('auth.pleaseEnterDateBirth'));
        return;
      }
      const age = computeAge(dateOfBirth);
      if (age === null) {
        setDobError(tr('auth.pleaseEnterValidDate'));
        return;
      }
      if (age < 18) {
        setDobError(tr('auth.youMustLeast18YearsOldUse'));
        return;
      }
      setDobError(null);
    }
    if (step < TOTAL_STEPS - 1) setStep((s) => s + 1);
    else handleFinish();
  }

  function handleBack() {
    if (step === 2 && dobOnFile) { setStep(0); return; }
    if (step > 0) setStep((s) => s - 1);
  }

  if (checking) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={color.signal} />
      </View>
    );
  }

  const nextDisabled = saving
    || (step === 0 && !displayName.trim())
    || (step === 0 && usernameBlocking)
    || (step === 1 && !dateOfBirth);
  const isLastStep = step === TOTAL_STEPS - 1;

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <View style={styles.progress}>
        {Array.from({ length: TOTAL_STEPS }).map((_, i) => (dobOnFile && i === 1 ? null : (
          <View key={i} style={[styles.dot, i === step && styles.dotActive, i < step && styles.dotDone]} />
        )))}
      </View>

      <FormScrollView
        contentContainerStyle={{ padding: space.lg, paddingTop: space.xl, gap: space.xl, paddingBottom: plainInset }}
        keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        showsVerticalScrollIndicator={false}
      >
        {step === 0 && (
          <View style={{ gap: space.xl }}>
            <View>
              <Stamp label={tr('auth.step1Of5')} tone="signal" />
              <Text style={styles.title}>{tr('auth.whatShouldWeCall')}</Text>
              <Text style={styles.sub}>{tr('auth.yourNameHandleAppearPassport')}</Text>
            </View>
            <View style={{ gap: space.md }}>
              <View>
                <View style={styles.labelRow}>
                  <Text style={styles.label}>{tr('auth.displayName')}</Text>
                  <Text style={styles.charCount}>{displayName.length}/{DISPLAY_NAME_MAX}</Text>
                </View>
                <TextInput
                  style={styles.input}
                  value={displayName}
                  onChangeText={(text) => setDisplayName(text.slice(0, DISPLAY_NAME_MAX))}
                  placeholder={tr('auth.eGDraeTorres')}
                  placeholderTextColor={color.faint}
                  autoCapitalize="words"
                  autoFocus
                  maxLength={DISPLAY_NAME_MAX}
                  returnKeyType="next"
                  testID="display-name-input"
                />
                <Text style={styles.hint}>{tr('auth.maximum30Characters')}</Text>
              </View>
              <View>
                <Text style={styles.label}>{tr('auth.username')}</Text>
                <TextInput
                  style={[styles.input, ltrInput()]}
                  value={handle}
                  onChangeText={(v) => setHandle(sanitizeUsername(v))}
                  placeholder={tr('auth.yourHandleExample')} keyboardType="ascii-capable" // what a Korean or Chinese keyboard writes is no letter of a username
                  placeholderTextColor={color.faint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  maxLength={USERNAME_MAX_LENGTH}
                  returnKeyType="done"
                  testID="onboarding-username-input"
                />
                {usernameStatus === 'checking' ? (
                  <View style={styles.usernameStatusRow}>
                    <ActivityIndicator size="small" color={color.signal} />
                    <Text style={styles.hint}>{tr('auth.checkingAvailability')}</Text>
                  </View>
                ) : usernameMessage ? (
                  <Text
                    style={[
                      styles.hint,
                      usernameStatus === 'available' ? styles.hintSuccess : styles.hintError,
                    ]}
                  >
                    {usernameMessage}
                  </Text>
                ) : usernameStatus === 'available' ? (
                  <Text style={[styles.hint, styles.hintSuccess]}>{tr('auth.usernameAvailable')}</Text>
                ) : (
                  <Text style={styles.hint}>{tr('auth.lettersNumbersOnlyCanChangedLater')}</Text>
                )}
                {usernameAlternatives.length > 0 ? (
                  <View style={styles.usernameAltRow}>
                    <Text style={styles.hint}>{tr('auth.try')}</Text>
                    {usernameAlternatives.map((alt) => (
                      <Pressable
                        key={alt}
                        onPress={() => setHandle(sanitizeUsername(alt))}
                        style={styles.usernameAltChip}
                        accessibilityRole="button"
                        accessibilityLabel={tr('auth.useTheUsername', { alt })}
                        testID={`onboarding-username-alt-${alt}`}
                      >
                        <Text style={styles.usernameAltChipText}>@{alt}</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            </View>
          </View>
        )}

        {step === 1 && (
          <View style={{ gap: space.xl }}>
            <View>
              <Stamp label={tr('auth.step2Of5')} tone="signal" />
              <Text style={styles.title}>{tr('auth.howOldAreYou')}</Text>
              <Text style={styles.sub}>{tr('auth.youMust18OlderUseApp')}</Text>
            </View>
            <View style={{ gap: space.md }}>
              <View>
                <Text style={styles.label}>{tr('auth.dateOfBirth2')}</Text>
                <DatePickerField
                  value={dateOfBirth}
                  onChange={(v) => { setDateOfBirth(v); setDobError(null); }}
                  placeholder={tr('auth.selectDateBirth')}
                />
                {dobError
                  ? <Text style={styles.dobErrorText}>{dobError}</Text>
                  : <Text style={styles.hint}>{tr('auth.yourDateBirthKeptPrivateNeverShown')}</Text>
                }
              </View>
            </View>
          </View>
        )}

        {step === 2 && (
          <View style={{ gap: space.xl }}>
            <View>
              <Stamp label={tr('auth.step3Of5')} tone="signal" />
              <Text style={styles.title}>{tr('auth.whereAreYouFrom')}</Text>
              <Text style={styles.sub}>{tr('auth.helpsUsSurfaceRelevantPlacesTravelers')}</Text>
            </View>
            <View style={{ gap: space.md }}>
              <View>
                <Text style={styles.label}>{tr('auth.homeCityOptional')}</Text>
                <Pressable
                  style={[styles.input, styles.locationDisplay]}
                  onPress={() => setShowHomePicker(true)}
                >
                  <Text style={homeCity ? styles.locationText : styles.locationPlaceholder}>
                    {homeCity || tr('auth.tapSelectUseGpsBelow')}
                  </Text>
                </Pressable>
                <View style={styles.locationActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={tr('auth.useMyCurrentLocation')}
                    accessibilityState={{ busy: Boolean(gpsLoadingHome) }}
                    style={styles.locationBtn}
                    onPress={fillHomeFromGps}
                    disabled={gpsLoadingHome}
                  >
                    {gpsLoadingHome
                      ? <ActivityIndicator size="small" color={color.signal} />
                      : <Text style={styles.locationBtnText}>{tr('auth.useMyCurrentLocation2')}</Text>
                    }
                  </Pressable>
                  <Pressable style={styles.locationBtn} onPress={() => setShowHomePicker(true)}>
                    <Text style={styles.locationBtnText}>{tr('auth.chooseFromList2')}</Text>
                  </Pressable>
                </View>
                <Text style={styles.hint}>{tr('auth.wellUseGpsDetectLocationPreciseLocation')}</Text>
              </View>
              <View>
                <Text style={styles.label}>{tr('auth.countryOptional')}</Text>
                <View style={[styles.input, styles.locationDisplay]}>
                  <Text style={homeCountry ? styles.locationText : styles.locationPlaceholder}>
                    {countryName(homeCountry) || tr('auth.autoFilledFromCitySelectionAbove')}
                  </Text>
                </View>
                <Text style={styles.hint}>{tr('auth.setAutomaticallyWhenPickHomeCity')}</Text>
              </View>
            </View>
          </View>
        )}

        {step === 3 && (
          <View style={{ gap: space.xl }}>
            <View>
              <Stamp label={tr('auth.step4Of5')} tone="signal" />
              <Text style={styles.title}>{tr('auth.howDoYouTravel')}</Text>
              <Text style={styles.sub}>{tr('auth.wellConnectCompatibleTravelers')}</Text>
            </View>
            <View style={styles.wrap}>
              {STYLES.map(([s, label]) => <Chip key={s} label={label} active={s === style} onPress={() => setStyle(s)} />)}
            </View>
          </View>
        )}

        {step === 4 && (
          <View style={{ gap: space.xl }}>
            <View>
              <Stamp label={tr('auth.step5Of5')} tone="signal" />
              <Text style={styles.title}>{tr('auth.whatAreYouInto')}</Text>
              <Text style={styles.sub}>{tr('auth.wellTuneFeedWhoMeet')}</Text>
            </View>
            <View style={styles.wrap}>
              {INTERESTS.map((i) => <Chip key={i} label={codeText(i)} active={picked.includes(i)} onPress={() => toggle(i)} />)}
            </View>
          </View>
        )}
      </FormScrollView>

      <View style={styles.navRow}>
        {step > 0 ? (
          <Pressable style={styles.backBtn} onPress={handleBack}>
            <Text style={styles.backBtnText}>{tr('common.back')}</Text>
          </Pressable>
        ) : (
          <View style={{ flex: 1 }} />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isLastStep ? tr('auth.enterPortava') : tr('common.next')}
          accessibilityState={{ busy: Boolean(saving) }}
          style={[styles.nextBtn, nextDisabled && styles.nextBtnDisabled]}
          onPress={handleNext}
          disabled={nextDisabled}
          testID="onboarding-next-btn"
        >
          {saving
            ? <ActivityIndicator color={color.onInk} />
            : <Text style={styles.nextBtnText}>{isLastStep ? tr('auth.enterPortava') : tr('auth.next')}</Text>
          }
        </Pressable>
      </View>

      <ManualCityPicker
        visible={showHomePicker}
        onClose={() => setShowHomePicker(false)}
        onSelect={(place) => {
          if (place.city) setHomeCity(place.city);
          if (place.country) setHomeCountry(place.country);
          setShowHomePicker(false);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  progress: {
    flexDirection: 'row',
    gap: 6,
    justifyContent: 'center',
    paddingTop: space.xxxl,
    paddingBottom: space.md,
  },
  dot: { width: dot.s6, height: dot.s6, borderRadius: dot.s6 / 2, backgroundColor: color.haze },
  dotActive: { backgroundColor: color.signal, width: 20 },
  dotDone: { backgroundColor: color.deep },
  title: { ...t.hero, fontSize: 32, lineHeight: 34, color: color.ink, marginTop: space.md },
  sub: { ...t.body, color: color.mute, marginTop: space.sm },
  label: { ...t.small, fontWeight: '600' as const, color: color.deep, marginBottom: 6 },
  input: {
    borderWidth: 1.5,
    borderColor: color.haze,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 11,
    ...t.body, lineHeight: undefined, minHeight: 44,
    color: color.ink,
    backgroundColor: color.paperRaised,
  },
  hint: { ...t.small, color: color.faint, marginTop: 4 },
  hintSuccess: { color: color.success },
  hintError: { color: color.signal },
  usernameStatusRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  usernameAltRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  usernameAltChip: {
    borderWidth: 1, borderColor: color.faint, borderRadius: 999,
    paddingHorizontal: 10, paddingVertical: 4,
  },
  usernameAltChipText: { fontSize: 13, fontWeight: '600' },
  dobErrorText: { ...t.small, color: color.signal, marginTop: 4 },
  labelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  charCount: { ...t.small, color: color.faint, fontWeight: '600' as const },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  navRow: {
    flexDirection: 'row',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingBottom: space.xl,
    paddingTop: space.md,
    borderTopWidth: 1,
    borderTopColor: color.haze,
    backgroundColor: color.paper,
  },
  backBtn: {
    flex: 1, paddingHorizontal: space.xs,
    paddingVertical: 14,
    borderRadius: radius.pill,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: color.haze,
  },
  backBtnText: { ...t.heading, textAlign: 'center', color: color.deep },
  locationDisplay: { justifyContent: 'center', minHeight: 44 },
  locationText: { ...t.body, color: color.ink },
  locationPlaceholder: { ...t.body, color: color.faint },
  locationActions: { flexDirection: 'row', gap: space.sm, marginTop: 6 },
  locationBtn: {
    borderWidth: 1.5, borderColor: color.haze, borderRadius: radius.pill,
    paddingHorizontal: space.md, paddingVertical: 7,
  },
  locationBtnText: { ...t.small, color: color.deep, fontWeight: '600' },
  nextBtn: {
    flex: 2,
    backgroundColor: color.signal,
    paddingVertical: 14,
    borderRadius: radius.pill,
    alignItems: 'center',
  },
  nextBtnDisabled: { opacity: 0.5 },
  nextBtnText: { ...t.heading, color: color.onInk },
});
