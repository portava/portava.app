/**
 * MemoriesMapView — the §15 Memories "Map" view (native iOS/Android only).
 *
 * Metro automatically selects MemoriesMapView.web.tsx on web builds, so this
 * file is compiled only for native. The MapLibre module is required lazily and
 * defensively, matching `src/components/SavedPlacesMapView.tsx`, so that a
 * build without the native GL module renders the empty state instead of
 * crashing the Passport.
 *
 * COARSE BY DESIGN. Memories carry no precise coordinates. Pins are city-level,
 * sourced by `buildMemoryMap` from the trip destination when one is known and
 * the shared city centroid table otherwise. Memories that cannot be placed are
 * COUNTED ON SCREEN rather than dropped — a map that quietly shows fewer
 * memories than the collection holds misreports the collection.
 */
import React, { useMemo, useState } from 'react';
import { View, Pressable, StyleSheet } from 'react-native';
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map, Camera } = _ml as typeof import('@maplibre/maplibre-react-native');
import { brand, corner } from '../../theme/brand.ts';
import { MAP_STYLE_URL, FALLBACK_MAP_STYLE_URL } from '../../constants/mapStyle.ts';
import type { PassportMemory } from '../../services/passportStamps.ts';
import type { TripRow } from '../../services/trips.ts';
import { buildMemoryMap } from './memoryViews.ts';
import { SpokenMarker } from '../map/SpokenMarker.tsx';
import { MemoryMapWords, memoryPinName, NoMemoryMap } from './memoryMapParts.tsx';
import { PinMark } from './TravelMapParts.tsx';

export interface MemoriesMapViewProps {
  memories: PassportMemory[];
  trips?: TripRow[];
}

export function MemoriesMapView({ memories, trips = [] }: MemoriesMapViewProps) {
  const { pins, unplotted } = useMemo(() => buildMemoryMap(memories, trips), [memories, trips]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // Style is STATE, not a constant, so onDidFailLoadingMap can swap to the
  // fallback provider — the safety net src/constants/mapStyle.ts documents and
  // src/constants/mapStyleUsage.test.ts requires of every map surface.
  const [mapStyle, setMapStyle] = useState<string>(MAP_STYLE_URL);

  if (pins.length === 0) return <NoMemoryMap unplotted={unplotted.length} />;

  return (
    <View style={s.root} testID="memories-map-view">
      <View style={s.mapWrap}>
        <Map
          mapStyle={mapStyle}
          style={{ flex: 1 }}
          onDidFailLoadingMap={() => { if (mapStyle !== FALLBACK_MAP_STYLE_URL) setMapStyle(FALLBACK_MAP_STYLE_URL); }}
        >
          <Camera />
          {pins.map((pin) => {
            const isSelected = pin.key === selectedKey;
            const name = memoryPinName(pin);
            return (
              <SpokenMarker key={pin.key} name={name} selected={isSelected} lngLat={[pin.lng, pin.lat]}>
                <Pressable
                  accessibilityState={{ selected: isSelected }} aria-pressed={isSelected}
                  onPress={() => setSelectedKey(isSelected ? null : pin.key)}
                  hitSlop={8}
                  testID={`memories-map-pin-${pin.key}`}
                  accessibilityRole="button"
                  accessibilityLabel={name}
                >
                  <PinMark count={pin.memories.length} selected={isSelected} />
                </Pressable>
              </SpokenMarker>
            );
          })}
        </Map>
      </View>

      <MemoryMapWords pins={pins} unplotted={unplotted.length} selectedKey={selectedKey} onSelect={setSelectedKey} />
    </View>
  );
}

const s = StyleSheet.create({
  root: { gap: 14 },
  // A fixed height: the Map sits inside the Passport's scrolling tab, where a
  // flex:1 map would collapse to zero.
  mapWrap: { height: 360, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
});
