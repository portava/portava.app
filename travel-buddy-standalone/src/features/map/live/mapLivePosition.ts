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
  /**
   * Keep to the person. `settleMs`: how long the move that brings the map to them takes. `firstZoom`: how
   * close the first step after them goes, when it is not known yet where they are.
   */
  follow: (settleMs: number, firstZoom?: number) => void;
  /** That zoom, once. */
  takeFirstZoom: () => number | undefined;
  unfollow: () => void;
  /** A hand, or a move of the screen, puts the map somewhere: that ends the following. */
  place: () => void;
  /** A button changed how close the map is, or how it is turned. That is a choice too, but following goes on. */
  adjust: () => void;
  /** Another move of the camera needs this long; a step after the person would cut it off half way. */
  hold: (ms: number) => void;
  heldFor: () => number;
  /** Whether "centre on me" already went to this place itself. */
  isReached: (lat: number, lng: number) => boolean;
  /**
   * Whether the screen may go to the nearest pin by itself. It asks each time it is drawn. It may until a
   * hand, a link or a button has put the map somewhere, once for each pin; and again for a new search or
   * another mode. `source` is what the pins come from: the list a search found, or else the mode. Closing
   * a search brings the pins of the mode back and is no reason to move.
   */
  mayGoToPin: (id: string, source: unknown) => boolean;
  /** What a search found is shown without going there: the traveler has asked for another place meanwhile. */
  stayFor: (search: object) => void;
}

/** Somebody who tapped "centre on me" this long ago does something else by now. */
export const WISH_LASTS_MS = 30_000;

const NOTHING: LiveState = { fix: null, following: false, bearing: 0 };

export function createMapLive(): MapLive {
  let state = NOTHING;
  let heldUntil = 0;
  let reached: LiveFix | null = null;
  let lastPin: string | null = null;
  let lastSearch: unknown = null;
  let lastMode: unknown;
  /** Somebody or something put the map where it is, other than the step to the nearest pin. */
  let placed = false;
  let goingToPin = false;
  let inSearch = false;
  let firstZoom: number | undefined;
  /** When somebody asked for a position that is not there yet. */
  let wishedAt: number | null = null;
  const listeners = new Set<() => void>();
  const set = (next: Partial<LiveState>) => {
    state = { ...state, ...next };
    for (const changed of [...listeners]) changed();
  };
  const unfollow = () => { if (state.following) set({ following: false }); };
  const hold = (ms: number) => { heldUntil = Date.now() + ms; };
  return {
    get: () => state,
    subscribe: (changed) => { listeners.add(changed); return () => { listeners.delete(changed); }; },
    setFix: (fix) => {
      if (!fix && !state.fix) return;
      const tooLate = fix !== null && wishedAt !== null && Date.now() - wishedAt > WISH_LASTS_MS;
      if (fix) wishedAt = null;
      set(tooLate ? { fix, following: false } : { fix });
    },
    setBearing: (bearing) => { if (bearing !== state.bearing) set({ bearing }); },
    follow: (settleMs, zoom) => { hold(settleMs); firstZoom = zoom; wishedAt = zoom === undefined ? null : Date.now(); reached = state.fix; if (!state.following) set({ following: true }); },
    takeFirstZoom: () => { const zoom = firstZoom; firstZoom = undefined; return zoom; },
    unfollow,
    place: () => {
      if (!goingToPin) placed = true;
      goingToPin = false;
      unfollow();
    },
    adjust: () => { placed = true; },
    hold,
    heldFor: () => Math.max(0, heldUntil - Date.now()),
    isReached: (lat, lng) => reached !== null && reached.lat === lat && reached.lng === lng,
    mayGoToPin: (id, source) => {
      const isSearch = typeof source === 'object' && source !== null;
      const isNew = isSearch ? source !== lastSearch : lastMode !== undefined && source !== lastMode;
      if (inSearch && !isSearch) placed = true; // closed: the map stays with what was found
      inSearch = isSearch;
      const may = isNew || (!placed && id !== lastPin);
      lastPin = id;
      if (isSearch) lastSearch = source;
      else lastMode = source;
      if (may) { placed = false; goingToPin = true; }
      return may;
    },
    stayFor: (search) => { lastSearch = search; inSearch = true; placed = true; },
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
    jumpTo: (options) => { live.place(); camera.jumpTo(options); },
    easeTo: (options) => { live.place(); camera.easeTo(options); },
    flyTo: (options) => { live.place(); camera.flyTo(options); },
    fitBounds: (bounds, options) => { live.place(); camera.fitBounds(bounds, options); },
    zoomTo: (zoom, options) => { live.adjust(); live.takeFirstZoom(); live.hold(options?.duration ?? 500); camera.zoomTo(zoom, options); },
    setStop: (stop) => {
      if ('center' in stop || 'bounds' in stop) live.place();
      else { live.adjust(); live.hold(stop.duration ?? 500); }
      return camera.setStop(stop);
    },
  };
}
