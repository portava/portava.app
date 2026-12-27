/**
 * The place of a post that is being made: what is decided BEFORE the post is
 * stored, for POST /posts and POST /postcards alike.
 *
 *   - A word that the person CHOSE, for this post or for all their posts ("Pulse
 *     posts" in the location settings), and that shows no place: a post that is
 *     out at once is stored as `hidden`. Then the readers inside the database
 *     leave it out of every list by town as well. The columns of the place stay in
 *     the author's own post; others are never given them.
 *   - A chosen word that shows the town but not the venue: the post is stored as
 *     `city_only`, also one that waits. The word in its geo tag alone would not
 *     last: it looks the same as a default one, which gives way when the person
 *     goes back to "Default" (wordInForce).
 *   - Sharing that is PAUSED or OFF is no such word. It ends again, so it is asked
 *     for whenever the post is read (lib/postPlaceWordRead.ts) and never stored.
 *   - Any other post that waits keeps its mode, which says when it goes out. Its
 *     word is read then.
 *   - Settings that CANNOT BE READ: null, and the caller refuses before anything is
 *     stored (PLACE_SETTINGS_UNREAD). Showing the place could break a choice, and
 *     hiding it would be for good while the composer said something else. Nothing
 *     is lost by asking again. A post that waits is taken: nobody sees it now.
 *   - Beside the place where the person stays ("Privacy blur near stays", on unless
 *     it was switched off) the venue is not shown to others, now or later. The post
 *     is stored as `city_only`, its word is `neighborhood`, and the answer says so
 *     (`exactPlaceHidden`). When the check cannot be made, the same. It is not
 *     asked where a chosen word keeps the venue back anyway.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadPreferences, type UserLocationPreferences } from "../services/location/LocationPermissionService.js";
import type { VisibilityWord } from "./locationPreferenceWords.js";
import { checkNearPrivateStay, type MaybePoint } from "../services/location/GeoZoneService.js";
import { logger } from "./logger.js";
import { wordHidesTown, wordHidesVenue } from "./postPlaceWord.js";
import type { LocationPrivacyMode } from "./postSchemas.js";

export const PLACE_SETTINGS_UNREAD = "Your location settings could not be read, so nothing was posted. Please try again.";

export interface NewPostPlace {
  /** The mode to store. */
  mode: LocationPrivacyMode;
  /** For the geo tag of the post; null: not known, and then it gets none. Undefined: not asked, there is no place to show. */
  settings?: UserLocationPreferences | null;
  /** For the geo tag as well; undefined: not asked. */
  nearStay?: boolean;
  /** For the answer to the author, whose own post still shows the venue. */
  exactPlaceHidden?: ExactPlaceHidden;
}
export type ExactPlaceHidden = "near_stay" | "near_stay_unknown";

export async function placeOfNewPost(db: SupabaseClient, authorId: string, post: {
  mode: LocationPrivacyMode; placed: boolean; waits: boolean;
  /** A word sent for this one post: it can only narrow. */
  asked?: VisibilityWord | null;
  /** What was tagged, and where the phone was. */
  points: readonly MaybePoint[];
}): Promise<NewPostPlace | null> {
  const { mode, asked } = post, waits = post.waits || mode.startsWith("delayed_");
  if (!post.placed || mode === "hidden") return { mode };
  const read = await loadPreferences(db, authorId), settings = read.degraded ? null : read;
  if (!settings && !waits) return null;
  if (!waits && (wordHidesTown(asked) || wordHidesTown(settings?.pulseVisibility))) return { mode: "hidden", settings };
  if (mode !== "city_only" && !wordHidesVenue(asked) && !wordHidesVenue(settings?.pulseVisibility) && settings?.hotelBlurEnabled !== false) {
    const stay = await checkNearPrivateStay(db, authorId, post.points);
    if (stay.near === "unknown") logger.warn({ authorId, reason: stay.reason }, "whether a new post is beside a stay is unknown; its exact place is withheld");
    if (stay.near !== false) return { mode: mode === "none" || waits ? "city_only" : mode, settings, nearStay: true, exactPlaceHidden: stay.near === true ? "near_stay" : "near_stay_unknown" };
  }
  const chosen = [asked, settings?.pulseVisibility], townOnly = chosen.some(wordHidesVenue) && !chosen.some(wordHidesTown);
  return { mode: townOnly && (mode === "none" || waits) ? "city_only" : mode, settings, nearStay: false };
}

/** The same notice for an answer that was lost. Whether the check had failed is not kept, so it says only that the post counts as near. */
export async function exactPlaceHiddenOf(db: SupabaseClient, postId: string): Promise<ExactPlaceHidden | undefined> {
  const { data, error } = await db.from("pulse_geo_tags").select("hotel_blur_applied").eq("post_id", postId).eq("hotel_blur_applied", true).limit(1);
  return !error && data?.length ? "near_stay" : undefined;
}
