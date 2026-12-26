/**
 * Collections & Saves routes
 *
 * Collections (private, owner-only):
 *   GET    /api/users/me/collections              — list user's collections
 *   POST   /api/users/me/collections              — create collection
 *   PATCH  /api/users/me/collections/:id          — rename / reorder / set cover
 *   DELETE /api/users/me/collections/:id          — delete collection (cascade items)
 *   GET    /api/users/me/collections/:id/items    — paginated items in a collection
 *
 * Unified saves:
 *   POST   /api/saves                             — save item to default or chosen collection
 *   DELETE /api/saves                             — unsave item (from all collections)
 *   GET    /api/users/me/saves                    — check saved state for a specific item
 *   GET    /api/users/me/saved-hashtags           — list saved hashtags
 *
 * Privacy: saves are fully private — content owners are NEVER notified.
 */

import { Router } from "express";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isUuid } from "../lib/followDecisions.js";
import { nameVisibilitySet, presentedName } from "../lib/publicIdentity.js";
import { blockedAmong, canReadMemory } from "../services/memory/memoryReadPolicy.js";
import { decideHighlightViewAccessMany } from "./highlights.js";
import { canViewEvent, checkEventEligibility } from "./events.js";
import { canReadPost, isPostPublished, needsFollowerCheck, needsTripMembershipCheck } from "../lib/postVisibility.js";
import { isAcceptedTripMember } from "../lib/http.js";
import { canViewTrip } from "../domain/trips/policies/tripPolicy.js"; import { removeFromOwnCollections } from "../lib/collectionUnfile.js";
import { collectionPlacePreviews } from "../lib/savedPlaceLibrary.js";

import { filterCurrentPostAuthors } from '../lib/postAuthorAudience.js';
import { savedGemPreviews } from '../lib/savedGemPreviews.js'; import { namesAnotherPersonsFile, OTHER_PERSONS_FILE_REFUSAL } from '../lib/mediaPathOwnership.js'; import { requestLocale, tr, type ServerLocale } from '../i18n/index.js';

const router = Router();

const VALID_ENTITY_TYPES = [
  "post", "event", "trip", "memory", "highlight",
  "place", "profile", "hashtag", "gem",
] as const;
type EntityType = typeof VALID_ENTITY_TYPES[number];

function isValidEntityType(v: unknown): v is EntityType {
  return typeof v === "string" && (VALID_ENTITY_TYPES as readonly string[]).includes(v);
}

function isValidUuid(v: unknown): v is string {
  return typeof v === "string" && isUuid(v);
}

type EnsureDefaultResult =
  | { id: string }
  | { code: "collection_create_failed"; detail: string }
  | { code: "collection_lookup_failed"; detail: string };

/** Ensure a default "Saved" collection exists and return its id. */
async function ensureDefaultCollection(sc: any, userId: string): Promise<EnsureDefaultResult> {
  const { data: existing, error: lookupError } = await sc
    .from("collections")
    .select("id")
    .eq("owner_id", userId)
    .eq("is_default", true)
    .maybeSingle();

  // This read's error was previously unchecked, and that is the whole bug.
  // supabase-js RESOLVES on a database error, so `existing` is null both when
  // the user genuinely has no default collection AND when the table could not
  // be read. This function is a get-or-create, so the second case fell straight
  // through to the INSERT below and produced a SECOND default collection for a
  // user who already had one -- a duplicate created BECAUSE the database was
  // briefly unavailable, and one that then persists forever.
  if (lookupError) {
    return {
      code: "collection_lookup_failed",
      detail: (lookupError as any).message ?? "Default collection lookup failed",
    };
  }

  if (existing) return { id: (existing as any).id as string };

  const { data: created, error } = await sc
    .from("collections")
    .insert({ owner_id: userId, name: "Saved", is_default: true, position: 0 })
    .select("id")
    .single();

  if (error) {
    // 23505 unique_violation: a concurrent request created the default between
    // our read and our insert. That is a race this function cannot prevent by
    // checking harder -- only the database can arbitrate it, which is what the
    // partial unique index in migration 2640 is for. Losing the race is a
    // SUCCESS for the caller: the default now exists, so re-read and return it
    // rather than reporting a failure the user cannot act on.
    if ((error as any).code === "23505") {
      const { data: raced, error: reReadError } = await sc
        .from("collections")
        .select("id")
        .eq("owner_id", userId)
        .eq("is_default", true)
        .maybeSingle();
      if (!reReadError && raced) return { id: (raced as any).id as string };
    }
    return {
      code: "collection_create_failed",
      detail: (error as any).message ?? "Default collection insert failed",
    };
  }

  if (!created) {
    return {
      code: "collection_create_failed",
      detail: "Default collection insert returned no data",
    };
  }
  return { id: (created as any).id as string };
}

