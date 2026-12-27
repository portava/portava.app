/**
 * eventPostsDiscovery.ts
 *
 * Fetches user-generated posts that qualify for the Discovery "Live from events"
 * section via two parallel paths:
 *
 *   Path A — explicit event link: post_event_links → posts → events
 *   Path B — venue category:     posts → discovery_places (primary_category = 'events')
 *
 * Both paths enforce: visibility=public, status=active, not delayed, not deleted,
 * author not blocked, post not already seen.
 *
 * Results are merged, deduplicated, scored (freshness + proximity + engagement),
 * diversity-capped (≤ 3 posts per event/venue), and returned as DiscoveryEventPost[].
 *
 * TODO: denormalize is_event_post flag at write time to avoid per-request join
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchPostMediaMap, mergePostMedia } from "./postMediaResolve.js";
import { isPostPublished } from "./postVisibility.js"; import { postPlaceWithheld, postTownWithheld } from "./postSchemas.js"; import { withPlaceWords } from "./postPlaceWordRead.js"; import { postLocationDisclosureExpiresAt, locationDisclosureEndPassed } from "./postLocationDisclosureLifetime.js"; // census-media §42: mapPublicPost's decision on the owner's location mode (eventPostForViewer, at the foot of this file)

// ── Demo-event guard ───────────────────────────────────────────────────────────

/**
 * Returns true when an event's tags mark it as a seeded demo or QA fixture.
 *
 * seed-demo-profile.ts tags events with `["demo", ...]`.
 * seed-demo-city-events.ts tags events with `["demo", "demo_seed", ...]`.
 *
 * Exported so tests can assert against this rule without going through the full
 * HTTP pipeline.
 */
export function isDemoEvent(tags: string[]): boolean {
  return tags.some((t) => t === "demo" || t === "demo_seed");
}

// ── Types ──────────────────────────────────────────────────────────────────────

export interface DiscoveryEventPost {
  id: string;
  authorId: string;
  content: string;
  mediaUrls: string[];
  venueName: string | null;
  locationCity: string | null;
  publicLat: number | null;
  publicLng: number | null;
  createdAt: string;
  likeCount: number;
  commentCount: number;
  linkedEventId: string | null;
  linkedEventTitle: string | null;
  venueLabel: string | null;
  sourceKind: "event_link" | "venue_category";
}

export interface FetchEventPostsParams {
  db: SupabaseClient;
  lat: number;
  lng: number;
  city: string | null;
  radiusKm: number;
  viewerId: string | null;
  blockedIds: Set<string>;
  seenPostIds: Set<string>; /** census-discovery §94 (DV-83, hunk §80.7): set to true when a path could not be READ, so the posts are the surviving path's alone (or none). The feed carries it onto its refusal envelope as failedSources "event_posts" instead of serving a failed read as a quiet city. A cache hit is a read that succeeded: a failed read is never cached. */ readStatus?: { readFailed: boolean };
}

// ── Haversine distance (km) ───────────────────────────────────────────────────

function haversineKm(
  lat1: number, lng1: number,
  lat2: number, lng2: number,
): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
    Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ── Scoring ───────────────────────────────────────────────────────────────────

interface RawPost {
  id: string;
  authorId: string;
  content: string;
  mediaUrls: string[];
  venueName: string | null;
  locationCity: string | null;
  publicLat: number | null;
  publicLng: number | null;
  createdAt: string;
  likeCount: number;
  commentCount: number;
  linkedEventId: string | null;
  linkedEventTitle: string | null;
  venueLabel: string | null;
  sourceKind: "event_link" | "venue_category"; /** census-media §42: postPlaceWithheld(post), decided once per row so the viewer-independent cache can hold it; applied per viewer by eventPostForViewer */ placeWithheld: boolean; /** census-media MD79: the instant the place window ends (postLocationDisclosureExpiresAt), cached WITH the decision so a window that ends while the entry is cached is honoured at serve time; never served */ placeDisclosureEndsAt: string | null; /** postTownWithheld(post): mode `hidden`, for which this list, chosen by town, is itself a disclosure */ townWithheld?: boolean;
  /** Only set for Path A — used to check if event is currently live */
  eventStartsAt?: string | null;
  eventEndsAt?: string | null;
  /** Group key for diversity cap: event_id (Path A) or location_place_id (Path B) */
  groupKey: string | null;
  /**
   * Coords used for the proximity gate (radiusKm check).
   * Path A: event.location_lat / event.location_lng
   * Path B: place.lat / place.lng, falling back to post.public_lat / public_lng
   * Kept here so the cache can store pre-proximity results and the gate can
   * be re-applied per-request with the actual viewer lat/lng.
   */
  proximityLat: number | null;
  proximityLng: number | null;
}

