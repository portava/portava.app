import { useEffect, useRef } from 'react';
import { communityCardsStillShown, givenPlaceId } from '../services/cardRecheck.ts';
import { forgetWithdrawnPlaces, type DiscoveryPlace } from '../services/discovery.ts';
import { cardInViewKey, useCardRecheck, type CardRecheck, type CardsInView } from './useCardRecheck.ts';
import { useAccountKey } from './useAccountKey.ts';

type GivenPlace = Pick<DiscoveryPlace, 'id' | 'canonicalPlaceId'>;

/** The pages of Discovery that are there now, also the one behind an open place page. */
const pages = new Set<CardRecheck['withdraw']>();
/** The page in memory loses the places too, so a return to it does not bring them back. */
function withdrawEverywhere(ids: ReadonlySet<string>): void {
  forgetWithdrawnPlaces(ids);
  for (const drop of [...pages]) drop(ids);
}
const signedIn = (account: string | undefined): string | null => account?.startsWith('u:') ? account : null;

/**
 * The re-check of useCardRecheck for places that travelers gave, on a page of Discovery. `withdraw` takes the rows with
 * these ids (without "db/") off the page, whichever page asked.
 */
export function useGivenPlaceRecheck(
  cards: CardsInView, city: string | null, places: readonly GivenPlace[], withdraw: (ids: ReadonlySet<string>) => void,
): void {
  const account = useAccountKey();
  const drop = useRef(withdraw);
  useEffect(() => { drop.current = withdraw; });
  useEffect(() => {
    const mine = (ids: ReadonlySet<string>) => drop.current(ids);
    pages.add(mine);
    return () => { pages.delete(mine); };
  }, []);
  useCardRecheck({
    cards,
    askable: new Map(places.flatMap((place) => {
      const id = givenPlaceId(place);
      return id ? [[cardInViewKey('discovery', place.id), id] as const] : [];
    })),
    viewer: city ? signedIn(account) : null,
    ask: (ids, signal) => communityCardsStillShown(city!, ids, signal),
    withdraw: withdrawEverywhere,
  });
}

/** The same for one place that is open on the whole screen. `close` is called when it was withdrawn. */
export function useOpenPlaceRecheck(place: GivenPlace | null, city: string | null, close: () => void): void {
  const account = useAccountKey();
  const id = place && givenPlaceId(place);
  useCardRecheck({
    cards: 'open',
    askable: new Map(id ? [[id, id]] : []),
    viewer: city ? signedIn(account) : null,
    ask: (ids, signal) => communityCardsStillShown(city!, ids, signal),
    withdraw: (ids) => { withdrawEverywhere(ids); if (id && ids.has(id)) close(); },
  });
}

/** Whether this row is one of the withdrawn places. */
export const isWithdrawn = (place: GivenPlace, ids: ReadonlySet<string>): boolean => ids.has(givenPlaceId(place) ?? '');
