/**
 * search.tsx (RentABuddySearch) — results list checkout routing.
 *
 * Verifies that a person in the results list leads to
 * `/(rent-a-buddy)/checkout` — not to request-buddy.
 *
 * Strategy: render the search screen in results mode (via params), flush the
 * async search, then press the row and assert the destination.
 *
 * Run with: pnpm --dir travel-buddy-standalone test -- --watchAll=false
 */

import React from 'react';
import type { FlatListProps } from 'react-native';
import type { BuddyProfile } from '../../../src/services/rentABuddy';
import { searchBuddies } from '../../../src/services/rentABuddy';
import { render, act, screen, fireEvent } from '@testing-library/react-native';

// ── expo-router ───────────────────────────────────────────────────────────────
// NOTE: intentional stub — expo-router is mocked so we can assert on router.push.
// router.push uses jest.fn() inline so there is no hoisting issue.
// useLocalSearchParams is overridden per-test via mockParams.
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => unknown) => { require('react').useEffect(cb, []); },
}));

import { router } from 'expo-router';
const routerPush = router.push as jest.Mock;

// ── safe-area ─────────────────────────────────────────────────────────────────
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// ── rentABuddy services ───────────────────────────────────────────────────────
const RESULT_BUDDY: import('../../../src/services/rentABuddy.ts').BuddyProfile = {
  id: 'result-7', userId: 'user-result-7', displayName: 'Sophie',
  city: 'Paris', country: 'France', categories: ['culture'],
  languages: ['English', 'French'], verified: true, averageRating: 4.6,
  reviewCount: 22, hourlyRateUsd: 40, status: 'active',
  tagline: null, bio: null, coverPhotoUrl: null,
  responseTimeH: 3, distanceKm: null,
  meetupBaseLat: null, meetupBaseLng: null,
  verifiedAt: null, galleryUrls: [],
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};

// NOTE: intentional stub — only searchBuddies is exercised here.
jest.mock('../../../src/services/rentABuddy', () => ({
  searchBuddies: jest.fn().mockResolvedValue({
    ok: true,
    data: { buddies: [RESULT_BUDDY], total: 1, page: 1, perPage: 1 },
  }),
}));

/** The whole row is one button, named by what it does and for whom. */
const result = () => screen.getByRole('button', { name: 'Book Sophie' });

// ── LocationContext ───────────────────────────────────────────────────────────
// NOTE: intentional stub — RentABuddySearch reads resolvedLocation for a
// coordinate fallback; provider is not under test here.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    resolvedLocation: { place: { city: 'Tokyo' }, coords: { lat: 35.7, lng: 139.7 } },
  }),
}));

// ── other components not under test ───────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ui', () => ({ Stamp: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({
  GlobalPlacePicker: () => null,
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/compass/CompassBuddyRow', () => ({
  CompassBuddyRow: () => null,
}));
// NOTE: intentional stub — theme tokens are exhaustive; avoids native
// font/shadow resolution that crashes jest-expo.

// Observe the real virtualized list inputs without replacing its rendering behavior.
let mockResultList: FlatListProps<BuddyProfile> | undefined;
jest.mock('react-native/Libraries/Lists/FlatList', () => {
  const React = require('react');
  const List = jest.requireActual('react-native/Libraries/Lists/FlatList').default;
  return { __esModule: true, default: React.forwardRef((props: FlatListProps<BuddyProfile>, ref: unknown) => {
    if (Array.isArray(props.data) && props.data[0]?.id) mockResultList = props;
    return React.createElement(List, { ...props, ref });
  }) };
});

import RentABuddySearch from '../search';

beforeEach(() => {
  routerPush.mockClear();
  // Start in results mode with a city pre-filled so doSearch fires on mount.
  mockParams = { city: 'Paris', category: 'culture' };
});

describe('search.tsx — results list onPress routing', () => {
  it('a person in the results navigates to checkout', async () => {
    await render(<RentABuddySearch />);
    await act(async () => {});

    await fireEvent.press(result());

    expect(routerPush).toHaveBeenCalledWith(
      expect.objectContaining({
        pathname: '/(rent-a-buddy)/checkout',
        params: expect.objectContaining({ buddyId: RESULT_BUDDY.id }),
      }),
    );
  });

  it('results list onPress does NOT navigate to request-buddy', async () => {
    await render(<RentABuddySearch />);
    await act(async () => {});

    await fireEvent.press(result());

    const wentToRequestBuddy = routerPush.mock.calls.some(([arg]: [any]) =>
      typeof arg === 'object' && String(arg?.pathname ?? '').includes('request-buddy'),
    );
    expect(wentToRequestBuddy).toBe(false);
  });
});

