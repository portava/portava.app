/**
 * Live Pulse's "Decline" on a booking request a buddy received arrives as
 * /(rent-a-buddy)/buddy-dashboard/requests?decline=:id (Pulse buttons lab,
 * 2026-12-17). It must open that request's own Decline sheet — with its reason
 * — and decline nothing until the buddy confirms there. A request that is no
 * longer waiting for an answer is not in the list, so the screen says so.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { BuddyBooking } from '../../../src/services/rentABuddy';

let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getDashboardRequests: jest.fn(),
  declineBooking: jest.fn(),
  acceptBooking: jest.fn(),
  appointmentAction: jest.fn(),
}));

import BuddyRequests from '../buddy-dashboard/requests.tsx';
import { declineBooking, getDashboardRequests } from '../../../src/services/rentABuddy';

const request = (id: string, over: Partial<BuddyBooking> = {}): BuddyBooking => ({
  id, buddyId: 'buddy-profile-1', travelerId: 'traveler-1', packageId: null, tripId: null,
  bookingDate: '2099-03-01', startTime: '10:00', durationH: 2, groupSize: 1, city: 'Lisbon', category: 'city_tour',
  notes: null, totalUsd: 60, status: 'requested', cancelledAt: null, confirmedAt: null, completedAt: null,
  createdAt: '2099-01-01T00:00:00Z', updatedAt: '2099-01-01T00:00:00Z', routePlan: [], telegraphThreadId: null,
  ...over,
});

let alert: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-1'), request('bk-2')] } } as any);
});
afterEach(() => alert.mockRestore());

async function open() {
  await render(<BuddyRequests />);
  await act(async () => {});
}

it('opens the Decline sheet for the named request, and declines it only after a reason and confirm', async () => {
  mockParams = { decline: 'bk-2' };
  await open();
  expect(screen.getByText('Decline booking')).toBeTruthy();
  expect(declineBooking).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Select a reason'));
  expect(declineBooking).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Unavailable on this date'));
  jest.mocked(declineBooking).mockResolvedValue({ ok: true, data: { ok: true } } as any);
  await fireEvent.press(screen.getByText('Decline request'));
  expect(declineBooking).toHaveBeenCalledTimes(1);
  expect(declineBooking).toHaveBeenCalledWith('bk-2', 'Unavailable on this date');
  expect(alert).not.toHaveBeenCalled();
});

it('lists a rebooked (pending) request and opens its Decline sheet from the link', async () => {
  jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-1'), request('bk-3', { status: 'pending' })] } } as any);
  mockParams = { decline: 'bk-3' };
  await open();
  expect(alert).not.toHaveBeenCalled();
  expect(screen.getByText('Decline booking')).toBeTruthy();
  await fireEvent.press(screen.getByText('Select a reason'));
  await fireEvent.press(screen.getByText('Unavailable on this date'));
  jest.mocked(declineBooking).mockResolvedValue({ ok: true, data: { ok: true } } as any);
  await fireEvent.press(screen.getByText('Decline request'));
  expect(declineBooking).toHaveBeenCalledWith('bk-3', 'Unavailable on this date');
});

it('does not open the Decline sheet without a decline link', async () => {
  await open();
  expect(screen.queryByText('Decline booking')).toBeNull();
  expect(alert).not.toHaveBeenCalled();
});

it.each([
  ['is not in the list', [request('bk-1')]],
  ['was already accepted', [request('bk-1'), request('bk-2', { buddyAccepted: true })]],
] as const)('says so when the named request %s', async (_why, requests) => {
  jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests } } as any);
  mockParams = { decline: 'bk-2' };
  await open();
  expect(screen.queryByText('Decline booking')).toBeNull();
  expect(alert).toHaveBeenCalledWith('Request not found', 'This request is no longer waiting for your answer.');
  expect(declineBooking).not.toHaveBeenCalled();
});

it('waits for a failed list read to succeed before deciding', async () => {
  jest.mocked(getDashboardRequests).mockResolvedValueOnce({ ok: false, error: 'network' } as any);
  mockParams = { decline: 'bk-2' };
  await open();
  expect(alert).not.toHaveBeenCalled();
  expect(screen.queryByText('Decline booking')).toBeNull();
});
