import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, ActivityIndicator, Alert, Linking, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, ChevronDown, LocateFixed } from 'lucide-react-native';
import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router } from 'expo-router';
import { useSession } from '../../src/context/SessionContext.tsx';
import { TiltWord } from '../../src/components/ui/TiltWord.tsx';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView.tsx';
import { brand } from '../../src/theme/brand.ts';
import type { Interest, TravelStyle } from '../../src/types/models';
import { color, space, radius, type as t } from '../../src/theme/tokens';
import { getMyProfile } from '../../src/services/profile';
import { runOnboardingFinish } from '../../src/services/onboardingFinish';
import { buildOnboardingPatch } from '../../src/services/profilePatchBuilder';
import { buildOnboardingSaveAlert } from '../../src/services/profileSaveFlow';
import { getCurrentGps, reverseGeocodeToPlace } from '../../src/services/location';
import { runFillHomeFromGps } from '../../src/services/fillHomeFromGps.machine';
import { ManualCityPicker } from '../../src/components/ManualCityPicker';
import { DatePickerField } from '../../src/components/DatePickerField';
import { bumpSocialVersion } from '../../src/hooks/useSocialVersion'; // for "Continue anyway" path
import { useUsernameAvailability } from '../../src/hooks/useUsernameAvailability';
import { postAuthDestination } from '../../src/lib/postAuthRedirect.ts';
import {
  sanitizeUsername,
  USERNAME_MAX_LENGTH,
} from '../../src/platform/input-assistance/social/usernameValidation';

const INTERESTS: Interest[] = ['nightlife','beach','food','luxury','backpacking','culture','adventure','shopping','photography','business','dating','wellness','events'];
const STYLES: TravelStyle[] = ['solo','couple','group','business'];
const questions = [
  { line: 'What should', lead: 'we call', accent: 'you?', detail: 'Your name and handle go on your Passport.' },
  { line: 'When’s your', lead: '', accent: 'birthday?', detail: 'You must be 18 or older to use Rumazi.' },
  { line: 'Where do you', lead: 'call', accent: 'home?', detail: 'Your city helps us suggest nearby places.' },
  { line: 'How do you', lead: '', accent: 'travel?', detail: 'Choose the style that fits you best.' },
  { line: 'What are', lead: 'you', accent: 'into?', detail: 'Pick as many as you like.' },
] as const;
const TOTAL_STEPS = questions.length;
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
    return <View style={styles.center}><ActivityIndicator accessible accessibilityLabel="Checking sign-in" color={brand.strong} /></View>;
  }
  return <SignedInOnboarding key={userId} />;
}

