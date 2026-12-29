/**
 * BookingLifecyclePanel — the booking can now actually move (testing mode,
 * lane tm-rab, WP-01; PLAT-F43, PLAT-F45).
 *
 *   L1  a buddy on an accepted booking gets Start, which calls startBooking and
 *       reloads only after the server says yes;
 *   L2  a refusal by a gate is its OWN state naming the gate and the unblock —
 *       not the generic "didn't go through" Alert;
 *   L3  the traveller confirms a buddy-completed session (travelerConfirmComplete);
 *   L4  the traveller sees the buddy's "suggest another time" in plain words and
 *       can accept it (respondToChangeRequest);
 *   L5  a failed read of the suggestions is an error with retry, never
 *       "No pending suggestions";
 *   L6  check-in posts the server's check-in type;
 *   L7  once the agreed time has come, either side can report that the other did not come;
 *   L8  after such a report both sides can say what happened, and an account that did not arrive is not lost.
 *
 * Run: pnpm --dir travel-buddy-standalone test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';

// NOTE: intentional stub — the panel never navigates except through the gate
// state's optional action; router is stubbed so nothing real mounts.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
}));

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const mockStart = jest.fn();
const mockComplete = jest.fn();
const mockConfirm = jest.fn();
const mockCheckIn = jest.fn();
const mockSuggest = jest.fn();
const mockGetChanges = jest.fn();
const mockRespond = jest.fn();
const mockNoShow = jest.fn();
const mockReport = jest.fn();
jest.mock('../../../services/rentABuddy', () => ({
  ...jest.requireActual('../../../services/rentABuddy'),
  startBooking: (...a: unknown[]) => mockStart(...a),
  completeBooking: (...a: unknown[]) => mockComplete(...a),
  travelerConfirmComplete: (...a: unknown[]) => mockConfirm(...a),
  submitCheckIn: (...a: unknown[]) => mockCheckIn(...a),
  suggestChanges: (...a: unknown[]) => mockSuggest(...a),
  getBookingChangeRequests: (...a: unknown[]) => mockGetChanges(...a),
  respondToChangeRequest: (...a: unknown[]) => mockRespond(...a),
  reportNoShow: (...a: unknown[]) => mockNoShow(...a),
  reportBooking: (...a: unknown[]) => mockReport(...a),
}));

import { BookingLifecyclePanel } from '../BookingLifecyclePanel.tsx';
import type { BuddyBooking } from '../../../services/rentABuddy.ts';

function booking(status: string): BuddyBooking {
  return {
    id: 'bk-1', buddyId: 'bp-1', travelerId: 'trav-1', packageId: null, tripId: null,
    bookingDate: '2026-10-10', startTime: '10:00', durationH: 2, groupSize: 1,
    city: 'Lisbon', category: 'city', notes: null, totalUsd: 60, status: status as BuddyBooking['status'],
    cancelledAt: null, confirmedAt: null, completedAt: null, createdAt: '', updatedAt: '',
    routePlan: [], telegraphThreadId: null,
  };
}

/** Press the Alert button with this text, as a person would. */
function pressAlertButton(text: string) {
  const call = (Alert.alert as jest.Mock).mock.calls.at(-1);
  const buttons = (call?.[2] ?? []) as Array<{ text: string; onPress?: () => void }>;
  const b = buttons.find((x) => x.text === text);
  if (!b) throw new Error(`no alert button "${text}" in ${JSON.stringify(call)}`);
  b.onPress?.();
}

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  [mockStart, mockComplete, mockConfirm, mockCheckIn, mockSuggest, mockGetChanges, mockRespond, mockNoShow, mockReport].forEach((m) => m.mockReset());
  mockGetChanges.mockResolvedValue({ ok: true, data: { bookingStatus: 'scheduled', changeRequests: [] } });
});

afterEach(() => { jest.restoreAllMocks(); });

