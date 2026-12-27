/**
 * The Wall's candidate loader as it stood before PERF-006, copied VERBATIM from
 * routes/wall.ts at commit c6c4dce5d1: six reads, each awaited before the next.
 * wallCandidateLoadOverlap.test.ts holds the current loader to it.
 *
 * A frozen copy, not a second implementation: do not maintain it. When a change
 * MEANS to alter what the loader returns, delete this file and the cases that
 * compare with it, and state the new contract in the test instead.
 */
import type { WallViewerContext } from "../../routes/wall.js";
import { isPostPublished } from "../../lib/postVisibility.js";
import { logger as rootLogger } from "../../lib/logger.js";
import { gemPlaceTest, withPostPlaceMark } from "../../lib/postPlaceDisclosure.js";
import { wallPublishedAtForViewer } from "../../lib/postLocationDisclosureLifetime.js";
import type { PublicActorRef, PublicPlaceRef, WallObjectType } from "../../lib/wallProjection.js";
import { mayDiscloseGemIdentity } from "../../services/hiddenGems/HiddenGemPrivacyGuard.js";
import type { WallCandidate } from "../../services/wall/WallProjectionService.js";
import { explainDiscovery, type DiscoveryViewerSignals } from "../../services/wall/WallDiscoveryInsertionService.js";
import type { WallRankSignals } from "../../services/wall/WallRankingService.js";

const logger = rootLogger.child({ route: "wall" });
const CANDIDATE_FETCH = 150;
const SPINE_AUTHOR_CHUNK = 500;
const SPINE_MAX_AUTHORS = 2000;
const POST_COLUMNS =
  "id, author_id, trip_id, content, post_reference_id, visibility, status, post_status, created_at, published_at, original_language, " +
  "canonical_place_id, has_video, media_count, category, location_city, location_country, " +
  "like_count, comment_count, save_count, location_privacy_mode"; // census-media §43: the owner's mode, read with the row so a withheld place can be marked (lib/postPlaceDisclosure)

function rowsOrThrow(res: { data?: unknown; error?: unknown } | null | undefined): any[] {
  if (res?.error) throw res.error;
  return (res?.data as any[]) ?? [];
}

interface LoadedCandidates {
  candidates: WallCandidate[];
  signals: Map<string, WallRankSignals>;
  /** canonicalObjectId → place ref (for live-strip candidate derivation). */
  placeByObject: Map<string, PublicPlaceRef>;
  /**
   * Following mode only: true when the followed-post fetch reached the TRUE end
   * of eligible content (returned fewer than CANDIDATE_FETCH rows). Undefined for
   * For You. buildFollowing requires this before reporting `caughtUp`, so a full
   * (capped) fetch never masquerades as "you're all caught up" (§27).
   */
  followingReachedEnd?: boolean;
  /**
   * True when the Post spine's own read FAILED. Distinct from an empty spine:
   * §34 still returns a (degraded) 200, but the response must SAY so rather
   * than let an outage render as a quiet feed — and `followingReachedEnd` must
   * never be inferred from a fetch that did not happen.
   */
  spineFailed?: boolean;
}

function classifyObjectType(row: any, isOutsideGraph: boolean, discoveryEnabled: boolean): WallObjectType {
  if (isOutsideGraph && discoveryEnabled) return "discovery";
  if (row.has_video === true) return "video";
  if ((row.media_count ?? 0) > 0) return "social_post";
  return "social_update";
}

