/**
 * Live Pulse's "Decline" on a booking request a buddy received arrives as
 * /(rent-a-buddy)/buddy-dashboard/requests?decline=:id (Pulse buttons lab,
 * 2026-12-17). It must open that request's own Decline sheet — with its reason
 * — and decline nothing until the buddy confirms there. A request that is no
 * longer waiting for an answer is not in the list, so the screen says so.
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
  appointmentAction: jest.fn(),
  suggestChanges: jest.fn(),
  getBuddyBlockedDates: jest.fn(),
}));

import BuddyRequests from '../buddy-dashboard/requests.tsx';
import { acceptBooking, appointmentAction, declineBooking, getBuddyBlockedDates, getDashboardRequests, suggestChanges } from '../../../src/services/rentABuddy';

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

// ── The answer window (api-server lib/rentBuddyAnswerWindow.ts) ──────────────
// The server withholds a closed request and sends `answerBy` with each one it
// lists. The screen rechecks a request it already shows: when the app resumes,
// and before it sends an Accept or a Decline.
describe('a request whose answer window closes', () => {
  const HOUR = 3_600_000;
  const later = () => new Date(Date.now() + HOUR).toISOString();
  const earlier = () => new Date(Date.now() - 60_000).toISOString();
  let appStateHandlers: Array<(s: string) => void> = [];
  let appState: jest.SpyInstance;
  beforeEach(() => {
    appStateHandlers = [];
    appState = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, h: (s: string) => void) => {
      appStateHandlers.push(h);
      return { remove: () => { appStateHandlers = appStateHandlers.filter((x) => x !== h); } };
    }) as any);
  });
  afterEach(() => { appState.mockRestore(); if (jest.isMockFunction(Date.now)) (Date.now as unknown as jest.SpyInstance).mockRestore(); });

  it('shows both waiting statuses inside their window, withholds one past it, and counts only what it shows', async () => {
    jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [
      request('bk-req', { answerBy: later() }),
      request('bk-pend', { status: 'pending', answerBy: later(), city: 'Porto' }),
      request('bk-late', { status: 'pending', answerBy: earlier(), city: 'Faro' }),
    ] } } as any);
    await open();
    expect(screen.getAllByText('Accept')).toHaveLength(2);
    expect(screen.getByText('Porto')).toBeTruthy();
    expect(screen.queryByText('Faro')).toBeNull();
    expect(screen.getByText('2')).toBeTruthy();
  });

  it('says a request past its window is no longer waiting when Decline names it', async () => {
    jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-1', { answerBy: later() }), request('bk-2', { answerBy: earlier() })] } } as any);
    mockParams = { decline: 'bk-2' };
    await open();
    expect(screen.queryByText('Decline booking')).toBeNull();
    expect(alert).toHaveBeenCalledWith('Request not found', 'This request is no longer waiting for your answer.');
  });

  it('re-reads the list when the app resumes, and drops a request that closed meanwhile', async () => {
    jest.mocked(getDashboardRequests).mockResolvedValueOnce({ ok: true, data: { requests: [request('bk-1', { answerBy: later() }), request('bk-2', { answerBy: later(), city: 'Porto' })] } } as any);
    await open();
    expect(screen.getByText('Porto')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    jest.mocked(getDashboardRequests).mockResolvedValueOnce({ ok: true, data: { requests: [request('bk-1', { answerBy: later() })] } } as any);
    await act(async () => { appStateHandlers.forEach((h) => h('background')); });
    expect(getDashboardRequests).toHaveBeenCalledTimes(1);
    await act(async () => { appStateHandlers.forEach((h) => h('active')); });
    expect(getDashboardRequests).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Porto')).toBeNull();
    expect(screen.getAllByText('Accept')).toHaveLength(1);
  });

  it('does not send an Accept for a request whose window closed while it was on screen', async () => {
    const closesAt = Date.now() + HOUR;
    jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-1', { status: 'pending', answerBy: new Date(closesAt).toISOString() })] } } as any);
    await open();
    jest.spyOn(Date, 'now').mockReturnValue(closesAt);
    jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [] } } as any);
    await fireEvent.press(screen.getByText('Accept'));
    await act(async () => {});
    expect(acceptBooking).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Request closed', 'This request is no longer waiting for your answer.');
    expect(screen.queryByText('Accept')).toBeNull();
    expect(getDashboardRequests).toHaveBeenCalledTimes(2);
  });

  it('does not send a Decline for a request whose window closed while its sheet was open', async () => {
    const closesAt = Date.now() + HOUR;
    jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-1', { answerBy: new Date(closesAt).toISOString() })] } } as any);
    mockParams = { decline: 'bk-1' };
    await open();
    await fireEvent.press(screen.getByText('Select a reason'));
    await fireEvent.press(screen.getByText('Unavailable on this date'));
    jest.spyOn(Date, 'now').mockReturnValue(closesAt + 1);
    await fireEvent.press(screen.getByText('Decline request'));
    await act(async () => {});
    expect(declineBooking).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Request closed', 'This request is no longer waiting for your answer.');
  });

  it.each(['request_expired', 'invalid_transition'])('takes a request off when the server answers %s, and re-reads', async (code) => {
    jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-1', { answerBy: later() })] } } as any);
    await open();
    jest.mocked(acceptBooking).mockResolvedValue({ ok: false, error: code } as any);
    jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [] } } as any);
    await fireEvent.press(screen.getByText('Accept'));
    await act(async () => {});
    expect(acceptBooking).toHaveBeenCalledWith('bk-1');
    expect(alert).toHaveBeenCalledWith('Request closed', 'This request is no longer waiting for your answer.');
    expect(screen.queryByText('Accept')).toBeNull();
    expect(getDashboardRequests).toHaveBeenCalledTimes(2);
  });

  it('takes a quote off when its owner answers stale_appointment_quote', async () => {
    jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-q', { quoteVersion: 2, generation: 0, answerBy: later() })] } } as any);
    await open();
    jest.mocked(appointmentAction).mockResolvedValue({ ok: false, error: 'stale_appointment_quote' } as any);
    await fireEvent.press(screen.getByText('Accept'));
    await act(async () => {});
    expect(appointmentAction).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith('Request closed', 'This request is no longer waiting for your answer.');
  });

  it('accepts a current request as before (positive control)', async () => {
    jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-1', { status: 'pending', answerBy: later() })] } } as any);
    await open();
    jest.mocked(acceptBooking).mockResolvedValue({ ok: true, data: { ok: true } } as any);
    await fireEvent.press(screen.getByText('Accept'));
    await act(async () => {});
    expect(acceptBooking).toHaveBeenCalledWith('bk-1');
    expect(alert).toHaveBeenCalledWith('Booking accepted!', expect.any(String));
  });

  describe('Suggest changes (a suggestion answers the request too)', () => {
    beforeEach(() => { jest.mocked(getBuddyBlockedDates).mockResolvedValue({ ok: true, data: { blocked: [] } } as any); });

    it('does not send a suggestion for a request whose window closed while its sheet was open', async () => {
      const closesAt = Date.now() + HOUR;
      jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-1', { status: 'pending', answerBy: new Date(closesAt).toISOString() })] } } as any);
      await open();
      await fireEvent.press(screen.getByText('Suggest changes'));
      await act(async () => {});
      jest.spyOn(Date, 'now').mockReturnValue(closesAt);
      jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [] } } as any);
      await fireEvent.press(screen.getByText('Send suggestion'));
      await act(async () => {});
      expect(suggestChanges).not.toHaveBeenCalled();
      expect(alert).toHaveBeenCalledWith('Request closed', 'This request is no longer waiting for your answer.');
      expect(screen.queryByText('Accept')).toBeNull();
    });

    it('takes a request off when the server refuses the suggestion with request_expired, and re-reads', async () => {
      jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-1', { answerBy: later() })] } } as any);
      await open();
      await fireEvent.press(screen.getByText('Suggest changes'));
      await act(async () => {});
      jest.mocked(suggestChanges).mockResolvedValue({ ok: false, error: 'request_expired' } as any);
      jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [] } } as any);
      await fireEvent.press(screen.getByText('Send suggestion'));
      await act(async () => {});
      expect(suggestChanges).toHaveBeenCalledTimes(1);
      expect(alert).toHaveBeenCalledWith('Request closed', 'This request is no longer waiting for your answer.');
      expect(getDashboardRequests).toHaveBeenCalledTimes(2);
    });

    it('says so when the length is no number, and sends nothing without it', async () => {
      jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-1', { status: 'pending', answerBy: later() })] } } as any);
      await open();
      await fireEvent.press(screen.getByText('Suggest changes'));
      await act(async () => {});
      const length = String((request('bk-1') as { durationH: number }).durationH);
      await fireEvent.changeText(screen.getByDisplayValue(length), '3 hours');
      await fireEvent.press(screen.getByText('Send suggestion'));
      await act(async () => {});
      expect(suggestChanges).not.toHaveBeenCalled();
      expect(alert).toHaveBeenLastCalledWith('Error', 'Duration (hours): enter a number such as 12.50.');
    });

    it('sends a suggestion for a current request as before (positive control)', async () => {
      jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-1', { status: 'pending', answerBy: later() })] } } as any);
      await open();
      await fireEvent.press(screen.getByText('Suggest changes'));
      await act(async () => {});
      jest.mocked(suggestChanges).mockResolvedValue({ ok: true, data: { ok: true } } as any);
      await fireEvent.press(screen.getByText('Send suggestion'));
      await act(async () => {});
      expect(suggestChanges).toHaveBeenCalledWith('bk-1', expect.objectContaining({ proposedDate: '2099-03-01' }));
      expect(alert).toHaveBeenCalledWith('Suggestion sent', expect.any(String));
    });
  });

  it('keeps showing a request from a server that sends no answerBy', async () => {
    jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests: [request('bk-1')] } } as any);
    await open();
    expect(screen.getAllByText('Accept')).toHaveLength(1);
  });
});
