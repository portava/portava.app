/**
 * CompassItemHydrator — Phase 3 candidate item loader.
 *
 * Fetches real content from the DB and maps it to CompassItems so the feed
 * builder has a non-empty pool to score. Phase 4 (Front Load Engine) will
 * replace this with a pre-computed cache; this layer is the Phase 3 baseline.
 *
 * Sources:
 *   - posts (recent public posts, scoped to viewer's city + global fallback)
 *   - buddy profiles (rent_buddy_profiles with active status)
 *   - community discovery places (discovery_places in viewer's city)
 *
 * Items are returned as CompassItems ready for the pipeline.
 * All personally-identifying data that is NOT already public is omitted.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { CompassItem } from "./types.js";
import type { CompassProfile } from "./types.js";
import { eventsStillOpenTo } from "./CompassEventAccess.js"; import { logger } from "../lib/logger.js"; import { timezoneForCoords } from "../lib/inputAssistance/geoResolver.js";
import { isPostPublished } from "../lib/postVisibility.js";
import { gemVisibleFilter, mayDiscloseGemIdentity } from "../services/hiddenGems/HiddenGemPrivacyGuard.js";

/**
 * Logs a Compass candidate-source failure so a degraded feed (a source
 * silently returning zero items) is visible in logs instead of vanishing
 * without a trace. Never throws — the caller's fail-soft `[]` behavior is
 * unchanged, this only adds observability.
 */
function logCompassSourceFailure(source: string, err: unknown, userId: string): void {
  logger.warn({ compassSource: source, userId, err }, `Compass feed: ${source} candidate source failed — degraded to empty`);
}

const POSTS_WINDOW_HOURS  = 72;
const MAX_POSTS    = 50;
const MAX_BUDDIES  = 30;
const MAX_PLACES   = 20;
const MAX_EVENTS       = 30;
const EVENTS_WINDOW_DAYS = 30;
const MAX_HIDDEN_GEMS  = 20;

// ── Posts ─────────────────────────────────────────────────────────────────────

/**
 * Delayed-publish gate (§23 / §37) — see lib/postVisibility.isPostPublished.
 *
 * This producer is the Compass feed's main post source, and postToItem below
 * copies `location_city`, `location_country` and `canonical_place_id` straight
 * onto the CompassItem. A post whose `post_status` is still pending is a
 * delayed-geotag post whose author asked for their location NOT to be released
 * yet; serving it here publishes exactly the fact the delay exists to withhold.
 *
 * `status = 'active'` is not a publication filter: POST /posts writes a delayed
 * post as active with a PENDING post_status and a sweeper flips it to
 * 'published' later. The two predicates below were the only ones this query had.
 *
 * CompassPrivacyGuard does carry a delayed-post coordinate scrub, but it keys on
 * `item.isDelayedPost` — a flag only CompassFallbackFeedBuilder sets. This
 * producer never selected `post_status` at all, so that flag was always
 * undefined here and the guard could not fire on this path. The gate has to be
 * at the source, and `post_status` is now selected so the in-memory re-check
 * below has something to read.
 */
const POST_COLUMNS =
  "id, author_id, content, created_at, location_city, location_country, status, visibility, category, original_language, canonical_place_id, post_status, location_privacy_mode"; // census-media §43: the owner's mode, so postToItem can mark a post whose place mapPublicPost withholds

