/**
 * What every form, picker and sheet of choices is made of: the box of a field, a chip, a tile and the head of a sheet.
 *
 * A field is a soft box without an outline. The one that is being filled in turns white inside a ring of ink, and one
 * that is wrong has a red ring with the reason under it. A choice is soft until it is made, and ink with white words
 * then. Written once here, so that a date beside a name beside a price look like parts of one form.
 */
import React, { forwardRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps, type TextStyle } from 'react-native';
import { Star, X } from 'lucide-react-native';
import { DraftInput } from './Modal.tsx';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar, icon, maxTextScale, radius, space } from '../../theme/tokens.ts';

/** The face React Native uses on the web. The browser's own inputs do not take it over from the page: they fall back to a serif. */
export const WEB_FACE = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
/** Red words on white and on the pale red below: 6.5:1 and 5.8:1. */
export const DANGER = '#B3261E';
export const DANGER_GROUND = '#FCEEED';

/** The ring of ink says where one is typing. The browser would lay a blue line of its own over it, whatever its width is set to. */
const ownRing = (Platform.OS === 'web' ? { outlineStyle: 'none' } : {}) as TextStyle;

export const field = StyleSheet.create({
  box: {
    minHeight: 54, borderRadius: 16, borderWidth: 2, borderColor: 'transparent', backgroundColor: brand.soft,
    paddingHorizontal: 14, paddingVertical: 10,
  },
  /** A box that holds an icon, words and perhaps a button. */
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  on: { borderColor: brand.ink, backgroundColor: brand.paper },
  wrong: { borderColor: DANGER, backgroundColor: brand.paper },
  off: { opacity: 0.5 },
  many: { minHeight: 132, paddingTop: 14, paddingBottom: 14, textAlignVertical: 'top' },
  text: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  typed: { fontSize: 16, fontWeight: '500', letterSpacing: -0.2, color: brand.ink, ...ownRing },
  empty: { fontWeight: '500', color: brand.secondary },
  label: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  hint: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary },
  error: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.1, color: DANGER },
  /** The round button at the end of a field that empties it. */
  clear: { width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: '#E2E3E8' },
});

/** A date or an hour of the browser itself, in the face of the app and inside the box above. `filled`: it holds a value. */
export const webInput = (filled: boolean): React.CSSProperties => ({
  flex: 1, minWidth: 0, minHeight: 30, padding: 0, border: 'none', outline: 'none', background: 'transparent', accentColor: brand.ink,
  fontFamily: WEB_FACE, fontSize: 16, fontWeight: filled ? 600 : 500, letterSpacing: -0.25, color: filled ? brand.ink : brand.secondary,
});

/**
 * The browser draws a small calendar of its own at the end of such a field, and only that opens it. Here it lies unseen
 * over the whole field: one icon to look at, and a press anywhere opens the calendar or the clock. Web only.
 */
export const WEB_PICKER = 'rumazi-when';
export const WebPickerStyle = () => <style href={WEB_PICKER} precedence="default">{`.${WEB_PICKER}{position:relative}.${WEB_PICKER}::-webkit-calendar-picker-indicator{position:absolute;inset:-12px 0;width:100%;height:auto;opacity:0;cursor:pointer}`}</style>;

export const choice = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7,
    minHeight: 46, borderRadius: radius.pill, backgroundColor: brand.soft, paddingHorizontal: 18, paddingVertical: 10,
  },
  tile: { minHeight: 76, borderRadius: 20, backgroundColor: brand.soft, paddingHorizontal: space.lg, paddingVertical: 14, justifyContent: 'center' },
  on: { backgroundColor: brand.ink },
  text: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  textOn: { color: brand.paper },
  small: { fontSize: 13, lineHeight: 17, fontWeight: '600', color: brand.secondary },
  smallOn: { color: brand.onInk },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
});

/** A sheet that comes up from below. On a wide screen it keeps the width of a phone in one's hand. */
export const sheet = StyleSheet.create({
  room: { flex: 1, justifyContent: 'flex-end' },
  shade: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(20,20,22,0.55)' },
  body: {
    width: '100%', maxWidth: 560, alignSelf: 'center', backgroundColor: brand.paper,
    borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, paddingTop: space.xl - 4,
  },
  head: { width: '100%', maxWidth: 720, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: 20, paddingBottom: space.md },
  title: { ...voice.section, fontSize: 25, lineHeight: 29, flex: 1, color: brand.ink },
  close: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  main: {
    minHeight: 56, borderRadius: radius.pill, backgroundColor: brand.orange, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm,
    paddingHorizontal: space.xl, paddingVertical: 14,
  },
  mainText: { ...voice.button, color: brand.ink, textAlign: 'center', flexShrink: 1 },
  /** Nothing to confirm yet. */
  mainOff: { backgroundColor: brand.soft },
  mainTextOff: { color: brand.secondary },
  second: {
    minHeight: 54, borderRadius: radius.pill, backgroundColor: brand.soft, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm,
    paddingHorizontal: space.xl, paddingVertical: 14,
  },
  secondText: { ...voice.button, color: brand.ink, textAlign: 'center', flexShrink: 1 },
  off: { opacity: 0.4 },
});

