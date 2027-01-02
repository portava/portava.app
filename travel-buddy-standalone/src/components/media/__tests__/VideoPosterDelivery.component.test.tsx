import React from 'react';
import { Platform } from 'react-native';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react-native';
import { _resetBatchSignCache, _setTestSignTokenProvider } from '../../../lib/batchSignMedia.ts';
import {
  _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession, invalidateDiscoveryCaches,
} from '../../../services/discoveryViewerScope.ts';
import * as apiToken from '../../../services/apiToken.ts';
import { notifyMediaCredentialsChanged } from '../../../hooks/useMediaScopeKey.ts';
import { GridTile } from '../GridTile.tsx';
import { WatchVideoCell } from '../WatchVideoCell.tsx';
import { SharedVideoPlayer } from '../../ui/SharedVideoPlayer.tsx';
import { VideoBlurBackdrop } from '../../ui/VideoBlurBackdrop.tsx';
import type { MediaGridItem } from '../../../types/media.ts';

// Probe only the native views. Signing, viewer changes and image hydration are real.
const mockBindings: Array<{ uri: string; cachePolicy: string; blurRadius?: number }> = [];
jest.mock('expo-image', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    Image: ({ source, cachePolicy, blurRadius }: any) => {
      mockBindings.push({ uri: source.uri, cachePolicy, blurRadius });
      return React.createElement(View, { testID: 'poster-binding', source, cachePolicy, blurRadius });
    },
  };
});
let mockStatus: ((status: object) => void) | undefined;
jest.mock('expo-av', () => {
  const React = require('react');
  const { View } = require('react-native');
  const Video = React.forwardRef(({ onPlaybackStatusUpdate }: any, ref: React.Ref<any>) => {
    mockStatus = onPlaybackStatusUpdate;
    const ok = async () => {};
    React.useImperativeHandle(ref, () => ({ playAsync: ok, pauseAsync: ok, setStatusAsync: ok, setPositionAsync: ok }), []);
    return React.createElement(View, { testID: 'player' });
  });
  Video.displayName = 'Video';
  return { Video, ResizeMode: { COVER: 'cover', CONTAIN: 'contain' } };
});
let mockLetterbox = true;
// NOTE: Drive the two outcomes of the fit calculation without a physical decoder.
jest.mock('../../../hooks/useSmartVideoFit.ts', () => ({
  useSmartVideoFit: () => ({ resizeMode: mockLetterbox ? 'contain' : 'cover', needsLetterbox: mockLetterbox, onReadyForDisplay: () => {} }),
}));

const ref = 'post-media/owner/poster.jpg';
const clip = 'https://cdn.example.test/clip.mp4';
const oldFetch = globalThis.fetch;
const oldBase = process.env.EXPO_PUBLIC_API_BASE_URL;
let owner: string | null;
let refusal: boolean;
const requests: Array<{ urls: string[]; transform?: { width: number } }> = [];
const image = (id: string) => 'https://images.example.test/' + id + '/authorized.jpg';
function viewer(id: string | null) {
  owner = id;
  setDiscoveryViewerFromSession(id);
}
beforeEach(() => {
  mockBindings.length = 0;
  requests.length = 0;
  mockLetterbox = true;
  refusal = false;
  mockStatus = undefined;
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  viewer('first');
  _setTestSignTokenProvider(async () => owner ? 'header.' + btoa(JSON.stringify({ sub: owner })) + '.synthetic' : null);
  globalThis.fetch = async (url, options) => {
    if (!String(url).endsWith('/api/media/sign')) throw new Error('Unexpected endpoint');
    const body = JSON.parse(String(options?.body));
    requests.push(body);
    const signed = { [ref]: owner && !refusal ? image(owner) : null };
    return { ok: true, status: 200, json: async () => ({ signed, ttlSeconds: 3600 }) } as Response;
  };
});
afterEach(async () => {
  await cleanup();
  _setTestSignTokenProvider(null);
  _resetBatchSignCache();
  _resetDiscoveryViewerScopeForTests();
  globalThis.fetch = oldFetch;
  if (oldBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = oldBase;
});

function grid() {
  const item = {
    id: 'video', mediaType: 'video', posterUrl: ref, videoUrl: clip,
    width: 1920, height: 1080, viewCount: 0, creatorId: 'owner',
  } as MediaGridItem;
  return <GridTile item={item} index={0} cellWidth={192} cellHeight={240} onPress={() => {}} isVisible />;
}
function assertNoRawImage(node: any) {
  if (!node) return;
  if (Array.isArray(node)) { node.forEach(assertNoRawImage); return; }
  if (node.type === 'Image' || node.type === 'img') {
    expect(node.props.source?.uri ?? node.props.src).not.toBe(ref);
  }
  node.children?.forEach(assertNoRawImage);
}
function expectPoster(uri: string, blurred: boolean) {
  assertNoRawImage(screen.toJSON());
  const { props } = screen.getByTestId('poster-binding', { includeHiddenElements: true });
  expect(props.source.uri).toBe(uri);
  expect(props.cachePolicy).toBe('none');
  expect(!!props.blurRadius).toBe(blurred);
}

it('Grid keeps one authorized, sized poster when a video becomes letterboxed', async () => {
  mockLetterbox = false;
  await render(grid());
  await waitFor(() => expectPoster(image('first'), false));
  mockLetterbox = true;
  await screen.rerender(grid());
  expectPoster(image('first'), true);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.transform?.width).toBeGreaterThanOrEqual(192);
  expect(mockBindings.every(b => b.uri === image('first') && b.cachePolicy === 'none')).toBe(true);
});

