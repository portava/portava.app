/**
 * Reminder detail — /reminders/[id]
 *
 * View, edit, snooze, complete/reopen, and delete a single device-local
 * reminder. No auth guard is inherited from a parent layout — this screen
 * checks useSession() itself, per the reminder-system brief.
 */
import { RouteBackButton, returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import React, { useCallback, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator, Alert, Platform, useWindowDimensions,
} from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Trash2, CheckCircle2, RotateCcw, ChevronRight, Clock, Pencil } from 'lucide-react-native';
import { KeyboardSafeView } from '../../src/components/ui/KeyboardSafeView.tsx'; import { sayReminderHasNoAlert } from '../../src/lib/reminderWithoutAlert.ts';
import { DatePickerField } from '../../src/components/DateTimePickerField';
import { lookupSavedPlaceKind } from '../../src/services/savedPlaces.ts';
import { usePrivateFocusEffect } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { needsSavedPlaceKind, savedPlacePath } from '../../src/lib/savedPlaceDestination.ts';
import { ReminderSession } from '../../src/components/ReminderSession.tsx';
import { useSession } from '../../src/context/SessionContext';
import { FieldInput, choice, field } from '../../src/components/ui/formKit.tsx';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { TiltHeading } from '../../src/components/ui/TiltHeading.tsx';
import { REMINDER_ICON, REMINDER_SIDE, ReminderBar, ReminderDock, dayOf, hourOf, look } from '../../src/components/reminderLook.tsx';
import { brand, corner, displayText, displayWidth, voice } from '../../src/theme/brand.ts';
import {
  getReminder, editReminder, snoozeReminder, completeReminder, reopenReminder, deleteReminder,
  type Reminder, type ReminderTargetType,
} from '../../src/services/reminders.ts';

const TARGET_ROUTE: Record<Exclude<ReminderTargetType, 'custom'>, (r: Reminder) => string | null> = {
  trip: (r) => `/trip/${r.targetId}`,
  plan_item: (r) => `/plan/${r.tripId}`,
  saved_place: (r) => savedPlacePath(r.targetId, r.savedPlaceKind),
};

const SNOOZE_OPTIONS: Array<{ label: string; minutes: number }> = [
  { label: '1 hour', minutes: 60 },
  { label: '1 day', minutes: 60 * 24 },
];

function combineDateAndTime(date: Date, time: Date): Date {
  const combined = new Date(date);
  combined.setHours(time.getHours(), time.getMinutes(), 0, 0);
  return combined;
}

export default function ReminderDetailScreen() {
  return <ReminderSession>{current => <OpenedScreen current={current} />}</ReminderSession>;
}

