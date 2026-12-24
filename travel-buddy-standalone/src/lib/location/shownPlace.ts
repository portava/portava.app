/**
 * A place as a person reads it. Places are saved, compared and shared with their English country names; these two are
 * only for showing one, and are never saved.
 */
import type { Place } from './placeTypes.ts'; import { countryName, tr } from '../../i18n/index.ts';

/** "Da Nang, Vietnam", or a country alone, with the country in the reader's language. */
export function shownPlace(stored: string): string {
  const cut = stored.lastIndexOf(',') + 1;
  const country = stored.slice(cut).trim();
  const name = countryName(country);
  return name === country ? stored : `${stored.slice(0, cut)}${cut > 0 ? ' ' : ''}${name}`;
}

/** The name a spot gets that is known by its coordinates only. */
const UNNAMED_SPOT = 'Current Location'; // i18n-ignore: saved with the place, one name for every reader

export function shownPlaceName(place: Pick<Place, 'type' | 'name'>): string {
  if (place.name === UNNAMED_SPOT) return tr('discovery.currentLocationName');
  return place.type === 'country' ? countryName(place.name) : place.name;
}
