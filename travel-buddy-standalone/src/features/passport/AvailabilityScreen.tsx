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
 * A page of the passport (book.tsx). Teal (color.deep) carries availability
 * per §27: the panel while the traveler is open to plans, and the free blocks
 * of the week. Color is never the only status signal — every selected state
 * also carries text, a check glyph or its own spoken state.
 */
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { returnToPreviousScreen } from '../../components/ui/RouteBackButton.tsx';
import { Check, RotateCcw, TriangleAlert } from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { color } from '../../theme/tokens.ts';
import { choice } from '../../components/ui/formKit.tsx';
import { RadioMark, SettingsButton, SettingsSwitch } from '../../components/settings/SettingsUI.tsx';
import { PassportEmpty } from '../../components/passport/PassportEmpty.tsx';
import { BOOK_PAD, BookPage, BookSection, BookWaiting } from './book.tsx';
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
} from '../../services/availability.ts';

// ── Option tables (§8 / TABLE 9 / TABLE 10) ────────────────────────────────────

const INTENT_OPTIONS: { value: IntentType; label: string }[] = [
  { value: 'Food', label: 'Food' },
  { value: 'Drinks', label: 'Drinks' },
  { value: 'Nightlife', label: 'Nightlife' },
  { value: 'Explore', label: 'Explore' },
  { value: 'Events', label: 'Events' },
  { value: 'MeetTravelers', label: 'Meet Travelers' },
];

const GROUP_OPTIONS: { value: GroupPreference; label: string }[] = [
  { value: 'solo', label: 'Solo' },
  { value: 'one_on_one', label: 'One-on-one' },
  { value: 'small_group', label: 'Small group' },
  { value: 'crew_only', label: 'Crew only' },
  { value: 'large_group', label: 'Large group' },
  { value: 'any', label: 'Any' },
];

const TRAVEL_OPTIONS: { value: number | null; label: string }[] = [
  { value: 10, label: '10 min' },
  { value: 20, label: '20 min' },
  { value: 30, label: '30 min' },
  { value: 60, label: '1 hr' },
  { value: null, label: 'Any distance' },
];

const SOCIAL_OPTIONS: { value: SocialAvailability; label: string; desc: string }[] = [
  { value: 'open', label: 'Open', desc: 'Anyone can reach out' },
  { value: 'maybe', label: 'Maybe', desc: 'Open to the right plan' },
  { value: 'crew_only', label: 'Crew only', desc: 'Just my crew' },
  { value: 'following_only', label: 'Following only', desc: 'People I follow' },
  { value: 'not_open', label: 'Not open', desc: 'Not looking right now' },
];

const WEEKDAYS: { value: Weekday; label: string }[] = [
  { value: 'mon', label: 'Mon' },
  { value: 'tue', label: 'Tue' },
  { value: 'wed', label: 'Wed' },
  { value: 'thu', label: 'Thu' },
  { value: 'fri', label: 'Fri' },
  { value: 'sat', label: 'Sat' },
  { value: 'sun', label: 'Sun' },
];

const BLOCKS: { value: TimeBlock; label: string }[] = [
  { value: 'morning', label: 'Morning' },
  { value: 'afternoon', label: 'Afternoon' },
  { value: 'evening', label: 'Evening' },
  { value: 'late', label: 'Late' },
];

// ── Time formatting ────────────────────────────────────────────────────────────

/** 12-hour clock label, e.g. "8 PM" or "8:30 PM". Deterministic (no Intl). */
function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  let h = d.getHours();
  const m = d.getMinutes();
  const ampm = h < 12 ? 'AM' : 'PM';
  h = h % 12;
  if (h === 0) h = 12;
  return m === 0 ? `${h} ${ampm}` : `${h}:${String(m).padStart(2, '0')} ${ampm}`;
}

/** "8 PM to 1 AM" for a window's start/end. */
function formatWindowRange(startAt: string, endAt: string): string {
  const s = formatClock(startAt);
  const e = formatClock(endAt);
  if (!s || !e) return 'Custom window';
  return `${s} to ${e}`;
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
      style={({ pressed }) => [choice.chip, selected && choice.on, pressed && choice.pressed]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }} aria-pressed={selected}
      accessibilityLabel={accessibilityLabel ?? label}
    >
      {selected ? <Check size={16} color={brand.paper} strokeWidth={2.8} /> : null}
      <Text style={[choice.text, selected && choice.textOn]}>{label}</Text>
    </Pressable>
  );
}

