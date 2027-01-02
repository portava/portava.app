/**
 * The Buddy dashboard home shows "Pending requests" and up to three request
 * previews, read once on mount. The server counts and lists only what the Buddy
 * can still answer, so a request that closed while the app was in the
 * background must drop out when the app is active again, not only on
 * pull-to-refresh (RAB answer-window lab, 2026-12-17).
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, render, screen, within } from '@testing-library/react-native';
import type { BuddyBooking } from '../../../src/services/rentABuddy';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getBuddyDashboard: jest.fn(),
  getDashboardRequests: jest.fn(),
  getProfileChecklist: jest.fn(),
  getDashboardAvailability: jest.fn(),
}));

import BuddyDashboard from '../buddy-dashboard/index.tsx';
import { getBuddyDashboard, getDashboardAvailability, getDashboardRequests, getProfileChecklist } from '../../../src/services/rentABuddy';

const request = (id: string, city: string): BuddyBooking => ({
  id, buddyId: 'buddy-profile-1', travelerId: 'traveler-1', packageId: null, tripId: null,
  bookingDate: '2099-03-01', startTime: '10:00', durationH: 2, groupSize: 1, city, category: 'city_tour',
  notes: `note ${city}`, totalUsd: 60, status: 'pending', cancelledAt: null, confirmedAt: null, completedAt: null,
  createdAt: '2099-01-01T00:00:00Z', updatedAt: '2099-01-01T00:00:00Z', routePlan: [], telegraphThreadId: null,
});
const summary = (pendingRequests: number) => ({ ok: true, data: { profile: { id: 'buddy-profile-1', status: 'active', displayName: 'Lab Buddy', categories: [] }, upcomingBookings: 0, pendingRequests, totalEarningsUsd: 0, averageRating: null, reviewCount: 0 } });

let handlers: Array<(s: string) => void> = [];
let appState: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  handlers = [];
  appState = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, h: (s: string) => void) => {
    handlers.push(h);
    return { remove: () => { handlers = handlers.filter((x) => x !== h); } };
  }) as any);
  jest.mocked(getProfileChecklist).mockResolvedValue({ ok: true, data: { checklist: [], allComplete: true } } as any);
  jest.mocked(getDashboardAvailability).mockResolvedValue({ ok: true, data: { settings: { availableNow: false } } } as any);
});
afterEach(() => appState.mockRestore());

const pendingTile = () => screen.getByText('Pending requests').parent!;

it('re-reads the count and the previews when the app is active again, and only then', async () => {
  jest.mocked(getBuddyDashboard).mockResolvedValueOnce(summary(2) as any);
  jest.mocked(getDashboardRequests).mockResolvedValueOnce({ ok: true, data: { requests: [request('bk-1', 'Lisbon'), request('bk-2', 'Porto')] } } as any);
  await render(<BuddyDashboard />);
  await act(async () => {});
  expect(within(pendingTile()).getByText('2')).toBeTruthy();
  expect(screen.getByText('note Porto')).toBeTruthy();

  // bk-2's window closed while the app was in the background
  jest.mocked(getBuddyDashboard).mockResolvedValue(summary(1) as any);
  jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-1', 'Lisbon')] } } as any);
  await act(async () => { handlers.forEach((h) => h('background')); });
  expect(getBuddyDashboard).toHaveBeenCalledTimes(1);
  await act(async () => { handlers.forEach((h) => h('active')); });
  expect(getBuddyDashboard).toHaveBeenCalledTimes(2);
  expect(within(pendingTile()).getByText('1')).toBeTruthy();
  expect(screen.queryByText('note Porto')).toBeNull();
  expect(screen.getByText('note Lisbon')).toBeTruthy();
});

it('says that the saved choice could not be read, and not that the Buddy is not available', async () => {
  jest.mocked(getBuddyDashboard).mockResolvedValue(summary(0) as any);
  jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [] } } as any);
  jest.mocked(getDashboardAvailability).mockResolvedValueOnce({ ok: false, error: 'db_error' } as any);
  await render(<BuddyDashboard />);
  await act(async () => {});
  expect(screen.getByText('Your saved choice could not be loaded')).toBeTruthy();
  expect(screen.queryByLabelText(/Not available/)).toBeNull();
  expect(screen.queryByText(/Not available/)).toBeNull();

  await act(async () => { handlers.forEach((h) => h('active')); }); // read again, and now it is there
  expect(screen.queryByText('Your saved choice could not be loaded')).toBeNull();
  expect(screen.getByLabelText(/Not available/)).toBeTruthy();
});

it('stops listening when the screen goes away', async () => {
  jest.mocked(getBuddyDashboard).mockResolvedValue(summary(0) as any);
  jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [] } } as any);
  const view = await render(<BuddyDashboard />);
  await act(async () => {});
  expect(handlers).toHaveLength(1);
  await act(async () => { await view.unmount(); });
  expect(handlers).toHaveLength(0);
});
