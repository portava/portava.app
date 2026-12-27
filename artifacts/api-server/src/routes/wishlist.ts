import { PROVIDER_REF_LIST, savedPlaceLibrary, fileSavedPlaceForOwner } from "../lib/savedPlaceLibrary.js";
import { Router } from "express";
import { provenanceStamp } from "../lib/placeProvenance.js";
import { z } from "zod";
import { logger as rootLogger } from "../lib/logger.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { patchOsmSavedCount } from "./discovery.js"; import { saveDiscoveryPlace } from "../services/discovery/DiscoveryWishlistSave.js"; import { openSavedCopies } from "../services/hiddenGems/gemPlanItems.js"; import { CIRCLE_UNREADABLE } from "../services/hiddenGems/gemViewer.js";

const wishlistLogger = rootLogger.child({ route: "wishlist" });

const router = Router();

/**
 * Matches Overpass OSM element IDs used as place IDs in the Discovery API.
 * Examples: "node/12345678", "way/987654", "relation/42"
 */
const OSM_ID_RE = /^(node|way|relation)\/\d+$/;

/**
 * Track a save for an OSM place in discovery_places so that the popular sort
 * can use real save counts instead of relying solely on the OSM rating field.
 *
 * On first save:  upserts a lightweight discovery_places row (source="osm") and
 *                 records the user in discovery_place_saves.
 * On repeat save: the discovery_place_saves upsert is a no-op (onConflict), so
 *                 saved_count is only incremented once per unique user.
 *
 * Failures are non-blocking — the wishlist upsert already succeeded when this
 * is called, so we log and return without surfacing an error to the client.
 */
export async function trackOsmPlaceSave(
  userId: string,
  osmId: string,
  placeData: Record<string, unknown>,
): Promise<void> {
  const svc = getServiceClient();
  if (!svc) return;

  // Non-blocking — wishlist save already committed; failures are logged, never thrown.
  const name       = typeof placeData["name"]     === "string" ? placeData["name"]     : osmId;
  const category   = typeof placeData["category"] === "string" ? placeData["category"] : "places";
  const placeType  = typeof placeData["type"]     === "string" ? placeData["type"]     : null;
  const lat        = typeof placeData["lat"]       === "number" ? placeData["lat"]       : null;
  const lng        = typeof placeData["lng"]       === "number" ? placeData["lng"]       : null;

  const source = (await provenanceStamp(svc, "osm")).source_id ?? null;
  if (await reconcileBookmark(svc, userId, osmId, { name, category, type: placeType, lat, lng }, source)) return;
  // Older databases without 4086 retain the compatibility path.
  const { error: upsertError } = await svc
    .from("discovery_places")
    .upsert(
      {
        osm_id:     osmId,
        name,
        city:       "",           // OSM rows track popularity only; city="" keeps them out of city-filtered queries
        place_type: placeType ?? "place",
        category,
        source:     "osm",

        // Written as an explicit key rather than `...(await provenanceStamp(…))`.
        // The spread made this payload statically unresolvable, so
        // check:write-path-columns could not verify ANY column here against the
        // live schema — the site was a blind spot, and the check fails on new
        // blind spots by design. provenanceStamp can only ever contribute
        // source_id ({ source_id } or {}), and source_id is nullable with no
        // default, so writing NULL is equivalent to omitting the key.
        source_id:  source,
        status:     "active",
        saved_count: 0,
        lat,
        lng,
      },
      { onConflict: "osm_id", ignoreDuplicates: true },
    );
  if (upsertError) {
    wishlistLogger.warn({ err: upsertError, osmId }, "trackOsmPlaceSave: discovery_places upsert failed (non-blocking)");
    return;
  }

  // Step 2: Look up the UUID assigned to this OSM place.
  const { data: dpRow, error: lookupError } = await svc
    .from("discovery_places")
    .select("id, saved_count")
    .eq("osm_id", osmId)
    .maybeSingle();

  if (lookupError) {
    wishlistLogger.warn({ err: lookupError, osmId }, "trackOsmPlaceSave: discovery_places lookup failed (non-blocking)");
    return;
  }
  if (!dpRow) return;

  // Step 3: record this person's save and count it. discovery_save_community_place
  // (4355) inserts the (user_id, place_id) row and adds one to saved_count in one
  // transaction, and adds nothing when the row is already there. So two people who
  // save at once are both counted, and a request that stops in the middle leaves
  // neither the row nor the count: the next save does both. A database without
  // 4355 takes the two-statement way at the end of this file.
  const placeId = (dpRow as any).id as string;
  const seen    = Number((dpRow as any).saved_count ?? 0);
  let newCount: number | null = null;
  const { error: saveError } = await svc.rpc("discovery_save_community_place", {
    actor: userId,
    item:  placeId,
  });
  if (saveError && COMMUNITY_SAVE_UNAVAILABLE.has(String(saveError.code))) {
    newCount = await countOsmSaveWithout4355(svc, userId, placeId, seen, osmId);
  } else if (saveError) {
    wishlistLogger.warn({ err: saveError, osmId }, "trackOsmPlaceSave: save not recorded (non-blocking)");
    return;
  } else {
    const { data: counted, error: countError } = await svc
      .from("discovery_places")
      .select("saved_count")
      .eq("id", placeId)
      .maybeSingle();
    if (countError || !counted) {
      wishlistLogger.warn({ err: countError, osmId }, "trackOsmPlaceSave: saved_count not read back (non-blocking)");
      return;
    }
    newCount = Number((counted as any).saved_count ?? 0);
  }
  // Patch the in-memory discovery cache so the popular sort reflects the
  // new count on the very next request without waiting for the 2-hour TTL.
  if (newCount !== null && newCount !== seen) patchOsmSavedCount(osmId, newCount);
}

