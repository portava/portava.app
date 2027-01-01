/**
 * Web fallback for SavedPlacesMapView.
 * Metro selects this file on web builds where the MapLibre native module
 * is unavailable. Shows a clear message so the UI doesn't break.
 */
import React from 'react';
import { MapPin } from 'lucide-react-native';
import { EmptyState } from './ui/EmptyState.tsx';
import type { SavedPlacesMapViewProps } from './SavedPlacesMapView';

export function SavedPlacesMapView({ places }: SavedPlacesMapViewProps) {
  return <EmptyState icon={MapPin} title="Map is available on mobile"
    description={`Open Rumazi on your iOS or Android device to see your ${places.length} saved place${places.length === 1 ? '' : 's'} on the map.`} />;
}