function scorePost(
  post: RawPost,
  viewerLat: number,
  viewerLng: number,
  maxEngagement: number,
): number {
  const now = Date.now();
  const ageMs = now - new Date(post.createdAt).getTime();
  const ageHours = ageMs / (1000 * 60 * 60);

  // Freshness — exponential decay, half-life ~12 h
  let freshnessScore = Math.exp(-ageHours / 12);

  // Bonus if the linked event is currently live
  if (post.eventStartsAt && post.eventEndsAt) {
    const start = new Date(post.eventStartsAt).getTime();
    const end   = new Date(post.eventEndsAt).getTime();
    if (now >= start && now <= end) {
      freshnessScore = Math.min(1, freshnessScore * 1.2);
    }
  }

  // Proximity (30%) — closer is better; fall back to 1.0 (no penalty) when coords missing
  let proximityScore = 1.0;
  if (post.publicLat != null && post.publicLng != null) {
    const distKm = haversineKm(viewerLat, viewerLng, post.publicLat, post.publicLng);
    // Linear decay: score 1 at 0 km, 0 at 100 km
    proximityScore = Math.max(0, 1 - distKm / 100);
  }

  // Engagement (20%) — normalised against page max
  const engagement = post.likeCount + post.commentCount * 2;
  const engagementScore = maxEngagement > 0 ? Math.min(1, engagement / maxEngagement) : 0;

  return 0.5 * freshnessScore + 0.3 * proximityScore + 0.2 * engagementScore;
}

// ── Diversity cap ─────────────────────────────────────────────────────────────

function applyDiversityCap(posts: RawPost[], cap = 3): RawPost[] {
  const groupCounts = new Map<string, number>();
  const result: RawPost[] = [];
  for (const post of posts) {
    const key = post.groupKey ?? post.id; // ungrouped posts each get their own slot
    const count = groupCounts.get(key) ?? 0;
    if (count < cap) {
      result.push(post);
      groupCounts.set(key, count + 1);
    }
  }
  return result;
}

// ── Static post filters (viewer-independent) ──────────────────────────────────
//
// These are safe to apply before caching: they depend only on the post's own
// fields (visibility, status, soft-delete, scheduled-delay), not on who is
// viewing it.  Viewer-specific checks (block list, seen set) are applied after
// the cache is consulted, in fetchEventPostsForDiscovery.

function postPassesStaticFilters(
  post: { visibility: string; status: string; post_status: string; deleted_at: string | null; publish_eligible_at: string | null },
): boolean {
  if (post.visibility !== "public") return false;
  if (post.status !== "active") return false;
  if (post.deleted_at != null) return false;
  // Delayed-publish gate (§23/§37). This branch used to read
  // `post.post_status === "delayed_post"`. `delayed_post` is not a label of the
  // `delayed_post_status` enum — the real labels are draft / private /
  // pending_location_exit / pending_delay / pending_safety_review / published /
  // canceled / expired (migration 0049) — so the comparison was false on every
  // row and the gate never fired once. Every pending delayed-geotag post walked
  // straight through into event discovery.
  //
  // The canonical predicate is publication state, not a clock: the sweeper that
  // flips post_status to 'published' is the single writer of that decision, and
  // it applies the safety-review hold and the manual-release path that a bare
  // `publish_eligible_at <= now` comparison cannot see. A pending post is
  // refused even when its eligibility time has passed but the sweeper has not
  // run yet — fail closed, never guess on the reader's side.
  if (!isPostPublished(post)) return false;
  return true;
}