// =============================================================================
// GET /users/me/collections
// =============================================================================
router.get("/users/me/collections", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data, error } = await sc
    .from("collections")
    .select("id, name, cover_url, position, is_default, created_at, updated_at")
    .eq("owner_id", user.id)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    req.log.error({ err: error }, "collections list failed");
    sendError(res, "db_error", error.message);
    return;
  }

  // Attach item count per collection
  const ids = (data ?? []).map((c: any) => c.id as string);
  let countMap: Record<string, number> = {};
  if (ids.length > 0) {
    const { data: counts, error: countError } = await sc
      .from("collection_items")
      .select("collection_id")
      .in("collection_id", ids);
    if (countError) {
      req.log.error({ err: countError }, "collection item counts failed");
      sendError(res, "db_error", "Your collections could not be loaded. Please try again.");
      return;
    }
    for (const row of (counts ?? []) as any[]) {
      countMap[row.collection_id] = (countMap[row.collection_id] ?? 0) + 1;
    }
  }

  res.json({
    collections: (data ?? []).map((c: any) => ({
      id:        c.id as string,
      name:      collectionName(requestLocale(req), c),
      coverUrl:  (c.cover_url as string | null) ?? null,
      position:  c.position as number,
      isDefault: c.is_default as boolean,
      itemCount: countMap[c.id as string] ?? 0,
      createdAt: c.created_at as string,
      updatedAt: c.updated_at as string,
    })),
  });
});

// =============================================================================
// POST /users/me/collections
// =============================================================================
router.post("/users/me/collections", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { name, coverUrl } = (req.body ?? {}) as { name?: unknown; coverUrl?: unknown };
  if (typeof name !== "string" || name.trim().length === 0 || name.trim().length > 120) {
    sendError(res, "invalid_payload", "name is required (max 120 chars)");
    return;
  } if (typeof coverUrl === "string" && namesAnotherPersonsFile(coverUrl, user.id)) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Compute next position.
  // supabase-js RESOLVES on a DB error, so an unbound `error` read an
  // unreadable collections table as "this user has no collections" and stamped
  // position 1 on the new row — colliding with the user's real first
  // collection and scrambling the order of a list they curated by hand.
  const { data: existing, error: existingErr } = await sc
    .from("collections")
    .select("position")
    .eq("owner_id", user.id)
    .order("position", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existingErr) {
    req.log.error({ err: existingErr }, "collections: next-position read failed");
    sendError(res, "db_error", existingErr.message);
    return;
  }

  const nextPos = existing ? (existing as any).position + 1 : 1;

  const { data, error } = await sc
    .from("collections")
    .insert({
      owner_id:  user.id,
      name:      name.trim(),
      cover_url: typeof coverUrl === "string" ? coverUrl : null,
      position:  nextPos,
      is_default: false,
    })
    .select("id, name, cover_url, position, is_default, created_at, updated_at")
    .single();

  if (error || !data) {
    req.log.error({ err: error }, "collection create failed");
    sendError(res, "db_error", error?.message ?? "Failed to create collection");
    return;
  }

  const c = data as any;
  res.status(201).json({
    collection: {
      id:        c.id as string,
      name:      c.name as string,
      coverUrl:  (c.cover_url as string | null) ?? null,
      position:  c.position as number,
      isDefault: c.is_default as boolean,
      itemCount: 0,
      createdAt: c.created_at as string,
      updatedAt: c.updated_at as string,
    },
  });
});

