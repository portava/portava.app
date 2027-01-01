/**
 * LocationCheckMapPicker — MapLibre map with pins for geo-tagged saved places.
 * Tapping a pin shows a callout; "Use this location" calls onSelect with the
 * chosen place so the parent LocationCheckSheet can pre-fill lat/lng.
 *
 * Metro selects LocationCheckMapPicker.web.tsx on web builds (returns null),
 * so this file is native-only.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map, Camera } = _ml as typeof import('@maplibre/maplibre-react-native');
import type { CameraRef } from '@maplibre/maplibre-react-native';
import { MapPin, Check, X } from 'lucide-react-native';
import type { BookmarkedPlace } from '../../services/discoveryBookmarks.ts';
import { avatar } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { SheetButton, SheetMessage, SheetRoundButton } from '../ui/SheetParts.tsx';
import { MAP_STYLE_URL as MAP_STYLE } from '../../constants/mapStyle.ts';
import { filterMappable, computeBounds } from '../savedPlacesMapHelpers.ts';
import { SpokenMarker } from '../map/SpokenMarker.tsx';

// ── Props ─────────────────────────────────────────────────────────────────────

export interface LocationCheckMapPickerProps {
  places: BookmarkedPlace[];
  /** ID of the currently-selected place (highlights the pin). */
  selectedId: string | null;
  /** Called when the user confirms a place via the callout card. */
  onSelect: (place: BookmarkedPlace) => void;
}

// ── Pin ───────────────────────────────────────────────────────────────────────

function Pin({ name, selected, onPress }: { name: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={name} accessibilityState={{ selected }} aria-pressed={selected} onPress={onPress} hitSlop={8}>
      <View style={[pin.wrap, selected && pin.wrapSelected]}>
        <MapPin size={selected ? 20 : 17} strokeWidth={2.4} color={selected ? brand.accent : brand.ink} />
      </View>
    </Pressable>
  );
}

const pin = StyleSheet.create({
  wrap: {
    width: avatar.s34, height: avatar.s34,
    borderRadius: avatar.s34 / 2,
    borderWidth: 2, borderColor: brand.paper,
    backgroundColor: brand.orange,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 4,
    elevation: 4,
  },
  wrapSelected: {
    backgroundColor: brand.ink,
    width: avatar.s44, height: avatar.s44,
    borderRadius: avatar.s44 / 2,
  },
});

// ── Main ──────────────────────────────────────────────────────────────────────

export function LocationCheckMapPicker({
  places,
  selectedId,
  onSelect,
}: LocationCheckMapPickerProps) {
  const cameraRef = useRef<CameraRef>(null);
  // Internal active pin; kept in sync with external selectedId on mount.
  const [activeId, setActiveId] = useState<string | null>(selectedId);

  const mappable = useMemo(() => filterMappable(places), [places]);
  const active = useMemo(
    () => mappable.find((p) => p.id === activeId) ?? null,
    [mappable, activeId],
  );

  // Fit camera to all visible pins on first render.
  useEffect(() => {
    const bounds = computeBounds(mappable);
    if (!bounds || !cameraRef.current) return;
    cameraRef.current.fitBounds(bounds, {
      padding: { top: 48, right: 24, bottom: 96, left: 24 },
      duration: 400,
    });
  // Run once on mount (mappable reference stabilises after initial load).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (mappable.length === 0) {
    return (
      <View style={s.empty}>
        <SheetMessage icon={MapPin} title="No geo-tagged places to show." />
      </View>
    );
  }

  return (
    <View style={s.root}>
      <Map mapStyle={MAP_STYLE} style={StyleSheet.absoluteFill}>
        <Camera ref={cameraRef} />
        {mappable.map((place) => {
          const name = place.name.trim() || 'Bookmarked place', selected = place.id === activeId;
          return (
            <SpokenMarker key={place.id} name={name} selected={selected} lngLat={[place.lng!, place.lat!]}>
              <Pin
                name={name} selected={selected}
                onPress={() => setActiveId(selected ? null : place.id)}
              />
            </SpokenMarker>
          );
        })}
      </Map>

      {/* Callout card overlaid at the bottom of the map */}
      {active != null && (
        <View style={s.callout} testID="map-picker-callout">
          <View style={s.calloutRow}>
            <View style={{ flex: 1 }}>
              <Text style={s.calloutName} numberOfLines={1}>
                {active.name}
              </Text>
              {active.category ? (
                <Text style={s.calloutMeta} numberOfLines={1}>
                  {active.category}
                </Text>
              ) : null}
            </View>
            <SheetRoundButton icon={X} label="Dismiss" onPress={() => setActiveId(null)} />
          </View>

          <SheetButton
            icon={Check} label="Use this location" accessibilityLabel={`Use ${active.name}`}
            onPress={() => {
              onSelect(active);
              setActiveId(null);
            }}
          />
        </View>
      )}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: { flex: 1 },
  empty: { flex: 1, justifyContent: 'center' },
  callout: {
    position: 'absolute', bottom: 12, left: 12, right: 12, gap: 14, padding: 18,
    borderRadius: corner.card, backgroundColor: brand.paper,
    shadowColor: '#000', shadowOpacity: 0.16, shadowOffset: { width: 0, height: 6 }, shadowRadius: 18, elevation: 6,
  },
  calloutRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  calloutName: { ...voice.card, color: brand.ink },
  calloutMeta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary, textTransform: 'capitalize', marginTop: 1 },
});
