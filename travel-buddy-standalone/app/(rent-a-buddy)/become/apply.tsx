import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, ScrollView, TextInput, Pressable, StyleSheet,
  Alert, Switch, ActivityIndicator,
} from 'react-native'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardSafeScrollView } from '../../../src/components/ui/KeyboardSafeView';
import { Check, Plus, X, BookOpen, Search, AlertCircle, CheckCircle, Circle } from 'lucide-react-native'; import { ArrowLeft, ArrowRight } from '../../../src/components/icons/directional';
import { GlobalPlacePicker } from '../../../src/components/selectors/GlobalPlacePicker';
import { TravelButton, TravelCard, TravelChip } from '../../../src/components/primitives';
import { Stamp } from '../../../src/components/ui';
import { MediaPickerButton } from '../../../src/components/ui/MediaPickerButton';
import { MediaAttachmentTray } from '../../../src/components/ui/MediaAttachmentTray';
import { color, space, radius, type as t, icon, aspect, avatar } from '../../../src/theme/tokens';
import { useMediaComposer } from '../../../src/hooks/useMediaComposer';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyCategory, TrainingItem, ChecklistItem, ProfileSubmitResult } from '../../../src/services/rentABuddy';
import { bookingErrorCopy, bookingRefusalAction, changeNotice, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors'; import { isTemporaryFailure } from '../../../src/lib/refreshFailure'; import { typedNumber } from '../../../src/lib/typedNumber.ts'; import { describeGateRefusal } from '../../../src/services/rentABuddyGates'; import { answerWithin, UPLOAD_ANSWER_MS } from '../../../src/lib/answerWithin'; import { TravelErrorState } from '../../../src/components/primitives'; import { codeText, countryName, inWeekOrder, weekdayColumn, weekdayName, formatHours, asTyped, tr } from '../../../src/i18n/index.ts'; import { storedCity, storedCountry, storedLanguage } from '../../../src/lib/typedNames';

// census-trust TV-2a. Both verification refusals below told the applicant to
// verify — one of them to "contact support to begin the verification process" —
// while `app/profile/verification.tsx` had existed the whole time and nothing
// under `app/(rent-a-buddy)/` pointed at it. The route comes from the refusal
// registry rather than from a literal here, so there is one place a wrong path
// can be, and `rentABuddy.verificationRoute.test.ts` checks it against the app's
// own route table.
const VERIFY_ACTION = bookingRefusalAction('verification_required');
const verifyButtons = (): Array<{ text: string; style?: 'cancel'; onPress?: () => void }> =>
  (VERIFY_ACTION
    ? [{ text: tr('common.notNow'), style: 'cancel' as const },
       { text: VERIFY_ACTION.label, onPress: () => router.push(VERIFY_ACTION.route as never) }]
    : [{ text: tr('common.ok') }]);

const TOTAL_STEPS = 7;

const ALL_CATEGORIES: { value: BuddyCategory; label: string; emoji: string }[] = [
  { value: 'arrival', label: tr('buddyHost.arrivalSupport'), emoji: '✈️' }, { value: 'layover', label: tr('buddyHost.layoverSpecialist'), emoji: '⏱️' },
  { value: 'city', label: tr('buddyHost.cityTours'), emoji: '🗺️' },
  { value: 'nightlife', label: tr('buddyHost.nightlife'), emoji: '🌙' },
  { value: 'food', label: tr('buddyHost.foodMarkets'), emoji: '🍜' },
  { value: 'content', label: tr('buddyHost.contentPhoto'), emoji: '📸' },
  { value: 'nature', label: tr('buddyHost.natureAdventure'), emoji: '🌿' },
  { value: 'culture', label: tr('buddyHost.cultureArts'), emoji: '🎭' },
  { value: 'shopping', label: tr('buddyHost.shopping'), emoji: '🛍️' },
  { value: 'language', label: tr('buddyHost.languageHelp'), emoji: '💬' },
  { value: 'wellness', label: tr('buddyHost.wellness'), emoji: '🧘' },
  { value: 'adventure', label: tr('buddyHost.adventure'), emoji: '🏔️' },
  { value: 'other', label: tr('buddyHost.otherKind'), emoji: '✨' },
];

const FLUENCY = [tr('buddyHost.conversational'), tr('buddyHost.proficient'), tr('buddyHost.nativeFluent')], PROFICIENT = FLUENCY[1]; // only on this screen, never sent
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']; // locale-format-ok, i18n-ignore: keys of the saved schedule; weekdayColumn() writes the heads
const TIME_BLOCKS = ['Morning\n6am–12pm', 'Afternoon\n12pm–6pm', 'Evening\n6pm–10pm', 'Late Night\n10pm–2am']; // i18n-ignore: keys of the saved schedule; blockText() shows them

function ProgressBar({ step }: { step: number }) {
  return (
    <View style={pb.wrap}>
      {Array.from({ length: TOTAL_STEPS }).map((_, i) => (
        <View
          key={i}
          style={[pb.seg, i < step ? pb.done : i === step - 1 ? pb.active : pb.todo]}
        />
      ))}
    </View>
  );
}

function StepHeader({ step, title, sub }: { step: number; title: string; sub?: string }) {
  return (
    <View style={sh.wrap}>
      <Text style={sh.step}>{tr('buddyHost.stepOf', { step, totalSteps: TOTAL_STEPS })}</Text>
      <Text style={sh.title}>{title}</Text>
      {sub ? <Text style={sh.sub}>{sub}</Text> : null}
    </View>
  );
}

function FieldLabel({ label, optional }: { label: string; optional?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: space.xs }}>
      <Text style={fl.label}>{label}</Text>
      {optional && <Text style={fl.opt}>{tr('buddyHost.optional')}</Text>}
    </View>
  );
}

function Field({
  label, value, onChangeText, placeholder, optional, multiline, keyboardType,
}: {
  label: string; value: string; onChangeText: (v: string) => void;
  placeholder?: string; optional?: boolean; multiline?: boolean; keyboardType?: any;
}) {
  return (
    <View style={{ marginBottom: space.lg }}>
      <FieldLabel label={label} optional={optional} />
      <TextInput
        style={[fi.input, multiline && fi.multiline]}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder ?? ''}
        placeholderTextColor={color.mute}
        multiline={multiline}
        keyboardType={keyboardType}
        autoCapitalize="none"
      />
    </View>
  );
}

