/**
 * HiddenGemService — CRUD, save/unsave, ranking helpers.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { tripKernelClient, executeTripCommand } from "../../domain/trips/commands/tripKernel.js";
import { recordTrustEvent } from "../trust/TrustEventService.js";
import { logger as rootLogger } from "../../lib/logger.js";
import { recordEntityMedia } from "../../lib/mediaAssets.js"; import { gemVisibleTo, inNeighborhood, mayOpenGem, newestFirst, notBlockedGemFilter, readVisibleGems } from "./HiddenGemPrivacyGuard.js"; import { gemReaderId, type GemViewer } from "./gemViewer.js"; import { checkOwnersLevel, gemLevelChanged, refusedByLevelGuard } from "./gemAdminLevel.js"; import { approximatePointToStore, storeApproximatePoint } from "./gemApproximatePoint.js";

const logger = rootLogger.child({ service: "HiddenGemService" });

const GEM_SELECT_COLS = `
  id, name, category, city, country, neighborhood,
  description, latitude, longitude, approx_latitude, approx_longitude,
  vibe_tags, price_range, safety_notes, best_time_to_go, local_etiquette,
  layover_safe, minimum_layover_minutes,
  sensitivity_level, visibility, verification_level, status,
  submitted_by, guide_verified_by,
  save_count, visit_count, report_count,
  image_url, canonical_place_id, source_type, moderation_status,
  created_at, updated_at
`.trim();

export interface CreateGemInput {
  name: string;
  category: string;
  city: string;
  country?: string | null;
  neighborhood?: string | null;
  description?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  approxLatitude?: number | null;
  approxLongitude?: number | null;
  vibeTags?: string[];
  priceRange?: string | null;
  safetyNotes?: string | null;
  bestTimeToGo?: string | null;
  layoverSafe?: boolean;
  minimumLayoverMinutes?: number | null;
  sensitivityLevel?: string;
  submittedBy: string; /** Derived from the request's Idempotency-Key (gemSubmissionReplay.ts); absent = the database picks one. */ id?: string;
  imageUrl?: string | null;
  /** UUID of the verified canonical place linked to this gem. */
  canonicalPlaceId?: string | null;
  /**
   * When true, the submitter explicitly confirmed the media depicts the
   * selected place. Stored for audit purposes.
   */
  sourceConfirmation?: boolean;
  /** Visibility tier: 'public' | 'circle_only' | 'private'. Defaults to 'public'. */
  visibility?: string | null;
  /** Free-text accessibility notes (wheelchair access, sensory-friendly, etc.). */
  accessibility?: string | null;
  /** Crowd level estimate: 'quiet' | 'moderate' | 'busy' | 'very_busy'. */
  crowdLevel?: string | null;
  /** UUID of the trip to attach this gem to at submission time (optional). */
  tripId?: string | null;
}

export interface GemListOptions { /** Who is asking; absent or null sees public gems only. */ viewerId?: string | null; /** Who is asking, with their circles (gemViewer.ts). Instead of viewerId. */ viewer?: GemViewer; /** Their block list, both directions. */ blockedIds?: ReadonlySet<string>;
  city?: string;
  neighborhood?: string;
  category?: string;
  layoverSafe?: boolean;
  minLayoverMinutes?: number;
  verificationLevel?: string;
  status?: string;
  limit?: number;
  offset?: number;
}

