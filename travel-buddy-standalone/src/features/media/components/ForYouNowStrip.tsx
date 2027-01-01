/**
 * ForYouNowStrip — the "For You Now" row on the NOW dashboard (spec §4.1).
 *
 *   18                     9                     6
 *   Nightlife              Food                  Hidden Gems
 *   fresh perspectives     fresh perspectives    recently confirmed
 *
 * Horizontally-scrolling tiles — NOT an infinite vertical feed (§46.2). Counts
 * describe fresh perspectives / confirmations (contribution signals), not views.
 */
import { codeWords } from '../../../lib/codeWords.ts';
import React from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { brand, corner, displayText } from '../../../theme/brand.ts';
import { color } from '../../../theme/tokens.ts';
import type { ForYouNowItem } from '../types/mediaContext.ts';
import { COLUMN, EDGE, GAP, PartHead, kit } from './worldKit.tsx';

export interface ForYouNowStripProps {
  items: ForYouNowItem[];
  onSelect?: (item: ForYouNowItem) => void;
}

/** What the figure counts. */
function kindWords(item: ForYouNowItem): string {
  switch (item.kind) {
    case 'recently_confirmed':
      return 'recently confirmed';
    case 'changing':
      return 'changing now';
    case 'seasonal':
      return 'in season';
    case 'fresh_perspectives':
    default:
      return `fresh ${item.count === 1 ? 'perspective' : 'perspectives'}`;
  }
}

export function ForYouNowStrip({ items, onSelect }: ForYouNowStripProps) {
  return (
    <View>
      <PartHead title="For you now" />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.scroll}
        contentContainerStyle={styles.strip}
      >
        {items.map((item) => (
          <Pressable disabled={!onSelect}
            key={item.id}
            style={({ pressed }) => [styles.tile, pressed && kit.pressed]}
            onPress={onSelect ? () => onSelect(item) : undefined}
            accessibilityRole="button"
            accessibilityLabel={`${item.category}, ${item.count} ${kindWords(item)}`}
          >
            <Text style={styles.figure}>{item.count}</Text>
            <View>
              <Text style={styles.category}>{codeWords(item.category)}</Text>
              <Text style={styles.count}>{kindWords(item)}</Text>
            </View>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  strip: { gap: GAP, paddingHorizontal: EDGE },
  tile: { width: 172, minHeight: 196, justifyContent: 'space-between', gap: 18, padding: 16, borderRadius: corner.tile, backgroundColor: color.onInk },
  figure: { ...displayText(76), color: brand.ink, fontVariant: ['tabular-nums'] },
  category: { color: brand.ink, fontSize: 19, lineHeight: 23, fontWeight: '800', letterSpacing: -0.55 },
  count: { color: brand.secondary, fontSize: 15, lineHeight: 20, fontWeight: '500', letterSpacing: -0.2, marginTop: 2 },
});
