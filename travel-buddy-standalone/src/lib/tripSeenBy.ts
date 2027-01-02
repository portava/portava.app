import type { TripVisibility } from '../types/models.ts';
import { codeWords } from './codeWords.ts';

/** Who can see a trip, in the words of the trip pages. "Buddies" and "Invite" alone do not say who sees it. */
export const TRIP_SEEN_BY: Record<TripVisibility, string> = { public: 'Public', buddies: 'Buddies only', invite: 'Invite only', private: 'Private' };

/** A value that this app does not know keeps its own name: it is never called "Private" on a guess. Without one there are no words. */
export const tripSeenBy = (visibility: string | null | undefined): string =>
  Object.entries(TRIP_SEEN_BY).find(([value]) => value === visibility)?.[1] ?? codeWords(visibility);
