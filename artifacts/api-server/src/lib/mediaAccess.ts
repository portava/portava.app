import { TELEGRAPH_MEDIA_RETENTION } from "./capability/registry.js";
import { readRestoredMediaSource, recoveryPathStillUsable } from "./media/restoredMediaSource.js";
import { probeSchemaReadiness } from "./capability/schemaCapability.js"; import { errorText, logger } from "./logger.js";
import { filterCurrentPostAuthors } from './postAuthorAudience.js'; import { wherePlaceIs } from "./placeIdBridge.js";
/**
 * mediaAccess — SERVER-side authorization for media BYTES (bucket privacy).
 *
 * The audit's #1 finding: every media bucket is public-read, so row-level
 * visibility/block gating controls who gets a URL while the bytes stay
 * world-readable. This module is the object-layer fix: given a viewer and a
 * (bucket, path), decide whether that viewer may fetch the file — by resolving
 * what entity references it and reusing the SAME rules the rows enforce
 * (owner, blocks fail-closed, visibility, membership).
 *
 * DENY BY DEFAULT: an object nothing references (orphan/unknown) is denied.
 * A story, a highlight, a memory, an event, a gem and a trip open their file to the
 * people their own page shows it to: this module asks the page's rule and has no copy of it.
 * Anything it has no rule for is denied rather than guessed at.
 *
 * Used by GET /api/media/file/* which serves a 302 to a short-lived
 * signed URL (both buckets are PRIVATE).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isLiveTripMember } from "./http.js";
import { fetchBlockedSet } from "./blocks.js";
import { resolveProfileVisibility } from "./profileVisibility.js";
import {
  authorizeMediaAttachment,
  authorizeMediaContext,
} from "./mediaVisibility.js";
import {
  historyBoundEnabled,
  membershipSelect,
  visibleFromOf,
  withinWindow,
} from "../services/groupChatHistoryBound.js";
import { hiddenItemKeys, itemKey } from "../services/memory/memoryItemVisibility.js"; import { canReadMemory } from "../services/memory/memoryReadPolicy.js"; import { askOwners } from "./contentOwnerAccounts.js";
import { resolveStoryRetentionConfig, retentionDatesFor } from "../services/stories/storyRetentionPolicy.js"; import { circleSeatRefusal, withoutBlockedSeats } from "./circleSeat.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Branches 3a–3g decide access by looking the object up in a table: a row means
 * "this entity publishes the object, apply its rules", no row means "nothing
 * here references it, try the next branch". A REJECTED query — a renamed column,
 * a table not yet migrated, a malformed `or()` filter — returns
 * `{ data: null, error }` rather than throwing, so it reads as the second case
 * exactly, the branch falls through, and §4 denies with no trace.
 *
 * The deny is the safe outcome and is deliberately left alone. What is not safe
 * is that it is indistinguishable from a policy deny: the incident recorded in
 * the urlForms comment below — three live public posts whose media loaded for
 * their owner and for nobody else — is this failure seen from the outside, and
 * nothing in the logs said so. Binding the error costs nothing and makes the
 * next occurrence diagnosable.
 */
function noteLookupFailure(
  branch: string,
  error: unknown,
  ctx: Record<string, unknown>,
): void {
  if (!error) return;
  console.warn(
    `mediaAccess: ${branch} lookup failed — this branch cannot decide and access falls through to deny`,
    { ...ctx, error: errorText(error) },
  );
}

/** Compatibility hook for existing test fixtures; authorization is no longer cached. */
export function _clearMediaAccessCache(): void {}

function retainedObjectPath(path: string): boolean {
  // Routes decode their URL input, but stored variant locators may still carry
  // an encoded first segment. Recovery staging has no ordinary read surface;
  // activation requires a verified restoration receipt below. Caption JSON
  // stays behind the caption service's source/manifest authorization.
  try {
    const prefix = decodeURIComponent(path.replace(/^\/+/, "").split("/")[0] ?? "").replace(/^\/+/, "").split("/")[0] ?? "";
    return ["_retained", "manual-captions"].includes(prefix) || prefix === "_recovered" && !path.startsWith("_recovered/");
  }
  catch { return true; }
}

export function publicUrlFor(bucket: string, path: string): string | null {
  const base = process.env.SUPABASE_URL;
  if (!base) return null;
  return `${new URL(base).origin}/storage/v1/object/public/${bucket}/${path}`;
}

/** Owner uid implied by our path conventions, or null. */
export function ownerFromPath(path: string): string | null {
  const segs = path.split("/");
  if (UUID_RE.test(segs[0] ?? "")) return segs[0];
  if (
    (segs[0] === "stories" ||
      segs[0] === "memories" ||
      segs[0] === "avatars" ||
      segs[0] === "covers") &&
    UUID_RE.test(segs[1] ?? "")
  )
    return segs[1];
  return null;
}

async function isTripMember(sc: SupabaseClient, tripId: string, viewerId: string): Promise<boolean> {
  try { return await isLiveTripMember(sc, tripId, viewerId); }
  catch { return false; }
}

/** Memory photos read per file, the newest first. */
const MEMORY_ITEM_CAP = 25;

/** Where the file owner's own memories, in one of these states, hold this file. Nowhere when they cannot be read. */
async function memoriesOfFile(
  sc: SupabaseClient, owner: string, urlForms: string[], states: string[], where: Record<string, unknown>,
) {
  const { data, error } = await sc
    .from("memory_items")
    .select("id, memory_id, memories!inner(id, owner_id, state, visibility, trip_id, allowed_user_ids, hidden_user_ids)")
    .in("media_url", urlForms).eq("memories.owner_id", owner).in("memories.state", states) // by owner: `media_url` has no index
    .order("created_at", { ascending: false }).limit(MEMORY_ITEM_CAP);
  noteLookupFailure("memory photos", error, where);
  return error ? [] : ((data ?? []) as unknown as Array<{ id: string; memory_id: string; memories: Record<string, unknown> }>);
}

/**
 * Whether one of the file owner's own memories shows this file to `viewerId`:
 * by the rule of the memory's own page, and not where its owner has hidden the
 * photo in it. A read that fails opens nothing.
 */
async function memoryOpens(sc: SupabaseClient, owner: string, viewerId: string, urlForms: string[], where: Record<string, unknown>): Promise<boolean> {
  try {
    const items = await memoriesOfFile(sc, owner, urlForms, ["published"], where);
    if (items.length === 0) return await passportMemoryOpens(sc, owner, viewerId, urlForms, where);
    const hidden = await hiddenItemKeys(sc, items.map((item) => item.memory_id));
    if (!hidden.ok) { noteLookupFailure("hidden memory photos", hidden.detail, where); return false; }
    const account = await askOwners(sc, viewerId, [owner], undefined, "memory photo");
    for (const item of items) {
      if (hidden.keys.has(itemKey(item.id))) continue;
      if (await canReadMemory(sc, item.memories, viewerId, "single", undefined, undefined, account)) return true;
    }
    return await passportMemoryOpens(sc, owner, viewerId, urlForms, where);
  } catch (err) { noteLookupFailure("memory photos", err, where); return false; }
}

/**
 * How many `post_media` rows one object may be attached to before this module
 * refuses to reason about it. `post_media` carries no UNIQUE constraint on
 * `storage_path`, so the row count is genuinely unbounded; a bound is needed
 * both to cap the per-row `posts` reads and to keep the deny-if-any scan from
 * running over a truncated page.
 */
const POST_MEDIA_ATTACHMENT_CAP = 50;

/**
 * `post_media.moderation_status` values that deny the bytes. IDENTICAL to what
 * this branch has always denied. `post_media_moderation_status_check` is
 * `CHECK (moderation_status = ANY (ARRAY['pending','approved','flagged','rejected']))`
 * in both databases (lib/media/mediaProjection.ts:187-193 records the
 * pg_constraint read), so this set is the whole unservable half of that
 * vocabulary. It is NOT widened to the §36 canonical values — that is a
 * MEDIA_CANONICAL_FLAG question and this file does not answer it.
 */
const UNSERVABLE_ATTACHMENT_MODERATION: ReadonlySet<string> = new Set([
  "rejected",
  "flagged",
]);

function postVisible(post: any, viewerId: string): "allow" | "deny" | "trip" {
  if (post.deleted_at != null) return "deny";
  if (post.status && post.status !== "active") return "deny";
  if (post.postcard_draft_state === "draft" || post.postcard_draft_state === "cancelled") return "deny";
  // Delayed-publish gate (audit 1e): unpublished post media is owner-only.
  if (post.post_status && post.post_status !== "published") return "deny";
  if (post.author_id === viewerId) return "allow";
  if (post.visibility === "public") return "allow";
  if (post.visibility === "trip_only" && post.trip_id) return "trip";
  return "deny"; // private + anything richer → conservative deny
}

/** Current account authority shared by media reads and upload entry points.
 * Recovery login is not permission to read or create media. */
export async function mediaAccountAllowsAccess(sc: SupabaseClient, viewerId: string): Promise<boolean> {
  // Login must still reach explicit recovery actions. Byte access requires the
  // current account snapshot before source authorization; canonical
  // media and its lifecycle receipts can disappear before auth erasure ends.
  try {
    const account = await sc.rpc("account_recovery_status", { p_user: viewerId });
    if (account.error !== null || account.data?.userId !== viewerId
      || account.data?.accountStatus !== "active" || account.data?.mediaAccessAllowed !== true) return false;
    return true;
  } catch { return false; }
}

/**
 * May `viewerId` fetch the bytes at (bucket, path)? Fail-closed everywhere:
 * unknown object, unreadable block list, or unmodeled sharing → deny.
 */
export async function authorizeMediaAccess(
  sc: SupabaseClient,
  viewerId: string,
  bucket: string,
  path: string,
): Promise<boolean> {
  if (retainedObjectPath(path) || !isExactObjectPath(bucket, path)) return false; // the answer must be about the file that will be read (lib/mediaUrl.ts)
  if (!await mediaAccountAllowsAccess(sc, viewerId)) return false;
  // Profile deactivation, disclosure, follows and blocks can change in another
  // process just like post attachment visibility. Every request must consult
  // their existing owners; an earlier allow is not current authorization.
  return decide(sc, viewerId, bucket, path);
}

