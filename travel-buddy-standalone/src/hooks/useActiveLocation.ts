/**
 * useActiveLocation — app-wide GPS/location state hook.
 *
 * Manages:
 *   - expo-location permission check + request
 *   - One-time GPS capture (getCurrentPositionAsync)
 *   - Reverse geocode → canonical Place object
 *   - Sync to /api/me/location-state (persist across sessions)
 *   - Manual location override (accepts full Place)
 *   - Permission status tracking
 *   - Freshness tracking (live / recent / stale / unavailable)
 *
 * Does NOT run watchPosition (that belongs to Safe Return / active tracking).
 */
import { useState, useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { captureMessagingOwnerRequest, messagingOwnerToken, type MessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../services/ownedApiRequest.ts';
import { getCurrentGps, reverseGeocodeToPlace, checkLocationPermission } from '../services/location.ts';
import type { Place } from '../lib/location/placeTypes.ts';
import { isSupabaseConfigured } from '../lib/supabase.ts';
import { onAuthChange } from '../services/auth.ts';
import { buildManualCityState, buildManualCityPayload, buildGpsState, buildGpsRevokedState, shouldRestorePersistedState, savedPlaceFromApi, buildGpsSavePayload } from './activeLocation.state';
import {
  DEVICE_ID_HEADER,
  EMPTY_PLACE,
  accountChanged,
  buildAccountChangeState,
  clampFreshnessForPrecision,
  coordsPrecisionOf,
  type CoordsPrecision,
} from './activeLocation.state';
import { _loadHomeFromProfile } from './activeLocation.homeProfile.ts'; import { answerPermissionWith, notePositionHeld } from './positionHeld.ts';

// ── Types ────────────────────────────────────────────────────────────────────

export type PermissionStatus = 'unknown' | 'prompt' | 'granted' | 'denied' | 'unavailable';
// LocationSource, LocationFreshness and LocationCoords are declared in
// ./activeLocation.types.ts and re-exported here unchanged (census-layover
// §70, L164). The READ-ONLY location context (src/context/locationContextValue.ts)
// names them, and taking them from THIS module would put this hook — and the
// OS location prompt it reaches through services/location.ts — inside every
// import graph that only reads a location: the layover guard
// (src/lib/__tests__/layoverSensingCadence.test.ts) walks type imports too.
// Every existing type import of them from this hook still resolves through
// the re-export below; nothing that imports this file has to change.
import type {
  LocationSource,
  LocationFreshness,
  LocationCoords,
} from './activeLocation.types.ts';
export type { LocationSource, LocationFreshness, LocationCoords };
// (The block above replaces the three declarations line for line, so the
// line numbers other documents cite below this point do not move.)

/**
 * @deprecated Use Place from placeTypes instead.
 * Kept for backward compat with any persisted API shapes that still use this format.
 */
export interface LocationPlace {
  city: string | null;
  district: string | null;
  country: string | null;
  countryCode: string | null;
  formatted: string | null;
}

export interface ActiveLocationState {
  ok: boolean;
  permissionStatus: PermissionStatus;
  source: LocationSource;
  freshness: LocationFreshness;
  coords: LocationCoords | null;
  /**
   * What the SERVER said about a restored coordinate: `precise` only when this
   * device is the one that published it, `approximate` for a grid-snapped point
   * (§17.8 / §30A.7 — a precise share does not follow the account onto a new
   * device). Absent for a coordinate this device measured itself.
   */
  coordsPrecision?: CoordsPrecision;
  /** Current active place — always a full canonical Place object. */
  place: Place;
  lastUpdatedAt: string | null;
  userMessage: string | null;
}

export interface UseActiveLocationResult {
  locationState: ActiveLocationState;
  isLoading: boolean;
  requestLocation: () => Promise<void>;
  refreshLocation: () => Promise<void>;
  /** Set the active location from a full Place object. */
  setManualCity: (place: Place) => Promise<void>;
  clearManualCity: () => Promise<void>;
  getLocationForFeature: (feature: string) => ActiveLocationState;
}

// ── Constants ────────────────────────────────────────────────────────────────

const RECENT_THRESHOLD_MS = 15 * 60 * 1000;   // 15 min
const STALE_THRESHOLD_MS  = 60 * 60 * 1000;   // 60 min

const INITIAL_STATE: ActiveLocationState = {
  ok: false,
  permissionStatus: 'unknown',
  source: 'none',
  freshness: 'unavailable',
  coords: null,
  place: EMPTY_PLACE,
  lastUpdatedAt: null,
  userMessage: null,
};

// ── Freshness helper ─────────────────────────────────────────────────────────

function computeFreshness(lastUpdatedAt: string | null): LocationFreshness {
  if (!lastUpdatedAt) return 'unavailable';
  const age = Date.now() - new Date(lastUpdatedAt).getTime();
  if (age < RECENT_THRESHOLD_MS) return 'live';
  if (age < STALE_THRESHOLD_MS)  return 'recent';
  return 'stale';
}

// ── API helpers (no import cycle — fetch directly) ───────────────────────────

async function apiBase(): Promise<string> {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

/**
 * This device's registered id, or null.
 *
 * §17.8 / §30A.7: the server binds an ACTIVE PRECISE location to the device
 * that published it, and serves a precise coordinate back only to that device.
 * Presenting the id is therefore how this phone keeps its own fix precise; a
 * phone that has not registered (or a build that cannot reach SecureStore)
 * simply reads a coarse point, which is the safe direction to fail in.
 */
async function deviceIdHeaders(): Promise<Record<string, string>> {
  try {
    const { getRegisteredDeviceId } = await import('../lib/cryptoIdentity.ts');
    const deviceId = await getRegisteredDeviceId();
    return deviceId ? { [DEVICE_ID_HEADER]: deviceId } : {};
  } catch {
    return {};
  }
}

interface SavedLocation {
  manualCity?: string | null;
  manualCountry?: string | null;
  place?: Parameters<typeof savedPlaceFromApi>[0] | null;
  coords?: LocationCoords | null;
  coordsPrecision?: unknown;
  permissionStatus?: PermissionStatus;
  updatedAt?: string | null;
  lastKnownAt?: string | null;
  manualSelectedAt?: string | null;
}

interface LocationRead {
  owner: MessagingOwnerRequest | null;
  isCurrent: () => boolean;
}

async function saveLocationToApi(patch: object, read: LocationRead): Promise<void> {
  if (!isSupabaseConfigured || !read.owner || !read.isCurrent()) return;
  try {
    await fetchOwnedApi('/api/me/location-state', {
      method: 'POST', owner: read.owner, isCurrent: read.isCurrent, headers: await deviceIdHeaders(), body: patch,
    });
  } catch {
    // Local choice remains usable offline. Never replay this write as another account.
  }
}

async function loadLocationFromApi(read: LocationRead): Promise<ActiveLocationState | null> {
  if (!isSupabaseConfigured || !read.owner || !read.isCurrent()) return null;
  try {
    const res = await fetchOwnedApi('/api/me/location-state', {
      owner: read.owner, isCurrent: read.isCurrent, headers: await deviceIdHeaders(),
    });
    if (!res.ok) return null;
    const json = await res.json() as { locationState?: SavedLocation };
    const d = json.locationState;
    if (!d) return null;
    if (!d.manualCity && d.coords && (!Number.isFinite(d.coords.lat) || !Number.isFinite(d.coords.lng)
        || Math.abs(d.coords.lat) > 90 || Math.abs(d.coords.lng) > 180)) return null;
    const observedAt = (d.manualCity ? d.manualSelectedAt : d.lastKnownAt) ?? d.updatedAt ?? null;

    const source: LocationSource = d.manualCity
      ? 'manual_city'
      : d.coords
      ? 'last_known'
      : 'none';

    // Build a Place from the persisted state
    let place: Place;
    if (d.manualCity) {
      const city = d.manualCity;
      const country = d.manualCountry ?? null;
      place = {
        id: `manual-${city.toLowerCase().replace(/\s+/g, '-')}`,
        type: 'city',
        name: city,
        displayName: country ? `${city}, ${country}` : city,
        country,
        countryCode: null,
        region: null,
        city,
        district: null,
        // The server stores the prior GPS measurement separately from the city label.
        lat: null,
        lng: null,
        timezone: null,
        source: 'manual',
      };
    } else if (d.place && (d.place.id || d.place.city || d.place.country)) {
      // Persisted place snapshot: a full Place, a legacy LocationPlace, or GET /me/location-state's id-less
      // { city, district, country, countryCode, formatted } — which the old `d.place.id` test dropped on every launch.
      place = {
        ...savedPlaceFromApi(d.place, d.coords),
        source: 'recent',
      };
    } else {
      place = EMPTY_PLACE;
    }

    const coordsPrecision = d.manualCity ? null : coordsPrecisionOf(d.coordsPrecision);

    return {
      ok: !!(d.coords || d.manualCity),
      permissionStatus: d.permissionStatus ?? 'unknown',
      coordsPrecision,
      source,
      // A coarse point is never 'live' — see clampFreshnessForPrecision.
      freshness: clampFreshnessForPrecision(computeFreshness(observedAt), coordsPrecision),
      coords: d.manualCity ? null : d.coords ?? null,
      place,
      lastUpdatedAt: observedAt,
      userMessage: null,
    };
  } catch {
    return null;
  }
}

// ── Hook ─────────────────────────────────────────────────────────────────────

export function useActiveLocation(): UseActiveLocationResult {
  const [locationState, setLocationState] = useState<ActiveLocationState>(INITIAL_STATE);
  const [isLoading, setIsLoading] = useState(false);
  const mountedRef = useRef(true);

  // A newer login, manual choice or permission change retires older work, even
  // if the same user signs in again before an in-flight geocoder responds.
  const revision = useRef(0);
  const acquiring = useRef(false);
  const currentState = useRef(locationState);
  currentState.current = locationState;

  const begin = useCallback((): LocationRead => {
    const ticket = ++revision.current;
    const owner = captureMessagingOwnerRequest();
    return { owner, isCurrent: () => mountedRef.current && ticket === revision.current && (!owner || owner.isCurrent()) };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let previous: { userId: string | null; sessionId?: string } | undefined;
    const unsubscribe = onAuthChange((userId, sessionId) => {
      if (!mountedRef.current) return;
      if (previous && !accountChanged(previous.userId, userId) && previous.sessionId === sessionId) return;
      if (previous) setLocationState(buildAccountChangeState);
      previous = { userId, sessionId };
      const login = ++revision.current;
      acquiring.current = false;
      setIsLoading(false);

      // Wait for the other session listeners to publish the matching viewer.
      void Promise.resolve().then(async () => {
        if (!mountedRef.current || revision.current !== login) return;
        const read = begin();
        const owned = read.owner && read.owner.ownerId === userId && read.owner.sessionId === sessionId;
        const [permission, saved] = await Promise.all([
          checkLocationPermission(),
          owned ? loadLocationFromApi(read) : null,
        ]);
        if (!read.isCurrent()) return;
        if (saved?.ok && shouldRestorePersistedState(permission, saved)
            && (saved.source !== 'last_known' || permission === 'granted')) {
          setLocationState({
            ...saved,
            permissionStatus: permission,
            freshness: clampFreshnessForPrecision(computeFreshness(saved.lastUpdatedAt), saved.coordsPrecision ?? null),
          });
          return;
        }
        const home = owned && read.owner ? await _loadHomeFromProfile(permission, {
          isConfigured: isSupabaseConfigured,
          getToken: () => messagingOwnerToken(read.owner!),
          getBase: apiBase,
        }) : null;
        if (!read.isCurrent()) return;
        if (home) setLocationState(home);
        else setLocationState(prev => ({ ...prev, permissionStatus: permission }));
      });
    });
    return () => {
      mountedRef.current = false;
      revision.current++;
      acquiring.current = false;
      unsubscribe();
    };
  }, [begin]);

  const revoke = useCallback(async (permission: PermissionStatus, read: LocationRead) => {
    if (!read.isCurrent()) return;
    setLocationState(prev => buildGpsRevokedState(prev, permission));
    if (permission === 'denied') {
      await saveLocationToApi({ permissionStatus: permission, source: 'none', coords: null }, read);
    }
  }, []);

  useEffect(() => {
    let away = false;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') away = true;
      if (!away || state !== 'active') return;
      away = false;
      // Returning from the background can revoke permission. This is only a
      // status check. Acquiring a fix requires a separate deliberate action.
      if (currentState.current.permissionStatus !== 'granted') return;
      const ticket = revision.current;
      void checkLocationPermission().then(permission => {
        if (permission === 'granted' || !mountedRef.current || ticket !== revision.current) return;
        acquiring.current = false;
        setIsLoading(false);
        void revoke(permission, begin());
      });
    });
    return () => subscription.remove();
  }, [begin, revoke]);

  // What reads again on a return asks here whether the permission stands, and waits until a withdrawn position is gone (watchReturns).
  useEffect(() => answerPermissionWith(checkLocationPermission), []);
  const holdsPosition = locationState.coords != null
    && ['gps', 'gps_fresh', 'gps_cached', 'last_known'].includes(locationState.source);
  useEffect(() => {
    notePositionHeld(holdsPosition);
    return () => notePositionHeld(false);
  }, [holdsPosition]);

  const acquire = useCallback(async (prompt: boolean) => {
    if (!mountedRef.current || acquiring.current) return;
    acquiring.current = true;
    const read = begin();
    const ticket = revision.current;
    setIsLoading(true);
    try {
      if (!prompt) {
        const permission = await checkLocationPermission();
        if (!read.isCurrent()) return;
        if (permission !== 'granted') return await revoke(permission, read);
      }
      const gps = await getCurrentGps({ prompt });
      if (!read.isCurrent()) return;
      if (!gps.granted || gps.lat == null || gps.lng == null || !Number.isFinite(gps.lat) || !Number.isFinite(gps.lng)
          || Math.abs(gps.lat) > 90 || Math.abs(gps.lng) > 180) {
        return await revoke(gps.error === 'permission_denied' ? 'denied' : 'unavailable', read);
      }
      const place = await reverseGeocodeToPlace(gps.lat, gps.lng);
      if (!read.isCurrent()) return;
      const permission = await checkLocationPermission();
      if (!read.isCurrent()) return;
      if (permission !== 'granted') return await revoke(permission, read);
      // The server orders observations across devices by measurement time.
      // Keep the legacy payload when the native provider supplied no timestamp.
      const measured = gps.observedAtMs;
      const observedAt = measured != null && Number.isFinite(measured) && measured > 0 && measured <= Date.now() + 300_000
        ? new Date(measured).toISOString() : undefined;
      const next = buildGpsState(gps.lat, gps.lng, gps.accuracyMeters, gps.cached === true, place, observedAt ?? new Date().toISOString());
      setLocationState(next);
      await saveLocationToApi(buildGpsSavePayload(next, gps, observedAt), read);
    } finally {
      if (mountedRef.current && ticket === revision.current) {
        acquiring.current = false;
        setIsLoading(false);
      }
    }
  }, [begin, revoke]);
  const requestLocation = useCallback(() => acquire(true), [acquire]);
  const refreshLocation = useCallback(() => acquire(false), [acquire]);

  const setManualCity = useCallback(async (place: Place) => {
    const read = begin();
    acquiring.current = false;
    setIsLoading(false);
    // Keep the existing pure transition. A coordinate-less selection cannot
    // inherit the latitude and longitude of the previous city or GPS fix.
    const now = new Date().toISOString();
    setLocationState(prev => buildManualCityState({ ...prev, coords: null, coordsPrecision: null }, place, now));
    await saveLocationToApi(buildManualCityPayload(place), read);
  }, [begin]);

  const clearManualCity = useCallback(async () => {
    const read = begin();
    acquiring.current = false;
    setIsLoading(false);
    setLocationState(prev => prev.source === 'manual_city' ? buildAccountChangeState(prev) : prev);
    await saveLocationToApi({ manualCity: null, manualCountry: null }, read);
  }, [begin]);

  const getLocationForFeature = useCallback(
    (_feature: string): ActiveLocationState => locationState,
    [locationState],
  );

  return {
    locationState,
    isLoading,
    requestLocation,
    refreshLocation,
    setManualCity,
    clearManualCity,
    getLocationForFeature,
  };
}
