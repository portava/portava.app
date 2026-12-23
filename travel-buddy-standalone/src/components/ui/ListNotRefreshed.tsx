/**
 * Above rows that stayed on the screen after a failed request. Without it a list
 * that is hours old looks like the current one.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { color, space, typography } from '../../theme/tokens.ts';

export function ListNotRefreshed({ onRetry }: { onRetry: () => void }) {
  return (
    <View style={styles.row}>
      <Text style={styles.text}>The last request failed. These rows were read before it.</Text>
      <Pressable onPress={onRetry} hitSlop={12} accessibilityRole="button" accessibilityLabel="Retry">
        <Text style={styles.retry}>Try again</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md },
  text: { ...typography.caption, color: color.ink, flex: 1 },
  retry: { ...typography.caption, color: color.ink, fontWeight: '700' },
});