/**
 * True when this object belongs to a story its OWNER has deleted.
 *
 * ── WHY THE OWNER IS CHECKED AT ALL ──────────────────────────────────────────
 * Until now the owner short-circuit above was unconditional: your own bytes,
 * always yours, no lookup. That was right while expiry deleted the file,
 * because there was nothing left to serve. Two changes together make it wrong.
 * Expired stories are now kept for the owner's archive, so the bytes survive;
 * and an owner-deleted story is now a row with a 30-day recovery clock rather
 * than a row on its way out within the hour.
 *
 * The owner's decision was "delete this". Answering a direct request for its
 * photo with the photo makes that decision mean "hide it from the list", which
 * is not what the word says and not what the retention copy promises.
 *
 * ── WHY THE RECOVERY WINDOW IS THE LINE, NOT `state = 'deleted'` ─────────────
 * An earlier version of this denied on `state === "deleted"` alone. That was
 * wrong, and the archive screen is the proof: its "Deleted" tab renders each
 * recoverable story's thumbnail, so denying the bytes blanks every row and the
 * owner is asked to choose what to restore from a list of grey squares. The
 * approved policy is a DISCLOSED owner-only recovery window, and a window the
 * owner cannot see into is not the window that was published.
 *
 * So the line is `retentionDatesFor(...).recoverable`: inside the window the
 * bytes are the owner's, and the moment it closes they are not — which covers
 * the gap this branch actually exists for, between the window closing and the
 * hourly job reaching the row. The window itself is computed in ONE place
 * (services/stories/storyRetentionPolicy.ts) and read here, rather than
 * re-derived, so the relay cannot disagree with the date the archive printed.
 *
 * This is NOT an audience question — a deleted story shows the audience nothing
 * (3d). It is about whether the product keeps its own word to the
 * person who owns the content.
 *
 * ── WHY AN UNREADABLE TABLE DENIES ───────────────────────────────────────────
 * A read that fails cannot establish that the story is live, and this file's
 * posture everywhere else is that a branch which cannot decide denies. The
 * clamp in mediaAccessDeadline() already made the same call for the same
 * question from the audience's side, returning the present instant rather than
 * null on a failed read; the owner's side answering "sure, here it is" to the
 * identical failure would be the two halves of one boundary disagreeing.
 *
 * The cost is stated rather than hidden: while `stories` is unreadable, an
 * owner's own media does not serve. That is a real availability regression on
 * the hottest media path, and it is accepted because a deletion promise that
 * holds only while the database is healthy is not a promise. The read is a
 * single indexed lookup (`stories_media_url_idx`, migrations/2027).
 *
 * A story in any other state — active, expired, saved, removed — is the
 * owner's to see. Expiry is an audience boundary and deliberately not an owner
 * one; that is what the archive is.
 */
async function ownerDeletedThisStory(
  sc: SupabaseClient,
  viewerId: string,
  bucket: string,
  path: string,
): Promise<boolean> {
  if (bucket !== "post-media") return false;

  const publicUrl = publicUrlFor(bucket, path);
  const urlForms = [publicUrl, `${bucket}/${path}`].filter(
    (u): u is string => typeof u === "string" && u.length > 0,
  );
  // No URL form to match on means the lookup cannot run at all. Denying the
  // owner every object under a misconfigured SUPABASE_URL would take the whole
  // app down for a rule about deleted stories, so this returns "not deleted"
  // and leaves the decision where it was before this function existed.
  if (urlForms.length === 0) return false;

  try {
    const { data, error } = await sc
      .from("stories")
      .select("owner_id, state, expires_at, deleted_at, saved_to_highlight_id")
      // Someone else's story row pointing at this object does not get to revoke
      // the object owner's access to their own bytes — the same attribution rule
      // branch 3d applies in the other direction.
      .in("media_url", urlForms).eq("owner_id", viewerId)
      .order("expires_at", { ascending: false }).limit(STORY_ROW_CAP);
    if (error) {
      noteLookupFailure("owner deleted-story", error, { bucket, path });
      return true; // cannot establish the state → deny, per the docblock
    }
    const stories = (data as any[]) ?? [];
    if (stories.length === 0) return false; // not story media at all
    // Inside the disclosed recovery window the owner keeps their bytes: the
    // archive's Deleted tab shows them what they are about to restore. Once it closes they do not, whether or
    // not the hourly job has reached the row — unless the photo is still theirs in another story, as a highlight, in a memory or as a picture of something else they show (pictureOpens), which stays.
    const config = resolveStoryRetentionConfig();
    if (stories.some((story) => story.state !== "deleted" || retentionDatesFor(story, config).recoverable)) return false;
    return !(await ownerKeepsHighlight(sc, viewerId, urlForms, { bucket, path })) && (await memoriesOfFile(sc, viewerId, urlForms, OWN_MEMORY_STATES, { bucket, path })).length === 0 && (await passportMemoriesOfFile(sc, viewerId, urlForms, { bucket, path })).length === 0 && !(await pictureOpens(sc, viewerId, viewerId, urlForms, { bucket, path }));
  } catch (err) {
    noteLookupFailure("owner deleted-story", err, { bucket, path });
    return true;
  }
}