export default function ApplyToBeBuddy() {
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const [submitted, setSubmitted] = useState(false);

  // Training checklist gate — only shown when user already has an existing application.
  // New users (no application yet) skip the gate; training is enforced at admin approval.
  const [trainingLoading, setTrainingLoading] = useState(true);
  const [trainingComplete, setTrainingComplete] = useState(false);
  const [trainingItems, setTrainingItems] = useState<TrainingItem[]>([]);
  const [checkingItem, setCheckingItem] = useState<string | null>(null);
  const checkingLockRef = useRef(new Set<string>());
  const [showTraining, setShowTraining] = useState(false);

  // Profile checklist gate — shown when user has an existing buddy profile with missing fields.
  // Blocks re-submission until the backend reports allComplete.
  const [profileChecklistItems, setProfileChecklistItems] = useState<ChecklistItem[]>([]);
  const [profileComplete, setProfileComplete] = useState(false);
  const [showProfileChecklist, setShowProfileChecklist] = useState(false);

  // An application that could not be read must not open as an empty form: sending that would replace it.
  const [notRead, setNotRead] = useState(false);
  const readMine = async () => {
      setNotRead(false);
      setTrainingLoading(true);
      const [appRes, trainRes, profileRes, buddyProfileRes] = await Promise.all([
        rentABuddy.getMyApplication(),
        rentABuddy.getTrainingChecklist(),
        rentABuddy.getProfileChecklist(),
        rentABuddy.getMyBuddyProfile(),
      ]);
      const unanswered = (r: { ok: boolean; error?: string; gate?: string }) => isTemporaryFailure(r) && !describeGateRefusal(r.error ?? null, r.gate);
      if (unanswered(appRes) || unanswered(buddyProfileRes)) { setNotRead(true); setTrainingLoading(false); return; }
      const hasExistingApplication = appRes.ok && !!appRes.data?.application;

      // Pre-fill photo tray with any previously submitted gallery photos so the
      // user doesn't have to re-upload them when re-entering the wizard.
      if (buddyProfileRes.ok && buddyProfileRes.data?.profile?.galleryUrls?.length) {
        photoComposer.preSeedFromUrls(buddyProfileRes.data.profile.galleryUrls);
      }

      // Pre-fill text fields from existing buddy profile or application so a
      // re-applicant doesn't have to retype everything from scratch.
      {
        const profile = buddyProfileRes.ok ? buddyProfileRes.data?.profile : null;
        const application = appRes.ok ? appRes.data?.application : null;

        const prefillDisplayName = profile?.displayName || application?.displayName || '';
        if (prefillDisplayName) setDisplayName(prefillDisplayName);

        const prefillBio = profile?.bio || application?.bio || '';
        if (prefillBio) setBio(prefillBio);

        const prefillCity = profile?.city || application?.city || '';
        if (prefillCity) setCity(prefillCity);

        const prefillCountry = profile?.country || application?.country || '';
        if (prefillCountry) setCountry(countryName(prefillCountry));

        const prefillCategories =
          (profile?.categories?.length ? profile.categories : application?.categories) ?? [];
        if (prefillCategories.length) setCategories(prefillCategories as BuddyCategory[]);

        const prefillRate = profile?.hourlyRateUsd ?? application?.hourlyRateUsd ?? null;
        if (prefillRate !== null) setHourlyRate(asTyped(prefillRate, 2));

        const prefillMotivation = application?.motivation || '';
        if (prefillMotivation) setMotivation(prefillMotivation);

        const prefillLangs =
          (profile?.languages?.length ? profile.languages : application?.languages) ?? [];
        if (prefillLangs.length) {
          setLanguages(prefillLangs.map((lang) => ({ lang: codeText(lang), fluency: PROFICIENT })));
        }

        // Pre-fill availability grid from any previously submitted blocks.
        // Stored as [{ day, block }]; reconstruct the day → block → boolean map.
        const prefillAvailabilityBlocks = (application?.availability ?? []) as Array<Record<string, unknown>>;
        if (prefillAvailabilityBlocks.length) {
          const grid: Record<string, Record<string, boolean>> = {};
          for (const slot of prefillAvailabilityBlocks) {
            const day = slot.day as string | undefined;
            const block = slot.block as string | undefined;
            if (day && block) {
              if (!grid[day]) grid[day] = {};
              grid[day][block] = true;
            }
          }
          if (Object.keys(grid).length) setAvailability(grid);
        }

        // Pre-fill meetup zones from any previously submitted strings.
        const prefillZones = application?.zones ?? [];
        if (prefillZones.length) setZones(prefillZones);
      }

      // Profile checklist: if the user has a profile, show its completion state
      if (profileRes.ok && profileRes.data) {
        setProfileChecklistItems(profileRes.data.checklist);
        setProfileComplete(profileRes.data.allComplete);
        if (!profileRes.data.allComplete) {
          // Show profile checklist gate so the user sees what to complete before re-submitting
          setShowProfileChecklist(true);
          setTrainingLoading(false);
          return;
        }
      }

      if (trainRes.ok && trainRes.data) {
        setTrainingItems(trainRes.data.checklist);
        setTrainingComplete(trainRes.data.allComplete);
        // Only block with training gate if user already has a submitted application
        if (hasExistingApplication && !trainRes.data.allComplete) setShowTraining(true);
      } else {
        setTrainingComplete(false);
        // Do not block new users who haven't applied yet
        if (hasExistingApplication) setShowTraining(true);
      }
      setTrainingLoading(false);
  };
  useEffect(() => { void readMine(); }, []);

  async function handleCheckItem(key: string) {
    if (checkingLockRef.current.has(key)) return;
    checkingLockRef.current.add(key);
    setCheckingItem(key);
    try {
      const res = await rentABuddy.completeTrainingItem(key);
      if (res.ok && res.data) {
        setTrainingItems((prev) => prev.map((i) => i.key === key ? { ...i, completed: true } : i));
        if (res.data.allComplete) {
          setTrainingComplete(true);
          setShowTraining(false);
        }
      } else if (!res.ok) {
        Alert.alert(...changeNotice(res, tr('buddyHost.couldNotSave'), tr('common.pleaseTryAgain'), REPEAT_IS_SAFE));
      }
    } finally {
      checkingLockRef.current.delete(key);
      setCheckingItem(null);
    }
  }

  // Step 1
  const [displayName, setDisplayName] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('');
  const [cityPickerOpen, setCityPickerOpen] = useState(false);
  const [languages, setLanguages] = useState<{ lang: string; fluency: string }[]>([
    { lang: '', fluency: PROFICIENT },
  ]);

  // Step 2
  const [categories, setCategories] = useState<BuddyCategory[]>([]);

  // Step 3
  const [bio, setBio] = useState('');
  const photoComposer = useMediaComposer('buddyApplication');

  // Step 4
  const [hourlyRate, setHourlyRate] = useState('');
  const [motivation, setMotivation] = useState('');

  // Step 5 — weekly grid: day x time block
  const [availability, setAvailability] = useState<Record<string, Record<string, boolean>>>({});

  // Step 6
  const [zones, setZones] = useState<string[]>(['']);

  // Step 7
  const [agreedSafety, setAgreedSafety] = useState(false);
  const [agreedPolicy, setAgreedPolicy] = useState(false);

  function toggleSlot(day: string, block: string) {
    setAvailability((prev) => {
      const dayCopy = { ...(prev[day] ?? {}) };
      dayCopy[block] = !dayCopy[block];
      return { ...prev, [day]: dayCopy };
    });
  }

  function toggleCategory(cat: BuddyCategory) {
    setCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
    );
  }

  function canAdvance(): boolean {
    if (step === 1) return displayName.trim().length > 0 && city.trim().length > 0 && languages.some((l) => l.lang.trim().length > 0);
    if (step === 2) return categories.length > 0;
    if (step === 3) return bio.trim().length >= 30;
    if (step === 4) return !hourlyRate.trim() || typedNumber(hourlyRate) !== null;
    if (step === 7) return agreedSafety && agreedPolicy;
    return true;
  }

  async function handleSubmit() {
    if (!canAdvance()) return;
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setSubmitting(true);

    try {
      // Check city rollout status before submitting — gracefully degrade if check fails
      try {
        const launch = await rentABuddy.getLaunchStatus(storedCity(city));
        const statusData = launch.ok ? launch.data : null;
        if (statusData && !statusData.applicationsOpen) {
          const msg = statusData.status === 'waitlist_only'
            ? tr('buddyHost.buddyApplicationsArentOpenYetCanJoin', { city })
            : statusData.status === 'disabled'
            ? tr('buddyHost.rentBuddyNotAvailableYetCheckBack', { city })
            : tr('buddyHost.buddyApplicationsCurrentlyPausedPlease', { city });
          Alert.alert(tr('buddyHost.applicationsNotOpen'), msg);
          return;
        }
      } catch {
        // Status check failed — allow submission to proceed (graceful degradation)
      }

      // Convert the availability grid (day → block → bool) to the API array shape.
      const availabilityBlocks = Object.entries(availability).flatMap(([day, blocks]) =>
        Object.entries(blocks)
          .filter(([, on]) => on)
          .map(([block]) => ({ day, block })),
      );

      // Snapshot items before uploadAll() — uploadAll() only processes idle
      // items, so done/error items must be captured from this snapshot to avoid
      // stale React state after the async call.
      const photoItemsBefore = photoComposer.items;
      const alreadyDoneUrls = photoItemsBefore
        .filter((i) => i.uploadState === 'done' && i.uploadedUrl)
        .map((i) => i.uploadedUrl as string);

      // Upload idle items and get authoritative results from the return value.
      const uploadResultMap = photoItemsBefore.some((i) => i.uploadState === 'idle')
        ? await answerWithin(UPLOAD_ANSWER_MS, () => photoComposer.uploadAll(), null) ?? new Map(photoItemsBefore.filter((i) => i.uploadState === 'idle').map((i) => [i.id, null])) // not finished: not uploaded
        : new Map<string, import('../../../src/services/media').MediaUploadResult | null>();

      // Count failures: pre-existing errors (not retried) + new failures from result map.
      const preExistingErrorCount = photoItemsBefore.filter((i) => i.uploadState !== 'idle' && !(i.uploadState === 'done' && i.uploadedUrl)).length;
      const newFailCount = [...uploadResultMap.values()].filter((r) => r === null || !r.ok).length;
      const failedPhotoCount = preExistingErrorCount + newFailCount;

      if (failedPhotoCount > 0) {
        const proceed = await new Promise<boolean>((resolve) => {
          Alert.alert(
            tr('buddyHost.somePhotosFailedUpload'),
            tr('buddyHost.photosCouldntUploadedCanGoBackRetry', { count: failedPhotoCount }),
            [
              { text: tr('buddyHost.goBackAndRetry'), style: 'cancel', onPress: () => resolve(false) },
              { text: tr('buddyHost.continueWithoutPhotos'), onPress: () => resolve(true) },
            ], { onDismiss: () => resolve(false) },
          );
        });
        if (!proceed) return;
      }

      // Combine already-done URLs with newly uploaded ones from the result map.
      const newlyUploadedUrls = [...uploadResultMap.values()]
        .filter((r): r is NonNullable<typeof r> => r !== null && r.ok && r.url !== null)
        .map((r) => r.url as string);
      const photoUrls = [...alreadyDoneUrls, ...newlyUploadedUrls];

      const result = await rentABuddy.submitApplication({
        city: storedCity(city),
        country: storedCountry(country) || undefined,
        categories,
        languages: languages.filter((l) => l.lang.trim()).map((l) => storedLanguage(l.lang)),
        motivation: motivation || undefined,
        displayName: displayName.trim() || undefined,
        bio: bio.trim() || undefined,
        hourlyRateUsd: typedNumber(hourlyRate) ?? undefined,
        availability: availabilityBlocks.length ? availabilityBlocks : undefined,
        zones: zones.filter((z) => z.trim()).map((z) => z.trim()).length
          ? zones.filter((z) => z.trim()).map((z) => z.trim())
          : undefined,
        photos: photoUrls.length ? photoUrls : undefined,
      });
      if (result.ok) {
        setSubmitted(true);
      } else if (result.error === 'verification_required') {
        Alert.alert(
          tr('buddyHost.verificationRequired'),
          tr('buddyHost.idVerificationRequiredBeforeNightlife'),
          verifyButtons(),
        );
      } else if (result.error === 'incomplete_profile') {
        const missing: string[] = (result as any).missing ?? [];
        const fieldNames: Record<string, string> = {
          display_name: tr('buddyHost.displayName'),
          bio: tr('buddyHost.bioMin30Characters'),
          photo: tr('buddyHost.profilePhoto'),
          categories: tr('buddyHost.categories'),
          services: tr('buddyHost.serviceOfferings'),
          areas: tr('buddyHost.meetupAreas'),
          languages: tr('buddy.languages'),
          pricing: tr('buddyHost.hourlyRate'),
          availability: tr('buddyHost.weeklyAvailability'),
          policy_accepted: tr('buddyHost.buddyPolicyAcceptance'),
          safety_acknowledged: tr('buddyHost.safetyGuidelinesConfirmation'),
          boundaries_acknowledged: tr('buddyHost.conductBoundariesConfirmation'),
        };
        const labels = missing.map((k) => fieldNames[k] ?? codeText(k)).join('\n• ');
        Alert.alert(tr('buddyHost.profileIncomplete'), tr('buddyHost.pleaseCompleteFollowingBeforeSubmitting', { labels }));
      } else {
        Alert.alert(...changeNotice(result, tr('buddyHost.couldNotSubmit'), tr('common.pleaseTryAgain'), REPEAT_IS_SAFE));
      }
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  }

  // Submits an existing buddy profile for admin review.
  // Called from the profile checklist gate — routes to POST /api/me/buddy-profile/submit
  // which enforces all checklist + verification requirements server-side.
  async function handleProfileSubmit() {
    if (submitting) return;
    setSubmitting(true);
    try {
      const result: rentABuddy.ProfileSubmitResult = await rentABuddy.submitProfileForReview();
      if (result.ok) {
        setSubmitted(true);
      } else if (result.error === 'verification_required') {
        const vr = result as Extract<rentABuddy.ProfileSubmitResult, { error: 'verification_required' }>;
        Alert.alert(
          tr('buddyHost.verificationRequired'),
          tr('buddyHost.idVerificationRequiredCategoryPolicy', { verificationstatus: vr.verification_status ? codeText(vr.verification_status) : tr('buddyHost.unverified') }),
          verifyButtons(),
        );
      } else if (result.error === 'incomplete_profile') {
        const ip = result as Extract<rentABuddy.ProfileSubmitResult, { error: 'incomplete_profile' }>;
        const fieldNames: Record<string, string> = {
          display_name: tr('buddyHost.displayName'),
          bio: tr('buddyHost.bioMin30Characters'),
          photo: tr('buddyHost.profilePhoto'),
          categories: tr('buddyHost.categories'),
          services: tr('buddyHost.serviceOfferings'),
          areas: tr('buddyHost.meetupAreas'),
          languages: tr('buddy.languages'),
          pricing: tr('buddyHost.hourlyRate'),
          availability: tr('buddyHost.weeklyAvailability'),
          policy_accepted: tr('buddyHost.buddyPolicyAcceptance'),
          safety_acknowledged: tr('buddyHost.safetyGuidelinesConfirmation'),
          boundaries_acknowledged: tr('buddyHost.conductBoundariesConfirmation'),
        };
        const labels = (ip.missing ?? []).map((k) => fieldNames[k] ?? codeText(k)).join('\n• ');
        Alert.alert(tr('buddyHost.profileIncomplete'), tr('buddyHost.pleaseCompleteFollowingBeforeSubmitting', { labels }));
      } else {
        Alert.alert(...changeNotice(result, tr('buddyHost.couldNotSubmit'), tr('common.pleaseTryAgain'), REPEAT_IS_SAFE));
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (trainingLoading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: color.paper }}>
        <ActivityIndicator size="large" color={color.signal} />
        <Text style={{ marginTop: space.md, color: color.mute, fontSize: 14 }}>{tr('buddyHost.checkingYourProfile')}</Text>
        <TravelButton label={tr('common.back')} variant="ghost" onPress={() => router.back()} />
      </View>
    );
  }

  if (notRead) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', backgroundColor: color.paper, paddingTop: insets.top }}>
        <TravelErrorState title={tr('buddyHost.couldntLoadYourApplication')} sub={tr('common.pleaseTryAgain')} onRetry={() => { void readMine(); }} />
        <TravelButton label={tr('common.back')} variant="ghost" onPress={() => router.back()} />
      </View>
    );
  }

  // Profile checklist gate — shown when user has existing profile fields that are still missing.
  // The user must complete each item before they can re-submit for review.
  if (showProfileChecklist) {
    const doneCount = profileChecklistItems.filter((i) => i.done).length;
    const totalCount = profileChecklistItems.length;
    const verificationItem = profileChecklistItems.find((i) => i.verificationRequired && !i.done);
    return (
      <View style={{ flex: 1, backgroundColor: color.paper }}>
        <View style={[hdr.wrap, { paddingTop: insets.top + space.sm }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} style={hdr.back} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <ArrowLeft size={20} color={color.ink} />
          </Pressable>
          <View style={{ flex: 1, alignItems: 'center' }}>
            <Text style={{ fontSize: 15, fontWeight: '700', color: color.ink }}>{tr('buddyHost.profileChecklist')}</Text>
          </View>
          <View style={{ width: 36 }} />
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: insets.bottom + 120 }}>
          <View style={{ marginTop: space.xl, marginBottom: space.lg }}>
            <Text style={{ fontSize: 22, fontWeight: '700', color: color.ink, marginBottom: space.xs }}>
              {tr('buddyHost.completeYourProfile')}
            </Text>
            <Text style={{ fontSize: 14, color: color.mute, lineHeight: 20 }}>
              {tr('buddyHost.allRequiredFieldsMustFilledBeforeCan')}
            </Text>
            <View style={{ marginTop: space.md, height: 6, backgroundColor: color.haze, borderRadius: 3, overflow: 'hidden' }}>
              <View style={{ width: `${(doneCount / Math.max(totalCount, 1)) * 100}%`, height: '100%', backgroundColor: color.signal, borderRadius: 3 }} />
            </View>
            <Text style={{ marginTop: space.xs, fontSize: 12, color: color.mute }}>{tr('buddyHost.ofComplete', { doneCount, totalCount })}</Text>
          </View>

          {verificationItem && (
            <View style={{ marginBottom: space.lg, padding: space.md, backgroundColor: '#FFF8E7', borderRadius: radius.md, borderWidth: 1, borderColor: '#F59E0B', flexDirection: 'row', gap: space.sm }}>
              <AlertCircle size={18} color="#D97706" style={{ marginTop: 2 }} />
              <Text style={{ flex: 1, fontSize: 13, color: '#92400E', lineHeight: 18 }}>
                {tr('buddyHost.pleaseContactSupportBeginVerification', { label: verificationItem.label })}
              </Text>
            </View>
          )}

          {profileChecklistItems.map((item) => (
            <Pressable
              key={item.key}
              onPress={() => {
                // Navigate to the relevant management screen for this item
                if (item.done) return;
                if (['services', 'pricing'].includes(item.key)) router.push('/(rent-a-buddy)/buddy-dashboard/packages' as any); // services screen doesn't exist (beta-audit fix)
                else if (item.key === 'availability') router.push('/(rent-a-buddy)/buddy-dashboard/availability' as any);
                else router.push('/(rent-a-buddy)/buddy-dashboard' as any);
              }}
              style={{
                flexDirection: 'row', alignItems: 'center', gap: space.md,
                paddingVertical: space.sm, paddingHorizontal: space.md,
                backgroundColor: item.done ? color.paperRaised : color.paper,
                borderRadius: radius.md, marginBottom: space.xs,
                borderWidth: 1, borderColor: item.done ? color.haze : color.signal + '33',
                opacity: item.done ? 0.7 : 1,
              }}
              disabled={item.done}
            >
              {item.done ? (
                <CheckCircle size={20} color={color.signal} />
              ) : (
                <Circle size={20} color={color.mute} />
              )}
              <Text style={{ flex: 1, fontSize: 14, color: item.done ? color.mute : color.ink, textDecorationLine: item.done ? 'line-through' : 'none' }}>
                {item.label}
              </Text>
              {!item.done && !item.verificationRequired && (
                <ArrowRight size={14} color={color.mute} />
              )}
            </Pressable>
          ))}
        </ScrollView>
        <View style={{ position: 'absolute', bottom: 0, left: 0, right: 0, paddingHorizontal: space.lg, paddingBottom: insets.bottom + space.md, paddingTop: space.md, backgroundColor: color.paper }}>
          <Pressable
            onPress={profileComplete && !submitting ? handleProfileSubmit : undefined}
            style={[
              {
                borderRadius: radius.md,
                paddingVertical: 14,
                alignItems: 'center' as const,
                justifyContent: 'center' as const,
              },
              profileComplete && !submitting
                ? { backgroundColor: color.signal }
                : { backgroundColor: color.haze },
            ]}
            accessibilityRole="button"
            accessibilityState={{ disabled: !profileComplete || submitting }}
          >
            {submitting ? (
              <ActivityIndicator size="small" color={color.paper} />
            ) : (
              <Text style={{ color: profileComplete ? color.onInk : color.mute, fontWeight: '700', fontSize: 15 }}>
                {profileComplete ? tr('buddyHost.submitForReview') : tr('buddyHost.completeAllItemsSubmit')}
              </Text>
            )}
          </Pressable>
        </View>
      </View>
    );
  }

  if (showTraining) {
    const completed = trainingItems.filter((i) => i.completed).length;
    const total = trainingItems.length || 10;
    return (
      <View style={{ flex: 1, backgroundColor: color.paper }}>
        <View style={[hdr.wrap, { paddingTop: insets.top + space.sm }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} style={hdr.back} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <ArrowLeft size={20} color={color.ink} />
          </Pressable>
          <View style={{ flex: 1, alignItems: 'center' }}>
            <BookOpen size={20} color={color.signal} />
          </View>
          <View style={{ width: 36 }} />
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: insets.bottom + 120 }}>
          <View style={{ marginTop: space.xl, marginBottom: space.lg }}>
            <Text style={{ fontSize: 22, fontWeight: '700', color: color.ink, marginBottom: space.xs }}>
              {tr('buddyHost.completeYourTrainingFirst')}
            </Text>
            <Text style={{ fontSize: 14, color: color.mute, lineHeight: 20 }}>
              {tr('buddyHost.beforeApplyingBecomeBuddyMustReadConfirm')}
            </Text>
            <View style={{ marginTop: space.md, height: 6, backgroundColor: color.haze, borderRadius: 3, overflow: 'hidden' }}>
              <View style={{ width: `${(completed / total) * 100}%`, height: '100%', backgroundColor: color.signal, borderRadius: 3 }} />
            </View>
            <Text style={{ marginTop: space.xs, fontSize: 12, color: color.mute }}>{tr('buddyHost.ofConfirmed', { completed, total })}</Text>
          </View>

          {trainingItems.map((item) => (
            <Pressable
              key={item.key}
              onPress={() => !item.completed && handleCheckItem(item.key)}
              style={[
                trn.row,
                item.completed && trn.rowDone,
              ]}
              disabled={item.completed || checkingItem === item.key}
            >
              <View style={[trn.check, item.completed && trn.checkDone]}>
                {item.completed ? (
                  <Check size={14} color={color.onInk} />
                ) : checkingItem === item.key ? (
                  <ActivityIndicator size="small" color={color.signal} />
                ) : null}
              </View>
              <Text style={[trn.label, item.completed && trn.labelDone]}>{item.label}</Text>
            </Pressable>
          ))}

          {trainingItems.length === 0 && (
            <Text style={{ color: color.mute, fontSize: 14, textAlign: 'center', marginTop: space.xl }}>
              {tr('buddyHost.noTrainingItemsFoundMayNotHave')}
            </Text>
          )}

          {completed === total && total > 0 && (
            <View style={{ marginTop: space.lg }}>
              <TravelButton
                label={tr('buddyHost.startApplication')}
                onPress={() => { setShowTraining(false); setTrainingComplete(true); }}
                variant="primary"
                full
              />
            </View>
          )}
        </ScrollView>
      </View>
    );
  }

  if (submitted) {
    return (
      <View style={[done.wrap, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={done.circle}>
          <Check size={32} color={color.onInk} />
        </View>
        <Stamp label={tr('buddyHost.applicationSent')} tone="deep" rotate={-2} />
        <Text style={done.title}>{tr('buddyHost.applicationSubmitted')}</Text>
        <Text style={done.sub}>
          {tr('buddyHost.ourTeamReviewsApplicationsWithin35')}
        </Text>
        <TravelButton
          label={tr('buddyHost.backToHome')}
          onPress={() => router.replace('/(tabs)/' as any)}
          variant="primary"
          full
        />
      </View>
    );
  }

  return (
    <KeyboardSafeScrollView style={{ backgroundColor: color.paper }}>
      {/* Header */}
      <View style={[hdr.wrap, { paddingTop: insets.top + space.sm }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')}
          onPress={() => step === 1 ? router.back() : setStep((s) => s - 1)}
          style={hdr.back}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <ProgressBar step={step} />
      </View>

      <FormScrollView
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: insets.bottom + 120 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* STEP 1 — Identity */}
        {step === 1 && (
          <View>
            <StepHeader step={1} title={tr('buddyHost.aboutYou')} sub={tr('buddyHost.thisHowTravellersWillFind')} />
            <Field label={tr('buddyHost.displayName')} value={displayName} onChangeText={setDisplayName} placeholder={tr('buddyHost.eGMarcoFromBangkok')} />
            <Field label={tr('buddyHost.cityYouGuideIn')} value={city} onChangeText={setCity} placeholder={tr('buddyHost.eGBangkok')} />
            <Field label={tr('buddyHost.country')} value={country} onChangeText={setCountry} placeholder={tr('buddyHost.eGThailand')} optional />
            <Pressable style={ap.searchCityBtn} onPress={() => setCityPickerOpen(true)}>
              <Search size={13} color={color.signal} />
              <Text style={ap.searchCityText}>{tr('buddyHost.searchCityAutoFill')}</Text>
            </Pressable>
            <GlobalPlacePicker
              visible={cityPickerOpen}
              title={tr('buddyHost.cityYouGuideIn')}
              placeholder={tr('buddyHost.searchACity')}
              allowGPS={false}
              usedFor="buddy_service_city"
              onSelect={(place) => {
                if (place.city) setCity(place.city);
                else setCity(place.name);
                if (place.country) setCountry(countryName(place.country));
                setCityPickerOpen(false);
              }}
              onClose={() => setCityPickerOpen(false)}
            />

            <FieldLabel label={tr('buddyHost.languagesYouSpeak')} />
            {languages.map((l, i) => (
              <View key={i} style={lang.block}>
                <View style={lang.inputRow}>
                  <TextInput
                    style={[fi.input, { flex: 1 }]}
                    value={l.lang}
                    onChangeText={(v) => {
                      const next = [...languages];
                      next[i] = { ...next[i], lang: v };
                      setLanguages(next);
                    }}
                    placeholder={tr('buddyHost.language')}
                    placeholderTextColor={color.mute}
                  />
                  {languages.length > 1 && (
                    <Pressable accessibilityRole="button" accessibilityLabel={l.lang ? tr('circle.remove', { name: l.lang }) : tr('buddyHost.removeThisLanguage')}
                      onPress={() => setLanguages((prev) => prev.filter((_, j) => j !== i))}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      style={{ marginStart: space.sm }}
                    >
                      <X size={16} color={color.mute} />
                    </Pressable>
                  )}
                </View>
                <View style={lang.chipRow}>
                  {FLUENCY.map((f) => (
                    <TravelChip
                      key={f}
                      label={f}
                      active={l.fluency === f}
                      onPress={() => {
                        const next = [...languages];
                        next[i] = { ...next[i], fluency: f };
                        setLanguages(next);
                      }}
                    />
                  ))}
                </View>
              </View>
            ))}
            <Pressable style={addBtn.row} onPress={() => setLanguages((prev) => [...prev, { lang: '', fluency: PROFICIENT }])}>
              <Plus size={14} color={color.signal} />
              <Text style={addBtn.text}>{tr('buddyHost.addAnotherLanguage')}</Text>
            </Pressable>
          </View>
        )}

        {/* STEP 2 — Categories */}
        {step === 2 && (
          <View>
            <StepHeader step={2} title={tr('buddyHost.whatDoYouOffer')} sub={tr('buddyHost.selectAllApplyLayoverSpecialistsNeed')} />
            <View style={grid.wrap}>
              {ALL_CATEGORIES.map((c) => (
                <Pressable
                  key={c.value}
                  onPress={() => toggleCategory(c.value)}
                  style={[grid.card, categories.includes(c.value) && grid.cardActive]}
                >
                  <Text style={grid.emoji}>{c.emoji}</Text>
                  <Text style={[grid.label, categories.includes(c.value) && grid.labelActive]}>{c.label}</Text>
                  {categories.includes(c.value) && (
                    <View style={grid.checkWrap}>
                      <Check size={12} color={color.onInk} />
                    </View>
                  )}
                </Pressable>
              ))}
            </View>
            {categories.length === 0 && (
              <Text style={hint.text}>{tr('buddyHost.selectLeastOneCategoryContinue')}</Text>
            )}
          </View>
        )}

        {/* STEP 3 — Bio + photos */}
        {step === 3 && (
          <View>
            <StepHeader step={3} title={tr('buddyHost.yourBioPhotos')} sub={tr('buddyHost.tellTravellersWhoWhatMakesToursSpecial')} />
            <FieldLabel label={tr('buddyHost.bio')} />
            <TextInput
              style={[fi.input, fi.multiline, { marginBottom: space.lg }]}
              value={bio}
              onChangeText={setBio}
              placeholder={tr('buddyHost.iveLivedBangkok10YearsLoveShowing')}
              placeholderTextColor={color.mute}
              multiline
              maxLength={600}
            />
            <Text style={hint.text}>{tr('buddyHost.n600CharactersMinimum30', { count: bio.length })}</Text>

            <FieldLabel label={tr('buddyHost.profilePhotos')} optional />
            <Text style={hint.text}>{tr('buddyHost.uploadUp3PhotosShowingCity')}</Text>
            <MediaPickerButton composer={photoComposer} />
            {photoComposer.items.length > 0 && (
              <MediaAttachmentTray composer={photoComposer} />
            )}
          </View>
        )}

        {/* STEP 4 — Rates */}
        {step === 4 && (
          <View>
            <StepHeader step={4} title={tr('buddyHost.yourRates')} sub={tr('buddyHost.setHourlyRateCanCreatePackagesAfter')} />
            <Field
              label={tr('buddyHost.hourlyRateUsd')}
              value={hourlyRate}
              onChangeText={setHourlyRate}
              placeholder={tr('buddyHost.forExample', { value: 35 })}
              keyboardType="numeric"
              optional
            />
            <TravelCard style={{ padding: space.md, marginBottom: space.lg }}>
              <Text style={s.infoTitle}>{tr('buddyHost.pricingTips')}</Text>
              <Text style={s.infoBody}>
                {tr('buddyHost.newBuddiesPopularCitiesTypicallyStart')
}
              </Text>
            </TravelCard>
            <Field
              label={tr('buddyHost.whyDoWantBuddy')}
              value={motivation}
              onChangeText={setMotivation}
              placeholder={tr('buddyHost.shareWhatDrivesHelpTravellersExplore')}
              multiline
              optional
            />
          </View>
        )}

        {/* STEP 5 — Availability grid */}
        {step === 5 && (
          <View>
            <StepHeader step={5} title={tr('buddyHost.typicalAvailability')} sub={tr('buddyHost.tapSlotsMarkWhenYoureGenerallyAvailable')} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View>
                {/* Day headers */}
                <View style={avail.headerRow}>
                  <View style={avail.blockLabel} />
                  {inWeekOrder(DAYS, dayNumber).map((d) => (
                    <View key={d} style={avail.dayHeader}>
                      <Text style={avail.dayText}>{weekdayColumn(dayNumber(d), 3)}</Text>
                    </View>
                  ))}
                </View>
                {TIME_BLOCKS.map((block) => (
                  <View key={block} style={avail.row}>
                    <View style={avail.blockLabel}>
                      <Text style={avail.blockText}>{blockText(block)}</Text>
                    </View>
                    {inWeekOrder(DAYS, dayNumber).map((d) => {
                      const on = availability[d]?.[block] ?? false;
                      return (
                        <Pressable accessibilityRole="checkbox" accessibilityLabel={tr('buddyHost.dayAndBlock', { day: weekdayName(dayNumber(d)), block: blockText(block) })} accessibilityState={{ checked: on }}
                          key={d}
                          style={[avail.cell, on && avail.cellOn]}
                          onPress={() => toggleSlot(d, block)}
                        />
                      );
                    })}
                  </View>
                ))}
              </View>
            </ScrollView>
            <Text style={[hint.text, { marginTop: space.md }]}>
              {tr('buddyHost.tapCellsToggleGreenAvailableCanSet')}
            </Text>
          </View>
        )}

        {/* STEP 6 — Meetup zones */}
        {step === 6 && (
          <View>
            <StepHeader step={6} title={tr('buddyHost.preferredMeetupZones')} sub={tr('buddyHost.whereDoTypicallyMeetTravellersEG')} />
            {zones.map((z, i) => (
              <View key={i} style={lang.row}>
                <TextInput
                  style={[fi.input, { flex: 1 }]}
                  value={z}
                  onChangeText={(v) => {
                    const next = [...zones];
                    next[i] = v;
                    setZones(next);
                  }}
                  placeholder={tr('buddyHost.zone', { i: i + 1 })}
                  placeholderTextColor={color.mute}
                />
                {zones.length > 1 && (
                  <Pressable accessibilityRole="button" accessibilityLabel={z ? tr('circle.remove', { name: z }) : tr('buddyHost.removeZone', { i: i + 1 })}
                    onPress={() => setZones((prev) => prev.filter((_, j) => j !== i))}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <X size={16} color={color.mute} />
                  </Pressable>
                )}
              </View>
            ))}
            <Pressable style={addBtn.row} onPress={() => setZones((prev) => [...prev, ''])}>
              <Plus size={14} color={color.signal} />
              <Text style={addBtn.text}>{tr('buddyHost.addZone')}</Text>
            </Pressable>
          </View>
        )}

        {/* STEP 7 — Policy agreement */}
        {step === 7 && (
          <View>
            <StepHeader step={7} title={tr('buddyHost.safetyAgreement')} sub={tr('buddyHost.pleaseReadConfirmBothPoliciesBefore')} />

            <TravelCard style={{ padding: space.lg, marginBottom: space.lg }}>
              <Text style={s.policyTitle}>{tr('buddyHost.nonDatingNonAdultServicePolicy')}</Text>
              <Text style={s.policyBody}>
                {tr('buddyHost.rentBuddyStrictlyLocalGuideTravelCompanionship')



}
              </Text>
              <Pressable
                style={toggle.row}
                onPress={() => setAgreedPolicy((v) => !v)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: agreedPolicy }}
              >
                <View style={[toggle.box, agreedPolicy && toggle.boxOn]}>
                  {agreedPolicy && <Check size={12} color={color.onInk} />}
                </View>
                <Text style={toggle.label}>{tr('buddyHost.iAgreeNonDatingNonAdultService')}</Text>
              </Pressable>
            </TravelCard>

            <TravelCard style={{ padding: space.lg, marginBottom: space.lg }}>
              <Text style={s.policyTitle}>{tr('buddyHost.safetyCommunityGuidelines')}</Text>
              <Pressable accessibilityRole="link" onPress={() => router.push('/settings/community-guidelines')}>
                <Text style={s.policyBody}>{tr('buddyHost.readCommunityGuidelines')}</Text>
              </Pressable>
              <Text style={s.policyBody}>
                {tr('buddyHost.asBuddyAgreeRespondBookingRequestsWithin')




}
              </Text>
              <Pressable
                style={toggle.row}
                onPress={() => setAgreedSafety((v) => !v)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: agreedSafety }}
              >
                <View style={[toggle.box, agreedSafety && toggle.boxOn]}>
                  {agreedSafety && <Check size={12} color={color.onInk} />}
                </View>
                <Text style={toggle.label}>{tr('buddyHost.iAgreeSafetyCommunityGuidelines')}</Text>
              </Pressable>
            </TravelCard>
          </View>
        )}
      </FormScrollView>

      {/* Bottom nav */}
      <View style={[nav.wrap, { paddingBottom: insets.bottom + space.md }]}>
        {step < TOTAL_STEPS ? (
          <TravelButton
            label={tr('common.continue')}
            onPress={() => { if (!canAdvance()) return; setStep((s) => s + 1); }}
            variant={canAdvance() ? 'primary' : 'ghost'}
            full
            icon={<ArrowRight size={16} color={canAdvance() ? color.onInk : color.mute} />}
          />
        ) : (
          <TravelButton
            label={submitting ? tr('common.submitting') : tr('buddyHost.submitApplication')}
            onPress={handleSubmit}
            variant={canAdvance() ? 'primary' : 'ghost'}
            full
            icon={submitting ? <ActivityIndicator size="small" color={color.onInk} /> : <Check size={16} color={canAdvance() ? color.onInk : color.mute} />}
          />
        )}
        {!canAdvance() && step === 1 && (
          <Text style={nav.hint}>{tr('buddyHost.fillNameCityLeastOneLanguageContinue')}</Text>
        )}
        {!canAdvance() && step === 2 && (
          <Text style={nav.hint}>{tr('buddyHost.selectLeastOneCategory')}</Text>
        )}
        {!canAdvance() && step === 3 && (
          <Text style={nav.hint}>{tr('buddyHost.bioMustLeast30Characters')}</Text>
        )}
        {!canAdvance() && step === 4 && (
          <Text style={nav.hint}>{tr('buddyHost.enterRateAsAmount', { amount: asTyped('35.50', 2) })}</Text>
        )}
        {!canAdvance() && step === 7 && (
          <Text style={nav.hint}>{tr('buddyHost.acceptBothPoliciesSubmit')}</Text>
        )}
      </View>
    </KeyboardSafeScrollView>
  );
}

