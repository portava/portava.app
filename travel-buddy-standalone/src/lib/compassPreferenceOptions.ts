/**
 * The choices of the Compass Preferences page, for every screen that offers
 * some of them. The server's own list is artifacts/api-server/src/lib/compassChoices.ts.
 */
import { codeText, tr } from '../i18n/index.ts'; import { travelWord } from './profile/travelWords.ts';

export const BUDGET_STYLES = ['budget', 'mid_range', 'luxury']; /** The price level: the code "budget" is also a topic (codes.budget). */ export const BUDGET_LABELS: Record<string, string> = { budget: tr('compassSettings.budgetLow'), mid_range: travelWord('mid_range'), luxury: travelWord('luxury') };

/** Saved with `list_changes.avoid_styles`. */
export const AVOID_STYLES = ['alcohol', 'clubs'];
export const AVOID_LABELS: Record<string, string> = { alcohol: tr('compassSettings.noAlcohol'), clubs: tr('compassSettings.noClubs') };

export const TRAVEL_STYLES = ['solo', 'couple', 'group', 'family', 'digital_nomad', 'backpacker'];

export const VERY_SAFE = 'very_safe';
export const SAFETY_PREFERENCES = [
  { key: 'standard', label: tr('compassSettings.safetyStandard'), sub: tr('compassSettings.safetyStandardNote') },
  { key: 'cautious', label: tr('compassSettings.safetyCautious'), sub: tr('compassSettings.safetyCautiousNote') },
  { key: VERY_SAFE,  label: tr('compassSettings.safetyVerySafe'), sub: tr('compassSettings.safetyVerySafeNote') },
];

export const LOCATION_MODES = [
  { key: 'full_sharing', label: tr('compassSettings.locationFull'), sub: tr('compassSettings.locationFullNote') },
  { key: 'city_only',    label: tr('compassSettings.locationCity'), sub: tr('compassSettings.locationCityNote') },
  { key: 'private',      label: tr('common.private'),               sub: tr('compassSettings.locationPrivateNote') },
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

/** "night_life" → "night life", for a sentence, in the reader's language. */
export const choiceName = (slug: string) => codeText(slug);
