/**
 * Where the person is right now, while the full-screen map is open, and whether the map keeps to them.
 *
 * One of these lives in each MapStoreProvider, so only the full-screen map has one, and it goes with the
 * account and the page. It stays out of the store's own state on purpose: a new position each second
 * would draw the whole map screen again. Only what reads it with `useMapLive` is drawn again.
 *
 * Nothing here asks for a position (`useMapLiveSource` does), and nothing is stored or sent.
 */
import { useSyncExternalStore } from 'react';
import type { CameraRef } from '@maplibre/maplibre-react-native';

export interface LiveFix {
  lat: number;
  lng: number;
  /** The way the person moves, in degrees from north. Null while they stand still or it is not known. */
  course: number | null;
}

export interface LiveState {
  fix: LiveFix | null;
  /** Set by "centre on me"; ended by a hand on the map and by anything that sends the map elsewhere. */
  following: boolean;
  /** How far the map is turned. A marker does not turn with the map, so its arrow has to. */
  bearing: number;
}

export interface MapLive {
  get: () => LiveState;
  subscribe: (changed: () => void) => () => void;
  setFix: (fix: LiveFix | null) => void;
  setBearing: (bearing: number) => void;
  /** Keep to the person. `settleMs`: how long the move that brings the map to them takes. */
  follow: (settleMs: number) => void;
  unfollow: () => void;
  /** Another move of the camera needs this long; a step after the person would cut it off half way. */
  hold: (ms: number) => void;
  heldFor: () => number;
  /** Whether "centre on me" already went to this place itself. */
  isReached: (lat: number, lng: number) => boolean;
  /**
   * Whether the screen may go to the nearest pin by itself: once for each pin, and not while the map keeps
   * to the person. The screen asks again whenever its list is made anew, also after a drag.
   */
  mayGoToPin: (id: string) => boolean;
}

const NOTHING: LiveState = { fix: null, following: false, bearing: 0 };

export function createMapLive(): MapLive {
  let state = NOTHING;
  let heldUntil = 0;
  let reached: LiveFix | null = null;
  let lastPin: string | null = null;
  const listeners = new Set<() => void>();
  const set = (next: Partial<LiveState>) => {
    state = { ...state, ...next };
    for (const changed of [...listeners]) changed();
  };
  const hold = (ms: number) => { heldUntil = Date.now() + ms; };
  return {
    get: () => state,
    subscribe: (changed) => { listeners.add(changed); return () => { listeners.delete(changed); }; },
    setFix: (fix) => { if (fix || state.fix) set({ fix }); },
    setBearing: (bearing) => { if (bearing !== state.bearing) set({ bearing }); },
    follow: (settleMs) => { hold(settleMs); reached = state.fix; if (!state.following) set({ following: true }); },
    unfollow: () => { if (state.following) set({ following: false }); },
    hold,
    heldFor: () => Math.max(0, heldUntil - Date.now()),
    isReached: (lat, lng) => reached !== null && reached.lat === lat && reached.lng === lng,
    mayGoToPin: (id) => {
      const isNew = id !== lastPin;
      lastPin = id;
      return isNew && !state.following;
    },
  };
}

const noSubscription = () => () => {};
const nothing = () => NOTHING;

/** What the full-screen map knows now; nothing on a map that has no live position. */
export function useMapLive(live: MapLive | null): LiveState {
  const get = live?.get ?? nothing;
  return useSyncExternalStore(live?.subscribe ?? noSubscription, get, get);
}

/**
 * The camera as the rest of the map screen gets it: a move to another place ends the following, or the
 * next position would pull the map back from a card, a search or a deep link. Zooming and turning do not.
 */
export function cameraThatEndsFollowing(camera: CameraRef, live: MapLive): CameraRef {
  return {
    jumpTo: (options) => { live.unfollow(); camera.jumpTo(options); },
    easeTo: (options) => { live.unfollow(); camera.easeTo(options); },
    flyTo: (options) => { live.unfollow(); camera.flyTo(options); },
    fitBounds: (bounds, options) => { live.unfollow(); camera.fitBounds(bounds, options); },
    zoomTo: (zoom, options) => { live.hold(options?.duration ?? 500); camera.zoomTo(zoom, options); },
    setStop: (stop) => {
      if ('center' in stop || 'bounds' in stop) live.unfollow();
      else live.hold(stop.duration ?? 500);
      return camera.setStop(stop);
    },
  };
}
