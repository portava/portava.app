import { cityDesign } from '../../lib/cityStamps/catalog.ts';
/**
 * UniversalStampArtwork
 *
 * Renders AI-generated catalog artwork when available, or falls back to the
 * existing StampArtwork design-system visual (shape + colors + icon).
 *
 * Props:
 *   activeArtworkUrl — full ~1024px composited stamp URL (null = not yet ready)
 *   thumbnailUrl     — 256px thumbnail URL for small render sizes (optional)
 *   stamp            — legacy PassportStamp for fallback artwork / accessibility
 *   size             — width/height in px (default 88)
 *   rotate           — tilt in degrees (passed to fallback)
 *   showPendingLabel — explicitly show a known pending artwork job (default false)
 *
 * URL selection by size:
 *   size < 120  → prefer thumbnailUrl, fall back to activeArtworkUrl
 *   size >= 120 → prefer activeArtworkUrl, fall back to thumbnailUrl
 *
 * Fallback chain: preferred URL → alternate URL → procedural StampArtwork
 * Never renders blank for a stamp that has procedural artwork.
 *
 * Composited art uses contentFit="contain" — it has its own transparent
 * frame and must never be cropped.
 */
import React, { useState } from 'react';
import { Platform, View, Text, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { useStampStyle } from '../../hooks/useStampStyle.ts';
import { StampArtwork } from '../StampArtwork.tsx';
import { resolveArtwork } from '../../lib/stampArtworkResolver.ts';
import type { PassportStamp } from '../../types/models.ts';

interface Props {
  isOwner?: boolean;
  activeArtworkUrl?: string | null;
  thumbnailUrl?: string | null;
  stamp: PassportStamp;
  size?: number;
  rotate?: number;
  showPendingLabel?: boolean;
}

function isValidUrl(u: string | null | undefined): u is string {
  return Boolean(u && !u.startsWith('data:'));
}

export function UniversalStampArtwork({
  activeArtworkUrl,
  thumbnailUrl,
  stamp: base,
  isOwner,
  size = 88,
  rotate = 0,
  showPendingLabel = false,
}: Props) {
  const { stamp } = useStampStyle(base, isOwner);
  // Build the ordered list of URLs to try based on render size.
  const useThumbnailFirst = size < 120;
  const orderedUrls: string[] = useThumbnailFirst
    ? [thumbnailUrl, activeArtworkUrl].filter(isValidUrl)
    : [activeArtworkUrl, thumbnailUrl].filter(isValidUrl);

  // Remove duplicates (thumbnailUrl === activeArtworkUrl corner case)
  const uniqueUrls = [...new Set(orderedUrls)];

  // A late native error belongs to one attempt, even if the same thumbnail
  // comes back after a refresh. Reset before displaying a changed URL order.
  const [first, second] = uniqueUrls;
  const [attempt, setAttempt] = useState({ first, second, index: 0, generation: 0 });
  if (first !== attempt.first || second !== attempt.second) {
    setAttempt({ first, second, index: 0, generation: attempt.generation + 1 });
  }
  const onError = () => setAttempt(current => current === attempt
    ? { ...current, index: current.index + 1, generation: current.generation + 1 }
    : current);

  const urlToRender = uniqueUrls[attempt.index] ?? null;
  const hasArtwork = urlToRender !== null;

  // Build accessibility label from resolved artwork descriptor.
  const art = resolveArtwork(stamp);
  const artLabel = `${stamp.label ?? art.categoryLabel} — ${art.rarity} stamp${stamp.locked ? ', locked' : ''}`;

  if (hasArtwork && !stamp.personalStyle && !cityDesign(stamp)?.scene) {
    return (
      <View style={{ width: size, height: size }}>
        <Image
          key={attempt.generation}
          source={{ uri: urlToRender! }}
          style={{ width: size, height: size, borderRadius: size * 0.12 }}
          contentFit="contain"
          cachePolicy="memory-disk"
          onError={onError}
          accessible={Platform.OS === 'ios'} accessibilityLabel={artLabel}
          accessibilityIgnoresInvertColors
          testID="stamp-artwork-image"
        />
      </View>
    );
  }

  // A definition can point back to the same failed catalog image. Skip a
  // duplicate request so the city illustration appears as soon as both fail.
  const fallback = stamp.universalArtworkUrl && uniqueUrls.includes(stamp.universalArtworkUrl)
    ? { ...stamp, universalArtworkUrl: undefined } : stamp;
  return (
    <View style={{ alignItems: 'center' }}>
      <StampArtwork stamp={fallback} size={size} rotate={rotate} />
      {showPendingLabel && !stamp.locked && (
        <Text style={[styles.pendingLabel, { fontSize: Math.max(8, Math.round(size * 0.1)) }]}>
          ✦ artwork being prepared
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  pendingLabel: {
    color: '#9CA3AF',
    fontStyle: 'italic',
    textAlign: 'center',
    marginTop: 2,
  },
});
