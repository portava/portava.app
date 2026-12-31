/**
 * CircleMapSection — native map for Find Your Circle (MapLibre v11).
 *
 * Renders member presence pins and a highlighted meeting point marker.
 * Only shows the map when at least one coordinate is available; otherwise
 * renders a text banner so list layout is unaffected.
 *
 * V1: API returns null publicLat/publicLng for all presences and meeting points,
 * so the banner renders by default. V2 will populate coordinates and the map
 * activates automatically.
 *
 * Stale presence markers are greyed out and intentionally non-routable.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map, Camera, GeoJSONSource, Layer } = _ml as typeof import('@maplibre/maplibre-react-native');
import { MapPin, Maximize2 } from 'lucide-react-native';
import { avatar, color } from '../../theme/tokens.ts'; import { brand, corner } from '../../theme/brand.ts'; import { circle, EDGE } from './circleLook.ts';

import { MAP_STYLE_URL } from '../../constants/mapStyle.ts';
import { SpokenMarker } from '../map/SpokenMarker.tsx';
const MAP_STYLE = MAP_STYLE_URL;

export interface MapMember {
  userId: string;
  lat: number;
  lng: number;
  isStale: boolean;
}

export interface MapMeetingPoint {
  lat: number;
  lng: number;
  label: string;
}

interface Props {
  members: MapMember[];
  meetingPoint: MapMeetingPoint | null;
  meetingPointLabel?: string | null;
}

export function CircleMapSection({ members, meetingPoint, meetingPointLabel }: Props) {
  const hasData = members.length > 0 || meetingPoint !== null;

  if (!hasData) {
    return (
      <View style={[circle.strip, s.banner]}>
        <MapPin size={20} strokeWidth={2.2} color={brand.ink} />
        <Text style={s.bannerText}>
          {meetingPointLabel
            ? `Meeting point: ${meetingPointLabel}`
            : 'Location pins appear when members check in at a venue.'}
        </Text>
      </View>
    );
  }

  const centerPoint: [number, number] = meetingPoint
    ? [meetingPoint.lng, meetingPoint.lat]
    : [members[0].lng, members[0].lat];
  const pointLabel = meetingPoint?.label.trim();
  const pointName = pointLabel && pointLabel !== 'Meeting point' ? `Meeting point: ${pointLabel}` : 'Meeting point';

  const activeMembers = members.filter((m) => !m.isStale);
  const staleMembers = members.filter((m) => m.isStale);

  const activeMembersGeoJSON = {
    type: 'FeatureCollection' as const,
    features: activeMembers.map((m) => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [m.lng, m.lat] },
      properties: { userId: m.userId },
    })),
  };

  const staleMembersGeoJSON = {
    type: 'FeatureCollection' as const,
    features: staleMembers.map((m) => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [m.lng, m.lat] },
      properties: { userId: m.userId },
    })),
  };

  return (
    <View style={s.mapSurface}>
      {/* Full-screen map button */}
      <Pressable accessibilityRole="button"
        style={({ pressed }) => [s.fullMapBtn, pressed && circle.pressed]}
        onPress={() => router.push('/map?entityTypes=friends&mode=circle&entry=circle' as any)}
      >
        <Maximize2 size={17} strokeWidth={2.4} color={brand.ink} />
        <Text style={s.fullMapBtnText}>Full map</Text>
      </Pressable>
      <Map style={{ flex: 1 }} mapStyle={MAP_STYLE} logo={false} attributionPosition={{ bottom: 4, right: 4 }}>
        <Camera initialViewState={{ center: centerPoint, zoom: 13 }} />

        {activeMembers.length > 0 && (
          <GeoJSONSource id="circle-active-members" data={activeMembersGeoJSON}>
            <Layer
              id="circle-active-circles"
              type="circle"
              paint={{
                'circle-radius': 10,
                'circle-color': color.deep, // the teal of who is there now, as in the list
                'circle-stroke-width': 3,
                'circle-stroke-color': '#fff',
              }}
            />
          </GeoJSONSource>
        )}

        {staleMembers.length > 0 && (
          <GeoJSONSource id="circle-stale-members" data={staleMembersGeoJSON}>
            <Layer
              id="circle-stale-circles"
              type="circle"
              paint={{
                'circle-radius': 10,
                'circle-color': '#9A9BA3',
                'circle-stroke-width': 3,
                'circle-stroke-color': '#fff',
                'circle-opacity': 0.6,
              }}
            />
          </GeoJSONSource>
        )}

        {meetingPoint && (
          <SpokenMarker name={pointName} lngLat={[meetingPoint.lng, meetingPoint.lat]}>
            <View accessible accessibilityLabel={pointName} style={s.mpMarker}>
              <MapPin size={20} strokeWidth={2.4} color={brand.paper} />
            </View>
          </SpokenMarker>
        )}
      </Map>
    </View>
  );
}

const s = StyleSheet.create({
  mapSurface: { height: 240, borderRadius: corner.card, overflow: 'hidden', marginHorizontal: EDGE, backgroundColor: brand.soft },
  fullMapBtn: {
    position: 'absolute', top: 12, right: 12, zIndex: 20, minHeight: 44, borderRadius: 22,
    flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 16, backgroundColor: brand.paper,
    shadowColor: '#141416', shadowOpacity: 0.14, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 3,
  },
  fullMapBtnText: circle.quietActText,
  banner: { paddingRight: 16 },
  bannerText: { ...circle.small, color: brand.ink, flex: 1 },
  mpMarker: {
    width: avatar.s40, height: avatar.s40,
    borderRadius: avatar.s40 / 2,
    backgroundColor: brand.ink,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: brand.paper,
  },
});
