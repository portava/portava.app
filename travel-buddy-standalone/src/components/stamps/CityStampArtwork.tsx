import React, { useId, useMemo } from 'react';
import { View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { detailLabels, activities, lights, type StampStyle } from '../../lib/cityStamps/personal.ts';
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
  // Keep personal captions in the 84-point Passport share strip. The SVG
  // viewBox scales the detailed plate down without changing the native layout.
  const plateSize = size >= 84 && personal && (personal.district || personal.inscription || personal.date)
    ? Math.max(size, 116) : size;
  const xml = useMemo(() => cityStampSvg({ city, country, scene, seed }, plateSize, id, personal),
    [city, country, scene, seed, plateSize, id, personal]);
  const description = personal && label
    ? [label, personal.district, personal.light !== 'original' && lights[personal.light],
      personal.activity !== 'none' && activities[personal.activity], ...detailLabels(personal)].filter(Boolean).join(', ')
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
