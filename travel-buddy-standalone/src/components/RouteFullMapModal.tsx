/**
 * RouteFullMapModal — full-screen native map modal for a route plan.
 * Uses MapLibre (replaces react-native-maps).
 * Metro picks RouteFullMapModal.web.tsx instead when bundling for web.
 */
import React, { useContext, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native'; import { Modal } from './ui/Modal.tsx';
// Safe-require pattern: a static import triggers TurboModuleRegistry at module
// evaluation time, which crashes route registration ("Tried to register two
// views with the same name MLRNCamera") on dev builds. See
// .agents/memory/maplibre-safe-require.md.
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map, Camera, GeoJSONSource, Layer } = _ml as typeof import('@maplibre/maplibre-react-native');
import { Minimize2 } from 'lucide-react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { brand, corner } from '../theme/brand.ts';
import { RouteStopMark } from './RouteStopMark.tsx';
import type { RouteStop, RouteLeg } from '../services/routePlan.ts';
import { SpokenMarker } from './map/SpokenMarker.tsx';
import { routeStopPin } from './map/pinName.ts';
import { spokenValue } from '../lib/spokenValue.ts';

// ── Map tile style ─────────────────────────────────────────────────────────────

import { MAP_STYLE_URL as MAP_STYLE, FALLBACK_MAP_STYLE_URL } from '../constants/mapStyle.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface RouteFullMapModalProps {
  visible: boolean;
  onClose: () => void;
  stops: RouteStop[];
  legs: RouteLeg[];
  userLat?: number | null;
  userLng?: number | null;
}

// ── Viewport helper ───────────────────────────────────────────────────────────

function computeViewport(stops: RouteStop[]) {
  const pts = stops
    .map((s) => ({ lat: s.structuredLocation?.lat, lng: s.structuredLocation?.lng }))
    .filter((p): p is { lat: number; lng: number } => p.lat != null && p.lng != null);
  if (pts.length === 0) return null;
  const lats = pts.map((p) => p.lat);
  const lngs = pts.map((p) => p.lng);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const latDelta = Math.max((maxLat - minLat) * 1.5, 0.015);
  const lngDelta = Math.max((maxLng - minLng) * 1.5, 0.015);
  return {
    center: [(minLng + maxLng) / 2, (minLat + maxLat) / 2] as [number, number],
    zoom: Math.min(
      Math.log2(360 / lngDelta),
      Math.log2(180 / latDelta),
    ) - 0.5,
  };
}

// ── Component ─────────────────────────────────────────────────────────────────

export function RouteFullMapModal({
  visible,
  onClose,
  stops,
  legs: _legs,
  userLat,
  userLng,
}: RouteFullMapModalProps) {
  void _legs;
  const insets = useContext(SafeAreaInsetsContext) ?? { top: 0, bottom: 0 };
  const [mapStyle, setMapStyle] = useState(MAP_STYLE);

  const viewport = computeViewport(stops);
  const nextStopId = stops.find((s) => s.checkpointStatus === 'pending')?.id ?? null;

  const routeLineData = {
    type: 'Feature' as const,
    geometry: {
      type: 'LineString' as const,
      coordinates: stops
        .filter((s) => s.structuredLocation?.lat != null && s.structuredLocation?.lng != null)
        .map((s) => [s.structuredLocation.lng, s.structuredLocation.lat] as [number, number]),
    },
    properties: {},
  };

  const userPointData =
    userLat != null && userLng != null
      ? {
          type: 'Feature' as const,
          geometry: {
            type: 'Point' as const,
            coordinates: [userLng, userLat] as [number, number],
          },
          properties: {},
        }
      : null;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: brand.ink }}>
        {viewport ? (
          <Map
            style={{ flex: 1 }}
            mapStyle={mapStyle}
            logo={false}
            attributionPosition={{ bottom: 4, right: 4 }}
            onDidFailLoadingMap={() => { if (mapStyle !== FALLBACK_MAP_STYLE_URL) setMapStyle(FALLBACK_MAP_STYLE_URL); }}
          >
            <Camera
              initialViewState={{
                center: viewport.center,
                zoom: viewport.zoom,
              }}
            />

            {routeLineData.geometry.coordinates.length >= 2 && (
              <GeoJSONSource id="fm-route-line-src" data={routeLineData}>
                <Layer
                  id="fm-route-line-layer"
                  type="line"
                  paint={{
                    'line-color': brand.ink,
                    'line-width': 4,
                    'line-dasharray': [8, 4],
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
              <GeoJSONSource id="fm-user-loc-src" data={userPointData}>
                <Layer
                  id="fm-user-loc-layer"
                  type="circle"
                  paint={{
                    'circle-radius': 10,
                    'circle-color': brand.orange,
                    'circle-stroke-color': brand.paper,
                    'circle-stroke-width': 3,
                  }}
                />
              </GeoJSONSource>
            )}
          </Map>
        ) : (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={fm.none}>No location data</Text>
          </View>
        )}

        <Pressable accessibilityRole="button" style={({ pressed }) => [fm.closeBtn, { top: Math.max(insets.top, 12) + 8 }, pressed && fm.pressed]} onPress={onClose} hitSlop={12}>
          <Minimize2 size={20} strokeWidth={2.3} color={brand.ink} />
          <Text style={fm.closeBtnText}>Close map</Text>
        </Pressable>

        <ScrollView style={[fm.legend, { bottom: insets.bottom + 28 }]} contentContainerStyle={fm.legendIn} showsVerticalScrollIndicator={false}>
          {stops.map((s, idx) => (
            <View key={s.id} style={fm.legendRow}>
              <RouteStopMark number={idx + 1} status={s.checkpointStatus} next={s.id === nextStopId} />
              <Text style={fm.legendTitle} numberOfLines={2}>{s.title}</Text>
            </View>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const fm = StyleSheet.create({
  none: { fontSize: 19, lineHeight: 26, fontWeight: '700', letterSpacing: -0.35, color: brand.paper },
  closeBtn: {
    position: 'absolute', right: 16, flexDirection: 'row', alignItems: 'center', gap: 8,
    minHeight: 48, borderRadius: 24, paddingHorizontal: 20, backgroundColor: brand.paper,
  },
  pressed: { opacity: 0.9, transform: [{ scale: 0.975 }] },
  closeBtnText: { fontSize: 16, lineHeight: 21, fontWeight: '800', letterSpacing: -0.3, color: brand.ink },
  legend: { position: 'absolute', left: 12, right: 12, maxHeight: 224, borderRadius: corner.card, backgroundColor: brand.paper },
  legendIn: { paddingHorizontal: 18, paddingVertical: 10 },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 46 },
  legendTitle: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
});