/**
 * Decrement saved_count for an OSM place when the user removes their last
 * wishlist entry for it.
 *
 * The database checks both place ID forms across all real lists. Deletion of
 * the last list entry already reconciles the count in the same transaction.
 * This call also updates the local sort cache from the authoritative result.
 *
 * On older schemas, the compatibility path below checks for other entries,
 * claims the matching save by deleting it and applies a bounded decrement.
 * A repeat removal with no matching save cannot decrement the count again.
 * A failed lookup or transport error leaves the count alone. Only a missing
 * database function permits trying the older write path.
 */
export async function trackOsmPlaceUnsave(
  userId: string,
  osmId: string,
): Promise<void> {
  const svc = getServiceClient();
  if (!svc) return;

  if (await reconcileBookmark(svc, userId, osmId, null, null)) return;
  {
    // Step 1: Look up the discovery_places row.  If it doesn't exist the
    // place was never saved via the tracking path — nothing to decrement.
    const { data: dpRow, error: lookupError } = await svc
      .from("discovery_places")
      .select("id, saved_count")
      .eq("osm_id", osmId)
      .maybeSingle();
    if (lookupError) {
      wishlistLogger.warn({ err: lookupError, osmId }, "trackOsmPlaceUnsave: discovery_places lookup failed (non-blocking)");
      return;
    }
    if (!dpRow) return;

    // Step 2: Check whether any other wishlist entries remain for this user
    // and place (the DELETE route already removed the targeted list entry).
    // If other lists/trips still hold the place, the user still wants it
    // saved — no decrement yet.
    const { data: remaining, error: remainingError } = await svc
      .from("wishlist_places")
      .select("place_id")
      .eq("user_id", userId)
      .eq("place_id", osmId)
      .limit(1);
    if (remainingError) {
      wishlistLogger.warn({ err: remainingError, osmId }, "trackOsmPlaceUnsave: remaining-entries check failed (non-blocking)");
      return;
    }
    if (Array.isArray(remaining) && remaining.length > 0) return;

    // Step 3 (atomic): Delete the per-user save record and return the deleted
    // row.  PostgreSQL guarantees that for any given (user_id, place_id) row,
    // exactly one concurrent DELETE will return a non-empty result — the
    // "winner" owns the decrement; all other concurrent calls see an empty
    // array and skip the count update.  This eliminates the race where two
    // concurrent same-user unsave calls both see the record, both attempt to
    // delete (one silently deletes 0 rows with no error), and both decrement.
    //
    // If the user never saved this place (no save record exists), the DELETE
    // returns empty — safely guarding against count manipulation without a
    // separate pre-flight SELECT.
    const { data: deletedRows, error: deleteError } = await svc
      .from("discovery_place_saves")
      .delete()
      .eq("user_id", userId)
      .eq("place_id", (dpRow as any).id)
      .select("place_id");
    if (deleteError) {
      wishlistLogger.warn({ err: deleteError, osmId }, "trackOsmPlaceUnsave: save record delete failed (non-blocking)");
      return;
    }

    if (deletedRows && deletedRows.length > 0) {
      // Atomically decrement saved_count using a DB function that evaluates
      // GREATEST(0, saved_count - 1) inside PostgreSQL's own transaction.
      // Unlike computing newCount = snapshot - 1 in Node and then SET-ing
      // an absolute value, this form is immune to the stale-snapshot race
      // where two concurrent different-user unsaves both read the same
      // saved_count and both overwrite the DB with snapshot-1.
      const { data: newCount, error: rpcError } = await svc.rpc(
        "decrement_discovery_place_saved_count",
        { p_id: (dpRow as any).id },
      );
      if (rpcError) {
        wishlistLogger.warn({ err: rpcError, osmId }, "trackOsmPlaceUnsave: decrement rpc failed (non-blocking)");
      }
      // Patch the in-memory discovery cache so the popular sort reflects the
      // decremented count immediately.  Prefer the value returned by the RPC;
      // fall back to a best-effort approximation if it is not numeric.
      patchOsmSavedCount(
        osmId,
        typeof newCount === "number"
          ? newCount
          : Math.max(0, ((dpRow as any).saved_count ?? 1) - 1),
      );
    }
  }
}

