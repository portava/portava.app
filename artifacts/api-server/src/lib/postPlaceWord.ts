/**
 * "Pulse posts" on the location settings page, applied to one post.
 *
 * `posts.location_privacy_mode` is what the author chose in the composer for ONE
 * post. The words below are what they chose for ALL their posts:
 *
 *   no_location    "No location info on posts"                    nothing of the place
 *   exact_hidden   "Location type shown but no specific area"     nothing of the place; the post keeps its category
 *   city_only      "Only city name is shown on posts"             town and country
 *   neighborhood   "Neighborhood label shown (no exact address)"  and the district
 *   venue_tagged   "Venue name shown if tagged"                   no limit
 *
 * Both hold, and the narrower one decides. Which word a post has is read in
 * lib/postPlaceWordRead.ts; this file is pure, so that lib/postSchemas can use it.
 */
import type { VisibilityWord } from "./locationPreferenceWords.js";

/** Narrowest first. `exact_hidden` names no area at all, so it is narrower than a town. */
const WIDTH: Record<VisibilityWord, number> = { no_location: 0, exact_hidden: 1, city_only: 2, neighborhood: 3, venue_tagged: 4 };

export function narrowerWord(a: VisibilityWord, b: VisibilityWord): VisibilityWord {
  return WIDTH[a] <= WIDTH[b] ? a : b;
}

/**
 * Everything that names, points at or measures the place itself: columns of
 * `posts` and `pulse_geo_tags`, and the names Pulse serves them by.
 */
const FINER_THAN_DISTRICT = [
  "location_name", "location_place_id", "location_lat", "location_lng", "user_gps_lat", "user_gps_lng", "original_lat", "original_lng",
  "geog", "location_distance_meters", "public_lat", "public_lng", "venue_id", "venue_name", "canonical_location_id", "canonical_place_id",
  "locationName", "venueName",
] as const;
const DISTRICT = ["district", "locationDistrict"] as const;
const TOWN = [
  "location_city", "location_country", "public_location_label", "city", "country", "country_code", "locationCity", "locationCountry",
] as const;

/** Does this word keep the venue, its page and its point back? */
export function wordHidesVenue(word: VisibilityWord | null | undefined): boolean {
  return word != null && word !== "venue_tagged";
}

/** Does this word show no place at all, not even the town? */
export function wordHidesTown(word: VisibilityWord | null | undefined): boolean {
  return word === "no_location" || word === "exact_hidden";
}

/**
 * THE decision: a post's place fields as this viewer may have them. The author
 * has their own unchanged. For anybody else what the word does not allow is
 * emptied; coordinates go with everything below `venue_tagged`. Only fields
 * that are there are touched, and the same object comes back when nothing is.
 */
export function postPlaceForViewer<T extends object>(place: T, word: VisibilityWord | null | undefined, isAuthor: boolean): T {
  if (isAuthor || !word || word === "venue_tagged") return place;
  const bare = { ...place } as Record<string, unknown>;
  const empty = (keys: readonly string[]) => { for (const key of keys) if (key in bare) bare[key] = null; };
  empty(FINER_THAN_DISTRICT);
  if (word !== "neighborhood") empty(DISTRICT);
  if (wordHidesTown(word)) empty(TOWN);
  else if ("public_location_label" in bare) bare.public_location_label = [bare.location_city, bare.location_country].filter(Boolean).join(", ") || null;
  return bare as T;
}

/**
 * The word that limits a post for the viewer it was read for, on the row itself.
 * A symbol: never part of an answer, and copied with the row. lib/postSchemas
 * reads it in `mapPublicPost`, so every reader that asks there keeps to it.
 */
export const PLACE_WORD: unique symbol = Symbol("the author's word for the place of their posts");

export function placeWordOf(row: object): VisibilityWord | null {
  return (row as { [PLACE_WORD]?: VisibilityWord })[PLACE_WORD] ?? null;
}

/**
 * The composer's mode and the word as one mode, for readers that turn a mode
 * into a limit. Not for the time of a release: that hangs on the stored mode.
 */
export function placeModeOf(row: { location_privacy_mode?: unknown; post_status?: unknown }): string | null {
  const mode = (row.location_privacy_mode ?? null) as string | null, word = placeWordOf(row);
  if (!word || word === "venue_tagged" || mode === "hidden") return mode;
  if (wordHidesTown(word)) return "hidden";
  if (word === "city_only") return "city_only";
  const open = mode === null || mode === "" || mode === "none" || (mode.startsWith("delayed_") && row.post_status === "published");
  return open ? "neighborhood_only" : mode;
}
