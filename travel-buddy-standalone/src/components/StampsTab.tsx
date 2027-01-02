/**
 * StampsTab — composes the passport's pills, stamp grid and showcase,
 * and StampDetailModal. Fetches live stamp data from the API and
 * falls back to legacy PassportStamp[] prop when the fetch hasn't
 * returned yet (first paint).
 */
import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { useRouter } from 'expo-router';
import { ArrowRight, MapPin } from 'lucide-react-native';
import type { PassportStamp } from '../types/models.ts';
import {
  getMyPassportStamps, getUserStampsByUsername, getPassportStats,
  type PassportStampNew, type PassportStats,
} from '../services/passportStamps.ts';
import { getMyProgress } from '../services/stamps.ts';
import type { StampProgress } from '../services/stamps.ts';
import { useBlockedIds } from '../context/BlockedIdsContext.tsx';
import type { StampCategory } from './stamps/StampCategoryFilter.tsx';
import { PassportStampGrid } from './passport/PassportStampGrid.tsx';
import { PassportStampShowcase, PassportStampShowcaseInvite } from './passport/PassportStampShowcase.tsx';
import { PassportPills } from './passport/PassportPills.tsx';
import { toLegacy } from './stamps/StampCard.tsx';
import { PassportStampFace } from './passport/PassportStampFace.tsx';
import { normalizeRarity, RARITY_LABEL } from '../lib/stampRarity.ts';
import { StampDetailModal } from './stamps/StampDetailModal.tsx';
import { StampShowcaseCurationSheet } from './stamps/StampShowcaseCurationSheet.tsx';
import { getMyShowcase } from '../services/stampShowcase.ts';
import type { ShowcaseStamp } from '../services/stampShowcase.ts';
import { brand, corner, displayText, TILT_DEG, voice } from '../theme/brand.ts';
import { PassportSecurityPattern } from './passport/PassportSecurityPattern.tsx';
import { TicketTear } from './ui/Ticket.tsx';
import { useFeatureFlags } from '../context/FeatureFlagsContext.tsx'; import { errorCopy } from '../lib/errorCopy.ts';

/** Client-side category filter — maps filter pills to actual DB category values.
 *
 * DB stamp_definitions.category values: 'trip', 'location', 'community',
 * 'event', 'safety', 'trust', 'special', 'rent_buddy'.
 *
 * Filter pill values: 'location', 'trips', 'events', 'social', 'safety',
 * 'rent_buddy'. Note the plural/singular mismatch and 'social' vs 'community'.
 */
/** The kinds a collection can be narrowed to. The first shows them all. */
const CATEGORIES: readonly { key: StampCategory; label: string }[] = [
  { key: '', label: 'All' },
  { key: 'location', label: 'Location' },
  { key: 'trips', label: 'Trips' },
  { key: 'events', label: 'Events' },
  { key: 'social', label: 'Social' },
  { key: 'safety', label: 'Safety' },
  { key: 'rent_buddy', label: 'Rent a Buddy' },
  { key: 'special', label: 'Special' },
];

