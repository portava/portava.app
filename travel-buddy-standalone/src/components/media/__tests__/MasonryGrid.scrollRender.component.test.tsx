/**
 * MasonryGrid — a scroll event re-renders the grid only when the set of tiles
 * that are at least half in view changes.
 *
 * Every scroll event (scrollEventThrottle 16) used to set state and re-render
 * the grid and every tile element, although only `isVisible` (video autoplay)
 * depends on the offset. The offset now lives in a ref; the grid re-renders
 * when a video starts or stops being visible, or the media loading band changes.
 * `isVisible` must still follow the ≥50 % rule at the latest offset, also
 * after a re-layout (width change) between scrolls.
 *
 * Run with: pnpm --dir travel-buddy-standalone run test:component
 */
import React from 'react';
import { AppState } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentional stubs — insets and layover clearance are covered by
// MasonryGrid.layout; here they are fixed.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));
// NOTE: intentional stub — no layover session; clearance is covered by MasonryGrid.layout.
jest.mock('../../../context/LayoverSessionContext.tsx', () => ({
  useLayoverSessionContext: () => ({ session: null }),
}));

// NOTE: tile spy — counts tile renders and records the visibility each got.
const mockTileRenders: Record<string, number> = {};
const mockVisible: Record<string, boolean> = {};
const mockMedia: Record<string, boolean> = {};
jest.mock('../GridTile.tsx', () => {
  const { View } = require('react-native');
  return {
    GridTile: ({ item, isVisible, cellWidth, cellHeight, loadMedia = true }: any) => {
      mockTileRenders[item.id] = (mockTileRenders[item.id] ?? 0) + 1;
      mockVisible[item.id] = !!isVisible;
      mockMedia[item.id] = loadMedia;
      return <View testID={`tile-${item.id}`} style={{ width: cellWidth, height: cellHeight }} />;
    },
  };
});

import { invalidateDiscoveryCaches } from '../../../services/discoveryViewerScope.ts';
import { MasonryGrid } from '../MasonryGrid.tsx';
import type { MediaGridItem } from '../../../types/media.ts';

function item(id: string): MediaGridItem {
  return {
    id, mediaType: 'video', thumbnailUrl: null, posterUrl: `post-media/${id}.jpg`,
    width: 1080, height: 1350, durationMs: 1000, contentType: null, creatorId: 'c-1',
    locationLabel: null, placeId: null, viewCount: 0, qualifiedViewCount: 0,
    processingStatus: null, videoUrl: `post-media/${id}.mp4`,
  } as MediaGridItem;
}
const IDS = ['a', 'b', 'c', 'd', 'e', 'f'];

// 390 wide with 8 pt gutters: two 183 pt columns, 4:5 tiles 229 tall, one row every 237 pt from y = 8.
const TOP = 8, TILE = 229, ROW = TILE + 8;
/** A viewport in which the third row (y = 482) starts just under half in view: 108 of 229 pt. */
const VIEW = 590;

const scrollView = () => screen.getByTestId('masonry-grid-scroll');
async function layout(width: number, height: number) {
  await act(async () => { fireEvent(scrollView(), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height } } }); });
}
async function scrollTo(y: number) {
  await act(async () => {
    fireEvent.scroll(scrollView(), {
      nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 390, height: 5000 }, layoutMeasurement: { width: 390, height: VIEW } },
    });
  });
}
const totalRenders = () => Object.values(mockTileRenders).reduce((a, b) => a + b, 0);
const visibleIds = () => IDS.filter((id) => mockVisible[id]);

beforeEach(() => {
  for (const k of Object.keys(mockTileRenders)) delete mockTileRenders[k];
  for (const k of Object.keys(mockMedia)) delete mockMedia[k];
  for (const k of Object.keys(mockVisible)) delete mockVisible[k];
});

