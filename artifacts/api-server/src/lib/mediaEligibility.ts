/**
 * mediaEligibility — content eligibility filter for the Watch mode media feed.
 *
 * filterEligibleMediaCandidates enforces ALL eligibility gates BEFORE any
 * scoring occurs. Gates (in order):
 *   1. Blocks — bidirectional fail-closed
 *   2. Mutes — viewer muted the creator
 *   2b. Viewer hide list — post_hides, the store behind "Not interested"/"Hide"
 *   3. Creator account status — suspended/banned creators excluded
 *   4. Post status — only active posts
 *   5. Delayed-publish gate — post_status must be 'published' (or absent)
 *   6. Delayed-post publish_at gate — publish_at must be <= now() when set
 *   7. Visibility — public only (for_you) or followed-creator (following)
 *   8. Moderation gate — must be 'approved' (or null/unset for unmoderated content)
 *   9. Story expiration — expired stories excluded
 *  10. Media readiness gate — at least one ready, unrejected media row
 *  11. Geo-restriction gate — best-effort viewer country check
 *  12. Age-restriction gate — best-effort viewer age check
 *
 * Fail-closed: if blocks cannot be fetched, return empty (never risk surfacing
 * content from blocked users).
 */
import { retainedAccessOf } from "./tripRetainedRecordGuard.js"; import { errorText } from "./logger.js";
import type { SupabaseClient } from "@supabase/supabase-js"; import { readWholeColumn } from "./feedReads.js"; import { readBlockDirection, readMuteExclusions } from "./exclusionSet.js"; // census-media §47: gate lists read whole, by key

import { isFlagEnabled } from "./featureFlags.js";
import { filterMediaByCurrentPlace } from "./media/mediaPlaceGovernance.js"; import { askOwners } from "./contentOwnerAccounts.js";

export type FeedType = "for_you" | "following";

/**
 * Moderation states that count as DISTRIBUTABLE.
 *
 *   'approved' — the legacy shipped state on posts / post_media / media_assets.
 *   'active'   — the canonical §36 MediaModerationStatus promoted state.
 *
 * Media v2 Phase 1 reconciles media_assets.moderation_status onto the §36
 * vocabulary (migration 2250), where the promoted/distributable state is
 * 'active' rather than 'approved'. Both are admitted here so that neither
 * legacy rows (moderation_status='approved') NOR canonical rows
 * (moderation_status='active') can be silently dropped by the distribution
 * gate when the canonical read path is eventually lit — the failure mode the
 * media audits called out. Every OTHER moderation value
 * (pending / processing / flagged / limited / rejected / removed /
 * owner_deleted) stays excluded, and a null/absent value is unmoderated and
 * passes, exactly as before.
 */
export const DISTRIBUTABLE_MODERATION_STATES: ReadonlySet<string> = new Set(["approved", "active"]);

/**
 * Moderation states an INDIVIDUAL media row must never be distributed in.
 *
 * WHY A DENY-LIST HERE WHEN THE POST-LEVEL GATE IS AN ALLOW-LIST. The post gate
 * above can be an allow-list because an unmoderated post carries NULL. A
 * `post_media` row cannot: `0103_post_media.sql` defaults `moderation_status` to
 * the legacy `'pending'`, so an allow-list of {approved, active} would hide
 * every freshly uploaded item on every surface. The deny-list is the only shape
 * that is both safe and non-breaking here, and saying so is better than leaving
 * the asymmetry to look like an oversight.
 *
 * WHAT WAS WRONG WITH THE OLD ONE. It was written inline as two comparisons,
 * `!== "rejected" && !== "flagged"` — the legacy pair. Migration 2250 then
 * reconciled media moderation onto the §36 MediaModerationStatus vocabulary
 * (`processing|active|limited|rejected|removed|owner_deleted`) and documented
 * the mapping `flagged → limited`, `(new) → removed`, `(new) → owner_deleted`.
 * The deny-list was never extended, so `limited`, `removed` and `owner_deleted`
 * — a restricted item, a taken-down item and an owner-deleted item — all read as
 * distributable to the gate this file calls fail-closed.
 *
 * services/wall/WallCandidateLoaders.ts already blocks four of these on
 * `media_assets` (QUICK_MEDIA_BLOCKED_MODERATION), so the repository held two
 * different answers to the same question in two files. This is the union, and
 * it includes `limited` because `limited` IS the canonical spelling of
 * `flagged`, which was already blocked.
 *
 * HONEST BOUND ON THE IMPACT: `routes/adminMedia.ts` writes only
 * `approved|rejected|flagged` to post_media today, so no path currently
 * produces the three states that leaked. This closes a gate that was open, not
 * a leak that was flowing — and the day a takedown starts writing `removed` is
 * the day it would have mattered.
 */
