import { isServerId } from '../services/cardRecheck.ts';
import { useAccountKey } from './useAccountKey.ts';
import { cardInViewKey, useCardRecheck, useCardsInView, type CardRecheck, type CardsInView } from './useCardRecheck.ts';

/**
 * The re-check of useCardRecheck for a strip of Discovery. `served`: the item of each card (VisibleRecommendation) and its
 * id. Put CardsInViewContext with the answer around the strip.
 */
export function useServedItemsRecheck(
  served: readonly (readonly [item: string, id: string])[], ask: CardRecheck['ask'], withdraw: CardRecheck['withdraw'],
): CardsInView {
  const cards = useCardsInView();
  const account = useAccountKey();
  useCardRecheck({
    cards,
    askable: new Map(served.filter(([, id]) => isServerId(id)).map(([item, id]) => [cardInViewKey('discovery', item), id])),
    viewer: account?.startsWith('u:') ? account : null,
    ask, withdraw,
  });
  return cards;
}
