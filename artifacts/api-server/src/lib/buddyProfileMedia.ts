/**
 * The photos and the intro video on a Buddy profile are the Buddy's own: a file
 * whose path names another person, or an image the server made for something
 * else, may not be saved there. The three routes that write these columns ask
 * here. What the profile holds already may be sent back, so it is read before
 * refusing.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendError } from "./http.js";
import { namesAnotherPersonsFile, OTHER_PERSONS_FILE_REFUSAL } from "./mediaPathOwnership.js";

/** `sent` holds the request's fields as they came: a string, a list or nothing. True: the answer was sent. */
export async function refuseOthersBuddyMedia(
  res: Parameters<typeof sendError>[0], sc: SupabaseClient, userId: string, sent: unknown[],
): Promise<boolean> {
  const refs = sent.flat().filter((ref): ref is string => typeof ref === "string" && namesAnotherPersonsFile(ref, userId));
  if (refs.length === 0) return false;
  const { data, error } = await sc.from("rent_buddy_profiles").select("cover_photo_url, gallery_urls, intro_video_url").eq("user_id", userId).maybeSingle();
  if (error) { sendError(res, "degraded_unavailable", "We could not read your Buddy profile right now. Please try again shortly."); return true; }
  const stored = [data?.cover_photo_url, data?.intro_video_url, data?.gallery_urls].flat().filter((ref): ref is string => typeof ref === "string");
  if (refs.every((ref) => stored.some((there) => !namesAnotherPersonsFile(ref, userId, there)))) return false;
  sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL);
  return true;
}
