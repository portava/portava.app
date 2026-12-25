/**
 * A place as a person reads it. Places are saved, compared and shared with their English country names; these two are
 * only for showing one, and are never saved.
 */
import type { Place } from './placeTypes.ts'; import { appLocale, countryName, placeComma, tr } from '../../i18n/index.ts';

/** "Da Nang, Vietnam", or a country alone, with the country in the reader's language. */
export function shownPlace(stored: string): string {
  const cut = stored.lastIndexOf(',') + 1;
  const country = stored.slice(cut).trim();
  const name = countryName(country);
  return name === country ? stored : `${cut > 0 ? `${stored.slice(0, cut - 1)}${placeComma()}` : ''}${name}`;
}

/** The name a spot gets that is known by its coordinates only. */
const UNNAMED_SPOT = 'Current Location'; // i18n-ignore: saved with the place, one name for every reader

export function shownPlaceName(place: Pick<Place, 'type' | 'name'>): string {
  if (place.name === UNNAMED_SPOT) return tr('discovery.currentLocationName');
  return place.type === 'country' ? countryName(place.name) : place.name;
}

/**
 * Names that the app itself gives to something that has none. Other people read them, in a meetup, the plan of a crew or a
 * checkpoint on the map, so they are saved in English, and shownName() says them in the language of whoever reads.
 */
export const OWN_NAMES = { // i18n-ignore: saved, one name for every reader
  droppedPin: 'Dropped pin', // i18n-ignore: the same
  thisSpot: 'This spot', // i18n-ignore: the same
  aroundThisArea: 'Around this area', // i18n-ignore: the same
  savedPlace: 'Saved place', // i18n-ignore: the same
  savedRoute: 'Saved route', // i18n-ignore: the same
  stop: 'Stop', // i18n-ignore: the same
  thisExperience: 'This experience', // i18n-ignore: the same
  meetup: 'Meetup', // i18n-ignore: the same
  itinerary: 'Itinerary', // i18n-ignore: the same
  video: 'Video', // i18n-ignore: the same
  videoLocation: 'Video location', // i18n-ignore: the same
  place: 'Place', // i18n-ignore: the same
  destination: 'Destination', // i18n-ignore: the same
} as const;
const WORDS = [
  [OWN_NAMES.droppedPin, 'map.droppedPin'], [OWN_NAMES.thisSpot, 'map.thisSpot'], [OWN_NAMES.aroundThisArea, 'map.aroundThisArea'],
  [OWN_NAMES.savedPlace, 'media.savedPlace'], [OWN_NAMES.savedRoute, 'media.savedRoute'], [OWN_NAMES.stop, 'media.stop'],
  [OWN_NAMES.thisExperience, 'media.thisExperience'], [OWN_NAMES.meetup, 'posts.meetup'], [OWN_NAMES.itinerary, 'posts.itinerary2'],
  [OWN_NAMES.video, 'media.video'], [OWN_NAMES.videoLocation, 'itinerary.videoLocation'], [OWN_NAMES.place, 'gems.place'],
  [OWN_NAMES.destination, 'discovery.destination'],
] as const;
const SHOWN: ReadonlyMap<string, (typeof WORDS)[number][1]> = new Map(WORDS);

/** "Near 33.87°S, 151.21°E": a spot by its rounded coordinates. The letters are part of the words: in Vietnamese "N" is south. */
export const nearName = (lat: number, lng: number, decimals: number): string =>
  `Near ${Math.abs(lat).toFixed(decimals)}°${lat < 0 ? 'S' : 'N'}, ${Math.abs(lng).toFixed(decimals)}°${lng < 0 ? 'W' : 'E'}`; // i18n-ignore: saved
const NEAR = { NE: 'map.nearNorthEast', NW: 'map.nearNorthWest', SE: 'map.nearSouthEast', SW: 'map.nearSouthWest' } as const;

/** Such a name in the reader's language. What a person or a map wrote comes back as it is. */
export function shownName<T extends string | null | undefined>(saved: T): T | string {
  if (!saved || appLocale() === 'en') return saved;
  const near = /^Near ([\d.]+°)([NS]), ([\d.]+°)([EW])$/.exec(saved);
  if (near) return tr(NEAR[`${near[2]}${near[4]}` as keyof typeof NEAR], { lat: near[1]!, lng: near[3]! });
  const layover = /^Layover in (.+) \(([A-Z]{3})\)$/.exec(saved), words = SHOWN.get(saved); // the first is what the server calls a layover's row in a trip's plan
  if (layover) return layover[1] === 'stopover city' ? tr('layover.layoverAtAirport', { airport: layover[2]! }) : tr('layover.layoverInAirport', { city: layover[1]!, airport: layover[2]! }); // its words for a city that nobody named
  return words ? tr(words) : saved;
}
