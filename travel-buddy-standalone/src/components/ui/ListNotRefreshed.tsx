/**
 * Above rows that stayed on the screen after a failed request. Without it a list
 * that is hours old looks like the current one.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { color, space, typography } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

export function ListNotRefreshed({ onRetry }: { onRetry: () => void }) {
  return (
    <View style={styles.row}>
      <Text style={styles.text}>{tr('ui.theLastRequestFailedTheseRowsWere')}</Text>
      <Pressable onPress={onRetry} hitSlop={12} accessibilityRole="button" accessibilityLabel={tr('common.retry')}>
        <Text style={styles.retry}>{tr('common.tryAgain')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md },
  text: { ...typography.caption, color: color.ink, flex: 1 },
  retry: { ...typography.caption, color: color.ink, fontWeight: '700' },
});
