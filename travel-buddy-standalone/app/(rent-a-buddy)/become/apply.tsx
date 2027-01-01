import React, { useState, useEffect, useRef } from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet, Alert } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlertCircle, ArrowRight, Check, Lightbulb, Plus } from 'lucide-react-native';
import { GlobalPlacePicker } from '../../../src/components/selectors/GlobalPlacePicker';
import { MediaPickerButton } from '../../../src/components/ui/MediaPickerButton';
import { MediaAttachmentTray } from '../../../src/components/ui/MediaAttachmentTray';
import { TiltHeading } from '../../../src/components/ui/TiltHeading.tsx';
import { brand } from '../../../src/theme/brand.ts';
import { avatar, dot } from '../../../src/theme/tokens.ts';
import { SettingsButton, TextField, useUnsavedGuard } from '../../../src/components/settings/SettingsUI.tsx';
import { Choices, CityField, DoneScene, DoneWords, FootButton, FormPage } from '../../../src/components/rentabuddy/BookingForm.tsx';
import { Big, PAD, Words, column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { AgreeRow, Ask, AskLabel, ListField, ServiceTile, StepLine, WeekGrid } from '../../../src/components/buddyWork/WorkForm.tsx';
import { Slab, QUIET, WorkLoading } from '../../../src/components/buddyWork/WorkKit.tsx';
import { useMediaComposer } from '../../../src/hooks/useMediaComposer';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyCategory, TrainingItem, ChecklistItem } from '../../../src/services/rentABuddy';
import { bookingRefusalAction, changeNotice, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors'; import { isTemporaryFailure } from '../../../src/lib/refreshFailure'; import { typedNumber } from '../../../src/lib/typedNumber.ts'; import { describeGateRefusal } from '../../../src/services/rentABuddyGates'; import { answerWithin, UPLOAD_ANSWER_MS } from '../../../src/lib/answerWithin'; import { TravelErrorState } from '../../../src/components/primitives';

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
    ? [{ text: 'Not now', style: 'cancel' as const },
       { text: VERIFY_ACTION.label, onPress: () => router.push(VERIFY_ACTION.route as never) }]
    : [{ text: 'OK' }]);

const ALL_CATEGORIES: { value: BuddyCategory; label: string }[] = [
  { value: 'arrival', label: 'Arrival Support' }, { value: 'layover', label: 'Layover Specialist' },
  { value: 'city', label: 'City Tours' },
  { value: 'nightlife', label: 'Nightlife' },
  { value: 'food', label: 'Food & Markets' },
  { value: 'content', label: 'Content & Photo' },
  { value: 'nature', label: 'Nature & Adventure' },
  { value: 'culture', label: 'Culture & Arts' },
  { value: 'shopping', label: 'Shopping' },
  { value: 'language', label: 'Language Help' },
  { value: 'wellness', label: 'Wellness' },
  { value: 'adventure', label: 'Adventure' },
  { value: 'other', label: 'Other' },
];

const FLUENCY = ['Conversational', 'Proficient', 'Native / Fluent'];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// Applications are stored with these words as they stand. What is drawn is made of them.
const TIME_BLOCKS = ['Morning\n6am–12pm', 'Afternoon\n12pm–6pm', 'Evening\n6pm–10pm', 'Late Night\n10pm–2am'];
const PARTS = TIME_BLOCKS.map((block) => { const [label = '', hours = ''] = block.split('\n'); return { key: block, label, hours }; });

/** The application asks one thing at a time, in this order. */
const QUESTIONS = ['name', 'city', 'languages', 'categories', 'bio', 'photos', 'rate', 'motivation', 'availability', 'zones', 'policy', 'safety'] as const;
const TOTAL_STEPS = QUESTIONS.length;

/** The question on the page. Its last word hangs. */
function Asked({ lead, accent, sub }: { lead: string; accent: string; sub?: string }) {
  return (
    <View style={s.asked}>
      <TiltHeading lead={lead} accent={accent} size={42} accentColor={brand.strong} />
      {sub ? <Text style={s.sub}>{sub}</Text> : null}
    </View>
  );
}