function OpenedScreen({ current }: { current: () => boolean }) {
  const insets = useSafeAreaInsets();
  const { isAuthed, configured } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();

  const [reminder, setReminder] = useState<Reminder | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const lookup = React.useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  const [targetError, setTargetError] = useState('');

  usePrivateFocusEffect(useCallback(() => {
    setChecking(false);
    setTargetError('');
    return () => {
      lookup.current?.abort();
      lookup.current = null;
    };
  }, [id]));

  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState<Date | null>(null);
  const [time, setTime] = useState<Date | null>(null);

  const load = useCallback(async () => {
    if (!id || !current()) return;
    if (!configured || !isAuthed) return;
    setLoading(true);
    const r = await getReminder(id);
    if (!current()) return;
    setReminder(r);
    if (r) {
      setTitle(r.title);
      setNote(r.note ?? '');
      const d = new Date(r.remindAt);
      setDate(d);
      setTime(d);
    }
    setLoading(false);
  }, [configured, isAuthed, id, current]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const inFlight = React.useRef(false);
  async function update(work: () => Promise<Reminder | null | void>) {
    if (!current() || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const result = await work();
      if (!current()) return;
      if (result === undefined) { returnToPreviousScreen('/reminders'); return; }
      if (!result) { setReminder(null); return; }
      setReminder(result);
      setEditing(false);
      if (result.status === 'upcoming' && !result.notificationId) {
        await sayReminderHasNoAlert(current);
      }
    } catch {
      if (current()) Alert.alert('Could not update reminder', 'Check the reminder and try again.');
    } finally {
      inFlight.current = false;
      if (current()) setBusy(false);
    }
  }

  async function handleSaveEdit() {
    if (!reminder || !current() || busy) return;
    if (!title.trim()) {
      Alert.alert('Add a title', 'This reminder needs a title.');
      return;
    }
    if (!date || !time) {
      Alert.alert('Pick a date and time', 'Choose when you want to be reminded.');
      return;
    }
    const remindAt = combineDateAndTime(date, time);
    if (remindAt.getTime() <= Date.now() && reminder.status === 'upcoming') {
      Alert.alert('That time has passed', 'Pick a date and time in the future.');
      return;
    }
    await update(() => editReminder(reminder.id, {
      title: title.trim(),
      note: note.trim() || null,
      remindAt: remindAt.toISOString(),
    }));
  }

  async function handleSnooze(minutes: number) {
    if (!reminder || !current() || busy) return;
    const newAt = new Date(Date.now() + minutes * 60_000);
    await update(() => snoozeReminder(reminder.id, newAt.toISOString()));
  }

  async function handleToggleComplete() {
    if (!reminder || !current() || busy) return;
    await update(() => reminder.status === 'upcoming'
      ? completeReminder(reminder.id)
      : reopenReminder(reminder.id));
  }

  function confirmDelete() {
    if (!reminder || !current() || busy) return;
    const doDelete = () => update(() => deleteReminder(reminder.id));
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm('Delete this reminder? This cannot be undone.')) doDelete();
      return;
    }
    Alert.alert('Delete reminder', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: doDelete },
    ]);
  }

  async function openTarget(item: Reminder, path: string) {
    if (!current() || lookup.current) return;
    if (item.targetType !== 'saved_place' || !needsSavedPlaceKind(item.targetId, item.savedPlaceKind)) {
      router.push(path as never);
      return;
    }
    const controller = new AbortController();
    lookup.current = controller;
    setChecking(true);
    setTargetError('');
    try {
      const kind = await lookupSavedPlaceKind(item.targetId, controller.signal);
      if (!current() || controller.signal.aborted) return;
      const destination = kind === 'ambiguous' ? null : savedPlacePath(item.targetId, kind);
      if (destination) router.push(destination as never);
      else setTargetError('More than one match. Open Saved Places to choose.');
    } catch {
      if (current() && !controller.signal.aborted) setTargetError('Could not check this place. Tap the name to retry.');
    } finally {
      if (lookup.current === controller) {
        lookup.current = null;
        if (current()) setChecking(false);
      }
    }
  }

  const { width, fontScale } = useWindowDimensions();

  if (!configured || !isAuthed) {
    return (
      <View style={[look.page, look.middle, { paddingTop: insets.top }]}>
        <Text style={look.lead}>Sign in to view this reminder.</Text>
        <View><RouteBackButton fallback="/" /></View>
      </View>
    );
  }

  if (loading) {
    return (
      <View style={[look.page, look.middle, { paddingTop: insets.top }]}>
        <ActivityIndicator size="large" color={brand.orange} />
      </View>
    );
  }

  const back = () => returnToPreviousScreen('/reminders');
  if (!reminder) {
    return (
      <View style={look.page}>
        <FrontStatusBar style="light" />
        <ReminderBar title="Reminder" onBack={back} />
        <View style={look.middle}><Text style={look.lead}>This reminder no longer exists.</Text></View>
      </View>
    );
  }

  const Icon = REMINDER_ICON[reminder.targetType];
  const targetRoute = reminder.targetType !== 'custom' ? TARGET_ROUTE[reminder.targetType]?.(reminder) : null;
  const upcoming = reminder.status === 'upcoming', overdue = upcoming && new Date(reminder.remindAt).getTime() < Date.now();
  const hour = hourOf(reminder.remindAt), weekday = dayOf(reminder.remindAt, { weekday: 'long' });
  const room = Math.min(width, 720) - 2 * REMINDER_SIDE, scale = Math.max(1, fontScale);
  const hourSize = Math.min(104, Math.floor(room / displayWidth(hour) / scale)), daySize = Math.min(66, Math.floor((room * 0.62) / displayWidth(weekday) / scale));

  return (
    <View style={look.page}>
      <FrontStatusBar style="light" />
      <ReminderBar title="Reminder" onBack={back}>
        <Pressable accessibilityRole="button" accessibilityLabel="Delete reminder" style={({ pressed }) => [look.round, pressed && look.pressed]} onPress={confirmDelete} hitSlop={8}>
          <Trash2 size={20} strokeWidth={2.2} color={brand.paper} />
        </Pressable>
      </ReminderBar>

      <KeyboardSafeView style={styles.kav} contentContainerStyle={styles.scrollContent}>
        {/* What, and when: on ink, as large as they go. */}
        <View style={styles.sky}>
          <View style={[look.column, styles.skyIn]}>
            {!upcoming || overdue ? (
              <View style={[styles.sign, overdue && styles.signLate]}>
                {overdue ? <Clock size={18} strokeWidth={2.4} color={brand.ink} /> : <CheckCircle2 size={18} strokeWidth={2.4} color={brand.ink} />}
                <Text style={styles.signText}>{overdue ? 'Overdue' : 'Completed'}</Text>
              </View>
            ) : null}
            <Text style={styles.title}>{reminder.title}</Text>
            {editing ? null : (
              <View accessible accessibilityLabel={`${dayOf(reminder.remindAt, { weekday: 'long', month: 'long', day: 'numeric' })} · ${hour}`}>
                <Text style={[displayText(hourSize), styles.hour]}>{hour}</Text>
                <View style={styles.dayRow}>
                  <TiltHeading accent={weekday} size={daySize} />
                  <Text style={styles.date}>{dayOf(reminder.remindAt, { month: 'long', day: 'numeric' })}</Text>
                </View>
              </View>
            )}
          </View>
        </View>

        <View style={[look.column, styles.body]}>
        {reminder.targetLabel && (
          <Pressable
            style={({ pressed }) => [styles.targetRow, pressed && look.pressed]}
            disabled={!targetRoute || checking}
            accessibilityRole="button"
            accessibilityLabel={reminder.targetLabel} accessibilityState={{ disabled: !targetRoute || checking, busy: checking }}
            onPress={() => { if (targetRoute) void openTarget(reminder, targetRoute); }}
          >
            {checking ? <ActivityIndicator color={brand.ink} /> : <Icon size={24} strokeWidth={2.1} color={brand.ink} />}
            <Text style={styles.targetText} numberOfLines={2}>{reminder.targetLabel}</Text>
            {targetRoute ? <ChevronRight size={22} strokeWidth={2.3} color={brand.ink} /> : null}
          </Pressable>
        )}

        {targetError ? <Text accessibilityRole="alert" style={field.error}>{targetError}</Text> : null}

        {editing ? (
          <>
            <View style={styles.group}>
              <Text style={field.label}>Title</Text>
              <FieldInput accessibilityLabel="Title" value={title} onChangeText={setTitle} />
            </View>
            <View style={styles.pair}>
              <View style={styles.half}>
                <Text style={field.label}>Date</Text>
                <DatePickerField label="Date" value={date} onChange={setDate} minimumDate={new Date()} placeholder="Pick a date" mode="date" />
              </View>
              <View style={styles.half}>
                <Text style={field.label}>Time</Text>
                <DatePickerField label="Time" value={time} onChange={setTime} placeholder="Pick a time" mode="time" />
              </View>
            </View>
            <View style={styles.group}>
              <Text style={field.label}>Note</Text>
              <FieldInput accessibilityLabel="Note" value={note} onChangeText={setNote} multiline />
            </View>
            <View style={styles.editActions}>
              <Pressable accessibilityRole="button" style={({ pressed }) => [look.second, styles.cancel, pressed && look.pressed]} onPress={() => setEditing(false)} disabled={busy}>
                <Text style={look.secondText}>Cancel</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Save" accessibilityState={{ busy }} style={({ pressed }) => [look.main, styles.save, busy && look.off, pressed && look.pressed]} onPress={handleSaveEdit} disabled={busy}>
                {busy ? <ActivityIndicator color={brand.ink} /> : <Text style={look.mainText}>Save</Text>}
              </Pressable>
            </View>
          </>
        ) : (
          <>
            {reminder.note ? <Text style={styles.noteText}>{reminder.note}</Text> : null}

            <View style={choice.row}>
              {upcoming && SNOOZE_OPTIONS.map((opt) => (
                <Pressable accessibilityRole="button" key={opt.minutes} style={({ pressed }) => [look.second, pressed && look.pressed]} onPress={() => handleSnooze(opt.minutes)} disabled={busy}>
                  <Clock size={19} strokeWidth={2.2} color={brand.ink} />
                  <Text style={look.secondText}>Snooze {opt.label}</Text>
                </Pressable>
              ))}
              <Pressable accessibilityRole="button" style={({ pressed }) => [look.second, pressed && look.pressed]} onPress={() => setEditing(true)}>
                <Pencil size={18} strokeWidth={2.2} color={brand.ink} />
                <Text style={look.secondText}>Edit</Text>
              </Pressable>
            </View>

            <Text style={look.quiet}>This reminder is kept on this device only, not in your account.</Text>
          </>
        )}
        </View>
      </KeyboardSafeView>
      {editing ? null : <ReminderDock label={upcoming ? 'Mark complete' : 'Reopen'} icon={upcoming ? CheckCircle2 : RotateCcw} busy={busy} onPress={handleToggleComplete} />}
    </View>
  );
}

