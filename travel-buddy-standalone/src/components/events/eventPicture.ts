/** Which picture stands for an event that has no cover of its own, by what kind of event it is. */
import { fallbackSlug } from '../../lib/visuals/resolveHeaderImage.ts';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';

/** `slug` names a picture in assets/fallbacks. `scene` stands in for it where the bundle cannot be read. */
interface Look { slug: string; scene: SceneName }

/** No picture of a place one could name: it would stand under the city of the event. */
const LOOKS: Record<string, Look> = {
  food: { slug: 'restaurant', scene: 'dinner' },
  nightlife: { slug: 'nightclub', scene: 'nightlife' },
  beach: { slug: 'beach', scene: 'beach' },
  adventure: { slug: 'outdoor-adventure', scene: 'trail' },
  hiking: { slug: 'outdoor-adventure', scene: 'trail' },
  sports: { slug: 'sports-event', scene: 'trail' },
  culture: { slug: 'generic-event', scene: 'friends' },
  art: { slug: 'meetup', scene: 'coffee' },
  travel: { slug: 'generic-event', scene: 'wing' },
  wellness: { slug: 'wellness', scene: 'sunset' },
  events: { slug: 'concert', scene: 'crowd' },
  music: { slug: 'concert', scene: 'crowd' },
  concert: { slug: 'concert', scene: 'crowd' },
  festival: { slug: 'festival', scene: 'crowd' },
};

export function eventLook(category: string | null | undefined): Look {
  const key = (category ?? '').trim().toLowerCase();
  return (Object.hasOwn(LOOKS, key) && LOOKS[key]) || { slug: fallbackSlug(category, 'event'), scene: 'friends' };
}
