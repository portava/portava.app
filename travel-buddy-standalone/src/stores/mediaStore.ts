/**
 * mediaStore — Context + useReducer store for the Media tab.
 *
 * Holds per-mode state (MediaModeState) that survives tab switches.
 * Persists the selected mode to AsyncStorage so it is restored on next open.
 *
 * Mode reconciliation:
 *   - The store waits until `flagsLoading` is false before restoring from
 *     AsyncStorage, preventing a race where the persisted mode is set before
 *     the real enabledModes are known.
 *   - Whenever `enabledModes` changes after flags resolve, the store reconciles
 *     `selectedMode`: if the current mode is disabled, it switches to the first
 *     enabled mode automatically.
 *   - This prevents rendering disabled-mode content when flags arrive after mount.
 *
 * Usage:
 *   <MediaStoreProvider enabledModes={...} flagsLoading={loading}>…</MediaStoreProvider>
 *   const { selectedMode, setMode, getModeState, setModeState } = useMediaStore();
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { captureObservedOwnerSnapshot, type MessagingOwnerRequest } from '../services/observedOwnerSnapshot.ts';
import { captureGridAudience } from '../lib/viewerContext.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';

// ── Types ─────────────────────────────────────────────────────────────────────

export type MediaMode = 'watch' | 'grid' | 'gems' | 'world'; // 'world': census-media §34 (F1) — the World shell as the tab's own mode, listed only while its flags are on

export type GeoAreaMode = 'near_me' | 'this_city' | 'my_trip' | 'all';

export type GemCategory =
  | 'food'
  | 'nightlife'
  | 'nature'
  | 'beaches'
  | 'waterfalls'
  | 'views'
  | 'culture'
  | 'shopping'
  | 'wellness';

/** Per-mode persistent state. Extend as each mode gains real content. */
export interface MediaModeState {
  /** Scroll offset preserved across tab switches. */
  scrollOffset: number;
}

/** Gems-specific persistent state, independent of Watch and Grid. */
export interface GemsModeState extends MediaModeState {
  areaMode: GeoAreaMode;
  category: GemCategory | null;
  cursor: string | null;
  activeItemId: string | null;
  sessionId: string;
}

const DEFAULT_MODE_STATE: MediaModeState = { scrollOffset: 0 };
const DEFAULT_ENABLED_MODES: MediaMode[] = ['watch', 'grid', 'gems'];

const DEFAULT_GEMS_STATE: GemsModeState = {
  scrollOffset: 0,
  areaMode: 'all',
  category: null,
  cursor: null,
  activeItemId: null,
  sessionId: Math.random().toString(36).slice(2),
};

interface AllModeState {
  watch: MediaModeState;
  grid: MediaModeState;
  gems: GemsModeState; world?: MediaModeState;
  gemsOwner?: MessagingOwnerRequest;
}

const makeAllModeState = (): AllModeState => ({
  watch: { ...DEFAULT_MODE_STATE },
  grid: { ...DEFAULT_MODE_STATE },
  gems: { ...DEFAULT_GEMS_STATE },
});

// ── Context ───────────────────────────────────────────────────────────────────

type PreferenceSource = 'post' | 'gem';
interface Dismissals {
  owner: MessagingOwnerRequest;
  ids: ReadonlySet<string>;
}

interface MediaStoreContextValue {
  dismissals?: Dismissals;
  dismissMedia: (owner: MessagingOwnerRequest, source: PreferenceSource, id: string) => void;
  selectedMode: MediaMode;
  /** Switch to a different mode. Persists to AsyncStorage. */
  setMode: (mode: MediaMode) => void;
  /** Read per-mode state (scroll offset, etc.). */
  getModeState: (mode: MediaMode) => MediaModeState;
  /** Partial-update per-mode state without replacing the whole object. */
  setModeState: (mode: MediaMode, state: Partial<MediaModeState>) => void;
  /** Read gems-specific state. */
  getGemsModeState: () => GemsModeState;
  /** Partial-update gems-specific state (areaMode, category, cursor, activeItemId). */
  setGemsModeState: (state: Partial<GemsModeState>) => void; /** census-media MD286/MD419/MD427 (2026-10-24): true once the saved mode is restored (or one was picked); until then `selectedMode` is only the loading default, so nothing mode-dependent may mount on it. */ restored: boolean;
}

