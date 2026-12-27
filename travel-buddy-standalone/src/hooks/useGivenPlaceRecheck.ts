import { communityCardsStillShown, givenPlaceId } from '../services/cardRecheck.ts';
import { forgetWithdrawnPlaces, type DiscoveryPlace } from '../services/discovery.ts';
import { cardInViewKey, useCardRecheck, type CardsInView } from './useCardRecheck.ts';
import { useAccountKey } from './useAccountKey.ts';

type GivenPlace = Pick<DiscoveryPlace, 'id' | 'canonicalPlaceId'>;

/**
 * The re-check of useCardRecheck for places that travelers gave, on a page of Discovery. `withdraw` takes the rows with
 * these ids (without "db/") off the page; the page in memory loses them here, so a return to it does not bring them back.
 */
export function useGivenPlaceRecheck(
  cards: CardsInView, city: string | null, places: readonly GivenPlace[], withdraw: (ids: ReadonlySet<string>) => void,
): void {
  const account = useAccountKey();
  useCardRecheck({
    cards,
    askable: new Map(places.flatMap((place) => {
      const id = givenPlaceId(place);
      return id ? [[cardInViewKey('discovery', place.id), id] as const] : [];
    })),
    viewer: city && account?.startsWith('u:') ? account : null,
    ask: (ids, signal) => communityCardsStillShown(city!, ids, signal),
    withdraw: (ids) => { forgetWithdrawnPlaces(ids); withdraw(ids); },
  });
}

/** Whether this row is one of the withdrawn places. */
export const isWithdrawn = (place: GivenPlace, ids: ReadonlySet<string>): boolean => ids.has(givenPlaceId(place) ?? '');