it.each(['Watch', 'shared'])('%s uses one authorized poster before and during playback', async player => {
  await render(player === 'Watch'
    ? <WatchVideoCell id="video" videoUrl={clip} posterUrl={ref} isActive isMuted onProgress={jest.fn()} />
    : <SharedVideoPlayer uri={clip} poster={ref} />);
  await waitFor(() => expectPoster(image('first'), false));
  expect(mockStatus).toBeDefined();
  await act(async () => { mockStatus!({ isLoaded: true, isPlaying: true, isBuffering: false, positionMillis: 1, durationMillis: 9000 }); });
  await waitFor(() => expectPoster(image('first'), true));
  expect(requests.flatMap(call => call.urls)).toEqual([ref]);
  expect(mockBindings.every(b => b.uri === image('first') && b.cachePolicy === 'none')).toBe(true);
});

it('drops the previous viewer immediately and withholds a refused, signed-out or absent backdrop', async () => {
  await render(<VideoBlurBackdrop uri={ref} />);
  await waitFor(() => expectPoster(image('first'), true));
  expect(screen.queryByTestId('poster-binding')).toBeNull(); // Decorative content stays out of the accessibility tree.
  mockBindings.length = 0;
  await act(async () => { viewer('second'); });
  await waitFor(() => expectPoster(image('second'), true));
  expect(mockBindings.every(b => b.uri === image('second'))).toBe(true);
  refusal = true;
  await act(async () => { invalidateDiscoveryCaches(); });
  expect(screen.queryByTestId('poster-binding', { includeHiddenElements: true })).toBeNull();
  expect(screen.queryByRole('button', { includeHiddenElements: true })).toBeNull();
  expect(screen.queryByText('Image unavailable', { includeHiddenElements: true })).toBeNull();
  await act(async () => { viewer(null); });
  expect(screen.queryByTestId('poster-binding', { includeHiddenElements: true })).toBeNull();
  await screen.rerender(<VideoBlurBackdrop uri={null} />);
  expect(screen.queryByTestId('poster-binding', { includeHiddenElements: true })).toBeNull();
  expect(requests).toHaveLength(3);
});

it('keeps public posters available without private signing', async () => {
  await render(<VideoBlurBackdrop uri="https://cdn.example.test/public.jpg" />);
  const { props } = screen.getByTestId('poster-binding', { includeHiddenElements: true });
  expect(props.source.uri).toBe('https://cdn.example.test/public.jpg');
  expect(props.blurRadius).toBe(Platform.OS === 'ios' ? 28 : Platform.OS === 'web' ? 22 : 10);
  expect(requests).toHaveLength(0);
});

