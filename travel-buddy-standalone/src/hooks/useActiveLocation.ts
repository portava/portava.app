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
import { captureMessagingLogin, captureMessagingOwnerRequest, messagingOwnerToken, type MessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../services/ownedApiRequest.ts';
import { getCurrentGps, reverseGeocodeToPlace, checkLocationPermission } from '../services/location.ts';
import type { Place } from '../lib/location/placeTypes.ts';
import { isSupabaseConfigured } from '../lib/supabase.ts';
import { onAuthChange } from '../services/auth.ts'; import { askUntilRead } from '../lib/askUntilRead.ts';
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
import { _loadHomeFromProfile } from './activeLocation.homeProfile.ts'; import { answerPermissionWith, notePositionHeld } from './positionHeld.ts'; import { telegraphRealtime } from '../services/telegraphRealtimeService.ts';
import { decisionsOf, holdsCity, inTurn, keepUnsent, nothingUnsent, readUnsent, sendPosition, settleUnsent, stillKept, stillUnsent, switchedOffAgo, unsentBody, unsentCity, without, withUnsent, type ServerReading, type UnsentLocation } from './activeLocation.unsent.ts';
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
  permissionStatus?: PermissionStatus; source?: string | null;
  updatedAt?: string | null;
  lastKnownAt?: string | null;
  manualSelectedAt?: string | null;
}

interface LocationRead {
  owner: MessagingOwnerRequest | null; /** Whose decision it is, also while a failed token refresh leaves no owner to send it. */ account: string | null;
  isCurrent: () => boolean; /** It could not be read, which does not mean that nothing is saved. */ unread?: boolean; /** What was decided is sent for as long as this lasts, also when the screen that asked is closed. */ login: MessagingOwnerRequest | null;
}

/** Whether the server has it. What it did not hear stays kept for this account alone (activeLocation.unsent.ts). */
async function saveLocationToApi(patch: object, { owner, login }: LocationRead): Promise<boolean> {
  if (!isSupabaseConfigured || !owner || !login?.isCurrent()) return false;
  try {
    return (await fetchOwnedApi('/api/me/location-state', {
      method: 'POST', owner: login, headers: await deviceIdHeaders(), body: patch,
    })).ok;
  } catch { return false; }
}

async function loadLocationFromApi(read: LocationRead): Promise<ServerReading<SavedLocation> | null> {
  if (!isSupabaseConfigured || !read.owner || !read.isCurrent()) return null;
  try {
    const res = await fetchOwnedApi('/api/me/location-state', { owner: read.owner, isCurrent: read.isCurrent, headers: await deviceIdHeaders() });
    if (!res.ok) { read.unread = res.status >= 500; return null; }
    const { locationState } = await res.json() as { locationState?: SavedLocation | null };
    return { row: locationState ?? null, aheadMs: clockLead(res.headers?.get('date')) };
  } catch { read.unread = true; return null; }
}

