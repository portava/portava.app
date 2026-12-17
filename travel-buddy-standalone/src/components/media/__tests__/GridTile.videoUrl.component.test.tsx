/**
 * GridTile.videoUrl.component.test.tsx
 *
 * Covers:
 *   1. When videoUrl is a relay URL, the Video component receives it as source.uri.
 *   2. When videoUrl is null (image tile), no Video component is rendered.
 *
 * Run with: pnpm --dir travel-buddy-standalone run test:component
 */

import React from 'react';
import { screen, render, act } from '@testing-library/react-native';

// ── expo-av — capture the source prop passed to Video ─────────────────────────
// NOTE: intentional spy — test asserts Video receives the relay URL as its source.
// Variable prefixed 'mock' so Jest hoisting can see it from the factory closure.
let mockPlayer: { shouldPlay: boolean; isMuted: boolean; isLooping: boolean };
let mockCapturedVideoSource: { uri: string } | null = null;
jest.mock('expo-av', () => {
  const React = require('react');
  const { View } = require('react-native');
  const Video = React.forwardRef((props: any, _ref: any) => {
    mockPlayer = props;
    mockCapturedVideoSource = props.source ?? null;
    return <View testID="expo-av-video" />;
  });
  Video.displayName = 'Video';
  return { Video, ResizeMode: { COVER: 'cover' } };
});

// ── useSmartVideoFit — stub returning fixed values ────────────────────────────
// NOTE: intentional stub — resize-mode calculation not under test.
jest.mock('../../../hooks/useSmartVideoFit.ts', () => ({
  useSmartVideoFit: () => ({
    resizeMode: 'cover' as const,
    needsLetterbox: false,
    onReadyForDisplay: () => {},
  }),
}));

// ── VideoBlurBackdrop — stub ──────────────────────────────────────────────────
// NOTE: intentional stub — letterbox backdrop not under test.
jest.mock('../../ui/VideoBlurBackdrop.tsx', () => ({
  VideoBlurBackdrop: () => null,
}));

// ── DisplayMediaImage — stub ──────────────────────────────────────────────────
// NOTE: intentional stub — poster image rendering not under test.
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({
  DisplayMediaImage: () => null,
}));

// lucide-react-native is covered by the global Proxy mock in jest.config moduleNameMapper.

// ── Helpers ───────────────────────────────────────────────────────────────────

import type { MediaGridItem } from '../../../types/media.ts';

const RELAY_VIDEO_URL =
  'https://relay.example.com/api/media/file/post-media/test-video.mp4';

function makeVideoItem(overrides: Partial<MediaGridItem> = {}): MediaGridItem {
  return {
    id: 'video-1',
    mediaType: 'video',
    thumbnailUrl: 'https://example.com/thumb.jpg',
    posterUrl: 'https://example.com/poster.jpg',
    width: 1080,
    height: 1920,
    durationMs: 12000,
    contentType: null,
    creatorId: 'creator-1',
    locationLabel: null,
    placeId: null,
    viewCount: 100,
    qualifiedViewCount: 80,
    processingStatus: null,
    videoUrl: RELAY_VIDEO_URL,
    ...overrides,
  };
}

function makeImageItem(): MediaGridItem {
  return {
    id: 'image-1',
    mediaType: 'image',
    thumbnailUrl: 'https://example.com/img.jpg',
    posterUrl: 'https://example.com/img.jpg',
    width: 1080,
    height: 1080,
    durationMs: null,
    contentType: null,
    creatorId: 'creator-1',
    locationLabel: null,
    placeId: null,
    viewCount: 50,
    qualifiedViewCount: 0,
    processingStatus: null,
    videoUrl: null,
  };
}

// ── Import (after mocks) ──────────────────────────────────────────────────────

import { GridTile } from '../GridTile.tsx';

// ─────────────────────────────────────────────────────────────────────────────

describe('GridTile — relay video URL prop-wiring', () => {
  beforeEach(() => {
    mockCapturedVideoSource = null;
  });

  afterEach(() => { jest.useRealTimers(); });

  it('starts immediately for a clip already on the initial screen', async () => {
    const item = makeVideoItem();
    await render(<GridTile item={item} index={0} cellWidth={120} cellHeight={160} onPress={() => {}} isVisible />);
    expect(screen.getByTestId('expo-av-video')).toBeTruthy();
    expect(mockPlayer.shouldPlay).toBe(true);
  });

  it('starts muted on load only in view and releases the player on exit', async () => {
    const item = makeVideoItem();
    const tile = (visible: boolean, value = item) => (
      <GridTile item={value} index={0} cellWidth={120} cellHeight={160} onPress={() => {}} isVisible={visible} />
    );
    jest.useFakeTimers();
    const advance = async (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
    const ui = await render(tile(false));
    await ui.rerender(tile(true));
    await advance(149);
    expect(screen.queryByTestId('expo-av-video')).toBeNull();
    await ui.rerender(tile(false));
    await advance(1);
    expect(mockCapturedVideoSource).toBeNull();
    expect(screen.queryByTestId('expo-av-video')).toBeNull();
    await ui.rerender(tile(true));
    await advance(149);
    expect(screen.queryByTestId('expo-av-video')).toBeNull();
    await advance(1);
    expect(screen.getByTestId('expo-av-video')).toBeTruthy();
    expect(mockCapturedVideoSource!.uri).toBe(RELAY_VIDEO_URL);
    expect(mockPlayer).toMatchObject({ shouldPlay: true, isMuted: true, isLooping: true });
    await ui.rerender(tile(false));
    expect(screen.queryByTestId('expo-av-video')).toBeNull();
    await ui.rerender(tile(true, makeVideoItem({ processingStatus: 'processing' })));
    expect(screen.queryByTestId('expo-av-video')).toBeNull();
    await ui.rerender(tile(true));
    await advance(150);
    expect(screen.getByTestId('expo-av-video')).toBeTruthy();
  });

  it('no Video component is rendered for an image tile (videoUrl is null)', async () => {
    const item = makeImageItem();

    await act(async () => {
      render(
        <GridTile
          item={item}
          index={0}
          cellWidth={120}
          cellHeight={160}
          onPress={() => {}}
          isVisible
        />,
      );
    });

    expect(screen.queryByTestId('expo-av-video')).toBeNull();
  });
});
