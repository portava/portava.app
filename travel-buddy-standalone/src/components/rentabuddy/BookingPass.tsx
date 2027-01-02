/**
 * The top of a booking: a pass that runs under the clock and changes with the booking. The city stands behind it while the
 * day is ahead, it is orange when it is this person's turn or the session runs, and it goes quiet once it is over.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { ArrowLeft } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { brand, corner, displayText } from '../../theme/brand.ts';
import { avatar, dot } from '../../theme/tokens.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { widthOf } from '../rentBuddy/widthOf.ts';
import { PAD, column, lastWord, lineSize } from './BookingKit.tsx';
import type { BookingMoment, PassTone } from './bookingMoment.ts';

interface Look { ground: string; words: string; accent: string; quiet: string; line: string; stub?: string; photo?: true; /** The clock above it. */ clock: 'light' | 'dark' }
const NIGHT: Look = { ground: brand.ink, words: brand.paper, accent: brand.accent, quiet: brand.onInk, line: '#6B6B73', clock: 'light' };
const SUN: Look = { ground: brand.orange, words: brand.ink, accent: brand.ink, quiet: brand.ink, line: 'rgba(20,20,22,0.55)', clock: 'dark' };
const LOOKS: Record<PassTone, Look> = {
  wait: NIGHT,
  held: NIGHT,
  ask: SUN,
  live: SUN,
  ahead: { ...NIGHT, photo: true },
  today: { ...NIGHT, photo: true, stub: brand.orange, line: 'rgba(20,20,22,0.55)' },
  done: { ground: brand.tint, words: brand.ink, accent: brand.strong, quiet: '#55555C', line: '#A9877D', clock: 'dark' },
  over: { ground: brand.soft, words: brand.ink, accent: brand.strong, quiet: '#55555C', line: '#A0A0A8', clock: 'dark' },
};
export const passClock = (tone: PassTone) => LOOKS[tone].clock;

/** Large facts of the pass. The first one may be long and gets the room. */
export interface PassFact { value: string; label: string }

export function BookingPass({ moment, status, city, about, facts, onBack, onHeight }: {
  moment: BookingMoment;
  /** The status in one or two words, as the lists say it. */
  status: string;
  city: string;
  about: string;
  facts: PassFact[];
  onBack: () => void;
  onHeight?: (height: number) => void;
}) {
  const { top } = useSafeAreaInsets();
  const { width: screen, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(720, screen));
  const look = LOOKS[moment.tone];
  const { lead, accent } = lastWord(moment.headline);
  const size = lineSize([lead ?? '', accent], width - 2 * PAD - 8, fontScale, 66, 34);
  const stub = look.stub ? SUN : look;
  const slim = width < 350; // the day, the hours and the group still stand side by side
  const live = moment.tone === 'live' || moment.tone === 'today';
  return (
    <View style={[column, s.pass, { backgroundColor: look.stub ?? look.ground }]} onLayout={(e) => { widthOf(setWidth)(e); onHeight?.(e.nativeEvent.layout.height); }}>
      <View style={[s.hero, look.photo && s.heroPhoto, { paddingTop: top + 8, backgroundColor: look.ground }]}>
        {look.photo ? <CityPhoto city={city} shade="hero" style={StyleSheet.absoluteFill} width={720} height={720} /> : null}
        <View style={s.top}>
          <Pressable accessibilityRole="button" accessibilityLabel="Go back" onPress={onBack} hitSlop={8} style={({ pressed }) => [s.back, pressed && s.pressed]}>
            <ArrowLeft size={22} strokeWidth={2.4} color={brand.ink} />
          </Pressable>
          <View style={[s.status, { backgroundColor: live || look.clock === 'dark' ? brand.ink : brand.paper }]}>
            {live ? <View style={s.now} /> : null}
            <Text style={[s.statusText, { color: live || look.clock === 'dark' ? brand.paper : brand.ink }]}>{status}</Text>
          </View>
        </View>
        <View style={s.words}>
          <TiltHeading lead={lead} accent={accent} size={size} color={look.words} accentColor={look.accent} />
          <Text style={[s.next, { color: look.words }]}>{moment.next}</Text>
        </View>
      </View>
      <TicketTear ground={brand.paper} line={look.line} size={26} />
      <View style={s.stub}>
        <Text style={[s.about, { color: stub.words }]}>{about}</Text>
        <View style={[s.facts, slim && s.factsSlim]}>
          {facts.map((fact, i) => (
            <View key={fact.label} style={i === 0 ? s.factWide : s.fact}>
              <Text style={[s.value, displayText(lineSize(fact.value.split(/\s+/), width - 2 * PAD, fontScale, slim ? 27 : 31, 16)), { color: stub.words }]}>{fact.value}</Text>
              <Text style={[s.label, { color: stub.quiet }]}>{fact.label}</Text>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  pass: { overflow: 'hidden', borderBottomLeftRadius: corner.card, borderBottomRightRadius: corner.card },
  hero: { paddingHorizontal: PAD, paddingBottom: 12 },
  heroPhoto: { minHeight: 440 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  back: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1, minHeight: 36, borderRadius: 18, paddingHorizontal: 16, paddingVertical: 6 },
  statusText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3, flexShrink: 1 },
  now: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: brand.orange },
  words: { flexGrow: 1, justifyContent: 'flex-end', paddingTop: 44, gap: 10 },
  next: { fontSize: 19, lineHeight: 26, fontWeight: '700', letterSpacing: -0.45 },
  stub: { paddingHorizontal: PAD, paddingTop: 4, paddingBottom: 24, gap: 14 },
  about: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 26, rowGap: 14 },
  factsSlim: { columnGap: 14 },
  fact: { gap: 2 },
  factWide: { gap: 2, flexGrow: 1 },
  value: { fontVariant: ['tabular-nums'] },
  label: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2 },
  pressed: { transform: [{ scale: 0.95 }], opacity: 0.88 },
});
