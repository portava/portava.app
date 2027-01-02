/**
 * The booking screens' own writes when the app misbehaves around them: two taps
 * before the first is drawn, and a reply that never arrives. One intention is
 * one request, and a request whose reply was lost is never called a failure.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router, useLocalSearchParams } from 'expo-router';
import Checkout from '../checkout';
import BookingDetail from '../booking/[id]';
import Active from '../active';
import ServiceCases from '../admin/service-cases';
import * as api from '../../../src/services/rentABuddy';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: jest.fn(),
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// The form reads the module's `default`, which the shared mock does not have: without this it runs with no storage at all.
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true, default: jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
}));
jest.mock('../../../src/hooks/useBottomInset', () => ({
  ...jest.requireActual('../../../src/hooks/useBottomInset'),
  useStickyBarInset: () => ({ inset: 100, onBarLayout: () => {} }), useBottomInset: () => 100, usePlainBottomInset: () => 100,
}));
jest.mock('../../../src/hooks/useRequireAdmin', () => ({
  ...jest.requireActual('../../../src/hooks/useRequireAdmin'),
  useRequireAdmin: () => false,
}));
// NOTE: intentional stub — the real pickers are full modals; each confirms one fixed value.
jest.mock('../../../src/components/selectors/GlobalCalendarPicker', () => ({
  ...jest.requireActual('../../../src/components/selectors/GlobalCalendarPicker'),
  GlobalCalendarPicker: ({ visible, onConfirm }: { visible: boolean; onConfirm: (v: string) => void }) => {
    const { createElement } = require('react'), { Pressable } = require('react-native');
    return visible ? createElement(Pressable, { testID: 'pick-date', onPress: () => onConfirm('2099-06-01') }) : null;
  },
}));
jest.mock('../../../src/components/selectors/GlobalTimePicker', () => ({
  ...jest.requireActual('../../../src/components/selectors/GlobalTimePicker'),
  GlobalTimePicker: ({ visible, onChange }: { visible: boolean; onChange: (v: string) => void }) => {
    const { createElement } = require('react'), { Pressable } = require('react-native');
    return visible ? createElement(Pressable, { testID: 'pick-time', onPress: () => onChange('10:00') }) : null;
  },
}));
jest.mock('../../../src/services/safeReturn', () => ({
  ...jest.requireActual('../../../src/services/safeReturn'), getActiveSession: jest.fn().mockResolvedValue({ session: null }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getBuddyProfile: jest.fn(), getBooking: jest.fn(), getBuddyBlockedDates: jest.fn(), createBooking: jest.fn(), checkoutAppointmentOptions: jest.fn(),
  cancelBooking: jest.fn(), openDispute: jest.fn(), addExtraTime: jest.fn(), rebookBooking: jest.fn(),
  listServiceAppeals: jest.fn(), listSegmentCases: jest.fn(), getPaymentCaseEvidence: jest.fn(), decideSegmentCase: jest.fn(), updateFinanceFollowup: jest.fn(),
}));

const on = (name: keyof typeof api) => api[name] as unknown as jest.Mock;
const ok = (data: unknown) => ({ ok: true, data });
const lost = { ok: false, error: 'Network request failed', transportFailed: true };
/** Two taps before the screen can draw the first. */
const twice = (b: Parameters<typeof fireEvent.press>[0]) => act(async () => { void fireEvent.press(b); void fireEvent.press(b); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const alerts = () => (Alert.alert as unknown as jest.Mock).mock.calls.map((c) => c.slice(0, 2).join(': '));

const buddy = {
  id: 'buddy-77', userId: 'user-77', displayName: 'Carlos', city: 'Lisbon', country: 'PT', categories: ['city'], languages: ['English'], verified: true,
  averageRating: 4.8, reviewCount: 18, hourlyRateUsd: 22, status: 'active', tagline: null, bio: null, coverPhotoUrl: null, responseTimeH: 1,
  distanceKm: null, buddyLevel: null, meetupBaseLat: null, meetupBaseLng: null,
};
const booking = (over: object = {}) => ok({ booking: {
  id: 'bk-1', buddyId: 'buddy-77', travelerId: 't', packageId: null, tripId: null, bookingDate: '2099-06-01', startTime: '10:00', durationH: 2, groupSize: 1,
  city: 'Lisbon', category: 'city', notes: null, totalUsd: 60, status: 'scheduled', cancelledAt: null, confirmedAt: null, completedAt: null,
  createdAt: '', updatedAt: '', routePlan: [], telegraphThreadId: null, ...over,
} });

beforeEach(async () => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  for (const f of ['createBooking', 'checkoutAppointmentOptions', 'cancelBooking', 'openDispute', 'addExtraTime', 'rebookBooking', 'getBooking', 'listServiceAppeals', 'listSegmentCases', 'getPaymentCaseEvidence', 'decideSegmentCase'] as const) on(f).mockReset();
  (router.replace as jest.Mock).mockClear(); (router.push as jest.Mock).mockClear();
  await AsyncStorage.clear();
  await AsyncStorage.setItem('rab_safety_tutorial_shown', '1');
  on('getBuddyProfile').mockResolvedValue(ok({ buddy, packages: [], addons: [], availability: [], reviews: [], savedByMe: false }));
  on('getBuddyBlockedDates').mockResolvedValue(ok({ blocked: [] }));
});
afterEach(() => { jest.restoreAllMocks(); });

describe('booking form', () => {
  async function fill(params: object = {}) {
    (useLocalSearchParams as jest.Mock).mockReturnValue({ buddyId: buddy.id, ...params });
    await render(<Checkout />);
    await fireEvent.press(await screen.findByText('Select date'));
    await fireEvent.press(screen.getByTestId('pick-date'));
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. Louvre main entrance, near the pyramid'), 'Rossio, by the fountain');
    await fireEvent.press(screen.getByText(/I confirm this booking is for cultural, social, or practical travel support only/));
  }

  it('two taps send one request', async () => {
    on('createBooking').mockResolvedValue(ok({ booking: { id: 'bk-9' } }));
    await fill();
    await twice(screen.getByTestId('checkout-confirm-btn'));
    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    await settle();
    expect(on('createBooking')).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledTimes(1);
  });

  it('two taps on an exact offer send one request', async () => {
    const option = { termsDigest: 'a'.repeat(64), sourceVersion: 7, placeId: 'station', meetingPlace: 'Rossio, by the fountain', required: {}, preferred: {}, budgetMinor: null, radiusM: 5000, requireEta: false };
    on('checkoutAppointmentOptions').mockResolvedValue(ok({ options: [option] }));
    on('createBooking').mockResolvedValue(ok({ booking: { id: 'bk-9' } }));
    await fill({ exactTime: '10:00', timezone: 'UTC' });
    await twice(screen.getByTestId('checkout-confirm-btn'));
    await twice(await screen.findByText('Request this offer'));
    await settle();
    expect(on('createBooking')).toHaveBeenCalledTimes(1);
  });

  it('a tap after a refusal is a new request, not a blocked one', async () => {
    on('createBooking').mockResolvedValueOnce({ ok: false, error: 'db_error' }).mockResolvedValue(ok({ booking: { id: 'bk-9' } }));
    await fill();
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await waitFor(() => expect(alerts()[0]).toMatch(/^Booking failed/));
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledTimes(1));
    expect(on('createBooking')).toHaveBeenCalledTimes(2);
  });

  it('a request whose reply was lost is not called a failure', async () => {
    on('createBooking').mockResolvedValue(lost);
    await fill();
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await waitFor(() => expect(alerts()).toHaveLength(1));
    expect(alerts()[0]).toMatch(/^No reply yet: .*may have been sent.*your bookings/i);
  });

  it('an exact offer whose reply was lost says it is safe to send again', async () => {
    const option = { termsDigest: 'a'.repeat(64), sourceVersion: 7, placeId: 'station', meetingPlace: 'Rossio, by the fountain', required: {}, preferred: {}, budgetMinor: null, radiusM: 5000, requireEta: false };
    on('checkoutAppointmentOptions').mockResolvedValue(ok({ options: [option] }));
    on('createBooking').mockResolvedValue(lost);
    await fill({ exactTime: '10:00', timezone: 'UTC' });
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await fireEvent.press(await screen.findByText('Request this offer'));
    await waitFor(() => expect(alerts()).toHaveLength(1));
    expect(alerts()[0]).toMatch(/^No reply yet: .*will not book twice/i);
  });

  it('the same exact offer after a restart is the same request', async () => {
    const option = { termsDigest: 'a'.repeat(64), sourceVersion: 7, placeId: 'station', meetingPlace: 'Rossio, by the fountain', required: {}, preferred: {}, budgetMinor: null, radiusM: 5000, requireEta: false };
    on('checkoutAppointmentOptions').mockResolvedValue(ok({ options: [option] }));
    on('createBooking').mockResolvedValue(lost);
    for (let start = 0; start < 2; start++) {
      await fill({ exactTime: '10:00', timezone: 'UTC' });
      await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
      await fireEvent.press(await screen.findByText('Request this offer'));
      await waitFor(() => expect(on('createBooking')).toHaveBeenCalledTimes(start + 1));
      await screen.unmount();
    }
    const [first, second] = on('createBooking').mock.calls.map((c) => c[0].openKey);
    expect(first).toBeTruthy();
    expect(second).toBe(first);
  });
});

