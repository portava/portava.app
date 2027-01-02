/**
 * Who may see a stamp that is earned now: what the person chose under "Default
 * stamp visibility", and never more than the definition of the stamp allows.
 *
 * The choice has four words (public, circle_only, trip_crew, private); a row of
 * `user_stamps` knows public, friends_only and private. Circle only and Trip crew
 * become private. friends_only would be another group than the one the person
 * named: friends are not the circle, and isVisibleV2 also shows such a stamp to
 * everybody who is on a trip with the person. The page says so, and the person
 * can open each stamp by hand.
 *
 * City stamps are always public, as the page says. Here that is a definition of
 * the type `city`; a milestone about cities ("City Explorer") is not one.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { errorText, logger } from "../../lib/logger.js";

/** What the person allows at most. A choice that cannot be read, or that nobody knows, allows nobody. */
async function chosenStampVisibility(sc: SupabaseClient, userId: string): Promise<"public" | "private"> {
  try {
    const { data, error } = await sc
      .from("passport_visibility_preferences")
      .select("default_stamp_visibility")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw error;
    const chosen = (data as { default_stamp_visibility?: string | null } | null)?.default_stamp_visibility ?? "public";
    return chosen === "public" ? "public" : "private";
  } catch (err) {
    // A private stamp can be opened later. A public one cannot be taken back from those who saw it.
    logger.error({ err: errorText(err), userId }, "the default stamp visibility could not be read; the stamp is stored as private");
    return "private";
  }
}

export async function newStampVisibility(
  sc: SupabaseClient, userId: string, definition: { stamp_type?: string | null; visibility_default?: string | null },
): Promise<string> {
  const allowed = definition.visibility_default ?? "public";
  if (allowed === "private" || definition.stamp_type === "city") return allowed;
  return (await chosenStampVisibility(sc, userId)) === "public" ? allowed : "private";
}