async function decide(
  sc: SupabaseClient,
  viewerId: string,
  bucket: string,
  path: string, shownInReview: boolean = false,
): Promise<boolean> {
  if (retainedObjectPath(path)) return false;
  // ── profile-media: avatars and cover photos ────────────────────────────────
  // Previously universally visible; now gated by the profile's own visibility
  // settings (private profile → followers/friends only; blocked → deny).
  if (bucket === "profile-media") {
    const owner = ownerFromPath(path);
    if (!owner) return false; // can't determine owner → deny
    if (owner === viewerId) return true; // own media always allowed

    // Block check — fail-closed (null = DB error → deny).
    const blocked = await fetchBlockedSet(sc, viewerId);
    if (blocked === null) return false;
    if (blocked.has(owner)) return false;

    // Profile visibility — fail-closed on missing profile.
    try {
      const { data: profile } = await sc
        .from("profiles")
        .select("is_private, passport_visibility, account_status, show_profile_picture_publicly")
        .eq("id", owner)
        .maybeSingle();
      if (!profile) return false;
      const { visibility } = await resolveProfileVisibility(
        sc,
        viewerId,
        owner,
        profile as any,
      );
      // "full" and "followers_only" both grant access to media bytes by default.
      if (!(visibility === "full" || visibility === "followers_only")) return false;

      // Additional gate for avatar paths when the owner has opted out of public
      // photo display. Only public-profile strangers are blocked — viewers who
      // reached this point via an authorized private-profile relationship (follower
      // or friend) are always allowed.
      if (
        path.startsWith("avatars/") &&
        (profile as any).show_profile_picture_publicly === false
      ) {
        // Private-profile viewers: resolveProfileVisibility already proved a direct
        // follow/friend relationship → allow the avatar.
        if ((profile as any).is_private) return true;

        // Public-profile viewers: "full" visibility can be granted to strangers;
        // check for an explicit follow or friendship instead.
        const [followRes, friendResA, friendResB] = await Promise.all([
          // `user_follows` is (follower_id, following_id, created_at) — it has
          // no `id` column, so selecting one raised 42703 and this arm always
          // resolved to `{ data: null }`: a plain follower was wrongly denied
          // the owner's avatar unless a user_friendships row happened to exist.
          // `follower_id` is the column lib/profileVisibility.ts:156 selects
          // for the identical existence check.
          sc.from("user_follows").select("follower_id")
            .eq("follower_id", viewerId).eq("following_id", owner)
            .maybeSingle().then(undefined, () => ({ data: null })),
          sc.from("user_friendships").select("user_a")
            .eq("user_a", viewerId).eq("user_b", owner)
            .maybeSingle().then(undefined, () => ({ data: null })),
          sc.from("user_friendships").select("user_a")
            .eq("user_a", owner).eq("user_b", viewerId)
            .maybeSingle().then(undefined, () => ({ data: null })),
        ]);
        return followRes.data !== null || friendResA.data !== null || friendResB.data !== null;
      }

      return true;
    } catch {
      return false; // fail-closed
    }
  }

  if (bucket !== "post-media") return false;
  if (path.startsWith("_recovered/")) {
    const restored = await readRestoredMediaSource(sc, bucket, path);
    if (!restored) return false;
    if (path !== restored.sourcePath) return decide(sc, viewerId, bucket, restored.sourcePath);
  }
  // Restoration moves identity to a new key. The original receipt also
  // revokes the old key when no current asset remains at that address.
  if (!(await recoveryPathStillUsable(sc, bucket, path))) return false;
  // telegraph_history_bound_enabled reaches this shared byte authorization.
  // Every post-media reader needs withdrawal state, independently of that flag.
  if ((await probeSchemaReadiness(sc, TELEGRAPH_MEDIA_RETENTION)).state !== "ready") return false;
  { const posterOf = derivedPosterBase(path); if (posterOf !== null) return decide(sc, viewerId, bucket, posterOf); } // §37: a poster IS its video
  // Recorded derivatives inherit the original's terminal moderation even for
  // the owner. A copied Memory URL grants no exception to removal of the bytes.
  const variantUrl = publicUrlFor(bucket, path);
  const original = await originalOfRecordedVariant(sc, path, variantUrl ? [variantUrl, `${bucket}/${path}`] : [`${bucket}/${path}`]);
  if (original === "deny") return false;
  if (original !== null) return decide(sc, viewerId, bucket, original);

  // Forwarded copies are a private derivative, including for their owner.
  // Never let an abandoned upload or tombstoned derivative use the owner shortcut.
  let forwardMediaAllowed = false;
  if (path.includes('/telegraph-forwards/')) {
    const match = /^[0-9a-f-]{36}\/telegraph-forwards\/([0-9a-f-]{36})\/(?:[0-9]+(?:\.thumb\.jpg)?)$/.exec(path);
    if (!match) return false;
    try {
      const access = await sc.rpc('telegraph_can_read_forward_media', { p_id: match[1], p_viewer: viewerId, p_path: path });
      if (access.error || access.data !== true) return false; const copy = await sc.from("messages").select("thread_id, sender_id, created_at").eq('id', match[1]).maybeSingle();
      if (copy.error || (copy.data?.thread_id && await circleSeatRefusal(sc, String(copy.data.thread_id), viewerId))) return false; forwardMediaAllowed = true;
    } catch { return false; }
  }
  // Unpublished composer uploads remain owner-only even if another surface
  // tries to attach a guessed key. Explicit cancellation denies the owner too.
  try {
    if (path.includes('/composer-drafts/') || path.includes('/capture-stamps/')) {
    const intent = await sc.from('composer_upload_intents').select('owner_id,state').overlaps('storage_paths', [path]).maybeSingle();
    if (intent.error) return false;
    const draft = intent.data as unknown as { owner_id: string; state: string } | null;
    if (draft && draft.state !== 'published' && (!['uploading','ready'].includes(draft.state) || draft.owner_id !== viewerId)) return false;
    if (path.includes('/composer-drafts/') && !draft) return false;
    }
    const postcard = /^[0-9a-f-]{36}\/([0-9a-f-]{36})\//i.exec(path);
    if (postcard) {
      const parent = await sc.from('posts').select('author_id,postcard_draft_state').eq('id', postcard[1]).maybeSingle();
      if (parent.error) return false;
      if (parent.data?.postcard_draft_state === 'cancelled') return false;
      if (parent.data?.postcard_draft_state === 'draft' && parent.data.author_id !== viewerId) return false;
    }
  } catch { return false; }
  const pathOwner = ownerFromPath(path);
  let owner = pathOwner;
  let canonicalAssetId: string | null = null;
  try {
    const { data: asset, error: assetErr } = await sc
      .from("media_assets")
      .select("id, owner_user_id, moderation_status, deleted_at")
      .eq("storage_bucket", bucket)
      .eq("storage_path", path)
      .maybeSingle();
    noteLookupFailure("media_assets moderation", assetErr, { bucket, path });
    if (assetErr) return false;
    if (asset) {
      // Null/unknown status is not affirmative permission. Upload previews can
      // remain available to their owner, but terminal moderation cannot.
      const status = (asset as any).moderation_status;
      if (typeof status !== "string" || !["processing", "active", "limited", "pending", "approved", "flagged"].includes(status)
        || (asset as any).deleted_at != null) return false;
      canonicalAssetId = (asset as any).id ?? null;
      if (!pathOwner && !isServerMadePath(path)) if ((asset as any).owner_user_id) owner = (asset as any).owner_user_id; // a file belongs to the person its path names; the recorded owner counts only when the path names nobody (_recovered), and never for a generated image, which belongs to its trip, event or place (3g)
    }
  } catch { return false; }
  // Resolve current legacy moderation before the owner shortcut too. If the
  // attachment was removed, its retained ledger decision remains authoritative.
  // A current approved attachment can represent a successful moderation appeal;
  // the historical ledger must not undo that explicit restoration.
  let moderationRows: Array<{ post_id: string; moderation_status: string; processing_status: string; deleted_at?: string | null }>, attachedTo: Set<string>;
  try {
    const current = await sc.from("post_media").select("post_id, moderation_status, processing_status, deleted_at")
      .eq("storage_path", path).limit(POST_MEDIA_ATTACHMENT_CAP);
    if (current.error || !Array.isArray(current.data) || current.data.length >= POST_MEDIA_ATTACHMENT_CAP) return false;
    moderationRows = current.data;
    if (moderationRows.some(row => row.moderation_status === "rejected" || (owner !== viewerId && row.moderation_status === "flagged"))) return false;
    // Retained attachments are not current access authority, including for
    // their owner. An independently active canonical asset still has its own
    // owner authority (shared library media); its terminal states were denied
    // above. Keep moderation holds from every attachment before filtering.
    const hadAttachments = moderationRows.length > 0; attachedTo = new Set(moderationRows.map((row) => String(row.post_id)));
    moderationRows = moderationRows.filter(row => row.deleted_at == null);
    if (hadAttachments && moderationRows.length === 0 && !(canonicalAssetId && owner === viewerId)) return false;
    if (moderationRows.length === 0) {
      const ledger = await sc.from("post_media_moderation_ledger").select("verdict").eq("storage_path", path).limit(1);
      if (ledger.error || !Array.isArray(ledger.data)) return false;
      if (ledger.data.some(row => row.verdict === "rejected" || owner !== viewerId)) return false;
    }
  } catch { return false; }
  if (forwardMediaAllowed) return true;
  if (owner === viewerId && !(await ownerDeletedThisStory(sc, viewerId, bucket, path))) return true; // else a post or a message of theirs may still show it (3a to 3c)

  // 2. Blocks, both directions, fail-closed.
  if (owner) {
    const blocked = await fetchBlockedSet(sc, viewerId);
    if (blocked === null) return false;
    if (blocked.has(owner)) return false;
  } if (shownInReview) return moderationRows.every((row) => row.processing_status === "ready"); // authorizeReviewPhoto, foot of file; a file that is still being prepared may hold what the camera wrote into it (3a)

  const publicUrl = publicUrlFor(bucket, path);
  if (!publicUrl) return false;

  /**
   * EVERY SPELLING OF THIS ONE OBJECT.
   *
   * Branches 3b–3f below decide access by finding the object's URL in a column.
   * They used to match `publicUrl` alone — the absolute
   * `<origin>/storage/v1/object/public/<bucket>/<path>` form — because that is
   * what upload paths used to store.
   *
   * The durable columns have since been canonicalized to the BARE KEY
   * (`<bucket>/<path>`) by 2081_canonicalize_absolute_storage_urls.sql, and the
   * upload endpoints already returned that form after the bucket-privacy
   * cutover. A lookup that knows only the absolute form stops matching those
   * rows, every branch falls through, and §4 denies. That is not a theoretical
   * risk: rewriting posts.media_urls made exactly that happen to three live
   * public posts, whose media then loaded for their owner (branch 1, path-owner
   * shortcut) and for nobody else.
   *
   * THIS DOES NOT WIDEN AUTHORIZATION. Both spellings denote the same
   * (bucket, path) pair — the pair this function was called with and has
   * already block-checked. Matching more spellings of the caller's own argument
   * cannot authorize a different object; it can only stop failing to recognise
   * this one. The set of objects reachable is unchanged; the set of column
   * encodings recognised is what grows.
   *
   * Both forms are kept rather than the new one alone: a database where 2081
   * has not been applied still holds absolute URLs, and this file must be
   * correct on both.
   */
  const bareKey = `${bucket}/${path}`;
  const urlForms = [publicUrl, bareKey];
  /** PostgREST `in.(…)` list — values are quoted and commas escaped. */
  const inList = `(${urlForms.map((u) => `"${u.replace(/"/g, '\\"')}"`).join(",")})`;

  let postAuthorReadable: Promise<boolean> | null = null;
  const mayReadAuthorPosts = () => postAuthorReadable ??= filterCurrentPostAuthors(sc, viewerId, [{ author_id: owner ?? undefined }]).then(rows => rows.length > 0).catch(() => false);

  // 3a. Postcard media (post_media.storage_path → parent post rules).
  //
  // THIS BRANCH IS THE ONLY MODERATION CARRIER ON THE post-media PATH, so it is
  // the one branch where falling through is not the safe outcome. Every other
  // branch that fails to read denies (§4). This one used to hand the decision to
  // 3b, which reads `posts.media_urls` — an array of strings carrying no
  // moderation column at all — and allows a public post. MEASURED, three ways,
  // with a request-counting fake:
  //
  //   healthy read, moderation_status='rejected'          → denied   (correct)
  //   same rows, post_media read resolves {error:57P01}   → ALLOWED  (leak)
  //   two post_media rows on one storage_path (PGRST116)  → ALLOWED  (leak)
  //
  // The third needs no injected failure. `post_media_storage_path_idx`
  // (2027_media_private_buckets_prep.sql:31) is a PLAIN index and NO migration
  // puts a UNIQUE constraint on post_media — only `media_assets` has
  // `UNIQUE (storage_bucket, storage_path)` (0191:39). One object attached to
  // two posts is therefore ordinary data, and `.maybeSingle()` answers it with a
  // RESOLVED PGRST116, which read as "no row" exactly like a healthy miss. A
  // moderator's rejection was undone by a second attachment, or by an outage.
  //
  // So: read the rows as a LIST, bind the error, and deny on it.
  //
  // The moderation deny-list is deliberately UNCHANGED (`rejected` | `flagged`).
  // Whether it should also carry the §36 canonical values is a
  // MEDIA_CANONICAL_FLAG question and is not taken here.
  try {
    const pms = moderationRows;
    const pmRows = ((pms as any[]) ?? []); if (pmRows.length === 0) { const original = await originalOfRecordedVariant(sc, path, urlForms); if (original === "deny") return false; if (original !== null) return decide(sc, viewerId, bucket, original); } // §23.7: a recorded, server-derived variant IS its original
    if (pmRows.length > 0) {
      // A truncated page cannot support a deny-if-any scan: an unservable row
      // could be the one that did not fit. Deny instead of guessing.
      if (pmRows.length >= POST_MEDIA_ATTACHMENT_CAP) return false;  if (pmRows.some((r) => String(r?.processing_status ?? "") !== "ready")) return false;  // census-discovery §56 (DV-77): a row that is not `ready` may hold the UNSTRIPPED original (/complete strips in place, THEN marks ready) — never served to anyone but its owner (branch 1)
      // ANY attachment moderated away denies the object. A rejection is recorded
      // per attachment, and this function answers about the BYTES — one post's
      // clean row is not authority to serve what another post's row removed.
      if (pmRows.some((r) => UNSERVABLE_ATTACHMENT_MODERATION.has(String(r?.moderation_status ?? ""))))
        return false;
      // Only a post that OWNS the object may authorize it via post rules. If this
      // post_media row points at an object owned by someone else (or ownership
      // can't be attributed), the post has no authority to publish it — fall
      // through to the other branches (it may be legitimately reachable as e.g. a
      // generated_visual, and if not, §4 denies). This is the trap branches 3d/3e
      // already guard against.
      let allStand = true; // each of the owner's own posts could still be shown to somebody (postStands)
      for (const pm of pmRows) {
        const { data: post, error: postErr } = await sc
          .from("posts")
          .select("author_id, visibility, status, post_status, trip_id, deleted_at, postcard_draft_state")
          .eq("id", (pm as any).post_id)
          .maybeSingle();
        // Here the deny is returned, not fallen through: a rejected read denies
        // the object as firmly as a deleted parent post does.
        noteLookupFailure("3a parent post", postErr, { bucket, path, postId: (pm as any).post_id });
        if (!post) return false;
        if (!(owner && owner === (post as any).author_id)) continue;
        allStand &&= postStands(post);
        if (!(await mayReadAuthorPosts())) continue;
        const v = postVisible(post, viewerId);
        if (v !== "allow" && v !== "trip") continue;
        // The two CONTEXTUAL layers, both of which narrow what the post's own
        // visibility would allow (§6.1 + circle overrides). They are applied on
        // the "allow" arm too, not only on "trip": a directional override is a
        // statement about a PERSON inside a trip, so a PUBLIC post attached to
        // that trip is exactly the case it has to cover, and gating it on
        // `trip_only` would leave the override trivially bypassable.
        const tripContext = (post as any).trip_id
          ? { contextType: "trip" as const, contextId: String((post as any).trip_id) }
          : undefined;
        if (!(await authorizeMediaContext(sc, viewerId, owner, tripContext))) continue;
        if (v === "trip" && !(await isTripMember(sc, (post as any).trip_id, viewerId))) continue;
        // The attachment key is `canonicalAssetId` — the `media_assets` row for
        // THIS (bucket, path), resolved in §1. NOT a `post_media.media_asset_id`:
        // `post_media` has no such column in either database (0103 created the
        // table and nothing since has added one), so naming it in the select list
        // above would fail the WHOLE 3a read with PGRST100 — and 3a now binds its
        // error and denies, which would have taken every post-media object with it.
        // media_assets carries UNIQUE (storage_bucket, storage_path), so the id
        // resolved by storage key is the only canonical id this object has.
        if (!(await authorizeMediaAttachment(
          sc, viewerId, owner, canonicalAssetId,
          { entityType: "post", entityId: String((pm as any).post_id) },
          tripContext,
        ))) continue;
        return true;
      }
      // None of the object owner's own posts authorized this viewer. Any other
      // use the owner made of the file may (owner decision 2026-12-26), so the
      // branches below are asked. Not when one of these posts was taken down,
      // deleted or is not released yet: that closes the file for every use.
      // `continue`, not `return false`, above: one attachment being narrowed by
      // an override is not authority over a SECOND attachment of the same
      // object that carries none.
      if (!allStand) return false;
    }
  } catch { /* fall through */ }

  // 3b. Regular post media (posts.media_urls lists the file).
  //     Each of the file owner's posts that lists it is asked, as in 3a, and
  //     one that opens it is enough: the same photo can be in a private and in
  //     a public post, and nothing says which row comes first.
  //
  //     Found BY media_urls, so the post claiming the object is also the row
  //     publishing it. So the query asks only for posts of the OBJECT's owner,
  //     or any user could put a victim's private storage key in their own public
  //     post's media_urls and read the victim's bytes (as in 3d and 3e). Another
  //     person's post is no match: the object may be legitimately reachable via
  //     a later branch, else §4 denies. A null owner skips the branch.
  if (owner) try {
    const { data: posts, error: postsErr } = await sc
      .from("posts")
      .select("id, author_id, visibility, status, post_status, trip_id, deleted_at")
      .overlaps("media_urls", urlForms).eq("author_id", owner)
      .order("created_at", { ascending: false }).limit(LISTED_POST_ROW_CAP);
    noteLookupFailure("3b posts.media_urls", postsErr, { bucket, path });
    // A legacy removal may exist only in this list. A readable highlight cannot clear it.
    if (postsErr || !Array.isArray(posts)) return false;
    const listing = posts;
    for (const post of listing) {
      if (!(await mayReadAuthorPosts())) break;
      const v = postVisible(post, viewerId);
      if (v !== "allow" && v !== "trip") continue;
      if (attachedTo.has(String(post.id))) continue; // judged in 3a, or the photo was taken out of this post
      // Same two contextual layers as 3a. This branch has no `post_media` row,
      // so the only attachment key is the canonical asset id; a null one means "nothing to narrow by" and the post rules stand alone.
      const tripContext = post.trip_id
        ? { contextType: "trip" as const, contextId: String(post.trip_id) }
        : undefined;
      if (!(await authorizeMediaContext(sc, viewerId, owner, tripContext))) continue;
      if (v === "trip" && !(await isTripMember(sc, post.trip_id, viewerId))) continue;
      if (await authorizeMediaAttachment(
        sc, viewerId, owner, canonicalAssetId,
        { entityType: "post", entityId: String(post.id ?? "") },
        tripContext,
      )) return true;
    }
    // As in 3a: the owner's other uses are asked, but not when one of these posts
    // was taken down, nor when there are more than were read, because then one
    // that was taken down could be among the rest.
    if (listing.length >= LISTED_POST_ROW_CAP || !listing.every(postStands)) return false;
  } catch { return false; }

  // 3c. Message media → the SENDER owns the object, AND the viewer is in the thread.
  //     One upload can be sent to several chats, and twice into one. Each message
  //     is asked. One that opens the file is enough; else the branches below decide.
  if (owner) try {
    const { data: msgs, error: msgsErr } = await sc
      .from("messages")
      // `created_at` is here for the §14.3 window below. It is a column
      // `messages` has had since the baseline, so naming it unconditionally
      // cannot make this query fail on a database that has not run 2400 — only
      // the MEMBERSHIP select has to stay conditional, and it does.
      .select("thread_id, sender_id, created_at")
      // TOMBSTONES ARE NOT SERVABLE. Deleting or unsending a message does not
      // clear `media_url` / `media_thumbnail_url` — the delete writes
      // `{ deleted_at, body: '' }` (routes/groupChat.ts) and the unsend RPC
      // writes `{ unsent_at, deleted_at, lifecycle_state, body }`
      // (migrations/3000), and nothing in the tree nulls those two columns. So
      // the row went on matching the OR filter below by the very key it was
      // retracting, and this branch went on minting a signed URL into the
      // PRIVATE `post-media` bucket for it. The TEXT reader already redacts
      // (`isDeleted = Boolean(m.deleted_at)`, routes/messaging.ts), which is
      // what made this survive: the picture vanished from the thread while the
      // bytes stayed fetchable by anyone who had kept the path — which is
      // precisely the person an unsend is meant to take it back from.
      //
      // One predicate covers both doors because BOTH write `deleted_at`; the
      // unsend sets `unsent_at` as well, but filtering on that alone would miss
      // a plain delete AND would name a column added by 2325/2810, neither of
      // which is applied to production yet. `deleted_at` is in the baseline
      // dump (`baseline/20260819_baseline_structure.sql`, `public.messages`), so
      // naming it unconditionally cannot fail on any database — the same
      // argument as `created_at` above.
      .is("deleted_at", null)
      // OWNERSHIP FIRST — this branch was the last of the four to get it, and it
      // is the same trap 3b, 3d and 3e each carry a comment about. The message is
      // found BY its media_url, so the row claiming "this is my media" is the same
      // row asking for it to be served. Without this test, anyone who can write a
      // `messages` row carrying somebody else's storage key turns a thread they
      // control into a reader for that person's private object: `post-media` is a
      // PRIVATE bucket, so branch 3c is not merely deciding whether to show a
      // thumbnail, it is deciding whether to hand over bytes.
      //
      // `owner` is the path owner, or the recorded media_assets owner when the
      // path names nobody (§1 above). Null means the object cannot be attributed
      // at all, and an unattributable object is denied here exactly as it is in 3d
      // and 3e rather than being given the benefit of the doubt.
      //
      // Another person's row is NO MATCH rather than a refusal: the object may
      // still be legitimately reachable through a message of its owner or a later
      // branch, and if it is not, §4 denies it. Otherwise a forged message row
      // could SUPPRESS an object its real owner is entitled to publish elsewhere.
      .eq("sender_id", owner)
      .or(`media_url.in.${inList},media_thumbnail_url.in.${inList}`)
      // The newest first: of two in one chat, a member who sees that chat only
      // from a moment on has the later one.
      .order("created_at", { ascending: false }).limit(MESSAGE_ROW_CAP);
    noteLookupFailure("3c messages", msgsErr, { bucket, path });
    const sent = (msgs as any[]) ?? [];
    if (sent.length > 0) {
      // §14.3 GROUP HISTORY BOUNDS, THE MEDIA DOOR.
      //
      // Membership alone was the whole test here, and membership alone is
      // what migration 2400 exists because of: syncTripChatMembers adds every
      // newly accepted trip member to the trip thread, so "is in the thread"
      // was true for a person the thread's older messages are not theirs to
      // read. Every TEXT reader in this tree now excludes messages created
      // before the caller's `visible_from_at`; this branch decides whether to
      // hand over BYTES from a PRIVATE bucket for the same messages. A media
      // URL reachable without the bound is the same disclosure through
      // another door, and the door that gives up more.
      //
      // The flag polarity is the lane's, not this file's: `historyBoundEnabled`
      // is FALSE ON ERROR (lib/featureFlags.isFlagEnabled), so an unreadable
      // `feature_flags` leaves thread media exactly as reachable as it is
      // today rather than denying every member their own thread's photos.
      // This file's own deny-on-unreadable posture still governs the two
      // reads that decide ACCESS — `messages` and `message_thread_members`
      // — and both keep it.
      const boundOn = await historyBoundEnabled(sc);
      const threadIds = [...new Set(sent.map((msg) => String(msg.thread_id)))];
      const { data: seats, error: seatsErr } = await withoutBlockedSeats(sc, { userId: viewerId }, sc
        .from("message_thread_members")
        // Conditional, so a build carrying this code never names a column a
        // database without 2400 would reject with 42703.
        .select(membershipSelect("thread_id, user_id", boundOn))
        .in("thread_id", threadIds)
        .eq("user_id", viewerId)
        .is("left_at", null));
      // An unreadable membership table opens nothing here, for a member exactly
      // as for a non-member.
      noteLookupFailure("3c thread membership", seatsErr, { bucket, path, threadIds });
      const seatIn = new Map(((seats as any[]) ?? []).map((seat) => [String(seat.thread_id), seat]));
      // A POLICY deny, not a lookup failure, so it does not go through
      // noteLookupFailure (which exists to make an undecidable branch
      // diagnosable). This branch decided.
      //
      // Q6, AT THE MEDIA DOOR — IT DECIDES HERE FOR ONE FILE ONLY, WHICH IS
      // WORTH SAYING RATHER THAN LEAVING A READER TO ASSUME OTHERWISE.
      //
      // This branch only ever holds messages whose sender is `owner`. Q6 only
      // fires when the VIEWER is that sender. The two together give
      // `owner === viewerId` — and `decide()` returned true for almost all of
      // that above, at "1. Owner always sees their own bytes". What comes here
      // is a file that was also a story which they deleted for good
      // (ownerDeletedThisStory): their own message still shows it to them,
      // from before their window as well, as every text reader shows the
      // message. The rule is spelled as it is there, because this is the
      // branch that hands over BYTES from a PRIVATE bucket.
      //
      //
      // WHAT IS LOAD-BEARING HERE IS THE LIMIT, and it is unchanged: ANOTHER
      // member's protected attachment from before this member's window stays
      // refused. `senderId` is then not `viewerId`, the predicate returns
      // false, and the bytes are not served. An accessible own MESSAGE is
      // never a key to somebody else's OBJECT — each object is decided by ITS
      // OWN row's sender, one call at a time.
      //
      // The membership read above is `.is("left_at", null)`: an INACTIVE
      // member has no seat here and is refused.
      //
      // Each message is judged by the seat in ITS OWN thread: the seat of one
      // chat and the date of a message in another never open a file together.
      if (sent.some((msg) => {
        const seat = seatIn.get(String(msg.thread_id));
        return seat !== undefined && withinWindow(msg.created_at, visibleFromOf(seat, boundOn), { senderId: msg.sender_id, viewerId });
      })) return true;
    }
  } catch { /* fall through */ }
  if (owner === viewerId) return false; // their stories, highlights, memories and other pictures were asked in ownerDeletedThisStory
  // 3d. Story media — whoever may open the story may open its file, by the rule
  //     of the story's own page (checkStoryAccess; storyOpens, at the tail).
  let storyRefuses = false; if (owner) try {
    const { data: stories, error: storiesErr } = await sc
      .from("stories")
      .select("owner_id, state, visibility, close_friends_only, expires_at, trip_id, allowed_user_ids, hidden_user_ids")
      .in("media_url", urlForms).eq("owner_id", owner)
      .order("expires_at", { ascending: false }).limit(STORY_ROW_CAP); // those that still run come first
    noteLookupFailure("3d stories", storiesErr, { bucket, path });
    if (storiesErr) return false; const rows = (stories as any[]) ?? []; // unread: one of them may have been taken down (below). More than one only from before a file could make one story (migration 4410)
    if (rows.length > 0) {
      // The story is found BY media_url, so the row claiming "this is my media"
      // is the same row deciding whether to publish it. So the query asks only
      // for rows of the OBJECT's owner. `owner` here is the path owner, or the
      // recorded media_assets owner when the path names nobody (§1 above).
      // Another person's row is no match: it neither opens the file nor hides
      // it, and the branches below still decide. Null → nobody's story can be
      // matched → this branch is skipped.
      //
      // POST /stories rejects such a row at write time. This covers rows
      // written before that guard existed, and any future writer that skips it.
      // The audience rules below are the owner's own.
      // A SAVED story is no longer the publisher of its own bytes. Saving
      // promotes it into a Highlight (routes/stories.ts save-to-highlight),
      // which carries the same media_url under its OWN visibility and its own
      // `expires_at`, and the Highlight is what the audience is looking at.
      //
      // This branch used to answer `saved` itself, on the STORY's visibility
      // and with no expiry test at all — `state === "saved"` appeared twice in
      // the `live` expression precisely to bypass one. The audience therefore
      // kept access on the expired STORY's terms, and kept it after the
      // Highlight expired (24h), was archived, or was deleted, because nothing
      // here ever looked at the Highlight. That is the reference restoring
      // audience access to the expired Story, which the owner ruled out.
      //
      // It mattered less while expiry deleted the bytes; the archive keeps
      // them for a year now, so the boundary has to be a decision rather than
      // a side effect of deletion.
      //
      // So: fall THROUGH to 3e, which asks the Highlight. No Highlight row
      // means no publisher, and §4 denies — the fail-closed answer, and the
      // right one when the link update that marks a story saved is known to be
      // able to not take. The owner is unaffected; they never reach this
      // branch.
      //
      // The same holds for a story in any other state that does not open the
      // file (storyOpens, at the tail). Owner decision 2026-12-25: somebody who
      // saved a story as a Highlight and deletes the story keeps the Highlight,
      // with its photo. Restoring a deleted story or posting it again takes the
      // word `saved` off the row as well, and says nothing about the Highlight
      // either. What else may still open the file is asked before `storyRefuses` ends it, below 3e.
      //
      // Not for one a moderator removed: neither a Highlight nor anything else
      // opens that file.
      const allRead = rows.length < STORY_ROW_CAP;
      if (rows.some((story) => story.state === "removed") || (!allRead && await hasRemovedStory(sc, owner, urlForms, { bucket, path }))) return false;
      for (const story of rows) if (story.state !== "saved" && await storyOpens(sc, story, viewerId, { bucket, path })) return true;
      storyRefuses = !allRead || rows.some((story) => story.state !== "saved");
    }
  } catch { /* fall through */ }

  // 3e. Highlight media — whoever may see the highlight may open its file.
  //     The decision is the one the highlight's own page takes
  //     (decideHighlightOpens), so the two cannot drift apart: its audience,
  //     blocks, expiry, archive, the owner's choice to keep it private, and the
  //     owner's account. This branch used to have its own shorter rule, "public
  //     and unexpired". A highlight for nearby travelers, a circle or a trip was in
  //     those people's lists with a picture they were refused, and one its
  //     owner had archived or kept private still gave out its file.
  //
  //     Same trap as the story branch (3d): the highlight is found BY media_url,
  //     so the row claiming the media is also the row publishing it. So only the
  //     OBJECT owner's highlights are asked for: another person's row is no
  //     match, and a null owner skips the branch.
  //
  //     A highlight that does not open the file to this viewer says nothing
  //     about the owner's other uses of it. Another highlight may open it
  //     (highlightOpens, at the tail, asks each one), and so may a memory (memoryOpens),
  //     an event, a gem or a Buddy listing (pictureOpens) and 3f. When nothing does, §4 denies.
  if (owner) try {
    if (await highlightOpens(sc, owner, viewerId, urlForms, { bucket, path })) return true;
  } catch (err) { noteLookupFailure("3e highlight decision", err, { bucket, path }); /* fall through */ }
  if (owner && (await memoryOpens(sc, owner, viewerId, urlForms, { bucket, path }) || await pictureOpens(sc, owner, viewerId, urlForms, { bucket, path }))) return true; if (storyRefuses) return false; // 3d: a story that does not show its file leaves the decision to the owner's other uses of it, and not to the cover of a trip
  // 3f. Trip cover (user-uploaded) — trip member, or shown to them by the trip's page or an
  //     invitation. Only a trip of the file's owner opens it, or one they organised before
  //     they handed it over (tripCoverOpens, at the tail). Any other trip that
  //     names the file is no match, and 3g still decides. Not for a generated
  //     image: 3g alone decides that, from the trip, event or place it was made
  //     for. An old cover that names nobody opens for the members of a trip
  //     that uses it, whatever its media record says; a restored file is the
  //     recorded owner's.
  try {
    if (!isServerMadePath(path) && isRegularPath(path) && await tripCoverOpens(sc, path.startsWith("_recovered/") ? owner : pathOwner, viewerId, urlForms, { bucket, path })) return true;
  } catch { /* fall through */ }

  // 3g. AI-generated visual (hero/card/thumbnail/share) stored as a storage
  //     path (not a public URL) — path is matched against generated_visuals
  //     path columns.  Entity-level visibility rules apply.
  try { if (/[,()"\\]/.test(path)) throw new Error("no generated path has these characters"); // inside `or` they would change the question; falls through below
    const { data: gvs } = await sc
      .from("generated_visuals")
      .select("entity_type, entity_id, owner_user_id, status")
      .or(
        [
          `hero_path.eq.${path}`,
          `card_path.eq.${path}`,
          `thumbnail_path.eq.${path}`,
          `share_path.eq.${path}`,
          `storage_path.eq.${path}`,
        ].join(","),
      )
      .in("status", ["ready", "replaced"])
      .limit(1);
    const gv = (gvs as any[])?.[0];
    if (gv && (gv.status !== "replaced" || await isCurrentCover(sc, gv, urlForms))) {
      if (gv.owner_user_id === viewerId) return true;
      if (gv.entity_type === "place") {
        // Discovery places are publicly viewable.
        return true;
      }
      if (gv.entity_type === "event") {
        const { data: ev } = await sc
          .from("events")
          .select("host_id, visibility, state")
          .eq("id", gv.entity_id)
          .maybeSingle();
        if (!ev) return false;
        const hostId = (ev as any).host_id as string;
        if (hostId === viewerId) return true;
        // Block check against host — fail-closed.
        // ownerFromPath() returns null for generated-visual paths, so the global
        // block gate above was skipped; we must enforce it here explicitly.
        const evBlocked = await fetchBlockedSet(sc, viewerId);
        if (evBlocked === null) return false;
        if (evBlocked.has(hostId)) return false;
        if (
          (ev as any).visibility === "public" &&
          !["draft", "cancelled", "archived"].includes((ev as any).state)
        )
          return true;
        // Non-public event: allow only eligible RSVP statuses and non-banned roles.
        const [rsvp, role] = await Promise.all([
          sc
            .from("event_rsvps")
            .select("status")
            .eq("event_id", gv.entity_id)
            .eq("user_id", viewerId)
            .in("status", ["going", "maybe"])
            .maybeSingle(),
          sc
            .from("event_roles")
            .select("role")
            .eq("event_id", gv.entity_id)
            .eq("user_id", viewerId)
            .in("role", ["host", "co_host", "moderator"])
            .maybeSingle(),
        ]);
        if (!(rsvp as any).data && !(role as any).data) return false;
        // An RSVP/role is membership of the EVENT, not permission to see a
        // particular host's media inside it. The directional circle override
        // is the second half and is applied here, not left to the caller.
        return authorizeMediaContext(sc, viewerId, hostId, {
          contextType: "event",
          contextId: String(gv.entity_id),
        });
      }
      if (gv.entity_type === "trip") {
        // Fetch owner for block check — ownerFromPath() returns null for
        // generated-visual paths so the global gate above was skipped.
        const { data: tr } = await sc
          .from("trips")
          .select("owner_id")
          .eq("id", gv.entity_id)
          .maybeSingle();
        if (!tr) return false;
        const tripOwnerId = (tr as any).owner_id as string;
        if (tripOwnerId === viewerId) return true;
        const trBlocked = await fetchBlockedSet(sc, viewerId);
        if (trBlocked === null) return false;
        if (trBlocked.has(tripOwnerId)) return false;
        if (!(await isTripMember(sc, gv.entity_id, viewerId))) return false; if (tripOwnerId === null) return true; // the organizer deleted the account: there is nobody left who could have hidden it
        return authorizeMediaContext(sc, viewerId, tripOwnerId, {
          contextType: "trip",
          contextId: String(gv.entity_id),
        });
      }
      return false;
    }
  } catch { /* fall through */ }

  // 4. Nothing references it → orphan/unknown → DENY (fail-closed).
  return false;
}

/**
 * The instant after which a NON-OWNER's access to this object must stop, as an
 * epoch millisecond value, or `null` when no time boundary applies.
 *
 * This exists because a signed URL outlives the request that minted it.
 * `authorizeMediaAccess` is a decision about NOW; a signed URL is a bearer
 * token that keeps working for its whole TTL, so a viewer who asks one second
 * before a story expires holds a working link long after the story stopped
 * being theirs to see. Until now the expiry sweep deleted the bytes, and that
 * deletion — not the authorization layer — is what actually ended the token's
 * usefulness. Stories are now preserved for the owner's archive, so the
 * boundary has to be enforced where it is claimed: on the token's lifetime.
 *
 * Returns null for the OWNER, deliberately. The archive is owner-only and has
 * no expiry; clamping the owner's own link would break the thing #461 exists
 * to build.
 *
 * A read failure returns `Date.now()` — the most restrictive answer — rather
 * than null. This file's posture everywhere else is that an unreadable table
 * denies, and a null here would silently restore the full TTL, which is the
 * exact failure this function exists to prevent.
 */
export async function mediaAccessDeadline(
  sc: SupabaseClient,
  viewerId: string,
  bucket: string,
  path: string,
): Promise<number | null> {
  if (bucket !== "post-media") return null;
  if (!isExactObjectPath(bucket, path)) return Date.now(); if (path.startsWith("_recovered/")) {
    const restored = await readRestoredMediaSource(sc, bucket, path);
    if (!restored) return Date.now();
    if (path !== restored.sourcePath) return mediaAccessDeadline(sc, viewerId, bucket, restored.sourcePath);
    if (restored.ownerId === viewerId) return null;
  }
  { const posterOf = derivedPosterBase(path); if (posterOf !== null) return mediaAccessDeadline(sc, viewerId, bucket, posterOf); } // §37: a poster keeps its video's deadline
  const inStoryFolder = path.startsWith("stories/") && !ownerFromPath(path); const owner = inStoryFolder ? null : await fileOwnerOf(sc, bucket, path); if (owner === "unreadable") return Date.now(); // the same owner as decide() §1
  if (owner === viewerId || (owner === null && !inStoryFolder)) return null; // Owner archive, or no owner: no story can publish it (3d, 3e). A nameless file in the story folder keeps the old rule: any story that holds it sets the boundary

  const publicUrl = publicUrlFor(bucket, path);
  const urlForms = [publicUrl, `${bucket}/${path}`].filter(
    (u): u is string => typeof u === "string" && u.length > 0,
  );
  if (urlForms.length === 0) return Date.now();

  try {
    const rows = sc
      .from("stories")
      .select("owner_id, state, expires_at"); const { data, error } = await (owner ? rows.in("owner_id", [owner]) : rows) // another person's row sets no boundary on this file (3d)
      .in("media_url", urlForms)
      .limit(STORY_ROW_CAP);
    if (error) return Date.now();
    const stories = ((data as any[]) ?? []).filter((s) => s.owner_id !== viewerId); // owner archive: one's own story sets no boundary
    if (stories.length === 0) return null; // not story media — no story boundary applies
    if ((data as any[]).length >= STORY_ROW_CAP) return Date.now(); // the one that ends first may be among those that were not read
    // Of several, the first to end of those that run. One that runs longer may be for other people, and whoever may open that one asks again.
    const story = stories.sort(firstToEnd)[0]; const ended = async (at: number) => (owner && (await memoryOpens(sc, owner, viewerId, urlForms, { bucket, path }) || await pictureOpens(sc, owner, viewerId, urlForms, { bucket, path })) ? null : at); // what is over ends nothing while a memory, an event, a gem or a Buddy listing shows the photo to this viewer
    // A saved story has been promoted into a Highlight and is governed by the
    // Highlight's own expiry, not the story's 24h window. That sentence used to
    // sit above `return null`, which governed it by nothing: the token kept the
    // full TTL and outlived the Highlight. Read the Highlight and clamp to it,
    // so the statement is enforced rather than asserted. No Highlight row for a
    // saved story means nothing publishes these bytes to a non-owner, and 3d
    // now falls through to the same conclusion — the most restrictive answer,
    // not null. A story that is over or deleted leaves it to the Highlight too.
    if (!isRunning(story)) {
      const { data: hs, error: hErr } = await sc
        .from("highlights")
        .select("owner_id, expires_at, deleted_at, archived_at")
        .in("owner_id", [story.owner_id]).in("media_url", urlForms) // the same rows as 3e
        .limit(50);
      if (hErr) return Date.now();
      const h = ((hs as any[]) ?? []).filter((r) => r.deleted_at == null && r.archived_at == null).sort(longestLivedFirst)[0]; // a deleted or archived highlight publishes nothing; of several, 3e may open the last one that ends
      const hAt = h?.expires_at ? new Date(h.expires_at).getTime() : null;
      if (h && h.owner_id === story.owner_id) return hAt === null || hAt > Date.now() ? hAt : await ended(Number.isFinite(hAt) ? hAt : Date.now());
      if (story.state === "saved") return await ended(Date.now());
      // Over or deleted, and no highlight has the file: the story's own end, below.
    }
    if (!story.expires_at) return null;
    const at = new Date(story.expires_at).getTime();
    return at > Date.now() ? at : await ended(Number.isFinite(at) ? at : Date.now());
  } catch {
    return Date.now();
  }
}

// ── §37 video posters ─────────────────────────────────────────────────────────
// A postcard video's poster is stored at `<storage_path>.poster.jpg`, a path the
// SERVER derives from the slot (routes/postcardMediaTransport.ts) and the only
// thumbnail path /complete admits. The one-line branch at the top of decide()
// therefore authorizes a poster by authorizing the video it was cut from —
// exactly that audience, no wider and no narrower — instead of letting it fall
// through every branch to §4's deny as an unreferenced object. Imported at the
// TAIL so no line above moves (census-highlights-memories cites this file by
// line); ESM hoists imports, so evaluation order is unchanged.
import { derivedPosterBase } from "./mediaPosterPath.js";

// ── Server-derived image variants (census-media §23.7) ───────────────────────
// `post_media` records the server-derived variants of its object: the feed-size
// derivative (`feed_storage_path` / `feed_url`, 0208) and the thumbnail
// (`thumbnail_storage_path` / `thumbnail_url`). Branch 3a matched
// `storage_path` only, so a viewer entitled to the image was refused its
// variant: no branch named it, and §4 denies. With `media_private_buckets_enabled`
// on, that is every non-owner's feed image. The fix is lane D's poster rule
// (§37), generalised: a variant IS its original, so the ONE line in 3a decides
// the original instead — its moderation, its post's rules, its own attachment
// override and its trip context all apply, and nothing wider can.
//
// What makes that safe is that the original is taken from a ROW, and only
// believed when the variant is a server-derived NAME of it:
//   `<original>.feed.jpg` / `<original>.thumb.jpg` (postcards), or
//   `<original minus its extension>.feed.jpg` / `.thumb.jpg` (general posts).
// A row that names someone else's object as its variant fails that test, and
// is ignored. Nothing under a client-writable prefix is ever a variant.
// Each lookup is its own `.eq` / `.in`, whose values the client encodes, and
// never a string-built `.or()`, because `path` is chosen by the caller.
// Appended at the tail so no cited line above moves.
const DERIVED_VARIANT_SUFFIXES = [".feed.jpg", ".thumb.jpg"] as const;
const VARIANT_CLIENT_WRITABLE_PREFIXES = ["memories/", "stories/"] as const;

/** Pure: is `variant` a server-derived name of `original`? */
export function isDerivedVariantOf(variant: string, original: string): boolean {
  if (typeof variant !== "string" || typeof original !== "string") return false;
  if (!variant || !original || variant === original) return false;
  const stem = original.replace(/\.[^/.]+$/, "");
  return DERIVED_VARIANT_SUFFIXES.some(
    (suffix) => variant === `${original}${suffix}` || (stem !== original && variant === `${stem}${suffix}`),
  );
}

/**
 * The original a recorded variant was derived from. `null` when `path` is not
 * a recorded variant (3a falls through exactly as before). `"deny"` when it
 * cannot be decided: a lookup failed, a page was truncated, or two rows name
 * different originals.
 */
async function originalOfRecordedVariant(
  sc: SupabaseClient,
  path: string,
  urlForms: string[],
): Promise<string | null | "deny"> {
  if (!DERIVED_VARIANT_SUFFIXES.some((suffix) => path.endsWith(suffix))) return null;
  if (VARIANT_CLIENT_WRITABLE_PREFIXES.some((prefix) => path.startsWith(prefix))) return null;
  const rowsNaming = (col: "feed_storage_path" | "thumbnail_storage_path" | "feed_url" | "thumbnail_url") => {
    const q = sc.from("post_media").select("storage_path");
    return (col.endsWith("_url") ? q.in(col, urlForms) : q.eq(col, path)).limit(POST_MEDIA_ATTACHMENT_CAP);
  };
  const results = await Promise.all([
    rowsNaming("feed_storage_path"),
    rowsNaming("thumbnail_storage_path"),
    rowsNaming("feed_url"),
    rowsNaming("thumbnail_url"),
  ]);
  const originals = new Set<string>();
  for (const { data, error } of results) {
    noteLookupFailure("3a derived variant", error, { path });
    if (error) return "deny";
    const rows = (data as any[]) ?? [];
    if (rows.length >= POST_MEDIA_ATTACHMENT_CAP) return "deny";
    for (const row of rows) {
      const original = typeof row?.storage_path === "string" ? row.storage_path : "";
      if (isDerivedVariantOf(path, original)) originals.add(original);
    }
  }
  if (originals.size === 0) return null;
  if (originals.size > 1) return "deny";
  return [...originals][0]!;
}

// ── 3f: whose trip cover is it? ──────────────────────────────────────────────
/** Rows read per lookup. The file owner's own trips are read first and apart, so other rows cannot crowd them out. */
const TRIP_COVER_ROW_CAP = 25;

/**
 * Whether `viewerId` may see this file as a trip cover: they are on a trip that uses it,
 * or it is shown to them from outside (coverShownOutside), AND that trip is the file owner's.
 *
 * An organiser can hand a trip over (migration 4291), which changes
 * `trips.owner_id` and leaves the cover where the first organiser uploaded it.
 * The crew keeps that cover. The proof is the trip's own history: only the
 * organiser of the moment can make the offer, so an offer by the file's owner
 * says the trip was theirs, and the trip rows it keeps say which cover it had.
 *
 * `fileOwner` null is a cover from before uploads carried an owner. Nothing can
 * say whose it is, so the members of any trip that uses it see it, as before.
 * Generated images are not such covers: the caller keeps them out.
 */
async function tripCoverOpens(
  sc: SupabaseClient,
  fileOwner: string | null,
  viewerId: string,
  urlForms: string[],
  where: { bucket: string; path: string },
): Promise<boolean> {
  const tripsWithCover = async (owner: string | null): Promise<CoveredTrip[]> => {
    let query = sc.from("trips").select("id, owner_id, visibility, status, end_date, timezone, show_header_publicly").in("cover_url", urlForms);
    if (owner) query = query.eq("owner_id", owner);
    const { data, error } = await query.order("created_at", { ascending: true }).limit(TRIP_COVER_ROW_CAP);
    noteLookupFailure("3f trips.cover_url", error, where);
    return error ? [] : ((data ?? []) as CoveredTrip[]);
  };
  const onAnyOf = async (tripIds: string[]): Promise<boolean> => {
    for (const tripId of new Set(tripIds)) if (await isTripMember(sc, tripId, viewerId)) return true;
    return false;
  };

  const own = await tripsWithCover(fileOwner);
  // Membership grants access to the trip, but an unavailable uploader cannot share a file.
  const uploaderOpen = async () => !fileOwner || (await askOwners(sc, viewerId, [fileOwner], undefined, "trip cover")).isOpen(fileOwner);
  if (await onAnyOf(own.map((t) => t.id))) return uploaderOpen();
  if (!fileOwner) return false;
  if (await coverShownOutside(sc, fileOwner, viewerId, own, where)) return true;
  const ofOthers = (await tripsWithCover(null)).filter((t) => t.owner_id !== fileOwner);
  if (ofOthers.length === 0) return false;
  // The offer is about the trip. The file counts only when the same history does
  // not show another cover at that time (lib/mediaPathOwnership.ts).
  for (const trip of ofOthers) {
    if ((await isTripMember(sc, trip.id, viewerId) || await coverShownOutside(sc, fileOwner, viewerId, [trip], where)) && await leftAsCoverAtHandover(sc, trip.id, fileOwner, urlForms)) return uploaderOpen();
  }
  return false;
}

/**
 * A regenerated image gets status `replaced`, and its trip, event or place may
 * still show it: until somebody accepts another one. It stays open as long as
 * this very item has it as its cover. 3g's rules for the item still apply
 * after this.
 */
async function isCurrentCover(sc: SupabaseClient, visual: { entity_type: string; entity_id: string }, urlForms: string[]): Promise<boolean> {
  const { data, error } = visual.entity_type === "trip" ? await sc.from("trips").select("id").eq("id", visual.entity_id).in("cover_url", urlForms).maybeSingle()
    : visual.entity_type === "event" ? await sc.from("events").select("id").eq("id", visual.entity_id).in("cover_url", urlForms).maybeSingle() : visual.entity_type === "place" ? await wherePlaceIs(sc.from("discovery_places").select("id").in("header_image_url", urlForms), visual.entity_id).maybeSingle() : { data: null, error: null };
  noteLookupFailure("3g current cover", error, { entityType: visual.entity_type, entityId: visual.entity_id });
  return !error && data !== null;
}

/** Whose file this is, as decide() §1 has it: the person the path names, else the recorded owner. A server-made file is nobody's. */
async function fileOwnerOf(sc: SupabaseClient, bucket: string, path: string): Promise<string | null | "unreadable"> {
  const named = ownerFromPath(path);
  if (named) return named;
  return isServerMadePath(path) ? null : recordedOwnerOf(sc, bucket, path);
}

import { isRegularPath, isServerMadePath, leftAsCoverAtHandover, recordedOwnerOf } from "./mediaPathOwnership.js";
import { isExactObjectPath } from "./mediaUrl.js";

// ── 3e: who may open the file of a highlight? ────────────────────────────────
/** Highlights read per file. The longest-lived come first, so old ones cannot crowd out one that is still shown. */
const HIGHLIGHT_ROW_CAP = 25; const STORY_ROW_CAP = 25; // 3d
/** The file owner's posts that list a file (3b), and their messages with it (3c), read per file: the newest. */
const LISTED_POST_ROW_CAP = 50; const MESSAGE_ROW_CAP = 50;

/** The file owner's own highlights that name this file, without deleted ones. None when they cannot be read. */
async function highlightsOfFile(sc: SupabaseClient, owner: string, urlForms: string[], where: { bucket: string; path: string }): Promise<HighlightRecord[]> {
  const { data, error } = await sc
    .from("highlights")
    .select("id, owner_id, visibility, expires_at, deleted_at, archived_at")
    .in("media_url", urlForms).eq("owner_id", owner).is("deleted_at", null)
    .order("expires_at", { ascending: false, nullsFirst: true }).limit(HIGHLIGHT_ROW_CAP);
  noteLookupFailure("3e highlights", error, where);
  return error ? [] : ((data ?? []) as HighlightRecord[]);
}

/** Whether the owner still has this file as a highlight: one that is shown, or one in their own archive of highlights. */
async function ownerKeepsHighlight(sc: SupabaseClient, owner: string, urlForms: string[], where: { bucket: string; path: string }): Promise<boolean> {
  return (await highlightsOfFile(sc, owner, urlForms, where)).some((h) => h.archived_at != null || isHighlightActive(h));
}

/** The order `highlightsOfFile` asks for, for rows already read. No end is the latest end. */
const longestLivedFirst = (a: { expires_at: string | null }, b: { expires_at: string | null }): number => {
  const [x, y] = [a, b].map((r) => (r.expires_at ? Date.parse(r.expires_at) : Infinity)) as [number, number];
  return x === y ? 0 : y > x ? 1 : -1;
};

/**
 * Whether one of the file owner's own highlights shows this file to `viewerId`.
 *
 * Each row that was read is the row that is judged, by the rule the highlight's
 * own page follows. A read that fails in there opens nothing: it refuses the
 * viewer, as the page does.
 *
 * The rule lives in the route module, which itself loads modules that load this
 * one. It is imported when it is first needed, so that neither has to be ready
 * before the other.
 */
async function highlightOpens(
  sc: SupabaseClient,
  owner: string,
  viewerId: string,
  urlForms: string[],
  where: { bucket: string; path: string },
): Promise<boolean> {
  const rows = await highlightsOfFile(sc, owner, urlForms, where);
  if (rows.length === 0) return false;

  const { decideHighlightOpens } = await import("../routes/highlights.js");
  const log = { error: (detail: unknown, message: string) => logger.warn({ ...where, ...(detail as object) }, `mediaAccess: 3e ${message}`) };
  for (const row of rows) if ((await decideHighlightOpens(sc, viewerId, row, log)).ok) return true;
  return false;
}

/** 3d: whether a moderator removed one of the owner's stories with this file, asked when there are more of them than were read. Yes when that cannot be read. */
async function hasRemovedStory(sc: SupabaseClient, owner: string, urlForms: string[], where: Record<string, unknown>): Promise<boolean> {
  const { data, error } = await sc.from("stories").select("id").in("media_url", urlForms).eq("owner_id", owner).eq("state", "removed").limit(1);
  noteLookupFailure("3d removed story", error, where);
  return Boolean(error) || (data ?? []).length > 0;
}

const isRunning = (story: any): boolean => story.state === "active" && !(Date.parse(story.expires_at ?? "") <= Date.now());
/** Stories that run before those that do not, and in each group the one with the earliest end. */
const firstToEnd = (a: any, b: any): number => Number(isRunning(b)) - Number(isRunning(a)) || longestLivedFirst(b, a);

/** 3d: whether a story shows its file to this viewer now: while it runs, by the rule of its own page. Imported late for the reason above. */
async function storyOpens(sc: SupabaseClient, story: any, viewerId: string, where: Record<string, unknown>): Promise<boolean> {
  if (story.state !== "active" || !(Date.parse(story.expires_at) > Date.now())) return false;
  const { checkStoryAccess } = await import("../routes/stories.js");
  const access = await checkStoryAccess(sc, story, viewerId);
  if (!access.allowed && access.reason === "undecidable") noteLookupFailure("3d story audience", access.error, where);
  return access.allowed;
}

/** A post that is published and was not taken down: only its audience can still refuse somebody. */
const postStands = (post: any): boolean => postVisible({ ...post, visibility: "public" }, "") === "allow";

/** The states in which a memory is its owner's to look at. */
const OWN_MEMORY_STATES = ["draft", "published", "archived"];

import { isHighlightActive, type HighlightRecord } from "./highlightPermissions.js";

/** The file owner's memories in the passport (`passport_memories`, one photo each) that show this file. None when they cannot be read. */
async function passportMemoriesOfFile(sc: SupabaseClient, owner: string, urlForms: string[], where: Record<string, unknown>) {
  const { data, error } = await sc
    .from("passport_memories")
    .select("status, visibility")
    .eq("user_id", owner).eq("status", "active").in("photo_url", urlForms)
    .limit(MEMORY_ITEM_CAP);
  noteLookupFailure("passport memory photos", error, where);
  return error ? [] : ((data ?? []) as Array<Pick<MemoryRow, "status" | "visibility">>);
}

/** Whether the file owner's passport shows this file to `viewerId` with one of its memories, by the passport's own rule. Imported late for the reason above. */
async function passportMemoryOpens(sc: SupabaseClient, owner: string, viewerId: string, urlForms: string[], where: Record<string, unknown>): Promise<boolean> {
  const memories = await passportMemoriesOfFile(sc, owner, urlForms, where);
  if (memories.length === 0) return false;
  const { passportShowsMemory } = await import("../services/passport/PassportProjectionService.js");
  return passportShowsMemory(sc, owner, viewerId, memories);
}

import type { MemoryRow } from "../services/passport/PassportPrivacyGuard.js";

/**
 * May this person see a file as the photo of a review? The caller has found that they may read the review, and that the
 * file is its author's (lib/reviewPhotos.ts). What closes a file for everybody else closes it here too: moderation, a
 * deletion, a block between the two, an account that is not in use. It is a question of its own, because the answer of
 * authorizeMediaAccess to the same file stays no: the address of the file names the author of an anonymous review.
 */
export async function authorizeReviewPhoto(sc: SupabaseClient, viewerId: string, bucket: string, path: string): Promise<boolean> {
  if (retainedObjectPath(path) || !isExactObjectPath(bucket, path)) return false;
  return await mediaAccountAllowsAccess(sc, viewerId) && await decide(sc, viewerId, bucket, path, true);
}

// ── Pictures of events, gems and Buddy listings, asked between 3e and 3f ─────
/** Rows read per question and file, the newest first. */
const PICTURE_ROW_CAP = 25;
type PictureQuestion = (sc: SupabaseClient, owner: string, viewerId: string, urlForms: string[], where: Record<string, unknown>) => Promise<boolean>;

/**
 * Whether something else the file's owner made shows this picture to `viewerId`: an event, a gem or their Buddy listing.
 *
 * Each is found BY the address of the file, so only what the OBJECT's owner made is asked for, as in 3d and 3e: another person's
 * row with this address opens nothing. Then the rule of its own page decides, which also closes what was called off, taken out,
 * removed or deleted. An owner whose account is closed shows nobody a picture, and a read that fails opens nothing.
 */
async function pictureOpens(sc: SupabaseClient, owner: string, viewerId: string, urlForms: string[], where: Record<string, unknown>): Promise<boolean> {
  const ask = async (kind: string, shows: PictureQuestion): Promise<boolean> => {
    try { return await shows(sc, owner, viewerId, urlForms, where); } catch (err) { noteLookupFailure(kind, err, where); return false; }
  };
  if (viewerId !== owner) {
    const blocked = await fetchBlockedSet(sc, viewerId);
    if (blocked === null || blocked.has(owner)) return false;
  }
  const answers = await Promise.all([ask("event cover", eventCoverShows), ask("event photo", eventPhotoShows), ask("gem", gemShows), ask("Buddy listing", buddyListingShows)]);
  return answers.includes(true) && (await askOwners(sc, viewerId, [owner], undefined, "shared picture")).isOpen(owner);
}

/** The cover of an event they host, or of one where they are co-host and put it there themselves: the role alone is no proof (lib/sharedCover.ts). */
async function eventCoverShows(...[sc, owner, viewerId, urlForms, where]: Parameters<PictureQuestion>): Promise<boolean> {
  const own = await sc.from("events").select("*").eq("host_id", owner).in("cover_url", urlForms).order("created_at", { ascending: false }).limit(PICTURE_ROW_CAP);
  noteLookupFailure("event covers", own.error, where);
  if (await anyEventShows(sc, own.data ?? [], owner, viewerId, "eventPageShowsCover")) return true;

  const named = await sc.from("events").select("*").in("cover_url", urlForms).order("created_at", { ascending: false }).limit(PICTURE_ROW_CAP);
  noteLookupFailure("event covers of others", named.error, where);
  const ofOthers = (named.data ?? []).filter((ev) => ev.host_id !== owner);
  if (ofOthers.length === 0) return false;
  const { COHOST_COVER_ACTION } = await import("./sharedCover.js");
  const set = await sc.from("event_activity_log").select("event_id").eq("actor_id", owner).eq("action", COHOST_COVER_ACTION).in("event_id", ofOthers.map((ev) => ev.id));
  noteLookupFailure("event cover set by a co-host", set.error, where);
  const theirs = new Set((set.data ?? []).map((row) => row.event_id));
  return anyEventShows(sc, ofOthers.filter((ev) => theirs.has(ev.id)), owner, viewerId, "eventPageShowsCover");
}

/** A photo they added to an event, or a picture in a post of theirs there. */
async function eventPhotoShows(...[sc, owner, viewerId, urlForms, where]: Parameters<PictureQuestion>): Promise<boolean> {
  const [photos, posts] = await Promise.all([
    sc.from("event_media").select("event_id").eq("uploader_id", owner).in("media_url", urlForms).order("created_at", { ascending: false }).limit(PICTURE_ROW_CAP),
    sc.from("event_posts").select("event_id").eq("author_id", owner).overlaps("media_urls", urlForms).order("created_at", { ascending: false }).limit(PICTURE_ROW_CAP),
  ]);
  noteLookupFailure("event photos", photos.error, where);
  noteLookupFailure("event posts", posts.error, where);
  const ids = [...new Set([...(photos.data ?? []), ...(posts.data ?? [])].map((row) => row.event_id))];
  if (ids.length === 0) return false;
  const { data, error } = await sc.from("events").select("*").in("id", ids);
  noteLookupFailure("events of a photo", error, where);
  return anyEventShows(sc, data ?? [], owner, viewerId, "eventShowsPhotos");
}

/**
 * Whether one of these events, read as whole rows, shows its picture to this person. As in 3a and 3g, not where one of the two
 * has hidden the other at that event. The rule is imported late for the reason above (highlightOpens).
 */
async function anyEventShows(sc: SupabaseClient, events: any[], owner: string, viewerId: string, rule: "eventPageShowsCover" | "eventShowsPhotos"): Promise<boolean> {
  if (events.length === 0) return false;
  const { eventPageShowsCover, eventShowsPhotos } = await import("./eventPictureAudience.js");
  const shows = rule === "eventPageShowsCover" ? eventPageShowsCover : eventShowsPhotos;
  for (const ev of events) {
    if (await shows(sc, ev, viewerId) && await authorizeMediaContext(sc, viewerId, owner, { contextType: "event", contextId: String(ev.id) })) return true;
  }
  return false;
}

/** The picture of a gem they submitted: who may open the gem, and whether the place it is linked to is shown at all. */
async function gemShows(...[sc, owner, viewerId, urlForms, where]: Parameters<PictureQuestion>): Promise<boolean> {
  const { gemPageDoor } = await import("../services/hiddenGems/gemDoor.js");
  const { data, error } = await sc.from("hidden_gems").select("id, submitted_by, status, visibility, moderation_status, canonical_place_id")
    .eq("submitted_by", owner).in("image_url", urlForms).order("created_at", { ascending: false }).limit(PICTURE_ROW_CAP);
  noteLookupFailure("gems", error, where);
  if (!data?.length) return false;
  const { applyGemPrivacy } = await import("../services/hiddenGems/HiddenGemPrivacyGuard.js");
  for (const gem of data) {
    const { refusal, viewer } = await gemPageDoor(sc, gem, viewerId);
    if (refusal === null && await applyGemPrivacy(gem, sc, viewer) !== null) return true;
  }
  return false;
}

/** The cover, the gallery or the intro video of their Buddy listing, while the marketplace shows it: listed by them, and not held back by staff. */
async function buddyListingShows(...[sc, owner, viewerId, urlForms, where]: Parameters<PictureQuestion>): Promise<boolean> {
  const { data, error } = await sc.from("rent_buddy_profiles").select("status, admin_status, cover_photo_url, gallery_urls, intro_video_url").eq("user_id", owner).limit(1);
  noteLookupFailure("Buddy listings", error, where);
  return (data ?? []).some((listing) => (viewerId === owner || (listing.status === "active" && listing.admin_status === "active"))
    && [listing.cover_photo_url, listing.intro_video_url, ...(listing.gallery_urls ?? [])].some((url) => urlForms.includes(url)));
}

/** What 3f reads of a trip: what the rule of its page needs, and whether its organizer shows the cover to people outside. */
type CoveredTrip = ListedTrip & { show_header_publicly?: boolean | null };

/**
 * 3f, for somebody who is not on the trip now: whether one of these trips shows them its cover.
 *
 * Its page does (GET /trips/:tripId) for whoever keeps the record of a trip that is over, and for a visitor when the organizer
 * shows the cover to people outside. Not while the trip is a draft or was cancelled: then it is in no list for a visitor. An
 * invitation shows it too, with the same switch: "When off, non-members see a generic placeholder instead of your cover photo"
 * (app/trip/edit.tsx), and whoever is invited is no member yet.
 */
async function coverShownOutside(sc: SupabaseClient, fileOwner: string, viewerId: string, trips: CoveredTrip[], where: Record<string, unknown>): Promise<boolean> {
  if (trips.length === 0) return false;
  const opened = await openTrips(sc, viewerId, trips);
  const forOutside = trips.filter((t) => t.show_header_publicly === true);
  const shown = trips.some((t) => opened.get(t.id) === "record")
    || forOutside.some((t) => opened.get(t.id) === "visitor" && !["draft", "cancelled"].includes(t.status ?? ""))
    || await isInvitedToOneOf(sc, viewerId, forOutside, where);
  return shown && (await askOwners(sc, viewerId, [fileOwner], undefined, "trip cover")).isOpen(fileOwner);
}

/** Whether an invitation to one of these trips waits for this person's answer, as their list of invitations has it (GET /me/trip-invites/pending). */
async function isInvitedToOneOf(sc: SupabaseClient, viewerId: string, trips: CoveredTrip[], where: Record<string, unknown>): Promise<boolean> {
  const ahead = trips.filter((t) => t.owner_id && t.owner_id !== viewerId && !tripHasEnded(t));
  if (ahead.length === 0) return false;
  const [{ data, error }, blocked] = await Promise.all([
    sc.from("trip_members").select("trip_id, role, status").eq("user_id", viewerId).eq("role", "invited").in("trip_id", ahead.map((t) => t.id)),
    fetchBlockedSet(sc, viewerId),
  ]);
  noteLookupFailure("3f invitations", error, where);
  if (error || blocked === null) return false;
  const invitedTo = new Set((data ?? []).filter(isPendingTripInvite).map((row) => row.trip_id));
  return ahead.some((t) => invitedTo.has(t.id) && !blocked.has(t.owner_id!));
}

import { openTrips, type ListedTrip } from "../domain/trips/policies/tripView.js";
import { tripHasEnded } from "../domain/trips/invariants/tripStatus.js";
import { isPendingTripInvite } from "../domain/trips/invariants/tripMembership.js";
