/**
 * DiscoveryWishlistSave — the ONE write path for "save this Discovery place".
 *
 * census-discovery A21 (§56.4, §56.9 Q4, §81; register D-W10S2-5). The shared
 * Discovery card's Save button calls `POST /api/wishlist` (Discovery's bookmark
 * sync, `travel-buddy-standalone/src/services/discoveryBookmarks.ts`), and that
 * route wrote `wishlist_places` inline. A Telegraph action on the same object
 * must perform the SAME canonical write through the owning domain — Telegraph
 * spec §30A.11 *"tap -> command -> owning domain authorization/write"* — and a
 * second inline upsert in Telegraph would be a second writer of Discovery's
 * truth. So the write moved here, unchanged, and both callers use it:
 *
 *   POST /api/wishlist                 (routes/wishlist.ts)
 *   Telegraph `discovery_save_place`   (services/telegraph/actionRegistry.ts)
 *
 * The row, its conflict key and its payload are byte-for-byte what the route
 * wrote. The popularity side effect for an OSM place (`trackOsmPlaceSave`,
 * non-blocking) runs in the wishlist route and after Telegraph confirms its
 * final authorization check. Both paths use the same popularity recorder.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** Overpass element ids Discovery serves as place ids (`node/123`, `way/9`, `relation/4`). */
export const DISCOVERY_OSM_PLACE_ID = /^(node|way|relation)\/\d+$/;

export function discoveryOsmPlaceId(placeId: string): string | null {
  const id = placeId.replace(/^osm\//, "");
  return DISCOVERY_OSM_PLACE_ID.test(id) ? id : null;
}

export interface DiscoveryPlaceSave {
  placeId: string;
  placeData: Record<string, unknown>;
  listId: string;
}

export interface CreatedDiscoveryBookmark {
  id: string;
  savedAt: string;
}

export type DiscoveryPlaceSaveResult =
  | { ok: true; createdBookmark?: CreatedDiscoveryBookmark }
  | { ok: false; message: string };

/** A shared-card Save preserves a bookmark the traveler already owns. Direct wishlist edits still update it. */
export async function saveDiscoveryPlace(
  client: SupabaseClient,
  userId: string,
  save: DiscoveryPlaceSave,
  opts: { preserveExisting?: boolean } = {},
): Promise<DiscoveryPlaceSaveResult> {
  const write = client.from("wishlist_places").upsert({
    user_id: userId,
    place_id: save.placeId,
    place_data: save.placeData,
    list_id: save.listId,
    saved_at: new Date().toISOString(),
  }, { onConflict: "user_id,place_id,list_id", ignoreDuplicates: opts.preserveExisting === true });
  const { data, error } = opts.preserveExisting ? await write.select("id,saved_at") : await write;
  if (error) return { ok: false, message: error.message };
  let createdBookmark: CreatedDiscoveryBookmark | undefined;
  if (opts.preserveExisting) {
    if (Array.isArray(data) && data.length === 0) return { ok: true };
    const inserted = Array.isArray(data) && data.length === 1 ? data[0] : null;
    if (!inserted || typeof inserted.id !== "string" || typeof inserted.saved_at !== "string") {
      return { ok: false, message: "Could not verify the inserted bookmark." };
    }
    createdBookmark = { id: inserted.id, savedAt: inserted.saved_at };
  }
  return { ok: true, createdBookmark };
}

/** Remove one save from one list. The route's DELETE and Telegraph's compensate both mean this. */
export async function unsaveDiscoveryPlace(
  client: SupabaseClient,
  userId: string,
  placeId: string,
  listId: string,
  expected?: CreatedDiscoveryBookmark,
): Promise<{ ok: true } | { ok: false; message: string }> {
  let remove = client
    .from("wishlist_places")
    .delete()
    .eq("user_id", userId)
    .eq("place_id", placeId)
    .eq("list_id", listId);
  if (expected) remove = remove.eq("id", expected.id).eq("saved_at", expected.savedAt);
  const { error } = await remove;
  if (error) return { ok: false, message: String((error as { message?: string }).message ?? "wishlist_places delete failed") };
  return { ok: true };
}
