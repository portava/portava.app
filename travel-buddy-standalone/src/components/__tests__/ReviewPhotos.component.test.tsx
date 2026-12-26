/**
 * The photos of a review, where people read reviews: a trip, a place, and the profile of a host.
 *
 * The lists, the sign-in of a picture and the picture component are real. Only the network and the login are not. So a
 * photo counts as shown when the picture asks this app's own server for it, with the reader's login.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ReviewsSection } from '../ReviewsSection.tsx';
import { HostReviewsSummary } from '../profile/HostReviewsSummary.tsx';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';

const READER = 'a1000000-0000-4000-a000-000000000003', API = 'https://api.test';
const mockToken = `e30.${btoa(JSON.stringify({ sub: 'a1000000-0000-4000-a000-000000000003' }))}.c2ln`;

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (cb: () => (() => void) | void) => { jest.requireActual<typeof import('react')>('react').useEffect(() => cb(), []); },
}));
jest.mock('../../context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../context/SessionContext.tsx'),
  useSession: () => ({ isAuthed: true, userId: 'a1000000-0000-4000-a000-000000000003' }),
}));
jest.mock('../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../services/apiToken.ts'),
  freshToken: async () => mockToken, isCurrentSessionToken: async () => true,
}));

const address = (n: number) => `/api/media/file/review-photos/b1000000-0000-4000-a000-000000000001/${n}?viewer=${READER}`;
const review = (over: object = {}) => ({
  id: 'b1000000-0000-4000-a000-000000000001', rating: 5, body: 'Lovely', tags: [], anonymous: false, createdAt: '2026-12-24T10:00:00Z',
  reviewer: { id: 'u-2', handle: 'bob', displayName: null, avatarUrl: null }, photos: [address(0), address(1)], ...over,
});
const originalFetch = globalThis.fetch, base = process.env.EXPO_PUBLIC_API_BASE_URL;
let asked: string[] = [];
let listed: object[] = [];
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = API;
  setDiscoveryViewerFromSession(READER);
  asked = [];
  globalThis.fetch = jest.fn(async (url: string) => {
    asked.push(String(url));
    return { ok: true, status: 200, json: async () => ({ reviews: listed, avgRating: 5, total: listed.length, reviewCount: listed.length, page: 1, limit: 5, exists: false, reviewId: null }) };
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  await act(async () => { setDiscoveryViewerFromSession(null); });
  globalThis.fetch = originalFetch;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});
const loadedFrom = (testID: string) => screen.getByTestId(testID).props.source;
const signedIn = { Authorization: `Bearer ${mockToken}` };

describe.each([
  ['a trip', () => <ReviewsSection entityType="trip" entityId="t" />],
  ['a place', () => <ReviewsSection entityType="place" entityId="p" />],
  ["a host's profile", () => <HostReviewsSummary userId="h" />],
])('on %s', (_where, page) => {
  it.each([['with a name', {}], ['without a name', { anonymous: true, reviewer: null }]])('a review %s shows its photos, small and with the login of the reader', async (_who, over) => {
    listed = [review(over)];
    await render(page());
    await screen.findByText('Lovely');
    expect([0, 1].map((n) => loadedFrom(`review-photo-${n}`))).toEqual([0, 1].map((n) => ({ uri: `${API}${address(n)}&width=288`, headers: signedIn })));
    expect(asked.some((url) => url.includes('/api/media/sign'))).toBe(false); // the address is ready: nothing has to name the file
  });

  it.each([['has none', []], ['comes from an older server', undefined]])('a review that %s shows no photo', async (_what, photos) => {
    listed = [review({ photos })];
    await render(page());
    await screen.findByText('Lovely');
    expect(screen.queryByRole('button', { name: /photo/i })).toBeNull();
  });
});

it('a photo opens in full, and leads to the next one', async () => {
  listed = [review()];
  await render(<ReviewsSection entityType="trip" entityId="t" />);
  await screen.findByText('Lovely');
  expect(screen.queryAllByTestId('fullscreen-photo-mark')).toHaveLength(0); // it would hide most of a small picture
  await fireEvent.press(screen.getByRole('button', { name: 'View photo 2 of 2 of this review full screen' }));
  expect(screen.getByText('2 of 2')).toBeTruthy();
  const inFull = () => screen.getByTestId('fullscreen-photo-transform').queryAll((node) => (node.props.source as { uri?: string } | undefined)?.uri !== undefined).map((node) => (node.props.source as { uri: string }).uri);
  expect(new Set(inFull())).toEqual(new Set([`${API}${address(1)}`]));
  await fireEvent.press(screen.getByRole('button', { name: 'Previous photo' }));
  await screen.findByText('1 of 2');
  expect(new Set(inFull())).toEqual(new Set([`${API}${address(0)}`]));
});