async function fetchPosts(
  db: SupabaseClient,
  profile: CompassProfile, unread: Set<string>,
): Promise<CompassItem[]> {
  try {
    const since = new Date(Date.now() - POSTS_WINDOW_HOURS * 60 * 60 * 1_000).toISOString();

    let query = db
      .from("posts")
      .select(POST_COLUMNS)
      .eq("visibility", "public")
      .eq("status", "active")
      .eq("post_status", "published")
      .gt("created_at", since)
      .order("created_at", { ascending: false })
      .limit(MAX_POSTS);

    // Bias toward viewer's city when known
    if (profile.currentCity) {
      // Fetch city posts first, then fill remainder from global
      const cityRes = await db
        .from("posts")
        .select(POST_COLUMNS)
        .eq("visibility", "public")
        .eq("status", "active")
        .eq("post_status", "published")
        .ilike("location_city", profile.currentCity)
        .gt("created_at", since)
        .order("created_at", { ascending: false })
        .limit(MAX_POSTS / 2);

      const { data: globalData, error: globalError } = await query;
      const { data: cityData, error: cityError } = cityRes; if (globalError || cityError) throw globalError ?? cityError;

      const seen = new Set<string>();
      const merged: any[] = [];
      for (const row of [...(await withPlaceWords<any>(db, cityData ?? [], profile.userId)).filter((r) => !postTownWithheldFrom(r, profile.userId)), ...await withPlaceWords<any>(db, globalData ?? [], profile.userId)]) { // a hidden place: not among the city's posts; among all of them it has no place
        if (!seen.has(row.id)) { seen.add(row.id); merged.push(postRowForViewer(row, profile.userId)); }
      }
      return (await filterCurrentPostAuthors(db, profile.userId, merged.filter(isPostPublished), { throwOnUnavailable: true })).slice(0, MAX_POSTS).map(postToItem);
    }

    const { data, error } = await query; if (error) throw error;
    return (await filterCurrentPostAuthors(db, profile.userId, await withPlaceWords<any>(db, ((data as any[]) ?? []).filter(isPostPublished), profile.userId), { throwOnUnavailable: true })).map((row) => postToItem(postRowForViewer(row, profile.userId)));
  } catch (err) {
    logCompassSourceFailure("posts", err, profile.userId); unread.add("posts");
    return [];
  }
}

function postToItem(post: any): CompassItem {
  const content = post.content ?? "";
  const title = content.trim() || null;
  return {
    id:              post.id,
    type:            "post",
    title:           title,
    category:        "post",
    authorId:        post.author_id ?? undefined,
    createdAt:       post.created_at,
    contentBody:     content,
    city:            post.location_city ?? null,
    country:         post.location_country ?? null,
    visibilityScope: "public",
    qualityScore:    5,
    // Place-affinity boost: carry the canonical place so scoreItem can apply
    // the ×1.15 multiplier when the viewer has recently visited this place.
    placeId:         (post.canonical_place_id as string | null) ?? null, originalLanguage: post.original_language ?? null, feedback: { category: post.category ?? null, hashtags: writtenHashtags(content) },
    data:            { title }, ...postPlaceMark(post), // census-media §43: an internal, never-serialised mark on a post whose place mapPublicPost withholds; placeId above stays for live constraints and the affinity boost, and CompassFeedBuilder strips it for a non-owner at the page
  };
}

// ── Buddy profiles ────────────────────────────────────────────────────────────

async function fetchBuddies(db: SupabaseClient, profile: CompassProfile, unread: Set<string>): Promise<CompassItem[]> {
  // Rent a Buddy is a real-world meetup service — a buddy in another city
  // can never actually be booked by this viewer, so (unlike posts/events,
  // which fall back to a global pool) buddies are strictly scoped to the
  // viewer's current city. Without a known city there is no meaningful
  // "near you" pool, so surface none — matching the Rent a Buddy directory,
  // which also shows nothing until a city is chosen.
  if (!profile.currentCity) return [];
  try {
    const { data, error } = await db
      .from("rent_buddy_profiles")
      .select("user_id, status, verified, verified_at, city, categories, profiles!user_id(id, created_at)")
      .eq("status", "active").eq("admin_status", "active").eq("risk_hold", false) // a stopped offer stays 'active' in `status` (lib/buddyOfferAudience.ts)
      .ilike("city", profile.currentCity)
      .limit(MAX_BUDDIES);
    if (error) throw error;
    return ((data as any[]) ?? []).map((buddy): CompassItem => {
      const profile = Array.isArray(buddy.profiles)
        ? buddy.profiles[0]
        : buddy.profiles;
      return {
        id:               buddy.user_id,
        type:             "buddy",
        authorId:         buddy.user_id,
        targetUserId:     buddy.user_id,
        buddyStatus:      buddy.status,
        isVerified:       Boolean(buddy.verified),
        // authorJoinedAt: the profile creation date (for new-user fair exposure)
        authorJoinedAt:   profile?.created_at ?? undefined,
        // buddyApprovedAt: the buddy-platform approval date — used as the
        // "recently approved" signal in fair-exposure eligibility so that
        // older users newly approved as Buddies are correctly given fair exposure.
        buddyApprovedAt:  buddy.verified_at ?? undefined,
        visibilityScope:  "public", choiceTags: buddy.categories ?? [], feedback: { category: buddy.categories?.[0] ?? null, hashtags: [] },
        qualityScore:     buddy.verified ? 8 : 6,
      };
    });
  } catch (err) {
    logCompassSourceFailure("buddies", err, profile.userId); unread.add("buddies");
    return [];
  }
}

