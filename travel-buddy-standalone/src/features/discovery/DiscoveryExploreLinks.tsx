/**
 * The way into Trails and Trending from the Discovery tab (owner decision
 * 2026-10-04: both are user-facing features). Two chips, carrying the city the
 * tab is showing so each screen opens on it. Renders nothing it cannot link.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Route as RouteIcon, TrendingUp } from 'lucide-react-native';

import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx'; import { tr } from '../../i18n/index.ts';

export function exploreHref(screen: 'trails' | 'trending', city: string | null | undefined): string {
  const base = screen === 'trails' ? '/trails' : '/trending';
  return city && city.trim() ? `${base}?destination=${encodeURIComponent(city.trim())}` : base;
}

export function DiscoveryExploreLinks({ city, onNavigate }: { city: string | null | undefined; onNavigate: (href: string) => void }) {
  // Every list the Trending screen reads (routes/discoveryTrending.ts) needs
  // BOTH flags; with either off (both are off in production, 2026-10-22) the
  // chip led only to "Trending isn't available yet." — so it is not offered.
  const { isEnabled } = useFeatureFlags();
  const trendingOn = isEnabled('discovery_trending_api_enabled') && isEnabled('discovery_trend_lists_enabled');
  return (
    <View style={s.row} pointerEvents="auto" testID="discovery-explore-links">
      <Pressable style={s.chip} onPress={() => onNavigate(exploreHref('trails', city))} accessibilityRole="link" accessibilityLabel={tr('discovery.browseTrails')} testID="discovery-link-trails">
        <RouteIcon size={12} color={color.deep} />
        <Text style={s.text}>{tr('discovery.trails')}</Text>
      </Pressable>
      {trendingOn ? (
        <Pressable style={s.chip} onPress={() => onNavigate(exploreHref('trending', city))} accessibilityRole="link" accessibilityLabel={tr('discovery.seeWhatIsTrending')} testID="discovery-link-trending">
          <TrendingUp size={12} color={color.deep} />
          <Text style={s.text}>{tr('discovery.trending')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', gap: space.sm, paddingHorizontal: space.lg, paddingTop: space.xs },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.md, paddingVertical: space.xs,
    borderRadius: radius.pill, backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, minHeight: 32,
  },
  text: { ...t.small, fontWeight: '600', color: color.deep },
});
