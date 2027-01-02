/**
 * GemMapPreview.web.tsx — honest web fallback for the gem detail map preview.
 *
 * MapLibre React Native is native-only. Metro picks THIS file on web so the
 * native GemMapPreview.tsx is never compiled there.
 *
 * Privacy placeholders (protected / missing coords) are rendered as-is on web
 * because they contain no map at all. Gems with safe coordinates get a
 * "Map available on mobile" notice — no fake interactive map.
 *
 * Props match GemMapPreview.tsx exactly so the page can import without platform guards.
 */
import React from 'react';
import { Lock, MapPin, Map as MapIcon } from 'lucide-react-native';
import { SpotNote } from '../gems/SpotNote.tsx';

export interface GemMapPreviewProps {
  lat: number | null;
  lng: number | null;
  coordsPrecision: 'exact' | 'approximate' | 'hidden';
  locationLabel?: string | null;
}

export function GemMapPreview({ lat, lng, coordsPrecision, locationLabel }: GemMapPreviewProps) {
  if (coordsPrecision === 'hidden') {
    return <SpotNote icon={Lock} title="Location protected" body="This hidden gem's exact location is hidden until it is approved or shared by the host." />;
  }

  if (lat == null || lng == null) {
    return <SpotNote icon={MapIcon} title="Map unavailable" body="We don't have enough location data for this gem yet." />;
  }

  return (
    <SpotNote icon={MapPin} label={locationLabel} title="Map preview on mobile"
      body={coordsPrecision === 'approximate'
        ? 'Open Rumazi on your phone to see the approximate area on the map.'
        : 'Open Rumazi on your phone to see this gem on the map.'} />
  );
}
