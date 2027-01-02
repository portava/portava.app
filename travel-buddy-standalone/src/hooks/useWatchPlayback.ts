/**
 * useWatchPlayback — manages Watch-mode video playback lifecycle.
 *
 * Handles:
 *   - Tab blur (useFocusEffect) → pause all, resume active on refocus.
 *   - AppState background transition → pause all.
 *   - MEDIA_PAUSE_ALL event from mediaEvents emitter → pause all.
 *
 * Usage:
 *   const { registerRef, unregisterRef, setActiveId } = useWatchPlayback();
 *   // In each WatchVideoCell:
 *   useEffect(() => { registerRef(id, videoRef); return () => unregisterRef(id); }, []);
 */

import { useContext, useEffect, useRef, useCallback, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { useFocusEffect } from 'expo-router'; import { NavigationContext } from '@react-navigation/native';
import type { Video } from 'expo-av';
import { mediaEvents } from '../lib/mediaEvents.ts'; import { useOnScreen } from './useIsOnScreen.ts';

type VideoRef = React.RefObject<Video | null>;

export interface WatchPlaybackManager {
  playbackEligible: boolean;
  /** Register a video ref under a stable item ID. */
  registerRef: (id: string, ref: VideoRef) => void;
  /** Remove a ref when the cell unmounts. */
  unregisterRef: (id: string) => void;
  /** Declare which item is currently active. Only that item will play. */
  setActiveId: (id: string | null) => void;
}

export function useWatchPlayback(options: { autoplay?: boolean; cellOwnsPlayback?: boolean } = {}): WatchPlaybackManager { const autoplay = options.autoplay !== false && !options.cellOwnsPlayback; const autoplayRef = useRef(autoplay); useEffect(() => { autoplayRef.current = autoplay; }, [autoplay]); // census-media §34 (F2): autoplay false = tap-to-play — this manager then starts nothing itself; omitted = true = today
  const refsMap = useRef<Map<string, VideoRef>>(new Map());
  const activeIdRef = useRef<string | null>(null);
  // Whether the screen is in front. Asked at the start too: a feed that answers late, or starts over, is first drawn on a hidden page, and useFocusEffect says nothing there.
  const navigation = useContext(NavigationContext); const focusedRef = useRef(navigation?.isFocused() ?? true); const onScreen = useOnScreen();
  const foregroundRef = useRef(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  const eligibleRef = useRef(foregroundRef.current && focusedRef.current);
  const [playbackEligible, setPlaybackEligible] = useState(eligibleRef.current);

  // ── Pause all currently registered videos ──────────────────────────────────

  const pauseAll = useCallback(async () => {
    eligibleRef.current = false;
    setPlaybackEligible(false);
    for (const [, ref] of refsMap.current) {
      try {
        await ref.current?.pauseAsync();
      } catch {
        // Best-effort
      }
    }
  }, []);

  // ── Resume the active video (if any) ───────────────────────────────────────

  const resumeActive = useCallback(async () => {
    if (!focusedRef.current || !foregroundRef.current) return;
    eligibleRef.current = true;
    setPlaybackEligible(true);
    const id = activeIdRef.current;
    if (!id || !autoplayRef.current) return;
    const ref = refsMap.current.get(id);
    try {
      await ref?.current?.playAsync();
    } catch {
      // Best-effort
    }
  }, []);

  // ── Tab focus / blur ────────────────────────────────────────────────────────

  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      resumeActive();
      return () => {
        focusedRef.current = false;
        pauseAll();
      };
    }, [pauseAll, resumeActive]),
  );
  useEffect(() => { if (!onScreen && focusedRef.current) { focusedRef.current = false; pauseAll(); } }, [onScreen, pauseAll]); // left while it was drawn for the first time: useFocusEffect listens one draw later and then says nothing
  // ── AppState: pause when app goes to background ────────────────────────────

  useEffect(() => {
    const handleAppState = (next: AppStateStatus) => {
      foregroundRef.current = next === 'active';
      if (next === 'background' || next === 'inactive') {
        pauseAll();
      } else if (next === 'active' && focusedRef.current) {
        resumeActive();
      }
    };

    const sub = AppState.addEventListener('change', handleAppState);
    return () => sub.remove();
  }, [pauseAll, resumeActive]);

  // ── MEDIA_PAUSE_ALL event ──────────────────────────────────────────────────

  useEffect(() => {
    const unsub = mediaEvents.on('MEDIA_PAUSE_ALL', pauseAll);
    return unsub;
  }, [pauseAll]);

  // ── Public API ──────────────────────────────────────────────────────────────

  const registerRef = useCallback((id: string, ref: VideoRef) => {
    refsMap.current.set(id, ref);
  }, []);

  const unregisterRef = useCallback((id: string) => {
    refsMap.current.delete(id);
  }, []);

  const setActiveId = useCallback(
    async (id: string | null) => {
      if (activeIdRef.current === id) return;

      // Pause the previous active item.
      const prevId = activeIdRef.current;
      activeIdRef.current = id;
      if (prevId) {
        const prevRef = refsMap.current.get(prevId);
        try {
          await prevRef?.current?.pauseAsync();
        } catch {
          // Best-effort
        }
      }

      if (activeIdRef.current !== id) return;

      // Play the new active item (only if the screen is focused).
      if (id && focusedRef.current && foregroundRef.current && eligibleRef.current && autoplayRef.current) {
        const ref = refsMap.current.get(id);
        try {
          await ref?.current?.playAsync();
        } catch {
          // Best-effort
        }
      }
    },
    [],
  );

  return { playbackEligible, registerRef, unregisterRef, setActiveId };
}
