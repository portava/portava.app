/**
 * LocationContext — app-wide GPS/location state.
 *
 * Wrap the root layout with <LocationProvider>. Any screen or component
 * can then call useLocationContext() to get the current city, request GPS,
 * or set a location via a Place object.
 *
 * showPermissionPrompt is set to true when a location-required feature is
 * first loaded and no location has been captured yet. "Not Now" is kept per
 * account for thirty days; a feature that needs the location may ask earlier.
 *
 * New in unified-location-source-of-truth:
 *   resolvedLocation  — single source of truth: session override → canonical cascade
 *   setSessionLocation — in-memory temporary override (never persisted)
 *   clearSessionLocation — revert to canonical resolved location
 *
 * READ-ONLY readers (census-layover L164, §70): `ResolvedLocation`,
 * `ResolvedLocationContext` and `useResolvedLocation()` live in
 * ./locationContextValue.ts, which imports no location hook. This provider
 * supplies that context too, with the same `resolvedLocation` value, so a
 * screen that only needs to know where the viewer is can read it without
 * importing this module — and therefore without the OS prompt behind
 * `useActiveLocation`. Everything below is otherwise unchanged.
 */
import React, { createContext, useContext, useState, useCallback, useEffect, useMemo } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { useActiveLocation } from '../hooks/useActiveLocation.ts';
import type { ActiveLocationState, UseActiveLocationResult } from '../hooks/useActiveLocation.ts';
import { useLocationPreferences } from '../hooks/useLocationPreferences.ts';
import type { LocationPreferences } from '../hooks/useLocationPreferences.ts';
import { useSession } from './SessionContext.tsx';
import type { Place } from '../lib/location/placeTypes.ts';
import { ResolvedLocationContext } from './locationContextValue.ts';
import type { ResolvedLocation } from './locationContextValue.ts';

// ── Context shape ─────────────────────────────────────────────────────────────

interface LocationContextValue extends UseActiveLocationResult {
  showPermissionPrompt: boolean;
  showCityPicker: boolean;
  requireLocation: (feature?: string) => void;
  dismissPermissionPrompt: () => void;
  openCityPicker: () => void;
  closeCityPicker: () => void;
  /** User's location-privacy preferences, loaded from /api/me/location-preferences */
  locationPrefs: LocationPreferences;
  /** True while preferences are loading on first mount */
  locationPrefsLoading: boolean;
  /** Reload preferences (e.g. after the settings screen saves changes) */
  refreshLocationPrefs: () => Promise<void>;

  // ── Unified location source of truth ─────────────────────────────────────
  /**
   * Single resolved location: session override (if set) → canonical cascade
   * (GPS fresh → GPS cached → server last-known → profile home).
   * All location-aware screens should read from this instead of locationState directly.
   */
  resolvedLocation: ResolvedLocation;
  /**
   * Set a temporary in-memory session location (e.g. city search in Discovery).
   * Never written to the backend or AsyncStorage — cleared on tab focus or app resume.
   */
  setSessionLocation: (place: Place) => void;
  /** Clear the session override and revert to the canonical resolved location. */
  clearSessionLocation: () => void;
}

const LocationContext = createContext<LocationContextValue | null>(null);

// ── Provider ──────────────────────────────────────────────────────────────────

const DAY = 86_400_000;
const REMIND_AFTER = 30 * DAY;
// A preference only. Do not store a location or share a dismissal across accounts.
const reminderKey = (id: string) => 'location_prompt_dismissed:' + id;

