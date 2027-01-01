/**
 * visitorStory: the travel story as a visitor may read it. Its parts are what the server sent THIS viewer: the
 * postcards of the public passport, and the stamps, memories and plans of the projection. Nothing is asked for beyond
 * them, and a projection that is restricted, or that belongs to somebody else, tells nothing.
 */
import type { PassportPostcard, PublicProfile } from '../../types/models.ts';
import type { PassportProjectionView, PassportStampView } from '../../services/passportProjection.ts';
import type { StoryStamp, TravelStoryInput } from './travelStory.ts';

/** The projection sends no id and no kind. A stamp that has a city's name on it is the stamp of that city. */
export function visitorStamp(stamp: PassportStampView, at: number): StoryStamp {
  const ofCity = !!stamp.city && (!stamp.name || stamp.name === stamp.city);
  return {
    id: `visitor-${at}`,
    kind: ofCity ? 'city' : 'perk',
    label: stamp.name ?? stamp.city ?? 'Stamp',
    sublabel: ofCity ? stamp.country ?? undefined : undefined,
    earnedAt: stamp.earnedAt,
    verification: stamp.verification,
    universalArtworkUrl: stamp.artworkUrl ?? undefined,
    city: stamp.city,
    country: stamp.country,
  };
}

export interface VisitorStory {
  input: TravelStoryInput;
  /** Earlier stamps that the projection counts and does not send. They are in the collection. */
  olderStamps: number;
}

export function visitorStory(
  profile: PublicProfile,
  postcards: readonly PassportPostcard[],
  projection: PassportProjectionView | null,
  /** Where the server says they are, for as long as it says so. */
  city: string | null,
): VisitorStory {
  const told = projection && !projection.restricted && projection.userId === profile.id ? projection : null;
  const stamps = told?.recentStamps ?? [];
  return {
    input: {
      stamps: stamps.map(visitorStamp),
      postcards,
      memories: (told?.memories ?? []).map(memory => ({ ...memory, description: null })),
      trips: (told?.upcomingPlans ?? []).map(plan => ({
        id: plan.tripId, title: plan.title, destinationCity: plan.destinationCity, destinationCountry: plan.destinationCountry,
        startDate: plan.startDate, endDate: plan.endDate,
      })),
      currentCity: city,
      joinedAt: profile.createdAt,
    },
    olderStamps: Math.max(0, (told?.stats?.stamps ?? 0) - stamps.length),
  };
}
