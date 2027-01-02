import React from 'react';
import { ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { brand } from '../../theme/brand.ts';
import { floatingTabBarMetrics } from '../navigation/floatingTabBarGeometry.ts';
import { getOverlayHeaderTotalHeight } from '../ui/AppHeader.tsx';
import { BAR_GAP, roamBars } from './roamBars.ts';
import { RoamMessage } from './RoamMessage.tsx';

/** A message in the place of the whole Watch feed. */
export function RoamPage(message: Omit<React.ComponentProps<typeof RoamMessage>, 'ground'>) {
  // Larger text makes this taller than the page: it starts under the bars that float over it, and scrolls.
  const { fontScale } = useWindowDimensions(), insets = useSafeAreaInsets(), bars = roamBars(fontScale);
  const top = getOverlayHeaderTotalHeight(insets.top) + 4 + bars.mode + BAR_GAP + bars.toggle;
  return (
    <ScrollView testID="watch-feed-message" style={s.page} alwaysBounceVertical={false} contentContainerStyle={[s.container, { paddingTop: top, paddingBottom: insets.bottom + floatingTabBarMetrics(fontScale).height + 24 }]}>
      <RoamMessage {...message} />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.ink },
  container: { flexGrow: 1, justifyContent: 'center' },
});
