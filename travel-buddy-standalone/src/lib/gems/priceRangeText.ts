import { tr } from '../../i18n/index.ts';

/** A stored price range, "free" or "$" to "$$$$", as a person reads it. */
export const priceRangeText = (price: string): string => (price === 'free' ? tr('gems.freePrice') : price);
