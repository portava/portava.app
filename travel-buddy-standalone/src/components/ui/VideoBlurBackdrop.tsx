/** Letterbox fill for a player without an existing poster layer.
 * Keep the original reference until the image owner resolves it for this viewer.
 * Grid already has that layer and toggles the same presentation in place.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { DisplayMediaImage } from './DisplayMediaImage.tsx';

interface Props {
  /** Poster / thumbnail URL. Renders opaque black when absent. */
  uri: string | null | undefined;
}

export function VideoBlurBackdrop({ uri }: Props) {
  return (
    <View style={[StyleSheet.absoluteFill, { pointerEvents: 'none' }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <DisplayMediaImage uri={uri} width="100%" height="100%" resizeMode="cover" videoBackdrop />
    </View>
  );
}
