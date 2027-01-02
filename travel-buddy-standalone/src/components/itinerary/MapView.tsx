/**
 * MapView — shows plan items with GPS coordinates on a native map via MapLibre.
 * Items without coordinates are shown in a fallback list below the map.
 * Metro automatically picks MapView.web.tsx on web (no MapLibre native modules there).
 */
import React, { useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, ActivityIndicator } from 'react-native';
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map, Camera } = _ml as typeof import('@maplibre/maplibre-react-native');
import { MapPin } from 'lucide-react-native';
import type { TripPlanItem } from '../../types/models.ts';
import { filterByDay } from '../../utils/planUtils.ts';
import { avatar } from '../../theme/tokens.ts'; import { brand, corner, voice } from '../../theme/brand.ts'; import { SIDE, tripCard } from '../../features/trips/shared/tripLook.tsx'; import { router } from 'expo-router'; import { LayoverPill } from '../../features/trips/map/LayoverOnMap.tsx'; import { belowItsPlace, layoverRoute } from '../../features/trips/map/tripLayoverPoints.ts'; import { useOncePerVisit } from '../../hooks/useOncePerVisit.ts'; import { usePlanMapLayovers } from '../../features/trips/map/usePlanMapLayovers.ts'; import { PlanMapLayoverLines } from './PlanMapLayoverLines.tsx'; import { CAT_STYLE } from './TimelineView.tsx'; import { spokenValue } from '../../lib/spokenValue.ts'; import { SpokenMarker } from '../map/SpokenMarker.tsx';

// ── Map tile style ─────────────────────────────────────────────────────────────

import { MAP_STYLE_URL as MAP_STYLE, FALLBACK_MAP_STYLE_URL } from '../../constants/mapStyle.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface MapViewProps {
  items: TripPlanItem[];
  onItemPress: (item: TripPlanItem) => void;
  selectedDay: string;
  loading?: boolean;
}

// ── Viewport helper → MapLibre center + zoom ──────────────────────────────────

function computeViewport(items: { lat: number | null; lng: number | null }[]) {
  if (items.length === 0) return null;
  const lats = items.map((i) => i.lat!);
  const lngs = items.map((i) => i.lng!);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const latDelta = Math.max((maxLat - minLat) * 1.5, 0.04);
  const lngDelta = Math.max((maxLng - minLng) * 1.5, 0.04);
  return {
    center: [(minLng + maxLng) / 2, (minLat + maxLat) / 2] as [number, number],
    zoom: Math.min(
      Math.log2(360 / lngDelta),
      Math.log2(180 / latDelta),
    ) - 0.5,
  };
}

// ── Pin list card (fallback for items without coordinates) ────────────────────

