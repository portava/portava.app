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
 * The All view also weaves in what is on in the viewer's city (useRoamWeave): events and hidden gems, about one tile in
 * four. The other filters stay pure. Without a post, those are the page.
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
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  View,
  ScrollView,
  Text,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import { router } from 'expo-router';
import { RefreshCw, RotateCw, WifiOff } from 'lucide-react-native';
import { MasonryGrid, MasonryGridSkeleton, type GridExtra, type MasonryGridHandle } from './MasonryGrid.tsx';
import { RoamExtraTile, extraTileHeight } from './RoamExtraTile.tsx';
import { RoamNowLine } from './RoamNowLine.tsx';
import { placeExtras } from './roamWeave.ts';
import { useRoamWeave } from './useRoamWeave.ts';
import { GridFilterBar } from './GridFilterBar.tsx';
import { RoamMessage } from './RoamMessage.tsx'; import { RoundButton } from '../auth/RoundButton.tsx';
import { useGridFeed } from '../../hooks/useGridFeed.ts';
import { useMediaStore } from '../../stores/mediaStore.ts';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { captureGridAudience, setViewerContext } from '../../lib/viewerContext.ts';
import type { MediaGridItem, GridFilter } from '../../types/media.ts';
import { brand } from '../../theme/brand.ts';
import { color, typography } from '../../theme/tokens.ts';
import { useLayoverAwareBottomInset } from '../../hooks/useBottomInset.ts';

// ── GridFeed ──────────────────────────────────────────────────────────────────

/** `gems`: the Gems page is switched on, so its gems may stand between the posts. */
export function GridFeed({ gems = false }: { gems?: boolean }) {
  const scope = usePrivateSurfaceKey();
  return <GridForViewer key={scope} gems={gems} />;
}

