/**
 * The choices of the Compass Preferences page, for every screen that offers
 * some of them. The server's own list is artifacts/api-server/src/lib/compassChoices.ts.
 */
export const BUDGET_STYLES = ['budget', 'mid_range', 'luxury'];

/** Saved with `list_changes.avoid_styles`. */
export const AVOID_STYLES = ['alcohol', 'clubs'];
export const AVOID_LABELS: Record<string, string> = { alcohol: 'No alcohol', clubs: 'No clubs' };

export const TRAVEL_STYLES = ['solo', 'couple', 'group', 'family', 'digital_nomad', 'backpacker'];

export const VERY_SAFE = 'very_safe';
export const SAFETY_PREFERENCES = [
  { key: 'standard', label: 'Standard', sub: 'Suggestions as usual. Blocked people and reported or unsafe content are always left out.' },
  { key: 'cautious', label: 'Cautious', sub: 'Also leaves out people with a low trust score and what they post or host, and adult venues such as casinos.' },
  { key: VERY_SAFE,  label: 'Very safe only', sub: 'Also suggests only verified people and public meetups, and no bars or clubs.' },
];

export const LOCATION_MODES = [
  { key: 'full_sharing', label: 'Full sharing', sub: 'People nearby can see your neighborhood. Never your exact spot, unless you share it live yourself. Also marked for Live during activity: then only while an activity is running, otherwise your city. And when your posts show more than the city.' },
  { key: 'city_only',    label: 'City only',    sub: "Others see at most your city, unless you share your location live yourself. Also marked for Trusted circle: then people nearby don't see where you are, and only your circle can see your area." },
  { key: 'private',      label: 'Private',      sub: 'Pauses sharing on the map and with your trip crew, and hides when you are free. Find Your Circle, Safe Return and places you send yourself keep working.' },
];

/** One spelling for categories and topics, as the server keeps them: "#Night Life" and "night_life" are the same. */
export function choiceSlug(value: unknown): string {
  return String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/^#+/, '').trim().replace(/[\s-]+/g, '_');
}

/** Names of a kind of card or of a list. They stand where a category would, but nobody can hide "place". */
const NOT_A_CATEGORY = new Set([
  'for_you', 'all', 'other', 'general', 'post', 'posts', 'place', 'places', 'event', 'events', 'question', 'plan', 'plans', 'itinerary', 'circle_activity', 'compass_suggestion', 'city_note',
  'safety', 'place_card', 'rent_a_buddy', 'buddy', 'buddies', 'traveler', 'travelers', 'user', 'users', 'trip', 'trips', 'safety_tool', 'active_trip', 'saved_trip', 'booking', 'telegraph',
  'verified_event', 'city_guide', 'public_content', 'passport_summary', 'basic_discovery',
]);

/** The category of a card, when hiding it means something; else null. */
export function hideableCategory(category: string | null | undefined): string | null {
  const slug = choiceSlug(category);
  return slug && !NOT_A_CATEGORY.has(slug) ? slug : null;
}

/** "night_life" → "night life", for a sentence. */
export const choiceName = (slug: string) => slug.replace(/_/g, ' ');
