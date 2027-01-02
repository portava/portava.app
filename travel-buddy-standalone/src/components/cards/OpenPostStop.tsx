import React from 'react';
import { StyleSheet, View } from 'react-native';

/** The screen reader's way to open a card that is not itself one stop. It takes no space.
 * Draw it before its siblings: whatever it is drawn over can no longer be touched. */
export function OpenPostStop({ label, onOpen }: { label: string; onOpen: () => void }) {
  return (
    <View
      style={StyleSheet.absoluteFill}
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityActions={[{ name: 'activate' }]} onAccessibilityTap={onOpen /* VoiceOver: a link or a picture can lie over the middle */}
      onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'activate') onOpen(); }}
      testID="post-card-open"
    />
  );
}
