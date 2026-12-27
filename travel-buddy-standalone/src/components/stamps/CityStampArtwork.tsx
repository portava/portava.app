import React, { useId, useMemo } from 'react';
import { View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import type { CityDesign } from '../../lib/cityStamps/catalog.ts';
import { cityStampSvg } from '../../lib/cityStamps/postage.ts';

interface Props {
  design: CityDesign;
  size: number;
  rotate?: number;
  label?: string;
}

/** All detail levels use the same plate. Scope clip paths per mounted copy,
 * including the off-screen export card, so a web grid cannot clip its neighbors. */
export function CityStampArtwork({ design, size, rotate = 0, label }: Props) {
  const id = useId();
  const { city, country, scene, seed } = design;
  const xml = useMemo(() => cityStampSvg({ city, country, scene, seed }, size, id),
    [city, country, scene, seed, size, id]);
  return (
    <View
      testID="city-stamp-artwork"
      accessible={!!label}
      accessibilityRole="image"
      accessibilityLabel={label}
      style={{ width: size, height: size, transform: [{ rotate: `${rotate}deg` }] }}
    >
      <SvgXml xml={xml} width={size} height={size} />
    </View>
  );
}
