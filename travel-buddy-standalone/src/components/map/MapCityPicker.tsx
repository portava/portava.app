/**
 * The city field of the full map. The map's own search knows places, events and people; its city rows carry no position,
 * so nobody could go to a city there. This is the picker that Discover's city bar uses. The choice only moves the map: it
 * is not stored as where the person is.
 */
import React from 'react';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';
import { GEO_FIELD_IDS } from '../../platform/input-assistance/geographic/geoFields.ts';
import type { Place } from '../../lib/location/placeTypes.ts';

/** Where the map goes for a choice; null when the provider gave no position. */
export function viewOf({ lat, lng, type }: Pick<Place, 'lat' | 'lng' | 'type'>) {
  if (lat === null || lng === null || !(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return null;
  return { center: [lng, lat] as [number, number], zoom: type === 'country' ? 4 : 11, duration: 700 };
}

export function MapCityPicker({ visible, onPick, onClose }: {
  visible: boolean; onPick: (place: Place, view: ReturnType<typeof viewOf>) => void; onClose: () => void;
}) {
  // The picker also dismisses itself after a selection. Notify the map once, before moving it.
  const closed = React.useRef(false);
  React.useLayoutEffect(() => {
    if (visible) closed.current = false;
  }, [visible]);
  const closeOnce = React.useCallback(() => {
    if (!visible || closed.current) return false;
    closed.current = true;
    onClose();
    return true;
  }, [visible, onClose]);

  return (
    <GlobalPlacePicker
      visible={visible}
      title="Go to a city"
      placeholder="City, island or region…"
      allowGPS={false}
      usedFor="map_city"
      assistContext="city_picker"
      assistFieldId={GEO_FIELD_IDS.cityPicker}
      sessionContext={{ surface: 'map_city' }}
      onSelect={(place) => { if (closeOnce()) onPick(place, viewOf(place)); }}
      onClose={closeOnce}
    />
  );
}
