import React, { useId, useMemo } from 'react';
import { View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { activities, lights, type StampStyle } from '../../lib/cityStamps/personal.ts';
import type { CityDesign } from '../../lib/cityStamps/catalog.ts';
import { cityStampSvg } from '../../lib/cityStamps/postage.ts';

interface Props {
  personal?: StampStyle;
  design: CityDesign;
  size: number;
  rotate?: number;
  label?: string;
}

/** All detail levels use the same plate. Scope clip paths per mounted copy,
 * including the off-screen export card, so a web grid cannot clip its neighbors. */
export function CityStampArtwork({ design, size, rotate = 0, label, personal }: Props) {
  const id = useId();
  const { city, country, scene, seed } = design;
  const xml = useMemo(() => cityStampSvg({ city, country, scene, seed }, size, id, personal),
    [city, country, scene, seed, size, id, personal]);
  const description = personal && label
    ? [label, personal.district, personal.light !== 'original' && lights[personal.light],
      personal.activity !== 'none' && activities[personal.activity]].filter(Boolean).join(', ')
    : label;
  return (
    <View
      testID="city-stamp-artwork"
      accessible={!!label}
      accessibilityRole="image"
      accessibilityLabel={description}
      style={{ width: size, height: size, transform: [{ rotate: `${rotate}deg` }] }}
    >
      <SvgXml xml={xml} width={size} height={size} />
    </View>
  );
}
