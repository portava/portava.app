/** A highlight whose picture or video comes late, or not at all: nobody misses it, and "Retry" can be reached. */
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, cleanup, render, screen } from '@testing-library/react-native';

let mockPicture: { onLoad?: () => void; onError?: () => void; style?: object }, mockFilm: { onLoad?: () => void; onPlaybackStatusUpdate?: (status: object) => void };
// NOTE: intentionally exhaustive — react-native-safe-area-context needs a provider.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — there is no player in Jest. The film says here when it has loaded.
jest.mock('expo-av', () => ({ ResizeMode: { COVER: 'cover' }, Video: (props: object) => { mockFilm = props; return null; } }));
// NOTE: intentionally exhaustive — expo-linear-gradient is a native view.
jest.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
// NOTE: intentionally exhaustive — expo-sharing reaches a native share sheet.
jest.mock('expo-sharing', () => ({ isAvailableAsync: async () => false, shareAsync: async () => {} }));
// NOTE: intentionally exhaustive — pictures and signed addresses come over the network.
jest.mock('../../services/mediaUrl.ts', () => ({ ...jest.requireActual('../../services/playbackUri.ts'), useHydratedMedia: () => ({ resolved: {}, sources: {}, loading: false }), hydrateMediaUrl: async (u: string) => u }));
// NOTE: intentionally exhaustive — the picture has its own suite. It says here when it has loaded, or that it could not be.
jest.mock('../ui/DisplayMediaImage.tsx', () => ({ DisplayMediaImage: (props: object) => { mockPicture = props; return null; }, AvatarImage: () => null }));
// NOTE: intentionally exhaustive — has its own suite.
jest.mock('../SaveButton.tsx', () => ({ SaveButton: () => null }));
// NOTE: intentionally exhaustive — has its own suite.
jest.mock('../../features/highlights/actions/HighlightActionChips.tsx', () => ({ HighlightActionChips: () => null }));
jest.mock('../../context/SessionContext', () => ({ ...jest.requireActual('../../context/SessionContext'), useSession: () => ({ userId: 'me', isAuthed: true, sessionRevision: 1 }) }));
jest.mock('../../services/highlights.ts', () => ({ ...jest.requireActual('../../services/highlights.ts'), markHighlightViewed: async () => {} }));
jest.mock('../../services/messaging.ts', () => ({ ...jest.requireActual('../../services/messaging.ts'), markHighlightsViewed: async () => {} }));
jest.mock('../../hooks/useHighlightRingState.ts', () => ({ ...jest.requireActual('../../hooks/useHighlightRingState.ts'), markViewed: () => {}, invalidateHighlightCache: () => {} }));

import { HighlightViewer } from '../HighlightViewer.tsx';

const highlight = (id: string, mediaType = 'image/jpeg') => ({
  id, ownerId: 'ana', mediaUrl: 'https://pictures.test/the-same', mediaType, videoDurationSeconds: null, caption: `Caption of ${id}`, locationName: null, locationCity: null,
  locationCountry: null, visibility: 'friends', expiresAt: null, createdAt: '2026-12-01T10:00:00.000Z', deletedAt: null,
  author: { id: 'ana', handle: 'ana', name: 'Ana', avatarUrl: null }, viewCount: 4, likeCount: 2, viewedByMe: true, likedByMe: false, filterId: 'none', filterIntensity: 0,
}) as never;
const open = (...of: never[]) => render(<HighlightViewer visible highlights={of} currentUserId="me" onClose={jest.fn()} />);
const wait = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
const shows = (id: string) => screen.queryByText(`Caption of ${id}`) !== null;
beforeEach(() => { jest.useFakeTimers(); });
afterEach(async () => { await cleanup(); jest.useRealTimers(); });

it('the five seconds of a photo begin when it can be seen, also when the next one is the same photo', async () => {
  await open(highlight('one'), highlight('two'), highlight('three'));
  await wait(9000);
  expect(shows('one')).toBe(true);
  await act(async () => { mockPicture.onLoad!(); });
  await wait(4500);
  expect(shows('one')).toBe(true);
  await wait(600);
  expect(shows('two')).toBe(true);
  await wait(9000);
  expect(shows('two')).toBe(true);
  await act(async () => { mockPicture.onLoad!(); });
  await wait(5100);
  expect(shows('three')).toBe(true);
});

it('a photo that could not be loaded waits for whoever tries it again, and its "Retry" lies above the layer that takes every tap', async () => {
  await open(highlight('one'), highlight('two'));
  expect(StyleSheet.flatten(mockPicture.style)).toMatchObject({ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 });
  await act(async () => { mockPicture.onError!(); });
  const card = StyleSheet.flatten(mockPicture.style) as { zIndex: number; width: number };
  const taps = StyleSheet.flatten(screen.getByLabelText('Next highlight').parent!.props.style) as { zIndex: number };
  expect(card.zIndex).toBeGreaterThan(taps.zIndex);
  // The rest of the page still goes on and back with a tap.
  expect(card.width).toBeLessThan(260);
  await wait(9000);
  expect(shows('one')).toBe(true);
  await act(async () => { mockPicture.onLoad!(); });
  expect(StyleSheet.flatten(mockPicture.style)).not.toHaveProperty('zIndex');
  await wait(5100);
  expect(shows('two')).toBe(true);
});

it('a video says that it is loading, until it is there or cannot be played', async () => {
  const loading = () => screen.queryByLabelText('Loading video') !== null;
  await open(highlight('film', 'video/mp4'));
  expect(loading()).toBe(true);
  await act(async () => { mockFilm.onLoad!(); });
  expect(loading()).toBe(false);
  await cleanup();
  await open(highlight('other film', 'video/mp4'));
  expect(loading()).toBe(true);
  await act(async () => { mockFilm.onPlaybackStatusUpdate!({ isLoaded: false, error: 'The file could not be opened' }); });
  expect([loading(), screen.queryByText('Video unavailable') !== null]).toEqual([false, true]);
});
