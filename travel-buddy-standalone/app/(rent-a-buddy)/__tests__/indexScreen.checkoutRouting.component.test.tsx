/**
 * index.tsx (RentABuddyLanding) — everybody of the city, and where each control leads.
 *
 * Verifies that "Book" of a person who is free now and of any other one navigates
 * to `/(rent-a-buddy)/checkout` — not to the old `request-buddy` form.
 *
 * Strategy: stub GlobalPlacePicker to immediately call `onSelect` with a city,
 * which sets the city state → triggers getAvailableNow and searchBuddies → renders
 * the people. Their own buttons are pressed.
 *
 * Run with: pnpm --dir travel-buddy-standalone test -- --watchAll=false
 */

import React from 'react';
import { render, act, fireEvent } from '@testing-library/react-native';

// ── expo-router ───────────────────────────────────────────────────────────────
// NOTE: intentional stub — expo-router is mocked so we can assert on router.push.
// router.push uses jest.fn() inline so there is no hoisting issue.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => false },
  useLocalSearchParams: () => ({}),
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
const AVAILABLE_BUDDY = {
  id: 'avail-1', userId: 'user-avail-1', displayName: 'Ana',
  city: 'Lisbon', country: 'Portugal', categories: ['city'],
  languages: ['English'], verified: true, averageRating: 4.7,
  reviewCount: 8, hourlyRateUsd: 20, status: 'active',
  tagline: null, bio: null, coverPhotoUrl: null,
  responseTimeH: 1, distanceKm: null, buddyLevel: null,
  meetupBaseLat: null, meetupBaseLng: null,
};
const TOP_BUDDY = {
  id: 'top-1', userId: 'user-top-1', displayName: 'Luca',
  city: 'Lisbon', country: 'Portugal', categories: ['food'],
  languages: ['English', 'Italian'], verified: true, averageRating: 4.9,
  reviewCount: 45, hourlyRateUsd: 30, status: 'active',
  tagline: null, bio: null, coverPhotoUrl: null,
  responseTimeH: 2, distanceKm: null, buddyLevel: null,
  meetupBaseLat: null, meetupBaseLng: null,
};

// NOTE: intentional stub — only getAvailableNow, searchBuddies, listBuddies, getLaunchStatus are exercised.
jest.mock('../../../src/services/rentABuddy', () => ({
  getAvailableNow: jest.fn().mockResolvedValue({
    ok: true,
    data: { buddies: [AVAILABLE_BUDDY] },
  }),
  searchBuddies: jest.fn().mockResolvedValue({
    ok: true,
    data: { buddies: [TOP_BUDDY], total: 1 },
  }),
  listBuddies: jest.fn().mockResolvedValue({ ok: true, data: { buddies: [], total: 0 } }),
  getLaunchStatus: jest.fn().mockResolvedValue({ ok: false }),
}));

// ── GlobalPlacePicker — immediately selects a city to set component state ─────
// NOTE: intentional stub — calls onSelect on mount so city state is set,
// enabling the getAvailableNow effect and the people to render.
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({
  GlobalPlacePicker: ({ onSelect }: { onSelect?: (place: any) => void }) => {
    require('react').useEffect(() => {
      onSelect?.({ city: 'Lisbon', name: 'Lisbon', lat: 38.7, lng: -9.1 });
    }, []);
    return null;
  },
}));

// ── other components not under test ───────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/primitives', () => ({
  TravelSectionHeader:   ({ children }: any) => children ?? null,
  HorizontalScrollStrip: ({ children }: any) => children ?? null,
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ui', () => ({ Stamp: () => null }));
// NOTE: intentional stub — theme tokens are exhaustive; avoids native
// font/shadow resolution that crashes jest-expo.

import RentABuddyLanding from '../index';

beforeEach(() => {
  routerPush.mockClear();
});

it('carries the selected city and coordinates into search results and matching', async () => {
  const view = await render(<RentABuddyLanding />);
  const place = { city: 'Lisbon', lat: '38.7', lng: '-9.1' };
  // Match Me opens the radar at once; the five questions are reached from it, or from the panel further down.
  for (const [label, pathname, params] of [
    ['Go', '/(rent-a-buddy)/search', { ...place, mode: 'results' }],
    ['Match Me', '/(rent-a-buddy)/radar', place],
    ['Answer five questions', '/(rent-a-buddy)/radar', { ...place, quiz: '1' }],
  ] as const) {
    await fireEvent.press(view.getByRole('button', { name: label }));
    expect(routerPush).toHaveBeenLastCalledWith({ pathname, params });
  }
});

it('retries the current city after an availability failure', async () => {
  const { getAvailableNow } = jest.requireMock('../../../src/services/rentABuddy');
  // Before the city is known the page asks who is free anywhere, so the failure belongs to the first question about Lisbon.
  getAvailableNow.mockResolvedValueOnce({ ok: true, data: { buddies: [] } }).mockResolvedValueOnce({ ok: false });
  const view = await render(<RentABuddyLanding />);
  await fireEvent.press(await view.findByText('Can’t check availability. Try again'));
  expect(getAvailableNow).toHaveBeenLastCalledWith('Lisbon');
  expect(bookOf(view, 'Ana')).toBeTruthy();
  expect(view.queryByText('Can’t check availability. Try again')).toBeNull();
});