// ── L1 in-memory cache for event-post results ─────────────────────────────────
//
// Keyed on (city, radiusKm) — NOT per-viewer.
//
// Why not per-viewer? The expensive work is the DB join (Path A: post_event_links
// → posts → events; Path B: posts → discovery_places via idx_discovery_places_osm_id
// on osm_id = location_place_id).  Block lists and seen-post sets differ per viewer
// but are cheap to apply in-process against the cached slice.  Caching at the
// city+radius granularity means all viewers for the same city share one fetch,
// while viewer-specific filtering (blockedIds, seenPostIds) and proximity scoring
// are applied on the cached results each request.
//
// TTL: 5 minutes — short enough that newly created event posts appear quickly,
// long enough to amortise the join cost across concurrent requests.

const EVENT_POSTS_CACHE_TTL_MS = 5 * 60 * 1_000; // 5 minutes

interface EventPostsCacheEntry {
  /** Pre-proximity, pre-viewer-filter raw posts — viewer filters applied on read. */
  posts: RawPost[];
  cachedAt: number;
}

const _eventPostsCache = new Map<string, EventPostsCacheEntry>();

function eventPostsCacheKey(city: string | null, radiusKm: number): string {
  return `${(city ?? "").toLowerCase().trim()}:${radiusKm}`;
}

function eventPostsCacheIsFresh(entry: EventPostsCacheEntry): boolean {
  return Date.now() - entry.cachedAt < EVENT_POSTS_CACHE_TTL_MS;
}

/** Test hook: clear the event-posts cache so each test starts from a fresh state. */
export function _clearEventPostsCache(): void {
  _eventPostsCache.clear();
}

// ── Path A: explicit event link ───────────────────────────────────────────────
//
// Fetches raw posts without proximity or viewer filters.  The caller applies
// those after the cache is consulted (see fetchEventPostsForDiscovery).

/**
 * `null` means "this path could not be read", which is NOT the same answer as
 * `[]` ("there is nothing to show"). The caller needs the difference: an empty
 * array used to be written into the 5-minute L1 cache, so ONE transient database
 * error blanked the event-posts feed for every viewer in that (city, radius)
 * bucket for the whole TTL — long after the database had recovered. supabase-js
 * RESOLVES on a database error, so nothing here ever threw and the outage was
 * indistinguishable from a quiet city.
 */
async function fetchPathA(
  db: SupabaseClient, only?: readonly string[],
): Promise<RawPost[] | null> {
  try {
    // Fetch post_event_links joined with posts and events.
    // Proximity filtering is deferred to the caller so the result can be cached
    // and reused across viewers (block lists differ per viewer; proximity coords
    // differ per viewer within the same city+radius bucket).
    const links = db
      .from("post_event_links")
      .select(`
        post_id,
        event_id,
        posts!inner (
          id,
          author_id,
          content,
          media_urls,
          location_city,
          location_name,
          public_lat,
          public_lng,
          created_at,
          like_count,
          comment_count,
          visibility,
          status,
          post_status,
          deleted_at,
          publish_eligible_at, location_privacy_mode, published_at
        ),
        events!inner (
          id,
          title,
          location_lat,
          location_lng,
          starts_at,
          ends_at,
          location_name,
          tags
        )
      `);
    const { data, error } = await (only ? links.in("post_id", [...only]).limit(1_000) : links.limit(200));

    if (error || !data) return null;

    // post_media is canonical for storage-backed media; posts.media_urls holds
    // external references only (ruled 2026-08-12).
    const storageMedia = await fetchPostMediaMap(
      db,
      (data as any[]).map((r: any) => r.posts?.id).filter(Boolean),
    );
    const results: RawPost[] = [], worded = await withPlaceWords<any>(db, (data as any[]).map((r: any) => r.posts).filter(Boolean), null);
    for (const row of data as any[]) {
      const post = row.posts && worded.find((one) => one.id === row.posts.id);
      const event = row.events;
      if (!post || !event) continue;

      // Skip posts linked to seeded demo/QA events — they were created by
      // seed-demo-profile.ts / seed-demo-city-events.ts and tagged 'demo' or
      // 'demo_seed' precisely so they can be identified and excluded here.
      const eventTags: string[] = Array.isArray(event.tags) ? (event.tags as string[]) : [];
      if (isDemoEvent(eventTags)) continue;

      if (!postPassesStaticFilters(post)) continue;

      results.push({
        id: post.id,
        authorId: post.author_id,
        content: post.content ?? "",
        mediaUrls: mergePostMedia(post, storageMedia),
        venueName: event.location_name ?? post.location_name ?? null,
        locationCity: post.location_city ?? null,
        publicLat: post.public_lat ?? null,
        publicLng: post.public_lng ?? null,
        createdAt: post.created_at,
        likeCount: post.like_count ?? 0,
        commentCount: post.comment_count ?? 0,
        linkedEventId: event.id,
        linkedEventTitle: event.title ?? null,
        venueLabel: event.location_name ?? null,
        sourceKind: "event_link",
        eventStartsAt: event.starts_at ?? null,
        eventEndsAt: event.ends_at ?? null,
        groupKey: event.id, placeWithheld: postPlaceWithheld(post), townWithheld: postTownWithheld(post), placeDisclosureEndsAt: postLocationDisclosureExpiresAt(post),
        proximityLat: event.location_lat ?? null,
        proximityLng: event.location_lng ?? null,
      });
    }
    return results; // once for each link; onceEach chooses
  } catch {
    return null;
  }
}