export async function loadCandidatesSequentially(
  sc: any,
  mode: "for_you" | "following",
  viewer: WallViewerContext,
  opts: { snapshotAtIso?: string; discoveryEnabled: boolean; followingCursorPublishedAt?: string; wanted?: string[]; viewerId?: string }, // viewerId: verifier F6 — absent ⇒ every row is read as another author's (fail closed)
): Promise<LoadedCandidates> {
  const empty: LoadedCandidates = { candidates: [], signals: new Map(), placeByObject: new Map() };
  const followed = [...viewer.followedCreatorIds];

  // Following: only followed authors. With no follows there is nothing to show.
  // That is the true end ONLY when the follow graph was actually READ: an
  // unreadable `user_follows` produces the identical empty set, and treating it
  // as the end turns a database failure into "you're all caught up" — a claim
  // about people the server never managed to look up. Unknown => the page is
  // still empty (honest degradation) but `followingReachedEnd` is explicitly
  // false, so buildFollowing reports caughtUp: false.
  if (!opts.wanted && mode === "following" && followed.length === 0) {
    // EXPLICIT false when unknown, never omission: buildFollowing reads
    // `opts.reachedEnd ?? true`, so leaving it undefined means "the caller
    // fetched the whole set" and lands right back on caughtUp: true. Absence is
    // the permissive value here.
    return { ...empty, followingReachedEnd: viewer.followGraphKnown };
  }

  let rows: any[] = [];
  let followingReachedEnd: boolean | undefined;
  try {
    // Primary set: followed authors (+ self is implicitly followable but the
    // author's own posts belong on their profile; the Wall's Following is other
    // people). For You starts from the same followed set.
    if (opts.wanted) {
      const scoped = opts.wanted.length ? rowsOrThrow(await sc.from("posts").select(POST_COLUMNS)
        .eq("status","active").eq("post_status","published").in("id",opts.wanted)) : [];
      rows = scoped.map(r => ({ ...r, __outside:mode === "for_you" && !viewer.followedCreatorIds.has(String(r.author_id)) }));
      followingReachedEnd = true;
    } else if (followed.length > 0) {
      const spineChunk = (authors: string[]) => { let q = sc
        .from("posts")
        .select(POST_COLUMNS)
        .eq("status", "active")
        // Delayed-publish gate — the same DB predicate the Following / global
        // feeds apply (routes/posts.ts). Re-checked in memory below.
        .eq("post_status", "published")
        .in("author_id", authors)
        .order("created_at", { ascending: false })
        .limit(CANDIDATE_FETCH);
      if (opts.snapshotAtIso) q = q.lte("created_at", opts.snapshotAtIso);
      // Following pagination: slide the fetch window down to the cursor so older
      // followed posts past the first CANDIDATE_FETCH are actually reachable (the
      // window is inclusive; buildFollowing re-applies the precise after-cursor
      // filter). Without this the fetch was frozen at the newest 150 and the tail
      // was unreachable — and falsely reported as "caught up".
      if (mode === "following" && opts.followingCursorPublishedAt) {
        q = q.lte("created_at", opts.followingCursorPublishedAt);
      } return q; }; // census-wall §19: one query per ≤SPINE_AUTHOR_CHUNK followed authors, merged at the tail
      const spine = await readFollowedSpine(followed, spineChunk); const primary = spine.rows;
      // True end iff no chunk came back full, the merge cut nothing, and no followed author went unread.
      if (mode === "following") followingReachedEnd = spine.reachedEnd;
      rows = primary.map((r) => ({ ...r, __outside: false }));
    }

    // For You may reach outside the follow graph (discovery), but only when the
    // discovery-insertions phase flag is on (spec §13 / Phase 4).
    if (!opts.wanted && mode === "for_you" && opts.discoveryEnabled) {
      let q = sc
        .from("posts")
        .select(POST_COLUMNS)
        .eq("status", "active")
        .eq("post_status", "published")
        .eq("visibility", "public")
        .order("created_at", { ascending: false })
        .limit(CANDIDATE_FETCH);
      if (opts.snapshotAtIso) q = q.lte("created_at", opts.snapshotAtIso);
      const outsideRows = rowsOrThrow(await q);
      const followedSet = viewer.followedCreatorIds;
      for (const r of outsideRows) {
        if (followedSet.has(String(r.author_id))) continue; // already in primary set
        rows.push({ ...r, __outside: true });
      }
    }
  } catch (err) {
    logger.warn({ err }, "wall: candidate posts read failed — returning empty candidate set");
    // NOT `followingReachedEnd: undefined`: buildFollowing reads `reachedEnd ??
    // true`, so leaving it unset would restore the exact lie this fixes.
    return { ...empty, followingReachedEnd: false, spineFailed: true };
  }

  if (rows.length === 0) return { ...empty, followingReachedEnd };

  // In-memory re-check of the delayed-publish gate (same predicate as the query
  // filter above): a row fed past the DB filter must still never be served.
  rows = rows.filter((r) => isPostPublished(r));

  // Dedupe by post id (a post could appear in both queries).
  const byId = new Map<string, any>();
  for (const r of rows) if (!byId.has(String(r.id))) byId.set(String(r.id), r);
  const uniqueRows = [...byId.values()];

  // Batch-load author profiles (actor + eligibility) and places (refs).
  const authorIds = [...new Set(uniqueRows.map((r) => String(r.author_id)))];
  const placeIds = [
    ...new Set(uniqueRows.map((r) => r.canonical_place_id).filter((x): x is string => !!x)),
  ];

  const profileById = new Map<string, any>();
  let profileReadFailed = false;
  const placeById = new Map<string, PublicPlaceRef>();
  try {
    if (authorIds.length > 0) {
      const rows = rowsOrThrow(
        await sc
          .from("profiles")
          .select("id, display_name, username, avatar_url, account_status")
          .in("id", authorIds.slice(0, 500)),
      );
      for (const p of rows) profileById.set(String(p.id), p);
    }
  } catch (err) {
    profileReadFailed = true;
    logger.warn({ err }, "wall: author profile batch read failed");
  }
  try {
    if (placeIds.length > 0) {
      const rows = rowsOrThrow(
        await sc.from("places").select("id, name, city, country_code").in("id", placeIds.slice(0, 500)),
      );
      for (const pl of rows) {
        placeById.set(String(pl.id), {
          placeId: String(pl.id),
          name: String(pl.name ?? "Place"),
          city: pl.city ?? null,
          country: pl.country_code ?? null,
          // Coordinates deliberately omitted from the Wall place ref (spec §23):
          // the feed never needs a venue coordinate, and omitting it removes any
          // risk of a coarse/protected place leaking one.
        });
      }
    }
  } catch (err) {
    logger.warn({ err }, "wall: place batch read failed");
  }

  // Permitted-gem lookup for discovery explanations (spec §13/§20): a place is a
  // "permitted Hidden Gem" only when the gem is public in sensitivity and visibility.
  // The reason stands beside the exact place, so every other gem is NEVER a reason.
  const permittedGemPlaceIds = new Set<string>();
  if (opts.discoveryEnabled && placeIds.length > 0) {
    try {
      const rows = rowsOrThrow(
        await sc
          .from("hidden_gems")
          .select("canonical_place_id, sensitivity_level, visibility, status")
          .in("canonical_place_id", placeIds.slice(0, 500))
          .eq("status", "active").eq("visibility", "public").eq("sensitivity_level", "public"), // "Only me" / "My circle" is no reason to show a place to others
      );
      for (const g of rows) {
        const pid = g.canonical_place_id ? String(g.canonical_place_id) : null;
        // Asked again on the row, where a missing value counts as not public.
        if (pid && mayDiscloseGemIdentity(g, null)) permittedGemPlaceIds.add(pid);
      }
    } catch (err) {
      logger.warn({ err }, "wall: hidden gem batch read failed");
    }
  }

  const discoveryViewer: DiscoveryViewerSignals = {
    mutualFollowedAuthorIds: viewer.mutualFollowedAuthorIds,
    tripCities: viewer.upcomingTripCities,
    currentCity: viewer.currentCity,
    preferredCities: viewer.preferredCities,
    interests: viewer.interests,
  };

  const candidates: WallCandidate[] = [];
  const signals = new Map<string, WallRankSignals>();
  const placeByObject = new Map<string, PublicPlaceRef>(); const nearGem = await gemPlaceTest(sc, placeIds); // one batch for the page

  for (const r of uniqueRows) {
    const id = String(r.id);
    const authorId = String(r.author_id);
    const prof = profileById.get(authorId);
    if (typeof prof?.account_status !== 'string' || !prof.account_status) { profileReadFailed = true; continue; }
    const isOutside = r.__outside === true;
    const objectType = classifyObjectType(r, isOutside, opts.discoveryEnabled);
    const placeRef = r.canonical_place_id ? placeById.get(String(r.canonical_place_id)) ?? null : null;

    // Discovery insertions MUST be socially explained (spec §13) — an outside-
    // graph object with no social explanation is NOT a naked directory listing;
    // it is simply dropped. Followed-graph objects are never subject to this.
    let discoveryReason: string | null = null;
    if (objectType === "discovery") {
      const explanation = explainDiscovery(
        {
          authorId,
          placeCity: placeRef?.city ?? r.location_city ?? null,
          placeCountry: placeRef?.country ?? r.location_country ?? null,
          category: r.category ?? null,
          likeCount: Number(r.like_count ?? 0),
          saveCount: Number(r.save_count ?? 0),
          commentCount: Number(r.comment_count ?? 0),
          createdAt: String(r.created_at ?? r.published_at ?? ""),
          isPermittedHiddenGem: placeRef ? permittedGemPlaceIds.has(placeRef.placeId) : false,
        },
        discoveryViewer,
      );
      if (!explanation) continue; // drop unexplained outside-graph object
      discoveryReason = explanation.reason;
    }

    const actor: PublicActorRef | undefined = prof
      ? {
          userId: authorId,
          displayName: String(prof.display_name ?? prof.username ?? "Traveler"),
          handle: prof.username ?? null,
          avatarUrl: prof.avatar_url ?? null,
        }
      : undefined;

    candidates.push({
      objectType,
      canonicalObjectId: id,
      authorId,
      visibility: r.visibility ?? null,
      tripId: r.trip_id ?? null,
      publishedAt: wallPublishedAtForViewer(r, opts.viewerId), // verifier F6: a "Publish after I leave" post's release instant dates its author's exit, so others see (and page by) its creation instant
      text: r.content ?? null,
      postReferenceId: r.post_reference_id ?? null,
      place: withPostPlaceMark(placeRef, r, nearGem(placeRef?.placeId)), // census-media §43: the same ref, marked (never serialised) when mapPublicPost withholds this post's place, or it is near a hidden gem; wallItemsForViewer strips it for a non-owner at the response
      actor,
      authorAccountStatus: prof.account_status,
      isDeleted: false,
      discoveryReason,
    });

    signals.set(id, {
      category: r.category ?? null,
      city: r.location_city ?? null,
      country: r.location_country ?? null,
      saveCount: Number(r.save_count ?? 0), originalLanguage: r.original_language ?? null,
      isFirstImpression: true,
    });
    if (placeRef) placeByObject.set(id, withPostPlaceMark(placeRef, r, nearGem(placeRef.placeId))!); // census-media §43: marked as above, so the Live strip can tell a withheld post's place from a disclosed one
  }

  return { candidates, signals, placeByObject, followingReachedEnd: profileReadFailed ? false : followingReachedEnd,
    ...(profileReadFailed ? { spineFailed: true } : {}) };
}

