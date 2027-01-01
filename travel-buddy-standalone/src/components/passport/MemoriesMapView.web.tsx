/**
 * Web fallback for MemoriesMapView.
 *
 * Metro selects this file on web builds, where the MapLibre native GL module is
 * unavailable. It draws the same city pins that `buildMemoryMap` computes on a
 * map of its own (DrawnMap), so the Map view still carries its information on
 * web, and states the unplotted count for the same reason the native view
 * does: the surface must account for every memory it was given.
 */
import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { brand } from '../../theme/brand.ts';
import { buildMemoryMap } from './memoryViews.ts';
import type { MemoriesMapViewProps } from './MemoriesMapView';
import { DrawnMap } from './DrawnMap.tsx';
import { MemoryMapWords, memoryPinName, NoMemoryMap } from './memoryMapParts.tsx';
import { PinMark } from './TravelMapParts.tsx';

export function MemoriesMapView({ memories, trips = [] }: MemoriesMapViewProps) {
  const { pins, unplotted } = useMemo(() => buildMemoryMap(memories, trips), [memories, trips]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  if (pins.length === 0) return <NoMemoryMap unplotted={unplotted.length} />;

  return (
    <View style={s.root} testID="memories-map-view">
      <DrawnMap
        pins={pins}
        renderPin={(key) => {
          const pin = pins.find((p) => p.key === key)!;
          const isSelected = key === selectedKey;
          return (
            <Pressable accessibilityRole="button" accessibilityLabel={memoryPinName(pin)} aria-pressed={isSelected} testID={`memories-map-pin-${key}`}
              onPress={() => setSelectedKey(isSelected ? null : key)}>
              <PinMark count={pin.memories.length} selected={isSelected} />
            </Pressable>
          );
        }}
      />
      <Text style={s.note}>The interactive map is available on iOS and Android.</Text>
      <MemoryMapWords pins={pins} unplotted={unplotted.length} selectedKey={selectedKey} onSelect={setSelectedKey} />
    </View>
  );
}

const s = StyleSheet.create({
  root: { gap: 14 },
  note: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary, marginLeft: 4 },
});
