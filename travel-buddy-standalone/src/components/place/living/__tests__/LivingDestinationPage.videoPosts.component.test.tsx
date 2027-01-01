/**
 * The posts of a place whose file is a video: the grids, and the "Top Videos" shelf.
 *
 * Both handed the video's own address to an image when no small picture was recorded, and an image cannot draw a video.
 * Now the poster stored beside the video is drawn, with a play mark; a photo is drawn as before.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { LivingDestinationPage } from '../LivingDestinationPage.tsx';
import type { LivingBestOfItem, LivingTimelinePost, PlaceLivingResponse } from '../../../../types/placeLiving.ts';
import type { CanonicalPlace } from '../../../../types/canonicalPlace.ts';

// The page lies under the clock and asks how tall that is.
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);

// NOTE: intentionally exhaustive — a native gradient module; a wrapper is enough.
jest.mock('expo-linear-gradient', () => ({ LinearGradient: ({ children }: { children?: React.ReactNode }) => children ?? null }));
// NOTE: intentionally exhaustive — expo-image is a native view; this one says which address it was given.
jest.mock('expo-image', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Image: (props: Record<string, unknown>) => createElement(View, { ...props, testID: 'drawn-image' }) };
});
jest.mock('../../../../lib/batchSignMedia.ts', () => ({
  ...jest.requireActual('../../../../lib/batchSignMedia.ts'),
  batchSignUrls: async (urls: string[]) => new Map(urls.map((u) => [u, `https://signed.test/${u}?token=t`])),
  lastSignOutcome: () => null,
}));
// NOTE: intentionally exhaustive — the real observer against a controlled SDK.
jest.mock('../../../../lib/supabase.ts', () => jest.requireActual('../../../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — only getPlaceTimeline is reached.
jest.mock('../../../../services/places.ts', () => ({ getPlaceTimeline: jest.fn().mockResolvedValue(null) }));

const VIDEO = 'post-media/me/clip.mov';
const PHOTO = 'post-media/me/beach.jpg';
const SMALL = 'post-media/me/small.jpg';

const PLACE: CanonicalPlace = {
  id: 'place-1', name: 'Kawasan Falls', category: 'attraction', coordinates: { lat: 9.8, lng: 123.37 }, address: null, city: null, neighborhood: null,
  countryCode: null, status: 'active', detailRoute: '/place/place-1', attribution: [], sources: [], fieldFreshness: {},
};
const living = (posts: LivingTimelinePost[], videos: LivingBestOfItem[]): PlaceLivingResponse => ({
  placeId: 'place-1', sparseMode: false, hero: { imageUrl: null, videoUrl: null }, rating: null, bestTime: null, crowdLevel: null, weather: null, directionsUrl: null,
  officialInfo: { hours: null, isOpenNow: null, address: null, phone: null, website: null, priceLevel: null, rating: null, reviewCount: null, bookingUrl: null, attribution: [] },
  aiSummary: null, buckets: [], timeline: { slice: 'today', posts, crowdLevel: null, weatherBrief: null },
  bestOf: { videos, photos: [], viewpoints: [], foodNearby: [], experiences: [] },
  dedupGroups: [], topContributor: null, thinBuckets: [], generatedAt: '2026-10-06T00:00:00Z',
});
const post = (mediaUrl: string, thumbnailUrl: string | null): LivingTimelinePost => ({ id: 'p1', mediaUrl, thumbnailUrl, caption: null, authorId: null, createdAt: null });
const signed = (ref: string) => `https://signed.test/${ref}?token=t`;
const drawn = () => screen.queryAllByTestId('drawn-image').map((node) => (node.props as { source?: { uri?: string } }).source?.uri);
const videoMarks = () => screen.queryAllByLabelText('Video').length;

const openGrid = (mediaUrl: string, small: string | null) => render(<LivingDestinationPage place={PLACE} living={living([post(mediaUrl, small)], [])} />);
const openShelf = async (mediaUrl: string, small: string | null) => {
  await render(<LivingDestinationPage place={PLACE} living={living([], [{ postId: 'p1', mediaUrl, thumbnailUrl: small }])} />);
  // The shelf draws its cards once it has been laid out.
  await act(async () => { fireEvent(screen.getByText('Top Videos'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 200 } } }); });
};

afterEach(async () => { await cleanup(); });

it.each([
  ['a name that is not shown: the server puts the bare handle there', { displayName: 'lab_ana', handle: 'lab_ana' }, '@lab_ana'],
  ['a shown name', { displayName: 'Ana Reyes', handle: 'lab_ana' }, 'Ana Reyes'],
  ['nothing', { displayName: null }, 'Traveler'],
])('the top contributor with %s', async (_what, who, shown) => {
  await render(<LivingDestinationPage place={PLACE} living={{ ...living([], []), topContributor: { userId: 'u1', avatarUrl: null, contributionCount: 3, ...who } }} />);
  expect(screen.getByText(`Top contributor · ${shown}`)).toBeTruthy();
});

// A featured video is drawn twice: in the grid of the first tab, and on its shelf.
describe.each([['the posts of the timeline', openGrid, 1], ['the featured videos', openShelf, 2]] as const)('%s', (_name, open, times) => {
  const each = (ref: string) => Array.from({ length: times }, () => signed(ref));
  it('a video draws the poster stored beside it and is marked as a video', async () => {
    await open(VIDEO, null);
    await waitFor(() => expect(drawn()).toEqual(each(`${VIDEO}.poster.jpg`)));
    expect(videoMarks()).toBe(times);
  });

  it('a video with a recorded small picture draws that, marked as a video', async () => {
    await open(VIDEO, SMALL);
    await waitFor(() => expect(drawn()).toEqual(each(SMALL)));
    expect(videoMarks()).toBe(times);
  });

  it('a photo is drawn as before, its small picture first, with no video mark', async () => {
    await open(PHOTO, SMALL);
    await waitFor(() => expect(drawn()).toEqual(each(SMALL)));
    expect(videoMarks()).toBe(0);
    await cleanup();
    await open(PHOTO, null);
    await waitFor(() => expect(drawn()).toEqual(each(PHOTO)));
    expect(videoMarks()).toBe(0);
  });
});
