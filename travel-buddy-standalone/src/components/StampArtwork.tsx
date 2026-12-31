/**
 * StampArtwork — master stamp component.
 *
 * City stamps use an illustrated plate. Other awards use the category artwork:
 *   size < 56   → StampIcon    (compact badge for lists/chips)
 *   56–119      → StampCard    (medium badge for grids/strips)
 *   120+        → StampDetailArtwork  (full artwork for modals)
 *
 * With `plate` an award that has neither a picture nor a city is the struck plate of the Passport, at every size: on the
 * pages of the owner's stamps it is then the same stamp as on the passport itself.
 *
 * All three sub-components share the same props contract so callers never
 * need to think about which one to use — just pass a `size`.
 *
 * When `stamp.universalArtworkUrl` is set the composited AI image is rendered
 * via expo-image with contentFit="contain" so the transparent frame is never
 * cropped. Falls back to the procedural art system on load error.
 */
import React, { useState } from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { Lock } from 'lucide-react-native';
import type { PassportStamp } from '../types/models.ts';
import { cityDesign } from '../lib/cityStamps/catalog.ts';
import { brand } from '../theme/brand.ts';
import { CityStampArtwork } from './stamps/CityStampArtwork.tsx';
import { StampIcon } from './StampIcon.tsx';
import { StampCard } from './StampCard.tsx';
import { StampDetailArtwork } from './StampDetailArtwork.tsx';
import { StampPlate } from './passport/StampPlate.tsx';

export interface StampArtworkProps {
  stamp: PassportStamp;
  /**
   * Width = height of the stamp. Controls which sub-component renders.
   * Default: 88.
   */
  size?: number;
  /** Optional tilt in degrees. */
  rotate?: number;
  /** Draw a stamp without a picture as the Passport does (see above). A locked one is a grey plate with a lock. */
  plate?: boolean;
  /** Tap handler. Wraps the component in a Pressable when provided. */
  onPress?: () => void;
}

const SMALLEST_PLATE = 128;

export function StampArtwork({ stamp, size = 88, rotate = 0, plate = false, onPress }: StampArtworkProps) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const artFailed = failedUrl === stamp.universalArtworkUrl;
  const city = cityDesign(stamp);
  // The plate cannot set its name smaller than it can be read, so a small one would break inside a word. It is struck
  // at a full size and drawn smaller instead: the same stamp from further away.
  const struck = Math.max(size, SMALLEST_PLATE);
  let child: React.ReactElement;

  if (stamp.universalArtworkUrl && !artFailed && !city?.scene && !(city && stamp.personalStyle)) {
    // AI-generated universal artwork — render the image via expo-image for
    // memory/disk caching; fall back to the procedural design on error.
    // contentFit="contain" preserves the transparent stamp frame (never crop).
    child = (
      <View
        style={[
          artStyles.frame,
          {
            width: size,
            height: size,
            borderRadius: size / 8,
            transform: rotate ? [{ rotate: `${rotate}deg` }] : undefined,
          },
          stamp.locked && artStyles.locked,
        ]}
      >
        <Image
          source={{ uri: stamp.universalArtworkUrl }}
          style={{ width: '100%', height: '100%' }}
          contentFit="contain"
          cachePolicy="memory-disk"
          onError={() => setFailedUrl(stamp.universalArtworkUrl)}
          accessibilityIgnoresInvertColors
        />
      </View>
    );
  } else if (city) {
    child = <CityStampArtwork personal={stamp.personalStyle ?? undefined} design={city} size={size} rotate={rotate} label={`${stamp.label}, ${city.city} stamp`} />;
  } else if (plate) {
    child = (
      <View accessible accessibilityRole="image" accessibilityLabel={[stamp.label, stamp.sublabel, stamp.locked && 'locked'].filter(Boolean).join(', ')}
        style={{ width: size, height: size, transform: [{ rotate: `${rotate}deg` }] }}>
        {stamp.locked ? (
          <View style={[artStyles.closed, { width: size, height: size }]}>
            <Lock size={size / 4.6} strokeWidth={2.2} color={brand.secondary} />
            <Text style={artStyles.closedName} numberOfLines={2} allowFontScaling={false}>{stamp.label}</Text>
          </View>
        ) : (
          <View style={[artStyles.print, { width: struck, height: struck, left: (size - struck) / 2, top: (size - struck) / 2, transform: [{ scale: size / struck }] }]}>
            <StampPlate label={stamp.label} sublabel={stamp.sublabel} size={struck} place={stamp.kind === 'city'} />
          </View>
        )}
      </View>
    );
  } else if (size < 56) {
    child = <StampIcon stamp={stamp} size={size} />;
  } else if (size < 120) {
    child = <StampCard stamp={stamp} size={size} rotate={rotate} />;
  } else {
    child = rotate ? (
      <View style={{ transform: [{ rotate: `${rotate}deg` }] }}><StampDetailArtwork stamp={stamp} size={size} /></View>
    ) : <StampDetailArtwork stamp={stamp} size={size} />;
  }

  if (onPress) {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={stamp.label} onPress={onPress} hitSlop={4}>
        {child}
      </Pressable>
    );
  }

  return child;
}

const artStyles = StyleSheet.create({
  print: { position: 'absolute' },
  frame: {
    overflow: 'hidden',
    backgroundColor: 'rgba(0,0,0,0.05)',
  },
  locked: {
    opacity: 0.35,
  },
  closed: { borderRadius: 14, borderWidth: 2, borderStyle: 'dashed', borderColor: '#A9AAB4', backgroundColor: '#E1E2E7', alignItems: 'center', justifyContent: 'center', gap: 8, padding: 10 },
  closedName: { fontSize: 17, lineHeight: 20, fontWeight: '800', letterSpacing: -0.4, textAlign: 'center', color: brand.secondary },
});

// Re-export sub-components and types for convenience
export { StampIcon } from './StampIcon.tsx';
export { StampCard } from './StampCard.tsx';
export { StampDetailArtwork } from './StampDetailArtwork.tsx';
export { StampShareCard } from './StampShareCard.tsx';
export type { StampShareVisibility } from './StampShareCard.tsx';