// ── Events ────────────────────────────────────────────────────────────────────

async function fetchEvents(
  db: SupabaseClient,
  profile: CompassProfile, unread: Set<string>,
): Promise<CompassItem[]> {
  try {
    const nowMs      = Date.now();
    const now        = new Date(nowMs).toISOString();
    const windowEnd  = new Date(nowMs + EVENTS_WINDOW_DAYS * 86_400_000).toISOString();

    // Fetch upcoming public events (city-biased when city is known)
    const baseQuery = () =>
      db
        .from("events")
        .select(
          "id, host_id, title, category, starts_at, ends_at, city, max_attendees, going_count, " +
          "visibility, state, location_lat, location_lng, location_name, cover_url, show_exact_location, tags, original_language, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max",
        )
        .eq("visibility", "public").not("host_id", "is", null) // without a host an event is offered to nobody new
        .in("state", ["open", "full", "waitlist"])
        .gte("starts_at", now)
        .lte("starts_at", windowEnd)
        .limit(MAX_EVENTS);

    let rawEvents: any[] = [];
    if (profile.currentCity) {
      const [cityRes, globalRes] = await Promise.all([
        baseQuery().ilike("city", profile.currentCity),
        baseQuery(),
      ]); if (cityRes.error || globalRes.error) throw cityRes.error ?? globalRes.error;
      const seen = new Set<string>();
      for (const ev of [...(cityRes.data ?? []), ...(globalRes.data ?? [])] as any[]) {
        if (!seen.has(ev.id)) { seen.add(ev.id); rawEvents.push(ev); }
      }
    } else {
      const { data, error } = await baseQuery(); if (error) throw error;
      rawEvents = (data as any[]) ?? [];
    }

    const open = await eventsStillOpenTo(db, rawEvents, profile.userId); if (!open) throw new Error("who may open the events could not be read"); rawEvents = open; if (rawEvents.length === 0) return [];

    // Fetch viewer's following list to compute attendingFriendCount
    const { data: followRows } = await db
      .from("user_follows")
      .select("following_id")
      .eq("follower_id", profile.userId);

    const followingSet = new Set<string>(
      ((followRows ?? []) as any[]).map((r: any) => r.following_id as string),
    );

    // Fetch all going RSVPs for these events
    const eventIds = rawEvents.map((e: any) => e.id as string);
    const rsvpCount = new Map<string, number>();

    if (followingSet.size > 0) {
      const { data: rsvpRows } = await db
        .from("event_rsvps")
        .select("event_id, user_id")
        .in("event_id", eventIds)
        .eq("status", "going");

      for (const rsvp of (rsvpRows ?? []) as any[]) {
        if (followingSet.has(rsvp.user_id as string)) {
          rsvpCount.set(rsvp.event_id, (rsvpCount.get(rsvp.event_id) ?? 0) + 1);
        }
      }
    }

    return rawEvents.map((event: any): CompassItem => ({
      id:                   String(event.id),
      type:                 "event",
      title:                event.title ?? null,
      category:             event.category ?? "event",
      authorId:             event.host_id ?? undefined,
      city:                 event.city ?? null,
      capacity:             event.max_attendees ?? undefined,
      currentAttendees:     event.going_count ?? undefined,
      visibilityScope:      "public", choiceTags: event.tags ?? [], originalLanguage: event.original_language ?? null, feedback: { category: event.category ?? null, hashtags: (event.tags ?? []).map(choiceSlug) },
      qualityScore:         6,
      createdAt:            event.starts_at,
      attendingFriendCount: rsvpCount.get(event.id) ?? 0,
      data: {
        id:         event.id,
        title:      event.title,
        category:   event.category,
        startsAt:   event.starts_at, timezone: timezoneForCoords(event.location_lat, event.location_lng), // its hour is said on the clock of its place
        endsAt:     event.ends_at,
        city:       event.city,
        visibility: event.visibility,
        // REAL event location — only surface coordinates when the host has
        // opted to show the exact location; otherwise city-level only (same
        // privacy gate the events routes apply elsewhere in the app).
        lat:            event.show_exact_location !== false ? (event.location_lat ?? null) : null,
        lng:            event.show_exact_location !== false ? (event.location_lng ?? null) : null,
        locationName:   event.location_name ?? null,
        headerImageUrl: event.cover_url ?? null,
      },
    }));
  } catch (err) {
    logCompassSourceFailure("events", err, profile.userId); unread.add("events");
    return [];
  }
}

