/**
 * A text field with a frame. A bare TextInput draws nothing around itself: nobody sees that there is something to fill in.
 * `label` stands above the field and names it for VoiceOver; leave it out where the text above already asks the question.
 */
import React from 'react';
import { StyleSheet, Text, View, type TextInputProps } from 'react-native'; import { DraftInput } from './Modal.tsx';
import { color, radius, space, type as t } from '../../theme/tokens.ts';

export function TextBox({ label, style, ...rest }: TextInputProps & { label?: string }) {
  const box = (
    <DraftInput accessibilityLabel={label} placeholderTextColor={color.mute} {...rest}
      style={[s.box, rest.editable === false && s.off, style]} />
  );
  return label ? <View style={s.wrap}><Text style={s.label}>{label}</Text>{box}</View> : box;
}

const s = StyleSheet.create({
  wrap: { gap: space.xs },
  label: { ...t.small, color: color.ink },
  box: {
    ...t.body, lineHeight: undefined, color: color.ink, minHeight: 44, paddingHorizontal: space.sm, paddingVertical: space.sm,
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, backgroundColor: color.paperRaised,
  },
  off: { opacity: 0.5 },
});
