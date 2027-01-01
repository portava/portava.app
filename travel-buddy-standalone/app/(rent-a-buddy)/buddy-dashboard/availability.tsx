import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, StyleSheet, Alert } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { CalendarDays } from 'lucide-react-native';
import { TravelErrorState } from '../../../src/components/primitives';
import { brand } from '../../../src/theme/brand.ts';
import { FieldLabel, SettingsButton, ToggleRow } from '../../../src/components/settings/SettingsUI.tsx';
import { Choices, FootButton, FormPage, PickField, Question } from '../../../src/components/rentabuddy/BookingForm.tsx';
import { column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { Stepper, WeekGrid } from '../../../src/components/buddyWork/WorkForm.tsx';
import { Slab, WorkLoading } from '../../../src/components/buddyWork/WorkKit.tsx';
import * as rentABuddy from '../../../src/services/rentABuddy';
import { bookingErrorCopy, changeNotice, noReply, notAvailableNow, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors';
import { GlobalCalendarPicker } from '../../../src/components/selectors/GlobalCalendarPicker';
import { fromISODate, formatDisplayDate } from '../../../src/lib/dateTime/formatters';
import { weekdayKeyFromISODate } from '../../../src/lib/weekdayFromISODate';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKS_AHEAD = 8;
const DAY_OF_WEEK: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 0 };

function nextOccurrences(dayName: string, weeks: number): string[] {
  const target = DAY_OF_WEEK[dayName];
  if (target === undefined) return [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const offset = (target - today.getDay() + 7) % 7;
  const dates: string[] = [];
  for (let w = 0; w < weeks; w++) {
    const d = new Date(today);
    d.setDate(today.getDate() + offset + w * 7);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    dates.push(`${y}-${m}-${day}`);
  }
  return dates;
}
const TIME_BLOCKS = [
  { key: 'morning', label: 'Morning', hours: '6am–12pm' },
  { key: 'afternoon', label: 'Afternoon', hours: '12pm–6pm' },
  { key: 'evening', label: 'Evening', hours: '6pm–10pm' },
  { key: 'latenight', label: 'Late Night', hours: '10pm–2am' },
];
const NOTICE_OPTIONS = ['1 hour', '2 hours', '4 hours', '24 hours'];
const BUFFER_OPTIONS = ['None', '30 min', '1 hour'];
const chips = (options: string[]) => options.map((key) => ({ key, label: key }));
const shownDate = (iso: string) => { if (!iso) return null; const d = fromISODate(iso); return d ? formatDisplayDate(d) : iso; };

export default function BuddyAvailabilityScreen() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Saving sends eight weeks and all settings: from a schedule that was not read it would switch every day off.
  const [error, setError] = useState<string | null>(null);
  const saveLockRef = useRef(false);
  const [availableNow, setAvailableNow] = useState(false), storedNow = useRef<boolean | null>(null); // what is stored, or null when that is not known: only a changed switch is sent, or an hour that ended meanwhile would start again without an end
  const [grid, setGrid] = useState<Record<string, Record<string, boolean>>>({});
  const [notice, setNotice] = useState('2 hours');
  const [buffer, setBuffer] = useState('30 min');
  const [maxPerDay, setMaxPerDay] = useState(3);
  const [vacStart, setVacStart] = useState('');
  const [vacEnd, setVacEnd] = useState('');
  const [showVacPicker, setShowVacPicker] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await rentABuddy.getDashboardAvailability();
    setLoading(false);
    setError(res.ok ? null : bookingErrorCopy(res.error, 'Please try again.'));
    if (res.ok) {
      const g: Record<string, Record<string, boolean>> = {};
      res.data.availability.forEach((a) => {
        DAYS.forEach((d) => { g[d] = g[d] ?? {}; });
        // Derive the weekday from the ISO date parts in LOCAL time.
        // `new Date('YYYY-MM-DD')` parses as UTC midnight, so in negative-UTC
        // timezones toLocaleDateString shifted every row back one weekday and
        // the reloaded grid didn't match what was saved.
        const dayKey = weekdayKeyFromISODate(a.date);
        if (!dayKey) return;
        a.timeSlots.forEach((slot) => {
          if (!g[dayKey]) g[dayKey] = {};
          g[dayKey][slot] = a.isAvailable;
        });
      });
      if (Object.keys(g).length > 0) setGrid(g);
      const st = res.data.settings;
      if (st) {
        setAvailableNow(!!st.availableNow); storedNow.current = !!st.availableNow;
        if (st.minNoticeHours != null) {
          const idx = [1, 2, 4, 24].indexOf(st.minNoticeHours);
          if (idx >= 0) setNotice(NOTICE_OPTIONS[idx]);
        }
        if (st.bufferMinutes != null) {
          const idx = [0, 30, 60].indexOf(st.bufferMinutes);
          if (idx >= 0) setBuffer(BUFFER_OPTIONS[idx]);
        }
        if (st.maxBookingsPerDay != null) setMaxPerDay(st.maxBookingsPerDay);
        setVacStart(st.blockedFrom ?? '');
        setVacEnd(st.blockedTo ?? '');
      }
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  function toggleSlot(day: string, block: string) {
    setGrid((prev) => {
      const dayCopy = { ...(prev[day] ?? {}) };
      dayCopy[block] = !dayCopy[block];
      return { ...prev, [day]: dayCopy };
    });
  }

  function setDayAll(day: string, val: boolean) {
    setGrid((prev) => {
      const next: Record<string, boolean> = {};
      TIME_BLOCKS.forEach((b) => { next[b.key] = val; });
      return { ...prev, [day]: next };
    });
  }

  async function handleSave() {
    if (saveLockRef.current) return;
    saveLockRef.current = true;
    setSaving(true);
    const switched = availableNow === storedNow.current ? undefined : availableNow;
    try {
      const entries: Array<{ date: string; timeSlots: string[]; isAvailable: boolean }> = [];
      DAYS.forEach((day) => {
        const slots = Object.entries(grid[day] ?? {})
          .filter(([, on]) => on)
          .map(([k]) => k);
        // Send an entry for every date in the window — not just "on" days.
        // isAvailable:false entries upsert the existing DB row to "off", so
        // previously saved slots are cleared when a buddy deselects a day.
        nextOccurrences(day, WEEKS_AHEAD).forEach((date) => {
          entries.push({ date, timeSlots: slots, isAvailable: slots.length > 0 });
        });
      });
      const [gridRes, settingsRes] = await Promise.all([
        rentABuddy.setDashboardAvailability(entries),
        rentABuddy.setAvailabilitySettings({
          availableNow: switched,
          minNoticeHours: NOTICE_OPTIONS.indexOf(notice) >= 0
            ? [1, 2, 4, 24][NOTICE_OPTIONS.indexOf(notice)]
            : undefined,
          bufferMinutes: BUFFER_OPTIONS.indexOf(buffer) >= 0
            ? [0, 30, 60][BUFFER_OPTIONS.indexOf(buffer)]
            : undefined,
          maxBookingsPerDay: maxPerDay,
          // '' clears a previously saved blocked range on the server
          blockedFrom: vacStart.trim(),
          blockedTo: vacEnd.trim(),
        }),
      ]);
      if (switched !== undefined) storedNow.current = settingsRes.ok ? switched : null; // the page can stay open: without a clear reply the next save says it again
      const nowStored = settingsRes.ok ? settingsRes.data.availableNow : undefined, ended = nowStored === false && availableNow; // the chosen time was over: the switch shows it, unless it was touched while this was being saved
      if (nowStored !== undefined) { storedNow.current = nowStored; setAvailableNow((shown) => (shown === availableNow ? nowStored : shown)); }
      if (gridRes.ok && settingsRes.ok) {
        Alert.alert('Saved', ended ? 'Your availability has been updated. Your time as "available right now" is over, so travelers no longer see you as free now.' : 'Your availability has been updated.', [
          { text: 'OK', onPress: () => { if (router.canGoBack()) router.back(); } },
        ]);
      } else {
        const failed = [gridRes, settingsRes].filter((r) => !r.ok), held = gridRes.ok && !settingsRes.ok ? notAvailableNow(settingsRes.error) : null; if (held) { if (!settingsRes.ok && settingsRes.error === 'payout_setup_required') setAvailableNow(false); Alert.alert(...held); return; }
        Alert.alert(...changeNotice(failed.find((r) => !noReply(r)) ?? failed[0], 'There was a problem', 'Could not save availability.', REPEAT_IS_SAFE));
      }
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  }

  const header = <BuddyPageHeader inColumn title="Availability" onBack={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')} />;
  if (loading || error) {
    return (
      <View style={s.page}>
        {header}
        {loading ? <WorkLoading label="Loading availability…" tall={96} rows={4} />
          : <View style={[column, { paddingTop: 16 }]}><TravelErrorState title="Couldn't load your availability" sub={error ?? undefined} onRetry={() => { void load(); }} /></View>}
      </View>
    );
  }

  return (
    <FormPage header={header} foot={<FootButton label={saving ? 'Saving…' : 'Save availability'} ready={!saving} busy={saving} onPress={handleSave} />}>
      {/* Available Now */}
      <Slab style={s.now}>
        <ToggleRow title="Available Right Now" subtitle="Show travelers you can meet today" value={availableNow} onValueChange={setAvailableNow} />
      </Slab>

      {/* Weekly grid. All seven days fit: scrolled sideways, Sunday lay hidden. */}
      <Question title="Weekly schedule" hint="Tap cells to mark available time blocks. Tap a day name to toggle the whole day.">
        <Slab>
          <WeekGrid days={DAYS} parts={TIME_BLOCKS} isOn={(d, part) => grid[d]?.[part] ?? false} onToggle={toggleSlot} onDay={setDayAll} say={(d, part) => `${d}, ${part.label}`} />
        </Slab>
      </Question>

      {/* Minimum notice */}
      <Question title="Minimum notice" hint="How much advance notice do you need before a booking?">
        <Choices options={chips(NOTICE_OPTIONS)} chosen={notice} onPick={setNotice} />
      </Question>

      {/* Buffer time */}
      <Question title="Buffer between bookings" hint="Time you need between back-to-back bookings.">
        <Choices options={chips(BUFFER_OPTIONS)} chosen={buffer} onPick={setBuffer} />
      </Question>

      {/* Max bookings */}
      <Question title="Max bookings per day">
        <Stepper value={String(maxPerDay)} less="One booking less per day" more="One booking more per day"
          onLess={() => setMaxPerDay((v) => Math.max(1, v - 1))} onMore={() => setMaxPerDay((v) => Math.min(10, v + 1))} />
      </Question>

      {/* Blocked dates */}
      <Question title="Vacation / blocked dates" hint="Block a date range when you're away.">
        <View style={s.pair}>
          <View style={s.half}>
            <FieldLabel>From</FieldLabel>
            <PickField icon={CalendarDays} value={shownDate(vacStart)} empty="Select date" onPress={() => setShowVacPicker(true)} />
          </View>
          <View style={s.half}>
            <FieldLabel>To</FieldLabel>
            <PickField icon={CalendarDays} value={shownDate(vacEnd)} empty="Select date" onPress={() => setShowVacPicker(true)} />
          </View>
        </View>
        {(vacStart || vacEnd) ? <SettingsButton small label="Clear blocked dates" onPress={() => { setVacStart(''); setVacEnd(''); }} /> : null}
        <GlobalCalendarPicker
          visible={showVacPicker}
          mode="range"
          value={{ start: vacStart || null, end: vacEnd || null }}
          title="Blocked dates"
          onConfirm={({ start, end }) => {
            setVacStart(start ?? '');
            setVacEnd(end ?? '');
            setShowVacPicker(false);
          }}
          onCancel={() => setShowVacPicker(false)}
        />
      </Question>
    </FormPage>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  now: { paddingVertical: 8, paddingHorizontal: 4 },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  half: { flexGrow: 1, flexBasis: 148, gap: 7 },
});
