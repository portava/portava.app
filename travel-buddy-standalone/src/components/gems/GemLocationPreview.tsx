/**
 * GemLocationPreview — compact non-interactive map thumbnail for the gem review step.
 *
 * Native (iOS/Android) implementation: renders a MapLibre map locked to the
 * pinned coordinate with all gesture handlers disabled.
 *
 * Metro automatically selects GemLocationPreview.web.tsx on web where
 * MapLibre native modules are unavailable.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { MapPin } from 'lucide-react-native';
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map, Camera } = _ml as typeof import('@maplibre/maplibre-react-native');

import { brand, corner } from '../../theme/brand.ts'; import { avatar } from '../../theme/tokens.ts';
import { MAP_STYLE_URL as MAP_STYLE, MAP_CREDIT } from '../../constants/mapStyle.ts';

export interface GemLocationPreviewProps {
  lat: number;
  lng: number;
}

export function GemLocationPreview({ lat, lng }: GemLocationPreviewProps) {
  const center: [number, number] = [lng, lat];
  return (
    <View>
      <View style={styles.container}>
        {/*
         * pointerEvents="none" on this wrapper prevents MapLibre's native gesture
         * recognisers from intercepting touch events on Android/iOS.  Without it,
         * dragPan={false} disables MapLibre-level panning but the native view can
         * still swallow the initial touch, blocking the parent ScrollView.
         * Setting pointerEvents="none" removes the Map subtree from the hit-test
         * tree entirely so all gestures fall through to the ScrollView.
         */}
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <Map
            style={StyleSheet.absoluteFill}
            mapStyle={MAP_STYLE}
            logo={false}
            attribution={false}
            dragPan={false}
            doubleTapZoom={false}
            doubleTapHoldZoom={false}
            touchPitch={false}
          >
            <Camera initialViewState={{ center, zoom: 13 }} />
          </Map>
        </View>
        <View style={styles.pinWrap} pointerEvents="none">
          <View style={styles.pin}><MapPin size={20} strokeWidth={2.4} color={brand.ink} /></View>
        </View>
      </View>
      <Text style={styles.attribution}>{MAP_CREDIT}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { height: 200, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.soft },
  pinWrap: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  pin: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange, borderWidth: 3, borderColor: brand.paper },
  attribution: { fontSize: 12, lineHeight: 16, color: brand.secondary, marginTop: 6 },
});
