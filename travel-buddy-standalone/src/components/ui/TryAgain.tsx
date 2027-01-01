/** The way on from "could not be loaded", for a page or sheet that says so in its own words. (A whole empty page: ErrorState.) */
import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { radius, space } from '../../theme/tokens.ts';
import { brand, voice } from '../../theme/brand.ts';
import { choice } from './formKit.tsx';

export function TryAgain({ onPress }: { onPress: () => void }) {
  return (
    <Pressable style={({ pressed }) => [s.button, pressed && choice.pressed]} onPress={onPress} accessibilityRole="button">
      <Text style={s.text}>Try again</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  button: {
    alignSelf: 'center', minHeight: 50, justifyContent: 'center',
    backgroundColor: brand.ink, borderRadius: radius.pill, paddingHorizontal: space.xl, paddingVertical: space.md,
  },
  text: { ...voice.button, color: brand.paper },
});