/** What stands between somebody and the application: read, tick, go on. No play here. */
function GatePage({ title, heading, sub, done, of, word, children, foot }: React.PropsWithChildren<{ title: string; heading: string; sub: string; done: number; of: number; word: string; foot?: React.ReactNode }>) {
  const { bottom } = useSafeAreaInsets();
  return (
    <View style={s.page}>
      <BuddyPageHeader inColumn quiet title={title} onBack={() => returnToPreviousScreen('/(rent-a-buddy)/become')} />
      <ScrollView contentContainerStyle={[column, s.gate, { paddingBottom: (foot ? 0 : bottom) + 36 }]}>
        <Big accessibilityRole="header" most={42} inset={2 * PAD} style={{ color: brand.ink }}>{heading}</Big>
        <Words>{sub}</Words>
        <StepLine step={done} of={of} label={`${done} of ${of} ${word}`} />
        <View style={{ gap: 8, marginTop: 8 }}>{children}</View>
      </ScrollView>
      {foot ? <View style={[s.gateFoot, { paddingBottom: bottom + 12 }]}><View style={[column, { paddingHorizontal: PAD }]}>{foot}</View></View> : null}
    </View>
  );
}

export default function ApplyToBeBuddy() {
  const [step, setStep] = useState(1), asked = QUESTIONS[step - 1]!;
  const [submitting, setSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const [submitted, setSubmitted] = useState(false);
  // Back in the header goes one question back, and out of the page from the first one. The swipe and Android's back
  // button leave from every question. Once a question was answered and left behind, all of them ask first.
  const [begun, setBegun] = useState(false);
  useUnsavedGuard(begun && !submitted);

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
        if (prefillCountry) setCountry(prefillCountry);

        const prefillCategories =
          (profile?.categories?.length ? profile.categories : application?.categories) ?? [];
        if (prefillCategories.length) setCategories(prefillCategories as BuddyCategory[]);

        const prefillRate = profile?.hourlyRateUsd ?? application?.hourlyRateUsd ?? null;
        if (prefillRate !== null) setHourlyRate(String(prefillRate));

        const prefillMotivation = application?.motivation || '';
        if (prefillMotivation) setMotivation(prefillMotivation);

        const prefillLangs =
          (profile?.languages?.length ? profile.languages : application?.languages) ?? [];
        if (prefillLangs.length) {
          setLanguages(prefillLangs.map((lang) => ({ lang, fluency: 'Proficient' })));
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
        Alert.alert(...changeNotice(res, 'Could not save', 'Please try again.', REPEAT_IS_SAFE));
      }
    } finally {
      checkingLockRef.current.delete(key);
      setCheckingItem(null);
    }
  }

  // Name, city, languages
  const [displayName, setDisplayName] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('');
  const [cityPickerOpen, setCityPickerOpen] = useState(false);
  const [languages, setLanguages] = useState<{ lang: string; fluency: string }[]>([
    { lang: '', fluency: 'Proficient' },
  ]);

  // What is offered
  const [categories, setCategories] = useState<BuddyCategory[]>([]);

  // Bio and photos
  const [bio, setBio] = useState('');
  const photoComposer = useMediaComposer('buddyApplication');

  // Rate, and why
  const [hourlyRate, setHourlyRate] = useState('');
  const [motivation, setMotivation] = useState('');

  // Weekly grid: day x time block
  const [availability, setAvailability] = useState<Record<string, Record<string, boolean>>>({});

  // Meetup zones
  const [zones, setZones] = useState<string[]>(['']);

  // Both policies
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
    if (asked === 'name') return displayName.trim().length > 0;
    if (asked === 'city') return city.trim().length > 0;
    if (asked === 'languages') return languages.some((l) => l.lang.trim().length > 0);
    if (asked === 'categories') return categories.length > 0;
    if (asked === 'bio') return bio.trim().length >= 30;
    if (asked === 'rate') return !hourlyRate.trim() || typedNumber(hourlyRate) !== null;
    if (asked === 'policy') return agreedPolicy;
    if (asked === 'safety') return agreedSafety && agreedPolicy;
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
        const launch = await rentABuddy.getLaunchStatus(city);
        const statusData = launch.ok ? launch.data : null;
        if (statusData && !statusData.applicationsOpen) {
          const msg = statusData.status === 'waitlist_only'
            ? `Buddy applications for ${city} aren't open yet. You can join the waitlist to be notified when they open.`
            : statusData.status === 'disabled'
            ? `Rent a Buddy is not available in ${city} yet. Check back soon!`
            : `Buddy applications for ${city} are currently paused. Please try again later.`;
          Alert.alert('Applications Not Open', msg);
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
            'Some photos failed to upload',
            `${failedPhotoCount} photo${failedPhotoCount > 1 ? 's' : ''} couldn't be uploaded. You can go back and retry, or continue your application without them.`,
            [
              { text: 'Go back and retry', style: 'cancel', onPress: () => resolve(false) },
              { text: 'Continue without photos', onPress: () => resolve(true) },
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
        city,
        country: country || undefined,
        categories,
        languages: languages.filter((l) => l.lang.trim()).map((l) => l.lang.trim()),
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
          'Verification Required',
          'ID verification is required before your nightlife buddy profile can be submitted for review.',
          verifyButtons(),
        );
      } else if (result.error === 'incomplete_profile') {
        const missing: string[] = (result as any).missing ?? [];
        const fieldNames: Record<string, string> = {
          display_name: 'Display name',
          bio: 'Bio (min 30 characters)',
          photo: 'Profile photo',
          categories: 'Categories',
          services: 'Service offerings',
          areas: 'Meetup areas',
          languages: 'Languages',
          pricing: 'Hourly rate',
          availability: 'Weekly availability',
          policy_accepted: 'Buddy policy acceptance',
          safety_acknowledged: 'Safety guidelines confirmation',
          boundaries_acknowledged: 'Conduct & boundaries confirmation',
        };
        const labels = missing.map((k) => fieldNames[k] ?? k).join('\n• ');
        Alert.alert('Profile Incomplete', `Please complete the following before submitting:\n\n• ${labels}`);
      } else {
        Alert.alert(...changeNotice(result, 'Could not submit', 'Please try again.', REPEAT_IS_SAFE));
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
          'Verification Required',
          `ID verification is required by your category policy before submitting for review.\n\nCurrent status: ${vr.verification_status ?? 'unverified'}.`,
          verifyButtons(),
        );
      } else if (result.error === 'incomplete_profile') {
        const ip = result as Extract<rentABuddy.ProfileSubmitResult, { error: 'incomplete_profile' }>;
        const fieldNames: Record<string, string> = {
          display_name: 'Display name',
          bio: 'Bio (min 30 characters)',
          photo: 'Profile photo',
          categories: 'Categories',
          services: 'Service offerings',
          areas: 'Meetup areas',
          languages: 'Languages',
          pricing: 'Hourly rate',
          availability: 'Weekly availability',
          policy_accepted: 'Buddy policy acceptance',
          safety_acknowledged: 'Safety guidelines confirmation',
          boundaries_acknowledged: 'Conduct & boundaries confirmation',
        };
        const labels = (ip.missing ?? []).map((k) => fieldNames[k] ?? k).join('\n• ');
        Alert.alert('Profile Incomplete', `Please complete the following before submitting:\n\n• ${labels}`);
      } else {
        Alert.alert(...changeNotice(result, 'Could not submit', 'Please try again.', REPEAT_IS_SAFE));
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (trainingLoading) {
    return (
      <View style={[s.page, s.middle]}>
        <WorkLoading label="Checking your profile…" tall={0} rows={3} />
        <View style={[column, { paddingHorizontal: PAD }]}><SettingsButton label="Back" onPress={() => returnToPreviousScreen('/(rent-a-buddy)/become')} /></View>
      </View>
    );
  }

  if (notRead) {
    return (
      <View style={[s.page, s.middle]}>
        <TravelErrorState title="Couldn't load your application" sub="Please try again." onRetry={() => { void readMine(); }} />
        <View style={[column, { paddingHorizontal: PAD }]}><SettingsButton label="Back" onPress={() => returnToPreviousScreen('/(rent-a-buddy)/become')} /></View>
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
      <GatePage title="Profile Checklist" heading="Complete your profile" done={doneCount} of={totalCount} word="complete"
        sub="All required fields must be filled in before you can submit your profile for review. Tap each item to complete it."
        foot={<FootButton label={profileComplete ? 'Submit for Review' : 'Complete all items to submit'} ready={profileComplete && !submitting} busy={submitting} onPress={handleProfileSubmit} />}>
        {verificationItem && (
          <View style={s.notice}>
            <AlertCircle size={23} strokeWidth={2.2} color={brand.ink} />
            <Text style={s.noticeText}>{verificationItem.label}. Please contact support to begin the verification process.</Text>
          </View>
        )}
        {profileChecklistItems.map((item) => (
          <Pressable accessibilityRole="button" accessibilityLabel={`${item.label}, ${item.done ? 'done' : 'not done yet'}`}
            accessibilityState={{ disabled: item.done }}
            key={item.key}
            onPress={() => {
              // Navigate to the relevant management screen for this item
              if (item.done) return;
              if (['services', 'pricing'].includes(item.key)) router.push('/(rent-a-buddy)/buddy-dashboard/packages' as any); // services screen doesn't exist (beta-audit fix)
              else if (item.key === 'availability') router.push('/(rent-a-buddy)/buddy-dashboard/availability' as any);
              else router.push('/(rent-a-buddy)/buddy-dashboard' as any);
            }}
            style={({ pressed }) => [s.item, !item.done && s.itemOpen, pressed && s.pressed]}
            disabled={item.done}
          >
            <View style={[s.itemMark, item.done && s.itemMarkOn]}>{item.done ? <Check size={16} strokeWidth={3.2} color={brand.ink} /> : null}</View>
            <Text style={[s.itemText, item.done && s.itemDone]}>{item.label}</Text>
            {!item.done && !item.verificationRequired && <ArrowRight size={21} strokeWidth={2.3} color={brand.ink} />}
          </Pressable>
        ))}
      </GatePage>
    );
  }

  if (showTraining) {
    const completed = trainingItems.filter((i) => i.completed).length;
    const total = trainingItems.length || 10;
    return (
      <GatePage title="Training" heading="Complete your training first" done={completed} of={total} word="confirmed"
        sub="Before applying to become a Buddy, you must read and confirm all 10 training items. They are the safety and conduct rules for every Buddy."
        foot={completed === total && total > 0 ? <FootButton label="Start application" ready onPress={() => { setShowTraining(false); setTrainingComplete(true); }} /> : undefined}>
        {trainingItems.map((item) => (
          <AgreeRow key={item.key} onPanel={false} on={item.completed} busy={checkingItem === item.key}
            disabled={item.completed || checkingItem === item.key} onPress={() => { if (!item.completed) void handleCheckItem(item.key); }}>
            {item.label}
          </AgreeRow>
        ))}
        {trainingItems.length === 0 && (
          <Words as="quiet">
            No training items found. You may not have submitted an application yet. Complete training after submitting your first draft.
          </Words>
        )}
      </GatePage>
    );
  }

  if (submitted) {
    return (
      <DoneScene city={city} scene="friends" mark="Application sent" headline="Application submitted!" action="Back to home" onAction={() => router.replace('/(tabs)/' as any)}>
        <DoneWords>
          Our team reviews applications within 3 to 5 business days. We'll notify you when your Buddy profile is activated.
        </DoneWords>
      </DoneScene>
    );
  }

  const ready = canAdvance();
  const missing: Partial<Record<typeof asked, string>> = {
    name: 'Fill in your name to continue.',
    city: 'Fill in your city to continue.',
    languages: 'Fill in at least one language to continue.',
    categories: 'Select at least one category.',
    bio: 'Bio must be at least 30 characters.',
    rate: 'Enter your rate as an amount, for example 35 or 35.50.',
    policy: 'Accept this policy to continue.',
    safety: 'Accept both policies to submit.',
  };

  return (
    <FormPage
      key={asked}
      header={(
        <>
          <BuddyPageHeader inColumn quiet title="Buddy application" onBack={() => step === 1 ? returnToPreviousScreen('/(rent-a-buddy)/become') : setStep((n) => n - 1)} />
          <View style={[column, s.line]}><StepLine step={step} of={TOTAL_STEPS} label={`${step} of ${TOTAL_STEPS}`} /></View>
        </>
      )}
      foot={(
        <>
          {!ready && missing[asked] ? <Text accessibilityLiveRegion="polite" style={s.missing}>{missing[asked]}</Text> : null}
          {step < TOTAL_STEPS ? (
            <FootButton label="Continue" ready={ready} onPress={() => { if (!canAdvance()) return; setBegun(true); setStep((n) => n + 1); }} />
          ) : (
            <FootButton label={submitting ? 'Submitting…' : 'Submit application'} ready={ready && !submitting} busy={submitting} onPress={handleSubmit} />
          )}
        </>
      )}
    >
      {asked === 'name' && (
        <>
          <Asked lead="What is your" accent="name?" sub="This is how travelers will find you." />
          <Ask label="Display name" value={displayName} onChangeText={setDisplayName} placeholder="e.g. Marco from Bangkok" autoCapitalize="none" />
        </>
      )}

      {asked === 'city' && (
        <>
          <Asked lead="Where do you" accent="guide?" />
          <CityField city={city} empty="Search city & auto-fill" onPress={() => setCityPickerOpen(true)} />
          <Ask label="City you guide in" value={city} onChangeText={setCity} placeholder="e.g. Bangkok" autoCapitalize="none" />
          <Ask label="Country" value={country} onChangeText={setCountry} placeholder="e.g. Thailand" autoCapitalize="none" optional />
          <GlobalPlacePicker
            visible={cityPickerOpen}
            title="City you guide in"
            placeholder="Search a city…"
            allowGPS={false}
            usedFor="buddy_service_city"
            onSelect={(place) => {
              if (place.city) setCity(place.city);
              else setCity(place.name);
              if (place.country) setCountry(place.country);
              setCityPickerOpen(false);
            }}
            onClose={() => setCityPickerOpen(false)}
          />
        </>
      )}

      {asked === 'languages' && (
        <>
          <Asked lead="Which languages do you" accent="speak?" />
          {languages.map((l, i) => (
            <Slab key={i}>
              <ListField
                value={l.lang}
                onChangeText={(v) => {
                  const next = [...languages];
                  next[i] = { ...next[i], lang: v };
                  setLanguages(next);
                }}
                placeholder="Language" accessibilityLabel={`Language ${i + 1}`}
                remove={languages.length > 1 ? `Remove ${l.lang.trim() || 'this language'}` : null}
                onRemove={() => setLanguages((prev) => prev.filter((_, j) => j !== i))}
              />
              <Choices paper options={FLUENCY.map((f) => ({ key: f, label: f }))} chosen={l.fluency}
                onPick={(f) => {
                  const next = [...languages];
                  next[i] = { ...next[i], fluency: f };
                  setLanguages(next);
                }} />
            </Slab>
          ))}
          <SettingsButton icon={Plus} label="Add another language" onPress={() => setLanguages((prev) => [...prev, { lang: '', fluency: 'Proficient' }])} />
        </>
      )}

      {asked === 'categories' && (
        <>
          <Asked lead="What do you" accent="offer?" sub="Select all that apply. Layover specialists need live identity verification and verified payout setup." />
          <View style={s.tiles}>
            {ALL_CATEGORIES.map((c) => <ServiceTile key={c.value} service={c.value} label={c.label} on={categories.includes(c.value)} onPress={() => toggleCategory(c.value)} />)}
          </View>
        </>
      )}

      {asked === 'bio' && (
        <>
          <Asked lead="Who are" accent="you?" sub="Tell travelers who you are and what makes your tours special." />
          <View style={{ gap: 8 }}>
            <AskLabel>Bio</AskLabel>
            <TextField
              style={s.tall}
              value={bio}
              onChangeText={setBio}
              accessibilityLabel="Bio" placeholder="I've lived in Bangkok for 10 years and love showing travelers the hidden side of the city: street food, temples off the tourist trail, and local markets most guides miss..."
              multiline
              maxLength={600}
            />
            <Text style={s.hint}>{bio.length}/600 characters (minimum 30)</Text>
          </View>
        </>
      )}

      {asked === 'photos' && (
        <>
          <Asked lead="Show yourself in your" accent="city" sub="Upload up to 3 photos showing you in your city." />
          <View style={{ gap: 14 }}>
            <AskLabel optional>Profile photos</AskLabel>
            <MediaPickerButton composer={photoComposer} variant="area" label="Add a photo" />
            {photoComposer.items.length > 0 && (
              <MediaAttachmentTray composer={photoComposer} />
            )}
          </View>
        </>
      )}

      {asked === 'rate' && (
        <>
          <Asked lead="What is your" accent="rate?" sub="Set your hourly rate. You can create packages after approval." />
          <Ask
            label="Hourly rate (USD)"
            value={hourlyRate}
            onChangeText={setHourlyRate}
            placeholder="e.g. 35"
            keyboardType="numeric" autoCapitalize="none"
            optional
            style={s.rate}
          />
          <Slab title="Pricing tips" icon={Lightbulb}>
            <Words>
              New Buddies in popular cities typically start at $20 to $40/hour. Night-life and content tours often command higher rates ($40 to $70/hr).
              You can always adjust your rates after approval.
            </Words>
          </Slab>
        </>
      )}

      {asked === 'motivation' && (
        <>
          <Asked lead="Why do you want to be a" accent="Buddy?" />
          <Ask
            label="Why do you want to be a Buddy?"
            value={motivation}
            onChangeText={setMotivation}
            placeholder="Share what drives you to help travelers explore your city..." autoCapitalize="none"
            multiline
            optional
            style={s.tall}
          />
        </>
      )}

      {asked === 'availability' && (
        <>
          <Asked lead="When are you usually" accent="free?" sub="Tap slots to mark when you're generally available. You can update this anytime." />
          <WeekGrid days={DAYS} parts={PARTS} isOn={(d, block) => availability[d]?.[block] ?? false} onToggle={toggleSlot} say={(d, part) => `${d}, ${part.key}`} />
          <Text style={s.hint}>
            Tap cells to toggle. Orange = available. You can set specific dates in your dashboard.
          </Text>
        </>
      )}

      {asked === 'zones' && (
        <>
          <Asked lead="Where do you like to" accent="meet?" sub="Where do you typically meet travelers? (e.g. Sukhumvit, Old Town, Airport arrivals)" />
          <View style={{ gap: 10 }}>
            <AskLabel>Preferred meetup zones</AskLabel>
            {zones.map((z, i) => (
              <ListField key={i}
                value={z}
                onChangeText={(v) => {
                  const next = [...zones];
                  next[i] = v;
                  setZones(next);
                }}
                placeholder={`Zone ${i + 1}`} accessibilityLabel={`Zone ${i + 1}`}
                remove={zones.length > 1 ? `Remove ${zones[i] || `zone ${i + 1}`}` : null}
                onRemove={() => setZones((prev) => prev.filter((_, j) => j !== i))}
              />
            ))}
          </View>
          <SettingsButton icon={Plus} label="Add zone" onPress={() => setZones((prev) => [...prev, ''])} />
        </>
      )}

      {/* The two agreements: read in full, and nothing plays */}
      {asked === 'policy' && (
        <Agreement title="Non-dating & Non-adult-service Policy" intro="Rent a Buddy is strictly a local guide and travel companionship service. By applying, you confirm that:"
          points={[
            'You will not engage in romantic, sexual, or adult-service activities with travelers.',
            'You will not advertise or imply such services.',
            'You understand that violations result in immediate and permanent removal from the platform.',
            'All meetups are professional in nature and occur in public or agreed safe spaces.',
          ]}>
          <AgreeRow on={agreedPolicy} onPress={() => setAgreedPolicy((v) => !v)} onPanel={false}>I agree to the Non-dating & Non-adult-service Policy</AgreeRow>
        </Agreement>
      )}

      {asked === 'safety' && (
        <Agreement title="Safety & Community Guidelines" intro="As a Buddy you agree to:"
          points={[
            'Respond to booking requests within 24 hours.',
            'Meet travelers in agreed locations and honor confirmed bookings.',
            'Use the in-app safety tools if a situation feels unsafe.',
            'Report any policy violations by travelers immediately.',
            'Maintain accurate availability and pricing.',
          ]}>
          <Pressable accessibilityRole="link" onPress={() => router.push('/settings/community-guidelines')} style={({ pressed }) => [s.guidelines, pressed && s.pressed]}>
            <Text style={s.guidelinesText}>Read Community Guidelines</Text>
            <ArrowRight size={21} strokeWidth={2.3} color={brand.ink} />
          </Pressable>
          <AgreeRow on={agreedSafety} onPress={() => setAgreedSafety((v) => !v)} onPanel={false}>I agree to the Safety & Community Guidelines</AgreeRow>
        </Agreement>
      )}
    </FormPage>
  );
}

