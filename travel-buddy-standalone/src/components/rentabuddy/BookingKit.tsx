/**
 * What the pages of a booking share, from the Buddy's profile to the review: large headings, a day as a block, the lines
 * of a price, the panels of a booking and the column all of it stands in.
 */
import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type TextProps, type TextStyle, type ViewStyle } from 'react-native';
import { ArrowRight, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText, displayWidth, voice } from '../../theme/brand.ts';
import { formatISODay } from '../../lib/dateTime/formatters.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

/** The distance of the words from the edge of the screen. */
export const PAD = 20;
/** On a wide screen a page of a booking stays a column in the middle. */
export const column = { width: '100%', maxWidth: 720, alignSelf: 'center' } as const satisfies ViewStyle;
/** For the scrolling part of a page with a bar over its foot. In a browser the Tab key brings what it reaches into view: above the bar, not under it. */
export const aboveBar = (bar: number): ViewStyle | null => (Platform.OS === 'web' ? { scrollPaddingBottom: bar + 12 } as ViewStyle : null);
/** Words that say something is lost or refused, 6:1 on white and 5.6:1 on the soft ground. */
export const DANGER = '#B3261E';
/** The button that calls for help, with white words: 5.4:1. The same red on every page of a booking. */
export const HELP = '#C0392B';

/** The largest size, up to `most`, at which each of these lines stays on one line. The phone multiplies it by its own print size, so
 * that is taken off first: a headline that already fills the width does not grow past it. */
export function lineSize(lines: readonly string[], width: number, fontScale: number, most: number, least = 30): number {
  const longest = Math.max(...lines.map(displayWidth));
  const print = Math.max(1, fontScale);
  return Math.max(Math.round(least / print), Math.min(most, Math.floor(width / longest / print)));
}

/** The room that a sum of one line needs at this size: the row it stands in goes on below before the sum breaks. */
export const roomFor = (sum: string, size: number, fontScale: number): number => Math.ceil(displayWidth(sum) * 0.93 * size * Math.max(1, fontScale)); // figures are narrower than the letters it is measured for

/** Large print whose longest word always stands on one line: an amount or a city is never cut or broken, at any print size of
 * the phone. `inset` is the room beside it, on both sides together. `byDay`: a DayBlock is part of that room, and grows with the print. */
export function Big({ children, most, inset, byDay, style, ...rest }: TextProps & { children: string; most: number; inset: number; byDay?: boolean }) {
  const { width, fontScale } = useWindowDimensions();
  const room = Math.min(width, 720) - inset - (byDay ? Math.max(0, 41 * fontScale - 50) : 0);
  return <Text {...rest} style={[displayText(lineSize(children.split(/\s+/), room, fontScale, most, 20)), style]}>{children}</Text>;
}

/** The last word hangs, the words before it hold still. */
export function lastWord(words: string): { lead: string | undefined; accent: string } {
  const said = words.trim(), cut = said.lastIndexOf(' ');
  return { lead: cut > 0 ? said.slice(0, cut) : undefined, accent: said.slice(cut + 1) };
}

export function Heading({ children, right, style }: { children: string; right?: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const { width, fontScale } = useWindowDimensions();
  const size = lineSize(children.split(/\s+/), Math.min(width, 720) - 2 * PAD, fontScale, 27, 14); // smaller only where a word would be wider than the page
  return (
    <View style={[s.heading, style]}>
      <Text accessibilityRole="header" style={[s.headingText, size < 27 && { fontSize: size, lineHeight: Math.round(size * 1.148) }]}>{children}</Text>
      {right}
    </View>
  );
}

/** A part of a page: a large heading and what belongs to it, on the page itself and in no box. */
export function Section({ title, right, children, style, testID }: React.PropsWithChildren<{ title?: string; right?: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string }>) {
  return (
    <View style={[s.section, style]} testID={testID}>
      {title ? <Heading right={right}>{title}</Heading> : null}
      {children}
    </View>
  );
}

/** A part that stands on a ground of its own, so that its words and its buttons are seen to belong together. */
export function Panel({ title, icon: Icon, children, style, testID }: React.PropsWithChildren<{ title?: string; icon?: LucideIcon; style?: StyleProp<ViewStyle>; testID?: string }>) {
  return (
    <View style={[s.panel, style]} testID={testID}>
      {title ? (
        <View style={s.panelHead}>
          {Icon ? <Icon size={23} strokeWidth={2.3} color={brand.ink} /> : null}
          <Text accessibilityRole="header" style={s.panelTitle}>{title}</Text>
        </View>
      ) : null}
      {children}
    </View>
  );
}

/** `lead`: said first and larger. `quiet`: said beside something. `strong`: a fact. `danger`: refused or lost. */
export function Words({ as = 'body', style, ...rest }: TextProps & { as?: 'lead' | 'body' | 'quiet' | 'strong' | 'danger' }) {
  return <Text {...rest} style={[s[as], style]} />;
}

/** One thing about a booking or an option of it: an icon and a line in large plain print. */
export function Line({ icon: Icon, children, on = brand.ink, style, words }: React.PropsWithChildren<{ icon: LucideIcon; on?: string; style?: StyleProp<ViewStyle>; words?: StyleProp<TextStyle> }>) {
  return (
    <View style={[s.line, style]}>
      <View style={s.lineIcon}><Icon size={21} strokeWidth={2.2} color={on} /></View>
      <Text style={[s.lineText, { color: on }, words]}>{children}</Text>
    </View>
  );
}

/** What is paid for, and how much. The last line is the sum. */
export function PriceLine({ label, value, sum, on = brand.ink, quiet = brand.secondary }: { label: string; value: string; sum?: boolean; on?: string; quiet?: string }) {
  return (
    <View style={s.price}>
      <Text style={[sum ? s.sumLabel : s.priceLabel, { color: sum ? on : quiet }]}>{label}</Text>
      {sum ? <Big most={32} inset={4 * PAD} style={[s.sumValue, { color: on }]}>{value}</Big> : <Text style={[s.priceValue, { color: on }]}>{value}</Text>}
    </View>
  );
}

/** One of several offers, in as many words as it needs, and the way to it. */
export function OfferRow({ label, onPress, onPanel, chosen }: { label: string; onPress: () => void; /** On a soft panel. */ onPanel?: boolean; /** Where several can be picked. */ chosen?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} {...(chosen === undefined ? undefined : { accessibilityState: { selected: chosen }, ...webState({ selected: chosen }) })} onPress={onPress} style={({ pressed }) => [s.offer, onPanel && s.offerOnPanel, chosen && s.offerChosen, pressed && s.pressed]}>
      <Text style={[s.strong, s.offerText, chosen && { color: brand.paper }]}>{label}</Text>
      {chosen === undefined ? <ArrowRight size={21} strokeWidth={2.3} color={brand.ink} /> : null}
    </Pressable>
  );
}

