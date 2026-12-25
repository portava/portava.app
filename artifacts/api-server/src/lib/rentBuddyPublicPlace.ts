import { isPrivateLocation } from "./rentaBuddyScanner.js";

/**
 * Words that make a MEETING PLACE private, on top of isPrivateLocation. They are not in that list because it also
 * screens what the writing assistant suggests, where "Find your place in the sun" is harmless.
 *
 * Not here, because a public place can be called so: "my hotel" (its lobby is public), "your accommodation" (the
 * checkout offers "Hotel lobby (your accommodation)"), a bare "house" or "apartment" (Opera House, The Cafe Apartment)
 * and a bare "room 4" (a museum). The gaps are bounded, so a long text cannot make a search slow.
 */
const WHOSE = "(?:my|our|your|his|her|their)";
const DWELLING = "(?:apartment|apt|flat|condo|condominium|bedroom|airbnb)";
const HOME = `(?:${DWELLING}|room|place|home(?! ?(?:town|city|country))|house|townhouse|studio|loft|penthouse|villa|cottage|bungalow|residence|suite|dorm|dormitory)`;
const PRIVATE_PLACE_PATTERNS: RegExp[] = [
  new RegExp(`\\b${WHOSE} ${HOME}\\b`, "i"),                         // my flat, your place
  new RegExp(`\\b(?:${WHOSE}|a|the) \\w{1,20}(?:['’]s|s['’]) ${HOME}\\b`, "i"), // my friend's house, the Buddy's place
  new RegExp(`\\b${WHOSE} (?:[\\w'’-]{1,20} ){1,2}${DWELLING}\\b`, "i"), // our little rented flat
  new RegExp(`\\b\\w{1,20}['’]s? ${DWELLING}\\b`, "i"),              // Anna's apartment
  new RegExp(`\\bprivate (?:hotel |guest |holiday |rented )?(?:${HOME}|accommodation|address)\\b`, "i"),
  /\b(?:the|an) airbnb\b/i,
  /\b(?:hostel|motel|guest) room\b/i,
  /\bhotel\b.{0,40}\broom ?(?:no\.?|nr\.?|number|#)? ?\d/i,          // Hotel Lisboa, room 412
  /\broom ?(?:no\.?|nr\.?|number|#)? ?\d.{0,20}\bhotel\b/i,
];

/** Whether a meeting place is private: its words say so, or the request itself calls it private. */
export function isPrivatePlace(place: unknown): boolean {
  if ((place as { type?: unknown } | null | undefined)?.type === "private") return true;
  // NUL is taken out before a place is stored, so it must not hide a word here. A place that is not a text is read as a whole.
  const words = (typeof place === "string" ? place : JSON.stringify(place ?? "")).replaceAll("\0", "").replace(/\s+/g, " ");
  return isPrivateLocation(words) || PRIVATE_PLACE_PATTERNS.some((p) => p.test(words));
}

/**
 * Why a booking is refused for its meeting place, as a sentence, or null when it is not.
 *
 * The place has to be public for nightlife, and with every Buddy whose profile has `new_buddy_public_only`.
 * A booking that names no place is not refused here. Every path that creates a booking asks this one function:
 * enforceBookingCreationGates does, and so does the short request in rentABuddySpec.ts, which does not run that stack.
 */
export function privatePlaceRefusal(
  buddyProfile: { new_buddy_public_only?: boolean | null } | null | undefined,
  category: unknown,
  place: unknown,
  declaredType?: unknown,
): string | null {
  const nightlife = category === "nightlife";
  if (!nightlife && !buddyProfile?.new_buddy_public_only) return null;
  if (declaredType !== "private" && !isPrivatePlace(place)) return null;
  return nightlife
    ? "Nightlife meetups must start at a public location (venue entrance, hotel lobby, landmark, etc.). Private rooms and homes are not allowed."
    : "First meetup must be at a public location (hotel lobby, airport, coffee shop, landmark, etc.). Private rooms and private homes are not allowed.";
}
