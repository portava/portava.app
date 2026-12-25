/**
 * AvailabilityScreen — the Passport Availability editor (spec §6/§7/§8,
 * TABLE 7/8/9/10).
 *
 * Availability is a first-class Passport domain (§6): it determines whether a
 * real-world social opportunity is actionable. This screen lets the OWNER set:
 *
 *   • Open to Plans — do I want social invitations right now? (§8)
 *   • A current one-time window ("Available Tonight · 8 PM–1 AM") with temporary
 *     INTENT chips (Food / Drinks / Nightlife / Explore / Events / Meet
 *     Travelers), a Group Preference, and a Travel Distance (§8 / TABLE 9).
 *   • A WEEKLY recurring grid of free time blocks (§6 / TABLE 9).
 *   • A Social Availability level (TABLE 10) — "Available does not mean open to
 *     strangers" (§6).
 *
 * Load-bearing rules (also enforced in the hook + server):
 *   §7  Only an EXPLICIT answer becomes public/shared. Pressing "Set
 *       Availability" IS that explicit answer (source='explicit'). An inferred
 *       value is never shown as a public status; it can only surface as a
 *       PRIVATE "Free tonight?" prompt.
 *   §31 An expired window is never rendered as the current status.
 *
 * Palette: the light "paper" passport look (mirrors MyWorldScreen). Teal
 * (color.deep) carries availability / social context per §27; color never the
 * only status signal — every selected state also carries text + a check glyph.
 */
import React, { useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  Switch,
  ActivityIndicator,
  StyleSheet,
} from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  CalendarClock,
  Users,
  MapPin,
  Compass,
  Check,
  Clock,
  Sparkles,
  ShieldCheck,
} from 'lucide-react-native';
import { ArrowLeft } from '../../components/icons/directional.tsx';
import { color, space, radius, type as t, avatar, icon } from '../../theme/tokens.ts';
import {
  useAvailabilityEditor,
  WINDOW_AUDIENCE_LABEL,
  type UseAvailabilityEditorResult,
} from './useAvailabilityEditor.ts';
import { trackAvailabilitySet, trackOpenToPlansEnabled } from './passportTelemetry.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import type {
  IntentType,
  GroupPreference,
  SocialAvailability,
  Weekday,
  TimeBlock,
} from '../../services/availability.ts'; import { appLocale, formatHour, formatSpan, inWeekOrder, isRTL, weekdayName, tr } from '../../i18n/index.ts';

// ── Option tables (§8 / TABLE 9 / TABLE 10) ────────────────────────────────────

const INTENT_OPTIONS: { value: IntentType; label: string }[] = [
  { value: 'Food', label: tr('profile.food') },
  { value: 'Drinks', label: tr('passport.drinks') },
  { value: 'Nightlife', label: tr('profile.nightlife') },
  { value: 'Explore', label: tr('passport.explore') },
  { value: 'Events', label: tr('passport.events') },
  { value: 'MeetTravelers', label: tr('passport.meetTravelers') },
];

const GROUP_OPTIONS: { value: GroupPreference; label: string }[] = [
  { value: 'solo', label: tr('passport.solo') },
  { value: 'one_on_one', label: tr('passport.oneOnOne') },
  { value: 'small_group', label: tr('passport.smallGroup') },
  { value: 'crew_only', label: tr('passport.crewOnly') },
  { value: 'large_group', label: tr('passport.largeGroup') },
  { value: 'any', label: tr('common.any') },
];

const TRAVEL_OPTIONS: { value: number | null; label: string }[] = [
  { value: 10, label: formatSpan(10, 'minute', 'short') },
  { value: 20, label: formatSpan(20, 'minute', 'short') },
  { value: 30, label: formatSpan(30, 'minute', 'short') },
  { value: 60, label: formatSpan(1, 'hour', 'medium') },
  { value: null, label: tr('passport.anyDistance') },
];

const SOCIAL_OPTIONS: { value: SocialAvailability; label: string; desc: string }[] = [
  { value: 'open', label: tr('passport.open'), desc: tr('passport.anyoneCanReachOut') },
  { value: 'maybe', label: tr('passport.maybe'), desc: tr('passport.openRightPlan') },
  { value: 'crew_only', label: tr('passport.crewOnly'), desc: tr('passport.justMyCrew') },
  { value: 'following_only', label: tr('passport.followingOnly'), desc: tr('passport.peopleIFollow') },
  { value: 'not_open', label: tr('passport.notOpen'), desc: tr('passport.notLookingRightNow') },
];