export const NON_DISTRIBUTABLE_MEDIA_MODERATION_STATES: ReadonlySet<string> = new Set([
  "flagged",
  "limited",
  "rejected",
  "removed",
  "owner_deleted",
]);

/**
 * Account statuses that are NOT `active`. No reader asks with it any more: the media
 * gate below and TrailService ask lib/contentOwnerAccounts.ts, which also sees a suspension and a ban.
 *
 * This read used to say `.in("account_status", ["suspended", "banned"])`.
 * `profiles.account_status` is TEXT with a CHECK permitting exactly
 * active | deactivated | pending_deletion | deleted (baseline:1067), so NEITHER
 * of those two values could ever match a row. The column is CHECK-constrained
 * rather than an enum, so PostgREST raised nothing and logged nothing: the gate
 * was a permanent no-op and every non-active creator's media was served.
 *
 * lib/circleLocationsRead.ts:245-250 rules in-tree that a denylist here is the
 * wrong shape because it "would silently start serving any status added later".
 * That objection is answered by construction rather than by preference: this
 * list is asserted, in src/test/enumLiteralGuard.test.ts, to be EXACTLY the
 * CHECK vocabulary minus `active`, derived from the baseline plus every
 * migration. Widen the CHECK without widening this and the test goes red.
 */
export const NON_ACTIVE_ACCOUNT_STATUSES = [
  "deactivated",
  "pending_deletion",
  "deleted",
] as const;

export interface ViewerCtx {
  viewerUserId: string;
  feedType: FeedType;
  /** IDs the viewer follows — required when feedType='following'. */
  followedCreatorIds: Set<string>;
  /** Verified public community publications in this request. Never author-wide. */
  followedPublicPostIds?: ReadonlySet<string>;
  /**
   * Viewer's ISO-3166-1 alpha-2 country code — used for geo-restriction
   * enforcement. Omit when unknown; items with geo_restriction will be
   * excluded for safety.
   */
  viewerCountry?: string | null;
  /**
   * Viewer's age in full years — used for age-restriction enforcement.
   * Omit when unknown; items with age_restriction_enabled will be excluded
   * for safety.
   */
  viewerAge?: number | null;
  /**
   * Trips the viewer belongs to (as member or owner) — required to admit
   * trip_only items on the following feed. Load with loadViewerTripIds.
   * Omit or leave empty and every trip_only item is excluded, which is the
   * safe direction: following someone is not membership of their trip.
   */
  viewerTripIds?: Set<string>; /** The viewer's Compass choices, on a feed that suggests. Absent on a feed of follows, saves or one opened item. */ choices?: CompassChoices;
}

export interface EligibilityResult {
  eligible: MediaCandidate[];
  /**
   * True when a HARD GATE could not be evaluated — blocks (step 1) or
   * suspended/banned account status (step 3). Caller must treat as an empty
   * feed: an unevaluated hard gate means we cannot prove the page is safe to
   * serve, and both gates decide integrity outcomes rather than preferences.
   *
   * Mutes are deliberately NOT a hard gate. Losing the mute filter costs the
   * viewer a preference; losing blocks or the suspended/banned filter serves
   * content the platform has already decided must not be served.
   *
   * The name is narrower than the meaning and is kept only so that the four
   * call sites — in files owned by a concurrent workstream — do not have to be
   * touched to widen it. `gateFetchFailed` is the honest name; renaming it is
   * follow-up work, not a behaviour question.
   */
  blockFetchFailed: boolean; /** census-media §47: WHICH hard-gate read failed when blockFetchFailed, so a caller can NAME it rather than serve a silent empty page. */ failedSource?: "blocks" | "profiles" | "post_destination_references"; /** census-media §47: fail-soft reads that failed (their gate was OFF for this call): "user_mutes", "post_hides". */ softFailedSources?: string[];
}