function PinListCard({ item, onPress }: { item: TripPlanItem; onPress: () => void }) {
  const Kind = CAT_STYLE[item.category]?.icon ?? MapPin;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={item.title} accessibilityValue={spokenValue([CAT_STYLE[item.category]?.label, item.locationName].filter(Boolean).join(', '))} style={({ pressed }) => [pl.card, pressed && pl.pressed]} onPress={onPress}>
      <Kind size={24} strokeWidth={2.1} color={brand.ink} />
      <View style={pl.text}>
        <Text style={pl.title} numberOfLines={2}>{item.title}</Text>
        {item.locationName && (
          <Text style={pl.loc} numberOfLines={2}>{item.locationName}</Text>
        )}
      </View>
    </Pressable>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function ItineraryMapView({ items, onItemPress, selectedDay, loading }: MapViewProps) {
  const [mapStyle, setMapStyle] = useState(MAP_STYLE); const once = useOncePerVisit();
  const { stops: filtered, ...own } = usePlanMapLayovers(filterByDay(items, selectedDay)); // TR425: the viewer's own layovers, beside the trip's stops
  const coordItems = filtered.filter((i) => i.lat != null && i.lng != null);
  const noCoordItems = filtered.filter((i) => i.lat == null || i.lng == null);

  if (loading) {
    return (
      <View style={mv.empty}>
        <ActivityIndicator color={brand.ink} />
      </View>
    );
  }

  if (filtered.length === 0 && !own.any) {
    return (
      <View style={mv.empty}>
        <Text style={mv.emptyTitle}>No items for this day</Text>
        <Text style={mv.emptyBody}>Add places or activities to see them here.</Text>
      </View>
    );
  }

  const viewport = computeViewport(coordItems.length > 0 ? coordItems : own.layovers); // the trip's own stops alone decide what is in view: with a stopover half a world away among them, they would all be one dot. The layover decides only where there is nothing else to show.

  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={mv.wrap} showsVerticalScrollIndicator={false}>
      {viewport ? (
        <View style={mv.mapSection}>
          <Text accessibilityRole="header" style={mv.sectionLabel}>On the map</Text>
          <View style={mv.mapSurface}>
            <Map key={coordItems.length > 0 ? 'stops' : own.layovers.map((l) => l.sessionId).join()} // the camera is placed once, when a map opens: one that opened at an airport must not stay there when the plan's filters bring the stops back, or a layover somewhere else
              style={StyleSheet.absoluteFill}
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
              {coordItems.map((item) => {
                const name = item.title?.trim() || 'Open itinerary item', kind = CAT_STYLE[item.category]?.label, Kind = CAT_STYLE[item.category]?.icon ?? MapPin;
                return (
                  <SpokenMarker key={item.id} name={name} value={kind} lngLat={[item.lng!, item.lat!]}>
                    <Pressable accessibilityRole="button" accessibilityLabel={name} accessibilityValue={spokenValue(kind)} onPress={() => onItemPress(item)}>
                      <View style={mv.pin}>
                        <Kind size={17} strokeWidth={2.4} color={brand.paper} />
                      </View>
                    </Pressable>
                  </SpokenMarker>
                );
              })}{own.layovers.map((l, i) => <SpokenMarker key={l.sessionId} name={l.title} lngLat={[l.lng, l.lat]} offset={belowItsPlace(own.layovers, i)}><Pressable accessibilityRole="button" accessibilityLabel={l.title} onPress={() => once(() => openLayover(l.sessionId))}><LayoverPill title={l.title} testID="plan-map-layover" /></Pressable></SpokenMarker>)}
            </Map>
          </View>
        </View>
      ) : (
        <View style={mv.noMapBanner}>
          <MapPin size={24} strokeWidth={2.1} color={brand.ink} />
          <Text style={mv.noMapText}>Add places with public locations to see them on the map.</Text>
        </View>
      )}

      <PlanMapLayoverLines own={own} open={openLayover} />{noCoordItems.length > 0 && (
        <View style={mv.listSection}>
          <Text accessibilityRole="header" style={mv.sectionLabel}>
            {coordItems.length > 0 ? 'Other items' : 'All items'}
          </Text>
          {noCoordItems.map((item) => (
            <PinListCard key={item.id} item={item} onPress={() => onItemPress(item)} />
          ))}
        </View>
      )}
    </ScrollView>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const mv = StyleSheet.create({
  wrap:        { gap: 24, paddingHorizontal: SIDE, paddingBottom: 24 },
  empty:       { paddingHorizontal: SIDE, paddingVertical: 36, gap: 4 },
  emptyTitle:  { ...voice.section, color: brand.ink },
  emptyBody:   { ...tripCard.body, color: brand.secondary },
  mapSection:  { gap: 12 },
  mapSurface:  { height: 380, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.soft },
  pin:         { width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, borderWidth: 2, borderColor: brand.paper, backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  listSection: { gap: 2 },
  sectionLabel:{ ...voice.card, color: brand.ink },
  noMapBanner: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: brand.soft, borderRadius: corner.tile, padding: 18 },
  noMapText:   { ...tripCard.body, flex: 1 },
});

const pl = StyleSheet.create({
  card:    { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 64, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: brand.line },
  pressed: { opacity: 0.7 },
  text:    { flex: 1 },
  title:   tripCard.title,
  loc:     tripCard.detail,
});

function openLayover(sessionId: string) {
  router.push(layoverRoute(sessionId) as never);
}
