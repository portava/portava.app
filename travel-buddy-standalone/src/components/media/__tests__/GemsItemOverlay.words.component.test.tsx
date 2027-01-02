/**
 * The words over a gem: a long text opens in the room below the filters and scrolls there, and on a low screen the name
 * of the place and the person make way for it. Before, it grew up under the filters and could not be read from its
 * beginning. What the phone would measure is told to the words here.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

let mockWindow = { width: 320, height: 568, scale: 2, fontScale: 1 };
// NOTE: intentional exhaustive stub, the size of the screen is under test.
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow }));
// NOTE: intentional exhaustive stub, a phone without a notch.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }), SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children }));
// NOTE: intentional exhaustive stub, no layover session.
jest.mock('../../../context/LayoverSessionContext.tsx', () => ({ useLayoverSessionContext: () => ({ session: null }) }));
// NOTE: intentional exhaustive stub, the buttons of the place are not under test.
jest.mock('../../PlaceQuickActions.tsx', () => ({ PlaceQuickActions: () => null }));

import { GemsItemOverlay } from '../GemsItemOverlay.tsx';
import type { GemsFeedItem } from '../../../hooks/useGemsFeed.ts';

const LONG = 'Eight stools, one turntable. The owner picks the record, you pick the whisky. '.repeat(6).trim(), NAME = 'The staircase bar behind Shimokitazawa station';
const gem = (caption: string) => ({
  id: 'gem-1', sourceType: 'gem', gemId: 'gem-1', caption, tags: [], createdAt: '2026-09-15T09:00:00.000Z',
  creator: { id: 'c-1', username: 'ona.sample', displayName: 'Ona Sample', avatarUrl: null },
  media: [], stats: { viewCount: null, likeCount: 1, saveCount: 2, commentCount: null },
  location: { name: NAME, city: 'Tokyo', country: 'Japan', canonicalPlaceId: null, placeType: 'nightlife', isVerified: false, lat: null, lng: null },
  viewerState: { hasLiked: false, hasSaved: false, isFollowingCreator: null, hasFollowRequestPending: false },
}) as unknown as GemsFeedItem;
const look = (node: { props: { style?: unknown } }) => StyleSheet.flatten(node.props.style as never) as Record<string, number>;
const high = (node: Parameters<typeof fireEvent>[0], height: number, width = mockWindow.width - 100) => fireEvent(node, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height } } });
const FILTERS_END = 208, FOOT = 96;

/** As a phone would measure the closed words: the name in `lines` lines of 25, the row of the person 40, the text in one or two lines with "Show more". */
async function measure({ whole, text, name, rest }: { whole: number; text: number; name: number; rest: number }) {
  await high(screen.getAllByText(LONG, { includeHiddenElements: true }).find(node => look(node).opacity === 0)!, whole);
  await high(screen.getByTestId('watch-text').parent!, text);
  await high(screen.getByText(NAME).parent!, name);
  await high(screen.getByText('Ona Sample').parent!.parent!.parent!, 40);
  await high(screen.getByTestId('gems-bottom-content'), rest + text + name, mockWindow.width);
}

it('a text that all stands there has nothing to open', async () => {
  await render(<GemsItemOverlay item={gem('Go before nine.')} barsEnd={FILTERS_END} />);
  await high(screen.getAllByText('Go before nine.', { includeHiddenElements: true }).at(-1)!, 22);
  expect(screen.getByText('Go before nine.')).toBeTruthy();
  expect(screen.queryByText('Show more')).toBeNull();
});

it.each([
  ['a low phone', { width: 320, height: 568 }, { whole: 418, text: 43, name: 75, rest: 148 + FOOT }, true],
  ['a usual phone', { width: 390, height: 844 }, { whole: 264, text: 65, name: 50, rest: 160 + FOOT }, false],
] as const)('an opened text stays below the filters and scrolls: %s', async (_name, size, closed, makesWay) => {
  mockWindow = { ...size, scale: 2, fontScale: 1 };
  const touch = jest.fn();
  await render(<GemsItemOverlay item={gem(LONG)} barsEnd={FILTERS_END} onTextTouch={touch} />);
  await measure(closed);
  await fireEvent.press(screen.getByText('Show more'));
  const room = look(screen.getByTestId('watch-text-page')).maxHeight;
  // The person and all but one line of the name step aside, and come back with "Show less".
  expect(!screen.queryByText('Ona Sample')).toBe(makesWay);
  expect(screen.getByText(NAME).props.numberOfLines === 1).toBe(makesWay);
  const others = makesWay ? closed.rest - 40 - 12 + 25 : closed.rest + closed.name;
  expect(others + room + 24).toBeLessThanOrEqual(size.height - FILTERS_END);
  expect(room).toBeGreaterThanOrEqual(3 * 22);
  if (room < closed.whole) {
    expect(room % 22).toBe(11); // half a line says that it goes on
    await fireEvent(screen.getByTestId('watch-text-page'), 'touchStart'); expect(touch).toHaveBeenLastCalledWith(true);
    await fireEvent(screen.getByTestId('watch-text-page'), 'touchEnd'); expect(touch).toHaveBeenLastCalledWith(false);
  }
  await fireEvent.press(screen.getByText('Show less'));
  expect(screen.getByText('Ona Sample')).toBeTruthy();
  expect(screen.getByText('Show more')).toBeTruthy();
});

it('on a low phone the name takes no more than the filters leave, and the buttons stand closer together', async () => {
  mockWindow = { width: 320, height: 568, scale: 2, fontScale: 1 };
  await render(<GemsItemOverlay item={gem(LONG)} barsEnd={FILTERS_END} />);
  await measure({ whole: 418, text: 43, name: 75, rest: 148 + FOOT });
  expect(screen.getByText(NAME).props.numberOfLines).toBe(2);
  expect(look(screen.getByTestId('gems-action-rail')).gap).toBe(4);
});