// GET /api/wishlist[?list=<listId>]
// Returns all saved places for the authenticated user, optionally filtered by
// list_id.  The response shape mirrors BookmarkedPlace so the mobile client can
// use it directly without transformation.
router.get("/users/me/saved-places", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  res.setHeader("Cache-Control", "private, no-store");
  const result = await savedPlaceLibrary(auth.client, auth.user.id);
  res.status(result.state === "unavailable" ? 503 : 200).json(result);
});

router.put("/users/me/saved-places/collection", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const parsed = z.object({ placeId: z.string().min(1).max(512), collectionId: z.string().uuid() }).safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", "Invalid place or collection"); return; }
  try {
    const result = await fileSavedPlaceForOwner(auth.client, auth.user.id, parsed.data.placeId, parsed.data.collectionId);
    if (!result) { sendError(res, "not_found", "This saved place or collection is unavailable"); return; }
    res.json({ok:true, ...result});
  } catch {
    sendError(res, "degraded_unavailable", "Could not file this saved place. Please try again.");
  }
});

router.get("/wishlist", async (req, res) => {
  const sc = await requireUser(req, res);
  if (!sc) return;

  // Older local reminders kept only the UUID. Resolve its saved source
  // without transferring the owner's whole wishlist or trusting a label.
  if (req.query.reminderTarget !== undefined) {
    res.setHeader("Cache-Control", "private, no-store");
    const parsed = z.string().uuid().safeParse(req.query.reminderTarget);
    if (!parsed.success) { sendError(res, "invalid_payload", "Invalid reminder target"); return; }
    const targetId = parsed.data;
    const limit = 32;
    const { data, error } = await sc.client.from("wishlist_places")
      .select("source_kind:place_data->>type")
      .eq("user_id", sc.user.id).eq("place_id", targetId)
      .neq("list_id", PROVIDER_REF_LIST).limit(limit + 1);
    if (error || !Array.isArray(data)) {
      sendError(res, "degraded_unavailable", "Could not check this saved place.");
      return;
    }
    const kinds = new Set(data.map(row => row.source_kind === "hidden_gem" ? "hidden_gem" : "place"));
    const kind = data.length > limit || kinds.size > 1 ? "ambiguous" : [...kinds][0] ?? null;
    res.json({ targetId, kind });
    return;
  }

  const listId = typeof req.query["list"] === "string" ? req.query["list"] : null;

  let query = sc.client
    .from("wishlist_places")
    .select("place_id, place_data, list_id, saved_at")
    .eq("user_id", sc.user.id)
    .order("saved_at", { ascending: false });

  if (listId) {
    query = (query as any).eq("list_id", listId);
  }

  const { data, error } = await (query as any);

  if (error) {
    sendError(res, "db_error", (error as { message: string }).message);
    return;
  }
  const saved = await openSavedCopies(getServiceClient() ?? sc.client, sc.user.id, (data ?? []) as Array<{ place_id: string; list_id: string; place_data: object; saved_at: string }>); if (saved.unread) { sendError(res, "degraded_unavailable", CIRCLE_UNREADABLE); return; }
  const places = saved.rows.filter(row => row.list_id !== PROVIDER_REF_LIST).map((row) => ({
    ...(row.place_data as object),
    id: row.place_id,
    listId: row.list_id ?? 'global',
    savedAt: new Date(row.saved_at).getTime(),
  }));

  res.json({ places });
});

