/**
 * A Buddy request stops being answerable at the server's `answerBy` (its answer
 * deadline or the service start, whichever is first), and the request sweeper
 * only runs now and then. The Requests screen can stay open past that moment,
 * or come back from the background long after it. It must then not send an
 * answer the server will refuse, nor keep offering one: it rechecks a shown
 * request before every answer, takes a request that is no longer waiting off
 * the list, and rereads the list when the app comes back (Pulse server lab,
 * round 2, 2026-12-17).
 */
import React from 'react';
import { Alert, AppState } from 'react-native';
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
  suggestChanges: jest.fn(),
  appointmentAction: jest.fn(),
}));

import BuddyRequests from '../buddy-dashboard/requests.tsx';
import { acceptBooking, declineBooking, getDashboardRequests, suggestChanges } from '../../../src/services/rentABuddy';

const NOW = Date.parse('2099-02-27T12:00:00.000Z');
const MIN = 60_000;
const at = (ms: number) => new Date(ms).toISOString();

const request = (id: string, over: Partial<BuddyBooking> = {}): BuddyBooking => ({
  id, buddyId: 'buddy-profile-1', travelerId: 'traveler-1', packageId: null, tripId: null,
  bookingDate: '2099-03-01', startTime: '10:00', durationH: 2, groupSize: 1, city: 'Lisbon', category: 'city_tour',
  notes: null, totalUsd: 60, status: 'pending', cancelledAt: null, confirmedAt: null, completedAt: null,
  createdAt: '2099-01-01T00:00:00Z', updatedAt: '2099-01-01T00:00:00Z', routePlan: [], telegraphThreadId: null,
  answerBy: at(NOW + 30 * MIN),
  ...over,
});

let alert: jest.SpyInstance;
let clock: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  clock = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  jest.mocked(getDashboardRequests).mockResolvedValue({
    ok: true, data: { requests: [request('bk-open'), request('bk-soon', { answerBy: at(NOW + MIN) })] },
  } as any);
});
afterEach(() => { alert.mockRestore(); clock.mockRestore(); });

async function open() {
  await render(<BuddyRequests />);
  await act(async () => {});
}
const passTime = (ms: number) => clock.mockReturnValue(NOW + ms);
// The second card on screen is bk-soon (list order is the server's).
const second = (label: string) => screen.getAllByText(label)[1];

it('lists both answerable requests, a current positive control included', async () => {
  await open();
  expect(screen.getAllByText('Accept')).toHaveLength(2);
  expect(getDashboardRequests).toHaveBeenCalledTimes(1);
});

it('does not list a request whose answerBy has already passed when the list arrives', async () => {
  jest.mocked(getDashboardRequests).mockResolvedValue({
    ok: true, data: { requests: [request('bk-open'), request('bk-late', { answerBy: at(NOW - 1) })] },
  } as any);
  await open();
  expect(screen.getAllByText('Accept')).toHaveLength(1);
});

it('withholds Accept once the shown request has expired: no call, off the list, says so, rereads', async () => {
  await open();
  passTime(2 * MIN);
  jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-open')] } } as any);
  await fireEvent.press(second('Accept'));
  await act(async () => {});
  expect(acceptBooking).not.toHaveBeenCalled();
  expect(alert).toHaveBeenCalledWith('Request expired', 'This request is no longer waiting for your answer.');
  expect(screen.getAllByText('Accept')).toHaveLength(1);
  expect(getDashboardRequests).toHaveBeenCalledTimes(2);
});

it('still accepts the current request at the same moment', async () => {
  await open();
  passTime(2 * MIN);
  jest.mocked(acceptBooking).mockResolvedValue({ ok: true, data: { ok: true } } as any);
  await fireEvent.press(screen.getAllByText('Accept')[0]);
  expect(acceptBooking).toHaveBeenCalledWith('bk-open');
  expect(alert).toHaveBeenCalledWith('Booking accepted!', expect.any(String));
});

it("takes the request off the list when the server says it expired (sweeper or clock skew)", async () => {
  await open();
  jest.mocked(acceptBooking).mockResolvedValue({ ok: false, error: 'request_expired' } as any);
  await fireEvent.press(second('Accept'));
  await act(async () => {});
  expect(acceptBooking).toHaveBeenCalledWith('bk-soon');
  expect(alert).toHaveBeenCalledWith('Request expired', 'This request is no longer waiting for your answer.');
  expect(alert).not.toHaveBeenCalledWith('Error', expect.anything());
  expect(getDashboardRequests).toHaveBeenCalledTimes(2);
});

it.each(['invalid_transition', 'not_found'])(
  'takes the request off the list when the server answers %s (answered or cancelled elsewhere)', async (code) => {
    await open();
    jest.mocked(acceptBooking).mockResolvedValue({ ok: false, error: code } as any);
    await fireEvent.press(second('Accept'));
    await act(async () => {});
    expect(alert).toHaveBeenCalledWith('Request not found', 'This request is no longer waiting for your answer.');
    expect(getDashboardRequests).toHaveBeenCalledTimes(2);
  });

it('keeps an ordinary failure on the list with its error', async () => {
  await open();
  jest.mocked(acceptBooking).mockResolvedValue({ ok: false, error: 'network_error' } as any);
  await fireEvent.press(second('Accept'));
  expect(alert).toHaveBeenCalledWith('Error', expect.any(String));
  expect(screen.getAllByText('Accept')).toHaveLength(2);
});

it('withholds a Decline confirmed after the request expired with the sheet open', async () => {
  mockParams = { decline: 'bk-soon' };
  await open();
  expect(screen.getByText('Decline booking')).toBeTruthy();
  await fireEvent.press(screen.getByText('Select a reason'));
  await fireEvent.press(screen.getByText('Unavailable on this date'));
  passTime(2 * MIN);
  await fireEvent.press(screen.getByText('Decline request'));
  await act(async () => {});
  expect(declineBooking).not.toHaveBeenCalled();
  expect(alert).toHaveBeenCalledWith('Request expired', 'This request is no longer waiting for your answer.');
});

it('does not open the Decline sheet from a link to a request that expired while the list was loaded', async () => {
  await open();
  passTime(2 * MIN);
  mockParams = { decline: 'bk-soon' };
  await render(<BuddyRequests />);
  await act(async () => {});
  expect(screen.queryByText('Decline booking')).toBeNull();
  expect(declineBooking).not.toHaveBeenCalled();
});

it('withholds Suggest changes once the request has expired', async () => {
  await open();
  await fireEvent.press(second('Suggest changes'));
  passTime(2 * MIN);
  await fireEvent.press(screen.getByText('Send suggestion'));
  await act(async () => {});
  expect(suggestChanges).not.toHaveBeenCalled();
  expect(alert).toHaveBeenCalledWith('Request expired', 'This request is no longer waiting for your answer.');
});

it('rereads the list when the app comes back to the foreground', async () => {
  await open();
  const listener = jest.mocked(AppState.addEventListener).mock.calls.at(-1)?.[1] as (s: string) => void;
  expect(listener).toBeInstanceOf(Function);
  jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-open')] } } as any);
  await act(async () => { listener('background'); });
  expect(getDashboardRequests).toHaveBeenCalledTimes(1);
  await act(async () => { listener('active'); });
  expect(getDashboardRequests).toHaveBeenCalledTimes(2);
  expect(screen.getAllByText('Accept')).toHaveLength(1);
});
