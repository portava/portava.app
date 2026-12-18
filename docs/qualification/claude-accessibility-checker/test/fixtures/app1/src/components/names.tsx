import React from 'react';
import { View, Text, Pressable, TouchableOpacity, Switch, TextInput, Image, ActivityIndicator } from 'react-native';
import { X, ArrowLeft } from 'lucide-react-native';

export const ExplicitName = ({ onClose }: { onClose: () => void }) => (
  <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close"><X size={20} /></Pressable>
);
export const InheritedText = ({ go }: { go: () => void }) => (
  <Pressable onPress={go} accessibilityRole="button"><View><X size={20} /><Text>Plan this</Text></View></Pressable>
);
export const InheritedImageLabel = ({ go }: { go: () => void }) => (
  <Pressable onPress={go} accessibilityRole="button"><Image accessible accessibilityLabel="Map of Hoi An" /></Pressable>
);
export const IconOnly = ({ router }: any) => (
  <Pressable onPress={() => router.back()} accessibilityRole="button"><ArrowLeft size={22} /></Pressable>
);
export const IconOnlyTouchable = ({ onClose }: any) => (
  <TouchableOpacity onPress={onClose}><X size={20} /></TouchableOpacity>
);
export const EmptyLabel = ({ onClose }: any) => (
  <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel=""><X size={20} /></Pressable>
);
export const StarOnly = ({ rate }: any) => (
  <Pressable onPress={() => rate(1)} accessibilityRole="button"><Text>★</Text></Pressable>
);
/** The only words are hidden from screen readers, so the control has no name. */
export const HiddenTextOnly = ({ go }: any) => (
  <Pressable onPress={go} accessibilityRole="button">
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Text>decorative</Text></View>
  </Pressable>
);
/** A hidden decoration beside a real name does no harm. */
export const HiddenDecoration = ({ go }: any) => (
  <Pressable onPress={go} accessibilityRole="button">
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Text>•</Text></View><Text>Open trip</Text>
  </Pressable>
);
export const BusyLosesName = ({ busy, send }: any) => (
  <Pressable onPress={send} accessibilityRole="button" disabled={busy}>{busy ? <ActivityIndicator /> : <Text>Send reset email</Text>}</Pressable>
);
export const BusyKeepsName = ({ busy, send }: any) => (
  <Pressable onPress={send} accessibilityRole="button" accessibilityLabel="Send reset email" accessibilityState={{ busy }} disabled={busy}>
    {busy ? <ActivityIndicator /> : <Text>Send reset email</Text>}
  </Pressable>
);
export const SwitchNamed = ({ on, set }: any) => <Switch value={on} onValueChange={set} accessibilityLabel="Ghost Mode" />;
export const SwitchUnnamed = ({ on, set }: any) => <View><Text>Ghost Mode</Text><Switch value={on} onValueChange={set} /></View>;
export const InputLabelled = ({ v, set }: any) => <TextInput value={v} onChangeText={set} accessibilityLabel="Trip name" />;
export const InputPlaceholder = ({ v, set }: any) => <TextInput value={v} onChangeText={set} placeholder="Trip name" />;
export const InputBare = ({ v, set }: any) => <TextInput value={v} onChangeText={set} />;