// =============================================================================
// PATCH /users/me/collections/:id
// =============================================================================
router.patch("/users/me/collections/:id", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const colId = req.params.id;
  if (!isUuid(colId)) { sendError(res, "invalid_payload", "Invalid collection id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Verify ownership
  const { data: col } = await sc
    .from("collections")
    .select("id, is_default, cover_url")
    .eq("id", colId)
    .eq("owner_id", user.id)
    .maybeSingle();

  if (!col) { sendError(res, "not_found", "Collection not found"); return; }

  const { name, coverUrl, position } = (req.body ?? {}) as {
    name?: unknown; coverUrl?: unknown; position?: unknown;
  };

  const patch: Record<string, any> = { updated_at: new Date().toISOString() };

  if (typeof name === "string") {
    if (name.trim().length === 0 || name.trim().length > 120) {
      sendError(res, "invalid_payload", "name must be 1–120 chars");
      return;
    }
    patch.name = name.trim();
  }

  if (coverUrl !== undefined) {
    if (typeof coverUrl === "string" && namesAnotherPersonsFile(coverUrl, user.id, (col as any).cover_url)) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; } patch.cover_url = typeof coverUrl === "string" && coverUrl ? coverUrl : null;
  }

  if (position !== undefined) {
    const pos = Number(position);
    if (!isNaN(pos) && pos >= 0) patch.position = pos;
  }

  const { data, error } = await sc
    .from("collections")
    .update(patch)
    .eq("id", colId)
    .eq("owner_id", user.id)
    .select("id, name, cover_url, position, is_default, created_at, updated_at")
    .single();

  if (error || !data) {
    req.log.error({ err: error }, "collection update failed");
    sendError(res, "db_error", error?.message ?? "Failed to update collection");
    return;
  }

  const c = data as any;
  res.json({
    collection: {
      id:        c.id as string,
      name:      collectionName(requestLocale(req), c),
      coverUrl:  (c.cover_url as string | null) ?? null,
      position:  c.position as number,
      isDefault: c.is_default as boolean,
      updatedAt: c.updated_at as string,
    },
  });
});

// =============================================================================
// DELETE /users/me/collections/:id
// =============================================================================
router.delete("/users/me/collections/:id", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const colId = req.params.id;
  if (!isUuid(colId)) { sendError(res, "invalid_payload", "Invalid collection id"); return; }

  const moveToDefault = req.query.moveItemsToDefault === "true";

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Verify ownership and prevent deletion of default collection
  const { data: col } = await sc
    .from("collections")
    .select("id, is_default")
    .eq("id", colId)
    .eq("owner_id", user.id)
    .maybeSingle();

  if (!col) { sendError(res, "not_found", "Collection not found"); return; }
  if ((col as any).is_default) {
    sendError(res, "forbidden", "Cannot delete the default Saved collection");
    return;
  }

  // Count items in the collection
  const { data: itemRows, error: itemsErr } = await sc
    .from("collection_items")
    .select("id, entity_type, entity_id")
    .eq("collection_id", colId);

  if (itemsErr) {
    req.log.error({ err: itemsErr }, "collection items fetch failed before delete");
    sendError(res, "db_error", itemsErr.message);
    return;
  }

  const items = (itemRows ?? []) as Array<{ id: string; entity_type: string; entity_id: string }>;
  const itemCount = items.length;

  if (itemCount > 0 && !moveToDefault) {
    // Warn the client — they must pass moveItemsToDefault=true to migrate, or unsave items first
    res.status(409).json({
      error: "collection_has_items",
      message: `This collection contains ${itemCount} saved item${itemCount === 1 ? "" : "s"}. Pass moveItemsToDefault=true to move them to your default collection before deleting.`,
      itemCount,
    });
    return;
  }

  if (itemCount > 0 && moveToDefault) {
    // Ensure the default collection exists
    const defaultResult = await ensureDefaultCollection(sc, user.id);
    if ("code" in defaultResult) {
      req.log.error({ code: defaultResult.code, detail: defaultResult.detail }, "default collection creation failed during collection delete");
      sendError(res, defaultResult.code, DEFAULT_COLLECTION_REFUSAL[defaultResult.code]);
      return;
    }
    const defaultColId = defaultResult.id;

    // Upsert each item into the default collection (ignore if already there)
    for (const item of items) {
      const { error: upsertErr } = await sc
        .from("collection_items")
        .upsert(
          {
            collection_id: defaultColId,
            entity_type: item.entity_type,
            entity_id: item.entity_id,
            saved_at: new Date().toISOString(),
          },
          { onConflict: "collection_id,entity_type,entity_id", ignoreDuplicates: true },
        );
      if (upsertErr) {
        req.log.error({ err: upsertErr }, "failed to migrate item to default collection");
        sendError(res, "db_error", `Failed to migrate items: ${upsertErr.message}`);
        return;
      }
    }
  }

  const { error } = await sc
    .from("collections")
    .delete()
    .eq("id", colId)
    .eq("owner_id", user.id);

  if (error) {
    req.log.error({ err: error }, "collection delete failed");
    sendError(res, "db_error", error.message);
    return;
  }

  res.json({ ok: true, itemCount });
});

