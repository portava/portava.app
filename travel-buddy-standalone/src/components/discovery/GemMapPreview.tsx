/**
 * GemMapPreview — safe map preview card for a Hidden Gem detail page.
 *
 * Coordinate privacy rules are enforced server-side; this component simply
 * renders what the server sends via `coordsPrecision` and `lat`/`lng`:
 *
 *   coordsPrecision = 'exact'       → MapLibre map, single pin, Open in Maps (exact coords)
 *   coordsPrecision = 'approximate' → MapLibre map, pin at approx area,
 *                                     Open in Maps (approx coords), "Approximate area" label
 *   coordsPrecision = 'hidden'      → privacy placeholder, no map, no pin, no coords
 *   lat/lng both null               → "Map unavailable" placeholder
 *
 * Metro automatically selects GemMapPreview.web.tsx on web — this file is
 * native-only (iOS / Android). Do NOT import MapLibre in the web file.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map, Camera } = _ml as typeof import('@maplibre/maplibre-react-native');
import { MapPin, Lock, Map as MapIcon } from 'lucide-react-native'; import { SpotNote } from '../gems/SpotNote.tsx'; import { brand, corner, voice } from '../../theme/brand.ts';

export interface GemMapPreviewProps {
  lat: number | null;
  lng: number | null;
  coordsPrecision: 'exact' | 'approximate' | 'hidden';
  locationLabel?: string | null;
}

import { MAP_STYLE_URL, MAP_CREDIT } from '../../constants/mapStyle.ts';
import { openInMaps } from '../../lib/openInMaps.ts';
import { avatar } from '../../theme/tokens.ts';
import { SpokenMarker } from '../map/SpokenMarker.tsx';
const MAP_STYLE = MAP_STYLE_URL;

export function GemMapPreview({ lat, lng, coordsPrecision, locationLabel }: GemMapPreviewProps) {
  if (coordsPrecision === 'hidden') {
    return <SpotNote icon={Lock} title="Location protected" body="This hidden gem's exact location is hidden until it is approved or shared by the host." />;
  }

  if (lat == null || lng == null) {
    return <SpotNote icon={MapIcon} title="Map unavailable" body="We don't have enough location data for this gem yet." />;
  }

  const isApprox = coordsPrecision === 'approximate';
  const zoom = isApprox ? 12 : 14;
  const pinName = isApprox ? 'Hidden gem, approximate location' : 'Hidden gem'; // the words of a gem's pin on the big map

  return (
    <View>
      <View style={s.mapContainer}>
        {/*
         * pointerEvents="none" prevents MapLibre's native gesture recognisers
         * from intercepting touches inside the parent ScrollView on Android/iOS.
         * dragPan disabled at the MapLibre level still lets the native view
         * swallow the initial gesture; removing the subtree from the hit-test
         * tree entirely ensures all swipes fall through to the ScrollView.
         * The "Open in Maps" Pressable lives outside this wrapper so it works.
         */}
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <Map
            style={StyleSheet.absoluteFill}
            mapStyle={MAP_STYLE}
            logo={false}
            attribution={false}
          >
            <Camera
              initialViewState={{ center: [lng, lat], zoom }}
            />
            <SpokenMarker name={pinName} lngLat={[lng, lat]}>
              <View accessible accessibilityLabel={pinName} style={[s.pin, isApprox && s.pinNear]}>
                <MapPin size={20} strokeWidth={2.4} color={brand.ink} />
              </View>
            </SpokenMarker>
          </Map>
        </View>
      </View>

      <View style={s.footer}>
        <View style={s.footerLeft}>
          {locationLabel ? (
            <Text style={s.locationLabel} numberOfLines={1}>{locationLabel}</Text>
          ) : null}
          {isApprox ? (
            <Text style={s.approxNotice}>Approximate area, exact location protected</Text>
          ) : null}
          <Text style={s.attribution}>{MAP_CREDIT}</Text>
        </View>
        <Pressable accessibilityRole="link"
          style={({ pressed }) => [s.openMapsBtn, pressed && { opacity: 0.85 }]}
          onPress={() => openInMaps(lat, lng)}
        >
          <Text style={s.openMapsText}>Open in Maps</Text>
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  mapContainer: { height: 260, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.soft },
  pin: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange, borderWidth: 3, borderColor: brand.paper },
  // Somewhere around here: a wide soft ring in place of the sharp edge.
  pinNear: { borderWidth: 0, boxShadow: '0 0 0 26px rgba(255,77,46,0.22)' },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 14 },
  footerLeft: { flex: 1, gap: 2 },
  locationLabel: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  approxNotice: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.ink },
  openMapsBtn: { minHeight: 48, justifyContent: 'center', borderRadius: 24, paddingHorizontal: 20, backgroundColor: brand.soft },
  openMapsText: { ...voice.button, color: brand.ink },
  attribution: { fontSize: 12, lineHeight: 16, color: brand.secondary },
});
