/** What the map of the memories shows around the map itself, the same on the phone and on the web. */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { MapPin } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import type { buildMemoryMap } from './memoryViews.ts';
import { PassportEmpty } from './PassportEmpty.tsx';

type MemoryPin = ReturnType<typeof buildMemoryMap>['pins'][number];

export const memoryPinName = (pin: MemoryPin) => `${pin.city}, ${pin.memories.length} ${pin.memories.length === 1 ? 'memory' : 'memories'}`;

export function NoMemoryMap({ unplotted }: { unplotted: number }) {
  return (
    <View style={s.bleed}>
      <PassportEmpty testID="memories-map-empty" icon={MapPin} title="Nothing to map yet"
        body={unplotted > 0
          ? `${unplotted} ${unplotted === 1 ? 'memory has' : 'memories have'} no city to place on the map.`
          : 'Memories with a city will appear here as pins.'} />
    </View>
  );
}

/** Under the map: what is missing from it, every city as a button, and the memories of the chosen one. */
export function MemoryMapWords({ pins, unplotted, selectedKey, onSelect }: {
  pins: MemoryPin[]; unplotted: number; selectedKey: string | null; onSelect: (key: string | null) => void;
}) {
  const selected = pins.find((p) => p.key === selectedKey) ?? null;
  return (
    <>
      {/* The count the map is NOT showing, stated rather than hidden. */}
      {unplotted > 0 && (
        <Text style={s.unplotted} testID="memories-map-unplotted">
          {unplotted} {unplotted === 1 ? 'memory is not on the map. It has' : 'memories are not on the map. They have'} no known location.
        </Text>
      )}

      {/* City strip: every pin is reachable without hitting a marker. */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={s.stripScroll}
        contentContainerStyle={s.strip}
        testID="memories-map-strip"
      >
        {pins.map((pin) => {
          const active = pin.key === selectedKey;
          return (
            <Pressable
              key={pin.key}
              style={({ pressed }) => [s.chip, active && s.chipActive, pressed && s.pressed]}
              onPress={() => onSelect(active ? null : pin.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }} aria-pressed={active}
              testID={`memories-map-chip-${pin.key}`}
            >
              <Text style={[s.chipText, active && s.chipTextActive]} numberOfLines={1}>
                {pin.city} · {pin.memories.length}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {selected && (
        <View style={s.detail} testID="memories-map-detail">
          <Text style={s.detailTitle}>
            {selected.city}{selected.country ? `, ${selected.country}` : ''}
          </Text>
          {selected.memories.slice(0, 5).map((m) => (
            <Text key={m.id} style={s.detailRow} numberOfLines={2}>
              {m.title ?? 'Untitled memory'}
            </Text>
          ))}
          {selected.memories.length > 5 && (
            <Text style={s.detailRow}>+{selected.memories.length - 5} more</Text>
          )}
        </View>
      )}
    </>
  );
}

const s = StyleSheet.create({
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  bleed: { marginHorizontal: -16 },
  unplotted: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary, marginLeft: 4 },
  stripScroll: { flexGrow: 0, marginHorizontal: -16 },
  strip: { gap: 8, paddingHorizontal: 16 },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, borderRadius: 22, backgroundColor: brand.soft },
  chipActive: { backgroundColor: brand.ink },
  chipText: { ...voice.button, fontSize: 15, color: brand.ink },
  chipTextActive: { color: brand.paper },
  detail: { padding: 20, borderRadius: corner.tile, backgroundColor: brand.tint, gap: 4 },
  detailTitle: { ...voice.section, color: brand.ink, marginBottom: 4 },
  detailRow: { fontSize: 16, lineHeight: 22, fontWeight: '500', letterSpacing: -0.3, color: brand.ink },
});
