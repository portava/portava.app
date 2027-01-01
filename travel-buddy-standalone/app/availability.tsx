import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, ActivityIndicator } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { Ban, Check, MessagesSquare, Moon, Plus, Trash2, X, Zap, type LucideIcon } from 'lucide-react-native';
import { AppHeader } from '../src/components/ui/AppHeader';
import { ErrorState } from '../src/components/ui/ErrorState';
import { useAvailabilityStore } from '../src/context/AvailabilityStore';
import { resolveStatus, STATUS_LABEL } from '../src/lib/availability';
import type { Weekday, TimeBlock } from '../src/types/models';
import type { QuickStatus } from '../src/services/availability';
import { avatar, maxTextScale, space } from '../src/theme/tokens';
import { brand, corner, displayText, voice } from '../src/theme/brand';
import { SwitchMark, choice, field, sheet } from '../src/components/ui/formKit';
import { formatISODay } from '../src/lib/dateTime/formatters';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse';

const DAYS: { key: Weekday; label: string }[] = [
  { key: 'mon', label: 'Mon' }, { key: 'tue', label: 'Tue' }, { key: 'wed', label: 'Wed' },
  { key: 'thu', label: 'Thu' }, { key: 'fri', label: 'Fri' }, { key: 'sat', label: 'Sat' }, { key: 'sun', label: 'Sun' },
];
const BLOCKS: { key: TimeBlock; label: string; time: string }[] = [
  { key: 'morning', label: 'Morning', time: '08:00 to 12:00' },
  { key: 'afternoon', label: 'Afternoon', time: '12:00 to 17:00' },
  { key: 'evening', label: 'Evening', time: '17:00 to 22:00' },
  { key: 'late', label: 'Late', time: '22:00 to 02:00' },
];

const PRESETS: { label: string; build: () => Partial<Record<Weekday, TimeBlock[]>> }[] = [
  { label: 'Weeknights', build: () => Object.fromEntries((['mon','tue','wed','thu','fri'] as Weekday[]).map((d) => [d, ['evening'] as TimeBlock[]])) },
  { label: 'Weekends', build: () => ({ sat: ['morning','afternoon','evening','late'], sun: ['morning','afternoon','evening'] }) },
  { label: 'Evenings', build: () => Object.fromEntries(DAYS.map((d) => [d.key, ['evening'] as TimeBlock[]])) },
  { label: 'Late nights', build: () => Object.fromEntries((['fri','sat'] as Weekday[]).map((d) => [d, ['evening','late'] as TimeBlock[]])) },
  { label: 'Flexible', build: () => Object.fromEntries(DAYS.map((d) => [d.key, ['morning','afternoon','evening','late'] as TimeBlock[]])) },
];

const QUICK_PILLS: { key: QuickStatus; label: string; icon: LucideIcon }[] = [
  { key: 'free_now',     label: 'Free now',      icon: Zap },
  { key: 'free_tonight', label: 'Free tonight',  icon: Moon },
  { key: 'open_to_plans',label: 'Open to plans', icon: MessagesSquare },
  { key: 'busy',         label: 'Busy',          icon: Ban },
];

/** "Jun 20" of a trip window. What cannot be read as a day stays as the server wrote it. */
/** "Jun 20", and "Jun 20, 2027" when it is not this year: two trips to the same city are told apart. */
const dayOf = (date: string | null | undefined) => {
  const day = (date ?? '').slice(0, 10);
  return formatISODay(day, undefined, { month: 'short', day: 'numeric', ...(day.startsWith(`${new Date().getFullYear()}-`) ? null : { year: 'numeric' as const }) });
};

function summarize(days: Partial<Record<Weekday, TimeBlock[]>>): string {
  const active = DAYS.filter((d) => (days[d.key]?.length ?? 0) > 0);
  if (active.length === 0) return 'No weekly availability set yet.';
  const labels = active.map((d) => d.label).join('/');
  const eveningish = active.every((d) => (days[d.key] ?? []).every((b) => b === 'evening' || b === 'late'));
  return `Usually free ${labels}${eveningish ? ' evenings' : ''}.`;
}

