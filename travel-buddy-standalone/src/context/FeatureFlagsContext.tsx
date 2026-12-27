/**
 * FeatureFlagsContext — app-wide feature flag availability.
 *
 * Fetches GET /api/feature-flags once on mount and re-fetches when the app
 * returns to the foreground. Unknown flags start off. A failed refresh keeps
 * the last valid settings and is tried again while the app is in front.
 *
 * Usage:
 *   const { isEnabled } = useFeatureFlags();
 *   if (!isEnabled('map_search_enabled')) return null;
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { AppState, type AppStateStatus } from 'react-native'; import { askUntilRead } from '../lib/askUntilRead.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

interface FeatureFlagsContextValue {
  /** Returns true only when the named flag is explicitly enabled on the server. */
  isEnabled: (key: string) => boolean;
  /** Resolves the Live Places parent hierarchy for a capability. */
  isLivePlacesEnabled: (key: string) => boolean;
  /** True while the initial fetch is in-flight. */
  loading: boolean;
}

// ── Context ───────────────────────────────────────────────────────────────────

const FeatureFlagsContext = createContext<FeatureFlagsContextValue>({
  isEnabled: () => false,
  isLivePlacesEnabled: () => false,
  loading: false,
});

// ── Provider ──────────────────────────────────────────────────────────────────

const API_BASE = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

export function FeatureFlagsProvider({ children }: { children: React.ReactNode }) {
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  // Foreground requests can overtake startup or an earlier JSON read.
  const latestRequest = useRef(0);

  /** Whether the flags were read. Without an answer in time, or with an error from the server, the previous ones stay. */
  const fetchFlags = useCallback(async (signal: AbortSignal): Promise<boolean> => {
    const request = ++latestRequest.current;
    signal.addEventListener('abort', () => { if (request === latestRequest.current) setLoading(false); }); // a request may never answer
    const body: { flags?: Record<string, boolean> } | null = await fetch(`${API_BASE()}/api/feature-flags`, { signal })
      .then(res => (res.ok ? res.json() : null)).catch(() => null);
    if (request !== latestRequest.current) return true; // a newer request has taken over
    const fresh = body?.flags, read = !signal.aborted && !!fresh && typeof fresh === 'object' && !Array.isArray(fresh);
    if (read) setFlags(fresh);
    setLoading(false);
    return read;
  }, []);

  useEffect(() => {
    // An app that was started without a server would hide every switched feature until its next return to the front.
    let stop = askUntilRead(fetchFlags);
    const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') { stop(); stop = askUntilRead(fetchFlags); }
    });
    return () => { ++latestRequest.current; stop(); sub.remove(); };
  }, [fetchFlags]);

  const isEnabled = useCallback((key: string): boolean => {
    const requirements: Record<string, string[]> = {
      live_places_enabled: ['external_places_enabled'],
      place_days_enabled: ['external_places_enabled', 'live_places_enabled'],
      shared_moments_enabled: ['external_places_enabled', 'live_places_enabled', 'place_days_enabled'],
      shared_moments_compass_suggestions_enabled: ['external_places_enabled', 'live_places_enabled', 'place_days_enabled', 'shared_moments_enabled'],
      shared_moments_clustering_enabled: ['external_places_enabled', 'live_places_enabled', 'place_days_enabled', 'shared_moments_enabled'],
      place_recaps_enabled: ['external_places_enabled', 'live_places_enabled', 'place_days_enabled'],
      moment_recaps_enabled: ['external_places_enabled', 'live_places_enabled', 'place_days_enabled', 'shared_moments_enabled'],
      shared_moments_chat_enabled: ['external_places_enabled', 'live_places_enabled', 'place_days_enabled', 'shared_moments_enabled'],
    };
    return flags[key] === true && (requirements[key] ?? []).every((parent) => flags[parent] === true);
  }, [flags]);

  return (
    <FeatureFlagsContext.Provider value={{ isEnabled, isLivePlacesEnabled: isEnabled, loading }}>
      {children}
    </FeatureFlagsContext.Provider>
  );
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useFeatureFlags(): FeatureFlagsContextValue {
  return useContext(FeatureFlagsContext);
}