// ── Path B: venue category (discovery_places.primary_category = 'events') ─────
//
// Fetches raw posts without proximity or viewer filters.  The caller applies
// those after the cache is consulted (see fetchEventPostsForDiscovery).

async function fetchPathB(
  db: SupabaseClient,
  city: string | null, only?: readonly string[],
): Promise<RawPost[] | null> {
  try {
    // Step one: the posts. Step two (below): the venues they name, keyed on
    // discovery_places.osm_id = location_place_id. Filter for event-category venues.
    let query = db
      .from("posts")
      .select(`
        id,
        author_id,
        content,
        media_urls,
        location_city,
        location_place_id,
        public_lat,
        public_lng,
        created_at,
        like_count,
        comment_count,
        visibility,
        status,
        post_status,
        deleted_at,
        publish_eligible_at, location_privacy_mode, published_at
      `) // census-discovery wave 5: no `discovery_places!posts_location_place_id_fkey(...)` embed — posts.location_place_id is TEXT with no foreign key, and no constraint of that name exists (PGRST200 on every call); see readEventVenuesByOsmId
      .eq("visibility", "public")
      .eq("status", "active")
      .is("deleted_at", null)
      .not("location_place_id", "is", null)
      .limit(300);

    // City filter as a broad first-pass (cheaper than distance for most queries)
    if (city) {
      query = query.ilike("location_city", city);
    } if (only) query = query.in("id", [...only]);

    const { data, error } = await query;
    if (error || !data) return null;

    // Step two: ONE batched venue read. An unreadable venue read is an
    // unreadable path (null), never "no post here is at an events venue".
    const venues = await readEventVenuesByOsmId(db, data as any[]);
    if (!venues) return null;

    const matched: Array<{ post: any; place: EventVenue }> = [];
    for (const post of await withPlaceWords<any>(db, (data as any[]).filter((one) => venues.has(one.location_place_id)), null)) {
      const place = venues.get(post.location_place_id);
      if (!place) continue;
      if (place.primary_category !== "events") continue;
      if (!postPassesStaticFilters(post)) continue;
      matched.push({ post, place });
    }

    // post_media is canonical for storage-backed media; posts.media_urls holds
    // external references only (ruled 2026-08-12). Read for the matched posts:
    // this used to pass `r.posts?.id` from rows that ARE posts, so it was handed
    // no ids and storage-backed media never reached a venue post.
    const storageMedia = await fetchPostMediaMap(
      db,
      matched.map(({ post }) => post.id).filter(Boolean),
    );
    const results: RawPost[] = [];
    for (const { post, place } of matched) {
      // Store the best available proximity coords alongside the post so the
      // caller can apply the radiusKm gate without another DB round-trip.
      const proximityLat: number | null = place.lat ?? post.public_lat ?? null;
      const proximityLng: number | null = place.lng ?? post.public_lng ?? null;

      results.push({
        id: post.id,
        authorId: post.author_id,
        content: post.content ?? "",
        mediaUrls: mergePostMedia(post, storageMedia),
        venueName: place.name ?? null,
        locationCity: post.location_city ?? place.city ?? null,
        publicLat: post.public_lat ?? null,
        publicLng: post.public_lng ?? null,
        createdAt: post.created_at,
        likeCount: post.like_count ?? 0,
        commentCount: post.comment_count ?? 0,
        linkedEventId: null,
        linkedEventTitle: null,
        venueLabel: place.name ?? null,
        sourceKind: "venue_category",
        groupKey: post.location_place_id ?? null, placeWithheld: postPlaceWithheld(post), placeDisclosureEndsAt: postLocationDisclosureExpiresAt(post),
        proximityLat,
        proximityLng,
      });
    }
    return results;
  } catch {
    return null;
  }
}

