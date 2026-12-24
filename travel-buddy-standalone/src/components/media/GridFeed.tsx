/**
 * GridFeed — two-column masonry grid feed for Grid mode.
 *
 * Layout:
 *   - Two-column masonry via MasonryGrid.  Each tile height is derived from
 *     the media item's natural aspect ratio (clamped to [90, 340] px).
 *   - Tiles are distributed to whichever column is shorter.
 *
 * Data:
 *   - Fetches from GET /api/media/feed?mode=grid via useGridFeed.
 *   - Filter state is owned here; the GridFilterBar controls it.
 *   - Pagination: loadMore is called from MasonryGrid's onScroll near-bottom.
 *
 * Pull-to-refresh: RefreshControl wired through MasonryGrid.
 *
 * Scroll restoration:
 *   - scrollOffset is saved to mediaStore.grid.scrollOffset on scroll events.
 *   - On mount, after the first page loads, scrollToOffset is called to restore
 *     the saved position.
 *
 * Navigation:
 *   - Tapping a tile sets the viewerContext (full items list + initial ID)
 *     then navigates to /media-viewer/[id] so the viewer can page between
 *     all currently-loaded grid items.
 *   - On back navigation, the grid position is restored from the store.
 */

import React, {
  useCallback,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  View,
  Pressable,
  Text,
  StyleSheet,
} from 'react-native';
import { router } from 'expo-router';
import { Film, WifiOff } from 'lucide-react-native';
import { MasonryGrid, MasonryGridSkeleton, type MasonryGridHandle } from './MasonryGrid.tsx';
import { GridFilterBar } from './GridFilterBar.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { useGridFeed } from '../../hooks/useGridFeed.ts';
import { useMediaStore } from '../../stores/mediaStore.ts';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { captureGridAudience, setViewerContext } from '../../lib/viewerContext.ts';
import type { MediaGridItem, GridFilter } from '../../types/media.ts';
import { color, typography } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

// ── GridFeed ──────────────────────────────────────────────────────────────────

export function GridFeed() {
  const scope = usePrivateSurfaceKey();
  return <GridForViewer key={scope} />;
}