function GridForViewer({ gems }: { gems: boolean }) {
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

  // ── What else is on in the city (All only) ──────────────────────────────────
  // Every other filter is what its name says: posts, and nothing between them.
  const all = filter === 'all', { fontScale } = useWindowDimensions();
  const weave = useRoamWeave({ wanted: all, gems });
  const { extras: found, refresh: refreshWeave, now } = weave;
  // What arrives while somebody reads further down would push the tile under their thumb away: it waits until they are
  // back at the top. What has to go, goes at once.
  const reading = useRef(false), latest = useRef(found);
  const [laid, setLaid] = useState(found);
  useLayoutEffect(() => {
    latest.current = found;
    if (!reading.current) setLaid(found);
  }, [found]);
  const complete = !continuePage && !error;
  const extras = useMemo((): GridExtra[] => {
    if (!all) return [];
    const there = new Map(found.map((extra) => [extra.key, extra]));
    const shown = laid.flatMap((extra) => there.get(extra.key) ?? []);
    return placeExtras(shown, items.length, complete).map(({ before, extra }) => ({
      key: extra.key, before,
      height: (width) => extraTileHeight(extra, width, fontScale),
      render: (width, height, near) => <RoamExtraTile extra={extra} width={width} height={height} fontScale={fontScale} now={now} near={near} />,
    }));
  }, [all, found, laid, items.length, complete, fontScale, now]);
  // The first posts wait a moment for the rest of the city, so that no tile is pushed away right after it was drawn.
  const [opened, setOpened] = useState(false);
  const waiting = all && !error && !opened && !weave.settled;
  useLayoutEffect(() => { if (items.length > 0 && !waiting) setOpened(true); }, [items.length, waiting]);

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
    reading.current = false;
    masonryRef.current?.scrollToOffset(0);
    setRefreshing(true);
    refreshWeave();
    try {
      await loadFeed();
    } finally {
      setRefreshing(false);
    }
  }, [cancelRestore, loadFeed, refreshWeave, setModeState]);

  // ── Initial load ────────────────────────────────────────────────────────────
  useEffect(() => {
    void loadFeed();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Scroll restoration ──────────────────────────────────────────────────────

  // While the first posts still wait there is no grid that could be moved.
  useEffect(() => {
    if (items.length > 0 && !waiting && !hasRestored.current) {
      hasRestored.current = true;
      const savedOffset = getModeState('grid').scrollOffset;
      if (savedOffset > 0) {
        restoreTimer.current = setTimeout(() => {
          restoreTimer.current = null;
          masonryRef.current?.scrollToOffset(savedOffset);
        }, 60);
      }
    }
  }, [items.length, waiting, getModeState]);

  const handleScrollOffsetChange = useCallback(
    (offset: number) => {
      if (!current()) return;
      cancelRestore();
      reading.current = offset > 8;
      if (!reading.current) setLaid(latest.current);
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
      reading.current = false;
      setLaid(latest.current);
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

  const top = (
    <>
      <GridFilterBar selectedFilter={filter} onFilterChange={handleFilterChange} />
      {all && weave.words ? <RoamNowLine {...weave.words} /> : null}
    </>
  );

  if ((loading && items.length === 0) || waiting) {
    return (
      <View style={styles.container}>
        {top}
        <MasonryGridSkeleton />
      </View>
    );
  }

  if (error && items.length === 0) {
    const isNetworkError = error.toLowerCase().includes('network');
    return (
      <View style={styles.container}>
        {top}
        <GridMessage>
          <RoamMessage ground="paper"
            missing={isNetworkError ? WifiOff : RefreshCw}
            title={isNetworkError ? 'No connection' : "Couldn\u2019t load feed"}
            line={isNetworkError
              ? 'Check your connection and try again.'
              : 'Something went wrong on our end.'}
            action={{ label: 'Try again', onPress: handlePageAction, icon: RotateCw }}
          />
        </GridMessage>
      </View>
    );
  }

  if (!loading && items.length === 0 && extras.length === 0) {
    const emptyMessages: Record<GridFilter, { title: string; sub: string }> = {
      all:       { title: 'Nothing here yet', sub: 'Be the first to post something.' },
      videos:    { title: 'No videos yet', sub: 'Videos will appear here.' },
      photos:    { title: 'No photos yet', sub: 'Photos will appear here.' },
      following: { title: 'Nothing from people you follow', sub: 'Follow more travelers to see their posts here.' },
      saved:     { title: 'No saved posts', sub: 'Tap the bookmark on any post to save it.' },
      nearby:    { title: 'Nothing nearby', sub: 'No posts found near your current location.' },
    };
    const msg = emptyMessages[filter];
    return (
      <View style={styles.container}>
        {top}
        <GridMessage>
          {continuePage ? (
            <RoamMessage ground="paper"
              title="No matches in this batch"
              line="Check the next posts for this filter."
              action={{ label: 'Show more posts', onPress: handlePageAction }}
            />
          ) : <RoamMessage ground="paper" title={msg.title} line={msg.sub} />}
        </GridMessage>
      </View>
    );
  }

  // Short pages may not scroll at all. Keep an explicit path to the next
  // window and a retry after transient failure without discarding earlier rows.
  const pageLabel = loading ? 'Loading more posts…'
    : error ? (continuePage ? 'Try again' : 'Refresh posts') : 'Show more posts';

  // ── Main masonry grid ────────────────────────────────────────────────────────

  return (
    <View style={styles.container}>
      {top}
      <MasonryGrid
        ref={masonryRef}
        items={items}
        extras={extras}
        restoreOffset={getModeState('grid').scrollOffset}
        loading={loading}
        refreshing={refreshing}
        onRefresh={handleRefresh}
        onLoadMore={loadMore}
        footer={continuePage || error ? (
          <View>
            {error ? <Text accessibilityLiveRegion="polite" style={styles.notice}>
              {continuePage ? 'Couldn’t load more posts.' : 'Refresh posts to continue.'}
            </Text> : null}
            <RoundButton
              title={pageLabel} look="ink"
              accessibilityLabel={pageLabel}
              accessibilityState={{ busy: loading, disabled: loading }}
              disabled={loading}
              style={styles.more}
              onPress={handlePageAction}
            />
          </View>
        ) : items.length === 0 ? <Text style={styles.first}>No posts yet. Be the first to post something.</Text> : null}
        onTilePress={handleTilePress}
        onScrollOffsetChange={handleScrollOffsetChange}
      />
    </View>
  );
}

/** In the middle of the page, above the tab bar. With large text it scrolls. */
function GridMessage({ children }: { children: React.ReactNode }) {
  const bottomInset = useLayoverAwareBottomInset();
  return <ScrollView alwaysBounceVertical={false} contentContainerStyle={[styles.center, { paddingBottom: bottomInset + 12 }]}>{children}</ScrollView>;
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: color.paper,
  },
  more: { marginHorizontal: 16, marginVertical: 12 },
  first: { fontSize: 17, lineHeight: 24, letterSpacing: -0.25, color: brand.secondary, paddingHorizontal: 16, paddingVertical: 14, paddingRight: 88 },
  notice: { ...typography.body, color: color.ink, textAlign: 'center' },
  center: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingTop: 20,
  },
});
