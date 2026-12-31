/**
 * DrawnMap: the world at night. Every light is a real city or country of the app's own tables, on ink, with the places
 * of this passport as pins. The web build has no interactive map; this is what it shows instead of an empty box.
 */
import React, { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { brand, corner } from '../../theme/brand.ts';
import { CITY_CENTROIDS, COUNTRY_CENTROIDS } from '../../lib/cityCentroids.ts';
import { drawMap, mapHeight, type PlacedPin } from './mapProjection.ts';

const LIGHTS = [...Object.values(CITY_CENTROIDS), ...Object.values(COUNTRY_CENTROIDS)];

interface Props {
  pins: PlacedPin[];
  /** How far apart two pins stand at least. A pin with a name on it needs more than one with a number. */
  apart?: number;
  renderPin: (key: string) => React.ReactNode;
  children?: React.ReactNode;
}

export function DrawnMap({ pins, apart, renderPin, children }: Props) {
  // A phone's width until the page has measured it, so that the pins are there from the first frame.
  const [width, setWidth] = useState(343);
  const height = mapHeight(pins, width, MARGIN);
  const map = useMemo(() => {
    const { pins: drawn, project } = drawMap(pins, width, height, MARGIN, apart);
    const lights = LIGHTS.map(project)
      .filter(({ x, y }) => x > 0 && y > 0 && x < width && y < height)
      .map(({ x, y }) => `M${x.toFixed(1)} ${y.toFixed(1)}h.01`).join('');
    return { drawn, lights };
  }, [pins, width, height, apart]);

  return (
    <View style={[s.map, { height }]} onLayout={({ nativeEvent }) => setWidth(Math.round(nativeEvent.layout.width))}>
      {map.lights ? (
        <Svg width={width} height={height} style={StyleSheet.absoluteFill} aria-hidden>
          <Path d={map.lights} stroke="#8A8A95" strokeWidth={3.6} strokeLinecap="round" fill="none" />
        </Svg>
      ) : null}
      {map.drawn.map(pin => (
        <View key={pin.key} pointerEvents="box-none" style={[s.pin, { left: pin.x - PIN / 2, top: pin.y - 22 }]}>{renderPin(pin.key)}</View>
      ))}
      {children}
    </View>
  );
}

const MARGIN = 48;
/** The room of a pin, wide enough for the longest name on one. */
const PIN = 160;

const s = StyleSheet.create({
  map: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  pin: { position: 'absolute', width: PIN, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