/** Minimal shape of a candidate row from the DB. */
export interface MediaCandidate {
  id: string;
  canonical_place_id?: string | null;
  author_id: string;
  status?: string;
  post_status?: string;
  visibility?: string;
  moderation_status?: string;
  expires_at?: string | null;
  /** Scheduled publish time — when set and in the future, item is suppressed. */
  publish_at?: string | null;
  published_at?: string | null;
  created_at: string;
  /** post_media child rows (pre-fetched). */
  post_media?: any[];
  /** Creator profile row (pre-fetched). */
  profiles?: any;
  /** Raw tags array. */
  tags?: string[];
  /**
   * Geo-restriction: comma-separated list of ISO-3166-1 alpha-2 country codes
   * that are ALLOWED to see this item.  Null/absent = no restriction.
   */
  geo_restriction?: string | null;
  /**
   * When true the item has an age restriction.  The companion age_min /
   * age_max columns specify the allowed range.
   */
  age_restriction_enabled?: boolean | null;
  age_min?: number | null;
  age_max?: number | null;
  /**
   * Owning trip for trip_only items. Absent/null on a trip_only item means
   * there is no trip to check membership against, so the item is excluded.
   */
  trip_id?: string | null;
  [key: string]: unknown;
}

/**
 * Filter a raw list of candidates down to eligible items.
 *
 * @param candidates — raw DB rows to filter
 * @param viewerCtx — viewer context including feedType and followed ids
 * @param sc — Supabase service client (for blocks + mutes lookup)
 * @param mutedCreatorIds — optional pre-fetched muted set (pass null to load from DB)
 * @param nowMs
 *   The instant the DELAYED-PUBLISH gate below is judged at. Additive, and
 *   defaulted to the wall clock, so every call site that does not pass one is
 *   byte-identical in behaviour.
 *
 *   IT EXISTS BECAUSE THIS WAS THE SECOND CLOCK IN AN INJECTED-CLOCK ANSWER.
 *   Every media projection builder takes a `nowMs`, stamps its envelope's
 *   `generatedAt` from it, and then reached this filter — which had nowhere to
 *   put it — so `publish_at <= now` was the one gate in those answers decided
 *   by the real date. It is the `computeTripStatus` defect in the media lane,
 *   and the only reason no suite went red at midnight is that no test pins a
 *   `nowMs` on this path; that is luck, not safety.
 */
