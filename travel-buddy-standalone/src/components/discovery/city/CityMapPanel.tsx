import React, { memo, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { router } from 'expo-router';
import Svg, { Circle, Path } from 'react-native-svg';
import { MapPinned } from 'lucide-react-native';
import type { DiscoveryPlace } from '../../../services/discovery.ts';
import { listPartialNotice } from '../../../services/discoveryCoverageNotice.ts';
import { brand, corner, displayText, displayWidth, voice } from '../../../theme/brand.ts';
import { neighborhoodsOf, placeKey, plotPlaces } from './cityPlaces.ts';

const PLOT = 218, EDGE = 30;

interface CityMapPanelProps {
  city: string;
  lat?: number | null;
  lng?: number | null;
  zoom?: number;
  /** Every place of this city that is loaded. */
  places: readonly DiscoveryPlace[];
  /** A list that these places come from did not come whole. */
  partial?: boolean;
}

/** The map page, open on this city. */
export function cityMapHref(city: string, lat?: number | null, lng?: number | null, zoom?: number): string {
  const at = Number.isFinite(lat) && Number.isFinite(lng) ? `&lat=${lat}&lng=${lng}&zoom=${zoom ?? 12}` : '';
  return `/map?entry=unknown&title=${encodeURIComponent(city)}${at}`;
}

/** The way to the map. The dots are the loaded places where they lie to each other, and not a drawing. */
export const CityMapPanel = memo(function CityMapPanel({ city, lat, lng, zoom, places, partial = false }: CityMapPanelProps) {
  const [width, setWidth] = useState(343);
  const { fontScale } = useWindowDimensions();
  const points = useMemo(() => plotPlaces(places), [places]);
  const areas = useMemo(() => {
    const at = new Map(points.map(point => [point.key, point]));
    return neighborhoodsOf(places, city).map(area => ({ name: area.name, own: area.places.flatMap(place => at.get(placeKey(place)) ?? []) }));
  }, [points, places, city]);
  const across = (x: number) => EDGE + x * (width - 2 * EDGE), down = (y: number) => EDGE + y * (PLOT - 2 * EDGE);
  const larger = Math.min(1.2, Math.max(1, fontScale));
  // A name stands beside a dot of its own, where it covers no dot and no other name. One that has no such room is left out.
  const names: { name: string; left: number; right: number; top: number; bottom: number }[] = [];
  for (const area of areas) {
    const wide = displayWidth(area.name) * 15 * larger + 6;
    const spot = area.own.flatMap(dot => [across(dot.x) + 13, across(dot.x) - 13 - wide].map(left => (
      { name: area.name, left, right: left + wide, top: down(dot.y) - 10 * larger, bottom: down(dot.y) + 10 * larger })))
      .find(box => box.left >= 8 && box.right <= width - 8
        && points.every(point => across(point.x) + 8 < box.left || across(point.x) - 8 > box.right || down(point.y) + 6 < box.top || down(point.y) - 6 > box.bottom)
        && names.every(other => other.right + 6 < box.left || other.left - 6 > box.right || other.bottom < box.top || other.top > box.bottom));
    if (spot) names.push(spot);
  }
  // Without dots the panel says nothing about the places.
  const notice = partial && points.length > 1 ? listPartialNotice('places', 'map') : null;
  return (
    <Pressable testID="city-map-panel" accessibilityRole="link" accessibilityLabel={[`See all of ${city} on the map`, notice].filter(Boolean).join('. ')} onLayout={event => setWidth(event.nativeEvent.layout.width)}
      onPress={() => router.push(cityMapHref(city, lat, lng, zoom) as never)} style={({ pressed }) => [s.panel, pressed && s.pressed]}>
      {points.length > 1 ? (
        <View style={s.plot} pointerEvents="none" aria-hidden>
          <Svg width={width} height={PLOT}>
            {[0.25, 0.5, 0.75].map(at => <Path key={`h${at}`} d={`M0 ${PLOT * at}H${width}`} stroke={brand.inkLine} strokeWidth={1.5} strokeDasharray="1 9" strokeLinecap="round" />)}
            {[0.2, 0.4, 0.6, 0.8].map(at => <Path key={`v${at}`} d={`M${width * at} 0V${PLOT}`} stroke={brand.inkLine} strokeWidth={1.5} strokeDasharray="1 9" strokeLinecap="round" />)}
            {points.map(point => <Circle key={point.key} cx={across(point.x)} cy={down(point.y)} r={7} fill={brand.orange} stroke={brand.ink} strokeWidth={2.5} />)}
          </Svg>
          {names.map(area => (
            <Text key={area.name} maxFontSizeMultiplier={1.2} numberOfLines={1} style={[s.area, { top: area.top, left: area.left, width: area.right - area.left }]}>{area.name}</Text>
          ))}
        </View>
      ) : null}
      <View style={s.foot}>
        {notice ? <Text style={s.partial} testID="city-map-partial">{notice}</Text> : null}
        <Text style={[displayText(38 / Math.max(1, fontScale)), s.title]}>See it all on the map</Text>
        <View style={s.button}>
          <MapPinned size={21} strokeWidth={2.3} color={brand.ink} />
          <Text style={s.buttonText}>Open the map</Text>
        </View>
      </View>
    </Pressable>
  );
});

const s = StyleSheet.create({
  panel: { marginTop: 44, marginHorizontal: 16, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  plot: { height: PLOT },
  area: { position: 'absolute', fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.4, color: brand.paper },
  foot: { padding: 22, paddingTop: 14, gap: 18 },
  title: { color: brand.paper },
  partial: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.onInk },
  button: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, borderRadius: 27, paddingHorizontal: 24, paddingVertical: 14, backgroundColor: brand.orange },
  buttonText: { ...voice.button, fontSize: 17, flexShrink: 1, color: brand.ink },
  pressed: { transform: [{ scale: 0.985 }], opacity: 0.92 },
});