// ── State views ──────────────────────────────────────────────────────────────

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View style={s.state}>
      <PassportEmpty icon={TriangleAlert} title="Couldn't load your availability" body={message} action={{ label: 'Tap to retry', onPress: onRetry, icon: RotateCcw }} />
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
      setSavedNote(errorCopy(res.message, 'Could not save. Try again.'));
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
      setSavedNote('Weekly availability saved. Open to Plans is rolling out soon.');
    } else {
      setSavedNote('Availability set');
    }
  }

  const ready = !loading && !error;
  const on = draft.openToPlans;

  return (
    <BookPage
      name="My Availability" lead="When are you" accent="free?"
      // §7 assurance — only what you set here is ever shared.
      note="Only what you set here is shared. Rumazi never turns a guess into a public status."
      onBack={() => returnToPreviousScreen('/(tabs)/passport')}
      foot={ready ? (
        <>
          {savedNote ? (
            <Text style={s.savedNote} accessibilityLiveRegion="polite">
              {savedNote}
            </Text>
          ) : null}
          {/* Primary CTA — the EXPLICIT answer (§7). */}
          <SettingsButton tone="main" icon={Check} label="Set Availability" onPress={onSave} disabled={saving} busy={saving} />
        </>
      ) : null}
    >
      {loading ? (
        <BookWaiting label="Loading your availability" tall={240} />
      ) : error ? (
        <ErrorView message={error} onRetry={reload} />
      ) : (
        <>
          {/* §7 inferred prompt — PRIVATE, never a public status. */}
          {inferredPrompt ? (
            <View style={s.prompt} accessibilityLabel="Private availability prompt">
              <Text style={s.promptText}>
                Free tonight? Set it below to let people plan with you.
              </Text>
            </View>
          ) : null}

          {/* ── Open to Plans ──────────────────────────────────────────── */}
          <View style={[s.plans, on && s.plansOn]}>
            <View style={s.toggleRow}>
              <View style={s.grow}>
                <Text accessibilityRole="header" style={[s.plansTitle, on && s.light]}>Open to Plans</Text>
                <Text style={[s.plansState, on && s.light]}>{on ? 'On' : 'Off'}</Text>
              </View>
              <SettingsSwitch
                value={draft.openToPlans}
                onValueChange={setOpenToPlans}
                accessibilityLabel="Open to Plans"
              />
            </View>
            <Text style={[s.plansHint, on && s.lightQuiet]}>
              Do you want social invitations right now?
            </Text>

            {/* Current one-time window (§8 / TABLE 9). */}
            <View style={s.window}>
              <Text style={[s.windowName, on && s.light]}>Available Tonight</Text>
              <Text style={[s.windowTime, on && s.light]}>{formatWindowRange(draft.startAt, draft.endAt)}</Text>
              <Text style={[s.windowMeta, on && s.lightQuiet]}>
                {currentWindow ? 'Live now. Expires when this window ends.' : 'Not set yet. Press Set Availability.'}
              </Text>
              <Text style={[s.windowMeta, on && s.lightQuiet]} testID="availability-audience">
                Who sees it: {WINDOW_AUDIENCE_LABEL[draft.visibility] ?? 'Only you'}
              </Text>
            </View>
          </View>

          {/* ── Interested In (temporary intent, §8) ──────────────────── */}
          <BookSection title="Interested In" note="Temporary intent for this window, weighted over your long-term interests.">
            <View style={choice.row}>
              {INTENT_OPTIONS.map((o) => (
                <Chip
                  key={o.value}
                  label={o.label}
                  selected={draft.intents.includes(o.value)}
                  onPress={() => toggleIntent(o.value)}
                />
              ))}
            </View>
          </BookSection>

          {/* ── Group Preference (§8 / TABLE 9) ───────────────────────── */}
          <BookSection title="Group Preference">
            <View style={choice.row}>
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
          </BookSection>

          {/* ── Travel Distance (maxTravelMinutes, §8 / TABLE 9) ──────── */}
          <BookSection title="Travel Distance">
            <View style={choice.row}>
              {TRAVEL_OPTIONS.map((o) => (
                <Chip
                  key={String(o.value)}
                  label={o.label}
                  selected={draft.maxTravelMinutes === o.value}
                  onPress={() => setMaxTravelMinutes(o.value)}
                />
              ))}
            </View>
          </BookSection>

          {/* ── Weekly recurring grid (§6 / TABLE 9) ──────────────────── */}
          <BookSection title="Weekly" note="Your recurring free time. Tap the blocks you're usually free.">
            {WEEKDAYS.map((day) => {
              const active = weeklyDays[day.value] ?? [];
              return (
                <View key={day.value} style={s.day}>
                  <Text style={s.dayName}>{day.label}</Text>
                  <View style={s.blocks}>
                    {BLOCKS.map((b) => {
                      const free = active.includes(b.value);
                      return (
                        <Pressable
                          key={b.value}
                          style={({ pressed }) => [s.block, free && s.blockOn, pressed && choice.pressed]}
                          onPress={() => toggleWeeklyBlock(day.value, b.value)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: free }} aria-pressed={free}
                          accessibilityLabel={`${day.label} ${b.label}`}
                        >
                          <Text style={[s.blockText, free && s.light]}>
                            {b.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              );
            })}
          </BookSection>

          {/* ── Social Availability (TABLE 10) ────────────────────────── */}
          <BookSection title="Who can reach out" note="Available doesn't mean open to strangers.">
            {SOCIAL_OPTIONS.map((o) => {
              const chosen = draft.socialAvailability === o.value;
              return (
                <Pressable
                  key={o.value}
                  style={({ pressed }) => [s.level, pressed && choice.pressed]}
                  onPress={() => setSocialAvailability(o.value)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: chosen }} aria-checked={chosen}
                  accessibilityLabel={o.label} accessibilityHint={o.desc}
                >
                  <View style={s.grow}>
                    <Text style={s.levelName}>{o.label}</Text>
                    <Text style={s.levelWords}>{o.desc}</Text>
                  </View>
                  <RadioMark on={chosen} />
                </Pressable>
              );
            })}
          </BookSection>

          {/* Rollout note when the §8 window feature is flag-off server-side. */}
          {!windowsEnabled ? (
            <Text style={s.flagNote}>
              Open to Plans windows are rolling out. Your weekly availability still
              saves now.
            </Text>
          ) : null}
        </>
      )}
    </BookPage>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  state: { paddingTop: 22 },
  grow: { flex: 1 },
  light: { color: brand.paper },
  lightQuiet: { color: '#D8E3E6' },

  prompt: { marginHorizontal: 12, marginTop: 18, borderRadius: corner.card, paddingHorizontal: 20, paddingVertical: 16, backgroundColor: brand.tint },
  promptText: { ...voice.card, color: brand.ink },

  plans: { marginHorizontal: 12, marginTop: 18, borderRadius: corner.card, padding: 22, backgroundColor: brand.soft },
  plansOn: { backgroundColor: color.deep },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  plansTitle: { ...voice.card, color: brand.ink },
  plansState: { ...displayText(58), color: brand.ink },
  plansHint: { fontSize: 16, lineHeight: 22, letterSpacing: -0.25, color: brand.secondary, marginTop: 2 },
  window: { marginTop: 24, gap: 2 },
  windowName: { ...voice.card, fontSize: 18, color: brand.ink },
  windowTime: { ...voice.section, fontSize: 32, lineHeight: 36, fontWeight: '900', color: brand.ink, marginBottom: 4, fontVariant: ['tabular-nums'] },
  windowMeta: { fontSize: 15.5, lineHeight: 21, fontWeight: '500', letterSpacing: -0.2, color: brand.secondary },

  day: { gap: 7, marginBottom: 16 },
  dayName: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  blocks: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  block: { flexGrow: 1, minHeight: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 14, paddingHorizontal: 7, paddingVertical: 6, backgroundColor: brand.soft },
  blockOn: { backgroundColor: color.deep },
  blockText: { fontSize: 13.5, lineHeight: 18, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },

  level: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, paddingVertical: 9 },
  levelName: { ...voice.card, fontSize: 19, color: brand.ink },
  levelWords: { fontSize: 15.5, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary },

  flagNote: { fontSize: 15.5, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary, paddingHorizontal: BOOK_PAD, marginTop: 26 },
  savedNote: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, textAlign: 'center' },
});
