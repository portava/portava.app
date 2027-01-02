/**
 * MediaViewer — the page dots have a slot of their own (census-media §40).
 *
 * ## What H8's renders showed
 *
 * §31.13 put the viewer's page dots on a 0.87 ink pill. The dots sat at
 * `bottom: max(insets.bottom + 80, 90)`, a fixed height that lands inside the
 * left column (author, caption, place chip, quick actions) whenever that
 * column is taller than ~70 px, which is always once a caption shows. Before
 * the pill the bare dots overlapped a caption line and the words showed
 * between them; the opaque pill hid them ("should", "honest version").
 *
 * ## What this pins
 *
 *   1. The dots and the overlay's bottom block (the two columns) are separate
 *      layers anchored to the screen's bottom edge.
 *   2. The dots' top edge — their `bottom` plus the pill's height, read from
 *      the pill's and the dots' own styles — is at or below the columns'
 *      bottom edge (the block's paddingBottom), with a gap, for a zero and an
 *      iOS home-indicator inset. The columns can then grow to any height
 *      without reaching the dots.
 *   3. With one item there are no dots and no slot is reserved.
 *   4. The pill keeps §31.13's backing (the fix is a slot, not a colour).
 */

import React from 'react';
import { Dimensions, FlatList, StyleSheet } from 'react-native';
import { render, screen, act, within } from '@testing-library/react-native';

// ── Module mocks ──────────────────────────────────────────────────────────────

// NOTE: intentional exhaustive stub — only the bottom inset matters here; the
// test sets it per case through mockInsets.
let mockInsets = { top: 0, bottom: 0, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => mockInsets,
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

let mockRouteId = 'm-1';
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => ({ id: mockRouteId }),
}));

// NOTE: intentional exhaustive stub — the viewer only reads userId.
jest.mock('../../../src/context/SessionContext.tsx', () => ({
  useSession: () => ({ userId: 'viewer-1', isAuthed: true }),
}));

// NOTE: intentional exhaustive stub — every flag off (the World shell's
// action rail is not drawn, as in the H8 renders).
jest.mock('../../../src/context/FeatureFlagsContext.tsx', () => ({
  useFeatureFlags: () => ({ isEnabled: () => false }),
}));

// NOTE: intentional exhaustive stub — the post read resolves with one post so
// the left column carries a caption, as on a device.
jest.mock('../../../src/services/mediaFeed.ts', () => ({
  fetchMediaFeedItemById: async (id: string) => ({
    ok: true,
    data: {
      id, videoUrl: null, posterUrl: null, caption: 'The staircase everyone photographs, and the one everyone should.',
      creator: { id: 'creator-1', username: 'maya.okafor', displayName: 'Maya Okafor', avatarUrl: null },
      place: { name: 'Palácio da Luz', city: 'Lisbon' },
      likeCount: 214, commentCount: 17, saveCount: 58, likedByMe: false, savedByMe: false, stampItCount: 0,
    },
  }),
}));

// NOTE: intentional exhaustive stub — save state is not under test.
jest.mock('../../../src/hooks/useMediaSave.ts', () => ({
  useMediaSave: () => ({ seed: () => {}, toggleSave: () => {}, isSaved: () => false, savedSet: {} }),
}));

// NOTE: intentional exhaustive stub — share analytics not under test.
jest.mock('../../../src/services/mediaInteractions.ts', () => ({
  recordMediaShare: async () => {},
}));

// This test is about where the columns and the dots sit, so everything drawn
// inside a column, or over the screen, is stubbed.
// NOTE: intentional exhaustive stub — the rail's stamp (its own network and
// animation) is content inside the right column.
jest.mock('../../../src/components/stamps/StampButton.tsx', () => ({
  StampButton: () => null,
}));
// NOTE: intentional exhaustive stub — the comment sheet is closed here.
jest.mock('../../../src/components/media/MediaCommentSheet.tsx', () => ({
  MediaCommentSheet: () => null,
}));
// NOTE: intentional exhaustive stub — the World shell's action rail is off.
jest.mock('../../../src/features/media/components/MediaActionRail.tsx', () => ({
  MediaActionRail: () => null,
}));
// NOTE: intentional exhaustive stub — the page's image is not under test.
jest.mock('../../../src/components/CachedImage', () => ({
  CachedImage: () => null,
}));
// NOTE: intentional exhaustive stub — the quick-action chips are content inside the left column.
jest.mock('../../../src/components/PlaceQuickActions.tsx', () => ({
  PlaceQuickActions: () => null,
}));

