import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Text, TextInput, Pressable, type ScrollView, StyleSheet, ActivityIndicator, Alert, Linking, Platform, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Backpack, Briefcase, Camera, Check, ChevronDown, Flower2, Gem, Heart, IdCard, Landmark, LocateFixed, MapPin, Martini,
  Mountain, ShoppingBag, Ticket, TreePalm, User, Users, Utensils, type LucideIcon,
} from 'lucide-react-native';
import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router } from 'expo-router';
import { useSession } from '../../src/context/SessionContext.tsx';
import { ARRIVAL_COLUMN, PhotoHero } from '../../src/components/auth/PhotoHero.tsx';
import { RoundButton } from '../../src/components/auth/RoundButton.tsx';
import { RoundField, roundField } from '../../src/components/auth/RoundField.tsx';
import { CityPhoto } from '../../src/components/ui/CityPhoto.tsx';
import { PageClock } from '../../src/components/ui/DarkPage.tsx';
import { useHeroClock } from '../../src/components/auth/useHeroClock.ts';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView.tsx';
import type { SceneName } from '../../src/lib/visuals/cityPhotos.ts';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import type { Interest, TravelStyle } from '../../src/types/models';
import { avatar, color, radius } from '../../src/theme/tokens';
import { getMyProfile } from '../../src/services/profile';
import { runOnboardingFinish } from '../../src/services/onboardingFinish';
import { buildOnboardingPatch } from '../../src/services/profilePatchBuilder';
import { buildOnboardingSaveAlert } from '../../src/services/profileSaveFlow';
import { getCurrentGps, reverseGeocodeToPlace } from '../../src/services/location';
import { runFillHomeFromGps } from '../../src/services/fillHomeFromGps.machine';
import { ManualCityPicker } from '../../src/components/ManualCityPicker';
import { DatePickerField } from '../../src/components/DatePickerField';
import { bumpSocialVersion } from '../../src/hooks/useSocialVersion'; // for "Continue anyway" path
import { useUsernameAvailability } from '../../src/hooks/useUsernameAvailability'; import { useAuthAnnouncement } from '../../src/hooks/useAuthAnnouncement.ts';
import { postAuthDestination } from '../../src/lib/postAuthRedirect.ts'; import { webState } from '../../src/lib/spokenOnWeb.ts'; import { useReducedMotionSetting } from '../../src/features/wall/hooks/useReducedMotionSetting.ts';
import {
  sanitizeUsername,
  USERNAME_MAX_LENGTH,
} from '../../src/platform/input-assistance/social/usernameValidation';

