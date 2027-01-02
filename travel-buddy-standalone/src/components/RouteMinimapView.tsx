/**
 * RouteMinimapView
 *
 * Compact map showing numbered checkpoints, a dashed polyline between them,
 * the user's current location dot, and a highlighted "next stop" ring.
 * Built on MapLibre (replaces react-native-maps).
 * Metro picks RouteMinimapView.web.tsx on web.
 */
import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator, useWindowDimensions } from 'react-native';
// Safe-require pattern: a static import triggers TurboModuleRegistry at module
// evaluation time, which crashes route registration ("Tried to register two
// views with the same name MLRNCamera") on dev builds. See
// .agents/memory/maplibre-safe-require.md.
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map, Camera, GeoJSONSource, Layer } = _ml as typeof import('@maplibre/maplibre-react-native');
import { Maximize2 } from 'lucide-react-native';
import { avatar } from '../theme/tokens.ts';
import { brand, corner } from '../theme/brand.ts';
import { RouteStopMark } from './RouteStopMark.tsx';
import type { FullRoutePlan } from '../services/routePlan.ts';
import { computeViewport } from './routeMinimapViewport.ts'; import { SpokenMarker } from './map/SpokenMarker.tsx'; import { routeStopPin } from './map/pinName.ts'; import { spokenValue } from '../lib/spokenValue.ts';

// ── Map tile style ─────────────────────────────────────────────────────────────

import { MAP_STYLE_URL as MAP_STYLE, FALLBACK_MAP_STYLE_URL } from '../constants/mapStyle.ts';

// ── Types ──────────────────────────────────────────────────────────────────────

interface Props {
  routePlan: FullRoutePlan;
  userLat?: number | null;
  userLng?: number | null;
  onExpand?: () => void;
  height?: number;
}

// computeViewport lives in ./routeMinimapViewport.ts so it can be unit-tested
// without a React Native renderer.

// ── Component ─────────────────────────────────────────────────────────────────

export function RouteMinimapView({ routePlan, userLat, userLng, onExpand, height = 220 }: Props) {
  const { stops } = routePlan;
  const [mapStyle, setMapStyle] = useState(MAP_STYLE);

  const { width } = useWindowDimensions(); // the page leaves a margin on both sides
  const viewport = useMemo(() => computeViewport(stops, { width: Math.min(width, 720) - 24, height }), [stops, width, height]);

  const routeLineData = useMemo(() => {
    const coords = stops
      .filter((s) => s.structuredLocation?.lat != null && s.structuredLocation?.lng != null)
      .map((s) => [s.structuredLocation.lng, s.structuredLocation.lat] as [number, number]);
    return {
      type: 'Feature' as const,
      geometry: { type: 'LineString' as const, coordinates: coords },
      properties: {},
    };
  }, [stops]);

  const userPointData = useMemo(() => {
    if (userLat == null || userLng == null) return null;
    return {
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [userLng, userLat] as [number, number] },
      properties: {},
    };
  }, [userLat, userLng]);

  const nextStopId = stops.find((s) => s.checkpointStatus === 'pending')?.id ?? null;

  if (!viewport) {
    return (
      <View style={[styles.placeholder, { height }]}>
        <ActivityIndicator color={brand.ink} />
      </View>
    );
  }

  return (
    <View style={[styles.container, { height }]}>
      <Map
        style={StyleSheet.absoluteFill}
        mapStyle={mapStyle}
        logo={false}
        attributionPosition={{ bottom: 4, right: 4 }}
        dragPan={false}
        touchZoom={false}
        touchRotate={false}
        touchPitch={false}
        onDidFailLoadingMap={() => { if (mapStyle !== FALLBACK_MAP_STYLE_URL) setMapStyle(FALLBACK_MAP_STYLE_URL); }}
      >
        <Camera
          initialViewState={{
            center: viewport.center,
            zoom: viewport.zoom,
          }}
        />

        {routeLineData.geometry.coordinates.length >= 2 && (
          <GeoJSONSource id="route-line-src" data={routeLineData}>
            <Layer
              id="route-line-layer"
              type="line"
              paint={{
                'line-color': brand.ink,
                'line-width': 3,
                'line-dasharray': [6, 3],
              }}
            />
          </GeoJSONSource>
        )}

        {stops.map((stop, idx) => {
          const loc = stop.structuredLocation;
          if (loc?.lat == null || loc?.lng == null) return null;
          const { name, value } = routeStopPin(stop, idx, nextStopId);

          return (
            <SpokenMarker
              key={stop.id}
              name={name}
              value={value}
              lngLat={[loc.lng, loc.lat]}
            >
              <View accessible accessibilityLabel={name} accessibilityValue={spokenValue(value)}>
                <RouteStopMark number={idx + 1} status={stop.checkpointStatus} next={stop.id === nextStopId} size="map" onMap />
              </View>
            </SpokenMarker>
          );
        })}

        {userPointData && (
          <GeoJSONSource id="user-loc-src" data={userPointData}>
            <Layer
              id="user-loc-layer"
              type="circle"
              paint={{
                'circle-radius': 8,
                'circle-color': brand.orange,
                'circle-stroke-color': brand.paper,
                'circle-stroke-width': 3,
              }}
            />
          </GeoJSONSource>
        )}
      </Map>

      {onExpand && (
        <Pressable accessibilityRole="button" accessibilityLabel="Open the full map" style={({ pressed }) => [styles.expandBtn, pressed && styles.pressed]} onPress={onExpand} hitSlop={8}>
          <Maximize2 size={20} strokeWidth={2.3} color={brand.ink} />
        </Pressable>
      )}

      <View style={styles.legend}>
        <Text style={styles.legendText}>
          {stops.filter((s) => s.checkpointStatus === 'arrived').length}/{stops.length} stops
        </Text>
      </View>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.soft },
  placeholder: { borderRadius: corner.card, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  expandBtn: {
    position: 'absolute', top: 12, right: 12, width: avatar.s46, height: avatar.s46, borderRadius: avatar.s46 / 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper,
  },
  pressed: { opacity: 0.9, transform: [{ scale: 0.95 }] },
  legend: { position: 'absolute', bottom: 12, left: 12, backgroundColor: brand.ink, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8 },
  legendText: { fontSize: 15, lineHeight: 19, fontWeight: '800', letterSpacing: -0.3, color: brand.paper },
});