// ── Main export ───────────────────────────────────────────────────────────────

export async function fetchEventPostsForDiscovery(
  params: FetchEventPostsParams,
): Promise<DiscoveryEventPost[]> {
  const { db, lat, lng, city, radiusKm, blockedIds, seenPostIds } = params;

  // ── L1 cache lookup ──────────────────────────────────────────────────────────
  //
  // The cache stores raw posts that have passed static filters but have NOT yet
  // had proximity or viewer-specific filters applied.  This lets all viewers
  // for the same (city, radiusKm) share a single DB fetch while still getting
  // correct per-viewer results (different block lists, different seen sets,
  // and potentially slightly different viewer positions within the city).
  const cacheKey = eventPostsCacheKey(city, radiusKm);
  let cachedPosts: RawPost[] | null = null;

  const existing = _eventPostsCache.get(cacheKey);
  if (existing && eventPostsCacheIsFresh(existing)) {
    cachedPosts = existing.posts;
  }

  if (!cachedPosts) {
    // Cache miss — run both paths in parallel and store the pre-filter result.
    const [pathA, pathB] = await Promise.all([
      fetchPathA(db),
      fetchPathB(db, city),
    ]);

    // A path that could not be READ answers null. Serving what the other path
    // returned keeps this supplementary feed fail-open, as it has always been —
    // but the result is NOT written to the cache, because a 5-minute-old empty
    // answer produced by a blip is served to every viewer of that city long
    // after the database has recovered, and nothing retries until it expires.
    const readFailed = pathA === null || pathB === null; if (readFailed && params.readStatus) params.readStatus.readFailed = true;  // §94 (DV-83): no longer dropped — the feed's envelope says so

    // A post can be here several times: once for each event it is linked to, and
    // once for the venue it names. Which of these it is listed under is chosen
    // below (onceEach), for each reader and only after distance and access were
    // asked: chosen here, a post was lost because ONE of its events was far away
    // or closed, although another one was near and open. The stored list is
    // everybody's, and people stand in different places and may open different
    // events, so it cannot know which one that is. The links come first: a post
    // that has both stands under its event, whose name says more.
    const merged: RawPost[] = [...(pathA ?? []), ...(pathB ?? [])];

    if (!readFailed) {
      _eventPostsCache.set(cacheKey, { posts: merged, cachedAt: Date.now() });
    }
    cachedPosts = merged;
  }

  // ── Per-request filters (proximity + viewer-specific) ────────────────────────
  //
  // Applied after the cache so that:
  //   • block lists (differ per viewer) are always current
  //   • seen-post sets (differ per viewer) are always current
  //   • proximity uses the actual viewer lat/lng, not the cached requester's coords
  const near: RawPost[] = [];
  for (const post of cachedPosts) {
    // Proximity gate — re-applied per request using the viewer's actual position
    if (post.proximityLat != null && post.proximityLng != null) {
      const dist = haversineKm(lat, lng, post.proximityLat, post.proximityLng);
      if (dist > radiusKm) continue;
    }

    // Viewer-specific filters
    if (blockedIds.has(post.authorId)) continue;
    if (seenPostIds.has(post.id)) continue;

    near.push(post);
  } const filtered = onceEach(await openToReader(params, near, existing?.posts === cachedPosts));

  // Score
  const maxEngagement = filtered.reduce(
    (m, p) => Math.max(m, p.likeCount + p.commentCount * 2),
    0,
  );
  const scored = filtered
    .map((p) => ({ post: p, score: scorePost(p, lat, lng, maxEngagement) }))
    .sort((a, b) => b.score - a.score)
    .map(({ post }) => post);

  // Diversity cap: at most 3 posts per event/venue
  const capped = applyDiversityCap(scored).map((p) => eventPostForViewer(p, params.viewerId)).filter((p): p is RawPost => p !== null); // census-media §42: the owner's location mode, per viewer, on the page as it was scored and capped, so the set can only shrink and the order is unchanged

  // Return as typed DiscoveryEventPost[]
  return capped.map(
    (p): DiscoveryEventPost => ({
      id: p.id,
      authorId: p.authorId,
      content: p.content,
      mediaUrls: p.mediaUrls,
      venueName: p.venueName,
      locationCity: p.locationCity,
      publicLat: p.publicLat,
      publicLng: p.publicLng,
      createdAt: p.createdAt,
      likeCount: p.likeCount,
      commentCount: p.commentCount,
      linkedEventId: p.linkedEventId,
      linkedEventTitle: p.linkedEventTitle,
      venueLabel: p.venueLabel,
      sourceKind: p.sourceKind,
    }),
  );
}

