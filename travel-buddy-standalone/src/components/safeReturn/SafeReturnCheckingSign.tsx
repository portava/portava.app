import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { color, radius, type as t } from '../../theme/tokens.ts';

/**
 * Says over the page that Safe Return is being checked, and blocks nothing. `text` is the `sign` of
 * useSafeReturnSetup. It belongs behind the scroll view, in the outer view of the page.
 */
export function SafeReturnCheckingSign({ text, bottom }: { text: string | null; bottom: number }) {
  if (!text) return null;
  return (
    <View style={[styles.sign, { bottom }]} pointerEvents="none" accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={color.signal} />
      <Text style={styles.text}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  sign: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: color.haze,
    borderRadius: radius.md,
  },
  text: { ...t.small, color: color.ink, fontWeight: '600' },
});
