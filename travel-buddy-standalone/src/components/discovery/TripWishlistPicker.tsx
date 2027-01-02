/**
 * TripWishlistPicker
 *
 * Bottom-sheet modal that lets the user pick one of their trips to add any
 * bookmarkable place to (Discovery places, Hidden Gems, Pulse posts, Compass
 * recommendations, etc.).  Calls toggleSave(bookmark, tripId) from
 * discoveryBookmarks so the trip-scoped wishlist list and its category-filter
 * key are kept in sync.
 *
 * On open the picker reads discoveryBookmarks.getSavedListIds() for every id the
 * place can have in a list (lib/tripPlaceId.ts) to pre-populate which trips
 * already contain the place. Those tickets say "Already saved" and tapping
 * them removes the place (full toggle).
 *
 * Accepts an AddToTripPayload — a minimal, privacy-safe representation that
 * works for all source types.  Callers are responsible for omitting exact
 * lat/lng for protected or approximate-location sources.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Pressable,
  FlatList,
  StyleSheet,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import { currentDiscoveryScope, onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts'; import { closeThenNavigate } from '../../lib/deferredNavigate.ts';
import { Luggage, WifiOff } from 'lucide-react-native';
import { listMyTrips, type TripRow } from '../../services/trips.ts';
import {
  toggleSave,
  getSavedListIds,
  type BookmarkedPlace,
} from '../../services/discoveryBookmarks.ts'; import { applyTripSaveToggle } from '../../features/trips/savedPlaces/tripSavedPlacesSync.ts'; // WP-10: the trip's shared list
import { SheetEnd, SheetHandle, SheetHeader, SheetMessage, SheetSkeleton, sheetLook } from '../ui/SheetParts.tsx';
import { SheetTicket } from '../ui/SheetTicket.tsx';
import { tripPlaceIds } from '../../lib/tripPlaceId.ts';

// ── Shared payload type ────────────────────────────────────────────────────────

/**
 * Minimal, source-agnostic representation of a place that can be saved to a
 * trip wishlist.  All callers must map their domain type to this shape before
 * opening the picker.
 *
 * Privacy rule: callers MUST set lat/lng to null for any source whose
 * coordinates are protected or approximate (e.g. hidden gems with
 * coordsPrecision !== 'exact', delayed-location Pulse posts).
 */
export interface AddToTripPayload {
  /** Stable unique identifier for the place (OSM ID, DB UUID, or stable slug). */
  id: string;
  /** Display name shown in the picker header and persisted in place_data. */
  name: string;
  /** Primary category label (food, hidden_gem, activity, …). */
  category: string;
  /** Subtype label, if available. */
  type?: string | null;
  /** Human-readable location string (address or "Neighbourhood, City, Country"). */
  address?: string | null;
  /** Exact latitude — set to null when coordinates are private or approximate. */
  lat?: number | null;
  /** Exact longitude — set to null when coordinates are private or approximate. */
  lng?: number | null;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function payloadToBookmark(p: AddToTripPayload, id: string): BookmarkedPlace {
  return {
    id,
    name:     p.name,
    category: p.category,
    type:     p.type ?? null,
    address:  p.address ?? null,
    savedAt:  Date.now(),
    lat:      p.lat,
    lng:      p.lng,
  };
}

/** For each id the place can have, the lists that hold it under that id. */
function savedUnder(placeId: string) {
  return Promise.all(tripPlaceIds(placeId).map(async (id) => ({ id, lists: await getSavedListIds(id) })));
}

// ── Component ──────────────────────────────────────────────────────────────────

interface TripWishlistPickerProps {
  place: AddToTripPayload | null;
  visible: boolean;
  onClose: () => void;
  /** Called after a successful save with the trip that received the place. */
  onSaved?: (trip: TripRow) => void;
  /**
   * Called when a save was ATTEMPTED and failed.
   *
   * The failure was already visible to the user (the row shows an error chip)
   * and invisible to everything else. §44's `action_completed` carries an `ok`
   * flag, and a caller that can only ever learn about successes would report
   * `ok: true` forever — a metric that is green because it cannot be anything
   * else. This is the other arm.
   */
  onSaveFailed?: (trip: TripRow) => void;
}

export function TripWishlistPicker({
  place,
  visible,
  onClose,
  onSaved,
  onSaveFailed,
}: TripWishlistPickerProps) {
  const payload = place;
  const [trips, setTrips]         = useState<TripRow[]>([]);
  const [loading, setLoading]     = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving]       = useState<string | null>(null);
  const [savedIds, setSavedIds]   = useState<Set<string>>(new Set());
  const [errorIds, setErrorIds]   = useState<Set<string>>(new Set()); const { card, read, openFor, account } = usePickerCard(() => { setSavedIds(new Set()); setSaving(null); }, () => setTrips([]));

  const load = useCallback(() => {
    if (!payload) return; openFor(payload.id); const ticket = ++read.current;
    setLoading(true);
    setLoadError(false);
    Promise.all([listMyTrips(), savedUnder(payload.id)])
      .then(([rows, alreadySaved]) => { if (ticket !== read.current) return;
        setTrips(rows);
        setSavedIds(new Set(alreadySaved.flatMap(({ lists }) => [...lists])));
        setLoading(false);
      })
      .catch(() => { if (ticket === read.current) { setLoadError(true); setLoading(false); } });
  }, [payload, account, openFor, read]);

  useEffect(() => {
    if (visible) {
      // Do NOT reset savedIds here — keep the last-known state so the picker
      // shows correct chips while the reload is in flight instead of flashing
      // all rows as unsaved. savedIds is updated once load() resolves.
      setErrorIds(new Set());
      load();
    }
  }, [visible, load]);