export async function filterEligibleMediaCandidates(
  candidates: MediaCandidate[],
  viewerCtx: ViewerCtx,
  sc: SupabaseClient,
  mutedCreatorIds?: Set<string> | null,
  nowMs: number = Date.now(),
): Promise<EligibilityResult> {
  if (candidates.length === 0) {
    return { eligible: [], blockFetchFailed: false };
  }

  // All public Media readers (Watch, Grid, World, search and shared single
  // items) cross this gate. Stored location labels cannot revive a withheld
  // catalog place. Unreadable policy is a retryable refusal, not empty success.
  candidates = await filterMediaByCurrentPlace(sc, candidates); if (viewerCtx.choices) candidates = await keepRecommendations<MediaCandidate>(sc, viewerCtx.viewerUserId, candidates, recommendedPost, { choices: viewerCtx.choices });
  if (candidates.length === 0) return { eligible: [], blockFetchFailed: false };

  // ── Step 1: Blocks (fail-closed) ───────────────────────────────────────────
  let blockFetchFailed = false;
  const blockedSet = new Set<string>();
  try {
    const [blockedRes, blockerRes] = await Promise.all([ // census-media §47: both lists WHOLE, by key — a block list past 1,000 rows was cut, and the creators past the cut were served
      readBlockDirection(sc, viewerCtx.viewerUserId, "outgoing"), // census-telegraph T220: each direction through the shared reader — read whole by key exactly as readWholeColumn read it, and an answer that is not a row list, or a row naming nobody (readWholeColumn kept it as "undefined"), is `!ok`
      readBlockDirection(sc, viewerCtx.viewerUserId, "incoming"),
    ]);
    if (!blockedRes.ok || !blockerRes.ok) {
      blockFetchFailed = true;
    } else {
      for (const id of blockedRes.ids) blockedSet.add(id);
      for (const id of blockerRes.ids) blockedSet.add(id);
    }
  } catch {
    blockFetchFailed = true;
  }

  if (blockFetchFailed) {
    return { eligible: [], blockFetchFailed: true, failedSource: "blocks" };
  }

  // ── Step 2: Mutes ──────────────────────────────────────────────────────────
  let muteSet = mutedCreatorIds ?? new Set<string>(); const softFailed: string[] = []; // census-media §47: fail-soft reads that failed, named to the caller
  if (mutedCreatorIds === null || mutedCreatorIds === undefined) {
    try {
      const muteRead = await readMuteExclusions(sc, viewerCtx.viewerUserId); // census-telegraph T220c: the mute list's definition of record — the same whole read by key, and a row naming nobody is now unread too (readWholeColumn kept it as "undefined")
      const muteErr = muteRead.ok ? null : { message: muteRead.reason }; // census-media §47: the WHOLE mute list, by key — never the first 1,000
      const muteRows = muteRead.ok ? [...muteRead.ids].map((muted_id) => ({ muted_id })) : null;
      if (muteErr) softFailed.push("user_mutes"); // §47: and NAMED to the caller, not only logged
      // "No mutes" and "the mute query was rejected" both leave muteSet empty,
      // and the difference is the whole gate: on a schema/query error every
      // muted creator's media becomes eligible again. PostgREST returns such
      // errors in `error` rather than throwing, so the catch below never sees
      // them — bind and log, or the failure is invisible.
      if (muteErr) {
        console.warn(
          "filterEligibleMediaCandidates: user_mutes read failed — mute gate is OFF for this request",
          { viewerUserId: viewerCtx.viewerUserId, error: errorText(muteErr) },
        );
      }
      for (const r of (muteRows as any[]) ?? []) muteSet.add(r.muted_id as string);
    } catch (err) {
      softFailed.push("user_mutes"); console.warn(
        "filterEligibleMediaCandidates: user_mutes read rejected — mute gate is OFF for this request",
        { viewerUserId: viewerCtx.viewerUserId, err: errorText(err) },
      );
    }
  }

  // ── Step 3: Collect unique creator ids to check account status ────────────
  const creatorIds = [...new Set(candidates.map((c) => c.author_id))];
  //
  // A suspension and a ban stand in `user_account_states` and NOWHERE in
  // `profiles.account_status`, whose CHECK does not admit them
  // (lib/accountStateGate.ts). This gate read the status alone, so every list
  // of Media went on showing the pictures of a suspended or banned creator
  // while the post's own page answered that there is nothing.
  //
  // It now asks lib/contentOwnerAccounts.ts, which holds both against the clock
  // of NOW: a creator is back by itself when the suspension ends. One read for
  // the page, one per 150 creators past that, never one per item.
  //
  // `null` as the viewer: nobody is left out of the question, so the viewer's
  // own closed account closes their own items here, as it did before.
  //
  // The 2026-08-31 audit made a failure of this read visible but left it
  // best-effort, and recorded the asymmetry it could not resolve from inside an
  // audit: step 1 of THIS function treats an unknown block state as fail-closed
  // and returns an empty feed, while this read served the page anyway. Both are
  // integrity gates and serving a banned creator's media is the same category
  // of harm, so the asymmetry was a gap rather than a decision. It is closed in
  // the direction step 1 already set.
  //
  // One account that comes back broken (without its restrictions, or not at
  // all) closes its own items only; the reader logs both cases.
  //
  // The private-account rule is not asked here. It needs the viewer's follows
  // and is applied by the callers after this gate
  // (lib/privacyFilter.excludePrivateAuthorPosts), to rows that joined the
  // profile already.
  const creators = await askOwners(sc, null, creatorIds, undefined, "media lists");
  if (creators.unreadable) {
    console.warn(
      "filterEligibleMediaCandidates: profiles read failed — suspended/banned gate could not be evaluated, failing closed to an empty feed",
      { creatorCount: creatorIds.length },
    );
    return { eligible: [], blockFetchFailed: true, failedSource: "profiles" };
  }
  const suspendedCreatorIds = creators.refused; // suspended, banned, deactivated, being deleted, or not readable

  // ── Step 3b: Viewer hide list ──────────────────────────────────────────────
  //
  // "Not interested" and "Hide" on the Media options sheet are the two rows a
  // non-owner sees FIRST, and until now neither hid anything: both POSTed to
  // /media/:id/report, which filed a moderation report and returned.
  //
  // The store was never the missing piece. `post_hides` (migration 0116,
  // UNIQUE (user_id, post_id), in production) is written by
  // POST /api/posts/:postId/hide and read by THREE feeds — the following feed
  // and the global feed in routes/posts.ts, and routes/pulse.ts — with a client
  // service and a Pulse-card entry point. Media was bypassing a working
  // feature, not compensating for an absent one. The report route now writes it
  // through the same lib/postHide writer; this is the read that makes the media
  // surfaces honour it too, and it lands here rather than on each caller
  // because this function is the one choke point every media candidate crosses:
  // the legacy Watch and Grid feeds (routes/mediaFeed.ts) and, through
  // MediaProjectionService.projectCandidatesProtected, all six World-shell
  // builders and the experience resolver.
  //
  // FAIL-SOFT, like the mute gate two steps up and unlike the block and
  // suspended-account gates. Losing this costs the viewer a preference; losing
  // those serves content the platform has already decided must not be served.
  // The asymmetry is deliberate and is the same one this file argues for mutes.
  const hiddenPostIds = new Set<string>();
  try {
    const hideRead = await readWholeColumn(sc, "post_hides", "post_id", (q: any) => q.eq("user_id", viewerCtx.viewerUserId));
    const hideErr = hideRead.ok ? null : hideRead.error; // census-media §47: the WHOLE hide list, by key — never the first 1,000
    const hideRows = hideRead.ok ? hideRead.value.map((post_id) => ({ post_id })) : null;
    if (hideErr) softFailed.push("post_hides"); // §47: and NAMED to the caller, not only logged
    if (hideErr) {
      console.warn(
        "filterEligibleMediaCandidates: post_hides read failed — viewer hide gate is OFF for this request",
        { viewerUserId: viewerCtx.viewerUserId, error: errorText(hideErr) },
      );
    }
    for (const r of (hideRows as any[]) ?? []) hiddenPostIds.add(r.post_id as string);
  } catch (err) {
    softFailed.push("post_hides"); console.warn(
      "filterEligibleMediaCandidates: post_hides read rejected — viewer hide gate is OFF for this request",
      { viewerUserId: viewerCtx.viewerUserId, err: errorText(err) },
    );
  }

  // ── Step 4: Per-item eligibility gates ────────────────────────────────────
  // ONE clock for this call, and it is the caller's whenever the caller has one.
  const now = nowMs;
  const eligible = candidates.filter((c) => {
    const authorId = c.author_id;

    // Block gate
    if (blockedSet.has(authorId)) return false;

    // Viewer hide gate — this viewer asked not to see this item again.
    if (hiddenPostIds.has(c.id)) return false;

    // Mute gate
    if (muteSet.has(authorId)) return false;

    // Creator suspension gate
    if (suspendedCreatorIds.has(authorId)) return false;

    // Post/story status gate
    const status = c.status ?? "active";
    if (status !== "active") return false;

    // Delayed-publish gate: post_status must be published (or null for non-delayed posts)
    const postStatus = c.post_status;
    if (postStatus && postStatus !== "published") return false;

    // publish_at gate: if set, must be <= now (delayed post not yet due)
    for (const release of [c.publish_at, c.published_at]) {
      if (release != null && !(Date.parse(release) <= now)) return false;
    }

    // Visibility gate
    const visibility = c.visibility ?? "public";
    if (viewerCtx.feedType === "following") {
      // Following feed: creator must be followed OR be the viewer themselves
      if (authorId !== viewerCtx.viewerUserId && !viewerCtx.followedCreatorIds.has(authorId) &&
          !(visibility === "public" && viewerCtx.followedPublicPostIds?.has(c.id))) {
        return false;
      }
      // A follow is NOT consent to private posts and is NOT membership of the
      // author's trip. This branch used to stop at the follow check and never
      // read `visibility` at all, so a single follow admitted both trip_only
      // and private items into the Watch and grid feeds. The viewer's own
      // items are exempt — they are always allowed to see what they posted.
      if (authorId !== viewerCtx.viewerUserId) {
        if (visibility === "private") return false;
        if (visibility === "trip_only") {
          // Fail closed on either missing piece: an item with no trip_id has
          // nothing to check membership against, and an absent viewerTripIds
          // means the caller never loaded it (or both reads failed).
          const tripId = c.trip_id;
          if (!tripId) return false;
          if (!viewerCtx.viewerTripIds?.has(tripId)) return false;
        }
        // census-media §36 (MD255): an audience this gate does not know is
        // REFUSED, never admitted. The post enum holds public · trip_only ·
        // private · followers_only, and each is decided above or admitted here
        // (a followers_only post IS for this viewer: the follow check at the
        // top of this branch is exactly "the viewer follows the author"). A
        // value added later — §33's `following` or `shared_moment` — used to
        // fall through to every follower; it now reaches nobody but its author
        // until this gate is taught what it means.
        if (!FOLLOWING_FEED_ADMITTED_VISIBILITIES.has(visibility)) return false;
      }
    } else {
      // For-you feed: only public items
      if (visibility !== "public") return false;
    }

    // Moderation gate: must be a DISTRIBUTABLE state ('approved' legacy OR
    // 'active' canonical §36), or unmoderated (null/absent). Items with any
    // other moderation status (pending, processing, flagged, limited, rejected,
    // removed, owner_deleted, …) are excluded.
    const modStatus = c.moderation_status;
    if (modStatus && !DISTRIBUTABLE_MODERATION_STATES.has(modStatus)) return false;

    // Expiration gate (for stories)
    if (c.expires_at) {
      const expiresAt = new Date(c.expires_at).getTime();
      if (expiresAt <= now) return false;
    }

    // Media readiness gate: item must have at least one ready, unrejected media row
    const rawMedia = c.post_media ?? [];
    if (rawMedia.length === 0) {
      // No media attached — skip (Watch mode requires media)
      return false;
    }
    const readyMedia = rawMedia.filter(
      (m: any) =>
        m.processing_status === "ready" &&
        !NON_DISTRIBUTABLE_MEDIA_MODERATION_STATES.has(String(m.moderation_status ?? "")),
    );
    if (readyMedia.length === 0) return false;

    // Geo-restriction gate: when present, viewer's country must be in the allow-list.
    // Fail-closed: if geo_restriction is set and viewer country is unknown, exclude.
    if (c.geo_restriction) {
      const allowedCountries = (c.geo_restriction as string)
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      if (allowedCountries.length > 0) {
        if (!viewerCtx.viewerCountry) return false;
        if (!allowedCountries.includes(viewerCtx.viewerCountry.toUpperCase())) return false;
      }
    }

    // Age-restriction gate: when enabled, viewer's age must be within [age_min, age_max].
    // Fail-closed: if age_restriction_enabled is true and viewer age is unknown, exclude.
    if (c.age_restriction_enabled) {
      if (viewerCtx.viewerAge == null) return false;
      const ageMin = c.age_min ?? 0;
      const ageMax = c.age_max ?? Number.MAX_SAFE_INTEGER;
      if (viewerCtx.viewerAge < ageMin || viewerCtx.viewerAge > ageMax) return false;
    }

    return true;
  });

  if (
    eligible.some((row) => row.post_reference_id) ||
    (eligible.some((row) => row.post_reference_id === undefined) &&
      (await isFlagEnabled(sc, "roam_v2_for_you_enabled")))
  ) {
    const { data, error } = await sc.rpc("roam_media_parents", {
      viewer: viewerCtx.viewerUserId,
      ids: eligible.map((row) => row.id),
      country: viewerCtx.viewerCountry ?? null,
      age_years: viewerCtx.viewerAge ?? null,
    });
    if (error || !Array.isArray(data))
      return {
        eligible: [],
        blockFetchFailed: true,
        failedSource: "post_destination_references",
      };
    const current = new Set(data);
    return {
      eligible: eligible.filter(
        (row) => current.has(row.id) && !row.deleted_at && !row.tombstoned_at,
      ),
      blockFetchFailed: false,
      softFailedSources: softFailed,
    };
  }
  return {
    eligible: eligible.filter((row) => !row.deleted_at && !row.tombstoned_at),
    blockFetchFailed: false,
    ...(softFailed.length > 0 ? { softFailedSources: softFailed } : {}),
  }; // census-media §47

}