// ── Community discovery places ────────────────────────────────────────────────

async function fetchPlaces(
  db: SupabaseClient,
  profile: CompassProfile, unread: Set<string>,
): Promise<CompassItem[]> {
  if (!profile.currentCity) return [];
  try {
    const { data, error } = await db
      .from("discovery_places")
      .select(
        "id, city, name, category, place_type, status, rating, created_at, submitted_by, " +
        "lat, lng, neighborhood, blurb, header_image_url, image_url",
      )
      .ilike("city", profile.currentCity)
      .eq("status", "active")
      .limit(MAX_PLACES);
    if (error) throw error;
    return ((data as any[]) ?? []).map((place): CompassItem => ({
      id:              `place:${place.id}`,
      type:            "place",
      title:           place.name ?? null,
      category:        place.category ?? "place",
      authorId:        place.submitted_by ?? undefined,
      contentBody:     place.name,
      interestTags:    [place.category].filter(Boolean),
      city:            place.city ?? null,
      qualityScore:    place.rating ? Math.min(10, (place.rating as number) * 2) : 5,
      visibilityScope: "public", choiceTags: [place.place_type].filter(Boolean), feedback: { category: place.category ?? null, hashtags: [] },
      createdAt:       place.created_at,
      // Place-affinity boost: the raw DB UUID (not the prefixed CompassItem id)
      // is what rank_events records as item_id for place_view events.
      placeId:         String(place.id),
      // Raw DB id stored in data so frontend can build the correct navigation path.
      // lat/lng/image/description are REAL venue data from discovery_places —
      // must be passed through so the client never has to fabricate/null them.
      data: {
        id:             String(place.id),
        name:           place.name,
        category:       place.category,
        city:           place.city,
        lat:            place.lat ?? null,
        lng:            place.lng ?? null,
        neighborhood:   place.neighborhood ?? null,
        description:    place.blurb ?? null,
        headerImageUrl: place.header_image_url ?? place.image_url ?? null,
      },
    }));
  } catch (err) {
    logCompassSourceFailure("places", err, profile.userId); unread.add("places");
    return [];
  }
}

// ── Hidden gems ───────────────────────────────────────────────────────────────