const MediaStoreContext = createContext<MediaStoreContextValue>({
  selectedMode: 'watch',
  dismissMedia: () => {},
  setMode: () => {},
  getModeState: () => DEFAULT_MODE_STATE,
  setModeState: () => {},
  getGemsModeState: () => DEFAULT_GEMS_STATE,
  setGemsModeState: () => {}, restored: true,
});

// ── AsyncStorage key ──────────────────────────────────────────────────────────

const STORAGE_KEY = '@travel_buddy/media_selected_mode';

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Picks a valid mode: prefers `preferred` if it's in `enabled`, else first enabled. */
export function pickValidMode(preferred: MediaMode, enabled: MediaMode[]): MediaMode {
  if (enabled.length === 0) return preferred; // no modes enabled yet — hold
  return enabled.includes(preferred) ? preferred : enabled[0];
}

// ── Provider ──────────────────────────────────────────────────────────────────

interface MediaStoreProviderProps {
  children: React.ReactNode;
  /**
   * Server-configured default mode (from MEDIA_DEFAULT_VIEW_MODE flag) or
   * 'watch'. Applied on first open when no AsyncStorage value exists.
   */
  defaultMode?: MediaMode;
  /** Subset of modes currently enabled by feature flags. */
  enabledModes?: MediaMode[];
  /**
   * True while feature flags are being fetched. When true, the store holds
   * its initial value and does not restore from AsyncStorage yet, so an
   * incomplete enabledModes cannot lock in a disabled mode.
   */
  flagsLoading?: boolean; /** census-media §34 (F1): open on `defaultMode` even when a mode was persisted — the tab then always opens context-first (MD427). Default false: the persisted mode wins, as before. */ openOnDefault?: boolean;
}