/** What somebody agrees to, in full and in print that is easy to read. */
function Agreement({ title, intro, points, children }: React.PropsWithChildren<{ title: string; intro: string; points: string[] }>) {
  return (
    <View style={{ gap: 20 }}>
      <View style={{ gap: 8 }}>
        <Text style={s.sub}>Safety agreement. Please read and confirm both policies before submitting.</Text>
        <Text accessibilityRole="header" style={s.policyTitle}>{title}</Text>
      </View>
      <Words as="strong">{intro}</Words>
      <View style={{ gap: 14 }}>
        {points.map((point) => (
          <View key={point} style={s.point}>
            <View style={s.dot} />
            <Text style={s.pointText}>{point}</Text>
          </View>
        ))}
      </View>
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  middle: { justifyContent: 'center', gap: 20 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  line: { paddingHorizontal: PAD, paddingBottom: 10 },
  asked: { gap: 14, paddingTop: 14 },
  sub: { fontSize: 17, lineHeight: 25, letterSpacing: -0.3, color: QUIET },
  hint: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, fontVariant: ['tabular-nums'], color: QUIET },
  missing: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, textAlign: 'center', color: brand.ink },
  tall: { minHeight: 176, textAlignVertical: 'top' },
  rate: { minHeight: 76, fontSize: 32, fontWeight: '900', letterSpacing: -1 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },

  policyTitle: { fontSize: 32, lineHeight: 37, fontWeight: '900', letterSpacing: -1.3, color: brand.ink },
  point: { flexDirection: 'row', gap: 14 },
  dot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, marginTop: 9, backgroundColor: brand.ink },
  pointText: { flex: 1, fontSize: 17, lineHeight: 26, letterSpacing: -0.3, color: brand.ink },
  guidelines: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60, borderRadius: 20, paddingHorizontal: 18, paddingVertical: 14, backgroundColor: brand.soft },
  guidelinesText: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },

  gate: { paddingHorizontal: PAD, paddingTop: 14, gap: 16 },
  gateFoot: {
    paddingTop: 12, backgroundColor: brand.paper,
    shadowColor: brand.ink, shadowOpacity: 0.12, shadowRadius: 20, shadowOffset: { width: 0, height: -6 }, elevation: 14,
  },
  notice: { flexDirection: 'row', gap: 14, borderRadius: 20, padding: 18, marginBottom: 6, backgroundColor: brand.tint },
  noticeText: { flex: 1, fontSize: 16, lineHeight: 23, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  item: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60, borderRadius: 20, paddingHorizontal: 17, paddingVertical: 14 },
  itemOpen: { backgroundColor: brand.soft },
  itemMark: { width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2, borderWidth: 2, borderColor: '#75757C', alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  itemMarkOn: { borderColor: brand.orange, backgroundColor: brand.orange },
  itemText: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  itemDone: { fontWeight: '500', color: QUIET, textDecorationLine: 'line-through' },
});