function matchesCategory(stamp: PassportStampNew, cat: StampCategory): boolean {
  if (!cat) return true;
  const definitionCat = stamp.definition?.category ?? '';
  const sType = stamp.stampType;

  if (cat === 'location') {
    return (
      // stamp_type values: 'location' (v2) or legacy 'city'/'neighborhood'/'check_in'
      //
      // TWO DIFFERENT §12 TYPES ARE BOTH ROUTED HERE, AND THEY ARE NOT THE SAME
      // STAMP. Both belong under the Location pill; neither is an alias of the
      // other, so both must be listed explicitly:
      //   • 'place_contributor' — the CONTRIBUTOR type. A v2 catalog credential
      //     earned from a POST COUNT at a place (10/50/100), provenance
      //     contribution_earned. Awarded at a specific place, hence Location.
      //   • 'place'            — the PLACE type. A v1 PRESENCE stamp carrying
      //     place_id, same family as 'city'/'neighborhood'.
      // Without 'place' listed, a Place stamp renders under All but vanishes
      // under the Location pill — visible, filtered out, and hard to attribute.
      //
      // NOTE: 'place' has no producer yet. The vocabulary migration that makes
      // it storable (api-server 2880_passport_stamps_place_vocabulary.sql) is
      // STAGED and applied to nothing, and what EARNS a Place stamp is an open
      // owner decision (D-STAMP). This label is therefore inert today and is
      // here so the client does not have to change when the producer lands.
      ['location', 'city', 'neighborhood', 'check_in', 'place_contributor', 'place'].includes(sType) ||
      definitionCat === 'location'
    );
  }
  if (cat === 'trips') {
    return (
      // stamp_type values: 'trip' (v2) or legacy 'trip_crew'/'plan'
      ['trip', 'trip_crew', 'plan'].includes(sType) ||
      // DB category stores 'trip' (singular); also accept 'trips' for forward compat
      definitionCat === 'trip' || definitionCat === 'trips'
    );
  }
  if (cat === 'events') {
    // stamp_type: 'event'; DB category: 'event' (singular)
    return sType === 'event' || definitionCat === 'event' || definitionCat === 'events';
  }
  if (cat === 'social') {
    // stamp_type: 'social'; DB category: 'community' — also accept legacy 'social'
    return (
      sType === 'social' ||
      definitionCat === 'community' || definitionCat === 'social'
    );
  }
  if (cat === 'safety') {
    // stamp_type: 'safety' (v2) or legacy 'safe_return'
    // 'trust' stamps (verified_traveler) are verification/safety-adjacent
    return (
      sType === 'safety' || sType === 'safe_return' ||
      definitionCat === 'safety' || definitionCat === 'trust'
    );
  }
  if (cat === 'special') return definitionCat === 'special' || sType === 'special';
  if (cat === 'rent_buddy') {
    // stamp_type: 'rent_buddy' (v2) or legacy 'host'
    return (
      sType === 'rent_buddy' || sType === 'host' ||
      definitionCat === 'rent_buddy'
    );
  }
  return true;
}

interface StampsTabProps {
  stamps?: PassportStamp[];
  viewingUsername?: string;
  /** UUID of the profile being viewed — used for block detection. */
  viewingUserId?: string;
  isOwner?: boolean;
  /**
   * Ref filled with the tab's load-more function so the parent scroll view
   * (which owns the scroll events) can trigger the next stamps page when the
   * user nears the bottom. Guards itself: in-flight and total-sentinel checks.
   */
  loadMoreRef?: React.MutableRefObject<(() => void) | null>;
  /**
   * Externally-owned stamp data (owner passport screen): when provided, the
   * tab renders this list instead of fetching its own — the parent hook
   * (usePassport) is the single stamps pipeline. `loadMoreRef` is then bound
   * to `onLoadMore` so the parent scroll view pages the shared pipeline.
   */
  data?: PassportStampNew[];
  /** Server-reported total for `data` (pagination sentinel / header count). */
  dataTotal?: number;
  /** True while the parent pipeline is fetching the next page. */
  dataLoadingMore?: boolean;
  dataLoading?: boolean;
  dataError?: 'initial' | 'more' | null;
  /** Parent pipeline's load-more (guards itself: in-flight + total sentinel). */
  onLoadMore?: () => void;
  /** Propagate a stamp edit (e.g. visibility change) back to the parent store. */
  onStampUpdated?: (updated: PassportStampNew) => void;
  /** Retry handler for the external pipeline (grid error state). */
  onRetry?: () => void;
}