it('ignores a late first audience when a different viewer has already loaded the same poster', async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const send = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    const response = await send(...args);
    if (requests.length === 1) await pending;
    return response;
  };
  await render(<VideoBlurBackdrop uri={ref} />);
  await waitFor(() => expect(requests).toHaveLength(1));
  assertNoRawImage(screen.toJSON());
  expect(mockBindings).toHaveLength(0);
  await act(async () => { viewer('second'); });
  await waitFor(() => expectPoster(image('second'), true));
  await act(async () => { release(); });
  expectPoster(image('second'), true);
  expect(mockBindings.every(b => b.uri === image('second'))).toBe(true);
});


// This checkout keeps a 10% margin on short grants, five minutes on long ones.
it.each([
  [3600, 0, 1], [3600, 3_300_000, 2],
  [300, 0, 1], [300, 269_999, 1], [300, 270_000, 2],
])('Watch reauthorizes the saved poster (TTL %i s, elapsed %i ms, %i sign calls)', async (ttlSeconds, elapsed, calls) => {
  const start = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(start);
  const originalStorage = process.env.EXPO_PUBLIC_SUPABASE_URL;
  process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://storage.example.test';
  const saved = 'https://storage.example.test/storage/v1/object/sign/' + ref + '?token=fixture';
  const canonical = 'https://storage.example.test/storage/v1/object/public/' + ref;
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    requests.push(body);
    const signed = { [canonical]: image('first') };
    return { ok: true, status: 200, json: async () => ({ signed, ttlSeconds }) } as Response;
  };
  try {
    await render(<WatchVideoCell id="watch" videoUrl={clip} posterUrl={saved} isActive isMuted onProgress={jest.fn()} />);
    await waitFor(() => expectPoster(image('first'), false));
    clock.mockReturnValue(start + elapsed);
    await act(async () => { mockStatus!({ isLoaded: true, isPlaying: true, isBuffering: false, positionMillis: 5 }); });
    await waitFor(() => expectPoster(image('first'), true));
    expect(requests.flatMap(r => r.urls)).toEqual(Array(calls).fill(canonical));
    expect(mockBindings.every(p => p.uri === image('first') && p.cachePolicy === 'none')).toBe(true);
  } finally {
    clock.mockRestore();
    if (originalStorage === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_URL;
    else process.env.EXPO_PUBLIC_SUPABASE_URL = originalStorage;
  }
});

it('binds the signed poster to the current relay session and removes it on failed revalidation', async () => {
  const viewerId = 'a1000000-0000-4000-a000-000000000002';
  viewer(viewerId);
  const locator = 'https://api.test/api/media/file/' + ref + '?viewer=' + viewerId;
  let credential = 'header.' + btoa(JSON.stringify({ sub: viewerId })) + '.synthetic';
  let valid = true;
  const checked = jest.fn(async (ownerId: string, value: string) =>
    valid && ownerId === viewerId && value === credential);
  const token = jest.spyOn(apiToken, 'freshToken').mockImplementation(async () => credential);
  const current = jest.spyOn(apiToken, 'isCurrentSessionToken').mockImplementation(checked);
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(String(options?.body)));
    const signed = { [ref]: locator };
    return { ok: true, status: 200, json: async () => ({ signed, ttlSeconds: 3600 }) } as Response;
  };
  const expectRelay = () => {
    expectPoster(locator, true);
    const { props } = screen.getByTestId('poster-binding', { includeHiddenElements: true });
    expect(props.source.headers?.Authorization === 'Bearer ' + credential).toBe(true);
  };
  try {
    await render(<VideoBlurBackdrop uri={ref} />);
    await waitFor(expectRelay);
    credential += '-refreshed';
    await act(async () => { notifyMediaCredentialsChanged(); });
    await waitFor(expectRelay);
    checked.mockClear();
    valid = false;
    await act(async () => { notifyMediaCredentialsChanged(); });
    await waitFor(() => expect(checked).toHaveBeenCalled());
    expect(screen.queryByTestId('poster-binding', { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByRole('button', { includeHiddenElements: true })).toBeNull();
    expect(requests.flatMap(r => r.urls)).toEqual([ref]);
  } finally {
    current.mockRestore();
    token.mockRestore();
  }
});
