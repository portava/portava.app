/**
 * The full map opens on the whole world while no place is known. When one comes to be known afterwards (the first
 * position of the phone, a city chosen elsewhere), the map goes there by itself: the native camera reads its start only
 * once. Somebody who has moved the map meanwhile is looking at something, and keeps it.
 */
import { useEffect, useRef, type RefObject } from 'react';
import type { CameraRef } from '@maplibre/maplibre-react-native';

export function useMapToLatePlace(camera: RefObject<CameraRef | null>, { worldView, place, zoom, moved, waits = false }: {
  worldView: boolean; place: { lat: number; lng: number } | null; zoom: number; moved: boolean;
  /** A chosen city is being looked up. Whether the map goes there decides about this place, too. */ waits?: boolean;
}) {
  const openedOnWorld = useRef(false);
  const lat = place?.lat, lng = place?.lng;
  useEffect(() => {
    if (worldView) { openedOnWorld.current = true; return; }
    if (waits || !openedOnWorld.current || lat === undefined || lng === undefined) return;
    openedOnWorld.current = false;
    if (!moved) camera.current?.easeTo({ center: [lng, lat], zoom, duration: 600 });
  }, [camera, worldView, lat, lng, zoom, moved, waits]);
}
