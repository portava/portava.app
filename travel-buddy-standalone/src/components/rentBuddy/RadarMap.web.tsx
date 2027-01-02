/** There is no map engine on the web, so there the rings lie on ink. */
import React from 'react';
import type { RadarMapProps } from './radarMapProps.ts';

export function RadarMap({ children }: RadarMapProps) {
  return <>{children}</>;
}
