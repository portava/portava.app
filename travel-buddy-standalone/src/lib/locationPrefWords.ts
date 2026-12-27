/**
 * The location words of the server as this app knows them.
 *
 * A server from before the settings row was written out answers 'city' for the
 * mode and 'everyone' for the two visibilities: words of the table, not of the
 * settings page. Looking them up in the page's labels broke the whole page. So
 * every answer goes through here first, and a word that is unknown counts as the
 * narrowest one that still says what happens.
 */
export type LocationMode = 'off' | 'city_only' | 'nearby' | 'live_during_activity' | 'trusted_circle_live';
export type LocationVisibility = 'city_only' | 'neighborhood' | 'venue_tagged' | 'exact_hidden' | 'no_location';

const MODES: readonly unknown[] = ['off', 'city_only', 'nearby', 'live_during_activity', 'trusted_circle_live'];
const VISIBILITIES: readonly unknown[] = ['city_only', 'neighborhood', 'venue_tagged', 'exact_hidden', 'no_location'];

export function knownLocationMode(word: unknown): LocationMode {
  return MODES.includes(word) ? (word as LocationMode) : 'city_only';
}

/** Null: no choice of its own, the mode decides. 'nobody' and what asks for a smaller audience count as hidden, as on the server. */
export function knownVisibility(word: unknown): LocationVisibility | null {
  if (word === null || word === undefined || word === 'everyone') return null;
  return VISIBILITIES.includes(word) ? (word as LocationVisibility) : 'no_location';
}