/** People in a sheet: the face large, the name in strong print, the rest quiet below it. */
export const people = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 68, paddingVertical: space.sm },
  words: { flex: 1, minWidth: 0 },
  name: { flexShrink: 1, fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  more: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary },
  section: { ...voice.card, color: brand.ink, marginTop: space.lg, marginBottom: space.xs },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: radius.pill, backgroundColor: brand.soft, paddingHorizontal: 12, paddingVertical: 7 },
  tagText: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  act: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 44, minWidth: 96,
    borderRadius: radius.pill, backgroundColor: brand.ink, paddingHorizontal: space.lg, paddingVertical: space.sm,
  },
  actText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.25, color: brand.paper },
  search: { marginBottom: space.sm },
  searchText: { flex: 1, minHeight: 24, padding: 0 },
  state: { alignItems: 'center', gap: space.md, paddingVertical: space.xxl, paddingHorizontal: space.lg },
  stateTitle: { ...voice.card, color: brand.ink, textAlign: 'center' },
  stateText: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary, textAlign: 'center' },
});

/** What the sheet is for, in large print, and the way out of it. */
export function SheetHead({ title, onClose, closeLabel = 'Close' }: { title: string; onClose: () => void; closeLabel?: string }) {
  return (
    <View style={sheet.head}>
      <Text accessibilityRole="header" style={sheet.title} maxFontSizeMultiplier={maxTextScale.title}>{title}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={closeLabel} onPress={onClose} style={({ pressed }) => [sheet.close, pressed && choice.pressed]} hitSlop={8}>
        <X size={21} color={brand.ink} strokeWidth={2.3} />
      </Pressable>
    </View>
  );
}

/** The look of a switch, for a row that is the switch itself and says so. Same colours as SettingsSwitch. */
export function SwitchMark({ on, off = '#D3D4DA' }: { on: boolean; off?: string }) {
  return (
    <View style={[switchMark.track, { backgroundColor: on ? brand.orange : off }]}>
      <View style={[switchMark.knob, on && switchMark.knobOn]} />
    </View>
  );
}

const switchMark = StyleSheet.create({
  track: { width: 54, height: 32, borderRadius: 16, padding: 3, justifyContent: 'center' },
  knob: { width: icon.s26, height: icon.s26, borderRadius: icon.s26 / 2, backgroundColor: brand.paper },
  knobOn: { alignSelf: 'flex-end' },
});

/** A score out of five. It is spoken as one fact, since the stars themselves say nothing. */
export function Stars({ rating, size = 18, silent }: { rating: number; size?: number; /** The number stands beside it. */ silent?: boolean }) {
  const full = Math.round(rating);
  return (
    <View style={{ flexDirection: 'row', gap: Math.max(2, Math.round(size / 9)) }}
      {...(silent ? { 'aria-hidden': true } : { accessible: true, accessibilityRole: 'image' as const, accessibilityLabel: `${full} out of 5 stars` })}>
      {[1, 2, 3, 4, 5].map((star) => (
        <Star key={star} size={size} strokeWidth={2} color={star <= full ? brand.orange : '#B9BAC2'} fill={star <= full ? brand.orange : 'transparent'} />
      ))}
    </View>
  );
}

/**
 * A text field with the box above, and the ring while it is written in. `draft`: the sheet around it asks before it
 * drops what was typed (see DraftInput). Everything else is a TextInput's own.
 */
export const FieldInput = forwardRef<TextInput, TextInputProps & { draft?: boolean; wrong?: boolean }>(function FieldInput(
  { draft, wrong, style, onFocus, onBlur, multiline, editable, ...props }, ref,
) {
  const [on, setOn] = useState(false);
  const Input = draft ? DraftInput : TextInput;
  return (
    <Input placeholderTextColor={brand.secondary} {...props} ref={ref} multiline={multiline} editable={editable}
      onFocus={(event) => { setOn(true); onFocus?.(event); }}
      onBlur={(event) => { setOn(false); onBlur?.(event); }}
      style={[field.box, field.typed, multiline && field.many, wrong && field.wrong, on && field.on, editable === false && field.off, style]} />
  );
});