function savedLocation(d: SavedLocation | null): ActiveLocationState | null {
  if (!d) return null;
  try {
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
  } catch { return null; }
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

  const begin = useCallback((retire = true): LocationRead => {
    const ticket = retire ? ++revision.current : revision.current;
    const owner = captureMessagingOwnerRequest(), login = captureMessagingLogin();
    return { owner, login, account: login?.ownerId ?? null, isCurrent: () => mountedRef.current && ticket === revision.current && (!owner || owner.isCurrent()) };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let previous: { userId: string | null; sessionId?: string } | undefined; let stop = () => {};
    const unsubscribe = onAuthChange((userId, sessionId) => {
      if (!mountedRef.current) return;
      if (previous && !accountChanged(previous.userId, userId) && previous.sessionId === sessionId) return;
      if (previous) setLocationState(buildAccountChangeState);
      previous = { userId, sessionId };
      const login = ++revision.current;
      acquiring.current = false; stop();
      setIsLoading(false);
      // Wait for the other session listeners to publish the matching viewer. A failed read is repeated, as after a start
      // without a server, until it worked or something newer came: a chosen city, a position or another login.
      const superseded = () => !mountedRef.current || revision.current !== login;
      const restore = async (): Promise<boolean> => { if (superseded()) return true;
        const read = begin(false); // retires nothing: a permission that goes during a repeat must still be seen
        const owned = read.owner && read.owner.ownerId === userId && read.owner.sessionId === sessionId;
        const [permission, reading, kept] = await Promise.all([
          checkLocationPermission(),
          owned ? loadLocationFromApi(read) : null,
          owned && read.account ? readUnsent(read.account) : {},
        ]);
        if (!read.isCurrent()) return superseded();
        const unsent: UnsentLocation = reading ? stillUnsent(kept, reading, permission) : kept;
        // The permission can also go while the app is closed. The server is precise only about a position of this phone.
        if (permission === 'denied' && reading?.row?.coords && reading.row.coordsPrecision === 'precise' && !unsent.withdrawnAt) void keepUnsent(read.account, { withdrawnAt: unsent.withdrawnAt = Date.now() });
        void sendUnsent(read, kept, unsent, reading, permission);
        const saved = restored(withUnsent(reading?.row ?? null, unsent), permission);
        if (saved) { setLocationState(saved); return !read.unread; }
        const home = owned && read.owner ? await _loadHomeFromProfile(permission, {
          isConfigured: isSupabaseConfigured, onUnread: () => { read.unread = true; },
          getToken: () => messagingOwnerToken(read.owner!, { keepWithoutToken: true }),
          getBase: apiBase,
        }) : null;
        if (!read.isCurrent()) return superseded();
        setLocationState(prev => (!home || (prev.source === 'home' && prev.place.id === home.place.id) ? { ...prev, permissionStatus: permission } : home));
        return !userId || (!!owned && !read.unread);
      }; void Promise.resolve().then(() => { if (mountedRef.current && revision.current === login) stop = askUntilRead(restore); });
    });
    return () => {
      mountedRef.current = false; stop();
      revision.current++;
      acquiring.current = false;
      unsubscribe();
    };
  }, [begin]);

  /** Sends what the server has not heard, unless it has something newer. `chosen` was decided just now and stands. Answers whether the server could be asked. */
  const sendKept = useCallback(async (read: LocationRead, kept: UnsentLocation, chosen: UnsentLocation = {}) => {
    if (nothingUnsent(kept)) return false;
    const [permission, reading] = await Promise.all([checkLocationPermission(), loadLocationFromApi(read)]);
    if (!reading) return false;
    const unsent = { ...stillUnsent(kept, reading, permission), ...chosen };
    if (read.isCurrent() && kept.city && !unsent.city && !holdsCity(reading.row, kept.city.body)) {
      // Another phone chose later: its choice is shown here too, unless this one has been located since.
      const saved = restored(withUnsent(reading.row, unsent), permission);
      setLocationState(prev => (prev.source !== 'manual_city' && prev.source !== 'none' ? prev : saved ?? buildAccountChangeState(prev)));
    }
    return sendUnsent(read, kept, unsent, reading, permission).then(() => true);
  }, []);

  /** Kept before it is sent, so that neither a lost connection nor the end of the app loses it. What was kept before waits while the server cannot be asked. */
  const record = useCallback(async (read: LocationRead, change: UnsentLocation, body: object) => {
    const kept = await keepUnsent(read.account, change);
    if (kept.city && kept.withdrawnAt && await sendKept(read, kept, stillKept(kept, change))) return;
    await saveInTurn(read, now => { const heard = stillKept(now, change); return nothingUnsent(heard) ? null : { body, heard }; });
  }, [sendKept]);

  // Every screen with this hook tries. saveInTurn sees to it that only the first of them sends.
  const retry = useCallback(async () => {
    const read = begin(false);
    try {
      if (read.owner && read.account) await sendKept(read, await readUnsent(read.account));
    } catch { /* it stays kept */ }
  }, [begin, sendKept]);
  // The live connection opens as soon as the server answers again.
  useEffect(() => telegraphRealtime.onStatus(status => { if (status === 'open') void retry(); }), [retry]);

  const revoke = useCallback(async (permission: PermissionStatus, read: LocationRead) => {
    if (!read.isCurrent()) return;
    setLocationState(prev => buildGpsRevokedState(prev, permission));
    if (permission === 'denied') {
      // Never earlier than the position that goes, also when the clock was set back since.
      const withdrawnAt = Math.max(Date.now(), Date.parse(currentState.current.lastUpdatedAt ?? '') || 0);
      await record(read, { withdrawnAt }, { permissionStatus: permission, source: 'none', coords: null });
    }
  }, [record]);

  useEffect(() => {
    let away = false;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') away = true;
      if (!away || state !== 'active') return;
      away = false;
      void retry();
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
  }, [begin, retry, revoke]);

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
    const read = begin(), askedAt = Date.now();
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
      const decided = decisionsOf(read.account), kept = await keepUnsent(read.account, { city: undefined, positionAt: Date.parse(next.lastUpdatedAt ?? '') }); // the position replaces a city chosen before
      await saveInTurn(read, () => (decided === decisionsOf(read.account) ? { body: buildGpsSavePayload(next, gps, observedAt, Date.now() - (gps.grantedAtMs ?? askedAt)), heard: kept } : null)); // null: decided otherwise since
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
    const body = buildManualCityPayload(place);
    await record(read, unsentCity(body), body);
  }, [begin, record]);

  const clearManualCity = useCallback(async () => {
    const read = begin();
    acquiring.current = false;
    setIsLoading(false);
    setLocationState(prev => prev.source === 'manual_city' ? buildAccountChangeState(prev) : prev);
    const body = { manualCity: null, manualCountry: null };
    await record(read, unsentCity(body), body);
  }, [begin, record]);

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