const pb = StyleSheet.create({
  wrap: { flexDirection: 'row', flex: 1, gap: 4, marginStart: space.md },
  seg: { flex: 1, height: 4, borderRadius: 2 },
  done: { backgroundColor: color.signal },
  active: { backgroundColor: color.signal, opacity: 0.5 },
  todo: { backgroundColor: color.haze },
});

const hdr = StyleSheet.create({
  wrap: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: space.lg, paddingBottom: space.md,
    borderBottomWidth: 1, borderBottomColor: color.haze,
    backgroundColor: color.paper,
  },
  back: {},
});

const sh = StyleSheet.create({
  wrap: { marginTop: space.xl, marginBottom: space.xl },
  step: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.deep, letterSpacing: 2, marginBottom: space.xs },
  title: { ...t.heading, color: color.ink, marginBottom: space.xs },
  sub: { ...t.body, color: color.mute },
});

const fl = StyleSheet.create({
  label: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  opt: { ...t.small, color: color.mute },
});

const fi = StyleSheet.create({
  input: {
    borderWidth: 1.5, borderColor: color.haze, borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: space.md,
    ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, backgroundColor: color.paperRaised,
  },
  multiline: { height: 120, textAlignVertical: 'top' },
});

const lang = StyleSheet.create({
  block: { marginBottom: space.sm },
  inputRow: { flexDirection: 'row', alignItems: 'center' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.sm },
});