describe('BookingLifecyclePanel', () => {
  it('L1 buddy starts an accepted booking; reload follows the server yes', async () => {
    mockStart.mockResolvedValue({ ok: true, data: { ok: true } });
    const onChanged = jest.fn();
    const { getByTestId } = await render(<BookingLifecyclePanel booking={booking('scheduled')} party="buddy" onChanged={onChanged} />);
    await fireEvent.press(getByTestId('lifecycle-start'));
    await act(async () => { pressAlertButton('Start session'); });
    await waitFor(() => expect(mockStart).toHaveBeenCalledWith('bk-1'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('L1 a traveller is never offered Start', async () => {
    const { queryByTestId } = await render(<BookingLifecyclePanel booking={booking('scheduled')} party="traveler" onChanged={jest.fn()} />);
    expect(queryByTestId('lifecycle-start')).toBeNull();
  });

  it('L2 a gate refusal is its own state naming the gate', async () => {
    mockStart.mockResolvedValue({ ok: false, error: 'feature_disabled', gate: 'rent_buddy_enabled' });
    const onChanged = jest.fn();
    const { getByTestId, findByTestId } = await render(<BookingLifecyclePanel booking={booking('scheduled')} party="buddy" onChanged={onChanged} />);
    await fireEvent.press(getByTestId('lifecycle-start'));
    await act(async () => { pressAlertButton('Start session'); });
    await fireEvent.press(await findByTestId('lifecycle-gate-details'));
    const gate = await findByTestId('lifecycle-gate-gate');
    expect(gate.props.children).toBe('rent_buddy_enabled');
    expect(getByTestId('lifecycle-gate-unblock').props.children).toMatch(/Admin → Feature flags/);
    expect(onChanged).not.toHaveBeenCalled();
    const titles = (Alert.alert as jest.Mock).mock.calls.map((c) => c[0]);
    expect(titles).not.toContain("That didn't go through");
  });

  it('L3 traveller confirms a buddy-completed session', async () => {
    mockConfirm.mockResolvedValue({ ok: true, data: { ok: true } });
    const onChanged = jest.fn();
    const { getByTestId } = await render(
      <BookingLifecyclePanel booking={booking('completed_pending_traveler_confirmation')} party="traveler" onChanged={onChanged} />,
    );
    await fireEvent.press(getByTestId('lifecycle-confirm'));
    await waitFor(() => expect(mockConfirm).toHaveBeenCalledWith('bk-1'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('L3 the end of a session promises no review: only the server knows whether there is one', async () => {
    mockComplete.mockResolvedValue({ ok: true, data: { ok: true } });
    mockConfirm.mockResolvedValue({ ok: true, data: { ok: true } });
    const said = () => (Alert.alert as jest.Mock).mock.calls.at(-1) as [string, string];
    const running = await render(<BookingLifecyclePanel booking={booking('in_progress')} party="traveler" onChanged={jest.fn()} />);
    await fireEvent.press(running.getByTestId('lifecycle-complete'));
    await act(async () => { pressAlertButton('Complete'); });
    await waitFor(() => expect(said()[0]).toBe('Session complete'));
    expect(said()[1]).not.toMatch(/you can leave a review/i);
    expect(said()[1]).toMatch(/if this booking can be reviewed/i);
    await running.unmount();
    const waiting = await render(<BookingLifecyclePanel booking={booking('completed_pending_traveler_confirmation')} party="traveler" onChanged={jest.fn()} />);
    await fireEvent.press(waiting.getByTestId('lifecycle-confirm'));
    await waitFor(() => expect(said()[0]).toBe('Confirmed'));
    expect(said()[1]).not.toMatch(/you can leave a review/i);
    expect(said()[1]).toMatch(/if this booking can be reviewed/i);
  });

  it('L3 the buddy sees they are waiting, and cannot confirm', async () => {
    const { getByTestId, queryByTestId } = await render(
      <BookingLifecyclePanel booking={booking('completed_pending_traveler_confirmation')} party="buddy" onChanged={jest.fn()} />,
    );
    expect(getByTestId('lifecycle-awaiting-traveler')).toBeTruthy();
    expect(queryByTestId('lifecycle-confirm')).toBeNull();
  });

  it('L4 traveller sees the suggestion in plain words and accepts it', async () => {
    mockGetChanges.mockResolvedValue({
      ok: true,
      data: {
        bookingStatus: 'requested',
        changeRequests: [{
          id: 'cr-1', changeField: 'start_time', currentValue: { start_time: '10:00' },
          proposedValue: { start_time: '14:00' }, reason: 'Morning is booked', status: 'pending',
          requestedByMe: false, responseNote: null, respondedAt: null, createdAt: '',
        }],
      },
    });
    mockRespond.mockResolvedValue({ ok: true, data: { ok: true, decision: 'accept', changeRequestId: 'cr-1' } });
    const { findByText, getByTestId } = await render(<BookingLifecyclePanel booking={booking('requested')} party="traveler" onChanged={jest.fn()} />);
    expect(await findByText(/^Start time: 10:00.AM → 2:00.PM$/)).toBeTruthy();
    await fireEvent.press(getByTestId('change-accept-cr-1'));
    await waitFor(() => expect(mockRespond).toHaveBeenCalledWith('bk-1', 'cr-1', 'accept'));
  });

  it('L4 traveller sees another meeting place in plain words and accepts it', async () => {
    mockGetChanges.mockResolvedValue({ ok: true, data: { bookingStatus: 'requested', changeRequests: [{
      id: 'cr-7', changeField: 'meeting_place', currentValue: { meeting_place: 'Rossio' }, proposedValue: { meeting_place: 'Café A Brasileira, Lisbon' },
      reason: 'There is shade.', status: 'pending', requestedByMe: false, responseNote: null, respondedAt: null, createdAt: '',
    }] } });
    mockRespond.mockResolvedValue({ ok: true, data: { ok: true } });
    const onChanged = jest.fn();
    const { findByText, getByTestId } = await render(<BookingLifecyclePanel booking={booking('requested')} party="traveler" onChanged={onChanged} />);
    expect(await findByText('Meeting place: Rossio → Café A Brasileira, Lisbon')).toBeTruthy();
    await fireEvent.press(getByTestId('change-accept-cr-7'));
    await waitFor(() => expect(mockRespond).toHaveBeenCalledWith('bk-1', 'cr-7', 'accept'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it.each([
    ['change_request_decided', /answered already/], ['change_request_expired', /time for it is over/], ['change_request_stale', /changed in the meantime/],
  ])('L4 an answer that came second or too late (%s) is told in words, and what is on the server is read again', async (error, words) => {
    const change = (status: string) => ({ ok: true, data: { bookingStatus: 'scheduled', changeRequests: [{
      id: 'cr-9', changeField: 'start_time', currentValue: { start_time: '10:00' }, proposedValue: { start_time: '14:00' },
      reason: null, status, requestedByMe: false, responseNote: null, respondedAt: null, createdAt: '',
    }] } });
    mockGetChanges.mockResolvedValueOnce(change('pending')).mockResolvedValue(change('expired'));
    mockRespond.mockResolvedValue({ ok: false, error, httpStatus: 409 });
    const onChanged = jest.fn();
    const { findByTestId, queryByTestId } = await render(<BookingLifecyclePanel booking={booking('scheduled')} party="traveler" onChanged={onChanged} />);
    await fireEvent.press(await findByTestId('change-accept-cr-9'));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith("That didn't go through", expect.stringMatching(words)));
    await waitFor(() => expect(queryByTestId('change-accept-cr-9')).toBeNull());
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(mockRespond).toHaveBeenCalledTimes(1);
  });

  it('L4 an answer that the server could not confirm (504 no_answer) is not called a failure, and the booking is read again', async () => {
    const change = (status: string) => ({ ok: true, data: { bookingStatus: 'scheduled', changeRequests: [{
      id: 'cr-5', changeField: 'start_time', currentValue: { start_time: '10:00' }, proposedValue: { start_time: '14:00' },
      reason: null, status, requestedByMe: false, responseNote: null, respondedAt: null, createdAt: '',
    }] } });
    mockGetChanges.mockResolvedValueOnce(change('pending')).mockResolvedValue(change('approved'));
    mockRespond.mockResolvedValue({ ok: false, error: 'no_answer', httpStatus: 504 });
    const onChanged = jest.fn();
    const { findByTestId, queryByTestId } = await render(<BookingLifecyclePanel booking={booking('scheduled')} party="traveler" onChanged={onChanged} />);
    await fireEvent.press(await findByTestId('change-accept-cr-5'));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('No reply yet', expect.stringMatching(/may or may not/)));
    await waitFor(() => expect(queryByTestId('change-accept-cr-5')).toBeNull());
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(mockRespond).toHaveBeenCalledTimes(1);
  });

  it.each([['change_request_unusable', /Decline it/], ['schedule_conflict', /Another booking takes that time/]])('L4 a change that cannot be put on the booking (%s) stays there to be declined', async (error, words) => {
    mockGetChanges.mockResolvedValue({ ok: true, data: { bookingStatus: 'scheduled', changeRequests: [{
      id: 'cr-8', changeField: 'duration_h', currentValue: { duration_h: 2 }, proposedValue: { duration_h: 0 },
      reason: null, status: 'pending', requestedByMe: false, responseNote: null, respondedAt: null, createdAt: '',
    }] } });
    mockRespond.mockResolvedValue({ ok: false, error, httpStatus: 409 });
    const { findByTestId, getByTestId } = await render(<BookingLifecyclePanel booking={booking('scheduled')} party="traveler" onChanged={jest.fn()} />);
    await fireEvent.press(await findByTestId('change-accept-cr-8'));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith("That didn't go through", expect.stringMatching(words)));
    expect(getByTestId('change-decline-cr-8')).toBeTruthy();
  });

  it.each([
    ['accept', 'request_expired', 422, /time to answer this booking request is over/, 2], ['decline', 'invalid_transition', 409, /can't be changed any more/, 2],
    ['accept', 'buddy_unavailable', 409, /doesn't take bookings on that day/, 1], ['accept', 'precondition_unavailable', 503, /try again in a few minutes/, 1],
    ['accept', 'booking_party_unavailable', 409, /can't be changed at the moment.*You can still cancel it/, 1],
  ] as const)('L4 an answer (%s) that is refused with %s is told in words, and read again where the booking is over', async (decision, error, httpStatus, words, reads) => {
    mockGetChanges.mockResolvedValue({ ok: true, data: { bookingStatus: 'requested', changeRequests: [{
      id: 'cr-6', changeField: 'date', currentValue: { date: '2026-10-10' }, proposedValue: { date: '2026-10-11' },
      reason: null, status: 'pending', requestedByMe: false, responseNote: null, respondedAt: null, createdAt: '',
    }] } });
    mockRespond.mockResolvedValue({ ok: false, error, httpStatus });
    const onChanged = jest.fn();
    const { findByTestId } = await render(<BookingLifecyclePanel booking={booking('requested')} party="traveler" onChanged={onChanged} />);
    await fireEvent.press(await findByTestId(`change-${decision}-cr-6`));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith("That didn't go through", expect.stringMatching(words)));
    await waitFor(() => expect(mockGetChanges).toHaveBeenCalledTimes(reads));
    expect(onChanged).toHaveBeenCalledTimes(reads - 1);
    expect(mockRespond).toHaveBeenCalledTimes(1);
  });

  it('L4 the side that suggested only waits', async () => {
    mockGetChanges.mockResolvedValue({
      ok: true,
      data: { bookingStatus: 'requested', changeRequests: [{
        id: 'cr-2', changeField: 'date', currentValue: { date: '2026-10-10' }, proposedValue: { date: '2026-10-11' },
        reason: null, status: 'pending', requestedByMe: true, responseNote: null, respondedAt: null, createdAt: '',
      }] },
    });
    const { findByText, queryByTestId } = await render(<BookingLifecyclePanel booking={booking('requested')} party="buddy" onChanged={jest.fn()} />);
    expect(await findByText(/waiting for the other side/)).toBeTruthy();
    expect(queryByTestId('change-accept-cr-2')).toBeNull();
  });

  it('L5 a failed suggestions read is an error with retry, never an empty list', async () => {
    mockGetChanges.mockResolvedValue({ ok: false, error: 'db_error' });
    const { findByTestId, queryByTestId } = await render(<BookingLifecyclePanel booking={booking('requested')} party="traveler" onChanged={jest.fn()} />);
    expect(await findByTestId('lifecycle-changes-error')).toBeTruthy();
    expect(queryByTestId('lifecycle-changes-empty')).toBeNull();
  });

  it('L6 check-in posts the server check-in type', async () => {
    mockCheckIn.mockResolvedValue({ ok: true, data: { checkin: { id: 'c1' } } });
    const { getByTestId } = await render(<BookingLifecyclePanel booking={booking('in_progress')} party="traveler" onChanged={jest.fn()} />);
    await fireEvent.press(getByTestId('lifecycle-checkin-arrival'));
    await waitFor(() => expect(mockCheckIn).toHaveBeenCalledWith('bk-1', 'arrival', 'Lisbon'));
  });
});

describe('L7 the other side did not come', () => {
  const past = { startsAt: new Date(Date.now() - 20 * 60_000).toISOString() }, ahead = { startsAt: new Date(Date.now() + 60 * 60_000).toISOString() };

  it('is offered to both sides, only for an accepted booking whose time has come', async () => {
    mockGetChanges.mockResolvedValue({ ok: true, data: { changeRequests: [] } });
    for (const [status, party, times, words] of [
      ['confirmed', 'traveler', past, 'My Buddy did not come'], ['scheduled', 'buddy', past, 'The traveller did not come'],
      ['scheduled', 'traveler', ahead, null], ['requested', 'traveler', past, null], ['in_progress', 'traveler', past, null], ['completed', 'buddy', past, null],
    ] as const) {
      const view = await render(<BookingLifecyclePanel booking={{ ...booking(status), ...times }} party={party} onChanged={jest.fn()} />);
      await act(async () => {});
      expect([status, party, view.queryByTestId('lifecycle-no-show') !== null]).toEqual([status, party, words !== null]);
      if (words) expect(view.getByText(words)).toBeTruthy();
      await view.unmount();
    }
  });

  it('is sent only after a second yes, and the booking is read again', async () => {
    mockGetChanges.mockResolvedValue({ ok: true, data: { changeRequests: [] } });
    mockNoShow.mockResolvedValue({ ok: true, data: { ok: true, disputeId: null } });
    const onChanged = jest.fn();
    const view = await render(<BookingLifecyclePanel booking={{ ...booking('scheduled'), ...past }} party="traveler" onChanged={onChanged} />);
    await fireEvent.press(view.getByTestId('lifecycle-no-show'));
    expect(mockNoShow).not.toHaveBeenCalled();
    await act(async () => { pressAlertButton('Report'); });
    expect(mockNoShow).toHaveBeenCalledWith('bk-1');
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect((Alert.alert as jest.Mock).mock.calls.at(-1)[0]).toBe('Report sent');
  });
});

describe('L8 a no-show was reported', () => {
  it('either side can say what happened; what was not sent stays written', async () => {
    const view = await render(<BookingLifecyclePanel booking={booking('no_show_pending')} party="buddy" onChanged={jest.fn()} />);
    expect(view.getByText(/Both sides have two hours to say what happened/)).toBeTruthy();
    expect(view.queryByTestId('lifecycle-no-show')).toBeNull();
    await fireEvent.press(view.getByText('Say what happened'));
    await fireEvent.press(view.getByTestId('no-show-account-send'));
    expect(mockReport).not.toHaveBeenCalled(); // nothing is written yet
    await fireEvent.changeText(view.getByTestId('no-show-account'), ' I waited at the gate until 10:40. ');
    mockReport.mockResolvedValueOnce({ ok: false, error: 'db_error' }).mockResolvedValueOnce({ ok: true, data: { ok: true } });
    await fireEvent.press(view.getByTestId('no-show-account-send'));
    expect(view.getByDisplayValue(' I waited at the gate until 10:40. ')).toBeTruthy();
    await fireEvent.press(view.getByTestId('no-show-account-send'));
    expect(mockReport.mock.calls).toEqual(Array(2).fill(['bk-1', { reason: 'no_show_account', details: 'I waited at the gate until 10:40.' }]));
    expect((Alert.alert as jest.Mock).mock.calls.at(-1)[0]).toBe('Sent');
    expect(view.queryByTestId('no-show-account')).toBeNull();
  });

  it('what the person dropped is not there the next time', async () => {
    const view = await render(<BookingLifecyclePanel booking={booking('no_show_pending')} party="buddy" onChanged={jest.fn()} />);
    await fireEvent.press(view.getByText('Say what happened'));
    await fireEvent.changeText(view.getByTestId('no-show-account'), 'I was late');
    await fireEvent.press(view.getByText('Never mind'));
    await act(async () => { pressAlertButton('Stop'); });
    await fireEvent.press(view.getByText('Say what happened'));
    expect(view.getByTestId('no-show-account').props.value).toBe('');
  });

  const titles = () => (Alert.alert as jest.Mock).mock.calls.map(([title]) => title);
  /** The account is written and on its way until the returned function answers it. */
  const sending = async () => {
    let answer!: (res: unknown) => void;
    mockReport.mockReturnValueOnce(new Promise((done) => { answer = done; }));
    const view = await render(<BookingLifecyclePanel booking={booking('no_show_pending')} party="buddy" onChanged={jest.fn()} />);
    await fireEvent.press(view.getByText('Say what happened'));
    await fireEvent.changeText(view.getByTestId('no-show-account'), 'I waited');
    await act(async () => { void fireEvent.press(view.getByTestId('no-show-account-send')); });
    return { view, answer: (res: unknown) => act(async () => { answer(res); }) };
  };

  it('what was sent is not in the form the next time', async () => {
    const { view, answer } = await sending();
    await answer({ ok: true, data: { ok: true } });
    expect(titles()).toEqual(['Sent']);
    await fireEvent.press(view.getByText('Say what happened'));
    expect(view.getByTestId('no-show-account').props.value).toBe('');
  });

  it('closed while it is on its way: nothing is asked, and it is still there when it did not arrive', async () => {
    const { view, answer } = await sending();
    await act(async () => { void fireEvent.press(view.getByText('Never mind')); });
    expect([titles(), Boolean(view.queryByTestId('no-show-account'))]).toEqual([[], false]);
    await answer({ ok: false, error: 'db_error' });
    expect(titles()).toHaveLength(1);
    await fireEvent.press(view.getByText('Say what happened'));
    expect(view.getByTestId('no-show-account').props.value).toBe('I waited');
    await fireEvent.press(view.getByText('Never mind'));
    expect(titles().at(-1)).toBe('Stop writing?');
    expect(view.getByTestId('no-show-account').props.value).toBe('I waited');
  });
});