// NOTE: intentional exhaustive stub — no video plays in this test.
jest.mock('expo-av', () => {
  const { View } = require('react-native');
  return { Video: (props: object) => <View {...props} />, ResizeMode: { COVER: 'cover' } };
});

// NOTE: intentional exhaustive stub — the scrim is decoration.
jest.mock('expo-linear-gradient', () => {
  const { View } = require('react-native');
  return { LinearGradient: (props: object) => <View {...props} /> };
});

// ── Imports (after mocks) ─────────────────────────────────────────────────────

import MediaViewer from '../[id].tsx';
import { invalidateDiscoveryCaches } from '../../../src/services/discoveryViewerScope.ts';
import { setViewerContext, clearViewerContext, getViewerContext, type ViewerContextItem } from '../../../src/lib/viewerContext.ts';

function items(n: number): ViewerContextItem[] {
  return Array.from({ length: n }, (_, i) => ({ id: `m-${i + 1}`, posterUrl: null, thumbnailUrl: null, mediaType: 'image' as const }));
}

function num(v: unknown): number {
  return typeof v === 'number' ? v : 0;
}

async function renderViewer(n: number) {
  setViewerContext(items(n), 'm-1');
  await render(<MediaViewer />);
  // Let the post read (a resolved promise) land, so the left column carries its caption.
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

afterEach(() => {
  clearViewerContext();
  mockRouteId = 'm-1';
  mockInsets = { top: 0, bottom: 0, left: 0, right: 0 };
});

describe('MediaViewer — page dots sit in their own slot under the columns', () => {
  it.each([0, 34])('insets.bottom %i: the dots end below the columns, with a gap', async (insetBottom) => {
    mockInsets = { top: 0, bottom: insetBottom, left: 0, right: 0 };
    await renderViewer(8);
    expect(screen.getByText('The staircase everyone photographs, and the one everyone should.')).toBeTruthy();

    const dots = screen.getByTestId('viewer-page-dots');
    const block = screen.getByTestId('viewer-overlay-bottom');
    const ds = StyleSheet.flatten(dots.props.style);
    const bs = StyleSheet.flatten(block.props.style);

    // 1. Separate layers, both anchored to the screen's bottom edge.
    expect(ds.position).toBe('absolute');
    expect(bs.position).toBe('absolute');
    expect(bs.bottom).toBe(0);
    expect(within(block).queryByTestId('viewer-page-dots')).toBeNull();

    // The pill's height from its own styles: vertical padding plus its tallest dot.
    const pill = dots.children[0] as typeof dots;
    const ps = StyleSheet.flatten(pill.props.style);
    expect(ps.backgroundColor).toBe('rgba(17,17,15,0.87)'); // 4. §31.13's backing is kept
    const dotHeights = (pill.children as Array<typeof dots>).map((c) => num(StyleSheet.flatten(c.props.style).height));
    expect(dotHeights).toHaveLength(8);
    const pillHeight = num(ps.paddingTop ?? ps.paddingVertical ?? ps.padding) + Math.max(...dotHeights) + num(ps.paddingBottom ?? ps.paddingVertical ?? ps.padding);

    // 2. The dots' top edge is at least 4 px below the columns' bottom edge,
    //    and the dots stay clear of the home indicator.
    const dotsTop = num(ds.bottom) + pillHeight;
    expect(dotsTop + 4).toBeLessThanOrEqual(num(bs.paddingBottom));
    expect(num(ds.bottom)).toBeGreaterThanOrEqual(insetBottom);
  });

  it('one item: no dots, and no slot is reserved under the columns', async () => {
    await renderViewer(1);
    expect(screen.queryByTestId('viewer-page-dots')).toBeNull();
    const withOne = num(StyleSheet.flatten(screen.getByTestId('viewer-overlay-bottom').props.style).paddingBottom);
    clearViewerContext();
    await renderViewer(3);
    const withThree = num(StyleSheet.flatten(screen.getByTestId('viewer-overlay-bottom').props.style).paddingBottom);
    expect(withOne).toBeLessThan(withThree);
  });
});

// census-media §40.13 — the pill is capped at PAGE_DOTS_MAX (9) dots, so it
// never outgrows the left column, whatever the number of pages. The left column
// is the screen less 93 px (the web probe: 297.1 at 390, 282.1 at 375), so on
// the narrowest phone this app supports (320) it is 227 px.
const NARROWEST_LEFT_COLUMN = 320 - 93;

describe('MediaViewer — the page-dot pill never outgrows the left column', () => {
  const cases: Array<[number, string]> = [[8, 'm-1'], [9, 'm-9'], [10, 'm-1'], [48, 'm-1'], [48, 'm-25'], [200, 'm-100']];
  it.each(cases)('%i items, opened on %s', async (n, id) => {
    mockRouteId = id;
    setViewerContext(items(n), id);
    await render(<MediaViewer />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const pill = screen.getByTestId('viewer-page-dots').children[0] as ReturnType<typeof screen.getByTestId>;
    const ps = StyleSheet.flatten(pill.props.style);
    const all = (pill.children as Array<typeof pill>).map((c) => StyleSheet.flatten(c.props.style));
    expect(all).toHaveLength(n); // every page still has its dot in the tree
    const drawn = all.filter((st) => st.display !== 'none');
    expect(drawn).toHaveLength(Math.min(n, 9));
    const active = drawn.filter((st) => st.backgroundColor === '#fff');
    expect(active).toHaveLength(1); // the current page is drawn, and once
    expect(active[0].width).toBe(14); // and keeps its 14-px width
    const width = 2 * num(ps.paddingHorizontal) + drawn.reduce((w, st) => w + num(st.width), 0) + num(ps.gap) * (drawn.length - 1);
    expect(width).toBeLessThanOrEqual(NARROWEST_LEFT_COLUMN);
    // Up to 9 pages nothing changes; past 9 the drawn dots are the window of 9
    // around the current page, and a window edge with more pages beyond it is a
    // 3-px dot. (The page the viewer lands on is its own: under jest the pager's
    // viewability callback can move it, so the window is checked against the
    // active dot's actual index, not the one it was opened on.)
    const at = all.findIndex((st) => st.backgroundColor === '#fff');
    const start = Math.max(0, Math.min(at - 4, n - 9));
    const drawnIdx = all.map((st, i) => (st.display !== 'none' ? i : -1)).filter((i) => i >= 0);
    if (n > 9) expect(drawnIdx).toEqual(Array.from({ length: 9 }, (_, k) => start + k));
    const small = drawn.filter((st) => st.width === 3);
    if (n <= 9) expect(small).toHaveLength(0);
    else expect(small).toHaveLength((start > 0 ? 1 : 0) + (start + 9 < n ? 1 : 0));
  });
});

it('consumes the neighbor list only for the tapped destination and leaves a subsequent handoff intact', async () => {
  setViewerContext(items(3), 'm-2');
  const first = await render(<MediaViewer />);
  expect(screen.queryByTestId('viewer-page-dots')).toBeNull();
  expect(getViewerContext('m-2').items).toHaveLength(3);
  await first.unmount();
  mockRouteId = 'm-2';
  const second = await render(<MediaViewer />);
  expect(screen.getByTestId('viewer-page-dots')).toBeTruthy();
  expect(getViewerContext().items).toHaveLength(0);
  setViewerContext(items(4), 'm-4');
  await second.unmount();
  expect(getViewerContext('m-4').items).toHaveLength(4);
});

it('drops the full-screen neighbors when the viewer scope changes during playback', async () => {
  await renderViewer(3);
  expect(screen.getByTestId('viewer-page-dots')).toBeTruthy();
  await act(async () => { invalidateDiscoveryCaches(); });
  expect(screen.queryByTestId('viewer-page-dots')).toBeNull();
  expect(getViewerContext().items).toHaveLength(0);
});

it('follows a browser window that changes its width: pages as wide as it, and still the same one', async () => {
  const was = { window: Dimensions.get('window'), screen: Dimensions.get('screen') };
  const to = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => {});
  try {
    mockRouteId = 'm-3';
    setViewerContext(items(5), 'm-3');
    await render(<MediaViewer />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(to).not.toHaveBeenCalled();
    await act(async () => { Dimensions.set({ window: { ...was.window, width: 1280, height: 860 }, screen: was.screen }); });
    expect(to.mock.calls).toEqual([[{ offset: 2560, animated: false }]]);
  } finally {
    await act(async () => { Dimensions.set(was); });
    to.mockRestore();
  }
});