describe('MasonryGrid — scroll re-renders', () => {
  it('does not re-render tiles while the visible set is unchanged, and does when it changes', async () => {
    await render(
      <MasonryGrid items={IDS.map(item)} loading={false} refreshing={false} onRefresh={() => {}} onLoadMore={() => {}} onTilePress={() => {}} />,
    );
    // Tiles at y = 8, 245, 482.
    await layout(390, VIEW);
    expect(visibleIds()).toEqual(['a', 'b', 'c', 'd']);

    const settled = totalRenders();
    for (let y = 1; y <= 5; y++) await scrollTo(y);   // e/f stay below half (109..113 of 229 pt)
    expect(totalRenders()).toBe(settled);

    await scrollTo(10);                                   // e/f now 118 of 229 pt in view
    expect(visibleIds()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    // Only e and f changed. All six statuses are checked above.
    expect(totalRenders()).toBe(settled + 2);

    await scrollTo(130);                                  // a/b now 107 of 229 pt in view
    expect(visibleIds()).toEqual(['c', 'd', 'e', 'f']);
  });

  it('keeps still photos steady between loading bands without losing the next batch', async () => {
    const photos = Array.from({ length: 200 }, (_, i) => ({
      ...item(String(i)), mediaType: 'image' as const, videoUrl: null,
    }));
    await render(<MasonryGrid items={photos} loading={false} refreshing={false}
      onRefresh={() => {}} onLoadMore={() => {}} onTilePress={() => {}} />);
    await layout(390, 600);
    const settled = totalRenders();
    const lastTile = mockTileRenders['199'];
    expect(mockMedia['10']).toBe(false);
    for (const offset of [10, 120, 130, 240, 299]) await scrollTo(offset);
    expect(totalRenders()).toBe(settled);
    await scrollTo(310);
    expect(mockMedia['10']).toBe(true);
    expect(mockMedia['199']).toBe(false);
    expect(mockTileRenders['199']).toBe(lastTile);
  });

  it('keeps tile geometry, opens the landing rows on a jump and reuses visited images only in scope', async () => {
    const items = Array.from({ length: 56 }, (_, i) => item(String(i)));
    const page = (rows: MediaGridItem[]) => (
      <MasonryGrid items={rows} loading={false} refreshing={false} onRefresh={() => {}} onLoadMore={() => {}} onTilePress={() => {}} />
    );
    await render(page(items));
    await layout(390, VIEW);
    expect(screen.getByTestId('tile-55')).toBeTruthy();
    expect(mockMedia['0']).toBe(true);
    expect(mockMedia['5']).toBe(true); // partially visible
    expect(mockVisible['5']).toBe(false);
    expect(mockMedia['28']).toBe(false);
    await scrollTo(3400);
    expect(mockMedia['28']).toBe(true);
    expect(mockMedia['29']).toBe(true);
    expect(mockMedia['14']).toBe(false); // skipped on the jump
    await scrollTo(0);
    expect(mockMedia['28']).toBe(true);
    await screen.rerender(page(items.map((row, i) => i === 28 ? { ...row, posterUrl: 'replacement.jpg' } : row)));
    expect(mockMedia['28']).toBe(false);
    expect(mockMedia['29']).toBe(true);
    await act(async () => { invalidateDiscoveryCaches(); });
    expect(mockMedia['0']).toBe(true);
    expect(mockMedia['29']).toBe(false);
    await scrollTo(3400);
    expect(mockMedia['29']).toBe(true);
    await scrollTo(0);
    await layout(600, 600);
    expect(mockMedia['29']).toBe(false);
  });

  it('prepares a clamped return without playing the destination before the native scroll', async () => {
    const items = Array.from({ length: 40 }, (_, i) => item(String(i)));
    const page = (list: MediaGridItem[]) => <MasonryGrid items={list} loading={false} refreshing={false}
      restoreOffset={15000} onRefresh={() => {}} onLoadMore={() => {}} onTilePress={() => {}} />;
    await render(page(items));
    await layout(390, 600);
    expect(mockMedia['0']).toBe(true);
    expect(mockMedia['20']).toBe(false);
    expect(mockMedia['39']).toBe(true);
    expect(mockVisible['39']).toBe(false);
    const padding = screen.getByTestId('masonry-grid-scroll').props.contentContainerStyle
      .find((s: { paddingBottom?: number }) => typeof s.paddingBottom === 'number').paddingBottom;
    await scrollTo(TOP + 20 * ROW + padding - 600);
    expect(mockVisible['39']).toBe(true);
    await screen.rerender(page([...items, ...Array.from({ length: 40 }, (_, i) => item(String(40 + i)))]));
    expect(mockMedia['40']).toBe(true);
    expect(mockMedia['50']).toBe(false);
    // A new drag changes bands and reopens the normal scroll buffer.
    await scrollTo(5100);
    expect(mockMedia['50']).toBe(true);
  });

  it('bounds visited media on long feeds without dropping touched edges, item slots or the jump to top', async () => {
    const items = Array.from({ length: 280 }, (_, i) => item(String(i)));
    await render(<MasonryGrid items={items} loading={false} refreshing={false}
      onRefresh={() => {}} onLoadMore={() => {}} onTilePress={() => {}} />);
    await layout(390, 600);
    for (const y of [1200, 3000, 4900, 6200, 8400, 11000, 13300, 16500, 19000, 21200, 25400, 28500, 32300]) {
      await scrollTo(y);
      expect(Object.values(mockMedia).filter(Boolean).length).toBeLessThan(120);
      expect(mockMedia['0']).toBe(true);
    }
    expect(mockMedia['60']).toBe(false);
    expect(screen.getByTestId('tile-60')).toBeTruthy();
    // Revisiting released tiles only preloads the current rounded band.
    for (const y of [6901, 6960, 7100, 7319, 7499, 7500, 0]) {
      await scrollTo(y);
      items.forEach(({ id }, i) => {
        const top = TOP + Math.floor(i / 2) * ROW;
        if (top < y + 600 && top + TILE > y) expect(mockMedia[id]).toBe(true);
      });
      if (y === 6901) expect(mockMedia['74']).toBe(false);
    }
  });

  it('retires players on blur or background and resumes only the current viewport', async () => {
    const listen = jest.mocked(AppState.addEventListener);
    const initial = listen.mock.calls.length;
    const change = async (state: 'active' | 'background' | 'inactive') => {
      await act(async () => {
        for (const [name, callback] of listen.mock.calls.slice(initial)) {
          if (name === 'change') (callback as (value: string) => void)(state);
        }
      });
    };
    let focused = false;
    const listeners = new Map<string, () => void>();
    const navigation = {
      isFocused: () => focused,
      addListener: (name: 'focus' | 'blur', listener: () => void) => {
        listeners.set(name, listener);
        return () => { listeners.delete(name); };
      },
    } as React.ContextType<typeof NavigationContext>;
    const focus = async (active: boolean) => act(async () => {
      focused = active;
      listeners.get(active ? 'focus' : 'blur')!();
    });
    const ui = await render(
      <NavigationContext.Provider value={navigation}>
        <MasonryGrid items={IDS.map(item)} loading={false} refreshing={false} onRefresh={() => {}} onLoadMore={() => {}} onTilePress={() => {}} />
      </NavigationContext.Provider>,
    );
    expect(visibleIds()).toEqual([]);
    expect(mockMedia.a).toBe(false);
    expect(listen.mock.calls.slice(initial).filter(([name]) => name === 'change')).toHaveLength(1);
    await focus(true);
    await layout(390, VIEW);
    expect(visibleIds()).toEqual(['a', 'b', 'c', 'd']);
    expect(mockMedia.a).toBe(true);
    await change('inactive');
    await act(async () => { invalidateDiscoveryCaches(); });
    expect(mockMedia.a).toBe(false);
    expect(visibleIds()).toEqual([]);
    await change('background');
    await scrollTo(130);
    expect(visibleIds()).toEqual([]);
    await change('active');
    expect(mockMedia.c).toBe(true);
    expect(visibleIds()).toEqual(['c', 'd', 'e', 'f']);
    await focus(false);
    await change('active');
    expect(visibleIds()).toEqual([]);
    await focus(true);
    expect(visibleIds()).toEqual(['c', 'd', 'e', 'f']);
    await ui.unmount();
    expect(listeners.size).toBe(0);
  });

  it('keeps isVisible on the ≥50 % rule across a re-layout between scrolls', async () => {
    await render(
      <MasonryGrid items={IDS.map(item)} loading={false} refreshing={false} onRefresh={() => {}} onLoadMore={() => {}} onTilePress={() => {}} />,
    );
    await layout(390, VIEW);
    await scrollTo(130);
    expect(visibleIds()).toEqual(['c', 'd', 'e', 'f']);

    // 600 wide: 288 pt columns, tiles clamp to 340 tall at y = 8, 356, 704.
    await layout(600, VIEW);
    expect(visibleIds()).toEqual(['a', 'b', 'c', 'd']);
    await scrollTo(131);                                  // same set: nothing to change
    expect(visibleIds()).toEqual(['a', 'b', 'c', 'd']);

    await layout(390, VIEW);                               // back to 229 pt tiles at offset 131
    expect(visibleIds()).toEqual(['c', 'd', 'e', 'f']);
    // The set at offset 0 equals the one last seen by a scroll event (at 600
    // wide), but not the one on screen: the grid must still re-render.
    await scrollTo(0);
    expect(visibleIds()).toEqual(['a', 'b', 'c', 'd']);
  });
});
