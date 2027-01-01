/**
 * WallFeed — the vertical social feed itself (Wall spec §7/§28/§32).
 *
 * A plain, scrollable list of one social object at a time (spec §35). It owns:
 *   - pagination (onEndReached → loadMore), append-only so page 1 never
 *     reshuffles (the cursor stability lives in useWallFeed);
 *   - pull-to-refresh (new rank session);
 *   - impression analytics via viewability (ids only — spec §32);
 *   - the end states (caught-up / safe empty).
 *
 * If everything intelligent is stripped away, THIS still works as social media
 * (spec §40 non-negotiable #1 and #7): the list renders whatever projections
 * arrived, in order, and never depends on the live strip or context threads.
 */

import React from 'react';
import {
  View,
  Text,
  FlatList,
  ActivityIndicator,
  RefreshControl,
  StyleSheet,
  type ViewToken,
} from 'react-native';
import { color, space, radius } from '../../../theme/tokens.ts'; import { brand } from '../../../theme/brand.ts';
import { ShimmerBox } from '../../../components/ui/ShimmerBox.tsx';
import { WallObjectRenderer } from './WallObjectRenderer.tsx';
import { CaughtUpState } from './CaughtUpState.tsx';
import { fromFeedback, isHiddenCard, useHiddenChoices } from '../../../services/hiddenChoices.ts'; import { NotInterestedControl } from './objects/wallItemShared.tsx';
import { WallItemVisibilityProvider } from '../hooks/useWallItemVisibility.tsx';
import { trackCaughtUp, trackImpression } from '../services/wallAnalytics.ts';
import { formatCacheAge } from '../services/wallPrefetch.ts';
import type { WallMode, WallProjection } from '../types/wallProjection.ts';

const VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 55 };
const EMPTY_VISIBLE: ReadonlySet<string> = new Set();
const NO_FAILED_LANES: readonly string[] = [];

