/**
 * GridFeed — "everything going on and more": the All view weaves events and hidden gems between the posts, and nothing
 * else about the grid changes. The other filters stay pure, a failed read of the city is not shown, and without a post
 * the city itself is the page.
 *
 * What is read and left out is useRoamWeave.component.test.tsx; order and places are roamWeave.test.ts.
 */
import React from 'react';
import { ScrollView } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

// NOTE: intentional stub — insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: exhaustive stub intentional — the reader of the posts has its own suites; each test sets what it answered.
let mockFeed: Record<string, unknown>;
jest.mock('../../../hooks/useGridFeed.ts', () => ({ useGridFeed: () => mockFeed }));
// NOTE: intentional stub — the reader of the city has its own suite; each test sets what it found.
let mockWeave: Record<string, unknown>;
const mockAsked: unknown[] = [];
jest.mock('../useRoamWeave.ts', () => ({ useRoamWeave: (options: unknown) => { mockAsked.push(options); return mockWeave; } }));
// NOTE: intentional stub — the store has its own suite; a test sets where one had read.
let mockOffset = 0;
jest.mock('../../../stores/mediaStore.ts', () => ({ useMediaStore: () => ({ getModeState: () => ({ scrollOffset: mockOffset }), setModeState: () => {} }) }));
// NOTE: intentional stub — the filters have their own suite.
jest.mock('../GridFilterBar.tsx', () => ({ GridFilterBar: () => null }));
const mockTile = (id: string, onPress?: () => void) => {
  const { Pressable } = require('react-native');
  return <Pressable testID={id} onPress={onPress} />;
};
// NOTE: intentional stub — only which tiles there are, and in which order, is under test.
jest.mock('../GridTile.tsx', () => ({ GridTile: ({ item, index, onPress }: any) => mockTile(`post-${item.id}`, () => onPress(item, index)) }));
// NOTE: intentional stub — as above; the tile has its own suite.
jest.mock('../RoamExtraTile.tsx', () => ({ RoamExtraTile: ({ extra }: any) => mockTile(`extra-${extra.key}`), extraTileHeight: () => 240 }));

import { GridFeed } from '../GridFeed.tsx';

const post = (id: string) => ({ id, mediaType: 'image', thumbnailUrl: null, posterUrl: null, width: 1080, height: 1350, videoUrl: null });
const posts = (count: number) => Array.from({ length: count }, (_, i) => post(String(i)));
const feed = (over: object = {}) => ({
  filter: 'all', setFilter: jest.fn(), items: posts(6), loading: false, error: null, loadFeed: async () => {}, loadMore: () => {}, continuePage: null, ...over,
});
const extras = (...keys: string[]) => keys.map(key => ({ key }));
const weave = (over: object = {}) => ({
  extras: extras('event:a', 'event:b', 'gem:c'), settled: true, now: 0, words: { count: 2, words: 'on now in Tokyo', live: false }, refresh: jest.fn(), ...over,
});
const shownExtras = () => screen.queryAllByTestId(/^extra-/).map(tile => tile.props.testID);
const shownPosts = () => screen.queryAllByTestId(/^post-/).map(tile => tile.props.testID).sort();

const push = jest.fn();
beforeEach(() => { push.mockClear(); router.push = push as typeof router.push; mockAsked.length = 0; mockFeed = feed(); mockWeave = weave(); });

