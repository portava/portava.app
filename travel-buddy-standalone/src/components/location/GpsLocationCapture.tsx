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
import {
  View, Text, TouchableOpacity, ActivityIndicator, StyleSheet, Linking, Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { getCurrentGps, reverseGeocodeToPlace } from '../../services/location.ts';
import { MapLocationPicker } from './MapLocationPicker';
import type { Place } from '../../lib/location/placeTypes.ts';
import { color } from '../../theme/tokens.ts';

// Keep GpsCaptureResult exported for backward compat with machines/tests.
export type { GpsCaptureResult } from './GpsLocationCapture.machine';
import { runPlaceCapture } from './GpsLocationCapture.machine'; import { tr } from '../../i18n/index.ts'; import { shownPlace } from '../../lib/location/shownPlace.ts';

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
  /** On a light page or sheet. The colours of old are those of the dark Hidden Gems form. */
  onLight?: boolean;
}

type CaptureState = 'idle' | 'loading' | 'success' | 'denied' | 'error';

export function GpsLocationCapture({ onCapture, initialLabel, initialLat, initialLng, openMapRequest, onLight = false }: Props) {
  const s = onLight ? light : dark;
  const [accent, quiet] = onLight ? [color.deep, color.mute] : ['#4C8BF5', '#8A9BB5'];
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
      <View style={s.row}>
        <ActivityIndicator size="small" color={accent} />
        <Text style={s.loadingText}>{tr('discovery.gettingYourLocation')}</Text>
      </View>
    );
  }

  if (state === 'success') {
    return (
      <View style={s.successBox}>
        <Ionicons name="location" size={18} color={accent} />
        <View style={{ flex: 1 }}>
          <Text style={s.successLabel}>{tr('discovery.locationPinned')}</Text>
          <Text style={s.successValue} numberOfLines={2}>{shownPlace(label)}</Text>
        </View>
        <TouchableOpacity onPress={reset} hitSlop={8}>
          <Text style={s.changeLink}>{tr('common.change')}</Text>
        </TouchableOpacity>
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
      <View style={s.messageBox}>
        <Ionicons name="location-outline" size={18} color={quiet} />
        <View style={{ flex: 1 }}>
          <Text style={s.messageText}>
            {IN_BROWSER
              ? tr('discovery.locationPermissionOffAllowPageBrowsers')
              : tr('discovery.locationPermissionOffEnableDeviceSettings')}
          </Text>
          <View style={s.deniedActions}>
            {IN_BROWSER ? <TouchableOpacity onPress={capture} hitSlop={4}>
              <Text style={s.retryLink}>{tr('common.tryAgain')}</Text>
            </TouchableOpacity> : <><TouchableOpacity onPress={() => Linking.openSettings()} hitSlop={4}>
              <Text style={s.settingsLink}>{tr('common.openSettings')}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setPickerOpen(true)} hitSlop={4}>
              <Text style={s.settingsLink}>{tr('discovery.pickOnMap')}</Text>
            </TouchableOpacity></>}
          </View>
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
      <View style={s.messageBox}>
        <Ionicons name="warning-outline" size={18} color={quiet} />
        <View style={{ flex: 1 }}>
          <Text style={s.messageText}>
            {IN_BROWSER
              ? tr('discovery.couldntGetLocationCheckLocationDevice')
              : tr('discovery.couldntGetLocationCheckGpsEnabledTry')}
          </Text>
          <View style={s.deniedActions}>
            <TouchableOpacity onPress={capture} hitSlop={4}>
              <Text style={s.retryLink}>{tr('common.tryAgain')}</Text>
            </TouchableOpacity>
            {IN_BROWSER ? null : <TouchableOpacity onPress={() => setPickerOpen(true)} hitSlop={4}>
              <Text style={s.retryLink}>{tr('discovery.pickOnMap')}</Text>
            </TouchableOpacity>}
          </View>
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
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={tr('discovery.useMyCurrentLocation')} style={s.captureBtn} onPress={capture} activeOpacity={0.75}>
        <Ionicons name="location-outline" size={18} color={accent} />
        <Text style={s.captureBtnText}>{tr('discovery.useMyCurrentLocation')}</Text>
      </TouchableOpacity>

      {IN_BROWSER ? null : <TouchableOpacity accessibilityRole="button" accessibilityLabel={tr('discovery.pickOnMap')} style={s.mapBtn} onPress={() => setPickerOpen(true)} activeOpacity={0.75}>
        <Ionicons name="map-outline" size={18} color={quiet} />
        <Text style={s.mapBtnText}>{tr('discovery.pickOnMap')}</Text>
      </TouchableOpacity>}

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

const dark = StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingVertical: 12,
  },
  loadingText: { color: '#8A9BB5', fontSize: 14, flexShrink: 1 },

  idleWrap: {
    gap: 10,
  },
  captureBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: '#13213A',
    borderRadius: 12, borderWidth: 1, borderColor: '#4C8BF5',
    paddingHorizontal: 16, paddingVertical: 13,
  },
  captureBtnText: { color: '#4C8BF5', fontWeight: '600', fontSize: 15, flexShrink: 1 },

  mapBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: '#13213A',
    borderRadius: 12, borderWidth: 1, borderColor: '#2A3D5E',
    paddingHorizontal: 16, paddingVertical: 13,
  },
  mapBtnText: { color: '#8A9BB5', fontWeight: '600', fontSize: 15, flexShrink: 1 },

  successBox: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 10,
    backgroundColor: '#0D1F3A',
    borderRadius: 12, borderWidth: 1, borderColor: '#4C8BF5',
    padding: 14,
  },
  successLabel: { color: '#8A9BB5', fontSize: 12, fontWeight: '600', marginBottom: 2 },
  successValue: { color: '#E8F0FE', fontSize: 15, fontWeight: '600', lineHeight: 20 },
  changeLink: { color: '#4C8BF5', fontSize: 13, fontWeight: '600', marginTop: 2 },

  messageBox: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 10,
    backgroundColor: '#13213A',
    borderRadius: 12, borderWidth: 1, borderColor: '#2A3D5E',
    padding: 14,
  },
  messageText: { color: '#8A9BB5', fontSize: 13, lineHeight: 19, marginBottom: 6 },
  deniedActions: { flexDirection: 'row', gap: 16 },
  settingsLink: { color: '#4C8BF5', fontSize: 13, fontWeight: '600' },
  retryLink: { color: '#4C8BF5', fontSize: 13, fontWeight: '600' },
});

const light: typeof dark = {
  ...dark,
  loadingText: { ...dark.loadingText, color: color.mute },
  captureBtn: { ...dark.captureBtn, backgroundColor: color.paperRaised, borderColor: color.deep },
  captureBtnText: { ...dark.captureBtnText, color: color.deep },
  mapBtn: { ...dark.mapBtn, backgroundColor: color.paperRaised, borderColor: color.haze },
  mapBtnText: { ...dark.mapBtnText, color: color.ink },
  successBox: { ...dark.successBox, backgroundColor: color.paperRaised, borderColor: color.deep },
  successLabel: { ...dark.successLabel, color: color.mute },
  successValue: { ...dark.successValue, color: color.ink },
  changeLink: { ...dark.changeLink, color: color.deep },
  messageBox: { ...dark.messageBox, backgroundColor: color.paperRaised, borderColor: color.haze },
  messageText: { ...dark.messageText, color: color.ink },
  settingsLink: { ...dark.settingsLink, color: color.deep },
  retryLink: { ...dark.retryLink, color: color.deep },
};

/** In a browser the map picker is only a page that says so (MapLocationPicker.web.tsx), and no button may open the settings. */
const IN_BROWSER = Platform.OS === 'web';
