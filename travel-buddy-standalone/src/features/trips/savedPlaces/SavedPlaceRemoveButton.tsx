/**
 * The X on a card of a trip's saved places.
 *
 * A card can stand for a crewmate's save: they alone saved the place, or the
 * member has just removed their own save of it. Removing that one deletes what
 * somebody else saved, which only the trip owner may do, so the X is offered to
 * the owner only and asks first.
 */
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, type StyleProp, type ViewStyle } from 'react-native';
import { X } from 'lucide-react-native';
import { color } from '../../../theme/tokens.ts';
import { showAlert } from '../../../lib/showAlert.ts';
import { forThisAccount } from '../../../services/forThisAccount.ts';
import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import { getTrip } from '../../../services/trips.ts';
import type { BookmarkedPlace } from '../../../services/discoveryBookmarks.ts';
import { isCrewSave } from './tripSavedPlacesSync.ts';

/**
 * Whether this account owns the trip: the trip's own owner, as the server's DELETE decides it,
 * because an owner need not have a row among the members. Read only when a crewmate's save is
 * shown. False until known; a read that failed is made again when the list is next read.
 */
export function useOwnsTripOfCrewSaves(tripId: string, places: readonly BookmarkedPlace[]): boolean {
  'use no memo'; const hasCrewSave = places.some(isCrewSave);
  const [read, setRead] = useState<{ tripId: string; ownerId: string } | null>(null);
  const known = read?.tripId === tripId;
  useEffect(() => {
    if (!hasCrewSave || known) return;
    let current = true;
    getTrip(tripId).then(
      (trip) => { if (current && trip) setRead({ tripId, ownerId: trip.ownerId }); },
      () => { /* not known: no X is offered on a crewmate's save */ },
    );
    return () => { current = false; };
  }, [tripId, hasCrewSave, known, places]);
  return known && currentAccountKey() === `u:${read?.ownerId}`;
}

export function SavedPlaceRemoveButton({ place, isOwner, isRemoving, remove, style }: {
  place: BookmarkedPlace;
  isOwner: boolean;
  isRemoving: (place: BookmarkedPlace) => boolean;
  remove: (place: BookmarkedPlace) => Promise<void>;
  style: StyleProp<ViewStyle>;
}) {
  'use no memo'; const crew = isCrewSave(place);
  if (crew && !isOwner) return null;
  // Also on the card of a crewmate's save that took the line: nothing else can be removed until this removal has ended.
  const busy = isRemoving(place);

  const removeNow = () => {
    remove(place).catch(() => {
      showAlert('Something went wrong', "Couldn't remove this place. Please try again.");
    });
  };
  const onPress = () => {
    // The second of two quick taps: the card may stand for a crewmate's save by now.
    if (isRemoving(place)) return;
    if (!crew) { removeNow(); return; }
    showAlert(
      "Remove a crewmate's save?",
      `A crewmate saved ${place.name} to this trip. If you remove it, their save is deleted.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Remove', style: 'destructive', onPress: forThisAccount(removeNow) },
      ],
    );
  };

  return (
    <Pressable
      testID={`saved-place-remove-${place.id}`}
      style={style}
      hitSlop={{ top: 10, right: 16, bottom: 10, left: 4 }}
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button" accessibilityState={{ disabled: busy, busy }}
      accessibilityLabel={busy ? `Still removing a save of ${place.name}` : crew ? `Remove ${place.name}, saved by a crewmate` : `Remove ${place.name} from saved places`}
    >
      {busy ? <ActivityIndicator size="small" color={color.mute} /> : <X size={13} color={color.mute} />}
    </Pressable>
  );
}