const WEEKDAYS: { value: Weekday; label: string }[] = inWeekOrder([
  { value: 'mon', label: weekdayName(1) },
  { value: 'tue', label: weekdayName(2) },
  { value: 'wed', label: weekdayName(3) },
  { value: 'thu', label: weekdayName(4) },
  { value: 'fri', label: weekdayName(5) },
  { value: 'sat', label: weekdayName(6) },
  { value: 'sun', label: weekdayName(0) },
], (day) => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(day.value));

const BLOCKS: { value: TimeBlock; label: string }[] = [
  { value: 'morning', label: tr('passport.morning') },
  { value: 'afternoon', label: tr('passport.afternoon') },
  { value: 'evening', label: tr('passport.evening') },
  { value: 'late', label: tr('passport.late') },
];

// ── Time formatting ────────────────────────────────────────────────────────────

/**
 * "8 PM" or "8:30 PM", and "20:00" on a phone with a 24-hour clock. The minutes are left out of a full hour only
 * where the text still reads as a time without them.
 *
 *   8 PM – 1 AM
 *   20:00 – 01:00
 *   20:00 – 01:30
 */
function formatClock(iso: string): string {
  return formatHour(iso);
}

/** "8 PM – 1 AM" for a window's start/end. */
function formatWindowRange(startAt: string, endAt: string): string {
  const s = formatClock(startAt);
  const e = formatClock(endAt);
  if (!s || !e) return tr('passport.customWindow');
  return tr('passport.timeRange', { start: s, end: e });
}

// ── Selectable chip ─────────────────────────────────────────────────────────────

