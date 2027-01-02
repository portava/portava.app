import React, { useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';
import { brand, corner } from '../../theme/brand.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { FitHeading } from './FitHeading.tsx';

/** The round corner between the photograph of a page one arrives on and the paper below it. */
export const HERO_CORNER = corner.card + 8;
/** As wide as the words and fields of these pages get. */
export const ARRIVAL_COLUMN = 560;

const ink = (depth: number) => `rgba(20,20,22,${depth})`;

/**
 * The shade of a photograph with large print on it, which needs 3:1: against a white sky that is 0.46 of ink. It is that
 * deep under the top row and from the headline down, wherever the headline begins, and between them the photograph is
 * lighter.
 *
 * `height`: of the shaded box. `foot`: from its lower edge up to the headline's upper one. `top`: the height of the clock.
 */
export function arrivalShade(height: number, foot: number, top: number) {
  const from = height > 0 && foot > 0 ? Math.max(0.16, Math.min(0.7, 1 - (foot + 8) / height)) : 0.46;
  const row = Math.min(from / 2, (top + 56) / Math.max(1, height));
  return {
    colors: [ink(0.5), ink(0.46), ink(0.28), ink(0.48), ink(0.92)] as const,
    locations: [0, row, (row + from) / 2, from, 1] as const,
  };
}

interface PhotoHeroProps {
  /** Without one the head of the page is ink. */
  scene?: SceneName;
  title: string;
  /** The height of the clock. */
  top: number;
  minHeight: number;
  /** The row above the headline. Small words in it need a ground of their own. */
  children?: React.ReactNode;
}

/** The head of a page one arrives on: a photograph from edge to edge, and the headline as wide as it. */
export function PhotoHero({ scene, title, top, minHeight, children }: PhotoHeroProps) {
  const window = useWindowDimensions();
  const [{ width, height }, setSize] = useState({ width: window.width, height: minHeight });
  const [headline, setHeadline] = useState(0);
  const box = [s.photo, { minHeight, paddingTop: top + 14 }];
  const words = (
    <View style={s.column}>
      <View>{children}</View>
      <View onLayout={event => setHeadline(event.nativeEvent.layout.height)}>
        <FitHeading title={title} color={brand.paper} width={Math.min(width, ARRIVAL_COLUMN) - 48} />
      </View>
    </View>
  );
  return (
    <View onLayout={event => setSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}>
      {scene ? (
        <CityPhoto scene={scene} shade="none" width={Math.min(width, 900)} height={minHeight} style={box}>
          <LinearGradient {...arrivalShade(height, headline + FOOT, top)} style={StyleSheet.absoluteFill} pointerEvents="none" />
          {words}
        </CityPhoto>
      ) : <View style={[box, s.ink]}>{words}</View>}
    </View>
  );
}

/** Between the headline and the lower edge of the photograph. */
const FOOT = 26;

const s = StyleSheet.create({
  photo: { borderBottomLeftRadius: HERO_CORNER, borderBottomRightRadius: HERO_CORNER, paddingBottom: FOOT },
  ink: { backgroundColor: brand.ink },
  column: { flex: 1, width: '100%', maxWidth: ARRIVAL_COLUMN, alignSelf: 'center', paddingHorizontal: 24, gap: 36, justifyContent: 'space-between' },
});