// ── census-media §42: the owner's location mode, per viewer ──────────────────
// Appended at the tail so no cited line above moves; function declarations hoist.
/**
 * What THIS viewer may be told about one cached event post's place, or null
 * when the post must not be listed for them at all.
 *
 * ONE rule, not a new one: `placeWithheld` is lib/postSchemas.postPlaceWithheld,
 * mapPublicPost's own decision, computed when the row was fetched. It is applied
 * per viewer, after the (city, radius) cache, because that cache is shared by
 * every viewer and the author must still see their own post in full; and after
 * scoring and the diversity cap, on the page exactly as it was assembled, so a
 * viewer's page can only lose entries and fields, never gain or reorder one.
 * (Scoring still reads public_lat/public_lng; the write path leaves them null
 * for every withholding mode, delayedPostPublisher revealing them only for
 * `none` and the delayed modes.)
 *
 * A post whose place is not withheld (mode `none`, an absent mode, a RELEASED
 * delayed post), and any post seen by its author, is returned untouched: exactly
 * what this module served before. For anyone else, a withheld post:
 *   - venue category (Path B) is not listed. It was chosen BECAUSE its tagged
 *     place is an events venue, it names that place, and the proximity gate runs
 *     on the place's own coordinates, so a caller moving lat/lng could locate it.
 *     This is the place-page rule lane P applied to Media (census-media §36.5).
 *   - event link (Path A) stays listed under the event its author linked it to,
 *     as Media's event page lists it (MediaExperienceResolver). Its venue is the
 *     EVENT's venue (`venueLabel`, events.location_name) or nothing, never the
 *     post's own `location_name`, and its coordinates are withheld. The
 *     proximity gate keeps using the event's coordinates, which are the event's. In mode `hidden` it is not listed: the list is chosen by town.
 */
function eventPostForViewer(post: RawPost, viewerId: string | null, nowMs: number = Date.now()): RawPost | null {
  if (!(post.placeWithheld || locationDisclosureEndPassed(post.placeDisclosureEndsAt, nowMs)) || (viewerId != null && post.authorId === viewerId)) return post; // MD79: the cached window end is checked NOW, not when the row was cached
  if (post.sourceKind === "venue_category" || post.townWithheld) return null;
  return { ...post, venueName: post.venueLabel, publicLat: null, publicLng: null };
}

