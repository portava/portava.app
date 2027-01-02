/**
 * What `location_preferences` stores, and what it means.
 *
 * The table came with column defaults and words of its own, and they are not the
 * ones this server and the app work with:
 *
 *   location_mode            DEFAULT 'city'       the app knows 'city_only'
 *   trusted_circle_share     DEFAULT true         a person without a row is shown "off"
 *   safe_return_enabled      DEFAULT false        a person without a row is shown "on"
 *   pulse_/discovery_…       DEFAULT 'everyone'   who may see; the app says how exactly,
 *                            CHECK everyone | circle | trip_members | nobody
 *
 * So a row is never left to the column defaults: `ensureLocationPreferences`
 * writes what the person was shown. And a stored word is translated here, on the
 * way out and on the way in, never by each reader for itself.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const LOCATION_MODES = ["off", "city_only", "nearby", "live_during_activity", "trusted_circle_live"] as const;
export type StoredLocationMode = (typeof LOCATION_MODES)[number];
export const VISIBILITY_WORDS = ["city_only", "neighborhood", "venue_tagged", "exact_hidden", "no_location"] as const;
export type VisibilityWord = (typeof VISIBILITY_WORDS)[number];

/** The settings of somebody who has not chosen anything: what GET answers without a row. */
export const NEW_LOCATION_PREFERENCES = {
  location_mode: "city_only",
  sharing_paused: false,
  safe_return_enabled: true,
  trusted_circle_share: false,
  hotel_blur_enabled: true,
} as const;

/** Makes the row of a person who has none, with the settings they were shown. An existing row is left as it is. */
export async function ensureLocationPreferences(db: SupabaseClient, userId: string): Promise<{ error: { message: string; code?: string } | null }> {
  const { error } = await db.from("location_preferences").upsert(
    { user_id: userId, ...NEW_LOCATION_PREFERENCES } as never, { onConflict: "user_id", ignoreDuplicates: true });
  return { error };
}

/** 'city' is the column's old word for 'city_only'. A word nobody can choose any more ('precise') counts as the narrowest that still shares. */
export function locationModeInUse(stored: unknown): StoredLocationMode {
  return (LOCATION_MODES as readonly unknown[]).includes(stored) ? (stored as StoredLocationMode) : "city_only";
}

/**
 * The person's own choice of how exactly they are shown; null: as the mode says.
 * 'everyone' limits nobody and says nothing about how exactly, so it is no choice.
 * 'circle', 'trip_members' and any word unknown here ask for less than a public
 * page can keep to, so there they count as hidden, like 'nobody'.
 */
export function visibilityInUse(stored: unknown): VisibilityWord | null {
  if (stored === null || stored === undefined || stored === "everyone") return null;
  return (VISIBILITY_WORDS as readonly unknown[]).includes(stored) ? (stored as VisibilityWord) : "no_location";
}

/** The word to store for a choice. The two that the table has always had a word for are stored as that word. */
export function visibilityToStore(chosen: VisibilityWord | null): string {
  return chosen === null ? "everyone" : chosen === "no_location" ? "nobody" : chosen;
}
