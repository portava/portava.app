/**
 * What stands in the place of the whole app while a person cannot be let in: the waiting moment, and the pages of
 * AgeGate and AccountStatusGate.
 *
 * They are legal and safety pages. The headline says what is the case in the largest print, the reason and the next
 * step stand below it in large plain words, and what can be done lies at the foot, always in reach. Nothing here
 * closes the page: whoever draws it decides when it goes.
 */
import React from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText } from '../theme/brand.ts';
import { color } from '../theme/tokens.ts';
import { FitHeading, headlineOf, headlineSize } from './auth/FitHeading.tsx';
import { ARRIVAL_COLUMN, HERO_CORNER } from './auth/PhotoHero.tsx';
import { RoundButton } from './auth/RoundButton.tsx';
import { FrontStatusBar } from './ui/FrontStatusBar.tsx';
import { RumaziMark } from './ui/RumaziMark.tsx';
import { DANGER, DANGER_GROUND } from './ui/formKit.tsx';

/** Between the words and the edge of the screen. */
const EDGE = 24;
/** The largest print of a gate. It also stands on wide screens, where the room alone would allow twice as much. */
const MOST = 74;
/** A window lower than this has its headline in smaller print and longer lines, so that the reason below it is in sight. */
const LOW = 480, MOST_LOW = 44, LETTERS_LOW = 24;
/** The smallest phones: the same lines, a little smaller, so that the reason is not all under the buttons. */
const SHORT = 620, MOST_SHORT = 48;

interface GatePageProps {
  title: string;
  /**
   * The last word hangs at the angle of the logo. Only for a message that is neutral: never for a suspension, a ban, a
   * refusal, or an account that is gone.
   */
  hangs?: boolean;
  /** The reason and the next step. */
  children: React.ReactNode;
  /** The buttons, and what went wrong with one of them. */
  foot: React.ReactNode;
}

export function GatePage({ title, hangs = false, children, foot }: GatePageProps) {
  const { width, height, fontScale } = useWindowDimensions();
  const room = Math.min(width, ARRIVAL_COLUMN) - 2 * EDGE;
  const low = height < LOW, max = low ? MOST_LOW : height < SHORT ? MOST_SHORT : MOST, letters = low ? LETTERS_LOW : undefined;
  const { lines } = headlineOf(title, letters);
  // In a low window, or with very large print, the buttons would leave no room to read in. There they follow the words.
  const pinned = height / Math.max(1, fontScale) >= LOW;
  const actions = <View style={s.actions}>{foot}</View>;
  return (
    <View style={s.page}>
      <FrontStatusBar style="light" />
      <SafeAreaView edges={['top']} style={s.ink}>
        <View style={[s.column, s.top]}><RumaziMark size={34} inverse /></View>
      </SafeAreaView>
      <ScrollView style={s.scroll} contentContainerStyle={s.content} bounces={false}>
        <View style={[s.ink, s.head, low && s.headLow]}>
          <View style={s.column}>
            {hangs ? <FitHeading title={title} width={room} max={max} letters={letters} color={brand.paper} /> : (
              <Text accessibilityRole="header" accessibilityLabel={title} style={[displayText(headlineSize(lines, room, max, fontScale)), s.still]}>
                {lines.join('\n')}
              </Text>
            )}
          </View>
        </View>
        <View style={[s.column, s.words]}>{children}</View>
        {pinned ? null : <SafeAreaView edges={['bottom']} style={s.after}>{actions}</SafeAreaView>}
      </ScrollView>
      {pinned ? <SafeAreaView edges={['bottom']} style={s.foot}>{actions}</SafeAreaView> : null}
    </View>
  );
}

/** What is the case, and what follows from it. */
export function GateText({ children, selectable }: { children: React.ReactNode; selectable?: boolean }) {
  return <Text selectable={selectable} style={s.text}>{children}</Text>;
}

/** A sentence that decides something, on a ground of its own: a last day, or what to send and what never to send. */
export function GateNote({ icon: Icon, children }: { icon: LucideIcon; children: React.ReactNode }) {
  return (
    <View style={s.note}>
      <View style={s.noteIcon}><Icon size={22} color={brand.ink} strokeWidth={2.2} /></View>
      <Text style={s.noteText}>{children}</Text>
    </View>
  );
}

/** What went wrong with the button below it. */
export function GateError({ children }: { children: React.ReactNode }) {
  return <Text style={s.error} accessibilityRole="alert">{children}</Text>;
}

/** The ways on beside the main one. Side by side where both have room, one under the other where they have not. */
export function GateSecond({ children }: { children: React.ReactNode }) {
  return <View style={s.second}>{children}</View>;
}

export function GateSecondButton(props: { title: string; onPress: () => void; busy?: boolean; disabled?: boolean }) {
  return <RoundButton look="soft" style={s.secondButton} {...props} />;
}

/** Before it is known whether somebody may come in. The same ground as the page they come from and the one they go to. */
export function GateWait() {
  return (
    <View style={s.wait}>
      <FrontStatusBar style="light" />
      <RumaziMark size={76} inverse />
      <ActivityIndicator accessible accessibilityLabel="Loading" color={brand.onInk} />
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  ink: { backgroundColor: brand.ink },
  column: { width: '100%', maxWidth: ARRIVAL_COLUMN, alignSelf: 'center', paddingHorizontal: EDGE },
  top: { paddingTop: 16, paddingBottom: 6 },
  scroll: { flex: 1 },
  content: { flexGrow: 1 },
  head: { paddingTop: 28, paddingBottom: 28, borderBottomLeftRadius: HERO_CORNER, borderBottomRightRadius: HERO_CORNER },
  headLow: { paddingTop: 8, paddingBottom: 20 },
  still: { color: brand.paper },
  words: { flexGrow: 1, paddingTop: 26, paddingBottom: 24, gap: 16 },
  text: { fontSize: 19, lineHeight: 28, fontWeight: '500', letterSpacing: -0.35, color: brand.ink },
  note: { flexDirection: 'row', gap: 14, borderRadius: corner.ticket, backgroundColor: brand.soft, padding: 18 },
  noteIcon: { paddingTop: 1 },
  noteText: { flex: 1, fontSize: 17, lineHeight: 25, letterSpacing: -0.25, color: brand.ink },
  foot: { backgroundColor: brand.paper, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.haze },
  after: { paddingBottom: 8 },
  actions: { width: '100%', maxWidth: ARRIVAL_COLUMN, alignSelf: 'center', paddingHorizontal: EDGE, paddingTop: 14, paddingBottom: 14, gap: 10 },
  second: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  secondButton: { flexGrow: 1, flexShrink: 1, minWidth: '46%' },
  error: {
    borderRadius: 18, overflow: 'hidden', paddingHorizontal: 16, paddingVertical: 12, backgroundColor: DANGER_GROUND,
    fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: DANGER,
  },
  wait: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 26, backgroundColor: brand.ink },
});
