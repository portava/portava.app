/**
 * GridTile — the poster asks for a rendition of the tile's own size.
 *
 * An image post's posterUrl is the uploaded original (up to 4096 px on its
 * long edge; the media worker makes no image thumbnail), and the grid drew it
 * in a ~192 pt tile. The tile now passes `thumbnailWidth` to
 * DisplayMediaImage, the private-media signer's existing resize path (the
 * same one ProfileCard and PlaceCard use): wide enough to `cover` the tile's
 * height at the image's aspect ratio, never wider than the original, and
 * nothing when the item's dimensions are unknown.
 *
 * Run with: pnpm --dir travel-buddy-standalone run test:component
 */
import React from 'react';
import { PixelRatio } from 'react-native';
import { render } from '@testing-library/react-native';

// NOTE: poster boundary spy — records what the tile asks the wrapper for.
const mockPosterProps: Array<{ uri: string | null | undefined; thumbnailWidth?: number }> = [];
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({
  DisplayMediaImage: (props: { uri?: string | null; thumbnailWidth?: number }) => {
    mockPosterProps.push({ uri: props.uri, thumbnailWidth: props.thumbnailWidth });
    return null;
  },
}));
// NOTE: controlled signing boundary for the video clip; records what is signed.
const mockHydrated: unknown[][] = [];
jest.mock('../../../services/mediaUrl.ts', () => ({
  useHydratedMedia: (refs: unknown[]) => { mockHydrated.push(refs); return { resolved: {}, loading: true }; },
}));
// NOTE: intentional stubs — playback, fit and backdrop are not under test.
jest.mock('expo-av', () => ({ Video: () => null, ResizeMode: { COVER: 'cover' } }));
jest.mock('../../../hooks/useInViewAutoplay.ts', () => ({ useInViewAutoplay: () => {} }));
jest.mock('../../../hooks/useSmartVideoFit.ts', () => ({
  useSmartVideoFit: () => ({ resizeMode: 'cover', needsLetterbox: false, onReadyForDisplay: () => {} }),
}));
// NOTE: intentional stub — the letterbox backdrop is not under test.
jest.mock('../../ui/VideoBlurBackdrop.tsx', () => ({ VideoBlurBackdrop: () => null }));

import { GridTile, posterRequestWidth } from '../GridTile.tsx';
import type { MediaGridItem } from '../../../types/media.ts';

function item(over: Partial<MediaGridItem>): MediaGridItem {
  return {
    id: 'g-1', mediaType: 'image', thumbnailUrl: null, posterUrl: 'post-media/u-1/original.jpg',
    width: 3024, height: 4032, durationMs: null, contentType: null, creatorId: 'c-1',
    locationLabel: null, placeId: null, viewCount: 0, qualifiedViewCount: 0,
    processingStatus: null, videoUrl: null, ...over,
  } as MediaGridItem;
}

beforeEach(() => {
  mockPosterProps.length = 0;
  mockHydrated.length = 0;
  // A 3x phone.
  jest.spyOn(PixelRatio, 'getPixelSizeForLayoutSize').mockImplementation((pt: number) => Math.round(pt * 3));
});
afterEach(() => jest.restoreAllMocks());

async function posterFor(it: MediaGridItem, cellWidth = 192, cellHeight = 256) {
  await render(<GridTile item={it} index={0} cellWidth={cellWidth} cellHeight={cellHeight} onPress={() => {}} />);
  return mockPosterProps[mockPosterProps.length - 1]!;
}

describe('GridTile — poster rendition width', () => {
  it('starts neither image nor clip requests for a deferred tile and then requests the sized poster', async () => {
    const clip = item({ mediaType: 'video', videoUrl: 'post-media/u-1/clip.mp4' });
    const tile = (loadMedia: boolean) => (
      <GridTile item={clip} index={0} cellWidth={192} cellHeight={256} loadMedia={loadMedia} onPress={() => {}} />
    );
    const ui = await render(tile(false));
    expect(mockPosterProps).toHaveLength(0);
    expect(mockHydrated.flat()).toHaveLength(0);
    await ui.rerender(tile(true));
    expect(mockPosterProps[mockPosterProps.length - 1]).toEqual({ uri: clip.posterUrl, thumbnailWidth: 576 });
  });

  it('asks for a tile-sized rendition of a large original (192 pt tile at 3x -> 576 px)', async () => {
    const p = await posterFor(item({}));
    expect(p.uri).toBe('post-media/u-1/original.jpg');
    expect(p.thumbnailWidth).toBe(576);
  });

  it('asks for enough width to cover the tile height for a landscape image', async () => {
    // 4032x3024 drawn with cover into 192x256 pt: scaled to 256 pt tall, 341.3 pt wide.
    const p = await posterFor(item({ width: 4032, height: 3024 }));
    expect(p.thumbnailWidth).toBe(342 * 3);
  });

  it('keeps the original when the item has no dimensions (cover could upscale a narrow rendition)', async () => {
    expect((await posterFor(item({ width: null, height: null }))).thumbnailWidth).toBeUndefined();
  });

  it('keeps the original when it is already no wider than the rendition', async () => {
    expect((await posterFor(item({ width: 480, height: 600 }))).thumbnailWidth).toBeUndefined();
  });

  it('sizes the video poster and leaves private playback to the playback owner', async () => {
    const p = await posterFor(item({
      mediaType: 'video', posterUrl: 'post-media/u-1/poster.jpg', thumbnailUrl: 'post-media/u-1/poster.jpg',
      videoUrl: 'post-media/u-1/clip.mp4', width: 1080, height: 1920,
    }), 192, 340);
    expect(p.uri).toBe('post-media/u-1/poster.jpg');
    // cover: 340 pt tall at 9:16 is 191.25 pt wide, so the tile width (192 pt) governs.
    expect(p.thumbnailWidth).toBe(576);
    // This branch accepts only loadable playback sources. The combined app also resolves private clips.
    expect(mockHydrated).toHaveLength(0);
  });

  it('follows the tile width when it changes (wider window)', async () => {
    expect((await posterFor(item({}), 297, 340)).thumbnailWidth).toBe(297 * 3);
  });

  it('rejects zero or negative sizes', () => {
    expect(posterRequestWidth({ width: 0, height: 100 }, 192, 256)).toBeUndefined();
    expect(posterRequestWidth({ width: 3024, height: 4032 }, 0, 256)).toBeUndefined();
  });
});
