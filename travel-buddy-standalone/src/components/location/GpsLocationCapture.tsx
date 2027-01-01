/**
 * GpsLocationCapture — one-tap GPS capture for forms, with an alternate
 * "Pick on map" flow so users can pin any location (not just their current one).
 *
 * Props:
 *   onCapture  — called with a canonical Place on success, or null when the
 *                user explicitly clears a previously captured location.
 *   initialLabel — optional label to pre-populate (e.g. when editing a draft).
 *
 * States:
 *   idle    — "Use my current location" + "Pick on map" buttons
 *   loading — spinner while permission is requested and GPS fix is running
 *   success — confirmation label + "Change" button
 *   denied  — permission was refused; shows settings link copy, in a browser "Try again"
 *   error   — GPS timed out or failed; shows retry button
 */
import React, { useState, useCallback, useEffect } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet, Linking, Platform } from 'react-native';
import { LocateFixed, MapPin, MapPinOff, Map as MapIcon, TriangleAlert } from 'lucide-react-native';
import { getCurrentGps, reverseGeocodeToPlace } from '../../services/location.ts';
import { MapLocationPicker } from './MapLocationPicker';
import type { Place } from '../../lib/location/placeTypes.ts';
import { space } from '../../theme/tokens.ts';
import { brand, corner } from '../../theme/brand.ts';
import { choice, field, people, sheet } from '../ui/formKit.tsx';

// Keep GpsCaptureResult exported for backward compat with machines/tests.
export type { GpsCaptureResult } from './GpsLocationCapture.machine';
import { runPlaceCapture } from './GpsLocationCapture.machine';

interface Props {
  onCapture: (place: Place | null) => void;
  initialLabel?: string;
  initialLat?: number;
  initialLng?: number;
  /**
   * §14 census G90 — a caller's request to open the map picker (e.g. the Gem
   * location sheet's "Drop a pin on the map" row). Each NEW positive value opens
   * it once; 0/absent never does. The point is still the one the person places.
   */
  openMapRequest?: number;
  /** On a white page or sheet the boxes are soft grey; on any other ground they are white. */
  onLight?: boolean;
}

type CaptureState = 'idle' | 'loading' | 'success' | 'denied' | 'error';

