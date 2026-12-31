/**
 * What the three pages of the reminders are drawn with: the day as a block, the hour in the largest print, and one
 * orange button at the foot of the page, within reach of the thumb.
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Bookmark, CalendarClock, Plane, Sparkles, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../theme/brand.ts';
import { avatar } from '../theme/tokens.ts';
import { webState } from '../lib/spokenOnWeb.ts';
import type { ReminderTargetType } from '../services/reminders.ts';

export const REMINDER_SIDE = 20;
/** Quiet words on white and on the soft panel: 6.5:1 and 5.9:1. */
export const QUIET = '#5D5D64';

export const REMINDER_ICON: Record<ReminderTargetType, LucideIcon> = {
  custom: Sparkles,
  trip: Plane,
  plan_item: CalendarClock,
  saved_place: Bookmark,
};

export const dayOf = (iso: string, options: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleDateString(undefined, options);
export const hourOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** The day as on a calendar. It is only for the eye: whoever draws it says the date in words as well. */
export function ReminderDay({ iso, ground, on, large }: { iso: string; ground: string; on: string; large?: boolean }) {
  return (
    <View aria-hidden importantForAccessibility="no-hide-descendants" style={[s.day, large && s.dayLarge, { backgroundColor: ground }]}>
      <Text style={[large ? displayText(44) : s.number, { color: on }]} maxFontSizeMultiplier={1.3}>{dayOf(iso, { day: 'numeric' })}</Text>
      <Text style={[s.month, { color: on }]} maxFontSizeMultiplier={1.3}>{dayOf(iso, { month: 'short' })}</Text>
    </View>
  );
}

/** The bar over an ink head: the way back, what page this is, and at most one more button. */
export function ReminderBar({ title, onBack, children }: { title: string; onBack: () => void; children?: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[s.bar, { paddingTop: insets.top + 8 }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back" style={({ pressed }) => [look.round, pressed && look.pressed]} onPress={onBack} hitSlop={8}>
        <ArrowLeft size={22} strokeWidth={2.3} color={brand.paper} />
      </Pressable>
      <Text accessibilityRole="header" style={s.barTitle} numberOfLines={1}>{title}</Text>
      {children ?? <View style={s.barEnd} />}
    </View>
  );
}

/** The one main button of the page. While it is `busy` it draws a spinner beside its words, and keeps its name. */
export function ReminderDock({ label, icon: Icon, onPress, busy }: { label: string; icon: LucideIcon; onPress: () => void; busy?: boolean }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[s.dock, { paddingBottom: Math.max(insets.bottom, 14) }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={busy === undefined ? undefined : { busy }} {...webState({ busy })} disabled={busy} onPress={onPress}
        style={({ pressed }) => [look.main, s.dockButton, busy && look.off, pressed && look.pressed]}>
        {busy ? <ActivityIndicator size="small" color={brand.ink} /> : <Icon size={21} strokeWidth={2.4} color={brand.ink} style={{ flexShrink: 0 }} />}
        <Text style={look.mainText}>{label}</Text>
      </Pressable>
    </View>
  );
}

export const look = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  column: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: REMINDER_SIDE, gap: 16 },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.inkLine },
  lead: { ...voice.section, color: brand.ink, textAlign: 'center' },
  section: { ...voice.section, color: brand.ink },
  body: { fontSize: 17, lineHeight: 24, letterSpacing: -0.25, color: brand.ink },
  quiet: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: QUIET },
  main: {
    minHeight: 58, borderRadius: 29, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
    paddingHorizontal: 24, paddingVertical: 15, backgroundColor: brand.orange,
  },
  mainText: { ...voice.button, fontSize: 17, lineHeight: 22, fontWeight: '800', color: brand.ink, textAlign: 'center', flexShrink: 1 },
  second: {
    minHeight: 50, borderRadius: 25, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9,
    paddingHorizontal: 20, paddingVertical: 13, backgroundColor: brand.soft,
  },
  secondText: { ...voice.button, color: brand.ink, textAlign: 'center', flexShrink: 1 },
  off: { opacity: 0.5 },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },
});

const s = StyleSheet.create({
  day: { minWidth: 60, minHeight: 68, borderRadius: 18, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, paddingVertical: 8 },
  dayLarge: { minWidth: 88, minHeight: 100, borderRadius: corner.ticket },
  number: { fontSize: 27, lineHeight: 30, fontWeight: '900', letterSpacing: -1.1 },
  month: { fontSize: 15, lineHeight: 19, fontWeight: '800', letterSpacing: -0.3 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 8, backgroundColor: brand.ink },
  barTitle: { flex: 1, textAlign: 'center', ...voice.button, fontWeight: '800', color: brand.paper },
  barEnd: { width: avatar.s44, height: avatar.s44 },
  dock: { backgroundColor: brand.paper, paddingHorizontal: REMINDER_SIDE, paddingTop: 10 },
  dockButton: { width: '100%', maxWidth: 680, alignSelf: 'center' },
});
