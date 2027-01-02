/**
 * active.tsx — the traveller's live session (testing mode, lane tm-rab, PLAT-F45).
 *
 *   E1  "End session" COMPLETES the booking (completeBooking) and only then
 *       goes to the review — it used to navigate without any server write, so
 *       the booking stayed in_progress and the review route refused;
 *   E2  a gate refusal leaves the traveller on the session with the gate card
 *       (which gate, what unblocks it), and does not navigate;
 *   E3  the emergency phrase opens its private prompt, and "I am okay"
 *       records a check_ok check-in;
 *   E4  "I've arrived" posts an arrival check-in;
 *   E6  the clock, the cash and the words on the page are the server's, not the page's own.
 *
 * Run: pnpm --dir travel-buddy-standalone test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, fireEvent, waitFor } from '@testing-library/react-native';

let mockParams: { bookingId?: string } = { bookingId: 'bk-1' };
// NOTE: intentional stub — only replace/push/back and the booking id param are read.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => mockParams,
}));

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('../../../src/hooks/useBottomInset', () => ({
  ...jest.requireActual('../../../src/hooks/useBottomInset'),
  useStickyBarInset: () => ({ inset: 100, onBarLayout: () => {} }),
}));

jest.mock('../../../src/services/safeReturn', () => ({
  ...jest.requireActual('../../../src/services/safeReturn'),
  getActiveSession: jest.fn().mockResolvedValue({ session: null }),
}));

const mockGet = jest.fn();
const mockComplete = jest.fn();
const mockPhrase = jest.fn();
const mockCheckIn = jest.fn();
const mockAddTime = jest.fn();
const mockRight = jest.fn();
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getBooking: (...a: unknown[]) => mockGet(...a),
  completeBooking: (...a: unknown[]) => mockComplete(...a),
  triggerEmergencyPhrase: (...a: unknown[]) => mockPhrase(...a),
  submitCheckIn: (...a: unknown[]) => mockCheckIn(...a),
  addExtraTime: (...a: unknown[]) => mockAddTime(...a),
  getReviewRight: (...a: unknown[]) => mockRight(...a),
}));

import { router } from 'expo-router';
import RentABuddyActive from '../active';

const BOOKING = {
  id: 'bk-1', buddyId: 'bp', travelerId: 't', packageId: null, tripId: null, bookingDate: '2026-10-10',
  startTime: '10:00', durationH: 2, groupSize: 1, city: 'Lisbon', category: 'city', notes: null, totalUsd: 60,
  status: 'in_progress', cancelledAt: null, confirmedAt: null, completedAt: null, createdAt: '', updatedAt: '',
  routePlan: [], telegraphThreadId: null,
};

async function pressEnd(getAllByText: (t: string) => unknown[]) {
  const first = getAllByText('End session');
  await fireEvent.press(first[first.length - 1] as never);
  await waitFor(() => expect(getAllByText('End session').length).toBeGreaterThan(1));
  const all = getAllByText('End session');
  await fireEvent.press(all[all.length - 1] as never);
}

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  [mockGet, mockComplete, mockPhrase, mockCheckIn, mockAddTime, mockRight].forEach((m) => m.mockReset());
  (router.replace as jest.Mock).mockClear();
  mockGet.mockResolvedValue({ ok: true, data: { booking: BOOKING } });
});
afterEach(() => { jest.restoreAllMocks(); mockParams = { bookingId: 'bk-1' }; });

describe('active session', () => {
  it('E1 End session completes the booking, then opens the review', async () => {
    mockComplete.mockResolvedValue({ ok: true, data: { ok: true } });
    mockRight.mockResolvedValue({ ok: true, data: { eligible: true, reviews: [] } });
    const { findAllByText, getAllByText } = await render(<RentABuddyActive />);
    await findAllByText('End session', {}, { timeout: 5000 });
    await pressEnd(getAllByText);
    await waitFor(() => expect(mockComplete).toHaveBeenCalledWith('bk-1'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(
      expect.objectContaining({ params: { bookingId: 'bk-1' } }),
    ));
  });

  it.each([
    ['the booking cannot be reviewed', { ok: true, data: { eligible: false, reviews: [] } }],
    ['that could not be read', { ok: false, error: 'precondition_unavailable' }],
    ['there was no answer', { ok: false, error: 'no_answer', transportFailed: true }],
  ])('E1b after the end, when %s, the booking page opens and not the review form', async (_, right) => {
    mockComplete.mockResolvedValue({ ok: true, data: { ok: true } });
    mockRight.mockResolvedValue(right);
    const { findAllByText, getAllByText } = await render(<RentABuddyActive />);
    await findAllByText('End session', {}, { timeout: 5000 });
    await pressEnd(getAllByText);
    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    expect((router.replace as jest.Mock).mock.calls).toEqual([[{ pathname: '/(rent-a-buddy)/booking/[id]', params: { id: 'bk-1' } }]]);
    expect(mockRight).toHaveBeenCalledWith('bk-1');
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('E2 a gate refusal shows the gate card and does not navigate', async () => {
    mockComplete.mockResolvedValue({ ok: false, error: 'feature_disabled', gate: 'rent_buddy_enabled' });
    const { findAllByText, getAllByText, findByTestId } = await render(<RentABuddyActive />);
    await findAllByText('End session', {}, { timeout: 5000 });
    await pressEnd(getAllByText);
    await fireEvent.press(await findByTestId('active-gate-details', {}, { timeout: 5000 }));
    expect((await findByTestId('active-gate-gate', {}, { timeout: 5000 })).props.children).toBe('rent_buddy_enabled');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('E3 the emergency phrase opens its private prompt; "I am okay" records check_ok', async () => {
    mockPhrase.mockResolvedValue({ ok: true, data: {
      travelerOnly: true, prompt: 'Are you okay? Only you can see this message.',
      options: [{ id: 'ok', label: 'I am okay' }, { id: 'emergency', label: 'Use emergency button' }],
    } });
    mockCheckIn.mockResolvedValue({ ok: true, data: { checkin: { id: 'c1' } } });
    const { findByTestId, getByText } = await render(<RentABuddyActive />);
    await fireEvent.press(await findByTestId('active-emergency-phrase', {}, { timeout: 5000 }));
    await waitFor(() => expect(mockPhrase).toHaveBeenCalledWith('bk-1'));
    expect(getByText('Are you okay? Only you can see this message.')).toBeTruthy();
    await fireEvent.press(await findByTestId('phrase-option-ok'));
    await waitFor(() => expect(mockCheckIn).toHaveBeenCalledWith('bk-1', 'check_ok', 'Lisbon'));
  });

  it("E4 I've arrived posts an arrival check-in", async () => {
    mockCheckIn.mockResolvedValue({ ok: true, data: { checkin: { id: 'c1' } } });
    const { findByTestId } = await render(<RentABuddyActive />);
    await fireEvent.press(await findByTestId('active-checkin-arrival', {}, { timeout: 5000 }));
    await waitFor(() => expect(mockCheckIn).toHaveBeenCalledWith('bk-1', 'arrival', 'Lisbon'));
  });

  it('E5 time that may have been added is not added again before the booking was read', async () => {
    const lost = { ok: false, error: 'network_error', transportFailed: true };
    mockAddTime.mockResolvedValue({ ok: false, error: 'no_answer', transportFailed: true });
    const { findByText, getByText, queryByText, findByTestId, queryByTestId } = await render(<RentABuddyActive />);
    await fireEvent.press(await findByText('Add time', {}, { timeout: 5000 }));
    mockGet.mockResolvedValue(lost);
    await fireEvent.press(getByText(/^Add (1|\d) ?h/));
    await findByTestId('stale-note');
    expect((Alert.alert as jest.Mock).mock.calls.at(-1)![0]).toBe('No reply yet');
    expect(getByText('Add time')).toBeDisabled();
    await fireEvent.press(getByText('Add time'));
    expect(queryByText(/^Add (1|\d) ?h/)).toBeNull();
    expect(mockAddTime).toHaveBeenCalledTimes(1);
    mockGet.mockResolvedValue({ ok: true, data: { booking: { ...BOOKING, durationH: 3 } } });
    await fireEvent.press(getByText('Try again'));
    await waitFor(() => expect(queryByTestId('stale-note')).toBeNull());
    expect(getByText('Add time')).toBeEnabled();
  });
});

describe('E6 what the page says about the session', () => {
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
  const open = async (over: object) => {
    mockGet.mockResolvedValue({ ok: true, data: { booking: { ...BOOKING, ...over } } });
    const view = await render(<RentABuddyActive />);
    await view.findByText('Time elapsed', {}, { timeout: 5000 });
    return view;
  };

  it('the clock runs from the start the server recorded, also when the page is opened later', async () => {
    const { getByText } = await open({ startedAt: ago(3725) });
    getByText('Live session');
    getByText(/^01:02:0\d$/);
    getByText(/^57:5\d$/); // of the two hours booked
  });

  it('before the start no clock runs, and nothing says that it is live', async () => {
    const { getByText, queryByText } = await open({ status: 'confirmed', startedAt: null });
    getByText('Not started');
    getByText('--:--');
    getByText('The time runs from the start of the session');
    expect(queryByText('Live session')).toBeNull();
    expect(queryByText('Remaining')).toBeNull();
  });

  it('after the end the clock stands at the length of the session', async () => {
    const noEnd = await open({ status: 'disputed', startedAt: ago(9000), completedAt: null });
    expect(noEnd.getByText('The session is no longer running. Its end is not recorded.')).toBeTruthy();
    expect(noEnd.queryByText('The start time could not be read')).toBeNull();
    await noEnd.unmount();
    const { getByText, queryByText } = await open({ status: 'completed', startedAt: ago(9000), completedAt: ago(5400) });
    getByText('Session over');
    getByText('01:00:00');
    expect(queryByText('Remaining')).toBeNull();
  });

  it('names the cash the server says is due, and none that is not', async () => {
    const due = await open({ startedAt: ago(60), cashBalanceUsd: 12.5 });
    due.getByText('Cash balance: $12.50');
    await due.unmount();
    for (const over of [{ cashBalanceUsd: 0 }, {}, { cashBalanceUsd: 12.5, cashBalanceConfirmedByBuddy: true }, { cashBalanceUsd: 12.5, settlementHold: true }]) {
      const view = await open({ startedAt: ago(60), ...over });
      expect(view.queryByText(/Cash balance/)).toBeNull();
      await view.unmount();
    }
  });

  it('does not call a Buddy verified: the booking does not say it', async () => {
    const ui = await open({ startedAt: ago(60) }); // the sign is a word, or a drawing with a name
    expect([ui.queryAllByText(/verified/i), ui.queryAllByLabelText(/verified/i), ui.queryAllByTestId('icon-BadgeCheck')].map(found => found.length)).toEqual([0, 0, 0]);
  });

  it('speaks to a Buddy as the Buddy, and sends them to the booking after the end', async () => {
    const view = await open({ startedAt: ago(60), cashBalanceUsd: 12.5, viewerIsTraveler: false });
    view.getByText('Your traveler');
    view.getByText('Your traveler pays you in cash at the end of the session. Never ask for it upfront.');
    expect(view.queryByText('Your Buddy')).toBeNull();
    expect(view.queryByTestId('active-emergency-phrase')).toBeNull(); // the server takes it from the traveller alone
    mockComplete.mockResolvedValue({ ok: true, data: { ok: true } });
    await pressEnd(view.getAllByText as never);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith({ pathname: '/(rent-a-buddy)/booking/[id]', params: { id: 'bk-1' } }));
  });

  it('offers no more time for a reviewed offer, and neither time nor an end once the session is over', async () => {
    const agreed = await open({ startedAt: ago(60), quoteVersion: 1 });
    agreed.getByText('End session');
    expect(agreed.queryByText('Add time')).toBeNull();
    await agreed.unmount();
    const over = await open({ status: 'completed', startedAt: ago(9000), completedAt: ago(5400) });
    expect(over.queryByText('Add time')).toBeNull();
    expect(over.queryByText('End session')).toBeNull();
    over.getByText('I feel unsafe');
  });

  it('without a booking it shows no session, and help stays there', async () => {
    mockParams = {};
    const { getByText, getAllByText, queryByText } = await render(<RentABuddyActive />);
    getByText('No session is open');
    expect(queryByText('Time elapsed')).toBeNull();
    expect(getAllByText(/unsafe|emergency/i).length).toBeGreaterThan(0);
    expect(mockGet).not.toHaveBeenCalled();
  });
});
