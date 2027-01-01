/**
 * CompassOnboardingCard — 3-step cold-start onboarding for new Compass users.
 *
 * Self-managing: fetches settings + preferences on mount.
 * Shown only when onboarding_completed !== true AND (no interests OR no city set).
 *
 * Step 1: Interests (multi-select chips — skip or pick ≥1)
 * Step 2: Travel style (Solo / Groups / Both — skip ok)
 * Step 3: Safety preference (verified users only toggle — skip ok)
 *
 * The card starts with the answers that are stored already, and saves only what was changed in it, for the
 * account they were read for. The page mounts a new card when the account changes.
 *
 * On finish:  writes what was changed to preferences, marks onboarding_completed=true.
 * On any skip: advances to next step, collecting partial answers as it goes; after the last
 *   step the answers given before are saved.
 * On "Not now" header button: marks onboarding_completed=true + dismisses
 *   (so the card never reappears after full dismissal).
 */
import React, { useState, useEffect } from 'react';
import { View, Text, Pressable, StyleSheet, Alert } from 'react-native';
import { ArrowRight, Check } from 'lucide-react-native';
import { router } from 'expo-router';
import { space } from '../../theme/tokens.ts';
import { webState } from '../../lib/spokenOnWeb.ts';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { SettingsSwitch } from '../settings/SettingsUI.tsx';
import { Pill } from './compassLook.tsx';
import {
  fetchCompassSettings,
  patchCompassSettings,
  patchCompassPreferences,
  fetchCompassPreferences,
  postCompassAnalyticsEvent,
  COMPASS_ENGINE_VERSION,
  type CompassPreferences,
  type CompassPreferencesPatch,
} from '../../services/compass.ts';
import { VERY_SAFE } from '../../lib/compassPreferenceOptions.ts';
import { captureMessagingLogin, type MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';

// ── Constants ──────────────────────────────────────────────────────────────────

const INTERESTS = [
  'beach', 'food', 'culture', 'adventure', 'nightlife',
  'wellness', 'photography', 'shopping', 'luxury', 'nature',
];

type TravelStyle = 'solo' | 'group' | 'both';
/** The words of the preferences page. */
const STYLES_OF: Record<TravelStyle, string[]> = { solo: ['solo'], group: ['group'], both: ['solo', 'group'] };
const answerOf = (styles: string[] = []): TravelStyle | null => { const solo = styles.includes('solo'), group = styles.includes('group'); return solo && group ? 'both' : solo ? 'solo' : group ? 'group' : null; };
const TRAVEL_STYLES: { value: TravelStyle; label: string }[] = [
  { value: 'solo',   label: 'Solo'   },
  { value: 'group',  label: 'Groups' },
  { value: 'both',   label: 'Both'   },
];

// ── Chip ──────────────────────────────────────────────────────────────────────

function Chip({
  label, selected, onPress,
}: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: Boolean(selected) }} {...webState({ selected: Boolean(selected) })}
      style={({ pressed }) => [s.chip, selected && s.chipSelected, pressed && s.pressed]}
      onPress={onPress}
    >
      {selected && <Check size={18} strokeWidth={2.6} color={brand.ink} />}
      <Text style={[s.chipText, selected && s.chipTextSelected]}>
        {label}
      </Text>
    </Pressable>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

interface Props {
  onDismiss?: () => void;
}