export function WallFeed({
  items: served,
  mode,
  loading,
  refreshing,
  loadingMore,
  caughtUp,
  stale = false,
  cachedAt = null,
  error = null,
  failedLanes = NO_FAILED_LANES,
  onEndReached,
  onRefresh,
  onHide,
  ListHeaderComponent,
}: {
  items: WallProjection[];
  mode: WallMode;
  loading: boolean;
  refreshing: boolean;
  loadingMore: boolean;
  caughtUp: boolean;
  /** Items are the offline cached page — render a saved/stale label (§31/§37). */
  stale?: boolean;
  /** Epoch-ms the cached page was saved, for the "saved N ago" label. */
  cachedAt?: number | null;
  /** The last request's transport error, if any (kept items stay visible). */
  error?: string | null;
  /** Feed lanes the server could not read (census-wall §19). */
  failedLanes?: readonly string[];
  onEndReached: () => void;
  onRefresh: () => void;
  /** Drop an object the viewer marked "not interested" (spec §7/§32). */
  onHide?: (projectionId: string) => void;
  ListHeaderComponent?: React.ReactElement | null;
}) {
  // De-dup impressions across the session — record each projection once.
  const hidden = useHiddenChoices(); const items = React.useMemo(() => served.filter((one) => !isHiddenCard(hidden, fromFeedback(one.feedback))), [served, hidden]); const seenImpressions = React.useRef<Set<string>>(new Set());
  // The set of currently-viewable projectionIds, shared with the item renderers
  // so inline video autoplays only while on-screen and pauses when scrolled away
  // (spec §11). `setVisibleIds` is a stable identity, so capturing it once in the
  // ref callback keeps `onViewableItemsChanged` stable across renders (RN warns
  // when that callback's identity changes).
  const [visibleIds, setVisibleIds] = React.useState<ReadonlySet<string>>(EMPTY_VISIBLE);
  const onViewableItemsChanged = React.useRef(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      const nextVisible = new Set<string>();
      for (const token of viewableItems) {
        const projection = token.item as WallProjection | undefined;
        if (!projection || !token.isViewable) continue;
        nextVisible.add(projection.projectionId);
        if (seenImpressions.current.has(projection.projectionId)) continue;
        seenImpressions.current.add(projection.projectionId);
        trackImpression(projection);
      }
      setVisibleIds(nextVisible);
    },
  );

  // Caught-up rate (spec §32) — record once when the viewer reaches the end of
  // eligible Following content. Re-arms if new content pushes them off the end.
  const caughtUpLogged = React.useRef(false);
  React.useEffect(() => {
    const atEnd = caughtUp && mode === 'following' && items.length > 0;
    if (atEnd && !caughtUpLogged.current) {
      caughtUpLogged.current = true;
      trackCaughtUp(mode);
    } else if (!atEnd) {
      caughtUpLogged.current = false;
    }
  }, [caughtUp, mode, items.length]);

  const renderItem = React.useCallback(
    ({ item }: { item: WallProjection }) => (
      <View style={s.itemWrap}>
        <WallObjectRenderer projection={item} />
        <NotInterestedControl projection={item} onHide={onHide} />
      </View>
    ),
    [onHide],
  );

  // Offline stale banner (§31/§37). Rendered ABOVE the caller's header so it is
  // the first thing seen, and never relies on color alone (§36): it carries an
  // explicit "Offline · saved feed" text with the last-saved time.
  const staleBanner =
    stale && items.length > 0 ? (
      <View style={s.staleBanner} testID="wall-stale-banner" accessibilityRole="text">
        <Text style={s.staleText}>
          {`Offline · saved feed${cachedAt != null ? ` · ${formatCacheAge(Date.now() - cachedAt)}` : ''}`}
        </Text>
      </View>
    ) : null;

  // census-wall §19: a page the server could only PARTLY read says so. Without
  // this, posts from the lanes that did answer were presented as the whole
  // feed. Not shown over the offline page, whose own banner already says the
  // feed is not live.
  const partialBanner =
    !stale && items.length > 0 && failedLanes.length > 0 ? (
      <View style={s.staleBanner} testID="wall-partial-banner" accessibilityRole="text">
        <Text style={s.staleText}>Some posts couldn't be loaded · Pull to refresh</Text>
      </View>
    ) : null;

  // An empty list is "nothing here yet" ONLY when the last read answered in
  // full. A request that failed, or an answer naming a failed lane, is an
  // outage, and the empty state must not tell the viewer the Wall is quiet.
  const couldNotLoad = error != null || failedLanes.length > 0;

  const header =
    staleBanner != null || partialBanner != null ? (
      <>
        {staleBanner}
        {partialBanner}
        {ListHeaderComponent}
      </>
    ) : (
      ListHeaderComponent
    );

  return (
    <WallItemVisibilityProvider visibleIds={visibleIds}>
    <FlatList keyboardShouldPersistTaps="handled"
      testID="wall-feed"
      data={items}
      keyExtractor={(item) => item.projectionId}
      renderItem={renderItem}
      ListHeaderComponent={header}
      // ── Render-cost windowing (spec §33 / TABLE 4: 60 fps scroll, and video
      //    "lazy load; only near viewport"). These were FlatList's implicit
      //    defaults; they are stated here because they are a product decision
      //    about how much work a frame may do, and a silent drift in them is
      //    exactly the regression WallFeed.renderCost.component.test.tsx pins.
      //    A feed card is tall and media-bearing, so a narrower window costs
      //    little on screen and saves a lot per frame.
      initialNumToRender={10}
      maxToRenderPerBatch={5}
      updateCellsBatchingPeriod={50}
      windowSize={7}
      onEndReached={onEndReached}
      onEndReachedThreshold={0.6}
      onViewableItemsChanged={onViewableItemsChanged.current}
      viewabilityConfig={VIEWABILITY_CONFIG}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={color.ink} />
      }
      contentContainerStyle={items.length === 0 ? s.emptyContent : s.content}
      ListEmptyComponent={
        loading ? (
          // The room of the first two items: a person, a picture, words.
          <View style={s.waiting} accessible accessibilityRole="progressbar" accessibilityLabel="Loading the feed">
            {[0, 1].map((one) => (
              <View key={one} style={s.waitingItem}>
                <View style={s.waitingPerson}>
                  <ShimmerBox width={48} height={48} borderRadius={radius.pill} />
                  <ShimmerBox width="46%" height={20} borderRadius={radius.sm} />
                </View>
                <View style={s.waitingPicture}><ShimmerBox width="100%" height={300} borderRadius={space.xl} /></View>
                <ShimmerBox width="82%" height={20} borderRadius={radius.sm} />
              </View>
            ))}
          </View>
        ) : (
          <CaughtUpState variant={couldNotLoad ? 'unavailable' : 'empty'} onRefresh={onRefresh} />
        )
      }
      ListFooterComponent={
        loadingMore ? (
          <View style={s.footer}>
            <ActivityIndicator accessible color={color.ink} accessibilityLabel="Loading more" />
          </View>
        ) : caughtUp && mode === 'following' && items.length > 0 ? (
          <CaughtUpState variant="caught_up" onRefresh={onRefresh} />
        ) : null
      }
      showsVerticalScrollIndicator={false}
    />
    </WallItemVisibilityProvider>
  );
}

const s = StyleSheet.create({
  content: { paddingBottom: 120, gap: space.xxxl },
  emptyContent: { flexGrow: 1 },
  itemWrap: { paddingHorizontal: space.lg },
  waiting: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.xxxl },
  waitingItem: { gap: space.md },
  waitingPerson: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  waitingPicture: { overflow: 'hidden' },
  footer: { paddingVertical: space.xl, alignItems: 'center' },
  staleBanner: {
    marginHorizontal: space.lg,
    marginTop: space.sm,
    marginBottom: space.sm,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
    borderRadius: space.lg,
    backgroundColor: brand.tint,
  },
  staleText: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: color.ink },
});
