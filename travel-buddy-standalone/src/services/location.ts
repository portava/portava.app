/**
 * Location service — GPS capture + reverse geocode using expo-location.
 *
 * The composer, Pulse, Discovery, and Postcards use this for one-time
 * location reads. Active/persistent tracking lives in useActiveLocation.
 *
 * If permission is denied or GPS fails we return graceful nulls — posting
 * is never blocked and we never fabricate coordinates.
 *
 * The backend decides verification; this only supplies the user's real GPS.
 */
import * as Location from 'expo-location';
import type { Place } from '../lib/location/placeTypes.ts';
import { reverseGeocodeToPlaceCore } from './reverseGeocodePlace.core';

export interface GpsResult {
  granted: boolean;
  lat: number | null;
  lng: number | null;
  accuracyMeters: number | null;
  /** true when the fix came from getLastKnownPositionAsync (cached), false for a fresh fix */
  cached?: boolean; /** OS measurement time, retained even for a last-known fallback; never stamped as a fresh observation. */ observedAtMs?: number; /** When the permission was there and the position was asked for. The question before it can stand for a while. */ grantedAtMs?: number;
  error?: string;
}

/** Hard timeout for a live GPS fix before falling back to last-known position. */
const GPS_TIMEOUT_MS = 8_000;

export interface PlaceResult {
  city: string | null;
  district: string | null;
  country: string | null;
  countryCode: string | null;
  formatted: string | null;
}

/** Legacy slim result — kept for backward compat with the composer. */
export interface ReverseGeocodeResult {
  city: string | null;
  country: string | null;
  name: string | null;
}

export async function getCurrentGps(options?: { prompt?: boolean }): Promise<GpsResult> {
  try {
    const { status } = options?.prompt === false
      ? await Location.getForegroundPermissionsAsync()
      : await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') {
      return { granted: false, lat: null, lng: null, accuracyMeters: null, error: 'permission_denied' };
    } const grantedAtMs = Date.now();

    // Race a live fix against a hard timeout so GPS never stalls the UI indefinitely.
    const liveFixPromise = Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.Balanced,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('gps_timeout')), GPS_TIMEOUT_MS);
    });

    try {
      const pos = await Promise.race([liveFixPromise, timeoutPromise]);
      return {
        granted: true,
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracyMeters: pos.coords.accuracy ?? null,
        cached: false, observedAtMs: pos.timestamp, grantedAtMs,
      };
    } catch {
      // Live fix timed out or failed — fall back to the last known position.
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }

    // Last-known fallback: accept a cached fix up to 5 min old with ≤500 m accuracy.
    try {
      const last = await Location.getLastKnownPositionAsync({
        maxAge: 5 * 60 * 1000,
        requiredAccuracy: 500,
      });
      if (last) {
        return {
          granted: true,
          lat: last.coords.latitude,
          lng: last.coords.longitude,
          accuracyMeters: last.coords.accuracy ?? null,
          cached: true, observedAtMs: last.timestamp, grantedAtMs,
        };
      }
    } catch {
      // No cached position available.
    }

    return { granted: false, lat: null, lng: null, accuracyMeters: null, error: 'gps_failed' };
  } catch (e) {
    return {
      granted: false,
      lat: null,
      lng: null,
      accuracyMeters: null,
      error: e instanceof Error ? e.message : 'gps_failed',
    };
  }
}

export { checkLocationPermission } from './locationPermission.ts';

/**
 * Canonical reverse geocode — returns a full Place object.
 *
 * Tries the backend /api/places/reverse endpoint first (supports Nominatim
 * with Mapbox fallback). Falls back to expo's built-in geocoder if the API
 * is unreachable or returns no result.
 */
export async function reverseGeocodeToPlace(lat: number, lng: number): Promise<Place> {
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  // Delegate to the pure core (unit-tested in reverseGeocodePlace.test.ts),
  // wiring in the real fetch + expo geocoder.
  return reverseGeocodeToPlaceCore(
    {
      apiBase,
      fetchFn: (url) => fetch(url),
      expoReverseGeocode: (coords) => Location.reverseGeocodeAsync(coords),
    },
    lat,
    lng,
  );
}

/**
 * Full reverse geocode with district + countryCode.
 * @deprecated Use reverseGeocodeToPlace() instead — it returns a canonical Place.
 */
export async function reverseGeocodeDetailed(lat: number, lng: number): Promise<PlaceResult> {
  const place = await reverseGeocodeToPlace(lat, lng);
  return {
    city: place.city ?? null,
    district: place.district ?? null,
    country: place.country ?? null,
    countryCode: place.countryCode ?? null,
    formatted: place.formattedAddress ?? place.displayName ?? null,
  };
}

/**
 * Slim reverse geocode — kept for backward compat with the composer.
 * @deprecated Use reverseGeocodeToPlace() instead.
 */
export async function reverseGeocode(lat: number, lng: number): Promise<ReverseGeocodeResult> {
  const place = await reverseGeocodeToPlace(lat, lng);
  return {
    city: place.city ?? null,
    country: place.country ?? null,
    name: place.displayName ?? null,
  };
}
