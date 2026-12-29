/**
 * Live Pulse's "Cancel" on a pending Buddy request arrives as
 * /(rent-a-buddy)/booking/:id?intent=cancel (Pulse buttons lab, 2026-12-17).
 *
 * It must open this page's own "Cancel booking?" confirmation — the one the
 * "Cancel booking" button opens, with its refund wording — and cancel nothing
 * until the traveller confirms there. A booking this page would not offer to
 * cancel says so instead of landing silently on a page without Cancel.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { BuddyBooking } from '../../../src/services/rentABuddy';

let mockParams: Record<string, string> = { id: 'bk-1' };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentional stub — a signed-in traveller; the session is not under test.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: 'traveler-1', isAuthed: true, configured: true }) }));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getBooking: jest.fn(),
  cancelBooking: jest.fn(),
  appointmentAction: jest.fn(),
  getBuddyBlockedDates: jest.fn().mockResolvedValue({ ok: true, data: { blocked: [] } }),
}));
// NOTE: intentional stub — the device meeting card is not under test.
jest.mock('../../../src/services/rabMeetingCard', () => ({
  updateMeetingCard: jest.fn().mockResolvedValue(true),
  forgetMeetingCard: jest.fn().mockResolvedValue(undefined),
}));
// NOTE: intentional stubs — panels with their own reads; not under test here.
jest.mock('../../../src/components/rentabuddy/ServiceReceiptPanel', () => ({ ServiceReceiptPanel: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/rentabuddy/ApproachPanel', () => ({ ApproachPanel: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/rentabuddy/ServicePlanPanel', () => ({ ServicePlanPanel: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/rentabuddy/LateRescuePanel', () => ({ LateRescuePanel: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/rentabuddy/BookingRecoveryOptions', () => ({ BookingRecoveryOptions: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/rentabuddy/BookingLifecyclePanel', () => ({ BookingLifecyclePanel: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/rentBuddy/SessionAgendaEditor', () => ({ SessionAgendaEditor: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/rentBuddy/OfflineMeetingCard', () => ({ OfflineMeetingCard: () => null }));

import BookingDetail from '../booking/[id].tsx';
import { cancelBooking, getBooking } from '../../../src/services/rentABuddy';

const booking = (status: string): BuddyBooking => ({
  id: 'bk-1', buddyId: 'buddy-profile-1', travelerId: 'traveler-1', packageId: null, tripId: null,
  bookingDate: '2099-03-01', startTime: '10:00', durationH: 2, groupSize: 1, city: 'Lisbon', category: 'city_tour',
  notes: null, totalUsd: 60, status: status as BuddyBooking['status'], cancelledAt: null, confirmedAt: null, completedAt: null,
  createdAt: '2099-01-01T00:00:00Z', updatedAt: '2099-01-01T00:00:00Z', routePlan: [], telegraphThreadId: null,
  viewerIsTraveler: true,
});

let alert: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { id: 'bk-1' };
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => alert.mockRestore());

async function open(status: string) {
  jest.mocked(getBooking).mockResolvedValue({ ok: true, data: { booking: booking(status) } } as any);
  const view = await render(<BookingDetail />);
  await act(async () => {});
  return view;
}

it.each(['requested', 'scheduled', 'pending'])('opens the cancel confirmation for a %s booking, and cancels only on confirm', async (status) => {
  mockParams = { id: 'bk-1', intent: 'cancel' };
  await open(status);
  expect(screen.getByText('Cancel booking?')).toBeTruthy();
  expect(cancelBooking).not.toHaveBeenCalled();
  jest.mocked(cancelBooking).mockResolvedValue({ ok: true, data: { ok: true } } as any);
  const confirm = screen.getAllByText('Cancel booking');
  await fireEvent.press(confirm[confirm.length - 1]);
  expect(cancelBooking).toHaveBeenCalledWith('bk-1', '');
});

it('Keep booking closes the confirmation and cancels nothing', async () => {
  mockParams = { id: 'bk-1', intent: 'cancel' };
  await open('requested');
  await fireEvent.press(screen.getByText('Keep booking'));
  expect(screen.queryByText('Cancel booking?')).toBeNull();
  expect(cancelBooking).not.toHaveBeenCalled();
});

it('a reason that the traveller dropped is not there when they come back to it', async () => {
  mockParams = { id: 'bk-1', intent: 'cancel' };
  await open('requested');
  await fireEvent.changeText(screen.getByLabelText('Reason for cancellation (optional)'), 'A private matter');
  await fireEvent.press(screen.getByText('Keep booking'));
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Stop writing?']);
  await act(async () => { alert.mock.calls[0]![2].find((b: { text: string }) => b.text === 'Stop').onPress(); });
  await fireEvent.press(screen.getByText('Cancel booking'));
  expect(screen.getByLabelText('Reason for cancellation (optional)').props.value).toBe('');
});

it('does not open the confirmation without intent=cancel', async () => {
  await open('requested');
  expect(screen.queryByText('Cancel booking?')).toBeNull();
  expect(alert).not.toHaveBeenCalled();
});

it.each(['completed', 'declined'])('says a %s booking cannot be cancelled instead of opening nothing', async (status) => {
  mockParams = { id: 'bk-1', intent: 'cancel' };
  await open(status);
  expect(screen.queryByText('Cancel booking?')).toBeNull();
  expect(alert).toHaveBeenCalledWith('Cannot cancel this booking',
    'This booking can no longer be cancelled. Its current status is shown on this page.');
  expect(cancelBooking).not.toHaveBeenCalled();
});

it('displays manual review and submits exactly the terms shown, then reloads on refusal without retrying', async () => {
  mockParams = { id: 'bk-1', intent: 'cancel' };
  const cancelTerms = { basis: 'review' as const, changeId: 'dd420ec4-0f59-42ed-a52a-71cb856096aa', step: 3 };
  jest.mocked(getBooking).mockResolvedValue({ok: true, data: {booking: {...booking('scheduled'), cancelTerms}}});
  jest.mocked(cancelBooking).mockResolvedValue({ok: false, error: 'terms_changed'});
  await render(<BookingDetail />);
  expect(screen.getByText(/A person will review your refund/)).toBeTruthy();
  expect(screen.queryByText(/any payment collected through the app qualifies for a full refund/)).toBeNull();
  const buttons = screen.getAllByText('Cancel booking');
  await fireEvent.press(buttons[buttons.length - 1]);
  expect(cancelBooking).toHaveBeenCalledWith('bk-1', '', cancelTerms);
  expect(cancelBooking).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith('Review cancellation again', expect.any(String));
  expect(getBooking).toHaveBeenCalledTimes(2);
});

it('offers a refresh rather than cancellation when refund terms cannot be read', async () => {
  mockParams = { id: 'bk-1', intent: 'cancel' };
  jest.mocked(getBooking).mockResolvedValue({ok: true, data: {booking: {...booking('scheduled'), cancelTerms: {basis: 'unavailable'}}}});
  await render(<BookingDetail />);
  expect(screen.queryByText('Cancel booking?')).toBeNull();
  await fireEvent.press(screen.getByText('Refresh refund terms'));
  expect(getBooking).toHaveBeenCalledTimes(2);
  expect(cancelBooking).not.toHaveBeenCalled();
});

it.each([
  ['rescue_review_required', /Nothing was cancelled.*reported delay/],
  ['cancel_refused', /Nothing was cancelled/],
  ['cancel_unconfirmed', /may have gone through/],
] as const)('explains %s and refreshes without resending', async (error, message) => {
  mockParams = { id: 'bk-1', intent: 'cancel' };
  jest.mocked(getBooking).mockResolvedValue({ok: true, data: {booking: {...booking('scheduled'), cancelTerms: {basis: 'none', changeId: null, step: null}}}});
  jest.mocked(cancelBooking).mockResolvedValue({ok: false, error});
  await render(<BookingDetail />);
  const buttons = screen.getAllByText('Cancel booking');
  await fireEvent.press(buttons[buttons.length - 1]);
  expect(alert).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(message));
  expect(cancelBooking).toHaveBeenCalledTimes(1);
  expect(getBooking).toHaveBeenCalledTimes(2);
});

it.each(['scheduled', 'in_progress'])('"Add Time" above the chat opens the window for it on a %s booking', async (status) => {
  mockParams = { id: 'bk-1', intent: 'add-time' };
  await open(status);
  expect(screen.getByText('Add more time?')).toBeTruthy();
  expect(alert).not.toHaveBeenCalled();
});

it.each([
  ['completed', {}],
  ['scheduled', { quoteVersion: 1 }],
] as const)('says a %s booking (%j) takes no more time instead of opening nothing', async (status, more) => {
  mockParams = { id: 'bk-1', intent: 'add-time' };
  jest.mocked(getBooking).mockResolvedValue({ ok: true, data: { booking: { ...booking(status), ...more } } } as any);
  await render(<BookingDetail />);
  await act(async () => {});
  expect(screen.queryByText('Add more time?')).toBeNull();
  expect(alert).toHaveBeenCalledWith('Cannot add time', expect.any(String));
});

it('a reason that is kept for the second look is not dropped without a question', async () => {
  mockParams = { id: 'bk-1', intent: 'cancel' };
  jest.mocked(cancelBooking).mockResolvedValue({ ok: false, error: 'terms_changed' });
  await open('scheduled');
  const reason = () => screen.getByLabelText('Reason for cancellation (optional)');
  await fireEvent.changeText(reason(), 'A private matter');
  await fireEvent.press(screen.getAllByText('Cancel booking').at(-1)!);
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Review cancellation again']);
  await fireEvent.press(screen.getByText('Cancel booking'));
  expect(reason().props.value).toBe('A private matter');
  await fireEvent.press(screen.getByText('Keep booking'));
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Review cancellation again', 'Stop writing?']);
  expect(reason().props.value).toBe('A private matter');
  await act(async () => { alert.mock.calls[1]![2].find((b: { text: string }) => b.text === 'Stop').onPress(); });
  await fireEvent.press(screen.getByText('Cancel booking'));
  expect(reason().props.value).toBe('');
});