async function fetchHiddenGems(
  db: SupabaseClient,
  profile: CompassProfile, unread: Set<string>, linkedPlaces: Map<string, string>,
): Promise<CompassItem[]> {
  if (!profile.currentCity) return [];
  try {
    const { data, error } = await db
      .from("hidden_gems")
      // sensitivity_level and status are SELECTed, not merely filtered on,
      // because the in-memory re-check below is the gate and it cannot judge a
      // column it was not given. submitted_by is already here for authorId and
      // doubles as the predicate's owner bypass.
      .select("id, name, description, city, country, submitted_by, category, created_at, status, sensitivity_level, visibility, moderation_status, vibe_tags, price_range, canonical_place_id").or(gemVisibleFilter(profile.userId))
      .ilike("city", profile.currentCity)
      // `hidden_gem_status` is an ENUM: pending | active | hidden | merged.
      // "approved" is NOT a label, and Postgres rejects an unknown enum literal
      // outright (22P02) rather than matching nothing — so this read once failed
      // WHOLE and the Compass feed never surfaced a hidden gem.
      // `["active"]` is discoverySearch's GEM_SEARCHABLE_STATUSES.
      .in("status", ["active"])
      // THE DISCLOSURE FILTER, and the reason it is here rather than only below.
      // This module runs on getServiceClient() (routes/compass.ts,
      // routes/compassHome.ts), which BYPASSES RLS — so migration 0043's
      // `hidden_gems_public_read: status = 'active' AND sensitivity_level =
      // 'public'` does not apply to this read, and without this predicate a
      // `protected` / `reveal_after_save` / `reveal_after_acceptance` gem was
      // named, by id, to every user in its city. Four of the five
      // sensitivity levels exist precisely to prevent that.
      .eq("sensitivity_level", "public")
      .order("created_at", { ascending: false })
      .limit(MAX_HIDDEN_GEMS);

    // supabase-js RESOLVES on a PostgREST error, so `{ data }` alone made "no
    // gems in this city" and "the read failed" the same empty array —
    // logCompassSourceFailure only ever fired on a REJECTED promise. Bind it.
    if (error) {
      logCompassSourceFailure("hidden_gems", error, profile.userId); unread.add("hidden_gems");
      return [];
    }

    for (const gem of (data as any[]) ?? []) if (gem.canonical_place_id) linkedPlaces.set(`gem:${gem.id}`, gem.canonical_place_id); return ((data as any[]) ?? [])
      // The query narrowed; this REFUSES. Both halves are deliberate: a filter
      // in a query string is not reachable by the reader, so a later edit that
      // drops the `.eq` above would silently re-open the disclosure. This is the
      // same predicate the media surfaces use — HiddenGemPrivacyGuard, which is
      // migration 0043's policy written as a function — so Compass and the media
      // surfaces give exactly one answer, which is what that module's header
      // already claimed and this call is what makes true.
      .filter((gem) => mayDiscloseGemIdentity(gem as any, profile.userId ?? null))
      .map((gem): CompassItem => ({
      id:              `gem:${gem.id}`,
      type:            "hidden_gem",
      title:           gem.name ?? null,
      category:        gem.category ?? "hidden_gem",
      authorId:        gem.submitted_by ?? undefined,
      contentBody:     gem.name,
      interestTags:    [gem.category].filter(Boolean),
      city:            gem.city ?? null,
      country:         gem.country ?? null,
      qualityScore:    7,
      visibilityScope: "public", choiceTags: gem.vibe_tags ?? [], budgetStyle: budgetStyleOf(gem.price_range), feedback: { category: gem.category ?? null, hashtags: (gem.vibe_tags ?? []).map(choiceSlug) },
      createdAt:       gem.created_at,
      // Place-affinity boost: the raw DB UUID drives the ×1.15 boost when the
      // viewer has recently viewed this gem's place page.
      placeId:         String(gem.id),
      // Raw DB id stored in data so frontend routes to /gems/:id correctly
      data: { id: String(gem.id), name: gem.name, category: gem.category, city: gem.city, country: gem.country },
    }));
  } catch (err) {
    logCompassSourceFailure("hidden_gems", err, profile.userId); unread.add("hidden_gems");
    return [];
  }
}

// ── Public entry point ────────────────────────────────────────────────────────

/**
 * Fetch a pool of candidate CompassItems for the given user's feed.
 * Never throws. A source that could not be read gives no items and is named in
 * `unread`: with a name in it, an empty list does not mean "there is nothing".
 */
