import React from 'react';
import { View, Text, Pressable } from 'react-native';

export const SelectedByColour = ({ active, pick }: { active: boolean; pick: () => void }) => (
  <Pressable onPress={pick} accessibilityRole="button" style={[{ padding: 12 }, active && { backgroundColor: 'red' }]}><Text>Food</Text></Pressable>
);
export const SelectedAnnounced = ({ active, pick }: { active: boolean; pick: () => void }) => (
  <Pressable onPress={pick} accessibilityRole="button" accessibilityState={{ selected: active }} style={[{ padding: 12 }, active && { backgroundColor: 'red' }]}><Text>Food</Text></Pressable>
);
/** The words change with the state, so nothing is lost. */
export const SelectedByWords = ({ active, pick }: { active: boolean; pick: () => void }) => (
  <Pressable onPress={pick} accessibilityRole="button" style={[{ padding: 12 }, active && { backgroundColor: 'red' }]}><Text>{active ? 'Following' : 'Follow'}</Text></Pressable>
);
export const DisabledSilently = ({ ready, go }: any) => (
  <Pressable onPress={ready ? go : undefined} accessibilityRole="button"><Text>Continue</Text></Pressable>
);
/** Pressable reports disabled by itself. */
export const DisabledNatively = ({ ready, go }: any) => (
  <Pressable onPress={go} disabled={!ready} accessibilityRole="button"><Text>Continue</Text></Pressable>
);
export const SilentError = ({ error }: { error: string | null }) => <View>{error ? <Text>{error}</Text> : null}</View>;
export const SpokenError = ({ error }: { error: string | null }) => <View>{error ? <Text accessibilityRole="alert" accessibilityLiveRegion="assertive">{error}</Text> : null}</View>;
export const UsesStates = (p: any) => <View><SelectedByColour {...p} active={p.a} pick={p.b} /><SelectedAnnounced active={p.a} pick={p.b} /><SelectedByWords active={p.a} pick={p.b} /></View>;