const addBtn = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: space.xs, marginBottom: space.lg },
  text: { ...t.small, color: color.signal, fontWeight: '700', flexShrink: 1 },
});

const grid = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.md },
  card: {
    width: '47%', borderRadius: radius.md, borderWidth: 1.5,
    borderColor: color.haze, padding: space.md, gap: 4,
    backgroundColor: color.paperRaised, position: 'relative',
  },
  cardActive: { borderColor: color.signal, backgroundColor: '#FFF3F0' },
  emoji: { fontSize: 22 },
  label: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  labelActive: { color: color.signal },
  checkWrap: {
    position: 'absolute', top: 8, end: 8,
    width: icon.s20, height: icon.s20, borderRadius: icon.s20 / 2,
    backgroundColor: color.signal, alignItems: 'center', justifyContent: 'center',
  },
});

const avail = StyleSheet.create({
  headerRow: { flexDirection: 'row', marginBottom: 2 },
  row: { flexDirection: 'row', marginBottom: 2 },
  blockLabel: {
    width: 80, paddingEnd: space.sm, justifyContent: 'center',
  },
  blockText: { fontFamily: 'Courier', fontSize: 9, color: color.mute, lineHeight: 13 },
  dayHeader: { width: 44, alignItems: 'center', paddingBottom: 4 },
  dayText: { ...t.stamp, color: color.mute },
  cell: {
    width: 44, height: 44, borderRadius: radius.sm,
    borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paperRaised, margin: 1,
  },
  cellOn: { backgroundColor: '#E8F5EE', borderColor: color.success },
});

