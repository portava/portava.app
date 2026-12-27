/**
 * MapTopControls — floating top control bar for the full-screen map.
 *
 * Absolute-positioned, safe-area-aware. Contains three buttons:
 *   ← Back    — closes the full-screen map, or opens Discovery when no page is below
 *   ◎ Recenter — re-centers the camera on the user's location or city fallback
 *   ⊞ Filters  — placeholder; expanded in a later task
 *
 * ## Dark chrome (map spec §4)
 *
 * This card used to be `#fff` with `color.ink` glyphs — correct against the
 * old bright OpenFreeMap Liberty base, and unreadable against the near-black
 * navy base the map now renders (see constants/mapStyle.ts). §4 asks for
 * "near-black/navy interface chrome" and "rounded translucent cards", so the
 * card is now a translucent dark surface with a hairline edge: it reads as
 * chrome floating over geography rather than as a white slab punched into it.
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
import { radius, space, avatar, icon, type as t } from '../../theme/tokens.ts';
import { mapChrome } from '../../theme/mapChrome.ts'; import type { CameraRef } from '@maplibre/maplibre-react-native';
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
    <View style={[s.container, { top: topInset + space.sm }]} pointerEvents="box-none">
      <View style={s.card}>
        {/* ← Back */}
        <Pressable
          style={s.btn}
          onPress={() => returnToPreviousScreen('/(tabs)/discovery')}
          hitSlop={8}
          accessibilityLabel="Back"
          accessibilityRole="button"
        >
          <ArrowLeft size={icon.s18} color={mapChrome.textOnDark} />
        </Pressable>

        {/* Title */}
        {title ? (
          <Text style={s.title} numberOfLines={1}>{title}</Text>
        ) : (
          <View style={s.titleSpacer} />
        )}

        {/* ◎ Recenter */}
        {(hasUser || hasFallback) && (
          <Pressable
            style={s.btn}
            onPress={handleRecenter}
            hitSlop={8}
            accessibilityLabel="Recenter map"
            accessibilityRole="button"
          >
            <Navigation size={icon.s18} color={mapChrome.signal} />
          </Pressable>
        )}
        {!hasUser && !hasFallback && onFindMe && (
          <Pressable
            style={s.btn}
            onPress={onFindMe}
            disabled={finding}
            hitSlop={8}
            accessibilityLabel="Show my location"
            accessibilityRole="button"
            accessibilityState={{ busy: finding, disabled: finding }}
          >
            <Navigation size={icon.s18} color={finding ? mapChrome.textOnDarkMute : mapChrome.textOnDark} />
          </Pressable>
        )}

        {/* ⊞ Filters */}
        <Pressable
          style={s.btn}
          onPress={onFiltersPress}
          hitSlop={8}
          accessibilityLabel="Open filters"
          accessibilityRole="button"
        >
          <SlidersHorizontal size={icon.s18} color={mapChrome.textOnDarkMute} />
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  container: {
    position: 'absolute',
    left: space.md,
    right: space.md,
    zIndex: 20,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: mapChrome.surfaceTranslucent,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: mapChrome.hairline,
    paddingHorizontal: space.xs,
    paddingVertical: space.xs,
    ...mapChrome.float,
    gap: 2,
  },
  btn: {
    // §4 "large mobile touch targets" — this is the HIG 44px floor, expressed
    // as a token so it moves with the rest of the sizing scale.
    minHeight: avatar.s44,
    minWidth: avatar.s44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
  },
  title: {
    ...t.bodyStrong,
    color: mapChrome.textOnDark,
    fontSize: 14,
    flex: 1,
    textAlign: 'center',
  },
  titleSpacer: {
    flex: 1,
  },
});