const INTERESTS: Interest[] = ['nightlife','beach','food','luxury','backpacking','culture','adventure','shopping','photography','business','dating','wellness','events'];
const STYLES: TravelStyle[] = ['solo','couple','group','business'];
const INTEREST_ICONS: Record<Interest, LucideIcon> = {
  nightlife: Martini, beach: TreePalm, food: Utensils, luxury: Gem, backpacking: Backpack, culture: Landmark, adventure: Mountain,
  shopping: ShoppingBag, photography: Camera, business: Briefcase, dating: Heart, wellness: Flower2, events: Ticket, social: Users,
};
/** One photograph for each way to travel. Business has no scene of its own, so it gets a business city. */
const STYLE_PHOTOS: Record<TravelStyle, { scene: SceneName } | { city: string }> = {
  solo: { scene: 'trail' }, couple: { scene: 'beach' }, group: { scene: 'friends' }, business: { city: 'Singapore' },
};
const questions: readonly { title: string; detail: string; scene: SceneName }[] = [
  { title: 'What should we call you?', detail: 'Your name and handle go on your Passport.', scene: 'wing' },
  { title: 'When’s your birthday?', detail: 'You must be 18 or older to use Rumazi.', scene: 'crowd' },
  { title: 'Where do you call home?', detail: 'Your city helps us suggest nearby places.', scene: 'coast' },
  { title: 'How do you travel?', detail: 'Choose the style that fits you best.', scene: 'road' },
  { title: 'What are you into?', detail: 'Pick as many as you like.', scene: 'boat' },
];
const TOTAL_STEPS = questions.length;
const DISPLAY_NAME_MAX = 30; const NO_CITY = 'We couldn’t find your city. Try again or choose from the list.';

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
  const { height, fontScale } = useWindowDimensions();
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

  /** On a small phone the reason why Next is off, and the names that are free, came up below the edge of the list. */
  const form = useRef<ScrollView>(null), reducedMotion = useReducedMotionSetting(), clock = useHeroClock(step);
  // The answer takes a moment: by then the field is often left already (Done on the keyboard), so not only while it is in use.
  const typingName = focusedField === 'displayName', freeNames = usernameAlternatives.length;
  useEffect(() => {
    if (!typingName && (usernameMessage || freeNames)) form.current?.scrollToEnd({ animated: !reducedMotion });
  }, [typingName, usernameMessage, freeNames, reducedMotion]);

  // The reason of a refusal is said at once, but a name is not called too short while its first letters are typed.
  // Each name that is checked, and each press of Next, is an attempt of its own.
  const nameRefused = usernameStatus === 'taken' || (usernameStatus === 'invalid' && focusedField !== 'handle');
  const refused = step === 1 ? dobError : step === 0 && nameRefused ? usernameMessage : null;
  const { attempt, beginAttempt } = useAuthAnnouncement(refused); const { beginAttempt: lookAgain } = useAuthAnnouncement(cityLookupFailed ? NO_CITY : null);
  useEffect(() => { if (usernameStatus === 'checking') beginAttempt(); }, [usernameStatus, beginAttempt]);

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
    setCityLookupFailed(false); lookAgain();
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
      beginAttempt();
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
      <PageClock past={clock.past} />
      <FormScrollView
        key={step} ref={form} onScroll={clock.onScroll} scrollEventThrottle={32}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false} bounces={false}
      >
        <View onLayout={clock.onHero}>
        <PhotoHero scene={question.scene} title={question.title} top={insets.top} minHeight={Math.max(280, Math.min(height * 0.42, 440))}>
          <View style={styles.progressPanel}>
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
        </PhotoHero>
        </View>

        <View style={styles.answer}>
        <Text style={styles.sub}>{question.detail}</Text>

        {step === 0 && (
          <View style={styles.fields}>
            <RoundField label="Display name *" icon={User} focused={focusedField === 'displayName'}
              aside={<Text style={styles.charCount}>{displayName.length}/{DISPLAY_NAME_MAX}</Text>}>
              <TextInput
                style={roundField.input}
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
            </RoundField>
            <View>
              <RoundField label="Username *" icon={IdCard} focused={focusedField === 'handle'}>
                <TextInput
                  ref={usernameField}
                  style={roundField.input}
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
              </RoundField>
              {usernameStatus === 'checking' ? (
                <View style={styles.usernameStatusRow}>
                  <ActivityIndicator size="small" color={brand.strong} />
                  <Text style={[styles.hint, styles.besideSpinner]}>Checking availability…</Text>
                </View>
              ) : usernameMessage ? (
                <Text key={`refused-${attempt}-${nameRefused}`} accessibilityRole={nameRefused ? 'alert' : undefined} accessibilityLiveRegion="polite"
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
                  <Text style={[styles.hint, styles.besideSpinner]}>Try</Text>
                  {usernameAlternatives.map((alt) => (
                    <Pressable
                      key={alt}
                      onPress={() => setHandle(sanitizeUsername(alt))}
                      style={({ pressed }) => [styles.usernameAltChip, pressed && styles.pressed]}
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
              ? <Text key={`refused-${attempt}`} accessibilityRole="alert" accessibilityLiveRegion="assertive" style={[styles.hint, styles.hintError]}>{dobError}</Text>
              : <Text style={styles.hint}>Your date of birth is kept private and never shown publicly.</Text>
            }
          </View>
        )}

        {step === 2 && (
          <View style={styles.fields}>
            <View>
              <Text style={styles.label}>Home city (optional)</Text>
              <Pressable accessibilityRole="button" style={({ pressed }) => [roundField.box, styles.locationDisplay, pressed && styles.pressed]}
                onPress={() => { stopCityLookup(); setShowHomePicker(true); }}>
                <MapPin size={20} strokeWidth={2.1} color={homeCity ? brand.ink : brand.secondary} />
                <Text style={[styles.locationText, !homeCity && styles.locationPlaceholder]}>
                  {homeCity || 'Choose from list'}
                </Text>
                <ChevronDown size={20} strokeWidth={2.2} color={brand.ink} />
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
                  ? <ActivityIndicator size="small" color={brand.paper} />
                  : <LocateFixed size={20} strokeWidth={2.2} color={brand.accent} />
                }
                <Text style={styles.locationBtnText}>Use my current location</Text>
              </Pressable>
              {cityLookupFailed && (
                <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={[styles.hint, styles.hintError]}>
                  {NO_CITY}
                </Text>
              )}
              <Text style={styles.hint}>If you use GPS, your precise location is never shown publicly.</Text>
            </View>
            <View>
              <Text style={styles.label}>Country (optional)</Text>
              <Text style={[styles.locationText, styles.country, !homeCountry && styles.locationPlaceholder]}>
                {homeCountry || 'Set automatically when you pick a home city.'}
              </Text>
            </View>
          </View>
        )}

        {step === 3 && (
          <View style={styles.tiles}>
            {STYLES.map(option => {
              const selected = style === option;
              return (
                <Pressable key={option} accessibilityRole="button" accessibilityLabel={option}
                  accessibilityState={{ selected }} {...webState({ selected })} onPress={() => setStyle(option)}
                  style={({ pressed }) => [styles.tile, fontScale > 1.35 && styles.tileWide, pressed && styles.pressed]}>
                  <CityPhoto {...STYLE_PHOTOS[option]} shade="foot" width={280} height={200} style={styles.tilePhoto}>
                    <Text style={styles.tileText}>{option}</Text>
                  </CityPhoto>
                  {selected ? (
                    <>
                      <View style={styles.tileRing} pointerEvents="none" />
                      <View style={styles.tileCheck}><Check size={20} strokeWidth={3} color={brand.ink} /></View>
                    </>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        )}

        {step === 4 && (
          <View style={styles.wrap}>
            {INTERESTS.map(interest => {
              const selected = picked.includes(interest), Icon = INTEREST_ICONS[interest];
              return (
                <Pressable key={interest} accessibilityRole="button" accessibilityLabel={interest}
                  accessibilityState={{ selected }} {...webState({ selected })} onPress={() => toggle(interest)}
                  style={({ pressed }) => [styles.interest, selected && styles.selected, pressed && styles.pressed]}>
                  <Icon size={20} strokeWidth={2.2} color={selected ? brand.accent : brand.ink} />
                  <Text style={[styles.option, selected && styles.selectedText]}>{interest}</Text>
                </Pressable>
              );
            })}
          </View>
        )}
        </View>
      </FormScrollView>

      <View style={[styles.navRow, { paddingBottom: Math.max(insets.bottom, 16) }]}>
        {step > 0 && (
          <RoundButton title="Back" look="soft" disabled={saving} accessibilityState={{ disabled: saving }}
            style={styles.backBtn} onPress={handleBack} />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isLastStep ? 'Enter Rumazi' : 'Next'}
          accessibilityState={{ busy: saving, disabled: nextDisabled }}
          style={({ pressed }) => [styles.nextBtn, nextDisabled && !saving && styles.nextBtnDisabled, pressed && styles.pressed]}
          onPress={handleNext}
          disabled={nextDisabled}
          testID="onboarding-next-btn"
        >
          {saving
            ? <ActivityIndicator color={brand.ink} />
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
  content: { flexGrow: 1, paddingBottom: 28 },
  answer: { width: '100%', maxWidth: ARRIVAL_COLUMN, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 24, gap: 22 },
  // Small words over a photograph, so they get a ground of their own.
  progressPanel: { backgroundColor: 'rgba(20,20,22,0.78)', borderRadius: corner.ticket, paddingHorizontal: 18, paddingTop: 12, paddingBottom: 14 },
  progressLabel: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 12 },
  step: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.paper, fontVariant: ['tabular-nums'] },
  section: { ...voice.button, color: brand.paper },
  progress: { flexDirection: 'row', gap: 5, marginTop: 10 },
  segment: { backgroundColor: 'rgba(255,255,255,0.26)', flex: 1, borderRadius: 3, height: 6 },
  completed: { backgroundColor: brand.orange },
  sub: { fontSize: 18, lineHeight: 25, letterSpacing: -0.35, fontWeight: '500', color: brand.ink },

  fields: { gap: 20 },
  label: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, marginBottom: 8, paddingHorizontal: 4 },
  charCount: { fontSize: 14, lineHeight: 19, color: brand.secondary, fontVariant: ['tabular-nums'] },
  dateField: { minHeight: 58, borderRadius: 29, borderWidth: 2, borderColor: brand.line, backgroundColor: brand.soft, paddingHorizontal: 20 },
  hint: { fontSize: 14, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary, marginTop: 8, paddingHorizontal: 4 },
  hintSuccess: { color: color.success, fontWeight: '600' },
  hintError: { color: '#A33324', fontWeight: '600' },
  besideSpinner: { marginTop: 0 },
  usernameStatusRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 8, paddingLeft: 4 },
  usernameAltRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  usernameAltChip: {
    backgroundColor: brand.soft, borderRadius: radius.pill,
    justifyContent: 'center', minHeight: 44, paddingHorizontal: 16, paddingVertical: 8,
  },
  usernameAltChipText: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.ink, fontWeight: '700' },

  locationDisplay: { paddingVertical: 14 },
  locationText: { fontSize: 17, lineHeight: 23, letterSpacing: -0.2, color: brand.ink, flexShrink: 1, flexGrow: 1 },
  locationPlaceholder: { color: brand.secondary },
  country: { paddingHorizontal: 4 },
  locationBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 56, marginTop: 10,
    paddingHorizontal: 20, paddingVertical: 14, borderRadius: 28, backgroundColor: brand.ink,
  },
  locationBtnText: { ...voice.button, color: brand.paper, flexShrink: 1 },

  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  // Two in a row at every width: more than a third of the row, and it grows.
  tile: { flexGrow: 1, flexBasis: '40%', borderRadius: corner.tile, overflow: 'hidden' },
  tileWide: { flexBasis: '100%' }, // large words: one to a row, so that none breaks
  tilePhoto: { flexGrow: 1, minHeight: 148, justifyContent: 'flex-end', paddingHorizontal: 16, paddingBottom: 14, paddingTop: 56 },
  tileText: { ...voice.card, color: brand.paper, textTransform: 'capitalize' },
  tileRing: { ...StyleSheet.absoluteFillObject, borderRadius: corner.tile, borderWidth: 5, borderColor: brand.orange },
  tileCheck: {
    position: 'absolute', top: 12, right: 12, width: avatar.s34, height: avatar.s34, borderRadius: avatar.s34 / 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange,
  },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  interest: {
    minHeight: 52, paddingLeft: 16, paddingRight: 20, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 10,
    borderRadius: 26, backgroundColor: brand.soft,
  },
  option: { ...voice.button, color: brand.ink, textTransform: 'capitalize', flexShrink: 1 },
  selected: { backgroundColor: brand.ink },
  selectedText: { color: brand.paper },
  pressed: { opacity: 0.9, transform: [{ scale: 0.975 }] },

  navRow: {
    width: '100%', maxWidth: ARRIVAL_COLUMN, alignSelf: 'center',
    flexDirection: 'row', gap: 10, paddingHorizontal: 24, paddingTop: 12, backgroundColor: brand.paper,
  },
  backBtn: { flex: 1, minHeight: 60, borderRadius: 30 },
  nextBtn: {
    flex: 2, minHeight: 60, backgroundColor: brand.orange, paddingVertical: 16, paddingHorizontal: 16,
    alignItems: 'center', justifyContent: 'center', borderRadius: 30,
  },
  nextBtnDisabled: { backgroundColor: brand.line },
  nextBtnText: { ...voice.button, fontSize: 18, lineHeight: 23, fontWeight: '800', color: brand.ink, textAlign: 'center' },
  disabledText: { color: brand.secondary },
});
