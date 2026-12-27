/**
 * Choosing the area to protect on the full map: which point is under the dot, whether it can be saved, and the save.
 *
 * Only a point where the map came to rest counts, never the place where the page expects it to open. A question that is
 * open belongs to the point it was asked about: when the map moved meanwhile, it is asked again. A save that is on its
 * way belongs to the account, the category and the page that asked. Its answer is told whatever the map did meanwhile,
 * because nobody may believe that an area is protected when it is not.
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { returnToPreviousScreen } from '../components/ui/RouteBackButton.tsx';
import { saveProtectedPlace, type ProtectedCategory } from '../services/mapPrivacy.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope, viewerKeyForUser } from '../services/discoveryViewerScope.ts';

type MapView = { zoom: number; center: { lat: number; lng: number } };
/** What is missing before the point can be saved: a map that came to rest, that it rests again, or a closer look. */
export type ProtectNeeds = 'map' | 'rest' | 'zoom' | null;
/** From here on the 1.5 km circle can still be told from the town. */
const NEAR_ZOOM = 10;

export function useProtectArea({ category, userId, inFront }: {
  category: ProtectedCategory | null;
  userId: string | null;
  /** Whether this page is the one that is seen. */
  inFront: boolean;
}) {
  const [settled, setSettled] = useState<MapView | null>(null);
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const moves = useRef(0);
  const asker = useRef(0);
  const front = useRef(inFront);
  useLayoutEffect(() => { front.current = inFront; }, [inFront]);
  useLayoutEffect(() => () => { asker.current++; }, [category, userId]);

  /** The map leaves the point it stood on. */
  const unsettle = useCallback(() => { moves.current++; setMoving(true); }, []);
  /** The map says where it is; `opening`: only where it is expected to open. False when that is no point on earth. */
  const settle = useCallback((at: MapView, opening: boolean) => {
    if (!Number.isFinite(at.center.lat) || !Number.isFinite(at.center.lng) || Math.abs(at.center.lat) > 90 || Math.abs(at.center.lng) > 180) {
      unsettle();
      return false;
    }
    if (opening) return true;
    moves.current++;
    setSettled(at);
    setMoving(false);
    return true;
  }, [unsettle]);

  const needs: ProtectNeeds = !settled ? 'map' : moving ? 'rest' : settled.zoom < NEAR_ZOOM ? 'zoom' : null;

  const confirm = () => {
    if (needs || !settled || !inFront || !category || !userId || saving.current) return;
    const owner = currentDiscoveryScope();
    if (owner.viewer !== viewerKeyForUser(userId)) return;
    const point = { lat: settled.center.lat, lng: settled.center.lng };
    const move = moves.current, asked = asker.current;
    const stillAsks = () => asked === asker.current && isCurrentDiscoveryScope(owner);
    const save = () => {
      if (!stillAsks() || saving.current) return;
      if (move !== moves.current) {
        Alert.alert('The map has moved', 'Nothing was saved. Check what is under the dot now, and protect it again.');
        return;
      }
      saving.current = true;
      setBusy(true);
      void saveProtectedPlace(category, point)
        .then(() => {
          if (!stillAsks()) return;
          if (front.current) returnToPreviousScreen('/(tabs)/discovery');
          else Alert.alert('Area protected', `Your ${category} area is protected now.`); // going back would close the page in front
        })
        .catch(() => { if (stillAsks()) Alert.alert('Protection not confirmed', 'Please try again.'); })
        .finally(() => { saving.current = false; setBusy(false); });
    };
    Alert.alert('Protect this area?', 'Only the rounded map center and protective radius will be stored. No address is saved.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Protect', onPress: save },
    ]);
  };

  return { needs, busy, settle, unsettle, confirm };
}
