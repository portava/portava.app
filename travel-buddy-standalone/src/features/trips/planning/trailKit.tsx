/**
 * The words, buttons and fields of the Trail reviews, their fares and what can be done with a whole trip.
 *
 * These cards are long runs of facts and answers. So plain words have a size of their own here (`Text`), a run of them
 * keeps its distance (`Stack`), and a button is a full row that reads as one on white and on a soft panel alike.
 */
import React from 'react';
import { Pressable, StyleSheet, Text as Words, TextInput, View, type TextInputProps, type TextProps, type ViewProps } from 'react-native';
import { Check } from 'lucide-react-native';
import { brand, corner, voice } from '../../../theme/brand.ts';
import { color } from '../../../theme/tokens.ts';
import { SIDE } from '../shared/tripLook.tsx';
import { planCard } from './planKit.tsx';

export function Text({ style, ...props }: TextProps) {
  return <Words {...props} style={[ds.body, style]} />;
}

export function Stack({ style, ...props }: ViewProps) {
  return <View {...props} style={[k.stack, style]} />;
}

/** `main`: the answer that this part is about. */
export function Button({ label, onPress, disabled = false, selected, main }: {
  label: string; onPress: () => void; disabled?: boolean; selected?: boolean; main?: boolean;
}) {
  const ink = main || selected;
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected }} aria-pressed={selected} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [k.button, ink && k.ink, disabled && k.off, pressed && k.pressed]}
    >
      <Words style={[k.buttonText, ink && k.onInk]}>{label}</Words>
      {selected ? <Check size={20} strokeWidth={2.8} color={brand.accent} /> : null}
    </Pressable>
  );
}

export function Input({ style, ...props }: TextInputProps) {
  return <TextInput placeholderTextColor={brand.secondary} {...props} style={[ds.input, style]} />;
}

export const ds = StyleSheet.create({
  /** The whole card, on the page. */
  card: { ...planCard.panel, gap: 10 },
  heading: { ...voice.card, color: brand.ink, marginBottom: 2 },
  title: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink, marginTop: 12 },
  body: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.ink },
  strong: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  detail: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  notice: { fontSize: 15.5, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.ink, borderRadius: 18, overflow: 'hidden', padding: 16, backgroundColor: brand.tint },
  label: { fontSize: 15.5, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, marginTop: 10 },
  input: { ...planCard.input, marginTop: 0 },
  /** One stop, leg or payment among several. */
  item: { gap: 7, borderRadius: corner.ticket, padding: 16, backgroundColor: brand.paper },
  itemOnPage: { gap: 7, borderRadius: corner.ticket, padding: 18, backgroundColor: brand.soft },
  /** Straight on the page, without a panel around it. */
  page: { marginHorizontal: SIDE, marginTop: 12 },
  /** Under other rows of the page, which brings its own sides. */
  below: { marginTop: 14 },
});

const k = StyleSheet.create({
  stack: { gap: 10 },
  button: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, minHeight: 50, borderRadius: 25,
    paddingHorizontal: 20, paddingVertical: 13, marginTop: 3, backgroundColor: color.haze,
  },
  ink: { backgroundColor: brand.ink },
  buttonText: { ...voice.button, flexShrink: 1, color: brand.ink },
  onInk: { color: brand.paper },
  off: { opacity: 0.5 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.985 }] },
});
