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
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator, Switch, Alert,
} from 'react-native';
import { Sparkles, Check } from 'lucide-react-native'; import { ArrowRight } from '../icons/directional.tsx';
import { router } from 'expo-router';
import { color, space, radius, type as t, icon, dot} from '../../theme/tokens.ts';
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
import { captureMessagingLogin, type MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts'; import { appLocale, codeLabel, codeText, tr } from '../../i18n/index.ts';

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
  { value: 'solo',   label: tr('compass.solo')   },
  { value: 'group',  label: tr('compass.groups') },
  { value: 'both',   label: tr('compass.both')   },
];

// ── Chip ──────────────────────────────────────────────────────────────────────

function Chip({
  label, selected, onPress,
}: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: Boolean(selected) }}
      style={[s.chip, selected && s.chipSelected]}
      onPress={onPress}
    >
      {selected && <Check size={10} color={color.onInk} style={s.chipCheck} />}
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
      if (login.isCurrent()) Alert.alert(tr('common.notSaved'), tr('compass.yourAnswersCouldNotSavedTryAgain'));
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
        <Text style={s.stepTitle}>{tr('compass.whatInterestsYou')}</Text>
        <Text style={s.stepDesc}>{tr('compass.pickLeastOneCompassWillPrioritiseThese')}</Text>
        <View style={s.chipGrid}>
          {INTERESTS.map((item) => (
            <Chip
              key={item}
              label={(appLocale() === 'en' ? codeText : codeLabel)(item)}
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
          <Pressable style={s.secondaryBtn} onPress={skipStep}>
            <Text style={s.secondaryText}>{tr('common.skip')}</Text>
          </Pressable>
          <Pressable
            style={[s.nextBtn, interests.size === 0 && s.nextBtnDisabled]}
            onPress={() => interests.size > 0 ? setStep(1) : skipStep()}
          >
            <Text style={s.nextText}>{interests.size > 0 ? tr('common.next') : tr('common.skip')}</Text>
            <ArrowRight size={14} color={color.onInk} />
          </Pressable>
        </View>
      </>
    );
  }

  function renderStep1() {
    return (
      <>
        <Text style={s.stepTitle}>{tr('compass.howDoYouTravel')}</Text>
        <Text style={s.stepDesc}>{tr('compass.chooseTypicalTravelStyle')}</Text>
        <View style={s.optionList}>
          {TRAVEL_STYLES.map(({ value, label }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(travelStyle === value) }}
              key={value}
              style={[s.optionRow, travelStyle === value && s.optionRowSelected]}
              onPress={() => setTravelStyle(value)}
            >
              {travelStyle === value
                ? <Check size={14} color={color.signal} />
                : <View style={s.optionDot} />}
              <Text style={[s.optionText, travelStyle === value && s.optionTextSelected]}>
                {label}
              </Text>
            </Pressable>
          ))}
        </View>
        <View style={s.footer}>
          <Pressable style={s.secondaryBtn} onPress={() => setStep(0)}>
            <Text style={s.secondaryText}>{tr('common.back')}</Text>
          </Pressable>
          <Pressable style={s.secondaryBtn} onPress={skipStep}>
            <Text style={s.secondaryText}>{tr('common.skip')}</Text>
          </Pressable>
          <Pressable
            style={[s.nextBtn, !travelStyle && s.nextBtnMuted]}
            onPress={() => travelStyle ? setStep(2) : skipStep()}
          >
            <Text style={s.nextText}>{travelStyle ? tr('common.next') : tr('common.skip')}</Text>
            <ArrowRight size={14} color={color.onInk} />
          </Pressable>
        </View>
      </>
    );
  }

  function renderStep2() {
    return (
      <>
        <Text style={s.stepTitle}>{tr('compass.safetyPreference')}</Text>
        <Text style={s.stepDesc}>{tr('compass.shouldCompassOnlyShowVerifiedTravellers')}</Text>
        <View style={s.toggleRow}>
          <View style={s.toggleText}>
            <Text style={s.toggleLabel}>{tr('compass.verifiedUsersOnly')}</Text>
            <Text style={s.toggleDesc}>{verySafe
              ? tr('compass.verifiedInVerySafe')
              : tr('compass.compassWillPrioritiseIdVerifiedProfiles')}</Text>
          </View>
          <Switch
            accessibilityLabel={tr('compass.verifiedUsersOnly')}
            value={verifiedOnly}
            disabled={verySafe}
            onValueChange={setVerifiedOnly}
            trackColor={{ false: color.haze, true: color.signal + 'AA' }}
            thumbColor={color.paper}
          />
        </View>
        <View style={s.footer}>
          <Pressable style={s.secondaryBtn} onPress={() => setStep(1)}>
            <Text style={s.secondaryText}>{tr('common.back')}</Text>
          </Pressable>
          <Pressable style={s.secondaryBtn} onPress={skipStep}>
            <Text style={s.secondaryText}>{tr('common.skip')}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr('common.done')}
            accessibilityState={{ busy: Boolean(saving) }}
            style={[s.nextBtn, saving && s.nextBtnDisabled]}
            onPress={handleFinish}
          >
            {saving
              ? <ActivityIndicator size="small" color={color.onInk} />
              : <Text style={s.nextText}>{tr('common.done')}</Text>}
          </Pressable>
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
        <View style={s.iconWrap}>
          <Sparkles size={16} color={color.signal} />
        </View>
        <Text style={s.cardTitle}>{tr('compass.personaliseCompass')}</Text>
        <Pressable style={s.notNowBtn} onPress={handleNotNow} hitSlop={8}>
          <Text style={s.notNowText}>{tr('common.notNow')}</Text>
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
  card: {
    marginHorizontal: space.lg,
    marginTop: space.xl,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.signal + '25',
    padding: space.lg,
    gap: space.sm,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  iconWrap: {
    width: 28,
    height: 28,
    borderRadius: radius.sm,
    backgroundColor: color.signal + '12',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: {
    ...t.bodyStrong,
    color: color.ink,
    flex: 1,
    fontSize: 14,
  },
  notNowBtn: {
    padding: 4,
  },
  notNowText: {
    ...t.small,
    color: color.mute,
    fontSize: 12,
  },
  dots: {
    flexDirection: 'row',
    gap: 4,
    marginVertical: space.xs,
  },
  dot: {
    width: dot.s6,
    height: dot.s6,
    borderRadius: dot.s6 / 2,
    backgroundColor: color.haze,
  },
  dotActive: {
    backgroundColor: color.signal,
    width: 16,
  },
  stepTitle: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 15,
    marginTop: space.xs,
  },
  stepDesc: {
    ...t.body,
    color: color.mute,
    fontSize: 12,
    lineHeight: 16,
  },
  chipGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.xs,
    marginTop: space.xs,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: color.haze,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  chipSelected: {
    backgroundColor: color.ink,
    borderColor: color.ink,
  },
  chipCheck: {
    marginEnd: 1,
  },
  chipText: {
    ...t.small,
    color: color.mute,
    fontSize: 12,
    textTransform: appLocale() === 'en' ? 'capitalize' : 'none', flexShrink: 1,
  },
  chipTextSelected: {
    color: color.onInk,
    fontWeight: '600' as const,
  },
  optionList: {
    gap: space.xs,
    marginTop: space.xs,
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: 10,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paper,
  },
  optionRowSelected: {
    borderColor: color.signal + '60',
    backgroundColor: color.signal + '08',
  },
  optionDot: {
    width: icon.s14, height: icon.s14,
    borderRadius: icon.s14 / 2,
    borderWidth: 1.5,
    borderColor: color.haze,
  },
  optionText: {
    ...t.body,
    color: color.mute,
    fontSize: 13, flexShrink: 1,
  },
  optionTextSelected: {
    color: color.ink,
    fontWeight: '600' as const,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: color.haze + '60',
    borderRadius: radius.md,
    padding: space.md,
    marginTop: space.xs,
  },
  toggleText: {
    flex: 1,
    gap: 3,
  },
  toggleLabel: {
    ...t.body,
    color: color.ink,
    fontSize: 13,
    fontWeight: '600' as const,
  },
  toggleDesc: {
    ...t.small,
    color: color.mute,
    fontSize: 11,
    lineHeight: 14,
  },
  footer: {
    flexDirection: 'row',
    gap: space.sm,
    marginTop: space.sm,
  },
  secondaryBtn: {
    paddingVertical: 10,
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: color.haze,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: {
    ...t.body,
    color: color.mute,
    fontSize: 13,
  },
  nextBtn: {
    flex: 1,
    flexDirection: 'row', paddingHorizontal: space.xs,
    gap: 5,
    backgroundColor: color.ink,
    borderRadius: radius.sm,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nextBtnDisabled: {
    opacity: 0.4,
  },
  nextBtnMuted: {
    backgroundColor: color.deep,
  },
  nextText: {
    ...t.bodyStrong,
    color: color.onInk,
    fontSize: 13,
  },
});
