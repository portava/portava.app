/**
 * MapTopControls — the round buttons at the top of the full-screen map.
 *
 * Absolute-positioned, safe-area-aware. Three buttons, each at the place it belongs to:
 *   ← Back     — beside the field with the city: closes the full-screen map, or opens Discovery when no page is below
 *   ⊞ Filters  — at the start of the row of filter chips
 *   ◎ Recenter — first in the column at the right: re-centers the camera on the user's location or city fallback
 * A screen without that field and those chips (`backTop`, `filtersTop`) gets all three in the row below `topInset`.
 *
 * ## Dark chrome (map spec §4)
 *
 * This card used to be `#fff` with `color.ink` glyphs — correct against the
 * old bright OpenFreeMap Liberty base, and unreadable against the near-black
 * navy base the map now renders (see constants/mapStyle.ts). §4 asks for
 * "near-black/navy interface chrome", so the buttons are dark circles with a
 * hairline edge: they read as chrome floating over geography.
 *
 * All colours come from theme/mapChrome.ts — the shared map palette — so this
 * bar restyles with every other map surface rather than drifting on its own.
 *
 * Each touch target is at least 44 px (`avatar.s44`) per HIG guidelines; §4
 * calls for "large mobile touch targets", so that floor is the one number here
 * that must not shrink.
 */
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { returnToPreviousScreen } from '../ui/RouteBackButton.tsx';
import { ArrowLeft, Navigation, SlidersHorizontal } from 'lucide-react-native';
import { radius, space, avatar } from '../../theme/tokens.ts';
import { MAP_EDGE, mapInk, mapLook } from './mapLook.ts'; import type { CameraRef } from '@maplibre/maplibre-react-native';
import { useOptionalMapStore } from '../../stores/mapStore.tsx';
import { useLocationContext } from '../../context/LocationContext.tsx';
import { useMapLiveSource } from '../../features/map/live/useMapLiveSource.ts';

export interface MapTopControlsProps {
  /** Camera ref forwarded from the map screen so Recenter can call easeTo.
   *  Typed by the SDK, so a method the installed version lacks does not compile. */
  cameraRef?: React.RefObject<CameraRef | null>;
  /** User's current latitude — used for recenter. */
  userLat?: number | null;
  /** User's current longitude — used for recenter. */
  userLng?: number | null;
  /** City-level fallback latitude — used for recenter when no GPS. */
  fallbackLat?: number | null;
  /** City-level fallback longitude — used for recenter when no GPS. */
  fallbackLng?: number | null;
  /** Optional label shown in the header (e.g. city name). */
  title?: string | null;
  /** Called when the user taps the Filter button. */
  onFiltersPress?: () => void;
  /**
   * §30 RECENTER. Called when the user taps Recenter, so the shell can return
   * camera control to the machine (FOLLOW_USER). Fired ALONGSIDE the easeTo
   * below, not instead of it: easeTo is the actual camera move, this is the
   * machine's record of the intent behind it. Omitted ⇒ recenter still moves
   * the camera, it just does not update a machine (surfaces without one).
   */
  onRecenter?: () => void;
  /** Asks for the traveler's position. Offered where none is known, because Recenter has nowhere to go then. */
  onFindMe?: () => void;
  /** That question is under way. */
  finding?: boolean;
  /** Additional top inset to position below the status bar / notch. */
  topInset?: number;
  /** Where the field with the city begins, when Back stands beside it: it is then as tall as that field. */
  backTop?: number;
  /** Where the row of filter chips begins, when the filters button stands at its start. */
  filtersTop?: number;
}

