/**
 * GridTile — the verified-location stamp stops short of the stamp disc
 * (census-media §40.14). One layout event, so one file
 * (.agents/memory/rntl-react19-renderer-budget.md).
 *
 * The stamp stands above the line at the tile's foot (left 12) and the disc in
 * its top corner (right 6). On a low tile the two share a band, and a wide
 * stamp would run under the disc: when both sat above the meta row the web
 * probe measured a -14 px gap idle, -26 with a four-digit count and -39 with a
 * six-digit one.
 *
 * Pinned here, for a verified tile with a long name:
 *   1. low tile, idle: the stamp's maxWidth leaves the disc's idle 44 px and an
 *      8-px gap;
 *   2. once the disc reports a wider layout (a count), the stamp's maxWidth
 *      follows it, still leaving the 8-px gap;
 *   3. the stamp's words are one line that shrinks inside it, so they never run
 *      out of a narrowed stamp;
 *   4. on a tall tile the two are apart, and the stamp is not cut for nothing;
 *   5. the long name is not printed twice, and a screen reader still gets it.
 */
import React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { render, screen, fireEvent, act, within } from '@testing-library/react-native';

// NOTE: intentional exhaustive stub — no video plays in this tile.
jest.mock('expo-av', () => {
  const { View } = require('react-native');
  return { Video: (props: object) => <View {...props} />, ResizeMode: { COVER: 'cover' } };
});
// NOTE: intentional stub — autoplay lifecycle not under test.
jest.mock('../../../hooks/useInViewAutoplay.ts', () => ({ useInViewAutoplay: () => {} }));
// NOTE: intentional stub — resize-mode calculation not under test.
jest.mock('../../../hooks/useSmartVideoFit.ts', () => ({
  useSmartVideoFit: () => ({ resizeMode: 'cover' as const, needsLetterbox: false, onReadyForDisplay: () => {} }),
}));
// NOTE: intentional stub — letterbox backdrop not under test.
jest.mock('../../ui/VideoBlurBackdrop.tsx', () => ({ VideoBlurBackdrop: () => null }));
// NOTE: intentional stub — poster image rendering not under test.
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({ DisplayMediaImage: () => null }));

import { GridTile } from '../GridTile.tsx';
import type { MediaGridItem } from '../../../types/media.ts';

// The usual text size. (React Native's jest setup says 2, at which a low tile has no room for the words.)
const usual = Dimensions.get('window');
beforeAll(async () => { await act(async () => { Dimensions.set({ window: { ...usual, fontScale: 1 }, screen: Dimensions.get('screen') }); }); });
afterAll(async () => { await act(async () => { Dimensions.set({ window: usual, screen: Dimensions.get('screen') }); }); });

const CELL_W = 190;
const LONG = 'Miradouro de Santa Luzia e Jardim Júlio de Castilho';

function stampWrap() {
  // The stamp's positioned wrapper: the words' grandparent (wrap > stamp > words).
  const words = screen.getByText('Verified here');
  return (words.parent as typeof words).parent as typeof words;
}

function gapToDisc(discWidth: number): number {
  const ws = StyleSheet.flatten(stampWrap().props.style);
  const ds = StyleSheet.flatten(screen.getByTestId('grid-tile-stamp-disc').props.style);
  expect(ws.position).toBe('absolute');
  expect(typeof ws.maxWidth).toBe('number');
  const stampRight = (ws.left as number) + (ws.maxWidth as number);
  const discLeft = CELL_W - (ds.right as number) - discWidth;
  return discLeft - stampRight;
}

const tile = (cellHeight: number, cellWidth = CELL_W) => (
    <GridTile
      item={{
        id: 'g-verified', mediaType: 'video', thumbnailUrl: 'https://example.com/a.jpg', posterUrl: 'https://example.com/a.jpg',
        width: 1080, height: 1440, durationMs: 42000, contentType: 'Viewpoint', creatorId: 'c-1',
        locationLabel: LONG, placeId: null, viewCount: 48200, qualifiedViewCount: 48200, processingStatus: null,
        videoUrl: null, locationVerified: true,
      } as MediaGridItem}
      index={0} cellWidth={cellWidth} cellHeight={cellHeight} onPress={() => {}}
    />
);

it('a long verified name: the stamp leaves the disc an 8-px gap, idle and once the disc widens', async () => {
  const { rerender } = await render(tile(107)); // a 16:9 picture

  // 3. One line of words, which shrinks with the stamp.
  const words = within(stampWrap()).getByText('Verified here');
  expect(StyleSheet.flatten(words.props.style).flexShrink).toBe(1);
  expect(words.props.numberOfLines).toBe(1);

  // 1. Idle: the disc is 44 wide.
  expect(gapToDisc(44)).toBeGreaterThanOrEqual(8);

  // 2. The disc reports the width it has with a four-digit count.
  await act(async () => {
    fireEvent(screen.getByTestId('grid-tile-stamp-disc'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 62.5, height: 44 } } });
  });
  expect(gapToDisc(62.5)).toBeGreaterThanOrEqual(8);

  // 5. The name is printed once, at the foot; the stamp says it to a screen reader.
  expect(screen.getAllByText(LONG)).toHaveLength(1);
  expect(within(stampWrap()).queryByText(LONG)).toBeNull();
  expect(screen.getByLabelText(`Verified here: ${LONG}`)).toBeTruthy();

  // 4. On a tall tile they do not share a band: the stamp may be as wide as the tile, within it.
  await rerender(tile(500));
  const tall = StyleSheet.flatten(stampWrap().props.style);
  expect((tall.left as number) + (tall.maxWidth as number)).toBeLessThanOrEqual(CELL_W - 8);
  expect(tall.maxWidth as number).toBeGreaterThan(CELL_W - 12 - 6 - 62.5 - 8);
});

it('a low tile on a narrow phone: the stamp shows its pin alone, never half of its words, and still says them', async () => {
  const { rerender } = await render(tile(93, 148));
  expect(screen.queryByText('Verified here')).toBeNull();
  expect(screen.getByLabelText(`Verified here: ${LONG}`)).toBeTruthy();

  // The same width with height to spare has room for the words.
  await rerender(tile(220, 148));
  expect(screen.getByText('Verified here')).toBeTruthy();
});
