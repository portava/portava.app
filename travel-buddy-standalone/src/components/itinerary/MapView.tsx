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
import { MapPin, Navigation } from 'lucide-react-native';
import type { TripPlanItem, TripPlanCategory } from '../../types/models.ts';
import { filterByDay } from '../../utils/planUtils.ts';
import { color, radius, type as t, avatar } from '../../theme/tokens.ts'; import { router } from 'expo-router'; import { LayoverPill } from '../../features/trips/map/LayoverOnMap.tsx'; import { belowItsPlace, layoverRoute } from '../../features/trips/map/tripLayoverPoints.ts'; import { useOncePerVisit } from '../../hooks/useOncePerVisit.ts'; import { usePlanMapLayovers } from '../../features/trips/map/usePlanMapLayovers.ts'; import { PlanMapLayoverLines } from './PlanMapLayoverLines.tsx'; import { CAT_STYLE } from './TimelineView.tsx'; import { spokenValue } from '../../lib/spokenValue.ts'; import { SpokenMarker } from '../map/SpokenMarker.tsx';

// ── Map tile style ─────────────────────────────────────────────────────────────

import { MAP_STYLE_URL as MAP_STYLE, FALLBACK_MAP_STYLE_URL } from '../../constants/mapStyle.ts';

// ── Category pin colours ──────────────────────────────────────────────────────

const CAT_PIN: Record<TripPlanCategory, string> = {
  accommodation: '#3A7CA5',
  activity:      '#2A9D5C',
  dining:        '#E76F51',
  transport:     '#7A4DBF',
  free_time:     '#8B6914',
  meeting_point: '#E9C46A', layover: '#1565C0',
  other:         '#888',
};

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
  const pinColor = CAT_PIN[item.category] ?? '#888';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={item.title} accessibilityValue={spokenValue([CAT_STYLE[item.category]?.label, item.locationName].filter(Boolean).join(', '))} style={pl.card} onPress={onPress}>
      <View style={[pl.pinDot, { backgroundColor: pinColor }]}>
        <MapPin size={10} color="#fff" />
      </View>
      <View style={pl.text}>
        <Text style={pl.title} numberOfLines={1}>{item.title}</Text>
        {item.locationName && (
          <Text style={pl.loc} numberOfLines={1}>{item.locationName}</Text>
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
        <ActivityIndicator color={color.signal} />
      </View>
    );
  }

  if (filtered.length === 0 && !own.any) {
    return (
      <View style={mv.empty}>
        <View style={mv.emptyIcon}><Navigation size={28} color={color.faint} /></View>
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
          <Text style={mv.sectionLabel}>On the map</Text>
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
                const name = item.title?.trim() || 'Open itinerary item', kind = CAT_STYLE[item.category]?.label;
                return (
                  <SpokenMarker key={item.id} name={name} value={kind} lngLat={[item.lng!, item.lat!]}>
                    <Pressable accessibilityRole="button" accessibilityLabel={name} accessibilityValue={spokenValue(kind)} onPress={() => onItemPress(item)}>
                      <View style={[mv.pin, { backgroundColor: CAT_PIN[item.category] ?? '#888' }]}>
                        <MapPin size={10} color="#fff" />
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
          <Navigation size={16} color={color.mute} />
          <Text style={mv.noMapText}>Add places with public locations to see them on the map.</Text>
        </View>
      )}

      <PlanMapLayoverLines own={own} open={openLayover} />{noCoordItems.length > 0 && (
        <View style={mv.listSection}>
          <Text style={mv.sectionLabel}>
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
  wrap:        { gap: 16, paddingBottom: 24 },
  empty:       { alignItems: 'center', paddingVertical: 48, gap: 8 },
  emptyIcon:   { width: avatar.s56, height: avatar.s56, borderRadius: avatar.s56 / 2, backgroundColor: color.haze, alignItems: 'center', justifyContent: 'center' },
  emptyTitle:  { ...t.title, fontSize: 16, color: color.mute },
  emptyBody:   { ...t.body, color: color.faint, textAlign: 'center', maxWidth: 260 },
  mapSection:  { gap: 8 },
  mapSurface:  { height: 300, borderRadius: radius.lg, overflow: 'hidden' },
  pin:         { width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2, alignItems: 'center', justifyContent: 'center' },
  listSection: { gap: 8 },
  sectionLabel:{ ...t.small, color: color.mute, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5 },
  noMapBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: color.haze, borderRadius: radius.md, padding: 12 },
  noMapText:   { ...t.small, color: color.mute, flex: 1 },
});

const pl = StyleSheet.create({
  card:    { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#fff', borderRadius: radius.md, padding: 10, borderWidth: 1, borderColor: color.haze },
  pinDot:  { width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2, alignItems: 'center', justifyContent: 'center' },
  text:    { flex: 1, gap: 2 },
  title:   { ...t.body, color: color.ink, fontWeight: '600' },
  loc:     { ...t.small, color: color.mute },
});

function openLayover(sessionId: string) {
  router.push(layoverRoute(sessionId) as never);
}
