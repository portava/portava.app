/**
 * HiddenGemCard — one gem in the §16 Hidden Gems lens (spec §40 `HiddenGemCard.tsx`
 * · §16 / §16.2 · §46.1 Hidden Gem Visual Language; census-media §19).
 *
 * §46.1 names five things; this card carries the four that belong on a card:
 *
 *   • "Gem icon or geometric discovery marker" — the rotated-square marker,
 *     drawn in the gem accent, in place of any creator avatar
 *     (a gem is an arch in this app, here as in Roam);
 *   • "Subtle edge glow or contour treatment" — the card's own border and outer
 *     glow come from `gemContourTreatment(state)`: a calm glow for a confirmed or
 *     still-hidden gem, a DIMMER protective contour for a fragile one, and a
 *     quiet edge with no glow for one reported unavailable;
 *   • "Recently Confirmed / Worth the Detour / Still Hidden / Seasonal labels" —
 *     the derived §16 state label plus the "Worth the detour" OBSERVATION;
 *   • "Avoid Viral / Trending / Hot / popularity-counter language" — the card
 *     prints no number at all: no saves, no visits, no confirmation count.
 *
 * (The fifth, "map discovery contour / approximate zone", is the Media Map's —
 * see MediaMapCanvas.) There is no coordinate anywhere on the item it renders.
 */
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { color } from '../../../theme/tokens.ts';
import { corner, voice } from '../../../theme/brand.ts';
import { GEM_SHADE, WordsShade } from '../../../components/media/WordsShade.tsx';
import { CachedImage } from '../../../components/CachedImage.tsx';
import type { HiddenGemLensItem } from '../types/hiddenGemMedia.ts';
import { GEM_ACCENT, gemCardCopy, gemContourTreatment } from '../state/gemLens.ts';

export interface HiddenGemCardProps {
  gem: HiddenGemLensItem;
  /** 'row': as wide as the page. 'tile': one of two beside each other. */
  variant?: 'row' | 'tile';
  onOpen?: (gem: HiddenGemLensItem) => void;
}

export function HiddenGemCard({ gem, variant = 'row', onOpen }: HiddenGemCardProps) {
  const copy = gemCardCopy(gem);
  const contour = gemContourTreatment(gem.state);
  // An arch is half as round as it is wide. A larger radius would make its lower corners sharp in a browser.
  const [arch, setArch] = useState(variant === 'tile' ? 80 : 160);
  const contourStyle = {
    borderTopLeftRadius: arch, borderTopRightRadius: arch,
    borderColor: contour.borderColor,
    borderWidth: contour.borderWidth,
    shadowColor: contour.glowColor,
    shadowRadius: contour.glowRadius,
    shadowOpacity: contour.glowOpacity,
    shadowOffset: { width: 0, height: 0 },
  };

  return (
    <Pressable disabled={!onOpen}
      testID={`hidden-gem-card-${gem.gemId}`}
      onLayout={(event) => setArch(Math.floor(event.nativeEvent.layout.width / 2))}
      style={({ pressed }) => [
        variant === 'tile' ? styles.tile : styles.row,
        contourStyle,
        pressed && styles.pressed,
      ]}
      onPress={onOpen ? () => onOpen(gem) : undefined}
      accessibilityRole="button"
      accessibilityLabel={`${[copy.title, copy.area, copy.stateLabel, copy.observationLabel, copy.confidenceLabel, copy.note].filter(Boolean).join('. ')}.`}
    >
      {gem.imageUrl ? (
        <View style={StyleSheet.absoluteFill}>
          <CachedImage source={{ uri: gem.imageUrl }} style={styles.img} resizeMode="cover" fallbackBg={color.mute} />
        </View>
      ) : (
        <View style={styles.noPhoto}><View testID="hidden-gem-marker" style={[styles.marker, styles.markerLarge]} /></View>
      )}

      <View style={[styles.words, variant === 'row' && styles.wideWords]}>
        {gem.imageUrl ? <WordsShade colors={GEM_SHADE} fade={90} /> : null}
        <View style={styles.titleRow}>
          {variant === 'row' && gem.imageUrl ? <View testID="hidden-gem-marker" style={styles.marker} /> : null}
          <Text style={[styles.title, variant === 'row' && styles.wideTitle]}>
            {copy.title}
          </Text>
        </View>
        {copy.area ? (
          <Text style={styles.area} numberOfLines={2}>
            {copy.area}
          </Text>
        ) : null}
        <View style={styles.labels}>
          <Text style={[styles.state, contour.kind === 'muted' && styles.stateMuted]}>{copy.stateLabel}</Text>
          {copy.observationLabel ? <Text style={styles.observation}>{copy.observationLabel}</Text> : null}
          {copy.confidenceLabel ? <Text style={styles.confidence}>{copy.confidenceLabel}</Text> : null}
        </View>
        {copy.note ? (
          <Text style={styles.note}>
            {copy.note}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { width: '100%', minHeight: 430, justifyContent: 'flex-end', borderBottomLeftRadius: corner.tile, borderBottomRightRadius: corner.tile, overflow: 'hidden', backgroundColor: '#15201C', elevation: 2 },
  tile: { flex: 1, minHeight: 330, justifyContent: 'flex-end', borderBottomLeftRadius: corner.tile, borderBottomRightRadius: corner.tile, overflow: 'hidden', backgroundColor: '#15201C', elevation: 2 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  img: { width: '100%', height: '100%' },
  noPhoto: { flex: 1, minHeight: 120, alignItems: 'center', justifyContent: 'center' },
  words: { paddingHorizontal: 13, paddingBottom: 14, marginTop: 130, gap: 2 },
  wideWords: { paddingHorizontal: 20, paddingBottom: 20 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  // §46.1 geometric discovery marker: a small rotated square in the gem accent.
  marker: { width: 12, height: 12, transform: [{ rotate: '45deg' }], backgroundColor: GEM_ACCENT },
  markerLarge: { width: 34, height: 34 },
  title: { flexShrink: 1, color: color.onInk, fontSize: 19, lineHeight: 22, fontWeight: '800', letterSpacing: -0.6 },
  wideTitle: { ...voice.section },
  area: { color: color.onInkMute, fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.1 },
  labels: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 10, rowGap: 1, marginTop: 5 },
  state: { color: GEM_ACCENT, fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3 },
  stateMuted: { color: color.onInkMute },
  observation: { color: color.onInk, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3 },
  confidence: { color: color.onInkMute, fontSize: 14, lineHeight: 20, fontWeight: '600', letterSpacing: -0.1 },
  note: { color: color.onInkMute, fontSize: 14, lineHeight: 19, letterSpacing: -0.1, marginTop: 4 },
});