/** Submit a new gem (enters pending queue). */
export async function submitGem(db: SupabaseClient, input: CreateGemInput) {
  const derived = approximatePointToStore({ sensitivity_level: input.sensitivityLevel ?? "public", latitude: input.latitude, longitude: input.longitude, approx_latitude: input.approxLatitude, approx_longitude: input.approxLongitude }); const { data, error } = await db
    .from("hidden_gems")
    .insert({ ...(input.id ? { id: input.id } : {}),
      name: input.name,
      category: input.category,
      city: input.city,
      country: input.country ?? null,
      neighborhood: input.neighborhood ?? null,
      description: input.description ?? null,
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      approx_latitude: derived ? derived.approx_latitude : input.approxLatitude ?? null,
      approx_longitude: derived ? derived.approx_longitude : input.approxLongitude ?? null,
      vibe_tags: input.vibeTags ?? [],
      price_range: input.priceRange ?? null,
      safety_notes: input.safetyNotes ?? null,
      best_time_to_go: input.bestTimeToGo ?? null,
      layover_safe: input.layoverSafe ?? false,
      minimum_layover_minutes: input.minimumLayoverMinutes ?? null,
      sensitivity_level: input.sensitivityLevel ?? "public",
      submitted_by: input.submittedBy,
      status: "pending",
      image_url: input.imageUrl ?? null,
      // ── Fields from the dedicated "Add a Gem" creation flow ─────────────────
      // These columns are written only when the caller provides them so that
      // legacy submissions that omit them do not include the column keys in the
      // insert payload at all.  PostgREST rejects any column key that is absent
      // from the live schema — even with a null value — so unconditional writes
      // would break ALL submissions before the migration is applied.
      // Remove the `!== undefined` guards once the columns are confirmed live.
      ...(input.canonicalPlaceId !== undefined
        ? { canonical_place_id: input.canonicalPlaceId }
        : {}),
      ...(input.sourceConfirmation !== undefined
        ? { source_confirmation: input.sourceConfirmation }
        : {}),
      ...(input.visibility !== undefined
        ? { visibility: input.visibility }
        : {}),
      ...(input.accessibility !== undefined
        ? { accessibility: input.accessibility }
        : {}),
      ...(input.crowdLevel !== undefined
        ? { crowd_level: input.crowdLevel }
        : {}),
    })
    .select(GEM_SELECT_COLS)
    .single();

  if (error) throw error;

  // hidden_gems has no trip_id column — attaching a gem to a trip at
  // submission time is recorded the same way the /:id/plan endpoint does it:
  // a trip_plan_items row (source_type="hidden_gem", source_id=gem id).
  // Best-effort: a failure here should not fail gem submission itself.
  if (input.tripId) {
    // Trip Kernel path (§4.1 ADD_PLAN, capability crew; needs migration 2590
    // for added_by / description / city / country — a 2500 function drops
    // them). routes/hiddenGems.ts POST /hidden-gems verified trip + membership
    // before calling; this service has no check of its own and the kernel's
    // crew re-check is the first one at this layer. One difference on THIS path
    // only: location_is_private is sent as true, the table default the insert
    // relies on. Both store the submitter as creator_id, which is what lets the
    // trip see a "Trip Members Only" gem. Key gem:<id>:attach is deterministic:
    // a gem is attached at submission exactly once. Best-effort, like the
    // insert: a rejection is logged, never fatal to the submission.
    const kernel = await tripKernelClient(db);
    if (kernel) {
      const r = await executeTripCommand(kernel, {
        commandId: randomUUID(),
        tripId: input.tripId,
        actorUserId: input.submittedBy,
        expectedTripVersion: null,
        idempotencyKey: `gem:${(data as any).id}:attach`,
        type: "ADD_PLAN",
        payload: {
          added_by: input.submittedBy,
          source_type: "hidden_gem",
          source_id: (data as any).id,
          title: (data as any).name,
          description: (data as any).description ?? null,
          location_name: (data as any).name,
          city: (data as any).city,
          country: (data as any).country ?? null,
          category: (data as any).category,
          location_is_private: true,
        },
      });
      if (!r.ok) logger.warn({ reason: r.reason, gemId: (data as any).id, tripId: input.tripId }, "submitGem: trip kernel refused attaching gem to trip plan");
    } else {
    // trip-kernel:legacy-path — flag-off twin of ADD_PLAN above.
    await db
      .from("trip_plan_items")
      .insert({
        trip_id: input.tripId, creator_id: input.submittedBy,
        added_by: input.submittedBy,
        source_type: "hidden_gem",
        source_id: (data as any).id,
        title: (data as any).name,
        description: (data as any).description ?? null,
        location_name: (data as any).name,
        city: (data as any).city,
        country: (data as any).country ?? null,
        category: (data as any).category,
      })
      .then(({ error: planError }) => {
        if (planError) logger.warn({ err: planError, gemId: (data as any).id, tripId: input.tripId }, "submitGem: failed to attach gem to trip plan");
      });
    }
  }

  // Canonical dual-write (flag-gated OFF; fail-soft — legacy image_url path
  // unaffected). Records media_assets + media_attachments(entityType=hidden_gem)
  // so the gem photo joins the §6.1 canonical model once the flag is lit.
  if (input.imageUrl) {
    void recordEntityMedia(db, {
      ownerUserId: input.submittedBy,
      publicUrl: input.imageUrl,
      entityType: "hidden_gem",
      entityId: (data as any).id as string,
      isCover: true,
      sourceType: "community",
    });
  }

  return data;
}