const photos = StyleSheet.create({
  row: { flexDirection: 'row', gap: space.md, marginBottom: space.lg },
  slot: {
    flex: 1, aspectRatio: aspect.square, borderRadius: radius.md,
    borderWidth: 1.5, borderStyle: 'dashed', borderColor: color.haze,
    alignItems: 'center', justifyContent: 'center', gap: 6,
    backgroundColor: color.paperRaised,
  },
  slotText: { ...t.small, color: color.mute },
});

const hint = StyleSheet.create({
  text: { ...t.small, color: color.mute, lineHeight: 17 },
});

const toggle = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, marginTop: space.lg },
  box: {
    width: 22, height: 22, borderRadius: 4, borderWidth: 1.5,
    borderColor: color.haze, alignItems: 'center', justifyContent: 'center',
    backgroundColor: color.paperRaised, marginTop: 1,
  },
  boxOn: { backgroundColor: color.signal, borderColor: color.signal },
  label: { ...t.small, color: color.ink, flex: 1, lineHeight: 18 },
});

const nav = StyleSheet.create({
  wrap: {
    paddingHorizontal: space.lg, paddingTop: space.md,
    borderTopWidth: 1, borderTopColor: color.haze,
    backgroundColor: color.paper, gap: space.sm,
  },
  hint: { ...t.small, color: color.mute, textAlign: 'center' },
});