export function CompassOnboardingCard({ onDismiss }: Props) {
  const [asked] = useState(captureMessagingLogin);
  const [checkingSettings, setCheckingSettings] = useState(true);
  const [show, setShow]                         = useState(false);
  const [step, setStep]                         = useState(0);
  const [saving, setSaving]                     = useState(false);

  // What was stored before the card came: only what differs from it is sent.
  const [stored, setStored] = useState<CompassPreferences>({});

  // "Very safe only" means verified people already. It is taken back on the preferences page, not by a switch here.
  const verySafe = stored.safety_preference === VERY_SAFE;

  // Collected answers (persisted on finish; partial skips are omitted)
  const [interests,    setInterests]    = useState<Set<string>>(new Set());
  const [travelStyle,  setTravelStyle]  = useState<TravelStyle | null>(null);
  const [verifiedOnly, setVerifiedOnly] = useState(false);

  useEffect(() => {
    if (!asked) return;
    Promise.all([
      fetchCompassSettings(asked),
      fetchCompassPreferences(asked),
    ]).then(([settings, prefs]) => {
      const alreadyCompleted = settings.data?.onboarding_completed === true;
      const hasInterests  = (prefs.data?.interests?.length ?? 0) > 0;
      // current_city is included in the settings response from user_location_state;
      // a city that could not be read is not a missing one.
      const lacksCity = !settings.data?.current_city && !settings.data?.current_city_unavailable;
      const before = prefs.data ?? {};
      setStored(before);
      setInterests(new Set(before.interests ?? []));
      setTravelStyle(answerOf(before.travel_styles));
      setVerifiedOnly(before.verified_users_only === true || before.safety_preference === VERY_SAFE);
      // Show for genuine cold-start: not completed AND (no interests OR no city).
      // An answer that could not be read says nothing about that.
      if (settings.ok && prefs.ok && !alreadyCompleted && (!hasInterests || lacksCity)) setShow(true);
      setCheckingSettings(false);
    });
  }, [asked]);

  if (!asked || checkingSettings || !show) return null;

  // ── Persist and dismiss ───────────────────────────────────────────────────────

  /** The person may have signed in again since the card came. What was read for one account is never saved for another. */
  function ownLogin(): MessagingOwnerRequest | null {
    const login = captureMessagingLogin();
    return login?.ownerId === asked?.ownerId ? login : null;
  }

  async function persist(login: MessagingOwnerRequest, skipped: boolean) {
    await patchCompassSettings({ onboarding_completed: true }, login);
    postCompassAnalyticsEvent({
      event_name:             skipped ? 'compass_onboarding_skipped' : 'compass_onboarding_completed',
      compass_engine_version: COMPASS_ENGINE_VERSION,
    }, login);
    setSaving(false);
    setShow(false);
    onDismiss?.();
  }

  /**
   * What was changed on this card, as single entries: choices that the card cannot show, and those made on the
   * preferences page while it was open, stay.
   */
  function changes(lastAnswered: boolean) {
    const patch: CompassPreferencesPatch = {}, lists: NonNullable<CompassPreferencesPatch['list_changes']> = {};
    const before = stored.interests ?? [];
    const add = Array.from(interests).filter((one) => !before.includes(one)), remove = before.filter((one) => !interests.has(one));
    if (interests.size > 0 && add.length + remove.length > 0) lists.interests = { add, remove };
    if (travelStyle && travelStyle !== answerOf(stored.travel_styles)) {
      lists.travel_styles = { add: STYLES_OF[travelStyle], remove: STYLES_OF.both.filter((one) => !STYLES_OF[travelStyle].includes(one)) };
    }
    if (Object.keys(lists).length > 0) patch.list_changes = lists;
    if (lastAnswered && !verySafe && verifiedOnly !== (stored.verified_users_only === true)) patch.verified_users_only = verifiedOnly;
    return patch;
  }

  /** False when the answers were not saved: the card stays, with them. */
  async function finish(lastAnswered: boolean): Promise<boolean> {
    const login = ownLogin();
    if (!login) return false;
    const patch = changes(lastAnswered), changed = Object.keys(patch).length > 0;
    setSaving(true);
    if (changed && !(await patchCompassPreferences(patch, login)).ok) {
      setSaving(false);
      if (login.isCurrent()) Alert.alert('Not saved', 'Your answers could not be saved. Try again.');
      return false;
    }
    await persist(login, !lastAnswered && !changed);
    return login.isCurrent();
  }

  async function handleFinish() {
    if (!saving && await finish(true)) router.push('/compass-preferences' as any);
  }

  // Skip current question and advance to next step (or finish)
  async function skipStep() {
    if (step < 2) {
      setStep((prev) => prev + 1);
    } else if (!saving) {
      await finish(false);
    }
  }

  // Full card dismissal — mark completed so it never reappears
  async function handleNotNow() {
    const login = ownLogin();
    if (saving || !login) return;
    setSaving(true);
    await persist(login, true);
  }

  // ── Step renderers ────────────────────────────────────────────────────────────

  function renderStep0() {
    return (
      <>
        <Text style={s.stepTitle}>What interests you?</Text>
        <Text style={s.stepDesc}>Pick at least one. Compass will prioritise these.</Text>
        <View style={s.chipGrid}>
          {INTERESTS.map((item) => (
            <Chip
              key={item}
              label={item}
              selected={interests.has(item)}
              onPress={() =>
                setInterests((prev) => {
                  const next = new Set(prev);
                  next.has(item) ? next.delete(item) : next.add(item);
                  return next;
                })
              }
            />
          ))}
        </View>
        <View style={s.footer}>
          <Pill large tone="onInk" label="Skip" onPress={skipStep} />
          <Pill large tone="main" label="Next" icon={ArrowRight} iconLast style={s.next} dark disabled={interests.size === 0} accessibilityState={{ disabled: interests.size === 0 }}
            onPress={() => setStep(1)} />
        </View>
      </>
    );
  }

  function renderStep1() {
    return (
      <>
        <Text style={s.stepTitle}>How do you travel?</Text>
        <Text style={s.stepDesc}>Choose your typical travel style.</Text>
        <View style={s.optionList}>
          {TRAVEL_STYLES.map(({ value, label }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(travelStyle === value) }} {...webState({ selected: Boolean(travelStyle === value) })}
              key={value}
              style={({ pressed }) => [s.optionRow, travelStyle === value && s.optionRowSelected, pressed && s.pressed]}
              onPress={() => setTravelStyle(value)}
            >
              <Text style={[s.optionText, travelStyle === value && s.optionTextSelected]}>
                {label}
              </Text>
              {travelStyle === value ? <Check size={24} strokeWidth={2.6} color={brand.ink} /> : null}
            </Pressable>
          ))}
        </View>
        <View style={s.footer}>
          <Pill large tone="onInk" label="Back" onPress={() => setStep(0)} />
          <Pill large tone="onInk" label="Skip" onPress={skipStep} />
          <Pill large tone="main" label="Next" icon={ArrowRight} iconLast style={s.next} dark disabled={!travelStyle} accessibilityState={{ disabled: !travelStyle }}
            onPress={() => setStep(2)} />
        </View>
      </>
    );
  }

  function renderStep2() {
    return (
      <>
        <Text style={s.stepTitle}>Safety preference</Text>
        <Text style={s.stepDesc}>Should Compass only show verified travelers?</Text>
        <View style={s.toggleRow}>
          <View style={s.toggleText}>
            <Text style={s.toggleLabel}>Verified users only</Text>
            <Text style={s.toggleDesc}>{verySafe
              ? 'Included in your safety preference “Very safe only”. You can change that in Compass Preferences.'
              : 'Compass will suggest only verified people. You can change this in Compass Preferences.'}</Text>
          </View>
          <SettingsSwitch
            accessibilityLabel="Verified users only"
            value={verifiedOnly}
            disabled={verySafe}
            onValueChange={setVerifiedOnly}
          />
        </View>
        <View style={s.footer}>
          <Pill large tone="onInk" label="Back" onPress={() => setStep(1)} />
          <Pill large tone="onInk" label="Skip" accessibilityState={{ disabled: saving }} onPress={skipStep} />
          <Pill large tone="main" label="Done" accessibilityLabel="Done" style={s.next} busy={saving} accessibilityState={{ busy: Boolean(saving) }} onPress={handleFinish} />
        </View>
      </>
    );
  }

  // ── Render ────────────────────────────────────────────────────────────────────

  const STEP_TOTAL = 3;
  return (
    <View style={s.card}>
      {/* Header */}
      <View style={s.cardHeader}>
        <Text style={s.cardTitle}>Personalise Compass</Text>
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: saving }} style={({ pressed }) => [s.notNowBtn, pressed && s.pressed]} onPress={handleNotNow} hitSlop={8}>
          <Text style={s.notNowText}>Not now</Text>
        </Pressable>
      </View>

      {/* Step indicators */}
      <View style={s.dots}>
        {Array.from({ length: STEP_TOTAL }).map((_, i) => (
          <View key={i} style={[s.dot, i === step && s.dotActive]} />
        ))}
      </View>

      {/* Step content */}
      {step === 0 && renderStep0()}
      {step === 1 && renderStep1()}
      {step === 2 && renderStep2()}
    </View>
  );
}

