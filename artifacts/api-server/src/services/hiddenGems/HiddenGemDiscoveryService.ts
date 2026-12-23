/**
 * HiddenGemDiscoveryService
 *
 * Ranking, proximity scoring, and vibe-tag matching for gem discovery.
 *
 * Ranking is EVIDENCE / FRESHNESS / RELEVANCE based and is deliberately NOT
 * popularity-first (§16.2). The scoring lives in the pure `scoreGemForRanking`
 * (lib/hiddenGemState) so it can be unit-tested and so a diff shows any change:
 *   evidence(verification) + freshness(updated_at) + vibe + proximity
 *   − overcrowding demotion
 * save_count / visit_count are NOT ranking inputs — the previous
 * saveScore/visitScore terms were the §16.2 popularity-first violation, and a
 * fragile overcrowded gem is now demoted rather than boosted by its saves.
 *
 * Proximity: haversine distance used to sort/filter by lat/lng radius.
 * Box, radius, distance and score all use the point THIS viewer may see
 * (HiddenGemPrivacyGuard.gemPointFor). Protected gems have none for anybody but
 * their owner, so they are never in a nearby result; they stay in the lists that
 * do not ask for a place.
 */
import { countryPatterns } from "../../lib/destinationScope.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { scoreGemForRanking } from "../../lib/hiddenGemState.js";
import { logger as rootLogger } from "../../lib/logger.js";
import { gemPointFor, gemVisibleTo, inNeighborhood, notBlockedGemFilter, readVisibleGems } from "./HiddenGemPrivacyGuard.js"; import { gemReaderId, type GemViewer } from "./gemViewer.js";
import { inRadiusBox, radiusBox, type RadiusBox } from "./radiusBox.js";

const logger = rootLogger.child({ service: "HiddenGemDiscoveryService" });

/**
 * Saves looked at when a nearby list may use the exact point of a
 * reveal_after_save gem: the newest of those the answer can depend on.
 */
const MAX_REVEALED_SAVES = 100;
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

/**
 * The reveal_after_save gems this viewer has saved, which reveals them; of a
 * search by radius those with either point in the box: the exact one brings a gem
 * in, the approximate one would, and must not. Other saves must not use up the limit.
 * An unreadable list reveals nothing: those gems are then placed by their
 * approximate point, as `resolveGemCoords` does with the same failure.
 */
async function savedGemIdsOf(db: SupabaseClient, viewerId: string | null | undefined, box: RadiusBox | null): Promise<Set<string>> {
  if (!viewerId) return new Set();
  let q = db
    .from("hidden_gem_saves")
    .select("gem_id, hidden_gems!inner(id)")
    .eq("user_id", viewerId)
    .eq("hidden_gems.status", "active")
    .eq("hidden_gems.sensitivity_level", "reveal_after_save");
  if (box) q = q.or(`and(${inRadiusBox(box, "latitude", "longitude")}),and(${inRadiusBox(box, "approx_latitude", "approx_longitude")})`, { referencedTable: "hidden_gems" });
  const { data, error } = await q
    .order("saved_at", { ascending: false })
    .limit(MAX_REVEALED_SAVES);
  if (error) {
    logger.warn({ err: error, code: "gem_saves_unreadable" }, "nearby gems: saves unreadable — reveal_after_save gems use their approximate point");
    return new Set();
  }
  return new Set(((data ?? []) as Array<{ gem_id: string }>).map((r) => String(r.gem_id)).filter((id) => SAFE_ID.test(id)));
}

export interface DiscoverGemsOptions {
  /** Who is asking. Absent or null: a signed-out reader, who sees public gems only. */
  viewerId?: string | null;
  /** Who is asking, with the circles read for this request (gemViewer.ts): their "My circle" gems as well. Instead of viewerId. */
  viewer?: GemViewer;
  /** The viewer's block list, both directions (lib/blocks.fetchBlockedSet). The caller refuses when it cannot be read. */
  blockedIds?: ReadonlySet<string>;
  city?: string;
  /** ISO2, opt-in destination scope: matched on the free-text country column. */
  countryCode?: string;
  neighborhood?: string;
  category?: string;
  vibeTags?: string[];
  userLat?: number;
  userLng?: number;
  /** km — used for /nearby endpoint */
  radiusKm?: number;
  layoverSafe?: boolean;
  availableMinutes?: number;
  limit?: number;
  offset?: number;
}