const done = StyleSheet.create({
  wrap: {
    flex: 1, backgroundColor: color.paper,
    alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: space.xl, gap: space.lg,
  },
  circle: {
    width: avatar.s64, height: avatar.s64, borderRadius: avatar.s64 / 2,
    backgroundColor: color.success, alignItems: 'center', justifyContent: 'center',
    marginBottom: space.sm,
  },
  title: { ...t.heading, color: color.ink, textAlign: 'center' },
  sub: { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 22 },
});

const ap = StyleSheet.create({
  searchCityBtn:  { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingVertical: space.sm, marginTop: -space.sm },
  searchCityText: { ...t.small, color: color.signal, fontWeight: '600', flexShrink: 1 },
});

const s = StyleSheet.create({
  infoTitle: { ...t.bodyStrong, color: color.ink, marginBottom: space.xs },
  infoBody: { ...t.small, color: color.mute, lineHeight: 18 },
  policyTitle: { ...t.bodyStrong, color: color.ink, marginBottom: space.sm },
  policyBody: { ...t.small, color: color.mute, lineHeight: 18 },
});

const trn = StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'flex-start',
    paddingVertical: space.sm, paddingHorizontal: space.md,
    marginBottom: space.xs, backgroundColor: color.haze,
    borderRadius: radius.md, gap: space.sm,
  },
  rowDone: { backgroundColor: `${color.signal}15` },
  check: {
    width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2,
    borderWidth: 2, borderColor: color.haze,
    alignItems: 'center', justifyContent: 'center',
    flexShrink: 0, marginTop: 1,
  },
  checkDone: { backgroundColor: color.signal, borderColor: color.signal },
  label: { ...t.body, color: color.ink, flex: 1, lineHeight: 20 },
  labelDone: { color: color.mute, textDecorationLine: 'line-through' },
});

/** A day of the grid as a weekday number, 0 for Sunday. The grid keeps its English names: they are what is sent. */
const dayNumber = (day: string) => (DAYS.indexOf(day) + 1) % 7;
const BLOCK_HOURS = [[6, 12], [12, 18], [18, 22], [22, 2]];
function blockText(block: string): string {
  const i = TIME_BLOCKS.indexOf(block), [from, to] = BLOCK_HOURS[i];
  return `${[tr('buddyHost.morning'), tr('buddyHost.afternoon'), tr('buddyHost.evening'), tr('buddyHost.lateNight')][i]}\n${formatHours(block.split('\n')[1], from, to)}`;
}
