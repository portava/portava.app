/** What was found in a pasted text, line by line, where a line is not shown again itself (lib/inputAssistance/pasteExtraction.ts). */
export const inputPaste = {
  coordinates: "Pasted coordinates",
  mapLink: "Map link",
  line: "Pasted line",
  eventLink: "Event link",
  shortMapLink: "Shortened map link",
  link: "Link",
  flight: "Flight details",
  hotel: "Hotel booking",
  event: "Event: {title}",
  // Why a line was not taken over
  shortLinkUnread: "Shortened map links can’t be read. Open the link and copy the full address from the browser.",
  otherLinkUnread: "This link isn’t from a map we can read (Google Maps, Apple Maps, OpenStreetMap).",
  flightNotPlace: "Flight details can’t be added as a place. Add the destination city instead.",
  bookingWithoutPlace: "We couldn’t find the property’s name or address in this booking.",
  noAnswer: "We couldn’t check this one — the place lookup didn’t answer.",
  lookupFailed: "We couldn’t check this one — the place lookup failed.",
  pointUnnamed: "We couldn’t name this point — the place lookup didn’t answer.",
  unchecked: "We couldn’t check this one.",
  eventUnchecked: "We couldn’t check this event link.",
} as const;
