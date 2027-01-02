/**
 * MasonryGrid — how often the grid asks for each picture.
 *
 * The real MasonryGrid, GridTile, DisplayMediaImage and useHydratedMedia are
 * mounted. Only the native image view and the batch signer are doubles. Each
 * mounted native image counts as one load, as onLoadStart does on a phone.
 *
 * Run with: pnpm --dir travel-buddy-standalone run test:component
 */
import React from 'react';
import { Dimensions, PixelRatio } from 'react-native';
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

const mockLoads: number[] = [];
const mockTileMounts: Record<string, number> = {};
// NOTE: native image double — one entry for each native load, with the tile's number.
jest.mock('expo-image', () => {
  const R = require('react') as typeof import('react');
  const { View } = require('react-native');
  return {
    Image: ({ source, onLoad }: { source: { uri: string }; onLoad?: () => void }) => {
      const id = Number(/pic-(\d+)\.png/.exec(source.uri)![1]);
      R.useEffect(() => { mockLoads.push(id); onLoad?.(); }, [source.uri]); // eslint-disable-line react-hooks/exhaustive-deps
      return <View testID={`image-${id}`} />;
    },
  };
});
// NOTE: intentional stub — the stamp button is always in a tile, so its mounts count the tile's.
jest.mock('../../stamps/StampButton.tsx', () => {
  const R = require('react') as typeof import('react');
  return {
    StampButton: ({ entityId }: { entityId: string }) => {
      R.useEffect(() => { mockTileMounts[entityId] = (mockTileMounts[entityId] ?? 0) + 1; }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return null;
    },
  };
});
// NOTE: signer double — records each signature that is asked for and its width.
const mockSigned: { ref: string; width?: number }[] = [];
jest.mock('../../../lib/batchSignMedia', () => ({
  ...jest.requireActual('../../../lib/batchSignMedia'),
  batchSignUrls: async (refs: string[], transform?: { width?: number }) => {
    refs.forEach(ref => mockSigned.push({ ref, width: transform?.width }));
    return new Map(refs.map(ref => [ref, `https://storage.example.test/signed/${ref}?w=${transform?.width ?? 'original'}`]));
  },
}));

import { MasonryGrid } from '../MasonryGrid.tsx';
import type { MediaGridItem } from '../../../types/media.ts';

// The fixture of the simulator run: square pictures of 480 px, two columns.
const pictures = (count: number, base: string, side = 480) => Array.from({ length: count }, (_, i) => ({
  id: `pic-${i}`, mediaType: 'image', thumbnailUrl: `${base}pic-${i}.png`, posterUrl: null,
  width: side, height: side, durationMs: null, contentType: null, creatorId: 'c-1',
  locationLabel: null, placeId: null, viewCount: 0, qualifiedViewCount: 0,
  processingStatus: null, videoUrl: null,
}) as MediaGridItem);

const original = { window: Dimensions.get('window'), screen: Dimensions.get('screen') };
const setWindow = (width: number, height: number) => act(async () => {
  Dimensions.set({ window: { ...original.window, width, height }, screen: { ...original.screen, width, height } });
});
beforeEach(() => {
  mockLoads.length = 0;
  mockSigned.length = 0;
  for (const id of Object.keys(mockTileMounts)) delete mockTileMounts[id];
});
afterEach(async () => { await act(async () => { Dimensions.set(original); }); });

const scroller = () => screen.getByTestId('masonry-grid-scroll');
const open = (items: MediaGridItem[]) => render(
  <MasonryGrid items={items} loading={false} refreshing={false} onRefresh={() => {}} onLoadMore={() => {}} onTilePress={() => {}} />,
);
const layout = (width: number, height: number) => act(async () => {
  fireEvent(scroller(), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height } } });
});
/** Loads since the last call: how many, and the most for one picture. */
function takeLoads() {
  const per = new Map<number, number>();
  for (const id of mockLoads) per.set(id, (per.get(id) ?? 0) + 1);
  const result = { total: mockLoads.length, most: Math.max(0, ...per.values()) };
  mockLoads.length = 0;
  return result;
}

