/** The way back of the media pages, as a round button. With no page below, it opens Roam, which these pages belong to. */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';
import { returnToPreviousScreen } from '../../../components/ui/RouteBackButton.tsx';
import { voice } from '../../../theme/brand.ts';
import { color } from '../../../theme/tokens.ts';
import { RoundIcon, kit } from './worldKit.tsx';

export const WorldBack = ({ onPhoto }: { onPhoto?: boolean }) => (
  <RoundIcon icon={ChevronLeft} onPhoto={onPhoto} accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/(tabs)/media')} />
);

/** The same at the head of a page of its own, with the name of the page where the page has no headline. */
export const WorldBar = ({ title }: { title?: string }) => (
  <View style={styles.bar}>
    <WorldBack />
    {title ? <Text style={styles.title} accessibilityRole="header" numberOfLines={1}>{title}</Text> : null}
  </View>
);

const styles = StyleSheet.create({
  bar: { ...kit.column, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12 },
  title: { ...voice.card, flex: 1, color: color.onInk },
});
