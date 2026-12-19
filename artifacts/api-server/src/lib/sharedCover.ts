/**
 * sharedCover: which stored cover the public share image may show.
 *
 * GET /og/:type/:id/image.png (routes/og.ts) reads the file with the service
 * client and serves it to anyone. The cover column proves nothing about the
 * file: rows from before the save routes checked it, and rows written directly
 * in the database, can name any file in our storage. So the file must belong to
 * the event or trip by its own path:
 *
 *   - it is the host's or the trip owner's upload;
 *   - it is an image generated for this event or trip;
 *   - it is a restored file recorded to the host or the trip owner;
 *   - the person who uploaded it handed the trip over with this cover on it.
 *     The proof is the same as in lib/mediaAccess.ts tripCoverOpens
 *     (lib/mediaPathOwnership.ts leftAsCoverAtHandover);
 *   - a co-host uploaded it and set it on this event. Their role is no proof,
 *     because a host can give anyone that role without asking. PATCH
 *     /events/:id writes COHOST_COVER_ACTION when the co-host saves it.
 *
 * Anything else gets the normal card without a photo, like a cover that is not
 * there. So does a read that fails.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { postMediaStorageRef } from "./media/postMediaModerationHold.js";
import { readRestoredMediaSource } from "./media/restoredMediaSource.js";
import { publicUrlFor } from "./mediaAccess.js";
import { isGeneratedImageOf, isOwnStoredFile, isServerMadePath, leftAsCoverAtHandover } from "./mediaPathOwnership.js";
import { ownerSegmentOf } from "../services/memory/memoryMediaOrigin.js";

/** event_activity_log action: this co-host put their own upload on the event as its cover. */
export const COHOST_COVER_ACTION = "cohost_cover_set";

export interface CoverHolder { type: "event" | "trip"; id: string; ownerId: string }

/** The cover as one plain `<bucket>/<path>`, or null when the share image may not show it. */
export async function shareableCover(sc: SupabaseClient, holder: CoverHolder, ref: string | null | undefined): Promise<string | null> {
  if (!ref || !holder.ownerId) return null;
  const object = postMediaStorageRef(ref);
  if (object.kind !== "object") return null;
  const { bucket, path } = object;
  const address = `${bucket}/${path}`;

  if (isGeneratedImageOf(path, holder)) return address;
  if (isServerMadePath(path)) return null;
  if (path.startsWith("_recovered/")) {
    return (await readRestoredMediaSource(sc, bucket, path))?.ownerId === holder.ownerId ? address : null;
  }
  if (isOwnStoredFile(bucket, path, holder.ownerId)) return address;

  const uploader = ownerSegmentOf(path);
  if (!uploader) return null;
  if (holder.type === "trip") return await leftAsCoverAtHandover(sc, holder.id, uploader, [...new Set([ref, address, publicUrlFor(bucket, path) ?? address])]) ? address : null;
  const { data, error } = await sc.from("event_activity_log").select("event_id").eq("event_id", holder.id).eq("action", COHOST_COVER_ACTION).eq("actor_id", uploader).limit(1);
  return !error && Array.isArray(data) && data.length > 0 ? address : null;
}