function SignedInOnboarding() {
  const insets = useSafeAreaInsets();
  const usernameField = useRef<TextInput>(null);
  const [focusedField, setFocusedField] = useState<'displayName' | 'handle' | null>(null);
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
  const [cityLookupFailed, setCityLookupFailed] = useState(false);
  const cityRequest = useRef(0);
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

  // A late GPS response must never change a manual selection, or a home
  // city the traveler has already reviewed and moved past.
  useEffect(() => () => { cityRequest.current++; }, []);
  function stopCityLookup() {
    cityRequest.current++;
    setGpsLoadingHome(false);
    setCityLookupFailed(false);
  }

  const fillHomeFromGps = useCallback(async () => {
    const request = ++cityRequest.current;
    setCityLookupFailed(false);
    let city = '', country = '', permissionDenied = false;
    await runFillHomeFromGps(
      {
        getCurrentGps,
        reverseGeocodeDetailed: reverseGeocodeToPlace,
        onPermissionDenied: () => {
          if (request !== cityRequest.current) return;
          permissionDenied = true;
          Alert.alert(
            'Location permission is off',
            'Enable it in settings or choose a city/place from search.',
            [
              ...(Platform.OS === 'web' ? [] : [{ text: 'Open Settings', onPress: () => Linking.openSettings() }]), // a browser cannot open them
              { text: 'Choose from list', onPress: () => setShowHomePicker(true) },
              { text: 'Cancel', style: 'cancel' },
            ],
          );
        },
      },
      {
        setHomeCity: value => { city = value; },
        setHomeCountry: value => { country = value; },
        setGpsLoading: loading => {
          if (request === cityRequest.current) setGpsLoadingHome(loading);
        },
      },
    );
    if (request !== cityRequest.current || permissionDenied) return;
    if (city) {
      setHomeCity(city);
      setHomeCountry(country);
    } else {
      setCityLookupFailed(true);
    }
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
      Alert.alert('Display name too long', `Please shorten your display name to ${DISPLAY_NAME_MAX} characters or fewer.`);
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
            { text: 'Continue anyway', onPress: () => { bumpSocialVersion(); router.replace(postAuthDestination() as any); } },
            { text: 'Retry', onPress: handleFinish },
          ],
        );
      },
    });
  }

  function handleNext() {
    if (step === 2) stopCityLookup();
    // Block advancing past the name/handle step while the username is missing,
    // too short, taken, or still being checked — matching the identity screen.
    if (step === 0 && usernameBlocking) return;
    if (step === 0 && dobOnFile) { setStep(2); return; }
    // Validate DOB step before advancing
    if (step === 1) {
      if (!dateOfBirth) {
        setDobError('Please enter your date of birth.');
        return;
      }
      const age = computeAge(dateOfBirth);
      if (age === null) {
        setDobError('Please enter a valid date.');
        return;
      }
      if (age < 18) {
        setDobError('You must be at least 18 years old to use this app.');
        return;
      }
      setDobError(null);
    }
    if (step < TOTAL_STEPS - 1) setStep((s) => s + 1);
    else handleFinish();
  }

  function handleBack() {
    if (step === 2) stopCityLookup();
    if (step === 2 && dobOnFile) { setStep(0); return; }
    if (step > 0) setStep((s) => s - 1);
  }

  if (checking) {
    return (
      <View style={styles.center}>
        <ActivityIndicator accessible accessibilityLabel="Loading your Passport" color={brand.strong} />
      </View>
    );
  }

  const nextDisabled = saving
    || (step === 0 && !displayName.trim())
    || (step === 0 && usernameBlocking)
    || (step === 1 && !dateOfBirth);
  const isLastStep = step === TOTAL_STEPS - 1;

  const shownSteps = dobOnFile ? TOTAL_STEPS - 1 : TOTAL_STEPS;
  const shownStep = dobOnFile && step > 1 ? step : step + 1;
  const question = questions[step];

  return (
    <KeyboardSafeScrollView style={styles.root}>
      <FrontStatusBar style="dark" />
      <FormScrollView
        key={step}
        contentContainerStyle={[styles.content, { paddingTop: insets.top + space.xl }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View>
          <View style={styles.progressLabel}>
            <Text style={styles.section}>Your Passport</Text>
            <Text style={styles.step}>Step {shownStep} of {shownSteps}</Text>
          </View>
          <View style={styles.progress}>
            {Array.from({ length: shownSteps }, (_, i) => (
              <View key={i} style={[styles.segment, i < shownStep && styles.completed]} />
            ))}
          </View>
        </View>

        <View>
          <View accessible accessibilityRole="header" accessibilityLabel={[question.line, question.lead, question.accent].filter(Boolean).join(' ')}>
            <Text style={styles.title}>{question.line}</Text>
            <View style={styles.titleRow}>
              {question.lead ? <Text style={styles.title}>{question.lead}</Text> : null}
              <TiltWord style={[styles.title, styles.accent]}>{question.accent}</TiltWord>
            </View>
          </View>
          <Text style={styles.sub}>{question.detail}</Text>
        </View>

        {step === 0 && (
          <View style={styles.fields}>
            <View>
              <View style={styles.labelRow}>
                <Text style={styles.label}>Display name *</Text>
                <Text style={styles.charCount}>{displayName.length}/{DISPLAY_NAME_MAX}</Text>
              </View>
              <TextInput
                style={[styles.input, focusedField === 'displayName' && styles.focused]}
                onFocus={() => setFocusedField('displayName')} onBlur={() => setFocusedField(null)}
                value={displayName}
                onChangeText={(text) => setDisplayName(text.slice(0, DISPLAY_NAME_MAX))}
                placeholder="e.g. Drae Torres" accessibilityLabel="Display name"
                placeholderTextColor={brand.secondary} selectionColor={brand.strong}
                autoCapitalize="words"
                autoFocus
                maxLength={DISPLAY_NAME_MAX}
                returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => usernameField.current?.focus()}
                testID="display-name-input"
              />
            </View>
            <View>
              <Text style={styles.label}>Username *</Text>
              <TextInput
                ref={usernameField}
                style={[styles.input, focusedField === 'handle' && styles.focused]}
                onFocus={() => setFocusedField('handle')} onBlur={() => setFocusedField(null)}
                value={handle}
                onChangeText={(v) => setHandle(sanitizeUsername(v))}
                placeholder="@yourhandle" accessibilityLabel="Username"
                placeholderTextColor={brand.secondary} selectionColor={brand.strong}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={USERNAME_MAX_LENGTH}
                returnKeyType="done"
                testID="onboarding-username-input"
              />
              {usernameStatus === 'checking' ? (
                <View style={styles.usernameStatusRow}>
                  <ActivityIndicator size="small" color={brand.strong} />
                  <Text style={styles.hint}>Checking availability…</Text>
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
                <Text style={[styles.hint, styles.hintSuccess]}>Username available</Text>
              ) : (
                <Text style={styles.hint}>Use letters, numbers, periods or underscores. You can change this later.</Text>
              )}
              {usernameAlternatives.length > 0 ? (
                <View style={styles.usernameAltRow}>
                  <Text style={styles.hint}>Try</Text>
                  {usernameAlternatives.map((alt) => (
                    <Pressable
                      key={alt}
                      onPress={() => setHandle(sanitizeUsername(alt))}
                      style={styles.usernameAltChip}
                      accessibilityRole="button"
                      accessibilityLabel={`Use the username ${alt}`}
                      testID={`onboarding-username-alt-${alt}`}
                    >
                      <Text style={styles.usernameAltChipText}>@{alt}</Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
            </View>
          </View>
        )}

        {step === 1 && (
          <View>
            <Text style={styles.label}>Date of birth *</Text>
            <DatePickerField
              value={dateOfBirth} label="Date of birth" style={styles.dateField}
              onChange={(v) => { setDateOfBirth(v); setDobError(null); }}
              placeholder="Select your date of birth"
            />
            {dobError
              ? <Text accessibilityRole="alert" style={[styles.hint, styles.hintError]}>{dobError}</Text>
              : <Text style={styles.hint}>Your date of birth is kept private and never shown publicly.</Text>
            }
          </View>
        )}

        {step === 2 && (
          <View style={styles.fields}>
            <View>
              <Text style={styles.label}>Home city (optional)</Text>
              <Pressable accessibilityRole="button" style={styles.locationDisplay}
                onPress={() => { stopCityLookup(); setShowHomePicker(true); }}>
                <Text style={[styles.locationText, !homeCity && styles.locationPlaceholder]}>
                  {homeCity || 'Choose from list'}
                </Text>
                <ChevronDown size={18} color={brand.secondary} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Use my current location"
                accessibilityState={{ busy: gpsLoadingHome, disabled: gpsLoadingHome }}
                style={({ pressed }) => [styles.locationBtn, pressed && styles.pressed]}
                onPress={fillHomeFromGps}
                disabled={gpsLoadingHome}
              >
                {gpsLoadingHome
                  ? <ActivityIndicator size="small" color={brand.strong} />
                  : <LocateFixed size={18} color={brand.strong} />
                }
                <Text style={styles.locationBtnText}>Use my current location</Text>
              </Pressable>
              {cityLookupFailed && (
                <Text accessibilityRole="alert" style={[styles.hint, styles.hintError]}>
                  We couldn’t find your city. Try again or choose from the list.
                </Text>
              )}
              <Text style={styles.hint}>If you use GPS, your precise location is never shown publicly.</Text>
            </View>
            <View>
              <Text style={styles.label}>Country (optional)</Text>
              <Text style={[styles.locationText, !homeCountry && styles.locationPlaceholder]}>
                {homeCountry || 'Set automatically when you pick a home city.'}
              </Text>
            </View>
          </View>
        )}

        {step === 3 && (
          <View style={styles.choices}>
            {STYLES.map(option => {
              const selected = style === option;
              return (
                <Pressable key={option} accessibilityRole="button" accessibilityLabel={option}
                  accessibilityState={{ selected }} onPress={() => setStyle(option)}
                  style={({ pressed }) => [styles.choice, selected && styles.selected, pressed && styles.pressed]}>
                  <Text style={[styles.option, selected && styles.selectedText]}>{option}</Text>
                  {selected && <Check size={19} color={brand.accent} />}
                </Pressable>
              );
            })}
          </View>
        )}

        {step === 4 && (
          <View style={styles.wrap}>
            {INTERESTS.map(interest => {
              const selected = picked.includes(interest);
              return (
                <Pressable key={interest} accessibilityRole="button" accessibilityLabel={interest}
                  accessibilityState={{ selected }} onPress={() => toggle(interest)}
                  style={({ pressed }) => [styles.interest, selected && styles.selected, pressed && styles.pressed]}>
                  <Text style={[styles.option, selected && styles.selectedText]}>{interest}</Text>
                </Pressable>
              );
            })}
          </View>
        )}
      </FormScrollView>

      <View style={[styles.navRow, { paddingBottom: Math.max(insets.bottom, space.lg) }]}>
        {step > 0 && (
          <Pressable accessibilityRole="button" disabled={saving} accessibilityState={{ disabled: saving }}
            style={({ pressed }) => [styles.backBtn, (pressed || saving) && styles.pressed]} onPress={handleBack}>
            <Text style={styles.backBtnText}>Back</Text>
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isLastStep ? 'Enter Rumazi' : 'Next'}
          accessibilityState={{ busy: saving, disabled: nextDisabled }}
          style={({ pressed }) => [styles.nextBtn, nextDisabled && styles.nextBtnDisabled, pressed && styles.pressed]}
          onPress={handleNext}
          disabled={nextDisabled}
          testID="onboarding-next-btn"
        >
          {saving
            ? <ActivityIndicator color={brand.dark} />
            : <Text style={[styles.nextBtnText, nextDisabled && styles.disabledText]}>{isLastStep ? 'Enter Rumazi' : 'Next →'}</Text>
          }
        </Pressable>
      </View>

      <ManualCityPicker
        visible={showHomePicker}
        onClose={() => setShowHomePicker(false)}
        onSelect={(place) => {
          setHomeCity(place.city || place.name);
          setHomeCountry(place.country ?? '');
          setShowHomePicker(false);
        }}
      />
    </KeyboardSafeScrollView>
  );
}

const styles = StyleSheet.create({
  root: { backgroundColor: brand.paper },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  content: { width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: space.xl, gap: space.xxl, paddingBottom: space.xxl },
  progressLabel: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: space.sm },
  step: { ...t.small, fontWeight: '600', color: brand.secondary, fontVariant: ['tabular-nums'] },
  section: { ...t.bodyStrong, color: brand.ink, letterSpacing: -0.25 },
  progress: { flexDirection: 'row', gap: 6, marginTop: space.md },
  segment: { backgroundColor: brand.line, flex: 1, borderRadius: 2, height: 4 },
  completed: { backgroundColor: brand.orange },
  titleRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 9 },
  title: { fontWeight: '700', fontSize: 40, lineHeight: 44, color: brand.ink, letterSpacing: -1.9 },
  accent: { color: brand.strong },
  sub: { ...t.body, fontSize: 16, lineHeight: 23, color: brand.secondary, marginTop: 20 },

  fields: { gap: 20 },
  labelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap' },
  label: { ...t.bodyStrong, color: brand.ink, marginBottom: space.sm },
  charCount: { ...t.small, color: brand.secondary, fontVariant: ['tabular-nums'] },
  input: {
    color: brand.ink, backgroundColor: '#fff', fontSize: 16, minHeight: 54,
    borderWidth: 1, borderColor: '#DAD6CF', borderRadius: 16, paddingHorizontal: 16, paddingVertical: 12,
  },
  focused: { borderColor: brand.strong, outlineColor: brand.strong, outlineWidth: 1 },
  dateField: { borderRadius: 16, minHeight: 54, backgroundColor: '#fff', borderColor: '#DAD6CF' },
  hint: { ...t.small, lineHeight: 19, color: brand.secondary, marginTop: 6 },
  hintSuccess: { color: color.success },
  hintError: { color: '#A33324' },
  usernameStatusRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  usernameAltRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  usernameAltChip: {
    borderWidth: 1, borderColor: color.faint, borderRadius: radius.pill,
    justifyContent: 'center', minHeight: 44, paddingHorizontal: 12, paddingVertical: 6,
  },
  usernameAltChipText: { ...t.small, color: brand.strong, fontWeight: '600' },

  locationDisplay: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.md,
    minHeight: 54, paddingHorizontal: 16, paddingVertical: 12, borderWidth: 1, borderRadius: 16, borderColor: '#DAD6CF', backgroundColor: '#fff',
  },
  locationText: { ...t.body, fontSize: 16, color: brand.ink, flexShrink: 1 },
  locationPlaceholder: { color: brand.secondary },
  locationBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, marginTop: 6, alignSelf: 'flex-start' },
  locationBtnText: { ...t.bodyStrong, color: brand.strong, flexShrink: 1 },

  choices: { gap: space.md },
  choice: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    paddingHorizontal: 20, paddingVertical: 15, borderRadius: 16, backgroundColor: '#fff',
    borderWidth: 1, borderColor: '#DAD6CF',
  },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  interest: {
    minHeight: 46, paddingHorizontal: 16, paddingVertical: 10, justifyContent: 'center',
    borderWidth: 1, borderColor: '#DAD6CF', borderRadius: radius.pill, backgroundColor: '#fff',
  },
  option: { ...t.bodyStrong, color: brand.ink, textTransform: 'capitalize', flexShrink: 1 },
  selected: { backgroundColor: brand.dark, borderColor: brand.dark },
  selectedText: { color: brand.paper },
  pressed: { opacity: 0.76 },

  navRow: {
    width: '100%', maxWidth: 560, alignSelf: 'center',
    flexDirection: 'row', gap: space.md, paddingHorizontal: space.xl, paddingTop: space.md, backgroundColor: brand.paper,
  },
  backBtn: { flex: 1, minHeight: 54, paddingVertical: 14, justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: brand.line, borderRadius: radius.pill },
  backBtnText: { ...t.bodyStrong, fontSize: 16, color: brand.ink },
  nextBtn: { flex: 2, minHeight: 54, backgroundColor: brand.strong, paddingVertical: 14, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  nextBtnDisabled: { backgroundColor: brand.line },
  nextBtnText: { ...t.heading, fontSize: 17, color: '#fff', textAlign: 'center' },
  disabledText: { color: brand.secondary },
});
