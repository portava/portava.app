/**
 * passCover: the picture on a boarding pass of the passport. A trip without a cover, to a city we have no photograph
 * of, gets the wing of a plane: TripPass would draw one of its scenes there, and its famous coast under the name of
 * another city reads as a picture of that city.
 */
import { cityPhotoUri, scenePhotoUri } from '../../lib/visuals/cityPhotos.ts';

interface PassTrip { destinationCity?: string | null; coverUrl?: string | null; coverMediaType?: string | null }

export function passCover(trip: PassTrip): string | null {
  if (trip.coverUrl && trip.coverMediaType !== 'video') return trip.coverUrl;
  return cityPhotoUri(trip.destinationCity) ? null : scenePhotoUri('wing', 900, 620);
}