describe('the All view', () => {
  it('stands events and gems between the posts, and every post is still there', async () => {
    await render(<GridFeed gems />);
    expect(shownPosts()).toEqual(posts(6).map(({ id }) => `post-${id}`));
    expect(shownExtras().sort()).toEqual(['extra-event:a', 'extra-event:b', 'extra-gem:c']);
    expect(mockAsked[0]).toEqual({ wanted: true, gems: true });
  });

  it('says what is on, from what was loaded, and opens Events', async () => {
    await render(<GridFeed />);
    const line = screen.getByRole('button', { name: '2 on now in Tokyo' });
    await fireEvent.press(line);
    expect(push).toHaveBeenCalledWith('/(tabs)/events');
  });

  it('shows the posts without them, and without an error, when the city could not be read', async () => {
    mockWeave = weave({ extras: [], words: null });
    await render(<GridFeed />);
    expect(shownPosts()).toHaveLength(6);
    expect(shownExtras()).toEqual([]);
    expect(screen.queryByTestId('roam-now-line')).toBeNull();
    expect(screen.queryByText(/couldn|try again|went wrong/i)).toBeNull();
  });

  it('is the city itself when nobody has posted yet', async () => {
    mockFeed = feed({ items: [] });
    await render(<GridFeed />);
    expect(shownExtras()).toHaveLength(3);
    expect(screen.queryByRole('header', { name: 'Nothing here yet' })).toBeNull();
    expect(screen.getByText('No posts yet. Be the first to post something.')).toBeTruthy();
  });

  it('is the empty page only when there is nothing on either', async () => {
    mockFeed = feed({ items: [] });
    mockWeave = weave({ extras: [], words: null });
    await render(<GridFeed />);
    expect(screen.getByRole('header', { name: 'Nothing here yet' })).toBeTruthy();
  });

  it('still says that the posts could not be loaded', async () => {
    mockFeed = feed({ items: [], error: 'Network request failed' });
    await render(<GridFeed />);
    expect(screen.getByRole('header', { name: 'No connection' })).toBeTruthy();
  });

  it('waits for the city before the first posts, and then for nothing', async () => {
    mockWeave = weave({ extras: [], settled: false });
    const ui = await render(<GridFeed />);
    expect(shownPosts()).toEqual([]);
    mockWeave = weave();
    await ui.rerender(<GridFeed />);
    expect(shownPosts()).toHaveLength(6);
    mockWeave = weave({ settled: false });
    await ui.rerender(<GridFeed />);
    expect(shownPosts()).toHaveLength(6);
  });

  it('lays nothing new above somebody who reads further down, and takes away at once what has to go', async () => {
    mockWeave = weave({ extras: extras('event:a', 'event:b') });
    const ui = await render(<GridFeed />);
    const scroll = (y: number) => act(async () => {
      fireEvent.scroll(screen.getByTestId('masonry-grid-scroll'), {
        nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 390, height: 4000 }, layoutMeasurement: { width: 390, height: 600 } },
      });
    });
    const clock = jest.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(10_000); await scroll(500);
      mockWeave = weave({ extras: extras('event:new', 'event:a') });
      await ui.rerender(<GridFeed />);
      expect(shownExtras()).toEqual(['extra-event:a']);
      clock.mockReturnValue(20_000); await scroll(0);
      expect(shownExtras().sort()).toEqual(['extra-event:a', 'extra-event:new']);
    } finally { clock.mockRestore(); }
  });
});

it('goes back to where one had read when the grid is there, and not while the posts still wait for the city', async () => {
  jest.useFakeTimers();
  mockOffset = 420;
  const scroll = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {});
  try {
    mockWeave = weave({ extras: [], settled: false });
    const ui = await render(<GridFeed />);
    await act(async () => { jest.advanceTimersByTime(100); });
    expect(scroll).not.toHaveBeenCalled();
    mockWeave = weave();
    await ui.rerender(<GridFeed />);
    await act(async () => { jest.advanceTimersByTime(100); });
    expect(scroll.mock.calls).toEqual([[{ y: 420, animated: false }]]);
  } finally { mockOffset = 0; scroll.mockRestore(); jest.useRealTimers(); }
});

it.each(['videos', 'photos', 'following', 'saved', 'nearby'])('the %s view is posts only', async (filter) => {
  mockFeed = feed({ filter });
  await render(<GridFeed gems />);
  expect(shownPosts()).toHaveLength(6);
  expect(shownExtras()).toEqual([]);
  expect(screen.queryByTestId('roam-now-line')).toBeNull();
  expect(mockAsked[0]).toEqual({ wanted: false, gems: true });
});

it('a tap on a post opens that post, whatever stands before it', async () => {
  await render(<GridFeed />);
  await fireEvent.press(screen.getByTestId('post-4'));
  expect(push).toHaveBeenCalledWith('/media-viewer/4');
});
