import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { router } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { color } from '../../theme/tokens.ts';

type ReturnRoute = '/' | '/reminders' | '/(tabs)/passport' | '/(tabs)/messages'
  | '/(tabs)/media' | '/(tabs)/discovery' | '/(tabs)/events';

export function returnToPreviousScreen(fallback: ReturnRoute) {
  if (router.canGoBack()) router.back();
  else router.replace(fallback);
}

export function RouteBackButton({ fallback, dark = false }: { fallback: ReturnRoute; dark?: boolean }) {
  const tint = dark ? color.onInk : color.ink;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Back"
      style={({ pressed }) => [styles.button, dark ? styles.dark : styles.light, pressed && styles.pressed]}
      onPress={() => returnToPreviousScreen(fallback)}>
      <ChevronLeft size={22} color={tint} />
      <Text style={[styles.label, { color: tint }]}>Back</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: 44, paddingRight: 12, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start' },
  light: { backgroundColor: color.paperRaised, borderRadius: 22, paddingLeft: 6 },
  dark: { marginLeft: 10 },
  label: { fontSize: 16, fontWeight: '600' },
  pressed: { opacity: 0.65 },
});

export function mediaReturnHeader(title: string) {
  return {
    title, headerShown: true, headerBackVisible: false,
    headerLeft: () => <RouteBackButton fallback="/(tabs)/media" />,
  };
}
