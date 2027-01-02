/**
 * mediaPathOwnership: a file belongs to the person its path names.
 *
 * Uploads are stored under the uploader's own id (`<uid>/...`, or
 * `stories|memories|avatars|covers/<uid>/...`), so the path says whose file it
 * is. A row that only mentions the path says nothing about that. Two questions
 * follow from the rule, and every caller asks one of them here:
 *
 *   - may this reference be SAVED on something this person owns?
 *     Yes, unless it names another person's file.
 *   - may this file be REMOVED on this person's account?
 *     Only when the path names this person.
 *
 * They are not opposites. A path that names nobody (a cover from before uploads
 * carried an owner) may be saved, as before, but nobody may remove it as their
 * own.
 *
 * Files the server makes name nobody either, but they are not free to take: a
 * generated image names the trip, event or place it was made for, and may be
 * saved on that one only.
 *
 * The rule itself is classifyMemoryMediaUrl's, which is mediaAccess.ts
 * ownerFromPath restated. postMediaStorageRef only turns the spellings of one
 * address (bare path, app media address, storage address) into one path first.
 * Pure: no reads, so an outage cannot change the answer.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { classifyMemoryMediaUrl, OUR_STORAGE_BUCKETS, ownerSegmentOf } from "../services/memory/memoryMediaOrigin.js";
import { postMediaStorageRef } from "./media/postMediaModerationHold.js";
import { isExactObjectPath } from "./mediaUrl.js";

/** The path is the place it seems to be: the storage client's request would change nothing in it (lib/mediaUrl.ts). */
export function isRegularPath(path: string): boolean {
  return isExactObjectPath("post-media", path);
}

/** Whether the object at `bucket`/`path` is `userId`'s own file. An irregular path is nobody's. */
export function isOwnStoredFile(bucket: string, path: string, userId: string): boolean {
  if (!(OUR_STORAGE_BUCKETS as readonly string[]).includes(bucket) || !isExactObjectPath(bucket, path)) return false;
  return ownerSegmentOf(path)?.toLowerCase() === userId.toLowerCase();
}

/** The same for a stored reference in any of its spellings. An outside address is not a stored file. */
export function isOwnStoredRef(ref: string | null | undefined, userId: string): boolean {
  const object = ref ? postMediaStorageRef(ref) : null;
  return object?.kind === "object" && isOwnStoredFile(object.bucket, object.path, userId);
}

/** `<bucket>/<path>` for a reference to our own storage in any of its spellings; anything else unchanged. */
export function storedFileAddress(ref: string): string {
  const object = postMediaStorageRef(ref);
  return object.kind === "object" ? `${object.bucket}/${object.path}` : ref;
}

/** The trip, event or place something is saved on. */
export interface MediaEntity { type: "trip" | "event" | "place"; id: string }

/**
 * Folders only the server writes to. Their files belong to the thing they were
 * made for, whatever a row or a media record says. `_recovered/` is not one of
 * them: a restored file is a person's upload, and its media record says whose.
 */
const SERVER_MADE_FOLDERS = new Set(["generated-visuals", "synthetic-dubbing", "manual-captions", "_retained"]);

export function isServerMadePath(path: string): boolean {
  return SERVER_MADE_FOLDERS.has(path.split("/")[0]!.toLowerCase());
}

/** Whether `path` is an image generated for exactly this trip, event or place (lib/visuals/service.ts writes the path). */
export function isGeneratedImageOf(path: string, entity: MediaEntity): boolean {
  const [folder, type, id, ...file] = path.split("/");
  return folder === "generated-visuals" && type === entity.type && id?.toLowerCase() === entity.id.toLowerCase()
    && file.length > 0 && isRegularPath(path);
}

/**
 * Whether `ref` is a file this person may not save, because its path names
 * somebody else. `alreadyStored` is the value the row holds now: an edit screen
 * sends every field back, so the file that is already there is not a new claim
 * and the other fields stay editable. `entity` is what the file is saved on:
 * its own generated image is accepted, every other server-made file is refused.
 *
 * A reference into our own storage that is not a clean path is refused too: no
 * upload returns one, and nothing can say whose it is.
 */
export function namesAnotherPersonsFile(
  ref: string | null | undefined,
  userId: string,
  alreadyStored?: string | null,
  entity?: MediaEntity,
): boolean {
  if (!ref) return false;
  const address = storedFileAddress(ref);
  if (alreadyStored && address === storedFileAddress(alreadyStored)) return false;
  const object = postMediaStorageRef(ref);
  if (object.kind === "object" && isServerMadePath(object.path)) return !(entity && isGeneratedImageOf(object.path, entity));
  if (object.kind === "object") { const owner = ownerSegmentOf(object.path); return owner !== null && owner.toLowerCase() !== userId.toLowerCase(); }
  return object.kind === "unclean" || classifyMemoryMediaUrl(address, userId).verdict === "foreign_storage";
}

/** What a save route answers. Names no one. */
export const OTHER_PERSONS_FILE_REFUSAL = "That photo or video is someone else's upload. Upload your own, then save.";

/** The owner that the media record of this file names, for a path that names nobody. Null: no record, or one without an owner. */
export async function recordedOwnerOf(sc: SupabaseClient, bucket: string, path: string): Promise<string | null | "unreadable"> {
  try {
    const { data, error } = await sc.from("media_assets").select("owner_user_id").eq("storage_bucket", bucket).eq("storage_path", path).maybeSingle();
    return error ? "unreadable" : ((data as { owner_user_id?: string | null } | null)?.owner_user_id ?? null);
  } catch { return "unreadable"; }
}

/**
 * Whether `uploader` left this very file on the trip as its cover when they
 * handed the trip over. Only the organiser of the moment can make the offer,
 * and only public.trip_kernel_execute writes trip_events, so the offer says the
 * trip was theirs. It says nothing about files: without more, every file of
 * theirs would count on that trip. The events that carry the whole trip row
 * (created, updated, completed, cover set) carry the cover it had, so:
 *
 *   - a row in which the uploader was the organiser and this file the cover proves it;
 *   - a trip whose history holds no such row from before the offer (it was made
 *     before the trip kernel kept one) can not show which cover there was. There
 *     the offer alone counts, as before.
 *
 * `refs` are the spellings the cover may have been stored in. Any failed read
 * proves nothing.
 */
export async function leftAsCoverAtHandover(sc: SupabaseClient, tripId: string, uploader: string, refs: readonly string[]): Promise<boolean> {
  const FAMILY = "payload_json->>family", COVER = "payload_json->result->>cover_url", ROW = "payload_json->result->>owner_id";
  try {
    const offer = await sc.from("trip_events").select("sequence").eq("trip_id", tripId).eq("type", "trip.organizer_offer").eq("actor_user_id", uploader)
      .order("sequence", { ascending: false }).limit(1);
    if (offer.error || !offer.data?.length) return false;
    const set = await sc.from("trip_events").select("event_id").eq("trip_id", tripId).eq(FAMILY, "trip").eq(ROW, uploader).in(COVER, [...refs]).limit(1);
    if (set.error) return false;
    if (set.data.length > 0) return true;
    const rows = await sc.from("trip_events").select("event_id").eq("trip_id", tripId).eq(FAMILY, "trip").lt("sequence", offer.data[0]!.sequence).not(ROW, "is", null).limit(1);
    return !rows.error && rows.data.length === 0;
  } catch { return false; }
}
