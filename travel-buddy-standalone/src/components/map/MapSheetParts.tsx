/**
 * MapSheetParts: the one look of every sheet that rises over the map.
 *
 * It is ui/SheetParts on the dark ground of the map (theme/mapChrome.ts): a rounded top of 28, the name in large print
 * on the left, a round close button on the right, rows with bold words, and one main button at the foot. What is chosen
 * is white with ink; orange is for the main button and for what is live now, always with ink on it.
 *
 * These are parts and no container: how a sheet opens, closes, follows a finger and holds the focus stays with the sheet.
 */
import React from 'react';
import {
  ActivityIndicator, Pressable, StyleSheet, Text, useWindowDimensions, View,
  type AccessibilityRole, type AccessibilityState, type AccessibilityValue, type StyleProp, type ViewStyle,
} from 'react-native';
import { ArrowLeft, Check, X, type LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { avatar, icon, maxTextScale, radius } from '../../theme/tokens.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import { mapInk, mapLook } from './mapLook.ts'; import { webState } from '../../lib/spokenOnWeb.ts';

/** The room between the edge of a sheet and its words. */
export const MAP_SHEET_PAD = 20;
/** In a wide window a sheet stays a column in the middle. */
export const MAP_SHEET_WIDTH = 560;

export const mapSheet = StyleSheet.create({
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: mapChrome.scrim },
  /** The sheet itself. */
  page: {
    width: '100%',
    maxWidth: MAP_SHEET_WIDTH,
    alignSelf: 'center',
    backgroundColor: mapChrome.surface,
    borderTopLeftRadius: corner.card,
    borderTopRightRadius: corner.card,
    borderTopWidth: 1,
    borderColor: mapChrome.hairlineStrong,
  },
  /** A group of rows, or a piece of information, on the sheet. */
  group: { borderRadius: corner.ticket, backgroundColor: mapChrome.surfaceRaised, overflow: 'hidden' },
  /** Words. */
  lead: { fontSize: 16, lineHeight: 23, fontWeight: '500', letterSpacing: -0.2, color: mapInk.words },
  text: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: mapInk.quiet },
  small: { fontSize: 13, lineHeight: 18, letterSpacing: -0.1, color: mapInk.quiet },
  strong: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: mapInk.words },
});

export function MapSheetGrip() {
  return <View style={s.grip} accessibilityElementsHidden importantForAccessibility="no" />;
}

/** As large and as round as the close button. */
export function MapSheetRound({ icon: Icon, label, onPress, disabled, testID, style }: {
  icon: LucideIcon; label: string; onPress: () => void; disabled?: boolean; testID?: string; style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      style={({ pressed }) => [s.round, pressed && mapLook.pressed, disabled && mapLook.off, style]} onPress={onPress} disabled={disabled} hitSlop={6}
      accessibilityRole="button" accessibilityLabel={label} testID={testID}
    >
      <Icon size={21} color={mapInk.words} strokeWidth={2.3} />
    </Pressable>
  );
}

