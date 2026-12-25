/**
 * The safety notice of a booking names the numbers of the country it is in. 112, 911 and 999 are not the police of Vietnam;
 * where the country is not known, or the server has nothing for it, they stay.
 */
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react-native';

// NOTE: intentional stub — navigation is not under test.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ buddyId: 'buddy-77' }),
  useFocusEffect: (cb: () => unknown) => { require('react').useEffect(cb, []); },
  useRouter: () => ({ push: jest.fn() }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentional stub — what the server answers about a country.
const mockEssentials = jest.fn();
jest.mock('../../../src/services/countryEssentials.ts', () => ({ getCountryEssentials: (country: string) => mockEssentials(country) }));
// NOTE: intentional stub — the screens' network calls.
const mockBuddy = jest.fn();
jest.mock('../../../src/services/rentABuddy', () => ({
  getBuddyProfile: () => mockBuddy(),
  getBuddyBlockedDates: async () => ({ ok: true, data: { blocked: [] } }),
  getLaunchStatus: async () => ({ ok: false, error: 'offline' }),
  getAvailableNow: async () => ({ ok: true, data: { buddies: [] } }),
  searchBuddies: async () => ({ ok: true, data: { buddies: [], total: 0 } }),
}));
// NOTE: intentional stub — the picker gives the place of the test.
let mockChoose: (place: unknown) => void = () => {};
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({
  GlobalPlacePicker: ({ onSelect }: { onSelect: (place: unknown) => void }) => { mockChoose = onSelect; return null; },
}));

import RentABuddyCheckout from '../checkout';
import RentABuddyLanding from '../index';

const VIETNAM = { code: 'VN', emergency: { police: '113', ambulance: '115', fire: '114' }, disclaimer: 'Numbers can change. Confirm them when you arrive.' };
const answers = async (country: string) => (['VN', 'Vietnam'].includes(country) ? VIETNAM : null);
const buddyIn = (country: string | null) => mockBuddy.mockResolvedValue({ ok: true, data: {
  buddy: { id: 'buddy-77', userId: 'u', displayName: 'Linh', city: 'Da Nang', country, categories: ['city'], languages: [], verified: true, averageRating: 5, reviewCount: 1, hourlyRateUsd: 20, status: 'active' },
  packages: [], addons: [], availability: [], reviews: [], savedByMe: false,
} });
const LOCAL = 'police 113, ambulance 115, fire 114', EVERYWHERE = '112 / 911 / 999';

beforeEach(() => { mockEssentials.mockReset(); mockEssentials.mockImplementation(answers); });

it('checkout names the numbers of the Buddy’s country, with the note that belongs to them', async () => {
  buddyIn('Vietnam');
  await render(<RentABuddyCheckout />);
  await waitFor(() => expect(screen.getByText(/All meetups begin at public locations/)).toHaveTextContent(new RegExp(`call local services immediately \\(${LOCAL}\\)\\.\\s*Numbers can change\\.`)));
  expect(screen.queryByText(new RegExp(EVERYWHERE))).toBeNull();
});

it.each([['a country the server knows nothing about', 'Atlantis'], ['no country', null]])('checkout keeps the three of everywhere for %s', async (_what, country) => {
  buddyIn(country);
  await render(<RentABuddyCheckout />);
  await waitFor(() => expect(screen.getByText(/All meetups begin at public locations/)).toBeTruthy());
  await act(async () => {});
  expect(screen.getByText(/All meetups begin at public locations/)).toHaveTextContent(/In an emergency, call local services immediately \(112 \/ 911 \/ 999\)\.$/);
  if (country) expect(mockEssentials).toHaveBeenCalledWith(country);
});

it('the first page follows the place that is chosen, and never keeps the numbers of the one before', async () => {
  await render(<RentABuddyLanding />);
  const notice = () => screen.getByText(/All meetups begin at public locations/);
  expect(notice()).toHaveTextContent(/contact local services immediately \(112 \/ 911 \/ 999\)\.$/);
  await act(async () => { mockChoose({ name: 'Da Nang', city: 'Da Nang', country: 'Vietnam', countryCode: 'VN' }); });
  await waitFor(() => expect(notice()).toHaveTextContent(new RegExp(`\\(${LOCAL}\\)`)));
  await act(async () => { mockChoose({ name: 'Nowhere', city: 'Nowhere', country: 'Atlantis', countryCode: null }); });
  expect(notice()).toHaveTextContent(/\(112 \/ 911 \/ 999\)\.$/);
});
