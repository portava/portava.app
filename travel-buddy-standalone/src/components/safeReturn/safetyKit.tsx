/**
 * What the pages and sheets for getting home safely are drawn with. Nothing here plays: no hanging word, no picture, no
 * motion but the press of a button. The print is large, the words stand at 7:1 or more, and red belongs to emergency help
 * alone: it is the only red block on a page, so that nobody has to look for it. A missed check-in is orange.
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { AlertTriangle, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

/** White words on it 5.1:1; against ink and against white it stands out by 3.6:1 and more. */
export const EMERGENCY = '#D22C20';
/** Quiet words: 7.3:1 on white, 6.6:1 on the soft panel. */
export const SAFE_QUIET = '#55555C';

export const safety = StyleSheet.create({
  column: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  panel: { backgroundColor: brand.soft, borderRadius: corner.card, padding: 20, gap: 12 },
  ink: { backgroundColor: brand.ink, borderRadius: corner.card, padding: 20, gap: 14 },
  inset: { backgroundColor: brand.paper, borderRadius: 20, padding: 16, gap: 6 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  /** The largest words of a page or a sheet. */
  headline: { ...displayText(34), color: brand.ink },
  chapter: { ...voice.section, color: brand.ink },
  title: { ...voice.card, color: brand.ink },
  body: { fontSize: 17, lineHeight: 24, letterSpacing: -0.25, color: brand.ink },
  strong: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  quiet: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: SAFE_QUIET },
  onInk: { color: brand.paper },
  onInkQuiet: { color: brand.onInk },
  wait: { flexDirection: 'row', alignItems: 'center', gap: 12 },

  button: { minHeight: 58, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 11, borderRadius: 29, paddingHorizontal: 22, paddingVertical: 15 },
  buttonText: { ...voice.button, fontSize: 17, lineHeight: 22, fontWeight: '800', textAlign: 'center', flexShrink: 1 },
  off: { opacity: 0.5 },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },

  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 14, backgroundColor: brand.tint },
  alarm: { backgroundColor: brand.orange },
  noticeText: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  noticeIcon: { marginTop: 1 },
});

const TONES = {
  /** The main action on ink. */
  paper: { box: { backgroundColor: brand.paper }, on: brand.ink },
  /** The main action on white. */
  ink: { box: { backgroundColor: brand.ink }, on: brand.paper },
  /** Every other way on, on white. */
  soft: { box: { backgroundColor: brand.soft }, on: brand.ink },
  /** The same on ink. */
  dim: { box: { backgroundColor: brand.inkLine }, on: brand.paper },
  /** Emergency help, and nothing else. */
  emergency: { box: { backgroundColor: EMERGENCY }, on: brand.paper },
} as const;

/** A large button. While it is `busy` it draws a spinner in place of its icon, and keeps its words and its name. */
export function SafetyButton({ label, onPress, tone, icon: Icon, busy, disabled, testID, accessibilityLabel, style, textStyle, children }: {
  label: string; onPress: () => void; tone: keyof typeof TONES; icon?: LucideIcon; busy?: boolean; disabled?: boolean;
  testID?: string; accessibilityLabel?: string; style?: StyleProp<ViewStyle>; textStyle?: StyleProp<TextStyle>; children?: React.ReactNode;
}) {
  const look = TONES[tone];
  const state = { ...(disabled === undefined ? null : { disabled }), ...(busy === undefined ? null : { busy }) };
  return (
    <Pressable
      onPress={onPress} disabled={disabled} testID={testID}
      accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={state} {...webState({ busy })}
      style={({ pressed }) => [safety.button, look.box, disabled && !busy && safety.off, pressed && safety.pressed, style]}
    >
      {busy ? <ActivityIndicator size="small" color={look.on} /> : Icon ? <Icon size={22} strokeWidth={2.4} color={look.on} style={{ flexShrink: 0 }} /> : null}
      <Text style={[safety.buttonText, { color: look.on }, textStyle]}>{label}</Text>
      {children}
    </Pressable>
  );
}

/** What has to be seen before anything else. Its words are read out as soon as they appear when they are an `alert`. */
export function SafetyNotice({ children, alarm, icon: Icon = AlertTriangle, alert, polite, testID, style, action }: {
  children: React.ReactNode; alarm?: boolean; icon?: LucideIcon; alert?: boolean; polite?: boolean; testID?: string; style?: StyleProp<ViewStyle>; action?: React.ReactNode;
}) {
  return (
    <View style={[safety.notice, alarm && safety.alarm, style]} testID={testID}>
      <Icon size={24} strokeWidth={2.4} color={brand.ink} style={safety.noticeIcon} />
      <View style={kit.words}>
        <Text style={[safety.noticeText, kit.whole]} accessibilityRole={alert ? 'alert' : undefined} accessibilityLiveRegion={polite ? 'polite' : undefined}>{children}</Text>
        {action}
      </View>
    </View>
  );
}

const kit = StyleSheet.create({
  words: { flex: 1, gap: 12 },
  whole: { flex: undefined },
});
