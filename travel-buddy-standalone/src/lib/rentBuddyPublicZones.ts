import { tr } from '../i18n/index.ts';

/**
 * Meeting places that the app suggests. The `value` is what is sent and stored, in English for everybody: the other person
 * may read another language, and the server looks for private places by English words. The `label` is what this person reads.
 */
export const PUBLIC_ZONES: readonly { value: string; label: string }[] = [
  { value: 'Main train / central station entrance', label: tr('buddyBooking.zoneStation') },
  { value: 'Hotel lobby (your accommodation)', label: tr('buddyBooking.zoneHotelLobby') },
  { value: 'Tourist information centre', label: tr('buddyBooking.zoneTouristOffice') },
  { value: 'Main square / city centre', label: tr('buddyBooking.zoneMainSquare') },
  { value: 'Airport arrivals hall', label: tr('buddyBooking.zoneAirportArrivals') },
  { value: 'Museum / gallery main entrance', label: tr('buddyBooking.zoneMuseum') },
  { value: 'Public park main gate', label: tr('buddyBooking.zoneParkGate') },
];

/** The meeting place of a booking as this person reads it: a suggestion in their language, or what somebody wrote. */
export const meetingPlaceText = (stored: string): string => PUBLIC_ZONES.find(({ value }) => value === stored)?.label ?? stored;

/** The notes of a booking. For a visit from an airport the server writes the meeting place, in English, into their first line. */
export const bookingNotesText = (notes: string): string =>
  notes.replace(/^Public meeting place: (.+)/, (_line, place: string) => tr('buddyBooking.publicMeetingPlaceIs', { place: meetingPlaceText(place) }));

/** The way back from meetingPlaceText(), for a field that shows a suggestion and lets the person change it. */
export const meetingPlaceStored = (shown: string): string => PUBLIC_ZONES.find(({ label }) => label === shown)?.value ?? shown;
