/** The way on from "could not be loaded", for a page or sheet that says so in its own words. (A whole empty page: ErrorState.) */
import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { avatar, color, layout, radius, space, typography } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

export function TryAgain({ onPress }: { onPress: () => void }) {
  return (
    <Pressable style={({ pressed }) => [s.button, pressed && { opacity: layout.pressedOpacity }]} onPress={onPress} accessibilityRole="button">
      <Text style={s.text}>{tr('common.tryAgain')}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  button: {
    alignSelf: 'center', minHeight: avatar.s44, justifyContent: 'center',
    borderWidth: 1.5, borderColor: color.ink, borderRadius: radius.pill, paddingHorizontal: space.xl,
  },
  text: { ...typography.button, color: color.ink },
});
