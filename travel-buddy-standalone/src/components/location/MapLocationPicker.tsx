/**
 * MapLocationPicker — full-screen map modal for picking a location.
 *
 * The user pans and zooms the map to place the fixed crosshair over their
 * desired location, then taps "Confirm". The current map-center coordinates
 * are reverse-geocoded and returned via `onConfirm` as a canonical Place.
 *
 * Metro automatically uses MapLocationPicker.web.tsx on web where MapLibre
 * native modules are unavailable.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeSyntheticEvent } from 'react-native';
import type { ViewStateChangeEvent } from '@maplibre/maplibre-react-native';
// Safe require — prevents propagating a native-module-missing crash to route
// registration when the dev build doesn't include MLRNCameraModule yet.
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map, Camera } = _ml as typeof import('@maplibre/maplibre-react-native');
import { X } from 'lucide-react-native';
import { avatar, radius, space } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { choice, field, sheet } from '../ui/formKit.tsx';
import { reverseGeocodeToPlace } from '../../services/location.ts';
import { confirmMapCenterAsPlace } from './MapLocationPicker.machine';
import type { Place } from '../../lib/location/placeTypes.ts';

// ── Map tile style ─────────────────────────────────────────────────────────────

import { MAP_STYLE_URL as MAP_STYLE } from '../../constants/mapStyle.ts';

// ── Default viewport: world overview ──────────────────────────────────────────

const DEFAULT_CENTER: [number, number] = [0, 20];
const DEFAULT_ZOOM = 1.5;

// ── Types ─────────────────────────────────────────────────────────────────────

export interface MapLocationPickerProps {
  visible: boolean;
  /** Pre-center the map on an already-captured location, if any. */
  initialLat?: number;
  initialLng?: number;
  onConfirm: (place: Place) => void;
  onCancel: () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function MapLocationPicker({
  visible,
  initialLat,
  initialLng,
  onConfirm,
  onCancel,
}: MapLocationPickerProps) {
  const hasInitial = initialLat != null && initialLng != null;

  // [lng, lat] — LngLat order for MapLibre.
  const centerRef = useRef<[number, number]>(
    hasInitial
      ? [initialLng as number, initialLat as number]
      : DEFAULT_CENTER,
  );

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [confirming, setConfirming] = useState(false);
  const [geocodeError, setGeocodeError] = useState(false);

  const handleRegionDidChange = useCallback(
    (event: NativeSyntheticEvent<ViewStateChangeEvent>) => {
      const c = event.nativeEvent.center;
      if (c) {
        centerRef.current = c;
      }
    },
    [],
  );

  const handleConfirm = useCallback(async () => {
    setGeocodeError(false);
    setConfirming(true);
    try {
      await confirmMapCenterAsPlace({
        center: centerRef.current,
        reverseGeocodeToPlace,
        onConfirm: (place) => {
          if (mountedRef.current) onConfirm(place);
        },
      });
    } catch {
      if (mountedRef.current) setGeocodeError(true);
    } finally {
      if (mountedRef.current) setConfirming(false);
    }
  }, [onConfirm]);

  const initialCenter: [number, number] = hasInitial
    ? [initialLng as number, initialLat as number]
    : DEFAULT_CENTER;
  const initialZoom = hasInitial ? 13 : DEFAULT_ZOOM;

  return (
    <Modal visible={visible} animationType="slide" statusBarTranslucent onRequestClose={onCancel}>
      <SafeAreaView style={s.root} edges={['top', 'bottom']}>
        {/* ── Header ─────────────────────────────────────────────────────── */}
        <View style={s.header}>
          <Text accessibilityRole="header" style={sheet.title}>Pick a location</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Cancel location selection" onPress={onCancel} hitSlop={8} style={({ pressed }) => [sheet.close, pressed && choice.pressed]}>
            <X size={21} strokeWidth={2.3} color={brand.ink} />
          </Pressable>
        </View>

        {/* ── Map ────────────────────────────────────────────────────────── */}
        <View style={s.mapContainer}>
          <Map
            style={StyleSheet.absoluteFill}
            mapStyle={MAP_STYLE}
            logo={false}
            attributionPosition={{ bottom: 4, right: 4 }}
            onRegionDidChange={handleRegionDidChange}
          >
            <Camera
              initialViewState={{
                center: initialCenter,
                zoom: initialZoom,
              }}
            />
          </Map>

          {/* ── Fixed crosshair ──────────────────────────────────────────── */}
          <View style={s.crosshairWrap} pointerEvents="none">
            <View style={s.crosshairH} />
            <View style={s.crosshairV} />
            <View style={s.crosshairDot} />
          </View>

          {/* ── Instruction hint ─────────────────────────────────────────── */}
          <View style={s.hint} pointerEvents="none">
            <Text style={s.hintText}>Pan the map to position the crosshair</Text>
          </View>
        </View>

        {/* ── Footer ─────────────────────────────────────────────────────── */}
        <View style={s.footer}>
          {geocodeError && (
            <Text accessibilityRole="alert" style={field.error}>Couldn't resolve that location. Try again.</Text>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Confirm location"
            accessibilityState={{ busy: Boolean(confirming), disabled: Boolean(confirming) }}
            style={({ pressed }) => [sheet.main, pressed && choice.pressed]}
            onPress={handleConfirm}
            disabled={confirming}
          >
            {confirming ? <ActivityIndicator color={brand.ink} /> : <Text style={sheet.mainText}>Confirm location</Text>}
          </Pressable>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const CROSSHAIR_HALF = 28;
const DOT = 18;

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingHorizontal: 20, paddingTop: space.lg, paddingBottom: space.md },
  mapContainer: { flex: 1, position: 'relative', backgroundColor: brand.soft },
  crosshairWrap: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  crosshairH: { position: 'absolute', width: CROSSHAIR_HALF * 2, height: 3, borderRadius: 2, backgroundColor: brand.ink },
  crosshairV: { position: 'absolute', width: 3, height: CROSSHAIR_HALF * 2, borderRadius: 2, backgroundColor: brand.ink },
  crosshairDot: { position: 'absolute', width: DOT, height: DOT, borderRadius: DOT / 2, backgroundColor: brand.orange, borderWidth: 3, borderColor: brand.paper },
  hint: {
    position: 'absolute', bottom: 32, alignSelf: 'center', maxWidth: '86%', minHeight: avatar.s44, justifyContent: 'center',
    backgroundColor: brand.ink, borderRadius: radius.pill, paddingHorizontal: 18, paddingVertical: space.sm,
  },
  hintText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper, textAlign: 'center' },
  footer: { width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 20, paddingTop: space.lg, paddingBottom: space.lg, gap: space.md },
});
