/** Shapes the Compass pages share: a round button with words, a heading of a part, and the mark of a reply. */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type PressableProps, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { MapPin, Sparkles, type LucideIcon } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import { webState } from '../../lib/spokenOnWeb.ts';

/** What stands left and right of every Compass page. */
export const EDGE = 20;

const TONES = {
  main: { ground: brand.orange, words: brand.ink },
  ink: { ground: brand.ink, words: brand.paper },
  soft: { ground: brand.soft, words: brand.ink },
  paper: { ground: brand.paper, words: brand.ink },
  /** On ink. */
  onInk: { ground: brand.inkLine, words: brand.paper },
} as const;

/** Not to be pressed now: grey, with words one can still read. Orange at half strength looked like a button in pink. */
const OFF = { ground: brand.line, words: brand.secondary }, OFF_ON_INK = { ground: brand.inkLine, words: brand.onInk };

export type PillTone = keyof typeof TONES;

type PillProps = Omit<PressableProps, 'children' | 'style'> & {
  label: string;
  icon?: LucideIcon;
  /** An arrow onwards stands after the words. */
  iconLast?: boolean;
  tone?: PillTone;
  /** 50 points high, for the one action of a part. */
  large?: boolean;
  busy?: boolean;
  /** It stands on ink, which matters while it cannot be pressed. */
  dark?: boolean;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
};

/** A round button with words. Its accessible name is its words, unless the caller says more. */
export const Pill = React.forwardRef<View, PillProps>(function Pill({ label, icon: Icon, iconLast, tone = 'soft', large, busy, dark = tone === 'onInk', style, textStyle, disabled, accessibilityState, ...rest }, ref) {
  const { ground, words } = !disabled || busy ? TONES[tone] : dark ? OFF_ON_INK : OFF;
  const state = busy ? { ...accessibilityState, busy } : accessibilityState;
  return (
    <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={label} disabled={disabled} {...rest}
      accessibilityState={state} {...webState(state)}
      style={({ pressed }) => [s.pill, large && s.large, iconLast && s.turned, { backgroundColor: ground }, pressed && s.pressed, style]}>
      {busy ? <ActivityIndicator size="small" color={words} /> : Icon ? <Icon size={large ? 20 : 17} strokeWidth={2.3} color={words} /> : null}
      <Text style={[s.pillText, large && s.largeText, { color: words }, textStyle]}>{label}</Text>
    </Pressable>
  );
});

/** The heading of one part of a page. */
export function PartTitle({ children, note, style, color = brand.ink }: { children: string; note?: string | null; style?: StyleProp<ViewStyle>; color?: string }) {
  return (
    <View style={[s.part, style]}>
      <Text accessibilityRole="header" style={[s.partTitle, { color }]}>{children}</Text>
      {note ? <Text style={s.partNote}>{note}</Text> : null}
    </View>
  );
}

/**
 * Stands on ink where a place, or somebody, has no photograph of their own. A picture of the kind, as large as this and
 * under the name, would pass for that place or that person. `icon`: the sign of what it is, a place unless said.
 */
export function PlaceTicket({ icon: Icon = MapPin, style, testID }: { icon?: LucideIcon; style?: StyleProp<ViewStyle>; testID?: string }) {
  return (
    <View style={[s.place, style]} testID={testID}>
      <View style={StyleSheet.absoluteFill}><TicketShape width={84} height={58} tilted /></View>
      <View><Icon size={27} strokeWidth={2.2} color={brand.ink} /></View>
    </View>
  );
}

/** Who speaks: the small ticket of the logo and the name, above a reply. */
export function ReplyMark({ name }: { name: string }) {
  return (
    <View style={s.mark}>
      <View style={s.ticket}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={34} height={25} tilted /></View>
        <View><Sparkles size={14} strokeWidth={2.4} color={brand.ink} /></View>
      </View>
      <Text style={s.markName}>{name}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  pill: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 27, paddingHorizontal: 17, paddingVertical: 10, maxWidth: '100%' },
  turned: { flexDirection: 'row-reverse' },
  large: { minHeight: 54, paddingHorizontal: 22, paddingVertical: 13 },
  pillText: { ...voice.button, fontSize: 15, flexShrink: 1 },
  largeText: { fontSize: 16 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  part: { gap: 4 },
  partTitle: { ...voice.section },
  partNote: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  place: { width: 84, height: 58, alignItems: 'center', justifyContent: 'center' },
  mark: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  ticket: { width: 34, height: 25, alignItems: 'center', justifyContent: 'center' },
  markName: { ...voice.button, color: brand.ink },
});
