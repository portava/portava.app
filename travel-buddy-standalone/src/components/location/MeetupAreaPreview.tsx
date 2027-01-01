/**
 * MeetupAreaPreview — read-only map card showing a buddy's approximate
 * meetup area on their public profile.
 *
 * Privacy: the stored pin is already rounded server-side to ~100 m, and this
 * component NEVER renders an exact point — only a translucent ~500 m circle
 * centred on the (approximate) pin, framed as "approximate area".
 *
 * Metro automatically selects MeetupAreaPreview.web.tsx on web — this file is
 * native-only (iOS / Android). Do NOT import MapLibre in the web file.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map, Camera } = _ml as typeof import('@maplibre/maplibre-react-native');
import { space } from '../../theme/tokens.ts';
import { brand, corner } from '../../theme/brand.ts';
import { field } from '../ui/formKit.tsx';

export interface MeetupAreaPreviewProps {
  lat: number;
  lng: number;
}

import { MAP_STYLE_URL as MAP_STYLE, MAP_CREDIT } from '../../constants/mapStyle.ts';

const MAP_HEIGHT = 240;
const ZOOM = 13;
/** Radius of the rendered fuzzy area, in metres. */
const AREA_RADIUS_M = 500;

/**
 * Pixel radius of AREA_RADIUS_M at the given latitude and ZOOM, using the
 * Web Mercator ground resolution (metres per pixel at zoom z):
 *   156543.03392 * cos(lat) / 2^z
 */
function circleRadiusPx(lat: number): number {
  const metersPerPixel = (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, ZOOM);
  return AREA_RADIUS_M / metersPerPixel;
}

export function MeetupAreaPreview({ lat, lng }: MeetupAreaPreviewProps) {
  const r = circleRadiusPx(lat);

  return (
    <View>
      <View style={s.mapContainer}>
        {/*
         * pointerEvents="none" keeps MapLibre's native gesture recognisers
         * from swallowing scroll gestures inside the parent ScrollView
         * (same pattern as GemMapPreview).
         */}
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <Map
            style={StyleSheet.absoluteFill}
            mapStyle={MAP_STYLE}
            logo={false}
            attribution={false}
          >
            <Camera initialViewState={{ center: [lng, lat], zoom: ZOOM }} />
          </Map>
          {/* Fuzzy area overlay — the camera is centred on the pin, so a
              screen-centred circle marks the approximate area without ever
              drawing an exact point. */}
          <View style={s.circleWrap} pointerEvents="none">
            <View
              style={[
                s.areaCircle,
                { width: r * 2, height: r * 2, borderRadius: r },
              ]}
            />
          </View>
        </View>
      </View>
      <Text style={s.approxNote}>
        Approximate area only. The exact meetup point is agreed after booking.
      </Text>
      <Text style={s.attribution}>{MAP_CREDIT}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  mapContainer: { height: MAP_HEIGHT, borderRadius: corner.tile, overflow: 'hidden', backgroundColor: brand.soft },
  circleWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  areaCircle: {
    backgroundColor: 'rgba(255, 77, 46, 0.18)', // brand.orange at low alpha
    borderWidth: 3,
    borderColor: brand.orange,
  },
  approxNote: { ...field.hint, fontSize: 15, lineHeight: 21, color: brand.ink, marginTop: space.md },
  attribution: { ...field.hint, fontSize: 12, lineHeight: 16, marginTop: space.xs },
});