describe('booking page', () => {
  it.each([
    ['requested', 'Meeting place in the request'], ['declined', 'Meeting place in the request'],
    ['scheduled', 'Agreed public meeting place'], ['in_progress', 'Agreed public meeting place'],
  ])('names the meeting place of a booking without a start time, and calls it agreed only when the Buddy accepted (%s)', async (status, label) => {
    (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'bk-1' });
    on('getBooking').mockResolvedValue(booking({ startTime: null, meetingPlace: 'Rossio, by the fountain', viewerIsTraveler: true, status }));
    await render(<BookingDetail />);
    expect(await screen.findByText('Rossio, by the fountain')).toBeTruthy();
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByText(/Your Buddy will confirm the exact public meeting spot/)).toBeNull();
    // The steps below say the same about it. A booking that was declined has none.
    const steps = ['Agreed with your Buddy', 'The place in the request'].filter((note) => screen.queryByText(note));
    expect(steps).toEqual(status === 'declined' ? [] : [label.startsWith('Agreed') ? 'Agreed with your Buddy' : 'The place in the request']);
  });

  const open = async (over: object = {}) => {
    (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'bk-1', bookingId: 'bk-1' });
    on('getBooking').mockResolvedValue(booking(over));
  };

  it('two taps cancel once, and a cancelled booking is not reported as an error', async () => {
    await open();
    on('cancelBooking').mockResolvedValueOnce(ok({ ok: true })).mockResolvedValue({ ok: false, error: 'invalid_transition' });
    await render(<BookingDetail />);
    await fireEvent.press(await screen.findByText('Cancel booking'));
    const buttons = screen.getAllByText('Cancel booking');
    await twice(buttons[buttons.length - 1]!);
    await settle();
    expect(on('cancelBooking')).toHaveBeenCalledTimes(1);
    expect(alerts()).toEqual([expect.stringMatching(/^Booking cancelled/)]);
  });

  it.each([
    ['none', /^No payment was started in the app for this booking/, true],
    ['ended', /was cancelled by the payment provider\. No money was taken/, true],
    ['returned', /was taken and the money was returned\.$/, true],
    ['pending', /still pending and may still go through\. It was not cancelled or refunded/, false],
    ['captured', /was taken and has not been fully refunded/, false],
    ['captured_and_pending', /was taken and has not been fully refunded\. Another payment for it is still pending and may also go through/, false],
    ['returned_and_pending', /was taken and the money was returned\. Another payment for it is still pending and may still go through/, false],
    ['unknown', /could not check the payment.*may still go through/, false],
  ])('a cancelled booking whose payment is %s says so at once and on the page', async (payment, words, settled) => {
    await open({ viewerIsTraveler: true });
    on('cancelBooking').mockResolvedValue(ok({ ok: true, payment }));
    await render(<BookingDetail />);
    await fireEvent.press(await screen.findByText('Cancel booking'));
    expect(screen.getByText(/ask the payment provider to stop any payment that is still open\. Until the provider confirms that, .*may still go through\..*taken after you cancel is returned automatically\. For money you paid before, ask for a refund on this page after you cancel\./)).toBeTruthy();
    expect(screen.queryByText(words)).toBeNull();
    on('getBooking').mockResolvedValue(booking({ viewerIsTraveler: true, status: 'cancelled_by_traveler', cancelledPayment: payment }));
    await fireEvent.press(screen.getAllByText('Cancel booking').at(-1)!);
    await settle();
    expect(alerts()).toEqual([expect.stringMatching(/^Booking cancelled/)]);
    const [, said, buttons] = (Alert.alert as jest.Mock).mock.calls[0];
    expect(said.replace('Your booking has been cancelled. ', '')).toMatch(words);
    expect(screen.getByText(words).props.accessibilityRole).toBe(settled ? undefined : 'alert');
    // Money that can still be taken, or is still held, comes with the way to ask for it.
    expect(buttons?.map((b: { text: string }) => b.text)).toEqual(settled ? undefined : ['OK', 'Ask for a refund']);
    if (buttons) buttons[1].onPress(); else await fireEvent.press(screen.getByText('Ask for a refund'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(rent-a-buddy)/refund-request', params: { bookingId: 'bk-1' } });
  });

  it('the booking was read after the cancellation, and the payment went on meanwhile: the message says the later word', async () => {
    await open({ viewerIsTraveler: true });
    on('cancelBooking').mockResolvedValue(ok({ ok: true, payment: 'pending' }));
    await render(<BookingDetail />);
    await fireEvent.press(await screen.findByText('Cancel booking'));
    on('getBooking').mockResolvedValue(booking({ viewerIsTraveler: true, status: 'cancelled_by_traveler', cancelledPayment: 'captured' }));
    await fireEvent.press(screen.getAllByText('Cancel booking').at(-1)!);
    await settle();
    expect(alerts()).toEqual([expect.stringMatching(/was taken and has not been fully refunded/)]);
  });

  it('the booking cannot be read after the cancellation: the message says what the cancellation answered', async () => {
    await open({ viewerIsTraveler: true });
    on('cancelBooking').mockResolvedValue(ok({ ok: true, payment: 'pending' }));
    await render(<BookingDetail />);
    await fireEvent.press(await screen.findByText('Cancel booking'));
    on('getBooking').mockResolvedValue({ ok: false, error: 'Network request failed', transportFailed: true } as never);
    await fireEvent.press(screen.getAllByText('Cancel booking').at(-1)!);
    await settle();
    expect(alerts()).toEqual([expect.stringMatching(/still pending and may still go through/)]);
  });

  it('says nothing about a payment when the server does not, or uses a word this version does not know', async () => {
    for (const payment of [undefined, 'settled', 'constructor']) {
      (Alert.alert as jest.Mock).mockClear();
      await open();
      on('cancelBooking').mockResolvedValue(ok({ ok: true, payment }));
      const view = await render(<BookingDetail />);
      await fireEvent.press(await screen.findByText('Cancel booking'));
      on('getBooking').mockResolvedValue(booking({ status: 'cancelled_by_traveler', cancelledPayment: payment }));
      await fireEvent.press(screen.getAllByText('Cancel booking').at(-1)!);
      await settle();
      expect((Alert.alert as jest.Mock).mock.calls).toEqual([['Booking cancelled', 'Your booking has been cancelled.']]);
      expect(screen.queryByText(/payment for this booking/)).toBeNull();
      await view.unmount();
    }
  });

  it('offers the refund request to the traveler only, and only where a payment can exist', async () => {
    for (const [viewerIsTraveler, status, offered] of [
      ...['confirmed', 'scheduled', 'in_progress', 'completed_pending_traveler_confirmation', 'completed', 'disputed', 'no_show_pending', 'cancelled', 'cancelled_by_buddy', 'cancelled_by_traveler'].map((s) => [true, s, 1] as const),
      ...['pending', 'requested', 'declined', 'expired'].map((s) => [true, s, 0] as const),
      ...['scheduled', 'completed', 'cancelled_by_buddy'].map((s) => [false, s, 0] as const),
    ]) {
      await open({ viewerIsTraveler, status });
      const view = await render(<BookingDetail />);
      await settle();
      expect([status, screen.queryAllByText('Ask for a refund').length]).toEqual([status, offered]);
      await view.unmount();
    }
  });

  it('a Buddy who cancels is not told to ask for the refund', async () => {
    await open({ viewerIsTraveler: false });
    await render(<BookingDetail />);
    await fireEvent.press(await screen.findByText('Cancel booking'));
    expect(screen.getByText(/may still go through\. The traveler qualifies for a full refund.* It is returned without a request, whenever it was paid\. If a refund of it failed or the payment was disputed, our support team checks it first\.$/)).toBeTruthy();
    expect(screen.queryByText(/on this page after you cancel/)).toBeNull();
  });

  it('the Buddy cancelled: the traveler reads that the money is being returned without a request, or that support checks first', async () => {
    for (const [moneyBack, words, not] of [
      ['by_itself', /was taken and has not been fully refunded\. Your Buddy cancelled, so the money that was taken is being returned to you\. You do not need to ask for it\.$/, /support team/],
      ['support', /was taken and has not been fully refunded\. Your Buddy cancelled\. Our support team checks this payment before any money is returned\. You do not need to ask for it\.$/, /being returned/],
      [undefined, /was taken and has not been fully refunded\.$/, /Your Buddy cancelled/], ['constructor', /was taken and has not been fully refunded\.$/, /Your Buddy cancelled/],
    ] as const) {
      await open({ viewerIsTraveler: true, status: 'cancelled_by_buddy', cancelledPayment: 'captured', moneyBack });
      const view = await render(<BookingDetail />);
      await settle();
      expect(screen.getByText(words).props.accessibilityRole).toBe('alert');
      expect(screen.queryByText(not)).toBeNull();
      await view.unmount();
    }
  });

  it('cancelling again after a lost reply shows the booking as it is', async () => {
    await open();
    on('cancelBooking').mockResolvedValueOnce(lost).mockResolvedValue({ ok: false, error: 'invalid_transition' });
    await render(<BookingDetail />);
    for (let tap = 0; tap < 2; tap++) {
      await fireEvent.press((await screen.findAllByText('Cancel booking'))[0]!);
      if (tap) on('getBooking').mockResolvedValue(booking({ status: 'cancelled_by_traveler' }));
      await fireEvent.press(screen.getAllByText('Cancel booking').at(-1)!);
      await settle();
    }
    await waitFor(() => expect(screen.queryByText('Cancel booking')).toBeNull());
    expect(on('cancelBooking')).toHaveBeenCalledTimes(2);
  });

  it('two taps open one dispute', async () => {
    await open({ status: 'in_progress' });
    on('openDispute').mockResolvedValueOnce(ok({ ok: true, disputeId: 'd' })).mockResolvedValue({ ok: false, error: 'invalid_transition' });
    await render(<BookingDetail />);
    await fireEvent.press(await screen.findByText('Open a dispute'));
    await fireEvent.press(screen.getByText('Cash balance disagreement'));
    await twice(screen.getByText('Open dispute'));
    await settle();
    expect(on('openDispute')).toHaveBeenCalledTimes(1);
    expect(alerts()).toEqual([expect.stringMatching(/^Dispute opened/)]);
  });

  it.each([['booking page', BookingDetail], ['live session', Active]] as const)('two taps add time once on the %s', async (_, Screen) => {
    await open({ status: 'in_progress' });
    on('addExtraTime').mockResolvedValue(ok({ ok: true, newDurationH: 3 }));
    await render(<Screen />);
    await fireEvent.press(await screen.findByText(/^Add (extra )?time$/));
    await twice(screen.getByText(/^Add (1|\d) ?h/));
    await settle();
    expect(on('addExtraTime')).toHaveBeenCalledTimes(1);
  });

  it.each([['booking page', BookingDetail], ['live session', Active]] as const)('time is added to the length on the %s, and another length is read again', async (_, Screen) => {
    await open({ status: 'in_progress' });
    on('addExtraTime').mockResolvedValue({ ok: false, error: 'booking_changed' });
    await render(<Screen />);
    await fireEvent.press(await screen.findByText(/^Add (extra )?time$/));
    const before = on('getBooking').mock.calls.length;
    await fireEvent.press(screen.getByText(/^Add (1|\d) ?h/));
    await settle();
    expect(on('addExtraTime').mock.calls[0]![2]).toEqual(expect.any(Number));
    expect(alerts()).toEqual([expect.stringMatching(/This booking changed while you were looking at it/)]);
    expect(on('getBooking').mock.calls.length).toBe(before + 1);
  });

  async function bookAgain() {
    await open({ status: 'completed' });
    await render(<BookingDetail />);
    await fireEvent.press(await screen.findByText('Book again'));
    await fireEvent.press(screen.getByText('Select date'));
    await fireEvent.press(screen.getByTestId('pick-date'));
    await fireEvent.press(screen.getByText('Select start time'));
    await fireEvent.press(screen.getByTestId('pick-time'));
  }

  it('two taps rebook once', async () => {
    on('rebookBooking').mockResolvedValue(ok({ bookingId: 'bk-2', booking: {} }));
    await bookAgain();
    await twice(screen.getByText('Book'));
    await settle();
    expect(on('rebookBooking')).toHaveBeenCalledTimes(1);
  });

  it('a new booking refused for its private meeting place leads to a new request, where a place can be chosen', async () => {
    on('rebookBooking').mockResolvedValue({ ok: false, error: 'invalid_location', httpStatus: 400 });
    await bookAgain();
    await fireEvent.press(screen.getByText('Book'));
    await waitFor(() => expect(alerts()).toHaveLength(1));
    expect(alerts()[0]).toMatch(/^Could not rebook: The meeting place of this booking isn't public/);
    const buttons = (Alert.alert as unknown as jest.Mock).mock.calls[0]![2] as { text: string; onPress?: () => void }[];
    expect(router.push).not.toHaveBeenCalled();
    buttons.find((b) => b.text === 'New request')!.onPress!();
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(rent-a-buddy)/checkout', params: { buddyId: 'buddy-77' } });
  });

  it.each([['lost', lost], ['cut off by the gateway', { ok: false, error: 'HTTP 504', httpStatus: 504 }]])('a new booking whose reply was %s is not called a failure', async (_, reply) => {
    on('rebookBooking').mockResolvedValue(reply);
    await bookAgain();
    await fireEvent.press(screen.getByText('Book'));
    await waitFor(() => expect(alerts()).toHaveLength(1));
    expect(alerts()[0]).toMatch(/^No reply yet: .*may have been sent.*your bookings/i);
  });

  it.each([
    ['cancel', 'cancelBooking', {}, async () => { await fireEvent.press(await screen.findByText('Cancel booking')); await fireEvent.press(screen.getAllByText('Cancel booking').at(-1)!); }],
    ['dispute', 'openDispute', { status: 'in_progress' }, async () => { await fireEvent.press(await screen.findByText('Open a dispute')); await fireEvent.press(screen.getByText('Cash balance disagreement')); await fireEvent.press(screen.getByText('Open dispute')); }],
    ['added hour', 'addExtraTime', { status: 'in_progress' }, async () => { await fireEvent.press(await screen.findByText(/^Add (extra )?time$/)); await fireEvent.press(screen.getByText(/^Add (1|\d) ?h/)); }],
  ] as const)('a %s whose reply was lost is not called a failure, and the booking is read again', async (_, call, over, tap) => {
    await open(over);
    on(call).mockResolvedValue(lost);
    await render(<BookingDetail />);
    await tap();
    await waitFor(() => expect(alerts()).toHaveLength(1));
    expect(alerts()[0]).toMatch(/^No reply yet: .*may have gone through/i);
    await waitFor(() => expect(on('getBooking')).toHaveBeenCalledTimes(2));
  });

  it('a slow reply to one action does not swallow another', async () => {
    await open({ status: 'in_progress' });
    on('addExtraTime').mockReturnValue(new Promise(() => {}));
    on('openDispute').mockResolvedValue(ok({ ok: true, disputeId: 'd' }));
    await render(<BookingDetail />);
    await fireEvent.press(await screen.findByText(/^Add (extra )?time$/));
    await fireEvent.press(screen.getByText(/^Add (1|\d) ?h/));
    await fireEvent.press(screen.getByText('Open a dispute'));
    await fireEvent.press(screen.getByText('Cash balance disagreement'));
    await fireEvent.press(screen.getByText('Open dispute'));
    await settle();
    expect(on('openDispute')).toHaveBeenCalledTimes(1);
  });
});

describe('Finance settlement', () => {
  it('two taps on the confirmation send one decision', async () => {
    on('listServiceAppeals').mockResolvedValue(ok([]));
    on('listSegmentCases').mockResolvedValue(ok([{ id: 'bk-1', reviewed_total_minor: 5500, rab_served_segments: { began_at: '2026-10-10T10:00:00Z', ended_at: '2026-10-10T11:00:00Z', currency: 'USD', agreed_minor: 2640 } }]));
    on('decideSegmentCase').mockResolvedValue(ok({ state: 'refund_pending' }));
    await render(<ServiceCases />);
    await fireEvent.press(await screen.findByText('Settlement'));
    await fireEvent.changeText(await screen.findByLabelText('Finance decision reference'), 'case 7');
    await fireEvent.press(screen.getByText('Review settlement decision'));
    const apply = (Alert.alert as unknown as jest.Mock).mock.calls.at(-1)![2][1].onPress as () => void;
    await act(async () => { apply(); apply(); });
    await settle();
    expect(on('decideSegmentCase')).toHaveBeenCalledTimes(1);
    expect(alerts().at(-1)).toBe('Settlement status: refund pending');
  });
});