export interface RankedGem {
  gem: any;
  score: number;
  distanceKm: number | null;
}

/**
 * Discover and rank active gems.
 * Proximity filtering applied when userLat/userLng + radiusKm provided.
 * Always excludes hidden/merged/pending gems, gems the viewer may not see
 * (gemVisibleTo) and gems of blocked people.
 */
export async function discoverGems(
  db: SupabaseClient,
  opts: DiscoverGemsOptions = {},
): Promise<RankedGem[]> {
  const reader = opts.viewer ?? opts.viewerId, viewerId = gemReaderId(reader);
  // Proximity path: bound the fetch to a lat/lng box so we don't pull the whole
  // active table and radius-filter in JS. Without this, a global /nearby query
  // fetched up to 300 status-only rows in unspecified order — which could BOTH
  // miss nearby gems (past the unordered cap) and over-fetch far ones. The box
  // is matched against the point the viewer may see, never against a stored
  // exact point they may not: whether a gem falls inside a box the caller chose
  // is that point in another form. So each arm names the sensitivity level it is
  // for, and a gem the viewer may not place matches no arm. The row limit below
  // then counts only rows matched on what the viewer may see.
  const proximityBounded =
    opts.userLat != null && opts.userLng != null && opts.radiusKm != null;
  const box = proximityBounded ? radiusBox(opts.userLat!, opts.userLng!, opts.radiusKm!) : null;
  const savedGemIds = opts.userLat != null && opts.userLng != null ? await savedGemIdsOf(db, viewerId, box) : undefined;

  // `crowd_level` drives the §16.2 overcrowding demotion in
  // lib/hiddenGemState.rankGem and the gem-state derivation in
  // HiddenGemContributionService. It is a real hidden_gems column but was absent
  // from this select, so both read undefined and the demotion — the one rule
  // that stops a small overloaded place being recommended harder — never fired.
  //
  // NOTE: this select list is sent to PostgREST verbatim. Nothing may go inside
  // the template literal except column names and commas; a comment in there
  // becomes part of the column list and fails the whole query.
  // One read for almost everybody; more for a viewer in very many circles (readVisibleGems).
  const { data, error } = await readVisibleGems(reader, (visible) => {
    let q = db
      .from("hidden_gems")
      .select(`
        id, name, category, city, country, neighborhood,
        description, latitude, longitude, approx_latitude, approx_longitude,
        vibe_tags, price_range, safety_notes, best_time_to_go, local_etiquette,
        layover_safe, minimum_layover_minutes,
        sensitivity_level, visibility, verification_level, status,
        crowd_level,
        submitted_by, guide_verified_by,
        save_count, visit_count, report_count,
        image_url, canonical_place_id, source_type, moderation_status,
        created_at, updated_at
      `)
      .eq("status", "active");
    q = visible(q);
    const notBlocked = notBlockedGemFilter(opts.blockedIds);
    if (notBlocked) q = q.or(notBlocked);

    if (box) {
      const exact = inRadiusBox(box, "latitude", "longitude");
      const approx = inRadiusBox(box, "approx_latitude", "approx_longitude");
      // The arms of gemPointFor, in the same order.
      const arms = [
        `and(sensitivity_level.eq.public,${exact})`,
        `and(sensitivity_level.eq.public,latitude.is.null,${approx})`,
        `and(sensitivity_level.in.(approximate,reveal_after_save,reveal_after_acceptance),${approx})`,
      ];
      if (viewerId && SAFE_ID.test(viewerId)) {
        arms.push(`and(submitted_by.eq.${viewerId},${exact})`);
        arms.push(`and(submitted_by.eq.${viewerId},latitude.is.null,${approx})`);
      }
      if (savedGemIds?.size) {
        arms.push(`and(sensitivity_level.eq.reveal_after_save,id.in.(${[...savedGemIds].join(",")}),${exact})`);
      }
      q = q.or(arms.join(","));
    }

    q = q.limit(Math.min((opts.limit ?? 60) * 3, 300)); // over-fetch for client-side ranking

    if (opts.city)     q = q.ilike("city", opts.city);
    if (opts.countryCode) q = q.or(`country.ilike.${countryPatterns(opts.countryCode).join(",country.ilike.")}`);
    if (opts.neighborhood) q = inNeighborhood(q, opts.neighborhood, viewerId);
    if (opts.category) q = q.eq("category", opts.category);
    if (opts.layoverSafe) {
      q = q.eq("layover_safe", true);
      if (opts.availableMinutes) q = q.lte("minimum_layover_minutes", opts.availableMinutes);
    }
    return q;
  });
  if (error) throw error;

  // The query narrowed; this refuses. A filter in a query string is lost
  // silently by a later edit, and the block list is not always in the query.
  const gems = (data ?? []).filter(
    (gem) => gemVisibleTo(gem, reader) && !(gem.submitted_by && opts.blockedIds?.has(gem.submitted_by)),
  );
  const vibeTags = opts.vibeTags ?? [];

  // Score + optional proximity filter. One clock for all of them: gems that are
  // the same in every respect must not differ by the millisecond between two scores.
  const nowMs = Date.now();
  let ranked: RankedGem[] = gems.map((gem) => {
    const point = gemPointFor(gem, viewerId, savedGemIds);
    const { score, distanceKm } = scoreGemForRanking(gem, { vibeTags, userLat: opts.userLat, userLng: opts.userLng, point, nowMs });
    return { gem, score, distanceKm };
  });

  if (proximityBounded) {
    // No distance means no point this viewer may see: not a nearby result.
    ranked = ranked.filter((r) => r.distanceKm != null && r.distanceKm <= opts.radiusKm!);
  }

  // Sort descending by score
  ranked.sort((a, b) => b.score - a.score);

  const start = opts.offset ?? 0;
  return ranked.slice(start, start + (opts.limit ?? 40));
}