/** Trip roles that count as genuine membership. Mirrors circleAccessGuard. */
const ACCEPTED_TRIP_ROLES = ["owner", "co_host", "member", "viewer"];

/**
 * Load the set of trip ids the viewer may see trip_only content for — trips
 * they are an accepted member of, unioned with trips they own.
 *
 * ## Why allSettled, and why each result is admitted independently
 *
 * These are two separate grants: membership OR ownership is sufficient on its
 * own. `Promise.all` inside one try/catch would couple them — it rejects on the
 * first rejection, so a failure of the rarer ownership read would discard an
 * already-successful membership result and drop every trip_only post for every
 * genuine accepted member. That turns a partial outage of one query into a
 * silent content blackout for the majority case.
 *
 * So each read is admitted on its own merits, and a read counts as failed in
 * BOTH of the ways it can actually fail: the promise rejecting (network/client
 * throw) and the resolved `{ data, error }` tuple carrying an error, which is
 * what postgrest actually produces for a query error — it resolves, it does not
 * reject. Checking only one of those would let the other pass silently.
 *
 * Only a DOUBLE failure yields an empty set, which fails closed: callers treat
 * an empty set as "no trip_only content admitted".
 */
export async function loadViewerTripIds(
  sc: SupabaseClient,
  viewerUserId: string,
): Promise<Set<string>> {
  if (await isFlagEnabled(sc, "roam_v2_for_you_enabled")) {
    const { data, error } = await sc.rpc("roam_viewer_trips", {
      actor: viewerUserId,
    });
    if (error || !Array.isArray(data))
      throw Error("Trip membership unavailable.");
    return new Set(data);
  }
  const tripIds = new Set<string>();
  const recordOnly = new Set<string>(); // given back the record of an ended trip only: no current place, also not through owning it

  const [memberOutcome, ownerOutcome] = await Promise.allSettled([
    sc.from("trip_members").select("trip_id, permissions").eq("user_id", viewerUserId).eq("status","accepted").in("role", ACCEPTED_TRIP_ROLES),
    sc.from("trips").select("id").eq("owner_id", viewerUserId),
  ]);

  if (memberOutcome.status === "fulfilled") {
    const { data, error } = (memberOutcome.value ?? {}) as { data?: any[] | null; error?: unknown };
    if (error) {
      console.warn("loadViewerTripIds: trip_members read failed (non-fatal):", errorText(error));
    } else {
      for (const row of data ?? []) {
        const id = (row as any)?.trip_id;
        if (id) (retainedAccessOf(row) === "retained_record_only" ? recordOnly : tripIds).add(String(id));
      }
    }
  } else {
    console.warn("loadViewerTripIds: trip_members read rejected (non-fatal):", errorText(memberOutcome.reason));
  }

  if (ownerOutcome.status === "fulfilled") {
    const { data, error } = (ownerOutcome.value ?? {}) as { data?: any[] | null; error?: unknown };
    if (error) {
      console.warn("loadViewerTripIds: trips ownership read failed (non-fatal):", errorText(error));
    } else {
      for (const row of data ?? []) {
        const id = (row as any)?.id;
        if (id && !recordOnly.has(String(id))) tripIds.add(String(id)); // the row wins, as in requireTripMember
      }
    }
  } else {
    console.warn("loadViewerTripIds: trips ownership read rejected (non-fatal):", errorText(ownerOutcome.reason));
  }

  return tripIds;
}

// ── census-media §36 (MD255): the following feed's known audiences ──────────
// Appended at the tail so no cited line above moves; the Set is initialised
// when this module loads, before any filter call can read it.
/**
 * The post visibilities the FOLLOWING branch of filterEligibleMediaCandidates
 * may admit for a non-author once the follow (and, for trip_only, membership)
 * checks above have passed. `followers` is the raw spelling of followers_only
 * (lib/postVisibility treats them as one tier). Anything else — `private`,
 * which is refused above anyway, and every value nobody has taught this gate —
 * is refused.
 */
export const FOLLOWING_FEED_ADMITTED_VISIBILITIES: ReadonlySet<string> = new Set([
  "public",
  "trip_only",
  "followers_only",
  "followers",
]);

import type { CompassChoices } from "./compassChoices.js";
import { keepRecommendations, recommendedPost } from "./recommendationChoices.js";