// POST /api/wishlist
// Upserts a saved place (idempotent — safe to call multiple times).
const SaveBodySchema = z.object({
  placeId:   z.string().min(1),
  placeData: z.record(z.unknown()),
  listId:    z.string().min(1).default("global"),
});

router.post("/wishlist", async (req, res) => {
  const sc = await requireUser(req, res);
  if (!sc) return;

  const parsed = SaveBodySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.message);
    return;
  }

  const { placeId, placeData, listId } = parsed.data;
  if (listId === PROVIDER_REF_LIST) { sendError(res, "invalid_payload", "Invalid list"); return; }

  // Discovery's ONE save path (census-discovery §81, A21): the same row,
  // payload and conflict key this route used to write inline, now shared with
  // Telegraph's `discovery_save_place` action so the two doors cannot drift.
  // The OSM popularity hook below stays this route's (trackOsm not passed).
  const saved = await saveDiscoveryPlace(sc.client, sc.user.id, {
    placeId,
    placeData,
    listId,
  });
  const error = saved.ok ? null : { message: saved.message };

  if (error) {
    sendError(res, "db_error", (error as { message: string }).message);
    return;
  }

  // Track save counts for OSM places so the popular sort reflects real interest.
  // Runs after a successful wishlist upsert; failures are non-blocking.
  if (OSM_ID_RE.test(placeId)) {
    void trackOsmPlaceSave(sc.user.id, placeId, placeData);
  }

  res.status(201).json({ ok: true });
});

// DELETE /api/wishlist/:placeId[?list=<listId>]
// Removes a specific place from the wishlist.  If ?list is omitted all list
// entries for that place_id are removed.
router.delete("/wishlist/:placeId", async (req, res) => {
  const sc = await requireUser(req, res);
  if (!sc) return;

  const placeId = req.params["placeId"];
  const listId  = typeof req.query["list"] === "string" ? req.query["list"] : null;

  let query = sc.client
    .from("wishlist_places")
    .delete()
    .eq("user_id", sc.user.id)
    .eq("place_id", placeId)
    .neq("list_id", PROVIDER_REF_LIST);

  if (listId) {
    query = (query as any).eq("list_id", listId);
  }

  const { error } = await (query as any);

  if (error) {
    sendError(res, "db_error", (error as { message: string }).message);
    return;
  }

  // Decrement saved_count for OSM places when the user removes their save.
  // The helper checks for remaining wishlist entries before decrementing.
  if (OSM_ID_RE.test(placeId)) {
    void trackOsmPlaceUnsave(sc.user.id, placeId);
  }

  res.json({ ok: true });
});