// =============================================================================
// GET /users/me/collections/:id/items
// =============================================================================
router.get("/users/me/collections/:id/items", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const colId = req.params.id;
  if (!isUuid(colId)) { sendError(res, "invalid_payload", "Invalid collection id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Verify ownership
  const { data: col } = await sc
    .from("collections")
    .select("id")
    .eq("id", colId)
    .eq("owner_id", user.id)
    .maybeSingle();

  if (!col) { sendError(res, "not_found", "Collection not found"); return; }

  const limit = Math.min(Number(req.query.limit ?? 40), 100);
  const before = typeof req.query.before === "string" ? req.query.before : null;

  let q = sc
    .from("collection_items")
    .select("id, entity_type, entity_id, saved_at")
    .eq("collection_id", colId)
    .order("saved_at", { ascending: false })
    .limit(limit + 1);

  if (before) q = q.lt("saved_at", before);

  const { data: items, error } = await q;

  if (error) {
    req.log.error({ err: error }, "collection items fetch failed");
    sendError(res, "db_error", error.message);
    return;
  }

  const rows = (items ?? []) as any[];
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  // Group entity ids by type for batch resolution
  const byType: Record<string, string[]> = {};
  for (const row of page) {
    if (!byType[row.entity_type]) byType[row.entity_type] = [];
    byType[row.entity_type].push(row.entity_id as string);
  }

  const previewMap: Record<string, { title: string; coverUrl: string | null; placeId?: string; placeKey?: string; hashtagSlug?: string }> = {};

  // Resolve each type
  await Promise.all(
    Object.entries(byType).map(async ([type, ids]) => {
      try {
        if (type === "gem") {
          for (const [id, preview] of await savedGemPreviews(sc, user.id, ids)) previewMap[`gem:${id}`] = preview;
        } else if (type === "profile") {
          const { data } = await sc
            .from("profiles")
            .select("id, handle, name, avatar_url")
            .in("id", ids);
          const allowedNames = await nameVisibilitySet(sc, ids);
          for (const r of (data ?? []) as any[]) {
            const shownName = presentedName(r, r.id === user.id || allowedNames.has(r.id));
            previewMap[`${type}:${r.id}`] = { title: shownName ?? (r.handle ? `@${r.handle}` : r.id), coverUrl: r.avatar_url ?? null };
          }
        } else if (type === "post") {
          // A SAVED ID IS NOT A READ GRANT, for posts either (lane R wave 2;
          // the lead's assignment of every preview arm). This arm served
          // `posts.content` for any saved id through the service client: a
          // private, followers-only or trip-only post, a deleted one, a
          // pending (unpublished) one, a post by someone who blocked the saver.
          // It now takes GET /posts/:postId's rule — status active, published
          // unless the saver wrote it, `decidePostReadable` with the trip and
          // follow facts it needs — and, like every other preview arm, a
          // two-way block check, which that route does not apply and which can
          // only withhold.
          const { data, error } = await sc
            .from("posts")
            .select("id, content, author_id, visibility, trip_id, status, post_status, deleted_at")
            .in("id", ids)
            .eq("status", "active");
          if (error) throw error;
          const postRows = await filterCurrentPostAuthors(sc, user.id, ((data ?? []) as any[]).filter(row => row.deleted_at == null));
          const blocks = await blockedAmong(sc, user.id, postRows.map((r) => r.author_id as string));
          if (!blocks.ok) {
            req.log.error({ err: blocks.error, type }, "collections: blocks read failed — withholding every post preview the viewer did not write");
          }
          const followAuthors = [...new Set(postRows.filter((r) => needsFollowerCheck(r, user.id)).map((r) => r.author_id as string))];
          let followed: Set<string> | null = new Set();
          if (followAuthors.length > 0) {
            const { data: follows, error: followErr } = await sc
              .from("user_follows")
              .select("following_id")
              .eq("follower_id", user.id)
              .in("following_id", followAuthors);
            if (followErr) {
              req.log.error({ err: followErr, type }, "collections: follow read failed — withholding followers-only post previews");
              followed = null;
            } else {
              for (const f of (follows ?? []) as any[]) followed.add(f.following_id as string);
            }
          }
          const tripMember = new Map<string, boolean>();
          for (const r of postRows) {
            if (r.author_id !== user.id) {
              if (!blocks.ok || blocks.blocked.has(r.author_id)) continue;
              if (!isPostPublished(r)) continue;
              let member = false;
              if (needsTripMembershipCheck(r, user.id)) {
                const key = r.trip_id as string;
                if (!tripMember.has(key)) tripMember.set(key, await isAcceptedTripMember(sc, key, user.id));
                member = tripMember.get(key) === true;
              }
              let follower = false;
              if (needsFollowerCheck(r, user.id)) {
                if (followed === null) continue;
                follower = followed.has(r.author_id as string);
              }
              if (!canReadPost(r, user.id, member, follower)) continue;
            }
            previewMap[`${type}:${r.id}`] = { title: r.content ?? tr(requestLocale(req), "untitled.post"), coverUrl: null };
          }
        } else if (type === "trip") {
          // Same defect: a trip's destination and cover for any saved id. The
          // arm now takes `canViewTrip`, GET /trips/:tripId's own ladder
          // (blocks either way first, then owner, crew, public, mutual-follow
          // buddies). A ladder input that could not be read refuses that row
          // and is logged — never a preview.
          const { data, error } = await sc
            .from("trips")
            .select("id, destination_city, cover_url")
            .in("id", ids);
          if (error) throw error;
          for (const r of (data ?? []) as any[]) {
            let allowed = false;
            try {
              allowed = (await canViewTrip(sc, { userId: user.id }, r.id as string)).allowed;
            } catch (err) {
              req.log.error({ err, type, tripId: r.id }, "collections: trip visibility could not be decided — preview withheld");
            }
            if (!allowed) continue;
            previewMap[`${type}:${r.id}`] = { title: r.destination_city ?? tr(requestLocale(req), "untitled.trip"), coverUrl: r.cover_url ?? null };
          }
        } else if (type === "event") {
          // Same defect: an event's title and cover for any saved id — invite-
          // only, friends-only, circle, trip, draft or cancelled. The arm now
          // takes GET /events/:id's three gates in its order: a two-way block,
          // `canViewEvent`, then `checkEventEligibility`. A locked event shows
          // nothing here (the route's locked sentinel carries no title either).
          const { data, error } = await sc
            .from("events")
            .select("id, title, cover_url, host_id, visibility, state, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max")
            .in("id", ids);
          if (error) throw error;
          const eventRows = (data ?? []) as any[];
          const blocks = await blockedAmong(sc, user.id, eventRows.map((r) => r.host_id as string));
          if (!blocks.ok) {
            req.log.error({ err: blocks.error, type }, "collections: blocks read failed — withholding every event preview the viewer does not host");
          }
          for (const r of eventRows) {
            if (r.host_id !== user.id) {
              if (!blocks.ok || blocks.blocked.has(r.host_id)) continue;
              if (!(await canViewEvent(sc, r, user.id))) continue;
              if (!(await checkEventEligibility(sc, r, user.id)).ok) continue;
            }
            previewMap[`${type}:${r.id}`] = { title: r.title ?? tr(requestLocale(req), "untitled.event"), coverUrl: r.cover_url ?? null };
          }
        } else if (type === "memory") {
          // A SAVED ID IS NOT A READ GRANT (census-highlights-memories H189).
          // POST /saves accepts any UUID, and this preview used to answer every
          // one with the Memory's title through the service client: a Memory
          // saved while it was shared kept showing its title after the owner
          // narrowed it, deleted it or blocked the saver, and an id learned
          // anywhere else read a private Memory's title outright. The preview
          // now takes GET /memories/:id's own answer — the §23 ladder on the
          // addressed "single" surface plus the two-way block check, both fail
          // closed — and a withheld row keeps its entity id and shows no title,
          // exactly like an entity that no longer exists.
          //
          // The block check is ONE two-direction read over the page's owners
          // (verifier F5), not two reads per row; the ladder reads only for the
          // relational visibilities that need one.
          const { data, error } = await sc
            .from("memories")
            .select("id, title, owner_id, visibility, state, trip_id, allowed_user_ids, hidden_user_ids")
            .in("id", ids)
            .neq("state", "deleted");
          if (error) throw error;
          const memoryRows = (data ?? []) as any[];
          const blocks = await blockedAmong(sc, user.id, memoryRows.map((r) => r.owner_id as string));
          if (!blocks.ok) {
            req.log.error({ err: blocks.error, type }, "collections: blocks read failed — withholding every Memory preview the viewer does not own");
          }
          const owners = await askOwners(sc, user.id, memoryRows.map((r) => r.owner_id as string), req.log, "collections, memory previews"); for (const r of memoryRows) {
            if (r.owner_id !== user.id) {
              if (!blocks.ok || blocks.blocked.has(r.owner_id)) continue;
              if (!(await canReadMemory(sc, r, user.id, "single", undefined, undefined, owners))) continue;
            }
            previewMap[`${type}:${r.id}`] = { title: r.title ?? tr(requestLocale(req), "untitled.memory"), coverUrl: null };
          }
        } else if (type === "hashtag") {
          const { data, error } = await sc
            .from("hashtags")
            .select("id, slug")
            .in("id", ids)
            .eq("is_blocked", false);
          if (error) throw error;
          for (const r of data ?? []) {
            // Same canonical grammar as TaggingService. Never derive a destination from a display name.
            if (typeof r.slug !== "string" || !/^[a-z0-9]{2,64}$/.test(r.slug)) continue;
            previewMap[`${type}:${r.id}`] = { title: `#${r.slug}`, hashtagSlug: r.slug, coverUrl: null };
          }
        } else if (type === "place") {
          const places = await collectionPlacePreviews(sc, user.id, ids);
          for (const [id, place] of places) {
            previewMap[`place:${id}`] = { title: place.title, coverUrl: place.coverUrl, placeId: place.placeId, placeKey: place.key };
          }
        } else if (type === "highlight") {
          // Same defect, louder payload: a caption AND a media URL, for any
          // saved id, with no visibility, expiry, deletion, block or §11
          // KEEP_PRIVATE_FOREVER check (census-highlights-memories H81, H91).
          // Each row now passes the gate in front of the single-Highlight
          // routes (`resolveViewAccess`: view, like, reply, report, actions),
          // taken for the whole page in a fixed number of reads
          // (`decideHighlightViewAccessMany`), or shows nothing.
          const { data, error } = await sc
            .from("highlights")
            .select("id, caption, media_url")
            .in("id", ids);
          if (error) throw error;
          const access = await decideHighlightViewAccessMany(sc, user.id, ids, req.log);
          for (const r of (data ?? []) as any[]) {
            if (!access.get(r.id as string)?.ok) continue;
            previewMap[`${type}:${r.id}`] = {
              title: (r.caption as string | null) ?? tr(requestLocale(req), "untitled.highlight"),
              coverUrl: (r.media_url as string | null) ?? null,
            };
          }
        }
      } catch (err) {
        // Partial failure: previews of this type are withheld; entity rows are
        // still returned. Withheld is right — an unreadable table must not
        // become a preview — and it is LOGGED, because on the page it looks
        // exactly like a saved item that no longer resolves (verifier F4).
        req.log.error({ err, type }, "collections: preview read failed — previews of this type withheld");
      }
    }),
  );

  res.json({
    items: page.map((row: any) => ({
      id:         row.id as string,
      entityType: row.entity_type as string,
      entityId:   row.entity_id as string,
      savedAt:    row.saved_at as string,
      title:      previewMap[`${row.entity_type}:${row.entity_id}`]?.title ?? null,
      ...(row.entity_type === "hashtag" ? { hashtagSlug: previewMap[`hashtag:${row.entity_id}`]?.hashtagSlug ?? null } : {}),
      ...(row.entity_type === "place" ? {
        placeId: previewMap[`place:${row.entity_id}`]?.placeId ?? null,
        placeKey: previewMap[`place:${row.entity_id}`]?.placeKey ?? null,
      } : {}),
      coverUrl:   previewMap[`${row.entity_type}:${row.entity_id}`]?.coverUrl ?? null,
    })),
    hasMore,
    nextCursor: hasMore ? (page[page.length - 1] as any).saved_at as string : null,
  });
});

// =============================================================================
// POST /saves  — save item
// =============================================================================
router.post("/saves", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { entity_type, entity_id, collection_id } = (req.body ?? {}) as {
    entity_type?: unknown; entity_id?: unknown; collection_id?: unknown;
  };

  if (!isValidEntityType(entity_type)) {
    sendError(res, "invalid_payload", `entity_type must be one of: ${VALID_ENTITY_TYPES.join(", ")}`);
    return;
  }
  if (!isValidUuid(entity_id)) {
    sendError(res, "invalid_payload", "entity_id must be a valid UUID");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (collection_id != null && !isValidUuid(collection_id)) {
    sendError(res, "invalid_payload", "collection_id must be a valid UUID"); return;
  }
  if (entity_type === "gem") {
    try {
      if (!(await savedGemPreviews(sc, user.id, [entity_id])).has(entity_id)) {
        sendError(res, "not_found", "Gem not found"); return;
      }
    } catch { sendError(res, "degraded_unavailable", "Gem access could not be checked"); return; }
  }

  let colId: string | null = null;

  if (typeof collection_id === "string" && isUuid(collection_id)) {
    // Verify the specified collection belongs to this user
    const { data: col } = await sc
      .from("collections")
      .select("id")
      .eq("id", collection_id)
      .eq("owner_id", user.id)
      .maybeSingle();

    if (!col) {
      res.status(404).json({
        error: "not_found",
        message: "Collection not found",
        retryWithDefault: true,
      });
      return;
    }
    colId = (col as any).id as string;
  } else {
    // Auto-create or find default collection
    const defaultResult = await ensureDefaultCollection(sc, user.id);
    if ("code" in defaultResult) {
      req.log.error({ code: defaultResult.code, detail: defaultResult.detail }, "default collection creation failed");
      sendError(res, defaultResult.code, DEFAULT_COLLECTION_REFUSAL[defaultResult.code]);
      return;
    }
    colId = defaultResult.id;
  }

  const { error } = await sc
    .from("collection_items")
    .upsert(
      { collection_id: colId, entity_type, entity_id, saved_at: new Date().toISOString() },
      { onConflict: "collection_id,entity_type,entity_id", ignoreDuplicates: true },
    );

  if (error) {
    req.log.error({ err: error }, "save item failed");
    sendError(res, "db_error", error.message);
    return;
  }

  res.json({ saved: true, entityType: entity_type, entityId: entity_id, collectionId: colId });
});

// =============================================================================
// DELETE /saves  — unsave item (removes from all user's collections)
// =============================================================================
router.delete("/saves", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { entity_type, entity_id } = (req.body ?? {}) as {
    entity_type?: unknown; entity_id?: unknown;
  };

  if (!isValidEntityType(entity_type)) {
    sendError(res, "invalid_payload", `entity_type must be one of: ${VALID_ENTITY_TYPES.join(", ")}`);
    return;
  }
  if (!isValidUuid(entity_id)) {
    sendError(res, "invalid_payload", "entity_id must be a valid UUID");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (entity_type === "gem") {
    const { error } = await sc.from("hidden_gem_saves").delete().eq("gem_id", entity_id).eq("user_id", user.id);
    if (error) { sendError(res, "db_error", "Gem could not be unsaved"); return; }
    res.json({ saved: false, entityType: entity_type, entityId: entity_id }); return;
  }

  // From every collection the caller owns. The collections read is bound
  // (lib/collectionUnfile.ts): unbound, a failed read removed nothing and still
  // answered saved:false.
  const unfiled = await removeFromOwnCollections(sc, user.id, entity_type, entity_id);
  if (!unfiled.ok) {
    req.log.error({ err: unfiled.error }, "unsave item failed");
    sendError(res, "db_error", unfiled.error);
    return;
  }

  res.json({ saved: false, entityType: entity_type, entityId: entity_id });
});

// =============================================================================
// GET /users/me/saves  — one item or a bounded list of places
// =============================================================================
router.get("/users/me/saves", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const entity_type = req.query.entity_type as unknown;
  const entity_id   = req.query.entity_id   as unknown;

  const entityIds = req.query.entity_ids;
  if (entityIds !== undefined) {
    // A Compass page displays at most eight cards. Only return the bits for
    // those places, never the viewer's collection IDs or full save inventory.
    const ids = typeof entityIds === "string" ? entityIds.split(",") : [];
    if (entity_type !== "place" || entity_id !== undefined || ids.length < 1 || ids.length > 8 ||
        !ids.every(isValidUuid) || new Set(ids.map(id => id.toLowerCase())).size !== ids.length) {
      sendError(res, "invalid_payload", "Expected one to eight distinct place IDs");
      return;
    }
    res.set("Cache-Control", "private, no-store");
    const sc = getServiceClient();
    if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
    const { data, count, error } = await sc.from("collection_items")
      .select("entity_id,collections!inner(owner_id)", { count: "exact" })
      .eq("collections.owner_id", user.id)
      .eq("entity_type", "place")
      .in("entity_id", ids)
      .limit(256);
    // A place may occur in many collections. A capped or refused query
    // cannot establish that an absent ID is unsaved.
    if (error || !data || count !== data.length) {
      sendError(res, "db_error", "Saved places could not be checked");
      return;
    }
    const saved = new Set(data.map(row => row.entity_id));
    res.json({ places: ids.map(id => ({ id, saved: saved.has(id.toLowerCase()) })) });
    return;
  }

  if (!isValidEntityType(entity_type)) {
    sendError(res, "invalid_payload", `entity_type must be one of: ${VALID_ENTITY_TYPES.join(", ")}`);
    return;
  }
  if (!isValidUuid(entity_id)) {
    sendError(res, "invalid_payload", "entity_id must be a valid UUID");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Find user's collection ids
  const { data: cols, error: colsError } = await sc
    .from("collections")
    .select("id")
    .eq("owner_id", user.id);
  if (colsError) { sendError(res, "db_error", "Collections could not be read"); return; }

  const colIds = (cols ?? []).map((c: any) => c.id as string);

  if (colIds.length === 0) {
    res.json({ saved: false, collectionIds: [] });
    return;
  }

  const { data, error } = await sc
    .from("collection_items")
    .select("collection_id")
    .in("collection_id", colIds)
    .eq("entity_type", entity_type)
    .eq("entity_id", entity_id);

  if (error) {
    req.log.error({ err: error }, "save status check failed");
    sendError(res, "db_error", error.message);
    return;
  }

  const foundCollectionIds = (data ?? []).map((r: any) => r.collection_id as string);
  res.json({
    saved: foundCollectionIds.length > 0,
    collectionIds: foundCollectionIds,
  });
});

// All gem bookmarks, including saves made before collections were introduced.
router.get("/users/me/saved-gems", async (req, res) => {
  const auth = await requireUser(req, res); if (!auth) return;
  const sc = getServiceClient(); if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  const cursor = typeof req.query.before === 'string' ? req.query.before : null;
  if (cursor && !isUuid(cursor)) { sendError(res, "invalid_payload", "Invalid gem cursor"); return; }
  let query = sc.from('hidden_gem_saves').select('gem_id,saved_at').eq('user_id', auth.user.id).order('gem_id').limit(41);
  if (cursor) query = query.gt('gem_id', cursor);
  const { data, error } = await query;
  if (error) { sendError(res, "db_error", "Saved gems could not be read"); return; }
  const page = (data ?? []).slice(0,40);
  try {
    const previews = await savedGemPreviews(sc, auth.user.id, page.map(r => r.gem_id));
    res.json({ gems: page.map(r => ({ id: r.gem_id, savedAt: r.saved_at, title: previews.get(r.gem_id)?.title ?? null })),
      nextCursor: (data ?? []).length > 40 ? page[page.length-1]!.gem_id : null });
  } catch { sendError(res, "degraded_unavailable", "Saved gem visibility could not be checked"); }
});

// =============================================================================
// GET /users/me/saved-hashtags
// =============================================================================
router.get("/users/me/saved-hashtags", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Find all saved hashtag entity_ids across user's collections
  const { data: cols } = await sc
    .from("collections")
    .select("id")
    .eq("owner_id", user.id);

  const colIds = (cols ?? []).map((c: any) => c.id as string);

  if (colIds.length === 0) {
    res.json({ hashtags: [] });
    return;
  }

  const { data: items, error } = await sc
    .from("collection_items")
    .select("entity_id, saved_at")
    .in("collection_id", colIds)
    .eq("entity_type", "hashtag")
    .order("saved_at", { ascending: false });

  if (error) {
    req.log.error({ err: error }, "saved-hashtags fetch failed");
    sendError(res, "db_error", error.message);
    return;
  }

  const htIds = [...new Set((items ?? []).map((r: any) => r.entity_id as string))];

  if (htIds.length === 0) {
    res.json({ hashtags: [] });
    return;
  }

  const { data: hashtags } = await sc
    .from("hashtags")
    .select("id, slug, name, usage_count")
    .in("id", htIds)
    .eq("is_blocked", false);

  const savedAtMap: Record<string, string> = {};
  for (const r of (items ?? []) as any[]) {
    if (!savedAtMap[r.entity_id]) savedAtMap[r.entity_id] = r.saved_at;
  }

  res.json({
    hashtags: (hashtags ?? []).map((h: any) => ({
      id:         h.id as string,
      slug:       h.slug as string,
      name:       h.name as string,
      usageCount: h.usage_count as number,
      savedAt:    savedAtMap[h.id as string] ?? null,
    })),
  });
});

export default router;

/** What the person reads when their default collection could not be read or made. What the database said stands in the log. */
const DEFAULT_COLLECTION_REFUSAL = {
  collection_lookup_failed: "Could not open your Saved collection. Please try again.",
  collection_create_failed: "Could not create your Saved collection.",
} as const;

/** The collection everybody has from the start is named by the server, every other one by its owner. */
const collectionName = (locale: ServerLocale, collection: { name: string; is_default: boolean }): string =>
  collection.is_default && collection.name === "Saved" ? tr(locale, "untitled.savedCollection") : collection.name;

import { askOwners } from "../lib/contentOwnerAccounts.js";