describe('MasonryGrid — picture loads', () => {
  // The simulator counted 14, 200 and 486 loads. Its counter ran on through
  // the whole test, and its "fast" part went up the list AND down again.
  it('loads each of 200 pictures at most once on each way through the list', async () => {
    const VIEWPORT = 435;
    const TILE = 183, GUTTER = 8;
    const ROW = TILE + GUTTER;
    await setWindow(390, 844);
    await open(pictures(200, 'file:///cache/'));
    await layout(390, VIEWPORT);
    const end = GUTTER + 100 * ROW + 24;
    const scrollTo = async (y: number) => {
      const offset = Math.min(y, end - VIEWPORT);
      await act(async () => {
        fireEvent.scroll(scroller(), { nativeEvent: {
          contentOffset: { x: 0, y: offset }, contentSize: { width: 390, height: end }, layoutMeasurement: { width: 390, height: VIEWPORT },
        } });
      });
      // Loading again is only avoidable if nothing on screen stays empty.
      for (let i = 0; i < 200; i++) {
        const top = GUTTER + Math.floor(i / 2) * ROW;
        if (top < offset + VIEWPORT && top + TILE > offset) expect(screen.queryByTestId(`image-${i}`)).not.toBeNull();
      }
    };
    const held = () => screen.queryAllByTestId(/^image-/).length;

    const opening = takeLoads();
    for (let y = 260; y < 19000; y += 260) await scrollTo(y);
    await scrollTo(22000);
    const slow = takeLoads();
    const heldAtEnd = held();
    for (let y = 18300; y >= 0; y -= 815) await scrollTo(y);
    await scrollTo(0);
    const up = takeLoads();
    for (let y = 960; y <= 20000; y += 960) await scrollTo(y);
    const down = takeLoads();
    await scrollTo(0);
    const jump = takeLoads();

    expect([opening.total, slow.total, up.total, down.total, jump.total]).toEqual([14, 186, 140, 148, 0]);
    expect([opening.most, slow.most, up.most, down.most]).toEqual([1, 1, 1, 1]);
    // Only the pictures released on the way down load again on the way up.
    expect(up.total).toBe(200 - heldAtEnd);
    expect(Object.values(mockTileMounts)).toEqual(Array(200).fill(1));
  });

  // Tablet and web: the tabs give the grid 720 pt of a wider window.
  it.each([
    ['public', 'https://img.example.test/'],
    ['private', 'post-media/owner-1/'],
  ])('asks for each %s picture once when the grid is narrower than the window', async (_kind, base) => {
    await setWindow(1180, 820);
    await open(pictures(40, base, 3024));
    await layout(720, 820);
    const loads = takeLoads();
    expect(loads.total).toBeGreaterThan(0);
    expect(loads.most).toBe(1);
    // Every signature is for the tile that is drawn (348 pt), never for the window's.
    const sizes = [...new Set(mockSigned.map(({ width }) => width))];
    expect(sizes).toEqual(base.startsWith('post-media') ? [PixelRatio.getPixelSizeForLayoutSize(348)] : []);
    expect(new Set(mockSigned.map(({ ref }) => ref)).size).toBe(mockSigned.length);
  });

  it('keeps public pictures when the grid gets another width, as in a split window', async () => {
    await setWindow(390, 844);
    await open(pictures(8, 'https://img.example.test/', 3024));
    await layout(390, 700);
    const first = takeLoads();
    expect(first).toEqual({ total: 8, most: 1 });
    await layout(700, 700);
    expect(screen.queryAllByTestId(/^image-/)).toHaveLength(8);
    await layout(390, 700);
    // The width of a tile is not part of a public address.
    expect(takeLoads().total).toBe(0);
  });
});