export function LocationProvider({ children }: { children: React.ReactNode }) {
  const { isAuthed, userId, sessionRevision } = useSession();
  const locationHook = useActiveLocation();
  const { locationState, requestLocation, setManualCity } = locationHook;
  const { prefs: locationPrefs, isLoading: locationPrefsLoading, refresh: refreshLocationPrefs } = useLocationPreferences();

  const [showPermissionPrompt, setShowPermissionPrompt] = useState(false);
  const [showCityPicker, setShowCityPicker] = useState(false);
  // null while the account preference is loading. An explicit request can still proceed.
  const [remindAt, setRemindAt] = useState<number | null>(null);
  const dismissalRevision = React.useRef(0);

  // ── Session location override (in-memory, never persisted) ────────────────
  const [override, setSessionLocationState] = useState<{ place: Place; userId: typeof userId; sessionRevision: number } | null>(null);
  const sessionLocation = override && override.userId === userId && override.sessionRevision === sessionRevision
    ? override.place : null;

  const login = useMemo(() => ({ userId, sessionRevision }), [userId, sessionRevision]);
  const currentLogin = React.useRef(login);
  const setSessionLocation = useCallback((place: Place) => {
    if (login === currentLogin.current) setSessionLocationState({ place, ...login });
  }, [login]);

  React.useLayoutEffect(() => {
    if (login === currentLogin.current) return;
    currentLogin.current = login;
    setSessionLocationState(null);
    setShowCityPicker(false);
    setShowPermissionPrompt(false);
    setRemindAt(null);
  }, [login]);

  const clearSessionLocation = useCallback(() => {
    if (login === currentLogin.current) setSessionLocationState(null);
  }, [login]);

  // ── Resolved location (single source of truth) ────────────────────────────
  const resolvedLocation = useMemo<ResolvedLocation>(() => {
    if (sessionLocation) {
      return {
        place: sessionLocation,
        coords:
          sessionLocation.lat != null && sessionLocation.lng != null
            ? { lat: sessionLocation.lat, lng: sessionLocation.lng, accuracyMeters: null }
            : null,
        source: 'manual_city',
        freshness: 'live',
      };
    }
    return {
      place: locationState.place,
      coords: locationState.coords,
      source: locationState.source,
      freshness: locationState.freshness,
    };
  }, [sessionLocation, locationState]);

  useEffect(() => {
    if (!isAuthed || !userId) return;
    const revision = dismissalRevision.current;
    let live = true;
    void AsyncStorage.getItem(reminderKey(userId)).then(raw => {
      if (!live || currentLogin.current !== login || dismissalRevision.current !== revision) return;
      const at = Number(raw);
      setRemindAt(Number.isSafeInteger(at) && at > 0 ? at + REMIND_AFTER : 0);
    }).catch(() => { /* Unknown preference: wait for feature demand rather than nagging. */ });
    return () => { live = false; };
  }, [isAuthed, userId, login]);

  useEffect(() => {
    if (!isAuthed || !userId || remindAt == null || showCityPicker || showPermissionPrompt ||
        locationState.ok || locationState.permissionStatus !== 'prompt') return;
    const revision = dismissalRevision.current;
    const earliest = Math.max(remindAt, Date.now() + 2000);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      if (currentLogin.current !== login || dismissalRevision.current !== revision) return;
      // Native timers overflow at about 25 days. Re-evaluate after sleep as well.
      const wait = earliest - Date.now();
      if (wait > 0) timer = setTimeout(check, Math.min(DAY, wait));
      else setShowPermissionPrompt(true);
    };
    check();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') check(); });
    return () => { clearTimeout(timer); sub.remove(); };
  }, [isAuthed, userId, login, remindAt, showCityPicker, showPermissionPrompt, locationState.ok, locationState.permissionStatus]);

  const requireLocation = useCallback((_feature?: string) => {
    if (currentLogin.current !== login || locationState.ok) return;
    if (locationState.permissionStatus !== 'denied') {
      setShowPermissionPrompt(true);
    }
  }, [login, locationState.ok, locationState.permissionStatus]);

  const dismissPermissionPrompt = useCallback(() => {
    if (currentLogin.current !== login) return;
    setShowPermissionPrompt(false);
    if (!userId || !isAuthed) return;
    const at = Date.now();
    dismissalRevision.current++;
    setRemindAt(at + REMIND_AFTER);
    void AsyncStorage.setItem(reminderKey(userId), String(at)).catch(() => {
      // This session still respects the dismissal if local persistence is unavailable.
    });
  }, [userId, isAuthed, login]);

  const openCityPicker = useCallback(() => {
    if (showPermissionPrompt) {
      // An answer to the sheet, for this start only: leaving the list without a city must not bring it straight back.
      dismissalRevision.current++;
      setRemindAt(Date.now() + REMIND_AFTER);
    }
    setShowPermissionPrompt(false);
    setShowCityPicker(true);
  }, [showPermissionPrompt]);

  const closeCityPicker = useCallback(() => setShowCityPicker(false), []); useEffect(() => { if (showPermissionPrompt && locationState.ok) setShowPermissionPrompt(false); }, [showPermissionPrompt, locationState.ok]); // a fix that lands while the sheet is up closes it — only "Not now" and "Choose City Manually" did, so Enable Location detected the city and left the traveller in front of the same sheet (owner's iPhone, 2026-10-22)

  return (
    <LocationContext.Provider
      value={{
        ...locationHook,
        showPermissionPrompt,
        showCityPicker,
        requireLocation,
        dismissPermissionPrompt,
        openCityPicker,
        closeCityPicker,
        locationPrefs,
        locationPrefsLoading,
        refreshLocationPrefs,
        resolvedLocation,
        setSessionLocation,
        clearSessionLocation,
      }}
    >
      <ResolvedLocationContext.Provider value={resolvedLocation}>
        {children}
      </ResolvedLocationContext.Provider>
    </LocationContext.Provider>
  );
}

// ── Consumer hook ─────────────────────────────────────────────────────────────

export function useLocationContext(): LocationContextValue {
  const ctx = useContext(LocationContext);
  if (!ctx) throw new Error('useLocationContext must be used inside <LocationProvider>');
  return ctx;
}

// Re-export types so consumers don't need to import from the hook directly.
// ResolvedLocation is declared in ./locationContextValue.ts and re-exported here
// so every existing `import type { ResolvedLocation } from '…/LocationContext.tsx'`
// keeps resolving.
export type { ActiveLocationState, LocationContextValue, LocationPreferences, Place, ResolvedLocation };