async function readFollowedSpine(
  followed: string[],
  chunkQuery: (authors: string[]) => PromiseLike<unknown>,
): Promise<{ rows: any[]; reachedEnd: boolean }> {
  const authors = followed.slice(0, SPINE_MAX_AUTHORS);
  const chunks: string[][] = [];
  for (let i = 0; i < authors.length; i += SPINE_AUTHOR_CHUNK) chunks.push(authors.slice(i, i + SPINE_AUTHOR_CHUNK));
  const pages = await Promise.all(
    chunks.map(async (c) => rowsOrThrow((await chunkQuery(c)) as { data?: unknown; error?: unknown })),
  );
  const everyAuthorRead = followed.length <= SPINE_MAX_AUTHORS;
  if (pages.length === 1) {
    return { rows: pages[0], reachedEnd: everyAuthorRead && pages[0].length < CANDIDATE_FETCH };
  }
  const at = (r: any) => {
    const t = Date.parse(String(r?.created_at ?? ""));
    return Number.isFinite(t) ? t : 0;
  };
  const merged = pages.flat().sort((a, b) => at(b) - at(a) || (String(b.id) < String(a.id) ? -1 : String(b.id) > String(a.id) ? 1 : 0));
  return {
    rows: merged.slice(0, CANDIDATE_FETCH),
    reachedEnd:
      everyAuthorRead && pages.every((p) => p.length < CANDIDATE_FETCH) && merged.length <= CANDIDATE_FETCH,
  };
}
