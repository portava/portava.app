/**
 * Reminders list — /reminders
 *
 * Device-local reminders, split into Upcoming / Completed sections (mirrors
 * the Upcoming/Past pattern used by app/meetups/index.tsx). This screen has
 * no auth guard from a parent layout — it checks useSession() itself.
 */
import { RouteBackButton, returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import React, { useCallback, useState } from 'react';
import { View, Text, ScrollView, Pressable, ActivityIndicator, StyleSheet, useWindowDimensions } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Plus, BellOff, CheckCircle2, ChevronRight } from 'lucide-react-native';
import { AppHeader } from '../../src/components/ui/AppHeader.tsx';
import { EmptyState } from '../../src/components/ui/EmptyState.tsx';
import { TicketTear } from '../../src/components/ui/Ticket.tsx';
import { REMINDER_ICON, REMINDER_SIDE, ReminderDay, ReminderDock, dayOf, hourOf, look } from '../../src/components/reminderLook.tsx';
import { ReminderSession } from '../../src/components/ReminderSession.tsx';
import { useSession } from '../../src/context/SessionContext';
import { brand, corner, displayText, displayWidth, voice } from '../../src/theme/brand.ts';
import { color } from '../../src/theme/tokens';
import { spokenValue } from '../../src/lib/spokenValue.ts';
import { webName } from '../../src/lib/spokenOnWeb.ts';
import { loadReminders, type Reminder } from '../../src/services/reminders.ts';

const open = (reminder: Reminder) => router.push(`/reminders/${reminder.id}` as any);
/** Spoken after the title. */
const when = (overdue: boolean, at: string, hour: string, about?: string | null) =>
  `${overdue ? 'Overdue, ' : ''}${dayOf(at, FULL_DAY)}, ${hour}${about ? `, ${about}` : ''}`;
const isOverdue = (reminder: Reminder) => reminder.status === 'upcoming' && new Date(reminder.remindAt).getTime() < Date.now();
/** For the ear: the date in full. The day block is only for the eye. */
const FULL_DAY = { weekday: 'long', month: 'long', day: 'numeric' } as const;

/** The reminder that comes first, as a ticket: what, then the day and the hour as large as they go. Orange once it is overdue. */
function NextReminder({ reminder, current }: { reminder: Reminder; current: () => boolean }) {
  'use no memo'; const Icon = REMINDER_ICON[reminder.targetType];
  const overdue = isOverdue(reminder);
  const { width, fontScale } = useWindowDimensions(), hour = hourOf(reminder.remindAt);
  // The hour takes what the day block leaves of one line.
  const hourSize = Math.min(64, Math.floor((Math.min(width, 720) - 2 * REMINDER_SIDE - 44 - 106) / displayWidth(hour) / Math.min(1.3, Math.max(1, fontScale))));
  const words = overdue ? brand.ink : brand.paper, quiet = overdue ? brand.ink : brand.onInk, spoken = when(overdue, reminder.remindAt, hour, reminder.targetLabel);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={reminder.title}
      accessibilityValue={spokenValue(spoken)} {...webName(reminder.title, spoken)}
      onPress={() => current() && open(reminder)}
      style={({ pressed }) => [styles.ticket, overdue && styles.ticketLate, pressed && look.pressed]}>
      <View style={styles.ticketBody}>
        <Text style={[styles.ticketTitle, { color: words }]} numberOfLines={4}>{reminder.title}</Text>
        {/* Drawn from the right: what a screen reader says begins with the words, not with the block. */}
        <View style={styles.ticketWhen}>
          <Text style={[styles.ticketDay, { color: quiet }]}>
            {overdue ? 'Overdue, ' : ''}{dayOf(reminder.remindAt, { weekday: overdue ? 'short' : 'long' })}{'\n'}
            <Text style={[displayText(hourSize), { color: words }]} maxFontSizeMultiplier={1.3}>{hour}</Text>
          </Text>
          <ReminderDay large iso={reminder.remindAt} ground={overdue ? brand.ink : brand.orange} on={overdue ? brand.paper : brand.ink} />
        </View>
      </View>
      {reminder.targetLabel ? (
        <>
          <TicketTear ground={brand.paper} line={overdue ? '#7E2414' : '#5A5A62'} />
          <View style={styles.ticketFoot}>
            <Icon size={20} strokeWidth={2.2} color={words} />
            <Text style={[styles.ticketLabel, { color: words }]} numberOfLines={2}>{reminder.targetLabel}</Text>
            <ChevronRight size={21} strokeWidth={2.3} color={words} />
          </View>
        </>
      ) : null}
    </Pressable>
  );
}

