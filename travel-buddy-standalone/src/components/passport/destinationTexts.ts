import { tr } from '../../i18n/index.ts';

type ContentFilter = 'all' | 'memories' | 'stamps' | 'postcards' | 'trips';

/** Words of the Destinations tab that the phone and the browser share: one whole sentence for each filter. */
export const NO_PINS: Record<ContentFilter, string> = {
  all: tr('passport.couldntPlaceAnyPins'),
  memories: tr('passport.noMemoryPins'),
  stamps: tr('passport.noStampPins'),
  postcards: tr('passport.noPostcardPins'),
  trips: tr('passport.noTripPins'),
};

export const NO_DESTINATIONS: Record<ContentFilter, string> = {
  all: tr('passport.noDestinationsYet'),
  memories: tr('passport.noDestinationsWithMemories'),
  stamps: tr('passport.noDestinationsWithStamps'),
  postcards: tr('passport.noDestinationsWithPostcards'),
  trips: tr('passport.noDestinationsWithTrips'),
};

/** "2 destinations", and with a filter "1/2 destinations". */
export const destinationCount = (shown: number, all: number, filter: ContentFilter): string =>
  filter === 'all' ? tr('passport.destinations', { count: shown }) : tr('passport.destinationsOf', { count: shown, total: all });