// DELETE /api/wishlist  — clear ALL saved places for the user
router.delete("/wishlist", async (req, res) => {
  const sc = await requireUser(req, res);
  if (!sc) return;

  const { error } = await sc.client
    .from("wishlist_places")
    .delete()
    .eq("user_id", sc.user.id)
    .neq("list_id", PROVIDER_REF_LIST);

  if (error) {
    sendError(res, "db_error", (error as { message: string }).message);
    return;
  }

  res.json({ ok: true });
});

export default router;

/** Compatibility for the community writer on databases predating bookmark reconciliation. */
const COMMUNITY_SAVE_UNAVAILABLE: ReadonlySet<string> = new Set(["42883", "PGRST202", "SCHEMA_MISSING", "SCHEMA_UNKNOWN"]);

/**
 * The same for a database without 4355. The insert still decides who counts; the count is written only over the
 * number it was computed from, so a save counted in between is never overwritten. What this cannot do is count a
 * save whose request stopped between the two statements.
 */
async function countOsmSaveWithout4355(svc: any, userId: string, placeId: string, seen: number, osmId: string): Promise<number | null> {
  const { data: inserted, error: saveError } = await svc
    .from("discovery_place_saves")
    .upsert({ user_id: userId, place_id: placeId }, { onConflict: "user_id,place_id", ignoreDuplicates: true })
    .select("place_id");
  if (saveError) {
    wishlistLogger.warn({ err: saveError, osmId }, "trackOsmPlaceSave: save record upsert failed (non-blocking)");
    return null;
  }
  if (!inserted?.length) return null; // already saved, already counted
  let current = seen;
  for (let attempt = 0; attempt < 10; attempt++) {
    const { data: written, error } = await svc
      .from("discovery_places")
      .update({ saved_count: current + 1 })
      .eq("id", placeId)
      .eq("saved_count", current)
      .select("saved_count");
    if (!error && written?.length) return current + 1;
    const { data: now, error: readError } = error ? { data: null, error }
      : await svc.from("discovery_places").select("saved_count").eq("id", placeId).maybeSingle();
    if (readError || !now) {
      wishlistLogger.warn({ err: readError, osmId }, "trackOsmPlaceSave: saved_count update failed (non-blocking)");
      return null;
    }
    current = Number(now.saved_count ?? 0);
  }
  wishlistLogger.warn({ osmId }, "trackOsmPlaceSave: saved_count kept changing; this save is not counted (non-blocking)");
  return null;
}

// A save or delete callback can arrive after another list change. The owner
// introduced in 4086 checks the current lists under the place lock and returns
// the count even when the deletion trigger has already removed the last save.
// Only an absent migration receipt permits the older sequence of separate writes.
async function reconcileBookmark(svc: NonNullable<ReturnType<typeof getServiceClient>>,
  userId: string, osmId: string, details: Record<string, unknown> | null, source: string | null): Promise<boolean> {
  try {
    const { data, error } = await svc.rpc("sync_discovery_osm_bookmark", {
      p_user_id: userId, p_osm_id: osmId, p_details: details, p_source_id: source,
    });
    // A missing RPC after a verified receipt can indicate a stale schema
    // cache or an error inside the writer. Never repeat it as separate writes.
    if (error?.code === "SCHEMA_MISSING") return false;
    if (error) wishlistLogger.warn({ err: error, osmId }, "OSM save count could not be confirmed");
    else if (typeof data === "number" && Number.isSafeInteger(data) && data >= 0) patchOsmSavedCount(osmId, data);
  } catch (err) {
    wishlistLogger.warn({ err, osmId }, "OSM save count could not be confirmed");
  }
  return true;
}