  const handlePick = useCallback(async (trip: TripRow) => {
    if (!payload || saving) return; const ticket = card.current, viewer = currentDiscoveryScope().viewer;
    setSaving(trip.id);
    setErrorIds((prev) => {
      const next = new Set(prev);
      next.delete(trip.id);
      return next;
    });
    try {
      const switched = () => viewer !== undefined && viewer !== currentDiscoveryScope().viewer;
      const [id, ...formerIds] = tripPlaceIds(payload.id);
      // An entry under a former id is this place too: the tap removes it, and does not add a second one.
      const held = formerIds.length ? (await savedUnder(payload.id)).filter(({ lists }) => lists.has(trip.id)).map((entry) => entry.id) : [];
      let nowSaved = false;
      for (const entryId of held.length ? held : [id]) {
        if (switched()) return;
        const bookmark = payloadToBookmark(payload, entryId);
        const { added } = await toggleSave(bookmark, trip.id);
        if (switched()) return; // the second write would go out as somebody else
        const shared = await applyTripSaveToggle(trip.id, bookmark, added);
        if (shared.state === 'failed') throw new Error(shared.detail); // an unsave the trip list refused was rolled back on the device
        nowSaved = added;
      }
      if (ticket === card.current) setSavedIds((prev) => {
        const next = new Set(prev);
        if (nowSaved) {
          next.add(trip.id);
        } else {
          next.delete(trip.id);
        }
        return next;
      });
      if (nowSaved) {
        onSaved?.(trip);
      }
    } catch {
      if (ticket === card.current) setErrorIds((prev) => new Set(prev).add(trip.id));
      onSaveFailed?.(trip);
    } finally {
      if (ticket === card.current) setSaving(null);
    }
  }, [payload, saving, onSaved, onSaveFailed, card]);

  const renderTrip = ({ item }: { item: TripRow }) => {
    const isSaved  = savedIds.has(item.id);
    const isBusy   = saving === item.id;
    const hasError = errorIds.has(item.id);

    return (
      <SheetTicket
        title={item.title}
        sub={`${item.destinationCity}${item.destinationCountry ? `, ${item.destinationCountry}` : ''}`}
        state={isSaved ? 'done' : hasError ? 'retry' : 'add'}
        note={isSaved ? 'Already saved' : null}
        failure={hasError ? RETRY_NOTE : null}
        accessibilityLabel={[item.title, item.destinationCity, item.destinationCountry, hasError && RETRY_NOTE, isSaved && 'Already saved'].filter(Boolean).join(', ')} accessibilityState={{ selected: Boolean(isSaved), busy: isBusy }}
        busy={isBusy}
        onPress={() => handlePick(item)}
        disabled={isBusy}
      />
    );
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={onClose} />

      <View style={[sheetLook.page, sheetLook.pageAtFoot, styles.sheet]}>
        <SheetHandle />
        <SheetHeader title="Save to Trip" subtitle={payload?.name} onClose={onClose} closeLabel="Close Save to Trip" />

        {/* Body */}
        {loading ? (
          <SheetSkeleton rows={3} round={false} face={64} label="Loading your trips" />
        ) : loadError ? (
          <SheetMessage icon={WifiOff} failed title="Couldn't load trips" action={{ label: 'Try again', onPress: load }} />
        ) : trips.length === 0 ? (
          <SheetMessage
            icon={Luggage}
            title="No trips yet"
            text="Create a trip first, then save places to its wishlist."
            // BUG CC/CD fix: close first, then navigate after the sheet
            // animation finishes to avoid the back-button-dead race.
            action={{ label: 'Create a trip', onPress: () => closeThenNavigate(onClose, '/trip/new') }}
          />
        ) : (
          <FlatList
            data={trips}
            keyExtractor={(item) => item.id}
            renderItem={renderTrip}
            style={styles.list}
            showsVerticalScrollIndicator={false}
          />
        )}
        <SheetEnd />
      </View>
    </Modal>
  );
}

const RETRY_NOTE = "Couldn't save. Tap to try again.";

const styles = StyleSheet.create({
  sheet: { maxHeight: '80%' },
  list: { flexGrow: 0, flexShrink: 1 },
});

export default TripWishlistPicker;

/**
 * `card` numbers one place for one account. A save started under an earlier card
 * may finish, but it no longer describes the rows on screen. `read` numbers list
 * loads, so a re-render for the same place replaces the read and keeps the save.
 */
function usePickerCard(onRetire: () => void, onAccountChange: () => void) {
  const card = useRef(0);
  const read = useRef(0);
  const shownFor = useRef<string | null>(null);
  const [account, setAccount] = useState(0);
  const callbacks = useRef({ onRetire, onAccountChange });
  useEffect(() => { callbacks.current = { onRetire, onAccountChange }; });
  const retire = useCallback(() => { card.current++; read.current++; callbacks.current.onRetire(); }, []);
  const openFor = useCallback((id: string) => {
    if (shownFor.current === id) return;
    shownFor.current = id;
    retire();
  }, [retire]);
  useEffect(() => {
    let viewer = currentDiscoveryScope().viewer;
    return onDiscoveryScopeChange(() => {
      const next = currentDiscoveryScope().viewer;
      // The first request of a cold start only names the traveler already here.
      const changed = viewer !== undefined && viewer !== next;
      viewer = next;
      if (!changed) return;
      retire();
      callbacks.current.onAccountChange();
      setAccount((n) => n + 1);
    });
  }, [retire]);
  return { card, read, openFor, account };
}
