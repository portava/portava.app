/**
 * A place on a Trail or in Trending. The address that gives its name (../shared/placeNames.ts) also sends its photograph,
 * its area and where it lies; here these are kept. A photograph of its kind is not one of the place, see placePicture.
 */
import type { CanonicalPlace } from '../../../types/canonicalPlace.ts';
import { placePicture } from '../../../components/place/placePicture.ts';
import { readDiscoveryJson, type ApiRead } from '../shared/discoveryApi.ts';
import type { PlaceName } from '../shared/placeNames.ts';

export interface Point { lat: number; lng: number }
export interface Stop extends PlaceName { picture: string | null; area: string | null; point: Point | null }

export async function fetchStop(id: string): Promise<ApiRead<Stop> | { state: 'missing' }> {
  const r = await readDiscoveryJson<{ place: Partial<CanonicalPlace> & { name: string } }>(
    `/api/places/canonical/${encodeURIComponent(id)}`,
    (b) => !!b?.place && typeof b.place.name === 'string' && b.place.name.length > 0,
  );
  if (r.state === 'unavailable' && r.status === 404) return { state: 'missing' };
  if (r.state !== 'ok') return r;
  const { place } = r.data, { lat, lng } = place.coordinates ?? {};
  const picture = placePicture({ headerImageUrl: place.headerImageUrl, headerImageSource: place.headerImageSource, imageUrl: place.imageUrl, category: place.category ?? 'place' } as Parameters<typeof placePicture>[0]);
  return { state: 'ok', data: {
    name: place.name, category: typeof place.category === 'string' ? place.category : null,
    // A generated picture has to be called one beside it, and a stop has no room for that.
    picture: picture && !picture.isRepresentation ? picture.url : null,
    area: place.neighborhood || place.city || null,
    point: typeof lat === 'number' && typeof lng === 'number' && (lat !== 0 || lng !== 0) ? { lat, lng } : null,
  } };
}

/** What is known beside the name. A name that came another way brings nothing. */
const more = (place: PlaceName | null): Partial<Stop> => place ?? {};
export const pictureOf = (place: PlaceName | null): string | null => more(place).picture ?? null;
export const areaOf = (place: PlaceName | null): string | null => more(place).area ?? null;
export const pointOf = (place: PlaceName | null): Point | null => more(place).point ?? null;