/** Get a single gem by ID. */
export async function getGem(db: SupabaseClient, gemId: string, projection: "standard" | "submission" = "standard") {
  const { data, error } = await db
    .from("hidden_gems")
    .select(projection === "submission" ? GEM_SELECT_COLS + ",crowd_level,accessibility,source_confirmation" : GEM_SELECT_COLS)
    .eq("id", gemId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * List gems with filters.
 *
 * Ordering is NOT popularity-first (§16.2). It was `save_count DESC`, which
 * made the raw list rank by saves — the exact popularity-first behaviour the
 * spec forbids for gems, and a path (layover-safe, trip-city) that does NOT go
 * through the evidence-based discovery ranker. It now orders by the verification
 * ladder then recency: `verification_level DESC` (the enum is defined
 * unverified→…→admin, so DESC puts admin/guide/gps first) then `updated_at
 * DESC`. Evidence and freshness, never save count.
 *
 * A viewer in more than 50 circles is answered from several reads (readVisibleGems).
 * Each of them then starts at the first row, because an offset counts over all of them.
 */
export async function listGems(db: SupabaseClient, opts: GemListOptions = {}) {
  const reader = opts.viewer ?? opts.viewerId, viewerId = gemReaderId(reader);
  const limit = opts.limit ?? 40, offset = opts.offset ?? 0;
  const { data, error } = await readVisibleGems(reader, (visible, _parts, page) => {
    let q = db
      .from("hidden_gems")
      .select(GEM_SELECT_COLS)
      .eq("status", opts.status ?? "active")
      .order("verification_level", { ascending: false })
      .order("updated_at", { ascending: false }).order("id") // pages of equal rows must not overlap
      .limit(page.to - page.from + 1);
    q = visible(q); const notBlocked = notBlockedGemFilter(opts.blockedIds); if (notBlocked) q = q.or(notBlocked);
    if (opts.city) q = q.ilike("city", opts.city);
    if (opts.neighborhood) q = inNeighborhood(q, opts.neighborhood, viewerId);
    if (opts.category) q = q.eq("category", opts.category);
    if (opts.layoverSafe) {
      q = q.eq("layover_safe", true);
      if (opts.minLayoverMinutes) {
        q = q.lte("minimum_layover_minutes", opts.minLayoverMinutes);
      }
    }
    if (opts.verificationLevel) q = q.eq("verification_level", opts.verificationLevel);
    if (page.from) q = q.range(page.from, page.to);
    return q;
  }, { order: bestVerifiedFirst, offset, limit });
  if (error) throw error;
  return (data ?? []).filter((gem: any) => gemVisibleTo(gem, reader) && !(gem.submitted_by && opts.blockedIds?.has(gem.submitted_by)));
}

/** The order of the query above. The ladder is the database's own (hidden_gem_verification_level, migration 0043). */
const VERIFICATION_LADDER = ["unverified", "community", "guide", "gps_verified", "admin"];
const bestVerifiedFirst = (a: any, b: any): number =>
  VERIFICATION_LADDER.indexOf(b.verification_level) - VERIFICATION_LADDER.indexOf(a.verification_level) || newestFirst("updated_at")(a, b);

/** Shared patch builder. */
/**
 * The owner-edit column allowlist, and the APPLICATION half of the
 * self-publish boundary.
 *
 * `hidden_gems.status` (publication), `verification_level`, `moderation_status`
 * and `guide_verified_by` are set by verification/moderation through the
 * service role. The public Discovery feed and Compass read gems where
 * status = 'active', so a self-set status injects unmoderated, self-"verified"
 * content into Discovery. Migration 2147 grants authenticated column-UPDATE on
 * exactly the fields below and revokes the rest; that grant is asserted by
 * src/test/hiddenGemSelfPublish.test.ts, which is a LIVE-DB suite and does not
 * run without CI credentials (it refuses, loudly, rather than passing vacuously).
 *
 * This function is the half that runs on every request and IS testable here:
 * updateGem passes a caller-supplied patch straight into it, so anything not
 * listed is dropped before the UPDATE is built. Both halves must hold — the
 * route reaches hidden_gems through the SERVICE client, which bypasses RLS, so
 * on that path this allowlist is the only thing standing between a caller and
 * `status`.
 *
 * See src/test/hiddenGemUpdateBoundary.test.ts.
 */
function buildPatch(patch: Partial<{
  name: string;
  description: string;
  safetyNotes: string;
  bestTimeToGo: string;
  localEtiquette: string;
  vibeTags: string[];
  priceRange: string;
  sensitivityLevel: string;
  layoverSafe: boolean;
  minimumLayoverMinutes: number;
}>): Record<string, unknown> {
  const dbPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.name !== undefined)                dbPatch.name = patch.name;
  if (patch.description !== undefined)         dbPatch.description = patch.description;
  if (patch.safetyNotes !== undefined)         dbPatch.safety_notes = patch.safetyNotes;
  if (patch.bestTimeToGo !== undefined)        dbPatch.best_time_to_go = patch.bestTimeToGo;
  if (patch.localEtiquette !== undefined)      dbPatch.local_etiquette = patch.localEtiquette;
  if (patch.vibeTags !== undefined)            dbPatch.vibe_tags = patch.vibeTags;
  if (patch.priceRange !== undefined)          dbPatch.price_range = patch.priceRange;
  if (patch.sensitivityLevel !== undefined)    dbPatch.sensitivity_level = patch.sensitivityLevel;
  if (patch.layoverSafe !== undefined)         dbPatch.layover_safe = patch.layoverSafe;
  if (patch.minimumLayoverMinutes !== undefined) dbPatch.minimum_layover_minutes = patch.minimumLayoverMinutes;
  return dbPatch;
}

export type GemPatch = Parameters<typeof buildPatch>[0];

/**
 * Update a gem as the owner.
 * All fields may be changed. Restricted to submitted_by = userId. The level may
 * not show more than an administrator allowed: then nothing is written and a
 * GemLevelError is thrown.
 */
export async function updateGem(
  db: SupabaseClient,
  gemId: string,
  userId: string,
  patch: GemPatch,
) {
  const checked = patch.sensitivityLevel === undefined ? null : await checkOwnersLevel(db, gemId, userId, patch.sensitivityLevel);
  let write = db
    .from("hidden_gems")
    .update(buildPatch(patch))
    .eq("id", gemId)
    .eq("submitted_by", userId);
  if (checked) write = write.eq("sensitivity_level", checked.sensitivity_level as never); if (checked?.updated_at !== undefined) write = checked.updated_at === null ? write.is("updated_at", null) : write.eq("updated_at", checked.updated_at);
  const { data, error } = await write.select(GEM_SELECT_COLS).single();

  if (error) throw refusedByLevelGuard(error) ?? (checked && error.code === "PGRST116" ? gemLevelChanged() : error);
  return storeApproximatePoint(db, data as any); // e.g. a public gem that has just become approximate
}

/**
 * Update a gem as an active Local Guide.
 * Guides may only contribute community-knowledge fields:
 * safety_notes, best_time_to_go, local_etiquette, vibe_tags.
 * Guides are NOT allowed to change name, coords, sensitivity, or owner.
 */
export async function updateGemAsGuide(
  db: SupabaseClient,
  gemId: string,
  guideId: string,
  patch: Pick<GemPatch, "safetyNotes" | "bestTimeToGo" | "localEtiquette" | "vibeTags">,
) {
  // Verify guide is active.
  //
  // supabase-js RESOLVES on a database error, so an unreadable
  // local_guide_profiles arrives as `guideRow === null` — the same shape as
  // "this user is not a guide". The refusal below is therefore the answer in
  // both cases, and that is the RIGHT direction (an unverifiable guide claim
  // must not license editing someone else's gem). It was silent, which is the
  // part that was accidental: a permanently unreadable guide table would revoke
  // every guide in the system and look exactly like nobody having applied.
  const { data: guideRow, error: guideErr } = await db
    .from("local_guide_profiles")
    .select("status, city_expertise")
    .eq("user_id", guideId)
    .maybeSingle();

  if (guideErr) {
    logger.warn(
      { err: guideErr, guideId, gemId, code: "guide_status_unreadable" },
      "updateGemAsGuide: local_guide_profiles unreadable — refusing the edit (fail-closed)",
    );
  }

  if (!guideRow || (guideRow as any).status !== "active") {
    throw Object.assign(new Error("Not an active local guide"), { code: "not_a_guide" });
  }

  // Build patch — guide-safe fields only
  const safePatch: GemPatch = {};
  if (patch.safetyNotes    !== undefined) safePatch.safetyNotes    = patch.safetyNotes;
  if (patch.bestTimeToGo   !== undefined) safePatch.bestTimeToGo   = patch.bestTimeToGo;
  if (patch.localEtiquette !== undefined) safePatch.localEtiquette = patch.localEtiquette;
  if (patch.vibeTags       !== undefined) safePatch.vibeTags       = patch.vibeTags;

  const { data, error } = await db
    .from("hidden_gems")
    .update(buildPatch(safePatch))
    .eq("id", gemId)
    .eq("status", "active")   // guides can only touch active gems
    .select(GEM_SELECT_COLS)
    .single();

  if (error) throw error;
  return storeApproximatePoint(db, data as any);
}

export interface SaveGemResult {
  /** The save row already existed; nothing was written and nothing counted. */
  alreadySaved: boolean;
  /** A new save and its exact count commit together (migration 4012).
   * False for an existing bookmark, whose count does not move. */
  saveCountIncremented: boolean;
}

/** Save a gem for the caller (idempotent). Returns whether it was new. */
export async function saveGem(
  db: SupabaseClient,
  gemId: string,
  userId: string,
): Promise<SaveGemResult> {
  // The idempotency guard. An unreadable hidden_gem_saves resolves as
  // `{ data: null }` and so reads as "not saved yet", which sends us into the
  // INSERT and, more to the point, into the save_count increment below — a
  // counter that is bumped once per *new* save and has no way back. A user who
  // already saved the gem gets it counted twice. Throw, matching the insert
  // failure two lines down.
  const { data: existing, error: existingErr } = await db
    .from("hidden_gem_saves")
    .select("gem_id")
    .eq("gem_id", gemId)
    .eq("user_id", userId)
    .maybeSingle();

  if (existingErr) {
    logger.warn({ err: existingErr, gemId, userId }, "saveGem: existing-save lookup failed");
    throw existingErr;
  }

  if (existing) return { alreadySaved: true, saveCountIncremented: false };

  const { error } = await db
    .from("hidden_gem_saves")
    .insert({ gem_id: gemId, user_id: userId });
  if (error) {
    // Concurrent idempotent save: only accept the unique collision when the
    // committed bookmark can actually be read back.
    if (error.code === "23505") {
      const again = await db.from("hidden_gem_saves").select("gem_id").eq("gem_id", gemId).eq("user_id", userId).maybeSingle();
      if (!again.error && again.data) return { alreadySaved: true, saveCountIncremented: false };
    }
    throw error;
  }

  // Migration 4012 commits the private collection membership and exact save
  // count in the insert transaction. A second application increment would
  // double-count, and a failed trigger rolls back the save itself.
  const saveCountIncremented = true;

  // Feed into Trust Engine (fire-and-forget; flag-gated internally)
  void recordTrustEvent(db, {
    userId,
    eventType: "gem_saved",
    category: "community_value",
    delta: 1,
    severity: "minor",
    sourceType: "hidden_gem",
    sourceId: gemId,
    dedupWindowHours: 48,
  });

  return { alreadySaved: false, saveCountIncremented };
}

/** Unsave a gem. */
export async function unsaveGem(
  db: SupabaseClient,
  gemId: string,
  userId: string,
): Promise<{ removed: boolean }> {
  const { error, data } = await db
    .from("hidden_gem_saves")
    .delete()
    .eq("gem_id", gemId)
    .eq("user_id", userId)
    .select("gem_id");

  if (error) throw error;
  return { removed: (data ?? []).length > 0 };
}

/**
 * Check if a user has saved a specific gem.
 *
 * NO CALLERS as of this commit (reported to the lane owner rather than deleted).
 * The unreadable-table case is still resolved here rather than left for whoever
 * wires it up: supabase-js resolves on a database error, so `data === null`
 * covers both "not saved" and "could not tell". This function's name promises an
 * ANSWER, and "false" is the wrong shape for "unknown" — a caller would read it
 * as "not saved" and, for instance, re-save and re-count. It throws, matching
 * saveGem's own dedup read two functions up, so an unknown cannot be mistaken
 * for a no.
 */
export async function hasSavedGem(
  db: SupabaseClient,
  gemId: string,
  userId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from("hidden_gem_saves")
    .select("gem_id")
    .eq("gem_id", gemId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    logger.warn({ err: error, gemId, userId }, "hasSavedGem: hidden_gem_saves lookup failed");
    throw error;
  }
  return !!data;
}

/**
 * List gems saved by a user. A saved id grants no read access: the detail door's
 * rule applies, so a gem they may not see now, or that moderation has taken out, is
 * left out unless it is their own. In the query too, or those would use up the limit.
 * A plain id gets no "My circle" gem of anybody else; a GemViewer those of its circles.
 */
export async function listSavedGems(
  db: SupabaseClient,
  viewer: string | GemViewer,
  limit = 40,
): Promise<any[]> {
  const { data, error } = await readVisibleGems(viewer, (visible) => visible(db
    .from("hidden_gem_saves")
    .select(`gem_id, saved_at, hidden_gems!inner(${GEM_SELECT_COLS})`)
    .eq("user_id", gemReaderId(viewer)!))
    .order("saved_at", { ascending: false })
    .limit(limit), { openOnly: true, referencedTable: "hidden_gems", order: newestFirst("saved_at"), limit });

  if (error) throw error;
  return (data ?? []).filter((r: any) => mayOpenGem(r.hidden_gems, viewer)).map((r: any) => ({
    savedAt: r.saved_at,
    ...(r.hidden_gems ?? {}),
  }));
}
