/** Where a stopped video of Watch says so in a word: at its caption, or on a low screen below the words, and only once. */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import type { MediaFeedItem } from '../../../types/media.ts';

let mockWindow = { width: 390, height: 844, scale: 2, fontScale: 1 }, mockBottom = 0;
// NOTE: intentional exhaustive stub, the size of the screen is under test.
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow }));
// NOTE: intentional exhaustive stub, only the router is needed.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() } }));
// NOTE: intentional stub, a phone without a notch, and with or without a bar for the finger below.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: mockBottom, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));
// NOTE: intentional exhaustive stub, no layover session.
jest.mock('../../../context/LayoverSessionContext.tsx', () => ({ useLayoverSessionContext: () => ({ session: null }) }));
// NOTE: intentional stub, following somebody is not under test.
jest.mock('../../../hooks/useFollow', () => ({
  useFollow: () => ({ isFollowing: false, loading: false, toggling: false, followsYou: false, followersCount: 0, followingCount: 0, toggle: jest.fn() }),
}));

import { WatchItemOverlay } from '../WatchItemOverlay.tsx';
import { WatchSlot } from '../WatchVideoControls.tsx';

const item = {
  id: 'video-1', videoUrl: 'https://example.com/v.mp4', posterUrl: null, duration: null,
  creator: { id: 'c-1', displayName: 'Jane Doe', username: 'janedoe', avatarUrl: null, isFollowing: false },
  caption: 'Sunset', hashtags: [], place: null, linkedEntity: null, audioLabel: null,
  likeCount: 1, commentCount: 2, saveCount: 3, likedByMe: false, savedByMe: false, stampItCount: 4,
} as unknown as MediaFeedItem;
const mockRoom = jest.fn();
const page = (saysPaused: boolean, captions: boolean) => <>
  {captions ? <WatchSlot id="video-1" part="cue"><Text>What is being said</Text></WatchSlot> : null}
  <WatchItemOverlay item={item} currentUserId="viewer-1" isSaved={false} onComment={jest.fn()} onSave={jest.fn()} onMore={jest.fn()} saysPaused={saysPaused} onRoom={mockRoom}
    stampGroupRef={React.createRef<View>()} stampVisualIsStamped={false} stampVisualCount={5} stampButtonStyle={{}} onStampPress={jest.fn()} />
</>;
const show = (saysPaused: boolean, captions: boolean) => render(page(saysPaused, captions));
const marks = () => screen.queryAllByTestId('watch-paused', { includeHiddenElements: true });
const placed = () => StyleSheet.flatten(marks()[0].props.style);

beforeEach(() => { mockWindow = { width: 390, height: 844, scale: 2, fontScale: 1 }; mockBottom = 0; mockRoom.mockClear(); });

it('at the edge of the caption, and not while it plays', async () => {
  const view = await show(false, true);
  expect(marks()).toHaveLength(0);
  await view.unmount();
  await show(true, true);
  expect(marks()).toHaveLength(1);
  expect(marks()[0]).toHaveTextContent('Paused');
  expect(placed()).not.toHaveProperty('position');
  expect(screen.getByText('What is being said')).toBeTruthy();
});

it.each([true, false])('on a low screen below the words, with captions or without (%s)', async captions => {
  mockWindow = { width: 320, height: 568, scale: 2, fontScale: 1 };
  await show(true, captions);
  expect(marks()).toHaveLength(1);
  expect(within(marks()[0]).getByText('Paused', { includeHiddenElements: true })).toBeTruthy();
  expect(placed()).toMatchObject({ position: 'absolute', top: '100%' });
});

it('with large text the two bars say it alone there, because that place does not grow', async () => {
  // Twice as large the word is 36 high, and at most 112 - 12 - 64 = 36 are free there, without any room around it.
  mockWindow = { width: 320, height: 568, scale: 2, fontScale: 2 };
  await show(true, false);
  expect(marks()).toHaveLength(1);
  expect(within(marks()[0]).queryByText('Paused', { includeHiddenElements: true })).toBeNull();
});

it('without captions it stands above the words, and below them when they reach up to the bars', async () => {
  await show(true, false);
  expect(marks()).toHaveLength(1);
  expect(placed()).not.toHaveProperty('position');
  // A long text that somebody has opened.
  await fireEvent(screen.getByTestId('watch-words'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 560 } } });
  expect(marks()).toHaveLength(1);
  expect(placed()).toMatchObject({ position: 'absolute', top: '100%' });
  // The list hears it too, and does not draw its large mark on them.
  expect(mockRoom).toHaveBeenLastCalledWith(expect.any(Number), 560 + 120);
});

it('below the words it ends above the bar of the tabs, also with a bar for the finger', async () => {
  mockWindow = { width: 360, height: 612, scale: 2, fontScale: 1 };
  mockBottom = 34;
  await show(true, false);
  const { marginTop, paddingVertical } = placed();
  // The words end 134 above the edge, and the bar of the tabs begins at 34 + 12 + 64.
  expect(Number(marginTop) + 2 * Number(paddingVertical) + 18).toBeLessThanOrEqual(134 - 110);
});

it('captions that are switched on close the text that was open, so that they do not lie on it', async () => {
  const view = await render(page(false, false));
  await fireEvent.press(screen.getByText('Sunset'));
  const text = () => screen.getByText('Sunset').props.numberOfLines;
  expect(text()).toBeUndefined();
  await view.rerender(page(false, true));
  expect(text()).toBeGreaterThan(0);
  // Whoever opens it now means it.
  await fireEvent.press(screen.getByText('Sunset'));
  expect(text()).toBeUndefined();
});
