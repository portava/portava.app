import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { brand } from '../../theme/brand.ts';

/**
 * Says over the page that Safe Return is being checked, and blocks nothing. `text` is the `sign` of
 * useSafeReturnSetup. It belongs behind the scroll view, in the outer view of the page.
 */
export function SafeReturnCheckingSign({ text, bottom }: { text: string | null; bottom: number }) {
  if (!text) return null;
  return (
    <View style={[styles.sign, { bottom }]} pointerEvents="none" accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={brand.orange} />
      <Text style={styles.text}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  sign: {
    position: 'absolute', alignSelf: 'center', maxWidth: '88%', minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 11,
    paddingHorizontal: 20, paddingVertical: 13, borderRadius: 25, backgroundColor: brand.ink,
  },
  text: { flexShrink: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
});
