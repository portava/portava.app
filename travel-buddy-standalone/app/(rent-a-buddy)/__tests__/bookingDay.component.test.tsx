/**
 * A booking stands on a day. Every screen names that day, also west of UTC, where `new Date('2099-03-01')` is still in February.
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }, useLocalSearchParams: () => ({ id: 'bp' }), useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ ...jest.requireActual('../../../src/hooks/useRequireAdmin'), useRequireAdmin: () => false }));
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ ...jest.requireActual('../../../src/hooks/useRentABuddyFlag'), useRentABuddyFlag: () => ({ enabled: true, loading: false }) }));
jest.mock('../../../src/services/rentABuddyAdmin', () => ({ ...jest.requireActual('../../../src/services/rentABuddyAdmin'), listAdminBookings: jest.fn() }));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'), getDashboardRequests: jest.fn(), getDashboardEarnings: jest.fn(), listMyBuddyBookings: jest.fn(),
  getBuddyDashboard: jest.fn(), getProfileChecklist: jest.fn(), getDashboardAvailability: jest.fn(),
  getBooking: jest.fn(), getBuddyProfile: jest.fn(), getBuddyBlockedDates: jest.fn(),
}));

import * as admin from '../../../src/services/rentABuddyAdmin';
import * as service from '../../../src/services/rentABuddy';
import AdminBookings from '../admin/bookings';
import Dashboard from '../buddy-dashboard/index';
import Earnings from '../buddy-dashboard/earnings';
import Requests from '../buddy-dashboard/requests';
import BuddyDetail from '../buddy/[id]';
import { RentABuddyThreadHeader } from '../../../src/components/rentabuddy/BookingThreadHeader';

const booking = {
  id: 'bk-1', buddyId: 'bp', travelerId: 't', packageId: null, tripId: null, bookingDate: '2099-03-01', startTime: '10:00', durationH: 2, groupSize: 1, city: 'Lisbon', category: 'city_tour', notes: null,
  totalUsd: 60, cashBalanceUsd: 0, paymentMode: null, safetyStatus: 'normal', status: 'pending', cancelledAt: null, confirmedAt: null, completedAt: null, createdAt: '2099-01-01T00:00:00Z', updatedAt: '2099-01-01T00:00:00Z', routePlan: [], telegraphThreadId: null,
};
const answers = (data: Record<string, unknown>) => { for (const [f, body] of Object.entries(data)) (service as unknown as Record<string, jest.Mock>)[f]!.mockResolvedValue({ ok: true, data: body }); };

it.each([
  ['the requests', Requests, 'Sunday, Mar 1'],
  ['the dashboard', Dashboard, 'Sun, Mar 1'],
  ['the earnings', Earnings, /Mar 1, 2099/],
  ['the bookings of an admin', AdminBookings, new Date(2099, 2, 1).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: '2-digit' })],
] as Array<[string, React.ComponentType, string | RegExp]>)('the day of the booking stands in %s', async (_, Screen, day) => {
  answers({
    getDashboardRequests: { requests: [booking] }, getDashboardEarnings: { totalUsd: 60, thisMonthUsd: 0, completedBookings: 1, breakdown: [] }, listMyBuddyBookings: { bookings: [{ ...booking, status: 'completed' }] },
    getBuddyDashboard: { profile: { id: 'bp', status: 'active', displayName: 'Ana', categories: [] }, upcomingBookings: 1, pendingRequests: 1, totalEarningsUsd: 0, averageRating: null, reviewCount: 0 },
    getProfileChecklist: { checklist: [], allComplete: true }, getDashboardAvailability: { settings: { availableNow: false } },
  });
  jest.mocked(admin.listAdminBookings).mockResolvedValue({ bookings: [booking as never], total: 1 });
  await render(<Screen />);
  await act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  expect(screen.getAllByText(day).length).toBeGreaterThan(0);
});

const show = async (element: React.ReactElement) => { await render(element); await act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); }); };

it('the day of the booking stands above its chat', async () => {
  answers({ getBooking: { booking } });
  await show(<RentABuddyThreadHeader bookingId="bk-1" />);
  expect(screen.getByText(new RegExp(new Date(2099, 2, 1).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })))).toBeTruthy();
});

it('the days a buddy has time stand on their page', async () => {
  const free = (id: string, date: string) => ({ id, buddyId: 'bp', date, isAvailable: true, timeSlots: [] });
  answers({
    getBuddyProfile: { buddy: { id: 'bp', userId: 'u', displayName: 'Ana', city: 'Lisbon', country: 'Portugal', categories: [], languages: [], verified: true, averageRating: null, reviewCount: 0, hourlyRateUsd: 20, status: 'active', tagline: null, bio: null, coverPhotoUrl: null, responseTimeH: null, distanceKm: null, buddyLevel: null, meetupBaseLat: null, meetupBaseLng: null }, packages: [], addons: [], reviews: [], savedByMe: false, availability: [free('a', '2099-03-01'), free('b', '2099-03-09')] },
    getBuddyBlockedDates: { blocked: [] },
  });
  await show(<BuddyDetail />);
  expect(['Sun', '1', 'Mon', '9'].map((text) => screen.queryAllByText(text).length)).toEqual([1, 1, 1, 1]);
  expect(['Sat', '28', '8'].map((text) => screen.queryAllByText(text).length)).toEqual([0, 0, 0]);
});

it.each([
  ['the hours are open', {}, true],
  ['the price is agreed', { quoteVersion: 1 }, false],
] as const)('"Add Time" above the chat asks the booking page for its window when %s', async (_, more, offered) => {
  answers({ getBooking: { booking: { ...booking, status: 'scheduled', ...more } } });
  await show(<RentABuddyThreadHeader bookingId="bk-1" />);
  if (!offered) { expect(screen.queryByText('Add Time')).toBeNull(); return; }
  await fireEvent.press(screen.getByText('Add Time'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/(rent-a-buddy)/booking/[id]', params: { id: 'bk-1', intent: 'add-time' } });
});