export async function hydrateCompassItems(
  db: SupabaseClient,
  profile: CompassProfile, unread: Set<string> = new Set(), withBuddies = true, // false: the viewer switched them off, so they are not read and cannot be missing
): Promise<CompassItem[]> {
  const linkedPlaces = new Map<string, string>(); // of the gems, never served
  const [posts, buddies, places, events, hiddenGems] = await Promise.allSettled([
    fetchPosts(db, profile, unread),
    withBuddies ? fetchBuddies(db, profile, unread) : [],
    fetchPlaces(db, profile, unread),
    fetchEvents(db, profile, unread),
    fetchHiddenGems(db, profile, unread, linkedPlaces),
  ]);

  // Each fetch* already catches its own errors internally, so these branches
  // are a defensive backstop — but if one ever rejects instead (e.g. a bug
  // introduced in a future edit), the rejection must not vanish silently.
  const settled: [string, PromiseSettledResult<CompassItem[]>][] = [
    ["posts", posts], ["buddies", buddies], ["places", places],
    ["events", events], ["hidden_gems", hiddenGems],
  ];
  for (const [name, result] of settled) {
    if (result.status === "rejected") {
      logCompassSourceFailure(name, result.reason, profile.userId); unread.add(name);
    }
  }

  const allItems: CompassItem[] = [
    ...(posts.status       === "fulfilled" ? posts.value       : []),
    ...(buddies.status     === "fulfilled" ? buddies.value     : []),
    ...(places.status      === "fulfilled" ? places.value      : []),
    ...(events.status      === "fulfilled" ? events.value      : []),
    ...(hiddenGems.status  === "fulfilled" ? hiddenGems.value  : []),
  ];

  // Exclude blocked users
  const blockedSet = new Set([...profile.blockedUserIds, ...profile.blockerUserIds, ...profile.mutedUserIds]);
  const standing = await inGoodStanding(db, profile.userId, allItems.filter(
    (item) => !item.authorId || !blockedSet.has(item.authorId),
  ), (item) => ({
    type: item.type, ownerId: item.authorId, linkedPlaceId: linkedPlaces.get(item.id),
    communityPlaceId: item.type === "place" ? String(item.placeId) : undefined,
  }));
  for (const source of standing.unread) unread.add(source);
  return onlySuggestable(db, profile.userId, standing.rows, (item) => ({ type: item.type, personId: item.authorId }), () => unread.add("choices_of_others"));
}

// census-media §43 — appended at the tail so no cited line above moves; ESM hoists imports.
import { postPlaceMark, postPlaceWithheldFrom, postRowForViewer, postTownWithheldFrom } from "../lib/postPlaceDisclosure.js"; import { withPlaceWords } from "../lib/postPlaceWordRead.js"; import { onlySuggestable, withoutLift, type About } from "../lib/chosenVisibility.js";
// `feedback` on every item: what POST /compass/feedback expects back as `category` and `hashtag`.
import { choiceSlug } from "../lib/compassChoices.js"; import { isLiveOffer, withoutStoppedOffers } from "../lib/buddyOfferAudience.js";
import { budgetStyleOf, writtenHashtags } from "../lib/recommendationChoices.js"; import { filterCurrentPostAuthors } from "../lib/postAuthorAudience.js";
import { fetchCompassFlags } from "./flags.js"; import { heldBackByOperator, type NamedPlace } from "./CompassLaunchRegions.js"; import { inGoodStanding, type Standing } from "./CompassItemStanding.js";
import { livePageStillStands } from "../lib/liveClaimRead.js"; import { attendedEvent, isGovernedBySafeReturn, offeredDuring, readSafetyAttention, type Attended, type SafetyAttentionReading } from "./CompassSafetyAttention.js";

/**
 * An audience revision cannot tell us that an author just withdrew a post.
 * Recheck only represented sources, once per table, before serving either
 * cache. A mismatch, partial result or unreadable source requires a rebuild.
 * So does a Buddy, a host or an author who switched the recommendation, or the
 * lift this page gave them, off since, and an operator who switched off a kind,
 * a country or a city (CompassLaunchRegions), and an account that was closed or a
 * place that a moderator withheld since (CompassItemStanding), and a Safe Return
 * session that began since and withholds a row (CompassSafetyAttention), and a release of live claims that ended. `safeReturn`
 * is the state of that session for a caller who has just built the page under it.
 */
