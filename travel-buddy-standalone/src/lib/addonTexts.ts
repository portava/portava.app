/**
 * The ready-made add-ons of a Buddy. They are stored in English whoever picks them, because travelers of every language
 * read them later. addonText() shows such a text to its reader, and addonStored() turns the shown one back into the
 * stored one. What a Buddy writes in words of their own comes back from both as it is.
 */
import { tr } from '../i18n/index.ts';

const READY_MADE: Record<string, string> = {
  'Extra Hour': tr('buddyHost.extraHour'),
  'Extend the booking by one additional hour': tr('buddyHost.extendBookingOneAdditionalHour'),
  'Photo Package': tr('buddyHost.photoPackage'),
  'Dedicated photo stops and guided photography': tr('buddyHost.dedicatedPhotoStopsGuidedPhotography'),
  'Translation Support': tr('buddyHost.translationSupport'),
  'Real-time translation at restaurants, shops, and venues': tr('buddyHost.realTimeTranslationRestaurantsShops'),
  'Reservation Help': tr('buddyHost.reservationHelp'),
  'Restaurant or venue reservations made on your behalf': tr('buddyHost.restaurantVenueReservationsMadeBehalf'),
  'Arrival Setup': tr('buddyHost.arrivalSetup'),
  'SIM card, transport card, and local cash exchange': tr('buddyHost.simCardTransportCardLocalCashExchange'),
  'Custom Itinerary': tr('buddyHost.customItinerary'),
  'Personalised itinerary prepared before your arrival': tr('buddyHost.personalisedItineraryPreparedBefore'),
  'Group Upgrade': tr('buddyHost.groupUpgrade'),
  'Accommodate an additional 2 people beyond the standard group': tr('buddyHost.accommodateAdditional2PeopleBeyondStandard'),
};
const shown = new Map(Object.entries(READY_MADE));
const stored = new Map([...shown].map(([english, text]) => [text, english]));

export const addonText = (text: string): string => shown.get(text) ?? text;
export const addonStored = (text: string): string => stored.get(text) ?? text;
