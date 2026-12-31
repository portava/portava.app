/**
 * MapTab.web — Web-safe version of the Passport travel map.
 *
 * MapLibre React Native is native-only, so the web build draws its own map
 * (DrawnMap), with the same callout, stats and stamp cities as the native
 * version. The data layer is identical; only the map canvas is another one.
 */
import React, { useMemo, useState } from 'react';
import { View, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import type { PassportPostcard } from '../types/models.ts';
import type { PostcardsWallNotice } from '../services/profile.ts';
import { brand } from '../theme/brand.ts';
import { DrawnMap } from './passport/DrawnMap.tsx';
import { MapPrivacyLabel, MapSentinelView, PinMark, TravelMapNotice, TravelMapWords, useTravelMap } from './passport/TravelMapParts.tsx';

interface CountryPinBadgeProps {
  country: string; count: number;
  selected: boolean;
  onPress: () => void;
}

function CountryPinBadge({ country, count, selected, onPress }: CountryPinBadgeProps) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${country}, ${count} ${count === 1 ? 'stamp' : 'stamps'}`} aria-pressed={selected} onPress={onPress} hitSlop={12}>
      <PinMark count={count} selected={selected} />
    </Pressable>
  );
}

interface MapTabProps {
  postcards: PassportPostcard[];
  /** Sentinel returned by the postcards endpoint — renders a graceful state instead of the map. */
  sentinel?: PostcardsWallNotice; /** Reads it again; offered only when it did not load. */ onRetry?: () => void;
}

export function MapTab({ sentinel, onRetry }: MapTabProps) {
  const { mapPayload, mapLoading, mapFailed, countryPins, reload } = useTravelMap();
  const [selectedCountry, setSelectedCountry] = useState<string | null>(null);
  const placed = useMemo(() => countryPins.map((p) => ({ key: p.country, lat: p.lat, lng: p.lng })), [countryPins]);

  const selectedPin = countryPins.find((p) => p.country === selectedCountry) ?? null;
  const hasMarkers = countryPins.length > 0;

  // Sentinel takes precedence — show a graceful state instead of the map.
  if (sentinel) return <MapSentinelView kind={sentinel} onRetry={onRetry} />;

  return (
    <View style={mp.wrap}>
      <DrawnMap
        pins={placed}
        renderPin={(country) => {
          const p = countryPins.find((one) => one.country === country)!;
          return (
            <CountryPinBadge country={p.country}
              count={p.stampCount}
              selected={selectedCountry === p.country}
              onPress={() =>
                setSelectedCountry((prev) => (prev === p.country ? null : p.country))
              }
            />
          );
        }}
      >
        {mapLoading ? <View style={mp.mapLoader}><ActivityIndicator size="small" color={brand.paper} /></View> : null}
        {!mapLoading && !hasMarkers ? <TravelMapNotice failed={mapFailed} onRetry={reload} /> : <MapPrivacyLabel />}
      </DrawnMap>

      <TravelMapWords mapPayload={mapPayload} mapLoading={mapLoading} selectedPin={selectedPin} onClose={() => setSelectedCountry(null)} closeLabel="Close" />
    </View>
  );
}

const mp = StyleSheet.create({
  wrap: { paddingHorizontal: 16, paddingBottom: 32 },
  mapLoader: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', zIndex: 10 },
});
