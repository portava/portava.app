/** The parts that the pages of events and meetups are put together from: a section, the buttons, the bar at the foot. */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type PressableProps, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

/** The distance of the words of these pages from the edge of the screen. */
export const PAGE_EDGE = 24;
/** Something that failed, on paper: 5.9:1. */
export const FAULT = '#B3261E';

/** A chapter of a page. */
export function Section({ title, right, children, style, ...rest }: ViewProps & { title?: string; right?: React.ReactNode }) {
  return (
    <View style={[s.section, style]} {...rest}>
      {title ? (
        <View style={s.sectionHead}>
          <Text accessibilityRole="header" style={s.sectionTitle}>{title}</Text>
          {right}
        </View>
      ) : null}
      {children}
    </View>
  );
}

const TONES = {
  orange: { ground: brand.orange, words: brand.ink },
  ink: { ground: brand.ink, words: brand.paper },
  light: { ground: brand.paper, words: brand.ink },
  soft: { ground: brand.soft, words: brand.ink },
  raised: { ground: brand.inkLine, words: brand.paper },
  danger: { ground: '#FBE9E7', words: FAULT },
  /** Something that takes away, on ink: 7.6:1. */
  warn: { ground: brand.inkLine, words: '#FFB4A6' },
} as const;
export type Tone = keyof typeof TONES;

interface PillButtonProps extends Omit<PressableProps, 'children' | 'style'> {
  label: string;
  tone?: Tone;
  icon?: LucideIcon;
  /** Behind the words. */
  trailing?: LucideIcon;
  /** Draws the wheel in place of the words. The button keeps its spoken name. */
  busy?: boolean;
  /** As wide as its words and 46 tall, for a place inside a panel. */
  small?: boolean;
  ref?: React.Ref<View>;
  style?: StyleProp<ViewStyle>;
}

/** The round button of these pages. The main one of a view is `orange`. */
export function PillButton({ label, tone = 'orange', icon: Icon, trailing: Trailing, busy, small, ref, style, disabled, accessibilityLabel, accessibilityState, ...rest }: PillButtonProps) {
  const { ground, words } = TONES[tone];
  const state = { ...(busy === undefined ? null : { busy }), ...(disabled ? { disabled: true } : null), ...accessibilityState };
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={state} {...webState(state, rest.accessibilityRole)}
      disabled={disabled}
      style={({ pressed }) => [s.pill, small && s.pillSmall, { backgroundColor: ground }, disabled && !busy && s.off, pressed && s.pressed, style]}
      {...rest}
    >
      {busy ? <ActivityIndicator size="small" color={words} /> : (
        <>
          {Icon ? <Icon size={small ? 18 : 20} color={words} strokeWidth={2.4} /> : null}
          <Text style={[s.pillText, small && s.pillTextSmall, { color: words }]}>{label}</Text>
          {Trailing ? <Trailing size={small ? 17 : 19} color={words} strokeWidth={2.4} /> : null}
        </>
      )}
    </Pressable>
  );
}

/** `glass` lies on a photograph, `soft` on paper, `raised` on ink. */
const ROUND = {
  glass: { ground: 'rgba(20,20,22,0.62)', ink: brand.paper },
  soft: { ground: brand.soft, ink: brand.ink },
  ink: { ground: brand.ink, ink: brand.paper },
  raised: { ground: brand.inkLine, ink: brand.paper },
} as const;

interface RoundButtonProps extends Omit<PressableProps, 'children' | 'style'> {
  label: string;
  icon: LucideIcon;
  on?: keyof typeof ROUND;
  tint?: string;
  fill?: string;
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** An icon in a circle of 44 points. */
export function RoundButton({ label, icon: Icon, on = 'soft', tint, fill = 'transparent', busy, disabled, accessibilityState, style, ...rest }: RoundButtonProps) {
  const { ground, ink } = ROUND[on];
  const state = { ...(busy === undefined ? null : { busy }), ...(disabled ? { disabled: true } : null), ...accessibilityState };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={state} {...webState(state, rest.accessibilityRole)}
      disabled={disabled}
      hitSlop={6}
      style={({ pressed }) => [s.round, { backgroundColor: ground }, pressed && s.pressed, style]}
      {...rest}
    >
      {busy ? <ActivityIndicator size="small" color={ink} /> : <Icon size={21} color={tint ?? ink} fill={fill} strokeWidth={2.3} />}
    </Pressable>
  );
}

/** The bar with the main action. It lies over the end of the page. */
export function FootBar({ bottom, children, style, ...rest }: ViewProps & { /** The safe area under it. */ bottom: number }) {
  return <View style={[s.foot, { paddingBottom: bottom + 14 }, style]} {...rest}>{children}</View>;
}

/** What the bar says where there is nothing to do. */
export function FootNote({ icon: Icon, children, alert }: { icon?: LucideIcon; children: React.ReactNode; alert?: boolean }) {
  return (
    <View style={s.note}>
      {Icon ? <Icon size={20} color={brand.ink} strokeWidth={2.3} /> : null}
      <Text style={s.noteText} {...(alert ? { accessibilityRole: 'alert' as const, accessibilityLiveRegion: 'polite' as const } : null)}>{children}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  section: { paddingHorizontal: PAGE_EDGE, marginTop: 44, gap: 16 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  sectionTitle: { ...voice.section, color: brand.ink, flexShrink: 1 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  off: { opacity: 0.5 },
  pill: { minHeight: 56, borderRadius: 28, paddingHorizontal: 24, paddingVertical: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  pillSmall: { minHeight: 46, borderRadius: 23, paddingHorizontal: 18, paddingVertical: 11, alignSelf: 'flex-start' },
  pillText: { ...voice.button, fontSize: 17, lineHeight: 21, fontWeight: '800', flexShrink: 1, textAlign: 'center' },
  pillTextSmall: { fontSize: 15, lineHeight: 19 },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center' },
  foot: {
    position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: brand.paper, paddingHorizontal: 16, paddingTop: 14,
    borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, shadowColor: brand.ink, shadowOpacity: 0.12, shadowRadius: 24, shadowOffset: { width: 0, height: -6 }, elevation: 12,
  },
  note: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, paddingHorizontal: 10 },
  noteText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, flexShrink: 1, textAlign: 'center' },
});
