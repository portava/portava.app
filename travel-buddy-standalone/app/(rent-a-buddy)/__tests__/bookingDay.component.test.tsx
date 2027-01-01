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
  ['the requests', Requests, null], // a leaf of a calendar
  ['the dashboard', Dashboard, null],
  ['the earnings', Earnings, /Mar 1, 2099/],
  ['the bookings of an admin', AdminBookings, new Date(2099, 2, 1).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })],
] as Array<[string, React.ComponentType, string | RegExp | null]>)('the day of the booking stands in %s', async (_, Screen, day) => {
  answers({
    getDashboardRequests: { requests: [booking] }, getDashboardEarnings: { totalUsd: 60, thisMonthUsd: 0, completedBookings: 1, breakdown: [] }, listMyBuddyBookings: { bookings: [{ ...booking, status: 'completed' }] },
    getBuddyDashboard: { profile: { id: 'bp', status: 'active', displayName: 'Ana', categories: [] }, upcomingBookings: 1, pendingRequests: 1, totalEarningsUsd: 0, averageRating: null, reviewCount: 0 },
    getProfileChecklist: { checklist: [], allComplete: true }, getDashboardAvailability: { settings: { availableNow: false } },
  });
  jest.mocked(admin.listAdminBookings).mockResolvedValue({ bookings: [booking as never], total: 1 });
  await render(<Screen />);
  await act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  if (day) { expect(screen.getAllByText(day).length).toBeGreaterThan(0); return; }
  const leaves = screen.getAllByText('Mar').map((month) => month.parent!.children.map((line: any) => line.children.join('')).join(' '));
  expect(leaves.length).toBeGreaterThan(0);
  for (const leaf of leaves) expect(leaf).toBe('Sun 1 Mar');
  expect(screen.queryByText('Feb')).toBeNull();
});

const show = async (element: React.ReactElement) => { await render(element); await act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); }); };

it('the day of the booking stands above its chat', async () => {
  answers({ getBooking: { booking } });
  await show(<RentABuddyThreadHeader bookingId="bk-1" />);
  expect(screen.getByText(new RegExp(new Date(2099, 2, 1).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })))).toBeTruthy();
});

const frontPage = (...minutesLeft: number[]) => {
  answers({
    getDashboardRequests: { requests: minutesLeft.map((minutes, i) => ({ ...booking, id: `bk-${i + 1}`, answerBy: new Date(Date.now() + minutes * 60_000).toISOString() })) }, listMyBuddyBookings: { bookings: [] },
    getBuddyDashboard: { profile: { id: 'bp', status: 'active', displayName: 'Ana', categories: [] }, upcomingBookings: 0, pendingRequests: 1, totalEarningsUsd: 0, averageRating: null, reviewCount: 0 },
    getProfileChecklist: { checklist: [], allComplete: true }, getDashboardAvailability: { settings: { availableNow: false } },
  });
  jest.mocked(router.push).mockClear();
  return show(<Dashboard />);
};
it('the first request on the front page of a Buddy leads to its answer and answers nothing by itself', async () => {
  await frontPage(150.5);
  expect(screen.getByText('2 h 30 min')).toBeTruthy();
  await fireEvent.press(screen.getByText('Answer request'));
  await fireEvent.press(screen.getByText('Decline'));
  const page = '/(rent-a-buddy)/buddy-dashboard/requests';
  expect(jest.mocked(router.push).mock.calls).toEqual([[page], [{ pathname: page, params: { decline: 'bk-1' } }]]);
});
it('a request whose time is over keeps its row there, and the next one is asked for', async () => {
  await frontPage(-1, 45.5);
  expect(screen.getByText('Time is over')).toBeTruthy();
  expect(screen.getByText('45 min')).toBeTruthy();
  await fireEvent.press(screen.getByText('Decline'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/(rent-a-buddy)/buddy-dashboard/requests', params: { decline: 'bk-2' } });
});
it('nothing is asked for when the time of every request is over', async () => {
  await frontPage(-1);
  expect(screen.getByText('Time is over')).toBeTruthy();
  expect(screen.queryByText('Answer request')).toBeNull();
  expect(screen.queryByText('No open requests')).toBeNull();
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