export function GpsLocationCapture({ onCapture, initialLabel, initialLat, initialLng, openMapRequest, onLight = false }: Props) {
  const ground = onLight ? s.soft : s.white;
  const [state, setState] = useState<CaptureState>(initialLabel ? 'success' : 'idle');
  const [label, setLabel] = useState<string>(initialLabel ?? '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickedLat, setPickedLat] = useState<number | undefined>(initialLat);
  const [pickedLng, setPickedLng] = useState<number | undefined>(initialLng);

  useEffect(() => {
    if (IN_BROWSER) return; if (typeof openMapRequest === 'number' && openMapRequest > 0) setPickerOpen(true);
  }, [openMapRequest]);

  const capture = useCallback(async () => {
    setState('loading');
    const outcome = await runPlaceCapture({
      getCurrentGps,
      reverseGeocodeToPlace,
      onCapture,
    });
    if (outcome.nextState === 'success') {
      setLabel(outcome.place.displayName);
      setPickedLat(outcome.place.lat ?? undefined);
      setPickedLng(outcome.place.lng ?? undefined);
    }
    setState(outcome.nextState);
  }, [onCapture]);

  const reset = useCallback(() => {
    setLabel('');
    setPickedLat(undefined);
    setPickedLng(undefined);
    setState('idle');
    onCapture(null);
  }, [onCapture]);

  const handleMapConfirm = useCallback(
    (place: Place) => {
      setPickerOpen(false);
      setLabel(place.displayName);
      setPickedLat(place.lat ?? undefined);
      setPickedLng(place.lng ?? undefined);
      setState('success');
      onCapture(place);
    },
    [onCapture],
  );

  if (state === 'loading') {
    return (
      <View style={[s.box, s.waiting, ground]}>
        <ActivityIndicator size="small" color={brand.ink} />
        <Text style={s.text}>Getting your location…</Text>
      </View>
    );
  }

  if (state === 'success') {
    return (
      <View style={[s.box, ground]}>
        <View style={s.line}>
          <MapPin size={26} strokeWidth={2.2} color={brand.orange} />
          <View style={s.words}>
            <Text style={field.hint}>Location pinned</Text>
            <Text style={s.place} numberOfLines={3}>{label}</Text>
          </View>
        </View>
        <Pressable accessibilityRole="button" onPress={reset} style={({ pressed }) => [people.act, s.act, pressed && choice.pressed]}>
          <Text style={people.actText}>Change</Text>
        </Pressable>
        <MapLocationPicker
          visible={pickerOpen}
          initialLat={pickedLat}
          initialLng={pickedLng}
          onConfirm={handleMapConfirm}
          onCancel={() => setPickerOpen(false)}
        />
      </View>
    );
  }

  if (state === 'denied') {
    return (
      <View style={[s.box, ground]}>
        <View style={s.line}>
          <MapPinOff size={26} strokeWidth={2.2} color={brand.ink} />
          <Text style={[s.text, s.words]}>
            {IN_BROWSER
              ? "Location permission is off. Allow it for this page in your browser's settings, then try again."
              : 'Location permission is off. Enable it in device Settings, or pick on the map instead.'}
          </Text>
        </View>
        <View style={choice.row}>
          {IN_BROWSER ? <Pressable accessibilityRole="button" onPress={capture} style={({ pressed }) => [people.act, pressed && choice.pressed]}>
            <Text style={people.actText}>Try again</Text>
          </Pressable> : <><Pressable accessibilityRole="button" onPress={() => Linking.openSettings()} style={({ pressed }) => [people.act, pressed && choice.pressed]}>
            <Text style={people.actText}>Open Settings</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => setPickerOpen(true)} style={({ pressed }) => [people.act, pressed && choice.pressed]}>
            <Text style={people.actText}>Pick on map</Text>
          </Pressable></>}
        </View>
        <MapLocationPicker
          visible={pickerOpen}
          initialLat={pickedLat}
          initialLng={pickedLng}
          onConfirm={handleMapConfirm}
          onCancel={() => setPickerOpen(false)}
        />
      </View>
    );
  }

  if (state === 'error') {
    return (
      <View style={[s.box, ground]}>
        <View style={s.line}>
          <TriangleAlert size={26} strokeWidth={2.2} color={brand.ink} />
          <Text style={[s.text, s.words]}>
            {IN_BROWSER
              ? "Couldn't get your location. Check that location is on for this device and try again."
              : "Couldn't get your location. Check that GPS is enabled and try again, or pick on the map."}
          </Text>
        </View>
        <View style={choice.row}>
          <Pressable accessibilityRole="button" onPress={capture} style={({ pressed }) => [people.act, pressed && choice.pressed]}>
            <Text style={people.actText}>Try again</Text>
          </Pressable>
          {IN_BROWSER ? null : <Pressable accessibilityRole="button" onPress={() => setPickerOpen(true)} style={({ pressed }) => [people.act, pressed && choice.pressed]}>
            <Text style={people.actText}>Pick on map</Text>
          </Pressable>}
        </View>
        <MapLocationPicker
          visible={pickerOpen}
          initialLat={pickedLat}
          initialLng={pickedLng}
          onConfirm={handleMapConfirm}
          onCancel={() => setPickerOpen(false)}
        />
      </View>
    );
  }

  return (
    <View style={s.idleWrap}>
      <Pressable accessibilityRole="button" accessibilityLabel="Use my current location" style={({ pressed }) => [sheet.second, ground, pressed && choice.pressed]} onPress={capture}>
        <LocateFixed size={21} strokeWidth={2.3} color={brand.orange} />
        <Text style={sheet.secondText}>Use my current location</Text>
      </Pressable>

      {IN_BROWSER ? null : <Pressable accessibilityRole="button" accessibilityLabel="Pick on map" style={({ pressed }) => [sheet.second, ground, pressed && choice.pressed]} onPress={() => setPickerOpen(true)}>
        <MapIcon size={21} strokeWidth={2.3} color={brand.ink} />
        <Text style={sheet.secondText}>Pick on map</Text>
      </Pressable>}

      <MapLocationPicker
        visible={pickerOpen}
        initialLat={pickedLat}
        initialLng={pickedLng}
        onConfirm={handleMapConfirm}
        onCancel={() => setPickerOpen(false)}
      />
    </View>
  );
}

const s = StyleSheet.create({
  idleWrap: { gap: space.sm },
  soft: { backgroundColor: brand.soft },
  white: { backgroundColor: brand.paper },
  box: { borderRadius: corner.tile, padding: space.lg, gap: space.md },
  waiting: { flexDirection: 'row', alignItems: 'center' },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  words: { flex: 1, minWidth: 0 },
  text: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.ink },
  place: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink },
  act: { alignSelf: 'flex-start' },
});

/** In a browser the map picker is only a page that says so (MapLocationPicker.web.tsx), and no button may open the settings. */
const IN_BROWSER = Platform.OS === 'web';