export function MapSheetHeader({ title, subtitle, onClose, closeLabel = 'Close', closeTestID, onBack, backLabel = 'Back', right, style }: {
  title: string;
  /** Under the name: what the sheet is about. */
  subtitle?: string | null;
  onClose?: () => void; closeLabel?: string; closeTestID?: string;
  /** On the second step of a sheet. */
  onBack?: () => void; backLabel?: string;
  /** An action beside the close button. */
  right?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  // Beside large words there is no room for it: it goes below them.
  const below = useWindowDimensions().fontScale > 1.25;
  return (
    <View style={[s.header, style]}>
      {onBack ? <MapSheetRound icon={ArrowLeft} label={backLabel} onPress={onBack} /> : null}
      <View style={s.headerWords}>
        <Text accessibilityRole="header" style={s.title} maxFontSizeMultiplier={maxTextScale.title}>{title}</Text>
        {subtitle ? <Text style={s.subtitle}>{subtitle}</Text> : null}
        {below && right ? <View style={s.rightBelow}>{right}</View> : null}
      </View>
      {below ? null : right}
      {onClose ? <MapSheetRound icon={X} label={closeLabel} onPress={onClose} testID={closeTestID} /> : null}
    </View>
  );
}

/** Drawn only: the row around it is the switch, for a finger and for a screen reader. */
export function MapSwitch({ on }: { on: boolean }) {
  return (
    <View style={[s.track, on && s.trackOn]} pointerEvents="none">
      <View style={[s.knob, on && s.knobOn]}>{on ? <Check size={13} color={mapChrome.textOnDark} strokeWidth={3.4} /> : null}</View>
    </View>
  );
}

export interface MapSheetRowProps {
  icon?: LucideIcon;
  /** The colour of the thing on the map: the ring around its sign, as on its pin. */
  tint?: string;
  /** In place of the icon. */
  mark?: React.ReactNode;
  label: string;
  sub?: string | null;
  /** At the end of the row: a switch, a check, a word. */
  trailing?: React.ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  chosen?: boolean;
  accessibilityRole?: AccessibilityRole;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: AccessibilityState;
  accessibilityValue?: AccessibilityValue;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export function MapSheetRow({
  icon: Icon, tint, mark, label, sub, trailing, onPress, disabled, chosen, accessibilityRole = 'button',
  accessibilityLabel, accessibilityHint, accessibilityState, accessibilityValue, testID, style,
}: MapSheetRowProps) {
  const words = chosen ? brand.ink : mapInk.words;
  const body = (
    <>
      {mark ?? (Icon ? (
        <View style={[s.sign, tint ? { borderColor: tint, borderWidth: 2.5 } : null, chosen && s.signChosen]}><Icon size={18} color={words} strokeWidth={2.3} /></View>
      ) : null)}
      <View style={s.rowWords}>
        <Text style={[s.rowLabel, { color: words }]}>{label}</Text>
        {sub ? <Text style={[s.rowSub, chosen && s.rowSubChosen]}>{sub}</Text> : null}
      </View>
      {trailing}
    </>
  );
  if (!onPress) return <View style={[s.row, style]} testID={testID}>{body}</View>;
  return (
    <Pressable
      style={({ pressed }) => [s.row, chosen && s.rowChosen, pressed && !chosen && s.rowPressed, disabled && mapLook.off, style]}
      onPress={onPress} disabled={disabled} testID={testID}
      accessibilityRole={accessibilityRole} accessibilityLabel={accessibilityLabel ?? [label, sub].filter(Boolean).join(', ')} accessibilityHint={accessibilityHint}
      accessibilityState={accessibilityState} accessibilityValue={accessibilityValue}
    >
      {body}
    </Pressable>
  );
}

/** `main`: the one thing to do in the sheet. */
export type MapSheetButtonTone = 'main' | 'light' | 'quiet' | 'danger';
const BUTTON_WORDS: Record<MapSheetButtonTone, string> = { main: brand.ink, light: brand.ink, quiet: mapInk.words, danger: mapInk.accent };

export function MapSheetButton({
  label, onPress, tone = 'main', icon: Icon, busy, disabled, small, accessibilityLabel, accessibilityHint, accessibilityState, testID, style,
}: {
  label: string; onPress: () => void; tone?: MapSheetButtonTone; icon?: LucideIcon;
  /** Draws that it is at work, and keeps its name. `disabled` switches it off. */
  busy?: boolean; disabled?: boolean;
  /** As wide as its words. */
  small?: boolean;
  accessibilityLabel?: string; accessibilityHint?: string; accessibilityState?: AccessibilityState;
  testID?: string; style?: StyleProp<ViewStyle>;
}) {
  const words = BUTTON_WORDS[tone];
  return (
    <Pressable
      style={({ pressed }) => [s.button, s[tone], small && s.buttonSmall, disabled && !busy && mapLook.off, pressed && mapLook.pressed, style]}
      onPress={onPress} disabled={disabled} testID={testID}
      accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityHint={accessibilityHint}
      accessibilityState={accessibilityState ?? { disabled: !!disabled, busy: !!busy }}
    >
      {busy ? <ActivityIndicator size="small" color={words} /> : (
        <>
          {Icon ? <Icon size={small ? 17 : 19} color={words} strokeWidth={2.3} /> : null}
          <Text style={[s.buttonText, small && s.buttonTextSmall, { color: words }]}>{label}</Text>
        </>
      )}
    </Pressable>
  );
}

/** A heading inside a sheet. */
export function MapSheetLabel({ children, right, style }: { children: string; right?: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[s.label, style]}>
      <Text accessibilityRole="header" style={s.labelText}>{children}</Text>
      {right}
    </View>
  );
}

/** One of several to choose from: white with ink once it is chosen. */
export function MapChoice({ label, icon: Icon, chosen, onPress, disabled, accessibilityRole = 'button', accessibilityLabel, accessibilityHint, accessibilityState, testID, style }: {
  label: string; icon?: LucideIcon; chosen: boolean; onPress: () => void; disabled?: boolean;
  accessibilityRole?: AccessibilityRole; accessibilityLabel?: string; accessibilityHint?: string; accessibilityState?: AccessibilityState;
  testID?: string; style?: StyleProp<ViewStyle>;
}) {
  const words = chosen ? brand.ink : mapInk.words;
  return (
    <Pressable
      style={({ pressed }) => [s.choice, chosen && s.choiceOn, pressed && mapLook.pressed, disabled && mapLook.off, style]}
      onPress={onPress} disabled={disabled} testID={testID}
      accessibilityRole={accessibilityRole} accessibilityLabel={accessibilityLabel ?? label} accessibilityHint={accessibilityHint}
      accessibilityState={accessibilityState ?? { selected: chosen }} {...webState(accessibilityState ?? { selected: chosen }, accessibilityRole)}
    >
      {Icon ? <Icon size={17} color={words} strokeWidth={2.3} /> : null}
      <Text style={[s.choiceText, { color: words }]}>{label}</Text>
    </Pressable>
  );
}

/** The sign of a message, on a ticket: orange where there is just nothing yet, quiet where something failed. */
export function MapSheetSign({ icon: Icon, failed }: { icon: LucideIcon; failed?: boolean }) {
  return (
    <View style={s.mark} pointerEvents="none">
      <View style={StyleSheet.absoluteFill}><TicketShape width={64} height={46} fill={failed ? mapChrome.surfaceInset : brand.orange} tilted /></View>
      {/* In a box of its own: on web a bare drawing lies under the ticket, whatever the order here. */}
      <View><Icon size={24} color={failed ? mapInk.accent : brand.ink} strokeWidth={2.2} /></View>
    </View>
  );
}

/** What a sheet says in place of its rows. */
export function MapSheetMessage({ icon, title, text, failed, children, testID, style }: {
  icon: LucideIcon; title: string; text?: string | null; failed?: boolean; children?: React.ReactNode; testID?: string; style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[s.message, style]} testID={testID}>
      <MapSheetSign icon={icon} failed={failed} />
      <Text accessibilityRole={failed ? 'alert' : undefined} style={s.messageTitle}>{title}</Text>
      {text ? <Text style={mapSheet.text}>{text}</Text> : null}
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  grip: { alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: 'rgba(242,245,247,0.34)', marginTop: 10, marginBottom: 8 },

  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: MAP_SHEET_PAD, paddingTop: 6, paddingBottom: 12 },
  headerWords: { flex: 1, minHeight: avatar.s44, justifyContent: 'center' },
  title: { ...voice.section, color: mapInk.words },
  subtitle: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: mapInk.quiet, marginTop: 4 },
  rightBelow: { flexDirection: 'row', marginTop: 10 },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: radius.pill, backgroundColor: mapChrome.surfaceInset, alignItems: 'center', justifyContent: 'center' },

  track: { width: 50, height: 30, borderRadius: radius.pill, padding: 3, borderWidth: 2, borderColor: '#7C848E', justifyContent: 'center' },
  trackOn: { backgroundColor: mapInk.words, borderColor: mapInk.words },
  knob: { width: icon.s18, height: icon.s18, borderRadius: icon.s18 / 2, backgroundColor: '#8E96A0' },
  knobOn: { width: icon.s22, height: icon.s22, borderRadius: icon.s22 / 2, backgroundColor: brand.ink, alignSelf: 'flex-end', marginRight: -1, alignItems: 'center', justifyContent: 'center' },

  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60, paddingHorizontal: MAP_SHEET_PAD, paddingVertical: 10 },
  rowPressed: { backgroundColor: mapChrome.surfaceInset },
  rowChosen: { backgroundColor: mapInk.words },
  sign: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: mapChrome.surfaceInset, alignItems: 'center', justifyContent: 'center' },
  signChosen: { backgroundColor: '#DDE1E5' },
  rowWords: { flex: 1 },
  rowLabel: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35 },
  rowSub: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: mapInk.quiet, marginTop: 1 },
  rowSubChosen: { color: '#4C535B' },

  button: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    minHeight: 54, borderRadius: radius.pill, paddingHorizontal: 22, paddingVertical: 12,
  },
  buttonSmall: { minHeight: 44, paddingHorizontal: 18, paddingVertical: 8, alignSelf: 'flex-start' },
  main: { backgroundColor: brand.orange, minHeight: 56 },
  light: { backgroundColor: mapInk.words },
  quiet: { backgroundColor: mapChrome.surfaceInset },
  danger: { backgroundColor: mapChrome.surfaceInset },
  buttonText: { ...voice.button, flexShrink: 1, textAlign: 'center' },
  buttonTextSmall: { fontSize: 15, letterSpacing: -0.25 },

  label: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingTop: 20, paddingBottom: 8 },
  labelText: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.6, color: mapInk.words, flexShrink: 1 },

  choice: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 44,
    borderRadius: radius.pill, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: mapChrome.surfaceInset,
  },
  choiceOn: { backgroundColor: mapInk.words },
  choiceText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, flexShrink: 1 },

  mark: { width: 64, height: 46, alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
  message: { alignItems: 'flex-start', gap: 6 },
  messageTitle: { ...voice.card, color: mapInk.words },
});