it('keeps the selected location on every service shortcut', async () => {
  const view = await render(<RentABuddyLanding />);
  for (const [label, category] of [
    ['City Explorer', 'city'], ['Nightlife Guide', 'nightlife'], ['Language Bridge', 'language'],
    ['Shopping Helper', 'shopping'], ['Airport Arrival', 'arrival'], ['Content Creator', 'content'],
    ['Group Adventures', 'adventure'], ['Custom Request', 'other'],
  ]) {
    // The last one: the chips above the people carry the same words, and only narrow the list.
    await fireEvent.press(view.getAllByText(label).at(-1)!);
    expect(routerPush).toHaveBeenLastCalledWith({
      pathname: '/(rent-a-buddy)/search', params: { city: 'Lisbon', lat: '38.7', lng: '-9.1', category },
    });
  }
});

it('opens the matching trip tool, bookings and saved list from the tab', async () => {
  const view = await render(<RentABuddyLanding tabBottomInset={96} />);
  expect(view.queryByLabelText('Back')).toBeNull();
  for (const [name, suffix] of [
    ['Find a Buddy between plans', 'marketplace-tools?mode=gaps'],
    ['Introductions in your next city', 'marketplace-tools?mode=introductions'],
    ['My bookings', 'my-bookings'],
    ['Saved Buddies', 'saved'],
  ]) {
    await fireEvent.press(view.getByRole('button', { name }));
    expect(routerPush).toHaveBeenLastCalledWith('/(rent-a-buddy)/' + suffix);
  }
});

/** The Book buttons of the people on the page, by the name each of them says. */
const bookOf = (view: Awaited<ReturnType<typeof render>>, name: string) =>
  view.getAllByRole('button', { name: 'Book' }).find(button => button.props.accessibilityValue?.text === name);

describe('index.tsx — the people of the city', () => {
  it('shows everybody once, whoever is free now first, with how many there are', async () => {
    const { searchBuddies } = jest.requireMock('../../../src/services/rentABuddy');
    // The free one is also in the list of the city, and stands on the page once.
    searchBuddies.mockResolvedValue({ ok: true, data: { buddies: [TOP_BUDDY, AVAILABLE_BUDDY], total: 2 } });
    try {
      const view = await render(<RentABuddyLanding />);
      await act(async () => {});
      expect(view.getAllByRole('button', { name: 'Book' }).map(button => button.props.accessibilityValue?.text)).toEqual(['Ana', 'Luca']);
      expect(view.getByRole('header', { name: '2 Buddies in Lisbon' })).toBeTruthy();
      expect(view.getAllByText('Free now')).toHaveLength(1);
    } finally { searchBuddies.mockResolvedValue({ ok: true, data: { buddies: [TOP_BUDDY], total: 1 } }); }
  });

  it.each([['avail-1', 'Ana'], ['top-1', 'Luca']])('Book of %s navigates to checkout with the buddyId, and not to request-buddy', async (buddyId, name) => {
    const view = await render(<RentABuddyLanding />);
    await act(async () => {});

    await fireEvent.press(bookOf(view, name)!);

    expect(routerPush).toHaveBeenCalledWith(
      expect.objectContaining({
        pathname: '/(rent-a-buddy)/checkout',
        params: expect.objectContaining({ buddyId }),
      }),
    );
    const wentToRequestBuddy = routerPush.mock.calls.some(([arg]: [any]) =>
      typeof arg === 'object' && String(arg?.pathname ?? '').includes('request-buddy'),
    );
    expect(wentToRequestBuddy).toBe(false);
  });

  it('shows the Buddies of every city, with their city, when this one has none', async () => {
    const { getAvailableNow, searchBuddies, listBuddies } = jest.requireMock('../../../src/services/rentABuddy');
    getAvailableNow.mockResolvedValue({ ok: true, data: { buddies: [] } });
    searchBuddies.mockResolvedValue({ ok: true, data: { buddies: [], total: 0 } });
    listBuddies.mockResolvedValue({ ok: true, data: { buddies: [{ ...TOP_BUDDY, city: 'Osaka' }], total: 1 } });
    try {
      const view = await render(<RentABuddyLanding />);
      await act(async () => {}); await act(async () => {});
      expect(view.getByText('Join the waitlist →')).toBeTruthy();
      expect(bookOf(view, 'Luca')).toBeTruthy();
      expect(view.getAllByText(/Osaka/).length).toBeGreaterThan(0);
      // Everywhere is a list without a city, and no position goes with it.
      expect(listBuddies.mock.calls.at(-1)![0]).toEqual({ city: undefined, category: undefined, page: 1, perPage: 12 });
    } finally {
      getAvailableNow.mockResolvedValue({ ok: true, data: { buddies: [AVAILABLE_BUDDY] } });
      searchBuddies.mockResolvedValue({ ok: true, data: { buddies: [TOP_BUDDY], total: 1 } });
    }
  });
});
