/**
 * CompassMiniMap — inline mini-map preview for Compass chat answers.
 *
 * Renders a small non-interactive MapLibre map with numbered pins for the
 * hydrated coordinates in a Compass `map` or `comparison` block. Tapping the
 * map surface fires `onPress` (the caller opens the full /map screen focused);
 * the map itself accepts no gestures, so it never fights the chat scroll.
 *
 * Web builds pick CompassMiniMap.web.tsx (MapLibre React Native is
 * native-only — see the maplibre web-split convention).
 */
import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map, Camera } = _ml as typeof import('@maplibre/maplibre-react-native');
import { Maximize2 } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { MAP_STYLE_URL, FALLBACK_MAP_STYLE_URL } from '../../constants/mapStyle.ts';
import { miniMapViewport, type CompassMiniMapPoint } from './compassMiniMapShared.ts';
import { SpokenMarker } from '../map/SpokenMarker.tsx';

// Shared style — see constants/mapStyle.ts. This file carried a second,
// character-identical copy of the divergent MapTiler URL that DiscoveryMapView
// had, with the same stale v1 `maps/streets` id and the same demotiles
// debug-basemap fallback. Two copies of one wrong decision is why this is fixed
// in both places rather than only on the flagship map.

export interface CompassMiniMapProps {
  points: CompassMiniMapPoint[];
  /** Tap anywhere on the preview — caller opens /map focused. */
  onPress?: () => void;
  height?: number;
  testID?: string;
}

export function CompassMiniMap({ points, onPress, height = 160, testID }: CompassMiniMapProps) {
  const { width } = useWindowDimensions(); // the narrowest place it stands in leaves 90 of the window beside it
  const viewport = useMemo(() => miniMapViewport(points, { width: width - 90, height }), [points, width, height]);
  // Declared BEFORE the early return below — a hook after a conditional return
  // would break the rules of hooks on the no-viewport path.
  const [mapStyle, setMapStyle] = useState<string>(MAP_STYLE_URL);
  if (!viewport) return null;

  return (
    <Pressable
      style={({ pressed }) => [s.container, { height }, pressed && s.pressed]}
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel="Open the full map"
      testID={testID}
    >
      <Map
        style={StyleSheet.absoluteFill}
        mapStyle={mapStyle}
        onDidFailLoadingMap={() => {
          if (mapStyle !== FALLBACK_MAP_STYLE_URL) setMapStyle(FALLBACK_MAP_STYLE_URL);
        }}
        logo={false}
        attributionPosition={{ bottom: 4, right: 4 }}
        dragPan={false}
        touchZoom={false}
        touchRotate={false}
        touchPitch={false}
      >
        <Camera initialViewState={{ center: viewport.center, zoom: viewport.zoom }} />
        {points.map((p, idx) => (
          // The whole preview is one button for a screen reader, so the pin in it has no label of its own.
          <SpokenMarker key={p.id} name={`${idx + 1}. ${p.label}`} lngLat={[p.lng, p.lat]}>
            <View style={s.pin}>
              <Text style={s.pinLabel}>{idx + 1}</Text>
            </View>
          </SpokenMarker>
        ))}
      </Map>
      {onPress ? (
        <View style={s.expandBadge} pointerEvents="none">
          <Maximize2 size={12} color={color.ink} />
        </View>
      ) : null}
    </Pressable>
  );
}

const PIN_SIZE = 24;

const s = StyleSheet.create({
  container: {
    borderRadius: radius.sm,
    overflow: 'hidden',
    backgroundColor: color.haze,
  },
  pressed: { opacity: 0.85 },
  pin: {
    width: PIN_SIZE,
    height: PIN_SIZE,
    borderRadius: PIN_SIZE / 2,
    backgroundColor: color.signal,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#fff',
  },
  pinLabel: { ...t.small, color: '#fff', fontSize: 10, fontWeight: '700' },
  expandBadge: {
    position: 'absolute',
    top: space.sm,
    right: space.sm,
    backgroundColor: 'rgba(255,255,255,0.92)',
    borderRadius: radius.sm,
    padding: 5,
  },
});
