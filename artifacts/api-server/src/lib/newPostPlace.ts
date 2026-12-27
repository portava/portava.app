/**
 * The place of a post that is being made: what is decided BEFORE the post is
 * stored, for POST /posts and POST /postcards alike.
 *
 *   - A word that the person CHOSE, for this post or for all their posts ("Pulse
 *     posts" in the location settings), and that shows no place: a post that is
 *     out at once is stored as `hidden`. Then the readers inside the database
 *     leave it out of every list by town as well. The columns of the place stay in
 *     the author's own post; others are never given them.
 *   - Sharing that is PAUSED or OFF is no such word. It ends again, so it is asked
 *     for whenever the post is read (lib/postPlaceWordRead.ts) and never stored.
 *   - A post that waits keeps its mode, which says when it goes out. Its word is
 *     read then.
 *   - Settings that CANNOT BE READ: null, and the caller refuses before anything is
 *     stored (PLACE_SETTINGS_UNREAD). Showing the place could break a choice, and
 *     hiding it would be for good while the composer said something else. Nothing
 *     is lost by asking again. A post that waits is taken: nobody sees it now.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadPreferences, type UserLocationPreferences } from "../services/location/LocationPermissionService.js";
import type { VisibilityWord } from "./locationPreferenceWords.js";
import { wordHidesTown } from "./postPlaceWord.js";
import type { LocationPrivacyMode } from "./postSchemas.js";

export const PLACE_SETTINGS_UNREAD = "Your location settings could not be read, so nothing was posted. Please try again.";

export interface NewPostPlace {
  /** The mode to store. */
  mode: LocationPrivacyMode;
  /** For the geo tag of the post; null: not known, and then it gets none. Undefined: not asked, there is no place to show. */
  settings?: UserLocationPreferences | null;
}

export async function placeOfNewPost(db: SupabaseClient, authorId: string, post: {
  mode: LocationPrivacyMode; placed: boolean; waits: boolean;
  /** A word sent for this one post: it can only narrow. */
  asked?: VisibilityWord | null;
}): Promise<NewPostPlace | null> {
  const { mode, asked } = post, waits = post.waits || mode.startsWith("delayed_");
  if (!post.placed || mode === "hidden") return { mode };
  const settings = await loadPreferences(db, authorId);
  if (settings.degraded) return waits ? { mode, settings: null } : null;
  if (waits) return { mode, settings };
  if (wordHidesTown(asked) || wordHidesTown(settings.pulseVisibility)) return { mode: "hidden", settings };
  return { mode: mode === "none" && asked && asked !== "venue_tagged" ? "city_only" : mode, settings };
}
