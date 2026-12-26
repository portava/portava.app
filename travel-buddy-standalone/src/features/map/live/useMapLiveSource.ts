/**
 * Live GPS for the full-screen map, and for no other page.
 *
 * It runs only while the map is in front, the app is open, and the screen already has a precise position
 * of the device (`allowed`). It never asks for permission. Only MapTopControls uses it, which no page but
 * the full-screen map draws.
 */
import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';
import * as Location from 'expo-location';
import { useOnScreen } from '../../../hooks/useIsOnScreen.ts';
import type { MapLive } from './mapLivePosition.ts';

/** GPS makes up a direction for somebody who hardly moves. */
const MOVING_MPS = 0.5;
/** Positions come every few metres, so none comes to say that the person stopped: the arrow goes by itself. */
export const COURSE_LASTS_MS = 8_000;
/** Worse than this is a guess at the district, and the dot would jump. */
const WORST_ACCURACY_M = 100;
/** An iPhone ends the whole watch at the first "no position right now", as in a tunnel. */
export const RETRY_MS = 5_000;

/** The way somebody moves. iOS says -1 when it does not know. Android says exactly 0, which is north. */
function courseOf({ heading, speed }: Location.LocationObjectCoords): number | null {
  if (heading == null || heading < 0 || speed == null || speed < MOVING_MPS) return null;
  return heading === 0 && Platform.OS === 'android' ? null : heading;
}

export function useMapLiveSource(live: MapLive | null, allowed: boolean): void {
  const onScreen = useOnScreen();
  const [appOpen, setAppOpen] = useState(() => AppState.currentState !== 'background');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setAppOpen(state !== 'background'));
    return () => sub.remove();
  }, []);

  // Not allowed any more, or the map is closed: forget the position.
  useEffect(() => {
    if (!live || !allowed) return;
    return () => { live.unfollow(); live.setFix(null); };
  }, [live, allowed]);

  useEffect(() => {
    if (!live || !allowed || !onScreen || !appOpen) return;
    let ended = false;
    let watch: Location.LocationSubscription | null = null;
    let still: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const dropCourse = () => {
      const { fix } = live.get();
      if (fix && fix.course !== null) live.setFix({ ...fix, course: null });
    };
    /** Meanwhile the map keeps the last position it had. */
    function again() {
      if (ended) return;
      watch?.remove();
      watch = null;
      clearTimeout(retry);
      retry = setTimeout(() => { start().catch(again); }, RETRY_MS);
    }
    const start = async () => {
      const permission = await Location.getForegroundPermissionsAsync();
      if (ended || !permission.granted) return;
      const started = await Location.watchPositionAsync(
        // No settings dialog: Android would open one over the map by itself.
        { accuracy: Location.Accuracy.High, timeInterval: 1000, distanceInterval: 5, mayShowUserSettingsDialog: false },
        ({ coords }) => {
          if (ended || !Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude)) return;
          if (coords.accuracy != null && coords.accuracy > WORST_ACCURACY_M) return;
          const course = courseOf(coords);
          live.setFix({ lat: coords.latitude, lng: coords.longitude, course });
          clearTimeout(still);
          if (course !== null) still = setTimeout(dropCourse, COURSE_LASTS_MS);
        },
        again,
      );
      watch?.remove(); // one that failed before it had begun, and was tried again
      watch = started;
      if (ended) started.remove();
    };
    start().catch(again);
    return () => {
      ended = true;
      watch?.remove();
      clearTimeout(still);
      clearTimeout(retry);
      dropCourse();
    };
  }, [live, allowed, onScreen, appOpen]);
}
