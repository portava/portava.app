/** Above rows or a page that stay after a read without an answer: what was read before is shown, and said to be old. */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { color, space, type as typography } from '../../theme/tokens.ts';

export function StaleNote({ show, onRetry }: { show: boolean; onRetry: () => void }) {
  if (!show) return null;
  return (
    <View style={s.wrap} testID="stale-note">
      <Text accessibilityRole="alert" style={s.text}>Could not refresh. What you see may be out of date.</Text>
      <Pressable accessibilityRole="button" onPress={onRetry} hitSlop={8}><Text style={s.label}>Try again</Text></Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderBottomWidth: 1, borderBottomColor: color.warn, paddingHorizontal: space.lg, paddingVertical: space.md },
  text: { ...typography.small, color: color.ink, flex: 1 },
  label: { ...typography.bodyStrong, color: color.deep },
});
