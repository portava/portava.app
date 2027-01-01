/**
 * The way into Trails and Trending from the Discovery tab (owner decision
 * 2026-10-04: both are user-facing features). Two tiles, carrying the city the
 * tab is showing so each screen opens on it. Renders nothing it cannot link.
 * Layover Mode is a third one in the list: floating, its button lay over the cards.
 */
import React, { useState } from 'react';
import { Text, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { PlaneTakeoff, TrendingUp } from 'lucide-react-native';

import { brand, corner, displayWidth, voice } from '../../theme/brand.ts';
import { useWordGrowth } from '../../theme/textRoom.ts';
import { CityPhoto } from '../../components/ui/CityPhoto.tsx';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';

export function exploreHref(screen: 'trails' | 'trending', city: string | null | undefined): string {
  const base = screen === 'trails' ? '/trails' : '/trending';
  return city && city.trim() ? `${base}?destination=${encodeURIComponent(city.trim())}` : base;
}

export function DiscoveryExploreLinks({ city, onNavigate, onLayover }: { city: string | null | undefined; onNavigate: (href: string) => void; onLayover?: () => void }) {
  // Every list the Trending screen reads (routes/discoveryTrending.ts) needs
  // BOTH flags; with either off (both are off in production, 2026-10-22) the
  // tile led only to "Trending isn't available yet." — so it is not offered.
  const { isEnabled } = useFeatureFlags();
  const trendingOn = isEnabled('discovery_trending_api_enabled') && isEnabled('discovery_trend_lists_enabled');
  // With large words the tiles take a row each instead of cutting a word in two.
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const large = Math.max(1, fontScale);
  const [width, setWidth] = useState(Math.min(windowWidth, 720) - 32);
  const tiles = 1 + (trendingOn ? 1 : 0) + (onLayover ? 1 : 0);
  // Three beside each other on a narrow phone: "Trending" is the longest word, and it stays whole.
  const size = Math.max(15, Math.min(20, Math.floor(((width - 10 * (tiles - 1)) / tiles - 28) / displayWidth('Trending'))));
  const words = { fontSize: size, lineHeight: size + 4 };
  // Where large words give each tile a wider place, they stop where "Trending" fills it.
  const most = useWordGrowth()('Trending', size, 32 + 10 + 56, tiles > 1 ? 0.5 : 1);
  const room = { flexBasis: 82 * large };
  return (
    <View style={s.row} pointerEvents="auto" testID="discovery-explore-links" onLayout={event => setWidth(event.nativeEvent.layout.width - 32)}>
      <Pressable style={({ pressed }) => [s.tile, room, pressed && s.pressed]} onPress={() => onNavigate(exploreHref('trails', city))} accessibilityRole="link" accessibilityLabel="Browse Trails" testID="discovery-link-trails">
        <CityPhoto scene="trail" width={520} height={300} style={StyleSheet.absoluteFill} />
        <Text maxFontSizeMultiplier={most} style={[s.text, words, s.light]}>Trails</Text>
      </Pressable>
      {trendingOn ? (
        <Pressable style={({ pressed }) => [s.tile, s.trending, room, pressed && s.pressed]} onPress={() => onNavigate(exploreHref('trending', city))} accessibilityRole="link" accessibilityLabel="See what is trending" testID="discovery-link-trending">
          <TrendingUp size={24} strokeWidth={2.3} color={brand.ink} />
          <Text maxFontSizeMultiplier={most} style={[s.text, words]}>Trending</Text>
        </Pressable>
      ) : null}
      {onLayover ? (
        <Pressable style={({ pressed }) => [s.tile, s.layover, room, pressed && s.pressed]} onPress={onLayover} accessibilityRole="button" testID="discovery-link-layover">
          <PlaneTakeoff size={24} strokeWidth={2.2} color={brand.accent} />
          <Text maxFontSizeMultiplier={most} style={[s.text, words, s.light]}>Layover Mode</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 16, paddingTop: 10 },
  tile: { flexGrow: 1, minHeight: 100, gap: 8, borderRadius: corner.tile, overflow: 'hidden', justifyContent: 'flex-end', paddingHorizontal: 14, paddingBottom: 13, paddingTop: 15, backgroundColor: brand.ink },
  layover: { justifyContent: 'space-between' },
  trending: { justifyContent: 'space-between', backgroundColor: brand.tint },
  text: { ...voice.card, color: brand.ink },
  light: { color: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
});
