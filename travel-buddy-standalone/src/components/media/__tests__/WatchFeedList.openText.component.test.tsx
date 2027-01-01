/** The list of Watch around a text that is open over a video, and around what floats over its top. */
import React from 'react';
import { Dimensions, FlatList, Platform, StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { MediaFeedItem } from '../../../types/media.ts';

// NOTE: intentional stub, there is no navigation in Jest.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() }, useFocusEffect: () => {} }));
// NOTE: intentional stub, the insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stub, no flag is on.
jest.mock('../../../context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => false, loading: false }) }));
// NOTE: intentional stub, the player has its own tests.
jest.mock('../WatchVideoCell.tsx', () => ({ WatchVideoCell: () => null }));
type Told = { inSight?: boolean; barsEnd?: number; onTextTouch?: (touching: boolean) => void; onRoom: (barsEnd: number, wordsReach: number) => void };
const mockTold: Record<string, Told> = {};
jest.mock('../WatchItemOverlay.tsx', () => ({ ...jest.requireActual('../WatchItemOverlay.tsx'), WatchItemOverlay: (props: Told & { item: { id: string } }) => { mockTold[props.item.id] = props; return null; } }));
// NOTE: intentional stub, the sheet has its own tests.
jest.mock('../RouteItPlaceSheet.tsx', () => ({ RouteItPlaceSheet: () => null }));

import { WatchFeedList } from '../WatchFeedList.tsx';

const video = (id: string) => ({
  id, videoUrl: `https://example.com/${id}.mp4`, posterUrl: null, duration: null, creator: { id: 'creator', displayName: 'Test', username: 'test', avatarUrl: null },
  caption: '', hashtags: [], place: null, linkedEntity: null, audioLabel: null, likeCount: 0, commentCount: 0, saveCount: 0, likedByMe: false, savedByMe: false,
}) as unknown as MediaFeedItem;
const VIDEOS = [video('first'), video('second')], nothing = () => {};
const list = (over: Partial<React.ComponentProps<typeof WatchFeedList>> = {}) => (
  <WatchFeedList items={VIDEOS} activeIndex={0} autoplayOnView onActiveIndexChange={nothing} onEndReached={nothing} onComment={nothing} onSave={nothing} onMore={nothing} savedSet={{}} {...over} />
);
const page = () => screen.container.queryAll(node => node.type === 'RCTScrollView')[0].props;
const scrolls = () => page().scrollEnabled;
const system = Platform.OS;
afterEach(() => { Object.defineProperty(Platform, 'OS', { value: system, configurable: true }); jest.restoreAllMocks(); });

it('tells every video whether it is in sight, and where the bars end', async () => {
  await render(list({ barsEnd: 231 }));
  expect([mockTold.first.inSight, mockTold.second.inSight, mockTold.first.barsEnd]).toEqual([true, false, 231]);
  await screen.rerender(list({ barsEnd: 231, activeIndex: 1 }));
  expect([mockTold.first.inSight, mockTold.second.inSight]).toEqual([false, true]);
});

it('on an iPhone it stands still as long as a finger is on the text, and lies on its video again after that', async () => {
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
  const to = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(nothing);
  await render(list({ activeIndex: 1 }));
  expect(scrolls()).toBe(true);
  // A text that only closes moves nothing.
  await act(async () => { mockTold.second.onTextTouch!(false); });
  expect(to).not.toHaveBeenCalled();
  await act(async () => { mockTold.second.onTextTouch!(true); });
  expect(scrolls()).toBe(false);
  await act(async () => { mockTold.second.onTextTouch!(false); });
  expect(scrolls()).toBe(true);
  expect(to).toHaveBeenCalledWith({ offset: Dimensions.get('window').height, animated: true });
});

it('on Android nothing is held: the text takes the drag before the list can', async () => {
  Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
  await render(list());
  expect(mockTold.first.onTextTouch).toBeUndefined();
});

it('the large mark of a stopped video hangs below what floats over the top, and never on it', async () => {
  await render(list({ barsEnd: 316 }));
  const { height } = Dimensions.get('window');
  await act(async () => { mockTold.first.onRoom(height * 0.5, 0); });
  await fireEvent(screen.getByRole('button', { name: 'Pause video' }), 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
  expect(Number(StyleSheet.flatten(screen.getByTestId('watch-pause-mark').props.style).paddingTop)).toBeGreaterThanOrEqual(height * 0.5 + 12);
});