// ── Restoring and catching up (at the end, so that no cited line above moves) ─

/** What a start shows of the server's state, or null when it may not or cannot. */
function restored(row: SavedLocation | null, permission: PermissionStatus): ActiveLocationState | null {
  const saved = savedLocation(row);
  if (!saved?.ok || !shouldRestorePersistedState(permission, saved) || (saved.source === 'last_known' && permission !== 'granted')) return null;
  return {
    ...saved,
    permissionStatus: permission,
    freshness: clampFreshnessForPrecision(computeFreshness(saved.lastUpdatedAt), saved.coordsPrecision ?? null),
  };
}

/** `kept` is what the phone kept, `unsent` what still counts of it. Without an answer of the server nothing goes out. */
async function sendUnsent(
  read: LocationRead, kept: UnsentLocation, unsent: UnsentLocation, reading: ServerReading<SavedLocation> | null, permission: PermissionStatus,
): Promise<void> {
  if (!read.account || !reading) return;
  const outdated = without(kept, unsent);
  if (!nothingUnsent(outdated)) await settleUnsent(read.account, outdated);
  if (!nothingUnsent(unsent)) await saveInTurn(read, now => {
    const rest = stillKept(now, unsent); // the rest was sent, or replaced, since the server was asked
    return nothingUnsent(rest) ? null : { body: unsentBody(rest, reading.row, permission), heard: rest };
  });
}

/** Every save of an account waits for the one before it, and learns only then what is kept `now`. The server has `heard` it after that. */
async function saveInTurn(read: LocationRead, next: (now: UnsentLocation) => { body: object; heard: UnsentLocation } | null): Promise<void> {
  const { account } = read;
  if (account) await inTurn(account, async () => {
    const save = next(await readUnsent(account));
    if (!save) return;
    const { coords } = save.body as { coords?: object | null }; // null: a withdrawal, none: only a city
    const heard = coords ? await sendPosition(account, () => saveLocationToApi(save.body, read))
      : await saveLocationToApi(coords === null ? { ...save.body, ...switchedOffAgo(account) } : save.body, read);
    if (heard) await settleUnsent(account, save.heard, save.body);
  });
}

/** How far the server's clock is ahead of this phone's, by its answer. A few seconds are the way here, not the clock. */
function clockLead(date: string | null | undefined): number {
  const lead = Date.parse(date ?? '') - Date.now();
  return Math.abs(lead) > 5_000 ? lead : 0;
}