export default function AvailabilityScreen() {
  'use no memo'; // compiled, the time of day below would stand still
  const navBarScrollHandler = useNavBarScrollHandler();
  const {
    availability, loading, loadFailed, refresh, toggleBlock, applyWeekly, clearWeekly, setOpenToMeet, removeTripWindow,
    save, saving, saveError, quickStatus, setQuickStatus,
  } = useAvailabilityStore();
  const days = availability.weekly?.days ?? {};
  const [saved, setSaved] = useState(false);
  const [settingQuick, setSettingQuick] = useState<QuickStatus | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);

  // Saving replaces the whole week, so the editor starts from the one that is stored now.
  useEffect(() => { void refresh(); }, [refresh]);

  // The city is the one a trip window of yours covers today (it was a fixed
  // 'cebu', so "On a trip" showed only for trips to Cebu).
  const nowISO = new Date().toISOString();
  const todaysTripCity = (availability.trips ?? []).find((t) => {
    const now = Date.parse(nowISO);
    return now >= Date.parse(t.startDate) && now <= Date.parse(`${t.endDate}T23:59:59`);
  })?.citySlug;
  const status = resolveStatus(availability, nowISO, todaysTripCity);

  async function onSave() {
    // `saveError` read here would be the value from the render that started
    // the save, so a failed save used to flash "Saved!". save() answers.
    if (await save()) {
      setSaved(true);
      setTimeout(() => setSaved(false), 1800);
    }
  }

  async function onQuickPill(key: QuickStatus) {
    setSettingQuick(key);
    setQuickError(null);
    const ok = await setQuickStatus(key);
    setSettingQuick(null);
    if (!ok) setQuickError("Couldn't update your status. Check your connection and try again.");
  }

  return (
    <View style={s.page}>
      <View style={s.head}><AppHeader variant="detail" title="Availability" onBack={() => returnToPreviousScreen('/(tabs)/passport')} /></View>
      {loading ? (
        <ActivityIndicator accessible style={s.waiting} color={brand.ink} accessibilityLabel="Loading your availability" />
      ) : loadFailed ? (
        <ErrorState message="Your availability could not be loaded. Nothing you saved was changed." onRetry={() => { void refresh(); }} />
      ) : (
      <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false} onScroll={navBarScrollHandler} scrollEventThrottle={16}>

        {/* Current status */}
        <View style={s.statusCard}>
          <Text style={s.statusLabel}>Current status</Text>
          <Text style={s.statusValue} maxFontSizeMultiplier={maxTextScale.tight}>{STATUS_LABEL[status]}</Text>
          <Pressable style={({ pressed }) => [s.meet, pressed && choice.pressed]} accessibilityRole="switch" accessibilityLabel="Open to meet" accessibilityState={{ checked: availability.openToMeet }} aria-checked={availability.openToMeet} onPress={() => setOpenToMeet(!availability.openToMeet)}>
            <Text style={s.meetText}>{availability.openToMeet ? 'Open to meet, shown on your Passport.' : 'Turn on "Open to meet" to let travelers know you\'re around.'}</Text>
            <SwitchMark on={availability.openToMeet} off="#5B5B63" />
          </Pressable>
        </View>

        {/* Quick status */}
        <View style={s.section}>
          <View>
            <Text accessibilityRole="header" style={s.h2}>Quick status</Text>
            <Text style={s.sub}>Tap to set a status that expires automatically.</Text>
          </View>
          <View style={s.quickRow}>
            {QUICK_PILLS.map((p) => {
              const isActive = quickStatus === p.key;
              const isLoading = settingQuick === p.key;
              return (
                <Pressable
                  key={p.key}
                  style={({ pressed }) => [choice.tile, s.quick, isActive && choice.on, pressed && choice.pressed]}
                  onPress={() => onQuickPill(p.key)}
                  disabled={settingQuick !== null}
                  accessibilityRole="button"
                  accessibilityLabel={p.label} accessibilityState={{ selected: isActive, busy: isLoading, disabled: settingQuick !== null }} aria-pressed={isActive}
                >
                  <View style={s.quickIcon}>
                    {isLoading
                      ? <ActivityIndicator size="small" color={isActive ? brand.paper : brand.ink} />
                      : <p.icon size={24} strokeWidth={2.2} color={isActive ? brand.orange : brand.ink} />
                    }
                  </View>
                  <Text style={[s.quickText, isActive && choice.textOn]}>{p.label}</Text>
                </Pressable>
              );
            })}
          </View>
          {quickError ? <Text style={field.error} accessibilityLiveRegion="polite">{quickError}</Text> : null}
        </View>

        {/* Weekly rhythm */}
        <View style={s.section}>
          <View>
            <Text accessibilityRole="header" style={s.h2}>Weekly rhythm</Text>
            <Text style={s.sub}>Tap to mark when you're usually free. Approximate, not exact scheduling.</Text>
          </View>

          <View style={choice.row}>
            {PRESETS.map((p) => (
              <Pressable accessibilityRole="button" key={p.label} style={({ pressed }) => [choice.chip, pressed && choice.pressed]} onPress={() => applyWeekly(p.build())}>
                <Text style={choice.text}>{p.label}</Text>
              </Pressable>
            ))}
            <Pressable accessibilityRole="button" style={({ pressed }) => [choice.chip, s.presetClear, pressed && choice.pressed]} onPress={clearWeekly}>
              <X size={17} strokeWidth={2.4} color={brand.ink} />
              <Text style={choice.text}>Clear</Text>
            </Pressable>
          </View>

          <View style={s.grid}>
            <View style={s.gridRow}>
              <View style={s.dayCell} />
              {BLOCKS.map((b) => <Text key={b.key} style={s.colHead} maxFontSizeMultiplier={maxTextScale.tight} numberOfLines={1} adjustsFontSizeToFit>{b.label}</Text>)}
            </View>
            {DAYS.map((d) => (
              <View key={d.key} style={s.gridRow}>
                <Text style={[s.dayCell, s.dayLabel]} maxFontSizeMultiplier={maxTextScale.tight}>{d.label}</Text>
                {BLOCKS.map((b) => {
                  const on = (days[d.key] ?? []).includes(b.key);
                  return (
                    <Pressable key={b.key} style={({ pressed }) => [s.cell, on && s.cellOn, pressed && choice.pressed]} accessibilityRole="checkbox" accessibilityLabel={`${d.label} ${b.label.toLowerCase()}`} accessibilityState={{ checked: on }} aria-checked={on} onPress={() => toggleBlock(d.key, b.key)}>
                      {on ? <Check size={20} strokeWidth={3} color={brand.ink} /> : null}
                    </Pressable>
                  );
                })}
              </View>
            ))}
          </View>

          <Text style={s.summary}>{summarize(days)}</Text>
          <View style={s.hours}>
            {BLOCKS.map((b) => (
              <Text key={b.key} style={s.hour}><Text style={s.hourName}>{b.label}</Text>{'\n'}{b.time}</Text>
            ))}
          </View>
        </View>

        {/* Trip windows */}
        <View style={s.section}>
          <View>
            <View style={s.tripHead}>
              <Text accessibilityRole="header" style={[s.h2, s.tripTitle]}>Trip windows</Text>
              <Pressable accessibilityRole="button" style={({ pressed }) => [choice.chip, pressed && choice.pressed]} onPress={() => router.push('/trip/new')}>
                <Plus size={18} strokeWidth={2.4} color={brand.ink} /><Text style={choice.text}>Add</Text>
              </Pressable>
            </View>
            <Text style={s.sub}>Availability tied to a trip's city and dates. It overrides your weekly rhythm while you're there.</Text>
          </View>

          {availability.trips.length === 0 ? (
            <Text style={s.tripEmpty}>No trip windows yet. Add one when you're planning a trip, e.g. "Cebu, Jun 20 to 27, evenings."</Text>
          ) : (
            <View style={s.trips}>
              {availability.trips.map((w) => (
                <View key={w.id} style={s.tripCard}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.tripCity}>{w.citySlug}</Text>
                    <Text style={field.hint}>{dayOf(w.startDate)} to {dayOf(w.endDate)} · {w.blocks.join(', ') || 'flexible'}</Text>
                  </View>
                  <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${w.citySlug}`} style={({ pressed }) => [s.tripDelete, pressed && choice.pressed]} hitSlop={6} onPress={() => removeTripWindow(w.id)}><Trash2 size={20} strokeWidth={2.2} color={brand.ink} /></Pressable>
                </View>
              ))}
            </View>
          )}
        </View>

        {/* Save */}
        <View style={s.saveBlock}>
          {saveError ? <Text style={field.error}>{saveError}</Text> : null}
          <View style={s.saveRow}>
            <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.second, pressed && choice.pressed]} onPress={() => returnToPreviousScreen('/(tabs)/passport')}><Text style={sheet.secondText}>Cancel</Text></Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={saved ? 'Saved!' : 'Save'} accessibilityState={{ busy: saving, disabled: saving }} style={({ pressed }) => [sheet.main, s.save, pressed && choice.pressed]} onPress={onSave} disabled={saving}>
              {saving
                ? <ActivityIndicator size="small" color={brand.ink} />
                : saved ? <Check size={20} strokeWidth={2.6} color={brand.ink} /> : null
              }
              <Text style={sheet.mainText}>{saved ? 'Saved!' : 'Save'}</Text>
            </Pressable>
          </View>
        </View>
        <NavBarFiller />
      </ScrollView>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  waiting: { marginTop: space.xxxl },
  // On a wide screen the week stays as wide as a hand can cross.
  /** On a wide screen the headline stands over the column it names, not in the far corner. */
  head: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  content: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingTop: space.md, paddingBottom: space.xxxl, gap: 36 },
  section: { gap: space.lg },

  statusCard: { backgroundColor: brand.ink, borderRadius: corner.card, paddingHorizontal: 20, paddingTop: 20, paddingBottom: space.md },
  statusLabel: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: brand.onInk },
  statusValue: { ...displayText(42), color: brand.paper, marginTop: 2 },
  meet: { flexDirection: 'row', alignItems: 'center', gap: space.lg, minHeight: 60, marginTop: space.md, borderTopWidth: 1, borderTopColor: brand.inkLine, paddingTop: space.md, paddingBottom: space.xs },
  meetText: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.paper },

  h2: { ...voice.section, color: brand.ink },
  sub: { ...field.hint, fontSize: 15, lineHeight: 21, marginTop: 3 },

  quickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  quick: { flexGrow: 1, flexBasis: '45%', minHeight: 104, justifyContent: 'space-between', gap: space.md },
  quickIcon: { height: 26, alignSelf: 'flex-start', justifyContent: 'center' },
  quickText: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },

  presetClear: { backgroundColor: brand.paper, paddingHorizontal: space.sm },

  grid: { gap: 6 },
  gridRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  // The words may use the gaps between the columns, so that "Afternoon" is whole on the narrowest phone.
  colHead: { flex: 1, marginHorizontal: -6, textAlign: 'center', fontSize: 13, lineHeight: 17, fontWeight: '600', letterSpacing: -0.4, color: brand.secondary },
  dayCell: { width: 46 },
  dayLabel: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  cell: { flex: 1, height: 48, borderRadius: 15, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  cellOn: { backgroundColor: brand.orange },

  summary: { ...voice.card, color: brand.ink },
  hours: { flexDirection: 'row', flexWrap: 'wrap', rowGap: space.md, marginTop: -space.sm },
  hour: { ...field.hint, width: '50%', fontVariant: ['tabular-nums'] },
  hourName: { fontWeight: '700', color: brand.ink },

  tripHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  tripTitle: { flex: 1 },
  tripEmpty: { ...field.hint, fontSize: 15, lineHeight: 21, color: brand.ink, fontWeight: '600' },
  trips: { gap: space.sm },
  tripCard: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: brand.soft, borderRadius: corner.tile, paddingLeft: 18, paddingRight: space.md, paddingVertical: 14 },
  tripCity: { ...voice.card, color: brand.ink, textTransform: 'capitalize' },
  tripDelete: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },

  saveBlock: { gap: space.md },
  saveRow: { flexDirection: 'row', gap: space.sm },
  save: { flex: 1 },
});
