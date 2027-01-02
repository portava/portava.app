/**
 * PulseGeoTagService
 *
 * Writes a `pulse_geo_tags` row when a Pulse post is created.
 *   1. The word is the one the person chose, for this post or for all of them.
 *   2. Near private stay + hotelBlurEnabled → cap visibility to `neighborhood`
 *   3. `locationMode = off` and `sharingPaused` are NOT stored: they end again, and
 *      every reader asks for them (lib/postPlaceWordRead.ts). The tag says what
 *      holds when sharing is on. No client can read the words of a tag: 3363
 *      leaves them its id, its post, its author and its time.
 *
 * PRIVACY: exact coordinates are NEVER stored in pulse_geo_tags.
 * Only public-safe text labels (city, district, country, venue_name) are written.
 *
 * Called fire-and-forget from POST /posts so it never blocks the post response.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  loadPreferences,
  effectivePulseVisibility,
  type PulseVisibility, type UserLocationPreferences,
} from "./LocationPermissionService";
import { checkNearPrivateStay } from "./GeoZoneService";
import { logger as rootLogger } from "../../lib/logger";
import { narrowerWord, postPlaceForViewer } from "../../lib/postPlaceWord.js";

const logger = rootLogger.child({ service: "PulseGeoTagService" });

export interface PulseGeoTagInput {
  postId: string;
  userId: string;
  /** User's actual GPS coordinates — used only for hotel-blur check; never stored. */
  userGpsLat?: number | null;
  userGpsLng?: number | null;
  /** Public city-level labels to store. */
  locationCity?: string | null;
  locationCountry?: string | null;
  locationDistrict?: string | null;
  locationCountryCode?: string | null;
  venueName?: string | null;
  /**
   * Per-post visibility override from the user at posting time.
   * This can only REDUCE precision below the user's preference default;
   * it can never increase it above what the preferences allow.
   */
  locationVisibilityOverride?: PulseVisibility | null;
  /** The settings that the post was stored by (lib/newPostPlace.ts); null: they were unreadable, so no word is stored. */
  settings?: UserLocationPreferences | null;
  /** Whether it was made beside a stay of its author, or this is unknown: decided before the post was stored. Undefined: asked here. */
  nearStay?: boolean;
}


/**
 * Write a pulse_geo_tags row for `postId`.
 * Best-effort — throws are swallowed; a failure must not corrupt the post.
 */
export async function writePulseGeoTag(
  db: SupabaseClient,
  input: PulseGeoTagInput,
): Promise<void> {
  const {
    postId, userId,
    userGpsLat, userGpsLng,
    locationCity, locationCountry, locationDistrict, locationCountryCode, venueName,
  } = input;

  try {
    // 1. Load user's location preferences.
    //
    // `prefs.degraded` means these are NOT the user's stored settings — the
    // preferences row could not be read and loadPreferences fell back CLOSED.
    // The branch below then writes the no_location stub; this log is what makes the
    // reason visible to an operator instead of the post merely looking un-tagged.
    // Only a post that shows no place comes here without its settings: for any
    // other one the route has read them, or refused (lib/newPostPlace.ts).
    if (input.settings === null && !input.nearStay) return;
    const prefs = input.settings ?? (input.nearStay ? null : await loadPreferences(db, userId));
    if (prefs?.degraded) {
      logger.error(
        { postId, userId, reason: prefs.degradedReason },
        "location preferences unreadable — geo-tagging this post as no_location; the user's stored sharing settings were NOT applied",
      );
    }

    // 2. Settings that nobody could read: a no_location stub. The post exists but
    //    carries no discoverable location context.
    if (prefs?.degraded) {
      const { error: stubError } = await db.from("pulse_geo_tags").insert({
        post_id:             postId,
        user_id:             userId,
        location_visibility: "no_location",
        hotel_blur_applied:  false,
      });
      if (stubError) logger.warn({ err: stubError, postId }, "no_location stub insert failed (non-fatal)");
      return;
    }

    // 3. Compute the effective visibility from mode + explicit preference
    //    as it holds when sharing is on ("off" has no word of its own then: the town).
    //    Beside a stay the blur below is the word, or a narrower one that was chosen.
    let visibility: PulseVisibility = !prefs || input.nearStay ? prefs?.pulseVisibility ?? "neighborhood" : effectivePulseVisibility({ ...prefs, sharingPaused: false, locationMode: prefs.locationMode === "off" ? "city_only" : prefs.locationMode });

    // Per-post override: pick the LESS precise of (pref default, per-post override).
    // Users can reduce precision at posting time; they cannot exceed their mode default.
    if (input.locationVisibilityOverride != null) visibility = narrowerWord(input.locationVisibilityOverride, visibility);
    let hotelBlurApplied = false;

    // 4. Hotel / private-stay blur:
    //    If the post was made within ~200m of where the person stays on a trip, and hotel
    //    blur is enabled, cap the stored visibility to neighborhood (city block granularity).
    if (input.nearStay || (input.nearStay === undefined && prefs?.hotelBlurEnabled && userGpsLat != null && userGpsLng != null)) {
      const nearStay = input.nearStay ? { near: true as const } : await checkNearPrivateStay(db, userId, [{ lat: userGpsLat, lng: userGpsLng }]);
      // `unknown` blurs. The check whose whole job is to stop a post from
      // naming where someone sleeps does not get to be skipped because the
      // table it reads was unavailable — the cost of blurring when the user was
      // NOT at their hotel is a slightly coarser pin on one post; the cost of
      // the other direction is publishing their accommodation.
      if (nearStay.near !== false) {
        visibility = narrowerWord(visibility, "neighborhood"); // exact_hidden names no area, so it stays
        hotelBlurApplied = true;
        if (nearStay.near === "unknown") {
          logger.warn(
            { postId, userId, reason: nearStay.reason },
            "private-stay proximity unreadable — applying hotel blur anyway",
          );
        }
      }
    }

    // 5. Write the tag — only public text labels, never coordinates, and only the
    //    labels that the word allows. With no word chosen the setting is "Default":
    //    then the composer, which says on screen what others will see of this one
    //    place, decides (lib/postPlaceWordRead.ts), and the labels are kept.
    const limited = prefs?.pulseVisibility != null || input.locationVisibilityOverride != null || hotelBlurApplied;
    const labels = postPlaceForViewer({
      city:         locationCity        ?? null,
      district:     locationDistrict    ?? null,
      country:      locationCountry     ?? null,
      country_code: locationCountryCode ?? null,
      venue_name:   venueName           ?? null,
    }, limited ? visibility : null, false);
    const { error: tagError } = await db.from("pulse_geo_tags").insert({
      post_id:             postId,
      user_id:             userId,
      location_visibility: visibility,
      city:                labels.city,
      district:            labels.district,
      country:             labels.country,
      country_code:        labels.country_code,
      venue_name:          labels.venue_name,
      hotel_blur_applied:  hotelBlurApplied,
    });
    if (tagError) logger.warn({ err: tagError, postId }, "pulse_geo_tag insert failed (non-fatal)");
  } catch (err) {
    // Non-fatal — pulse_geo_tag failure must never corrupt the post
    logger.warn({ err, postId }, "writePulseGeoTag threw (non-fatal)");
  }
}