function GridForViewer() {
  const [current] = useState(captureGridAudience);
  const { getModeState, setModeState } = useMediaStore();

  const {
    filter,
    setFilter,
    items,
    loading,
    error,
    loadFeed,
    loadMore,
    continuePage,
  } = useGridFeed();

  // ── Pull-to-refresh ─────────────────────────────────────────────────────────
  const [refreshing, setRefreshing] = useState(false);
  const masonryRef = useRef<MasonryGridHandle>(null);
  const hasRestored = useRef(false);
  const restoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelRestore = useCallback(() => {
    if (restoreTimer.current !== null) clearTimeout(restoreTimer.current);
    restoreTimer.current = null;
  }, []);
  useEffect(() => () => {
    cancelRestore();
    hasRestored.current = false;
  }, [cancelRestore]);

  const handleRefresh = useCallback(async () => {
    // Refresh replaces the pages and their ScrollView. Retire any saved
    // position and reset the current view before the first page takes over.
    cancelRestore();
    hasRestored.current = true;
    setModeState('grid', { scrollOffset: 0 });
    masonryRef.current?.scrollToOffset(0);
    setRefreshing(true);
    try {
      await loadFeed();
    } finally {
      setRefreshing(false);
    }
  }, [cancelRestore, loadFeed, setModeState]);

  // ── Initial load ────────────────────────────────────────────────────────────
  useEffect(() => {
    void loadFeed();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Scroll restoration ──────────────────────────────────────────────────────

  useEffect(() => {
    if (items.length > 0 && !hasRestored.current) {
      hasRestored.current = true;
      const savedOffset = getModeState('grid').scrollOffset;
      if (savedOffset > 0) {
        restoreTimer.current = setTimeout(() => {
          restoreTimer.current = null;
          masonryRef.current?.scrollToOffset(savedOffset);
        }, 60);
      }
    }
  }, [items.length, getModeState]);

  const handleScrollOffsetChange = useCallback(
    (offset: number) => {
      if (!current()) return;
      cancelRestore();
      setModeState('grid', { scrollOffset: offset });
    },
    [cancelRestore, setModeState, current],
  );

  // ── Tile press → fullscreen viewer ──────────────────────────────────────────
  const displayed = useRef<MediaGridItem[] | null>(null);
  useLayoutEffect(() => {
    displayed.current = items;
    return () => { displayed.current = null; };
  }, [items]);

  const handleTilePress = useCallback(
    (item: MediaGridItem, index: number) => {
      const list = displayed.current;
      if (!current() || !list || list[index] !== item) return;
      // Keep the Pressable stable when pages append. Read the committed
      // list at press time so a queued tap can page through the new rows.
      setViewerContext(
        list.map((i) => ({
          id: i.id,
          posterUrl: i.posterUrl,
          thumbnailUrl: i.thumbnailUrl,
          mediaType: i.mediaType,
          locationVerified: i.locationVerified,
          locationName: i.locationLabel,
        })),
        item.id,
      );
      router.push(`/media-viewer/${item.id}` as any);
    },
    [current],
  );

  // ── Filter change ───────────────────────────────────────────────────────────
  const handleFilterChange = useCallback(
    (f: GridFilter, coords?: { lat: number; lng: number }) => {
      cancelRestore();
      hasRestored.current = false;
      setModeState('grid', { scrollOffset: 0 });
      setFilter(f, coords);
    },
    [cancelRestore, setFilter, setModeState],
  );

  const handlePageAction = () => {
    if (!current() || displayed.current !== items || loading) return;
    if (continuePage) void continuePage();
    else void handleRefresh();
  };

  // ── States ──────────────────────────────────────────────────────────────────

  if (loading && items.length === 0) {
    return (
      <View style={styles.container}>
        <GridFilterBar selectedFilter={filter} onFilterChange={handleFilterChange} />
        <MasonryGridSkeleton />
      </View>
    );
  }

  if (error && items.length === 0) {
    const isNetworkError = error === tr('common.networkError') || error.toLowerCase().includes('network'); // our own sentence, or what the phone wrote
    return (
      <View style={styles.container}>
        <GridFilterBar selectedFilter={filter} onFilterChange={handleFilterChange} />
        <View style={styles.center}>
          <EmptyState
            icon={isNetworkError ? WifiOff : Film}
            title={isNetworkError ? tr('media.noConnection') : tr('media.couldntLoadFeed')}
            description={isNetworkError
              ? tr('common.checkConnectionTryAgain')
              : tr('media.somethingWentWrongOurEnd')}
            primaryAction={{ label: tr('common.tryAgain'), onPress: handlePageAction, fill: '#C43B23' /* census-media §31.13: onInk on it reads 4.99:1, on `signal` 3.14:1 */ }}
          />
        </View>
      </View>
    );
  }

  if (!loading && items.length === 0) {
    const emptyMessages: Record<GridFilter, { title: string; sub: string }> = {
      all:       { title: tr('media.nothingHereYet'), sub: tr('media.beFirstPostSomething') },
      videos:    { title: tr('media.noVideosYet'), sub: tr('media.videosWillAppearHere') },
      photos:    { title: tr('media.noPhotosYet'), sub: tr('media.photosWillAppearHere') },
      following: { title: tr('media.nothingFromPeopleFollow'), sub: tr('media.followMoreTravelersSeeTheirPostsHere') },
      saved:     { title: tr('media.noSavedPosts'), sub: tr('media.tapBookmarkAnyPostSave') },
      nearby:    { title: tr('media.nothingNearby'), sub: tr('media.noPostsFoundNearCurrentLocation') },
    };
    const msg = emptyMessages[filter];
    return (
      <View style={styles.container}>
        <GridFilterBar selectedFilter={filter} onFilterChange={handleFilterChange} />
        <View style={styles.center}>
          {continuePage ? (
            <EmptyState
              icon={Film}
              title={tr('media.noMatchesBatch')}
              description={tr('media.checkNextPostsFilter')}
              primaryAction={{ label: tr('media.showMorePosts'), onPress: handlePageAction, fill: '#C43B23' }}
            />
          ) : <EmptyState icon={Film} title={msg.title} description={msg.sub} />}
        </View>
      </View>
    );
  }

  // Short pages may not scroll at all. Keep an explicit path to the next
  // window and a retry after transient failure without discarding earlier rows.
  const pageLabel = loading ? tr('media.loadingMorePosts')
    : error ? (continuePage ? tr('common.tryAgain') : tr('media.refreshPosts')) : tr('media.showMorePosts');

  // ── Main masonry grid ────────────────────────────────────────────────────────

  return (
    <View style={styles.container}>
      <GridFilterBar selectedFilter={filter} onFilterChange={handleFilterChange} />
      <MasonryGrid
        ref={masonryRef}
        items={items}
        restoreOffset={getModeState('grid').scrollOffset}
        loading={loading}
        refreshing={refreshing}
        onRefresh={handleRefresh}
        onLoadMore={loadMore}
        footer={continuePage || error ? (
          <View>
            {error ? <Text accessibilityLiveRegion="polite" style={styles.notice}>
              {continuePage ? tr('media.couldntLoadMorePosts') : tr('media.refreshPostsToContinue')}
            </Text> : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={pageLabel}
              accessibilityState={{ busy: loading, disabled: loading }}
              disabled={loading}
              style={styles.more}
              onPress={handlePageAction}
            >
              <Text style={styles.moreLabel}>{pageLabel}</Text>
            </Pressable>
          </View>
        ) : null}
        onTilePress={handleTilePress}
        onScrollOffsetChange={handleScrollOffsetChange}
      />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: color.paper,
  },
  more: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  moreLabel: { ...typography.button, color: color.ink, textAlign: 'center' },
  notice: { ...typography.body, color: color.ink, textAlign: 'center' },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