const s = StyleSheet.create({
  // Ink, so that three questions stand out from the pictures around them.
  card: { marginHorizontal: space.lg, marginTop: space.xl, backgroundColor: brand.ink, borderRadius: corner.card, padding: 22, gap: space.md },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  cardTitle: { ...voice.button, color: brand.onInk, flex: 1 },
  notNowBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.sm },
  notNowText: { ...voice.button, color: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  dots: { flexDirection: 'row', gap: 6 },
  dot: { flex: 1, height: 5, borderRadius: 3, backgroundColor: brand.inkLine },
  dotActive: { backgroundColor: brand.orange },
  stepTitle: { ...displayText(34), color: brand.paper, marginTop: space.sm },
  stepDesc: { fontSize: 17, lineHeight: 25, letterSpacing: -0.2, color: brand.onInk },
  chipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xs },
  chip: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 18, paddingVertical: 11, borderRadius: 24, backgroundColor: brand.inkLine },
  chipSelected: { backgroundColor: brand.paper },
  chipText: { ...voice.button, color: brand.paper, textTransform: 'capitalize' },
  chipTextSelected: { color: brand.ink },
  optionList: { gap: space.sm, marginTop: space.xs },
  optionRow: { minHeight: 64, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, paddingVertical: 14, paddingHorizontal: 20, borderRadius: corner.ticket, backgroundColor: brand.inkLine },
  optionRowSelected: { backgroundColor: brand.paper },
  optionText: { ...voice.card, color: brand.paper },
  optionTextSelected: { color: brand.ink },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg, backgroundColor: brand.paper, borderRadius: corner.ticket, padding: 18, marginTop: space.xs },
  toggleText: { flex: 1, gap: 4 },
  toggleLabel: { fontSize: 18, lineHeight: 24, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  toggleDesc: { fontSize: 15, lineHeight: 22, letterSpacing: -0.15, color: brand.secondary },
  footer: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
  next: { flexGrow: 1 },
});