// ── census-discovery (wave 5, 2026-10-17): Path B's venues, read in two steps ──
// Appended at the tail so no cited line above moves; function declarations hoist.
/**
 * WHAT WAS BROKEN. Path B embedded `discovery_places!posts_location_place_id_fkey(...)`
 * from `posts`. posts.location_place_id is TEXT with no foreign key in
 * production (catalog read 2026-10-17; the 2026-08-19 baseline and every
 * migration agree), and no constraint of that name exists anywhere, so
 * PostgREST answered PGRST200. The path answered null on every call: every
 * signed-in GET /discovery/feed carried `failedSources: ["event_posts"]` (§94),
 * no venue post was ever served, and nothing was ever cached.
 *
 * NOW, no migration. The posts are read on their own; then ONE batched read of
 * discovery_places finds the venues they name, on the join this module has
 * always documented: discovery_places.osm_id = posts.location_place_id (text =
 * text, `discovery_places_osm_id_idx`, unique where not null).
 *
 * WHAT THE TEXT HOLDS. location_place_id is a client-supplied provider
 * reference (z.string().max(256), routes/posts.ts and routes/postcards.ts):
 * the picker writes `nominatim-<n>` and Google ids, legacy rows `legacy-<city>`,
 * the seeds `seed-place-<city>`. osm_id only ever holds `node|way|relation/<digits>`
 * (routes/wishlist.ts writes it behind OSM_ID_RE). So only OSM-shaped keys are
 * sent: anything else cannot name a venue, and free text never reaches the
 * filter (postgrest-js quotes `,()` in an `.in()` value but not `"`, so a crafted
 * id could otherwise reshape the list or fail the read for the whole city).
 *
 * FAILURE. `null` when the read fails; the path answers null (readFailed, not
 * cached), exactly as an unreadable posts read does.
 */
interface EventVenue {
  name: string | null;
  primary_category: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
}

const OSM_PLACE_KEY = /^(node|way|relation)\/\d+$/;

