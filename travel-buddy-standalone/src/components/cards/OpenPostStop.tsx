import React from 'react';
import { StyleSheet, View } from 'react-native';

/** The screen reader's way to open a card that is not itself one stop. It lies behind its
 * siblings, so links, translation and buttons stay reachable, and takes no space. */
export function OpenPostStop({ label, onOpen }: { label: string; onOpen: () => void }) {
  return (
    <View
      style={StyleSheet.absoluteFill}
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityActions={[{ name: 'activate' }]}
      onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'activate') onOpen(); }}
      testID="post-card-open"
    />
  );
}
