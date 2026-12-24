/**
 * "Use delayed posting by default" on the Compass Preferences page: a new post
 * that carries a place waits until its author has left.
 *
 * The composer may say otherwise for one post. Everything that publishes asks
 * here, so an older app and a composer without a choice are covered as well.
 * Off = what each route did before. Unreadable = wait.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { readCompassChoices } from "./compassChoices.js";
import { defaultPrivacyMode, geofenceRadius, sensitivityLevel, type LocationPrivacyMode } from "./postSchemas.js";

/** True when the person switched it on, and when that cannot be read. */
export async function holdsNewPosts(db: SupabaseClient, userId: string): Promise<boolean> {
  const read = await readCompassChoices(db, userId);
  return !read.ok || read.choices.delayedPosting;
}

const PLACE_FIELDS = [
  "locationName", "locationCity", "locationCountry", "locationLat", "locationLng", "locationPlaceId", "venueName", "venueId",
] as const;
export type PlaceFields = { [key in (typeof PLACE_FIELDS)[number]]?: unknown };

export function carriesPlace(post: PlaceFields): boolean {
  return PLACE_FIELDS.some((key) => post[key] !== null && post[key] !== undefined && post[key] !== "");
}

/** While it waits, and after: a hotel or a home is never named, not even later. */
export function heldMode(venueName: string | null | undefined): LocationPrivacyMode {
  return sensitivityLevel(venueName) === "high" ? "city_only" : "delayed_until_exit";
}

/**
 * The privacy mode of a new post, and whether it waits.
 *
 * "none" is only a choice together with `showPlaceNow`: an older media sheet
 * sends it as its starting value, without anybody having tapped it.
 */
export async function newPostMode(
  db: SupabaseClient, userId: string,
  post: PlaceFields & { locationPrivacyMode?: LocationPrivacyMode; showPlaceNow?: boolean; locationSource?: string },
): Promise<{ mode: LocationPrivacyMode; waits: boolean }> {
  const venue = post.venueName as string | null | undefined;
  const mode = post.locationPrivacyMode ?? defaultPrivacyMode(post.locationSource ?? "none", sensitivityLevel(venue));
  const waits = mode === "delayed_until_exit";
  const chosen = post.locationPrivacyMode !== undefined && (post.locationPrivacyMode !== "none" || post.showPlaceNow === true);
  if (waits || chosen || !carriesPlace(post) || !(await holdsNewPosts(db, userId))) return { mode, waits };
  return { mode: heldMode(venue ?? (post.locationName as string | null | undefined)), waits: true };
}

/** The columns of a post that a route writes as published, when it has to wait instead. */
export function heldColumns(venueName: string | null | undefined) {
  return {
    post_status: "pending_location_exit" as const,
    publish_after_exit: true,
    location_privacy_mode: heldMode(venueName),
    location_sensitivity_level: sensitivityLevel(venueName),
    geofence_radius_meters: geofenceRadius(sensitivityLevel(venueName)),
  };
}

/**
 * Stories and Highlights cannot wait: they end after some hours, and nothing
 * can publish them later. With the setting on they go out without their place.
 */
export async function withoutPlaceWhileThere<T extends PlaceFields & { placeId?: string | null; showPlaceNow?: boolean }>(
  db: SupabaseClient, userId: string, post: T,
): Promise<T> {
  if (post.showPlaceNow === true || !(carriesPlace(post) || post.placeId) || !(await holdsNewPosts(db, userId))) return post;
  return { ...post, placeId: null, locationName: null, locationCity: null, locationCountry: null };
}
