/**
 * LensTabBar — the 6-lens primary navigation (spec §3).
 *
 *   (Now)  Places  Experiences  Hidden Gems  People  My World
 *
 * A horizontal, scrollable lens selector — the organizing hierarchy is
 * World → Experience → Place → Time → People → Media, NOT Creator → Post →
 * Engagement (spec product rule). This is the shell's IA, replacing the old
 * Watch/Grid/Gems mode selector on the new World surface (additive; the old
 * media tab is untouched).
 *
 * Words in a row; only the chosen one has a ground. Orange marks what is live in
 * this app, so that is the ground of Now. Every other lens is white.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { brand } from '../../../theme/brand.ts';
import { color, radius } from '../../../theme/tokens.ts';
import { LENSES } from '../state/lens.ts';
import type { MediaLens } from '../types/mediaContext.ts';
import { COLUMN, kit } from './worldKit.tsx';
import { webState } from '../../../lib/spokenOnWeb.ts';

export interface LensTabBarProps {
  active: MediaLens;
  onSelect: (lens: MediaLens) => void;
}

export function LensTabBar({ active, onSelect }: LensTabBarProps) {
  // Six lenses are wider than a phone. The chosen one is brought into view, also when a link opened the page at it.
  const strip = useRef<ScrollView>(null), [at, setAt] = useState<Partial<Record<MediaLens, number>>>({});
  const x = at[active];
  useEffect(() => { if (x !== undefined) strip.current?.scrollTo({ x: Math.max(0, x - 72), animated: false }); }, [x, active]);
  return (
    <ScrollView ref={strip} keyboardShouldPersistTaps="handled"
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.scroll}
      contentContainerStyle={styles.bar}
    >
      {LENSES.map((lens) => {
        const isActive = lens.key === active;
        return (
          <Pressable
            key={lens.key}
            style={({ pressed }) => [styles.tab, isActive && (lens.key === 'now' ? styles.tabNow : styles.tabActive), pressed && kit.pressed]}
            onLayout={(event) => { const { x: left } = event.nativeEvent.layout; setAt((all) => (all[lens.key] === left ? all : { ...all, [lens.key]: left })); }}
            onPress={() => onSelect(lens.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: isActive }} {...webState({ selected: isActive }, 'tab')}
            accessibilityLabel={lens.label}
          >
            <Text style={[styles.label, { color: isActive ? color.ink : color.onInk }]} numberOfLines={1}>
              {lens.label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0, width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  bar: { gap: 2, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 10 },
  tab: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: radius.pill },
  tabActive: { backgroundColor: color.onInk },
  tabNow: { backgroundColor: brand.orange },
  label: { fontSize: 18, lineHeight: 24, fontWeight: '800', letterSpacing: -0.55 },
});