export async function currentCompassSources(
  db: SupabaseClient, viewer: string, page: unknown,
  previews: ReadonlyArray<{type: string; data: unknown}> = [],
  excluded: ReadonlySet<string> = new Set(), safeReturn?: SafetyAttentionReading,
): Promise<boolean> {
  type Row = Record<string, any>;
  type Check = (row: Row) => boolean;
  const tables = {
    posts: () => db.from("posts").select(POST_COLUMNS + ",has_video"),
    events: () => db.from("events").select("id,host_id,state,visibility,starts_at,ends_at,title,description,category,city,show_exact_location,location_lat,location_lng,location_name,cover_url,circle_id,trip_id,verified_only,trust_score_min,age_min,age_max"),
    discovery_places: () => db.from("discovery_places").select("id,submitted_by,status,name,city,category,lat,lng,neighborhood,blurb,header_image_url,image_url"),
    hidden_gems: () => db.from("hidden_gems").select("id,submitted_by,status,sensitivity_level,visibility,moderation_status,name,city,canonical_place_id"),
    rent_buddy_profiles: () => db.from("rent_buddy_profiles").select("user_id,status,admin_status,risk_hold,verified,city"),
    buddy_profiles: () => db.from("buddy_profiles").select("user_id,status,verified,display_name,tagline,city,average_rating"),
    notifications: () => db.from("notifications").select("id,user_id,read_at,body,event_type"),
  };
  type Source = keyof typeof tables;
  const checks = new Map<Source,Map<string,Check[]>>();
  function add(table: Source, id: string, test: Check) {
    if (typeof id !== "string" || !id) throw new Error("Missing Compass source");
    const batch = checks.get(table) ?? new Map<string,Check[]>();
    if (!batch.has(id)) batch.set(id,[]);
    batch.get(id)!.push(test);
    checks.set(table,batch);
  }
  const published = (row: Row) => row.visibility === "public" && row.status === "active" && isPostPublished(row);
  const upcoming = (row: Row) => row.visibility === "public" && ["open","full","waitlist"].includes(row.state) &&
    Date.parse(row.starts_at) > Date.now();
  const suggested: About[] = [], lifted: About[] = [], ranked: Array<NamedPlace & Attended> = [], standing: Standing[] = [], ahead: Attended[] = []; let reading = safeReturn;
  const mayStay = async (rows: Attended[]) => !rows.some(isGovernedBySafeReturn) || ((reading ??= await readSafetyAttention(db, viewer)).consulted && offeredDuring(reading, rows, (row) => row).length === rows.length);
  let liveReadAt: string | undefined; function checkPage(value: Row) { liveReadAt ??= value.liveReadAt ?? value.pipelineMeta?.liveConstraints?.readAt;
    for (const section of value.sections) for (const {item} of section.items) {
      ranked.push(item);
      if (item.type !== "hidden_gem") standing.push({ type: item.type, ownerId: item.authorId, communityPlaceId: item.type === "place" ? item.data.id : undefined });
      suggested.push({ type: item.type, personId: item.authorId });
      if (item.activeVisibilityBoost > 0 || item.isFairExposureBoosted) lifted.push({ id: item.id, type: item.type, personId: item.authorId });
      const author = (id: unknown) => (id ?? null) === (item.authorId ?? null);
      const data = item.data;
      switch (item.type) {
        case "post":
          add("posts", item.id, r => published(r) && author(r.author_id) && (r.content ?? "") === item.contentBody &&
            (!item.placeId || (r.canonical_place_id === item.placeId && !postPlaceWithheldFrom(r,viewer))) && !(item.city && postTownWithheldFrom(r,viewer)));
          break;
        case "event":
          add("events", item.id, r => upcoming(r) && author(r.host_id) && r.title === data.title &&
            r.starts_at === data.startsAt && r.ends_at === data.endsAt && r.city === data.city &&
            (r.location_name ?? null) === data.locationName && (r.cover_url ?? null) === data.headerImageUrl &&
            (r.show_exact_location === false ? null : r.location_lat ?? null) === data.lat &&
            (r.show_exact_location === false ? null : r.location_lng ?? null) === data.lng);
          break;
        case "buddy":
          add("rent_buddy_profiles", item.id, r => isLiveOffer(r) && author(r.user_id) && !!r.verified === item.isVerified);
          break;
        case "place":
          add("discovery_places", data.id, r => r.status === "active" && author(r.submitted_by) && r.name === data.name &&
            r.city === data.city && (r.lat ?? null) === data.lat && (r.lng ?? null) === data.lng &&
            (r.blurb ?? null) === data.description && (r.header_image_url ?? r.image_url ?? null) === data.headerImageUrl);
          break;
        case "hidden_gem":
          add("hidden_gems", data.id, r => r.status === "active" && r.sensitivity_level === "public" &&
            author(r.submitted_by) && mayDiscloseGemIdentity(r as any,viewer) && r.name === data.name && r.city === data.city &&
            !!standing.push({ type: item.type, ownerId: r.submitted_by, linkedPlaceId: r.canonical_place_id }));
          break;
        default: throw new Error("Unknown Compass source");
      }
    }
  }
  try {
    if (page) checkPage(page as Row);
    for (const preview of previews) {
      const rows = preview.data as Row[];
      switch (preview.type) {
        case "first_feed_page":
          if (preview.data) checkPage(preview.data as Row);
          break;
        case "city_pulse_preview":
          for (const p of rows) add("posts",p.id,r => published(r) && r.author_id === p.author_id && r.content === p.content);
          break;
        case "top_events":
          for (const e of rows) add("events",e.id,r => upcoming(r) && r.host_id !== null && !excluded.has(r.host_id) && r.title === e.title &&
            r.description === e.description && r.city === e.city && r.starts_at === e.starts_at && !!suggested.push({ type: "event", personId: r.host_id }) && !!standing.push({ type: "event", ownerId: r.host_id }) && !!ahead.push(attendedEvent(r)));
          break;
        case "saved_places":
          for (const p of rows) add("discovery_places",p.id,r => r.submitted_by === viewer &&
            r.name === p.name && r.city === p.city && r.category === p.category);
          break;
        case "top_buddies":
          for (const b of rows) suggested.push({ type: "buddy", personId: b.user_id }), standing.push({ type: "buddy", ownerId: b.user_id }), ahead.push({ type: "buddy" }), add("buddy_profiles",b.user_id,r => r.status === "active" && r.verified === true &&
            r.display_name === b.display_name && r.tagline === b.tagline && r.city === b.city && r.average_rating === b.average_rating);
          break;
        case "notification_preview":
          for (const n of (preview.data as Row).items) add("notifications",n.id,r => r.user_id === viewer &&
            r.read_at === null && r.body === n.body && r.event_type === n.event_type);
          break;
        default: return false;
      }
    }
    if (liveReadAt && !await livePageStillStands(db, liveReadAt)) return false; if (ranked.length > 0) {
      const { flags, ok } = await fetchCompassFlags(db);
      if (!ok || ranked.some((item) => heldBackByOperator(flags, item))) return false;
    }
    if (!await mayStay(ranked)) return false;
    const valid = await Promise.all([...checks].map(async ([table, batch]) => {
      if (batch.size > 100) return false;
      const column = table === "buddy_profiles" || table === "rent_buddy_profiles" ? "user_id" : "id";
      const {data,error} = await tables[table]().in(column,[...batch.keys()]).limit(batch.size);
      if (error || !Array.isArray(data) || data.length !== batch.size) return false; if (table === "posts" && (await filterCurrentPostAuthors(db, viewer, data as unknown as Row[])).length !== data.length) return false; if (table === "buddy_profiles" && (await withoutStoppedOffers(db, data as unknown as Array<{ user_id: string }>)).length !== data.length) return false; if (table === "events" && (await eventsStillOpenTo(db, data as unknown as Array<Row & { id: string; host_id: string }>, viewer))?.length !== data.length) return false;
      const seen = new Set<string>();
      for (const row of table === "posts" ? await withPlaceWords<Row>(db, data as unknown as Row[], viewer) : data as unknown as Row[]) {
        const id = row[column];
        if (seen.has(id) || !batch.get(id)?.every(test => test(row))) return false;
        seen.add(id);
      }
      return true;
    }));
    if (!valid.every(Boolean) || !await mayStay(ahead)) return false;
    const [kept, unlifted, offered] = await Promise.all([
      onlySuggestable(db, viewer, suggested, (one) => one), withoutLift(db, lifted), inGoodStanding(db, viewer, standing, (one) => one),
    ]);
    return kept.length === suggested.length && unlifted.size === 0 && offered.rows.length === standing.length;
  } catch { return false; }
}