function Chip({
  label,
  selected,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  return (
    <Pressable
      style={[s.chip, selected && s.chipSelected]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={accessibilityLabel ?? label}
    >
      {selected ? <Check size={icon.s14} color={color.paper} /> : null}
      <Text style={[s.chipText, selected && s.chipTextSelected]}>{label}</Text>
    </Pressable>
  );
}

// ── Section ─────────────────────────────────────────────────────────────────────

function Section({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon?: React.ComponentType<{ size?: number; color?: string }>;
  children: React.ReactNode;
}) {
  return (
    <View style={s.section}>
      <View style={s.sectionHeader}>
        {Icon ? <Icon size={icon.s16} color={color.deep} /> : null}
        <Text style={s.sectionTitle}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

// ── State views ──────────────────────────────────────────────────────────────

function LoadingView() {
  return (
    <View style={s.center}>
      <ActivityIndicator color={color.signal} />
      <Text style={s.centerText}>{tr('passport.loadingYourAvailability')}</Text>
    </View>
  );
}

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View style={s.center}>
      <CalendarClock size={icon.s26} color={color.faint} />
      <Text style={s.centerTitle}>{tr('passport.couldntLoadYourAvailability')}</Text>
      <Text style={s.centerText}>{message}</Text>
      <Pressable style={s.retryBtn} onPress={onRetry} accessibilityRole="button">
        <Text style={s.retryText}>{tr('passport.tapToRetry')}</Text>
      </Pressable>
    </View>
  );
}

// ── Screen ─────────────────────────────────────────────────────────────────────

/**
 * Thin wrapper: owns the data hook and hands its result to the presentational
 * view. Kept separate from AvailabilityView so the view can be rendered in
 * tests with a fabricated editor — no async load, no hook — which keeps the
 * component tests deterministic.
 */
export default function AvailabilityScreen() {
  const editor = useAvailabilityEditor();
  return <AvailabilityView editor={editor} />;
}

export interface AvailabilityViewProps {
  editor: UseAvailabilityEditorResult;
}

export function AvailabilityView({ editor }: AvailabilityViewProps) {
  const insets = useSafeAreaInsets();

  const [savedNote, setSavedNote] = useState<string | null>(null);

  const {
    loading,
    error,
    saving,
    windowsEnabled,
    currentWindow,
    inferredPrompt,
    draft,
    weeklyDays,
    setOpenToPlans,
    toggleIntent,
    setGroupPreference,
    setMaxTravelMinutes,
    setSocialAvailability,
    toggleWeeklyBlock,
    save,
    reload,
  } = editor;

  async function onSave() {
    setSavedNote(null);
    // Capture the pre-save persisted Open-to-Plans state so we only emit the
    // §32 open_to_plans_enabled event on an actual off→on transition.
    const wasOpenToPlans = currentWindow?.openToPlans === true;
    const res = await save();
    if (!res.ok) {
      setSavedNote(errorCopy(res.message, tr('passport.couldNotSaveTryAgain')));
      return;
    }
    // §32 telemetry — the EXPLICIT answer was persisted (§7). Ids/enums/counts
    // only: the flag, an intent count, and whether a live window exists — never
    // the window times or the intent labels.
    trackAvailabilitySet({
      openToPlans: draft.openToPlans,
      intentCount: draft.intents.length,
      hasWindow: res.enabled,
    });
    if (draft.openToPlans && !wasOpenToPlans) {
      trackOpenToPlansEnabled(draft.intents.length);
    }
    if (!res.enabled) {
      setSavedNote(tr('passport.weeklyAvailabilitySavedOpenPlansRolling'));
    } else {
      setSavedNote(tr('passport.availabilitySet'));
    }
  }

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={s.header}>
        <Pressable
          style={s.backBtn}
          onPress={() => router.back()}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={tr('common.goBack')}
        >
          <ArrowLeft size={icon.s20} color={color.ink} />
        </Pressable>
        <View style={s.titleRow}>
          <CalendarClock size={icon.s16} color={color.deep} />
          <Text style={s.title} numberOfLines={1}>
            {tr('passport.myAvailability')}
          </Text>
        </View>
        <View style={s.backBtn} />
      </View>

      {loading ? (
        <LoadingView />
      ) : error ? (
        <ErrorView message={error} onRetry={reload} />
      ) : (
        <ScrollView
          style={s.scroll}
          contentContainerStyle={[s.scrollContent, { paddingBottom: insets.bottom + space.xxxl }]}
          showsVerticalScrollIndicator={false}
        >
          {/* §7 assurance — only what you set here is ever shared. */}
          <View style={s.privacyNote}>
            <ShieldCheck size={icon.s14} color={color.success} />
            <Text style={s.privacyText}>
              {tr('passport.onlyWhatSetHereSharedPortavaNever')
}
            </Text>
          </View>

          {/* §7 inferred prompt — PRIVATE, never a public status. */}
          {inferredPrompt ? (
            <View style={s.promptCard} accessibilityLabel={tr('passport.privateAvailabilityPrompt')}>
              <Sparkles size={icon.s16} color={color.deep} />
              <Text style={s.promptText}>
                {tr('passport.freeTonightSetBelowLetPeoplePlan')}
              </Text>
            </View>
          ) : null}

          {/* ── Open to Plans ──────────────────────────────────────────── */}
          <Section title={tr('passport.openToPlans2')} icon={Compass}>
            <View style={s.toggleRow}>
              <View style={s.toggleTextWrap}>
                <Text style={s.toggleLabel}>
                  {draft.openToPlans ? tr('common.on') : tr('common.off')}
                </Text>
                <Text style={s.toggleHint}>
                  {tr('passport.doWantSocialInvitationsRightNow')}
                </Text>
              </View>
              <Switch
                value={draft.openToPlans}
                onValueChange={setOpenToPlans}
                trackColor={{ true: color.deep, false: color.haze }}
                thumbColor={color.paper}
                accessibilityRole="switch"
                accessibilityLabel={tr('passport.openToPlans2')}
              />
            </View>

            {/* Current one-time window (§8 / TABLE 9). */}
            <View style={s.windowRow}>
              <Clock size={icon.s16} color={color.deep} />
              <Text style={s.windowLabel}>
                {tr('passport.availableTonight', { windowRange: formatWindowRange(draft.startAt, draft.endAt) })}
              </Text>
            </View>
            {currentWindow ? (
              <Text style={s.windowMeta}>
                {tr('passport.liveNowExpiresWhenWindowEnds')}
              </Text>
            ) : (
              <Text style={s.windowMeta}>{tr('passport.notSetYetPressSetAvailability')}</Text>
            )}
            <Text style={s.windowMeta} testID="availability-audience">
              {tr('passport.whoSeesIt', { windowAudienceLabel: WINDOW_AUDIENCE_LABEL[draft.visibility] ?? tr('passport.onlyYou') })}
            </Text>
          </Section>

          {/* ── Interested In (temporary intent, §8) ──────────────────── */}
          <Section title={tr('passport.interestedIn')} icon={Sparkles}>
            <Text style={s.sectionHint}>
              {tr('passport.temporaryIntentWindowWeightedOverLong')
}
            </Text>
            <View style={s.chipWrap}>
              {INTENT_OPTIONS.map((o) => (
                <Chip
                  key={o.value}
                  label={o.label}
                  selected={draft.intents.includes(o.value)}
                  onPress={() => toggleIntent(o.value)}
                />
              ))}
            </View>
          </Section>

          {/* ── Group Preference (§8 / TABLE 9) ───────────────────────── */}
          <Section title={tr('passport.groupPreference')} icon={Users}>
            <View style={s.chipWrap}>
              {GROUP_OPTIONS.map((o) => (
                <Chip
                  key={o.value}
                  label={o.label}
                  selected={draft.groupPreference === o.value}
                  onPress={() =>
                    setGroupPreference(draft.groupPreference === o.value ? null : o.value)
                  }
                />
              ))}
            </View>
          </Section>

          {/* ── Travel Distance (maxTravelMinutes, §8 / TABLE 9) ──────── */}
          <Section title={tr('passport.travelDistance')} icon={MapPin}>
            <View style={s.chipWrap}>
              {TRAVEL_OPTIONS.map((o) => (
                <Chip
                  key={String(o.value)}
                  label={o.label}
                  selected={draft.maxTravelMinutes === o.value}
                  onPress={() => setMaxTravelMinutes(o.value)}
                />
              ))}
            </View>
          </Section>

          {/* ── Weekly recurring grid (§6 / TABLE 9) ──────────────────── */}
          <Section title={tr('passport.weekly')} icon={CalendarClock}>
            <Text style={s.sectionHint}>
              {tr('passport.yourRecurringFreeTimeTapBlocksYoure')}
            </Text>
            <View style={s.weekly}>
              {WEEKDAYS.map((day) => {
                const active = weeklyDays[day.value] ?? [];
                return (
                  <View key={day.value} style={s.weekdayRow}>
                    <Text style={s.weekdayLabel}>{day.label}</Text>
                    <View style={s.weekdayBlocks}>
                      {BLOCKS.map((b) => {
                        const on = active.includes(b.value);
                        return (
                          <Pressable
                            key={b.value}
                            style={[s.blockChip, on && s.blockChipOn]}
                            onPress={() => toggleWeeklyBlock(day.value, b.value)}
                            accessibilityRole="button"
                            accessibilityState={{ selected: on }}
                            accessibilityLabel={tr('profile.dayBlock', { day: spokenDay(day), block: b.label })}
                          >
                            <Text style={[s.blockText, on && s.blockTextOn]}>
                              {b.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                );
              })}
            </View>
          </Section>

          {/* ── Social Availability (TABLE 10) ────────────────────────── */}
          <Section title={tr('passport.whoCanReachOut')} icon={Users}>
            <Text style={s.sectionHint}>
              {tr('passport.availableDoesntMeanOpenStrangers')}
            </Text>
            <View style={s.socialList}>
              {SOCIAL_OPTIONS.map((o) => {
                const on = draft.socialAvailability === o.value;
                return (
                  <Pressable
                    key={o.value}
                    style={[s.socialRow, on && s.socialRowOn]}
                    onPress={() => setSocialAvailability(o.value)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={o.label}
                  >
                    <View style={s.socialTextWrap}>
                      <Text style={[s.socialLabel, on && s.socialLabelOn]}>
                        {o.label}
                      </Text>
                      <Text style={s.socialDesc}>{o.desc}</Text>
                    </View>
                    {on ? <Check size={icon.s18} color={color.deep} /> : null}
                  </Pressable>
                );
              })}
            </View>
          </Section>

          {/* Rollout note when the §8 window feature is flag-off server-side. */}
          {!windowsEnabled ? (
            <Text style={s.flagNote}>
              {tr('passport.openPlansWindowsRollingOutWeeklyAvailability')
}
            </Text>
          ) : null}

          {savedNote ? (
            <Text style={s.savedNote} accessibilityLiveRegion="polite">
              {savedNote}
            </Text>
          ) : null}

          {/* Primary CTA — the EXPLICIT answer (§7). */}
          <Pressable
            style={[s.saveBtn, saving && s.saveBtnDisabled]}
            onPress={onSave}
            disabled={saving}
            accessibilityRole="button"
            accessibilityLabel={tr('passport.setAvailability2')}
          >
            {saving ? (
              <ActivityIndicator color={color.paper} />
            ) : (
              <>
                <Check size={icon.s16} color={color.paper} />
                <Text style={s.saveBtnText}>{tr('passport.setAvailability2')}</Text>
              </>
            )}
          </Pressable>
        </ScrollView>
      )}
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.paper,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
    gap: space.sm,
  },
  backBtn: {
    width: avatar.s36,
    height: avatar.s36,
    borderRadius: avatar.s36 / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
  },
  title: {
    ...t.title,
    fontSize: 17,
    color: color.ink, flexShrink: 1,
  },

  scroll: { flex: 1 },
  scrollContent: { paddingTop: space.sm },

  // Privacy / prompt
  privacyNote: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    marginHorizontal: space.lg,
    marginTop: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    backgroundColor: 'rgba(46,125,91,0.08)',
  },
  privacyText: {
    ...t.small,
    color: color.mute,
    fontSize: 12,
    flexShrink: 1,
  },
  promptCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginTop: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  promptText: {
    ...t.body,
    color: color.ink,
    fontSize: 14,
    flexShrink: 1,
  },

  // Section
  section: {
    marginHorizontal: space.lg,
    marginTop: space.lg,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    marginBottom: space.sm,
  },
  sectionTitle: {
    ...t.heading,
    color: color.ink,
    fontSize: 16, flexShrink: 1,
  },
  sectionHint: {
    ...t.small,
    color: color.mute,
    marginBottom: space.sm,
  },

  // Open to Plans toggle
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  toggleTextWrap: { flex: 1, gap: 2 },
  toggleLabel: {
    ...t.bodyStrong,
    color: color.ink,
  },
  toggleHint: {
    ...t.small,
    color: color.mute,
  },
  windowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    marginTop: space.md,
  },
  windowLabel: {
    ...t.bodyStrong,
    color: color.deep,
    fontSize: 15,
    flexShrink: 1,
  },
  windowMeta: {
    ...t.small,
    color: color.mute,
    fontFamily: 'Courier',
    marginTop: 2,
  },

  // Chips
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paper,
  },
  chipSelected: {
    backgroundColor: color.deep,
    borderColor: color.deep,
  },
  chipText: {
    ...t.small,
    color: color.ink,
    fontSize: 13,
    fontWeight: '600', flexShrink: 1,
  },
  chipTextSelected: {
    color: color.paper,
  },

  // Weekly grid
  weekly: { gap: space.sm },
  weekdayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  weekdayLabel: {
    ...t.small,
    color: color.mute,
    fontFamily: 'Courier',
    width: isRTL() ? 68 : 40, // Arabic has no short names for the days
    textTransform: 'uppercase',
  },
  weekdayBlocks: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.xs,
  },
  blockChip: {
    paddingHorizontal: space.sm,
    paddingVertical: 6,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paper,
  },
  blockChipOn: {
    backgroundColor: color.deep,
    borderColor: color.deep,
  },
  blockText: {
    ...t.small,
    color: color.mute,
    fontSize: 12,
  },
  blockTextOn: {
    color: color.paper,
    fontWeight: '700',
  },

  // Social availability
  socialList: { gap: space.xs },
  socialRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paper,
  },
  socialRowOn: {
    borderColor: color.deep,
    backgroundColor: 'rgba(10,61,74,0.06)',
  },
  socialTextWrap: { flex: 1, gap: 1 },
  socialLabel: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 14,
  },
  socialLabelOn: {
    color: color.deep,
  },
  socialDesc: {
    ...t.small,
    color: color.mute,
    fontSize: 12,
  },

  // Notes + CTA
  flagNote: {
    ...t.small,
    color: color.faint,
    fontSize: 12,
    textAlign: 'center',
    marginHorizontal: space.lg,
    marginTop: space.md,
  },
  savedNote: {
    ...t.small,
    color: color.success,
    textAlign: 'center',
    marginHorizontal: space.lg,
    marginTop: space.md,
    fontWeight: '700',
  },
  saveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    marginHorizontal: space.lg,
    marginTop: space.lg,
    paddingVertical: space.md,
    borderRadius: radius.pill,
    backgroundColor: color.signal,
  },
  saveBtnDisabled: { opacity: 0.6 },
  saveBtnText: {
    ...t.bodyStrong,
    color: color.paper,
    fontSize: 15, flexShrink: 1,
  },

  // States
  center: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: space.xxxl,
    paddingHorizontal: space.xl,
    gap: space.sm,
  },
  centerTitle: {
    ...t.bodyStrong,
    color: color.ink,
    marginTop: space.xs,
  },
  centerText: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
  },
  retryBtn: {
    marginTop: space.md,
    paddingHorizontal: space.xl,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
  },
  retryText: {
    ...t.bodyStrong,
    color: color.signal,
    fontSize: 14,
  },
});

/** The day as a screen reader says it: in full, where the short name is only letters and a number ("Th 2"). */
function spokenDay(day: { value: Weekday; label: string }): string {
  return appLocale() === 'en' ? day.label : weekdayName(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(day.value), 'long');
}