it.each<[string, string, string, { lat?: number; lng?: number }]>([
  ['Paris', 'arrival_help', 'arrival', {}],
  ['Tokyo', 'city_tour', 'city', { lat: 35.7, lng: 139.7 }],
  ['Tokyo', 'city', 'city', {}],
])('resolves %s and the reviewed service for %s', async (city, category, canonical, coords) => {
  mockParams = { city, category, ...(category === 'city' ? { lat: '35' } : {}) };
  const { searchBuddies } = require('../../../src/services/rentABuddy');
  searchBuddies.mockClear();
  await render(<RentABuddySearch />);
  await act(async () => {});
  expect(searchBuddies.mock.calls[0][0]).toEqual({ city, category: canonical, page: 1, perPage: 10, ...coords });
});

it('opens the full results list for View all using the city from Pulse', async () => {
  mockParams = { city: 'Paris', mode: 'results' };
  const { searchBuddies } = require('../../../src/services/rentABuddy');
  searchBuddies.mockClear();
  await render(<RentABuddySearch />);
  await act(async () => {});
  expect(searchBuddies.mock.calls[0][0]).toEqual({ city: 'Paris', category: undefined, page: 1, perPage: 10 });
  expect(result()).toBeTruthy();
});

it('keeps offscreen image sources deferred and activates the visible rows after a fast jump', async () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({
    ...RESULT_BUDDY, id: 'fixture-' + i, coverPhotoUrl: 'profile-media/fixture-' + i + '.jpg',
  }));
  jest.mocked(searchBuddies).mockResolvedValueOnce({ ok: true, data: { buddies: rows, total: rows.length, page: 1, perPage: rows.length } });
  await render(<RentABuddySearch />);
  expect(mockResultList?.data).toBe(rows);
  const source = (index: number) => mockResultList!.renderItem!({ item: rows[index]!, index, separators: {
    highlight() {}, unhighlight() {}, updateProps() {},
  } })?.props as { avatarUrl?: string };
  expect(source(0).avatarUrl).toBe(rows[0].coverPhotoUrl);
  expect(source(70).avatarUrl).toBeUndefined();
  await act(() => mockResultList!.onViewableItemsChanged!({ changed: [], viewableItems: [70,71].map(index =>
    ({ index, item: rows[index]!, key: rows[index]!.id, isViewable: true })) }));
  expect(source(70).avatarUrl).toBe(rows[70].coverPhotoUrl);
  expect(source(71).avatarUrl).toBe(rows[71].coverPhotoUrl);
  expect(source(40).avatarUrl).toBeUndefined();
});

it('every kind of Buddy can be reached: the filters above the results move sideways', async () => {
  mockParams = { city: 'Paris', mode: 'results' };
  await render(<RentABuddySearch />);
  await act(async () => {});
  let list = screen.getByText('Custom Request').parent;
  while (list && !list.props.horizontal) list = list.parent;
  expect(list).toBeTruthy();
});

it('Match and the five questions open the radar of the city, and never with the position of the person', async () => {
  // Tokyo is where the person is, so the search may be near them. The address of the radar only names the city.
  mockParams = { city: 'Tokyo', mode: 'results' };
  await render(<RentABuddySearch />);
  await act(async () => {});
  await fireEvent.press(screen.getByRole('button', { name: 'Match' }));
  expect(routerPush).toHaveBeenLastCalledWith({ pathname: '/(rent-a-buddy)/radar', params: { city: 'Tokyo' } });
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  await fireEvent.press(screen.getByText('Let us match you'));
  expect(routerPush).toHaveBeenLastCalledWith({ pathname: '/(rent-a-buddy)/radar', params: { city: 'Tokyo', quiz: '1' } });
});

it('takes the point of the city and the day along to the radar', async () => {
  mockParams = { city: 'Paris', lat: '48.86', lng: '2.35', mode: 'results', tripId: 'trip-1', bookingDate: '2026-09-01' };
  await render(<RentABuddySearch />);
  await act(async () => {});
  await fireEvent.press(screen.getByRole('button', { name: 'Match' }));
  expect(routerPush).toHaveBeenLastCalledWith({ pathname: '/(rent-a-buddy)/radar', params: { city: 'Paris', lat: '48.86', lng: '2.35', tripId: 'trip-1', bookingDate: '2026-09-01' } });
});