function ReminderRow({ reminder, current }: { reminder: Reminder; current: () => boolean }) {
  'use no memo'; const Icon = REMINDER_ICON[reminder.targetType];
  const overdue = isOverdue(reminder), done = reminder.status === 'completed', spoken = when(overdue, reminder.remindAt, hourOf(reminder.remindAt), reminder.targetLabel);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={reminder.title}
      accessibilityValue={spokenValue(spoken)} {...webName(reminder.title, spoken)}
      style={({ pressed }) => [styles.row, pressed && look.pressed]} onPress={() => current() && open(reminder)}>
      {done ? <CheckCircle2 size={23} strokeWidth={2.2} color={color.success} /> : <ChevronRight size={21} strokeWidth={2.2} color={brand.secondary} />}
      <View style={styles.rowBody}>
        <Text style={styles.rowTitle} numberOfLines={3}>{reminder.title}</Text>
        <Text style={[look.quiet, overdue && styles.late]}>
          {overdue ? 'Overdue, ' : ''}{dayOf(reminder.remindAt, { weekday: 'long' })}, {hourOf(reminder.remindAt)}
        </Text>
        {reminder.targetLabel ? (
          <View style={styles.rowTarget}>
            <Icon size={16} strokeWidth={2.2} color={brand.ink} />
            <Text style={styles.rowTargetText} numberOfLines={1}>{reminder.targetLabel}</Text>
          </View>
        ) : null}
      </View>
      <ReminderDay iso={reminder.remindAt} ground={overdue ? brand.orange : brand.soft} on={brand.ink} />
    </Pressable>
  );
}

function SectionHeader({ title, count }: { title: string; count: number }) {
  return (
    <View style={styles.sectionHeader}>
      <Text accessibilityRole="header" style={look.section}>{title}</Text>
      <Text style={styles.count}>{count}</Text>
    </View>
  );
}

export default function RemindersScreen() {
  return <ReminderSession>{current => <OpenedScreen current={current} />}</ReminderSession>;
}

function OpenedScreen({ current }: { current: () => boolean }) {
  const insets = useSafeAreaInsets();
  const { isAuthed, configured } = useSession();
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!configured || !isAuthed || !current()) return;
    setLoading(true);
    const all = await loadReminders();
    if (!current()) return;
    all.sort((a, b) => new Date(a.remindAt).getTime() - new Date(b.remindAt).getTime());
    setReminders(all);
    setLoading(false);
  }, [configured, isAuthed, current]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!configured || !isAuthed) {
    return (
      <View style={[look.page, look.middle, { paddingTop: insets.top }]}>
        <Text style={look.lead}>Sign in to see your reminders.</Text>
        <View><RouteBackButton fallback="/" /></View>
      </View>
    );
  }

  const upcoming = reminders.filter((r) => r.status === 'upcoming');
  const completed = reminders.filter((r) => r.status === 'completed');

  return (
    <View style={look.page}>
      <AppHeader variant="detail" title="Reminders" onBack={() => returnToPreviousScreen('/(tabs)/passport')} />

      {loading ? (
        <View style={look.middle}><ActivityIndicator size="large" color={brand.orange} /></View>
      ) : reminders.length === 0 ? (
        <ScrollView contentContainerStyle={styles.empty}>
          <EmptyState icon={BellOff} title="No reminders yet" description="Create a reminder for a trip, a plan item, a saved place, or anything else you don't want to forget." />
        </ScrollView>
      ) : (
        <ScrollView contentContainerStyle={styles.list}>
          {upcoming.length > 0 && (
            <>
              <SectionHeader title="Upcoming" count={upcoming.length} />
              {upcoming.map((r, i) => i === 0 ? <NextReminder key={r.id} reminder={r} current={current} /> : <ReminderRow key={r.id} reminder={r} current={current} />)}
            </>
          )}
          {completed.length > 0 && (
            <>
              <SectionHeader title="Completed" count={completed.length} />
              {completed.map((r) => <ReminderRow key={r.id} reminder={r} current={current} />)}
            </>
          )}
        </ScrollView>
      )}
      <ReminderDock label={!loading && reminders.length === 0 ? 'Create your first reminder' : 'New reminder'} icon={Plus} onPress={() => { if (current()) router.push('/reminders/new' as any); }} />
    </View>
  );
}

const styles = StyleSheet.create({
  empty: { ...StyleSheet.flatten(look.column), flexGrow: 1, justifyContent: 'center' },
  list: { ...StyleSheet.flatten(look.column), paddingHorizontal: REMINDER_SIDE, paddingBottom: 32 },
  sectionHeader: { flexDirection: 'row', alignItems: 'baseline', gap: 10, paddingTop: 22, paddingBottom: 14 },
  count: { ...voice.section, color: '#5D5D64', fontVariant: ['tabular-nums'] },

  ticket: { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink, marginBottom: 12 },
  ticketLate: { backgroundColor: brand.orange },
  ticketBody: { padding: 22, gap: 20 },
  ticketTitle: { ...voice.section },
  ticketWhen: { flexDirection: 'row-reverse', justifyContent: 'flex-end', alignItems: 'center', gap: 16 },
  ticketDay: { ...voice.card, flexShrink: 1 },
  ticketFoot: { flexDirection: 'row', alignItems: 'center', gap: 11, paddingHorizontal: 22, paddingTop: 8, paddingBottom: 20 },
  ticketLabel: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35 },

  row: { flexDirection: 'row-reverse', alignItems: 'center', gap: 16, minHeight: 92, paddingVertical: 12 },
  rowBody: { flex: 1, gap: 3 },
  rowTitle: { ...voice.card, color: brand.ink },
  late: { fontWeight: '700', color: brand.strong },
  rowTarget: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 2 },
  rowTargetText: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
});
