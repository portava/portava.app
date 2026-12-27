/**
 * What a location mode does, in the words of the settings page.
 *
 * "Default" in the rows "Pulse posts" and "Discovery" means: as the mode decides. The server decides it (Discovery:
 * effectiveDiscoveryVisibility, Pulse: effectivePulseVisibility), and its test locationModeSurfaces.test.ts compares the
 * two tables below with those functions. Nothing here decides what anybody sees.
 */
import type { LocationMode, LocationVisibility } from './locationPrefWords.ts';

export const VISIBILITY_LABELS: Record<LocationVisibility, string> = {
  city_only:    'City only',
  neighborhood: 'Neighborhood',
  venue_tagged: 'Venue tagged',
  exact_hidden: 'Exact hidden',
  no_location:  'No location',
};

/** What other travelers see of somebody who chose nothing for Discovery. */
export const DISCOVERY_DEFAULT: Record<LocationMode, { usually: LocationVisibility; duringActivity?: LocationVisibility }> = {
  off:                  { usually: 'no_location' },
  city_only:            { usually: 'city_only' },
  nearby:               { usually: 'neighborhood' },
  live_during_activity: { usually: 'city_only', duringActivity: 'neighborhood' },
  trusted_circle_live:  { usually: 'no_location' },
};

/** What a post says of somebody who chose nothing for Pulse. */
export const PULSE_DEFAULT: Record<LocationMode, LocationVisibility> = {
  off:                  'no_location',
  city_only:            'city_only',
  nearby:               'neighborhood',
  live_during_activity: 'neighborhood',
  trusted_circle_live:  'venue_tagged',
};

export type VisibilityRow = 'pulse' | 'discovery';

/** What "Default" does in this mode. */
export function defaultInMode(row: VisibilityRow, mode: LocationMode): string {
  if (row === 'pulse') return VISIBILITY_LABELS[PULSE_DEFAULT[mode]];
  const { usually, duringActivity } = DISCOVERY_DEFAULT[mode];
  return duringActivity ? `${VISIBILITY_LABELS[usually]}, ${VISIBILITY_LABELS[duringActivity]} during an activity` : VISIBILITY_LABELS[usually];
}

/** The line under a row: the choice, or the default. For Discovery also what the mode makes of a choice that is wider. */
export function visibilityLine(row: VisibilityRow, mode: LocationMode, chosen: LocationVisibility | null): string {
  if (!chosen) return `Default (${defaultInMode(row, mode)})`;
  const label = VISIBILITY_LABELS[chosen];
  if (row === 'pulse' || chosen === 'no_location') return label;
  if (mode === 'off' || mode === 'trusted_circle_live') return `${label}. Not shown in this location mode`;
  return mode === 'live_during_activity' && chosen !== 'city_only' ? `${label} during an activity, otherwise ${VISIBILITY_LABELS.city_only}` : label;
}