const GROUND = {
  ink: { ground: brand.ink, day: brand.paper, words: brand.accent },
  orange: { ground: brand.orange, day: brand.ink, words: brand.ink },
  soft: { ground: brand.soft, day: brand.ink, words: brand.secondary },
  paper: { ground: brand.paper, day: brand.ink, words: brand.strong },
} as const;

/** A date the way a calendar on the wall shows it. `date` is a day (YYYY-MM-DD); without one it says that it is open. */
export function DayBlock({ date, tone = 'ink', below, style }: { date: string | null | undefined; tone?: keyof typeof GROUND; /** The hour, where it is known. */ below?: string | null; style?: StyleProp<ViewStyle> }) {
  const look = GROUND[tone];
  const part = (options: Intl.DateTimeFormatOptions) => formatISODay(date!, 'en', options);
  return (
    <View style={[s.day, { backgroundColor: look.ground }, style]}>
      {date ? (
        <>
          <Text style={[s.dayWord, { color: look.words }]}>{part({ weekday: 'short' })}</Text>
          <Text style={[s.dayNumber, { color: look.day }]}>{part({ day: 'numeric' })}</Text>
          <Text style={[s.dayWord, { color: look.day }]}>{part({ month: 'short' })}</Text>
        </>
      ) : <Text style={[s.dayWord, { color: look.day, textAlign: 'center' }]}>Any day</Text>}
      {below ? <Text style={[s.dayWord, { color: look.words }]}>{below}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  heading: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 12, rowGap: 4 },
  headingText: { ...voice.section, color: brand.ink, flexShrink: 1 },
  section: { paddingHorizontal: PAD, marginTop: 40, gap: 14 },
  panel: { marginHorizontal: PAD, marginTop: 28, borderRadius: corner.card, padding: PAD, gap: 12, backgroundColor: brand.soft },
  panelHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  panelTitle: { ...voice.card, color: brand.ink, flex: 1 },
  lead: { fontSize: 19, lineHeight: 27, fontWeight: '600', letterSpacing: -0.4, color: brand.ink },
  body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  quiet: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: '#5E5E65' },
  strong: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  danger: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: DANGER },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  lineIcon: { height: 25, justifyContent: 'center' },
  lineText: { fontSize: 18, lineHeight: 25, fontWeight: '700', letterSpacing: -0.4, flex: 1 },
  price: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 16 },
  priceLabel: { fontSize: 16, lineHeight: 24, letterSpacing: -0.2, flexShrink: 1 },
  priceValue: { fontSize: 16, lineHeight: 24, fontWeight: '700', letterSpacing: -0.2, fontVariant: ['tabular-nums'], marginLeft: 'auto' },
  sumLabel: { ...voice.card, flexShrink: 1 },
  sumValue: { fontVariant: ['tabular-nums'], marginLeft: 'auto' },
  offer: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, borderRadius: corner.ticket, paddingHorizontal: 18, paddingVertical: 14, backgroundColor: brand.soft },
  offerOnPanel: { backgroundColor: brand.paper },
  offerChosen: { backgroundColor: brand.ink },
  offerText: { flex: 1 },
  pressed: { transform: [{ scale: 0.98 }], opacity: 0.88 },
  day: { minWidth: 66, minHeight: 82, borderRadius: 20, paddingHorizontal: 8, paddingVertical: 9, alignItems: 'center', justifyContent: 'center' },
  dayWord: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.1 },
  dayNumber: { ...displayText(31), letterSpacing: -1.2, fontVariant: ['tabular-nums'] },
});