export function StampsTab(props: StampsTabProps) {
  const { blockedIds, blockerIds } = useBlockedIds();
  const { viewingUserId, viewingUsername, isOwner, data } = props;
  if (viewingUserId && (blockedIds.has(viewingUserId) || blockerIds.has(viewingUserId))) return null;

  // Retire the collection, its pending reads and any open detail together.
  // A returning profile must load again, even if the handle is unchanged.
  const scope = JSON.stringify([viewingUserId, viewingUsername, !!isOwner, data !== undefined]);
  return <StampCollection key={scope} {...props} />;
}

function StampCollection({
  viewingUsername, isOwner = false, loadMoreRef,
  data, dataTotal, dataLoadingMore, dataLoading, dataError, onLoadMore, onStampUpdated, onRetry,
}: StampsTabProps) {
  // External mode: parent owns fetching/pagination; this tab is render-only.
  const external = data !== undefined;
  const router = useRouter();
  const { isEnabled: isFlagEnabled } = useFeatureFlags();
  const [allStamps, setAllStamps]     = useState<PassportStampNew[]>([]);
  const [loading, setLoading]         = useState(true);
  const [error, setError]             = useState<string | null>(null);
  const [category, setCategory]       = useState<StampCategory>('');
  const [selectedId, setSelectedId]   = useState<string | null>(null);
  const [progress, setProgress]       = useState<StampProgress | null>(null);
  const [stats, setStats] = useState<PassportStats | null | undefined>(undefined);
  const milestones = Array.isArray(stats?.milestones) ? stats.milestones : [];
  const earned = !stats?.stampsEarnedUnavailable && typeof stats?.stampsEarned === 'number' &&
    Number.isSafeInteger(stats.stampsEarned) && stats.stampsEarned >= 0 ? stats.stampsEarned : null;
  const breakdown = earned !== null && typeof stats?.passportAwards === 'number' &&
    Number.isSafeInteger(stats.passportAwards) && stats.passportAwards >= 0 &&
    typeof stats.postStampsReceived === 'number' && Number.isSafeInteger(stats.postStampsReceived) &&
    stats.postStampsReceived >= 0 && stats.passportAwards + stats.postStampsReceived === earned
    ? { passport: stats.passportAwards, posts: stats.postStampsReceived } : null;
  // Showcase: null = feature flag off (no UI change), [] = flag on but empty,
  // items = flag on with curated stamps.
  const [showcase, setShowcase]       = useState<ShowcaseStamp[] | null>(null);
  const [showCuration, setShowCuration] = useState(false);
  // Pagination (owner view only — the public profile endpoint is unpaginated).
  const [serverTotal, setServerTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const allStampsRef   = React.useRef<PassportStampNew[]>([]);
  const serverTotalRef = React.useRef(0);
  const loadingMoreRef = React.useRef(false);
  const endMeasured = React.useRef(false);

  const load = useCallback(async () => {
    if (external) return; // parent pipeline owns the data
    setLoading(true);
    setError(null);
    const res = viewingUsername
      ? await getUserStampsByUsername(viewingUsername)
      : await getMyPassportStamps();
    setLoading(false);
    if (res.ok) {
      setAllStamps(res.data);
      allStampsRef.current = res.data;
      const total = !viewingUsername && typeof (res as any).total === 'number'
        ? (res as any).total
        : res.data.length;
      serverTotalRef.current = total;
      setServerTotal(total);
    } else {
      setError(errorCopy(res.message, viewingUsername ? 'These stamps could not be loaded. Please try again.' : 'Your stamps could not be loaded. Please try again.'));
    }
  }, [viewingUsername, external]);

  // Fetch the next page of stamps (owner view). Sentinel: server-reported
  // total — when allStamps.length === total there is nothing left to fetch.
  const loadMore = useCallback(() => {
    if (viewingUsername) return; // public endpoint is unpaginated
    if (loadingMoreRef.current) return;
    if (allStampsRef.current.length >= serverTotalRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    getMyPassportStamps({ offset: allStampsRef.current.length })
      .then((res) => {
        if (res.ok) {
          if (res.data.length > 0) {
            allStampsRef.current = [...allStampsRef.current, ...res.data];
            setAllStamps(allStampsRef.current);
          }
          if (typeof res.total === 'number') {
            serverTotalRef.current = res.total;
            setServerTotal(res.total);
          }
          if (res.data.length === 0) {
            // Defensive: an empty page means the server has no more rows —
            // clamp the sentinel so we never loop.
            serverTotalRef.current = allStampsRef.current.length;
            setServerTotal(allStampsRef.current.length);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      });
  }, [viewingUsername]);

  const handleStampUpdated = useCallback((updated: PassportStampNew) => {
    if (external) {
      onStampUpdated?.(updated);
    } else {
      setAllStamps((prev) => {
        const next = prev.map((s) => s.id === updated.id ? updated : s);
        allStampsRef.current = next;
        return next;
      });
    }
  }, [external, onStampUpdated]);

  useEffect(() => {
    load();
  }, [load]);

  // Expose loadMore to the parent scroll container. In external mode this is
  // the parent pipeline's own load-more, so scrolling triggers exactly one
  // paged request per page (single fetch pipeline).
  useEffect(() => {
    if (!loadMoreRef || viewingUsername) return;
    // After a failed page, scrolling must not trigger a retry loop.
    if (external && (dataError || dataLoading || dataLoadingMore || data.length >= (dataTotal ?? 0))) return;
    const next = external ? onLoadMore : loadMore;
    loadMoreRef.current = next ? () => { if (endMeasured.current) next(); } : null;
    return () => { loadMoreRef.current = null; };
  }, [loadMoreRef, loadMore, external, onLoadMore, viewingUsername, dataError, dataLoading, dataLoadingMore, data, dataTotal]);

  // Pages and profile stats count different things. A refresh retires the
  // previous requests, while fetching another page doesn't restart them.
  const refreshing = external ? !!dataLoading : loading;
  useEffect(() => {
    if (!isOwner || viewingUsername || refreshing) return;
    let current = true;
    setProgress(null);
    setStats(undefined);
    void getMyProgress().then((res) => {
      if (current && res.ok) setProgress(res.data);
    }).catch(() => {});
    void getPassportStats().then((res) => {
      if (current) setStats(res.ok ? res.data : null);
    }).catch(() => { if (current) setStats(null); });
    return () => { current = false; };
  }, [isOwner, viewingUsername, refreshing]);

  // Fetch showcase on mount for the owner's own passport only.
  // external mode is intentionally NOT excluded — the main passport tab mounts
  // StampsTab with data={stampsNew} (external=true) and still needs showcase.
  useEffect(() => {
    if (!isOwner || viewingUsername) return;
    getMyShowcase().then((result) => { setShowcase(result); }).catch(() => {});
  }, [isOwner, viewingUsername]);

  // Effective values — external mode reads the parent-owned pipeline.
  const effStamps      = external ? data! : allStamps;
  const effLoading     = external ? !!dataLoading : loading;
  const effError       = external ? (dataError === 'initial' ? 'Could not load stamps.' : null) : error;
  const effLoadingMore = external ? !!dataLoadingMore : loadingMore;
  const effTotal       = external ? Math.max(dataTotal ?? 0, data!.length) : serverTotal;

  // A detail follows the same audience rules as the grid, including after
  // edits or withdrawal. The owner's showcase can span multiple categories.
  const available = viewingUsername
    ? effStamps.filter((s) => !s.isRevoked && s.visibility !== 'private')
    : effStamps;
  const selected = selectedId === null ? null : available.find((s) => s.id === selectedId) ?? null;
  useEffect(() => {
    if (selectedId !== null && !selected) setSelectedId(null);
  }, [selectedId, selected]);
  const displayed = available.filter((s) => matchesCategory(s, category));

  // Featured: the most recently earned stamp in the current view, shown as a
  // full-width card above the grid (and excluded from the grid below).
  const featured = displayed.reduce<PassportStampNew | null>((best, stamp) =>
    !stamp.isRevoked && (!best || stamp.earnedAt > best.earnedAt) ? stamp : best, null);
  // Only drop the featured stamp from the grid when there's at least one other
  // match to show in its place — otherwise a category with exactly one stamp
  // (which becomes MOST RECENT) would empty the grid entirely and wrongly
  // render "No stamps in this category" despite MOST RECENT proving one exists.
  const gridStamps = (featured && displayed.length > 1) ? displayed.filter((s) => s.id !== featured.id) : displayed;

  const totalCount = viewingUsername
    ? available.length
    : Math.max(effTotal, effStamps.length);

  const emptyTitle = category
    ? 'No stamps in this category'
    : viewingUsername
      ? 'No public stamps yet.'
      : 'No stamps yet';

  const emptySub = category
    ? 'Try a different category above.'
    : viewingUsername
      ? `@${viewingUsername} hasn't earned any public stamps yet.`
      : 'Start traveling, joining events, and posting postcards to earn stamps.';

  return (
    <View>
      {/* The count on ink, and below the tear the stamp that is nearest */}
      <View style={styles.header}>
        {isOwner && !viewingUsername && !effLoading && (
          <View style={styles.earned}>
            <PassportSecurityPattern color="#3C3C43" size={330} />
            <View style={styles.earnedInside}>
              <Text testID="stamps-earned-total" style={[styles.earnedValue, earned === null && styles.earnedUnknown]} maxFontSizeMultiplier={1.3}>
                {earned?.toLocaleString() ?? (stats === undefined ? '…' : 'Not known')}
              </Text>
              <Text style={styles.earnedLabel}>Stamps Earned</Text>
              <Text style={styles.earnedSub}>
                {stats === undefined ? 'Loading your lifetime total…' : breakdown
                  ? `${breakdown.passport.toLocaleString()} in your Passport · ${breakdown.posts.toLocaleString()} received on posts`
                  : earned === null ? 'Your lifetime total is unavailable.' : 'Includes Passport awards and stamps received on posts.'}
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Explore stamp collections"
                style={({ pressed }) => [styles.collectionsLink, pressed && styles.pressed]} onPress={() => router.push('/stamp-collections' as never)}>
                <Text style={styles.collectionsText}>Explore collections</Text>
                <ArrowRight size={19} strokeWidth={2.4} color={brand.ink} />
              </Pressable>
            </View>
            {milestones.length > 0 ? (
              <>
                <TicketTear ground={brand.paper} line="#5A5A62" />
                <View style={styles.milestones}>
                  <Text style={styles.milestonesHeading} accessibilityRole="header">Milestones</Text>
                  {milestones
                    .slice()
                    .sort((a, b) => a.level - b.level)
                    .map((m) => {
                      const label = m.level >= 10000 ? '10K stamps' : m.level >= 1000 ? '1K stamps' : `${m.level} stamps`;
                      const date = new Date(m.celebratedAt).toLocaleDateString(undefined, {
                        month: 'short', day: 'numeric', year: 'numeric',
                      });
                      return (
                        <View key={m.level} style={styles.milestoneRow}>
                          <Text style={styles.milestoneLabel}>{label}</Text>
                          <Text style={styles.milestoneDate}>{date}</Text>
                        </View>
                      );
                    })}
                </View>
              </>
            ) : null}
          </View>
        )}
        {effLoading && effStamps.length === 0 ? (
          <ActivityIndicator size="small" color={brand.ink} />
        ) : null}

        {isOwner && progress?.nextStamp && (
          <View style={styles.next}>
            <Text style={styles.nextTitle}>Next up: {progress.nextStamp.name}</Text>
            {progress.nextStamp.description ? <Text style={styles.nextSub}>{progress.nextStamp.description}</Text> : null}
            <View style={styles.progressTrack} accessible accessibilityRole="progressbar"
              accessibilityLabel={progress.nextStamp.name}
              accessibilityValue={{ min: 0, max: progress.nextStamp.target, now: progress.nextStamp.count }}>
              <View
                style={[
                  styles.progressFill,
                  { width: `${Math.min(100, progress.nextStamp.progressPct)}%` as any },
                ]}
              />
            </View>
            <View style={styles.progressWords}>
              <Text style={styles.nextCount}>
                {progress.nextStamp.count} of {progress.nextStamp.target} · {progress.nextStamp.target - progress.nextStamp.count} to go
              </Text>
              <Text style={styles.nextCount}>{Math.round(progress.nextStamp.progressPct)}%</Text>
            </View>
          </View>
        )}
      </View>

      {(!effLoading || effStamps.length > 0) && !effError && (
        <View style={styles.collectionHead}>
          <Text style={styles.collectionTitle} accessibilityRole="header">{viewingUsername ? 'Visible Passport stamps' : 'Passport collection'}</Text>
          <Text style={styles.count}>{totalCount} {totalCount === 1 ? 'stamp' : 'stamps'}</Text>
        </View>
      )}
      {!viewingUsername && effStamps.some(s => s.isRevoked) && (
        <Text style={styles.revokedNote}>Revoked stamps stay in your collection and are excluded from Stamps Earned.</Text>
      )}

      {/* Category filter strip (shown for both views so public profiles can browse) */}
      <View style={styles.filter}><PassportPills options={CATEGORIES} selected={category} onSelect={setCategory} /></View>

      {/* Showcase: curated stamps — only shown to the owner when:
          (a) stamp_showcase_enabled client flag is on, AND
          (b) server returned data (showcase !== null). */}
      {isFlagEnabled('stamp_showcase_enabled') && isOwner && !viewingUsername && showcase !== null && (
        showcase.length > 0 ? (
          <PassportStampShowcase
            items={showcase}
            onPress={(item) => setSelectedId(item.userStampId)}
            onEdit={() => setShowCuration(true)}
          />
        ) : (
          <PassportStampShowcaseInvite onEdit={() => setShowCuration(true)} />
        )
      )}

      {/* Featured: most recent stamp (1x on top of the grid) */}
      {featured ? (() => {
        const legacy = toLegacy(featured);
        const rarity = normalizeRarity(featured.definition?.rarity);
        const location = [featured.city, featured.country].filter(Boolean).join(', ');
        // place_contributor stamps tap through to the Living Destination Page;
        // all other stamps open the detail modal.  The place ID lives on the
        // top-level placeId field of PassportStampNew — not in metadata.
        const isPlaceContributor = featured.stampType === 'place_contributor';
        const placeContributorId = isPlaceContributor ? (featured.placeId ?? undefined) : undefined;
        // Use titleOverride as the place name hint when set, otherwise fall back
        // to the city field which the award worker stamps at earn time.
        const placeContributorName = isPlaceContributor
          ? (featured.titleOverride ?? featured.city ?? undefined)
          : undefined;
        return (
          <Pressable
            style={({ pressed }) => [styles.featured, pressed && styles.pressed]}
            onPress={() => {
              if (isPlaceContributor && placeContributorId) {
                router.push(`/place/${placeContributorId}` as any);
              } else {
                setSelectedId(featured.id);
              }
            }}
            accessibilityRole="button"
            accessibilityLabel={`Most recent stamp: ${legacy.label}`} accessibilityValue={{ text: [placeContributorName ?? location, new Date(featured.earnedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }), rarity !== 'common' && RARITY_LABEL[rarity]].filter(Boolean).join(', ') }}
          >
            <View style={styles.featuredStamp}>
              <PassportStampFace
                isOwner={isOwner}
                activeArtworkUrl={featured.activeArtworkUrl}
                thumbnailUrl={featured.thumbnailUrl}
                stamp={legacy}
                size={128}
              />
            </View>
            <View style={styles.featuredInfo}>
              <Text style={styles.featuredKicker}>Most recent</Text>
              <Text style={styles.featuredName} numberOfLines={3}>{legacy.label}</Text>
              {isPlaceContributor && placeContributorName ? (
                <View style={styles.featuredPlace}>
                  <MapPin size={15} strokeWidth={2.3} color={brand.ink} />
                  <Text style={styles.featuredMeta} numberOfLines={2}>{placeContributorName}</Text>
                </View>
              ) : location ? (
                <Text style={styles.featuredMeta} numberOfLines={2}>{location}</Text>
              ) : null}
              <Text style={styles.featuredMeta}>
                {new Date(featured.earnedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
              </Text>
              {rarity !== 'common' ? <Text style={[styles.featuredMeta, styles.featuredRarity]}>{RARITY_LABEL[rarity]}</Text> : null}
            </View>
          </Pressable>
        );
      })() : null}

      {/* Stamp grid — place_contributor stamps navigate directly to the place
          page; all other stamps open the detail modal. */}
      <PassportStampGrid
        stamps={gridStamps}
        endMeasured={loadMoreRef ? endMeasured : undefined}
        loading={effLoading}
        error={effError}
        isOwner={isOwner}
        onRetry={external ? (onRetry ?? (() => {})) : load}
        onStampPress={(s) => {
          const pid = s.stampType === 'place_contributor' ? (s.placeId ?? undefined) : undefined;
          if (pid) {
            router.push(`/place/${pid}` as any);
          } else {
            setSelectedId(s.id);
          }
        }}
        emptyTitle={emptyTitle}
        emptySub={emptySub}
      />

      {/* Next-page loading indicator (infinite scroll) */}
      {effLoadingMore && (
        <View style={styles.loadingMore} testID="stamps-loading-more">
          <ActivityIndicator size="small" color={brand.ink} />
        </View>
      )}

      {/* A short filtered collection may have no scroll range. */}
      {external && isOwner && !viewingUsername && onLoadMore && !effLoading && !effLoadingMore &&
        !effError && effStamps.length < effTotal && (
          <Pressable accessibilityRole="button" onPress={onLoadMore} style={({ pressed }) => [styles.more, pressed && styles.pressed]}>
            <Text style={styles.moreText}>
              {dataError === 'more' ? 'Retry loading more stamps' : 'Load more stamps'}
            </Text>
          </Pressable>
        )}

      {/* Detail modal */}
      <StampDetailModal
        stamp={selected}
        isOwner={isOwner}
        visible={selected !== null}
        onClose={() => setSelectedId(null)}
        onStampUpdated={handleStampUpdated}
        username={viewingUsername ?? null}
      />

      {/* Showcase curation sheet (owner only, when feature flag is on) */}
      {isFlagEnabled('stamp_showcase_enabled') && isOwner && !viewingUsername && showcase !== null && (
        <StampShowcaseCurationSheet
          visible={showCuration}
          stamps={effStamps}
          currentIds={showcase.map((s) => s.userStampId)}
          onClose={() => setShowCuration(false)}
          onSaved={(orderedIds) => {
            // Optimistic update: rebuild a ShowcaseStamp[] from the local stamps list.
            const updatedShowcase: ShowcaseStamp[] = orderedIds
              .map((id, idx) => {
                const prev = showcase.find((s) => s.userStampId === id);
                if (prev) return { ...prev, rank: idx + 1 };
                const stamp = effStamps.find((s) => s.id === id);
                if (!stamp) return null;
                return {
                  userStampId: id,
                  rank: idx + 1,
                  earnedAt: stamp.earnedAt,
                  city: stamp.city,
                  country: stamp.country,
                  titleOverride: stamp.titleOverride ?? null,
                  definition: stamp.definition
                    ? {
                        slug: stamp.definition.slug,
                        name: stamp.definition.name,
                        rarity: stamp.definition.rarity,
                        stampType: stamp.definition.stampType,
                        category: stamp.definition.category ?? '',
                        artworkUrl: stamp.activeArtworkUrl ?? null,
                      }
                    : null,
                } satisfies ShowcaseStamp;
              })
              .filter((x): x is ShowcaseStamp => x !== null);
            setShowcase(updatedShowcase);
            setShowCuration(false);
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  header: { paddingHorizontal: 16, gap: 14, minHeight: 24, justifyContent: 'center' },

  earned: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  earnedInside: { padding: 22 },
  earnedValue: { ...displayText(76), color: brand.orange },
  earnedUnknown: { ...displayText(40), color: brand.paper },
  earnedLabel: { ...voice.section, color: brand.paper },
  earnedSub: { fontSize: 15.5, lineHeight: 21, fontWeight: '500', letterSpacing: -0.25, color: brand.onInk, marginTop: 4 },
  collectionsLink: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, alignSelf: 'flex-start',
    minHeight: 50, marginTop: 18, paddingHorizontal: 22, paddingVertical: 12, borderRadius: 25, backgroundColor: brand.paper,
  },
  collectionsText: { ...voice.button, color: brand.ink, flexShrink: 1 },

  milestones: { paddingHorizontal: 22, paddingBottom: 20 },
  milestonesHeading: { ...voice.card, color: brand.paper, marginBottom: 6 },
  milestoneRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12, paddingVertical: 6 },
  milestoneLabel: { ...voice.button, color: brand.accent },
  milestoneDate: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.onInk },

  next: { borderRadius: corner.tile, backgroundColor: brand.tint, padding: 20 },
  nextTitle: { ...voice.card, color: brand.ink },
  nextSub: { fontSize: 15.5, lineHeight: 21, letterSpacing: -0.25, color: brand.ink, marginTop: 3 },
  progressTrack: { height: 12, borderRadius: 6, overflow: 'hidden', backgroundColor: brand.paper, marginTop: 14 },
  progressFill: { height: 12, borderRadius: 6, backgroundColor: brand.orange },
  progressWords: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12, marginTop: 8 },
  nextCount: { ...voice.button, fontSize: 15, color: brand.ink, fontVariant: ['tabular-nums'] },

  collectionHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12, paddingHorizontal: 20, marginTop: 30, marginBottom: 14 },
  collectionTitle: { ...voice.section, color: brand.ink, flexShrink: 1 },
  count: { ...voice.button, fontSize: 15, color: brand.secondary },
  filter: { marginBottom: 14 },
  revokedNote: { fontSize: 14.5, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary, marginHorizontal: 20, marginTop: -6, marginBottom: 14 },
  loadingMore: { paddingVertical: 16, alignItems: 'center' },
  more: { alignItems: 'center', justifyContent: 'center', minHeight: 54, marginHorizontal: 16, marginTop: 8, paddingHorizontal: 22, paddingVertical: 12, borderRadius: 27, backgroundColor: brand.ink },
  moreText: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.paper },

  // The newest stamp is still wet: large, and struck at the angle of the hand
  featured: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 18, rowGap: 14,
    marginHorizontal: 16, marginTop: 12, marginBottom: 8, padding: 20, borderRadius: corner.card, backgroundColor: brand.soft,
  },
  featuredStamp: { transform: [{ rotate: TILT_DEG }] },
  featuredInfo: { flexGrow: 1, flexShrink: 1, flexBasis: 128, gap: 3 },
  featuredKicker: { ...voice.button, fontSize: 15, color: brand.secondary },
  featuredName: { ...voice.section, color: brand.ink },
  featuredPlace: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  featuredMeta: { fontSize: 15, lineHeight: 20, fontWeight: '500', letterSpacing: -0.25, color: brand.ink, flexShrink: 1 },
  featuredRarity: { fontWeight: '800' },
});
