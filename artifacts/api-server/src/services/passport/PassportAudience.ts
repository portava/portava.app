/**
 * Who may open somebody's passport.
 *
 * Every way into another person's passport asks this one question first: the
 * card with all of it, its journeys, contributions and shared context, its
 * memories and stamps, and the photo of a memory in it. What an open passport
 * then shows of itself is up to the owner's further choices
 * (PassportPrivacyGuard, `loadCollectionVisibility`).
 *
 * A person says who their passport is for in three places: the privacy screen
 * (`profile_privacy_settings.profile_visibility`), the switch "Public Passport"
 * (`profiles.passport_visibility`), and `profiles.is_private`, which the privacy
 * screen keeps in step. The strictest of the three counts, as in the global feed
 * (routes/posts.ts). A settings row that says "public" does not take the switch
 * back: the row is stored as soon as the privacy screen is opened.
 *
 *   private          its friends: a friendship is something the owner agreed to
 *   followers only   its friends and its followers
 *
 * The account, a block and the settings row are read by
 * `resolveProfileVisibility`, as on the pages of a profile, and what it cannot
 * read is closed there. A read of this module that fails is an error, which is
 * neither "open" nor "this passport is private".
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizedFriendshipPair } from "../../lib/friendDecisions.js";
import { resolveProfileVisibility } from "../../lib/profileVisibility.js";

/** `open`, or why not: it is kept to friends or followers, one of the two blocked the other, or the account is not in use. */
export type PassportAudience = "open" | "private" | "blocked" | "unavailable";

/** `viewerId` is null for somebody who is not signed in. The owner is always let in. */
export async function passportAudience(
  sc: SupabaseClient,
  ownerId: string,
  viewerId: string | null,
): Promise<PassportAudience> {
  if (viewerId === ownerId) return "open";
  const { data: profile, error } = await sc
    .from("profiles")
    .select("is_private, passport_visibility, account_status")
    .eq("id", ownerId)
    .maybeSingle();
  if (error) throw new Error(`Passport audience: the profile could not be read (${error.message})`);
  if (!profile) return "unavailable";

  const { visibility } = await resolveProfileVisibility(sc, viewerId, ownerId, profile);
  if (visibility === "blocked" || visibility === "unavailable") return visibility;
  if (visibility === "limited_preview") return "private";

  const forFriends = profile.is_private === true || profile.passport_visibility === "private";
  if (!forFriends && profile.passport_visibility !== "followers_only") return "open";
  if (!viewerId) return "private";

  const [a, b] = normalizedFriendshipPair(viewerId, ownerId);
  const friendship = await sc.from("user_friendships").select("user_a").eq("user_a", a).eq("user_b", b).maybeSingle();
  if (friendship.error) throw new Error(`Passport audience: the friendship could not be read (${friendship.error.message})`);
  if (friendship.data) return "open";
  if (forFriends) return "private";

  const follow = await sc.from("user_follows").select("follower_id").eq("follower_id", viewerId).eq("following_id", ownerId).maybeSingle();
  if (follow.error) throw new Error(`Passport audience: the follow could not be read (${follow.error.message})`);
  return follow.data ? "open" : "private";
}
