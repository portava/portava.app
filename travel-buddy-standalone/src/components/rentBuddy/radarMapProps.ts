import type { ReactNode } from 'react';
import type { Point } from './radarGeometry.ts';

export interface RadarMapProps {
  centre: Point;
  /** From planRadar, so that the streets match the rings. */
  zoom: number;
  width: number;
  height: number;
  /** Lies over the map and under its credit. */
  children?: ReactNode;
}
