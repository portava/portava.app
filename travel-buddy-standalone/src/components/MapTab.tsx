/**
 * MapTab — Passport travel map.
 *
 * Renders a live MapLibre world map with country-level stamp markers.
 * Markers are placed at country centroids — exact GPS is never shown.
 *
 * Requires: @maplibre/maplibre-react-native + EAS dev build.
 * Style: MapTiler Streets when EXPO_PUBLIC_MAPTILER_KEY is set, else demo tiles.
 */
import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, Pressable,
  StyleSheet, ActivityIndicator,
} from 'react-native';
import { router } from 'expo-router';
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map: MapView, Camera } = _ml as typeof import('@maplibre/maplibre-react-native');
import type { CameraRef, LngLatBounds } from '@maplibre/maplibre-react-native';
import type { PassportPostcard } from '../types/models.ts';
import type { PostcardsWallNotice } from '../services/profile.ts';
import { ArrowUpRight } from 'lucide-react-native';
import { brand, corner, voice } from '../theme/brand.ts';
import { MapPrivacyLabel, MapSentinelView, PinMark, TravelMapNotice, TravelMapWords, useTravelMap } from './passport/TravelMapParts.tsx';
import { SpokenMarker } from './map/SpokenMarker.tsx';
import { countryPinName } from './map/pinName.ts';

// ── Map style ──────────────────────────────────────────────────────────────────

import { MAP_STYLE_URL, FALLBACK_MAP_STYLE_URL } from '../constants/mapStyle.ts';
import { webState } from '../lib/spokenOnWeb.ts';
const MAP_STYLE = MAP_STYLE_URL;

// ── Sub-components ────────────────────────────────────────────────────────────

interface CountryPinBadgeProps {
  country: string;
  count: number;
  selected: boolean;
  onPress: () => void;
}

function CountryPinBadge({ country, count, selected, onPress }: CountryPinBadgeProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={countryPinName(country, count)}
      accessibilityState={{ selected: Boolean(selected) }} {...webState({ selected: Boolean(selected) })}
      onPress={onPress} hitSlop={12}>
      <PinMark count={count} selected={selected} />
    </Pressable>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export interface MapTabProps {
  postcards: PassportPostcard[];
  /** Sentinel returned by the postcards endpoint — renders a graceful state instead of the map. */
  sentinel?: PostcardsWallNotice; /** Reads it again; offered only when it did not load. */ onRetry?: () => void;
}

/** Passport travel map — country-level markers and the stamp city list. */
export function MapTab({ sentinel, onRetry }: MapTabProps) {
  const cameraRef = useRef<CameraRef>(null);
  const { mapPayload, mapLoading, mapFailed, countryPins, reload } = useTravelMap();
  const [selectedCountry, setSelectedCountry] = useState<string | null>(null);

  const [mapStyle, setMapStyle] = useState(MAP_STYLE);

  // Fit camera to all country pins whenever they load
  useEffect(() => {
    if (!cameraRef.current || countryPins.length === 0) return;
    const lats = countryPins.map((p) => p.lat);
    const lngs = countryPins.map((p) => p.lng);
    const pad = 10;
    // LngLatBounds = [west, south, east, north]
    const bounds: LngLatBounds = [
      Math.min(...lngs) - pad,
      Math.min(...lats) - pad,
      Math.max(...lngs) + pad,
      Math.max(...lats) + pad,
    ];
    cameraRef.current.fitBounds(
      bounds,
      { padding: { top: 40, right: 20, bottom: 40, left: 20 }, duration: 600 },
    );
  }, [countryPins]);

  const selectedPin = countryPins.find((p) => p.country === selectedCountry) ?? null;
  const hasMarkers = countryPins.length > 0;

  // Sentinel takes precedence — show a graceful state instead of the map.
  if (sentinel) return <MapSentinelView kind={sentinel} onRetry={onRetry} />;

  return (
    <View style={mp.wrap}>

      {/* ── Interactive travel map ─────────────────────────────────────────── */}
      <View style={mp.mapWrap}>
        {/* Full-screen map button */}
        <Pressable accessibilityRole="button"
          style={({ pressed }) => [mp.fullMapBtn, pressed && mp.pressed]}
          onPress={() => router.push('/map?entityTypes=stamps&mode=passport&entry=passport' as any)}
          hitSlop={4}
        >
          <Text style={mp.fullMapBtnText}>Open full map</Text>
          <ArrowUpRight size={19} strokeWidth={2.4} color={brand.ink} />
        </Pressable>
        {mapLoading && (
          <View style={mp.mapLoader}>
            <ActivityIndicator size="small" color={brand.paper} />
          </View>
        )}
        <MapView
          mapStyle={mapStyle}
          style={mp.mapView}
          onDidFailLoadingMap={() => { if (mapStyle !== FALLBACK_MAP_STYLE_URL) setMapStyle(FALLBACK_MAP_STYLE_URL); }}
        >
          <Camera
            ref={cameraRef}
            initialViewState={{ center: [10, 20], zoom: 1.2 }}
          />
          {countryPins.map((pin) => {
            const selected = selectedCountry === pin.country;
            return (
              <SpokenMarker
                key={pin.country}
                name={countryPinName(pin.country, pin.stampCount)}
                selected={selected}
                lngLat={[pin.lng, pin.lat]}
              >
                <CountryPinBadge
                  country={pin.country}
                  count={pin.stampCount}
                  selected={selected}
                  onPress={() =>
                    setSelectedCountry((prev) =>
                      prev === pin.country ? null : pin.country,
                    )
                  }
                />
              </SpokenMarker>
            );
          })}
        </MapView>

        {!mapLoading && !hasMarkers ? <TravelMapNotice failed={mapFailed} onRetry={reload} /> : <MapPrivacyLabel />}
      </View>

      <TravelMapWords mapPayload={mapPayload} mapLoading={mapLoading} selectedPin={selectedPin} onClose={() => setSelectedCountry(null)} closeLabel="Close country details" />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const mp = StyleSheet.create({
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  wrap: { paddingHorizontal: 16, paddingBottom: 32 },
  mapWrap: { height: 380, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  mapView: { flex: 1 },
  mapLoader: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', zIndex: 10, backgroundColor: 'rgba(20,20,22,0.72)' },
  fullMapBtn: {
    position: 'absolute', top: 12, right: 12, zIndex: 20, flexDirection: 'row', alignItems: 'center', gap: 7,
    minHeight: 48, borderRadius: 24, paddingHorizontal: 18, backgroundColor: brand.paper,
  },
  fullMapBtnText: { ...voice.button, color: brand.ink },
});
