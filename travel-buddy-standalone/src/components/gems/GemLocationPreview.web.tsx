/**
 * GemLocationPreview — web fallback for the gem review step.
 *
 * MapLibre native modules are unavailable on web, so this stub renders a
 * simple placeholder instead of the interactive map thumbnail.
 */
import React from 'react';
import { MapPin } from 'lucide-react-native';
import { SpotNote } from './SpotNote.tsx';

export interface GemLocationPreviewProps {
  lat: number;
  lng: number;
}

export function GemLocationPreview({ lat, lng }: GemLocationPreviewProps) {
  return <SpotNote icon={MapPin} title={`${lat.toFixed(5)}, ${lng.toFixed(5)}`} />;
}
