import { isPrivateLocation } from "./rentaBuddyScanner.js";

/**
 * Why a booking is refused for its meeting place, as a sentence, or null when it is not.
 *
 * The place has to be public for nightlife, and with every Buddy whose profile has `new_buddy_public_only`.
 * It is private when its words say so (isPrivateLocation) or when the request itself calls it private. A booking
 * that names no place is not refused here. Every path that creates a booking asks this one function:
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
  // NUL is taken out before a place is stored, so it must not hide a word here. A place that is not a text is read as a whole.
  const words = (typeof place === "string" ? place : JSON.stringify(place ?? "")).replaceAll("\0", "");
  const declared = [declaredType, (place as { type?: unknown } | null | undefined)?.type];
  if (!declared.includes("private") && !isPrivateLocation(words)) return null;
  return nightlife
    ? "Nightlife meetups must start at a public location (venue entrance, hotel lobby, landmark, etc.). Private rooms and homes are not allowed."
    : "First meetup must be at a public location (hotel lobby, airport, coffee shop, landmark, etc.). Private rooms and private homes are not allowed.";
}
