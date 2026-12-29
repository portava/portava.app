/**
 * The way into Trails and Trending from the Discovery tab (owner decision
 * 2026-10-04: both are user-facing features). Two chips, carrying the city the
 * tab is showing so each screen opens on it. Renders nothing it cannot link.
 * Layover Mode is a third one in the list: floating, its button lay over the cards.
 */
import React from 'react';
import { ScrollView, Text, Pressable, StyleSheet } from 'react-native';
import { Plane, Route as RouteIcon, TrendingUp } from 'lucide-react-native';

import { space, type as t } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';

export function exploreHref(screen: 'trails' | 'trending', city: string | null | undefined): string {
  const base = screen === 'trails' ? '/trails' : '/trending';
  return city && city.trim() ? `${base}?destination=${encodeURIComponent(city.trim())}` : base;
}

export function DiscoveryExploreLinks({ city, onNavigate, onLayover }: { city: string | null | undefined; onNavigate: (href: string) => void; onLayover?: () => void }) {
  // Every list the Trending screen reads (routes/discoveryTrending.ts) needs
  // BOTH flags; with either off (both are off in production, 2026-10-22) the
  // chip led only to "Trending isn't available yet." — so it is not offered.
  const { isEnabled } = useFeatureFlags();
  const trendingOn = isEnabled('discovery_trending_api_enabled') && isEnabled('discovery_trend_lists_enabled');
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
      style={s.links} contentContainerStyle={s.row} pointerEvents="auto" testID="discovery-explore-links">
      <Pressable style={s.chip} onPress={() => onNavigate(exploreHref('trails', city))} accessibilityRole="link" accessibilityLabel="Browse Trails" testID="discovery-link-trails">
        <RouteIcon size={18} color={brand.ink} />
        <Text style={s.text}>Trails</Text>
      </Pressable>
      {trendingOn ? (
        <Pressable style={s.chip} onPress={() => onNavigate(exploreHref('trending', city))} accessibilityRole="link" accessibilityLabel="See what is trending" testID="discovery-link-trending">
          <TrendingUp size={18} color={brand.ink} />
          <Text style={s.text}>Trending</Text>
        </Pressable>
      ) : null}
      {onLayover ? (
        <Pressable style={s.chip} onPress={onLayover} accessibilityRole="button" testID="discovery-link-layover">
          <Plane size={18} color={brand.ink} />
          <Text style={s.text}>Layover Mode</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  links: { flexGrow: 0, borderBottomColor: brand.line, borderBottomWidth: StyleSheet.hairlineWidth },
  row: { flexGrow: 1, gap: space.xl, paddingHorizontal: 22, paddingVertical: space.xs },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  text: { ...t.small, fontWeight: '600', color: brand.ink },
});
