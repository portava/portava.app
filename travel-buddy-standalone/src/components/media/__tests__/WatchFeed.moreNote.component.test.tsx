/** "Couldn't load more videos" hangs right below the choice of the feed, and the page tells the videos where that ends. */
import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

let mockWindow = { width: 390, height: 844, scale: 2, fontScale: 1 };
// NOTE: intentional exhaustive stub, the size of the screen is under test.
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow }));
const mockFlagsOn = new Set<string>();
// NOTE: intentional exhaustive stub, each case sets the flags it is about.
jest.mock('../../../context/FeatureFlagsContext', () => ({ useFeatureFlags: () => ({ isEnabled: (key: string) => mockFlagsOn.has(key), loading: false }) }));
// NOTE: intentional exhaustive stub, a phone without a notch.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
const mockFeed = {
  feedType: 'for_you', setFeedType: jest.fn(), items: [{ id: 'v1' }], loading: false, error: null as string | null, activeIndex: 0,
  setActiveIndex: jest.fn(), loadFeed: jest.fn(), loadMore: jest.fn(), continuePage: null as null | (() => void), manual: false,
};
// NOTE: intentional exhaustive stub, the state of the feed is the input here.
jest.mock('../../../hooks/useWatchFeed.ts', () => ({ useWatchFeed: () => mockFeed }));
// NOTE: intentional exhaustive stub, saving is not under test.
jest.mock('../../../hooks/useMediaSave.ts', () => ({ useMediaSave: () => ({ savedSet: {}, seed: jest.fn(), setSaved: jest.fn() }) }));
// NOTE: intentional exhaustive stub, the viewer is not under test.
jest.mock('../../../hooks/usePrivateSurfaceKey.ts', () => ({ usePrivateSurfaceKey: () => 'viewer' }));
// NOTE: intentional exhaustive stub, the viewer is not under test.
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'u-1' }) }));
let mockBarsEnd: number | undefined;
// NOTE: intentional exhaustive stub, the list has its own tests. What it is told counts here.
jest.mock('../WatchFeedList.tsx', () => ({ WatchFeedList: ({ barsEnd }: { barsEnd?: number }) => { mockBarsEnd = barsEnd; return null; } }));
// NOTE: intentional exhaustive stub, the sheets are closed.
jest.mock('../MediaCommentSheet.tsx', () => ({ MediaCommentSheet: () => null }));
// NOTE: intentional exhaustive stub, the sheets are closed.
jest.mock('../MediaMoreMenu.tsx', () => ({ MediaMoreMenu: () => null }));
// NOTE: intentional exhaustive stub, the sheets are closed.
jest.mock('../WhyThisSheet.tsx', () => ({ WhyThisSheet: () => null }));

import { WatchFeed } from '../WatchFeed.tsx';
import { displayWidth } from '../../../theme/brand.ts';

const BARS = 56 + 4 + 44 + 8; // the header, the mode selector, and the gap below it
const measured = (testID: string, height: number) => fireEvent(screen.getByTestId(testID), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 200, height } } });
const note = () => StyleSheet.flatten(screen.getByTestId('watch-feed-more').props.style);

beforeEach(() => {
  mockWindow = { width: 390, height: 844, scale: 2, fontScale: 1 }; mockFlagsOn.clear(); mockBarsEnd = undefined;
  Object.assign(mockFeed, { error: null, continuePage: null, manual: false }); jest.clearAllMocks();
});

it('without either the videos have the room up to the mode selector', async () => {
  await render(<WatchFeed />);
  expect(mockBarsEnd).toBe(BARS);
});

it('with the choice of a feed they begin below that', async () => {
  mockFlagsOn.add('MEDIA_FOLLOWING_ENABLED');
  await render(<WatchFeed />);
  expect(mockBarsEnd).toBe(BARS + 52);
  await measured('watch-feed-toggle-bar', 60);
  expect(mockBarsEnd).toBe(BARS + 60);
});

it.each([[390, 844], [320, 568]])('the note stands right below the choice at %dx%d, clear of the rail, and the videos begin below the note', async (width, height) => {
  mockWindow = { ...mockWindow, width, height };
  mockFlagsOn.add('MEDIA_FOLLOWING_ENABLED');
  const again = jest.fn();
  Object.assign(mockFeed, { error: 'HTTP 500', continuePage: again });
  await render(<WatchFeed />);
  await measured('watch-feed-toggle-bar', 52); await measured('watch-feed-more', 72);
  const { top, left, maxWidth } = note();
  expect(top).toBe(BARS + 52);
  expect(mockBarsEnd).toBe(BARS + 52 + 72 + 8);
  expect(Number(left) + Number(maxWidth)).toBeLessThanOrEqual(width - 16 - 71); // "Compass" is 71 wide
  expect(screen.getByText('Couldn’t load more videos.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  expect(again).toHaveBeenCalledTimes(1);
});

it('with large text the note stands above its button and not in a narrow column beside it', async () => {
  Object.assign(mockFeed, { error: 'HTTP 500', continuePage: jest.fn() });
  const view = await render(<WatchFeed />);
  expect(note().flexDirection).toBe('row');
  await view.unmount();
  mockWindow = { ...mockWindow, fontScale: 2 };
  await render(<WatchFeed />);
  expect(note().flexDirection).toBeUndefined();
});

it.each([[320, 568], [375, 667], [390, 844]])('with twice the text the choice of a feed at %dx%d stands at the left and ends before the rail', async (width, height) => {
  mockWindow = { width, height, scale: 2, fontScale: 2 };
  mockFlagsOn.add('MEDIA_FOLLOWING_ENABLED');
  await render(<WatchFeed />);
  expect(StyleSheet.flatten(screen.getByTestId('watch-feed-toggle-bar').props.style)).toMatchObject({ alignItems: 'flex-start' });
  // What a browser drew: 0.96 of what `displayWidth` counts, and the room beside each name.
  const drawn = ['For You', 'Following'].reduce((sum, name) => {
    const print = StyleSheet.flatten(screen.getByText(name).props.style).fontSize * 2;
    expect(print).toBeGreaterThanOrEqual(15);
    return sum + displayWidth(name) * 0.96 * print + 2 * 6;
  }, 0);
  expect(16 + 2 * 4 + drawn).toBeLessThanOrEqual(width - 16 - 102); // the rail is 102 wide at the most
});
