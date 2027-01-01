import React, { useState } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { cityPhotoUri, scenePhotoUri, type SceneName } from '../../lib/visuals/cityPhotos.ts';
import { brand } from '../../theme/brand.ts';

/**
 * How dark the photograph gets for the words on it. White words need 4.5:1 over the brightest sky there is, so each
 * shade is measured against a white picture: see cityPhotos.test.ts.
 */
export const SHADES = {
  /** Words along the lower part. Clear above. */
  foot: { colors: ['rgba(20,20,22,0)', 'rgba(20,20,22,0.62)', 'rgba(20,20,22,0.9)'], locations: [0.3, 0.62, 1] },
  /** The clock and a header above, a headline below. */
  hero: { colors: ['rgba(20,20,22,0.64)', 'rgba(20,20,22,0.6)', 'rgba(20,20,22,0.12)', 'rgba(20,20,22,0.62)', 'rgba(20,20,22,0.94)'], locations: [0, 0.11, 0.34, 0.6, 1] },
  /** Words anywhere. */
  even: { colors: ['rgba(20,20,22,0.6)', 'rgba(20,20,22,0.66)'], locations: [0, 1] },
} as const;

interface CityPhotoProps {
  /** Shows this city, or the sunset below when there is no photograph of it. */
  city?: string | null;
  /** A travel scene that is no city in particular. */
  scene?: SceneName;
  shade?: keyof typeof SHADES | 'none';
  /** The size the photograph is fetched at, in points. Twice the drawn size is sharp on every phone. */
  width?: number;
  height?: number;
  /** Drawn over the sunset when there is no photograph. */
  fallback?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}

/** A photograph that fills its box. Until it loads, or if it never does, the box is a sunset in the colours of the brand. */
export function CityPhoto({ city, scene, shade = 'foot', width, height, fallback, style, children }: CityPhotoProps) {
  const uri = scene ? scenePhotoUri(scene, width, height) : cityPhotoUri(city, width, height);
  const [failed, setFailed] = useState<string | null>(null);
  const shown = uri && failed !== uri;
  return (
    <View style={[s.box, style]}>
      <LinearGradient colors={['#2A1D22', '#8E3325', brand.orange]} locations={[0, 0.62, 1]} start={{ x: 0.1, y: 0 }} end={{ x: 0.9, y: 1 }}
        style={StyleSheet.absoluteFill} pointerEvents="none" />
      {shown ? (
        <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={350} cachePolicy="memory-disk"
          onError={() => setFailed(uri)} accessible={false} alt="" pointerEvents="none" />
      ) : fallback}
      {shade !== 'none' && (
        <LinearGradient colors={SHADES[shade].colors} locations={SHADES[shade].locations as readonly [number, number, ...number[]]}
          style={StyleSheet.absoluteFill} pointerEvents="none" />
      )}
      {children}
    </View>
  );
}

const s = StyleSheet.create({ box: { overflow: 'hidden', backgroundColor: brand.ink } });