async function readEventVenuesByOsmId(
  db: SupabaseClient,
  posts: ReadonlyArray<{ location_place_id?: unknown }>,
): Promise<Map<string, EventVenue> | null> {
  const keys = [...new Set(posts.map((p) => p?.location_place_id).filter((v): v is string => typeof v === "string" && OSM_PLACE_KEY.test(v)))];
  if (keys.length === 0) return new Map();
  try {
    const { data, error } = await db
      .from("discovery_places")
      .select("osm_id, name, primary_category, city, lat, lng")
      .in("osm_id", keys);
    if (error || !Array.isArray(data)) return null;
    const out = new Map<string, EventVenue>();
    for (const row of data as Array<Record<string, unknown>>) {
      if (typeof row?.osm_id !== "string") continue;
      out.set(row.osm_id, {
        name: (row.name as string | null | undefined) ?? null,
        primary_category: (row.primary_category as string | null | undefined) ?? null,
        city: (row.city as string | null | undefined) ?? null,
        lat: typeof row.lat === "number" ? row.lat : null,
        lng: typeof row.lng === "number" ? row.lng : null,
      });
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Of the stored list, which is everybody's, the posts whose author's account opens them to this reader. Asked on every
 * serve: a list stays for five minutes, and an account can turn private or close in between. Unread accounts show nothing,
 * and the caller hears that a part could not be read.
 */
async function openToReader(params: FetchEventPostsParams, posts: RawPost[], kept = false): Promise<RawPost[]> {
  if (posts.length === 0) return posts;
  try {
    // Event access can involve several reads. Check the author's current audience
    // last so an unfollow during those reads applies even to a cached list.
    const eligible = await fromOpenEvents(params, kept ? await asTheyAreNow(params.db, posts) : posts);
    const open = await filterCurrentPostAuthors(params.db, params.viewerId ?? ANYBODY,
      eligible.map((post) => ({ author_id: post.authorId, post })), { throwOnUnavailable: true });
    return open.map(({ post }) => post);
  } catch {
    if (params.readStatus) params.readStatus.readFailed = true;
    return [];
  }
}
import { ANYBODY, filterCurrentPostAuthors } from "./postAuthorAudience.js";
import { readByIds } from "./idParts.js";

/**
 * Without the posts of an event whose page is closed to this reader: such a post would tell its title and address, and
 * anybody can link a post to any event. Somebody who is not signed in gets those of public events without limits.
 * Throws when it cannot be read.
 */
async function fromOpenEvents(params: FetchEventPostsParams, posts: RawPost[]): Promise<RawPost[]> {
  const ids = [...new Set(posts.flatMap((post) => post.linkedEventId ?? []))];
  if (ids.length === 0) return posts;
  const { data, error } = await readByIds(ids, (part) => params.db.from("events")
    .select("id, host_id, state, visibility, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max").in("id", part));
  if (error) throw error;
  const events = (data ?? []) as any[];
  const { eventsStillOpenTo } = await import("../compass/CompassEventAccess.js"); // here, because it loads the event routes
  const open = params.viewerId ? await eventsStillOpenTo(params.db, events, params.viewerId)
    : events.filter((e) => e.host_id && e.visibility === "public" && !["draft", "cancelled", "archived"].includes(e.state)
      && !e.verified_only && [e.trust_score_min, e.age_min, e.age_max].every((limit) => limit == null));
  if (!open) throw new Error("who may open the linked events could not be read");
  const told = new Set(open.map((e) => e.id));
  return posts.filter((post) => !post.linkedEventId || told.has(post.linkedEventId));
}

/**
 * Of a stored list, the posts that are still public and still belong to their event or venue, with what their authors say
 * of the place now. A post can be removed, made private, taken off its event or lose its place within the five minutes
 * that a list is stored. Throws when it cannot be read.
 */
async function asTheyAreNow(db: SupabaseClient, posts: RawPost[]): Promise<RawPost[]> {
  const linked = posts.filter((post) => post.sourceKind === "event_link").map((post) => post.id);
  const [{ data, error }, links] = await Promise.all([
    readByIds(posts.map((post) => post.id), (part) => db.from("posts")
      .select("id, visibility, status, post_status, deleted_at, publish_eligible_at, location_place_id, location_privacy_mode, published_at").in("id", part)),
    readByIds(linked, (part) => db.from("post_event_links").select("post_id, event_id").in("post_id", part)),
  ]);
  if (error || !data) throw error ?? new Error("the stored event posts could not be read again");
  if (links.error || !links.data) throw links.error ?? new Error("the events of the stored posts could not be read again");
  const now = new Map(data.map((row) => [row.id, row])), linkedNow = new Set(links.data.map((link) => `${link.post_id} ${link.event_id}`));
  return posts.flatMap((post) => {
    const row = now.get(post.id);
    const belongs = row && (post.sourceKind === "event_link" ? linkedNow.has(`${post.id} ${post.linkedEventId}`) : row.location_place_id === post.groupKey);
    return belongs && postPassesStaticFilters(row)
      ? [{ ...post, placeWithheld: postPlaceWithheld(row), townWithheld: postTownWithheld(row), placeDisclosureEndsAt: postLocationDisclosureExpiresAt(row) }] : [];
  });
}

/**
 * Each post once. Of the events that are left after the checks it goes under the one with the smallest id, the same one
 * in every read, and under its venue only when no event is left.
 */
function onceEach(posts: RawPost[]): RawPost[] {
  const chosen = new Map<string, RawPost>();
  for (const post of posts) {
    const other = chosen.get(post.id);
    if (!other || (post.linkedEventId && (!other.linkedEventId || post.linkedEventId < other.linkedEventId))) chosen.set(post.id, post);
  }
  return [...chosen.values()];
}

/** `under`: every event under which the post may be shown, and null for its venue. */
export type OpenEventPost = Pick<DiscoveryEventPost, "id" | "authorId" | "content"> & { under: Array<string | null> };

/**
 * Of these posts, the ones the list above would still give this reader. It is asked for the cards on a screen, so it goes
 * past the stored list and leaves out what only orders or cuts one: the distance, the town, the score and the cap for
 * each event. A card names its event, so the answer says under which ones the post may stand. Null: a part could not be
 * read, which says nothing about any post.
 */
export async function eventPostsStillOpen(
  db: SupabaseClient, viewerId: string, blockedIds: Set<string>, ids: readonly string[],
): Promise<OpenEventPost[] | null> {
  const [linked, atVenues] = await Promise.all([fetchPathA(db, ids), fetchPathB(db, null, ids)]);
  if (!linked || !atVenues) return null;
  const posts = [...linked, ...atVenues].filter((post) => !blockedIds.has(post.authorId));
  const readStatus = { readFailed: false };
  const open = await openToReader({ db, viewerId, blockedIds, readStatus, lat: 0, lng: 0, city: null, radiusKm: 0, seenPostIds: new Set() }, posts);
  if (readStatus.readFailed) return null;
  const still = open.filter((post) => eventPostForViewer(post, viewerId) !== null);
  return onceEach(still).map(({ id, authorId, content }) => ({ id, authorId, content, under: still.filter((post) => post.id === id).map((post) => post.linkedEventId) }));
}