/**
 * Find gems near a lat/lng point within radiusKm.
 * Only gems with a point this viewer may see are returned: a protected gem is
 * near nobody but its owner, and a gem without an approximate point is near
 * nobody who may see only that one.
 */
export async function findNearbyGems(
  db: SupabaseClient,
  lat: number,
  lng: number,
  radiusKm: number,
  opts: Pick<DiscoverGemsOptions, "city" | "category" | "limit" | "viewerId" | "viewer" | "blockedIds"> = {},
): Promise<RankedGem[]> {
  return discoverGems(db, {
    ...opts,
    userLat: lat,
    userLng: lng,
    radiusKm,
    limit: opts.limit ?? 30,
  });
}

/**
 * Get recommended gems for a user based on their visit/save history.
 * Simple collaborative filter: find vibe tags the user likes, rank accordingly.
 */
export async function getPersonalisedRecommendations(
  db: SupabaseClient,
  userId: string,
  city?: string,
  limit = 20,
): Promise<RankedGem[]> {
  // Collect user's vibe-tag preferences from saved/visited gems
  const { data: savedRows, error: savedErr } = await db
    .from("hidden_gem_saves")
    .select("gem_id, hidden_gems(vibe_tags)")
    .eq("user_id", userId)
    .limit(30);
  if (savedErr) logger.warn({ err: savedErr, userId }, "getPersonalisedRecommendations: saves unreadable — ranking without vibe tags");

  const preferredTags = new Set<string>();
  for (const r of savedRows ?? []) {
    const tags = (r as any).hidden_gems?.vibe_tags ?? [];
    for (const t of tags) preferredTags.add(t);
  }

  return discoverGems(db, {
    viewerId: userId,
    city,
    vibeTags: Array.from(preferredTags),
    limit,
  });
}
