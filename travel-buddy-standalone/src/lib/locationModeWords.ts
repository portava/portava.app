/**
 * What a location mode does, in the words of the settings page.
 *
 * "Default" in the row "Discovery" means: as the mode decides. In the row "Pulse posts" it means: as the composer says for
 * each post. The server decides both (effectiveDiscoveryVisibility, and wordInForce in lib/postPlaceWordRead), and its test
 * locationModeSurfaces.test.ts compares the words below with those functions. Nothing here decides what anybody sees.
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

/** Is a place shown on a new post at all? Sharing that is off or paused hides it, also from a choice for Pulse. */
export const pulseShowsPlace = (mode: LocationMode, paused: boolean): boolean => !paused && mode !== 'off';

/** What "Default" does for Pulse: no mode limits a post, what is chosen in the composer stands. */
export function pulseDefault(mode: LocationMode, paused: boolean): string {
  return pulseShowsPlace(mode, paused) ? 'What you choose for each post' : 'No place is shown on new posts';
}

/** The line under "Pulse posts". */
export function pulseLine(mode: LocationMode, paused: boolean, chosen: LocationVisibility | null): string {
  const byDefault = pulseDefault(mode, paused);
  if (!chosen) return `Default: ${byDefault.charAt(0).toLowerCase()}${byDefault.slice(1)}`;
  return pulseShowsPlace(mode, paused) || chosen === 'no_location' ? VISIBILITY_LABELS[chosen] : `${VISIBILITY_LABELS[chosen]}. Now no place is shown on new posts`;
}

/** What "Default" does for Discovery in this mode. */
export function discoveryDefault(mode: LocationMode): string {
  const { usually, duringActivity } = DISCOVERY_DEFAULT[mode];
  return duringActivity ? `${VISIBILITY_LABELS[usually]}, ${VISIBILITY_LABELS[duringActivity]} during an activity` : VISIBILITY_LABELS[usually];
}

/** Map positions have two levels of precision. Older clients can also send post-specific words for the area grid. */
export const DISCOVERY_OPTIONS = [
  { key: 'city_only', label: 'City only', desc: 'Show your approximate position at city level.' },
  { key: 'neighborhood', label: 'Neighborhood', desc: 'Show your approximate area, even if your location mode is City only.' },
  { key: 'no_location', label: 'No location', desc: 'Hide your position on the traveler map. Your availability is hidden from everyone, including your crew.' },
] as const;
export function discoveryChoice(chosen: LocationVisibility | null) {
  return chosen === 'venue_tagged' || chosen === 'exact_hidden' ? 'neighborhood' : chosen;
}

/** The line under Discovery shows the saved choice and any stricter mode in force. */
export function discoveryLine(mode: LocationMode, choice: LocationVisibility | null, paused = false): string {
  const chosen = discoveryChoice(choice);
  if (paused && chosen !== 'no_location') return `${chosen ? VISIBILITY_LABELS[chosen] : 'Default'}. Hidden while sharing is paused`;
  if (!chosen) return `Default (${discoveryDefault(mode)})`;
  const label = VISIBILITY_LABELS[chosen];
  if (chosen === 'no_location') return label;
  if (mode === 'off' || mode === 'trusted_circle_live') return `${label}. Not shown in this location mode`;
  return mode === 'live_during_activity' && chosen !== 'city_only' ? `${label} during an activity, otherwise ${VISIBILITY_LABELS.city_only}` : label;
}