export function MapTopControls({
  cameraRef,
  userLat,
  userLng,
  fallbackLat,
  fallbackLng,
  title,
  onFiltersPress,
  onRecenter,
  onFindMe,
  finding = false,
  topInset = 0,
  backTop,
  filtersTop,
}: MapTopControlsProps) {
  const hasUser = userLat != null && userLng != null;
  const hasFallback = fallbackLat != null && fallbackLng != null;

  const live = useOptionalMapStore()?.live ?? null;
  // The screen hands in a user position only for a precise fix of this device that it may use. After a
  // relaunch it has none: the app takes a position only when somebody asks for one. Recenter asks, for this
  // map alone and where the phone already allows it: nothing is saved, and the city, the search and the
  // saved position of the app stay as they are, also when no position comes. A city chosen by hand stays
  // the place that Recenter goes to.
  const { locationState } = useLocationContext();
  const mayAsk = locationState.permissionStatus === 'granted' && locationState.source !== 'manual_city';
  const [asked, setAsked] = useState(false);
  useMapLiveSource(live, hasUser || (asked && mayAsk));

  const handleRecenter = () => {
    // §30 RECENTER first, so the machine records FOLLOW_USER even if there is
    // no camera ref to move (a not-yet-mounted Camera): the intent is real
    // regardless of whether this frame can act on it.
    onRecenter?.();
    const now = live?.get().fix ?? (hasUser ? { lat: userLat as number, lng: userLng as number } : null);
    const waits = !now && mayAsk;
    if (waits) setAsked(true);
    const lat = now ? now.lat : fallbackLat;
    const lng = now ? now.lng : fallbackLng;
    // Guard: easeTo is the v11 replacement for setCamera; check existence so
    // a future API change fails soft (no crash) rather than throwing a TypeError.
    if (lat != null && lng != null && typeof cameraRef?.current?.easeTo === 'function') {
      cameraRef.current.easeTo({
        center: [lng, lat],
        zoom: now ? 14 : 11,
        duration: 600,
      });
    }
    if (now) live?.follow(600); // after the move, which ends any following
    else if (waits) live?.follow(600, 14); // the first position brings the map to the person
  };

  return (
    <>
      {/* ← Back */}
      <Pressable
        style={({ pressed }) => [mapLook.round, s.back, { top: backTop ?? topInset + space.sm }, pressed && mapLook.pressed]}
        onPress={() => returnToPreviousScreen('/(tabs)/discovery')}
        hitSlop={{ top: 8, bottom: 4, left: 8, right: 4 }}
        accessibilityLabel="Back"
        accessibilityRole="button"
      >
        <ArrowLeft size={23} color={mapInk.words} strokeWidth={2.4} />
      </Pressable>

      {/* Title */}
      {title ? (
        <View style={[s.titleRow, { top: topInset + space.sm }]} pointerEvents="none">
          <Text style={s.title} numberOfLines={1}>{title}</Text>
        </View>
      ) : null}

      {/* ⊞ Filters */}
      <Pressable
        style={({ pressed }) => [mapLook.round, s.filters, filtersTop == null ? { top: topInset + space.sm + 4, right: MAP_EDGE + avatar.s52 } : { top: filtersTop + 2, left: MAP_EDGE }, pressed && mapLook.pressed]}
        onPress={onFiltersPress}
        hitSlop={{ top: 6, bottom: 6, left: 8, right: 3 }}
        accessibilityLabel="Open filters"
        accessibilityRole="button"
      >
        <SlidersHorizontal size={19} color={mapInk.words} strokeWidth={2.3} />
      </Pressable>

      <View style={[s.column, { top: topInset + space.sm }]} pointerEvents="box-none">
        {/* ◎ Recenter */}
        {(hasUser || hasFallback) && (
          <Pressable
            style={({ pressed }) => [mapLook.round, pressed && mapLook.pressed]}
            onPress={handleRecenter}
            hitSlop={4}
            accessibilityLabel="Recenter map"
            accessibilityRole="button"
          >
            <Navigation size={20} color={mapInk.words} strokeWidth={2.4} />
          </Pressable>
        )}
        {!hasUser && !hasFallback && onFindMe && (
          <Pressable
            style={({ pressed }) => [mapLook.round, finding && mapLook.off, pressed && mapLook.pressed]}
            onPress={onFindMe}
            disabled={finding}
            hitSlop={4}
            accessibilityLabel="Show my location"
            accessibilityRole="button"
            accessibilityState={{ busy: finding, disabled: finding }}
          >
            <Navigation size={20} color={mapInk.words} strokeWidth={2.4} />
          </Pressable>
        )}
      </View>
    </>
  );
}

const s = StyleSheet.create({
  // Beside the field with the city, and as tall as it: §4 "large mobile touch targets".
  back: { position: 'absolute', left: MAP_EDGE, width: avatar.s52, height: avatar.s52, zIndex: 30 },
  // As tall as the chips beside it; hitSlop fills it up to the 44pt floor.
  filters: { position: 'absolute', width: avatar.s40, height: avatar.s40, zIndex: 26 },
  column: { position: 'absolute', right: MAP_EDGE, zIndex: 20 },
  titleRow: { position: 'absolute', left: MAP_EDGE + avatar.s52, right: MAP_EDGE + 2 * avatar.s52, height: avatar.s52, justifyContent: 'center', alignItems: 'center', zIndex: 20 },
  title: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '800',
    letterSpacing: -0.45,
    color: mapInk.words,
    borderRadius: radius.pill,
  },
});