export function MediaStoreProvider({
  children,
  defaultMode = 'watch',
  enabledModes = DEFAULT_ENABLED_MODES,
  flagsLoading = false, openOnDefault = false,
}: MediaStoreProviderProps) {
  // selectedMode and modeStates are kept in separate useState calls so
  // setModeState updates don't trigger re-renders of the mode selector.
  const [selectedMode, setSelectedMode] = useState<MediaMode>(defaultMode);
  const [modeStates, setModeStates] = useState<AllModeState>(makeAllModeState); const [restored, setRestored] = useState(false); // the render-side twin of restoredRef

  // Track whether we have restored from AsyncStorage yet.
  const restoredRef = useRef(false);

  // Step 1 — Restore from AsyncStorage once flags are loaded.
  // Flags must be loaded first so we know the real enabledModes to validate against.
  useEffect(() => {
    if (flagsLoading) return; // defer until flags are ready
    if (restoredRef.current) return; // only restore once per provider lifetime
    let cancelled = false;
    const restore = (candidate: MediaMode) => {
      if (cancelled || restoredRef.current) return;
      restoredRef.current = true;
      setSelectedMode(pickValidMode(candidate, enabledModes)); setRestored(true); // same batch: no commit sees restored with the loading default
    };

    AsyncStorage.getItem(STORAGE_KEY)
      .then((stored) => {
        const candidate = openOnDefault ? defaultMode : ((stored as MediaMode | null) ?? defaultMode);
        restore(candidate);
      })
      .catch(() => {
        restore(defaultMode);
      });
    return () => { cancelled = true; };
  }, [defaultMode, enabledModes, flagsLoading, openOnDefault]);

  // Step 2 — Reconcile selectedMode whenever enabledModes changes after flags load.
  // This handles: flags arriving after mount, or a flag being toggled at runtime.
  // Skipped while flags are loading to avoid reacting to an incomplete set.
  const prevEnabledRef = useRef<string>(enabledModes.join(','));
  useEffect(() => {
    if (flagsLoading) return;
    if (enabledModes.length === 0) return; // all modes disabled — hold current value

    const key = enabledModes.join(',');
    if (key === prevEnabledRef.current && restoredRef.current) {
      // Same set as before — no reconciliation needed.
      prevEnabledRef.current = key;
      return;
    }
    prevEnabledRef.current = key;

    // Reconcile: if current mode is no longer enabled, switch to first enabled.
    setSelectedMode((cur) => pickValidMode(cur, enabledModes));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabledModes, flagsLoading]);

  const setMode = useCallback((mode: MediaMode) => {
    restoredRef.current = true;
    setSelectedMode(mode); setRestored(true);
    AsyncStorage.setItem(STORAGE_KEY, mode).catch(() => {});
  }, []);

  const gridAudience = useRef<ReturnType<typeof captureGridAudience> | null>(null);
  const getModeState = useCallback(
    (mode: MediaMode): MediaModeState =>
      (mode === 'grid' && !gridAudience.current?.()) || (mode === 'gems' && !modeStates.gemsOwner?.isCurrent())
        ? DEFAULT_MODE_STATE : modeStates[mode] ?? DEFAULT_MODE_STATE,
    [modeStates],
  );

  const setModeState = useCallback(
    (mode: MediaMode, partial: Partial<MediaModeState>) => {
      if (mode === 'grid') gridAudience.current = captureGridAudience();
      setModeStates((prev) => ({
        ...prev,
        [mode]: { ...prev[mode], ...partial },
      }));
    },
    [],
  );

  const getGemsModeState = useCallback(
    (): GemsModeState => modeStates.gemsOwner?.isCurrent() ? modeStates.gems : DEFAULT_GEMS_STATE,
    [modeStates],
  );

  const setGemsModeState = useCallback(
    (partial: Partial<GemsModeState>) => {
      const owner = captureObservedOwnerSnapshot();
      if (!owner) return;
      setModeStates(prev => !owner.isCurrent() ? prev : ({
        ...prev, gemsOwner: owner,
        gems: { ...(prev.gemsOwner?.isCurrent() ? prev.gems : DEFAULT_GEMS_STATE), ...partial },
      }));
    },
    [],
  );

  // A post receipt protects against retained and in-flight pages. Gem
  // dismissals last only for this viewer's Media session. Never persist either.
  const [dismissals, setDismissals] = useState<Dismissals>();
  const dismissMedia = useCallback((owner: MessagingOwnerRequest, source: PreferenceSource, id: string) => {
    setDismissals(previous => {
      if (!owner.isCurrent()) return previous;
      const ids = new Set(previous?.owner.isCurrent() ? previous.ids : []);
      ids.add(`${source}:${id}`);
      return { owner, ids };
    });
  }, []);

  const value = useMemo<MediaStoreContextValue>(
    () => ({ dismissals, dismissMedia, selectedMode, setMode, getModeState, setModeState, getGemsModeState, setGemsModeState, restored }),
    [dismissals, dismissMedia, selectedMode, setMode, getModeState, setModeState, getGemsModeState, setGemsModeState, restored],
  );

  return (
    React.createElement(MediaStoreContext.Provider, { value }, children)
  );
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useMediaStore(): MediaStoreContextValue {
  return useContext(MediaStoreContext);
}

/** Keep the original row identities, page cursors and order for the visible remainder. */
export function useVisibleMedia<T extends { id: string; gemId?: string | null }>(
  source: PreferenceSource, items: T[],
): T[] {
  'use no memo'; const { dismissals } = useMediaStore();
  const ids = dismissals?.owner.isCurrent() ? dismissals.ids : undefined;
  return useMemo(() => {
    if (!ids) return items;
    return items.filter(item => !ids.has(`${source}:${source === 'gem' ? item.gemId ?? item.id : item.id}`));
  }, [ids, source, items]);
}
