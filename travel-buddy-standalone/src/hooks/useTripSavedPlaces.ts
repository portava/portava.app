/**
 * useTripSavedPlaces — trip-scoped wrapper around the discoveryBookmarks store.
 *
 * Exposes the full saved-places list and a `toggle` function that passes the
 * trip's id as the `listId` to `toggleSave`. This ensures that when the last
 * place is removed the category-filter key scoped to THIS trip is cleared,
 * rather than the default global key.
 *
 * Usage:
 *   const { places, toggle, remove, loading, refresh } = useTripSavedPlaces(tripId);
 *   // In the map view:
 *   <SavedPlacesMapView places={places} listId={tripId} onPlanRoute={...} />
 *   // Optimistic single-item remove (X button):
 *   await remove(place); // throws 'remove_failed' on storage error
 *   // Full toggle:
 *   await toggle(place); // clears categoryStorageKey(tripId) when list empties
 *
 * WP-10 (census-trips §77): the list is the TRIP's, not the device's. When
 * signed in, each load merges this device's saves for the trip into
 * /api/trips/:id/saved-places by decision WP10-D1 (features/trips/savedPlaces/
 * tripSavedPlacesSync.ts: pending until acknowledged, union only, never a
 * lost save) and shows the crew's list. `syncLabel` says when what is shown
 * is less than that: "this device only" when the trip's list could not be
 * read, "N waiting to sync" while saves are pending. Signed out or not
 * configured, the device list is used exactly as before.
 */
import { useCallback, useRef, useState } from 'react'; import { errorCopy } from '../lib/errorCopy.ts';
import { useFocusEffect } from 'expo-router';
import {
  listSaved,
  listLocalSaved,
  toggleSave,
  removeSavedFromList,
  clearAllSaved,
  type BookmarkedPlace,
} from '../services/discoveryBookmarks.ts';
import {
  syncTripSavedPlaces,
  removeTripSavedPlace,
  applyTripSaveToggle, beginRemoval, forgetRemoved, heldIds, idsOfPlace, isCrewSave, isDeleted, removalSince, removalsSoFar, savesLeftAfterRemoval,
  type TripSavedPlace,
  type TripSavesSync,
} from '../features/trips/savedPlaces/tripSavedPlacesSync.ts'; import { groupByTripPlace } from '../lib/tripPlaceId.ts'; import { tr } from '../i18n/index.ts';

export interface UseTripSavedPlacesResult {
  places: BookmarkedPlace[];
  loading: boolean;
  /** Non-null when the saved-places read FAILED. `places: []` alone means the
   *  list is empty; it may not be used to mean the read did not answer. */
  error: string | null;
  toggle: (place: BookmarkedPlace) => Promise<boolean>;
  refresh: () => void;
  /** Optimistically removes a single place from the list immediately.
   *  Rolls back and rethrows as 'remove_failed' if removeSaved fails,
   *  so the caller can show an error to the user. Does nothing while `isRemoving`. */
  remove: (place: BookmarkedPlace) => Promise<void>; /** True while a removal of this place, by any line of it, is running. */ isRemoving: (place: BookmarkedPlace) => boolean;
  /** Optimistically clears all places this member saved for the trip. Rolls back and throws
   *  if the storage call fails so the caller can surface an error to the user. */
  clearAll: () => Promise<void>;
  /** Null when the list shown is the trip's, complete. Otherwise what it is short of, in words. */
  syncLabel: string | null;
}

function isTripSave(p: BookmarkedPlace): p is TripSavedPlace {
  return typeof (p as TripSavedPlace).mine === 'boolean';
}

const entryOf = (p: BookmarkedPlace): string | null => (p as TripSavedPlace).entryId ?? null;

/** Whether this line is the save that was removed. One without a row is the device's own copy: what is shown when the trip's list cannot be read. */
const isSave = (p: BookmarkedPlace, removed: BookmarkedPlace): boolean =>
  (entryOf(p) ? p.id === removed.id && entryOf(p) === entryOf(removed) : heldIds(p).every((id) => heldIds(removed).includes(id)));

/** The list once these saves are gone, and every other that was deleted from here. A crewmate's save of the same place is theirs, so it stays. */
const without = (list: readonly BookmarkedPlace[], removed: readonly BookmarkedPlace[]): BookmarkedPlace[] =>
  list.flatMap((p) => (isDeleted(p) || removed.some((r) => isSave(p, r)) ? without(savesLeftAfterRemoval(p), removed) : [p]));

