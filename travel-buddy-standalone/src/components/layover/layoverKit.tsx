/**
 * What the page of a layover is made of, so that its many parts read as one page and not as a stack of cards.
 *
 * The clock and the answer stand on ink at the top. Below it a chapter has its name in large print straight on the page,
 * and what belongs to it stands in soft panels without an outline. One orange band with ink words is an alarm; the pale
 * orange says "look at this first"; everything else is ink on white. Red words are only for what is wrong or late.
 */
import React from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { AlertTriangle, type LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';

/** The side margin of the page, and how wide its column gets on a large screen. */
export const GUTTER = 20;
export const COLUMN = 720;
/** Words that say something is late, missing or uncertain: 5:1 on white, 4.6:1 on the soft panel, 4.5:1 on the pale orange. */
export const WARN = brand.strong;
/** Quiet words: 6.5:1 on white, 5.9:1 on the soft panel. */
const QUIET = '#5D5D64';

export const lay = StyleSheet.create({
  column: { width: '100%', maxWidth: COLUMN, alignSelf: 'center' },

  /** What stands on its own inside a chapter. */
  panel: { backgroundColor: brand.soft, borderRadius: corner.card, padding: 20, gap: 10 },
  tint: { backgroundColor: brand.tint, borderRadius: corner.card, padding: 20, gap: 10 },
  ink: { backgroundColor: brand.ink, borderRadius: corner.card, padding: 20, gap: 10 },
  /** A step inside a panel. */
  inset: { backgroundColor: brand.paper, borderRadius: 20, padding: 16, gap: 6 },
  /** One entry of a list inside a panel, under a hairline. */
  entry: { borderTopWidth: 1, borderTopColor: '#DFE0E5', paddingTop: 14, marginTop: 4, gap: 6 },

  head: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  chapter: { ...voice.section, color: brand.ink },
  title: { ...voice.card, color: brand.ink, flex: 1 },
  lead: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  body: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.ink },
  quiet: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: QUIET },
  /** A name over a value or a row of choices. */
  label: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  warn: { fontSize: 15, lineHeight: 21, fontWeight: '700', letterSpacing: -0.2, color: WARN },

  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  /** One of several answers: white on a soft panel until it is chosen, and ink then. */
  chip: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, borderRadius: 23, paddingHorizontal: 17, paddingVertical: 11, backgroundColor: brand.paper },
  chipOn: { backgroundColor: brand.ink },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, flexShrink: 1 },
  chipTextOn: { color: brand.paper },

  /** The one orange button of a view. */
  main: { minHeight: 58, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, borderRadius: 29, paddingHorizontal: 24, paddingVertical: 15, backgroundColor: brand.orange },
  mainText: { ...voice.button, fontSize: 17, lineHeight: 22, fontWeight: '800', color: brand.ink, textAlign: 'center', flexShrink: 1 },
  button: { minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, borderRadius: 25, paddingHorizontal: 20, paddingVertical: 13, backgroundColor: brand.ink },
  buttonText: { ...voice.button, color: brand.paper, textAlign: 'center', flexShrink: 1 },
  /** Every other way on. White on a panel; `soft` on the page itself. */
  second: { minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, borderRadius: 25, paddingHorizontal: 20, paddingVertical: 13, backgroundColor: brand.paper },
  soft: { backgroundColor: brand.soft },
  secondText: { ...voice.button, color: brand.ink, textAlign: 'center', flexShrink: 1 },
  start: { alignSelf: 'flex-start' },
  off: { opacity: 0.5 },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },

  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 11, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 14, backgroundColor: brand.tint },
  alarm: { backgroundColor: brand.orange },
  calm: { backgroundColor: brand.paper },
  noticeText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  noticeIcon: { marginTop: 1 },
});

/** The look of a control while a finger is on it. */
export const press = (...styles: StyleProp<ViewStyle>[]) => ({ pressed }: { pressed: boolean }): StyleProp<ViewStyle> => [...styles, pressed && lay.pressed];

/** The name of a chapter, straight on the page, and what it holds. `name`: the page can go to it (`goToPart`). */
export function Chapter({ title, children, testID, style, name }: { title?: string; children: React.ReactNode; testID?: string; style?: StyleProp<ViewStyle>; name?: React.Ref<Text> }) {
  return (
    <View style={[k.chapter, style]} testID={testID}>
      {title ? <Text ref={name} accessibilityRole="header" style={[lay.chapter, name && toName]} {...(name && Platform.OS === 'web' ? { tabIndex: -1 } : null)}>{title}</Text> : null}
      {children}
    </View>
  );
}

/** Something to look at first: pale orange, or the full orange when there is no time to lose. */
export function Notice({ children, alarm, icon: Icon = AlertTriangle, testID, alert, style }: {
  children: React.ReactNode; alarm?: boolean; icon?: LucideIcon; testID?: string; alert?: boolean; style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[lay.notice, alarm && lay.alarm, style]}>
      <Icon size={22} strokeWidth={2.3} color={alarm ? brand.ink : WARN} style={lay.noticeIcon} />
      <Text style={lay.noticeText} testID={testID} accessibilityRole={alert ? 'alert' : undefined}>{children}</Text>
    </View>
  );
}

const TONES = {
  main: { box: lay.main, words: lay.mainText, ink: brand.ink },
  ink: { box: lay.button, words: lay.buttonText, ink: brand.paper },
  paper: { box: lay.second, words: lay.secondText, ink: brand.ink },
} as const;

/** A button of this page. While it is `busy` it draws a spinner beside its words, and keeps its name. */
export function LayButton({ label, onPress, tone = 'ink', icon: Icon, busy, disabled, testID, accessibilityLabel, style, textStyle }: {
  label: string; onPress: () => void; tone?: keyof typeof TONES; icon?: LucideIcon; busy?: boolean; disabled?: boolean;
  testID?: string; accessibilityLabel?: string; style?: StyleProp<ViewStyle>; textStyle?: StyleProp<TextStyle>;
}) {
  const look = TONES[tone];
  return (
    <Pressable
      onPress={onPress} disabled={disabled} testID={testID}
      accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled: !!disabled, ...(busy === undefined ? null : { busy }) }}
      style={({ pressed }) => [look.box, disabled && !busy && lay.off, pressed && lay.pressed, style]}
    >
      {busy ? <ActivityIndicator size="small" color={look.ink} /> : Icon ? <Icon size={20} strokeWidth={2.3} color={look.ink} style={{ flexShrink: 0 }} /> : null}
      <Text style={[look.words, textStyle]}>{label}</Text>
    </Pressable>
  );
}

const k = StyleSheet.create({
  chapter: { gap: 14 },
});
/** A browser leaves this much above a name that the page has gone to, and draws no ring around it: it is no control. */
const toName = Platform.OS === 'web' ? ({ scrollMarginTop: 14, outlineStyle: 'none' } as object) : null;
