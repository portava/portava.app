/** Above rows or a page that stay after a read without an answer: what was read before is shown, and said to be old. */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { brand, voice } from '../../theme/brand.ts';
import { PAD } from './BookingKit.tsx';

export function StaleNote({ show, onRetry }: { show: boolean; onRetry: () => void }) {
  if (!show) return null;
  return (
    <View style={s.column} testID="stale-note">
      <View style={s.wrap}>
        <Text accessibilityRole="alert" style={s.text}>Could not refresh. What you see may be out of date.</Text>
        <Pressable accessibilityRole="button" onPress={onRetry} hitSlop={4} style={({ pressed }) => [s.button, pressed && s.pressed]}><Text style={s.label}>Try again</Text></Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  // As wide as the content under it, also on a screen wider than a phone.
  column: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: PAD, paddingVertical: 8 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, borderRadius: 20, paddingLeft: 18, paddingRight: 10, paddingVertical: 10, backgroundColor: brand.tint },
  text: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.ink, flexGrow: 1, flexShrink: 1, flexBasis: 170 },
  button: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 18, backgroundColor: brand.ink },
  label: { ...voice.button, fontSize: 15, color: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});