export function useTripSavedPlaces(tripId: string): UseTripSavedPlacesResult {
  const [places, setPlaces] = useState<BookmarkedPlace[]>([]);
  const [loading, setLoading] = useState(true);
  // `places: []` with `loading: false` is what every consumer renders as "you
  // have not saved anything on this trip". The catch below used to produce
  // exactly that state from a storage read that failed, so a user whose saved
  // places could not be read was told they had none. `error` is the third
  // state, and it is distinct from both.
  const [error, setError] = useState<string | null>(null);

  const [syncLabel, setSyncLabel] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    // What is removed from here on can still be in the lists that are read now.
    const readAt = removalsSoFar();
    // Read the device's own copy FIRST: listSaved() replaces it with the
    // wishlist server's list, which does not carry a trip save that is still
    // pending (WP10-D1 rule 1).
    listLocalSaved(tripId)
      .catch(() => [] as BookmarkedPlace[])
      .then(async (deviceOnly) => {
        const all = await listSaved(tripId);
        const byId = new Map<string, BookmarkedPlace>();
        for (const p of [...deviceOnly, ...all]) byId.set(p.id, p);
        const sync: TripSavesSync = await syncTripSavedPlaces(tripId, [...byId.values()], readAt)
          .catch((e: any) => ({ state: 'unavailable', detail: String(e?.message ?? 'sync failed') }) as TripSavesSync);
        if (sync.state === 'ok') {
          setPlaces(without(sync.places, []));
          setSyncLabel(sync.pending > 0 ? tr('trips.waitingToSync', { count: sync.pending }) : null);
        } else {
          setPlaces(oneLinePerPlace(all.filter((p) => removalSince(readAt, tripId, p.id) !== 'ended')));
          setSyncLabel(sync.state === 'unavailable' ? tr('trips.thisDeviceOnly') : null);
        }
        setLoading(false);
      })
      .catch((e: any) => {
        setPlaces([]);
        setError(errorCopy(e, tr('trips.couldntLoadSavedPlaces')));
        setLoading(false);
      });
  }, [tripId]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const toggle = useCallback(
    async (place: BookmarkedPlace): Promise<boolean> => {
      // Pass tripId as the listId so that when the last saved place is removed,
      // categoryStorageKey(tripId) is cleared instead of the default 'global' key.
      const { added: nowSaved } = await toggleSave(place, tripId);
      // Carry it to the trip's list; a save that cannot reach it stays pending.
      await applyTripSaveToggle(tripId, place, nowSaved);
      // Refresh the list so the UI reflects the new state.
      load();
      return nowSaved;
    },
    [tripId, load],
  );

  // The places whose removal is running. The line of one may by then stand for a crewmate's
  // save, which a second tap was not about. A ref, not state: that tap can come before a render.
  const removing = useRef(new Set<string>());
  const isRemoving = useCallback((place: BookmarkedPlace) => idsOfPlace(place).some((id) => removing.current.has(id)), []);
  /** Names these removals, to this page and to a sync that still has the places in hand. Call what it returns when they are over. */
  const begin = useCallback((saves: readonly BookmarkedPlace[]) => {
    const ids = saves.flatMap(idsOfPlace), end = beginRemoval(tripId, saves.filter((p) => !isCrewSave(p)).flatMap(idsOfPlace));
    for (const id of ids) removing.current.add(id);
    return (done: boolean) => { end(done); for (const id of ids) removing.current.delete(id); };
  }, [tripId]);

  const remove = useCallback(async (place: BookmarkedPlace): Promise<void> => {
    if (isRemoving(place)) return;
    const settled = begin([place]);
    const snapshot = places;
    // Optimistic: drop the place from the list immediately so the UI responds
    // before the storage write completes. A crewmate's save of the same place
    // stays, also when this removal was asked for before it took the line.
    setPlaces((now) => without(now, [place]));
    try {
      // removeSavedFromList reads/writes directly (no silent-catch helpers) so
      // any AsyncStorage failure propagates here and triggers the rollback.
      // It is also scoped to tripId so it leaves the same place intact in other
      // trip lists (unlike the global removeSaved).
      // A save on the trip's list is removed THERE first (own, or any as the
      // owner); the server's refusal rolls back like a storage failure.
      if (isTripSave(place) && place.entryId) {
        const w = await removeTripSavedPlace(tripId, place);
        if (w.state !== 'done') throw new Error(w.state === 'refused' ? w.reason : w.detail);
      }
      for (const id of heldIds(place)) await removeSavedFromList(id, tripId);
      await forgetRemoved(tripId, [place]);
      // The page may have read the list again meanwhile, and shown the place as it was.
      settled(true); setPlaces((now) => without(now, [place]));
    } catch {
      // Rollback so the item reappears and the caller can surface an error. A list read meanwhile that has it is the newer one.
      settled(false); setPlaces((now) => (now.some((p) => isSave(p, place)) ? [...now] : snapshot));
      throw new Error('remove_failed');
    }
  }, [places, tripId, isRemoving, begin]);

  const clearAll = useCallback(async (): Promise<void> => {
    // This member's saves on the trip's list go too; a crewmate's are theirs.
    const snapshot = places, own = places.filter((p) => !isCrewSave(p));
    const settled = begin(own);
    // Optimistic: take them away immediately so the UI responds instantly.
    setPlaces((now) => without(now, own));
    try {
      for (const p of own) {
        if (isTripSave(p) && (await removeTripSavedPlace(tripId, p)).state !== 'done') throw new Error('clear_failed');
      }
      await clearAllSaved(tripId);
      await forgetRemoved(tripId, own);
      settled(true); setPlaces((now) => without(now, own)); // As above: a list read meanwhile.
    } catch {
      // Rollback so the caller can surface an error. What did go stays away.
      settled(false); setPlaces((now) => without(now.some((p) => own.some((o) => isSave(p, o))) ? now : snapshot, []));
      throw new Error('clear_failed');
    }
  }, [places, tripId, begin]);

  return { places, loading, error, toggle, remove, isRemoving, refresh: load, clearAll, syncLabel };
}

/** The device's own list with one line per place; the line knows every id the device holds the place under. */
function oneLinePerPlace(saved: readonly BookmarkedPlace[]): BookmarkedPlace[] {
  return groupByTripPlace(saved).map((copies) =>
    copies.length > 1 ? { ...copies[0]!, heldIds: copies.map((p) => p.id) } : copies[0]!);
}