const styles = StyleSheet.create({
  kav: { flex: 1 },
  scrollContent: { flexGrow: 1, paddingBottom: 28 },
  sky: { backgroundColor: brand.ink, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  skyIn: { paddingHorizontal: REMINDER_SIDE, paddingTop: 20, paddingBottom: 26, gap: 18 },
  sign: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 7, borderRadius: 18, paddingHorizontal: 13, paddingVertical: 7, backgroundColor: brand.paper },
  signLate: { backgroundColor: brand.orange },
  signText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3, color: brand.ink },
  title: { ...displayText(34), color: brand.paper },
  hour: { color: brand.paper },
  dayRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 18, rowGap: 4, marginTop: 4 },
  date: { ...voice.section, color: brand.paper },

  body: { paddingHorizontal: REMINDER_SIDE, paddingTop: 22, gap: 22 },
  targetRow: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 68, backgroundColor: brand.soft, borderRadius: corner.ticket, paddingHorizontal: 18, paddingVertical: 16 },
  targetText: { ...voice.card, flex: 1, color: brand.ink },
  noteText: { fontSize: 19, lineHeight: 27, fontWeight: '500', letterSpacing: -0.35, color: brand.ink },
  group: { gap: 9 },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  half: { flexGrow: 1, flexBasis: 150, gap: 9 },
  editActions: { flexDirection: 'row', gap: 10, marginTop: 6 },
  cancel: { minHeight: 58, borderRadius: 29 },
  save: { flex: 1 },
});
