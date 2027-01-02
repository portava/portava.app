/**
 * "Use delayed posting by default" on the Compass Preferences page: a new post
 * that carries a place waits until its author has left.
 *
 * The composer may say otherwise for one post. Everything that publishes asks
 * here, so an older app and a composer without a choice are covered as well.
 * Off = what each route did before. Unreadable = wait.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { readCompassChoices } from "./compassChoices.js"; import { roundedPointSlackMeters } from "./phonePosition.js"; import type { VisibilityWord } from "./locationPreferenceWords.js";
import { defaultPrivacyMode, geofenceRadius, sensitivityLevel, type CreatePostInput, type LocationPrivacyMode, type LocationSensitivityLevel } from "./postSchemas.js";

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
 * How far from its middle somebody has to be to have left it, by what sort of
 * place it is (as the place picker and canonical_locations say it). Only for
 * places that are larger than a venue.
 */
const LEFT_AFTER_METERS: Partial<Record<string, number>> = {
  airport: 5_000, neighborhood: 5_000, district: 5_000, town: 25_000, city: 25_000, region: 300_000, country: 2_000_000,
};
/** A phone cannot be relied on to watch a wider circle than this, and the middle of a country says nothing about its border. */
const WIDEST_WATCHED_METERS = 100_000;
export const WAIT_WITHOUT_POSITION_MS = 24 * 60 * 60 * 1000;

/** An unknown kind stays the size of a venue: a name is not evidence of a size. */
export function leftAfterMeters(kind: string | null | undefined, sensitivity: LocationSensitivityLevel, chosen?: number | null): number {
  return Math.max(geofenceRadius(sensitivity, chosen ?? undefined), LEFT_AFTER_METERS[kind ?? ""] ?? 0);
}

function canBeWatched(at: { lat?: number | null; lng?: number | null } | null | undefined, radius: number): boolean {
  return at?.lat != null && at.lng != null && radius <= WIDEST_WATCHED_METERS;
}

/**
 * Why nothing will ever publish a waiting post, so that only its author can
 * decide: "place", nobody can tell when that place is left; "time", it was to
 * go out at a time and has none. Null: it goes out by itself. Posts from before
 * the wait of a day are like this. They are not published after so long; their
 * author is told (GET /posts/pending).
 */
export function decisionNeeded(post: {
  post_status?: string | null; publish_eligible_at?: string | null;
  location_lat?: number | null; location_lng?: number | null; geofence_radius_meters?: number | null;
}): "place" | "time" | null {
  if (post.publish_eligible_at) return null;
  if (post.post_status === "pending_delay") return "time";
  if (post.post_status !== "pending_location_exit") return null;
  return canBeWatched({ lat: post.location_lat, lng: post.location_lng }, post.geofence_radius_meters ?? 0) ? null : "place";
}

/**
 * How a post waits. The author's phone watches the place and reports that they
 * have left. Without a position, or with one that cannot be watched, nothing
 * would ever let the post go, so it waits for a fixed day instead.
 */
export function waitingColumns(at: { lat?: number | null; lng?: number | null } | null | undefined, radius: number) {
  return canBeWatched(at, radius)
    ? { post_status: "pending_location_exit" as const, publish_after_exit: true, publish_eligible_at: null }
    : { post_status: "pending_delay" as const, publish_after_exit: false, publish_eligible_at: new Date(Date.now() + WAIT_WITHOUT_POSITION_MS).toISOString() };
}

type Mentions = CreatePostInput["entityMentions"];
/** Where the post is: its own tag, else the one place it mentions. Leaving one of several places says nothing about the others. */
async function positionOf(db: SupabaseClient, post: PlaceFields, mentioned: string[]): Promise<{ lat: number; lng: number } | null> {
  if (carriesPlace(post)) return typeof post.locationLat === "number" && typeof post.locationLng === "number" ? { lat: post.locationLat, lng: post.locationLng } : null;
  if (mentioned.length !== 1) return null;
  const { data, error } = await db.from("discovery_places").select("lat, lng").eq("id", mentioned[0]!).maybeSingle();
  return error || data?.lat == null || data.lng == null ? null : { lat: data.lat, lng: data.lng };
}

/**
 * The privacy mode of a new post, and whether it waits.
 *
 * "none" is only a choice together with `showPlaceNow`: an older media sheet
 * sends it as its starting value, without anybody having tapped it.
 */
export async function newPostMode(
  db: SupabaseClient, userId: string,
  post: PlaceFields & { locationPrivacyMode?: LocationPrivacyMode; showPlaceNow?: boolean; locationSource?: string; content?: string; entityMentions?: Mentions },
): Promise<{ mode: LocationPrivacyMode; waits: boolean; at: { lat: number; lng: number } | null }> {
  const venue = post.venueName as string | null | undefined;
  const mode = post.locationPrivacyMode ?? defaultPrivacyMode(post.locationSource ?? "none", sensitivityLevel(venue));
  const places = (post.entityMentions ?? []).filter((one) => one.type === "place");
  const at = () => positionOf(db, post, [...new Set(places.map((one) => one.id))]);
  if (mode === "delayed_until_exit") return { mode, waits: true, at: await at() };
  const chosen = post.locationPrivacyMode !== undefined && (post.locationPrivacyMode !== "none" || post.showPlaceNow === true);
  if (chosen || !(carriesPlace(post) || places.length > 0) || !(await holdsNewPosts(db, userId))) return { mode, waits: false, at: null };
  const name = venue ?? (post.locationName as string | null | undefined) ?? places.map((one) => (post.content ?? "").slice(one.startChar, one.endChar)).join(" ");
  return { mode: heldMode(name), waits: true, at: await at() };
}

/** The columns of a post that a route writes as published, when it has to wait instead. */
export function heldColumns(venueName: string | null | undefined, at: { lat?: number | null; lng?: number | null } | null, radius = 0) {
  const meters = Math.max(radius, geofenceRadius(sensitivityLevel(venueName))) + roundedPointSlackMeters(at?.lat, at?.lng);
  return {
    ...waitingColumns(at, meters),
    location_privacy_mode: heldMode(venueName),
    location_sensitivity_level: sensitivityLevel(venueName),
    geofence_radius_meters: meters,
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

/** The words of the post that Rumazi writes when somebody visits a hidden gem. They name the gem, so with a narrower choice for "Pulse posts" (`word`) they name nothing. */
export const gemVisitWords = (name: string, city: string, word: VisibilityWord | null = null): string => (word && word !== "venue_tagged" ? "Just verified a hidden gem 📍" : `Just verified a hidden gem: "${name}" in ${city} 📍`);

/**
 * Released without its place, that post does not say the place in its words either: its author
 * wrote none of them, and is promised that neither place nor town is shown. Words of their own stay.
 */
export function wordsWithoutGem(post: { category?: string | null; content?: string | null }): { content?: string } {
  const ours = post.category === "hidden_gem_checkin" && /^Just verified a hidden gem: ".*" in .* 📍$/su.test(post.content ?? "");
  return ours ? { content: "Just verified a hidden gem 📍" } : {};
}
